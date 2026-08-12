import { createHmac, randomBytes } from "node:crypto";

export type SignedHeaders = {
  "X-FlousFlow-Timestamp": string;
  "X-FlousFlow-Nonce": string;
  "X-FlousFlow-Signature": string;
};

export function signRequest(
  body: Buffer,
  secret: string,
  timestamp = Math.floor(Date.now() / 1000),
  nonce = randomBytes(16).toString("hex"),
): SignedHeaders {
  if (!secret) throw new Error("Connector signing secret is required.");
  const timestampText = String(timestamp);
  const canonical = Buffer.concat([
    Buffer.from(timestampText), Buffer.from("\n"), Buffer.from(nonce), Buffer.from("\n"), body,
  ]);
  return {
    "X-FlousFlow-Timestamp": timestampText,
    "X-FlousFlow-Nonce": nonce,
    "X-FlousFlow-Signature": createHmac("sha256", secret).update(canonical).digest("hex"),
  };
}
