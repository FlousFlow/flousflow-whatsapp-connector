import { resolve } from "node:path";

export type ConnectorConfig = {
  host: string;
  port: number;
  adminToken: string;
  odooBaseUrl: string;
  connectorSecret: string;
  dataDirectory: string;
  sessionKeys: string[];
  pollIntervalMs: number;
  maxMediaBytes: number;
  outboundMinimumIntervalMs: number;
};

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function integer(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const value = Number(env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be between ${min} and ${max}.`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ConnectorConfig {
  const baseUrl = required(env, "ODOO_BASE_URL").replace(/\/+$/, "");
  new URL(baseUrl);
  const sessionKeys = (env.WHATSAPP_SESSION_KEYS ?? "").split(",").map((key) => key.trim()).filter(Boolean);
  if (new Set(sessionKeys).size !== sessionKeys.length) throw new Error("WHATSAPP_SESSION_KEYS contains duplicates.");
  return {
    host: env.CONNECTOR_HOST?.trim() || "127.0.0.1",
    port: integer(env, "CONNECTOR_PORT", 8787, 1, 65535),
    adminToken: required(env, "CONNECTOR_ADMIN_TOKEN"),
    odooBaseUrl: baseUrl,
    connectorSecret: required(env, "FLOUSFLOW_WHATSAPP_CONNECTOR_SECRET"),
    dataDirectory: resolve(required(env, "CONNECTOR_DATA_DIR")),
    sessionKeys,
    pollIntervalMs: integer(env, "OUTBOX_POLL_INTERVAL_MS", 2000, 250, 60000),
    maxMediaBytes: integer(env, "MAX_MEDIA_BYTES", 10 * 1024 * 1024, 1024, 10 * 1024 * 1024),
    outboundMinimumIntervalMs: integer(env, "OUTBOUND_MIN_INTERVAL_MS", 1500, 250, 60000),
  };
}
