# -*- coding: utf-8 -*-
"""把仓库根的运行时文件同步进 plugins/zcode-token-usage-statusbar/（插件打包副本），
并集中校验 6 处分发/运行文件清单的一致性。

插件要能脱离仓库独立安装（marketplace 缓存目录里只有 plugins/<name>/ 子树），
所以插件包里必须带一份 zusage.py 等文件的副本。改了根目录文件后跑一次：

  python3 sync_plugin.py
  python3 sync_plugin.py --target workbuddy
  python3 sync_plugin.py --target minimax [--check] [--install]

副本与根文件不一致或 6 处分发清单存在漂移时退出码 1（CI 可用作漂移检查；加 --check 只查不改）。
"""
import ast
import filecmp
import importlib.util
import json
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).parent.resolve()
BUILD_TARGETS = ("zcode", "workbuddy", "minimax")
PLUGIN_NAME = "zcode-token-usage-statusbar"
PLUGIN_PREFIX = f"plugins/{PLUGIN_NAME}/"
PLUGIN = ROOT / "plugins" / PLUGIN_NAME

# 1. 仓库根同步到 plugins/zcode-token-usage-statusbar/ 的正本文件（单点事实源）
FILES = [
    "usage_mcp.py",
    "zusage.py",
    "patch_install.py",
    "install_monitor.py",
    "inject-main.cjs",
    "main-supervisor.cjs", "domain-git.cjs", "domain-turn-text.cjs", "domain-release-notes.cjs", "domain-usage-detail.cjs", "domain-project-icons.cjs", "domain-market-settings.cjs", "domain-resmon.cjs", "domain-enhance.cjs", "domain-quota-detail.cjs", "domain-settings.cjs", "domain-sysmon.cjs", "domain-supporters.cjs", "domain-stats-pump.cjs", "domain-performance.cjs", "domain-theme.cjs", "theme-contract.cjs", "theme-json.cjs", "theme-store.cjs", "theme-store-worker.py",   # 主进程监督核（冷文件）与业务域文件（Git 状态、富文本查询、更新日志、统计详情、项目图标、行情设置、常驻查询泵、资源中心诊断、增强提示词、额度消耗明细、设置开关、系统状态采样、鸣谢名单、性能快照）
    "account-core.cjs", "account-quota.cjs",   # 账号管家引擎（vendored，冷文件：变更需重启客户端）
    "account-remote.cjs",   # 远控身份桥（移动端远程控制，冷文件：变更需重启客户端）
    "plugin-updater.cjs",
    "plugin-release.cjs",
    "plugin-storage.cjs",
    "quota-client.cjs",
    "model-puller.cjs",
    "engine-patch.cjs",
    "mobile-relay.cjs",
    "sysmon-client.cjs",
    "python-runtime.cjs",
    "pet-library.cjs",
    "fastfetch-manager.cjs",
    "release_unpack.py",
    "runtime_lock.py", "usage_stats.py", "turn-stats.js",
    "overlay.js", "theme-trust.cjs", "token_rate.py", "renderer_bridge.py", "token_pricing.py",
    "pending_zip_patch.py", "resmon_tool.py",
]

# 历史已退役运行文件清单（升级清理参考，严禁与 FILES / PLUGIN_ONLY_FILES 重叠）
OBSOLETE_RUNTIME_FILES = (
    "finalize_if_closed.py",
    "mobile_relay_patch.py",
)

# 仅存在于插件目录内、随 Release ZIP 一起分发的文件
PLUGIN_ONLY_FILES = (
    "overlay_install.py",
    "plugin_auto_update.py",
    "restart_notice.py",
    ".mcp.json",
    "README.md",
    ".zcode-plugin/plugin.json",
    ".claude-plugin/plugin.json",
    "hooks/hooks.json",
    "hooks/session-start.py",
    "hooks/prompt-submit.py",
    "commands/context.md",
    "commands/usage.md",
    "commands/install-overlay.md",
    "commands/uninstall-overlay.md",
    "commands/zusage-doctor.md",
    "commands/resource-monitor.md",
    "extension-main.cjs",
    "extension-view-context.js",
    "extension-view-insights.js",
    "extension-market.cjs",
    "extension-view-market.js",
    "extension-view-perf.js",
    "extension-view-perf-overview.js",
    "extension-view-perf-models.js",
    "market-engine.cjs",
    "assets_query.py",
    "extension-assets.cjs",
    "extension-view-assets.js",
    "skills/zcode-token-usage/SKILL.md",
)

# 派生清单契约（对应 docs/rules/install-release.md §1 的 6 处登记点）：
# - install.py 独立链运行目录：与 FILES 相同（独立链的 MCP 也从运行目录跑 usage_mcp.py）
STANDALONE_RUNTIME_FILES = tuple(FILES)
# - overlay_install.py 插件链运行目录：FILES 去掉从插件目录直跑的 usage_mcp.py
PLUGIN_RUNTIME_FILES = tuple(f for f in FILES if f != "usage_mcp.py")
# - 主进程冷文件（变更后需完全退出并重启客户端；热主模块也在内：旧 loader 上与 hot_reload:false 时都只能重启生效）
COLD_FILES = (
    "inject-main.cjs",
    "account-core.cjs", "account-quota.cjs",
    "account-remote.cjs",
    "plugin-updater.cjs",
    "plugin-release.cjs",
    "plugin-storage.cjs",
    "quota-client.cjs",
    "model-puller.cjs",
    "engine-patch.cjs",
    "sysmon-client.cjs",
    "python-runtime.cjs",
    "pet-library.cjs",
    # 监督核是真冷文件；域文件与热主模块同款：同步时照常记重启标记，新 loader 确认加载后才销账
    "main-supervisor.cjs", "domain-git.cjs", "domain-turn-text.cjs", "domain-release-notes.cjs", "domain-usage-detail.cjs", "domain-project-icons.cjs", "domain-market-settings.cjs", "domain-resmon.cjs", "domain-enhance.cjs", "domain-quota-detail.cjs", "domain-settings.cjs", "domain-sysmon.cjs", "domain-supporters.cjs", "domain-stats-pump.cjs", "domain-performance.cjs", "domain-theme.cjs", "theme-contract.cjs", "theme-json.cjs", "theme-store.cjs", "theme-store-worker.py",
    # 主题包信任根（specs/theme-on-demand.md §4.3）：inject-main.cjs require 的冷文件
    "theme-trust.cjs",
)
# - 关闭热重载时同样只能重启生效的热文件（overlay_install.py 的 hot_reload:false 分支与
#   plugin-updater.cjs recordRestart 的条件分支同款）
HOT_RELOAD_OFF_COLD_FILES = ("overlay.js", "zusage.py", "mobile-relay.cjs", "fastfetch-manager.cjs")
# - restart_notice.py 允许记录 hash 的文件集合（冷文件 + 禁用热重载时的热文件）
RESTART_HASH_FILES = (*COLD_FILES, *HOT_RELOAD_OFF_COLD_FILES)
# - Release ZIP 内的插件文件与完整条目
RELEASE_PLUGIN_FILES = (*FILES, *PLUGIN_ONLY_FILES)
RELEASE_ZIP_FILES = tuple(sorted((
    "LICENSE",
    "marketplace.json",
    *(PLUGIN_PREFIX + p for p in RELEASE_PLUGIN_FILES),
)))


def _load_module(name, path):
    """2.1 A07-02：compile 已读字节执行，绕开 SourceFileLoader 的 __pycache__ 预置读通道
    （与 deploy_hot/_module_from_verified_source 同一纪律；构建器输出经 pyc 中毒无转换验证入库）。"""
    code = compile(Path(path).read_bytes(), str(path), "exec")
    mod = importlib.util.module_from_spec(importlib.util.spec_from_file_location(name, path))
    exec(code, mod.__dict__)
    return mod


def check_manifests(root=ROOT):
    """校验 6 处分发清单是否与本模块定义的派生契约完全一致，返回错误描述列表。"""
    root = Path(root).resolve()
    plugin_dir = root / "plugins" / PLUGIN_NAME
    errors = []

    # (1) release_tool.py: SYNC_FILES / SOURCES / NAMES
    rt = _load_module("sync_check_release_tool", root / "release_tool.py")
    if set(rt.SYNC_FILES) != set(FILES) or len(rt.SYNC_FILES) != len(FILES):
        errors.append("release_tool.SYNC_FILES 与 sync_plugin.FILES 不一致")
    if set(rt.SOURCES) != set(RELEASE_PLUGIN_FILES) or len(rt.SOURCES) != len(RELEASE_PLUGIN_FILES):
        errors.append("release_tool.SOURCES 与 sync_plugin.RELEASE_PLUGIN_FILES 不一致")
    if tuple(rt.NAMES) != RELEASE_ZIP_FILES:
        errors.append("release_tool.NAMES 与 sync_plugin.RELEASE_ZIP_FILES 不一致")

    # (2) release_unpack.py: PLUGIN_FILES / ALLOWED_FILES
    ru = _load_module("sync_check_release_unpack", root / "release_unpack.py")
    if set(ru.PLUGIN_FILES) != set(RELEASE_PLUGIN_FILES) or len(ru.PLUGIN_FILES) != len(RELEASE_PLUGIN_FILES):
        errors.append("release_unpack.PLUGIN_FILES 与 sync_plugin.RELEASE_PLUGIN_FILES 不一致")
    if set(ru.ALLOWED_FILES) != set(RELEASE_ZIP_FILES):
        errors.append("release_unpack.ALLOWED_FILES 与 sync_plugin.RELEASE_ZIP_FILES 不一致")

    # (3) install.py: RUNTIME_FILES
    inst = _load_module("sync_check_install", root / "install.py")
    if set(inst.RUNTIME_FILES) != set(STANDALONE_RUNTIME_FILES) or len(inst.RUNTIME_FILES) != len(STANDALONE_RUNTIME_FILES):
        errors.append("install.RUNTIME_FILES 与 sync_plugin.STANDALONE_RUNTIME_FILES 不一致")

    # (4) overlay_install.py: RUNTIME_FILES & cold_files
    ov = _load_module("sync_check_overlay_install", plugin_dir / "overlay_install.py")
    if set(ov.RUNTIME_FILES) != set(PLUGIN_RUNTIME_FILES) or len(ov.RUNTIME_FILES) != len(PLUGIN_RUNTIME_FILES):
        errors.append("overlay_install.RUNTIME_FILES 与 sync_plugin.PLUGIN_RUNTIME_FILES 不一致")
    ov_src = (plugin_dir / "overlay_install.py").read_text(encoding="utf-8")
    cold_matches = re.findall(r"cold_files = (\{[^}]+\})", ov_src)
    if len(cold_matches) != 1:
        errors.append(f"overlay_install.py 中 cold_files 字面量数量异常（期望 1 处，实际 {len(cold_matches)} 处）")
    else:
        parsed_cold = ast.literal_eval(cold_matches[0])
        if set(parsed_cold) != set(COLD_FILES):
            errors.append("overlay_install.py cold_files 与 sync_plugin.COLD_FILES 不一致")
    off_matches = re.findall(r"cold_files\.update\(\(([^)]*)\)\)", ov_src)
    if len(off_matches) != 1:
        errors.append(f"overlay_install.py 中 cold_files.update 数量异常（期望 1 处，实际 {len(off_matches)} 处）")
    else:
        parsed_off = ast.literal_eval("(" + off_matches[0] + ")")
        if set(parsed_off) != set(HOT_RELOAD_OFF_COLD_FILES) or len(parsed_off) != len(HOT_RELOAD_OFF_COLD_FILES):
            errors.append("overlay_install.py hot_reload:false 增补清单与 sync_plugin.HOT_RELOAD_OFF_COLD_FILES 不一致")

    # (5) restart_notice.py: RESTART_HASH_FILES
    rn = _load_module("sync_check_restart_notice", plugin_dir / "restart_notice.py")
    rn_files = getattr(rn, "RESTART_HASH_FILES", ())
    if set(rn_files) != set(RESTART_HASH_FILES) or len(rn_files) != len(RESTART_HASH_FILES):
        errors.append("restart_notice.RESTART_HASH_FILES 与 sync_plugin.RESTART_HASH_FILES 不一致")

    # (5b) plugin-updater.cjs: 旧 loader 兜底记录重启用的清单（唯一手抄在 JS 里的一份）= 常冷 + hot_reload:false 时追加的三项
    pu_src = (root / "plugin-updater.cjs").read_text(encoding="utf-8")
    cold_expr = re.search(r"const cold = changed\.filter\((.*?)\);", pu_src, re.S)
    legacy_cold = re.findall(r'f === "([^"]+)"', cold_expr.group(1)) if cold_expr else []
    if set(legacy_cold) != set(RESTART_HASH_FILES) or len(legacy_cold) != len(RESTART_HASH_FILES):
        errors.append("plugin-updater.cjs 旧 loader 兜底清单与 sync_plugin.RESTART_HASH_FILES 不一致")
    # 常冷集与 hot_reload:false 增补集分开核对：只比并集会把「常冷清单漏列、条件分支兜底」的漂移拍平
    split_at = cold_expr.group(1).find("hot_reload === false && (") if cold_expr else -1
    legacy_always = re.findall(r'f === "([^"]+)"', cold_expr.group(1)[:split_at] if split_at >= 0 else "")
    legacy_off = re.findall(r'f === "([^"]+)"', cold_expr.group(1)[split_at:] if split_at >= 0 else "")
    if set(legacy_always) != set(COLD_FILES) or len(legacy_always) != len(COLD_FILES):
        errors.append("plugin-updater.cjs 常冷清单与 sync_plugin.COLD_FILES 不一致")
    if set(legacy_off) != set(HOT_RELOAD_OFF_COLD_FILES) or len(legacy_off) != len(HOT_RELOAD_OFF_COLD_FILES):
        errors.append("plugin-updater.cjs hot_reload:false 增补清单与 sync_plugin.HOT_RELOAD_OFF_COLD_FILES 不一致")

    # (6) .zcode-plugin/plugin.json & .claude-plugin/plugin.json: packageLayout.files
    for rel in (".zcode-plugin/plugin.json", ".claude-plugin/plugin.json"):
        mpath = plugin_dir / rel
        manifest = json.loads(mpath.read_text(encoding="utf-8"))
        layout_files = (manifest.get("packageLayout") or {}).get("files")
        if not isinstance(layout_files, list) or tuple(sorted(layout_files)) != RELEASE_ZIP_FILES or len(layout_files) != len(RELEASE_ZIP_FILES):
            errors.append(f"{rel} packageLayout.files 与 sync_plugin.RELEASE_ZIP_FILES 不一致")

    return errors


_BUNDLE_BUILDERS = (
    ("build_overlay.py", "sync_build_overlay"),
    ("build_quota.py", "sync_build_quota"),
    ("build_puller.py", "sync_build_puller"),
    ("build_sysmon.py", "sync_build_sysmon"),
    ("build_pet.py", "sync_build_pet"),
    ("build_theme.py", "sync_build_theme"),
    ("build_market.py", "sync_build_market"),   # 市场行情引擎：产物在插件目录，六层子目录拼接
    ("theme_pkg.py", "sync_theme_pkg"),   # 主题包构建器（specs/theme-on-demand.md §13.1）：--check 只做一致性，不产出主包文件
    ("build_assets_view.py", "sync_build_assets_view"),   # 会话资源中心视图页：产物在插件目录，页面源码分片拼接
    ("build_market_view.py", "sync_build_market_view"),   # 市场行情中心视图页：产物在插件目录，页面源码分片拼接
)


def _maybe_build_bundles(root=ROOT, check_only=False):
    """构建桌面、额度、模型拉取、系统状态采样、宠物素材库、市场行情引擎、会话资源中心视图页与市场行情中心视图页产物；
    油猴脚本产物不入库，由独立脚本在发版时构建。缺构建脚本一律跳过（残缺树只构建存在的产物）；
    「--check 必须全部构建器齐全」的严格性在 main() 的 check_only 路径上，不在这里——独立安装器夹具等
    局部检出会直接调本函数。"""
    for script_name, mod_name in _BUNDLE_BUILDERS:
        builder = Path(root) / "scripts" / script_name
        if not builder.is_file():
            continue
        mod = _load_module(mod_name, builder)
        rc = mod.main(["--check"] if check_only else [], root=root)
        if rc != 0:
            # 点名是哪个构建器没过：scripts/check_all.py 经本命令一次完成全部构建校验，靠这一行给出独立失败名
            print(f"构建校验失败: scripts/{script_name}" + (" --check" if check_only else ""))
            return False
    return True


def main(check_only=False, verify_manifests=False):
    if verify_manifests:
        errors = check_manifests(ROOT)
        for err in errors:
            print("清单漂移:", err)
        if errors:
            return 1
        print("6 处分发清单一致。")
        return 0
    if check_only:
        # check_all 的全部构建校验都经 sync_plugin.py --check 进程内跑：缺构建脚本必须失败并点名，
        # 静默跳过会让校验在构建器缺失时假绿（普通同步不走这里，残缺树照旧只构建存在的产物）
        missing = next((name for name, _ in _BUNDLE_BUILDERS if not (ROOT / "scripts" / name).is_file()), None)
        if missing is not None:
            print(f"缺少构建脚本: scripts/{missing}")
            return 1
    if not _maybe_build_bundles(ROOT, check_only=check_only):
        return 1
    missing = [f for f in FILES if not (ROOT / f).is_file()]
    if missing:
        print("根文件缺失:", ", ".join(missing))
        return 1
    manifest_errors = check_manifests(ROOT)
    if manifest_errors:
        for err in manifest_errors:
            print("清单漂移:", err)
        return 1
    if not check_only:
        PLUGIN.mkdir(parents=True, exist_ok=True)
    drift = []
    copies = [(name, name) for name in FILES]
    for name, destination in copies:
        src, dst = ROOT / name, PLUGIN / destination
        if dst.is_file() and filecmp.cmp(src, dst, shallow=False):
            continue
        drift.append(name)
        if not check_only:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            print(f"已同步 {name}")
    if check_only:
        if drift:
            print("插件副本过期:", ", ".join(drift), "（运行 python3 sync_plugin.py 更新）")
            return 1
        print("插件副本与根文件一致。")
    elif not drift:
        print("无需更新，副本已一致。")
    return 0


def build_target(target, *, check_only=False, verify_manifests=False, install=False):
    if target not in BUILD_TARGETS:
        raise ValueError(f"未知构建目标: {target}")
    if install and target != "minimax":
        raise ValueError("--install 仅适用于 --target minimax")
    if verify_manifests and target != "zcode":
        raise ValueError("--verify-manifests 仅适用于 --target zcode")
    if target == "zcode":
        return main(check_only=check_only, verify_manifests=verify_manifests)
    if target == "workbuddy":
        builder = _load_module("build_workbuddy", ROOT / "scripts/sync_workbuddy_plugin.py")
        return builder.main(check_only=check_only)
    builder = _load_module("build_minimax", ROOT / "scripts/build_minimax.py")
    if install:
        return builder.install(check_only=check_only)
    return builder.build(check_only=check_only)


def cli(argv):
    import argparse

    parser = argparse.ArgumentParser(allow_abbrev=False, description="同步指定宿主的独立插件包")
    parser.add_argument("--target", choices=BUILD_TARGETS, default="zcode")
    parser.add_argument("--check", action="store_true", help="只读校验选定的插件包")
    parser.add_argument("--verify-manifests", action="store_true", help="只校验 ZCode 六处分发清单")
    parser.add_argument("--install", action="store_true", help="安装已构建的 MiniMax 包，配合 --check 只读核验安装目录")
    options, unknown = parser.parse_known_args(argv)
    if unknown:
        parser.error("未知参数: " + ", ".join(unknown))
    try:
        return build_target(options.target, check_only=options.check,
                            verify_manifests=options.verify_manifests, install=options.install)
    except (OSError, ValueError, RuntimeError) as error:
        print(f"{options.target}: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    # 命令行输出钉 UTF-8（hooks/usage_mcp/token_rate 同款）：默认代码页下中文输出是 GBK 字节，
    # 按 UTF-8 解码管道输出的调用方（check_all、测试）读线程直接 UnicodeDecodeError，
    # subprocess 的 stdout/stderr 整个变 None。
    for _stream in (sys.stdout, sys.stderr):
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(cli(sys.argv[1:]))
