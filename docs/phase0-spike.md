# Phase 0 spike: AI providers and CPU embeddings

Date: 2026-11-22. Host: i9-12900KF (24 threads), 31 GB RAM, RTX 4070 SUPER 12 GB (Avra's).
Goal: verify the locked AI setup (proposal §5.0) with real runs, at $0, without touching Avra's GPU.

## Summary

| Item | Result | Status |
|---|---|---|
| `claude-cli` headless structured output | Works on Claude Code **2.1.330** with the exact bridge flags; payload in `structured_output` | Verified |
| `claude-cli` subscription-only auth | `authMethod: claude.ai`; no `ANTHROPIC_*` vars on host; `--bare` documented as API-key/apiKeyHelper only | Verified (bridge refuses API keys, tested) |
| OpenRouter `:free` catalog | 476 models, **11** `:free`, **5** with `structured_outputs` | Verified (public `/models`) |
| OpenRouter chat / strict JSON / privacy | Key: $0 limit, free tier. Strict `json_schema` call with `data_collection: deny` OK on `baidu/ernie-5.5-flash-preview:free`, `cost: 0` | Verified (owner key, 2026-11-22) |
| bge-m3 on CPU | 1024-d, 2.94 chunks/s (339 tokens, 8 threads), 44 ms/query, 4.4 GB RSS, GPU untouched | Verified |
| tusd `-hooks-http-forward-headers` | Present in tusd v2.10.1 `-help` | Verified (used in `deploy/compose.yml`) |
| Postgres extensions | pgvector 0.8.7 (`halfvec` OK), pg_trgm, unaccent, ltree, citext, pgcrypto | Verified (`compose.dev.yml`) |

## 1. Claude Code CLI (`claude-cli` via `llm-cli-bridge`)

**Flags verified** with `claude --help` (2.1.330): `-p`, `--output-format json`, `--json-schema`,
`--model`, `--fallback-model`, `--system-prompt`, `--tools ""`, `--restricted`,
`--strict-mcp-config`, `--permission-mode dontAsk`, `--no-session-persistence`.

- `--restricted` removes code-running tools and WebFetch, ignores user/project/local settings
  files, and refuses `bypassPermissions`. Managed settings and `--settings` still apply, so the
  bridge never passes `--settings`.
- `--bare`: "Anthropic auth is strictly ANTHROPIC_API_KEY or apiKeyHelper via --settings (OAuth
  and keychain are never read)". Using it would mean API billing, so it is forbidden (tested in
  `bridge_test.go`).

**Real call** (haiku, empty cwd, `ANTHROPIC_*` unset, prompt on stdin):

```
claude -p --output-format json --json-schema '<schema>' --model haiku \
  --system-prompt '<sys>' --tools "" --restricted --strict-mcp-config \
  --permission-mode dontAsk --no-session-persistence < prompt
```

Observed envelope (saved as `workers/llm-cli-bridge/testdata/claude-2.1.330-structured.json`,
used as a contract snapshot test):

- `type: "result"`, `subtype: "success"`, `is_error: false`, `terminal_reason: "completed"`.
- **`structured_output`** holds the schema-valid object; `result` holds the same as a string.
- `num_turns: 2`: the schema is enforced through an internal tool call; `stop_reason: "tool_use"`.
- `duration_ms: 1509`, `ttft_ms: 1062` for a tiny prompt (cold start of the CLI process included).
- `modelUsage` keys give the answering model (`claude-haiku-5-5`).
- `total_cost_usd: 0.0004` is a **notional API-price estimate**. On a subscription it is not
  billed; log it for capacity planning only.
- `credential_expires_at` is present: the bridge health check should surface it so the owner
  renews the token from `claude setup-token` before it expires.

**Findings that change the design**

1. **Grounding check must normalize quotes.** The model wrapped the evidence quote in extra `"`
   characters. Strip surrounding quotes and normalize whitespace/Unicode before matching the
   transcript.
2. Parse `structured_output`, not `result`. A success without `structured_output` is a schema
   failure → repair once, then next provider.
3. Per-call overhead is about 1-1.5 s, so batch several transcript chunks per call for enrichment.

**Constraints kept (no change)**: subscription only (`CLAUDE_CODE_OAUTH_TOKEN` from
`claude setup-token`), extra usage disabled in the account, owner/system origins only, concurrency
2, no `--max-budget-usd` (it targets API spend and is not needed when extra usage is off).

**Owner checklist before Phase 3** (cannot be verified from code):

- [ ] Claude account → usage settings: extra usage **disabled**.
- [ ] Run `claude setup-token`, store the token in `deploy/secrets/claude_oauth_token.txt`.
- [ ] Start `llm-cli-bridge` and check `GET /healthz` → `authMode: subscription`,
      `authConfigured: true`, `claudeVersion: 2.1.330 (Claude Code)`.

Note: 2.1.330 was published on 2026-11-20 (2 days before this spike). The bridge image pinned it
because it was the verified version. **2026-11-24:** pinned to **2.1.331** (the host version) after
capturing `testdata/claude-2.1.331-structured.json` with the same flags (same envelope, contract
test covers both snapshots).

## 2. OpenRouter (`openrouter`)

**Catalog** (`GET https://openrouter.ai/api/v1/models`, public, 2026-11-22):

| `:free` model | Context | `structured_outputs` | `response_format` |
|---|---|---|---|
| inclusionai/ling-3.2-flash:free | 1,048,576 | yes | yes |
| particle-ai/particle-1:free | 1,048,576 | yes | yes |
| baidu/ernie-5.5-flash-preview:free | 1,024,000 | yes | yes |
| nvidia/nemotron-3.5-super-vl:free | 1,000,000 | yes | yes |
| liquid/lfm-3-1.7b:free | 262,144 | yes | yes |
| recursive/flint-v1.0:free | 262,144 | no | yes |
| google/gemma-4-26b-a4b-it:free | 262,144 | no | yes |
| google/gemma-4-31b-it:free | 262,144 | no | yes |
| nvidia/nemotron-3.5-lightning:free | 1,000,000 | no | no |
| nvidia/nemotron-3-ultra-550b-a55b:free | 1,000,000 | no | no |
| nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free | 256,000 | no | no |

All have prompt and completion price `0`.

**Findings**

1. The free pool is small (11 models) and changes often. Use only models with
   `structured_outputs` for ENRICHMENT/SCHEMATIC fallback; QA can also use `response_format`-only
   models with Zod validation. `.env.example` starts with the three strongest structured models.
2. Refresh the model list at boot (or daily) from `/models` and **intersect** it with
   `OPENROUTER_MODELS`; drop vanished slugs instead of failing requests.
3. `provider.require_parameters: true` is mandatory with `response_format`, otherwise a provider
   could ignore the schema.
4. `allow_fallbacks: false` plus a `models` list of only `:free` slugs, and the adapter asserts
   the answering `model` is `:free` (paid fallback billing trap, D-23).

**Owner-key run (2026-11-22)**, `scripts/spike/openrouter-free-check.sh deploy/secrets/openrouter_api_key.txt [model]`:

| Check | Result |
|---|---|
| `GET /api/v1/key` | `limit: 0`, `limit_remaining: 0`, `usage: 0`, `is_free_tier: true` (no credits, $0 cap) |
| `inclusionai/ling-3.2-flash:free` | HTTP 429, `limit_source: upstream_provider_shared_pool` (shared free pool busy) |
| `particle-ai/particle-1:free` | HTTP 404, "No endpoints found matching your data policy (Free model training)": its only endpoint trains on prompts, so `data_collection: "deny"` plus the account privacy setting exclude it |
| `baidu/ernie-5.5-flash-preview:free` | HTTP 200; strict `json_schema` honoured; parsed `{"concept": "MOSFET voltage drop", "unit": "V", "evidence": "<exact transcript sentence>"}`; answering model is the requested `:free` slug; `usage.cost: 0`, `upstream_inference_cost: 0` |

No `X-RateLimit-*` headers came back on these responses, so limits must be read from 429 bodies.

**Findings**

5. Upstream 429s on the shared free pool are normal. The adapter must treat 429 as "try the next
   `:free` model", then "provider exhausted" (defer batch work, degrade interactive), never an error.
6. The privacy filter works: models whose only endpoints train on data return 404 at routing.
   Treat that 404 as "model unusable", drop it from the active list, and do not retry it.
7. ERNIE spent 278 of 314 completion tokens on reasoning. Budget `max_tokens` with headroom for
   reasoning models, or the JSON may be cut off.
8. `.env.example` now lists the verified model first:
   `baidu/ernie-5.5-flash-preview:free,inclusionai/ling-3.2-flash:free,nvidia/nemotron-3.5-super-vl:free`.

The script takes an optional second argument (a `:free` slug from the catalog) to test a specific
model. It sends the key from a 0600 temporary header file, never on the command line.

## 3. CPU embeddings (`ml-worker`, bge-m3)

Script: `workers/ml-worker/scripts/bench_embeddings.py`, run with `CUDA_VISIBLE_DEVICES=""` and
CPU-only torch (`2.15.0+cpu` from the PyTorch CPU index).

| Metric | Value |
|---|---|
| Dimension | 1024 (matches `halfvec(1024)`) |
| Chunk size | 339 tokens (Spanish/English electronics text) |
| Throughput, 8 threads, batch 16 | **2.94 chunks/s** (64 chunks in 21.8 s) |
| Single query embedding | **44 ms** |
| Model load | 37.8 s (first run includes the ~2.3 GB download) |
| Peak RSS | **4.4 GB** (fp32) |
| GPU memory | 1258 MiB before, 1295 MiB after: no BusCore allocation (CUDA hidden, asserted in script) |

**Conclusion: feasible.** A 2-hour lecture (~25k tokens, ~75 chunks) embeds in ~25 s on CPU.
Query latency (44 ms) fits the voice budget. Keep `mem_limit: 6g` for the worker; the reranker
(Phase 3) needs its own measurement. Optional later optimization: ONNX/int8 to reduce RSS.
The `uv.lock` resolves torch only from the CPU index: no `nvidia-*` packages.

## 4. Follow-ups recorded for Phase 1-3

- Bridge: surface `credential_expires_at` in `/healthz`; implement `/v1/generate` with the tested
  profile builder, process-group kill on timeout, 2 MB stdout cap.
- AI gateway: quote-normalizing grounding check; OpenRouter model-list refresh; 429 → next `:free`
  model; data-policy 404 → drop model; `max_tokens` headroom for reasoning models.
- Owner actions: `claude setup-token`; extra usage off; Avra API
  tokens `buscore-upload` and `buscore-live`.
