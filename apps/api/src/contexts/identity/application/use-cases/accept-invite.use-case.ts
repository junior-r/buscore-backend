import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared-kernel/application/id-generator.port';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../../shared-kernel/application/unit-of-work.port';
import { EmailAlreadyRegistered, InviteExpired, InviteInvalid, WeakPassword } from '../../domain/identity-errors';
import { inviteState } from '../../domain/invite';
import { isAcceptablePassword } from '../../domain/password-policy';
import { AUDIT_LOG, type AuditLog } from '../ports/audit-log.port';
import { INVITE_REPOSITORY, type InviteRepository } from '../ports/invite.repository';
import { PASSWORD_HASHER, type PasswordHasher } from '../ports/password-hasher.port';
import { SECURE_TOKENS, type SecureTokens } from '../ports/secure-tokens.port';
import { USER_REPOSITORY, type UserRepository } from '../ports/user.repository';

export interface AcceptInviteInput {
  readonly token: string;
  readonly displayName: string;
  readonly password: string;
  readonly ip?: string;
}

/** Creates the invited account with the invite's role and grants. Single use. */
@Injectable()
export class AcceptInvite {
  constructor(
    @Inject(INVITE_REPOSITORY) private readonly invites: InviteRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(SECURE_TOKENS) private readonly tokens: SecureTokens,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(input: AcceptInviteInput): Promise<{ userId: string; email: string }> {
    const now = this.clock.now();
    const invite = await this.invites.findByHash(this.tokens.hash(input.token));
    if (!invite) throw new InviteInvalid();
    const state = inviteState(invite, now);
    if (state === 'ACCEPTED') throw new InviteInvalid();
    if (state === 'EXPIRED') throw new InviteExpired();
    if (!isAcceptablePassword(input.password)) throw new WeakPassword();
    if (await this.users.emailExists(invite.email)) throw new EmailAlreadyRegistered();

    const passwordHash = await this.hasher.hash(input.password);
    const userId = this.ids.next();
    await this.uow.run(async () => {
      if (!(await this.invites.markAccepted(invite.id, now))) throw new InviteInvalid();
      await this.users.create({
        id: userId,
        email: invite.email,
        displayName: input.displayName.trim(),
        passwordHash,
        role: invite.roleKey,
        grants: invite.grants,
        grantedBy: invite.createdBy,
      });
      await this.audit.record({
        actorId: userId,
        action: 'invite.accepted',
        targetType: 'Invite',
        targetId: invite.id,
        metadata: { roleKey: invite.roleKey },
        ip: input.ip,
      });
    });
    return { userId, email: invite.email };
  }
}
