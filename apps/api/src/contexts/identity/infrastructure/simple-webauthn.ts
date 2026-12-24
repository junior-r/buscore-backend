import { Logger } from '@nestjs/common';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
  type WebAuthnCredential,
} from '@simplewebauthn/server';
import { z } from 'zod';
import type { Passkey } from '../domain/passkey';
import type { CeremonyOptions, CredentialJson, RegistrationUser, VerifiedRegistration, WebAuthn } from '../application/ports/webauthn.port';

export interface RelyingParty {
  /** Shown by the authenticator, e.g. "BusCore". */
  readonly name: string;
  /** Host of the public URL, e.g. buscore.juniorz.dev (localhost in dev). */
  readonly id: string;
  /** Origin the browser reports, e.g. https://buscore.juniorz.dev */
  readonly origin: string;
}

const TIMEOUT_MS = 120_000;
const b64url = z.string().regex(/^[A-Za-z0-9_-]+$/).max(4096);
const credentialSchema = z.object({ id: b64url, rawId: b64url, type: z.literal('public-key'), response: z.record(z.string(), z.unknown()) }).loose();
const TRANSPORTS = new Set<string>(['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb']);

export const relyingPartyFrom = (publicBaseUrl: string): RelyingParty => {
  const url = new URL(publicBaseUrl);
  return { name: 'BusCore', id: url.hostname, origin: url.origin };
};

/**
 * WebAuthn with @simplewebauthn/server (MIT). Discoverable credentials and user verification are
 * required: the authenticator checks a biometric or the device PIN (Windows Hello, Touch ID,
 * Android screen lock). No attestation is requested, so no device data is collected.
 */
export class SimpleWebAuthn implements WebAuthn {
  private readonly logger = new Logger(SimpleWebAuthn.name);

  constructor(private readonly rp: RelyingParty) {}

  async registrationOptions(user: RegistrationUser): Promise<CeremonyOptions> {
    return generateRegistrationOptions({
      rpName: this.rp.name,
      rpID: this.rp.id,
      userName: user.email,
      userDisplayName: user.displayName,
      userID: new TextEncoder().encode(user.userId),
      attestationType: 'none',
      timeout: TIMEOUT_MS,
      excludeCredentials: user.existingCredentialIds.map((id) => ({ id })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    }) as unknown as Promise<CeremonyOptions>;
  }

  async verifyRegistration(response: CredentialJson, expectedChallenge: string): Promise<VerifiedRegistration | null> {
    const parsed = credentialSchema.safeParse(response);
    if (!parsed.success) return null;
    try {
      const result = await verifyRegistrationResponse({
        response: parsed.data as unknown as RegistrationResponseJSON,
        expectedChallenge,
        expectedOrigin: this.rp.origin,
        expectedRPID: this.rp.id,
        requireUserVerification: true,
      });
      if (!result.verified) return null;
      const { credential, credentialDeviceType, credentialBackedUp } = result.registrationInfo;
      return {
        credentialId: credential.id,
        publicKey: credential.publicKey,
        counter: credential.counter,
        transports: (credential.transports ?? []).filter((t) => TRANSPORTS.has(t)),
        deviceType: credentialDeviceType,
        backedUp: credentialBackedUp,
      };
    } catch (error) {
      this.logger.debug(`registration rejected: ${(error as Error).message}`);
      return null;
    }
  }

  async signInOptions(): Promise<CeremonyOptions> {
    return generateAuthenticationOptions({
      rpID: this.rp.id,
      userVerification: 'required',
      timeout: TIMEOUT_MS,
      allowCredentials: [],
    }) as unknown as Promise<CeremonyOptions>;
  }

  credentialIdOf(response: CredentialJson): string | null {
    const parsed = credentialSchema.safeParse(response);
    return parsed.success ? parsed.data.id : null;
  }

  async verifySignIn(response: CredentialJson, expectedChallenge: string, passkey: Passkey): Promise<{ newCounter: number } | null> {
    const parsed = credentialSchema.safeParse(response);
    if (!parsed.success) return null;
    try {
      const result = await verifyAuthenticationResponse({
        response: parsed.data as unknown as AuthenticationResponseJSON,
        expectedChallenge,
        expectedOrigin: this.rp.origin,
        expectedRPID: this.rp.id,
        requireUserVerification: true,
        credential: {
          id: passkey.credentialId,
          publicKey: new Uint8Array(passkey.publicKey),
          counter: passkey.counter,
          transports: passkey.transports as WebAuthnCredential['transports'],
        },
      });
      return result.verified ? { newCounter: result.authenticationInfo.newCounter } : null;
    } catch (error) {
      this.logger.debug(`sign-in rejected: ${(error as Error).message}`);
      return null;
    }
  }
}
