import { Controller, Get, Inject, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ZodResponse } from 'nestjs-zod';
import { CLOCK, type Clock } from '../../shared-kernel/application/clock.port';
import { Public } from '../auth-guards/decorators';
import { HealthDto } from './health.schemas';

export const APP_VERSION = Symbol('APP_VERSION');

/**
 * Liveness: `GET /api/health`. Public, cheap, no dependency checks and no config details, so
 * clients (mobile upload worker, web) can use it before each attempt.
 */
@ApiTags('system')
@Public()
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_VERSION) private readonly version: string,
  ) {}

  @Get()
  @ZodResponse({ status: 200, type: HealthDto, description: 'API process is alive' })
  get(): HealthDto {
    return {
      status: 'ok',
      service: 'buscore-api',
      version: this.version,
      uptimeSeconds: Math.floor(process.uptime()),
      time: this.clock.now().toISOString(),
    };
  }
}
