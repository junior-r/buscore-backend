export const OUTBOX = Symbol('OUTBOX');

export interface OutboxMessage {
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

/**
 * Transactional outbox (PROJECT_PROPOSAL §6.8). Call inside `UnitOfWork.run`, with the state
 * change it describes, so the event exists if and only if the change was committed.
 */
export interface Outbox {
  add(message: OutboxMessage): Promise<void>;
}
