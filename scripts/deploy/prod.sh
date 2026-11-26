#!/usr/bin/env bash
# BusCore production on the owner's workstation (next to Avra). Usage:
#   scripts/deploy/prod.sh up            preflight, volumes, images, migrations, start everything
#   scripts/deploy/prod.sh down          stop and remove containers (data volumes are never removed)
#   scripts/deploy/prod.sh status        containers, local/public health, Avra, last backup
#   scripts/deploy/prod.sh logs [svc]    follow logs
#   scripts/deploy/prod.sh backup        Postgres dump now (deploy/backups/)
#   scripts/deploy/prod.sh backup-media  tar of audio + APK volumes into deploy/backups/
#   scripts/deploy/prod.sh models        one-time download of embeddings, reranker and Piper voice
# After `up`, `restart: unless-stopped` brings the stack back on every boot (like Avra); `down`
# keeps it stopped until the next `up`. Never touches Avra's containers, networks or volumes.
set -euo pipefail
cd "$(dirname "$0")/../.."
BACKEND=$PWD
COMPOSE=(docker compose -f deploy/compose.yml)
DATA_VOLUMES=(buscore_pg_data buscore_valkey_data buscore_uploads buscore_media buscore_apks)
WEB_REPO=${WEB_REPO:-$BACKEND/../web}
PUBLIC_URL=$(grep -E '^PUBLIC_BASE_URL=' deploy/.env 2>/dev/null | cut -d= -f2- || true)
AVRA_URL=$(grep -E '^AVRA_BASE_URL=' deploy/.env 2>/dev/null | cut -d= -f2- || true)
WEB_IMAGE=$(grep -E '^BUSCORE_WEB_IMAGE=' deploy/.env 2>/dev/null | cut -d= -f2- || true)
WEB_IMAGE=${WEB_IMAGE:-buscore-web:local}

say() { printf '› %s\n' "$*"; }
http_code() { curl -s -o /dev/null -m 8 -w '%{http_code}' "$1" 2>/dev/null || true; }

up() {
  scripts/deploy/preflight.sh || { echo "Preflight failed: fix the FAIL lines above first." >&2; exit 1; }
  for v in "${DATA_VOLUMES[@]}"; do
    docker volume inspect "$v" >/dev/null 2>&1 || { say "creating data volume $v"; docker volume create "$v" >/dev/null; }
  done
  if [ -d "$WEB_REPO" ]; then
    say "building web image $WEB_IMAGE from $WEB_REPO"
    docker build -q -t "$WEB_IMAGE" "$WEB_REPO" >/dev/null
  elif ! docker image inspect "$WEB_IMAGE" >/dev/null 2>&1; then
    echo "No web image $WEB_IMAGE and no web repo at $WEB_REPO (set WEB_REPO=...)." >&2; exit 1
  fi
  say "building backend images"
  "${COMPOSE[@]}" build -q
  "${COMPOSE[@]}" up -d --wait postgres valkey
  say "applying database migrations"
  "${COMPOSE[@]}" run --rm -T api node_modules/.bin/prisma migrate deploy
  say "starting the stack"
  "${COMPOSE[@]}" up -d --wait --remove-orphans
  status
}

down() {
  # No -v: data lives in external volumes and caches are cheap to keep.
  "${COMPOSE[@]}" down --remove-orphans
}

status() {
  "${COMPOSE[@]}" ps --format 'table {{.Service}}\t{{.Status}}'
  local local_health
  local_health=$("${COMPOSE[@]}" exec -T api node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>console.log(r.status),()=>console.log('down'))" 2>/dev/null || echo down)
  echo "api (inside):      $local_health"
  [ -n "$PUBLIC_URL" ] && echo "public (tunnel):   $(http_code "$PUBLIC_URL/api/health")  $PUBLIC_URL"
  if [ -n "$AVRA_URL" ]; then
    local a
    a=$(http_code "$AVRA_URL/api/health")
    echo "Avra:              $a  $AVRA_URL$([ "$a" = 200 ] || echo '  (down: jobs wait in WAITING_TRANSCRIPTION_API and resume by themselves)')"
  fi
  local newest
  newest=$(ls -1t deploy/backups/buscore-*.dump 2>/dev/null | head -1 || true)
  if [ -n "$newest" ]; then
    echo "last backup:       $(basename "$newest") ($(( ($(date +%s) - $(stat -c %Y "$newest")) / 3600 )) h ago)"
  else
    echo "last backup:       none yet"
  fi
}

case "${1:-status}" in
  up) up ;;
  down) down ;;
  restart) down; up ;;
  status) status ;;
  logs) shift; "${COMPOSE[@]}" logs -f --tail 100 "$@" ;;
  backup) "${COMPOSE[@]}" exec -T backup /usr/local/bin/backup.sh now ;;
  backup-media)
    stamp=$(date -u +%Y%m%dT%H%M%SZ)
    # Opus audio and APKs are already compressed: plain tar. Read-only mounts, uid 1000, no network.
    docker run --rm --user 1000:1000 --network none --read-only --cap-drop ALL \
      -v buscore_media:/data/media:ro -v buscore_apks:/data/apks:ro -v "$BACKEND/deploy/backups:/backups" \
      alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f \
      tar -cf "/backups/media-$stamp.tar" -C /data media apks
    echo "backup ok: media-$stamp.tar"
    ;;
  models) "${COMPOSE[@]}" --profile setup run --rm ml-models ;;
  *) sed -n '2,10p' "$0"; exit 2 ;;
esac
