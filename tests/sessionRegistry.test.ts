import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { SessionRegistry } from "../src/sessions/sessionRegistry.js";

const directories: string[] = [];
afterEach(async () => Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))));

describe("dynamic session registry", () => {
  it("survives connector restarts", async () => {
    const directory = await mkdtemp(join(tmpdir(), "wa-registry-"));
    directories.push(directory);
    const path = join(directory, "sessions.json");
    const first = await SessionRegistry.open(path, []);
    await first.add("ffw_persistentSessionKey123456789");
    const restarted = await SessionRegistry.open(path, []);
    expect(restarted.has("ffw_persistentSessionKey123456789")).toBe(true);
  });

  it("rejects unsafe session keys", async () => {
    const directory = await mkdtemp(join(tmpdir(), "wa-registry-"));
    directories.push(directory);
    const registry = await SessionRegistry.open(join(directory, "sessions.json"), []);
    await expect(registry.add("../../unsafe")).rejects.toThrow("Invalid session key format");
  });
});
