import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InboundDispatcher } from "../src/queue/inboundDispatcher.js";
import { EventStore } from "../src/queue/eventStore.js";

const directories: string[] = [];

afterEach(async () => Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))));

describe("InboundDispatcher", () => {
  it("replays a pending full Odoo payload after the queue is reopened", async () => {
    const directory = await mkdtemp(join(tmpdir(), "ff-wa-dispatcher-"));
    directories.push(directory);
    const path = join(directory, "events.sqlite");
    const first = await EventStore.open(path);
    const payload = {
      session_key: "sales",
      external_message_id: "wamid-replay",
      customer_phone_normalized: "201001234567",
      message_type: "text",
      body: "recover me",
    };
    await first.append({ id: "wamid-replay", sessionKey: "sales", payload });
    first.close();

    const reopened = await EventStore.open(path);
    const sendInbound = vi.fn(async () => undefined);
    const dispatcher = new InboundDispatcher("sales", reopened, { sendInbound });

    await dispatcher.flush();

    expect(sendInbound).toHaveBeenCalledWith(payload);
    expect(await reopened.pendingCount("sales")).toBe(0);
    reopened.close();
  });

  it("keeps a failed event pending and stops the ordered flush", async () => {
    const directory = await mkdtemp(join(tmpdir(), "ff-wa-dispatcher-"));
    directories.push(directory);
    const store = await EventStore.open(join(directory, "events.sqlite"));
    await store.append({ id: "first", sessionKey: "sales", payload: { sequence: 1 } });
    await store.append({ id: "second", sessionKey: "sales", payload: { sequence: 2 } });
    const sendInbound = vi.fn(async () => { throw new Error("Odoo offline"); });

    await expect(new InboundDispatcher("sales", store, { sendInbound }).flush()).rejects.toThrow("Odoo offline");

    expect(sendInbound).toHaveBeenCalledTimes(1);
    expect(await store.pendingCount("sales")).toBe(2);
    store.close();
  });
});
