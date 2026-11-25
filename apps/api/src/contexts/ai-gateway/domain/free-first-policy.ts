import type { ProviderId } from './provider-id';
import type { RequestOrigin } from './task-class';

/**
 * Settings that decide whether BusCore can spend money on AI.
 * Pure domain input: the config layer maps environment variables to this shape.
 */
export interface FreeFirstSettings {
  readonly enabledProviders: readonly ProviderId[];
  readonly openRouterModels: readonly string[];
  readonly openRouterFreeOnly: boolean;
  readonly openRouterAllowPaid: boolean;
  readonly claudeCliAuthMode: string;
  readonly claudeCliAllowedOrigins: readonly RequestOrigin[];
  /** True when ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN is present in the process env. */
  readonly anthropicApiCredentialPresent: boolean;
}

export interface FreeFirstViolation {
  readonly code: string;
  readonly message: string;
}

export interface FreeFirstReport {
  readonly violations: readonly FreeFirstViolation[];
  readonly warnings: readonly string[];
  /** One-line summary logged at boot, e.g. "FREE_FIRST: openrouter=free-only ...". */
  readonly summary: string;
}

export const FREE_MODEL_SUFFIX = ':free';
const CLAUDE_CLI_ORIGINS: readonly RequestOrigin[] = ['OWNER', 'SYSTEM'];

export function isFreeOpenRouterModel(slug: string): boolean {
  return slug.trim().endsWith(FREE_MODEL_SUFFIX);
}

/**
 * Evaluates the locked $0 rule (D-22, D-23, D-24). Any violation must stop the process at boot.
 * The only escape hatch is OPENROUTER_ALLOW_PAID=true, an explicit owner override that is reported
 * as a warning on every boot.
 */
export function evaluateFreeFirst(settings: FreeFirstSettings): FreeFirstReport {
  const violations: FreeFirstViolation[] = [];
  const warnings: string[] = [];

  if (settings.anthropicApiCredentialPresent) {
    violations.push({
      code: 'ANTHROPIC_API_CREDENTIAL',
      message: 'ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN must not be set: the Anthropic API is never used (D-22).',
    });
  }

  if (settings.enabledProviders.includes('openrouter')) {
    const paid = settings.openRouterModels.filter((m) => !isFreeOpenRouterModel(m));
    if (settings.openRouterAllowPaid) {
      warnings.push('OPENROUTER_ALLOW_PAID=true: owner override active, paid OpenRouter models may bill.');
    } else {
      if (!settings.openRouterFreeOnly) {
        violations.push({
          code: 'OPENROUTER_FREE_ONLY_DISABLED',
          message: 'OPENROUTER_FREE_ONLY must be true unless OPENROUTER_ALLOW_PAID=true (D-23).',
        });
      }
      if (paid.length > 0) {
        violations.push({
          code: 'OPENROUTER_PAID_MODEL',
          message: `Non-:free OpenRouter models configured: ${paid.join(', ')} (D-23).`,
        });
      }
    }
  }

  if (settings.enabledProviders.includes('claude-cli')) {
    if (settings.claudeCliAuthMode !== 'subscription') {
      violations.push({
        code: 'CLAUDE_CLI_AUTH_MODE',
        message: `CLAUDE_CLI_AUTH_MODE must be "subscription", got "${settings.claudeCliAuthMode}" (D-22).`,
      });
    }
    const disallowed = settings.claudeCliAllowedOrigins.filter((o) => !CLAUDE_CLI_ORIGINS.includes(o));
    if (disallowed.length > 0) {
      violations.push({
        code: 'CLAUDE_CLI_ORIGIN',
        message: `claude-cli may only serve OWNER and SYSTEM requests, not: ${disallowed.join(', ')} (D-21).`,
      });
    }
  }

  const openrouter = settings.openRouterAllowPaid ? 'PAID-OVERRIDE' : 'free-only';
  const summary =
    `FREE_FIRST: openrouter=${openrouter} claude-cli=${settings.claudeCliAuthMode}-only ` +
    `paid-overrides=${settings.openRouterAllowPaid ? 'OPENROUTER_ALLOW_PAID' : 'none'}`;

  return { violations, warnings, summary };
}
