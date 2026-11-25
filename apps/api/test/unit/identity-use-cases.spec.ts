import { beforeEach, describe, expect, it } from 'vitest';
import type { IdentitySettings } from '../../src/contexts/identity/application/identity.settings';
import { AcceptInvite } from '../../src/contexts/identity/application/use-cases/accept-invite.use-case';
import { Authenticate } from '../../src/contexts/identity/application/use-cases/authenticate.use-case';
import { BootstrapOwner } from '../../src/contexts/identity/application/use-cases/bootstrap-owner.use-case';
import { CreateInvite } from '../../src/contexts/identity/application/use-cases/create-invite.use-case';
import { GrantAccess } from '../../src/contexts/identity/application/use-cases/grant-access.use-case';
import { RefreshSession } from '../../src/contexts/identity/application/use-cases/refresh-session.use-case';
import { SessionIssuer } from '../../src/contexts/identity/application/use-cases/session-issuer';
import { SignIn } from '../../src/contexts/identity/application/use-cases/sign-in.use-case';
import { SignOut } from '../../src/contexts/identity/application/use-cases/sign-out.use-case';
import {
  AccountDisabled,
  EmailAlreadyRegistered,
  InvalidCredentials,
  InvalidGrant,
  InviteExpired,
  InviteInvalid,
  NotAllowed,
  OwnerAlreadyExists,
  RefreshTokenReused,
  SessionInvalid,
  UnknownCategory,
  WeakPassword,
} from '../../src/contexts/identity/domain/identity-errors';
import {
  CountingTokens,
  directUnitOfWork,
  FakeAccessTokens,
  FakeClock,
  FakeHasher,
  InMemoryInvites,
  InMemoryRefreshTokens,
  InMemoryUsers,
  MemoryAudit,
  principalOf,
  SequenceIds,
} from '../support/identity-fakes';

const knownCategories = new Set(['0193c0de-0000-7000-8000-000000000001']);
const catalog = {
  topicScope: async () => null,
  missingCategories: async (ids: readonly string[]) => ids.filter((id) => !knownCategories.has(id)),
};
const settings: IdentitySettings = { refreshTokenTtlDays: 30, inviteTtlHours: 168, publicBaseUrl: 'https://buscore.example.test/' };
const PASSWORD = 'correct horse battery';

function setup() {
  const clock = new FakeClock();
  const ids = new SequenceIds();
  const users = new InMemoryUsers();
  const refreshTokens = new InMemoryRefreshTokens();
  const invites = new InMemoryInvites();
  const audit = new MemoryAudit();
  const hasher = new FakeHasher();
  const tokens = new CountingTokens();
  const accessTokens = new FakeAccessTokens(clock);
  const sessions = new SessionIssuer(ids, tokens, accessTokens, settings);
  return {
    clock,
    users,
    refreshTokens,
    invites,
    audit,
    hasher,
    signIn: new SignIn(users, refreshTokens, hasher, audit, directUnitOfWork, clock, sessions),
    refresh: new RefreshSession(refreshTokens, users, tokens, audit, directUnitOfWork, clock, sessions),
    signOut: new SignOut(refreshTokens, tokens, audit, clock),
    authenticate: new Authenticate(accessTokens, refreshTokens, users, clock),
    createInvite: new CreateInvite(invites, users, tokens, audit, directUnitOfWork, ids, clock, catalog, settings),
    acceptInvite: new AcceptInvite(invites, users, tokens, hasher, audit, directUnitOfWork, ids, clock),
    grantAccess: new GrantAccess(users, audit, directUnitOfWork, clock, catalog),
    bootstrapOwner: new BootstrapOwner(users, hasher, audit, directUnitOfWork, ids),
  };
}

describe('SignIn', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
    t.users.add({ id: 'u-1', email: 'ana@example.test' });
  });

  it('issues an access token and a refresh token, normalizing the email', async () => {
    const session = await t.signIn.execute({ email: '  ANA@example.test ', password: PASSWORD });
    expect(session.userId).toBe('u-1');
    expect(session.refreshTokenExpiresAt.toISOString()).toBe('2026-12-22T12:00:00.000Z');
    expect(await t.authenticate.execute(session.accessToken)).toMatchObject({ principal: { userId: 'u-1' } });
    expect(t.audit.actions()).toContain('auth.sign_in');
  });

  it('gives the same error for a wrong password and an unknown email, and spends hashing time on both', async () => {
    await expect(t.signIn.execute({ email: 'ana@example.test', password: 'wrong password!' })).rejects.toBeInstanceOf(InvalidCredentials);
    await expect(t.signIn.execute({ email: 'nobody@example.test', password: PASSWORD })).rejects.toBeInstanceOf(InvalidCredentials);
    expect(t.hasher.dummyCalls).toBe(1);
    expect(t.audit.actions()).toEqual(['auth.sign_in_failed']);
  });

  it('refuses disabled accounts only after a correct password', async () => {
    t.users.add({ id: 'u-2', email: 'off@example.test', status: 'DISABLED' });
    await expect(t.signIn.execute({ email: 'off@example.test', password: 'wrong password!' })).rejects.toBeInstanceOf(InvalidCredentials);
    await expect(t.signIn.execute({ email: 'off@example.test', password: PASSWORD })).rejects.toBeInstanceOf(AccountDisabled);
  });
});

describe('RefreshSession (rotation + reuse detection)', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
    t.users.add({ id: 'u-1', email: 'ana@example.test' });
  });

  it('rotates: the new token works, the old one is revoked and replaced', async () => {
    const first = await t.signIn.execute({ email: 'ana@example.test', password: PASSWORD });
    const second = await t.refresh.execute({ refreshToken: first.refreshToken });
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.sessionId).toBe(first.sessionId);
    const third = await t.refresh.execute({ refreshToken: second.refreshToken });
    expect(third.sessionId).toBe(first.sessionId);
    const rows = [...t.refreshTokens.rows.values()];
    expect(rows.filter((r) => r.revokedAt === null)).toHaveLength(1);
    expect(rows[0]?.replacedBy).toBe(rows[1]?.id);
  });

  it('reusing a rotated token revokes the whole family and ends its access tokens', async () => {
    const first = await t.signIn.execute({ email: 'ana@example.test', password: PASSWORD });
    const second = await t.refresh.execute({ refreshToken: first.refreshToken });

    await expect(t.refresh.execute({ refreshToken: first.refreshToken })).rejects.toBeInstanceOf(RefreshTokenReused);
    await expect(t.refresh.execute({ refreshToken: second.refreshToken })).rejects.toBeInstanceOf(RefreshTokenReused);
    expect(await t.authenticate.execute(second.accessToken)).toBeNull();
    expect(t.audit.actions()).toContain('auth.refresh_reuse_detected');
  });

  it('reuse in one family does not touch other sessions of the same user', async () => {
    const phone = await t.signIn.execute({ email: 'ana@example.test', password: PASSWORD });
    const laptop = await t.signIn.execute({ email: 'ana@example.test', password: PASSWORD });
    await t.refresh.execute({ refreshToken: phone.refreshToken });
    await expect(t.refresh.execute({ refreshToken: phone.refreshToken })).rejects.toBeInstanceOf(RefreshTokenReused);
    await expect(t.refresh.execute({ refreshToken: laptop.refreshToken })).resolves.toMatchObject({ userId: 'u-1' });
  });

  it('rejects unknown and expired tokens, and users that were disabled', async () => {
    await expect(t.refresh.execute({ refreshToken: 'nope' })).rejects.toBeInstanceOf(SessionInvalid);
    const s = await t.signIn.execute({ email: 'ana@example.test', password: PASSWORD });
    t.clock.advance(31 * 86_400_000);
    await expect(t.refresh.execute({ refreshToken: s.refreshToken })).rejects.toBeInstanceOf(SessionInvalid);

    const fresh = setup();
    fresh.users.add({ id: 'u-1', email: 'ana@example.test' });
    const s2 = await fresh.signIn.execute({ email: 'ana@example.test', password: PASSWORD });
    fresh.users.rows.get('u-1')!.status = 'DISABLED';
    await expect(fresh.refresh.execute({ refreshToken: s2.refreshToken })).rejects.toBeInstanceOf(SessionInvalid);
  });

  it('sign-out revokes the family; the refresh token then counts as reuse', async () => {
    const s = await t.signIn.execute({ email: 'ana@example.test', password: PASSWORD });
    await t.signOut.execute({ refreshToken: s.refreshToken });
    expect(await t.authenticate.execute(s.accessToken)).toBeNull();
    await expect(t.refresh.execute({ refreshToken: s.refreshToken })).rejects.toBeInstanceOf(RefreshTokenReused);
    await expect(t.signOut.execute({ refreshToken: 'unknown' })).resolves.toBeUndefined();
  });
});

describe('Invites', () => {
  let t: ReturnType<typeof setup>;
  const owner = principalOf(['OWNER'], [], 'owner');
  const grant = { scopeType: 'CATEGORY' as const, categoryId: '0193c0de-0000-7000-8000-000000000001', level: 'STUDY' as const, expiresAt: null };
  beforeEach(() => {
    t = setup();
    t.users.add({ id: 'owner', email: 'owner@example.test', roles: ['OWNER'] });
  });

  it('creates a single-use link and the invitee gets the role and grants', async () => {
    const invite = await t.createInvite.execute(owner, { email: 'Luis@Example.test', roleKey: 'STUDENT', grants: [grant] });
    expect(invite.acceptUrl).toBe(`https://buscore.example.test/invite/${invite.token}`);
    expect(invite.expiresAt.toISOString()).toBe('2026-11-29T12:00:00.000Z');
    expect([...t.invites.rows.values()][0]?.tokenHash).not.toBe(invite.token);

    const { userId, email } = await t.acceptInvite.execute({ token: invite.token, displayName: 'Luis', password: PASSWORD });
    expect(email).toBe('luis@example.test');
    const principal = await t.users.findActivePrincipal(userId);
    expect(principal).toMatchObject({ roles: ['STUDENT'], grants: [grant] });

    await expect(t.acceptInvite.execute({ token: invite.token, displayName: 'Luis', password: PASSWORD })).rejects.toBeInstanceOf(InviteInvalid);
    expect(t.audit.actions()).toEqual(['invite.created', 'invite.accepted']);
  });

  it('rejects expired invites, weak passwords and existing emails', async () => {
    const invite = await t.createInvite.execute(owner, { email: 'luis@example.test', roleKey: 'GUEST', grants: [] });
    await expect(t.acceptInvite.execute({ token: invite.token, displayName: 'L', password: 'short' })).rejects.toBeInstanceOf(WeakPassword);
    t.clock.advance(8 * 86_400_000);
    await expect(t.acceptInvite.execute({ token: invite.token, displayName: 'L', password: PASSWORD })).rejects.toBeInstanceOf(InviteExpired);
    await expect(t.createInvite.execute(owner, { email: 'owner@example.test', roleKey: 'GUEST', grants: [] })).rejects.toBeInstanceOf(
      EmailAlreadyRegistered,
    );
  });

  it('only the owner invites admins; students cannot invite; grants must be well formed', async () => {
    const admin = principalOf(['ADMIN'], [], 'admin');
    await expect(t.createInvite.execute(admin, { email: 'x@example.test', roleKey: 'ADMIN', grants: [] })).rejects.toBeInstanceOf(NotAllowed);
    await expect(t.createInvite.execute(admin, { email: 'x@example.test', roleKey: 'STUDENT', grants: [] })).resolves.toBeDefined();
    await expect(t.createInvite.execute(principalOf(['STUDENT']), { email: 'y@example.test', roleKey: 'GUEST', grants: [] })).rejects.toBeInstanceOf(NotAllowed);
    await expect(
      t.createInvite.execute(owner, { email: 'z@example.test', roleKey: 'STUDENT', grants: [{ ...grant, categoryId: null }] }),
    ).rejects.toBeInstanceOf(InvalidGrant);
    await expect(
      t.createInvite.execute(owner, { email: 'z@example.test', roleKey: 'STUDENT', grants: [{ ...grant, categoryId: '0193c0de-0000-7000-8000-0000000000ff' }] }),
    ).rejects.toBeInstanceOf(UnknownCategory);
  });
});

describe('GrantAccess', () => {
  it('replaces grants of a student; admins cannot touch admins or the owner', async () => {
    const t = setup();
    t.users.add({ id: 's', email: 's@example.test' });
    t.users.add({ id: 'a2', email: 'a2@example.test', roles: ['ADMIN'] });
    t.users.add({ id: 'o', email: 'o@example.test', roles: ['OWNER'] });
    const admin = principalOf(['ADMIN'], [], 'a1');
    const grants = [{ scopeType: 'ALL' as const, categoryId: null, level: 'READ' as const, expiresAt: null }];

    await t.grantAccess.execute(admin, { userId: 's', grants });
    expect(t.users.rows.get('s')?.grants).toEqual(grants);
    await expect(t.grantAccess.execute(admin, { userId: 'a2', grants })).rejects.toBeInstanceOf(NotAllowed);
    await expect(t.grantAccess.execute(principalOf(['OWNER'], [], 'o'), { userId: 'o', grants })).rejects.toBeInstanceOf(NotAllowed);
    await expect(t.grantAccess.execute(principalOf(['STUDENT']), { userId: 's', grants })).rejects.toBeInstanceOf(NotAllowed);
    expect(t.audit.actions()).toEqual(['grants.replaced']);
  });
});

describe('BootstrapOwner', () => {
  it('creates the owner once', async () => {
    const t = setup();
    await t.bootstrapOwner.execute({ email: 'Owner@Example.test', displayName: 'Owner', password: PASSWORD });
    expect(await t.users.ownerExists()).toBe(true);
    await expect(t.bootstrapOwner.execute({ email: 'other@example.test', displayName: 'X', password: PASSWORD })).rejects.toBeInstanceOf(
      OwnerAlreadyExists,
    );
  });
});
