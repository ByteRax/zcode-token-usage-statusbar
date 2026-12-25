"use strict";
/* Theme Engine 3.1 R2 确定性状态机组合测试（goal §十九）。
 * 三个主题（SnowTale、夹具雨、轻量的 fixture.dust——后两者与 SnowTale 共用 fx／pixi），五个清单序号（7：A、8：B、9：B 重新编号、
 * 10：C、11：D），20 种操作（安装／更新／预取／同步／回滚／切默认／取消／卸载／修复／GC／排水换代／崩溃式换代／改坏锁／改坏清单／
 * 改健康文件／时钟回拨／离线／改修订号／枚举失败／下载中撞 GC），20 个固定种子、每个 80 步。全部经真实入口（h.request → 域的 handleRequest）驱动真域文件；可 mock 的只有
 * 网络（自给自足的假通道：可离线、可停在中途）、时钟、文件系统故障。每一步之后从外部观察点核对不变量：
 * 配置文档（store.doc）、盘上文件（memfs）、theme-list／theme-sync 的回执、试用事件、health.json。
 *
 * 期望值一律由操作历史与规则原文直接记下来，不调用域的选锁逻辑来推（模型若复制生产算法，就发现不了同样的逻辑错误）：
 * model.ran＝最后一次提交、或回滚到的锁；model.held＝被回滚掉的版本（集合）；model.failed＝试用判过失败的版本；model.ranOk＝提交成功过的版本；
 * model.away＝锁文件真的不在盘上、之后又回到盘上的版本（按每一步收尾时的盘面判：用例刚改坏的锁在同一步的锁扫描里就重建好，不算离开）。
 * 它的记录主进程可能清了、也可能没清：回滚／跑过两张表不拿它的记录去比；选锁期望按「记录还在」「已清」两种情形各算一次。
 * 「普通应用会用哪个版本」的期望按规则原文写：盘上没判失败、没被回滚的最新版本；都没有则是最近跑过的那版；再没有才是最新的那把。
 * 每一步之后核对不变量（invariants）：活动主题可运行（I01）、上一个锁还在（I02）、最近成功运行的版本不因回收消失（I04，按版本身份看）、
 * 被回滚的版本不被普通应用隐式恢复（I05，模型的期望与域的列表回执各查一遍）、GC 幂等与只回收无引用对象（I08／I10）、预下载不记成跑过（I12）、
 * 列表报的已装版本＝规则期望（I13）、修订号不倒退（I15）、有界且不留半截文件（I17）、换代后旧域不再动（I18）、健康文件损坏的那一代不回收历史（I19），
 * 以及主进程的失败／回滚／跑过三张表与模型逐项相等（I20／I21／I22，只比还在场的版本）。
 * 时钟起点固定（T0）：清单签发时间、锁摘要都由它派生——取真实时间的话同一颗种子每次跑出的摘要不同，失败没法复现。
 * R2_SEEDS 可放大（1000 个种子约 100 秒，12-23 验证全绿）。失败时打印种子、完整操作序列与资源状态。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { setup, ASSETS, TOKENS, lockPath, objPath, lockOk, lockIdent, catIdent } = require("./helpers/theme31-harness.cjs");

const THEMES = ["snowtale", "fixture.rain", "fixture.dust"];
const LADDER = [[7, "1.0.1"], [8, "1.1.0"], [9, "1.1.0"], [10, "1.2.0"], [11, "1.3.0"]];   // [序号, snowtale 版本]；9＝同版本重新编号
const EXTRA = [{ id: "fixture.dust", version: "1.0.0", deps: ["fx@1.0.1"],
  body: '__raxExports.pkg = { hostApi: 1, id: "fixture.dust", version: "1.0.0", meta: { capabilities: { required: ["dom"], optional: [] }, channels: [], settingsKey: "fixture.dust", statsMetrics: [] }, activate: function (boot) { return { handle: function () {}, dispose: function () {} }; } };' }];
const SEEDS = Number(process.env.R2_SEEDS) || 20, STEPS = Number(process.env.R2_STEPS) || 80;   // 环境变量只为调试缩范围，缺省 20×80
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const NATIVE = "builtin.native";
const T0 = Date.UTC(2026, 11, 23, 12, 0, 0);   // 时钟起点固定：清单签发时间、锁摘要都由它派生，同一颗种子每次跑得一样

function rng(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/* 自给自足的假通道：清单按「已发布的最高序号」给，对象按资源名查表；offline＝503；park＝下一次响应停在中途（只能被取消） */
function makeNet(cats) {
  const net = { offline: false, park: 0, calls: [], pub: 0, cats };
  const body = (asset) => { for (const c of cats) for (const p of c.built.obj.packages) if (p.assetName === asset) return c.built.compressed.get(p.id + "@" + p.version); return null; };
  const deliver = (buf, parkable) => {
    if (buf === null) return Promise.resolve({ status: 404, headers: {}, abort() {}, read: () => Promise.resolve(null) });
    const park = parkable && net.park > 0;   // 只有对象响应可以停在中途（生产通道的清单正文有空闲超时兜底，停不住）
    if (park) net.park--;
    let err = null, sent = false;   // 正文只给一次，随后 EOF
    const waiting = [];
    return Promise.resolve({ status: 200, headers: { "content-length": String(buf.length) },
      abort() { err = Object.assign(new Error("aborted"), { code: "cancelled" }); for (const w of waiting.splice(0)) w.reject(err); },
      read() { if (err) return Promise.reject(err); if (sent) return Promise.resolve(null); sent = true; if (park) return new Promise((_, reject) => { waiting.push({ reject }); }); return Promise.resolve(buf); } });
  };
  net.request = ({ url }) => {
    net.calls.push(url);
    if (net.offline) return Promise.resolve({ status: 503, headers: {}, abort() {}, read: () => Promise.resolve(null) });
    if (/stable\.json$/.test(url)) return deliver(net.cats[net.pub].built.bytes, false);
    return deliver(body(url.slice(url.lastIndexOf("/") + 1)), true);
  };
  net.assetCalls = (asset) => net.calls.filter((u) => u.endsWith("/" + asset)).length;
  return net;
}

/* 盘上的健康记录；文件内容损坏（本用例的 corruptHealth 改坏的）时回 { unreadable: true } */
function healthOrNull(s) { try { return s.health(); } catch (e) { return { unreadable: true }; } }

class Model {
  constructor(seed) {
    this.seed = seed;
    this.rand = rng(seed * 7919 + 13);
    this.log = [];
    this.s = setup({ now: T0 });
    this.cats = LADDER.map(([q, v]) => ({ seq: q, built: this.s.fx.buildCatalog({ sequence: q, versions: { snowtale: v }, extra: EXTRA }) }));
    this.net = makeNet(this.cats);
    this.s.restart(null, { transport: this.net });
    this.ran = {};        // 主题 → { digest, lock }：最后一次提交、或回滚到的锁（GC 之后必须还在）
    this.held = {};       // 主题 → Set(被主动回滚掉的版本)
    this.failed = {};     // 主题 → Set(试用判过失败的版本)
    this.away = new Set();   // "主题@版本"：锁文件真的不在盘上、之后又回到盘上的身份——主进程可能在它不在的时候把记录清了（回收时清掉不在场的身份），也可能没清：不拿它的记录去比
    this.awayInfo = {};      // "主题@版本" → { held, ran }：离开盘面那一刻模型记得它是什么（按「记录还在」算期望时用）
    this.ranOk = new Set();   // "主题@版本"：提交成功过、或被回滚到的版本（偏好序第②级「跑过但最近一次失败」要看它；主进程记在 health.json 的 good 表）
    this.genKeep = null;      // 新一代读到内容损坏的健康文件那一刻盘上的锁：按规格这一代都留着（corruptKeep）
    this.brokenLocks = new Set();   // 被本用例改坏的锁文件名
    this.syncFail = {};   // 主题 → 自动同步驱动的试用判失败时的时钟（I11）
    this.brokenCats = new Set();   // 被用例弄坏的清单序号
    this.assets = new Set();
    for (const c of this.cats) for (const p of c.built.obj.packages) this.assets.add(p.assetName);
    this.present = new Map([...this.assets].map((a) => [a, false]));   // 资源名 → 上一步时是否在盘上（I14）
    this.assetSeen = new Map([...this.assets].map((a) => [a, 0]));
    this.rev = 0;
  }
  pick(list) { return list[Math.floor(this.rand() * list.length)]; }
  inst() { return this.s.h.inst; }
  doc() { return this.s.doc(); }
  identFor(themeId, version) { for (const c of this.cats) { const th = c.built.obj.themes.find((x) => x.id === themeId && x.version === version); if (th) return catIdent(c.built, themeId); } return null; }   // 版本身份（闭包摘要），按格式定义在测试侧重算
  lockFiles() { return this.s.files("locks").map((name) => ({ name, lock: lockOk(this.s.memfs.readFileSync(ASSETS + "/locks/" + name).toString("utf8")) })); }
  themeLocks(t) { return this.lockFiles().filter((x) => x.lock && x.lock.themeId === t).map((x) => x.lock); }
  fail(t, version) { (this.failed[t] = this.failed[t] || new Set()).add(version); (this.failedAt = this.failedAt || {})[t] = this.failedAt[t] || {}; this.failedAt[t][version] = this.s.clock.t; }   // 记下判失败的时刻：at 在未来（时钟回拨）或过了 7 天的失败记录按规格已过期
  isFailed(t, v) { const at = this.failedAt && this.failedAt[t] && this.failedAt[t][v]; return !!(this.failed[t] && this.failed[t].has(v) && at !== undefined && at <= this.s.clock.t && this.s.clock.t - at < 7 * 86400e3); }
  unfail(t, version) { if (this.failed[t]) this.failed[t].delete(version); }
  isHeld(t, v) { return !!(this.held[t] && this.held[t].has(v)); }
  hold(t, v) { (this.held[t] = this.held[t] || new Set()).add(v); }
  unhold(t, v) { if (this.held[t]) this.held[t].delete(v); }
  /* 规则原文的「普通应用会用哪版」：盘上该主题的锁按序号降序——①没判失败也没被回滚的最新版本；②跑过但判失败的；③没跑过、判失败的；
   * ④被回滚的（主动回滚最强：只要还有别的版本就不选它）。同级取序号高的 */
  expectInstalled(t, doc, kept) {   // kept＝离开过盘面的版本按「记录还在」算（缺省按「已清」）
    const activeLock = doc.locks && doc.locks[t];
    if (activeLock) return activeLock.version;
    const prevLock = doc.previousLocks && doc.previousLocks[t];
    const locks = this.themeLocks(t).sort((a, b) => b.catalogSequence - a.catalogSequence);
    if (!locks.length) return null;
    const seen = new Set(), versions = locks.filter((l) => !seen.has(l.version) && seen.add(l.version)).map((l) => l.version);
    const awayKnow = (v, what) => kept && this.away.has(t + "@" + v) && !!(this.awayInfo[t + "@" + v] && this.awayInfo[t + "@" + v][what]);
    const isFailed = (v) => this.isFailed(t, v), isHeld = (v) => this.isHeld(t, v) || awayKnow(v, "held");
    const isRan = (v) => this.ranOk.has(t + "@" + v) || awayKnow(v, "ran") || (!!activeLock && activeLock.version === v) || (!!prevLock && prevLock.version === v);
    const rank = (v) => (isHeld(v) ? 0 : !isFailed(v) ? 3 : isRan(v) ? 2 : 1);
    return versions.slice().sort((a, b) => rank(b) - rank(a))[0];
  }
  async step(name, fn) { this.log.push(name); await fn(); }
  /* I14 的基线：每个对象此刻在不在盘上、下过几次。恢复段里没有逐步核对，先刷新再往下查 */
  touchObjects() { for (const a of this.assets) { this.present.set(a, this.s.memfs.existsSync(objPath(a.slice(0, 64)))); this.assetSeen.set(a, this.net.assetCalls(a)); } }
  async listing() { const r = await this.s.req(this.s.wcA, { action: "theme-list" }); assert.equal(r.ok, true, "theme-list 不抛错：" + JSON.stringify(r)); return r; }
  async row(t) { return (await this.listing()).themes.find((x) => x.id === t) || null; }
  op(id) { return this.inst().api.debugOps().get(id); }
  /* 操作以版本故障收尾（init_failed／integrity_failed，不是取消）：主进程给这次操作的锁记一笔版本失败——没走到试用的（清单坏了直接判
   * 完整性失败……）、预取都算 */
  noteFault(t, op) { if (op && op.error && ["init_failed", "integrity_failed"].indexOf(op.error) >= 0 && op.lock) this.fail(t, op.lock.version); }
  /* 盘上完好的清单（被本用例截断的不算）：主进程拿序号最高的那份当「最新清单」 */
  wholeCats() { return this.cats.filter((c) => { const f = ASSETS + "/catalog/" + c.seq + ".json"; return this.s.memfs.existsSync(f) && this.s.memfs.readFileSync(f).length === c.built.bytes.length; }); }
  /* 等操作走到试用或落定；离线重试、退避要靠虚拟时钟推进 */
  async settle(id) {
    for (let i = 0; i < 240; i++) {
      await this.s.h.flush(4);
      const op = this.op(id);
      if (op && (op.finished || op.stage === "trial")) return op;
      await this.s.timers.advance(1200);
    }
    throw new Error("operation did not settle: " + id);
  }
  async settleDone(id) {
    for (let i = 0; i < 240; i++) {
      await this.s.h.flush(4);
      const op = this.op(id);
      if (op && op.finished) return op;
      if (op && op.stage === "trial") await this.s.elapse(8100);   // 没人发首帧：按超时收尾
      else await this.s.timers.advance(1200);
    }
    throw new Error("operation did not finish: " + id);
  }
  /* 走到试用并给结果：trialOk＝首帧成功并提交；否则 8 秒超时判失败 */
  async drive(t, intent, trialOk, viaSync) {
    const r = await this.s.req(this.s.wcA, Object.assign({ action: "theme-prepare", lang: "zh", tokens: TOKENS, themeId: t, intent, expectedRevision: this.doc().revision }));
    if (!r.ok) return { reply: r, op: null, lock: null, version: null };
    let op = await this.settle(r.operationId);
    if (op.stage !== "trial") { op = await this.settleDone(op.id); this.noteFault(t, op); return { reply: r, op, lock: null, version: null }; }
    const evt = this.s.wcA.themeEvents.find((e) => e.type === "trial" && e.operationId === r.operationId);
    const lock = lockOk(this.s.memfs.readFileSync(lockPath(evt.lockDigest)).toString("utf8"));
    assert.ok(lock, "试用锁文件自洽");
    if (!trialOk) {
      await this.s.elapse(8100);
      op = await this.settleDone(op.id);
      assert.equal(op.error, "init_failed", "拿不到首帧的试用按 init_failed 收尾：" + op.error);
      this.fail(t, lock.version);
      if (viaSync) this.syncFail[t] = { version: lock.version, at: this.s.clock.t };
      return { reply: r, op, lock, version: lock.version };
    }
    assert.equal((await this.s.req(this.s.wcA, { action: "theme-ready", operationId: r.operationId, token: evt.token })).ok, true, "首帧回执被受理");
    op = await this.settleDone(op.id);
    assert.equal(op.stage, "done", "首帧成功的试用必须提交：" + op.error);
    this.ran[t] = { digest: evt.lockDigest, lock };
    this.unfail(t, lock.version);
    this.ranOk.add(t + "@" + lock.version); this.away.delete(t + "@" + lock.version); delete this.syncFail[t];   // 提交成功：失败记录解除，自动同步的退避随之结束
    this.unhold(t, lock.version);   // 明确重选同一个版本并提交成功：解除回滚记录
    return { reply: r, op, lock, version: lock.version };
  }
  /* ---------- 不变量 ---------- */
  runnable(lock, why) {
    if (this.brokenCats.has(lock.catalogSequence)) return;   // 用例弄坏的清单：按「待恢复」处理，由收尾的恢复段验证能修回来
    const m = this.s.memfs, text = m.existsSync(lockPath(lock.digest)) ? m.readFileSync(lockPath(lock.digest)).toString("utf8") : "";
    assert.ok(lockOk(text), why + "：锁文件在盘且自洽（" + lock.themeId + "@" + lock.version + "）");
    for (const p of lock.packages) assert.ok(m.existsSync(objPath(p.rawSha256)), why + "：对象在盘 " + p.id + "@" + p.version);
    const cat = m.existsSync(ASSETS + "/catalog/" + lock.catalogSequence + ".json") ? m.readFileSync(ASSETS + "/catalog/" + lock.catalogSequence + ".json") : null;
    assert.ok(cat && sha(cat) === lock.catalogDigest, why + "：清单在盘且摘要相符（序号 " + lock.catalogSequence + "）");
  }
  async invariants(step) {
    const s = this.s, doc = this.doc();
    const where = "seed " + this.seed + " step " + step + "〔" + this.log[this.log.length - 1] + "〕";
    const health = healthOrNull(s);   // 盘上的健康记录（本用例改坏的那几步读不出来）
    /* I20／I21／I22：主进程的三张表＝模型记的失败、回滚、跑过（按版本身份比对；失败记录只看仍在有效期内的）。只比「还在场」的版本——
     * 盘上有它完好的锁、或是当前锁／上一个锁；失败记录另比最新清单上仍在发布的版本。不在场的记录主进程要到下一轮回收才清，不比 */
    const liveL = this.lockFiles();
    const docLocks = [...Object.values(doc.locks || {}), ...Object.values(doc.previousLocks || {})];
    const liveIs = (t, v) => docLocks.some((l) => l && l.themeId === t && l.version === v) || liveL.some((x) => x.lock && x.lock.themeId === t && x.lock.version === v);
    /* 「离开过盘面」在下面列表（锁扫描）之后判：用例刚改坏的锁在同一次扫描里就重建好，记录没机会被清，不算离开 */
    if (health && !health.unreadable) {
      const versionsOf = (c) => new Set(c.built.obj.themes.map((x) => x.id + "@" + x.version)), topCat = this.wholeCats();
      const onDisk = topCat.length ? versionsOf(topCat[topCat.length - 1]) : new Set(), onNet = versionsOf(this.cats[this.net.pub]);   // 最新清单上的版本：盘上序号最高的完好清单；网络上已发布的最高序号
      const key = (t, v) => t + "@" + v;
      const tv = (k) => k.slice(0, k.lastIndexOf(":"));
      const fault = (k) => { const f = health.failed[k]; return !!f && ["init_failed", "integrity_failed"].indexOf(f.error) >= 0 && f.at <= s.clock.t && s.clock.t - f.at < 7 * 86400e3; };
      const has = (table, t, v) => Object.keys(table).some((k) => tv(k) === t + "@" + v);
      const inForce = (t, v) => Object.keys(health.failed).some((k) => tv(k) === t + "@" + v && fault(k));
      /* 仍在发布的版本（盘上最新的完好清单、或网络上最新清单上有它），失败记录不因离开而清（§17.2）：离开过的也照比 */
      for (const k of Object.keys(health.failed)) if (fault(k)) { const [t, v] = tv(k).split("@"); if (onDisk.has(tv(k)) || onNet.has(tv(k)) || (liveIs(t, v) && !this.away.has(tv(k)))) assert.ok(this.isFailed(t, v), where + " I20：主进程记了 " + tv(k) + " 的失败记录（" + health.failed[k].error + "），模型没料到"); }
      /* 模型记了失败的：盘上还有它的锁、或是网络上最新清单仍在发布的版本，主进程必须留着记录（后者不留的话自动同步会整包重下）；
       * 盘上那份「最新清单」可能是本用例刚截断的，不拿它当依据 */
      for (const [t, set] of Object.entries(this.failed)) for (const v of set) if (this.isFailed(t, v) && (onNet.has(key(t, v)) || (liveIs(t, v) && !this.away.has(key(t, v))))) assert.ok(inForce(t, v), where + " I20：试用判过失败的 " + t + "@" + v + " 主进程没记");
      for (const k of Object.keys(health.held)) { const [t, v] = tv(k).split("@"); if (liveIs(t, v) && !this.away.has(tv(k))) assert.ok(this.isHeld(t, v), where + " I21：主进程记了 " + tv(k) + " 的回滚记录，模型没料到"); }
      for (const [t, set] of Object.entries(this.held)) for (const v of set) if (liveIs(t, v) && !this.away.has(key(t, v))) assert.ok(has(health.held, t, v), where + " I21：被回滚的 " + t + "@" + v + " 主进程没记回滚");
      for (const k of Object.keys(health.good)) if (liveIs(...tv(k).split("@")) && !this.away.has(tv(k))) assert.ok(this.ranOk.has(tv(k)), where + " I22：主进程把 " + tv(k) + " 记成跑过，模型没料到");
      for (const k of this.ranOk) if (liveIs(...k.split("@"))) assert.ok(has(health.good, ...k.split("@")), where + " I22：提交成功过的 " + k + " 主进程没记「跑过」");
      /* I20：离开过盘面的失败版本同样不比（主进程可能在它不在的时候清了失败记录） */
    }
    assert.ok(doc.revision >= this.rev, where + " I15：revision 不倒退 " + this.rev + "→" + doc.revision);
    this.rev = doc.revision;
    const listing = await this.listing();   // 顺带触发一次锁扫描（坏锁重建）
    /* 主进程回收时清掉「盘上与文档里都不再有的身份」的记录（§17.2）：这些身份之后再回到盘上（重新下载），主进程那边可能已经没有它的记录——
     * 模型跟着去掉、记进 away（按这一步收尾时的盘面判：重建好的坏锁算在场） */
    const liveNow = this.lockFiles(), onDiskIs = (t, v) => docLocks.some((l) => l && l.themeId === t && l.version === v) || liveNow.some((x) => x.lock && x.lock.themeId === t && x.lock.version === v);
    for (const k of [...this.ranOk]) if (!onDiskIs(...k.split("@"))) { this.ranOk.delete(k); this.away.add(k); (this.awayInfo[k] = this.awayInfo[k] || {}).ran = true; }
    for (const [t, set] of Object.entries(this.held)) for (const v of [...set]) if (!onDiskIs(t, v)) { set.delete(v); this.away.add(t + "@" + v); (this.awayInfo[t + "@" + v] = this.awayInfo[t + "@" + v] || {}).held = true; }
    const rows = Object.fromEntries(listing.themes.map((r) => [r.id, r]));
    assert.equal(listing.themes.filter((r) => r.state === "active").length, doc.activeThemeIds.length, where + "：活动主题数量与 activeThemeIds 一致");
    for (const l of Object.values(doc.locks || {})) this.runnable(l, where + " I01 活动主题必有合法可运行资源");
    for (const l of Object.values(doc.previousLocks || {})) assert.ok(s.memfs.existsSync(lockPath(l.digest)), where + " I02：previousLocks 不引用已删除的锁");
    const live = this.lockFiles();   // { name, lock }：lock 为 null＝被本用例改坏、或域还没重建的坏锁
    for (const n of this.brokenLocks) if (live.some((x) => x.name === n && x.lock)) this.brokenLocks.delete(n);   // 主进程已经把它重建好了
    for (const t of Object.keys(this.ran)) {
      const same = live.find((x) => x.lock && lockIdent(x.lock) === lockIdent(this.ran[t].lock));   // 同一身份数的锁
      const own = live.find((x) => x.name === this.ran[t].digest + ".json");
      if (!same && !own && this.brokenLocks.has(this.ran[t].digest + ".json")) continue;   // 那把锁是被本用例改坏的：之后按坏锁的规则处置
      assert.ok(same || own, where + " I04：主题 " + t + " 最近成功运行的版本不因 GC／别的主题的操作消失");
      if (same) this.ran[t].digest = same.name.slice(0, -5);   // 跟着盘上代表这一版的那把锁（同一版本被清单重新编号后换了锁文件）
      const run = same || own;
      if (run && run.lock) this.runnable(run.lock, where + " I04／I06：" + t);
    }
    /* I19：新一代读到内容损坏的健康文件时，那一刻盘上的锁这一代都留着（显式卸载删走的除外） */
    if (this.genKeep) for (const n of this.genKeep) if (!this.brokenLocks.has(n)) assert.ok(s.memfs.existsSync(ASSETS + "/locks/" + n), where + " I19：健康文件损坏的那一代不回收历史版本（" + n.slice(0, 8) + "）");   // 被本用例改坏的按坏锁规则处置
    /* I13：列表的已装版本＝规则原文的期望值。主题里有离开过盘面的版本时，它的回滚／跑过记录主进程可能清了、也可能没清：
     * 按「已清」「还在」两种情形各算一次期望，对上任意一种即可（情形混着来时的期望落在这两个值之间，见 1000 种子的实跑） */
    for (const r of listing.themes) {
      if (r.id === NATIVE) continue;
      const cleared = this.expectInstalled(r.id, doc, false), kept = this.expectInstalled(r.id, doc, true);
      assert.ok(r.installedVersion === cleared || r.installedVersion === kept, where + " I13：" + r.id + " 列表报的已装版本与规则期望一致（报的是 " + r.installedVersion + "；记录已清的期望 " + cleared + "、记录还在的期望 " + kept + "）");
    }
    /* I05：被回滚的版本不得是普通应用会用的版本——除非该主题盘上的版本全被回滚过（没有别的可选，点应用＝明确重选）。
     * 离开过盘面的版本算不算被回滚说不清：两种情形下都违反才判违反 */
    for (const t of THEMES) {
      const versions = [...new Set(this.themeLocks(t).map((l) => l.version))];
      const violation = (kept) => {
        const isHeld = (v) => this.isHeld(t, v) || (kept && this.away.has(t + "@" + v) && !!(this.awayInfo[t + "@" + v] && this.awayInfo[t + "@" + v].held));
        if (versions.length > 0 && versions.every(isHeld)) return false;
        const rowV = rows[t] && rows[t].installedVersion;
        return isHeld(this.expectInstalled(t, doc, kept)) || !!(rowV && isHeld(rowV));
      };
      assert.equal(violation(false) && violation(true), false, where + " I05：被回滚的 " + t + "@" + rows[t] + " 版本不被普通应用隐式恢复");
    }
    /* I03／I10：被任何锁引用的对象都在盘上 */
    const refs = new Set();
    for (const { lock } of this.lockFiles()) if (lock) for (const p of lock.packages) refs.add(p.rawSha256);
    for (const d of refs) assert.ok(s.memfs.existsSync(objPath(d)), where + " I10：被引用的对象 " + d.slice(0, 8) + " 在盘上");
    /* I12：预下载候选不在「跑过」表里（健康文件被本用例改坏的那几步没有「跑过」表可查，跳过；主进程这时怎么处置由 theme-engine-31-r2 的单测守） */
    if (health && !health.unreadable) for (const r of listing.themes) if (r.prefetched) {
      const d = this.identFor(r.id, r.prefetched.version);
      assert.ok(d, where + "：预下载的候选 " + r.id + "@" + r.prefetched.version + " 在清单里查得到身份");
      assert.ok(!health.good[d], where + " I12：预下载的候选不在「跑过」表里（" + r.id + "@" + r.prefetched.version + "）");
    }
    /* I14：一直在盘上的对象不该再被下载 */
    for (const a of this.assets) {
      const now = s.memfs.existsSync(objPath(a.slice(0, 64)));
      if (this.present.get(a) && now) assert.equal(this.net.assetCalls(a), this.assetSeen.get(a), where + " I14：对象在盘上又下了一次 " + a.slice(0, 8));
      this.present.set(a, now);
      this.assetSeen.set(a, this.net.assetCalls(a));
    }
    /* I17：有界 */
    /* I17：操作记录只留 60 秒供面板查询（虚拟时钟不走就不过期）——每条已结束的记录都在保留期内，在途的至多一两条 */
    let running = 0;
    for (const op of this.inst().api.debugOps().values()) { if (!op.finished) running++; else assert.ok(op.endedAt >= this.s.clock.t - 60000, where + " I17：过期的操作记录被回收（" + op.id + "）"); }
    assert.ok(running <= 2, where + " I17：在途操作有界（" + running + "）");
    assert.ok(s.files("locks").length <= 3 * THEMES.length + 2, where + "：锁文件有界（" + s.files("locks").length + "）");
    assert.ok(s.files("objects").length <= this.assets.size, where + "：对象文件有界");
    assert.equal(s.files("staging").length, 0, where + "：没有残留的半截文件");
    assert.ok(![...s.files("objects"), ...s.files("locks")].some((n) => n.includes(".tmp-")), where + "：没有残留的临时文件");
    return rows;
  }
  /* ---------- 操作 ---------- */
  installedStates(t) { return this.row(t).then((r) => !!(r && ["installed", "update", "active"].includes(r.state))); }
  async install(t) {
    const doc = this.doc(), active = !!(doc.locks && doc.locks[t]);
    const versionsBefore = this.themeLocks(t).map((l) => l.version);
    const usable = versionsBefore.filter((v) => !this.isFailed(t, v) && !this.isHeld(t, v));   // 试用之前算：本次试用判了失败，不能反过来把试用的那版排除
    const out = await this.drive(t, "apply", this.rand() < 0.75, false);
    if (out.lock && !active) {
      const unclear = this.away.has(t + "@" + out.version);   // 试用的版本离开过盘面：它的记录在不在主进程说不清
      if (usable.length) assert.ok(usable.includes(out.version) || unclear, "I13（集合性质）：盘上有没判失败、没被回滚的版本时，普通应用试用的必须是其中之一（试用的是 " + out.version + "，可用的是 " + usable.join(",") + "）");   // 盘上没有这样的版本（首装、或只剩失败／被回滚的）时没有约束：出手应用＝明确重试
      if (versionsBefore.some((v) => !this.isHeld(t, v))) assert.ok(!this.isHeld(t, out.version) || unclear, "I05（集合性质）：盘上还有没被回滚的版本时，普通应用不选被回滚的那版（选了 " + out.version + "）");
    }
    return out;
  }
  async update(t) { if (!(await this.installedStates(t))) return null; return this.drive(t, "update", this.rand() < 0.6, false); }
  async repair(t) { if (!(await this.installedStates(t))) return null; return this.drive(t, "redownload", this.rand() < 0.9, false); }
  async prefetch(t) {
    if (!(await this.installedStates(t))) return null;
    const r = await this.s.req(this.s.wcA, { action: "theme-prefetch", protocol: 1, themeId: t, expectedRevision: this.doc().revision });
    if (r.ok) this.noteFault(t, await this.settleDone(r.operationId));
    return r;
  }
  async sync() {
    if (this.rand() < 0.5) this.net.pub = Math.min(this.net.pub + 1, this.cats.length - 1);   // 无关主题发版／新版本发布
    const r = await this.s.req(this.s.wcA, { action: "theme-sync" });
    if (!r.ok || r.skipped) return r;
    this.i11(r, "驱动前");
    for (const th of r.themes) {
      if (!th.latest) continue;
      if (th.active) await this.drive(th.themeId, "update", this.rand() < 0.6, true);   // 渲染端自动同步链：活动主题走更新全链
      else await this.prefetch(th.themeId);                                                // 非激活主题只预取
    }
    const again = await this.s.req(this.s.wcB, { action: "theme-sync" });
    if (!again.skipped) this.i11(again, "驱动后");
    return r;
  }
  /* I11：自动同步链驱动的试用判失败不到 10 分钟的同一候选，自动同步不再报它可更新（手动检查／重试不受此限）。
   * 记录在提交成功、回滚到它、卸载时清掉；at 在未来（时钟回拨）按规格已过期 */
  i11(r, when) {
    for (const th of r.themes) {
      const f = this.syncFail[th.themeId];
      if (!th.latest || !f || th.latest.version !== f.version || !(f.at <= this.s.clock.t && this.s.clock.t - f.at < 600e3)) continue;
      assert.equal(th.latest, null, "I11：判失败不到 10 分钟的候选，自动同步不再报它可更新（" + when + "；" + th.themeId + "@" + f.version + "）");
    }
  }
  async rollback() {
    const doc = this.doc();
    const prevIds = Object.keys(doc.previousLocks || {}).filter((id) => this.s.memfs.existsSync(lockPath(doc.previousLocks[id].digest)));
    if (!prevIds.length) return null;
    const target = prevIds.find((id) => doc.locks && doc.locks[id]) || prevIds[0];
    const old = doc.locks && doc.locks[target];
    const r = await this.s.req(this.s.wcA, { action: "theme-rollback", themeId: target, expectedRevision: doc.revision });
    if (r.ok) {
      if (old) { this.hold(old.themeId, old.version); this.away.delete(old.themeId + "@" + old.version); }   // 被换下的版本记回滚
      const now = this.doc();
      const restored = now.locks && now.locks[target];
      if (restored) {   // 回滚到的版本＝用户此刻的选择：解除它此前的回滚／失败记录
        this.ran[restored.themeId] = { digest: restored.digest, lock: lockOk(this.s.memfs.readFileSync(lockPath(restored.digest)).toString("utf8")) };
        this.unfail(restored.themeId, restored.version);
        this.ranOk.add(restored.themeId + "@" + restored.version); this.away.delete(restored.themeId + "@" + restored.version); delete this.syncFail[restored.themeId];
        this.unhold(restored.themeId, restored.version);
      }
    }
    return r;
  }
  async native() {
    const doc = this.doc();
    if (!doc.activeThemeIds.length) return null;
    return this.s.req(this.s.wcA, { action: "theme-apply", expectedRevision: doc.revision, candidate: { activeThemeIds: [], runtime: doc.runtime, settings: doc.settings } });
  }
  async remove(t) {
    const doc = this.doc();
    if (doc.locks && doc.locks[t]) return null;
    const before = new Set(this.s.files("locks"));
    const r = await this.s.req(this.s.wcA, { action: "theme-remove", protocol: 1, themeId: t, expectedRevision: doc.revision });
    if (r.ok) {
      // 卸载＝忘掉这个主题：主进程当场清掉它的回滚记录与「跑过」记录，模型照做。失败记录不在这里清——最新清单上仍在发布的版本，
      // 卸载后主进程还留着它的失败记录（对抗审查 R3-R5），到不再发布那一轮回收才清
      delete this.ran[t]; delete this.held[t]; delete this.syncFail[t];
      for (const k of [...this.ranOk]) if (k.startsWith(t + "@")) this.ranOk.delete(k);
      for (const k of [...this.away]) if (k.startsWith(t + "@")) this.away.delete(k);
      for (const n of before) if (!this.s.memfs.existsSync(ASSETS + "/locks/" + n) && this.genKeep) this.genKeep.delete(n);   // 显式卸载删走的锁不算（I19）
    }
    return r;
  }
  /* 这次操作会不会去下载（取消要用：下载停在中途才谈得上取消）。没装过＝应用按网络最新清单装，下它的对象；
   * 已装＝「更新」拿盘上最新的合格清单（域不为此联网）比当前版本：有更新下候选的对象，没更新只原地核对当前锁的对象。
   * 要的对象都在盘上就不进下载段 */
  async missingFor(t) {
    const miss = (built, pkgs) => pkgs.some((k) => !this.s.memfs.existsSync(objPath(sha(built.raw.get(k)))));
    const onDisk = this.wholeCats(), top = onDisk[onDisk.length - 1];
    if (!(await this.installedStates(t))) { const c = this.cats[this.net.pub], th = c.built.obj.themes.find((x) => x.id === t); return !!th && c.seq > (top ? top.seq : 0) && miss(c.built, th.packages); }
    if (!top) return false;
    const th = top.built.obj.themes.find((x) => x.id === t);
    if (!th) return false;
    const base = this.expectInstalled(t, this.doc()), baseLock = this.themeLocks(t).find((l) => l.version === base);
    const ver = (v) => v.split(".").map(Number), newerV = (a, b) => { const x = ver(a), y = ver(b); return x[0] !== y[0] ? x[0] > y[0] : x[1] !== y[1] ? x[1] > y[1] : x[2] > y[2]; };
    if (newerV(th.version, base)) return miss(top.built, th.packages);
    return !!baseLock && onDisk.some((c) => c.seq === baseLock.catalogSequence) && baseLock.packages.some((p) => !this.s.memfs.existsSync(objPath(p.rawSha256)));
  }
  /* 等操作进下载段。进不了——要的对象都在盘上、按盘上清单已是最新、清单坏了直接判失败……——就没有「停在中途的下载」可取消：
   * 已收尾的跳过这一步；停在试用的没人发首帧，按超时收尾并记失败（与 drive 的失败路径同口径） */
  async parked(id, t) {
    for (let i = 0; i < 400 && this.inst().api.debugOps().get(id).stage !== "download"; i++) await this.s.h.flush(2);
    this.net.park = 0;
    const op = this.inst().api.debugOps().get(id);
    if (op.stage === "download") return true;
    if (op.stage === "trial") {
      await this.s.elapse(8100);
      const done = await this.settleDone(id);
      assert.equal(done.error, "init_failed", "拿不到首帧的试用按 init_failed 收尾：" + done.error);
      const evt = this.s.wcA.themeEvents.find((e) => e.type === "trial" && e.operationId === id);
      this.fail(t, lockOk(this.s.memfs.readFileSync(lockPath(evt.lockDigest)).toString("utf8")).version);
    } else assert.ok(op.finished, "没进下载段的操作要么已经收尾、要么停在试用（实际 " + op.stage + "／" + op.error + "）");
    return false;
  }
  async cancel() {
    const doc = this.doc();
    let t = null, installed = false;
    for (const x of THEMES) { if (doc.locks && doc.locks[x]) continue; if (await this.missingFor(x)) { t = x; installed = await this.installedStates(x); break; } }
    if (!t) return null;
    const rev = doc.revision;
    this.net.park = 1;
    const r = await this.s.req(this.s.wcA, Object.assign({ action: "theme-prepare", lang: "zh", tokens: TOKENS, themeId: t, intent: installed ? "update" : "apply", expectedRevision: rev }));
    if (!r.ok) { this.net.park = 0; return r; }
    if (!(await this.parked(r.operationId, t))) return null;
    const c = await this.s.req(this.s.wcA, { action: "theme-cancel", operationId: r.operationId });
    const op = await this.settleDone(r.operationId);
    if (c.ok) { assert.equal(op.stage, "cancelled", "取消的操作以 cancelled 收尾（实际 " + op.stage + "／" + op.error + "）"); assert.equal(this.doc().revision, rev, "I07：用户取消不会提交新配置"); }
    return { cancel: c, stage: op.stage };
  }
  async corruptLock() {
    const files = this.s.files("locks");
    if (!files.length) return null;
    const name = this.pick(files);
    this.s.memfs.writeFileSync(ASSETS + "/locks/" + name, "{\"schema\":1,\"th");
    this.s.memfs.setMtime(ASSETS + "/locks/" + name, this.s.clock.t);
    this.brokenLocks.add(name);
    return name;
  }
  async corruptCatalog() {
    if (this.rand() > 0.3) return null;   // 低频
    const files = this.s.files("catalog").filter((n) => /^\d+\.json$/.test(n) && !this.brokenCats.has(Number(n.slice(0, -5))));
    if (!files.length) return null;
    const name = this.pick(files), bytes = this.s.memfs.readFileSync(ASSETS + "/catalog/" + name);
    this.s.memfs.writeFileSync(ASSETS + "/catalog/" + name, bytes.subarray(0, Math.floor(bytes.length / 2)));
    this.s.memfs.setMtime(ASSETS + "/catalog/" + name, this.s.clock.t);
    this.brokenCats.add(Number(name.slice(0, -5)));
    return name;
  }
  async revBump() {   // 别的窗口改了设置（修订号前进，不动主题）
    const doc = this.doc();
    const r = await this.s.store.apply({ protocol: 1, expectedRevision: doc.revision, candidate: { activeThemeIds: doc.activeThemeIds, runtime: { quality: doc.runtime.quality === "eco" ? "adaptive" : "eco" }, settings: doc.settings } });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r;
  }
  /* 换代那一刻健康文件是不是被本用例改坏的：是，则新一代按空表用（§17.10「下一代按已经重写的记录来」）——失败／回滚／跑过的记录
   * 都没了，模型跟着忘掉；损坏那一刻盘上的锁这一代都留着。启动维护随后把当前锁与上一个锁记成「跑过」 */
  beforeGen() {
    const h = healthOrNull(this.s);
    this.genKeep = null;
    if (h && h.unreadable) {
      this.ran = {}; this.held = {}; this.failed = {}; this.failedAt = {}; this.syncFail = {}; this.ranOk = new Set(); this.away = new Set(); this.awayInfo = {};
      this.genKeep = new Set(this.s.files("locks"));
    }
  }
  afterGen() {
    const doc = this.doc(), fresh = [];
    for (const l of [...Object.values(doc.previousLocks || {}), ...Object.values(doc.locks || {})]) if (l && this.s.memfs.existsSync(lockPath(l.digest))) {   // 启动维护补记「跑过」：回滚锚点先、当前锁后（当前在用的版本才是最近跑过的——规格 §17.11）
      const lock = lockOk(this.s.memfs.readFileSync(lockPath(l.digest)).toString("utf8"));
      if (!lock) continue;
      if (!this.ranOk.has(l.themeId + "@" + l.version)) fresh.push(lock);   // 先前没有记录、这一轮才补记的
      this.ranOk.add(l.themeId + "@" + l.version); this.away.delete(l.themeId + "@" + l.version);
    }
    for (const lock of fresh) this.ran[lock.themeId] = { digest: lock.digest, lock };   // 先前没有记录、这一轮才补记的：按补记的先后算最近（后补记的是当前锁）
  }
  async restart() {
    const old = this.inst();
    await old.quiesce();   // 监督核换代前的排水：在途操作收尾
    for (let i = 0; i < 200 && [...old.api.debugOps().values()].some((op) => !op.finished); i++) await this.s.h.flush(4);
    for (const op of old.api.debugOps().values()) assert.ok(op.finished, "I18：排水后旧域的在途操作都已收尾");
    const events = this.s.wcA.themeEvents.length, net0 = this.net.calls.length;
    this.beforeGen();
    this.s.restart(null, { transport: this.net });
    await this.s.h.flush(6);
    await this.s.timers.advance(5000);   // 旧代被排水撤掉的定时器、挂着的续体：都不该再动
    await this.s.h.flush(6);
    assert.equal(this.s.wcA.themeEvents.length, events, "I18：换下来的旧域不再推事件");
    assert.equal(this.net.calls.length, net0, "I18：换代后的启动维护不联网");
    this.afterGen();
    return true;
  }
  /* 这一刻谁引用着哪些对象：盘上的好锁、文档的两把锁、在途操作的目标锁（I10：对象只在引用清零之后才回收） */
  refsNow() {
    const refs = new Set(), doc = this.doc();
    for (const { lock } of this.lockFiles()) if (lock) for (const p of lock.packages) refs.add(p.rawSha256);
    for (const l of [...Object.values(doc.locks || {}), ...Object.values(doc.previousLocks || {})]) if (l) for (const p of l.packages) refs.add(p.rawSha256);
    for (const op of this.inst().api.debugOps().values()) if (!op.finished && op.lock) for (const p of op.lock.packages) refs.add(p.rawSha256);
    return refs;
  }
  objectsNow() { return new Set(this.s.files("objects")); }
  async gc() {
    const had = this.objectsNow();
    this.s.gc();
    const after = this.objectsNow(), keep = this.refsNow();   // GC 之后仍在的引用：还留在盘上的锁、文档的两把锁、在途操作
    for (const o of had) if (!after.has(o)) assert.ok(!keep.has(o), "I10：只回收引用清零的对象（" + o.slice(0, 8) + " 仍被引用）");
    const snap = this.s.memfs.snapshot().join("\n");
    this.s.gc();
    assert.equal(this.s.memfs.snapshot().join("\n"), snap, "I08：GC 重复执行幂等");
    return true;
  }
  async crash() {   // 崩溃式换代：不排水。只在没有在途操作时发生（真崩溃时在途操作随进程一起没了，同进程里模拟不了）
    if ([...this.inst().api.debugOps().values()].some((op) => !op.finished)) return null;
    const net0 = this.net.calls.length, store0 = JSON.stringify(this.doc());
    this.beforeGen();
    this.s.restart(null, { transport: this.net });
    await this.s.h.flush(8);
    assert.equal(this.net.calls.length, net0, "I18：换代后的启动维护不联网");
    assert.ok(this.doc().revision >= JSON.parse(store0).revision, "I18：启动维护不倒退修订号");
    this.afterGen();
    return true;
  }
  async offline() {   // 下一步在离线里做：任何操作都不得破坏盘上状态
    const op = this.pick([() => this.install(this.pick(THEMES)), () => this.update(this.pick(THEMES)), () => this.repair(this.pick(THEMES)), () => this.sync(), () => this.check()]);
    this.net.offline = true;
    try { await op(); } finally { this.net.offline = false; }
    await this.s.timers.advance(20000);   // 让有界重试走完
    return true;
  }
  async check() { return this.s.req(this.s.wcA, { action: "theme-check", protocol: 1, themeId: this.pick(THEMES) }); }
  async corruptHealth() {
    const f = ASSETS + "/health.json";
    if (!this.s.memfs.existsSync(f)) return null;
    this.s.memfs.writeFileSync(f, "{\"schema\":1,\"failed\":{\"x");
    /* 一半概率不等任何请求就崩溃式换代：新一代启动时读到的就是坏文件（运行中那一代会在下一次请求入口按缓存把它修回来，
     * 那条路由 theme-engine-31-r2 的单测守；这里走的是另一条——I19 与 beforeGen 的重置） */
    if (this.rand() < 0.5 && ![...this.inst().api.debugOps().values()].some((op) => !op.finished)) {
      const net0 = this.net.calls.length;
      this.beforeGen();
      this.s.restart(null, { transport: this.net });
      await this.s.h.flush(8);
      assert.equal(this.net.calls.length, net0, "I18：换代后的启动维护不联网");
      this.afterGen();
    }
    return true;
  }
  async clockRollback() {   // 系统时间往回拨：累计不超过 40 分钟（回拨到清单签发时刻之前，清单按「签发在未来」被拒——那是既有的保护，不是缺陷）
    if ((this.rolled = (this.rolled || 0) + 20 * 60e3) > 40 * 60e3 + 1) return null;
    this.s.clock.t -= 20 * 60e3;
    return true;
  }
  async gcDuringDownload() {   // 下载停在中途时别的窗口销毁触发 GC：在途操作的目标受保护，随后取消不留半截文件
    const doc = this.doc();
    let t = null, installed = false;
    for (const x of THEMES) { if (doc.locks && doc.locks[x]) continue; if (await this.missingFor(x)) { t = x; installed = await this.installedStates(x); break; } }
    if (!t) return null;
    const rev = doc.revision;
    this.net.park = 1;
    const r = await this.s.req(this.s.wcA, Object.assign({ action: "theme-prepare", lang: "zh", tokens: TOKENS, themeId: t, intent: installed ? "update" : "apply", expectedRevision: rev }));
    if (!r.ok) { this.net.park = 0; return r; }
    if (!(await this.parked(r.operationId, t))) return null;
    this.s.gc();
    assert.equal((await this.s.req(this.s.wcA, { action: "theme-cancel", operationId: r.operationId })).ok, true);
    const op = await this.settleDone(r.operationId);
    assert.equal(op.stage, "cancelled");
    assert.equal(this.doc().revision, rev, "I07：取消不提交");
    return true;
  }
  async readErrors() {   // I16：锁目录枚举失败的那一轮 GC 什么都不删
    const before = this.s.memfs.snapshot().join("\n");
    this.s.memfs.failNext("readdirSync", { pathRe: /\/locks$/, code: this.pick(["EACCES", "EIO", "EMFILE"]) });
    this.s.gc();
    assert.equal(this.s.memfs.snapshot().join("\n"), before, "I16：读取异常不触发破坏性回收");
    return true;
  }
}

const OPS = [
  ["install", (m) => m.install(m.pick(THEMES))],
  ["update", (m) => m.update(m.pick(THEMES))],
  ["prefetch", (m) => m.prefetch(m.pick(THEMES))],
  ["sync", (m) => m.sync()],
  ["rollback", (m) => m.rollback()],
  ["switchNative", (m) => m.native()],
  ["cancel", (m) => m.cancel()],
  ["remove", (m) => m.remove(m.pick(THEMES))],
  ["repair", (m) => m.repair(m.pick(THEMES))],
  ["gc", (m) => m.gc()],
  ["restart", (m) => m.restart()],
  ["corruptLock", (m) => m.corruptLock()],
  ["corruptCatalog", (m) => m.corruptCatalog()],
  ["changeRevision", (m) => m.revBump()],
  ["readErrors", (m) => m.readErrors()],
  ["crash", (m) => m.crash()],
  ["offline", (m) => m.offline()],
  ["corruptHealth", (m) => m.corruptHealth()],
  ["clockRollback", (m) => m.clockRollback()],
  ["gcDuringDownload", (m) => m.gcDuringDownload()],
  ["install", (m) => m.install(m.pick(THEMES))],   // 应用偏重一点，保证有东西可切
];

/* 收尾的恢复段：发布全部清单，逐主题修到「在用版本可载入、没有坏锁、没有残留的坏清单」 */
async function heal(m, where) {
  m.net.offline = false;
  m.net.pub = m.cats.length - 1;
  for (const t of THEMES) await m.s.req(m.s.wcA, { action: "theme-check", protocol: 1, themeId: t });   // 手动检查：接受最新清单（坏掉的最高序号清单由此补回）
  for (let round = 0; round < 2; round++) {
    for (const t of THEMES) {
      const row = await m.row(t);
      if (!row || row.state === "available") continue;
      const doc = m.doc(), active = !!(doc.locks && doc.locks[t]);
      let load = active ? await m.s.req(m.s.wcA, { action: "theme-load", themeId: t, lang: "zh", tokens: TOKENS }) : { ok: true };
      if (!load.ok || row.damaged || row.failed || !row.installedVersion) await m.drive(t, "redownload", true, false);
      let r2 = await m.row(t);
      load = active ? await m.s.req(m.s.wcA, { action: "theme-load", themeId: t, lang: "zh", tokens: TOKENS }) : { ok: true };
      if ((!load.ok || r2.failed || r2.damaged) && r2.installedVersion) await m.drive(t, "update", true, false);
      /* 留下的历史锁钉着被改坏的清单：把在用版本真正提交一次（有更新就更新）——「最近成功运行的版本」换成它之后，旧锁不再受保护、随后被回收 */
      if (r2.installedVersion && m.lockFiles().some((x) => x.lock && x.lock.themeId === t && m.brokenCats.has(x.lock.catalogSequence))) await m.drive(t, r2.latest ? "update" : "apply", true, false);
      r2 = await m.row(t);
      if (r2.failed || r2.damaged) {   // 修不好：删掉重装
        if (m.doc().locks && m.doc().locks[t]) await m.native();
        await m.remove(t);
        await m.drive(t, "apply", true, false);
      }
    }
  }
  m.touchObjects();   // 修复段里卸载再重装会把对象删了又下，中间没有逐步核对：刷新 I14 的基线，再往下查
  { const d = m.doc(); if (Object.values(d.previousLocks || {}).some((p) => m.brokenCats.has(p.catalogSequence))) await m.native(); }   // 回滚锚点钉着被改坏的清单：回滚对它只会失败——照用户的路子换个主题，锚点换掉后旧锁才不再是受保护的锚点
  if (m.genKeep) await m.restart();   // 这一代读到过坏的健康文件：那一刻盘上的锁这一代都留着（§17.10）——干净地换一代，下一代按重写后的记录回收
  for (const sub of ["locks", "catalog"]) for (const n of m.s.files(sub)) m.s.memfs.setMtime(ASSETS + "/" + sub + "/" + n, m.s.clock.t - 8 * 86400e3);   // 过了保留期
  m.brokenCats.clear();   // 从这里起不允许再有「修不好的」清单
  await m.gc();
  await m.gc();   // 第一轮可能刚把钉着坏清单的旧锁回收，第二轮才轮到清单本身
  await m.invariants("恢复段");   // 清历史的这一刻之后，逐步不变量照常成立
  const listing = await m.listing();
  assert.equal(listing.diagnostics.corruptLocks, 0, where + " 恢复段：坏锁清零");
  for (const r of listing.themes) assert.ok(!r.damaged && !r.failed, where + " 恢复段：主题 " + r.id + " 不再带损坏／失败：" + JSON.stringify([r.failed, r.damaged]));
  const doc = m.doc();
  for (const l of Object.values(doc.locks || {})) m.runnable(l, where + " 恢复段：活动主题可载入");
  for (const n of m.s.files("catalog").filter((x) => /^\d+\.json$/.test(x))) assert.equal(JSON.parse(m.s.memfs.readFileSync(ASSETS + "/catalog/" + n).toString("utf8")).sequence, Number(n.slice(0, -5)), where + " 恢复段：盘上清单都完好（" + n + "）");
}

test("状态机：" + SEEDS + " 个固定种子 × 80 步，不变量逐步成立；损坏后能安全降级并恢复", async () => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    const m = new Model(seed);
    try {
      for (let i = 0; i < STEPS; i++) {
        const chosen = m.pick(OPS);
        await m.step(chosen[0], () => chosen[1](m));
        await m.invariants(i);
      }
      await heal(m, "seed " + seed);
    } catch (e) {
      const dump = "seed=" + seed + "\n操作序列： " + m.log.map((x, i) => (i + 1) + "." + x).join(" ") +
        "\n资源状态： locks=" + JSON.stringify(m.s.files("locks")) + " catalog=" + JSON.stringify(m.s.files("catalog")) +
        " doc=" + JSON.stringify({ active: m.doc().activeThemeIds, locks: Object.fromEntries(Object.entries(m.doc().locks || {}).map(([k, v]) => [k, v.version])), prevs: Object.fromEntries(Object.entries(m.doc().previousLocks || {}).map(([k, v]) => [k, v.version])) }) +
        " health=" + JSON.stringify(healthOrNull(m.s)) + " model=" + JSON.stringify({ ran: Object.fromEntries(Object.entries(m.ran).map(([k, v]) => [k, v.lock && v.lock.version])), held: Object.fromEntries(Object.entries(m.held).map(([k, v]) => [k, [...v]])), failed: Object.fromEntries(Object.entries(m.failed).map(([k, v]) => [k, [...v]])) }) +
        "\n原错误：" + (e && e.message || e);
      throw new Error(dump, { cause: e });   // 失败现场随错误一起带出：种子、完整操作序列、资源状态
    }
  }
});
