"""Read a bounded tail. Project tool fields, opt-in progress and opt-in dialogue."""
import datetime
import subprocess
import time
from collections import namedtuple


SHELLS = ("zsh", "bash", "sh", "fish")
PROVIDERS = ("codex", "claude", "agy")
HERDR_HOLDERS = ("herdr-core", "wuwei-hostd", "hc")
Process = namedtuple("Process", "pid parent group foreground tty started name")


def run(args):
    for attempt in range(2):
        try:
            return subprocess.check_output(args, stderr=subprocess.DEVNULL, timeout=.35,
                                           env=dict(os.environ, LC_ALL="C")).decode("utf-8", "replace")
        except subprocess.TimeoutExpired:
            if attempt or args[0] != "ps":
                raise


def processes(flag, value):
    # No argv, environment, or system-wide process search.
    rows = run(["ps", flag, value, "-o", "pid=,ppid=,pgid=,tpgid=,tty=,lstart=,comm="])
    for row in rows.splitlines():
        fields = row.split(None, 10)
        if len(fields) == 11:
            started = time.mktime(time.strptime(" ".join(fields[5:10]), "%a %b %d %H:%M:%S %Y"))
            yield Process(*fields[:5], int(started * 1000), Path(fields[10]).name)


def terminal_matches(root, created):
    if abs(root.started - created) <= 5000:
        return True
    # Linux ps reconstructs wall time from uptime, which can drift after
    # WSL suspends. Require the original PTY on the shell's stdin instead.
    if sys.platform.startswith("linux") and re.fullmatch(r"pts/\d+", root.tty):
        tty = Path("/dev") / root.tty
        try:
            if not tty.samefile("/proc/" + root.pid + "/fd/0"):
                return False
            if abs(tty.stat().st_ctime * 1000 - created) <= 5000:
                return True
        except OSError:
            return False
    # A persistent (keep=true) Herdr terminal can restart its shell later under
    # the same address while preserving the original created_ms. Verify that the
    # shell started at or after created_ms and is a direct child of a Herdr holder.
    if root.started >= created - 5000 and root.parent not in ("0", "1"):
        parent = next(processes("-p", root.parent), None)
        if parent and parent.pid == root.parent and parent.name in HERDR_HOLDERS:
            return True
    return False


def foreground(req):
    pid = str(req["pid"])
    root = next(processes("-p", pid), None)
    if not root or root.pid != pid or not terminal_matches(root, req["created_ms"]):
        return None
    if root.name in PROVIDERS:
        return (root, root) if root.name == req["provider"] else None
    if (root.name not in SHELLS or req["provider"] not in (root.name, *PROVIDERS)
            or not re.fullmatch(r"[\w/.-]+", root.tty) or root.foreground in ("-1", "0", root.group)):
        return None
    # A shell can be hours older than its current foreground job. Do not
    # follow background jobs, nested tool subprocesses or shared servers.
    candidates = [p for p in processes("-t", root.tty)
                  if p.tty == root.tty and p.group == p.foreground == root.foreground
                  and p.name in PROVIDERS]
    if len(candidates) > 1:
        raise ValueError("ambiguous")
    if not candidates:
        return None
    child = candidates[0]
    if child.parent != root.pid or child.pid != root.foreground or child.started < root.started:
        return None
    if req["provider"] not in (root.name, child.name):
        raise ValueError("ambiguous")
    return root, child


def process_files(root, child):
    if sys.platform.startswith("linux"):
        cwd = ""
        for pid in (child.pid, root.pid):
            try:
                cwd = os.readlink("/proc/" + pid + "/cwd")
                break
            except OSError:
                pass
        # Direct /proc/<pid>/fd inspection avoids lsof subprocess timeouts under load.
        fd_dir = "/proc/" + child.pid + "/fd"
        try:
            entries = []
            for fd in os.listdir(fd_dir):
                try:
                    entries.append("n" + os.readlink(fd_dir + "/" + fd))
                except OSError:
                    continue
            if entries:
                return cwd, entries
        except OSError:
            pass
        try:
            files = run(["lsof", "-nP", "-a", "-p", child.pid, "-Ffn"]).splitlines()
        except (OSError, subprocess.SubprocessError):
            files = []
        return cwd, files
    try:
        files = run(["lsof", "-nP", "-a", "-p", child.pid, "-Ffn"]).splitlines()
    except (OSError, subprocess.SubprocessError):
        files = []
    cwd = next((line[1:] for prev, line in zip(files, files[1:])
                if prev == "fcwd" and line.startswith("n/")), "")
    return cwd, files


def process_thread(provider, files):
    if provider == "agy":
        root = re.escape(str(AGY.resolve()))
        pattern = root + r"/(?:presence/(" + UUID + r")\.lock|brain/(" + UUID + r")/\.system_generated/logs/transcript\.jsonl)"
    elif provider == "codex":
        pattern = re.escape(str((CODEX / "sessions").resolve())) + r"/.*/rollout-[^/]+-(" + UUID + r")\.jsonl"
    else:
        pattern = re.escape(str((CLAUDE / "projects").resolve())) + r"/[^/]+/(" + UUID + r")\.jsonl"
    ids = {m[m.lastindex] for line in files if (m := re.fullmatch("n" + pattern, line))}
    if len(ids) > 1:
        raise ValueError("ambiguous")
    return next(iter(ids), "")


def tui_markers(files):
    # Desktop can own the rollout while the CLI holds only its private TUI
    # log. Its filename is a process UUID, NOT a thread ID. Read only event
    # timestamps from the bounded tail, never match or export message text.
    root = (CODEX / "log/tui").resolve()
    pattern = "n(" + re.escape(str(root)) + "/" + UUID + r"\.\d+\.log)"
    logs = {Path(m[1]) for line in files if (m := re.fullmatch(pattern, line))}
    if len(logs) > 1:
        raise ValueError("ambiguous")
    if not logs:
        return []
    path = logs.pop()
    if path.resolve() != path or not path.is_file():
        return []
    with path.open("rb") as f:
        size = f.seek(0, os.SEEK_END)
        f.seek(max(0, size - 1024 * 1024))
        data = f.read(1024 * 1024)
    stamps = re.findall(rb"(?m)^([\dT:.\-]+Z) +DEBUG ConsolidateAgentMessage:", data)
    return [timestamp(s.decode("ascii")) for s in stamps[-3:]]


CODEX_TITLE_PREFIX = re.compile(r"^(?:\[[^\]]{1,16}\]\s+[^|]{1,48}\s+\|\s+)+")
CODEX_STATUS_GLYPH = re.compile(r"^(?:[\u2800-\u28ff◐◑◒◓◴◵◶◷●•✓✔✗✖✳✴✦✧⚡⚠⏳]+|\[\s*[!✓✔✗×?•*.]\s*\])\s+")


def codex_title_candidates(title, cwd):
    suffix = " | " + Path(cwd).name
    if not title.endswith(suffix):
        return []
    raw = title[:-len(suffix)].strip()
    if not raw:
        return []
    out = [raw]

    def add(value):
        value = value.strip()
        if value and value not in out:
            out.append(value)

    stripped = CODEX_TITLE_PREFIX.sub("", raw)
    add(stripped)
    add(CODEX_STATUS_GLYPH.sub("", raw))
    add(CODEX_STATUS_GLYPH.sub("", stripped))
    if " | " in raw:
        tail = raw.rsplit(" | ", 1)[-1]
        add(tail)
        add(CODEX_STATUS_GLYPH.sub("", tail))
    return out


def codex_binding(req, cwd, child=None, files=()):
    import sqlite3
    if not os.path.isabs(cwd):
        return "", []
    title = req.get("title", "")
    names = codex_title_candidates(title, cwd)
    markers = []
    queries = []
    if names:
        queries = [("name=?", (candidate,)) for candidate in names]
    elif child and title in ("", Path(cwd).name) and cwd == req.get("cwd"):
        markers = tui_markers(files)
        if len(markers) != 3 or not 0 < markers[0] < markers[1] < markers[2]:
            return "", []
        # A unique launch window is only a candidate. collect() must also
        # verify the last three TUI events against this exact rollout.
        queries = [("created_at_ms BETWEEN ? AND ?", (child.started, child.started + 5000))]
    else:
        return "", []
    path = CODEX / "state_5.sqlite"
    if not path.is_file() or path.is_symlink():
        return "", []
    rows = []
    try:
        db = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=.25)
        try:
            for where, values in queries:
                rows = db.execute("""SELECT id, created_at_ms FROM threads
                    WHERE cwd=? AND archived=0 AND thread_source='user' AND created_at_ms>=? AND """ + where + " LIMIT 2",
                                  (cwd, req["created_ms"], *values)).fetchall()
                if rows:
                    break
        finally:
            db.close()
    except sqlite3.Error:
        return "", []
    if len(rows) > 1:
        raise ValueError("ambiguous")
    if rows and rows[0][1] >= req["created_ms"]:
        return rows[0][0], markers
    return "", []


def process_binding(req, binding):
    root, child = binding
    # A busy index or an incomplete lsof snapshot can hide the CLI's
    # private TUI log. Retry once with fresh evidence for the SAME process.
    for attempt in range(2):
        if attempt:
            time.sleep(.05)
            if foreground(req) != binding:
                raise ValueError("ambiguous")
        cwd, files = process_files(root, child)
        bound = process_thread(child.name, files)
        if bound or child.name != "codex":
            return bound, []
        sid, markers = codex_binding(req, cwd, child, files)
        if sid:
            return sid, markers
    return "", []


# Scrub structured fields before serializing and unstructured text BEFORE
# clipping or taking a summary line. Never return the raw provider event.
MASK = "•••"
KEY = (r"(?:authorization|cookie|api[-_ ]?key|access[-_ ]?key|token|password|passwd|pwd|"
       r"secret(?:[-_ ]?key)?|private[-_ ]?key|credentials?|密码|密钥|令牌)")
SENSITIVE = re.compile(KEY + r"$", re.I)
PRIVATE_KEY = re.compile(r"-----BEGIN [^-]*PRIVATE KEY-----.*?(?:-----END [^-]*PRIVATE KEY-----|\Z)", re.S)
SECRET = re.compile(
    r"""(?ix)
    \b(?:authorization|proxy-authorization|cookie|set-cookie)["']?\s*[:=]\s*[^\r\n]+
    |(?:\b|_)[a-z0-9_-]{0,48}""" + KEY + r"""["']?\s*(?:[:=]\s*|\s+(?![&|;])|,\s*["']?)(?:bearer\s+|basic\s+)?
      (?:"(?:\\.|[^"\\])*(?:"|\Z)|'[^']*(?:'|\Z)|[^\s,;]+)
    |\b(?:bearer|basic)\s+[\w.+/=-]+
    |\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AIza|AKIA|ASIA)[\w.-]{4,}
    |\beyJ[\w-]+\.[\w-]+\.[\w-]+
    |://[^/\s:@]*:[^/\s@]+@
    |(?<!\S)(?:--(?:user|cookie)(?:=|\s+)|-[ub]\s*)
      (?:"(?:\\.|[^"\\])*(?:"|\Z)|'[^']*(?:'|\Z)|[^\s]+)
    """)
ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]|[\x00-\x08\x0b-\x1f\x7f]")


def redact(text):
    text = ANSI.sub("", text.replace("\r", "\n"))
    # Commands can embed credential assignments inside escaped JSON.
    if '\\"' in text and SECRET.search(text.replace('\\"', '"')):
        text = text.replace('\\"', '"')
    return SECRET.sub(MASK, PRIVATE_KEY.sub(MASK, text))


def scrub(value):
    if isinstance(value, dict):
        return {redact(k): MASK if SENSITIVE.search(k) else scrub(v) for k, v in value.items()}
    if isinstance(value, list):
        return [MASK if i and isinstance(value[i - 1], str) and (
                    SENSITIVE.search(value[i - 1]) or value[i - 1] in ("-u", "--user", "-b", "--cookie"))
                else scrub(v) for i, v in enumerate(value)]
    return redact(value) if isinstance(value, str) else value


def clip(text, limit):
    text = text.strip()
    return text if len(text) <= limit else text[:limit - 1] + "…"


def stringify(value):
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")) if value is not None else ""


def decode(value, *, string=False):
    # Some providers serialize an already serialized argument or result.
    for _ in range(2):
        if not isinstance(value, str) or not value.lstrip().startswith('"' if string else ("{", "[", '"')):
            break
        try:
            value = json.loads(value)
        except ValueError:
            break
    return value


def agy_value(value, string):
    # agy truncates the *encoded* field at a byte boundary, before the
    # closing quote. Decode only a complete prefix, including when the cut
    # falls inside an escape. Never guess the missing command suffix.
    if isinstance(value, str) and value.startswith('"'):
        cut = re.search(r"\n<truncated \d+ bytes>\Z", value)
        if cut:
            prefix = value[:cut.start()]
            for n in range(6):  # up to an incomplete \uXXXX
                try:
                    return json.loads(prefix[:len(prefix) - n] + '"') + cut[0]
                except ValueError:
                    continue
    return decode(value, string=string)


def argument_preview(args):
    # Clip values only after redaction. Cutting the serialized object would
    # turn a whole command back into an unusable string of JSON escapes.
    limit = 8192
    text = stringify(args)
    if len(text) <= limit:
        return text
    if not isinstance(args, (dict, list)):
        return clip(text, limit)
    is_list = isinstance(args, list)
    preview = [] if is_list else {}
    remaining = limit - 2  # braces or brackets
    for key, value in (enumerate(args) if is_list else args.items()):
        remaining -= bool(preview)
        if not is_list:
            remaining -= len(json.dumps(key, ensure_ascii=False)) + 1
        size = len(json.dumps(value, ensure_ascii=False, separators=(",", ":")))
        if size <= remaining:
            if is_list:
                preview.append(value)
            else:
                preview[key] = value
            remaining -= size
            continue
        if remaining >= 3:
            prefix = value[:remaining - 3] if isinstance(value, str) else ""
            while len(json.dumps(prefix, ensure_ascii=False)) + 1 > remaining:
                prefix = prefix[:len(prefix) // 2]
            if is_list:
                preview.append(prefix + "…")
            else:
                preview[key] = prefix + "…"
        break
    return stringify(preview)


def arguments(name, raw, provider):
    # Stdin may be a literal, a malformed JSON fragment or a JS expression.
    # Never display it, even when the provider truncated the field.
    if re.search(r"(?:^|[.:_])(?:write_stdin|send_input|send_keys|send_command_input)$", name, re.I):
        return name, MASK
    args = decode(raw)
    if name == "exec":
        sensitive = re.search(r"\b(write_stdin|send_input|send_keys|send_command_input)\b", stringify(args), re.I)
        if sensitive:
            return sensitive[1], MASK
    if isinstance(args, str) and args.lstrip().startswith(("{", "[")):
        return "", MASK
    if isinstance(args, dict):
        fields = ("cmd", "command", "CommandLine", "Path", "Target", "Replacement")
        if provider == "agy":
            args = {k: agy_value(v, k in fields) for k, v in args.items()}
        else:
            for key in fields:
                if key in args:
                    args[key] = decode(args[key], string=True)
    args = scrub(args)
    summary = ""
    if isinstance(args, dict):
        paths = ("file_path", "filePath", "path", "Path", "AbsolutePath", "TargetFile")
        for key in ("cmd", "command", "CommandLine", "pattern", "query", "Query", *paths,
                    "url", "ToolName", "toolSummary", "description", "Action"):
            value = args.get(key)
            if value:
                if (isinstance(value, list) and len(value) == 3 and value[1] in ("-c", "-lc")
                        and Path(str(value[0])).name in ("sh", "bash", "zsh", "fish")):
                    value = value[2]
                summary = " ".join(map(str, value)) if isinstance(value, list) else stringify(value)
                if key in paths and len(summary) > 24:
                    summary = "/".join(re.split(r"[/\\]", summary)[-2:])
                break
        if not summary and args.get("patch"):
            summary = stringify(args["patch"])
        if not summary and name == "update_steps" and isinstance(args.get("steps"), list):
            summary = str(len(args["steps"])) + " steps"
    elif isinstance(args, str):
        summary = args
    if name == "exec":
        # Some Codex rollouts wrap commands in a JS tool. Extract only a
        # literal from the scrubbed input. Never evaluate transcript code.
        command = re.search(r"""\bexec_command\(\s*\{\s*["']?cmd["']?\s*:\s*(["'`])(.*?)\1""", summary, re.S)
        if command:
            summary = command[2]
    if name == "apply_patch":
        path = re.search(r"(?m)^\*\*\* (?:Update|Add|Delete) File: (.+)$", summary)
        if path:
            summary = path[1]
    return clip(" ".join(summary.split()), 160), argument_preview(args)


def timestamp(value):
    if isinstance(value, (int, float)):
        return int(value if value > 1e11 else value * 1000)
    if not isinstance(value, str):
        return 0
    try:
        return round(datetime.datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)
    except (ValueError, OverflowError):
        return 0


def result_text(value):
    if isinstance(value, list):
        return "\n".join(b["text"] for b in value if isinstance(b, dict) and
                         b.get("type") in ("text", "input_text", "output_text") and isinstance(b.get("text"), str))
    return stringify(value)


def duration_ms(event, metadata=None):
    duration = event.get("duration_ms")
    if duration is None and isinstance(metadata, dict) and isinstance(metadata.get("duration_seconds"), (int, float)):
        duration = round(metadata["duration_seconds"] * 1000)
    if isinstance(event.get("duration"), dict):
        d = event["duration"]
        duration = d.get("secs", 0) * 1000 + d.get("nanos", 0) // 1000000
    return duration


def finish(call, at, event, output):
    if call is None:
        return
    status = str(event.get("status", "")).lower()
    if status in ("running", "in_progress", "started"):
        return
    text = result_text(output)
    obj = decode(text)
    if isinstance(obj, dict):
        text = stringify(scrub(obj))
        if "output" in obj and ("metadata" in obj or "exit_code" in obj):
            text = result_text(scrub(obj["output"]))
    else:
        text = stringify(scrub(obj)) if isinstance(obj, list) else obj
        obj = {}
    metadata = obj.get("metadata")
    code = event.get("exit_code", obj.get("exit_code"))
    if code is None and isinstance(metadata, dict):
        code = metadata.get("exit_code")
    match = re.search(r"(?im)^(?:Process exited with code|Exit code:|exit_code:)\s*(-?\d+)", text)
    if code is None and match:
        code = int(match[1])
    if status in ("stopped", "cancelled", "canceled", "interrupted", "aborted"):
        call["state"] = "stopped"
    elif (status in ("failed", "error", "declined", "rejected") or event.get("is_error") or
          event.get("error") or obj.get("error") or obj.get("is_error") or code not in (0, "0", None)):
        call["state"] = "failed"
    else:
        call["state"] = "completed"
    duration = duration_ms(event, metadata)
    if isinstance(duration, (int, float)) and duration >= 0:
        at = call["started_ms"] + round(duration)
    if at >= call["started_ms"]:
        call["completed_ms"] = at
    if text:
        # Codex wraps command output in a short execution header.
        text = redact(text)
        if text.startswith(("Chunk ID:", "Wall time:", "Exit code:")) and "\nOutput:\n" in text:
            text = text.split("\nOutput:\n", 1)[1] or text
        call["output"] = clip(text, 600)


def records(path, codex_id):
    with path.open("rb") as f:
        size = f.seek(0, os.SEEK_END)
        start = max(0, size - 8 * 1024 * 1024)
        if start and codex_id:
            f.seek(0)
            header = f.readline(256 * 1024)
            try:
                meta = json.loads(header)
            except (ValueError, RecursionError):
                raise ValueError("ambiguous")
            if (not header.endswith(b"\n") or not isinstance(meta, dict) or meta.get("type") != "session_meta"
                    or not isinstance(meta.get("payload"), dict) or meta["payload"].get("id") != codex_id):
                raise ValueError("ambiguous")
        f.seek(max(0, start - 1))
        partial = start and f.read(1) != b"\n"
        lines = f.read(size - start).split(b"\n")
    if partial:
        lines[0] = b""
    for line in lines:
        if not line:
            continue
        try:
            event = json.loads(line)
        except (ValueError, RecursionError):
            continue  # partial write
        if isinstance(event, dict):
            yield event


AGY_USER_WRAPPER = re.compile(r"<USER_REQUEST>\s*(.*?)(?:</USER_REQUEST>|<(?:ADDITIONAL_METADATA|CONTEXT_SUMMARY|SYSTEM_MESSAGE|MEMORY)\b|\Z)", re.S)
AGY_META_TAIL = re.compile(r"\s*<(?:ADDITIONAL_METADATA|CONTEXT_SUMMARY|SYSTEM_MESSAGE|MEMORY)\b.*\Z", re.S)
AGY_BG_START = re.compile(r"Tool is running as a background task with task id:\s*(\S+)")
AGY_BG_END = re.compile(r'Task id "([^"]+)" (finished|was canceled|was cancelled) with result:')
AGY_EXIT_CODE = re.compile(r"Command exited with code\s*(-?\d+)")
CODEX_USER_SKIP = (
    "# AGENTS.md instructions", "<INSTRUCTIONS>", "<environment_context>",
    "<turn_aborted>", "<collaboration_mode>", "<permissions instructions>",
    "<app-context>", "<user_instructions>", "<skill>",
)
CLAUDE_USER_SKIP = (
    "<command-name>", "<local-command-stdout>", "<local-command-caveat>",
    "<system-reminder>", "<task-notification>",
)


def agy_user_text(raw):
    if not isinstance(raw, str):
        return ""
    match = AGY_USER_WRAPPER.search(raw)
    text = match[1] if match else AGY_META_TAIL.sub("", raw)
    return text.strip()


def clean_dialogue_text(raw, limit):
    if not isinstance(raw, str):
        return ""
    text = clip(redact(raw), limit)
    return text if text and text != MASK else ""


MODEL_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,63}$")
MAX_CONTEXT_TOKENS = (1 << 53) - 1


def clean_model(raw):
    if isinstance(raw, str):
        value = raw.strip()
        if MODEL_RE.fullmatch(value):
            return value
    return ""


def positive_int(raw):
    if isinstance(raw, int) and not isinstance(raw, bool) and 0 < raw <= MAX_CONTEXT_TOKENS:
        return raw
    return 0


def model_context_window(provider, model):
    low = (model or "").lower()
    if "claude" in low or provider == "claude":
        return 1_000_000 if ("1m" in low or "1000k" in low) else 200_000
    if "gemini" in low or provider == "agy" or any(k in low for k in ("neon", "carbon", "helium", "hydrogen", "argon")):
        return 1_000_000
    if any(k in low for k in ("gpt-", "codex", "o1", "o3", "o4")) or provider == "codex":
        return 258_400
    return 0


def collect(path, req, sid, markers):
    messages = []
    progress = []
    dialogue = []
    ctx = None
    ctx_model = ""
    want_dialogue = req.get("transcript") is True
    provider = req["provider"]
    calls = {}
    bg_tasks = {}

    def record_context(used, window, model):
        nonlocal ctx
        if not (0 < used <= MAX_CONTEXT_TOKENS):
            return
        entry = dict(used=used)
        if window:
            entry["window"] = window
        if model:
            entry["model"] = model
        ctx = entry

    def push_dialogue(at, role, raw, limit):
        if not want_dialogue or not at or at < req["created_ms"] or role not in ("user", "assistant"):
            return
        text = clean_dialogue_text(raw, limit)
        if not text:
            return
        if dialogue and dialogue[-1]["role"] == role and dialogue[-1]["text"] == text and abs(dialogue[-1]["at"] - at) <= 5000:
            return
        dialogue.append(dict(at=at, role=role, text=text))
        if len(dialogue) > 24:
            del dialogue[:-24]

    def begin(key, name, raw, at):
        if not key or not isinstance(name, str) or not re.fullmatch(r"[\w.:-]{1,120}", name) or redact(name) != name:
            return
        if key in calls or not at or at < req["created_ms"]:
            return
        call = dict(name=name, state="started", started_ms=at)
        if provider == "agy":
            call["call_id"] = "step-" + str(key)
        elif isinstance(key, str) and re.fullmatch(r"[\w.:-]{1,128}", key) and redact(key) == key:
            call["call_id"] = key
        call["summary"], call["args"] = arguments(name, raw, provider)
        calls[key] = call
        if len(calls) > 40:
            del calls[next(iter(calls))]

    for e in records(path, sid if provider == "codex" else None):
        kind = e.get("type")
        at = timestamp(e.get("timestamp") or e.get("created_at"))
        if provider == "codex":
            p = e.get("payload") or {}
            if kind == "session_meta" and (not isinstance(p, dict) or p.get("id") != sid):
                raise ValueError("ambiguous")
            if kind == "turn_context" and isinstance(p, dict):
                ctx_model = clean_model(p.get("model")) or ctx_model
                continue
            if kind not in ("response_item", "event_msg") or not isinstance(p, dict):
                continue
            if kind == "event_msg" and p.get("type") == "token_count":
                info = p.get("info")
                if isinstance(info, dict):
                    last = info.get("last_token_usage")
                    used = positive_int(last.get("total_tokens")) if isinstance(last, dict) else 0
                    if not used and isinstance(last, dict):
                        used = positive_int(last.get("input_tokens"))
                    window = positive_int(info.get("model_context_window")) or model_context_window("codex", ctx_model)
                    record_context(used, window, ctx_model)
                continue
            if kind == "response_item" and p.get("type") == "message" and p.get("role") == "assistant":
                if markers:
                    messages.append(at)
                # Only explicit public updates. Do not infer progress from reasoning,
                # tool inputs, final answers, or older records without a phase.
                if (req.get("progress") is True and at >= req["created_ms"] and p.get("phase") == "commentary"
                        and p.get("channel") in (None, "commentary") and p.get("recipient") in (None, "all")
                        and isinstance(p.get("content"), list)):
                    text = "\n".join(b["text"] for b in p["content"] if isinstance(b, dict)
                                     and b.get("type") == "output_text" and isinstance(b.get("text"), str))
                    text = clip(redact(text), 600)
                    if text and MASK not in text:
                        progress.append(dict(at=at, text=text))
                        progress = progress[-12:]
                if (want_dialogue and p.get("phase") in ("commentary", "final_answer", None)
                        and p.get("channel") in (None, "commentary", "final")
                        and p.get("recipient") in (None, "all") and isinstance(p.get("content"), list)):
                    text = "\n".join(b["text"] for b in p["content"] if isinstance(b, dict)
                                     and b.get("type") == "output_text" and isinstance(b.get("text"), str))
                    push_dialogue(at, "assistant", text, 8192)
            elif kind == "response_item" and p.get("type") == "message" and p.get("role") == "user":
                if want_dialogue and isinstance(p.get("content"), list):
                    parts = [b["text"].strip() for b in p["content"] if isinstance(b, dict)
                             and b.get("type") in ("input_text", "text") and isinstance(b.get("text"), str)
                             and b["text"].strip() and not b["text"].lstrip().startswith(CODEX_USER_SKIP)]
                    if parts:
                        push_dialogue(at, "user", "\n\n".join(parts), 4096)
            elif kind == "event_msg" and p.get("type") == "user_message":
                push_dialogue(at, "user", p.get("message"), 4096)
            key, typ = p.get("call_id"), p.get("type")
            if typ in ("function_call", "custom_tool_call"):
                begin(key, p.get("name"), p.get("arguments", p.get("input")), at)
            elif typ in ("function_call_output", "custom_tool_call_output"):
                call = calls.get(key)
                if call and call["state"] == "started":
                    finish(call, at, p, p.get("output") or p.get("error"))
                elif call and not call.get("output"):
                    call["output"] = clip(redact(result_text(p.get("output"))), 600)
            elif typ in ("exec_command_begin", "exec_command_end"):
                start = at
                if typ == "exec_command_end" and key not in calls:
                    start -= duration_ms(p) or 0
                begin(key, "exec_command", {"command": p.get("command")}, start)
                if typ == "exec_command_end":
                    finish(calls.get(key), at, p, p.get("aggregated_output") or p.get("stderr") or p.get("stdout"))
            elif typ in ("task_complete", "turn_aborted", "task_started"):
                for call in calls.values():
                    if call["state"] == "started":
                        call["state"] = "stopped"
        elif provider == "claude":
            if e.get("isSidechain") or kind not in ("assistant", "user") or e.get("sessionId", sid) != sid:
                continue
            msg = e.get("message") or {}
            if kind == "assistant" and isinstance(msg, dict):
                ctx_model = clean_model(msg.get("model")) or ctx_model
                usage = msg.get("usage")
                if isinstance(usage, dict):
                    used = sum(
                        positive_int(usage.get(k))
                        for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")
                    )
                    record_context(used, model_context_window("claude", ctx_model), ctx_model)
            content = msg.get("content") if isinstance(msg, dict) else None
            if want_dialogue and not e.get("isMeta"):
                if kind == "user":
                    if isinstance(content, str):
                        raw_user = content.strip()
                    elif isinstance(content, list):
                        raw_user = "\n\n".join(b["text"].strip() for b in content if isinstance(b, dict)
                                               and b.get("type") == "text" and isinstance(b.get("text"), str)
                                               and b["text"].strip())
                    else:
                        raw_user = ""
                    if raw_user and not raw_user.lstrip().startswith(CLAUDE_USER_SKIP):
                        push_dialogue(at, "user", raw_user, 4096)
                elif kind == "assistant" and isinstance(content, list):
                    raw_asst = "\n\n".join(b["text"].strip() for b in content if isinstance(b, dict)
                                           and b.get("type") == "text" and isinstance(b.get("text"), str)
                                           and b["text"].strip())
                    if raw_asst:
                        push_dialogue(at, "assistant", raw_asst, 8192)
            if not isinstance(content, list):
                continue
            for b in content:
                if not isinstance(b, dict):
                    continue
                if kind == "assistant" and b.get("type") == "tool_use":
                    begin(b.get("id"), b.get("name"), b.get("input"), at)
                elif kind == "user" and b.get("type") == "tool_result":
                    finish(calls.get(b.get("tool_use_id")), at, b, b.get("content"))
        elif provider == "agy":
            # A planner's N calls own the next N numbered GENERIC steps.
            # Never export thinking or system messages; dialogue turns are opt-in.
            if e.get("conversation_id", sid) != sid:
                raise ValueError("ambiguous")
            if kind == "USER_INPUT":
                if want_dialogue and e.get("source") in (None, "USER_EXPLICIT"):
                    push_dialogue(at, "user", agy_user_text(e.get("content")), 4096)
                continue
            if kind == "SYSTEM_MESSAGE":
                raw_sys = str(e.get("content") or "")
                for m in AGY_BG_END.finditer(raw_sys):
                    call = bg_tasks.pop(m[1], None)
                    if not call:
                        continue
                    if "cancel" in m[2]:
                        call["state"] = "stopped"
                    else:
                        code_match = AGY_EXIT_CODE.search(raw_sys[m.end():m.end() + 400])
                        call["state"] = "failed" if code_match and code_match[1] != "0" else "completed"
                    if at >= call["started_ms"]:
                        call["completed_ms"] = at
                continue
            step = e.get("step_index")
            if not isinstance(step, int) or e.get("source", "MODEL") != "MODEL":
                continue
            if kind == "PLANNER_RESPONSE":
                ctx_model = clean_model(e.get("model")) or ctx_model
                used = sum(
                    positive_int(e.get(k))
                    for k in ("input_tokens", "cache_read_tokens", "cache_creation_tokens")
                )
                window = (
                    positive_int(e.get("context_window"))
                    or positive_int(e.get("model_context_window"))
                    or model_context_window("agy", ctx_model)
                )
                record_context(used, window, ctx_model)
                if want_dialogue and isinstance(e.get("content"), str):
                    push_dialogue(at, "assistant", e.get("content"), 8192)
                for index, item in enumerate(e.get("tool_calls") or [], 1):
                    begin(step + index, item.get("name"), item.get("args") or {}, at)
            elif kind == "GENERIC":
                call = calls.get(step)
                raw_generic = str(e.get("content") or "")
                finish(call, at, e, e.get("error") or e.get("content"))
                if call and (bg := AGY_BG_START.search(raw_generic)):
                    call["state"] = "started"
                    call.pop("completed_ms", None)
                    if not call.get("output"):
                        call["output"] = clip(redact(raw_generic), 600)
                    bg_tasks[bg[1]] = call
                elif "No background tasks are currently running." in raw_generic:
                    for active_call in bg_tasks.values():
                        if active_call.get("state") == "started":
                            active_call["state"] = "completed"
                            if at >= active_call["started_ms"]:
                                active_call["completed_ms"] = at
                    bg_tasks.clear()
    if markers and (len(messages) < len(markers) or
                    any(abs(a - b) > 100 for a, b in zip(markers, messages[-len(markers):]))):
        raise ValueError("ambiguous")
    return list(calls.values()), progress, dialogue, ctx


def read(req):
    provider = req["provider"]
    sid = req.get("id", "")
    binding = None
    markers = []
    if req.get("pid") and sys.platform != "win32" and (not sid or provider == "agy"):
        try:
            binding = foreground(req)
        except (OSError, subprocess.SubprocessError):
            binding = None
        if binding:
            provider = binding[1].name
            bound, markers = process_binding(req, binding)
            if sid and bound and sid != bound:
                raise ValueError("ambiguous")
            sid = sid or bound
    elif not sid and provider == "codex":
        sid, markers = codex_binding(req, req.get("cwd", ""))

    result = {}
    if binding:
        result["provider"] = provider
    if not sid or not re.fullmatch(UUID, sid):
        return dict(result, tools_issue="unidentified")
    path = locate(provider, sid)
    if path is None:
        return dict(result, tools_issue="missing")
    calls, progress, dialogue, ctx = collect(path, dict(req, provider=provider), sid, markers)
    if binding:
        try:
            if foreground(req) != binding:
                raise ValueError("ambiguous")
        except (OSError, subprocess.SubprocessError):
            raise ValueError("ambiguous")
    if progress:
        result["progress"] = progress
    if dialogue:
        result["messages"] = dialogue
    if ctx:
        result["context"] = ctx
    return dict(result, tools=calls)


try:
    response = read(json.load(sys.stdin))
except ValueError as err:
    response = {"tools_issue": "ambiguous" if str(err) == "ambiguous" else "reader"}
except (OSError, KeyError, TypeError, AttributeError, RecursionError, OverflowError):
    response = {"tools_issue": "reader"}
json.dump(response, sys.stdout)
