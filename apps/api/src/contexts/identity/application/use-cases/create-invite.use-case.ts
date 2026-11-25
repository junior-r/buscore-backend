import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared-kernel/application/id-generator.port';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../../shared-kernel/application/unit-of-work.port';
import type { AccessGrant } from '../../domain/access-grant';
import { EmailAlreadyRegistered, NotAllowed } from '../../domain/identity-errors';
import { normalizeEmail } from '../../domain/password-policy';
import type { Principal } from '../../domain/principal';
import { canInviteRole, type RoleKey } from '../../domain/role';
import { asSubject, buildAbility } from '../authorization/ability';
import { IDENTITY_SETTINGS, type IdentitySettings } from '../identity.settings';
import { AUDIT_LOG, type AuditLog } from '../ports/audit-log.port';
import { INVITE_REPOSITORY, type InviteRepository } from '../ports/invite.repository';
import { SECURE_TOKENS, type SecureTokens } from '../ports/secure-tokens.port';
import { USER_REPOSITORY, type UserRepository } from '../ports/user.repository';
import { CATALOG_QUERIES, type CatalogQueries } from '../../../catalog/application/catalog-queries.port';
import { assertCategoriesExist, checkedGrants } from './grants-input';

export interface CreateInviteInput {
  readonly email: string;
  readonly roleKey: RoleKey;
  readonly grants: readonly AccessGrant[];
  readonly ip?: string;
}

/** The raw token is returned once (for the link) and never stored. */
export interface CreatedInvite {
  readonly inviteId: string;
  readonly email: string;
  readonly roleKey: RoleKey;
  readonly expiresAt: Date;
  readonly token: string;
  readonly acceptUrl: string;
}

@Injectable()
export class CreateInvite {
  constructor(
    @Inject(INVITE_REPOSITORY) private readonly invites: InviteRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(SECURE_TOKENS) private readonly tokens: SecureTokens,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CATALOG_QUERIES) private readonly catalog: CatalogQueries,
    @Inject(IDENTITY_SETTINGS) private readonly settings: IdentitySettings,
  ) {}

  async execute(actor: Principal, input: CreateInviteInput): Promise<CreatedInvite> {
    const now = this.clock.now();
    const ability = buildAbility(actor, now);
    if (!ability.can('create', asSubject('Invite', { roleKey: input.roleKey })) || !canInviteRole(actor.roles, input.roleKey)) {
      throw new NotAllowed();
    }
    const grants = checkedGrants(input.grants);
    await assertCategoriesExist(this.catalog, grants);
    const email = normalizeEmail(input.email);
    if (await this.users.emailExists(email)) throw new EmailAlreadyRegistered();

    const { token, hash } = this.tokens.generate();
    const invite = {
      id: this.ids.next(),
      email,
      roleKey: input.roleKey,
      grants,
      expiresAt: new Date(now.getTime() + this.settings.inviteTtlHours * 3_600_000),
      createdBy: actor.userId,
      tokenHash: hash,
    };
    await this.uow.run(async () => {
      await this.invites.create(invite);
      await this.audit.record({
        actorId: actor.userId,
        action: 'invite.created',
        targetType: 'Invite',
        targetId: invite.id,
        metadata: { roleKey: invite.roleKey, grants: grants.length },
        ip: input.ip,
      });
    });
    return {
      inviteId: invite.id,
      email,
      roleKey: invite.roleKey,
      expiresAt: invite.expiresAt,
      token,
      acceptUrl: `${this.settings.publicBaseUrl.replace(/\/$/, '')}/invite/${token}`,
    };
  }
}
