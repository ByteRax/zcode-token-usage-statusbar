'use strict';
/* 宠物长期库存储回归（specs/pet-library.md 存储层，实现合同 §6，E）：
 * 全部用临时目录（mkdtemp + 用例后删除），绝不触碰真实 ~/.zcode；
 * 分片经 helpers/pet_load.cjs 加载（00-parse + 04-store + 05-config）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { loadPetLibrary } = require('./helpers/pet_load.cjs');
const pet = loadPetLibrary({ slices: ['00-parse.cjs', '04-store.cjs', '05-config.cjs'] });

const SLICES = ['00-parse.cjs', '04-store.cjs', '05-config.cjs'];

function makeTmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-store-test-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { } });
  return dir;
}

function atlasBuf(tag) { return Buffer.from('ATLASDATA-' + (tag || 'a')); }
function manifestBuf(tag) { return Buffer.from(JSON.stringify({ id: 'x', v: (tag || 'a') })); }

function pkgInput(key, opts) {
  opts = opts || {};
  const provider = key.indexOf('acp-') === 0 ? 'awesome-codex-pet' : key.indexOf('petdex-') === 0 ? 'petdex' : 'local';
  return {
    key: key,
    provider: provider,
    id: key.replace(/^(?:acp|petdex|local)-/, ''),
    displayName: opts.displayName || ('Pet ' + key),
    author: opts.author === undefined ? null : opts.author,
    license: opts.license === undefined ? null : opts.license,
    sourceUrl: opts.sourceUrl === undefined ? null : opts.sourceUrl,
    format: opts.format || 1,
    width: 1536, height: 1872,
    manifest: { name: 'pet.json', bytes: opts.manifestBytes || manifestBuf(opts.tag) },
    atlas: { name: 'spritesheet.webp', mime: 'image/webp', bytes: opts.atlasBytes || atlasBuf(opts.tag) },
    replaceApproved: opts.replaceApproved === true,
    expectedRev: opts.expectedRev,
    signal: opts.signal,
  };
}

function codeOf(promise) {
  return promise.then(
    () => null,
    (e) => e && e.code,
  );
}

test('store: install -> view/readAsset 往返；gen 目录与布局正确', async (t) => {
  const root = makeTmp(t);
  const store = pet.createPetStore({ root });
  const r = await store.install(pkgInput('local-pika'));
  assert.equal(r.ok, true);
  assert.equal(r.replaced, false);
  assert.equal(r.package.key, 'local-pika');
  assert.equal(r.package.rev, 1);
  const v = store.view();
  assert.equal(v.state, 'ok');
  assert.equal(v.revision, 1);
  assert.equal(v.packages.length, 1);
  assert.equal(v.totalBytes, manifestBuf().length + atlasBuf().length);
  assert.ok(!('gen' in v.packages[0]), '内部 gen 字段不得外泄');
  const genDir = path.join(root, 'packages', 'local-pika', 'gen-1');
  assert.ok(fs.existsSync(path.join(genDir, 'pet.json')));
  assert.ok(fs.existsSync(path.join(genDir, 'spritesheet.webp')));
  const asset = store.readAsset('local-pika');
  assert.equal(asset.mime, 'image/webp');
  assert.equal(asset.sha256, pet.petStoreSha256(atlasBuf()));
  assert.deepEqual(asset.bytes, atlasBuf());
  assert.equal(store.readAsset('local-none'), null);
});

test('store: 同键同哈希幂等（不写盘、revision 不变）；同键不同哈希未批准 -> exists', async (t) => {
  const root = makeTmp(t);
  const store = pet.createPetStore({ root });
  await store.install(pkgInput('local-pika', { tag: 'a' }));
  const v1 = store.view();
  const again = await store.install(pkgInput('local-pika', { tag: 'a' }));
  assert.equal(again.ok, true);
  assert.equal(again.replaced, false);
  assert.equal(again.revision, v1.revision, '幂等不 bump revision');
  assert.equal(fs.readdirSync(path.join(root, 'packages', 'local-pika')).length, 1, '仍只有一个 gen');
  const err = await codeOf(store.install(pkgInput('local-pika', { tag: 'b' })));
  assert.equal(err, 'exists');
  try {
    await store.install(pkgInput('local-pika', { tag: 'b' }));
  } catch (e) {
    assert.deepEqual(e.detail, { key: 'local-pika', displayName: 'Pet local-pika', format: 1 });
  }
});

test('store: 替换需 replaceApproved + expectedRevision（防 ABA）', async (t) => {
  const root = makeTmp(t);
  const store = pet.createPetStore({ root });
  const first = await store.install(pkgInput('local-pika', { tag: 'a' }));
  // 批准但 expectedRev 已过期（先 remove 再重装制造 rev 变化）-> conflict
  await store.remove('local-pika', first.revision);
  const second = await store.install(pkgInput('local-pika', { tag: 'a' }));
  assert.equal(await codeOf(store.install(pkgInput('local-pika', { tag: 'b', replaceApproved: true, expectedRev: first.package.rev }))), 'conflict');
  const ok = await store.install(pkgInput('local-pika', { tag: 'b', replaceApproved: true, expectedRev: second.package.rev }));
  assert.equal(ok.ok, true);
  assert.equal(ok.replaced, true);
  assert.equal(ok.package.rev, second.package.rev + 1);
  const asset = store.readAsset('local-pika');
  assert.deepEqual(asset.bytes, atlasBuf('b'), '替换后读到新内容');
  assert.equal(await codeOf(store.install(pkgInput('local-pika', { tag: 'c', replaceApproved: true, expectedRev: 999 }))), 'conflict');
});

test('store: 被替换的旧代际保留 30 分钟宽限期（无锁读者），超龄后才回收（J-R2-MAIN-02）', async (t) => {
  const root = makeTmp(t);
  let nowMs = Date.now();   // 假时钟从真实现在起步：gen 目录 mtime 是真实时间，推进假时钟才能越过宽限线
  const store = pet.createPetStore({ root, now: () => nowMs });
  const gens = () => fs.readdirSync(path.join(root, 'packages', 'local-grace')).filter((n) => /^gen-/.test(n)).sort();
  const first = await store.install(pkgInput('local-grace', { tag: 'a' }));
  assert.equal(gens().length, 1);
  const second = await store.install(pkgInput('local-grace', { tag: 'b', replaceApproved: true, expectedRev: first.package.rev }));
  assert.equal(second.ok, true);
  assert.equal(gens().length, 2, '替换刚提交：旧代际必须还在盘上');
  nowMs += 10 * 60 * 1000;
  await store.recover();
  assert.equal(gens().length, 2, '宽限期内 recover 不回收旧代际');
  nowMs += 31 * 60 * 1000;
  await store.recover();
  assert.equal(gens().length, 1, '超过 30 分钟宽限后才回收');
  assert.deepEqual(store.readAsset('local-grace').bytes, atlasBuf('b'), '新代际内容不受影响');
});

test('store: 带着替换预期（expectedRev）安装时目标包已被删除 -> conflict，不静默复活（J-R2-MAIN-03）', async (t) => {
  const root = makeTmp(t);
  const store = pet.createPetStore({ root });
  const first = await store.install(pkgInput('local-ghost', { tag: 'a' }));
  await store.remove('local-ghost', first.revision);
  assert.equal(await codeOf(store.install(pkgInput('local-ghost', { tag: 'b', replaceApproved: true, expectedRev: first.package.rev }))), 'conflict');
  assert.deepEqual(store.view().packages, []);
  // 没有替换预期的全新安装（expectedRev 未给）不受影响
  const fresh = await store.install(pkgInput('local-ghost', { tag: 'a' }));
  assert.equal(fresh.ok, true);
  assert.equal(store.view().packages.length, 1);
});

test('store: 全新包带 replaceApproved:true 与 expectedRev:0 正常安装；仅 expectedRev > 0 目标被删或包已存在时才报 conflict（J-R2F-01）', async (t) => {
  const root = makeTmp(t);
  const store = pet.createPetStore({ root });
  const fresh = await store.install(pkgInput('local-new-zero', { tag: 'a', replaceApproved: true, expectedRev: 0 }));
  assert.equal(fresh.ok, true);
  assert.equal(fresh.replaced, false);
  assert.equal(fresh.package.key, 'local-new-zero');
  // 目标已存在（rev=1）时仍带 expectedRev:0（resolve 后被别的窗口装上）→ 仍须 conflict 防 ABA
  assert.equal(await codeOf(store.install(pkgInput('local-new-zero', { tag: 'b', replaceApproved: true, expectedRev: 0 }))), 'conflict');
  assert.deepEqual(store.readAsset('local-new-zero').bytes, atlasBuf('a'));
});

test('store: remove 的 not_found / conflict / 成功；enabledCustomIds 联动剔除', async (t) => {
  const root = makeTmp(t);
  const store = pet.createPetStore({ root });
  const config = pet.createPetConfig({ root });
  const installed = await store.install(pkgInput('local-pika'));
  await config.set(0, { enabledCustomIds: ['local-pika', 'local-b'] });
  assert.equal(await codeOf(store.remove('local-none', installed.revision)), 'not_found');
  assert.equal(await codeOf(store.remove('local-pika', installed.revision + 5)), 'conflict');
  const r = await store.remove('local-pika', installed.revision);
  assert.equal(r.ok, true);
  assert.equal(r.revision, installed.revision + 1);
  assert.equal(store.readAsset('local-pika'), null);
  assert.ok(!fs.existsSync(path.join(root, 'packages', 'local-pika')), '目标包目录已删');
  assert.ok(fs.existsSync(path.join(root, 'packages', 'local-other') ) === false, '绝不动别的键');
  const cfg = config.get();
  assert.deepEqual(cfg.config.enabledCustomIds, ['local-b'], '§5：移除包同步剔除 enabledCustomIds');
  assert.equal(cfg.revision, 2, '剔除 bump config revision（set=1 → prune=2）');
});

test('store: remove 核对库 revision 而非包 rev（装两只后移除第一只成功，传错库 revision 仍 conflict）', async (t) => {
  const root = makeTmp(t);
  const store = pet.createPetStore({ root });
  const first = await store.install(pkgInput('local-first', { tag: 'a' }));
  const second = await store.install(pkgInput('local-second', { tag: 'b' }));
  const v = store.view();
  assert.equal(first.package.rev, 1);
  assert.equal(second.package.rev, 2);
  assert.equal(v.revision, 2, '两只入库后库 revision 推进到 2，第一只包 rev 仍为 1');
  // 传第一只包自身的 rev（1）不等于库 revision（2）→ conflict
  assert.equal(await codeOf(store.remove('local-first', first.package.rev)), 'conflict');
  // 传当前库 revision（2）移除第一只 → 成功，且第二只不受影响
  const removed = await store.remove('local-first', v.revision);
  assert.equal(removed.ok, true);
  assert.equal(removed.revision, 3);
  const after = store.view();
  assert.equal(after.revision, 3);
  assert.deepEqual(after.packages.map((p) => p.key), ['local-second']);
  assert.equal(store.readAsset('local-first'), null);
  assert.deepEqual(store.readAsset('local-second').bytes, atlasBuf('b'));
  // 传过期库 revision（2）移除第二只 → conflict；传最新库 revision（3）→ 成功
  assert.equal(await codeOf(store.remove('local-second', v.revision)), 'conflict');
  const removed2 = await store.remove('local-second', after.revision);
  assert.equal(removed2.ok, true);
  assert.equal(removed2.revision, 4);
  assert.deepEqual(store.view().packages, []);
});

test('store: 两路并发 install 串行化，revision 单调、index 一致', async (t) => {
  const root = makeTmp(t);
  const store = pet.createPetStore({ root });
  const [a, b] = await Promise.all([
    store.install(pkgInput('local-a', { tag: 'a' })),
    store.install(pkgInput('local-b', { tag: 'b' })),
  ]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(Math.abs(a.revision - b.revision), 1, '相邻 revision');
  const v = store.view();
  assert.equal(v.packages.length, 2);
  assert.equal(v.revision, 2);
  assert.equal(v.totalBytes, (manifestBuf('a').length + atlasBuf('a').length) + (manifestBuf('b').length + atlasBuf('b').length));
});

test('store: 锁被死进程持有 -> pid 判据接管；活锁 30s 内 busy', async (t) => {
  const root = makeTmp(t);
  const store = pet.createPetStore({ root });
  const lockPath = path.join(root, 'index.json.lock');
  // 死主锁：写一个不存在的 pid + 老时间 -> install 应接管成功
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 2149999901, ts: 1, ns: 'pet-store' }));
  const past = new Date(Date.now() - 60000);
  fs.utimesSync(lockPath, past, past);
  const r = await store.install(pkgInput('local-a'));
  assert.equal(r.ok, true);
  assert.equal(fs.existsSync(lockPath), false, '用后锁已释放');
  // 活主锁（本进程 pid + 新鲜）-> 有界等待后 busy
  fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, ts: Date.now(), ns: 'pet-store' }));
  const t0 = Date.now();
  assert.equal(await codeOf(store.install(pkgInput('local-b'))), 'busy');
  assert.ok(Date.now() - t0 >= 3900, '有界等待 ≈4s 才放弃');
  fs.unlinkSync(lockPath);
});

test('store: caps（包数/总量）与冻结常量', async (t) => {
  assert.deepEqual(pet.PET_STORE_CAPS, { maxVisible: 16, maxPackages: 50, maxTotalBytes: 134217728 });   // v557 起上限 16
  const root = makeTmp(t);
  const pet2 = loadPetLibrary({ slices: SLICES });   // 独立模块实例：可改 caps 测 limit 语义
  pet2.PET_STORE_CAPS.maxPackages = 2;
  pet2.PET_STORE_CAPS.maxTotalBytes = 2 * (manifestBuf('a').length + atlasBuf('a').length) + 1;
  const store = pet2.createPetStore({ root });
  await store.install(pkgInput('local-a', { tag: 'a' }));
  await store.install(pkgInput('local-b', { tag: 'b' }));
  assert.equal(await codeOf(store.install(pkgInput('local-c', { tag: 'c' }))), 'limit', '第 3 个包超 maxPackages');
  assert.equal(await codeOf(store.install(pkgInput('local-a', { tag: 'big', atlasBytes: Buffer.alloc(64), replaceApproved: true, expectedRev: 1 }))), 'limit', '替换后总量超 maxTotalBytes');
  const v = store.view();
  assert.equal(v.packages.length, 2, '被拒的包不得出现在 index');
});

test('store: index 损坏 fail-closed（corrupt，不重建）；未来 schema = unsupported-schema', async (t) => {
  const root = makeTmp(t);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'index.json'), '{not json');
  const store = pet.createPetStore({ root });
  assert.equal(store.view().state, 'corrupt');
  assert.equal(await codeOf(store.install(pkgInput('local-a'))), 'corrupt');
  assert.equal(fs.readFileSync(path.join(root, 'index.json'), 'utf8'), '{not json', '原字节保留');
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({ schemaVersion: 2, revision: 1, packages: [] }));
  assert.equal(store.view().state, 'unsupported-schema');
  assert.equal(await codeOf(store.remove('local-a', 1)), 'unsupported_schema');
});

test('store: 崩溃恢复四切点（stage 前/后、index 提交前后）+ 幂等', async (t) => {
  const root = makeTmp(t);
  const store = pet.createPetStore({ root });
  await store.install(pkgInput('local-a', { tag: 'a' }));
  const cut = new Date(Date.now() - 40 * 60 * 1000);   // 40 分钟前 = 超过 30min GC 线

  // 切点1/2：崩溃留下的 stage（带 owner 超龄 -> 清；新鲜 -> 留；无 owner -> 留）
  const staleStage = path.join(root, 'tmp', 'stage-999-abc');
  fs.mkdirSync(staleStage, { recursive: true });
  fs.writeFileSync(path.join(staleStage, '.owner'), JSON.stringify({ pid: 999, ts: 1, ns: 'pet-store' }));
  fs.writeFileSync(path.join(staleStage, 'spritesheet.webp'), 'partial');
  fs.utimesSync(staleStage, cut, cut);
  const freshStage = path.join(root, 'tmp', 'stage-998-def');
  fs.mkdirSync(freshStage, { recursive: true });
  fs.writeFileSync(path.join(freshStage, '.owner'), JSON.stringify({ pid: 998, ts: 2, ns: 'pet-store' }));
  const noOwner = path.join(root, 'tmp', 'stage-997-xyz');
  fs.mkdirSync(noOwner, { recursive: true });
  fs.utimesSync(noOwner, cut, cut);
  // 陌生目录不得碰
  const stranger = path.join(root, 'tmp', 'other-tool-dir');
  fs.mkdirSync(stranger, { recursive: true });
  fs.utimesSync(stranger, cut, cut);
  // 切点3：rename 进 packages 后 index 提交前的孤儿 gen（超龄 -> 清；新鲜 -> 留）
  const orphanOld = path.join(root, 'packages', 'local-a', 'gen-77');
  fs.mkdirSync(orphanOld, { recursive: true });
  fs.writeFileSync(path.join(orphanOld, 'x'), 'orphan');
  fs.utimesSync(orphanOld, cut, cut);
  const orphanFresh = path.join(root, 'packages', 'local-a', 'gen-88');
  fs.mkdirSync(orphanFresh, { recursive: true });
  // index tmp 残留（超龄 -> 清）
  const staleTmp = path.join(root, 'index.json.tmp.999.1');
  fs.writeFileSync(staleTmp, 'junk');
  fs.utimesSync(staleTmp, cut, cut);

  await store.recover();
  await store.recover();   // 幂等
  assert.ok(!fs.existsSync(staleStage), '超龄 owner stage 已清');
  assert.ok(fs.existsSync(freshStage), '新鲜 stage 保留');
  assert.ok(fs.existsSync(noOwner), '无 owner 的 stage 绝不清（不确定则保留）');
  assert.ok(fs.existsSync(stranger), '陌生目录绝不碰');
  assert.ok(!fs.existsSync(orphanOld), 'index 无引用且超龄的 gen 已清');
  assert.ok(fs.existsSync(orphanFresh), '新鲜孤儿 gen 保留');
  assert.ok(!fs.existsSync(staleTmp), '超龄 index tmp 已清');
  const v = store.view();
  assert.equal(v.packages.length, 1, '被引用的包不受恢复影响');
  const asset = store.readAsset('local-a');
  assert.deepEqual(asset.bytes, atlasBuf('a'));
});

test('store: install 的 EPERM 重试（Windows rename 被瞬时占用）', async (t) => {
  const root = makeTmp(t);
  let renameCalls = 0;
  const stubFs = Object.assign({}, fs, {
    renameSync(from, to, ...rest) {
      // 只在「index.json 的原子替换」这一处注入一次 EPERM（gen 目录 rename 是唯一目标，不重试）
      if (String(to).endsWith('index.json') && ++renameCalls === 1) {
        const e = new Error('temporarily unavailable'); e.code = 'EPERM'; throw e;
      }
      return fs.renameSync(from, to, ...rest);
    },
  });
  const store = pet.createPetStore({ root, fs: stubFs });
  const r = await store.install(pkgInput('local-a'));
  assert.equal(r.ok, true);
  assert.ok(renameCalls >= 2, 'EPERM 后有界重试成功');
  assert.equal(store.view().packages.length, 1);
  assert.equal(fs.readdirSync(root).filter((n) => n.indexOf('.tmp.') >= 0).length, 0, '无 tmp 残留');
});

test('store: signal 中止 -> cancelled 且不留临时目录（事前 + 写图中止）', async (t) => {
  const root = makeTmp(t);
  const store = pet.createPetStore({ root });
  const pre = new AbortController();
  pre.abort();
  assert.equal(await codeOf(store.install(pkgInput('local-a', { signal: pre.signal }))), 'cancelled');
  // 写图中止：写图集时触发 abort，落盘检查后抛 cancelled，finally 清 stage
  const mid = new AbortController();
  let aborted = false;
  const stubFs = Object.assign({}, fs, {
    writeFileSync(p, ...rest) {
      if (typeof p === 'string' && p.indexOf('spritesheet.webp') >= 0 && !aborted) {
        aborted = true;
        mid.abort();
      }
      return fs.writeFileSync(p, ...rest);
    },
  });
  const store2 = pet.createPetStore({ root, fs: stubFs });
  assert.equal(await codeOf(store2.install(pkgInput('local-b', { signal: mid.signal }))), 'cancelled');
  assert.ok(!fs.existsSync(path.join(root, 'tmp')) || fs.readdirSync(path.join(root, 'tmp')).length === 0, '不留临时目录');
  assert.equal(store.view().packages.length, 0, '中止的包不得入库');
});

test('store: 大小写折叠键等价由 isPetKey/petKeyOf 决定；键不合法 invalid', async (t) => {
  const root = makeTmp(t);
  const store = pet.createPetStore({ root });
  assert.equal(pet.petKeyOf('awesome-codex-pet', 'PikA--Author'), pet.petKeyOf('awesome-codex-pet', 'pika--author'));
  assert.equal(await codeOf(store.install(pkgInput('../evil'))), 'invalid');
  assert.equal(await codeOf(store.install(pkgInput('ACP-Evil'))), 'invalid');
  assert.equal(await codeOf(store.remove('not-a-key', 1)), 'invalid');
  const r = await store.install(pkgInput('local-pika', { tag: 'a' }));
  assert.equal(r.package.key, 'local-pika');
});

test('store: 默认库根定位（env 覆盖与 ~ 展开），测试全程不触真实 ~/.zcode', () => {
  assert.equal(
    pet.petStoreDefaultRoot({ ZUSAGE_PETS_DIR: '/iso/pets', ZCODE_DESKTOP_HOME_DIR: '/home/t' }),
    path.resolve('/iso/pets'),
  );
  assert.equal(
    pet.petStoreDefaultRoot({ ZCODE_DESKTOP_HOME_DIR: '/home/t' }),
    path.join('/home/t', '.zcode', 'zusage-pets'),
  );
  assert.equal(
    pet.petStoreDefaultRoot({ ZCODE_DESKTOP_HOME_DIR: '/home/t', ZUSAGE_PETS_DIR: '~/pets' }),
    path.join('/home/t', 'pets'),
  );
});

/* 第一轮审查 J-R1-MAIN-05 的回归：崩溃留下的空 / 截断锁文件 */
test('store: empty or truncated lock file is taken over only once it is older than the stale threshold', async (t) => {
  const root = makeTmp(t);
  const store = pet.createPetStore({ root });
  const lockPath = path.join(root, 'index.json.lock');
  const old = new Date(Date.now() - 60000);
  for (const body of ['', '{"pid":123', 'not json at all']) {
    fs.writeFileSync(lockPath, body);
    fs.utimesSync(lockPath, old, old);
    const r = await store.install(pkgInput('local-' + body.length + Date.now()));
    assert.equal(r.ok, true, 'stale unreadable lock is taken over: ' + JSON.stringify(body));
    assert.equal(fs.existsSync(lockPath), false, 'lock released after use');
  }
  // 新鲜的空锁（在途持有者刚 openSync(wx)、还没写完）不能被抢：有界等待后 busy
  fs.writeFileSync(lockPath, '');
  assert.equal(await codeOf(store.install(pkgInput('local-fresh'))), 'busy');
  fs.unlinkSync(lockPath);
});

test('store: index 包条目逐字段校验——gen=0、小数/负数 rev、负数或小数 bytes 任一不合法即 corrupt；rev=0、bytes=0 是合法边界', (t) => {
  const root = makeTmp(t);
  const entry = { key: 'local-a', rev: 0, gen: 1, manifest: { sha256: 'a'.repeat(64), bytes: 0 }, atlas: { sha256: 'b'.repeat(64), bytes: 0 } };
  const write = (pkg) => fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({ schemaVersion: 1, revision: 1, packages: [pkg] }));
  write(entry);
  assert.equal(pet.createPetStore({ root }).view().state, 'ok', 'rev=0、gen=1、bytes=0 合法');
  const bad = [
    [{ gen: 0 }, 'gen=0'], [{ gen: 2.5 }, 'gen 小数'], [{ gen: -1 }, 'gen 负数'],
    [{ rev: -1 }, 'rev 负数'], [{ rev: 0.5 }, 'rev 小数'],
    [{ manifest: { sha256: 'a'.repeat(64), bytes: -1 } }, 'manifest.bytes 负数'], [{ manifest: { sha256: 'a'.repeat(64), bytes: 1.5 } }, 'manifest.bytes 小数'],
    [{ atlas: { sha256: 'b'.repeat(64), bytes: -1 } }, 'atlas.bytes 负数'], [{ atlas: { sha256: 'b'.repeat(64), bytes: Number.MAX_SAFE_INTEGER + 2 } }, 'atlas.bytes 超出安全整数'],
  ];
  for (const [over, label] of bad) {
    write(Object.assign({}, entry, over));
    assert.equal(pet.createPetStore({ root }).view().state, 'corrupt', label);
  }
});

test('store: recover 清理超龄的 index.json.tmp.* 与 index.json.lock.tmp.*；新鲜的不动', async (t) => {
  const root = makeTmp(t);
  const store = pet.createPetStore({ root });
  assert.equal((await store.install(pkgInput('local-a'))).ok, true);
  const cut = new Date(Date.now() - 3600000);
  const staleIdx = path.join(root, 'index.json.tmp.999.1');
  const staleLock = path.join(root, 'index.json.lock.tmp.999.1');
  const freshLock = path.join(root, 'index.json.lock.tmp.999.2');
  fs.writeFileSync(staleIdx, 'junk'); fs.utimesSync(staleIdx, cut, cut);
  fs.writeFileSync(staleLock, 'junk'); fs.utimesSync(staleLock, cut, cut);
  fs.writeFileSync(freshLock, 'junk');
  await store.recover();
  assert.equal(fs.existsSync(staleIdx), false, '超龄 index tmp 已清');
  assert.equal(fs.existsSync(staleLock), false, '超龄的锁接管 tmp 已清');
  assert.equal(fs.existsSync(freshLock), true, '新鲜的锁接管 tmp 保留（可能是别的进程在途）');
});
