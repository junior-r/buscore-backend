import { createParamDecorator, SetMetadata, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import type { AppAbility, Principal } from '../../contexts/identity/application';
import type { AuthenticatedRequest } from './auth-request';

export const IS_PUBLIC = 'buscore:isPublic';
/** Route needs no access token (sign-in, health, invite acceptance). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const ALLOWS_DEPLOY_TOKEN = 'buscore:allowsDeployToken';
/**
 * Also accept `Authorization: Deploy <token>` (CI machine credential). Opt-in per route: everywhere
 * else a deploy token is rejected with 401, whatever its scopes.
 */
export const AllowDeployToken = () => SetMetadata(ALLOWS_DEPLOY_TOKEN, true);

export type PolicyCheck = (ability: AppAbility) => boolean;
export const POLICY_CHECKS = 'buscore:policyChecks';
/** Coarse CASL check before the handler runs. Use cases still check instances (grants, targets). */
export const RequirePolicy = (...checks: PolicyCheck[]) => SetMetadata(POLICY_CHECKS, checks);

export const CurrentPrincipal = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => {
  const auth = ctx.switchToHttp().getRequest<AuthenticatedRequest>().auth;
  if (!auth) throw new UnauthorizedException();
  return auth.principal;
});
