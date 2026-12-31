# 功能截图

[返回首页](../README.zh-CN.md) · [安装与配置](user-guide.md)

点击图片可查看原图。未标注「演示」的截图均来自 ZCode 桌面 CDP 实拍（使用本仓库 `zcode-token-usage-statusbar` 的真实开发数据，个人路径已遮挡）；标注「演示」的截图由当前版本 `overlay.js` 配合同源数据渲染。状态条跟随当前对话窗口或分栏；各显示项可在 ⚙ 中独立设置。

## 生成速度与历史趋势 V3

生成中在渲染桥可用时显示字符增量估算与工作状态（思考、执行工具、运行子智能体等）；回答完成后切换为本会话加权平均输出速度。悬停显示（默认停留 500 毫秒弹出，⚙ 可调，也可改为点击打开）可按 4 种范围（最近 / 会话 / 项目 / 全部）× 5 种时间（最近 / 今天 / 近 7 天 / 本月 / 全部）筛选各模型均速、分布占比与日历热力图/柱状趋势图（选「本月」时支持前后翻月与月历选月）。

[<img src="promo/features/live/status-bar.webp" width="760" alt="生成速度与历史趋势 V3">](promo/features/live/status-bar.webp)

## 三套状态栏样式与回答末尾速率行

- **默认样式（输入框内嵌）**：状态栏平铺在输入框工具行下方，与工具行增强（Git 分支改动、重置卡徽标、套餐额度、上下文进度圆环、✦ 提示词增强按钮）融为一体；支持「均分 / 居左 / 居右」对齐、拖拽排序与低优先级折叠进 `···` 菜单。

  [<img src="promo/features/live/bar.webp" width="760" alt="输入框工具行增强与 8 格默认状态栏">](promo/features/live/bar.webp)

- **药丸样式（悬浮胶囊）**：居中悬浮在输入框下方，宽度随内容自适应，圆角、边框与背景随输入框聚焦及速度档位变化。

  [<img src="promo/features/live/pill-bar.webp" width="760" alt="药丸样式状态栏">](promo/features/live/pill-bar.webp)

- **精简样式（工具行前导区）**：隐藏底部状态条，将生成速度移入输入框工具行前导区（Git 状态 chip 左侧），悬停照常查看速度趋势卡，右键或点卡内齿轮打开设置。

  [<img src="promo/features/live/compact-bar.webp" width="760" alt="精简样式状态栏">](promo/features/live/compact-bar.webp)

- **回答末尾的速率行**：每轮回答结束后，符合条件的回答末尾（含子智能体窗格与划词辅助对话，远端会话除外）会附上一行统计：模型名称、本轮输出速度、首字延迟、输出 Token 数、生成耗时、分段数与峰值速度、会话均速、累计输出以及预估费用。可在 ⚙ →「回答统计」随时开关，悬停该行也能查看计算口径说明。更详细的计算方式见 [数据口径](user-guide.md#数据如何计算)。

  [<img src="promo/features/live/reply-rate.webp" width="760" alt="回答末尾的速率行">](promo/features/live/reply-rate.webp)

## 本轮用量

查看最近一轮提问的 Token 总量、输入与缓存命中率、输出、请求次数、本轮模型数、工具调用、平均耗时/平均首字延迟、平均输出速度、预估费用及按模型拆分的明细（Magpie 风格排行列表：色点、用量占比条与辅助统计，标题行下拉切换按 Token 用量/请求次数/平均速度/预估费用排序并支持升降向，缺失值置末，点行可选中模型与图表联动）。

[<img src="promo/features/live/turn.webp" width="540" alt="本轮用量">](promo/features/live/turn.webp)

## 会话累计与预估费用

查看当前对话窗口全部请求的累计用量、请求次数、对话轮数、模型数、累计请求耗时、平均输出速度、预估费用及各模型占比（模型排行列表，标题行可切换排序指标与方向）；多窗口、多分栏与划词辅助对话各自独立统计，互不串用。预估费用按公开官方单价估算，支持美元（`$`）与人民币（`¥`）切换，仅供参考，不代表真实账单。

[<img src="promo/features/live/session.webp" width="580" alt="会话累计">](promo/features/live/session.webp)

## 项目累计与跨项目对比

按工作区目录汇总整个项目跨会话的 Token 消耗、请求次数、累计请求耗时、平均输出速度、预估费用与模型明细（模型明细为 Magpie 风格排行列表，标题行可切换排序指标与方向；项目明细表保留点击表头按列排序），右上角也可一键切换到「全部项目」对比不同项目的历史消耗。

[<img src="promo/features/live/project.webp" width="680" alt="项目累计">](promo/features/live/project.webp)

## 今日合计

跨会话汇总今天所有对话的 Token 消耗、缓存命中率、请求次数、请求轮数、活跃会话、平均速度、预估费用与模型分布（模型排行列表，标题行可切换排序指标与方向），随每次请求完成刷新。

[<img src="promo/features/today.webp" width="540" alt="今日合计（演示）">](promo/features/today.webp)

<sub>演示</sub>

## 统计详情中心

四张统计卡（本轮 / 会话累计 / 项目累计 / 今日合计）标题右侧各有一个图标按钮（悬停提示「统计详情」）。点开是一个面板，按当前卡的范围展示七类信息：

- **总览**：范围内核心用量、完整构成（含缓存读/写、思考拆分）、平均耗时、平均输出速度、覆盖时间与有效速度覆盖行；
- **请求**：逐条已完成请求（时间、模型、供应商、Token、首字延迟、速度、耗时、估价），可翻页、搜索模型名、按时间或用量排序、限定今天或最近 7/30/90 天或自定义范围（最长 366 天）；
- **模型 / 会话 / 项目**：三个排行榜，默认按 Token 用量降序，同名模型的多个供应商可展开；会话、项目行可点击下钻；
- **费用**：按模型 × 供应商分组的费用分项，标注牌价匹配层级（精确牌价 / 近似牌价 / 默认牌价）；
- **趋势**：今日 / 本会话 / 当前项目 / 全部项目范围可用（本轮不提供）：范围 ≤48 小时按小时分桶、更长按本地自然日分桶；范围恰为今日当地自然日时另附与昨日同一钟点的对比。

页脚标「取数于 HH:MM:SS」，并注明口径：详情按请求完成时刻统计，与悬停卡的口径在零点边界的行上可能相差 ±1 行；金额是按当前牌价的估算，不是账单。远程会话不支持（不偷查本地）；插件更新后若尚未**完全退出并重开 ZCode**，入口照常出现，点开后会提示「统计详情需完全重启 ZCode 后可用」；本地数据库打不开时会说明原因。搜索只查模型与供应商名，不搜对话内容；面板只读、不联网。

在详情中心里还能看更多——趋势页签在今日 / 本会话 / 当前项目 / 全部项目范围可用，所选范围 ≤48 小时按小时分桶、更长按本地自然日分桶，只有范围恰好覆盖「今日」当地自然日时才给出与昨日同一钟点的对比（昨日没数据就显「—」，不会出现无穷大百分比）；总览页签点「计算分布」可得速度 / 首字延迟 / 耗时的 P50 / P95（样本不足时显「—」，平均速度仍以「平均输出速度」为准）；费用页签顶部有牌价匹配覆盖条（精确 / 近似 / 兜底各占多少）。

除总览外的页签可一键导出当前已加载行的 CSV 或 JSON：文件在本机生成、不上传；超过 5000 行只导前 5000 行并在界面上提示截断，文件内不注明；关闭费用显示时导出文件不含费用列。四张统计卡的排版有「紧凑 / 标准 / 详细」三档密度，在 ⚙ 的显示设置里切换，默认标准、即时生效。

## 工具调用与错误监控

显示当前会话的工具调用总次数，出错时亮起红色错误徽标；悬停可查看每个工具的调用次数、累计耗时与错误数。

[<img src="promo/features/live/tools.webp" width="440" alt="工具调用">](promo/features/live/tools.webp)

## 子智能体与工作流明细

主会话与后台派发的子智能体、动态工作流卡片分别独立统计（不重复计入会话累计）。悬停或点击展开面板，可查看汇总数据、模型用量以及每个子任务的运行状态、Token 消耗、速度和预估费用；会话流中的 Agent 工具行与工作流卡片内也会显示对应速率与消耗汇总。

[<img src="promo/features/live/subagents.webp" width="640" alt="子智能体明细">](promo/features/live/subagents.webp)

## 上下文按钮增强、构成明细与压缩

在原生上下文按钮上叠加进度圆环、百分比与变色预警，不额外占用状态条格子：

[<img src="promo/features/live/context-ring.webp" width="96" alt="上下文按钮增强">](promo/features/live/context-ring.webp)

悬停原生「上下文容量」弹层时，自动在消息、系统工具、技能、系统提示词等分项旁补上估算 Token 数（悬停单行可看说明、关联文件路径与省空间建议），并展示平均缓存命中率、当前自动压缩阈值线与「压缩上下文」快捷按钮：

[<img src="promo/features/live/context-breakdown.webp" width="360" alt="上下文构成明细">](promo/features/live/context-breakdown.webp)

点击「压缩上下文」并确认后，直接向当前会话发送 `/compact` 总结压缩历史，不会改动输入框里正在编写的草稿；时间线上的「上下文已压缩」分隔线下方也会自动标注第几次压缩、压缩前后上下文水位变化、压缩消耗、耗时与执行模型（可在 ⚙ →「回答统计」开关）：

[<img src="promo/features/live/compact.webp" width="420" alt="一键压缩上下文">](promo/features/live/compact.webp)

在 **⚙ → 通用** 中还可自定义自动压缩触发阈值（支持 `30%–99%` 百分比或 `100k` 等 Token 数模式，留空跟随引擎默认；仅支持受支持的客户端内置引擎）：

[<img src="promo/features/live/auto-compact.webp" width="680" alt="调整自动压缩上下文比例">](promo/features/live/auto-compact.webp)

## 套餐额度、多源凭据、重置卡与峰谷倍率

在上下文按钮左侧显示当前账号套餐的已用比例（可在 ⚙ 切换为剩余比例）、重置时间或账户余额，支持 GLM Coding Plan、ZCode Start Plan、千问 Coding Plan、DeepSeek、OpenCode Go、R4 Coder、Magpie、StepFun、MiniMax、Kimi、Cline、Anthropic、MiMo、火山方舟、SCNet、Ollama Cloud 等多种数据源（详见 [额度支持矩阵](quota-support-audit.md)）。悬停额度 chip 的明细里，周额度条按窗口时间等分 7 段并标出当前时间位置：填充越过竖线即用量快于匀速，悬停条上可看段位与快慢（接口只给近似周窗时仍显示一整条）。未经真实账号实测的源带「实验性」徽标；MiniMax / Kimi / CommandCode / 千问 / Ollama Cloud / Magpie 仅填 key 不自动激活，需在 ⚙ 面板打开该源（Magpie 配了宿主供应商时不用打开，随当前会话查询）；某源连续查询失败会暂停它的自动查询并可「立即重试」：

[<img src="promo/features/live/quota.webp" width="520" alt="套餐额度">](promo/features/live/quota.webp)

在 **⚙ → 套餐额度** 中可统一管理各家套餐与余额数据源的独立开关和凭据（仅保存在本地 `quota-secrets.json`，0600 权限）：

[<img src="promo/features/live/quota-settings.webp" width="760" alt="套餐额度多数据源设置">](promo/features/live/quota-settings.webp)

状态栏可以同时看多个来源：在「状态栏项目排序与优先级」卡里打开「套餐额度」行的开关（与「显示位置」相互独立、可并存；显示位置选「不显示」即只在状态栏显示），行下勾选要一起显示的供应商并拖动排序。比如临时切到 DeepSeek，把 DeepSeek 勾进来它就按勾选顺序显示，没勾的不显示（一个不勾时兜底显当前套餐）；输入框工具栏与浮窗始终只显示当前模型所属的套餐。最多选 16 个来源，同名账号以 GL1、GL2 这样的序号区分；放不下的来源先在组内收紧（名称 → 简称 → 徽章），再收进「+N」，清单标题写着「共 X 项，已折叠 N 项」，每行可单独刷新；同一账号的多个模型共享同一份套餐额度，所以数字相同不是重复计数。详见[多来源额度监控](user-guide.md#多来源额度监控)。

登录 ZCode 账号有可用额度重置卡时，在额度 chip 左侧显示「重置 · N」徽标与最快到期倒计时，悬停可看每张卡的到期时间、近 7 天过期记录与上次重置时间：

[<img src="promo/features/live/reset-card.webp" width="560" alt="重置卡徽标">](promo/features/live/reset-card.webp)

在 GLM Coding Plan 模型选择器列表右侧，还会直接标出当前时段的额度消耗倍率（如 `0.67×` / `1.00×`），悬停可查看工作日高峰（14:00–18:00）与非高峰双档倍率：

[<img src="promo/features/peak-factor.webp" width="420" alt="模型选择器峰谷倍率徽标（演示）">](promo/features/peak-factor.webp)

<sub>演示</sub>

套餐版本自动识别自订阅元数据；识别不到时按 V2 历史套餐口径展示（宁可高估、不低估消耗），也可以在 `config.json` 的 `pricing.peak_plan_version` 里填 `v2` 或 `v3` 钉住套餐代际（优先于订阅元数据）。

## Git 状态与系统状态

工具行前导区的 Git 状态 chip 显示当前分支、领先/落后提交数、暂存/未暂存/未跟踪文件数以及增删行数；支持多仓库子目录汇总与受管 Worktree 会话（只读本地仓库，不改代码）：

[<img src="promo/features/live/git.webp" width="520" alt="Git 状态">](promo/features/live/git.webp)

状态条第 8 格「系统状态」（默认关闭，可在 ⚙ 开启）展示本机 CPU、内存（含 Wired / Swap）与磁盘剩余空间（支持 APFS 共享容器识别），接近阈值时变色提醒：

[<img src="promo/features/live/system.webp" width="480" alt="系统状态">](promo/features/live/system.webp)

## 模型拉取探测、提示词增强与界面小工具

- **拉取模型列表与探测**：在自定义供应商和套餐源页面一键拉取模型列表，勾选后可自动发送最小请求检测连通性与思考档位，并补齐缺失的上下文窗口与输出上限（检测可能消耗少量额度）。

  [<img src="promo/features/model-pull.webp" width="520" alt="拉取模型列表与探测（演示）">](promo/features/model-pull.webp)

  <sub>演示</sub>

- **增强提示词与历史记录**：模型选择按钮左侧的 ✦ 按钮可一键润色输入框草稿；悬停 ✦ 按钮可查看最近增强历史（含供应商、模型、原始文本与增强文本对照、Token 消耗与耗时），也可在 ⚙ →「提示词增强」指定专用润色模型。

  [<img src="promo/features/live/prompt-enhance.webp" width="560" alt="增强提示词与历史记录">](promo/features/live/prompt-enhance.webp)

- **项目快捷打开与完整路径**：在本地项目右键或「⋯」菜单中加入「在 Finder / 文件资源管理器中打开」，并在「编辑项目」弹窗里显示可点击的完整路径。

  [<img src="promo/features/project-folder.webp" width="380" alt="项目快捷打开与完整路径（演示）">](promo/features/project-folder.webp)

  <sub>演示</sub>

- **搜索弹框加宽**：自动放宽加高命令中心等搜索弹窗，长文件名和长路径无需左右滚动。

  [<img src="promo/features/search.webp" width="680" alt="搜索弹框加宽（演示）">](promo/features/search.webp)

  <sub>演示</sub>

- **状态轮播**：默认关闭；开启后在 AI 思考与生成时轮播趣味短语（内置默认词包与日程排程，支持自定义词包、附加工作耗时与估算速率）。内置词包默认只有「程序员搬砖」一个包；其余 15 个词包与瘦身前的完整默认包以「扩展词包」提供：默认自动从仓库公开归档（`docs/rotator-packs/extra-packs.json`，GitCode 镜像 raw API 主源、jsDelivr 与 GitHub raw 兜底，匿名 GET、1 天查新、失败不弹错——词包清单状态行会显示失败原因）装载并默认启用，也可在 ⚙「内置词包与排程预设」里点「导入词包 JSON」手动装载同一文件；载入后与内置词包同权，可逐包勾选。扩展包取消勾选的选择会被记住，不会被自动补回。

  [<img src="promo/features/live/rotator.webp" width="560" alt="状态轮播">](promo/features/live/rotator.webp)

- **像素伙伴（Pixel Mascot）**：新用户默认开启 GLM 小智；在 ⚙ → 像素伙伴里点亮 GLM 小智、Claude 蟹、Gemini 猫、GPT 白龙、DeepSeek 蓝鲸、迷你小蟹角中的任意组合（双宠经典 / 四宠同台 / 四宠+三蟹 / 五宠+三蟹 / 自由组合），宠物在输入卡片顶缘陪伴：轻戳左右、4 连击挠痒痒、60s 打盹、随机彩蛋、全高度拖拽叠塔与菜单弹出自动礼貌避让；「显示昼夜像素摆件」默认开启，11 款摆件随时间自动呈现、单击切换。

## 远程会话、Web 远控与命令行查询

- **SSH / WSL 远端会话**：连接远程服务器或 WSL 时独立查询并展示远端数据库用量（状态条左侧显示「远端」标记；配置步骤见 [远程会话指南](user-guide.md#远程会话)）。

  [<img src="promo/features/ssh.webp" width="760" alt="SSH / WSL 远端会话（演示）">](promo/features/ssh.webp)

  <sub>演示</sub>

- **移动端远程控制页面**：在浏览器安装油猴脚本并在 **⚙ → 维护 → 移动端远程控制** 开启推送后，可在 `zcode.z.ai/remote` 页面直接复用桌面状态条、悬停卡与设置面板（详见 [移动端远程控制页面指南](user-guide.md#移动端远程控制页面)）。

  [<img src="promo/features/live/web-remote.webp" width="680" alt="Web 远控状态条设置入口">](promo/features/live/web-remote.webp)

- **命令行、`/usage` 与 MCP 查询**：除状态条外，可在对话中发送 `/usage today`、在终端运行 `python3 zusage.py today` / `days 7`，或由 AI 调用 `token_usage` MCP 工具查询历史报表。

  [<img src="promo/features/usage-query.webp" width="560" alt="用量查询（演示）">](promo/features/usage-query.webp)

  <sub>演示</sub>

## 设置面板、自动更新与版本日志

点击状态条右侧的 **⚙ 齿轮图标**（精简样式下点击速度卡标题旁的设置图标或右键点击速率图标）打开设置面板：可切换中英文、切换「默认 / 药丸 / 精简」样式与水平对齐、拖拽调整各显示项顺序与折叠优先级、开关中文单位（万/亿）或强制 K/M/B 单位、配置各家套餐额度凭据、设置提示词增强与状态轮播。

[<img src="promo/features/live/settings.webp" width="760" alt="设置面板">](promo/features/live/settings.webp)

在 **⚙ → 维护 → 插件更新** 中，支持 GitHub / GitCode 双渠道更新、渠道落后检测、本地热修文件保留提示、在线查看版本更新日志（待重启红点亮起时悬停 ⚙ 齿轮也可直接预览更新日志）以及一键重启 ZCode；遇到环境问题时可在新会话运行 `/zusage-doctor` 做只读体检。界面卡顿时可打开设置面板点击「武装 10s 性能体检」，关闭面板切回对话自动采样 10 秒，一键复制脱敏摘要用于反馈。客户端包更新损坏时，后台自愈监听（重跑安装器启用）可自动补回注入；若更新后的自动重启抢在自愈落盘之前（状态栏要再启动一次才出现），可在 ⚙ 设置开启「更新后自动重启以装载状态栏」（默认关），插件会在会话静默约 5 分钟后温和地自动重启一次 ZCode 补上。普通脚本、统计查询与主进程模块更新会自动热重载、无需刷新页面；客户端注入壳等冷文件变更需完全退出 ZCode 再打开，详见[用户指南的热加载说明](user-guide.md#更新与热加载的生效方式)：

[<img src="promo/features/live/update-notes.webp" width="760" alt="插件更新与更新日志">](promo/features/live/update-notes.webp)

## 联系与支持 · 领红包

设置底栏的 **联系与支持 · 领红包** 按钮打开一个弹窗，并排三张卡片：**联系我**（微信扫码交流与建议）、**打赏我**（微信扫码请作者喝杯咖啡）、**领红包**（支付宝扫码领取红包）。三张二维码随主题切换深浅配色，绿 / 金 / 红三色对应三种用途；点击任一二维码可在弹窗内放大查看白底黑白标准码（扫码兼容性更好），点右上「返回」或按一次 Esc 回到卡片，再按一次 Esc 关闭弹窗。窗口较窄时卡片自动改为两栏或单栏。红包金额与领取条件以支付宝活动页面为准。二维码为插件内置资源，展示时不发起网络请求；弹窗底部可切换到鸣谢与支持名单。

## 鸣谢与支持

设置底栏新增 **⚙ → 鸣谢与支持** 按钮（「联系与支持」与「反馈问题」之间），点开独立弹窗查看公开支持者鸣谢名单：文字首字头像 + 昵称 + 可选支持月份，默认展示 9 位，名单更长时可在同一弹窗内展开、搜索与按月份筛选；名单为空时显示「暂无公开支持者名单」。每 24 小时自动重验一次，离线时最长展示 7 天内验证过的缓存并标注「离线缓存」。名单只包含维护者逐人获得公开授权的记录，愿意匿名的支持者只显示一个心形；不显示金额、等级或任何支付信息，也不影响任何功能。弹窗底部与「联系与支持」二维码弹窗可单层互切。数据由维护者经独立数据分支与本地 CLI 更新，插件不发版、无需重启；运营流程见 `specs/supporters.md`。
