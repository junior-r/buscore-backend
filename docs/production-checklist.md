# Production checklist (first deploy)

Owner-only steps, in order. Nothing here costs money (D-24). `scripts/deploy/preflight.sh` checks
everything that can be checked locally without reading secret values; run it before every
`docker compose up`.

## 1. Host

- Docker Engine with Compose v2; the host user that owns `deploy/` is **uid 1000** (all writers
  in the stack run as 1000; secrets are mode 600).
- `mkdir -m 700 deploy/backups` (the backup job refuses to start if it is missing).

## 2. Secrets (`deploy/secrets/`, see `secrets/README.md`)

1. `chmod 700 deploy/secrets`.
2. Create every file in the README table. Generate the random ones with `openssl`; never reuse dev
   values from `.dev/`.
3. `chmod 600 deploy/secrets/*.txt deploy/secrets/*.pem` — including `claude_oauth_token.txt`.
4. Claude account: **extra usage disabled** (settings → usage). The token comes from
   `claude setup-token`; never an `ANTHROPIC_API_KEY`.
5. OpenRouter key: credit limit $0, no purchased credits (D-19).

## 3. Settings (`deploy/.env`)

1. `cp deploy/.env.example deploy/.env`.
2. `APK_SIGNING_CERT_SHA256`: SHA-256 of the **release** keystore cert
   (`keytool -list -v -keystore <release.jks> -alias <alias> | grep SHA256`). Never the throwaway
   cert from `mobile/.dev/`. Empty keeps APK publishing disabled.
3. Re-check the `:free` model list: `scripts/spike/openrouter-free-check.sh`.
4. Optional: `CLAUDE_CLI_MONTHLY_BUDGET_USD` > 0 as a capacity guard (0 is safe only while extra
   usage stays disabled).

## 4. Cloudflare Tunnel (owner does this in the dashboard; Claude never changes Cloudflare)

1. Zero Trust → Networks → Tunnels → **Create a tunnel** → Cloudflared → name `buscore`.
2. Copy the token from the install command into `deploy/secrets/cloudflared_token.txt`
   (only the token, no `cloudflared service install` text), `chmod 600`.
3. **Public hostnames** (dashboard-created tunnels are remotely managed, so these routes win over
   `deploy/cloudflared/config.yml`, which mirrors them). Add, in this order:

   | Hostname | Path | Service |
   |---|---|---|
   | `buscore.juniorz.dev` | `^/api/` | `http://api:3000` |
   | `buscore.juniorz.dev` | `^/files/` | `http://tusd:8080` |
   | `buscore.juniorz.dev` | *(empty)* | `http://web:3000` |

   Never route `/internal/*` (tusd hooks) or any worker.
4. SSL/TLS → mode **Full**; Edge certificates → **Always Use HTTPS** on.
5. Do **not** enable Bot Fight Mode, Rocket Loader or caching rules on `/api/*` or `/files/*`
   (they break the Android client, tus and SSE). Free plan body limit is 100 MB: tus chunks are
   8–16 MB, APK uploads go through `/api` (keep releases < 100 MB).
6. After `up`, `https://buscore.juniorz.dev/api/health` must answer `{"status":"ok"}`.

## 5. Avra

- Avra's own tunnel must be up: `curl -s -o /dev/null -w '%{http_code}' https://avra.juniorz.dev/api/health`
  (Cloudflare error 1033 = Avra's tunnel is down).
- Upload token webhook URL, exactly: `https://buscore.juniorz.dev/api/webhooks/avra`.
- While Avra is unreachable, jobs wait in `WAITING_TRANSCRIPTION_API` and resume by themselves.

## 6. Start

```bash
scripts/deploy/preflight.sh
docker compose -f deploy/compose.yml --profile setup run --rm ml-models   # once: models + Piper voice
docker compose -f deploy/compose.yml up -d --build postgres valkey
docker compose -f deploy/compose.yml run --rm api node_modules/.bin/prisma migrate deploy
docker compose -f deploy/compose.yml run --rm -it -e OWNER_EMAIL=<you> api node dist/scripts/bootstrap-owner.js
docker compose -f deploy/compose.yml up -d --build
```

`cloudflared` starts only after `api` and `web` are healthy.

## 7. Backups

- Nightly (host crontab, as uid 1000):
  `30 3 * * * cd <repo>/backend && docker compose -f deploy/compose.yml --profile ops run --rm backup`
- Keep a copy off the host (dumps are not encrypted: store them somewhere private).
- Restore drill: `pg_restore --clean --if-exists -d buscore <dump>` inside the postgres container.
- Audio (`media` volume) and APKs (`apks` volume) are not in the dump: back them up with
  `docker run --rm -v buscore_media:/v:ro -v "$PWD/deploy/backups:/b" alpine tar czf /b/media.tgz -C /v .`

## Verified on 2026-11-24

The hardened stack (read-only roots, `cap_drop: ALL`, uid 1000, limits) was started in an
isolated project with throwaway secrets: all services healthy; tusd → hook → api → media-worker →
`WAITING_TRANSCRIPTION_API` end to end; `internal` has no egress; `llm-cli-bridge` reports CLI
2.1.331; backup dump restorable (72 tables). Found and fixed: root-owned named volumes
(`volume-init`), valkey refusing to drop privileges under `cap_drop: ALL` (runs as 999), and
cloudflared (uid 65532) unable to read a mode-600 secret (runs as 1000).
