import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiNoContentResponse, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import { ZodResponse } from 'nestjs-zod';
import { CurrentPrincipal } from '../../../platform/auth-guards/decorators';
import { ManagePasskeys } from '../application/use-cases/passkeys.use-cases';
import type { Passkey } from '../domain/passkey';
import type { Principal } from '../domain/principal';
import {
  FinishPasskeyRegistrationDto,
  PasskeyCeremonyDto,
  PasskeyDto,
  PasskeyIdParamDto,
  PasskeyListDto,
  StartPasskeyRegistrationDto,
  type PasskeyJson,
} from './passkey.schemas';

export const passkeyJson = (p: Passkey): PasskeyJson => ({
  id: p.id,
  name: p.name,
  synced: p.deviceType === 'multiDevice',
  createdAt: p.createdAt.toISOString(),
  lastUsedAt: p.lastUsedAt?.toISOString() ?? null,
});

/** The signed-in user's passkeys. Adding one asks for the password again. */
@ApiTags('auth')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('me/passkeys')
export class PasskeysController {
  constructor(private readonly passkeys: ManagePasskeys) {}

  @Get()
  @ZodResponse({ status: 200, type: PasskeyListDto, description: 'Passkeys of the signed-in user' })
  async list(@CurrentPrincipal() actor: Principal): Promise<PasskeyListDto> {
    return { items: (await this.passkeys.list(actor)).map(passkeyJson) };
  }

  @Post('registration/options')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ThrottlerGuard)
  @ZodResponse({ status: 200, type: PasskeyCeremonyDto, description: 'Options for navigator.credentials.create(). 401 INVALID_CREDENTIALS on a wrong password' })
  startRegistration(@CurrentPrincipal() actor: Principal, @Body() body: StartPasskeyRegistrationDto): Promise<PasskeyCeremonyDto> {
    return this.passkeys.startRegistration(actor, body.password);
  }

  @Post('registration')
  @ZodResponse({ status: 201, type: PasskeyDto, description: 'Passkey added. 401 PASSKEY_INVALID if the response does not verify' })
  async finishRegistration(@CurrentPrincipal() actor: Principal, @Body() body: FinishPasskeyRegistrationDto, @Req() req: Request): Promise<PasskeyDto> {
    return passkeyJson(await this.passkeys.finishRegistration(actor, { challengeId: body.challengeId, response: body.response, name: body.name, ip: req.ip }));
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({ description: 'Passkey removed (the authenticator may still list it until deleted there)' })
  async remove(@CurrentPrincipal() actor: Principal, @Param() params: PasskeyIdParamDto, @Req() req: Request): Promise<void> {
    await this.passkeys.remove(actor, params.id, req.ip);
  }
}
