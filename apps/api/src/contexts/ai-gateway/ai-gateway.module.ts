import { resolve } from 'node:path';
import { Logger, Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { ValkeyClient } from '../../platform/queues/valkey.provider';
import { AI_USAGE_HISTORY, AiUsageQuery } from './application/ai-usage.query';
import { LlmRouter, ROUTER_SETTINGS, type RouterSettings } from './application/llm-router';
import { STRUCTURED_GENERATOR, TEXT_GENERATOR } from './application/ports/generators.port';
import { AI_RUN_RECORDER, GATEWAY_STATE, PROMPT_REGISTRY } from './application/ports/gateway-state.port';
import { LLM_PROVIDERS, type LlmProviderAdapter } from './application/ports/llm-provider.port';
import type { ProviderId } from './domain/provider-id';
import { TASK_CLASSES, type TaskClass } from './domain/task-class';
import { CliBridgeAdapter } from './infrastructure/cli-bridge/cli-bridge.adapter';
import { FilePromptRegistry } from './infrastructure/file-prompt-registry';
import { OpenRouterAdapter } from './infrastructure/openrouter/openrouter.adapter';
import { PrismaAiRuns } from './infrastructure/prisma-ai-runs';
import { PrismaAiUsageHistory } from './infrastructure/prisma-ai-usage-history';
import { ValkeyGatewayState } from './infrastructure/valkey-gateway-state';
import { AiUsageController } from './presentation/ai-usage.controller';

const log = new Logger('AiGateway');

/** Only enabled providers get an adapter (free-first guard already ran at boot in loadConfig). */
function adapters(config: AppConfig): LlmProviderAdapter[] {
  const { env, secrets } = config;
  const factories: Partial<Record<ProviderId, () => LlmProviderAdapter>> = {
    openrouter: () =>
      new OpenRouterAdapter({
        baseUrl: env.OPENROUTER_BASE_URL,
        apiKey: secrets.openRouterApiKey,
        models: env.OPENROUTER_MODELS,
        visionModels: env.OPENROUTER_VISION_MODELS,
        allowPaid: env.OPENROUTER_ALLOW_PAID,
        dataCollection: env.OPENROUTER_DATA_COLLECTION,
        catalogTtlMs: 24 * 3_600_000,
      }),
    'claude-cli': () =>
      new CliBridgeAdapter({
        baseUrl: env.LLM_CLI_BRIDGE_URL,
        internalToken: secrets.internalToken,
        profile: `structured-${env.CLAUDE_CLI_MODEL}`,
        timeoutSec: env.CLAUDE_CLI_TIMEOUT_SEC,
      }),
    // opencode-cli and ollama stay disabled in the locked setup (D-17, D-2): no adapter yet.
  };
  const out: LlmProviderAdapter[] = [];
  for (const id of config.enabledProviders) {
    const make = factories[id];
    if (make) out.push(make());
    else log.warn(`provider ${id} is enabled but has no adapter in this build; it is skipped`);
  }
  return out;
}

function routerSettings(config: AppConfig): RouterSettings {
  const { env } = config;
  const routes: Partial<Record<TaskClass, readonly ProviderId[]>> = {};
  for (const task of TASK_CLASSES) {
    const route = env[`LLM_ROUTE_${task}`];
    if (route && route.length > 0) routes[task] = route;
  }
  return {
    routes,
    enabledProviders: config.enabledProviders,
    claudeCliAllowedOrigins: env.CLAUDE_CLI_ALLOWED_ORIGINS,
    limits: {
      openrouter: { daily: env.OPENROUTER_DAILY_LIMIT, perMinute: env.OPENROUTER_RPM, interactiveReserve: env.OPENROUTER_INTERACTIVE_RESERVE, monthlyBudgetUsd: 0 },
      'claude-cli': { daily: 0, perMinute: 0, interactiveReserve: 0, monthlyBudgetUsd: env.CLAUDE_CLI_MONTHLY_BUDGET_USD },
    },
    breaker: {
      failureThreshold: env.BREAKER_FAILURE_THRESHOLD,
      failureWindowMs: env.BREAKER_FAILURE_WINDOW_MS,
      baseCooldownMs: env.BREAKER_COOLDOWN_MS,
      maxCooldownMs: env.BREAKER_MAX_COOLDOWN_MS,
      closedProbeEveryMs: env.PROVIDER_CLOSED_PROBE_MS,
    },
    rateLimitBackoffMs: env.LLM_RATE_LIMIT_BACKOFF_MS,
    callTimeoutMs: { 'claude-cli': (env.CLAUDE_CLI_TIMEOUT_SEC + 15) * 1000, openrouter: 120_000 },
  };
}

/**
 * AI gateway (PROJECT_PROPOSAL §5.0, §5.11). Other contexts inject only STRUCTURED_GENERATOR /
 * TEXT_GENERATOR and never learn which provider answered.
 */
@Module({
  controllers: [AiUsageController],
  providers: [
    { provide: LLM_PROVIDERS, inject: [APP_CONFIG], useFactory: adapters },
    { provide: ROUTER_SETTINGS, inject: [APP_CONFIG], useFactory: routerSettings },
    { provide: PROMPT_REGISTRY, inject: [APP_CONFIG], useFactory: (config: AppConfig) => new FilePromptRegistry(resolve(process.cwd(), config.env.PROMPTS_DIR)) },
    { provide: GATEWAY_STATE, inject: [ValkeyClient], useFactory: (valkey: ValkeyClient) => new ValkeyGatewayState(valkey.redis, valkey.prefix) },
    { provide: AI_RUN_RECORDER, useClass: PrismaAiRuns },
    { provide: AI_USAGE_HISTORY, useClass: PrismaAiUsageHistory },
    LlmRouter,
    { provide: STRUCTURED_GENERATOR, useExisting: LlmRouter },
    { provide: TEXT_GENERATOR, useExisting: LlmRouter },
    AiUsageQuery,
  ],
  exports: [STRUCTURED_GENERATOR, TEXT_GENERATOR, PROMPT_REGISTRY],
})
export class AiGatewayModule {}
