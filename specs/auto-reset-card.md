# 自动使用 5 小时额度重置卡（auto-reset-card）

状态：草案 v1（feat/auto-reset-card）。所有者：quota-client（主进程热换）。渲染端 v1 只读状态，不新增设置 UI（后置）。

## 0. 背景与目标

BigModel 个人套餐 5 小时窗口已用达到阈值、距自然重置还远、且手头有即将过期的 5 小时重置卡时，自动核销一张卡立即恢复额度，避免「卡到期作废 + 窗口耗尽干等」。

宿主先例（2026-12-04 逆向 `/Applications/ZCode.app/Contents/Resources/app.asar` 的 `BigModelUsageQuotaProvider`）：宿主桌面端自带「可重置额度」弹窗与 `useCodingPlanReset`，且存在 `coding-plan-reset-autoplay` 协调器（复用幂等键重试、用后轮询 status 确认 completed）。本功能是同一能力的**显式 opt-in** 插件版本，触发条件自定义。

## 1. 端点契约（宿主同族，全部复用现有 reset 链凭据）

- **核销**：`POST https://zcode.z.ai/api/v1/coding-plan/reset/use`
  - Headers 与现有 `reset/status` 完全同款（`resolveResetCred` 产物）：
    `Authorization: Bearer <zcodejwttoken>`、`X-Bigmodel-Authorization: <OAuth 裸 token>`、`Bigmodel-Target-Type: PERSONAL`、`content-type: application/json`。
  - Body：`{"idempotency_key":"<trim 后非空且 ≤64 字符>","reset_type":"FIVE_HOUR"}`。**无 recordId**——服务端自选卡（宿主 UI 语义为最快过期优先；插件不指定卡，选卡语义归服务端）。
  - 成功：信封 `code === 0` 或 `200`（`success !== false`）且 `data.used === true`（权威判定；宿主 schema 为 literal true，`used:false` 按失败处理）。
  - 超时 15s（对齐宿主 `qi=15e3`）；AbortController 随 dispose 中止。
  - `reset_type` 枚举仅 `FIVE_HOUR`/`WEEK`（宿主侧校验同款）；本功能 v1 只发 `FIVE_HOUR`。
  - 幂等键：每次「决定开火」生成 `crypto.randomUUID()`；**C 类不确定失败（超时/网络断）保留同一把键**退避后重试一次（宿主 autoplay 同款），确认成败后丢弃。
- **决策输入（两条既有链，不再依赖网页 bigmodel.cn 列表端点）**：
  - `GET bigmodel.cn/api/monitor/usage/quota/limit` → `windows.fiveHour = {percent, resetsAt}`；
  - `GET zcode.z.ai/api/v1/coding-plan/reset/status` → `fiveHour[]`（expireAt 升序）+ `lastUsedAt`（新增解析 `latest_five_hour_reset_history.used_at`，秒/毫秒自适应；服务端「上次核销」事实，冷却锚点）。

## 2. 配置（运行目录 config.json 顶层 `auto_reset_card`，缺省=关）

quota-client 自读 `runtimeDir/config.json`（只读；mtime+size 缓存，同毫秒等大小重写可能短暂读旧值、下次写入自愈；缺失/损坏/非对象一律按「关闭」fail-closed，不静默重建）。设置 UI 与写动作后置（到时经 inject-main 白名单动作走 updateConfig 事务）。

| 键 | 含义 | 默认 | 范围 |
|---|---|---|---|
| `enabled` | 总开关，仅 `=== true` 生效 | `false` | bool |
| `dry_run` | 验证模式：完整判定与复核但**绝不发写请求**，只记决策 | `false` | bool |
| `min_used_percent` | 5h 已用百分比下限 | `98` | [50,100] 整数 |
| `min_reset_remain_min` | 距自然重置需**大于**该分钟数（快重置就不烧卡） | `120` | [0,300] 整数 |
| `max_card_expire_min` | 卡距到期需**小于**该分钟数；`0`=不限（仅要求未过期） | `120` | [0,43200] 整数 |
| `cooldown_min` | 核销成功后的本机冷却分钟数 | `10` | [1,300] 整数 |
| `high_water_poll_sec` | 高水位提频轮询下限（秒） | `60` | [60,600] 整数 |

- 阈值三键（`min_used_percent`/`min_reset_remain_min`/`max_card_expire_min`）非法时 **fail-closed 暂停触发**并在状态标 `configError`，绝不静默回退默认值替用户按非预期阈值烧卡；`cooldown_min`/`high_water_poll_sec` 越界钳位到范围。

## 3. 触发决策（纯函数 `evaluateAutoReset`，全部可单测）

前置门控（任一不满足即返回对应 skip 原因，不发请求）：
1. `cfg.enabled === true` 且阈值合法；`dry_run` 不改变判定只改变动作。
2. `quotaOn() && resetOn()`（额度/重置卡两开关都开）。
3. BigModel 个人 OAuth：额度源 `bigmodel` 条目 `cred.source === "host"`（排除 env/secrets/apiKey 跨账号错配）；reset 链凭据非团队（`!cred.team`）且 oauth+jwt 齐全。
4. 新鲜度：额度条目 `status==="ok"` 且 `!stale` 且 `windows.fiveHour` 存在；reset status `status==="ok"` 且 `!stale`。

三条件（严格 AND，边界开闭固定）：
1. `Number.isFinite(percent) && percent >= cfg.min_used_percent`；
2. `resetsAt` 为有限数 且 `(resetsAt - now) > cfg.min_reset_remain_min * 60000`——刚重置完 `resetsAt` 缺失（`null`）时**恒不触发**；`min_reset_remain_min=0` 时仍要求严格 `> 0`（已过期窗口不触发）；
3. 存在卡满足 `expireAt - now > CARD_SAFETY_MS(5000)` 且（`max_card_expire_min === 0` 或 `expireAt - now < cfg.max_card_expire_min * 60000`）。

冷却与互斥（任一命中即 skip `cooldown`/`frozen`/`busy`）：
- 本机：`now >= cooldownUntil`（成功核销后设 `now + cooldown_min*60000`）；
- 服务端：`lastUsedAt` 可解析时要求 `now - lastUsedAt >= cfg.cooldown_min * 60000`（热换/重启后内存冷却丢失仍有服务端事实兜底）；
- 未冻结（A 类错误或连续 3 次 C 类后冻结；凭据指纹变化或开关重开解冻）；
- 无在途核销（单飞锁）。

## 4. 执行器（两段新鲜复核 + 单飞）

1. 任一链结算后评估命中 → 取单飞锁 → **实时**重查 `quota/limit` 与 `reset/status`（复用各自 fetch 路径，不走套餐 5min / 重置 2min 稳态缓存）→ 复跑 `evaluateAutoReset` → 仍命中才 POST `/use`。复核失败/不命中/凭据变化/dispose → 放弃并释放锁；**POST 前再重解析一次凭据并比对指纹**，变化按本地否决处理（弃键、不计失败）。
2. `dry_run=true`：在结算首评命中后记录「将触发」决策（含当时 percent/重置剩余/最早卡到期剩余）并止步，**不演练两段复核腿、绝不发写请求**（复核与 POST 腿已由真实核销验证）。
3. 成功：写冷却、记 `lastResult={ok:true,at,resetType:"FIVE_HOUR"}`（无凭据、无服务端 id）、立即 force 刷新额度与 reset 两条链并 `onUpdate()` 推送；此后由新鲜 status 看到卡数减少。
4. 失败分级：
   - **A 类（冻结）**：HTTP 401/403，或业务 msg 含 登录/token/凭据/鉴权。冻结至凭据指纹变化或开关重开；
   - **B 类（单卡状态）**：业务 msg 含 不可用/已使用/过期/不存在/刷新（2026-12-04 实测样本：「指定的重置次数不可用，请刷新后重试」）。不冻结，短退避 2min 并 force 刷 status 重判；
   - **C 类（网络/超时/429/未知）**：同幂等键退避重试一次；仍失败计连续失败，2 连续 C 类退避 10min，3 连续冻结止损。
5. 网页端点 `bigmodel.cn/api/biz/customer-package-reset/use` **不采用**（需 recordId/浏览器会话，无宿主授权先例）；实测其裸头可通、业务失败为 `HTTP 200 + code 400 + success:false`——该形状知识已用于分类器设计，链路不用它。

## 5. 保活与高水位提频

**保活（2026-12-04 真机实证的必需项）**：`activeSet()` 在 `auto_reset_card.enabled === true && quotaOn() && resetOn()` 且本机有 BigModel 个人 OAuth + `zcodejwttoken`（非团队）时，把裸 `bigmodel` 源并入轮询集并补 `{family:"bigmodel"}` 上下文——焦点 pane 切到别的模型（实测：切 MiniMax 后 bigmodel 被 `deactivateSource` 撤销、判定恒 `stale_data`）也继续轮询，否则「卡快到期就烧掉」静默失效。⚙ 显式禁用（`enabled:false`）、`quota_enabled`/`reset_badge_enabled` 关闭、团队模式、无宿主 OAuth 一律不保活；chip 主显仍跟随 pane 归属（`primaryId` 不变），保活只影响轮询集。

**高水位提频**

`enabled && !frozen && !cooldown && percent >= min_used_percent - 8 && 存在(未过期卡 && (max_card_expire_min===0 || 剩余 < max+60min))` 时，bigmodel 源结算 `nextAt = doneAt + max(60_000, cfg.high_water_poll_sec*1000)`（封顶不超 `TTL_MS`）；条件消失恢复套餐窗稳态节奏（2026-12-05 起为 5 分钟，随 `TTL_MS`）。只调 nextAt，**不新增常驻定时器**（实际节拍仍由既有 60s 兜底 tick 与活跃推送驱动）；其他源不受影响。

## 6. 状态下发与隐私

- 额度 view 顶层新增 `autoReset: {enabled, dryRun, frozen, frozenReason, configError, cooldownSec, lastDecision, lastResult}`（`cooldownSec`=冷却剩余秒数，实现以 `autoResetView()` 为准）——纯摘要，**无凭据、无幂等键、无服务端 id**；渲染端判空不渲染（热文件先于后端部署时安全）。
- 决策/诊断日志只记状态码、分类与脱敏 msg 摘要（≤80 字符）；幂等键不进日志。

## 7. 与宿主 autoplay 的并发

宿主自己的 autoplay/用户手点与本插件可能同窗竞态：两段新鲜复核把窗口压到秒级，残余风险（双方同刻各烧一张）接受并在本节声明；核销后双方都从新鲜 status 收敛。

## 8. 非目标（v1）

周卡/WEEK、团队套餐、Z.ai 家族、`/opportunity` 自动申请、网页核销端点、设置 UI（后置）、远端/MCP/CLI 暴露。

## 9. 验收场景（tests/quota-auto-reset.test.cjs）

1. 边界：percent 97/98/100；resetsAt null / 恰好等于阈值（不触发） / +1ms（触发）；卡剩余恰等于 `max_card_expire_min`（不触发） / −1ms（触发）；剩余 ≤5s 安全缓冲不触发；`max_card_expire_min=0` 匹配任意未过期卡；7 天内已过期卡（status fiveHour 里的过期条目）不触发。
2. 门控：enabled/dry_run 缺省关；`quotaOn`/`resetOn` 任一关；quota cred source 非 host；团队 reset 凭据；数据 stale；配置损坏 fail-closed。
3. 冷却：本机冷却窗内 skip；`lastUsedAt` 2 分钟前 → 冷却内 skip；热换重建实例（内存冷却清零）后仅凭 `lastUsedAt` 仍拦截。
4. 执行器：缓存命中但实时复核已归零/卡已消失 → 不发 POST；dry_run 全链走完但不发 POST；成功路径 POST body 形状（idempotency_key 长度/两字段）、成功后 force 刷新两条链；信封 `{code:0,data:{used:true}}` 才算成功；`used:false`、code 400 业务错误按 B 类；401 冻结；超时同键重试一次后放弃。
5. 提频：高水位条件进出时 bigmodel nextAt 在 60s 与 TTL_MS 间切换，其他源 nextAt 不变。
