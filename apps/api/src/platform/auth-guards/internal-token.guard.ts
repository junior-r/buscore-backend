import { timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { ProblemException } from '../http/problem.exception';

/**
 * Service-to-service calls (tusd hooks). `X-Internal-Token` header, or `?token=` because tusd
 * cannot add headers to its hook requests. These routes live outside `/api`, so the tunnel never
 * routes them; the token is defense in depth.
 */
@Injectable()
export class InternalTokenGuard implements CanActivate {
  private readonly expected?: Buffer;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.expected = config.secrets.internalToken ? Buffer.from(config.secrets.internalToken) : undefined;
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const header = req.header('x-internal-token');
    const query = typeof req.query['token'] === 'string' ? req.query['token'] : undefined;
    const given = Buffer.from(header ?? query ?? '');
    if (!this.expected || given.length !== this.expected.length || !timingSafeEqual(given, this.expected)) {
      throw new ProblemException(401, 'UNAUTHENTICATED', 'Invalid internal token');
    }
    return true;
  }
}
