import { signRequest } from "../security/signing.js";

export type OutboxMessage = {
  id: number;
  client_idempotency_key: string;
  customer_phone: string;
  message_type: "text" | "image" | "document" | "audio";
  body: string;
  attachment_id: number | null;
  attempt_count: number;
  voice_note: boolean;
};

export class OdooClient {
  constructor(private readonly baseUrl: string, private readonly secret: string) {}

  async post<T>(path: string, payload: Record<string, unknown>): Promise<T> {
    const body = Buffer.from(JSON.stringify(payload));
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...signRequest(body, this.secret) },
      body,
      signal: AbortSignal.timeout(30_000),
    });
    const data = await response.json() as T & { error?: string; message?: string };
    if (!response.ok) throw new Error(`Odoo ${response.status}: ${data.error ?? data.message ?? "request failed"}`);
    return data;
  }

  async sendInbound(payload: Record<string, unknown>): Promise<void> {
    await this.post("/flousflow/whatsapp/v1/events", payload);
  }

  async claimOutbox(sessionKey: string, limit = 20): Promise<OutboxMessage[]> {
    const result = await this.post<{ messages: OutboxMessage[] }>("/flousflow/whatsapp/v1/outbox/claim", { session_key: sessionKey, limit });
    return result.messages;
  }

  async acknowledge(messageId: number, sessionKey: string, payload: Record<string, unknown>): Promise<void> {
    await this.post(`/flousflow/whatsapp/v1/outbox/${messageId}/ack`, { session_key: sessionKey, ...payload });
  }

  async sendReceipt(sessionKey: string, externalMessageId: string, state: "delivered" | "read"): Promise<void> {
    await this.post("/flousflow/whatsapp/v1/outbox/receipt", {
      session_key: sessionKey,
      external_message_id: externalMessageId,
      state,
    });
  }

  async updatePresence(sessionKey: string, customerPhone: string, typing: boolean): Promise<void> {
    await this.post("/flousflow/whatsapp/v1/presence", {
      session_key: sessionKey,
      customer_phone_normalized: customerPhone,
      typing,
    });
  }

  async probe(sessionKey: string, details: Record<string, unknown> = {}): Promise<boolean> {
    try {
      await this.post("/flousflow/whatsapp/v1/probe", { session_key: sessionKey, ...details });
      return true;
    } catch {
      return false;
    }
  }

  async updateSession(sessionKey: string, state: string, details: Record<string, unknown> = {}): Promise<void> {
    await this.post(`/flousflow/whatsapp/v1/sessions/${encodeURIComponent(sessionKey)}/status`, { session_key: sessionKey, state, ...details });
  }

  async getAttachment(sessionKey: string, attachmentId: number): Promise<{ name: string; mimetype: string; content: Buffer }> {
    const result = await this.post<{ name: string; mimetype: string; content_base64: string }>(
      `/flousflow/whatsapp/v1/attachments/${attachmentId}`, { session_key: sessionKey },
    );
    return { name: result.name, mimetype: result.mimetype, content: Buffer.from(result.content_base64, "base64") };
  }
}
