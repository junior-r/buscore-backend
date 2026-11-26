import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Authenticate, AuthenticateDeployToken } from '../../contexts/identity/application';
import { ProblemException } from '../http/problem.exception';
import { ACCESS_COOKIE } from './auth-cookies';
import type { AuthenticatedRequest } from './auth-request';
import { assertCsrf } from './csrf';
import { ALLOWS_DEPLOY_TOKEN, IS_PUBLIC } from './decorators';

/**
 * Global guard: every route needs a valid access token unless marked `@Public()`.
 * Mobile sends `Authorization: Bearer`; the web app sends the HttpOnly cookie plus a CSRF header.
 */
@Injectable()
export class AuthenticationGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authenticate: Authenticate,
    private readonly authenticateDeploy: AuthenticateDeployToken,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) return true;

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const deploy = /^Deploy (\S+)$/i.exec(req.header('authorization') ?? '')?.[1];
    if (deploy) {
      if (!this.reflector.getAllAndOverride<boolean>(ALLOWS_DEPLOY_TOKEN, [context.getHandler(), context.getClass()])) {
        throw new ProblemException(401, 'UNAUTHENTICATED', 'Deploy tokens are not accepted here');
      }
      const auth = await this.authenticateDeploy.execute(deploy);
      if (!auth) throw new ProblemException(401, 'SESSION_INVALID', 'Deploy token is invalid or revoked');
      req.auth = auth;
      return true;
    }
    const bearer = /^Bearer (\S+)$/i.exec(req.header('authorization') ?? '')?.[1];
    const cookie: unknown = req.cookies?.[ACCESS_COOKIE];
    const token = bearer ?? (typeof cookie === 'string' && cookie !== '' ? cookie : undefined);
    if (!token) throw new ProblemException(401, 'UNAUTHENTICATED', 'Authentication required');
    if (!bearer) assertCsrf(req);

    const auth = await this.authenticate.execute(token);
    if (!auth) throw new ProblemException(401, 'SESSION_INVALID', 'Session is invalid or expired');
    req.auth = auth;
    return true;
  }
}
