export type SessionState = "disabled" | "connecting" | "connected" | "reconnect" | "error";

export interface SessionAdapter {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  onUnexpectedDisconnect?(handler: (error?: Error) => void): void;
}

type SessionEntry = {
  adapter?: SessionAdapter;
  connectPromise?: Promise<void>;
  state: SessionState;
  attempts: number;
  lastError?: string;
  reconnectTimer?: NodeJS.Timeout;
};

export class SessionManager {
  private readonly sessions = new Map<string, SessionEntry>();

  constructor(
    private readonly factory: (sessionKey: string) => Promise<SessionAdapter>,
    private readonly backoff: { baseDelayMs: number; maxDelayMs: number },
  ) {}

  async connect(sessionKey: string): Promise<void> {
    if (!sessionKey.trim()) throw new Error("Session key is required.");
    const entry = this.sessions.get(sessionKey) ?? { state: "disabled", attempts: 0 };
    this.sessions.set(sessionKey, entry);
    if (entry.state === "connected") return;
    if (entry.connectPromise) return entry.connectPromise;
    entry.state = "connecting";
    entry.connectPromise = (async () => {
      try {
        if (!entry.adapter) {
          entry.adapter = await this.factory(sessionKey);
          entry.adapter.onUnexpectedDisconnect?.((error) => this.scheduleReconnect(sessionKey, error));
        }
        await entry.adapter.connect();
        entry.state = "connected";
        entry.attempts = 0;
        delete entry.lastError;
      } catch (error) {
        entry.state = "error";
        entry.attempts += 1;
        entry.lastError = error instanceof Error ? error.message : String(error);
        throw error;
      } finally {
        delete entry.connectPromise;
      }
    })();
    return entry.connectPromise;
  }

  async disconnect(sessionKey: string): Promise<void> {
    const entry = this.sessions.get(sessionKey);
    if (!entry) return;
    if (entry.connectPromise) await entry.connectPromise.catch(() => undefined);
    if (entry.reconnectTimer) clearTimeout(entry.reconnectTimer);
    const adapter = entry.adapter;
    this.sessions.delete(sessionKey);
    await adapter?.disconnect();
  }

  getStatus(sessionKey: string): Readonly<Omit<SessionEntry, "adapter" | "connectPromise">> {
    const entry = this.sessions.get(sessionKey);
    return entry
      ? { state: entry.state, attempts: entry.attempts, ...(entry.lastError ? { lastError: entry.lastError } : {}) }
      : { state: "disabled", attempts: 0 };
  }

  reconnectDelay(attempt: number): number {
    return Math.min(this.backoff.maxDelayMs, this.backoff.baseDelayMs * 2 ** Math.max(0, attempt));
  }

  keys(): string[] {
    return [...this.sessions.keys()];
  }

  private scheduleReconnect(sessionKey: string, error?: Error): void {
    const entry = this.sessions.get(sessionKey);
    if (!entry || entry.reconnectTimer) return;
    entry.state = "reconnect";
    entry.lastError = error?.message ?? "WhatsApp connection closed unexpectedly.";
    const delay = this.reconnectDelay(entry.attempts);
    entry.attempts += 1;
    entry.reconnectTimer = setTimeout(() => {
      delete entry.reconnectTimer;
      void this.connect(sessionKey).catch(() => this.scheduleReconnect(sessionKey));
    }, delay);
  }
}
