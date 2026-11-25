import { readFileSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

/**
 * Prisma CLI config (migrate, generate). The URL comes from `DATABASE_URL_FILE` (Docker secret)
 * or, for local development only, `DATABASE_URL`. `generate` needs no URL.
 */
function databaseUrl(): string | undefined {
  const file = process.env['DATABASE_URL_FILE'];
  if (file) return readFileSync(file, 'utf8').trim();
  return process.env['DATABASE_URL'];
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: databaseUrl() ?? '' },
});
