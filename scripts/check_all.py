#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""一键检查：语法检查、构建与副本一致性、Node 与 Python 两套测试，一条命令跑完并汇总。

对应 AGENTS.md §6 的基础命令。先跑语法检查，再跑构建与副本一致性（都快，失败即停），
然后两套测试并行跑。它只汇总结果，不替人判断新增失败与既有环境红灯（见 .zcode/rules/tests.md §3）。
契约见 specs/dev-loop-speed.md。

油猴脚本产物不入库（specs/mobile-userscript-build.md）：这里按当前源码构建到临时目录，对构建结果
做语法检查，再跑一次只读 --check；仓库根不留 .user.js。

用法：
  python3 -B scripts/check_all.py                     # 全部
  python3 -B scripts/check_all.py --quick             # 只跑语法检查与一致性检查
  python3 -B scripts/check_all.py --list              # 只列出要跑的命令
  python3 -B scripts/check_all.py --node <可执行文件>  # Windows 开发机用宿主自带的 Node
  python3 -B scripts/check_all.py --guard -- node --test tests/x.test.cjs
                                                      # 单条命令放进看门狗里跑（排查挂死 / 失控的测试文件）
"""
import argparse
import glob
import locale
import math
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SYNTAX_TARGETS = ("overlay.js", "inject-main.cjs", "quota-client.cjs", "model-puller.cjs", "sysmon-client.cjs", "pet-library.cjs", "fastfetch-manager.cjs")
USERSCRIPTS = ("zusage-mobile.user.js", "zusage-mobile.debug.user.js")
USERSCRIPT_SCRIPT = "scripts/build_mobile_userscript.py"
USERSCRIPT_DIR = "userscripts"   # 工作目录下的构建子目录，快检查结束即删
MAX_FAILURE_NAMES = 20
WATCH_INTERVAL = 0.25        # 看门狗采样间隔（秒）
WATCH_DEFAULT_MB = 2048      # 单个进程常驻内存上限：单个测试进程正常在几百 MB 以内，失控的测试以 GB/秒计地涨
GUARD_EXIT = 3               # --guard 下被看门狗终止的退出码
_NO_WINDOW = 0x08000000 if os.name == "nt" else 0   # CREATE_NO_WINDOW：父进程没有控制台时子进程不闪黑框
_TAP_COUNT = re.compile(r"^# (tests|pass|fail|skipped) (\d+)", re.M)
_TAP_RESULT = re.compile(r"^( *)(not )?ok \d+ - (.*)$", re.M)
_UT_RAN = re.compile(r"^Ran (\d+) tests? in", re.M)
_UT_BAD = re.compile(r"^(FAIL|ERROR): (\S+) \((\S+)\)", re.M)
_UT_END = re.compile(r"^(OK|FAILED)( \(.*\))?\s*$", re.M)
_UT_SKIPPED = re.compile(r"skipped=(\d+)")
_PS_ROW = re.compile(r"^\s*(\d+)\s+(\d+)\s+(\d+)\s*(.*?)\s*$")
_sleep = time.sleep


def child_env():
    """子进程环境。--node 指向宿主的 Electron（ZCode.exe）时必须带 ELECTRON_RUN_AS_NODE=1：缺了它
    Electron 以客户端身份启动，--check 落空；对正式 Node 与 Python 子进程无影响。"""
    return dict(os.environ, ELECTRON_RUN_AS_NODE="1")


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
    return [("语法", "node --check " + name, [node, "--check", name], name)
            for name in SYNTAX_TARGETS if (ROOT / name).is_file()]


def consistency_commands():
    py = sys.executable
    return [("一致性", "build_overlay.py --check", [py, "-B", "scripts/build_overlay.py", "--check"], "build_overlay"),
            ("一致性", "build_quota.py --check", [py, "-B", "scripts/build_quota.py", "--check"], "build_quota"),
            ("一致性", "build_puller.py --check", [py, "-B", "scripts/build_puller.py", "--check"], "build_puller"),
            ("一致性", "build_sysmon.py --check", [py, "-B", "scripts/build_sysmon.py", "--check"], "build_sysmon"),
            ("一致性", "build_pet.py --check", [py, "-B", "scripts/build_pet.py", "--check"], "build_pet"),
            ("一致性", "sync_plugin.py --check", [py, "-B", "sync_plugin.py", "--check"], "sync_plugin"),
            # UI 一致性静态棘轮（specs/ui-design-system.md §7）：只读，对照 scripts/ui_consistency_baseline.json
            ("一致性", "check_ui_consistency.py --check", [py, "-B", "scripts/check_ui_consistency.py", "--check"], "check_ui_consistency"),
            # UI Lab 同源校验（specs/ui-design-system.md §13）：重新生成 docs/ui/ui-lab.html 并与仓库里的逐字节比较
            ("一致性", "ui_lab_build.py --check", [py, "-B", "scripts/ui_lab_build.py", "--check"], "ui_lab_build")]


def userscript_commands(node, out_dir):
    """油猴脚本三步：构建到 out_dir → 对两份构建结果做语法检查 → 只读 --check 核对磁盘产物与当前源码
    逐字节一致。out_dir 在 --list 里是占位串，不起子进程也不建目录。"""
    py = sys.executable
    script = Path(USERSCRIPT_SCRIPT).name
    out = str(out_dir)
    steps = [("油猴脚本", f"{script} --out-dir {out}",
              [py, "-B", USERSCRIPT_SCRIPT, "--out-dir", out], "build_mobile_userscript")]
    for name in USERSCRIPTS:
        steps.append(("语法", f"node --check {name}", [node, "--check", str(Path(out_dir) / name)], "node-check-" + name))
    steps.append(("一致性", f"{script} --check --out-dir {out}",
                  [py, "-B", USERSCRIPT_SCRIPT, "--check", "--out-dir", out], "build_mobile_userscript_check"))
    return steps


def node_test_files(root=ROOT):
    # glob.escape：仓库路径里的 [ 会被当成字符类
    files = sorted(glob.glob(os.path.join(glob.escape(str(root)), "tests", "*.test.cjs")))
    if not files:
        raise FileNotFoundError(f"{root / 'tests'} 下没有 *.test.cjs")
    return files


def test_commands(node):
    # 测试文件通配由脚本展开，不依赖 shell（Windows PowerShell 不展开通配）
    return [("测试", "node --test", [node, "--test", "--test-reporter=tap", *node_test_files()], "node-test"),
            ("测试", "python -m unittest",
             [sys.executable, "-B", "-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"], "python-test")]


def parse_tap(text):
    """返回 (总数, 失败数, 跳过数, 失败用例名)。
    Node 把失败的子测试和它的父套件各算一条；这里只数最具体的失败用例。TAP 里子测试的结果行排在
    父套件的结果行之前：有缩进的 not ok 先记着，随后父级的 not ok 不再重复计；父级自己失败
    （下面没有更具体的失败）才用父级的名字。"""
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


def _run_quick(steps, run):
    """逐条跑快检查；返回第一条失败的 (名字, 输出)，全过返回 None。子进程起不来（PATH 里没有 node）
    也算那一条失败：带指引，不给一段 traceback。"""
    for _, name, cmd, _ in steps:
        try:
            proc = run(cmd, cwd=str(ROOT), capture_output=True, env=child_env(), creationflags=_NO_WINDOW)
        except OSError as exc:
            return name, (f"子进程没能启动：{exc}\n"
                          "找不到 node 时用 --node 指定可执行文件（Windows 开发机指向宿主自带的 ZCode.exe）")
        if proc.returncode != 0:
            return name, decode_output(proc.stdout or b"") + decode_output(proc.stderr or b"")
    return None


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


def kill_tree(proc, table):
    """整树终止。先清后代再杀根：根还在，两次采样之间新起的子进程仍是它的后代，下一轮复核抓得到；
    根先死它们就被过继给 launchd、再也认不出来。取不到进程表时至少杀掉根。"""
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


def _sweep(entries):
    """异常路径上的统一收拾：整树终止并关掉日志句柄。收拾途中再吃到一次中断（双击 Ctrl-C）不能半途而废——
    每一棵单独兜底，最初的异常由调用方抛出去。entries：[(名字, proc, 句柄, 日志)]。"""
    for _, proc, handle, _ in entries:
        try:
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


def watch_once(procs, mem_mb, deadline=0):
    """睡一个采样间隔后看一次门。返回 ({proc: 终止原因}, {proc: 树内最大常驻内存 MB})，没出事的进程不在键里。"""
    fattest = {}
    if not procs:
        return {}, fattest
    _sleep(WATCH_INTERVAL)
    table = ps_table()
    stopped = {}
    for proc in procs:
        if proc.poll() is not None:
            continue
        if deadline and time.time() > deadline:
            kill_tree(proc, table)
            stopped[proc] = "超过时限"
            continue
        if table is None:   # 取不到进程表：内存这一项看不到了，测试照常跑
            continue
        top = _fattest(table, proc.pid)
        if top is None:
            continue
        fattest[proc] = top[1] // 1024
        if top[1] > mem_mb * 1024:
            kill_tree(proc, table)
            stopped[proc] = f"pid {top[0]} 常驻内存 {top[1] // 1024} MB 超过上限 {mem_mb} MB（…{top[2][-120:]}）"
    return stopped, fattest


def run_guarded(cmd, mem_mb, timeout, popen=subprocess.Popen):
    """--guard：一条命令放进看门狗里跑，输出透传。返回退出码；被看门狗终止时先在 stderr 点名原因。"""
    try:
        proc = popen(cmd, cwd=str(ROOT), env=child_env(), creationflags=_NO_WINDOW)
    except OSError as exc:
        print(f"命令没能启动：{exc}", file=sys.stderr)
        return 1
    deadline = time.time() + timeout if timeout else 0
    try:
        while proc.poll() is None:
            stopped, _ = watch_once([proc], mem_mb, deadline)
            if stopped:   # 已终止：立即返回，不再绕回循环（刚被杀的进程要几毫秒才从 poll 里消失）
                for reason in stopped.values():
                    print(f"[看门狗] {reason}，已整树终止", file=sys.stderr)
                try:
                    proc.wait(timeout=5)   # 收尸：不然退出前它是个僵尸，调用方按 pid 探测会误以为还活着
                except subprocess.TimeoutExpired:
                    pass
                return GUARD_EXIT
    except BaseException:
        # 只送到本进程的中断到不了被守护的命令（与 _run_tests 同款）：先把它的整棵进程树收干净再把异常抛出去。
        # --guard 排查的本来就是疑似失控的测试，留下它就成了没人看的孤儿。
        try:
            kill_tree(proc, ps_table())
        except BaseException:
            pass   # 收拾途中又吃了一次中断：能杀多少杀多少，原始异常照抛
        raise
    return proc.returncode


def _run_tests(steps, popen, log_dir, mem_mb=WATCH_DEFAULT_MB):
    """两套测试并行跑，输出落日志文件，看门狗盯着进程树。返回按 steps 顺序的
    [(名字, 退出码, 日志路径, 用时秒, 终止原因或 None, 树内最大常驻内存 MB 或 None)]。"""
    began = time.time()
    running = []
    done, peak, stopped_all = {}, {}, {}
    try:
        for _, name, cmd, log_stem in steps:
            log = Path(log_dir) / (log_stem + ".log")
            handle = open(log, "w", encoding="utf-8", errors="replace")
            try:
                proc = popen(cmd, cwd=str(ROOT), stdout=handle, stderr=subprocess.STDOUT,
                             env=child_env(), creationflags=_NO_WINDOW)
            except BaseException:
                handle.close()   # 这一个没起来；已经起来的由外层统一收拾
                raise
            running.append((name, proc, handle, log))
        while running:
            alive = []
            for entry in running:
                name, proc, handle, log = entry
                if proc not in stopped_all and proc.poll() is None:
                    alive.append(entry)
                    continue
                handle.close()
                done[name] = (name, proc.returncode, log, time.time() - began,
                              stopped_all.get(proc), peak.get(proc))
            running = alive
            if not running:
                break
            stopped, fattest = watch_once([proc for _, proc, _, _ in running], mem_mb)
            stopped_all.update(stopped)
            for proc, mega in fattest.items():
                peak[proc] = max(peak.get(proc, 0), mega)
            for proc in stopped:   # 等它落定再收尾；五秒还没死（杀不动）也照样记为已终止，不让循环空转
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    pass
    except BaseException:
        _sweep(running)   # Ctrl-C 之外的中断到不了子进程：整树收干净再把异常抛出去
        raise
    return [done[step[1]] for step in steps]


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
    parser.add_argument("--quick", action="store_true", help="只跑语法检查与一致性检查")
    parser.add_argument("--list", action="store_true", help="只列出要跑的命令")
    parser.add_argument("--node", default="node", help="Node 可执行文件，默认 node")
    parser.add_argument("--mem-mb", type=_positive_int, default=WATCH_DEFAULT_MB,
                        help="看门狗：单个进程常驻内存上限（MB，正整数），默认 2048；超过即整树终止")
    parser.add_argument("--timeout", type=_non_negative_float, default=0,
                        help="只配合 --guard：命令超过这么多秒即整树终止（0 表示不限），默认不限")
    return parser.parse_args(argv)


def main(argv=None, run=subprocess.run, popen=subprocess.Popen):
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
    try:
        syntax = syntax_commands(args.node)
        consistency = consistency_commands()
        tests = [] if args.quick else test_commands(args.node)
    except FileNotFoundError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    if args.list:
        for step in syntax + consistency + userscript_commands(args.node, "<临时目录>") + tests:
            print(" ".join(step[2]))
        return 0

    began = time.time()
    # 临时工作目录：油猴脚本先构建到它的子目录（跑完即删），两套测试的日志也落在这里。
    # 不在仓库根留产物；快检查失败或没有测试可跑时整个目录一并清掉。
    work_dir = Path(tempfile.mkdtemp(prefix="zusage-check-"))
    keep = False
    try:
        quick = syntax + consistency + userscript_commands(args.node, work_dir / USERSCRIPT_DIR)
        failed = _run_quick(quick, run)
        if failed is not None:
            name, output = failed
            print(f"[失败] {name}（后面的检查没有跑）")
            print(output.rstrip()[-2000:])
            return 1
        counts = {kind: sum(1 for step in quick if step[0] == kind) for kind in ("语法", "一致性", "油猴脚本")}
        print(f"[通过] 语法检查 {counts['语法']} 项，构建与副本一致性 {counts['一致性']} 项，"
              f"油猴脚本构建 {counts['油猴脚本']} 项")

        if not tests:
            print(f"全部通过，用时 {_minutes(time.time() - began)}")
            return 0
        keep = True
        print(f"两套测试并行运行中，日志目录：{work_dir}")
        clean = True
        for name, code, log, seconds, reason, peak in _run_tests(tests, popen, work_dir, args.mem_mb):
            text = decode_output(log.read_bytes())
            total, bad, skipped, names = parse_tap(text) if log.name == "node-test.log" else parse_unittest(text)
            clean = clean and code == 0 and bad == 0
            if reason:
                print(f"[失败] {name}：{reason}，已整树终止——疑似失控测试，本次没跑完，下面的计数不可信")
            print(f"[{'通过' if code == 0 and bad == 0 else '失败'}] {name}：共 {total}，失败 {bad}，跳过 {skipped}，"
                  f"退出码 {code}，用时 {_minutes(seconds)}" + (f"，内存峰值 {peak} MB" if peak is not None else ""))
            for item in names[:MAX_FAILURE_NAMES]:
                print(f"    - {item}")
            if len(names) > MAX_FAILURE_NAMES:
                print(f"    …另有 {len(names) - MAX_FAILURE_NAMES} 个，见 {log}")
            if bad == 0 and code != 0:
                print("    测试进程以非零退出，但没有解析到失败用例。末尾输出：")
                print("    " + "\n    ".join(text.rstrip().splitlines()[-15:]))
        print(f"{'全部通过' if clean else '有失败'}，总用时 {_minutes(time.time() - began)}")
        return 0 if clean else 1
    finally:
        shutil.rmtree(work_dir / USERSCRIPT_DIR, ignore_errors=True)
        if not keep:
            shutil.rmtree(work_dir, ignore_errors=True)



if __name__ == "__main__":
    # Windows 上 stdout 接管道时按区域代码页编码：汇总里的中文（失败明细、路径）在 cp1252 管道上一句就
    # UnicodeEncodeError。保留调用方的编码，只把编不了的字符转义
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")
    sys.exit(main())
