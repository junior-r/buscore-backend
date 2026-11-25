#!/bin/sh
# Postgres dumps for a workstation that is not on 24/7 (runs inside the `backup` service).
#   backup.sh loop   service command: dump when the newest dump is older than BACKUP_EVERY_HOURS,
#                    check again every hour. A PC that was off catches up minutes after boot.
#   backup.sh now    on demand (scripts/deploy/prod.sh backup).
# Dumps are pg_dump custom format (restore with pg_restore); BACKUP_KEEP_DAYS are kept, never fewer
# than the 3 newest.
set -eu
EVERY_MIN=$(( ${BACKUP_EVERY_HOURS:-24} * 60 ))
KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}

dump() {
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  f="/backups/buscore-$stamp.dump"
  if PGPASSWORD="$(cat /run/secrets/postgres_password)" pg_dump -h postgres -U buscore -d buscore -Fc -f "$f.part"; then
    mv "$f.part" "$f"
    echo "backup ok: $(basename "$f")"
  else
    rm -f "$f.part"
    echo "backup FAILED at $stamp" >&2
    return 1
  fi
  # Retention: older than KEEP_DAYS, but always keep the 3 newest.
  ls -1t /backups/buscore-*.dump 2>/dev/null | tail -n +4 | while read -r old; do
    if [ -n "$(find "$old" -mtime +"$KEEP_DAYS")" ]; then rm -f "$old"; fi
  done
}

due() {
  newest=$(ls -1t /backups/buscore-*.dump 2>/dev/null | head -1)
  [ -z "$newest" ] || [ -n "$(find "$newest" -mmin +"$EVERY_MIN")" ]
}

case "${1:-loop}" in
  now) dump ;;
  loop)
    while true; do
      if due; then dump || true; fi
      sleep 3600
    done
    ;;
  *) echo "usage: backup.sh [loop|now]" >&2; exit 2 ;;
esac
