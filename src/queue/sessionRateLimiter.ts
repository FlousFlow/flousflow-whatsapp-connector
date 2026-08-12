export class SessionRateLimiter {
  private tail: Promise<void> = Promise.resolve();
  private lastStartedAt = 0;

  constructor(private readonly minimumIntervalMs: number) {}

  run<T>(operation: () => Promise<T>): Promise<T> {
    const scheduled = this.tail.then(async () => {
      const waitMs = Math.max(0, this.lastStartedAt + this.minimumIntervalMs - Date.now());
      if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
      this.lastStartedAt = Date.now();
      return operation();
    });
    this.tail = scheduled.then(() => undefined, () => undefined);
    return scheduled;
  }
}
