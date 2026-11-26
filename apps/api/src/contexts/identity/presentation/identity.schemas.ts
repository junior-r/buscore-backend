import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { GRANT_LEVELS, GRANT_SCOPES } from '../domain/access-grant';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../domain/password-policy';
import { DEPLOY_TOKEN_SCOPES } from '../domain/deploy-token';
import { PERMISSIONS } from '../domain/permission';
import { ROLE_KEYS } from '../domain/role';

const email = z.email().max(254);
const displayName = z.string().trim().min(1).max(120);
const captchaToken = z
  .string()
  .max(2048)
  .optional()
  .describe('Cloudflare Turnstile token. Required for web clients when GET /auth/config returns a turnstileSiteKey');

export const signInSchema = z
  .object({
    email,
    // Not the creation policy: sign-in must not reveal it. Upper bound limits hashing cost.
    password: z.string().min(1).max(1024),
    client: z.enum(['web', 'mobile']).default('web').describe('web: HttpOnly cookies + CSRF; mobile: tokens in the body'),
    deviceLabel: z.string().trim().min(1).max(120).optional().describe('Shown in session lists, e.g. "Pixel 8"'),
    captchaToken: captchaToken,
  })
  .meta({ id: 'SignInRequest' });
export class SignInDto extends createZodDto(signInSchema) {}

export const refreshSchema = z
  .object({
    refreshToken: z
      .string()
      .min(1)
      .max(256)
      .optional()
      .describe('Mobile only. The web app sends the HttpOnly cookie and X-CSRF-Token instead.'),
  })
  // The web app may POST with no body at all (Express then leaves it undefined).
  .default({})
  .meta({ id: 'RefreshRequest' });
export class RefreshDto extends createZodDto(refreshSchema) {}

export const sessionSchema = z
  .object({
    accessTokenExpiresAt: z.iso.datetime(),
    refreshTokenExpiresAt: z.iso.datetime(),
    accessToken: z.string().optional().describe('Mobile only'),
    refreshToken: z.string().optional().describe('Mobile only. Rotated on every refresh; store encrypted.'),
  })
  .meta({ id: 'Session' });
export class SessionDto extends createZodDto(sessionSchema) {}

export const acceptInviteSchema = z
  .object({
    displayName,
    password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
    client: z.enum(['web', 'mobile']).default('web').describe('mobile: no Turnstile widget (rate limit only)'),
    captchaToken: captchaToken,
  })
  .meta({ id: 'AcceptInviteRequest' });

export const authConfigSchema = z
  .object({
    turnstileSiteKey: z.string().nullable().describe('Public Turnstile site key for the web widget; null = no CAPTCHA'),
  })
  .meta({ id: 'AuthConfig' });
export class AuthConfigDto extends createZodDto(authConfigSchema) {}
export class AcceptInviteDto extends createZodDto(acceptInviteSchema) {}

export const acceptedInviteSchema = z.object({ userId: z.uuid(), email: z.string() }).meta({ id: 'AcceptedInvite' });
export class AcceptedInviteDto extends createZodDto(acceptedInviteSchema) {}

const grantInputSchema = z
  .object({
    scopeType: z.enum(GRANT_SCOPES),
    categoryId: z.uuid().nullable().default(null).describe('Required for CATEGORY, null for ALL'),
    level: z.enum(GRANT_LEVELS),
    expiresAt: z.iso.datetime().nullable().default(null),
  })
  .meta({ id: 'AccessGrantInput' });

const grantSchema = z
  .object({
    scopeType: z.enum(GRANT_SCOPES),
    categoryId: z.uuid().nullable(),
    level: z.enum(GRANT_LEVELS),
    expiresAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'AccessGrant' });

export const createInviteSchema = z
  .object({
    email,
    roleKey: z.enum(ROLE_KEYS).exclude(['OWNER']),
    grants: z.array(grantInputSchema).max(50).default([]),
  })
  .meta({ id: 'CreateInviteRequest' });
export class CreateInviteDto extends createZodDto(createInviteSchema) {}

export const createdInviteSchema = z
  .object({
    inviteId: z.uuid(),
    email: z.string(),
    roleKey: z.enum(ROLE_KEYS),
    expiresAt: z.iso.datetime(),
    acceptUrl: z.url().describe('Single-use link. Shown once; send it to the invitee yourself.'),
  })
  .meta({ id: 'CreatedInvite' });
export class CreatedInviteDto extends createZodDto(createdInviteSchema) {}

export const replaceGrantsSchema = z
  .object({ grants: z.array(grantInputSchema).max(50) })
  .meta({ id: 'ReplaceGrantsRequest' });
export class ReplaceGrantsDto extends createZodDto(replaceGrantsSchema) {}

export const grantsSchema = z.object({ grants: z.array(grantSchema) }).meta({ id: 'AccessGrants' });
export class GrantsDto extends createZodDto(grantsSchema) {}

export const currentUserSchema = z
  .object({
    id: z.uuid(),
    email: z.string(),
    displayName: z.string(),
    roles: z.array(z.enum(ROLE_KEYS)),
    permissions: z.array(z.enum(PERMISSIONS)),
    grants: z.array(grantSchema).describe('Active grants. Empty for OWNER/ADMIN: their permissions apply everywhere.'),
  })
  .meta({ id: 'CurrentUser' });
export class CurrentUserDto extends createZodDto(currentUserSchema) {}

export const userIdParamSchema = z.object({ userId: z.uuid() });
export class UserIdParamDto extends createZodDto(userIdParamSchema) {}

export const inviteTokenParamSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
export class InviteTokenParamDto extends createZodDto(inviteTokenParamSchema) {}

export const createDeployTokenSchema = z
  .object({
    name: z.string().trim().min(1).max(80).describe('Where it is used, e.g. "github-actions buscore-mobile"'),
    scopes: z.array(z.enum(DEPLOY_TOKEN_SCOPES)).min(1).default(['apk:publish']),
  })
  .meta({ id: 'CreateDeployTokenRequest' });
export class CreateDeployTokenDto extends createZodDto(createDeployTokenSchema) {}

export const deployTokenSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    prefix: z.string().describe('First characters only; the full token is never shown again'),
    scopes: z.array(z.enum(DEPLOY_TOKEN_SCOPES)),
    createdAt: z.iso.datetime(),
    lastUsedAt: z.iso.datetime().nullable(),
    revokedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'DeployToken' });
export class DeployTokenDto extends createZodDto(deployTokenSchema) {}

export const createdDeployTokenSchema = deployTokenSchema
  .extend({ token: z.string().describe('Send as `Authorization: Deploy <token>`. Shown only in this response.') })
  .meta({ id: 'CreatedDeployToken' });
export class CreatedDeployTokenDto extends createZodDto(createdDeployTokenSchema) {}

export const deployTokenListSchema = z.object({ items: z.array(deployTokenSchema) }).meta({ id: 'DeployTokenList' });
export class DeployTokenListDto extends createZodDto(deployTokenListSchema) {}

export const deployTokenIdParamSchema = z.object({ id: z.uuid() });
export class DeployTokenIdParamDto extends createZodDto(deployTokenIdParamSchema) {}
