'use strict';
/* 宠物配置 CAS 回归（specs/pet-library.md，实现合同 §5/§6，E）：
 * 默认值与首次读取即写入（幂等、默认保持）、patch 白名单与值域校验、CAS conflict、
 * 损坏 fail-closed 不重建、未来 schema 拒绝。全部临时目录，绝不触真实 ~/.zcode。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { loadPetLibrary } = require('./helpers/pet_load.cjs');
const pet = loadPetLibrary({ slices: ['00-parse.cjs', '04-store.cjs', '05-config.cjs'] });

function makeTmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-config-test-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { } });
  return dir;
}

function codeOf(promise) {
  return promise.then(() => null, (e) => e && e.code);
}

test('config: 缺文件首次读取即写默认值（合同 §5 JSON 一字不差），幂等', async (t) => {
  const root = makeTmp(t);
  const config = pet.createPetConfig({ root });
  const first = config.get();
  assert.equal(first.state, 'ok');
  assert.equal(first.revision, 0);
  assert.deepEqual(first.config, {
    schemaVersion: 1, revision: 0,
    enabledCustomIds: [],
    placement: 'composer',
    lookEnabled: true, hoverEnabled: true,
    radius: 220, scalePercent: 100,
    freePositions: {},
  });
  const file = path.join(root, 'config.json');
  assert.ok(fs.existsSync(file), '首次读取即写入');
  const bytes = fs.readFileSync(file, 'utf8');
  const second = config.get();
  assert.deepEqual(second.config, first.config);
  assert.equal(fs.readFileSync(file, 'utf8'), bytes, '重复读取不改写');
});

test('config: set 合并部分 patch、revision 单调；CAS revision 不符 -> conflict', async (t) => {
  const root = makeTmp(t);
  const config = pet.createPetConfig({ root });
  config.get();
  const r1 = await config.set(0, { radius: 300, enabledCustomIds: ['local-pika'] });
  assert.equal(r1.ok, true);
  assert.equal(r1.revision, 1);
  assert.equal(r1.config.radius, 300);
  assert.deepEqual(r1.config.enabledCustomIds, ['local-pika']);
  assert.equal(r1.config.placement, 'composer', '未动的键保持默认');
  assert.equal(await codeOf(config.set(0, { radius: 200 })), 'conflict', '旧 revision 拒绝');
  const r2 = await config.set(1, { placement: 'free' });
  assert.equal(r2.revision, 2);
  assert.equal(r2.config.radius, 300, '合并保留先前 patch');
  assert.equal(r2.config.placement, 'free');
  const r3 = await config.set(2, {});
  assert.equal(r3.ok, true, '空 patch 也走 CAS+revision（幂等确认写）');
  assert.equal(r3.revision, 3);
});

test('config: patch 白名单与值域（多余键/坏值一律 invalid）', async (t) => {
  const root = makeTmp(t);
  const config = pet.createPetConfig({ root });
  config.get();
  const bads = [
    { schemaVersion: 2 },                          // 冻结键不许 patch
    { revision: 5 },
    { unknownKey: true },
    { radius: 99 }, { radius: 501 }, { radius: 220.5 }, { radius: '220' },
    { scalePercent: 49 }, { scalePercent: 151 }, { scalePercent: 100.5 },
    { placement: 'desktop' },
    { lookEnabled: 1 },
    { enabledCustomIds: ['local-pika', 'local-pika'] },   // 重复
    { enabledCustomIds: ['NOT-A-KEY'] },
    { enabledCustomIds: Array.from({ length: 17 }, (_, i) => 'local-p' + i) },   // v557 起上限 16：17 键才 invalid
    { freePositions: { 'local-pika': { nx: 1.5, ny: 0.2 } } },
    { freePositions: { 'local-pika': { nx: 0.1 } } },     // 缺 ny
    { freePositions: { 'local-pika': { nx: 0.1, ny: 0.2, extra: 1 } } },
    { freePositions: { 'bad-key': { nx: 0, ny: 0 } } },
    { freePositions: { k: { nx: 0, ny: 0 } } },           // 键非法
    { freePositions: Array.from({ length: 33 }, (_, i) => i).reduce((o, i) => { o['local-p' + i] = { nx: 0, ny: 0 }; return o; }, {}) },
  ];
  for (const patch of bads) {
    assert.equal(await codeOf(config.set(0, patch)), 'invalid', 'patch ' + JSON.stringify(patch).slice(0, 40));
  }
  const good = await config.set(0, {
    enabledCustomIds: ['acp-pika-author', 'petdex-neko', 'local-x'],
    placement: 'free',
    lookEnabled: false, hoverEnabled: false,
    radius: 500, scalePercent: 50,
    freePositions: { 'acp-pika-author': { nx: 0, ny: 1 } },
  });
  assert.equal(good.ok, true);
  assert.equal(good.revision, 1);
  assert.deepEqual(good.config.enabledCustomIds, ['acp-pika-author', 'petdex-neko', 'local-x']);

  // v557 起上限 16：恰好 16 键必须被接受（正例，杀「上限回退到 8」的变异；17 键 invalid 在上面 bads 里）
  const keys16 = Array.from({ length: 16 }, (_, i) => 'local-k' + i);
  const good16 = await config.set(good.revision, { enabledCustomIds: keys16 });
  assert.equal(good16.ok, true, '16 enabled keys are accepted');
  assert.deepEqual(good16.config.enabledCustomIds, keys16);
});

test('config: 损坏 fail-closed 不重建；未来 schema = unsupported-schema', async (t) => {
  const root = makeTmp(t);
  const file = path.join(root, 'config.json');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(file, '{broken');
  const config = pet.createPetConfig({ root });
  const g = config.get();
  assert.equal(g.state, 'corrupt');
  assert.equal(g.config, null);
  assert.equal(await codeOf(config.set(0, { radius: 300 })), 'corrupt');
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken', '损坏字节保留，绝不默默重建');
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 99, revision: 0 }));
  assert.equal(config.get().state, 'unsupported-schema');
  assert.equal(await codeOf(config.set(0, {})), 'unsupported_schema');
});

test('config: 存量非法值（越界 radius）按 corrupt 拒写；合法存量带未知键可读', async (t) => {
  const root = makeTmp(t);
  const file = path.join(root, 'config.json');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    schemaVersion: 1, revision: 4, enabledCustomIds: [], placement: 'composer',
    lookEnabled: true, hoverEnabled: true, radius: 9999, scalePercent: 100, freePositions: {},
  }));
  const config = pet.createPetConfig({ root });
  assert.equal(config.get().state, 'corrupt');
  assert.equal(await codeOf(config.set(4, { radius: 200 })), 'corrupt');
  // 前向兼容：未知附加键不阻碍读（set 重写时不保留未知键也可——这里验证读取不炸）
  fs.writeFileSync(file, JSON.stringify({
    schemaVersion: 1, revision: 2, enabledCustomIds: [], placement: 'composer',
    lookEnabled: true, hoverEnabled: true, radius: 220, scalePercent: 100, freePositions: {},
    futureKey: { a: 1 },
  }));
  const g = config.get();
  assert.equal(g.state, 'ok');
  assert.equal(g.revision, 2);
});

test('config: 库根 env 覆盖定位（与 store 同款）', () => {
  const root = pet.petCfgDefaultRoot({ ZUSAGE_PETS_DIR: '/iso/pets', ZCODE_DESKTOP_HOME_DIR: '/home/t' });
  assert.equal(root, path.resolve('/iso/pets'));
  assert.equal(
    pet.petCfgDefaultRoot({ ZCODE_DESKTOP_HOME_DIR: '/home/t' }),
    path.join('/home/t', '.zcode', 'zusage-pets'),
  );
});

test('config: 并发 set 串行化（同锁），revision 无跳变冲突', async (t) => {
  const root = makeTmp(t);
  const config = pet.createPetConfig({ root });
  config.get();
  const results = await Promise.all([
    config.set(0, { radius: 101 }).then(() => 'ok1', (e) => e.code),
    config.set(0, { radius: 202 }).then(() => 'ok2', (e) => e.code),
  ]);
  const okCount = results.filter((r) => r === 'ok1' || r === 'ok2').length;
  const conflictCount = results.filter((r) => r === 'conflict').length;
  assert.equal(okCount, 1, '同 CAS 起点只成一个');
  assert.equal(conflictCount, 1, '另一个按 conflict 拒绝（无丢失更新）');
  const g = config.get();
  assert.equal(g.revision, 1);
  assert.ok(g.config.radius === 101 || g.config.radius === 202, '落盘者是成者');
});

/* 第一轮审查 J-R1-MAIN-10 的回归：普通对象查表会把继承键名当成已知 */
test('config: patch with inherited/prototype key names is invalid and leaves revision unchanged', async (t) => {
  const root = makeTmp(t);
  const config = pet.createPetConfig({ root });
  await config.set(0, { radius: 300 });
  const patch = JSON.parse('{"__proto__":{"a":1},"toString":1,"constructor":2,"hasOwnProperty":3}');
  assert.equal(await codeOf(config.set(1, patch)), 'invalid');
  assert.equal(config.get().revision, 1, 'revision unchanged');
  assert.equal(config.get().config.radius, 300);
});

/* ---------- 写路径改异步锁（不再 Atomics.wait）：相对同步版必须保持的性质 ---------- */

test('config: 异步锁——等待中对方释放则重试拿到；死 pid 的锁被接管；探活 EPERM 与新鲜坏锁都不抢；拿不到不写配置', async (t) => {
  const root = makeTmp(t);
  const config = pet.createPetConfig({ root });
  assert.equal(config.get().state, 'ok');
  const file = path.join(root, 'config.json');
  const lock = file + '.lock';
  const onDisk = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  // ① 等待中对方释放 → 重试后拿到（不是只试一次；活 pid 的锁不会被当成陈旧锁抢走）
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, ts: Date.now(), ns: 'other-owner' }));
  const s0 = Date.now();
  const pending = config.set(0, { radius: 240 });
  setTimeout(() => { try { fs.unlinkSync(lock); } catch (e) { } }, 250);
  const r1 = await pending;
  assert.deepEqual([r1.ok, r1.revision], [true, 1], '等对方释放后拿到锁并写入');
  assert.ok(Date.now() - s0 >= 200, '确实等了（锁在 250ms 后才释放），不是立刻接管');
  assert.equal(fs.existsSync(lock), false, '用完释放');
  assert.equal(onDisk().radius, 240);
  // ② 死 pid 的锁 → 接管，不等重试耗尽
  const deadPid = await new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' });
    c.on('exit', () => resolve(c.pid));
    c.on('error', reject);
  });
  assert.throws(() => process.kill(deadPid, 0), (e) => e.code === 'ESRCH', '夹具前提：该 pid 已不存在');
  const dead = JSON.stringify({ pid: deadPid, ts: Date.now(), ns: 'other-owner' });
  fs.writeFileSync(lock, dead);
  const t0 = Date.now();
  const r2 = await config.set(1, { radius: 260 });
  assert.deepEqual([r2.ok, r2.revision], [true, 2], '死 pid 的锁被接管');
  assert.ok(Date.now() - t0 < 1000, '接管发生在首个 tick');
  assert.equal(fs.existsSync(lock), false, '接管后用完释放');
  // ③ 探活报 EPERM（别的用户的活进程）→ 当活着：不抢对方的锁，也不写配置
  const realKill = process.kill;
  let probed = 0;
  process.kill = function () { probed++; const e = new Error('EPERM'); e.code = 'EPERM'; throw e; };
  try {
    fs.writeFileSync(lock, dead);   // pid 本身已死，仅探活报 EPERM
    const blocked = config.set(2, { radius: 280 });
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(probed >= 1, '走到了探活');
    assert.equal(fs.readFileSync(lock, 'utf8'), dead, 'EPERM 当活着：对方的锁原样保留（锁是独占创建的，不会被改写）');
    assert.equal(onDisk().radius, 260, '没拿到锁不写配置');
    fs.unlinkSync(lock);
    const r3 = await blocked;
    assert.deepEqual([r3.ok, r3.revision], [true, 3], '对方释放后拿到');
  } finally { process.kill = realKill; }
  // ④ 坏锁（空/截断，崩溃残留在 open(wx) 与写 marker 之间）：刚建的不抢，超龄才接管
  fs.writeFileSync(lock, '');
  const blocked2 = config.set(3, { radius: 300 });
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(fs.existsSync(lock), '新鲜坏锁被当作在途持有者，不抢');
  assert.equal(onDisk().radius, 280, '等待期间不写配置');
  const old = new Date(Date.now() - 31000);
  fs.utimesSync(lock, old, old);
  const r4 = await blocked2;
  assert.deepEqual([r4.ok, r4.revision], [true, 4], '超龄坏锁被接管');
  assert.equal(fs.existsSync(lock), false, '用完释放');
  assert.deepEqual(fs.readdirSync(root).filter((n) => n.indexOf('.tmp.') >= 0), [], '全程不留 tmp');
});

test('config: 异步锁的等待保活——裸进程里锁被占着时不会提前退出，等到对方释放后落定', async (t) => {
  const root = makeTmp(t);
  const lock = path.join(root, 'config.json.lock');
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, ts: Date.now(), ns: 'other-owner' }));
  const script = [
    "const { loadPetLibrary } = require(" + JSON.stringify(path.join(__dirname, 'helpers', 'pet_load.cjs')) + ");",
    "const pet = loadPetLibrary({ slices: ['00-parse.cjs', '04-store.cjs', '05-config.cjs'] });",
    "const config = pet.createPetConfig({ root: " + JSON.stringify(root) + " });",
    "config.set(0, { radius: 240 }).then(",
    "  function (r) { console.log('settled:' + (r.ok ? 'ok' : 'err')); },",
    "  function (e) { console.log('settled:' + (e && e.code)); },",
    ");",
  ].join('\n');
  const out = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
    let so = '', se = '';
    child.stdout.on('data', (d) => { so += d; });
    child.stderr.on('data', (d) => { se += d; });
    const killer = setTimeout(() => { child.kill(); }, 20000);
    child.on('error', (e) => { clearTimeout(killer); reject(e); });
    child.on('close', (code) => { clearTimeout(killer); resolve({ code, so, se }); });
    // 等子进程确实已在等锁（过了几个 tick）再由这边释放：把等待定时器 unref 掉的实现在这之前就已退出
    setTimeout(() => { try { fs.unlinkSync(lock); } catch (e) { } }, 400);
  });
  assert.equal(out.code, 0, '子进程正常退出（stderr: ' + out.se.slice(0, 200) + '）');
  assert.match(out.so, /settled:ok/, '等到锁释放后落定为 ok，而不是提前退出、什么都不打印');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')).radius, 240);
});
