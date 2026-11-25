import type { AccessScope } from '../../../../shared-kernel/domain/access-scope';
import type { ConceptKind, ConceptStatus, RelationType } from '../../domain/concept';

export const CONCEPT_READ_MODEL = Symbol('CONCEPT_READ_MODEL');

export interface ConceptSummary {
  readonly id: string;
  readonly canonicalName: string;
  readonly kind: ConceptKind;
  readonly definition: string;
  readonly status: ConceptStatus;
  readonly mentionCount: number;
  readonly sessionCount: number;
  readonly suggestedMerge: { readonly id: string; readonly canonicalName: string } | null;
}

export interface ConceptMentionView {
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly topic: { readonly id: string; readonly name: string };
  readonly segmentFrom: number;
  readonly startMs: number;
  readonly quote: string;
  readonly groundingScore: number;
}

export interface ConceptDetail extends ConceptSummary {
  readonly partNumbers: readonly string[];
  readonly aliases: readonly string[];
  readonly reviewed: boolean;
  readonly mentions: readonly ConceptMentionView[];
  readonly relations: readonly {
    readonly type: RelationType;
    readonly direction: 'OUT' | 'IN';
    readonly status: ConceptStatus;
    readonly concept: { readonly id: string; readonly canonicalName: string; readonly kind: ConceptKind };
  }[];
  readonly measurements: readonly {
    readonly subject: string;
    readonly quantity: string;
    readonly value: number;
    readonly unit: string;
    readonly condition: string | null;
    readonly sessionId: string;
    readonly startMs: number;
  }[];
}

export interface ConceptFilter {
  readonly scope: AccessScope;
  /** Statuses the caller may see (students: VERIFIED only). */
  readonly statuses: readonly ConceptStatus[];
  /** Only grounded mentions/relations for non-reviewers. */
  readonly minGrounding: number;
  readonly q?: string;
  readonly kind?: ConceptKind;
  readonly topicId?: string;
  readonly sessionId?: string;
  readonly reviewQueue?: boolean;
  readonly limit: number;
}

export interface ConceptReadModel {
  list(filter: ConceptFilter): Promise<ConceptSummary[]>;
  get(id: string, filter: Omit<ConceptFilter, 'limit'>): Promise<ConceptDetail | null>;
}

export const CONCEPT_REVIEW = Symbol('CONCEPT_REVIEW');

export interface ConceptReviewStore {
  status(id: string): Promise<{ status: ConceptStatus; kind: ConceptKind } | null>;
  approve(id: string, reviewerId: string, at: Date): Promise<void>;
  reject(id: string, reviewerId: string, at: Date): Promise<void>;
  /** Moves aliases, mentions, relations and measurements to `intoId`; marks `id` MERGED. */
  merge(id: string, intoId: string, reviewerId: string, at: Date): Promise<void>;
}
