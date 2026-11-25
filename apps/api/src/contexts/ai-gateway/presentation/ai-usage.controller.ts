import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import { z } from 'zod';
import { RequirePolicy } from '../../../platform/auth-guards/decorators';
import { AiUsageQuery } from '../application/ai-usage.query';
import { PROVIDER_IDS } from '../domain/provider-id';

const usageSchema = z
  .object({
    providers: z.array(
      z.object({
        provider: z.enum(PROVIDER_IDS),
        breaker: z.enum(['CLOSED', 'OPEN', 'HALF_OPEN']),
        breakerReason: z.string().nullable(),
        blockedUntil: z.iso.datetime().nullable().describe('Rate limit / quota block (e.g. OpenRouter daily limit until 00:00 UTC)'),
        blockedReason: z.string().nullable(),
        today: z.number().int().describe('Requests counted today (UTC)'),
        dailyLimit: z.number().int().describe('0 = no daily limit'),
        interactiveReserve: z.number().int(),
        monthCostUsd: z.number().describe('claude-cli: notional estimate, never billed (subscription, extra usage off)'),
      }),
    ),
    daily: z.array(
      z.object({
        provider: z.string(),
        day: z.iso.date(),
        requests: z.number().int(),
        failures: z.number().int(),
        rateLimited: z.number().int(),
        tokensIn: z.number().int(),
        tokensOut: z.number().int(),
        costUsd: z.number(),
      }),
    ),
    recent: z.array(
      z.object({
        id: z.uuid(),
        at: z.iso.datetime(),
        task: z.string(),
        provider: z.string(),
        modelId: z.string().nullable(),
        promptId: z.string(),
        promptVersion: z.string(),
        origin: z.string(),
        fallbackFrom: z.string().nullable(),
        repair: z.boolean(),
        status: z.string(),
        errorClass: z.string().nullable(),
        latencyMs: z.number().int(),
      }),
    ),
  })
  .meta({ id: 'AiUsage' });

export class AiUsageDto extends createZodDto(usageSchema) {}
export class AiUsageQueryDto extends createZodDto(z.object({ days: z.coerce.number().int().min(1).max(90).default(14) })) {}

@ApiTags('admin')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('admin/ai/usage')
export class AiUsageController {
  constructor(private readonly usage: AiUsageQuery) {}

  @Get()
  @RequirePolicy((ability) => ability.can('read', 'System'))
  @ZodResponse({ status: 200, type: AiUsageDto, description: 'AI providers: breaker, quota blocks, daily usage and the latest calls (metadata only)' })
  async get(@Query() query: AiUsageQueryDto): Promise<AiUsageDto> {
    const r = await this.usage.execute(query.days);
    return {
      providers: r.providers.map((p) => ({ ...p, blockedUntil: p.blockedUntil?.toISOString() ?? null })),
      daily: r.daily,
      recent: r.recent.map((x) => ({ ...x, at: x.at.toISOString() })),
    };
  }
}
