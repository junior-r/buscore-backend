export const SESSION_COMMANDS = Symbol('SESSION_COMMANDS');

export interface NewSession {
  readonly id: string;
  readonly topicId: string;
  readonly ownerId: string;
  readonly title: string;
  readonly language: string;
  readonly heldOn: Date | null;
}

export interface EditableSession {
  readonly id: string;
  readonly ownerId: string;
  readonly topicId: string;
  readonly timelineVersion: number;
  /** Current audio, in order. */
  readonly assetIds: readonly string[];
}

/** Writes on class sessions owned by the lectures context. Call inside a unit of work. */
export interface SessionCommands {
  createSession(session: NewSession): Promise<void>;
  editable(sessionId: string): Promise<EditableSession | null>;
  /** Positions follow `assetIds`; conditional on the version. False when someone changed it first. */
  reorder(sessionId: string, assetIds: readonly string[], expectedVersion: number): Promise<boolean>;
  /** BUSY while the audio is still being processed. Renumbers the rest and bumps the version. */
  removeAsset(sessionId: string, assetId: string): Promise<'REMOVED' | 'NOT_FOUND' | 'BUSY'>;
}
