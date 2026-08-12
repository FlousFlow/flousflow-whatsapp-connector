import { describe, expect, it, vi } from "vitest";

import { SessionManager, type SessionAdapter } from "../src/sessions/sessionManager.js";

describe("SessionManager", () => {
  it("creates only one live adapter per session key", async () => {
    const connect = vi.fn(async () => undefined);
    const adapter: SessionAdapter = { connect, disconnect: vi.fn(async () => undefined) };
    const manager = new SessionManager(async () => adapter, { baseDelayMs: 10, maxDelayMs: 50 });

    await Promise.all([manager.connect("sales"), manager.connect("sales")]);

    expect(connect).toHaveBeenCalledTimes(1);
    expect(manager.getStatus("sales").state).toBe("connected");
  });

  it("caps reconnect backoff per session", () => {
    const manager = new SessionManager(async () => ({
      connect: async () => undefined,
      disconnect: async () => undefined,
    }), { baseDelayMs: 100, maxDelayMs: 500 });

    expect(manager.reconnectDelay(0)).toBe(100);
    expect(manager.reconnectDelay(3)).toBe(500);
    expect(manager.reconnectDelay(20)).toBe(500);
  });

  it("reconnects an unexpected disconnect with per-session backoff", async () => {
    vi.useFakeTimers();
    let disconnected: ((error?: Error) => void) | undefined;
    const connect = vi.fn(async () => undefined);
    const manager = new SessionManager(async () => ({
      connect,
      disconnect: async () => undefined,
      onUnexpectedDisconnect: (handler) => { disconnected = handler; },
    }), { baseDelayMs: 100, maxDelayMs: 500 });
    await manager.connect("support");

    disconnected?.(new Error("network down"));
    expect(manager.getStatus("support").state).toBe("reconnect");
    await vi.advanceTimersByTimeAsync(100);
    expect(connect).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
