import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared-kernel/application/id-generator.port';
import { AiUnavailable, STRUCTURED_GENERATOR, type StructuredGenerator } from '../../../ai-gateway/application';
import { accessScope, asSubject, AUDIT_LOG, buildAbility, type AuditLog, type Principal } from '../../../identity/application';
import { suggestionsProblems, suggestionsSchema, type VisualSuggestions } from '../../domain/study-visuals';
import {
  CONCEPT_MAP_SOURCE,
  SCHEMATIC_JOBS,
  SESSION_CONTENT,
  SUGGESTION_STORE,
  type ConceptMap,
  type ConceptMapSource,
  type SchematicJobs,
  type SessionContentSource,
  type SuggestionRun,
  type SuggestionStore,
} from '../ports/visual.ports';
import { NoTranscriptYet, numberedTranscript, SchematicNotAllowed, SchematicNotFound, sessionContext } from './schematic.use-cases';

/** Prompt `prompts/visual-suggestions/v2.md` (v2 adds SIMULATION). */
export const SUGGESTIONS_PROMPT = { id: 'visual-suggestions', version: 'v2' } as const;

const validSuggestions = suggestionsSchema.superRefine((value, ctx) => {
  for (const message of suggestionsProblems(value)) ctx.addIssue({ code: 'custom', message });
});

/**
 * Asks the AI which visuals suit this session (owner/admin). The reviewer then picks one, which is
 * requested like any other visual (with the suggestion's focus). Idempotent while one is pending.
 */
@Injectable()
export class RequestSuggestions {
  constructor(
    @Inject(SUGGESTION_STORE) private readonly store: SuggestionStore,
    @Inject(SESSION_CONTENT) private readonly sessions: SessionContentSource,
    @Inject(SCHEMATIC_JOBS) private readonly jobs: SchematicJobs,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(actor: Principal, sessionId: string): Promise<SuggestionRun> {
    if (accessScope(actor, 'content:write', this.clock.now()).kind !== 'ALL') throw new SchematicNotAllowed();
    const session = await this.sessions.forSession(sessionId);
    if (!session) throw new SchematicNotFound();
    if (session.segments.length === 0) throw new NoTranscriptYet();
    const active = await this.store.findActive(sessionId);
    if (active) return active;
    const id = this.ids.next();
    await this.store.create({ id, sessionId, requestedBy: actor.userId });
    await this.jobs.enqueueSuggestions(id, 0, 'start');
    await this.audit.record({ actorId: actor.userId, action: 'visual.suggest', targetType: 'Session', targetId: sessionId, metadata: { runId: id } });
    return (await this.store.get(id))!;
  }
}

/** Background step, same quota/failure handling as diagrams (task SCHEMATIC). */
@Injectable()
export class GenerateSuggestions {
  private readonly log = new Logger('GenerateSuggestions');

  constructor(
    @Inject(SUGGESTION_STORE) private readonly store: SuggestionStore,
    @Inject(SESSION_CONTENT) private readonly sessions: SessionContentSource,
    @Inject(SCHEMATIC_JOBS) private readonly jobs: SchematicJobs,
    @Inject(STRUCTURED_GENERATOR) private readonly generator: StructuredGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(runId: string): Promise<void> {
    const run = await this.store.get(runId);
    if (!run || (run.status !== 'PENDING' && run.status !== 'WAITING_QUOTA')) return;
    const session = await this.sessions.forSession(run.sessionId);
    if (!session || session.segments.length === 0) return this.store.markFailed(runId, 'TRANSCRIPT_NOT_READY', 'The session has no transcript');
    const origin = session.ownedBySystemOwner && (await this.sessions.isSystemOwner(run.requestedBy)) ? 'OWNER' : 'MEMBER';
    try {
      const result = await this.generator.generate<VisualSuggestions>(
        {
          promptId: SUGGESTIONS_PROMPT.id,
          promptVersion: SUGGESTIONS_PROMPT.version,
          input: {
            context: sessionContext(session),
            focus: '(toda la clase)',
            concepts: session.conceptNames.length > 0 ? session.conceptNames.join(', ') : '(ninguno todavía)',
            transcript: numberedTranscript(session),
          },
          schema: validSuggestions,
          schemaName: 'visual_suggestions_v1',
        },
        { task: 'SCHEMATIC', origin, originUserId: run.requestedBy, externalAiAllowed: session.externalAiAllowed, deadline: new Date(this.clock.now().getTime() + 5 * 60_000) },
      );
      await this.store.markReady(runId, result.value.suggestions, result.aiRunId);
      this.log.log(`suggestions ${runId} ready (${result.value.suggestions.length}, ${result.provider})`);
    } catch (error) {
      if (!(error instanceof AiUnavailable)) throw error;
      if (error.retryAt) {
        await this.store.markWaiting(runId, error.retryAt, `Esperando cuota de IA hasta ${error.retryAt.toISOString()}`);
        await this.jobs.enqueueSuggestions(runId, Math.max(1_000, error.retryAt.getTime() - this.clock.now().getTime()), `w${error.retryAt.getTime()}`);
        return;
      }
      const policy = error.attempts.every((a) => a.outcome === 'SKIPPED');
      await this.store.markFailed(
        runId,
        policy ? 'AI_NO_PROVIDER' : 'AI_INVALID_OUTPUT',
        policy ? 'Ningún proveedor de IA puede procesar este contenido' : 'La IA no produjo sugerencias válidas',
      );
    }
  }
}

/** Read side: latest suggestions and the concept map, for whoever can read the session. */
@Injectable()
export class SessionVisualQueries {
  constructor(
    @Inject(SUGGESTION_STORE) private readonly store: SuggestionStore,
    @Inject(SESSION_CONTENT) private readonly sessions: SessionContentSource,
    @Inject(CONCEPT_MAP_SOURCE) private readonly conceptMaps: ConceptMapSource,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async latestSuggestions(actor: Principal, sessionId: string): Promise<SuggestionRun | null> {
    await this.authorize(actor, sessionId);
    return this.store.latest(sessionId);
  }

  /** Students see verified concepts only; reviewers also see candidates (marked). */
  async conceptMap(actor: Principal, sessionId: string): Promise<ConceptMap> {
    await this.authorize(actor, sessionId);
    const reviewer = accessScope(actor, 'content:write', this.clock.now()).kind === 'ALL';
    return this.conceptMaps.forSession(sessionId, reviewer);
  }

  private async authorize(actor: Principal, sessionId: string): Promise<void> {
    const session = await this.sessions.forSession(sessionId);
    const subject = session && asSubject('Content', { categoryAncestorIds: [...session.categoryAncestorIds] });
    if (!subject || !buildAbility(actor, this.clock.now()).can('read', subject)) throw new SchematicNotFound();
  }
}
