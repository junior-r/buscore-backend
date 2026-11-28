import type { RequestOrigin } from '../../../ai-gateway/application';
import type { PlacedBsg } from '../../domain/bsg';
import type { WaveDrom } from '../../domain/renderers';
import type { StudyContent, VisualKind, VisualSuggestions } from '../../domain/study-visuals';

export type SchematicStatus = 'PENDING' | 'WAITING_QUOTA' | 'READY' | 'FAILED';

/**
 * Why a visual (or suggestion run) is waiting or failed, for clients to pick their own wording
 * (`statusReason` stays as a human-readable log line).
 */
export const VISUAL_STATUS_CODES = ['AI_QUOTA_WAIT', 'TRANSCRIPT_NOT_READY', 'AI_NO_PROVIDER', 'AI_INVALID_OUTPUT', 'NOT_GROUNDED'] as const;
export type VisualStatusCode = (typeof VISUAL_STATUS_CODES)[number];

export interface Schematic {
  readonly id: string;
  readonly sessionId: string;
  readonly kind: VisualKind;
  readonly status: SchematicStatus;
  readonly statusReason: string | null;
  /** Set while WAITING_QUOTA or FAILED (null for rows from before codes existed). */
  readonly statusCode: VisualStatusCode | null;
  readonly title: string | null;
  /** What to focus on (from an AI suggestion). */
  readonly focus: string | null;
  /** Circuit kinds only. */
  readonly graph: PlacedBsg | null;
  /** Study kinds only (mind map, diagnostic flow, timeline, key components, simulation). */
  readonly content: StudyContent | null;
  readonly mermaid: string | null;
  readonly dot: string | null;
  readonly wavedrom: WaveDrom | null;
  readonly retryAt: Date | null;
  readonly requestedBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export const SCHEMATIC_STORE = Symbol('SCHEMATIC_STORE');

export interface SchematicStore {
  create(input: { id: string; sessionId: string; kind: VisualKind; focus: string | null; requestedBy: string }): Promise<void>;
  /** A PENDING or WAITING_QUOTA schematic of this kind for the session (requests are idempotent). */
  findActive(sessionId: string, kind: VisualKind): Promise<Schematic | null>;
  get(id: string): Promise<Schematic | null>;
  listBySession(sessionId: string): Promise<Schematic[]>;
  markReady(id: string, out: VisualOutput & { aiRunId: string }): Promise<void>;
  /** Code AI_QUOTA_WAIT. */
  markWaiting(id: string, retryAt: Date, reason: string): Promise<void>;
  markFailed(id: string, code: VisualStatusCode, reason: string): Promise<void>;
  /** WAITING_QUOTA whose retry time passed, and PENDING untouched since `staleBefore`. */
  listDue(now: Date, staleBefore: Date, limit: number): Promise<{ id: string; requestedBy: string }[]>;
}

/** What a generation stores: a circuit graph (with its renderings) or study content. */
export interface VisualOutput {
  readonly title: string;
  readonly graph: PlacedBsg | null;
  readonly content: StudyContent | null;
  readonly mermaid: string | null;
  readonly dot: string | null;
  readonly wavedrom: WaveDrom | null;
}

export type SuggestedVisual = VisualSuggestions['suggestions'][number];

export interface SuggestionRun {
  readonly id: string;
  readonly sessionId: string;
  readonly status: SchematicStatus;
  readonly statusReason: string | null;
  readonly statusCode: VisualStatusCode | null;
  readonly items: readonly SuggestedVisual[] | null;
  readonly requestedBy: string;
  readonly retryAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export const SUGGESTION_STORE = Symbol('SUGGESTION_STORE');

/** Same lifecycle as schematics (PENDING → READY | WAITING_QUOTA → … | FAILED). */
export interface SuggestionStore {
  create(input: { id: string; sessionId: string; requestedBy: string }): Promise<void>;
  findActive(sessionId: string): Promise<SuggestionRun | null>;
  /** Newest run of the session, any status. */
  latest(sessionId: string): Promise<SuggestionRun | null>;
  get(id: string): Promise<SuggestionRun | null>;
  markReady(id: string, items: readonly SuggestedVisual[], aiRunId: string): Promise<void>;
  markWaiting(id: string, retryAt: Date, reason: string): Promise<void>;
  markFailed(id: string, code: VisualStatusCode, reason: string): Promise<void>;
  listDue(now: Date, staleBefore: Date, limit: number): Promise<{ id: string }[]>;
}

export interface ConceptMap {
  readonly nodes: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly definition: string;
    readonly verified: boolean;
    readonly mentions: number;
    /** First time the class talks about it (class audio time). */
    readonly firstMs: number | null;
  }[];
  readonly edges: readonly { readonly from: string; readonly to: string; readonly type: string }[];
}

export const CONCEPT_MAP_SOURCE = Symbol('CONCEPT_MAP_SOURCE');

/** Concepts mentioned in a session's current transcripts and the relations between them. */
export interface ConceptMapSource {
  forSession(sessionId: string, includeCandidates: boolean): Promise<ConceptMap>;
}

export const SESSION_CONTENT = Symbol('SESSION_CONTENT');

export interface SessionContent {
  readonly sessionId: string;
  readonly title: string;
  readonly topicName: string;
  readonly categoryNames: readonly string[];
  readonly categoryAncestorIds: readonly string[];
  /** The session's content belongs to the system owner (claude-cli may process it). */
  readonly ownedBySystemOwner: boolean;
  readonly externalAiAllowed: boolean;
  /** Current transcript, empty when there is none yet. */
  readonly segments: readonly { readonly idx: number; readonly startMs: number; readonly text: string }[];
  /** VERIFIED concepts mentioned in this session (nodes may link to them). */
  readonly conceptNames: readonly string[];
}

export interface SessionContentSource {
  forSession(sessionId: string): Promise<SessionContent | null>;
  /** Whether a user is the system owner (OWNER role): decides OWNER vs MEMBER origin. */
  isSystemOwner(userId: string): Promise<boolean>;
}

export const SCHEMATIC_JOBS = Symbol('SCHEMATIC_JOBS');

export interface SchematicJobs {
  /** Deterministic job id `schematic.<id>.<run>`; `delayMs` > 0 while waiting for AI quota. */
  enqueue(schematicId: string, delayMs: number, run: string): Promise<void>;
  /** Same for a suggestion run: `suggest.<id>.<run>`. */
  enqueueSuggestions(runId: string, delayMs: number, run: string): Promise<void>;
}

export type { RequestOrigin };
