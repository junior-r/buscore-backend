# buscore-backend

NestJS API, Go/Python workers, contracts and Docker Compose deployment for BusCore.
Rules for humans and agents: `CLAUDE.md`. Phase 0 spike: `docs/phase0-spike.md`.

## Layout

```
apps/api/            NestJS 11 API (hexagonal bounded contexts in src/contexts)
workers/             Go module: media-worker, llm-cli-bridge; Python ml-worker (CPU only)
contracts/           Generated OpenAPI 3.1 + JSON Schemas; CONVENTIONS.md
deploy/              compose.yml (prod), compose.dev.yml, .env.example, secrets/ (git-ignored)
scripts/spike/       Free-tier verification scripts
```

## Development

Quick path: `scripts/dev/up.sh` (Postgres, Valkey, tusd :8085, media-worker :8081, migrations,
QA accounts + demo topic in `.dev/credentials.json`, API :3010 with queue workers);
`scripts/dev/down.sh [--all]` stops it. With `deploy/secrets/avra_upload_token.txt` present, uploads
go to the real Avra (polled every 15 s, since its webhook targets the public URL).

```bash
pnpm install
docker compose -f deploy/compose.dev.yml up -d postgres valkey   # Postgres 17 + pgvector, Valkey 8
export DATABASE_URL=postgresql://buscore:buscore-dev@127.0.0.1:5433/buscore   # dev only
pnpm --filter @buscore/api db:migrate                   # apply Prisma migrations
pnpm --filter @buscore/api build
OWNER_EMAIL=you@example.com OWNER_DISPLAY_NAME="You" pnpm --filter @buscore/api owner:bootstrap   # once; hidden prompt
pnpm --filter @buscore/api dev                          # http://localhost:3010/api/health
pnpm check                                              # typecheck + layer rules + unit tests
pnpm --filter @buscore/api test:int                     # Postgres + Valkey integration tests (temp DBs, fake Avra)
pnpm contracts:generate                                 # contracts/openapi.json

(cd workers && go test ./...)
(cd workers/ml-worker && uv run pytest -q)
```

Tools: Node 24 LTS, pnpm 11, Go 1.26+, uv, Docker. All free.

## Production (first deploy)

```bash
openssl genpkey -algorithm ed25519 -out deploy/secrets/jwt_private_key.pem && chmod 600 deploy/secrets/jwt_private_key.pem
docker compose -f deploy/compose.yml run --rm api node_modules/.bin/prisma migrate deploy
docker compose -f deploy/compose.yml run --rm -it -e OWNER_EMAIL=you@example.com api node dist/scripts/bootstrap-owner.js
```
