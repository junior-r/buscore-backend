import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './load-config';

const files: Record<string, string> = {
  '/run/secrets/openrouter': '  sk-or-placeholder\n',
  '/run/secrets/database_url': 'postgresql://placeholder@db/buscore\n',
  '/run/secrets/jwt': '-----BEGIN PRIVATE KEY-----placeholder\n',
  '/run/secrets/internal': 'internal-placeholder\n',
  '/run/secrets/links': 'links-placeholder\n',
  '/run/secrets/turnstile': '0x-secret-placeholder\n',
  '/run/secrets/empty': '\n',
};
const PROD_FILES = {
  PUBLIC_BASE_URL: 'https://buscore.example.test',
  JWT_PRIVATE_KEY_FILE: '/run/secrets/jwt',
  INTERNAL_TOKEN_FILE: '/run/secrets/internal',
  DOWNLOAD_LINK_SECRET_FILE: '/run/secrets/links',
};
const read = (p: string) => {
  const v = files[p];
  if (v === undefined) throw new Error('ENOENT');
  return v;
};

describe('loadConfig', () => {
  it('loads defaults that satisfy the locked free-first setup', () => {
    const { config, freeFirst } = loadConfig({}, read);
    expect(config.env.LLM_PROVIDER).toBe('openrouter');
    expect(config.enabledProviders).toEqual(['openrouter', 'claude-cli']);
    expect(freeFirst.summary).toContain('paid-overrides=none');
  });

  it('reads and trims secret files', () => {
    const { config } = loadConfig({ OPENROUTER_API_KEY_FILE: '/run/secrets/openrouter' }, read);
    expect(config.secrets.openRouterApiKey).toBe('sk-or-placeholder');
  });

  it('fails without leaking the path content when a secret file is missing', () => {
    expect(() => loadConfig({ AVRA_UPLOAD_TOKEN_FILE: '/nope' }, read)).toThrow(/AVRA_UPLOAD_TOKEN_FILE/);
  });

  it('Turnstile: both or neither (an empty secret file means disabled)', () => {
    expect(loadConfig({ TURNSTILE_SECRET_FILE: '/run/secrets/empty' }, read).config.secrets.turnstileSecret).toBeUndefined();
    const on = loadConfig({ TURNSTILE_SITE_KEY: '0x-site', TURNSTILE_SECRET_FILE: '/run/secrets/turnstile' }, read).config;
    expect(on.secrets.turnstileSecret).toBe('0x-secret-placeholder');
    expect(() => loadConfig({ TURNSTILE_SITE_KEY: '0x-site', TURNSTILE_SECRET_FILE: '/run/secrets/empty' }, read)).toThrow(/Turnstile/);
    expect(() => loadConfig({ TURNSTILE_SECRET_FILE: '/run/secrets/turnstile' }, read)).toThrow(/Turnstile/);
  });

  it('refuses to start with ANTHROPIC_API_KEY set', () => {
    expect(() => loadConfig({ ANTHROPIC_API_KEY: 'x' }, read)).toThrow(ConfigError);
  });

  it('refuses paid OpenRouter models', () => {
    expect(() => loadConfig({ OPENROUTER_MODELS: 'openai/gpt-5' }, read)).toThrow(/OPENROUTER_PAID_MODEL/);
  });

  it('enables ollama only when OLLAMA_URL is set and routed', () => {
    const { config } = loadConfig({ LLM_ROUTE_UTILITY: 'ollama', OLLAMA_URL: 'http://ollama:11434' }, read);
    expect(config.enabledProviders).toContain('ollama');
    const off = loadConfig({ LLM_ROUTE_UTILITY: 'ollama' }, read);
    expect(off.config.enabledProviders).not.toContain('ollama');
  });

  it('rejects invalid values', () => {
    expect(() => loadConfig({ PORT: 'abc' }, read)).toThrow(/Invalid environment/);
  });

  it('production requires the database and JWT key files', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' }, read)).toThrow(/DATABASE_URL_FILE is required/);
    expect(() => loadConfig({ NODE_ENV: 'production' }, read)).toThrow(/JWT_PRIVATE_KEY_FILE is required/);
    const ok = loadConfig(
      {
        NODE_ENV: 'production',
        DATABASE_URL_FILE: '/run/secrets/database_url',
        ...PROD_FILES,
      },
      read,
    );
    expect(ok.config.secrets.databaseUrl).toBe('postgresql://placeholder@db/buscore');
  });

  it('production refuses a plain http base URL (cookies would not be Secure)', () => {
    expect(() =>
      loadConfig(
        {
          NODE_ENV: 'production',
          DATABASE_URL_FILE: '/run/secrets/database_url',
          ...PROD_FILES,
          PUBLIC_BASE_URL: 'http://buscore.example.test',
        },
        read,
      ),
    ).toThrow(/must be https/);
  });

  it('production refuses a plain DATABASE_URL; development accepts it', () => {
    expect(() =>
      loadConfig(
        {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://x@db/buscore',
          DATABASE_URL_FILE: '/run/secrets/database_url',
          ...PROD_FILES,
        },
        read,
      ),
    ).toThrow(/development only/);
    expect(loadConfig({ DATABASE_URL: 'postgresql://x@localhost/buscore' }, read).config.secrets.databaseUrl).toBe(
      'postgresql://x@localhost/buscore',
    );
  });

  it('normalizes pinned APK certificates (colons, case) and rejects malformed ones', () => {
    const pin = 'C0:E7:8C:18:83:87:EF:34:6B:7C:94:32:9C:35:E6:2E:6B:E3:3E:0E:96:CC:52:F4:62:58:36:A3:F5:99:C6:A1';
    expect(loadConfig({ APK_SIGNING_CERT_SHA256: pin }, read).config.env.APK_SIGNING_CERT_SHA256).toEqual([
      'c0e78c188387ef346b7c94329c35e62e6be33e0e96cc52f4625836a3f599c6a1',
    ]);
    expect(() => loadConfig({ APK_SIGNING_CERT_SHA256: 'abc' }, read)).toThrow(/Invalid environment/);
  });
});
