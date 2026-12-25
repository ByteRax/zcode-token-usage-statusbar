'use strict';
/* tests/overlay-pet-center-ui.test.cjs —— PC4 四区 hub（05-pet-center-ui.js）：
 * hub 骨架重建（四 Tab：伙伴/陪伴/环境/实验室；旧「动画预览」「互动设置」入口不存在，X12）、
 * Tab UI session（关闭重开保留 + manage 别名 + 非法值忽略）、滚动会话保存/恢复、
 * V2 配置 hub（pc4Get/pc4Patch 冻结接缝；patch 载荷白名单断言；protocol_mismatch 横幅）、
 * push 只更新非编辑字段（草稿 dirty 保留）、伙伴区行菜单（无预览项；下场=enabledKeys 差集）、
 * 人格对话框（六人格+码点计数+睡姿；>2000 码点禁保存）、手动聊天配置（T125 已保存模型不可用
 * +切本地；T126 能力缺失显真实原因、本地恒可用）、挂载/卸载无泄漏。
 * vm + tests/helpers/pc4-dom.cjs（hub 骨架由分片 HTML 长出）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');
const { makeDoc } = require('./helpers/pc4-dom.cjs');

const SRC_DIR = require('node:path').resolve(__dirname, '..', 'src', 'overlay');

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
  roster: { primaryPetKey: null, enabledKeys: ['native:g', 'acp-demo1'] },
  pets: {},
  balance: { enabled: true, sourceMode: 'follow', fixedSourceKey: null, lowThreshold: 20, cooldownMin: 30 },
  notifications: { enabled: false, whenFocused: false, completion: false, goal: true, waiting: true, error: true, exhausted: true },
};
const clone = (x) => JSON.parse(JSON.stringify(x));
const flush = () => new Promise((r) => setTimeout(r, 0));
const MODELS = [
  { providerId: 'p-a', providerName: '供应商A', modelId: 'glm-5' },
  { providerId: 'p-a', providerName: '供应商A', modelId: 'glm-5-air' },
  { providerId: 'p-b', providerName: '供应商B', modelId: 'moon-x' },
];

function makeWorld(opts) {
  const o = opts || {};
  const { doc, win } = makeDoc();
  const w = { doc, win, patches: [], getCalls: 0, modelsCalls: 0, stateCalls: 0, unsubbed: 0, pushes: [], libSync: 0, menuOpens: [], thumbs: [] };
  w.authoritative = clone(o.doc || DEFAULTS);
  w.client = {
    pc4Get: (done) => {
      w.getCalls++;
      if (o.protocolMismatch) { done({ ok: false, error: 'protocol_mismatch', restartRequired: true }); return; }
      done({ ok: true, doc: clone(w.authoritative) });
    },
    pc4Patch: (rev, patch, done) => {
      w.patches.push({ rev, patch: clone(patch) });
      const next = clone(w.authoritative);
      for (const k of Object.keys(patch)) {
        const mp = /^pets\.(.+)\.(personaPreset|personaText|sleepPose)$/.exec(k);
        if (mp) {   // pets 叶子补默认条目（主进程 pc4ApplyPatch 同款）
          if (!next.pets || typeof next.pets !== 'object') next.pets = {};
          if (!next.pets[mp[1]]) next.pets[mp[1]] = { personaPreset: 'default', personaText: '', sleepPose: 'inherit' };
          next.pets[mp[1]][mp[2]] = patch[k];
          continue;
        }
        const seg = k.split('.');
        let cur = next;
        for (let s = 0; s < seg.length - 1; s++) cur = cur[seg[s]];
        cur[seg[seg.length - 1]] = patch[k];
      }
      next.revision = w.patches.length;
      w.authoritative = next;
      done({ ok: true, doc: clone(next) });
    },
    pc4State: (payload, done) => {
      w.stateCalls++;
      const res = o.state || { ok: true, protocol: 2, appSessionId: 's1', configRevision: w.authoritative.revision, roster: ['native:g', 'acp-demo1'], primaryKey: 'native:g' };
      if (typeof done === 'function') done(res);
    },
    pc4ChatModels: o.hasModels === false ? undefined : (done) => {
      w.modelsCalls++;
      done({ ok: true, models: clone(o.models || MODELS) });
    },
    subscribe: (fn) => { w.pushes.push(fn); return () => { w.unsubbed++; }; },
  };
  w.petLibPkgs = o.pkgs || [
    { key: 'acp-demo1', id: 'demo', displayName: '示例宠', format: 2, provider: 'gallery', license: 'MIT', atlas: { bytes: 1024, sha256: 'a'.repeat(64) } },
    { key: 'acp-other2', id: 'other', displayName: '另一只', format: 1, provider: 'gallery', license: 'MIT' },
  ];
  w.petLibCfg = { enabledCustomIds: w.petLibPkgs.map((p) => p.key) };
  const sb = {
    console, JSON, Object, Array, String, Math, Number, RegExp, Error, isNaN, isFinite, parseInt, Date,
    document: doc, window: win,
    L: (zh, en) => (o.langEn ? en : zh),
    zuPetClient: o.noClient ? undefined : w.client,
    petLibState: () => ({ packages: clone(w.petLibPkgs), config: clone(w.petLibCfg), libRevision: 7 }),
    petLibEsc: (v, x) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    zuIcon: () => '',
    petLibDrawThumbs: function (card, pkgs) { w.thumbs.push((pkgs || []).length); },
    petLibRemoveAsk: (key) => { w.removeAsked = key; },
    petLibProviderLabel: () => '画廊',
    petLibFormatText: (f) => (f === 1 ? 'V1' : 'V2'),
    petLibMib: () => '0.001',
    petLibPendingAddCount: () => 0,
    zuPetLibSyncPanel: () => { w.libSync++; },
  };
  w.menu = {
    open(opts2) { w.menuOpens.push(opts2); return { close() { } }; },
    close() { },
    isOpen: () => false,
  };
  sb.zuPetMenu = w.menu;
  if (o.withZones) {
    sb.zuPetCompanion = { html: () => '<div class="zc-stub">陪伴区占位</div>', wire: () => { }, sync: () => { w.compSync = (w.compSync || 0) + 1; }, dispose: () => { w.compDisposed = true; } };
    sb.zuPetEnv = { hubHtml: () => '', mountHub: () => { }, unmountHub: () => { }, syncHub: () => { w.envSync = (w.envSync || 0) + 1; } };
    sb.zuPetLab = { html: () => '', mount: () => { }, unmount: () => { }, sync: () => { } };
  }
  for (const p of ['05-pet-config-core.js', '05-pet-center-ui.js']) {
    // eslint-disable-next-line no-unsanitized/method
    require('node:vm').runInNewContext(readOverlayPart(p), sb, { filename: p });
  }
  w.sb = sb;
  w.center = sb.zuPetCenter;
  /* 面板骨架：.zu-settings-body（滚动容器）> .zu-settings > section[data-sec=mascot] > .zu-pet3-root */
  const body = doc.createElement('div');
  body.className = 'zu-settings-body';
  const panel = doc.createElement('div');
  panel.className = 'zu-settings open';
  body.appendChild(panel);
  doc.body.appendChild(body);
  const sec = doc.createElement('section');
  sec.setAttribute('data-sec', 'mascot');
  panel.appendChild(sec);
  const root = doc.createElement('div');
  root.className = 'zu-pet3-root';
  sec.appendChild(root);
  w.body = body; w.panel = panel; w.sec = sec; w.root = root;
  return w;
}
const q = (root, cls) => root.querySelector('.' + cls);

test('center: 静态纪律——顶层零副作用、无预览残留锚点、无 zuPetBhv 依赖', () => {
  const src = readOverlayPart('05-pet-center-ui.js');
  assert.ok(!/^const |^let /m.test(src), '顶层只允许 var/function');
  assert.ok(!src.includes('setInterval(') && !src.includes('setTimeout('), '零定时器');
  assert.ok(!src.includes('zuPetBhv'), 'V1 行为门面依赖已删（V2 走 pc4 接缝）');
  assert.ok(!src.includes('zu-mascot-preview-stage'), '动画预览页已删（X12）');
  assert.ok(!src.includes('zuPetCenterSettingsHtml'), '旧互动设置 HTML 出口已删（X12）');
});

test('center: 宠物分片共享纪律——el.children 不直接调用数组方法（全分片扫描）', () => {
  const parts = fs.readdirSync(SRC_DIR).filter((n) => /^05-pet-.*\.js$/.test(n)).sort();
  assert.ok(parts.length >= 10, '宠物分片清单要能被读到：' + parts.length);
  for (const f of parts) {
    const src = readOverlayPart(f);
    assert.ok(!/\.children\.(slice|map|forEach|filter|find|some|every|reduce)\(/.test(src), f + ': el.children 是 HTMLCollection，先 Array.prototype.slice.call 再用');
  }
});

test('center: hub 重建——四 Tab（伙伴/陪伴/环境/实验室）+ 默认伙伴页；旧「动画预览」「互动设置」入口不存在（X12）', () => {
  const w = makeWorld({});
  assert.equal(w.center.sync(w.sec), true);
  assert.equal(w.root.getAttribute('data-zu-hub'), '1', 'hub 标记');
  const tabs = w.root.querySelectorAll('.zu-pet3-tab').map((b) => b.getAttribute('data-pane'));
  assert.deepEqual(JSON.parse(JSON.stringify(tabs)), ['roster', 'companion', 'environment', 'lab']);
  const panes = w.root.querySelectorAll('.zu-pet3-pane').map((p) => p.getAttribute('data-pane'));
  assert.deepEqual(JSON.parse(JSON.stringify(panes)), ['roster', 'companion', 'environment', 'lab']);
  for (const b of w.root.querySelectorAll('.zu-pet3-tab')) {
    assert.ok(b.getAttribute('data-pane') !== 'preview' && b.getAttribute('data-pane') !== 'settings', '旧页入口已删');
  }
  assert.equal(w.center.getTab(), 'roster', '默认伙伴页');
  const rosterPane = w.root.querySelector('.zu-pet3-pane[data-pane="roster"]');
  assert.equal(rosterPane.hidden, false, '伙伴页可见');
  assert.ok(w.root.querySelector('.zu-pet-card'), '素材库卡嵌在伙伴区（library-ui 锚点保留）');
  assert.ok(w.root.querySelector('.zu-mascot-card'), '经典伙伴卡锚点保留（09 委托契约）');
  assert.ok(w.root.querySelector('.zu-hub-chat'), '手动聊天配置卡在伙伴区');
  assert.ok(w.libSync >= 1, 'hub 重建后重填素材库卡');
  // 重复 sync 不再重建（关闭重开不重复挂载）
  const mark = w.root.getAttribute('data-zu-hub');
  w.center.sync(w.sec);
  assert.equal(w.root.getAttribute('data-zu-hub'), mark);
});

test('center: Tab UI session——setTab 切换/别名 manage→roster/非法值忽略/关闭重开保留；滚动位置按 Tab 存取', async () => {
  const w = makeWorld({});
  w.center.sync(w.sec);
  await flush();
  assert.equal(w.center.getTab(), 'roster');
  w.center.setTab('companion');
  assert.equal(w.center.getTab(), 'companion');
  assert.equal(w.root.querySelector('.zu-pet3-pane[data-pane="companion"]').hidden, false);
  assert.equal(w.root.querySelector('.zu-pet3-pane[data-pane="roster"]').hidden, true);
  w.center.setTab('nope');
  assert.equal(w.center.getTab(), 'companion', '非法值忽略');
  w.center.setTab('manage');   // 12 分片 openMascotSettings 直达别名
  assert.equal(w.center.getTab(), 'roster', 'manage 别名落伙伴页');
  // 滚动会话：离开 Tab 保存、回来恢复
  w.center.setTab('companion');
  w.body.scrollTop = 120;
  w.body.fire('scroll');
  w.center.setTab('roster');
  w.body.scrollTop = 0;
  w.center.setTab('companion');
  assert.equal(w.body.scrollTop, 120, '回到陪伴页恢复该页滚动位置');
  // 关闭再开：Tab 保留在 UI session（09 不再强制回管理页）
  assert.equal(w.center.getTab(), 'companion');
  w.center.sync(w.sec);
  assert.equal(w.center.getTab(), 'companion', '重开不回默认页（UI session）');
});

test('center: V2 配置 hub——pc4Get 装载、上场状态/主伙伴摘要、pc4State 运行态', async () => {
  const w = makeWorld({});
  w.center.sync(w.sec);
  await flush();
  assert.equal(w.getCalls, 1, '首次 sync 拉一次权威文档');
  assert.ok(w.stateCalls >= 1, '运行态经 pc4State');
  const count = q(w.root, 'zu-hub-stagecount');
  assert.ok(count.textContent.indexOf('/16') >= 0, '上场计数');
  const primary = q(w.root, 'zu-hub-primary');
  assert.ok(primary.textContent.indexOf('GLM 小智') >= 0, '主伙伴名（native:g）');
  assert.equal(q(w.root, 'zu-hub-note').hidden, true, '无横幅');
  // 协议不匹配 → 横幅
  const w2 = makeWorld({ protocolMismatch: true });
  w2.center.sync(w2.sec);
  await flush();
  const note2 = q(w2.root, 'zu-hub-note');
  assert.equal(note2.hidden, false);
  assert.ok(note2.textContent.indexOf('更新主进程') >= 0, '协议不匹配横幅');
});

test('center: 手动聊天配置——载荷白名单（fixed 三键联动、切离清身份键、预算滑杆 0–500）', async () => {
  const w = makeWorld({});
  w.center.sync(w.sec);
  await flush();
  await flush();   // 模型列表异步到齐
  const modeSel = q(w.root, 'zu-hub-chatmode');
  const modelSel = q(w.root, 'zu-hub-modelsel');
  // 先选模型（经模型下拉）→ 一次写三键，恒配套
  const opt = modelSel.querySelector('option');
  assert.ok(opt, '模型下拉有候选');
  const optVal = opt.value;   // option 的值是 JSON [providerId, modelId]（属性式读写）
  assert.ok(optVal && optVal.charAt(0) === '[', '候选值是 JSON 对');
  modelSel.value = optVal;
  modelSel.fire('change');
  await flush();
  const sent = w.patches[w.patches.length - 1].patch;
  assert.deepEqual(Object.keys(sent).sort(), ['chat.mode', 'chat.modelId', 'chat.providerId'], 'fixed 三键恒配套');
  assert.equal(sent['chat.mode'], 'fixed');
  const pair = JSON.parse(optVal);
  assert.deepEqual([sent['chat.providerId'], sent['chat.modelId']], pair);
  // 切回跟随 → 写 mode + 清身份键
  modeSel.value = 'follow';
  modeSel.fire('change');
  await flush();
  const sent2 = w.patches[w.patches.length - 1].patch;
  assert.deepEqual(Object.keys(sent2).sort(), ['chat.mode', 'chat.modelId', 'chat.providerId'].sort());
  assert.equal(sent2['chat.mode'], 'follow');
  assert.equal(sent2['chat.providerId'], null);
  assert.equal(sent2['chat.modelId'], null);
  // 本地模式
  modeSel.value = 'local';
  modeSel.fire('change');
  await flush();
  assert.equal(w.patches[w.patches.length - 1].patch['chat.mode'], 'local');
  // 预算滑杆（0..500）走同一条 CAS 管道
  const daily = w.root.querySelector('[data-chat="chat.dailyLimit"]');
  assert.deepEqual([Number(daily.getAttribute('min')), Number(daily.getAttribute('max'))], [0, 500]);
  daily.value = '50';
  daily.fire('change');
  await flush();
  assert.deepEqual(clone(w.patches[w.patches.length - 1].patch), { 'chat.dailyLimit': 50 });
});

test('center: T125——已保存固定模型不在候选列表 → 显示「已保存模型不可用」并可切本地', async () => {
  const w = makeWorld({});
  w.authoritative.chat = { mode: 'fixed', providerId: 'p-gone', modelId: 'gone-model', historyRounds: 6, outputLimit: 512, dailyLimit: 20 };
  w.center.sync(w.sec);
  await flush();
  await flush();
  const note = q(w.root, 'zu-hub-modelnote');
  assert.ok(note.textContent.indexOf('已保存模型不可用') >= 0, 'T125 提示');
  const useLocal = q(w.root, 'zu-hub-uselocal');
  assert.equal(useLocal.hidden, false, '切本地入口可见');
  const before = w.patches.length;
  useLocal.fire('click');
  await flush();
  const sent = w.patches[w.patches.length - 1].patch;
  assert.equal(sent['chat.mode'], 'local');
  assert.equal(sent['chat.providerId'], null);
  assert.equal(sent['chat.modelId'], null);
  assert.ok(w.patches.length > before);
});

test('center: T126——模型能力缺失显示真实原因；本地/跟随入口恒可用', async () => {
  const w = makeWorld({ hasModels: false });
  w.center.sync(w.sec);
  await flush();
  const modeSel = q(w.root, 'zu-hub-chatmode');
  assert.equal(modeSel.disabled, false, '模式选择可用');
  const localOpt = modeSel.querySelector('option[value="local"]');
  assert.ok(localOpt, '本地入口在选项里（恒可用）');
  // 能力缺失的真实原因显在提示行（与模式无关）
  const note = q(w.root, 'zu-hub-modelnote');
  assert.ok(note.textContent.indexOf('更新主进程') >= 0, '能力缺失显真实原因');
});

test('center: 行菜单——设为主伙伴/人格/详情/下场/移除；下场=enabledKeys 差集 patch；无预览项', async () => {
  const w = makeWorld({});
  w.center.sync(w.sec);
  await flush();
  const btn = { getBoundingClientRect: () => ({ left: 1, top: 1, width: 10, height: 10 }) };
  w.sb.petCenterRowMenu('acp-demo1', btn);
  assert.equal(w.menuOpens.length, 1);
  const items = w.menuOpens[0].items.filter((it) => it.id);
  const ids = items.map((it) => it.id);
  assert.deepEqual(JSON.parse(JSON.stringify(ids)), ['primary', 'persona', 'detail', 'offstage', 'remove'], '行内清单（无预览项）');
  assert.equal(items[4].danger, true, '移除是 danger');
  // 设为主伙伴
  w.menuOpens[0].onSelect('primary');
  await flush();
  assert.deepEqual(clone(w.patches[w.patches.length - 1].patch), { 'roster.primaryPetKey': 'acp-demo1' });
  // 下场：从 enabledKeys 差集移除
  w.sb.petCenterRowAction('offstage', 'acp-demo1', null);
  await flush();
  const sent = w.patches[w.patches.length - 1].patch;
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), { 'roster.enabledKeys': ['native:g'] }, '下场=差集');
  // 移除走既有素材库安全链
  w.sb.petCenterRowAction('remove', 'acp-demo1', null);
  assert.equal(w.removeAsked, 'acp-demo1');
});

test('center: 人格对话框——六人格/码点计数/睡姿一次三键 patch；>2000 码点禁保存', async () => {
  const w = makeWorld({});
  w.center.sync(w.sec);
  await flush();
  let card = null;
  const origOpen = w.sb.petCenterOpenDlg;
  w.sb.petCenterOpenDlg = (build) => { origOpen((c, close) => { card = c; build(c, close); }); };
  w.sb.petCenterRowAction('persona', 'acp-demo1', null);
  assert.ok(card, '对话框已开');
  const ta = card.querySelector('textarea');
  const selects = card.querySelectorAll('select');
  assert.equal(selects.length, 2, '人格预设 + 睡姿两个下拉');
  const presetOpts = selects[0].querySelectorAll('option').map((o) => o.value);   // 程序化 option：值在属性视图（.value）
  assert.deepEqual(JSON.parse(JSON.stringify(presetOpts)), ['default', 'worker', 'tech', 'gentle', 'playful', 'calm'], '六人格');
  const counter = card.querySelector('.zu-hub-tacount');
  assert.ok(counter.textContent.indexOf('2000') >= 0, '码点计数');
  ta.value = '安静陪伴';
  ta.fire('input');
  assert.ok(counter.textContent.indexOf('4') >= 0, '码点数实时刷新');
  const save = card.querySelectorAll('.zu-pet3-dlgbtn').filter((b) => b.textContent === '保存')[0];
  selects[1].value = 'crouch';
  selects[0].value = 'calm';
  save.fire('click');
  await flush();
  const sent = w.patches[w.patches.length - 1].patch;
  assert.deepEqual(Object.keys(sent).sort(), ['pets.acp-demo1.personaPreset', 'pets.acp-demo1.personaText', 'pets.acp-demo1.sleepPose'], '三叶一次 patch');
  assert.deepEqual({ p: sent['pets.acp-demo1.personaPreset'], t: sent['pets.acp-demo1.personaText'], s: sent['pets.acp-demo1.sleepPose'] }, { p: 'calm', t: '安静陪伴', s: 'crouch' });
  // 超 2000 码点：禁保存 + 错误文案；改回合法恢复
  w.sb.petCenterRowAction('persona', 'acp-demo1', null);
  const ta2 = card.querySelector('textarea');
  const err2 = card.querySelector('.zu-hub-taerr');
  const save2 = card.querySelectorAll('.zu-pet3-dlgbtn').filter((b) => b.textContent === '保存')[0];
  ta2.value = '安'.repeat(2001);
  ta2.fire('input');
  assert.equal(save2.disabled, true, '>2000 码点禁保存');
  assert.ok(err2.textContent.indexOf('2000') >= 0, '超限文案');
  ta2.value = '好';
  ta2.fire('input');
  assert.equal(save2.disabled, false, '合法后恢复');
});

test('center: push 只更新非编辑字段——草稿 dirty 时 pc4-config push 保留意图；view push 不拉配置', async () => {
  const w = makeWorld({});
  w.center.sync(w.sec);
  await flush();
  w.sb.zuPetCenterBoot();   // 12 分片随首个实例幂等启动（本测试手动触发）
  assert.equal(w.pushes.length, 1, 'boot 订阅一次');
  const onPush = w.pushes[0];
  // 用户改了聊天模式（dirty 意图，已提交则不再是意图；这里用滑杆拉出 dirty 且不等待回执结算前推 push）
  const daily = w.root.querySelector('[data-chat="chat.dailyLimit"]');
  daily.value = '80';
  daily.fire('change');
  // 他窗推了新 revision（含他窗对 workMode 的改动）
  w.authoritative.companion.workMode = 'quiet';
  w.authoritative.revision = 42;
  const getCalls = w.getCalls;
  onPush({ kind: 'pc4-config', configRevision: 42 });
  await flush();
  assert.ok(w.getCalls > getCalls, 'push 触发 refresh');
  assert.equal(w.sb.zuPetCenterHub.dirty() >= 0, true);
  assert.equal(w.sb.zuPetCenterHub.doc().companion.workMode, 'quiet', '非编辑字段已更新');
  // 无关 push（view）只做列表 resync，不拉配置
  const getCalls2 = w.getCalls;
  onPush({ kind: 'view', revision: 8 });
  await flush();
  assert.equal(w.getCalls, getCalls2, 'view push 不拉配置');
  // dispose：退订
  w.center.dispose();
  assert.equal(w.unsubbed, 1, '订阅退订');
});

test('center: CAS 失败回显权威数据', async () => {
  const w = makeWorld({});
  w.center.sync(w.sec);
  await flush();
  const origPatch = w.client.pc4Patch;
  let failNext = true;
  w.client.pc4Patch = (rev, patch, done) => {
    if (failNext) { failNext = false; done({ ok: false, error: 'invalid', path: 'chat.dailyLimit', invalidKeys: ['chat.dailyLimit'], doc: clone(w.authoritative) }); return; }
    origPatch(rev, patch, done);
  };
  const daily = w.root.querySelector('[data-chat="chat.dailyLimit"]');
  daily.value = '5000';
  daily.fire('change');
  await flush();
  assert.equal(daily.value, '20', '回显权威值');
});

test('center: 挂载/卸载无泄漏——dispose 清订阅/滚动监听/样式表；重复 sync 不叠加监听', async () => {
  const w = makeWorld({});
  w.center.sync(w.sec);
  await flush();
  w.sb.zuPetCenterBoot();   // 订阅由 boot 建立（12 分片幂等启动）
  assert.ok(w.body.listeners.scroll && w.body.listeners.scroll.length === 1, '滚动监听挂在滚动容器');
  const styleEl = w.doc.querySelector('#zu-pet4-hub-css');
  assert.ok(styleEl, 'hub 样式表已注入');
  const countListeners = (el) => Object.keys(el.listeners).reduce((n, k) => n + el.listeners[k].length, 0);
  const before = countListeners(w.root);
  w.center.sync(w.sec);
  assert.equal(countListeners(w.root), before, '重复 sync 不叠加 root 监听');
  w.center.dispose();
  assert.equal(w.body.listeners.scroll ? w.body.listeners.scroll.length : 0, 0, '滚动监听摘除');
  assert.ok(w.doc.querySelector('#zu-pet4-hub-css') === null, '样式表摘除');
  assert.equal(w.unsubbed, 1, '订阅退订');
});
