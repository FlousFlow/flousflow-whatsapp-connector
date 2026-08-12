export type AllowedMessageType = "text" | "image" | "document" | "audio";

export class PermanentPolicyError extends Error {
  readonly permanent = true;
}

const ALLOWED_TYPES = new Set<AllowedMessageType>(["text", "image", "document", "audio"]);
const VIDEO_MIME_PREFIX = "video/";

export function assertOutboundMediaAllowed(type: string, mimeType: string, content: Buffer): asserts type is AllowedMessageType {
  if (!ALLOWED_TYPES.has(type as AllowedMessageType)) {
    throw new PermanentPolicyError(`Message type '${type}' is not allowed.`);
  }
  const normalizedMime = mimeType.toLowerCase();
  if (normalizedMime.startsWith(VIDEO_MIME_PREFIX)) {
    throw new PermanentPolicyError("Video MIME types are not allowed.");
  }
  // Explicit audio MIME types are always allowed: WebM and MP4 audio files
  // (e.g. browser MediaRecorder output) legitimately start with the same
  // 'ftyp'/'webm' magic bytes as video containers. Only sniff for a disguised
  // video when the MIME type is NOT audio (e.g. a video renamed to PDF).
  const isExplicitAudio = normalizedMime.startsWith("audio/");
  if (!isExplicitAudio) {
    const sample = content.subarray(0, 64);
    if (sample.indexOf(Buffer.from("ftyp")) >= 0 || sample.indexOf(Buffer.from("webm")) >= 0) {
      throw new PermanentPolicyError("A video signature was detected in the attachment.");
    }
  }
}
