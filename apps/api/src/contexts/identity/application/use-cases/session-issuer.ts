import { Inject, Injectable } from '@nestjs/common';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared-kernel/application/id-generator.port';
import { ACCESS_TOKENS, type AccessTokens } from '../ports/access-token.port';
import type { NewRefreshToken } from '../ports/refresh-token.repository';
import { SECURE_TOKENS, type SecureTokens } from '../ports/secure-tokens.port';
import { IDENTITY_SETTINGS, type IdentitySettings } from '../identity.settings';

const DAY_MS = 86_400_000;

/** Tokens handed to the client. The raw refresh token exists only here and in the response. */
export interface IssuedSession {
  readonly userId: string;
  readonly sessionId: string;
  readonly accessToken: string;
  readonly accessTokenExpiresAt: Date;
  readonly refreshToken: string;
  readonly refreshTokenExpiresAt: Date;
}

export interface MintedRefreshToken {
  readonly record: NewRefreshToken;
  readonly raw: string;
}

/** Creates refresh tokens (one family per sign-in) and the matching access token. */
@Injectable()
export class SessionIssuer {
  constructor(
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(SECURE_TOKENS) private readonly tokens: SecureTokens,
    @Inject(ACCESS_TOKENS) private readonly accessTokens: AccessTokens,
    @Inject(IDENTITY_SETTINGS) private readonly settings: IdentitySettings,
  ) {}

  newFamilyId(): string {
    return this.ids.next();
  }

  mintRefreshToken(userId: string, familyId: string, deviceLabel: string | null, now: Date): MintedRefreshToken {
    const { token, hash } = this.tokens.generate();
    return {
      raw: token,
      record: {
        id: this.ids.next(),
        userId,
        familyId,
        deviceLabel,
        tokenHash: hash,
        expiresAt: new Date(now.getTime() + this.settings.refreshTokenTtlDays * DAY_MS),
      },
    };
  }

  async complete(refresh: MintedRefreshToken): Promise<IssuedSession> {
    const { userId, familyId } = refresh.record;
    const access = await this.accessTokens.issue({ userId, sessionId: familyId });
    return {
      userId,
      sessionId: familyId,
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt,
      refreshToken: refresh.raw,
      refreshTokenExpiresAt: refresh.record.expiresAt,
    };
  }
}
