#!/usr/bin/env bash
set -euo pipefail

VERSION="1.4.0"
INSTALL_DIR="/opt/flousflow-whatsapp-connector"
CONFIG_DIR="/etc/flousflow-whatsapp"
SERVICE_NAME="flousflow-whatsapp-connector.service"
ODOO_URL=""
ODOO_ENV_FILE=""
ODOO_SERVICE=""

usage() {
  cat <<'EOF'
Usage:
  sudo ./deploy/install.sh --odoo-url URL [--odoo-env-file FILE --odoo-service SERVICE]

Examples:
  sudo ./deploy/install.sh --odoo-url https://odoo.example.com
  sudo ./deploy/install.sh --odoo-url http://127.0.0.1:8069 \
    --odoo-env-file /etc/odoo/whatsapp.env --odoo-service odoo
EOF
}

while (($#)); do
  case "$1" in
    --odoo-url) ODOO_URL="${2:-}"; shift 2 ;;
    --odoo-env-file) ODOO_ENV_FILE="${2:-}"; shift 2 ;;
    --odoo-service) ODOO_SERVICE="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ ${EUID} -ne 0 ]]; then
  echo "Run this installer with sudo." >&2
  exit 1
fi
if [[ ! "$ODOO_URL" =~ ^https?://[^[:space:]]+$ ]]; then
  echo "--odoo-url must be a valid http(s) URL reachable from this server." >&2
  exit 2
fi
if [[ -n "$ODOO_ENV_FILE" && -z "$ODOO_SERVICE" ]] || [[ -z "$ODOO_ENV_FILE" && -n "$ODOO_SERVICE" ]]; then
  echo "--odoo-env-file and --odoo-service must be supplied together." >&2
  exit 2
fi
command -v docker >/dev/null || { echo "Docker Engine is required: https://docs.docker.com/engine/install/" >&2; exit 1; }
docker compose version >/dev/null || { echo "Docker Compose v2 is required." >&2; exit 1; }
command -v openssl >/dev/null || { echo "openssl is required." >&2; exit 1; }
command -v rsync >/dev/null || { echo "rsync is required." >&2; exit 1; }
command -v curl >/dev/null || { echo "curl is required." >&2; exit 1; }
[[ -f package.json && -f deploy/docker-compose.yml ]] || {
  echo "Run the installer from the connector repository root." >&2
  exit 1
}

admin_token="$(openssl rand -hex 32)"
shared_secret="$(openssl rand -hex 32)"

install -d -m 0755 "$INSTALL_DIR" "$CONFIG_DIR"
rsync -a --delete \
  --exclude '.git' --exclude '.env' --exclude 'node_modules' --exclude 'dist' --exclude 'data' \
  ./ "$INSTALL_DIR/"

install -m 0600 /dev/null "$CONFIG_DIR/connector.env"
cat >"$CONFIG_DIR/connector.env" <<EOF
WHATSAPP_CONNECTOR_IMAGE=flousflow-whatsapp-connector:${VERSION}
WHATSAPP_CONNECTOR_ENV_FILE=${CONFIG_DIR}/connector.env
ODOO_BASE_URL=${ODOO_URL%/}
WHATSAPP_SESSION_KEYS=
CONNECTOR_ADMIN_TOKEN=${admin_token}
FLOUSFLOW_WHATSAPP_CONNECTOR_SECRET=${shared_secret}
OUTBOX_POLL_INTERVAL_MS=2000
OUTBOUND_MIN_INTERVAL_MS=1500
LOG_LEVEL=info
EOF
install -m 0600 /dev/null "$CONFIG_DIR/odoo.env"
printf 'FLOUSFLOW_WHATSAPP_CONNECTOR_SECRET=%s\n' "$shared_secret" >"$CONFIG_DIR/odoo.env"

install -m 0644 "$INSTALL_DIR/deploy/$SERVICE_NAME" "/etc/systemd/system/$SERVICE_NAME"

if [[ -n "$ODOO_ENV_FILE" ]]; then
  install -d -m 0750 "$(dirname "$ODOO_ENV_FILE")"
  touch "$ODOO_ENV_FILE"
  chmod 0600 "$ODOO_ENV_FILE"
  if grep -q '^FLOUSFLOW_WHATSAPP_CONNECTOR_SECRET=' "$ODOO_ENV_FILE"; then
    sed -i "s/^FLOUSFLOW_WHATSAPP_CONNECTOR_SECRET=.*/FLOUSFLOW_WHATSAPP_CONNECTOR_SECRET=${shared_secret}/" "$ODOO_ENV_FILE"
  else
    printf '\nFLOUSFLOW_WHATSAPP_CONNECTOR_SECRET=%s\n' "$shared_secret" >>"$ODOO_ENV_FILE"
  fi
fi

cd "$INSTALL_DIR/deploy"
python3 validate_deployment.py
docker compose --env-file "$CONFIG_DIR/connector.env" build --pull
systemctl daemon-reload
systemctl enable --now "$SERVICE_NAME"

for _ in {1..30}; do
  if curl --fail --silent http://127.0.0.1:3100/health >/dev/null; then
    break
  fi
  sleep 2
done
curl --fail --silent http://127.0.0.1:3100/health >/dev/null

if [[ -n "$ODOO_SERVICE" ]]; then
  systemctl restart "$ODOO_SERVICE"
fi

cat <<EOF
Connector ${VERSION} is installed and healthy.
Connector URL for Odoo: http://127.0.0.1:3100
Connector environment: ${CONFIG_DIR}/connector.env
EOF
if [[ -z "$ODOO_ENV_FILE" ]]; then
  cat <<EOF
Next: make Odoo load FLOUSFLOW_WHATSAPP_CONNECTOR_SECRET from:
  ${CONFIG_DIR}/odoo.env
Then restart Odoo and set the Connector URL in Odoo Settings.
EOF
fi
