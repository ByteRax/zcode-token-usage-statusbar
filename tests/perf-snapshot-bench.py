#!/usr/bin/env python3
"""Issue #816 synthetic snapshot benchmark. Not included in unittest discovery."""
import argparse
import ctypes
import hashlib
import json
import math
import os
import platform
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import tracemalloc
from datetime import datetime
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))
from tests.helpers import perf_fixture as fx
from tests.helpers.py_test_support import load_module

TIMING_SCENARIOS = (
    "cold", "warm", "warm_ttl_expired", "warm_max_age", "active_write",
    "resume_30s", "resume_30s_write", "rebuild_frame", "rebuild_frame_write", "serve_first",
)
SQL_SCENARIOS = ("cold", "warm", "active_write", "resume_30s", "rebuild_frame")
ALIASES = {"active": "active_write", "resume": "resume_30s", "rebuild": "rebuild_frame", "serve": "serve_first"}


def pct(samples, fraction):
    if not samples:
        raise ValueError("timing samples must not be empty")
    ordered = sorted(samples)
    return ordered[math.ceil(len(ordered) * fraction) - 1]


def timing(samples):
    if not samples:
        raise ValueError("timing samples must not be empty")
    return {"samples_ms": samples, "n": len(samples), "p50_ms": pct(samples, .5),
            "p95_ms": pct(samples, .95), "quality": "full" if len(samples) >= 20 else "exploratory"}


def snapshot(zusage, con):
    return zusage.snapshot("sess_main_a,sess_scale", serve_con=con, include_speed_history=True,
                           include_all_projects=True, include_speed_days=True, include_worktree=True,
                           include_compactions=True, include_peak=True, include_quota_interrupted=True)


def append_row(db, serial):
    con = sqlite3.connect(str(db), timeout=30)
    try:
        stamp = int(time.time() * 1000)
        con.execute("""insert into model_usage
            (id,logical_request_id,session_id,turn_id,query_source,provider_id,model_id,status,
             started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
             input_tokens,output_tokens,computed_total_tokens)
            values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    ("bench-%s" % serial, "bench-%s" % serial, "sess_main_b",
                     "bench-turn-%s" % serial, "main_turn", "acct-synthetic-plan", "Model-Fast",
                     "completed", stamp - 11000, stamp - 10000, stamp, 11000, 1000, 1000, 1000, 2000))
        con.commit()
    finally:
        con.close()


def load():
    return load_module("issue816_bench_zusage_%d" % os.getpid(), REPO / "zusage.py")


def open_db(zusage, db):
    con = sqlite3.connect(zusage._ro_db_uri(db), uri=True, timeout=30)
    con.row_factory = sqlite3.Row
    return con


def frozen_clock(zusage, initial):
    now = [initial]
    real_day_start = zusage._day_start

    def day_start(value=None):
        return real_day_start(value or datetime.fromtimestamp(now[0]))

    patches = (mock.patch.object(zusage.time, "time", side_effect=lambda: now[0]),
               mock.patch.object(zusage, "_day_start", side_effect=day_start))
    return now, patches


def measure_sql(zusage, con):
    statements = []
    original = zusage._row_gen_ms
    calls = {"row_gen": 0, "compute": {}}
    ensures = {}
    for kind in ("today", "all_projects", "speed_history", "speed_days"):
        name = "_ensure_" + kind
        original_fn = getattr(zusage._IncrState, name)

        def counted(self, connection, _fn=original_fn, _kind=kind):
            was_ready = _kind in self.ready
            try:
                return _fn(self, connection)
            finally:
                if not was_ready and _kind in self.ready:
                    calls["compute"][_kind] = calls["compute"].get(_kind, 0) + 1

        ensures[name] = counted

    def counted_row(*args, **kwargs):
        calls["row_gen"] += 1
        return original(*args, **kwargs)

    con.set_trace_callback(statements.append)
    try:
        with mock.patch.object(zusage, "_row_gen_ms", side_effect=counted_row), \
                mock.patch.multiple(zusage._IncrState, **ensures):
            snapshot(zusage, con)
    finally:
        con.set_trace_callback(None)
    normalized = [" ".join(s.split()).lower() for s in statements]
    return {"statements": len(statements),
            "select": sum(s.startswith("select") or s.startswith("with") for s in normalized),
            "pragma": sum(s.startswith("pragma") for s in normalized),
            "transactions": sum(s.startswith(("begin", "commit", "rollback")) for s in normalized),
            "pragma_database_list": sum("database_list" in s for s in normalized),
            "probe": sum("count(*) from model_usage" in s and "max(rowid)" in s for s in normalized),
            "scan_payload": sum("rowid, id, session_id" in s for s in normalized),
            "row_gen_ms_calls": calls["row_gen"], "cache_recomputes": calls["compute"], "sql": statements}


def _macos_rss():
    class ProcTaskInfo(ctypes.Structure):
        _fields_ = [("virtual_size", ctypes.c_uint64), ("resident_size", ctypes.c_uint64),
                    ("total_user", ctypes.c_uint64), ("total_system", ctypes.c_uint64),
                    ("threads_user", ctypes.c_uint64), ("threads_system", ctypes.c_uint64),
                    ("policy", ctypes.c_int32), ("faults", ctypes.c_int32),
                    ("pageins", ctypes.c_int32), ("cow_faults", ctypes.c_int32),
                    ("messages_sent", ctypes.c_int32), ("messages_received", ctypes.c_int32),
                    ("syscalls_mach", ctypes.c_int32), ("syscalls_unix", ctypes.c_int32),
                    ("csw", ctypes.c_int32), ("threadnum", ctypes.c_int32),
                    ("numrunning", ctypes.c_int32), ("priority", ctypes.c_int32)]

    lib = ctypes.CDLL("libc.dylib")
    task = ctypes.c_uint.in_dll(lib, "mach_task_self_").value
    lib.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64,
                                 ctypes.c_void_p, ctypes.c_int]
    lib.proc_pidinfo.restype = ctypes.c_int
    info = ProcTaskInfo()
    result = lib.proc_pidinfo(os.getpid(), 4, task,
                              ctypes.byref(info), ctypes.sizeof(info))
    if result != ctypes.sizeof(info):
        raise OSError("proc_pidinfo PROC_PIDTASKINFO failed")
    return int(info.resident_size)


def read_rss():
    if sys.platform == "darwin":
        return _macos_rss(), "macOS proc_pidinfo PROC_PIDTASKINFO resident_size bytes"
    if sys.platform.startswith("linux"):
        try:
            with open("/proc/self/status", encoding="ascii") as stream:
                for line in stream:
                    if line.startswith("VmRSS:"):
                        return int(line.split()[1]) * 1024, "Linux /proc/self/status VmRSS kB"
        except (OSError, ValueError, IndexError) as exc:
            return None, "unavailable: %s" % exc
        return None, "unavailable: VmRSS missing"
    return None, "unavailable: instantaneous RSS reader not implemented for %s" % sys.platform


def measure_memory(db):
    zusage = load()
    con = open_db(zusage, db)
    rss_before, method = read_rss()
    rss_peak = rss_before
    samples = []
    stop = threading.Event()

    def sample_rss():
        while not stop.wait(.005):
            value, _ = read_rss()
            if value is not None:
                samples.append(value)

    sampler = threading.Thread(target=sample_rss, name="issue816-rss", daemon=True)
    sampler.start()
    tracemalloc.start()
    try:
        snapshot(zusage, con)
        _, peak = tracemalloc.get_traced_memory()
        rss_during, _ = read_rss()
        if rss_peak is not None and rss_during is not None:
            rss_peak = max(rss_peak, rss_during)
    finally:
        tracemalloc.stop()
        stop.set()
        sampler.join()
        con.close()
    rss_after, _ = read_rss()
    if rss_peak is not None and rss_after is not None:
        rss_peak = max(rss_peak, rss_after)
    if samples:
        rss_peak = max(rss_peak, max(samples))
    return {"tracemalloc_peak_mib": peak / 1048576,
            "rss_delta_mib": (rss_after - rss_before) / 1048576 if rss_before is not None and rss_after is not None else None,
            "rss_peak_mib": rss_peak / 1048576 if rss_peak is not None else None,
            "rss_interval_ms": 5, "rss_sample_count": len(samples),
            "method": "tracemalloc + observed peak: " + method,
            "unavailable_reason": None if rss_before is not None else method}


def measure_serve(db):
    env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP") if k in os.environ}
    env.update({"ZCODE_SESSION_DB_PATH": str(db), "HOME": str(db.parent / "home"),
                "USERPROFILE": str(db.parent / "home"), "PYTHONDONTWRITEBYTECODE": "1"})
    request = json.dumps({"sids": ["sess_main_a", "sess_scale"]}) + "\n"
    start = time.perf_counter()
    proc = subprocess.Popen([sys.executable, "-B", str(REPO / "zusage.py"), "serve"],
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, env=env)
    try:
        proc.stdin.write(request)
        proc.stdin.flush()
        line = proc.stdout.readline()
        elapsed = (time.perf_counter() - start) * 1000
        proc.stdin.close()
        remainder = proc.stdout.read()
        errors = proc.stderr.read()
        returncode = proc.wait(timeout=180)
    except Exception:
        proc.kill()
        proc.communicate()
        raise
    if returncode:
        raise RuntimeError("serve failed (%d): %s" % (returncode, errors.strip()))
    if not line or remainder.strip():
        raise RuntimeError("serve did not return exactly one JSON line")
    payload = json.loads(line)
    if "error" in payload or "recent" not in payload:
        raise RuntimeError("serve first frame is invalid: %s" % str(payload)[:300])
    for field, rows in (("speed_history", "turns"), ("speed_days", "days"), ("all_projects", "projects")):
        if not isinstance(payload.get(field), dict) or not payload[field].get(rows):
            raise RuntimeError("serve first frame lacks a populated %s" % field)
    return elapsed, len(line.encode("utf-8"))


def file_sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def child(db, worker):
    if worker == "cold":
        zusage = load()
        con = open_db(zusage, db)
        try:
            start = time.perf_counter()
            snapshot(zusage, con)
            return {"sample_ms": (time.perf_counter() - start) * 1000}
        finally:
            con.close()
    if worker == "memory":
        return measure_memory(db)
    raise ValueError("unknown worker: %s" % worker)


def run_child(db, worker):
    proc = subprocess.run([sys.executable, "-B", str(Path(__file__).resolve()), "--worker", worker,
                           "--db", str(db)], text=True, capture_output=True, timeout=180)
    if proc.returncode:
        raise RuntimeError("%s worker failed (%d): %s" % (worker, proc.returncode, proc.stderr.strip()))
    try:
        result = json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError("%s worker returned invalid JSON: %s" % (worker, proc.stdout[:300])) from exc
    if worker == "cold" and (not isinstance(result.get("sample_ms"), (int, float)) or result["sample_ms"] < 0):
        raise RuntimeError("cold worker returned an invalid sample")
    return result


def worktree_hash():
    digest = hashlib.sha256()
    digest.update(subprocess.check_output(["git", "diff", "--binary", "HEAD"], cwd=REPO))
    raw = subprocess.check_output(["git", "ls-files", "--others", "--exclude-standard", "-z"], cwd=REPO)
    for name in sorted(p for p in raw.decode("utf-8", "surrogateescape").split("\0") if p):
        path = REPO / name
        digest.update(name.encode("utf-8", "surrogateescape") + b"\0")
        if path.is_symlink():
            digest.update(b"link\0" + os.readlink(str(path)).encode("utf-8", "surrogateescape"))
        elif path.is_file():
            with path.open("rb") as stream:
                while True:
                    chunk = stream.read(1024 * 1024)
                    if not chunk:
                        break
                    digest.update(chunk)
        digest.update(b"\0")
    return digest.hexdigest()


def cpu_model():
    if sys.platform == "darwin":
        try:
            return subprocess.check_output(["sysctl", "-n", "machdep.cpu.brand_string"],
                                           text=True, stderr=subprocess.DEVNULL).strip()
        except (OSError, subprocess.CalledProcessError):
            pass
    return platform.processor() or None


def scenario_clock(zusage, db, con, name, samples):
    advance = {"warm": 0, "warm_ttl_expired": 2.1, "warm_max_age": zusage._WM_MAX_AGE_MS / 1000 + 1,
               "active_write": 2.1, "resume_30s": 30, "resume_30s_write": 30,
               "rebuild_frame": zusage._INCR_REBUILD_MS / 1000 + 1,
               "rebuild_frame_write": zusage._INCR_REBUILD_MS / 1000 + 1}[name]
    write = name in ("active_write", "resume_30s_write", "rebuild_frame_write")
    base_time = zusage.time.time() + 1
    for serial in range(samples):
        now, patches = frozen_clock(zusage, base_time)
        with patches[0], patches[1]:
            if write:
                append_row(db, "%s-%d" % (name, serial))
            now[0] = base_time + advance
            start = time.perf_counter()
            snapshot(zusage, con)
            yield (time.perf_counter() - start) * 1000


def run(args):
    root = Path(tempfile.mkdtemp(prefix="issue816-bench-"))
    try:
        build_start = time.perf_counter()
        db = fx.build(root / "fixture", "scale:%d" % args.scale)
        build_ms = (time.perf_counter() - build_start) * 1000
        con = sqlite3.connect(str(db))
        try:
            rows = con.execute("select count(*) from model_usage").fetchone()[0]
        finally:
            con.close()
        selected = parse_scenarios(args.scenario, args.mode)
        scenarios = {}
        if args.mode == "timing":
            if "cold" in selected:
                scenarios["cold"] = [run_child(db, "cold")["sample_ms"] for _ in range(args.cold_samples)]
            for name in selected:
                if name not in ("cold", "serve_first"):
                    zusage = load()
                    con = open_db(zusage, db)
                    try:
                        snapshot(zusage, con)
                        scenarios[name] = list(scenario_clock(zusage, db, con, name, args.samples))
                    finally:
                        con.close()
            if "serve_first" in selected:
                elapsed, payload_bytes = measure_serve(db)
                scenarios["serve_first"] = [elapsed]
        elif args.mode == "sql":
            for name in selected:
                zusage = load()
                con = open_db(zusage, db)
                try:
                    if name != "cold":
                        snapshot(zusage, con)
                    if name == "active_write":
                        append_row(db, "sql-active")
                    base_time = zusage.time.time()
                    advance = {"warm": 2.1, "active_write": 4.2, "resume_30s": 30,
                               "rebuild_frame": zusage._INCR_REBUILD_MS / 1000 + 1}.get(name, 0)
                    now, patches = frozen_clock(zusage, base_time + advance)
                    with patches[0], patches[1]:
                        scenarios[name] = measure_sql(zusage, con)
                finally:
                    con.close()
        else:
            scenarios["cold"] = run_child(db, "memory")
            scenarios["idle-resident"] = {"rss_delta_mib": None, "rss_peak_mib": None,
                                          "unavailable_reason": "measured separately during safe deployment"}
        result = {"schema_version": 1,
                  "commit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip(),
                  "worktree_hash": worktree_hash(),
                  "environment": {"platform": platform.platform(), "machine": platform.machine(), "cpu": cpu_model(),
                                  "python": sys.version, "sqlite": sqlite3.sqlite_version},
                  "fixture": {"variant": "scale:%d" % args.scale, "rows": rows, "seed": "deterministic",
                              "build_ms": build_ms, "sha256": file_sha256(db)},
                  "run": {"argv": [str(Path(__file__).resolve())] + sys.argv[1:], "samples": args.samples,
                          "cold_samples": args.cold_samples, "scenarios": selected,
                          "timezone": time.tzname, "TZ": os.environ.get("TZ"),
                          "environment": "per-process isolated temporary synthetic fixture; no real user DB",
                          "config_sha256": None,
                          "config_status": "absent: isolated synthetic HOME; repository defaults apply",
                          "pricing_sha256": file_sha256(REPO / "token_pricing.py"),
                          "usage_stats_sha256": file_sha256(REPO / "usage_stats.py")},
                  "timing_definition": "cold: fresh process, post-import through snapshot; serve_first: spawn through parsed first JSON line; others: snapshot with resident connection",
                  "mode": args.mode, "scenarios": {}}
        for name, values in scenarios.items():
            result["scenarios"][name] = timing(values) if isinstance(values, list) else values
        if "serve_first" in scenarios:
            result["serve_payload_bytes"] = payload_bytes
        if not result["scenarios"]:
            raise RuntimeError("no scenarios produced")
        return result
    finally:
        shutil.rmtree(root, ignore_errors=True)


def parse_scenarios(value, mode):
    allowed = TIMING_SCENARIOS if mode == "timing" else SQL_SCENARIOS
    if not value:
        return list(allowed)
    names = []
    for raw in value.split(","):
        name = ALIASES.get(raw.strip(), raw.strip())
        if name not in allowed:
            raise ValueError("scenario %r is not valid for %s mode; choose from %s" %
                             (raw, mode, ", ".join(allowed)))
        if name not in names:
            names.append(name)
    if not names:
        raise ValueError("scenario list must not be empty")
    return names


def pin_utf8_stdio():
    """报告含非 ASCII（run.timezone 取 time.tzname，中文 Windows 上是「中国标准时间」）：区域默认代码页下
    管道 stdout 写出的是 GBK 字节，按 UTF-8 读的调用方（tests/test_perf_snapshot_bench.py）在读线程里
    就解码失败。与 zusage.py 的 serve 入口同款钉死两路 stdio；只换编码，不动底层缓冲与换行。"""
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")


def main(argv=None):
    pin_utf8_stdio()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scale", type=int, default=100000)
    parser.add_argument("--samples", type=int, default=20)
    parser.add_argument("--cold-samples", type=int, default=5)
    parser.add_argument("--mode", choices=("timing", "sql", "memory"), default="timing")
    parser.add_argument("--scenario", help="comma-separated scenarios; aliases: active,resume,rebuild,serve")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--worker", choices=("cold", "memory"), help=argparse.SUPPRESS)
    parser.add_argument("--db", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    try:
        if args.worker:
            if args.db is None:
                raise ValueError("--worker requires --db")
            result = child(args.db, args.worker)
        else:
            if args.db is not None:
                raise ValueError("--db is only valid with --worker")
            if args.scale < 1 or args.samples < 1 or args.cold_samples < 1:
                raise ValueError("scale/samples/cold-samples must be positive")
            result = run(args)
        text = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
        if args.output:
            args.output.write_text(text, encoding="utf-8")
        else:
            sys.stdout.write(text)
        return 0
    except Exception as exc:
        print("perf-snapshot-bench: %s" % exc, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
