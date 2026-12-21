<div align="center">

# ZCodeBox 客户端增强套件

**模型速度、token 用量、上下文与套餐额度，一眼看到。**

[![LINUX DO](https://img.shields.io/badge/Community-LINUX%20DO-0064e0?style=flat-square)](https://linux.do/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Windows](https://img.shields.io/badge/-Windows-0078D6?logo=data:image/svg%2Bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PHBhdGggZmlsbD0iI2ZmZmZmZiIgZD0iTTAsMEgxMS4zNzdWMTEuMzcySDBaTTEyLjYyMywwSDI0VjExLjM3MkgxMi42MjNaTTAsMTIuNjIzSDExLjM3N1YyNEgwWm0xMi42MjMsMEgyNFYyNEgxMi42MjMiLz48L3N2Zz4%3D)](https://github.com/ByteRax/zcode-token-usage-statusbar) [![macOS](https://img.shields.io/badge/-macOS-000000?logo=apple&logoColor=white)](https://github.com/ByteRax/zcode-token-usage-statusbar) [![Linux](https://img.shields.io/badge/-Linux-FCC624?logo=linux&logoColor=black)](https://github.com/ByteRax/zcode-token-usage-statusbar)
[![QQ 群](https://img.shields.io/badge/QQ-129554306-12B7F5?logo=qq&logoColor=white)](https://qm.qq.com/q/l43Xj8P7mE) [![微信](https://img.shields.io/badge/%E5%BE%AE%E4%BF%A1-ByteRax-07C160?logo=wechat&logoColor=white)](#-交流与反馈)

给 [ZCode](https://zcode.z.ai) 桌面版用的第三方增强插件，把模型速度、Token 用量、上下文占用、套餐额度和常用小工具直接放到界面上（市场原名 **ZCode Token Usage Statusbar**）。

A community toolkit for ZCode desktop: generation speed, token usage, context tracking and UI enhancements.

简体中文 · [English](README.en.md)

![ZCodeBox 速度状态栏宣传图](docs/promo/promo.webp)

宣传图取自 ZCode 桌面实拍。实际界面随版本和配置变化。

</div>

## 快速开始

### 你需要准备什么

- **ZCode 桌面版**：支持 Windows 和 macOS（Linux 已做基础适配，未逐一测试所有发行版）。
- **Python 3.8+**：系统自带或自行安装即可，**不需要装任何第三方库**，也不用单独装 Node.js。
- **可选 MCP 查询**：`token_usage` 工具需要 **ZCode 3.19.0+**；更老版本依然可以使用状态条、`/usage` 命令和终端查询。
- **上下文洞察**：需要 **ZCode 4.0+**。

### 安装方法

本项目通过独立的用户级全局技能 `zcode-statusbar-install`（安装到 `~/.zcode/skills/zcode-statusbar-install/`，Windows 为 `%USERPROFILE%\.zcode\skills\zcode-statusbar-install\`）完成安装与维护：它会先做 SHA256 自校验，再按官方安装器契约完成本机插件的安装、更新、修复、诊断或卸载，失败时原样转述并停止，不会自动重启 ZCode。

复制下面这段话，直接发给 ZCode 即可安装技能并自动安装或更新插件：

```text
请安装或更新用户级技能 zcode-statusbar-install：从 ByteRax/zcode-token-usage-statusbar 的正式 Release 获取 zcode-statusbar-install-skill.zip、skill-bootstrap.py 与 zcode-statusbar-install-skill.manifest.json，按 docs/SKILL-INSTALL.md 核对版本与 SHA256，先校验再安装到 ~/.zcode/skills/；确认技能可用后，让它帮我安装或更新本机 ZCode 用量状态栏插件，按实际安装器输出核验，不要自动重启 ZCode，不要跳过错误。
```

如果本机已经装好 `zcode-statusbar-install` 技能，后续直接发送这句即可：

```text
请使用 zcode-statusbar-install 技能帮我安装或更新本机 ZCode 用量状态栏插件，按实际安装器输出核验，不要自动重启 ZCode，不要跳过错误。
```

> **提示**：
> - 国内镜像（GitCode）需要本机装有 [Git](https://git-scm.com/downloads)。
> - 安装状态条会修改 ZCode 程序文件（`app.asar`），请确认信任本项目。**首次安装后必须完全退出 ZCode**（从菜单或托盘退出，只关窗口不算）再重开，才能看到状态条。
> - 离线校验安装步骤、安全边界与命令行明细见[独立安装维护技能指引](docs/SKILL-INSTALL.md)与[用户指南](docs/user-guide.md#独立安装维护技能)。

装完重启后如果没看到状态条，新开一个会话输入 `/zusage-doctor` 做只读体检，按提示修复即可；需要让 ZCode 帮忙排查时，可发送：

```text
请排查 https://github.com/ByteRax/zcode-token-usage-statusbar 插件的状态条或工具栏 chip 未显示的原因，先检查插件启用状态、安装结果、实际加载路径及相关开关。修改客户端文件前先征求我确认；需要反馈时，整理脱敏后的复现步骤与诊断摘要，待我确认后再提交到 https://github.com/ByteRax/zcode-token-usage-statusbar/issues，不要上传凭据或完整本地日志。
```

### 移动端远程控制页面

在打开远控页面的浏览器中，用 Tampermonkey 等脚本管理器[安装正式版油猴脚本](https://github.com/ByteRax/zcode-token-usage-statusbar/releases/latest/download/zusage-mobile.user.js)。在桌面状态栏的 **⚙ → 维护 → 移动端远程控制** 开启「推送状态栏数据到远控页」（默认关闭）。同一分区也可复制「正式版脚本链接」。随后开启 ZCode 自带的「移动端远程控制」，打开 `https://zcode.z.ai/remote/`。

脚本链接指向最新正式 Release 的资产，随桌面插件发版一起更新。请搭配支持同一中继协议的桌面插件。桌面正式渠道的功能可用性以对应 Release 说明为准。安装、数据范围与排障见[移动端远程控制页面指南](docs/user-guide.md#移动端远程控制页面)。从旧版本升级：旧脚本的更新地址已失效，请在脚本管理器里删除旧脚本后从上面的链接重新安装一次。

### 故障排查与自动修复以及卸载说明

ZCode 每次官方升级后，状态条可能会暂时消失。保持插件启用，**新开或恢复一个会话**就会自动修复，按提示完全退出重开即可。

- **Mac 上 ZCode 升不上去**：多见于被旧版本状态条重签过的 ZCode（现版本已不重签）。从 [ZCode 官网](https://zcode.z.ai) 下载最新版手动安装一次即可恢复，见[Mac 上手动升级 ZCode](docs/user-guide.md#mac-上手动升级-zcode)。
- **手动修复 / 重装**：新开会话输入 `/install-overlay`。
- **只读体检**：新开会话输入 `/zusage-doctor`，它会列出问题和修法，不改任何文件。
- **彻底卸载**：① 在 ⚙ 关闭自动更新 → ② 对话中运行 `/uninstall-overlay` → ③ 在 **设置 → 插件 → 已安装** 卸载本插件 → ④ 完全退出并重开 ZCode（清理残留见[彻底卸载指南](docs/user-guide.md#彻底卸载)）。

更多文档：[安装指南](docs/user-guide.md#插件安装) · [更新与升级细节](docs/user-guide.md#更新与客户端升级) · [功能图示](docs/features.md) · [额度支持矩阵](docs/quota-support-audit.md) · [实现原理与数据口径](docs/design-notes.md) · [开发与发布](docs/maintaining.md) · [测试说明](tests/README.md)

---

## 功能一览

点击缩略图可查看原图。标有「演示」的截图使用示例数据。

| 功能名称                   | 核心效果                                                                                                                                      | 截图示意 |
|----------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------|---|
| **生成速度与历史趋势 V3**  | 跟着当前窗口和分栏走，显示思考/工具计时与输出速度；鼠标悬停可按 4 种范围 × 5 种时间筛选多模型均速、占比、日历热力图和柱状趋势（支持月份翻页） | <a href="docs/promo/features/live/status-bar.webp"><img src="docs/promo/features/live/status-bar.webp" width="224" alt="生成速度与历史趋势 V3"></a> |
| **三套状态栏样式与布局**   | 支持「默认（输入框内嵌）/ 药丸（悬浮胶囊）/ 精简（速度移入工具行）」三套样式与均分/居左/居右对齐；支持拖拽排序和低优先级自动折叠进 `···` 菜单；药丸样式可经「输入框药丸布局」以独立胶囊形态并入输入卡顶部的原生状态胶囊行，与系统胶囊肩并肩——「ZCode 原生胶囊」锚决定排它前后、✂ 可插自定义分界线，窄窗按优先级自动折叠让位 | <a href="docs/promo/features/live/pill-bar.webp"><img src="docs/promo/features/live/pill-bar.webp" width="224" alt="三套状态栏样式与布局"></a> |
| **本轮与会话累计明细**     | 分别统计当前提问和整个对话的 Token 总量、输入/输出、缓存命中率、请求次数、平均首字延迟与各模型拆分明细（悬停模型表可按列排序）；多窗口、多分栏和划词侧栏各自独立不串数据  | <a href="docs/promo/features/live/session.webp"><img src="docs/promo/features/live/session.webp" width="224" alt="本轮与会话累计明细"></a> |
| **项目累计与跨项目对比**   | 按工作区目录汇总跨会话的 Token 消耗、请求轮数、累计请求耗时、平均速度和各模型费用明细（悬停模型表与项目明细表可按列排序）；右上角可一键切到「全部项目」横向对比各项目历史消耗           | <a href="docs/promo/features/live/project.webp"><img src="docs/promo/features/live/project.webp" width="224" alt="项目累计与跨项目对比"></a> |
| **统计详情中心**         | 四张统计卡标题右侧有图标按钮（悬停提示「统计详情」），点开一个面板：总览、逐条请求、模型排行、会话排行、项目排行、费用分项、趋势七个页签，可翻页、搜索、按列排序、限定今天或最近 7/30/90 天或自定义范围（最长一年）；趋势页签在今日 / 本会话 / 当前项目 / 全部项目范围可用（范围 ≤48 小时按小时分桶、更长按本地自然日分桶，范围恰为今日当地自然日时附与昨日同一钟点的对比），总览可点「计算分布」算速度 / 首字延迟 / 耗时的 P50 / P95，除总览外的页签页脚可一键导出当前已加载行的 CSV / JSON（本机生成、不上传，超过 5000 行只导前 5000 行并在界面上提示截断，文件内不注明）；卡片排版有 紧凑 / 标准 / 详细 三档密度可在 ⚙ 调整；远程会话不支持，旧版主进程需完全重启后可用           |  |
| **工具调用与错误监控**     | 统计当前会话的工具调用总次数，出错时亮起红色错误徽标；鼠标悬停可看 Bash、Edit、Read、Agent 等每个工具的调用次数、累计耗时和错误数             | <a href="docs/promo/features/live/tools.webp"><img src="docs/promo/features/live/tools.webp" width="224" alt="工具调用与错误监控"></a> |
| **回答末尾的速率行**       | 每轮回答结束后，在末尾附上一行小字：模型名、输出速度、首字等待、输出字数、耗时、峰值速度与预估费用（子智能体窗格也会显示，远端会话除外）       | <a href="docs/promo/features/live/reply-rate.webp"><img src="docs/promo/features/live/reply-rate.webp" width="224" alt="回答末尾的速率行"></a> |
| **Git 状态**               | 一眼看当前分支、有没有未推送/未拉取的提交、改了多少文件和行数；支持多仓库子目录汇总，也支持 Worktree 会话。只读本地仓库，不改代码             | <a href="docs/promo/features/live/git.webp"><img src="docs/promo/features/live/git.webp" width="224" alt="Git 状态"></a> |
| **系统状态**               | 状态条第八格（默认关闭，可在 ⚙ 开启）：看本机 CPU、内存和磁盘剩余空间，快满时变色提醒；仅监控运行 ZCode 的本机                                | <a href="docs/promo/features/live/system.webp"><img src="docs/promo/features/live/system.webp" width="224" alt="系统状态"></a> |
| **套餐额度与多源凭据**     | 在上下文按钮左边显示账号套餐已用比例、重置时间或余额，可切换看剩余比例；状态栏可同时看多个来源（在「状态栏项目排序与优先级」里打开「套餐额度」行的开关，行下勾选要显示的供应商、可排序——只显示勾选的（没勾的不显示，一个不勾时兜底显当前套餐），最多 16 个，同名账号以 GL1、GL2 区分；工具栏 / 浮窗只显示当前套餐，见[多来源额度监控](docs/user-guide.md#多来源额度监控)）。支持 GLM、Start Plan、千问、DeepSeek、OpenCode Go、R4 Coder、StepFun 等。未经真实账号实测的源带「实验性」徽标；MiniMax / Kimi / CommandCode / 千问 / Ollama Cloud 仅填 key 不自动激活，需在 ⚙ 面板打开该源；某源连续查询失败会暂停它的自动查询并可「立即重试」（见[用户指南](docs/user-guide.md#配置)） | <a href="docs/promo/features/live/quota.webp"><img src="docs/promo/features/live/quota.webp" width="224" alt="套餐额度与多源凭据"></a> |
| **重置卡徽标**             | 显示登录账号可用的额度重置卡张数和到期倒计时；悬停可看每张卡到期时间、近 7 天过期记录和上次重置时间（纯 API Key 与团队套餐不可用）             | <a href="docs/promo/features/live/reset-card.webp"><img src="docs/promo/features/live/reset-card.webp" width="224" alt="重置卡徽标"></a> |
| **账号管家（默认关闭）** | 把每个登录过的 ZCode 账号存成本地快照，确认后一键切换（自动重启 ZCode）并回滚；顶栏胶囊与 ⚙ 分区并排看各账号的套餐额度、重置卡与近 7 日用量（[指南](docs/user-guide.md#账号管家)） | — |
| **模型选择器峰谷倍率徽标** | 在 GLM Coding Plan 模型列表右侧直接标出当前时段消耗倍率（如 `0.67×` / `2.00×`），悬停可看高峰（工作日 14:00–18:00）与非高峰双档倍率           | <a href="docs/promo/features/peak-factor.webp"><img src="docs/promo/features/peak-factor.webp" width="224" alt="模型选择器峰谷倍率徽标"></a><br><sub>演示</sub> |
| **拉取模型列表与探测**     | 在自定义供应商和套餐源里一键拉取模型列表；支持自动测试连通性与思考档位，顺手补齐上下文窗口和输出上限（测试会发最小请求，可能消耗少量额度）     | <a href="docs/promo/features/model-pull.webp"><img src="docs/promo/features/model-pull.webp" width="224" alt="拉取模型列表与探测"></a><br><sub>演示</sub> |
| **增强提示词与历史记录**   | 模型按钮左边的 ✦ 按钮：点一下把草稿润色改写，悬停可查看最近增强历史（含原始/增强文本对照、耗时与 Token 消耗），也可指定专门的润色模型；可选开启「会话上下文」：打开即授权当前及备用增强供应商，点击时随请求携带当前会话最近几轮已完成的用户/助手正式正文，让模型理解「按刚才说的」这类指代（见[用户指南](docs/user-guide.md#提示词增强会话上下文)）          | <a href="docs/promo/features/live/prompt-enhance.webp"><img src="docs/promo/features/live/prompt-enhance.webp" width="224" alt="增强提示词与历史记录"></a> |
| **预估费用**               | 鼠标悬停本轮、会话、项目、今日或子代理用量，按公开官方价格估算花了多少钱，支持美元（`$`）和人民币（`¥`）切换；仅供参考，不是真实账单           | <a href="docs/promo/features/estimated-cost.webp"><img src="docs/promo/features/estimated-cost.webp" width="224" alt="预估费用"></a><br><sub>演示</sub> |
| **上下文洞察与上下文组成** | ZCode 4.0+：左侧查看跨会话 Token、预估费用、模型和错误趋势；右侧查看当前会话的上下文构成、逐轮消息与压缩记录，也可用 `/context` 查询。移植自 [dsh-context](https://github.com/bowenliang123/dsh-context) | <a href="docs/promo/features/live/context-insights.webp"><img src="docs/promo/features/live/context-insights.webp" width="224" alt="上下文洞察面板"></a> |
| **上下文按钮增强**         | 给原生上下文按钮加上进度圆环、变色预警和百分比；不占状态条格子                                                                                | <a href="docs/promo/features/live/context-ring.webp"><img src="docs/promo/features/live/context-ring.webp" width="80" alt="上下文按钮增强"></a> |
| **上下文构成明细**         | 悬停「上下文容量」弹层时，在每一项旁边显示估算 Token 数；鼠标放上去能看大白话解释、对应文件位置和省空间建议（可在 ⚙ 关闭）                     | <a href="docs/promo/features/live/context-breakdown.webp"><img src="docs/promo/features/live/context-breakdown.webp" width="224" alt="上下文构成明细"></a> |
| **一键压缩与分隔线统计**   | 在上下文面板点确认，直接给当前会话发 `/compact` 压缩记忆且不碰输入框草稿；时间线「上下文已压缩」分隔线下方还会标注压缩前后水位变化与耗时       | <a href="docs/promo/features/live/compact.webp"><img src="docs/promo/features/live/compact.webp" width="224" alt="一键压缩与分隔线统计"></a> |
| **调整自动压缩上下文比例** | 在 ⚙ → 通用里自定义什么时候自动压缩（30%–99% 或直接填 Token 数，如 `100k`），留空则按官方默认。仅支持受支持的内置引擎，首次开启需重开或新会话  | <a href="docs/promo/features/live/auto-compact.webp"><img src="docs/promo/features/live/auto-compact.webp" width="224" alt="调整自动压缩上下文比例"></a> |
| **项目快捷打开与完整路径** | 在本地项目右键或「…」菜单里加入「在 Finder / 文件资源管理器中打开」；在「编辑项目」弹窗里完整显示文件夹路径，点一下就能打开目录               | <a href="docs/promo/features/project-folder.webp"><img src="docs/promo/features/project-folder.webp" width="224" alt="项目快捷打开与完整路径"></a><br><sub>演示</sub> |
| **项目自定义图标** | 给本地项目设置 Emoji 或内置 Lucide 图标（数百个精选、中英文搜索、一键恢复默认）：侧栏、编辑项目弹窗、Composer 项目菜单与设置页项目管理同步显示；右键 /「…」菜单直达，⚙ → 通用可整体关闭（不删已保存设置）。首次启用需完全退出并重启 ZCode | ⚙ → 通用<br>右键菜单入口 |
| **搜索弹框加宽**           | 把命令中心等搜索弹窗放宽加高，长文件名和长标题不用左右滚动就能看全                                                                            | <a href="docs/promo/features/search.webp"><img src="docs/promo/features/search.webp" width="224" alt="搜索弹框加宽"></a><br><sub>演示</sub> |
| **状态轮播**               | 默认关闭；开启后，AI 思考和生成时会在加载行轮播有趣短语（内置默认词包与日程排程，支持自定义词包），并附上工作耗时和估算速度                   | <a href="docs/promo/features/live/rotator.webp"><img src="docs/promo/features/live/rotator.webp" width="224" alt="状态轮播"></a> |
| **像素伙伴（Pixel Mascot）** | 在输入卡片顶缘陪伴的可交互像素宠物：支持 **双宠经典 / 四宠同台 / 四宠+三蟹 / 五宠+三蟹 / 全员休息（新用户默认仅开启 GLM 小智）**（GLM 小智、Claude 蟹、Gemini 猫、GPT 白龙、DeepSeek 蓝鲸、迷你小蟹角）；Claude 蟹与迷你小蟹角搭载源自 [agy-claude-style](https://github.com/0DNANCY/agy-claude-style) 的 **19 套双层精灵图动画**，支持轻戳左右、4 连击挠痒痒、60s 打盹、随机彩蛋、全高度拖拽与菜单弹出自动礼貌避让；另支持**宠物素材库**（粘贴 Awesome Codex Pet / Petdex 安装命令在线解析安装或导入本地 ZIP，不执行命令，逐项校验后存放在本机 `~/.zcode/zusage-pets/`；支持 V1/V2 图集、悬停打招呼、拖拽方向动画、16 向环视、缩放与窗口内自由停放；仓库不含任何第三方或同人素材，首次启用需完全重启 ZCode，见[宠物素材库指南](docs/user-guide.md#宠物素材库)）；**智能伙伴**（四区设置：伙伴 / 陪伴 / 环境 / 实验室；陪伴行为含工作五档状态标签、闲聊、四项关怀、梗授权、免打扰与睡眠梦话，弹簧拖拽/弹弓/碰撞物理、额度情绪、本地恒可用的聊天与显式发送的 AI 聊天、单城市授权天气（Open-Meteo）、默认关闭的系统通知与任务文本授权，见[智能伙伴指南](docs/user-guide.md#智能伙伴陪伴行为聊天天气与通知)） | ⚙ → 像素伙伴 |
| **SSH / WSL 远端会话**     | 连远程服务器或 WSL 时，也能独立查询和显示远端的用量统计（需先按[远程会话指南](docs/user-guide.md#远程会话)在远端放好查询脚本）               | <a href="docs/promo/features/ssh.webp"><img src="docs/promo/features/ssh.webp" width="224" alt="SSH / WSL 远端会话"></a><br><sub>演示</sub> |
| **移动端远程控制页面**     | 通过油猴脚本，在移动端远程控制页面复用桌面状态栏、悬停卡和设置面板，支持本地及 WSL/SSH 会话（见[移动端远程控制页面指南](docs/user-guide.md#移动端远程控制页面)）             | <a href="docs/promo/features/live/web-remote.webp"><img src="docs/promo/features/live/web-remote.webp" width="224" alt="移动端远程控制页面"></a><br><sub>桌面设置入口</sub> |
| **子智能体与工作流明细**   | 独立统计后台子智能体与动态工作流卡片的消耗；展开面板查看各子任务的模型、状态、速度和费用，会话流 Agent 行内也会显示对应子任务速率             | <a href="docs/promo/features/live/subagents.webp"><img src="docs/promo/features/live/subagents.webp" width="224" alt="子智能体与工作流明细"></a> |
| **自动更新、日志与体检**   | 支持 GitHub / GitCode 双渠道更新、在线查看版本更新日志、本地热修保护、待重启红点提醒与一键重启 ZCode；输入 `/zusage-doctor` 可做只读环境体检   | <a href="docs/promo/features/live/update-notes.webp"><img src="docs/promo/features/live/update-notes.webp" width="224" alt="自动更新、日志与体检"></a> |
| **用量查询**               | 除了看状态条，还能在对话里发 `/usage today`、在终端跑 `python3 zusage.py days 7`，或让 AI 调用 MCP 工具 `token_usage` 查历史用量             | <a href="docs/promo/features/usage-query.webp"><img src="docs/promo/features/usage-query.webp" width="224" alt="用量查询"></a><br><sub>演示</sub> |

点击状态条右侧的 **⚙ 齿轮图标**，可以切换「默认 / 药丸 / 精简」[状态条样式](docs/user-guide.md#状态条样式)、调整显示哪些格子、切换中英文、切换「万/亿」或「K/M/B」单位，以及设置悬浮卡是「悬停弹出」还是「点击打开」。

### 怎么和宠物互动？

先在 **⚙ → 像素伙伴** 选择要上场的伙伴。新用户默认开启 GLM 小智；已保存过的选择会保留。宠物出现在输入卡片顶缘，也可以在设置里的「全状态实时预览」中尝试动作。

| 互动方式 | 触发方法 | 宠物的反应 |
|---|---|---|
| 轻戳 | 单击宠物身体的左半边或右半边 | 宠物转向并作出对应的被戳反应。 |
| 挠痒痒 | 在 450 毫秒内快速连点同一只宠物 4 次 | 宠物开心地扭动；**GLM 小智专属**会出现约 12 秒的「代码星光」，**Gemini 猫专属**会出现约 12 秒的彩虹极光。 |
| 戳到生气 | 连续点击同一只宠物 6 次，相邻点击间隔小于 3 秒；不要在 450 毫秒内完成 4 连击 | 宠物短暂生气。快速 4 连击会先触发挠痒并重置计数。 |
| 拖拽与叠塔 | 按住宠物拖动；松开时把它放在另一只伙伴上方 | 宠物悬空晃动，落地后回弹；可叠到最多 5 层。抽走下层伙伴时，上面的伙伴会落回下方。 |
| 彩虹高塔 | 舞台上叠出至少 3 层，并有 Gemini 猫在场 | **Gemini 猫专属**：小紫猫披上彩虹极光。 |
| 挂机与唤醒 | 对话空闲约 60 秒；点击宠物、输入或开始新回复 | 宠物打盹；有活动时醒来。 |
| 对话陪伴 | AI 正在回复、回复完成或出现错误 | 宠物随状态表现出思考、工作、开心或慌张。持续思考或执行任务时会间隔走动或跳跃。 |
| 输入命令 | 在输入框输入 `/plan`、`/goal`、`/learn`、`/compact`、`/team`、`/swarm` 或 `/usage` | 宠物短暂切换到蓝图、目标、灯泡、整理、旗帜或音乐动作；不同角色的表现不同。 |
| 多宠彩蛋 | 至少两只伙伴同场，等待空闲随机触发 | 伙伴可能一起追激光点；**GPT 白龙专属**有机会喷火，其他伙伴会作出反应。小紫猫或牛仔迷你蟹也可能跳向附近伙伴。 |
| 切换摆件 | 开启「显示昼夜像素摆件」后，单击输入卡右侧的摆件 | 循环切换台灯、灯笼等摆件。 |
| 预览动作 | 在 ⚙ → 像素伙伴的预览区点击动作按钮 | 查看当前上场伙伴的动作；专属效果按钮会标出对应宠物。预览区也支持轻戳和拖拽。 |
| 右键菜单 | 在宠物上右键，或鼠标悬停时按 Shift+F10 / 键盘菜单键 | 打开菜单：和我聊天、说句话、查看额度、查询天气、播放动画、睡觉或醒来、暂停或恢复陪伴、设置、设为主伙伴、下场。 |
| 睡觉与聊天快捷键 | 鼠标悬停在宠物上按 S / T | S 切换睡觉（睡着后单击只唤醒）；T 打开聊天浮窗（本地聊天恒可用，AI 请求由你发起才发送）。 |

导入的第三方宠物（在 **⚙ → 像素伙伴** 的「我的宠物」中管理，与原生伙伴共用最多 16 只可见上限）还支持悬停片刻挥手打招呼、拖拽时按方向切换跑步/挥手/跳跃动作、V2 图集 16 向指针环视、50%–150% 缩放，以及切换为窗口内自由停放（完整导入方式与素材许可边界见[宠物素材库指南](docs/user-guide.md#宠物素材库)）。

智能伙伴的陪伴行为、聊天、天气与系统通知见[智能伙伴指南](docs/user-guide.md#智能伙伴陪伴行为聊天天气与通知)（首次启用或升级需完全重启 ZCode；联网、消耗模型额度与系统通知相关的能力默认全部关闭）。

## 资源监控与性能优化中心

在既有「系统状态」格（CPU / 内存 / 磁盘）之上的可选扩展：把本机资源监控扩展为「系统 / ZCode 应用 / 插件」三个范围的 11 项指标（CPU、内存、存储、网络、磁盘 I/O、GPU、温度、电池、进程、运行时间、性能），并提供顶部快速识别组件、七页签悬停详情（含动态主题的运行开销监控）、逐项设置、A/B 验收模板与本地诊断报告。入口有三处：**⚙ → 资源与性能中心** 设置分区、内嵌在窗口顶部会话标题栏的顶部组件（由该分区的「启用资源与性能中心」开关控制；与状态条里的「系统状态」格是两个独立的开关，可以同时显示）、以及对话里的 `/resource-monitor status|report|benchmark|restore` 只读命令。

默认行为与边界：

- 默认开启：总开关是「资源与性能中心」设置分区里的「启用资源与性能中心」，不需要可以在那里关掉（与状态条里的「系统状态」格是两个独立的开关）；开启后**默认仅观测**——只做只读采集与展示，9 项常规 + 4 项实验的宿主性能保护补丁全部默认关，持久诊断日志默认关，不新增遥测、不上传任何数据。
- 「系统」范围包含 ZCode 应用、应用可能包含插件，三范围**不可相加**；插件与宿主共享进程，归属不了的 CPU / 内存如实显示「不可用」，取不到的指标不显示假 0。
- 「ZCode 应用」按整棵进程树统计（主进程、渲染、GPU、Agent、MCP 与它们拉起的任务进程）；macOS 上还能看到应用自己的网络收发、物理磁盘读写与 GPU 时间占比，Linux 只有进程树的磁盘 I/O，Windows 退回仅 Electron 自身进程。
- 平台能力矩阵：macOS 已实测；Linux / Windows 按平台能力降级标注，**未逐一实机验证**。
- 本功能不预设性能收益结论；要不要开保护补丁、效果如何，请按 `/resource-monitor benchmark` 打印的 A/B 协议在同一设备上自行实测。

详细使用说明见[用户指南](docs/user-guide.md#资源与性能中心)。

## 这些数据是怎么来的

- **用量与费用**：主要从 ZCode 本地的历史记录数据库（SQLite，只读不改）读取；每次回答完成后刷新，不是逐字滚动。
- **生成速度**：回答生成中按字数变化估算，回答结束后切换为实际测算速度；更细的算法见[数据口径](docs/user-guide.md#数据如何计算)。
- **上下文与额度**：上下文占比优先跟随 ZCode 原生显示；套餐额度直接向对应服务商接口查询，不会用本地 Token 数量去反推。悬停「上下文容量」后，「剩余额度」下方有「工具调用明细」「MCP 明细」两个入口，可看额度、本机调用记录与会话分析（见[用户指南](docs/user-guide.md#套餐额度消耗明细)）；本机记录只说明这台电脑调用过什么，不等于已扣额度。

## 顺带支持 WorkBuddy（可选）

同一套查询工具也能读取 **WorkBuddy** 的本地用量，并自动在它的输入框底部注入状态条（只连客户端自带调试端口，不改任何程序文件，也不会影响原 ZCode）：

```bash
python zusage.py host                 # 检查当前宿主和数据库位置
python zusage.py --host workbuddy now # 临时查一次 WorkBuddy 用量
```

想固定用 WorkBuddy 或在客户端里直接用 `/usage`，看[宿主适配文档](docs/hosts.md#7-在-workbuddy-客户端里安装可选)。

## 隐私与安全

- **非官方插件**：本工具通过修改 ZCode 程序文件（`app.asar`）显示界面增强，卸载时只清理自己添加的部分。
- **只想用查询功能**：运行 `/uninstall-overlay` 后不再修改程序文件，插件进入 Zero-Patch 纯原生模式——上下文洞察扩展、`/usage`、MCP 工具与 `/zusage-doctor` 照常可用，进入后的第一个会话会收到一次性的运行模式说明。
- **哪些操作会联网**：本地用量查询完全在本地完成，不上传任何数据；只有查询套餐额度/重置卡（含打开额度详情，以及你手动开启的 MCP 额度快照记录）、每 12 小时同步一次公开价表与汇率、检查插件更新、使用提示词增强/模型探测（开启「携带近期会话上下文」后，该开关即表示授权当前及备用增强供应商，增强请求还会携带当前会话最近几轮已完成对话正文）、在宠物素材库主动执行在线解析安装（仅访问指定画廊域名，不执行粘贴命令、不发送凭据或安装统计，素材与本地 ZIP 导入均仅保存在 `~/.zcode/zusage-pets/`），以及你分别授权后手动发起的智能伙伴天气查询（仅 Open-Meteo 的地名与天气接口，HTTPS、不带凭据）和你主动发送的智能伙伴聊天（发给所选模型的供应商，消耗模型额度），以及你手动开启的远程会话或远控页面用量推送才会联网。各功能开关独立，可随时关闭。
- **提示词增强发送什么**：默认只发送输入框里的草稿。打开「携带近期会话上下文」即表示授权当前及备用增强供应商接收当前会话最近几轮已完成的用户/助手正式正文，不再按目的地二次确认（不读工具日志/项目文件/记忆/附件正文；远端会话与子代理窗格暂不支持；设置页测试恒只发草稿）。开关与旧版兼容授权记录存在运行目录 `config.json` 的 `enhance_context` 字段（不含密钥）；增强历史只存元数据与增强前后文本。历史会发给实际增强供应商（可能与聊天供应商不同），会增加用量与等待；本次改动支持热重载，旧 loader 或旧引导层仍需完全退出并重开 ZCode。
- **远控页面用量推送**：只有显式开启 `mobile_relay.enabled` 后，才会经 ZCode 官方中继向远控页面推送状态栏数据；该通道无端到端加密，中继服务端可读取载荷。下行包括当前远控会话标识及数值统计、所属主机的今日和项目聚合。聚合可能包含其他会话的贡献。载荷不含对话正文、工作区路径或凭据，远控页面上行仅含显示偏好与代际计数。关闭开关不影响宿主自带的远程控制消息。
- **本地调试端口**：为方便排查问题和自动测试，插件默认尝试开启本地调试端口 `9229`（仅限本机，请勿转发到公网）。如不需要，启动前设置环境变量 `ZCODE_DISABLE_FIXED_REMOTE_DEBUGGING_PORT=1` 并完全重启即可关闭。
- **凭据与密钥**：你在 ⚙ 填写的额度密钥仅保存在本地运行目录的 `quota-secrets.json`（0600 权限），不会写入日志；内置账号凭据只在内存解密使用，SSH 密码和私钥口令不会被插件读取。
- **用量 ≠ 账单**：估算费用和额度展示仅供参考，不代表实际扣费账单。

## 常见问题

**更新 ZCode 之后，状态条怎么没了？**

- 官方更新会覆盖程序文件。保持插件启用，**新开或恢复一个会话**触发自动修复，确认成功后再**完全退出重开一次 ZCode** 即可。[详细步骤 →](docs/user-guide.md#zcode-升级后状态条消失)

**数字怎么不一直跳？**

- 用量数字在每次回答完成后入库刷新，不是逐字跳动；生成过程中只有速度会按字数估算变化。

**能显示花了多少钱吗？**

- 不能当真实账单，但鼠标悬停在用量数字上可以看到按官方公开价估算的 API 费用；支持的服务商也能直接在「套餐额度」看剩余比例或余额。

[更多排查 →](docs/user-guide.md#排查)

## 💬 交流与反馈

- QQ 群：**129554306**（[点击加入](https://qm.qq.com/q/WXuISJK3ug)）
- 微信群：添加微信 **ByteRax** 邀请进群

<p>
  <img src="docs/contact/qq-group.webp" width="200" alt="QQ 群二维码" />
  &nbsp;&nbsp;
  <img src="docs/contact/wechat.webp" width="200" alt="微信二维码（ByteRax）" />
</p>

## 一起把 ZCodeBox 做得更好

欢迎修复问题、完善文档、开发扩展，或分享使用建议。感谢每一位贡献者，也感谢帮助定位问题、测试版本和支持项目的人。

<p align="center">
  <a href="https://github.com/ByteRax/zcode-token-usage-statusbar">
    <img src="https://contrib.rocks/image?repo=ByteRax/zcode-token-usage-statusbar" alt="ZCodeBox 代码贡献者头像墙" width="100%">
  </a>
</p>

## Star History

如果 ZCodeBox 对你有帮助，欢迎 [点一颗 Star](https://github.com/ByteRax/zcode-token-usage-statusbar)。

[![Star History Chart](https://api.star-history.com/svg?repos=ByteRax/zcode-token-usage-statusbar&type=Date)](https://www.star-history.com/#ByteRax/zcode-token-usage-statusbar&Date)

## 许可证与免责声明

### 开源许可

本项目已加入并致谢 [LINUX DO](https://linux.do/) 开源社区。

本项目以 [MIT License](LICENSE) 开源。

部分界面图标改编自 [Lucide](https://lucide.dev)（ISC License）。

### 致谢与第三方许可

- 本项目源自 [xhwxt/zcode-token-usage-statusbar](https://github.com/xhwxt/zcode-token-usage-statusbar)（MIT，Copyright (c) 2026 xhwx），在此致谢上游作者与社区。
- 「资源监控与性能优化中心」的性能观测与部分宿主保护策略参考了 [ck-ys/zcode-lagfix](https://github.com/ck-ys/zcode-lagfix)（MIT，Copyright (c) 2026 ck-ys）的设计，特此致谢；实现为本项目独立代码。完整上游许可文本与迁移内容清单见仓库根 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 设置面板「上游开源项目与灵感致谢」与更新区热加载提示的信息架构参考了 [RMvdesi/obsidian-prism](https://github.com/RMvdesi/obsidian-prism)（GPL-3.0-only，Copyright (c) RMvdesi）的设计，特此致谢；本项目只借鉴展示形式与措辞，独立实现，**不复制其源码、不引入其 GPL 许可义务**，也不列出该项目自身的上游名单。完整上游许可文本与借鉴范围见仓库根 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 「像素伙伴（Pixel Mascot）」中 Claude 蟹（Clawd）的 19 套双层精灵图动画、日常发呆彩蛋、全互动状态机与礼貌避让机制参考了 [0DNANCY/agy-claude-style](https://github.com/0DNANCY/agy-claude-style)，特此致谢（完整上游许可文本见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）。
- 宠物素材库的精灵图帧表、互动参数与画廊命令解析分类参考了 [bfjnbvf/kimi-code-monitor](https://github.com/bfjnbvf/kimi-code-monitor)（MIT，Copyright (c) 2026 十叶）与 [legeling/awesome-codex-pet](https://github.com/legeling/awesome-codex-pet)（MIT，Copyright (c) 2026 Lingxiaotian），均为独立重写实现，仓库与分发包不含任何画廊或同人美术素材（完整声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）。
- 智能伙伴（PC4）的统一物理（弹簧拖拽、甩抛、弹弓、碰撞）概念、行为状态机与环境/聊天服务的同意门与预算思路参考了 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)（MIT，Copyright (c) 2026 PC2005-cloud），实现为本项目独立代码，未复制其任何素材（完整上游许可文本见仓库根 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）。
- 「市场行情中心」移植自 [eacape/zcode-jin10-plugins](https://github.com/eacape/zcode-jin10-plugins)（MIT，Copyright (c) 2026 yong），在本仓按零 npm 依赖重写，未带入其依赖；行情数据版权归各数据源所有，本插件不包含也不再分发其数据（完整声明见仓库根 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）。

### 免责声明

- 本项目为**社区维护的非官方增强插件**，未获得 ZCode 官方授权或认可。ZCode 的名称、商标及官方资源归各自权利人所有。
- 本项目通过修改 `app.asar` 加载增强代码，并依赖客户端内部接口、页面 DOM 与部分引擎补丁，**不承诺兼容未来所有 ZCode 版本**；客户端更新可能使功能失效或需要适配，用于生产环境前请评估风险。
- 软件按「现状」提供，不附带明示或默示担保；完整许可与责任限制见 [MIT License](LICENSE)。
