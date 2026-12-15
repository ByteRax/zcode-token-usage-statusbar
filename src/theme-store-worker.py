"""One locked theme transaction. The parent validates JSON while we hold the lock."""
import base64
import json
import os
from pathlib import Path
import stat
import sys

runtime_dir = Path(__file__).resolve().parent
if not (runtime_dir / "runtime_lock.py").is_file():
    runtime_dir = runtime_dir.parent
sys.path.insert(0, str(runtime_dir))
import runtime_lock
from runtime_lock import bounded_mkstemp, file_lock

# 运行目录里可能留着旧版 runtime_lock（热修保护会保留旧字节）：没有 _replace_retrying 时回退裸 os.replace，
# 不能让 worker 起不来——那会让主题存储整体不可用（与 patch_install._replace_retrying 的回退同口径）。
_replace_retrying = getattr(runtime_lock, "_replace_retrying", os.replace)


def read_file(path):
    try:
        before = os.lstat(path)
        if not stat.S_ISREG(before.st_mode):
            raise ValueError("unsafe file")
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except FileNotFoundError:
        return None
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_size > 65536 or
                (info.st_dev, info.st_ino) != (before.st_dev, before.st_ino)):
            raise ValueError("invalid file")
        with os.fdopen(fd, "rb", closefd=False) as stream:
            data = stream.read(65537)
        if len(data) > 65536:
            raise ValueError("file too large")
        return data
    finally:
        os.close(fd)


def send(value):
    print(json.dumps(value, ensure_ascii=True, separators=(",", ":")), flush=True)


def main(root, kind="config"):
    root = Path(root)
    if not root.is_absolute():
        raise ValueError("absolute root required")
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not stat.S_ISDIR(os.lstat(root).st_mode):
        raise ValueError("invalid root")
    if os.name != "nt" and (os.stat(root).st_uid != os.getuid() or os.stat(root).st_mode & 0o077):
        raise ValueError("root is not private")
    if kind not in ("config", "stats"):
        raise ValueError("unknown transaction")
    target = root / f"theme-{kind}.json"
    lock_path = root / f"theme-{kind}.lock"
    if lock_path.is_symlink():
        raise ValueError("unsafe lock")
    with file_lock(lock_path, timeout=2, nofollow=True):
        original = read_file(target)
        send({"data": None if original is None else base64.b64encode(original).decode("ascii")})
        line = sys.stdin.buffer.readline(131073)
        if not line or len(line) > 131072:
            return
        command = json.loads(line)
        if command.get("action") != "write":
            return
        data = command.get("text")
        if not isinstance(data, str) or len(data.encode("utf-8")) > 65536:
            raise ValueError("invalid candidate")
        if read_file(target) != original:
            send({"ok": False, "error": "revision_conflict"})
            return
        fd, tmp = bounded_mkstemp(prefix=f".theme-{kind}-", dir=root)
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(data.encode("utf-8"))
                stream.flush()
                os.fsync(stream.fileno())
            # Windows 上目标被任何句柄打开时 os.replace 都被拒（杀软、索引器、读快照的进程都是微秒级短开）：
            # 与同目录其余落盘点同口径走短暂重试，否则一次短开就让整笔事务回 io_error（每日巡检 2026-12-16 WDA-271）。
            _replace_retrying(tmp, target)
            tmp = None
        finally:
            if tmp is not None:
                try:
                    os.unlink(tmp)
                except FileNotFoundError:
                    pass
        send({"ok": True})


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except Exception:
        send({"ok": False, "error": "io_error"})
        sys.exit(1)
