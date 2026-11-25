import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Avra `POST /api/live/transcribe` stand-in: answers a fixed text, or 503 when `down`. */
export class FakeAvraLive {
  baseUrl = '';
  down = false;
  text = '¿Qué tiene la fase del VRM?';
  readonly received: { contentType: string; bytes: number; language: string | null }[] = [];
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
        const url = new URL(req.url ?? '/', 'http://x');
        if (url.pathname !== '/api/live/transcribe') return json(404, {});
        if (req.headers['authorization'] !== `Bearer ${this.token}`) return json(401, { statusCode: 401, code: 'API_TOKEN_INVALID' });
        if (this.down) return json(503, { statusCode: 503, code: 'LIVE_ENGINE_UNAVAILABLE', message: 'off' });
        this.received.push({ contentType: String(req.headers['content-type']), bytes: Buffer.concat(parts).length, language: url.searchParams.get('language') });
        json(200, { text: this.text, language: 'es' });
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
