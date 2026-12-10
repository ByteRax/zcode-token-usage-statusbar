"use strict";
/* 主进程业务域 performance：HUD 性能快照 + P2 查询（接口冻结 §2/§6；specs/raxbox-performance.md P1/P2）。
 * 渲染端经固定前缀 perf- 的动作取数：P1 的 perf-snapshot（入参与回执不变），P2 的 perf-requests／
 * perf-history／perf-trace／perf-models（请求形状 {action, requestId, query, sessionId?}）与
 * perf-cancel。本域负责入参校验、一次性只读 Python 查询、缓存/单飞与回执，是查询进主进程的唯一
 * 入口。与 usage-detail 同构：域内状态只有「每窗在途查询表 + 查询缓存 + 单飞表」，全部是一次性
 * 只读 Python，拿不到需要跨代交接的东西。
 * 换代：排水等已受理的查询自然结束（上限 3 秒，超时整个换代推迟，不杀在途查询）；缓存随代丢弃
 * （纯内存、可重建）；窗口销毁时的在途清理挪成 forgetWindow，由内核稳定路由立即调用
 * （domainInvokeNow，不等换代事务——否则已销毁窗口的在途查询会拖到排水时限）。
 * 定时器绑定的是作用域的操作定时器（opTimeout）：20s 看门狗属于已受理的查询自己的有界等待，排水
 * 期照常有效。
 *
 * 校验链（接口冻结 §6 的顺序）：子动作必须精确命中枚举，perf-<其它> 进域按 unsupported/
 * unknown_action 裁决（不走内核 unknown 兜底，域内加子动作不改内核）。快照路径与 P1 完全一致；
 * 新查询动作只做三件事——query 必须是纯数据对象（JSON 化失败或序列化 >8KiB 回
 * unavailable/bad_request）、query.scope.session_id 与 req.sessionId 过会话正则且远端身份在
 * spawn 之前按专用枚举 remote_scope 拒（身份带「:」本就过不了正则，但要回专用枚举让渲染端能
 * 区分「参数坏」与「跨机身份」）、其余校验交给 Python（perf.ok:false 的信封原样放进 perf，渲染
 * 端看 perf.ok）。未知顶层键忽略（收窄不拒绝）。
 * 子进程契约（快照与查询同一套）：单 JSON 位置参数（无 shell）、每窗并发 2（超限挤杀最早一条并
 * 如实回 busy，busy 是可重试错误 → status:"error"）、20s kill timer + unref、stdout 上限 4MB、
 * stderr 只排空、信封必须 v===1 且 ok 为布尔否则 bad_output；非零退出同按 bad_output。
 * 缓存（只对新查询动作；快照不缓存）：键 = source_profile（pythonArgv 身份 sha256 前 12 位 +
 * ZUSAGE 路径——不得以模型名或 session_id 单独作键）+ op + canonical(query 去 query_id/cursor)；
 * LRU 条目 ≤32、总字节 ≤2MiB，TTL history/models 60s、requests/trace 2s；带 cursor 的请求不走
 * 缓存；只缓存 ok:true 的信封原文，命中回 {ok:true, requestId, sessionId:null, perf:<原文>,
 * cached:true, as_of_ms}。
 * 单飞：同键（canonical 去 query_id、含 cursor）在途时后来的请求不重复 spawn，完成后各回一份
 * （各自 requestId）。班（flight）的现任 owner 持有子进程；owner 因 busy 挤杀/同 id 取代/取消/
 * 窗口销毁终止时，班里还有别的窗口在等就换下一任重新 spawn，没人等才解散——被取消/随窗销毁的
 * 请求一律不再回包。
 * 取消：perf-cancel {requestIds:[…]} → 终止本域这些在途（kill + 清定时器），回 {ok:true,
 * requestId, cancelled:[…]}（只列真正停掉的 id）；被取消的查询不再回包（渲染端已丢弃回调）。
 * forgetWindow：在途照旧清；同时清本窗的单飞等待者，并丢掉缓存里「由本窗产生」的引用（缓存
 * 本身跨窗共享，不按窗清）。
 * 日志红线：回执与日志不带会话内容、子进程 stderr 或异常原文；本域零 LOG（失败形状自说明，与
 * usage-detail 同款）。 */
const { spawn, opTimeout: setTimeout, clearTimeout, deps: { ZUSAGE, REMOTE_IDENTITY_RE, pythonArgv, deliverPluginRequest } } = __zusageBind(module);

/* perf-snapshot 的会话门：与扩展侧 SESSION_ID_RE / 渲染端正则同形（^sess_[A-Za-z0-9_-]{1,120}$，子会话
 * id 同样合法）。health 拿真逻辑自检（specs/main-process-domains.md §9）：正则必须认得合法 id、必须拒掉
 * 带「:」的远端身份——正则被改宽的候选在这里被拒、旧代继续服务，宁可不可用也不把快照发给非本机会话。 */
const PERF_SESSION_RE = /^sess_[A-Za-z0-9_-]{1,120}$/;
const PERF_ACTIONS = ["snapshot", "requests", "history", "trace", "models", "overview", "cancel"];
const PERF_QUERY_ACTIONS = ["requests", "history", "trace", "models", "overview"];   // 缓存/单飞只作用于新查询
const PERF_QUERY_TTL_MS = { requests: 2000, trace: 2000, history: 60000, models: 60000, overview: 5000 };
const PERF_SNAP_TTL_MS = 4000;   // snapshot 短 TTL（WP03）：暖打开即时回显，后台刷新由渲染端 SWR 驱动
const PERF_SNAP_FLIGHTS = new Map();   // snapshot 单飞：同 (source|session|tz) 只跑一次 Python
const PERF_QUERY_BYTES_CAP = 8 * 1024;    // query 序列化上限（接口冻结 §6：≤8KiB）
const PERF_CACHE_MAX_ENTRIES = 32;        // 缓存 LRU 条目上限
const PERF_CACHE_MAX_BYTES = 2 * 1024 * 1024;   // 缓存总字节上限
const PERF_MAX = 2;                       // 每窗并发上限：一次性只读查询，超限挤杀最早一条（busy 可重试）
const PERF_WATCHDOG_MS = 20000;           // 看门狗：解释器冷启动 + sqlite 只读扫描的宽上限（快照整份 ≤32KiB）
const PERF_STDOUT_CAP = 4 * 1024 * 1024;  // stdout 上限：合法信封 ≤32KiB，4MB 已是数量级冗余（防失控子进程）
const perfInflight = new Map();   // wc.id → Map(requestId → 在途子进程)
const perfWaiters = new Set();    // 排水等待者（监督核 quiesce）：在途清零时逐个兑现
const perfCache = new Map();      // 缓存键 → {text, asOfMs, bytes, expiresAt, windowId}（Map 序即 LRU 序）
const perfFlights = new Map();    // 单飞键 → flight（同键在途的等待者班）
function perfCheckIdle() {
  if (perfInflight.size || !perfWaiters.size) return;
  const waiters = Array.from(perfWaiters);
  perfWaiters.clear();
  for (const resolve of waiters) resolve();
}
function perfIdle() {   // 没有在途就立即放行；有则等它们自然结束（时限由监督核把关）
  if (!perfInflight.size) return undefined;
  return new Promise((resolve) => { perfWaiters.add(resolve); });
}

/* 紧凑 SHA-256（域装配的依赖白名单没有 crypto，require 恒抛错；只用做缓存键的身份摘要，
 * 非安全用途）：与 Node crypto.createHash("sha256") 对同一 UTF-8 串逐字节一致（用例钉了
 * 空串与 "abc" 两个向量）。ES5、无全局副作用。 */
function perfSha256Hex(text) {
  const rr = (v, n) => ((v >>> n) | (v << (32 - n))) >>> 0;
  const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const bytes = [];
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c >= 0xd800 && c < 0xdc00 && i + 1 < text.length) {   // 代理对 → UTF-8 四字节
      const c2 = text.charCodeAt(++i);
      const cp = 0x10000 + ((c & 0x3ff) << 10) + (c2 & 0x3ff);
      bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    } else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  bytes.push(0, 0, 0, 0);   // 64 位大端位长的低 32 位以下才可能有值（本用途长度远小于 2^32 位）
  for (let j = 3; j >= 0; j--) bytes.push((bitLen / Math.pow(256, j)) & 255);
  const w = new Array(64);
  for (let b = 0; b < bytes.length; b += 64) {
    for (let t = 0; t < 16; t++) {
      w[t] = ((bytes[b + t * 4] << 24) | (bytes[b + t * 4 + 1] << 16) | (bytes[b + t * 4 + 2] << 8) | bytes[b + t * 4 + 3]) | 0;
    }
    for (let t = 16; t < 64; t++) {
      const s0 = rr(w[t - 15], 7) ^ rr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rr(w[t - 2], 17) ^ rr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
    }
    let a = H[0], b1 = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (let t = 0; t < 64; t++) {
      const S1 = rr(e, 6) ^ rr(e, 11) ^ rr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + w[t]) | 0;
      const S0 = rr(a, 2) ^ rr(a, 13) ^ rr(a, 22);
      const mj = (a & b1) ^ (a & c) ^ (b1 & c);
      const t2 = (S0 + mj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b1; b1 = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b1) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  let out = "";
  for (let k = 0; k < 8; k++) out += ("0000000" + ((H[k] >>> 0).toString(16))).slice(-8);
  return out;
}

/* canonical JSON：键排序、拒绝非纯数据（函数/undefined/循环环由调用方 try 住）——同内容的
 * query 无论键序怎么写都得到同一个缓存/单飞键。 */
function perfCanonicalJson(value) {
  if (value === null || typeof value === "number" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(perfCanonicalJson).join(",") + "]";
  if (typeof value === "object") {
    const keys = Object.keys(value).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + perfCanonicalJson(value[k])).join(",") + "}";
  }
  throw new TypeError("query must be plain data");
}

function perfQueryWithout(query, keys) {   // 浅拷贝去键（query_id 只影响回显、cursor 禁缓存）
  const out = {};
  for (const k of Object.keys(query)) if (keys.indexOf(k) < 0) out[k] = query[k];
  return out;
}

function perfSourceProfile() {   // 身份摘要 = pythonArgv 整串的 sha256 前 12 位 + ZUSAGE 路径
  return perfSha256Hex(JSON.stringify(pythonArgv())).slice(0, 12) + "|" + ZUSAGE;
}

function perfCacheKey(op, query) {
  return perfSourceProfile() + "|perf|" + op + "|" +
    perfCanonicalJson(perfQueryWithout(query, ["query_id", "cursor"]));
}

function perfFlightKey(op, query) {   // 单飞键含 cursor（同游标的并发请求合班，不同游标不合）
  return perfSourceProfile() + "|flight|" + op + "|" +
    perfCanonicalJson(perfQueryWithout(query, ["query_id"]));
}

function perfCacheStore(key, text, parsed, ttlMs, windowId) {
  const bytes = Buffer.byteLength(text);
  if (bytes > PERF_CACHE_MAX_BYTES) return;   // 单条超预算的信封不进缓存（LRU 驱逐不了自己）
  perfCache.delete(key);
  perfCache.set(key, { text, asOfMs: typeof parsed.as_of_ms === "number" ? parsed.as_of_ms : null,
    bytes, expiresAt: Date.now() + ttlMs, windowId });
  let total = 0;
  for (const entry of perfCache.values()) total += entry.bytes;
  while ((perfCache.size > PERF_CACHE_MAX_ENTRIES || total > PERF_CACHE_MAX_BYTES) && perfCache.size > 1) {
    const oldestKey = perfCache.keys().next().value;
    total -= perfCache.get(oldestKey).bytes;
    perfCache.delete(oldestKey);
  }
}

function perfCacheLookup(key) {   // 命中即触碰（挪到 LRU 队尾）；过期条目顺手清除
  const entry = perfCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    perfCache.delete(key);
    return null;
  }
  perfCache.delete(key);
  perfCache.set(key, entry);
  return entry;
}

function forgetPerfWindow(wcId) {   // 窗口销毁：本窗全部在途的只读查询随窗终止并同步清 20s 定时器，不留到超时
  const pfInflight = perfInflight.get(wcId);
  const orphaned = [];
  if (pfInflight) {
    for (const pfChild of pfInflight.values()) {
      pfChild.__zuPerfSuperseded = true;
      if (typeof pfChild.__zuPerfAbandon === "function") pfChild.__zuPerfAbandon();
      try { pfChild.kill(); } catch (e) { }
      if (pfChild.__zuPerfFlight && !pfChild.__zuPerfFlight.finished) orphaned.push(pfChild.__zuPerfFlight);
    }
    pfInflight.clear();
    perfInflight.delete(wcId);
  }
  for (const flight of orphaned) {   // 本窗的等待者随窗走（不再回包）；别的窗还在等同一结果就换 owner 重开
    flight.waiters = flight.waiters.filter((w) => w.windowId !== wcId);
    perfFlightRespawn(flight);
  }
  for (const [key, entry] of perfCache) {   // 只丢「由本窗产生」的引用；缓存本身跨窗共享
    if (entry.windowId === wcId) perfCache.delete(key);
  }
  perfCheckIdle();
  perfRespawnKick();   // F5：窗清理腾出的槽位交给等位的换任班
}

/* 每窗并发上限：超限挤杀最早一条并如实回 busy（busy 是可重试错误）。被挤杀的若是单飞班的
 * 现任 owner，班先记下再换人重开。P3 F5（P2 冻结 §15 交接）：换任重开不再同步进行——
 * perfFlightSpawn 里还要进桶（spawn→bucket/supersede→evict→respawn 同步重入），等待者一多
 * 就成递归栈。这里本拍只收尾（杀旧、回 busy、腾桶），重开投 perfRespawnQueue 下一拍再做。
 * 重开是「满员不挤人」：目标窗桶还满就继续排队（把班推回队列尾），子进程结算腾出槽位时
 * perfRespawnKick 再拉起；换任不该把无关在途查询挤成 busy。排队期间同键新请求照常入班
 * （flight 未 finished 仍在单飞表里）；队列里的班若已解散由 perfFlightRespawn 自行兜住。
 * setTimeout 0 一拍在监督核 drainMs 时限内早完，不占排水窗口；排水通知仍只由 release/settle
 * 触发，空档期不发假「已静默」。等待的班没有看门狗在跑（owner 死时已清），其等待者可经
 * perf-cancel 或随窗终止退出，不会悬挂在无人认领的班上。 */
const perfRespawnQueue = [];
let perfRespawnArmed = false;
function perfRespawnArm() {
  if (perfRespawnArmed || !perfRespawnQueue.length) return;
  perfRespawnArmed = true;
  setTimeout(() => {   // 域依赖白名单没有 setImmediate（内核静态守卫拒装），用已声明的 setTimeout 0 同拍语义
    perfRespawnArmed = false;
    perfRespawnArmed = false;
    const list = perfRespawnQueue.splice(0);   // 取走本体：别引用赋值后再清空（那会把待办一起清没）
    for (const f of list) {
      if (f.finished) continue;
      const next = f.waiters[0];
      const bucket = next ? perfInflight.get(next.windowId) : null;
      if (bucket && bucket.size >= PERF_MAX) { perfRespawnQueue.push(f); continue; }   // 满员：等下一拍，不挤无关查询
      perfFlightRespawn(f);
    }
    perfRespawnArm();   // 本拍推回的班再约一拍（有 release 踢就不空转）
  });
}
function perfRespawnLater(flight) {
  if (flight.finished) return;
  perfRespawnQueue.push(flight);
  perfRespawnArm();
}
function perfRespawnKick() {   // 槽位腾出（子进程结算/随窗清理）时把等位的换任拉起
  if (perfRespawnQueue.length) perfRespawnArm();
}
function perfBucket(wc) {
  let inflight = perfInflight.get(wc.id);
  if (!inflight) { inflight = new Map(); perfInflight.set(wc.id, inflight); }
  while (inflight.size >= PERF_MAX) {
    const victimId = inflight.keys().next().value;
    const oldest = inflight.get(victimId);
    inflight.delete(victimId);
    oldest.__zuPerfSuperseded = true;
    if (typeof oldest.__zuPerfAbandon === "function") oldest.__zuPerfAbandon(true);
    try { oldest.kill(); } catch (e) { }
    if (oldest.__zuPerfFlight && !oldest.__zuPerfFlight.finished) {
      oldest.__zuPerfFlight.waiters.shift();   // 现任 owner 已回 busy：本班换人
      perfRespawnLater(oldest.__zuPerfFlight);
    }
    deliverPluginRequest(wc, victimId, { ok: false, status: "error", reason: "busy" });
  }
  return inflight;
}

/* 同 id 取代：旧条目终止（kill + 置位 + 同步清 20s kill 定时器）+ 只回一次 busy，避免 set 覆盖
 * 让旧子进程脱离监管、kill 兜底对同 id 多投回包（usage-detail 域 A09-F6 的同款防护）；换任同
 * 样走 perfRespawnLater 延迟重开（F5）。 */
function perfSupersede(wc, key) {
  const inflight = perfInflight.get(wc.id);
  if (!inflight || !inflight.has(key)) return;
  const stale = inflight.get(key);
  inflight.delete(key);
  stale.__zuPerfSuperseded = true;
  if (typeof stale.__zuPerfAbandon === "function") stale.__zuPerfAbandon(true);
  try { stale.kill(); } catch (e) { }
  perfRespawnKick();   // F5：旧条目的槽位随摘除腾出
  if (stale.__zuPerfFlight && !stale.__zuPerfFlight.finished) {
    stale.__zuPerfFlight.waiters.shift();
    perfRespawnLater(stale.__zuPerfFlight);
  }
  deliverPluginRequest(wc, key, { ok: false, status: "error", reason: "busy" });
}

async function handlePerfRequest(req, wc) {
  const sub = String(req.action).slice("perf-".length);
  /* 子动作必须精确命中枚举；未命中回 unsupported/unknown_action（进域裁决：不 spawn、不等内核 unknown 兜底） */
  if (PERF_ACTIONS.indexOf(sub) < 0) return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unsupported", reason: "unknown_action" });
  if (sub === "cancel") return perfCancel(req, wc);
  if (PERF_QUERY_ACTIONS.indexOf(sub) >= 0) return perfQueryRequest(req, wc, sub);
  const sid = req.sessionId;
  if (typeof sid !== "string") return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
  /* 远端 fail-closed：快照只服务本机会话；专用枚举 remote_scope 在会话正则之前判。 */
  if (REMOTE_IDENTITY_RE.test(sid)) return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "remote_scope" });
  if (!PERF_SESSION_RE.test(sid)) return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
  return perfLocal(req, wc, sid);
}

/* ---------- P2 查询动作（requests/history/trace/models + cancel） ---------- */

function perfQueryRequest(req, wc, op) {
  const query = req.query;
  if (!query || typeof query !== "object" || Array.isArray(query)) {
    return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
  }
  let text = null;
  try { text = JSON.stringify(query); } catch (e) { text = null; }   // 循环等序列化失败 → bad_request
  if (text === null || Buffer.byteLength(text) > PERF_QUERY_BYTES_CAP) {
    return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
  }
  try { perfCanonicalJson(query); } catch (e) {   // 函数/undefined 这类非纯数据 stringify 会静默丢，这里显式拒
    return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
  }
  /* 远端 fail-closed 在 spawn 之前判：req.sessionId（可选）与 query.scope.session_id（若有）都要过会话门 */
  const ids = [];
  if (req.sessionId !== undefined) ids.push(req.sessionId);
  if (query.scope && typeof query.scope === "object" && !Array.isArray(query.scope) && query.scope.session_id !== undefined) ids.push(query.scope.session_id);
  for (const id of ids) {
    if (typeof id !== "string") return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
    if (REMOTE_IDENTITY_RE.test(id)) return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "remote_scope" });
    if (!PERF_SESSION_RE.test(id)) return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
  }
  return perfQuery(req, wc, op, query);
}

function perfQuery(req, wc, op, query) {
  /* 缓存（带 cursor 的请求不走）：命中回缓存的信封原文，sessionId 置 null 表示「非本请求所起」 */
  let cacheKey = null;
  if (query.cursor === undefined) {
    cacheKey = perfCacheKey(op, query);
    const hit = perfCacheLookup(cacheKey);
    if (hit) {
      let parsed = null;
      try { parsed = JSON.parse(hit.text); } catch (e) { parsed = null; }
      if (parsed && typeof parsed === "object" && parsed.v === 1) {
        return deliverPluginRequest(wc, req.requestId, { ok: true, requestId: req.requestId, sessionId: null, perf: parsed, cached: true, as_of_ms: hit.asOfMs });
      }
      perfCache.delete(cacheKey);   // 损坏条目按未命中处理，不冒充
    }
  }
  const fkey = perfFlightKey(op, query);
  const joiner = { requestId: req.requestId, wc, sessionId: req.sessionId, windowId: wc.id, query };
  const running = perfFlights.get(fkey);
  if (running && !running.finished) {   // 单飞：同键在途不重复 spawn，完成后各回一份（各自 requestId）
    running.waiters.push(joiner);
    return undefined;
  }
  const flight = { op, fkey, cacheKey, waiters: [joiner], child: null, timer: null, finished: false };
  perfFlights.set(fkey, flight);
  perfFlightSpawn(flight, joiner);
  return undefined;
}

function perfFlightDisband(flight) {   // 解散：清定时器、摘单飞表；不回包（等待者已被取消/随窗走）
  if (flight.finished) return;
  flight.finished = true;
  if (flight.timer) { clearTimeout(flight.timer); flight.timer = null; }
  if (perfFlights.get(flight.fkey) === flight) perfFlights.delete(flight.fkey);
}

function perfFlightRespawn(flight) {   // 现任 owner 已终止：还有人等同一结果就换下一任重新 spawn
  if (flight.finished) return;
  if (!flight.waiters.length) return perfFlightDisband(flight);
  perfFlightSpawn(flight, flight.waiters[0]);
}

function perfFlightSpawn(flight, w) {
  const wc = w.wc;
  const inflight = perfBucket(wc);
  perfSupersede(wc, w.requestId);
  let py;
  const pa = pythonArgv();
  try { py = spawn(pa.exe, pa.pre.concat(["-B", ZUSAGE, "perf", flight.op, JSON.stringify(w.query)]), { windowsHide: true }); }
  catch (e) {
    if (!inflight.size && perfInflight.get(wc.id) === inflight) perfInflight.delete(wc.id);
    const list = flight.waiters; flight.waiters = [];
    perfFlightDisband(flight);
    for (const x of list) deliverPluginRequest(x.wc, x.requestId, { ok: false, status: "error", reason: "spawn_failed" });
    return;
  }
  inflight.set(w.requestId, py);
  flight.child = py;
  py.__zuPerfFlight = flight;   // 挤杀/取消/随窗终止的钩子靠它找到班（换任重开）
  py.__zuPerfAbandon = () => { if (flight.timer) { clearTimeout(flight.timer); flight.timer = null; } };
  const chunks = []; let size = 0;
  const release = () => {   // 只摘自己那一项；窗内没有在途了再把窗摘掉
    if (inflight.get(w.requestId) === py) inflight.delete(w.requestId);
    if (!inflight.size && perfInflight.get(wc.id) === inflight) perfInflight.delete(wc.id);
    perfCheckIdle();   // 排水等待：在途清零（窗桶已摘）即通知监督核可以切换
    perfRespawnKick(); // F5：槽位腾出，把等位的换任班拉起
  };
  const settle = (makeResult) => {   // 终态：给全部等待者各回一份（各自 requestId），按需填缓存
    if (flight.finished) return;
    flight.finished = true;
    if (flight.timer) { clearTimeout(flight.timer); flight.timer = null; }
    if (perfFlights.get(flight.fkey) === flight) perfFlights.delete(flight.fkey);
    release();
    const list = flight.waiters; flight.waiters = [];
    for (const x of list) deliverPluginRequest(x.wc, x.requestId, makeResult(x));
    perfCheckIdle();
  };
  flight.timer = setTimeout(() => {
    py.__zuPerfSuperseded = true;
    try { py.kill(); } catch (e) { }
    settle(() => ({ ok: false, status: "error", reason: "timeout" }));
  }, PERF_WATCHDOG_MS);
  if (flight.timer && typeof flight.timer.unref === "function") flight.timer.unref();
  py.stdout.on("data", (d) => { size += d.length; if (size <= PERF_STDOUT_CAP) chunks.push(d); });
  py.stderr.on("data", () => { });   // 只排空：诊断信息不进回包
  py.on("error", () => settle(() => ({ ok: false, status: "error", reason: "spawn_failed" })));
  py.on("close", (code) => {
    if (py.__zuPerfSuperseded) return;   // 被终止的那任不结算：换人重开由终止方负责
    if (size > PERF_STDOUT_CAP) return settle(() => ({ ok: false, status: "error", reason: "too_large" }));
    let line = "";
    let parsed = null;
    try {
      const text = Buffer.concat(chunks).toString("utf8");
      const nl = text.indexOf("\n");
      line = nl >= 0 ? text.slice(0, nl) : text;   // stdout 单行紧凑 JSON（CLI 契约）：只认首行
      parsed = JSON.parse(line);
    } catch (e) { parsed = null; }
    if (code !== 0 || !parsed || typeof parsed !== "object" || parsed.v !== 1 || typeof parsed.ok !== "boolean") {
      return settle(() => ({ ok: false, status: "error", reason: "bad_output" }));
    }
    /* 成功才进缓存（失败不占位）；每个等待者各 parse 一份，互不共享引用 */
    if (parsed.ok === true && flight.cacheKey) {
      perfCacheStore(flight.cacheKey, line, parsed, PERF_QUERY_TTL_MS[flight.op], w.windowId);
    }
    settle((x) => {
      let perf = parsed;
      try { perf = JSON.parse(line); } catch (e) { perf = parsed; }
      return { ok: true, requestId: x.requestId, sessionId: x.sessionId, perf };
    });
  });
}

/* perf-cancel {requestIds:[…]}：终止本域这些在途（kill + 清定时器），回真正停掉的 id 列表；
 * 被取消的查询不再回包（渲染端已丢弃它的回调）。 */
function perfCancel(req, wc) {
  const ids = req.requestIds;
  if (!Array.isArray(ids) || !ids.length || !ids.every((x) => typeof x === "string")) {
    return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
  }
  const cancelled = [];
  for (const id of ids) {
    if (perfCancelOne(wc.id, id)) cancelled.push(id);
  }
  return deliverPluginRequest(wc, req.requestId, { ok: true, requestId: req.requestId, cancelled });
}

function perfKillInflight(wcId, requestId) {   // 只终止「发起窗自己」的在途并摘除；不回包（调用方决定回执）。
  // requestIds 是渲染端每窗从 1 起算的计数器，跨窗天然重叠——按窗过滤才不会杀到别的窗的查询（A08 F2）
  const bucket = perfInflight.get(wcId);
  if (!bucket) return false;
  const py = bucket.get(requestId);
  if (!py) return false;
  bucket.delete(requestId);
  py.__zuPerfSuperseded = true;
  if (typeof py.__zuPerfAbandon === "function") py.__zuPerfAbandon(true);
  try { py.kill(); } catch (e) { }
  if (!bucket.size && perfInflight.get(wcId) === bucket) perfInflight.delete(wcId);
  perfCheckIdle();
  return true;
}

function perfCancelOne(wcId, requestId) {
  for (const flight of perfFlights.values()) {
    if (flight.finished) continue;
    const idx = flight.waiters.findIndex((x) => x.requestId === requestId && x.wc.id === wcId);
    if (idx < 0) continue;   // 只认发起窗自己的参与（同 id 可能是别的窗的请求，A08 F2）
    if (idx > 0) {   // 等待者：从班里摘除即可（有别人的子进程在跑，不需要 kill）
      flight.waiters.splice(idx, 1);
      return true;
    }
    const py = flight.child;   // 本窗是现任 owner：先摘旧（腾出并发名额），再换下一任重开
    flight.waiters.shift();
    if (!perfKillInflight(wcId, requestId) && py) {   // 兜底：条目已不在表里也要终止，防脱离监管
      py.__zuPerfSuperseded = true;
      if (typeof py.__zuPerfAbandon === "function") py.__zuPerfAbandon(true);
      try { py.kill(); } catch (e) { }
    }
    perfFlightRespawn(flight);
    return true;
  }
  return perfKillInflight(wcId, requestId);   // 非单飞路径（perf-snapshot 等）：直接终止
}

function snapFlightFail(flight, reason) {   // 没人可接手：等待者各回错误，绝不留悬挂（悬挂＝HUD 永远停在读取中）
  flight.done = true;
  if (PERF_SNAP_FLIGHTS.get(flight.flightKey) === flight) PERF_SNAP_FLIGHTS.delete(flight.flightKey);
  const list = flight.waiters; flight.waiters = [];
  for (const w of list) {
    if (typeof w.wc.isDestroyed === "function" && w.wc.isDestroyed()) continue;
    try { deliverPluginRequest(w.wc, w.key, { ok: false, status: "error", reason: reason }); } catch (e) { }
  }
}

/* owner 没了但还有人等：换任给第一个「窗口存活且桶有空位」的等待者。走下一拍（setTimeout 0）——
 * 同步重入会经 perfBucket 挤杀再进 abandon，递归不收敛（同 F5「换任重开不同步」的语义）；
 * 满员不挤人：目标窗满员就换下一个等待者，都不行就各回可重试的 busy，绝不让等待者悬在死 owner 上。 */
function snapFlightRespawn(flight, sessionId, tz) {
  if (flight.done || !flight.armed) return;
  flight.armed = false;
  for (let i2 = 0; i2 < flight.waiters.length; i2++) {
    const w2 = flight.waiters[i2];
    if (typeof w2.wc.isDestroyed === "function" && w2.wc.isDestroyed()) continue;
    const bucket = perfInflight.get(w2.wc.id);
    if (bucket && bucket.size >= PERF_MAX) continue;
    const rest = flight.waiters.slice(i2 + 1);
    flight.waiters = flight.waiters.slice(0, i2);
    spawnSnapshot(w2.wc, w2.key, sessionId, tz, flight, perfBucket(w2.wc));
    flight.waiters = flight.waiters.concat(rest);
    return;
  }
  snapFlightFail(flight, "busy");
}

function spawnSnapshot(wc, key, sessionId, tz, flight, inflight) {
  /* WP03 单飞 owner（可换任）：为 flight 起一次 Python；owner 窗销毁/被取代/被挤杀时把换任交给
   * 第一个存活等待者（下一拍），不为取消一个等待者误杀其它等待者、也不让等待者悬在死 owner 上。 */
  let py;
  const pa = pythonArgv();
  try { py = spawn(pa.exe, pa.pre.concat(["-B", ZUSAGE, "perf", "snapshot", JSON.stringify({ session_id: sessionId, tz_offset_min: tz })]), { windowsHide: true }); }
  catch (e) {
    flight.done = true;
    if (PERF_SNAP_FLIGHTS.get(flight.flightKey) === flight) PERF_SNAP_FLIGHTS.delete(flight.flightKey);
    if (!inflight.size) perfInflight.delete(wc.id);
    deliverPluginRequest(wc, key, { ok: false, status: "error", reason: "spawn_failed" });
    const list = flight.waiters; flight.waiters = [];
    for (const waiter of list) {   // spawn 失败：等待者各自拿 spawn_failed（客户端退避重试）
      try { deliverPluginRequest(waiter.wc, waiter.key, { ok: false, status: "error", reason: "spawn_failed" }); } catch (e2) { }
    }
    return;
  }
  inflight.set(key, py);
  let finished = false;
  const chunks = []; let size = 0;
  const release = () => {
    if (inflight.get(key) === py) inflight.delete(key);
    if (!inflight.size && perfInflight.get(wc.id) === inflight) perfInflight.delete(wc.id);
    perfCheckIdle();
  };
  const broadcast = (result) => {
    for (const waiter of flight.waiters) {
      if (typeof waiter.wc.isDestroyed === "function" && waiter.wc.isDestroyed()) continue;   // 随窗走的等待者不回包
      try { deliverPluginRequest(waiter.wc, waiter.key, Object.assign({}, result, { requestId: waiter.key })); } catch (e) { }
    }
  };
  const finish = (result) => {
    if (finished) return;
    if (py.__zuPerfSuperseded) return abandon(false);
    finished = true;
    clearTimeout(killTimer);
    release();
    flight.done = true;
    if (PERF_SNAP_FLIGHTS.get(flight.flightKey) === flight) PERF_SNAP_FLIGHTS.delete(flight.flightKey);
    broadcast(result);
    deliverPluginRequest(wc, key, result);
  };
  const abandon = (keepBucket) => {
    if (finished) return;
    finished = true;
    clearTimeout(killTimer);
    if (inflight.get(key) === py) inflight.delete(key);
    if (!keepBucket) {   // 调用方（挤杀/取代/随窗清理）自己管桶时不碰桶与排水
      if (!inflight.size && perfInflight.get(wc.id) === inflight) perfInflight.delete(wc.id);
      perfCheckIdle();
    }
    /* 等待者不能悬在死掉的 owner 上：下一拍换任；没人可接手就各回错误 */
    if (flight.waiters.length) {
      if (!flight.armed) { flight.armed = true; setTimeout(() => snapFlightRespawn(flight, sessionId, tz), 0); }
    } else {
      flight.done = true;
      if (PERF_SNAP_FLIGHTS.get(flight.flightKey) === flight) PERF_SNAP_FLIGHTS.delete(flight.flightKey);
    }
  };
  const killTimer = setTimeout(() => { try { py.kill(); } catch (e) { } finish({ ok: false, status: "error", reason: "timeout" }); }, PERF_WATCHDOG_MS);
  if (killTimer && typeof killTimer.unref === "function") killTimer.unref();
  py.__zuPerfAbandon = () => abandon(true);   // 同 requestId 被取代：同窗会立刻重入并自起航班次
  py.__zuPerfSnapFlight = flight;
  py.stdout.on("data", (d) => { size += d.length; if (size <= PERF_STDOUT_CAP) chunks.push(d); });
  py.stderr.on("data", () => { });
  py.on("error", () => finish({ ok: false, status: "error", reason: "spawn_failed" }));
  py.on("close", (code) => {
    if (py.__zuPerfSuperseded || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) return abandon(false);
    if (size > PERF_STDOUT_CAP) return finish({ ok: false, status: "error", reason: "too_large" });
    let parsed = null;
    try {
      const text = Buffer.concat(chunks).toString("utf8");
      const nl = text.indexOf("\n");
      parsed = JSON.parse(nl >= 0 ? text.slice(0, nl) : text);
    } catch (e) { parsed = null; }
    if (code !== 0 || !parsed || typeof parsed !== "object" || parsed.v !== 1 || typeof parsed.ok !== "boolean") {
      return finish({ ok: false, status: "error", reason: "bad_output" });
    }
    if (parsed.ok === true && parsed.data && parsed.data.session_id === sessionId) {
      perfCacheStore(flight.cacheKey, JSON.stringify(parsed), parsed, PERF_SNAP_TTL_MS, wc.id);
    }
    finish({ ok: true, requestId: key, sessionId, perf: parsed });
  });
}

function perfLocal(req, wc, sessionId) {
  const inflight = perfBucket(wc);
  perfSupersede(wc, req.requestId);
  const key = req.requestId;
  /* tz_offset_min（V4.4 §10）：渲染端本地时区偏移分钟（-getTimezoneOffset()），钳 ±840。 */
  const tzRaw = req.tzOffsetMin;
  const tz = typeof tzRaw === "number" && isFinite(tzRaw) ? Math.max(-840, Math.min(840, Math.round(tzRaw))) : 0;
  /* WP03：snapshot 接入既有缓存与单飞（复用 perfCache/perfFlightKey，不建第二套）——
   * 暖打开命中即回（0 次 Python）；同键并发（多窗/主链+精简链）合班只跑一次。 */
  const snapQuery = { session_id: sessionId, tz_offset_min: tz };
  const snapCacheKey = perfCacheKey("snapshot", snapQuery);
  const snapHit = perfCacheLookup(snapCacheKey);
  if (snapHit) {
    let snapParsed = null;
    try { snapParsed = JSON.parse(snapHit.text); } catch (e) { snapParsed = null; }
    if (snapParsed && typeof snapParsed === "object" && snapParsed.v === 1) {
      return deliverPluginRequest(wc, key, { ok: true, requestId: key, sessionId, perf: snapParsed, cached: true, as_of_ms: snapHit.asOfMs });
    }
    perfCache.delete(snapCacheKey);
  }
  const snapFlightKey = perfFlightKey("snapshot", snapQuery);
  const snapFlight = PERF_SNAP_FLIGHTS.get(snapFlightKey);
  if (snapFlight && !snapFlight.done) {
    snapFlight.waiters.push({ wc, key, sessionId });
    return;   // 挂班：owner 完成时广播（各回各 requestId）；owner 窗销毁时换任
  }
  const snapOwn = { done: false, armed: false, waiters: [], cacheKey: snapCacheKey, flightKey: snapFlightKey };
  PERF_SNAP_FLIGHTS.set(snapFlightKey, snapOwn);
  spawnSnapshot(wc, key, sessionId, tz, snapOwn, inflight);
}


module.exports = { id: "performance", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    return {
      activate() { },
      /* 健康检查拿真逻辑说话（specs/main-process-domains.md §9）：只查「函数还在不在」是死代码。挑这个域
       * 坏了最危险、又不落盘的判定自检——会话门必须认得合法 id 且必须拒掉带「:」的远端身份，ZUSAGE 必须是
       * 非空脚本路径；正则被改宽或接线缺失的候选在这里被拒、旧代继续服务。 */
      health() {
        return typeof handlePerfRequest === "function" && typeof ZUSAGE === "string" && ZUSAGE
          && PERF_SESSION_RE.test("sess_healthcheck") && !PERF_SESSION_RE.test("remote:ssh:old:1")
          ? { ok: true } : { ok: false, detail: "performance wiring missing" };
      },
      quiesce() {
        /* 缓存随代丢弃（纯内存、可重建）；在途等自然结束（上限不变） */
        perfCache.clear();
        return perfIdle();
      },
      api: { handleRequest: handlePerfRequest, forgetWindow: forgetPerfWindow },
    };
  },
};
