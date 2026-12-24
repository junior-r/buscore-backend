import type { ChallengePurpose, Passkey, WebauthnChallenge } from '../../domain/passkey';

export const PASSKEY_REPOSITORY = Symbol('PASSKEY_REPOSITORY');

export interface PasskeyRepository {
  create(passkey: Passkey): Promise<void>;
  listByUser(userId: string): Promise<Passkey[]>;
  findByCredentialId(credentialId: string): Promise<Passkey | null>;
  /** Stores the new signature counter and the time of use. */
  recordUse(id: string, counter: number, at: Date): Promise<void>;
  /** Returns false when the user has no passkey with this id. */
  delete(userId: string, id: string): Promise<boolean>;

  saveChallenge(challenge: WebauthnChallenge): Promise<void>;
  /**
   * Deletes and returns the challenge if it exists, has this purpose and has not expired. A second
   * call for the same id returns null, so every challenge is verified at most once.
   */
  consumeChallenge(id: string, purpose: ChallengePurpose, now: Date): Promise<WebauthnChallenge | null>;
}
