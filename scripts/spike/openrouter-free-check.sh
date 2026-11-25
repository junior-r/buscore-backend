#!/usr/bin/env bash
# Phase 0 spike: verify OpenRouter ":free" routing, strict structured output and privacy settings.
# Spends $0: only ":free" models are called, and the script aborts if a response is not ":free".
#
#   scripts/spike/openrouter-free-check.sh deploy/secrets/openrouter_api_key.txt [model:free]
#
# Optional second argument picks the model (default: first :free model with structured_outputs);
# use it when that model is rate-limited upstream (HTTP 429 from the shared free pool).
#
# Uses 1-2 of the 50 free requests/day. The key is read from a file and never printed.
set -euo pipefail

key_file="${1:?usage: $0 <path to openrouter key file>}"
if [[ ! -r "$key_file" ]]; then
  echo "key file not found: $key_file (cwd: $PWD)" >&2
  echo "run from backend/ and create it first, see deploy/secrets/README.md" >&2
  exit 1
fi
if [[ -n "$(find "$key_file" -perm /077)" ]]; then
  echo "warning: $key_file is readable by group/others; run: chmod 600 $key_file" >&2
fi
api=https://openrouter.ai/api/v1
umask 077
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
# Auth header goes through a 0600 file, never argv, so the key is not visible in `ps`.
printf 'Authorization: Bearer %s\n' "$(tr -d '[:space:]' < "$key_file")" > "$tmp/auth.hdr"
[[ "$(wc -c < "$tmp/auth.hdr")" -gt 25 ]] || { echo "key file is empty" >&2; exit 1; }

echo "== key status (limits, free-tier usage)"
curl -sS -m 20 -H @"$tmp/auth.hdr" "$api/key" -o "$tmp/key.json"
python3 -I - "$tmp/key.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1])).get("data", {})
print({k: d.get(k) for k in ("limit", "limit_remaining", "usage", "is_free_tier", "rate_limit")})
PY

echo "== free models with structured_outputs"
curl -sS -m 30 "$api/models" -o "$tmp/models.json"
model="$(python3 -I - "$tmp/models.json" <<'PY'
import json, sys
free = [m for m in json.load(open(sys.argv[1]))["data"]
        if m["id"].endswith(":free") and "structured_outputs" in (m.get("supported_parameters") or [])]
for m in free:
    print(m["id"], file=sys.stderr)
print(free[0]["id"] if free else "")
PY
)"
if [[ -n "${2:-}" ]]; then
  [[ "$2" == *:free ]] || { echo "ABORT: model must be a :free slug: $2" >&2; exit 1; }
  python3 -I -c 'import json,sys; ids={m["id"] for m in json.load(open(sys.argv[1]))["data"]}; sys.exit(sys.argv[2] not in ids)' \
    "$tmp/models.json" "$2" || { echo "ABORT: $2 not in the OpenRouter catalog" >&2; exit 1; }
  model="$2"
fi
[[ -n "$model" ]] || { echo "no free model with structured_outputs"; exit 1; }

echo "== strict json_schema call on $model (data_collection=deny, require_parameters)"
cat > "$tmp/body.json" <<JSON
{
  "model": "$model",
  "messages": [
    {"role": "system", "content": "Extract facts from electronics lecture transcripts. Answer only with the schema."},
    {"role": "user", "content": "Transcript: \"El MOSFET de la fase VCORE baja 1.2 voltios cuando el PWM conmuta.\""}
  ],
  "response_format": {"type": "json_schema", "json_schema": {"name": "concept", "strict": true, "schema": {
    "type": "object", "additionalProperties": false, "required": ["concept", "unit", "evidence"],
    "properties": {"concept": {"type": "string"}, "unit": {"type": "string", "enum": ["V","A","Ohm","F","H","W"]},
                   "evidence": {"type": "string"}}}}},
  "provider": {"require_parameters": true, "data_collection": "deny", "allow_fallbacks": false},
  "max_tokens": 400
}
JSON
code="$(curl -sS -m 90 -o "$tmp/resp.json" -D "$tmp/headers.txt" -w '%{http_code}' \
  -H @"$tmp/auth.hdr" -H 'Content-Type: application/json' -d @"$tmp/body.json" "$api/chat/completions")"
echo "HTTP $code"; grep -i '^x-ratelimit' "$tmp/headers.txt" || true
python3 -I - "$tmp/resp.json" "$model" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
requested = sys.argv[2]
if "error" in d:
    print("error:", d["error"]); sys.exit(0)
model = d.get("model", "")
# Only the requested :free slug may answer (allow_fallbacks=false, no models list).
assert model.removesuffix(":free") == requested.removesuffix(":free"), \
    f"ABORT: unexpected model answered: {model!r} (requested {requested!r})"
content = d["choices"][0]["message"]["content"]
print("model:", model, "| provider:", d.get("provider"))
print("parsed:", json.loads(content))
print("usage:", d.get("usage"))
PY
