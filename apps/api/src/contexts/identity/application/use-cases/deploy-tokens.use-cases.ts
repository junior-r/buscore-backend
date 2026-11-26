import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared-kernel/application/id-generator.port';
import { DEPLOY_TOKEN_PREFIX, deployPrincipal, type DeployToken, type DeployTokenScope } from '../../domain/deploy-token';
import { DeployTokenNotFound, NotAllowed } from '../../domain/identity-errors';
import { isOwner, type Principal } from '../../domain/principal';
import { AUDIT_LOG, type AuditLog } from '../ports/audit-log.port';
import { DEPLOY_TOKEN_REPOSITORY, type DeployTokenRepository } from '../ports/deploy-token.repository';
import { SECURE_TOKENS, type SecureTokens } from '../ports/secure-tokens.port';
import { USER_REPOSITORY, type UserRepository } from '../ports/user.repository';
import type { Authenticated } from './authenticate.use-case';

const PREFIX_CHARS = 6;

/** Owner only: create (token shown once), list and revoke deploy tokens. Every change is audited. */
@Injectable()
export class ManageDeployTokens {
  constructor(
    @Inject(DEPLOY_TOKEN_REPOSITORY) private readonly tokens: DeployTokenRepository,
    @Inject(SECURE_TOKENS) private readonly secure: SecureTokens,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async create(actor: Principal, input: { name: string; scopes: readonly DeployTokenScope[]; ip?: string }): Promise<{ token: DeployToken; secret: string }> {
    this.assertOwner(actor);
    const generated = this.secure.generate();
    const secret = `${DEPLOY_TOKEN_PREFIX}${generated.token}`;
    const token: DeployToken = {
      id: this.ids.next(),
      name: input.name,
      prefix: `${DEPLOY_TOKEN_PREFIX}${generated.token.slice(0, PREFIX_CHARS)}`,
      scopes: [...new Set(input.scopes)],
      createdBy: actor.userId,
      createdAt: this.clock.now(),
      lastUsedAt: null,
      revokedAt: null,
    };
    await this.tokens.create({ ...token, tokenHash: this.secure.hash(secret) });
    await this.audit.record({ actorId: actor.userId, action: 'deploy_token.created', targetType: 'DeployToken', targetId: token.id, metadata: { name: token.name, scopes: token.scopes }, ip: input.ip });
    return { token, secret };
  }

  list(actor: Principal): Promise<DeployToken[]> {
    this.assertOwner(actor);
    return this.tokens.list();
  }

  async revoke(actor: Principal, id: string, ip?: string): Promise<void> {
    this.assertOwner(actor);
    if (!(await this.tokens.revoke(id, this.clock.now()))) throw new DeployTokenNotFound();
    await this.audit.record({ actorId: actor.userId, action: 'deploy_token.revoked', targetType: 'DeployToken', targetId: id, ip });
  }

  private assertOwner(actor: Principal): void {
    if (!isOwner(actor)) throw new NotAllowed();
  }
}

/**
 * `Authorization: Deploy <token>` → the creator's principal narrowed to the token's scopes, or
 * null (unknown, revoked, malformed, creator disabled).
 */
@Injectable()
export class AuthenticateDeployToken {
  constructor(
    @Inject(DEPLOY_TOKEN_REPOSITORY) private readonly tokens: DeployTokenRepository,
    @Inject(SECURE_TOKENS) private readonly secure: SecureTokens,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(secret: string): Promise<Authenticated | null> {
    if (!secret.startsWith(DEPLOY_TOKEN_PREFIX) || secret.length > 128) return null;
    const token = await this.tokens.findActiveByHash(this.secure.hash(secret));
    if (!token) return null;
    const creator = await this.users.findActivePrincipal(token.createdBy);
    if (!creator) return null;
    await this.tokens.touch(token.id, this.clock.now());
    return { principal: deployPrincipal(creator, token), sessionId: `deploy:${token.id}` };
  }
}
