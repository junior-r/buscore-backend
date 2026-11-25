import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const DIM = 1024;

/** Lower-case, accent-free words of 3+ letters (a crude stand-in for a multilingual model). */
const words = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9#]+/)
    .filter((w) => w.length >= 3);

/** Same meaning-ish words share dimensions, like a multilingual model would (tests only). */
const SYNONYMS: Record<string, string> = { phase: 'fase', inductor: 'bobina', choke: 'bobina', enables: 'habilita', enable: 'habilita', activa: 'habilita', voltage: 'voltaje' };

/**
 * Deterministic bag-of-words "embedding": each word hashes to a dimension, then L2-normalize.
 * Texts sharing words get a high cosine similarity, unrelated texts ~0. Good enough to test
 * the vector branch, RRF and RBAC without downloading bge-m3.
 */
export function fakeEmbedding(text: string): number[] {
  const v = new Array<number>(DIM).fill(0);
  for (const raw of words(text)) {
    const w = SYNONYMS[raw] ?? raw;
    const h = createHash('sha256').update(w).digest();
    v[h.readUInt16BE(0) % DIM]! += 1;
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

/** Stand-in for the Python ml-worker (`/v1/chunk`, `/v1/embed`, `/v1/rerank`). */
export class FakeMlWorker {
  baseUrl = '';
  down = false;
  embedCalls = 0;
  ttsCalls = 0;
  private server?: Server;

  constructor(private readonly token: string) {}

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on('data', (c: Buffer) => parts.push(c));
      req.on('end', () => {
        const json = (status: number, body: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(body));
        };
        if (this.down) return json(503, { code: 'DOWN' });
        if (req.headers['x-internal-token'] !== this.token) return json(401, { code: 'UNAUTHENTICATED' });
        const body = JSON.parse(Buffer.concat(parts).toString() || '{}') as Record<string, unknown>;
        if (req.url === '/v1/chunk') {
          // Two segments per chunk, overlapping by one (exercises overlap + stable ids).
          const segments = body['segments'] as { idx: number; start_ms: number; end_ms: number; speaker: string | null; text: string }[];
          const chunks = [];
          for (let i = 0; i < segments.length; i += 1) {
            const part = segments.slice(i, i + 2);
            chunks.push({
              segment_from: part[0]!.idx,
              segment_to: part.at(-1)!.idx,
              start_ms: part[0]!.start_ms,
              end_ms: part.at(-1)!.end_ms,
              speaker: part[0]!.speaker,
              text: part.map((p) => p.text).join(' '),
              token_count: part.reduce((n, p) => n + p.text.split(' ').length, 0),
              oversize: false,
            });
            if (i + 2 >= segments.length) break;
          }
          return json(200, { chunks });
        }
        if (req.url === '/v1/tts') {
          this.ttsCalls += 1;
          res.writeHead(200, { 'content-type': 'audio/wav' });
          return res.end(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(60)]));
        }
        if (req.url === '/v1/embed') {
          this.embedCalls += 1;
          const texts = body['texts'] as string[];
          return json(200, { model: 'bge-m3@fake', dim: DIM, vectors: texts.map(fakeEmbedding) });
        }
        return json(503, { code: 'RERANKER_DISABLED' });
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()) ?? resolve());
  }
}
