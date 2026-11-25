import { z } from 'zod';
import { MlWorkerUnavailable, type ChunkDraft, type EmbeddingProvider, type Reranker, type SegmentInput, type TextChunker } from '../application/ports/knowledge.ports';

const chunkSchema = z.object({
  chunks: z.array(
    z.object({
      segment_from: z.number().int(),
      segment_to: z.number().int(),
      start_ms: z.number().int(),
      end_ms: z.number().int(),
      speaker: z.string().nullable(),
      text: z.string(),
      token_count: z.number().int(),
    }),
  ),
});
const embedSchema = z.object({ model: z.string().max(64), dim: z.number().int(), vectors: z.array(z.array(z.number())) });
const rerankSchema = z.object({ results: z.array(z.object({ id: z.string(), score: z.number() })) });

/**
 * HTTP client for the Python ml-worker (CPU only): `/v1/chunk`, `/v1/embed`, `/v1/rerank`,
 * authenticated with X-Internal-Token. Every response is validated (dimension included) before
 * it reaches the database.
 */
export class MlWorkerClient implements TextChunker, EmbeddingProvider, Reranker {
  readonly dimensions = 1024;

  constructor(
    private readonly baseUrl: string,
    private readonly internalToken: string | undefined,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async chunk(segments: readonly SegmentInput[]): Promise<ChunkDraft[]> {
    const body = {
      segments: segments.map((s) => ({ idx: s.idx, start_ms: s.startMs, end_ms: s.endMs, speaker: s.speaker, text: s.text })),
      target_tokens: 400,
      max_tokens: 500,
      overlap_ratio: 0.15,
    };
    const out = chunkSchema.parse(await this.post('/v1/chunk', body, 120_000));
    return out.chunks.map((c) => ({ segmentFrom: c.segment_from, segmentTo: c.segment_to, startMs: c.start_ms, endMs: c.end_ms, speaker: c.speaker, text: c.text, tokenCount: c.token_count }));
  }

  async embed(texts: readonly string[], purpose: 'document' | 'query', options: { timeoutMs?: number } = {}): Promise<{ model: string; vectors: number[][] }> {
    if (texts.length === 0) return { model: '', vectors: [] };
    const out = embedSchema.parse(await this.post('/v1/embed', { texts, purpose }, options.timeoutMs ?? 10 * 60_000));
    if (out.dim !== this.dimensions || out.vectors.length !== texts.length || out.vectors.some((v) => v.length !== this.dimensions)) {
      throw new MlWorkerUnavailable(`ml-worker returned vectors of the wrong shape (dim ${out.dim})`);
    }
    return { model: out.model, vectors: out.vectors };
  }

  async rerank(query: string, docs: readonly { id: string; text: string }[], topK: number, options: { timeoutMs?: number } = {}): Promise<{ id: string; score: number }[]> {
    const out = rerankSchema.parse(await this.post('/v1/rerank', { query, docs, top_k: topK }, options.timeoutMs ?? 10_000));
    return out.results;
  }

  private async post(path: string, body: unknown, timeoutMs: number): Promise<unknown> {
    if (!this.internalToken) throw new MlWorkerUnavailable('INTERNAL_TOKEN_FILE is not configured');
    let res: Response;
    try {
      res = await this.fetchImpl(new URL(path, this.baseUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-internal-token': this.internalToken },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new MlWorkerUnavailable(`ml-worker unreachable: ${(error as Error).message}`);
    }
    if (!res.ok) throw new MlWorkerUnavailable(`ml-worker ${path}: HTTP ${res.status}`);
    return res.json();
  }
}
