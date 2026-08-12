import type { EventStore } from "./eventStore.js";

type InboundTransport = {
  sendInbound(payload: Record<string, unknown>): Promise<void>;
};

export class InboundDispatcher {
  private flushing: Promise<void> | undefined;

  constructor(
    private readonly sessionKey: string,
    private readonly store: EventStore,
    private readonly transport: InboundTransport,
  ) {}

  async enqueue(id: string, payload: Record<string, unknown>): Promise<void> {
    await this.store.append({ id, sessionKey: this.sessionKey, payload });
    await this.flush();
  }

  async flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    this.flushing = this.flushPending();
    try {
      await this.flushing;
    } finally {
      this.flushing = undefined;
    }
  }

  private async flushPending(): Promise<void> {
    for (const event of await this.store.pending(this.sessionKey)) {
      await this.transport.sendInbound(event.payload);
      await this.store.markDelivered(event.sessionKey, event.id);
    }
  }
}
