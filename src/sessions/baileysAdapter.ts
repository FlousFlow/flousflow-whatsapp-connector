import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import makeWASocket, { DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion, normalizeMessageContent, useMultiFileAuthState, type WASocket } from "@whiskeysockets/baileys";
import pino from "pino";
import QRCode from "qrcode";

import { assertOutboundMediaAllowed } from "../mediaPolicy.js";
import type { EventStore } from "../queue/eventStore.js";
import { InboundDispatcher } from "../queue/inboundDispatcher.js";
import { outboundFailureAcknowledgement } from "../queue/outboundRetry.js";
import { SessionRateLimiter } from "../queue/sessionRateLimiter.js";
import type { SessionAdapter } from "./sessionManager.js";
import type { OdooClient, OutboxMessage } from "../transport/odooClient.js";

// WhatsApp system/broadcast JIDs that are never customer conversations:
// status stories (@broadcast), channels/newsletters (@newsletter) and
// groups (@g.us). Matches the production connector deployed on the server.
const NON_CUSTOMER_JID_SUFFIXES = ["@broadcast", "@newsletter", "@g.us"];

export function shouldIngestMessageKey(key: InboundMessageKey): boolean {
  const sourceJid = key.remoteJid?.trim().toLowerCase();
  if (!sourceJid) return false;
  return !NON_CUSTOMER_JID_SUFFIXES.some((suffix) => sourceJid.endsWith(suffix));
}

type InboundMessageKey = {
  remoteJid?: string | null;
  remoteJidAlt?: string | null;
};

type MessageEnvelopeLike = {
  key: { fromMe?: boolean | null };
  pushName?: string | null;
};

export function getMessageEnvelopeMetadata(message: MessageEnvelopeLike): {
  direction: "inbound" | "outbound";
  customerName: string | null;
} {
  const direction = message.key.fromMe ? "outbound" : "inbound";
  const profileName = typeof message.pushName === "string" ? message.pushName.trim() : "";
  return {
    direction,
    customerName: direction === "inbound" && profileName ? profileName.slice(0, 255) : null,
  };
}

export function receiptStateFromStatus(status: number | null | undefined): "delivered" | "read" | null {
  if (status === 4 || status === 5) return "read";
  if (status === 3) return "delivered";
  return null;
}

type PresenceMap = Record<string, { lastKnownPresence?: string | null }>;

export function isCustomerTyping(presences: PresenceMap): boolean {
  return Object.values(presences).some(
    (presence) => presence.lastKnownPresence === "composing" || presence.lastKnownPresence === "recording",
  );
}

type AttachmentPayload = { name: string; mimetype: string; content: Buffer };
type OutboundPayloadInput = Pick<OutboxMessage, "message_type" | "body" | "voice_note">;

export function outboundWhatsappPayload(
  message: OutboundPayloadInput,
  attachment?: AttachmentPayload,
): Parameters<WASocket["sendMessage"]>[1] {
  if (!attachment) return { text: message.body };
  if (message.message_type === "image") {
    return { image: attachment.content, mimetype: attachment.mimetype, caption: message.body };
  }
  if (message.message_type === "audio") {
    return {
      audio: attachment.content,
      mimetype: attachment.mimetype,
      ptt: Boolean(message.voice_note),
    };
  }
  return {
    document: attachment.content,
    mimetype: attachment.mimetype,
    fileName: attachment.name,
    caption: message.body,
  };
}

export async function resolveInboundCustomerJid(
  key: InboundMessageKey,
  lookupPhoneForLid?: (lid: string) => Promise<string | null>,
): Promise<{ jid: string; phone: string } | null> {
  const candidates = [key.remoteJid, key.remoteJidAlt];
  if (
    !candidates.some((jid) => jid?.endsWith("@s.whatsapp.net")) &&
    key.remoteJid?.endsWith("@lid") &&
    lookupPhoneForLid
  ) {
    candidates.push(await lookupPhoneForLid(key.remoteJid));
  }
  const candidate = candidates
    .find((jid): jid is string => Boolean(jid?.endsWith("@s.whatsapp.net")));
  if (!candidate) return null;
  const user = candidate.slice(0, candidate.indexOf("@"));
  const phone = user.includes(":") ? user.slice(0, user.indexOf(":")) : user;
  if (!/^\d{7,15}$/.test(phone)) return null;
  return { jid: `${phone}@s.whatsapp.net`, phone };
}

export class BaileysAdapter implements SessionAdapter {
  private readonly logger: pino.Logger;
  private socket: WASocket | undefined;
  private pollTimer: NodeJS.Timeout | undefined;
  private polling = false;
  private unexpectedDisconnectHandler?: (error?: Error) => void;
  private readonly inbound: InboundDispatcher;
  private readonly outboundLimiter: SessionRateLimiter;

  constructor(
    private readonly sessionKey: string,
    private readonly authRoot: string,
    private readonly odoo: OdooClient,
    private readonly events: EventStore,
    private readonly pollIntervalMs: number,
    private readonly maxMediaBytes: number,
    outboundMinimumIntervalMs = 1500,
  ) {
    this.logger = pino({ level: process.env.LOG_LEVEL ?? "info" }).child({ sessionKey });
    this.inbound = new InboundDispatcher(sessionKey, events, odoo);
    this.outboundLimiter = new SessionRateLimiter(outboundMinimumIntervalMs);
  }

  async connect(): Promise<void> {
    const authDirectory = join(this.authRoot, this.sessionKey);
    await mkdir(authDirectory, { recursive: true, mode: 0o700 });
    const { state, saveCreds } = await useMultiFileAuthState(authDirectory);
    const baileysLogger = pino({ level: "warn" }).child({ sessionKey: this.sessionKey, component: "baileys" });
    // WhatsApp rejects stale WA Web client versions with "Connection Failure
    // (405, client_too_old)". Always use the latest version fetched from the
    // Baileys repo, falling back to the bundled version if the fetch fails.
    // See WhiskeySockets/Baileys#2370.
    const fetched = await fetchLatestBaileysVersion().catch(() => ({ version: undefined as unknown as [number, number, number], isLatest: false }));
    const socket = makeWASocket({
      auth: state,
      logger: baileysLogger,
      printQRInTerminal: false,
      ...(fetched?.version ? { version: fetched.version } : {}),
    });
    this.socket = socket;
    socket.ev.on("creds.update", saveCreds);
    socket.ev.on("connection.update", ({ connection, qr, lastDisconnect }) => {
      if (qr) {
        void QRCode.toDataURL(qr, { errorCorrectionLevel: "M", margin: 2, width: 360 })
          .then((dataUrl) => this.odoo.updateSession(this.sessionKey, "qr", { qr_image: dataUrl.split(",", 2)[1] }))
          .catch((error: unknown) => {
            this.logger.error({ err: error }, "Failed to publish WhatsApp QR code.");
          });
      }
      if (connection === "open") {
        void this.odoo.updateSession(this.sessionKey, "connected");
        void this.inbound.flush().catch((error: unknown) => {
          this.logger.warn({ err: error }, "Pending inbound events remain queued; retrying on the next connection.");
        });
        this.startPolling();
      }
      if (connection === "close") {
        this.stopPolling();
        const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        void this.odoo.updateSession(this.sessionKey, loggedOut ? "disabled" : "reconnect");
        if (!loggedOut) this.unexpectedDisconnectHandler?.(new Error("WhatsApp connection closed."));
      }
    });
    socket.ev.on("messages.upsert", ({ messages, type }) => {
      if (type !== "notify") return;
      for (const message of messages) {
        void this.ingest(message).catch((error: unknown) => {
          this.logger.error({ err: error, externalMessageId: message.key.id }, "Failed to ingest inbound WhatsApp message.");
        });
      }
    });
    socket.ev.on("messages.update", (updates) => {
      for (const { key, update } of updates) {
        const externalMessageId = key.id;
        const receiptState = receiptStateFromStatus(update.status);
        if (!externalMessageId || !key.fromMe || !receiptState) continue;
        void this.odoo.sendReceipt(this.sessionKey, externalMessageId, receiptState).catch((error: unknown) => {
          this.logger.warn({ err: error, externalMessageId, receiptState }, "Failed to publish message receipt to Odoo.");
        });
      }
    });
    socket.ev.on("presence.update", ({ id, presences }) => {
      void resolveInboundCustomerJid(
        { remoteJid: id },
        socket.signalRepository.lidMapping.getPNForLID.bind(socket.signalRepository.lidMapping),
      ).then((customer) => {
        if (!customer) return;
        return this.odoo.updatePresence(this.sessionKey, customer.phone, isCustomerTyping(presences));
      }).catch((error: unknown) => {
        this.logger.warn({ err: error, jid: id }, "Failed to publish customer typing presence to Odoo.");
      });
    });
  }

  async disconnect(): Promise<void> {
    this.stopPolling();
    this.socket?.end(undefined);
    this.socket = undefined;
    await this.odoo.updateSession(this.sessionKey, "disabled");
  }

  onUnexpectedDisconnect(handler: (error?: Error) => void): void {
    this.unexpectedDisconnectHandler = handler;
  }

  private async ingest(message: Parameters<typeof downloadMediaMessage>[0]): Promise<void> {
    const id = message.key.id;
    const socket = this.socket;
    // Reject WhatsApp status stories, channels and groups — they are not
    // customer conversations and must not create chats/messages.
    if (!shouldIngestMessageKey(message.key)) return;
    const customer = await resolveInboundCustomerJid(
      message.key,
      socket
        ? socket.signalRepository.lidMapping.getPNForLID.bind(socket.signalRepository.lidMapping)
        : undefined,
    );
    if (!id || !customer) return;
    const metadata = getMessageEnvelopeMetadata(message);
    const content = normalizeMessageContent(message.message);
    const body = content?.conversation ?? content?.extendedTextMessage?.text ??
      content?.imageMessage?.caption ?? content?.documentMessage?.caption ?? content?.videoMessage?.caption ?? "";
    const payload: Record<string, unknown> = {
      session_key: this.sessionKey,
      external_event_id: id,
      external_message_id: id,
      customer_phone_normalized: customer.phone,
      customer_name: metadata.customerName,
      source_jid: message.key.remoteJid,
      direction: metadata.direction,
      message_type: "text",
      body,
    };
    const media = content?.imageMessage ?? content?.documentMessage ?? content?.audioMessage;
    if (content?.videoMessage) {
      payload.message_type = "video";
      payload.mimetype = content.videoMessage.mimetype ?? "video/mp4";
      payload.filename = `video-${id}.mp4`;
    } else if (media) {
      const declaredSize = Number(media.fileLength ?? 0);
      if (declaredSize > this.maxMediaBytes) throw new Error("Inbound attachment exceeds connector media limit.");
      if (!socket) throw new Error("WhatsApp connection closed before media download.");
      const downloaded = await downloadMediaMessage(message, "buffer", {}, {
        logger: pino({ level: "warn" }),
        reuploadRequest: (candidate) => socket.updateMediaMessage(candidate),
      });
      if (downloaded.length > this.maxMediaBytes) throw new Error("Inbound attachment exceeds connector media limit.");
      if (content?.imageMessage) {
        payload.message_type = "image";
        payload.mimetype = content.imageMessage.mimetype ?? "image/jpeg";
        payload.filename = `image-${id}.jpg`;
      } else if (content?.audioMessage) {
        payload.message_type = "audio";
        payload.voice_note = Boolean(content.audioMessage.ptt);
        payload.mimetype = content.audioMessage.mimetype ?? "audio/ogg";
        payload.filename = `audio-${id}.ogg`;
      } else {
        payload.message_type = "document";
        payload.mimetype = content?.documentMessage?.mimetype ?? "application/octet-stream";
        payload.filename = content?.documentMessage?.fileName ?? `document-${id}`;
      }
      payload.content_base64 = downloaded.toString("base64");
    }
    if (!this.events.isPending(this.sessionKey, id)) {
      const queued = await this.events.append({ id, sessionKey: this.sessionKey, payload });
      if (!queued) return;
    }
    await this.inbound.flush();
  }

  private startPolling(): void {
    this.stopPolling();
    this.pollTimer = setInterval(() => void this.pollOutbox(), this.pollIntervalMs);
    void this.pollOutbox();
  }

  private stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = undefined;
  }

  private async pollOutbox(): Promise<void> {
    if (!this.socket || this.polling) return;
    this.polling = true;
    try {
      try {
        await this.inbound.flush();
      } catch (error) {
        this.logger.warn({ err: error }, "Pending inbound events remain queued; the next interval will retry.");
      }
      for (const message of await this.odoo.claimOutbox(this.sessionKey)) await this.send(message);
    } catch (error) {
      this.logger.warn({ err: error }, "Failed to poll the Odoo outbox; the next interval will retry.");
    } finally {
      this.polling = false;
    }
  }

  private async send(message: OutboxMessage): Promise<void> {
    try {
      const socket = this.socket;
      if (!socket) return;
      const jid = `${message.customer_phone.replace(/\D/g, "")}@s.whatsapp.net`;
      let attachment: AttachmentPayload | undefined;
      if (message.attachment_id) {
        attachment = await this.odoo.getAttachment(this.sessionKey, message.attachment_id);
        if (attachment.content.length > this.maxMediaBytes) throw new Error("Attachment exceeds connector media limit.");
        assertOutboundMediaAllowed(message.message_type, attachment.mimetype, attachment.content);
      }
      const payload = outboundWhatsappPayload(message, attachment);
      const sent = await this.outboundLimiter.run(() => socket.sendMessage(jid, payload));
      await this.odoo.acknowledge(message.id, this.sessionKey, { state: "sent", external_message_id: sent?.key.id });
    } catch (error) {
      await this.odoo.acknowledge(
        message.id,
        this.sessionKey,
        outboundFailureAcknowledgement(error, message.attempt_count),
      );
    }
  }
}
