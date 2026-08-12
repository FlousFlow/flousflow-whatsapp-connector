import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";

import type { SessionManager } from "../sessions/sessionManager.js";
import type { SessionRegistry } from "../sessions/sessionRegistry.js";

function reply(response: ServerResponse, status: number, payload: Record<string, unknown>): void {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(payload));
}

function tokenMatches(request: IncomingMessage, expected: string): boolean {
  const supplied = request.headers.authorization?.replace(/^Bearer\s+/i, "") ?? "";
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

const consumedNonces = new Map<string, number>();

function signedRequestMatches(request: IncomingMessage, body: Buffer, secret: string): boolean {
  if (!secret) return false;
  const timestamp = String(request.headers["x-flousflow-timestamp"] ?? "");
  const nonce = String(request.headers["x-flousflow-nonce"] ?? "");
  const supplied = String(request.headers["x-flousflow-signature"] ?? "").toLowerCase();
  const requestTime = Number(timestamp);
  const now = Math.floor(Date.now() / 1000);
  for (const [key, expiresAt] of consumedNonces) if (expiresAt < now) consumedNonces.delete(key);
  if (!Number.isInteger(requestTime) || Math.abs(now - requestTime) > 300 || nonce.length < 16 || consumedNonces.has(nonce)) return false;
  const expected = createHmac("sha256", secret).update(Buffer.concat([
    Buffer.from(timestamp), Buffer.from("\n"), Buffer.from(nonce), Buffer.from("\n"), body,
  ])).digest("hex");
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return false;
  consumedNonces.set(nonce, now + 300);
  return true;
}

async function readBody(request: IncomingMessage, limit = 16 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += value.length;
    if (size > limit) throw new Error("request_too_large");
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export function createAdminServer(
  manager: SessionManager,
  adminToken: string,
  allowedSessions: SessionRegistry,
  pendingCount: () => Promise<number>,
  probeOdoo: () => Promise<boolean>,
  signingSecret = "",
) {
  return createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://connector.internal");
    if (request.method === "GET" && url.pathname === "/health") {
      reply(response, 200, { status: "ok", sessions: manager.keys().length });
      return;
    }
    if (request.method === "GET" && url.pathname === "/ready") {
      const sessionKeys = allowedSessions.keys();
      const connectedSessions = sessionKeys.filter(
        (sessionKey) => manager.getStatus(sessionKey).state === "connected",
      ).length;
      const pendingEvents = await pendingCount();
      const odooReachable = await probeOdoo();
      const ready = sessionKeys.length > 0 && connectedSessions === sessionKeys.length && odooReachable;
      reply(response, ready ? 200 : 503, {
        status: ready ? "ready" : "not_ready",
        configured_sessions: sessionKeys.length,
        connected_sessions: connectedSessions,
        pending_events: pendingEvents,
        odoo_reachable: odooReachable,
      });
      return;
    }
    let body: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    try {
      body = await readBody(request);
    } catch {
      reply(response, 413, { error: "request_too_large" });
      return;
    }
    if (!tokenMatches(request, adminToken) && !signedRequestMatches(request, body, signingSecret)) {
      reply(response, 401, { error: "unauthorized" });
      return;
    }
    const match = url.pathname.match(/^\/sessions\/([^/]+)\/(register|connect|disconnect)$/);
    if (request.method !== "POST" || !match) {
      reply(response, 404, { error: "not_found" });
      return;
    }
    const sessionKey = decodeURIComponent(match[1] ?? "");
    if (match[2] === "register") {
      try {
        const payload = JSON.parse(body.toString("utf8")) as { session_key?: unknown };
        if (payload.session_key !== sessionKey) {
          reply(response, 422, { error: "session_mismatch" });
          return;
        }
        const created = await allowedSessions.add(sessionKey);
        reply(response, created ? 201 : 200, { session_key: sessionKey, registered: true, created });
      } catch (error) {
        reply(response, 422, { error: "invalid_session", message: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (!allowedSessions.has(sessionKey)) {
      reply(response, 404, { error: "unknown_session" });
      return;
    }
    try {
      if (match[2] === "connect") await manager.connect(sessionKey);
      else await manager.disconnect(sessionKey);
      reply(response, 200, { session_key: sessionKey, ...manager.getStatus(sessionKey) });
    } catch (error) {
      reply(response, 503, { error: "session_operation_failed", message: error instanceof Error ? error.message : String(error) });
    }
  });
}
