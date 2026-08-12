import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { signRequest } from "../src/security/signing.js";

describe("signRequest", () => {
  it("matches the Odoo timestamp, nonce, and raw-body canonical form", () => {
    const body = Buffer.from('{"session_key":"sales"}');
    const signed = signRequest(body, "connector-secret", 1_725_000_000, "0123456789abcdef");

    expect(signed).toEqual({
      "X-FlousFlow-Timestamp": "1725000000",
      "X-FlousFlow-Nonce": "0123456789abcdef",
      "X-FlousFlow-Signature": "ac1cfe89646b8258bbdc7023dedbf7545bb6b63e15bec595bc03703f43122914",
    });
    expect(createHash("sha256").update(body).digest("hex")).toHaveLength(64);
  });
});
