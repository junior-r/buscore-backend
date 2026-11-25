import type { Clock } from '../../src/shared-kernel/application/clock.port';
import type { IdGenerator } from '../../src/shared-kernel/application/id-generator.port';
import type { UnitOfWork } from '../../src/shared-kernel/application/unit-of-work.port';
import type { AccessTokenClaims, AccessTokens, IssuedAccessToken } from '../../src/contexts/identity/application/ports/access-token.port';
import type { AuditEntry, AuditLog } from '../../src/contexts/identity/application/ports/audit-log.port';
import type { InviteRepository, NewInvite } from '../../src/contexts/identity/application/ports/invite.repository';
import type { PasswordHasher } from '../../src/contexts/identity/application/ports/password-hasher.port';
import type { NewRefreshToken, RefreshTokenRepository } from '../../src/contexts/identity/application/ports/refresh-token.repository';
import type { SecureTokens } from '../../src/contexts/identity/application/ports/secure-tokens.port';
import type { NewUser, UserRepository, UserSummary } from '../../src/contexts/identity/application/ports/user.repository';
import type { AccessGrant } from '../../src/contexts/identity/domain/access-grant';
import { EmailAlreadyRegistered } from '../../src/contexts/identity/domain/identity-errors';
import type { InviteRecord } from '../../src/contexts/identity/domain/invite';
import { PERMISSIONS, type Permission } from '../../src/contexts/identity/domain/permission';
import type { Principal } from '../../src/contexts/identity/domain/principal';
import type { RefreshTokenRecord } from '../../src/contexts/identity/domain/refresh-token';
import type { RoleKey } from '../../src/contexts/identity/domain/role';
import type { UserStatus } from '../../src/contexts/identity/domain/user';

/** Same role permissions as the identity migration seed. */
export const ROLE_PERMISSIONS: Record<RoleKey, readonly Permission[]> = {
  OWNER: PERMISSIONS,
  ADMIN: PERMISSIONS,
  STUDENT: ['content:read', 'study:use', 'voice:use', 'apk:download'],
  GUEST: ['content:read'],
};

export const principalOf = (roles: RoleKey[], grants: AccessGrant[] = [], userId = 'u-1'): Principal => ({
  userId,
  email: `${userId}@example.test`,
  displayName: userId,
  roles,
  permissions: [...new Set(roles.flatMap((r) => ROLE_PERMISSIONS[r]))],
  grants,
});

export class FakeClock implements Clock {
  constructor(public current = new Date('2026-11-22T12:00:00Z')) {}
  now(): Date {
    return new Date(this.current);
  }
  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export class SequenceIds implements IdGenerator {
  private n = 0;
  next(): string {
    this.n += 1;
    return `00000000-0000-7000-8000-${String(this.n).padStart(12, '0')}`;
  }
}

/** Runs work directly; enough for use-case tests (atomicity is covered by the DB tests). */
export const directUnitOfWork: UnitOfWork = { run: (work) => work() };

/** Plain-text "hash" so tests stay fast. Never use outside tests. */
export class FakeHasher implements PasswordHasher {
  dummyCalls = 0;
  async hash(password: string) {
    return `hashed:${password}`;
  }
  async verify(hash: string, password: string) {
    return hash === `hashed:${password}`;
  }
  async verifyDummy() {
    this.dummyCalls += 1;
  }
}

export class CountingTokens implements SecureTokens {
  private n = 0;
  generate() {
    this.n += 1;
    const token = `token-${this.n}`;
    return { token, hash: this.hash(token) };
  }
  hash(token: string) {
    return `h(${token})`;
  }
}

export class FakeAccessTokens implements AccessTokens {
  constructor(private readonly clock: Clock) {}
  async issue(claims: AccessTokenClaims): Promise<IssuedAccessToken> {
    return { token: `at:${claims.userId}:${claims.sessionId}`, expiresAt: new Date(this.clock.now().getTime() + 900_000) };
  }
  async verify(token: string): Promise<AccessTokenClaims | null> {
    const [kind, userId, sessionId] = token.split(':');
    return kind === 'at' && userId && sessionId ? { userId, sessionId } : null;
  }
}

interface StoredUser {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  status: UserStatus;
  roles: RoleKey[];
  grants: AccessGrant[];
}

export class InMemoryUsers implements UserRepository {
  readonly rows = new Map<string, StoredUser>();

  add(user: Partial<StoredUser> & Pick<StoredUser, 'id' | 'email'>): void {
    this.rows.set(user.id, { displayName: user.id, passwordHash: 'hashed:correct horse battery', status: 'ACTIVE', roles: ['STUDENT'], grants: [], ...user });
  }
  async findCredentialsByEmail(email: string) {
    const u = [...this.rows.values()].find((r) => r.email === email);
    return u ? { id: u.id, status: u.status, passwordHash: u.passwordHash } : null;
  }
  async findSummary(userId: string): Promise<UserSummary | null> {
    const u = this.rows.get(userId);
    return u ? { id: u.id, status: u.status, roles: u.roles } : null;
  }
  async findActivePrincipal(userId: string) {
    const u = this.rows.get(userId);
    if (!u || u.status !== 'ACTIVE') return null;
    return { ...principalOf(u.roles, u.grants, u.id), email: u.email, displayName: u.displayName };
  }
  async emailExists(email: string) {
    return [...this.rows.values()].some((r) => r.email === email);
  }
  async ownerExists() {
    return [...this.rows.values()].some((r) => r.roles.includes('OWNER'));
  }
  async create(user: NewUser) {
    if (await this.emailExists(user.email)) throw new EmailAlreadyRegistered();
    this.add({ id: user.id, email: user.email, displayName: user.displayName, passwordHash: user.passwordHash, roles: [user.role], grants: [...user.grants] });
  }
  async recordLogin() {}
  async replaceGrants(userId: string, grants: readonly AccessGrant[]) {
    const u = this.rows.get(userId);
    if (u) u.grants = [...grants];
  }
}

export class InMemoryRefreshTokens implements RefreshTokenRepository {
  readonly rows = new Map<string, RefreshTokenRecord & { tokenHash: string; replacedBy: string | null }>();

  async create(token: NewRefreshToken) {
    this.rows.set(token.id, { ...token, revokedAt: null, replacedBy: null });
  }
  async findByHash(tokenHash: string) {
    return [...this.rows.values()].find((r) => r.tokenHash === tokenHash) ?? null;
  }
  async rotate(currentId: string, next: NewRefreshToken, at: Date) {
    const row = this.rows.get(currentId);
    if (!row || row.revokedAt) return false;
    this.rows.set(currentId, { ...row, revokedAt: at, replacedBy: next.id });
    await this.create(next);
    return true;
  }
  async revokeFamily(familyId: string, at: Date) {
    for (const [id, row] of this.rows) if (row.familyId === familyId && !row.revokedAt) this.rows.set(id, { ...row, revokedAt: at });
  }
  async isFamilyActive(familyId: string, now: Date) {
    return [...this.rows.values()].some((r) => r.familyId === familyId && !r.revokedAt && r.expiresAt > now);
  }
}

export class InMemoryInvites implements InviteRepository {
  readonly rows = new Map<string, InviteRecord & { tokenHash: string }>();

  async create(invite: NewInvite) {
    this.rows.set(invite.id, { ...invite, acceptedAt: null });
  }
  async findByHash(tokenHash: string) {
    return [...this.rows.values()].find((r) => r.tokenHash === tokenHash) ?? null;
  }
  async markAccepted(inviteId: string, at: Date) {
    const row = this.rows.get(inviteId);
    if (!row || row.acceptedAt) return false;
    this.rows.set(inviteId, { ...row, acceptedAt: at });
    return true;
  }
}

export class MemoryAudit implements AuditLog {
  readonly entries: AuditEntry[] = [];
  async record(entry: AuditEntry) {
    this.entries.push(entry);
  }
  actions(): string[] {
    return this.entries.map((e) => e.action);
  }
}
