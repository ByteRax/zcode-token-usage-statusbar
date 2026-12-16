#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""零依赖拼接脚本：将 src/overlay/[0-9][0-9]-*.js 按序拼接为根目录单文件 overlay.js。

设计目标：
- 保持分发产物形态不变：根目录 overlay.js 与 plugins/.../overlay.js 仍为单文件 IIFE，
  无需打包器或第三方依赖，也不改变 Release ZIP 的文件清单契约。
- 降低维护粒度：2MB 的 overlay.js 拆分为职责清晰的源码模块（src/overlay/，`04-` 前缀两文件：词包纯数据与 `04-status-rotator-data.js`（速度 V3 五分片已随 V4.4 §23 经典速度卡退役删除，模型身份色调色板迁入 `02-store-bridge-and-speed-v2.js`）；`11-model-peak-factor-badge.js` 峰谷倍率徽标与 v486 项目菜单分片 `05-project-open-folder.js`，按字典序加载）。
- 防漂移门禁：`--check` 校验 src/overlay/ 拼接结果与根 overlay.js 逐字节一致，
  并由 `sync_plugin.py` 自动串联调用。
- 产物去注释：拼接后经 scripts/js_strip_comments.py 去掉注释（只删注释、不动任何空白，行号与分片
  逐行对应），注释只在分片里；测试读源码走 tests/helpers/overlay-extract.cjs 的带注释视图。

分片闭包架构与作用域边界图（Onboarding 速查）：
  ┌─ 外层 IIFE 闭包 `(function () {`（00 开 → 12 闭）────────────────────────────────┐
  │  00-boot-state-i18n.js              防重入守卫、进程级共享状态 state、双语 L() 与基础格式化
  │  00-ui-a-tokens-and-icons.js        设计 Token 注册表 / 插件根清单 / 图标工厂 / 层级 Token
  │  00-ui-b-primitives.js              浮层公共原语：行式 tooltip 行 / 行式 CSS / 额度分段（收已转义 HTML）
  │  00-ui-c-formatters.js              格式化纯函数层（不读 state；各端既有差异见 specs/ui-design-system.md §12）
  │  01-git-and-doc-tooltips.js         Git 状态 chip/Tooltip、文档气泡与通用 DOM 辅助
  │  02-store-bridge-and-speed-v2.js    渲染桥 ZUsageTurnStats 对接与速度 20 组合筛选引擎
  │  03-deterministic-turns-and-verbs.js 回答末尾确定性统计行、富文本回填与状态动词库
  │  04-rotator-builtin-packs.js        内置状态词包纯数据表（builtinPacks）
  │  （04-speed-v3-* 五分片已删除：V4.4 §23 经典速度卡退役）
  │  04-status-rotator-data.js          内置语录库、在线热更缓存、自动轮换引擎与通知音效
  │  05-project-open-folder.js          v486 项目菜单「在 Finder 中打开」：宿主两类项目菜单注入项
  │  05-sidebar-archive-button.js      v563 侧栏「归档管理」快捷按钮：宿主搜索按钮左侧注入与设置分区直达
  │  05-status-rotator-runtime.js       词包编辑器弹窗、多 pane 协调器与几何可见性判定
  │  05-task-background-running.js      v512 任务侧栏「后台运行中」动态标识
  │  ┌─ 实例级闭包 `function spawnInstance(pid)`（06 开 → 12 闭）──────────────────┐ │
  │  │ 06-instance-dom-and-styles.js     VERSION 台账、实例级状态、内联 CSS 与条面根 DOM
  │  │ 07-instance-render-and-tips.js    状态条主渲染 render()、各格 Tooltip 与复制菜单
  │  │ 08-instance-bridge-and-subrate.js 会话归属仲裁 pickCurrent、store 订阅与子代理行内速率
  │  │ 09-instance-settings-and-notes.js ⚙ 设置面板构建、更新日志卡片与提示词增强历史/配置
  │  │ 10-instance-subpanel-and-composer.js 子代理任务抽屉浮层、工作流卡片与输入框查找定位
  │  │ 11-instance-toolbar-chips.js      输入框工具行 chip（上下文/额度/Git/速率/系统/增强）与模型拉取弹窗
  │  │ 11-model-peak-factor-badge.js    v482 模型选择器峰谷倍率徽标
  │  │ 12-instance-mount-and-boot.js     in-card/pill/compact 挂载、窄宽三档收缩、折叠与实例 dispose()
  │  └─────────────────────────────────────────────────────────────────────────────┘ │
  └──────────────────────────────────────────────────────────────────────────────────┘

用法：
  python3 scripts/build_overlay.py          # 从 src/overlay/*.js 生成根 overlay.js
  python3 scripts/build_overlay.py --check  # 仅校验根 overlay.js 是否与模块源码一致
"""
import importlib.util
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC_DIR = ROOT / "src" / "overlay"
TARGET = ROOT / "overlay.js"
PART_RE = re.compile(r"^[0-9]{2}-[A-Za-z0-9_-]+\.js$")
_LEDGER_BLOCK_RE = re.compile(
    r"[ \t]*/\* VERSION 台账[^\n]*\r?\n((?:[ \t]*\* [^\n]*\r?\n)+)[ \t]*\*/\r?\n([ \t]*var VERSION = \"[^\"]+\";)"
)
# 双层闭包边界锚点校验：防分片误删/错位破坏跨文件词法作用域
_CLOSURE_ANCHORS = (
    ("00-", "(function () {"),
    ("06-", "function spawnInstance("),
    ("12-", "instances.push(api);"),
    ("12-", "})();"),
)


def _fold_version_ledger(text):
    """将源码分片中可读的多行 VERSION 台账注释收敛为产物中的同行 `//v82 ...` 注释，
    既消除源码中的 45KB 超长单行，又保持发版检查脚本对单行 VERSION 台账的校验契约。"""
    def _repl(match):
        items = [re.sub(r"^[ \t]*\* ", "", line.rstrip("\r")) for line in match.group(1).splitlines()]
        return f"{match.group(2)}   //" + " ".join(items)
    return _LEDGER_BLOCK_RE.sub(_repl, text, count=1)


def list_parts(src_dir=SRC_DIR):
    src_dir = Path(src_dir)
    if not src_dir.is_dir():
        return []
    return sorted(p for p in src_dir.iterdir() if p.is_file() and PART_RE.match(p.name))


def _strip_js_comments(text):
    """去注释：按路径载入同目录共享模块 scripts/js_strip_comments.py，用到时才载入——不依赖调用方把 scripts/
    放进 sys.path，局部检出（只拷了构建脚本、分片数不足以触发去注释的树）也不会在导入期缺文件。"""
    path = Path(__file__).resolve().with_name("js_strip_comments.py")
    spec = importlib.util.spec_from_file_location("js_strip_comments", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.strip_js_comments(text)


def assemble_bytes(src_dir=SRC_DIR, exclude_prefixes=()):
    strays = sorted(p.name for p in Path(src_dir).glob("*.js") if p.is_file() and not PART_RE.match(p.name))
    if strays:
        raise ValueError(
            f"{src_dir} 下存在不匹配分片命名 [0-9][0-9]-*.js 的 .js 文件"
            f"（不会参与拼接，为防静默丢片请改名或移除）: {', '.join(strays)}"
        )
    parts = [p for p in list_parts(src_dir) if not any(p.name.startswith(prefix) for prefix in exclude_prefixes)]
    if not parts:
        raise FileNotFoundError(f"未找到任何 overlay 模块源码: {src_dir}")
    chunks = []
    texts_by_name = {}
    for part in parts:
        data = part.read_bytes()
        if not data:
            raise ValueError(f"overlay 模块源码为空: {part.name}")
        try:
            text = data.decode("utf-8")  # 校验合法 UTF-8
        except UnicodeDecodeError as exc:
            raise ValueError(f"分片非 UTF-8: {part.name}: {exc}") from None
        texts_by_name[part.name] = text
        if "/* VERSION 台账" in text:
            folded = _fold_version_ledger(text)
            if folded == text:
                # 折叠正则不中时不能静默放行：产物会带着多行台账出仓，VERSION 声明失去同行台账注释，
                # 发版前的代际检查才红（2026-12-07 #759 在台账块末尾留了一行合并冲突标记，每日巡检 WDA-118）
                raise ValueError(
                    f"{part.name} 的 VERSION 台账折叠未生效：台账行与 var VERSION 声明之间夹了不匹配的行"
                    "（常见于合并冲突标记残留）"
                )
            text = folded
            data = text.encode("utf-8")
        chunks.append(data)
    # 若包含完整 00..12 生产分片集，校验外层 IIFE 与 spawnInstance 闭包锚点完好
    if any(name.startswith("06-") for name in texts_by_name) and any(name.startswith("12-") for name in texts_by_name):
        for prefix, anchor in _CLOSURE_ANCHORS:
            matched = [txt for name, txt in texts_by_name.items() if name.startswith(prefix)]
            if not matched or not any(anchor in txt for txt in matched):
                raise ValueError(f"overlay 闭包边界锚点缺失（{prefix}* 应包含 {anchor!r}）")
    raw_bytes = b"".join(chunks)
    has_theme = any(p.name.startswith("05-theme") for p in parts)
    if len(parts) >= 10:
        stripped = _strip_js_comments(raw_bytes.decode("utf-8"))
        # 产物**尾部**内嵌 SnowTale 移植许可：05-theme-snow-* / 05-theme-render 分片实质性移植了
        # zeyu-snowtale/SnowTale@55524eb 的算法（MIT 要求许可文本随实质性副本分发）。
        # 放尾部是因为本产物的行号与分片逐行对应（overlay-extract 消费该对齐），头部注释会整体移位；
        # 追加在最后一行 `})();` 之后不影响任何分片行号。
        notice = (
            "\n/* Third-party license (embedded so it ships with every distributed copy;\n"
            " * full provenance in THIRD_PARTY_NOTICES.md of the source repository):\n"
            " * The SnowTale winter theme shards (05-theme-snow-physics / 05-theme-render /\n"
            " * 05-theme-snow-pack / 05-theme-snow-input / 05-theme-snow-audio) port algorithms\n"
            " * from zeyu-snowtale/SnowTale @ 55524ebb2b6dee7c82551109753477957b56e139.\n"
            " *\n"
            " * MIT License\n"
            " * Copyright (c) 2026 Shi Yike\n"
            " * Copyright (c) 2026 SnowTale Contributors\n"
            " *\n"
            " * Permission is hereby granted, free of charge, to any person obtaining a copy\n"
            " * of this software and associated documentation files (the \"Software\"), to deal\n"
            " * in the Software without restriction, including without limitation the rights\n"
            " * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell\n"
            " * copies of the Software, and to permit persons to whom the Software is\n"
            " * furnished to do so, subject to the following conditions:\n"
            " *\n"
            " * The above copyright notice and this permission notice shall be included in\n"
            " * all copies or substantial portions of the Software.\n"
            " *\n"
            " * THE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\n"
            " * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\n"
            " * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\n"
            " * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\n"
            " * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\n"
            " * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN\n"
            " * THE SOFTWARE.\n"
            " */\n"
        )
        if (has_theme):
            return (stripped + notice).encode("utf-8"), parts
        return stripped.encode("utf-8"), parts
    return raw_bytes, parts


def main(argv=None, root=ROOT):
    argv = sys.argv[1:] if argv is None else list(argv)
    unknown = [a for a in argv if a != "--check"]
    if unknown:
        print(f"build_overlay: 未知参数 {' '.join(unknown)}（仅支持 --check）", file=sys.stderr)
        return 2
    check_only = "--check" in argv
    root = Path(root).resolve()
    src_dir = root / "src" / "overlay"
    target = root / "overlay.js"
    try:
        expected, parts = assemble_bytes(src_dir)
    except (OSError, ValueError, UnicodeDecodeError) as exc:
        print(f"build_overlay: {exc}", file=sys.stderr)
        return 1
    current = target.read_bytes() if target.is_file() else None
    if check_only:
        if current != expected:
            print(
                "overlay.js 与 src/overlay/ 模块源码不一致（请运行 python3 scripts/build_overlay.py 或 python3 sync_plugin.py）",
                file=sys.stderr,
            )
            return 1
        return 0
    if current != expected:
        target.write_bytes(expected)
        print(f"已从 {len(parts)} 个模块构建 overlay.js（{len(expected)} 字节）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
