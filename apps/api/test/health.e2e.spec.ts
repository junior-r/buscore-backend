import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap/create-app';
import { loadConfig } from '../src/config/load-config';

describe('HTTP conventions (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createApp(loadConfig({ NODE_ENV: 'test' }).config, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/health returns liveness', async () => {
    const res = await request(app.getHttpServer()).get('/api/health').expect(200);
    expect(res.body).toMatchObject({ status: 'ok', service: 'buscore-api' });
    expect(Object.keys(res.body).sort()).toEqual(['service', 'status', 'time', 'uptimeSeconds', 'version']);
  });

  it('unknown routes return RFC 9457 problem+json', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/nope').expect(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(JSON.parse(res.text)).toMatchObject({ status: 404, code: 'NOT_FOUND', instance: '/api/v1/nope' });
  });
});
