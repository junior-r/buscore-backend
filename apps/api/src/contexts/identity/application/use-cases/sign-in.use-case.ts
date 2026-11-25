import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../../shared-kernel/application/unit-of-work.port';
import { AccountDisabled, InvalidCredentials } from '../../domain/identity-errors';
import { normalizeEmail } from '../../domain/password-policy';
import { AUDIT_LOG, type AuditLog } from '../ports/audit-log.port';
import { PASSWORD_HASHER, type PasswordHasher } from '../ports/password-hasher.port';
import { REFRESH_TOKEN_REPOSITORY, type RefreshTokenRepository } from '../ports/refresh-token.repository';
import { USER_REPOSITORY, type UserRepository } from '../ports/user.repository';
import { SessionIssuer, type IssuedSession } from './session-issuer';

export interface SignInInput {
  readonly email: string;
  readonly password: string;
  readonly deviceLabel?: string | null;
  readonly ip?: string;
}

@Injectable()
export class SignIn {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly sessions: SessionIssuer,
  ) {}

  async execute(input: SignInInput): Promise<IssuedSession> {
    const credentials = await this.users.findCredentialsByEmail(normalizeEmail(input.email));
    if (!credentials) {
      await this.hasher.verifyDummy(input.password);
      throw new InvalidCredentials();
    }
    if (!(await this.hasher.verify(credentials.passwordHash, input.password))) {
      await this.audit.record({ actorId: credentials.id, action: 'auth.sign_in_failed', targetType: 'User', targetId: credentials.id, ip: input.ip });
      throw new InvalidCredentials();
    }
    // Checked after the password, so the account status is not revealed without it.
    if (credentials.status !== 'ACTIVE') throw new AccountDisabled();

    const now = this.clock.now();
    const refresh = this.sessions.mintRefreshToken(credentials.id, this.sessions.newFamilyId(), input.deviceLabel ?? null, now);
    await this.uow.run(async () => {
      await this.refreshTokens.create(refresh.record);
      await this.users.recordLogin(credentials.id, now);
      await this.audit.record({ actorId: credentials.id, action: 'auth.sign_in', targetType: 'User', targetId: credentials.id, ip: input.ip });
    });
    return this.sessions.complete(refresh);
  }
}
