import { Controller, Get, Header, Inject, Param, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOkResponse, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ZodResponse } from 'nestjs-zod';
import { pipeline } from 'node:stream/promises';
import { CurrentPrincipal } from '../../../platform/auth-guards/decorators';
import { ProblemException } from '../../../platform/http/problem.exception';
import type { Principal } from '../../identity/application';
import { MEDIA_READER, type MediaReader } from '../application/ports/media-reader.port';
import { SessionReads } from '../application/use-cases/session-reads.use-cases';
import type { MediaKind, SessionSummary } from '../domain/session';
import { parseRange } from '../../../platform/http/http-range';
import { SessionDetailDto, SessionIdParamDto, SessionListQueryDto, SessionPageDto, TranscriptDto } from './sessions.schemas';

const summary = (s: SessionSummary) => ({
  ...s,
  heldOn: s.heldOn ? s.heldOn.toISOString().slice(0, 10) : null,
  createdAt: s.createdAt.toISOString(),
  latestJob: s.latestJob ? { ...s.latestJob, updatedAt: s.latestJob.updatedAt.toISOString() } : null,
});

@ApiTags('lectures')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('sessions')
export class SessionsController {
  constructor(
    private readonly reads: SessionReads,
    @Inject(MEDIA_READER) private readonly media: MediaReader,
  ) {}

  @Get()
  @ZodResponse({ status: 200, type: SessionPageDto, description: 'Sessions you may read, newest first (cursor pagination)' })
  async list(@CurrentPrincipal() actor: Principal, @Query() query: SessionListQueryDto): Promise<SessionPageDto> {
    const page = await this.reads.list(actor, query);
    return { items: page.items.map(summary), nextCursor: page.nextCursor };
  }

  @Get(':id')
  @ZodResponse({ status: 200, type: SessionDetailDto, description: 'Session with its topic, category path and latest job' })
  async get(@CurrentPrincipal() actor: Principal, @Param() { id }: SessionIdParamDto): Promise<SessionDetailDto> {
    const s = await this.reads.get(actor, id);
    return { ...summary(s), categoryAncestorIds: [...s.categoryAncestorIds], hasAudio: s.hasAudio };
  }

  @Get(':id/transcript')
  @ZodResponse({ status: 200, type: TranscriptDto, description: 'Current transcript with timed segments (409 TRANSCRIPT_NOT_READY before)' })
  async transcript(@CurrentPrincipal() actor: Principal, @Param() { id }: SessionIdParamDto): Promise<TranscriptDto> {
    const t = await this.reads.transcript(actor, id);
    return { ...t, createdAt: t.createdAt.toISOString(), segments: [...t.segments] };
  }

  /** Playback audio (Opus/Ogg) with HTTP Range, after authorization. No public file paths. */
  @Get(':id/audio')
  @ApiProduces('audio/ogg')
  @ApiOkResponse({ description: 'Audio bytes; supports Range (206) for seeking', schema: { type: 'string', format: 'binary' } })
  @Header('Cache-Control', 'private, max-age=3600')
  async audio(@CurrentPrincipal() actor: Principal, @Param() { id }: SessionIdParamDto, @Req() req: Request, @Res() res: Response): Promise<void> {
    await this.stream(actor, id, 'audio', req, res);
  }

  /** Waveform peaks (audiowaveform JSON v2: 10 min/max pairs per second). */
  @Get(':id/peaks')
  @ApiProduces('application/json')
  @ApiOkResponse({ description: 'Waveform peaks JSON', schema: { type: 'object' } })
  @Header('Cache-Control', 'private, max-age=3600')
  async peaks(@CurrentPrincipal() actor: Principal, @Param() { id }: SessionIdParamDto, @Req() req: Request, @Res() res: Response): Promise<void> {
    await this.stream(actor, id, 'peaks', req, res);
  }

  private async stream(actor: Principal, id: string, kind: MediaKind, req: Request, res: Response): Promise<void> {
    const file = await this.reads.media(actor, id, kind);
    const size = await this.media.size(file.path);
    if (size === null) throw new ProblemException(409, 'MEDIA_NOT_READY', 'The audio file is not available yet');

    const range = parseRange(req.header('range'), size);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (range.kind === 'unsatisfiable') {
      res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
      return;
    }
    if (range.kind === 'partial') {
      res.status(206).setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
      res.setHeader('Content-Length', String(range.end - range.start + 1));
    } else {
      res.status(200).setHeader('Content-Length', String(size));
    }
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    // A client that seeks aborts the previous request: ignore the resulting stream error.
    await pipeline(this.media.open(file.path, range.kind === 'partial' ? range : undefined), res).catch(() => undefined);
  }
}

