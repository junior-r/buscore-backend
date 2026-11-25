import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { AUDIT_LOG, type AuditLog } from '../ports/audit-log.port';
import { REFRESH_TOKEN_REPOSITORY, type RefreshTokenRepository } from '../ports/refresh-token.repository';
import { SECURE_TOKENS, type SecureTokens } from '../ports/secure-tokens.port';

/** Ends one session (refresh-token family). Idempotent: unknown or revoked tokens are ignored. */
@Injectable()
export class SignOut {
  constructor(
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(SECURE_TOKENS) private readonly tokens: SecureTokens,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(input: { refreshToken: string; ip?: string }): Promise<void> {
    const stored = await this.refreshTokens.findByHash(this.tokens.hash(input.refreshToken));
    if (!stored) return;
    await this.refreshTokens.revokeFamily(stored.familyId, this.clock.now());
    await this.audit.record({ actorId: stored.userId, action: 'auth.sign_out', targetType: 'Session', targetId: stored.familyId, ip: input.ip });
  }
}
