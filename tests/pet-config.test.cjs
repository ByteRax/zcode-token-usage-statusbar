'use strict';
/* 宠物配置 CAS 回归（pet-library.md（git 历史），实现合同 §5/§6，E）：
 * 默认值与首次读取即写入（幂等、默认保持）、patch 白名单与值域校验、CAS conflict、
 * 损坏 fail-closed 不重建、未来 schema 拒绝。全部临时目录，绝不触真实 ~/.zcode。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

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
