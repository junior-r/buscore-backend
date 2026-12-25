# buscore-backend — CLAUDE.md

Backend of **BusCore**, a multimodal study platform ("Second Brain") for Advanced Computer
Electronics. This repo owns the API, orchestration, security gateway, job queues, workers, AI
gateway, data model, contracts and the Docker Compose deployment.

This is a **self-contained repository** (`buscore-backend`). When checked out inside
`~/dev/bus-core/`, the workspace `../CLAUDE.md` and `../PROJECT_PROPOSAL.md` (v3) give cross-repo
context; §x.y references point to that proposal. The rules below must hold even without them.

---

## 1. Non-Negotiable Rules

1. **Free-first, $0 extra cost.** Only free/open-source/self-hosted tools and free tiers. Never add
   a paid API, SaaS or cloud tier. The only exception is the owner's existing Claude subscription,
   used via the Claude Code CLI with extra usage **disabled**.
2. **Single gateway.** Web and mobile talk only to this backend. Avra, OpenRouter, the CLI bridge,
   Ollama and worker URLs and credentials never reach clients.
3. **No invented secrets.** Secrets come from Docker secrets files (`deploy/secrets/*.txt`,
   git-ignored). Use placeholders and ask when one is missing.
4. **Zod at every boundary**: HTTP input, env/config, webhooks, worker responses, LLM output.
5. **Never use the Anthropic API.** No `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `apiKeyHelper`,
   or `--bare`. `claude-cli` runs on `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) only.
6. **OpenRouter `:free` models only.** Non-`:free` slugs are rejected unless
   `OPENROUTER_ALLOW_PAID=true` (owner override, default false).
7. **GPU belongs to Avra.** No service in this repo reserves a GPU by default.

---

## 2. Stack

| Concern | Choice |
|---|---|
| API | Node.js 24 LTS, **NestJS 11** (Express), TypeScript 5.9 strict. Stay on Nest 11 until `nestjs-zod` supports 12 |
| Validation / DTOs / OpenAPI | Zod + `nestjs-zod` (D-4 decided 2026-11-22) |
| Database | **PostgreSQL 17 + pgvector** (`halfvec(1024)`, HNSW), `pg_trgm`, `unaccent`, `ltree`, `citext`, `pgcrypto` |
| ORM | Prisma 7 (`prisma-client` generator, `@prisma/adapter-pg`) for CRUD + TypedSQL / `$queryRaw` for vector, FTS, graph (D-3 decided 2026-11-22) |
| Queues / cache / locks | **BullMQ** on **Valkey 8** (AOF, `noeviction`) |
| Uploads | `tusd` sidecar; auth/validation in API hooks |
| Auth | argon2id, `jose` (EdDSA JWT 15 min + rotating refresh with reuse detection), `@casl/ability` |
| Realtime | SSE `/api/v1/events` |
| Spaced repetition | `ts-fsrs` |
| Tests | Vitest, Testcontainers, fake Avra server, chaos tests; `dependency-cruiser` for layer rules |
| Workers | Go `media-worker`, Go `llm-cli-bridge`, Python `ml-worker` (CPU) |
| Deploy | Docker Compose, Cloudflare Tunnel (free) |

---

## 3. Architecture

### 3.1 "NestJS decides, workers compute"

- `api` (NestJS) is the **only orchestrator and the only writer of domain state**: state machines,
  BullMQ queues, outbox relay, auth, adapters.
- Workers are **stateless compute services** called over internal HTTP with `X-Internal-Token`.
  They never write to Postgres and never consume queues.

| Service | Language | Responsibility |
|---|---|---|
| `media-worker` | Go | ffprobe, transcode (Opus 16 kHz mono for Avra; Opus 48 kHz playback), streaming SHA-256, waveform peaks, segment concat, APK inspection, DOT → SVG |
| `ml-worker` | Python 3.12, FastAPI, Pydantic v2 | **CPU only**: bge-m3 embeddings, bge-reranker-v2-m3, tokenizer-aware chunking, grounding checks, Piper/Kokoro TTS |
| `llm-cli-bridge` | Go | The only place Claude Code (and, if enabled, OpenCode) runs. Fixed authenticated API, no shell, no tools (§5) |
| Rust | — | Not used. Decision gate in Phase 4 for a WASM schematic core (D-9) |

### 3.2 Hexagonal modules (bounded contexts)

```
apps/api/src/
├── config/            # Zod env + secrets-file loader
├── shared-kernel/     # Result, DomainError, UUIDv7 ids; ports: Clock, IdGenerator, UnitOfWork,
│                      # EventPublisher, DistributedLock; outbox, idempotency store
├── platform/          # http (problem+json errors), auth guards, sse, observability, health
└── contexts/
    ├── identity/      # users, roles, invites, refresh tokens, access grants, audit
    ├── catalog/       # categories (ltree), topics
    ├── lectures/      # class sessions, audio assets, speakers, playback (Range)
    ├── ingestion/     # AudioJob state machine, tusd hooks, processors, reconciler
    ├── transcription/ # TranscriptionProvider, LiveSpeechRecognizer ports; Avra adapter (ACL), breaker
    ├── ai-gateway/    # StructuredGenerator, TextGenerator ports; LlmRouter; openrouter, cli-bridge,
    │                  # ollama adapters; quota ledgers; privacy filter; prompt registry
    ├── knowledge/     # chunks, concepts, relations, measurements; EmbeddingProvider, Reranker ports
    ├── visual/        # schematic graph (BSG) + Mermaid/DOT/WaveDrom renderers
    ├── search/        # hybrid search (vector + FTS + trigram, RRF, rerank)
    ├── qa/            # grounded answers with citations (SSE)
    ├── study/         # cards, FSRS, drills, review sync
    ├── voice/         # STT (via Avra live), TTS (SpeechSynthesizer), caches
    └── distribution/  # APK releases, signed download links, update check
```

Each context has `domain/` → `application/` (use cases + `ports/`) → `infrastructure/` (adapters)
→ `presentation/` (controllers, DTO schemas). Rules (enforced by dependency-cruiser in CI):

- `domain` imports nothing from NestJS, Prisma, HTTP or other contexts' infrastructure.
- Contexts communicate through application ports or outbox domain events only.
- Adapters are bound to ports in each module's providers via DI tokens and config factories.

Phase 0 state: `config/` (Zod env, `*_FILE` secrets, boot-time free-first guard), `platform/health`,
`platform/http` (problem+json; `DomainError.kind` maps to the HTTP status), `platform/auth-guards`
(global `AuthenticationGuard`, `PolicyGuard` + `@RequirePolicy`, `@Public`, CSRF),
`shared-kernel` (Clock, IdGenerator UUIDv7, UnitOfWork via `PrismaService.inTransaction`),
`contexts/identity` (sign-in, refresh rotation with reuse detection, sign-out, invites, grants,
CASL ability, owner bootstrap CLI), `contexts/ai-gateway/domain` (free-first policy). Spike
results: `docs/phase0-spike.md`. Go workers share one module (`workers/go.mod`, `workers/internal/httpx`).

Phase 1 state (ingestion slice): `contexts/catalog` (ltree category tree with id labels, topics,
`CatalogQueries` port), `contexts/lectures` (class sessions + audio assets, written by ingestion
through `LectureRegistry`), `contexts/transcription` (Avra adapter: tus + REST + webhook verifier,
pure circuit-breaker rules + Valkey store, transcript store), `contexts/ingestion` (AudioJob state
machine, tusd hooks at `/internal/hooks/tusd`, prepare/submit/track/inbox use cases, resume
sweeper + reconciler on BullMQ), `platform/queues` (BullMQ, lazy Valkey), `platform/outbox`
(relay), `platform/http/idempotency.interceptor.ts`. Media-worker `POST /v1/prepare` (Go, ffmpeg).
Read side: `contexts/lectures` sessions API (`/api/v1/sessions`, transcript, audio/peaks with
HTTP Range after authorization), `contexts/search` (Postgres FTS: `websearch_to_tsquery('spanish',
buscore_unaccent(q))`, GIN expression indexes, current transcript only), `platform/events` (SSE
`/api/v1/events`, Valkey pub/sub fan-out, per-connection CASL filter; payload schemas in
`contracts/events/`).

Phase 2 state (APK portal): `contexts/distribution` (domain rules `evaluateUpload`:
WRONG_PACKAGE / UNTRUSTED_SIGNER (every signer must be pinned; an empty pin rejects all) /
VERSION_NOT_NEWER, `updateDecision`; use cases `PublishApk` (store → media-worker
`POST /v1/apk/inspect` → evaluate → PUBLISHED, or REJECTED row + file deleted + audit),
`ManageApkReleases`, `ApkPortal`, `ServeApkDownload`; HMAC download links
`/api/v1/apk/download/<token>` (TTL `APK_LINK_TTL_SEC`, bound to user + release, key from
`DOWNLOAD_LINK_SECRET_FILE`), Range + `Repr-Digest` on download). Admin upload is a raw
`POST /api/v1/admin/apk-releases` body (≤ `APK_MAX_BYTES`, 95 MB), not tus: APKs are small and the
upload is admin-only. Config: `APK_PACKAGE_NAME`, `APK_SIGNING_CERT_SHA256` (csv, any format,
normalized), `APK_DIR`. Media-worker APK inspection uses `avast/apkverifier` + `avast/apkparser`
(**LGPL-3.0**, linked unmodified). Dev: `../dev.sh up` pins the cert in
`mobile/.dev/release-cert-sha256` (throwaway dev keystore from `mobile/scripts/dev-keystore.sh`).
CI publishing (case 7): **deploy tokens** (`deploy_tokens`, identity) are revocable machine
credentials, today only scope `apk:publish`: `Authorization: Deploy bcdeploy_…`, stored as
SHA-256, owner-only `POST|GET /api/v1/admin/deploy-tokens`, `DELETE …/:id` (revokes at once). The
token acts as its creator narrowed to its scopes (`deployPrincipal`: no roles, no grants) and is
accepted **only** on routes marked `@AllowDeployToken()` (today the APK upload); anywhere else
401. Retention: after each publish `RetainLatestApks` keeps the newest `APK_RETAIN_PER_CHANNEL`
(default 3, min 1) PUBLISHED per channel; older ones become `ARCHIVED` (`archived_at`, file
deleted, audit `apk.archived`) in one statement. The newest release is never archived; withdrawn
releases are not part of the window. Downloads stay portal-only (signed links); CI publishes no
public release asset.

Phase 3 state (knowledge, hybrid search, AI gateway):
- `contexts/ai-gateway`: `LlmRouter` (implements `STRUCTURED_GENERATOR` + `TEXT_GENERATOR`) walks
  the chain from `domain/routing-policy.ts` (locked routes; claude-cli only for OWNER/SYSTEM; no
  external provider when the category forbids it; no CLI for voice), skipping providers that are
  blocked (Valkey quota ledger: OpenRouter 50/day, 20/min, `OPENROUTER_INTERACTIVE_RESERVE` kept
  for interactive tasks) or whose breaker is OPEN (`shared-kernel/domain/circuit-breaker.ts`, moved
  from transcription). Zod validation + one repair on the same provider; `LlmError` classes decide
  block/breaker/alert; every call writes `ai_runs` + `ai_provider_usage_daily` (metadata only).
  Prompts: `prompts/<id>/<version>.md` (`FilePromptRegistry`, `PROMPTS_DIR`). Privacy:
  `redactText` (e-mails, phones) on every prompt, `relabelSpeakers` by the caller. Adapters:
  `OpenRouterAdapter` (`:free` slugs intersected with the catalog, strict `json_schema`,
  `require_parameters`, `data_collection`, answers from non-`:free` models discarded as POLICY,
  404 data-policy → model skipped 24 h) and `CliBridgeAdapter` (HMAC-signed `POST /v1/generate`,
  profile `structured-<CLAUDE_CLI_MODEL>`). Admin view: `GET /api/v1/admin/ai/usage`.
- `llm-cli-bridge` `/v1/generate`: signature (`X-Bridge-Signature` = HMAC-SHA256 of
  `<ts>.<body>` keyed by the internal token, ±5 min), strict JSON body (unknown fields rejected),
  concurrency 2 (`BUSY` after 30 s), empty per-request cwd, allowlisted env, process-group kill on
  timeout, 2 MB stdout cap, failures classified (QUOTA_EXHAUSTED with `resetAt`, AUTH_FAILED,
  INVALID_OUTPUT, UNAVAILABLE, TIMEOUT); `/healthz` shows `credentialExpiresAt`.
- `contexts/knowledge`: `IndexTranscript` (ml-worker `/v1/chunk` segment-aligned 400/500 tokens,
  15 % overlap; context header; `domain/electronics-terms.ts` + `quantities.ts`; tsvectors computed
  in the INSERT; bge-m3 embeddings only when missing) and `EnrichTranscript` (windows of ≤ 12k
  chars, each validated output stored in `extraction_windows` so a deferred run resumes for free;
  `domain/grounding.ts` quote check ≥ 0.8 after stripping stray quotes; merge by name → alias →
  embedding ≥ `CONCEPT_MERGE_SIMILARITY`, ambiguous band → owner review; one transactional
  `applyTranscript`, idempotent). Concepts API: `GET /api/v1/concepts`, `/concepts/:id`
  (students: VERIFIED + grounded mentions only, scope via mentions of current transcripts),
  `GET /api/v1/admin/concepts/review`, `POST /api/v1/admin/concepts/:id/review` (APPROVE /
  REJECT / MERGE, audited; reviewers = `content:write` over ALL).
- Pipeline: `TRANSCRIPT_RECEIVED → INDEXING → ENRICHING → COMPLETED | COMPLETED_PARTIAL`
  (`ingestion/application/use-cases/knowledge-steps.use-cases.ts` through the `KNOWLEDGE_STEPS`
  port). When every AI provider is exhausted the job stays ENRICHING with `last_error_code =
  AI_QUOTA_WAIT` and the step is re-delayed to the earliest reset (BullMQ id keyed by the job
  version after each deferral); the reconciler re-enqueues stale INDEXING/ENRICHING.
- `contexts/search`: `HybridSearch` = semantic (HNSW on `embedding::halfvec(1024)`, iterative
  scan, `SEARCH_MIN_SIMILARITY`) + keyword (`simple` and Spanish tsvectors, glossary expansion) +
  terms (exact, then trigram `<%` for fuzzy part numbers) + titles/unindexed segments, each with
  the RBAC predicate inside SQL, fused with RRF (k = 60) in `domain/search.ts`, optional CPU
  rerank (`SEARCH_RERANK`). ml-worker down → `degraded: ['semantic']`, never an error.
- Vector columns are untyped `halfvec` with expression HNSW indexes (`::halfvec(1024)`), so Prisma
  sees no drift and wrong dimensions are rejected on insert.
- ml-worker (Python): `/v1/chunk`, `/v1/embed` (bge-m3, lazy load, serialized inference),
  `/v1/rerank` (bge-reranker-v2-m3, off unless `RERANKER_ENABLED=true`). Dev:
  `scripts/dev/ai-workers.sh` runs it and the bridge locally (:8001, :8091).
- Glossary auto-extension: `RefreshGlossary` rebuilds the `ALIAS` rows of `glossary_terms` from
  VERIFIED concepts after every enrichment and review (only single-token names/aliases, stop words
  and numbers excluded, max 6 per concept; `SEED` rows never touched; search cache 1 min).
- Grounding also requires every number in a quote to appear in the cited segments ("cinco voltios"
  for "doce voltios" is not grounded).
- Evaluation: `eval/golden/knowledge.v1.json` (hand-labelled). Grounding cases run in the unit
  suite (`grounding.golden.spec.ts`); `pnpm --filter @buscore/api eval:knowledge -- --base <url>
  --credentials ../../.dev/credentials.json --as owner` measures search hit@k/MRR, concept recall
  and shown-concepts grounding against a running API and writes `eval/reports/` (gates: grounding
  100 %, hit@5 ≥ 90 %, shown grounded ≥ 90 %, recall ≥ 60 %).
- Reranker on CPU: p50 2.8 s for 10 passages (`docs/phase3-benchmarks.md`), so only the fused top 10
  is reranked and `SEARCH_RERANK` stays off by default.
- Not yet: extraction quality eval across providers (§5.8 `--provider`), streamed Q&A over SSE.

Phase 4 foundation (diagrams, `contexts/visual`): `domain/bsg.ts` (BSG v1 Zod schema + structural
rules: unique ids, edges to existing nodes, no self-loops, increasing sequence, ≤ 40 nodes) and
`domain/renderers.ts` (deterministic Mermaid flowchart with level subgraphs, Graphviz DOT, WaveDrom
from the power sequence; labels escaped). `RequestSchematic` (reviewers only, idempotent per
session+kind) → BullMQ `schematic` → `GenerateSchematic` through the gateway (task SCHEMATIC,
prompt `schematic-extraction@v1`; origin OWNER only when the owner asks about the owner's lecture,
else MEMBER → OpenRouter `:free`); out of quota → `WAITING_QUOTA` + delayed retry; reconciler tick.
API: `POST/GET /api/v1/sessions/:id/schematics`, `GET /api/v1/schematics/:id` (read = session read
grant). Table `schematics` (one row per generation; versions/manual edits later).
Study visuals (same table/queue/lifecycle): kinds `MIND_MAP` (mindmap.v1 → Mermaid `mindmap`),
`DIAGNOSTIC_FLOW` (diagflow.v1: CHECK yes/no, ACTION next, RESULT; no cycles; → Mermaid
flowchart TD), `CLASS_TIMELINE` (timeline.v1, increasing sections; stored with `startMs/endMs`
class times) and `KEY_COMPONENTS` (components.v1, ≤ 8 most critical, `symbol` enum drawn by the
clients; only components whose `evidence` passes `groundEvidence` are kept, else FAILED). Domain:
`visual/domain/study-visuals.ts`; per-kind prompt/schema/post-processing in
`application/visual-specs.ts`; prompts `mind-map`, `diagnostic-flow`, `class-timeline`,
`key-components` (v1) and `schematic-extraction@v3` (v2 added `{{focus}}` and a clarity rule; v3
asks each node for `evidence`). BSG nodes carry optional `evidence` (segment range + verbatim
quote); `placeBsg` keeps it only when `groundEvidence` passes and adds the node's `startMs`
(else `evidence: null, startMs: null`); `storedBsg` reads older graphs as nodes without evidence.
`schematics.content` holds study content (served as one typed field per kind: `mindMap`,
`diagnosticFlow`, `timeline`, `components`; no polymorphic union, so generated clients decode it),
`schematics.focus` the part of the class (from a suggestion). AI suggestions: `POST /api/v1/sessions/:id/visual-suggestions` (reviewers; prompt
`visual-suggestions@v1`, 2–5 distinct kinds with title/reason/focus; table `visual_suggestions`,
BullMQ `visual-suggestions`, reconciled with schematics) and `GET …/visual-suggestions` (latest
run, readers). Concept map without AI: `GET /api/v1/sessions/:id/concept-map` (concepts mentioned
in the class's current transcripts + relations among them; students VERIFIED only, reviewers also
UNVERIFIED with `verified: false`). LLM output schemas: `contracts/ai/{bsg,mindmap,diagflow,
timeline,components,sim,visual-suggestions}.v1.schema.json`.
Topic simulation (`SIMULATION`, `domain/simulation.ts`, sim.v1, prompt `topic-simulation@v1`,
task SCHEMATIC): pieces (≤ 24, NODE_TYPES + optional `symbol`, role/notes/value, optional
`evidence`), links (EDGE_TYPES) and 2–20 steps (`active` pieces, `flows` ON/OFF/PULSE per link,
`readings`, line range; steps never start before the previous one). `timeSimulation` adds
`startMs/endMs` per step and keeps a piece's evidence only if `groundEvidence` passes (else
`evidence: null, startMs: null`; the piece stays). Served as `Schematic.simulation`.
`visual-suggestions@v2` can suggest it. Waiting/failed visuals and suggestion runs carry
`statusCode` (`AI_QUOTA_WAIT`, `TRANSCRIPT_NOT_READY`, `AI_NO_PROVIDER`, `AI_INVALID_OUTPUT`,
`NOT_GROUNDED`; column `status_code`); clients pick wording by code, `statusReason` is a log line.
Android ≤ the build before `enumUnknownDefaultCase` fails on unknown kinds: raise
`min_supported_version_code` before serving a new kind.

Phase 4 active recall (`contexts/study`): `domain/scheduling.ts` (ts-fsrs 6, MIT; a card's state is
always rebuilt by replaying its review logs in time order, so offline batches synced late or twice
give the same schedule) and `domain/cards.ts` (deterministic DEFINITION + CLOZE cards from VERIFIED
concepts and their grounded quotes; dedup key sha256(concept|type|folded front)). `GenerateCards`
runs when an AudioJob reaches COMPLETED/COMPLETED_PARTIAL (outbox `AudioJobStateChanged`) or on
`POST /api/v1/sessions/:id/cards` (reviewers): deterministic cards always, then QA cards through the
gateway (task ENRICHMENT: SYSTEM origin for the owner's lectures → claude-cli, MEMBER → OpenRouter
`:free`), kept only if their evidence passes `groundEvidence`; out of quota → retried at the reset.
API: `GET /api/v1/study/queue` (`study:use` scope inside SQL; due first, ≤ 20 new; `horizonHours`
for the Android cache), `POST /api/v1/study/reviews` (client UUIDv7 ids, idempotent; cards outside
the scope are reported in `rejected`, never fatal).

Phase 4 grounded Q&A and voice (`contexts/qa`, `contexts/voice`): `AskQuestion` = `HybridSearch`
(passages) → prompt `grounded-answer@v1` (task QA; VOICE_ANSWER for voice) → `decide()`: an answer
needs ≥ 1 citation to a real excerpt, otherwise EXCERPTS_ONLY; sessions whose category forbids
external AI are dropped from the prompt; no quota → ranked excerpts. `POST /api/v1/qa/ask`.
Voice: `LiveSpeechRecognizer` port + `AvraLiveRecognizer` (transcription context, `live:transcribe`
token `AVRA_LIVE_TOKEN_FILE`) → answer → `speakable()` pronunciation lexicon → ml-worker Piper TTS
(`/v1/tts`, CPU, Apache-2.0 voice `es_MX-claude-high`; Piper is GPL-3.0 and runs as a separate process)
→ WAV cached by content hash in `TTS_DIR`. `POST /api/v1/voice/ask` (raw audio ≤ 2 MB; 503
`LIVE_ENGINE_UNAVAILABLE` → client STT + `/qa/ask`), `POST /api/v1/voice/speak`,
`GET /api/v1/voice/audio/:id` (all need `voice:use`).

Photo analysis (case 8): `contexts/photos`, `POST /api/v1/photos/analyze` (multipart `photo`
JPEG/WebP ≤ 5 MB in memory, `depth` quick|detailed, `note`, `topicId`; needs `study:use`, and
read + study on the topic when linked). Magic bytes decide the type; `stripPhotoMetadata` removes
EXIF/GPS/XMP/ICC/comments without re-encoding; the photo is not stored unless
`PHOTO_ARCHIVE_DIR` is set. AI tasks `VISION` (detailed: claude-cli → openrouter; claude-cli only
for the OWNER origin) and `VISION_QUICK` (openrouter only); never local CPU vision. OpenRouter
uses `OPENROUTER_VISION_MODELS` (`:free`, default gemma-4-31b/26b; no strict json_schema on those
endpoints, so the router validates and repairs the JSON); claude-cli gets the image through the
bridge (`images` in `/v1/generate` → stream-json input, verified with Claude Code 2.1.332).
No provider → 503 `AI_UNAVAILABLE` with `Retry-After`. Prompt `prompts/photo-analysis/v1.md`,
schema `contracts/ai/photo-analysis.v1.schema.json`.
Human check (Turnstile, free): `CaptchaVerifier` port (identity) → `TurnstileCaptchaVerifier`
(siteverify, 10 s timeout; disabled while `TURNSTILE_SECRET_FILE` is empty; fails closed on any
error) behind `CaptchaGuard` on `POST /auth/sign-in` and `POST /auth/invites/:token/accept` for
web clients (`captchaToken` in the body; `client: 'mobile'` is not challenged, rate limit only).
`GET /api/v1/auth/config` returns `turnstileSiteKey` (null = off). Site key and secret must be set
together or the api refuses to start. `/files/*` and `/api/v1/events` are never challenged.
Passkeys (WebAuthn, identity): `@simplewebauthn/server` (MIT) behind the `WEBAUTHN` port
(`SimpleWebAuthn`; RP id/origin from `PUBLIC_BASE_URL`, so dev is `localhost`). Discoverable
credentials, `userVerification: 'required'` (Windows Hello, Touch ID, Android screen lock, security
keys), attestation `none`. Tables `passkeys` (public key, counter, ≤ 10 per user) and
`webauthn_challenges` (single use: consumed by `DELETE … RETURNING`, 5 min). Adding one needs the
password again: `POST /api/v1/me/passkeys/registration/options {password}` →
`POST /me/passkeys/registration {challengeId, response, name}`; `GET /me/passkeys`,
`DELETE /me/passkeys/:id`. Usernameless sign-in (no CAPTCHA, rate limited):
`POST /api/v1/auth/passkey/options` → `POST /auth/passkey {challengeId, response, client}` (same
`Session` as password sign-in). Every failure is `401 PASSKEY_INVALID`. Integration tests use a
software authenticator (`test/support/software-authenticator.ts`, real ES256 signatures).
Physical parts and 3D (visual): BSG nodes (`schematic-extraction@v4`), simulation pieces
(`topic-simulation@v2`) and key components (`key-components@v2`) carry nullable `symbol`
(COMPONENT_SYMBOLS) and `package` (COMPONENT_PACKAGES: TO_252, QFN, POLYMER_CAN, CHIP_CAPACITOR,
POWER_INDUCTOR, TEST_POINT, MODULE …); older rows read with nulls (`storedBsg`,
`storedSimulation`, `storedComponents`). `domain/parts-catalog.ts` (parts.v1) holds how each package
is built from boxes/cylinders/spheres/tori in mm, with named parts (es/en explanation, `inner`,
exploded offset), the printed-label spot and board pads; `packageFor` = named package → symbol
default → node-type default. `pnpm contracts:generate` writes `contracts/visual/parts.v1.json`
(+ schema); web and Android build the same 3D parts from it (no downloaded models).
Multi-audio classes (case 1): a class session has ordered audio assets (`audio_assets.position`,
`current_transcript_id` per asset; `class_sessions.current_transcript_id` is gone). The SQL view
`session_timeline(session_id, asset_id, position, transcript_id, offset_ms, duration_ms)` gives
each part's offset in the class (sum of the durations before it); every read that returns times
(search, concepts, measurements, cards via `study_cards.quote_transcript_id`, diagrams, the merged
transcript) adds `offset_ms`, so reordering never reindexes. Writes: `POST /api/v1/sessions`
(empty DRAFT class), tus metadata `sessionId` (append; owner or `content:write`,
`canChangeSession`), `PUT /api/v1/sessions/:id/assets/order {assetIds, version}` (409
`TIMELINE_CONFLICT`, 422 `TIMELINE_MISMATCH`), `DELETE /api/v1/sessions/:id/assets/:assetId` (409
`ASSET_BUSY` while its job runs). Each change writes outbox `SessionTimelineChanged` →
`requestMedia` (monotonic `media_requested`) → BullMQ `session-media` → `RebuildSessionMedia`
(one part: its own files; more: media-worker `POST /v1/concat` → `sessions/<id>/v<n>/`), applied
only if newer than `media_version`; SSE `session.timeline.updated` (`order` / `media`). Audio and
peaks endpoints serve the class audio (fallback: first prepared part). Removed parts keep their
files on disk (cleanup not automated yet).

Read-side rules: list/search queries filter by `accessScope(...)` inside SQL with
`shared-kernel/infrastructure/prisma/category-scope.sql.ts` (subtree: `path <@ granted.path`);
single-item reads check CASL and answer NOT_FOUND for hidden items. Media is only served through
authorized endpoints (`resolveMediaPath` keeps paths inside the media root).

Ingestion rules:
- Change AudioJob state only through `JobTransitions.move` (table check + conditional update on
  state/version + outbox event in one transaction). The table lives in
  `ingestion/domain/audio-job-state.ts`; its unit test covers the full matrix.
- Pipeline steps are enqueued from outbox events or by the sweeper/reconciler with deterministic
  BullMQ ids (`<step>.<jobId>.<attempt>`, no `:`); every step must be idempotent.
- **FIFO submission:** audio goes to the provider in upload order (`audio_jobs.created_at`, all
  owners: Avra has one GPU queue). `SubmitToTranscription` waits (re-check every
  `QUEUE_RECHECK_MS` via `submitLater`) while an older job is in `AWAITING_SUBMISSION`
  (UPLOADED, PREPARING, READY_FOR_TRANSCRIPTION, WAITING_TRANSCRIPTION_API, SUBMITTING); failed,
  cancelled and still-uploading jobs never hold the queue; a job that already sent bytes keeps
  going. The submit queue runs with concurrency 1. Self-rescheduling steps use `runSlot(delay)` ids
  so a re-enqueue from inside a run never collides with its own active id.
- **Progress:** Avra sends no progress webhook, so `TrackRemoteJob` polls every
  `REMOTE_PROGRESS_POLL_MS` (15 s) while TRANSCRIBING and 4× that while QUEUED, stores
  `remote_progress` and sends a progress-only SSE `audio-job.updated` (state = previousState) through
  the `JOB_PROGRESS_NOTIFIER` port. `shared-kernel/domain/job-progress.ts` maps state + provider
  progress to one 0..1 bar (transcription = 15–80 %). `SessionJob` (latestJob and each asset's job)
  exposes `progress`, `stageProgress`, `queueAhead` (older uploads still to be sent) and
  `remoteStatus`.
- Provider errors are classified in the adapter (`TranscriptionProviderError.category`) and turned
  into transitions by `ProviderFailures` (§6.6). Only rejected input fails permanently.
- Integration tests use fakes for Avra and the media-worker (`test/support/`), real Postgres
  (template DB per run) and real Valkey (unique queue prefix, cleaned up).

Identity rules: other contexts authorize with `buildAbility(principal, now)` / `accessScope(...)`
from `contexts/identity/application` (its public API) and filter SQL by the same scope. Content
subjects carry `categoryAncestorIds`, so a grant on a category covers its subtree. Never import
identity infrastructure. Roles and permissions are seeded by migration; add a permission with a
migration plus `domain/permission.ts`.

Other top-level folders: `prisma/` (schema, migrations incl. raw SQL for extensions/indexes,
`sql/` TypedSQL), `prompts/<id>/<version>.md` (versioned prompts), `workers/` (Go and Python
services), `contracts/` (generated `openapi.json`, `events/`, `ai/` JSON Schemas), `deploy/`
(compose files, secrets placeholders, scripts), `test/` (e2e, fake Avra, chaos).

### 3.3 Reliability patterns

- **Transactional outbox**: every state transition writes `outbox_events` in the same transaction;
  a relay (`FOR UPDATE SKIP LOCKED`) publishes to BullMQ and SSE.
- **Inbox**: Avra webhooks are stored in `inbox_messages` (unique `deliveryId`), answered 200, then
  processed asynchronously.
- **Deterministic BullMQ job ids** `<step>:<aggregateId>:<attempt>` + conditional updates
  (`WHERE state = … AND version = …`) → effectively-once processing.
- **`Idempotency-Key`** header on mutating endpoints (`idempotency_keys` table, 48 h).
- **Reconciler** every 5 min re-enqueues or polls stuck work.

---

## 4. Avra Integration (`transcription` context)

Avra = the owner's faster-whisper GPU service, `https://avra.juniorz.dev/`, code at `~/dev/avra`.
Read its code before changing the adapter (`apps/api/src/live`, `uploads`, `webhooks`,
`packages/shared/src/dto.ts`, `docs/api-uploads.md`, `docs/live-transcription.md`).

- **Base URL is config.** Co-located: `http://avra-api:3000` and `http://avra-tusd:8080/files/`
  over the external `ai-shared` network (D-1). Remote: `https://avra.juniorz.dev` (tus chunks
  ≤ 50 MB because of Cloudflare's free-plan body limit).
- **Auth:** `Authorization: Bearer avra_…`. Tokens `buscore-upload` (`jobs:upload`, webhook URL
  set) and `buscore-live` (`live:transcribe`), owned by an Avra user with UNLIMITED quota.
- **Submission = tus with persist-before-send:** `POST /files/` → `Location` (= Avra job id) →
  save `avra_job_id` + `avra_upload_url` → `HEAD` offset → `PATCH` 16 MB chunks. `HEAD` 404 → new
  attempt. Never use `POST /api/v1/jobs` (no idempotency key).
- **Results:** `GET /api/v1/jobs/{id}` (segments `{start,end,text,speaker?}` once `DONE`).
  Statuses `UPLOADING|QUEUED|TRANSCRIBING|DONE|FAILED`; error codes `QUOTA_EXCEEDED`,
  `INVALID_MEDIA`, `TRANSCRIPTION_FAILED`, `CANCELLED`.
- **Webhook:** `POST /api/webhooks/avra` (the URL stored on the `buscore-upload` token; Avra cannot
  edit it, so the path is fixed); verify `X-Avra-Signature`
  (`sha256=` HMAC of `<timestamp>.<raw body>`, key = hex SHA-256 of the token), reject timestamps
  older than 5 min, dedupe `X-Avra-Delivery`. The URL must not redirect.
- **Health:** `GET /api/health` (does not reflect the GPU worker; long `QUEUED` is normal).
- **Resilience:** network/5xx/503/quota/auth errors → `WAITING_TRANSCRIPTION_API`; Redis-backed
  circuit breaker (CLOSED/OPEN/HALF_OPEN, probe every 30 s); on recovery the resume sweeper
  re-enqueues waiting jobs oldest first in batches of 5. Error classification table: proposal §6.6.
- **Data lifecycle:** Avra deletes media and may purge transcripts → copy transcript on `DONE`;
  keep our own audio.
- **Live STT:** `POST /api/live/transcribe?language=es`, ≤ 2 MB, `503 LIVE_ENGINE_UNAVAILABLE`
  → client-side fallback.

AudioJob states (one transitions table in `ingestion/domain`; illegal transitions throw):
`UPLOADING, UPLOADED, PREPARING, READY_FOR_TRANSCRIPTION, SUBMITTING, WAITING_TRANSCRIPTION_API,
TRANSCRIBING_REMOTE, TRANSCRIPT_RECEIVED, INDEXING, ENRICHING, COMPLETED, COMPLETED_PARTIAL,
FAILED_PERMANENT, CANCELLED`.

---

## 5. AI Gateway (`ai-gateway` context) — Locked Setup

Other contexts inject only `STRUCTURED_GENERATOR` / `TEXT_GENERATOR`. `LlmRouter` implements both,
builds a candidate chain per request (`TaskClass`, `RequestOrigin`, category, deadline), and walks
it with per-provider breakers and quota ledgers (Valkey).

| Task | Route | Notes |
|---|---|---|
| `ENRICHMENT` | `claude-cli → openrouter` | Concepts, relations, measurements, cards |
| `SCHEMATIC` | `claude-cli → openrouter` | BSG JSON graph |
| `QA` | `openrouter → claude-cli (owner only)` | Streamed via SSE |
| `VOICE_ANSWER` | `openrouter` | Latency first |
| `UTILITY` | `openrouter` | Titles, short summaries |

Config: `LLM_PROVIDER=openrouter`, `LLM_FALLBACK_PROVIDER=claude-cli`, `LLM_ROUTE_<TASK>`,
`OPENROUTER_FREE_ONLY=true`, `OPENROUTER_ALLOW_PAID=false`, `CLAUDE_CLI_AUTH_MODE=subscription`,
`CLAUDE_CLI_ALLOWED_ORIGINS=OWNER,SYSTEM`, `CLAUDE_CLI_MODEL=sonnet`,
`CLAUDE_CLI_FALLBACK_MODEL=haiku`, `OPENCODE_ENABLED=false`, `OLLAMA_URL=` (empty = disabled).
Boot fails on any free-first violation.

**OpenRouter adapter:** `https://openrouter.ai/api/v1/chat/completions`, `models: [...]` with only
`:free` slugs, `response_format: { type: "json_schema", json_schema: { strict: true, … } }`,
`provider: { require_parameters: true, data_collection: "deny" }`. Assert the response `model`
ends in `:free`. Free limits: 20 req/min, 50 req/day (no credit purchase, D-19); quota via
`GET /api/v1/key`; 429 → `RATE_LIMITED`/`QUOTA_EXHAUSTED` from `X-RateLimit-*` headers; 402 →
alert. Keep `OPENROUTER_INTERACTIVE_RESERVE` for Q&A/voice.

**CLI bridge adapter → `llm-cli-bridge`:** `POST /v1/generate` with `X-Internal-Token` +
HMAC `X-Bridge-Signature`/`X-Bridge-Timestamp`. Caller picks `engine` + `profile` from enums only.
Bridge runs:

```
claude -p --output-format json --json-schema <schema> --model sonnet --fallback-model haiku \
  --system-prompt <prompt> --tools "" --restricted --strict-mcp-config \
  --permission-mode dontAsk --no-session-persistence   < prompt on stdin
```

Bridge rules: exec without shell; per-request empty tmpfs cwd; env allowlist (`PATH`, `HOME`,
`LANG`, `CLAUDE_CODE_OAUTH_TOKEN`); **refuses to start if `ANTHROPIC_API_KEY` or
`ANTHROPIC_AUTH_TOKEN` is set**; no profile may contain `--bare` or `--max-budget-usd` (tested);
timeouts with process-group kill; 2 MB stdout cap; concurrency 2; quota errors are terminal
(`QUOTA_EXHAUSTED`, never retried); health reports `authMode: subscription`.

**Output handling:** JSON Schema + Zod, one repair attempt, then next provider. Concepts must pass
the grounding check (evidence quote vs transcript segments). Every call writes `ai_runs`
(provider, model, prompt id/version, origin, fallback, tokens, cost).

**When everything is exhausted:** batch → re-delay to earliest `resetAt` (state unchanged);
interactive → ranked excerpts without generated text.

**Privacy:** `PrivacyFilter` redacts speaker names, emails, phones; honor
`categories.external_ai_allowed`; never send audio; log metadata only.

---

## 6. Data, Search, Deployment

- Core tables: proposal §7 (users, roles, access_grants, invites, refresh_tokens, categories,
  topics, class_sessions, audio_assets, audio_jobs, transcripts, transcript_segments,
  transcript_chunks, concepts, concept_relations, concept_mentions, schematics, study_cards,
  card_states, review_logs, apk_releases, ai_runs, outbox/inbox/idempotency). PKs are UUIDv7.
- Hybrid search: vector kNN + FTS (`simple` and Spanish) + trigram/terms, fused with RRF (k = 60),
  optional reranker; RBAC category filter **inside** each SQL sub-query.
- Electronics term normalization: part numbers, rails/signals (`PP3V3_S5`, `SLP_S3#`), SI
  quantities with Spanish/English number words.
- Compose (`deploy/compose.yml`): `postgres`, `valkey`, `api`, `tusd`, `web` image, `media-worker`,
  `ml-worker` (CPU, 8 threads, 6 GB), `llm-cli-bridge`, `cloudflared`, `backup` (dumps when the newest is
  older than 24 h, re-checks hourly: the host is the owner's workstation, not 24/7).
  Memory/PID limits on every service; healthchecks gate `cloudflared`. No published
  ports; hardened containers (read-only, `cap_drop: ALL`, `no-new-privileges`, uid 1000, pinned
  digests); networks `edge`, `internal` (no egress), `llm`, `llm-egress`, `ai-shared` (external).
- Production runs on the owner's workstation next to Avra: operate it only with
  `scripts/deploy/prod.sh up|down|status|logs|backup|backup-media|models` (runs
  `scripts/deploy/preflight.sh` first). Data volumes are external (`buscore_pg_data`, `_valkey_data`,
  `_uploads`, `_media`, `_apks`) so `down -v` cannot delete them. Never request the GPU, never
  publish ports, never reuse Avra's names/networks/volumes; Avra is reached by its public URL.
  Owner steps incl. Cloudflare: `docs/production-checklist.md`.
- APK distribution: verify package name and pinned signing-cert SHA-256; signed 5-minute download
  links; the keystore is never on the server.

---

## 7. Working Rules for Claude Code

- Read the relevant context module, the proposal section and (for Avra) `~/dev/avra` before
  editing. Do not assume Avra behavior.
- Keep changes inside the bounded context the task is about; add a port + adapter instead of
  reaching into another context's infrastructure.
- **SOLID** and **Boy Scout Rule**: improve what you touch, within scope; flag bigger refactors.
- Any API change: update Zod schemas, regenerate `contracts/openapi.json`, note it for web/mobile.
- New dependency? It must be free/open-source; state its license.
- Tests: unit tests for domain/use cases with in-memory fakes (`test/support/identity-fakes.ts`);
  `pnpm --filter @buscore/api test:int` for repositories/HTTP against Postgres (each run creates
  and drops its own `buscore_it_*` database; never reset or drop other databases); fake Avra for
  integration; contract snapshot tests for the bridge CLI output.
- Schema change: edit `prisma/schema.prisma`, add a migration folder (generate SQL with
  `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` against
  an up-to-date dev DB), then `pnpm test:int` (fails on schema/migration drift).
- Do not commit or push unless asked.
