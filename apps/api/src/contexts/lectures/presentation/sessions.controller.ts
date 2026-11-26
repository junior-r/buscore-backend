import { Body, Controller, Delete, Get, Header, HttpCode, HttpStatus, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiNoContentResponse, ApiOkResponse, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ZodResponse } from 'nestjs-zod';
import { pipeline } from 'node:stream/promises';
import { CurrentPrincipal } from '../../../platform/auth-guards/decorators';
import { ProblemException } from '../../../platform/http/problem.exception';
import type { Principal } from '../../identity/application';
import { MEDIA_READER, type MediaReader } from '../application/ports/media-reader.port';
import { SessionCommandsUseCases } from '../application/use-cases/session-commands.use-cases';
import { SessionReads } from '../application/use-cases/session-reads.use-cases';
import type { MediaKind, SessionDetail, SessionSummary } from '../domain/session';
import { parseRange } from '../../../platform/http/http-range';
import {
  CreateSessionDto,
  ReorderAssetsDto,
  SessionAssetParamDto,
  SessionDetailDto,
  SessionIdParamDto,
  SessionListQueryDto,
  SessionPageDto,
  TranscriptDto,
} from './sessions.schemas';

const summary = (s: SessionSummary) => ({
  ...s,
  heldOn: s.heldOn ? s.heldOn.toISOString().slice(0, 10) : null,
  createdAt: s.createdAt.toISOString(),
  latestJob: s.latestJob ? { ...s.latestJob, updatedAt: s.latestJob.updatedAt.toISOString() } : null,
});

const detail = (s: SessionDetail): SessionDetailDto => ({
  ...summary(s),
  categoryAncestorIds: [...s.categoryAncestorIds],
  hasAudio: s.hasAudio,
  timelineVersion: s.timelineVersion,
  mediaVersion: s.mediaVersion,
  assets: s.assets.map((a) => ({ ...a, job: a.job ? { ...a.job, updatedAt: a.job.updatedAt.toISOString() } : null })),
});

@ApiTags('lectures')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('sessions')
export class SessionsController {
  constructor(
    private readonly reads: SessionReads,
    private readonly commands: SessionCommandsUseCases,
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
    return detail(await this.reads.get(actor, id));
  }

  /** An empty class (DRAFT) to add audio to with tus metadata `sessionId`. Needs `audio:upload` in the topic. */
  @Post()
  @ZodResponse({ status: 201, type: SessionDetailDto, description: 'Class created without audio' })
  async create(@CurrentPrincipal() actor: Principal, @Body() body: CreateSessionDto): Promise<SessionDetailDto> {
    const id = await this.commands.create(actor, { topicId: body.topicId, title: body.title, language: body.language, heldOn: body.heldOn ? new Date(body.heldOn) : null });
    return detail(await this.reads.get(actor, id));
  }

  /** New order of the class audio. Times are recomputed on read; the class audio is rebuilt in the background. */
  @Put(':id/assets/order')
  @ZodResponse({ status: 200, type: SessionDetailDto, description: 'Reordered (409 TIMELINE_CONFLICT when the version is stale)' })
  async reorder(@CurrentPrincipal() actor: Principal, @Param() { id }: SessionIdParamDto, @Body() body: ReorderAssetsDto): Promise<SessionDetailDto> {
    await this.commands.reorder(actor, id, body.assetIds, body.version);
    return detail(await this.reads.get(actor, id));
  }

  @Delete(':id/assets/:assetId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({ description: 'Audio removed from the class (409 ASSET_BUSY while it is still processing)' })
  async removeAsset(@CurrentPrincipal() actor: Principal, @Param() { id, assetId }: SessionAssetParamDto): Promise<void> {
    await this.commands.removeAsset(actor, id, assetId);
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

