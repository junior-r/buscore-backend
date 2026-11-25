import { Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { ZodResponse } from 'nestjs-zod';
import { CurrentPrincipal, RequirePolicy } from '../../../platform/auth-guards/decorators';
import type { Principal } from '../../identity/application';
import { AudioJobQueries } from '../application/use-cases/audio-job-queries.use-cases';
import type { AudioJob } from '../domain/audio-job';
import { AudioJobDetailDto, AudioJobDto, AudioJobIdParamDto, AudioJobListDto, ProviderStatusDto } from './audio-jobs.schemas';

const iso = (d: Date | null) => d?.toISOString() ?? null;
const toDto = (j: AudioJob): AudioJobDto => ({
  id: j.id,
  state: j.state,
  stateReason: j.stateReason,
  attempt: j.attempt,
  remoteStatus: j.remoteStatus,
  remoteProgress: j.remoteProgress,
  lastErrorCode: j.lastErrorCode,
  submittedAt: iso(j.submittedAt),
  createdAt: j.createdAt.toISOString(),
  updatedAt: j.updatedAt.toISOString(),
});

@ApiTags('ingestion')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller()
export class AudioJobsController {
  constructor(private readonly queries: AudioJobQueries) {}

  @Get('audio-jobs')
  @ZodResponse({ status: 200, type: AudioJobListDto, description: 'Your recent uploads, newest first' })
  async list(@CurrentPrincipal() actor: Principal): Promise<AudioJobListDto> {
    return { items: (await this.queries.listMine(actor)).map(toDto) };
  }

  @Get('audio-jobs/:id')
  @ZodResponse({ status: 200, type: AudioJobDetailDto, description: 'Job state with its full timeline' })
  async get(@CurrentPrincipal() actor: Principal, @Param() { id }: AudioJobIdParamDto): Promise<AudioJobDetailDto> {
    const { job, sessionId, events } = await this.queries.get(actor, id);
    return { ...toDto(job), sessionId, events: events.map((e) => ({ ...e, at: e.at.toISOString() })) };
  }

  @Post('audio-jobs/:id/retry')
  @HttpCode(HttpStatus.OK)
  @ZodResponse({ status: 200, type: AudioJobDto, description: 'FAILED_PERMANENT job queued again (send Idempotency-Key)' })
  async retry(@CurrentPrincipal() actor: Principal, @Param() { id }: AudioJobIdParamDto): Promise<AudioJobDto> {
    return toDto(await this.queries.retry(actor, id));
  }

  @Get('admin/transcription-provider')
  @RequirePolicy((ability) => ability.can('read', 'System'))
  @ZodResponse({ status: 200, type: ProviderStatusDto, description: 'Circuit breaker and job counts per state' })
  async providerStatus(): Promise<ProviderStatusDto> {
    const { breaker, jobs } = await this.queries.providerStatus();
    const at = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
    return {
      breaker: {
        status: breaker.status,
        reason: breaker.reason,
        openedAt: at(breaker.openedAt),
        cooldownMs: breaker.cooldownMs,
        lastProbeAt: at(breaker.lastProbeAt),
        lastProbeOk: breaker.lastProbeOk,
      },
      jobs,
    };
  }
}
