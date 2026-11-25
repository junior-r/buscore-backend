import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { ProblemException } from '../http/problem.exception';
import { CSRF_COOKIE, CSRF_HEADER } from './auth-cookies';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Double-submit check for cookie-authenticated, state-changing requests. */
export function assertCsrf(req: Request): void {
  if (SAFE_METHODS.has(req.method)) return;
  const cookie: unknown = req.cookies?.[CSRF_COOKIE];
  const header = req.header(CSRF_HEADER);
  const valid =
    typeof cookie === 'string' &&
    typeof header === 'string' &&
    cookie.length > 0 &&
    cookie.length === header.length &&
    timingSafeEqual(Buffer.from(cookie), Buffer.from(header));
  if (!valid) throw new ProblemException(403, 'CSRF_FAILED', 'Missing or invalid CSRF token');
}
