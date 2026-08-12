import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export class SessionRegistry {
  private constructor(
    private readonly filePath: string,
    private readonly sessions: Set<string>,
  ) {}

  static async open(filePath: string, configuredSessions: string[] = []): Promise<SessionRegistry> {
    let persisted: string[] = [];
    try {
      const parsed: unknown = JSON.parse(await readFile(filePath, "utf8"));
      if (!Array.isArray(parsed) || parsed.some((key) => typeof key !== "string")) {
        throw new Error("Dynamic session registry must contain a JSON string array.");
      }
      persisted = parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const registry = new SessionRegistry(filePath, new Set([...configuredSessions, ...persisted]));
    if (persisted.length === 0 && configuredSessions.length > 0) await registry.persist();
    return registry;
  }

  keys(): string[] {
    return [...this.sessions];
  }

  has(sessionKey: string): boolean {
    return this.sessions.has(sessionKey);
  }

  async add(sessionKey: string): Promise<boolean> {
    if (!/^ffw_[A-Za-z0-9_-]{20,128}$/.test(sessionKey)) throw new Error("Invalid session key format.");
    if (this.sessions.has(sessionKey)) return false;
    this.sessions.add(sessionKey);
    try {
      await this.persist();
    } catch (error) {
      this.sessions.delete(sessionKey);
      throw error;
    }
    return true;
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(this.keys().sort())}\n`, { mode: 0o600 });
    await rename(temporaryPath, this.filePath);
  }
}
