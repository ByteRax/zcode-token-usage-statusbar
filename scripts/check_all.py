#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""一键检查：语法检查、构建与副本一致性、Node 与 Python 两套测试，一条命令跑完并汇总。

对应 AGENTS.md §6 的基础命令。默认（以及 --full）总是无缓存真实跑完整预检 + 全部 Node + 全部 Python；
迭代期间可用 --changed [--base <ref>] 自动保守选测（未知/共享/超阈值自动回退全量），用 --plan 只读预览计划。
它只汇总结果，不替人判断新增失败与既有环境红灯（见 docs/rules/tests.md §3）。
契约见 specs/dev-loop-speed.md。


退出码：0 通过；1 有失败；2 用法错误；3 --guard 下被看门狗终止；4 BLOCKED（跨 worktree 互斥锁没拿到，既不是通过也不是测试失败）。
只有完整检查的 FULL_PASS 是全量通过——--quick 与 --changed 的 NO_CHANGES／DOCS_ONLY／CHANGED PASS 都不是，机器可读的结论以
--report-json 的 verdict 为准。完整与选测检查前后各取一次工作树指纹，两次不一致即判失败（检查期间工作树被改过，结果不能当凭证）。
同一 Git common-dir 下的全部 worktree 共用一把重型检查互斥锁（--lock-timeout，默认 600 秒；没有绕过锁的环境变量），
--quick／--plan／--list／--guard 不拿锁。

油猴脚本产物不入库：这里按当前源码构建到临时目录，对构建结果
做语法检查，再跑一次只读 --check；仓库根不留 .user.js。

用法：
  python3 -B scripts/check_all.py                          # 完整检查（默认 = --full，无 PASS 缓存）
  python3 -B scripts/check_all.py --changed [--base REF]   # 按变更自动保守选测（不确定即回退全量）
  python3 -B scripts/check_all.py --plan [--base REF]      # 只读输出选测计划与理由，不跑测试、不写仓库、不加锁
  python3 -B scripts/check_all.py --quick                  # 只跑语法检查与一致性检查（不是行为回归）
  python3 -B scripts/check_all.py --list                   # 只列出要跑的命令（不起子进程、不建目录）
  python3 -B scripts/check_all.py --profile                # 输出预检逐步耗时与慢测排行
  python3 -B scripts/check_all.py --jobs N --run-timeout S --report-json PATH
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
import subprocess
import sys
import tempfile
import time
import uuid
from collections import deque
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SYNTAX_TARGETS = ("overlay.js", "inject-main.cjs", "quota-client.cjs", "model-puller.cjs", "sysmon-client.cjs", "pet-library.cjs", "fastfetch-manager.cjs",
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
DEFAULT_LOCK_TIMEOUT_S = 600.0   # 跨 worktree 重型检查互斥锁的等待上限（10 分钟；0 表示占用即阻塞）
NODE_CMDLINE_SOFT_LIMIT = 20000  # Node 测试文件清单超过这个命令行长度就受控分批（Windows CreateProcess 上限 32767）
GUARD_EXIT = 3               # --guard 下被看门狗终止的退出码
BLOCKED_EXIT = 4             # 重型检查互斥锁拿不到（占用超时 / 平台不支持）：既不是通过也不是测试失败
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
# 经标准 unittest.main 加载指定模块；--profile 时换用计时 result（只记录每个用例的耗时，不改判定）。
_PY_RUNNER = r'''
import atexit, json, os, sys, time, unittest
sys.path.insert(0, os.path.abspath("tests"))
names = [os.path.basename(arg.replace("\\", "/"))[:-3] for arg in sys.argv[1:]]
profile_out = os.environ.get("ZUSAGE_PY_PROFILE_OUT")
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
_EXTRA_CHILD_ENV = {}   # 仅 --profile 时放入计时结果路径；子进程环境的其余键一律来自 os.environ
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


def consistency_commands(base_ref=None):
    """构建与副本一致性。六个 build_*.py 的构建校验由 sync_plugin.py --check 在进程内各跑一次（同一个
    main(["--check"])），它同时核对根文件、6 处分发清单与全部插件副本；失败时点名是哪个构建器，这里据此
    给出独立的失败名。standalone 的 build_*.py --check 原始 CLI 不变。base_ref 只透传给 VERSION 顺延检查。"""
    py = sys.executable
    return [
        ("一致性", "sync_plugin.py --check", [py, "-B", "sync_plugin.py", "--check"], "sync_plugin"),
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


def quick_stages(node, out_dir, base_ref=None):
    """预检 DAG：先语法，再构建/副本一致性，最后油猴脚本（构建 → 两份语法 → 只读核对）。
    每个内层列表是一个阶段，阶段内步骤只读且互不依赖、可有界并行；任一步失败就不再启动新步骤。"""
    userscripts = userscript_commands(node, out_dir)
    return [syntax_commands(node), consistency_commands(base_ref), userscripts[:1], userscripts[1:3], userscripts[3:4]]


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
    # 前三个是 overlay-pill-theme.test.cjs 按顶层用例机械拆出来的（原单文件约 200 秒串行，是全量的关键路径）
    "tests/overlay-pill-theme-compact-speed-slot.test.cjs",
    "tests/overlay-pill-theme-speed-slot.test.cjs",
    "tests/overlay-pill-theme.test.cjs",
    "tests/fastfetch-e2e.test.cjs",
    "tests/pet-store.test.cjs",
    "tests/pet-service.test.cjs",
    "tests/usage-detail-e2e.test.cjs",
)


def order_node_files_lpt(rel_files):
    rank = {name: i for i, name in enumerate(_SLOW_NODE_PRIORITY)}
    return sorted(rel_files, key=lambda name: (0, rank[name]) if name in rank else (1, name))


def test_commands(node, node_files=None, python_files=None, jobs=None, concurrency_flag=True, lpt=False):
    """实际执行用的测试命令，每个元素是 (类别, 名字, 命令, 步骤 id)。

    node_files / python_files 缺省为全量（兼容旧调用）。选测时只传选中的文件（仓库相对路径），
    允许某一语言为空列表（此时不生成该语言命令）。
    目标 Node 支持 --test-concurrency 且命令行不超长：单个 node --test 运行器 + 显式有界并发；
    否则每个文件一个受控的 node --test 进程，由本脚本按 jobs 限流（能力降级在输出里明示）。"""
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
            if jobs is not None:
                cmd.insert(2, f"--test-concurrency={jobs}")
            steps.append(("测试", "node --test", cmd + batches[0], "node-test"))
        else:
            for index, name in enumerate(name for batch in batches for name in batch):
                steps.append(("测试", f"node --test {name}", [node, "--test", "--test-reporter=tap", name],
                              f"node-test-{index + 1:03d}"))
    if python_files is None:
        steps.append(("测试", "python -m unittest",
                      [sys.executable, "-B", "-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"],
                      "python-test"))
    elif py_files:
        steps.append(("测试", "python -m unittest", [sys.executable, "-B", "-c", _PY_RUNNER, *py_files], "python-test"))
    if per_file and steps and steps[-1][3] == "python-test":
        # 逐文件受控模式：Python 运行器排到队首占住一个并发名额，Node 的同时数才守得住 jobs 上限（见 main 的 limit）
        steps.insert(0, steps.pop())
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


def _run_stage(steps, limit, popen, log_dir, mem_mb=WATCH_DEFAULT_MB, deadline=0, stop_on_fail=True):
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
                running.append((index, name, stem, proc, handle, log, note, _monotonic()))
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
                stopped_all.update(stopped)
                for proc, mega in fattest.items():
                    peak[proc] = max(peak.get(proc, 0), mega)
                for proc, agg in agg_now.items():
                    agg_peak[proc] = max(agg_peak.get(proc, 0), agg)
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
                if reason == "超过时限" or (stop_on_fail and proc.returncode != 0):
                    halt = True
            running = alive
    except BaseException:
        _sweep(running, jobs)   # Ctrl-C 之外的中断到不了子进程：整树收干净再把异常抛出去
        raise
    finally:
        for job in jobs.values():
            job.terminate_and_close()
    return records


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
    parser.add_argument("--full", action="store_true", help="显式跑完整检查（与缺省等价；总是真实执行，没有 PASS 缓存）")
    parser.add_argument("--quick", action="store_true", help="只跑语法检查与一致性检查（不是行为回归）")
    parser.add_argument("--changed", action="store_true", help="按变更自动保守选测；不确定就回退全量并打印原因")
    parser.add_argument("--plan", action="store_true", help="只读输出选测计划与理由：不跑测试、不写仓库、不加锁")
    parser.add_argument("--base", default=None, help="配合 --changed/--plan：基线 ref（缺省 refs/remotes/fork/main，不自动 fetch）")
    parser.add_argument("--list", action="store_true", help="只列出要跑的命令（不起子进程、不建目录）")
    parser.add_argument("--profile", action="store_true", help="输出预检逐步耗时与最慢测试排行（不改变执行范围与判定）")
    parser.add_argument("--allow-live", action="store_true",
                        help="调试口 9229 在听时也跑真机几何套件（缺省摘掉：它们会连上正在运行的 ZCode 并改它的视口）")
    parser.add_argument("--jobs", type=_positive_int, default=None, help="Node 测试文件并发数（正整数，仍受机器安全上限约束）")
    parser.add_argument("--report-json", default=None, help="原子写出结构化 JSON 报告到该路径（拒绝覆盖仓库已跟踪文件）")
    parser.add_argument("--node", default="node", help="Node 可执行文件，默认 node")
    parser.add_argument("--mem-mb", type=_positive_int, default=WATCH_DEFAULT_MB,
                        help="看门狗：单个进程常驻内存上限（MB，正整数），默认 2048；超过即整树终止")
    parser.add_argument("--timeout", type=_non_negative_float, default=0,
                        help="只配合 --guard：命令超过这么多秒即整树终止（0 表示不限），默认不限")
    parser.add_argument("--run-timeout", type=_non_negative_float, default=DEFAULT_RUN_TIMEOUT_S,
                        help="普通检查的整体超时秒数，monotonic 计时，不含等锁（默认 1200；0 表示不限）")
    parser.add_argument("--lock-timeout", type=_non_negative_float, default=DEFAULT_LOCK_TIMEOUT_S,
                        help="完整/选测检查等待跨 worktree 互斥锁的上限秒数（默认 600；0 表示占用即阻塞）")
    return parser.parse_args(argv)


def _validate_args(args):
    modes = [name for name, on in (("--full", args.full), ("--quick", args.quick),
                                   ("--changed", args.changed), ("--plan", args.plan)) if on]
    if len(modes) > 1:
        return f"{' 与 '.join(modes)} 不能同时使用"
    if args.list and (args.changed or args.plan):
        return "--changed / --plan 不能与 --list 同用：预览变更计划请直接用 --plan"
    if args.base is not None and not (args.changed or args.plan):
        return "--base 只配合 --changed 或 --plan 使用"
    return None


def _tracked_repo_files():
    """git ls-files 的全部跟踪文件（NUL 分隔）；git 异常时返回 None，调用方 fail-closed。"""
    code, out, _ = _impact._git_run(ROOT, ["ls-files", "-z"])
    if code != 0:
        return None
    return [name for name in decode_output(out).split("\0") if name]


def _validate_report_path(report_path):
    """报告可以写到任何位置，唯独不能覆盖仓库里已跟踪的文件。返回 (绝对路径, 错误或 None)。
    macOS 默认 APFS 与 Windows NTFS 的文件名比较不区分大小写：`--report-json readme.md` 会真的
    盖掉 `README.md`，所以比较一律按 casefold 做（大小写敏感文件系统上误拒一次是可接受的代价）；
    git 拿不到跟踪集时宁可拒写，也不给覆写开口子。"""
    target = Path(report_path).expanduser().resolve()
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


def _plan(base_ref):
    return _impact.plan_impact(ROOT, base_ref=base_ref)


def _snapshot():
    return _impact.snapshot_fingerprint(ROOT)


def _probe_node(node):
    """目标 Node 是否支持 --test-concurrency（顺带取版本号）。旧版 Node 对未知选项报 bad option、退出码 9。"""
    try:
        proc = subprocess.run([node, "--test-concurrency=1", "--version"], cwd=str(ROOT), stdin=subprocess.DEVNULL,
                              capture_output=True, env=child_env(), timeout=15, creationflags=_NO_WINDOW)
    except (OSError, subprocess.TimeoutExpired):
        return False, ""
    return proc.returncode == 0, decode_output(proc.stdout or b"").strip()


def _acquire_heavy_lock(mode, wait_s):
    """完整/选测检查的跨 worktree 互斥锁（同一个 Git common-dir 下只允许一个重型检查）。"""
    lock_path = _runtime.default_lock_path(ROOT)

    def on_wait(waited, owner):
        who = (f"pid={owner.get('pid')} worktree={owner.get('worktree_name')} mode={owner.get('mode')}"
               if owner else "持锁者信息不可读")
        print(f"[等锁] 另一个重型检查正在运行（{who}），已等待 {waited:.0f} 秒", flush=True)

    lock = _runtime.HeavyRunLock(lock_path, timeout_s=wait_s, owner_meta={"mode": mode, "worktree_name": ROOT.name},
                                 on_wait=on_wait)
    lock.acquire()
    return lock


def _builder_failure_name(step_id, output):
    """sync_plugin.py --check 在进程内跑六个构建器：把失败归到具体构建器名下，诊断不混在一条里。"""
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

    began = _monotonic()
    run_id = f"{time.strftime('%Y%m%dT%H%M%S')}-{uuid.uuid4().hex[:8]}"
    requested = "plan" if args.plan else "changed" if args.changed else "quick" if args.quick else "full"
    budget = _runtime.compute_safe_jobs(requested=args.jobs)

    if args.plan:   # 纯只读：不建临时目录、不起构建/测试、不拿锁
        plan = _plan(args.base)
        print(_impact.format_plan_summary(plan))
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
        "worktree": ROOT.name,
        "head_sha": None,
        "base_sha": None,
        "selection": None,
        "skipped_live_suites": [],
        "discovered": {"node": 0, "python": 0},
        "selected": {"node": 0, "python": 0},
        "steps": [],
        "suites": [],
        "profile": {"quick": [], "node": [], "python": []},
        "resources": {
            "jobs": budget["jobs"], "jobs_hard_cap": budget["hard_cap"], "jobs_recommended": budget["recommended"],
            "jobs_clamped": budget["clamped"], "cpu_available": budget["cpu_available"], "cpu_source": budget["cpu_source"],
            "ram_available_mb": budget["ram_available_mb"], "ram_source": budget["ram_source"],
            "node_version": None, "node_concurrency_flag": None, "python_jobs": 1,
            "lock_waited_seconds": 0.0, "lock_file": None, "watchdog": None, "degraded": [],
        },
        "platform": platform.platform(),
        "python_version": platform.python_version(),
        "locale": locale.getpreferredencoding(False),
        "timezone": time.strftime("%z"),
        "run_timeout_seconds": args.run_timeout,
        "fingerprint_pre": None,
        "fingerprint_post": None,
        "total_seconds": 0.0,
    }
    exec_began = began
    all_records = []   # 预检与测试的全部步骤记录：收尾时统一归并降级说明（--quick 等短路路径也要上报）
    snapshot_notes = []   # 取不到指纹这类如实上报的注意事项：定义在 finish 之前，NO_CHANGES 等短路路径也能收尾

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
        if report_path is not None:
            try:
                _write_json_atomic(report_path, report)
            except OSError as exc:
                print(f"[报告] JSON 报告没能写出（{exc}），结论以上面的终端输出为准", file=sys.stderr)
        return code

    # 选测计划（只读）。NO_CHANGES 不运行任何测试、也不签发通过；纯文档改动只做预检；不确定就回退全量并打印原因。
    plan = None
    effective = requested
    if args.changed:
        plan = _plan(args.base)
        report["selection"] = {key: plan[key] for key in (
            "decision", "fallback_reason", "base_ref", "base_sha", "merge_base", "head_sha",
            "matched_rules", "dependency_groups", "required_quick_ids", "changed_files")}
        report["base_sha"], report["head_sha"] = plan["base_sha"], plan["head_sha"]
        print(_impact.format_plan_summary(plan))
        if plan["decision"] == "NO_CHANGES":
            report.update(effective_mode="no_changes", complete=True, verdict="NO_CHANGES")
            print("[结果] NO_CHANGES（工作树与基线之间没有差异，未运行任何测试；这不是通过）")
            return finish(0)
        effective = {"DOCS_ONLY": "docs_only", "CHANGED": "changed"}.get(plan["decision"], "full")
        if plan["decision"] == "FULL_FALLBACK":
            print(f"[范围] 选测无法确定覆盖面，按完整检查执行：{plan['fallback_reason']}")
    report["effective_mode"] = effective
    if effective == "full":
        print("[计划] FULL（完整检查）")
    elif effective == "quick":
        print("[计划] QUICK（只做预检，不是行为回归）")

    heavy = None
    if effective in ("full", "changed"):
        try:
            heavy = _acquire_heavy_lock(effective, args.lock_timeout)
            report["resources"]["lock_waited_seconds"] = round(heavy.waited_seconds, 3)
            report["resources"]["lock_file"] = heavy.lock_path.name
        except _runtime.LockError as exc:
            print(f"[阻塞] 拿不到跨 worktree 重型检查互斥锁：{exc}", file=sys.stderr)
            report.update(effective_mode="blocked", verdict="BLOCKED")
            print(f"[结果] BLOCKED（互斥锁：{exc}）")
            return finish(BLOCKED_EXIT)
    # 等锁时间不计入执行时限：执行超时从拿到锁之后起算
    exec_began = _monotonic()
    deadline = exec_began + args.run_timeout if args.run_timeout else 0
    work_dir = Path(_mkdtemp_bounded("zusage-check-"))   # 前缀是 CI 失败产物上传路径的契约，不要改
    keep_logs = False
    try:
        if effective in ("full", "changed"):
            before = _snapshot()
            report["fingerprint_pre"] = before.get("digest")
            report["head_sha"] = report["head_sha"] or before.get("head_sha")
            if not before.get("ok"):
                # 取不到指纹就没有「检查期间工作树没被改过」的凭证：如实说出去并记为降级，不悄悄跳过
                snapshot_notes.append(f"取不到工作树指纹（{before.get('error')}），无法检测检查期间工作树是否被改过")
                print(f"[注意] {snapshot_notes[-1]}")

        # 预检 DAG：先语法，再构建/副本一致性，最后油猴脚本；任一步失败就不再启动新步骤、不进测试
        stages = quick_stages(args.node, work_dir / USERSCRIPT_DIR, args.base)
        quick_records = []
        for stage in stages:
            got = _run_stage(stage, QUICK_MAX_PARALLEL, popen, work_dir, args.mem_mb, deadline, stop_on_fail=True)
            fresh = [record for record in got if record is not None]
            quick_records.extend(fresh)
            all_records.extend(fresh)
            if any(record["code"] != 0 or record["reason"] is not None for record in quick_records):
                break
        report["steps"] = [{
            "id": record["stem"], "name": record["name"], "exit_code": record["code"],
            "seconds": round(record["seconds"], 3), "terminated": record["reason"], "log": str(record["log"]),
            "degraded": record["note"],
        } for record in quick_records]
        failed = [record for record in quick_records if record["code"] != 0 or record["reason"] is not None]
        if failed:
            for number, record in enumerate(failed):
                output = record["output"] if record["output"] is not None else decode_output(record["log"].read_bytes())
                shown = _builder_failure_name(record["stem"], output) or record["name"]
                print(f"[失败] {shown}" + ("（后面的检查没有跑）" if number == 0 else ""))
                print(output.rstrip()[-2000:])
            report["verdict"] = "FAILED"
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

        if effective in ("quick", "docs_only"):
            if effective == "quick":
                report.update(complete=True, verdict="QUICK_PASS")
                print("[结果] QUICK PASS（只是预检，不是行为回归）")
            else:
                report.update(complete=True, verdict="DOCS_ONLY")
                print("[结果] DOCS_ONLY（纯文档改动，只跑了预检；不是全量通过）")
            print(f"全部通过，用时 {_minutes(_monotonic() - exec_began)}")
            return finish(0)

        # 测试范围：全量 = 与旧版完全相同的发现集合；选测 = 计划选中的文件
        discovered_python = _impact.discover_test_files(ROOT)[1]
        discovered_node = relative_test_paths(node_test_files())
        node_files, python_files = ((plan["selected_node_files"], plan["selected_python_files"])
                                    if effective == "changed" else (None, None))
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
        if args.profile and python_files is None:
            # 全量的 --profile 也要 Python 慢测排行：计时只被 _PY_RUNNER 写出（discover 不写），
            # 传入与 discover 完全相同的发现集合，执行范围与判定不变
            python_files = discovered_python
        steps = test_commands(args.node, node_files, python_files, budget["jobs"],
                              concurrency_flag=supports_flag, lpt=True)
        node_steps = [step for step in steps if step[3] != "python-test"]
        py_steps = [step for step in steps if step[3] == "python-test"]
        # 单个 node 运行器时两套并行启动；逐文件受控执行时总量守在安全并发内（Python 排队首也占一个名额）
        per_file_node = any(step[3].startswith("node-test-") for step in steps)
        limit = max(1, budget["jobs"] if per_file_node else len(steps))

        print(f"[资源] node jobs={budget['jobs']}（安全上限 {budget['hard_cap']}）· python=1 · CPU "
              f"{budget['cpu_available']}（{budget['cpu_source']}）· 可用内存 "
              + (f"{budget['ram_available_mb']} MB" if budget["ram_available_mb"] is not None else "未知")
              + f" · 等锁 {report['resources']['lock_waited_seconds']}s"
              + ("" if not per_file_node else
                 f" · Node 并发不受运行器控制：逐文件受控执行，最多同时 {budget['jobs']} 个"))
        if effective == "changed":
            print(f"[范围] Node 选中 {report['selected']['node']}/{report['discovered']['node']}、Python 选中 "
                  f"{report['selected']['python']}/{report['discovered']['python']}；未选中的测试没有执行，不计为通过")

        keep_logs = True
        print(f"两套测试并行运行中，日志目录：{work_dir}")
        if args.profile:
            _EXTRA_CHILD_ENV["ZUSAGE_PY_PROFILE_OUT"] = str(work_dir / "python-profile.json")
        try:
            records = _run_stage(steps, limit, popen, work_dir, args.mem_mb, deadline, stop_on_fail=False)
        finally:
            _EXTRA_CHILD_ENV.pop("ZUSAGE_PY_PROFILE_OUT", None)
        all_records.extend(record for record in records if record is not None)

        # 逐套汇总：Node 受控分批时把各批合并成一行并逐批点名失败；有批次没执行，这一套就不完整、不通过
        clean = True
        suite_specs = []
        if node_steps:
            suite_specs.append(("node --test", [step[3] for step in node_steps], True))
        if py_steps:
            suite_specs.append(("python -m unittest", ["python-test"], False))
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
                if item["bad"] == 0 and not item["ok"]:
                    head = ("测试进程以非零退出，但没有解析到失败用例。" if item["why"] == "nonzero-exit"
                            else f"没有可信的测试汇总（{item['why']}），不能判为通过。")
                    print(f"    {where}：{head}末尾输出：")
                    print("    " + "\n    ".join(decode_output(part["log"].read_bytes()).rstrip().splitlines()[-15:]))
            for name in names[:MAX_FAILURE_NAMES]:
                print(f"    - {name}")
            if len(names) > MAX_FAILURE_NAMES:
                print(f"    …另有 {len(names) - MAX_FAILURE_NAMES} 个，见 {parts[0]['log']}")
            if is_node and args.profile:
                ranking = sorted((entry for part in parts
                                  for entry in parse_tap_top_durations(decode_output(part["log"].read_bytes()))),
                                 key=lambda entry: entry[0], reverse=True)
                report["profile"]["node"] = [{"ms": ms, "name": name} for ms, name, _failed in ranking[:15]]
            report["suites"].append({
                "name": label, "ok": ok, "complete": complete, "why": why,
                "batches_planned": len(stems), "batches_executed": len(parts),
                "tests": total, "failures": bad, "runtime_skips": skipped,
                "failed_names": names[:MAX_FAILURE_NAMES], "seconds": round(seconds, 3),
                "exit_code": code, "peak_single_rss_mb": peak, "peak_aggregate_rss_mb": aggregate,
                "terminated": [part["reason"] for part in parts if part["reason"]],
                "logs": [str(part["log"]) for part in parts],
            })

        if args.profile:
            print("[耗时·最慢测试]")
            for item in report["profile"]["node"][:10]:
                print(f"    {item['ms'] / 1000.0:7.2f}s  node    {item['name']}")
            profile_file = work_dir / "python-profile.json"
            if profile_file.is_file():
                try:
                    timed = json.loads(profile_file.read_text(encoding="utf-8"))
                except ValueError:
                    timed = []
                timed.sort(key=lambda item: item[1], reverse=True)
                report["profile"]["python"] = [{"ms": ms, "name": name} for name, ms in timed[:15]]
                for name, ms in timed[:10]:
                    print(f"    {ms / 1000.0:7.2f}s  python  {name}")

        # 运行后复核快照：测试期间工作树被改过，这次结果就不能当作当前候选的凭证
        stale = False
        if report["fingerprint_pre"] is not None:
            report["fingerprint_post"] = _snapshot().get("digest")
            stale = report["fingerprint_post"] != report["fingerprint_pre"]
            if stale:
                print("[失败] 检查期间工作树发生了变化（运行前后的指纹不一致），本次结果作废，不能作为提交凭证")
        report["complete"] = all(suite["complete"] for suite in report["suites"]) and not stale
        if stale:
            report["verdict"] = "FAILED"
        elif clean:
            report["verdict"] = "CHANGED_PASS" if effective == "changed" else "FULL_PASS"
        else:
            report["verdict"] = "FAILED"
        if report["verdict"] == "FULL_PASS":
            print(f"[结果] FULL PASS · run-id={run_id}")
        elif report["verdict"] == "CHANGED_PASS":
            print(f"[结果] CHANGED PASS（非全量：只验证了选中的测试）· run-id={run_id}")
        else:
            why = "检查期间工作树被修改" if stale else "；".join(s["why"] for s in report["suites"] if not s["ok"])
            print(f"[结果] FAILED（{why}）· run-id={run_id}")
        print(f"[证据] 日志目录 {work_dir}" + (f" · JSON 报告 {report_path}" if report_path is not None else ""))
        summary = "全部通过" if report["verdict"] == "FULL_PASS" else (
            "选测通过（非全量）" if report["verdict"] == "CHANGED_PASS" else "有失败")
        print(f"{summary}，总用时 {_minutes(_monotonic() - exec_began)}")
        return finish(0 if clean and not stale else 1)
    finally:
        _EXTRA_CHILD_ENV.pop("ZUSAGE_PY_PROFILE_OUT", None)
        shutil.rmtree(work_dir / USERSCRIPT_DIR, ignore_errors=True)
        if not keep_logs:
            shutil.rmtree(work_dir, ignore_errors=True)
        if heavy is not None:
            heavy.release()


if __name__ == "__main__":
    # Windows 上 stdout 接管道时按区域代码页编码：汇总里的中文（失败明细、路径）在 cp1252 管道上一句就
    # UnicodeEncodeError。保留调用方的编码，只把编不了的字符转义
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")
    sys.exit(main())
