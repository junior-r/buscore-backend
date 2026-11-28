import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SpeechSynthesizer, TtsCache } from '../application/voice.use-cases';

const ID = /^[0-9a-f]{64}$/;

/** ml-worker `POST /v1/tts` (Piper on CPU, Apache-2.0 Mexican Spanish voice); any failure = no server audio. */
export class MlWorkerSpeechSynthesizer implements SpeechSynthesizer {
  readonly voice = 'es_MX-claude-high'; // part of the cache key: keep in sync with the ml-worker TTS_VOICE

  constructor(
    private readonly baseUrl: string,
    private readonly internalToken: string | undefined,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async synthesize(text: string): Promise<Uint8Array> {
    if (!this.internalToken) throw new Error('INTERNAL_TOKEN_FILE is not configured');
    const res = await this.fetchImpl(new URL('/v1/tts', this.baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-internal-token': this.internalToken },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`ml-worker tts: HTTP ${res.status}`);
    const wav = new Uint8Array(await res.arrayBuffer());
    if (wav.length < 44 || String.fromCharCode(...wav.slice(0, 4)) !== 'RIFF') throw new Error('ml-worker tts: not a WAV');
    return wav;
  }
}

/** WAV files named by content hash (`<sha256>.wav`); writes are atomic (`.part` then rename). */
export class FsTtsCache implements TtsCache {
  constructor(private readonly dir: string) {}

  path(id: string): string | null {
    return ID.test(id) ? join(this.dir, `${id}.wav`) : null;
  }

  async has(id: string): Promise<boolean> {
    const p = this.path(id);
    return p !== null && (await stat(p).then((s) => s.isFile(), () => false));
  }

  async put(id: string, wav: Uint8Array): Promise<void> {
    const p = this.path(id);
    if (!p) throw new Error('invalid tts id');
    await mkdir(this.dir, { recursive: true });
    await writeFile(`${p}.part`, wav);
    await rename(`${p}.part`, p);
  }
}
