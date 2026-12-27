"""Wuwei hostd helper. Read a single request from stdin, never from argv."""
import base64
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile

os.umask(0o077)
request = json.load(sys.stdin)
home = Path.home()
action = request["action"]
relative = request.get("path", "")
path = home / relative
result = {"path": str(path)}


def history():
    target = request["entry"]
    entries = []
    for meta in (home / ".wuwei" / "agent-backups").glob("change-*/.entry.json"):
        if meta.parent.is_symlink() or meta.is_symlink():
            continue
        entry = json.loads(meta.read_text(encoding="utf8"))
        if entry["kind"] == target["kind"] and entry["client"] == target["client"]:
            if any(p != meta for p in meta.parent.iterdir()):
                entries.append(dict(entry, id=meta.parent.name))
    return entries


def backup_dir():
    folder = home / ".wuwei" / "agent-backups"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    dest = Path(tempfile.mkdtemp(prefix="change-", dir=folder)) / path.name
    if request.get("entry"):
        (dest.parent / ".entry.json").write_text(json.dumps(request["entry"]), encoding="utf8")
    result["backup"] = str(dest)
    return dest


def read_config():
    if path.is_symlink():
        raise ValueError("refusing symlink config")
    if not path.exists():
        return None
    if not path.is_file() or path.stat().st_size > 8 * 1024 * 1024:
        raise ValueError("invalid or oversized config")
    return path.read_bytes()


def version(data):
    return "missing" if data is None else hashlib.sha256(data).hexdigest()


def write_config():
    data = base64.b64decode(request["data"], validate=True)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    old = read_config()
    if version(old) != request["version"]:
        raise ValueError("config changed, refresh first")
    if old == data:
        return
    if old is not None:
        backup_dir().write_bytes(old)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
    try:
        if read_config() != old:
            raise ValueError("config changed, refresh first")
        os.replace(tmp.name, path)
        if read_config() != data:
            raise ValueError("failed to verify config")
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def skill_files(base, compare):
    if base.is_symlink() or not (base / "SKILL.md").is_file():
        raise ValueError("missing skill or symlink")
    hashes, files, size = {}, [], 0

    def fail(error):
        raise error

    for root, dirs, names in os.walk(base, onerror=fail):
        dirs[:] = [d for d in dirs if d != ".git"]
        if any((Path(root) / d).is_symlink() for d in dirs):
            raise ValueError("skill contains symlink")
        for name in names:
            src = Path(root) / name
            if src.is_symlink() or not src.is_file():
                raise ValueError("skill contains special file")
            size += src.stat().st_size
            if size > 16 << 20 or len(hashes) + len(files) >= 2048:
                raise ValueError("skill exceeds 16 MiB / 2048 files")
            key = src.relative_to(base).as_posix()
            content = src.read_bytes()
            if compare:
                hashes[key] = hashlib.sha256(content).hexdigest()
            else:
                files.append({"name": key, "data": base64.b64encode(content).decode("ascii"),
                              "executable": bool(src.stat().st_mode & 0o111)})
    return hashes if compare else files


def update_skill():
    remove = action == "remove"
    exists = os.path.lexists(path)
    if exists and not (path / "SKILL.md").is_file():
        raise ValueError("not a skill directory")
    if remove and not exists:
        raise ValueError("skill no longer exists")
    if action == "install" and exists and not request.get("replace"):
        raise ValueError("skill already exists, refresh first")
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        stage = Path(tmp) / "skill"
        if action == "restore":
            stage = home / request["restore"]
            if not (stage / "SKILL.md").is_file():
                raise ValueError("missing skill backup")
        elif not remove:
            for item in request["files"]:
                name = Path(item["name"])
                if name.is_absolute() or ".." in name.parts:
                    raise ValueError("invalid skill file")
                out = stage / name
                out.parent.mkdir(parents=True, exist_ok=True)
                data = base64.b64decode(item["data"], validate=True)
                out.write_bytes(data)
                if item.get("executable"):
                    out.chmod(0o700)
                if out.read_bytes() != data:
                    raise ValueError("failed to verify skill file")
            if not (stage / "SKILL.md").is_file():
                raise ValueError("missing SKILL.md")
        # Move a symlink itself, never edit its target. Keep the backup outside discovery roots.
        if exists:
            backup = backup_dir()
            path.rename(backup)
        try:
            if not remove:
                stage.rename(path)
            if (path / "SKILL.md").is_file() == remove:
                raise ValueError("failed to verify skill")
        except Exception:
            if exists and not os.path.lexists(path):
                backup.rename(path)
            raise


def probe_mcp(p):
    import http.client
    import signal
    import subprocess
    import urllib.parse

    def timeout(*_):
        raise TimeoutError()

    # Windows uses the HTTP socket timeout and hostd's outer process deadline.
    if hasattr(signal, "SIGALRM"):
        signal.signal(signal.SIGALRM, timeout)
        signal.alarm(8)
    payload = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {},
        "clientInfo": {"name": "wuwei-check", "version": "1"}}}).encode()

    def protocol(data):
        reply = json.loads(data)
        if reply.get("jsonrpc") == "2.0" and reply.get("id") == 1:
            info = reply["result"]
            if "serverInfo" in info and "capabilities" in info:
                return info["protocolVersion"]

    if p["command"]:
        proc = subprocess.Popen([p["command"], *(p["args"] or [])], env={**os.environ, **(p["env"] or {})},
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                start_new_session=True)
        try:
            proc.stdin.write(payload + b"\n")
            proc.stdin.flush()
            return protocol(proc.stdout.readline(1048576))
        finally:
            if hasattr(signal, "SIGALRM"):
                signal.alarm(0)
            proc.stdin.close()
            try:
                proc.wait(timeout=0.5)
            except subprocess.TimeoutExpired:
                try:
                    if os.name == "nt":
                        proc.kill()
                    else:
                        os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                proc.wait()

    u = urllib.parse.urlsplit(p["url"])
    conn = (http.client.HTTPSConnection if u.scheme == "https" else http.client.HTTPConnection)(u.hostname, u.port, timeout=6)
    headers = dict(p["headers"] or {})
    if p["bearer_token_env_var"]:
        headers["Authorization"] = "Bearer " + os.environ[p["bearer_token_env_var"]]
    headers.update({"Content-Type": "application/json", "Accept": "application/json, text/event-stream"})
    route = (u.path or "/") + ("?" + u.query if u.query else "")
    sid = None
    try:
        conn.request("POST", route, payload, headers)
        response = conn.getresponse()
        if response.status != 200:
            result["http_status"] = response.status
            return
        sid = response.getheader("Mcp-Session-Id")
        if response.getheader("Content-Type", "").startswith("text/event-stream"):
            for line in iter(lambda: response.readline(1048576), b""):
                if line.startswith(b"data:"):
                    return protocol(line[5:])
        else:
            return protocol(response.read(1048576))
    finally:
        conn.close()
        if sid:
            headers["Mcp-Session-Id"] = sid
            conn.request("DELETE", route, headers=headers)
            conn.close()


if action == "probe":
    try:
        result["protocol"] = probe_mcp(request["probe"])
    except Exception:
        result["protocol"] = ""
elif action == "list":
    result["skills"] = [
        d.relative_to(home).as_posix() for root in request["roots"] for d in (home / root).glob("*")
        if not d.name.startswith(".") and (d / "SKILL.md").is_file()
    ]
    if request.get("compare"):
        result["hashes"] = {}
        for name in result["skills"]:
            try:
                result["hashes"][name] = skill_files(home / name, True)
            except (OSError, ValueError):
                result["hashes"][name] = None
elif action == "export":
    result["files"] = skill_files(path, False)
elif action == "history":
    result["history"] = history()
elif action == "read":
    content = read_config()
    result["version"] = version(content)
    if content is not None:
        result["data"] = base64.b64encode(content).decode("ascii")
else:
    # Serialize simultaneous updates from Wuwei clients on this host.
    if os.name == "nt":
        import msvcrt
        lock = os.open(home / ".wuwei-files.lock", os.O_CREAT | os.O_RDWR, 0o600)
        msvcrt.locking(lock, msvcrt.LK_LOCK, 1)
    else:
        import fcntl
        lock = os.open(home, os.O_RDONLY)
        fcntl.flock(lock, fcntl.LOCK_EX)
    if action == "write":
        write_config()
    elif action in ("install", "remove", "restore"):
        update_skill()
    else:
        raise ValueError("unknown action")
print(json.dumps(result))
