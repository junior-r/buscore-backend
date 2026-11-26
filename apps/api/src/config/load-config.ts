import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { evaluateFreeFirst, type FreeFirstReport } from '../contexts/ai-gateway/domain/free-first-policy';
import type { ProviderId } from '../contexts/ai-gateway/domain/provider-id';
import type { AppConfig, Secrets } from './app-config';
import { envSchema, type Env } from './env.schema';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

type ReadFile = (path: string) => string;
const readUtf8: ReadFile = (path) => readFileSync(path, 'utf8');

function readSecret(path: string | undefined, name: string, read: ReadFile): string | undefined {
  if (!path) return undefined;
  let value: string;
  try {
    value = read(path).trim();
  } catch {
    throw new ConfigError(`${name}: cannot read secret file`);
  }
  return value === '' ? undefined : value;
}

function enabledProviders(env: Env): ProviderId[] {
  const routed = new Set<ProviderId>([env.LLM_PROVIDER, env.LLM_FALLBACK_PROVIDER]);
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith('LLM_ROUTE_') && Array.isArray(value)) {
      for (const p of value as ProviderId[]) routed.add(p);
    }
  }
  if (!env.OPENCODE_ENABLED) routed.delete('opencode-cli');
  if (env.OLLAMA_URL === '') routed.delete('ollama');
  return [...routed];
}

/**
 * Production never starts without its secrets or over plain http, and never takes the database URL
 * from a plain env var.
 */
function assertProductionSecrets(env: Env, secrets: Secrets): void {
  if (env.NODE_ENV !== 'production') return;
  const problems: string[] = [];
  if (env.DATABASE_URL) problems.push('DATABASE_URL is for development only; use DATABASE_URL_FILE');
  if (!secrets.databaseUrl) problems.push('DATABASE_URL_FILE is required');
  if (!secrets.jwtPrivateKeyPem) problems.push('JWT_PRIVATE_KEY_FILE is required');
  if (!secrets.internalToken) problems.push('INTERNAL_TOKEN_FILE is required (tusd hooks, workers)');
  if (!secrets.downloadLinkSecret) problems.push('DOWNLOAD_LINK_SECRET_FILE is required (APK download links)');
  // Session cookies are `Secure` only for an https base URL; production is always behind the tunnel.
  if (!env.PUBLIC_BASE_URL.startsWith('https://')) problems.push('PUBLIC_BASE_URL must be https:// in production');
  if (problems.length > 0) throw new ConfigError(`Invalid production configuration:\n- ${problems.join('\n- ')}`);
}

export interface LoadedConfig {
  readonly config: AppConfig;
  readonly freeFirst: FreeFirstReport;
}

/**
 * Parses the environment, loads secret files and enforces the free-first rule.
 * Throws ConfigError on invalid input or any free-first violation, so the process never starts
 * in a state that could bill money.
 */
export function loadConfig(raw: NodeJS.ProcessEnv = process.env, read: ReadFile = readUtf8): LoadedConfig {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ConfigError(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
  }
  const env = parsed.data;

  const secrets: Secrets = {
    databaseUrl: readSecret(env.DATABASE_URL_FILE, 'DATABASE_URL_FILE', read) ?? env.DATABASE_URL,
    avraUploadToken: readSecret(env.AVRA_UPLOAD_TOKEN_FILE, 'AVRA_UPLOAD_TOKEN_FILE', read),
    avraLiveToken: readSecret(env.AVRA_LIVE_TOKEN_FILE, 'AVRA_LIVE_TOKEN_FILE', read),
    internalToken: readSecret(env.INTERNAL_TOKEN_FILE, 'INTERNAL_TOKEN_FILE', read),
    openRouterApiKey: readSecret(env.OPENROUTER_API_KEY_FILE, 'OPENROUTER_API_KEY_FILE', read),
    jwtPrivateKeyPem: readSecret(env.JWT_PRIVATE_KEY_FILE, 'JWT_PRIVATE_KEY_FILE', read),
    downloadLinkSecret: readSecret(env.DOWNLOAD_LINK_SECRET_FILE, 'DOWNLOAD_LINK_SECRET_FILE', read),
    turnstileSecret: readSecret(env.TURNSTILE_SECRET_FILE, 'TURNSTILE_SECRET_FILE', read),
  };
  if (!env.TURNSTILE_SITE_KEY !== !secrets.turnstileSecret) {
    throw new ConfigError('Turnstile: set both TURNSTILE_SITE_KEY and the secret in TURNSTILE_SECRET_FILE, or neither');
  }
  assertProductionSecrets(env, secrets);

  const providers = enabledProviders(env);
  const freeFirstSettings = {
    enabledProviders: providers,
    openRouterModels: [...env.OPENROUTER_MODELS, ...env.OPENROUTER_VISION_MODELS],
    openRouterFreeOnly: env.OPENROUTER_FREE_ONLY,
    openRouterAllowPaid: env.OPENROUTER_ALLOW_PAID,
    claudeCliAuthMode: env.CLAUDE_CLI_AUTH_MODE,
    claudeCliAllowedOrigins: env.CLAUDE_CLI_ALLOWED_ORIGINS,
    anthropicApiCredentialPresent: Boolean(raw.ANTHROPIC_API_KEY || raw.ANTHROPIC_AUTH_TOKEN),
  };
  const report = evaluateFreeFirst(freeFirstSettings);
  if (report.violations.length > 0) {
    const lines = report.violations.map((v) => `- [${v.code}] ${v.message}`).join('\n');
    throw new ConfigError(`Free-first violation, refusing to start:\n${lines}`);
  }

  return {
    config: {
      env,
      workersEnabled: env.WORKERS_ENABLED ?? env.NODE_ENV !== 'test',
      secrets,
      enabledProviders: providers,
      freeFirst: freeFirstSettings,
    },
    freeFirst: report,
  };
}
