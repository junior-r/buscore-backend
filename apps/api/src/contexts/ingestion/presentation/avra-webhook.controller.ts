import { Controller, HttpCode, Post, Req, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../../../platform/auth-guards/decorators';
import { ProblemException } from '../../../platform/http/problem.exception';
import { ReceiveProviderWebhook } from '../application/use-cases/provider-events.use-cases';

/**
 * `POST /api/webhooks/avra`: the URL stored on the `buscore-upload` token in Avra (it cannot be
 * edited there, so this path is fixed). Must answer directly (Avra does not follow redirects) and
 * fast (10 s timeout): verify + store in the inbox, process later.
 */
@ApiExcludeController()
@Public()
@SkipThrottle()
@Controller({ path: 'webhooks/avra', version: VERSION_NEUTRAL })
export class AvraWebhookController {
  constructor(private readonly receive: ReceiveProviderWebhook) {}

  @Post()
  @HttpCode(200)
  async post(@Req() req: RawBodyRequest<Request>): Promise<{ received: true }> {
    const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
    const outcome = await this.receive.execute(req.rawBody ?? Buffer.alloc(0), headers);
    if (outcome === 'NOT_CONFIGURED') throw new ProblemException(503, 'UNAVAILABLE', 'Webhook receiver not configured');
    if (outcome === 'REJECTED') throw new ProblemException(401, 'INVALID_SIGNATURE', 'Invalid or stale webhook signature');
    return { received: true };
  }
}
