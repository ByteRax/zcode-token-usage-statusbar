/* ---------- 自动使用 5 小时重置卡：配置规范化 + 触发决策纯函数层 ----------
 * 规格 specs/auto-reset-card.md。本分片无 I/O、无定时器、无网络；状态与执行器在
 * 05-scheduler-and-exports.cjs（两段新鲜复核、单飞、幂等键、A/B/C 分级止损）。
 * 端点为宿主同族 POST zcode.z.ai /api/v1/coding-plan/reset/use（body 只有 idempotency_key
 * + reset_type，服务端自选卡；与宿主 BigModelUsageQuotaProvider.useCodingPlanReset 同款），
 * 鉴权与既有 reset/status 完全同款（Bearer zcodejwttoken + 裸 X-Bigmodel-Authorization）。 */

const AUTO_CARD_SAFETY_MS = 5000;          // 到期安全缓冲：剩余 ≤5s 的卡不选（防在途过期）
const AUTO_POLL_FLOOR_MS = 30 * 1000;     // 高水位提频地板（= high_water_poll_sec 的配置下限，v621 起 60s→30s）
const AUTO_USE_TIMEOUT_MS = 15 * 1000;     // /use 超时（对齐宿主 qi=15e3）
const AUTO_RETRY_BASE_MS = 2 * 60 * 1000;  // B 类短退避 / C 类首次同键重试退避
const AUTO_GIVEUP_MS = 10 * 60 * 1000;     // C 类连续 2 次后的长退避
const AUTO_CONSEC_FAILS_FREEZE = 3;        // C 类连续失败冻结阈值（止损，防异常风暴）

function clampAutoInt(v, lo, hi, def) {
  if (typeof v !== "number" || !Number.isFinite(v) || Math.round(v) !== v) return def;
  return Math.max(lo, Math.min(hi, v));
}

/* config.json 顶层 auto_reset_card 规范化：缺省/非对象=全默认（关）。
 * 阈值三键（min_used_percent/min_reset_remain_min/max_card_expire_min）非法时
 * thresholdsValid=false → 决策 fail-closed 暂停触发，绝不静默回退默认值替用户烧卡；
 * cooldown/high_water 越界按范围钳位。 */
function normalizeAutoResetCfg(raw) {
  const out = { enabled: false, minUsedPercent: 1, minResetRemainMin: 20,
    maxCardExpireMin: 2, cooldownMin: 10, highWaterPollSec: 60, thresholdsValid: true, configError: "" };   // v630：默认值三键改 1/20/2（12-05 用户拍板）
  if (raw === null || raw === undefined) return out;
  if (typeof raw !== "object") return Object.assign(out, { configError: "auto_reset_card not an object", thresholdsValid: false });
  out.enabled = raw.enabled === true;
  const bad = (v, lo, hi) => v !== undefined && v !== null &&
    (typeof v !== "number" || !Number.isFinite(v) || Math.round(v) !== v || v < lo || v > hi);
  /* v621：五键下限统一为 1（「卡到期少于」原 0=不限 的语义随用户拍板移除）。存量配置里的 0 属阈值损坏，
   * 走 fail-closed 暂停并在状态行提示——绝不静默钳成 1 分钟（那会让卡只剩 <1 分钟才触发、功能悄悄失灵）。 */
  if (bad(raw.min_used_percent, 1, 100) || bad(raw.min_reset_remain_min, 1, 300) ||
      bad(raw.max_card_expire_min, 1, 43200)) {
    out.thresholdsValid = false;
    out.configError = "threshold invalid";
  }
  /* v625：dry_run（试运行模式）v617 已整键移除、引擎不再读取。存量配置里留着 dry_run:true 且开关开着时
   * 同样按配置损坏 fail-closed——只是无视它，会让以为还在试运行的用户真实烧卡（specs/auto-reset-card.md §2）。
   * dry_run:false 不拦（本意就是真实模式）；开关关着时不判（功能本就没开，拨开那一刻才拦）；
   * 阈值同时损坏时保留 threshold invalid（先修阈值，保存动作会一并清掉 dry_run）。 */
  if (raw.dry_run === true && out.enabled && !out.configError) {
    out.thresholdsValid = false;
    out.configError = "dry_run removed";
  }
  out.minUsedPercent = clampAutoInt(raw.min_used_percent, 1, 100, 1);      // v630：默认 98 改 1（12-05 用户拍板，取自其实验配置）
  out.minResetRemainMin = clampAutoInt(raw.min_reset_remain_min, 1, 300, 20);   // v630：默认 120 改 20
  out.maxCardExpireMin = clampAutoInt(raw.max_card_expire_min, 1, 43200, 2);   // v630：默认 120 改 2
  out.cooldownMin = clampAutoInt(raw.cooldown_min, 1, 300, 10);
  out.highWaterPollSec = clampAutoInt(raw.high_water_poll_sec, 30, 600, 60);
  return out;
}

/* 运行目录 config.json 自读（只读 + mtime:size 缓存）：quota-client 热换即可生效，
 * 不经 inject-main 冷文件（v1 形态；设置 UI 落地时再迁注入回调，specs/auto-reset-card.md §2）。 */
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

/* 触发决策（纯函数，spec §3）。input = {
 *   cfg, nowMs, quotaOn, resetOn,
 *   quota: {status, stale, credSource, isTeam, fiveHour:{percent,resetsAt}|null}|null,
 *   reset: {status, stale, isTeam, hasOauthJwt, cards:[{expireAt}]升序, lastUsedAt}|null,
 *   guard: {cooldownUntil, frozen, inFlight} }
 * 返回 {ok:true, decision:{percent, resetRemainMs, cardRemainMs}} 或 {ok:false, reason}。
 * 边界开闭固定：percent >=（闭）、resetRemain 严格 >、cardRemain 严格 <（v621 起 max ≥ 1，无「不限」）。 */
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
  if (typeof fh.percent !== "number" || !Number.isFinite(fh.percent) || fh.percent < c.minUsedPercent)
    return { ok: false, reason: "below_percent" };
  if (typeof fh.resetsAt !== "number" || !Number.isFinite(fh.resetsAt))
    return { ok: false, reason: "no_reset_time" };   // 刚重置完服务端省略 nextResetTime：恒不触发
  const resetRemainMs = fh.resetsAt - t;
  if (!(resetRemainMs > c.minResetRemainMin * 60000)) return { ok: false, reason: "reset_soon" };
  const maxMs = c.maxCardExpireMin * 60000;
  let cardRemainMs = null;
  for (const card of r.cards || []) {
    if (!card || typeof card.expireAt !== "number" || !Number.isFinite(card.expireAt)) continue;
    const rem = card.expireAt - t;
    if (rem <= AUTO_CARD_SAFETY_MS) continue;              // 已过期或安全缓冲内
    if (rem >= maxMs) continue;                             // 严格 <（v621 起 max ≥ 1，无「不限」）
    cardRemainMs = rem; break;                             // cards 升序：取窗口内最早到期
  }
  if (cardRemainMs === null) return { ok: false, reason: "no_card_in_window" };
  return { ok: true, decision: { percent: fh.percent, resetRemainMs, cardRemainMs } };
}

/* 高水位提频（spec §5）：返回 bigmodel 源的缩短轮询间隔毫秒或 0。实际节拍仍由主桥既有
 * 60s 兜底 tick 与活跃推送驱动，这里只调 nextAt，不新增常驻定时器。 */
function autoHighWaterPollMs(cfg, nowMs, percent, cards, blocked, cooldownActive) {
  if (!cfg || !cfg.enabled || cfg.thresholdsValid === false || blocked || cooldownActive) return 0;
  if (typeof percent !== "number" || !Number.isFinite(percent)) return 0;
  if (percent < Math.max(0, cfg.minUsedPercent - 8)) return 0;
  const maxMs = cfg.maxCardExpireMin * 60000;
  const soon = (cards || []).some((card) => {
    if (!card || typeof card.expireAt !== "number" || !Number.isFinite(card.expireAt)) return false;
    const rem = card.expireAt - nowMs;
    return rem > AUTO_CARD_SAFETY_MS && rem < maxMs + 60 * 60000;
  });
  if (!soon) return 0;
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
