'use strict';
/* pet-anim-ext.test.cjs（H）——受信动画扩展校验器/加载器/分发器：
 * 合法夹具通过；重复键、未知 actionId、越界格、时长越界、>32 帧、预算超限、恶意路径、
 * JS/SVG/外链、原型污染键、schemaVersion、sidecar 哈希、同键换包 → 全部拒绝。
 * 规格 smart-pet-animations.md（git 历史） §2；加载走 tests/helpers/pet_load.cjs 分片子集。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { loadPetLibrary } = require('./helpers/pet_load.cjs');

const pet = loadPetLibrary({ slices: ['00-parse.cjs', '14-anim-ext.cjs'] });
const shaHex = (s) => crypto.createHash('sha256').update(s).digest('hex');

const PKG_SHA = shaHex('pkg-bytes');
const ATLAS_SHA = shaHex('atlas-bytes');
const MANIFEST = { petKey: 'local-anim-qa', packageSha256: PKG_SHA };

function goodSidecar(overrides) {
  const actions = {
    'doze-in': { frames: [[0, 0, 120], [0, 1, 160]] },
    'doze-loop-a': { frames: [[1, 0, 640]] },
    'doze-loop-b': { frames: [[1, 1, 640]] },
    'doze-out': { frames: [[2, 0, 180]] },
    'work-think': { frames: [[2, 1, 300]] },
    'work-type': { frames: [[3, 0, 200]] },
    'work-build': { frames: [[3, 1, 200]] },
    'work-compact': { frames: [[0, 0, 220], [2, 1, 220]] },
    'work-crew': { frames: [[3, 0, 240]] },
    'work-result': { frames: [[1, 0, 260]] },
    'work-wait': { frames: [[2, 0, 300]] },
    'work-win': { frames: [[0, 1, 280]] },
    'work-lose': { frames: [[1, 1, 280]] },
    'bag-full': { frames: [[0, 0, 400]] },
    'bag-ring': { frames: [[0, 1, 400]] },
    'bag-ok': { frames: [[1, 0, 400]] },
    'bag-frown': { frames: [[1, 1, 400]] },
    'bag-hollow': { frames: [[2, 0, 400]] },
    'bag-gone': { frames: [[2, 1, 400]] }
  };
  const base = {
    schemaVersion: 1,
    petKey: 'local-anim-qa',
    requirePackage: { sha256: PKG_SHA },
    atlas: { path: 'anim-atlas.png', sha256: ATLAS_SHA, width: 768, height: 832, cellWidth: 192, cellHeight: 208, cols: 4, rows: 4 },
    actions,
    animations: {
      sleep: [{ id: 'crouch', start: ['doze-in'], loop: ['doze-loop-a', 'doze-loop-b'], end: ['doze-out'] }],
      balance: ['bag-full', 'bag-ring', 'bag-ok', 'bag-frown', 'bag-hollow', 'bag-gone'],
      events: {
        thinking: 'work-think', typing: 'work-type', building: 'work-build', compacting: 'work-compact',
        subagent: 'work-crew', result: 'work-result', waiting: 'work-wait', success: 'work-win', error: 'work-lose'
      }
    }
  };
  return deepMerge(base, overrides || {});
}

function deepMerge(base, patch) {
  const out = JSON.parse(JSON.stringify(base));
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      out[k] = deepMerge(out[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

const clone = (o) => JSON.parse(JSON.stringify(o));

test('valid fixture passes validation and load', () => {
  const obj = goodSidecar();
  const v = pet.petAnimExtValidate(obj, MANIFEST);
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.ext.petKey, 'local-anim-qa');
  assert.ok(Array.isArray(v.ext.actionsList) && v.ext.actionsList.length === 19, 'action id list derived');
  const raw = JSON.stringify(obj);
  const l = pet.petAnimExtLoad(raw, { ...MANIFEST, sidecarSha256: shaHex(raw) });
  assert.equal(l.ok, true, JSON.stringify(l));
  assert.deepEqual(l.ext.sleepSets, ['crouch']);
});

test('rejections: schema version, pet key, unknown keys, proto keys', () => {
  let v = pet.petAnimExtValidate(goodSidecar({ schemaVersion: 2 }), MANIFEST);
  assert.equal(v.ok, false);
  assert.equal(v.error, 'anim_schema_version');
  v = pet.petAnimExtValidate(goodSidecar({ petKey: 'Bad Key!' }), MANIFEST);
  assert.equal(v.error, 'anim_bad_pet_key');
  v = pet.petAnimExtValidate(goodSidecar({ evilExtra: {} }), MANIFEST);
  assert.equal(v.error, 'anim_unknown_key');
  const polluted = goodSidecar();
  Object.defineProperty(polluted, '__proto__', { value: { x: 1 }, enumerable: true, configurable: true });
  v = pet.petAnimExtValidate(polluted, MANIFEST);
  assert.equal(v.ok, false);
  assert.equal(v.error, 'anim_proto_key');
  v = pet.petAnimExtValidate(goodSidecar({ atlas: { path: 'a.png', sha256: ATLAS_SHA, width: 768, height: 832, cellWidth: 192, cellHeight: 208, cols: 4, rows: 4, sneaky: 1 } }), MANIFEST);
  assert.equal(v.error, 'anim_unknown_key', 'deep unknown key rejected');
});

test('rejections: package binding (same key, swapped package)', () => {
  const v = pet.petAnimExtValidate(goodSidecar(), { petKey: 'local-anim-qa', packageSha256: shaHex('other-pkg') });
  assert.equal(v.ok, false);
  assert.equal(v.error, 'anim_package_mismatch');
  const vk = pet.petAnimExtValidate(goodSidecar(), { petKey: 'local-other', packageSha256: PKG_SHA });
  assert.equal(vk.error, 'anim_package_mismatch', 'petKey must match too');
});

test('rejections: atlas geometry, budget and asset path attacks', () => {
  const badGeom = goodSidecar({ atlas: { path: 'anim-atlas.png', sha256: ATLAS_SHA, width: 770, height: 832, cellWidth: 192, cellHeight: 208, cols: 4, rows: 4 } });
  assert.equal(pet.petAnimExtValidate(badGeom, MANIFEST).error, 'anim_bad_atlas');
  const big = goodSidecar({ atlas: { path: 'anim-atlas.png', sha256: ATLAS_SHA, width: 12288, height: 13312, cellWidth: 192, cellHeight: 208, cols: 64, rows: 64 } });
  assert.equal(pet.petAnimExtValidate(big, MANIFEST).error, 'anim_budget_exceeded');
  for (const p of ['../evil.png', 'a/b.png', './x.png', 'evil.js', 'evil.svg', 'evil.html', 'http://x/y.png', 'https://x/y.png', '.png', 'x.gif']) {
    const v = pet.petAnimExtValidate(goodSidecar({ atlas: { path: p, sha256: ATLAS_SHA, width: 768, height: 832, cellWidth: 192, cellHeight: 208, cols: 4, rows: 4 } }), MANIFEST);
    assert.equal(v.error, 'anim_bad_asset_path', 'path ' + p + ' rejected');
  }
});

test('rejections: unknown action refs, cell range, frame ms, frame counts', () => {
  const sc = goodSidecar();
  sc.animations.sleep[0].loop.push('ghost-id');
  assert.equal(pet.petAnimExtValidate(sc, MANIFEST).error, 'anim_unknown_action');
  const oob = goodSidecar({ actions: { 'way-out': { frames: [[9, 0, 100]] } } });
  assert.equal(pet.petAnimExtValidate(oob, MANIFEST).error, 'anim_cell_out_of_range');
  const oobCol = goodSidecar({ actions: { 'way-out': { frames: [[0, 4, 100]] } } });
  assert.equal(pet.petAnimExtValidate(oobCol, MANIFEST).error, 'anim_cell_out_of_range');
  for (const ms of [30, 39, 2001, 0, -5, 100.5, NaN]) {
    const v = pet.petAnimExtValidate(goodSidecar({ actions: { 'tiny-slp': { frames: [[0, 0, ms]] } } }), MANIFEST);
    assert.equal(v.error, 'anim_frame_ms', 'ms ' + ms + ' rejected');
  }
  const many = { frames: [] };
  for (let i = 0; i < 33; i++) many.frames.push([i % 4, Math.floor(i / 4) % 4, 40]);
  const v = pet.petAnimExtValidate(goodSidecar({ actions: { 'long-run': many } }), MANIFEST);
  assert.equal(v.error, 'anim_too_many_frames');
  const emptyFrames = pet.petAnimExtValidate(goodSidecar({ actions: { 'hollow': { frames: [] } } }), MANIFEST);
  assert.equal(emptyFrames.error, 'anim_bad_actions');
});

test('rejections: strict json (duplicate keys), sidecar hash pin', () => {
  const dup = '{"schemaVersion":1,"schemaVersion":2,"petKey":"local-anim-qa"}';
  const l = pet.petAnimExtLoad(dup, MANIFEST);
  assert.equal(l.ok, false);
  assert.equal(l.error, 'anim_bad_json');
  assert.match(String(l.detail), /duplicate/);
  const protoRaw = '{"schemaVersion":1,"__proto__":{},"petKey":"local-anim-qa"}';
  const lp = pet.petAnimExtLoad(protoRaw, MANIFEST);
  assert.equal(lp.ok, false);
  assert.match(String(lp.detail), /proto/);
  const raw = JSON.stringify(goodSidecar());
  const lh = pet.petAnimExtLoad(raw, { ...MANIFEST, sidecarSha256: shaHex('mismatch') });
  assert.equal(lh.ok, false);
  assert.equal(lh.error, 'anim_sidecar_hash');
});

test('rejections: sleep sets, balance arity, events shape, standard row names', () => {
  const emptyLoop = goodSidecar();
  emptyLoop.animations.sleep[0].loop = [];
  assert.equal(pet.petAnimExtValidate(emptyLoop, MANIFEST).error, 'anim_bad_sleep');
  const badSetId = goodSidecar();
  badSetId.animations.sleep[0].id = 'Crouch!';
  assert.equal(pet.petAnimExtValidate(badSetId, MANIFEST).error, 'anim_bad_sleep');
  const five = goodSidecar({ animations: { balance: ['bag-full', 'bag-ring', 'bag-ok', 'bag-frown', 'bag-hollow'] } });
  assert.equal(pet.petAnimExtValidate(five, MANIFEST).error, 'anim_bad_balance');
  const missingEvent = goodSidecar();
  delete missingEvent.animations.events.waiting;
  assert.equal(pet.petAnimExtValidate(missingEvent, MANIFEST).error, 'anim_bad_events');
  const extraEvent = goodSidecar();
  extraEvent.animations.events.mood = 'work-win';
  assert.equal(pet.petAnimExtValidate(extraEvent, MANIFEST).error, 'anim_bad_events');
  const stdRow = goodSidecar({ actions: { idle: { frames: [[0, 0, 120]] } } });
  assert.equal(pet.petAnimExtValidate(stdRow, MANIFEST).error, 'anim_bad_actions', 'standard row names refused in actions');
  const stdRef = goodSidecar();
  stdRef.animations.click = ['idle'];
  assert.equal(pet.petAnimExtValidate(stdRef, MANIFEST).error, 'anim_unknown_action', 'pools may not reference standard rows');
});

const petFull = loadPetLibrary();

test('petAnimList without the asset slice degrades to no-licensed-assets', () => {
  const r = pet.petAnimList();   // pet 只载入 00+14，无 15 内嵌字节
  assert.equal(r.ok, true);
  assert.deepEqual(r.extensions, []);
  assert.deepEqual(r.caps, { supported: false, reason: 'no-licensed-assets' });
});

test('petAnimList with the embedded extension reports the real action table', () => {
  const r = petFull.petAnimList();
  assert.equal(r.ok, true);
  assert.equal(r.caps.supported, true);
  assert.equal(r.extensions.length, 1);
  const ext = r.extensions[0];
  assert.equal(ext.petKey, 'local-glm-girl');
  assert.equal(ext.schemaVersion, 1);
  assert.ok(ext.actions.length === 23, '23 exclusive actions');
  assert.deepEqual(ext.sleepSets, ['crouch', 'prone']);
  assert.ok(ext.actionFrames && ext.actionFrames['ext-think'].length === 4, 'frames travel with the list');
  assert.match(ext.atlas.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual([ext.atlas.width, ext.atlas.height, ext.atlas.cols, ext.atlas.rows], [1536, 1872, 8, 9]);
  // 语义动作 → 扩展动作的映射表随列表下发：渲染端 extActionFor 靠它把 thinking / balance-low / sleepCrouch 翻成专属动作
  const anim = JSON.parse(JSON.stringify(ext.animations));
  assert.deepEqual(Object.keys(anim).sort(), ['balance', 'click', 'events', 'impact', 'sleep', 'whisper']);
  assert.deepEqual(anim.sleep.map((s) => s.id), ['crouch', 'prone']);
  assert.deepEqual(anim.sleep[0], { id: 'crouch', start: ['sleep-crouch-start'], loop: ['sleep-crouch-loop'], end: ['sleep-crouch-end'] });
  assert.deepEqual(anim.balance, ['bag-full', 'bag-ring', 'bag-ok', 'bag-frown', 'bag-hollow', 'bag-gone']);
  assert.equal(anim.events.thinking, 'ext-think');
  assert.equal(anim.events.error, 'ext-lose');
  assert.deepEqual(anim.click, ['ext-click']);
  // 映射只指向已下发的动作
  const flat = [].concat(...anim.sleep.map((s) => [].concat(s.start, s.loop, s.end)), anim.balance, Object.values(anim.events), anim.click, anim.impact, anim.whisper);
  for (const id of flat) assert.ok(ext.actions.includes(id), 'mapped action listed: ' + id);
  assert.equal(new Set(flat).size, 21, '21 个动作被映射引用；ext-lift / ext-dream 留给 pickAnim 直达');
});

test('embedded asset serves the atlas bytes with matching sha', () => {
  const asset = petFull.petAnimExtAsset();
  assert.ok(asset && asset.bytes.length > 10000, 'atlas bytes present');
  assert.equal(asset.petKey, 'local-glm-girl');
  assert.equal(asset.mime, 'image/webp');
  const ext = petFull.petAnimList().extensions[0];
  assert.equal(asset.sha256, ext.atlas.sha256, 'asset sha === declared atlas sha');
});

test('petAnimExtRoutePre: atlas hit streams chunks, miss falls through', () => {
  const asset = petFull.petAnimExtAsset();
  const frames = [];
  const io = {
    protocol: 1, chunkBytes: 65536,
    deliverOk: (wc, rid, msg) => { frames.push(['reply', msg]); return Promise.resolve(); },
    pushMsg: (wc, msg) => { frames.push([msg.kind, msg.seq, msg.total]); return Promise.resolve(true); }
  };
  petFull.petAnimExtSetIo(io);
  const handled = petFull.petAnimExtRoutePre('pet-lib-get-asset', { key: asset.petKey, sha256: asset.sha256, requestId: 'r-9' }, {});
  assert.equal(handled, true, 'atlas hit handled');
  assert.equal(petFull.petAnimExtRoutePre('pet-lib-get-asset', { key: 'other-key', sha256: asset.sha256, requestId: 'r-8' }, {}), false, 'key miss falls through');
  assert.equal(petFull.petAnimExtRoutePre('pet-lib-get-asset', { key: asset.petKey, sha256: 'd'.repeat(64), requestId: 'r-7' }, {}), false, 'sha mismatch falls through');
  assert.equal(petFull.petAnimExtRoutePre('pet-lib-other', { key: asset.petKey, sha256: asset.sha256 }, {}), false, 'other action falls through');
  return new Promise((resolve) => setTimeout(resolve, 10)).then(() => {
    assert.equal(frames[0][0], 'reply');
    const reply = frames[0][1];
    assert.deepEqual({ ok: reply.ok, protocol: reply.protocol, kind: reply.kind, mime: reply.mime, chunkBytes: reply.chunkBytes },
      { ok: true, protocol: 1, kind: 'atlas', mime: 'image/webp', chunkBytes: 65536 });
    assert.ok(reply.bytes === asset.bytes.length && reply.chunks === Math.ceil(asset.bytes.length / 65536));
    const chunks = frames.filter((f) => f[0] === 'chunk');
    assert.equal(chunks.length, reply.chunks, 'chunk count matches');
    assert.deepEqual(chunks.map((c) => c[1]), chunks.map((c, i) => i), 'chunk seq in order');
    assert.equal(frames[frames.length - 1][0], 'chunk-end', 'ends with chunk-end');
    petFull.petAnimExtSetIo(null);
    assert.equal(petFull.petAnimExtRoutePre('pet-lib-get-asset', { key: asset.petKey, sha256: asset.sha256 }, {}), false, 'no io -> falls through');
  });
});

test('real embedded sidecar re-validates and rejects same-key package swap', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(require('node:path').join(__dirname, '..', 'src', 'pet', '15-anim-ext-asset.cjs'), 'utf8');
  const scRaw = src.match(/const PET_ANIM_EXT_SIDECAR_JSON =\n  "((?:[^"\\]|\\.)*)"/s)[1].replace(/\\"/g, '"');
  const pkgSha = src.match(/const PET_ANIM_EXT_PACKAGE_SHA256 = "([0-9a-f]{64})"/)[1];
  const scSha = src.match(/const PET_ANIM_EXT_SIDECAR_SHA256 = "([0-9a-f]{64})"/)[1];
  const l = pet.petAnimExtLoad(scRaw, { petKey: 'local-glm-girl', packageSha256: pkgSha, sidecarSha256: scSha });
  assert.equal(l.ok, true, JSON.stringify(l));
  // 同键换包：包指纹变了 → 拒绝套用旧扩展
  const swap = pet.petAnimExtLoad(scRaw, { petKey: 'local-glm-girl', packageSha256: 'e'.repeat(64), sidecarSha256: scSha });
  assert.equal(swap.ok, false);
  assert.equal(swap.error, 'anim_package_mismatch');
});

test('petAnimExtHandle: whitelist shape and protocol fields', () => {
  const okReply = pet.petAnimExtHandle({ action: 'pet-lib-anim-list', requestId: 'r-1' });
  assert.equal(okReply.ok, true);
  assert.equal(okReply.protocol, 1);
  assert.deepEqual(okReply.extensions, []);
  assert.deepEqual(okReply.caps, { supported: false, reason: 'no-licensed-assets' });
  const extra = pet.petAnimExtHandle({ action: 'pet-lib-anim-list', requestId: 'r-2', sneaky: 1 });
  assert.deepEqual({ ok: extra.ok, error: extra.error }, { ok: false, error: 'invalid' });
  const unknown = pet.petAnimExtHandle({ action: 'pet-lib-anim-other', requestId: 'r-3' });
  assert.deepEqual({ ok: unknown.ok, kind: unknown.kind, error: unknown.error }, { ok: false, kind: 'unsupported', error: 'unsupported' });
  assert.deepEqual(pet.PET_ANIM_REQ_KEYS, { 'pet-lib-anim-list': ['action', 'requestId'] });
  assert.deepEqual(pet.PET_ANIM_ACTIONS, ['pet-lib-anim-list']);
});

test('petAnimExtDisposeAll is a safe no-op placeholder', () => {
  assert.doesNotThrow(() => pet.petAnimExtDisposeAll());
});

/* 集成期补锁（主 Agent）：io 装配在 createPetLibrary 工厂内（roles/H-integration.md §1.3）。G 的分发器只挂了
 * petAnimExtRoutePre 钩子、没人装配 io 时 RoutePre 恒 false——扩展图集永远取不到、渲染端静默降级为「不支持」。 */
test('integration: createPetLibraryDefault wires the stream io itself — public handle streams the embedded atlas and lists the real extension', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const full = loadPetLibrary();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-anim-io-'));
  const replies = [], pushes = [];
  const wc = { id: 1 };
  const lib = full.createPetLibraryDefault({
    root, builtinSeed: false,
    push: (w, msg) => { pushes.push(msg); return Promise.resolve(true); },
    deliver: (w, rid, res) => { replies.push({ rid, res }); return Promise.resolve(true); },
    broadcast: null, log: function () { }, deps: {},
  });
  const asset = full.petAnimExtAsset();
  lib.handle({ action: 'pet-lib-get-asset', requestId: 'a1', key: asset.petKey, sha256: asset.sha256 }, wc);
  lib.handle({ action: 'pet-lib-anim-list', requestId: 'a2' }, wc);
  lib.handle({ action: 'pet-lib-get-asset', requestId: 'a3', key: 'other-key', sha256: 'a'.repeat(64) }, wc);
  return new Promise((r) => setTimeout(r, 30)).then(() => {
    try {
      const reply = replies.find((x) => x.rid === 'a1');
      assert.ok(reply && reply.res.ok === true && reply.res.kind === 'atlas', '扩展图集命中前置路由');
      assert.deepEqual([reply.res.protocol, reply.res.mime, reply.res.chunkBytes, reply.res.bytes, reply.res.sha256],
        [1, 'image/webp', 262144, asset.bytes.length, asset.sha256], '回执形状与 handleGetAsset 同构，分块 = PET_LIB_CHUNK_BYTES');
      const chunks = pushes.filter((m) => m.kind === 'chunk');
      assert.equal(chunks.length, reply.res.chunks, 'chunk 数与回执一致');
      assert.deepEqual(chunks.map((c) => c.seq), chunks.map((c, i) => i), 'chunk seq 有序');
      assert.equal(pushes[pushes.length - 1].kind, 'chunk-end', '以 chunk-end 收尾');
      const list = replies.find((x) => x.rid === 'a2');
      assert.equal(list.res.ok, true, 'anim-list 经 G 分发器路由');
      const ext = list.res.extensions.find((e) => e.petKey === asset.petKey);
      assert.ok(ext && ext.atlas && ext.atlas.sha256 === asset.sha256, '返回真实扩展：atlas 哈希与内嵌图集一致');
      assert.equal(ext.actions.length, 23, '23 个专属动作');
      assert.ok(ext.actionFrames && typeof ext.actionFrames === 'object' && ext.actionFrames[ext.actions[0]], '逐动作帧表随列表下发');
      assert.ok(ext.animations && ext.animations.events && ext.animations.events.thinking === 'ext-think', '语义→专属动作映射表随公共入口的列表下发');
      const miss = replies.find((x) => x.rid === 'a3');
      assert.ok(miss && miss.res.ok === false, '未命中落回原 get-asset 流程（既有错误回执），不被前置路由吞掉');
      assert.equal(pushes.filter((m) => m.kind === 'chunk' && m.key === 'other-key').length, 0);
      lib.disposeAll();
    } finally { try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { } }
  });
});
