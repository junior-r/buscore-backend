import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiCookieAuth, ApiOkResponse, ApiProduces, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { ZodResponse } from 'nestjs-zod';
import { pipeline } from 'node:stream/promises';
import { Inject } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../../config/app-config';
import { AllowDeployToken, CurrentPrincipal, Public, RequirePolicy } from '../../../platform/auth-guards/decorators';
import type { AuthenticatedRequest } from '../../../platform/auth-guards/auth-request';
import { parseRange } from '../../../platform/http/http-range';
import { ProblemException } from '../../../platform/http/problem.exception';
import type { Principal } from '../../identity/application';
import { APK_STORE, ApkTooLarge, type ApkStore } from '../application/ports/distribution.ports';
import { ApkPortal, ServeApkDownload, type DownloadLink } from '../application/use-cases/apk-portal.use-cases';
import { ManageApkReleases, PublishApk } from '../application/use-cases/apk-publishing.use-cases';
import type { ApkRelease } from '../domain/apk-release';
import {
  AdminApkReleaseListDto,
  ApkIdParamDto,
  ApkReleaseDto,
  ApkReleaseListDto,
  ChannelQueryDto,
  DownloadLinkDto,
  PublishQueryDto,
  UpdateApkReleaseDto,
  UpdateCheckDto,
  UpdateCheckQueryDto,
} from './apk.schemas';

const APK_MIME = 'application/vnd.android.package-archive';

const toDto = (r: ApkRelease): ApkReleaseDto => ({
  id: r.id,
  channel: r.channel,
  versionCode: r.versionCode ?? 0,
  versionName: r.versionName ?? '',
  minSdk: r.minSdk,
  sizeBytes: r.sizeBytes,
  sha256: r.sha256,
  signingCertSha256: r.signingCertSha256,
  releaseNotes: r.releaseNotes,
  minSupportedVersionCode: r.minSupportedVersionCode,
  publishedAt: (r.publishedAt ?? r.createdAt).toISOString(),
});
const linkDto = (l: DownloadLink): DownloadLinkDto => ({ url: l.url, expiresAt: l.expiresAt.toISOString() });

/** APK portal for users with `apk:download` (web /downloads, in-app update check). */
@ApiTags('apk')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('apk')
export class ApkController {
  constructor(private readonly portal: ApkPortal) {}

  @Get('releases')
  @ZodResponse({ status: 200, type: ApkReleaseListDto, description: 'Published releases, newest first per channel' })
  async list(@CurrentPrincipal() actor: Principal, @Query() { channel }: ChannelQueryDto): Promise<ApkReleaseListDto> {
    return { items: (await this.portal.list(actor, channel)).map(toDto) };
  }

  @Get('latest')
  @ZodResponse({ status: 200, type: UpdateCheckDto, description: 'In-app update check: is there a newer (or mandatory) version, and where to get it' })
  async latest(@CurrentPrincipal() actor: Principal, @Query() q: UpdateCheckQueryDto): Promise<UpdateCheckDto> {
    const { release, decision, link } = await this.portal.latest(actor, q.channel, q.versionCode);
    return { ...decision, latest: release ? toDto(release) : null, download: link ? linkDto(link) : null };
  }

  @Post('releases/:id/download-link')
  @HttpCode(HttpStatus.OK)
  @ZodResponse({ status: 200, type: DownloadLinkDto, description: 'Short-lived signed link (default 5 min)' })
  async link(@CurrentPrincipal() actor: Principal, @Param() { id }: ApkIdParamDto): Promise<DownloadLinkDto> {
    return linkDto(await this.portal.createLink(actor, id));
  }
}

/** The signed link itself: no session (Android's installer and plain browsers can fetch it). */
@ApiTags('apk')
@Public()
@SkipThrottle()
@Controller('apk/download')
export class ApkDownloadController {
  constructor(
    private readonly serve: ServeApkDownload,
    @Inject(APK_STORE) private readonly store: ApkStore,
  ) {}

  @Get(':token')
  @ApiProduces(APK_MIME)
  @ApiOkResponse({ description: 'The APK (Range supported). `Repr-Digest` carries its SHA-256.', schema: { type: 'string', format: 'binary' } })
  async download(@Param('token') token: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    const range = req.header('range');
    const release = await this.serve.resolve(token, { record: !range || /^bytes=0-/.test(range), ip: req.ip });
    const size = await this.store.size(release.filePath);
    if (size === null) throw new ProblemException(404, 'APK_RELEASE_NOT_FOUND', 'APK file is missing');
    const decision = parseRange(range, size);
    res.setHeader('Content-Type', APK_MIME);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="buscore-${release.versionName ?? 'app'}-${release.versionCode ?? 0}.apk"`);
    res.setHeader('Repr-Digest', `sha-256=:${Buffer.from(release.sha256, 'hex').toString('base64')}:`);
    if (decision.kind === 'unsatisfiable') {
      res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
      return;
    }
    if (decision.kind === 'partial') {
      res.status(206).setHeader('Content-Range', `bytes ${decision.start}-${decision.end}/${size}`);
      res.setHeader('Content-Length', String(decision.end - decision.start + 1));
    } else {
      res.status(200).setHeader('Content-Length', String(size));
    }
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    await pipeline(this.store.open(release.filePath, decision.kind === 'partial' ? decision : undefined), res).catch(() => undefined);
  }
}

/** Admin: upload (raw APK body), list every upload, edit notes/minimum version, withdraw. */
@ApiTags('admin')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('admin/apk-releases')
export class AdminApkController {
  constructor(
    private readonly publish: PublishApk,
    private readonly manage: ManageApkReleases,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post()
  @AllowDeployToken()
  @RequirePolicy((ability) => ability.can('create', 'ApkRelease'))
  @ApiConsumes(APK_MIME)
  @ApiBody({ description: 'The signed release APK (raw body)', schema: { type: 'string', format: 'binary' } })
  @ZodResponse({
    status: 201,
    type: ApkReleaseDto,
    description:
      'Verified and published (session with apk:publish, or `Authorization: Deploy <token>` from CI). Older releases beyond APK_RETAIN_PER_CHANNEL are archived. 422 with code WRONG_PACKAGE / UNTRUSTED_SIGNER / VERSION_NOT_NEWER / INVALID_APK otherwise',
  })
  async upload(@CurrentPrincipal() actor: Principal, @Query() q: PublishQueryDto, @Req() req: Request): Promise<ApkReleaseDto> {
    if (!req.is(APK_MIME) && !req.is('application/octet-stream')) {
      throw new ProblemException(415, 'UNSUPPORTED_MEDIA_TYPE', `Send the APK as ${APK_MIME}`);
    }
    const declared = Number(req.header('content-length'));
    if (declared > this.config.env.APK_MAX_BYTES) throw new ProblemException(413, 'FILE_TOO_LARGE', 'APK is too large');
    try {
      const release = await this.publish.execute(actor, {
        body: req,
        originalFilename: q.filename,
        channel: q.channel,
        minSupportedVersionCode: q.minSupportedVersionCode,
        maxBytes: this.config.env.APK_MAX_BYTES,
        ip: req.ip,
        via: (req as AuthenticatedRequest).auth?.sessionId.startsWith('deploy:') ? 'deploy-token' : 'session',
      });
      return toDto(release);
    } catch (error) {
      if (error instanceof ApkTooLarge) throw new ProblemException(413, 'FILE_TOO_LARGE', 'APK is too large');
      throw error;
    }
  }

  @Get()
  @RequirePolicy((ability) => ability.can('update', 'ApkRelease'))
  @ZodResponse({ status: 200, type: AdminApkReleaseListDto, description: 'Every upload, including rejected and withdrawn ones' })
  async list(@CurrentPrincipal() actor: Principal): Promise<AdminApkReleaseListDto> {
    const items = await this.manage.listAll(actor);
    return {
      items: items.map((r) => ({
        ...r,
        createdAt: r.createdAt.toISOString(),
        publishedAt: r.publishedAt?.toISOString() ?? null,
      })),
    };
  }

  @Patch(':id')
  @RequirePolicy((ability) => ability.can('update', 'ApkRelease'))
  @ZodResponse({ status: 200, type: ApkReleaseDto, description: 'Release updated' })
  async update(@CurrentPrincipal() actor: Principal, @Param() { id }: ApkIdParamDto, @Body() body: UpdateApkReleaseDto, @Req() req: Request): Promise<ApkReleaseDto> {
    return toDto(await this.manage.update(actor, id, body, req.ip));
  }
}
