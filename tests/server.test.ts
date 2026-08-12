import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createAdminServer } from "../src/api/server.js";
import { SessionManager } from "../src/sessions/sessionManager.js";
import { SessionRegistry } from "../src/sessions/sessionRegistry.js";
import { signRequest } from "../src/security/signing.js";

const servers: ReturnType<typeof createAdminServer>[] = [];
const temporaryDirectories: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(async (server) => {
    server.close();
    await once(server, "close");
  }));
  await Promise.all(temporaryDirectories.splice(0).map(
    (directory) => rm(directory, { recursive: true, force: true }),
  ));
});

async function fixture(probeOdoo: () => Promise<boolean> = async () => true) {
  const manager = new SessionManager(async () => ({ connect: async () => undefined, disconnect: async () => undefined }), { baseDelayMs: 10, maxDelayMs: 20 });
  const directory = await mkdtemp(join(tmpdir(), "wa-session-registry-"));
  temporaryDirectories.push(directory);
  const registry = await SessionRegistry.open(join(directory, "sessions.json"), ["sales"]);
  const server = createAdminServer(manager, "strong-admin-token", registry, async () => 2, probeOdoo, "shared-signing-secret");
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind TCP.");
  return { manager, registry, baseUrl: `http://127.0.0.1:${address.port}` };
}

describe("private admin API", () => {
  it("exposes a read-only health endpoint", async () => {
    const { baseUrl } = await fixture();
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok", sessions: 0 });
  });

  it("reports readiness only when every configured session is connected", async () => {
    const { baseUrl } = await fixture();
    let response = await fetch(`${baseUrl}/ready`);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "not_ready", connected_sessions: 0, configured_sessions: 1, pending_events: 2 });

    await fetch(`${baseUrl}/sessions/sales/connect`, {
      method: "POST",
      headers: { Authorization: "Bearer strong-admin-token" },
    });
    response = await fetch(`${baseUrl}/ready`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "ready", connected_sessions: 1 });
  });

  it("reports not ready when Odoo cannot verify signed traffic", async () => {
    const { baseUrl } = await fixture(async () => false);
    await fetch(`${baseUrl}/sessions/sales/connect`, {
      method: "POST",
      headers: { Authorization: "Bearer strong-admin-token" },
    });
    const response = await fetch(`${baseUrl}/ready`);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "not_ready", odoo_reachable: false });
  });

  it("rejects session changes without the admin bearer token", async () => {
    const { baseUrl } = await fixture();
    const response = await fetch(`${baseUrl}/sessions/sales/connect`, { method: "POST" });
    expect(response.status).toBe(401);
  });

  it("connects only configured session keys", async () => {
    const { baseUrl, manager } = await fixture();
    const headers = { Authorization: "Bearer strong-admin-token" };
    expect((await fetch(`${baseUrl}/sessions/unknown/connect`, { method: "POST", headers })).status).toBe(404);
    expect((await fetch(`${baseUrl}/sessions/sales/connect`, { method: "POST", headers })).status).toBe(200);
    expect(manager.getStatus("sales").state).toBe("connected");
  });

  it("accepts an Odoo-signed session command without exposing the admin token", async () => {
    const { baseUrl, manager } = await fixture();
    const body = Buffer.from(JSON.stringify({ session_key: "sales", operation: "connect" }));
    const response = await fetch(`${baseUrl}/sessions/sales/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...signRequest(body, "shared-signing-secret") },
      body,
    });
    expect(response.status).toBe(200);
    expect(manager.getStatus("sales").state).toBe("connected");
  });

  it("rejects replay of an Odoo-signed session command", async () => {
    const { baseUrl } = await fixture();
    const body = Buffer.from(JSON.stringify({ session_key: "sales", operation: "connect" }));
    const headers = { "Content-Type": "application/json", ...signRequest(body, "shared-signing-secret") };
    expect((await fetch(`${baseUrl}/sessions/sales/connect`, { method: "POST", headers, body })).status).toBe(200);
    expect((await fetch(`${baseUrl}/sessions/sales/connect`, { method: "POST", headers, body })).status).toBe(401);
  });

  it("registers a signed dynamic session and persists it", async () => {
    const { baseUrl, registry } = await fixture();
    const sessionKey = "ffw_dynamicSessionKey1234567890";
    const body = Buffer.from(JSON.stringify({ session_key: sessionKey, operation: "register" }));
    const response = await fetch(`${baseUrl}/sessions/${sessionKey}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...signRequest(body, "shared-signing-secret") },
      body,
    });
    expect(response.status).toBe(201);
    expect(registry.has(sessionKey)).toBe(true);
  });
});
