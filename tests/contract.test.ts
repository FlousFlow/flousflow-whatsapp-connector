import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("Odoo inbound contract", () => {
  it("sends the normalized phone field expected by Odoo", async () => {
    const source = await readFile(new URL("../src/sessions/baileysAdapter.ts", import.meta.url), "utf8");
    expect(source).toContain("customer_phone_normalized:");
    expect(source).not.toMatch(/\bcustomer_phone:\s*remoteJid/);
  });
});
