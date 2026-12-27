# Third-party notices

本文件记录本项目参考或迁移的第三方设计与相应许可声明。本文件**不进任何分发包**（插件包与 Release ZIP 的文件集白名单不含它），随源码仓库分发。

> 自主题按需下载架构（2026-12-17，specs/theme-on-demand.md）起，主插件包不再携带 Pixi 与 SnowTale 主题代码：`theme-engine.js` 交付链退役，PixiJS 与 SnowTale 随独立签名的主题包按需下载分发（见 `docs/theme-packages.md`），`overlay.js` 与主包运行文件不含两者任何字节。许可文本随主题包内的实际副本分发，满足「许可随实质性副本分发」：
> - `overlay.js`：Lucide 图标几何数据（05-project-icons-registry.js 分片头部）的 ISC；
> - `snowtale` 主题包：SnowTale 移植部分（`src/theme-pack/snowtale/10-snow-physics.js` 源文件头部 /*! @license 块）的 MIT 与提交钉；
> - `pixi` 主题包：PixiJS v8.23.0 完整 MIT（vendored IIFE 顶部许可注释，逐字取自 vendored `LICENSE`，单一事实来源）。
> 本文件仍是完整的溯源记录（版本、tarball、哈希、参考范围），包内许可文本与之同源。

## xhwxt/zcode-token-usage-statusbar（本项目上游，MIT）

本项目源自 [xhwxt/zcode-token-usage-statusbar](https://github.com/xhwxt/zcode-token-usage-statusbar)，在此致谢上游作者与社区。上游许可为 MIT，Copyright (c) 2026 xhwx，与本项目自身许可署名一致。

## ck-ys/zcode-lagfix（上游参考，MIT）

本插件的「资源监控与性能优化中心」在设计与实现前，参考了 [ck-ys/zcode-lagfix](https://github.com/ck-ys/zcode-lagfix) 的以下内容（来源提交 `520b224f746583808b5f183ef4b6c990cbea024a`＝v0.4.5；v0.4.6 增量来源提交 `16d1254bafe8adc0193e50048fd1141bc1ed0156`）：

- 只读性能观测的观测器算法与事件分类（帧间隔 / Long Task / LoAF / 滚动 / 输入 / 多会话 / 补页 / 侧栏开合 / 回前台 / 浏览器面板 / 插件任务插桩）；
- 宿主性能保护补丁的策略常量与阈值（通知合并、自适应下限、切换冷静期、隐藏窗降频、大历史拦截、面板安静期、回前台合并、补页节奏、定时器归因）；
- v0.4.6 增量：遮罩项自检停用、画面跳动归因、左栏只读观测、归因可信化（长帧明细 fn/type/preMs/renderMs、自身回调计时、样本带宿主版本、注入脚本源码地址）、连续卡顿时放慢刷新（实验）、日志轮转只增不复用与按首条样本时间合并取代；
- 持久诊断日志的保留策略设计（预算轮转、白名单清理、活动文件保护）；
- 诊断报告的结构（环境 / 能力 / 指标质量 / 事件分类 / 修复开关状态）。

上述内容在本项目中的实现均为独立编写的代码，不是上游源码的拷贝；功能边界、配置模型、数据协议与宿主适配均按本插件规格重新设计（见 `specs/resource-performance-center.md`；迁移映射原记录于设计实施包 `phase0/01-lagfix-map.md`，该包已于 2026-11-30 移除）。

上游许可文本（MIT）：

```
Copyright (c) 2026 ck-ys

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Lucide Icons（图标数据，ISC）

「项目自定义图标」功能（`src/overlay/05-project-icons-registry.js`，issue #549）的 Lucide 图标几何数据提取自官方 [lucide-static](https://github.com/lucide-icons/lucide) 包（版本 1.84.0）的 SVG 子元素（path/circle 等原始数据，逐字节未改动），共 193 个精选图标。渲染端以 `createElementNS` 静态构建，不含任何脚本/事件/外链。上游许可文本（ISC）：

```
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```

## hss-ai/ZCode-icon-fork（语义参考，Apache-2.0）

同一功能的身份/存储/渲染退化语义参考了贡献者公开的 [ZCode-icon-fork](https://github.com/hss-ai/ZCode-icon-fork)（基线 ZCode 4.0.0，单提交）的 README 与 CONTRACT.md 声明（Host+projectId 复合身份、本地 folder 四态、非法值退化不抛错、软删除恢复保留图标）。本项目未复制其 TypeScript/React 代码；存储走插件自有运行目录 JSON 而非宿主数据库列，实现为独立编写的代码。其仓库沿上游 Apache-2.0 许可，本项目未分发其任何源码，仅作设计语义引用。

## Emoji 精选数据

`05-project-icons-registry.js` 内的 emoji 白名单（254 项）为本项目手工策展（值=Unicode 码点序列本身，中文/英文标签与搜索关键词为独立编写），未复制第三方数据文件。

## RMvdesi/obsidian-prism（设计灵感，GPL-3.0-only）

本项目设置面板的「上游开源项目与灵感致谢」信息架构（标题 + 可点击链接列表）与更新区的热加载提示措辞，在 2026-12-01 参考了 [RMvdesi/obsidian-prism](https://github.com/RMvdesi/obsidian-prism) 的设计，特此致谢。

- 参考来源：上游仓库 README（2026-12-01 检出的 `1.0.9-beta.2` 版本）中「Upstream Open-Source Credits」章节与设置面板 About 分组的贡献者致谢卡片；热加载提示对应其 i18n 串 `updHotNote` / `updHotDone`。
- 借鉴范围：**仅展示形式与信息架构**——致谢标题、链接呈现方式，以及「普通模块自动生效 / 部分变更需要额外操作」的三档提示措辞。本项目的具体实现使用自有 `L()` 双语、`.pnote` 样式与 `window.zcode.openExternal` 外链桥，与上游源码、i18n 表、卡片网格代码无任何逐字复制。
- 明确不移植：上游的 9 个上游项目名单、GPL 许可文本、任何源码文件；本项目仍为 MIT 许可，不因本条参考而产生 GPL-3.0 的再分发或同证义务。
- 上游许可：GPL-3.0-only，Copyright (c) RMvdesi；全文见上游仓库的 `LICENSE` 与 `NOTICE`。本文件只记录来源与署名，不随插件包或 Release ZIP 分发（见本文件开头说明）。

## 0DNANCY/agy-claude-style（设计参考）

像素伙伴（Pixel Mascot）中 Claude 蟹（Clawd）与迷你小蟹角的 19 套双层精灵图动画编排、日常发呆彩蛋、全互动状态机与「礼貌避让」（菜单弹出时的自动让位）机制，在 2026-12-01 参考 [0DNANCY/agy-claude-style](https://github.com/0DNANCY/agy-claude-style) 的公开演示与实现思路设计，特此致谢。

- 参考范围：**动画编排与交互思路**——双层精灵（主体色层 + 描边层）的呈现方式、互动状态机划分与避让行为语义。本项目的像素渲染为自研统一 Canvas 像素栅格实现，动画帧、物理参数、代码与素材均为独立编写，未复制上游源码、精灵图或任何美术资产。
- 上游许可：以其仓库当前公示为准；本文件不引用、不随插件包或 Release ZIP 分发其许可文本（见本文件开头说明）。本项目仍为 MIT 许可，本条仅为设计出处署名。

## zcode-account-hub（账号管家引擎）

本插件的「账号管家」（多账号快照 / 一键切换 / 各账号套餐额度：`account-core.cjs`、`account-quota.cjs`，`inject-main.cjs` 的 account-hub 段，以及 `src/overlay/05-account-hub-capsule.js` 的详情渲染结构）移植自 jyhua/zcode-account-hub 的 scripts/lib 引擎代码（非公开仓库，没有可访问的链接）；据移植者说明，该项目此前以 [smartlizi/zcode-account-switcher](https://github.com/smartlizi/zcode-account-switcher) 为起点迭代。移植改造要点：引擎移入宿主主进程（切换在最终 `quit` 事件落盘并安排 relaunch，不再包含原项目的进程查杀/拉起实现）；凭据解密复用本插件 quota-client.cjs 的宿主解密器（三平台系统凭据库）；自动签发的短时查询令牌缓存改为 0600 明文 JSON；快照数据目录独立为 ~/.zcode/zusage-accounts/。端点口径、通道注册表与指纹识别逻辑与上游同源，额度归一化改为复用 quota-client 的既有实现。

移植者提供的上游许可为 MIT，文本如下：

```
Copyright (c) 2026 jyhua

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## bfjnbvf/kimi-code-monitor（宠物动画与安装行为参考，MIT）

「像素伙伴」的第三方宠物库（Codex 宠物图集 V1/V2 的精灵动画、悬停/拖拽/环视交互参数、画廊安装命令的解析分类；`src/overlay/05-pet-sprite.js`、`src/pet/00-parse.cjs`，规格 specs/pet-library.md）在 2026-12-02 参考 [bfjnbvf/kimi-code-monitor](https://github.com/bfjnbvf/kimi-code-monitor)（来源提交 `570c6860ca869970e6eb003c1060c0e0653647e0`）的以下内容：

- `src/pet/sprites.js`：9 行动作帧时长表（idle [1680,660,660,840,840,1920]ms 等）、悬停 300ms 触发 + 4s 冷却、拖拽方向提交阈值 12px + 定格 250ms、V2 环视 80ms 节流尾帧补偿与退出滞后 +50px、`atan2(dx,-dy)` 16 方向量化、图集 1536×(9×208 / 11×208) 校验；
- `src/pet/install.js`：画廊安装命令、slug、`--raw-base`、petdex 安装脚本文本与历史 ZIP 链接的语法分类；
- `src/pet/store.js`、`src/popup/pets.js`、`src/content/pet-panel.js`：素材持久化与宠物管理面板的行为概念。

上述内容在本项目中均为独立编写的代码，不是上游源码的拷贝：渲染重写为统一 Canvas 分片适配器并接入本项目既有 actor 物理（不移植其 DOM 背景图方案、每宠物全局监听与 chrome.* API）；存储改为主进程内容寻址代际库（不移植 IndexedDB）；下载改为主进程受限传输 + SHA-256/尺寸/真实解码逐项校验（不移植其仅 MIME 检查的浏览器 fetch）；画廊素材与本参考项目的任何美术资产均未随本项目分发。上游许可文本（MIT）：

```
Copyright (c) 2026 十叶

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## legeling/awesome-codex-pet（Codex 宠物画廊契约与安装命令生成器参考，代码 MIT）

宠物素材库（规格 specs/pet-library.md）要解析 Codex 宠物画廊的安装输入，2026-12-02 参考 [legeling/awesome-codex-pet](https://github.com/legeling/awesome-codex-pet)（来源提交 `f391d5a4b9f2217bdeaeee1b6e7b42b1e6c55007`）的以下内容：

- `install-command.mjs`：安装命令生成器的输出形态（`npx --yes @legeling/codex-pet install <pet-slug--author-slug>`、`--raw-base` 钉提交、`--force` 是 CLI 开关）；
- `install-pet-remote.mjs`：远端安装器的资源定位方式（`install-manifest.json` → `pets/<id>/pet.json` + `spritesheet.webp`，`ref` 只认 `main` 或 40 位提交）；
- `install-manifest.json` 的记录字段、`pets/<id>/pet.json` 的 manifest 字段集合与 V2 契约文档（图集 1536×2288、8 列 × 11 行、单格 192×208）。

本项目实现（`src/pet/00-parse.cjs` 等）均为独立编写的代码，不是上游源码的拷贝。仓库内与上游有关的文件只有 `tests/fixtures/pet-gallery/` 下的小体积**纯文本**测试夹具（不进任何分发包）：`install-command.mjs`、`install-pet-remote.mjs`、`codex-pet-contract-v2.md` 与从全量索引抽出的 `install-manifest.excerpt.json`；逐文件的来源与指纹见同目录 `MANIFEST.json`。

**画廊的宠物素材（图集）及其逐宠物 manifest 为 CC BY-NC 4.0，本仓库不分发、不入库任何素材或 manifest**：用户经安装命令自行从画廊下载到本机库，素材许可以画廊页面标注为准。petdex 的安装脚本与 openai/skills 的合同文档未标注许可，原文同样不入库，测试改用本仓库自写的合成样本（只保留字段名、文件名与 URL 形态等事实）。上游许可文本（MIT）：

```
MIT License

Copyright (c) 2026 Lingxiaotian

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Fastfetch（可选硬件传感器组件，MIT；Windows 官方包内嵌 PawnIO.Modules，LGPL-2.1-or-later）

本插件「资源监控与性能优化中心」的可选硬件传感器增强功能（`fastfetch-manager.cjs`，规格见 `specs/fastfetch-sensor-enhancement.md`）允许 macOS 15+ 与 Windows x64 / ARM64（Windows 11 on ARM）用户在设置面板中按需安装上游 [fastfetch-cli/fastfetch](https://github.com/fastfetch-cli/fastfetch) 的固定官方发行版，用于采集本机 CPU / GPU 温度。

- **本插件不分发任何二进制或驱动**：插件包与 Release ZIP 中不含 `fastfetch`、`fastfetch.exe` 或任何驱动文件；只有在用户显式点击安装并确认后，才由用户本机直接从上游官方 GitHub Release 下载固定版本并校验 SHA256，同时随运行文件保留上游 `LICENSE`。
- **Fastfetch 上游许可（MIT）**：Fastfetch 以 MIT 许可发布（Copyright (c) 2021-2026 Linus Dierheimer & Carter Li，完整许可文本随官方发行包 `LICENSE` 提供并保留在 `<runtimeDir>/tools/fastfetch/versions/<version>-<assetId>/LICENSE`）。
- **Windows 官方包内嵌 PawnIO.Modules 披露（LGPL-2.1-or-later）**：上游 Windows 官方 `fastfetch.exe` 静态内嵌了 [namazso/PawnIO.Modules](https://github.com/namazso/PawnIO.Modules) 的 `IntelMSR.bin`（LGPL-2.1-or-later），用于在已安装 PawnIO 驱动的环境中读取部分 Intel 传感器。本插件**不分发、不下载、不安装** PawnIO 驱动，也不提权运行；在 Windows 管理员（elevated）宿主下自动切换为仅采 GPU 配置以避免触发已存在的 PawnIO 设备。

## zcode-token-usage-statusbar

Copyright (c) 2026 xhwx —— 本项目自身的 MIT 许可文本见仓库根 [LICENSE](LICENSE)，保持不变。

## 智谱娘 · 小谱（内置像素宠物素材，随插件分发；无许可证文件）

自 v558（2026-12-03）起，本插件内置像素宠物素材「智谱娘 · 小谱」（Codex 宠物图集 V2：`pet.json` + `spritesheet.webp`，1536×2288，18,478 字节）：以原生字节内嵌于主进程热模块 `pet-library.cjs`（`src/pet/07-builtin-asset.cjs`，旧版解包器只放行 `.py/.cjs/.js` 顶层文件，内嵌是不放宽分发契约的唯一形态）。源包 SHA-256 `0f2aaf9bbf696ccadc789af03dd6e076c2d52330aa1dae663789ccca4e5dbac9`（与开发包 assets/glm-girl-v2.zip 逐字节一致）。服务端落库前校验三层指纹并钉死为构建期常量：整包 `0f2aaf9b…`、`pet.json` `f3a37ca8…`（234 B）、`spritesheet.webp` `4af10adf…`（18,894 B）。任意一层不符即拒绝落库：

- **来源**：维护者提供的粉丝二创像素素材，其 `pet.json` 自述为 "A fan-made pixel fox companion inspired by the supplied GLM character references"（受智谱 GLM 角色设定启发的同人创作）。**该素材无许可证文件**，角色归属与衍生授权未获权利方书面确认。
- **授权决定**：仓库维护者（ByteRax）于 2026-12-03 在知悉上述状态后明确决定以现状随本项目公开分发，并由其承担相应责任。如你是权利人并反对该分发，请提 issue 联系移除，我们会尽快处理。
- **维护者说明（2026-12-03 追加）**：该素材为维护者本人的二创作品，维护者确认其拥有该二创及其衍生分发所需的授权；Pet 3.0 的扩展动画帧由 `scripts/build_pet_anim_ext.py` 基于该素材程序化派生（同一角色、同调色板、同脚底锚点 + 原创逐像素道具）并同样内嵌分发（`src/pet/15-anim-ext-asset.cjs`）。逐帧联系表是维护者本地的 QA 产物、不随仓库分发；对内嵌字节的复跑入口是 `python3 -B -m unittest tests.test_pet_atlas_qa`，派生脚本的重生成一致性由 `python3 scripts/build_pet_anim_ext.py --check` 守护。
- **交付形态**：默认**不启用**。首次启动时按内容指纹幂等落入本机宠物库（`~/.zcode/zusage-pets/`），需用户在 ⚙ → 像素伙伴 → 我的宠物 中手动「一键启用」；用户主动移除后记录于 `builtin-state.json`，不再重播。卸载插件不删除已落库素材。

## PC2005-cloud/dsh-pet（智能伙伴 3.0 的纯逻辑与交互概念参考，MIT）

「智能伙伴」（现智能伙伴 PC4，契约见 `specs/pc4-*.md` 与 [docs/rules/smart-pet.md](docs/rules/smart-pet.md)）在 2026-12-03 参考了用户本地只读副本中的 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)（来源提交 `bea9f734`，MIT）：

- 统一物理（`src/overlay/05-pet-physics-core.js`）：弹簧跟随、甩抛、弹弓、伙伴碰撞与挤压缩放的**概念与量纲**；
- 行为状态机（PC4 起为 `src/overlay/05-pet-companion-core.js`，V1 时代的行为分片已重建）与环境/聊天服务的同意门与预算思路（`src/pet/12-env-service.cjs`、`src/pet/13-chat-service.cjs`）：纯逻辑基线。

上述内容在本项目中均为独立编写的代码，不是上游源码的拷贝；物理参数按本项目舞台实测量纲重新标定。**未移植、也未随本项目分发**：该项目的任何 WebM、音频与品牌美术素材、独立桌宠窗口与第二套 Electron 进程链、明文 HTTP 定位与第三方接口首选等做法。上游许可文本（MIT）：

```
MIT License

Copyright (c) 2026 PC2005-cloud

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## eacape/zcode-jin10-plugins 与 ZhuLinsen/daily_stock_analysis（市场行情中心的参考实现，均为 MIT）

本插件「市场行情中心」（`market-engine.cjs`，规格见 `specs/market-center.md` 与 `specs/market-data-contract.md`）在实现时参考了下面两个开源项目，并在本仓按零 npm 依赖重写（没有复制任何文件，也没有引入它们的依赖）：

- [eacape/zcode-jin10-plugins](https://github.com/eacape/zcode-jin10-plugins)（`jin10-market`，MIT，Copyright (c) 2026 yong；参考提交 `c8e2f0bd`）：品种代码表、各数据源的字段顺序与坑点说明、金十 MCP 服务的上游语义、原生扩展视图的挂载写法。该项目的 LICENSE 另附数据版权声明：行情数据版权归金十数据所有，插件只是其 MCP 服务的客户端，不包含也不再次分发金十的任何数据——本插件同样遵循这一边界。
- [ZhuLinsen/daily_stock_analysis](https://github.com/ZhuLinsen/daily_stock_analysis)（MIT，Copyright (c) 2026 ZhuLinsen；参考提交 `603c6efd`）：`data_provider/realtime_types.py` 的三态熔断骨架（键在本仓扩展为「数据源 × 能力 × 市场 × 凭据档」）、`data_provider/base.py` 的代码归一化思路、「缺失字段不伪造 0」的原则、`data_provider/tencent_fetcher.py` 里成交量单位的说明。

两个项目的 MIT 许可文本如下（两条版权声明各自对应其项目）：

```
MIT License

Copyright (c) 2026 yong
Copyright (c) 2026 ZhuLinsen

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

**代码许可不等于数据权利。** 上面两个项目以 MIT 许可的是它们的代码；腾讯、新浪、东方财富、金十各自的行情与资讯数据，其使用权以各数据源的条款为准。本插件对四个候选数据源的准入记录在 `specs/market-data-contract.md` §6，当前全部为 BLOCKED：登记表改成 APPROVED 之前，模块不会向任何数据源发请求。

## PixiJS v8.23.0（vendored 2D GPU 渲染引擎，MIT）

本插件的主题渲染层（`src/theme-engine/`，构建为 `pixi@8.23.0` 等签名主题包）内嵌了固定版本 [PixiJS](https://github.com/pixijs/pixijs) `v8.23.0`（来源 `https://registry.npmjs.org/pixi.js/-/pixi.js-8.23.0.tgz`，产物 SHA-256 见 `src/theme-engine/vendor/pixi.js/8.23.0/SHA256SUMS`；上游 tarball 的导入时 SHA-512 溯源见同目录 `SHA512SUMS`），仅使用其 WebGL2 2D 渲染核心，运行期零 CDN、零联网，WebGL 不可用时自动降级为原生 Canvas2D。**分发形态**：PixiJS 不在主插件包内，随 `pixi` 签名主题包按需下载分发到本地数据目录（隔离世界执行）；包内 IIFE 顶部逐字内嵌上方的 MIT 许可文本（构建器 `scripts/theme_pkg.py` 从 vendored `LICENSE` 读取嵌入，`tests/test_theme_pkg.py` 守护）。

```
The MIT License

Copyright (c) 2013-2023 Mathew Groves, Chad Engler
```

## acorn 8.14.1（构建验证器内嵌解析器，MIT）

`scripts/vendor/acorn/acorn.js` 是 [acorn](https://github.com/acornjs/acorn) 8.14.1 的原样分发包（SHA-256 `1a2ecc215e880c7db77add51deca05b9b323d63a650ae0534298352913b202b5`，LICENSE 同目录原样保留）。它只在开发/发布工具链里被 `scripts/verify_js_transform.cjs` 加载，用于对「去注释转换」做独立 AST/Token/注释域验证；不进插件包与 Release ZIP 的文件集白名单，不在任何运行时路径上，运行时零新增依赖。

```
MIT License

Copyright (C) 2012-2022 by various contributors (see AUTHORS)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## zeyu-snowtale/SnowTale（SnowTale 冬日物语主题算法与视觉参考，MIT）

本插件的 SnowTale 主题（`src/theme-pack/snowtale/` 的雪场景包源码——含 10-snow-physics、11-render 等分片，渲染层见 `src/theme-engine/`）参考并移植了 [zeyu-snowtale/SnowTale](https://github.com/zeyu-snowtale/SnowTale)（提交 `55524ebb2b6dee7c82551109753477957b56e139`）的三层景深雪花纹理、高度场积雪松弛、雪球与三球雪人、六种桌面伙伴几何与行为状态机、降落伞、雪球大炮、四种主题铲雪车、挂礼成长圣诞树、盲盒小奖品以及驯鹿雪橇算法。不包含上游音乐或外部媒体文件。

- 与实现保持一致（2026-12-16 校正）：上游的「呼吸圣诞彩灯串」未随本插件分发——该功能已按产品决定自主题引擎移除，不再列入移植范围；本清单早前版本对该功能的提及作废。
- **分发形态**：SnowTale 不在主插件包内（`overlay.js` 不含雪场景字节），随 `snowtale` 签名主题包按需下载分发到本地数据目录（隔离世界执行）；包内源文件头部内嵌上方 MIT 许可文本与提交钉（由构建器 `scripts/theme_pkg.py` 拼包并守护）。

```
MIT License

Copyright (c) 2026 Shi Yike
Copyright (c) 2026 SnowTale Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## yetone/magpie（套餐额度适配参考，MIT）

套餐额度链 `src/quota/03-adapters-plan.cjs` 有三处适配按 [yetone/magpie](https://github.com/yetone/magpie) 的对应实现转写了端点、字段形状与判定规则；代码为本项目独立编写的 JavaScript，不分发其源码或二进制：

- GLM Coding Plan 团队套餐的鉴权与配额配方（团队套餐适配器，对应上游 `internal/provider/zcode_team.go`）；
- Kimi Code 订阅 `/usages` 的窗口解析（Kimi 适配器，对应上游 `internal/provider/planquota.go` 的 `readKimiCode`）：`limits[]` 计数窗按跨度分类、`usages` 占比窗、`usage` 全周 allowance 三来源；2026-12-27 对照上游提交 `06a40ee562fad692e856d39d107be828ebb66c12` 移植「`usages` 有可读占比窗却未点名 `limit_7d` 的套餐不出周窗」，2026-12-28 续移植同一提交里的「占比恒为 0 且与同键计数窗重置时刻一致时改取计数」；
- 千问 AI 平台 Token Plan 的设备码登录与用量读法（千问适配器，对应上游 `internal/provider/qianwen_plan.go`、`alibaba_usage.go`）。

上游许可文本（MIT）：

```
Copyright (c) 2026 yetone

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
