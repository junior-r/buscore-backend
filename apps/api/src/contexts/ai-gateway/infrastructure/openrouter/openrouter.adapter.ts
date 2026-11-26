import { Logger } from '@nestjs/common';
import { z } from 'zod';
import type { LlmProviderAdapter, ProviderRequest, ProviderResponse } from '../../application/ports/llm-provider.port';
import { isFreeOpenRouterModel } from '../../domain/free-first-policy';
import { LlmError } from '../../domain/llm-error';
import { nextUtcMidnight } from '../../domain/quota-policy';

export interface OpenRouterSettings {
  readonly baseUrl: string;
  readonly apiKey: string | undefined;
  /** Ordered model slugs; only `:free` unless allowPaid. */
  readonly models: readonly string[];
  /** Ordered `:free` vision model slugs for requests with images (OPENROUTER_VISION_MODELS). */
  readonly visionModels: readonly string[];
  readonly allowPaid: boolean;
  readonly dataCollection: 'deny' | 'allow';
  /** Catalog refresh period (drop slugs OpenRouter no longer lists). */
  readonly catalogTtlMs: number;
}

const completionSchema = z.object({
  model: z.string(),
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }), finish_reason: z.string().nullable().optional() })).min(1),
  usage: z.object({ prompt_tokens: z.number().optional(), completion_tokens: z.number().optional(), cost: z.number().optional() }).optional(),
});
const errorSchema = z.object({ error: z.object({ code: z.union([z.number(), z.string()]).optional(), message: z.string().optional(), metadata: z.record(z.string(), z.unknown()).optional() }) });
const catalogSchema = z.object({ data: z.array(z.object({ id: z.string() })) });

/** OpenAI-style content parts: the images go with the last user message, as data URIs. */
function withImages(request: ProviderRequest): unknown[] {
  const lastUser = request.messages.map((m) => m.role).lastIndexOf('user');
  return request.messages.map((m, i) =>
    i === lastUser
      ? {
          role: m.role,
          content: [
            { type: 'text', text: m.content },
            ...(request.images ?? []).map((img) => ({ type: 'image_url', image_url: { url: `data:${img.mediaType};base64,${img.dataBase64}` } })),
          ],
        }
      : m,
  );
}

/** OpenRouter accepts at most 3 models in the `models` fallback list. */
const MAX_MODELS = 3;
/** A model rejected by data policy / missing endpoints is skipped this long. */
const UNUSABLE_FOR_MS = 24 * 3_600_000;

/**
 * OpenRouter adapter (PROJECT_PROPOSAL §5.12, spike findings in docs/phase0-spike.md):
 * - only `:free` slugs are sent (unless the owner override is on), and the answering model must
 *   also be `:free`, otherwise the answer is discarded as a POLICY error (paid fallback trap);
 * - strict `json_schema` + `provider.require_parameters` so routing only picks endpoints that
 *   honour the schema; `data_collection: "deny"` by default;
 * - 429 → RATE_LIMITED (or QUOTA_EXHAUSTED for the daily free limit, until 00:00 UTC);
 *   402 → PAYMENT_REQUIRED; 401/403 → AUTH_FAILED; 404 "no endpoints" → that model is unusable
 *   for 24 h (privacy filter), the next one leads;
 * - the model list is intersected with the public catalog once a day (vanished slugs dropped).
 */
export class OpenRouterAdapter implements LlmProviderAdapter {
  readonly id = 'openrouter' as const;
  readonly capabilities = { streaming: true, maxInputTokens: 120_000 };
  private readonly log = new Logger('OpenRouterAdapter');
  private catalog: { ids: Set<string>; fetchedAt: number } | null = null;
  private readonly unusable = new Map<string, number>();

  constructor(
    private readonly settings: OpenRouterSettings,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async complete(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse> {
    const models = await this.activeModels(signal, Boolean(request.images?.length));
    const res = await this.post(this.body(request, models, false), signal);
    const parsed = completionSchema.safeParse(await res.json());
    if (!parsed.success) throw new LlmError('UNAVAILABLE', 'unexpected OpenRouter response shape');
    const answer = parsed.data;
    this.assertFree(answer.model);
    const content = answer.choices[0]?.message.content ?? '';
    if (answer.choices[0]?.finish_reason === 'length') throw new LlmError('INVALID_OUTPUT', 'answer cut off at max_tokens');
    return {
      text: content,
      modelId: answer.model,
      tokensIn: answer.usage?.prompt_tokens ?? null,
      tokensOut: answer.usage?.completion_tokens ?? null,
      costUsd: answer.usage?.cost ?? 0,
    };
  }

  async *stream(request: ProviderRequest, signal: AbortSignal): AsyncIterable<string> {
    const models = await this.activeModels(signal, Boolean(request.images?.length));
    const res = await this.post(this.body(request, models, true), signal);
    if (!res.body) throw new LlmError('UNAVAILABLE', 'empty stream');
    const decoder = new TextDecoder();
    let buffer = '';
    let checkedModel = false;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line.startsWith('data:')) continue; // SSE comments (": OPENROUTER PROCESSING")
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        const event = JSON.parse(data) as { model?: string; error?: { message?: string }; choices?: { delta?: { content?: string } }[] };
        if (event.error) throw new LlmError('UNAVAILABLE', event.error.message ?? 'stream error');
        if (!checkedModel && event.model) {
          this.assertFree(event.model);
          checkedModel = true;
        }
        const delta = event.choices?.[0]?.delta?.content;
        if (delta) yield delta;
      }
    }
  }

  private body(request: ProviderRequest, models: string[], stream: boolean): Record<string, unknown> {
    const vision = Boolean(request.images?.length);
    // Free vision endpoints do not honour strict json_schema (verified 2026-11-25): the router
    // parses and validates the JSON text instead (one repair attempt), as for any provider.
    const schema = vision ? undefined : request.jsonSchema;
    return {
      model: models[0],
      models,
      messages: vision ? withImages(request) : request.messages,
      temperature: request.temperature,
      // Headroom: reasoning models spend completion tokens before the JSON (spike finding 7).
      max_tokens: request.maxOutputTokens,
      stream,
      ...(schema ? { response_format: { type: 'json_schema', json_schema: { name: request.schemaName ?? 'output', strict: true, schema } } } : {}),
      provider: { require_parameters: Boolean(schema), data_collection: this.settings.dataCollection },
      usage: { include: true },
    };
  }

  private async post(body: Record<string, unknown>, signal: AbortSignal): Promise<Response> {
    if (!this.settings.apiKey) throw new LlmError('AUTH_FAILED', 'OPENROUTER_API_KEY_FILE is not configured');
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.settings.baseUrl}/chat/completions`, {
        method: 'POST',
        // No attribution headers: they would publish the app's name and URL (§5.12).
        headers: { authorization: `Bearer ${this.settings.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      const name = (error as Error).name;
      throw new LlmError(name === 'TimeoutError' || name === 'AbortError' ? 'TIMEOUT' : 'UNAVAILABLE', `OpenRouter unreachable: ${(error as Error).message}`);
    }
    if (res.ok) return res;
    throw await this.classify(res, body['models'] as string[]);
  }

  private async classify(res: Response, models: string[]): Promise<LlmError> {
    const raw: unknown = await res.json().catch(() => ({}));
    const err = errorSchema.safeParse(raw);
    const message = err.success ? (err.data.error.message ?? '') : '';
    const detail = `HTTP ${res.status}${message ? `: ${message.slice(0, 200)}` : ''}`;
    switch (res.status) {
      case 401:
      case 403:
        return new LlmError('AUTH_FAILED', detail);
      case 402:
        return new LlmError('PAYMENT_REQUIRED', detail);
      case 404:
        // "No endpoints found matching your data policy": the lead model cannot be used with
        // data_collection=deny; skip it for a day so the next model leads (spike finding 6).
        if (models[0]) this.unusable.set(models[0], this.now() + UNUSABLE_FOR_MS);
        this.log.warn(`OpenRouter model ${models[0]} unusable for 24 h (${detail})`);
        return new LlmError('UNAVAILABLE', detail);
      case 408:
        return new LlmError('TIMEOUT', detail);
      case 413:
        return new LlmError('CONTEXT_TOO_LONG', detail);
      case 429: {
        const resetHeader = Number(res.headers.get('x-ratelimit-reset'));
        const remaining = res.headers.get('x-ratelimit-remaining');
        const retryAfter = Number(res.headers.get('retry-after'));
        const daily = /per[- ]day|free-models-per-day|daily/i.test(message) || (remaining === '0' && /day/i.test(res.headers.get('x-ratelimit-limit') ?? ''));
        if (daily) return new LlmError('QUOTA_EXHAUSTED', detail, Number.isFinite(resetHeader) && resetHeader > 0 ? new Date(resetHeader) : nextUtcMidnight(new Date(this.now())));
        const resetAt = Number.isFinite(resetHeader) && resetHeader > this.now() ? new Date(resetHeader) : Number.isFinite(retryAfter) && retryAfter > 0 ? new Date(this.now() + retryAfter * 1000) : null;
        // Upstream shared-pool 429s are normal on free models: rate-limited, not an error.
        return new LlmError('RATE_LIMITED', detail, resetAt);
      }
      default:
        if (res.status === 400 && /context|too long|maximum.*tokens/i.test(message)) return new LlmError('CONTEXT_TOO_LONG', detail);
        return new LlmError(res.status >= 500 ? 'UNAVAILABLE' : 'INVALID_OUTPUT', detail);
    }
  }

  private assertFree(model: string): void {
    if (!this.settings.allowPaid && !isFreeOpenRouterModel(model)) {
      throw new LlmError('POLICY', `answer came from a non-free model (${model}); discarded`);
    }
  }

  /** Configured slugs, free-only, present in the catalog, not marked unusable; at most 3. */
  private async activeModels(signal: AbortSignal, vision = false): Promise<string[]> {
    const list = vision ? this.settings.visionModels : this.settings.models;
    if (vision && list.length === 0) throw new LlmError('UNAVAILABLE', 'no OpenRouter vision model configured (OPENROUTER_VISION_MODELS)');
    const configured = list.filter((m) => this.settings.allowPaid || isFreeOpenRouterModel(m));
    const catalog = await this.catalogIds(signal);
    const now = this.now();
    const usable = configured.filter((m) => (catalog ? catalog.has(m) : true) && (this.unusable.get(m) ?? 0) <= now);
    if (usable.length === 0) throw new LlmError('UNAVAILABLE', 'no usable OpenRouter :free model configured');
    return usable.slice(0, MAX_MODELS);
  }

  private async catalogIds(signal: AbortSignal): Promise<Set<string> | null> {
    if (this.catalog && this.now() - this.catalog.fetchedAt < this.settings.catalogTtlMs) return this.catalog.ids;
    try {
      const res = await this.fetchImpl(`${this.settings.baseUrl}/models`, { signal });
      const parsed = catalogSchema.safeParse(await res.json());
      if (!res.ok || !parsed.success) return this.catalog?.ids ?? null;
      this.catalog = { ids: new Set(parsed.data.data.map((m) => m.id)), fetchedAt: this.now() };
      const missing = [...this.settings.models, ...this.settings.visionModels].filter((m) => !this.catalog!.ids.has(m));
      if (missing.length > 0) this.log.warn(`OpenRouter models no longer listed (dropped): ${missing.join(', ')}`);
      return this.catalog.ids;
    } catch {
      return this.catalog?.ids ?? null; // catalog unreachable: keep the configured list
    }
  }
}
