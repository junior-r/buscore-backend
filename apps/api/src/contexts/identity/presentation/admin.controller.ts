import { Body, Controller, Param, Post, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { ZodResponse } from 'nestjs-zod';
import { CurrentPrincipal, RequirePolicy } from '../../../platform/auth-guards/decorators';
import type { Principal } from '../domain/principal';
import { CreateInvite } from '../application/use-cases/create-invite.use-case';
import { GrantAccess } from '../application/use-cases/grant-access.use-case';
import { grantFromJson, grantToJson } from './grant-mapping';
import { CreatedInviteDto, CreateInviteDto, GrantsDto, ReplaceGrantsDto, UserIdParamDto } from './identity.schemas';

@ApiTags('admin')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('admin')
export class AdminController {
  constructor(
    private readonly createInvite: CreateInvite,
    private readonly grantAccess: GrantAccess,
  ) {}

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
