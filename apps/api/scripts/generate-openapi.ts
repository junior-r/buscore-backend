import { photoAnalysisSchema } from '../src/contexts/photos/domain/photo-analysis';
import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildOpenApiDocument, createApp } from '../src/bootstrap/create-app';
import { z } from 'zod';
import { loadConfig } from '../src/config/load-config';
import { toContractJsonSchema } from '../src/contexts/ai-gateway/application';
import { conceptExtractionSchema } from '../src/contexts/knowledge/application';
import { CLIENT_EVENT_SCHEMAS } from '../src/platform/events/client-events';

/** Writes contracts/openapi.json (repo root). Run with `pnpm contracts:generate`. */
async function main(): Promise<void> {
  const { config } = loadConfig({ NODE_ENV: 'test' });
  const app = await createApp(config, { logger: false });
  await app.init();
  const doc = buildOpenApiDocument(app);
  const target = resolve(__dirname, '../../../../contracts/openapi.json');
  writeFileSync(target, `${JSON.stringify(doc, null, 2)}\n`);
  await app.close();
  console.log(`wrote ${target}`);

  // SSE payloads: contracts/events/<type>.schema.json (JSON Schema 2020-12).
  const eventsDir = resolve(__dirname, '../../../../contracts/events');
  mkdirSync(eventsDir, { recursive: true });
  for (const [type, schema] of Object.entries(CLIENT_EVENT_SCHEMAS)) {
    const json = z.toJSONSchema(schema, { target: 'draft-2020-12' }) as Record<string, unknown>;
    const file = resolve(eventsDir, `${type}.schema.json`);
    writeFileSync(file, `${JSON.stringify({ ...json, title: type }, null, 2)}\n`);
    console.log(`wrote ${file}`);
  }

  // LLM output schemas: contracts/ai/<id>.schema.json (validated again with Zod on every answer).
  const aiDir = resolve(__dirname, '../../../../contracts/ai');
  mkdirSync(aiDir, { recursive: true });
  const aiFile = resolve(aiDir, 'concept-extraction.v1.schema.json');
  writeFileSync(aiFile, `${JSON.stringify(toContractJsonSchema(conceptExtractionSchema), null, 2)}\n`);
  console.log(`wrote ${aiFile}`);
  const photoFile = resolve(aiDir, 'photo-analysis.v1.schema.json');
  writeFileSync(photoFile, `${JSON.stringify(toContractJsonSchema(photoAnalysisSchema), null, 2)}\n`);
  console.log(`wrote ${photoFile}`);
}

void main();
