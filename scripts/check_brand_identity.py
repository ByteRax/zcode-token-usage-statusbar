#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""包内品牌与仓库身份一致性检查（R2 改名工程 A01，PREPARE 第 16 项）。

只读、零依赖、纯标准库；不执行树内任何代码（常量一律正则提取），不联网、不写文件。
参数化目标身份后，按「用途白名单」校验源码树与候选发布物：

  python3 -B scripts/check_brand_identity.py --repo ByteRax/zcode-token-usage-statusbar
  python3 -B scripts/check_brand_identity.py --repo ByteRax/RaxBox \
      --zip dist/x.zip --manifest dist/release-manifest.json \
      --catalog dist/marketplace-release.json \
      --catalog dist/marketplace-release-gitcode.json \
      --userscript dist/zusage-mobile.user.js --userscript dist/zusage-mobile.debug.user.js

退出码：0=一致；1=存在不一致（逐条列出，即改名日 B 步的残留清单）；2=用法/环境错误。

设计要点（对齐 docs/brand-rename-runbook.md §2 五分类与 prepare/SURFACES.md）：
- 严格身份面（枚举文件）：其仓库全名必须逐字等于 --repo，出现另一名字即红。
- 残留扫描（全树）：大小写不敏感地找旧/新全名、转义（%2F）、拆分拼接与显示品牌
  （ZCodeBox/RaxBox）的每一处出现；等于目标身份的通过，其余必须命中一条按用途
  标注的白名单规则（路径正则＋可选行正则），否则红。白名单按条目给用途，每条都带
  用途标签；带行正则的条目只放行点名的那类行。无行正则的整文件／整目录放行仅限
  ALLOWLIST 里明示的历史记录、规格快照与夹具条目（evidence/、specs/、
  docs/performance/、tests/fixtures/ 等）——这些目录里改名后新增的残留不会被点名，
  改名日收口对账（runbook §4 F⑦）须人工过目；--json 时输出各规则的命中计数供审计。
- 技术身份（插件名/市场名/资产名/UA/哨兵/env 族）是冻结不变量，本检查器同时
  钉住其中可静态断言的子集（PLUGIN_ID、GitCode 镜像名、油猴资产名）防漂移。
"""

import argparse
import json
import re
import subprocess
import sys
import zipfile
from pathlib import Path

PLUGIN = "zcode-token-usage-statusbar"
MARKET = "zusage-marketplace"
PLUGIN_ID = PLUGIN + "@" + MARKET
OLD_REPO = "ByteRax/" + PLUGIN
NEW_REPO = "ByteRax/RaxBox"
GITCODE_REPO = "tanranran/" + PLUGIN
OLD_BRAND = "ZCodeBox"
NEW_BRAND = "RaxBox"

REPO_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9][A-Za-z0-9._-]*\Z")

EXPECTED = ()  # 由 build_expectations() 填充


class Finding:
    def __init__(self, where, kind, detail):
        self.where, self.kind, self.detail = where, kind, detail

    def __str__(self):
        return f"[{self.kind}] {self.where}: {self.detail}"


def build_expectations(repo):
    """返回目标身份下的全部期望值。"""
    owner = repo.split("/")[0]
    return {
        "repo": repo,
        "owner": owner,
        "github_url": "https://github.com/" + repo,
        "releases_base": "https://github.com/" + repo + "/releases/latest/download/",
        "icon": "https://cdn.jsdelivr.net/gh/" + repo + "@main/docs/promo/icon.webp",
        "plugin_id": PLUGIN_ID,
        "brand": NEW_BRAND if repo == NEW_REPO else OLD_BRAND,
        "other_brand": OLD_BRAND if repo == NEW_REPO else NEW_BRAND,
    }


# ---------------------------------------------------------------- 工具函数

def read_text(path):
    try:
        return path.read_bytes().decode("utf-8", errors="replace")
    except OSError:
        return None


def tracked_files(root):
    out = subprocess.run(["git", "-C", str(root), "ls-files", "-z"],
                         capture_output=True, check=True)
    return sorted(n for n in out.stdout.decode("utf-8", "replace").split("\0") if n)


def is_binary(data):
    return b"\0" in data[:8192]


def count_pattern(text, pattern):
    return len(pattern.findall(text))


# ---------------------------------------------------------------- 白名单
# 每条: (路径正则, 用途标签, 行正则或 None)。命中「非目标身份」的行必须落进某条规则。
# 不允许出现只按目录放行、无用途标注的条目（prepare/SURFACES.md 第 4 条）。

ALLOWLIST = (
    (r"\Ascripts/check_brand_identity\.py\Z", "②检查器自身（同时携带新旧两名字面量做判定）", None),
    (r"\Ascripts/repo_identity\.py\Z", "②单点常量模块（文档字符串记载改名前后两名作交接记录）",
     re.compile(r"改名|翻转|RaxBox|zcode-token-usage-statusbar")),
    (r"\Axhwxt", "①原作者上游署名（另一 owner 的第三类身份，永不混改）", None),
    (r"\A", "①原作者上游署名（正文提及）", re.compile(r"xhwxt|xhwx\b")),
    (r"\Aevidence/", "③历史事件记录（事件文档与证据，不改写历史）", None),
    (r"\Aspecs/", "③历史规格（设计期契约快照）", None),
    (r"\Adocs/brand-rename-runbook\.md\Z", "③改名计划书自身（同时描述新旧两名）", None),
    (r"\Adocs/issue-903-audit\.md\Z", "③事件审计记录", None),
    (r"\Adocs/performance/", "③性能事件记录", None),
    (r"\Atests/fixtures/", "⑤远端数据夹具（supporters 等模拟数据，刻意旧名）", None),
    (r"\Atests/test_runtime_sync_guard\.py\Z", "⑤模拟用户已注册源的动态配置夹具", None),
    (r"\Atests/test_host_registry\.py\Z", "②品牌大小写变体负例夹具",
     re.compile(r'"ZCodebox"')),
    (r"\Atests/plugin-release\.test\.cjs\Z", "②改名夹具（OLD_REPO/NEW_REPO 刻意保留旧名与占位名）", None),
    (r"\Atests/plugin-release-updater\.test\.cjs\Z", "②改名夹具（REPOSITORY/RENAMED 刻意保留旧名）", None),
    (r"\Atests/community-", "②社区反泄漏 needle/断言清单（字面量即被检对象）",
     re.compile(r"(?:banned|needle)\s+(?:of|=)|\"process\.env\", \"ByteRax\"|!line\.includes")),
    (r"\Asrc/market/core/00-const\.cjs\Z", "①冻结 UA（RaxBox-Market/4.0 预埋，永不改）",
     re.compile(r"RaxBox-Market")),
    (r"\Atests/market-v4-providers\.test\.cjs\Z", "①冻结 UA 的正向断言",
     re.compile(r"RaxBox-Market")),
    (r"\Atools/.*\.mjs\Z", "①冒烟脚本默认沿用冻结 UA", re.compile(r"RaxBox-Market")),
    (r"\A(?:plugins/zcode-token-usage-statusbar/)?market-engine\.cjs\Z",
     "①冻结 UA（RaxBox-Market/4.0 预埋，生成副本同源）", re.compile(r"RaxBox-Market")),
    (r"\A(?:src/overlay/06-instance-dom-and-styles\.js|(?:plugins/zcode-token-usage-statusbar/)?overlay\.js)\Z",
     "①VERSION 台账历史行（只追加不改写，行内谱系名随台账保留）",
     re.compile(r"VERSION = |（v\d+ old → v\d+ new）|上一版")),
    (r"\A(?:plugins/zcode-token-usage-statusbar/)?domain-supporters\.cjs\Z",
     "②支持者快照与头像前缀双名读侧（A 双读设计：旧前缀与新前缀并存，写侧仍出旧名）",
     re.compile(r"(?i)supporters|avatar|RaxBox")),
    (r"\Ascripts/manage_supporters\.py\Z",
     "②支持者快照与旧头像前缀（A 双读设计）", re.compile(r"(?i)supporters|avatar")),
    (r"\Atests/test_supporters_data\.py\Z", "②旧头像前缀兼容断言（A 双读）",
     re.compile(r"(?i)supporters|avatar")),
    (r"\A(?:plugins/zcode-token-usage-statusbar/)?overlay\.js\Z",
     "②生成物内旧头像前缀兼容（随分片再生）", re.compile(r"supporters-data")),
    (r"\Asrc/overlay/09-instance-settings-and-notes\.js\Z",
     "②分片内旧头像前缀兼容", re.compile(r"supporters-data")),
    (r"\Atests/overlay-supporters\.test\.cjs\Z", "②旧头像前缀兼容断言（旧缓存头像必须继续渲染）",
     re.compile(r"avatar")),
    (r"\ATHIRD_PARTY_NOTICES\.md\Z", "①上游署名与许可归属", None),
    (r"\A\.zcode/skills/zcode-issue-pr-resolver/scripts/test_triage\.py\Z",
     "②triage 测试夹具（API 响应形状夹具按旧名构造）", re.compile(r"owner|login|repository")),
    # ---- RaxBox 改名 R2 · A 阶段双名设计引入（运行链读侧新旧名并存；测试夹具模拟改名）----
    # 行正则一律限定到新名词元 RaxBox：只有提到新名的行才放行，其它形态的非目标命中照红。
    (r"\A(?:plugins/zcode-token-usage-statusbar/)?community-github\.cjs\Z",
     "②社区读链双名（历史链接只读解析同时认官方旧名与新名，写端点不在此）", re.compile(r"(?i)RaxBox")),
    (r"\A(?:plugins/zcode-token-usage-statusbar/)?community-write\.cjs\Z",
     "②社区写端点回执读回双名（写端点固定为当前名，回执 html_url 仓库段可为旧名或新名）",
     re.compile(r"(?i)RaxBox")),
    (r"\Atests/helpers/rename-history-driver\.cjs\Z",
     "②历史客户端改名夹具（NEW_REPO=官方新名，驱动各 tag 真实模块模拟改名）", re.compile(r"(?i)RaxBox")),
    (r"\Atests/plugin-release-history-rename\.test\.cjs\Z",
     "②历史客户端改名事实锁（旧版在改名场景下的真实行为）", re.compile(r"(?i)RaxBox")),
    (r"\Atests/plugin-release-rename-a04\.test\.cjs\Z",
     "②更新器改名迁移夹具（官方新旧名组合、ID 锚、镜像门；含「前缀混淆」负例 needle）",
     re.compile(r"(?i)RaxBox|前缀混淆")),
    (r"\Atests/helpers/rename_data_fixture\.py\Z",
     "②数据差分夹具（预置 repoMigration from 旧名 to 新名）", re.compile(r"(?i)RaxBox")),
    (r"\Atests/test_data_identity_paths\.(?:py|test\.cjs)\Z",
     "②路径身份事实锁（注入新旧名变量证明路径不随品牌变化）", re.compile(r"(?i)RaxBox")),
    (r"\Atests/community-rename-dual\.test\.cjs\Z",
     "②社区双名解析矩阵（正例新旧名、反例相似 owner／编码分隔符／凭据 URL）", re.compile(r"(?i)RaxBox")),
    (r"\Atests/community-(?:view-composer|write-comment|write)\.test\.cjs\Z",
     "②社区回执读回用例（服务器已创建但回执 html_url 带新名 → 读回核对不重发）",
     re.compile(r"(?i)RaxBox")),
    (r"\Atests/domain-supporters\.test\.cjs\Z",
     "②头像前缀双名正例与相似 owner 反例", re.compile(r"(?i)RaxBox")),
    (r"\Atests/test_check_brand_identity\.py\Z",
     "②检查器自测（大小写变体等负例 needle）", re.compile(r"(?i)RaxBox")),
)

# 非「显示品牌文案」的技术谱系行：RaxBox 同时是仓内工程谱系名（Foundation/Performance
# 波次注释、specs 引用、raxbox-theme userData、内部 DOM 属性 data-raxbox-*、
# /usr/lib/raxbox systemd 安装路径、RaxBox-Market UA）。这些是冻结技术身份或历史谱系
# 引用，不是显示品牌，扫描时排除；真正待翻转的显示文案不含这些标记。
LINEAGE_LINE = re.compile(
    r"(?i)data-raxbox-[a-z-]+|raxbox (?:foundation|performance|theme engine|全面热更新)"
    r"|specs/raxbox|raxbox-[a-z0-9.-]*\.md|raxbox-theme|RAXBOX_[A-Z_]+"
    r"|render-perf checkup|[/\\][\w./-]*raxbox\b")
BRAND_TOKEN = {"ZCodeBox": re.compile(r"(?i)\bzcodebox\b"), "RaxBox": re.compile(r"(?i)\braxbox\b")}
# 显示品牌只活在品牌文案面（枚举文件/目录前缀）；「RaxBox」同时是仓内工程谱系名
# （specs/raxbox-foundation.md、W4 波次注释、RAXBOX_* env、raxbox-theme userData 等
# 非显示面技术谱系），不逐文件枚举就会把工程谱系误当显示品牌。逐条枚举=按用途白名单。
BRAND_SURFACE_PREFIXES = (
    "README.md", "README.en.md", "README.zh-CN.md",
    "plugins/" + PLUGIN + "/README.md", "plugins/" + PLUGIN + "/README_CN.md",
    "plugins/workbuddy-token-usage/README.md",
    "docs/promo/", "docs/ui/", "docs/user-guide.md", "docs/maintaining.md",
    "src/overlay/06-instance-dom-and-styles.js", "src/overlay/09-instance-settings-and-notes.js",
    "overlay.js", "plugins/" + PLUGIN + "/overlay.js",
    ".zcode/skills/zcode-issue-pr-resolver/SKILL.md",
    "tests/overlay-notes.test.cjs", "tests/release-notes.test.cjs",
    "tests/plugin-updater-notes.test.cjs", "tests/overlay-settings.test.cjs",
    "tests/install-prompt-smoke.py",
)


def on_brand_surface(path_rel):
    return any(path_rel == p or path_rel.startswith(p) for p in BRAND_SURFACE_PREFIXES)


def name_hits(line, name):
    """返回该行上「另一身份」的出现形态集合：full/escaped/split（大小写不敏感）。"""
    owner, name_part = name.split("/")
    low = line.lower()
    hits = set()
    if name.lower() in low:
        hits.add("full")
    elif owner.lower() in low and name_part.lower() in low:
        # 同行同时出现 owner 与仓名但不是连续全名：拆分/needle 形态
        hits.add("split")
    if owner.lower() in low and name_part.lower() in low and "%2f" in low:
        hits.add("escaped")
    return hits


def scan_line(path, line, exp):
    """单行扫描：返回 [(form_or_brand, allow_rule_or_None)] 的非目标命中。"""
    stale = []
    other_repo = OLD_REPO if exp["repo"] == NEW_REPO else NEW_REPO
    for form in name_hits(line, other_repo):
        stale.append(("repo:" + form, None))
    if on_brand_surface(path) and not LINEAGE_LINE.search(line) \
            and BRAND_TOKEN[exp["other_brand"]].search(line):
        stale.append(("brand:" + exp["other_brand"], None))
    return stale


def allow(path_rel, line):
    for pattern, purpose, line_re in ALLOWLIST:
        if not re.match(pattern, path_rel):
            continue
        if line_re is None or line_re.search(line):
            return purpose
    return None


# ---------------------------------------------------------------- 严格身份面

def need(finds, cond, where, kind, detail):
    if not cond:
        finds.append(Finding(where, kind, detail))


def const_line(text, pattern):
    m = re.search(pattern, text, re.M)
    return m.group(1) if m else None


def check_tree(root, exp, finds, stats):
    def rf(rel):
        return read_text(root / rel)

    # 1. 单点常量模块
    rel = "scripts/repo_identity.py"
    text = rf(rel)
    if text is None:
        finds.append(Finding(rel, "身份面缺失", "常量模块不存在"))
    else:
        got = const_line(text, r'^GITHUB_REPOSITORY\s*=\s*"([^"]+)"')
        need(finds, got == exp["repo"], rel + ":GITHUB_REPOSITORY", "身份面不符",
             f"期望 {exp['repo']}，实际 {got}")
        base_shape = re.search(
            r'^RELEASES_LATEST_BASE\s*=\s*"https://github\.com/"\s*\+\s*GITHUB_REPOSITORY'
            r'\s*\+\s*"/releases/latest/download/"\s*$', text, re.M)
        need(finds, got is not None and base_shape is not None, rel + ":RELEASES_LATEST_BASE",
             "身份面不符", "基址必须按「https://github.com/ + GITHUB_REPOSITORY + 后缀」拼接")

    # 2. 构建器必须从单点常量取仓名，且文件内不得再有硬编码全名
    for rel, shape in (("scripts/build_mobile_userscript.py",
                        r"ASSET_BASE\s*=\s*_repo_identity\.RELEASES_LATEST_BASE"),
                       ("scripts/build_skill_asset.py",
                        r"REPOSITORY\s*=\s*_repo_identity\.GITHUB_REPOSITORY")):
        text = rf(rel)
        if text is None:
            finds.append(Finding(rel, "身份面缺失", "构建器不存在"))
            continue
        need(finds, re.search(shape, text) is not None, rel, "身份面不符",
             "仓名必须取自 repo_identity 单点常量（" + shape + "）")
        stray = [ln for ln in text.splitlines()
                 if re.search(r"(?i)github\.com/", ln) and PLUGIN.lower() in ln.lower()]
        need(finds, not stray, rel, "常量绕用", f"构建器内出现硬编码仓名行: {stray[:1]}")
    text = rf("scripts/build_mobile_userscript.py")
    if text is not None:
        need(finds, const_line(text, r'^RELEASE_NAME\s*=\s*"([^"]+)"') == "zusage-mobile.user.js",
             "scripts/build_mobile_userscript.py:RELEASE_NAME", "技术身份漂移",
             "油猴资产名冻结为 zusage-mobile.user.js")

    # 3. standalone 引导器与 skill 数据文件（同提交手工同步的两处）
    rel = "skill/bootstrap/skill-bootstrap.py"
    text = rf(rel)
    got = const_line(text, r"(?:^|;)\s*REPO\s*=\s*'([^']+)'") if text else None
    need(finds, got == exp["repo"], rel + ":REPO", "身份面不符",
         f"期望 {exp['repo']}，实际 {got}（与 repo_identity 同提交同步翻转）")
    rel = "skill/zcode-statusbar-install/references/release.json"
    text = rf(rel)
    if text is None:
        finds.append(Finding(rel, "身份面缺失", "release.json 不存在"))
    else:
        try:
            meta = json.loads(text)
        except ValueError:
            meta = None
        need(finds, isinstance(meta, dict) and meta.get("repository") == exp["repo"],
             rel, "身份面不符", f"repository 期望 {exp['repo']}")
        need(finds, isinstance(meta, dict) and meta.get("name") == "zcode-statusbar-install",
             rel, "技术身份漂移", "skill 名冻结为 zcode-statusbar-install")

    # 4. 两份 plugin.json
    docs = []
    for rel in ("plugins/" + PLUGIN + "/.zcode-plugin/plugin.json",
                "plugins/" + PLUGIN + "/.claude-plugin/plugin.json"):
        text = rf(rel)
        if text is None:
            finds.append(Finding(rel, "身份面缺失", "plugin.json 不存在"))
            continue
        try:
            docs.append((rel, json.loads(text)))
        except ValueError:
            finds.append(Finding(rel, "身份面不符", "JSON 解析失败"))
    if len(docs) == 2:
        need(finds, docs[0][1] == docs[1][1], docs[1][0], "身份面不符", "两份 plugin.json 不一致")
        pm = docs[0][1]
        need(finds, pm.get("name") == PLUGIN, docs[0][0], "技术身份漂移", f"name 冻结为 {PLUGIN}")
        for key in ("homepage", "repository"):
            need(finds, pm.get(key) == exp["github_url"], docs[0][0] + ":" + key,
                 "身份面不符", f"期望 {exp['github_url']}，实际 {pm.get(key)}")

    # 5. 根 marketplace.json
    text = rf("marketplace.json")
    if text is None:
        finds.append(Finding("marketplace.json", "身份面缺失", "文件不存在"))
    else:
        try:
            market = json.loads(text)
        except ValueError:
            market = None
        need(finds, isinstance(market, dict) and market.get("name") == MARKET,
             "marketplace.json", "技术身份漂移", f"市场名冻结为 {MARKET}")
        entries = market.get("plugins") if isinstance(market, dict) else None
        need(finds, isinstance(entries, list) and len(entries) == 1,
             "marketplace.json", "身份面不符", "plugins 应恰一项")
        if isinstance(entries, list) and entries and isinstance(entries[0], dict):
            entry = entries[0]
            need(finds, entry.get("name") == PLUGIN, "marketplace.json", "技术身份漂移",
                 f"插件名冻结为 {PLUGIN}")
            need(finds, entry.get("source") == "./plugins/" + PLUGIN,
                 "marketplace.json", "身份面不符", "source 路径冻结")
            need(finds, entry.get("icon") == exp["icon"], "marketplace.json:icon",
                 "身份面不符", f"期望 {exp['icon']}，实际 {entry.get('icon')}")
        if exp["owner"] == "ByteRax" and isinstance(market, dict):
            owner = market.get("owner")
            need(finds, isinstance(owner, dict) and
                 owner.get("url") == "https://github.com/ByteRax",
                 "marketplace.json:owner", "owner 级身份漂移",
                 "owner 不随仓名改名，owner.url 应保持 https://github.com/ByteRax")

    # 6. 油猴 meta 分片头
    rel = "src/mobile/00-meta.js"
    text = rf(rel)
    if text is None:
        finds.append(Finding(rel, "身份面缺失", "分片不存在"))
    else:
        for prefix in ("// @downloadURL", "// @updateURL"):
            m = re.search(re.escape(prefix) + r"[ \t]+(\S+)", text)
            need(finds, m is not None and m.group(1) == exp["releases_base"] + "zusage-mobile.user.js",
                 rel + ":" + prefix, "身份面不符",
                 f"期望 {exp['releases_base']}zusage-mobile.user.js，实际 {m.group(1) if m else None}")

    # 7. 主进程常量层
    rel = "plugin-release.cjs"
    text = rf(rel)
    got = const_line(text, r'^const GITHUB_UPSTREAM_REPOSITORY\s*=\s*"([^"]+)"') if text else None
    need(finds, got == exp["repo"], rel + ":GITHUB_UPSTREAM_REPOSITORY", "身份面不符",
         f"期望 {exp['repo']}，实际 {got}")
    rel = "plugin-updater.cjs"
    text = rf(rel)
    if text is None:
        finds.append(Finding(rel, "身份面缺失", "文件不存在"))
    else:
        need(finds, const_line(text, r'^const PLUGIN_ID\s*=\s*"([^"]+)"') == PLUGIN_ID,
             rel + ":PLUGIN_ID", "技术身份漂移", f"PLUGIN_ID 冻结为 {PLUGIN_ID}")
        need(finds, GITCODE_REPO in text, rel + ":GITCODE_MIRROR_HINT", "镜像身份漂移",
             f"GitCode 镜像名冻结为 {GITCODE_REPO}")

    # 8. 社区拆分常量（拆分形态的单点）
    rel = "plugins/" + PLUGIN + "/community-github.cjs"
    text = rf(rel)
    if text is None:
        finds.append(Finding(rel, "身份面缺失", "文件不存在"))
    else:
        need(finds, const_line(text, r'^const REPO_OWNER\s*=\s*"([^"]+)"') == exp["owner"],
             rel + ":REPO_OWNER", "身份面不符", f"期望 {exp['owner']}")
        need(finds, const_line(text, r'^const REPO_NAME\s*=\s*"([^"]+)"') == exp["repo"].split("/")[1],
             rel + ":REPO_NAME", "身份面不符", f"期望 {exp['repo'].split('/')[1]}")
    rel = "plugins/" + PLUGIN + "/community-write.cjs"
    text = rf(rel)
    if text is None:
        finds.append(Finding(rel, "身份面缺失", "文件不存在"))
    else:
        need(finds, const_line(text, r'^const REPO_ISSUES_ARG\s*=\s*"([^"]+)"')
             == f"repos/{exp['repo']}/issues", rel + ":REPO_ISSUES_ARG", "身份面不符",
             f"期望 repos/{exp['repo']}/issues")
        need(finds, const_line(text, r'^const ISSUE_URL_PREFIX\s*=\s*"([^"]+)"')
             == exp["github_url"] + "/issues/", rel + ":ISSUE_URL_PREFIX", "身份面不符",
             f"期望 {exp['github_url']}/issues/")

    # 9. 双接受面（主题目录 URL：旧名或新名其一，不得两者皆非）
    text = rf("theme-trust.cjs")
    if text is not None:
        for m in re.finditer(r"https://github\.com/([\w.-]+/[\w.-]+)/releases/download/", text):
            got = m.group(1)
            need(finds, got in (OLD_REPO, NEW_REPO), "theme-trust.cjs", "身份面不符",
                 f"主题目录源仓库须为 {OLD_REPO} 或 {NEW_REPO}，实际 {got}")

    # 10. 残留扫描（全树、大小写不敏感；非目标命中必须落白名单用途）
    for rel in tracked_files(root):
        data = (root / rel).read_bytes()
        if is_binary(data):
            continue
        for no, line in enumerate(data.decode("utf-8", errors="replace").splitlines(), 1):
            for kind, _ in scan_line(rel, line, exp):
                purpose = allow(rel, line)
                if purpose is None:
                    finds.append(Finding(f"{rel}:{no}", "残留未归类",
                                         f"{kind}: {line.strip()[:120]}"))
                    stats["residue-findings"] = stats.get("residue-findings", 0) + 1
                else:
                    stats["allow:" + purpose] = stats.get("allow:" + purpose, 0) + 1

    # 11. overlay 两份副本互相一致（存在时）
    a, b = root / "overlay.js", root / "plugins" / PLUGIN / "overlay.js"
    if a.is_file() and b.is_file():
        need(finds, a.read_bytes() == b.read_bytes(), "overlay.js", "副本漂移",
             "根 overlay.js 与插件副本不一致（运行 sync_plugin.py）")


# ---------------------------------------------------------------- 发布物核对

def check_zip(path, exp, finds):
    try:
        with zipfile.ZipFile(path) as z:
            names = set(z.namelist())
            for member in ("marketplace.json",
                           "plugins/" + PLUGIN + "/.zcode-plugin/plugin.json",
                           "plugins/" + PLUGIN + "/.claude-plugin/plugin.json"):
                if member not in names:
                    finds.append(Finding(f"{path}:{member}", "包内身份缺失", "ZIP 缺条目"))
                    continue
                doc = json.loads(z.read(member).decode("utf-8"))
                if member == "marketplace.json":
                    entry = (doc.get("plugins") or [{}])[0]
                    need(finds, entry.get("icon") == exp["icon"], f"{path}:marketplace.json:icon",
                         "包内身份不符", f"期望 {exp['icon']}，实际 {entry.get('icon')}")
                    need(finds, entry.get("name") == PLUGIN, f"{path}:marketplace.json",
                         "包内技术身份漂移", f"插件名冻结 {PLUGIN}")
                else:
                    need(finds, doc.get("homepage") == exp["github_url"] and
                         doc.get("repository") == exp["github_url"],
                         f"{path}:{member}", "包内身份不符",
                         f"homepage/repository 期望 {exp['github_url']}")
                    need(finds, doc.get("name") == PLUGIN, f"{path}:{member}",
                         "包内技术身份漂移", f"name 冻结 {PLUGIN}")
    except (zipfile.BadZipFile, ValueError, OSError) as exc:
        finds.append(Finding(str(path), "包不可读", str(exc)))


def check_manifest(path, exp, finds, zip_path=None):
    try:
        m = json.loads(Path(path).read_bytes().decode("utf-8"))
    except (OSError, ValueError) as exc:
        finds.append(Finding(str(path), "清单不可读", str(exc)))
        return
    need(finds, m.get("repository") == exp["repo"], f"{path}:repository", "清单身份不符",
         f"期望 {exp['repo']}，实际 {m.get('repository')}")
    need(finds, m.get("pluginId") == PLUGIN_ID, f"{path}:pluginId", "清单技术身份漂移",
         f"冻结 {PLUGIN_ID}，实际 {m.get('pluginId')}")
    version = m.get("version")
    need(finds, isinstance(version, str) and re.fullmatch(r"\d+\.\d+\.\d+", version),
         f"{path}:version", "清单版本不符", f"非稳定 SEMVER: {version}")
    asset = m.get("asset") or {}
    need(finds, asset.get("name") == f"{PLUGIN}-v{version}.zip", f"{path}:asset.name",
         "资产命名漂移", f"资产名冻结为 {PLUGIN}-v<ver>.zip，实际 {asset.get('name')}")
    if zip_path is not None and asset.get("sha256"):
        import hashlib
        digest = hashlib.sha256(Path(zip_path).read_bytes()).hexdigest()
        need(finds, digest == asset["sha256"], f"{path}:asset.sha256", "清单摘要不符",
             "与 --zip 实际字节不一致")


def check_catalog(path, exp, finds, zip_path=None):
    try:
        cat = json.loads(Path(path).read_bytes().decode("utf-8"))
    except (OSError, ValueError) as exc:
        finds.append(Finding(str(path), "渠道清单不可读", str(exc)))
        return
    need(finds, cat.get("name") == MARKET, f"{path}:name", "渠道技术身份漂移",
         f"市场名冻结 {MARKET}，实际 {cat.get('name')}")
    entries = cat.get("plugins") or []
    if len(entries) != 1:
        finds.append(Finding(f"{path}", "渠道身份不符", "plugins 应恰一项"))
        return
    e = entries[0]
    need(finds, e.get("name") == PLUGIN, f"{path}", "渠道技术身份漂移", f"插件名冻结 {PLUGIN}")
    src = e.get("source") or {}
    url = src.get("url", "")
    if url.startswith("https://github.com/"):
        want = (f"https://github.com/{exp['repo']}/releases/download/")
        need(finds, url.startswith(want), f"{path}:source.url", "渠道身份不符",
             f"期望前缀 {want}，实际 {url}")
    elif url.startswith("https://gitcode.com/"):
        want = f"https://gitcode.com/{GITCODE_REPO}/releases/download/"
        need(finds, url.startswith(want), f"{path}:source.url", "渠道身份不符",
             f"GitCode 镜像固定 {GITCODE_REPO}，实际 {url}")
    else:
        finds.append(Finding(f"{path}:source.url", "渠道身份不符", f"未知下载源 {url}"))
    need(finds, e.get("icon") == exp["icon"], f"{path}:icon", "渠道身份不符",
         f"两渠道 icon 均为 jsDelivr 的目标仓名路径，期望 {exp['icon']}，实际 {e.get('icon')}")
    if zip_path is not None and src.get("sha256"):
        import hashlib
        digest = hashlib.sha256(Path(zip_path).read_bytes()).hexdigest()
        need(finds, digest == src["sha256"], f"{path}:source.sha256", "渠道摘要不符",
             "与 --zip 实际字节不一致")


def check_userscript(path, exp, finds):
    try:
        head = Path(path).read_bytes()[:4096].split(b"// ==/UserScript==")[0].decode("utf-8")
    except (OSError, IndexError, UnicodeDecodeError) as exc:
        finds.append(Finding(str(path), "油猴头部不可读", str(exc)))
        return
    def field(key):
        rows = re.findall(r"(?m)^//\s*@" + key + r"[ \t]+([^\r\n]+)", head)
        return rows[0].strip() if len(rows) == 1 else None
    name = Path(path).name
    want_url = exp["releases_base"] + name
    for key in ("downloadURL", "updateURL"):
        got = field(key)
        need(finds, got == want_url, f"{path}:@${key}", "油猴更新地址不符",
             f"期望 {want_url}，实际 {got}")
    need(finds, field("namespace") == "zusage-mobile", f"{path}:@namespace",
         "油猴技术身份漂移", "namespace 冻结 zusage-mobile")
    version = field("version")
    need(finds, isinstance(version, str) and re.fullmatch(r"\d+\.\d+\.\d+", version),
         f"{path}:@version", "油猴版本不符", f"非 SEMVER: {version}")
    got_name = field("name") or ""
    need(finds, "ZCode 用量状态条" in got_name, f"{path}:@name", "油猴技术身份漂移",
         "@name 显示名应保留中文技术描述（ZCode 用量状态条…），实际 " + got_name[:40])


# ---------------------------------------------------------------- 主流程

def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--repo", required=True, help="目标仓库全名 owner/name")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--zip", type=Path, help="候选发布 ZIP")
    parser.add_argument("--manifest", type=Path, help="候选 release-manifest.json")
    parser.add_argument("--catalog", action="append", default=[], type=Path,
                        help="渠道清单（可重复：github 与 gitcode 两份）")
    parser.add_argument("--userscript", action="append", default=[], type=Path,
                        help="油猴脚本（可重复）")
    parser.add_argument("--gitcode-repo", default=GITCODE_REPO)
    parser.add_argument("--json", action="store_true", help="机器可读输出")
    args = parser.parse_args(argv)

    if not REPO_RE.fullmatch(args.repo):
        print("check_brand_identity: --repo 必须是显式 owner/name", file=sys.stderr)
        return 2
    root = args.root.resolve()
    if not (root / ".git").exists():
        print("check_brand_identity: --root 不是 git 仓库根", file=sys.stderr)
        return 2
    exp = build_expectations(args.repo)
    finds = []
    stats = {}
    try:
        check_tree(root, exp, finds, stats)
    except subprocess.CalledProcessError as exc:
        print("check_brand_identity: git 失败: " + exc.stderr.decode("utf-8", "replace"),
              file=sys.stderr)
        return 2
    if args.zip is not None:
        check_zip(args.zip, exp, finds)
    if args.manifest is not None:
        check_manifest(args.manifest, exp, finds, args.zip)
    for catalog in args.catalog:
        check_catalog(catalog, exp, finds, args.zip)
    for script in args.userscript:
        check_userscript(script, exp, finds)

    if args.json:
        print(json.dumps({"repo": args.repo, "ok": not finds,
                          "findings": [str(f) for f in finds], "allowHits": stats},
                         ensure_ascii=False, indent=1))
    else:
        for f in finds:
            print(f)
        total = sum(v for k, v in stats.items() if k.startswith("allow:"))
        print(f"check_brand_identity: repo={args.repo} "
              f"{'PASS' if not finds else 'FAIL'} "
              f"findings={len(finds)} 白名单豁免行={total}")
    return 0 if not finds else 1


if __name__ == "__main__":
    sys.exit(main())
