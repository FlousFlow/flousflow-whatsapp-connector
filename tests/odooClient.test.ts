import { afterEach, describe, expect, it, vi } from "vitest";

import { OdooClient } from "../src/transport/odooClient.js";

afterEach(() => vi.unstubAllGlobals());

describe("OdooClient readiness probe", () => {
  it("uses the read-only signed probe endpoint", async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ status: "ok" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(new OdooClient("https://odoo.test", "secret").probe("sales")).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://odoo.test/flousflow/whatsapp/v1/probe");
  });

  it("publishes connector version and pending queue count", async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ status: "ok" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    await new OdooClient("https://odoo.test", "secret").probe("sales", {
      connector_version: "1.2.0",
      pending_events: 3,
    });
    const options = fetchMock.mock.calls[0]![1]!;
    expect(JSON.parse(String(options.body))).toMatchObject({ connector_version: "1.2.0", pending_events: 3 });
  });
});
