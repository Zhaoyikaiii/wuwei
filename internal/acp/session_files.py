"""Prelude shared by the two isolated, host-side session readers."""
import json
import os
import re
import sys
from pathlib import Path


UUID = r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"
CODEX = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
CLAUDE = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
AGY = Path.home() / ".gemini" / "antigravity-cli"


def locate(provider, sid):
    if not re.fullmatch(UUID, sid):
        return None
    if provider == "codex":
        root, pattern = CODEX / "sessions", "**/rollout-*-" + sid + ".jsonl"
    elif provider == "claude":
        root, pattern = CLAUDE / "projects", "*/" + sid + ".jsonl"
    elif provider == "agy":
        root, pattern = AGY / "brain", sid + "/.system_generated/logs/transcript.jsonl"
    else:
        return None
    # Reject even in-tree aliases to a different session.
    root = root.resolve()
    matches = [p for p in root.glob(pattern) if p.is_file() and p.resolve() == p]
    if len(matches) > 1:
        raise ValueError("ambiguous")
    return matches[0] if matches else None
