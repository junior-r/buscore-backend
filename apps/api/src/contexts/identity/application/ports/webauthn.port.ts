import type { Passkey } from '../../domain/passkey';

export const WEBAUTHN = Symbol('WEBAUTHN');

/** WebAuthn JSON as the browser sends it (`PublicKeyCredential.toJSON()`); checked by the adapter. */
export type CredentialJson = Record<string, unknown>;
/** Options passed as-is to `navigator.credentials.create()/get()` (WebAuthn JSON). */
export type CeremonyOptions = Record<string, unknown> & { readonly challenge: string };

export interface RegistrationUser {
  readonly userId: string;
  readonly email: string;
  readonly displayName: string;
  readonly existingCredentialIds: readonly string[];
}

export interface VerifiedRegistration {
  readonly credentialId: string;
  readonly publicKey: Uint8Array;
  readonly counter: number;
  readonly transports: readonly string[];
  readonly deviceType: string;
  readonly backedUp: boolean;
}

/**
 * Relying-party side of WebAuthn. Both verifications require user verification (biometrics or
 * device PIN) and check origin, RP id and the expected challenge. They return null when invalid.
 */
export interface WebAuthn {
  registrationOptions(user: RegistrationUser): Promise<CeremonyOptions>;
  verifyRegistration(response: CredentialJson, expectedChallenge: string): Promise<VerifiedRegistration | null>;
  signInOptions(): Promise<CeremonyOptions>;
  /** The credential id the response claims, to find the stored passkey; null if malformed. */
  credentialIdOf(response: CredentialJson): string | null;
  /** Returns the authenticator's new signature counter. */
  verifySignIn(response: CredentialJson, expectedChallenge: string, passkey: Passkey): Promise<{ newCounter: number } | null>;
}
