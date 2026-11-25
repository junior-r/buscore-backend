import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { adminQuery, databaseUrl, TEST_DATABASE_ADMIN_URL } from './test-database';

/**
 * Builds `buscore_it_<run>_tpl` from the migrations with `prisma migrate deploy` (so the tests
 * prove the migrations apply cleanly), checks schema.prisma has no drift from them, and at the
 * end drops only the databases of this run. Existing databases are never touched.
 */
export default async function setup(): Promise<() => Promise<void>> {
  const run = `buscore_it_${randomBytes(4).toString('hex')}`;
  const template = `${run}_tpl`;
  await adminQuery(`CREATE DATABASE "${template}"`);
  const prisma = (args: string[]) =>
    execFileSync(resolve(__dirname, '../../node_modules/.bin/prisma'), args, {
      cwd: resolve(__dirname, '../..'),
      env: { ...process.env, DATABASE_URL: databaseUrl(template), DATABASE_URL_FILE: '' },
      stdio: 'inherit',
    });
  const teardown = async () => {
    const client = new Client({ connectionString: TEST_DATABASE_ADMIN_URL });
    await client.connect();
    const { rows } = await client.query<{ datname: string }>('SELECT datname FROM pg_database WHERE datname LIKE $1', [`${run}%`]);
    for (const { datname } of rows) await client.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
    await client.end();
  };
  try {
    prisma(['migrate', 'deploy']);
    // Fails (exit 2) when schema.prisma changed without a matching migration.
    prisma(['migrate', 'diff', '--from-config-datasource', '--to-schema', 'prisma/schema.prisma', '--exit-code']);
  } catch (error) {
    await teardown();
    throw error;
  }
  process.env['TEST_TEMPLATE_DB'] = template;
  return teardown;
}
