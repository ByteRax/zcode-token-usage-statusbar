#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""一键检查：语法检查、构建与副本一致性、Node 与 Python 两套测试，一条命令跑完并汇总。

对应 AGENTS.md 的一键检查入口。默认（以及 --full）跑完整预检 + 全部 Node + 全部 Python；同一棵树、同一环境、30 分钟内
已有全量通过的结果时直接复用（--fresh 强制真实执行）。迭代期间可用 --changed [--base <ref>] 自动保守选测
（未知/共享/超阈值自动回退全量），用 --plan 只读预览计划。--changed 没给 --base 时以最近一次仍适用的全量通过提交
为基线（由新到旧逐条试，都覆盖不了现在这棵树就退回 fork/main）。--baseline 对照失败名单、--rerun-failed 复跑失败文件，
都只帮助定责、不改结论；新增失败与既有环境红灯的判断仍归人（见 docs/rules/tests.md §3）。


退出码：0 通过；1 有失败；2 用法错误；3 --guard 下被看门狗终止；4 BLOCKED（跨 worktree 互斥锁没拿到，既不是通过也不是测试失败）；
5 FULL_REQUIRED、6 STALE 只出现在新模式 --dev / --gate（见下文）。
只有完整检查的 FULL_PASS 是全量通过——--quick 与 --changed 的 NO_CHANGES／DOCS_ONLY／CHANGED PASS 都不是，机器可读的结论以
--report-json 的 verdict 为准。完整与选测检查在计划前、预检后、拿锁后、测试后各取一次工作树指纹，相邻两次不一致即判失败
（检查期间工作树被改过，结果不能当凭证）。
同一 Git common-dir 下的全部 worktree 共用一把重型检查互斥锁（--lock-timeout，默认 600 秒；没有绕过锁的环境变量），
--quick／--plan／--list／--guard 不拿锁。预检（语法/一致性/油猴脚本构建）在拿锁之前跑：注定失败的运行不用排队；
锁前已命中可复用结果时什么都不跑。

油猴脚本产物不入库：这里按当前源码构建到临时目录，对构建结果
做语法检查，再跑一次只读 --check；仓库根不留 .user.js。

2026-12 起新增显式策略（specs/dev-loop-speed.md「Dev Loop 2.0」）：--dev 是日常迭代，只跑按风险选出的必要范围，
绝不自动起全量——高风险、未知或基线不可信时执行「必要定向子集」后报 FULL_REQUIRED（退出码 5）；--gate 是发版与排障用的全量门禁（2026-12-11 起提交/合并前不跑），
快车道启用之前保守跑完整检查，通过为 GATE_PASS；--plan --phase dev|gate 只读解释这两种口径。新模式的证据不可用
（检查期间工作树变了、取不到指纹）是 STALE（退出码 6）。旧模式的行为、输出与退出码不变。
按需预检：--dev 的计划没有任何阻塞项时，预检只跑规则 required_quick 点名的逻辑 id 的依赖闭包，外加每次都跑的根产物
语法检查与两道静态棘轮；规则点名了注册表不认识的步骤时走完整预检并如实报告。其余模式一律完整预检。
快照链：计划之前、预检结束之后、拿到锁之后、测试结束之后各取一次指纹，相邻两次必须是同一棵树——计划之后、预检结束
之前变了至多按新树重来一次，再变或等锁期间变了就不起测试（新模式 STALE，旧模式 FAILED）。

用法：
  python3 -B scripts/check_all.py                          # 完整检查（默认 = --full；同树 30 分钟内的全量通过结果可复用）
  python3 -B scripts/check_all.py --fresh                  # 不复用，强制真实执行
  python3 -B scripts/check_all.py --dev [--base REF]       # 日常迭代：必要范围；证明不了覆盖就 FULL_REQUIRED（退出码 5），不起全量
  python3 -B scripts/check_all.py --gate [--base REF]      # 发版/排障门禁：完整检查，通过为 GATE_PASS（快车道未启用）；提交/合并前不跑
  python3 -B scripts/check_all.py --plan --phase dev|gate  # 只读解释 dev / gate 会跑什么、会得到什么结论
  python3 -B scripts/check_all.py --changed [--base REF]   # 按变更自动保守选测（不确定即回退全量）
  python3 -B scripts/check_all.py --plan [--base REF]      # 只读输出选测计划与理由，不跑测试、不写仓库、不加锁
  python3 -B scripts/check_all.py --quick                  # 只跑语法检查与一致性检查（不是行为回归）
  python3 -B scripts/check_all.py --list                   # 只列出要跑的命令（不起子进程、不建目录）
  python3 -B scripts/check_all.py --profile                # 输出预检逐步耗时与慢测排行
  python3 -B scripts/check_all.py --baseline 旧报告.json     # 测试后比较失败用例名（新增 / 相同 / 消失），不改结论
  python3 -B scripts/check_all.py --rerun-failed           # 测试后把定位到的失败文件各再跑一次，分清偶发与稳定
  python3 -B scripts/check_all.py --jobs N --python-jobs N --run-timeout S --report-json PATH
  python3 -B scripts/check_all.py --node <可执行文件>       # Windows 开发机用宿主自带的 Node
  python3 -B scripts/check_all.py --guard -- node --test tests/x.test.cjs
                                                           # 单条命令放进看门狗里跑（排查挂死 / 失控测试）
  python3 -B scripts/check_all.py --allow-live             # 调试口 9229 在听时也跑真机几何套件（缺省摘掉）

真机套件（tests/overlay-git-geometry.test.cjs、tests/overlay-quota-geometry.test.cjs）发现 127.0.0.1:9229 在听就会连上
正在运行的 ZCode，对同一个页面做视口仿真。缺省情况下本脚本探测到调试口在听就把这两个文件从测试清单里摘掉并打印
[范围] 说明——用户正在用的窗口不该被一次例行检查接管；确实要验真机几何时加 --allow-live。--guard 透传的单条命令
是调用者点名要跑的，不经过这道摘除。
"""
import argparse
import errno
import glob
import hashlib
import importlib.util
import json
import locale
import math
import os
import platform
import re
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import uuid
from collections import deque
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SYNTAX_TARGETS = ("overlay.js", "inject-main.cjs", "main-supervisor.cjs", "domain-git.cjs", "domain-turn-text.cjs", "domain-release-notes.cjs", "domain-usage-detail.cjs", "domain-project-icons.cjs", "domain-market-settings.cjs", "domain-resmon.cjs", "domain-enhance.cjs", "domain-quota-detail.cjs", "domain-settings.cjs", "domain-sysmon.cjs", "domain-supporters.cjs", "domain-stats-pump.cjs", "domain-performance.cjs", "domain-theme.cjs", "quota-client.cjs", "model-puller.cjs", "sysmon-client.cjs", "pet-library.cjs", "fastfetch-manager.cjs", "theme-contract.cjs", "theme-json.cjs", "theme-store.cjs", "theme-trust.cjs",
               "plugins/zcode-token-usage-statusbar/market-engine.cjs",
               "plugins/zcode-token-usage-statusbar/extension-market.cjs")
USERSCRIPTS = ("zusage-mobile.user.js", "zusage-mobile.debug.user.js")
USERSCRIPT_SCRIPT = "scripts/build_mobile_userscript.py"
USERSCRIPT_DIR = "userscripts"   # 工作目录下的构建子目录，快检查结束即删
MAX_FAILURE_NAMES = 20
WATCH_INTERVAL = 0.25        # 看门狗采样间隔（秒）
POLL_INTERVAL = 0.02         # 预检阶段的完成轮询间隔（秒）：与看门狗采样解耦，短步骤不必空等采样间隔
WATCH_DEFAULT_MB = 2048      # 单个进程常驻内存上限：单个测试进程正常在几百 MB 以内，失控的测试以 GB/秒计地涨
QUICK_MAX_PARALLEL = 2       # 预检同一阶段内有界并发的上限（步骤都已证明只读且互不依赖）
DEFAULT_RUN_TIMEOUT_S = 1200.0   # 普通检查的整体 monotonic 超时（20 分钟；0 表示显式不限）
DEFAULT_NODE_STEP_TIMEOUT_S = 300.0   # 一次 Node 运行器步骤的最长执行时间；整体时限仍独立生效
DEFAULT_NODE_BATCH_TIMEOUT_S = 900.0  # 单个 Node 运行器可装下数百个文件，整批另留 15 分钟上限
DEFAULT_LOCK_TIMEOUT_S = 600.0   # 跨 worktree 重型检查互斥锁的等待上限（10 分钟；0 表示占用即阻塞）
NODE_CMDLINE_SOFT_LIMIT = 20000  # Node 测试文件清单超过这个命令行长度就受控分批（Windows CreateProcess 上限 32767）
REUSE_TTL_S = 1800.0          # 全量通过结果的可复用时限（30 分钟）：本机环境变化不会让记录失效，靠时限兜底
REUSE_KEEP = 8                # 结果目录最多保留的记录数，按存入时间淘汰
REUSE_SCHEMA = "zusage-check-reuse/1"   # 执行语义变了就升它，旧记录全部自然失效
GREEN_BASE_MAX_AGE_S = 24 * 3600   # 绿基线候选的年龄上限：比复用时限长得多——「那棵树被完整验证过」隔天仍成立
GREEN_BASE_CHECK_MAX = 5      # --changed 缺省基线至多向前核对这么多条绿记录，避免在坏库里翻箱倒柜
TIMINGS_PATH = Path(__file__).resolve().with_name("check_timings.json")   # Python 分片用的耗时表
TIMINGS_RELPATH = "scripts/check_timings.json"
_JUNIT_PROBE = "require('node:test')('probe', () => {});\n"   # 探测目标 Node 是否支持 junit 报告器的空用例
GUARD_EXIT = 3               # --guard 下被看门狗终止的退出码
BLOCKED_EXIT = 4             # 重型检查互斥锁拿不到（占用超时 / 平台不支持）：既不是通过也不是测试失败
FULL_REQUIRED_EXIT = 5       # 新模式的 --dev：必要定向子集已跑，但证明不了覆盖（高风险/未知/基线不可信），合并或部署前要集中完整验证
STALE_EXIT = 6               # 新模式的证据不可用：检查期间工作树变了，或取不到指纹（旧模式照旧是 FAILED=1）
DEV_LOCK_TIMEOUT_S = 10.0    # --dev 没显式给 --lock-timeout 时的等锁上限：迭代检查排不上队就尽快 BLOCKED
FAST_GATE_MODE = "shadow"    # --gate 快车道：shadow＝只判定不启用。没有可信 anchor 与累计账本之前 gate 一律完整检查
RISK_LEVELS = ("L0", "L1", "L2", "L3")   # L0 纯文档、L1 隔离的单测试改动、L2 已证实的业务域闭包、L3 其余与未知
MAX_AUTO_REPLAN = 1           # 计划之后、预检结束之前树变了：按新树重来这么多次，再变就作废
# 快照链断在各段的说法（报告 stale_at 是键）：结果一律不签，新模式 STALE、旧模式 FAILED
STALE_REASONS = {
    "plan_to_preflight": "计划之后、预检结束之前工作树又变了，重算一次也没能对上，结果作废",
    "lock_wait": "等锁期间工作树被修改：预检与计划验证的不是现在这棵树，没有启动测试",
    "tests": "检查期间工作树被修改，结果作废",
}
_NO_WINDOW = 0x08000000 if os.name == "nt" else 0   # CREATE_NO_WINDOW：父进程没有控制台时子进程不闪黑框
_TAP_COUNT = re.compile(r"^# (tests|pass|fail|skipped) (\d+)", re.M)
_TAP_CANCELLED = re.compile(r"^# cancelled (\d+)", re.M)
_TAP_RESULT = re.compile(r"^( *)(not )?ok \d+ - (.*)$", re.M)
_UT_RAN = re.compile(r"^Ran (\d+) tests? in", re.M)
_UT_BAD = re.compile(r"^(FAIL|ERROR): (\S+) \((\S+)\)", re.M)
_UT_END = re.compile(r"^(OK|FAILED)( \(.*\))?\s*$", re.M)
_UT_SKIPPED = re.compile(r"skipped=(\d+)")
_PS_ROW = re.compile(r"^\s*(\d+)\s+(\d+)\s+(\d+)\s*(.*?)\s*$")
_SYNC_BUILDER_FAILED = re.compile(r"^(?:构建校验失败|缺少构建脚本): (scripts/\S+)", re.M)
# 选测时的 Python 运行器：与 `unittest discover -s tests` 相同的导入路径（tests/ 入 sys.path、模块名不带包前缀），
# 经标准 unittest.main 加载指定模块；设了 ZUSAGE_PY_PROFILE_OUT 时换用计时 result（只记录每个用例的耗时，不改判定），
# 路径里的 {pid} 换成本进程号——多片并行时各写各的文件。
_PY_RUNNER = r'''
import atexit, json, os, sys, time, unittest
sys.path.insert(0, os.path.abspath("tests"))
names = [os.path.basename(arg.replace("\\", "/"))[:-3] for arg in sys.argv[1:]]
profile_out = os.environ.get("ZUSAGE_PY_PROFILE_OUT")
if profile_out:
    profile_out = profile_out.replace("{pid}", str(os.getpid()))
timings = []
if profile_out:
    class TimedResult(unittest.TextTestResult):
        def startTest(self, test):
            self._t0 = time.monotonic()
            super().startTest(test)
        def stopTest(self, test):
            started = getattr(self, "_t0", None)
            if started is not None:
                timings.append([test.id(), round((time.monotonic() - started) * 1000.0, 3)])
            super().stopTest(test)
    class TimedRunner(unittest.TextTestRunner):
        resultclass = TimedResult
    def _dump():
        try:
            with open(profile_out, "w", encoding="utf-8") as handle:
                json.dump(timings, handle)
        except OSError:
            pass
    atexit.register(_dump)
    unittest.main(module=None, argv=["unittest"] + names, testRunner=TimedRunner)
else:
    unittest.main(module=None, argv=["unittest"] + names)
'''
_EXTRA_CHILD_ENV = {}   # --profile / --write-timings 时放入计时结果路径；子进程环境的其余键一律来自 os.environ
_sleep = time.sleep
_monotonic = time.monotonic


def _load_sibling(name, filename):
    path = Path(__file__).resolve().with_name(filename)
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


_impact = _load_sibling("_zusage_check_impact", "check_impact.py")
_runtime = _load_sibling("_zusage_check_runtime", "check_runtime.py")


def child_env():
    """子进程环境。--node 指向宿主的 Electron（ZCode.exe）时必须带 ELECTRON_RUN_AS_NODE=1：缺了它
    Electron 以客户端身份启动，--check 落空；对正式 Node 与 Python 子进程无影响。"""
    env = dict(os.environ, ELECTRON_RUN_AS_NODE="1")
    env.update(_EXTRA_CHILD_ENV)
    return env


def decode_output(data):
    """子进程输出按字节读再解码：Node 与 UTF-8 模式下的 Python 写 UTF-8，中文 Windows 默认代码页下的
    Python 写 GBK。先按 UTF-8 严格解，解不开再按区域代码页解（残缺字节替换）——不改子进程的编码，
    默认代码页下的问题照旧会在测试里暴露，这里只是把它们读对。"""
    if isinstance(data, str):
        return data
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        try:
            return data.decode(locale.getpreferredencoding(False) or "utf-8", errors="replace")
        except LookupError:   # 区域编码名系统不认识：退回 UTF-8，解不开的字节替换
            return data.decode("utf-8", errors="replace")


def syntax_commands(node):
    steps = []
    for name in SYNTAX_TARGETS:
        if not (ROOT / name).is_file():
            continue
        # 带目录的目标（插件目录下的文件）把日志名压平：日志目录只建一层，stem 里不能有路径分隔符
        stem = "node-check-" + name.replace("/", "__")
        steps.append(("语法", "node --check " + name, [node, "--check", name], stem))
    return steps


# 根产物的语法检查合并成一个 node 进程来跑：进程启动是这一阶段的主要开销（每个约 0.15 秒，29 个文件），解析本身省不掉。
# 对外仍是每个文件一条步骤记录——步骤 id、日志文件名、失败归属都不变，只有进程数从 29 变成 1。
SYNTAX_BATCH_STEM = "node-check-batch"
_SYNTAX_MARK = "\x01zusage-syntax\x01"    # 合并进程的输出协议：<标记>\t<文件>\t<ok|fail>\t<毫秒>；坏文件的报错正文到 <结束> 行为止
_SYNTAX_END = "\x01zusage-syntax-end\x01"
SYNTAX_BATCH_JS = r"""
"use strict";
const fs = require("fs"), vm = require("vm"), cp = require("child_process");
const MARK = "\x01zusage-syntax\x01", END = "\x01zusage-syntax-end\x01";
let bad = 0;
for (const file of process.argv.slice(1)) {
  const began = Date.now();
  const emit = (verdict, detail) => {
    process.stdout.write(MARK + "\t" + file + "\t" + verdict + "\t" + (Date.now() - began) + "\n" + detail + (detail ? (detail.endsWith("\n") ? "" : "\n") + END + "\n" : ""));
  };
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    bad++;
    emit("fail", String((err && err.message) || err));
    continue;
  }
  // 首行 shebang 换成注释：node --check 也只在正文以 "#!" 开头时摘掉它。这里不摘 BOM——带 BOM 再带 shebang 的文件
  // node --check 判失败，先摘 BOM 再换 shebang 就会判成通过（比 node --check 宽）
  if (text.slice(0, 2) === "#!") text = "//" + text.slice(2);
  try {
    // 与 node --check 同样的包裹：按 CommonJS 模块解析（顶层 return 合法），只编译不执行
    new vm.Script("(function (exports, require, module, __filename, __dirname) {" + text + "\n})", {filename: file});
    emit("ok", "");
  } catch (err) {
    // 判了失败再用 node --check 复核并以它为准：报错用它带的源码行与插入符（只在真有坏文件时才多起进程）
    const exact = cp.spawnSync(process.execPath, ["--check", file], {encoding: "utf8"});
    if (exact.status === 0) { emit("ok", ""); continue; }
    bad++;
    emit("fail", exact.stderr || String((err && err.message) || err));
  }
}
process.exitCode = bad ? 1 : 0;
"""


def _is_root_syntax_stage(stage):
    """预检的第一个阶段：仓库里那批产物的逐文件 node --check。油猴脚本的两条语法检查在别的阶段，查的是临时目录里的构建产物。"""
    return bool(stage) and all(kind == "语法" and cmd[1:2] == ["--check"] and not os.path.isabs(cmd[2]) for kind, _name, cmd, _stem in stage)


def _module_type_dir(path):
    """从 path 所在目录一路往上找第一份 package.json（与 Node 的查找范围相同，不限于仓库内）：它声明
    "type": "module" 时返回 True（其中的 .js 按 ES 模块解析）。Node 会直接拒绝的 package.json——读不懂、顶层
    不是对象、type 不是字符串——这里也按 True：宁可不合并。"""
    folder = Path(path).resolve().parent
    for candidate in [folder] + list(folder.parents):
        pkg = candidate / "package.json"
        if pkg.is_file():
            try:
                doc = json.loads(pkg.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                return True
            return (not isinstance(doc, dict) or ("type" in doc and not isinstance(doc["type"], str))
                    or doc.get("type") == "module")
    return False


def _syntax_batchable(names):
    """合并进程按 CommonJS 包裹编译，判定的宽严要与 node --check 相同。node --check 会按 ES 模块解析的目标
    （.mjs，或 package.json 声明 type: module 的目录下的 .js）不交给它：这一批退回逐个起进程，与合并之前一样。"""
    return not any(name.endswith(".mjs") or (name.endswith(".js") and _module_type_dir(ROOT / name)) for name in names)


def _split_syntax_batch(batch, stage, log_dir):
    """把合并进程的那一条记录拆回每个文件一条，字段与逐个起进程时相同。输出里带逐文件标记的按标记算；
    没有逐文件结果可记（进程没起来、中途被杀、退出码非零却没点名任何文件，或者正常结束却有文件没拿到结果）
    时记在第一个还没轮到的文件名下并判失败——没有证据不算通过；它后面的算没轮到，读出来与合并前
    「这一步失败，后面的不再启动」一样。"""
    output = batch["output"] if batch["output"] is not None else decode_output(batch["log"].read_bytes())
    found, current, lines = {}, None, []
    for line in output.splitlines():
        if line.startswith(_SYNTAX_MARK + "\t"):
            _mark, target, verdict, millis = line.split("\t", 3)
            found[target] = {"verdict": verdict, "seconds": int(millis) / 1000.0, "detail": []}
            current, lines = target, found[target]["detail"]
        elif line == _SYNTAX_END or (current is not None and line.endswith(_SYNTAX_END)):
            if line != _SYNTAX_END:                      # 结束标记粘在报错正文最后一行的末尾
                lines.append(line[:-len(_SYNTAX_END)])
            current, lines = None, []
        elif current is not None:
            lines.append(line)
    records, offset, blamed = [None] * len(stage), 0.0, False
    for index, (_kind, name, cmd, stem) in enumerate(stage):
        item = found.get(cmd[2])
        if item is None:
            continue
        code = 0 if item["verdict"] == "ok" else 1
        blamed = blamed or code != 0
        log = Path(log_dir) / (stem + ".log")
        log.write_text("\n".join(item["detail"]), encoding="utf-8", errors="replace")
        records[index] = {"name": name, "stem": stem, "code": code, "log": log, "seconds": item["seconds"], "began": offset,
                          "reason": None, "peak": batch["peak"], "agg": batch["agg"], "note": batch["note"], "output": None}
        offset += item["seconds"]
    missing = [i for i, record in enumerate(records) if record is None]
    if not blamed and (batch["reason"] is not None or batch["code"] != 0 or missing):
        index = missing[0] if missing else len(records) - 1
        log = Path(log_dir) / (stage[index][3] + ".log")
        if batch["code"] == 0 and batch["reason"] is None:
            # 进程正常结束，却有文件没拿到结果（一个逐文件标记都没有，或标记只输出了一部分）：没有证据不算通过
            output = (output.rstrip("\n") + "\n" if output.strip() else "") + (
                "合并进程结束时没有给出「%s」的结果（退出码 0，逐文件标记不全）：没有证据不算通过\n" % stage[index][1])
        log.write_text(output, encoding="utf-8", errors="replace")
        records[index] = dict(batch, name=stage[index][1], stem=stage[index][3], log=log, output=output,
                              reason=batch["reason"] or (
                                  "合并进程结束时没有给出逐文件的语法检查结果" if missing
                                  else "合并进程以退出码 %s 结束，却没有点名任何文件" % batch["code"]))
    batch["log"].unlink()
    return records


def _run_quick_stage(stage, popen, work_dir, mem_mb, deadline):
    """预检的一个阶段。根产物那一批语法检查合并成一个 node 进程跑完，再拆回逐文件记录；其余阶段照旧。"""
    names = [cmd[2] for _kind, _name, cmd, _stem in stage]
    if not _is_root_syntax_stage(stage) or not _syntax_batchable(names):
        return _run_stage(stage, QUICK_MAX_PARALLEL, popen, work_dir, mem_mb, deadline, stop_on_fail=True)
    batch_step = ("语法", "node --check " + " ".join(names), [stage[0][2][0], "-e", SYNTAX_BATCH_JS] + names, SYNTAX_BATCH_STEM)
    batch = _run_stage([batch_step], 1, popen, work_dir, mem_mb, deadline, stop_on_fail=True)[0]
    return _split_syntax_batch(batch, stage, work_dir) if batch is not None else [None] * len(stage)


def consistency_commands(base_ref=None, node="node"):
    """构建与副本一致性。六个 build_*.py（外加 theme_pkg.py 的一致性口径）的构建校验由 sync_plugin.py --check
    在进程内各跑一次（同一个 main(["--check"])），它同时核对根文件、6 处分发清单与全部插件副本；失败时点名是
    哪个构建器，这里据此给出独立的失败名。主题包的主包排除与构建可复现另由 theme_pkg.py check 独立裁决。
    standalone 的 build_*.py --check 原始 CLI 不变。base_ref 只透传给 VERSION 顺延检查；
    node 透传给独立转换验证与 theme_pkg.py check——它们只认转交进来（或环境变量 ZUSAGE_TEST_NODE 指过来）的 Node，
    PATH 上没有 node 的机器（Windows 开发机靠 --node 指宿主自带的 ZCode.exe）不转交，前者整条红、后者的
    「构建可复现」一节恒 SKIP（每日巡检 2026-12-18 WDA-333）。"""
    py = sys.executable
    return [
        ("一致性", "sync_plugin.py --check", [py, "-B", "sync_plugin.py", "--check"], "sync_plugin"),
        # 主题包发布输入检查（specs/theme-on-demand.md §13）：vendor 摘要＋构建可复现＋主包排除
        # （无 theme-engine.js、无 Pixi／雪专属标记、主题包源码不进 overlay.js）。开发期只调 check；
        # release-inputs（信任根严格性）仅 release_tool.py preflight 调用。
        ("一致性", "theme_pkg.py check",
         [py, "-B", "scripts/theme_pkg.py", "check", "--root", ".", "--node", node], "theme_pkg_check"),
        # 独立转换验证（2026-12-15 构建安全审查）：六个拼接产物由 vendored acorn 裁判证明「只删了注释」。
        # 失败或 node/裁判缺失即红（fail-closed）；词法器/构建脚本/分片改动都会经这里核对转换语义。
        ("一致性", "verify_js_transform.py",
         [py, "-B", "scripts/verify_js_transform.py", "--node", node], "verify_js_transform"),
        # WorkBuddy 插件副本一致性（RaxBox S06 R2-B：内容漂移曾逃过全量检查——sync_plugin
        # 只核对 ZCode 插件副本与六清单，WB 副本由独立脚本核对；S07 纳入预检链）
        ("一致性", "sync_workbuddy_plugin.py --check", [py, "-B", "scripts/sync_workbuddy_plugin.py", "--check"], "sync_workbuddy_plugin"),
        # UI 一致性静态棘轮（specs/ui-design-system.md §7）：只读，对照 scripts/ui_consistency_baseline.json


        ("一致性", "check_ui_consistency.py --check", [py, "-B", "scripts/check_ui_consistency.py", "--check"], "check_ui_consistency"),
        # UI Lab 同源校验（docs/ui/DESIGN.md §5）：重新生成 docs/ui/ui-lab.html 并与仓库里的逐字节比较
        ("一致性", "ui_lab_build.py --check", [py, "-B", "scripts/ui_lab_build.py", "--check"], "ui_lab_build"),
        # 源码约定静态棘轮：把指令文档里可机械判定的条款钉成检查，规则表与逐条自证在 scripts/check_conventions.py
        ("一致性", "check_conventions.py", [py, "-B", "scripts/check_conventions.py"], "check_conventions"),
        # 代理面向文本静态契约（AGENTS.md、docs/rules、.zcode/skills）：路径、链接、体量与存量违规对照只降不升的基线
        ("一致性", "check_agent_docs.py", [py, "-B", "scripts/check_agent_docs.py"], "agent_docs"),
        # VERSION 顺延检查：分片有已提交的代码改动而 VERSION 没离开基线值即失败；取不到基线时它自己打印 [跳过]
        ("一致性", "check_overlay_version.py", [py, "-B", "scripts/check_overlay_version.py"] + (["--base", base_ref] if base_ref else []),
         "check_overlay_version"),
    ]


def userscript_commands(node, out_dir):
    """油猴脚本三步：构建到 out_dir → 对两份构建结果做语法检查 → 只读 --check 核对磁盘产物与当前源码
    逐字节一致。out_dir 在 --list 里是占位串，不起子进程也不建目录。"""
    py = sys.executable
    script = Path(USERSCRIPT_SCRIPT).name
    out = str(out_dir)
    steps = [
        ("油猴脚本", f"{script} --out-dir {out}",
         [py, "-B", USERSCRIPT_SCRIPT, "--out-dir", out], "build_mobile_userscript"),
    ]
    for name in USERSCRIPTS:
        steps.append(("语法", f"node --check {name}", [node, "--check", str(Path(out_dir) / name)], "node-check-" + name))
    steps.append((
        "一致性",
        f"{script} --check --out-dir {out}",
        [py, "-B", USERSCRIPT_SCRIPT, "--check", "--out-dir", out],
        "build_mobile_userscript_check",
    ))
    return steps


# ---------------------------------------------------------------- 预检步骤注册表
# 一个步骤是四元组 (类别, 展示名, 命令, 步骤 id)；步骤 id 就是报告 steps[].id 与日志文件名。规则 required_quick 写的是
# 「逻辑 id」：多数与步骤 id 同名；没有自己命令的逻辑 id 由 QUICK_SATISFIED 映射到满足它的步骤。构建类逻辑 id 由
# sync_plugin.py --check 整步满足——它在进程内把各构建器的校验各跑一遍（整步 0.1 秒量级，拆开省不出时间，
# 而且只有整步才会顺手发现「插件副本过期」）；油猴脚本展开成四步。
QUICK_SATISFIED = {
    "build_overlay": ("sync_plugin",),
    "build_quota": ("sync_plugin",),
    "build_puller": ("sync_plugin",),
    "build_sysmon": ("sync_plugin",),
    "build_pet": ("sync_plugin",),
    "build_mobile_userscript": ("build_mobile_userscript", "node-check-" + USERSCRIPTS[0],
                                "node-check-" + USERSCRIPTS[1], "build_mobile_userscript_check"),
}
# 依赖闭包：跑了键这一步就必须一起跑值里的步骤。两份插件副本是同一批分发文件的拷贝：核对其中一份时，另一份同样可能过期
# sync_plugin 重拼产物时（含 --dev 选测子集与多会话并行改动），独立转换验证必须同场：
# 否则「重拼出的产物未经验证就随一致性检查变绿」（2026-12-15 三轮 F01）。
QUICK_REQUIRES = {"sync_plugin": ("sync_workbuddy_plugin", "verify_js_transform")}
# 与改了什么无关、每次都跑的步骤：源码约定里有扫 docs/** 的条款，代理面向文本的体量与存量棘轮管着全部指令文档。
# 根产物的语法检查同样每次都跑（见 select_quick_steps；它们合并成一个 node 进程执行，见 _run_quick_stage）
QUICK_ALWAYS = ("agent_docs", "check_conventions")
# 失败归属：这一步红了该找谁（报告 failed_steps[].owner）；sync_plugin 的失败点名到具体构建器，见 step_owner
STEP_OWNERS = {
    "sync_plugin": "分发清单与插件副本（sync_plugin.py）",
    "theme_pkg_check": "主题包发布输入（scripts/theme_pkg.py check，specs/theme-on-demand.md §13）",
    "verify_js_transform": "转换安全验证（scripts/verify_js_transform.py + vendored acorn）",
    "sync_workbuddy_plugin": "WorkBuddy 插件副本（scripts/sync_workbuddy_plugin.py）",
    "check_ui_consistency": "UI 设计系统一致性（specs/ui-design-system.md）",
    "ui_lab_build": "UI Lab 产物（docs/ui/ui-lab.html，重新生成）",
    "check_conventions": "源码约定（scripts/check_conventions.py 的规则表）",
    "agent_docs": "代理面向文本（指令文档与 scripts/agent_docs_baseline.json）",
    "check_overlay_version": "浮层版本号顺延（VERSION）",
}


def all_quick_steps(node, out_dir, base_ref=None):
    """完整预检的全部步骤，平铺，顺序即执行顺序。"""
    userscripts = userscript_commands(node, out_dir)
    return syntax_commands(node) + consistency_commands(base_ref, node) + userscripts


def quick_stages(node, out_dir, base_ref=None, quick_ids=None):
    """预检 DAG：先语法，再构建/副本一致性，最后油猴脚本（构建 → 两份语法 → 只读核对）。
    每个内层列表是一个阶段，阶段内步骤只读且互不依赖、可有界并行；任一步失败就不再启动新步骤。
    quick_ids=None 是完整预检（--quick、完整检查与旧 --changed 不变）；给了逻辑 id 清单（--dev 且计划没有任何阻塞项）
    就只跑它们的依赖闭包与常跑步骤——阶段结构与顺序不变，只是每个阶段里留下被选中的步骤。清单里有注册表不认识的
    逻辑 id 时调用方必须先拦下（见 unknown_quick_ids），不能带着它进来。"""
    userscripts = userscript_commands(node, out_dir)
    stages = [syntax_commands(node), consistency_commands(base_ref, node), userscripts[:1], userscripts[1:3], userscripts[3:4]]
    if quick_ids is None:
        return stages
    chosen = select_quick_steps(quick_ids, [step for stage in stages for step in stage])
    return [[step for step in stage if step[3] in chosen] for stage in stages]


def quick_logical_ids():
    """注册表认识的全部逻辑 id（规则 required_quick 可写的值）：各步骤 id ∪ QUICK_SATISFIED 的键。"""
    return sorted({step[3] for step in all_quick_steps("node", "<临时目录>")} | set(QUICK_SATISFIED))


def unknown_quick_ids(quick_ids):
    """清单里注册表不认识的逻辑 id（不是字符串的也按其文本算），去重排序。空串、None、拼错的名字都算。"""
    known = set(quick_logical_ids())
    return sorted({str(qid) for qid in (quick_ids or []) if not isinstance(qid, str) or qid not in known})


def select_quick_steps(quick_ids, steps):
    """逻辑 id 清单 → {步骤 id: 选它的原因}：常跑步骤（always）∪ 各逻辑 id 的满足步骤及其依赖闭包
    （quick:<逻辑 id> / requires:<步骤 id>）。同一个步骤被多处要求时保留最先记下的原因。"""
    always = set(QUICK_ALWAYS) | {"node-check-" + name.replace("/", "__") for name in SYNTAX_TARGETS}
    chosen = {step[3]: "always" for step in steps if step[3] in always}
    queue = [(step_id, f"quick:{qid}") for qid in quick_ids or [] for step_id in QUICK_SATISFIED.get(qid, (qid,))]
    while queue:
        step_id, reason = queue.pop(0)
        if step_id in chosen:
            continue
        chosen[step_id] = reason
        queue.extend((dep, f"requires:{step_id}") for dep in QUICK_REQUIRES.get(step_id, ()))
    return chosen


def step_owner(step_id, output=None):
    """这一步红了该找谁：sync_plugin 的失败点名到具体构建器；其余按注册表的归属表。"""
    named = _builder_failure_name(step_id, output)
    if named:
        return named
    if step_id in STEP_OWNERS:
        return STEP_OWNERS[step_id]
    if step_id.startswith("node-check-"):
        return "语法检查"
    return "油猴脚本产物" if step_id == "build_mobile_userscript" or step_id.endswith("_userscript_check") else step_id


def node_test_files(root=None):
    # root 缺省在调用时才解析成模块的 ROOT（不绑死在默认参数里：借用别的工作树的脚本时改 ROOT 才生效）
    target = ROOT if root is None else Path(root)
    # glob.escape：仓库路径里的 [ 会被当成字符类
    files = sorted(glob.glob(os.path.join(glob.escape(str(target)), "tests", "*.test.cjs")))
    if not files:
        raise FileNotFoundError(f"{target / 'tests'} 下没有 *.test.cjs")
    return files


def relative_test_paths(files):
    """测试文件统一成仓库相对 POSIX 路径：命令行短（Windows CreateProcess 上限 32767 字符），日志也可读。"""
    base = ROOT.resolve()
    out = []
    for item in files:
        path = Path(item)
        if path.is_absolute():
            try:
                out.append(path.resolve().relative_to(base).as_posix())
            except ValueError:
                out.append(path.as_posix())
        else:
            out.append(str(item).replace("\\", "/"))
    return out


def node_batches(rel_files, soft_limit=NODE_CMDLINE_SOFT_LIMIT):
    """按命令行长度把测试文件清单切块，任何文件都不丢；长度不超限时恒为单批。"""
    batches, current, length = [], [], 0
    for item in rel_files:
        add = len(item) + 3   # 路径 + 一个空格 + 引号的余量
        if current and length + add > soft_limit:
            batches.append(current)
            current, length = [], 0
        current.append(item)
        length += add
    if current:
        batches.append(current)
    return batches


LIVE_DEBUG_ENDPOINT = ("127.0.0.1", 9229)   # 运行中的 ZCode 调试口：在听时下面两个套件会连上它并对同一个页面做视口仿真
LIVE_SUITES = ("tests/overlay-git-geometry.test.cjs", "tests/overlay-quota-geometry.test.cjs")


def live_window_listening(endpoint=LIVE_DEBUG_ENDPOINT, timeout=0.3):
    """本机调试口是否在听。只做一次 TCP 连接即断，不发 HTTP、不读任何页面。"""
    try:
        with socket.create_connection(endpoint, timeout=timeout):
            return True
    except OSError:
        return False


def without_live_suites(node_files, allow_live):
    """调试口在听且没有显式放行时，把真机几何套件从 Node 测试清单里摘掉。返回 (清单, 被摘掉的文件)。

    node_files 为 None 表示「全量发现集合」；没有东西可摘时原样返回 None，调用方的全量语义不变。"""
    if allow_live or not live_window_listening():
        return node_files, ()
    files = relative_test_paths(node_files if node_files is not None else node_test_files())
    dropped = [name for name in files if name in LIVE_SUITES]
    if not dropped:
        return node_files, ()
    return [name for name in files if name not in LIVE_SUITES], tuple(dropped)


_SLOW_NODE_PRIORITY = (
    # 实证长尾文件优先调度（LPT）：让最重文件从第 0 秒起跑，集合与覆盖率完全不变。
    # 顺序按 JUnit 实测文件耗时从长到短排列（inject-main-runtime 与 pill-theme 九兄弟排最前）。
    "tests/inject-main-runtime.test.cjs",
    "tests/overlay-pill-theme-compact-settle.test.cjs",
    "tests/overlay-pill-theme-compact-interactions.test.cjs",
    "tests/overlay-pill-theme-compact-speed-slot.test.cjs",
    "tests/fastfetch-manager.test.cjs",
    "tests/overlay-pill-theme-review-safety.test.cjs",
    "tests/overlay-pill-theme.test.cjs",
    "tests/overlay-pill-theme-speed-slot.test.cjs",
    "tests/overlay-pill-theme-speed-slot-narrow.test.cjs",
    "tests/overlay-pill-theme-regressions-misc.test.cjs",
    "tests/extension-market.test.cjs",
    "tests/inject-market-settings.test.cjs",
    "tests/pet-store.test.cjs",
    "tests/overlay-usage-detail-dialog.test.cjs",
    "tests/inject-project-icons.test.cjs",
    "tests/market-lifecycle.test.cjs",
    "tests/quota-client.test.cjs",
    "tests/fastfetch-e2e.test.cjs",
    "tests/pet-service.test.cjs",
    "tests/usage-detail-e2e.test.cjs",
)


def load_timings(path=None):
    """Python 耗时表 {python: {测试文件名: 毫秒}}。表缺失或坏掉返回空表：只影响怎么分片，检查照常跑。"""
    target = TIMINGS_PATH if path is None else Path(path)
    try:
        raw = json.loads(target.read_text(encoding="utf-8")).get("python")
    except (OSError, ValueError, AttributeError):
        raw = None
    table = {}
    if isinstance(raw, dict):
        for name, ms in raw.items():
            if (isinstance(name, str) and not isinstance(ms, bool) and isinstance(ms, (int, float))
                    and math.isfinite(ms) and ms >= 0):
                table[name] = float(ms)
    return {"python": table}


def shard_python_files(files, jobs, timings):
    """按耗时把 Python 测试文件 LPT 分配到至多 jobs 片：长文件先放、每次放进当前最闲的一片。
    返回非空的片，耗时最长的在前（先启动）；片内按文件名排序，结果与输入顺序无关。
    耗时表里没有的文件按已知耗时的中位数算，一个都没有时按文件名均分。"""
    count = max(1, min(int(jobs), len(files)))
    table = (timings or {}).get("python", {})
    cost = {name: table.get(name.rsplit("/", 1)[-1]) for name in files}
    known = sorted(value for value in cost.values() if value is not None)
    fallback = known[len(known) // 2] if known else 1.0
    bins, load = [[] for _ in range(count)], [0.0] * count
    for name in sorted(files, key=lambda item: (-(cost[item] if cost[item] is not None else fallback), item)):
        index = load.index(min(load))
        bins[index].append(name)
        load[index] += cost[name] if cost[name] is not None else fallback
    return [sorted(bins[index]) for index in sorted(range(count), key=lambda i: -load[i]) if bins[index]]


def order_node_files_lpt(rel_files):
    rank = {name: i for i, name in enumerate(_SLOW_NODE_PRIORITY)}
    return sorted(rel_files, key=lambda name: (0, rank[name]) if name in rank else (1, name))


def test_commands(node, node_files=None, python_files=None, jobs=None, concurrency_flag=True, lpt=False,
                  python_jobs=1, timings=None, junit_path=None, node_file_timeout=0):
    """实际执行用的测试命令，每个元素是 (类别, 名字, 命令, 步骤 id)。

    node_files / python_files 缺省为全量（兼容旧调用）。选测时只传选中的文件（仓库相对路径），
    允许某一语言为空列表（此时不生成该语言命令）。
    目标 Node 支持 --test-concurrency 且命令行不超长：单个 node --test 运行器 + 显式有界并发；
    否则每个文件一个受控的 node --test 进程，由本脚本按 jobs 限流（能力降级在输出里明示）。
    python_jobs 大于 1 时 Python 文件按耗时表分片（shard_python_files），每片一条命令；只有一片时步骤 id
    仍是 python-test（与旧调用一致）。junit_path 给出时 Node 运行器在 TAP 之外再输出一份 junit，用来把
    失败定位到文件。"""
    rel_node = relative_test_paths(node_files if node_files is not None else node_test_files())
    if lpt:
        rel_node = order_node_files_lpt(rel_node)
    py_files = relative_test_paths(python_files if python_files is not None
                                   else _impact.discover_test_files(ROOT)[1])
    batches = node_batches(rel_node)
    per_file = bool(batches) and not (concurrency_flag and len(batches) == 1)
    steps = []
    if batches:
        if not per_file:
            cmd = [node, "--test", "--test-reporter=tap"]
            if node_file_timeout:
                cmd.append(f"--test-timeout={node_file_timeout * 1000:g}")
            if jobs is not None:
                cmd.insert(2, f"--test-concurrency={jobs}")
            if junit_path is not None:
                # TAP 仍到标准输出（日志照旧），junit 另落文件；两个报告器并存时 TAP 的内容不变
                cmd += ["--test-reporter-destination=stdout", "--test-reporter=junit",
                        f"--test-reporter-destination={junit_path}"]
            steps.append(("测试", "node --test", cmd + batches[0], "node-test"))
        else:
            for index, name in enumerate(name for batch in batches for name in batch):
                cmd = [node, "--test", "--test-reporter=tap"]
                if node_file_timeout:
                    cmd.append(f"--test-timeout={node_file_timeout * 1000:g}")
                steps.append(("测试", f"node --test {name}", cmd + [name], f"node-test-{index + 1:03d}"))
    python_stems = []
    if python_files is None:
        steps.append(("测试", "python -m unittest",
                      [sys.executable, "-B", "-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"],
                      "python-test"))
        python_stems.append("python-test")
    elif py_files:
        shards = shard_python_files(py_files, python_jobs, timings)
        single = len(shards) == 1
        for index, shard in enumerate(shards):
            stem = "python-test" if single else f"python-test-{index + 1:02d}"
            label = "python -m unittest" if single else f"python -m unittest [{stem}]"
            steps.append(("测试", label, [sys.executable, "-B", "-c", _PY_RUNNER, *shard], stem))
            python_stems.append(stem)
    if per_file and steps and python_stems:
        # 逐文件受控模式：Python 排到队首占住自己的并发名额，Node 的同时数才守得住 jobs 上限（见 main 的 limit）
        head = [step for step in steps if step[3] in python_stems]
        steps[:] = head + [step for step in steps if step[3] not in python_stems]
    return steps


def _live_note(dropped):
    return (f"[范围] 调试口 {LIVE_DEBUG_ENDPOINT[0]}:{LIVE_DEBUG_ENDPOINT[1]} 在听：已从本次检查摘掉 {len(dropped)} 个真机几何套件"
            f"（它们会连上正在运行的 ZCode 并改它的视口）：{'、'.join(dropped)}。确实要验真机几何：加 --allow-live")


def parse_tap(text):
    """返回 (总数, 失败数, 跳过数, 失败用例名)。
    Node 把失败的子测试和它的父套件各算一条；这里只数最具体的失败用例。TAP 里子测试的结果行排在
    父套件的结果行之前：有缩进的 not ok 先记着，随后父级的 not ok 不再重复计；父级自己失败
    （下面没有更具体的失败）才用父类的名字。"""
    counts = {key: int(value) for key, value in _TAP_COUNT.findall(text)}
    names, pending = [], {}
    for indent, failed, name in _TAP_RESULT.findall(text):
        if not failed:
            continue
        depth = len(indent)
        if depth == 0:
            names.extend([item for level in sorted(pending) for item in pending[level]] or [name.strip()])
            pending = {}
        elif not any(level > depth for level in pending):
            pending.setdefault(depth, []).append(name.strip())
    names.extend(item for level in sorted(pending) for item in pending[level])
    return counts.get("tests", 0), len(names), counts.get("skipped", 0), names


def parse_tap_top_durations(text, limit=15):
    """顶层测试（无缩进的结果行）的耗时排行；嵌套子用例的时长不计入，避免重复加总。"""
    lines = text.splitlines()
    items = []
    for index, line in enumerate(lines):
        match = re.match(r"^(not )?ok \d+ - (.+)$", line)
        if not match:
            continue
        duration = None
        for follow in lines[index + 1:index + 6]:
            found = re.match(r"^  duration_ms:\s*([0-9.]+)", follow)
            if found:
                duration = float(found.group(1))
                break
        if duration is not None:
            items.append((round(duration, 1), match.group(2).strip(), bool(match.group(1))))
    items.sort(key=lambda item: item[0], reverse=True)
    return items[:limit]


def parse_unittest(text):
    """返回 (总数, 失败数, 跳过数, 失败用例名)。同一个用例又 FAIL 又 ERROR 各算一条，按出现顺序去重。"""
    ran = _UT_RAN.search(text)
    seen, names = set(), []
    for kind, name, cls in _UT_BAD.findall(text):
        if (kind, name, cls) not in seen:
            seen.add((kind, name, cls))
            names.append(f"{kind}: {name} ({cls})")
    # 汇总行后面可能还跟着某个用例子进程的残留输出，所以要找最后一条汇总行，不能只看末尾
    ends = _UT_END.findall(text)
    skipped = _UT_SKIPPED.search(ends[-1][1] or "") if ends else None
    return (int(ran.group(1)) if ran else 0), len(names), (int(skipped.group(1)) if skipped else 0), names


def judge_suite(is_node, code, text, reason):
    """严格判定一套测试的结果。退出码 0 不足以判绿：被看门狗终止、缺测试汇总、0 个用例、有用例被取消，
    任一成立都不通过（没有可信的汇总就不能声称通过）。返回 {total, bad, skipped, names, ok, why}。"""
    if is_node:
        total, bad, skipped, names = parse_tap(text)
        has_summary = _TAP_COUNT.search(text) is not None
        found = _TAP_CANCELLED.search(text)
        cancelled = int(found.group(1)) if found else 0
    else:
        total, bad, skipped, names = parse_unittest(text)
        has_summary = _UT_RAN.search(text) is not None
        cancelled = 0
    why = None
    if reason is not None:
        why = "terminated:" + reason
    elif code != 0:
        why = "nonzero-exit"
    elif not has_summary:
        why = "missing-summary"
    elif total <= 0:
        why = "zero-tests"
    elif cancelled > 0:
        why = f"cancelled-tests:{cancelled}"
    elif bad > 0:
        why = f"failed-tests:{bad}"
    return {"total": total, "bad": bad, "skipped": skipped, "names": names, "ok": why is None, "why": why}


_XML_INVALID_RE = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")


def parse_junit(path):
    """解析 Node 运行器的 junit 输出，按文件汇总失败：{仓库相对路径: 失败数}。
    这里只数带 failure / error 的用例。文件读不了、解不开、不是 junit，或者有失败用例不带 file 属性
    （实测 Node 22.17 的 junit 不带、Node 26 带），返回 None：定位不了要如实说，不拿空表或半份清单
    冒充「失败文件就这些」。"""
    import xml.etree.ElementTree as ElementTree
    try:
        raw = Path(path).read_bytes().decode("utf-8", errors="replace")
    except OSError:
        return None
    # Node 的报告器把用例名原样写进属性：名字里的控制字符（实测有用 \x01 当哨兵的用例）会让整份输出不是
    # 合法 XML。定位只需要 file 属性与失败标记，先把 XML 1.0 不允许的字符剔掉再解析
    try:
        root = ElementTree.fromstring(_XML_INVALID_RE.sub("", raw).encode("utf-8"))
    except (ElementTree.ParseError, ValueError):
        return None
    base = ROOT.resolve()
    failed, unlocated = {}, 0
    for case in root.iter("testcase"):
        if case.find("failure") is None and case.find("error") is None:
            continue
        file_attr = case.get("file")
        if not file_attr:
            unlocated += 1
            continue
        try:
            rel = Path(file_attr).resolve().relative_to(base).as_posix()
        except (ValueError, OSError):
            rel = Path(file_attr).as_posix()
        failed[rel] = failed.get(rel, 0) + 1
    if unlocated:
        return None   # 有一条失败定位不了就整体说定位不了：半份清单会让复跑结论看起来是完整的
    return failed


def python_files_of_failures(names, known_files):
    """把 unittest 的失败名（`FAIL: 名字 (模块.类)`）定位到测试文件；只认已知文件，认不出的不猜。
    模块导入失败时 unittest 报的是 `ERROR: 模块名 (unittest.loader._FailedTest.模块名)`：模块名在用例名那一位。
    返回 {仓库相对路径: 失败数}。"""
    known = set(known_files)
    failed = {}
    for name in names:
        found = _UT_BAD.match(name)
        test_name, cls = (found.group(2), found.group(3)) if found else ("", name.rsplit("(", 1)[-1].rstrip(")"))
        if cls.startswith("unittest.loader._FailedTest"):
            module = test_name
        else:
            module = cls.split(".")[0] if cls else ""
        if not module.startswith("test_"):
            continue
        rel = f"tests/{module}.py"
        if rel in known:
            failed[rel] = failed.get(rel, 0) + 1
    return failed


def _failed_files(is_node, per_file, judged, parts, node_steps, junit_path, python_files):
    """把一套测试的失败定位到文件：[{file, failures}]，没有失败时是空表；定位不了时返回 None（调用方如实说明，不猜）。
    Node：单个运行器时读 junit，逐文件受控时每一步就是一个文件；Python：由失败名里的模块名定位。"""
    if not any(item["bad"] for item in judged):
        return []
    if is_node:
        if per_file:
            by_stem = {step[3]: step[2][-1] for step in node_steps}
            return [{"file": by_stem[part["stem"]], "failures": item["bad"]}
                    for part, item in zip(parts, judged) if item["bad"] > 0 and part["stem"] in by_stem]
        parsed = parse_junit(junit_path) if junit_path is not None else None
        return None if parsed is None else [{"file": rel, "failures": count} for rel, count in sorted(parsed.items())]
    merged = {}
    for item in judged:
        for rel, count in python_files_of_failures(item["names"], python_files or ()).items():
            merged[rel] = merged.get(rel, 0) + count
    return [{"file": rel, "failures": count} for rel, count in sorted(merged.items())]


def _rerun_result(is_node, record):
    """一次复跑的结论：{trusted, passed, bad, names, note}。trusted=False 表示这次复跑说明不了问题（没启动、
    被看门狗终止、没有可信的测试汇总），note 写原因；trusted=True 时 passed = 退出码 0 且没有失败用例。
    退出码非零时 judge_suite 不再往下看输出，这里补看一次：测试正常跑完但有失败（退出码 1）是「仍红」，
    不是「没跑成」。"""
    base = {"trusted": False, "passed": False, "bad": 0, "names": []}
    if record is None:
        return dict(base, note="到整体时限，未启动")
    if record["reason"] is not None:
        return dict(base, note=f"被看门狗终止（{record['reason']}）")
    text = decode_output(record["log"].read_bytes())
    again = judge_suite(is_node, record["code"], text, None)
    if again["why"] == "nonzero-exit":
        summary = judge_suite(is_node, 0, text, None)
        if (summary["why"] or "").startswith("failed-tests:"):
            return dict(summary, trusted=True, passed=False, note=None)   # 正常跑完、有失败：仍红
        return dict(base, note=f"退出码 {record['code']}，且没有解析到失败用例（{summary['why'] or '输出全绿'}）")
    if again["ok"]:
        return dict(again, trusted=True, passed=True, note=None)
    return dict(base, note=again["why"])


def _rerun_failed_files(args, popen, work_dir, report, budget, deadline, python_files):
    """--rerun-failed：对定位到的失败文件各原样再跑一次（同一看门狗与内存上限），逐文件给出
    「通过 → 偶发」「仍红 → 稳定失败」或「没跑成」。只用于定责，不改首跑的结论与退出码。
    返回 {node: [{file, first_failures, rerun_ok, detail}], python: [...], note}；rerun_ok 为 None 表示没跑成。"""
    node_files, python_failed = [], []
    for suite in report["suites"]:
        target = node_files if suite["name"] == "node --test" else python_failed
        target.extend(item["file"] for item in (suite.get("failed_files") or []) if item["file"] not in target)
    out = {"node": [], "python": [], "note": None}
    if not node_files and not python_failed:
        out["note"] = "没有定位到失败的文件，未复跑"
        print(f"[复跑] {out['note']}")
        return out
    steps = [("复跑", f"node --test {rel}", [args.node, "--test", "--test-reporter=tap", rel], f"rerun-node-{index + 1:03d}")
             for index, rel in enumerate(node_files)]
    if python_failed:
        steps.append(("复跑", "python -m unittest [rerun]",
                      [sys.executable, "-B", "-c", _PY_RUNNER, *python_failed], "rerun-python"))
    records = _run_stage(steps, max(1, budget["jobs"]), popen, work_dir, args.mem_mb, deadline, stop_on_fail=False)
    first = {item["file"]: item["failures"] for suite in report["suites"]
             for item in (suite.get("failed_files") or [])}

    def verdict(again, failures):
        """(rerun_ok, 说明)：没跑成为 None；可信的复跑按有没有失败分偶发与稳定失败。"""
        if not again["trusted"]:
            return None, f"没跑成（{again['note']}）"
        if again["passed"]:
            return True, "通过 → 偶发"
        return False, f"仍红（{failures} 条）→ 稳定失败"

    for rel, record in zip(node_files, records[:len(node_files)]):
        again = _rerun_result(True, record)
        ok, detail = verdict(again, again["bad"])
        print(f"[复跑] {rel}：首跑失败 {first.get(rel, 0)} 条，复跑{detail}")
        out["node"].append({"file": rel, "first_failures": first.get(rel, 0), "rerun_ok": ok, "detail": detail})
    if python_failed:
        # 几个文件在同一个进程里复跑：输出可信时，解析得到失败的文件仍红，解析不到的这次是通过
        again = _rerun_result(False, records[len(node_files)] if len(records) > len(node_files) else None)
        still = python_files_of_failures(again["names"], python_failed)
        for rel in python_failed:
            if again["trusted"] and not again["passed"] and rel not in still:
                ok, detail = True, "通过 → 偶发（同批其它文件仍红）"
            else:
                ok, detail = verdict(again, still.get(rel, 0))
            print(f"[复跑] {rel}：首跑失败 {first.get(rel, 0)} 条，复跑{detail}")
            out["python"].append({"file": rel, "first_failures": first.get(rel, 0), "rerun_ok": ok, "detail": detail})
    return out


def _report_baseline(baseline, suites, path):
    """--baseline 的对照：打印并返回各套件的新增 / 相同 / 消失。只比较失败名单，不改结论。"""
    diff = baseline_diff(baseline, suites)
    print(f"[对照] 与基线 {path}（run-id={baseline.get('run_id') or '无'}）")
    for name, item in diff.items():
        note = ("；基线里没有这一套，全部按新增算" if item["missing_in_baseline"]
                else "；失败名单被截断，对照可能不完整" if item["truncated"] else "")
        print(f"[对照] {name}：新增失败 {len(item['new'])} 条，与基线相同 {len(item['same'])} 条，"
              f"基线有而本次没有 {len(item['gone'])} 条{note}")
        for entry in item["new"][:MAX_FAILURE_NAMES]:
            print(f"    + {entry}")
    return diff


def _write_timings_table(timed, report):
    """--write-timings：完整跑完的全量（各片都执行、没有被看门狗终止、没有被作废）后，用本次各片计时
    （[用例 id, 毫秒]）按文件求和，重写 Python 耗时表。有失败但跑完的也写——用时是实测的，与红绿无关
    （仓库里既有的偶发用例不该让耗时表永远生成不了）；选测、被终止、作废的不写，免得把半份数据当基准。"""
    table = {}
    for test_id, ms in timed:
        module = test_id.split(".")[0]
        if module.startswith("test_"):
            table[module + ".py"] = round(table.get(module + ".py", 0.0) + float(ms), 1)
    finished = (report.get("effective_mode") == "full" and report.get("complete") is True
                and all(not suite.get("terminated") for suite in report.get("suites", ())))
    if not finished or not table:
        print(f"[耗时表] 本次{'不是完整跑完的全量' if not finished else '没有计时数据'}（{report.get('verdict')}），"
              f"未写 {TIMINGS_RELPATH}")
        return
    _write_json_atomic(TIMINGS_PATH, {
        "schema_version": 1,
        "note": "每个 Python 测试文件的实测毫秒数（python3 -B scripts/check_all.py --write-timings 生成），"
                "只用来给分片分配堆，是某台机器上的相对值，不当性能结论",
        "python": {name: table[name] for name in sorted(table)},
    })
    print(f"[耗时表] 已用本次实测重写 {TIMINGS_RELPATH}（{len(table)} 个文件）")


def _docs_only_predicate():
    """纯文档路径的判定函数（规则文件的 docs_only_allowlist 减去 docs_only_denylist）。
    规则文件读不了时返回 None：此时没有任何路径被剔除，最保守。"""
    try:
        rules_cfg = _impact.load_rules()
    except (OSError, ValueError):
        return None
    return lambda path_str: _impact._is_docs_only_path(path_str, rules_cfg)


def _content_fingerprint(ignore=None):
    """测试相关内容的指纹（specs/dev-loop-speed.md「结果作废」）：全部跟踪文件与未跟踪文件逐个取内容
    SHA-256，符号链接取目标，被删的跟踪文件记 MISSING；ignore 判定为真的路径不参与。
    不含 HEAD 与暂存区状态——提交本身不改变它，同一棵树在工作树、提交检出与克隆里得到同一个值。
    返回 {ok, digest, files, ignored, error}；git 拿不到文件清单或有文件读不了时 ok=False（fail-closed）。"""
    code, tracked, _ = _impact._git_run(ROOT, ["ls-files", "-z"])
    code_un, untracked, _ = _impact._git_run(ROOT, ["ls-files", "--others", "--exclude-standard", "-z"])
    if code != 0 or code_un != 0:
        return {"ok": False, "digest": None, "files": 0, "ignored": 0, "error": "git_file_list_failed"}
    names = set()
    for blob in (tracked, untracked):
        for token in blob.split(b"\x00"):
            if not token:
                continue
            try:
                names.add(_impact._normalize_rel(token.decode("utf-8")))
            except UnicodeDecodeError:
                return {"ok": False, "digest": None, "files": 0, "ignored": 0, "error": "git_path_decode_error"}
    digest = hashlib.sha256()
    counted = ignored = 0
    code_head, head_out, _ = _impact._git_run(ROOT, ["rev-parse", "--verify", "HEAD"])
    head_sha = decode_output(head_out).strip() if code_head == 0 else None   # 只供报告标注，不参与指纹
    for rel in sorted(names):
        if ignore is not None and ignore(rel):
            ignored += 1
            continue
        digest.update(b"F:" + rel.encode("utf-8", errors="replace") + b":")
        target = ROOT / rel
        try:
            if target.is_symlink():
                digest.update(b"SYM:" + os.readlink(str(target)).encode("utf-8", errors="replace"))
            elif target.is_file():
                digest.update(hashlib.sha256(target.read_bytes()).digest())
            else:
                digest.update(b"MISSING")
        except OSError:
            return {"ok": False, "digest": None, "files": counted, "ignored": ignored, "head_sha": head_sha,
                    "error": "git_content_unreadable"}
        digest.update(b"\n")
        counted += 1
    return {"ok": True, "digest": digest.hexdigest(), "files": counted, "ignored": ignored, "head_sha": head_sha,
            "error": None}


def _reuse_key(fingerprint, node_version):
    # PYTHONUTF8 与本地时区进键：同一棵树在这两样不同的环境里，子进程的解码与「今天」的口径都不同，
    # 一边的通过结果不能顶替另一边（其余环境变化仍靠 REUSE_TTL_S 兜底）
    tag = "|".join((REUSE_SCHEMA, fingerprint, sys.platform, platform.machine(), node_version or "",
                    platform.python_version(), os.environ.get("PYTHONUTF8", ""), "|".join(time.tzname)))
    return hashlib.sha256(tag.encode("utf-8")).hexdigest()


def _load_reusable(key, now=None):
    """命中且未过时限返回记录，否则 None。读不到、解不开、不是 FULL_PASS 一律当作没有。"""
    try:
        record = json.loads((_runtime.results_dir_path(ROOT) / (key + ".json")).read_text(encoding="utf-8"))
        stored_at = float(record["stored_at"])
        report = record["report"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    age = (time.time() if now is None else now) - stored_at
    if (age < 0 or age > REUSE_TTL_S or not isinstance(report, dict)
            or report.get("verdict") != "FULL_PASS" or report.get("complete") is not True):
        return None
    return record


def _store_reusable(key, report, now=None):
    """把一份 FULL_PASS 报告入库，并淘汰到只剩最新 REUSE_KEEP 条。
    目录不可写等任何失败都静默：入库只是加速，不能影响检查结论。"""
    try:
        directory = _runtime.results_dir_path(ROOT)
        directory.mkdir(parents=True, exist_ok=True)
        stored_at = time.time() if now is None else now
        _write_json_atomic(directory / (key + ".json"),
                           {"schema": REUSE_SCHEMA, "key": key, "stored_at": stored_at, "report": report})
        entries = []
        for item in directory.glob("*.json"):
            try:
                entries.append((float(json.loads(item.read_text(encoding="utf-8"))["stored_at"]), item.name))
            except (OSError, ValueError, KeyError, TypeError):
                continue
    except (OSError, TypeError, ValueError):
        return
    for _, name in sorted(entries)[:max(0, len(entries) - REUSE_KEEP)]:
        try:
            (directory / name).unlink()
        except OSError:
            pass


def _load_baseline(path):
    """读 --baseline 的报告：{run_id, suites: {套件名: 失败名集合}, truncated: {套件名: 是否截断}}。
    文件读不了或不是本脚本写出的报告返回 None。"""
    try:
        data = json.loads(Path(path).expanduser().read_text(encoding="utf-8"))
        suites = data["suites"]
        run_id = data.get("run_id")
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if not isinstance(suites, list) or not isinstance(data, dict):
        return None
    loaded = {"run_id": run_id, "suites": {}, "truncated": {}}
    for item in suites:
        if not isinstance(item, dict) or not isinstance(item.get("name"), str) or not isinstance(item.get("failed_names"), list):
            return None
        loaded["suites"][item["name"]] = {str(name) for name in item["failed_names"]}
        loaded["truncated"][item["name"]] = len(item["failed_names"]) >= MAX_FAILURE_NAMES
    return loaded


def baseline_diff(baseline, suites):
    """按套件比较失败用例名：{套件名: {new, same, gone, truncated, missing_in_baseline}}（各自排序）。"""
    out = {}
    for suite in suites:
        current = set(suite.get("failed_names", ()))
        truncated = len(suite.get("failed_names", ())) >= MAX_FAILURE_NAMES
        known = baseline["suites"].get(suite["name"])
        if known is None:
            out[suite["name"]] = {"new": sorted(current), "same": [], "gone": [], "truncated": True,
                                  "missing_in_baseline": True}
            continue
        out[suite["name"]] = {
            "new": sorted(current - known), "same": sorted(current & known), "gone": sorted(known - current),
            "truncated": bool(truncated or baseline["truncated"].get(suite["name"])),
            "missing_in_baseline": False,
        }
    return out


def _spawn_hint(exc):
    return (f"子进程没能启动：{exc}\n"
            "找不到 node 时用 --node 指定可执行文件（Windows 开发机指向宿主自带的 ZCode.exe）")


def ps_table():
    """进程表快照 [(pid, ppid, rss_kb, 命令)]，POSIX 专用；Windows 或 ps 起不来返回 None，看门狗随之不生效。"""
    if os.name == "nt":
        return None
    try:
        proc = subprocess.run(["ps", "-ww", "-axo", "pid=,ppid=,rss=,command="], stdin=subprocess.DEVNULL,
                              capture_output=True, timeout=10, creationflags=_NO_WINDOW)
    except (OSError, subprocess.TimeoutExpired):
        return None
    rows, seen = [], set()
    for line in decode_output(proc.stdout or b"").splitlines():
        match = _PS_ROW.match(line)
        if not match:
            continue
        pid = int(match.group(1))
        if pid in seen:   # 命令文本里带换行时这一行是它的续行，凑巧长得像进程行：同一 pid 只认第一次出现的
            continue
        seen.add(pid)
        rows.append((pid, int(match.group(2)), int(match.group(3)), match.group(4)))
    return rows


def ps_family(table, root_pid):
    """root_pid 及其全部后代 [(pid, rss_kb, 命令)]：node --test 为每个测试文件另起一个子进程，失控的往往是它们。
    见过的 pid 不再入栈：pid 复用可能让一张快照里出现环（A 的父是 B、B 的父是 A），不设防就会死循环。"""
    children = {}
    for pid, ppid, rss, command in table:
        children.setdefault(ppid, []).append((pid, rss, command))
    family = [(pid, rss, command) for pid, ppid, rss, command in table if pid == root_pid]
    stack = [root_pid]
    seen = {root_pid}
    while stack:
        for member in children.get(stack.pop(), ()):
            if member[0] in seen:
                continue
            seen.add(member[0])
            family.append(member)
            stack.append(member[0])
    return family


def ps_descendants(table, root_pid):
    """只取后代。按 pid 排除根而不是切掉第一项：根在采样之后自己退了的话，表里没有它、第一项就是真后代。"""
    return [member for member in ps_family(table, root_pid) if member[0] != root_pid]


def _fattest(table, root_pid):
    """进程树里常驻内存最大的那个进程；树里一个进程都没有返回 None。"""
    return max(ps_family(table, root_pid), key=lambda member: member[1], default=None)


_KILL_SIGNAL = getattr(signal, "SIGKILL", signal.SIGTERM)   # Windows 无 SIGKILL：os.kill 其它信号值一律 TerminateProcess 硬终止，语义等同


def _kill(pid):
    try:
        os.kill(pid, _KILL_SIGNAL)
    except OSError:
        pass   # 已经退出，或者不是当前用户的进程


def _abort_suspended(proc, job):
    """Windows 受控启动中途被打断时的就地收拾：终止一行代码都没跑过的挂起进程并关掉 Job。
    收拾本身再出错也不能掩盖原始异常，吞掉即可。"""
    try:
        if proc.poll() is None:
            proc.kill()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
    except BaseException:
        pass
    try:
        if job is not None:
            job.terminate_and_close()
    except BaseException:
        pass


def _spawn(cmd, handle, popen=subprocess.Popen):
    """受控启动一个子进程，返回 (proc, Windows Job 或 None, 能力降级说明或 None)。

    真实进程才走受控通道（注入的替身保持原样调用，便于单测）：
    - POSIX：start_new_session，每棵树独占一个进程组——根先退出后后代仍留在组里，可以整组清理；
    - Windows：先建 Job（KILL_ON_JOB_CLOSE），CREATE_SUSPENDED 启动 → 挂入 Job → 恢复，子进程一行代码都没跑
      就已在 Job 里，没有「先启动后挂入」的逃逸窗口；挂不进去就终止这个还没跑的进程、按普通方式重启并如实降级。
    """
    real = popen is subprocess.Popen
    kwargs = {}
    job = None
    note = None
    flags = _NO_WINDOW
    if real:
        if os.name == "nt":
            job = _runtime.WinJobObject()
            if job.available:
                flags |= _runtime.CREATE_SUSPENDED
        else:
            kwargs["start_new_session"] = True
    pipes = {"stdout": handle, "stderr": subprocess.STDOUT} if handle is not None else {}
    suspend_path = real and os.name == "nt" and job is not None and job.available
    try:
        proc = popen(cmd, cwd=str(ROOT), env=child_env(), creationflags=flags, **pipes, **kwargs)
    except BaseException:
        if suspend_path:
            try:
                job.terminate_and_close()   # 挂起态启动还没发生：没有子进程可杀，把 Job 句柄当场关掉
            except BaseException:
                pass
        raise
    if real:
        if os.name == "nt":
            if suspend_path:
                try:
                    handle = getattr(proc, "_handle", None)
                    if handle is None:
                        # 非 CPython 解释器拿不到这个私有句柄：恢复不了挂起进程，按降级重启处理
                        attached, resumed, why = False, False, "拿不到进程句柄（非 CPython？）"
                    else:
                        attached = job.assign_pid(proc.pid)
                        if attached:
                            resumed, resume_how = _runtime.resume_suspended_process(int(handle), proc.pid)
                            why = "恢复失败：" + resume_how
                        else:
                            resumed, why = False, "挂入被拒"
                    if not attached or not resumed:
                        # 还停在暂停态：它一行代码都没跑，终止它不存在逃逸；然后按普通方式重启并如实报告降级
                        proc.kill()
                        proc.wait(timeout=5)
                        job.terminate_and_close()
                        job = None
                        note = f"Windows Job Object 不可用（{why}），本进程树不受 Job 监控"
                        proc = popen(cmd, cwd=str(ROOT), env=child_env(), creationflags=_NO_WINDOW, **pipes)
                except BaseException:
                    _abort_suspended(proc, job)   # 别把永远挂起的进程和 Job 句柄漏成孤儿
                    raise
            else:
                note = "Windows Job Object 不可用（CreateJobObject 失败），本进程树不受 Job 监控"
        else:
            proc._zu_own_group = True
    return proc, job, note


def kill_tree(proc, table):
    """整树终止。先清后代再杀根：根还在，两次采样之间新起的子进程仍是它的后代，下一轮复核抓得到；
    根先死它们就被过继给 launchd、再也认不出来。取不到进程表时至少杀掉根。
    受控启动的 POSIX 子进程独占进程组：先整组 SIGKILL 一次（根已先退出、后代被过继时也清得掉），
    再按进程表复核。"""
    if getattr(proc, "_zu_own_group", False) and os.name != "nt":
        try:
            _runtime.kill_process_group_safe(proc.pid)
        except ValueError:
            pass   # 组号与本进程组撞上（理论上不可能）：不走组杀，下面的逐个清理照做
    for _ in range(5):
        if table is not None:
            for pid, _, _ in ps_descendants(table, proc.pid):
                _kill(pid)
            _sleep(0.05)
            table = ps_table()
            if table is not None and ps_descendants(table, proc.pid):
                continue
        break
    if proc.poll() is None:
        proc.kill()


def _sweep(entries, jobs=None):
    """异常路径上的统一收拾：整树终止并关掉日志句柄。收拾途中再吃到一次中断（双击 Ctrl-C）不能半途而废——
    每一棵单独兜底，最初的异常由调用方抛出去。entries：[(序号, 名字, 步骤 id, proc, 句柄, 日志, 降级说明, 启动时刻)]；
    jobs：{proc: Windows Job}。"""
    for _, _, _, proc, handle, _, _, _ in entries:
        try:
            job = (jobs or {}).get(proc)
            if job is not None:
                job.terminate_and_close()
            kill_tree(proc, ps_table())
        except BaseException:
            pass
        finally:
            handle.close()


def _install_terminate_handlers():
    """SIGTERM / SIGHUP 也按中断处理：只送到本进程的终止信号（CI 取消、kill、超时包装）不会进 Python 的异常机制，
    等不到 KeyboardInterrupt，已启动的进程树就成了没人看的孤儿。处理器里抛 KeyboardInterrupt，复用等待循环里的
    整树收拾；装不上（非主线程等）就维持默认行为。"""
    def raise_interrupt(signum, _frame):
        raise KeyboardInterrupt(f"收到信号 {signum}")

    for name in ("SIGTERM", "SIGHUP"):
        signum = getattr(signal, name, None)
        if signum is None:
            continue
        try:
            signal.signal(signum, raise_interrupt)
        except (OSError, ValueError):
            pass


def watch_once(procs, mem_mb, deadline=0, jobs=None, agg_out=None, sleep=True):
    """看一次门：返回 ({proc: 终止原因}, {proc: 树内最大常驻内存 MB})，没出事的进程不在键里。
    sleep=True 先睡一个采样间隔（--guard 与测试阶段的节奏）；调用方自己做了更密的完成轮询时传 False。
    deadline 用 monotonic 秒；jobs 是 {proc: Windows Job}（没有进程表的平台上靠它取受管成员的工作集）。"""
    fattest = {}
    if not procs:
        return {}, fattest
    if sleep:
        _sleep(WATCH_INTERVAL)
    table = ps_table()
    stopped = {}
    for proc in procs:
        if proc.poll() is not None:
            continue
        job = (jobs or {}).get(proc)
        if deadline and _monotonic() > deadline:
            if job is not None:
                job.terminate_and_close()
            kill_tree(proc, table)
            stopped[proc] = "超过时限"
            continue
        if table is not None:
            family = ps_family(table, proc.pid)
            if not family:
                continue   # 树里一个进程都采不到：取不到内存读数，这次不判
            top = max(family, key=lambda member: member[1])
            fattest[proc] = top[1] // 1024
            if agg_out is not None:
                agg_out[proc] = _runtime.compute_tree_rss_mb(family)[1]
            if top[1] > mem_mb * 1024:
                kill_tree(proc, table)
                stopped[proc] = f"pid {top[0]} 常驻内存 {top[1] // 1024} MB 超过上限 {mem_mb} MB（…{top[2][-120:]}）"
        elif job is not None:
            # Windows：受管成员的单进程工作集（K32GetProcessMemoryInfo 的 WorkingSetSize），不拿 Job 的 commit 账冒充 RSS
            members = job.query_member_rss_kb()
            if not members:
                continue
            top = max(members, key=lambda member: member[1])
            fattest[proc] = top[1] // 1024
            if agg_out is not None:
                agg_out[proc] = sum(member[1] for member in members) // 1024
            if top[1] > mem_mb * 1024:
                job.terminate_and_close()
                kill_tree(proc, None)
                stopped[proc] = f"pid {top[0]} 常驻内存 {top[1] // 1024} MB 超过上限 {mem_mb} MB（Windows 工作集）"
    return stopped, fattest


def run_guarded(cmd, mem_mb, timeout, popen=subprocess.Popen):
    """--guard：一条命令放进看门狗里跑，输出透传。返回退出码；被看门狗终止时先在 stderr 点名原因。"""
    if os.name != "nt" and ps_table() is None:
        print("[注意] 取不到进程表（ps 不可用），内存看门狗已按降级运行", file=sys.stderr)
    jobs = {}
    try:
        proc, job, note = _spawn(cmd, None, popen)
        if note:
            print(f"[注意] {note}", file=sys.stderr)
        if job is not None:
            jobs[proc] = job
    except OSError as exc:
        print(f"命令没能启动：{exc}", file=sys.stderr)
        return 1
    deadline = _monotonic() + timeout if timeout else 0
    try:
        while proc.poll() is None:
            stopped, _ = watch_once([proc], mem_mb, deadline, jobs=jobs)
            if stopped:   # 已终止：立即返回，不再绕回循环（刚被杀的进程要几毫秒才从 poll 里消失）
                for reason in stopped.values():
                    print(f"[看门狗] {reason}，已整树终止", file=sys.stderr)
                try:
                    proc.wait(timeout=5)   # 收尸：不然退出前它是个僵尸，调用方按 pid 探测会误以为还活着
                except subprocess.TimeoutExpired:
                    pass
                return GUARD_EXIT
    except BaseException:
        # 只送到本进程的中断到不了被守护的命令（与 _run_stage 同款）：先把它的整棵进程树收干净再把异常抛出去。
        # --guard 排查的本来就是疑似失控的测试，留下它就成了没人看的孤儿。
        try:
            if job is not None:
                job.terminate_and_close()
            kill_tree(proc, ps_table())
        except BaseException:
            pass   # 收拾途中又吃了一次中断：能杀多少杀多少，原始异常照抛
        raise
    finally:
        if job is not None:
            job.terminate_and_close()
    return proc.returncode


def _run_stage(steps, limit, popen, log_dir, mem_mb=WATCH_DEFAULT_MB, deadline=0, stop_on_fail=True,
               step_timeouts=None, halt_on_step_timeout=True):
    """按 steps 顺序启动子进程，最多同时 limit 个，其余排队；输出落日志文件，看门狗盯着每棵进程树。
    返回与 steps 等长的列表，每项是一条记录或 None（没轮到启动）。记录字段：
    name / stem / code / log / seconds / began（相对阶段开始的启动偏移）/ reason / peak / agg / note / output。
    stop_on_fail：任一步失败（非零退出、被终止、起不来）后不再启动新步骤；超时后一律不再启动新步骤。
    测试阶段不设 stop_on_fail：一批失败不影响其余批次照常跑完，失败才报得全。
    完成轮询与看门狗采样解耦：预检步骤几十毫秒就跑完，按 WATCH_INTERVAL 轮询会把时间全花在等待上；
    这里按 poll 轮询完成，内存与超时仍按 WATCH_INTERVAL 采样（单进程 2 GiB 防护的检测延迟不变）。"""
    began = _monotonic()
    poll = POLL_INTERVAL if stop_on_fail else WATCH_INTERVAL
    pending = deque(enumerate(steps))
    running = []
    records = [None] * len(steps)
    jobs, stopped_all, peak, agg_peak = {}, {}, {}, {}
    step_deadlines = {}
    next_sample = 0.0
    halt = False
    try:
        while pending or running:
            while pending and not halt and len(running) < limit:
                index, step = pending.popleft()
                _, name, cmd, stem = step
                log = Path(log_dir) / (stem + ".log")
                handle = open(log, "w", encoding="utf-8", errors="replace")
                try:
                    proc, job, note = _spawn(cmd, handle, popen)
                except OSError as exc:
                    handle.close()   # 这一个没起来；已经起来的由外层统一收拾
                    if not stop_on_fail:
                        raise
                    records[index] = {"name": name, "stem": stem, "code": None, "log": log, "seconds": 0.0,
                                      "reason": "spawn-error", "peak": None, "agg": None, "note": None,
                                      "output": _spawn_hint(exc)}
                    halt = True
                    continue
                except BaseException:
                    handle.close()
                    raise
                if job is not None:
                    jobs[proc] = job
                started = _monotonic()
                running.append((index, name, stem, proc, handle, log, note, started))
                timeout = (step_timeouts or {}).get(index)
                if timeout:
                    step_deadlines[proc] = (started + timeout, timeout)
            if not running:
                break
            _sleep(poll)
            stopped = {}   # 只归本轮：上一轮判停的进程已经收过尸；预检的 poll 比采样密，不重置就会对杀不动的进程每拍重复等 5 秒
            now = _monotonic()
            if now >= next_sample:
                agg_now = {}
                stopped, fattest = watch_once([entry[3] for entry in running], mem_mb, deadline, jobs=jobs,
                                              agg_out=agg_now, sleep=False)
                next_sample = now + WATCH_INTERVAL
                for proc, mega in fattest.items():
                    peak[proc] = max(peak.get(proc, 0), mega)
                for proc, agg in agg_now.items():
                    agg_peak[proc] = max(agg_peak.get(proc, 0), agg)
            for entry in running:
                proc = entry[3]
                limit_info = step_deadlines.get(proc)
                if proc not in stopped and limit_info and now > limit_info[0]:
                    job = jobs.get(proc)
                    if job is not None:
                        job.terminate_and_close()
                    kill_tree(proc, ps_table())
                    stopped[proc] = f"超过单步时限 {limit_info[1]:g} 秒"
            stopped_all.update(stopped)
            # 先收尸再读退出码：真实进程被整树终止后，要 wait() 一下 returncode 才不是 None
            for proc in stopped:
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    pass
            alive = []
            for index, name, item_stem, proc, handle, log, note, started in running:
                if proc not in stopped_all and proc.poll() is None:
                    alive.append((index, name, item_stem, proc, handle, log, note, started))
                    continue
                handle.close()
                job = jobs.pop(proc, None)
                if job is not None:
                    job.terminate_and_close()
                reason = stopped_all.get(proc)
                records[index] = {"name": name, "stem": item_stem, "code": proc.returncode, "log": log,
                                  "seconds": _monotonic() - started, "began": started - began, "reason": reason,
                                  "peak": peak.get(proc), "agg": agg_peak.get(proc), "note": note, "output": None}
                if reason == "超过时限" or (halt_on_step_timeout and reason and reason.startswith("超过单步时限 ")) or (stop_on_fail and proc.returncode != 0):
                    halt = True
            running = alive
    except BaseException:
        _sweep(running, jobs)   # Ctrl-C 之外的中断到不了子进程：整树收干净再把异常抛出去
        raise
    finally:
        for job in jobs.values():
            job.terminate_and_close()
    return records


def _coverage(tests, report):
    """报告的 coverage：这次到底验证了多大范围。preflight：full / scoped / none（没跑到预检，或一步没跑）；
    tests：full / subset / none；unverified 是没验证的部分——跳过了哪些预检步骤、发现集比选中的多多少个测试文件。"""
    selected, discovered = report.get("selected") or {}, report.get("discovered") or {}
    pre = report.get("preflight") or {}
    return {
        "preflight": pre.get("scope", "none") if pre.get("ran") else "none",
        "tests": tests,
        "unverified": {"preflight_steps": list(pre.get("skipped") or []),
                       "node_files": max(0, (discovered.get("node") or 0) - (selected.get("node") or 0)),
                       "python_files": max(0, (discovered.get("python") or 0) - (selected.get("python") or 0))},
    }


def _minutes(seconds):
    whole = int(seconds)
    return f"{whole // 60} 分 {whole % 60} 秒" if whole >= 60 else f"{whole} 秒"


def _positive_int(text):
    try:
        value = int(text)
    except ValueError:
        raise argparse.ArgumentTypeError("必须是正整数") from None
    if value < 1:
        raise argparse.ArgumentTypeError("必须是正整数")
    return value


def _non_negative_float(text):
    try:
        value = float(text)
    except ValueError:
        raise argparse.ArgumentTypeError("必须是非负的有限秒数（0 表示不限）") from None
    if not math.isfinite(value) or value < 0:   # nan 会让「超过时限」恒为假，等于静默不限
        raise argparse.ArgumentTypeError("必须是非负的有限秒数（0 表示不限）")
    return value


def _parse(argv):
    parser = argparse.ArgumentParser(description="一键跑完 AGENTS.md §6 的基础检查")
    parser.add_argument("--full", action="store_true", help="显式跑完整检查（与缺省等价；同树 30 分钟内的全量通过结果可复用）")
    parser.add_argument("--fresh", action="store_true", help="不复用同一棵树此前的全量通过结果，强制真实执行")
    parser.add_argument("--baseline", default=None,
                        help="给一份此前 --report-json 写出的报告：测试后比较失败用例名（新增/相同/消失），不改结论")
    parser.add_argument("--rerun-failed", action="store_true",
                        help="测试后对定位到的失败文件各原样再跑一次，分清偶发与稳定；结论不变")
    parser.add_argument("--write-timings", action="store_true",
                        help="全量通过后用本次实测重写 scripts/check_timings.json（Python 分片用的耗时表）")
    parser.add_argument("--quick", action="store_true", help="只跑语法检查与一致性检查（不是行为回归）")
    parser.add_argument("--changed", action="store_true", help="按变更自动保守选测；不确定就回退全量并打印原因")
    parser.add_argument("--plan", action="store_true", help="只读输出选测计划与理由：不跑测试、不写仓库、不加锁")
    parser.add_argument("--dev", action="store_true",
                        help="日常迭代：只跑按风险选出的必要范围，绝不自动起全量；证明不了覆盖就 FULL_REQUIRED（退出码 5）")
    parser.add_argument("--gate", action="store_true",
                        help="发版与排障用的全量门禁（提交/合并前不跑）：快车道启用之前保守跑完整检查，通过为 GATE_PASS（不是 FULL_PASS）")
    parser.add_argument("--phase", choices=("dev", "gate"), default=None,
                        help="只配合 --plan：按 dev 或 gate 的口径只读解释这次会跑什么、会得到什么结论")
    parser.add_argument("--base", default=None,
                        help="配合 --changed/--plan/--dev/--gate：基线 ref（缺省 refs/remotes/fork/main，不自动 fetch）")
    parser.add_argument("--target-ref", default=None,
                        help="配合 --plan/--dev/--gate：显式目标分支 ref。anchor 基线要额外过「目标分支没跑在 "
                             "HEAD 前面」的并行落库校验（ANCHOR-02），过不了就退回该 ref 本身走完整检查")
    parser.add_argument("--list", action="store_true", help="只列出要跑的命令（不起子进程、不建目录）")
    parser.add_argument("--profile", action="store_true", help="输出预检逐步耗时与最慢测试排行（不改变执行范围与判定）")
    parser.add_argument("--allow-live", action="store_true",
                        help="调试口 9229 在听时也跑真机几何套件（缺省摘掉：它们会连上正在运行的 ZCode 并改它的视口）")
    parser.add_argument("--jobs", type=_positive_int, default=None, help="Node 测试文件并发数（正整数，仍受机器安全上限约束）")
    parser.add_argument("--python-jobs", type=_positive_int, default=None,
                        help="Python 测试分片数（1~6 的正整数；缺省按可用 CPU 推导）")
    parser.add_argument("--report-json", default=None, help="原子写出结构化 JSON 报告到该路径（拒绝覆盖仓库已跟踪文件）")
    parser.add_argument("--node", default="node", help="Node 可执行文件，默认 node")
    parser.add_argument("--mem-mb", type=_positive_int, default=WATCH_DEFAULT_MB,
                        help="看门狗：单个进程常驻内存上限（MB，正整数），默认 2048；超过即整树终止")
    parser.add_argument("--timeout", type=_non_negative_float, default=0,
                        help="只配合 --guard：命令超过这么多秒即整树终止（0 表示不限），默认不限")
    parser.add_argument("--run-timeout", type=_non_negative_float, default=DEFAULT_RUN_TIMEOUT_S,
                        help="普通检查的整体超时秒数，monotonic 计时，不含等锁（默认 1200；0 表示不限）")
    parser.add_argument("--test-file-timeout", type=_non_negative_float, default=DEFAULT_NODE_STEP_TIMEOUT_S,
                        help="单个 Node 测试步骤的超时秒数（默认 300；0 表示不限）")
    parser.add_argument("--node-batch-timeout", type=_non_negative_float, default=DEFAULT_NODE_BATCH_TIMEOUT_S,
                        help="单个 Node 运行器整批的超时秒数（默认 900；0 表示不限）")
    parser.add_argument("--lock-timeout", type=_non_negative_float, default=DEFAULT_LOCK_TIMEOUT_S,
                        help="完整/选测检查等待跨 worktree 互斥锁的上限秒数（默认 600；0 表示占用即阻塞）")
    parser.add_argument("--clear-fast-gate-breaker", action="store_true",
                        help="显式再认证：删快车道熔断状态文件，恢复 scoped 签发资格（FAST-05；只能单独使用）")
    return parser.parse_args(argv)


def _validate_args(args):
    modes = [name for name, on in (("--full", args.full), ("--quick", args.quick),
                                   ("--changed", args.changed), ("--plan", args.plan),
                                   ("--dev", args.dev), ("--gate", args.gate)) if on]
    if len(modes) > 1:
        return f"{' 与 '.join(modes)} 不能同时使用"
    if args.list and (args.changed or args.plan or args.dev or args.gate):
        return "--changed / --plan / --dev / --gate 不能与 --list 同用：预览变更计划请直接用 --plan"
    if args.phase is not None and not args.plan:
        return "--phase 只配合 --plan 使用（--plan --phase dev|gate）"
    if args.base is not None and not (args.changed or args.plan or args.dev or args.gate):
        return "--base 只配合 --changed / --plan / --dev / --gate 使用"
    # --gate 固定的是目标基线：拿 HEAD 当基线会得到「零改动」的假象
    if args.gate and args.base is not None and args.base.strip().upper() == "HEAD":
        return "--gate 的 --base 必须是目标基线（fork/main 或提交 SHA），不能用 HEAD"
    if args.clear_fast_gate_breaker:
        # 独立的维护动作：与任何检查模式互斥，避免「清熔断」和「跑检查」在一次调用里语义打架
        others = [name for name, on in (("--full", args.full), ("--quick", args.quick), ("--changed", args.changed),
                                        ("--plan", args.plan), ("--dev", args.dev), ("--gate", args.gate),
                                        ("--list", args.list)) if on]
        if others:
            return f"--clear-fast-gate-breaker 只能单独使用（不能与 {' 与 '.join(others)} 同用）"
        if args.target_ref is not None:
            return "--clear-fast-gate-breaker 只能单独使用（不能与 --target-ref 同用）"
    if args.target_ref is not None:
        if not args.target_ref or args.target_ref.startswith("-") or args.target_ref.strip().upper() == "HEAD":
            return "--target-ref 必须是目标分支 ref 或提交 SHA，不能用 HEAD 或选项样式的值"
        if not (args.plan or args.dev or args.gate):
            return "--target-ref 只配合 --plan / --dev / --gate 使用"
        if args.base is not None:
            return "--target-ref 与 --base 不能同用：候选基线来源只能有一个"
    helpers = [name for name, on in (("--baseline", args.baseline), ("--rerun-failed", args.rerun_failed),
                                      ("--write-timings", args.write_timings)) if on]
    if helpers and (args.quick or args.plan or args.list):
        return f"{' 与 '.join(helpers)} 只配合完整检查或 --changed 使用"
    if args.write_timings and args.dev:
        return "--write-timings 只配合完整检查使用（耗时表要的是一次真实全量的实测）"
    if args.fresh and (args.quick or args.plan or args.list or args.dev):
        return "--fresh 只对完整检查或 --gate 有意义（其余模式本来就不复用结果）"
    return None


def _tracked_repo_files():
    """git ls-files 的全部跟踪文件（NUL 分隔）；git 异常时返回 None，调用方 fail-closed。"""
    code, out, _ = _impact._git_run(ROOT, ["ls-files", "-z"])
    if code != 0:
        return None
    return [name for name in decode_output(out).split("\0") if name]


def _git_internal_dirs():
    """本仓库的 Git 内部目录（绝对路径）：git-dir（工作树里是 .git 这个文件指向的那一份）与 common-dir（各个工作树
    共用的对象库、配置与钩子）。老版本 git 不认 --absolute-git-common-dir 时改拿相对路径、按仓库根解析；
    git 什么都说不出来时至少钉住 <仓库>/.git。"""
    dirs = []
    code, out, _ = _impact._git_run(ROOT, ["rev-parse", "--absolute-git-dir"])
    if code == 0 and decode_output(out).strip():
        dirs.append(Path(decode_output(out).strip()).resolve())
    code, out, _ = _impact._git_run(ROOT, ["rev-parse", "--absolute-git-common-dir"])
    if code != 0:
        code, out, _ = _impact._git_run(ROOT, ["rev-parse", "--git-common-dir"])
    if code == 0 and decode_output(out).strip():
        dirs.append((ROOT / decode_output(out).strip()).resolve())
    return dirs or [(ROOT / ".git").resolve()]


def _validate_report_path(report_path):
    """报告可以写到任何位置，唯独不能覆盖仓库里已跟踪的文件、不能落进 Git 内部目录。返回 (绝对路径, 错误或 None)。
    macOS 默认 APFS 与 Windows NTFS 的文件名比较不区分大小写：`--report-json readme.md` 会真的
    盖掉 `README.md`，所以比较一律按 casefold 做（大小写敏感文件系统上误拒一次是可接受的代价）；
    git 拿不到跟踪集时宁可拒写，也不给覆写开口子。"""
    target = Path(report_path).expanduser().resolve()
    for git_dir in _git_internal_dirs():
        # .git/HEAD、config、hooks/… 都不是跟踪文件，却一写就坏仓库（钩子还会在之后的 git 操作里被执行）
        if target == git_dir or git_dir in target.parents:
            return target, f"拒绝写进 Git 内部目录（会损坏仓库）：{target}"
    if target.is_dir():
        return target, f"它是目录，不是文件：{target}"
    try:
        rel = target.relative_to(ROOT.resolve()).as_posix()
    except ValueError:
        return target, None
    tracked = _tracked_repo_files()
    if tracked is None:
        return target, "拿不到仓库跟踪文件清单（git ls-files 失败），拒绝把报告写进仓库"
    folded = rel.casefold()
    hit = next((name for name in tracked if name.casefold() == folded), None)
    if hit is not None:
        return target, f"拒绝覆盖仓库已跟踪的文件：{hit}"
    return target, None


def _mkdtemp_bounded(prefix):
    """受限次数的临时目录创建。stdlib 的 mkdtemp 在 Windows 旧形态上会被 ACL 只读目录坑死：
    os.access 看不见 ACL 恒报可写，PermissionError 被吞掉换随机名重试 TMP_MAX（2^31-1）次，
    等于无限挂起（issue #360，与 runtime_lock.bounded_tempdir 同源）；这里 PermissionError
    单次即抛，仅重名换名重试至多 16 次。"""
    base = tempfile.gettempdir()
    for _ in range(16):
        candidate = os.path.join(base, prefix + os.urandom(8).hex())
        try:
            os.mkdir(candidate, 0o700)
            return candidate
        except FileExistsError:
            continue
    raise FileExistsError(errno.EEXIST, "No usable temporary directory name found")


def _mkstemp_bounded(prefix, directory, suffix=""):
    """_mkdtemp_bounded 的文件版（JSON 报告的同目录临时文件用）：PermissionError 单次即抛。"""
    for _ in range(16):
        candidate = os.path.join(directory, prefix + os.urandom(8).hex() + suffix)
        try:
            return os.open(candidate, os.O_CREAT | os.O_EXCL | os.O_RDWR, 0o600), candidate
        except FileExistsError:
            continue
    raise FileExistsError(errno.EEXIST, "No usable temporary file name found")


def _write_json_atomic(path, payload):
    """同目录临时文件 + os.replace：读报告的一方要么看到完整的旧文件，要么看到完整的新文件。"""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = _mkstemp_bounded(".check-report-", str(target.parent), ".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
        os.replace(tmp, str(target))
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _suite_seconds(parts):
    """一套测试的耗时：多批受控执行取首启到末终的墙钟跨度（不是最长一批的耗时）；单批就是它自己的耗时。"""
    if len(parts) > 1:
        return max(part["began"] + part["seconds"] for part in parts) - min(part["began"] for part in parts)
    return max((part["seconds"] for part in parts), default=0.0)


def suite_complete(stems, parts):
    """一套测试是否完整跑完：有批次没执行（计划了却没有记录）就不完整，不能拿已跑的批次充数。"""
    return bool(stems) and len(parts) == len(stems)


def _uncommitted_paths(head_sha):
    """工作树里相对 head_sha 的全部改动路径（已暂存、未暂存、未跟踪），全量通过入库时记下。
    Git 调用失败返回 None：不知道那次全量还覆盖了哪些未提交改动，这条记录就只用于复用、不作选测基线。"""
    if not head_sha:
        return None
    changes = _impact.collect_changes(ROOT, head_sha)
    if not changes["ok"]:
        return None
    return [item["path"] for item in changes["files"]]


_SHA_RE = re.compile(r"[0-9a-f]{40}")
# AQE 2.0 anchor v2：v1 只有分支/提交/未提交路径；v2 增加环境摘要、发现集规模与时刻绑定，
# 读取侧多五道校验（时限/时钟回退/环境一致/发现集非零/累计预算）——任一不过就退回 fork/main 兜底。
# 历史语义不弱化：anchor 读不出/不可信依旧只是「没有计划基线可用」，绝不是失败。
ANCHOR_SCHEMA = 2
ANCHOR_MAX_AGE_S = 24 * 3600.0   # anchor 有效期（提案值：影子实测校准前保持保守）
ANCHOR_CLOCK_SKEW_S = 60.0       # anchor 时刻落在「未来」超过这个值＝时钟回退过，时刻不可信
ANCHOR_MAX_CANDIDATES = 20       # 一个 anchor 至多作多少个不同候选的计划基线（累计预算，提案值）
LEDGER_ROW_VERSION = 2           # v2 行带候选身份绑定（base/anchor/环境摘要/序号）；v1 行只作统计


def _current_branch():
    """当前分支名；detached HEAD、git 异常时返回 None（anchor 分支对不上就不可信）。
    _git_run 返回原始字节流：这里必须解码成 str——anchor 记录要走 json.dumps，v1 曾因 bytes
    静默序列化失败从未真正落盘（2026-12-08 AQE P1 实测发现），mock 单测测不出这类接缝。"""
    code, out, _ = _impact._git_run(ROOT, ["rev-parse", "--abbrev-ref", "HEAD"])
    if code != 0:
        return None
    name = (out.decode("utf-8", "replace") if isinstance(out, (bytes, bytearray)) else str(out)).strip()
    return name if name and name != "HEAD" else None


_NODE_VERSION_CACHE = {}


def _probe_node_version_cached(node="node"):
    """进程内 memoize 的 Node 版本探测：anchor 环境校验在每次计划都会跑，不能每次都起子进程。"""
    key = str(node)
    if key not in _NODE_VERSION_CACHE:
        try:
            _NODE_VERSION_CACHE[key] = _probe_node(node)[1] or None
        except Exception:   # 探测自身的意外失败按「取不到」参与摘要，与复用键的语义一致
            _NODE_VERSION_CACHE[key] = None
    return _NODE_VERSION_CACHE[key]


def _environment_snapshot(node_version=None):
    """anchor 的环境快照（spec ANCHOR-03）：平台/架构/Python/SQLite/时区/UTF-8 模式/Node 版本，
    以及策略摘要（ANCHOR-01：选测规则/影响引擎/依赖归类器的 SHA-256——anchor 对着旧政策作出的
    全量，不能给新政策下的候选当基线）。node_version 传 None 时现场探测（memoize）。
    不写任何密钥与环境变量正文——只有版本与模式名。"""
    if node_version is None:
        node_version = _probe_node_version_cached()
    return {
        "platform": f"{sys.platform}/{platform.machine()}",
        "python": platform.python_version(),
        "sqlite": sqlite3.sqlite_version,
        "node": node_version or "",
        "tz": time.tzname,
        "utf8": os.environ.get("PYTHONUTF8", ""),
        "policy_digest": _policy_rules_digest(),
    }


# 进策略摘要的文件（spec ANCHOR-01）：改规则表、影响引擎或依赖归类器＝选测政策本身变了
_POLICY_FILES = ("scripts/check_impact.py", "scripts/check_impact_rules.json", "scripts/check_deps.py")


def _policy_rules_digest():
    """选测政策绑定摘要：SHA-256 覆盖影响引擎、规则表与依赖归类器（含文件名分隔，防拼接歧义）。
    任一读不了 fail-closed 返回空串——空摘要与任何已记录的摘要都不相等，anchor 校验必然失败。"""
    digest = hashlib.sha256()
    try:
        for rel in _POLICY_FILES:
            digest.update(rel.encode("utf-8"))
            digest.update(b"\x00")
            digest.update((ROOT / rel).read_bytes())
    except OSError:
        return ""
    return digest.hexdigest()


def _environment_digest(snapshot=None):
    """环境快照的 sha256。anchor 只对自己的环境有效：摘要不一致就失效，不跨环境冒充。
    snapshot 传 str（如 goal_gate 传 Node 版本号）时按该版本构建快照再哈希——与 anchor 落盘的
    环境摘要同一口径（v2 曾把裸字符串直接哈希，账本 env_hash 与 anchor 环境摘要在同一 Node 下
    对不上）；dict 原样哈希；None/其余类型现场构建快照。"""
    if isinstance(snapshot, str):
        snapshot = _environment_snapshot(snapshot)
    elif not isinstance(snapshot, dict):
        snapshot = _environment_snapshot()
    return hashlib.sha256(json.dumps(snapshot, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()


def _store_anchor(record):
    """可信 anchor：真实（非复用）全量/门禁通过时的工作树快照——分支、提交、当时覆盖的未提交路径。
    多 worktree 共享（common-dir 身份键），原子落盘（Q02b m3：防跨 worktree 并发半写）；
    任何写不进、读不出的问题都静默放过——anchor 缺席只是退回 fork/main 基线，不值得让检查失败。"""
    try:
        path = _runtime.anchor_path(ROOT)
        path.parent.mkdir(parents=True, exist_ok=True)
        _write_json_atomic(path, record)
    except (OSError, ValueError, TypeError):
        pass


def _anchor_record():
    try:
        record = json.loads(_runtime.anchor_path(ROOT).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(record, dict) or record.get("schema") != ANCHOR_SCHEMA:
        return None
    sha = record.get("head_sha")
    dirty = record.get("dirty_paths")
    env = record.get("environment")
    discovery = record.get("discovery")
    if not isinstance(sha, str) or not _SHA_RE.fullmatch(sha):
        return None
    if not isinstance(dirty, list) or not all(isinstance(path, str) for path in dirty):
        return None
    if not isinstance(env, dict) or not isinstance(env.get("digest"), str) or not env["digest"]:
        return None
    if not isinstance(discovery, dict):
        return None
    node_n, py_n = discovery.get("node"), discovery.get("python")
    if not isinstance(node_n, int) or isinstance(node_n, bool) or not isinstance(py_n, int) or isinstance(py_n, bool) \
            or node_n <= 0 or py_n <= 0:
        return None   # 零测试/缺分片的「全量」没有完整发现集，不能作 anchor（spec ANCHOR-01）
    at = record.get("at")
    # NaN 守卫（审查员 A 2026-12-08）：json 默认接受 NaN，age=NaN 时两个时限比较恒 False
    # → at:NaN 的 anchor 永不过期（_green_records 同类检查早挡了 NaN，这里补齐）
    if not isinstance(at, (int, float)) or isinstance(at, bool) or at <= 0 or at != at:
        return None
    run_id = record.get("run_id")
    if not isinstance(run_id, str) or not run_id:
        return None   # 累计预算按 run_id 绑定计数：形状不对的 run_id 不可作锚
    return record


def _anchor_budget_exhausted(record):
    """累计预算（spec ANCHOR-06）：账本里以这个 anchor 为计划基线的不同候选数是否超了上限。
    只数 v2 行（v1 行没有绑定字段数不了），按候选身份（head_sha+树指纹）去重；读全量账本
    不截尾（审查员 A 2026-12-08：只读尾 2000 行可被狂跑 --full 刷行挤出台账清零预算）。
    账本读不了/字段不全按「没超」处理：预算是收益护栏不是正确性护栏，正确性由分支/祖先/覆盖
    三验与累计闭包重算把守；超预算的后果只是退回 fork/main 基线走完整检查。"""
    try:
        lines = _runtime.ledger_path(ROOT).read_text(encoding="utf-8").splitlines()
    except OSError:
        return False
    seen = set()
    for line in lines:
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if not isinstance(row, dict) or row.get("v") != LEDGER_ROW_VERSION:
            continue
        if row.get("anchor_run_id") != record.get("run_id"):
            continue
        identity = (row.get("head_sha"), row.get("fingerprint"))
        if identity not in seen:
            seen.add(identity)
            if len(seen) >= ANCHOR_MAX_CANDIDATES:
                return True
    return False


def _ledger_integrity_ok():
    """累计账本完整性（spec ANCHOR-06）：文件缺席＝新机器，没有损坏可言；读不了、残行（JSON 解析
    失败的半行＝写入被截断或被篡改）、非 dict 行、v2 行 seq 缺失/非严格递增＝账本本身不可信。
    anchor 的累计预算与 scoped 的累计闭包全部建立在账本上，账本坏了就 fail-closed：anchor 不作
    基线、scoped 不签发，宁可退回完整检查。legacy v1 行没有 seq 字段：只计数不校验（历史合成行
    不是损坏，账本可整体丢弃重建）。"""
    path = _runtime.ledger_path(ROOT)
    try:
        if not path.exists():
            return True
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return False
    last_seq = 0
    for line in lines:
        try:
            row = json.loads(line)
        except ValueError:
            return False   # 残行：追加被截断，账本内容不再可信
        if not isinstance(row, dict):
            return False
        if row.get("v") != LEDGER_ROW_VERSION:
            continue   # legacy 行没有 seq：不校验（v1 语义本就没有编序）
        seq = row.get("seq")
        if not isinstance(seq, int) or isinstance(seq, bool) or seq <= last_seq:
            return False   # v2 行 seq 必须严格递增（锁下编序契约）；缺失/重复/回退都算损坏
        last_seq = seq
    return True


def _anchor_base(target_ref=None):
    """anchor 可用作选测基线时的候选：v2 的七道校验全过才返回——schema/字段形状（_anchor_record）、
    账本完整（ANCHOR-06）、时限与时钟回退（at 必须落在 [now-24h, now+60s] 内）、环境摘要一致
    （Node/Python/SQLite/时区/UTF-8/平台/策略摘要）、累计预算未超、分支对得上当前分支、提交仍是
    HEAD 祖先。target_ref（spec ANCHOR-02，--target-ref / goal_gate 传入）额外验证目标分支没有
    跑到 HEAD 前面：目标分支上有并行落库的提交还没合进候选时，anchor 覆盖的累计闭包不含它们，
    不能给候选当基线（返回 None 退回 target_ref 全量）。target_ref=None 时不发任何额外 git 调用
    （旧调用方的行为与观测到的命令序列逐一不变）。覆盖检查要拿计划比对，由 _plan 做（与绿基线
    同一条 _green_base_covers_tree 路）。任一道不过都返回 None：退回目标分支/fork/main 基线走
    完整检查，绝不降级放行。"""
    record = _anchor_record()
    if record is None:
        return None
    if not _ledger_integrity_ok():
        return None   # 账本损坏（spec ANCHOR-06）：累计预算没了计数依据，fail-closed 不作基线
    now = time.time()
    age = now - float(record["at"])
    if age < -ANCHOR_CLOCK_SKEW_S:
        return None   # 时钟回退：anchor 的时刻在「未来」，时限没法算（spec ANCHOR-03）
    if age > ANCHOR_MAX_AGE_S:
        return None   # 过了有效期：隔夜的全量不再当计划基线（提案值，影子实测校准）
    if record["environment"].get("digest") != _environment_digest():
        return None   # 环境/政策变了（快照绑定 policy_digest，spec ANCHOR-01/03）：不跨环境冒充
    if _anchor_budget_exhausted(record):
        return None   # 累计预算用完：这个 anchor 之后的累计变化面已经太大，重新全量更便宜也更可信
    branch = _current_branch()
    if not branch or record.get("branch") != branch:
        return None
    code, _, _ = _impact._git_run(ROOT, ["merge-base", "--is-ancestor", record["head_sha"], "HEAD"])
    if code != 0:
        return None
    out = {"head_sha": record["head_sha"], "dirty_paths": record["dirty_paths"], "run_id": record.get("run_id")}
    if target_ref is not None:
        code, ref_out, _ = _impact._git_run(ROOT, ["rev-parse", "--verify", "--end-of-options",
                                                   f"{target_ref}^{{commit}}"])
        if code != 0:
            return None   # 目标分支解析不了：没法定义「没跑在 HEAD 前面」，保守不作基线
        target_sha = (ref_out.decode("ascii", "replace") if isinstance(ref_out, (bytes, bytearray))
                      else str(ref_out)).strip()
        code, _, _ = _impact._git_run(ROOT, ["merge-base", "--is-ancestor", target_sha, "HEAD"])
        if code != 0:
            return None   # 目标分支已领先 HEAD（并行落库未合入）：anchor 的累计闭包不含这些提交
        out["target_ref"], out["target_sha"] = target_ref, target_sha
    return out


def _ledger_append(entry):
    """累计账本追加一行：真实执行（非复用）的完整检查终局都记，通过与否都记——统计要的是
    「这台机器最近真见过多少完整验证」，不是只挑好的。v2 行带候选身份绑定（seq 在锁下分配，
    见 check_runtime.append_ledger_row）；锁拿不到或写不进就放弃，不影响检查本身（既有契约：
    账本缺席只少统计，绝不是失败）。"""
    row = dict(entry)
    row.setdefault("v", LEDGER_ROW_VERSION)
    try:
        return _runtime.append_ledger_row(_runtime.ledger_path(ROOT), row)
    except (OSError, ValueError, TypeError, _runtime.LockError):
        return None   # 锁超时/不可用也按「账本缺席」处理：统计少一行，检查不失败


LEDGER_STATS_MAX_LINES = 2000   # 统计只看最近这么多行：账本是 appending 的，全量读没有意义


def _ledger_stats():
    """统计尾部账本并如实报告卫生状况：v2_rows＝带候选身份的新格式行；legacy_rows＝旧格式行
    （含测试夹具历史上漏进共享账本的合成行——只计数不清理，账本可整体丢弃重建）；
    torn_lines＝解析不了的残行（部分写入/损坏）。键只增不改：旧消费方的字段语义不变。"""
    torn = 0
    try:
        lines = _runtime.ledger_path(ROOT).read_text(encoding="utf-8").splitlines()
    except OSError:
        return {"total": 0, "passes": 0, "gate_passes": 0, "last_pass_at": None,
                "v2_rows": 0, "legacy_rows": 0, "torn_lines": 0}
    entries = []
    for line in lines[-LEDGER_STATS_MAX_LINES:]:
        try:
            item = json.loads(line)
        except ValueError:
            torn += 1
            continue
        if isinstance(item, dict):
            entries.append(item)
    passes = [e for e in entries if e.get("verdict") in ("FULL_PASS", "GATE_PASS")]
    gate_passes = [e for e in passes if e.get("kind") == "gate"]
    last_pass = max((float(e["at"]) for e in passes if isinstance(e.get("at"), (int, float))), default=None)
    return {"total": len(entries), "passes": len(passes), "gate_passes": len(gate_passes), "last_pass_at": last_pass,
            "v2_rows": sum(1 for e in entries if e.get("v") == LEDGER_ROW_VERSION),
            "legacy_rows": sum(1 for e in entries if e.get("v") != LEDGER_ROW_VERSION),
            "torn_lines": torn}


def _green_records():
    """结果目录里仍可作选测缺省基线的全量通过记录，由新到旧。

    与 _load_reusable 不同：不要求 30 分钟内——基线要的是「那棵树被完整验证过」这个事实，
    隔天仍然成立，所以年龄上限放宽到 GREEN_BASE_MAX_AGE_S；入库时没记下 dirty_paths 的
    （旧版本写的记录）不作候选。任何读不了、字段不对的记录一律跳过。"""
    try:
        paths = sorted(_runtime.results_dir_path(ROOT).glob("*.json"))
    except OSError:
        return []
    now = time.time()
    items = []
    for item in paths:
        try:
            record = json.loads(item.read_text(encoding="utf-8"))
            report = record["report"]
            stored_at = float(record["stored_at"])
        except (OSError, ValueError, KeyError, TypeError):
            continue
        if record.get("schema") != REUSE_SCHEMA or not isinstance(report, dict):
            continue
        if report.get("verdict") != "FULL_PASS" or report.get("complete") is not True:
            continue
        sha = report.get("head_sha")
        if not isinstance(sha, str) or not _SHA_RE.fullmatch(sha):
            continue
        dirty = report.get("dirty_paths")
        if not isinstance(dirty, list) or not all(isinstance(path, str) for path in dirty):
            continue
        age = now - stored_at
        if not (0 <= age <= GREEN_BASE_MAX_AGE_S):   # 负数与 NaN 一并挡掉：坏时刻的记录不作候选
            continue
        items.append((stored_at, sha, dirty))
    items.sort(key=lambda entry: entry[0], reverse=True)
    return [{"head_sha": sha, "dirty_paths": dirty} for _, sha, dirty in items]


def _green_bases():
    """绿基线候选里提交仍是当前 HEAD 祖先的那部分，由新到旧（被变基掉的不算）。
    至多核对 GREEN_BASE_CHECK_MAX 个不同的提交：同一提交多条记录只问 git 一次。"""
    bases, ancestors = [], {}
    for record in _green_records():
        sha = record["head_sha"]
        if sha not in ancestors:
            if len(ancestors) >= GREEN_BASE_CHECK_MAX:
                break
            code, _, _ = _impact._git_run(ROOT, ["merge-base", "--is-ancestor", sha, "HEAD"])
            ancestors[sha] = code == 0
        if ancestors[sha]:
            bases.append(record)
    return bases


def _green_base_covers_tree(plan, dirty_paths):
    """那次绿全量验证的是「基线提交 + 当时的未提交改动」。这些路径只要有一个已经不在当前相对该提交的改动里
    （改动被还原或丢弃），全量覆盖的就不是现在这棵树，不能再拿它当基线。基线本身没解析出来同样不算。"""
    if plan["merge_base"] is None:
        return False
    changed = {item["path"] for item in plan["changed_files"]}
    return all(path in changed for path in dirty_paths)


def _plan(base_ref, partial=False, trust_green=True, target_ref=None):
    """选测计划。没给 --base 时先以「最近一次绿全量」的提交为基线：只选它之后的改动，长命分支不必每次都背上
    上次全量之前的旧改动。由新到旧逐条试，覆盖不了现在这棵树的那条不作数、顺延下一条；一条都没有时退回
    fork/main。计划多一个 base_source 字段（last_green_full）说明基线取自哪里。
    可信 anchor（两种模式都认，优先于绿基线）：真实（非复用）全量/门禁通过时写的共享记录——分支、提交、
    当时覆盖的未提交路径；分支对得上、提交是 HEAD 祖先、覆盖检查通过三者都验过才作基线，回答的正是
    「别的会话/别的工作树/更旧的提交」这三类漂移。trust_green=False（--dev / --gate / --plan --phase）在
    anchor 不可用后恒以目标分支 refs/remotes/fork/main 兜底（只读本地已有的引用，不自动 fetch），不看
    「最近一次绿全量」——那类记录没有分支与锚定约束，机器状态一变计划就漂。
    target_ref（spec ANCHOR-02，--target-ref）：显式目标分支。给了它，anchor 还要过「目标分支没有跑到
    HEAD 前面」这道并行落库校验，过不了就退回 target_ref 本身当基线走完整检查——anchor 覆盖的累计闭包
    不含目标分支上未合入的提交。缺省 None 时行为与旧签名逐一相同（不发额外 git 调用）。
    partial=True 是新策略（--dev）用的部分选集：被 FULL_FALLBACK 挡住的改动，按规则本来要跑的测试留在计划的
    dev 子字典里（见 check_impact.plan_impact）。旧模式的调用形状不变。"""
    extra = {"partial": True} if partial else {}
    if base_ref is None:
        # 可信 anchor 优先（真实通过 + 分支/祖先/覆盖三验，见 _store_anchor）；绿基线次之（只属旧模式）。
        anchor = _anchor_base(target_ref) if target_ref is not None else _anchor_base()
        if anchor is not None:
            plan = _impact.plan_impact(ROOT, base_ref=anchor["head_sha"], **extra)
            if _green_base_covers_tree(plan, anchor["dirty_paths"]):
                plan["base_source"] = "trusted_anchor"
                plan["anchor_run_id"] = anchor.get("run_id")   # 账本累计预算按 anchor 身份计数（AQE 2.0）
                if anchor.get("target_sha"):
                    plan["target_ref"], plan["target_sha"] = anchor["target_ref"], anchor["target_sha"]
                return plan
        if target_ref is not None:
            # anchor 不可信（含目标分支并行落库/变基）：退回目标分支本身当基线走完整检查（fail-closed）
            return _impact.plan_impact(ROOT, base_ref=target_ref, **extra)
        if trust_green:
            for green in _green_bases():
                plan = _impact.plan_impact(ROOT, base_ref=green["head_sha"], **extra)
                if _green_base_covers_tree(plan, green["dirty_paths"]):
                    plan["base_source"] = "last_green_full"
                    return plan
    return _impact.plan_impact(ROOT, base_ref=base_ref, **extra)


def _plan_summary(plan):
    lines = [_impact.format_plan_summary(plan)]
    if plan.get("base_source") == "trusted_anchor":
        lines.append(f"[基线] 取自可信 anchor（最近一次真实全量/门禁通过时的提交 {(plan.get('base_sha') or '')[:8]}，"
                     "分支/祖先/覆盖三验通过；--base 可指定别的基线）")
    elif plan.get("base_source") == "last_green_full":
        lines.append(f"[基线] 取自最近一次仍适用的 FULL_PASS 的提交 {(plan.get('base_sha') or '')[:8]}"
                     "（--base 可指定别的基线）")
    return "\n".join(lines)


def _plan_risk(plan):
    value = plan.get("risk_level")
    return value if value in RISK_LEVELS else "L3"


def _dev_requirements(plan):
    """--dev 签不了 DEV_PASS 的原因：[{path, rule, reason}]，空表表示可以签。
    两类原因：有阻塞项（高风险路径、未知路径、规则模式落空、删掉测试……闭包不完整），或命中的规则里
    最高的风险高于 L2。占比超阈值不在其列——那只是性能收益不足，不是覆盖问题。"""
    dev = plan.get("dev") or {}
    entries = [dict(item) for item in dev.get("blockers") or []]
    if not entries and not dev.get("complete") and plan.get("fallback_reason") and not dev.get("threshold_exceeded"):
        # 旧语义在第一个阻塞项就停了（计划不是 partial 算出来的）：回退原因就是全部已知信息
        entries.append({"path": "*", "rule": "FULL_FALLBACK", "reason": plan["fallback_reason"]})
    if RISK_LEVELS.index(_plan_risk(plan)) > RISK_LEVELS.index("L2"):
        entries.append({"path": "*", "rule": "RISK", "reason": f"risk:{_plan_risk(plan)}"})
    for qid in unknown_quick_ids(dev.get("required_quick_ids") or []):
        # 规则点名了注册表不认识的预检步骤：执行时按完整预检跑，但闭包里有说不清的东西，签不了 DEV_PASS
        entries.append({"path": "*", "rule": "RISK", "reason": f"unknown_quick_id:{qid}"})
    return entries


def _scoped_quick(plan):
    """--dev 这次预检该跑多大范围，返回 (逻辑 id 清单或 None, 注册表不认识的逻辑 id)。
    清单是 None 表示完整预检：计划有阻塞项（闭包信不过）、不是 --dev 的计划，或规则点名了注册表不认识的步骤
    （后者不静默跳过：完整预检照跑，结论另记一条签不了 DEV_PASS 的原因，见 _dev_requirements）。"""
    dev = (plan or {}).get("dev") or {}
    if plan is None or plan.get("decision") == "NO_CHANGES" or not dev.get("complete"):
        return None, []
    ids = list(dev.get("required_quick_ids") or [])
    unknown = unknown_quick_ids(ids)
    return (None, unknown) if unknown else (ids, [])


def _dev_expectation(plan):
    """新策略下 --dev 遇到这份计划会得到什么结论——只看计划，什么都不执行。
    通过且签 DEV_PASS 的条件见 _dev_requirements；NO_CHANGES 不是通过，纯文档（L0）只跑预检。"""
    dev = plan.get("dev") or {}
    out = {"risk_level": _plan_risk(plan), "full": False,
           "tests": {"node": list(dev.get("selected_node_files") or ()),
                     "python": list(dev.get("selected_python_files") or ())}}
    if plan.get("decision") == "NO_CHANGES":
        return dict(out, verdict="NO_CHANGES", exit_code=FULL_REQUIRED_EXIT, reasons=["no_changes"])
    if plan.get("decision") == "DOCS_ONLY":
        return dict(out, verdict="DEV_PASS", exit_code=0, reasons=[])
    entries = _dev_requirements(plan)
    proven = not entries
    return dict(out, verdict="DEV_PASS" if proven else "FULL_REQUIRED",
                exit_code=0 if proven else FULL_REQUIRED_EXIT,
                reasons=[item["reason"] if item["rule"] == "RISK" else f"blocker:{item['reason']}" for item in entries])


def _fast_gate_shadow(plan):
    """--gate 快车道的影子判定：只判定、不启用（FAST_GATE_MODE）。具备资格的条件与局部门禁相同——
    闭包完整、风险不高于 L2； trusted anchor 与累计账本到位之前，具备资格也照样走完整检查。"""
    dev = plan.get("dev") or {}
    closing = []
    if plan.get("decision") == "NO_CHANGES":
        closing.append("no_changes")
    else:
        closing.extend(f"blocker:{item['reason']}" for item in dev.get("blockers") or [])
        if not dev.get("complete") and not closing and plan.get("fallback_reason"):
            closing.append(f"blocker:{plan['fallback_reason']}")
        if RISK_LEVELS.index(_plan_risk(plan)) > RISK_LEVELS.index("L2"):
            closing.append(f"risk:{_plan_risk(plan)}")
        closing.extend(f"unknown_quick_id:{qid}" for qid in unknown_quick_ids(dev.get("required_quick_ids") or []))
    return {"mode": FAST_GATE_MODE, "enabled": FAST_GATE_MODE != "shadow", "eligible": not closing,
            "reasons": closing + [f"fast_gate_disabled:{FAST_GATE_MODE}"]}


# ---- AQE 2.0 Fast Gate：仓库政策层（cohort 配置 + 影子证据 + 熔断器）----
# 原则（specs 03）：局部门禁不是覆盖率猜测，是「可信全量基线 + 可解释变更闭包」上的推导；
# 影子证据不足就保持 shadow；任何一环缺失一律退回完整检查（fail-closed），绝不因快车道失败
# 弱化既有全量门禁。FAST_GATE_MODE 常量仍是缺省行为（shadow）：真正的启用开关是仓库跟踪的
# scripts/fast_gate_cohorts.json（缺席＝shadow，与「未经影子验证不得启用」的硬约束一致）。
FAST_GATE_COHORT_SCHEMA = "zusage-fast-gate-cohorts/1"
FAST_GATE_PROOF_SCHEMA = "raxbox.aqe.fast-gate-proof/1"
FAST_GATE_PROOF_MIN_CANDIDATES = 30     # 提案值（policy.json），影子实测校准前保持
FAST_GATE_PROOF_MIN_LOW_RISK = 20
FAST_GATE_PROOF_MIN_ADVERSARIAL = 10
FAST_GATE_PROOF_MAX_FALSE_PASSES = 0
FAST_GATE_PROOF_MAX_AGE_S = 30 * 86400.0   # 影子证据自身的时限：过期的证据不能持续为启用背书


def _fast_gate_config():
    """读仓库政策文件 scripts/fast_gate_cohorts.json；缺席、schema 不认、字段坏、JSON 坏一律返回
    None（＝保持 shadow）。mode 必须显式是 "enabled" 才可能启用；"shadow" 是明确书写的保守态。"""
    path = ROOT / "scripts" / "fast_gate_cohorts.json"
    try:
        cfg = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(cfg, dict) or cfg.get("schema") != FAST_GATE_COHORT_SCHEMA:
        return None
    if cfg.get("mode") not in ("shadow", "enabled"):
        return None
    cohorts = cfg.get("cohorts")
    if not isinstance(cohorts, list) or not all(isinstance(item, dict) for item in cohorts):
        return None
    return cfg


def _fast_gate_proof_ok(cfg):
    """影子证据核验（spec 03「影子验证与启用」）：证据文件存在、摘要与政策文件里登记的一致
    （防止单独篡改证据）、阈值达标（≥30 候选/≥20 低风险/≥10 对抗/0 假放行）、证据未过期。
    任何一环对不上都 False——启用门槛不足就保持 shadow（BLOCKED_FAST_GATE 是合法交付态）。"""
    if not isinstance(cfg, dict):
        return False, ["proof_config_incomplete"]
    reasons = []
    proof_rel = cfg.get("proof_path")
    want_digest = cfg.get("proof_sha256")
    if not isinstance(proof_rel, str) or not proof_rel or not isinstance(want_digest, str) or len(want_digest) != 64:
        return False, ["proof_registration_incomplete"]
    rel_path = Path(proof_rel)
    if (os.path.isabs(proof_rel) or rel_path.is_absolute() or rel_path.anchor
            or proof_rel.startswith(("/", "\\")) or re.match(r"^[A-Za-z]:", proof_rel)
            or ".." in rel_path.parts):
        # 仓库相对钉死（审查员 A 2026-12-08 MINOR + WDA-143 Python 3.13 Windows ntpath.isabs 语义变化）：
        # 证据必须随仓库可审计——POSIX 绝对路径、Windows 盘符/无盘符根路径、UNC 与 .. 逃逸均拒绝。
        return False, ["proof_path_outside_repo"]
    try:
        root_resolved = ROOT.resolve()
        proof_path = (ROOT / rel_path).resolve()
        proof_path.relative_to(root_resolved)
    except (OSError, ValueError):
        return False, ["proof_path_outside_repo"]
    try:
        raw = proof_path.read_bytes()
    except OSError:
        return False, ["proof_file_unreadable"]
    if hashlib.sha256(raw).hexdigest() != want_digest:
        return False, ["proof_digest_mismatch"]
    try:
        proof = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return False, ["proof_file_corrupt"]
    if not isinstance(proof, dict) or proof.get("schema") != FAST_GATE_PROOF_SCHEMA:
        return False, ["proof_schema_unknown"]
    candidates = proof.get("candidates")
    low = proof.get("low_risk")
    adv = proof.get("adversarial")
    misses = proof.get("false_passes")
    if not isinstance(candidates, int) or isinstance(candidates, bool) or candidates < FAST_GATE_PROOF_MIN_CANDIDATES:
        reasons.append(f"proof_candidates:{candidates}")
    if not isinstance(low, int) or isinstance(low, bool) or low < FAST_GATE_PROOF_MIN_LOW_RISK:
        reasons.append(f"proof_low_risk:{low}")
    if not isinstance(adv, int) or isinstance(adv, bool) or adv < FAST_GATE_PROOF_MIN_ADVERSARIAL:
        reasons.append(f"proof_adversarial:{adv}")
    if not isinstance(misses, int) or isinstance(misses, bool) or misses > FAST_GATE_PROOF_MAX_FALSE_PASSES:
        reasons.append(f"proof_false_passes:{misses}")
    at = proof.get("generated_at")
    if not isinstance(at, (int, float)) or isinstance(at, bool) \
            or not (0 <= time.time() - float(at) <= FAST_GATE_PROOF_MAX_AGE_S):
        reasons.append("proof_stale_or_bad_time")
    # 对抗审查 Q02b MAJOR-3：enablement 执法点必须与 replay 口径完全对齐，绝不放行被生成器自己判不达标的 proof
    if proof.get("thresholds_met") is not True:
        reasons.append("proof_thresholds_not_met")
    if proof.get("out_of_budget") is True:
        reasons.append("proof_out_of_budget")
    if proof.get("base_locatable") is False:
        reasons.append("proof_base_unlocatable")
    if proof.get("preflight_risk"):
        reasons.append(f"proof_preflight_risk:{len(proof['preflight_risk'])}")
    return (not reasons), reasons


def _fast_gate_breaker_active():
    """熔断器（spec 03「漏测熔断」）：状态文件在＝scoped 停签，直到有人按再认证流程删掉它。
    只有「文件不存在」是无熔断的正常态；文件在但读不了/内容损坏/形状不对一律保守按「在」
    处理（返回原因占位）——安全状态宁可保守。变异审查 2026-12-08 实证：损坏 JSON 曾走
    ValueError 分支返回 None＝熔断被无视，与本文档意图相反。"""
    path = _runtime.fast_gate_breaker_path(ROOT)
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None   # 没有熔断器：正常态
    except OSError:
        return {"reason": "breaker_state_unreadable"}   # 在但读不了：保守按在
    try:
        state = json.loads(raw)
    except ValueError:
        return {"reason": "corrupt_breaker_state"}   # 在但 JSON 损坏：保守按在
    return state if isinstance(state, dict) else {"reason": "corrupt_breaker_state"}


FAST_GATE_BREAKER_SCHEMA = "zusage-fast-gate-breaker/1"


def _fast_gate_trip_breaker(reason, details=None):
    """熔断写入（FAST-05）：scoped 停签，直到显式再认证（--clear-fast-gate-breaker 删状态文件）。
    原子写（同目录临时文件 + os.replace），读方要么看到旧的「无/上一份」要么看到完整新状态。
    写失败返回 False——熔断没写成＝scoped 还在签，这是必须大声说出去的事，调用方负责提示。"""
    try:
        _write_json_atomic(_runtime.fast_gate_breaker_path(ROOT), {
            "schema": FAST_GATE_BREAKER_SCHEMA, "reason": str(reason)[:120],
            "at": time.time(), "details": details or {}})
        return True
    except (OSError, ValueError, TypeError):
        return False


def _fast_gate_clear_breaker():
    """显式再认证（FAST-05 的另一半）：删熔断状态文件恢复 scoped 资格。幂等：文件本就不在也算成功。"""
    try:
        _runtime.fast_gate_breaker_path(ROOT).unlink()
        return True
    except FileNotFoundError:
        return True
    except OSError:
        return False


def _fast_gate_enablement(plan):
    """快车道综合判定：资格（闭包完整、风险 ≤ L2）→ anchor/账本绑定 → 仓库 cohort 匹配 →
    影子证据 → 熔断器。全过才 scoped_allowed=True；否则带全量原因退回完整检查。
    返回 dict 恒含 mode/enabled/eligible/reasons（报告契约），scoped_allowed 与 cohort 仅在可签时为真。"""
    shadow = _fast_gate_shadow(plan)
    closing = [item for item in shadow["reasons"] if not item.startswith("fast_gate_disabled:")]
    cfg = _fast_gate_config()
    out = {"mode": FAST_GATE_MODE, "enabled": False, "eligible": not closing,
           "reasons": list(shadow["reasons"]), "scoped_allowed": False}
    if not cfg:
        return out   # 没有仓库政策文件：保持 shadow（缺省态，不算异常）
    out["mode"] = cfg.get("mode", FAST_GATE_MODE)
    if cfg.get("mode") != "enabled":
        out["reasons"].append("cohort_mode_shadow")
        return out
    out["enabled"] = True
    out["reasons"] = [item for item in out["reasons"] if not item.startswith("fast_gate_disabled:")]
    if closing:
        out["reasons"].append("plan_not_eligible")
        return out
    if not _ledger_integrity_ok():
        # 累计账本损坏（spec ANCHOR-06）：scoped 的累计闭包建立在账本上，fail-closed 退回完整检查
        out["reasons"].append("ledger_corrupt")
        return out
    # 累计账本绑定：scoped 只能签在「可信 anchor 为计划基线」的候选上——没有 anchor 就没有
    # 累计闭包可言，退回完整检查（spec 03 快车道资格 2）
    if plan.get("base_source") != "trusted_anchor" or not plan.get("anchor_run_id"):
        out["reasons"].append("no_valid_anchor")
        return out
    # 目标分支并行推进校验（Q02b MAJOR-4）：即便裸 --gate 未显式传 --target-ref，也核对默认目标分支
    # 是否已是 HEAD 的祖先；若目标分支领先于 HEAD（有并行合入尚未合入当前候选），拒绝签 scoped
    target_ok = _target_ref_is_head_ancestor(plan.get("target_ref") or "refs/remotes/fork/main")
    if target_ok is not True:
        # R1 审查 MINOR-1：None（ref 解析不了 / git 抖动）与 False（确认领先）同样不得签 scoped——
        # 「证明不了目标分支未推进」按 fail-closed 处理，与 _anchor_base 的姿势一致
        out["reasons"].append("target_branch_unverified" if target_ok is None else "target_branch_advanced")
        return out
    # cohort 匹配：依赖组与风险上限由政策文件点名；不在册的组按未验证处理
    groups = set(plan.get("dependency_groups") or (plan.get("dev") or {}).get("dependency_groups") or ())
    allowed = False
    for cohort in cfg.get("cohorts") or []:
        names = cohort.get("dependency_groups")
        max_risk = cohort.get("max_risk")
        if not isinstance(names, list) or max_risk not in RISK_LEVELS:
            continue
        if not groups or not groups.issubset(set(names)):
            continue
        if RISK_LEVELS.index(_plan_risk(plan)) > RISK_LEVELS.index(max_risk):
            out["reasons"].append(f"cohort_risk_cap:{max_risk}")
            continue
        allowed = True
        out["cohort"] = {"dependency_groups": sorted(groups), "max_risk": max_risk}
        break
    if not allowed:
        out["reasons"].append("cohort_mismatch")
        return out
    proof_ok, proof_reasons = _fast_gate_proof_ok(cfg)
    if not proof_ok:
        out["reasons"].extend(proof_reasons)
        return out
    breaker = _fast_gate_breaker_active()
    if breaker is not None:
        out["reasons"].append("circuit_breaker:" + str(breaker.get("reason", "unknown"))[:80])
        return out
    out["scoped_allowed"] = True
    return out


def _fast_gate_scoped_files(plan):
    """scoped 执行的测试文件集（Node, Python）：闭包完整时的必要定向子集。"""
    dev = plan.get("dev") or {}
    return list(dev.get("selected_node_files") or ()), list(dev.get("selected_python_files") or ())


def _target_ref_is_head_ancestor(target_ref="refs/remotes/fork/main"):
    """核对目标分支是否已是当前 HEAD 的祖先（Q02b MAJOR-4：裸 --gate 未传 --target-ref 时
    也要挡住目标分支并行推进未合入的候选，不能跳过并行合入变更直接签 scoped）。
    目标分支引用不存在或 git 不可用时返回 None（交由上层按是否明确要求处理）。"""
    code, raw_sha, _ = _impact._git_run(ROOT, ["rev-parse", "--verify", "--end-of-options", f"{target_ref}^{{commit}}"])
    if code != 0:
        return None
    target_sha = (raw_sha.decode("ascii", "replace") if isinstance(raw_sha, (bytes, bytearray)) else str(raw_sha)).strip()
    if not _SHA_RE.fullmatch(target_sha):
        return None
    anc, _, _ = _impact._git_run(ROOT, ["merge-base", "--is-ancestor", target_sha, "HEAD"])
    return anc == 0


def _fast_gate_shadow_row(plan, report):
    """影子对照行：这次完整检查真实抓到的失败（测试文件 + 预检步骤）vs 快车道选集本会覆盖的范围。
    失败定位不了（failed_files 缺）时如实记 can_localize=false——定位不了的影子行不构成
    「无假放行」的证据；预检层失败且失败步骤不在 scoped 预检闭包内记 preflight_missed（Q02b MAJOR-5）。"""
    scoped_node, scoped_py = _fast_gate_scoped_files(plan)
    scoped = set(scoped_node) | set(scoped_py)
    scoped_quick = sorted((plan.get("dev") or {}).get("required_quick_ids") or ())
    failed, locatable = [], True
    for suite in report.get("suites") or ():
        ff = suite.get("failed_files")
        if ff is None:
            if suite.get("ok") is False:
                locatable = False   # 有失败但定位不到文件：不猜
            continue
        failed.extend(item.get("file") for item in ff if item.get("file"))
    missed = sorted({f for f in failed if f not in scoped})
    stage = report.get("failure_stage")
    # 与主循环同款：退出码非零，或被终止／没有证据（terminated 不是 None、退出码可能是 0），都算失败的预检步骤；
    # scripts/fast_gate_replay.py 的回放行按同一条判，改这里时一起改
    failed_steps = sorted({s.get("id") for s in report.get("steps") or ()
                           if s.get("id") and (s.get("exit_code") not in (0, None) or s.get("terminated") is not None)})
    preflight_missed = []
    if stage == "preflight" and failed_steps:
        every = all_quick_steps("node", "<tmp>")
        covered_steps = set(select_quick_steps(scoped_quick, every))
        preflight_missed = sorted(step for step in failed_steps if step not in covered_steps)
    return {"v": LEDGER_ROW_VERSION, "at": time.time(), "run_id": report.get("run_id"),
            "kind": "gate-shadow", "head_sha": report.get("head_sha"), "base_sha": report.get("base_sha"),
            "base_source": (report.get("selection") or {}).get("base_source"),
            "anchor_run_id": (report.get("selection") or {}).get("anchor_run_id"),
            "risk_level": report.get("risk_level"),
            "verdict": report.get("verdict"),
            "changed_paths": sorted(item.get("path") for item in plan.get("changed_files") or [] if item.get("path")),
            "scoped_node": scoped_node, "scoped_python": scoped_py, "scoped_quick": scoped_quick,
            "failure_stage": stage, "failed_steps": failed_steps, "preflight_missed": preflight_missed,
            "failed_files": sorted(set(failed)), "scoped_missed": missed,
            "can_localize": locatable}


def _fast_gate_append_shadow(row):
    """影子对照行追加（受锁、编序）。写不进只少一行影子证据，不影响检查本身。"""
    try:
        return _runtime.append_ledger_row(_runtime.fast_gate_shadow_path(ROOT), row)
    except (OSError, ValueError, TypeError, _runtime.LockError):
        return None


def _plan_phase(args, report_path, run_id):
    """--plan --phase dev|gate：按新策略的口径只读解释这次会跑什么、会得到什么结论。不建临时目录、
    不起子进程、不拿锁（与不带 --phase 的 --plan 一样）。"""
    target = {"target_ref": args.target_ref} if getattr(args, "target_ref", None) else {}
    if args.phase == "dev":
        plan = _plan(args.base, partial=True, trust_green=False, **target)
        expected = _dev_expectation(plan)
        lines = [_plan_summary(plan), f"[阶段] dev · 风险 {expected['risk_level']}"]
        tests = expected["tests"]
        count = (f"Node {len(tests['node'])}/{len(plan.get('discovered_node_files') or ())} · "
                 f"Python {len(tests['python'])}/{len(plan.get('discovered_python_files') or ())}")
        if plan.get("decision") == "NO_CHANGES":
            lines.append("[结论] NO_CHANGES：没有可验证的范围，不签通过（退出码 5）；用 --base 指向真正的基线")
        else:
            proven = expected["verdict"] == "DEV_PASS"
            if plan.get("decision") == "DOCS_ONLY":
                lines.append("[定向] 无行为测试（L0 纯文档：只跑预检）")
            else:
                lines.append(f"[定向] {count}" + ("（已证明的完整闭包）" if proven and not (plan.get("dev") or {}).get("threshold_exceeded")
                                                 else "（必要定向子集，不证明覆盖）"))
            for reason in expected["reasons"][:5]:
                lines.append(f"[原因] {reason}")
            lines.append("[结论] 通过签 DEV_PASS（只对选中范围有效，不是合并证据）" if proven else
                         "[结论] 通过也只是 FULL_REQUIRED（退出码 5）：--dev 给不出这份改动的合并证据（提交/合并前不跑全量门禁，见 specs/dev-loop-speed.md）")
        quick_ids, unknown = _scoped_quick(plan)
        every = all_quick_steps("node", "<临时目录>", args.base)
        reasons = select_quick_steps(quick_ids, every) if quick_ids is not None else {}
        preflight = {"scope": "scoped" if quick_ids is not None else "full",
                     "steps": sorted(reasons) if quick_ids is not None else [step[3] for step in every],
                     "skipped": sorted(step[3] for step in every if step[3] not in reasons) if quick_ids is not None else [],
                     "unknown_quick_ids": unknown}
        if unknown:
            lines.append(f"[预检范围] 规则点名的预检步骤不在注册表里：{'、'.join(unknown)}；执行时按完整预检，共 {len(every)} 项")
        elif quick_ids is None:
            lines.append(f"[预检范围] 完整预检 {len(every)} 项（计划有阻塞项，或没有改动可预检）")
        else:
            lines.append(f"[预检范围] 按需 {len(reasons)}/{len(every)} 项（规则点名：{'、'.join(quick_ids) or '无'}；"
                         f"跳过 {len(every) - len(reasons)} 项)")
        expected["preflight"] = preflight
        payload = None
    else:
        plan = _plan(args.base, trust_green=False, **target)
        shadow = _fast_gate_enablement(plan)
        lines = [_plan_summary(plan), f"[阶段] gate · 风险 {_plan_risk(plan)}"]
        if plan.get("decision") == "NO_CHANGES":
            lines.append("[结论] NO_CHANGES：没有可门禁的改动，不签 GATE_PASS（退出码 5）；--base 要指向真正的目标基线")
            expected = {"verdict": "NO_CHANGES", "exit_code": FULL_REQUIRED_EXIT, "full": False, "reasons": ["no_changes"]}
        else:
            closing = [item for item in shadow["reasons"] if not item.startswith("fast_gate_disabled:")]
            if shadow.get("scoped_allowed") is True:
                scope = _fast_gate_scoped_files(plan)
                lines.append(f"[快车道] scoped 将签发（cohort={shadow.get('cohort', {}).get('dependency_groups')}）："
                             f"Node {len(scope[0])}/{len(plan.get('discovered_node_files') or ())} · "
                             f"Python {len(scope[1])}/{len(plan.get('discovered_python_files') or ())}")
                lines.append("[执行] 只跑 cohort 选集与按需预检 → 通过签 SCOPED_GATE_PASS（不是 FULL_PASS）")
                expected = {"verdict": "SCOPED_GATE_PASS", "exit_code": 0, "full": False, "reasons": []}
            elif shadow.get("enabled") is True:
                lines.append("[快车道] 已启用但本次不可签（" + "；".join(closing[:3]) + "）→ 退回完整检查")
                lines.append("[执行] 完整检查 → 通过签 GATE_PASS")
                expected = {"verdict": "GATE_PASS", "exit_code": 0, "full": True, "reasons": closing}
            else:
                lines.append("[快车道] 影子判定：具备资格（快车道未启用，仍是影子）" if not closing else
                             "[快车道] 影子判定：不具备资格（" + "；".join(closing[:3]) + "）")
                lines.append("[执行] 完整检查（保守：尚无可信 anchor 与累计账本，不走局部门禁）→ 通过签 GATE_PASS")
                expected = {"verdict": "GATE_PASS", "exit_code": 0, "full": True, "reasons": closing}
        payload = shadow
    print("\n".join(lines))
    if report_path is not None:
        report = {"schema_version": 1, "run_id": run_id, "mode": "plan", "phase": args.phase,
                  "plan": plan, "expected": expected, "complete": True, "verdict": "PLAN_ONLY"}
        if payload is not None:
            report["fast_gate"] = payload
        try:
            _write_json_atomic(report_path, report)
        except OSError as exc:
            print(f"[报告] JSON 报告没能写出（{exc}），结论以上面的终端输出为准", file=sys.stderr)
    return 0


def _snapshot():
    """测试相关内容指纹：纯文档路径与耗时表不参与（改它们不让结果作废，也不打断复用）。
    规则文件读不了时不剔除任何路径，最保守。"""
    docs_only = _docs_only_predicate()
    return _content_fingerprint(ignore=None if docs_only is None else
                                (lambda path_str: path_str == TIMINGS_RELPATH or docs_only(path_str)))


def _full_fingerprint():
    """不剔除任何路径的内容指纹。与入库记录里的 fingerprint_full_post 比对，判断那次全量通过之后是否只改过纯文档。"""
    return _content_fingerprint(ignore=None)


def _docs_untouched_since(reused):
    """锁前命中结果复用后能不能什么都不做：那次全量通过之后连纯文档都没变过（全量指纹一致）才行。
    内容指纹剔除了纯文档，而纯文档正是预检的扫描对象（check_conventions 的文档规则、agent_docs 的
    字节棘轮）——只改过文档时不在这里早退，落回常规路径：预检照跑，测试结果仍复用、一个测试进程不起。
    升级前入库的记录没有这个键：沿用旧行为（记录 30 分钟内自然过期）。"""
    if "fingerprint_full_post" not in reused:
        return True
    full = _full_fingerprint()
    if full.get("ok") and full.get("digest") == reused["fingerprint_full_post"]:
        return True   # 入库时取不到（记成 None）或现在取不到都对不上：不知道文档动没动，按「动过」处理
    print("[复用] 那次全量通过之后纯文档有改动：预检照跑，测试结果仍复用（--fresh 可强制重跑）")
    return False


def _probe_node(node):
    """目标 Node 是否支持 --test-concurrency（顺带取版本号）。旧版 Node 对未知选项报 bad option、退出码 9。"""
    try:
        proc = subprocess.run([node, "--test-concurrency=1", "--version"], cwd=str(ROOT), stdin=subprocess.DEVNULL,
                              capture_output=True, env=child_env(), timeout=15, creationflags=_NO_WINDOW)
    except (OSError, subprocess.TimeoutExpired):
        return False, ""
    return proc.returncode == 0, decode_output(proc.stdout or b"").strip()


def _probe_junit(node, directory):
    """目标 Node 是否支持 junit 报告器：用一个只含一条空用例的探针文件试跑，未知报告器开跑即报错、退出码非零。
    探测本身起不来按不支持处理；探针文件用完即删。junit 输出走标准输出（本来就由 capture_output 接住）：
    不拿 os.devnull 当报告目标——Windows 上它是裸名 nul，Node 按字面文件名在工作目录里落一个
    普通路径删不掉的 nul 文件。"""
    probe = Path(directory) / "junit-probe.test.cjs"
    try:
        probe.write_text(_JUNIT_PROBE, encoding="utf-8")
        proc = subprocess.run(
            [node, "--test", "--test-reporter=junit", "--test-reporter-destination=stdout", probe.name],
            cwd=str(directory), stdin=subprocess.DEVNULL, capture_output=True, env=child_env(), timeout=15,
            creationflags=_NO_WINDOW)
    except (OSError, subprocess.TimeoutExpired):
        return False
    finally:
        try:
            probe.unlink()
        except OSError:
            pass
    return proc.returncode == 0


def _acquire_heavy_lock(mode, wait_s):
    """重型检查同时持有两把锁，顺序固定：先机器级（同一仓库的任何克隆、任何工作树共用），再 Git common-dir
    （仍在跑旧版脚本的工作树只认这一把）。等锁时限是一个总预算，第二把只用剩余的部分。
    返回 [机器级锁, common-dir 锁]；第二把拿不到时第一把当场释放。"""
    began = _monotonic()
    owner = {"mode": mode, "worktree_name": ROOT.name}

    def on_wait(waited, owner_info):
        who = (f"pid={owner_info.get('pid')} worktree={owner_info.get('worktree_name')} mode={owner_info.get('mode')}"
               if owner_info else "持锁者信息不可读")
        print(f"[等锁] 另一个重型检查正在运行（{who}），已等待 {waited:.0f} 秒", flush=True)

    machine = _runtime.HeavyRunLock(_runtime.machine_lock_path(ROOT), timeout_s=wait_s, owner_meta=owner,
                                    on_wait=on_wait)
    machine.acquire()
    try:
        legacy = _runtime.HeavyRunLock(_runtime.default_lock_path(ROOT),
                                       timeout_s=max(0.0, wait_s - (_monotonic() - began)), owner_meta=owner,
                                       on_wait=on_wait)
        legacy.acquire()
    except BaseException:
        machine.release()
        raise
    return [machine, legacy]


def _builder_failure_name(step_id, output):
    """sync_plugin.py --check 在进程内跑全部构建器：把失败归到具体构建器名下，诊断不混在一条里。"""
    if step_id != "sync_plugin":
        return None
    found = _SYNC_BUILDER_FAILED.search(output or "")
    return f"{Path(found.group(1)).name} --check" if found else None


def main(argv=None, popen=subprocess.Popen):
    _install_terminate_handlers()
    argv = list(sys.argv[1:] if argv is None else argv)
    if "--guard" in argv:   # --guard 之后的都归命令，所以看门狗选项要写在它前面
        at = argv.index("--guard")
        args = _parse(argv[:at])
        cmd = argv[at + 1:]
        if cmd[:1] == ["--"]:
            cmd = cmd[1:]
        if not cmd:
            print("用法：python3 -B scripts/check_all.py [--mem-mb N] [--timeout S] --guard -- <命令…>", file=sys.stderr)
            return 2
        return run_guarded(cmd, args.mem_mb, args.timeout, popen)

    args = _parse(argv)
    problem = _validate_args(args)
    report_path = None
    if args.report_json:
        report_path, report_problem = _validate_report_path(args.report_json)
        problem = problem or report_problem
    if problem:
        print(f"参数错误：{problem}", file=sys.stderr)
        return 2
    baseline = None
    if args.baseline is not None:
        baseline = _load_baseline(args.baseline)
        if baseline is None:
            print(f"参数错误：--baseline 读不了，或不是本脚本 --report-json 写出的报告：{args.baseline}", file=sys.stderr)
            return 2
    if args.clear_fast_gate_breaker:
        # 独立维护动作：显式再认证。删掉熔断状态文件即恢复 scoped 资格（幂等），不做任何检查
        ok = _fast_gate_clear_breaker()
        print("[熔断] 快车道熔断状态已清除，scoped 资格恢复（请确认再认证流程已完成）" if ok
              else "[熔断] 快车道熔断状态文件删不掉（权限问题），scoped 维持停签", file=sys.stderr if not ok else sys.stdout)
        return 0 if ok else 1

    began = _monotonic()
    run_id = f"{time.strftime('%Y%m%dT%H%M%S')}-{uuid.uuid4().hex[:8]}"
    requested = ("plan" if args.plan else "changed" if args.changed else "quick" if args.quick
                 else "dev" if args.dev else "gate" if args.gate else "full")
    # 新策略（--dev / --gate）：结论、退出码与报告按 specs/dev-loop-speed.md「Dev Loop 2.0」；旧模式一律走旧语义
    new_policy = requested in ("dev", "gate")
    # --dev 是迭代检查：没显式给等锁上限就用短预算，排不上队尽快 BLOCKED，不让一次小改排在别人的全量后面
    lock_timeout = args.lock_timeout
    if args.dev and not any(item == "--lock-timeout" or item.startswith("--lock-timeout=") for item in argv):
        lock_timeout = DEV_LOCK_TIMEOUT_S
    budget = _runtime.compute_safe_jobs(requested=args.jobs)
    py_budget = _runtime.compute_python_jobs(budget["cpu_available"], budget["ram_available_mb"], budget["jobs"],
                                             requested=args.python_jobs)

    if args.plan:   # 纯只读：不建临时目录、不起构建/测试、不拿锁
        if args.phase is not None:
            return _plan_phase(args, report_path, run_id)
        plan = _plan(args.base)
        print(_plan_summary(plan))
        if report_path is not None:
            try:
                _write_json_atomic(report_path, {"schema_version": 1, "run_id": run_id, "mode": "plan",
                                                 "plan": plan, "complete": True, "verdict": "PLAN_ONLY"})
            except OSError as exc:
                print(f"[报告] JSON 报告没能写出（{exc}），结论以上面的终端输出为准", file=sys.stderr)
        return 0

    try:
        listed_stages = quick_stages(args.node, "<临时目录>", args.base)
    except FileNotFoundError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    if args.list:   # 只列命令：不探测 Node、不读 Git、不起子进程
        node_files, live_dropped = without_live_suites(None, args.allow_live)
        if live_dropped:
            print(_live_note(live_dropped), file=sys.stderr)
        tests = [] if args.quick else test_commands(args.node, node_files)
        for step in [s for stage in listed_stages for s in stage] + tests:
            print(" ".join(step[2]))
        return 0

    report = {
        "schema_version": 1,
        "run_id": run_id,
        "requested_mode": requested,
        "effective_mode": requested,
        "verdict": "FAILED",
        "complete": False,
        "executed": True,
        "reused": False,
        "reused_from": None,
        "baseline_diff": None,
        "rerun": None,
        "worktree": ROOT.name,
        "head_sha": None,
        "base_sha": None,
        "dirty_paths": None,
        "selection": None,
        "skipped_live_suites": [],
        # 新策略的说明字段（旧模式同样带出，旧调用方不读它们）：merge_evidence 恒为 False——本脚本的任何结论都只对
        # 报告声明的范围有效，合并证据是另一个问题；dev/gate 的 full_required_reasons 列出为什么不能签通过
        "phase": requested if new_policy else None,
        "risk_level": None,
        "merge_evidence": False,
        "full_required_reasons": [],
        "timing": {"wall_total": 0.0, "plan": 0.0, "preflight": 0.0, "lock_wait": 0.0, "test": 0.0, "cleanup": 0.0},
        # 这次到底验证了多大范围：预检完整还是按需、每一步被谁要求跑、跳过了什么、测试全量还是子集、没验证的有多少
        "preflight": {"scope": "none", "required_quick_ids": [], "ran": [], "skipped": [], "reasons": {}},
        "coverage": None,
        # 快照链（计划 → 预检后 → 锁后 → 测试后）、断在哪一段、失败归哪个阶段与哪些步骤
        "snapshot_chain": {},
        "stale_at": None,
        "failure_stage": None,
        "failed_steps": [],
        "discovered": {"node": 0, "python": 0},
        "selected": {"node": 0, "python": 0},
        "steps": [],
        "suites": [],
        "profile": {"quick": [], "node": [], "python": []},
        "resources": {
            "jobs": budget["jobs"], "jobs_hard_cap": budget["hard_cap"], "jobs_recommended": budget["recommended"],
            "jobs_clamped": budget["clamped"], "cpu_available": budget["cpu_available"], "cpu_source": budget["cpu_source"],
            "ram_available_mb": budget["ram_available_mb"], "ram_source": budget["ram_source"],
            "node_version": None, "node_concurrency_flag": None,
            "python_jobs": py_budget["jobs"], "python_jobs_recommended": py_budget["recommended"],
            "python_jobs_clamped": py_budget["clamped"],
            "lock_waited_seconds": 0.0, "lock_file": None, "machine_lock_file": None, "watchdog": None, "degraded": [],
        },
        "platform": platform.platform(),
        "python_version": platform.python_version(),
        "locale": locale.getpreferredencoding(False),
        "timezone": time.strftime("%z"),
        "run_timeout_seconds": args.run_timeout,
        "test_file_timeout_seconds": args.test_file_timeout,
        "node_batch_timeout_seconds": args.node_batch_timeout,
        "fingerprint_pre": None,
        "fingerprint_post": None,
        "total_seconds": 0.0,
    }
    exec_began = began
    all_records = []   # 预检与测试的全部步骤记录：收尾时统一归并降级说明（--quick 等短路路径也要上报）
    snapshot_notes = []   # 取不到指纹这类如实上报的注意事项：定义在 finish 之前，NO_CHANGES 等短路路径也能收尾
    # 各阶段时刻（monotonic）：报告的 timing 分项由此而来。wall_total 从进 main 起算、含等锁——total_seconds
    # 为了兼容旧调用方仍是「拿到锁之后的执行用时」，两者不能混
    marks = {"plan": 0.0, "preflight": 0.0, "test_done": None}   # 各阶段累计用时（重来一次就累加）
    evidence_invalid = False   # 新模式：指纹取不到，这次的结果不能当任何通过的证据

    def finish(code):
        """收尾：看门狗能力与降级如实入报告并回显终端，落 JSON 报告，返回退出码。"""
        degraded = set({record["note"] for record in all_records if record["note"]}) | set(snapshot_notes)
        # 看门狗能力如实上报：取不到进程表的 POSIX、挂不上 Job 的 Windows 都是 degraded，不能声称「受保护」；
        # 就算没有别的降级说明，缺进程表这件事本身也要给出原因文案，不能只写一个空的 degraded 加 degraded 状态
        if os.name != "nt" and ps_table() is None:
            degraded.add("取不到进程表（ps 不可用），内存看门狗已按降级运行")
        degraded = sorted(degraded)
        report["resources"]["degraded"] = degraded
        report["resources"]["watchdog"] = "degraded" if degraded else "full"
        for note in degraded:
            if note not in snapshot_notes:   # 指纹类的注意行在发现时已经打印过
                print(f"[注意] {note}", file=sys.stderr)
        report["total_seconds"] = round(_monotonic() - exec_began, 3)
        now = _monotonic()
        timing = report["timing"]
        report["snapshot_chain"] = dict(chain)
        report["stale_at"] = stale_at
        ran_tests = bool(report["suites"])
        report["coverage"] = _coverage("full" if ran_tests and effective == "full" else "subset" if ran_tests else "none", report)
        timing["wall_total"] = round(now - began, 3)
        timing["plan"] = round(marks["plan"], 3)
        timing["preflight"] = round(marks["preflight"], 3)
        timing["lock_wait"] = report["resources"]["lock_waited_seconds"]
        if marks["test_done"] is not None:
            timing["test"] = round(marks["test_done"] - exec_began, 3)
            timing["cleanup"] = round(now - marks["test_done"], 3)
        if effective == "full" and report["verdict"] in ("FULL_PASS", "GATE_PASS") and report["fingerprint_post"]:
            # 全量通过入库（只对完整检查；失败、被终止、作废的不入），供同一棵树在时限内复用。放在收尾之后：
            # 总用时与看门狗能力这时才写进报告，入库的才是完整的一份
            # 顺带记下当时工作树的未提交改动路径：--changed 缺省基线靠它判断那次全量是否覆盖现在这棵树
            report["dirty_paths"] = _uncommitted_paths(report["head_sha"])
            # 全量指纹（不剔除纯文档）一并入库：锁前命中复用时据此判断那次通过之后是否只改过纯文档
            full_seen = _full_fingerprint()
            report["fingerprint_full_post"] = full_seen.get("digest") if full_seen.get("ok") else None
            # --gate 真跑的完整检查就是一次全量通过：按 FULL_PASS 入库（缺省基线与复用都认它），另记签发名义
            stored = dict(report, verdict="FULL_PASS", issued_as="gate") if report["verdict"] == "GATE_PASS" else report
            _store_reusable(_reuse_key(report["fingerprint_post"], report["resources"]["node_version"]), stored)
            if report.get("dirty_paths") is not None:
                # anchor v2：完整通过（complete）+ 完整发现集（两套测试都非零）才配作可信基线；
                # 取消/缺分片/零测试的「全量」在 verdict 层已经签不出 FULL_PASS，这里再验一次边界（spec ANCHOR-01）
                discovery = report.get("discovered") or {}
                node_n = discovery.get("node") if isinstance(discovery.get("node"), int) else 0
                py_n = discovery.get("python") if isinstance(discovery.get("python"), int) else 0
                if report.get("complete") is True and node_n > 0 and py_n > 0:
                    env = _environment_snapshot(report["resources"].get("node_version"))
                    anchor_record = {"schema": ANCHOR_SCHEMA, "branch": _current_branch(), "head_sha": report["head_sha"],
                                     "dirty_paths": report["dirty_paths"], "fingerprint": report["fingerprint_post"],
                                     "run_id": report.get("run_id"), "at": time.time(), "kind": requested,
                                     "environment": {"snapshot": env, "digest": _environment_digest(env)},
                                     "discovery": {"node": node_n, "python": py_n,
                                                   "skipped_live_suites": list(report.get("skipped_live_suites") or [])},
                                     "full_fingerprint": report.get("fingerprint_full_post")}
                    if args.target_ref:
                        # 目标分支绑定（spec ANCHOR-02）：anchor 落盘当时的 target_ref 与解析出的 SHA，
                        # 供事后审计；读取侧的并行落库校验始终以调用时传入的 ref 现场解析为准
                        anchor_record["target_ref"] = args.target_ref
                        code_t, out_t, _ = _impact._git_run(
                            ROOT, ["rev-parse", "--verify", "--end-of-options", f"{args.target_ref}^{{commit}}"])
                        if code_t == 0:
                            anchor_record["target_sha"] = decode_output(out_t).strip()
                    _store_anchor(anchor_record)
        if effective == "full" and report.get("verdict") in ("FULL_PASS", "GATE_PASS", "FAILED") \
                and report.get("executed") is not False:
            # 累计账本：真实执行的完整检查终局都记（复用的不算执行）。v2 行带候选身份绑定：
            # 基线来源与 anchor 身份（累计预算按它计数）、环境摘要、工作树名。写不进只少一行统计，不影响检查本身。
            selection = report.get("selection") or {}
            _ledger_append({"at": time.time(), "run_id": report.get("run_id"), "kind": requested,
                            "verdict": report.get("verdict"), "risk_level": report.get("risk_level"),
                            "fingerprint": report.get("fingerprint_post"), "head_sha": report.get("head_sha"),
                            "total_seconds": report.get("total_seconds"),
                            "base_sha": report.get("base_sha"), "base_source": selection.get("base_source"),
                            "anchor_run_id": selection.get("anchor_run_id"),
                            "env_hash": _environment_digest(report["resources"].get("node_version")),
                            "worktree": report.get("worktree")})
        elif scoped_gate and report.get("verdict") in ("SCOPED_GATE_PASS", "FAILED") \
                and report.get("executed") is not False:
            # 快车道 scoped 终局也入账本（kind 区分）：候选要计入 anchor 的累计预算——
            # 「20 个候选」数的是拿 anchor 当基线跑过的门禁，不全是全量
            selection = report.get("selection") or {}
            _ledger_append({"at": time.time(), "run_id": report.get("run_id"), "kind": "gate-scoped",
                            "verdict": report.get("verdict"), "risk_level": report.get("risk_level"),
                            "fingerprint": report.get("fingerprint_post"), "head_sha": report.get("head_sha"),
                            "total_seconds": report.get("total_seconds"),
                            "base_sha": report.get("base_sha"), "base_source": selection.get("base_source"),
                            "anchor_run_id": selection.get("anchor_run_id"),
                            "env_hash": _environment_digest(report["resources"].get("node_version")),
                            "worktree": report.get("worktree")})
        if args.gate and effective == "full" and report.get("executed") is not False \
                and (report.get("gate") or {}).get("fast_gate", {}).get("eligible") is True \
                and report.get("verdict") in ("GATE_PASS", "FAILED"):
            # 影子对照（FAST-04）：具备资格的候选走了完整检查，把「scoped 本会选什么 vs 全量真抓到什么」
            # 落成行，供聚合出启用证据。复用的不算执行（那次没有新的失败集可比）
            shadow_row = _fast_gate_shadow_row(plan, report)
            _fast_gate_append_shadow(shadow_row)
            fast_info = report["gate"]["fast_gate"]
            has_test_miss = bool(shadow_row["scoped_missed"] and shadow_row["can_localize"])
            has_preflight_miss = bool(shadow_row.get("preflight_missed"))
            if (has_test_miss or has_preflight_miss) and fast_info.get("mode") == "enabled":
                # 漏测熔断（FAST-05 + Q02b MAJOR-5）：测试层或预检层在 scoped 选集外抓到失败＝闭包有洞
                missed_items = shadow_row["scoped_missed"] + [f"preflight:{s}" for s in shadow_row.get("preflight_missed") or ()]
                trip_reason = "scoped_missed_preflight" if (has_preflight_miss and not has_test_miss) else "scoped_missed_regression"
                tripped = _fast_gate_trip_breaker(trip_reason, {
                    "run_id": report.get("run_id"), "missed": shadow_row["scoped_missed"],
                    "preflight_missed": shadow_row.get("preflight_missed") or [],
                    "cohort": fast_info.get("cohort") or {}})
                if not tripped:
                    fast_info["breaker_write_failed"] = True
                print("[熔断] 完整检查在 scoped 范围外抓到失败（"
                      + "、".join(missed_items[:3])
                      + ("…" if len(missed_items) > 3 else "")
                      + "）：快车道已自动熔断停签，--clear-fast-gate-breaker 显式再认证后恢复"
                      + ("" if tripped else "；⚠ 熔断状态文件写不进，请立即人工核查"))
            report["ledger"] = _ledger_stats()
            print("[账本] 本机累计 {total} 次完整检查（通过 {passes}，其中门禁 {gate_passes}）".format(**report["ledger"]))
        if report_path is not None:
            try:
                _write_json_atomic(report_path, report)
            except OSError as exc:
                print(f"[报告] JSON 报告没能写出（{exc}），结论以上面的终端输出为准", file=sys.stderr)
        return code

    # 选测计划（只读）→ 预检 → 核对快照，树变了最多重来一次。NO_CHANGES 不运行任何测试、也不签发通过；纯文档改动只做预检；
    # 不确定就回退全量并打印原因。--dev / --gate 用同一份计划按新策略定结论（见 _dev_requirements 与 _fast_gate_shadow）。
    #
    # 快照链：计划之前、预检结束之后、拿到锁之后、测试结束之后各取一次工作树指纹，相邻两次必须是同一棵树——
    # 否则计划、预检与测试验证的不是同一棵树，结果不能签发。计划之后、预检结束之前变了还有救：这时什么重活都没干，
    # 按现在的树重新计划并重跑预检（至多 MAX_AUTO_REPLAN 次，再变就作废）；等锁期间变了就不起测试。
    plan = None
    effective = requested
    requirements = []   # --dev 签不了 DEV_PASS 的原因（空表＝可以签）
    scoped_gate = False   # --gate 快车道 scoped 签发（仅 enablement 全过时为真；verdict 另签 SCOPED_GATE_PASS）
    replans = 0
    chain = {"replans": 0}   # 快照链：{检查点: 指纹，取不到是 None} 外加 replans（重算次数）
    stale_at = None     # 快照链断在哪一段；没断就是 None

    def take_snapshot(checkpoint):
        """取一次工作树指纹并记入快照链。新模式取不到就记「证据不可用」；旧模式如实说出去并记为降级（同一条只说一次）。"""
        nonlocal evidence_invalid
        seen = _snapshot()
        chain[checkpoint] = seen.get("digest") if seen.get("ok") else None
        if not seen.get("ok"):
            note = f"取不到工作树指纹（{seen.get('error')}），无法检测检查期间工作树是否被改过"
            if note not in snapshot_notes:
                snapshot_notes.append(note)
                print(f"[注意] {note}")
            if new_policy:
                # 新模式下更进一步：没有指纹的结果签不了任何通过（STALE_OR_INVALID_EVIDENCE）
                evidence_invalid = True
        return seen

    def moved(before, after):
        """两次都取到了指纹、且不是同一棵树。取得到与否是另一回事：新模式取不到一律 STALE，旧模式记降级。"""
        return bool(before.get("ok") and after.get("ok") and before["digest"] != after["digest"])

    def finish_stale(where):
        """快照链断在 where：什么都不签。新模式 STALE（6）；旧模式照旧 FAILED（1）。"""
        nonlocal stale_at
        stale_at = where   # finish() 把它与快照链一起写进报告
        report.update(verdict="STALE" if new_policy else "FAILED", failure_stage="snapshot")
        if new_policy:
            print(f"[结果] STALE（{STALE_REASONS[where]}）· run-id={run_id}")
            return finish(STALE_EXIT)
        print(f"[失败] 检查期间工作树发生了变化（{STALE_REASONS[where]}），本次结果作废，不能作为提交凭证")
        print(f"[结果] FAILED（检查期间工作树被修改）· run-id={run_id}")
        return finish(1)

    live_scope = tuple(sorted(without_live_suites(None, args.allow_live)[1]))   # 这次会摘掉的真机套件

    def try_reuse(fingerprint):
        """同一棵树、同一环境、时限内已有全量通过的结果时返回改写好的报告，否则 None。
        只对完整检查（含选测回退成的全量）尝试；--fresh 关闭，--write-timings 要的是本次实测所以也不复用。
        那次跑的范围必须与这次相同（真机套件摘没摘要一样），否则不复用。"""
        if effective != "full" or args.fresh or args.write_timings or not fingerprint:
            return None
        _, node_version = _probe_node(args.node)
        record = _load_reusable(_reuse_key(fingerprint, node_version))
        if record is None:
            return None
        stored = record["report"]
        if tuple(sorted(stored.get("skipped_live_suites") or ())) != live_scope:
            return None
        reused = dict(stored)
        reused["baseline_diff"] = None   # 入库那次的对照是它当时的：本次没带 --baseline，报告里就不能有它
        reused.update(run_id=run_id, requested_mode=requested, effective_mode="full", executed=False, reused=True,
                      reused_from={"run_id": stored.get("run_id"), "stored_at": record["stored_at"],
                                   "total_seconds": stored.get("total_seconds")})
        reused.pop("issued_as", None)   # 入库那次是以什么名义签发的与本次无关
        if requested == "gate":
            # --gate 复用的是一次真实的完整检查：门禁成立，但结论是 GATE_PASS 而不是 FULL_PASS
            reused.update(verdict="GATE_PASS", phase="gate", risk_level=report["risk_level"],
                          full_required_reasons=[], gate=report["gate"], timing=dict(report["timing"]))
        return reused

    def finish_reused(reused):
        when = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(reused["reused_from"]["stored_at"]))
        if requested == "gate":
            print(f"[结果] GATE PASS（复用 run-id={reused['reused_from']['run_id']} 的完整检查结果，存入于 {when}；"
                  f"本次未真实执行，--fresh 可强制重跑）")
        else:
            print(f"[结果] FULL PASS（复用 run-id={reused['reused_from']['run_id']} 的结果，存入于 {when}；"
                  f"本次未真实执行，--fresh 可强制重跑）")
        if baseline is not None:
            # 复用的那一次照样对照：比较的是它当时的失败名单（本次什么都没跑）
            print("[对照] 本次复用了已有结果，对照的是那一次的失败名单")
            reused["baseline_diff"] = _report_baseline(baseline, reused["suites"], args.baseline)
        reused["total_seconds"] = round(_monotonic() - exec_began, 3)   # 报告写本次自己的用时，不是入库那次的
        # 旧版本脚本入库的记录没有 timing：补上本次自己的分项，未知的历史分项如实留 0
        reused["timing"] = dict(reused.get("timing") or {}, wall_total=reused["total_seconds"],
                                plan=round(marks["plan"], 3), preflight=round(marks["preflight"], 3),
                                lock_wait=reused.get("resources", {}).get("lock_waited_seconds", 0.0))
        reused["snapshot_chain"] = dict(chain)
        # 预检是本次自己跑的（只改过纯文档时预检照跑而测试复用）：报告里的预检步骤写本次的，不带入库那次的
        reused["steps"] = list(report["steps"])
        reused["preflight"] = dict(report["preflight"])
        reused["coverage"] = _coverage("full", reused)
        if report_path is not None:
            try:
                _write_json_atomic(report_path, reused)
            except OSError as exc:
                print(f"[报告] JSON 报告没能写出（{exc}），结论以上面的终端输出为准", file=sys.stderr)
        summary = "门禁通过" if requested == "gate" else "全部通过"
        print(f"{summary}（复用此前结果），用时 {_minutes(_monotonic() - exec_began)}")   # 与报告同一口径：不含等锁
        return 0

    # 预检在拿互斥锁之前：注定失败的运行（语法错误、构建不一致、副本漂了）不再排队，直接死在锁前。
    # 预检自己受 args.run_timeout 约束；其后测试的执行时限仍从拿到锁之后起算，等锁时间不计入。
    heavies = []
    work_dir = None
    keep_logs = False
    try:
        while True:
            needs_plan = bool(args.changed or new_policy)
            # 不计划的完整检查：预检前这一次就是复用快路径要的指纹（命中即返回，结果绑定这棵树）
            start = None if args.quick else take_snapshot("plan")
            mark = _monotonic()

            def planned():
                marks["plan"] += _monotonic() - mark

            if needs_plan:
                target = {"target_ref": args.target_ref} if args.target_ref else {}
                if args.dev:
                    plan = _plan(args.base, partial=True, trust_green=False, **target)
                elif args.gate:
                    plan = _plan(args.base, trust_green=False, **target)
                else:
                    plan = _plan(args.base)   # 旧模式：调用形状不变（没给 --base 时照旧先看「最近一次绿全量」）
                report["selection"] = {**{key: plan[key] for key in (
                    "decision", "fallback_reason", "base_ref", "base_sha", "merge_base", "head_sha",
                    "matched_rules", "dependency_groups", "required_quick_ids", "changed_files")},
                    # 基线取自绿全量时记录来源（plan 原生没有这个键，只在命中时存在）；浮层族细化
                    # （scripts/check_deps.py）：被排除的文件与细化依据；计划里没有这两个键时按「没细化」记
                    **({"base_source": plan["base_source"]} if plan.get("base_source") else {}),
                    # 基线取自可信 anchor 时带上 anchor 身份：账本的累计预算按它计数（AQE 2.0）
                    **({"anchor_run_id": plan["anchor_run_id"]} if plan.get("anchor_run_id") else {}),
                    "refined_out_node": plan.get("refined_out_node") or [], "refine": plan.get("refine")}
                report["base_sha"], report["head_sha"] = plan["base_sha"], plan["head_sha"]
                print(_plan_summary(plan))
                if new_policy:
                    report["risk_level"] = _plan_risk(plan)
                    report["selection"].update(risk_level=_plan_risk(plan), dev=plan.get("dev") or {})
                    requirements = _dev_requirements(plan) if args.dev else []
                if args.gate:
                    fast = _fast_gate_enablement(plan)
                    scoped_gate = bool(fast.get("scoped_allowed")) \
                        and plan.get("decision") == "CHANGED" \
                        and any(_fast_gate_scoped_files(plan))
                    report["gate"] = {"via": "scoped" if scoped_gate else "full", "fast_gate": fast}
                    closing = [item for item in fast["reasons"] if not item.startswith("fast_gate_disabled:")]
                    print(f"[阶段] gate · 风险 {_plan_risk(plan)}")
                    if scoped_gate:
                        scope = _fast_gate_scoped_files(plan)
                        print(f"[快车道] scoped 签发（cohort={fast.get('cohort', {}).get('dependency_groups')}，"
                              f"anchor {(plan.get('base_sha') or '')[:8]}）：Node {len(scope[0])}/"
                              f"{len(plan.get('discovered_node_files') or ())} · Python {len(scope[1])}/"
                              f"{len(plan.get('discovered_python_files') or ())}")
                    else:
                        print("[快车道] 影子判定：" + ("具备资格" if not closing else "不具备资格（" + "；".join(closing[:3]) + "）")
                              + "；快车道未启用，本次走完整检查")
                elif args.dev:
                    print(f"[风险] {_plan_risk(plan)}")
                if plan["decision"] == "NO_CHANGES":
                    planned()
                    report.update(effective_mode="no_changes", complete=True, verdict="NO_CHANGES")
                    if new_policy:
                        # 新策略：没有可验证的范围就不签任何通过（NO_CHANGES 不是 DEV_PASS，也不签 gate）
                        print("[结果] NO_CHANGES（工作树与基线之间没有差异，未运行任何测试；这不是通过）→ FULL_REQUIRED（退出码 5）："
                              "用 --base 指向真正的基线（fork/main 或目标提交）")
                        return finish(FULL_REQUIRED_EXIT)
                    print("[结果] NO_CHANGES（工作树与基线之间没有差异，未运行任何测试；这不是通过）")
                    return finish(0)
                effective = {"DOCS_ONLY": "docs_only", "CHANGED": "changed"}.get(plan["decision"], "full")
                if args.dev:
                    effective = "docs_only" if plan["decision"] == "DOCS_ONLY" else "dev"
                elif args.gate:
                    # scoped_gate=True 时走 dev 的选集执行机器（按需预检+定向测试），verdict 另签
                    # SCOPED_GATE_PASS；否则快车道未启用，gate 一律完整检查（选集只用于影子判定）
                    effective = "dev" if scoped_gate else "full"
                if plan["decision"] == "FULL_FALLBACK" and not args.dev:
                    print(f"[范围] 选测无法确定覆盖面，按完整检查执行：{plan['fallback_reason']}")
                planned()
            report["effective_mode"] = effective
            if effective == "full":
                print("[计划] FULL（完整检查）")
            elif effective == "quick":
                print("[计划] QUICK（只做预检，不是行为回归）")

            seen = start
            if effective == "full" and not args.fresh and not args.write_timings:
                # 拿锁之前先看一眼：命中且那次通过之后连纯文档都没变过，就什么都不用做（不占锁、不跑预检与测试）；
                # 只改过纯文档时不早退——落回下面的常规路径，预检照跑，拿锁后的第二次查找照样复用测试结果。
                # 计划花了一两秒，命中必须绑定现在的树：另取一次，不拿计划之前那一份
                if needs_plan:
                    seen = take_snapshot("reuse")
                reused = try_reuse(seen.get("digest")) if seen.get("ok") else None
                if reused is not None and _docs_untouched_since(reused):
                    return finish_reused(reused)

            quick_deadline = _monotonic() + args.run_timeout if args.run_timeout else 0
            if work_dir is None:
                work_dir = Path(_mkdtemp_bounded("zusage-check-"))   # 前缀是 CI 失败产物上传路径的契约，不要改
            every = all_quick_steps(args.node, work_dir / USERSCRIPT_DIR, args.base)
            # 按需预检：计划没有任何阻塞项、闭包信得过，才敢只跑规则点名的预检（规则点名了注册表不认识的步骤时
            # 走完整预检，并如实说出去；签不了 DEV_PASS 的原因另记在 _dev_requirements 里）
            quick_ids, unknown = _scoped_quick(plan) if (args.dev or scoped_gate) else (None, [])
            if unknown:
                print(f"[预检范围] 规则点名的预检步骤不在注册表里：{'、'.join(unknown)}；按完整预检执行，结论不会是 DEV_PASS")
            reasons = select_quick_steps(quick_ids, every) if quick_ids is not None else {}
            # 预检 DAG：先语法，再构建/副本一致性，最后油猴脚本；任一步失败就不再启动新步骤、不进测试
            stages = quick_stages(args.node, work_dir / USERSCRIPT_DIR, args.base, quick_ids)
            if quick_ids is not None:
                skipped = [step[3] for step in every if step[3] not in reasons]
                print(f"[预检范围] 按需预检 {len(reasons)}/{len(every)} 项（规则点名：{'、'.join(quick_ids) or '无'}；"
                      f"跳过：{'、'.join(skipped) or '无'}）——只验证了这次改动要求的检查，不是完整预检")
            preflight_mark = _monotonic()
            quick_records = []
            for stage in stages:
                got = _run_quick_stage(stage, popen, work_dir, args.mem_mb, quick_deadline)
                fresh = [record for record in got if record is not None]
                quick_records.extend(fresh)
                all_records.extend(fresh)
                if any(record["code"] != 0 or record["reason"] is not None for record in quick_records):
                    break
            marks["preflight"] += _monotonic() - preflight_mark
            report["steps"] = [{
                "id": record["stem"], "name": record["name"], "exit_code": record["code"],
                "seconds": round(record["seconds"], 3), "terminated": record["reason"], "log": str(record["log"]),
                "degraded": record["note"],
            } for record in quick_records]
            report["preflight"] = {
                "scope": "scoped" if quick_ids is not None else "full",
                "required_quick_ids": list(quick_ids or []),
                "ran": [record["stem"] for record in quick_records],
                "skipped": [step[3] for step in every if step[3] not in reasons] if quick_ids is not None else [],
                "reasons": dict(reasons),
            }
            failed = [record for record in quick_records if record["code"] != 0 or record["reason"] is not None]
            if failed:
                owners = []
                for number, record in enumerate(failed):
                    output = record["output"] if record["output"] is not None else decode_output(record["log"].read_bytes())
                    shown = _builder_failure_name(record["stem"], output) or record["name"]
                    owners.append({"id": record["stem"], "owner": step_owner(record["stem"], output)})
                    print(f"[失败] {shown}" + ("（后面的检查没有跑）" if number == 0 else ""))
                    print(output.rstrip()[-2000:])
                report["verdict"] = "FAILED"
                report["failure_stage"] = "preflight"
                report["failed_steps"] = owners
                print("[结果] FAILED（预检未通过）")
                return finish(1)
            counts = {kind: sum(1 for stage in stages for step in stage if step[0] == kind)
                      for kind in ("语法", "一致性", "油猴脚本")}
            print(f"[通过] 语法检查 {counts['语法']} 项，构建与副本一致性 {counts['一致性']} 项，"
                  f"油猴脚本构建 {counts['油猴脚本']} 项")
            if args.profile:
                ranking = sorted(quick_records, key=lambda record: record["seconds"], reverse=True)
                report["profile"]["quick"] = [{"id": r["stem"], "seconds": round(r["seconds"], 4)} for r in ranking]
                print("[耗时·预检]")
                for record in ranking[:10]:
                    print(f"    {record['seconds']:6.3f}s  {record['name']}")
            if args.quick:
                break
            after = take_snapshot("preflight")
            if moved(seen, after):
                # 计划之后、预检结束之前树变了：计划与预检验证的不是现在的树。这时还没排队、没起测试，重来最便宜
                if replans >= MAX_AUTO_REPLAN:
                    return finish_stale("plan_to_preflight")
                replans += 1
                chain["replans"] = replans
                print(f"[重算] 计划之后、预检结束之前工作树变了：按现在的树重新计划并重跑预检"
                      f"（至多 {MAX_AUTO_REPLAN} 次，再变就作废）")
                continue
            break

        if effective in ("quick", "docs_only"):
            if effective == "quick":
                report.update(complete=True, verdict="QUICK_PASS")
                print("[结果] QUICK PASS（只是预检，不是行为回归）")
                summary = "全部通过"
            elif requested == "dev":
                report.update(complete=True, verdict="DEV_PASS")
                print("[结果] DEV PASS（L0 纯文档：只跑了预检；不是行为回归，不是全量通过）")
                summary = "定向通过（L0 纯文档，非全量）"
            else:
                report.update(complete=True, verdict="DOCS_ONLY")
                print("[结果] DOCS_ONLY（纯文档改动，只跑了预检；不是全量通过）")
                summary = "全部通过"
            print(f"{summary}，用时 {_minutes(_monotonic() - exec_began)}")
            return finish(0)

        def planned_selection():
            """选测模式下计划选中的文件 (Node, Python)：--changed 取旧字段；--dev 与快车道 scoped 取必要
            定向子集（旧字段在回退时仍是全量发现集，绝不拿它当执行范围）。"""
            if plan is None:
                return [], []
            if args.dev or scoped_gate:
                dev = plan.get("dev") or {}
                return list(dev.get("selected_node_files") or ()), list(dev.get("selected_python_files") or ())
            return list(plan["selected_node_files"]), list(plan["selected_python_files"])

        # --dev 没有任何已证明的定向测试可跑（比如改动全是高风险入口、或基线不可信）：预检通过也不算通过，
        # 不拿锁、不起测试进程，直接如实报 FULL_REQUIRED
        dev_selection = planned_selection() if (args.dev or scoped_gate) else None
        if args.dev and not any(dev_selection):
            report.update(complete=True, verdict="FULL_REQUIRED", full_required_reasons=requirements)
            why = requirements[0]["reason"] if requirements else "没有已证明的定向测试"
            print(f"[结果] FULL_REQUIRED（{why}）：没有已证明的定向测试可跑，未运行任何行为测试")
            print("[全量] --dev 给不出这份改动的合并证据：全量门禁（--gate 或 --full --fresh）只用于发版与排障，提交/合并前不跑（2026-12-11 口径）；--dev 不运行全量")
            return finish(FULL_REQUIRED_EXIT)

        if effective in ("full", "changed", "dev"):
            try:
                heavies = _acquire_heavy_lock("gate" if requested == "gate" else effective, lock_timeout)
                report["resources"]["lock_waited_seconds"] = round(sum(lock.waited_seconds for lock in heavies), 3)
                report["resources"]["lock_file"] = heavies[-1].lock_path.name
                report["resources"]["machine_lock_file"] = heavies[0].lock_path.name
            except _runtime.LockError as exc:
                print(f"[阻塞] 拿不到跨 worktree 重型检查互斥锁：{exc}", file=sys.stderr)
                report.update(effective_mode="blocked", verdict="BLOCKED")
                print(f"[结果] BLOCKED（互斥锁：{exc}）")
                return finish(BLOCKED_EXIT)
        # 等锁时间不计入执行时限：执行超时从拿到锁之后起算
        exec_began = _monotonic()
        deadline = exec_began + args.run_timeout if args.run_timeout else 0
        before = take_snapshot("lock")
        report["fingerprint_pre"] = chain.get("lock")
        report["head_sha"] = report["head_sha"] or before.get("head_sha")
        if moved(after, before):
            # 等锁期间树变了：计划与预检验证的不是现在这棵树。手里有锁、测试还没起——不起，作废
            return finish_stale("lock_wait")
        # 预检与排队期间别的检查可能已经把同一棵树跑绿并入库：拿到锁后再看一次
        reused = try_reuse(before.get("digest")) if before.get("ok") else None
        if reused is not None:
            return finish_reused(reused)

        # 测试范围：全量 = 与旧版完全相同的发现集合；选测 = 计划选中的文件（--dev 是必要定向子集）
        discovered_python = _impact.discover_test_files(ROOT)[1]
        discovered_node = relative_test_paths(node_test_files())
        if effective == "dev":
            node_files, python_files = dev_selection
        elif effective == "changed":
            node_files, python_files = plan["selected_node_files"], plan["selected_python_files"]
        else:
            node_files, python_files = None, None
        node_files, live_dropped = without_live_suites(node_files, args.allow_live)
        if live_dropped:
            report["skipped_live_suites"] = list(live_dropped)
            print(_live_note(live_dropped))
        report["discovered"] = {"node": len(discovered_node), "python": len(discovered_python)}
        report["selected"] = {"node": len(node_files) if node_files is not None else len(discovered_node),
                              "python": len(python_files) if python_files is not None else len(discovered_python)}
        supports_flag, node_version = _probe_node(args.node)
        report["resources"]["node_version"] = node_version or None
        report["resources"]["node_concurrency_flag"] = supports_flag
        # Python 一律显式传文件清单（与 discover 同一份发现集合、同一条导入路径），这样全量也能分片；
        # --profile / --write-timings 靠它写计时
        if effective == "dev":
            python_files = list(dev_selection[1])
        elif effective == "changed":
            python_files = list(plan["selected_python_files"])
        else:
            python_files = list(discovered_python)
        single_runner = (supports_flag
                         and len(node_batches(relative_test_paths(node_files if node_files is not None else discovered_node))) == 1)
        junit_path = None
        if single_runner:
            # 失败定位到文件靠 junit：探针说目标 Node 不支持就不加，汇总里如实说明定位不了
            junit_path = work_dir / "node-junit.xml" if _probe_junit(args.node, work_dir) else None
        steps = test_commands(args.node, node_files, python_files, budget["jobs"],
                              concurrency_flag=supports_flag, lpt=True, python_jobs=py_budget["jobs"],
                              timings=load_timings(), junit_path=junit_path,
                              node_file_timeout=args.test_file_timeout)
        node_steps = [step for step in steps if not step[3].startswith("python-test")]
        py_steps = [step for step in steps if step[3].startswith("python-test")]
        # 单个 node 运行器时两套并行启动；逐文件受控执行时总量守在安全并发内（Python 各片各占一个名额）
        per_file_node = any(step[3].startswith("node-test-") for step in steps)
        limit = max(1, budget["jobs"] if per_file_node else len(steps))

        print(f"[资源] node jobs={budget['jobs']}（安全上限 {budget['hard_cap']}）· python={py_budget['jobs']} 片 · CPU "
              + f"{budget['cpu_available']}（{budget['cpu_source']}）· 可用内存 "
              + (f"{budget['ram_available_mb']} MB" if budget["ram_available_mb"] is not None else "未知")
              + f" · 等锁 {report['resources']['lock_waited_seconds']}s"
              + ("" if not per_file_node else
                 f" · Node 并发不受运行器控制：逐文件受控执行，最多同时 {budget['jobs']} 个")
              + ("" if junit_path is not None or not single_runner else " · 目标 Node 不支持 junit，失败定位不到文件"))
        if effective == "changed":
            print(f"[范围] Node 选中 {report['selected']['node']}/{report['discovered']['node']}、Python 选中 "
                  f"{report['selected']['python']}/{report['discovered']['python']}；未选中的测试没有执行，不计为通过")
        elif effective == "dev":
            print(f"[范围] Node 选中 {report['selected']['node']}/{report['discovered']['node']}、Python 选中 "
                  f"{report['selected']['python']}/{report['discovered']['python']}："
                  + ("已证明的完整闭包" if not requirements else "只是必要定向子集，不证明覆盖")
                  + "；未选中的测试没有执行，不计为通过")

        records = []
        if not steps:
            # 没有可执行的测试命令（选中的某一语言为空、或两边都为空）：不起测试进程，照常出结论
            print("[范围] 计划没有选中任何测试文件，未运行行为测试")
        else:
            keep_logs = True
            print(f"两套测试并行运行中，日志目录：{work_dir}")
            if args.profile or args.write_timings:
                # 多片并行时各片写各的计时文件（{pid} 换成进程号），事后合并
                _EXTRA_CHILD_ENV["ZUSAGE_PY_PROFILE_OUT"] = str(
                    work_dir / ("python-profile.json" if len(py_steps) == 1 else "python-profile-{pid}.json"))
            try:
                step_timeouts = {index: args.test_file_timeout for index, step in enumerate(steps)
                                 if step in node_steps and args.test_file_timeout}
                if single_runner and args.node_batch_timeout:
                    step_timeouts.update({index: args.node_batch_timeout for index, step in enumerate(steps)
                                          if step in node_steps})
                records = _run_stage(steps, limit, popen, work_dir, args.mem_mb, deadline, stop_on_fail=False,
                                     step_timeouts=step_timeouts, halt_on_step_timeout=False)
            finally:
                _EXTRA_CHILD_ENV.pop("ZUSAGE_PY_PROFILE_OUT", None)
            all_records.extend(record for record in records if record is not None)
        marks["test_done"] = _monotonic()

        # 逐套汇总：Node 受控分批、Python 分片时把各批合并成一行并逐批点名失败；有批次没执行，这一套就不完整、不通过
        clean = True
        suite_specs = []
        if node_steps:
            suite_specs.append(("node --test", [step[3] for step in node_steps], True))
        if py_steps:
            suite_specs.append(("python -m unittest", [step[3] for step in py_steps], False))
        for label, stems, is_node in suite_specs:
            parts = [record for record in records if record is not None and record["stem"] in stems]
            judged = [judge_suite(is_node, part["code"], decode_output(part["log"].read_bytes()), part["reason"])
                      for part in parts]
            complete = suite_complete(stems, parts)
            ok = complete and all(item["ok"] for item in judged)
            clean = clean and ok
            total, bad = sum(item["total"] for item in judged), sum(item["bad"] for item in judged)
            skipped = sum(item["skipped"] for item in judged)
            names = [name for item in judged for name in item["names"]]
            seconds = _suite_seconds(parts)
            peak = max((part["peak"] for part in parts if part["peak"] is not None), default=None)
            aggregate = max((part["agg"] for part in parts if part["agg"] is not None), default=None)
            single = len(stems) == 1
            code = parts[0]["code"] if single and parts else (0 if ok else next((p["code"] or 1 for p in parts if p["code"]), 1))
            why = "未全部执行" if not complete else "；".join(sorted({item["why"] for item in judged if item["why"]}))
            print(f"[{'通过' if ok else '失败'}] {label}：共 {total}，失败 {bad}，跳过 {skipped}，"
                  f"退出码 {code}，用时 {_minutes(seconds)}"
                  + (f"，内存峰值 {peak} MB" if peak is not None else "")
                  + ("" if single else f"（受控分 {len(parts)}/{len(stems)} 批执行）"))
            for part, item in zip(parts, judged):
                where = label if single else f"{label} [{part['stem']}]"
                if part["reason"]:
                    print(f"[失败] {where}：{part['reason']}，已整树终止——疑似失控测试，本次没跑完，下面的计数不可信")
                    if is_node and "单步时限" in part["reason"]:
                        candidates = [arg for step in node_steps if step[3] == part["stem"]
                                      for arg in step[2] if arg.startswith("tests/") and arg.endswith(".test.cjs")]
                        if candidates:
                            print(f"    超时步骤候选文件（未完成的报告器不能进一步定位）：{'、'.join(candidates)}")
                if item["bad"] == 0 and not item["ok"]:
                    head = ("测试进程以非零退出，但没有解析到失败用例。" if item["why"] == "nonzero-exit"
                            else f"没有可信的测试汇总（{item['why']}），不能判为通过。")
                    print(f"    {where}：{head}末尾输出：")
                    print("    " + "\n    ".join(decode_output(part["log"].read_bytes()).rstrip().splitlines()[-15:]))
            for name in names[:MAX_FAILURE_NAMES]:
                print(f"    - {name}")
            if len(names) > MAX_FAILURE_NAMES:
                print(f"    …另有 {len(names) - MAX_FAILURE_NAMES} 个，见 {parts[0]['log']}")
            failed_files = _failed_files(is_node, per_file_node, judged, parts, node_steps, junit_path, python_files)
            if failed_files:
                shown = "，".join(f"{item['file']}（{item['failures']} 条）" for item in failed_files[:MAX_FAILURE_NAMES])
                extra = len(failed_files) - MAX_FAILURE_NAMES
                print(f"    失败所在文件：{shown}" + (f" …另有 {extra} 个" if extra > 0 else ""))
                located = sum(item["failures"] for item in failed_files)
                if located < bad:
                    # 按文件数出的比套件行的失败数少：差的那几条没能按文件定位（原因不止一种，这里不猜），用例名在上面
                    print(f"    （按文件共数出 {located} 条，套件行是 {bad} 条：差的 {bad - located} 条没能按文件定位，用例名见上）")
            elif names and failed_files is None:
                print("    未能把失败定位到文件（目标 Node 不支持 junit 报告器、junit 里不带文件路径，或输出解析不了），"
                      "按上面的用例名到 tests/ 里找")
            if is_node and args.profile:
                ranking = sorted((entry for part in parts
                                  for entry in parse_tap_top_durations(decode_output(part["log"].read_bytes()))),
                                 key=lambda entry: entry[0], reverse=True)
                report["profile"]["node"] = [{"ms": ms, "name": name} for ms, name, _failed in ranking[:15]]
            report["suites"].append({
                "name": label, "ok": ok, "complete": complete, "why": why,
                "batches_planned": len(stems), "batches_executed": len(parts),
                "tests": total, "failures": bad, "runtime_skips": skipped,
                "failed_names": names[:MAX_FAILURE_NAMES], "failed_files": failed_files,
                "seconds": round(seconds, 3),
                "exit_code": code, "peak_single_rss_mb": peak, "peak_aggregate_rss_mb": aggregate,
                "terminated": [part["reason"] for part in parts if part["reason"]],
                "logs": [str(part["log"]) for part in parts],
            })

        timed = []   # 各片计时合并：[用例 id, 毫秒]；--profile 取排行，--write-timings 按文件求和
        known_modules = {Path(name).stem for name in python_files}
        for profile_file in sorted(work_dir.glob("python-profile*.json")):
            try:
                loaded = json.loads(profile_file.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if isinstance(loaded, list):
                # 有的用例会在子进程里再跑一遍 unittest（夹具模块）：子进程继承了计时环境变量，也写出自己的计时文件。
                # 只认本次分片清单里的模块，夹具模块的计时不进排行也不进耗时表
                timed.extend(item for item in loaded if isinstance(item, list) and len(item) == 2
                             and isinstance(item[0], str) and item[0].split(".")[0] in known_modules
                             and not isinstance(item[1], bool) and isinstance(item[1], (int, float)))
        timed.sort(key=lambda item: item[1], reverse=True)
        if args.profile:
            print("[耗时·最慢测试]")
            for item in report["profile"]["node"][:10]:
                print(f"    {item['ms'] / 1000.0:7.2f}s  node    {item['name']}")
            report["profile"]["python"] = [{"ms": ms, "name": name} for name, ms in timed[:15]]
            for name, ms in timed[:10]:
                print(f"    {ms / 1000.0:7.2f}s  python  {name}")

        # 运行后复核快照：测试期间工作树被改过，这次结果就不能当作当前候选的凭证
        stale = False
        if report["fingerprint_pre"] is not None:
            take_snapshot("final")
            report["fingerprint_post"] = chain.get("final")
            stale = report["fingerprint_post"] != report["fingerprint_pre"]
            if stale:
                stale_at = "tests"
                print("[失败] 检查期间工作树发生了变化（运行前后的指纹不一致），本次结果作废，不能作为提交凭证")
        report["complete"] = all(suite["complete"] for suite in report["suites"]) and not stale
        report["full_required_reasons"] = requirements
        if not clean:
            report["verdict"] = "FAILED"   # 已选的测试失败就是失败：不藏进 FULL_REQUIRED 或 STALE
            report["failure_stage"] = "tests"
        elif stale or (new_policy and evidence_invalid):
            # 旧模式的作废照旧是 FAILED；新模式单列 STALE：不是测试红，是这份结果不能当证据
            report["verdict"] = "STALE" if new_policy else "FAILED"
            report["failure_stage"] = "snapshot"
        elif args.dev:
            # --dev 永远不签 FULL_PASS：签不了 DEV_PASS（有阻塞项或风险高于 L2）就是 FULL_REQUIRED
            report["verdict"] = "FULL_REQUIRED" if requirements else "DEV_PASS"
        elif scoped_gate:
            # 快车道 scoped 通过：只对「可信 anchor → 本候选的累计闭包 + cohort 点名的定向选集」有效，
            # 绝不是 FULL_PASS，也不进全量复用库、不产 anchor（局部门禁不能递归生成新全量基线）
            report["verdict"] = "SCOPED_GATE_PASS"
        elif args.gate:
            report["verdict"] = "GATE_PASS"
        else:
            report["verdict"] = "CHANGED_PASS" if effective == "changed" else "FULL_PASS"
        # --baseline：只比较失败名单，不改结论（有失败仍是非零）
        if baseline is not None:
            report["baseline_diff"] = _report_baseline(baseline, report["suites"], args.baseline)
        # --rerun-failed：对定位到的失败文件各再跑一次，分清偶发与稳定；结论与退出码不变
        if args.rerun_failed and not clean:
            report["rerun"] = _rerun_failed_files(args, popen, work_dir, report, budget, deadline, python_files)
        if args.write_timings:
            _write_timings_table(timed, report)
        if report["verdict"] == "FULL_PASS":
            print(f"[结果] FULL PASS · run-id={run_id}")
        elif report["verdict"] == "CHANGED_PASS":
            print(f"[结果] CHANGED PASS（非全量：只验证了选中的测试）· run-id={run_id}")
        elif report["verdict"] == "DEV_PASS":
            print(f"[结果] DEV PASS（只验证了选中的测试：Node {report['selected']['node']}、"
                  f"Python {report['selected']['python']}；不是全量通过，不是合并证据）· run-id={run_id}")
        elif report["verdict"] == "SCOPED_GATE_PASS":
            fast = (report.get("gate") or {}).get("fast_gate") or {}
            cohort = fast.get("cohort") or {}
            print(f"[结果] SCOPED GATE PASS（快车道局部签发：仅对可信 anchor→本候选的累计闭包与 cohort "
                  f"{cohort.get('dependency_groups')} 的选集有效；不是全量通过，不是 FULL_PASS，不进全量复用库）· run-id={run_id}")
        elif report["verdict"] == "GATE_PASS":
            closing = [item for item in report["gate"]["fast_gate"]["reasons"] if not item.startswith("fast_gate_disabled:")]
            print(f"[结果] GATE PASS（经完整检查：全量发现、全部预检；快车道影子："
                  f"{'具备' if not closing else '不具备'}资格）· run-id={run_id}")
        elif report["verdict"] == "FULL_REQUIRED":
            why = requirements[0]["reason"] if requirements else "覆盖面证明不了"
            print(f"[结果] FULL_REQUIRED（{why}）· run-id={run_id}")
            print("[全量] --dev 给不出这份改动的合并证据：全量门禁（--gate 或 --full --fresh）只用于发版与排障，提交/合并前不跑（2026-12-11 口径）；--dev 不运行全量")
        elif report["verdict"] == "STALE":
            why = "检查期间工作树被修改，结果作废" if stale else "取不到工作树指纹，结果不能作为证据"
            print(f"[结果] STALE（{why}）· run-id={run_id}")
        else:
            why = "检查期间工作树被修改" if stale else "；".join(s["why"] for s in report["suites"] if not s["ok"])
            print(f"[结果] FAILED（{why}）· run-id={run_id}")
        if report["rerun"] is not None:
            entries = report["rerun"]["node"] + report["rerun"]["python"]
            flaky = sum(1 for item in entries if item["rerun_ok"] is True)
            still = sum(1 for item in entries if item["rerun_ok"] is False)
            unrun = sum(1 for item in entries if item["rerun_ok"] is None)
            print(f"[复跑] {flaky} 个文件复跑通过（偶发），{still} 个仍红，{unrun} 个没跑成"
                  + (f"；{report['rerun']['note']}" if report["rerun"]["note"] else "")
                  + "；结论以上面这一行为准，偶发转绿的也照常披露")
        print(f"[证据] 日志目录 {work_dir}" + (f" · JSON 报告 {report_path}" if report_path is not None else ""))
        summary = {"FULL_PASS": "全部通过", "CHANGED_PASS": "选测通过（非全量）", "DEV_PASS": "定向通过（非全量）",
                   "GATE_PASS": "门禁通过（经完整检查）", "SCOPED_GATE_PASS": "快车道局部签发（非全量）",
                   "FULL_REQUIRED": "定向子集通过，仍需完整验证",
                   "STALE": "结果作废"}.get(report["verdict"], "有失败")
        print(f"{summary}，总用时 {_minutes(_monotonic() - exec_began)}")
        if report["verdict"] == "FAILED":
            code = 1
        elif report["verdict"] == "STALE":
            code = STALE_EXIT
        elif report["verdict"] == "FULL_REQUIRED":
            code = FULL_REQUIRED_EXIT
        else:
            code = 0
        return finish(code)
    finally:
        _EXTRA_CHILD_ENV.pop("ZUSAGE_PY_PROFILE_OUT", None)
        if work_dir is not None:
            shutil.rmtree(work_dir / USERSCRIPT_DIR, ignore_errors=True)
            if not keep_logs:
                shutil.rmtree(work_dir, ignore_errors=True)
        for lock in heavies:
            lock.release()


if __name__ == "__main__":
    # Windows 上 stdout 接管道时按区域代码页编码：汇总里的中文（失败明细、路径）在 cp1252 管道上一句就
    # UnicodeEncodeError。保留调用方的编码，只把编不了的字符转义
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")
    sys.exit(main())
