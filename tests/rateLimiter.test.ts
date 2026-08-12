import { describe, expect, it, vi } from "vitest";

import { SessionRateLimiter } from "../src/queue/sessionRateLimiter.js";

describe("SessionRateLimiter", () => {
  it("serializes a session and waits the configured minimum interval", async () => {
    vi.useFakeTimers();
    const sent: number[] = [];
    const limiter = new SessionRateLimiter(1_000);
    const first = limiter.run(async () => { sent.push(Date.now()); });
    const second = limiter.run(async () => { sent.push(Date.now()); });
    await first;
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await second;
    expect(sent[1]! - sent[0]!).toBeGreaterThanOrEqual(1_000);
    vi.useRealTimers();
  });
});
