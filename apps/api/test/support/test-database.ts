import { randomBytes } from 'node:crypto';
import { Client } from 'pg';

/**
 * Server used by integration tests. Dev-only credentials from deploy/compose.dev.yml; CI sets
 * TEST_DATABASE_ADMIN_URL to its Postgres service. The global setup builds one migrated template
 * database per run; each test file gets its own copy, and all are dropped at the end.
 */
export const TEST_DATABASE_ADMIN_URL =
  process.env['TEST_DATABASE_ADMIN_URL'] ?? 'postgresql://buscore:buscore-dev@127.0.0.1:5433/postgres';

export const TEST_VALKEY_URL = process.env['TEST_VALKEY_URL'] ?? 'redis://127.0.0.1:6380';

export const databaseUrl = (name: string): string => {
  const url = new URL(TEST_DATABASE_ADMIN_URL);
  url.pathname = `/${name}`;
  return url.toString();
};

export async function adminQuery(sql: string): Promise<void> {
  const client = new Client({ connectionString: TEST_DATABASE_ADMIN_URL });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** A fresh, migrated database for one test file (copy of the run's template). */
export async function freshDatabase(): Promise<string> {
  const template = process.env['TEST_TEMPLATE_DB'];
  if (!template) throw new Error('TEST_TEMPLATE_DB is set by test/support/int-global-setup.ts');
  const name = `${template.replace(/_tpl$/, '')}_${randomBytes(3).toString('hex')}`;
  await adminQuery(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
  return databaseUrl(name);
}
