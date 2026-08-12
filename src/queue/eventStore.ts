import { mkdir, readFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type StoredEvent = {
  id: string;
  sessionKey: string;
  payload: Record<string, unknown>;
  state?: "pending" | "delivered";
  createdAt?: string;
};

type EventRow = {
  id: string;
  session_key: string;
  payload_json: string;
  state: "pending" | "delivered";
  created_at: string;
};

export class EventStore {
  private constructor(private readonly database: DatabaseSync) {}

  static async open(path: string): Promise<EventStore> {
    // Ensure the parent directory exists — DatabaseSync does not create
    // directories, and deployments may not pre-create the queue dir.
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const database = new DatabaseSync(path);
    database.exec("PRAGMA journal_mode = WAL");
    database.exec("PRAGMA synchronous = FULL");
    database.exec("PRAGMA busy_timeout = 5000");
    database.exec(`
      CREATE TABLE IF NOT EXISTS events (
        session_key TEXT NOT NULL,
        id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'delivered')),
        created_at TEXT NOT NULL,
        PRIMARY KEY (session_key, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS events_pending_created_idx
        ON events (state, created_at);
    `);
    const store = new EventStore(database);
    await store.migrateLegacyJson(join(dirname(path), "events.json"));
    return store;
  }

  async append(event: StoredEvent): Promise<boolean> {
    const result = this.database.prepare(`
      INSERT OR IGNORE INTO events
        (session_key, id, payload_json, state, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      event.sessionKey,
      event.id,
      JSON.stringify(event.payload),
      event.state ?? "pending",
      event.createdAt ?? new Date().toISOString(),
    );
    return Number(result.changes) === 1;
  }

  async pending(sessionKey?: string): Promise<Required<StoredEvent>[]> {
    const rows = this.database.prepare(`
      SELECT session_key, id, payload_json, state, created_at
      FROM events
      WHERE state = 'pending'
        AND (? IS NULL OR session_key = ?)
      ORDER BY created_at, session_key, id
    `).all(sessionKey ?? null, sessionKey ?? null) as unknown as EventRow[];
    return rows.map((row) => ({
      id: row.id,
      sessionKey: row.session_key,
      payload: JSON.parse(row.payload_json) as Record<string, unknown>,
      state: row.state,
      createdAt: row.created_at,
    }));
  }

  async pendingCount(sessionKey?: string): Promise<number> {
    const row = this.database.prepare(
      "SELECT COUNT(*) AS count FROM events WHERE state = 'pending' AND (? IS NULL OR session_key = ?)",
    ).get(sessionKey ?? null, sessionKey ?? null) as { count: number | bigint };
    return Number(row.count);
  }

  isPending(sessionKey: string, id: string): boolean {
    return Boolean(this.database.prepare(`
      SELECT 1 FROM events
      WHERE session_key = ? AND id = ? AND state = 'pending'
    `).get(sessionKey, id));
  }

  async markDelivered(sessionKey: string, id: string): Promise<void> {
    this.database.prepare(`
      UPDATE events SET state = 'delivered'
      WHERE session_key = ? AND id = ?
    `).run(sessionKey, id);
  }

  close(): void {
    this.database.close();
  }

  private async migrateLegacyJson(legacyPath: string): Promise<void> {
    let rows: Required<StoredEvent>[];
    try {
      rows = JSON.parse(await readFile(legacyPath, "utf8")) as Required<StoredEvent>[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    const insert = this.database.prepare(`
      INSERT OR IGNORE INTO events
        (session_key, id, payload_json, state, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    this.database.exec("BEGIN IMMEDIATE");
    try {
      for (const row of rows) {
        insert.run(
          row.sessionKey,
          row.id,
          JSON.stringify(row.payload),
          row.state ?? "pending",
          row.createdAt ?? new Date().toISOString(),
        );
      }
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
    await rename(legacyPath, `${legacyPath}.migrated`);
  }
}
