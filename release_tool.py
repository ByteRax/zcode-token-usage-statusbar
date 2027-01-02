#!/usr/bin/env python3
"""Build/verify local release assets; publishing requires two explicit approvals."""
import argparse
import base64
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import zipfile

# 发布链进程内禁写 pyc：spec_from_file_location 加载构建器/验证器会读写 __pycache__，
# 中毒 pyc（对齐 mtime+size）可让进程内加载执行假构建器而 read_file 读到干净源码
# （2026-12-15 三轮红队二轮 F2）。
sys.dont_write_bytecode = True

PLUGIN = "zcode-token-usage-statusbar"
PREFIX = f"plugins/{PLUGIN}/"
PLUGIN_ID = f"{PLUGIN}@zusage-marketplace"
SEMVER = r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)"
MAX_FILE = 8 * 1024 * 1024
MAX_ASSET = 16 * 1024 * 1024
MAX_MANIFEST = 256 * 1024
MAX_TOTAL = 64 * 1024 * 1024
# 油猴脚本产物不入库：publish 按发布源码现建，随 Release 作为资产分发。
# 构建输入因此与 NAMES 一样必须已提交且与 HEAD 逐字节一致。
USCRIPT_NAMES = ("zusage-mobile.user.js", "zusage-mobile.debug.user.js")
USCRIPT_BUILDER = "scripts/build_mobile_userscript.py"
# 桌面构建链的全部输入：build_overlay.py 经 with_name 按路径载入同目录的 js_strip_comments.py，它是
# 间接依赖——漏登记的话，未提交的词法器改动会静默改变发布时现建的油猴脚本（2026-12-15 审查实锤）。
USCRIPT_SOURCES = (USCRIPT_BUILDER, "scripts/build_overlay.py", "scripts/js_strip_comments.py",
                   "scripts/repo_identity.py", "src/mobile", "src/overlay")
# 独立验证器材：preflight 会执行它们来裁决六个拼接产物与油猴内嵌，被未提交改动篡改就能翻转判定
# （2026-12-15 二轮审查 F1），因此与油猴构建输入同纪律——已提交且与 HEAD 逐字节一致。
VERIFICATION_SOURCES = ("scripts/verify_js_transform.py", "scripts/verify_js_transform.cjs",
                        "scripts/vendor/acorn/acorn.js", "scripts/vendor/acorn/LICENSE",
                        "scripts/build_quota.py", "scripts/build_puller.py", "scripts/build_sysmon.py",
                        "scripts/build_pet.py", "scripts/build_market.py")
SYNC_FILES = ("usage_mcp.py", "zusage.py", "patch_install.py", "install_monitor.py",
              "inject-main.cjs", "main-supervisor.cjs", "domain-git.cjs", "domain-turn-text.cjs", "domain-release-notes.cjs", "domain-usage-detail.cjs", "domain-project-icons.cjs", "domain-market-settings.cjs", "domain-resmon.cjs", "domain-enhance.cjs", "domain-quota-detail.cjs", "domain-settings.cjs", "domain-sysmon.cjs", "domain-stats-pump.cjs", "domain-supporters.cjs", "domain-performance.cjs", "domain-theme.cjs", "theme-contract.cjs", "theme-json.cjs", "theme-store.cjs", "theme-store-worker.py", "account-core.cjs", "account-quota.cjs", "account-remote.cjs", "plugin-updater.cjs", "runtime_lock.py", "usage_stats.py", "turn-stats.js", "overlay.js", "theme-trust.cjs",
              "plugin-release.cjs", "plugin-storage.cjs", "quota-client.cjs", "model-puller.cjs", "engine-patch.cjs", "mobile-relay.cjs", "sysmon-client.cjs", "python-runtime.cjs", "pet-library.cjs", "fastfetch-manager.cjs", "release_unpack.py", "token_rate.py", "renderer_bridge.py", "token_pricing.py",

              "pending_zip_patch.py", "resmon_tool.py")
# Enumerated source paths, never a recursive glob that could collect local usage data.
SOURCES = (*SYNC_FILES, "overlay_install.py", "plugin_auto_update.py",
           "restart_notice.py", ".mcp.json", "README.md", ".zcode-plugin/plugin.json",
           ".claude-plugin/plugin.json", "hooks/hooks.json", "hooks/session-start.py",
           "hooks/prompt-submit.py", "commands/context.md", "commands/usage.md", "commands/install-overlay.md",
           "commands/uninstall-overlay.md", "commands/zusage-doctor.md", "commands/resource-monitor.md",
           "community-preferences.cjs", "community-github.cjs", "community-participation.cjs", "community-upload.cjs", "community-local.cjs", "community-oauth.cjs", "community-auth.cjs", "community-cache.cjs", "community-write.cjs", "extension-main.cjs", "extension-view-context.js", "extension-view-insights.js",
           "extension-market.cjs", "extension-view-market.js", "extension-view-perf.js",
           "extension-view-perf-overview.js", "extension-view-perf-models.js", "market-engine.cjs",
           "assets_query.py", "extension-assets.cjs", "extension-community.cjs", "extension-view-assets.js",
           "extension-view-community.js",
           "skills/zcode-token-usage/SKILL.md")
NAMES = tuple(sorted(("LICENSE", "marketplace.json", *(PREFIX + p for p in SOURCES))))
RELEVANT = ("LICENSE", "marketplace.json", "plugins", "release_tool.py", "sync_plugin.py", *SYNC_FILES,
            *USCRIPT_SOURCES, *VERIFICATION_SOURCES)


class ReleaseError(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise ReleaseError(message)


def repository(value):
    require(isinstance(value, str) and re.fullmatch(
        r"[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9][A-Za-z0-9._-]*", value),
        "repository must be explicit owner/repo (GitHub only)")
    return value


def read_file(path, limit=MAX_FILE):
    require(not path.is_symlink() and path.is_file(), f"not a regular source file: {path}")
    require(path.stat().st_size <= limit, f"oversize file: {path}")
    return path.read_bytes()


def write_lf(path, text):
    """按 UTF-8 + LF 落盘。Path.write_text 走平台文本模式，Windows 上把 \\n 写成 \\r\\n（它的 newline=
    参数要 Python 3.10）：渠道清单经 git hash-object --stdin 原样进渠道分支，跨平台对账比的也是字节。"""
    path.write_bytes(text.encode("utf-8"))


def identities(data, expected=None):
    market = json.loads(data["marketplace.json"])
    manifest = json.loads(data[PREFIX + ".zcode-plugin/plugin.json"])
    compatibility = json.loads(data[PREFIX + ".claude-plugin/plugin.json"])
    require(all(isinstance(value, dict) for value in (market, manifest, compatibility)),
            "project manifests must be JSON objects")
    version = manifest.get("version")
    require(isinstance(version, str) and re.fullmatch(SEMVER, version), "stable SEMVER required")
    require(manifest == compatibility and manifest.get("name") == PLUGIN,
            "plugin manifests/name disagree")
    require(market.get("name") == "zusage-marketplace", "marketplace name disagrees")
    entries = market.get("plugins", [])
    require(isinstance(entries, list) and len(entries) == 1, "unexpected marketplace plugins")
    entry = entries[0]
    require(isinstance(entry, dict), "marketplace entry must be an object")
    require(entry.get("name") == PLUGIN and entry.get("version") == version and
            entry.get("source") == "./plugins/" + PLUGIN, "marketplace version/name/source disagrees")
    require(manifest.get("commands") == "commands" and manifest.get("skills") == "skills",
            "plugin component paths disagree")
    require(expected is None or expected == version, "requested version disagrees")
    return version


def require_layout(data):
    # Older in-the-field unpackers (<= v1.4.5) treat a ZIP without a declared
    # layout as "must exactly match my own historical file set"; any added or
    # removed file then fails the update with "ZIP is missing required release
    # files". Both plugin manifests must therefore always declare the full ZIP
    # file set, kept in lockstep with NAMES.
    manifest = json.loads(data[PREFIX + ".zcode-plugin/plugin.json"])
    layout = manifest.get("packageLayout")
    require(isinstance(layout, dict) and type(layout.get("schemaVersion")) is int and
            layout["schemaVersion"] == 1 and isinstance(layout.get("files"), list) and
            all(isinstance(name, str) for name in layout["files"]) and
            len(layout["files"]) == len(set(layout["files"])) and
            set(layout["files"]) == set(NAMES),
            "plugin manifest packageLayout disagrees with packaged files; declare the full ZIP "
            "file set in both plugin manifests (see .zcode/skills/zcode-github-release/references/release-contract.md)")


def source_data(root, expected=None):
    plugin = root / "plugins" / PLUGIN
    require(plugin.is_dir() and not plugin.is_symlink() and not (root / "plugins").is_symlink(),
            "missing or symlink plugin source directory")
    for directory, dirs, files in os.walk(plugin, followlinks=False):
        for name in dirs + files:
            require(not (Path(directory) / name).is_symlink(), "symlink in plugin tree")
    data = {name: read_file(root / name) for name in NAMES}
    require(sum(map(len, data.values())) <= MAX_TOTAL, "oversize source tree")
    identities(data, expected)
    require_layout(data)
    for name in SYNC_FILES:
        require(read_file(root / name) == data[PREFIX + name], f"runtime copy drift: {name}")
    return data


def zip_name(version):
    return f"{PLUGIN}-v{version}.zip"


def build(root, repo, out, version=None):
    repo = repository(repo)
    data = source_data(root, version)
    version = identities(data, version)
    require(not out.exists() and not out.is_symlink(), "output directory already exists")
    out.mkdir(parents=True, exist_ok=False)
    asset = out / zip_name(version)
    # 成员一律 DEFLATE-9：在野解包器自 v1.4.0 起接受该压缩方式，体积约为不压缩时的三分之一。
    # 压缩字节可能随打包机的 zlib 实现变化，补推对账因此按内容比（reconcile），不按字节比。
    with zipfile.ZipFile(asset, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name in NAMES:
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | 0o644) << 16
            archive.writestr(info, data[name], compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    payload = read_file(asset, MAX_ASSET)
    manifest = {"schemaVersion": 1, "repository": repo, "version": version, "tag": "v" + version,
                "pluginId": PLUGIN_ID, "asset": {"name": asset.name, "size": len(payload),
                "sha256": hashlib.sha256(payload).hexdigest()}}
    path = out / "release-manifest.json"
    write_lf(path, json.dumps(manifest, indent=2, sort_keys=True) + "\n")
    verify(asset, path, repo)
    catalog = json.loads(data["marketplace.json"])
    catalog["plugins"][0]["source"] = {
        "source": "url", "type": "zip", "url":
        f"https://github.com/{repo}/releases/download/v{version}/{asset.name}",
        "sha256": manifest["asset"]["sha256"], "path": "plugins/" + PLUGIN, "stripRoot": False}
    catalog_path = out / "marketplace-release.json"
    write_lf(catalog_path, json.dumps(catalog, indent=2, sort_keys=True) + "\n")
    return {"zip": str(asset.resolve()), "manifest": str(path.resolve()),
            "catalog": str(catalog_path.resolve()), **manifest}


def verify(asset, manifest_path, repo=None, root=None):
    require(asset.name != manifest_path.name and manifest_path.name == "release-manifest.json",
            "expected separate release-manifest.json")
    # 2.3-A10②：本函数会 exec 工具自目录的 release_unpack.py——身份核对收编进 verify() 本体，
    # publish 与独立 verify/reconcile 子命令共用同一道门；仅当「被发布仓库就是工具自目录」
    # （真实发布形态）才核对，外带运行（测试沙箱）时其自目录不属于本仓库，无从对本 head 核对。
    tool_dir = Path(__file__).resolve().parent
    if root is not None:
        check_root = Path(root) if tool_dir == Path(root).resolve() else None
    else:
        check_root = Path.cwd() if tool_dir == Path.cwd().resolve() else None
    if check_root is not None:
        head = run(check_root, "git", "rev-parse", "--verify", "HEAD^{commit}").decode().strip()
        _require_equipment_committed(check_root, head, ("release_unpack.py",))
    manifest = json.loads(read_file(manifest_path, MAX_MANIFEST))
    require(isinstance(manifest, dict), "release manifest must be a JSON object")
    repository(manifest.get("repository"))
    require(repo is None or repository(repo) == manifest["repository"], "repository disagrees")
    version = manifest.get("version")
    require(isinstance(version, str) and re.fullmatch(SEMVER, version), "stable SEMVER required")
    require(type(manifest.get("schemaVersion")) is int and manifest["schemaVersion"] == 1 and
            manifest.get("tag") == "v" + version and manifest.get("pluginId") == PLUGIN_ID,
            "release manifest identity disagrees")
    record = manifest.get("asset", {})
    require(isinstance(record, dict), "asset record must be a JSON object")
    payload = read_file(asset, MAX_ASSET)
    require(asset.name == record.get("name") == zip_name(version) and
            type(record.get("size")) is int and record["size"] == len(payload) and
            record.get("sha256") == hashlib.sha256(payload).hexdigest(), "asset name/size/hash disagrees")
    # Check bounded compression/resources before our ZIP reads; never import ZIP code.
    helper_path = Path(__file__).resolve().with_name("release_unpack.py")
    helper = _module_from_verified_source(helper_path, "release_tool_unpack")
    with tempfile.TemporaryDirectory(prefix="zusage-release-verify-") as temporary:
        try:
            helper.unpack(asset.absolute(), manifest_path.absolute(), manifest["repository"], version,
                          Path(temporary) / "marketplace")
        except (ValueError, OSError, TypeError, RuntimeError, EOFError, RecursionError,
                zipfile.BadZipFile, zipfile.LargeZipFile, helper.zlib.error) as error:
            raise ReleaseError(f"release unpack validation failed: {error}") from error
    with zipfile.ZipFile(asset) as archive:
        members = archive.infolist()
        require(len(members) == len(NAMES), "unexpected ZIP entries or duplicate names")
        data = {}
        total = 0
        for member in members:
            name = member.filename
            path = PurePosixPath(name)
            mode = member.external_attr >> 16
            require(name in NAMES and not path.is_absolute() and ".." not in path.parts and
                    "\\" not in name and ":" not in name and name not in data,
                    f"unsafe or non-source ZIP entry: {name}")
            require(not member.is_dir() and stat.S_IFMT(mode) in (0, stat.S_IFREG) and
                    not member.flag_bits & 1 and member.compress_type in
                    (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED), "non-regular/encrypted/unsupported ZIP entry")
            total += member.file_size
            require(member.file_size <= MAX_FILE and total <= MAX_TOTAL, "oversize ZIP contents")
            data[name] = archive.read(member)
        require(set(data) == set(NAMES), "missing ZIP source")
        identities(data, version)
        require_layout(data)
    return manifest


def run(root, *args):
    result = subprocess.run(args, cwd=root, capture_output=True, check=False)
    require(result.returncode == 0, f"command failed: {' '.join(args)}\n" +
            result.stderr.decode("utf-8", errors="replace"))
    return result.stdout


def run_input(root, args, data):
    result = subprocess.run(args, cwd=root, input=data, capture_output=True, check=False)
    require(result.returncode == 0, f"command failed: {' '.join(args)}\n" +
            result.stderr.decode("utf-8", errors="replace"))
    return result.stdout


def zip_members(path):
    with zipfile.ZipFile(io.BytesIO(read_file(path, MAX_ASSET))) as archive:
        return [(member.filename, archive.read(member)) for member in archive.infolist()]


def release_catalog(repo, version, asset_name, sha256, marketplace):
    catalog = json.loads(marketplace)
    require(isinstance(catalog, dict) and isinstance(catalog.get("plugins"), list)
            and len(catalog["plugins"]) == 1, "marketplace catalog shape disagrees")
    catalog["plugins"][0]["source"] = {
        "source": "url", "type": "zip", "url":
        f"https://github.com/{repo}/releases/download/v{version}/{asset_name}",
        "sha256": sha256, "path": "plugins/" + PLUGIN, "stripRoot": False}
    return json.dumps(catalog, indent=2, sort_keys=True) + "\n"


def reconcile(repo, asset, manifest_path, published_asset, published_manifest_path, catalog_out):
    """补推前的对账：重建包与线上发布包各自通过 verify 且身份
    一致；字节相同直接通过，字节不同（打包机或压缩实现不同）时逐成员比对内容。渠道清单
    必须指向真正托管的那份包，所以 sha256 恒取线上发布清单的值。"""
    repo = repository(repo)
    rebuilt = verify(asset, manifest_path, repo)
    published = verify(published_asset, published_manifest_path, repo)
    for key in ("repository", "version", "tag", "pluginId"):
        require(rebuilt[key] == published[key], f"rebuilt release {key} disagrees with the published release")
    require(rebuilt["asset"]["name"] == published["asset"]["name"], "rebuilt asset name disagrees")
    rebuilt_bytes, published_bytes = read_file(asset, MAX_ASSET), read_file(published_asset, MAX_ASSET)
    byte_identical = rebuilt_bytes == published_bytes
    require(byte_identical or zip_members(asset) == zip_members(published_asset),
            "rebuilt package differs from the published release")
    catalog = release_catalog(repo, published["version"], published["asset"]["name"],
                              published["asset"]["sha256"], dict(zip_members(published_asset))["marketplace.json"])
    write_lf(catalog_out, catalog)
    return {"byteIdentical": byte_identical, "version": published["version"],
            "sha256": published["asset"]["sha256"], "rebuiltSha256": rebuilt["asset"]["sha256"],
            "catalog": str(catalog_out.resolve())}


def channel_commit(root, catalog_path, version, parent=None, orphan=False, expect_sha256=None):
    """把渠道清单做成只含 marketplace.json 与 LICENSE 的提交对象。
    不动工作区与索引、不推送：推送由发布技能按独立授权执行。已有分支必须给 parent——市场克隆按
    快进跟进分支，孤儿 tip 会让它们静默卡在旧清单（issue #497）；orphan=True 只用于首次创建分支。
    R2 review P0 追加的对账（expect_sha256 可选，来自当次核验过的 release-manifest.json）：
    source 必须是 url/zip、path/stripRoot 精确、sha256 与期望摘要一致；url 必须是本版本资产在
    主机白名单（CHANNEL_URL_HOSTS）上的规范 Release 下载地址（拒绝 latest／临时 CDN／本地源码）；
    icon 必须是 jsDelivr GitHub 路径，GitHub 渠道清单的 icon 仓库须与 URL 仓库一致（GitCode 渠道
    清单刻意保留 jsDelivr 的 GitHub 路径，与镜像 owner 不同——两分支清单不能互换）。带 parent 时
    还要求新清单与分支现有清单同渠道（同 URL 主机），两条渠道清单互换在这里被拒。"""
    root = Path(root).resolve()
    require(isinstance(version, str) and re.fullmatch(SEMVER, version), "stable SEMVER required")
    require(not (parent and orphan), "--parent and --orphan are mutually exclusive")
    require(orphan or parent,
            "channel-commit refuses to create an orphan commit: marketplace consumers fast-forward the "
            "branch, an orphan tip silently strands them on the old manifest (issue #497); pass "
            "--parent <remote tip> to build on the branch, or --orphan only when creating a new branch")
    catalog = read_file(Path(catalog_path), MAX_MANIFEST)
    parsed = json.loads(catalog)
    plugins = parsed.get("plugins") if isinstance(parsed, dict) else None
    entry = plugins[0] if isinstance(plugins, list) and plugins else None
    require(isinstance(entry, dict) and entry.get("name") == PLUGIN and entry.get("version") == version,
            "channel catalog plugin/version disagrees")
    source = entry.get("source")
    require(isinstance(source, dict), "channel catalog asset disagrees")
    require(source.get("source") == "url" and source.get("type") == "zip",
            "channel catalog source must be a release ZIP URL")
    require(source.get("path") == "plugins/" + PLUGIN, "channel catalog source path disagrees")
    require(source.get("stripRoot", False) is False, "channel catalog stripRoot must be absent or false")
    digest = source.get("sha256")
    require(re.fullmatch("[0-9a-f]{64}", str(digest or "")), "channel catalog asset disagrees")
    require(expect_sha256 is None or digest == expect_sha256,
            "channel catalog sha256 disagrees with the expected release digest")
    url = urllib.parse.urlsplit(str(source.get("url", "")))
    require(url.scheme == "https" and url.hostname in CHANNEL_URL_HOSTS and
            not url.query and not url.fragment and not url.username and not url.password,
            "channel catalog url host/scheme disagrees")
    # 精确形状 /<owner>/<repo>/releases/download/v<version>/<asset>：不接受 latest、其他版本、
    # 其他资产名或查询串。
    match = re.fullmatch(r"/([^/]+)/([^/]+)/releases/download/v" + re.escape(version) +
                         "/" + re.escape(zip_name(version)), url.path or "")
    require(match is not None,
            "channel catalog url must be the exact release download URL for this version")
    url_repo = (match.group(1), match.group(2))
    repository("/".join(url_repo))
    icon = urllib.parse.urlsplit(str(entry.get("icon", "")))
    icon_match = re.fullmatch(r"/gh/([^/]+)/([^/]+)@main/docs/promo/icon\.webp", icon.path or "")
    require(icon.scheme == "https" and icon.hostname == "cdn.jsdelivr.net" and
            icon_match is not None and not icon.query and not icon.fragment,
            "channel catalog icon must be the jsDelivr GitHub icon path")
    icon_repo = (icon_match.group(1), icon_match.group(2))
    repository("/".join(icon_repo))
    if url.hostname == "github.com":
        require(icon_repo == url_repo,
                "github channel catalog icon must match the release repository")
    parent_sha = None
    if parent:
        parent_sha = run(root, "git", "rev-parse", "--verify", "--quiet", parent + "^{commit}").decode().strip()
        # 互换防护（R2 incidents I11）：渠道分支的既有 marketplace.json 就是它的渠道身份，
        # 新清单的下载主机必须与之一致——plugin-releases 只认 github.com，plugin-releases-gitcode
        # 只认 gitcode.com/raw.gitcode.com。
        parent_catalog = json.loads(run(root, "git", "show", f"{parent_sha}:marketplace.json"))
        parent_plugins = parent_catalog.get("plugins") if isinstance(parent_catalog, dict) else None
        parent_entry = parent_plugins[0] if isinstance(parent_plugins, list) and parent_plugins else None
        parent_source = parent_entry.get("source") if isinstance(parent_entry, dict) else None
        parent_url = urllib.parse.urlsplit(str(parent_source.get("url", ""))) \
            if isinstance(parent_source, dict) else None
        require(parent_url is not None and parent_url.scheme == "https" and
                parent_url.hostname in CHANNEL_URL_HOSTS,
                "parent channel commit has no recognizable channel catalog")
        require(parent_url.hostname == url.hostname,
                "channel catalog host disagrees with the branch's existing channel; the GitHub and "
                "GitCode channel catalogs must not be swapped")
    entries = {"LICENSE": read_file(root / "LICENSE", MAX_MANIFEST), "marketplace.json": catalog}
    tree_lines = []
    for name in sorted(entries):
        oid = run_input(root, ["git", "hash-object", "-w", "--stdin"], entries[name]).decode().strip()
        tree_lines.append(f"100644 blob {oid}\t{name}")
    tree = run_input(root, ["git", "mktree"], ("\n".join(tree_lines) + "\n").encode("utf-8")).decode().strip()
    command = ["git", "commit-tree", tree, "-m", f"chore: 更新渠道清单 {version}"]
    if parent_sha:
        command[3:3] = ["-p", parent_sha]
    return {"commit": run(root, *command).decode().strip(), "tree": tree, "parent": parent_sha,
            "files": sorted(entries), "version": version}


def gh_json(root, endpoint, *flags):
    return json.loads(run(root, "gh", "api", endpoint, "--hostname", "github.com",
                          "--method", "GET", *flags))


GITCODE_API = "https://api.gitcode.com/api/v5"
# Asset hosts the updater may download GitCode release files from. Verified on the
# first real mirror upload; extend only together with plugin-release.cjs fetchBytes.
GITCODE_ASSET_HOSTS = ("gitcode.com", "raw.gitcode.com")
# 渠道清单 source.url 的主机白名单（channel_commit 对账用）：plugin-releases 只应出现
# github.com，plugin-releases-gitcode 只应出现 GitCode 下载主机——与 GITCODE_ASSET_HOSTS 同源。
CHANNEL_URL_HOSTS = ("github.com", *GITCODE_ASSET_HOSTS)


def gitcode_repository(value):
    require(isinstance(value, str) and re.fullmatch(
        r"[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9][A-Za-z0-9._-]*", value),
        "--gitcode-repo must be explicit owner/repo")
    return value


def gitcode_api(path, token=None, query=None, method="GET", body=None, headers=None, timeout=120):
    # Returns (status, body) for every HTTP outcome so callers can branch on 404;
    # never surface full URLs on failure: the access_token rides in the query string.
    params = dict(query or {})
    if token:
        params["access_token"] = token
    url = GITCODE_API + path + ("?" + urllib.parse.urlencode(params) if params else "")
    request = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        with error:
            return error.code, error.read()
    except (urllib.error.URLError, OSError, TimeoutError) as error:
        detail = error.reason if isinstance(error, urllib.error.URLError) else error
        raise ReleaseError(f"gitcode api {method} {path} failed: {detail}") from None


class _TraceRedirects(urllib.request.HTTPRedirectHandler):
    # Record every redirect hop so the observed host chain can be pinned in
    # plugin-release.cjs fetchBytes; never log query strings (may carry tokens).
    def __init__(self, hops):
        self.hops = hops

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        self.hops.append(urllib.parse.urlsplit(newurl)._replace(query=None).geturl())
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def download_traced(url, hops, timeout=120):
    opener = urllib.request.build_opener(_TraceRedirects(hops))
    request = urllib.request.Request(url, headers={"User-Agent": "zusage-release-tool"})
    with opener.open(request, timeout=timeout) as response:
        # 有界下载（输入侧 read_file 的 MAX_ASSET 同款上限）：异常大响应先按上限截断，
        # 后续 sha256 字节比对失败仍 fail-closed，但内存不被放大
        return response.read(MAX_ASSET + 1), response.geturl()


def userscript_inputs(root):
    """油猴脚本的构建输入文件：两个构建脚本、桌面构建链共用的去注释器与 src/mobile 下的全部分片。
    src/overlay 整个目录登记在 RELEVANT 里做脏/未跟踪检查，其行尾差异由 NAMES 里逐字节比对的
    overlay.js 兜住（两者由同一批分片构建）。产物不入库，发布时现建，所以这些输入必须与 NAMES
    同样已提交；新增公共构建模块（构建器 with_name 载入的同目录文件）必须同步登记到这里，
    tests/test_release_tool.py 的静态登记网盯着 build_overlay/build_mobile_userscript 的载入点。"""
    mobile = sorted(path for path in (root / "src" / "mobile").glob("*.js") if path.is_file())
    require(mobile, "missing userscript sources under src/mobile")
    return (USCRIPT_BUILDER, "scripts/build_overlay.py", "scripts/js_strip_comments.py",
            "scripts/repo_identity.py",
            *(path.relative_to(root).as_posix() for path in mobile))


def build_userscripts(root, out_dir):
    """按被发布仓库自己的源码构建正式/调试两份油猴脚本到发布目录。
    构建器取自该仓库：连同它的输入一起受 preflight 的「已提交且与 HEAD 一致」约束。"""
    path = root / USCRIPT_BUILDER
    builder = _module_from_verified_source(path, "release_tool_userscript_builder")
    try:
        variants = builder.build(root)
    except (getattr(builder, "BuildError", ()), ValueError, OSError) as error:
        # 构建器自身的 BuildError，或桌面构建器的 ValueError / 分片读写失败：都是发布前可读的失败
        raise ReleaseError(f"userscript build failed: {error}") from None
    require([name for name, _ in variants] == list(USCRIPT_NAMES),
            "userscript builder returned unexpected products")
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    paths = []
    for name, data in variants:
        require(0 < len(data) <= MAX_ASSET, "oversize userscript: " + name)
        target = out_dir / name
        target.write_bytes(data)
        paths.append(target)
    return paths


def upload_command(tag, paths, repo):
    """显式的资产列表：ZIP、release-manifest.json 与两份油猴脚本，不用下标切片拼参。"""
    return ["gh", "release", "upload", tag, *(str(path) for path in paths), "--repo", "github.com/" + repo]


def _module_from_verified_source(path, name):
    """2.3-A5：从刚读到的字节 compile 执行——spec_from_file_location 的 SourceFileLoader 会照读
    __pycache__ 里 mtime/size 对齐的预置 pyc（实测），sys.dont_write_bytecode 只禁写不禁读；
    这里统一绕开缓存语义，执行的永远是刚从磁盘读到的字节。"""
    code = compile(read_file(path), str(path), "exec")
    module = importlib.util.module_from_spec(importlib.util.spec_from_file_location(name, path))
    exec(code, module.__dict__)
    return module


def assemble_overlay(root):
    """用被发布仓库自己的拼接脚本组装 src/overlay 分片——与油猴构建器同一入口（build_overlay.assemble_bytes）。"""
    path = root / "scripts" / "build_overlay.py"
    builder = _module_from_verified_source(path, "release_tool_overlay_builder")
    try:
        assembled, _ = builder.assemble_bytes(root / "src" / "overlay")
    except (ValueError, OSError) as error:   # 分片缺失、命名不符、非 UTF-8、闭包锚点缺失：构建器以这两类报错
        raise ReleaseError(f"overlay assembly failed: {error}") from None
    return assembled


def theme_release_inputs(root):
    """按需下载架构的发布输入预检（specs/theme-on-demand.md §13/§4.3）：主包排除、构建可复现、
    vendor 摘要由被发布仓库自己的 theme_pkg.py `check` 裁决，信任根严格性（拒绝占位态、
    test: true、空公钥、非 https 源、占位主机名）由 `release-inputs` 追加裁决——主包不再携带
    Pixi 与主题代码后，引擎源一致性核对由这道包级预检取代。非零退出即预检失败并透传输出。"""
    try:
        run(root, sys.executable, "-B", "scripts/theme_pkg.py", "release-inputs", "--root", str(root))
    except ReleaseError as error:
        raise ReleaseError(
            "theme release inputs preflight failed (scripts/theme_pkg.py release-inputs); 裁决器输出:\n"
            + str(error)) from None


def _load_transform_verifier(root):
    path = root / "scripts" / "verify_js_transform.py"
    read_file(path)
    return _module_from_verified_source(path, "release_tool_transform_verifier")


def _artifact_entry(label):
    """六个拼接产物名 → 冻结 ZIP 里的条目名（market 本就是插件内路径，其余在根、随包进插件副本）。"""
    return label if label.startswith(PREFIX) else PREFIX + label


def _materialize_snapshot(root, head):
    """从固定提交物化发布输入快照（R04）：先 git ls-tree 枚举该提交树，再逐个 cat-file 读取——
    从头到尾不列工作树目录、不信任任何工作树代码来报清单。覆盖：六产物全部分片
    （PRODUCT_SPECS 口径，由快照里的验证器给出）＋油猴构建链＋mobile 分片＋验证器材。
    枚举只认 ls-tree 清单里的名字，随后用快照验证器的 bundle_source_files 复核口径一致；
    器材/构建器缺失、清单被剥离都按发布阻断处理（fail-closed）。"""
    listing = run(root, "git", "ls-tree", "-r", "--name-only", head, "--", "src", "scripts")
    names = sorted(listing.decode("utf-8").splitlines())
    require(names, "fixed-commit tree has no publish inputs under src/ or scripts/")
    require(all(name and not name.startswith("/") and "\\" not in name and
                ".." not in name.split("/") and not name.endswith("/") for name in names),
            "unexpected path in fixed-commit tree")
    core = tuple(dict.fromkeys((*VERIFICATION_SOURCES, USCRIPT_BUILDER,
                                "scripts/build_overlay.py", "scripts/js_strip_comments.py",
                                "scripts/repo_identity.py")))
    require(all(name in set(names) for name in core),
            "fixed-commit tree is missing registered build or verification inputs")
    snapshot = Path(tempfile.mkdtemp(prefix="zusage-release-head-snapshot-"))
    try:
        def materialize(items):
            for name in items:
                target = snapshot / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(run(root, "git", "cat-file", "blob", f"{head}:{name}"))

        materialize(core)
        verifier = _load_transform_verifier(snapshot)
        shard_prefixes = tuple(sorted({spec[3] + "/" for spec in verifier.PRODUCT_SPECS} | {"src/mobile/"}))
        shards = tuple(name for name in names if name.startswith(shard_prefixes))
        require(any(name.startswith("src/mobile/") and name.endswith(".js") for name in shards),
                "fixed-commit tree has no userscript sources under src/mobile")
        materialize(shards)
        # 口径复核：快照构建器自己枚举出的分片必须就是从提交树列出的那批——
        # 构建器消费面变化而枚举未跟时这里先红（与 tests 的静态登记网互为备份）。
        enumerated = verifier.bundle_source_files(snapshot)
        require(enumerated and set(enumerated) <= set(shards),
                "builder shard enumeration disagrees with the fixed-commit tree")
        return snapshot
    except BaseException:
        shutil.rmtree(snapshot, ignore_errors=True)
        raise


def _verify_transform_snapshot(snapshot, asset):
    """快照上的发布期转换安全证明（R04，取代读工作树的 _verify_transform）：
    1. 六个候选拼自快照分片（生产口径），原文取同一分片的未去注释拼接，逐对绑死；
    2. 独立裁判（vendored acorn）证明「转换只删了注释」（语法/AST/Token/行号/重构五重）；
    3. 候选逐字节等于冻结 ZIP 的对应条目——验证对象与将上传的发布物同源，不再读工作树文件。
    node/裁判/acorn 缺失或任何一项失败都按发布阻断处理（fail-closed）。
    返回（从快照载入的）验证器模块与冻结条目字典，供油猴内嵌核对复用同一来源。"""
    module = _load_transform_verifier(snapshot)
    entries = sorted({_artifact_entry(label) for label, *_ in module.PRODUCT_SPECS} | {PREFIX + "overlay.js"})
    with zipfile.ZipFile(asset) as archive:
        frozen = {name: archive.read(name) for name in entries}
    try:
        products = module.assemble_products(snapshot)
        jobs = []
        for label, builder_rel, mode, src_rel in module.PRODUCT_SPECS:
            builder = module._load_builder(snapshot, builder_rel)
            base = snapshot if mode == "root" else snapshot / src_rel
            original = builder.assemble_bytes(base, strip_comments=False)[0]
            jobs.append({"label": label, "original": original.decode("utf-8"),
                         "stripped": products[label].decode("utf-8"),
                         "sourceSha256": hashlib.sha256(original).hexdigest(),
                         "artifactSha256": hashlib.sha256(products[label]).hexdigest(),
                         "rawBytes": len(original), "strippedBytes": len(products[label])})
        results = module.validate_results(jobs, module.verify_jobs(jobs))
        for job, result in zip(jobs, results):
            require(result["ok"], f"[{job['label']}] 转换验证失败: {result.get('error', 'unknown')}")
    except (ValueError, OSError) as error:   # VerificationError/缺文件/进程失败都归一到发布错误
        raise ReleaseError(f"transform verification failed: {error}") from None
    for label, data in products.items():
        require(frozen[_artifact_entry(label)] == data,
                f"{label} does not match the assembled shards; run sync_plugin.py and commit")
    return module, frozen


def _snapshot_userscripts(snapshot):
    """在快照目录上单次构建正式/调试油猴脚本，返回内存字节（§14.5：输入来自固定提交且
    完整性已过、候选只进自有快照目录、验证与上传消费同一份字节——双构建减为一次）。"""
    builder_path = snapshot / USCRIPT_BUILDER
    builder = _module_from_verified_source(builder_path, "release_tool_userscript_snapshot")
    try:
        variants = builder.build(snapshot)
    except (getattr(builder, "BuildError", ()), ValueError, OSError) as error:
        # 构建器自身的 BuildError，或桌面构建器的 ValueError / 分片读写失败：都是发布前可读的失败
        raise ReleaseError(f"userscript build failed: {error}") from None
    require([name for name, _ in variants] == list(USCRIPT_NAMES),
            "userscript snapshot build returned unexpected products")
    return [(name, data) for name, data in variants]


def _require_userscripts_embed_published_overlay(verifier, rebuilt, snapshot):
    """油猴脚本内嵌的 OVERLAY_CODE 用 acorn 定位真实声明（恰好 1 处、字符串字面量、无重赋值），
    解码值与**同一快照现建的 desktop_bytes() 口径 overlay** 逐字符一致——Theme Engine 2.0 R15 起
    油猴内嵌/注入的是排除 05-theme-* 的 mobile 口径（移动端三重 fail-closed，主题分片不可达死码），
    不是冻结 ZIP 里的全量 overlay.js 条目；全量条目与分片的逐字节绑定由 _verify_transform_snapshot
    的 products 循环负责，两条核对合起来仍然钉死「内嵌字节可由已提交分片确定重建」。
    `字面量子串存在`只证明出现过，不证明被消费（2026-12-15 三轮 F04/§12.1）。rebuilt 是内存字节，
    验证器与构建器来自与候选同源的快照，不再读工作树与工作树验证器。"""
    if not rebuilt:
        return
    builder = _module_from_verified_source(snapshot / USCRIPT_BUILDER, "release_tool_userscript_snapshot")
    try:
        mobile_overlay = builder.desktop_bytes(snapshot / "src" / "overlay")
    except (getattr(builder, "BuildError", ()), ValueError, OSError) as error:
        raise ReleaseError(f"userscript overlay rebuild failed: {error}") from None
    try:
        verifier.verify_userscript_overlays(entries=[(name, data, mobile_overlay) for name, data in rebuilt])
    except (ValueError, OSError) as error:   # VerificationError 归一为发布错误
        raise ReleaseError(f"userscript embed verification failed: {error}") from None


def _require_equipment_committed(root, head, names):
    """（2026-12-16 红队二轮 F01）在任何工作树验证器材/构建器被 exec 之前，先核对其
    「已提交＋与发布级 head 逐字节一致」——纯静态文件名元组＋git 对象读取，不执行仓内代码。
    之后的 _load_transform_verifier / bundle_source_files / assemble_overlay 执行的才是已核对
    身份的提交版器材；否则预置篡改的未提交器材先执行，脏检查与逐字节循环会被整个空转绕过。"""
    for name in names:
        require((root / name).is_file(), f"verification equipment missing: {name}")
        oid = run(root, "git", "hash-object", "--", name).decode().strip()
        require(oid == run(root, "git", "rev-parse", f"{head}:{name}").decode().strip(),
                f"verification equipment not committed in HEAD: {name}")
        require(run(root, "git", "cat-file", "blob", f"{head}:{name}") == read_file(root / name),
                f"line endings differ from HEAD: {name}; re-checkout with LF (see docs/maintaining.md)")


def preflight(root, repo, manifest, asset, head=None):
    """输入完整性与发布资格裁决。head 是发布级固定提交（R04）：调用方在 publish 开始时解析
    一次传入，之后所有 git 对象读取都用它，HEAD 并发移动不再影响本链；传 None 时就地解析
    （兼容直接调用）。返回 (head, rebuilt)：rebuilt 是快照单次构建的油猴候选字节。"""
    data = source_data(root, manifest["version"])
    with zipfile.ZipFile(asset) as archive:
        require(all(archive.read(name) == content for name, content in data.items()),
                "ZIP is not the current repository source")
    top = run(root, "git", "rev-parse", "--show-toplevel").decode().strip()
    require(Path(top).resolve() == root.resolve(), "--root must be the git repository root")
    if head is None:
        head = run(root, "git", "rev-parse", "--verify", "HEAD^{commit}").decode().strip()
    # F01（2026-12-16 红队二轮，P0）：先核对器材身份，再执行任何工作树器材——下面的
    # _load_transform_verifier/bundle_source_files 会 exec 验证器与六个构建器，assemble_overlay
    # 会 exec build_overlay.py（F03）；预置篡改的未提交器材若先于本核对执行，脏检查与
    # 逐字节循环就被整个空转。静态元组核对不需要执行任何仓内代码。
    _require_equipment_committed(root, head, (*VERIFICATION_SOURCES, USCRIPT_BUILDER,
                                              "scripts/build_overlay.py", "scripts/js_strip_comments.py",
                                              "scripts/theme_pkg.py"))   # 主题包发布输入预检的裁决器同为发布器材（specs/theme-on-demand.md §13）
    # 六个构建器实际消费的分片文件逐一进发布输入完整性（2026-12-15 三轮 F02）：
    # 按枚举清单查脏/未跟踪，再进下面的已提交与逐字节循环——目录名不算字节级证明。
    bundle_files = _load_transform_verifier(root).bundle_source_files(root)
    # 目录级 pathspec 兜住「分片被删除」（枚举只能看见现存文件，删除要靠产品源码目录本身）
    bundle_dirs = sorted({spec[3] for spec in _load_transform_verifier(root).PRODUCT_SPECS})
    # 按需下载架构（specs/theme-on-demand.md §13.2）：主题包源树同口径入环——分片改了不重建，
    # 预检的 release-inputs 裁决（下方 theme_release_inputs）拿到的就是过期原文，
    # committed/byte 环必须同样覆盖；目录级 pathspec 同款兜住整树被删。
    theme_src_dirs = ("src/theme-engine", "src/theme-pack")
    theme_src_present = tuple(directory for directory in theme_src_dirs if (Path(root) / directory).is_dir())
    theme_files = sorted(
        str(path.relative_to(root).as_posix())
        for directory in theme_src_present
        for path in (Path(root) / directory).rglob("*") if path.is_file())
    for extra in ("src/theme-contract.cjs", "theme-trust.cjs"):
        if (Path(root) / extra).is_file():
            theme_files.append(extra)
    require(not run(root, "git", "status", "--porcelain", "--untracked-files=all",
                   "--", *RELEVANT, *bundle_files, *bundle_dirs, *theme_src_present, *theme_files),
            "relevant git files are dirty or untracked")
    for name in (".gitattributes", *NAMES, *userscript_inputs(root), *VERIFICATION_SOURCES, *bundle_files, *theme_files):
        # 先比经 git 清洗过滤器（CRLF→LF 归一化）后的 blob OID，区分“内容未提交”；
        # 再要求逐字节一致：发布包取的是工作区字节，Windows 的 CRLF 检出会让同一 tag
        # 打出不同产物。.gitattributes 已固定 eol=lf，旧检出须按 maintaining.md 重新检出。
        # 两处都按发布级固定 SHA 取对象（R04），不用可被并发移动的 HEAD 字面量。
        oid = run(root, "git", "hash-object", "--", name).decode().strip()
        require(oid == run(root, "git", "rev-parse", f"{head}:{name}").decode().strip(),
                "source not committed in HEAD")
        working = data[name] if name in data else read_file(root / name)
        require(run(root, "git", "cat-file", "blob", f"{head}:{name}") == working,
                f"line endings differ from HEAD: {name}; re-checkout with LF (see docs/maintaining.md)")
    # 分片已提交但漏同步（改了 src/overlay 却没跑 sync_plugin.py 就提交）：油猴脚本内嵌的是发布时现建的分片拼接，
    # ZIP 里的是 overlay.js，两边会不一致。发布包取的是工作区字节，上面的循环已保证它与 HEAD 逐字节一致，
    # 所以拿工作区的分片拼接结果比两份 overlay.js（根目录与插件副本）即可。
    assembled = assemble_overlay(root)
    for name in ("overlay.js", PREFIX + "overlay.js"):
        require(assembled == (data[name] if name in data else read_file(root / name)),
                "overlay.js does not match the assembled src/overlay shards; run sync_plugin.py and commit")
    # 按需下载架构（specs/theme-on-demand.md §13）：主题包发布输入预检——主包排除、构建可
    # 复现、vendor 摘要与信任根严格性由被发布仓库自己的 theme_pkg.py 裁决，非零退出即预检失败。
    theme_release_inputs(root)
    # R04 快照段：输入枚举、六产物候选、油猴候选全部出自固定提交树——这一步之后工作树
    # 再怎么变都影响不了本链。转换证明升级为「快照候选 == 冻结 ZIP 条目」，油猴在快照上
    # 单次构建并核对内嵌（fail-closed：快照目录在 finally 清理，此时尚无任何产物落盘）。
    snapshot = None
    try:
        snapshot = _materialize_snapshot(root, head)
        verifier, frozen = _verify_transform_snapshot(snapshot, asset)
        rebuilt = _snapshot_userscripts(snapshot)
        _require_userscripts_embed_published_overlay(verifier, rebuilt, snapshot)
    finally:
        if snapshot is not None:
            shutil.rmtree(snapshot, ignore_errors=True)
    remotes = run(root, "git", "remote", "-v").decode().splitlines()
    urls = [line.split()[1] for line in remotes if len(line.split()) >= 2]
    require(any(re.fullmatch(r"(?:https://github\.com/|git@github\.com:|ssh://git@github\.com/)" +
                             re.escape(repo) + r"(?:\.git)?/?", url, re.I) for url in urls),
            "explicit repository is not a configured GitHub remote")
    tag = manifest["tag"]
    require(run(root, "git", "rev-parse", "--verify", f"refs/tags/{tag}^{{commit}}").decode().strip()
            == head, "local tag does not point to HEAD")
    run(root, "gh", "auth", "status", "--hostname", "github.com")
    info = gh_json(root, f"repos/{repo}")
    require(info.get("full_name", "").lower() == repo.lower() and
            info.get("permissions", {}).get("push") is True, "no push permission for explicit repo")
    obj = gh_json(root, f"repos/{repo}/git/ref/tags/{tag}")["object"]
    for _ in range(4):
        if obj.get("type") == "commit":
            break
        require(obj.get("type") == "tag" and re.fullmatch(r"[0-9a-f]{40}", obj.get("sha", "")),
                "invalid remote tag")
        obj = gh_json(root, f"repos/{repo}/git/tags/{obj['sha']}")["object"]
    require(obj.get("type") == "commit" and obj.get("sha") == head, "remote tag does not point to HEAD")
    pages = gh_json(root, f"repos/{repo}/releases?per_page=100", "--paginate", "--slurp")
    require(isinstance(pages, list) and all(isinstance(page, list) for page in pages),
            "unexpected GitHub release listing")
    require(not any(release.get("tag_name") == tag for page in pages for release in page),
            "release already exists (including drafts); refusing overwrite — 若上次发布中断留下草稿，"
            f"可用 `gh release delete {tag} --repo {repo} -y` 清理后重试")
    return head, rebuilt


def release_create_only():
    """R2 发布器专项（prepare/DELTA.md「发布器专项」、ops/RECOVERY.md §2.4）的 opt-in
    严格新建保护：进程环境变量 RAXBOX_RELEASE_CREATE_ONLY 精确等于 "1" 时，gitcode_mirror
    遇到同 tag 已有 Release 一律拒绝（列出既有附件与状态，不上传任何字节），POST 创建回读
    疑似既有发布（带附件）也拒绝——首发布与超时补建都只允许「查无 → 新建 → 上传」一条路。
    未设置或为任何其他值时与既有默认行为完全一致（同名 Release 复用并续传，既有测试不动）。"""
    return os.environ.get("RAXBOX_RELEASE_CREATE_ONLY", "").strip() == "1"


def _refuse_existing_gitcode_release(tag, release):
    assets = release.get("assets")
    listing = (sorted(str(entry.get("name")) for entry in assets if isinstance(entry, dict))
               if isinstance(assets, list) else "malformed")
    raise ReleaseError(
        "RAXBOX_RELEASE_CREATE_ONLY is active: GitCode already has a release for tag {} "
        "(draft={!r}, prerelease={!r}, assets={}); refusing to reuse or overwrite — resolve the "
        "existing release manually before mirroring".format(
            tag, release.get("draft"), release.get("prerelease"), listing))


def gitcode_mirror(asset, manifest_path, manifest, notes, tag, gitcode_repo, out_dir, userscripts=()):
    # Mirrors an already-verified GitHub release to GitCode and derives the GitCode
    # channel catalog from the observed asset URLs. Runs only after --publish won.
    token = (os.environ.get("GITCODE_TOKEN") or "").strip()
    require(token, "GITCODE_TOKEN is required for --gitcode-repo")
    create_only = release_create_only()
    version = manifest["version"]
    uploads = (asset, manifest_path, *userscripts)

    def asset_bytes(path):
        # 清单按 JSON 上限读，ZIP 与两份油猴脚本按资产上限读
        return read_file(path, MAX_MANIFEST if path.suffix == ".json" else MAX_ASSET)

    # Lookups carry the token too: anonymous calls draw on a shared robot-account pool
    # (HTTP 429 "Limited account:p_repoRobot" once it is exhausted), and this step runs
    # only after the GitHub release is already public (gitcode-mirror-auth.md（git 历史）).
    status, payload = gitcode_api(f"/repos/{gitcode_repo}/releases/tags/{tag}", token=token)
    if status == 200:
        release = json.loads(payload)
        require(isinstance(release, dict) and release.get("tag_name") == tag,
                "existing GitCode release identity disagrees; refusing to reuse")
        if create_only:
            _refuse_existing_gitcode_release(tag, release)
    else:
        require(status == 404, f"gitcode release lookup -> HTTP {status}")
        body = json.dumps({"tag_name": tag, "name": tag, "body": notes}).encode("utf-8")
        status, payload = gitcode_api(f"/repos/{gitcode_repo}/releases", token=token, method="POST",
                                      body=body, headers={"Content-Type": "application/json"})
        require(status in (200, 201), f"gitcode release create -> HTTP {status}")
        release = json.loads(payload)
        require(isinstance(release, dict) and release.get("tag_name") == tag,
                "gitcode release tag disagrees after create")
        if create_only:
            # 两次查询之间同名 Release 出现（404→POST 返回的是既有发布）时无法判定归属：
            # 新建响应带任何「上传的附件」即视为既有发布——宁可拒绝，也绝不对未知目标 PUT。
            # GitCode 新建即生成平台自动源码归档（assets 条目 type=source：vX.Y.Z.zip／.tar.gz／
            # .tar.bz2／.tar），那不是任何人上传的附件、不算；但只有 name 与正文都仍是本次写入的值，
            # 才把「只剩平台归档」认作刚新建的发布（v1.5.45 首发 2027-01-03 实测：新建响应带 4 个
            # source 归档，旧判据因此误拒上传）。
            def normalize(text):
                return str(text or "").replace("\r\n", "\n").strip()

            created_assets = release.get("assets")
            uploaded = [entry for entry in created_assets
                        if not (isinstance(entry, dict) and entry.get("type") == "source")] \
                if isinstance(created_assets, list) else None
            require(uploaded is not None,
                    "gitcode release create returned a malformed asset list; ownership cannot be "
                    "established under RAXBOX_RELEASE_CREATE_ONLY — refusing to upload")
            require(not uploaded,
                    "gitcode release create returned a release that already carries uploaded assets ({}); "
                    "ownership cannot be established under RAXBOX_RELEASE_CREATE_ONLY — refusing to upload"
                    .format(sorted(str(entry.get("name")) for entry in uploaded)))
            ours = release.get("name") == tag and normalize(release.get("body")) == normalize(notes)
            require(ours,
                    "gitcode release create returned a release whose name/body are not ours; ownership "
                    "cannot be established under RAXBOX_RELEASE_CREATE_ONLY — refusing to upload")

    for path in uploads:
        status, payload = gitcode_api(f"/repos/{gitcode_repo}/releases/{tag}/upload_url", token=token,
                                      query={"file_name": path.name})
        require(status == 200, f"gitcode upload_url for {path.name} -> HTTP {status}")
        ticket = json.loads(payload)
        url, headers = ticket.get("url"), ticket.get("headers") or {}
        require(isinstance(url, str) and url.startswith("https://") and isinstance(headers, dict),
                "gitcode upload ticket disagrees")
        request = urllib.request.Request(url, data=asset_bytes(path), method="PUT",
                                         headers={str(key): str(value) for key, value in headers.items()})
        try:
            with urllib.request.urlopen(request, timeout=300) as response:
                require(200 <= response.status < 300, f"gitcode asset upload -> HTTP {response.status}")
        except urllib.error.HTTPError as error:
            error.close()
            raise ReleaseError(f"gitcode asset upload for {path.name} -> HTTP {error.code}") from None
        except (urllib.error.URLError, OSError, TimeoutError) as error:
            detail = error.reason if isinstance(error, urllib.error.URLError) else error
            raise ReleaseError(f"gitcode asset upload for {path.name} failed: {detail}") from None

    status, payload = gitcode_api(f"/repos/{gitcode_repo}/releases/tags/{tag}", token=token)
    require(status == 200, f"gitcode release reread -> HTTP {status}")
    release = json.loads(payload)
    assets = release.get("assets") or []
    require(isinstance(assets, list), "gitcode release assets disagree")
    urls = {}
    for path in uploads:
        entry = next((a for a in assets if isinstance(a, dict) and a.get("name") == path.name), None)
        require(isinstance(entry, dict) and isinstance(entry.get("browser_download_url"), str),
                f"gitcode asset {path.name} missing after upload")
        urls[path.name] = entry["browser_download_url"]

    hops = []
    for path in uploads:
        url = urls[path.name]
        require(urllib.parse.urlsplit(url).hostname in GITCODE_ASSET_HOSTS,
                f"unexpected GitCode asset host for {path.name}; extend GITCODE_ASSET_HOSTS and "
                "plugin-release.cjs fetchBytes together after verifying the real URL")
        content, final = download_traced(url, hops)
        require(content == asset_bytes(path), f"gitcode asset {path.name} bytes disagree after upload")
        if path.suffix == ".zip":
            require(hashlib.sha256(content).hexdigest() == manifest["asset"]["sha256"],
                    "gitcode zip sha256 disagrees")
            zip_url = url

    with zipfile.ZipFile(asset) as archive:
        catalog = json.loads(archive.read("marketplace.json"))
    require(isinstance(catalog, dict) and isinstance(catalog.get("plugins"), list)
            and len(catalog["plugins"]) == 1, "marketplace catalog shape disagrees")
    catalog["plugins"][0]["source"] = {
        "source": "url", "type": "zip", "url": zip_url,
        "sha256": manifest["asset"]["sha256"], "path": "plugins/" + PLUGIN, "stripRoot": False}
    catalog_path = out_dir / "marketplace-release-gitcode.json"
    write_lf(catalog_path, json.dumps(catalog, indent=2, sort_keys=True) + "\n")
    return {"zipUrl": zip_url, "manifestUrl": urls[manifest_path.name],
            "catalog": str(catalog_path.resolve()), "redirectHops": hops}


def channel_lag(root, repo, version):
    # 渠道清单推送（阶段 E）是独立授权步骤，发布刚完成时清单停在旧版本是流程内常态；
    # 但 v1.5.17 因此滞留十余小时、市场渠道注册用户收不到更新（issue #308）。发布验收
    # 通过后只读回读 plugin-releases 清单版本，滞后时在计划与 stderr 双路亮警告；核对
    # 失败降级为 unknown。发布已公开，这条建议性核对绝不反过来让 publish 报错，也不
    # 由 publish 代推渠道（E 仍须单独授权）。
    info = {"branch": "plugin-releases", "releaseVersion": version,
            "manifestVersion": None, "lagging": None, "error": None}
    try:
        payload = gh_json(root, f"repos/{repo}/contents/marketplace.json",
                          "-f", "ref=plugin-releases")
        require(isinstance(payload, dict) and payload.get("encoding") == "base64" and
                isinstance(payload.get("content"), str), "channel manifest payload disagrees")
        entry = json.loads(base64.b64decode(payload["content"]).decode("utf-8"))["plugins"][0]
        require(isinstance(entry, dict) and isinstance(entry.get("version"), str),
                "channel manifest entry disagrees")
        info["manifestVersion"] = entry["version"]
        info["lagging"] = entry["version"] != version
    except (ReleaseError, OSError, ValueError, KeyError, IndexError, TypeError) as error:
        info["error"] = str(error)
        print("release_tool: channel lag check failed; channel state unknown: " + str(error),
              file=sys.stderr)
        return info
    if info["lagging"]:
        print("release_tool: WARNING channel manifest lags the release: plugin-releases serves "
              "{} but this release is {}; registered users get no update until stage E pushes "
              "the channel manifest "
              "(.zcode/skills/zcode-github-release/references/post-release.md)"
              .format(info["manifestVersion"], version), file=sys.stderr)
    return info


def publish(root, repo, asset, manifest_path, approved=False, confirm=None, notes_file=None,
            gitcode_repo=None):
    repo = repository(repo)
    if gitcode_repo is not None:
        gitcode_repo = gitcode_repository(gitcode_repo)
        if approved:
            require((os.environ.get("GITCODE_TOKEN") or "").strip(),
                    "GITCODE_TOKEN is required for --gitcode-repo")
    require(asset.name != manifest_path.name and manifest_path.name == "release-manifest.json",
            "expected separate release-manifest.json")
    asset_input, manifest_input = str(asset.resolve()), str(manifest_path.resolve())
    # Verify, upload and compare only owned snapshots, never mutable input assets.
    with tempfile.TemporaryDirectory(prefix="zusage-release-snapshot-") as temporary:
        directory = Path(temporary)
        asset_snapshot, manifest_snapshot = directory / asset.name, directory / manifest_path.name
        asset_snapshot.write_bytes(read_file(asset, MAX_ASSET))
        manifest_snapshot.write_bytes(read_file(manifest_path, MAX_MANIFEST))
        asset, manifest_path = asset_snapshot, manifest_snapshot
        # F02（红队二轮 P2；2.3-A10② 收编进 verify() 本体）：release_unpack 的身份核对在
        # verify() 内部、任何 exec 之前执行，publish 与独立 verify 子命令共用同一道门。
        head = run(root, "git", "rev-parse", "--verify", "HEAD^{commit}").decode().strip()
        manifest = verify(asset, manifest_path, repo, root=root)
        tag = manifest["tag"]
        require(not approved or confirm == f"{repo}/{tag}", "--publish requires --confirm owner/repo/vVERSION")
        require(notes_file is not None, "publish requires --notes-file")
        notes_file = Path(notes_file).absolute()
        notes = read_file(notes_file, MAX_MANIFEST).decode("utf-8")
        label = notes.strip().strip("#*_`").strip()
        if len(label.splitlines()) == 1:
            # Only unwrap inline link destinations for the placeholder check, not the notes.
            parts, start = [], 0
            for match in re.finditer(r"\[([^\[\]\r\n]+)\]\(", label):
                if match.start() < start:
                    continue
                end, depth, delimiter = match.end(), 1, None
                while end < len(label) and depth:
                    char = label[end]
                    if char == "\\":
                        end += 2
                        continue
                    if delimiter:
                        if char == delimiter:
                            delimiter = None
                    elif char == "<":
                        delimiter = ">"
                    elif char in "\"'" and label[end - 1].isspace():
                        delimiter = char
                    elif char == "(":
                        depth += 1
                    elif char == ")":
                        depth -= 1
                    end += 1
                if depth:
                    break  # Preserve the unclosed suffix; never rescan it for nested links.
                parts.extend((label[start:match.start()], match.group(1)))
                start = end
            label = ("".join(parts) + label[start:]).strip().strip("#*_`").strip()
        require(label and label.lower() not in (PLUGIN, "zusage-marketplace") and not re.fullmatch(
            rf"(?:(?:{re.escape(PLUGIN)}|zusage-marketplace|release)\s*[-:–—]?\s*)?v?"
            + re.escape(manifest["version"]), label, re.I), "release notes are empty or placeholder-only")
        # R04：发布级固定提交已在 verify 之前解析（F02），preflight 的完整性核对、快照物化、
        # 六产物转换证明与油猴单构建全部钉在它上（HEAD 并发移动、校验后工作树变化都不再
        # 影响本链；构建失败在 preflight 内、任何 gh 调用之前暴露）。
        head, rebuilt = preflight(root, repo, manifest, asset, head)
        # 油猴脚本产物不入库：完整性检查与全部验证通过后才落盘——发布目录一份（预演计划
        # 指向它），自有快照目录一份（只上传、回读和比对自有快照，不碰可变的输入文件）。
        # F04（红队二轮）：先写暂存名再原子换装；失败时新建的删除、本有的还原本地字节，
        # 绝不把发布目录里用户已有的油猴脚本删掉。
        uploads = [asset, manifest_path]
        userscripts = []
        prior = []
        staged = []
        try:
            for name, data in rebuilt:
                target = Path(manifest_input).parent / name
                staging = target.with_name(f".{name}.staging-{os.getpid()}")
                staging.write_bytes(data)
                staged.append(staging)
                saved = None
                if target.exists():
                    saved = directory / f"prior-{name}"
                    saved.write_bytes(read_file(target, MAX_ASSET))
                prior.append((target, saved))
                os.replace(staging, target)
                staged.remove(staging)
                userscripts.append(target)
                snapshot = directory / name
                snapshot.write_bytes(data)
                uploads.append(snapshot)
        except BaseException:   # 落盘失败：本轮新建的删掉，覆盖过的还原本有字节，暂存名清干净
            for path in staged:
                try:
                    path.unlink()
                except OSError:
                    pass
            for target, saved in prior:
                try:
                    if saved is None:
                        target.unlink()
                    else:
                        target.write_bytes(read_file(saved, MAX_ASSET))
                except OSError:
                    pass
            raise
        commands = [
            ["gh", "release", "create", tag, "--repo", "github.com/" + repo, "--draft", "--verify-tag",
             "--target", head, "--title", tag, "--notes-file", str(notes_file)],
            upload_command(tag, (asset_input, manifest_input, *userscripts), repo),
            ["gh", "release", "edit", tag, "--repo", "github.com/" + repo, "--draft=false", "--verify-tag"],
        ]
        plan = {"dryRun": not approved, "repository": repo, "tag": tag, "commit": head,
                "zip": asset_input, "manifest": manifest_input,
                "userscripts": [str(path) for path in userscripts], "commands": commands,
                "notesFile": str(notes_file), "notes": notes,
                "betweenUploadAndPublish": "verify draft identity, body and downloaded asset bytes"}
        if gitcode_repo is not None:
            plan["gitcode"] = {
                "repository": gitcode_repo, "tag": tag, "approved": approved,
                "steps": ["create or reuse release with the same tag and notes",
                          "upload the zip, release-manifest.json and both userscript attachments",
                          "reread and byte-compare all four assets",
                          f"write marketplace-release-gitcode.json next to {manifest_input}"]}
            if release_create_only():
                # 仅严格模式记录：默认预演输出与 BASE 逐字节一致（A_RELEASE 的「启用并记录」
                # 以该字段为凭据）。
                plan["gitcode"]["createOnly"] = True
        if not approved:
            return plan
        # gh reads the owned notes snapshot, never the input file again after review.
        snapshot = directory / "release-notes.md"
        snapshot.write_bytes(notes.encode("utf-8"))
        run(root, *commands[0][:-1], str(snapshot))
        run(root, *upload_command(tag, uploads, repo))
        pages = gh_json(root, f"repos/{repo}/releases?per_page=100", "--paginate", "--slurp")
        drafts = [r for page in pages for r in page if r.get("tag_name") == tag]
        require(len(drafts) == 1, "remote draft missing/ambiguous; left unpublished")
        draft = drafts[0]
        require(draft.get("draft") is True and draft.get("prerelease") is False and
                draft.get("tag_name") == tag, "remote draft identity disagrees; left unpublished")
        require(isinstance(draft.get("body"), str) and
                draft["body"].replace("\r\n", "\n").rstrip() == notes.replace("\r\n", "\n").rstrip(),
                "remote draft body disagrees; draft left unpublished")
        assets = draft.get("assets", [])
        # 资产集合恰为上传的那四个名字：缺任何一份或多出一份都不转正。
        require(len(assets) == len(uploads) and {a.get("name") for a in assets} == {path.name for path in uploads},
                "remote assets disagree; draft left unpublished")
        for path in uploads:
            entry = next(a for a in assets if a.get("name") == path.name)
            require(type(entry.get("id")) is int and entry.get("state") == "uploaded" and
                    entry.get("size") == path.stat().st_size, "remote asset metadata disagrees")
            content = run(root, "gh", "api", f"repos/{repo}/releases/assets/{entry['id']}", "--hostname",
                          "github.com", "--method", "GET", "--header", "Accept: application/octet-stream")
            require(content == read_file(path, MAX_TOTAL), "remote asset hash disagrees; draft left unpublished")
        # Fail closed if the remote tag changed while the draft was uploaded.
        remote = gh_json(root, f"repos/{repo}/commits/{tag}")
        require(remote.get("sha") == head, "remote tag changed; draft left unpublished")
        run(root, *commands[2])
        published = gh_json(root, f"repos/{repo}/releases/tags/{tag}")
        require(published.get("draft") is False and published.get("prerelease") is False and
                published.get("tag_name") == tag and sorted(
                    (a.get("id"), a.get("name"), a.get("size"), a.get("state"))
                    for a in published.get("assets", [])) == sorted(
                    (a.get("id"), a.get("name"), a.get("size"), a.get("state")) for a in assets),
                "published release state/assets disagree; inspect release manually")
        require(isinstance(published.get("body"), str) and
                published["body"].replace("\r\n", "\n").rstrip() == notes.replace("\r\n", "\n").rstrip(),
                "published release body disagrees; inspect release manually")
        if gitcode_repo is not None:
            plan["gitcode"].update(gitcode_mirror(
                asset, manifest_path, manifest, notes, tag, gitcode_repo,
                Path(manifest_input).parent, uploads[2:]))
        plan["channelLag"] = channel_lag(root, repo, manifest["version"])
        return plan


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    for command in ("build", "verify", "publish"):
        p = sub.add_parser(command)
        p.add_argument("--root", type=Path, default=Path.cwd())
        p.add_argument("--repo", required=True)
        if command == "build":
            p.add_argument("--out", type=Path, required=True, help="new output directory (must not exist)")
            p.add_argument("--version")
        else:
            p.add_argument("--zip", dest="asset", type=Path, required=True)
            p.add_argument("--manifest", type=Path, required=True)
        if command == "publish":
            p.add_argument("--notes-file", type=Path, required=True, help="UTF-8 release notes (not a placeholder)")
            p.add_argument("--gitcode-repo", help="optional gitcode owner/repo; mirror the release "
                                                  "and emit marketplace-release-gitcode.json (needs GITCODE_TOKEN)")
            group = p.add_mutually_exclusive_group()
            group.add_argument("--publish", action="store_true")
            group.add_argument("--dry-run", action="store_true")
            p.add_argument("--confirm", help="exact owner/repo/vVERSION; required with --publish")
    p = sub.add_parser("reconcile", help="compare a rebuilt package with the published release and "
                                         "emit the channel catalog bound to the published asset")
    p.add_argument("--repo", required=True)
    for name in ("zip", "manifest", "published-zip", "published-manifest", "catalog-out"):
        p.add_argument("--" + name, dest=name.replace("-", "_"), type=Path, required=True)
    p = sub.add_parser("channel-commit", help="create a commit holding only marketplace.json and LICENSE "
                                               "(never pushes, never touches the worktree)")
    p.add_argument("--root", type=Path, default=Path.cwd())
    p.add_argument("--catalog", type=Path, required=True)
    p.add_argument("--version", required=True)
    p.add_argument("--parent", help="commit to build on (required unless --orphan); use the branch's remote tip")
    p.add_argument("--orphan", action="store_true",
                   help="create a parentless commit; only for creating a brand-new channel branch")
    p.add_argument("--expect-sha256", help="expected release ZIP sha256 from the verified "
                                           "release-manifest.json; refuses the catalog when they differ")
    args = parser.parse_args(argv)
    try:
        if args.command == "build":
            result = build(args.root.resolve(), args.repo, args.out, args.version)
        elif args.command == "verify":
            result = {"zip": str(args.asset.resolve()), "manifest": str(args.manifest.resolve()),
                      **verify(args.asset, args.manifest, args.repo)}
        elif args.command == "reconcile":
            result = reconcile(args.repo, args.zip, args.manifest, args.published_zip,
                               args.published_manifest, args.catalog_out)
        elif args.command == "channel-commit":
            result = channel_commit(args.root, args.catalog, args.version, args.parent, args.orphan,
                                    args.expect_sha256)
        else:
            result = publish(args.root.resolve(), args.repo, args.asset, args.manifest, args.publish, args.confirm,
                             notes_file=args.notes_file, gitcode_repo=args.gitcode_repo)
        print(json.dumps(result, indent=2, sort_keys=True))
        return 0
    except (ReleaseError, OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as error:
        print(f"release_tool: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
