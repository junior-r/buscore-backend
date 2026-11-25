import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { calculateJwkThumbprint, exportJWK, jwtVerify, SignJWT } from 'jose';
import type { Clock } from '../../../shared-kernel/application/clock.port';
import type { AccessTokenClaims, AccessTokens, IssuedAccessToken } from '../application/ports/access-token.port';

export interface JoseAccessTokenOptions {
  /** Ed25519 PKCS#8 PEM. Undefined only outside production: an ephemeral key is generated. */
  readonly privateKeyPem?: string;
  readonly issuer: string;
  readonly audience: string;
  readonly ttlSeconds: number;
}

const ALG = 'EdDSA';

/** Access JWTs signed with Ed25519 (EdDSA), `kid` = JWK thumbprint for key rotation. */
export class JoseAccessTokens implements AccessTokens {
  private constructor(
    private readonly privateKey: KeyObject,
    private readonly publicKey: KeyObject,
    readonly kid: string,
    private readonly options: JoseAccessTokenOptions,
    private readonly clock: Clock,
  ) {}

  static async create(options: JoseAccessTokenOptions, clock: Clock): Promise<JoseAccessTokens> {
    const privateKey = options.privateKeyPem
      ? createPrivateKey(options.privateKeyPem)
      : generateKeyPairSync('ed25519').privateKey;
    if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('JWT private key must be Ed25519');
    const publicKey = createPublicKey(privateKey);
    const kid = await calculateJwkThumbprint(await exportJWK(publicKey));
    return new JoseAccessTokens(privateKey, publicKey, kid, options, clock);
  }

  async issue(claims: AccessTokenClaims): Promise<IssuedAccessToken> {
    const issuedAt = Math.floor(this.clock.now().getTime() / 1000);
    const exp = issuedAt + this.options.ttlSeconds;
    const token = await new SignJWT({ sid: claims.sessionId })
      .setProtectedHeader({ alg: ALG, kid: this.kid, typ: 'at+jwt' })
      .setSubject(claims.userId)
      .setIssuer(this.options.issuer)
      .setAudience(this.options.audience)
      .setIssuedAt(issuedAt)
      .setExpirationTime(exp)
      .sign(this.privateKey);
    return { token, expiresAt: new Date(exp * 1000) };
  }

  async verify(token: string): Promise<AccessTokenClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.publicKey, {
        algorithms: [ALG],
        issuer: this.options.issuer,
        audience: this.options.audience,
        typ: 'at+jwt',
        currentDate: this.clock.now(),
      });
      if (typeof payload.sub !== 'string' || typeof payload['sid'] !== 'string') return null;
      return { userId: payload.sub, sessionId: payload['sid'] };
    } catch {
      return null;
    }
  }
}
