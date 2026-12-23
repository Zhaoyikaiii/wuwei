"""Wuwei SSH helper. Read a single request from stdin, never from argv."""
import base64
import fcntl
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


def backup_dir():
    folder = home / ".wuwei" / "agent-backups"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    dest = Path(tempfile.mkdtemp(dir=folder)) / path.name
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


def update_skill():
    remove = action == "remove"
    exists = os.path.lexists(path)
    if exists and not (path / "SKILL.md").is_file():
        raise ValueError("not a skill directory")
    if remove and not exists:
        raise ValueError("skill no longer exists")
    if not remove and exists and not request.get("replace"):
        raise ValueError("skill already exists, refresh first")
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        stage = Path(tmp) / "skill"
        if not remove:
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


if action == "list":
    result["skills"] = [
        str(d.relative_to(home)) for root in request["roots"] for d in (home / root).glob("*")
        if not d.name.startswith(".") and (d / "SKILL.md").is_file()
    ]
elif action == "read":
    content = read_config()
    result["version"] = version(content)
    if content is not None:
        result["data"] = base64.b64encode(content).decode("ascii")
else:
    # Serialize simultaneous updates from Wuwei clients on this host.
    lock = os.open(home, os.O_RDONLY)
    fcntl.flock(lock, fcntl.LOCK_EX)
    if action == "write":
        write_config()
    elif action in ("install", "remove"):
        update_skill()
    else:
        raise ValueError("unknown action")
print(json.dumps(result))
