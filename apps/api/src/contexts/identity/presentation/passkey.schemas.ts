import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const credential = z
  .record(z.string(), z.unknown())
  .describe('PublicKeyCredential as JSON (`credential.toJSON()` / @simplewebauthn/browser), verified by the server');

export const passkeyCeremonySchema = z
  .object({
    challengeId: z.uuid().describe('Send it back with the response; valid once, for 5 minutes'),
    options: z
      .record(z.string(), z.unknown())
      .describe('WebAuthn options JSON for navigator.credentials.create()/get() (startRegistration/startAuthentication)'),
  })
  .meta({ id: 'PasskeyCeremony' });
export class PasskeyCeremonyDto extends createZodDto(passkeyCeremonySchema) {}

export const startPasskeyRegistrationSchema = z
  .object({ password: z.string().min(1).max(1024).describe('Current password: a session alone cannot add a passkey') })
  .meta({ id: 'StartPasskeyRegistrationRequest' });
export class StartPasskeyRegistrationDto extends createZodDto(startPasskeyRegistrationSchema) {}

export const finishPasskeyRegistrationSchema = z
  .object({
    challengeId: z.uuid(),
    response: credential,
    name: z.string().trim().min(1).max(80).describe('Shown in the passkey list, e.g. "Windows Hello · PC de casa"'),
  })
  .meta({ id: 'FinishPasskeyRegistrationRequest' });
export class FinishPasskeyRegistrationDto extends createZodDto(finishPasskeyRegistrationSchema) {}

export const passkeySignInSchema = z
  .object({
    challengeId: z.uuid(),
    response: credential,
    client: z.enum(['web', 'mobile']).default('web').describe('web: HttpOnly cookies + CSRF; mobile: tokens in the body'),
    deviceLabel: z.string().trim().min(1).max(120).optional(),
  })
  .meta({ id: 'PasskeySignInRequest' });
export class PasskeySignInDto extends createZodDto(passkeySignInSchema) {}

export const passkeySchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    synced: z.boolean().describe('true for passkeys synced by a password manager (multi-device)'),
    createdAt: z.iso.datetime(),
    lastUsedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'Passkey' });
export type PasskeyJson = z.infer<typeof passkeySchema>;
export class PasskeyDto extends createZodDto(passkeySchema) {}

export const passkeyListSchema = z.object({ items: z.array(passkeySchema) }).meta({ id: 'PasskeyList' });
export class PasskeyListDto extends createZodDto(passkeyListSchema) {}

export const passkeyIdParamSchema = z.object({ id: z.uuid() });
export class PasskeyIdParamDto extends createZodDto(passkeyIdParamSchema) {}
