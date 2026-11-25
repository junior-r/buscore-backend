import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../shared-kernel/application/clock.port';
import { DomainError } from '../../../shared-kernel/domain/domain-error';
import { AiUnavailable, STRUCTURED_GENERATOR, type StructuredGenerator, type TaskClass } from '../../ai-gateway/application';
import type { Principal } from '../../identity/application';
import { HybridSearch, type SearchHit } from '../../search/application';
import { decide, groundedAnswerSchema, stripCitations, type AnswerMode } from '../domain/answer';

export const QA_PROMPT = { id: 'grounded-answer', version: 'v1' } as const;
const EXCERPTS = 6;

export const QA_POLICY = Symbol('QA_POLICY');

export interface QaPolicy {
  /** Sessions whose category allows external AI (PROJECT_PROPOSAL §5.15). */
  externalAiAllowed(sessionIds: readonly string[]): Promise<Set<string>>;
  isSystemOwner(userId: string): Promise<boolean>;
}

export class QuestionTooShort extends DomainError {
  readonly code = 'QUESTION_TOO_SHORT';
  readonly kind = 'INVALID' as const;
  constructor() {
    super('Ask with at least a few words');
  }
}

export interface Citation {
  readonly n: number;
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly startMs: number | null;
  readonly snippet: string;
}

export interface QaResult {
  readonly question: string;
  readonly mode: AnswerMode;
  readonly answer: string | null;
  /** ≤ 60 words, no citation marks: for TTS. */
  readonly short: string | null;
  readonly citations: readonly Citation[];
  /** Ranked lecture moments (always returned: the answer's evidence, or the fallback). */
  readonly excerpts: readonly Citation[];
  /** Why there is no generated answer (quota, provider policy), for the UI. */
  readonly degradedReason: string | null;
}

/**
 * Ask BusCore: hybrid retrieval inside the caller's scope, then one grounded answer from the
 * gateway (task QA or VOICE_ANSWER: OpenRouter :free first; the owner's subscription CLI only for
 * the owner's own questions, never for classmates or voice). No AI quota → ranked excerpts.
 */
@Injectable()
export class AskQuestion {
  private readonly log = new Logger('AskQuestion');

  constructor(
    private readonly search: HybridSearch,
    @Inject(STRUCTURED_GENERATOR) private readonly generator: StructuredGenerator,
    @Inject(QA_POLICY) private readonly policy: QaPolicy,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(actor: Principal, input: { question: string; topicId?: string; task?: Extract<TaskClass, 'QA' | 'VOICE_ANSWER'> }): Promise<QaResult> {
    const question = input.question.replace(/\s+/g, ' ').trim().slice(0, 500);
    if (question.length < 3) throw new QuestionTooShort();
    const found = await this.search.execute(actor, { q: question, topicId: input.topicId, limit: EXCERPTS * 2 });
    // Chunks and unindexed segments carry lecture text; title-only matches do not help an answer.
    const hits = found.hits.filter((h) => h.segment !== null).slice(0, EXCERPTS);
    const excerpts = hits.map((h, i) => toCitation(h, i + 1));
    if (hits.length === 0) return { question, mode: 'NOT_COVERED', answer: null, short: null, citations: [], excerpts, degradedReason: null };

    const allowed = await this.policy.externalAiAllowed([...new Set(hits.map((h) => h.sessionId))]);
    const usable = hits.filter((h) => allowed.has(h.sessionId));
    if (usable.length === 0) return { question, mode: 'EXCERPTS_ONLY', answer: null, short: null, citations: [], excerpts, degradedReason: 'Estas clases no permiten IA externa.' };

    const numbered = usable.map((h, i) => toCitation(h, i + 1));
    const task = input.task ?? 'QA';
    try {
      const result = await this.generator.generate(
        {
          promptId: QA_PROMPT.id,
          promptVersion: QA_PROMPT.version,
          input: {
            question,
            excerpts: usable.map((h, i) => `[${i + 1}] (${h.sessionTitle}) ${h.passage}`).join('\n\n'),
          },
          schema: groundedAnswerSchema,
          schemaName: 'grounded_answer_v1',
        },
        {
          task,
          origin: (await this.policy.isSystemOwner(actor.userId)) ? 'OWNER' : 'MEMBER',
          originUserId: actor.userId,
          externalAiAllowed: true,
          deadline: new Date(this.clock.now().getTime() + (task === 'VOICE_ANSWER' ? 20_000 : 60_000)),
        },
      );
      const { mode, citations } = decide(result.value, numbered.length);
      if (mode === 'EXCERPTS_ONLY') {
        this.log.warn(`answer without valid citations discarded (${result.provider})`);
        return { question, mode, answer: null, short: null, citations: [], excerpts: numbered, degradedReason: 'La respuesta no citaba las clases.' };
      }
      return {
        question,
        mode,
        answer: result.value.answer,
        short: stripCitations(result.value.short || result.value.answer).split(/\s+/).slice(0, 60).join(' '),
        citations: citations.map((n) => numbered[n - 1]!),
        excerpts: numbered,
        degradedReason: null,
      };
    } catch (error) {
      if (!(error instanceof AiUnavailable)) throw error;
      const reason = error.retryAt ? `Sin cuota de IA hasta ${error.retryAt.toISOString()}; estos son los momentos más relevantes.` : 'Ningún proveedor de IA está disponible.';
      return { question, mode: 'EXCERPTS_ONLY', answer: null, short: null, citations: [], excerpts: numbered, degradedReason: reason };
    }
  }
}

function toCitation(h: SearchHit, n: number): Citation {
  return { n, sessionId: h.sessionId, sessionTitle: h.sessionTitle, startMs: h.segment?.startMs ?? null, snippet: h.snippet };
}
