import { join } from "node:path";
import pino from "pino";

import { createAdminServer } from "./api/server.js";
import { loadConfig } from "./config.js";
import { EventStore } from "./queue/eventStore.js";
import { BaileysAdapter } from "./sessions/baileysAdapter.js";
import { SessionManager } from "./sessions/sessionManager.js";
import { SessionRegistry } from "./sessions/sessionRegistry.js";
import { OdooClient } from "./transport/odooClient.js";

const CONNECTOR_VERSION = "1.4.0";

const logger = pino({ level: process.env.LOG_LEVEL ?? "info" });

async function main(): Promise<void> {
  const config = loadConfig();
  if (process.argv.includes("--check-config")) {
    logger.info({ host: config.host, port: config.port, sessionCount: config.sessionKeys.length }, "configuration is valid");
    return;
  }
  const store = await EventStore.open(join(config.dataDirectory, "queue", "events.sqlite"));
  // Store the registry inside the named sessions volume. A file directly under
  // /data would live in the image's anonymous volume and vanish on recreation.
  const sessionRegistry = await SessionRegistry.open(
    join(config.dataDirectory, "sessions", "registry.json"), config.sessionKeys,
  );
  const odoo = new OdooClient(config.odooBaseUrl, config.connectorSecret);
  const manager = new SessionManager(
    async (sessionKey) => new BaileysAdapter(
      sessionKey,
      join(config.dataDirectory, "sessions"),
      odoo,
      store,
      config.pollIntervalMs,
      config.maxMediaBytes,
      config.outboundMinimumIntervalMs,
    ),
    { baseDelayMs: 1_000, maxDelayMs: 60_000 },
  );
  const server = createAdminServer(
    manager,
    config.adminToken,
    sessionRegistry,
    () => store.pendingCount(),
    async () => {
      const sessionKey = sessionRegistry.keys()[0];
      return sessionKey ? odoo.probe(sessionKey, {
        connector_version: CONNECTOR_VERSION,
        pending_events: await store.pendingCount(),
      }) : false;
    },
    config.connectorSecret,
  );
  server.listen(config.port, config.host, () => logger.info({ host: config.host, port: config.port }, "connector admin server listening"));
  for (const sessionKey of sessionRegistry.keys()) void manager.connect(sessionKey).catch((error) => logger.error({ error, sessionKey }, "initial session connection failed"));
  const shutdown = async () => {
    server.close();
    await Promise.all(manager.keys().map((key) => manager.disconnect(key)));
    store.close();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());
}

main().catch((error) => {
  logger.fatal({ error }, "connector failed to start");
  process.exitCode = 1;
});
