import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiNoContentResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { ZodResponse } from 'nestjs-zod';
import { CurrentPrincipal, RequirePolicy } from '../../../platform/auth-guards/decorators';
import type { Principal } from '../domain/principal';
import type { DeployToken } from '../domain/deploy-token';
import { ManageDeployTokens } from '../application/use-cases/deploy-tokens.use-cases';
import { CreateInvite } from '../application/use-cases/create-invite.use-case';
import { GrantAccess } from '../application/use-cases/grant-access.use-case';
import { grantFromJson, grantToJson } from './grant-mapping';
import {
  CreatedDeployTokenDto,
  CreateDeployTokenDto,
  CreatedInviteDto,
  CreateInviteDto,
  DeployTokenIdParamDto,
  DeployTokenListDto,
  type DeployTokenDto,
  GrantsDto,
  ReplaceGrantsDto,
  UserIdParamDto,
} from './identity.schemas';

const tokenDto = (t: DeployToken): DeployTokenDto => ({
  id: t.id,
  name: t.name,
  prefix: t.prefix,
  scopes: [...t.scopes],
  createdAt: t.createdAt.toISOString(),
  lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
  revokedAt: t.revokedAt?.toISOString() ?? null,
});

@ApiTags('admin')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('admin')
export class AdminController {
  constructor(
    private readonly createInvite: CreateInvite,
    private readonly grantAccess: GrantAccess,
    private readonly deployTokens: ManageDeployTokens,
  ) {}

  @Post('deploy-tokens')
  @ZodResponse({ status: 201, type: CreatedDeployTokenDto, description: 'Owner only. The token is shown only in this response.' })
  async postDeployToken(@CurrentPrincipal() actor: Principal, @Body() body: CreateDeployTokenDto, @Req() req: Request): Promise<CreatedDeployTokenDto> {
    const { token, secret } = await this.deployTokens.create(actor, { name: body.name, scopes: body.scopes, ip: req.ip });
    return { ...tokenDto(token), token: secret };
  }

  @Get('deploy-tokens')
  @ZodResponse({ status: 200, type: DeployTokenListDto, description: 'Owner only. Never includes the tokens themselves.' })
  async getDeployTokens(@CurrentPrincipal() actor: Principal): Promise<DeployTokenListDto> {
    return { items: (await this.deployTokens.list(actor)).map(tokenDto) };
  }

  @Delete('deploy-tokens/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({ description: 'Revoked at once (idempotent)' })
  async deleteDeployToken(@CurrentPrincipal() actor: Principal, @Param() { id }: DeployTokenIdParamDto, @Req() req: Request): Promise<void> {
    await this.deployTokens.revoke(actor, id, req.ip);
  }

  @Post('invites')
  @RequirePolicy((ability) => ability.can('create', 'Invite'))
  @ZodResponse({ status: 201, type: CreatedInviteDto, description: 'Invite created; the link is shown only once' })
  async postInvite(@CurrentPrincipal() actor: Principal, @Body() body: CreateInviteDto, @Req() req: Request): Promise<CreatedInviteDto> {
    const invite = await this.createInvite.execute(actor, {
      email: body.email,
      roleKey: body.roleKey,
      grants: body.grants.map(grantFromJson),
      ip: req.ip,
    });
    return {
      inviteId: invite.inviteId,
      email: invite.email,
      roleKey: invite.roleKey,
      expiresAt: invite.expiresAt.toISOString(),
      acceptUrl: invite.acceptUrl,
    };
  }

  @Put('users/:userId/grants')
  @RequirePolicy((ability) => ability.can('update', 'User'))
  @ZodResponse({ status: 200, type: GrantsDto, description: 'Grants replaced' })
  async putGrants(
    @CurrentPrincipal() actor: Principal,
    @Param() params: UserIdParamDto,
    @Body() body: ReplaceGrantsDto,
    @Req() req: Request,
  ): Promise<GrantsDto> {
    const grants = await this.grantAccess.execute(actor, { userId: params.userId, grants: body.grants.map(grantFromJson), ip: req.ip });
    return { grants: grants.map(grantToJson) };
  }
}
