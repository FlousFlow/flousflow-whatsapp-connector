# WhatsApp Connector Deployment

This stack runs one isolated Baileys connector for one Odoo database/tenant. Never mix session keys from different customer databases in one deployment.

## Quick installation

On a Linux server with Docker Engine, Docker Compose v2, Git, Python 3, rsync,
OpenSSL and curl:

```bash
git clone --branch v1.4.0 --depth 1 https://github.com/FlousFlow/flousflow-whatsapp-connector.git
cd flousflow-whatsapp-connector
sudo ./deploy/install.sh --odoo-url https://odoo.example.com
```

The installer builds the pinned connector release, generates strong secrets,
creates a hardened systemd service, starts the stack and verifies `/health`.
It never prints secrets. Make the Odoo service load
`/etc/flousflow-whatsapp/odoo.env`, restart Odoo, then set
`http://127.0.0.1:3100` as the Connector URL in Odoo Settings.

For a systemd-managed Odoo service, the installer can update its protected
environment file and restart it in one step:

```bash
sudo ./deploy/install.sh --odoo-url http://127.0.0.1:8069 \
  --odoo-env-file /etc/odoo/whatsapp.env --odoo-service odoo
```

## Prepare

```bash
cd deploy/whatsapp
cp whatsapp-connector.env.example whatsapp-connector.env
chmod 600 whatsapp-connector.env
python3 validate_deployment.py
WHATSAPP_CONNECTOR_ENV_FILE=whatsapp-connector.env.example \
  CONNECTOR_ADMIN_TOKEN=test FLOUSFLOW_WHATSAPP_CONNECTOR_SECRET=test \
  docker compose --env-file whatsapp-connector.env.example config --quiet
```

Set a versioned `WHATSAPP_CONNECTOR_IMAGE`, the tenant-specific `ODOO_BASE_URL`, and two independently generated secrets. `WHATSAPP_SESSION_KEYS` is only an optional migration seed. Set the same `FLOUSFLOW_WHATSAPP_CONNECTOR_SECRET` in the Odoo service environment; do not store it in Odoo parameters or Git.

```bash
openssl rand -hex 32
openssl rand -hex 32
docker compose --env-file whatsapp-connector.env config --quiet
docker compose --env-file whatsapp-connector.env build --pull
docker compose --env-file whatsapp-connector.env up -d
./healthcheck.sh  # readiness: WhatsApp sessions + signed Odoo traffic
```

The one-shot `permissions` service only prepares ownership of newly created named volumes and then exits. The long-running connector still runs as the unprivileged `node` user with a read-only root filesystem.

Inbound filtering accepts only direct WhatsApp users. Status broadcasts, groups, and newsletters are ignored. LID-addressed direct messages are resolved through Baileys' persisted phone-number mapping before they are sent to Odoo.

The compose file binds the control API to `127.0.0.1:3100` by default. Odoo must
be able to reach that endpoint. If Odoo runs in Docker on the same server, attach
both services to one private Docker network and use
`http://connector:8787` as the Connector URL. If they run on different servers,
publish the endpoint only through private networking or an HTTPS reverse proxy;
never expose its plain HTTP port publicly.

## QR connection and recovery

1. In Odoo, open **WhatsApp > Configuration > Numbers**, create the number and
   copy its generated Connector Session Key.
2. In **Settings > WhatsApp CRM**, set Connector URL to the private URL reachable
   from the Odoo process.
3. Open the number and click **Connect / Show QR**. Odoo dynamically registers
   and persists the session using a short-lived, replay-protected HMAC request,
   then connects it without editing Docker or restarting the service. Scan the
   QR that appears on the number form.

The CLI remains available for recovery:

```bash
set -a; source whatsapp-connector.env; set +a
curl --fail -X POST -H "Authorization: Bearer ${CONNECTOR_ADMIN_TOKEN}" \
  "http://127.0.0.1:3100/sessions/sales-main/connect"
```

Scan the QR shown on the Odoo number record. If WhatsApp logs the device out, disconnect the session, back up the volumes, remove only that session's directory, reconnect, and scan a new QR. Never delete all session volumes to repair one number.

## Update and rollback

```bash
docker compose --env-file whatsapp-connector.env pull
docker compose --env-file whatsapp-connector.env up -d --no-deps connector
./healthcheck.sh
docker compose --env-file whatsapp-connector.env logs --tail=200 connector
```

For rollback, restore the previous versioned image value and run `up -d --no-deps connector`. Do not roll back Odoo schema migrations without a verified database backup.

## Backup and restore

Back up both named volumes while the connector is stopped to obtain a consistent session/event snapshot:

```bash
docker compose --env-file whatsapp-connector.env stop connector
mkdir -p backups
docker run --rm -v flousflow-whatsapp_whatsapp_sessions:/source:ro -v "$PWD/backups:/backup" alpine:3.22 tar -C /source -czf /backup/sessions.tgz .
docker run --rm -v flousflow-whatsapp_whatsapp_events:/source:ro -v "$PWD/backups:/backup" alpine:3.22 tar -C /source -czf /backup/events.tgz .
sha256sum backups/*.tgz > backups/manifest.sha256
docker compose --env-file whatsapp-connector.env start connector
./healthcheck.sh
```

Verify archives with `sha256sum -c` and `tar -tzf`. Restore only into empty replacement volumes, then start the connector and verify health plus a controlled test message. QR re-linking may still be required because WhatsApp can revoke a device independently.

The durable retry queue stores the complete Odoo event payload in SQLite at `/data/queue/events.sqlite` using WAL and full synchronous writes. Pending rows are replayed in order after restart or an Odoo outage. Releases upgrading from the legacy `events.json` queue import it transactionally on first startup and rename the source to `events.json.migrated` only after a successful commit. Keep the migrated file in the first post-upgrade backup and remove it only after the restored SQLite queue has been verified.

## Key rotation

Rotate the connector HMAC secret in a coordinated maintenance window: stop the connector, update the Odoo service environment and connector env with the same new value, restart Odoo, start the connector, and verify signed traffic. Rotate the admin token by restarting only the connector. Keep neither old secret in shell history nor documentation.
