#!/usr/bin/env bash
# Local Phase 3 workers for development/QA (outside Docker, like the API):
#   ml-worker       :8001  CPU only (CUDA hidden), bge-m3 from the local Hugging Face cache
#   llm-cli-bridge  :8091  Claude Code with the owner's subscription token (never an API key)
# Each one starts only when its prerequisites exist; otherwise the API degrades on its own
# (search without the vector branch / enrichment through OpenRouter :free or waiting).
#   scripts/dev/ai-workers.sh up | down
set -uo pipefail
cd "$(dirname "$0")/../.."
ROOT=$PWD; DEV=$ROOT/.dev
mkdir -p "$DEV"

stop() {
  for name in ml-worker llm-cli-bridge; do
    local pid_file=$DEV/$name.pid
    [ -s "$pid_file" ] || continue
    kill -- "-$(cat "$pid_file")" 2>/dev/null && echo "$name stopped"
    rm -f "$pid_file"
  done
}

start_ml() {
  local venv=workers/ml-worker/.venv
  if [ ! -x "$venv/bin/uvicorn" ] || ! "$venv/bin/python" -c 'import torch, sentence_transformers' 2>/dev/null; then
    echo "  ml-worker: skipped (run: cd workers/ml-worker && uv sync --extra ml)"; return
  fi
  (cd workers/ml-worker && CUDA_VISIBLE_DEVICES="" HF_HUB_OFFLINE=1 TTS_VOICE_DIR="$ROOT/workers/ml-worker/.models/piper" INTERNAL_TOKEN_FILE=$DEV/internal_token TORCH_THREADS=8 \
     setsid .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8001 > "$DEV/ml-worker.log" 2>&1 < /dev/null &
   echo $! > "$DEV/ml-worker.pid")
  for _ in $(seq 30); do curl -sf http://127.0.0.1:8001/healthz >/dev/null && { echo "  ml-worker: up :8001 (model loads on first use)"; return; }; sleep 1; done
  echo "  ml-worker: did not start (see .dev/ml-worker.log)"
}

start_bridge() {
  local token=deploy/secrets/claude_oauth_token.txt
  if [ ! -s "$token" ] || ! command -v claude >/dev/null; then
    echo "  llm-cli-bridge: skipped (needs deploy/secrets/claude_oauth_token.txt from \`claude setup-token\` and the claude CLI)"; return
  fi
  (cd workers && go build -o "$DEV/llm-cli-bridge" ./llm-cli-bridge) || { echo "  llm-cli-bridge: build failed"; return; }
  mkdir -p "$DEV/bridge-home" && chmod 700 "$DEV/bridge-home"
  # Clean environment: no ANTHROPIC_* can leak in (the bridge would refuse to start anyway).
  env -i PATH="$(dirname "$(command -v claude)"):/usr/bin:/bin" HOME="$DEV/bridge-home" LANG=C.UTF-8 \
    CLAUDE_CLI_AUTH_MODE=subscription INTERNAL_TOKEN_FILE="$DEV/internal_token" CLAUDE_CODE_OAUTH_TOKEN_FILE="$ROOT/$token" \
    LISTEN_ADDR=127.0.0.1:8091 setsid "$DEV/llm-cli-bridge" > "$DEV/llm-cli-bridge.log" 2>&1 < /dev/null &
  echo $! > "$DEV/llm-cli-bridge.pid"
  for _ in $(seq 20); do curl -sf http://127.0.0.1:8091/healthz >/dev/null && { echo "  llm-cli-bridge: up :8091 ($(curl -s http://127.0.0.1:8091/healthz | sed -E 's/.*"claudeVersion":"([^"]*)".*/\1/'))"; return; }; sleep 0.5; done
  echo "  llm-cli-bridge: did not start (see .dev/llm-cli-bridge.log)"
}

case "${1:-up}" in
  up) stop >/dev/null; start_ml; start_bridge ;;
  down) stop ;;
esac
