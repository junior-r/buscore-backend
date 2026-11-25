import { describe, expect, it } from 'vitest';
import { AiUnavailable, type GenerationContext, type StructuredGenerator, type StructuredRequest } from '../../../ai-gateway/application';
import type { ConceptExtraction } from '../extraction/concept-extraction.schema';
import type { ChunkStore, ConceptRef, ConceptStore, ConceptWrite, EmbeddingProvider, ExtractionWindows, MeasurementWrite, MentionWrite, RelationWrite, StoredWindow, TranscriptForKnowledge, TranscriptSource } from '../ports/knowledge.ports';
import { EnrichmentDeferred, EnrichTranscript } from './enrich-transcript.use-case';

const segments = [
  { idx: 0, startMs: 0, endMs: 5000, speaker: 'SPEAKER_00', text: 'Hoy vemos el regulador de voltaje de la CPU, el VRM.' },
  { idx: 1, startMs: 5000, endMs: 10000, speaker: 'SPEAKER_00', text: 'Cada fase tiene dos MOSFET y una bobina a la salida.' },
  { idx: 2, startMs: 10000, endMs: 15000, speaker: 'SPEAKER_01', text: '¿Y cuánto voltaje da?' },
  { idx: 3, startMs: 15000, endMs: 20000, speaker: 'SPEAKER_00', text: 'VCORE anda por uno punto dos voltios bajo carga.' },
];

const transcript = (over: Partial<TranscriptForKnowledge> = {}): TranscriptForKnowledge => ({
  transcriptId: 't1',
  sessionId: 's1',
  sessionTitle: 'Clase VRM',
  heldOn: null,
  topicId: 'tp1',
  topicName: 'Fuentes',
  categoryPath: 'a',
  categoryNames: ['Electrónica'],
  ownedBySystemOwner: true,
  ownerId: 'owner',
  externalAiAllowed: true,
  segments,
  ...over,
});

const extraction: ConceptExtraction = {
  concepts: [
    {
      localId: 'c1',
      name: 'fase del VRM',
      canonicalName: 'VRM phase',
      kind: 'CIRCUIT_STAGE',
      aliases: ['fase'],
      definition: 'Etapa buck con dos MOSFET y una bobina.',
      partNumbers: [],
      evidence: [{ segmentFrom: 1, segmentTo: 1, quote: '"Cada fase tiene dos MOSFET y una bobina"' }],
      confidence: 0.9,
    },
    {
      localId: 'c2',
      name: 'VCORE',
      canonicalName: 'VCORE',
      kind: 'RAIL',
      aliases: [],
      definition: 'Voltaje del núcleo de la CPU.',
      partNumbers: [],
      evidence: [{ segmentFrom: 3, segmentTo: 3, quote: 'el VCORE es de cinco voltios siempre' }],
      confidence: 0.6,
    },
  ],
  relations: [{ from: 'c1', to: 'c2', type: 'POWERS', evidence: [{ segmentFrom: 1, segmentTo: 3, quote: 'VCORE anda por uno punto dos voltios' }], confidence: 0.8 }],
  measurements: [{ subject: 'VCORE', quantity: 'voltage', value: 1.2, unit: 'V', condition: 'bajo carga', segment: 3 }],
};

class Fakes {
  windows = new Map<number, StoredWindow>();
  plan: { concepts: ConceptWrite[]; mentions: MentionWrite[]; relations: RelationWrite[]; measurements: MeasurementWrite[] } | null = null;
  existing = new Map<string, ConceptRef>();
  calls: GenerationContext[] = [];
  nextId = 0;
  glossaryRuns = 0;
  generator: StructuredGenerator = { generate: async () => ({ value: extraction as never, provider: 'claude-cli', modelId: 'sonnet', aiRunId: 'run1', attempts: [] }) };

  build(t = transcript(), enabled = true) {
    const source: TranscriptSource = { forJob: async () => t };
    const windows: ExtractionWindows = { list: async () => [...this.windows.values()], save: async (_t, _v, w) => void this.windows.set(w.windowIdx, w) };
    const chunks: ChunkStore = { replace: async () => [], setEmbeddings: async () => {}, list: async () => [{ id: 'chunk1', segmentFrom: 0, segmentTo: 3, text: '', contextHeader: '', hasEmbedding: true }] };
    const concepts: ConceptStore = {
      byName: async (key, kind) => this.existing.get(`${kind}|${key}`) ?? null,
      byAlias: async () => null,
      nearest: async () => null,
      get: async (id) => [...this.existing.values()].find((c) => c.id === id) ?? null,
      applyTranscript: async (_id, plan) => void (this.plan = plan),
    };
    const embedder: EmbeddingProvider = { dimensions: 1024, embed: async (texts) => ({ model: 'bge-m3@test', vectors: texts.map(() => new Array(1024).fill(0.01)) }) };
    const generator: StructuredGenerator = {
      generate: async <T>(req: StructuredRequest<T>, ctx: GenerationContext) => {
        this.calls.push(ctx);
        return this.generator.generate(req, ctx) as never;
      },
    };
    return new EnrichTranscript(source, generator, windows, chunks, concepts, embedder, { next: () => `id-${++this.nextId}` }, { enabled, thresholds: { merge: 0.88, review: 0.8 }, callDeadlineMs: 60_000 }, { execute: async () => { this.glossaryRuns += 1; return 0; } } as never);
  }
}

describe('EnrichTranscript', () => {
  it('grounds every concept: the stray-quoted true quote verifies, the invented one does not', async () => {
    const f = new Fakes();
    const out = await f.build().execute('job', 1);
    expect(out).toMatchObject({ result: 'COMPLETED', concepts: 2, verified: 1 });
    expect(f.glossaryRuns).toBe(1);
    const phase = f.plan!.concepts.find((c) => c.canonicalName === 'VRM phase')!;
    const vcore = f.plan!.concepts.find((c) => c.canonicalName === 'VCORE')!;
    expect(phase.status).toBe('VERIFIED');
    expect(vcore.status).toBe('UNVERIFIED');
    expect(f.plan!.mentions.find((m) => m.conceptId === phase.id)).toMatchObject({ chunkId: 'chunk1', startMs: 5000, groundingScore: 1, quote: 'Cada fase tiene dos MOSFET y una bobina' });
    expect(f.plan!.relations[0]).toMatchObject({ type: 'POWERS', fromConceptId: phase.id, toConceptId: vcore.id, status: 'VERIFIED' });
    expect(f.plan!.measurements[0]).toMatchObject({ conceptId: vcore.id, value: 1.2, unit: 'V', startMs: 15000 });
  });

  it('runs as SYSTEM for the owner and as MEMBER for a classmate (claude-cli policy)', async () => {
    const owner = new Fakes();
    await owner.build().execute('job', 1);
    const classmate = new Fakes();
    await classmate.build(transcript({ ownedBySystemOwner: false, ownerId: 'student' })).execute('job', 1);
    expect([...owner.calls, ...classmate.calls].map((c) => [c.task, c.origin, c.originUserId])).toEqual([
      ['ENRICHMENT', 'SYSTEM', 'owner'],
      ['ENRICHMENT', 'MEMBER', 'student'],
    ]);
  });

  it('relabels speakers before sending text out (privacy)', async () => {
    const f = new Fakes();
    let sent = '';
    f.generator = { generate: async (req) => ((sent = req.input['segments']!), { value: extraction as never, provider: 'openrouter', modelId: 'x:free', aiRunId: 'r', attempts: [] }) };
    await f.build().execute('job', 1);
    expect(sent).toContain('[1] (0:05) Profesor: Cada fase');
    expect(sent).toContain('Estudiante 1: ¿Y cuánto');
    expect(sent).not.toContain('SPEAKER_');
  });

  it('defers when every provider is out of quota, and resumes without redoing finished windows', async () => {
    const f = new Fakes();
    const retryAt = new Date('2026-11-24T00:00:00Z');
    f.generator = { generate: async () => Promise.reject(new AiUnavailable(retryAt, [{ provider: 'openrouter', outcome: 'SKIPPED', detail: 'daily limit' }])) };
    await expect(f.build().execute('job', 1)).rejects.toEqual(new EnrichmentDeferred(retryAt));
    expect(f.plan).toBeNull();

    f.windows.set(0, { windowIdx: 0, segmentFrom: 0, segmentTo: 3, status: 'DONE', output: extraction, aiRunId: 'old' });
    const out = await f.build().execute('job', 1);
    expect(out.result).toBe('COMPLETED');
    expect(f.calls).toHaveLength(1); // only the deferred attempt: the stored window was reused
  });

  it('is PARTIAL without spending anything when no provider may process the content', async () => {
    const f = new Fakes();
    f.generator = { generate: async () => Promise.reject(new AiUnavailable(null, [{ provider: 'claude-cli', outcome: 'SKIPPED', detail: 'EXTERNAL_AI_NOT_ALLOWED' }])) };
    const out = await f.build(transcript({ externalAiAllowed: false })).execute('job', 1);
    expect(out).toMatchObject({ result: 'PARTIAL', concepts: 0 });
    expect(f.windows.size).toBe(0);
  });

  it('marks a window FAILED when every provider returned invalid output', async () => {
    const f = new Fakes();
    f.generator = { generate: async () => Promise.reject(new AiUnavailable(null, [{ provider: 'claude-cli', outcome: 'INVALID_OUTPUT', detail: 'x' }])) };
    const out = await f.build().execute('job', 1);
    expect(out.result).toBe('PARTIAL');
    expect(f.windows.get(0)?.status).toBe('FAILED');
  });

  it('attaches to an existing concept with the same name and never resurrects a rejected one', async () => {
    const f = new Fakes();
    f.existing.set('CIRCUIT_STAGE|vrm phase', { id: 'existing-phase', status: 'VERIFIED', reviewed: true });
    f.existing.set('RAIL|vcore', { id: 'rejected-vcore', status: 'REJECTED', reviewed: true });
    await f.build().execute('job', 1);
    expect(f.plan!.concepts.map((c) => [c.id, c.isNew])).toEqual([['existing-phase', false]]);
    expect(f.plan!.relations).toEqual([]); // the other end was rejected
  });

  it('does nothing when enrichment is disabled', async () => {
    const f = new Fakes();
    expect((await f.build(transcript(), false).execute('job', 1)).result).toBe('PARTIAL');
    expect(f.calls).toHaveLength(0);
  });
});
