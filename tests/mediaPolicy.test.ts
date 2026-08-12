import { describe, expect, it } from "vitest";

import { assertOutboundMediaAllowed, PermanentPolicyError } from "../src/mediaPolicy.js";

describe("outbound media policy", () => {
  it("rejects declared video before transport", () => {
    expect(() => assertOutboundMediaAllowed("video", "video/mp4", Buffer.from("safe")))
      .toThrow(PermanentPolicyError);
  });

  it("rejects MP4 signatures hidden behind a PDF MIME type", () => {
    const disguised = Buffer.concat([Buffer.alloc(4), Buffer.from("ftypisom"), Buffer.alloc(32)]);
    expect(() => assertOutboundMediaAllowed("document", "application/pdf", disguised))
      .toThrow(/video signature/i);
  });

  it("accepts MP4 audio (m4a) that starts with an ftyp magic signature", () => {
    // Browser MediaRecorder emits audio/mp4 (m4a); the container starts with
    // the same 'ftyp' bytes as video but is legitimately audio.
    const m4a = Buffer.concat([Buffer.from("ftypM4A "), Buffer.alloc(32)]);
    expect(() => assertOutboundMediaAllowed("audio", "audio/mp4;codecs=opus", m4a)).not.toThrow();
  });

  it("accepts WebM audio that starts with a webm magic signature", () => {
    const webmAudio = Buffer.concat([Buffer.from("webm"), Buffer.alloc(32)]);
    expect(() => assertOutboundMediaAllowed("audio", "audio/webm;codecs=opus", webmAudio)).not.toThrow();
  });

  it("accepts text, image, document, and audio", () => {
    for (const [type, mime] of [["text", "text/plain"], ["image", "image/png"], ["document", "application/pdf"], ["audio", "audio/ogg"]] as const) {
      expect(() => assertOutboundMediaAllowed(type, mime, Buffer.from("allowed"))).not.toThrow();
    }
  });
});
