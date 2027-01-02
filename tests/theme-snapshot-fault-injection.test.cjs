"use strict";
/* A09（R2 稳定性专项）：writeSnapshot 快照事务与满仓故障注入（01-REVIEW「P1 发布」；06 §隔离故障注入）。
 * 基线反例（红）：
 * ① 尺寸判定写侧用 body.length（UTF-16 码元数）、读侧 readSnapshot 用 UTF-8 字节（raw.length > SNAP_BYTES）——
 *    多字节（中文＋emoji）配置写出的文件注定读不回，touchSnapshots 把它当坏文件删掉：降级备份静默丢失。
 *    可达性分析（06 要求「先确认 schema 可达性，若不可达标注防御测试」）：现行三包 schema（snowtale/frostrink/
 *    obsidian）的字段全为枚举／布尔／有界数值，经 validateSettings 精确键集校验的现用设置远小于 32KiB——本组
 *    为防御测试：合同允许枚举值取任意长度字符串（ruleOk 的 enum 分支只验 sv），用带超长多字节枚举值的合法
 *    schema 夹具构造，防未来包 schema 引入长字符串值时写侧静默产出注定读不回的坏快照。
 * ② 满 8 份时基线「先淘汰最旧、后写新文件」：写临时失败／替换失败／ENOSPC 时最旧快照已被删——先丢备份再失败。
 * 修复口径（06）：写临时→fsync→回读校验→原子替换→再淘汰；读取失败不得当作空配置或删除依据
 * （theme-snapshot-fail-closed.test.cjs 已锁定，不在此重复）；「锁写入与配置写入之间」「提交／恢复删除中断」
 * 由 tests/theme-crash-consistency.test.cjs 与 tests/theme-settings-snapshot.test.cjs 覆盖，亦不重复。
 * 真实 store（tmp 根＋真 Python worker）＋域夹具（memfs 资产根）；域层装载仓库根生成副本（改 src 后先 build_theme.py）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createThemeStore } = require("../src/theme-store.cjs");
const { zuThemeContract } = require("../src/theme-contract.cjs");
const { clone, createTimers, createMemFs, createTransport, createCatalogFixture, loadThemeDomain, makeWindow,
  schemaPackage, SCHEMA_OBJ, ASSETS_ROOT, flush } = require("./helpers/theme-fixtures.cjs");

const contract = zuThemeContract();
const pythonExe = () => process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
const TOKENS = { scene: { "s-bg": "#fff" }, color: { "c-text": "#111" } };
const SNOW_PKGS = ["pixi@8.23.0", "fx@1.0.1", "snowtale@1.0.1", "snowtale.schema@1.0.0"];
const SNAP_DIR = ASSETS_ROOT + "/settings-snapshots/snowtale";
const snapPath = (digest) => SNAP_DIR + "/" + digest + ".json";
const snapCount = () => { try { return fs_h.readdirSync(SNAP_DIR).filter((n) => /^[0-9a-f]{64}\.json$/.test(n)).length; } catch (e) { return 0; } };
/* 域冻结钟：body 的 at 字段恒定，测试可逐字节复刻 writeSnapshot 的 body（Buffer.byteLength 口径）。
 * 取模块加载时刻的真实时间——夹具清单的 issuedAt 用真实 now，冻结钟离它太远会被 issuedAt > now+5min 判 catalog_invalid。 */
const FIXED_MS = Date.now();
const FROZEN_DATE = class extends Date {};
FROZEN_DATE.now = () => FIXED_MS;
const bodyBytes = (cur, proj, digest) => Buffer.byteLength(JSON.stringify({ v: 1, themeId: "snowtale", lockDigest: digest, at: FIXED_MS, settings: cur, projected: proj }), "utf8");
/* 快照淘汰的 unlink 调用计数（淘汰证据）：只统计真快照 <digest>.json，不含失败写入后的临时文件清理 */
const snapUnlinks = () => memfs.calls.filter((c) => c.op === "unlink" && /\/settings-snapshots\/snowtale\/[0-9a-f]{64}\.json$/.test(String(c.p)));

let fs_h = null, memfs = null;   // 测试内共享句柄（snapCount/snapUnlinks 便捷读取）

function makeRoot(t, prefix) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  return parent;
}

/* 把 snowDetail 垫到「整个快照 body 的 UTF-8 字节数 === target」：雪=3B、🙂=4B，可凑出任意字节数。
 * lockDigest 在 body 里恒 64 字节宽，用占位串调垫长即可，与真实锁摘要的值无关。 */
function padFor(target) {
  const DIGEST0 = "a".repeat(64);
  const base = (pad) => Object.assign({}, SCHEMA_OBJ.defaults, { weatherScene: "storm", snowDetail: pad });
  let pad = "";
  for (let i = 0; i < 8; i++) {
    const cur = base(pad), proj = contract.projectSettings(SCHEMA_OBJ, cur).value;
    const diff = target - bodyBytes(cur, proj, DIGEST0);
    if (diff === 0) return pad;
    const m = diff % 3, k = (diff - (m === 2 ? 8 : m === 1 ? 4 : 0)) / 3;
    assert.ok(k >= 0, "pad 方向错误");
    pad += "雪".repeat(k) + (m === 1 ? "🙂" : m === 2 ? "🙂🙂" : "");
  }
  throw new Error("pad did not converge for " + target);
}

/* 新代 schema：5 个旧键＋weatherScene（哨兵表键、值异于哨兵→incompatible 降级路径）＋snowDetail（枚举含超长多字节合法值） */
function wideSchema(pad) {
  return { schema: 1, key: "snowtale", stats: SCHEMA_OBJ.stats,
    fields: Object.assign({}, SCHEMA_OBJ.fields, {
      weatherScene: { type: "enum", values: ["legacy", "storm", "natural"] },
      snowDetail: { type: "enum", values: ["legacy", "rich", pad] } }),
    defaults: Object.assign({}, SCHEMA_OBJ.defaults, { weatherScene: "natural", snowDetail: "rich" }) };
}

function setup(t, pad) {
  const timers = createTimers();
  memfs = createMemFs(timers);
  fs_h = memfs;
  const fx = createCatalogFixture();
  const built1 = fx.buildCatalog({ sequence: 7 });
  const WIDE = wideSchema(pad);
  const built2 = fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.0.2", schema: "1.2.0" },
    rawText: (id) => (id === "snowtale.schema" ? schemaPackage(WIDE, "snowtale.schema@1.2.0") : undefined) });
  const transport = createTransport(timers);
  const root = makeRoot(t, "theme-snap-fi-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const deps = (over = {}) => Object.assign({ themeTrust: { configured: true, trust: clone(fx.trust) }, themeStore: store, transport,
    themeExec: (wc, code, label) => { wc.isoCalls.push({ worldId: 1010, code, label }); return Promise.resolve({ ok: true, result: "null" }); } }, over);
  const mk = (over) => loadThemeDomain({ deps: deps(over), services: { fs: memfs, timers, Date: FROZEN_DATE } });
  const wc = makeWindow(1);
  const waitTerminal = async (h, operationId, { budget = 2400 } = {}) => {
    for (let i = 0; i < budget; i++) {
      await flush(4);
      const op = h.inst.api.debugOps().get(operationId);
      if (op && op.finished) return op;
    }
    throw new Error("operation did not settle: " + operationId);
  };
  const untilTrial = async (h, wc2, operationId, { budget = 2400 } = {}) => {
    for (let i = 0; i < budget; i++) {
      await flush(4);
      const t2 = wc2.themeEvents.filter((e) => e.type === "trial" && e.operationId === operationId).pop();
      if (t2) return t2;
    }
    throw new Error("trial event did not arrive: " + operationId);
  };
  const prepare = (h, wc2, req) => h.request(wc2, Object.assign({ action: "theme-prepare", protocol: 1 }, req));
  const ready = (h, wc2, operationId, trial) => h.request(wc2, { action: "theme-ready", protocol: 1, operationId, token: trial.token });
  const program = (built, keys) => {
    transport.push({ body: built.bytes });
    for (const key of keys || []) {
      const asset = built.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
      transport.push({ match: (url) => url.endsWith(asset), body: built.compressed.get(key) });
    }
  };
  const doc = () => store.get().doc;
  const rev = () => doc().revision;
  const settings = () => doc().settings.snowtale;
  return { mk, wc, fx, built1, built2, memfs, timers, transport, store, waitTerminal, untilTrial, prepare, ready, program, doc, rev, settings, WIDE };
}

/* 首装 1.0.1 → 升 1.0.2（WIDE schema）→ apply cur（含垫片）→ 到「活动=WIDE、previous=OLD」的可回滚态 */
async function seedToWide(s, pad) {
  const h = s.mk();
  s.program(s.built1, SNOW_PKGS);
  const first = await s.prepare(h, s.wc, { themeId: "snowtale", intent: "apply", expectedRevision: s.rev(), lang: "zh", tokens: TOKENS });
  assert.equal(first.ok, true, JSON.stringify(first));
  const trial1 = await s.untilTrial(h, s.wc, first.operationId);
  assert.equal((await s.ready(h, s.wc, first.operationId, trial1)).ok, true);
  const op1 = await s.waitTerminal(h, first.operationId);
  assert.equal(op1.error, null, "首装应成功");
  const oldDigest = trial1.lockDigest;
  s.transport.push({ body: s.built2.bytes });
  const check = await h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(check.ok && !!check.latest, true, JSON.stringify(check));
  for (const key of ["snowtale@1.0.2", "snowtale.schema@1.2.0"]) {
    const asset = s.built2.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
    s.transport.push({ match: (url) => url.endsWith(asset), body: s.built2.compressed.get(key) });
  }
  const upd = await s.prepare(h, s.wc, { themeId: "snowtale", intent: "update", expectedRevision: s.rev(), lang: "zh", tokens: TOKENS });
  assert.equal(upd.ok, true, JSON.stringify(upd));
  const trial2 = await s.untilTrial(h, s.wc, upd.operationId);
  assert.equal((await s.ready(h, s.wc, upd.operationId, trial2)).ok, true);
  const op2 = await s.waitTerminal(h, upd.operationId);
  assert.equal(op2.error, null, JSON.stringify(op2.error));
  const cur = Object.assign({}, SCHEMA_OBJ.defaults, { weatherScene: "storm", snowDetail: pad });
  const ch = await h.request(s.wc, { action: "theme-apply", protocol: 1, expectedRevision: s.rev(),
    candidate: { activeThemeIds: ["snowtale"], runtime: { quality: "adaptive" }, settings: { snowtale: cur } } });
  assert.equal(ch.ok, true, JSON.stringify(ch));
  return { h, oldDigest, cur };
}

/* 满 8 份种子：可识别形态（settings=projected=cur 形状），mtime 递增保证淘汰序确定 */
function seedEight(s, cur, prevDigest) {
  const seeds = [];
  for (let i = 0; i < 8; i++) {
    const digest = (i + 1).toString(16).padStart(2, "0").repeat(32);
    const name = snapPath(digest);
    s.memfs.writeFileSync(name, JSON.stringify({ v: 1, themeId: "snowtale", lockDigest: digest, at: 0, settings: clone(cur), projected: clone(cur) }), { mode: 0o600 });
    s.memfs.setMtime(name, 1000 + i);
    seeds.push(name);
  }
  return seeds;
}

test("多字节边界：32767/32768 UTF-8 字节的快照写入后必须可原样回读（防御测试，schema 可达性见文件头）", async t => {
  for (const target of [32767, 32768]) {
    const pad = padFor(target);
    const s = setup(t, pad);
    const { h, oldDigest, cur } = await seedToWide(s, pad);
    const rb = await h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
    assert.equal(rb.ok, true, "target=" + target + " " + JSON.stringify(rb));
    const raw = s.memfs.readFileSync(snapPath(oldDigest));
    assert.equal(raw.length, target, "target=" + target + "：盘上字节数＝写侧判定口径（UTF-8），不是字符数");
    const snap = JSON.parse(raw.toString("utf8"));
    assert.equal(snap.v, 1);
    assert.equal(snap.settings.snowDetail, pad, "完整值（多字节垫片）逐字在盘");
    /* 重启（新域实例跑启动自愈）：多字节快照不得被当坏文件清掉 */
    const h2 = s.mk();
    assert.equal(snapCount(), 1, "target=" + target + "：重启后快照保留（恢复源）");
    void h2;
  }
});

test("多字节边界：32769 UTF-8 字节必须写侧拒绝（invalid_config）——基线写得出、读不回、被自愈清掉＝备份静默丢失（红）", async t => {
  const target = 32769;
  const pad = padFor(target);
  const s = setup(t, pad);
  const { h, oldDigest, cur } = await seedToWide(s, pad);
  const activeBefore = s.doc().locks.snowtale.digest;
  const rb = await h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  if (rb.ok) {
    /* 基线形态：写成功——那么它必须可回读且重启后不被清（两种都不满足即红） */
    const raw = s.memfs.readFileSync(snapPath(oldDigest));
    assert.ok(raw.length <= 32768, "写出的快照必须 ≤32768 UTF-8 字节（读侧口径），实测 " + raw.length + " 字节——写读口径分裂");
    s.mk();
    assert.equal(snapCount(), 1, "重启自愈不得把刚写的快照当坏文件清掉（备份静默丢失）");
  } else {
    /* 修复形态：写侧拒绝——不得动任何旧快照、不得动配置 */
    assert.deepEqual([rb.ok, rb.error], [false, "invalid_config"], JSON.stringify(rb));
    assert.equal(s.doc().locks.snowtale.digest, activeBefore, "拒绝时当前版本不动");
    assert.deepEqual(s.settings().snowDetail, pad, "设置原样保留");
    assert.equal(s.memfs.existsSync(snapPath(oldDigest)), false, "不落半份快照");
    assert.equal(snapUnlinks().length, 0, "拒绝路径不淘汰任何旧快照");
  }
  void cur;
});

test("满 8 份＋写临时文件失败（ENOSPC）：新文件未安全落盘前不得淘汰任何旧快照（基线先删最旧＝红）", async t => {
  const pad = padFor(4096);
  const s = setup(t, pad);
  const { h, oldDigest, cur } = await seedToWide(s, pad);
  const seeds = seedEight(s, cur, oldDigest);
  const activeBefore = s.doc().locks.snowtale.digest;
  s.memfs.failNext("writeFileSync", { pathRe: /settings-snapshots\/snowtale\/[0-9a-f]{64}\.json\.tmp-/, code: "ENOSPC" });
  const rb = await h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.deepEqual([rb.ok, rb.error], [false, "io_error"], JSON.stringify(rb));
  assert.equal(snapUnlinks().length, 0, "写失败前不得有任何快照淘汰（基线此处已删掉 mtime 最旧的一份＝红）");
  for (const name of seeds) assert.equal(s.memfs.existsSync(name), true, "旧快照一份不丢");
  assert.equal(s.memfs.existsSync(snapPath(oldDigest)), false, "目标快照未写成");
  assert.equal(s.doc().locks.snowtale.digest, activeBefore, "当前版本不动");
  assert.equal(s.settings().snowDetail, pad, "设置原样");
  /* 重启后重试（故障消除）走通：快照写出、投影落盘 */
  const h2 = s.mk();
  const rb2 = await h2.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.equal(rb2.ok, true, JSON.stringify(rb2));
  assert.ok(s.memfs.existsSync(snapPath(oldDigest)), "重试写出快照");
  const raw = s.memfs.readFileSync(snapPath(oldDigest));
  assert.equal(JSON.parse(raw.toString("utf8")).settings.snowDetail, pad, "可回读");
});

test("满 8 份＋替换失败（EBUSY，Windows 文件占用）：同样先保新文件、零淘汰（基线先删最旧＝红）", async t => {
  const pad = padFor(4096);
  const s = setup(t, pad);
  const { h, oldDigest, cur } = await seedToWide(s, pad);
  const seeds = seedEight(s, cur, oldDigest);
  s.memfs.failNext("renameSync", { pathRe: /settings-snapshots\/snowtale\/[0-9a-f]{64}\.json\.tmp-/, code: "EBUSY" });
  const rb = await h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.deepEqual([rb.ok, rb.error], [false, "io_error"], JSON.stringify(rb));
  assert.equal(snapUnlinks().length, 0, "替换失败前不得有任何快照淘汰（基线此处已删掉最旧一份＝红）");
  for (const name of seeds) assert.equal(s.memfs.existsSync(name), true, "旧快照一份不丢");
  assert.equal(s.memfs.existsSync(snapPath(oldDigest)), false, "目标快照未写成（临时文件已被清理）");
  assert.equal(s.memfs.readdirSync(SNAP_DIR).some((n) => /\.tmp-/.test(n)), false, "无临时残留");
});

test("满 8 份＋目录读失败（EACCES）：不淘汰、照常写入；新快照可回读（不因说不清目录而丢备份）", async t => {
  const pad = padFor(4096);
  const s = setup(t, pad);
  const { h, oldDigest, cur } = await seedToWide(s, pad);
  const seeds = seedEight(s, cur, oldDigest);
  s.memfs.failNext("readdirSync", { pathRe: /settings-snapshots\/snowtale$/, code: "EACCES" });
  const rb = await h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.equal(rb.ok, true, JSON.stringify(rb));
  for (const name of seeds) assert.equal(s.memfs.existsSync(name), true, "目录读不出＝不淘汰（基线与修复同口径）");
  const raw = s.memfs.readFileSync(snapPath(oldDigest));
  assert.equal(JSON.parse(raw.toString("utf8")).settings.snowDetail, pad, "新快照可回读");
  assert.equal(snapCount(), 9, "超限留给下一次写入收敛（失败关闭优先于容量上界）");
});

test("满 8 份＋淘汰失败（unlink EBUSY）：写新快照成功、超限暂留，下一次写入收敛（幂等）", async t => {
  const pad = padFor(4096);
  const s = setup(t, pad);
  const { h, oldDigest, cur } = await seedToWide(s, pad);
  seedEight(s, cur, oldDigest);
  s.memfs.failNext("unlinkSync", { pathRe: /settings-snapshots\/snowtale\/[0-9a-f]{64}\.json$/, code: "EBUSY" });
  const rb = await h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.equal(rb.ok, true, "淘汰失败不阻断本次快照写入：" + JSON.stringify(rb));
  assert.ok(s.memfs.existsSync(snapPath(oldDigest)), "新快照在盘");
  const raw = s.memfs.readFileSync(snapPath(oldDigest));
  assert.equal(JSON.parse(raw.toString("utf8")).settings.snowDetail, pad, "可回读");
  assert.equal(snapCount(), 9, "超限暂留（淘汰失败＝本轮超限，下一拍收敛）");
});

test("磁盘满（ENOSPC）在未满仓时：写失败、零淘汰、配置不动；重试收敛（失败面与满仓一致）", async t => {
  const pad = padFor(4096);
  const s = setup(t, pad);
  const { h, oldDigest, cur } = await seedToWide(s, pad);
  assert.equal(snapCount(), 0, "前提：未满仓");
  s.memfs.failNext("writeFileSync", { pathRe: /settings-snapshots\/snowtale\/[0-9a-f]{64}\.json\.tmp-/, code: "ENOSPC" });
  const rb = await h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.deepEqual([rb.ok, rb.error], [false, "io_error"], JSON.stringify(rb));
  assert.equal(snapUnlinks().length, 0, "无淘汰发生");
  assert.equal(s.memfs.existsSync(snapPath(oldDigest)), false, "目标快照未写成");
  const h2 = s.mk();
  const rb2 = await h2.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.equal(rb2.ok, true, JSON.stringify(rb2));
  assert.ok(s.memfs.existsSync(snapPath(oldDigest)), "重试写出快照");
  void cur;
});

test("快照写中途进程被杀（残留 .tmp）：重启清扫回收陈旧临时文件；写侧与自愈都不把临时文件当快照（红：基线永久残留）", async t => {
  const pad = padFor(4096);
  const s = setup(t, pad);
  const { h, oldDigest, cur } = await seedToWide(s, pad);
  void h; void cur;
  /* 模拟 SIGKILL 于快照临时写入中途：wAtom/wSnap 的 catch 来不及清理 */
  const stale = snapPath(oldDigest) + ".tmp-" + "0123456789ab";
  s.memfs.writeFileSync(stale, "{\"v\":1,\"themeId\":\"snowtale\",", { mode: 0o600 });
  s.memfs.setMtime(stale, s.timers.now - 7200e3);
  const h2 = s.mk();   // 重启：activate → sweep()
  void h2;
  assert.equal(s.memfs.existsSync(stale), false, "陈旧快照临时文件被启动清扫回收（基线 sweep 不扫 settings-snapshots＝永久残留，红）");
  assert.equal(snapCount(), 0, "临时文件不计入快照");
});

test("幂等：同摘要降级→重升恢复→再降级重写同一份快照，全程至多一份、内容为最后一次完整值", async t => {
  const pad = padFor(4096);
  const s = setup(t, pad);
  const { h, oldDigest } = await seedToWide(s, pad);
  /* rb1：降级——快照 D（settings=完整值、projected=投影） */
  const rb1 = await h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.equal(rb1.ok, true, JSON.stringify(rb1));
  assert.equal(snapCount(), 1);
  const s1 = JSON.parse(s.memfs.readFileSync(snapPath(oldDigest)).toString("utf8")).settings;
  /* rb2：滚回新版本——恢复源命中，完整值落盘后删快照 */
  const rb2 = await h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.equal(rb2.ok, true, JSON.stringify(rb2));
  assert.equal(s.settings().snowDetail, pad, "恢复值随事务落盘");
  assert.equal(snapCount(), 0, "恢复成功删快照");
  /* rb3：再降级——同一目标摘要重写快照：原子替换、不产生第二份 */
  const rb3 = await h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.equal(rb3.ok, true, JSON.stringify(rb3));
  assert.equal(snapCount(), 1, "同一摘要重写＝仍是一份（幂等）");
  const again = JSON.parse(s.memfs.readFileSync(snapPath(oldDigest)).toString("utf8"));
  assert.deepEqual(again.settings, s1, "内容与首次完整值一致");
  assert.equal(again.lockDigest, oldDigest);
});
