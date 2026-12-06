#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""选择性开发部署：把工作树里有改动的热文件安全地放进运行目录，并取热重载证据。

把 docs/rules/install-release.md §2 的「热修纪律」固化成一条命令：逐文件甄别（运行目录里的字节必须
等于某个基线版本，否则视为领先或被热修、不动）、同目录临时文件过语法检查、写前比对、备份、原子替换
（目标被瞬时句柄占住时有界重试）并让 mtime 前进、写后回读；随后经本机调试端口比对部署前后的浮层代际，并看常驻 zusage 进程是否更替。
范围按分发台账（sync_plugin.py 的 FILES ∪ PLUGIN_ONLY_FILES）分类：热文件部署取证、冷文件与可信同步
文件报告不动、插件缓存面文件（extension host 激活期加载，含沙箱视图页）可点名部署、完全重启生效；
台账之外的插件目录新代码文件一律「未登记」受阻（install-release.md §1 的部署侧对账）。
运行目录里的字节不等于任何基线版本（HEAD、fork/main 或两者 merge-base 里的同一文件）的文件判为领先
或被热修，原样报告、不部署。没有强制覆盖，被保护的文件由人按规则处理。
每次运行（含 --dry-run 与 --audit）都做依赖闭包自检：目标运行目录里 require("./…") / 视图 entry:"./…"
引用的文件与 .py 引用的台账本地模块必须同目录就位，缺失即红——选择性部署漏带挂载件在此现形。

用法：
  python3 -B scripts/deploy_hot.py --dry-run                        # 只甄别并打印计划，不写任何文件
  python3 -B scripts/deploy_hot.py --reason issue-483               # 部署全部有差异的热文件
  python3 -B scripts/deploy_hot.py --reason issue-483 --files overlay.js zusage.py
  python3 -B scripts/deploy_hot.py --reason mktfix --files extension-market.cjs market-engine.cjs \
      --runtime ~/.zcode/cli/plugins/cache/zusage-marketplace/zcode-token-usage-statusbar/<版本>/
  python3 -B scripts/deploy_hot.py --audit                          # 只做运行目录闭包自检，不部署
  python3 -B scripts/deploy_hot.py --prune-backups --dry-run   # 备份保留策略：只打印将删清单
  python3 -B scripts/deploy_hot.py --prune-backups             # 单独清理旧备份（不部署）
"""
import argparse
import ast
import base64
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from runtime_lock import _discard_tmp, _replace_retrying, bounded_mkstemp   # 运行目录内的临时文件统一走受限创建（install-release.md §2）
from sync_plugin import FILES as _LEDGER_FILES, PLUGIN_ONLY_FILES as _LEDGER_PLUGIN_ONLY, PLUGIN_NAME   # 分发台账单一事实源（install-release.md §1），本工具只做分类不再手抄文件名

PLUGIN_PREFIX = f"plugins/{PLUGIN_NAME}/"
HOT_FILES = ("overlay.js", "turn-stats.js", "zusage.py", "token_rate.py", "usage_stats.py", "token_pricing.py",
             "quota-client.cjs", "model-puller.cjs", "plugin-updater.cjs", "plugin-release.cjs",
             "plugin-storage.cjs", "engine-patch.cjs", "sysmon-client.cjs", "mobile-relay.cjs",
             "python-runtime.cjs", "pet-library.cjs", "fastfetch-manager.cjs")
COLD_FILES = ("inject-main.cjs", "main-supervisor.cjs", "account-core.cjs", "account-quota.cjs", "account-remote.cjs")   # main-supervisor 是主进程监督核；后三个由 loader 引入（account-remote 为首用懒加载），随客户端重启生效
# 台账里属于稳定运行目录、但由整包可信同步负责的选择性部署范围外文件（install-release.md §8.3）；
# 由 FILES 自动派生（根正本天然属可信同步面）。注意：PLUGIN_ONLY 的新文件不吃这条自动派生，
# 必须在 PLUGIN_COLD/PLUGIN_VIEW/NONDEPLOY 里显式表态，未表态即落「未归类」受阻。
SYNC_ONLY_FILES = tuple(n for n in _LEDGER_FILES if n not in HOT_FILES and n not in COLD_FILES)
# 插件缓存面（extension host 从插件目录加载）：激活期 require / 惰性 require / Python worker，
# 部署后需完全重启（扩展宿主重新激活）才生效
PLUGIN_COLD_FILES = ("extension-main.cjs", "extension-assets.cjs", "extension-market.cjs", "market-engine.cjs",
                     "assets_query.py", "market_mcp.py")
# 插件沙箱视图页：宿主按纯文本读取本文件作为页面内容，node --check 不适用
PLUGIN_VIEW_FILES = ("extension-view-assets.js", "extension-view-context.js", "extension-view-insights.js",
                     "extension-view-market.js")
# 台账里明确不参与任何运行目录部署的分发件（打包说明、hooks、commands、skills、插件清单等）
NONDEPLOY_FILES = tuple(sorted((set(_LEDGER_FILES) | set(_LEDGER_PLUGIN_ONLY))
                               - set(HOT_FILES) - set(COLD_FILES) - set(SYNC_ONLY_FILES)
                               - set(PLUGIN_COLD_FILES) - set(PLUGIN_VIEW_FILES)))
# 可用 --files 点名的全集（SYNC_ONLY 与 cold 同款：可点名，但只报告不动）
DEPLOYABLE_FILES = tuple(sorted(set(HOT_FILES) | set(COLD_FILES) | set(SYNC_ONLY_FILES)
                                | set(PLUGIN_COLD_FILES) | set(PLUGIN_VIEW_FILES)))
RENDERER_FILES = ("overlay.js", "turn-stats.js")
PYTHON_DAEMON = "zusage.py"
DEFAULT_RUNTIME = "~/.zcode/zcode-token-usage-statusbar"
POLL_S = 5
REASON_RE = re.compile(r"[A-Za-z0-9._-]{1,40}")
# 备份保留策略（--prune-backups）：给「热修纪律」的手动恢复路径
# 留证据——受保护文件的处置要拿以前的备份与基线逐字节比对佐证归属，所以每目标保留最新 10 个，
# 且 24 小时内的新备份一律不删（哪怕超过保留数）
BACKUP_KEEP_PER_TARGET = 10
BACKUP_MIN_AGE_S = 24 * 3600
_BACKUP_NAME_RE = re.compile(r"\.pre-([A-Za-z0-9._-]{1,40})-(\d{8}-\d{6})$")
_NO_WINDOW = 0x08000000 if os.name == "nt" else 0   # CREATE_NO_WINDOW：父进程没有控制台时子进程不闪黑框


def _umask():
    """取当前 umask（os.umask 会改值，只能设回探测；单线程调用点无竞争）。"""
    current = os.umask(0o022)
    os.umask(current)
    return current
_WINDOWS_POWERSHELL = os.path.join(os.environ.get("SystemRoot") or r"C:\Windows", "System32", "WindowsPowerShell",
                                   "v1.0", "powershell.exe")
# 常驻进程的命令行形如 …python.exe "…\zusage.py" serve；PowerShell 单引号串里的 ' 写成 ''
_WIN_DAEMON_QUERY = ("Get-CimInstance Win32_Process"
                     " | Where-Object { $_.CommandLine -match 'zusage\\.py[\"'']?\\s+serve' }"
                     " | ForEach-Object { $_.ProcessId }")


def node_env():
    """跑 Node 子进程的环境。--node 指向宿主的 Electron（ZCode.exe）时必须带 ELECTRON_RUN_AS_NODE=1：
    缺了它 Electron 以客户端身份启动（撞单实例锁后静默退出），语法预检与取证都拿不到结果；
    对正式 Node 无影响。"""
    return dict(os.environ, ELECTRON_RUN_AS_NODE="1")


def read_bytes(path):
    path = Path(path)
    return path.read_bytes() if path.is_file() else None


def classify(work, run, baselines):
    """work/run 是文件字节或 None（不存在）。返回 same / deploy / protected。"""
    if work is not None and work == run:
        return "same"
    if run is None or any(run == base for base in baselines if base is not None):
        return "deploy"
    return "protected"


def source_rel(name):
    """文件在仓库内的相对路径：正本文件在仓库根，插件面文件在 plugins/<插件名>/ 子树。"""
    return name if name in _LEDGER_FILES else PLUGIN_PREFIX + name


def make_plan(names, work_dir, run_dir, baseline_of):
    steps = []
    for name in names:
        if name in COLD_FILES:
            steps.append({"name": name, "action": "cold"})
            continue
        if name in SYNC_ONLY_FILES:
            steps.append({"name": name, "action": "synced"})
            continue
        work = read_bytes(Path(work_dir) / source_rel(name))
        run = read_bytes(Path(run_dir) / name)
        action = "missing" if work is None else classify(work, run, baseline_of(source_rel(name)))
        steps.append({"name": name, "action": action, "work": work, "run": run})
    return steps


_DESCRIBE = {
    "same": "相同    {name}",
    "deploy": "待部署  {name}",
    "protected": "受保护  {name}：运行目录里的字节不等于 HEAD、fork/main 或 merge-base 的版本，视为领先或被热修，不动",
    "cold": "冷文件  {name}：完全重启才生效，走可信同步，不在本脚本范围",
    "synced": "可信同步 {name}：整包同步负责的文件，不在选择性部署范围",
    "missing": "工作树里没有 {name}，跳过",
}


def describe(step):
    return _DESCRIBE[step["action"]].format(name=step["name"])


def syntax_check(path, name, node="node"):
    """返回 (是否通过, 说明)。.js/.cjs 过 node --check，.py 过 ast.parse，其它扩展名不检查。"""
    if name.endswith((".js", ".cjs")):
        try:
            proc = subprocess.run([node, "--check", str(path)], capture_output=True, encoding="utf-8",
                                  errors="replace", timeout=60, env=node_env(), creationflags=_NO_WINDOW)
        except (OSError, subprocess.TimeoutExpired) as exc:
            return False, f"node --check 没跑成：{exc}"
        return proc.returncode == 0, (proc.stderr or "").strip()[-400:]
    if name.endswith(".py"):
        try:
            ast.parse(Path(path).read_bytes(), filename=name)
        except (SyntaxError, ValueError) as exc:
            return False, str(exc)
    return True, ""


def scan_unregistered(plugin_dir):
    """插件目录顶层的 .cjs/.js/.py 代码文件若不在分发台账（sync_plugin 的 FILES ∪ PLUGIN_ONLY_FILES）
    里，返回文件名列表——新增分发文件漏登记的机械告警（install-release.md §1 的部署侧对账）。"""
    known = {n for n in (*_LEDGER_FILES, *_LEDGER_PLUGIN_ONLY) if "/" not in n}
    found = []
    try:
        entries = list(os.scandir(os.fspath(plugin_dir)))
    except OSError:
        return found
    for entry in entries:
        try:
            if not entry.is_file(follow_symlinks=False):
                continue
        except OSError:
            continue
        if entry.name.endswith((".cjs", ".js", ".py")) and entry.name not in known:
            found.append(entry.name)
    return sorted(found)


_CLOSURE_REF_RE = re.compile(r'(?:require\s*\(\s*|entry\s*:\s*)[\'"](\./[A-Za-z0-9._\-/]+)[\'"]')   # m-C：. 转义
_TRY_TYPES = (ast.Try,) + ((ast.TryStar,) if hasattr(ast, "TryStar") else ())   # M-B：except* 3.11+ 才有，低版本不构造不崩
_LEDGER_PY_MODULES = frozenset(n[:-3] for n in (*_LEDGER_FILES, *_LEDGER_PLUGIN_ONLY) if n.endswith(".py") and "/" not in n)


def required_py_imports(source):
    """ast 解析出「未被 try/except 守卫」的本地模块导入名——守卫过的可选导入（降级路径）按可缺省处理，
    未守卫的导入缺模块会在 import 时崩（1.5.20 token_rate/runtime_lock 半更新事故类）。
    守卫范围只算 try 的 body；handler／orelse／finally 体均未守卫（其 ImportError 照样外传），
    其中的 ImportError 仍向外传播，属未守卫；except*（ast.TryStar）同算守卫。"""
    try:
        tree = ast.parse(source)
    except (SyntaxError, ValueError):
        return set()
    names = set()

    def visit(node, guarded):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            if not guarded:
                for alias in node.names:
                    root = (node.module.split(".")[0] if isinstance(node, ast.ImportFrom) and node.module
                            else alias.name.split(".")[0])
                    if root:
                        names.add(root)
            return
        for child in ast.iter_child_nodes(node):
            if isinstance(child, _TRY_TYPES) and child.handlers:
                for stmt in child.body:   # try 体：被守卫
                    visit(stmt, True)
                for handler in child.handlers:   # except 体：不守卫（handler 里的 ImportError 照样外传）
                    visit(handler, guarded)
                for stmt in child.orelse:   # else：body 成功才执行，ImportError 仍外传＝未守卫
                    visit(stmt, guarded)
                for stmt in child.finalbody:   # finally：无论成败都执行＝未守卫
                    visit(stmt, guarded)
                continue
            visit(child, guarded)

    visit(tree, False)
    return names


def audit_runtime_closure(run_dir, overrides=None):
    """运行目录依赖闭包自检（只读）：目标目录里每个 .cjs/.js（沙箱视图页除外）以 require("./…")
    或视图 entry:"./…" 引用的同目录文件、每个 .py 引用的台账本地模块，都必须能在同一目录就位。
    overrides={文件名: 字节}：部署预演用——查「计划部署后」的闭包而不是盘上旧字节（审查修复 M2：
    否则旧 hub 不含新 require 时 dry-run 假绿灯）。跳过点前缀名（.pre-* 备份是留证不是部署面，
    旧备份引用已删模块不该把目录染红）。返回 [(所在文件, 缺失目标, 说明), …]。"""
    run_dir = Path(run_dir)
    overrides = overrides or {}
    missing = []
    try:
        names = sorted(e.name for e in os.scandir(os.fspath(run_dir)) if e.is_file())
    except OSError:
        names = []
    scan = sorted((set(names) | set(overrides)) - {n for n in overrides if n.startswith(".")})
    scan = [n for n in scan if not n.startswith(".")]
    have = set(names) | set(overrides)
    view_files = set(PLUGIN_VIEW_FILES)
    for name in scan:
        data = overrides.get(name)
        if data is None:
            data = read_bytes(run_dir / name)
        if data is None:
            continue
        if name.endswith((".cjs", ".js")) and name not in view_files:
            for ref in sorted(set(_CLOSURE_REF_RE.findall(data.decode("utf-8", "replace")))):
                # overrides 键是裸文件名，ref 带 ./ 前缀——先归一再查（审查二轮 MAJOR-1：
                # 不归一则豁免恒不命中，「hub＋挂载件一次补齐」的合法部署会被误拦）
                key = ref[2:] if ref.startswith("./") else ref
                if key not in overrides and not (run_dir / ref).is_file():
                    missing.append((name, ref, "require/entry 引用的同目录文件缺失"))
        elif name.endswith(".py"):
            for mod in sorted(required_py_imports(data.decode("utf-8", "replace"))):
                if mod in _LEDGER_PY_MODULES and (mod + ".py") not in have and (mod + ".py") not in overrides:
                    missing.append((name, mod + ".py", "台账本地模块在运行目录缺失"))
    return missing


def install_file(step, run_dir, reason, stamp, check=syntax_check, created_backups=None):
    """把 step 里的新字节原子放进 run_dir。返回 (状态, 说明)，状态是 ok / syntax / race / readonly /
    locked；不是 ok 时运行文件保持原样，不留备份和临时文件。created_backups 是可选列表：
    本次运行成功留下的备份名记进去，供同一轮的 --prune-backups 永不删刚创建的备份。"""
    name = step["name"]
    target = Path(run_dir) / name
    expected = step["run"]
    old_stat = target.stat() if expected is not None else None
    if old_stat is not None and not os.access(target, os.W_OK):
        # 只读的运行文件：Windows 上 os.replace 对它抛 WinError 5。当成用户留的保护，不动
        return "readonly", "运行文件是只读的，视为受保护，没有覆盖"
    fd, tmp_name = bounded_mkstemp(prefix=f".{name}.", dir=str(run_dir), suffix="".join(Path(name).suffixes))
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(step["work"])
        ok, detail = check(tmp, name)
        if not ok:
            return "syntax", detail
        # 写前比对：宿主更新或别的会话可能在甄别之后改写了运行目录，不一致就停下
        if read_bytes(target) != expected:
            return "race", "运行文件在甄别之后被别处改写，已停下，没有覆盖"
        backup = None
        if old_stat is not None:
            # 语法检查过了才备份：失败的部署不在运行目录里留 .pre-* 文件
            backup = target.with_name(f".pre-{reason}-{stamp}-{name}")
            shutil.copy2(target, backup)
            # 备份与替换之间再比对一次：写前比对之后、备份期间被别处改写的运行文件不能被换掉，
            # 留下的备份也得是甄别过的基线
            if read_bytes(backup) != expected or read_bytes(target) != expected:
                _discard_tmp(str(backup))
                return "race", "运行文件在备份期间被别处改写，已停下，没有覆盖"
            if created_backups is not None:
                created_backups.append(backup.name)
            os.chmod(tmp, stat.S_IMODE(old_stat.st_mode))
        else:
            os.chmod(tmp, 0o644 & ~_umask())   # 新建文件（mkstemp 是 0600）：与分发副本 0644 对齐
        try:
            _replace_retrying(tmp, target)   # 目标被瞬时句柄占住（Windows 上常见）时有界重试
        except OSError as exc:
            leftover = ""
            if backup is not None:
                try:
                    backup.unlink()
                except OSError:
                    leftover = f"；备份 {backup.name} 没能删掉，可手动删除"
            return "locked", f"运行文件被占用，替换被拒（{exc}），没有覆盖{leftover}"
    finally:
        if tmp.exists():
            _discard_tmp(str(tmp))
    if read_bytes(target) != step["work"]:
        return "verify", "写后回读与要部署的字节不一致"
    # 热重载按 mtime 轮询；时钟粒度粗时新 mtime 可能等于旧的，确保它前进
    if old_stat is not None and target.stat().st_mtime <= old_stat.st_mtime:
        bump = max(time.time(), old_stat.st_mtime + 1)
        os.utime(target, (bump, bump))
    return "ok", f"备份 {backup.name}" if backup else "运行目录里原本没有这个文件，新建"


def backup_targets():
    """本工具备份名的文件名段全集：可部署热文件 + 冷文件 + 插件面文件（install-release.md §2 模板的 <文件名>）。
    长度降序排列，优先匹配长文件名，避免前缀文件名互相遮挡。"""
    return sorted(set(HOT_FILES) | set(COLD_FILES) | set(PLUGIN_COLD_FILES) | set(PLUGIN_VIEW_FILES), key=len, reverse=True)


def parse_backup_name(name, universe=None):
    """严格匹配本工具的备份名 `.pre-<原因>-<时间戳>-<文件名>`：原因符合 --reason 字符集与长度、
    时间戳能按 %Y%m%d-%H%M%S 解析、文件名在可部署全集内。返回 (目标名, 时间戳) 或 None——
    别的形状（无时间戳的 .pre-x、别的工具 / 别的会话留下的备份、时间戳解析不了的）一律 None，绝不碰。"""
    for target in (backup_targets() if universe is None else universe):
        suffix = "-" + target
        if not name.endswith(suffix) or len(name) <= len(suffix):
            continue
        match = _BACKUP_NAME_RE.fullmatch(name[:-len(suffix)])
        if match is None:
            continue
        try:
            time.strptime(match.group(2), "%Y%m%d-%H%M%S")
        except ValueError:
            continue
        return target, match.group(2)
    return None


def scan_backups(run_dir, universe=None):
    """只读扫描运行目录顶层，返回 {目标名: [(时间戳, 路径), …]}，组内时间戳降序（最新在前）。
    只认 parse_backup_name 严格匹配的常规文件；目录、符号链接与重解析点（win32 junction 等）跳过不跟随。"""
    groups = {}
    try:
        entries = list(os.scandir(os.fspath(run_dir)))
    except OSError:
        return groups
    for entry in entries:
        try:
            st = entry.stat(follow_symlinks=False)
            if entry.is_symlink() or not stat.S_ISREG(st.st_mode):
                continue
            if os.name == "nt" and st.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                continue
            parsed = parse_backup_name(entry.name, universe)
        except OSError:
            continue
        if parsed is None:
            continue
        target, stamp = parsed
        groups.setdefault(target, []).append((stamp, Path(entry.path)))
    for rows in groups.values():
        rows.sort(key=lambda row: (row[0], row[1].name), reverse=True)
    return groups


def plan_backup_prune(run_dir, keep=BACKUP_KEEP_PER_TARGET, min_age_s=BACKUP_MIN_AGE_S,
                      protected=(), now=None, universe=None):
    """按保留规则算出可删清单：每个目标名保留最新 keep 个；备份时间距今不足 min_age_s 的一律不删；
    protected 里的备份名（本次运行刚创建的）永不删。返回 (将删路径列表, 保留数)，只读不改盘。"""
    now = time.time() if now is None else now
    doomed, kept = [], 0
    for _target, rows in sorted(scan_backups(run_dir, universe).items()):
        for index, (stamp, path) in enumerate(rows):
            if path.name in protected:
                kept += 1
                continue
            try:
                age = now - time.mktime(time.strptime(stamp, "%Y%m%d-%H%M%S"))
            except (ValueError, OverflowError, OSError):
                kept += 1
                continue
            if age < min_age_s or index < keep:
                kept += 1
                continue
            doomed.append(path)
    return doomed, kept


def run_backup_prune(run_dir, protected=(), dry_run=False, log=print,
                     keep=BACKUP_KEEP_PER_TARGET, min_age_s=BACKUP_MIN_AGE_S):
    """执行备份清理：dry_run 只打印将删清单不删。删除失败（Windows 共享冲突等）如实点名，
    不做激进重试。返回 (已删数, 删失败的 (文件名, 原因) 列表, 保留数)。"""
    doomed, kept = plan_backup_prune(run_dir, keep=keep, min_age_s=min_age_s, protected=protected)
    verb = "将删" if dry_run else "已删"
    if doomed:
        log(f"备份清理：{verb} {len(doomed)} 个，保留 {kept} 个：")
        for path in doomed:
            log(f"  {path.name}")
    else:
        log(f"备份清理：没有满足保留规则的备份要删（保留 {kept} 个）")
    if dry_run:
        return 0, [], kept
    failed = []
    for path in doomed:
        try:
            os.unlink(path)
        except OSError as exc:
            failed.append((path.name, str(exc)))
    if failed:
        log(f"备份清理：{len(doomed) - len(failed)} 个已删，{len(failed)} 个删失败（保留 {kept} 个）：")
        for name, why in failed:
            log(f"  删失败  {name}：{why}")
    return len(doomed) - len(failed), failed, kept


def renderer_state(node="node", port=9229):
    """返回 (是否取到, 数据)。取到时是各页面的列表，否则是一句失败说明。"""
    try:
        proc = subprocess.run([node, str(ROOT / "scripts" / "hot_evidence.cjs"), str(port)],
                              capture_output=True, encoding="utf-8", errors="replace", timeout=40,
                              env=node_env(), creationflags=_NO_WINDOW)
    except (OSError, subprocess.TimeoutExpired) as exc:
        return False, f"取证脚本没跑成：{exc}"
    if proc.returncode != 0:
        return False, (proc.stderr or "").strip() or f"取证脚本退出码 {proc.returncode}"
    try:
        return True, json.loads(proc.stdout)
    except ValueError:
        return False, "取证脚本的输出不是 JSON"


def generation_advanced(before, after):
    """同一页面（按 url）的 __zusageGen 递增，或原本没有浮层的页面出现了浮层。"""
    old = {row.get("url"): row.get("gen") for row in before if isinstance(row, dict)}
    for row in after:
        if not isinstance(row, dict):
            continue
        gen, was = row.get("gen"), old.get(row.get("url"))
        if isinstance(gen, int) and (not isinstance(was, int) or gen > was):
            return True
    return False


def resident_pids():
    """常驻 `zusage.py serve` 进程的 pid 集合；本平台查看不了（或查询命令缺失）时返回 None。"""
    if os.name == "nt":
        if not os.path.isfile(_WINDOWS_POWERSHELL):
            return None
        try:
            # 没有 pgrep：按命令行筛进程要走 CIM。命令经 EncodedCommand 传（UTF-16LE），不依赖引号转义；
            # 输出只有 pid（ASCII），不受 PowerShell 管道代码页影响
            encoded = base64.b64encode(_WIN_DAEMON_QUERY.encode("utf-16-le")).decode("ascii")
            proc = subprocess.run([_WINDOWS_POWERSHELL, "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
                                  capture_output=True, encoding="utf-8", errors="replace", timeout=30,
                                  creationflags=_NO_WINDOW)
        except (OSError, subprocess.TimeoutExpired):
            return None
        # 按行只收纯数字（PowerShell 一行一个 pid）：夹带的进度行之类既不能让取证抛异常，也不能混进假 pid
        return {int(line) for line in proc.stdout.splitlines() if line.strip().isdigit()} if proc.returncode == 0 else None
    if os.name != "posix":
        return None
    try:
        proc = subprocess.run(["pgrep", "-f", f"{PYTHON_DAEMON} serve"], capture_output=True, encoding="utf-8",
                              errors="replace", timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return {int(item) for item in proc.stdout.split()} if proc.returncode == 0 else set()


def _wait_for(probe, seconds):
    deadline = time.time() + seconds
    while True:
        value = probe()
        if value or time.time() >= deadline:
            return value
        time.sleep(POLL_S)


def git_baselines(name, repo=ROOT):
    """HEAD、远端 main 与两者 merge-base 里同一文件的字节；取不到的略过。"""
    def git(*args):
        return subprocess.run(["git", "-C", str(repo), *args], capture_output=True).stdout
    remote = None
    for ref in ("refs/remotes/fork/main", "refs/remotes/origin/main"):
        sha = git("rev-parse", "--verify", "-q", ref).decode(errors="replace").strip()
        if sha:
            remote = sha
            break
    revs = ["HEAD"] + ([remote] if remote else [])
    if remote:
        base = git("merge-base", remote, "HEAD").decode(errors="replace").strip()
        if base:
            revs.append(base)
    versions = []
    for rev in revs:
        proc = subprocess.run(["git", "-C", str(repo), "show", f"{rev}:{name}"], capture_output=True)
        versions.append(proc.stdout if proc.returncode == 0 else None)
    return versions


def main(argv=None, run_dir=None, baseline_of=None, check=syntax_check, evidence=renderer_state,
         pids=resident_pids):
    parser = argparse.ArgumentParser(description="把工作树里有改动的热文件安全地部署到运行目录并取热重载证据")
    parser.add_argument("--reason", help="写进备份名的原因，如 issue-483；部署时必填")
    parser.add_argument("--files", nargs="*", help=f"只处理这些文件；默认全部热文件：{' '.join(HOT_FILES)}")
    parser.add_argument("--runtime", default=DEFAULT_RUNTIME, help="运行目录")
    parser.add_argument("--dry-run", action="store_true", help="只甄别并打印计划，不写任何文件")
    parser.add_argument("--prune-backups", action="store_true",
                        help="按保留规则清理本工具留下的 .pre-<原因>-<时间戳>-<文件名> 备份"
                             "（每目标最新 10 个 + 24 小时地板）；可与部署同跑作收尾步，也可单独使用")
    parser.add_argument("--audit", action="store_true",
                        help="只读运行目录依赖闭包自检（require/entry 同目录引用与台账本地模块），不部署")
    parser.add_argument("--wait", type=int, default=90, help="等热重载证据的秒数，默认 90，0 表示不等")
    parser.add_argument("--node", default="node", help="Node 可执行文件，默认 node")
    parser.add_argument("--port", type=int, default=9229, help="本机调试端口，默认 9229")
    args = parser.parse_args(argv)
    if not args.dry_run and not args.reason and not args.prune_backups and not args.audit:
        parser.error("部署必须带 --reason <原因>（写进备份名）；只看计划用 --dry-run，只清备份用 --prune-backups，只做闭包自检用 --audit")
    if args.reason and not REASON_RE.fullmatch(args.reason):
        parser.error("--reason 只能含字母、数字、. _ -，最长 40 个字符")
    if args.audit and (args.reason or args.prune_backups or args.files or args.dry_run):
        parser.error("--audit 是纯只读自检，不能与 --reason/--prune-backups/--files/--dry-run 同传")
    if args.wait < 0:
        parser.error("--wait 不能是负数")
    names = args.files or list(HOT_FILES)
    unknown = [name for name in names if name not in DEPLOYABLE_FILES]
    if unknown:
        parser.error(f"不是可部署的文件：{' '.join(unknown)}")
    target_dir = Path(run_dir or args.runtime).expanduser()
    if not target_dir.is_dir():
        print(f"运行目录不存在：{target_dir}", file=sys.stderr)
        return 2
    # 运行目录路径不做 resolve（macOS /var ↔ /private/var 之类符号链接会改写字面），只取绝对路径
    target_dir = Path(os.path.abspath(os.fspath(target_dir)))

    if args.prune_backups and not args.reason:
        # 单独清理模式：不部署任何文件（不走甄别），只按保留规则清备份（--audit 互斥已在参数校验拦截）
        _deleted, failed, _kept = run_backup_prune(target_dir, dry_run=args.dry_run)
        return 1 if failed else 0

    # 未登记告警（install-release.md §1 的部署侧对账）：插件目录顶层出现台账之外的代码文件即受阻，
    # 防止「新文件没登记 → 任何部署清单都不知道它 → 选择性部署漏带挂载件」这条事故链
    unregistered = scan_unregistered(ROOT / "plugins" / PLUGIN_NAME)
    blocked = [f"未登记  {n}：插件目录新代码文件不在分发台账（sync_plugin.py），先登记分类或移除"
               for n in unregistered]
    for line in blocked:
        print(line)

    if args.audit:
        gaps = audit_runtime_closure(target_dir)
        if gaps:
            print(f"闭包自检：{len(gaps)} 处缺失")
            for where, what, why in gaps:
                print(f"  缺失  {where} → {what}（{why}）")
            return 1
        if blocked:
            print("闭包自检：通过；但存在未登记文件（见上），退出码 1")
            return 1
        print("闭包自检：通过（require/entry 同目录引用与台账本地模块全部就位）")
        return 0

    plan = make_plan(names, ROOT, target_dir, baseline_of or git_baselines)
    for step in plan:
        print(describe(step))
    todo = [step for step in plan if step["action"] == "deploy"]
    # 工作树里没有的文件只是跳过（旧检出可能缺某个模块），不算受阻
    blocked.extend(step["name"] for step in plan if step["action"] in ("protected", "cold", "synced"))
    if args.dry_run or not todo:
        prune_failed = run_backup_prune(target_dir, dry_run=args.dry_run)[1] if args.prune_backups else []
        # 闭包预演（审查修复 M2）：把「计划部署后的字节」代入审计——盘上旧 hub 不含新 require 时
        # 只查盘上字节会假绿灯，正是 2026-12-07 漏带挂载件事故的 dry-run 形态
        overrides = {step["name"]: step["work"] for step in todo if step.get("work") is not None}
        closure_missing = audit_runtime_closure(target_dir, overrides=overrides)
        for where, what, why in closure_missing:
            print(f"闭包缺失  {where} → {what}：{why}")
        return 1 if blocked or prune_failed or closure_missing else 0

    stamp = time.strftime("%Y%m%d-%H%M%S")
    verify_renderer = any(step["name"] in RENDERER_FILES for step in todo)
    verify_daemon = any(step["name"] == PYTHON_DAEMON for step in todo)
    before_ok, before = evidence(args.node, args.port) if verify_renderer else (False, None)
    pids_before = pids() if verify_daemon else None

    failed = []
    states = {}
    created_backups = []   # 本次运行留下的备份：同轮 --prune-backups 永不删它们
    # 写入前闭包预演（审查修复 M2）：把待部署字节代入审计，缺挂载件在这里拦下——
    # 运行目录未被改动，dry-run 的绿灯承诺在真部署前同样成立
    pre_missing = audit_runtime_closure(target_dir,
                                        overrides={step["name"]: step["work"] for step in todo if step.get("work") is not None})
    if pre_missing:
        for where, what, why in pre_missing:
            print(f"闭包缺失  {where} → {what}：{why}")
        print("闭包预演不通过：没有写入任何文件，先补齐依赖再部署")
        return 1
    # 语法预检与取证用同一个 Node：--node 只接到默认的 syntax_check 上，注入的替身保持原样
    def check_file(path, name):
        if name in PLUGIN_VIEW_FILES:
            return True, ""   # 沙箱视图页是宿主按纯文本读取的页面内容，node --check 不适用
        return check(path, name) if check is not syntax_check else syntax_check(path, name, node=args.node)
    for step in todo:
        try:
            state, detail = install_file(step, target_dir, args.reason, stamp, check_file,
                                         created_backups=created_backups)
        except OSError as exc:   # 单个文件上的意外占用不该中断整批
            state, detail = "error", str(exc)
        states[step["name"]] = state
        label = {"ok": "已部署", "readonly": "受阻  "}.get(state, "失败  ")
        # 只有运行文件确实没动的状态才标「未动」：error / verify 可能发生在替换之后（回读、改 mtime 时出错）
        untouched = state in ("syntax", "race", "readonly", "locked")
        print(f"{label}  {step['name']}：{detail}" + ("（运行文件未动）" if untouched else ""))
        if state == "readonly":
            blocked.append(step["name"])
        elif state != "ok":
            failed.append(step["name"])

    pending = "状态是「已部署、待重注入验证」"
    if verify_renderer:
        if not before_ok:
            print(f"渲染端热重载：无法取证（{before}），{pending}")
        else:
            def advanced():
                ok, after = evidence(args.node, args.port)
                return ok and generation_advanced(before, after)
            if _wait_for(advanced, args.wait) if args.wait else advanced():
                print("渲染端热重载：已验证（同一页面的 __zusageGen 递增）")
            else:
                print(f"渲染端热重载：没有取到代际递增的证据（窗口被遮挡时轮询会被节流），{pending}")
    if verify_daemon:
        if pids_before is None:
            print(f"常驻 zusage 进程：本平台无法查看进程，{pending}")
        elif _wait_for(lambda: pids() not in (None, pids_before), args.wait) if args.wait else pids() not in (None, pids_before):
            print("常驻 zusage 进程：已更替")
        else:
            print(f"常驻 zusage 进程：没有看到更替，{pending}")
    others = [step["name"] for step in todo if states[step["name"]] == "ok"
              and step["name"] not in RENDERER_FILES and step["name"] != PYTHON_DAEMON]
    hot_others = [n for n in others if n in HOT_FILES]
    plugin_others = [n for n in others if n in PLUGIN_COLD_FILES or n in PLUGIN_VIEW_FILES]
    if hot_others:
        print(f"主进程模块 {' '.join(hot_others)}：已部署，由 loader 按 mtime 轮询热换，没有通用的取证手段，按模块行为验证")
    if plugin_others:
        print(f"插件面文件 {' '.join(plugin_others)}：已部署，扩展宿主激活期加载，完全重启 ZCode 后生效")
    prune_failed = []
    if args.prune_backups:
        # 收尾步：只清严格属于本工具的旧备份；删失败不推翻已成功的部署，摘要里如实点名
        prune_failed = run_backup_prune(target_dir, protected=set(created_backups))[1]
    closure_missing = audit_runtime_closure(target_dir)
    for where, what, why in closure_missing:
        print(f"闭包缺失  {where} → {what}：{why}")
        failed.append(where)
    if not failed and not blocked:
        extra = f"（备份清理未完成：{len(prune_failed)} 个没删掉）" if prune_failed else ""
        print(f"收尾：全部完成{extra}")
    else:
        print(f"收尾：有未完成项（失败 {len(failed)}，受阻 {len(blocked)}）")
    return 0 if not failed and not blocked else 1


def _forgiving_stdio():
    """Windows 上 stdout / stderr 接管道时按区域代码页编码：本脚本的中文输出在 cp1252 管道上一句就
    UnicodeEncodeError。保留调用方的编码，只把编不了的字符转义。"""
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")


if __name__ == "__main__":
    _forgiving_stdio()
    sys.exit(main())
