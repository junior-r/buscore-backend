/** A user's WebAuthn credential (passkey). Only the public key is kept. */
export interface Passkey {
  readonly id: string;
  readonly userId: string;
  /** base64url credential id */
  readonly credentialId: string;
  readonly publicKey: Uint8Array;
  readonly counter: number;
  readonly transports: readonly string[];
  /** 'singleDevice' | 'multiDevice' (synced, e.g. Google Password Manager, iCloud Keychain) */
  readonly deviceType: string;
  readonly backedUp: boolean;
  readonly name: string;
  readonly createdAt: Date;
  readonly lastUsedAt: Date | null;
}

export type ChallengePurpose = 'REGISTER' | 'SIGN_IN';

export interface WebauthnChallenge {
  readonly id: string;
  readonly purpose: ChallengePurpose;
  readonly challenge: string;
  /** Set for REGISTER (the signed-in user); null for SIGN_IN (the passkey names the user). */
  readonly userId: string | null;
  readonly expiresAt: Date;
}

/** How long a ceremony may take between options and verification. */
export const CHALLENGE_TTL_MS = 5 * 60_000;
export const MAX_PASSKEYS_PER_USER = 10;
