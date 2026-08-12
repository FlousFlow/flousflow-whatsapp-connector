import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { EventStore } from "../src/queue/eventStore.js";

const directories: string[] = [];

afterEach(async () => Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))));

describe("EventStore", () => {
  it("does not enqueue the same inbound event twice", async () => {
    const directory = await mkdtemp(join(tmpdir(), "ff-wa-events-"));
    directories.push(directory);
    const store = await EventStore.open(join(directory, "events.sqlite"));
    const event = { id: "wamid-1", sessionKey: "sales", payload: { body: "Hello" } };

    expect(await store.append(event)).toBe(true);
    expect(await store.append(event)).toBe(false);
    expect(await store.pendingCount()).toBe(1);
    expect(store.isPending("sales", "wamid-1")).toBe(true);
    await store.markDelivered("sales", "wamid-1");
    expect(store.isPending("sales", "wamid-1")).toBe(false);
    store.close();
  });

  it("recovers pending events after reopening", async () => {
    const directory = await mkdtemp(join(tmpdir(), "ff-wa-events-"));
    directories.push(directory);
    const path = join(directory, "events.sqlite");
    const first = await EventStore.open(path);
    await first.append({ id: "wamid-2", sessionKey: "support", payload: {} });
    first.close();

    const reopened = await EventStore.open(path);
    expect(await reopened.pendingCount()).toBe(1);
    expect((await reopened.pending())[0]?.id).toBe("wamid-2");
    reopened.close();
  });

  it("creates missing parent directories automatically", async () => {
    const directory = await mkdtemp(join(tmpdir(), "ff-wa-events-"));
    directories.push(directory);
    // The queue sub-directory does not exist yet — open() must create it.
    const store = await EventStore.open(join(directory, "queue", "events.sqlite"));
    await store.append({ id: "wamid-3", sessionKey: "sales", payload: {} });
    expect(await store.pendingCount()).toBe(1);
    store.close();
  });

  it("migrates the legacy JSON queue once without losing deduplication state", async () => {
    const directory = await mkdtemp(join(tmpdir(), "ff-wa-events-"));
    directories.push(directory);
    const legacyPath = join(directory, "events.json");
    await writeFile(legacyPath, JSON.stringify([
      {
        id: "legacy-1",
        sessionKey: "sales",
        payload: { body: "retry me" },
        state: "pending",
        createdAt: "2026-07-19T00:00:00.000Z",
      },
      {
        id: "legacy-2",
        sessionKey: "sales",
        payload: { body: "already sent" },
        state: "delivered",
        createdAt: "2026-07-19T00:00:01.000Z",
      },
    ]), { mode: 0o600 });

    const store = await EventStore.open(join(directory, "events.sqlite"));
    expect(await store.pendingCount()).toBe(1);
    expect(await store.append({ id: "legacy-2", sessionKey: "sales", payload: {} })).toBe(false);
    expect(JSON.parse(await readFile(`${legacyPath}.migrated`, "utf8"))).toHaveLength(2);
    store.close();
  });
});
