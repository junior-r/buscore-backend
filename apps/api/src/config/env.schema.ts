import { z } from 'zod';
import { PROVIDER_IDS } from '../contexts/ai-gateway/domain/provider-id';
import { REQUEST_ORIGINS, TASK_CLASSES } from '../contexts/ai-gateway/domain/task-class';

const bool = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true');

const csv = <T extends z.ZodType<unknown, string>>(item: T) =>
  z
    .string()
    .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
    .pipe(z.array(item));

const provider = z.enum(PROVIDER_IDS);

/** Route override per task: LLM_ROUTE_QA="openrouter,claude-cli". */
const routeSchema = csv(provider).optional();
const routeEntries = Object.fromEntries(TASK_CLASSES.map((t) => [`LLM_ROUTE_${t}`, routeSchema])) as Record<
  `LLM_ROUTE_${(typeof TASK_CLASSES)[number]}`,
  typeof routeSchema
>;

/**
 * Every environment variable the API reads. Secrets are never plain env vars: they come from
 * `<NAME>_FILE` paths (Docker secrets) and are loaded by `loadConfig`.
 */
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  // 3010 in local dev: 3000 belongs to Avra on the owner's host. Compose sets PORT=3000 in the container.
  PORT: z.coerce.number().int().min(1).max(65535).default(3010),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  /** Origin users open (web app). Dev: the Next.js dev server, which proxies /api. */
  PUBLIC_BASE_URL: z.url().default('http://localhost:3001'),

  DATABASE_URL_FILE: z.string().optional(),
  /** Local development and tests only; production must use DATABASE_URL_FILE. */
  DATABASE_URL: z.string().optional(),
  VALKEY_URL: z.string().default('redis://valkey:6379'),
  /** BullMQ key prefix; tests use a unique one per run. */
  QUEUE_PREFIX: z.string().regex(/^[a-z0-9_-]+$/).default('buscore'),
  /** Run queue workers, the outbox relay and repeatable jobs in this process (default: not in tests). */
  WORKERS_ENABLED: bool.optional(),

  /** Media volume as the API sees it (media-worker writes <audioJobId>/*.ogg there). */
  MEDIA_DIR: z.string().default('/data/media'),
  /** Spoken answers (Piper WAV), cached by content hash; safe to delete (regenerated on demand). */
  TTS_DIR: z.string().default('/data/tts'),
  /** Language sent to the speech engine for voice questions. */
  VOICE_LANGUAGE: z.string().regex(/^[a-z]{2,3}$/).default('es'),
  /** Same limit as tusd `-max-size`. */
  UPLOAD_MAX_BYTES: z.coerce.number().int().positive().default(4 * 1024 ** 3),

  /** APK portal (PROJECT_PROPOSAL §8.4). Files shared with the media-worker (read-only there). */
  APK_DIR: z.string().default('/data/apks'),
  /** Under Cloudflare's 100 MB free-plan request limit. */
  APK_MAX_BYTES: z.coerce.number().int().positive().default(95 * 1024 ** 2),
  APK_PACKAGE_NAME: z.string().regex(/^[a-zA-Z][\w.]*$/).default('dev.juniorz.buscore'),
  /**
   * Pinned SHA-256 of the release signing certificate(s), hex, comma-separated (rotation). Empty =
   * every upload is rejected (UNTRUSTED_SIGNER): nothing can be published without a pin.
   */
  APK_SIGNING_CERT_SHA256: csv(
    z
      .string()
      .transform((v) => v.replaceAll(':', '').toLowerCase())
      .pipe(z.string().regex(/^[0-9a-f]{64}$/)),
  ).default([]),
  /** Lifetime of signed download links. */
  APK_LINK_TTL_SEC: z.coerce.number().int().min(30).max(3600).default(300),
  /** Keep a copy of analyzed photos (metadata already stripped) here. Empty = photos are never stored. */
  PHOTO_ARCHIVE_DIR: z.string().default(''),
  /** Published APKs kept per channel; older ones are archived and their files deleted (min 1: the latest is never removed). */
  APK_RETAIN_PER_CHANNEL: z.coerce.number().int().min(1).max(50).default(3),
  /** HMAC key for download links. Required in production; random per boot elsewhere. */
  DOWNLOAD_LINK_SECRET_FILE: z.string().optional(),
  /**
   * Cloudflare Turnstile (free) on web sign-in and invite acceptance. Public site key here, secret in
   * TURNSTILE_SECRET_FILE. Both empty = no CAPTCHA (development); one without the other = refuse to start.
   */
  TURNSTILE_SITE_KEY: z.string().trim().max(200).default(''),
  TURNSTILE_SECRET_FILE: z.string().optional(),

  AVRA_BASE_URL: z.url().default('https://avra.juniorz.dev'),
  AVRA_TUS_URL: z.url().default('https://avra.juniorz.dev/files/'),
  AVRA_UPLOAD_TOKEN_FILE: z.string().optional(),
  AVRA_LIVE_TOKEN_FILE: z.string().optional(),
  /** ≤ 50 MB through Cloudflare's free plan; 16 MB is the proposal default. */
  AVRA_TUS_CHUNK_MB: z.coerce.number().int().min(1).max(50).default(16),
  AVRA_LANGUAGE: z.string().default('es'),
  AVRA_SPEAKERS: z.string().regex(/^\d{1,2}(-\d{1,2})?$/).default('1-4'),
  AVRA_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  AVRA_WEBHOOK_TOLERANCE_SEC: z.coerce.number().int().min(30).default(300),
  AVRA_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).default(60_000),

  /** Circuit breaker (PROJECT_PROPOSAL §6.6). */
  BREAKER_FAILURE_THRESHOLD: z.coerce.number().int().min(1).default(5),
  BREAKER_FAILURE_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  BREAKER_COOLDOWN_MS: z.coerce.number().int().min(100).default(30_000),
  BREAKER_MAX_COOLDOWN_MS: z.coerce.number().int().min(100).default(600_000),
  /** Health probe tick; while CLOSED the provider is probed at most every 5 min. */
  PROVIDER_PROBE_INTERVAL_MS: z.coerce.number().int().min(100).default(30_000),
  PROVIDER_CLOSED_PROBE_MS: z.coerce.number().int().min(100).default(300_000),
  RECONCILE_INTERVAL_MS: z.coerce.number().int().min(100).default(300_000),
  /** TRANSCRIBING_REMOTE without a webhook for this long: poll Avra. */
  REMOTE_POLL_AFTER_MS: z.coerce.number().int().min(100).default(600_000),
  // Avra sends no progress webhook: poll this often while it transcribes (its API allows 300/min).
  REMOTE_PROGRESS_POLL_MS: z.coerce.number().int().min(100).default(15_000),
  // A job waiting behind older uploads re-checks its turn this often (FIFO submission).
  QUEUE_RECHECK_MS: z.coerce.number().int().min(100).default(10_000),
  OUTBOX_POLL_MS: z.coerce.number().int().min(50).default(500),

  INTERNAL_TOKEN_FILE: z.string().optional(),

  /** Ed25519 private key (PKCS#8 PEM) that signs access JWTs. Required in production. */
  JWT_PRIVATE_KEY_FILE: z.string().optional(),
  ACCESS_TOKEN_TTL_SEC: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  INVITE_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
  /** Sign-in, refresh and invite acceptance attempts per minute per client IP. */
  AUTH_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).default(5),

  LLM_PROVIDER: provider.default('openrouter'),
  LLM_FALLBACK_PROVIDER: provider.default('claude-cli'),
  ...routeEntries,

  OPENROUTER_API_KEY_FILE: z.string().optional(),
  OPENROUTER_MODELS: csv(z.string().min(1)).default([]),
  /**
   * `:free` models that accept images, for photo analysis (VISION / VISION_QUICK). Checked on
   * 2026-11-25: listed at $0 with image input and data_collection=deny; no strict json_schema.
   * nemotron-3.5-super-vl:free needs data collection, so it is not in the default.
   */
  OPENROUTER_VISION_MODELS: csv(z.string().min(1)).default(['google/gemma-4-31b-it:free', 'google/gemma-4-26b-a4b-it:free']),
  OPENROUTER_FREE_ONLY: bool.default(true),
  OPENROUTER_ALLOW_PAID: bool.default(false),
  OPENROUTER_DATA_COLLECTION: z.enum(['deny', 'allow']).default('deny'),
  OPENROUTER_BASE_URL: z.url().default('https://openrouter.ai/api/v1'),
  /** Free tier without purchased credits (D-19): 50 requests/day, 20/min, reset 00:00 UTC. */
  OPENROUTER_DAILY_LIMIT: z.coerce.number().int().min(0).default(50),
  OPENROUTER_RPM: z.coerce.number().int().min(0).default(20),
  /** Daily requests that batch work (enrichment) may not use: kept for Q&A and voice. */
  OPENROUTER_INTERACTIVE_RESERVE: z.coerce.number().int().min(0).default(15),

  LLM_CLI_BRIDGE_URL: z.url().default('http://llm-cli-bridge:8090'),
  CLAUDE_CLI_AUTH_MODE: z.string().default('subscription'),
  CLAUDE_CLI_ALLOWED_ORIGINS: csv(z.enum(REQUEST_ORIGINS)).default(['OWNER', 'SYSTEM']),
  /** Selects the bridge profile `structured-<model>` (sonnet falls back to haiku inside the CLI). */
  CLAUDE_CLI_MODEL: z.enum(['sonnet', 'haiku']).default('sonnet'),
  CLAUDE_CLI_FALLBACK_MODEL: z.string().default('haiku'),
  CLAUDE_CLI_TIMEOUT_SEC: z.coerce.number().int().min(30).max(600).default(300),
  /**
   * Capacity guard on the notional cost the CLI reports (subscription programmatic credit):
   * routing stops at 90 % of it. 0 = no guard (extra usage is off, so nothing can bill anyway).
   */
  CLAUDE_CLI_MONTHLY_BUDGET_USD: z.coerce.number().min(0).default(0),
  /** Block after a 429 without a reset hint. */
  LLM_RATE_LIMIT_BACKOFF_MS: z.coerce.number().int().min(1000).default(60_000),
  /** Versioned prompts (`<id>/<version>.md`), relative to the working directory. */
  PROMPTS_DIR: z.string().default('../../prompts'),

  OPENCODE_ENABLED: bool.default(false),
  OLLAMA_URL: z
    .string()
    .default('')
    .refine((v) => v === '' || URL.canParse(v), 'OLLAMA_URL must be empty or a URL'),

  ML_WORKER_URL: z.url().default('http://ml-worker:8000'),
  /** Query embedding budget for interactive search; slower = search without the vector branch. */
  ML_QUERY_TIMEOUT_MS: z.coerce.number().int().min(100).default(3_000),
  /** Rerank the fused top results with bge-reranker-v2-m3 (needs ml-worker RERANKER_ENABLED). */
  SEARCH_RERANK: bool.default(false),
  /** Minimum cosine similarity for the semantic branch (bge-m3: unrelated text ≈ 0.25–0.4). */
  SEARCH_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.45),
  /** Run concept extraction after indexing (needs an AI provider). */
  ENRICHMENT_ENABLED: bool.default(true),
  /** Concept merging (PROJECT_PROPOSAL §7.2): ≥ merge = same concept; [review, merge) = owner review. */
  CONCEPT_MERGE_SIMILARITY: z.coerce.number().min(0.5).max(1).default(0.88),
  CONCEPT_REVIEW_SIMILARITY: z.coerce.number().min(0.5).max(1).default(0.8),
  MEDIA_WORKER_URL: z.url().default('http://media-worker:8080'),
});

export type Env = z.infer<typeof envSchema>;
