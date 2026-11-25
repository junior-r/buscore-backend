import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { ZodResponse } from 'nestjs-zod';
import { CurrentPrincipal } from '../../../platform/auth-guards/decorators';
import type { Principal } from '../domain/principal';
import { GetCurrentUser } from '../application/use-cases/get-current-user.use-case';
import { grantToJson } from './grant-mapping';
import { CurrentUserDto } from './identity.schemas';

@ApiTags('auth')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('me')
export class MeController {
  constructor(private readonly getCurrentUser: GetCurrentUser) {}

  @Get()
  @ZodResponse({ status: 200, type: CurrentUserDto, description: 'The signed-in user, roles, permissions and grants' })
  get(@CurrentPrincipal() principal: Principal): CurrentUserDto {
    const view = this.getCurrentUser.execute(principal);
    return { ...view, roles: [...view.roles], permissions: [...view.permissions], grants: view.grants.map(grantToJson) };
  }
}
