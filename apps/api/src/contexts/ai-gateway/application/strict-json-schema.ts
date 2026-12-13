import { z, type ZodType } from 'zod';

/** Keywords some providers reject in strict mode; Zod still enforces them after the call. */
const DROPPED = new Set(['$schema', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minItems', 'maxItems', 'pattern', 'format', 'default', 'id']);

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function strictify(node: Json): Json {
  if (Array.isArray(node)) return node.map(strictify);
  if (node === null || typeof node !== 'object') return node;
  const out: { [key: string]: Json } = {};
  for (const [key, value] of Object.entries(node)) {
    if (DROPPED.has(key)) continue;
    out[key] = key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, strictify(v)]))
      : strictify(value);
  }
  if (out['type'] === 'object' && out['properties'] && typeof out['properties'] === 'object') {
    // Strict structured outputs (OpenRouter/OpenAI-style): every property required, no extras.
    // Optional values are modelled as nullable in the Zod schema instead.
    out['required'] = Object.keys(out['properties'] as object);
    out['additionalProperties'] = false;
  }
  return out;
}

/**
 * JSON Schema sent to providers for a Zod output schema (PROJECT_PROPOSAL §5.3): passed natively
 * as OpenRouter `response_format.json_schema` (strict) and Claude Code `--json-schema`. The Zod
 * schema stays the source of truth and validates every answer again.
 */
export function toStrictJsonSchema(schema: ZodType): Record<string, unknown> {
  return strictify(inlineRootRef(z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'output' }) as { [key: string]: Json })) as Record<string, unknown>;
}

/**
 * A schema with `.meta({ id })` converts to `{ $ref: '#/$defs/<id>', $defs }`. Tool input
 * schemas need `type: 'object'` at the root (Claude Code answered `400 input_schema.type: Field
 * required`), so the referenced definition becomes the root; `$defs` stays for nested refs.
 */
function inlineRootRef(root: { [key: string]: Json }): { [key: string]: Json } {
  const { $ref: ref, $defs: defs, ...rest } = root;
  const name = typeof ref === 'string' ? /^#\/\$defs\/([^/]+)$/.exec(ref)?.[1] : undefined;
  const target = name && defs && typeof defs === 'object' && !Array.isArray(defs) ? defs[name] : undefined;
  if (!target || typeof target !== 'object' || Array.isArray(target)) return root;
  return { ...rest, ...target, $defs: defs as Json };
}

/** Full JSON Schema (with constraints) for `contracts/ai/*.schema.json`. */
export function toContractJsonSchema(schema: ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'output' }) as Record<string, unknown>;
}

/** Parses model text that should be JSON: tolerates ```json fences and prose around the object. */
export function parseJsonText(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = (fenced?.[1] ?? text).trim();
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(body.slice(start, end + 1));
    throw new SyntaxError('no JSON object in the answer');
  }
}
