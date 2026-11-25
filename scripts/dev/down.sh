#!/usr/bin/env bash
# Stops the API started by scripts/dev/up.sh. --all also stops Postgres/Valkey (volumes are kept).
set -uo pipefail
cd "$(dirname "$0")/../.."
PID_FILE=.dev/api.pid
if [ -s "$PID_FILE" ]; then
  PID=$(cat "$PID_FILE")
  kill -- "-$PID" 2>/dev/null && echo "API stopped"
  for _ in $(seq 10); do kill -0 -- "-$PID" 2>/dev/null || break; sleep 0.5; done
  kill -9 -- "-$PID" 2>/dev/null
  rm -f "$PID_FILE"
fi
"$(dirname "$0")/ai-workers.sh" down
if [ "${1:-}" = "--all" ]; then docker compose -f deploy/compose.dev.yml stop >/dev/null && echo "Postgres/Valkey stopped (data kept)"; fi
exit 0
