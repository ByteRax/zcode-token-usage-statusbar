"use strict";
/* 主进程业务域 stats-pump：常驻查询泵。原 inject-main.cjs 的 db 活动戳、远端状态、调度（maybeSpawn / scheduleRetry /
 * requestStatsWake）、常驻 python 进程（startResident / stopResident）、一次性回退查询、载荷处理（handlePayload /
 * lastGoodPayload / 统计失败通告）、按修订下发缓存（revCache）、db 目录监听与 zusage.py 热重启检查；由
 * main-supervisor.cjs 按代际装配、经 ready 清单热换（specs/main-process-domains.md）。
 * 留在引导层的（稳定层，跨代存活）：窗口事实（activeSid / windowWorkspaces / windowTasks / scopeBindings /
 * remoteEvidence / wants 缓存与作废代际 / sentRevByWc）及其兜底修剪 pruneDeadWindows、推送出口 pushOnce 与规则 27 的
 * 按窗口去重、宿主会话库路径解析（dbFile / dbDir——宠物素材库与系统状态采样器也用它，不随泵停用）、额度子系统、
 * 热更节拍 hotTickBody。
 * 换代：排水（quiesce）等在途查询与 wants 收集自然结算，排新工作的定时器收进欠账；超时由监督核推迟换代，不打断查询。
 * 常驻进程与一次性查询进程是本代资源，随旧代回收：常驻请求按「有意停掉」作废结算（不通告），被回收的一次性查询同样
 * 不通告；新代 replay 时如有窗口就重新预热常驻进程并补拍一帧。跨代交接的状态见 exportState。
 * 子进程的 data / close / error 监听不经 scope.on 登记：那是已受理查询自己的完成通路，排水期必须照常触发
 * （scope.on 按代际门控，在途查询在排水期就永远结算不了）。查询看门狗同理用 opTimeout。
 * 下方实现逐字节取自内核，差异只有：shuttingDown 与可重绑定的模块变量（额度客户端、远控中继、宠物素材库、引擎补丁）
 * 经取值函数读（局部别名不沿用内核变量名：域与内核在同一 realm 求值，没绑定的名字会静默落到内核的全局声明上）；
 * 远端轮询间隔 remotePollMs 与手机中继共用，留在引导层、经依赖取用；
 * 在途的一次性查询留回收钩子；文末补模块导出。 */
const {
  LOG, fs, path, spawn, setTimeout, opTimeout, clearTimeout, scope,
  deps: {
    CONFIG, ZUSAGE, HERE, app, webContents, readCfgCached, pythonArgv, reprobePython, pushOnce, isMainWindowState, isLocalHostPage,
    hasWindows, dbFile, dbDir, REV_FIELDS, WANTS_REUSE_MS, REMOTE_IDENTITY_RE, activeSid, windowWorkspaces, windowTasks, scopeBindings,
    remoteEvidence, wantsCache, wantsGen, invalidateWants, pruneDeadWindows, remotePollMs, wantsGenAll, isShuttingDown, quotaDataEnabled,
    quotaPushBase, syncQuotaProviders, quotaClientNow, mobileRelayNow, petLibraryNow, enginePatchStatus,
  },
} = __zusageBind(module);

function visibility() {
  try { return __zusageBind(module).deps.visibility || {}; }
  catch (e) { return {}; }
}

/* ---------- 排新工作的定时器（经作用域门控）----------
 * 本域有六只「排新工作」的定时器：补拉（retry）、db 事件节流（db）、常驻重启（restart）、常驻空闲回收（idle）、
 * watcher 重挂（watch）、常驻预热换新的退避重试（upgrade）。它们一律经 armSlot 排在作用域的门控定时器上并统一记到期时刻，原因是排水：监督核换代事务
 * 先等本代在途操作排空（quiesce），其间门控定时器到点不会被触发（见 main-supervisor.cjs 的 scope.setTimeout）。
 * 若照旧散落成变量，排水期到点的那只被静默丢掉，而变量里还留着句柄——db 节流那只一旦这样，之后每个 db 事件都被
 * 当成「本突发已排程」挡掉，刷新链从此哑掉。所以：排水开始时把还欠着的定时器收进欠账（清句柄、留到期时刻），排水中
 * 新排的也只记账；恢复（resume，换代推迟或回退）时按剩余延时补排，换代成功则随旧代作废（新代 replay 自会补拍）。 */
const slotRetry = { due: 0, timer: 0, fn: maybeSpawn };
const slotDb = { due: 0, timer: 0, fn: fireDbEvent, unref: true };
const slotRestart = { due: 0, timer: 0, fn: startResident };
const slotIdle = { due: 0, timer: 0, fn: () => stopResident() };
const slotWatch = { due: 0, timer: 0, fn: watchDb };
const slotUpgrade = { due: 0, timer: 0, fn: retryUpgrade, unref: true };
const SLOTS = [slotRetry, slotDb, slotRestart, slotIdle, slotWatch, slotUpgrade];
let draining = false;   // 排水中：监督核的换代事务在等本代在途操作
let disposed = false;   // 本代已释放：迟到的回调只收尾自己，不再排新工作
function armSlot(s, ms) {
  cancelSlot(s);
  s.due = Date.now() + ms;
  if (draining || disposed) return;
  s.timer = setTimeout(() => { s.timer = 0; s.due = 0; s.fn(); }, ms);
  if (s.unref && s.timer && typeof s.timer.unref === "function") s.timer.unref();
}
function cancelSlot(s) {
  if (s.timer) clearTimeout(s.timer);
  s.timer = 0;
  s.due = 0;
}
/* 排水等待者：在途查询（busy）与 wants 收集（collectingWants）清零时兑现（时限由监督核把关） */
const idleWaiters = new Set();
function checkIdle() {
  if (busy || collectingWants || !idleWaiters.size) return;
  for (const resolve of Array.from(idleWaiters)) resolve();
  idleWaiters.clear();
}

/* 快照按修订下发：常驻 serve 请求带 since（各块已知
 * rev），zusage.py 对 rev 未变的块只回 {field_rev} 省略块体；revCache 记「请求集合 →
 * 上一帧块缓存」，响应处理时先回填再存 lastGoodPayload / 推送——渲染端收到的每帧仍是
 * 语义完整的全量帧，规则 27 的按窗口 _ref 去重与 need-full-snapshot 补推照常工作，渲染
 * 端零改动、无能力握手。reqKey=JSON.stringify([sids, scopes])（maybeSpawn 已排序，同集合
 * 同键）：集合/范围变了整体不附 since、不拼不同请求的缓存。只在常驻路径附 since
 * （legacySpawn 一次性进程 rev 必不重复，附了永远落空）；legacySpawn 的成功响应仍刷新
 * 缓存（无害：常驻重启后首批 since 必不匹配，Python 回全量自愈）。降级帧（块体与 _rev
 * 都缺）不回填、该字段本轮不进缓存（下一帧不发 since，Python 重发全量）。随主进程生灭，
 * 不落盘。 */
let revCache = null;   // { reqKey, blocks: { field: { rev, val } } }
function revReqKey(request) {
  return JSON.stringify([request.sids || [], request.scopes || []]);
}
function revSinceFor(request) {
  if (!revCache || revCache.reqKey !== revReqKey(request)) return null;
  const since = {};
  for (let i = 0; i < REV_FIELDS.length; i++) {
    const b = revCache.blocks[REV_FIELDS[i]];
    if (b && typeof b.rev === "string" && b.rev && b.val && typeof b.val === "object") since[REV_FIELDS[i]] = b.rev;
  }
  return Object.keys(since).length ? since : null;
}
function revMergeInto(payload, reqKey, sinceSent) {
  const blocks = {};
  for (let i = 0; i < REV_FIELDS.length; i++) {
    const field = REV_FIELDS[i];
    if (sinceSent && sinceSent[field] && payload[field] === undefined && typeof payload[field + "_rev"] === "string") {
      /* 块体省略（rev 未变）：rev 与缓存一致才回填；不一致（防御）按降级丢弃不回填 */
      const cached = revCache && revCache.reqKey === reqKey ? revCache.blocks[field] : null;
      if (cached && cached.rev === payload[field + "_rev"] && cached.val && typeof cached.val === "object") payload[field] = cached.val;
    }
    const val = payload[field], rev = payload[field + "_rev"];
    if (val !== null && typeof val === "object" && typeof rev === "string" && rev) blocks[field] = { rev, val };
  }
  revCache = Object.keys(blocks).length ? { reqKey, blocks } : null;
}

/* ---------- 会话重块按修订下发（issue #1049）----------
 * zusage.py 把完整会话行里最贵的 sub / agentUsage 两个重块按「会话族数据变没变」缓存，
 * 重块对象带进程内修订号（行上的 heavy_rev）。这里做三件事，只在至少一个窗口的渲染端
 * 声明了能力之后启用（wants 串带 h:1 = 新浮层会还原 heavy_ref）：
 *   ① 请求：常驻请求行附 heavy:{sid: 主进程已持有的修订号}（一次性进程 legacySpawn 不附）；
 *      Python 对修订号未变的行只回 heavy_rev、省略重块，省掉序列化 / 管道 / 解析。
 *   ② 回填：响应里缺重块的行按 sid+rev 从 heavyCache 拷回，之后 lastGoodPayload / 推送 /
 *      暖推拿到的都是完整行（规则 27 的 revCache 同款纪律：先回填、再存、再推）。
 *   ③ 推送：对声明了能力的窗口，已向该窗全量下发过且修订号未变的重块折成
 *      heavy_ref:{_ref:"unchanged",rev}（浅拷贝载荷与行，不改窗口间共用的对象；未声明能力的
 *      窗口与不经本域的推送路径一律整帧）。渲染端按 sid 从粘性缓存还原，缓存缺失时经既有
 *      need-full-snapshot 要一帧全量。
 * 能力与「已下发修订号」都绑在 wants 代际上：导航 / 重注入 / 窗口 IPC 之后渲染端缓存与 pane
 * 集合都可能换了，对不上代际就当没声明 / 没下发，等下一次 wants 读回重新认领（期间整帧）。
 * 回填与 wants 代际无关：请求发出后能力掉了，响应里的省略行照样要回填。 */
const HEAVY_KEYS = ["sub", "agentUsage"];
let heavyCache = new Map();      // sid → { rev, blocks }
let heavyCapByWc = new Map();    // wcId → 读到 h:1 时的 wants 代际
let heavySentByWc = new Map();   // wcId → { gen, sids: Map<sid, rev> }
let lastFrameBytes = 0;          // 上一条常驻响应行的字节数（诊断用）
function heavyCapable(wcId) {
  return heavyCapByWc.has(wcId) && heavyCapByWc.get(wcId) === (wantsGen.get(wcId) || 0);
}
function heavyAnyCapable() {
  for (const wc of webContents.getAllWebContents()) if (heavyCapable(wc.id)) return true;
  return false;
}
function heavyHasBlocks(row) {
  for (let i = 0; i < HEAVY_KEYS.length; i++) if (row[HEAVY_KEYS[i]] !== undefined) return true;
  return false;
}
function heavySinceFor() {
  if (!heavyAnyCapable()) return null;
  /* 缓存为空也要带空对象：Python 只在请求带 heavy 键时才给完整行登记修订号，
   * 不带就永远拿不到第一个修订号（协议启动死锁，端到端探针实证）。 */
  const out = {};
  for (const [sid, entry] of heavyCache) out[sid] = entry.rev;
  return out;
}
function heavyMergeRow(row) {
  const rev = row.heavy_rev;
  if (typeof rev !== "string" || !rev || typeof row.sid !== "string") return;
  if (heavyHasBlocks(row)) {
    const blocks = {};
    for (let i = 0; i < HEAVY_KEYS.length; i++) if (row[HEAVY_KEYS[i]] !== undefined) blocks[HEAVY_KEYS[i]] = row[HEAVY_KEYS[i]];
    if (heavyCache.size > 64) heavyCache.clear();   // 保险防膨胀：只影响能否省一次全量
    heavyCache.set(row.sid, { rev, blocks });
    return;
  }
  /* 重块省略：rev 与缓存一致才回填。不一致（缓存被清 / 常驻重启交错）按缺块降级——该 sid
   * 已不在缓存里，下一帧请求不带它的修订号，Python 回全量自愈。 */
  const cached = heavyCache.get(row.sid);
  if (cached && cached.rev === rev) {
    for (let i = 0; i < HEAVY_KEYS.length; i++) if (cached.blocks[HEAVY_KEYS[i]] !== undefined) row[HEAVY_KEYS[i]] = cached.blocks[HEAVY_KEYS[i]];
  }
}
function heavyMergeInto(payload) {
  if (!payload || typeof payload !== "object") return;
  if (payload.session && typeof payload.session === "object") heavyMergeRow(payload.session);
  if (Array.isArray(payload.recent)) {
    for (let i = 0; i < payload.recent.length; i++) if (payload.recent[i] && typeof payload.recent[i] === "object") heavyMergeRow(payload.recent[i]);
  }
}
function heavyWindowHidden(wc) {
  try { return typeof visibility().windowHidden === "function" && visibility().windowHidden(wc); }
  catch (e) { return false; }
}
function heavyViewFor(wc, payload) {
  if (!heavyCapable(wc.id)) return payload;
  const gen = wantsGen.get(wc.id) || 0;
  let sent = heavySentByWc.get(wc.id);
  if (!sent || sent.gen !== gen) { sent = { gen, sids: new Map() }; heavySentByWc.set(wc.id, sent); }
  let view = null;
  const rewrite = (row) => {
    const rev = row.heavy_rev;
    if (typeof rev !== "string" || !rev) {
      /* 不带修订号的行（一次性进程的帧 / 未入缓存的重块）：渲染端拿到的是无修订号的全量，
       * 记录作废——之后的修订号帧先全量一次，再折 _ref。 */
      if (heavyHasBlocks(row)) sent.sids.delete(row.sid);
      return row;
    }
    if (sent.sids.get(row.sid) === rev && heavyHasBlocks(row)) {
      const copy = {};
      for (const k in row) if (k !== "heavy_ref" && !HEAVY_KEYS.includes(k)) copy[k] = row[k];
      copy.heavy_ref = { _ref: "unchanged", rev };
      return copy;
    }
    /* 只有带着重块的行才登记：回填失败的行（有修订号、没有块）渲染端学不到缓存，
     * 登记了下一帧就会折出必然 miss 的 _ref。 */
    if (heavyHasBlocks(row)) sent.sids.set(row.sid, rev);
    else sent.sids.delete(row.sid);
    return row;
  };
  if (payload.session && typeof payload.session === "object") {
    const row = rewrite(payload.session);
    if (row !== payload.session) { view = Object.assign({}, payload); view.session = row; }
  }
  if (Array.isArray(payload.recent)) {
    for (let i = 0; i < payload.recent.length; i++) {
      const row = payload.recent[i];
      if (!row || typeof row !== "object") continue;
      const out = rewrite(row);
      if (out === row) continue;
      if (!view) view = Object.assign({}, payload);
      if (view.recent === payload.recent) view.recent = payload.recent.slice();
      view.recent[i] = out;
    }
  }
  return view || payload;
}

/* 规则 22 / 28：渲染端切回可见（300ms 槽）经插件请求通道请求立即补拉一帧。不等 activity_min_ms
 * 间隔，但仍受规则 16 的慢帧冷却约束（冷却期内保留请求，由到点的 scheduleRetry 补拍）；查询在途
 * 或正在收集 wants 时忽略——那一帧本来就会推。返回是否受理（回执给渲染端）。 */
let wakePending = false;
let desktopDirty = false;
function desktopHidden() {
  try { return typeof visibility().windowActivity === "function" && visibility().windowActivity() === "hidden"; }
  catch (e) { return false; }
}
function requestStatsWake() {
  if (isShuttingDown() || busy || collectingWants || wakePending) return false;
  if (hasWindows() && desktopHidden()) { desktopDirty = true; cancelSlot(slotRetry); return false; }
  wakePending = true;
  maybeSpawn();
  return true;
}
function visibilityChanged() {
  if (hasWindows() && desktopHidden()) {
    if (slotRetry.due || slotDb.due || slotRestart.due) desktopDirty = true;
    cancelSlot(slotRetry);
    cancelSlot(slotRestart);
    if (slotIdle.due || slotIdle.timer) return;
    armResidentIdle();
    return;
  }
  cancelSlot(slotIdle);
  if (!desktopDirty && lastStamp && dbStamp() !== lastStamp) desktopDirty = true;
  if (!desktopDirty || busy || collectingWants) return;
  desktopDirty = false;
  wakePending = true;
  maybeSpawn();
}

function dbStamp() {
  let m = 0;
  const file = dbFile();
  const dir = path.dirname(file);
  const base = path.basename(file) || "db.sqlite";
  for (const f of [base, base + "-wal", base + "-shm"]) {
    try { m = Math.max(m, fs.statSync(path.join(dir, f)).mtimeMs); } catch (e) { }
  }
  return m;
}

/* 远端状态按 (sid, workspaceIdentity) 隔离；显式可信 scope 首查失败也续查。
 * 请求直接携带 identity，不依赖上一份 payload 的临时目标序号。
 * 最后成功 remote 标记保留 10 分钟，pending 保证失败后持续恢复。 */
const REMOTE_STICKY_MS = 10 * 60 * 1000;
const remoteSids = new Map();      // sid → lastSeen ms
const pendingSids = new Map();     // sid → next attempt ms
let targetByIdentity = new Map();  // workspaceIdentity → 目标键（最近一次 payload）
function isRemoteSid(s) {
  const t = remoteSids.get(s);
  if (t === undefined) return false;
  if (Date.now() - t > REMOTE_STICKY_MS) { remoteSids.delete(s); return false; }
  return true;
}
let collectingWants = false;
let wantsCacheAt = 0;
let busy = false;
let pushCount = 0;
let diagBootPending = true;   // 规则 26：首个成功落盘的 diag 之前为真（见 handlePayload）
let lastSpawn = 0;    // 上次发起查询时刻（activity_min_ms 限频用）
let lastQueryMs = 0;  // 上一帧实际耗时（规则 16：慢帧自适应冷却，占空比封顶约 50%；本地慢帧经修订收紧到 25%）
let lastDoneAt = 0;   // 上一帧结算时刻（冷却从结算起算：从发起起算时慢帧结算瞬间间隔已满，仍会无缝连发）
let lastQueryLocal = true;   // 上一帧是否纯本地（规则 16 修订：只有本地慢帧收紧占空比，远端/混合帧不收紧）
let lastStamp = 0;    // 上次拉取时的 db mtime（去重：无新写入不拉）
let lastWants = "";   // 上次查询用的会话 id 集合（变化即拉，防"会话切了但 db 没写入"滞留旧数据）
let lastRequest = { sids: [], scopes: [] };
let lastSourceStamp = "";
  function scopeKey(sid, identity) { return JSON.stringify([sid, identity || ""]); }
  function requestKeys(request) {
    return request.sids.map((sid) => scopeKey(sid, "")).concat(request.scopes.map((s) => scopeKey(s.sid, s.workspaceIdentity)));
  }
  /* 规则 16 修订（2026-12-23）：纯本地慢帧的占空比上限由 50% 连续收紧到 25%。
   * 冷却 = T + 2·max(0, T − 有效间隔/2)。T ≤ 间隔/2 时加量为 0——旧限频门（发起+间隔）本就比
   * 冷却更严，快帧节奏与修订前逐字一致；T 越过间隔一半后每多 1ms 冷却多等 2ms，周期 = 4T − 有效间隔，
   * 占空比 T/(4T − 间隔) 从 50% 连续降到 25%（T=1s→40%、2s→31%、6s→27%），不在间隔一半处跳变。
   * 只对纯本地帧生效：远端帧与混合帧的耗时含 ssh 往返、不占本机 CPU，冷却仍取 T（与修订前一致）。
   * 代价：本地慢帧的刷新周期由 ~2T 变为 ~4T。activity_min_ms 仍是下限。 */
  function cooldownMs(effWait) {
    return lastQueryMs + (lastQueryLocal ? 2 * Math.max(0, lastQueryMs - effWait / 2) : 0);
  }
  function isLocalRequest(request) {
    return !(request.scopes || []).length && !(request.sids || []).some((sid) => isRemoteSid(sid));
  }
function sourceStamp() {
  const home = (process.env && process.env.ZCODE_DESKTOP_HOME_DIR) || app.getPath("home");
  const files = [CONFIG, path.join(home, ".zcode", "v2", "setting.json")];
  return files.map((file) => { try { const s = fs.statSync(file); return `${s.mtimeMs}:${s.size}`; } catch (e) { return "missing"; } }).join("|");
}
let lastHadRemote = false;

function remoteDisabled() {
  const remote = readCfgCached().remote || {};
  return remote.auto === false && remote.enabled === false;
}

function clearRemoteRecovery() {
  remoteSids.clear();
  pendingSids.clear();
  lastHadRemote = false;
  cancelSlot(slotRetry);
}

function handlePayload(payload) {
  const disabled = remoteDisabled();
  if (disabled) clearRemoteRecovery();
  // serve 的 error 是查询失败，不是空快照；不可清掉重试状态和最后成功数据显示。
  if (!payload || typeof payload !== "object" || payload.error) return;
  lastGoodPayload = payload;
  const quota = quotaClientNow();   // 内核的额度客户端是可重绑定的模块变量：取当前实例
  if (quota && quotaDataEnabled()) {
    /* 额度三步与统计推送隔离：任一步抛错只记日志，本帧按
     * 不含 quota 的原快照继续推送——额度模块异常不得让状态条停在零值。 */
    try {
      if (payload.scnet_estimate !== undefined) quota.noteSnapshotExtras({ scnet: payload.scnet_estimate });
      syncQuotaProviders();
      payload = Object.assign({}, payload, { quota: quota.view() });
    } catch (e) { LOG("quota update failed; pushing stats without quota:", e && e.message); }
  }
  const now = Date.now();
  const marks = new Set();
  for (const r of (payload.recent || [])) if (r && r.remote && r.sid && !r.remote_error && !r.remote_missing) {
    const key = scopeKey(r.sid, r.workspace_identity);
    marks.add(key);
    remoteSids.set(key, now);
  }
  const idents = new Map();
  for (const t of (payload.remote_targets || [])) {
    if (!t || !t.key) continue;
    for (const id of (t.identities || [])) if (id) idents.set(String(id), String(t.key));
  }
  targetByIdentity = idents;
  const notLocal = new Set(Array.isArray(payload.not_local) ? payload.not_local : []);
  const poll = remotePollMs();
  const keys = requestKeys(lastRequest);
  for (const key of keys) {
    const [sid, identity] = JSON.parse(key);
    if (marks.has(key)) { pendingSids.delete(key); continue; }
    const remote = readCfgCached().remote || {};
    if (identity && !(remote.auto === false && remote.enabled === false) || (notLocal.has(sid) && payload.remote_enabled && remote.enabled === true)) pendingSids.set(key, now + poll);
    else { pendingSids.delete(key); remoteSids.delete(key); }
  }
  for (const key of pendingSids.keys()) if (!keys.includes(key)) pendingSids.delete(key);
  if (disabled) clearRemoteRecovery(); // 关闭期间返回的迟到成功快照也不能重建粘性标记。
  else lastHadRemote = keys.some((key) => isRemoteSid(key) || pendingSids.has(key));
  const pushTargets = webContents.getAllWebContents();
  let heavyPush = false;
  for (let i = 0; i < pushTargets.length && !heavyPush; i++) heavyPush = heavyCapable(pushTargets[i].id);
  for (const wc of pushTargets) {
    /* 规则 27 同款纪律（「可见性门之后登记」）：pushOnce 对隐藏窗口不推送，这里就不能把这一帧记成
     * 「已向本窗下发」——否则恢复可见后的同修订号帧会被折成 _ref，而渲染端其实没收到过那份全量 */
    pushOnce(wc, heavyPush && !heavyWindowHidden(wc) ? heavyViewFor(wc, payload) : payload);
  }
  /* 定位诊断：收集每个窗口各自的 __zusageDiag，附加泵侧证据后写 diag-<n>.json（多窗口互不覆盖）。
   * 规则 26诊断落盘门控：首个推送帧（pushCount === 1）恒写——
   * install_monitor.py 只靠 diag-<n>.json 的更新时间确认注入链路已加载；此后仅 config.diag === true
   * （显式开启）时按原节奏（每 15 次推送）收集，diag 缺省 / false / 非布尔一律关闭（缺省由开改关，
   * 省掉常驻 executeJavaScript + 同步写盘）。
   * diagBootPending：首帧时渲染端可能尚未注入（__zusageDiag 不存在，读回 "null" 不落盘）——这不算
   * 「首帧已写」，否则默认关的用户 monitor 永远等不到注入证据；于是沿每 15 次的节奏续探，直到首次
   * 成功落盘为止（失败探测只多一次 evaluate，不写盘）。 */
  pushCount++;
  const diagOn = readCfgCached().diag === true;
  if (pushCount === 1 || (pushCount % 15 === 1 && (diagOn || diagBootPending))) collectDiag();
}

/* 收集每个窗口各自的 __zusageDiag 写 diag-<n>.json（多窗口互不覆盖）。泵侧按上面的门控调用；
 * injectOverlay 成功后若首份 diag 还没落盘也补探一次——首帧可能早于注入（读回 null），而空闲会话
 * 的下一帧要等到第 16 次推送才来，install_monitor 会在 120 秒后才见不到注入证据。 */
function collectDiag() {
  let idx = 0;
  for (const wc of webContents.getAllWebContents()) {
    if (!isMainWindowState(wc) || wc.isDestroyed()) continue;
    if (desktopHidden()) return;
    const file = path.join(HERE, "diag-" + idx + ".json");
    idx++;
    /* 只读宿主本地页（与 pushOnce / pollPluginRequests 同口径）：外部页面既没有 __zusageDiag，
     * 也不能把它返回的任意内容落盘。文件序号仍按窗口顺序编，不受跳过影响。 */
    if (!isLocalHostPage(wc)) continue;
    if (typeof visibility().windowHidden === "function" && visibility().windowHidden(wc)) continue;
    wc.executeJavaScript("JSON.stringify(window.__zusageDiag||null)", true)
      .then((s) => {
        if (s && s !== "null") {
          diagBootPending = false;
          try {
            const obj = JSON.parse(s);
            obj.pump = {
              version: 11,
              resident: !!pyRes,
              activeMap: Array.from(activeSid.entries()).slice(0, 12),
              wants: lastWants,
              queryMs: lastQueryMs,      // issue #1049：上一帧查询墙钟耗时（含 Python 建帧与管道）
              frameBytes: lastFrameBytes,   // 上一条常驻响应行字节数（一次性进程帧不计）
              heavyCached: heavyCache.size,   // 已持有重块的会话数（协议启用后 >0）
            };
            obj.enginePatch = enginePatchStatus();
            fs.writeFileSync(file, JSON.stringify(obj));
          } catch (e2) {
            try { fs.writeFileSync(file, s); } catch (e) { }
          }
        }
      })
      .catch(() => { });
  }
}

function collectDiagIfPending() {   // 内核 injectOverlay 成功后补探：首份 diag 还没落盘才收集
  if (diagBootPending) collectDiag();
}
function onWindowsGone() {   // 内核 hook：末窗关闭——撤补拉定时器、清去重键、停常驻进程
  cancelSlot(slotRetry);
  lastHadRemote = false;
  lastWants = "";
  lastStamp = 0;
  heavyCache.clear();   // issue #1049：末窗关闭，常驻进程随之回收；重开窗口首帧全量
  heavyCapByWc.clear();
  heavySentByWc.clear();
  stopResident();
}

/* ---------- 常驻查询进程（v8）：zusage.py serve，stdin 请求行 / stdout 响应行 ---------- */
let pyRes = null;        // 在用常驻实例：{ proc, buf, waiters: [fn], born, epoch }
let pyFail = 0;          // 启动 30s 内退出次数（>=3 判不稳定，回退一次性 spawn）
let pyBackoff = 1000;
/* ---------- 全面热更新 3.0（specs/hot-update-3.md §S4）：预热换新与纪元隔离 ----------
 * 闭包文件变了不再直接杀旧起新：只读的快照查询允许短时双实例——先起候选、把最近一次请求重放给它预热，
 * 候选回出第一帧合法 JSON 才切换路由；旧实例在途请求自然结算（结果按纪元丢弃，不覆盖新实例）、排空后回收。
 * 候选失败就释放它、旧实例继续服务（退避后下一拍再试，连失败三次退回串行重启）。内存受限、刚失败过、
 * 没有可重放的请求（没有旧实例）时走串行：停旧起新，缓存随新进程重建。
 * epoch：每起一个进程 +1。一笔请求记下它属于哪个纪元；结算时纪元不是当前在用实例的一律不落缓存、不进
 * 补推基线、不通告——旧实例的迟到帧永远覆盖不了新实例的结果。 */
let pyCand = null;        // 预热中的候选：{ state, timer, changed }
let pyCandFail = 0;       // 候选连续失败次数（与在用实例的 pyFail 分开记：候选不稳不该拖垮还在服务的旧实例）
let pyCandBackoff = 1000; // 候选失败后重试预热换新的退避
const PY_CAND_TRIES = 3;  // 候选连败到这个次数就退回串行重启
let pyEpochSeq = 0;       // 常驻实例纪元（进程内单调）
let pyLastRequest = null; // 最近一次发给常驻的请求行（不带 since）：预热候选时重放
let pyClosure = null;     // 部署工具登记的常驻闭包 { mtime, files }；没有登记时沿用只盯入口与价表的旧口径
let pyClosureStamps = null;   // 闭包各文件上次的 mtime（0 = 未部署）；闭包清单变化后重记，不拿旧 stamp 误判
/* 没有登记时的缺省监视面（＝3.0 之前的旧行为：只盯入口与价表）；与两处「闭包全名单」不是一回事——
   PYC_WARM_TARGETS 与 zusage.py 的 _SERVE_READY_DEFAULT 是「常驻进程实际会导入的本地模块」（预热与 ready 记录按它算）。
   部署工具写过 py-closure.json 之后监视面就是登记的那份全名单。 */
const PY_CLOSURE_DEFAULT = ["zusage.py", "token_pricing.py"];
function residentAllowed() {
  return !isShuttingDown() && readCfgCached().resident !== false && pyFail < 3 && hasWindows();
}
/* 有意杀掉自己起的子进程：杀成功即出册——换代/退出时作用域不再对它重复 kill（所有权在域，作用域只兜底）。 */
function killChild(proc) { try { proc.kill(); scope.releaseChild(proc); } catch (e) { } }
function stopResident(restart = false) {
  cancelSlot(slotRestart);
  cancelSlot(slotIdle);
  cancelSlot(slotUpgrade);
  if (pyCand) {   // 预热中的候选一并收掉（退出／排水／配置关闭／回退串行）
    const cand = pyCand.state;
    clearTimeout(pyCand.timer);
    pyCand = null;
    cand.intentional = true;
    try { killChild(cand.proc); } catch (e) { }
    cand.finish();
  }
  const state = pyRes;
  if (!state) return;
  state.intentional = true;
  state.restart = restart;
  /* 有意停掉常驻进程（热更重启 / 升级 / 配置 / 退出）时，在途请求在同一调用栈里被作废结算：
   * statsStopIntentional 只在这段同步窗口内为真，runQuery 据此不作失败通告。 */
  statsStopIntentional = true;
  try {
    killChild(state.proc);
    state.finish();
  } finally { statsStopIntentional = false; }
}
/* 空闲回收阈值：冷启动实测 ~2.1s（解释器 26ms +
 * import zusage 552ms + 一次性 json 首帧 1.49–1.61s 大库），30s 短于一次「读回答 + 思考」
 * 的典型间隙，几乎每个新轮次都在重付冷启动；120s 覆盖绝大多数间隙，同时把常驻生命
 * 周期上界钉在 2 分钟（空闲零 CPU；serve 侧 _SERVE_IDLE_S=60s 先行重建连接）。不设配置键。 */
const RESIDENT_IDLE_MS = 120000;
function armResidentIdle() {
  if (slotIdle.due || slotIdle.timer) return;
  cancelSlot(slotIdle);
  if (pyRes && hasWindows() && desktopHidden()) armSlot(slotIdle, RESIDENT_IDLE_MS);
}
/* ---------- 字节码缓存预热（issue #926 T2）----------
 * 常驻进程以 `python -B -m zusage serve` 启动：不写缓存，但会读 __pycache__ 里按内容哈希生成的 .pyc。
 * 在这之前那份缓存只有部署工具（scripts/deploy_hot.py 的 _PYC_CODE）会生成——普通安装、更新、手工覆盖三种
 * 来源的用户每次冷启动都现场编译约 2 万行。这里在起常驻进程的同一拍补一次一次性编译：按内核文件 mtime 去重
 * （本代每个 mtime 只做一次），异步 spawn、不等它、失败只记一行日志——常驻进程启动与首帧都不被它挡住。
 * 去重键只看 zusage.py 的 mtimeMs，与热更检查、install-release.md §8 的部署约定同一口径：保着 mtime 的内容替换
 * （cp -p、rsync -a）不会触发预热，只影响速度、不影响结果。
 * 首次常驻启动仍可能早于缓存写完（两个进程同时起），提速从下一次启动算。
 * -B 照旧带：py_compile 是显式写盘，不受 -B 影响。目标文件按存在与否过滤，一个都不在就不起进程。
 * 可替换接缝：宿主或夹具置 globalThis.__zusagePycWarm 后由它接管预热（缺省才走下面的 spawn）——既有夹具的
 * spawn 计数与子进程账本断言只量查询/常驻进程，不必为预热放宽。 */
const PYC_WARM_TARGETS = ["zusage.py", "token_pricing.py", "usage_stats.py", "wb_usage.py"];
const PYC_WARM_CODE = "import sys, py_compile\n"
  + "for name in sys.argv[1:]:\n"
  + "    py_compile.compile(name, doraise=True, invalidation_mode=py_compile.PycInvalidationMode.CHECKED_HASH)\n";
let pycWarmedMtime = 0;   // 本代已预热过的内核 mtime（0 = 本代还没做过）
function warmPyc(pa) {
  let mtime = 0;
  try { mtime = Number(fs.statSync(ZUSAGE).mtimeMs) || 0; } catch (e) { return; }   // 内核文件读不到：不预热
  if (!mtime || mtime === pycWarmedMtime) return;
  const dir = kernelDir(ZUSAGE);
  const sep = String(ZUSAGE).indexOf("\\") >= 0 ? "\\" : "/";   // 域文件不得自行加载 path：目录从路径串里切
  const targets = PYC_WARM_TARGETS.filter((name) => { try { return fs.existsSync(dir + sep + name); } catch (e) { return false; } })
    .map((name) => dir + sep + name);   // 传绝对路径（与 deploy_hot.py 同款）：字节码里记的文件名是全路径，报错栈能定位到文件
  if (!targets.length) return;   // 一个都不在：没有可预热的对象
  pycWarmedMtime = mtime;   // 先记账：spawn 抛错也不重试，同一 mtime 只记一次日志
  const warmHook = globalThis.__zusagePycWarm;   // 局部名避开内核顶层的 hook（静态守卫按名字查漏登记）
  if (typeof warmHook === "function") { try { warmHook({ dir, targets, mtime, pa }); } catch (e) { LOG("pyc warm hook failed:", e.message); } return; }
  let proc;
  try { proc = spawn(pa.exe, pa.pre.concat(["-B", "-c", PYC_WARM_CODE], targets), { windowsHide: true, cwd: dir }); }
  catch (e) { LOG("pyc warm spawn failed:", e.message); return; }
  let errHead = "", noted = false;
  const note = (why) => { if (noted) return; noted = true; LOG("pyc warm failed:", why + (errHead ? "; stderr: " + errHead : "")); };
  if (proc.stderr && typeof proc.stderr.on === "function") proc.stderr.on("data", (d) => { if (!errHead) errHead = String(d).trim().slice(0, 200); });
  proc.on("error", (e) => note(e.message));
  proc.on("close", (code) => { if (code) note("exit " + code); });
}
function startResident() {
  if (pyRes || draining || disposed || !residentAllowed()) return;
  const state = spawnResident();
  if (state) { pyRes = state; notePyState("resident"); }
}
/* 起一个常驻进程（不接管路由）：在用实例与预热候选共用；返回它的状态对象，起不来返回 null。 */
function spawnResident() {
  let proc;
  const pa = pythonArgv();
  warmPyc(pa);
  try { proc = spawn(pa.exe, pa.pre.concat(["-B", "-m", "zusage", "serve"]), { windowsHide: true, cwd: kernelDir(ZUSAGE) }); }
  catch (e) { LOG("resident spawn failed:", e.message); reprobePython("resident-spawn-throw"); pyFail++; notePyState("spawn-failed"); return null; }
  proc.on("error", (e) => { reprobePython("resident-spawn-error:" + (e.code || e.message)); });
  const state = { proc, buf: "", waiters: [], born: Date.now(), finished: false, intentional: false, restart: false, pyEpoch: pa.epoch,
    errHead: "", epoch: ++pyEpochSeq, retireWhenIdle: false };
  LOG("resident python starting (epoch " + state.epoch + ")");
  /* 资源中心：登记自有常驻子进程——只记 pid 与出生
   * 时刻，不记命令行；中继由 sysmon-client.cjs 提供，采样器未部署时 undefined 零开销直通。 */
  const resmonRelay = globalThis.__zusageResmon;
  if (resmonRelay && typeof resmonRelay.track === "function") { try { resmonRelay.track(proc, { id: "serve" }); } catch (e) { } }
  state.finish = () => {
    if (state.finished) return;
    state.finished = true;
    const wasServing = pyRes === state;   // 在用实例；否则是预热候选或已退役的旧实例
    if (pyCand && pyCand.state === state) { clearTimeout(pyCand.timer); pyCand = null; }
    if (resmonRelay && typeof resmonRelay.untrack === "function" && proc.pid > 0) { try { resmonRelay.untrack(proc.pid); } catch (e) { } }
    if (wasServing) { pyRes = null; cancelSlot(slotIdle); }
    const pending = state.waiters;
    state.waiters = [];
    pending.forEach((w) => w(null, wasServing));   // 空结算带上「结算时它是不是在用实例」：在用的没了是真失败，已退役的被回收是过期
    if (state.intentional) {
      if (wasServing) notePyState("stopped");
      if (wasServing && state.restart && residentAllowed()) {
        if (desktopHidden()) desktopDirty = true;
        else armSlot(slotRestart, 0);
      }
      return;
    }
    if (!wasServing) {   // 候选（或已退役的旧实例）自己退了：它不是在用实例——不安排重启、不动 pyFail，旧实例继续服务
      LOG("resident python " + (state.intentional ? "old instance closed" : "candidate exited early") + (state.errHead ? "; stderr: " + state.errHead : ""));
      if (!state.intentional && !disposed && !draining) scheduleUpgradeRetry();   // 候选没等到第一帧就没了：退避后重试
      return;
    }
    if (Date.now() - state.born < 30000) {
      pyFail++;
      if (pyFail >= 3) {
        LOG("resident unstable (3 early exits), fallback to one-shot spawn" + (state.errHead ? "; stderr: " + state.errHead : ""));
        notePyState("fallback");
        return;
      }
      notePyState("exit");
      if (residentAllowed()) {
        if (desktopHidden()) desktopDirty = true;
        else armSlot(slotRestart, pyBackoff);
      }
      pyBackoff = Math.min(pyBackoff * 2, 30000);
    } else {
      pyFail = 0;
      pyBackoff = 1000;
      notePyState("exit-stable");   // 活过了不稳定窗才退：不是新字节的问题
      if (residentAllowed()) {
        if (desktopHidden()) desktopDirty = true;
        else armSlot(slotRestart, 0);
      }
    }
  };
  const fail = (e) => {
    LOG("resident failed:", e.message);
    killChild(proc);
    state.finish();
  };
  proc.on("error", fail);
  proc.stdin.on("error", fail);
  proc.on("close", state.finish);
  proc.stdout.on("data", (d) => {
    if (state.finished) return;
    state.buf += d.toString("utf8");
    if (state.buf.length > 8 * 1024 * 1024) {   // 无 newline 的异常输出不再无界累积（超时哨兵兜底前先止血）
      LOG("resident stdout overflow, dropping buffer");
      state.buf = "";
      return;
    }
    let i;
    while ((i = state.buf.indexOf("\n")) >= 0) {
      const line = state.buf.slice(0, i);
      state.buf = state.buf.slice(i + 1);
      const w = state.waiters.shift();
      if (!w) continue;
      lastFrameBytes = line.length;   // 诊断：serve 输出 ensure_ascii（纯 ASCII），字符数即字节数
      let payload = null;
      try { payload = JSON.parse(line); } catch (e) { }
      w(payload);
      if (state.retireWhenIdle && !state.waiters.length && !state.finished) retireResidentNow(state);   // 已退役：最后一笔在途结算完就回收
    }
  });
  proc.stderr.on("data", (d) => { if (!state.errHead) state.errHead = String(d).trim().slice(0, 200); });   // 只留首段：进程起不来时它是唯一的线索（例：环境里有 PYTHONSAFEPATH 时内核报 No module named zusage）
  armResidentIdle();
  /* 进程级错误处理在 spawnResident 体内统一走 fail/close（state.finish 带退避重启与
   * intentional 标记），main 侧旧版分段处理不再需要 */
  return state;
}
function killResidentForUpgrade() { stopResident(true); }   // 串行换新：停旧起新（缓存随新进程重建）
/* 已退役的旧实例：在途请求都结算了，现在回收。 */
function retireResidentNow(state) {
  state.intentional = true;
  try { killChild(state.proc); } catch (e) { }
  state.finish();
}
/* 闭包热更的入口：优先预热换新，条件不满足退回串行。changed 是变了的那个文件名。 */
function upgradeResident(changed) {
  const old = pyRes;
  /* 预热的条件：旧实例在、有最近一次请求可重放、候选没有连败到上限、没有别的候选在预热、
     内存没被约束（V8 的 constrainedMemory 在有上限时返回上限字节，没有返回 0）。任一不满足走串行。 */
  let constrained = 0;
  try { constrained = typeof process.constrainedMemory === "function" ? Number(process.constrainedMemory()) || 0 : 0; } catch (e) { constrained = 0; }
  const roomy = !constrained || constrained > 512 * 1024 * 1024;
  if (!(old && !old.finished && pyLastRequest && pyCandFail < PY_CAND_TRIES && !pyCand && roomy
        && !draining && !disposed && residentAllowed())) {
    killResidentForUpgrade();
    return;
  }
  cancelSlot(slotUpgrade);
  const cand = spawnResident();
  if (!cand) { killResidentForUpgrade(); return; }
  const timer = opTimeout(() => candidateFailed(cand, "warmup timeout"), Math.max(15000, lastQueryMs * 2));
  pyCand = { state: cand, timer, changed };
  pyLastChanged = changed;
  LOG("resident python warming a replacement for " + changed);
  cand.waiters.push((payload) => {
    /* 候选的第一帧：得是本泵读得懂的统计快照才切换——对象、不带 error、recent 是数组（两套宿主的快照帧都带它）。
       坏帧／error 载荷／别的协议的行（性能实例的 zusage_stale、握手帧、数组）按候选失败处理，旧实例继续：
       切给一个读不懂的实例，等于把零值当成功推出去，还把还在服务的旧实例一起退掉 */
    if (!pyCand || pyCand.state !== cand) return;
    clearTimeout(timer);
    pyCand = null;
    if (!payload || typeof payload !== "object" || Array.isArray(payload) || payload.error) { candidateFailed(cand, payload && payload.error ? "error frame: " + String(payload.error).slice(0, 80) : "bad first frame"); return; }
    if (!Array.isArray(payload.recent)) { candidateFailed(cand, "incompatible first frame: " + (Object.keys(payload).slice(0, 6).join(",") || "(empty)") + " (proto " + (payload.proto === undefined ? "-" : payload.proto) + ")"); return; }
    pyRes = cand;
    pyCandFail = 0;
    pyCandBackoff = 1000;
    notePyState("replaced");
    /* 语义可能变了：旧内核的块缓存作废。预热这一帧是新内核对同一请求给的全量帧，按它的 rev 重建缓存并
       成为补推基线（不推送：下一笔真实请求自会推）——之后的 since 只认新内核发过的 rev。 */
    revCache = null;
    try { const req = JSON.parse(pyLastRequest); revMergeInto(payload, revReqKey(req), null); } catch (e) { revCache = null; }
    lastGoodPayload = payload;
    LOG("resident python replaced by warmed instance (epoch " + cand.epoch + ", was " + old.epoch + ")");
    old.intentional = true;
    if (!old.waiters.length) { retireResidentNow(old); return; }
    old.retireWhenIdle = true;   // 还有在途请求：等它们各自结算（每笔自带超时哨兵）再回收
    opTimeout(() => { if (!old.finished) { LOG("resident python old instance drain timeout, killing"); retireResidentNow(old); } },
      Math.max(15000, lastQueryMs * 2) + 1000);
  });
  try {
    cand.proc.stdin.write(pyLastRequest + "\n", (error) => { if (error && !cand.finished) candidateFailed(cand, "write failed: " + error.message); });
  } catch (e) { candidateFailed(cand, "write threw: " + e.message); }
}
/* 候选失败：释放它，旧实例继续服务；退避后再试预热换新，连败到 PY_CAND_TRIES 次退回串行重启
   （停旧起新：新内核若真起不来，走的是在用实例自己的崩溃退避与一次性 spawn 回退，旧实例的稳定不被候选拖累）。 */
function candidateFailed(cand, why) {
  if (pyCand && pyCand.state === cand) { clearTimeout(pyCand.timer); pyCand = null; }
  if (cand.finished && cand.intentional) return;
  LOG("resident python candidate failed: " + why);
  cand.intentional = true;
  try { killChild(cand.proc); } catch (e) { }
  cand.finish();
  scheduleUpgradeRetry();
}
function scheduleUpgradeRetry() {
  pyCandFail++;
  if (pyCandFail >= PY_CAND_TRIES) {
    pyCandFail = 0;
    LOG("resident python replacement failed " + PY_CAND_TRIES + " times, falling back to a serial restart");
    notePyState("candidate-exhausted");
    if (pyRes && !pyRes.finished) killResidentForUpgrade();
    return;
  }
  armSlot(slotUpgrade, pyCandBackoff);
  pyCandBackoff = Math.min(pyCandBackoff * 2, 30000);
}
let pyLastChanged = null;   // 最近一次触发换新的文件：候选失败后 slotUpgrade 到点按它重试
function retryUpgrade() {
  if (!pyRes || pyRes.finished || pyCand || !pyLastChanged || draining || disposed || !residentAllowed()) return;
  upgradeResident(pyLastChanged);   // 不满足预热条件时它自己会退回串行，不会空转
}

/* 内核启动方式（2026-12-12）：模块方式 `python -B -m zusage <子命令>…`，工作目录＝内核所在目录（兄弟模块
   token_pricing 等靠它才找得到）。脚本方式 `python zusage.py …` 对主脚本从不用字节码缓存——每次现场编译
   1.9 万行（实测加载峰值 102MB／一次性查询 292ms）；模块方式读部署时刷新的缓存（29MB／201ms）。
   域文件不得自行加载 path 模块（内核静态守卫），目录从路径串里切；没有目录分隔符就当当前目录。 */
function kernelDir(file) {
  const i = Math.max(String(file).lastIndexOf("/"), String(file).lastIndexOf("\\"));
  return i > 0 ? String(file).slice(0, i) : ".";
}
/* 3.0（specs/hot-update-3.md §S4／T04）：常驻状态记录 <内核目录>/.main-gen/py-state.json。只在转折点写（在用实例换人、
 * 早退、回退一次性查询、候选失败、停掉），不是心跳。部署工具据此判定「新字节起来的常驻是不是又连着崩了」：服务自己的
 * ready 记录只证明某个进程加载了什么，证明不了它起来之后活没活。原子写；写不成一律吞掉（不让取证拖累泵）。 */
function notePyState(reason) {
  try {
    const sep = String(ZUSAGE).indexOf("\\") >= 0 ? "\\" : "/";
    const gen = kernelDir(ZUSAGE) + sep + ".main-gen";
    const serving = pyRes && !pyRes.finished ? pyRes : null;
    const row = { schema: 1, at: Date.now(), reason, epoch: pyEpochSeq, pid: serving && serving.proc && serving.proc.pid > 0 ? serving.proc.pid : null,
      resident: !!serving, mode: pyFail >= 3 ? "oneshot" : "resident", failures: pyFail, candidateFails: pyCandFail,
      error: statsError && statsError.message ? String(statsError.message).slice(0, 160) : null };
    fs.mkdirSync(gen, { recursive: true });
    const tmp = gen + sep + ".py-state.json." + process.pid + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(row));
    fs.renameSync(tmp, gen + sep + "py-state.json");
  } catch (e) { }
}
/* 统一查询入口：resident 可用走 JSON 行协议（scopes 路由请求），否则一次性 spawn。
 * 每笔请求只结算一次；error 载荷转 pendingSids 由远端重试链兜底。 */
function runQuery(request) {
  if (hasWindows() && desktopHidden()) { desktopDirty = true; cancelSlot(slotRetry); return; }
  busy = true;
  const startedAt = Date.now();
  let settled = false;
  /* 按修订下发：先算本请求可带的 since；响应到达先
   * 回填省略块再进 lastGoodPayload / 推送，两处拿到的都是完整帧。 */
  const reqKey = revReqKey(request);
  const sinceSent = revSinceFor(request);
  const done = (payload, cancelled, epoch, wasServing) => {
    if (settled) return;
    settled = true;
    busy = false;
    /* 3.0 纪元隔离：出这一帧的实例此刻已不是在用实例（预热换新后旧实例的迟到帧；或接任者随后就崩了、还没有
       新的接任者）——照常结算、不作失败通告，但不落缓存、不进补推基线、不推送：已退役实例的帧永远覆盖不了别人。
       空结算（实例没了）分两种：结算时它还是在使用实例（崩溃／超时被杀）——这是真正的查询失败，照旧通告；
      结算时它早已退役（预热换新后被回收）——按过期处理。 */
    const stale = epoch === undefined ? false
      : payload ? !(pyRes && pyRes.epoch === epoch)   /* 有帧：出这一帧的实例此刻不是在用实例（接任者在服务，或随后就崩了还没有新的） */
                : wasServing === false;               /* 空结算（实例没了）：它结算前就已不是在用实例——已退役的旧实例被回收 */
    if (!stale && payload && typeof payload === "object" && !payload.error) revMergeInto(payload, reqKey, sinceSent);
    if (!stale) heavyMergeInto(payload);   // issue #1049：省略的重块先回填，再进 lastGoodPayload / 推送（已退役实例的帧不回填：3.0 纪元隔离）
    /* 规则 16：记录本帧实耗与结算时刻，供 maybeSpawn 做慢帧冷却。
     * 大库/长会话单帧可能远慢于 activity_min_ms：限频若只从「发起」起算，慢帧结算瞬间间隔
     * 已满，下一帧零间隔紧接着发出，serve 连续执行把单核占满（占空比 ≈100%）。上限 15s
     * 防异常值把刷新频率永久拖死。 */
    const nowDone = Date.now();
    const spent = nowDone - startedAt;
    /* 本地标记与耗时、结算时刻同门：墙钟回拨（spent < 0）的帧三者一并不记，免得拿上一帧的耗时配这一帧的标记 */
    if (spent >= 0) { lastQueryMs = Math.min(15000, spent); lastDoneAt = nowDone; lastQueryLocal = isLocalRequest(request); }
    const keys = requestKeys(request);
    if (stale) {
      /* 被丢弃的这一帧不白丢：可见就安排一次补拍（由在用的新实例出帧），隐藏记脏等回可见 */
      if (hasWindows()) { if (desktopHidden()) desktopDirty = true; else armSlot(slotRetry, 300); }
      checkIdle();
      return;
    }
    if (payload && !payload.error) {
      statsError = null;
      /* 成功帧无条件成为补推基线（没有窗口时不推送）：否则上一份带 stats_error 的通告帧会在
       * 重开窗口后被补推 / 暖推重放成假徽标，直到下一次成功查询。判空口径与 handlePayload 的
       * 入口一致（只收对象）：真值标量行进不了基线。 */
      if (payload && typeof payload === "object") lastGoodPayload = payload;
      if (!isShuttingDown() && hasWindows()) handlePayload(payload);
    } else {
      /* 统计查询失败通告：只负责可见性，下面的远端重试链照旧。
       * cancelled：在途请求被有意停掉常驻进程作废（热更重启 / 升级 / 退出），不是查询失败，不通告。 */
      if (!cancelled) noteStatsError(payload);
      if (remoteDisabled()) {
        clearRemoteRecovery();
      } else {
        for (const key of keys) pendingSids.set(key, Date.now() + remotePollMs());
        lastHadRemote = keys.length > 0;
      }
    }
    if (!isShuttingDown() && lastHadRemote && hasWindows()) scheduleRetry(remotePollMs());
    armResidentIdle();
    if (desktopDirty && !desktopHidden() && hasWindows()) armSlot(slotRetry, 300);
    checkIdle();   // 排水等待：在途查询已结算
  };
  /* since 只附在常驻请求行上；legacySpawn 一次性
   * json 的请求行保持原样（新进程 rev 必不重复，附了永远落空），无 since 行逐字节同旧。 */
  const line = JSON.stringify(request);
  const heavySince = heavySinceFor();
  const extra = sinceSent || heavySince
    ? Object.assign({}, sinceSent ? { since: sinceSent } : null, heavySince ? { heavy: heavySince } : null) : null;
  const residentLine = extra ? JSON.stringify(Object.assign({}, request, extra)) : line;
  if (residentAllowed()) {
    cancelSlot(slotRestart);
    if (!pyRes) startResident();
    if (pyRes && pyRes.proc.stdin.writable) {
      cancelSlot(slotIdle);
      const state = pyRes;
      const epoch = state.epoch;   // 3.0：这笔请求属于这个常驻实例
      pyLastRequest = line;        // 最近一次请求（不带 since）：闭包热更时重放给候选预热
      let timedOut = false;   // 超时哨兵杀进程属于查询失败（与有意重启区分），结算时仍要通告
      const waiter = (payload, wasServing) => { clearTimeout(timer); done(payload, !payload && !timedOut && statsStopIntentional, epoch, wasServing); };
      /* 规则 16：慢帧场景下 15s 硬超时会杀掉仍在正常计算（但更慢）的常驻进程，
       * 连带丢掉全部内存缓存、下一帧从冷启动重来（8,237 条消息的会话可达此量级）。
       * 放宽到 max(15s, 2×上帧耗时)；lastQueryMs 封顶 15s，故上限实为 30s；快帧时仍是原 15000ms。 */
      const timer = opTimeout(() => {
        timedOut = true;
        LOG("resident query timeout, restarting it");
        stopResident(true);
      }, Math.max(15000, lastQueryMs * 2));
      state.waiters.push(waiter);
      try {
        state.proc.stdin.write(residentLine + "\n", (error) => {
          if (error && !state.finished) {
            LOG("resident write failed:", error.message);
            killChild(state.proc);
            state.finish();
          }
        });
      } catch (e) {
        LOG("resident write failed:", e.message);
        killChild(state.proc);
        state.finish();
      }
      return;
    }
  }
  legacySpawn(line, done);
}

/* 回退路径：沿用同款 JSON scope 请求（resident=false 不丢隔离），error/close/timeout 共用单次结算。 */
let legacyAbandon = null;   // 在途的一次性查询进程的回收钩子（至多一个：查询串行）
let legacyErrLogged = false;   // 一次性查询「没回 JSON」的 stderr 只在本进程里记一次（持续失败不刷屏）
function legacySpawn(line, done) {
  const args = ["-B", "-m", "zusage", "json"];   // -B：解释器自己不写缓存（按内容哈希的缓存由上方 warmPyc 与部署工具生成，见 domain-performance.cjs kernelDir 注释）
  if (line) args.push(line);
  let py;
  const pa = pythonArgv();
  try { py = spawn(pa.exe, pa.pre.concat(args), { windowsHide: true, cwd: kernelDir(ZUSAGE) }); }
  catch (e) { LOG("spawn failed:", e.message); reprobePython("legacy-spawn-throw"); done(null); return; }
  let out = "", finished = false;   // out 上限 8MB：异常输出止血（15s 超时兜底前不无界累积）
  let abandoned = false;   // 随代回收（dispose）的那次不算查询失败：按「有意作废」结算，不通告
  legacyAbandon = () => { abandoned = true; killChild(py); };
  const finish = (payload, cancelled) => {
    if (finished) return;
    finished = true;
    clearTimeout(killTimer);
    done(payload, cancelled);
  };
  const killTimer = opTimeout(() => {
    LOG("query timeout, killing");
    killChild(py);
    finish(null);
  }, 15000);
  py.stdout.on("data", (d) => { if (out.length < 8 * 1024 * 1024) out += d; });
  let errHead = "";
  py.stderr.on("data", (d) => { if (!errHead) errHead = String(d).trim().slice(0, 200); });
  py.on("error", (e) => { LOG("spawn failed:", e.message); reprobePython("legacy-spawn-error:" + (e.code || e.message)); finish(null); });
  py.on("close", () => {
    legacyAbandon = null;
    let payload = null;
    try { payload = JSON.parse(out); } catch (e) { }
    if (!payload && !abandoned && errHead && !legacyErrLogged) { legacyErrLogged = true; LOG("one-shot query: no JSON; stderr:", errHead); }
    finish(payload, abandoned);
  });
}

/* 触发式拉取：db 有新写入（mtime 变化）才 spawn 查询；限频不满足时安排补拉，
 * 保证限频窗口结束后最后一笔写入的数据一定被取到。 */
function scheduleRetry(ms) {
  if (desktopHidden()) { desktopDirty = true; cancelSlot(slotRetry); return; }
  armSlot(slotRetry, ms);
}
function maybeSpawn() {
  if (isShuttingDown() || disposed) return;
  if (draining) { armSlot(slotRetry, 300); return; }   // 排水中不开新查询：记一笔欠账，恢复时补拍（换代成功则由新代 replay 顶上）
  if (!hasWindows()) {
    cancelSlot(slotRetry);
    lastHadRemote = false;
    stopResident();
    activeSid.clear();
    lastWants = "";
    lastStamp = 0;
    wakePending = false;      // 规则 22/28：无窗时丢弃未消费的唤醒请求
    invalidateWants();
    return;
  }
  if (desktopHidden()) {
    if (slotRetry.due || slotDb.due || slotRestart.due) desktopDirty = true;
    cancelSlot(slotRetry);
    cancelSlot(slotRestart);
    return;
  }
  if (busy || collectingWants) { scheduleRetry(300); return; }
  const st = dbStamp();
  const cfg = readCfgCached();
  if (remoteDisabled()) clearRemoteRecovery();
  const wait = Math.max(300, cfg.activity_min_ms | 0 || 1500);
  /* 先取各窗口的"当前会话 id"：主进程 IPC 映射（应用自己上报的焦点会话，v6）优先，
   * overlay 从 localStorage 键读出的 __zusageWantSid 兜底；无窗口时直接短路（空闲零进程的
   * 设计意图）；executeJavaScript 挂 1s 超时，防渲染进程卡死导致泵永不 settle。
   * v8：全部窗口都已在 IPC 映射表里（含"已同步但无会话"的空串）时跳过整轮 eval ——
   * mine 模式下 WantSid 已非主数据源，省掉活跃期每 1.5s × N 窗口的页面求值。 */
  const wcs = webContents.getAllWebContents().filter((wc) => isMainWindowState(wc) && !wc.isDestroyed());
  if (!wcs.length) return;
  const liveIds = new Set(wcs.map((wc) => wc.id));
  pruneDeadWindows(liveIds);   // 已销毁窗口的映射兜底修剪：窗口事实归引导层所有，按活窗口集合回调
  for (const id of heavyCapByWc.keys()) if (!liveIds.has(id)) heavyCapByWc.delete(id);
  for (const id of heavySentByWc.keys()) if (!liveIds.has(id)) heavySentByWc.delete(id);
  /* 规则 28：wants 5s 内复用——全部窗口都有 5s 内的成功求值串时跳过本轮页面求值（每窗一次
   * executeJavaScript 是泵在渲染端的主进程外开销），直接用缓存拼请求；请求集未变仍由下方短路
   * 不重算。窗口集合变化 / 导航重载 / 窗口 IPC（焦点会话、工作区、任务）已各自作废对应缓存。 */
  const wantsFresh = Date.now() - wantsCacheAt < WANTS_REUSE_MS && wcs.every((wc) => wantsCache.has(wc.id));
  const withTimeout = (p, ms) => {
    let timer;
    return Promise.race([p, new Promise((r) => { timer = opTimeout(() => r(""), ms); })])   // 已受理的 wants 求值自己的 1s 上限：排水期照常有效
      .finally(() => clearTimeout(timer));
  };
  /* 各窗口的 pane 会话 id（v10，__zusageWantSids 数组，分屏多实例状态条用）+ 旧单值兜底；
   * v12 附带 __zusageSidWs（sid→workspaceIdentity）与 __zusagePaneScopes（pane 绑定，
   * 多服务器路由）。 */
  collectingWants = true;
  const readWantsJs = '(function(){var a=window.__zusageWantSids;if(!a||!a.length){a=window.__zusageWantSid?[window.__zusageWantSid]:[]}return JSON.stringify({s:a,w:window.__zusageSidWs||{},p:window.__zusagePaneScopes||{},h:window.__zusageHeavyRef?1:0})})()';
  /* 发起时的作废代际：结算时对不上（求值期间该窗被重注入 / 导航 / 窗口 IPC 作废）就不进缓存 */
  const genAll = wantsGenAll(), genOf = new Map(wcs.map((wc) => [wc.id, wantsGen.get(wc.id) || 0]));
  /* Promise.resolve().then 包裹：renderer 同步销毁时 executeJavaScript 直接 throw，
   * 转成 rejected promise 交给 catch 吞掉，别把整轮收集锁死 */
  Promise.all(wcs.map((wc) => wantsFresh
    ? Promise.resolve(wantsCache.get(wc.id))
    : withTimeout(Promise.resolve().then(() => wc.executeJavaScript(readWantsJs, true)).catch(() => ""), 1000)))
    .then((vals) => {
      if (desktopHidden()) {
        invalidateWants();
        desktopDirty = true;
        cancelSlot(slotRetry);
        return;
      }
      if (!wantsFresh) {   // 规则 28：真实求值的结果进缓存；读失败的空串不缓存（下一拍重读）
        let kept = false;
        for (let i = 0; i < wcs.length; i++) {
          if (wantsGenAll() !== genAll || (wantsGen.get(wcs[i].id) || 0) !== genOf.get(wcs[i].id)) continue;   // 求值期间已作废：结果是作废前的页面状态，丢弃
          if (vals[i]) wantsCache.set(wcs[i].id, vals[i]); else wantsCache.delete(wcs[i].id);
          kept = true;
        }
        if (kept) wantsCacheAt = Date.now();   // 有窗口被丢弃时它没有缓存项，下一拍 wantsFresh 不成立、重新求值
      }
      if (isShuttingDown() || !hasWindows()) { stopResident(); return; }
      if (desktopHidden()) { desktopDirty = true; cancelSlot(slotRetry); return; }
      /* 汇总全部窗口的全部 pane 会话（去重）：request.sids 无 identity、
       * request.scopes 带 workspaceIdentity（远端路由键）；add 的去重按 (sid, identity) 对。 */
      const request = { sids: [], scopes: [] };
      const add = (sid, identity) => {
        if (identity) {
          if (!request.scopes.some((s) => s.sid === sid && s.workspaceIdentity === identity)) request.scopes.push({ sid, workspaceIdentity: identity });
        } else if (!request.sids.includes(sid)) request.sids.push(sid);
      };
      wcs.forEach((wc, i) => {
        let parsed = {};
        try { parsed = JSON.parse(vals[i] || "{}"); } catch (e) { }
        if (parsed.h === 1) heavyCapByWc.set(wcs[i].id, genOf.get(wcs[i].id));   // issue #1049：能力声明绑在读到它的 wants 代际上
        else heavyCapByWc.delete(wcs[i].id);
        const wants = Array.isArray(parsed.s) ? parsed.s.slice() : [];
        if (activeSid.get(wc.id)) wants.push(activeSid.get(wc.id));
        const workspaces = windowWorkspaces.get(wc.id) || [];
        const trusted = new Set(workspaces.filter((w) => w.kind === "remote" && REMOTE_IDENTITY_RE.test(w.identity)).map((w) => w.identity));
        const tasks = windowTasks.get(wc.id);
        const bindings = {};
        for (const [pid, pane] of Object.entries(parsed.p || {})) {
          if (!pane || !wants.includes(pane.sid) || typeof pane.sid !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(pane.sid)) continue;
          bindings[pid] = ""; // 本地/未知 pane 显式隔离，不能从同 sid 远端绑定继承。
          if (pane.identity === "" || (pid === "workspace-main" && !Object.prototype.hasOwnProperty.call(pane, "identity"))) {
            // 工作区同步可能只含 connected remotes，不能证明主 pane 当前属于远端。
            add(pane.sid, "");
            continue;
          }
          if (!trusted.has(pane.identity)) continue;
          const taskScopes = tasks && tasks.get(pane.sid);
          if (taskScopes && !taskScopes.has(pane.identity)) continue;
          bindings[pid] = pane.identity;
          add(pane.sid, pane.identity);
        }
        for (const sid of wants) {
          if (typeof sid !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(sid)) continue;
          const raw = parsed.w && parsed.w[sid];
          const candidates = (Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : []).filter((id) => trusted.has(id));
          const taskScopes = tasks && tasks.get(sid);
          const eligible = [...new Set(candidates)].filter((id) => !taskScopes || taskScopes.has(id));
          const primary = parsed.p && parsed.p["workspace-main"];
          if (primary && primary.sid === sid && !Object.prototype.hasOwnProperty.call(primary, "identity")) continue;
          if (eligible.length === 1) {
            bindings[sid] = eligible[0];
            add(sid, eligible[0]);
          } else if (!request.scopes.some((s) => s.sid === sid)) {
            // 本地/未知不能自动借唯一历史SSH通道；Python JSON无scope默认只查本地。
            add(sid, "");
          }
        }
        scopeBindings.set(wc.id, bindings);
        /* 远端任务证据只取本窗 wants 里的 sid：无关 sid 的远端任务不能把本地 pane 一并判死。 */
        let evidence = trusted.size > 0;
        if (!evidence && tasks) {
          for (const sid of wants) {
            const scopes = tasks.get(sid);
            if (scopes && [...scopes].some((id) => REMOTE_IDENTITY_RE.test(id))) { evidence = true; break; }
          }
        }
        remoteEvidence.set(wc.id, evidence);
      });
      request.sids.sort();
      request.scopes.sort((a, b) => scopeKey(a.sid, a.workspaceIdentity).localeCompare(scopeKey(b.sid, b.workspaceIdentity)));
      const key = JSON.stringify(request);
      const src = sourceStamp();
      const keys = requestKeys(request);
      const now = Date.now();
      const remoteActive = keys.some((s) => isRemoteSid(s));
      const pendingDue = keys.some((s) => { const t = pendingSids.get(s); return t !== undefined && t <= now; });
      /* 规则 22/28：stats-wake 置位的 wakePending 让本帧越过「请求集未变」短路与 activity_min_ms
       * 限频（切回可见立即补拉一帧）；下面的规则 16 冷却门仍生效。 */
      const forced = wakePending;
      if (!forced && key === lastWants && src === lastSourceStamp && st && st === lastStamp && !remoteActive && !pendingDue) return;
      const effWait = (remoteActive || pendingDue) ? remotePollMs() : wait;
      /* 规则 16 慢帧冷却：结算后须再等 ≥ 上帧实耗才放行 → 占空比 T/(T+T) ≤ 50%。对所有帧生效、
       * 不设「T > 有效间隔」门槛：真库实测冷帧 ~1.05s 低于 activity_min_ms(1.5s)，有门槛时冷却不介入，
       * 占空比仍达 ~70%（T 贴近间隔时近 100%），且在 T 跨过间隔处从 ~100% 骤降到 50%（不连续）。
       * T ≤ 有效间隔/2 时该门被上面的旧限频门覆盖（下一帧 ≥ 发起+间隔 ≥ 结算+T），行为逐字不变。
       * 本地慢帧（T > 有效间隔/2）另按 cooldownMs 的修订加长冷却，占空比连续降到 25%。 */
      const cool = lastDoneAt + cooldownMs(effWait) - now;
      if (cool > 0) { scheduleRetry(cool + 50); return; }   // 冷却期内 wakePending 保留：到点的补拍即唤醒帧
      if (!forced && now - lastSpawn < effWait) { scheduleRetry(effWait - (now - lastSpawn) + 50); return; }
      wakePending = false;
      lastWants = key;
      lastSourceStamp = src;
      lastRequest = request;
      lastHadRemote = remoteActive || pendingDue || request.scopes.length > 0;
      if (st) lastStamp = st;
      lastSpawn = now;
      runQuery(request);
    })
    .catch(() => { })
    .finally(() => { collectingWants = false; checkIdle(); });   // 排水等待：wants 收集已结算
}

/* 监听 db 目录：WAL/主库一有写入就触发拉取；完全空闲时零进程零轮询。
 * 规则 28：事件触发的对账间隔按上一帧实耗动态退避——
 * lastQueryMs < 300 → 300ms，< 800 → 800ms，否则 1500ms（慢帧用户不再被每次写入立刻拖进下一帧）。
 * 实现是「突发首事件起一个档位时长内必对账、后到事件不顺延」的节流，不是尾随去抖：去抖间隔拉长后，
 * 流式期持续写入（事件间隔恒小于去抖）会把定时器无限重置、泵被饿死；节流保证任一写入之后 ≤ 一个
 * 档位时长必有 maybeSpawn（其内 activity_min_ms 限频与规则 16 冷却照旧），突发结束后的最后一笔
 * 同样不漏。 */
let dbWatcher = null;
function dbEventDelayMs() {
  const t = lastQueryMs;
  return t >= 800 ? 1500 : t >= 300 ? 800 : 300;
}
function fireDbEvent() {
  cancelSlot(slotDb);
  maybeSpawn();
  /* v348：远控页面用量与桌面用量采用相同的刷新触发条件——DB 写入（每次请求落库）即对账推送，
   * 不再由 mobile-relay 自己 1.5s 轮询；查询节流在其内部（MIN_PUSH_INTERVAL_MS）。 */
  try { const relay = mobileRelayNow(); if (relay) relay.pump(); } catch (e) { }
  /* Pet 3.0：系统通知服务复用同一 DB 事件——fs.watch 是主进程 OS 级监听，
   * 不受窗口可见性影响，是全部窗口隐藏时仍能拿到真实终态的唯一通路。服务未开启通知时立即返回，零额外工作。 */
  try { const petLib = petLibraryNow(); if (petLib && typeof petLib.onDbEvent === "function") petLib.onDbEvent(); } catch (e) { }
}
function onDbEvent(ev, f) {
  const base = path.basename(dbFile()) || "db.sqlite";
  if (f && !String(f).startsWith(base)) return;
  if (desktopHidden()) desktopDirty = true;
  if (slotDb.due) return;   // 本突发已排程：不顺延（见上）
  armSlot(slotDb, dbEventDelayMs());
}
function watchDb() {
  if (dbWatcher) return;
  try {
    dbWatcher = scope.watch(dbDir(), undefined, onDbEvent);
    if (!dbWatcher) return;   // 作用域不在装配/在用阶段（排水中、已释放）：登记被栅栏丢弃
    dbWatcher.on("error", () => {
      LOG("db watcher error, re-arm in 5s");
      try { dbWatcher.close(); } catch (e) { }
      dbWatcher = null;
      armSlot(slotWatch, 5000);
    });
    LOG("watching", dbDir());
  } catch (e) {
    LOG("fs.watch failed, retry in 5s:", e.message);
    armSlot(slotWatch, 5000);
  }
}

/* zusage.py / token_pricing.py 的 mtime 轮询（原在内核 hotTickBody 里的泵那一半）：两个脚本被常驻进程 import，
 * 驻内存的是旧代码，mtime 变了就重启常驻进程；token_pricing.py 未部署（旧运行目录）时记 0，随 zusage.py 重启自然加载。 */
let overlayMtimeKnown = false;
/* 常驻闭包：部署工具（scripts/deploy_hot.py）在落地 .py 后把入口的本地依赖闭包登记在
 * <内核目录>/.main-gen/py-closure.json；这里盯闭包里的每个文件，改 usage_stats.py、token_pricing.py
 * 不再需要连带 touch 入口。没有登记（旧部署工具）时沿用旧口径：只盯 zusage.py 与 token_pricing.py。
 * 清单本身变了（闭包新增了文件）就重记一遍 stamp，不拿旧 stamp 误判成「变了」。 */
function pyClosureFiles() {
  const dir = kernelDir(ZUSAGE);
  const sep = String(ZUSAGE).indexOf("\\") >= 0 ? "\\" : "/";
  try {
    const m = fs.statSync(dir + sep + ".main-gen" + sep + "py-closure.json").mtimeMs;
    if (!pyClosure || pyClosure.mtime !== m) {
      const data = JSON.parse(fs.readFileSync(dir + sep + ".main-gen" + sep + "py-closure.json", "utf8"));
      const files = data && Array.isArray(data.files)
        ? data.files.filter((n) => typeof n === "string" && /^[A-Za-z0-9_.-]+\.py$/.test(n)) : [];
      pyClosure = { mtime: m, files: files.length ? Array.from(new Set(files)) : PY_CLOSURE_DEFAULT.slice() };
      pyClosureStamps = null;
    }
  } catch (e) {
    if (!pyClosure) pyClosure = { mtime: 0, files: PY_CLOSURE_DEFAULT.slice() };
  }
  return pyClosure.files;
}
function checkScriptMtime() {   // 内核 hotTickBody 每拍经 pumpSync("checkScriptMtime") 调用
  try {
    const dir = kernelDir(ZUSAGE);
    const sep = String(ZUSAGE).indexOf("\\") >= 0 ? "\\" : "/";
    const stamps = {};
    let changed = null;
    for (const name of pyClosureFiles()) {
      let m = 0;
      try { m = fs.statSync(dir + sep + name).mtimeMs; } catch (e) { m = 0; }   // 未部署（旧运行目录）：记 0，随入口重启自然加载
      stamps[name] = m;
      if (overlayMtimeKnown && pyClosureStamps && pyClosureStamps[name] && m && m !== pyClosureStamps[name]) changed = changed || name;
    }
    if (changed && pyRes) {
      LOG(changed + " changed, upgrading resident python");
      upgradeResident(changed);
    } else if (changed && !pyRes && pyFail >= 3) {
      /* 一次性回退中闭包又变了（回滚或修复）：上一轮的不稳定判定属于旧字节，清掉重试。不清的话常驻永远回不来
       * （residentAllowed 看 pyFail），回滚到好字节也只能停在一次性查询上。坏字节重试失败会再次落回一次性回退。 */
      pyFail = 0;
      pyBackoff = 1000;
      notePyState("closure-changed");
      if (residentAllowed()) { LOG(changed + " changed, restarting resident python after one-shot fallback"); startResident(); }
    }
    pyClosureStamps = stamps;
    overlayMtimeKnown = true;
  } catch (e) { }
}

let lastGoodPayload = null;   // 补推基帧：最近一次成功的统计快照（原始载荷，不含 quota），补推时再合并当时的额度视图
/* 补推基帧：优先最近一次成功快照；统计链一帧都没成功过时用空壳。
 * 额度由主进程独立查询，不随统计查询失败一起消失——此前各补推入口都以 lastGoodPayload 非空为前提，统计持续失败时
 * 已查成功的额度永远到不了界面（chip 被摘除，⚙ 面板却显示「查询成功」）。空壳只含四个空统计字段：不带 error
 * （渲染端对带 error 的帧整帧丢弃）、不带 rev 字段（触发不了 need-full-snapshot）。四处额度补推入口与统计失败
 * 通告一律经此取基帧。 */
/* 统计查询失败记录：{ message, at }，成功帧清空、不落盘。
 * 通告载荷并入 lastGoodPayload（数据部分是 quotaPushBase()：上一次成功快照或空壳），额度重推 / 补推 / 重注入暖推自然带上。 */
let statsError = null;
/* stopResident 的同步调用栈内为真：在途请求被有意作废（热更重启 / 升级 / 配置 / 退出），不算查询失败。 */
let statsStopIntentional = false;
function noteStatsError(payload) {
  if (isShuttingDown() || !hasWindows()) return;
  const message = String((payload && payload.error) || "no response").slice(0, 160);
  if (statsError && statsError.message === message) return;   // 同一条失败不重推（远端重试链约 3 秒一次）
  statsError = { message, at: Date.now() };
  /* 通告帧同时带上额度：统计一帧未成功时，界面上的额度 chip 只靠额度补推帧
   * 维持，通告若不带 quota，渲染端会按「帧无 quota 即隐藏」把 chip 摘掉，直到下一次额度结算。开关口径与 handlePayload
   * 相同；额度视图取不到只记日志、通告照发（同 handlePayload 的额度隔离）。 */
  const extra = {};
  const quota = quotaClientNow();
  if (quota && quotaDataEnabled()) {
    try { extra.quota = quota.view(); } catch (e) { LOG("quota view failed; announcing stats error without quota:", e && e.message); }
  }
  const notice = Object.assign({}, quotaPushBase(), extra, { stats_error: statsError });
  lastGoodPayload = notice;
  LOG("stats query failed:", message);
  for (const wc of webContents.getAllWebContents()) pushOnce(wc, notice);
}

/* ---------- 测试接缝与跨代交接 ---------- */
function state() {   // 内核测试接缝（__zusageTest.statsState）经稳定路由取：在途标记、去重键、远端表、常驻进程句柄与排程中的定时器
  return { busy, collectingWants, wakePending, pushCount, diagBootPending, pyRes, pyFail, pyBackoff, lastGoodPayload, statsError, statsStopIntentional,
    pyCand, pyEpoch: pyEpochSeq, pyClosure: pyClosure ? pyClosure.files.slice() : null, pyLastRequest,
    lastRequest, lastWants, lastStamp, lastSourceStamp, lastHadRemote, lastSpawn, lastQueryMs, lastDoneAt, lastQueryLocal, wantsCacheAt, revCache, desktopDirty,
    heavyCache, heavyCapByWc, heavySentByWc, lastFrameBytes,
    remoteSids, pendingSids, targetByIdentity, dbWatcher, draining, disposed, residentIdleMs: RESIDENT_IDLE_MS,
    pending: { retry: !!slotRetry.due, db: !!slotDb.due, restart: !!slotRestart.due, idle: !!slotIdle.due, watch: !!slotWatch.due },
    timers: { db: slotDb.timer, retry: slotRetry.timer, restart: slotRestart.timer, idle: slotIdle.timer, watch: slotWatch.timer } };
}
function testSet(patch) {   // 只供内核测试接缝（__zusageTest.statsSet）复现泵内形态；生产路径没有调用方
  if (!patch || typeof patch !== "object") return;
  if ("busy" in patch) busy = !!patch.busy;
  if ("collectingWants" in patch) collectingWants = !!patch.collectingWants;
  if ("lastGoodPayload" in patch) lastGoodPayload = patch.lastGoodPayload;
  if ("lastHadRemote" in patch) lastHadRemote = !!patch.lastHadRemote;
    if ("lastQueryMs" in patch) lastQueryMs = patch.lastQueryMs | 0;
    if ("lastDoneAt" in patch) lastDoneAt = patch.lastDoneAt | 0;
    if ("lastQueryLocal" in patch) lastQueryLocal = !!patch.lastQueryLocal;
  if ("pyFail" in patch) pyFail = patch.pyFail | 0;
}

module.exports = { id: "stats-pump", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    return {
      activate() { watchDb(); },
      health() {
        return typeof dbFile() === "string" && typeof pythonArgv() === "object" && typeof pushOnce === "function"
          ? { ok: true } : { ok: false, detail: "stats pump wiring missing" };
      },
      quiesce() {   // 等在途查询与 wants 收集自然结算（时限由监督核把关，超时它推迟换代）；还欠着的定时器收进欠账
        draining = true;
        for (const s of SLOTS) if (s.timer) { clearTimeout(s.timer); s.timer = 0; }
        if (!busy && !collectingWants) return undefined;
        return new Promise((resolve) => { idleWaiters.add(resolve); });
      },
      resume() {   // 换代推迟或回退：本代继续。排水期到点的门控定时器没被执行，按剩余延时补排
        draining = false;
        for (const s of SLOTS) if (s.due && !s.timer) armSlot(s, Math.max(0, s.due - Date.now()));
      },
      exportState() {   // 交给下一代（监督核只在上下两代 stateVersion 相同时才转交）
        return { stateVersion: 1, lastGoodPayload, lastRequest, lastWants, lastStamp, lastSourceStamp, lastHadRemote, lastSpawn, lastQueryMs,
          lastDoneAt, wantsCacheAt, pushCount, diagBootPending, pyFail, pyBackoff, wakePending, revCache, statsError,
        desktopDirty: desktopDirty || !!slotRetry.due || !!slotDb.due || !!slotRestart.due,
          remoteSids, pendingSids, targetByIdentity,
          heavyCache, heavyCapByWc, heavySentByWc, lastFrameBytes };   // issue #1049：重块缓存与各窗下发记录跨代移交
      },
      importState(prev) {   // 与 exportState 同形态（同一进程里上一代的原对象）；Map 原地清填，保持对外句柄不变
        lastGoodPayload = prev.lastGoodPayload; lastRequest = prev.lastRequest; lastWants = prev.lastWants; lastStamp = prev.lastStamp;
        lastSourceStamp = prev.lastSourceStamp; lastHadRemote = prev.lastHadRemote; lastSpawn = prev.lastSpawn; lastQueryMs = prev.lastQueryMs;
        lastDoneAt = prev.lastDoneAt; wantsCacheAt = prev.wantsCacheAt; pushCount = prev.pushCount; diagBootPending = prev.diagBootPending;
        pyFail = prev.pyFail; pyBackoff = prev.pyBackoff; wakePending = prev.wakePending; revCache = prev.revCache; statsError = prev.statsError;
        desktopDirty = !!prev.desktopDirty;
        for (const [mine, theirs] of [[remoteSids, prev.remoteSids], [pendingSids, prev.pendingSids], [targetByIdentity, prev.targetByIdentity],
          [heavyCache, prev.heavyCache], [heavyCapByWc, prev.heavyCapByWc]]) {
          mine.clear();
          if (theirs && typeof theirs.forEach === "function") theirs.forEach((v, k) => mine.set(k, v));
        }
        if (prev.heavySentByWc) heavySentByWc = prev.heavySentByWc;   // 按窗口的下发记录：窗口没换，照旧有效
        if (typeof prev.lastFrameBytes === "number") lastFrameBytes = prev.lastFrameBytes;
      },
      replay() {   // 换代后：可见窗口才恢复预热与补拍；隐藏只保留欠账，不重新起进程
        if (!desktopHidden()) {
          if (!pyRes && residentAllowed()) startResident();
          armSlot(slotRetry, 300);
        }
      },
      dispose() {
        disposed = true;
        if (legacyAbandon) legacyAbandon();
        stopResident();   // 在途常驻请求按「有意停掉」作废结算（不通告），进程结束
        for (const s of SLOTS) cancelSlot(s);
      },
      api: { maybeSpawn, scheduleRetry, requestStatsWake, startResident, stopResident, residentAllowed, killResidentForUpgrade, runQuery,
        handlePayload, collectDiag, collectDiagIfPending, checkScriptMtime, onWindowsGone, fireDbEvent, onDbEvent, watchDb,
        visibilityChanged,
        isRemoteSid, lastGoodPayload: () => lastGoodPayload, remoteSids: () => remoteSids, pendingSids: () => pendingSids,
        targetByIdentity: () => targetByIdentity, state, testSet },
    };
  },
};
