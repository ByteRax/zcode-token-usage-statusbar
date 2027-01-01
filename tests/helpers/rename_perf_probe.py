#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""RaxBox 改名 R2-S07：健康升级与重启性能基线（纯文件级／协议级，不连任何真实 ZCode 窗口）。

放 tests/helpers/ 而不是 scripts/dev/：scripts/dev 不存在（本仓库 helper 的惯用位置就是 tests/helpers/），
且这是测试／测量辅助，不是产品脚本。

在隔离临时仓（真 git 仓＋worktree）与临时运行目录上，用**真实 deploy_hot.py 命令行**（真子进程、真锁、
真转换验证、真对象库）走一遍升级剧本并计时：

  1. cold        冷部署（首次；全新运行目录，含 --migrate 采纳）
  2. hot-overlay 热部署 overlay.js（改一个分片的一行；渲染端取证不可达＝没有宿主窗口，按「落盘待验证」计）
  3. hot-domain  热部署 domain-git.cjs 整组（改一行；没有运行中的监督核：只写文件不发布就绪清单，冷文件单列）
  4. undo        --undo-last 紧急回退
  5. redeploy    再部署同一份内容（「仅改一行的等价模块」口径：活动修订回退后内容与被回退的一致）

每个动作起一个真实子进程，计 wall 时间；每步记录：退出码、结局码、事务写文件数（tx writes）、
hot3 权威清单的 generation 前进。.main-gen/evidence.json 只由运行中的监督核（宿主内）写出——本探针
不连宿主，evidence.json 不存在即为预期，代际前进以 store 的 generation 为准并在结果里如实注明。
「同 PID 热加载」是宿主内语义，本探针量不到；量的是部署工具链本身的成本（甄别＋合并＋写盘＋取证等待）。

对比口径：BASE 模块（分叉基线字节）与「仅改一行的等价模块」（同一文件改一行，如 OMEGA = 1 → 2）。
sample 次数默认 20（--samples 可调），输出每步中位数与 P95（毫秒）、写文件次数合计、代际轨迹；
--json PATH 另存机器可读结果。复跑命令见本文件末尾注释。

用法（仓库根或任意目录）：
  python3 -B tests/helpers/rename_perf_probe.py                 # 20 样本，打印表格
  python3 -B tests/helpers/rename_perf_probe.py --samples 30 --json /tmp/perf.json
"""
import argparse
import json
import os
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]   # tests/helpers/ → 仓库根
COPY_SCRIPTS = ("build_overlay.py", "js_strip_comments.py", "deploy_hot.py", "hot3.py",
                "verify_js_transform.py", "verify_js_transform.cjs")

PY_BASE = b"ALPHA = 1\n\n\ndef mid():\n    return 'base'\n\n\nOMEGA = 1\n"
PY_LINE = PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 2")   # 仅改一行的等价模块
TS_BASE = b"var TS = 1;\n"
PART_A = b"// part 01 header\nvar A = 1;\nvar SHARED = 'base';\n"
PART_B = b"// part 02 top\nvar B = 1;\n\n// separator\nfunction keep() { return true; }\n\nvar TAIL = 0;\n"
PART_A_HOT = PART_A.replace(b"var A = 1;", b"var A = 7;")   # overlay 分片仅改一行
DOMAIN_GIT = b'"use strict";\nmodule.exports = { id: "git", abi: 1, stateVersion: 1,\n  create() { return { activate() {}, health() { return { ok: true }; }, api: { cap: 60 } }; } };\n'
DOMAIN_GIT_HOT = DOMAIN_GIT.replace(b"cap: 60", b"cap: 61")   # 域文件仅改一行
BOOTSTRAP = ('const MAIN_DOMAINS = [\n  { id: "git", files: ["domain-git.cjs"], services: ["LOG"], deps: {} },\n'
             '  { id: "settings", files: ["domain-settings.cjs"], services: ["LOG"], deps: {} },\n];\n').encode("utf-8")
STEPS = ("cold", "hot-overlay", "hot-domain", "undo", "redeploy")


def _write(root, name, data):
    path = Path(root) / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def _git(cwd, *args):
    proc = subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, encoding="utf-8", errors="replace", timeout=60)
    if proc.returncode != 0:
        raise RuntimeError("git %s: %s" % (" ".join(args), proc.stderr[-400:]))
    return proc.stdout


class Bench:
    """一个样本 = 一套全新临时仓＋全新运行目录上的五步升级。"""

    def __init__(self, base_dir):
        self.base = base_dir
        self.repo = base_dir / "main-repo"
        self.run = base_dir / "runtime"
        self.work = base_dir / "wt-a"
        self.repo.mkdir(parents=True)
        self.run.mkdir(parents=True)
        self.results = {}
        self.closed_port = self._closed_port()

    @staticmethod
    def _closed_port():
        import socket
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()
        return port

    def setup(self):
        _git(self.repo, "init", "-b", "main")
        _git(self.repo, "config", "user.email", "bench@example.com")
        _git(self.repo, "config", "user.name", "Bench")
        _git(self.repo, "config", "core.autocrlf", "false")
        (self.repo / "scripts" / "vendor" / "acorn").mkdir(parents=True)
        for name in COPY_SCRIPTS:
            shutil.copy2(REPO / "scripts" / name, self.repo / "scripts" / name)
        shutil.copy2(REPO / "scripts" / "vendor" / "acorn" / "acorn.js", self.repo / "scripts" / "vendor" / "acorn" / "acorn.js")
        for name in ("runtime_lock.py", "sync_plugin.py"):
            shutil.copy2(REPO / name, self.repo / name)
        _write(self.repo, "src/overlay/01-part-a.js", PART_A)
        _write(self.repo, "src/overlay/02-part-b.js", PART_B)
        _write(self.repo, "zusage.py", PY_BASE)
        _write(self.repo, "turn-stats.js", TS_BASE)
        _write(self.repo, "domain-git.cjs", DOMAIN_GIT)
        _write(self.repo, "domain-settings.cjs", DOMAIN_GIT.replace(b'"git"', b'"settings"').replace(b"cap: 60", b"cap: 1"))
        _git(self.repo, "add", ".")
        _git(self.repo, "commit", "-q", "-m", "baseline")
        overlay = self._assemble()
        _write(self.repo, "overlay.js", overlay)
        _git(self.repo, "add", ".")
        _git(self.repo, "commit", "-q", "-m", "overlay product")
        for name, data in (("overlay.js", overlay), ("zusage.py", PY_BASE), ("turn-stats.js", TS_BASE),
                           ("domain-git.cjs", DOMAIN_GIT),
                           ("domain-settings.cjs", DOMAIN_GIT.replace(b'"git"', b'"settings"').replace(b"cap: 60", b"cap: 1"))):
            _write(self.run, name, data)
        _write(self.run, "inject-main.cjs", BOOTSTRAP)
        _git(self.repo, "worktree", "add", "-d", str(self.work), "HEAD")
        # 采纳基线（真实子进程，不计样本）：之后所有步骤都在活动层（组合协议）上跑
        self._deploy("--migrate", "--reason", "adopt")

    def _assemble(self):
        out = subprocess.run([sys.executable, "-B", str(self.repo / "scripts" / "build_overlay.py")],
                             capture_output=True, encoding="utf-8", cwd=self.repo, timeout=120)
        product = self.repo / "overlay.js"
        if not product.is_file():
            raise RuntimeError("build_overlay 未产出 overlay.js: %s" % out.stderr[-400:])
        return product.read_bytes()

    def _deploy(self, *argv):
        """真子进程跑工作树自己的 deploy_hot.py；渲染端探针连没人监听的端口（不连任何真实窗口）。
        --wait 0：不宿主可等时立即如实返回 STAGED_OFFLINE——量的是部署工具链成本，不含「等一个不存在的宿主」
        的空窗（缺省 --wait 90 会把每步拖满 90 秒）。"""
        cmd = [sys.executable, "-B", str(self.work / "scripts" / "deploy_hot.py"), "--runtime", str(self.run),
               "--port", str(self.closed_port), "--wait", "0",
               "--report-json", str(self.base / "report.json"), *argv]
        t0 = time.perf_counter()
        proc = subprocess.run(cmd, capture_output=True, encoding="utf-8", errors="replace", timeout=300,
                              env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1", PYTHONUTF8="1"))
        ms = (time.perf_counter() - t0) * 1000.0
        report = None
        path = self.base / "report.json"
        if path.is_file():
            try:
                report = json.loads(path.read_text(encoding="utf-8"))
            except ValueError:
                report = None
        return {"ms": ms, "code": proc.returncode, "report": report}

    @staticmethod
    def _generation():
        path = Path(Bench._current_run) / ".main-gen" / "hot3" / "store.json"
        try:
            return json.loads(path.read_text(encoding="utf-8")).get("generation")
        except (OSError, ValueError):
            return None

    _current_run = None

    def _step(self, name, write, argv):
        """改工作树（或回退）→ 真子进程部署 → 记耗时／写文件数／代际前进。"""
        if write is not None:
            _write(self.work, *write)
        before = self._generation()
        result = self._deploy(*argv)
        after = self._generation()
        report = result["report"] or {}
        writes = None
        tx = report.get("tx") or {}
        rows = tx.get("writes")
        if rows is not None:
            writes = len([w for w in rows if w.get("state") == "ok"])
        elif report.get("files") is not None:
            writes = len([f for f in report["files"] if f.get("state") in ("ok", "deploy")])
        result.update({"step": name, "writes": writes, "gen_before": before, "gen_after": after,
                       "gen_advanced": (after - before) if (before is not None and after is not None) else None})
        self.results[name] = result
        return result

    def run_sample(self):
        self.__class__._current_run = self.run
        self.setup()
        out = []
        # 1 冷部署：含首次 --migrate 采纳与第一份「仅改一行的等价模块」（zusage.py OMEGA = 1 → 2）
        out.append(self._step("cold", ("zusage.py", PY_LINE), ["--reason", "cold", "--files", "zusage.py"]))
        # 2 热部署 overlay.js：分片仅改一行，同运行目录连续热升级
        out.append(self._step("hot-overlay", ("src/overlay/01-part-a.js", PART_A_HOT),
                              ["--reason", "overlay", "--files", "overlay.js"]))
        # 3 热部署 domain-git.cjs 整组：仅改一行（没有监督核：只写文件，冷文件／证据单列）
        out.append(self._step("hot-domain", ("domain-git.cjs", DOMAIN_GIT_HOT),
                              ["--reason", "domain", "--files", "domain-git.cjs"]))
        # 4 紧急回退（撤销）
        out.append(self._step("undo", None, ["--undo-last", "--reason", "bench"]))
        # 5 再部署：被回退的那份修订重新发布（同一字节 → 等价模块口径）
        out.append(self._step("redeploy", None, ["--reason", "again", "--files", "domain-git.cjs"]))
        return out


def _p95(values):
    if not values:
        return None
    rows = sorted(values)
    idx = min(len(rows) - 1, max(0, int(round(0.95 * (len(rows) - 1)))))
    return rows[idx]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--samples", type=int, default=20, help="样本数（默认 20）")
    parser.add_argument("--json", metavar="PATH", help="机器可读结果另存到此路径")
    args = parser.parse_args()

    timings = {name: [] for name in STEPS}
    writes = {name: [] for name in STEPS}
    gens = {name: [] for name in STEPS}
    outcomes = {name: set() for name in STEPS}
    codes = {name: set() for name in STEPS}
    root = tempfile.mkdtemp(prefix="rename-perf-")
    try:
        for n in range(args.samples):
            base = Path(root) / ("sample-%02d" % n)
            base.mkdir()
            bench = Bench(base)
            rows = bench.run_sample()
            for row in rows:
                timings[row["step"]].append(row["ms"])
                if row["writes"] is not None:
                    writes[row["step"]].append(row["writes"])
                if row["gen_advanced"] is not None:
                    gens[row["step"]].append(row["gen_advanced"])
                outcomes[row["step"]].add((row["report"] or {}).get("outcome"))
                codes[row["step"]].add(row["code"])
            print("样本 %02d/%d 完成" % (n + 1, args.samples), file=sys.stderr)
    finally:
        shutil.rmtree(root, ignore_errors=True)

    header = "%-12s %10s %10s %10s %14s %12s %s" % ("步骤", "中位 ms", "P95 ms", "最小 ms", "写文件数(均)", "代际前进", "结局")
    print(header)
    print("-" * len(header))
    detail = {}
    for name in STEPS:
        ms = timings[name]
        w = statistics.mean(writes[name]) if writes[name] else None
        g = sorted(set(gens[name]))
        detail[name] = {"samples": len(ms), "median_ms": round(statistics.median(ms), 1) if ms else None,
                        "p95_ms": round(_p95(ms), 1) if ms else None, "min_ms": round(min(ms), 1) if ms else None,
                        "writes_avg": round(w, 2) if w is not None else None,
                        "gen_advanced": g, "outcomes": sorted(x for x in outcomes[name] if x), "codes": sorted(codes[name])}
        print("%-12s %10.1f %10.1f %10.1f %14s %12s %s" % (
            name, statistics.median(ms), _p95(ms), min(ms),
            ("%.2f" % w) if w is not None else "n/a",
            ",".join(str(x) for x in g) or "n/a",
            ",".join(sorted(x for x in outcomes[name] if x)) or "-"))
    print()
    print("口径：真实 deploy_hot.py 子进程 wall 时间；渲染端探针连没人监听的端口（不连真实 ZCode 窗口），")
    print("STAGED_OFFLINE＝已落盘待验证；没有运行中的监督核，.main-gen/evidence.json 不写出（冷文件单列），")
    print("代际前进取 hot3 权威清单 generation；「同 PID 热加载」与冷启动时长留给真机（A09-ii）。")
    if args.json:
        Path(args.json).write_text(json.dumps(detail, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        print("机器可读结果已写入 %s" % args.json)


if __name__ == "__main__":
    main()
