import { z } from 'zod';
import { MediaRejected, type MediaProcessor, type PreparedAudio } from '../application/ports/media.port';

const preparedSchema = z.object({
  durationSec: z.number().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  transcription: z.object({ path: z.string().min(1), sizeBytes: z.number().int().positive() }),
  playback: z.object({ path: z.string().min(1), sizeBytes: z.number().int().positive() }),
  peaks: z.object({ path: z.string().min(1) }),
});

/** HTTP client for the Go media-worker (`POST /v1/prepare`, X-Internal-Token). */
export class MediaWorkerClient implements MediaProcessor {
  constructor(
    private readonly baseUrl: string,
    private readonly internalToken: string | undefined,
    private readonly timeoutMs = 15 * 60_000,
  ) {}

  async prepare(input: { uploadId: string; audioJobId: string }): Promise<PreparedAudio> {
    if (!this.internalToken) throw new Error('INTERNAL_TOKEN_FILE is not configured');
    const res = await fetch(new URL('/v1/prepare', this.baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-internal-token': this.internalToken },
      body: JSON.stringify({ uploadId: input.uploadId, jobId: input.audioJobId }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (res.status === 422) throw new MediaRejected(((await res.json()) as { title?: string }).title ?? 'invalid media');
    if (!res.ok) throw new Error(`media-worker prepare: HTTP ${res.status}`);
    return preparedSchema.parse(await res.json());
  }
}
