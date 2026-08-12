import { describe, expect, it } from "vitest";

import { PermanentPolicyError } from "../src/mediaPolicy.js";
import { outboundFailureAcknowledgement } from "../src/queue/outboundRetry.js";

describe("outboundFailureAcknowledgement", () => {
  it("marks media policy failures as permanent", () => {
    const result = outboundFailureAcknowledgement(new PermanentPolicyError("Video is blocked"), 1, new Date("2026-08-12T08:00:00Z"));
    expect(result).toMatchObject({ state: "failed", permanent: true, error_code: "connector_policy_rejected" });
    expect(result.retry_at).toBeUndefined();
  });

  it("schedules transient failures with bounded exponential backoff", () => {
    const now = new Date("2026-08-12T08:00:00Z");
    expect(outboundFailureAcknowledgement(new Error("network"), 1, now).retry_at)
      .toBe("2026-08-12T08:00:30.000Z");
    expect(outboundFailureAcknowledgement(new Error("network"), 8, now).retry_at)
      .toBe("2026-08-12T09:00:00.000Z");
  });

  it("stops retrying after the maximum attempt", () => {
    const result = outboundFailureAcknowledgement(new Error("network"), 12, new Date("2026-08-12T08:00:00Z"));
    expect(result).toMatchObject({ state: "failed", permanent: true, error_code: "connector_retry_exhausted" });
    expect(result.retry_at).toBeUndefined();
  });
});
