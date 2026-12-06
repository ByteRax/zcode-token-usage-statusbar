'use strict';
/* overlay-pet-anim-core.test.cjs（H）—— zuPetAnim 动作 ID 全集/分类、能力表、resolve fallback、
 * sleepPose 三套×三段、与原生绘制层（05-pixel-mascot BuildLayers/Draw）的对接。
 * 规格 smart-pet-animations.md（git 历史）；加载走 tests/helpers/overlay-extract.cjs 分片读取。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

function loadCtx(extraParts) {
  const ctx = vm.createContext({});
  vm.runInContext(readOverlayPart('05-pet-anim-core.js'), ctx, { filename: '05-pet-anim-core.js' });
  if (extraParts) {
    for (const part of extraParts) {
      vm.runInContext(readOverlayPart(part), ctx, { filename: part });
    }
  }
  return ctx;
}

const NATIVE_KINDS = ['native:g', 'native:c', 'native:k', 'native:d', 'native:w', 'native:m0', 'native:m1', 'native:m2'];

test('ids cover every data-pose button in the mascot settings preview', () => {
  const ctx = loadCtx();
  const ids = [...ctx.zuPetAnim.ids];
  assert.ok(ids.length >= 40, 'anim id universe is non-trivial');
  const dom = readOverlayPart('06-instance-dom-and-styles.js');
  const poses = [...dom.matchAll(/data-pose="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(poses.length >= 29, 'fixture extraction sanity');
  for (const pose of poses) {
    assert.ok(ids.indexOf(pose) >= 0, 'data-pose ' + pose + ' reachable via zuPetAnim.ids');
  }
  // 工作相位/标准行/余额/一次性/新睡姿全部在册
  for (const id of ['subagent', 'result', 'waiting', 'success', 'review', 'failed', 'running', 'interrupted',
    'balance-full', 'balance-glow', 'balance-ok', 'balance-worry', 'balance-low', 'balance-empty',
    'click', 'impact', 'whisper', 'dream', 'weather',
    'sleepCrouchStart', 'sleepCrouch', 'sleepCrouchEnd', 'sleepProneStart', 'sleepProne', 'sleepProneEnd']) {
    assert.ok(ids.indexOf(id) >= 0, id + ' in ids');
  }
});

test('names: every anim id has a zh/en display name; unknown ids come back as-is (spec §9)', () => {
  const ctx = loadCtx();
  const names = ctx.ZU_PET_ANIM_NAMES;
  assert.equal(Object.keys(names).length, [...ctx.zuPetAnim.ids].length, '名表恰好覆盖全集（无多余、无遗漏）');
  for (const id of ctx.zuPetAnim.ids) {
    const n = names[id];
    assert.ok(n && typeof n.zh === 'string' && n.zh.trim() && typeof n.en === 'string' && n.en.trim(), id + ' 有中英名');
    assert.equal(ctx.zuPetAnim.name(id, false), n.zh, id + ' 中文界面取 zh');
    assert.equal(ctx.zuPetAnim.name(id, true), n.en, id + ' 英文界面取 en');
  }
  assert.equal(ctx.zuPetAnim.name('not-an-anim', false), 'not-an-anim', '未知 id 原样返回');
  assert.equal(ctx.zuPetAnim.name('not-an-anim', true), 'not-an-anim', '未知 id 原样返回（英文界面）');
  assert.equal(ctx.zuPetAnim.name('', false), '', '空 id 原样返回');
  assert.equal(ctx.zuPetAnim.name('constructor', true), 'constructor', '原型键不当成名表项');
  assert.equal(ctx.zuPetAnim.name(null, false), null, '非字符串原样返回');
});

test('names match the literal labels of the mascot settings preview buttons (no drift, spec §9)', () => {
  const ctx = loadCtx();
  const dom = readOverlayPart('06-instance-dom-and-styles.js');
  const pairs = [...dom.matchAll(/data-pose="([^"]+)"[^>]*>[^<]*?L\("([^"]+)", "([^"]+)"\)/g)];
  assert.ok(pairs.length >= 29, 'fixture extraction sanity');
  for (const [, pose, zh, en] of pairs) {
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.ZU_PET_ANIM_NAMES[pose])), { zh, en }, '预览按钮 ' + pose + ' 与名表同文案');
  }
});

test('categories partition ids exactly', () => {
  const ctx = loadCtx();
  const cats = { ...ctx.zuPetAnim.categories };
  for (const key of ['dailyLife', 'work', 'balance', 'interact', 'sleep', 'exclusive']) {
    assert.ok(Array.isArray(cats[key]) && cats[key].length > 0, 'category ' + key + ' present');
  }
  const union = [...new Set([].concat(...Object.values(cats)))].sort();
  assert.deepEqual(union, [...ctx.zuPetAnim.ids].sort(), 'union of categories === ids');
});

test('resolve maps native pets to native poses without degradation', () => {
  const ctx = loadCtx();
  const nativeWork = { thinking: 'thinking', typing: 'typing', building: 'building', compacting: 'compacting', subagent: 'building', result: 'idle', waiting: 'idle', success: 'happy', error: 'error', interrupted: 'idle' };
  for (const petKey of NATIVE_KINDS) {
    for (const [animId, pose] of Object.entries(nativeWork)) {
      const r = ctx.zuPetAnim.resolve('native', petKey, animId, null);
      assert.equal(r.type, 'native', petKey + ' ' + animId + ' type');
      assert.equal(r.pose, pose, petKey + ' ' + animId + ' pose');
      assert.equal(r.degraded, false, petKey + ' ' + animId + ' not degraded');
      assert.ok(!r.note, petKey + ' ' + animId + ' no note');
    }
  }
});

test('resolve falls back for sprite pets with bilingual non-exclusive note', () => {
  const ctx = loadCtx();
  const fallback = { thinking: 'running', typing: 'running', building: 'running', compacting: 'running', subagent: 'running', result: 'running', waiting: 'waiting', success: 'review', error: 'failed', interrupted: 'idle' };
  for (const petKind of ['sprite-v1', 'sprite-v2', 'builtin']) {
    for (const [animId, row] of Object.entries(fallback)) {
      const r = ctx.zuPetAnim.resolve(petKind, 'local-qa-pet', animId, null);
      assert.equal(r.type, 'sprite', petKind + ' ' + animId + ' type');
      assert.equal(r.row, row, petKind + ' ' + animId + ' row');
      assert.equal(r.degraded, true, petKind + ' ' + animId + ' degraded');
      assert.ok(r.note && r.note.zh && r.note.en, petKind + ' ' + animId + ' bilingual note');
    }
  }
});

test('resolve balance tiers: high waves/jumps, normal idles, low waits, empty fails once', () => {
  const ctx = loadCtx();
  const spriteMap = { 'balance-full': 'waving', 'balance-glow': 'jumping', 'balance-ok': 'idle', 'balance-worry': 'idle', 'balance-low': 'waiting', 'balance-empty': 'failed' };
  for (const [animId, row] of Object.entries(spriteMap)) {
    const r = ctx.zuPetAnim.resolve('sprite-v2', 'local-qa-pet', animId, null);
    assert.equal(r.type, 'sprite');
    assert.equal(r.row, row, animId + ' sprite row');
    assert.equal(r.degraded, true);
  }
  const nativeMap = { 'balance-full': 'idle-wave', 'balance-glow': 'leap', 'balance-ok': 'idle', 'balance-worry': 'idle', 'balance-low': 'idle', 'balance-empty': 'error' };
  for (const [animId, pose] of Object.entries(nativeMap)) {
    const r = ctx.zuPetAnim.resolve('native', 'native:g', animId, null);
    assert.equal(r.type, 'native');
    assert.equal(r.pose, pose, animId + ' native pose');
    assert.equal(r.degraded, false, animId + ' native not degraded');
  }
});

test('resolve uses trusted extension actions when caps carry them', () => {
  const ctx = loadCtx();
  const caps = { extensions: [{ petKey: 'local-qa-pet', actions: ['flutter', 'doze-crouch-loop'], sleepSets: ['crouch'] }] };
  const r = ctx.zuPetAnim.resolve('sprite-v2', 'local-qa-pet', 'flutter', caps);
  assert.deepEqual({ type: r.type, row: r.row, ext: r.ext, degraded: r.degraded }, { type: 'sprite', row: 'flutter', ext: true, degraded: false });
  // 其它宠物不套用扩展（同键绑定）
  const other = ctx.zuPetAnim.resolve('sprite-v2', 'local-other-pet', 'flutter', caps);
  assert.equal(other.degraded, true, 'extension stays bound to its petKey');
  // 无扩展的普通回退仍可用
  const plain = ctx.zuPetAnim.resolve('sprite-v2', 'local-qa-pet', 'waiting', caps);
  assert.equal(plain.row, 'waiting');
  assert.equal(plain.ext, undefined);
});

/* 智谱娘专属扩展的真实映射表（与 src/pet/15-anim-ext-asset.cjs 内嵌 sidecar 的 animations 同构；夹具取自 H 规格 §8.2）。
 * 动作 id（ext-think / bag-* / sleep-crouch-start）与语义 id（thinking / balance-low / sleepCrouchStart）不同名，
 * 映射随 pet-lib-anim-list 的 animations 下发，渲染端经 extActionFor 翻译——这层断了，23 个专属动作只剩名义可达。 */
const GLM_ACTIONS = ['bag-frown', 'bag-full', 'bag-gone', 'bag-hollow', 'bag-ok', 'bag-ring', 'ext-bump', 'ext-click', 'ext-dream', 'ext-gen',
  'ext-lift', 'ext-lose', 'ext-think', 'ext-tidy', 'ext-tool', 'ext-wait', 'ext-win', 'sleep-crouch-end', 'sleep-crouch-loop', 'sleep-crouch-start',
  'sleep-prone-end', 'sleep-prone-loop', 'sleep-prone-start'];
const GLM_ANIMATIONS = {
  sleep: [
    { id: 'crouch', start: ['sleep-crouch-start'], loop: ['sleep-crouch-loop'], end: ['sleep-crouch-end'] },
    { id: 'prone', start: ['sleep-prone-start'], loop: ['sleep-prone-loop'], end: ['sleep-prone-end'] },
  ],
  balance: ['bag-full', 'bag-ring', 'bag-ok', 'bag-frown', 'bag-hollow', 'bag-gone'],
  events: { thinking: 'ext-think', typing: 'ext-gen', building: 'ext-tool', compacting: 'ext-tidy', subagent: 'ext-tidy', result: 'ext-tidy', waiting: 'ext-wait', success: 'ext-win', error: 'ext-lose' },
  click: ['ext-click'], impact: ['ext-bump'], whisper: ['ext-think'],
};
const glmCaps = (animations) => ({ extensions: [Object.assign({ petKey: 'local-glm-girl', actions: GLM_ACTIONS, sleepSets: ['crouch', 'prone'] }, animations === undefined ? {} : { animations })] });

test('integration: resolve maps semantic ids through the extension animations table (events / balance / sleep / pools)', () => {
  const ctx = loadCtx();
  const caps = glmCaps(GLM_ANIMATIONS);
  const pick = (id, pk) => {
    const r = ctx.zuPetAnim.resolve('sprite-v2', pk || 'local-glm-girl', id, caps);
    return { type: r.type, pose: r.pose, row: r.row, ext: r.ext, degraded: r.degraded, semantic: r.semantic, prop: r.prop };
  };
  for (const [sem, act] of Object.entries(GLM_ANIMATIONS.events)) {
    assert.deepEqual(pick(sem), { type: 'sprite', pose: undefined, row: act, ext: true, degraded: false, semantic: sem, prop: undefined }, sem + ' → ' + act);
  }
  // 余额六档按档序：此前 balance-* 只能回落 idle/error 通用行
  ['balance-full', 'balance-glow', 'balance-ok', 'balance-worry', 'balance-low', 'balance-empty'].forEach((sem, i) => {
    assert.deepEqual(pick(sem), { type: 'sprite', pose: undefined, row: GLM_ANIMATIONS.balance[i], ext: true, degraded: false, semantic: sem, prop: undefined }, sem + ' → ' + GLM_ANIMATIONS.balance[i]);
  });
  // 睡姿三套三段里的 crouch/prone 两套：带 Start/End 后缀是起止段，无后缀（sleepCrouch / sleepProne）是循环段
  for (const set of ['Crouch', 'Prone']) {
    const sid = set.toLowerCase();
    assert.deepEqual(pick('sleep' + set + 'Start'), { type: 'sprite', pose: undefined, row: 'sleep-' + sid + '-start', ext: true, degraded: false, semantic: 'sleep' + set + 'Start', prop: undefined });
    assert.deepEqual(pick('sleep' + set), { type: 'sprite', pose: undefined, row: 'sleep-' + sid + '-loop', ext: true, degraded: false, semantic: 'sleep' + set, prop: undefined }, '无后缀=loop 段');
    assert.deepEqual(pick('sleep' + set + 'End'), { type: 'sprite', pose: undefined, row: 'sleep-' + sid + '-end', ext: true, degraded: false, semantic: 'sleep' + set + 'End', prop: undefined });
  }
  // 池取首个；whisper 不再回落思考泡道具
  assert.equal(pick('click').row, 'ext-click');
  assert.equal(pick('impact').row, 'ext-bump');
  assert.equal(pick('whisper').row, 'ext-think');
  // 未列入映射的语义动作仍走标准九行兜底链（不变）
  assert.deepEqual(pick('review'), { type: 'sprite', pose: undefined, row: 'review', ext: undefined, degraded: true, semantic: undefined, prop: undefined });
  assert.deepEqual(pick('happy'), { type: 'static', pose: 'idle', row: undefined, ext: undefined, degraded: true, semantic: undefined, prop: undefined }, '标准九行里没有的仍是静态 idle');
  // raw 扩展 id 直通：ext-lift / ext-dream 是 unreferenced 动作，供 pickAnim 与预览直达
  assert.equal(pick('ext-lift').row, 'ext-lift');
  assert.equal(pick('ext-dream').row, 'ext-dream');
  // 同键绑定：别的宠物套不上这套映射
  assert.equal(pick('thinking', 'local-other').ext, undefined);
  assert.equal(pick('balance-low', 'local-other').ext, undefined);
  // 能力表（菜单可用性）同步：语义 id 记为 sprite
  const support = ctx.zuPetAnim.capsFor('local-glm-girl', caps).support;
  for (const sem of ['thinking', 'success', 'error', 'balance-low', 'sleepCrouchStart', 'sleepCrouch', 'sleepCrouchEnd', 'click', 'ext-lift']) {
    assert.equal(support[sem], 'sprite', 'capsFor ' + sem);
  }
  assert.equal(ctx.zuPetAnim.capsFor('local-other', caps).support.thinking, 'sprite', '别的宠物仍是标准行');
});

test('integration: extActionFor never trusts ids outside actions and degrades on malformed animations', () => {
  const ctx = loadCtx();
  const fn = (id, caps, pk) => ctx.zuPetAnim.extActionFor(pk || 'local-glm-girl', id, caps);
  assert.equal(fn('thinking', glmCaps(GLM_ANIMATIONS)), 'ext-think');
  assert.equal(fn('sleepCrouch', glmCaps(GLM_ANIMATIONS)), 'sleep-crouch-loop');
  // animations 缺失 / 非对象 / 数组 → 只剩 raw id 直通
  for (const bad of [undefined, 'x', [], 7, null]) {
    const caps = glmCaps(bad);
    assert.equal(fn('thinking', caps), null, 'animations=' + JSON.stringify(bad));
    assert.equal(fn('sleepCrouchStart', caps), null, 'sleepCrouchStart animations=' + JSON.stringify(bad));
    assert.equal(fn('ext-lift', caps), 'ext-lift', 'raw id 直通 animations=' + JSON.stringify(bad));
  }
  // 映射到 actions 之外的 id 不采信；balance 长度不符不按序错位
  const ghost = glmCaps({ events: { thinking: 'not-installed' }, balance: ['bag-full'] });
  assert.equal(fn('thinking', ghost), null);
  assert.equal(fn('balance-empty', ghost), null);
  assert.equal(fn('balance-empty', glmCaps({ balance: GLM_ANIMATIONS.balance.slice(0, 5) })), null, '五档表不按序取');
  // 池：空池 → null；多取首
  const pool = glmCaps({ click: [], impact: ['ext-bump', 'ext-click'], whisper: 'ext-think', weather: ['ext-lift', 'ext-click'] });
  assert.equal(fn('click', pool), null);
  assert.equal(fn('impact', pool), 'ext-bump');
  assert.equal(fn('whisper', pool), null, '标量不是池：不采信');
  assert.equal(fn('weather', pool), 'ext-lift', 'weather 池取首个');
  assert.equal(fn('dream', pool), null, 'dream 不走池（sprite 仍是 Zzz 道具兜底）');
  // sleep：缺段 / 空段 / 未知套 / 套 id 非法 → null
  const sl = glmCaps({ sleep: [{ id: 'crouch', start: ['sleep-crouch-start'], loop: [] }, { id: 'prone!', start: ['sleep-prone-start'] }] });
  assert.equal(fn('sleepCrouchStart', sl), 'sleep-crouch-start');
  assert.equal(fn('sleepCrouch', sl), null);
  assert.equal(fn('sleepCrouchEnd', sl), null);
  assert.equal(fn('sleepProneStart', sl), null);
  assert.equal(fn('sleeping', sl), null, 'default 套不在扩展内');
  // 原生伙伴 / 无 caps / 无扩展 / 非字符串 → null
  assert.equal(fn('thinking', glmCaps(GLM_ANIMATIONS), 'native:g'), null);
  assert.equal(fn('thinking', null), null);
  assert.equal(fn('thinking', {}), null);
  assert.equal(fn('thinking', { extensions: [{ petKey: 'local-glm-girl', actions: [] }] }), null, '空 actions');
  assert.equal(fn(0, glmCaps(GLM_ANIMATIONS)), null);
  // C2 原约定（无 animations、姿态名/同名即动作 id）仍然成立
  const legacy = { extensions: [{ petKey: 'local-demo', actions: ['sleepCrouch', 'sleepCrouchEnd', 'wave-hello'] }] };
  assert.equal(fn('sleepCrouch', legacy, 'local-demo'), 'sleepCrouch');
  assert.equal(fn('sleepCrouchStart', legacy, 'local-demo'), null);
  assert.equal(fn('wave-hello', legacy, 'local-demo'), 'wave-hello');
});

test('resolve degrades sprite sleep to static idle + native Zzz prop', () => {
  const ctx = loadCtx();
  for (const animId of ['sleeping', 'sleepCrouch', 'sleepCrouchStart', 'sleepCrouchEnd', 'sleepProne', 'sleepProneStart', 'sleepProneEnd', 'dream']) {
    const r = ctx.zuPetAnim.resolve('sprite-v2', 'local-qa-pet', animId, null);
    assert.deepEqual({ type: r.type, pose: r.pose, prop: r.prop }, { type: 'prop', pose: 'idle', prop: 'zzz' }, animId + ' sprite sleep fallback');
    assert.equal(r.degraded, true);
  }
  // native 睡姿走原生绘制
  const n = ctx.zuPetAnim.resolve('native', 'native:g', 'sleepProne', null);
  assert.deepEqual({ type: n.type, pose: n.pose }, { type: 'native', pose: 'sleepProne' });
  // whisper/thought 用思考泡道具
  const w = ctx.zuPetAnim.resolve('sprite-v2', 'local-qa-pet', 'whisper', null);
  assert.equal(w.prop, 'thought');
});

test('resolve one-shot interactions keep native poses and degrade for sprites', () => {
  const ctx = loadCtx();
  const nativeMap = { click: 'poke-left', impact: 'squash', weather: 'idle' };
  for (const [animId, pose] of Object.entries(nativeMap)) {
    const r = ctx.zuPetAnim.resolve('native', 'native:k', animId, null);
    assert.equal(r.type, 'native');
    assert.equal(r.pose, pose, animId + ' native');
  }
  for (const animId of ['click', 'impact', 'weather']) {
    const r = ctx.zuPetAnim.resolve('sprite-v2', 'local-qa-pet', animId, null);
    assert.equal(r.type, 'static', animId + ' sprite static');
    assert.equal(r.pose, 'idle');
    assert.equal(r.degraded, true);
  }
});

test('resolve unknown ids and kinds fail closed to static idle', () => {
  const ctx = loadCtx();
  const r = ctx.zuPetAnim.resolve('sprite-v2', 'local-qa-pet', 'no-such-anim', null);
  assert.equal(r.type, 'static');
  assert.equal(r.pose, 'idle');
  assert.equal(r.degraded, true);
  const bad = ctx.zuPetAnim.resolve('sprite-v9', 'local-qa-pet', 'idle', null);
  assert.equal(bad.type, 'static');
  assert.equal(bad.degraded, true);
});

test('capsFor: native full, sprite standard rows, prop sleep, static rest', () => {
  const ctx = loadCtx();
  const nativeCaps = ctx.zuPetAnim.capsFor('native:g');
  assert.equal(nativeCaps.kind, 'native');
  assert.equal(nativeCaps.support.thinking, 'native');
  assert.equal(nativeCaps.support.sleepCrouch, 'native');
  assert.equal(nativeCaps.support.whisper, 'prop');
  assert.ok(!nativeCaps.support['no-such-id'], 'unknown id absent from support');
  const spriteCaps = ctx.zuPetAnim.capsFor('local-qa-pet');
  assert.equal(spriteCaps.kind, 'sprite');
  for (const row of ['idle', 'running', 'waving', 'jumping', 'failed', 'waiting', 'review', 'running-left', 'running-right']) {
    assert.equal(spriteCaps.support[row], 'sprite', row + ' standard sprite');
  }
  assert.equal(spriteCaps.support.sleepCrouch, 'prop', 'sprite sleep = Zzz prop');
  assert.equal(spriteCaps.support.thinking, 'sprite', 'sprite work plays the running row');
  assert.equal(spriteCaps.support.click, 'static', 'sprite one-shot = static fallback');
  assert.ok(!spriteCaps.support['no-such-id'], 'unknown id absent from support');
});

test('capsFor upgrades support when trusted extensions exist', () => {
  const ctx = loadCtx();
  const caps = { extensions: [{ petKey: 'local-qa-pet', actions: ['flutter'], sleepSets: ['crouch'] }] };
  const c = ctx.zuPetAnim.capsFor('local-qa-pet', caps);
  assert.equal(c.support.flutter, 'sprite');
  assert.equal(c.support.sleepCrouch, 'sprite', 'sleep set crouch upgrades');
  const other = ctx.zuPetAnim.capsFor('local-other', caps);
  assert.ok(!other.support.flutter, 'extension bound per petKey');
});

test('capsFor rejects malformed keys and carries V1/V2 alike (gaze is consumer-side)', () => {
  const ctx = loadCtx();
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.zuPetAnim.capsFor('not a key'))), { kind: 'none', support: {} });
  assert.equal(ctx.zuPetAnim.capsFor('acp-qa', { version: 1 }).kind, 'sprite');
  assert.equal(ctx.zuPetAnim.capsFor('acp-qa', { version: 1 }).support.waiting, 'sprite');
  assert.equal(ctx.zuPetAnim.capsFor('acp-qa', { version: 2 }).support.waiting, 'sprite');
  // 动作词表不含环视（V1 位图绝不访问 row9/10，环视资格是 adapter 消费侧概念）
  const lookIds = [...ctx.zuPetAnim.ids].filter((id) => /look16|gaze/i.test(id));
  assert.deepEqual(lookIds, []);
});

test('sleepPose maps three sets across three phases with safe fallbacks', () => {
  const ctx = loadCtx();
  assert.deepEqual(
    ['start', 'loop', 'end'].map((p) => ctx.zuPetAnim.sleepPose('default', p)),
    ['sleeping', 'sleeping', 'waking']);
  assert.deepEqual(
    ['start', 'loop', 'end'].map((p) => ctx.zuPetAnim.sleepPose('crouch', p)),
    ['sleepCrouchStart', 'sleepCrouch', 'sleepCrouchEnd']);
  assert.deepEqual(
    ['start', 'loop', 'end'].map((p) => ctx.zuPetAnim.sleepPose('prone', p)),
    ['sleepProneStart', 'sleepProne', 'sleepProneEnd']);
  assert.equal(ctx.zuPetAnim.sleepPose('bogus', 'loop'), 'sleeping', 'unknown set -> default');
  assert.equal(ctx.zuPetAnim.sleepPose('crouch', 'bogus'), 'sleepCrouch', 'unknown phase -> loop');
  assert.equal(ctx.zuPetAnim.sleepPose(null, null), 'sleeping', 'null set/phase -> default loop');
});

test('native sleep poses draw for all six species, distinct per phase and set', () => {
  const ctx = loadCtx(['05-pixel-mascot.js']);
  const kinds = ['glm', 'clawd', 'cat', 'dragon', 'whale', 'cowboy', 'shades', 'wizard', 'minicrab'];
  const isMini = (k) => ['cowboy', 'shades', 'wizard', 'minicrab'].indexOf(k) >= 0;
  const signature = (kind, pose, tick) => {
    const layers = ctx.zuMascotBuildLayers(kind, pose, tick, {});
    return layers.map((l) => l.ox + ':' + l.oy + ':' + l.rows.join('/')).join('|');
  };
  for (const kind of kinds) {
    const poses = ['sleepCrouchStart', 'sleepCrouch', 'sleepCrouchEnd', 'sleepProneStart', 'sleepProne', 'sleepProneEnd'];
    for (const pose of poses) {
      const layers = ctx.zuMascotBuildLayers(kind, pose, 0, {});
      assert.ok(layers.length > 0, kind + ' ' + pose + ' has layers');
      const drawCalls = [];
      ctx.zuMascotDraw({ fillRect: (x, y, w, h) => drawCalls.push({ x, y, w, h }) }, kind, pose, 0, {});
      assert.ok(drawCalls.length > 0, kind + ' ' + pose + ' draws pixels');
      const maxW = isMini(kind) ? 40 : 72;
      const maxH = isMini(kind) ? 36 : 56;
      for (const p of drawCalls) {
        assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.w <= maxW && p.y + p.h <= maxH, kind + ' ' + pose + ' inside canvas');
      }
    }
    // 三段可区分：start/loop/end 三签名互不相同
    for (const set of ['Crouch', 'Prone']) {
      const s0 = signature(kind, 'sleep' + set + 'Start', 0);
      const s1 = signature(kind, 'sleep' + set, 0);
      const s2 = signature(kind, 'sleep' + set + 'End', 0);
      assert.notEqual(s0, s1, kind + ' ' + set + ' start != loop');
      assert.notEqual(s1, s2, kind + ' ' + set + ' loop != end');
      assert.notEqual(s0, s2, kind + ' ' + set + ' start != end');
    }
    // crouch != prone；loop 与既有 sleeping 也可区分
    assert.notEqual(signature(kind, 'sleepCrouch', 0), signature(kind, 'sleepProne', 0), kind + ' crouch != prone');
    if (kind === 'glm' || kind === 'cat' || kind === 'dragon' || kind === 'whale') {
      assert.notEqual(signature(kind, 'sleepCrouch', 0), signature(kind, 'sleeping', 0), kind + ' crouch != sleeping');
      assert.notEqual(signature(kind, 'sleepProne', 0), signature(kind, 'sleeping', 0), kind + ' prone != sleeping');
    }
  }
});

test('sleep loop phase carries the Zzz symbol like sleeping does', () => {
  const ctx = loadCtx(['05-pixel-mascot.js']);
  for (const kind of ['glm', 'clawd', 'cowboy']) {
    for (const pose of ['sleepCrouch', 'sleepProne']) {
      const layers = ctx.zuMascotBuildLayers(kind, pose, 0, {});
      const zzz = layers.some((l) => l.rows.join('/').indexOf('k') >= 0 && (l.ox > 0));
      const sleepingLayers = ctx.zuMascotBuildLayers(kind, 'sleeping', 0, {});
      const sleepingZzz = sleepingLayers.some((l) => l.rows.join('/').indexOf('k') >= 0 && (l.ox > 0));
      assert.equal(zzz, sleepingZzz, kind + ' ' + pose + ' zzz presence matches sleeping');
      assert.equal(zzz, true, kind + ' ' + pose + ' has Zzz at tick 0');
    }
    for (const pose of ['sleepCrouchStart', 'sleepCrouchEnd', 'sleepProneStart', 'sleepProneEnd']) {
      const layers = ctx.zuMascotBuildLayers(kind, pose, 0, {});
      assert.equal(layers.some((l) => l.rows.join('/').indexOf('k') >= 0 && l.ox > 0), false, kind + ' ' + pose + ' no Zzz off-loop');
    }
  }
});
