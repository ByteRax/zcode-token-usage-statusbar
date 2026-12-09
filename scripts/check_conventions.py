#!/usr/bin/env python3
"""源码约定静态检查（check_all 预检的一步）：把规则文件里「不得……／一律经……」这类能机械判定的约定落成数据表。

usage: check_conventions.py [--root DIR] [--only ID[,ID…]] [--list] [--report PATH]

每条规则四个要素：查哪些文件（glob）、查什么（正则或 AST）、来源（审计台账里的声明编号）、命中算什么
（forbid＝任何命中即违规；max_total＝总数超过上限即违规，上限只许下调）。JS 先剥掉注释再匹配：规则禁止的是
代码行为，不是在注释里提到这个名字。规则表只增不删（删规则＝放宽约定，须走评审并写明依据）。

正则管不了的用 ast：全部 .py 过 3.8 语法级解析、分发文件只依赖标准库与本地模块、测试文件不互导、
运行链不裸用 tempfile、探测系统路径必须兜 OSError／PermissionError。
每条规则由 tests/test_check_conventions.py 各放一个违规样本与一个合规样本自证；仓库自身必须 0 违规，不设豁免清单。
新增约定的顺序：先写违规样本与规则（测试红）→ 改掉仓库里的存量 → 测试绿 → 再删指令文档里的那句话。

退出码：0 无违规；1 有违规；2 用法或环境错误。stdout 末尾一行汇总，机器协议不夹别的文本。
"""
import argparse
import ast
import codecs
import functools
import io
import json
import os
import re
import subprocess
import sys
import sysconfig
import tokenize
from pathlib import Path
from urllib.parse import unquote

IGNORE_DIRS = {".git", ".worktrees", "node_modules", "dist", "__pycache__", ".venv", "venv", ".pytest_cache", "build"}
SHARDS = "src/overlay/*.js"
ROTATOR = ["src/overlay/04-status-rotator-*.js", "src/overlay/05-status-rotator-*.js"]
QUOTA = ["src/quota/*.cjs"]
USER_DOCS = ["README*.md", "docs/**/*.md", "plugins/**/README*.md", "plugins/**/commands/*.md", "skill/**/*.md"]
PROMO_DOCS = ["README*.md", "docs/features.md", "docs/promo/**"]
TOOL_CONFIGS = ["package.json", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", ".eslintrc*", "eslint.config.*",
                ".prettierrc*", "biome.json", "tsconfig.json", "pyproject.toml", "setup.cfg", ".flake8", "tox.ini"]
COLD_FILES = ["inject-main.cjs", "main-supervisor.cjs", "domain-git.cjs", "domain-turn-text.cjs", "domain-release-notes.cjs", "domain-usage-detail.cjs", "domain-project-icons.cjs", "domain-market-settings.cjs", "domain-resmon.cjs", "domain-enhance.cjs", "domain-quota-detail.cjs", "domain-settings.cjs", "domain-sysmon.cjs", "domain-supporters.cjs", "domain-stats-pump.cjs", "domain-performance.cjs", "account-core.cjs", "account-quota.cjs", "account-remote.cjs"]

# 正则规则。pattern 命中即违规；strip_comments 先剥 JS 注释；except 是豁免文件的 glob；limit 只配合 max_total。
RULES = [
    # ---- 桌面浮层分片
    {"id": "CV-01", "kind": "forbid", "globs": [SHARDS], "strip_comments": True, "pattern": r"\bwindow\.confirm\s*\(",
     "title": "浮层里的确认框一律走 zuConfirm，不得用原生 window.confirm", "origin": "rule-overlay-ui-06-164"},
    {"id": "CV-02", "kind": "forbid", "globs": ["src/overlay/07-*.js"], "strip_comments": True, "pattern": r"ResizeObserver",
     "title": "统计 tooltip 所在分片不得新增 ResizeObserver", "origin": "rule-overlay-ui-08-60"},
    {"id": "CV-03", "kind": "max_total", "globs": [SHARDS], "strip_comments": True, "limit": 9,   # 9：PC4 宠物中心 passive 滚动监听（#728）入基数
     "pattern": r"addEventListener\(\s*['\"]scroll['\"]", "title": "浮层 scroll 监听不得新增（只许减少）", "origin": "rule-overlay-ui-06-146"},
    {"id": "CV-04", "kind": "max_total", "globs": [SHARDS], "strip_comments": True, "limit": 6,
     "pattern": r"addEventListener\(\s*['\"]resize['\"]", "title": "浮层 resize 监听不得新增（只许减少）", "origin": "rule-overlay-ui-06-146"},
    {"id": "CV-05", "kind": "forbid", "globs": ROTATOR, "strip_comments": True, "pattern": r"requestAnimationFrame",
     "title": "轮播动画由定时器驱动，被遮挡窗口里 rAF 会冻结，分片不得使用", "origin": "rule-overlay-ui-08-76"},
    {"id": "CV-06", "kind": "forbid", "globs": ["src/overlay/04-speed-v3-heat.js"], "strip_comments": True,
     "pattern": r"max-width:\s*[\d.]+-0\.(?:1|0001)px", "title": "边界写法用范围查询，不用 N-0.1px 这类留缝写法", "origin": "rule-overlay-ui-10-35"},
    {"id": "CV-07", "kind": "forbid", "globs": [SHARDS], "strip_comments": True, "pattern": r"\.handle\.store\b",
     "title": "读桥状态一律走 handleSnapshot，不直读 bridge.handle.store", "origin": "rule-overlay-ui-05-68；rule-tests-13-95"},
    {"id": "CV-08", "kind": "forbid", "globs": [SHARDS], "except": ["src/overlay/11-instance-toolbar-chips.js"], "strip_comments": True,
     "pattern": r"zuSpeedFaceHtml\([^()\n]*,\s*true\b", "title": "zuSpeedFaceHtml 的自动宽度档位只给精简 chip 用，状态条两处不传", "origin": "rule-overlay-ui-07-78"},
    {"id": "CV-09", "kind": "forbid", "globs": [SHARDS], "strip_comments": True, "pattern": r"material-icons",
     "title": "不引用宿主 material-icons 资产（注入环境无该目录会裂图）", "origin": "rule-overlay-ui-09-36"},
    {"id": "CV-10", "kind": "forbid", "globs": ["src/overlay/05-status-rotator-runtime.js"], "strip_comments": True, "pattern": r"offsetParent",
     "title": "预览卡可见性判据不用 offsetParent（fixed 面板的后代恒为 null）", "origin": "rule-overlay-ui-08-80"},
    {"id": "CV-11", "kind": "forbid", "globs": [SHARDS], "strip_comments": True,
     "pattern": r"\bbuildSubPanel\b|\btoggleSubPanel\b|zu-stat-tip--sub|查看子代理明细",
     "title": "旧子代理面板与「查看子代理明细」入口已移除，不得恢复", "origin": "rule-overlay-ui-08-16"},
    {"id": "CV-12", "kind": "forbid", "globs": [SHARDS], "strip_comments": True,
     "pattern": r"\.children\.(?:map|filter|forEach|slice|indexOf|find|some|every|reduce|concat|join)\(",
     "title": "HTMLCollection 不是数组：对 .children 先 slice.call 或下标遍历，不直接用数组方法", "origin": "rule-tests-12-94"},
    # ---- 套餐额度 / 模型拉取
    {"id": "CV-20", "kind": "forbid", "globs": QUOTA, "strip_comments": True, "pattern": r"(?<![\w.$])(?:eval|Function)\s*\(\s*['\"`]",
     "title": "额度链不做用户自定义解析模板或 JS 解析器", "origin": "root-03-63"},
    {"id": "CV-21", "kind": "forbid", "globs": QUOTA + ["quota-client.cjs"],
     "pattern": r"require\(\s*['\"][^'\"]*(?:sqlite|zusage|usage_stats|token_rate|token_pricing)",
     "title": "额度链与本地用量统计是两条链，额度分片不引用用量库一侧的模块", "origin": "root-03-59；root-01-16"},
    {"id": "CV-22", "kind": "forbid", "globs": QUOTA + ["src/puller/*.cjs"], "except": ["src/quota/00-constants-and-crypto.cjs"],
     "strip_comments": True, "pattern": r"raw\[\s*credKey\s*\]",
     "title": "读宿主业务 token 一律经 hostCredDecrypt，不裸读 raw[credKey]", "origin": "rule-quota-16-16"},
    {"id": "CV-23", "kind": "forbid", "globs": QUOTA, "strip_comments": True,
     "pattern": r"ADAPTER_BY_ID\.get\(\s*(?:[A-Za-z_$][\w$]*|String\([^()]*\))\s*\)",
     "title": "复合源的适配器查找一律经 adapterOf(id)，不裸查 ADAPTER_BY_ID.get(id)", "origin": "rule-quota-16-64"},
    {"id": "CV-24", "kind": "forbid", "globs": ["src/quota/03-*.cjs", "src/quota/04-*.cjs"], "strip_comments": True,
     "pattern": r"createDecipheriv|createCipheriv|safeStorage|keytar|keychain",
     "title": "适配器不自建解密上下文，信封一律由分发器解", "origin": "rule-quota-16-86"},
    {"id": "CV-25", "kind": "forbid", "globs": ["plugin-updater.cjs", "plugin-release.cjs"], "pattern": r"validateCatalog",
     "title": "安装前的市场清单校验门已按维护者决定移除，不得加回", "origin": "root-04-80；rule-install-release-15-6"},
    # ---- 测试与脚本
    {"id": "CV-26", "kind": "forbid", "globs": ["tests/**"], "except": ["tests/test_check_conventions.py"],
     "pattern": r"fetchBytes\([^;]{0,200}raw\.githubusercontent\.com",
     "title": "渠道链路的测试不经插件 fetchBytes 拉 raw.githubusercontent（白名单不含）", "origin": "rule-install-release-15-34；rule-tests-12-101"},
    {"id": "CV-27", "kind": "forbid", "globs": ["tests/inject-*.test.cjs"], "pattern": r"path\s*:\s*path\.posix",
     "title": "inject 夹具不把沙箱 path 换成 path.posix（Windows 盘符与反斜杠要原样归一）", "origin": "rule-tests-12-73"},
    {"id": "CV-28", "kind": "forbid", "globs": ["tests/*.test.cjs"],
     "pattern": r"skip\s*:\s*[^,\n]{0,80}\|\|\s*(['\"])\1",
     "title": "node:test 的 skip 条件不写 cond || 空串（空串时用例体照跑、失败却计跳过）", "origin": "rule-tests-12-75"},
    {"id": "CV-29", "kind": "forbid", "globs": ["scripts/**"], "pattern": r"(?<!mktemp -d )(?<!mktemp )/tmp/[\w.-]+/",
     "title": "仓库脚本不依赖 /tmp 下的临时工具目录（换机即挂）；mktemp 自建的目录除外", "origin": "rule-tests-13-46"},
    {"id": "CV-30", "kind": "forbid", "globs": ["zusage.py"], "pattern": r"ZCODE_USAGE_DB",
     "title": "ZCODE_USAGE_DB 只隔离插件逐问脚本，不是根 zusage.py 的数据库开关", "origin": "root-04-20"},
    {"id": "CV-31", "kind": "forbid", "globs": ["zusage.py", "token_rate.py"],
     "pattern": r"^\s*(?:def\s+row_gen_ms\b|(?:MIN_GEN_MS|MAX_GEN_MS)\s*=)",
     "title": "速率与生成窗口公式只在 usage_stats.py 定义，消费方 import，不复制（转发到共享实现的包装除外）", "origin": "rule-tests-13-86"},
    {"id": "CV-70", "kind": "max_total", "globs": ["tests/*.test.cjs", "tests/helpers/*.cjs"], "limit": 39,
     "pattern": r"assert\.(?:equal|strictEqual|deepEqual|deepStrictEqual|notEqual|notStrictEqual)\(\s*[\w$.\[\]\x22\x27]+\.(?:querySelector|getElementById)\(\s*(?:[^()]|\([^()]*\))*\)\s*,",
     "title": "断言的实际值不直接是 DOM 查询结果（失败时 Node 全深度 inspect 元素桩，见差分炸弹）；存量只许减少，改用 assert.ok(a === b) 或 length 比较", "origin": "rule-tests-12-67"},
    {"id": "CV-76", "kind": "forbid", "globs": ["tests/**/*.py"], "except": ["tests/helpers/py_test_support.py", "tests/test_check_conventions.py"],
     "pattern": r"struct\.unpack\(\s*['\"]<4I['\"]|\[\s*12\s*:\s*16\s*\]",
     "title": "测试里的 asar 资产提取走 patch_install.read_header/iter_files，不手写解包头（pickle 布局与数据基址各有陷阱）", "origin": "rule-tests-12-102"},
    {"id": "CV-77", "kind": "forbid", "globs": ["tests/**/*.cjs"], "except": ["tests/market-lifecycle.test.cjs", "tests/sysmon-electron.test.cjs"],
     "pattern": r"\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync)\(\s*['\"]python3(?:['\"]|\s)|process\.env\.[A-Za-z_][A-Za-z0-9_]*\s*\|\|\s*['\"]python3['\"]",
     "title": "测试拉起 Python 不写死 python3（直接传给 spawn，或当作环境变量覆盖项的兜底值）：用 ZUSAGE_TEST_PYTHON 或平台回退链（Windows 上没有 python3 别名）", "origin": "rule-tests-12-12"},
    {"id": "CV-78", "kind": "max_total", "globs": ["tests/**/*.cjs"], "strip_comments": True, "limit": 70,   # 70：#728/#729/#734 合入带来的净新增正条件等待（2 处已转带上限轮询）；只降不升从此起算
     "pattern": r"\bawait\s+sleep\(\s*\d+\s*\)\s*;?\s*\n\s*(?:await\s+)?(?:[\w$]+\.)?assert\b",
     "title": "等异步效果用带上限的轮询，不固定 sleep 后直接断言（CI 抢 CPU 时同轮到期的顺序会翻转）；存量只许减少", "origin": "rule-tests-12-85"},
    {"id": "CV-83", "kind": "forbid", "globs": ["mobile-relay.cjs"], "strip_comments": True,
     "pattern": r"require\(\s*['\"](?:node:)?(?:net|dgram|http|https|tls|ws)['\"]\)|new\s+(?:WebSocket|net\.Socket|net\.Server)\(|\bcreateServer\(|\bcreateConnection\(",
     "title": "移动中继只经宿主官方 acknowledged relay 推送、不自建 socket：mobile-relay.cjs 不引入 net/dgram/http(s)/tls/ws", "origin": "root-03-116"},
    {"id": "CV-84", "kind": "max_total", "globs": ["src/overlay/*.js"], "strip_comments": True, "limit": 1,
     "pattern": r"__zusageDiag(?:['\"]\s*\])?\s*=[^=]|delete\s+[^;\n]*__zusageDiag",
     "title": "诊断对象原地更新、不替换闭包共享引用：window.__zusageDiag 只在启动处赋值一次，多一处赋值或 delete 即红", "origin": "rule-overlay-ui-05-54"},
    # ---- 文档
    {"id": "CV-50", "kind": "json_fences", "globs": ["**/*.md"], "title": "文档里的 JSON 示例不得带注释", "origin": "root-04-69"},
    {"id": "CV-51", "kind": "forbid", "globs": USER_DOCS, "pattern": r"zcode-token-usage-statusbar:/",
     "title": "命令说明用裸命令名；带插件名前缀的是技能命名空间与 MCP 工具全名", "origin": "rule-docs-22-32"},
    {"id": "CV-52", "kind": "forbid", "globs": PROMO_DOCS, "pattern": r"实时(?!预览)|精准校准|彻底解决|绝不",
     "title": "宣传与功能文档不用「实时」与强断言词（统计数据是入库后计算或估算的）", "origin": "rule-docs-22-12"},
    # 只查宣传面：用户指南里「本地台词库完全离线」这类逐项边界说明是规则要求的写法，不在范围内
    {"id": "CV-53", "kind": "forbid", "globs": ["README*.md", "docs/promo/**"], "pattern": r"不联网|完全离线|零联网",
     "title": "宣传面不笼统宣称不联网，网络边界按链路分项写", "origin": "rule-docs-22-36"},
    {"id": "CV-54", "kind": "forbid", "globs": USER_DOCS, "pattern": r"\d+\s*个?(?:用例|条用例|项测试|个测试)",
     "title": "用户文档不写用例数、测试条数这类随版本漂移的数字", "origin": "rule-docs-22-6"},

]

# ast / 仓库事实类检查：id → 函数(ctx) -> [violation]
CUSTOM_IDS = ["CV-40", "CV-41", "CV-42", "CV-43", "CV-44", "CV-45", "CV-60", "CV-61", "CV-62", "CV-63", "CV-64",
                 "CV-65", "CV-66", "CV-67", "CV-68", "CV-69", "CV-71", "CV-72", "CV-73", "CV-74", "CV-75",
                 "CV-79", "CV-80", "CV-81", "CV-82", "CV-85"]
CUSTOM_TITLES = {
    "CV-40": "全部 Python 文件过 3.8 语法级解析（运行要求 Python 3.8+）",
    "CV-41": "分发清单内的 Python 文件只依赖标准库与本地模块（用户不必另装包）",
    "CV-42": "测试文件之间不写 from test_xxx import（单文件运行时 tests/ 不在导入路径上）",
    "CV-43": "运行链的临时文件与目录一律走 bounded_mkstemp／bounded_tempdir，不裸用 tempfile",
    "CV-44": "探测系统路径必须兜住 OSError／PermissionError（受限沙箱与 macOS TCC 下会直接抛错）",
    "CV-45": "测试侧读子进程输出一律显式 encoding（text=True 按本进程区域代码页解码）；存量只许减少",
    "CV-60": "仓库根与 scripts/ 没有第三方构建、lint 或格式化工具的配置文件",
    "CV-61": "CI 工作流只按日程与手动触发，不做 PR／push 门禁",
    "CV-62": ".gitignore 对 .zcode/ 是白名单制：每个技能与代理定义目录都必须有 ! 例外",
    "CV-63": "分发清单事实：market-engine.cjs 只在插件目录；冷文件不在主进程热换清单里",
    "CV-64": "两份 plugin.json 与 marketplace 条目的插件名、版本一致",
    "CV-65": "不在子目录新建 AGENTS.md：会话只加载从工作目录向上找到的第一个，子目录那份会遮蔽根文件",
    "CV-66": "构建产物不入库：油猴脚本与 dist/ 只随 Release 资产分发",
    "CV-67": "已退役的入口脚本不回补（改走现行入口）",
    "CV-68": "plugin-updater.cjs 的 RENAME_SUSPECT 每一支都是 plugin-release.cjs 里的报错原文（改名探测靠文案匹配）",
    "CV-69": "宠物依赖装配段的模型通道只取 modelPuller.chatModelCandidates，不用联网的 listEnhanceModels",
    "CV-71": "仓库内 <文件>.md#锚点 链接的锚点必须在目标文件的标题里存在（改标题前先查反向引用）",
    "CV-72": "额度与 SCNet 估算只进桌面快照链：快照专用取值函数只许 snapshot 一族调用，MCP／CLI 报表不带",
    "CV-73": "额度适配器 id 与 docs/quota-support-audit.md 的适配器表一致（新增适配器必须同步登记）",
    "CV-74": "不按套餐 version 写计费差异或特判：version 只透传给展示",
    "CV-75": "仓库内 Markdown 的相对链接，目标文件或目录必须存在（挪动文件后先查反向引用）",
    "CV-79": "设置页冒条排除标记必须是三层并集：同一语句里有 data-settings-content-frame 就得同时有 settings-page 与 data-settings-panel-frame",
    "CV-80": "pill 主题夹具对 USERPROFILE 的赋值必须带 win32 分支保护（Windows 上覆写它，Chrome 会拒绝远程调试，整文件假红）",
    "CV-81": "进程内跑 zusage.serve()／main([\"serve\"]) 的测试模块必须把 token_pricing.start_refresh 打成空操作（否则真请求 models.dev 并写 pricing-cache.json）",
    "CV-82": "读 overlay.js／inject-main.cjs 又手写 indexOf/slice 切片的测试文件数只许减少：新测试用 tests/helpers/overlay-extract.cjs",
    "CV-85": "分发清单根文件与 plugins/ 镜像字节一致：只动根文件不跑 sync_plugin 会把镜像漂移带进 main（#807 教训）",
}
# 函数规则替代了哪些指令文档条款（审计台账里的声明编号）；正则规则的同一信息在各自的 origin 字段里
CUSTOM_ORIGINS = {
    "CV-40": ["root-01-27"],
    "CV-41": ["root-01-22"],
    "CV-42": ["root-04-18"],
    "CV-43": ["rule-install-release-14-19", "rule-tests-13-90", "skill-prd-to-spec-27-107"],
    "CV-44": ["root-02-63", "rule-install-release-14-18"],
    "CV-45": ["rule-tests-12-19"],
    "CV-60": ["root-01-25", "root-04-4"],
    "CV-61": ["rule-repo-workflow-17-81", "skill-review-fix-merge-28-15"],
    "CV-62": [],
    "CV-63": ["root-01-49", "root-01-54", "root-01-73", "root-02-13", "root-02-20"],
    "CV-64": ["root-04-74"],
    "CV-65": ["root-01-9"],
    "CV-66": ["root-01-44", "root-01-51", "root-02-8", "root-04-6"],
    "CV-67": ["root-03-121"],
    "CV-68": ["rule-install-release-15-44"],
    "CV-69": ["rule-smart-pet-21-17"],
    "CV-71": ["rule-docs-22-8"],
    "CV-72": ["rule-quota-16-148"],
    "CV-73": ["rule-quota-16-39"],
    "CV-74": ["rule-quota-16-29"],
    "CV-75": ["root-04-54", "root-04-70"],
    "CV-79": ["rule-overlay-ui-06-124"],
    "CV-80": ["rule-tests-12-22"],
    "CV-81": ["rule-tests-12-41"],
    "CV-82": ["rule-tests-12-52"],
    "CV-85": ["rule-install-release-8-53"],
}
RENAME_SUSPECT_RE = re.compile(r"const RENAME_SUSPECT\s*=\s*/(.+?)/;")
PET_DEPS_START_RE = re.compile(r"deps:\s*\(\(\)\s*=>\s*\{")
MD_LINK_RE = re.compile(r"\]\(([^)\s]+)\)")
SNAPSHOT_ONLY_HELPERS = ("_scnet_estimate", "_provider_fallback")
ADAPTER_PUSH_RE = re.compile(r"ADAPTERS\.push\(\{")
ADAPTER_FAMILY_LOOP_RE = re.compile(r"for \(const (?:fam|teamFam) of \[([^\]]*)\]\)")
# version 出现在等值比较的任一侧，或作为 switch 的判别式
VERSION_CMP_RE = re.compile(r"\bversion\b\s*(?:===|!==|==|!=)\s*([\w$.\x22\x27!-]+)|(?:===|!==|==|!=)\s*[\w$.]*\bversion\b|\bswitch\s*\(\s*[\w$.]*\bversion\b\s*\)")
VERSION_CMP_OK = ("typeof", "null", "undefined")     # typeof 的字符串判断与存在性判断不算按版本分支
MD_FENCE_RE = re.compile(r"^\s*(```|~~~)")            # 围栏代码块：里面的链接写法是示例，不核对
MD_URL_RE = re.compile(r"^[a-z][a-z0-9+.-]*:", re.I)
RETIRED_FILES = ["mobile_relay_patch.py", "plugins/zcode-token-usage-statusbar/mobile_relay_patch.py"]
UNTRACKED_PATHSPECS = ["*.user.js", "dist"]
PLUGIN_PREFIX = "plugins/zcode-token-usage-statusbar/"
HAND_MAINTAINED_PREFIXES = tuple(PLUGIN_PREFIX + d for d in ("hooks/", "commands/", "skills/", ".zcode-plugin/", ".claude-plugin/"))
TEXT_ENCODING_BASELINE = 21
DISTRIBUTED_NAMES = ("FILES", "STANDALONE_RUNTIME_FILES", "PLUGIN_RUNTIME_FILES", "PLUGIN_ONLY_FILES", "COLD_FILES", "RELEASE_PLUGIN_FILES")


@functools.lru_cache(maxsize=None)
def _compile_glob(pattern):
    rx = "^"
    i = 0
    while i < len(pattern):
        ch = pattern[i]
        if pattern.startswith("**/", i):
            rx += "(?:[^/]+/)*"
            i += 3
        elif pattern.startswith("**", i):
            rx += ".*"
            i += 2
        elif ch == "*":
            rx += "[^/]*"
            i += 1
        else:
            rx += re.escape(ch)
            i += 1
    return re.compile(rx + "$")


@functools.lru_cache(maxsize=None)
def _compile_rule_rx(pattern):
    return re.compile(pattern, re.M)


def glob_match(rel, pattern):
    """路径 glob：* 不跨目录，** 跨目录。"""
    return _compile_glob(pattern).match(rel) is not None


def strip_js_comments(src):
    """块注释与行注释换成等长空白（保留换行，行号不漂移）。URL 里的 // 前面是冒号，不算注释。"""
    src = re.sub(r"/\*.*?\*/", lambda m: re.sub(r"[^\n]", " ", m.group(0)), src, flags=re.S)
    return re.sub(r"(?<![:\\])//[^\n]*", "", src)


class Ctx(object):
    def __init__(self, root):
        self.root = Path(root)
        self.files = []
        for dp, dns, fns in os.walk(str(self.root)):
            dns[:] = sorted(d for d in dns if d not in IGNORE_DIRS)
            for fn in sorted(fns):
                self.files.append(os.path.relpath(os.path.join(dp, fn), str(self.root)).replace(os.sep, "/"))
        self.files.sort()
        self._raw, self._stripped, self._matched, self._ast = {}, {}, {}, {}
        self.notes = []

    def read(self, rel):
        if rel not in self._raw:
            try:
                with open(str(self.root / rel), encoding="utf-8", errors="replace") as fh:
                    self._raw[rel] = fh.read()
            except OSError:
                self._raw[rel] = ""
        return self._raw[rel]

    def js(self, rel):
        if rel not in self._stripped:
            self._stripped[rel] = strip_js_comments(self.read(rel))
        return self._stripped[rel]

    def text(self, rel, stripped):
        return self.js(rel) if stripped else self.read(rel)

    def matching(self, globs):
        key = tuple(globs)
        if key not in self._matched:
            compiled = [_compile_glob(g) for g in key]
            self._matched[key] = tuple(rel for rel in self.files if any(rx.match(rel) for rx in compiled))
        return self._matched[key]

    def py_ast(self, rel):
        if rel not in self._ast:
            try:
                self._ast[rel] = ast.parse(self.read(rel))
            except SyntaxError:
                self._ast[rel] = None
        return self._ast[rel]


def line_of(text, pos):
    return text.count("\n", 0, pos) + 1


def violation(ctx, rule_id, rel, line, title, detail=""):
    return {"id": rule_id, "file": rel, "line": line, "title": title, "detail": detail}


def eval_regex_rule(rule, ctx):
    out, total = [], 0
    rx = _compile_rule_rx(rule["pattern"])
    exc = [_compile_glob(g) for g in rule.get("except", ())]
    for rel in ctx.matching(rule["globs"]):
        if exc and any(e.match(rel) for e in exc):
            continue
        text = ctx.text(rel, rule.get("strip_comments", False))
        for m in rx.finditer(text):
            total += 1
            if rule["kind"] == "forbid":
                out.append(violation(ctx, rule["id"], rel, line_of(text, m.start()), rule["title"], m.group(0)[:80]))
    if rule["kind"] == "max_total" and total > rule["limit"]:
        out.append(violation(ctx, rule["id"], "-", 0, rule["title"], "共 %d 处，上限 %d" % (total, rule["limit"])))
    return out


def eval_json_fences(rule, ctx):
    out = []
    for rel in ctx.matching(rule["globs"]):
        text = ctx.read(rel)
        for m in re.finditer(r"(?<!`)```json[ \t]*\r?\n(.*?)```", text, re.S):
            start_line = line_of(text, m.start(1))
            for k, ln in enumerate(m.group(1).split("\n")):
                s = ln.strip()
                if s.startswith("//") or s.startswith("#") or re.search(r"(?<!:)//", ln):
                    out.append(violation(ctx, rule["id"], rel, start_line + k, rule["title"], s[:80]))
    return out


def iter_py(ctx, globs):
    for rel in ctx.matching(globs):
        tree = ctx.py_ast(rel)
        if tree is None:
            continue
        yield rel, ctx.read(rel), tree


def check_py38_syntax(ctx):
    out = []
    for rel in ctx.matching(["**/*.py"]):
        try:
            with open(str(ctx.root / rel), "rb") as fh:
                raw = fh.read()
            tree = ast.parse(raw, filename=rel, feature_version=(3, 8))
            if not raw.startswith(b"\xef\xbb\xbf"):
                if raw.isascii():
                    ctx._ast.setdefault(rel, tree)
                else:
                    try:
                        raw.decode("utf-8")
                        enc = codecs.lookup(tokenize.detect_encoding(io.BytesIO(raw).readline)[0]).name
                    except (UnicodeDecodeError, LookupError, SyntaxError):
                        enc = None
                    if enc == "utf-8":
                        ctx._ast.setdefault(rel, tree)
        except SyntaxError as exc:
            out.append(violation(ctx, "CV-40", rel, exc.lineno or 0, CUSTOM_TITLES["CV-40"], str(exc.msg)[:80]))
        except (OSError, ValueError):
            pass
    return out


def load_sync_plugin(ctx):
    """只执行 sync_plugin.py 的顶层常量与函数定义（它的 main 在 __name__ 守卫后面），结果缓存在 ctx 上。"""
    if not hasattr(ctx, "_sync_plugin"):
        path = ctx.root / "sync_plugin.py"
        ns = {"__name__": "_check_conventions_sync_plugin", "__file__": str(path)}
        sys.dont_write_bytecode = True
        try:
            exec(compile(path.read_bytes(), str(path), "exec"), ns)
        except (OSError, SyntaxError, NameError) as exc:
            ctx.notes.append("分发清单读不出来，CV-41/43/44/63 跳过（%s）" % exc.__class__.__name__)
            ns = {}
        finally:
            sys.dont_write_bytecode = False
        ctx._sync_plugin = ns
    return ctx._sync_plugin


def distributed_py(ctx):
    """分发清单里的 .py（相对插件目录或仓库根），缺的跳过并记一笔。"""
    mod = load_sync_plugin(ctx)
    if not mod:
        return []
    names = set()
    for attr in DISTRIBUTED_NAMES:
        for name in mod.get(attr, ()) or ():
            if isinstance(name, str) and name.endswith(".py"):
                names.add(name)
    out = []
    for name in sorted(names):
        for cand in (name, "plugins/zcode-token-usage-statusbar/" + name):
            if (ctx.root / cand).is_file():
                out.append(cand)
                break
        else:
            ctx.notes.append("分发清单里的 %s 在本检出不存在，跳过" % name)
    return out


def imported_top_levels(tree):
    mods = set()
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            mods.update(a.name.split(".")[0] for a in n.names)
        elif isinstance(n, ast.ImportFrom) and n.module and n.level == 0:
            mods.add(n.module.split(".")[0])
    return mods


def stdlib_names(use_dir=False):
    """标准库顶层模块名。3.10+ 直接取 sys.stdlib_module_names；更早的解释器按标准库目录枚举——只多不少，不会把标准库误报成第三方包。"""
    std = getattr(sys, "stdlib_module_names", None)
    if std is not None and not use_dir:
        return set(std)
    names = set(sys.builtin_module_names)
    try:
        for entry in os.listdir(sysconfig.get_paths()["stdlib"]):
            if entry not in ("site-packages", "__pycache__", "lib-dynload"):
                names.add(entry[:-3] if entry.endswith(".py") else entry)
    except (OSError, KeyError):
        pass
    return names


def check_stdlib_only(ctx):
    std = stdlib_names()
    local = {os.path.basename(rel)[:-3] for rel in ctx.files if rel.endswith(".py") and "/" not in rel}
    local |= {os.path.basename(rel)[:-3] for rel in ctx.files if rel.endswith(".py") and rel.startswith("plugins/")}
    out = []
    for rel in distributed_py(ctx):
        tree = ctx.py_ast(rel)
        if tree is None:
            continue
        ext = sorted(m for m in imported_top_levels(tree) if m not in std and m not in local)
        if ext:
            out.append(violation(ctx, "CV-41", rel, 0, CUSTOM_TITLES["CV-41"], "、".join(ext)))
    return out


def check_test_sibling_import(ctx):
    out = []
    for rel in ctx.matching(["tests/test_*.py"]):
        src = ctx.read(rel)
        if "test_" not in src or "import" not in src:
            continue
        tree = ctx.py_ast(rel)
        if tree is None:
            continue
        for n in ast.walk(tree):
            if isinstance(n, ast.ImportFrom) and n.module and re.match(r"test_\w+", n.module):
                out.append(violation(ctx, "CV-42", rel, n.lineno, CUSTOM_TITLES["CV-42"], "from %s import …" % n.module))
    return out


def check_no_bare_tempfile(ctx):
    rx = re.compile(r"tempfile\.(mkstemp|mkdtemp|TemporaryDirectory|NamedTemporaryFile)\(")
    out = []
    for rel in distributed_py(ctx):
        text = ctx.read(rel)
        for m in rx.finditer(text):
            out.append(violation(ctx, "CV-43", rel, line_of(text, m.start()), CUSTOM_TITLES["CV-43"], m.group(0)))
    return out


def _handles_os_error(node):
    for n in ast.walk(node):
        if isinstance(n, ast.Try):
            for h in n.handlers:
                types = h.type.elts if isinstance(h.type, ast.Tuple) else ([h.type] if h.type else [])
                for t in types:
                    if isinstance(t, ast.Name) and t.id in ("OSError", "PermissionError", "Exception"):
                        return True
    return False


def check_safe_system_probe(ctx):
    """函数体里出现系统路径字面量时，其中的 is_file／is_dir／exists／stat／resolve 调用必须包在兜 OSError 的 try 里，
    或者只经 _safe_is_file。"""
    probe = re.compile(r"\.(?:is_file|is_dir|exists|is_symlink|stat|resolve)\(\)")
    out = []
    for rel in distributed_py(ctx):
        src = ctx.read(rel)
        if "/Applications" not in src:
            continue
        tree = ctx.py_ast(rel)
        if tree is None:
            continue
        lines = src.split("\n")
        for fn in [n for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]:
            end_ln = getattr(fn, "end_lineno", None) or len(lines)
            if not any("/Applications" in ln for ln in lines[max(0, fn.lineno - 1):end_ln]):
                continue
            seg = ast.get_source_segment(src, fn) or ""
            if "/Applications" not in seg:
                continue
            guarded = set()
            for n in ast.walk(fn):
                if isinstance(n, ast.Try) and _handles_os_error(n):
                    guarded.update(id(x) for s in n.body for x in ast.walk(s))
            uses_safe = "_safe_is_file(" in seg and not fn.name.startswith("_safe_is_file")
            bare = [n for n in ast.walk(fn) if isinstance(n, ast.Call) and probe.search(ast.get_source_segment(src, n) or "")
                    and id(n) not in guarded]
            if bare and not uses_safe:
                out.append(violation(ctx, "CV-44", rel, fn.lineno, CUSTOM_TITLES["CV-44"], "%s()：%d 处未兜底" % (fn.name, len(bare))))
    return out


def check_subprocess_text_encoding(ctx):
    out = []
    for rel in ctx.matching(["tests/**/*.py"]):
        src = ctx.read(rel)
        if "text" not in src:
            continue
        tree = ctx.py_ast(rel)
        if tree is None:
            continue
        for n in ast.walk(tree):
            if not (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in ("run", "Popen", "check_output", "call", "check_call")):
                continue
            kws = {k.arg: k.value for k in n.keywords}
            if isinstance(kws.get("text"), ast.Constant) and kws["text"].value is True and "encoding" not in kws:
                out.append(violation(ctx, "CV-45", rel, n.lineno, CUSTOM_TITLES["CV-45"], "%s(text=True) 未带 encoding" % n.func.attr))
    if len(out) > TEXT_ENCODING_BASELINE:
        return out
    return []


def check_no_tool_config(ctx):
    return [violation(ctx, "CV-60", rel, 0, CUSTOM_TITLES["CV-60"], "") for rel in ctx.matching(TOOL_CONFIGS + ["scripts/" + t for t in TOOL_CONFIGS])]


def check_ci_triggers(ctx):
    rel = ".github/workflows/ci.yml"
    if rel not in ctx.files:
        return []
    lines = ctx.read(rel).split("\n")
    try:
        start = next(i for i, ln in enumerate(lines) if ln.rstrip() == "on:")
    except StopIteration:
        return [violation(ctx, "CV-61", rel, 0, CUSTOM_TITLES["CV-61"], "找不到 on: 段")]
    keys = []
    for ln in lines[start + 1:]:
        if ln.strip() and not ln.startswith(" "):
            break
        m = re.match(r"^  ([A-Za-z_]+):\s*$", ln)
        if m:
            keys.append(m.group(1))
    extra = sorted(set(keys) - {"schedule", "workflow_dispatch"})
    if extra or not keys:
        return [violation(ctx, "CV-61", rel, start + 1, CUSTOM_TITLES["CV-61"], "触发表＝%s" % (keys or ["?"]))]
    return []


def check_gitignore_whitelist(ctx):
    targets = [rel for rel in ctx.files if re.match(r"^\.zcode/(rules|skills|agents)/[^/]+", rel) and rel.endswith((".md", ".py", ".json", ".cjs", ".js"))]
    if not targets:
        return []
    try:
        p = subprocess.run(["git", "-C", str(ctx.root), "check-ignore", "--no-index", "--stdin"], input="\n".join(targets).encode("utf-8"),
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        ctx.notes.append("CV-62 跳过：git 不可用")
        return []
    if p.returncode not in (0, 1):
        ctx.notes.append("CV-62 跳过：git check-ignore 失败")
        return []
    if p.returncode == 0:
        ignored = [t for t in p.stdout.decode("utf-8", "replace").split("\n") if t.strip()]
        return [violation(ctx, "CV-62", t, 0, CUSTOM_TITLES["CV-62"], "被 .gitignore 忽略，进不了提交") for t in ignored]
    return []


def check_manifest_facts(ctx):
    out = []
    mod = load_sync_plugin(ctx)
    if not mod:
        return out
    sets = {attr: [n for n in (mod.get(attr, ()) or ()) if isinstance(n, str)] for attr in DISTRIBUTED_NAMES}
    every = sorted(set(n for names in sets.values() for n in names))
    plugin_only = {os.path.basename(n) for n in sets["PLUGIN_ONLY_FILES"]}
    files = {os.path.basename(n) for n in sets["FILES"]}
    title = CUSTOM_TITLES["CV-63"]
    if "market-engine.cjs" not in plugin_only:
        out.append(violation(ctx, "CV-63", "sync_plugin.py", 0, title, "market-engine.cjs 应登记在 PLUGIN_ONLY_FILES"))
    for attr in ("FILES", "STANDALONE_RUNTIME_FILES", "PLUGIN_RUNTIME_FILES", "COLD_FILES"):
        if any(os.path.basename(n) == "market-engine.cjs" for n in sets[attr]):
            out.append(violation(ctx, "CV-63", "sync_plugin.py", 0, title, "market-engine.cjs 不得进 %s" % attr))
    for name in every:      # 资源中心的验收与探针脚本不是分发文件，只有 /resource-monitor 背后的 resmon_tool.py 分发
        base = os.path.basename(name)
        if base.startswith("resmon_") and base != "resmon_tool.py":
            out.append(violation(ctx, "CV-63", "sync_plugin.py", 0, title, "%s 是 QA 脚本，不得进分发清单" % name))
    for name in sets["FILES"]:     # 插件的入口、hooks、命令、技能与 manifest 直接维护，不进同步清单
        if (PLUGIN_PREFIX + name).startswith(HAND_MAINTAINED_PREFIXES):
            out.append(violation(ctx, "CV-63", "sync_plugin.py", 0, title, "%s 是直接维护的插件文件，不得进 FILES" % name))
    inject = ctx.read("inject-main.cjs")
    m = re.search(r"HOT_MAIN_MODULES\s*=\s*\[([^\]]*)\]", inject)
    if not m:
        out.append(violation(ctx, "CV-63", "inject-main.cjs", 0, title, "找不到 HOT_MAIN_MODULES 清单"))
    else:
        hot = set(re.findall(r"['\"]([^'\"]+)['\"]", m.group(1)))
        for name in COLD_FILES:
            if name in hot:
                out.append(violation(ctx, "CV-63", "inject-main.cjs", line_of(inject, m.start()), title, "%s 是冷文件，不得进热换清单" % name))
    return out


def check_no_nested_agents(ctx):
    title = CUSTOM_TITLES["CV-65"]
    return [violation(ctx, "CV-65", rel, 0, title, "子目录的 AGENTS.md 会遮蔽根文件") for rel in ctx.files if rel != "AGENTS.md" and os.path.basename(rel) == "AGENTS.md"]


def check_untracked_artifacts(ctx):
    """油猴脚本与 dist/ 产物不入库：看 git 索引，而不是只看 .gitignore 写了没有。"""
    title = CUSTOM_TITLES["CV-66"]
    try:
        p = subprocess.run(["git", "-C", str(ctx.root), "ls-files", "--"] + UNTRACKED_PATHSPECS, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        ctx.notes.append("CV-66 跳过：git 不可用")
        return []
    if p.returncode != 0:
        ctx.notes.append("CV-66 跳过：不是 git 工作区")
        return []
    return [violation(ctx, "CV-66", name, 0, title, "构建产物被纳入版本库")
            for name in p.stdout.decode("utf-8", "replace").split("\n") if name.strip()]


def check_retired_files(ctx):
    title = CUSTOM_TITLES["CV-67"]
    return [violation(ctx, "CV-67", rel, 0, title, "已退役的入口被回补") for rel in RETIRED_FILES if (ctx.root / rel).exists()]


def check_plugin_identities(ctx):
    out, seen = [], []
    base = "plugins/zcode-token-usage-statusbar/"
    for rel in (base + ".zcode-plugin/plugin.json", base + ".claude-plugin/plugin.json"):
        try:
            d = json.loads(ctx.read(rel))
            seen.append((rel, d.get("name"), d.get("version")))
        except ValueError:
            out.append(violation(ctx, "CV-64", rel, 0, CUSTOM_TITLES["CV-64"], "不是合法 JSON"))
    try:
        market = json.loads(ctx.read("marketplace.json"))
        entries = [p for p in (market.get("plugins") or []) if isinstance(p, dict) and p.get("name") == "zcode-token-usage-statusbar"]
        if len(entries) != 1:
            out.append(violation(ctx, "CV-64", "marketplace.json", 0, CUSTOM_TITLES["CV-64"], "本插件条目应为 1 个，实际 %d" % len(entries)))
        else:
            seen.append(("marketplace.json", entries[0].get("name"), entries[0].get("version")))
    except (ValueError, OSError):
        out.append(violation(ctx, "CV-64", "marketplace.json", 0, CUSTOM_TITLES["CV-64"], "读不到或不是合法 JSON"))
    versions = {v for _, n, v in seen if n == "zcode-token-usage-statusbar"}
    if len(versions) > 1:
        out.append(violation(ctx, "CV-64", "-", 0, CUSTOM_TITLES["CV-64"], "版本不一致：" + "、".join(sorted(map(str, versions)))))
    return out


def check_rename_suspect_sync(ctx):
    title = CUSTOM_TITLES["CV-68"]
    out = []
    for upd, rel in (("plugin-updater.cjs", "plugin-release.cjs"), (PLUGIN_PREFIX + "plugin-updater.cjs", PLUGIN_PREFIX + "plugin-release.cjs")):
        src = ctx.read(upd)
        m = RENAME_SUSPECT_RE.search(src)
        if not m:
            out.append(violation(ctx, "CV-68", upd, 0, title, "找不到 RENAME_SUSPECT 定义"))
            continue
        throws = ctx.read(rel)
        for phrase in m.group(1).split("|"):
            phrase = phrase.strip()
            if phrase and phrase not in throws:
                out.append(violation(ctx, "CV-68", upd, line_of(src, m.start()), title, "「%s」不是 %s 里的报错原文" % (phrase[:40], rel)))
    return out


def check_plugin_mirror_sync(ctx):
    """CV-85：分发清单（sync_plugin.FILES）的根文件必须与 plugins/ 镜像字节一致——只动根文件、
    不跑 sync_plugin 的 PR 会把镜像漂移带进 main（#807 实证：issue #783 同盘守卫漏同步镜像，
    #810 补同步收口）。sync_plugin --check 在预检是按需项，本检查挂在约定检查（QUICK_ALWAYS）
    上，--quick 与全量门都会拦。根文件缺失归 sync_plugin --check 的「根文件缺失」管，这里跳过；
    清单之间的自洽由 CV-63 兜。"""
    files = (load_sync_plugin(ctx) or {}).get("FILES") or ()
    out = []
    for name in files:
        if not isinstance(name, str):
            continue
        src = ctx.root / name
        if not src.is_file():
            continue
        dst = ctx.root / PLUGIN_PREFIX / name
        if not dst.is_file():
            out.append(violation(ctx, "CV-85", PLUGIN_PREFIX + name, 0, CUSTOM_TITLES["CV-85"],
                                 "插件镜像缺失（根文件 %s 在册）：跑 python3 sync_plugin.py" % name))
        elif src.read_bytes() != dst.read_bytes():
            out.append(violation(ctx, "CV-85", PLUGIN_PREFIX + name, 0, CUSTOM_TITLES["CV-85"],
                                 "与根文件 %s 字节不一致：跑 python3 sync_plugin.py" % name))
    return out


def check_pet_deps_chat_channel(ctx):
    title = CUSTOM_TITLES["CV-69"]
    src = ctx.js("inject-main.cjs")
    blocks = []
    for m in PET_DEPS_START_RE.finditer(src):
        end = src.find("})()", m.end())
        blocks.append((m.start(), src[m.end():end if end >= 0 else len(src)]))
    with_channel = [(pos, seg) for pos, seg in blocks if "chatModels:" in seg]
    if len(with_channel) != 1:
        return [violation(ctx, "CV-69", "inject-main.cjs", 0, title, "含 chatModels 通道的 deps 装配段应恰好 1 处，实际 %d 处" % len(with_channel))]
    pos, seg = with_channel[0]
    out = []
    if "modelPuller.chatModelCandidates" not in seg:
        out.append(violation(ctx, "CV-69", "inject-main.cjs", line_of(src, pos), title, "chatModels 没有取 modelPuller.chatModelCandidates"))
    if "listEnhanceModels" in seg:
        out.append(violation(ctx, "CV-69", "inject-main.cjs", line_of(src, pos), title, "装配段里出现了 listEnhanceModels"))
    return out


def heading_slugs(text):
    """标题 → GitHub 风格锚点：小写、去标点（保留字母数字、汉字、连字符、下划线）、空格变连字符；同名标题依次加 -1、-2。
    另收 HTML 锚点（<a id="…">／<a name="…">）。"""
    out, seen = set(), {}
    for ln in text.split("\n"):
        for m in re.finditer(r"<a\s+(?:id|name)=[\"']([^\"']+)[\"']", ln):
            out.add(m.group(1).lower())
        m = re.match(r"^#{1,6}\s+(.*?)\s*#*\s*$", ln)
        if not m:
            continue
        slug = re.sub(r"[`*_~\[\]()#!]", "", m.group(1).strip().lower())
        slug = re.sub(r"[^\w\- ]", "", slug).replace(" ", "-")
        n = seen.get(slug, 0)
        seen[slug] = n + 1
        out.add(slug if n == 0 else "%s-%d" % (slug, n))
    return out


def check_md_anchors(ctx):
    title = CUSTOM_TITLES["CV-71"]
    slugs, out = {}, []
    for rel in ctx.matching(["**/*.md"]):
        text = ctx.read(rel)
        for m in MD_LINK_RE.finditer(text):
            target = m.group(1)
            if "#" not in target or re.match(r"^[a-z][a-z0-9+.-]*:", target, re.I):
                continue
            path, frag = target.split("#", 1)
            if not path.endswith(".md"):
                continue    # 同页锚点与网页链接不在本规则范围
            dest = path[1:] if path.startswith("/") else os.path.normpath(os.path.join(os.path.dirname(rel), path)).replace(os.sep, "/")
            if dest not in ctx.files:
                continue    # 目标文件缺失由链接检查与评审管，这里只管锚点
            if dest not in slugs:
                slugs[dest] = heading_slugs(ctx.read(dest))
            frag = unquote(frag).lower()
            if frag not in slugs[dest]:
                out.append(violation(ctx, "CV-71", rel, line_of(text, m.start()), title, "%s 里没有锚点「%s」" % (dest, frag[:40])))
    return out


def md_outside_fences(text):
    """围栏代码块里的行换成空行，行数不变（行号不漂移）。"""
    out, fence = [], None
    for ln in text.split("\n"):
        m = MD_FENCE_RE.match(ln)
        if m:
            fence = None if fence == m.group(1) else (fence or m.group(1))
            out.append("")
            continue
        out.append("" if fence else ln)
    return "\n".join(out)


def check_md_link_targets(ctx):
    title = CUSTOM_TITLES["CV-75"]
    known = set(ctx.files)
    out = []
    for rel in ctx.matching(["**/*.md"]):
        text = md_outside_fences(ctx.read(rel))
        for m in MD_LINK_RE.finditer(text):
            target = m.group(1)
            if MD_URL_RE.match(target) or target.startswith(("#", "//")) or re.search(r"[<>{}$]", target):
                continue    # 网址、同页锚点、带占位符的写法不是仓库路径
            path = unquote(target.split("#", 1)[0].split("?", 1)[0])
            if not path:
                continue
            dest = path[1:] if path.startswith("/") else os.path.normpath(os.path.join(os.path.dirname(rel), path)).replace(os.sep, "/")
            if dest in known or (ctx.root / dest).exists():
                continue    # 未入库但磁盘上有的（dist 产物、被忽略的运行期文件）也算存在
            out.append(violation(ctx, "CV-75", rel, line_of(text, m.start()), title, "链接目标不存在：%s" % target[:80]))
    return out


def check_quota_snapshot_only(ctx):
    title = CUSTOM_TITLES["CV-72"]
    out = []
    for rel, src, tree in iter_py(ctx, ["zusage.py"]):
        for node in ast.walk(tree):
            if not isinstance(node, ast.FunctionDef):
                continue
            for call in ast.walk(node):
                if isinstance(call, ast.Call) and isinstance(call.func, ast.Name) and call.func.id in SNAPSHOT_ONLY_HELPERS \
                        and not (node.name == "snapshot" or node.name.startswith("_provider_fallback")):
                    out.append(violation(ctx, "CV-72", rel, call.lineno, title,
                                         "%s() 只许桌面快照（snapshot）调用，%s() 里出现了调用" % (call.func.id, node.name)))
    return out


def check_quota_adapter_audit(ctx):
    title = CUSTOM_TITLES["CV-73"]
    code_ids = set()
    for rel in ctx.matching(["src/quota/03-*.cjs", "src/quota/04-*.cjs"]):
        src = ctx.js(rel)
        for m in ADAPTER_PUSH_RE.finditer(src):
            hit = re.search(r"\bid:\s*[\"']([a-z0-9-]+)[\"']", src[m.end():m.end() + 400])
            if hit:
                code_ids.add(hit.group(1))
        for m in ADAPTER_FAMILY_LOOP_RE.finditer(src):
            for fam in re.findall(r"[\"']([a-z]+)[\"']", m.group(1)):
                code_ids.add(fam)     # 个人套餐适配器由家族列表循环生成（id: fam）
                if re.search(r"\bid:\s*teamFam\s*\+\s*\"-team\"", src):
                    code_ids.add(fam + "-team")     # 团队变体（id: teamFam + "-team"）
    doc = ctx.read("docs/quota-support-audit.md")
    table = doc.split("## 适配器等级", 1)[-1].split("\n## ", 1)[0]
    doc_ids = set()
    for ln in table.split("\n"):
        if ln.startswith("| `"):
            doc_ids.update(re.findall(r"`([a-z0-9-]+)`", ln.split("|")[1]))
    out = []
    for missing in sorted(code_ids - doc_ids):
        out.append(violation(ctx, "CV-73", "docs/quota-support-audit.md", 0, title, "适配器「%s」没有登记在适配器表里" % missing))
    for stale in sorted(doc_ids - code_ids):
        out.append(violation(ctx, "CV-73", "docs/quota-support-audit.md", 0, title, "适配器表里的「%s」在 src/quota 里不存在" % stale))
    return out


def check_quota_version_branch(ctx):
    title = CUSTOM_TITLES["CV-74"]
    out = []
    for rel in ctx.matching(QUOTA):
        text = ctx.js(rel)
        for m in VERSION_CMP_RE.finditer(text):
            operand = (m.group(1) or "").strip()
            if operand.startswith(VERSION_CMP_OK) or re.match(r"^['\"][a-z]+['\"]", operand):
                continue
            out.append(violation(ctx, "CV-74", rel, line_of(text, m.start()), title, m.group(0).strip()[:60]))
    return out


def _statement_window(text, pos):
    """pos 所在语句的文本：从它前面最近的 ; 或 } 之后，到它后面最近的 ; 之前。{ 不作起点——对象字面量的 { 就在赋值前面。"""
    start = max(text.rfind(ch, 0, pos) for ch in ";}") + 1
    ends = [i for i in (text.find(ch, pos) for ch in ";") if i != -1]
    return text[start:min(ends) if ends else len(text)]


PILL_THEME_FILES = ["tests/helpers/pill-theme-fixture.cjs", "tests/overlay-pill-theme*.test.cjs"]
WIN32_BRANCH_RE = re.compile(r"platform\s*[!=]==?\s*['\"]win32['\"]")
SERVE_INPROC_RE = re.compile(r"\b\w+\.serve\(\s*\)|\b\w+\.main\(\s*\[\s*['\"]serve['\"]\s*\]\s*\)")
ARTIFACT_NAME_RE = re.compile(r"['\"](?:overlay\.js|inject-main\.cjs)['\"]")
HAND_SLICE_HELPER = "tests/helpers/overlay-extract.cjs"
# 判「真在切片产物」需要读取证据：只提文件名（写 stub、注释举例）不算，避免误伤不读产物的测试
ARTIFACT_READ_RE = re.compile(r"read(?:File|FileSync)\([^)]{0,160}?(?:overlay\.js|inject-main\.cjs)")
HAND_SLICE_FILES_LIMIT = 39   # 存量登记值：只许下调（改动须走评审）


def check_settings_guard_selector(ctx):
    """设置页冒条排除标记是三层并集：宿主设置页在不同版本分别落在三种容器上，少一层就会把条冒进设置页。"""
    title, out = CUSTOM_TITLES["CV-79"], []
    for rel in ctx.matching([SHARDS]):
        text = ctx.js(rel)
        for m in re.finditer(r"data-settings-content-frame", text):
            stmt = _statement_window(text, m.start())
            if "settings-page" not in stmt or "data-settings-panel-frame" not in stmt:
                out.append(violation(ctx, "CV-79", rel, line_of(text, m.start()), title, "三层并集缺层"))
    return out


def check_pill_theme_userprofile_guard(ctx):
    title, out = CUSTOM_TITLES["CV-80"], []
    for rel in ctx.matching(PILL_THEME_FILES):
        text = ctx.js(rel)
        for m in re.finditer(r"USERPROFILE", text):
            if not WIN32_BRANCH_RE.search(_statement_window(text, m.start())):
                out.append(violation(ctx, "CV-80", rel, line_of(text, m.start()), title, "赋值没有 win32 分支保护"))
    return out


def check_serve_tests_stub_pricing(ctx):
    """进程内的 serve 会起价表同步线程：测试模块里必须有 start_refresh 替身（通常在 setUpModule）。子进程形态不受限。"""
    title, out = CUSTOM_TITLES["CV-81"], []
    for rel in ctx.matching(["tests/test_*.py"]):
        text = ctx.read(rel)
        m = SERVE_INPROC_RE.search(text)
        if m and "start_refresh" not in text:
            out.append(violation(ctx, "CV-81", rel, line_of(text, m.start()), title))
    return out


def check_hand_sliced_artifact_readers(ctx):
    """按文件计数的棘轮：手写锚点切片随产物改动静默失效，统一走 tests/helpers/overlay-extract.cjs。"""
    files = []
    for rel in ctx.matching(["tests/**/*.cjs"]):
        if rel == HAND_SLICE_HELPER:
            continue
        text = ctx.read(rel)
        if (ARTIFACT_NAME_RE.search(text) and "overlay-extract" not in text
                and re.search(r"\.indexOf\(|\.slice\(", text) and ARTIFACT_READ_RE.search(text)):
            files.append(rel)
    if len(files) > HAND_SLICE_FILES_LIMIT:
        return [violation(ctx, "CV-82", "-", 0, CUSTOM_TITLES["CV-82"], "共 %d 个文件，上限 %d" % (len(files), HAND_SLICE_FILES_LIMIT))]
    return []


CUSTOMS = {"CV-40": check_py38_syntax, "CV-41": check_stdlib_only, "CV-42": check_test_sibling_import, "CV-43": check_no_bare_tempfile,
           "CV-44": check_safe_system_probe, "CV-45": check_subprocess_text_encoding, "CV-60": check_no_tool_config,
           "CV-61": check_ci_triggers, "CV-62": check_gitignore_whitelist, "CV-63": check_manifest_facts, "CV-64": check_plugin_identities,
           "CV-65": check_no_nested_agents, "CV-66": check_untracked_artifacts, "CV-67": check_retired_files,
           "CV-68": check_rename_suspect_sync, "CV-69": check_pet_deps_chat_channel, "CV-71": check_md_anchors,
           "CV-72": check_quota_snapshot_only, "CV-73": check_quota_adapter_audit, "CV-74": check_quota_version_branch, "CV-75": check_md_link_targets,
           "CV-79": check_settings_guard_selector, "CV-80": check_pill_theme_userprofile_guard,
           "CV-81": check_serve_tests_stub_pricing, "CV-82": check_hand_sliced_artifact_readers,
           "CV-85": check_plugin_mirror_sync}


def all_rule_ids():
    return [r["id"] for r in RULES] + CUSTOM_IDS


def run_all(root, only=None):
    """返回 (违规列表, 备注)。每条违规：id、file、line、title、detail。"""
    ctx = Ctx(root)
    out = []
    for rule in RULES:
        if only and rule["id"] not in only:
            continue
        out += eval_json_fences(rule, ctx) if rule["kind"] == "json_fences" else eval_regex_rule(rule, ctx)
    for rid in CUSTOM_IDS:
        if only and rid not in only:
            continue
        out += CUSTOMS[rid](ctx)
    out.sort(key=lambda v: (v["id"], v["file"], v["line"]))
    return out, ctx.notes


def main(argv=None):
    ap = argparse.ArgumentParser(description="源码约定静态检查（check_all 预检的一步）")
    ap.add_argument("--root", default=str(Path(__file__).resolve().parents[1]))
    ap.add_argument("--only", default="", help="只跑这些规则，逗号分隔")
    ap.add_argument("--list", action="store_true", help="列出规则编号后退出")
    ap.add_argument("--report", default="", help="把违规与备注写成 JSON 到这个路径")
    args = ap.parse_args(argv)
    if args.list:
        for rid in all_rule_ids():
            print(rid)
        return 0
    only = set(x for x in args.only.split(",") if x) or None
    unknown = sorted((only or set()) - set(all_rule_ids()))
    if unknown:
        print("未知规则：%s" % "、".join(unknown), file=sys.stderr)
        return 2
    violations, notes = run_all(args.root, only)
    for v in violations:
        print("%(id)s %(file)s:%(line)s: %(title)s%(detail)s" % dict(v, detail=("（" + v["detail"] + "）") if v["detail"] else ""))
    for n in notes:
        print("note: " + n)
    print("check_conventions: %d violation(s), %d rule(s)" % (len(violations), len(all_rule_ids()) if not only else len(only)))
    if args.report:
        with open(args.report, "w", encoding="utf-8") as fh:
            json.dump({"violations": violations, "notes": notes}, fh, ensure_ascii=False, indent=1)
    return 1 if violations else 0


if __name__ == "__main__":
    sys.exit(main())
