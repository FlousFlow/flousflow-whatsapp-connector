# Changelog

## 1.4.0 - 2026-08-12

- Add signed dynamic session provisioning from the Odoo number form.
- Persist registered sessions atomically across container restarts.
- Keep `WHATSAPP_SESSION_KEYS` as an optional migration seed only.
- Validate generated session keys and reject mismatched or replayed registration.

## 1.3.0 - 2026-08-12

- Accept short-lived, replay-protected HMAC session controls from Odoo.
- Keep the bearer admin token available only for emergency CLI recovery.
- Enable normal Connect, QR pairing and Disconnect operations from the Odoo number form.

## 1.2.0 - 2026-08-12

- Send recorded Odoo audio as native push-to-talk messages while preserving uploaded audio.
- Preserve inbound voice-note metadata.
- Serialize outbound messages per session with configurable minimum pacing.
- Publish connector version and pending durable-event count in readiness probes.

## 1.1.0

- Add durable inbound event replay and bounded retry behavior.
- Add receipt, typing and readiness transport.
