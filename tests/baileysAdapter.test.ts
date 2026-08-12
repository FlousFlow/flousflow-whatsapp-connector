import { describe, expect, test } from "vitest";

import {
  getMessageEnvelopeMetadata,
  isCustomerTyping,
  outboundWhatsappPayload,
  receiptStateFromStatus,
  resolveInboundCustomerJid,
} from "../src/sessions/baileysAdapter.js";

describe("resolveInboundCustomerJid", () => {
  test("accepts a direct WhatsApp user JID", async () => {
    await expect(resolveInboundCustomerJid({ remoteJid: "201001234567@s.whatsapp.net" }))
      .resolves.toEqual({ jid: "201001234567@s.whatsapp.net", phone: "201001234567" });
  });

  test("uses the phone-number alternate JID for LID-addressed users", async () => {
    await expect(resolveInboundCustomerJid({
      remoteJid: "238714869522629@lid",
      remoteJidAlt: "201001234567@s.whatsapp.net",
    })).resolves.toEqual({ jid: "201001234567@s.whatsapp.net", phone: "201001234567" });
  });

  test("looks up the phone JID when a LID message has no alternate", async () => {
    const lookup = async (lid: string) =>
      lid === "238714869522629@lid" ? "201001234567@s.whatsapp.net" : null;
    await expect(resolveInboundCustomerJid(
      { remoteJid: "238714869522629@lid" },
      lookup,
    )).resolves.toEqual({ jid: "201001234567@s.whatsapp.net", phone: "201001234567" });
  });

  test.each([
    "status@broadcast",
    "120363145172827311@newsletter",
    "120363145172827311@g.us",
    "238714869522629@lid",
  ])("rejects non-customer or unresolved JID %s", async (remoteJid) => {
    await expect(resolveInboundCustomerJid({ remoteJid })).resolves.toBeNull();
  });
});

describe("outbound WhatsApp audio", () => {
  test("sends recorded audio as a native push-to-talk voice note", () => {
    expect(outboundWhatsappPayload({
      message_type: "audio",
      body: "",
      voice_note: true,
    }, { name: "voice.webm", mimetype: "audio/webm;codecs=opus", content: Buffer.from("voice") }))
      .toMatchObject({ audio: Buffer.from("voice"), mimetype: "audio/webm;codecs=opus", ptt: true });
  });

  test("keeps uploaded audio as a regular audio attachment", () => {
    expect(outboundWhatsappPayload({
      message_type: "audio",
      body: "",
      voice_note: false,
    }, { name: "music.mp3", mimetype: "audio/mpeg", content: Buffer.from("music") }))
      .toMatchObject({ audio: Buffer.from("music"), mimetype: "audio/mpeg", ptt: false });
  });
});

describe("WhatsApp realtime event mapping", () => {
  test.each([
    [3, "delivered"],
    [4, "read"],
    [5, "read"],
  ])("maps Baileys message status %s to %s", (status, expected) => {
    expect(receiptStateFromStatus(status)).toBe(expected);
  });

  test("ignores statuses that do not prove delivery", () => {
    expect(receiptStateFromStatus(2)).toBeNull();
  });

  test("maps composing and recording presence to typing", () => {
    expect(isCustomerTyping({ a: { lastKnownPresence: "composing" } })).toBe(true);
    expect(isCustomerTyping({ a: { lastKnownPresence: "recording" } })).toBe(true);
    expect(isCustomerTyping({ a: { lastKnownPresence: "paused" } })).toBe(false);
  });
});

describe("getMessageEnvelopeMetadata", () => {
  test("keeps the WhatsApp profile name for inbound customer messages", () => {
    expect(getMessageEnvelopeMetadata({ key: { fromMe: false }, pushName: "Ahmed Ali" }))
      .toEqual({ direction: "inbound", customerName: "Ahmed Ali" });
  });

  test("classifies linked-device replies without inventing an Odoo author", () => {
    expect(getMessageEnvelopeMetadata({ key: { fromMe: true }, pushName: "Flous Flow" }))
      .toEqual({ direction: "outbound", customerName: null });
  });
});
