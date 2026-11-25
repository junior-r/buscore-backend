import { z } from 'zod';
import { ApkUnreadable, type ApkInspector } from '../application/ports/distribution.ports';
import type { ApkInspection } from '../domain/apk-release';

const schema = z.object({
  packageName: z.string().min(1),
  versionCode: z.number().int().positive(),
  versionName: z.string(),
  minSdk: z.number().int(),
  signingCertSha256: z.array(z.string().regex(/^[0-9a-f]{64}$/)),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  sizeBytes: z.number().int().positive(),
});

/** Go media-worker `POST /v1/apk/inspect` (signature verified with avast/apkverifier). */
export class MediaWorkerApkInspector implements ApkInspector {
  constructor(
    private readonly baseUrl: string,
    private readonly internalToken: string | undefined,
  ) {}

  async inspect(file: string): Promise<ApkInspection> {
    if (!this.internalToken) throw new Error('INTERNAL_TOKEN_FILE is not configured');
    const res = await fetch(new URL('/v1/apk/inspect', this.baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-internal-token': this.internalToken },
      body: JSON.stringify({ file }),
      signal: AbortSignal.timeout(60_000),
    });
    if (res.status === 422) throw new ApkUnreadable(((await res.json()) as { title?: string }).title ?? 'invalid APK');
    if (!res.ok) throw new Error(`media-worker apk inspect: HTTP ${res.status}`);
    return schema.parse(await res.json());
  }
}
