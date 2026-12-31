<div align="center">

# ZCodeBox 客户端增强套件

**模型速度、Token 用量、上下文与套餐额度，一眼看到。**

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

- **ZCode 桌面版**：支持 Windows 和 macOS（Linux 已做基础适配，未逐一测完所有发行版）。
- **Python 3.8+**：无需第三方库，也不用单独装 Node.js。
- **版本要求**：MCP `token_usage` 需 **ZCode 3.19.0+**（更老版本仍可用状态条、`/usage` 和终端查询）；上下文洞察需 **ZCode 4.0+**。

### 安装方法

本项目通过独立用户级技能 `zcode-statusbar-install`（`~/.zcode/skills/zcode-statusbar-install/`，Windows 为 `%USERPROFILE%\.zcode\skills\zcode-statusbar-install\`）完成安装、更新、修复、诊断与卸载：先做 SHA256 自校验，失败时停止并原样报错，不会自动重启 ZCode。

复制下面这段话发给 ZCode，安装技能并自动安装或更新插件：

```text
请安装或更新用户级技能 zcode-statusbar-install：从 ByteRax/zcode-token-usage-statusbar 的正式 Release 获取 zcode-statusbar-install-skill.zip、skill-bootstrap.py 与 zcode-statusbar-install-skill.manifest.json，按 docs/SKILL-INSTALL.md 核对版本与 SHA256，先校验再安装到 ~/.zcode/skills/；确认技能可用后，让它帮我安装或更新本机 ZCode 用量状态栏插件，按实际安装器输出核验，不要自动重启 ZCode，不要跳过错误。
```

已装好该技能时，后续直接发送：

```text
请使用 zcode-statusbar-install 技能帮我安装或更新本机 ZCode 用量状态栏插件，按实际安装器输出核验，不要自动重启 ZCode，不要跳过错误。
```

> **提示**：
> - 国内镜像（GitCode）需要安装 [Git](https://git-scm.com/downloads)。
> - 安装会修改 ZCode 的 `app.asar`，请先确认信任本项目。**首次安装后须完全退出 ZCode**（菜单或托盘退出，只关窗口不算）再重开。
> - 离线校验与命令行明细见[安装维护技能指引](docs/SKILL-INSTALL.md)和[用户指南](docs/user-guide.md#独立安装维护技能)。

重启后仍未显示状态条时，新开会话运行 `/zusage-doctor` 做只读体检；也可把下面这段话发给 ZCode 排查：

```text
请排查 https://github.com/ByteRax/zcode-token-usage-statusbar 插件的状态条或工具栏 chip 未显示的原因，先检查插件启用状态、安装结果、实际加载路径及相关开关。修改客户端文件前先征求我确认；需要反馈时，整理脱敏后的复现步骤与诊断摘要，待我确认后再提交到 https://github.com/ByteRax/zcode-token-usage-statusbar/issues，不要上传凭据或完整本地日志。
```

### 移动端远程控制页面

1. 在浏览器脚本管理器（如 Tampermonkey）中[安装正式版油猴脚本](https://github.com/ByteRax/zcode-token-usage-statusbar/releases/latest/download/zusage-mobile.user.js)。
2. 在桌面端 **⚙ → 维护 → 移动端远程控制** 开启「推送状态栏数据到远控页」（默认关闭，同处可复制脚本链接）。
3. 开启 ZCode 自带的「移动端远程控制」，打开 `https://zcode.z.ai/remote/`。

脚本随正式 Release 更新，请搭配协议匹配的桌面插件使用（具体可用性以 Release 说明为准）。旧脚本的更新地址已失效，升级时请先删除旧脚本再从上面链接重装。详情与排障见[移动端远程控制页面指南](docs/user-guide.md#移动端远程控制页面)。

### 修复、排查与卸载

ZCode 官方升级后状态条可能暂时消失；保持插件启用，**新开或恢复一个会话**即可触发自动修复，再完全退出重开。

- **Mac 上 ZCode 无法升级**：旧版曾重签客户端（新版已不重签）。去 [ZCode 官网](https://zcode.z.ai) 下载最新版手动覆盖安装即可，见[Mac 上手动升级 ZCode](docs/user-guide.md#mac-上手动升级-zcode)。
- **手动修复 / 重装**：新开会话输入 `/install-overlay`。
- **只读体检**：新开会话输入 `/zusage-doctor`（不改任何文件）。
- **彻底卸载**：① 在 ⚙ 关闭自动更新 → ② 运行 `/uninstall-overlay` → ③ 在 **设置 → 插件 → 已安装** 卸载本插件 → ④ 完全退出并重开 ZCode（见[彻底卸载指南](docs/user-guide.md#彻底卸载)）。

更多文档：[安装指南](docs/user-guide.md#插件安装) · [更新与升级细节](docs/user-guide.md#更新与客户端升级) · [功能图示](docs/features.md) · [额度支持矩阵](docs/quota-support-audit.md) · [实现原理与数据口径](docs/design-notes.md) · [开发与发布](docs/maintaining.md) · [测试说明](tests/README.md)

---

## 功能一览

点击缩略图可查看原图。标有「演示」的截图使用示例数据。

| 功能名称                   | 核心效果                                                                                                                                      | 截图示意 |
|----------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------|---|
| **生成速度与历史趋势 V3**  | 按当前窗口和分栏显示思考/工具计时与输出速度；悬停可按 4 种范围 × 5 种时间筛选模型均速、占比、热力图与柱状趋势（支持翻月） | <a href="docs/promo/features/live/status-bar.webp"><img src="docs/promo/features/live/status-bar.webp" width="224" alt="生成速度与历史趋势 V3"></a> |
| **三套状态栏样式与布局**   | 支持「默认 / 药丸 / 精简」样式、三种对齐、拖拽排序与窄窗折叠进 `···`；药丸样式也可并入输入卡顶部的原生胶囊行，支持自定义顺序与 ✂ 分界线；速度格在工具等你确认时显示「待批 Xs」、提问等回答时显示「提问 Xs」、失败的一轮显示「出错」 | <a href="docs/promo/features/live/pill-bar.webp"><img src="docs/promo/features/live/pill-bar.webp" width="224" alt="三套状态栏样式与布局"></a> |
| **本轮与会话累计明细**     | 分别统计当前提问与整个对话的 Token、缓存命中率、请求数、平均首字延迟与各模型明细（可按列排序）；多窗口/分栏/划词侧栏各自独立 | <a href="docs/promo/features/live/session.webp"><img src="docs/promo/features/live/session.webp" width="224" alt="本轮与会话累计明细"></a> |
| **项目累计与跨项目对比**   | 按工作区汇总跨会话的 Token、轮数、耗时、均速与费用明细（可按列排序）；右上角可一键切到「全部项目」横向对比 | <a href="docs/promo/features/live/project.webp"><img src="docs/promo/features/live/project.webp" width="224" alt="项目累计与跨项目对比"></a> |
| **统计详情中心**         | 四张统计卡标题右侧图标可打开七页签面板（总览 / 请求 / 模型 / 会话 / 项目 / 费用 / 趋势），支持翻页、搜索、排序与自定义时间范围（最长一年）；可按需算速度/首字延迟/耗时的 P50 / P95、本机导出 CSV / JSON（上限 5000 行），并在 ⚙ 切换 紧凑 / 标准 / 详细 三档卡片密度。远程会话不支持，旧主进程需完全重启后可用 |  |
| **工具调用与错误监控**     | 统计当前会话工具调用次数，出错亮红徽标；悬停查看 Bash、Edit、Read、Agent 等工具的次数、耗时与错误数 | <a href="docs/promo/features/live/tools.webp"><img src="docs/promo/features/live/tools.webp" width="224" alt="工具调用与错误监控"></a> |
| **回答末尾的速率行**       | 每轮回答后附一行小字：模型、输出速度、首字等待、输出字数、耗时、峰值速度与预估费用（含子智能体窗格，远端除外） | <a href="docs/promo/features/live/reply-rate.webp"><img src="docs/promo/features/live/reply-rate.webp" width="224" alt="回答末尾的速率行"></a> |
| **Git 状态**               | 显示分支、未推送/未拉取提交、改动文件与行数；支持多仓库子目录汇总与 Worktree 会话，只读本地仓库 | <a href="docs/promo/features/live/git.webp"><img src="docs/promo/features/live/git.webp" width="224" alt="Git 状态"></a> |
| **系统状态**               | 状态条第八格（默认关闭）：显示本机 CPU、内存和磁盘剩余空间，快满时变色提醒；仅监控运行 ZCode 的本机 | <a href="docs/promo/features/live/system.webp"><img src="docs/promo/features/live/system.webp" width="224" alt="系统状态"></a> |
| **套餐额度与多源凭据**     | 显示套餐已用/剩余比例、重置时间或余额；状态栏可勾选排序最多 16 个来源（工具栏/浮窗只显当前套餐）。支持 GLM、Start Plan、千问、DeepSeek、OpenCode Go、R4 Coder、Magpie、StepFun 等；未实测源标「实验性」，部分源填 Key 后还需在 ⚙ 开启，连败自动暂停并可重试（[多源说明](docs/user-guide.md#多来源额度监控) · [配置](docs/user-guide.md#配置)） | <a href="docs/promo/features/live/quota.webp"><img src="docs/promo/features/live/quota.webp" width="224" alt="套餐额度与多源凭据"></a> |
| **重置卡徽标**             | 显示可用重置卡张数与到期倒计时；悬停看每张卡到期时间、近 7 天过期记录与上次重置时间（纯 API Key 与团队套餐不可用） | <a href="docs/promo/features/live/reset-card.webp"><img src="docs/promo/features/live/reset-card.webp" width="224" alt="重置卡徽标"></a> |
| **账号管家（默认关闭）** | 把登录过的 ZCode 账号存成本地快照，确认后一键切换（自动重启）并支持回滚；顶栏胶囊与 ⚙ 并排看各账号额度、重置卡与近 7 日用量（[指南](docs/user-guide.md#账号管家)） | — |
| **模型选择器峰谷倍率徽标** | 在 GLM Coding Plan 模型列表右侧标出当前倍率（如 `0.67×` / `2.00×`），悬停看高峰（工作日 14:00–18:00）与非高峰双档 | <a href="docs/promo/features/peak-factor.webp"><img src="docs/promo/features/peak-factor.webp" width="224" alt="模型选择器峰谷倍率徽标"></a><br><sub>演示</sub> |
| **拉取模型列表与探测**     | 在自定义供应商和套餐源里一键拉取模型列表；可选测试连通性与思考档位并补齐上下文/输出上限（会发最小请求，可能耗少量额度） | <a href="docs/promo/features/model-pull.webp"><img src="docs/promo/features/model-pull.webp" width="224" alt="拉取模型列表与探测"></a><br><sub>演示</sub> |
| **增强提示词与历史记录**   | 模型按钮左侧 ✦ 一键润色草稿，悬停看历史对照、耗时与 Token，可指定润色模型；可选开启「会话上下文」随请求附带近期已完成正文（[指南](docs/user-guide.md#提示词增强会话上下文)） | <a href="docs/promo/features/live/prompt-enhance.webp"><img src="docs/promo/features/live/prompt-enhance.webp" width="224" alt="增强提示词与历史记录"></a> |
| **预估费用**               | 悬停各统计格按公开官方价估算花费，支持 `$` / `¥` 切换；仅供参考，不是真实账单 | <a href="docs/promo/features/estimated-cost.webp"><img src="docs/promo/features/estimated-cost.webp" width="224" alt="预估费用"></a><br><sub>演示</sub> |
| **上下文洞察与上下文组成** | ZCode 4.0+：看跨会话 Token、费用、模型和错误趋势，以及当前会话上下文构成与压缩记录；也可用 `/context` 查询；Stats 段的「缓存骤降诊断」卡列出每一步命中率骤降与可能原因（推断），Current Context 卡显示较上一步的增减，时间线有「命中率」档。移植自 [dsh-context](https://github.com/bowenliang123/dsh-context) | <a href="docs/promo/features/live/context-insights.webp"><img src="docs/promo/features/live/context-insights.webp" width="224" alt="上下文洞察面板"></a> |
| **上下文按钮增强**         | 给原生上下文按钮加进度圆环、变色预警和百分比；不占状态条格子 | <a href="docs/promo/features/live/context-ring.webp"><img src="docs/promo/features/live/context-ring.webp" width="80" alt="上下文按钮增强"></a> |
| **上下文构成明细**         | 悬停「上下文容量」时在每项旁标估算 Token 数，悬停单行看大白话说明、对应文件和省空间建议（可在 ⚙ 关闭） | <a href="docs/promo/features/live/context-breakdown.webp"><img src="docs/promo/features/live/context-breakdown.webp" width="224" alt="上下文构成明细"></a> |
| **一键压缩与分隔线统计**   | 在上下文面板确认后直接发送 `/compact`（不碰草稿）；按每次压缩事件显示前后水位与耗时，能唯一匹配成功请求时还显示模型与输出 Token | <a href="docs/promo/features/live/compact.webp"><img src="docs/promo/features/live/compact.webp" width="224" alt="一键压缩与分隔线统计"></a> |
| **调整自动压缩上下文比例** | 在 ⚙ → 通用自定义自动压缩触发点（30%–99% 或 Token 数如 `100k`），留空跟官方默认；仅限受支持的内置引擎。在同级的「独立压缩模型」卡片（同样仅限受支持的内置引擎）中点击「获取模型列表」，无需开启阈值注入即可单独选择压缩模型与思考强度，适用于手动、自动和超窗压缩；会话主模型不变，失败时自动回退到会话模型。 | <a href="docs/promo/features/live/auto-compact.webp"><img src="docs/promo/features/live/auto-compact.webp" width="224" alt="调整自动压缩上下文比例"></a> |
| **主题中心（动态主题）**   | 默认「原生外观」（零网络、零场景资源）；启用后按需下载并校验两款主题：**SnowTale · 冬日物语**（约 0.4 MB，飘雪/积雪/铲雪车/圣诞元素/6 种伙伴/6 套预设/本地 AI 联动天气/3 档性能）与 **FrostRink · 冰霜待机**（约 70 KB，闲置结霜与冰球/垂钓/风筝/滑冰 4 场景，点击即融）。支持更新、校验修复、删除、回滚与弹窗自定义配置（含诊断与统计）。首次启用或升级需完全重启 ZCode；版本差异以 Release 说明为准 | ⚙ → 主题 |
| **ZCode 增强 · 自动化与续跑** | 四项默认关闭：**限额恢复自动续跑**（5H 重置后发一次「继续」，[指南](docs/user-guide.md#限额恢复自动续跑)）、**聊天报错自动重试**（1302 限流倒计时，每小时限 10 次，含附件/引用不重发，[指南](docs/user-guide.md#聊天报错自动重试)）、**队列卡住自动执行**（仅接管卡住队列）、**自动使用 5 小时重置卡**（按已用 50%–100% 与临期规则触发，本地记最近 100 条，首次保存需完全重启，[指南](docs/user-guide.md#自动使用-5-小时重置卡)）。远控页不显示此分区 | ⚙ → ZCode 增强 |
| **ZCode 增强 · 侧栏、输入与资源** | **后台运行中标识**（默认开：后台仍在跑时行首亮绿点）、**项目/会话行运行转圈**（默认开）、**平滑打字光标**（默认开，GPU 平滑跟随，关闭即还原）、**资源中心**（默认关：右键只读浏览本机图片与附件，支持打开/定位/另存为/复制路径，离线运行不上传）；下方三项也归在此分区 | ⚙ → ZCode 增强 |
| **项目快捷打开与完整路径** | 项目右键或「…」菜单可「在 Finder / 文件资源管理器中打开」；「编辑项目」弹窗完整显示路径并可点击打开（默认开） | <a href="docs/promo/features/project-folder.webp"><img src="docs/promo/features/project-folder.webp" width="224" alt="项目快捷打开与完整路径"></a><br><sub>演示</sub> |
| **项目自定义图标** | 给本地项目设 Emoji 或内置 Lucide 图标，侧栏、弹窗、Composer 与设置页同步显示；右键 /「…」直达，关闭不删设置。首次启用需完全重启 ZCode | ⚙ → ZCode 增强<br>右键菜单入口 |
| **搜索弹框加宽**           | 把 ⌘K 命令中心等搜索弹窗放宽加高到窗口 80%×80%（小窗口保持原生尺寸，默认开），长路径不用左右滚动 | <a href="docs/promo/features/search.webp"><img src="docs/promo/features/search.webp" width="224" alt="搜索弹框加宽"></a><br><sub>演示</sub> |
| **状态轮播**               | 默认关闭；开启后 AI 思考/生成时在加载行轮播短语（支持日程排程与自定义词包），附耗时与估算速度 | <a href="docs/promo/features/live/rotator.webp"><img src="docs/promo/features/live/rotator.webp" width="224" alt="状态轮播"></a> |
| **市场行情中心（默认关闭）** | 开启总开关与数据源后才发起查询：侧栏独立工作区含市场、自选、基金、板块、资产、数据中心、日历、资讯、预警 9 页；输入框工具行支持极简/标准/详情/多芯片（最多 3 个）/轮播/隐藏 6 档芯片、可选持仓盈亏摘要、3 档涨跌配色与 30–120 秒刷新。支持新浪/腾讯/东财/天天基金/CoinGecko/FRED 等免凭据源，以及自备 Key 的金十、同花顺、TickFlow、Finnhub | ⚙ → 市场行情 |
| **像素伙伴（Pixel Mascot）** | 输入卡顶缘的可交互像素宠物（新用户默认只开 **GLM 小智**，可选多宠同台或全员休息）：支持轻戳、挠痒、打盹、拖拽叠塔、随机彩蛋与菜单避让（Claude 蟹 19 套动画参考自 [agy-claude-style](https://github.com/0DNANCY/agy-claude-style)）；另支持**宠物素材库**（[指南](docs/user-guide.md#宠物素材库)）和**智能伙伴**（物理、聊天、授权天气与通知，[指南](docs/user-guide.md#智能伙伴陪伴行为聊天天气与通知)） | ⚙ → 像素伙伴 |
| **SSH / WSL 远端会话**     | 连接远程服务器或 WSL 时独立查询显示远端用量（需先按[远程会话指南](docs/user-guide.md#远程会话)部署远端脚本） | <a href="docs/promo/features/ssh.webp"><img src="docs/promo/features/ssh.webp" width="224" alt="SSH / WSL 远端会话"></a><br><sub>演示</sub> |
| **移动端远程控制页面**     | 用油猴脚本在远控页面复用桌面状态栏、悬停卡与设置面板，支持本地及 WSL/SSH 会话（[指南](docs/user-guide.md#移动端远程控制页面)） | <a href="docs/promo/features/live/web-remote.webp"><img src="docs/promo/features/live/web-remote.webp" width="224" alt="移动端远程控制页面"></a><br><sub>桌面设置入口</sub> |
| **子智能体与工作流明细**   | 独立统计子智能体与工作流卡片消耗，展开看各子任务模型、状态、速度与费用；Agent 行内同步显示速率 | <a href="docs/promo/features/live/subagents.webp"><img src="docs/promo/features/live/subagents.webp" width="224" alt="子智能体与工作流明细"></a> |
| **自动更新、日志与体检**   | 支持 GitHub / GitCode 双渠道更新、在线更新日志、热修保护、待重启红点与一键重启；`/zusage-doctor` 做只读体检 | <a href="docs/promo/features/live/update-notes.webp"><img src="docs/promo/features/live/update-notes.webp" width="224" alt="自动更新、日志与体检"></a> |
| **用量查询**               | 支持状态条、对话 `/usage today`、终端 `python3 zusage.py days 7` 和 MCP `token_usage` 查询 | <a href="docs/promo/features/usage-query.webp"><img src="docs/promo/features/usage-query.webp" width="224" alt="用量查询"></a><br><sub>演示</sub> |

点状态条右侧 **⚙** 可切样式、增减格子、切中英文与单位（`万/亿` 或 `K/M/B`），并设置悬停或点击弹出卡片（见[状态条样式](docs/user-guide.md#状态条样式)）。

### 怎么和宠物互动？

在 **⚙ → 像素伙伴** 选择上场伙伴（新用户默认只开 GLM 小智），或在预览区试动作：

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

导入的第三方宠物（在「我的宠物」管理，与原生伙伴共用最多 16 只上限）还支持悬停打招呼、拖拽方向动画、16 向环视、50%–150% 缩放与自由停放（见[宠物素材库指南](docs/user-guide.md#宠物素材库)）。智能伙伴的陪伴、聊天、天气与通知能力默认关闭联网与通知，首次启用或升级需完全重启 ZCode（见[智能伙伴指南](docs/user-guide.md#智能伙伴陪伴行为聊天天气与通知)）。

## 资源监控与性能优化中心

在「系统状态」格之上的可选扩展：覆盖「系统 / ZCode 应用 / 插件」3 个范围的 11 项指标（CPU、内存、存储、网络、磁盘 I/O、GPU、温度、电池、进程、运行时间、性能），带标题栏顶部组件、七页签悬停详情（含动态主题运行开销）、A/B 模板与诊断报告。入口在 **⚙ → 资源与性能中心**、顶部标题栏组件和 `/resource-monitor status|report|benchmark|restore`。

- **默认仅观测**：总开关默认开启（与状态条「系统状态」格独立）；9 项常规 + 4 项实验宿主保护补丁及持久日志全部默认关，不上传数据。
- **范围不可相加**：系统包含 ZCode 应用，应用可能包含插件；无法归属插件的 CPU/内存和取不到的指标如实显示「不可用」。
- **平台差异**：macOS 已实测（含应用网络/磁盘/GPU）；Linux 仅进程树磁盘 I/O，Windows 仅 Electron 自身进程，后两者未逐一实机验证。
- **性能收益自行实测**：是否开启保护补丁，建议按 `/resource-monitor benchmark` 在同机对比。

详见[用户指南](docs/user-guide.md#资源与性能中心)。

## 这些数据是怎么来的

- **用量与费用**：只读 ZCode 本地 SQLite 历史库，每轮回答完成后刷新。
- **生成速度**：生成中按字数估算，结束后切换为实测速度（见[数据口径](docs/user-guide.md#数据如何计算)）。
- **上下文与额度**：上下文占比跟随 ZCode 原生显示；额度直连服务商接口，不拿本地 Token 反推。「上下文容量」悬停里的「工具调用明细」「MCP 明细」只反映本机调用记录，不等于已扣额度（见[用户指南](docs/user-guide.md#套餐额度消耗明细)）。
- **缓存骤降诊断**：由本地用量库逐步命中率推断——上一步命中率 ≥ 50%、这一步低 30 个百分点以上且缓存读量确实下降才算骤降；原因按压缩、间隔与配置变化推断，抓包默认关闭时判断不了工具定义或提示词是否变化。

## 顺带支持 WorkBuddy（可选）

同一套工具也能读取 **WorkBuddy** 用量，并通过客户端自带调试端口注入状态条（不改程序文件，不影响 ZCode）：

```bash
python zusage.py host                 # 检查当前宿主和数据库位置
python zusage.py --host workbuddy now # 临时查一次 WorkBuddy 用量
```

固定使用或配置 `/usage` 见[宿主适配文档](docs/hosts.md#7-在-workbuddy-客户端里安装可选)。

## 隐私与安全

- **非官方插件**：通过修改 `app.asar` 展示界面增强；运行 `/uninstall-overlay` 后进入 Zero-Patch 原生模式，保留上下文洞察、`/usage`、MCP 与 `/zusage-doctor`。
- **哪些操作会联网**：本地统计查询只读 SQLite、不上传数据。仅以下操作会联网（均独立可控）：套餐额度/重置卡与手动开启的 MCP 额度快照、每 12 小时公开价表与汇率同步、插件检查更新、提示词增强与模型探测、主题包按需下载、状态轮播扩展词包拉取（GitCode/jsDelivr/GitHub raw）、宠物素材库在线解析安装（仅访问指定画廊域名，不执行粘贴命令）、分别授权后手动发起的天气查询（Open-Meteo，无凭据）与 AI 聊天，以及手动开启的远程会话、远控页面推送或市场行情。
- **提示词增强发送什么**：默认只发输入框草稿。开启「携带近期会话上下文」即授权当前及备用供应商接收近期已完成的用户/助手正文（不含工具日志、文件、记忆或附件；不支持远端与子代理窗格；设置页测试只发草稿）。开关存运行目录 `config.json` 的 `enhance_context`，增强历史只存元数据与前后文本；旧引导层需完全重启 ZCode 生效。
- **远控页面用量推送**：仅 `mobile_relay.enabled` 为 `true` 时经官方中继推送；通道无端到端加密、中继服务端可读。下行含会话标识、统计及主机聚合（可能含其他会话），不含正文、路径或凭据；上行仅含显示偏好与代际计数。关闭不影响宿主自带远控。
- **本地调试端口**：默认开启仅限本机的 `9229` 端口（请勿转发到公网）。启动前设 `ZCODE_DISABLE_FIXED_REMOTE_DEBUGGING_PORT=1` 并完全重启可关闭。
- **凭据与账单**：额度密钥仅存本机 `quota-secrets.json`（0600），不进日志；SSH 密码和私钥口令不被读取。估算费用与额度仅供参考，不代表真实账单。

## 常见问题

**更新 ZCode 之后，状态条怎么没了？**
官方更新会覆盖 `app.asar`。保持插件启用，**新开或恢复一个会话**触发自动修复，再完全退出并重启 ZCode 即可。[详细步骤 →](docs/user-guide.md#zcode-升级后状态条消失)

**数字怎么不一直跳？**
用量在每轮回答完成后入库刷新；生成过程中只有速度按字数估算变化。

**能显示花了多少钱吗？**
不能当真实账单；悬停用量可看按公开价估算的 API 费用，支持的服务商可在「套餐额度」看剩余比例或余额。

[更多排查 →](docs/user-guide.md#排查)

## 💬 交流与反馈

- QQ 群：**129554306**（[点击加入](https://qm.qq.com/q/l43Xj8P7mE)）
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

以下参考或移植项目的完整许可文本与说明均见仓库根 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

- 源自 [xhwxt/zcode-token-usage-statusbar](https://github.com/xhwxt/zcode-token-usage-statusbar)（MIT，Copyright (c) 2026 xhwx）。
- 「资源监控与性能优化中心」观测与保护策略参考 [ck-ys/zcode-lagfix](https://github.com/ck-ys/zcode-lagfix)（MIT，Copyright (c) 2026 ck-ys），独立实现。
- 「上游开源项目与灵感致谢」与热加载提示架构参考 [RMvdesi/obsidian-prism](https://github.com/RMvdesi/obsidian-prism)（GPL-3.0-only，Copyright (c) RMvdesi）；仅借鉴形式与措辞，**不复制源码、不引入 GPL 义务**。
- 「像素伙伴」中 Claude 蟹（Clawd）的 19 套动画与互动机制参考 [0DNANCY/agy-claude-style](https://github.com/0DNANCY/agy-claude-style)。
- 宠物素材库帧表、参数与画廊解析参考 [bfjnbvf/kimi-code-monitor](https://github.com/bfjnbvf/kimi-code-monitor)（MIT，Copyright (c) 2026 十叶）与 [legeling/awesome-codex-pet](https://github.com/legeling/awesome-codex-pet)（MIT，Copyright (c) 2026 Lingxiaotian）；独立重写，不含任何第三方美术素材。
- 智能伙伴（PC4）物理、行为与同意门思路参考 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)（MIT，Copyright (c) 2026 PC2005-cloud）；独立实现，未复制素材。
- 「市场行情中心」移植自 [eacape/zcode-jin10-plugins](https://github.com/eacape/zcode-jin10-plugins)（MIT，Copyright (c) 2026 yong）；零 npm 依赖重写，不含也不再分发其行情数据。
- 套餐额度链的 GLM 团队套餐、Kimi Code 订阅与千问 Token Plan 适配参考 [yetone/magpie](https://github.com/yetone/magpie)（MIT，Copyright (c) 2026 yetone）；独立编写。

### 免责声明

- 本项目为**社区非官方增强插件**，未经 ZCode 官方授权；ZCode 名称、商标及资源归各自权利人所有。
- 通过修改 `app.asar` 并依赖内部接口、DOM 与部分引擎补丁运行，**不承诺兼容未来所有 ZCode 版本**；生产使用前请自评风险。
- 软件按「现状」提供，无明示或默示担保，见 [MIT License](LICENSE)。
