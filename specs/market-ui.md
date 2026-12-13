# 市场行情中心 · 原生视图界面（分册）
> **【2026-12-10 · V4.0 取代说明】本文件是 V3.x 的规格与决策记录，保留作脉络。V4.0 起行情模块的权威规格是 `specs/market-v4-workspace.md`（产品范围、ADR V4-01…V4-10、V4 配置 schema）与 `specs/market-v4-bridge-contract.md`（视图桥契约 A／B）；本文件与它们冲突处一律以这两份为准。** V4 的视图是重写的五页工作区（市场／自选／日历／资讯／预警，次级设置与诊断），页面结构、交互与视觉契约以 `specs/market-v4-workspace.md` §3、`specs/market-v4-bridge-contract.md` 与 `specs/ui-design-system.md` 为准；本文件的 V3 卡片式页面描述不再对应实现。


> **状态：已实现（主干已合并、未发版；2026-12-06 随 V3.1 批次修订，ADR D29/D30）。** 上位契约：`specs/market-center.md`（总纲，§4.3 视图桥、
> §4.4 配置键、§5 安全不变量、§6 限额、§7 错误码）与 `specs/market-architecture.md` §3.2/§4、
> `specs/market-data-contract.md` §3（归一化字段）。本文冻结**页面结构、状态口径、控件行为与验收矩阵**；
> 冲突时以总纲为准。实现：`plugins/zcode-token-usage-statusbar/extension-view-market.js`（一个自包含文件，
> 内容是 HTML，宿主按文本读取；测试 `tests/extension-view-market.test.cjs`）。

## 0. 现状前提（页面必须诚实呈现）

模块默认关闭（`market_enabled=false`）。准入登记表里新浪 / 腾讯 / 东财为 APPROVED（维护者决定，没有供应方书面许可），
金十为 BLOCKED（数据契约 §6）。页面据此必须做到：

- 模块关闭时：显示启用入口与代价说明（启用代表联网、接受数据源条款；**用户明确选择来源后才查询**），
  不自动触发任何写动作、不发任何请求。
- 模块开启但无已准入数据源时：显著写出「目前没有已准入的数据源，不会向任何行情接口发请求」。
- 模块关闭时的说明只写不随登记表变化的事实（启用后才联网、只访问你启用的已准入源）。「目前没有已准入的数据源」
  这一行（`offDesc2`）只在 `sources.approved === 0` 时显示：有已准入的源时不得对用户这样写（MC-VIEW-03）。
- 没有数据就不画图、不放假按钮、不把 0 冒充真实值（数据契约 §3：缺失一律 null，不伪造 0）。
- 设置入口有两处，读写同一份运行目录 `market-config.json`（D07′，2026-12-05，契约
  `specs/market-settings-panel.md`）：状态条设置面板的「市场行情」分区（经主进程桥 `market-config-*`
  动作）与本页「设置」次级页（`market_action`，动作名与参数不变）。文件是唯一事实源，两处改动互相同步；
  Zero-Patch 模式（没有状态条）下本页是唯一入口。

## 1. 页面结构

```
页头 .mkt-hdr：图标（CSS 绘制）· 标题 · 数据状态徽标 #mktStatus · [刷新] [设置] [诊断]
导航 .mkt-tabswrap > .mkt-tabswrap-in > button.mkt-tab ×5（总览 / 自选 / 行情 / 日历 / 快讯）
内容 #mktContent（当前分节）
浮层提示 #mktToast；无障碍备注区 #mktNotes（禁用原因锚点）
```

- 一级导航是 5 个 `role="tab"` 按钮（`aria-selected`，roving tabindex，见 §6）；**没有「预警」入口**
  （属 Release B，不放假功能）。设置与诊断是次级页面：页头按钮进入，内容区渲染，返回按钮回到之前的分节。
- 原型 `design/market-center.html` 顶部的预览工具条（阶段 / 场景 / 宽度 / 主题）是 QA 控件，**不进生产**。
- 图标：CSS 绘制的两根 K 线式矩形（`.mkt-logo::before/::after`），不用 `<svg>`（UI 棘轮零新增指纹，总纲 D12）。

## 2. 状态清单与文案（中英）

页面级状态机：`boot → disabled | no_source | ready(section)`；分节内再有 `loading / ok / empty / stale / error`。
状态徽标 `#mktStatus` 与内容区文案按下表；同一状态中英文各只有一句主文案，细节进 `title` 或说明行。

| 状态 | 触发 | 中文 | English |
|---|---|---|---|
| `boot` | 页面打开、首份快照在途 | 正在连接行情引擎… | Connecting to market engine… |
| `disabled` | `module.enabled=false`（快照）或工具回 `disabled` | 行情模块未启用 | Market module is off |
| `no_source` | `module.enabled=true` 且 `sources.approved=0` | 目前没有已准入的数据源，不会向任何行情接口发请求 | No approved data source yet; no requests are sent to any market API |
| `loading` | 分节快照在途 | 正在读取… | Loading… |
| `ok` | `quality.status=ok` | —（不显示状态徽标副词） | — |
| `partial` | `quality.status=partial` | 部分字段缺失 | Partial data |
| `stale` | `quality.freshness=stale`（last-good 保底） | 已过期（显示保底数据） | Stale (showing last good data) |
| `delayed` | `quality.freshness=delayed` | 延迟数据 | Delayed data |
| `empty` | 合法空（`data=[]`、`error=null`） | 今天暂无事件 / 暂无快讯（这是数据不是错误） | No events today / No news yet (this is data, not an error) |
| `error.unconfigured` | 错误码 `unconfigured` | 数据源未配置凭据 | Source credential is not configured |
| `error.quota` | `quota` | 数据源额度不足 | Source quota exhausted |
| `error.auth` | `auth` | 凭据无效或已过期 | Credential invalid or expired |
| `error.unsupported` | `unsupported` | 该能力当前数据源不支持 | Not supported by current sources |
| `error.unavailable` | `unavailable`（链为空/全失败无保底） | 暂无可用数据 | No data available |
| `error.no_owner` | `no_owner` | 引擎未就绪（多实例竞争或未启动） | Engine not ready |
| `error.rate_limit` | `rate_limit` | 已限流，稍后自动恢复 | Rate limited; will retry later |
| `error.network`/`timeout`/`http`/`parse`/`invalid_data` | 对应码 | 网络异常，已保留上次数据（如有） | Network problem; last good data kept if any |
| `error.disabled` | 工具回 `disabled` | 行情模块未启用 | Market module is off |
| 休市说明 | `marketStatus=unknown` 恒定 | A 阶段没有交易时钟，不把休市显示为故障/过期 | No trading clock in Release A; market hours are never shown as an error |

错误码到文案的映射是**穷举表**：未知码按原文码展示（`textContent`），不美化、不折叠成「错误」。

## 3. 控件清单：交互与禁用原因

每个控件要么真实可用，要么原生 `disabled` 并**同时**给出 `title` 与 `aria-describedby`（锚点元素在
`#mktNotes`，文案即禁用原因）。禁用原因必写「为什么」+「怎样才能可用」。

| 控件 | 位置 | 行为 | 禁用条件与原因（中/英） |
|---|---|---|---|
| 刷新 | 页头 | `market_action {action:"refresh", scope:"watchlist"}`（行情页 `scope:"quote"`）；成功后单飞重拉 | 模块关闭：`行情模块未启用，先在设置里开启` / `Module is off; enable it in Settings` |
| 设置 | 页头 | 打开设置页（次级） | 恒可用 |
| 诊断 | 页头 | 打开诊断页（次级） | 恒可用 |
| 一级 Tab ×5 | 导航行 | 切换分节并拉取该节快照 | 恒可用（模块关闭时内容区显示 §2 状态，Tab 不禁用——设置与状态说明必须可达） |
| 启用模块 | 禁用态内容区 | `settings.update {values:{market_enabled:true}}`；按钮旁固定说明：启用即允许联网并按所选数据源条款查询 | 无（这是唯一显式开门按钮，不自动执行） |
| 自选 添加 | 自选页 | 本地目录搜索（`instrument.search` 只查本地，A 不出网）→ `watch.add` | 模块关闭或目录为空：`没有可添加的资产` / `No instrument available`；超过 50 条：`自选最多 50 条` / `Watchlist limit is 50` |
| 自选 删除/置顶/分组 | 自选行 | `watch.remove` / `watch.pin` / `watch.group {instrumentId, group≤32}`；分组存进自选 JSON 的 `groups`（`{资产id: 名称}`），随配置持久化，投影按 `items[i].group` 带出，删除自选项时一并删除（独立审查 C-02：此前回执成功但不落盘） | 数据缺行时整行不渲染（不放假按钮）；不在自选 / 非字符串：`invalid-input` |
| 行情 周期 Tab 1h/4h/1d | 行情页 | 切换 `range` 重拉分时 | 该范围 `ranges[i].supported=false`：`当前数据源不支持该周期（原因）` / `Not supported by current sources (reason)`；整体能力缺失同因禁用三枚。**supported 由能力矩阵推导**（2026-12-06 V3.1，ADR D29：投影按 provider 声明与资产覆盖算，不再恒 true） |
| 行情 日K | 行情页 | 「日K」切换：带 `ohlc:true` 重拉快照，渲染 OHLC 蜡烛/柱（canvas，与分时同一图表策略：缺口断线、无数据空态不画假图、hover/键盘读文字摘要 开高低收量）；再点回分时 | `ohlcReason` 存在（能力缺失/不可路由）：`当前数据源不支持日K（原因）` 禁用入口（2026-12-06 V3.1，V31-14：数据侧 2026-12-05 已答，此处为视图消费；volume 缺失显示 `—` 不伪造） |
| 图表 canvas | 行情页 + 总览主图 | 只画真实 `IntradayPoint`；相邻点间隔 > 该序列常规间隔 3 倍即**断线**；悬停十字线与价格/时间；键盘用户读文字摘要（首/末/最高/最低，行情页与总览主图另有 昨收/区间涨跌）。昨收可取到（报价 `previousClose`）时画**昨收基准虚线**（昨收参与定标）、图上标区间最高/最低点、右缘画随最新价移动的**价签**（相对昨收着色）；取色全部走涨跌/语义变量，字号按正文计算样式折算 | 无数据：空态文字，不画坐标轴不画假点；昨收缺失：不画基准线、摘要不显昨收 |
| 日历 范围/重要性/关键词 | 日历页 | `calendar.filter {range, minImportance, keyword}` 后重拉 | 模块关闭：`行情模块未启用` |
| 日历 下一重磅 | 日历页头 + 总览事件卡头 | 未来最近一条 ★≥3 且未公布的事件：`下一重磅 HH:MM（N 分钟/小时后）`，按刷新节奏重渲（不另起定时器） | 没有符合条件的事件：不显示 |
| 日历 星级/前值/预期/公布值 | 事件行 | 只展示；缺失显示 `—`；金十 `affect_txt` 归一成方向码后显**利多/利空** pill（涨跌语义色）；未来 30 分钟内待公布的事件行**临近高亮** | — |
| 快讯 搜索 | 快讯页 | `news.search {keyword}`；A 未实现远程搜索时按钮禁用：`远程搜索未开放，当前只在已加载内容里过滤` / `Remote search unavailable; filtering loaded items only` | 关键词为空禁用 |
| 快讯 摘要展开 | 快讯行 | 有摘要的行整体是 `<details>` 的 `<summary>`（2026-12-07 修订：点整行任意处原生展开 / 再点收起，摘要移到行外全宽块；此前塞在右侧控件区，展开会把 flex-wrap 的行挤成竖排）；「快讯」pill 只是展开指示，展开态高亮；标题里的白名单链接是 summary 内交互元素，点链接不触发展开 | 无摘要的行与过滤中的行保持普通行（不渲染展开结构） |
| 快讯 加载更多 | 快讯页 | `news.more {cursor}` | `hasMore=false` 或无游标：`没有更多了` / `No more items` |
| 设置 总开关 | 设置页 | `settings.update {values:{market_enabled}}`，即时生效并在旁边回显引擎状态 | — |
| 设置 芯片模式/品种 | 设置页 | `chip.set {mode, instrumentId?}`；`events/rotate` 在 A 会被引擎回 `unsupported`，选项照实标注（A 降级为 fixed） | 品种未选时禁用：`先选择品种` / `Pick an instrument first` |
| 设置 涨跌色 | 设置页 | `settings.update {values:{market_color_mode}}`（cn/intl），即时反映到页面根 `data-colormode` | — |
| 设置 刷新间隔 | 设置页 | `settings.update {values:{market_refresh_base_seconds}}`（30–120，输入即时 clamp） | — |
| 设置 数据源开关 | 设置页 | `settings.update {values:{market_providers}}`：JSON 文本 `{"<源 id>":{"enabled":布尔}}`，四源全量（与 `market-config.json` 默认值同构）。底数 = 设置快照 `providers` 的逐源 `enabled`（`values` 不带这个键），叠加已点出去、快照还没回来的开关，只翻当前这一个——连点两个源不会把前一个冲掉。**不写扁平的 `{"<源 id>":true}`**：挂载层只认逐源 `enabled`，结构不符的条目被逐条忽略，纯扁平写入的结果等同全关（2026-12-05 实机：点了不生效；MC-VIEW-20 / MC-VIEW-21 / MC-VIEW-22 / MC-EXT-14 锁定）。恢复默认成功后清掉还没被快照追上的点击意图；旁边恒显准入状态（BLOCKED 的源开关禁用：`该数据源未通过准入审核，启用开关不生效` / `Provider not admitted; the switch has no effect`） | — |
| 设置 凭据 | 设置页 | 口令输入框提交 `credential.set {token}`；成功后只显示「已设置」；清除按钮 `credential.clear {}`；旁注「Token 存在插件自己的私密文件里」（状态条设置面板自 2026-12-07 起也有同款输入框，两处同一份凭据，ADR D33） | 输入去掉首尾空白后 <8 或 >4096 字符禁用：`长度需在 8–4096 字符` / `Length must be 8–4096`（上限 2026-12-13 从 256 放宽：同花顺 API Key 是约 900 字符的 JWE）；长度合规但含空格、换行、中文或其他非可见 ASCII 字符同样禁用：`Token 只能含英文字母、数字和符号（首尾空白会自动去掉）` / `Token may contain only letters, digits and symbols (surrounding spaces are trimmed)`（2026-12-13：凭据要放进 HTTP 请求头，这类字符发不出去）；草稿非空且不过关时，原因不只放在悬停提示里——同时直接写在该行下方（整行宽一行、警示色；空草稿不显示）；登记了官方页的源（金十、同花顺、TickFlow、Finnhub）在「保存」前有「如何设置」按钮，地址写死、不经状态 |
| 恢复默认 | 设置页 | `settings.reset {confirm:true}`；**先勾选确认框**，未勾选时按钮禁用：`确认后才会清除行情配置（不含凭据）` | 未确认 |
| 清除缓存 | 设置页 | `cache.clear {}`；勾选「同时清除保底数据」→ `{confirm:true}` | 未确认复选时只清 L2（按引擎语义），勾选后才带 confirm |
| 诊断「测试连接」 | 诊断页 | `probe {providerId, capability}`（用户显式触发，有界） | 模块关闭 / 该源 BLOCKED：`数据源未准入` / `Provider not admitted` |
| 返回 | 次级页 | 回到之前的分节 | 恒可用 |

## 4. 布局断点

| 宽度 | 总览资产卡 | 主内容（图 / 右栏） | 导航 |
|---|---|---|---|
| ≥ 1000px | 6 列紧凑卡 | 两列 `minmax(0,1.75fr) minmax(290px,1fr)`，图在左、事件与快讯在右 | 单行 |
| 640–999px | 3 列 | 单列（图在上） | 单行 |
| < 640px | 2 列 | 单列；表格折叠非关键字段，保留名称/价格/变化/状态 | Tab 行进入横向滚动容器（`overflow-x:auto`），**页面自身不产生横向溢出** |

最小宽度 360 必须可用：所有卡片 `min-width:0`，长文本省略号；关键操作（启用、刷新、设置）任何断点都可见。
断点只作用于总览页资产卡与主内容列；其余分节单列流式。

## 5. 语义 Token 映射（UI 棘轮零新增指纹）

页面自定义变量**只**把宿主语义变量映射成本页短名，颜色字面量只允许出现在 `var(--x, 回退值)` 的回退位：

```css
:root {
  --mkt-bg: var(--color-background, #ffffff);
  --mkt-card: var(--color-card, #f7f8fa);
  --mkt-card2: rgba(128, 128, 128, 0.06);
  --mkt-fg: var(--color-foreground, #171717);
  --mkt-muted: var(--color-foreground-subtle, #737373);
  --mkt-border: var(--color-border, rgba(128, 128, 128, 0.22));
  --mkt-accent: var(--color-primary, #4c6ef5);
  --mkt-ok: var(--color-success, #2f9e63);      /* 健康状态色：永不随涨跌模式交换 */
  --mkt-warn: var(--color-warning, #b7791f);
  --mkt-err: var(--color-danger, #d0342c);      /* 健康状态色：永不随涨跌模式交换 */
  --mkt-rise: var(--color-danger, #d0342c);     /* cn（默认）：红涨 */
  --mkt-fall: var(--color-success, #2f9e63);    /* cn（默认）：绿跌 */
}
html[data-colormode="intl"] {                    /* intl：只交换这两个，健康色不动 */
  --mkt-rise: var(--color-success, #2f9e63);
  --mkt-fall: var(--color-danger, #d0342c);
}
```

- 主题：默认亮色；`hostContext.theme === "dark"` 时根元素 `data-theme="dark"`，参照现有两视图覆盖
  `--mkt-bg/card/fg/muted/border`（宿主变量不变，只换回退字面量）。
- 字号：body 用 `var(--ui-font-size, 12px)`；其余一律相对单位（`em`/`%`）或继续引用 `var(--ui-font-size…)`，
  不出现裸 px/pt 绝对长度。字族：正文 `var(--font-sans, …)` 开头；数字串号 `var(--font-mono, …)` 开头
  并加 `font-variant-numeric: tabular-nums`。
- 涨跌判定：涨跌颜色由页面按 `changePercent` 符号打 `mkt-up`/`mkt-down` 类（0 或 null 不着色），具体红绿
  由上面的变量交换实现；`quality`/错误/延迟等健康语义只用 `--mkt-ok/warn/err`。
- 图表：`<canvas>` 2D 绘制；线条色取 `--mkt-accent`（中性，不用涨跌色给整条线定性），十字线取 `--mkt-border`。
- 无内联 `<svg>`、无 CDN、无远程脚本；`z-index` 全部 < 1000（toast 用 99）。

## 6. 数据流与可访问性

- 取数：`window.zcode.callTool("market_snapshot", { section, params })`；写操作只走
  `callTool("market_action", { action, …args })`。返回统一经 `structuredContent || res` + 字符串 JSON 兜底解析。
- 订阅：`subscribeResource("ui://market/state")`；`onResourceUpdated` 触发**单飞**重拉当前分节——同一时刻
  至多一个在途快照，在途期间再到的通知合并为读完后的一次（`inflight`/`pending` 双标记，同 context 视图）。
- 主题跟随：`window.zcode.subscribe(ctx => …)` 更新 `data-theme`；`host-context-changed` 由宿主桥转发。
- 键盘：一级导航 `role="tablist"` + roving tabindex；`ArrowLeft/ArrowRight/Home/End` 移动激活 Tab，
  焦点环 `outline: var(--mkt-focus, …)`（回退位字面量）；周期 Tab 同法。禁用控件必带原因（§3）。
- 语言：跟随快照 `locale`（无则宿主 `hostContext.locale`），`zh*` → 中文，否则英文；所有文案双语成对维护。

## 7. 不可信文本与链接规则（总纲 §5.7 的页面侧落地）

1. **动态文本一律 `textContent` / 文本节点**：页面脚本不调用 `innerHTML` / `insertAdjacentHTML` /
   `document.write`；不创建 `<img>`/`<iframe>`/`<script>`/`<style>`（样式集中在文件头 `<style>`）。
   新闻标题、摘要、日历事件名、错误消息、来源署名……全部当纯文本。
2. **链接只允许 `https:` 且主机名命中页内常量白名单**（数据源官方域，按「等于或以 `.域` 结尾」匹配）：
   `eastmoney.com`、`jin10.com`、`finance.sina.com.cn`、`sina.com.cn`、`tencent.com`。
   不满足 → 按**纯文本**渲染 URL（可复制、不可点击）。链接恒带 `rel="noopener noreferrer"` + `target="_blank"`。
3. 不加载远程脚本、字体、CDN；页面不发起任何直连网络请求（数据只经 `market_snapshot`）。

## 8. 视图消费投影（页面侧最小契约）

`market_snapshot` 的返回形状由挂载模块（02+06）产出；页面按**防御式最小字段**消费，字段缺失按
「未知/空」处理，绝不合成的字段：`module.enabled`、`sources.approved`、`data`、`error.code`、
`quality.{status,freshness}`、`locale`、`prefs.colorMode`。分节数据形状（页面消费口径，如与挂载模块
实现冲突以实现为准并回改本表）：

- `overview.data`：`{ assets:[{instrumentId,name,symbol,quote|null,quality,source|null,error|null}]（`quote` 是报价对象本身：挂载层已拆开引擎 `quote.batch` 的逐项信封，单项失败进 `error`；`watchlist.data.items[]` 同）, chart:{instrumentId,name,points,range,quality,source}|null, events:[CalendarEvent], news:[NewsItem], pending?:["calendar"|"news"]（v678 懒加载：慢腿超 1.5s 预算先回占位，块空且在 pending 里显「加载中」；引擎结算成功后唤重投补齐，失败不唤） }`。自选超过 32 个时分批查询，每个品种的 `quality` / `source` / 整批错误取自己所在的那一批；整批失败时该批的每个品种都带整批的错误码，不再一律「暂无可用数据」（MC-EXT-16 / MC-EXT-17）。
- `watchlist.data`：`{ items:[{…asset, pinned, group}], catalog:[{instrumentId,name,symbol}], limits:{max,highFreq} }`
- `quotes.data`：`{ instrument, quote|null, ranges:[{range:"1h"|"4h"|"1d", supported, reason?}], intraday:{range,points,quality,source}|null, ohlc:{interval:"1d",bars:[{timestamp,tradingDate?,open,high,low,close,volume}],quality,source}|null, ohlcReason?:string }`（2026-12-06 V3.1 增补，ADR D29：`ranges[].supported` 由引擎能力矩阵推导——挂载层不再恒 `supported:true`；`ohlc` 仅在快照入参带 `ohlc:true` 时返回，`bars` 为空且能力缺失时 `ohlc:null` + `ohlcReason`（「当前数据源不支持日K」类原因），页面据此禁用「日K」入口并给原因；`volume` 缺失为 `null` 不伪造；日线 `timestamp` 是交易日 UTC 零点。**bar 不带 per-bar `tradingDate` 字段**（2026-12-06 Round-1 审查 P1 修订：旧增补行宣称 `tradingDate?` 是规格漂移——引擎只在信封 `timing.tradingDate` 提供，引擎与投影都不逐根填充）；页面显示日期一律按 timestamp 的 **UTC 日历日**取（UTC 零点所属 UTC 日期 = 交易日，与本地时区无关——用本地时区 getter 会在 UTC 以西时区倒退一天））
- `calendar.data`：`{ range, events:[CalendarEvent] }`；`news.data`：`{ items, cursor|null, hasMore }`
- `settings.data`：`{ values, credential:{hasKey}, providers:[{id,enabled,admission}] }`
- `diagnostics.data`：`{ health:HealthSnapshot|null, notes:[string] }`（`latency.p50Ms/p95Ms` 为 null 时显示
  「未知（暂无样本）」，**不得显示 0**）

## 9. 验收矩阵（门禁 G12 六页状态与操作、G13 不可信文本渲染与零假按钮）

| 用例 | 覆盖 | 门禁 |
|---|---|---|
| `[MC-VIEW-01]` 启动请求总览并按（假）数据渲染资产卡 | 取数链、卡片渲染 | G12 |
| `[MC-VIEW-02]` 无数据空态，不画任何假点 | 空态、canvas 零绘制 | G13 |
| `[MC-VIEW-03]` 模块关闭显示启用入口，不自动触发写动作 | D 现状、零假动作 | G12 G13 |
| `[MC-VIEW-04]` 标题含 `<img onerror>`、`<script>` 只按文字渲染 | 不可信文本 | G13 |
| `[MC-VIEW-05]` 链接策略（http/javascript/非白名单→纯文本；白名单 https→noopener 链接） | 链接白名单 | G13 |
| `[MC-VIEW-06]` 图表只画真实点、缺口断线、无数据空态 | 图表诚实性 | G13 |
| `[MC-VIEW-07]` 周期 Tab 能力不可用时禁用并带原因 | 禁用原因 | G12 |
| `[MC-VIEW-08]` 涨跌色按符号与颜色模式（cn/intl）交换，健康色不交换 | 语义色 | G12 |
| `[MC-VIEW-09]` 窄屏 Tab 横向滚动、页面无横向溢出 | 断点 | G12 |
| `[MC-VIEW-10]` 键盘方向键切换 Tab，禁用控件有原因 | 可访问性 | G12 |
| `[MC-VIEW-11]` 多次更新通知只触发一次重拉（单飞） | §6 | G12 |
| `[MC-VIEW-12]` 设置页各控件 `market_action` 参数正确；恢复默认与清缓存需确认 | 写路径 | G12 |
| `[MC-VIEW-13]` 诊断页零样本显示未知，不冒充 | 诊断诚实性 | G13 |
| `[MC-VIEW-14]` 未配置/额度不足/不支持/引擎加载失败（不说成「数据源不支持」）/离线保底/无已准入源文案可辨 | §2 状态表 | G12 |
| `[MC-VIEW-15]` 凭据「保存」跟着输入走：去掉首尾空白后 <8 或 >4096 字符禁用并报长度；长度合规但含空格、换行、中文或其他非可见 ASCII 字符同样禁用并报字符要求（点击处理自己再判一次，不提交）；草稿非空且不过关时原因直接显示在该行下方；都合规时可点并只提交一次 `credential.set`，提交的是去掉首尾空白后的 Token（930 字符的同花顺 Key 原样整串提交）；提交后输入框清空 | §4 设置凭据 | G12 |
| `[MC-VIEW-16]` 自选目录搜索随输入在本地过滤（名称或代码，大小写不敏感），重渲染后保留输入，「添加」提交对应 `instrumentId` | §4 自选添加 | G12 |
| `[MC-VIEW-17]` 自选分组以纯文本徽标显示，输入框带出当前分组；改动提交 `watch.group`（带 `instrumentId`，截到 32 字符，清空即清除；去空白在挂载层 MC-EXT-06d） | §4 自选分组 | G12 |
| `[MC-VIEW-30]` 快讯摘要整行展开：带摘要的行 details 包整行、summary 即行本身（整行可点）、摘要是行外全宽块且不进右侧控件区；无摘要行与过滤态保持普通行 | §3 快讯摘要 | G12 |

离线视觉取证（harness 截图，非实机证据）与测试编号同见 `tests/extension-view-market.test.cjs` 文件头与
QA 目录 README。
