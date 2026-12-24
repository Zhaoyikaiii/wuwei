"""Read only the requested CLI records, on the machine that owns them."""
import json
import os
import re
import sys
from collections import deque
from pathlib import Path


def locate(provider, sid):
    if provider == "codex":
        root = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "sessions"
        pattern = "*/*/*/rollout-*-" + sid + ".jsonl"
    else:
        root = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude") / "projects"
        pattern = "*/" + sid + ".jsonl"
    base = root.resolve()
    matches = [p for p in root.glob(pattern) if base in p.resolve().parents]
    return matches[0] if len(matches) == 1 else None


# Only assistant text. Omit code blocks, terminal output and credential-like lines.
private = re.compile(r"(?i)(bearer\s|password|passwd|api[-_ ]?key|token\s*[:=]|secret|private key|sk-[\w-]{12}|密码|密钥|令牌)")
result = re.compile(r"(?i)(完成|解决|修复|通过|失败|阻塞|待办|仍需|尚未|下一步|建议|原因|结论|决定|fixed|passed|failed|blocked|remaining|next step|decision)")


def extract(text, preview=False):
    text = re.sub(r"(?ms)^\s*(?:\x60{3}|~~~).*?(?:^\s*(?:\x60{3}|~~~)|\Z)", "", text)
    lines = []
    for line in text.splitlines():
        line = line.strip(" *#-\t")
        if not line or (not preview and len(line) < 6) or private.search(line) or line.startswith(("$ ", ">", "|", "{", "[")):
            continue
        lines.append(line[:220])
    if preview:
        return "\n".join(lines)[:1200]
    return [line for line in lines if result.search(line)][:3] or lines[:1]


def read(ref, highlights):
    provider, sid = ref["provider"], ref["id"]
    path = locate(provider, sid)
    if not path:
        return {"issue": "missing"}
    total = None
    messages = {}
    answers = deque(maxlen=4)
    with path.open("rb") as f:
        for line in f:
            if provider == "codex":
                if b'"token_count"' not in line and not (highlights and (b'"agent_message"' in line or b'"assistant"' in line)):
                    continue
            elif b'"assistant"' not in line:
                continue
            try:
                event = json.loads(line)
            except (ValueError, UnicodeError):
                if not line.endswith(b"\n"):
                    continue
                return {"issue": "invalid"}
            if provider == "codex" and event.get("type") == "event_msg":
                p = event["payload"]
                if p.get("type") == "token_count":
                    usage = (p.get("info") or {}).get("total_token_usage") or {}
                    if "total_tokens" in usage:
                        total = max(total or 0, usage["total_tokens"])
                if highlights and p.get("type") == "agent_message" and p.get("phase") in (None, "final_answer"):
                    answers.append(p.get("message") or "")
            elif highlights and provider == "codex" and event.get("type") == "response_item":
                p = event["payload"]
                if p.get("role") == "assistant" and p.get("type") == "message" and p.get("phase") in (None, "final_answer"):
                    answers.append("\n".join(c["text"] for c in p["content"] if c.get("type") == "output_text"))
            elif provider == "claude" and event.get("type") == "assistant" and not event.get("isSidechain"):
                m = event["message"]
                usage = m.get("usage")
                if usage:
                    counts = sum(usage.get(k) or 0 for k in ("input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))
                    key = m.get("id") or event["uuid"]
                    messages[key] = max(messages.get(key, 0), counts)
                if highlights:
                    for block in m.get("content") or []:
                        if isinstance(block, dict) and block.get("type") == "text":
                            answers.append(block["text"])
    if messages:
        total = sum(messages.values())
    points = list(dict.fromkeys(point for text in reversed(answers) for point in extract(text)))
    latest = extract(answers[-1], preview=True) if answers else ""
    return {"tokens": total, "highlights": points[:4], "latest": latest, "issue": "no_usage" if total is None else ""}


def report(ref, highlights):
    try:
        return read(ref, highlights)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return {"issue": "invalid"}


request = json.load(sys.stdin)
json.dump([report(ref, request["highlights"]) for ref in request["sessions"]], sys.stdout)
