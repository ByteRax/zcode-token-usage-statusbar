#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""选择性开发部署：把工作树里有改动的热文件安全地放进运行目录，并取热重载证据。

把 docs/rules/install-release.md §2 的「热修纪律」固化成一条命令：逐文件甄别（运行目录里的字节必须
等于某个基线版本，否则视为领先或被热修、不动）、同目录临时文件过语法检查、写前比对、备份、原子替换
（目标被瞬时句柄占住时有界重试）并让 mtime 前进、写后回读；随后经本机调试端口比对部署前后的浮层代际，并看常驻 zusage 进程是否更替。
.py 热文件落地后，用宿主解释器（config.json 的 python_path）刷新它的字节码缓存：状态条与性能查询链拉起内核一律 `python -B`，缓存与源码对不上
就现场编译 1.9 万行的 zusage.py（实测峰值 101MB/加载 140–290ms；读到缓存 29MB/38ms）。刷新失败不影响部署。
范围按分发台账（sync_plugin.py 的 FILES ∪ PLUGIN_ONLY_FILES）分类：热文件部署取证、冷文件与可信同步
文件报告不动、插件缓存面文件（extension host 激活期加载，含沙箱视图页）可点名部署、完全重启生效；
台账之外的插件目录新代码文件一律「未登记」受阻（install-release.md §1 的部署侧对账）。
主进程业务域（domain-<组>.cjs）按整组部署：组内没点名的兄弟文件与工作树不同就一并纳入，任一文件受保护、
缺失或未登记则整组不动；全部写完后才发布就绪清单（.main-gen/ready/<组>.json），随后等主进程监督核的证据
——同一 PID 下热加载为第 N 代才算数，拒绝、回退、推迟或等不到证据都如实报失败。运行目录里没有运行中的
监督核时不发布清单，只报「已部署，启动后装配」。域部署与整包可信同步共用 plugin-runtime.lock，同一时刻
只有一个写入方。--report-json 把逐文件状态与逐组证据写成 JSON。
来源保护对域文件多认一种来源：.main-gen/deploy-origin.json 记着「哪个工作目录经本工具把哪份字节写进了哪个
文件」，运行目录里的字节与它对上（本工作目录上次的部署，在用的或没被加载的都算）就可以继续覆盖——改完再
部署不必先提交成基线；别的工作目录、整包同步或手工热修写进去的字节照旧受保护。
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
import contextlib
import hashlib
import importlib.util
import io
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from runtime_lock import (FileLockBusy, _discard_tmp, _replace_retrying, bounded_mkstemp,   # 运行目录内的临时文件统一走受限创建（install-release.md §2）
                          canonical_path, domain_groups as _domain_groups, file_lock, fsync_dir, process_alive,
                          publish_domain_ready as _publish_domain_ready, read_gen_evidence as _read_gen_evidence)
from sync_plugin import FILES as _LEDGER_FILES, PLUGIN_ONLY_FILES as _LEDGER_PLUGIN_ONLY, PLUGIN_NAME   # 分发台账单一事实源（install-release.md §1），本工具只做分类不再手抄文件名

PLUGIN_PREFIX = f"plugins/{PLUGIN_NAME}/"
HOT_FILES = ("overlay.js", "turn-stats.js", "zusage.py", "token_rate.py", "usage_stats.py", "token_pricing.py",
             "quota-client.cjs", "model-puller.cjs", "plugin-updater.cjs", "plugin-release.cjs",
             "plugin-storage.cjs", "engine-patch.cjs", "sysmon-client.cjs", "mobile-relay.cjs",
             "python-runtime.cjs", "pet-library.cjs", "fastfetch-manager.cjs")
COLD_FILES = ("inject-main.cjs", "main-supervisor.cjs", "account-core.cjs", "account-quota.cjs", "account-remote.cjs", "theme-trust.cjs")   # main-supervisor 是主进程监督核；中间三个由 loader 引入（account-remote 为首用懒加载）；theme-trust.cjs 是主题包信任根（specs/theme-on-demand.md §4.3），都随客户端重启生效
# 主进程业务域（domain-<组>.cjs）：引导层里的监督核按代际装配，可热部署——整组写完后才发布就绪清单
# （runtime_lock.publish_domain_ready），监督核核对、排水、换代、提交之后才销重启标记。组的归属以运行目录
# 引导层登记的 MAIN_DOMAINS 为准；引导层没有监督核时这些文件只是惰性文件，本工具不部署。
DOMAIN_NAME_RE = re.compile(r"domain-[a-z0-9-]+\.cjs")
DOMAIN_FILES = tuple(sorted(n for n in _LEDGER_FILES if DOMAIN_NAME_RE.fullmatch(n)))
# 台账里属于稳定运行目录、但由整包可信同步负责的选择性部署范围外文件（install-release.md §8.3）；
# 由 FILES 自动派生（根正本天然属可信同步面）。注意：PLUGIN_ONLY 的新文件不吃这条自动派生，
# 必须在 PLUGIN_COLD/PLUGIN_VIEW/NONDEPLOY 里显式表态，未表态即落「未归类」受阻。
SYNC_ONLY_FILES = tuple(n for n in _LEDGER_FILES if n not in HOT_FILES and n not in COLD_FILES
                        and n not in DOMAIN_FILES)
# 插件缓存面（extension host 从插件目录加载）：激活期 require / 惰性 require / Python worker，
# 部署后需完全重启（扩展宿主重新激活）才生效
PLUGIN_COLD_FILES = ("extension-main.cjs", "extension-assets.cjs", "extension-community.cjs", "community-preferences.cjs", "community-github.cjs", "community-participation.cjs", "community-upload.cjs", "community-local.cjs", "community-oauth.cjs", "community-auth.cjs", "community-cache.cjs", "community-write.cjs", "extension-market.cjs", "market-engine.cjs",
                     "assets_query.py")
# 插件沙箱视图页：宿主按纯文本读取本文件作为页面内容，node --check 不适用
PLUGIN_VIEW_FILES = ("extension-view-assets.js", "extension-view-context.js", "extension-view-insights.js",
                     "extension-view-market.js", "extension-view-perf.js",
                     "extension-view-perf-overview.js",
                     "extension-view-perf-models.js",
                     "extension-view-community.js")
# 台账里明确不参与任何运行目录部署的分发件（打包说明、hooks、commands、skills、插件清单等）
NONDEPLOY_FILES = tuple(sorted((set(_LEDGER_FILES) | set(_LEDGER_PLUGIN_ONLY))
                               - set(HOT_FILES) - set(COLD_FILES) - set(DOMAIN_FILES) - set(SYNC_ONLY_FILES)
                               - set(PLUGIN_COLD_FILES) - set(PLUGIN_VIEW_FILES)))
# 可用 --files 点名的全集（SYNC_ONLY 与 cold 同款：可点名，但只报告不动）
DEPLOYABLE_FILES = tuple(sorted(set(HOT_FILES) | set(COLD_FILES) | set(DOMAIN_FILES) | set(SYNC_ONLY_FILES)
                                | set(PLUGIN_COLD_FILES) | set(PLUGIN_VIEW_FILES)))
RENDERER_FILES = ("overlay.js", "turn-stats.js")   # PixiJS 与主题代码已改为独立签名包按需下载（specs/theme-on-demand.md），主包渲染侧不再有引擎热文件
PYTHON_DAEMON = "zusage.py"
# 按命令行认状态条的常驻进程（pgrep -f 的扩展正则）：脚本方式与模块方式两种启动写法，且以 serve 结尾。
# 行尾空白用 POSIX 字符类 [[:space:]] 而不是 \s：GNU（Linux）与 BSD（macOS）的正则都认前者，后者是各自的扩展。
_DAEMON_PGREP = r"(zusage\.py|-m zusage) serve[[:space:]]*$"
DEFAULT_RUNTIME = "~/.zcode/zcode-token-usage-statusbar"
POLL_S = 5
# 业务域证据轮询：只读监督核自己落盘的证据文件，开销可忽略，用短间隔；清单由监督核在热更节拍核对
DOMAIN_POLL_S = 0.25
DOMAIN_TRANSIENT = ("VALIDATING", "PREPARED", "DRAINING", "SWITCHING", "VERIFYING", "ROLLING_BACK")
DOMAIN_PASSED = ("ACTIVE", "NO_CHANGE")   # NO_CHANGE：清单字节已是第 N 代在用的，没有重复加载
RESTART_MARKER = ".plugin-restart-required"
# 部署来源账：本工具写进运行目录的域文件字节（按工作目录分），下次部署据此认出「这是我自己上次部署的」
ORIGIN_LEDGER = "deploy-origin.json"
ORIGIN_MAX_WORK_DIRS = 8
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
# 要认的是状态条的常驻进程，命令行有两种写法：脚本方式 …python.exe "…\zusage.py" serve，模块方式 …python.exe -B -m zusage serve
# （2026-12-12 起状态条与性能查询链用模块方式；宠物事件通知那条链仍是脚本方式）。两种都认，且必须以 serve 结尾——
# 性能浮层专属的常驻实例是同一条子命令、末尾多一个 --perf 标记（闲置 3 分钟才退），不算在这里：否则开关一次 HUD 就会误报「已更替」。
# PowerShell 单引号串里的 ' 写成 ''
_WIN_DAEMON_QUERY = ("Get-CimInstance Win32_Process"
                     " | Where-Object { $_.CommandLine -match '(zusage\\.py[\"'']?|-m\\s+zusage)\\s+serve\\s*$' }"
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


def origin_sha256(data):
    return hashlib.sha256(data).hexdigest() if data is not None else None


def read_origin(run_dir):
    """部署来源账（<运行目录>/.main-gen/deploy-origin.json）：
    {工作目录绝对路径: {"at": 秒, "files": {文件: {"sha256": …, "transaction": …, "at": 秒}}}}。
    读不到、不是 JSON 或不是对象返回 {}；条目形状不对的在 record_origin 里被丢掉。"""
    try:
        data = json.loads((Path(run_dir) / ".main-gen" / ORIGIN_LEDGER).read_bytes().decode("utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def record_origin(run_dir, work_dir, digests, transaction_id=None, now=None, peers_by_file=None):
    """把这次由 work_dir 写进运行目录的文件字节 {文件: sha256} 记进来源账（原子写）。每个工作目录每个文件
    只留最新一份；最多留 ORIGIN_MAX_WORK_DIRS 个工作目录，最久没部署的先丢。跨工作树合并落地的条目额外记
    peers=[对端工作目录, …]，供后续任意一端继续叠加而不丢对端改动。返回写下的账。"""
    run_dir = Path(run_dir)
    path = run_dir / ".main-gen" / ORIGIN_LEDGER
    ledger = {key: value for key, value in read_origin(run_dir).items()
              if isinstance(value, dict) and isinstance(value.get("files"), dict)}
    now = time.time() if now is None else now
    abs_work = os.path.abspath(os.fspath(work_dir))
    row = ledger.setdefault(abs_work, {"at": now, "files": {}})
    row["at"] = now
    for name, digest in digests.items():
        entry = {"sha256": digest, "transaction": transaction_id, "at": now}
        peers = [os.path.abspath(os.fspath(p)) for p in ((peers_by_file or {}).get(name) or [])
                 if isinstance(p, (str, os.PathLike)) and os.path.abspath(os.fspath(p)) != abs_work]
        if peers:
            entry["peers"] = list(dict.fromkeys(peers))
        row["files"][name] = entry
    while len(ledger) > ORIGIN_MAX_WORK_DIRS:
        del ledger[min(ledger, key=lambda key: ledger[key].get("at") or 0)]
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = bounded_mkstemp(prefix=ORIGIN_LEDGER + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            fd = None
            json.dump(ledger, stream, ensure_ascii=False, indent=1)
            stream.write("\n")
        _replace_retrying(name, path)
    finally:
        if fd is not None:
            os.close(fd)
        _discard_tmp(name)
    return ledger


def prune_stale_origins(run_dir, dry_run=False, log=print):
    """清理来源账里工作树目录已不存在的旧条目（以及存活条目 peers 里的已删工作树）。返回移除的工作树路径列表。
    真清理在部署锁内读改写：与并发部署锁内的 record_origin 互斥，不丢对方刚记的条目；锁被占抛 FileLockBusy。"""
    with contextlib.ExitStack() as stack:
        if not dry_run:
            stack.enter_context(deploy_lock(run_dir, timeout=30.0))
        return _prune_stale_origins(run_dir, dry_run, log)


def _prune_stale_origins(run_dir, dry_run, log):
    run_dir = Path(run_dir)
    path = run_dir / ".main-gen" / ORIGIN_LEDGER
    raw = read_origin(run_dir)
    if not raw:
        log("来源账清理：没有登记任何工作树来源")
        return []
    removed = []
    cleaned = {}
    for wt_dir, value in raw.items():
        if not isinstance(value, dict) or not isinstance(value.get("files"), dict):
            continue
        if not os.path.isdir(wt_dir):
            removed.append(wt_dir)
            continue
        files = {}
        for fname, fentry in value["files"].items():
            if not isinstance(fentry, dict):
                continue
            item = dict(fentry)
            if isinstance(item.get("peers"), list):
                kept_peers = [p for p in item["peers"] if isinstance(p, str) and os.path.isdir(p)]
                if kept_peers:
                    item["peers"] = kept_peers
                else:
                    item.pop("peers", None)
            files[fname] = item
        cleaned[wt_dir] = dict(value, files=files)
    verb = "将清" if dry_run else "已清"
    if removed:
        log(f"来源账清理：{verb} {len(removed)} 个已不存在的工作树来源：")
        for wt_dir in removed:
            log(f"  {wt_dir}")
    else:
        log("来源账清理：没有已删除的陈旧工作树来源")
    if not dry_run and (removed or cleaned != raw) and path.is_file():
        fd, tmp_name = bounded_mkstemp(prefix=ORIGIN_LEDGER + ".", suffix=".tmp", dir=str(path.parent))
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as stream:
                fd = None
                json.dump(cleaned, stream, ensure_ascii=False, indent=1)
                stream.write("\n")
            _replace_retrying(tmp_name, path)
        finally:
            if fd is not None:
                os.close(fd)
            _discard_tmp(tmp_name)
    return removed


def origin_holder(origin, name, run):
    """查找运行目录当前字节在来源账里的最新持有者工作树，返回 (工作树路径, 条目) 或 (None, None)。"""
    if run is None or not isinstance(origin, dict):
        return None, None
    digest = origin_sha256(run)
    best_wt, best_row, best_at = None, None, -1
    for wt_dir, value in origin.items():
        files = value.get("files") if isinstance(value, dict) else None
        row = files.get(name) if isinstance(files, dict) else None
        if isinstance(row, dict) and row.get("sha256") == digest:
            at = row.get("at") if isinstance(row.get("at"), (int, float)) else 0
            if at >= best_at:
                best_wt, best_row, best_at = wt_dir, row, at
    return best_wt, best_row


def deploy_lock_path(run_dir):
    """跨会话 / 跨 worktree 部署互斥锁（放系统临时目录，不污染运行目录顶层文件集）。
    键取运行目录的规范身份（runtime_lock.canonical_path：符号链接折平、不区分大小写的卷取真实拼写、按平台
    归一）——与组合协议的 targetId 同源。早先按字面绝对路径取键，同一个目录的 /var 与 /private/var、或大小写
    不同的拼写会拿到两把不同的「部署锁」：两个进程各拿一把同时过未决闸，后存的清单把先存的未决表盖掉。"""
    return Path(tempfile.gettempdir()) / f"zusage-deploy-hot-{_lock_key(canonical_path(run_dir))}.lock"


def _lock_key(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def _legacy_deploy_lock_path(run_dir):
    """旧键（字面绝对路径）。只为与还在跑的旧版本工具互斥：新版两把都拿，旧版拿得到的那把新版也占着。"""
    key = _lock_key(os.path.normcase(os.path.abspath(os.fspath(run_dir))))
    return Path(tempfile.gettempdir()) / f"zusage-deploy-hot-{key}.lock"


def deploy_lock_paths(run_dir):
    """这次部署要占的锁文件：规范键在前、旧字面键在后（顺序固定，不会反向等死）。
    路径上没有符号链接、拼写也是规范的时候两把键是同一个文件——只列一次：flock 按打开的文件描述计数，
    同一个进程对同一个文件锁两次是自己等自己（真实运行目录正是这种情况，等满超时报「另一个部署正占着部署锁」）。"""
    primary, legacy = deploy_lock_path(run_dir), _legacy_deploy_lock_path(run_dir)
    return (primary,) if primary == legacy else (primary, legacy)


@contextlib.contextmanager
def deploy_lock(run_dir, timeout=30.0):
    """部署锁：清单里的锁全部拿到才算拿到；拿不到抛 FileLockBusy。"""
    with contextlib.ExitStack() as stack:
        for path in deploy_lock_paths(run_dir):
            stack.enter_context(file_lock(path, timeout=timeout))
        yield


def take_sync_lock(stack, target_dir, already_held):
    """取整包可信同步共用的 plugin-runtime.lock。同一个进程只取一次：flock 按打开的文件描述计数，
    已持有再取会自己撞自己。已持有返回 True；取不到抛 FileLockBusy，由调用方决定怎么退出。"""
    if not already_held:
        stack.enter_context(file_lock(Path(target_dir) / "plugin-runtime.lock"))
    return True


# 分片拼接产物规格：(构建脚本相对路径, 分片源目录相对路径, assemble_bytes 参数形态 "src_dir" | "root")
_BUNDLE_SPECS = {
    "overlay.js": ("scripts/build_overlay.py", "src/overlay", "src_dir"),
    "quota-client.cjs": ("scripts/build_quota.py", "src/quota", "src_dir"),
    "model-puller.cjs": ("scripts/build_puller.py", "src/puller", "src_dir"),
    "sysmon-client.cjs": ("scripts/build_sysmon.py", "src/sysmon", "src_dir"),
    "pet-library.cjs": ("scripts/build_pet.py", "src/pet", "src_dir"),
    "market-engine.cjs": ("scripts/build_market.py", "src/market", "root"),
    "extension-view-assets.js": ("scripts/build_assets_view.py", "src/assets-view", "root"),
    "extension-view-community.js": ("scripts/build_community_view.py", "src/community-view", "root"),
}
_BUILDER_CACHE = {}


def _load_builder(work_dir, builder_rel):
    path = Path(work_dir) / builder_rel
    if not path.is_file():
        path = ROOT / builder_rel
    if not path.is_file():
        return None
    key = str(path.resolve())
    mod = _BUILDER_CACHE.get(key)
    if mod is None:
        code = path.read_bytes()   # 2.3-A5：compile 已读字节执行，绕开 __pycache__ 预置读通道
        mod = importlib.util.module_from_spec(importlib.util.spec_from_file_location(
            "deploy_builder_" + hashlib.sha256(key.encode("utf-8")).hexdigest()[:12], path))
        exec(compile(code, str(path), "exec"), mod.__dict__)
        _BUILDER_CACHE[key] = mod
    return mod


def assemble_bundle_from_tree(work_dir, name, builder_root=None):
    """若 work_dir 含 name 对应的分片目录与构建器，在内存中实时拼出产物字节。
    返回 (字节或 None, 错误说明或 None)；没有分片目录或构建脚本时返回 (None, None)。"""
    spec = _BUNDLE_SPECS.get(name)
    if spec is None:
        return None, None
    builder_rel, src_rel, mode = spec
    work_dir = Path(work_dir)
    src_dir = work_dir / src_rel
    if not src_dir.is_dir():
        return None, None
    foreign_builder = builder_root is not None and Path(builder_root) != work_dir
    try:
        mod = _load_builder(builder_root or work_dir, builder_rel)
        if mod is None:
            return None, None
        data, _meta = mod.assemble_bytes(work_dir if mode == "root" else src_dir)
        return data, None
    except FileNotFoundError as exc:
        if foreign_builder:
            return None, None   # 对端工作树用本树的构建脚本拼不出来（例如对端还没有本树新增的分片）：退回对端已提交的根产物
        return None, str(exc) or "缺少分片"   # 本树自己的分片拼不出来：按「分片错误」阻断，不拿过期根产物回退新分片
    except Exception as exc:   # 构建脚本是仓库里的代码：它抛什么都按「分片错误」报，不让 traceback 冒穿规划
        return None, str(exc) or type(exc).__name__


# 六个去注释拼接产物：写运行目录前必须过独立转换验证（2026-12-15 三轮 §7）
_VERIFY_PRODUCTS = frozenset({
    "overlay.js", "quota-client.cjs", "model-puller.cjs", "sysmon-client.cjs",
    "pet-library.cjs", "market-engine.cjs"})

# 验证状态模型（2026-12-16 2.2 §9）：验证要求、实际执行的验证、结论、能否部署分开表达。
# 六产物的部署要求是 VERIFIED_TRANSFORM；两个「概念态」是契约词汇，永不产出（红队三轮 #1）：
# SYNTAX_ONLY 钉住「语法合法≠转换验证」（§10/R02-C），TRUSTED_RELEASE 钉住「可信历史发布需证据源」（§9.2）。
VERIFIED_TRANSFORM = "verified-transform"   # 原文×候选完成完整转换验证（唯一满足部署要求）
TRUSTED_RELEASE = "trusted-release"         # 概念态：部署链没有发布身份证据源，永不发放
SYNTAX_ONLY = "syntax-only"                 # 概念态：永不产出，永不满足部署要求
NO_CHANGE = "no-change"                     # 未发生新的产物写入（计划层 same_union，不进验证账）
BLOCKED = "blocked"                         # 无法满足验证契约：fail-closed，保留原运行文件
NOT_APPLICABLE = "not-applicable"           # 非转换产物，不适用本验证
_verified_candidates = {}   # (name, 原文sha, 候选sha, 等级, 器材指纹) -> (state, detail)
_verified_ready = {}        # (name, 候选sha, 器材指纹) -> True：完整验证通过，install_file 放行（§12）
_derived_originals = {}     # (name, 候选sha, 分片快照摘要) -> bytes | 错误串：_UNSET 路径原文派生
                            #  去重（2.3-F02：键带分片快照摘要，缓存原文可追溯到当前快照）
_verifier_module = None
_verifier_module_fp = None
_verifier_node = None      # --node 转交给独立验证器；None＝验证器自己的默认解析（PATH 上的 node，其次 ZUSAGE_TEST_NODE）


def set_verifier_node(executable):
    """--node 转交给独立转换验证器：裁判与语法预检、取证用同一个 Node（2026-11-28 的「--node 必须接到
    默认语法预检」延伸到 #953 新增的转换验证）。不转交时，PATH 上没有 node 的 Windows 开发机每个拼接产物
    都以「node 不可用」被判 BLOCKED、一个都部署不了。None 恢复验证器默认；已加载的模块立即改写，
    之后按指纹重新加载的模块在 _transform_verifier 里再接一次。"""
    global _verifier_node
    _verifier_node = executable or None
    if _verifier_module is not None:
        _verifier_module.set_node(_verifier_node)


def _transform_verifier():
    """本树的独立验证器（deploy_hot 自身目录，绝不执行对端工作树的验证器材）。
    2.3-F01d：模块单例绑定出生指纹，器材字节变化即重新加载，不得与磁盘脱钩；
    2.3-A5：从已读字节 compile 执行，绕开 __pycache__ 预置读通道（dont_write_bytecode 只禁写）。"""
    global _verifier_module, _verifier_module_fp
    fingerprint = _verifier_fingerprint()
    if _verifier_module is None or _verifier_module_fp != fingerprint:
        path = Path(__file__).resolve().with_name("verify_js_transform.py")
        code = path.read_bytes()
        module = importlib.util.module_from_spec(importlib.util.spec_from_file_location(
            "deploy_hot_transform_verifier", path))
        exec(compile(code, str(path), "exec"), module.__dict__)
        module.set_node(_verifier_node)
        _verifier_module = module
        _verifier_module_fp = fingerprint
    return _verifier_module


_UNSET = object()


def _verifier_fingerprint():
    """验证器材指纹（2.2 §11.1 / 2.3-F01）：验证器＋词法器＋裁判 cjs＋vendored acorn 的字节摘要。
    每次调用现算（4 文件约 0.3MB，毫秒级），进程内不缓存——同进程内器材被改，下一次验证立即
    落入新命名空间，旧证明（含 BLOCKED）自然失效；stat/mtime 不作为安全证据（2.3-F01 要求）。"""
    here = Path(__file__).resolve().parent
    digest = hashlib.sha256()
    for rel in ("js_strip_comments.py", "verify_js_transform.py",
                "verify_js_transform.cjs", Path("vendor") / "acorn" / "acorn.js"):
        try:
            digest.update(hashlib.sha256((here / rel).read_bytes()).digest())
        except OSError:
            digest.update(b"missing:" + str(rel).encode("utf-8"))   # 器材缺失记进指纹；随后真验证会 fail-closed
    return digest.hexdigest()


def _verify_cache_key(name, source, artifact):
    """§11.1 缓存键：产物名＋原文摘要＋候选摘要＋验证等级＋验证器材指纹。
    不同原文、不同等级、验证器材变化后互不共用；没有原文的检查（source 非字节）与完整
    转换验证不同键，杜绝低等级证明被高等级请求复用（§11.2）。"""
    source_sha = hashlib.sha256(source).hexdigest() if isinstance(source, bytes) else ""
    return (name, source_sha, hashlib.sha256(artifact).hexdigest(), "transform", _verifier_fingerprint())


def _mark_install_ready(name, data, fingerprint):
    """§12 写盘绑定：完整转换验证通过时登记「该候选 sha 已验证」，install_file 写盘前核对。
    fingerprint 由调用方传入验证时夹逼确认过的器材指纹，保证账目与证明同命名空间（2.3-F01）。"""
    _verified_ready[(name, hashlib.sha256(data).hexdigest(), fingerprint)] = True


def _install_gate(name, data):
    """§12：六产物写盘前必须仍持有本进程内「同一 sha 候选」的完整转换验证记录。
    指纹现算比对：验证之后器材被改，旧证明在此拦下（2.3-F01）。"""
    if name not in _VERIFY_PRODUCTS:
        return ""
    if not _verified_ready.get((name, hashlib.sha256(data).hexdigest(), _verifier_fingerprint())):
        return ("候选字节没有本进程的完整转换验证记录（验证被跳过、计划后候选被替换或验证器材"
                "已变化），写盘阻断（2.2 §12 / 2.3-F01）")
    return ""


def _parts_digest(parts):
    """分片快照摘要（2.3-F02）：排序后的 (相对路径, 字节摘要) 级联 sha256，作为派生原文的来源身份。"""
    digest = hashlib.sha256()
    for key in sorted(parts):
        digest.update(key.encode("utf-8") + b"\x00")
        digest.update(hashlib.sha256(parts[key]).digest())
    return digest.hexdigest()


def _derive_original(name, tree_root, builder_root):
    """在给定分片快照树里现建未去注释原文（2.2 §7.2：原文与候选必须同源）。
    成功返回 bytes；失败返回错误说明字符串——调用方一律转 bundle-error，
    禁止退化成语法门（§7.4）。root 型构建参数（market-engine 等）在这里按规格分流，
    不得统一传 src_dir。"""
    builder_rel, src_rel, mode = _BUNDLE_SPECS[name]
    src_input = Path(tree_root) if mode == "root" else Path(tree_root) / src_rel
    try:
        builder = _load_builder(builder_root, builder_rel)
        if builder is None:
            raise FileNotFoundError("本树没有该构建器")
        original, _meta = builder.assemble_bytes(src_input, strip_comments=False)
        if original is None:
            raise ValueError("构建器没有产出原文")
        return original
    except TypeError:
        return "构建器缺少 strip_comments 形参（旧签名），无法派生合并原文，拒绝静默跳过"
    except Exception as exc:
        return (f"合并原文派生失败（{exc or type(exc).__name__}）：拿不到同一快照的原文就阻断，"
                "不退化语法门（2.2 §7.4）")


def _verify_bundle_candidate(name, data, work_dir, verify_original=_UNSET):
    """写入运行目录前对「最终候选字节」做独立验证，返回 (state, detail)（2026-12-16 2.2 §9-§11）。
    verify_original 语义：
    - 给定 bytes（本树分片现建 / 并行树合并快照现建）→ 完整转换验证 → VERIFIED_TRANSFORM / BLOCKED；
    - None（产物级合并，拿不出未转换原文）→ BLOCKED：parse-only 不满足转换验证要求，不得宣称通过
      （§10；2.1 的「语法门放行」口径废除）；
    - _UNSET（本树常规部署）→ 本地分片现建原文再完整验证；派生失败 → BLOCKED——2.2 收紧：
      不再静默放行「已提交产物」，无法证明历史产物身份就报阻断（§9.2）。
    构建器在但缺 strip_comments 形参（旧签名）= BLOCKED——静默跳过会整体关掉验证门（2.1 红队一轮 F1）。
    验证结果按 (name, 原文sha, 候选sha, 等级, 器材指纹) 缓存（§11.1）：同输入去重（§11.3 测试 F），
    原文/器材任一不同即重新验证；完整验证通过时同步登记写盘放行（§12）。"""
    if name not in _VERIFY_PRODUCTS or data is None:
        return NOT_APPLICABLE, ""
    if verify_original is None:
        # 防御分支（红队三轮 #4）：现行 union 接线对六个验证产物必带派生原文，此路不可达；
        # 保留以防未来调用方退回「产物级合并」却拿不出原文——届时按 §10 阻断而非语法门放行
        return BLOCKED, "产物级合并拿不出未转换原文，parse-only 不满足转换验证要求（2.2 §10），合并产物阻断"
    if verify_original is not _UNSET:
        key = _verify_cache_key(name, verify_original, data)
        hit = _verified_candidates.get(key)
        if hit is not None:
            return hit
        fingerprint = _verifier_fingerprint()
        try:
            _transform_verifier().verify_artifact(name, verify_original, data)
        except Exception as exc:
            if getattr(exc, "transient", False) or isinstance(exc, (OSError, subprocess.TimeoutExpired)):
                # 瞬时失败（裁判 crash/超时/启动失败）不入账：同进程内重试不被旧错钉死（2.3-F01e）
                return BLOCKED, f"转换验证未通过（瞬时，不入账可直接重试）: {exc}"
            result = (BLOCKED, f"转换验证未通过: {exc}")
            _verified_candidates[key] = result
            return result
        if _verifier_fingerprint() != fingerprint:
            # 2.3-F01 TOCTOU 夹逼：验证前后器材字节不一致 → 结论作废，不入账、不登记写盘放行
            return BLOCKED, "验证器材在验证期间被改动：本结论作废，不入账可直接重试（2.3-F01）"
        result = (VERIFIED_TRANSFORM, "")
        _mark_install_ready(name, data, fingerprint)
        _verified_candidates[key] = result
        return result
    # _UNSET：本树分片现建原文（显式 §7.2 路径；派生失败=阻断，不静默放行）。
    # 2.3-F02：先捕获分片快照并摘要，原文从同一快照物化派生，派生后复核摘要——
    # 缓存键 (name, 候选sha, 快照摘要) 保证缓存原文可追溯到当前快照，不再依赖
    # 「候选相同则原文必同」的未证假设。派生复用 _derive_original（与 union 路径同一实现）。
    spec = _BUNDLE_SPECS.get(name)
    if spec is None:
        return BLOCKED, (f"原文派生失败（产物没有分片规格 {name}）：无法做完整转换验证，"
                         "按 2.2 §9.2 报告阻断")
    try:
        parts = worktree_bundle_parts(work_dir, spec[1])
        parts_digest = _parts_digest(parts)
    except OSError as exc:
        return BLOCKED, (f"原文派生失败（分片快照读取 {exc or type(exc).__name__}）：瞬时 I/O 失败，"
                         "未入缓存可直接重试；按 2.2 §9.2 阻断")
    derived_key = (name, hashlib.sha256(data).hexdigest(), parts_digest)
    derived = _derived_originals.get(derived_key)
    if derived is None:
        try:
            with tempfile.TemporaryDirectory(prefix="zusage-derive-") as tmp_root:
                for part_key, part_data in parts.items():
                    dst = Path(tmp_root) / spec[1] / part_key
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    dst.write_bytes(part_data)
                derived = _derive_original(name, tmp_root, work_dir)
                if isinstance(derived, str):
                    _derived_originals[derived_key] = derived
                    return BLOCKED, derived
                if _parts_digest(worktree_bundle_parts(work_dir, spec[1])) != parts_digest:
                    # 快照在派生期间漂移：原文与「当前分片」不同源，作废不入账（2.3-F02）
                    return BLOCKED, ("分片快照在原文派生期间发生变化（2.3-F02）：本次派生作废不入账，"
                                     "可直接重试")
        except TypeError:
            derived = "转换验证未通过: 构建器缺少 strip_comments 形参（旧签名），拒绝静默跳过"
            _derived_originals[derived_key] = derived
        except OSError as exc:
            # 瞬时 I/O 失败（盘忙、权限抖动）不入缓存：同进程内重试不被旧错钉死
            return BLOCKED, (f"原文派生失败（{exc or type(exc).__name__}）：瞬时 I/O 失败，"
                             "未入缓存可直接重试；按 2.2 §9.2 阻断")
        except Exception as exc:
            derived = (f"原文派生失败（{exc or type(exc).__name__}）：无法做完整转换验证，"
                       "按 2.2 §9.2 报告阻断，不静默信任已提交产物")
            _derived_originals[derived_key] = derived
        else:
            _derived_originals[derived_key] = derived   # 成功派生入缓存（R09 去重主路径）
    if isinstance(derived, str):
        return BLOCKED, derived
    return _verify_bundle_candidate(name, data, work_dir, verify_original=derived)


def read_work_bytes(work_dir, name, builder_root=None):
    """读取工作树待部署字节：存在分片源码时优先实时拼接，防止同目录并行改动分片后旧根产物回退新分片。
    builder_root：构建脚本所在目录，缺省取 work_dir 自己的；读对端工作树时由调用方钉成本树，
    来源账里记的对端路径不执行其下的代码。返回 (字节或 None, 实时重拼的源目录或 None, 分片错误或 None)。"""
    work_dir = Path(work_dir)
    assembled, err = assemble_bundle_from_tree(work_dir, name, builder_root=builder_root)
    if err is not None:
        return None, None, err
    disk = read_bytes(work_dir / source_rel(name))
    if assembled is not None:
        rebuilt = _BUNDLE_SPECS[name][1] if (disk is not None and assembled != disk) else None
        return assembled, rebuilt, None
    return disk, None, None


def worktree_bundle_parts(work_dir, src_rel):
    """读取工作树分片目录下全部常规文件，返回 {相对 src_rel 的 posix 路径: 字节}。"""
    base = Path(work_dir) / src_rel
    parts = {}
    if not base.is_dir():
        return parts
    for root, dirs, files in os.walk(os.fspath(base)):
        dirs.sort()
        for fname in sorted(files):
            full = Path(root) / fname
            if not full.is_symlink() and full.is_file():
                parts[full.relative_to(base).as_posix()] = full.read_bytes()
    return parts


def _git_stdout(repo, *args):
    try:
        proc = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, timeout=30,
                              creationflags=_NO_WINDOW)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return proc.stdout if proc.returncode == 0 else None


_REMOTE_MAIN_REFS = ("refs/remotes/fork/main", "refs/remotes/origin/main", "refs/heads/main")


def git_remote_main(repo):
    """主干引用（fork/main、origin/main、本地 main 依次找第一个存在的）。
    一次 for-each-ref 取齐三个候选（早先每个候选起一个 git 进程）。不做进程内记忆化：--watch 是常驻进程，
    主干在自己活着的时候前进了，缓存会让它用过期的主干顶去算分叉点。"""
    out = _git_stdout(repo, "for-each-ref", "--format=%(refname) %(objectname)", *_REMOTE_MAIN_REFS)
    found = {}
    for line in (out or b"").decode("utf-8", "replace").splitlines():
        parts = line.split()
        if len(parts) == 2:
            found[parts[0]] = parts[1]
    return next((found[ref] for ref in _REMOTE_MAIN_REFS if found.get(ref)), None)


def git_is_ancestor(repo, ancestor, descendant):
    """ancestor 是不是 descendant 的祖先（相等也算）。证明不了一律 False：不是有效提交、不在同一个克隆里、没有 git。
    组合协议用它给同一层的任务排序——分叉点包含了对方提交的任务排在对方之后。"""
    if not ancestor or not descendant:
        return False
    if ancestor == descendant:
        return True
    try:
        proc = subprocess.run(["git", "-C", os.fspath(repo), "merge-base", "--is-ancestor", ancestor, descendant],
                              capture_output=True, timeout=30, creationflags=_NO_WINDOW)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return proc.returncode == 0


def git_fork_base(repo):
    """工作树相对于主干的分叉基线提交（没有主干引用时退回 HEAD）；不是有效 Git 工作树时返回 None。
    有主干引用时直接问 merge-base（git 自己解析 HEAD）：省掉一次 rev-parse。"""
    main_sha = git_remote_main(repo)
    if main_sha:
        merged = _git_stdout(repo, "merge-base", main_sha, "HEAD")
        if merged and merged.strip():
            return merged.decode(errors="replace").strip()
    head = _git_stdout(repo, "rev-parse", "--verify", "-q", "HEAD")
    if not head or not head.strip():
        return None
    return head.decode(errors="replace").strip()


def git_show_blob(repo, rev, rel_path):
    return _git_stdout(repo, "show", f"{rev}:{rel_path}")


def git_blobs(repo, rev, rel_paths):
    """一次子进程读取同一提交里的一批文件：{相对路径: 字节或 None}（提交里没有这个路径就是 None）。
    git cat-file --batch 的输出是「<对象号> <类型> <大小> LF <内容> LF」，路径不存在时是「<输入> missing LF」。
    读不出、解析不了的一律按 None：调用方把它当作「基线里没有这个文件」。"""
    wanted = sorted(set(rel_paths))
    if not wanted:
        return {}
    feed = "".join("%s:%s\n" % (rev, rel) for rel in wanted).encode("utf-8")
    try:
        proc = subprocess.run(["git", "-C", os.fspath(repo), "cat-file", "--batch"], input=feed, capture_output=True,
                              timeout=60, creationflags=_NO_WINDOW)
    except (OSError, subprocess.TimeoutExpired):
        return {rel: None for rel in wanted}
    if proc.returncode != 0:
        return {rel: None for rel in wanted}
    out, pos, rows = proc.stdout, 0, {}
    for rel in wanted:
        end = out.find(b"\n", pos)
        if end < 0:
            rows[rel] = None
            continue
        parts = out[pos:end].decode("utf-8", "replace").split()
        pos = end + 1
        if len(parts) >= 3 and parts[1] in ("blob", "commit", "tag"):
            size = int(parts[2])
            rows[rel] = out[pos:pos + size]
            pos += size + 1
        else:
            rows[rel] = None   # missing（或 tree：不是文件内容，按没有处理）
    return rows


def git_tree_parts(repo, rev, src_rel):
    """一次性读取 rev 提交下 src_rel 子树内的全部分片字节，返回 {相对 src_rel 的 posix 路径: 字节}。"""
    raw = _git_stdout(repo, "archive", "--format=tar", rev, "--", src_rel)
    if not raw:
        return {}
    prefix = src_rel.strip("/") + "/"
    parts = {}
    try:
        with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as tf:
            for member in tf.getmembers():
                if member.isfile() and member.name.startswith(prefix):
                    extracted = tf.extractfile(member)
                    if extracted is not None:
                        parts[member.name[len(prefix):]] = extracted.read()
    except (tarfile.TarError, OSError):
        return {}
    return parts


def git_merge_bytes(ours, base, theirs):
    """在临时目录调用 git merge-file 做内存级三方合并。返回 (是否无冲突, 合并后字节或 None)。"""
    with tempfile.TemporaryDirectory(prefix="zusage-merge-") as tmp:
        p_ours = Path(tmp) / "ours"
        p_base = Path(tmp) / "base"
        p_theirs = Path(tmp) / "theirs"
        p_ours.write_bytes(ours)
        p_base.write_bytes(base)
        p_theirs.write_bytes(theirs)
        try:
            proc = subprocess.run(["git", "merge-file", "-p", "--quiet", str(p_ours), str(p_base), str(p_theirs)],
                                  capture_output=True, timeout=30, creationflags=_NO_WINDOW)
        except (OSError, subprocess.TimeoutExpired):
            return False, None
        return (True, proc.stdout) if proc.returncode == 0 else (False, None)


def plan_union_merge(name, work_dir, work_bytes, run_bytes, origin, drop_stale=False):
    """当运行目录字节不在当前基线内时，尝试用来源账做同工作树识别或跨工作树三方合并叠加。
    drop_stale=True 时允许剔除来源账里目录已不存在的旧工作树并接管其部署字节（外部未入账热修照旧受保护）。
    返回字典，status 取值：
      - own：本工作树上次单独部署（或经 drop_stale 释放已删对端后接管）的字节，可直接覆盖
      - union：已将活跃并行工作树的未合入改动三方合并进 bytes，附带 peers
      - same_union：合并后的字节与运行目录当前字节完全一致（本树未改或已包含），直接跳过不重写
      - conflict：与某个并行工作树同行冲突，附带 peer / where
      - bundle-error：读对端拼接产物失败或合并后拼接失败，附带 peer / error，按「分片错误」阻断
      - protected / protected_missing：不在来源账内，或对端工作树已删除 / 非 Git 仓库，保持原样受保护
    """
    abs_here = os.path.abspath(os.fspath(work_dir))
    own = own_deployments(origin, work_dir)
    if deployed_from_here(name, run_bytes, own):
        prev_peers = [os.path.abspath(os.fspath(p)) for p in (own.get(name, {}).get("peers") or [])
                      if isinstance(p, str) and os.path.abspath(os.fspath(p)) != abs_here]
        if not prev_peers:
            return {"status": "own"}
        candidate_peers = list(dict.fromkeys(prev_peers))
    else:
        holder_wt, holder_row = origin_holder(origin, name, run_bytes)
        if holder_wt is None:
            return {"status": "protected"}
        raw_peers = [holder_wt] + list((holder_row or {}).get("peers") or [])
        candidate_peers = []
        for peer in raw_peers:
            if isinstance(peer, str):
                abs_peer = os.path.abspath(os.fspath(peer))
                if abs_peer != abs_here and abs_peer not in candidate_peers:
                    candidate_peers.append(abs_peer)
        if not candidate_peers:
            return {"status": "own"}

    if drop_stale:
        candidate_peers = [p for p in candidate_peers if os.path.isdir(p)]
        if not candidate_peers:
            return {"status": "own"}
    for peer_wt in candidate_peers:
        if not os.path.isdir(peer_wt):
            return {"status": "protected_missing", "holder": peer_wt}
    cur_base = git_fork_base(work_dir)
    if cur_base is None:
        return {"status": "protected", "holder": candidate_peers[0]}
    cur_main = git_remote_main(work_dir)
    evolve_to_main = bool(cur_main and cur_main != cur_base)
    peer_bases = []
    for peer_wt in candidate_peers:
        p_base = git_fork_base(peer_wt)
        if p_base is None:
            return {"status": "protected", "holder": peer_wt}
        peer_bases.append((peer_wt, p_base))

    def _apply_part_deltas(target_parts, base_parts, src_parts, err_peer, src_rel):
        for key in [k for k in sorted(set(base_parts) | set(src_parts)) if src_parts.get(k) != base_parts.get(k)]:
            b_data, p_data, m_data = base_parts.get(key), src_parts.get(key), target_parts.get(key)
            if p_data is None:
                if m_data is None or m_data == b_data:
                    target_parts.pop(key, None)
                else:
                    return {"status": "conflict", "peer": err_peer, "where": f"{src_rel}/{key}"}
            elif b_data is None:
                if m_data is None or m_data == p_data:
                    target_parts[key] = p_data
                else:
                    ok, out = git_merge_bytes(m_data, b"", p_data)
                    if not ok:
                        return {"status": "conflict", "peer": err_peer, "where": f"{src_rel}/{key}"}
                    target_parts[key] = out
            else:
                if m_data is None:
                    return {"status": "conflict", "peer": err_peer, "where": f"{src_rel}/{key}"}
                if m_data != p_data:
                    ok, out = git_merge_bytes(m_data, b_data, p_data)
                    if not ok:
                        return {"status": "conflict", "peer": err_peer, "where": f"{src_rel}/{key}"}
                    target_parts[key] = out
        return None

    spec = _BUNDLE_SPECS.get(name)
    if spec is not None:
        _builder_rel, src_rel, _mode = spec
        if (Path(work_dir) / src_rel).is_dir() and all((Path(p) / src_rel).is_dir() for p, _ in peer_bases):
            cur_parts = worktree_bundle_parts(work_dir, src_rel)
            if evolve_to_main:
                # 当前工作树分叉早于 main 时（install-release.md §2）：先把本树相对自身分叉基线的改动演进到最新 main，再叠加对端
                merged_parts = git_tree_parts(work_dir, cur_main, src_rel)
                cbase_parts = git_tree_parts(work_dir, cur_base, src_rel)
                err_row = _apply_part_deltas(merged_parts, cbase_parts, cur_parts, str(work_dir), src_rel)
                if err_row is not None:
                    return err_row
            else:
                merged_parts = dict(cur_parts)
            active_peers = []
            fallback_single = False
            for peer_wt, peer_base in peer_bases:
                base_parts = git_tree_parts(peer_wt, peer_base, src_rel)
                peer_parts = worktree_bundle_parts(peer_wt, src_rel)
                if peer_parts == base_parts:
                    peer_raw = read_bytes(Path(peer_wt) / source_rel(name))
                    base_raw = git_show_blob(peer_wt, peer_base, source_rel(name))
                    if peer_raw is not None and peer_raw != base_raw:
                        fallback_single = True
                        break
                    continue
                err_row = _apply_part_deltas(merged_parts, base_parts, peer_parts, peer_wt, src_rel)
                if err_row is not None:
                    return err_row
                active_peers.append(peer_wt)
            if not fallback_single:
                verify_original = None
                if merged_parts == cur_parts:
                    merged_bytes = work_bytes
                else:
                    try:
                        with tempfile.TemporaryDirectory(prefix="zusage-bundle-") as tmp_root:
                            for key, data in merged_parts.items():
                                dst = Path(tmp_root) / src_rel / key
                                dst.parent.mkdir(parents=True, exist_ok=True)
                                dst.write_bytes(data)
                            merged_bytes, err = assemble_bundle_from_tree(tmp_root, name, builder_root=work_dir)
                            if err is not None or merged_bytes is None:
                                return {"status": "bundle-error", "peer": (active_peers or candidate_peers)[-1],
                                        "error": err or f"{src_rel} 拼接失败"}
                            # R01（2026-12-16 2.2 §7.2）：合并原文必须与合并候选出自同一份快照，
                            # 且在临时目录存续期内现建——2.1 在 with 块外读已销毁的 tmp_root，
                            # 异常被吞掉后所有分片合并都静默退化成了语法门。派生失败现在按 bundle-error 阻断。
                            if name in _VERIFY_PRODUCTS:
                                verify_original = _derive_original(name, tmp_root, work_dir)
                                if isinstance(verify_original, str):
                                    return {"status": "bundle-error", "peer": (active_peers or candidate_peers)[-1],
                                            "error": verify_original}
                    except OSError as exc:
                        # §7.3：临时目录创建/物化失败（盘满等）按 bundle-error 阻断，不让 traceback 冒穿规划
                        return {"status": "bundle-error", "peer": (active_peers or candidate_peers)[-1],
                                "error": f"合并快照临时目录不可用（{exc}），阻断（2.2 §7.3）"}
                if merged_bytes == run_bytes:
                    return {"status": "same_union", "peers": active_peers}
                if name in _VERIFY_PRODUCTS and verify_original is None:
                    # merged_parts == cur_parts：分片集合没变，合并快照即本树分片，原文直接现建
                    verify_original = _derive_original(name, work_dir, work_dir)
                    if isinstance(verify_original, str):
                        return {"status": "bundle-error", "peer": (active_peers or candidate_peers)[-1],
                                "error": verify_original}
                return {"status": "union", "bytes": merged_bytes, "peers": active_peers,
                        "verify_original": verify_original}

    rel = source_rel(name)
    merged_bytes = work_bytes
    if evolve_to_main:
        main_blob = git_show_blob(work_dir, cur_main, rel)
        cbase_blob = git_show_blob(work_dir, cur_base, rel)
        if main_blob is not None and main_blob != cbase_blob and merged_bytes != main_blob:
            ok, out = git_merge_bytes(main_blob, b"" if cbase_blob is None else cbase_blob, merged_bytes)
            if not ok:
                return {"status": "conflict", "peer": "main", "where": rel}
            merged_bytes = out
    active_peers = []
    for peer_wt, peer_base in peer_bases:
        b_data = git_show_blob(peer_wt, peer_base, rel)
        p_data, _rebuilt, p_err = read_work_bytes(peer_wt, name, builder_root=work_dir)
        if p_err is not None:
            return {"status": "bundle-error", "peer": peer_wt, "error": p_err}
        if p_data is None or p_data == b_data:
            continue
        if p_data != merged_bytes:
            ok, out = git_merge_bytes(merged_bytes, b"" if b_data is None else b_data, p_data)
            if not ok:
                return {"status": "conflict", "peer": peer_wt, "where": rel}
            merged_bytes = out
        active_peers.append(peer_wt)
    if merged_bytes == run_bytes:
        return {"status": "same_union", "peers": active_peers}
    return {"status": "union", "bytes": merged_bytes, "peers": active_peers}


def own_deployments(origin, work_dir):
    """来源账里属于这个工作目录的 {文件: 条目}。"""
    row = (origin or {}).get(os.path.abspath(os.fspath(work_dir)))
    files = row.get("files") if isinstance(row, dict) else None
    return files if isinstance(files, dict) else {}


def deployed_from_here(name, run, own):
    """运行目录里的字节是不是本工作目录上次经本工具写进去的（来源账里记着同样的摘要）。"""
    row = own.get(name)
    return isinstance(row, dict) and run is not None and row.get("sha256") == origin_sha256(run)


def domain_owner(registry):
    """{域文件: 组}。registry 是运行目录引导层登记的业务域 {组: [文件, …]}。"""
    return {name: group for group, files in (registry or {}).items() for name in files}


# 整组规则下让整组不部署的步骤状态：受保护、合并冲突、分片错误、工作树里没有、引导层没登记、冷文件或可信同步文件
DOMAIN_CLOSURE_BLOCKERS = ("protected", "conflict", "bundle-error", "missing", "unregistered", "not-in-ledger", "cold", "synced")


def make_plan(names, work_dir, run_dir, baseline_of, registry=None, origin=None, explicit_names=None, real_git=False,
              drop_stale=False):
    """registry：运行目录引导层登记的业务域 {组: [文件, …]}；None 表示引导层没有主进程监督核。
    origin：部署来源账（read_origin）；按基线判成受保护时，再识别本工作目录上次部署或与并行活跃工作树做三方合并。
    real_git=True 时对未显式点名且本工作树相对自身分叉基线完全未改、仅落后于更新的远端 main 的文件跳过回退。
    业务域按整组规划：清单必须列出全组文件，所以组内没点名的兄弟文件（steps 里标 auto）与工作树不同时
    一并纳入；组内任一文件的状态落在 DOMAIN_CLOSURE_BLOCKERS 里，整组的待部署步骤带 closure=[肇因文件]，
    调用方据此一个都不写、也不发布清单（不部署半组）。"""
    work_dir, run_dir = Path(work_dir), Path(run_dir)
    owner = domain_owner(registry)
    explicit_set = set(explicit_names or ())
    fork_base_sha = git_fork_base(work_dir) if real_git else None
    main_sha = git_remote_main(work_dir) if (real_git and fork_base_sha) else None
    behind_main_check = bool(fork_base_sha and main_sha and fork_base_sha != main_sha)
    steps = []

    def _untouched_behind_main(name, work_bytes):
        if not behind_main_check or name in explicit_set:
            return False
        spec = _BUNDLE_SPECS.get(name)
        if spec is not None and (work_dir / spec[1]).is_dir():
            if worktree_bundle_parts(work_dir, spec[1]) != git_tree_parts(work_dir, fork_base_sha, spec[1]):
                return False
            main_blob = git_show_blob(work_dir, main_sha, source_rel(name))
            return main_blob is not None and main_blob != work_bytes
        fork_blob = git_show_blob(work_dir, fork_base_sha, source_rel(name))
        main_blob = git_show_blob(work_dir, main_sha, source_rel(name))
        return fork_blob is not None and work_bytes == fork_blob and main_blob is not None and main_blob != work_bytes

    def one(name, group=None, auto=False):
        step = {"name": name, "action": None, "work": None, "run": None}
        if group:
            step["group"] = group
        if auto:
            step["auto"] = True
        if name in COLD_FILES:
            step["action"] = "cold"
        elif name in SYNC_ONLY_FILES:
            step["action"] = "synced"
        else:
            work_bytes, rebuilt, bundle_err = read_work_bytes(work_dir, name)
            step["work"] = work_bytes
            step["run"] = read_bytes(run_dir / name)
            if rebuilt:
                step["rebuilt"] = rebuilt
            if name in DOMAIN_FILES and registry is None:
                step["action"] = "unsupported"   # 引导层没有监督核：域文件只是惰性文件
            elif name in DOMAIN_FILES and name not in owner:
                step["action"] = "unregistered"   # 引导层没登记它所在的组
            elif name not in _LEDGER_FILES and name not in _LEDGER_PLUGIN_ONLY:
                step["action"] = "not-in-ledger"   # 引导层登记了它，但它不在分发台账里
            elif bundle_err is not None:
                step["action"], step["error"] = "bundle-error", bundle_err
            elif step["work"] is None:
                step["action"] = "missing"
            else:
                rel = source_rel(name)
                baselines = baseline_of(rel)
                step["action"] = classify(step["work"], step["run"], baselines)
                if step["action"] == "deploy" and step["run"] is not None and _untouched_behind_main(name, step["work"]):
                    step["action"], step["behind_main"] = "same", True
                elif step["action"] == "protected":
                    union = plan_union_merge(name, work_dir, step["work"], step["run"], origin, drop_stale=drop_stale)
                    if union["status"] == "own":
                        step["action"], step["origin"] = "deploy", "own"
                    elif union["status"] == "union":
                        step["action"], step["work"] = "deploy", union["bytes"]
                        step["origin"] = "union" if union["peers"] else "own"
                        if union.get("verify_original") is not None:
                            step["verify_original"] = union["verify_original"]
                        if union["peers"]:
                            step["union_peers"] = union["peers"]
                    elif union["status"] == "same_union":
                        step["action"], step["origin"] = "same", "union"
                        if union["peers"]:
                            step["union_peers"] = union["peers"]
                    elif union["status"] == "conflict":
                        step["action"] = "conflict"
                        step["conflict_peer"] = union["peer"]
                        step["conflict_where"] = union["where"]
                    elif union["status"] == "bundle-error":
                        step["action"] = "bundle-error"
                        step["error"] = f"并行工作树 {_peer_label(union['peer'])}：{union['error']}"
                    elif union.get("holder"):
                        step["protected_holder"] = union["holder"]
        if step["action"] == "deploy":
            # 最终候选字节（含并行树合并产物）写盘前必须过独立验证（2.1 §7；2026-12-16 2.2 §9 状态模型）：
            # 合并步携带了合并快照原文（含 evolve_to_main 且无 peers 时 origin 记 own 的情形，红队一轮 F2）
            # 就用之；产物级合并没有原文（显式 None）→ BLOCKED；本树常规部署走本地派生（_UNSET）。
            # 只有 VERIFIED_TRANSFORM 保持 deploy，BLOCKED 转 bundle-error 保留原运行文件。
            if step.get("origin") == "union" or "verify_original" in step:
                verify_state, verify_detail = _verify_bundle_candidate(
                    name, step["work"], work_dir, verify_original=step.get("verify_original"))
            else:
                verify_state, verify_detail = _verify_bundle_candidate(name, step["work"], work_dir)
            step["verify_state"] = verify_state
            if verify_state == BLOCKED:
                step["action"], step["error"] = "bundle-error", verify_detail
        return step

    for name in names:
        steps.append(one(name, owner.get(name)))
    by_name = {step["name"]: step for step in steps}
    for group in sorted({step["group"] for step in steps if step.get("group")}):
        for sibling in registry[group]:
            if sibling not in by_name:
                step = one(sibling, group, auto=True)
                by_name[sibling] = step
                steps.append(step)
        blockers = [step["name"] for step in steps
                    if step.get("group") == group and step["action"] in DOMAIN_CLOSURE_BLOCKERS]
        if blockers:
            for step in steps:
                if step.get("group") == group:
                    step["closure"] = list(blockers)
    return steps


_DESCRIBE = {
    "same": "相同    {name}",
    "deploy": "待部署  {name}",
    "protected": "受保护  {name}：运行目录里的字节不等于 HEAD、fork/main 或 merge-base 的版本，视为领先或被热修，不动",
    "conflict": "合并冲突 {name}",
    "bundle-error": "分片错误 {name}",
    "cold": "冷文件  {name}：完全重启才生效，走可信同步，不在本脚本范围",
    "synced": "可信同步 {name}：整包同步负责的文件，不在选择性部署范围",
    "missing": "工作树里没有 {name}，跳过",
    "unsupported": "引导层不支持 {name}：运行目录的引导层没有主进程监督核，域文件只是惰性文件，不部署（先走整包升级）",
    "unregistered": "未登记  {name}：运行目录的引导层没有登记它所在的业务域（先部署带登记的新引导层并重启），不部署",
    "not-in-ledger": "台账外  {name}：运行目录的引导层登记了它，但它不在分发台账（sync_plugin.py）里，整组不部署",
}


def _peer_label(peer_path):
    p = Path(peer_path)
    return f"{p.parent.name}/{p.name}" if p.parent.name else p.name


def describe(step):
    name = step["name"] + ("（同组补齐）" if step.get("auto") else "")
    rebuilt = f"［从 {step['rebuilt']} 实时拼接最新分片］" if step.get("rebuilt") else ""
    if step["action"] == "deploy" and step.get("closure"):
        return f"闭包不全  {name}：同组的 {' '.join(step['closure'])} 受保护、缺失、冲突、分片错误或未登记，整组不部署{rebuilt}"
    if step["action"] == "deploy" and step.get("origin") == "union":
        peers = "、".join(_peer_label(p) for p in (step.get("union_peers") or []))
        return f"待部署  {name}（与并行工作树 {peers} 自动三方合并叠加）{rebuilt}"
    if step["action"] == "deploy" and step.get("origin") == "own":
        return f"待部署  {name}（运行目录里是本工作目录上次经本工具部署的字节，可覆盖）{rebuilt}"
    if step["action"] == "same" and step.get("origin") == "union":
        peers = "、".join(_peer_label(p) for p in (step.get("union_peers") or []))
        note = f"（已含并行工作树 {peers} 的改动，保留不动）" if peers else ""
        return f"相同    {name}{note}"
    if step["action"] == "same" and step.get("behind_main"):
        return f"相同    {name}（本工作树分叉后未改此文件且落后于 main，保留运行目录新版不回退）"
    if step["action"] == "conflict":
        return (f"合并冲突 {name}：与并行工作树 {_peer_label(step['conflict_peer'])} 在 {step['conflict_where']} "
                "存在同行冲突，运行文件保持不动")
    if step["action"] == "bundle-error":
        return f"分片错误 {name}：{step.get('error')}，停止部署"
    if step["action"] == "protected" and step.get("protected_holder"):
        return (f"受保护  {name}：运行目录里的字节由工作树 {step['protected_holder']} 部署但当前无法自动合并"
                "（若该工作树已删除，加 --drop-stale-origins 释放），不动")
    return _DESCRIBE[step["action"]].format(name=name) + rebuilt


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


_PYC_VERIFY = r"""
import importlib.util, struct, sys
src = sys.argv[1]
pyc = importlib.util.cache_from_source(src)
with open(pyc, "rb") as f:
    magic, flags, held = struct.unpack("<4sI8s", f.read(16))   # 头 16 字节：魔数 4、标志 4、源码哈希 8
with open(src, "rb") as f:
    data = f.read()
valid = flags == 0b11 and held == importlib.util.source_hash(data)   # 0b11 = CHECKED_HASH：标志位带「按哈希校验」，缓存头存源码内容的哈希
print(pyc if valid else "")   # 只在缓存确实与源码内容匹配时输出缓存路径
"""
_PYC_CODE = ("import sys, py_compile\n"
             "py_compile.compile(sys.argv[1], doraise=True, invalidation_mode=py_compile.PycInvalidationMode.CHECKED_HASH)\n"
             + _PYC_VERIFY)   # 在宿主解释器里跑：先编译（原子写入 __pycache__/<名>.cpython-<版本>.pyc），再核对



def host_python(run_dir):
    """宿主启动内核用的解释器：运行目录 config.json 的 python_path（inject-main 解析器的首选候选，与在跑的
    常驻进程同一个）。配置缺失、路径不存在或跑不起来 → 退回本工具自己的解释器（缓存标签可能对不上宿主：
    对不上时 Python 自动重新编译，只是慢，不会出错）。返回 (路径或 None, 说明)。"""
    cfg = Path(run_dir) / "config.json"
    want = None
    try:
        want = json.loads(cfg.read_text(encoding="utf-8")).get("python_path")
    except (OSError, ValueError, AttributeError):
        want = None
    for py, why in ((want, "config.json 的 python_path"), (sys.executable, "本工具自己的解释器")):
        if not isinstance(py, str) or not py or not os.path.isfile(py):   # 配置损坏（不是字符串）也只是用不了它，不当场崩
            continue
        try:
            proc = subprocess.run([py, "-B", "-c", "import sys; print(sys.implementation.cache_tag)"],
                                  capture_output=True, encoding="utf-8", errors="replace", timeout=30,
                                  creationflags=_NO_WINDOW)
        except (OSError, subprocess.TimeoutExpired):
            continue
        if proc.returncode == 0 and proc.stdout.strip():
            return py, f"{why}，{proc.stdout.strip()}"
    return None, "找不到能用的 Python 解释器"


def refresh_pyc(run_dir, name, py):
    """给刚部署的 .py 刷新字节码缓存，返回 (是否有效, 说明)。

    为什么要有这一步（2026-12-12 实测）：主进程一律用 `python -B` 起内核（-B 只是不写缓存，有缓存照读）。
    缓存与源码对不上，Python 就现场把 1.9 万行的 zusage.py 重新编译一遍——峰值内存 101MB、加载 140–290ms；
    读到有效缓存只要 29MB、38ms。此前部署只换源码不刷新缓存，每次部署内核之后所有内核进程（状态条常驻、
    HUD 的一次性查询）都退回现场编译，直到有别的不带 -B 的运行碰巧重新生成。失败不影响部署本身。

    缓存用「源码内容哈希」校验（CHECKED_HASH），不用 Python 默认的「修改时间＋文件大小」：默认方式下，
    同一秒内、长度相同的重新部署会被判成「缓存还有效」，内核就拿着旧字节码跑（2026-12-12 写用例时实测到）。
    内容哈希只认内容：别的会话手工换装内核后没刷新缓存，Python 也一定重新编译。"""
    if py is None:
        return False, "没有可用的 Python 解释器"
    src = Path(run_dir) / name
    try:
        proc = subprocess.run([py, "-B", "-c", _PYC_CODE, str(src)], capture_output=True, encoding="utf-8",
                              errors="replace", timeout=120, creationflags=_NO_WINDOW)
    except (OSError, subprocess.TimeoutExpired) as exc:
        return False, f"编译没跑成：{exc}"
    if proc.returncode != 0:
        return False, "编译失败：" + (proc.stderr or "").strip()[-300:]
    pyc = proc.stdout.strip()
    if not pyc:
        return False, "缓存已写出但与源码对不上（内容对不上），内核下次启动会现场编译"
    return True, Path(pyc).name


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


def python_closure(run_dir):
    """常驻内核（入口 zusage.py）的本地依赖闭包：AST 解析每个已部署文件的全部本地导入——守卫过的可选导入也算
    （在盘就会被加载）——传递展开。返回排序后的文件名列表（含入口）。只读、不执行任何 Python。"""
    local = {n for n in (*_LEDGER_FILES, *_LEDGER_PLUGIN_ONLY) if n.endswith(".py") and "/" not in n}
    seen, stack = [], [PYTHON_DAEMON]
    while stack:
        name = stack.pop()
        if name in seen:
            continue
        seen.append(name)
        data = read_bytes(Path(run_dir) / name)
        if data is None:
            continue
        try:
            tree = ast.parse(data)
        except (SyntaxError, ValueError):
            continue
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                roots = [alias.name.split(".")[0] for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
                roots = [node.module.split(".")[0]]
            else:
                continue
            stack.extend(root + ".py" for root in roots if root + ".py" in local and root + ".py" not in seen)
    return sorted(seen)


def write_py_closure(run_dir):
    """把常驻闭包原子写进 <运行目录>/.main-gen/py-closure.json：主进程的热更检查据此盯整条闭包（改 usage_stats.py
    或 token_pricing.py 不再需要 touch 入口），常驻进程的 ready 记录也按它算加载摘要。返回写下的文件列表。"""
    files = python_closure(run_dir)
    path = Path(run_dir) / ".main-gen" / "py-closure.json"
    row = {"schema": 1, "entry": PYTHON_DAEMON, "files": files, "at": time.time()}
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = bounded_mkstemp(prefix="py-closure.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            fd = None
            json.dump(row, stream, ensure_ascii=False)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        _replace_retrying(name, path)
    finally:
        if fd is not None:
            os.close(fd)
        _discard_tmp(name)
    return files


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
        # 闭包只看代码：其余文件（锁文件、配置、字节码缓存…）一个字节都不读。业务域部署在
        # plugin-runtime.lock 锁内做预演，Windows 的 msvcrt 锁是强制锁——读自己正持着的锁文件就是
        # PermissionError，整批部署带栈中止（每日巡检 WDA-245）
        if not name.endswith(".py") and not (name.endswith((".cjs", ".js")) and name not in view_files):
            continue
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
    locked / unverified / error / verify（detail 带 rollback_conflict）/ rolled_back / rollback_failed；
    error 与 verify 三态可能发生在替换之后（回读/现场判定），此时备份已留在原处。created_backups 是可选列表：
    本次运行成功留下的备份名记进去，供同一轮的 --prune-backups 永不删刚创建的备份。"""
    name = step["name"]
    target = Path(run_dir) / name
    expected = step["run"]
    try:
        old_stat = target.stat() if expected is not None else None
    except OSError as exc:
        # 2.3-A5：悬空符号链接等 stat 失败按受阻收口，不让 OSError 冒穿批次
        return "error", f"运行文件无法 stat（{exc}），没有覆盖"
    if old_stat is not None and not os.access(target, os.W_OK):
        # 只读的运行文件：Windows 上 os.replace 对它抛 WinError 5。当成用户留的保护，不动
        return "readonly", "运行文件是只读的，视为受保护，没有覆盖"
    fd, tmp_name = bounded_mkstemp(prefix=f".{name}.", dir=str(run_dir), suffix="".join(Path(name).suffixes))
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(step["work"])
            handle.flush()
            os.fsync(handle.fileno())   # 断电后运行文件不能是空的或半截的：那既非前镜像也非后镜像，接管者只能落「需恢复」
        ok, detail = check(tmp, name)
        if not ok:
            return "syntax", detail
        # 写前比对：宿主更新或别的会话可能在甄别之后改写了运行目录，不一致就停下
        if read_bytes(target) != expected:
            return "race", "运行文件在甄别之后被别处改写，已停下，没有覆盖"
        # 写盘终检（2026-12-16 2.2 §12）：验证账里必须仍持有「这批字节」的完整转换验证记录——
        # 计划、锁等待、锁内重规划之后候选若被换过，这里核对不上就停下（运行文件保持原样）
        gate_detail = _install_gate(name, step["work"])
        if gate_detail:
            return "unverified", gate_detail
        backup = None
        backup_sha256 = None
        if old_stat is not None:
            # 语法检查过了才备份：失败的部署不在运行目录里留 .pre-* 文件
            backup = target.with_name(f".pre-{reason}-{stamp}-{name}")
            try:
                shutil.copy2(target, backup)
                try:
                    with open(backup, "rb") as held:
                        os.fsync(held.fileno())   # 备份是人工恢复与归属取证的来源：内容已回读核对，落盘只是加固，失败不算错
                except OSError:
                    pass
            except OSError as exc:
                _discard_tmp(str(backup))
                return "error", f"备份创建失败（{exc}），没有覆盖"
            backup_data = read_bytes(backup)
            if backup_data is None:
                _discard_tmp(str(backup))
                return "error", "备份创建后不可读，没有覆盖"
            backup_sha256 = hashlib.sha256(backup_data).hexdigest()   # 2.3-F03 恢复源身份（2.3-rt1 F-RT4 防 None）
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
        fsync_dir(run_dir)   # 目录项落盘：这次替换不会被断电退回旧文件名
    finally:
        if tmp.exists():
            _discard_tmp(str(tmp))
    if read_bytes(target) != step["work"]:
        # 写后回读不一致（2.3-F03）：替换成功后目标已无法证明仍属于本事务——盲恢复可能覆盖
        # 第三方刚写入的合法内容（2.3 红队 F03 竞态实锤），因此绝不自动覆盖，按现场判定三态：
        # rolled_back＝目标已是先前的原字节；rollback_conflict＝第三方/未知内容，保留现场；
        # rollback_failed＝现场不可读或恢复源不可信。备份保留在原处，供人工恢复与取证。
        try:
            current = read_bytes(target)
        except OSError as exc:
            return "verify", (f"写后回读与要部署的字节不一致；rollback_failed：回读现场失败（{exc}），"
                              "保留现场，备份可人工恢复")
        if current == step["work"]:
            # 2.3-rt1 F-RT5：与正常 ok 同样保障 mtime 前推，否则热重载可能漏看本次部署
            if old_stat is not None and target.stat().st_mtime <= old_stat.st_mtime:
                bump = max(time.time(), old_stat.st_mtime + 1)
                os.utime(target, (bump, bump))
            return "ok", "写后回读瞬时异常，二读与部署字节一致"
        if current == expected:
            return "rolled_back", ("写后回读与要部署的字节不一致；rolled_back：运行文件已是先前的原字节"
                                   "（替换未生效或被并发还原），未做覆盖写，备份保留")
        state, marker = "verify", "rollback_conflict：回读不一致且内容来自本事务之外，保留现场未覆盖"
        if backup is not None:
            try:
                backup_data = read_bytes(backup)
                if backup_data is None:
                    raise OSError("备份文件已消失")
                if hashlib.sha256(backup_data).hexdigest() != backup_sha256:
                    state, marker = "rollback_failed", ("rollback_failed：备份在保留期间被改动，"
                                                        "恢复源不可信；现场保留")
                else:
                    marker += f"；备份 {backup.name} 可人工恢复"
            except OSError as exc:
                state, marker = "rollback_failed", f"rollback_failed：备份不可读（{exc}）；现场保留"
        else:
            marker += "；无备份可用（新建场景），现场内容保留"
        return state, "写后回读与要部署的字节不一致；" + marker
    # 热重载按 mtime 轮询；时钟粒度粗时新 mtime 可能等于旧的，确保它前进
    if old_stat is not None and target.stat().st_mtime <= old_stat.st_mtime:
        bump = max(time.time(), old_stat.st_mtime + 1)
        os.utime(target, (bump, bump))
    return "ok", f"备份 {backup.name}" if backup else "运行目录里原本没有这个文件，新建"


def backup_targets():
    """本工具备份名的文件名段全集：可部署热文件 + 业务域文件 + 冷文件 + 插件面文件（install-release.md §2 模板的 <文件名>）。
    长度降序排列，优先匹配长文件名，避免前缀文件名互相遮挡。"""
    return sorted(set(HOT_FILES) | set(DOMAIN_FILES) | set(COLD_FILES) | set(PLUGIN_COLD_FILES) | set(PLUGIN_VIEW_FILES),
                  key=len, reverse=True)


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
    """状态条的常驻内核进程（`zusage.py serve` 或模块方式 `-m zusage serve`，以 serve 结尾）的 pid 集合；
    性能浮层专属的常驻实例（`serve --perf`）不算。本平台查看不了（或查询命令缺失）时返回 None。"""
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
        proc = subprocess.run(["pgrep", "-f", _DAEMON_PGREP], capture_output=True, encoding="utf-8",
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


def live_supervisor(run_dir, alive=None):
    """运行中的主进程监督核自己落盘的证据（.main-gen/evidence.json）；证据里的进程已不在、没有证据或证据
    没有进程身份时返回 None。以它而不是磁盘上的引导层为准：引导层换了但进程没重启时，当前进程支持的
    仍是旧的那一套。"""
    evidence = _read_gen_evidence(run_dir)
    if not evidence:
        return None
    identity = evidence.get("identity")
    pid = identity.get("pid") if isinstance(identity, dict) else None
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        return None
    return evidence if (alive or process_alive)(pid) else None


def domain_outcome(evidence, group, transaction_id):
    """监督核对这次事务（transaction_id）的结论：对上号返回状态名，还没记到返回 None。"""
    state = (evidence or {}).get("groups", {}).get(group) if isinstance(evidence, dict) else None
    if not isinstance(state, dict):
        return None
    if state.get("transactionId") == transaction_id and state.get("state") not in DOMAIN_TRANSIENT:
        return state.get("state")
    pending = state.get("pending")
    if isinstance(pending, dict) and pending.get("transactionId") == transaction_id and state.get("state") == "WAITING_FILES":
        return "WAITING_FILES"
    outcome = state.get("lastOutcome")
    if isinstance(outcome, dict) and outcome.get("transactionId") == transaction_id:
        return outcome.get("state")
    return None


def wait_domain(run_dir, group, transaction_id, seconds, read=None):
    """等监督核把这次事务的结论记进证据。返回 (状态名或 None, 最后一次读到的证据, 用时毫秒或 None)。
    --wait 0 表示只看一眼。"""
    started = time.time()
    deadline = started + seconds
    while True:
        after = (read or _read_gen_evidence)(run_dir)
        outcome = domain_outcome(after, group, transaction_id)
        if outcome or time.time() >= deadline:
            return outcome, after, None if outcome is None else int((time.time() - started) * 1000)
        time.sleep(DOMAIN_POLL_S)


def marker_state(run_dir, files):
    """重启标记与本组文件的关系：NONE（没有标记）/ CLEARED（标记在，但不含本组文件）/ PENDING（仍含本组文件）/
    UNREADABLE。返回 (状态, 标记里其余待重启的文件)。"""
    marker = Path(run_dir) / RESTART_MARKER
    if not marker.is_file():
        return "NONE", []
    try:
        data = json.loads(marker.read_bytes().decode("utf-8"))
    except (OSError, ValueError):
        return "UNREADABLE", []
    hashes = data.get("hashes") if isinstance(data, dict) else None
    if not isinstance(hashes, dict):
        return "LEGACY", []
    mine = sorted(name for name in hashes if name in files)
    return ("PENDING" if mine else "CLEARED"), sorted(set(hashes) - set(mine))


def manifest_digest(manifest):
    """清单摘要，与监督核的算法一致（按登记顺序：文件名 + NUL + sha256，换行相连）；没有清单返回 None。"""
    if not manifest:
        return None
    joined = "\n".join(item["name"] + "\0" + item["sha256"] for item in manifest["files"])
    return hashlib.sha256(joined.encode("utf-8")).hexdigest()


def domain_report(group, files, manifest, before, after, outcome, elapsed_ms, run_dir):
    """一组业务域这次的证据（字段对齐工作包 main-hot/report-example.json；量不到的如实留空并列进 limitations）。"""
    def group_state(evidence):
        state = evidence.get("groups", {}).get(group) if isinstance(evidence, dict) else None
        return state if isinstance(state, dict) else None

    def identity(evidence):
        value = evidence.get("identity") if isinstance(evidence, dict) else None
        return value if isinstance(value, dict) else None
    b, a = group_state(before), group_state(after)
    bi, ai = identity(before), identity(after)
    instance = after.get("runtimeInstanceId") if a and isinstance(after, dict) else None
    same_boot = (bi == ai and before.get("runtimeInstanceId") == instance) if (a and bi and ai) else None
    listed = {item["name"]: item["sha256"] for item in manifest["files"]} if manifest else {}
    closure = bool(listed) and all(hashlib.sha256(read_bytes(Path(run_dir) / name) or b"").hexdigest() == digest
                                   for name, digest in listed.items())
    outcome_row = a.get("lastOutcome") if a and isinstance(a.get("lastOutcome"), dict) else {}
    reason = outcome_row.get("reason") or (a.get("pending") or {}).get("reason") if a else None
    passed = outcome in DOMAIN_PASSED
    failed = outcome in ("REJECTED", "ROLLED_BACK", "ROLLBACK_FAILED", "DEGRADED", "DISABLED")
    ack, others = marker_state(run_dir, files) if outcome else ("NOT_RUN", [])
    limitations = ["主进程业务域没有文档：document_epoch_equal 不适用，恒为 null"]
    if not a:
        limitations.append("没有读到监督核证据：同 PID、代际与资源计数都无从取证")
    limitations.append("behavior_probe 取自监督核换代时的健康检查（提交前必过），不是逐条业务行为断言")
    return {
        "schema_version": "main-hot-evidence/1",
        "transaction_id": manifest["transactionId"] if manifest else None,
        "runtime_instance_id": instance,
        "boot_abi": after.get("abi") if a else None,
        "pid_before": bi.get("pid") if bi else None,
        "pid_after": ai.get("pid") if ai else None,
        "boot_identity_equal": same_boot,
        "document_epoch_equal": None,
        "group": group,
        "active_generation_before": b.get("generation") if b else None,
        "active_generation_after": a.get("generation") if a else None,
        "deployed_digest": manifest_digest(manifest),
        "active_digest": a.get("digest") if a else None,
        "closure_verified": closure,
        "health_verified": bool(passed),
        "ready_to_active_ms": elapsed_ms,
        "behavior_probe": {"result": "PASS" if passed else "FAIL" if failed else "NOT_RUN", "detail": reason},
        "resource_counts": {"before": b.get("resources") if b else None, "after": a.get("resources") if a else None,
                            "old_generation_remaining": outcome_row.get("oldResources") if passed else None},
        "restart_required": Path(run_dir, RESTART_MARKER).is_file() if outcome else None,
        "marker_ack": {"result": ack, "other_pending": others},
        "result": {"ACTIVE": "HOT_LOADED", "NO_CHANGE": "ALREADY_ACTIVE"}.get(outcome, outcome or "NO_EVIDENCE"),
        "reason": reason,
        "limitations": limitations,
    }


def audit_domain_closure(run_dir, registry):
    """引导层登记的每个业务域，组内文件必须全部以常规文件就位：监督核按清单核对全组，缺一件整组不可装配。"""
    gaps = []
    for group, files in sorted((registry or {}).items()):
        for name in files:
            target = Path(run_dir) / name
            if target.is_symlink() or not target.is_file():
                gaps.append(("inject-main.cjs", name, f"业务域 {group} 登记的文件缺失或不是常规文件（整组不可装配）"))
    return gaps


_git_repo_consts = {}   # (repo, HEAD) -> (remote_sha|None, merge_base|None)：仓库级常量按 HEAD 记忆化，
                        # 逐文件循环不再重复 rev-parse/merge-base（R09，A8 基线热点 3；HEAD 变化即换键）


def git_baselines(name, repo=None):
    """HEAD、远端/本地 main 与两者 merge-base 里同一文件的字节；取不到的略过。"""
    repo = ROOT if repo is None else repo
    def git(*args):
        return subprocess.run(["git", "-C", str(repo), *args], capture_output=True,
                              creationflags=_NO_WINDOW).stdout
    head = git("rev-parse", "--verify", "-q", "HEAD").decode(errors="replace").strip()
    consts_key = (str(repo), head)
    consts = _git_repo_consts.get(consts_key)
    if consts is None:
        remote = None
        for ref in ("refs/remotes/fork/main", "refs/remotes/origin/main", "refs/heads/main"):
            sha = git("rev-parse", "--verify", "-q", ref).decode(errors="replace").strip()
            if sha:
                remote = sha
                break
        base = None
        if remote:
            base = git("merge-base", remote, "HEAD").decode(errors="replace").strip() or None
        consts = (remote, base)
        _git_repo_consts[consts_key] = consts
    remote, base = consts
    revs = ["HEAD"] + ([remote] if remote else []) + ([base] if base else [])
    versions = []
    for rev in revs:
        proc = subprocess.run(["git", "-C", str(repo), "show", f"{rev}:{name}"], capture_output=True,
                              creationflags=_NO_WINDOW)
        versions.append(proc.stdout if proc.returncode == 0 else None)
    return versions


# ---------- 全面热更新 3.0：组合协议的接线（实现全在 scripts/hot3.py，这里只做开关互斥与旧报告形状）----------
HOT3_ACTIONS = ("migrate", "status", "conflicts", "verify", "recover", "rollback", "suspend", "resume", "undo_last", "gc", "watch")
_HOT3_READONLY = ("status", "conflicts", "verify")
_hot3_module_cache = {}


def _hot3_action(args, run_dir=None):
    """这次调用要不要走组合协议、走哪个动作。目标运行目录已有活动层时，普通部署一律走协议（旧工具不能绕过）；
    显式给了协议开关也走协议。纯旧的 --audit／--prune-backups 单独使用时不触发。"""
    action = next((name for name in HOT3_ACTIONS if getattr(args, name)), None)
    if action:
        return action
    protocol_flags = any(getattr(args, name) for name in ("expect_revision", "request_id", "depends", "adopt",
                                                          "accept_drift", "to", "with_dependents", "baseline"))
    standalone_legacy = args.audit or ((args.prune_backups or args.drop_stale_origins) and not args.reason and not args.files)
    if protocol_flags or (not standalone_legacy and _hot3_module().layer_active(_target_dir(args, run_dir))):
        return "deploy"
    return None


def _target_dir(args, run_dir=None):
    """运行目录路径不做 resolve（macOS /var ↔ /private/var 之类符号链接会改写字面），只取绝对路径。"""
    return Path(os.path.abspath(os.fspath(Path(run_dir or args.runtime).expanduser())))


def _hot3_module():
    """按需加载本树的 scripts/hot3.py（compile 已读字节执行，与构建器同一纪律）；协议未启用时不导入。"""
    path = Path(__file__).resolve().with_name("hot3.py")
    mod = _hot3_module_cache.get(path)
    if mod is None:
        code = path.read_bytes()
        mod = importlib.util.module_from_spec(importlib.util.spec_from_file_location("deploy_hot_hot3", path))
        exec(compile(code, str(path), "exec"), mod.__dict__)
        _hot3_module_cache[path] = mod
    return mod


def _host_module():
    """交给协议模块的 deploy_hot 自身：命令行运行时是 sys.modules 里的本模块；被测试按路径加载、没进 sys.modules
    时用此刻全局名字的快照（替身已打好补丁，快照里就是替身）。"""
    host = sys.modules.get(__name__)
    if host is not None:
        return host
    return types.SimpleNamespace(**{name: value for name, value in globals().items() if not name.startswith("__")})


def _run_hot3(parser, args, action, run_dir, check, evidence, pids, alive):
    """协议动作的参数互斥与出口：退出码 0 已生效／等效、3 待验证（离线／待验证／已替代）、1 阻断或失败。"""
    # 参数校验就要读协议模块的常量（--gc-grace 的下限）：先装载。此前它在校验之后才赋值，
    # `--gc --gc-grace N` 一到这里就 UnboundLocalError（每日巡检 2026-12-25 WDA-480）。
    hot3 = _hot3_module()
    writes = bool(args.reason or args.files)
    if action in _HOT3_READONLY and (writes or args.dry_run or args.audit or args.prune_backups or args.drop_stale_origins):
        parser.error("--%s 是纯只读诊断，不能与 --reason/--files/--dry-run/--audit/--prune-backups/--drop-stale-origins 同传"
                     % action.replace("_", "-"))
    if action not in _HOT3_READONLY and args.audit:
        parser.error("--audit 是旧协议的只读闭包自检，不能与组合协议的动作同传")
    if action in ("migrate", "recover", "rollback", "suspend", "resume", "undo_last"):
        if args.files:
            parser.error("--%s 作用于任务而不是单个文件，不能与 --files 同传" % action.replace("_", "-"))
        if action != "recover" and not args.reason and not args.dry_run:
            parser.error("--%s 是写操作，必须带 --reason <原因>（或先 --dry-run）" % action.replace("_", "-"))
    if action == "deploy" and not args.dry_run and not args.reason:
        # 活动层上的普通部署与旧路径同一条纪律（下方 cli 的旧出口）：不带原因不写盘。单独清备份／清陈旧来源不带协议开关时
        # 走不到这里（_hot3_action 判成旧路径），带着协议开关就是部署，同样要原因
        parser.error("部署必须带 --reason <原因>（写进备份名）；只看计划用 --dry-run，只清备份用 --prune-backups，"
                     "只清陈旧来源用 --drop-stale-origins，只做闭包自检用 --audit")
    if action == "migrate" and args.adopt:
        parser.error("--migrate 与 --adopt 二选一")
    if action == "gc":
        if args.reason or args.files:
            parser.error("--gc 回收对象库，不部署文件：不能与 --reason/--files 同传")
        if args.gc_apply and args.dry_run:
            parser.error("--gc-apply 是写操作，不能与 --dry-run 同传（只看用 --gc --dry-run）")
        if args.gc_grace is not None and args.gc_grace < hot3.MIN_GC_GRACE_S:
            parser.error("--gc-grace 不能小于 %d 秒" % hot3.MIN_GC_GRACE_S)
        if args.gc_cap_mb is not None and args.gc_cap_mb < 1:
            parser.error("--gc-cap-mb 至少 1")
        if not args.gc:
            parser.error("--gc-apply／--gc-cap-mb／--gc-grace 须与 --gc 同传")
        if args.watch:
            parser.error("--watch 与 --gc 不同传")
    if action == "watch":
        if args.gc or args.gc_apply or args.gc_cap_mb is not None or args.gc_grace is not None:
            parser.error("--watch 与 --gc 不同传")
        if args.drop_stale_origins:
            parser.error("--watch 是持续会话：--drop-stale-origins 请单独执行")
        if args.dry_run:
            parser.error("--watch 是持续发布，没有干跑形态；只看计划用 --dry-run（不带 --watch）")
        if (args.watch_interval is not None and args.watch_interval < 0.05) or (args.watch_quiet is not None and args.watch_quiet < 0):
            parser.error("--watch-interval 不能小于 0.05 秒，--watch-quiet 不能为负")
        if args.expect_revision or args.request_id:
            parser.error("--watch 的每一批都是独立的新事务：不与 --expect-revision／--request-id 同传")
    if getattr(args, "preview", False):
        if action != "deploy":
            parser.error("--preview 只用于部署")
        explicit = run_dir is not None or (args.runtime and os.path.expanduser(args.runtime) != os.path.expanduser(DEFAULT_RUNTIME))
        if not explicit:
            parser.error("--preview 只能对显式 --runtime 指定的隔离测试根使用：默认运行目录是共享实例，预览不得抢占")
    if args.to and action != "rollback":
        parser.error("--to 只与 --rollback 同传")
    if args.with_dependents and action not in ("rollback", "suspend"):
        parser.error("--with-dependents 只与 --rollback／--suspend 同传")
    if args.expect_revision and action not in ("deploy", "rollback", "suspend"):
        parser.error("--expect-revision 只与部署／--rollback／--suspend 同传")
    if args.request_id and action not in ("deploy", "rollback", "suspend", "resume", "undo_last"):
        parser.error("--request-id 只与部署／--rollback／--suspend／--resume／--undo-last 同传")
    if args.depends and action != "deploy":
        parser.error("--depends 只与部署同传")
    if args.accept_drift and (action != "deploy" or not args.reason or args.dry_run):
        parser.error("--accept-drift 是写操作：与部署同传并带 --reason（它不能与 --dry-run 同传；只想看计划就先不带 --accept-drift 干跑）")
    if args.reason and not REASON_RE.fullmatch(args.reason):
        parser.error("--reason 只能含字母、数字、. _ -，最长 40 个字符")
    if args.wait < 0:
        parser.error("--wait 不能是负数")
    target_dir = _target_dir(args, run_dir)
    if not target_dir.is_dir():
        print(f"运行目录不存在：{target_dir}", file=sys.stderr)
        return 2
    if getattr(args, "preview", False):
        # 隔离标记：目标根里必须有 .main-gen/hot3-preview.json 且写明 isolated:true——它证明这个根是专为预览准备的，
        # 不是谁的真实运行目录；标记缺了就拒，宁可让人多写一个文件，也不去猜哪个目录「看起来像」测试根
        marker = target_dir / ".main-gen" / "hot3-preview.json"
        try:
            note = json.loads(marker.read_text(encoding="utf-8")) if marker.is_file() and not marker.is_symlink() else None
        except (OSError, ValueError):
            note = None
        if not isinstance(note, dict) or note.get("schema") != 1 or note.get("isolated") is not True:
            parser.error("--preview 只对带隔离标记的测试根：先在目标根写 .main-gen/hot3-preview.json"
                         '（{"schema": 1, "isolated": true}），再重试')
        if os.path.realpath(str(target_dir)) == os.path.realpath(os.path.expanduser(DEFAULT_RUNTIME)):
            parser.error("--preview 不得指向默认运行目录（共享实例），哪怕它带着隔离标记")
    args.hot3_action = action
    # main() 的注入替身原样转交；缺省（真函数）传 None 让协调器用 host 的真函数（--node 已接到 host.syntax_check）
    injected = {"check": None if check is syntax_check else check,
                "evidence": None if evidence is renderer_state else evidence,
                "pids": None if pids is resident_pids else pids, "alive": alive}
    if getattr(args, "preview", False):
        # 预览不探真实宿主：不等取证、不连调试端口、不查常驻进程——目标根本身就是隔离的，证据只有「落盘」这一层
        args.wait = 0
        injected["evidence"] = lambda node, port: (False, "预览：不探真实宿主")
        injected["pids"] = lambda: None
    if action == "watch":
        # --watch 的进度行实时打出来（每批一行），不等整个会话结束；Ctrl-C／SIGTERM 排空在途批后正常退出
        args.hot3_log = lambda line: print(line, flush=True)
    if action == "watch" and args.prune_backups:
        args.hot3_prune = lambda: run_backup_prune(target_dir, dry_run=False, log=lambda *_a: None)   # 每批提交后按保留规则收备份（显式要求才做）
    code, report = hot3.cli(_host_module(), args, target_dir, **injected)
    if getattr(args, "preview", False):
        report["preview"] = True
    # 清理开关与协议动作同跑时照旧生效（旧行为：与部署同跑作收尾步），不再被协议入口吞掉
    if action not in _HOT3_READONLY and not args.dry_run:
        cleanup = {}
        if args.prune_backups:
            try:
                removed, failed, kept = run_backup_prune(target_dir, dry_run=False, log=lambda *_a: None)
                cleanup["prunedBackups"] = {"removed": removed, "kept": kept, "failed": [name for name, _why in failed]}
            except OSError as exc:
                cleanup["prunedBackups"] = {"error": str(exc)[:200]}
        if args.drop_stale_origins:
            try:   # 真清理要拿部署锁：拿不到如实报告，不算成功
                cleanup["droppedOrigins"] = prune_stale_origins(target_dir, dry_run=False)
            except FileLockBusy:
                cleanup["droppedOrigins"] = "deploy lock busy: not cleaned"
                code = code or 1
        if cleanup:
            report["cleanup"] = cleanup
    for line in hot3.format_report(report):
        print(line)
    if args.report_json:
        try:
            Path(args.report_json).write_text(json.dumps(report, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        except OSError as exc:
            print(f"报告没有写成 {args.report_json}：{exc}", file=sys.stderr)
            return 1
    return code


def main(argv=None, run_dir=None, baseline_of=None, check=syntax_check, evidence=renderer_state,
         pids=resident_pids, alive=None):
    parser = argparse.ArgumentParser(description="把工作树里有改动的热文件安全地部署到运行目录并取热重载证据")
    parser.add_argument("--reason", help="写进备份名的原因，如 issue-483；部署时必填")
    parser.add_argument("--files", nargs="*", help=f"只处理这些文件；默认全部热文件与主进程业务域文件：{' '.join(HOT_FILES + DOMAIN_FILES)}")
    parser.add_argument("--runtime", default=DEFAULT_RUNTIME, help="运行目录")
    parser.add_argument("--dry-run", action="store_true", help="只甄别并打印计划，不写任何文件（--report-json 指定的报告除外）")
    parser.add_argument("--prune-backups", action="store_true",
                        help="按保留规则清理本工具留下的 .pre-<原因>-<时间戳>-<文件名> 备份"
                             "（每目标最新 10 个 + 24 小时地板）；可与部署同跑作收尾步，也可单独使用")
    parser.add_argument("--drop-stale-origins", action="store_true",
                        help="清理部署来源账（.main-gen/deploy-origin.json）里目录已删除的旧 worktree 记录；"
                             "可与部署同跑以接管已删旧 worktree 留下的文件，也可单独使用")
    parser.add_argument("--audit", action="store_true",
                        help="只读运行目录依赖闭包自检（require/entry 同目录引用、台账本地模块、业务域登记文件），不部署")
    parser.add_argument("--wait", type=int, default=90,
                        help="等热重载证据的秒数，默认 90，0 表示不等（业务域等不到证据按失败计；0 表示自己放弃取证）")
    parser.add_argument("--node", default="node", help="Node 可执行文件，默认 node")
    parser.add_argument("--port", type=int, default=9229, help="本机调试端口，默认 9229")
    parser.add_argument("--report-json", metavar="PATH",
                        help="把逐文件状态与业务域证据写成 JSON 报告（业务域部分对齐 main-hot-evidence/1）")
    # ---- 全面热更新 3.0（组合协议，scripts/hot3.py）：目标运行目录有了活动层（.main-gen/hot3/store.json）之后，
    # 部署一律走「冻结 → 组合 → 事务 → 回执 → 提交」；这些开关显式点名协议动作。旧开关的语义不变。
    parser.add_argument("--migrate", action="store_true",
                        help="把运行目录纳入组合协议：按固定提交核对运行目录字节建基线，对不上的整体封存为 legacy（不可独立撤销）；先 --dry-run 看 shadow 盘点")
    parser.add_argument("--baseline", metavar="COMMIT", help="--migrate 的基线提交（缺省取本树相对主干的分叉点）")
    parser.add_argument("--adopt", action="store_true", help="部署时若还没有活动层就先采纳（等同先跑 --migrate）")
    parser.add_argument("--status", action="store_true", help="只读：活动层状态（代次、任务向量、drift、未决事务、待重启原因）")
    parser.add_argument("--conflicts", action="store_true", help="只读：各任务最新候选的 shadow 组合与冲突单元、依赖阻断")
    parser.add_argument("--verify", action="store_true", help="只读：可达对象完整性、磁盘投影与活动组合、业务域在用代摘要")
    parser.add_argument("--recover", action="store_true",
                        help="把所有者已不在的未决事务按日志推进到终态（先 --dry-run 看会怎么做）；不盲写")
    parser.add_argument("--rollback", nargs="?", const="self", default=None, metavar="TASK",
                        help="把任务（短号／标签，缺省本树）的活动修订退回上一个修订；只动这个任务，其余任务保留")
    parser.add_argument("--suspend", nargs="?", const="self", default=None, metavar="TASK",
                        help="停用任务（短号／标签，缺省本树）：从组合里移除它的贡献，修订保留，--resume 恢复")
    parser.add_argument("--resume", nargs="?", const="self", default=None, metavar="TASK", help="恢复已停用的任务（缺省本树）")
    parser.add_argument("--undo-last", action="store_true", help="紧急回到上一可信组合（整个任务向量退回 previousGood）")
    parser.add_argument("--to", metavar="REV", help="--rollback 的目标修订（缺省上一个修订）")
    parser.add_argument("--with-dependents", action="store_true", help="撤销／停用时连同依赖它的活动修订一起回退（显式授权的联合事务）")
    parser.add_argument("--expect-revision", metavar="REV", help="只在任务的活动修订仍是这个修订时才写，否则回 STALE")
    parser.add_argument("--request-id", metavar="ID",
                        help="幂等键：同一 ID 重复提交返回同一结果，不重复写入（部署／--rollback／--suspend／--resume／--undo-last 通用；"
                             "按目标任务与操作隔离，参数不同即 REQUEST_ID_CONFLICT）")
    parser.add_argument("--depends", action="append", default=[], metavar="TASK",
                        help="本修订依赖的任务（短号／标签，可重复）：对方活动修订不是冻结时的那个即阻断")
    parser.add_argument("--theme-root", metavar="DIR",
                        help="主题存储根（<userData>/raxbox-theme）：给了就只读记录当前主题锁，撤销时对账「用户是否换过／卸载过主题」（从不改写）")
    parser.add_argument("--accept-drift", action="append", default=[], metavar="FILE",
                        help="把运行目录里该文件的外部字节固化成「外部字节」一方的修订（基＝活动组合里的字节，之后任何重组都三方移植）；"
                             "本树没有增量时只做这一件事。转换产物、任务新增的文件固化不进去，会明确拒绝")
    parser.add_argument("--gc", action="store_true",
                        help="对象库回收第一步：把不可达对象写进回收计划（宽限期从进计划起算）；加 --dry-run 只看不写计划")
    parser.add_argument("--gc-apply", action="store_true",
                        help="对象库回收第二步：部署锁内重算根集，只删「上一份计划里就有、已满宽限期、仍是垃圾」的自有对象（须与 --gc 同传）")
    parser.add_argument("--gc-grace", type=int, default=None, metavar="SECONDS", help="回收宽限期秒数（缺省 600，最小 30）")
    parser.add_argument("--gc-cap-mb", type=int, default=None, metavar="MB",
                        help="对象库保留上限（MB，写进权威清单）：超限先自动回收、仍超则拒绝新写（缺省 2048）")
    parser.add_argument("--watch", action="store_true",
                        help="持续监视本树已登记的输入（分片与源码，不含生成物）：连续保存静默后合成一批、按协议发布；Ctrl-C 排空在途批后退出")
    parser.add_argument("--watch-interval", type=float, default=None, metavar="SECONDS", help="--watch 的轮询间隔（缺省 0.5）")
    parser.add_argument("--watch-quiet", type=float, default=None, metavar="SECONDS", help="--watch 的静默窗口（缺省 0.4）")
    parser.add_argument("--preview", action="store_true",
                        help="预览：只对带隔离标记（.main-gen/hot3-preview.json）的显式 --runtime 测试根发布，不探真实宿主、不碰共享实例")
    args = parser.parse_args(argv)
    set_verifier_node(args.node)   # 语法预检、取证、转换验证的裁判用同一个 Node
    hot3_action = _hot3_action(args, run_dir)
    if hot3_action:
        return _run_hot3(parser, args, hot3_action, run_dir, check, evidence, pids, alive)
    if not args.dry_run and not args.reason and not args.prune_backups and not args.drop_stale_origins and not args.audit:
        parser.error("部署必须带 --reason <原因>（写进备份名）；只看计划用 --dry-run，只清备份用 --prune-backups，"
                     "只清陈旧来源用 --drop-stale-origins，只做闭包自检用 --audit")
    if args.files and not args.reason and not args.dry_run:
        parser.error("--files 点名部署必须带 --reason <原因>（写进备份名）；--prune-backups / --drop-stale-origins "
                     "只在不部署时才能单独使用")
    if args.reason and not REASON_RE.fullmatch(args.reason):
        parser.error("--reason 只能含字母、数字、. _ -，最长 40 个字符")
    if args.audit and (args.reason or args.prune_backups or args.drop_stale_origins or args.files or args.dry_run):
        parser.error("--audit 是纯只读自检，不能与 --reason/--prune-backups/--drop-stale-origins/--files/--dry-run 同传")
    if args.wait < 0:
        parser.error("--wait 不能是负数")
    names = args.files or list(HOT_FILES) + list(DOMAIN_FILES)
    unknown = [name for name in names if name not in DEPLOYABLE_FILES]
    if unknown:
        parser.error(f"不是可部署的文件：{' '.join(unknown)}")
    target_dir = Path(run_dir or args.runtime).expanduser()
    if not target_dir.is_dir():
        print(f"运行目录不存在：{target_dir}", file=sys.stderr)
        return 2
    # 运行目录路径不做 resolve（macOS /var ↔ /private/var 之类符号链接会改写字面），只取绝对路径
    target_dir = Path(os.path.abspath(os.fspath(target_dir)))

    failed, blocked = [], []
    report = {"schema_version": "deploy-hot-report/1", "tool": "deploy_hot", "dry_run": bool(args.dry_run),
              "audit": bool(args.audit), "files": [], "domains": [],   # 不写绝对路径：报告要能直接当证据入库
              "failed": [], "blocked": [], "closure_missing": []}

    def finish(code):   # 各出口统一收尾：按需落报告；报告写不成按失败计，不吞掉部署结论
        report["failed"], report["blocked"] = list(failed), list(blocked)
        report["exit_code"] = code
        if args.report_json:
            try:
                Path(args.report_json).write_text(json.dumps(report, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
            except OSError as exc:
                print(f"报告没有写成 {args.report_json}：{exc}", file=sys.stderr)
                return 1
        return code

    def prune_origins(dry_run):
        """清来源账并返回移除的工作树；真清理要拿部署锁，拿不到就如实报告并返回 None（没有写入任何文件）。"""
        try:
            return prune_stale_origins(target_dir, dry_run=dry_run)
        except FileLockBusy:
            print("另一个部署正占着部署锁（等了 30 秒），来源账没有清理；稍后重试")
            return None

    if (args.prune_backups or args.drop_stale_origins) and not args.reason and not args.files:
        # 单独清理模式：不部署任何文件（不走甄别），只按保留规则清备份 / 清已删除的旧 worktree 来源
        removed = prune_origins(args.dry_run) if args.drop_stale_origins else []
        if removed:
            print("注意：这些工作树留在运行目录里的字节从此按未入账处理（受保护）；要接管它们，"
                  "请与部署同跑：--drop-stale-origins --reason <原因>")
        prune_failed = run_backup_prune(target_dir, dry_run=args.dry_run)[1] if args.prune_backups else []
        return finish(1 if prune_failed or removed is None else 0)

    # 未登记告警（install-release.md §1 的部署侧对账）：插件目录顶层出现台账之外的代码文件即受阻，
    # 防止「新文件没登记 → 任何部署清单都不知道它 → 选择性部署漏带挂载件」这条事故链
    unregistered = scan_unregistered(ROOT / "plugins" / PLUGIN_NAME)
    unregistered_lines = [f"未登记  {n}：插件目录新代码文件不在分发台账（sync_plugin.py），先登记分类或移除"
                          for n in unregistered]
    blocked.extend(unregistered_lines)
    for line in blocked:
        print(line)

    # 业务域的组归属以运行目录引导层的登记为准；「当前进程支持什么」只认运行中的监督核自己落盘的证据，
    # 不拿磁盘上的新引导层冒称当前进程支持
    registry = _domain_groups(target_dir)
    live = live_supervisor(target_dir, alive) if registry else None
    # 若与部署同传 --drop-stale-origins：先拿清理前的来源账做甄别（认出已删旧 worktree 留下的字节并放行接管），
    # 随后再把死条目从账本中清掉
    origin = read_origin(target_dir)
    if args.drop_stale_origins and prune_origins(args.dry_run) is None:
        return finish(1)
    report["bootstrap_domains"] = {group: list(files) for group, files in sorted((registry or {}).items())}
    report["supervisor_live"] = bool(live)

    if args.audit:
        gaps = audit_runtime_closure(target_dir) + audit_domain_closure(target_dir, registry)
        if gaps:
            print(f"闭包自检：{len(gaps)} 处缺失")
            for where, what, why in gaps:
                print(f"  缺失  {where} → {what}（{why}）")
            report["closure_missing"] = [list(gap) for gap in gaps]
            return finish(1)
        if blocked:
            print("闭包自检：通过；但存在未登记文件（见上），退出码 1")
            return finish(1)
        print("闭包自检：通过（require/entry 同目录引用、台账本地模块与业务域登记文件全部就位）")
        return finish(0)

    explicit = set(args.files or [])

    def _build_plan(cur_origin):
        cur_plan = make_plan(names, ROOT, target_dir, baseline_of or git_baselines, registry, cur_origin,
                             explicit_names=explicit, real_git=(baseline_of is None),
                             drop_stale=bool(args.drop_stale_origins))
        cur_files = []
        for s in cur_plan:
            row = {"name": s["name"], "action": s["action"], "group": s.get("group"),
                   "auto": bool(s.get("auto")), "closure": s.get("closure"), "origin": s.get("origin"),
                   "verify": s.get("verify_state")}
            if s.get("union_peers"):
                row["union_peers"] = [Path(p).name for p in s["union_peers"]]
            if s.get("rebuilt"):
                row["rebuilt"] = s["rebuilt"]
            cur_files.append(row)
        cur_todo = [s for s in cur_plan if s["action"] == "deploy" and not s.get("closure")]
        cur_blocked = list(unregistered_lines)
        for s in cur_plan:
            if s["action"] in ("protected", "conflict", "bundle-error", "cold", "synced"):
                cur_blocked.append(s["name"])
            elif s["action"] in ("unsupported", "unregistered") and s["name"] in explicit:
                cur_blocked.append(s["name"])   # 点名要部署的域文件：引导层不支持就是没完成
            elif s["action"] == "deploy" and s.get("closure"):
                cur_blocked.append(s["name"])
        cur_groups = sorted({s["group"] for s in cur_todo if s.get("group")})
        return cur_plan, cur_files, cur_todo, cur_blocked, cur_groups

    plan, report["files"], todo, blocked, groups = _build_plan(origin)
    for step in plan:
        print(describe(step))
    for group in groups:
        note = (f"运行中的监督核 PID {live['identity']['pid']}：写完后发布就绪清单并等证据" if live
                else "没有运行中的主进程监督核：只写文件、不发布清单，ZCode 启动时装配")
        print(f"主进程域 {group}：整组部署 {' '.join(registry[group])}；{note}")
    def nothing_to_deploy():
        """没有要写的文件时的收尾（dry-run、计划为空、锁内重算后为空共用）：备份清理与闭包预演照做。"""
        prune_failed = run_backup_prune(target_dir, dry_run=args.dry_run)[1] if args.prune_backups else []
        # 闭包预演（审查修复 M2）：把「计划部署后的字节」代入审计——盘上旧 hub 不含新 require 时
        # 只查盘上字节会假绿灯，正是 2026-12-07 漏带挂载件事故的 dry-run 形态
        overrides = {step["name"]: step["work"] for step in todo if step.get("work") is not None}
        closure_missing = audit_runtime_closure(target_dir, overrides=overrides)
        for where, what, why in closure_missing:
            print(f"闭包缺失  {where} → {what}：{why}")
        report["closure_missing"] = [list(gap) for gap in closure_missing]
        return finish(1 if blocked or prune_failed or closure_missing else 0)

    if args.dry_run or not todo:
        return nothing_to_deploy()

    # 语法预检与取证用同一个 Node：--node 只接到默认的 syntax_check 上，注入的替身保持原样
    def check_file(path, name):
        if name in PLUGIN_VIEW_FILES:
            return True, ""   # 沙箱视图页是宿主按纯文本读取的页面内容，node --check 不适用
        return check(path, name) if check is not syntax_check else syntax_check(path, name, node=args.node)

    # 并发部署互斥锁（系统临时目录）＋业务域同步锁（plugin-runtime.lock）：
    # 多个任务同时跑 deploy_hot.py 时先串行排队；等锁期间若前一个任务刚改写了运行目录，锁内立即重规划合并，
    # 避免并发 race 报错或互相覆盖。等证据在锁外进行，不长期占锁。
    stack = contextlib.ExitStack()
    try:
        stack.enter_context(deploy_lock(target_dir, timeout=30.0))
    except FileLockBusy:
        stack.close()
        print("另一个部署正占着部署锁（等了 30 秒），这次没有写入任何文件；稍后重试")
        return finish(1)
    runtime_locked = False
    if groups:
        try:
            runtime_locked = take_sync_lock(stack, target_dir, runtime_locked)
        except FileLockBusy:
            stack.close()
            print("运行目录正被整包可信同步占用（plugin-runtime.lock），这次没有写入任何文件；稍后重试")
            return finish(1)

    states = {}
    created_backups = []   # 本次运行留下的备份：同轮 --prune-backups 永不删它们
    published = []   # (组, [文件, …], 清单)：锁内发布，锁外等证据（不等的时候占着锁会挡住更新链）
    py_info = None   # (解释器路径, 来源说明)：第一次部署 .py 时才解析
    try:
        if any(read_bytes(target_dir / step["name"]) != step["run"] for step in todo):
            print("检测到并发部署刚刚更新了运行目录，锁内自动重算合并计划：")
            origin = read_origin(target_dir)
            new_groups_before = set(groups)
            plan, report["files"], todo, blocked, groups = _build_plan(origin)
            for step in plan:
                print(describe(step))
            if set(groups) - new_groups_before:
                try:
                    runtime_locked = take_sync_lock(stack, target_dir, runtime_locked)
                except FileLockBusy:
                    print("运行目录正被整包可信同步占用（plugin-runtime.lock），重算后要写主进程业务域，"
                          "这次没有写入任何文件；稍后重试")
                    return finish(1)
            if not todo:
                stack.close()   # 没有要写的：不占着部署锁做备份清理与闭包审计，走与锁外相同的收尾
                return nothing_to_deploy()

        # 写入前闭包预演（审查修复 M2）：把待部署字节代入审计，缺挂载件在这里拦下——
        # 运行目录未被改动，dry-run 的绿灯承诺在真部署前同样成立
        pre_missing = audit_runtime_closure(target_dir,
                                            overrides={step["name"]: step["work"] for step in todo if step.get("work") is not None})
        if pre_missing:
            for where, what, why in pre_missing:
                print(f"闭包缺失  {where} → {what}：{why}")
            print("闭包预演不通过：没有写入任何文件，先补齐依赖再部署")
            report["closure_missing"] = [list(gap) for gap in pre_missing]
            return finish(1)

        stamp = time.strftime("%Y%m%d-%H%M%S")
        verify_renderer = any(step["name"] in RENDERER_FILES for step in todo)
        verify_daemon = any(step["name"] == PYTHON_DAEMON for step in todo)
        before_ok, before = evidence(args.node, args.port) if verify_renderer else (False, None)
        pids_before = pids() if verify_daemon else None

        for step in todo:
            try:
                state, detail = install_file(step, target_dir, args.reason, stamp, check_file,
                                             created_backups=created_backups)
            except OSError as exc:   # 单个文件上的意外占用不该中断整批
                state, detail = "error", str(exc)
            states[step["name"]] = state
            label = {"ok": "已部署", "readonly": "受阻  "}.get(state, "失败  ")
            # 只有运行文件确实没动的状态才标「未动」：error / verify 可能发生在替换之后（回读、改 mtime 时出错）
            untouched = state in ("syntax", "race", "readonly", "locked", "unverified")
            print(f"{label}  {step['name']}：{detail}" + ("（运行文件未动）" if untouched else ""))
            if state == "ok" and step["name"].endswith(".py"):
                # 源码换了，字节码缓存就对不上了：当场刷新（见 refresh_pyc）。只在真有 .py 要部署时才找解释器
                if py_info is None:
                    py_info = host_python(target_dir)
                pyc_ok, pyc_detail = refresh_pyc(target_dir, step["name"], py_info[0])
                report["files"] = [dict(row, pyc="ok" if pyc_ok else "stale") if row["name"] == step["name"] else row
                                   for row in report["files"]]
                # 成功时也写明用的是哪个解释器：配置里那个不可用时退回本工具的解释器，缓存标签可能对不上宿主
                print(("字节码缓存    " if pyc_ok else "缓存没刷新  ") + f"{step['name']}：{pyc_detail}（{py_info[1]}）" +
                      ("" if pyc_ok else "——不影响部署，内核下次启动会现场编译"))
            report["files"] = [dict(row, state=state) if row["name"] == step["name"] else row for row in report["files"]]
            if state == "readonly":
                blocked.append(step["name"])
            elif state != "ok":
                failed.append(step["name"])

        if any(states.get(step["name"]) == "ok" and step["name"].endswith(".py") for step in todo):
            try:   # 常驻闭包登记（3.0）：主进程据此盯整条闭包，不只盯入口
                write_py_closure(target_dir)
            except OSError as exc:
                print(f"常驻闭包登记没有写成（{exc}）：主进程只按入口与价表的 mtime 判断重启")
        for group in groups:
            members = [step for step in todo if step.get("group") == group]
            files = list(registry[group])
            row = {"group": group, "files": files, "transaction_id": None, "result": None, "reason": None}
            report["domains"].append(row)
            bad = [step["name"] for step in members if states[step["name"]] != "ok"]
            if bad:
                # 失败不激活半组：没有清单的覆盖监督核不加载，旧代继续服务
                row.update(result="NOT_PUBLISHED", reason="同组文件没有全部写成功")
                print(f"主进程域 {group}：{' '.join(bad)} 没有写成功，没有发布就绪清单；已写入的同组文件不会被加载"
                      "（旧代继续服务），补齐后重新部署")
                continue
            if live is None:
                row.update(result="PENDING_START", reason="没有运行中的主进程监督核")
                print(f"主进程域 {group}：运行目录里没有运行中的主进程监督核，不发布就绪清单；域文件已部署，"
                      "ZCode 启动时装配（同 PID 生效无从取证）")
                continue
            running = sorted(item.get("name") for item in ((live.get("groups") or {}).get(group) or {}).get("files") or [])
            if running != sorted(files):
                row.update(result="RESTART_REQUIRED", reason="运行中的引导层登记的组文件集与磁盘上的不同")
                print(f"主进程域 {group}：运行中的引导层登记的组文件集与磁盘上的不同（引导层已更新、进程未重启），"
                      "不发布就绪清单；完全重启后生效")
                continue
            try:
                manifest = _publish_domain_ready(target_dir, group, files, source="dev")
            except (OSError, ValueError) as exc:
                row.update(result="NOT_PUBLISHED", reason=str(exc))
                failed.append(f"{group}:ready")
                print(f"主进程域 {group}：就绪清单没有发布（{exc}）；运行文件已写入但不会被加载，旧代继续服务")
                continue
            row["transaction_id"] = manifest["transactionId"]
            published.append((group, files, manifest, row))

        peers_by_file = {step["name"]: step["union_peers"] for step in todo if step.get("union_peers")}
        non_domain_landed = {step["name"]: origin_sha256(read_bytes(target_dir / step["name"]))
                             for step in todo if not step.get("group") and states.get(step["name"]) == "ok"}
        if non_domain_landed:
            try:
                record_origin(target_dir, ROOT, non_domain_landed, None, peers_by_file=peers_by_file)
            except OSError as exc:
                print(f"部署来源账没有写成（{exc}）：下次部署这些文件仍按基线甄别")
        for group in groups:   # 来源账记这次真正落地的域文件字节（发布与否都记：都是本工作目录写进去的）
            transaction = next((row.get("transaction_id") for row in report["domains"] if row["group"] == group), None)
            landed = {name: origin_sha256(read_bytes(target_dir / name)) for name in registry[group] if states.get(name) == "ok"}
            if landed:
                try:
                    record_origin(target_dir, ROOT, landed, transaction, peers_by_file=peers_by_file)
                except OSError as exc:   # 账本是给下次部署用的便利：写不成只提示，下次仍按基线甄别
                    print(f"部署来源账没有写成（{exc}）：下次部署这些域文件仍按基线甄别")
    finally:
        stack.close()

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
    for group, files, manifest, row in published:
        tx = manifest["transactionId"]
        outcome, after, elapsed = wait_domain(target_dir, group, tx, args.wait)
        row.clear()
        row.update(domain_report(group, files, manifest, live, after, outcome, elapsed, target_dir))
        reason = row.get("reason") or "监督核没有给出原因"
        if outcome == "ACTIVE":
            print(f"主进程域 {group}：已热加载为第 {row['active_generation_after']} 代（事务 {tx}，"
                  f"同 PID {row['pid_after']}，用时 {elapsed}ms）")
        elif outcome == "NO_CHANGE":
            print(f"主进程域 {group}：这份字节已是第 {row['active_generation_after']} 代在用的（事务 {tx}），没有重复加载")
        elif outcome:
            failed.append(group)
            print(f"主进程域 {group}：没有热加载（{outcome}：{reason}）；运行文件与就绪清单已就位，旧代继续服务")
        elif args.wait:
            failed.append(group)
            print(f"主进程域 {group}：等了 {args.wait} 秒没有取到监督核对这次事务的结论（清单只在热更节拍核对："
                  "窗口全部隐藏时暂停、热更关闭时不核对），按失败计；运行文件与就绪清单已就位")
        else:
            print(f"主进程域 {group}：没有等证据（--wait 0），{pending}")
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
    report["closure_missing"] = [list(gap) for gap in closure_missing]
    if not failed and not blocked:
        extra = f"（备份清理未完成：{len(prune_failed)} 个没删掉）" if prune_failed else ""
        print(f"收尾：全部完成{extra}")
    else:
        print(f"收尾：有未完成项（失败 {len(failed)}，受阻 {len(blocked)}）")
    return finish(0 if not failed and not blocked else 1)


def _forgiving_stdio():
    """Windows 上 stdout / stderr 接管道时按区域代码页编码：本脚本的中文输出在 cp1252 管道上一句就
    UnicodeEncodeError。保留调用方的编码，只把编不了的字符转义。"""
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")


if __name__ == "__main__":
    _forgiving_stdio()
    sys.exit(main())
