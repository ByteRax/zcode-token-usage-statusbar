# 市场行情中心 · 数据层规格（草案）

> **状态：草案（Draft PR，未接线、未分发）。** 正式的 Market Center V3.0 工作包到位后以其为准修订本文件；
> 与工作包冲突时以工作包为准。本文件只冻结**不依赖 UI 决策的数据层契约**，挂载形态、面板布局、默认开关
> 与代际号一律留待工作包定案（见 §9）。

## 1. 范围

本阶段只交付主进程数据层纯逻辑模块 `market-client.cjs`（分片源码 `src/market/0N-*.cjs`，经零依赖
`scripts/build_market.py` 拼接），**不接线**：

- 不改 `inject-main.cjs`、`overlay.js`、`src/overlay/*`、`config.example.json`、`sync_plugin.py`、`check_all.py`；
- 不登记任何分发清单（`sync_plugin.py` 的 `FILES` 及派生集合、两份 `plugin.json`、`release_*`、`install.py` 等），
  因此不进插件包、不进运行目录、不对用户生效；
- 模块自身不起定时器、不读配置、不写文件；**加载期零 I/O、零网络、零定时器**。

移植来源与许可：品种代码表、各源字段序与坑点注释、金十上游语义、数据源路由移植自
`zcode-jin10-plugins/jin10-market`（MIT，Copyright (c) 2026 yong）；熔断器思路与「缺字段不伪造 0」原则参照
`daily_stock_analysis`（MIT，Copyright (c) 2026 ZhuLinsen）；受限传输层照本仓 `src/pet/03-fetch.cjs` 重写。
两个参考项目都依赖第三方包，这里按本仓约定（Python 3.8+ / Node 零 npm 依赖）重写，不引入任何依赖。

## 2. 数据源与授权

| 源 | priority | 能力 | 覆盖 | 授权 / 凭据 | 上游 |
|---|---|---|---|---|---|
| sina | 1 | `quote`、`kline`（当日分钟线，无游标） | 贵金属/能源（`XAUUSD` `XAGUSD` `USOIL` `UKOIL` `XPTUSD` `NGAS`）、9 个外汇直盘、`HSI`（仅 quote） | 免费免 Key；公开网页接口，**无官方开放协议与 SLA** | `hq.sinajs.cn`（GBK）、`stock2.finance.sina.com.cn` |
| tencent | 2 | `quote`、`kline`（当日分时 + A 股 5 分钟线，无游标） | A 股指数（`000001` `000300` `399001` `399006`）、`HSI`、美股指数（`DJI` `SPX` `NDX`） | 免费免 Key；公开网页接口，**无官方开放协议与 SLA** | `qt.gtimg.cn`（GBK）、`web.ifzq.gtimg.cn`、`ifzq.gtimg.cn` |
| jin10 | 9 | `quote`、`kline`（支持时间游标）、`calendar`（唯一）、`flash`、`searchFlash` | 30+ 全球品种 + 财经日历 + 快讯 | **需用户自备 Bearer Token**（`https://mcp.jin10.com/app/` 申请）；行情数据版权归金十数据所有；按工具计每日额度 | `mcp.jin10.com/mcp`（Streamable HTTP MCP） |
| eastmoney | 10 | `flash`（无关键词搜索） | 7×24 财经快讯 | 免费免 Key；公开网页接口，**无官方开放协议与 SLA** | `np-listapi.eastmoney.com` |

授权口径：三个免费源是公开网页接口，没有授权条款，**不保证可用、不保证字段稳定**——这是合并前必须由
维护者确认的数据授权门禁（§9）。未确认前模块不分发。金十只走用户自己的 Token，缺失时按「未配置」降级，绝不外发密文或猜测凭据。

## 3. 统一数据结构

```js
// 报价：缺失字段一律 null，绝不伪造 0
{ code, name, price, open, high, low, change, changePercent, volume, decimals, time, source }
// 分钟线：升序
{ code, name, klines: [{ time, open, high, low, close, volume }] }
// 日历事件
{ time, title, star, actual, consensus, previous, impact }
// 快讯
{ time, content, url, important }
```

- 品种代码一律大写去空白；`CODES`（名称表）与 `SHORT`（短名表）沿用金十参考 `src/shared/jin10.mjs`。
- `change` / `changePercent` 由**昨收**自算：新浪 `hf_` 用字段 `[7]`（不是 `[3]` 今开）、`fx_s` 用 `[5]`
  （`[10]` 是「点」、`[11]` 单位不统一）；昨收缺失或为 0 时两值为 `null`。
- 新浪 `rt_` 与腾讯 `qt`：优先用上游给的涨跌字段，缺失时由昨收自算；昨收也缺失则为 `null`。
- `decimals`：指数与高价品种 2 位，汇率 4 位；金十按原串小数位。
- 涨跌符号由消费端按 `changePercent` 判定，数据层不写颜色。

## 4. 路由、回退与熔断

1. **按能力路由**：某能力的源链 = 按 priority 升序、声明了该能力、支持该品种、且该 `(源, 能力)` 未被熔断的源。
   源链为空 → `no_source`（不发请求）。
2. **失败回退**：按源链逐个尝试，首个成功即返回 `{ result, source, timeCursor }`；全部失败抛出最后一个错误。
3. **额度熔断**：错误 `code === "quota"` → 把该 `(源, 能力)` 熔断到**北京时间次日 0 点**，其余能力不受影响
   （金十额度按工具分别计算），并经 `onQuota` 通知；免费源接手。
4. **预算让位**：金十本地日预算 `quote 50 / kline 30 / searchFlash 30`，**发起即计**（失败的调用同样计入，
   与金十参考一致），北京时间换日归零；超预算抛 `budget` 并**静默**让位免费源，不计入错误。
5. **无凭据**：未配置金十 Token 时不注册金十源；`calendar()` 直接返回降级结果（`degraded: true`、
   `reason: "no_credentials"`），`flash()` 落到东方财富。
6. `hasFreeKline(code)`：装饰性数据（迷你走势）只在没有免费分钟线源时才允许考虑付费源，由调用方据此跳过。

## 5. 缓存、新鲜度与降级

状态所有者是客户端实例；未来的宿主（`inject-main.cjs`）只管生命周期与配置，渲染端不持有数据。

| 数据 | TTL | 失败时 |
|---|---|---|
| 报价 | 60s | 保留最近成功值并标 `stale: true`；整轮错误写入 `error` |
| 分钟线 | 30s | 同上 |
| 日历 | 12h | 保留最近成功值并标 `stale: true` |
| 快讯 | 30min | 同上 |

- **拉取式（pull）**：模块不起定时器。`refreshQuotes` / `kline` / `calendar` / `flash` 在数据过期时才发起请求，
  未过期直接回缓存；并发的同键请求合并为一次网络调用（防抖动重复打源）。合并表按代际隔离：
  旧代在途请求迟到结算时，不会删除新代的合并键。
- 分钟线以 `minutes` 为目标根数：不支持游标的源一次给够，支持游标的源（金十）按 100 根翻页。缓存命中只看
  TTL——盘中数据不足 `minutes` 根时同样复用，不因根数不够而绕过 TTL 反复打源。
- 快讯累计最多保留 200 条（最新的在前），超出丢弃最旧的。
- 报价缓存最多 64 个品种、分钟线缓存最多 32 个品种，超出淘汰最久未刷新的条目（有金十源时调用方可传
  任意品种代码）。
- **失败不抛**：上游 / 数据错误一律以带 `error` 的结果返回（无缓存时 `degraded: true`），只有入参非法或客户端
  已 `stop()` 才抛。将来的桥接层不必处处 `try/catch`。
- **代际守卫**：`setApiKey()` 与 `stop()` 会中止在途请求；旧代际的在途请求即使迟到结算，也不得写入新状态（含额度通知），也不得把新代缓存当作自己的旧缓存返回，也不得把新代数据当作自己的成功返回。
- 周期调度由宿主在接线阶段按需启动（与 `sysmon-client.cjs` 的订阅制同思路），本阶段不提供。
- 熔断期间保留额度提示，不被「本轮无错误」覆盖。

## 6. 安全边界

1. **出站主机白名单**，且仅此七个：`hq.sinajs.cn`、`stock2.finance.sina.com.cn`、`qt.gtimg.cn`、
   `web.ifzq.gtimg.cn`、`ifzq.gtimg.cn`、`np-listapi.eastmoney.com`、`mcp.jin10.com`。其余一律 `unsupported_host`，不发请求。
   白名单、品种映射表与预算表的查表只认自有属性——`__proto__`、`constructor` 之类的继承属性名不算命中。
2. **逐跳重验**：重定向最多 2 跳，每一跳都必须仍在白名单；303（以及 POST 的 301/302）转 GET 并丢弃请求体，
   307/308 保持原样；**任何重定向跳都不携带凭据类请求头**（`Authorization`、`Cookie`、`Proxy-Authorization`、`Proxy-Cookie`）。解析出的地址必须是公网地址
   （回环、私有、链路本地、组播、未指定一律拒绝）。本机代理环境的 fake-ip（`198.18.0.0/15`）按
   `src/pet/03-fetch.cjs` 的既有规则放行——这类地址由本机代理接管，不是内网。
3. **有界读取**：单请求超时 8 秒；响应体上限 报价 256KB / 分钟线 1MB / 快讯 512KB / 金十 1MB，超限即断开；
   2xx 均视为成功（金十 MCP 的通知返回 202）。
4. **凭据只在内存**：Token 仅作为金十请求的 `Authorization` 头；错误对象、`sourcesInfo`、`snapshot()`、
   日志回调里不得出现 Token——脱敏只允许 `sk-…` 一种形式；上游错误消息若原样回显 Token，对外前一律替换，
   且裸客户端与源适配器两层各自独立清洗；响应体解析失败的消息（带响应体片段）同样清洗。
5. **解析失败不抛未捕获异常**：GBK 解码失败、JSON 异常、字段缺失一律转成带 `code` 的 `SourceError`。
6. **不读环境变量**：模块本体不读 `process.env`（Mock 模式经 `opts.mock` 显式开启）；只有命令行入口
   `node market-client.cjs --smoke` 读 `JIN10_API_KEY` / `JIN10_MOCK`。
7. **东财翻页游标**只接受 `[0-9A-Za-z ._,:+-]`、最长 64 字符，其余 fail-closed 不发请求（实测真实游标为纯数字串）。

## 7. 接口

```js
// market-client.cjs（构建产物）
module.exports = {
  createMarketClient(opts),   // 工厂；加载期零副作用
  _internals,                 // 解析器、SourceManager、常量，供测试
};

const mc = createMarketClient({
  apiKey,        // 可选；空 = 不注册金十源
  mock,          // 可选；true / "ok" / "quota" / "badkey" / "down" → 全部数据源走确定性离线 Mock，零联网
  now,           // 可选；() => 毫秒，默认 Date.now（测试用）
  transport,     // 可选；注入传输实现（测试零联网）
  lookupImpl,    // 可选；注入 DNS 解析（测试零联网）
  log,           // 可选；日志回调
});

await mc.refreshQuotes(codes);        // → { ok: [code], failed: [{ code, error }], error }；单次最多 32 个品种，缺省为默认自选
await mc.kline(code, minutes);        // → { code, name, minutes, bars, at, source, stale, error }；minutes ∈ [60,120,240]
await mc.calendar();                  // → { events, at, today, stale, degraded, reason, error }
await mc.flash({ more, keyword });    // → { items, at, hasMore, nextCursor, source, stale, degraded, reason, error }
mc.snapshot({ codes });               // → { at, quotes, stale, error, quota, sources }（纯读，不发请求）
mc.hasFreeKline(code);                // → boolean
mc.sourcesInfo;                       // → [{ name, priority, capabilities, disabledUntil, disabledCaps, usage }]
mc.setApiKey(key);                    // 换 Key：中止在途请求并关闭旧管理器，重建金十源，清空熔断与全部缓存
await mc.stop();                      // 中止在途请求，幂等
```

- `reason`：无凭据 = `"no_credentials"`；上游失败且无缓存 = `"quota"`（额度熔断，含熔断存续期内日历不可用）或 `"error"`。
- `snapshot().quotes` 的每项是报价加 `stale` / `at`；尚未取到的品种为 `{ code, name, pending: true }`。
- 并发同键请求合并：报价按品种、分钟线按 `(品种, minutes)`、日历一键；快讯不合并（重复页按 `time|content` 去重）。

命令行入口（仅用于技术验证，不写盘）：`node market-client.cjs --smoke [--mock] [--json]`。
对默认自选跑一次 `refreshQuotes`，逐品种打印 `代码 名称 价格 涨跌% 源`；Mock 模式首行标注
`(mock 模式：离线确定数据，非真实行情)`，JSON 模式带顶层 `mock` 布尔；至少一个品种成功退出码 0，否则 2。

## 8. Mock 契约

`opts.mock` 为真时全部数据源换成确定性的离线实现（价格由代码哈希与分钟数推导），**零联网**：

- `true` / `"ok"`：正常数据；
- `"quota"`：金十所有调用返回「今日该工具调用次数已达上限」（测熔断）；
- `"badkey"`：金十返回「API Key 无效」（测错误提示）；
- `"down"`：全部数据源不可用（测全失败降级与命令行退出码 2）；
- 免费源在 Mock 下也返回确定数据，日历与快讯同样有固定样本；路由语义与真实模式一致。

## 9. 未验证项与待定决策

| 项 | 状态 | 说明 |
|---|---|---|
| Market Center V3.0 工作包 | **缺失** | 指定路径实为 Smart Pet 3.0 工作包；本规格是待其确认的提案 |
| 挂载形态 / 面板布局 / 芯片 / 设置分区 / MCP 工具 / 默认开关 | 待定 | 必须由工作包定案，本阶段不实现 |
| 代际号（`VERSION` 台账） | 待定 | 接线时按实时合入顺序顺延 |
| 分发登记（6 处清单、`check_all.py`、`sync_plugin.py`） | 待定 | 随接线一并登记 |
| 金十真实协议 | **未验证** | 本机无合法 Token；仅按金十参考与 MCP 规范实现，以 Mock 传输测试，待真实账号校准 |
| 免费源数据授权 | **门禁未过** | 公开网页接口无授权条款，需维护者确认后才可分发 |
| 免费源可用性 | 单次验证 | 2026-12-04 03:37（北京时间）自本机验证：7 个端点全部 HTTP 200，延迟 88~310ms；新浪不带 `Referer` 返回 403。仅代表验证时刻与该网络环境 |
| 东财游标字符集 | 单次验证 | 实测 `sortEnd` 为纯数字串；白名单外的字符（如 `/`、`%`）一律拒绝（fail-closed），字符集待真实联调确认 |
| 真实 socket 路径 | 单次验证 | 2026-12-04 04:25（北京时间）自本机以最终产物真实走 DNS 守卫 + https 传输：报价 6/6、三条 240 根分钟线、快讯两页全部成功（见 PR 正文）。仅代表该时刻与网络环境；接线时按 `.zcode/rules/tests.md` §4 实机验收 |

## 10. 验收场景

| 编号 | 场景 | 期望 |
|---|---|---|
| M01 | 加载产物 | 零网络、零定时器、零文件读写 |
| M02 | 构建一致性 | `market-client.cjs` 与分片拼接结果逐字节一致 |
| M03 | 品种代码 | 小写 / 带空白归一；未知代码各源均 `unsupported` |
| M03b | 原型链 | `__proto__` / `constructor` 等继承属性名既不是主机也不是品种 |
| M04 | 新浪 `hf_` 解析 | 涨跌用 `[7]` 昨收；`[3]` 今开不参与涨跌 |
| M05 | 新浪 `fx_s` 解析 | 涨跌用 `[5]` 昨收自算，忽略 `[10]` `[11]`；今开为 `null` |
| M06 | 新浪 `rt_` 解析 | 恒指名称/现价/涨跌字段正确 |
| M07 | 腾讯 `qt` 解析 | GBK 解码；`~` 字段序正确；`none_match` 跳过 |
| M07c | 新浪请求头 | 报价与分钟线请求都带 `Referer` |
| M08 | 腾讯分时 | `HHMM 价格 量` 行解析、按日期补全时间戳、升序 |
| M08b | 分钟线窗口 | 免费源 `minutes=240` 返回 240 根，不被截成 100 |
| M09 | 东方财富快讯 | `code !== "1"` 报错；`sortEnd` 作为下一页游标 |
| M09b | 东财游标 | 字符集受限；不安全游标 fail-closed 零请求 |
| M10 | 缺字段 | 任一数值缺失时为 `null`，不是 `0` |
| M11 | 路由 | 报价先新浪后腾讯；`HSI` 报价落新浪、分时落腾讯 |
| M12 | 回退 | 首选源网络错误 → 落到下一源并回报实际 `source` |
| M13 | 全部失败 | 缓存保留旧值并标 `stale` |
| M13b | 失败不抛 | 无缓存时 `kline` / `calendar` / `flash` 上游失败返回 `error` 与降级结果，不 reject |
| M14 | 额度熔断 | 金十 `quota` 只熔断该能力到北京时间 0 点，其余能力可用 |
| M14b | 熔断期日历 | 日历熔断存续期内 `reason` 为 `quota` |
| M14c | 跨北京时间 0 点 | 熔断自动解除、预算归零 |
| M15 | 预算让位 | 超日预算抛 `budget`，静默回退，不计错误 |
| M15b | 预算计数 | 发起即计，失败调用同样计入 |
| M16 | 无凭据 | 不注册金十源；`calendar()` 不发请求并降级；`flash()` 落东方财富 |
| M17 | TTL | 未过期不发请求；过期才发；并发同键只发一次 |
| M17b | TTL 与根数 | 盘中只有 30 行时 TTL 内再次调用不发请求 |
| M17c | 快讯缓存 | 30 分钟 TTL 门；`{more}` 翻页与去重 |
| M17d | 并发窗口 | 不同 `minutes` 的并发分钟线请求不合并 |
| M17e | 快讯上限 | 最多 200 条且保持最新在前 |
| M17f | 快照占位 | 未取过的品种为 `pending` |
| M17g | 合并表代际 | 旧代在途请求迟到结算时，不删除新代的合并键 |
| M17h | 缓存上限 | 报价缓存最多 64 个品种、分钟线缓存最多 32 个品种，超出淘汰最久未刷新的条目 |
| M18 | 主机白名单 | 非白名单主机 `unsupported_host` 且零请求 |
| M18b | 重定向语义 | 重定向跳不携带凭据类请求头（含 `Proxy-*`）；303 转 GET 丢弃请求体 |
| M19 | 重定向 | 跳到非白名单主机被拒且零外发；白名单内跳转放行且不超过 2 跳 |
| M20 | 解析地址 | 私有/回环地址被拒；fake-ip `198.18.x` 按既有规则放行 |
| M21 | 响应上限 | 超限响应被断开并报 `too_large` |
| M22 | 凭据 | Token 不出现在错误、`sourcesInfo`，`snapshot()`，日志中 |
| M22b | Token 清洗 | 上游错误消息回显 Token 时对外一律替换为 `sk-…` |
| M22c | 两层清洗 | 裸客户端与源适配器各自独立清洗 |
| M22d | 解析错误清洗 | initialize 返回畸形 JSON（错误消息带响应体片段）且回显 Token 时，裸客户端的错误消息已清洗 |
| M23 | Mock | `ok` / `quota` / `badkey` 行为确定且零联网；`down` 见 M25c |
| M24 | 生命周期 | `stop()` 后在途请求中止、无残留句柄，测试进程不挂起 |
| M25 | 命令行 | `--smoke --mock` 离线退出码 0；输出不含 Token |
| M25b | 命令行标注 | `--smoke --mock` 首行标明是 mock 数据 |
| M25c | 退出码 | 全部失败时 `--smoke` 退出码 2 |
| M26 | 换 Key | `setApiKey` 中止在途（旧请求以 `cancelled` 结束）、关闭旧管理器，快照仍是 `pending`；新代正常写回 |
| M26b | 换 Key 期间的一轮报价 | 被 `setApiKey` 取消的旧一轮报价如实报失败，取消错误不写进新状态 |
| M26c | 换 Key 期间的额度结算 | 旧代迟到的额度结算不挂回新状态 |
| M26d | 换 Key 期间的失败 | 旧代的失败按降级返回，不把新代缓存当自己的旧缓存 |
| M26e | 换 Key 期间的迟到成功 | 旧代迟到的成功不写进新代缓存（日历 / 分钟线 / 报价 / 快讯）；报价与快讯按 `cancelled` 结束 |
| M26f | 换 Key 期间的迟到失败 | 旧代的失败不把新代的新鲜报价标成 `stale` |

门禁映射：M01–M26 由 `tests/market-*.test.cjs` 覆盖；变异验证另跑，确认关键守卫被测试真正抓住。
