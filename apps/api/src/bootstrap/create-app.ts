import { RequestMethod, VersioningType, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { cleanupOpenApiDoc } from 'nestjs-zod';
import { z } from 'zod';
import { AppModule } from '../app.module';
import type { AppConfig } from '../config/app-config';
import { problemDetailsSchema } from '../platform/http/problem-details';

/** Builds the Nest app with the global conventions: `/api` prefix, URI versioning (`/api/v1`). */
export async function createApp(config: AppConfig, options: { logger?: false } = {}): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), {
    ...options,
    bufferLogs: options.logger !== false,
    // Raw body for webhook signatures (HMAC over the exact bytes).
    rawBody: true,
  });
  // Behind cloudflared on a private Docker network: trust only private hops for the client IP
  // (rate limits and audit log), never arbitrary X-Forwarded-For from the internet.
  app.set('trust proxy', 'loopback, uniquelocal');
  app.use(cookieParser());
  // /internal/* (tusd hooks) stays outside /api: the tunnel only routes /api, /files and the web app.
  app.setGlobalPrefix('api', { exclude: [{ path: 'internal/{*path}', method: RequestMethod.ALL }] });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.enableShutdownHooks();
  return app;
}

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const doc = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('BusCore API')
      .setDescription('Contract for buscore-web and buscore-mobile. Generated from Zod schemas; do not edit.')
      .setVersion('v1')
      .setOpenAPIVersion('3.1.0')
      .addBearerAuth()
      .addCookieAuth('buscore_at')
      .build(),
  );
  const cleaned = cleanupOpenApiDoc(doc, { version: '3.1' });
  // Shared error shape (RFC 9457), referenced by every non-2xx response.
  cleaned.components = {
    ...cleaned.components,
    schemas: { ...cleaned.components?.schemas, ProblemDetails: problemDetailsJsonSchema() as never },
  };
  return cleaned;
}

/** Plain JSON Schema for ProblemDetails. The `.meta({ id })` makes Zod emit `$defs` + `$ref`; unwrap it. */
function problemDetailsJsonSchema(): Record<string, unknown> {
  const json = z.toJSONSchema(problemDetailsSchema, { target: 'draft-2020-12' }) as {
    $defs?: Record<string, Record<string, unknown>>;
  } & Record<string, unknown>;
  const { $schema: _s, $ref: _r, $defs, id: _i, ...rest } = json;
  return $defs?.ProblemDetails ?? rest;
}
