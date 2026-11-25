import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * In-process stand-in for Avra (~/dev/avra): tus creation/HEAD/PATCH/OPTIONS on /files/,
 * GET /api/health, GET /api/v1/jobs/:id (JobDetailDto subset) and signed webhooks, with switches
 * to simulate outages and failures. Counts what a real Avra would transcribe.
 */
export interface FakeJob {
  id: string;
  title: string;
  length: number;
  received: number;
  status: 'UPLOADING' | 'QUEUED' | 'TRANSCRIBING' | 'DONE' | 'FAILED';
  errorCode: string | null;
}

export class FakeAvra {
  readonly jobs = new Map<string, FakeJob>();
  /** Every request answers 503 (Cloudflare/origin down). */
  down = false;
  /** After this many more PATCH chunks are accepted, Avra goes down (mid-upload outage). */
  private failAt: number | null = null;
  /** Audio job ids whose next finished upload fails with TRANSCRIPTION_FAILED. */
  readonly failTranscriptionOf = new Set<string>();
  /** Where webhooks go (BusCore's /api/webhooks/avra). */
  webhookUrl = '';
  webhooks: { deliveryId: string; status: number }[] = [];
  private chunks = 0;
  private server?: Server;
  baseUrl = '';

  constructor(private readonly token: string) {}

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()) ?? resolve());
  }

  goDownAfterChunks(n: number): void {
    this.failAt = this.chunks + n;
  }

  /** Back to normal: up, no armed failures. */
  reset(): void {
    this.down = false;
    this.failAt = null;
    this.failTranscriptionOf.clear();
  }

  /** Jobs whose upload finished: what Avra would actually transcribe. */
  transcriptionsFor(audioJobId: string): FakeJob[] {
    return [...this.jobs.values()].filter((j) => j.title.startsWith(`BC-${audioJobId}`) && j.status !== 'UPLOADING');
  }

  creationsFor(audioJobId: string): FakeJob[] {
    return [...this.jobs.values()].filter((j) => j.title.startsWith(`BC-${audioJobId}`));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await read(req);
    if (this.down) return send(res, 503, { code: 'UNAVAILABLE' });
    const url = new URL(req.url ?? '/', this.baseUrl);
    if (url.pathname === '/api/health') return send(res, 200, { status: 'ok' });
    if (req.method === 'OPTIONS' && url.pathname === '/files/') return send(res, 204);
    if (req.headers.authorization !== `Bearer ${this.token}`) return send(res, 401, { code: 'API_TOKEN_INVALID' });

    if (req.method === 'POST' && url.pathname === '/files/') {
      const meta = Object.fromEntries(
        String(req.headers['upload-metadata'] ?? '')
          .split(',')
          .map((pair) => pair.trim().split(' '))
          .map(([k, v]) => [k, Buffer.from(v ?? '', 'base64').toString('utf8')]),
      );
      const job: FakeJob = { id: randomUUID(), title: meta['title'] ?? '', length: Number(req.headers['upload-length']), received: 0, status: 'UPLOADING', errorCode: null };
      this.jobs.set(job.id, job);
      res.setHeader('Location', `${this.baseUrl}/files/${job.id}`);
      return send(res, 201);
    }

    const tus = /^\/files\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (tus) {
      const job = this.jobs.get(tus[1]!);
      if (!job) return send(res, 404);
      if (req.method === 'HEAD') {
        res.setHeader('Upload-Offset', String(job.received));
        res.setHeader('Upload-Length', String(job.length));
        return send(res, 200);
      }
      if (req.method === 'PATCH') {
        if (Number(req.headers['upload-offset']) !== job.received) return send(res, 409);
        if (this.failAt !== null && this.chunks >= this.failAt) {
          this.down = true;
          this.failAt = null;
          return send(res, 503);
        }
        this.chunks += 1;
        job.received += body.length;
        res.setHeader('Upload-Offset', String(job.received));
        send(res, 204);
        if (job.received >= job.length) this.transcribe(job);
        return;
      }
    }

    const detail = /^\/api\/v1\/jobs\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (req.method === 'GET' && detail) {
      const job = this.jobs.get(detail[1]!);
      if (!job) return send(res, 404, { code: 'JOB_NOT_FOUND' });
      const done = job.status === 'DONE';
      return send(res, 200, {
        id: job.id,
        status: job.status,
        progress: done ? 1 : 0,
        errorCode: job.errorCode,
        durationSec: 3,
        detectedLanguage: 'es',
        model: 'large-v3',
        transcriptText: done ? 'El MOSFET de la fase VCORE conmuta.' : null,
        segments: done
          ? [
              { start: 0, end: 1.5, text: 'El MOSFET de la fase', speaker: 'SPEAKER_00' },
              { start: 1.5, end: 3, text: ' VCORE conmuta.', speaker: 'SPEAKER_00' },
            ]
          : null,
        speakerNames: { SPEAKER_00: 'Profesor' },
      });
    }
    return send(res, 404, { code: 'NOT_FOUND' });
  }

  /** QUEUED → TRANSCRIBING → DONE/FAILED, then a signed webhook (like Avra's processor). */
  private transcribe(job: FakeJob): void {
    job.status = 'QUEUED';
    const audioJobId = /^BC-([0-9a-f-]{36})/.exec(job.title)?.[1] ?? '';
    const fail = this.failTranscriptionOf.delete(audioJobId);
    setTimeout(() => (job.status = 'TRANSCRIBING'), 50);
    setTimeout(() => {
      job.status = fail ? 'FAILED' : 'DONE';
      job.errorCode = fail ? 'TRANSCRIPTION_FAILED' : null;
      void this.sendWebhook(job, fail ? 'job.failed' : 'job.done');
    }, 150);
  }

  async sendWebhook(job: FakeJob, event: string, deliveryId: string = randomUUID(), timestamp = Math.floor(Date.now() / 1000)): Promise<number> {
    if (!this.webhookUrl) return 0;
    const body = JSON.stringify({ event, deliveryId, job: { id: job.id, status: job.status, errorCode: job.errorCode }, transcriptUrl: null });
    const key = createHash('sha256').update(this.token).digest('hex');
    const signature = `sha256=${createHmac('sha256', key).update(`${timestamp}.${body}`).digest('hex')}`;
    const res = await fetch(this.webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-avra-event': event, 'x-avra-delivery': deliveryId, 'x-avra-timestamp': String(timestamp), 'x-avra-signature': signature },
      body,
    }).catch(() => null);
    this.webhooks.push({ deliveryId, status: res?.status ?? 0 });
    return res?.status ?? 0;
  }
}

function read(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => resolve(Buffer.concat(parts)));
  });
}

function send(res: ServerResponse, status: number, body?: unknown): void {
  res.statusCode = status;
  if (body !== undefined) res.setHeader('content-type', 'application/json');
  res.end(body === undefined ? undefined : JSON.stringify(body));
}
