# deploy/secrets

One file per secret, mounted as Docker secrets. Everything here except this README and
`.gitignore` is git-ignored. Never commit, paste or log these values.

| File | Content | How to obtain |
|---|---|---|
| `postgres_password.txt` | Postgres password | `openssl rand -base64 32` |
| `database_url.txt` | `postgresql://buscore:<password>@postgres:5432/buscore` | Built from the password above |
| `jwt_private_key.pem` | Ed25519 key that signs access JWTs | `openssl genpkey -algorithm ed25519 -out deploy/secrets/jwt_private_key.pem`. Rotating it signs everyone out of the web/app within 15 min (refresh tokens keep working) |
| `download_link_secret.txt` | HMAC key for 5-minute APK download links | `openssl rand -hex 32` (rotating it only invalidates links still in flight) |
| `internal_token.txt` | api ↔ workers and tusd → api hook token | `openssl rand -hex 32` |
| `avra_upload_token.txt` | `avra_…` token, scope `jobs:upload` | Avra web UI → API tokens (`buscore-upload`), owned by the `buscore-service` user (quota UNLIMITED). Webhook URL, exactly: `https://buscore.juniorz.dev/api/webhooks/avra` (no trailing slash; Avra does not follow redirects and has no edit route, so a wrong URL means a new token) |
| `avra_live_token.txt` | `avra_…` token, scope `live:transcribe` | Avra web UI → API tokens (`buscore-live`), no webhook |
| `openrouter_api_key.txt` | OpenRouter key | openrouter.ai → Keys. **Do not buy credits** (D-19). Set a $0 credit limit on the key. |
| `claude_oauth_token.txt` | Subscription OAuth token | `claude setup-token` on the owner's machine. **Never** an `ANTHROPIC_API_KEY` (D-22). Keep extra usage disabled in the Claude account. |
| `turnstile_secret.txt` | Cloudflare Turnstile **secret key** (may be empty: CAPTCHA off) | Cloudflare dashboard → Turnstile → Add widget (free): hostname `buscore.juniorz.dev`, mode Managed. Paste the secret key here and the site key into `deploy/.env` `TURNSTILE_SITE_KEY` |
| `cloudflared_token.txt` | Tunnel token | Cloudflare Zero Trust → Tunnels (free plan) |

Permissions: `chmod 700 deploy/secrets && chmod 600 deploy/secrets/*.txt deploy/secrets/*.pem`. The
containers that read secrets run as uid 1000 (the files' owner). `scripts/deploy/preflight.sh`
checks presence and modes without reading values. Full first-deploy list:
`docs/production-checklist.md`.

The owner account is not a secret file: create it once with the bootstrap command in the
backend README (password from a hidden prompt or `OWNER_PASSWORD_FILE`, never argv or env).
