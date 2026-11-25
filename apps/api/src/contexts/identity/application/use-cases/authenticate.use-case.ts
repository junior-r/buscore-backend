import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import type { Principal } from '../../domain/principal';
import { ACCESS_TOKENS, type AccessTokens } from '../ports/access-token.port';
import { REFRESH_TOKEN_REPOSITORY, type RefreshTokenRepository } from '../ports/refresh-token.repository';
import { USER_REPOSITORY, type UserRepository } from '../ports/user.repository';

export interface Authenticated {
  readonly principal: Principal;
  readonly sessionId: string;
}

/**
 * Turns an access token into a principal. Roles and grants are read fresh on every request, and
 * the session must still be active, so disabling a user, changing grants or signing out takes
 * effect at once instead of after the token's 15 minutes.
 */
@Injectable()
export class Authenticate {
  constructor(
    @Inject(ACCESS_TOKENS) private readonly accessTokens: AccessTokens,
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(accessToken: string): Promise<Authenticated | null> {
    const claims = await this.accessTokens.verify(accessToken);
    if (!claims) return null;
    if (!(await this.refreshTokens.isFamilyActive(claims.sessionId, this.clock.now()))) return null;
    const principal = await this.users.findActivePrincipal(claims.userId);
    return principal ? { principal, sessionId: claims.sessionId } : null;
  }
}
