import type { ProviderId } from './provider-id';
import type { RequestOrigin, TaskClass } from './task-class';

/** Locked default routes (PROJECT_PROPOSAL §5.0, §5.11). `LLM_ROUTE_<TASK>` overrides them. */
export const DEFAULT_ROUTES: Readonly<Record<TaskClass, readonly ProviderId[]>> = {
  ENRICHMENT: ['claude-cli', 'openrouter'],
  SCHEMATIC: ['claude-cli', 'openrouter'],
  QA: ['openrouter', 'claude-cli'],
  VOICE_ANSWER: ['openrouter'],
  UTILITY: ['openrouter'],
  // Photos: heavy analysis on the owner's subscription (claude-cli, OWNER origin only), else a
  // verified :free OpenRouter vision model. Never local CPU vision (too heavy for this host).
  VISION: ['claude-cli', 'openrouter'],
  VISION_QUICK: ['openrouter'],
};

/** Interactive tasks may use the OpenRouter interactive reserve; batch tasks may not. */
export const INTERACTIVE_TASKS: readonly TaskClass[] = ['QA', 'VOICE_ANSWER', 'VISION', 'VISION_QUICK'];
export const isInteractive = (task: TaskClass): boolean => INTERACTIVE_TASKS.includes(task);

/** Providers that send text to a third party (everything except a local Ollama). */
const EXTERNAL: readonly ProviderId[] = ['openrouter', 'claude-cli', 'opencode-cli'];

export interface RoutingInput {
  readonly task: TaskClass;
  readonly origin: RequestOrigin;
  /** `categories.external_ai_allowed` resolved for the content (PROJECT_PROPOSAL §5.15). */
  readonly externalAiAllowed: boolean;
  /** Explicit `LLM_ROUTE_<TASK>`; otherwise the locked route for the task. */
  readonly route: readonly ProviderId[] | undefined;
  readonly enabledProviders: readonly ProviderId[];
  readonly claudeCliAllowedOrigins: readonly RequestOrigin[];
}

export type ExclusionReason = 'DISABLED' | 'ORIGIN_NOT_ALLOWED' | 'EXTERNAL_AI_NOT_ALLOWED' | 'LATENCY';

export interface CandidateChain {
  readonly chain: readonly ProviderId[];
  readonly excluded: readonly { readonly provider: ProviderId; readonly reason: ExclusionReason }[];
}

/**
 * Builds the ordered provider chain for one request (policy filter of §5.11):
 * - claude-cli only for OWNER and SYSTEM origins (subscription terms, D-20/D-21): a classmate's
 *   request never reaches the owner's CLI;
 * - no external provider when the category forbids external AI;
 * - CLIs are batch-only, so voice answers never wait for a CLI start-up.
 */
export function buildCandidateChain(input: RoutingInput): CandidateChain {
  const wanted = input.route && input.route.length > 0 ? input.route : DEFAULT_ROUTES[input.task];
  const chain: ProviderId[] = [];
  const excluded: { provider: ProviderId; reason: ExclusionReason }[] = [];
  for (const provider of new Set(wanted)) {
    let reason: ExclusionReason | null = null;
    if (!input.enabledProviders.includes(provider)) reason = 'DISABLED';
    else if (!input.externalAiAllowed && EXTERNAL.includes(provider)) reason = 'EXTERNAL_AI_NOT_ALLOWED';
    else if ((provider === 'claude-cli' || provider === 'opencode-cli') && !input.claudeCliAllowedOrigins.includes(input.origin)) reason = 'ORIGIN_NOT_ALLOWED';
    else if ((provider === 'claude-cli' || provider === 'opencode-cli') && input.task === 'VOICE_ANSWER') reason = 'LATENCY';
    if (reason) excluded.push({ provider, reason });
    else chain.push(provider);
  }
  return { chain, excluded };
}
