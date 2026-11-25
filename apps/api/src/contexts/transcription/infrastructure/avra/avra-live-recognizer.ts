import { z } from 'zod';
import { LiveAudioRejected, LiveSpeechUnavailable, type LiveSpeechRecognizer } from '../../application/ports/live-speech.port';

const answerSchema = z.object({ text: z.string(), language: z.string().nullable().optional() });
const errorSchema = z.object({ code: z.string().optional(), message: z.string().optional() });

/**
 * Avra live transcription (`POST /api/live/transcribe?language=…`, raw audio body, ≤ 2 MB,
 * token with `live:transcribe`). Avra answers `{ text, language }`; 503 LIVE_ENGINE_UNAVAILABLE
 * when its live engine is off. Nothing is stored on Avra.
 */
export class AvraLiveRecognizer implements LiveSpeechRecognizer {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string | undefined,
    private readonly timeoutMs = 30_000,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async recognize(clip: { audio: Uint8Array; contentType: string }, language: string): Promise<{ text: string; language: string | null }> {
    if (!this.token) throw new LiveSpeechUnavailable('AVRA_LIVE_TOKEN_FILE is not configured');
    let res: Response;
    try {
      res = await this.fetchImpl(new URL(`/api/live/transcribe?language=${encodeURIComponent(language)}`, this.baseUrl), {
        method: 'POST',
        headers: { authorization: `Bearer ${this.token}`, 'content-type': clip.contentType },
        body: clip.audio,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new LiveSpeechUnavailable(`Avra unreachable: ${(error as Error).message}`);
    }
    if (res.ok) {
      const body = answerSchema.parse(await res.json());
      return { text: body.text.trim(), language: body.language ?? null };
    }
    const problem = errorSchema.safeParse(await res.json().catch(() => ({})));
    const code = problem.success ? (problem.data.code ?? `HTTP_${res.status}`) : `HTTP_${res.status}`;
    if (res.status === 400 || res.status === 413 || res.status === 415) throw new LiveAudioRejected(code, problem.data?.message ?? 'audio rejected');
    throw new LiveSpeechUnavailable(`Avra live: ${code}`);
  }
}
