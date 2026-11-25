import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { BreakerState } from '../../../shared-kernel/domain/circuit-breaker';
import { LlmError } from '../domain/llm-error';
import type { ProviderId } from '../domain/provider-id';
import type { QuotaUsage } from '../domain/quota-policy';
import { LlmRouter, render, type RouterSettings } from './llm-router';
import { AiUnavailable, type GenerationContext } from './ports/generators.port';
import type { AiRunRecord, GatewayState, ProviderBlock, Prompt } from './ports/gateway-state.port';
import type { LlmProviderAdapter, ProviderRequest, ProviderResponse } from './ports/llm-provider.port';

const NOW = new Date('2026-11-23T15:00:00.000Z');

class MemoryState implements GatewayState {
  readonly counts = new Map<string, number>();
  readonly blocks = new Map<ProviderId, ProviderBlock>();
  readonly breakers = new Map<ProviderId, BreakerState>();
  async usage(p: ProviderId): Promise<QuotaUsage> {
    return { today: this.counts.get(p) ?? 0, thisMinute: 0, monthCostUsd: 0 };
  }
  async countRequest(p: ProviderId) {
    this.counts.set(p, (this.counts.get(p) ?? 0) + 1);
  }
  async addCost() {}
  async block(p: ProviderId, b: ProviderBlock) {
    this.blocks.set(p, b);
  }
  async blocked(p: ProviderId, now: Date) {
    const b = this.blocks.get(p);
    return b && b.until > now ? b : null;
  }
  async breaker(p: ProviderId) {
    return this.breakers.get(p) ?? null;
  }
  async updateBreaker(p: ProviderId, change: (c: BreakerState | null) => BreakerState) {
    const next = change(this.breakers.get(p) ?? null);
    this.breakers.set(p, next);
    return next;
  }
}

type Script = (req: ProviderRequest) => ProviderResponse | Error;

class ScriptedAdapter implements LlmProviderAdapter {
  readonly capabilities = { streaming: false, maxInputTokens: 100_000 };
  readonly requests: ProviderRequest[] = [];
  constructor(
    readonly id: ProviderId,
    private readonly script: Script[],
  ) {}
  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    this.requests.push(req);
    const step = this.script[Math.min(this.requests.length - 1, this.script.length - 1)]!;
    const out = step(req);
    if (out instanceof Error) throw out;
    return out;
  }
}

const json = (value: unknown, modelId = 'm'): Script => () => ({ text: JSON.stringify(value), modelId, tokensIn: 10, tokensOut: 5, costUsd: 0 });
const fail = (error: LlmError): Script => () => error;

const PROMPT: Prompt = { id: 'concept-extraction', version: 'v1', temperature: 0.2, maxOutputTokens: 4000, system: 'sys', user: 'Texto: {{text}}', sha256: 'x' };
const schema = z.object({ concepts: z.array(z.object({ name: z.string() })) });
const ok = { concepts: [{ name: 'VRM' }] };

const settings = (over: Partial<RouterSettings> = {}): RouterSettings => ({
  routes: {},
  enabledProviders: ['openrouter', 'claude-cli'],
  claudeCliAllowedOrigins: ['OWNER', 'SYSTEM'],
  limits: { openrouter: { daily: 50, perMinute: 20, interactiveReserve: 15, monthlyBudgetUsd: 0 } },
  breaker: { failureThreshold: 2, failureWindowMs: 60_000, baseCooldownMs: 30_000, maxCooldownMs: 600_000, closedProbeEveryMs: 300_000 },
  rateLimitBackoffMs: 60_000,
  callTimeoutMs: {},
  ...over,
});

function setup(adapters: LlmProviderAdapter[], over: Partial<RouterSettings> = {}) {
  const state = new MemoryState();
  const runs: AiRunRecord[] = [];
  let id = 0;
  const router = new LlmRouter(
    adapters,
    state,
    { record: async (r) => void runs.push(r) },
    { get: () => PROMPT },
    settings(over),
    { now: () => NOW },
    { next: () => `00000000-0000-7000-8000-${String(++id).padStart(12, '0')}` },
  );
  return { router, state, runs };
}

const batch: GenerationContext = { task: 'ENRICHMENT', origin: 'SYSTEM', externalAiAllowed: true, deadline: new Date(NOW.getTime() + 600_000) };
const request = { promptId: 'concept-extraction', promptVersion: 'v1', input: { text: 'la fase del VRM' }, schema, schemaName: 'concepts' };

describe('LlmRouter', () => {
  it('uses the locked ENRICHMENT route: claude-cli first', async () => {
    const cli = new ScriptedAdapter('claude-cli', [json(ok, 'claude-sonnet-5-5')]);
    const or = new ScriptedAdapter('openrouter', [json(ok)]);
    const { router, runs } = setup([or, cli]);
    const r = await router.generate(request, batch);
    expect(r.provider).toBe('claude-cli');
    expect(or.requests).toHaveLength(0);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ provider: 'claude-cli', status: 'SUCCEEDED', modelId: 'claude-sonnet-5-5', promptId: 'concept-extraction', origin: 'SYSTEM' });
    expect(runs[0]!.inputHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('never routes a classmate (MEMBER) to claude-cli', async () => {
    const cli = new ScriptedAdapter('claude-cli', [json(ok)]);
    const or = new ScriptedAdapter('openrouter', [json(ok)]);
    const { router } = setup([or, cli]);
    const r = await router.generate(request, { ...batch, task: 'QA', origin: 'MEMBER' });
    expect(r.provider).toBe('openrouter');
    expect(cli.requests).toHaveLength(0);
    expect(r.attempts).toContainEqual({ provider: 'claude-cli', outcome: 'SKIPPED', detail: 'ORIGIN_NOT_ALLOWED' });
  });

  it('falls back to OpenRouter when the CLI quota is exhausted, and blocks the CLI until reset', async () => {
    const reset = new Date(NOW.getTime() + 3_600_000);
    const cli = new ScriptedAdapter('claude-cli', [fail(new LlmError('QUOTA_EXHAUSTED', 'usage limit', reset))]);
    const or = new ScriptedAdapter('openrouter', [json(ok, 'x/y:free')]);
    const { router, state, runs } = setup([or, cli]);
    const r = await router.generate(request, batch);
    expect(r.provider).toBe('openrouter');
    expect(await state.blocked('claude-cli', NOW)).toMatchObject({ until: reset });
    expect(runs.map((x) => [x.provider, x.status, x.fallbackFrom])).toEqual([
      ['claude-cli', 'FAILED', null],
      ['openrouter', 'SUCCEEDED', 'claude-cli'],
    ]);
    // Next request skips the blocked CLI without calling it.
    await router.generate(request, batch);
    expect(cli.requests).toHaveLength(1);
  });

  it('defers batch work to the earliest reset when every provider is exhausted', async () => {
    const cliReset = new Date(NOW.getTime() + 12 * 3_600_000); // 03:00 UTC tomorrow
    const cli = new ScriptedAdapter('claude-cli', [fail(new LlmError('QUOTA_EXHAUSTED', 'limit', cliReset))]);
    const or = new ScriptedAdapter('openrouter', [json(ok)]);
    const { router, state } = setup([or, cli]);
    state.counts.set('openrouter', 35); // 50 - 15 reserve = 35: batch may not spend more today
    const error = await router.generate(request, batch).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiUnavailable);
    // OpenRouter's daily window resets at 00:00 UTC, before the CLI's reset: earliest wins.
    expect((error as AiUnavailable).retryAt).toEqual(new Date('2026-11-24T00:00:00.000Z'));
    expect(or.requests).toHaveLength(0);
  });

  it('lets interactive tasks use the reserve that batch work may not', async () => {
    const or = new ScriptedAdapter('openrouter', [json(ok)]);
    const { router, state } = setup([or]);
    state.counts.set('openrouter', 40);
    const r = await router.generate(request, { ...batch, task: 'QA', origin: 'MEMBER' });
    expect(r.provider).toBe('openrouter');
  });

  it('repairs once on the same provider, then moves on', async () => {
    const cli = new ScriptedAdapter('claude-cli', [json({ concepts: 'nope' }), json(ok)]);
    const { router, runs } = setup([cli]);
    const r = await router.generate(request, batch);
    expect(r.provider).toBe('claude-cli');
    expect(cli.requests).toHaveLength(2);
    expect(cli.requests[1]!.messages.at(-1)!.content).toContain('concepts');
    expect(runs.map((x) => [x.status, x.repair])).toEqual([
      ['INVALID_OUTPUT', false],
      ['SUCCEEDED', true],
    ]);
  });

  it('gives up on a provider after a failed repair and tries the next one', async () => {
    const cli = new ScriptedAdapter('claude-cli', [json({ bad: 1 })]);
    const or = new ScriptedAdapter('openrouter', [() => ({ text: '```json\n' + JSON.stringify(ok) + '\n```', modelId: 'a:free', tokensIn: 1, tokensOut: 1, costUsd: 0 })]);
    const { router } = setup([or, cli]);
    const r = await router.generate(request, batch);
    expect(r.provider).toBe('openrouter');
    expect(cli.requests).toHaveLength(2);
  });

  it('opens the breaker after repeated outages and skips the provider while OPEN', async () => {
    const cli = new ScriptedAdapter('claude-cli', [fail(new LlmError('UNAVAILABLE', 'bridge down'))]);
    const or = new ScriptedAdapter('openrouter', [json(ok)]);
    const { router, state } = setup([or, cli]);
    await router.generate(request, batch);
    await router.generate(request, batch);
    expect((await state.breaker('claude-cli'))?.status).toBe('OPEN');
    await router.generate(request, batch);
    expect(cli.requests).toHaveLength(2);
  });

  it('forces the breaker open on credential errors', async () => {
    const cli = new ScriptedAdapter('claude-cli', [fail(new LlmError('AUTH_FAILED', 'token expired'))]);
    const or = new ScriptedAdapter('openrouter', [json(ok)]);
    const { router, state } = setup([or, cli]);
    await router.generate(request, batch);
    expect(await state.breaker('claude-cli')).toMatchObject({ status: 'OPEN', reason: 'AUTH_FAILED' });
  });

  it('refuses every external provider when the category forbids external AI', async () => {
    const cli = new ScriptedAdapter('claude-cli', [json(ok)]);
    const or = new ScriptedAdapter('openrouter', [json(ok)]);
    const { router } = setup([or, cli]);
    const error = (await router.generate(request, { ...batch, externalAiAllowed: false }).catch((e: unknown) => e)) as AiUnavailable;
    expect(error).toBeInstanceOf(AiUnavailable);
    expect(error.retryAt).toBeNull();
    expect(cli.requests.length + or.requests.length).toBe(0);
  });

  it('redacts e-mails and phone numbers before any provider sees the prompt', async () => {
    const cli = new ScriptedAdapter('claude-cli', [json(ok)]);
    const { router } = setup([cli]);
    await router.generate({ ...request, input: { text: 'escribe a ana@example.com o al +56 9 1234 5678 sobre el IRF3205' } }, batch);
    const sent = cli.requests[0]!.messages.find((m) => m.role === 'user')!.content;
    expect(sent).toBe('Texto: escribe a [email] o al [teléfono] sobre el IRF3205');
  });

  it('sends a strict JSON schema with every property required', async () => {
    const cli = new ScriptedAdapter('claude-cli', [json(ok)]);
    const { router } = setup([cli]);
    await router.generate(request, batch);
    const s = cli.requests[0]!.jsonSchema as { required: string[]; additionalProperties: boolean };
    expect(s.required).toEqual(['concepts']);
    expect(s.additionalProperties).toBe(false);
  });

  it('honours LLM_ROUTE overrides', async () => {
    const cli = new ScriptedAdapter('claude-cli', [json(ok)]);
    const or = new ScriptedAdapter('openrouter', [json(ok)]);
    const { router } = setup([or, cli], { routes: { ENRICHMENT: ['openrouter'] } });
    expect((await router.generate(request, batch)).provider).toBe('openrouter');
  });

  it('streams text and falls back before the first delta', async () => {
    const cli = new ScriptedAdapter('claude-cli', [() => ({ text: 'respuesta', modelId: 'haiku', tokensIn: 1, tokensOut: 1, costUsd: null })]);
    const or = new ScriptedAdapter('openrouter', [fail(new LlmError('RATE_LIMITED', 'busy'))]);
    const { router } = setup([or, cli]);
    const events = [];
    for await (const e of router.stream({ promptId: 'p', promptVersion: 'v1', input: { text: 'x' } }, { ...batch, task: 'QA', origin: 'OWNER' })) events.push(e);
    expect(events[0]).toEqual({ type: 'delta', text: 'respuesta' });
    expect(events[1]).toMatchObject({ type: 'done', provider: 'claude-cli' });
  });
});

describe('render', () => {
  it('fills placeholders and refuses missing ones', () => {
    expect(render('a {{x}} b {{ y }}', { x: '1', y: '2' })).toBe('a 1 b 2');
    expect(() => render('{{missing}}', {})).toThrow(/missing/);
  });
});
