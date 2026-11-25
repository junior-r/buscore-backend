export const AUDIT_LOG = Symbol('AUDIT_LOG');

export interface AuditEntry {
  readonly actorId: string | null;
  readonly action: string;
  readonly targetType?: string;
  readonly targetId?: string;
  /** Never put secrets, tokens, passwords or password hashes here. */
  readonly metadata?: Record<string, unknown>;
  readonly ip?: string;
}

export interface AuditLog {
  record(entry: AuditEntry): Promise<void>;
}
