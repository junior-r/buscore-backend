import { Logger, Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { CatalogModule } from '../catalog/catalog.module';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { AUTH_COOKIE_SETTINGS, type AuthCookieSettings } from '../../platform/auth-guards/auth-cookies';
import { CLOCK, type Clock } from '../../shared-kernel/application/clock.port';
import { IDENTITY_SETTINGS, type IdentitySettings } from './application/identity.settings';
import { ACCESS_TOKENS } from './application/ports/access-token.port';
import { CAPTCHA_VERIFIER } from './application/ports/captcha-verifier.port';
import { AUDIT_LOG } from './application/ports/audit-log.port';
import { DEPLOY_TOKEN_REPOSITORY } from './application/ports/deploy-token.repository';
import { AuthenticateDeployToken, ManageDeployTokens } from './application/use-cases/deploy-tokens.use-cases';
import { PrismaDeployTokenRepository } from './infrastructure/prisma-deploy-token.repository';
import { INVITE_REPOSITORY } from './application/ports/invite.repository';
import { PASSWORD_HASHER } from './application/ports/password-hasher.port';
import { REFRESH_TOKEN_REPOSITORY } from './application/ports/refresh-token.repository';
import { SECURE_TOKENS } from './application/ports/secure-tokens.port';
import { USER_REPOSITORY } from './application/ports/user.repository';
import { AcceptInvite } from './application/use-cases/accept-invite.use-case';
import { Authenticate } from './application/use-cases/authenticate.use-case';
import { BootstrapOwner } from './application/use-cases/bootstrap-owner.use-case';
import { CreateInvite } from './application/use-cases/create-invite.use-case';
import { GetCurrentUser } from './application/use-cases/get-current-user.use-case';
import { GrantAccess } from './application/use-cases/grant-access.use-case';
import { RefreshSession } from './application/use-cases/refresh-session.use-case';
import { SessionIssuer } from './application/use-cases/session-issuer';
import { SignIn } from './application/use-cases/sign-in.use-case';
import { SignOut } from './application/use-cases/sign-out.use-case';
import { Argon2PasswordHasher } from './infrastructure/argon2-password-hasher';
import { JoseAccessTokens } from './infrastructure/jose-access-tokens';
import { PrismaAuditLog } from './infrastructure/prisma-audit-log';
import { PrismaInviteRepository } from './infrastructure/prisma-invite.repository';
import { PrismaRefreshTokenRepository } from './infrastructure/prisma-refresh-token.repository';
import { PrismaUserRepository } from './infrastructure/prisma-user.repository';
import { Sha256SecureTokens } from './infrastructure/sha256-secure-tokens';
import { TurnstileCaptchaVerifier } from './infrastructure/turnstile-captcha-verifier';
import { CaptchaGuard } from './presentation/captcha.guard';
import { AdminController } from './presentation/admin.controller';
import { AuthController } from './presentation/auth.controller';
import { MeController } from './presentation/me.controller';
import { PASSKEY_REPOSITORY } from './application/ports/passkey.repository';
import { WEBAUTHN } from './application/ports/webauthn.port';
import { ManagePasskeys, PasskeySignIn } from './application/use-cases/passkeys.use-cases';
import { PrismaPasskeyRepository } from './infrastructure/prisma-passkey.repository';
import { relyingPartyFrom, SimpleWebAuthn } from './infrastructure/simple-webauthn';
import { PasskeysController } from './presentation/passkeys.controller';

export const ACCESS_TOKEN_AUDIENCE = 'buscore-api';

@Module({
  imports: [
    CatalogModule,
    ThrottlerModule.forRootAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => [{ ttl: 60_000, limit: config.env.AUTH_RATE_LIMIT_PER_MIN }],
    }),
  ],
  controllers: [AuthController, MeController, PasskeysController, AdminController],
  providers: [
    { provide: USER_REPOSITORY, useClass: PrismaUserRepository },
    { provide: REFRESH_TOKEN_REPOSITORY, useClass: PrismaRefreshTokenRepository },
    { provide: INVITE_REPOSITORY, useClass: PrismaInviteRepository },
    { provide: AUDIT_LOG, useClass: PrismaAuditLog },
    { provide: PASSWORD_HASHER, useClass: Argon2PasswordHasher },
    { provide: SECURE_TOKENS, useClass: Sha256SecureTokens },
    { provide: DEPLOY_TOKEN_REPOSITORY, useClass: PrismaDeployTokenRepository },
    ManageDeployTokens,
    AuthenticateDeployToken,
    { provide: PASSKEY_REPOSITORY, useClass: PrismaPasskeyRepository },
    { provide: WEBAUTHN, inject: [APP_CONFIG], useFactory: (config: AppConfig) => new SimpleWebAuthn(relyingPartyFrom(config.env.PUBLIC_BASE_URL)) },
    ManagePasskeys,
    PasskeySignIn,
    {
      provide: CAPTCHA_VERIFIER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => {
        const secret = config.secrets.turnstileSecret;
        if (!secret && config.env.NODE_ENV === 'production') new Logger('Identity').warn('Turnstile disabled: TURNSTILE_SECRET_FILE is empty');
        return new TurnstileCaptchaVerifier(secret, config.env.TURNSTILE_SITE_KEY);
      },
    },
    CaptchaGuard,
    {
      provide: ACCESS_TOKENS,
      inject: [APP_CONFIG, CLOCK],
      useFactory: (config: AppConfig, clock: Clock) => {
        if (!config.secrets.jwtPrivateKeyPem) {
          new Logger('Identity').warn('JWT_PRIVATE_KEY_FILE not set: using an ephemeral key; sessions end on restart');
        }
        return JoseAccessTokens.create(
          {
            privateKeyPem: config.secrets.jwtPrivateKeyPem,
            issuer: config.env.PUBLIC_BASE_URL,
            audience: ACCESS_TOKEN_AUDIENCE,
            ttlSeconds: config.env.ACCESS_TOKEN_TTL_SEC,
          },
          clock,
        );
      },
    },
    {
      provide: IDENTITY_SETTINGS,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): IdentitySettings => ({
        refreshTokenTtlDays: config.env.REFRESH_TOKEN_TTL_DAYS,
        inviteTtlHours: config.env.INVITE_TTL_HOURS,
        publicBaseUrl: config.env.PUBLIC_BASE_URL,
      }),
    },
    {
      provide: AUTH_COOKIE_SETTINGS,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): AuthCookieSettings => ({ secure: config.env.PUBLIC_BASE_URL.startsWith('https://') }),
    },
    SessionIssuer,
    SignIn,
    RefreshSession,
    SignOut,
    Authenticate,
    GetCurrentUser,
    CreateInvite,
    AcceptInvite,
    GrantAccess,
    BootstrapOwner,
  ],
  exports: [Authenticate, AuthenticateDeployToken, BootstrapOwner, AUDIT_LOG],
})
export class IdentityModule {}
