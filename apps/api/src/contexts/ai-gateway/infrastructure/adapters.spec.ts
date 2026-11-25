import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { LlmError } from '../domain/llm-error';
import type { ProviderRequest } from '../application/ports/llm-provider.port';
import { CliBridgeAdapter } from './cli-bridge/cli-bridge.adapter';
import { parsePrompt } from './file-prompt-registry';
import { OpenRouterAdapter, type OpenRouterSettings } from './openrouter/openrouter.adapter';

const NOW = Date.parse('2026-11-23T15:00:00.000Z');
const req: ProviderRequest = {
  task: 'ENRICHMENT',
  messages: [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'texto' },
  ],
  jsonSchema: { type: 'object', properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: false },
  schemaName: 'concepts',
  temperature: 0.2,
  maxOutputTokens: 4000,
};
const signal = () => AbortSignal.timeout(5_000);

type Call = { url: string; init?: RequestInit };
function fakeFetch(responses: ((call: Call) => Response)[]) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL, init?: RequestInit) => {
    const call = { url: String(url), init };
    calls.push(call);
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'a/one:free' }, { id: 'b/two:free' }, { id: 'c/three:free' }] });
    const next = responses.shift();
    if (!next) throw new Error('unexpected call');
    return next(call);
  }) as typeof fetch;
  return { impl, calls: calls as Call[], chatCalls: () => calls.filter((c) => c.url.endsWith('/chat/completions')) };
}

const orSettings = (over: Partial<OpenRouterSettings> = {}): OpenRouterSettings => ({
  baseUrl: 'https://openrouter.test/api/v1',
  apiKey: 'sk-or-test-not-real',
  models: ['a/one:free', 'b/two:free', 'paid/model', 'gone/old:free'],
  allowPaid: false,
  dataCollection: 'deny',
  catalogTtlMs: 3_600_000,
  ...over,
});

const completion = (model: string, content = '{"a":"x"}') => () => Response.json({ model, choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 3, cost: 0 } });

describe('OpenRouterAdapter', () => {
  it('sends only :free models present in the catalog, strict schema and data_collection=deny', async () => {
    const f = fakeFetch([completion('a/one:free')]);
    const r = await new OpenRouterAdapter(orSettings(), f.impl, () => NOW).complete(req, signal());
    const body = JSON.parse(String(f.chatCalls()[0]!.init!.body)) as Record<string, unknown>;
    expect(body['models']).toEqual(['a/one:free', 'b/two:free']);
    expect(body['provider']).toEqual({ require_parameters: true, data_collection: 'deny' });
    expect(body['response_format']).toMatchObject({ type: 'json_schema', json_schema: { name: 'concepts', strict: true } });
    expect((f.chatCalls()[0]!.init!.headers as Record<string, string>)['authorization']).toBe('Bearer sk-or-test-not-real');
    expect(r).toMatchObject({ text: '{"a":"x"}', modelId: 'a/one:free', tokensIn: 12, tokensOut: 3, costUsd: 0 });
  });

  it('discards an answer from a paid model (fallback billing trap)', async () => {
    const f = fakeFetch([completion('openai/gpt-5')]);
    const error = await new OpenRouterAdapter(orSettings(), f.impl, () => NOW).complete(req, signal()).catch((e: unknown) => e);
    expect(error).toMatchObject({ errorClass: 'POLICY' });
  });

  it('maps the daily free limit to QUOTA_EXHAUSTED until 00:00 UTC', async () => {
    const f = fakeFetch([() => Response.json({ error: { code: 429, message: 'Rate limit exceeded: free-models-per-day' } }, { status: 429 })]);
    const error = (await new OpenRouterAdapter(orSettings(), f.impl, () => NOW).complete(req, signal()).catch((e: unknown) => e)) as LlmError;
    expect(error.errorClass).toBe('QUOTA_EXHAUSTED');
    expect(error.resetAt).toEqual(new Date('2026-11-24T00:00:00.000Z'));
  });

  it('maps an upstream 429 to RATE_LIMITED with the reset header', async () => {
    const reset = NOW + 30_000;
    const f = fakeFetch([() => Response.json({ error: { code: 429, message: 'Provider returned error' } }, { status: 429, headers: { 'x-ratelimit-reset': String(reset) } })]);
    const error = (await new OpenRouterAdapter(orSettings(), f.impl, () => NOW).complete(req, signal()).catch((e: unknown) => e)) as LlmError;
    expect(error.errorClass).toBe('RATE_LIMITED');
    expect(error.resetAt).toEqual(new Date(reset));
  });

  it('maps 402/401 to credential classes', async () => {
    for (const [status, cls] of [
      [402, 'PAYMENT_REQUIRED'],
      [401, 'AUTH_FAILED'],
    ] as const) {
      const f = fakeFetch([() => Response.json({ error: { message: 'x' } }, { status })]);
      const error = (await new OpenRouterAdapter(orSettings(), f.impl, () => NOW).complete(req, signal()).catch((e: unknown) => e)) as LlmError;
      expect(error.errorClass).toBe(cls);
    }
  });

  it('drops a model rejected by the data policy (404) so the next one leads', async () => {
    const f = fakeFetch([() => Response.json({ error: { message: 'No endpoints found matching your data policy' } }, { status: 404 }), completion('b/two:free')]);
    const adapter = new OpenRouterAdapter(orSettings(), f.impl, () => NOW);
    await expect(adapter.complete(req, signal())).rejects.toMatchObject({ errorClass: 'UNAVAILABLE' });
    await adapter.complete(req, signal());
    expect(JSON.parse(String(f.chatCalls()[1]!.init!.body)).models).toEqual(['b/two:free']);
  });

  it('refuses to call without a key', async () => {
    const f = fakeFetch([]);
    await expect(new OpenRouterAdapter(orSettings({ apiKey: undefined }), f.impl, () => NOW).complete(req, signal())).rejects.toMatchObject({ errorClass: 'AUTH_FAILED' });
  });

  it('streams deltas and checks the model is free', async () => {
    const sse = ['data: {"model":"a/one:free","choices":[{"delta":{"content":"Hola"}}]}', ': OPENROUTER PROCESSING', 'data: {"choices":[{"delta":{"content":" mundo"}}]}', 'data: [DONE]', ''].join('\n');
    const f = fakeFetch([() => new Response(sse, { headers: { 'content-type': 'text/event-stream' } })]);
    const out: string[] = [];
    for await (const d of new OpenRouterAdapter(orSettings(), f.impl, () => NOW).stream({ ...req, jsonSchema: undefined }, signal())) out.push(d);
    expect(out.join('')).toBe('Hola mundo');
  });
});

describe('CliBridgeAdapter', () => {
  const settings = { baseUrl: 'http://bridge.test:8090', internalToken: 'internal-test-token', profile: 'structured-sonnet', timeoutSec: 300 };

  it('signs the body with the internal token and returns structured_output as JSON', async () => {
    const f = fakeFetch([
      () => Response.json({ structuredOutput: { a: 'x' }, models: ['claude-sonnet-5-5'], durationMs: 1500, notionalCostUsd: 0.01, inputTokens: 100, outputTokens: 20 }),
    ]);
    const r = await new CliBridgeAdapter(settings, f.impl).complete(req, signal());
    const call = f.calls[0]!;
    const headers = call.init!.headers as Record<string, string>;
    const expected = createHmac('sha256', 'internal-test-token').update(`${headers['x-bridge-timestamp']}.${String(call.init!.body)}`).digest('hex');
    expect(headers['x-bridge-signature']).toBe(expected);
    const body = JSON.parse(String(call.init!.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ engine: 'claude', profile: 'structured-sonnet', systemPrompt: 'sys', prompt: 'texto' });
    expect(Object.keys(body)).not.toContain('flags');
    expect(r).toMatchObject({ json: { a: 'x' }, modelId: 'claude-sonnet-5-5', costUsd: 0.01 });
  });

  it('maps bridge problem codes to error classes with resetAt', async () => {
    const f = fakeFetch([() => Response.json({ code: 'QUOTA_EXHAUSTED', title: 'usage limit', resetAt: '2026-11-23T18:00:00.000Z' }, { status: 429 })]);
    const error = (await new CliBridgeAdapter(settings, f.impl).complete(req, signal()).catch((e: unknown) => e)) as LlmError;
    expect(error.errorClass).toBe('QUOTA_EXHAUSTED');
    expect(error.resetAt).toEqual(new Date('2026-11-23T18:00:00.000Z'));
  });

  it('turns free text requests into a {text} schema and unwraps it', async () => {
    const f = fakeFetch([() => Response.json({ structuredOutput: { text: 'hola' }, models: [], durationMs: 1, notionalCostUsd: null, inputTokens: null, outputTokens: null })]);
    const r = await new CliBridgeAdapter(settings, f.impl).complete({ ...req, jsonSchema: undefined }, signal());
    expect(r.text).toBe('hola');
    expect(JSON.parse(JSON.parse(String(f.calls[0]!.init!.body)).jsonSchema)).toMatchObject({ required: ['text'] });
  });

  it('reports an unreachable bridge as UNAVAILABLE', async () => {
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    await expect(new CliBridgeAdapter(settings, down).complete(req, signal())).rejects.toMatchObject({ errorClass: 'UNAVAILABLE' });
  });
});

describe('prompt files', () => {
  it('parses front matter and sections', () => {
    const p = parsePrompt('---\nid: concept-extraction\nversion: v1\ntemperature: 0.1\nmaxOutputTokens: 6000\n---\n## System\nEres un asistente.\n\n## User\nTexto: {{text}}\n', 'x');
    expect(p).toMatchObject({ id: 'concept-extraction', version: 'v1', temperature: 0.1, maxOutputTokens: 6000, system: 'Eres un asistente.', user: 'Texto: {{text}}' });
  });

  it('rejects malformed prompts', () => {
    expect(() => parsePrompt('## System\nx', 'x')).toThrow(/front matter/);
    expect(() => parsePrompt('---\nid: a\nversion: 1\n---\n## System\nx\n## User\ny', 'x')).toThrow(/id\/version/);
  });
});
