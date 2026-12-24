"""Only return the most recent Codex quota snapshot, never the conversation."""
import json
import os
from datetime import datetime, timezone
from pathlib import Path

root = (Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "sessions").resolve()
files = []
for path in root.glob("*/*/*/rollout-*.jsonl"):
    try:
        if path.is_file():
            files.append((path.stat().st_mtime, path))
    except FileNotFoundError:
        continue


def latest(path, modified):
    with path.open("rb") as stream:
        size = stream.seek(0, 2)
        stream.seek(max(0, size - 512 * 1024))
        for line in reversed(stream.read().splitlines()):
            if b'"rate_limits"' not in line or b'"token_count"' not in line:
                continue
            try:
                event = json.loads(line)
                data = event.get("payload") or {}
                limits = data.get("rate_limits") or {}
                if event.get("type") != "event_msg" or data.get("type") != "token_count" or limits.get("limit_id") not in (None, "codex"):
                    continue
                if not (limits.get("primary") or limits.get("secondary")):
                    continue
                stamp = event.get("timestamp") or ""
                ts = datetime.fromisoformat(stamp.replace("Z", "+00:00")).timestamp() if stamp else modified
                return ts, {key: {k: value.get(k) for k in ("window_minutes", "used_percent", "resets_at")}
                            for key in ("primary", "secondary") if (value := limits.get(key))}
            except (ValueError, AttributeError, TypeError):
                continue


best, snapshot = 0, {}
for modified, path in sorted(files, reverse=True)[:12]:
    if modified < best:
        break
    try:
        if root not in path.resolve().parents:
            continue
        result = latest(path, modified)
    except FileNotFoundError:
        continue
    if result and result[0] > best:
        best, snapshot = result
        snapshot["updated"] = datetime.fromtimestamp(best, timezone.utc).isoformat()
print(json.dumps(snapshot))
