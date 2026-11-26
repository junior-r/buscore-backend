import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ZodType } from 'zod';
import { CLOCK, type Clock } from '../../../shared-kernel/application/clock.port';
import { ID_GENERATOR, type IdGenerator } from '../../../shared-kernel/application/id-generator.port';
import { finishProbe, forceOpen, initialBreaker, recordFailure, recordSuccess, startProbe, type BreakerSettings, type BreakerState } from '../../../shared-kernel/domain/circuit-breaker';
import { isCredentialClass, isOutageClass, isQuotaClass, LlmError, type LlmErrorClass } from '../domain/llm-error';
import { redactText } from '../domain/privacy-filter';
import type { ProviderId } from '../domain/provider-id';
import { decideQuota, type QuotaLimits } from '../domain/quota-policy';
import { buildCandidateChain, isInteractive } from '../domain/routing-policy';
import type { RequestOrigin, TaskClass } from '../domain/task-class';
import { AiUnavailable, type GenerationAttempt, type GenerationContext, type GenerationResult, type StructuredGenerator, type StructuredRequest, type TextEvent, type TextGenerator, type TextRequest } from './ports/generators.port';
import { AI_RUN_RECORDER, GATEWAY_STATE, PROMPT_REGISTRY, type AiRunRecorder, type GatewayState, type Prompt, type PromptRegistry } from './ports/gateway-state.port';
import { LLM_PROVIDERS, type LlmProviderAdapter, type ProviderMessage, type ProviderResponse } from './ports/llm-provider.port';
import { parseJsonText, toStrictJsonSchema } from './strict-json-schema';

export const ROUTER_SETTINGS = Symbol('ROUTER_SETTINGS');

export interface RouterSettings {
  readonly routes: Readonly<Partial<Record<TaskClass, readonly ProviderId[]>>>;
  readonly enabledProviders: readonly ProviderId[];
  readonly claudeCliAllowedOrigins: readonly RequestOrigin[];
  readonly limits: Readonly<Partial<Record<ProviderId, QuotaLimits>>>;
  readonly breaker: BreakerSettings;
  /** Block after a 429 without a reset hint. */
  readonly rateLimitBackoffMs: number;
  /** Per-call ceiling; the request deadline may be shorter. */
  readonly callTimeoutMs: Readonly<Partial<Record<ProviderId, number>>>;
}

const NO_LIMITS: QuotaLimits = { daily: 0, perMinute: 0, interactiveReserve: 0, monthlyBudgetUsd: 0 };
const DEFAULT_TIMEOUT_MS = 120_000;

type Admission = { ok: true; trial: boolean } | { ok: false; until: Date; reason: string };

/**
 * The AI gateway (PROJECT_PROPOSAL §5.11): implements both generator ports. Per request it builds
 * the candidate chain (task route, origin, category privacy), and walks it: skip providers that
 * are blocked, over quota or with an open breaker; call; validate with Zod; one repair attempt on
 * the same provider; classify errors into blocks/breaker updates; record every call in `ai_runs`.
 * When the chain is exhausted it throws `AiUnavailable` with the earliest time worth retrying.
 */
@Injectable()
export class LlmRouter implements StructuredGenerator, TextGenerator {
  private readonly log = new Logger('LlmRouter');
  private readonly adapters: ReadonlyMap<ProviderId, LlmProviderAdapter>;

  constructor(
    @Inject(LLM_PROVIDERS) adapters: readonly LlmProviderAdapter[],
    @Inject(GATEWAY_STATE) private readonly state: GatewayState,
    @Inject(AI_RUN_RECORDER) private readonly recorder: AiRunRecorder,
    @Inject(PROMPT_REGISTRY) private readonly prompts: PromptRegistry,
    @Inject(ROUTER_SETTINGS) private readonly settings: RouterSettings,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {
    this.adapters = new Map(adapters.map((a) => [a.id, a]));
  }

  async generate<T>(request: StructuredRequest<T>, ctx: GenerationContext): Promise<GenerationResult<T>> {
    const prompt = this.prompts.get(request.promptId, request.promptVersion);
    const user = redactText(render(prompt.user, request.input));
    const jsonSchema = toStrictJsonSchema(request.schema);
    // Images count in the cache/audit hash (by content), never their bytes in the audit row.
    const imageHash = (request.images ?? []).map((i) => sha256(i.dataBase64)).join(',');
    const inputHash = sha256(`${prompt.id}@${prompt.version}\n${user}${imageHash ? `\n${imageHash}` : ''}`);
    const attempts: GenerationAttempt[] = [];
    const retryCandidates: Date[] = [];
    let previous: ProviderId | null = null;

    for (const provider of this.chain(ctx, attempts)) {
      const adapter = this.adapters.get(provider)!;
      const admission = await this.admit(provider, ctx.task);
      if (!admission.ok) {
        attempts.push({ provider, outcome: 'SKIPPED', detail: admission.reason });
        retryCandidates.push(admission.until);
        continue;
      }
      let messages: ProviderMessage[] = [
        { role: 'system', content: prompt.system },
        { role: 'user', content: user },
      ];
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        const call = await this.call(
          adapter,
          { task: ctx.task, messages, jsonSchema, schemaName: request.schemaName, temperature: prompt.temperature, maxOutputTokens: prompt.maxOutputTokens, ...(request.images?.length ? { images: request.images } : {}) },
          ctx,
        );
        const base = { provider, prompt, inputHash, ctx, previous, attempt, startedAt: call.startedAt };
        if (!call.ok) {
          await this.onError(provider, call.error, admission.trial);
          await this.audit({ ...base, status: 'FAILED', errorClass: call.error.errorClass, response: null });
          attempts.push({ provider, outcome: 'FAILED', detail: `${call.error.errorClass}: ${call.error.message}` });
          const retryAt = await this.retryTime(provider, call.error);
          if (retryAt) retryCandidates.push(retryAt);
          break;
        }
        const parsed = validate(request.schema, call.response);
        if (parsed.ok) {
          await this.onSuccess(provider, admission.trial);
          const aiRunId = await this.audit({ ...base, status: 'SUCCEEDED', errorClass: null, response: call.response });
          attempts.push({ provider, outcome: 'SUCCEEDED', detail: call.response.modelId ?? provider });
          return { value: parsed.value, provider, modelId: call.response.modelId, aiRunId, attempts };
        }
        await this.audit({ ...base, status: 'INVALID_OUTPUT', errorClass: 'INVALID_OUTPUT', response: call.response });
        if (attempt === 2) {
          attempts.push({ provider, outcome: 'INVALID_OUTPUT', detail: parsed.issues });
          break;
        }
        // One repair attempt on the same provider with the validation errors (§5.3).
        messages = [
          ...messages,
          { role: 'assistant', content: call.raw.slice(0, 20_000) },
          { role: 'user', content: `Tu JSON no es válido para el esquema: ${parsed.issues}. Devuelve solo el JSON corregido, completo.` },
        ];
      }
      previous = provider;
    }
    throw new AiUnavailable(earliest(retryCandidates), attempts);
  }

  async *stream(request: TextRequest, ctx: GenerationContext): AsyncIterable<TextEvent> {
    const prompt = this.prompts.get(request.promptId, request.promptVersion);
    const user = redactText(render(prompt.user, request.input));
    const inputHash = sha256(`${prompt.id}@${prompt.version}\n${user}`);
    const attempts: GenerationAttempt[] = [];
    const retryCandidates: Date[] = [];
    let previous: ProviderId | null = null;

    for (const provider of this.chain(ctx, attempts)) {
      const adapter = this.adapters.get(provider)!;
      const admission = await this.admit(provider, ctx.task);
      if (!admission.ok) {
        attempts.push({ provider, outcome: 'SKIPPED', detail: admission.reason });
        retryCandidates.push(admission.until);
        continue;
      }
      const req = { task: ctx.task, messages: [{ role: 'system' as const, content: prompt.system }, { role: 'user' as const, content: user }], temperature: prompt.temperature, maxOutputTokens: prompt.maxOutputTokens };
      const startedAt = this.clock.now();
      const base = { provider, prompt, inputHash, ctx, previous, attempt: 1, startedAt };
      await this.state.countRequest(provider, startedAt);
      let emitted = false;
      try {
        const signal = this.signalFor(provider, ctx);
        if (adapter.stream) {
          for await (const delta of adapter.stream(req, signal)) {
            emitted = true;
            yield { type: 'delta', text: delta };
          }
          await this.onSuccess(provider, admission.trial);
          const aiRunId = await this.audit({ ...base, status: 'SUCCEEDED', errorClass: null, response: null });
          yield { type: 'done', provider, modelId: null, aiRunId };
        } else {
          const response = await adapter.complete(req, signal);
          yield { type: 'delta', text: response.text ?? '' };
          await this.onSuccess(provider, admission.trial);
          const aiRunId = await this.audit({ ...base, status: 'SUCCEEDED', errorClass: null, response });
          yield { type: 'done', provider, modelId: response.modelId, aiRunId };
        }
        return;
      } catch (raw) {
        const error = toLlmError(raw);
        await this.onError(provider, error, admission.trial);
        await this.audit({ ...base, status: 'FAILED', errorClass: error.errorClass, response: null });
        // Text already shown cannot be replaced by another provider's answer.
        if (emitted) throw error;
        attempts.push({ provider, outcome: 'FAILED', detail: `${error.errorClass}: ${error.message}` });
        const retryAt = await this.retryTime(provider, error);
        if (retryAt) retryCandidates.push(retryAt);
      }
      previous = provider;
    }
    throw new AiUnavailable(earliest(retryCandidates), attempts);
  }

  /** Providers the policy allows for this request, in route order (only those with an adapter). */
  private chain(ctx: GenerationContext, attempts: GenerationAttempt[]): ProviderId[] {
    const { chain, excluded } = buildCandidateChain({
      task: ctx.task,
      origin: ctx.origin,
      externalAiAllowed: ctx.externalAiAllowed,
      route: this.settings.routes[ctx.task],
      enabledProviders: this.settings.enabledProviders.filter((p) => this.adapters.has(p)),
      claudeCliAllowedOrigins: this.settings.claudeCliAllowedOrigins,
    });
    for (const e of excluded) attempts.push({ provider: e.provider, outcome: 'SKIPPED', detail: e.reason });
    return [...chain];
  }

  private async admit(provider: ProviderId, task: TaskClass): Promise<Admission> {
    const now = this.clock.now();
    const blocked = await this.state.blocked(provider, now);
    if (blocked) return { ok: false, until: blocked.until, reason: blocked.reason };

    const breaker = (await this.state.breaker(provider)) ?? initialBreaker(this.settings.breaker);
    let trial = false;
    if (breaker.status !== 'CLOSED') {
      const reopensAt = (breaker.openedAt ?? 0) + breaker.cooldownMs;
      if (breaker.status === 'OPEN' && now.getTime() < reopensAt) {
        return { ok: false, until: new Date(reopensAt), reason: `breaker OPEN: ${breaker.reason ?? ''}`.trim() };
      }
      // Cooldown over: this request is the half-open trial.
      await this.state.updateBreaker(provider, (s) => startProbe(s ?? breaker));
      trial = true;
    }

    const quota = decideQuota(this.settings.limits[provider] ?? NO_LIMITS, await this.state.usage(provider, now), isInteractive(task), now);
    if (!quota.ok) return { ok: false, until: quota.resetAt, reason: quota.reason };
    return { ok: true, trial };
  }

  private async call(
    adapter: LlmProviderAdapter,
    request: Parameters<LlmProviderAdapter['complete']>[0],
    ctx: GenerationContext,
  ): Promise<{ ok: true; response: ProviderResponse; raw: string; startedAt: Date } | { ok: false; error: LlmError; startedAt: Date }> {
    const startedAt = this.clock.now();
    await this.state.countRequest(adapter.id, startedAt);
    try {
      const response = await adapter.complete(request, this.signalFor(adapter.id, ctx));
      if (response.costUsd) await this.state.addCost(adapter.id, response.costUsd, this.clock.now());
      return { ok: true, response, raw: response.text ?? JSON.stringify(response.json ?? null), startedAt };
    } catch (raw) {
      return { ok: false, error: toLlmError(raw), startedAt };
    }
  }

  private signalFor(provider: ProviderId, ctx: GenerationContext): AbortSignal {
    const remaining = ctx.deadline.getTime() - this.clock.now().getTime();
    const ceiling = this.settings.callTimeoutMs[provider] ?? DEFAULT_TIMEOUT_MS;
    return AbortSignal.timeout(Math.max(1_000, Math.min(remaining, ceiling)));
  }

  private async onSuccess(provider: ProviderId, trial: boolean): Promise<void> {
    const current = await this.state.breaker(provider);
    if (!trial && (!current || current.failures === 0)) return; // no write on the happy path
    const now = this.clock.now().getTime();
    await this.state.updateBreaker(provider, (s) => {
      const base = s ?? initialBreaker(this.settings.breaker);
      return base.status === 'CLOSED' ? recordSuccess(base) : finishProbe(base, true, now, this.settings.breaker);
    });
    if (trial) this.log.log(`${provider} recovered: breaker CLOSED`);
  }

  private async onError(provider: ProviderId, error: LlmError, trial: boolean): Promise<void> {
    const now = this.clock.now();
    const cfg = this.settings.breaker;
    if (isQuotaClass(error.errorClass)) {
      const until = error.resetAt ?? new Date(now.getTime() + this.settings.rateLimitBackoffMs);
      await this.state.block(provider, { until, reason: `${error.errorClass} until ${until.toISOString()}` });
      this.log.warn(`${provider} ${error.errorClass}: blocked until ${until.toISOString()}`);
    } else if (isCredentialClass(error.errorClass)) {
      await this.state.updateBreaker(provider, (s) => forceOpen(s ?? initialBreaker(cfg), now.getTime(), error.errorClass, cfg));
      this.log.error(`${provider} ${error.errorClass}: breaker forced OPEN — owner action needed (${error.message})`);
    } else if (isOutageClass(error.errorClass)) {
      await this.state.updateBreaker(provider, (s): BreakerState => {
        const base = s ?? initialBreaker(cfg);
        return trial || base.status !== 'CLOSED' ? finishProbe(base, false, now.getTime(), cfg) : recordFailure(base, now.getTime(), error.message.slice(0, 120), cfg);
      });
    } else if (error.errorClass === 'POLICY') {
      this.log.error(`${provider} free-first/privacy guard refused an answer: ${error.message}`);
    }
  }

  /** When this provider is worth trying again after `error` (null = not for this request). */
  private async retryTime(provider: ProviderId, error: LlmError): Promise<Date | null> {
    if (isQuotaClass(error.errorClass)) return (await this.state.blocked(provider, this.clock.now()))?.until ?? null;
    if (isOutageClass(error.errorClass) || isCredentialClass(error.errorClass)) {
      const b = await this.state.breaker(provider);
      if (b && b.status !== 'CLOSED' && b.openedAt !== null) return new Date(b.openedAt + b.cooldownMs);
      return new Date(this.clock.now().getTime() + this.settings.breaker.baseCooldownMs);
    }
    return null;
  }

  private async audit(entry: {
    provider: ProviderId;
    prompt: Prompt;
    inputHash: string;
    ctx: GenerationContext;
    previous: ProviderId | null;
    attempt: number;
    startedAt: Date;
    status: 'SUCCEEDED' | 'INVALID_OUTPUT' | 'FAILED';
    errorClass: LlmErrorClass | null;
    response: ProviderResponse | null;
  }): Promise<string> {
    const id = this.ids.next();
    const now = this.clock.now();
    try {
      await this.recorder.record({
        id,
        task: entry.ctx.task,
        provider: entry.provider,
        modelId: entry.response?.modelId ?? null,
        promptId: entry.prompt.id,
        promptVersion: entry.prompt.version,
        inputHash: entry.inputHash,
        origin: entry.ctx.origin,
        originUserId: entry.ctx.originUserId ?? null,
        fallbackFrom: entry.previous,
        attempt: entry.attempt,
        repair: entry.attempt > 1,
        status: entry.status,
        errorClass: entry.errorClass,
        latencyMs: now.getTime() - entry.startedAt.getTime(),
        tokensIn: entry.response?.tokensIn ?? null,
        tokensOut: entry.response?.tokensOut ?? null,
        costUsd: entry.response?.costUsd ?? null,
        rateLimited: entry.errorClass !== null && isQuotaClass(entry.errorClass),
        at: now,
      });
    } catch (error) {
      // Auditing must never turn a good answer into a failure.
      this.log.error(`ai_runs write failed: ${(error as Error).message}`);
    }
    return id;
  }
}

function validate<T>(schema: ZodType<T>, response: ProviderResponse): { ok: true; value: T } | { ok: false; issues: string } {
  let candidate: unknown = response.json;
  if (candidate === undefined) {
    try {
      candidate = parseJsonText(response.text ?? '');
    } catch (error) {
      return { ok: false, issues: (error as Error).message };
    }
  }
  const result = schema.safeParse(candidate);
  if (result.success) return { ok: true, value: result.data };
  const issues = result.error.issues
    .slice(0, 10)
    .map((i) => `${i.path.join('.') || '(raíz)'}: ${i.message}`)
    .join('; ');
  return { ok: false, issues };
}

function toLlmError(raw: unknown): LlmError {
  if (raw instanceof LlmError) return raw;
  if (raw instanceof Error && (raw.name === 'TimeoutError' || raw.name === 'AbortError')) return new LlmError('TIMEOUT', 'provider call timed out');
  return new LlmError('UNAVAILABLE', raw instanceof Error ? raw.message : String(raw));
}

/** `{{name}}` substitution; unknown placeholders are a programming error. */
export function render(template: string, input: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, name: string) => {
    const value = input[name];
    if (value === undefined) throw new Error(`prompt placeholder {{${name}}} has no value`);
    return value;
  });
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const earliest = (dates: readonly Date[]): Date | null => (dates.length === 0 ? null : new Date(Math.min(...dates.map((d) => d.getTime()))));
