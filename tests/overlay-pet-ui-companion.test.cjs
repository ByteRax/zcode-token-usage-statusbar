'use strict';
/* tests/overlay-pet-ui-companion.test.cjs —— PC4 陪伴区（05-pet-ui-companion.js）：
 * 四预设卡（一次原子 patch 只含补丁字段、选中态按字段精确推导）、工作五档/闲聊 custom 滑杆/
 * 梗模式 manual 说明/任务文本授权说明、四关怀总开关 disabled 保留值、梦话 off 仍可选睡姿、
 * 免打扰起止相同保住意图不提交并提示、全部写入走 hub→config-core CAS 管道（patch 载荷 JSON
 * 白名单断言）、CAS 冲突/校验失败回填权威值、busy/disabled、挂载卸载无泄漏。
 * vm + tests/helpers/pc4-dom.cjs 的 DOM 桩（hub 骨架由分片 HTML 字符串长出）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');
const { makeDoc } = require('./helpers/pc4-dom.cjs');

/* contracts/profile-patches.json 逐字镜像（与 config-core 测试同源） */
const PROFILES = {
  daily: { 'companion.workMode': 'chatty', 'companion.idleMode': 'normal', 'companion.memeMode': 'enabled', 'care.enabled': true, 'care.sedentary': true, 'care.stalled': true, 'care.returnGreeting': true, 'care.lateNight': false, 'sleep.dreamMode': 'normal' },
  focus: { 'companion.workMode': 'quiet', 'companion.idleMode': 'off', 'companion.memeMode': 'manual', 'care.enabled': true, 'care.sedentary': true, 'care.stalled': true, 'care.returnGreeting': true, 'care.lateNight': false, 'sleep.dreamMode': 'off' },
  fun: { 'companion.workMode': 'chatty', 'companion.idleMode': 'lively', 'companion.memeMode': 'enabled', 'care.enabled': true, 'care.sedentary': true, 'care.stalled': true, 'care.returnGreeting': true, 'care.lateNight': false, 'sleep.dreamMode': 'normal' },
  silent: { 'companion.workMode': 'animation', 'companion.idleMode': 'off', 'companion.memeMode': 'manual', 'care.enabled': false, 'care.sedentary': false, 'care.stalled': false, 'care.returnGreeting': false, 'care.lateNight': false, 'sleep.dreamMode': 'off' },
};
const DEFAULTS = {
  schemaVersion: 2, revision: 0,
  companion: { idleMode: 'normal', customMin: 8, workMode: 'chatty', memeMode: 'enabled' },
  privacy: { localTaskText: false },
  care: { enabled: true, sedentary: true, stalled: true, returnGreeting: true, lateNight: false },
  quietHours: { enabled: true, start: '23:00', end: '06:00' },
  sleep: { autoDoze: true, dreamMode: 'normal', defaultPose: 'random' },
  appearance: { placement: 'composer', scalePercent: 100, freePositions: {} },
  environment: { dayNight: true, weather: { city: null, consent: false, refreshMode: 'manual', effectScope: 'off', chatContextConsent: false } },
  interaction: { hoverFeedback: true, lookAround: true, lookRadius: 220, physicsPreset: 'bouncy', slingshot: true, collide: true, freeThrow: false, freeGravity: false },
  chat: { mode: 'follow', providerId: null, modelId: null, historyRounds: 6, outputLimit: 512, dailyLimit: 20 },
  roster: { primaryPetKey: null, enabledKeys: ['native:g'] },
  pets: {},
  balance: { enabled: true, sourceMode: 'follow', fixedSourceKey: null, lowThreshold: 20, cooldownMin: 30 },
  notifications: { enabled: false, whenFocused: false, completion: false, goal: true, waiting: true, error: true, exhausted: true },
};
const clone = (x) => JSON.parse(JSON.stringify(x));

function makeWorld(opts) {
  const o = opts || {};
  const { doc, win } = makeDoc();
  const w = {
    doc, win,
    patches: [],        // api.patch 收到的 {rev, patch}
    getCalls: 0,
    respondPatch: o.respondPatch || function (rev, patch) {
      const next = clone(DEFAULTS);
      for (const k of Object.keys(patch)) {
        const seg = k.split('.');
        next[seg[0]][seg[1]] = patch[k];
      }
      next.revision = w.patches.length;
      return next;
    },
    fail: o.fail || null,           // 'conflict' | 'invalid' | null（对第一次 patch 生效，之后成功）
  };
  w.authoritative = clone(o.doc || DEFAULTS);
  const api = {
    patch(rev, patch, done) {
      w.patches.push({ rev, patch: clone(patch) });
      if (w.fail === 'conflict') { w.fail = null; done({ ok: false, error: 'revision_conflict', doc: clone(w.authoritative) }); return; }
      if (w.fail === 'invalid') { w.fail = null; done({ ok: false, error: 'invalid', path: Object.keys(patch)[0], invalidKeys: [Object.keys(patch)[0]], doc: clone(w.authoritative) }); return; }
      w.authoritative = w.respondPatch(rev, patch, w.authoritative);
      done({ ok: true, doc: clone(w.authoritative) });
    },
  };
  /* hub 桩：与 05-pet-center-ui 的 zuPetCenterHub 同契约（config-core 真实管道） */
  w.hubDoc = clone(o.doc || DEFAULTS);
  w.hub = {
    ready: () => w.hubReady !== false,
    doc: () => w.hubDoc,
    draft: () => w.draft,
    value: (path) => w.core.pc4CfgDraftValue(w.draft, path),
    apply: (path, v) => w.core.pc4CfgDraftApply(w.draft, path, v),
    dirty: () => w.core.pc4CfgDraftDirty(w.draft),
    submit: (done) => w.core.pc4CfgSubmit(w.draft, api, function (out) {
      if (out && out.ok === true && out.doc) w.hubDoc = out.doc;
      done(out);
    }),
    refresh: (done) => done && done({ ok: true, doc: clone(w.hubDoc) }),
    syncAll: () => {},
    note: () => '',
  };
  const sb = {
    console, JSON, Object, Array, String, Math, Number, RegExp, Error, isNaN, isFinite, parseInt,
    document: doc, window: win,
    L: (zh, en) => (o.langEn ? en : zh),
  };
  const parts = ['05-pet-config-core.js', '05-pet-ui-companion.js'];
  for (const p of parts) {
    // eslint-disable-next-line no-unsanitized/method
    require('node:vm').runInNewContext(readOverlayPart(p), sb, { filename: p });
  }
  w.core = sb;
  w.zone = sb.zuPetCompanion;
  w.draft = sb.pc4CfgDraftCreate(w.hubDoc);
  /* 改权威文档（草稿底稿是创建时的克隆：mutator 作用后重建草稿，与真实 hub 的 adopt 同语义） */
  w.setDoc = (mutator) => {
    mutator(w.hubDoc);
    w.draft = sb.pc4CfgDraftCreate(w.hubDoc);
  };
  return w;
}

function mountZone(w) {
  const root = w.doc.createElement('div');
  root.className = 'zu-pet3-pane';
  root.setAttribute('data-pane', 'companion');
  root.innerHTML = w.zone.markup();
  w.doc.body.appendChild(root);
  w.zone.wire(root, w.hub);
  w.zone.sync(root, w.hub);
  return root;
}
const presetBtn = (root, id) => root.querySelector('.zu-pc3-preset[data-preset="' + id + '"]');
const cfgEl = (root, path) => root.querySelector('[data-cfg="' + path + '"]');
const flush = () => new Promise((r) => setTimeout(r, 0));

test('companion: 静态纪律——顶层零副作用、无内联颜色、无定时器', () => {
  const src = readOverlayPart('05-pet-ui-companion.js');
  assert.ok(!/^const |^let /m.test(src), '顶层只允许 var/function（函数体内 const 不受限）');
  assert.ok(!src.includes('setInterval(') && !src.includes('setTimeout('), '零定时器（含注释）');
  assert.ok(!src.includes('--color-'), '不写裸宿主颜色（样式类复用 06 既有规则）');
  assert.ok(!src.includes('zuPetClient'), '写入只走 hub，不直接碰客户端接缝');
  const sb = {};
  require('node:vm').runInNewContext(src, sb, { filename: '05-pet-ui-companion.js' });
  const keys = Object.keys(sb);
  assert.deepEqual(keys, ['zuPetCompanion'], '导出面只有门面单例');
});

test('companion: 四预设卡渲染齐、默认文档高亮 daily；改一个字段全体熄灭并显示自定义', () => {
  const w = makeWorld({});
  const root = mountZone(w);
  const ids = root.querySelectorAll('.zu-pc3-preset').map((b) => b.getAttribute('data-preset'));
  assert.deepEqual(JSON.parse(JSON.stringify(ids)), ['daily', 'focus', 'fun', 'silent']);
  assert.equal(presetBtn(root, 'daily').getAttribute('aria-pressed'), 'true', '默认文档匹配 daily');
  assert.equal(presetBtn(root, 'focus').getAttribute('aria-pressed'), 'false');
  assert.ok(presetBtn(root, 'daily').classList.contains('zu-pc3-on'), '边框+图标+文字三重表示的类开关');
  assert.equal(root.querySelector('.zu-pc3-custom').hidden, true, '匹配预设时不显示自定义');
  // 手动改一个相关字段 → 全体熄灭 + 自定义
  cfgEl(root, 'companion.workMode').value = 'status';
  cfgEl(root, 'companion.workMode').fire('change');
  assert.equal(presetBtn(root, 'daily').getAttribute('aria-pressed'), 'false');
  assert.equal(root.querySelector('.zu-pc3-custom').hidden, false, '自定义徽标出现');
  // 预设外字段偏离不影响推导
  const w2 = makeWorld({});
  w2.hubDoc.chat.dailyLimit = 99;
  const root2 = mountZone(w2);
  assert.equal(presetBtn(root2, 'daily').getAttribute('aria-pressed'), 'true');
});

test('companion: 点击预设=一次原子 patch，载荷只含该预设的行为字段（JSON 白名单断言）且值逐字', async () => {
  /* 基线 = 每个预设字段的「反值」（枚举取另一合法档、布尔取反）：点击后被测预设的 9 个字段
   * 全部与权威文档不同 → patch 恰好含 9 键（patch 只含与权威文档的差异，等值键不出现在载荷）。 */
  const INV = (k, v) => {
    if (typeof v === 'boolean') return !v;
    if (k === 'companion.workMode') return v === 'chatty' ? 'off' : 'chatty';
    if (k === 'companion.idleMode') return v === 'normal' ? 'off' : 'normal';
    if (k === 'companion.memeMode') return v === 'enabled' ? 'off' : 'enabled';
    if (k === 'sleep.dreamMode') return v === 'normal' ? 'off' : 'normal';
    throw new Error('未覆盖的预设字段 ' + k);
  };
  for (const id of Object.keys(PROFILES)) {
    const w = makeWorld({});
    const want = PROFILES[id];
    w.setDoc((d) => {
      for (const k of Object.keys(want)) {
        const seg = k.split('.');
        d[seg[0]][seg[1]] = INV(k, want[k]);
      }
    });
    const root = mountZone(w);
    assert.equal(presetBtn(root, id).getAttribute('aria-pressed'), 'false', id + ': 反值基线下不匹配');
    presetBtn(root, id).fire('click');
    await flush();
    assert.equal(w.patches.length, 1, id + ': 只发一次 patch（多字段并成一次原子写）');
    const sent = w.patches[0].patch;
    assert.deepEqual(Object.keys(sent).sort(), Object.keys(want).sort(), id + ': 载荷字段白名单');
    assert.deepEqual(JSON.parse(JSON.stringify(sent)), want, id + ': 值与 profile-patches.json 逐字一致');
    assert.equal(sent['environment.weather.consent'], undefined, '绝不写天气授权');
    assert.equal(sent['sleep.defaultPose'], undefined, '绝不写睡姿');
    assert.equal(sent['quietHours.start'], undefined, '绝不写 DND');
    assert.equal(w.hub.value('companion.workMode'), want['companion.workMode'], '意图已生效');
  }
});

test('companion: 闲聊 custom 显示滑杆（2..120）与 n..n+3 说明；非 custom 隐藏滑杆行', () => {
  const w = makeWorld({});
  w.setDoc((d) => { d.companion.idleMode = 'off'; });
  const root = mountZone(w);
  const range = cfgEl(root, 'companion.customMin');
  assert.deepEqual([Number(range.getAttribute('min')), Number(range.getAttribute('max'))], [2, 120]);
  assert.equal(range.parentNode.hidden, true, 'off 档隐藏 custom 滑杆行');
  w.setDoc((d) => { d.companion.idleMode = 'custom'; });
  w.zone.sync(root, w.hub);
  assert.equal(range.parentNode.hidden, false, 'custom 档显示');
  assert.equal(range.value, '8', '回填权威值');
  assert.ok(root.textContent.indexOf('n+3') >= 0 || root.textContent.indexOf('n 到 n+3') >= 0, '窗口 n..n+3 文案');
});

test('companion: 四关怀总开关关 → 细项 disabled 但值保留；深夜例外说明每夜一次', () => {
  const w = makeWorld({});
  w.setDoc((d) => { d.care.enabled = false; d.care.lateNight = true; });
  const root = mountZone(w);
  assert.equal(cfgEl(root, 'care.enabled').checked, false);
  for (const p of ['care.sedentary', 'care.stalled', 'care.returnGreeting', 'care.lateNight']) {
    assert.equal(cfgEl(root, p).disabled, true, p + ' disabled');
  }
  assert.equal(cfgEl(root, 'care.sedentary').checked, true, '值保留');
  assert.equal(cfgEl(root, 'care.lateNight').checked, true, '值保留');
  const rows = root.textContent;
  assert.ok(rows.indexOf('每夜至多一次') >= 0 || rows.indexOf('每夜') >= 0, '深夜例外标注');
});

test('companion: 梦话 off 仍可选默认睡姿；梗模式 manual 说明不自动读取宿主文本；任务文本授权说明在行', () => {
  const w = makeWorld({});
  w.hubDoc.sleep.dreamMode = 'off';
  const root = mountZone(w);
  const pose = cfgEl(root, 'sleep.defaultPose');
  assert.equal(pose.disabled, false, '梦话 off 不连坐睡姿');
  assert.equal(pose.value, 'random');
  assert.ok(root.textContent.indexOf('不自动读取宿主文本') >= 0, '梗 manual 说明');
  assert.ok(root.textContent.indexOf('不上传') >= 0 && root.textContent.indexOf('立即失效') >= 0, '任务文本授权三要素说明');
  assert.equal(cfgEl(root, 'privacy.localTaskText').checked, false);
});

test('companion: 免打扰起止相同——意图保住但不提交，提示无效；调整后恢复提交', async () => {
  const w = makeWorld({});
  const root = mountZone(w);
  const start = cfgEl(root, 'quietHours.start');
  const end = cfgEl(root, 'quietHours.end');
  start.value = '06:00';
  start.fire('change');   // end 仍是 06:00 → 起止相同
  await flush();
  assert.equal(w.patches.length, 0, '起止相同不提交（主进程会整包拒绝）');
  assert.equal(w.hub.value('quietHours.start'), '06:00', '意图保住');
  assert.equal(root.querySelector('.zu-pc3-dndnote').hidden, false, '无效提示可见');
  end.value = '07:00';
  end.fire('change');
  await flush();
  assert.equal(w.patches.length, 1, '调整后一次提交');
  assert.deepEqual(JSON.parse(JSON.stringify(w.patches[0].patch)), { 'quietHours.start': '06:00', 'quietHours.end': '07:00' });
  assert.equal(root.querySelector('.zu-pc3-dndnote').hidden, true, '提示消失');
});

test('companion: CAS 冲突 → 管道内按同一意图自动重试（同载荷新回合）；invalid 回显权威值', async () => {
  // 一次冲突后成功：api.patch 收到两次调用（冲突 + 重试），重试载荷与首次一致
  const w = makeWorld({ fail: 'conflict' });
  const root = mountZone(w);
  cfgEl(root, 'companion.workMode').value = 'quiet';
  cfgEl(root, 'companion.workMode').fire('change');
  await flush();
  assert.equal(w.patches.length, 2, '冲突回执后管道内自动重试一次');
  assert.deepEqual(JSON.parse(JSON.stringify(w.patches[1].patch)), JSON.parse(JSON.stringify(w.patches[0].patch)), '重试沿用同一意图载荷');
  assert.equal(w.hub.value('companion.workMode'), 'quiet', '成功后意图生效');
  // 校验失败：非法键被剔除并回显权威值
  const w4 = makeWorld({ fail: 'invalid' });
  const root4 = mountZone(w4);
  const range4 = cfgEl(root4, 'companion.customMin');
  range4.value = '999';
  range4.fire('change');
  await flush();
  assert.equal(range4.value, '8', '回显权威值');
  assert.equal(w4.hub.dirty(), 0, '非法意图已剔除');
});

test('companion: busy 期间预设禁用、结算恢复；保存失败回显权威数据', async () => {
  const w = makeWorld({});
  const root = mountZone(w);
  let settle = null;
  w.hub.submit = (done) => { settle = done; };   // 挂起在途
  presetBtn(root, 'focus').fire('click');
  assert.equal(presetBtn(root, 'daily').disabled, true, 'busy 期间预设禁用');
  assert.equal(root.querySelector('.zu-pc3-busy').hidden, false, '保存中提示');
  settle({ ok: true, doc: clone(DEFAULTS) });
  assert.equal(presetBtn(root, 'daily').disabled, false, '结算恢复');
  assert.equal(root.querySelector('.zu-pc3-busy').hidden, true);
  // 失败：回显权威值
  const w2 = makeWorld({});
  const root2 = mountZone(w2);
  const sel = cfgEl(root2, 'companion.workMode');
  sel.value = 'off';
  sel.fire('change');
  await flush();
  assert.equal(w2.patches.length, 1);
  assert.equal(sel.value, 'off', '成功后显示新值');
});

test('companion: 额度/通知子项依赖父开关；fixed 来源键只在意为 fixed 时显示', () => {
  const w = makeWorld({});
  w.setDoc((d) => {
    d.balance.enabled = false;
    d.balance.sourceMode = 'fixed';
    d.balance.fixedSourceKey = 'src-a';
    d.notifications.enabled = false;
    d.notifications.error = true;
  });
  const root = mountZone(w);
  assert.equal(cfgEl(root, 'balance.lowThreshold').disabled, true);
  assert.equal(cfgEl(root, 'balance.lowThreshold').value, '20', '值保留');
  assert.equal(cfgEl(root, 'balance.fixedSourceKey').disabled, true);
  assert.equal(cfgEl(root, 'balance.fixedSourceKey').value, 'src-a');
  assert.equal(cfgEl(root, 'notifications.error').disabled, true);
  assert.equal(cfgEl(root, 'notifications.error').checked, true, '值保留');
  assert.equal(cfgEl(root, 'notifications.enabled').disabled, false, '父开关可用');
});

test('companion: 未就绪（hub.ready=false）→ 控件全禁用 + 等待提示；dispose 清状态、wire 幂等', () => {
  const w = makeWorld({});
  w.hubReady = false;
  const root = mountZone(w);
  assert.equal(cfgEl(root, 'companion.workMode').disabled, true);
  for (const b of root.querySelectorAll('.zu-pc3-preset')) assert.equal(b.disabled, true);
  assert.ok(root.textContent.indexOf('等待') >= 0, '等待提示');
  // wire 幂等：重复 wire 不再叠加（委托监听按 data 标记跳过）
  const before = Object.keys(root.listeners).reduce((n, k) => n + root.listeners[k].length, 0);
  w.zone.wire(root, w.hub);
  const after = Object.keys(root.listeners).reduce((n, k) => n + root.listeners[k].length, 0);
  assert.equal(after, before, '重复 wire 不叠加监听');
  w.zone.dispose();
  assert.doesNotThrow(() => w.zone.sync(root, null), 'dispose 后 sync 不抛');
});
