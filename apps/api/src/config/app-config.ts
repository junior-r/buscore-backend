import type { FreeFirstSettings } from '../contexts/ai-gateway/domain/free-first-policy';
import type { ProviderId } from '../contexts/ai-gateway/domain/provider-id';
import type { Env } from './env.schema';

export const APP_CONFIG = Symbol('APP_CONFIG');

/** Secrets loaded from files. `undefined` means not configured yet (allowed in Phase 0). */
export interface Secrets {
  readonly databaseUrl?: string;
  readonly avraUploadToken?: string;
  readonly avraLiveToken?: string;
  readonly internalToken?: string;
  readonly openRouterApiKey?: string;
  readonly jwtPrivateKeyPem?: string;
  readonly downloadLinkSecret?: string;
  readonly turnstileSecret?: string;
}

export interface AppConfig {
  readonly env: Env;
  /** Resolved WORKERS_ENABLED (default: true outside tests). */
  readonly workersEnabled: boolean;
  readonly secrets: Secrets;
  readonly enabledProviders: readonly ProviderId[];
  readonly freeFirst: FreeFirstSettings;
}
