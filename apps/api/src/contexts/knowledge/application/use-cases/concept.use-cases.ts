import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { DomainError } from '../../../../shared-kernel/domain/domain-error';
import { accessScope, AUDIT_LOG, type AuditLog, type Principal } from '../../../identity/application';
import type { ConceptKind, ConceptStatus } from '../../domain/concept';
import { GROUNDING_THRESHOLD } from '../../domain/grounding';
import { RefreshGlossary } from './refresh-glossary.use-case';
import { CONCEPT_READ_MODEL, CONCEPT_REVIEW, type ConceptDetail, type ConceptFilter, type ConceptReadModel, type ConceptReviewStore, type ConceptSummary } from '../ports/concept-read.port';

export class ConceptNotFound extends DomainError {
  readonly code = 'CONCEPT_NOT_FOUND';
  readonly kind = 'NOT_FOUND' as const;
  constructor() {
    super('Concept not found');
  }
}

export class ReviewNotAllowed extends DomainError {
  readonly code = 'REVIEW_NOT_ALLOWED';
  readonly kind = 'FORBIDDEN' as const;
  constructor() {
    super('Only reviewers with write access to all content can review concepts');
  }
}

export class InvalidMerge extends DomainError {
  readonly code = 'INVALID_MERGE';
  readonly kind = 'INVALID' as const;
  constructor(reason: string) {
    super(reason);
  }
}

/**
 * Reviewers (owner/admin: `content:write` over all content) see every status and ungrounded
 * evidence; everyone else sees only VERIFIED concepts and grounded mentions, inside their
 * category scope (PROJECT_PROPOSAL §5.3: unverified concepts stay hidden until approved).
 */
function visibility(actor: Principal, now: Date): Omit<ConceptFilter, 'limit'> & { reviewer: boolean } {
  const scope = accessScope(actor, 'content:read', now);
  const reviewer = accessScope(actor, 'content:write', now).kind === 'ALL';
  return { scope, reviewer, statuses: reviewer ? ['VERIFIED', 'UNVERIFIED', 'REJECTED'] : ['VERIFIED'], minGrounding: reviewer ? 0 : GROUNDING_THRESHOLD };
}

@Injectable()
export class ConceptQueries {
  constructor(
    @Inject(CONCEPT_READ_MODEL) private readonly concepts: ConceptReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(actor: Principal, input: { q?: string; kind?: ConceptKind; topicId?: string; sessionId?: string; status?: ConceptStatus; limit: number }): Promise<ConceptSummary[]> {
    const v = visibility(actor, this.clock.now());
    if (v.scope.kind === 'NONE') return [];
    const statuses = input.status ? v.statuses.filter((s) => s === input.status) : v.statuses.filter((s) => s !== 'REJECTED');
    return this.concepts.list({ ...v, statuses, q: input.q?.trim() || undefined, kind: input.kind, topicId: input.topicId, sessionId: input.sessionId, limit: input.limit });
  }

  async get(actor: Principal, id: string): Promise<ConceptDetail> {
    const v = visibility(actor, this.clock.now());
    const concept = v.scope.kind === 'NONE' ? null : await this.concepts.get(id, v);
    if (!concept) throw new ConceptNotFound();
    return concept;
  }

  async reviewQueue(actor: Principal, limit: number): Promise<ConceptSummary[]> {
    const v = visibility(actor, this.clock.now());
    if (!v.reviewer) throw new ReviewNotAllowed();
    return this.concepts.list({ ...v, statuses: ['VERIFIED', 'UNVERIFIED'], reviewQueue: true, limit });
  }
}

export type ReviewAction = { action: 'APPROVE' } | { action: 'REJECT' } | { action: 'MERGE'; intoId: string };

/** Owner review queue actions (PROJECT_PROPOSAL §5.3, §7.2), audited. */
@Injectable()
export class ReviewConcept {
  constructor(
    @Inject(CONCEPT_REVIEW) private readonly store: ConceptReviewStore,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly glossary: RefreshGlossary,
  ) {}

  async execute(actor: Principal, id: string, input: ReviewAction): Promise<void> {
    const now = this.clock.now();
    if (accessScope(actor, 'content:write', now).kind !== 'ALL') throw new ReviewNotAllowed();
    const concept = await this.store.status(id);
    if (!concept || concept.status === 'MERGED') throw new ConceptNotFound();
    switch (input.action) {
      case 'APPROVE':
        await this.store.approve(id, actor.userId, now);
        break;
      case 'REJECT':
        await this.store.reject(id, actor.userId, now);
        break;
      case 'MERGE': {
        if (input.intoId === id) throw new InvalidMerge('A concept cannot be merged into itself');
        const target = await this.store.status(input.intoId);
        if (!target || target.status === 'MERGED' || target.status === 'REJECTED') throw new InvalidMerge('Merge target must be a live concept');
        if (target.kind !== concept.kind) throw new InvalidMerge('Only concepts of the same kind can be merged');
        await this.store.merge(id, input.intoId, actor.userId, now);
        break;
      }
    }
    // Approvals, rejections and merges change which aliases are verified synonyms.
    await this.glossary.execute();
    await this.audit.record({ actorId: actor.userId, action: `concept.${input.action.toLowerCase()}`, targetType: 'Concept', targetId: id, metadata: input.action === 'MERGE' ? { intoId: input.intoId } : {} });
  }
}
