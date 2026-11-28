import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared-kernel/application/id-generator.port';
import { DomainError } from '../../../../shared-kernel/domain/domain-error';
import { AiUnavailable, redactText, STRUCTURED_GENERATOR, type StructuredGenerator } from '../../../ai-gateway/application';
import { accessScope, asSubject, AUDIT_LOG, buildAbility, type AuditLog, type Principal } from '../../../identity/application';
import { isGraphKind, type VisualKind } from '../../domain/study-visuals';
import {
  SCHEMATIC_JOBS,
  SCHEMATIC_STORE,
  SESSION_CONTENT,
  SUGGESTION_STORE,
  type Schematic,
  type SchematicJobs,
  type SchematicStore,
  type SessionContent,
  type SessionContentSource,
  type SuggestionStore,
} from '../ports/visual.ports';
import { visualSpec } from '../visual-specs';

/** Prompt `prompts/schematic-extraction/v3.md` (circuit graphs; study kinds: see visual-specs.ts). */
export const SCHEMATIC_PROMPT = { id: 'schematic-extraction', version: 'v3' } as const;
/** Claude Code has a large context; free models get the same cap (a 2 h lecture ≈ 120k chars). */
export const MAX_TRANSCRIPT_CHARS = 60_000;

/** Transcript lines `[idx] text`, capped; the model cites line numbers. */
export function numberedTranscript(session: SessionContent): string {
  let transcript = '';
  for (const s of session.segments) {
    const line = `[${s.idx}] ${s.text.trim()}\n`;
    if (transcript.length + line.length > MAX_TRANSCRIPT_CHARS) break;
    transcript += line;
  }
  return redactText(transcript);
}

/** "Category > Topic — Title" for prompts. */
export const sessionContext = (session: SessionContent) => `${[...session.categoryNames, session.topicName].join(' > ')} — ${session.title}`;

export class SchematicNotFound extends DomainError {
  readonly code = 'SCHEMATIC_NOT_FOUND';
  readonly kind = 'NOT_FOUND' as const;
  constructor() {
    super('Schematic or session not found');
  }
}

export class SchematicNotAllowed extends DomainError {
  readonly code = 'SCHEMATIC_NOT_ALLOWED';
  readonly kind = 'FORBIDDEN' as const;
  constructor() {
    super('Only reviewers with write access to all content can generate diagrams');
  }
}

export class NoTranscriptYet extends DomainError {
  readonly code = 'TRANSCRIPT_NOT_READY';
  readonly kind = 'CONFLICT' as const;
  constructor() {
    super('The session has no transcript yet');
  }
}

/**
 * Asks for a diagram of one session (owner/admin). Idempotent per (session, kind) while one is
 * pending. Generation runs in the background (SCHEMATIC route: claude-cli → openrouter :free).
 */
@Injectable()
export class RequestSchematic {
  constructor(
    @Inject(SCHEMATIC_STORE) private readonly store: SchematicStore,
    @Inject(SESSION_CONTENT) private readonly sessions: SessionContentSource,
    @Inject(SCHEMATIC_JOBS) private readonly jobs: SchematicJobs,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(actor: Principal, sessionId: string, kind: VisualKind, focus: string | null = null): Promise<Schematic> {
    if (accessScope(actor, 'content:write', this.clock.now()).kind !== 'ALL') throw new SchematicNotAllowed();
    const session = await this.sessions.forSession(sessionId);
    if (!session) throw new SchematicNotFound();
    if (session.segments.length === 0) throw new NoTranscriptYet();
    const active = await this.store.findActive(sessionId, kind);
    if (active) return active;
    const id = this.ids.next();
    await this.store.create({ id, sessionId, kind, focus, requestedBy: actor.userId });
    await this.jobs.enqueue(id, 0, 'start');
    await this.audit.record({ actorId: actor.userId, action: 'schematic.request', targetType: 'Schematic', targetId: id, metadata: { sessionId, kind, focus } });
    return (await this.store.get(id))!;
  }
}

/**
 * Background step: transcript → BSG (validated with the structural rules, one repair through the
 * gateway) → Mermaid/DOT/WaveDrom. Out of quota → WAITING_QUOTA and re-delayed to the reset; no
 * allowed provider or no valid answer → FAILED with the reason.
 */
@Injectable()
export class GenerateSchematic {
  private readonly log = new Logger('GenerateSchematic');

  constructor(
    @Inject(SCHEMATIC_STORE) private readonly store: SchematicStore,
    @Inject(SESSION_CONTENT) private readonly sessions: SessionContentSource,
    @Inject(SCHEMATIC_JOBS) private readonly jobs: SchematicJobs,
    @Inject(STRUCTURED_GENERATOR) private readonly generator: StructuredGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(schematicId: string): Promise<void> {
    const schematic = await this.store.get(schematicId);
    if (!schematic || (schematic.status !== 'PENDING' && schematic.status !== 'WAITING_QUOTA')) return;
    const session = await this.sessions.forSession(schematic.sessionId);
    if (!session || session.segments.length === 0) return this.store.markFailed(schematicId, 'TRANSCRIPT_NOT_READY', 'The session has no transcript');

    // Owner-requested work on the owner's own lectures may use the subscription CLI (D-20);
    // anything else is a classmate-level request and goes to OpenRouter :free only.
    const origin = session.ownedBySystemOwner && (await this.sessions.isSystemOwner(schematic.requestedBy)) ? 'OWNER' : 'MEMBER';
    const spec = visualSpec(schematic.kind, session);
    try {
      const result = await this.generator.generate(
        {
          promptId: spec.prompt.id,
          promptVersion: spec.prompt.version,
          input: {
            kind: schematic.kind,
            context: sessionContext(session),
            focus: schematic.focus ?? '(toda la clase)',
            concepts: session.conceptNames.length > 0 ? session.conceptNames.join(', ') : '(ninguno todavía)',
            transcript: numberedTranscript(session),
          },
          schema: spec.schema,
          schemaName: spec.schemaName,
        },
        { task: 'SCHEMATIC', origin, originUserId: schematic.requestedBy, externalAiAllowed: session.externalAiAllowed, deadline: new Date(this.clock.now().getTime() + 10 * 60_000) },
      );
      // Circuit graphs: the requested kind wins over whatever kind the model wrote.
      const value = isGraphKind(schematic.kind) ? { ...(result.value as object), kind: schematic.kind } : result.value;
      const out = spec.build(value, session);
      if ('unusable' in out) return this.store.markFailed(schematicId, out.code, out.unusable);
      await this.store.markReady(schematicId, { ...out, aiRunId: result.aiRunId });
      this.log.log(`visual ${schematicId} (${schematic.kind}) ready via ${result.provider}`);
    } catch (error) {
      if (!(error instanceof AiUnavailable)) throw error;
      if (error.retryAt) {
        await this.store.markWaiting(schematicId, error.retryAt, `Esperando cuota de IA hasta ${error.retryAt.toISOString()}`);
        await this.jobs.enqueue(schematicId, Math.max(1_000, error.retryAt.getTime() - this.clock.now().getTime()), `w${error.retryAt.getTime()}`);
        return;
      }
      const policy = error.attempts.every((a) => a.outcome === 'SKIPPED');
      await this.store.markFailed(
        schematicId,
        policy ? 'AI_NO_PROVIDER' : 'AI_INVALID_OUTPUT',
        policy ? 'Ningún proveedor de IA puede procesar este contenido' : 'La IA no produjo un diagrama válido',
      );
    }
  }
}

/** Diagrams are readable by whoever can read the session (category grant). */
@Injectable()
export class SchematicQueries {
  constructor(
    @Inject(SCHEMATIC_STORE) private readonly store: SchematicStore,
    @Inject(SESSION_CONTENT) private readonly sessions: SessionContentSource,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async forSession(actor: Principal, sessionId: string): Promise<Schematic[]> {
    await this.authorize(actor, sessionId);
    return this.store.listBySession(sessionId);
  }

  async get(actor: Principal, id: string): Promise<Schematic> {
    const schematic = await this.store.get(id);
    if (!schematic) throw new SchematicNotFound();
    await this.authorize(actor, schematic.sessionId);
    return schematic;
  }

  private async authorize(actor: Principal, sessionId: string): Promise<void> {
    const session = await this.sessions.forSession(sessionId);
    const subject = session && asSubject('Content', { categoryAncestorIds: [...session.categoryAncestorIds] });
    if (!subject || !buildAbility(actor, this.clock.now()).can('read', subject)) throw new SchematicNotFound();
  }
}

/** Safety net: re-enqueues schematics and suggestion runs whose wait is over or whose job was lost. */
@Injectable()
export class ReconcileSchematics {
  constructor(
    @Inject(SCHEMATIC_STORE) private readonly store: SchematicStore,
    @Inject(SUGGESTION_STORE) private readonly suggestions: SuggestionStore,
    @Inject(SCHEMATIC_JOBS) private readonly jobs: SchematicJobs,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async run(): Promise<number> {
    const now = this.clock.now();
    const staleBefore = new Date(now.getTime() - 30 * 60_000);
    const run = `r${Math.floor(now.getTime() / 60_000)}`;
    const due = await this.store.listDue(now, staleBefore, 20);
    for (const s of due) await this.jobs.enqueue(s.id, 0, run);
    const suggestions = await this.suggestions.listDue(now, staleBefore, 20);
    for (const s of suggestions) await this.jobs.enqueueSuggestions(s.id, 0, run);
    return due.length + suggestions.length;
  }
}
