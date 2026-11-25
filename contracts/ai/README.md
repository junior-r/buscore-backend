LLM structured-output schemas (JSON Schema 2020-12), generated from the Zod schemas by
`pnpm contracts:generate`. The AI gateway sends a strict variant (every property required,
`additionalProperties: false`, length/range keywords removed) as `--json-schema` for claude-cli and
`response_format.json_schema` for OpenRouter, then validates every answer again with Zod. Grounding
(quotes vs transcript) runs in the API (`contexts/knowledge/domain/grounding.ts`), so the ml-worker
does not mirror these schemas.
