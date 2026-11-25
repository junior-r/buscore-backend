import type { RequestOrigin } from '../../../ai-gateway/application';
import type { Bsg, SchematicKind } from '../../domain/bsg';
import type { WaveDrom } from '../../domain/renderers';

export type SchematicStatus = 'PENDING' | 'WAITING_QUOTA' | 'READY' | 'FAILED';

export interface Schematic {
  readonly id: string;
  readonly sessionId: string;
  readonly kind: SchematicKind;
  readonly status: SchematicStatus;
  readonly statusReason: string | null;
  readonly title: string | null;
  readonly graph: Bsg | null;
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
  create(input: { id: string; sessionId: string; kind: SchematicKind; requestedBy: string }): Promise<void>;
  /** A PENDING or WAITING_QUOTA schematic of this kind for the session (requests are idempotent). */
  findActive(sessionId: string, kind: SchematicKind): Promise<Schematic | null>;
  get(id: string): Promise<Schematic | null>;
  listBySession(sessionId: string): Promise<Schematic[]>;
  markReady(id: string, out: { title: string; graph: Bsg; mermaid: string; dot: string; wavedrom: WaveDrom | null; aiRunId: string }): Promise<void>;
  markWaiting(id: string, retryAt: Date, reason: string): Promise<void>;
  markFailed(id: string, reason: string): Promise<void>;
  /** WAITING_QUOTA whose retry time passed, and PENDING untouched since `staleBefore`. */
  listDue(now: Date, staleBefore: Date, limit: number): Promise<{ id: string; requestedBy: string }[]>;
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
}

export type { RequestOrigin };
