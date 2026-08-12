#!/usr/bin/env bash
set -euo pipefail

base_url="${1:-http://127.0.0.1:3100}"
endpoint="${HEALTHCHECK_ENDPOINT:-/ready}"
attempts="${HEALTHCHECK_ATTEMPTS:-12}"
delay="${HEALTHCHECK_DELAY_SECONDS:-5}"

for ((attempt = 1; attempt <= attempts; attempt++)); do
    if response="$(curl --fail --silent --show-error --max-time 5 "${base_url}${endpoint}" 2>/dev/null)"; then
        case "$response" in
            *'"status":"ready"'*) printf '%s\n' "$response"; exit 0 ;;
        esac
    fi
    if (( attempt < attempts )); then sleep "$delay"; fi
done

printf 'WhatsApp connector readiness check failed after %s attempts: %s%s\n' "$attempts" "$base_url" "$endpoint" >&2
exit 1
