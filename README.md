# Flous Flow — WhatsApp Connector

Companion self-hosted connector for the Odoo 19 **WhatsApp Shared Inbox** app.

## Install on a customer server

```bash
git clone --branch v1.4.0 --depth 1 https://github.com/FlousFlow/flousflow-whatsapp-connector.git
cd flousflow-whatsapp-connector
sudo ./deploy/install.sh --odoo-url https://odoo.example.com
```

See [deploy/README.md](deploy/README.md) for systemd-managed Odoo, Docker Odoo,
private networking, upgrades, backups and key rotation.

Production-grade WhatsApp gateway that bridges **WhatsApp (Baileys)** to the **Flous Flow Odoo 19 WhatsApp module** (`flousflow_whatsapp`). Built in TypeScript, runs as a small Node.js service, and talks to Odoo over a signed HTTP API.

This connector **replaces** the legacy JavaScript connector. It fixes the two root problems that blocked a release:

| Problem | Legacy connector | This connector |
|---------|------------------|----------------|
| Fake / hidden phone numbers (LID) | Couldn't resolve LID → wrong numbers | Resolves LID → real phone via `signalRepository.lidMapping.getPNForLID()` + `remoteJidAlt` |
| HTTP 500 / lost messages under load | Sent directly, no queue → concurrency crashes | Durable SQLite event queue (WAL) — every message stored before send, retried until delivered |
| Pairing rejected (`405 client_too_old`) | Used stale bundled WA version → WhatsApp rejects new sessions | Fetches the latest WA Web version via `fetchLatestBaileysVersion()` before each connect |

## Features

- 🔐 **LID resolution** — maps WhatsApp Linked IDs to real phone numbers (the official Baileys mechanism), so customer names/numbers are always correct.
- 📦 **Durable event queue** — SQLite (WAL, `synchronous=FULL`). Inbound events are appended and acknowledged only after Odoo confirms. No message loss, no 500s.
- 🔁 **Exponential-backoff reconnect** — survives network drops; keeps session state.
- 📤 **Outbound media** — text / image / ordinary audio / native voice notes / document supported; video blocked by policy.
- ⏱️ **Per-session pacing** — outbound sends are serialized with a configurable minimum interval.
- 🖼️ **Media re-upload** — media is re-uploaded via `updateMediaMessage` before download when needed.
- 🔑 **Signed transport** — every request to Odoo is HMAC-SHA256 signed (`timestamp\nnonce\nbody`).
- 🔄 **Live session states** — sends `qr`, `connecting`, `connected`, `reconnect`, `disabled` updates to Odoo.
- 🩺 **Health APIs** — `/health` for process liveness and `/ready` for WhatsApp/Odoo readiness, plus Bearer-protected session controls.
- 🔧 **Auto-creates queue dir** — `EventStore.open()` creates missing parent directories, so bare deployments work without a pre-made `queue/` folder.
- 🧪 **Tested** — 43 unit/integration tests (vitest).

## Requirements

- **Node.js ≥ 22** (Docker image uses Node 24).
- **pnpm** (enabled via `corepack`).
- An Odoo 19 instance with the **`flousflow_whatsapp`** module installed.

## Quick start (dev)

```bash
pnpm install --frozen-lockfile
pnpm build            # outputs dist/
pnpm start            # node dist/index.js
```

Required environment variables:

| Variable | Description |
|----------|-------------|
| `ODOO_BASE_URL` | Base URL of the Odoo server (e.g. `http://localhost:8069`). |
| `WHATSAPP_SESSION_KEYS` | Optional comma-separated migration seed. New Odoo numbers register automatically. |
| `CONNECTOR_ADMIN_TOKEN` | Bearer token for emergency CLI administration. Odoo controls sessions with signed requests instead. |
| `FLOUSFLOW_WHATSAPP_CONNECTOR_SECRET` | Shared HMAC secret — **must match** the Odoo server's secret. |
| `CONNECTOR_DATA_DIR` | Writable directory for sessions + queue (e.g. `./data`). |

Optional:

| Variable | Default | Description |
|----------|---------|-------------|
| `CONNECTOR_HOST` | `127.0.0.1` | Admin API bind address. |
| `CONNECTOR_PORT` | `8787` | Admin API port. |
| `OUTBOX_POLL_INTERVAL_MS` | `2000` | Outbox polling interval (min 250). |
| `OUTBOUND_MIN_INTERVAL_MS` | `1500` | Minimum delay between outbound sends for each session (min 250). |
| `MAX_MEDIA_BYTES` | `10485760` | Max media size in bytes (10 MB). |
| `LOG_LEVEL` | `info` | pino log level. |

## Docker

```bash
# build the image
docker build -t flousflow-whatsapp-connector:1.3.0 .

# run with the bundled compose (see deploy/)
cd deploy
cp whatsapp-connector.env.example whatsapp-connector.env
# edit whatsapp-connector.env with real values, then:
docker compose up -d
```

The image:
- multi-stage (build → runtime), runs as unprivileged `node` user
- `EXPOSE 8787`, `VOLUME /data`, HEALTHCHECK against `/health`
- `read_only` rootfs + `cap_drop: ALL` + `tmpfs /tmp` in the bundled compose

## Admin API

| Endpoint | Auth | Purpose |
|----------|------|---------|
| `GET /health` | — | Process liveness probe. |
| `GET /ready` | — | Readiness: all configured sessions connected and signed Odoo traffic working. |
| `POST /sessions/<key>/connect` | Bearer | (Re)connect a session. |
| `POST /sessions/<key>/disconnect` | Bearer | Disconnect a session. |

## How it connects to Odoo

The connector calls the same v1 REST endpoints the Odoo module exposes under `/flousflow/whatsapp/v1`:

- `POST /events` — deliver an inbound event (idempotent by message id).
- `POST /outbox/claim` — claim queued outbound messages.
- `POST /outbox/<id>/ack` — acknowledge a sent outbound message (with the resulting WhatsApp message id).
- `POST /outbox/receipt` — publish WhatsApp delivery/read receipts.
- `POST /presence` — publish customer typing state.
- `POST /sessions/<key>/status` — report session state (`qr`/`connecting`/`connected`/...).
- `GET /attachments/<id>` — fetch outbound attachment bytes.

Every request is signed with HMAC-SHA256; the Odoo module verifies the signature.

Inbound events are stored as their complete Odoo payload in SQLite before delivery. Pending events are replayed in order after an Odoo outage or connector restart. Outbound transient failures use bounded exponential backoff; permanent policy failures and exhausted retries require manual intervention and are not claimed continuously.

## Important notice

This connector uses Baileys and unofficial QR-paired WhatsApp Web technology.
It is not the official Meta WhatsApp Cloud API, is not endorsed by Meta or
WhatsApp, and cannot guarantee against number restrictions or disconnections.
Do not use it for unsolicited bulk messaging. Operators remain responsible for
consent, applicable law, message content and WhatsApp's terms.

## Configuration check

```bash
node dist/index.js --check-config
```

## Tests

```bash
pnpm typecheck
pnpm test
```

## License

See [LICENSE](./LICENSE).
