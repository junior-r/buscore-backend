import { createHmac } from 'node:crypto';
import { z } from 'zod';
import type { LlmProviderAdapter, ProviderRequest, ProviderResponse } from '../../application/ports/llm-provider.port';
import { LLM_ERROR_CLASSES, LlmError } from '../../domain/llm-error';

export interface CliBridgeSettings {
  readonly baseUrl: string;
  readonly internalToken: string | undefined;
  /** Fixed bridge profile (structured-sonnet / structured-haiku); never raw CLI flags. */
  readonly profile: string;
  readonly timeoutSec: number;
}

const okSchema = z.object({
  structuredOutput: z.unknown(),
  models: z.array(z.string()),
  durationMs: z.number(),
  notionalCostUsd: z.number().nullable(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
});
const problemSchema = z.object({ code: z.string(), title: z.string().optional(), resetAt: z.string().nullable().optional() });

/** Free text through a structured-only bridge: the answer comes back as `{ "text": … }`. */
const TEXT_SCHEMA = { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false };

/**
 * Claude Code through the sandboxed `llm-cli-bridge` (PROJECT_PROPOSAL §5.13): subscription
 * auth only, no tools, schema enforced by `--json-schema`. The request is authenticated with
 * `X-Internal-Token` and signed (`X-Bridge-Signature` = HMAC-SHA256 of `<timestamp>.<body>`
 * keyed by the internal token), so a replayed or altered body is refused.
 */
export class CliBridgeAdapter implements LlmProviderAdapter {
  readonly id = 'claude-cli' as const;
  readonly capabilities = { streaming: false, maxInputTokens: 150_000 };

  constructor(
    private readonly settings: CliBridgeSettings,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async complete(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse> {
    if (!this.settings.internalToken) throw new LlmError('AUTH_FAILED', 'INTERNAL_TOKEN_FILE is not configured');
    const system = request.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    // The CLI takes one prompt on stdin: earlier turns (repair) are inlined as a transcript.
    const prompt = request.messages
      .filter((m) => m.role !== 'system')
      .map((m, i, all) => (all.length === 1 ? m.content : `${m.role === 'assistant' ? 'Tu respuesta anterior' : 'Instrucción'}:\n${m.content}`))
      .join('\n\n');
    const textMode = !request.jsonSchema;
    const body = JSON.stringify({
      engine: 'claude',
      profile: this.settings.profile,
      systemPrompt: system,
      prompt,
      jsonSchema: JSON.stringify(request.jsonSchema ?? TEXT_SCHEMA),
      timeoutSec: this.settings.timeoutSec,
      // Vision: the bridge sends them as image blocks (stream-json input); never written to disk.
      ...(request.images?.length ? { images: request.images.map((i) => ({ mediaType: i.mediaType, data: i.dataBase64 })) } : {}),
    });
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = createHmac('sha256', this.settings.internalToken).update(`${timestamp}.${body}`).digest('hex');

    let res: Response;
    try {
      res = await this.fetchImpl(new URL('/v1/generate', this.settings.baseUrl), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal-token': this.settings.internalToken,
          'x-bridge-timestamp': timestamp,
          'x-bridge-signature': signature,
        },
        body,
        signal,
      });
    } catch (error) {
      const name = (error as Error).name;
      throw new LlmError(name === 'TimeoutError' || name === 'AbortError' ? 'TIMEOUT' : 'UNAVAILABLE', `llm-cli-bridge unreachable: ${(error as Error).message}`);
    }
    if (!res.ok) throw await this.classify(res);
    const parsed = okSchema.safeParse(await res.json());
    if (!parsed.success) throw new LlmError('UNAVAILABLE', 'unexpected llm-cli-bridge response shape');
    const out = parsed.data;
    const json = textMode ? undefined : out.structuredOutput;
    const text = textMode ? z.object({ text: z.string() }).safeParse(out.structuredOutput).data?.text ?? '' : undefined;
    return {
      ...(json !== undefined ? { json } : {}),
      ...(text !== undefined ? { text } : {}),
      modelId: out.models.join(',') || null,
      tokensIn: out.inputTokens,
      tokensOut: out.outputTokens,
      // Notional API-price estimate from the CLI: on a subscription it is never billed.
      costUsd: out.notionalCostUsd,
    };
  }

  private async classify(res: Response): Promise<LlmError> {
    const problem = problemSchema.safeParse(await res.json().catch(() => ({})));
    const code = problem.success ? problem.data.code : '';
    const detail = `bridge HTTP ${res.status}${problem.success && problem.data.title ? `: ${problem.data.title}` : ''}`;
    const resetAt = problem.success && problem.data.resetAt ? new Date(problem.data.resetAt) : null;
    if (code === 'BUSY') return new LlmError('RATE_LIMITED', detail, new Date(Date.now() + 15_000));
    if ((LLM_ERROR_CLASSES as readonly string[]).includes(code)) return new LlmError(code as (typeof LLM_ERROR_CLASSES)[number], detail, resetAt);
    if (res.status === 401) return new LlmError('AUTH_FAILED', `${detail} (internal token or signature rejected)`);
    return new LlmError(res.status >= 500 ? 'UNAVAILABLE' : 'INVALID_OUTPUT', detail);
  }
}
