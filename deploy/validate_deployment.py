#!/usr/bin/env python3
"""Static deployment guardrails for the WhatsApp connector Compose stack."""

from __future__ import annotations

import re
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parent
COMPOSE = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
ENV_EXAMPLE = (ROOT / "whatsapp-connector.env.example").read_text(encoding="utf-8")


def require(condition: bool, message: str) -> None:
    if not condition:
        raise SystemExit(f"deployment validation failed: {message}")


require('127.0.0.1:3100:8787' in COMPOSE, "admin port must bind to loopback only")
require('0.0.0.0:3100' not in COMPOSE, "public admin port binding is forbidden")
require('/data/sessions' in COMPOSE and '/data/queue' in COMPOSE, "persistent session and event volumes are required")
require('healthcheck:' in COMPOSE, "container healthcheck is required")
require('read_only: true' in COMPOSE and 'no-new-privileges:true' in COMPOSE, "container hardening is required")
require('condition: service_completed_successfully' in COMPOSE, "volume permissions init must complete before connector start")
require('MAX_MEDIA_BYTES: 10485760' in COMPOSE, "10 MB media policy must be explicit")
require('${WHATSAPP_CONNECTOR_IMAGE:?' in COMPOSE, "image must be explicitly versioned")
require(not re.search(r"image:\s*\S+:latest\b", COMPOSE), "floating latest image is forbidden")
require(bool(re.search(r"^\s*context:\s*\.\.\s*$", COMPOSE, re.MULTILINE)), "build context must resolve to the connector source root")

for secret in ("CONNECTOR_ADMIN_TOKEN", "FLOUSFLOW_WHATSAPP_CONNECTOR_SECRET"):
    match = re.search(rf"^{secret}=(.*)$", ENV_EXAMPLE, re.MULTILINE)
    require(bool(match) and match.group(1) == "", f"{secret} must not have a default")

print("WhatsApp deployment validation: OK")
