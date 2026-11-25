export const INBOX = Symbol('INBOX');

export interface InboxEntry {
  readonly source: string;
  readonly messageId: string;
  readonly payload: Record<string, unknown>;
  readonly processedAt: Date | null;
}

/** Inbox for external events (PROJECT_PROPOSAL §6.8): stored once, processed asynchronously. */
export interface Inbox {
  /** True if this message is new; false for a duplicate delivery. */
  record(source: string, messageId: string, payload: Record<string, unknown>): Promise<boolean>;
  get(source: string, messageId: string): Promise<InboxEntry | null>;
  markProcessed(source: string, messageId: string): Promise<void>;
  recordFailure(source: string, messageId: string, error: string): Promise<void>;
  listUnprocessed(receivedBefore: Date, limit: number): Promise<{ source: string; messageId: string }[]>;
}
