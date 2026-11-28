import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

/**
 * Stand-in for the Go media-worker's POST /v1/prepare and /v1/concat (the real one is tested in Go
 * with ffmpeg).
 * Writes a fake transcription file of `transcriptionBytes` into the media dir.
 */
export class FakeMediaWorker {
  baseUrl = '';
  calls = 0;
  down = false;
  readonly invalid = new Set<string>();
  /** uploadId → extra milliseconds before answering /v1/prepare (a long file). */
  readonly slow = new Map<string, number>();
  /** Every POST /v1/concat body, in call order. */
  readonly concats: { sessionId: string; version: number; inputs: string[] }[] = [];
  private server?: Server;

  constructor(
    private readonly mediaDir: string,
    private readonly token: string,
    private readonly transcriptionBytes = 2_500_000,
  ) {}

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on('data', (c: Buffer) => parts.push(c));
      req.on('end', () => {
        this.calls += 1;
        const json = (status: number, body: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(body));
        };
        if (this.down) return json(503, { title: 'down' });
        if (req.headers['x-internal-token'] !== this.token) return json(401, { title: 'bad token' });
        if (req.url === '/v1/concat') {
          const body = JSON.parse(Buffer.concat(parts).toString()) as { sessionId: string; version: number; inputs: string[] };
          this.concats.push(body);
          const dir = `sessions/${body.sessionId}/v${body.version}`;
          return json(200, { playback: { path: `${dir}/playback.ogg`, sizeBytes: 2000 * body.inputs.length }, peaks: { path: `${dir}/peaks.json`, sizeBytes: 100 } });
        }
        const { uploadId, jobId } = JSON.parse(Buffer.concat(parts).toString()) as { uploadId: string; jobId: string };
        if (this.invalid.has(uploadId)) return json(422, { title: 'no audio stream', code: 'INVALID_MEDIA' });
        const delay = this.slow.get(uploadId) ?? 0;
        if (delay > 0) return void setTimeout(() => this.prepared(jobId, json), delay);
        this.prepared(jobId, json);
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  private prepared(jobId: string, json: (status: number, body: unknown) => void): void {
    mkdirSync(join(this.mediaDir, jobId), { recursive: true });
    writeFileSync(join(this.mediaDir, jobId, 'transcription.ogg'), randomBytes(this.transcriptionBytes));
    json(200, {
      durationSec: 3,
      format: 'wav',
      sizeBytes: 123_456,
      sha256: 'a'.repeat(64),
      transcription: { path: `${jobId}/transcription.ogg`, sizeBytes: this.transcriptionBytes },
      playback: { path: `${jobId}/playback.ogg`, sizeBytes: 1000 },
      peaks: { path: `${jobId}/peaks.json`, sizeBytes: 100 },
    });
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()) ?? resolve());
  }
}
