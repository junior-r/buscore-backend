import type { RemoteUpload, StartUploadInput, TranscriptionProvider } from '../../application/ports/transcription-provider.port';
import { TranscriptionProviderError } from '../../domain/provider-error';
import type { RemoteJob, RemoteTranscript } from '../../domain/remote-job';
import { errorFromResponse, networkError, remoteFailure } from './avra-errors';
import { avraJobDetailSchema } from './avra.schemas';

export interface AvraSettings {
  /** https://avra.juniorz.dev or http://avra-api:3000 when co-located (D-1). */
  readonly baseUrl: string;
  /** tus endpoint, e.g. https://avra.juniorz.dev/files/ */
  readonly tusUrl: string;
  /** Bearer token with scope jobs:upload (`buscore-upload`). */
  readonly uploadToken?: string;
  readonly language: string;
  readonly speakers: string;
  readonly timeoutMs: number;
}

const TUS = { 'Tus-Resumable': '1.0.0' } as const;
const b64 = (value: string) => Buffer.from(value, 'utf8').toString('base64');

/**
 * Avra adapter (anti-corruption layer). Uploads with tus, persist-before-send friendly:
 * `startUpload` only creates the job (Avra's pre-create hook) and returns its id, so the caller
 * stores it before any byte is sent. Never uses `POST /api/v1/jobs` (no idempotency key).
 */
export class AvraTranscriptionProvider implements TranscriptionProvider {
  readonly name = 'avra';

  constructor(private readonly settings: AvraSettings) {}

  async startUpload(input: StartUploadInput): Promise<RemoteUpload> {
    const metadata = [
      `filename ${b64(input.filename)}`,
      `filetype ${b64(input.mimeType)}`,
      `language ${b64(this.settings.language)}`,
      `title ${b64(input.title)}`,
      `diarize ${b64('true')}`,
      `speakers ${b64(this.settings.speakers)}`,
    ].join(',');
    const res = await this.call('tus create', this.settings.tusUrl, {
      method: 'POST',
      headers: { ...TUS, ...this.auth(), 'Upload-Length': String(input.sizeBytes), 'Upload-Metadata': metadata },
    });
    if (res.status !== 201) throw await errorFromResponse(res, 'tus create');
    const location = res.headers.get('location');
    if (!location) throw new TranscriptionProviderError('PROVIDER_UNAVAILABLE', 'tus create: no Location header');
    const uploadUrl = new URL(location, this.settings.tusUrl).toString();
    const remoteJobId = new URL(uploadUrl).pathname.split('/').filter(Boolean).pop() ?? '';
    // The tus upload id IS the Avra job id.
    if (!/^[0-9a-f-]{36}$/i.test(remoteJobId)) throw new TranscriptionProviderError('PROVIDER_UNAVAILABLE', `tus create: unexpected Location ${location}`);
    return { remoteJobId, uploadUrl };
  }

  async uploadOffset(uploadUrl: string): Promise<number> {
    const res = await this.call('tus head', uploadUrl, { method: 'HEAD', headers: { ...TUS, ...this.auth() } });
    if (res.status === 404 || res.status === 410) throw new TranscriptionProviderError('UPLOAD_GONE', 'tus upload no longer exists');
    if (!res.ok) throw await errorFromResponse(res, 'tus head');
    return this.offsetOf(res, 'tus head');
  }

  async uploadChunk(uploadUrl: string, offset: number, chunk: Buffer): Promise<number> {
    const res = await this.call('tus patch', uploadUrl, {
      method: 'PATCH',
      headers: { ...TUS, ...this.auth(), 'Upload-Offset': String(offset), 'Content-Type': 'application/offset+octet-stream' },
      body: new Uint8Array(chunk),
    });
    if (res.status === 404 || res.status === 410) throw new TranscriptionProviderError('UPLOAD_GONE', 'tus upload no longer exists');
    // 409: our offset is stale (e.g. a previous PATCH landed but its response was lost): re-read it.
    if (res.status === 409) return this.uploadOffset(uploadUrl);
    if (res.status !== 204) throw await errorFromResponse(res, 'tus patch');
    return this.offsetOf(res, 'tus patch');
  }

  async getJob(remoteJobId: string): Promise<RemoteJob | null> {
    const job = await this.fetchJob(remoteJobId);
    if (!job) return null;
    return {
      id: job.id,
      status: job.status,
      progress: job.progress ?? null,
      failure: job.status === 'FAILED' ? remoteFailure(job.errorCode) : null,
    };
  }

  async getTranscript(remoteJobId: string): Promise<RemoteTranscript> {
    const job = await this.fetchJob(remoteJobId);
    if (!job || job.status !== 'DONE') throw new TranscriptionProviderError('PROVIDER_UNAVAILABLE', `transcript of ${remoteJobId} is not ready`);
    const names = job.speakerNames ?? {};
    const segments = (job.segments ?? []).map((s) => ({
      startMs: Math.round(s.start * 1000),
      endMs: Math.round(s.end * 1000),
      text: s.text.trim(),
      speaker: s.speaker ? (names[s.speaker] ?? s.speaker) : null,
    }));
    return {
      remoteJobId,
      text: job.transcriptText ?? segments.map((s) => s.text).join(' '),
      language: job.detectedLanguage ?? job.requestedLanguage ?? null,
      model: job.model ?? null,
      durationSec: job.durationSec ?? null,
      segments,
    };
  }

  async probe(): Promise<boolean> {
    try {
      const health = await fetch(new URL('/api/health', this.settings.baseUrl), { signal: AbortSignal.timeout(5000), redirect: 'manual' });
      const options = await fetch(this.settings.tusUrl, { method: 'OPTIONS', headers: TUS, signal: AbortSignal.timeout(5000), redirect: 'manual' });
      return health.status === 200 && options.status >= 200 && options.status < 300;
    } catch {
      return false;
    }
  }

  private async fetchJob(remoteJobId: string) {
    const res = await this.call('get job', new URL(`/api/v1/jobs/${encodeURIComponent(remoteJobId)}`, this.settings.baseUrl).toString(), {
      headers: this.auth(),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw await errorFromResponse(res, 'get job');
    const parsed = avraJobDetailSchema.safeParse(await res.json());
    if (!parsed.success) throw new TranscriptionProviderError('PROVIDER_UNAVAILABLE', 'get job: unexpected response shape');
    return parsed.data;
  }

  private auth(): Record<string, string> {
    if (!this.settings.uploadToken) throw new TranscriptionProviderError('PROVIDER_AUTH', 'AVRA_UPLOAD_TOKEN_FILE is not configured');
    return { Authorization: `Bearer ${this.settings.uploadToken}` };
  }

  private async call(what: string, url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(this.settings.timeoutMs) });
    } catch (error) {
      throw networkError(what, error);
    }
  }

  private offsetOf(res: Response, what: string): number {
    const offset = Number(res.headers.get('upload-offset'));
    if (!Number.isInteger(offset) || offset < 0) throw new TranscriptionProviderError('PROVIDER_UNAVAILABLE', `${what}: missing Upload-Offset`);
    return offset;
  }
}
