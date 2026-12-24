import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared-kernel/application/id-generator.port';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../../shared-kernel/application/unit-of-work.port';
import { AccountDisabled, InvalidCredentials, PasskeyInvalid, PasskeyLimitReached, PasskeyNotFound } from '../../domain/identity-errors';
import { CHALLENGE_TTL_MS, MAX_PASSKEYS_PER_USER, type ChallengePurpose, type Passkey } from '../../domain/passkey';
import type { Principal } from '../../domain/principal';
import { AUDIT_LOG, type AuditLog } from '../ports/audit-log.port';
import { PASSKEY_REPOSITORY, type PasskeyRepository } from '../ports/passkey.repository';
import { PASSWORD_HASHER, type PasswordHasher } from '../ports/password-hasher.port';
import { REFRESH_TOKEN_REPOSITORY, type RefreshTokenRepository } from '../ports/refresh-token.repository';
import { USER_REPOSITORY, type UserRepository } from '../ports/user.repository';
import { WEBAUTHN, type CeremonyOptions, type CredentialJson, type WebAuthn } from '../ports/webauthn.port';
import { SessionIssuer, type IssuedSession } from './session-issuer';

export interface StartedCeremony {
  readonly challengeId: string;
  readonly options: CeremonyOptions;
}

/** Shared by both ceremonies: the challenge is stored once and consumed once. */
abstract class Ceremony {
  protected constructor(
    protected readonly passkeys: PasskeyRepository,
    protected readonly ids: IdGenerator,
    protected readonly clock: Clock,
  ) {}

  protected async start(purpose: ChallengePurpose, userId: string | null, options: CeremonyOptions): Promise<StartedCeremony> {
    const challengeId = this.ids.next();
    await this.passkeys.saveChallenge({
      id: challengeId,
      purpose,
      challenge: options.challenge,
      userId,
      expiresAt: new Date(this.clock.now().getTime() + CHALLENGE_TTL_MS),
    });
    return { challengeId, options };
  }
}

/** The signed-in user adds (after re-entering the password), lists and removes passkeys. */
@Injectable()
export class ManagePasskeys extends Ceremony {
  constructor(
    @Inject(PASSKEY_REPOSITORY) passkeys: PasskeyRepository,
    @Inject(ID_GENERATOR) ids: IdGenerator,
    @Inject(CLOCK) clock: Clock,
    @Inject(WEBAUTHN) private readonly webauthn: WebAuthn,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
  ) {
    super(passkeys, ids, clock);
  }

  /** The password is asked again: a stolen session alone must not be able to add a passkey. */
  async startRegistration(actor: Principal, password: string): Promise<StartedCeremony> {
    const credentials = await this.users.findCredentialsById(actor.userId);
    if (!credentials || !(await this.hasher.verify(credentials.passwordHash, password))) throw new InvalidCredentials();
    const existing = await this.passkeys.listByUser(actor.userId);
    if (existing.length >= MAX_PASSKEYS_PER_USER) throw new PasskeyLimitReached();
    const options = await this.webauthn.registrationOptions({
      userId: actor.userId,
      email: actor.email,
      displayName: actor.displayName,
      existingCredentialIds: existing.map((p) => p.credentialId),
    });
    return this.start('REGISTER', actor.userId, options);
  }

  async finishRegistration(actor: Principal, input: { challengeId: string; response: CredentialJson; name: string; ip?: string }): Promise<Passkey> {
    const now = this.clock.now();
    const challenge = await this.passkeys.consumeChallenge(input.challengeId, 'REGISTER', now);
    if (!challenge || challenge.userId !== actor.userId) throw new PasskeyInvalid();
    const verified = await this.webauthn.verifyRegistration(input.response, challenge.challenge);
    if (!verified || (await this.passkeys.findByCredentialId(verified.credentialId))) throw new PasskeyInvalid();
    const passkey: Passkey = { id: this.ids.next(), userId: actor.userId, ...verified, name: input.name, createdAt: now, lastUsedAt: null };
    await this.passkeys.create(passkey);
    await this.audit.record({ actorId: actor.userId, action: 'passkey.added', targetType: 'Passkey', targetId: passkey.id, metadata: { name: passkey.name }, ip: input.ip });
    return passkey;
  }

  list(actor: Principal): Promise<Passkey[]> {
    return this.passkeys.listByUser(actor.userId);
  }

  async remove(actor: Principal, id: string, ip?: string): Promise<void> {
    if (!(await this.passkeys.delete(actor.userId, id))) throw new PasskeyNotFound();
    await this.audit.record({ actorId: actor.userId, action: 'passkey.removed', targetType: 'Passkey', targetId: id, ip });
  }
}

/** Usernameless sign-in: the browser offers the passkeys it has for this site. */
@Injectable()
export class PasskeySignIn extends Ceremony {
  constructor(
    @Inject(PASSKEY_REPOSITORY) passkeys: PasskeyRepository,
    @Inject(ID_GENERATOR) ids: IdGenerator,
    @Inject(CLOCK) clock: Clock,
    @Inject(WEBAUTHN) private readonly webauthn: WebAuthn,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    private readonly sessions: SessionIssuer,
  ) {
    super(passkeys, ids, clock);
  }

  async begin(): Promise<StartedCeremony> {
    return this.start('SIGN_IN', null, await this.webauthn.signInOptions());
  }

  async finish(input: { challengeId: string; response: CredentialJson; deviceLabel?: string | null; ip?: string }): Promise<IssuedSession> {
    const now = this.clock.now();
    const challenge = await this.passkeys.consumeChallenge(input.challengeId, 'SIGN_IN', now);
    const credentialId = this.webauthn.credentialIdOf(input.response);
    const passkey = challenge && credentialId ? await this.passkeys.findByCredentialId(credentialId) : null;
    if (!challenge || !passkey) throw new PasskeyInvalid();
    const verified = await this.webauthn.verifySignIn(input.response, challenge.challenge, passkey);
    if (!verified) {
      await this.audit.record({ actorId: passkey.userId, action: 'auth.passkey_failed', targetType: 'Passkey', targetId: passkey.id, ip: input.ip });
      throw new PasskeyInvalid();
    }
    const user = await this.users.findSummary(passkey.userId);
    if (user?.status !== 'ACTIVE') throw new AccountDisabled();

    const refresh = this.sessions.mintRefreshToken(passkey.userId, this.sessions.newFamilyId(), input.deviceLabel ?? null, now);
    await this.uow.run(async () => {
      await this.passkeys.recordUse(passkey.id, verified.newCounter, now);
      await this.refreshTokens.create(refresh.record);
      await this.users.recordLogin(passkey.userId, now);
      await this.audit.record({ actorId: passkey.userId, action: 'auth.sign_in', targetType: 'User', targetId: passkey.userId, metadata: { method: 'passkey', passkeyId: passkey.id }, ip: input.ip });
    });
    return this.sessions.complete(refresh);
  }
}
