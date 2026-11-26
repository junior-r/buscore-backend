# Production checklist (workstation-hosted, next to Avra)

BusCore production runs on the owner's workstation (i9, RTX 4070, 32 GB) on the same Docker
engine as Avra, and is public only through Cloudflare Tunnel at `buscore.juniorz.dev`. It follows
Avra's operating style: one compose project, `restart: unless-stopped` (back on every boot), tunnel
routes in the Cloudflare dashboard. Nothing here costs money (D-24).

Day-to-day (from `~/dev/bus-core`; the backend equivalent is `scripts/deploy/prod.sh`):

```bash
./prod.sh up        # preflight → data volumes → web + backend images → migrations → start
./prod.sh status    # containers, api health, public URL, Avra, last backup
./prod.sh down      # stop (data volumes are never removed); stays off after reboot until `up`
./prod.sh logs api  # follow one service
./prod.sh backup    # Postgres dump now          ./prod.sh backup-media   # audio + APK tar
```

## Coexistence with Avra

| Resource | Avra | BusCore |
|---|---|---|
| Compose project, containers, networks | `avra`, `avra-*-1`, `avra_default` | `buscore`, `buscore-*-1`, `buscore_edge/internal/llm/llm-egress` |
| Volumes | `avra_*` | `buscore_*` (data volumes external: `pg_data`, `valkey_data`, `uploads`, `media`, `apks`) |
| Host ports | dev overlay only (127.0.0.1) | **none** in production (dev stack uses 127.0.0.1:3010/3001/5433/6380/8081) |
| Tunnel | own token, `avra.juniorz.dev` | own token, `buscore.juniorz.dev` |
| GPU | worker + ollama (all of it) | **none**: no device requests, `CUDA_VISIBLE_DEVICES=""`, `NVIDIA_VISIBLE_DEVICES=void` |
| CPU | worker ≤ 4 threads | ml-worker ≤ 8 CPUs, media-worker ≤ 4, both at half CPU weight (`cpu_shares: 512`) |

BusCore reaches Avra through **`https://avra.juniorz.dev`** (`AVRA_BASE_URL`), the same path Avra's
webhook uses back (`https://buscore.juniorz.dev/api/webhooks/avra`). There is no dependency on
Avra's Docker network, so BusCore starts fine before or without Avra. At boot, if Avra (or its
tunnel) is not ready, uploads move to `WAITING_TRANSCRIPTION_API`; the prober checks Avra every
30 s and, once healthy, re-submits waiting jobs oldest first (idempotent). Voice questions answer
503 `LIVE_ENGINE_UNAVAILABLE` meanwhile and clients fall back to on-device speech recognition.
`deploy/compose.avra-shared.yml` is not used here (it needs a change in Avra).

## First launch, in order

### 1. Secrets (`backend/deploy/secrets/`, never committed)

```bash
cd ~/dev/bus-core/backend/deploy/secrets
chmod 700 .
pw=$(openssl rand -hex 24)
printf '%s\n' "$pw" > postgres_password.txt
printf 'postgresql://buscore:%s@postgres:5432/buscore\n' "$pw" > database_url.txt
unset pw
openssl rand -hex 32 > internal_token.txt
openssl rand -hex 32 > download_link_secret.txt
openssl genpkey -algorithm ed25519 -out jwt_private_key.pem
: > turnstile_secret.txt   # Turnstile: paste the secret key later (empty = CAPTCHA off)
chmod 600 *.txt *.pem
mkdir -m 700 ../backups
```

Already present on this PC: `avra_upload_token.txt`, `avra_live_token.txt`,
`openrouter_api_key.txt`, `claude_oauth_token.txt` (all must stay mode 600). The last one,
`cloudflared_token.txt`, comes from step 3.

### 2. Settings

```bash
cd ~/dev/bus-core/backend && cp deploy/.env.example deploy/.env
```

- `APK_SIGNING_CERT_SHA256`: SHA-256 of the **release** keystore cert
  (`keytool -list -v -keystore <release.jks> -alias <alias> | grep SHA256`), never the throwaway
  cert in `mobile/.dev/`. Empty keeps APK publishing disabled.
- Keep `PUBLIC_BASE_URL=https://buscore.juniorz.dev` and the free-first block as is.

**Release keystore (created 2026-11-25 on this PC, outside every repo):**
`~/.config/buscore/release/` (dir 700, files 600) holds `buscore-release.jks` (PKCS12, alias
`buscore-release`, RSA 4096, 10 000 days), `keystore.properties` (absolute `storeFile` + passwords)
and `cert-sha256.txt` (the value pinned in `APK_SIGNING_CERT_SHA256`). **Back up this folder
offline** (encrypted USB/password manager): without it no installed app can ever be updated.
Signed release build (the dev `keystore.properties` in `mobile/` keeps pointing to `.dev/`):

```bash
cd ~/dev/bus-core/mobile && R=$HOME/.config/buscore/release
mv keystore.properties .dev/keystore.dev.properties && cp "$R/keystore.properties" keystore.properties
docker run --rm -u "$(id -u):$(id -g)" -v "$PWD:/workspace" -v "$R:$R:ro" -v buscore-gradle:/gradle \
  buscore-android-build ./gradlew assembleRelease
mv .dev/keystore.dev.properties keystore.properties
```

Then upload `app/build/outputs/apk/release/app-release.apk` in the web admin (`/downloads`).
- Claude account: **extra usage disabled**. OpenRouter key: credit limit $0, no credits bought.

### 3. Cloudflare Tunnel (owner only, in the dashboard)

1. Zero Trust → Networks → Tunnels → **Create a tunnel** → Cloudflared → name `buscore`
   (a new tunnel; Avra keeps its own).
2. Copy **only the token** from the install command into
   `backend/deploy/secrets/cloudflared_token.txt`, then `chmod 600` it. Skip the
   "install connector" step: the `cloudflared` container is the connector.
3. Public hostnames, in this order:

   | Subdomain / domain | Path | Service |
   |---|---|---|
   | `buscore` . `juniorz.dev` | `^/api/` | `HTTP` `api:3000` |
   | `buscore` . `juniorz.dev` | `^/files/` | `HTTP` `tusd:8080` |
   | `buscore` . `juniorz.dev` | *(empty)* | `HTTP` `web:3000` |

   Never route `/internal/*` or any worker. These mirror `deploy/cloudflared/config.yml`.
4. SSL/TLS → **Full**; Edge Certificates → **Always Use HTTPS**. Do not enable Bot Fight Mode,
   Rocket Loader or cache rules on `/api/*` or `/files/*`.

### 4. Launch

```bash
cd ~/dev/bus-core
./prod.sh models    # once: bge-m3, reranker and the Piper voice into the models volume (~3 GB)
./prod.sh up
docker compose -f backend/deploy/compose.yml run --rm -it -e OWNER_EMAIL=<you> api node dist/scripts/bootstrap-owner.js   # once
./prod.sh status    # public (tunnel) must show 200
```

`cloudflared` starts only after `api` and `web` are healthy. Then sign in at
`https://buscore.juniorz.dev`.

### 5. Avra

- `./prod.sh status` shows Avra's health. Cloudflare 530/1033 means Avra or its tunnel is down:
  start Avra as usual (`cd ~/dev/avra && docker compose up -d`). BusCore resumes by itself.

## Backups (the PC is not on 24/7)

- The `backup` service runs with the stack: it dumps Postgres when the newest dump is older than
  `BACKUP_EVERY_HOURS` (24) and re-checks hourly, so a day the PC was off is made up minutes after
  the next boot. `BACKUP_KEEP_DAYS` (14) are kept, never fewer than the 3 newest. No cron needed.
- On demand: `./prod.sh backup` (before upgrades) and `./prod.sh backup-media` (audio + APKs, plain
  tar; audio is the bulk, run it after adding lectures).
- Copy `backend/deploy/backups/` to another disk now and then; the files are not encrypted.
- Restore (stack up, from `~/dev/bus-core/backend`):

  ```bash
  docker compose -f deploy/compose.yml cp deploy/backups/<file>.dump postgres:/tmp/restore.dump
  docker compose -f deploy/compose.yml exec -T postgres pg_restore --clean --if-exists -U buscore -d buscore /tmp/restore.dump
  ```

## Data safety

- `prod.sh down` never passes `-v`. Even `docker compose down -v` cannot delete the external data
  volumes (`buscore_pg_data`, `buscore_valkey_data`, `buscore_uploads`, `buscore_media`,
  `buscore_apks`); only caches (`tts`, `ml_models`) would go.
- Do not run `docker volume prune -a` or `docker system prune --volumes` on this PC: they delete
  unused volumes of **both** BusCore and Avra while the stacks are down.

## Verified on 2026-11-25

`prod.sh up` was run end to end in an isolated copy (project `buscorews`, throwaway secrets, no
tunnel): all services healthy, migrations applied, a dump taken at start; `backup`, `backup-media`
and `down` work; `down -v` left the five data volumes; a second `up` reused them without a new
dump; dumps aged 25 h were made up seconds after the backup service restarted; no container had a
GPU device or the nvidia runtime. Avra's containers and volumes were not touched.
