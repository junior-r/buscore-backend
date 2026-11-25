import { Inject, Injectable } from '@nestjs/common';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared-kernel/application/id-generator.port';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../../shared-kernel/application/unit-of-work.port';
import { EmailAlreadyRegistered, OwnerAlreadyExists, WeakPassword } from '../../domain/identity-errors';
import { isAcceptablePassword, normalizeEmail } from '../../domain/password-policy';
import { AUDIT_LOG, type AuditLog } from '../ports/audit-log.port';
import { PASSWORD_HASHER, type PasswordHasher } from '../ports/password-hasher.port';
import { USER_REPOSITORY, type UserRepository } from '../ports/user.repository';

/** Creates the single OWNER account. Runs once, from the CLI (scripts/bootstrap-owner.ts). */
@Injectable()
export class BootstrapOwner {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(input: { email: string; displayName: string; password: string }): Promise<{ userId: string }> {
    if (await this.users.ownerExists()) throw new OwnerAlreadyExists();
    if (!isAcceptablePassword(input.password)) throw new WeakPassword();
    const email = normalizeEmail(input.email);
    if (await this.users.emailExists(email)) throw new EmailAlreadyRegistered();

    const userId = this.ids.next();
    const passwordHash = await this.hasher.hash(input.password);
    await this.uow.run(async () => {
      await this.users.create({ id: userId, email, displayName: input.displayName.trim(), passwordHash, role: 'OWNER', grants: [], grantedBy: null });
      await this.audit.record({ actorId: userId, action: 'owner.bootstrapped', targetType: 'User', targetId: userId });
    });
    return { userId };
  }
}
