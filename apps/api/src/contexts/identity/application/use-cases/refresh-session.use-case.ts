import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../../shared-kernel/application/unit-of-work.port';
import { RefreshTokenReused, SessionInvalid } from '../../domain/identity-errors';
import { refreshTokenState, type RefreshTokenRecord } from '../../domain/refresh-token';
import { AUDIT_LOG, type AuditLog } from '../ports/audit-log.port';
import { REFRESH_TOKEN_REPOSITORY, type RefreshTokenRepository } from '../ports/refresh-token.repository';
import { SECURE_TOKENS, type SecureTokens } from '../ports/secure-tokens.port';
import { USER_REPOSITORY, type UserRepository } from '../ports/user.repository';
import { SessionIssuer, type IssuedSession } from './session-issuer';

/**
 * Rotates a refresh token. Presenting a token that was already rotated (or signed out) is a
 * replay: the whole family is revoked, which also ends its access tokens (PROJECT_PROPOSAL §8.3).
 */
@Injectable()
export class RefreshSession {
  constructor(
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(SECURE_TOKENS) private readonly tokens: SecureTokens,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly sessions: SessionIssuer,
  ) {}

  async execute(input: { refreshToken: string; ip?: string }): Promise<IssuedSession> {
    const now = this.clock.now();
    const stored = await this.refreshTokens.findByHash(this.tokens.hash(input.refreshToken));
    if (!stored) throw new SessionInvalid();

    const state = refreshTokenState(stored, now);
    if (state === 'REUSED') return this.rejectReplay(stored, now, input.ip);
    if (state === 'EXPIRED') throw new SessionInvalid();

    if (!(await this.users.findActivePrincipal(stored.userId))) {
      await this.refreshTokens.revokeFamily(stored.familyId, now);
      throw new SessionInvalid();
    }

    const next = this.sessions.mintRefreshToken(stored.userId, stored.familyId, stored.deviceLabel, now);
    const rotated = await this.uow.run(() => this.refreshTokens.rotate(stored.id, next.record, now));
    if (!rotated) return this.rejectReplay(stored, now, input.ip);
    return this.sessions.complete(next);
  }

  /** Revocation is committed on its own, before the error, so it is never rolled back. */
  private async rejectReplay(stored: RefreshTokenRecord, now: Date, ip?: string): Promise<never> {
    await this.refreshTokens.revokeFamily(stored.familyId, now);
    await this.audit.record({
      actorId: stored.userId,
      action: 'auth.refresh_reuse_detected',
      targetType: 'Session',
      targetId: stored.familyId,
      ip,
    });
    throw new RefreshTokenReused();
  }
}
