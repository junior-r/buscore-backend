import { beforeEach, describe, expect, it } from 'vitest';
import type { IdentitySettings } from '../../src/contexts/identity/application/identity.settings';
import { Authenticate } from '../../src/contexts/identity/application/use-cases/authenticate.use-case';
import { ManagePasskeys, PasskeySignIn } from '../../src/contexts/identity/application/use-cases/passkeys.use-cases';
import { SessionIssuer } from '../../src/contexts/identity/application/use-cases/session-issuer';
import { AccountDisabled, InvalidCredentials, PasskeyInvalid, PasskeyLimitReached, PasskeyNotFound } from '../../src/contexts/identity/domain/identity-errors';
import { CHALLENGE_TTL_MS, MAX_PASSKEYS_PER_USER } from '../../src/contexts/identity/domain/passkey';
import {
  CountingTokens,
  directUnitOfWork,
  FakeAccessTokens,
  FakeClock,
  FakeHasher,
  FakeWebAuthn,
  InMemoryPasskeys,
  InMemoryRefreshTokens,
  InMemoryUsers,
  MemoryAudit,
  principalOf,
  SequenceIds,
} from '../support/identity-fakes';

const settings: IdentitySettings = { refreshTokenTtlDays: 30, inviteTtlHours: 168, publicBaseUrl: 'https://buscore.example.test/' };
const PASSWORD = 'correct horse battery';

function setup() {
  const clock = new FakeClock();
  const ids = new SequenceIds();
  const users = new InMemoryUsers();
  const refreshTokens = new InMemoryRefreshTokens();
  const passkeys = new InMemoryPasskeys();
  const audit = new MemoryAudit();
  const webauthn = new FakeWebAuthn();
  const accessTokens = new FakeAccessTokens(clock);
  const sessions = new SessionIssuer(ids, new CountingTokens(), accessTokens, settings);
  users.add({ id: 'u-1', email: 'ana@example.test' });
  return {
    clock,
    users,
    passkeys,
    audit,
    manage: new ManagePasskeys(passkeys, ids, clock, webauthn, users, new FakeHasher(), audit),
    signIn: new PasskeySignIn(passkeys, ids, clock, webauthn, users, refreshTokens, audit, directUnitOfWork, sessions),
    authenticate: new Authenticate(accessTokens, refreshTokens, users, clock),
  };
}

const ana = principalOf(['STUDENT'], [], 'u-1');

async function register(t: ReturnType<typeof setup>, id = 'cred-1') {
  const started = await t.manage.startRegistration(ana, PASSWORD);
  return t.manage.finishRegistration(ana, { challengeId: started.challengeId, response: { id, challenge: started.options.challenge }, name: 'Windows Hello' });
}

describe('ManagePasskeys', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('adds a passkey after the password is entered again, and audits it', async () => {
    const passkey = await register(t);
    expect(passkey).toMatchObject({ userId: 'u-1', credentialId: 'cred-1', name: 'Windows Hello' });
    expect(await t.manage.list(ana)).toHaveLength(1);
    expect(t.audit.actions()).toEqual(['passkey.added']);
  });

  it('refuses to start without the right password', async () => {
    await expect(t.manage.startRegistration(ana, 'wrong password!')).rejects.toBeInstanceOf(InvalidCredentials);
  });

  it('uses each challenge once, only for its user and before it expires', async () => {
    const started = await t.manage.startRegistration(ana, PASSWORD);
    const response = { id: 'cred-1', challenge: started.options.challenge };
    await expect(t.manage.finishRegistration(principalOf(['STUDENT'], [], 'u-2'), { challengeId: started.challengeId, response, name: 'x' })).rejects.toBeInstanceOf(PasskeyInvalid);
    // The failed attempt consumed it.
    await expect(t.manage.finishRegistration(ana, { challengeId: started.challengeId, response, name: 'x' })).rejects.toBeInstanceOf(PasskeyInvalid);

    const late = await t.manage.startRegistration(ana, PASSWORD);
    t.clock.advance(CHALLENGE_TTL_MS + 1);
    await expect(t.manage.finishRegistration(ana, { challengeId: late.challengeId, response: { id: 'cred-1', challenge: late.options.challenge }, name: 'x' })).rejects.toBeInstanceOf(PasskeyInvalid);
    expect(await t.manage.list(ana)).toHaveLength(0);
  });

  it('rejects an unverified response and a credential that is already registered', async () => {
    const started = await t.manage.startRegistration(ana, PASSWORD);
    await expect(t.manage.finishRegistration(ana, { challengeId: started.challengeId, response: { id: 'c', challenge: started.options.challenge, ok: false }, name: 'x' })).rejects.toBeInstanceOf(PasskeyInvalid);
    await register(t, 'dup');
    await expect(register(t, 'dup')).rejects.toBeInstanceOf(PasskeyInvalid);
  });

  it(`caps passkeys at ${MAX_PASSKEYS_PER_USER} per user`, async () => {
    for (let i = 0; i < MAX_PASSKEYS_PER_USER; i += 1) await register(t, `c-${i}`);
    await expect(t.manage.startRegistration(ana, PASSWORD)).rejects.toBeInstanceOf(PasskeyLimitReached);
  });

  it("removes only the user's own passkeys", async () => {
    const passkey = await register(t);
    await expect(t.manage.remove(principalOf(['OWNER'], [], 'u-2'), passkey.id)).rejects.toBeInstanceOf(PasskeyNotFound);
    await t.manage.remove(ana, passkey.id);
    expect(await t.manage.list(ana)).toHaveLength(0);
  });
});

describe('PasskeySignIn', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await register(t);
  });

  it('signs in without an email, updates the counter and audits the method', async () => {
    const started = await t.signIn.begin();
    const session = await t.signIn.finish({ challengeId: started.challengeId, response: { id: 'cred-1', challenge: started.options.challenge } });
    expect(await t.authenticate.execute(session.accessToken)).toMatchObject({ principal: { userId: 'u-1' } });
    expect((await t.passkeys.findByCredentialId('cred-1'))?.counter).toBe(1);
    expect(t.audit.entries.at(-1)).toMatchObject({ action: 'auth.sign_in', metadata: { method: 'passkey' } });
  });

  it('gives one error for an unknown credential, a bad signature and a replayed challenge', async () => {
    const a = await t.signIn.begin();
    await expect(t.signIn.finish({ challengeId: a.challengeId, response: { id: 'nope', challenge: a.options.challenge } })).rejects.toBeInstanceOf(PasskeyInvalid);
    const b = await t.signIn.begin();
    await expect(t.signIn.finish({ challengeId: b.challengeId, response: { id: 'cred-1', challenge: b.options.challenge, ok: false } })).rejects.toBeInstanceOf(PasskeyInvalid);
    expect(t.audit.actions()).toContain('auth.passkey_failed');
    const c = await t.signIn.begin();
    await t.signIn.finish({ challengeId: c.challengeId, response: { id: 'cred-1', challenge: c.options.challenge } });
    await expect(t.signIn.finish({ challengeId: c.challengeId, response: { id: 'cred-1', challenge: c.options.challenge } })).rejects.toBeInstanceOf(PasskeyInvalid);
  });

  it('refuses disabled accounts', async () => {
    t.users.add({ id: 'u-1', email: 'ana@example.test', status: 'DISABLED' });
    const started = await t.signIn.begin();
    await expect(t.signIn.finish({ challengeId: started.challengeId, response: { id: 'cred-1', challenge: started.options.challenge } })).rejects.toBeInstanceOf(AccountDisabled);
  });
});
