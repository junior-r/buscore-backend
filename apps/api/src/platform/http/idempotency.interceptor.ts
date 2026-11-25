import { createHash } from 'node:crypto';
import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Response } from 'express';
import { from, lastValueFrom, type Observable } from 'rxjs';
import type { Prisma } from '../../generated/prisma/client';
import { isUniqueViolation } from '../../shared-kernel/infrastructure/prisma/db-errors';
import { PrismaService } from '../../shared-kernel/infrastructure/prisma/prisma.service';
import type { AuthenticatedRequest } from '../auth-guards/auth-request';
import { ProblemException } from './problem.exception';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const TTL_MS = 48 * 3_600_000;
const KEY = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * `Idempotency-Key` (PROJECT_PROPOSAL §6.5) for authenticated mutations:
 * same key + same request → the stored response is replayed; same key + different request →
 * 422 IDEMPOTENCY_KEY_REUSED; same key still running → 409 IN_PROGRESS. Errors are not stored,
 * so a failed request can be retried with the same key. Keys live 48 h, per user.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const key = req.header('idempotency-key');
    const userId = req.auth?.principal.userId;
    if (!key || !userId || !MUTATING.has(req.method)) return next.handle();
    if (!KEY.test(key)) throw new ProblemException(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key must be 8-128 characters [A-Za-z0-9_-]');
    return from(this.run(context, next, key, userId, req));
  }

  private async run(context: ExecutionContext, next: CallHandler, key: string, userId: string, req: AuthenticatedRequest): Promise<unknown> {
    const res = context.switchToHttp().getResponse<Response>();
    const path = req.originalUrl.split('?')[0]!.slice(0, 512);
    const requestHash = createHash('sha256').update(`${req.method} ${path}\n${JSON.stringify(req.body ?? null)}`).digest('hex');
    const db = this.prisma.client.idempotencyKey;
    const now = new Date();

    await db.deleteMany({ where: { userId, key, expiresAt: { lt: now } } });
    try {
      await db.create({ data: { key, userId, method: req.method, path, requestHash, expiresAt: new Date(now.getTime() + TTL_MS) } });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const stored = await db.findUnique({ where: { userId_key: { userId, key } } });
      if (!stored || stored.requestHash !== requestHash) {
        throw new ProblemException(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used for a different request');
      }
      if (stored.statusCode === null) throw new ProblemException(409, 'IN_PROGRESS', 'The original request is still running');
      res.status(stored.statusCode).setHeader('Idempotent-Replayed', 'true');
      return stored.responseBody ?? undefined;
    }

    try {
      const body: unknown = await lastValueFrom(next.handle(), { defaultValue: undefined });
      await db.update({
        where: { userId_key: { userId, key } },
        data: { statusCode: res.statusCode, responseBody: (body ?? null) as Prisma.InputJsonValue },
      });
      return body;
    } catch (error) {
      await db.delete({ where: { userId_key: { userId, key } } }).catch(() => undefined);
      throw error;
    }
  }
}

