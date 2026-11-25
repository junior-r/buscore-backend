import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { buildAbility } from '../../contexts/identity/application';
import { CLOCK, type Clock } from '../../shared-kernel/application/clock.port';
import { ProblemException } from '../http/problem.exception';
import type { AuthenticatedRequest } from './auth-request';
import { POLICY_CHECKS, type PolicyCheck } from './decorators';

/** Runs `@RequirePolicy` checks against the CASL ability built from the request's principal. */
@Injectable()
export class PolicyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const checks = this.reflector.getAllAndOverride<PolicyCheck[]>(POLICY_CHECKS, [context.getHandler(), context.getClass()]);
    if (!checks?.length) return true;
    const auth = context.switchToHttp().getRequest<AuthenticatedRequest>().auth;
    if (!auth) throw new ProblemException(401, 'UNAUTHENTICATED', 'Authentication required');
    const ability = buildAbility(auth.principal, this.clock.now());
    if (!checks.every((check) => check(ability))) throw new ProblemException(403, 'FORBIDDEN', 'You are not allowed to do this');
    return true;
  }
}
