import { Inject, Injectable, Logger } from '@nestjs/common';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared-kernel/application/id-generator.port';
import { AiUnavailable, relabelSpeakers, STRUCTURED_GENERATOR, type StructuredGenerator } from '../../../ai-gateway/application';
import { buildWindows, decideMerge, nextStatus, type ConceptKind, type MergeThresholds, type Window } from '../../domain/concept';
import { groundAll, type GroundedEvidence } from '../../domain/grounding';
import { nameKey } from '../../domain/text-normalization';
import { conceptExtractionSchema, EXTRACTION_PROMPT, type ConceptExtraction } from '../extraction/concept-extraction.schema';
import {
  CHUNK_STORE,
  CONCEPT_STORE,
  EMBEDDING_PROVIDER,
  EXTRACTION_WINDOWS,
  TRANSCRIPT_SOURCE,
  type ChunkStore,
  type ConceptStore,
  type ConceptWrite,
  type EmbeddingProvider,
  type ExtractionWindows,
  type MeasurementWrite,
  type MentionWrite,
  type RelationWrite,
  type StoredChunk,
  type StoredWindow,
  type TranscriptForKnowledge,
  type TranscriptSource,
} from '../ports/knowledge.ports';
import { TranscriptNotFound } from './index-transcript.use-case';
import { RefreshGlossary } from './refresh-glossary.use-case';

export const ENRICHMENT_SETTINGS = Symbol('ENRICHMENT_SETTINGS');

export interface EnrichmentSettings {
  readonly enabled: boolean;
  readonly thresholds: MergeThresholds;
  /** Budget per extraction call (batch: minutes). */
  readonly callDeadlineMs: number;
}

/** Quota or provider outage: retry the whole step at `retryAt`; finished windows are kept. */
export class EnrichmentDeferred extends Error {
  constructor(readonly retryAt: Date) {
    super(`enrichment waits for an AI provider until ${retryAt.toISOString()}`);
    this.name = 'EnrichmentDeferred';
  }
}

export interface EnrichmentOutcome {
  /** PARTIAL: some windows could not be extracted, or no AI provider may process this content. */
  readonly result: 'COMPLETED' | 'PARTIAL';
  readonly reason: string | null;
  readonly concepts: number;
  readonly verified: number;
}

const mmss = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`;

interface Candidate {
  name: string;
  canonicalName: string;
  kind: ConceptKind;
  aliases: Set<string>;
  definition: string;
  partNumbers: Set<string>;
  evidence: { segmentFrom: number; segmentTo: number; quote: string }[];
  aiRunId: string | null;
}

/**
 * Enrichment step (PROJECT_PROPOSAL §5.3, §5.11): concept, relation and measurement extraction
 * through the AI gateway (ENRICHMENT route: claude-cli → openrouter :free), one call per
 * transcript window. Each window's validated output is stored, so a run deferred by quota resumes
 * without spending requests again. Then, deterministically: grounding check on every quote,
 * merging with existing concepts (name → alias → embedding), and one transactional write.
 */
@Injectable()
export class EnrichTranscript {
  private readonly log = new Logger('EnrichTranscript');

  constructor(
    @Inject(TRANSCRIPT_SOURCE) private readonly source: TranscriptSource,
    @Inject(STRUCTURED_GENERATOR) private readonly generator: StructuredGenerator,
    @Inject(EXTRACTION_WINDOWS) private readonly windows: ExtractionWindows,
    @Inject(CHUNK_STORE) private readonly chunks: ChunkStore,
    @Inject(CONCEPT_STORE) private readonly concepts: ConceptStore,
    @Inject(EMBEDDING_PROVIDER) private readonly embedder: EmbeddingProvider,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(ENRICHMENT_SETTINGS) private readonly settings: EnrichmentSettings,
    private readonly glossary: RefreshGlossary,
  ) {}

  async execute(audioJobId: string, attempt: number): Promise<EnrichmentOutcome> {
    const t = await this.source.forJob(audioJobId, attempt);
    if (!t) throw new TranscriptNotFound(audioJobId, attempt);
    if (!this.settings.enabled) return { result: 'PARTIAL', reason: 'enrichment disabled', concepts: 0, verified: 0 };

    const plan = buildWindows(t.segments);
    const done = new Map((await this.windows.list(t.transcriptId, EXTRACTION_PROMPT.version)).map((w) => [w.windowIdx, w]));
    const speakers = relabelSpeakers(t.segments);

    for (const window of plan) {
      if (done.has(window.index)) continue;
      const stored = await this.extractWindow(t, window, speakers);
      if (stored === 'NO_PROVIDER') return { result: 'PARTIAL', reason: 'no AI provider may process this content', concepts: 0, verified: 0 };
      done.set(window.index, stored);
    }

    const outputs = [...done.values()].filter((w) => w.status === 'DONE' && w.windowIdx < plan.length);
    const failed = plan.length - outputs.length;
    const counts = await this.assemble(t, outputs);
    this.log.log(`enriched transcript ${t.transcriptId}: ${counts.concepts} concepts (${counts.verified} grounded), ${failed} failed window(s)`);
    return { result: failed > 0 ? 'PARTIAL' : 'COMPLETED', reason: failed > 0 ? `${failed} window(s) without a valid extraction` : null, ...counts };
  }

  private async extractWindow(t: TranscriptForKnowledge, window: Window, speakers: Map<string, string>): Promise<StoredWindow | 'NO_PROVIDER'> {
    const lines = t.segments
      .filter((s) => s.idx >= window.segmentFrom && s.idx <= window.segmentTo)
      .map((s) => `[${s.idx}] (${mmss(s.startMs)}) ${s.speaker ? `${speakers.get(s.speaker) ?? 'Hablante'}: ` : ''}${s.text.trim()}`);
    try {
      const result = await this.generator.generate(
        {
          promptId: EXTRACTION_PROMPT.id,
          promptVersion: EXTRACTION_PROMPT.version,
          input: { context: `${[...t.categoryNames, t.topicName].join(' > ')} — ${t.sessionTitle}`, segments: lines.join('\n') },
          schema: conceptExtractionSchema,
          schemaName: 'concept_extraction_v1',
        },
        {
          task: 'ENRICHMENT',
          origin: t.ownedBySystemOwner ? 'SYSTEM' : 'MEMBER',
          originUserId: t.ownerId,
          externalAiAllowed: t.externalAiAllowed,
          deadline: new Date(Date.now() + this.settings.callDeadlineMs),
        },
      );
      const stored: StoredWindow = { windowIdx: window.index, segmentFrom: window.segmentFrom, segmentTo: window.segmentTo, status: 'DONE', output: result.value, aiRunId: result.aiRunId };
      await this.windows.save(t.transcriptId, EXTRACTION_PROMPT.version, stored);
      return stored;
    } catch (error) {
      if (!(error instanceof AiUnavailable)) throw error;
      if (error.retryAt) throw new EnrichmentDeferred(error.retryAt);
      // Every allowed provider answered but none produced a valid extraction: give up on this
      // window (PARTIAL). No provider allowed at all (policy): nothing is stored, so enabling a
      // provider later and retrying works.
      if (!error.attempts.some((a) => a.outcome === 'INVALID_OUTPUT' || a.outcome === 'FAILED')) return 'NO_PROVIDER';
      const stored: StoredWindow = { windowIdx: window.index, segmentFrom: window.segmentFrom, segmentTo: window.segmentTo, status: 'FAILED', output: null, aiRunId: null };
      await this.windows.save(t.transcriptId, EXTRACTION_PROMPT.version, stored);
      return stored;
    }
  }

  private async assemble(t: TranscriptForKnowledge, windows: StoredWindow[]): Promise<{ concepts: number; verified: number }> {
    const segmentText = new Map(t.segments.map((s) => [s.idx, s.text]));
    const segmentStart = new Map(t.segments.map((s) => [s.idx, s.startMs]));
    const chunks = await this.chunks.list(t.transcriptId);

    // 1. Merge candidates of all windows by (kind, canonical name).
    const candidates = new Map<string, Candidate>();
    const localToKey = new Map<string, string>();
    for (const w of windows) {
      const out = conceptExtractionSchema.parse(w.output) as ConceptExtraction;
      for (const c of out.concepts) {
        const key = `${c.kind}|${nameKey(c.canonicalName)}`;
        localToKey.set(`${w.windowIdx}:${c.localId}`, key);
        const existing = candidates.get(key);
        const target: Candidate = existing ?? { name: c.name, canonicalName: c.canonicalName.trim(), kind: c.kind, aliases: new Set(), definition: c.definition.trim(), partNumbers: new Set(), evidence: [], aiRunId: w.aiRunId };
        for (const alias of [c.name, ...c.aliases]) target.aliases.add(alias.trim());
        for (const p of c.partNumbers) target.partNumbers.add(p.trim().toUpperCase());
        target.evidence.push(...c.evidence);
        if (c.definition.length > target.definition.length) target.definition = c.definition.trim();
        candidates.set(key, target);
      }
    }

    // 2. Ground, then resolve each candidate against existing concepts.
    const toEmbed = [...candidates.values()];
    const vectors = toEmbed.length > 0 ? await this.embedder.embed(toEmbed.map((c) => `${c.canonicalName}: ${c.definition}`), 'document') : { model: '', vectors: [] };
    const writes = new Map<string, ConceptWrite>();
    const resolved = new Map<string, string>(); // candidate key → concept id
    const grounding = new Map<string, GroundedEvidence[]>();
    let verified = 0;
    for (const [i, c] of toEmbed.entries()) {
      const key = `${c.kind}|${nameKey(c.canonicalName)}`;
      const g = groundAll(c.evidence, segmentText);
      grounding.set(key, g.items);
      const aliasKeys = [...new Set([...c.aliases].map(nameKey).filter(Boolean))];
      const embedding = vectors.vectors[i] ?? null;
      const decision = decideMerge({
        byName: await this.concepts.byName(nameKey(c.canonicalName), c.kind),
        byAlias: await this.concepts.byAlias(aliasKeys, c.kind),
        nearest: embedding ? await this.concepts.nearest(embedding, c.kind) : null,
        thresholds: this.settings.thresholds,
      });
      if (decision.action === 'SKIP') continue;
      const existing = decision.action === 'ATTACH' ? await this.concepts.get(decision.conceptId) : null;
      const id = existing?.id ?? this.ids.next();
      const suggestedMergeId = decision.action === 'NEW' ? decision.suggestedMergeId : null;
      const status = nextStatus({ current: existing?.status ?? null, reviewed: existing?.reviewed ?? false, grounded: g.grounded, suggestedMerge: suggestedMergeId !== null });
      if (status === 'VERIFIED') verified += 1;
      resolved.set(key, id);
      writes.set(id, {
        id,
        isNew: !existing,
        canonicalName: c.canonicalName,
        nameKey: nameKey(c.canonicalName),
        kind: c.kind,
        definition: c.definition,
        partNumbers: [...c.partNumbers],
        aliases: [...c.aliases].map((alias) => ({ alias: alias.slice(0, 160), aliasKey: nameKey(alias) })).filter((a) => a.aliasKey),
        status,
        suggestedMergeId,
        embedding: existing ? null : embedding,
        embeddingModel: existing ? null : vectors.model,
        aiRunId: c.aiRunId,
      });
    }

    // 3. Mentions (every evidence, with its grounding score), relations and measurements.
    const mentions: MentionWrite[] = [];
    for (const [key, items] of grounding) {
      const conceptId = resolved.get(key);
      if (!conceptId) continue;
      for (const e of items) {
        if (!segmentText.has(e.segmentFrom)) continue;
        mentions.push({
          id: this.ids.next(),
          conceptId,
          chunkId: chunkFor(chunks, e.segmentFrom),
          segmentFrom: e.segmentFrom,
          segmentTo: Math.max(e.segmentFrom, e.segmentTo),
          startMs: segmentStart.get(e.segmentFrom) ?? 0,
          quote: e.quote.slice(0, 400),
          groundingScore: e.score,
        });
      }
    }

    const relations = new Map<string, RelationWrite>();
    const measurements: MeasurementWrite[] = [];
    const byName = new Map<string, string>();
    for (const [key, id] of resolved) {
      const c = candidates.get(key)!;
      for (const alias of [c.canonicalName, ...c.aliases]) byName.set(nameKey(alias), id);
    }
    for (const w of windows) {
      const out = w.output as ConceptExtraction;
      for (const r of out.relations) {
        const from = resolved.get(localToKey.get(`${w.windowIdx}:${r.from}`) ?? '');
        const to = resolved.get(localToKey.get(`${w.windowIdx}:${r.to}`) ?? '');
        if (!from || !to || from === to) continue;
        const g = groundAll(r.evidence, segmentText);
        const relKey = `${from}|${to}|${r.type}`;
        const prev = relations.get(relKey);
        if (prev && prev.status === 'VERIFIED') continue;
        relations.set(relKey, {
          id: prev?.id ?? this.ids.next(),
          fromConceptId: from,
          toConceptId: to,
          type: r.type,
          evidence: g.items.map((e) => ({ segmentFrom: e.segmentFrom, segmentTo: e.segmentTo, quote: e.quote.slice(0, 400), score: e.score })),
          confidence: r.confidence,
          status: g.grounded ? 'VERIFIED' : 'UNVERIFIED',
        });
      }
      for (const m of out.measurements) {
        if (!segmentText.has(m.segment) || !Number.isFinite(m.value)) continue;
        measurements.push({
          id: this.ids.next(),
          conceptId: byName.get(nameKey(m.subject)) ?? null,
          subject: m.subject.slice(0, 160),
          quantity: m.quantity,
          value: m.value,
          unit: m.unit.slice(0, 16),
          condition: m.condition?.slice(0, 200) ?? null,
          segmentIdx: m.segment,
          startMs: segmentStart.get(m.segment) ?? 0,
        });
      }
    }

    await this.concepts.applyTranscript(t.transcriptId, { concepts: [...writes.values()], mentions, relations: [...relations.values()], measurements });
    await this.glossary.execute();
    return { concepts: writes.size, verified };
  }
}

function chunkFor(chunks: readonly StoredChunk[], segment: number): string | null {
  return chunks.find((c) => c.segmentFrom <= segment && segment <= c.segmentTo)?.id ?? null;
}
