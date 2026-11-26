#!/usr/bin/env bash
# Production preflight for deploy/compose.yml. Run on the host before `docker compose up`:
#   scripts/deploy/preflight.sh
# It never prints or reads secret values: it checks that each secret file exists, is non-empty and
# private (mode 600/400, owned by you), and that deploy/.env keeps the locked free-first setup.
# Exit code 1 when any check FAILs; WARNs are manual items to confirm.
set -uo pipefail
cd "$(dirname "$0")/../../deploy"

fails=0
warns=0
ok() { printf '  ok    %s\n' "$1"; }
warn() { printf '  WARN  %s\n' "$1"; warns=$((warns + 1)); }
fail() { printf '  FAIL  %s\n' "$1"; fails=$((fails + 1)); }

echo "Secrets (deploy/secrets):"
dir_mode=$(stat -c '%a' secrets 2>/dev/null || echo missing)
[ "$dir_mode" = 700 ] && ok "secrets/ is 700" || fail "secrets/ mode is $dir_mode (want 700: chmod 700 deploy/secrets)"
for f in postgres_password.txt database_url.txt internal_token.txt avra_upload_token.txt avra_live_token.txt \
  openrouter_api_key.txt jwt_private_key.pem download_link_secret.txt claude_oauth_token.txt cloudflared_token.txt \
  turnstile_secret.txt; do
  p="secrets/$f"
  if [ ! -e "$p" ]; then fail "$f missing (see secrets/README.md)"; continue; fi
  # Turnstile may be off (empty secret); the api checks it pairs with TURNSTILE_SITE_KEY.
  if [ "$f" = turnstile_secret.txt ] && [ ! -s "$p" ]; then warn "turnstile_secret.txt is empty: CAPTCHA disabled"; continue; fi
  [ -s "$p" ] || { fail "$f is empty"; continue; }
  mode=$(stat -c '%a' "$p")
  owner=$(stat -c '%u' "$p")
  if [ "$mode" != 600 ] && [ "$mode" != 400 ]; then
    fail "$f mode $mode (want 600: chmod 600 deploy/secrets/$f)"
  elif [ "$owner" != "$(id -u)" ]; then
    warn "$f owned by uid $owner, not you"
  else
    ok "$f present, mode $mode"
  fi
done

echo "Settings (deploy/.env):"
if [ ! -f .env ]; then
  fail ".env missing (cp deploy/.env.example deploy/.env)"
else
  val() { grep -E "^$1=" .env | tail -1 | cut -d= -f2-; }
  expect() { [ "$(val "$1")" = "$2" ] && ok "$1=$2" || fail "$1 must be $2 (free-first, D-24)"; }
  expect OPENROUTER_FREE_ONLY true
  expect OPENROUTER_ALLOW_PAID false
  expect OPENROUTER_DATA_COLLECTION deny
  expect CLAUDE_CLI_AUTH_MODE subscription
  expect OPENCODE_ENABLED false
  models=$(val OPENROUTER_MODELS)
  paid=$(tr ',' '\n' <<<"$models" | grep -v ':free$' | grep -v '^$' || true)
  [ -z "$paid" ] && [ -n "$models" ] && ok "OPENROUTER_MODELS are all :free" || fail "OPENROUTER_MODELS has non-:free slugs: ${paid:-<empty list>}"
  grep -qE '^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_BASE_URL)=' .env &&
    fail ".env sets an ANTHROPIC_* variable (never: subscription only, D-22)" || ok "no ANTHROPIC_* variables"
  grep -qE '^(DATABASE_URL|NODE_ENV)=' .env && fail ".env sets DATABASE_URL/NODE_ENV (compose sets them; use the secret file)" || ok "no dev-only overrides"
  [[ "$(val PUBLIC_BASE_URL)" == https://* ]] && ok "PUBLIC_BASE_URL is https" || fail "PUBLIC_BASE_URL must be https://"
  [ -n "$(val APK_SIGNING_CERT_SHA256)" ] && ok "APK_SIGNING_CERT_SHA256 pinned" ||
    warn "APK_SIGNING_CERT_SHA256 empty: APK publishing stays disabled until you pin the RELEASE keystore cert"
  [ "$(val CLAUDE_CLI_MONTHLY_BUDGET_USD)" = 0 ] &&
    warn "CLAUDE_CLI_MONTHLY_BUDGET_USD=0 (capacity guard off): fine only while extra usage is DISABLED in the Claude account"
fi

echo "Backups:"
if [ -d backups ] && [ "$(stat -c '%u' backups)" = "$(id -u)" ]; then ok "deploy/backups exists and is yours"
else fail "create the dump dir first: mkdir -m 700 deploy/backups (the backup service needs it)"; fi

echo "Workstation coexistence (Avra on the same PC):"
if grep -qiE 'driver: *nvidia|gpus:|capabilities: *\[gpu\]|runtime: *nvidia' compose.yml; then
  fail "compose.yml requests a GPU: the RTX belongs to Avra (BusCore reserves 0 GB VRAM)"
else ok "no service requests the GPU"; fi
grep -q 'CUDA_VISIBLE_DEVICES: ""' compose.yml && grep -q 'NVIDIA_VISIBLE_DEVICES: void' compose.yml &&
  ok "ml-worker pinned to CPU" || fail "ml-worker must keep CUDA_VISIBLE_DEVICES=\"\" and NVIDIA_VISIBLE_DEVICES=void"
grep -qE '^name: buscore$' compose.yml && ok "own compose project (buscore_*), never avra_*" || fail "compose project name must be buscore"
[ -x backup/backup.sh ] && ok "backup script present" || fail "deploy/backup/backup.sh missing or not executable"
for v in buscore_pg_data buscore_valkey_data buscore_uploads buscore_media buscore_apks; do
  docker volume inspect "$v" >/dev/null 2>&1 || { warn "data volume $v not created yet (prod.sh up creates it)"; break; }
done

echo "Tunnel and compose:"
grep -q 'hostname: buscore.juniorz.dev' cloudflared/config.yml && ok "tunnel ingress for buscore.juniorz.dev" || warn "tunnel hostname differs from buscore.juniorz.dev"
grep -qE '^\s+ports:' compose.yml && fail "compose.yml publishes ports (the tunnel must be the only ingress)" || ok "no published ports"
if [ -f .env ] && docker compose -f compose.yml config --quiet 2>/dev/null; then ok "docker compose config is valid"; else fail "docker compose config failed (run it to see why)"; fi

if git -C .. rev-parse --git-dir >/dev/null 2>&1; then
  tracked=$(git -C .. ls-files deploy/secrets deploy/.env | grep -vE 'deploy/secrets/(README.md|\.gitignore)$' || true)
  [ -z "$tracked" ] && ok "no secrets tracked by git" || fail "git tracks secret files: $tracked"
fi

echo
echo "Manual (cannot be checked from here): extra usage DISABLED in the Claude account; OpenRouter key"
echo "credit limit \$0 and no purchased credits; Avra tokens' webhook URL is"
echo "https://buscore.juniorz.dev/api/webhooks/avra; the APK pin is the RELEASE cert, not .dev/."
echo "Result: $fails failed, $warns warnings."
[ "$fails" -eq 0 ]
