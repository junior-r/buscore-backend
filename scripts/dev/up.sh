#!/usr/bin/env bash
# Local backend for development/QA, idempotent: Postgres, Valkey, tusd, media-worker, migrations,
# dev accounts + demo catalog, API on :3010 (with queue workers).
#   scripts/dev/up.sh        start (or restart) everything
#   scripts/dev/down.sh      stop the API (add --all to stop Postgres/Valkey too; data is kept)
# State lives in .dev/ (git-ignored): dev JWT key, QA credentials, API log and pid.
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$PWD; DEV=$ROOT/.dev; PORT=${API_PORT:-3010}
mkdir -p "$DEV" && chmod 700 "$DEV"

export NODE_ENV=development
export PORT
export DATABASE_URL=postgresql://buscore:buscore-dev@127.0.0.1:5433/buscore   # dev-only, see deploy/compose.dev.yml
export JWT_PRIVATE_KEY_FILE=$DEV/jwt_private_key.pem
export DEV_CREDENTIALS_FILE=$DEV/credentials.json
export INTERNAL_TOKEN_FILE=$DEV/internal_token
export VALKEY_URL=redis://127.0.0.1:6380
export MEDIA_WORKER_URL=http://127.0.0.1:8081
export MEDIA_DIR=$DEV/data/media
export DEV_UPLOAD_DIR=$DEV/data/uploads
export APK_DIR=$DEV/data/apks
export TTS_DIR=$DEV/data/tts
if [ -s deploy/secrets/avra_live_token.txt ]; then export AVRA_LIVE_TOKEN_FILE=$ROOT/deploy/secrets/avra_live_token.txt; fi
export DOWNLOAD_LINK_SECRET_FILE=$DEV/download_link_secret
# Pinned APK signing certificate for local publishing (dev.sh writes it from the mobile dev keystore).
if [ -z "${APK_SIGNING_CERT_SHA256:-}" ] && [ -s "$DEV/apk_signing_cert_sha256" ]; then
  export APK_SIGNING_CERT_SHA256=$(cat "$DEV/apk_signing_cert_sha256")
fi
# Real Avra when the owner's token file exists (deploy/secrets, git-ignored). Its webhook points
# at the public URL, which does not reach a dev machine: poll Avra every 15 s instead.
if [ -s deploy/secrets/avra_upload_token.txt ]; then export AVRA_UPLOAD_TOKEN_FILE=$ROOT/deploy/secrets/avra_upload_token.txt; fi
export REMOTE_POLL_AFTER_MS=${REMOTE_POLL_AFTER_MS:-15000}
# Phase 3: local ml-worker and llm-cli-bridge (scripts/dev/ai-workers.sh); OpenRouter :free only
# when the owner's key file exists. Without them search/enrichment degrade, they never fail.
export ML_WORKER_URL=http://127.0.0.1:8001
export LLM_CLI_BRIDGE_URL=http://127.0.0.1:8091
if [ -s deploy/secrets/openrouter_api_key.txt ]; then export OPENROUTER_API_KEY_FILE=$ROOT/deploy/secrets/openrouter_api_key.txt; fi
export OPENROUTER_MODELS=${OPENROUTER_MODELS:-baidu/ernie-5.5-flash-preview:free,inclusionai/ling-3.2-flash:free,nvidia/nemotron-3.5-super-vl:free}

mkdir -p "$DEV/data/uploads" "$DEV/data/media" "$DEV/data/apks" "$DEV/data/tts"
if [ ! -s "$DOWNLOAD_LINK_SECRET_FILE" ]; then (umask 077; openssl rand -hex 32 > "$DOWNLOAD_LINK_SECRET_FILE"); fi
if [ ! -s "$INTERNAL_TOKEN_FILE" ]; then (umask 077; openssl rand -hex 32 > "$INTERNAL_TOKEN_FILE"); fi
if [ ! -s "$JWT_PRIVATE_KEY_FILE" ]; then
  echo "› dev JWT key (stable across restarts, dev only)"
  (umask 077; openssl genpkey -algorithm ed25519 -out "$JWT_PRIVATE_KEY_FILE" 2>/dev/null)
fi

echo "› Postgres, Valkey, tusd (:8085), media-worker (:8081)"
docker compose -f deploy/compose.dev.yml up -d --wait --build postgres valkey tusd media-worker >/dev/null

echo "› dependencies + build"
pnpm install --frozen-lockfile >/dev/null
pnpm --filter @buscore/api build >/dev/null

echo "› migrations"
pnpm --filter @buscore/api db:migrate >/dev/null

echo "› dev accounts"
pnpm --silent --filter @buscore/api dev:seed

"$ROOT/scripts/dev/down.sh" >/dev/null
echo "› AI workers"
"$ROOT/scripts/dev/ai-workers.sh" up
if ss -ltn | grep -q ":$PORT\b"; then
  echo "✗ port $PORT is used by another program (not started by this script). Free it or set API_PORT." >&2
  exit 1
fi

echo "› API on :$PORT (watch mode, log: .dev/api.log)"
# setsid: own process group, so down.sh stops nest + node together.
setsid pnpm --filter @buscore/api dev > "$DEV/api.log" 2>&1 < /dev/null &
echo $! > "$DEV/api.pid"
for _ in $(seq 90); do
  curl -sf "http://localhost:$PORT/api/health" >/dev/null && { echo "✓ API ready: http://localhost:$PORT/api/health"; exit 0; }
  sleep 1
done
echo "✗ API did not start; last log lines:" >&2; tail -20 "$DEV/api.log" >&2; exit 1
