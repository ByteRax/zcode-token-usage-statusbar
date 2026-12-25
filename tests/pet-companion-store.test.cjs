'use strict';
/* pet-companion-store.test.cjs（PC4 V2 · A02'）——src/pet/09-companion-store.cjs 回归。
 * 对应工作包 tests/matrix.csv：T004/T005（首建与一次性迁移）、T006（迁移中断幂等：marker +
 * 备份不重复）、T008（V1 损坏只隔离）、T009（未来 schema fail-closed 不覆盖）、T010（坏 V2 备份
 * 一次）、T012（CAS 冲突回读权威）、T013（原子替换失败旧文档保留）；契约 D01/D02/D17
 * （CONTRACT_LOCK §2 + brief 冻结接口 pc4CreateStore→{get,peek,set,rendererView}）。
 * 纪律：root 全部临时目录，绝不触真实 ~/.zcode；时钟固定注入；fs 经探针包装（真实行为 +
 * 调用记录 + 故障注入）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { loadPetLibrary } = require('./helpers/pet_load.cjs');

const pet = loadPetLibrary({ slices: ['00-parse.cjs', '04-store.cjs', '05-config.cjs', '08-companion-config.cjs', '09-companion-store.cjs'] });

/* 固定时钟（随机无关：本 store 无随机路径；备份文件名的时间戳随固定 now 确定性生成）。 */
let NOW = 1700000000000;
const now = () => NOW;

function makeTmp(t, tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc4-store-' + tag + '-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { } });
  return dir;
}

/* fs 探针：委托真实 fs（临时目录内），记录写入/改名并支持对 tmp 写入注入 EACCES。 */
function makeFsProbe(base) {
  const calls = [];
  const probe = { calls: calls, failTmpWrite: { on: false } };
  probe.mkdirSync = (p, o) => fs.mkdirSync(p, o);
  probe.statSync = (p) => fs.statSync(p);
  probe.readFileSync = (p, enc) => fs.readFileSync(p, enc);
  probe.writeFileSync = (p, data, opts) => {
    if (typeof p === 'number') return fs.writeFileSync(p, data, opts);   // 锁 fd 写入直通
    calls.push(['write', path.relative(base, String(p))]);
    if (probe.failTmpWrite.on && String(p).includes('.tmp.')) {
      const e = new Error('injected tmp write failure');
      e.code = 'EACCES';
      throw e;
    }
    return fs.writeFileSync(p, data, opts);
  };
  probe.chmodSync = (p, m) => fs.chmodSync(p, m);
  probe.lstatSync = (p) => fs.lstatSync(p);
  probe.fsyncSync = (fd) => fs.fsyncSync(fd);
  probe.renameSync = (a, b) => {
    calls.push(['rename', path.relative(base, String(a)), path.relative(base, String(b))]);
    return fs.renameSync(a, b);
  };
  probe.unlinkSync = (p) => fs.unlinkSync(p);
  probe.openSync = (p, fl) => fs.openSync(p, fl);
  probe.closeSync = (fd) => fs.closeSync(fd);
  return probe;
}

function makeStore(t, tag, opts) {
  const root = makeTmp(t, tag);
  const probe = makeFsProbe(root);
  const store = pet.pc4CreateStore(Object.assign({ root: root, now: now, fs: probe, log: () => { } }, opts || {}));
  return { root, probe, store, file: path.join(root, 'companion-config-v2.json'), v1: path.join(root, 'behavior-config.json'), marker: path.join(root, '.pc4-migrated.json') };
}

function corruptBackups(root) {
  return fs.readdirSync(root).filter((n) => n.indexOf('companion-config-v2.json.corrupt-') === 0);
}
function v1Backups(root) {
  return fs.readdirSync(root).filter((n) => n.indexOf('behavior-config.json.pre-pc4-migration-') === 0);
}

/* V1 迁移夹具：覆盖 brief 冻结映射表的全部正例 + 三类负例（V1-only 枚举值不迁、V2 非法键剥除、
 * 不迁分区保持默认）。 */
function makeV1Fixture() {
  return {
    schemaVersion: 1, revision: 3,
    primaryPetKey: 'native:g',
    work: { enabled: true, bubble: true, showTaskDetails: false },
    balance: { enabled: false, sourceMode: 'fixed', fixedSourceKey: 'src-key', lowThreshold: 44, cooldownMin: 77 },
    notification: { enabled: true, whenFocused: true, completion: true, goal: false, waiting: false, error: false, exhausted: false },
    whisper: { mode: 'off', customMin: 17, autoAI: true, dailyMax: 33, aiDream: true },
    weather: { mode: 'ip', city: 'OldCity', lookupConsent: true, ipConsent: true, chatContextConsent: true },
    physics: { preset: 'steady', enabled: false, slingshot: false, collide: false, freeThrow: true, freeGravity: true },
    sleep: { dreamEnabled: false, dreamMin: 5, dreamMax: 10, poseSet: 'prone' },
    chat: { mode: 'fixed', providerId: 'prov-a', modelId: 'mdl-b', historyRounds: 3, outputLimit: 256 },
    pets: {
      'native:g': { persona: '研究员人格', sleepSetId: 'prone' },
      'native:a': { persona: 'V2 非法键应剥除', sleepSetId: 'crouch' },
      'local-x': { persona: '默认睡姿', sleepSetId: 'default' },
    },
  };
}

function expectedMigrated() {
  const doc = pet.pc4Defaults();
  doc.companion.idleMode = 'off';
  doc.companion.customMin = 17;
  doc.interaction.physicsPreset = 'steady';
  doc.interaction.slingshot = false;
  doc.interaction.collide = false;
  doc.chat.mode = 'fixed';
  doc.chat.providerId = 'prov-a';
  doc.chat.modelId = 'mdl-b';
  doc.chat.historyRounds = 3;
  doc.chat.outputLimit = 256;
  doc.balance = { enabled: false, sourceMode: 'fixed', fixedSourceKey: 'src-key', lowThreshold: 44, cooldownMin: 77 };
  doc.pets = {
    'native:g': { personaPreset: 'default', personaText: '研究员人格', sleepPose: 'prone' },
    'local-x': { personaPreset: 'default', personaText: '默认睡姿', sleepPose: 'inherit' },
  };
  return doc;
}

test('pc4 store: 缺文件锁内首建（幂等、0600、tmp+rename 原子写、peek 不落盘）', (t) => {
  const h = makeStore(t, 'first');
  assert.equal(h.store.peek().revision, 0, 'peek 缺文件回默认不落盘');
  assert.equal(fs.existsSync(h.file), false, 'peek 不建文件');
  const first = h.store.get();
  assert.equal(first.revision, 0);
  assert.deepEqual(first.doc, pet.pc4Defaults());
  assert.ok(fs.existsSync(h.file), 'get 首建落盘');
  const bytes = fs.readFileSync(h.file, 'utf8');
  assert.equal(h.probe.calls.filter((c) => c[0] === 'rename' && c[2] === 'companion-config-v2.json').length, 1, '经同目录 tmp+rename 原子替换');
  assert.deepEqual(fs.readdirSync(h.root).filter((n) => n.indexOf('.tmp.') >= 0), [], '无 tmp 残留');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(h.file).mode & 0o777, 0o600, '写侧 0600 恒定');
  }
  const second = h.store.get();
  assert.equal(second.revision, 0);
  assert.equal(fs.readFileSync(h.file, 'utf8'), bytes, '重复读取不改写');
  assert.deepEqual(h.store.peek().doc, pet.pc4Defaults());
});

test('pc4 store: CAS 写 revision 单调；冲突回 {ok:false,revision_conflict,doc:权威}；invalid 不落盘', async (t) => {
  const h = makeStore(t, 'cas');
  h.store.get();
  const r1 = await h.store.set(0, { 'companion.idleMode': 'lively', pets: { 'native:g': { personaText: '研究员' } } });
  assert.deepEqual([r1.ok, r1.revision], [true, 1]);
  assert.equal(r1.doc.companion.idleMode, 'lively');
  assert.deepEqual(r1.doc.pets['native:g'], { personaPreset: 'default', personaText: '研究员', sleepPose: 'inherit' });
  const conflict = await h.store.set(0, { 'companion.customMin': 30 });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.error, 'revision_conflict', '冻结错误名 revision_conflict（非 V1 conflict）');
  assert.equal(conflict.revision, 1, 'conflict 附当前权威 revision');
  assert.equal(conflict.doc.companion.idleMode, 'lively', 'conflict 附权威 doc');
  const invalid = await h.store.set(1, { 'companion.unknown': 1 });
  assert.deepEqual([invalid.ok, invalid.error], [false, 'invalid']);
  assert.equal(JSON.parse(fs.readFileSync(h.file, 'utf8')).revision, 1, 'invalid patch 不落盘不推进');
  const r2 = await h.store.set(1, { 'chat.mode': 'fixed', 'chat.providerId': 'p', 'chat.modelId': 'm' });
  assert.equal(r2.ok, true);
  assert.equal(r2.doc.chat.dailyLimit, 20, '未动键保持默认');
  const badRev = await h.store.set(-1, { 'companion.customMin': 9 });
  assert.deepEqual([badRev.ok, badRev.error], [false, 'invalid']);
  const onDisk = JSON.parse(fs.readFileSync(h.file, 'utf8'));
  assert.equal(onDisk.schemaVersion, 2, 'schemaVersion 由存储层钉 2');
  if (process.platform !== 'win32') assert.equal(fs.statSync(h.file).mode & 0o777, 0o600);
});

test('pc4 store: 存量 5 键 weather 文档（v763 及更早落盘）——读取补 enabled=false 且不改盘；下一次 CAS 随整文档固化', async (t) => {
  const h = makeStore(t, 'wx5');
  const legacy = pet.pc4Defaults();
  delete legacy.environment.weather.enabled;   // v764 之前落盘的形状：没有天气总开关这个键
  legacy.revision = 4;
  fs.writeFileSync(h.file, JSON.stringify(legacy), 'utf8');
  const bytes = fs.readFileSync(h.file, 'utf8');
  assert.equal(h.store.peek().doc.environment.weather.enabled, false, '缺键按默认关读（不是当作开）');
  assert.equal(Object.keys(h.store.peek().doc.environment.weather).length, 6, '下游恒见 6 键形态');
  assert.equal(fs.readFileSync(h.file, 'utf8'), bytes, '读取本身不回写盘（纯内存归一）');
  const seen = await h.store.set(4, { 'interaction.lookAround': false });
  assert.equal(seen.ok, true, '5 键文档仍是合法的 CAS 基线');
  const onDisk = JSON.parse(fs.readFileSync(h.file, 'utf8'));
  assert.equal(onDisk.revision, 5);
  assert.equal(onDisk.interaction.lookAround, false, '补键不吞掉本次 patch');
  assert.equal(onDisk.environment.weather.enabled, false, '下一次整文档 CAS 把默认值固化成显式 false（与缺键语义一致）');
  assert.equal(h.store.peek().doc.environment.weather.enabled, false);
});

test('pc4 store: 原子替换失败（tmp 写入 EACCES 注入）→ set 恒 resolve io_error，旧完整文档保留', async (t) => {
  const h = makeStore(t, 'ioerr');
  h.store.get();
  const good = await h.store.set(0, { 'companion.customMin': 17 });
  assert.equal(good.ok, true);
  const bytes = fs.readFileSync(h.file, 'utf8');
  h.probe.failTmpWrite.on = true;
  const out = await h.store.set(1, { 'companion.customMin': 30 });
  assert.equal(out.ok, false, 'set 恒 resolve 不 reject');
  assert.equal(typeof out.error, 'string', '错误码直出（V1 storeErr 同款：注入的原始 fs 码原样透传）');
  assert.equal(out.error, 'EACCES');
  assert.equal(fs.readFileSync(h.file, 'utf8'), bytes, '旧完整文档逐字节保留（T013）');
  assert.equal(JSON.parse(fs.readFileSync(h.file, 'utf8')).companion.customMin, 17);
  h.probe.failTmpWrite.on = false;
  const retry = await h.store.set(1, { 'companion.customMin': 30 });
  assert.equal(retry.ok, true, '故障解除后正常写');
});

test('pc4 store: 损坏/未来 schema fail-closed——取证备份只一次、绝不按默认覆盖（T009/T010）', (t) => {
  const h = makeStore(t, 'corrupt');
  fs.writeFileSync(h.file, 'not-json{{{', 'utf8');
  let code1 = null;
  try { h.store.get(); } catch (e) { code1 = e && e.code; }
  assert.equal(code1, 'corrupt');
  assert.equal(corruptBackups(h.root).length, 1, '损坏态取证备份一次');
  let code2 = null;
  try { h.store.get(); } catch (e) { code2 = e && e.code; }
  assert.equal(code2, 'corrupt', '损坏不自我重建');
  assert.equal(corruptBackups(h.root).length, 1, '同内容重复 get 不再备份');
  fs.writeFileSync(h.file, '{"schemaVersion":3,"revision":0}', 'utf8');
  NOW += 1000;   // 固定时钟推进：备份文件名含时间戳，不同内容同毫秒会撞名（与 V1 同语义）
  let code3 = null;
  try { h.store.get(); } catch (e) { code3 = e && e.code; }
  assert.equal(code3, 'unsupported_schema', '未来 schema 显式错误');
  assert.equal(corruptBackups(h.root).length, 2, '不同内容各自备份一次');
  assert.equal(fs.existsSync(h.marker), false, '损坏路径不建迁移 marker');
  const dupKey = '{"schemaVersion":2,"revision":0,"companion":{"idleMode":"off"},"companion":{"idleMode":"on"}}';
  fs.writeFileSync(h.file, dupKey, 'utf8');
  let code4 = null;
  try { h.store.get(); } catch (e) { code4 = e && e.code; }
  assert.equal(code4, 'corrupt', '重复键文法级拒绝（parsePetJson）');
  const proto = '{"schemaVersion":2,"revision":0,"__proto__":{"x":1},"companion":{},"privacy":{},"care":{},"quietHours":{},"sleep":{},"appearance":{},"environment":{},"interaction":{},"chat":{},"roster":{},"pets":{},"balance":{},"notifications":{}}';
  fs.writeFileSync(h.file, proto, 'utf8');
  let code5 = null;
  try { h.store.peek(); } catch (e) { code5 = e && e.code; }
  assert.equal(code5, 'corrupt', '原型键文法级拒绝；peek 与 get 同样 fail-closed');
});

test('pc4 store: 一次性 V1 迁移——映射逐项断言 + marker（sha256 前16位）+ V1 原文件不动、备份一次', (t) => {
  const h = makeStore(t, 'migrate');
  const v1Text = JSON.stringify(makeV1Fixture());
  fs.writeFileSync(h.v1, v1Text, 'utf8');
  const out = h.store.get();
  assert.equal(out.revision, 0);
  assert.deepEqual(out.doc, expectedMigrated(), '迁移产物逐字段符合冻结映射表（不迁分区保持默认）');
  assert.equal(pet.pc4ValidateDoc(out.doc).ok, true, '产物过严格校验');
  const disk = JSON.parse(fs.readFileSync(h.file, 'utf8'));
  assert.deepEqual(disk, expectedMigrated());
  const marker = JSON.parse(fs.readFileSync(h.marker, 'utf8'));
  assert.equal(marker.migrated, true, 'marker 迁移标记');
  assert.equal(marker.sourceSha256, crypto.createHash('sha256').update(v1Text, 'utf8').digest('hex').slice(0, 16), 'marker 含源 sha256 前 16 位');
  assert.equal(fs.readFileSync(h.v1, 'utf8'), v1Text, 'V1 原文件从不改写');
  assert.equal(v1Backups(h.root).length, 1, 'V1 原文件备份一次');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(h.root, v1Backups(h.root)[0])).mode & 0o777, 0o600, '备份文件 0600');
  }
  const bytes = fs.readFileSync(h.file, 'utf8');
  assert.equal(h.store.get().doc.companion.customMin, 17, '二次 get 读 V2 权威');
  assert.equal(fs.readFileSync(h.file, 'utf8'), bytes, '二次 get 不改写 V2');
  assert.equal(v1Backups(h.root).length, 1, '二次 get 不重复备份');
  /* 中断重启等价：全新 store 实例（新进程语义）同 root 再 get——marker 幂等，不重迁不重备。 */
  const store2 = pet.pc4CreateStore({ root: h.root, now: now, log: () => { } });
  const again = store2.get();
  assert.deepEqual(again.doc, expectedMigrated(), '重启后仍读迁移产物');
  assert.equal(v1Backups(h.root).length, 1, '重启后不重复备份');
  assert.equal(marker.migrated, true);
});

test('pc4 store: marker 幂等——V2 被删后不重迁（走默认首建）；迁移产物非法放弃并记 reason（T005/T006）', (t) => {
  const h = makeStore(t, 'marker');
  fs.writeFileSync(h.v1, JSON.stringify(makeV1Fixture()), 'utf8');
  assert.deepEqual(h.store.get().doc, expectedMigrated());
  fs.unlinkSync(h.file);   // 模拟 V2 丢失
  const again = h.store.get();
  assert.deepEqual(again.doc, pet.pc4Defaults(), 'marker 在场：不重迁，默认首建');
  assert.equal(v1Backups(h.root).length, 1, '不重复备份');

  const h2 = makeStore(t, 'abandon');
  const bad = makeV1Fixture();
  bad.chat = { mode: 'fixed', providerId: null, modelId: null };   // 产物跨字段非法（fixed 缺身份）
  fs.writeFileSync(h2.v1, JSON.stringify(bad), 'utf8');
  const out = h2.store.get();
  assert.deepEqual(out.doc, pet.pc4Defaults(), '产物不过 pc4ValidateDoc → 放弃迁移走默认首建');
  const marker = JSON.parse(fs.readFileSync(h2.marker, 'utf8'));
  assert.equal(marker.migrated, false);
  assert.equal(marker.reason, 'migration_invalid', 'marker 记 reason');
  assert.equal(v1Backups(h2.root).length, 1, '放弃路径 V1 备份仍一次');
  assert.equal(h2.store.get().doc.companion.idleMode, 'normal', 'marker 后不再重试');
});

test('pc4 store: V1 缺席不建 marker 不迁移；V1 损坏记 reason 隔离（T008）；V2 在场不读 V1', (t) => {
  const h = makeStore(t, 'nov1');
  const out = h.store.get();
  assert.deepEqual(out.doc, pet.pc4Defaults());
  assert.equal(fs.existsSync(h.marker), false, 'V1 缺席不建 marker');
  assert.equal(v1Backups(h.root).length, 0, '无备份');

  const h2 = makeStore(t, 'badv1');
  fs.writeFileSync(h2.v1, '{{{bad', 'utf8');
  assert.deepEqual(h2.store.get().doc, pet.pc4Defaults(), 'V1 损坏：V2 安全默认（只隔离宠物配置）');
  const marker = JSON.parse(fs.readFileSync(h2.marker, 'utf8'));
  assert.equal(marker.reason, 'v1_invalid');

  const h3 = makeStore(t, 'v2wins');
  fs.writeFileSync(h3.v1, JSON.stringify(makeV1Fixture()), 'utf8');
  const seeded = pet.pc4Defaults();
  seeded.companion.customMin = 99;
  seeded.revision = 5;
  fs.writeFileSync(h3.file, JSON.stringify(seeded, null, 2) + '\n', 'utf8');
  const got = h3.store.get();
  assert.equal(got.revision, 5, 'V2 在场为唯一权威');
  assert.equal(got.doc.companion.customMin, 99);
  assert.equal(fs.existsSync(h3.marker), false, '不双读写：V2 在场不迁 V1 不建 marker');
});

test('pc4 store: 读侧 0600 自愈；rendererView 永无坐标（权威 doc 坐标只留主进程）', (t) => {
  const h = makeStore(t, 'view');
  const seeded = pet.pc4Defaults();
  seeded.revision = 2;
  seeded.environment.weather.city = { placeId: 'p1', city: '杭州', admin1: '浙江', countryCode: 'CN', latitude: 30.2, longitude: 120.1 };
  fs.writeFileSync(h.file, JSON.stringify(seeded, null, 2) + '\n', 'utf8');
  if (process.platform !== 'win32') fs.chmodSync(h.file, 0o644);
  const view = h.store.rendererView();
  assert.equal('latitude' in view.environment.weather.city, false, '渲染端视图无 latitude');
  assert.equal('longitude' in view.environment.weather.city, false, '渲染端视图无 longitude');
  assert.equal(view.environment.weather.city.placeId, 'p1', '非坐标字段保留');
  const auth = h.store.peek();
  assert.equal(auth.doc.environment.weather.city.latitude, 30.2, '权威文档坐标仍在主进程');
  assert.deepEqual(h.store.get().doc.environment.weather.city, seeded.environment.weather.city);
  if (process.platform !== 'win32') assert.equal(fs.statSync(h.file).mode & 0o777, 0o600, '读侧 0600 自愈');
});

test('pc4 store: 读缓存按文件身份失效——外部原子替换（换 inode）或同 inode 改写（mtime 变）后不返回旧档；每次读出独立副本；外部写坏即 fail-closed', async (t) => {
  const h = makeStore(t, 'cache');
  assert.equal((await h.store.set(0, { 'companion.customMin': 17 })).ok, true);
  const first = h.store.peek().doc;
  assert.equal(first.companion.customMin, 17);
  first.companion.customMin = 999;   // 改第一次读出的结果
  assert.equal(h.store.peek().doc.companion.customMin, 17, '每次读出都是独立副本（缓存不共享可变 doc）');
  const rewrite = (value) => {
    const doc = JSON.parse(fs.readFileSync(h.file, 'utf8'));
    doc.companion.customMin = value;
    return JSON.stringify(doc, null, 2) + '\n';   // 与存储层同款排版：同尺寸
  };
  // ① 另一进程式的原子替换：同尺寸新文件 tmp+rename（inode 变）
  fs.writeFileSync(h.file + '.tmp.other', rewrite(30), 'utf8');
  fs.renameSync(h.file + '.tmp.other', h.file);
  assert.equal(h.store.peek().doc.companion.customMin, 30, '外部原子替换后不返回旧档');
  // ② 同一 inode 直接改写并把 mtime 拨后
  fs.writeFileSync(h.file, rewrite(45), 'utf8');
  const later = new Date(fs.statSync(h.file).mtimeMs + 2000);
  fs.utimesSync(h.file, later, later);
  assert.equal(h.store.peek().doc.companion.customMin, 45, '同 inode 改写（mtime 变）后不返回旧档');
  // ③ 外部写坏：fail-closed，而不是沿用缓存里的好档
  fs.writeFileSync(h.file, '{broken', 'utf8');
  assert.throws(() => h.store.peek(), (e) => e && e.code === 'corrupt');
});

test('pc4 store: set 恒 resolve——补丁带抛错 getter 也不同步抛，且不落盘', async (t) => {
  const h = makeStore(t, 'evil');
  h.store.get();
  const evil = {};
  Object.defineProperty(evil, 'companion.customMin', { enumerable: true, get() { throw new Error('boom'); } });
  const out = await Promise.resolve().then(() => h.store.set(0, evil));
  assert.deepEqual([out.ok, out.error, out.path], [false, 'invalid', 'patch'], '坏输入按 invalid 回，不说成磁盘错误');
  assert.equal(JSON.parse(fs.readFileSync(h.file, 'utf8')).revision, 0, '不落盘');
  assert.equal(fs.existsSync(h.file + '.lock'), false, '没拿锁也不留锁');
});

test('pc4 store: tmp 写一半后失败（写后抛错注入）→ io_error、旧文档保留、残缺 tmp 已清', async (t) => {
  const h = makeStore(t, 'tmphalf');
  h.store.get();
  assert.equal((await h.store.set(0, { 'companion.customMin': 17 })).ok, true);
  const bytes = fs.readFileSync(h.file, 'utf8');
  const realWrite = h.probe.writeFileSync;
  h.probe.writeFileSync = (p, data, opts) => {
    if (typeof p !== 'number' && String(p).indexOf('.tmp.') >= 0) {
      realWrite(p, 'half-writ', opts);
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    }
    return realWrite(p, data, opts);
  };
  const out = await h.store.set(1, { 'companion.customMin': 30 });
  assert.deepEqual([out.ok, out.error], [false, 'ENOSPC']);
  assert.equal(fs.readFileSync(h.file, 'utf8'), bytes, '旧完整文档逐字节保留');
  assert.deepEqual(fs.readdirSync(h.root).filter((n) => n.indexOf('.tmp.') >= 0), [], '写一半的 tmp 已清理');
  assert.equal(fs.existsSync(h.file + '.lock'), false, '失败路径也释放锁');
});
