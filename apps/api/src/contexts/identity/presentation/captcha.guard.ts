import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ProblemException } from '../../../platform/http/problem.exception';
import { CAPTCHA_VERIFIER, type CaptchaVerifier } from '../application/ports/captcha-verifier.port';

/**
 * Requires a valid Turnstile token (`captchaToken` in the body) on web forms. The Android app
 * (`client: 'mobile'`) has no widget and is covered by the rate limit only. Runs after the
 * throttler, so rate limits apply before Cloudflare is asked.
 */
@Injectable()
export class CaptchaGuard implements CanActivate {
  constructor(@Inject(CAPTCHA_VERIFIER) private readonly captcha: CaptchaVerifier) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const body = (req.body ?? {}) as { client?: unknown; captchaToken?: unknown };
    if (body.client === 'mobile') return true;
    const token = typeof body.captchaToken === 'string' ? body.captchaToken : undefined;
    const cf = req.headers['cf-connecting-ip'];
    const ip = (typeof cf === 'string' && cf) || req.ip;
    if (await this.captcha.verify(token, ip)) return true;
    throw new ProblemException(400, 'CAPTCHA_FAILED', 'Human verification failed. Try again.');
  }
}
