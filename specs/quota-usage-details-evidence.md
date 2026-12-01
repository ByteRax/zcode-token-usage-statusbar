# 套餐额度消耗明细 · 证据与能力矩阵

脱敏证据，配套 [quota-usage-details.md](quota-usage-details.md)。取证日期 2026-11-30。状态：`VERIFIED_RUNTIME`（本机运行时实测）/ `VERIFIED_SOURCE`（源码确认）/ `USER_REPORTED`（用户调查）/ `UNVERIFIED` / `BLOCKED` / `DEPLOYED_PENDING_RESTART`（已落盘运行目录，待完全重启后验证）。

## 1. 版本矩阵

| 项 | 值 | 取证方式 |
|---|---|---|
| 插件 checkout | `main` @ `7ddcfdc4`（v1.5.27 之后 4 个提交），工作树在本功能改动前干净 | `git rev-parse HEAD`、`git status --short` |
| 宿主开源 checkout | `zai-org/ZCode` `main` @ `a4b44451`，tag `v4.0.0`，干净 | 同上 |
| 实际运行发行版 | `/Applications/ZCode.app`，`CFBundleShortVersionString 4.0.0`，`CFBundleVersion 4.0.0.10870`；主进程 PID 56768，2026-11-30 10:20:57 启动；渲染页 `file:///Applications/ZCode.app/Contents/Resources/app.asar/out/renderer/index.html` | `Info.plist`、`lsof -iTCP:9229`、CDP `/json/list` |
| 实际 `app.asar` | 384,217,329 字节，mtime 2026-11-23 09:52:49（已被本插件注入，非原厂哈希），sha256 `de108840d978900fabaddbf215c1ae425fb8382cceca52985aaca41fd2f9d146`；`package.json` `@zcode/desktop 4.0.0`；无 source map | 只读解析 asar 头与索引 |
| 运行目录 | `~/.zcode/zcode-token-usage-statusbar/`；`hot_reload=true`、`quota_enabled=true`、`lang=zh` | 目录清单与 `config.json` 键 |
| 本机用量库 | `~/.zcode/cli/db/db.sqlite`（经 `zusage.resolve_db_path` 同源解析），`user_version=0`，`tool_usage` 123,205 行 | `PRAGMA`、`COUNT(*)`，只读连接 |
| 功能分支 | `feat/quota-usage-details`（独立工作树 `.worktrees/quota-usage-details`），基于 `fork/main` = `2c420d71`，浮层代际 v514 | `git log`、`git status` |

## 2. 源码证据

| ID | 来源 | 位置 | 结论 | 状态 |
|---|---|---|---|---|
| H01 | 宿主源码 v4.0.0 | `packages/ui/src/CodingPlanUsageRemainingPanel.tsx:261-264`、`408-423` | 「工具调用」= `findCodingPlanQuotaLimit(limits,"TIME_LIMIT",5,1)`；「ZCode MCP」= `resolveMcpQuotaLimit(snapshot)`=`snapshot.mcpQuota.aggregate`；界面显示的是「剩余 = 100 − 已用%」 | VERIFIED_SOURCE |
| H02 | 宿主源码 | `packages/ui/src/chat-input-toolbar/CodingPlanContextUsage.tsx`（`ChatCodingPlanUsageMeter`、`ChatCodingPlanUsageRemainingPanel`）、`ChatCodingPlanMcpUsageMeter.tsx` | 上下文浮层的「剩余额度」段：主额度格 `div.min-w-0.space-y-1.5`，标签 `span.text-foreground-subtle`；MCP 格根节点带 `data-context-mcp-usage="inline"`、`data-context-mcp-layout`、`data-primary-quota-count`，ⓘ 按钮带 `data-context-mcp-info="true"` | VERIFIED_SOURCE |
| H03 | 宿主源码 | `packages/ui/src/i18n/locales/{zh-CN,en-US,ja-JP,ru-RU,ko-KR}.ts` 的 `sidebar.usage.plan.toolCalls` | 五语言标签：`工具调用` / `Tool calls` / `ツール呼び出し` / `Вызовы инструментов` / `도구 호출` | VERIFIED_SOURCE |
| H04 | 宿主源码 | `packages/services/src/usage-stats/providers/zcodeMcpQuotaProvider.ts` | `GET /api/v1/mcp/usage`；`code===0 && data.total_usage.{used,limit,remaining}`；`server_time`、`next_refresh_at` 是 Unix 秒；`limit<=0` 返回 null | VERIFIED_SOURCE |
| H05 | 宿主源码 | `packages/services/src/official-mcp/officialMcpCredentials.ts`（`buildOfficialMcpAuthHeaders`） | 五个身份头：`Authorization: Bearer <ZCode 登录 JWT>`、`X-Bigmodel-Authorization: Bearer <MaaS 登录令牌>`、`Bigmodel-Target-Type`、团队另带 `Bigmodel-Organization` / `Bigmodel-Project` | VERIFIED_SOURCE |
| H06 | 宿主源码 | `bigmodelUsageQuotaProvider.ts`（`buildCreditUsageMonitorUrl`、`getCodingPlanUsageSnapshot`） | 发行版的历史主数据源是 `credit-usage/usage-detail?usageType=MCP`（个人 `type=1`，团队 `type=3`）；旧 `tool-usage` 仅 `getUsageStatsSnapshot` 仍在引用，两者不相加 | VERIFIED_SOURCE |
| H07 | 宿主源码 | `apps/zcode-cli/packages/core/src/runtime/methods/usage-observability.ts:203`、`repositories/usage.ts:258` | `tool_usage` 由会话事件 upsert，主键 `(session_id, tool_call_id)`，`started_at` 毫秒；会话删除级联删除 | VERIFIED_SOURCE |
| H08 | 宿主源码 + 实机 | `packages/desktop/src/preload/index.ts`、`packages/shared/src/extension-host/capabilities.ts`、`extension-main.cjs` | 渲染进程 `window.zcode` 无直连接口；扩展进程 `ctx.sessions.openSession({ sessionId })`（需 `plugin.json` `extension.grants` 声明 `sessions.write` 并经用户授权）实机返回 `ok:true`；仅会话级，不定位到单条轮次 | VERIFIED_RUNTIME |
| H09 | 本机官方插件 manifest | `~/.zcode/cli/plugins/cache/zcode-plugins-official/*/.mcp.json`、`plugin.json` | `auth.type=zcode_official` 的 MCP：`image_search`（http）、`image_generation`、`video_generation`、`happyhorse_video`、`sites`（stdio） | VERIFIED_RUNTIME |
| A01 | asar | `out/host/index.js` | 命中 `/api/monitor/usage/quota/limit`、`/api/v1/mcp/usage`、`fetchMcpQuotaSnapshot`、`getCodingPlanUsageSnapshot`、`tool-usage`、`total_usage`、`next_refresh_at`；`credit-usage/usage-detail` 以分段拼接出现，运行时响应形状已证实 | VERIFIED_RUNTIME |
| A02 | asar | `out/renderer/assets/styles-D2WmIVpU.js` | 命中 `chat-context-usage-trigger`、`TIME_LIMIT`、`data-zcode-mcp-info`、`sidebar.usage.plan.toolCalls`、`sidebar.usage.plan.mcp`、`zcodeMcpDescription` | VERIFIED_RUNTIME |

## 3. 运行时证据（只读）

| ID | 方法 | 结果 | 状态 |
|---|---|---|---|
| R01 | CDP 借宿主 `usageStatsService.getEntitlementSnapshot`（与原生面板同一服务） | `quota.level=max`；`TIME_LIMIT unit=5 number=1 usage=4000 currentValue=0 remaining=4000 percentage=0 nextResetTime=1798446510999`，`usageDetails=[search-prime 0, web-reader 0, zread 0]`；`mcpQuota.aggregate={currentValue 0, usage 0, remaining 1000, percentage 0, nextResetTime 1796054400000}`，`level=max`，`scope={bigmodel, PERSONAL}` | VERIFIED_RUNTIME |
| R02 | 同上，`getCodingPlanUsageSnapshot({range:"30d"})` | `toolUsage.mcpDataList=[search-prime 71, web-reader 35]`，`usageCount` 30 个日桶，`creditsUsage` 全 0；`range:"today"` 为空列表 | VERIFIED_RUNTIME |
| R03 | 只读本机库 | 11 月 `WebSearch` 26 行、`webReader` 27 行，分布在 20 个会话；11-24 官方插件 MCP 9 行（生图 4、生视频 4、HappyHorse 1）；`tool_usage.turn_id` 100% 能在 `turn_usage` 找到；`(session_id, tool_call_id)` 唯一 | VERIFIED_RUNTIME |
| R04 | `EXPLAIN QUERY PLAN` | 范围 + 分类、分页、会话聚合全部走 `tool_usage_started_tool_idx (started_at, tool_name)`；10 万行合成库各视图 7–68 毫秒 | VERIFIED_RUNTIME |
| R05 | 热部署后的真实主进程：点额度 chip「立即刷新」，新额度客户端顺带请求 `/api/v1/mcp/usage` | `mcpUsage.status=ready`，`used 0 / limit 1000 / remaining 1000`，`resetAtMs 1796054400000`（12-01 00:00），`level max`，与 R01 宿主自查结果一致；推送的额度视图同时带 `toolDetail`（`0 / 4000 / 4000`） | VERIFIED_RUNTIME |
| R06 | 真实窗口活体 DOM（真实指针悬停后量测） | 「剩余额度」段 `border-t border-border pt-2`，网格 `grid gap-2 grid-cols-3`；浮层 304–320px 时每格 88–93px；「工具调用」标签 45.6px，「ZCode MCP」标签 64.2px + ⓘ 15.2px = 87.2px（已占满）。结论：入口图标放不进 MCP 格的标签行，改为段末独立一行两个文字按钮 | VERIFIED_RUNTIME |
| R07 | 真机 UI（夹具数据 + 能力垫片，旧主进程） | 入口各一枚、父浮层关闭后弹框仍在、记录/抽屉/会话分析/数据对照渲染、恶意标题按文本渲染、弹框 820px 无横向溢出；真机截图先后暴露并修复五处：入口样式节点未随入口注入、抽屉盖住标题栏 ✕、记录表时间与「查看」折行、记录表列宽按无头字体估的定宽像素在宿主字体下截成「11-30 1…」/「查看 …」、记录表列宽规则串到对照表（本机列吃满、差值列挤到 40px） | VERIFIED_RUNTIME |
| R07b | 真机量测（最终构建，`dist/quota-detail-evidence/shots/accept3-result.json`） | 宿主字体 `ui-sans-serif, system-ui`、`--ui-font-size:14px`、等宽数字：「11-30 13:35」78.3px、英文「Completed」66.3px；容器查询里的 `em` 按查询容器字号解析（探针实测）。修复后记录表 8 列宽 98/94/218/43/56/133/64/68px，默认宽度、700、600（隐藏项目/耗时列）、560/480/375/320（列表化）、界面字号 16px 六种情形逐格量测溢出数均为 0；对照表默认 522/94/94/76px、375 窄屏四列 77px，溢出 0 | VERIFIED_RUNTIME |
| R08 | 冷文件第二实例（复制 .app、等长改注入行加载器路径、隔离 HOME / 数据目录 / 合成库） | `quota-detail-caps` 回 `supported:true`；偏好写入即随状态下发（保留天数 30）；关本机统计后 `disabled/local_disabled`；开后由主进程真实起 Python 查合成库，记录/汇总/排行正确、子会话并入父会话 3 次守恒；`url`/`sql` 字段被丢弃、超长参数 `bad_request`；无登录态时服务端动作一律 `not_configured`；零页面报错 | VERIFIED_RUNTIME |
| R09 | 运行目录冷文件部署 | 2026-11-30 13:15 起运行目录 `inject-main.cjs` 是并行会话的版本，不等于本批基线；按「运行目录领先即停手」没有部署。14:20 复核：运行目录这份逐字节等于当时的 `fork/main`（并行线 PR #546 合并后的版本，含 v504/v505 冷文件改动）；16:54 又被并行线换成「上游 v507 冷文件 + 未提交加固」（不等于任一提交），本批直接覆盖会抹掉它 → 先 rebase，再以上游冷文件为基线做三方合并。合并产物 = 分支冷文件 + 并行线加固 + 上游 PR #554 的冷文件改动（逐段核对都在），过加载冷文件的全部测试与冷文件第二实例后，经 `deploy_hot.install_file` 原子替换：19:02 落 v508 版，19:24 换成 v509 版（246,172 字节，逐字节等于合并产物）。运行中的主进程（PID 56768）还是旧的，推送的插件状态里没有 `quotaDetail`：入口、转发与设置要等用户完全退出并重启 ZCode | DEPLOYED_PENDING_RESTART |
| R10 | 独立审查第二轮（只读复审 + 变异） | 复验首轮修复 1–9 全部成立；新报 MAJOR：快照 `periodKey` 生产端发 `String(resetAtMs)`、渲染端只认日期串，两侧单测各自绿、拼起来整月「无观测」（探针 `in:3 out:1`）。核对线上值：`resetAtMs=1796054400000` 是 2026-12-01 00:00（次日零点，R05 同值），即周期**终点**——按复审建议「渲染端把数字串当时间戳」会把 11-30 的用量画到 12-01。改为生产端折算「终点前 1ms 所在日」，渲染端不认数字串；补跨端契约测试（生产端 `snapshots` 输出直接进 `heatDays`），修复前红、修复后绿 | VERIFIED_RUNTIME |
| R11 | 自定义日期范围（D05）：真机夹具回包，先试真实键盘方向键再对下拉派发 change | 下拉多出「自定义」，选中后出现两个 `input[type=date]`（120×29px，日历图标在）；默认沿用切换前范围；请求形状 `range:"custom"` + 本机日界（历史 11-21 → 11-28 排他），本机请求同一窗口；结束早于开始 → 提示「结束日期不能早于开始日期」、`quota-detail-*` 请求数 0、旧数据保留；调用记录页独立选自定义；会话分析下钻带走窗口；375 窄屏工具栏换行不溢出。9 次连跑全过（`shots/accept4-result.json`、`16-*.png`）。macOS Electron 的原生 `<select>` 不吃调试协议的方向键（真实键盘未改变选中值），键盘打开路径只有自动化测试覆盖 | VERIFIED_RUNTIME |
| R12 | 设置面板真机缺陷（缓存时长设置验收时发现）：三个下拉借用系统状态格式下拉的类名 `zu-syscfg-fmt` | 09 分片的 change 处理按类名认领并直接 `return`：改「快照保留」或「默认历史范围」在真机上一直存不上，且会把系统状态显示格式写成 auto 并落盘。改用独立类 `zu-qd-selcfg` 后真机复验：保留天数与缓存时长各发出 `quota-detail-prefs`，默认范围写入 localStorage，系统状态格式不变。**副作用披露**：修复前 15:49 的一次验收运行触发过该分支一次，把本机「系统状态」显示格式写成了 auto；原值无法找回（localStorage 无历史），其余键未变 | FIXED_RUNTIME |
| R13 | 缓存时长设置（§8）：真机 ⚙「套餐额度详情」分区 | 「数据缓存时长」下拉三档（5 / 10 / 30 分钟），回填 10，改 30 发出 `{cacheMinutes:30}`。TTL 按比例缩放与「不越过 retry-after」由自动化测试锁定（`quota-detail.test.cjs`） | VERIFIED_RUNTIME |
| R14 | 记录页「会话 / 项目」下拉：真机夹具回包 | 工具条七个下拉（范围、分类、状态、代理、会话、项目、条数），工具栏两行、无横向溢出（两个新下拉各 150px）；记录回包后各发一次 `ranking`（`session` / `project`，`rankLimit:100`，`merge:self`）；选项回包后会话下拉 6 项（含次数）、项目下拉 3 项；选中会话后记录请求带 `session`，重绘后仍选中。先前「选项没到」是失焦窗口里主进程轮询被节流，窗口有焦点时一次通过（`shots/accept6-result.json`、`17-records-filters.png`） | VERIFIED_RUNTIME |
| R15 | MCP 额度历史「今日累计观测」（§7 / §9）：存储 + 界面 | 每周期行记日内观测点（升序、封顶 48、满了删第二个点），线上以 `[{t, used}]` 暴露，脏点读侧过滤；历史页月历上方画今天这一周期的累计台阶，横轴是观测时刻。无头真实 Chromium 与真机（夹具今天一行带 4 个点）都画出 3 → 7 → 12 → 12 的台阶，没有观测时只给一句说明 | VERIFIED_RUNTIME |
| R16 | 数据对照页「按日对照」与「数据来源与范围」（§10） | 真机真实指针：30 行按日列表（最近在前、带表头），点第一行只展开这一行（`aria-expanded` 仅一个 true），显示当天分类与「本机当天还没过完」注记；「数据来源与范围」真实点击可展开，内容写明服务端粒度 / 覆盖窗口 / 获取时间与本机范围 / 最早记录 / 部分数据，哪一侧没取到就写原因（自动化测试锁定）。展开状态进状态，迟到回包的重绘不会合上 | VERIFIED_RUNTIME |
| R17 | 验收夹具自身的陈旧（本轮发现） | 真机垫片还在发旧形状的周期键（数字串），而数据面早已改成日历日，渲染端按设计丢弃数字串——所以此前真机的「额度历史」截图月历全是 `—`，当时没有断言月历内容。夹具改成日历日后月历与今日曲线正常出数。教训：垫片的回包形状要跟着线上契约走，截图必须配内容断言 | FIXED |
| R18 | 真实用量库上的只读本机查询（运行目录 `zusage.py` 的 `tool-usage`，不经冷文件；输出脱敏，只记计数） | 五个视图在 123,205 行的真实库上 11–27 毫秒：近 7 天 18 次、近 30 天 59 次，汇总次数 = 记录总数；分类逐项一致（近 30 天 web-reader 27、search-prime 26、候选 6）；排行四维（会话 / 项目 / 工具 / 代理）合计都等于汇总次数；会话排行「只算自己」22 行、「并入父会话」21 行，合计同为 59（子会话并入守恒）；从会话排行第一行下钻，记录数 8 = 8；非法范围与未知字段（`sql`）都回 `bad_request`。MCP 类（`kind:"mcp"`）同样汇总 = 记录总数（近 30 天 736 次，其中官方三个 HappyHorse / 生图 / 生视频 1 / 4 / 4，与 R03 相符，8–15 毫秒）。页大小只收 20 / 50 / 100（探针先用了 10 与 200 被拒，属设计）。服务端历史与 MCP 日额度要登录态和冷文件转发，不在此列 | VERIFIED_RUNTIME |
| R19 | 上游 UI 一致性静态棘轮（PR #560 的 `scripts/check_ui_consistency.py` 已接入 `check_all`）：rebase 到 `731155bc` 后首跑 | 本批新增界面代码报 26 处新违规，全量回归在该步中止。逐类处置：工具分类色与两种明细的强调色 14 处是业务色，按 checker 文档走基线 `exceptions` 逐色登记（11 条）；JS 形参 `body` 4 处是 checker 误报（把 `foo(body, …)` 当成选择器），形参改名 `host`；弹框层级 1 处改引用 `--zu-ui-z-modal`，卡片 / 抽屉阴影 2 处改引用 `--zu-ui-sh-popover`（都带同值回退）；图标 1 处自拼内联 SVG 改走统一工厂 `zuIcon`（注册表新增 `blocks`，「返回」复用 `left`，尺寸取阶梯 12 / 14 / 16）；未知分类的回退调色板 3 处改为复用分类注册表；模态遮罩 1 处暂无对应 Token，登记为例外。复跑 `--check`：新违规 0、豁免 16 次命中。补 2 例测试锁工厂路径与切片沙箱降级（`overlay-quota-detail-dialog`）。图标形状改随注册表（与原先自带的线条图标不同）、阴影改用 Token 值，真机外观已在 v511 构建上核对（`shots-v511/`：扳手 / 积木 / 刷新 / 关闭四个图标清晰，卡片阴影随 Token 值，各页量测与 11-30 一致）| VERIFIED_RUNTIME |
| R20 | 跨日后复跑本批测试（2026-12-01 00:05–00:40）：两处必红 | ① `overlay-quota-detail` 的 `compareDays`：小时粒度的「今日」在实现里直接读 `Date.now()`、没有可注入的时间参数，测试用的是固定的 11-30 日期，日期一过就对不上。给 `compareDays` 加可选 `nowMs`（与同文件其它函数同一惯例，「今日」只算一次，同一帧跨过零点也不拆成两天），测试传入固定时间并补一例默认行为。② `test_quota_tool_usage` 的「未来小时不是零」：用例取真实当前时间，并断言「已结束的小时桶非空」，00:00–01:00 之间它为空。改为把「现在」固定为某个日期的 12:30（mock `time.time`），两条「夹具假定」断言换成确定的小时桶计数；临时副本里把未来桶改标 `explicit-zero`，该用例变红。两处都是测试夹具的时间假设问题（与 WorkBuddy「今日用例零点后必红」同型），实现不变。修后本批三个界面测试文件 80 / 80、`test_quota_tool_usage` 35 / 35 | FIXED |
| R21 | 审查 MAJOR 修复的真机核对（v513 构建，夹具垫片；`shots-v513/fix-probe-result.json`） | ① 焦点圈：调用记录页的范围是预设（两个日期框 `hidden`、没有布局盒），真实键盘从范围下拉连按 9 次 Tab，焦点依次落到后面 6 个筛选下拉与 3 个按钮，全程在弹框内，从未落到日期框；修复前第一次 Tab 就停在下拉上不再前进。② 导出：点「下一页」后记录到的翻页请求带游标；再点「导出 CSV」，导出请求只有一条 `{view:"records", limit:100}`、不带游标；保存动作由探针接在内存里（CSV 6404 字节），没有产生真实下载。核对后垫片已卸、弹框已关、`FATAL` 为空 | VERIFIED_RUNTIME |
| R22 | 真实数据验收（ZCode 4.0.0 完全重启后，新冷文件生效、无垫片；真实指针路径：悬停宿主上下文按钮 → 点入口 → 弹框；`dist/quota-detail-evidence/shots-real/`，截图含真实会话标题，只留本机不入库） | **通过**：入口恰好 2 个，原生元素（5 小时 / 更多 / 重置 / MCP ⓘ / 压缩上下文）保留；弹框打开后父浮层隐藏仍可用，Esc 先关抽屉；KPI 与原生条同源（工具调用 100%、ZCode MCP 100%，重置时间、获取时间、来源一致）；调用记录近 30 天 59 条，筛 `web-reader` 27 条，翻页、抽屉 10 个键值、未验证会话的定位按钮禁用、下钻带会话筛选；MCP 明细各页；额度历史空态说明（服务端 `status=empty`，账号已用为 0）；设置分区 5 个开关 + 3 个下拉回填；`FATAL` 为空；数据对照点日展开与来源说明复测通过。**发现并修复（v519）**：① 同窗并发的本机查询互相顶掉——概览页同时发汇总与趋势、会话分析页同时发汇总与排行，原先「同窗只许一条在途、新来顶掉旧的」让先发的那条永不回包，概览缺本机分类段、会话分析两个 KPI 显示「—」；改为每窗最多 6 条并发，到上限终止最早的一条并回 `busy`。② 关闭后焦点丢到 `body`——入口随父浮层卸载后找不到归还目标；现在依次退到同类入口、任一入口、宿主上下文按钮。③ 搜索框输入分类名（列表工具列显示的就是分类名）0 结果；搜索词恰为分类 id 或显示名且未选分类时按该分类筛选。④ 部署 v519 构建后的受控实验（`touch` 运行目录 `overlay.js` 触发热重注入，代际 2 → 3）：新代里两个入口为 0 个，重喂逐字节相同的插件状态也不回来（`__zusagePluginUpdate` 对相同推送短路）；原因是一次额度刷新推送之后入口才重新出现——开机初值没有从 `window.__zusagePluginState` 缓存恢复 `quotaDetail`。开机改认缓存（与 `rateLine` / `quotaEnabled` 同一做法）。**耗时**：终端 `python3.13 -B zusage.py tool-usage <summary>` 端到端 0.12 秒（import 约 0.12 秒、查询 29 毫秒）；真机从入队到回包 = 轮询等待 0–1 秒 + 0.12 秒，达不到工程建议的 p95 < 500 毫秒，主因是插件请求通道的 1 秒轮询节拍（固有设计，未改）。**测试**：冷文件 2 例改写 + 3 例新增（并发各回、超限回 `busy`、窗口销毁；审查收口补「起不来 Python 不留空窗项」「上限按窗口各算、`busy` 只回发起窗」）、弹框焦点 1 例、原因文案 1 例、Python 搜索 1 例（含与项目 / 官方过滤的组合）；界面测试桩的 `isConnected` 改为按祖先链计算（原先只标直接子节点，「父浮层整层卸载」在桩里测不出来）；开机恢复 1 例（开机表达式 + 与桥接短路的组合） | FIXED |
| R23 | 重启后的真机复验（ZCode 4.1.2，2026-12-01 12:25 重启，新冷文件已加载；无垫片、真实数据。数据层经页面自己的请求通道只读探测；界面层真实指针 + 真实键盘，等键鼠空闲才跑；`dist/quota-detail-evidence/shots-real-v519/`，截图含真实会话标题，只留本机不入库） | **数据层**：同窗同时发汇总 / 趋势 / 排行 3 条，各回各的（`ready` / `partial` / `ready`）；连发 7 条时最早的一条回 `unavailable/busy`、其余 6 条 `ready`；搜「网页读取」= 按 `web-reader` 筛选 = 搜 `webReader`，都是 30 条；「 WEB READER 」同为 30；「网页读」0 条。**界面层**：概览页「本机 · 设备范围」分类段出数、无骨架；会话分析 KPI 63 / 24 / 8、排行正常列出（两条并发回包都 `ready`）；调用记录真实键盘输入「网页读取」→「共 30 条」，请求带 `q`；此时点「导出 CSV」只发一条 `{view:"records", q:"网页读取", limit:100}`（不带游标），保存动作在内存里接住：CSV 30 个数据行 = 筛选后的总数、`text/csv`，没有产生真实下载；Esc 关闭后焦点落宿主上下文按钮。**U09**：`quota_detail_local=false` 后本机查询回 `disabled/local_disabled`，状态里 `local=false`；`tool=false` 时入口只剩 MCP、`mcp=false` 时只剩工具调用；三项验完即还原（配置里留下显式的 `quota_detail_local` / `tool` / `mcp: true`，与默认值相同）。**U08**：两轮各 `touch` 两次热重注入（代际 1→3、3→5），每次入口都是 2 个、1 行；`document` / `window` 各类型监听数没有变多（变少的是宿主悬停卡自带的）；重载后打开弹框只有一个根，Esc 一次即关。全程 `FATAL` 为空 | VERIFIED_RUNTIME |

### 3.1 热部署与版本事实（2026-11-30）

- 实施期间的热部署（基线 `dc316198` 上的 v506 构建）：`overlay.js`、`quota-client.cjs`、`zusage.py` 经 `scripts/deploy_hot.py` 进运行目录，渲染端代际 4 → 34，`FATAL.*` 无新增；本批自己的中间构建备份已清理。分支构建的部署见下方「分支部署」。
- 额度客户端热换取证：部署后 `.plugin-restart-required` 不存在（`restartRequired:false`），热换后的模块对真实账号回 `mcpUsage.status=ready`（R05）。
- 浮层代际：实施期间暂用 v506（当时 v504、v505 已被占）；第一次落到分支时上游到 v507，顺延为 v508；提交后上游又合入 PR #554（额度浮窗，占了 v508），再次 rebase 后顺延为 v509（`var VERSION`、台账末条、三个版本钉测试、行内标注一起改）；第三次 rebase（对 `731155bc`：PR #560 把 v509 占成设计系统底座）后顺延为 v510；第四次（对 `f2168192`：PR #559 项目图标批又占了 v510）后顺延为 v511；第五次（对 `43882229`：PR #557 占了 v511、PR #561 占了 v512）后顺延为 v513；第六次（对 `46dd0128`：PR #563 改了冷文件与额度规则，没有新代际）代际不变；第七次（对 `2c420d71`：PR #564 设计系统 Phase 2 占了 v513）后顺延为 v514。
- 版本矩阵（2026-12-01 02:10）：分支 `feat/quota-usage-details`，基于 `fork/main` = `2c420d71`（含 PR #545 / #550 / #551 / #556 / #554 / #560 / #559 / #557 / #561 / #563 / #564），代际 v514，领先上游一个提交；主工作区仍停在 `dc316198` 上的未提交 v506 旧副本（本批没有动它）。
- 落到分支（独立工作树里把本批补丁三方叠到 `fork/main`，不动主工作区；第一次对 `372d5a48`：8 个文件冲突，均为机械冲突——`inject-main.cjs` 两处（`pushPluginState` 尾部上游加 `hostVersion`、本批加 `quotaDetail`；上游新增 `setInsightsEntryEnabled` 与本批 `handleQuotaDetailRequest` 插在同一位置，均两边保留）、`06` 分片台账相邻（上游条目到 v507，本批 v508 接在后面）、三个测试的版本钉、`overlay.js` 及插件副本重新构建；其余重叠文件（含上游同日改过的 `.zcode/rules/tests.md` 之外的 `zusage.py` 三份、`00` / `01` / `09` 分片等）自动合并。解完后 34 个文件逐一核对「相对上游的增删行数 = 原补丁相对旧基线的增删行数」全部一致。另补一处测试夹具：`inject-quota-detail.test.cjs` 的 `pushPluginState` 沙箱要给上游新增的 `insightsEntryEnabled` 补桩。 第二次 rebase（对 `5b24b846`：PR #554 改了本批 18 个文件）：4 个文件冲突（两份拼接产物重建、台账相邻、一个版本钉），其余自动合并，同样逐文件核对改动量一致；冷文件两边改的是不同段落（它在窗口额度选择与固定来源，本批在独立的 quota-detail 转发分支），设置分区 id 不撞（`quota` / `quotaDetail`）。
- 分支部署（2026-11-30 19:24，部署物 = 分支 `feat/quota-usage-details` 的 v509 构建）：
  - 部署前核对：运行目录 `inject-main.cjs`、`overlay.js`、`quota-client.cjs`、`zusage.py` 逐字节等于本线自己 19:02 与更早部署的 v508 版（没有别的会话的改动）；三份新字节 `node --check` 通过。
  - `overlay.js`、`quota-client.cjs`：经分支工作树的 `scripts/deploy_hot.py` 部署（基线取运行目录现有字节，因为这两个文件是本线的分支构建，不等于任何上游 ref）；落盘后逐字节等于分支产物。渲染端热重载已验证：同一页面（没有导航、没有刷新）代际 37 → 38，`version` 为 v509，`FATAL` 为空。`quota-client.cjs` 由同一轮询热换，没有模块级的通用取证手段；重启前它没有可观察的行为差异（上游 PR #554 的新参数要新冷文件才会传）。
  - `inject-main.cjs`（冷文件）：新字节 = 运行目录现有 + 上游 PR #554 的冷文件改动（+14/−7）= 分支冷文件 + 并行线未提交加固（+30/−7），以 `372d5a48` 的上游冷文件为基线做三方合并得到；`deploy_hot.install_file` 原子替换，落盘 246,172 字节。没有手写重启标记。
  - 混合状态核对（新文件与运行目录旧文件并存）：新冷文件里上游的重启门读更新器 `status().installActive`，运行目录的 `plugin-updater.cjs` 还是旧版、没有这个字段，于是退回只看 `busy` 的原行为。新文件对旧版 `runtime_lock.py` / `patch_install.py` 的引用逐个核对都在：从旧版 `runtime_lock.py` 导入的 `bounded_mkstemp` / `file_lock`、`renderer_bridge.py` / `install_monitor.py` / `pending_zip_patch.py` 用到的 17 个名字、命令行子命令（`--ack-restart`、`--update-config`、`--update-enhance-provider`）；运行目录实际的 9 个 Python 模块组合导入通过；`file_lock` / `bounded_mkstemp` 新旧签名相同，其余函数签名没有逐个比对。
  - 生效边界：运行中的主进程（PID 56768，10:20:57 启动）内存里仍是最早那份冷文件，两次落盘都没有生效；入口、转发与设置在用户完全退出并重启 ZCode 后才出现，真实数据验证也在那之后（§7.4）。
- 后续部署（2026-12-01）：00:23 部署 v511 构建（`overlay.js` 热重载代际 38 → 39；冷文件是以上游 `f2168192` 冷文件为基线的三方合并产物，过 929 例与第二实例 12 项后落盘）；01:35 部署 v513 构建（审查修复后）：`overlay.js`（代际 39 → 40，`version` v513，`FATAL` 为空）、`quota-client.cjs`、`zusage.py`（常驻进程已更替）经 `scripts/deploy_hot.py`；冷文件经 `deploy_hot.install_file`，落盘逐字节等于分支冷文件。
  - 冷文件为什么不再三方合并：00:30 有并行会话往运行目录部署过冷文件。以本批上一版冷文件为基线做三方核对，合并结果逐字节等于分支冷文件——运行目录那份只比本批上一版多了上游的改动（并行线未提交的加固已随 PR #557 合入），没有别的线未合并的内容，所以直接部署分支冷文件。
  - 这两次部署前核对：三个热文件逐字节等于本线自己上一版部署；备份 `.pre-quota-detail-v511-*`、`.pre-quota-detail-v513-*`（回滚见下）。
- 运行目录里不属于本批的差异（没有动）：`plugin-updater.cjs` 停在 `dc316198`（比上游旧，上游 PR #550 / #557 的改动没有部署）；`patch_install.py`、`runtime_lock.py` 停在 11-23 的版本，比分支旧；`token_pricing.py` 含另一条线未合并的改动。分发清单里在运行目录的 22 个文件中，本批部署的 4 个之外有 14 个与分支产物逐字节相同。
- 回滚：把运行目录的文件换回备份即可（只换本批文件，不动其它会话的部署；冷文件换回后要完全重启 ZCode）。退到功能上线前：`.pre-quota-detail-v504-20261130-124921-{overlay.js,quota-client.cjs,zusage.py}`（等于基线提交的产物）加 `.pre-quota-detail-v508-cold-20261130-190220-inject-main.cjs`（本功能冷文件首次落盘前的运行目录版本）。只退一版（v508 构建与 v508 合并冷文件）：`.pre-quota-detail-v509-branch-20261130-192406-{overlay.js,quota-client.cjs}` 加 `.pre-quota-detail-v509-cold-20261130-192411-inject-main.cjs`。本批自己的中间构建备份已清理。只退审查修复（回到 v511 构建）：`.pre-quota-detail-v513-branch-20261201-013507-{overlay.js,quota-client.cjs,zusage.py}` 加 `.pre-quota-detail-v513-cold-20261201-013513-inject-main.cjs`（注意后者是并行会话 00:30 部署的版本）。不想回滚也可以只在 ⚙ →「套餐额度详情」关闭两个入口。

### 3.2 性能对比（R02，2026-11-30 16:00 前后，本机 macOS arm64）

「改前」= 基线提交里的产物（`git show HEAD:<文件>`），「改后」= 工作区构建。原始数据：`dist/quota-detail-evidence/r02-static.json`、`r02-bench.json`、`r02-renderer.json`、`r02-poll.json`、`r02-reload-*.json`（不入库）。

| 维度 | 改前 | 改后 | 结论 |
|---|---|---|---|
| `overlay.js` 体积 / V8 解析 p50 | 3,055,352 B / 1.49 ms | 3,210,626 B（+5.08%）/ 1.54 ms | 解析 +0.05 ms，在噪声内 |
| `quota-client.cjs` / `zusage.py` / `inject-main.cjs` 体积 | 200,949 / 369,936 / 233,388 B | 238,881（+18.9%）/ 409,328（+10.7%）/ 240,936（+3.2%）B | 新增代码本身；常驻路径不经过 |
| 热重载「脚本开始 → 状态条挂载完成」（真机页内 rAF 计时，各 3 次） | 735 / 705 / 717 ms | 717 / 727 / 737 ms | 无可测差异（抖动 ±15 ms） |
| 10 万行合成库（24.9 MB）查询 p50 / p95（进程内 30 次） | —（新功能） | 记录首屏 20 行 19.9 / 21.9 ms；100 行 20.0 / 21.3；自定义 7 天 11.7 / 12.0；全部时间 + 搜索 28.7 / 31.1；汇总 45.3 / 47.5；排行 会话 41.8 / 44.3、项目 42.1 / 45.1、工具 60.3 / 63.4、代理 68.7 / 81.9；趋势 日 19.7 / 21.2、自定义 9.4 / 10.2、小时 9.4 / 9.9 | 最慢 p95 81.9 ms，目标 <500 ms |
| 真实路径：每次冷启动一个只读 Python（12 次） | — | 记录 p50 131 / p95 148 ms；排行 162 / 171；趋势 133 / 143；单进程 0.16 s real、峰值常驻 66.5 MB | 目标 <500 ms |
| 渲染端交互「输入 → 两帧后」（真机，各 20 次） | — | 打开弹框 p50 21.1 / p95 31.2 ms；切到记录 31.6 / 36.6；会话 13.9 / 31.4；对照 11.0 / 31.1；概览 12.2 / 20.8；范围切换 14.8 / 29.3；行抽屉 18.9 / 38.5；关闭 26.5 / 45.0 | 全部 p95 ≤ 45 ms，目标 <100 ms |
| 弹框开着 vs 关着的空闲开销（真机 20 秒，CDP `Performance.getMetrics`） | 关：Task 7.56 s、Script 1.75 s、RecalcStyle 2.27 s | 开：Task 7.74 s、Script 1.73 s、RecalcStyle 2.02 s | 无可测差异（页面本身有宿主与流式输出的活动） |
| 新增轮询 / 空闲请求 | — | 弹框关着 60 秒内 `quota-detail-*` 请求数 0；额度视图里的 `mcpUsage.fetchedAt` 在 60 秒内停在上一次显式刷新的时间（26 分钟前），点 chip「立即刷新」后才前进；新分片里没有 `setInterval`，只有搜索 250 ms 去抖、复制提示的一次性定时器和主进程每次请求的 abort 定时器（均 `unref`） | 没有新增高频轮询 |
| JS 堆 | — | `performance.memory` 三种状态都是 179.3 MB（分桶量化，看不出差）；记录页 100 行打开时全文档 6944 个节点 | 堆指标不可用，未得到有效数字 |

## 4. 用户调查（非独立核验）

- U01：Max 套餐工具月额度 4000、已用 0、重置 12-28 16:28；官方 MCP 日额度 1000、已用 0、重置 12-01。与 R01 一致，但代码不硬编码。
- U02：近 30 天服务端搜索 71、网页读取 35；本机 26 / 27。与 R02 / R03 一致。服务端 11-01 有 23 次而本机当天 0 行，差额原因未验证（可能是另一台设备），不做归因。
- U03：本机 MCP 9 次是否真的扣减了日额度未知；服务端不提供历史。

## 5. 能力矩阵

| 能力 | 条件 | 数据覆盖 | 不可用时 | 降级 UI | 测试 |
|---|---|---|---|---|---|
| 入口按钮 | ZCode 4.0.0 浮层结构 + `data-context-mcp-usage` + 五语言标签；本地身份；`quotaDetail.supported` | 当前分栏 | 远程 / 工作区身份 / 移动端 / WorkBuddy / 旧主进程 | 不注入 | `overlay-quota-detail*.test.cjs`（位置：两格进度条下方独立一行，见 R06） |
| 工具额度摘要 | `quota_enabled`，套餐源成功回包含 `TIME_LIMIT 5/1` | 当前周期 | 无套餐、不变量不成立 | 显示原因，不显示 0 | `quota-detail.test.cjs` |
| 官方 MCP 日额度 | 宿主登录态（两把令牌可解）；API Key 模式不支持 | 当天 | `auth_failed` / `parse_error` / `no_quota` | 显示原因；网络失败保留上次成功并标过期 | 同上 |
| 服务端历史 | 个人套餐已验证；团队按宿主同款、未验证 | 今天 / 7 天 / 30 天 | 超 30 天、鉴权失败 | 空态或原因 | 同上 |
| 本机记录 | `quota_detail_local`，本机库可读 | 本机保留的数据 | 缺库 / 锁 / 结构变化 | `unavailable` + 原因 | `test_quota_tool_usage.py`、`inject-quota-detail.test.cjs` |
| 数据对照 | `quota_detail_compare` | 仅并排 | — | 永不算差值 | `overlay-quota-detail*.test.cjs` |
| 快照历史 | `quota_detail_snapshot` 显式开启；令牌含用户声明才落盘 | 开启后的周期 | 未开启 / 无账号标识 | 紧凑空态 | `quota-detail.test.cjs` |
| 会话跳转 | 扩展进程已激活（`ext-status.json`）且会话未删除、ID 合法 | 会话级（子会话跳根会话） | 扩展未激活 / 会话已删除 | 按钮禁用并说明具体原因 | `test_quota_tool_usage.py`、`inject-quota-detail.test.cjs`、`overlay-quota-detail-dialog.test.cjs` |

## 6. 与公开源码的差异和取舍

- 运行发行版与开源 checkout 同为 4.0.0；asar 无 source map，运行路径以字符串命中 + 运行时响应形状佐证，不伪造源文件行号。
- 宿主 `normalizeQuotaBody` 取首个 `TIME_LIMIT` 作工具窗；本功能只认 `unit=5 && number=1`，且 `currentValue + remaining === usage` 成立才把 `usage` 当总量。
- 服务端 `mcpDataList[].creditsUsage` 是独立单位，本功能只取 `usageCount`。
- 团队套餐的历史与 MCP 日额度按宿主源码镜像实现，没有真实团队账号验证，界面标「未验证」。
- 本机 `tool_usage` 会随会话删除级联消失，本机合计不等于这台设备的历史全量。

## 7. 审查与回归记录（2026-11-30）

### 7.1 两轮独立审查

| 轮次 | 发现 | 处置 |
|---|---|---|
| 首轮 | MAJOR：本机 `byCategory` Python 发字典、渲染端按数组读（两侧单测各自绿，拼起来本机分类全空）；MAJOR：本机查询失败原因在透传中丢失（库被锁显示成「查询输出异常」）；`STATUS_TEXT` 两个 `error` 键后者覆盖前者；本机回包缺 `epoch`；变异「epoch 迟到回包」存活 | 全部修复：`byCategoryRows` 归一 + 跨语言契约测试（真跑 `zusage.py tool-usage`）；`reason` 透传；记录行 / 数据源两张状态表；`detailEpoch` + 冷文件盖章；补 epoch 迟到回包测试 |
| 全量回归里一条新红的定性（自查） | 对照页来源说明的英文写了「每日」的常用词，它恰好是轮播已下线词包的 id：`overlay-status-rotator` 的守护测试禁止该带引号字面量出现在分片里。整批并行跑时它和 3 个抖动混在一起，逐文件单跑后仍红，再在干净 HEAD 检出上对照（HEAD 绿）才确认是本批引入 | 英文改 by day；第一次改完仍红，是修复注释里又带了同一个字面量，再改措辞。54/54 绿 |
| 真机复跑（补做两项细则后的截图与真实点击，自查） | 没选自定义时范围下拉旁留一个孤零零的「–」分隔符；「最新观测」整串日期在 KPI 大字号里被截成「15:…」；按日列表缺表头；来源说明展开后被迟到重绘合上（真实点击一度没展开，查实是我的脚本点到了可视区外，不是功能问题）；验收夹具发旧形状周期键致月历全空（R17） | 分隔符跟日期框一起显隐；KPI 改短格式；补表头；展开状态进状态；夹具改成日历日。各补断言 |
| 真机复跑（自定义范围上线时逐张截图与逐步打印，自查） | 重绘会抹掉「没改好的日期」提示并重置输入（上一轮请求的迟到回包触发重绘；首跑时序凑巧没撞上）；趋势图标题写死「近 30 天汇总」；合法改动后要等第一条回包才重绘，期间日期框是新值、图表是旧范围；日历图标被基础输入框的 `appearance:none` 藏掉；调用记录页只挂了下拉没挂外层容器，日期框永不出现；设置面板三个下拉被通用分支拦截（R12） | 全部修复并各补用例：非法输入进状态、重绘后原样恢复；标题随范围；合法改动立即重绘且焦点留在日期框；显式放回日历图标；记录页挂整个控件；三个下拉改用独立类并用标记里的真实 class 串跑真处理器 |
| 第二轮 | 首轮修复 1–9 复验全部成立。MAJOR：快照 `periodKey` 跨端形状断裂（见 R10）。MINOR：数据源徽标借用记录行措辞、原因码 `internal` / `unsupported_host` 缺文案、趋势缺失桶留空无测试、规格漏 `clamped` 与 `xStartMs` | 全部修复；另由真机截图自查出记录表列宽与对照表串列两处（见 R07 / R07b） |

### 7.2 变异验证（临时副本里逐个改坏修复点，确认对应用例变红）

| 变异 | 结果 |
|---|---|
| 生产端不折算日历日（发原始落盘键） | KILLED |
| 生产端把周期终点直接取日期（不退 1ms） | KILLED |
| 渲染端把数字串当时间戳（复审建议的修法） | KILLED（锁住「宁可留空也不画错日」） |
| 渲染端不认 `day:` 前缀 | KILLED（首版用例没锁住，调整观测先后顺序后击杀） |
| 趋势缺失桶按 `total` 画柱 / 画成 0 | KILLED / KILLED |
| `statusText` 忽略作用域 | KILLED |
| 记录表语言标记缺失 / 时间格不写 `title` | KILLED / KILLED |

| 自定义范围 10 项：主进程不校验边界 / 不夹 30 天 / 缓存键不带起止日 / 1 天不按小时；渲染端历史请求不带边界 / core 不夹 30 天 / 下钻不带走窗口 / 超 30 天不拦 / 结束早于开始不拦 / 非法自定义不退回 30d | 全部 KILLED（「下钻不带走窗口」首版用例没锁住：默认自定义窗口恰好等于近 30 天，改成先改窗口再下钻后击杀） |
| 重绘与标题 3 项：非法输入不进状态、日期改完不立刻重绘、标题写死 | 全部 KILLED |
| 缓存时长 5 项：TTL 不随设置缩放、冷文件接受任意值、界面不发 `cacheMinutes`、冷文件读配置不认 5 / 30、界面回填不认 | 全部 KILLED |
| 记录筛选与快照版本 6 项：请求不带会话 / 项目、不取选项、换范围不清、下钻不预置会话、快照不校验版本、下拉借回 `zu-syscfg-fmt` | 全部 KILLED |
| 今日曲线与按日对照 17 项：观测点不封顶、读侧不过滤脏点、今日曲线不认日期、抽稀不保首尾、历史页不画曲线、本机缺失当 0、小时粒度不合并、按日行点不开、对照页不取本机趋势、来源说明不写取不到的一侧、同一天不收起、来源展开状态不恢复、分隔符常显、按日列表不渲染表头、KPI 最新观测改回长格式、（另：换范围不清本机趋势为等价变异） | 前 12 项 KILLED（其中 3 项首版用例没锁住，补强后击杀；「同一天不收起」首版失败时把 DOM 节点当断言实际值，报告器序列化撑爆内存被系统杀掉，改成比数量后干净击杀）；「换范围不清本机趋势」是等价变异（对照页换范围走 force 重取）。按上游同日合入的规则（`.zcode/rules/tests.md`「失败断言的差分炸弹」）把本批 DOM 桩的回链字段改成不可枚举、存在性断言一律比数量、身份断言用 `assert.ok(a === b)`，之后的变异跑都套 `check_all.py --timeout 60 --guard`（看门狗按脚本所在仓库根启动命令，跑临时副本要用副本里的脚本） |

首轮变异 M1–M4（移除 `byCategory` 归一、移除 epoch 换代守卫、`envStatus` 改回覆盖筛选值、移除本机 `reason` 透传）同样全部击杀。

### 7.3 回归

| 运行 | Node | Python | 说明 |
|---|---|---|---|
| 基线（动手前段） | 3799，红 2 | 1760 全绿 | 红的是并行抖动 1 例与「宿主用量库路径」 |
| 审查修复后 | 3891，红 1 | 1795 全绿 | 仅「宿主用量库路径」 |
| 自定义范围后的收口 | 3899，红 5，跳过 5 | 1795 全绿，跳过 15 | 5 红 = 「宿主用量库路径」1 例 + 并行负载抖动 4 例 |
| 缓存时长设置 + 记录页会话 / 项目下拉 + 快照校验版本 | 3910，红 1，跳过 5 | 1795 全绿，跳过 15 | 仅「宿主用量库路径」 |
| 再加今日累计观测 + 按日对照（未改保留字面量前） | 3916，红 4，跳过 5 | 1795 全绿，跳过 15 | 「宿主用量库路径」1 例 + 并行抖动 2 例（单跑绿）+ **本批引入 1 例**（对照页英文命中轮播已下线词包 id 的守护测试，已修） |
| 终版（修掉保留字面量后） | 3916，红 2，跳过 5 | 1795 全绿，跳过 15 | 「宿主用量库路径」1 例 + 并行抖动 1 例（`overlay-ctxbtn`，工作区与干净 HEAD 单跑都是 43/43） |
| 分支 v509 全量（对 `fork/main` = `5b24b846`，独立工作树） | 3955，红 1 | 1799 全绿 | 仅「宿主用量库路径」（干净 `5b24b846` 检出同红）；这一轮没有并行抖动 |
| 分支 v511 候选（对 `fork/main` = `f2168192`，git 检出） | 4008，红 3 | 1817，红 1，跳过 15 | Node：`T1` 2 例 +「宿主用量库路径」（在干净的 `f2168192` 检出上 `T1` 2 例同样红，另有 2 例悬停类抖动每轮不同）；Python：WorkBuddy 今日用例（00:00–01:00 必红） |
| 分支 v513 候选（对 `fork/main` = `43882229`，git 检出） | 4070，红 3 | 1820，红 2，跳过 15 | Node 同上 3 例；Python：WorkBuddy 今日用例 + WorkBuddy 插件副本没随 Python 修复同步 1 例（已重新生成副本，复跑绿） |
| 审查与复审之后的候选（对 `fork/main` = `46dd0128`，git 检出） | 4086，红 3，跳过 5 | 1820 全绿，跳过 15 | Node 红的 3 例即上面两例 `T1` 与「宿主用量库路径」，本批没有引入红灯 |
| 最终候选 v514（对 `fork/main` = `2c420d71`，git 检出） | 4126，红 5，跳过 5 | 1822 全绿，跳过 15 | Node 红的 5 例 = 同上 3 例 + 并行抖动 2 例（`overlay-prompt-enhance` 的 v499 多段草稿、`overlay-quota-responsive` 的 chip 重排；在候选与干净的 `2c420d71` 检出上单跑都是 118 / 118）|

- 「宿主用量库路径」：在干净的 `dc316198` 检出上单跑同样红（断言「靠后别名是 `~` 则展开生效」），是基线既有问题，与本批无关；未修（不在本批范围）。
- 并行抖动 4 例分属 `overlay-git-chip`、`overlay-project-tip`、`overlay-quota-chip`、`overlay-quota-opencode-model`，逐文件单跑 41/41、22/22、61/61、15/15 全绿；都是悬停 / tooltip / rAF 时序类用例，整批并行时偶发，每轮出现的用例不同。
- 本功能自有用例：Node 109 例（`quota-detail` 19、`overlay-quota-detail` 28、`overlay-quota-detail-dialog` 43、`overlay-quota-detail-settings` 7、`inject-quota-detail` 12）全绿；`test_quota_tool_usage.py` 35 例全绿。
- 冷文件第二实例在最终构建上重跑：`caps` / 偏好写入 / 本机查询（合成库）/ 注入字段丢弃 / 超长参数 / 无登录态 / 非法范围 / 非法偏好 / 未知动作全部符合预期，页面报错 0（`e2e-second-instance-final.log`）。
- 合并冷文件的部署前验证（v509）：把分支导出树里的 `inject-main.cjs` 换成合并产物，所有加载冷文件的 27 个测试文件共 929 例，928 绿，唯一 1 红是基线既有的「宿主用量库路径」（见下）；冷文件第二实例在 v509 构建 + 合并冷文件上重跑，12 项全过、页面报错 0、推送的插件状态带 `quotaDetail`（`cold-merged-v2-main-tests.log`、`e2e-second-instance-branch-v509.log`）。

### 7.4 尚未验证

- 真实账号下的快照→额度历史月历：快照缺省关，且需要跨日观测才有内容；折算规则由跨端契约测试锁定（用与线上同形的 `next_refresh_at`），未在真实账号上隔着零点观察过。
- 团队套餐的服务端历史与 MCP 日额度：无真实团队账号，按宿主源码镜像实现，界面标「未验证」。
- Windows / Linux：列宽用 `em` 随字号缩放，但字体不同（Segoe UI / YaHei），未实机量测。
- R22 的四处修复已在重启后复验（R23）：并发回包、焦点回退、搜索分类名、热重载后入口都在真实数据下通过。
- 自定义范围在真实数据下没有操作过（形状与校验由自动化测试和真机夹具锁定）；分类筛选、翻页、抽屉、会话下钻已在真实用量库上验过（R22）。
- U08 / U09 / U10 已在真实数据下补验（R23）：热更两次入口仍在且监听不变多、两个明细入口各自独立、「本机统计」关掉后不查库、导出跟随当前筛选。
- 「总 quota 关闭不联网」与「重启后持久化」在真实数据下没有专门操作：前者只有自动化测试（服务端类动作回 `disabled`），后者的证据只有重启前写入的 `quota_detail_snapshot: true` 在重启后仍生效。
- 原生下拉与日期框的真机操作：下拉靠对元素派发 change，日期框靠写值后派发 change（系统级日历弹窗无法经调试协议驱动）；键盘打开弹框与 Escape 关闭只有自动化测试。
- 今日累计观测只有夹具证据：真实账号上快照缺省关，且要同一天内多次刷新才会积累观测点；日格口径（每周期最后观测）不变。
- 实施包里的 P1 细则已全部实现；仍欠的是真实数据下的实机验证（R03）。
### 7.5 提交前多路审查与复审（2026-12-01，`zcode-review-fix-merge`）

审查对象是候选 `5659c87f`（v511，基于 `f2168192`）。节奏：默认模型审查员逐路派发（负载判据说子代理样本不足，不在同轮并发），每路 12 次工具调用上限；后两路与复审在私有克隆里审，避免与主 agent 的修复互相干扰。

| 路 | 切片 | BLOCKER | MAJOR | MINOR | 用时 |
|---|---|---|---|---|---|
| A | 额度数据面（quota-client） | 0 | 0 | 8 | 3.4 分钟 |
| B | 本机查询（Python）与冷接线 | 0 | 0 | 5 | 2.6 分钟 |
| C | 渲染端状态机与交互 | 0 | 2 | 5 | 2.8 分钟 |
| D | 安全与权限边界 | 0 | 0 | 2 | 2.0 分钟 |
| E | 文档、副本同步、发版面与测试有效性 | 0 | 0 | 3 | 2.8 分钟 |
| 复审 | 只攻本轮修复与新测试 | 0 | 0 | 3 | 2.9 分钟 |

两个 MAJOR（都在路 C，真机核对见 R21）：
- 焦点圈卡死：`zuQdFocusables` 不排除隐藏元素。范围不是「自定义」时两个日期框是 `hidden`，焦点走到范围下拉后按 Tab，默认移动已被吞掉、`focus()` 落在隐藏输入上无效，键盘再也走不到后面的筛选、表格和导出。修法：集合里排除隐藏元素与没有布局盒的元素。
- 导出丢页：导出循环从当前分页游标起步，翻到第 2 页后导出会丢掉前面的页。修法：导出恒从头开始。

修复（其余 MINOR 一并处理）：
- 额度数据面：`qdToolSummary` 的明细取归一化条目自带的 `details`（原先恒为空数组）；凭据未解析时历史回 `not_configured` 而不是 `internal`；关闭入口后 `summary(tool)` 与 `mcp-usage` 不再出数（chip 浮窗用的 `mcpUsageView` 不受影响）；`dispose` 递增代际并立即中止在途请求；多源并存时结算只取一次；服务端历史同一 `toolCode` 多行按 `parse_error` 处理（不叠加、不丢弃、不错位）；`refresh()` 的注释与行为对齐。
- Python 与冷接线：`limit` / `rankLimit` 只认整数；趋势缺省窗口不再标「被截断」；mcp 的 IN 列表按 200 分块；被新查询顶掉的在途 Python 只收尾不回包；窗口销毁时终止在途的只读查询。
- 渲染端：快照列表回包不可读时显示原因与重试提示，不留永久骨架；关闭后入口失效时焦点退到同类入口；记录页同一令牌连发同一载荷只发一次；删除只写不读的 `zuQdEntryNodes` 与无生产消费者的 `ZuQuotaDetailSettings` 门面（⚙ 分区由 09 分片实现，门面已与它漂移）；导出不完整时 JSON 带 `truncated: true`、按钮提示已导出的行数。
- 文档：`overlay-notes` 测试的失败消息代际；`AGENTS.md` 的额度分片数 6 → 7（第一次 rebase 解冲突时丢掉的一处，行数不变所以逐文件行数核对看不出来）。

不修的 1 条：`tests/overlay-font-fit.test.cjs` 与 `tests/overlay-settings.test.cjs` 里上游把「项目图标」标成 v508（台账是 v510）。上游批次的遗留，不属本批。

新测试：Node +13 例（`quota-detail` +6、`overlay-quota-detail-dialog` +6 并删掉 1 例只测死门面的用例、`inject-quota-detail` +1）、Python +3 例；本批自有用例现为 Node 123 例、Python 38 例。新增的异步用例都带 10 秒超时：失败时不会拖死整个文件（变异验证时见过整个文件挂起，子进程空等某个永不完成的步骤，根因未定，未变异时不出现）。

变异验证（`review-v513-mutations.log`，私有克隆里逐条改坏实现）：20 条全部被检测到——19 条是对应测试变红或超时失败；1 条（把快照的错误标记恒置 false）会引发界面请求风暴，测试进程表现为挂起而不是断言失败。复审员另对 6 处修复做了「改回旧写法」的变异，对应新用例全部变红。

### 7.6 真实数据验收与修复（2026-12-01，v519）

PR #565 合并后用户完全重启了 ZCode，新冷文件生效。本轮验收不用垫片，全部走真实数据（R22）。通过项见 R22；下面记三处缺陷的定因与修法。

1. **同窗并发的本机查询互相顶掉（严重）**。`quotaDetailLocal` 原先「同窗只许一条在途，新查询终止上一条」。但一个页面会同时发多条：概览页发汇总 + 趋势，会话分析页发汇总 + 排行。先发的那条被后发的终止，而终止时不回包，于是界面上那一块永远是加载骨架或空值。夹具是同步回包的，所以此前的真机夹具验收没有暴露。修法：每窗一张在途表（`requestId → 子进程`），上限 `QUOTA_DETAIL_LOCAL_MAX = 6`；到上限才终止最早的一条，并回 `{ok:false,status:"unavailable",reason:"busy"}`，界面写「查询太多，请稍后重试」而不是永久加载；窗口销毁钩子遍历本窗全部在途查询逐个终止并清表。
2. **关闭后焦点丢到 `body`**。真实指针路径下，点入口后宿主把父浮层（连带入口）整层卸载；`zuQdClose` 的回退链只找同类入口与任一入口，都找不到就不动焦点，而此时焦点在已摘掉的弹框里，浏览器把它落回 `body`。修法：回退链末尾加宿主上下文按钮 `[data-testid="chat-context-usage-trigger"]`（06 分片样式已在用这个 testid）。
3. **搜索框输入分类名 0 结果**。记录表工具列显示的是分类名（「网页读取」），用户会拿它来搜，而 `q` 只做工具原名 / 会话标题 / 目录 / 会话 ID 的文字匹配。修法：`_tool_q_as_category`——搜索词恰为某分类的 id 或显示名且未选分类时改按该分类筛选；已选分类时保持文字匹配（不悄悄改用户选的分类）；只写一半的词仍按文字匹配。

测试侧的一个教训：界面测试桩的 `isConnected` 只在被直接 `appendChild` / `removeChild` 的那个节点上置位，摘掉祖先后子孙仍报「已连接」，而真实 DOM 按祖先链算。原先「入口全没了则焦点原地不动」的用例正是靠这个不准确才成立（入口其实仍被当成已连接，焦点回到了它）。桩改成递归置位后，该分支真正走的是「没有可退的目标：`close` 不动焦点」。

4. **浮层热重载后入口与 ⚙ 分区消失**。`state.quotaDetail` 只在 `__zusagePluginUpdate` 里赋值，开机初值（00 分片）没有像 `rateLine`、`quotaEnabled` 那样从 `window.__zusagePluginState` 缓存恢复；而桥接函数对逐字节相同的推送直接短路，所以热重载后即使主进程原样再推一次也不会赋值。真机上表现为入口要等一次内容不同的推送（额度刷新）才回来。修法：开机初值按同一做法认缓存。

重启后复验（R23）：ZCode 升级到 4.1.2 并重启后新冷文件生效，四处修复与 U08 / U09 / U10 在真实数据下全部通过（明细见 R23）。验收脚本自身有过三处误判（数字正则多转义、会话分析只等 3.5 秒而失焦时节拍是 5 秒、排行是列表却用了表格行选择器），按原始回包与截图核对后更正：原始记录在 `result.json`，更正后的在 `result-final.json`。复验时运行目录是并行线的 v521 构建（含本批修复），它与 main 的差异不属本批。

性能结论（R22）：单次本机查询的 Python 端到端 0.12 秒，真机延迟主要来自插件请求通道的 1 秒轮询节拍（聚焦窗口每拍取 8 条）。这是既有通道的固有设计，本批不改。
