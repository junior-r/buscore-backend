import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../../shared-kernel/application/unit-of-work.port';
import type { AccessGrant } from '../../domain/access-grant';
import { NotAllowed, UserNotFound } from '../../domain/identity-errors';
import type { Principal } from '../../domain/principal';
import { asSubject, buildAbility } from '../authorization/ability';
import { AUDIT_LOG, type AuditLog } from '../ports/audit-log.port';
import { USER_REPOSITORY, type UserRepository } from '../ports/user.repository';
import { CATALOG_QUERIES, type CatalogQueries } from '../../../catalog/application/catalog-queries.port';
import { assertCategoriesExist, checkedGrants } from './grants-input';

/** Replaces all access grants of a user (PUT semantics). The owner's access is not grant-based. */
@Injectable()
export class GrantAccess {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CATALOG_QUERIES) private readonly catalog: CatalogQueries,
  ) {}

  async execute(actor: Principal, input: { userId: string; grants: readonly AccessGrant[]; ip?: string }): Promise<AccessGrant[]> {
    const target = await this.users.findSummary(input.userId);
    if (!target) throw new UserNotFound();
    const ability = buildAbility(actor, this.clock.now());
    if (target.roles.includes('OWNER') || !ability.can('update', asSubject('User', { id: target.id, roles: [...target.roles] }))) {
      throw new NotAllowed();
    }
    const grants = checkedGrants(input.grants);
    await assertCategoriesExist(this.catalog, grants);
    await this.uow.run(async () => {
      await this.users.replaceGrants(target.id, grants, actor.userId);
      await this.audit.record({
        actorId: actor.userId,
        action: 'grants.replaced',
        targetType: 'User',
        targetId: target.id,
        metadata: {
          grants: grants.map((g) => ({ ...g, expiresAt: g.expiresAt?.toISOString() ?? null })),
        },
        ip: input.ip,
      });
    });
    return grants;
  }
}
