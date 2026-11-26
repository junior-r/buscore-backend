import { timingSafeEqual } from 'node:crypto';
import { Body, Controller, HttpCode, Logger, Post, UseGuards, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { z } from 'zod';
import { ACCESS_COOKIE, CSRF_COOKIE } from '../../../platform/auth-guards/auth-cookies';
import { Public } from '../../../platform/auth-guards/decorators';
import { InternalTokenGuard } from '../../../platform/auth-guards/internal-token.guard';
import { problemType } from '../../../platform/http/problem-details';
import { Authenticate } from '../../identity/application';
import { CancelAudioUpload, CompleteAudioUpload, StartAudioUpload, type StartUploadResult } from '../application/use-cases/audio-upload.use-cases';

/** tusd v2 HTTP hook payload (only the fields BusCore reads). */
const hookSchema = z.object({
  Type: z.string(),
  Event: z.object({
    Upload: z.object({
      ID: z.string().nullable().optional(),
      Size: z.number().nullable().optional(),
      SizeIsDeferred: z.boolean().optional(),
      MetaData: z.record(z.string(), z.string()).nullable().optional(),
    }),
    HTTPRequest: z.object({ Header: z.record(z.string(), z.array(z.string()).optional()).optional() }).optional(),
  }),
});
type HookRequest = z.infer<typeof hookSchema>;

/** Metadata the clients send (PROJECT_PROPOSAL §6.3). */
const metadataSchema = z.object({
  clientUploadId: z.uuid(),
  /** New class in this topic, or… */
  topicId: z.uuid().optional(),
  /** …append to this existing class (owner or content:write). One of the two is required. */
  sessionId: z.uuid().optional(),
  filename: z.string().trim().min(1).max(255).transform((f) => f.split(/[\\/]/).pop()!),
  filetype: z.string().trim().toLowerCase().max(100),
  title: z.string().trim().min(1).max(200).optional(),
  language: z.string().regex(/^[a-z]{2}$|^auto$/).default('es'),
  sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  recordedAt: z.iso.datetime({ offset: true }).optional(),
  source: z.enum(['MOBILE_RECORDING', 'MOBILE_IMPORT', 'WEB_UPLOAD']).default('WEB_UPLOAD'),
});

export interface TusdHookResponse {
  HTTPResponse?: { StatusCode: number; Body?: string; Header?: Record<string, string> };
  RejectUpload?: boolean;
  ChangeFileInfo?: { ID?: string };
}

const reject = (status: number, code: string, title: string, details?: Record<string, string>): TusdHookResponse => ({
  RejectUpload: true,
  HTTPResponse: {
    StatusCode: status,
    Body: JSON.stringify({ type: problemType(code), title, status, code, ...details }),
    Header: { 'Content-Type': 'application/problem+json' },
  },
});

/**
 * tusd → API hooks (`/internal/hooks/tusd`, outside `/api`). tusd turns non-2xx answers into
 * 500s for the client, so this always answers 200 and puts rejections in the hook response.
 */
@ApiExcludeController()
@Public()
@SkipThrottle()
@UseGuards(InternalTokenGuard)
@Controller({ path: 'internal/hooks', version: VERSION_NEUTRAL })
export class TusdHooksController {
  private readonly log = new Logger('TusdHooks');

  constructor(
    private readonly authenticate: Authenticate,
    private readonly start: StartAudioUpload,
    private readonly complete: CompleteAudioUpload,
    private readonly cancel: CancelAudioUpload,
  ) {}

  @Post('tusd')
  @HttpCode(200)
  async hook(@Body() body: unknown): Promise<TusdHookResponse> {
    const parsed = hookSchema.safeParse(body);
    if (!parsed.success) return reject(400, 'BAD_HOOK', 'Malformed tusd hook payload');
    const hook = parsed.data;
    const id = hook.Event.Upload.ID ?? '';
    switch (hook.Type) {
      case 'pre-create':
        return this.preCreate(hook);
      case 'post-finish':
        await this.complete.execute(id);
        return {};
      case 'post-terminate':
        await this.cancel.execute(id);
        return {};
      default:
        return {};
    }
  }

  private async preCreate(hook: HookRequest): Promise<TusdHookResponse> {
    const headers = hook.Event.HTTPRequest?.Header ?? {};
    const token = this.accessToken(headers);
    if (token === 'CSRF') return reject(403, 'CSRF_FAILED', 'Missing or invalid CSRF token');
    const auth = token ? await this.authenticate.execute(token) : null;
    if (!auth) return reject(401, 'UNAUTHENTICATED', 'Authentication required');

    const meta = metadataSchema.safeParse(hook.Event.Upload.MetaData ?? {});
    if (!meta.success) return reject(400, 'INVALID_METADATA', meta.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    if (!meta.data.topicId && !meta.data.sessionId) return reject(400, 'INVALID_METADATA', 'topicId or sessionId is required');

    const size = hook.Event.Upload.SizeIsDeferred ? null : (hook.Event.Upload.Size ?? null);
    const result: StartUploadResult = await this.start.execute(auth.principal, size, {
      ...meta.data,
      topicId: meta.data.topicId ?? null,
      sessionId: meta.data.sessionId ?? null,
      title: meta.data.title ?? meta.data.filename.replace(/\.[^.]+$/, ''),
      sha256: meta.data.sha256 ?? null,
      recordedAt: meta.data.recordedAt ? new Date(meta.data.recordedAt) : null,
    });
    if (result.kind === 'REJECTED') return reject(result.status, result.code, result.message, result.details);
    this.log.log(`upload ${result.audioJobId} created by ${auth.principal.userId}`);
    // The tus upload id becomes the AudioJob id (also the file name on the uploads volume).
    return { ChangeFileInfo: { ID: result.audioJobId } };
  }

  /** Bearer (mobile) or session cookie + CSRF header (web), from the client's original request. */
  private accessToken(headers: Record<string, string[] | undefined>): string | 'CSRF' | null {
    const header = (name: string) => Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1]?.[0];
    const bearer = /^Bearer (\S+)$/i.exec(header('authorization') ?? '')?.[1];
    if (bearer) return bearer;
    const cookies = Object.fromEntries(
      (header('cookie') ?? '').split(';').flatMap((part) => {
        const i = part.indexOf('=');
        return i > 0 ? [[part.slice(0, i).trim(), decodeURIComponent(part.slice(i + 1).trim())]] : [];
      }),
    ) as Record<string, string>;
    const access = cookies[ACCESS_COOKIE];
    if (!access) return null;
    const csrfCookie = Buffer.from(cookies[CSRF_COOKIE] ?? '');
    const csrfHeader = Buffer.from(header('x-csrf-token') ?? '');
    if (csrfCookie.length === 0 || csrfCookie.length !== csrfHeader.length || !timingSafeEqual(csrfCookie, csrfHeader)) return 'CSRF';
    return access;
  }
}
