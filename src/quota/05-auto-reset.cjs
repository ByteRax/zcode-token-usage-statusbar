/* ---------- 自动使用 5 小时重置卡：配置规范化 + 触发决策纯函数层 ----------
 * 规格 auto-reset-card.md（git 历史）。本分片无 I/O、无定时器、无网络；状态与执行器在
 * 05-scheduler-and-exports.cjs（两段新鲜复核、单飞、幂等键、A/B/C 分级止损）。
 * 端点为宿主同族 POST zcode.z.ai /api/v1/coding-plan/reset/use（body 只有 idempotency_key
 * + reset_type，服务端自选卡——总是核销最早到期的一张；与宿主
 * BigModelUsageQuotaProvider.useCodingPlanReset 同款），
 * 鉴权与既有 reset/status 完全同款（Bearer zcodejwttoken + 裸 X-Bigmodel-Authorization）。 */

const AUTO_CARD_SAFETY_MS = 5000;          // 到期安全缓冲：剩余 ≤5s 的卡不选（防在途过期）
const AUTO_MIN_USED_PERCENT = 50;          // 已用额度下限：一张卡至少换回半个窗口才值得主动核销
const AUTO_END_MS = 3 * 60 * 1000;         // 窗口末尾收割：距自然重置 ≤3 分钟时，本窗已用就是峰值
const AUTO_DEADLINE_MS = 30 * 60 * 1000;   // 临期兜底：卡只剩 30 分钟时不再等高水位
const AUTO_MIN_GAIN_PERCENT = 1;           // 收割/兜底的最低已用（0% 用卡等于白烧）
const AUTO_POLL_LEAD_MS = 10 * 60 * 1000;  // 提频提前量：收割/兜底窗口前 10 分钟转入快查
const AUTO_POLL_FLOOR_MS = 30 * 1000;     // 高水位提频地板（= high_water_poll_sec 的配置下限，v621 起 60s→30s）
const AUTO_USE_TIMEOUT_MS = 15 * 1000;     // /use 超时（对齐宿主 qi=15e3）
const AUTO_RETRY_BASE_MS = 2 * 60 * 1000;  // B 类短退避 / C 类首次同键重试退避
const AUTO_GIVEUP_MS = 10 * 60 * 1000;     // C 类连续 2 次后的长退避
const AUTO_CONSEC_FAILS_FREEZE = 3;        // C 类连续失败冻结阈值（止损，防异常风暴）
const AUTO_RESTART_SLACK_MS = 60 * 1000;   // 翻窗判定裕量：额度源 resetsAt 前跳超过它才算窗口重启（滤服务端秒级抖动）

function clampAutoInt(v, lo, hi, def) {
  if (typeof v !== "number" || !Number.isFinite(v) || Math.round(v) !== v) return def;
  return Math.max(lo, Math.min(hi, v));
}

/* config.json 顶层 auto_reset_card 规范化：缺省/非对象=全默认（关）。
 * 阈值两键（min_used_percent/max_card_expire_min）非法时
 * thresholdsValid=false → 决策 fail-closed 暂停触发，绝不静默回退默认值替用户烧卡；
 * cooldown/high_water 越界按范围钳位。
 * min_used_percent 现在是「主动核销」门槛（已用达到即核销，不看卡还有多久到期），下限 50：
 * 旧规则（只在卡临期时生效）下的 1~49 若照搬，升级后会在已用个位数时把卡烧掉——存量低值配置
 * 按阈值损坏 fail-closed 暂停并在面板提示，改到 50~100 保存即恢复。 */
function normalizeAutoResetCfg(raw) {
  const out = { enabled: false, minUsedPercent: 98,
    maxCardExpireMin: 30, expireGateMode: "and", cooldownMin: 10, highWaterPollSec: 60, thresholdsValid: true, configError: "" };   // 默认 98/30/and（默认且模式：只动 30 分钟内临期卡）
  if (raw === null || raw === undefined) return out;
  if (typeof raw !== "object") return Object.assign(out, { configError: "auto_reset_card not an object", thresholdsValid: false });
  out.enabled = raw.enabled === true;
  const bad = (v, lo, hi) => v !== undefined && v !== null &&
    (typeof v !== "number" || !Number.isFinite(v) || Math.round(v) !== v || v < lo || v > hi);
  const badGate = raw.expire_gate_mode !== undefined && raw.expire_gate_mode !== null &&
    raw.expire_gate_mode !== "or" && raw.expire_gate_mode !== "and";
  /* max_card_expire_min 下限为 1（「卡到期少于」原 0=不限 的语义随用户拍板移除）。存量配置里的 0 属阈值损坏，
   * 走 fail-closed 暂停并在状态行提示——绝不静默钳成 1 分钟（那会让卡只剩 <1 分钟才触发、功能悄悄失灵）。 */
  /* min_reset_remain_min（「距重置超过」）已整键移除（12-05 用户拍板）——存量配置里的残留键不读取、不判损坏（引擎直接无视），
   * 参数保存时由主进程写动作顺带清掉（同 dry_run 先例）。 */
  if (bad(raw.min_used_percent, AUTO_MIN_USED_PERCENT, 100) || bad(raw.max_card_expire_min, 1, 43200) || badGate) {
    out.thresholdsValid = false;
    out.configError = "threshold invalid";
  }
  /* v625：dry_run（试运行模式）v617 已整键移除、引擎不再读取。存量配置里留着 dry_run:true 且开关开着时
   * 同样按配置损坏 fail-closed——只是无视它，会让以为还在试运行的用户真实烧卡。
   * dry_run:false 不拦（本意就是真实模式）；开关关着时不判（功能本就没开，拨开那一刻才拦）；
   * 阈值同时损坏时保留 threshold invalid（先修阈值，保存动作会一并清掉 dry_run）。 */
  if (raw.dry_run === true && out.enabled && !out.configError) {
    out.thresholdsValid = false;
    out.configError = "dry_run removed";
  }
  out.minUsedPercent = clampAutoInt(raw.min_used_percent, AUTO_MIN_USED_PERCENT, 100, 98);
  out.maxCardExpireMin = clampAutoInt(raw.max_card_expire_min, 1, 43200, 30);
  out.expireGateMode = raw.expire_gate_mode === "or" ? "or" : "and";
  out.cooldownMin = clampAutoInt(raw.cooldown_min, 1, 300, 10);
  out.highWaterPollSec = clampAutoInt(raw.high_water_poll_sec, 30, 600, 60);
  return out;
}

/* 运行目录 config.json 自读（只读 + mtime:size 缓存）：quota-client 热换即可生效，
 * 不经 inject-main 冷文件（v1 形态；设置 UI 落地时再迁注入回调）。 */
function createAutoResetConfigReader(runtimeDirOf, readFile) {
  let stamp = null, value = null;
  return function readAutoResetConfig() {
    const dir = typeof runtimeDirOf === "function" ? runtimeDirOf() : "";
    const p = dir ? dir + "/config.json" : "";
    if (!p) return normalizeAutoResetCfg(null);
    let st = null;
    try { st = fs.statSync(p); } catch (e) { }
    const cur = st ? st.mtimeMs + ":" + st.size : "";
    if (value && cur === stamp) return value;
    let raw = null, broken = false;
    try {
      let obj = readFile(p);
      if (typeof obj === "string") obj = JSON.parse(obj);
      raw = obj && typeof obj === "object" ? obj.auto_reset_card : null;
    } catch (e) { broken = true; }
    value = broken
      ? Object.assign(normalizeAutoResetCfg(null), { configError: "config unreadable", thresholdsValid: false })
      : normalizeAutoResetCfg(raw);
    stamp = cur;
    return value;
  };
}

/* 最早到期且未过期的卡（服务端 /use 总是核销它）距到期的毫秒数；没有可用卡返回 null。
 * 取最小剩余而不依赖数组升序：过期条目与非法条目混在列表里时结果仍然确定。 */
function autoFirstCardRemainMs(cards, nowMs) {
  let min = null;
  for (const card of cards || []) {
    if (!card || typeof card.expireAt !== "number" || !Number.isFinite(card.expireAt)) continue;
    const rem = card.expireAt - nowMs;
    if (rem > AUTO_CARD_SAFETY_MS && (min === null || rem < min)) min = rem;   // 已过期或安全缓冲内的不选
  }
  return min;
}

/* 触发决策（纯函数）。input = {
 *   cfg, nowMs, quotaOn, resetOn,
 *   quota: {status, stale, credSource, isTeam, fiveHour:{percent,resetsAt}|null}|null,
 *   reset: {status, stale, isTeam, hasOauthJwt, cards:[{expireAt}], lastUsedAt}|null,
 *   guard: {cooldownUntil, frozen, inFlight} }
 * 返回 {ok:true, decision:{percent, resetRemainMs, cardRemainMs, via}} 或 {ok:false, reason}。
 *
 * 一张卡换回的额度 = 核销那一刻的已用百分比（官方 FAQ：用卡后重置周期从使用时刻重新起算），
 * 所以三条规则都朝「尽量等已用高」排，任一满足即核销（via 记命中的那条，供记录弹框解释原因）：
 *   used     已用 ≥ min_used_percent：立即核销，不看卡还有多久到期（被限流时即刻解锁）；
 *   end      最早到期的卡进入盯盘窗口（剩余 < max_card_expire_min）且距自然重置 ≤ AUTO_END_MS：
 *            本窗已用是峰值，旧窗口反正要结束，此刻核销没有机会成本；
 *   deadline 最早到期的卡只剩 < AUTO_DEADLINE_MS：不再等高水位，先把卡用掉不让它作废。
 *   end 与 deadline 都要求已用 ≥ AUTO_MIN_GAIN_PERCENT（0% 用卡等于白烧）。
 * 两条外部前提（仓库内不可证伪，依据如下）：「用卡后重置周期从使用时刻重新起算」见官方 FAQ；
 * 「服务端 /use 总是核销最早到期的一张」见宿主重置弹窗规格（ZCode 宿主源码 docs/coding-plan-quota-reset-ui.md，
 * 其确认页即按此展示将用掉的到期日）。前提若变，只影响记录里标注的目标卡（cardRemainMs / 日志 ce）
 * 与收割时机的收益估计，不影响「是否核销」各道门的安全性。
 * 边界开闭固定：percent >=（闭）、resetsAt 严格 > now、盯盘窗口与兜底窗口严格 <、末尾窗口 ≤（闭）。 */
function evaluateAutoReset(input) {
  const c = input && input.cfg ? input.cfg : {};
  if (!c.enabled) return { ok: false, reason: "disabled" };
  if (c.thresholdsValid === false) return { ok: false, reason: "config_error" };
  if (input.quotaOn !== true || input.resetOn !== true) return { ok: false, reason: "gates_off" };
  const g = input.guard || {};
  if (g.frozen) return { ok: false, reason: "frozen" };
  if (g.inFlight) return { ok: false, reason: "busy" };
  const q = input.quota, r = input.reset, t = input.nowMs;
  if (!q || q.status !== "ok" || q.stale || !q.fiveHour) return { ok: false, reason: "stale_data" };
  if (!r || r.status !== "ok" || r.stale) return { ok: false, reason: "stale_data" };
  if (q.credSource !== "host" || q.isTeam || r.isTeam || r.hasOauthJwt !== true) return { ok: false, reason: "cred_source" };
  const cd = Math.max(1, c.cooldownMin || 10) * 60000;
  if (typeof g.cooldownUntil === "number" && t < g.cooldownUntil) return { ok: false, reason: "cooldown" };
  if (r.lastUsedAt > 0 && t - r.lastUsedAt < cd) return { ok: false, reason: "cooldown" };
  const fh = q.fiveHour;
  if (typeof fh.percent !== "number" || !Number.isFinite(fh.percent))
    return { ok: false, reason: "below_percent" };
  if (typeof fh.resetsAt !== "number" || !Number.isFinite(fh.resetsAt))
    return { ok: false, reason: "no_reset_time" };   // 刚重置完服务端省略 nextResetTime：恒不触发
  const resetRemainMs = fh.resetsAt - t;
  /* 「窗口必须仍未到期」的硬守卫——resetsAt 已过（服务端还没翻窗口、仍显示高用量）时烧卡毫无意义 */
  if (!(resetRemainMs > 0)) return { ok: false, reason: "reset_passed" };
  const cardRemainMs = autoFirstCardRemainMs(r.cards, t);
  if (cardRemainMs === null) return { ok: false, reason: "no_card" };
  const inExpireGate = cardRemainMs < c.maxCardExpireMin * 60000;
  let via = "";
  if (fh.percent >= c.minUsedPercent && (c.expireGateMode !== "and" || inExpireGate)) via = "used";
  else if (fh.percent >= AUTO_MIN_GAIN_PERCENT) {
    if (inExpireGate && resetRemainMs <= AUTO_END_MS) via = "end";
    else if (cardRemainMs < AUTO_DEADLINE_MS) via = "deadline";
  }
  if (!via) return { ok: false, reason: "below_percent" };
  return { ok: true, decision: { percent: fh.percent, resetRemainMs, cardRemainMs, via } };
}

/* 提频（返回 bigmodel 源的缩短轮询间隔毫秒或 0）。实际节拍仍由主桥既有
 * 60s 兜底 tick 与活跃推送驱动，这里只调 nextAt，不新增常驻定时器。
 * 三种时机需要分钟级新鲜度：接近主动阈值（已用 ≥ 阈值 − 8）、窗口末尾收割前 AUTO_POLL_LEAD_MS、
 * 临期兜底前 AUTO_POLL_LEAD_MS；其余时间走套餐窗稳态节奏。 */
function autoHighWaterPollMs(cfg, nowMs, percent, cards, blocked, cooldownActive, resetsAt) {
  if (!cfg || !cfg.enabled || cfg.thresholdsValid === false || blocked || cooldownActive) return 0;
  if (typeof percent !== "number" || !Number.isFinite(percent)) return 0;
  const cardRemainMs = autoFirstCardRemainMs(cards, nowMs);
  if (cardRemainMs === null) return 0;   // 没有可用卡：没什么可等
  const resetRemainMs = typeof resetsAt === "number" && Number.isFinite(resetsAt) ? resetsAt - nowMs : NaN;
  const inExpireGate = cardRemainMs < cfg.maxCardExpireMin * 60000;
  const nearUsed = (cfg.expireGateMode !== "and" || inExpireGate) && percent >= Math.max(0, cfg.minUsedPercent - 8);
  const nearEnd = resetRemainMs > 0 && resetRemainMs <= AUTO_END_MS + AUTO_POLL_LEAD_MS && inExpireGate;
  if (!nearUsed && !nearEnd && cardRemainMs >= AUTO_DEADLINE_MS + AUTO_POLL_LEAD_MS) return 0;
  return Math.max(AUTO_POLL_FLOOR_MS, Math.min(cfg.highWaterPollSec * 1000, TTL_MS));   // 地板须随配置下限：写死 60s 会让 30s 成为假开关
}

/* /use 失败分级（spec §4）：A=鉴权/权限（冻结到凭据变化或开关重开）；B=单卡状态变化
 * （短退避 + 立即刷 status 重判）；C=网络/超时/429/未知（同幂等键退避重试，连续失败止损）。
 * 2026-12-04 网页端点实测业务失败形状（HTTP 200 + code 400 + success:false，链路不采用该
 * 端点，形状知识用于分类器）：{"code":400,"msg":"指定的重置次数不可用，请刷新后重试"}。 */
function classifyAutoUseFailure(err) {
  const code = err && err.code;
  if (code === "auth_failed") return "A";
  if (code === "rate_limited" || code === "network_error" || code === "parse_error" || code === "timeout") return "C";
  const msg = String((err && err.envelope && err.envelope.msg) || (err && err.message) || "");
  if (/登录|token|凭据|鉴权|未授权|forbidden/i.test(msg)) return "A";
  if (/不可用|已使用|过期|不存在|刷新/.test(msg)) return "B";
  return "C";
}
