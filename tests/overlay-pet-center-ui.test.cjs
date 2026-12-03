'use strict';
/* 05-pet-center-ui 分片测试（specs/smart-pet-center-ui.md）：三 Tab 紧凑设置中心。
 * 覆盖：静态纪律、默认 manage / setTab/getTab、预览只在活动 Tab（切换启动/离开停止/语言重建保留 Tab
 * 不启动预览）、分页/搜索/筛选/钳页/过滤空态、缩略图只挂当前页（petLibDrawThumbs 包装）、
 * 行「更多」菜单（disabled+reason / 单宠预览接线 / 移除走 petLibRemoveAsk）、单宠 solo 应用与
 * 未上场静态回退、经典合计 /16（mini=3）、行为配置守卫与依赖禁用值保留、展示控件回填（搬入
 * 互动设置 Tab）、通知/天气/聊天门面守卫、boot 推送重 sync、dispose。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ROOT, readOverlayPart } = require('./helpers/overlay-extract.cjs');
const vm = require('node:vm');

const SRC = readOverlayPart('05-pet-center-ui.js');

/* ---------- 迷你 DOM（类选择器树扫描；与分片「只用 .cls 简单选择器」的约定互锁） ---------- */
let seq = 0;
function mkEl(tag, cls, props) {
  const el = {
    tagName: String(tag).toUpperCase(), children: [], attrs: {}, listeners: {},
    hidden: false, disabled: false, checked: false, value: '', textContent: '',
    _parent: null, focusCount: 0,
  };
  if (cls) el.attrs['class'] = cls;
  el.style = { setProperty(k, v) { this[k] = v; } };
  Object.defineProperties(el, {
    className: { get() { return el.attrs['class'] || ''; }, set(v) { el.attrs['class'] = String(v); } },
    parentNode: { get() { return el._parent; } },
    isConnected: { get() { return true; } },
    innerHTML: { get() { return ''; }, set() { el.children = []; } },
  });
  el.classList = {
    contains(c) { return (' ' + (el.attrs['class'] || '') + ' ').indexOf(' ' + c + ' ') >= 0; },
    add(c) { if (!el.classList.contains(c)) el.attrs['class'] = (el.attrs['class'] ? el.attrs['class'] + ' ' : '') + c; },
    remove(c) { el.attrs['class'] = ((' ' + (el.attrs['class'] || '') + ' ').replace(' ' + c + ' ', ' ')).trim(); },
  };
  el.setAttribute = (k, v) => { el.attrs[k] = String(v); };
  el.getAttribute = (k) => (k in el.attrs ? el.attrs[k] : null);
  el.removeAttribute = (k) => { delete el.attrs[k]; };
  el.appendChild = (c) => { el.children.push(c); c._parent = el; return c; };
  el.remove = () => { if (el._parent) { const i = el._parent.children.indexOf(el); if (i >= 0) el._parent.children.splice(i, 1); el._parent = null; } };
  el.addEventListener = (t, f) => { (el.listeners[t] = el.listeners[t] || []).push(f); };
  el.removeEventListener = (t, f) => { const a = el.listeners[t] || []; const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); };
  el.dispatch = (t, ev) => { ev = ev || {}; ev.target = ev.target || el; (el.listeners[t] || []).slice().forEach((f) => f(ev)); };
  el.focus = () => { el.focusCount += 1; };
  el.contains = (c) => { let n = c; while (n) { if (n === el) return true; n = n._parent; } return false; };
  el.getBoundingClientRect = () => ({ left: 8, top: 8, width: 40, height: 28, right: 48, bottom: 36 });
  el.closest = (sel) => {
    const cls = sel && sel[0] === '.' ? sel.slice(1) : null;
    let n = el;
    while (n) { if (cls != null ? (n.classList && n.classList.contains(cls)) : false) return n; n = n._parent; }
    return null;
  };
  el.querySelectorAll = (s) => {
    const out = [];
    const cls = s && s[0] === '.' ? s.slice(1) : null;
    (function walk(n) { (n.children || []).forEach((c) => { if (cls != null && c.classList && c.classList.contains(cls)) out.push(c); walk(c); }); })(el);
    return out;
  };
  el.querySelector = (s) => el.querySelectorAll(s)[0] || null;
  Object.assign(el, props || {});
  return el;
}

/* 与 06 mascot 分区结构契约一致的种子 DOM（specs/smart-pet-center-ui.md §2/§3/§4/§5） */
function makeSection(ctx) {
  const sec = mkEl('section', 'zu-settings-section');
  sec.setAttribute('data-sec', 'mascot');
  const head = mkEl('div', 'zu-mascot-heading');
  head.appendChild(mkEl('div', 'cap'));
  head.appendChild(mkEl('button', 'zu-mascot-guide'));
  sec.appendChild(head);
  const root = mkEl('div', 'zu-pet3-root');
  sec.appendChild(root);
  const tabs = mkEl('div', 'zu-pet3-tabs');
  ['manage', 'preview', 'settings'].forEach((p) => {
    const b = mkEl('button', 'zu-pet3-tab');
    b.setAttribute('data-pane', p);
    b.setAttribute('aria-selected', p === 'manage' ? 'true' : 'false');
    tabs.appendChild(b);
  });
  root.appendChild(tabs);
  /* 管理 pane：我的宠物卡（06 骨架简化镜像） + 经典伙伴卡 */
  const manage = mkEl('div', 'zu-pet3-pane');
  manage.setAttribute('data-pane', 'manage');
  const card = mkEl('div', 'zu-settings-card zu-pet-card zu-pet3-petcard');
  card.hidden = true;
  const search = mkEl('input', 'zu-pet3-search');
  const filter = mkEl('select', 'zu-pet3-filter');
  card.appendChild(search);
  card.appendChild(filter);
  const list = mkEl('div', 'zu-pet-list');
  card.appendChild(list);
  card.appendChild(mkEl('div', 'zu-pet3-filtered-empty')).hidden = true;
  const pager = mkEl('div', 'zu-pet3-pager');
  pager.hidden = true;
  pager.appendChild(mkEl('button', 'zu-pet3-pg-prev'));
  pager.appendChild(mkEl('span', 'zu-pet3-pageinfo'));
  pager.appendChild(mkEl('button', 'zu-pet3-pg-next'));
  card.appendChild(pager);
  card.appendChild(mkEl('div', 'zu-pet-empty')).hidden = true;
  manage.appendChild(card);
  const classic = mkEl('div', 'zu-settings-card zu-pet3-classic-card');
  classic.appendChild(mkEl('span', 'zu-pet3-actor-total'));
  const grid = mkEl('div', 'zu-mascot-roster-grid zu-pet3-classic-grid');
  ['g', 'c', 'k', 'd', 'w', 'm'].forEach((rk) => {
    const b = mkEl('button', 'zu-mascot-card zu-pet3-classic');
    b.setAttribute('data-roster', rk);
    b.setAttribute('aria-pressed', 'false');
    const t = mkEl('span', 'zu-mascot-card-title');
    t.appendChild(mkEl('span', 'zu-mascot-dot'));
    t.appendChild(mkEl('span', 'zu-pet3-cname'));
    b.appendChild(t);
    b.appendChild(mkEl('span', 'zu-mascot-pill'));
    grid.appendChild(b);
  });
  classic.appendChild(grid);
  ['duo', 'quad', 'quad_crabs', 'five_crabs', 'off'].forEach((p) => {
    const b = mkEl('button', 'zu-mascot-preset-btn');
    b.setAttribute('data-mpreset', p);
    b.setAttribute('aria-pressed', 'false');
    classic.appendChild(b);
  });
  manage.appendChild(classic);
  root.appendChild(manage);
  /* 预览 pane */
  const preview = mkEl('div', 'zu-pet3-pane');
  preview.setAttribute('data-pane', 'preview');
  preview.hidden = true;
  const solo = mkEl('select', 'zu-pet3-solo-sel');
  preview.appendChild(solo);
  const stage = mkEl('div', 'zu-mascot-preview-stage');
  preview.appendChild(stage);
  ['enter', 'loop', 'exit'].forEach((p) => {
    const b = mkEl('button', 'zu-pet3-sleep-btn');
    b.setAttribute('data-sleep', p);
    preview.appendChild(b);
  });
  preview.appendChild(mkEl('input', 'zu-pet3-quota-range'));
  preview.appendChild(mkEl('button', 'zu-pet3-quota-clear'));
  preview.appendChild(mkEl('select', 'zu-pet3-bubble-sel'));
  preview.appendChild(mkEl('button', 'zu-pet3-bubble-play'));
  const poseGrid = mkEl('div', 'zu-mascot-pose-grid');
  preview.appendChild(poseGrid);
  root.appendChild(preview);
  /* 互动设置 pane：由分片 zuPetCenterSettingsHtml() 的结构镜像种子 */
  const settings = mkEl('div', 'zu-pet3-pane zu-pet3-paneset');
  settings.setAttribute('data-pane', 'settings');
  settings.hidden = true;
  seedSettingsPane(settings);
  root.appendChild(settings);
  return { sec, root, card, list, pager, classic, grid, stage, solo, preview, settings };
}

function seedSettingsPane(settings) {
  const sc1 = mkEl('div', 'zu-settings-card');
  const ctl1 = mkEl('div', 'zu-pet-ctl');
  const segRow = mkEl('div', 'zu-pet-ctl-row');
  const seg = mkEl('span', 'zu-pet-seg');
  ['composer', 'free'].forEach((p) => { const b = mkEl('button', 'zu-pet-seg-btn'); b.setAttribute('data-placement', p); seg.appendChild(b); });
  segRow.appendChild(mkEl('span'));
  segRow.appendChild(seg);
  ctl1.appendChild(segRow);
  const scaleRow = mkEl('label', 'zu-pet-ctl-row');
  scaleRow.appendChild(mkEl('span'));
  scaleRow.appendChild(mkEl('input', 'zu-pet-range')).setAttribute('data-ctl', 'scale');
  scaleRow.appendChild(mkEl('span', 'zu-pet-val'));
  ctl1.appendChild(scaleRow);
  const habRow = mkEl('label', 'zu-pet-ctl-row');
  habRow.appendChild(mkEl('span'));
  habRow.appendChild(mkEl('input', 'zu-mascot-habitat-enable'));
  ctl1.appendChild(habRow);
  const resetRow = mkEl('div', 'zu-pet-ctl-row');
  resetRow.appendChild(mkEl('button', 'zu-pet-reset'));
  ctl1.appendChild(resetRow);
  sc1.appendChild(ctl1);
  settings.appendChild(sc1);
  const sc2 = mkEl('div', 'zu-settings-card');
  const ctl2 = mkEl('div', 'zu-pet-ctl');
  const hoverRow = mkEl('label', 'zu-pet-ctl-row');
  hoverRow.appendChild(mkEl('span'));
  hoverRow.appendChild(mkEl('input', 'zu-pet-chk')).setAttribute('data-ctl', 'hover');
  ctl2.appendChild(hoverRow);
  const lookRow = mkEl('label', 'zu-pet-ctl-row');
  lookRow.appendChild(mkEl('span'));
  lookRow.appendChild(mkEl('input', 'zu-pet-chk')).setAttribute('data-ctl', 'look');
  lookRow.appendChild(mkEl('input', 'zu-pet-range')).setAttribute('data-ctl', 'radius');
  lookRow.appendChild(mkEl('span', 'zu-pet-val'));
  ctl2.appendChild(lookRow);
  ctl2.appendChild(mkEl('div', 'zu-pet-looknote')).hidden = true;
  /* 行为配置行（ zu-pet3-chk / zu-pet3-sel / zu-pet3-range，data-bcfg=flat 点路径） */
  const mkB = (path, kind) => {
    const el = mkEl(kind === 'sel' ? 'select' : kind === 'range' ? 'input' : 'input', kind === 'chk' ? 'zu-pet3-chk' : kind === 'sel' ? 'zu-pet3-sel' : 'zu-pet3-range');
    el.setAttribute('data-bcfg', path);
    return el;
  };
  [['work.enabled', 'chk'], ['work.bubble', 'chk'], ['work.showTaskDetails', 'chk'],
   ['balance.enabled', 'chk'], ['balance.lowThreshold', 'range'],
   ['notification.enabled', 'chk'], ['notification.goal', 'chk'],
   ['whisper.mode', 'sel'], ['whisper.autoAI', 'chk'], ['whisper.dailyMax', 'range'],
  ].forEach(([p, k]) => ctl2.appendChild(mkB(p, k)));
  const nt = mkEl('span', 'zu-pet3-notify-status');
  ctl2.appendChild(nt);
  const ncat = mkEl('select', 'zu-pet3-notify-cat');
  ctl2.appendChild(ncat);
  ctl2.appendChild(mkEl('button', 'zu-pet3-notify-test'));
  /* 固定模型两行（text）与聊天背景授权开关（集成期补入模板） */
  ['chat.providerId', 'chat.modelId'].forEach((p) => { const el = mkEl('input', 'zu-pet3-text'); el.setAttribute('data-bcfg', p); ctl2.appendChild(el); });
  ctl2.appendChild(mkB('weather.chatContextConsent', 'chk'));
  /* F 的 zuPetEnv 面板挂 .zu-pet3-env-host；天气回退行在 .zu-pet3-env-fallback 容器内（本夹具默认无 F 门面，走回退） */
  ctl2.appendChild(mkEl('div', 'zu-pet3-env-host'));
  const envFb = mkEl('div', 'zu-pet3-env-fallback');
  envFb.appendChild(mkEl('button', 'zu-pet3-env-query'));
  envFb.appendChild(mkEl('span', 'zu-pet3-env-status'));
  ctl2.appendChild(envFb);
  sc2.appendChild(ctl2);
  settings.appendChild(sc2);
  const sc3 = mkEl('div', 'zu-settings-card');
  [['physics.preset', 'sel'], ['physics.enabled', 'chk'], ['physics.freeThrow', 'chk'], ['sleep.dreamEnabled', 'chk'], ['chat.historyRounds', 'range']].forEach(([p, k]) => {
    const el = mkEl(k === 'sel' ? 'select' : 'input', k === 'sel' ? 'zu-pet3-sel' : k === 'chk' ? 'zu-pet3-chk' : 'zu-pet3-range');
    el.setAttribute('data-bcfg', p);
    sc3.appendChild(el);
  });
  settings.appendChild(sc3);
}

/* ---------- VM 夹具 ---------- */
function mkCtx(over) {
  const drawCalls = [];
  const setCfgCalls = [];
  const previewCalls = { mount: [], stop: 0, quota: [], bhv: [] };
  const client = {
    supported: true, subs: [],
    packages: [], config: { enabledCustomIds: [], placement: 'composer', lookEnabled: true, hoverEnabled: true, radius: 220, scalePercent: 100, freePositions: {} },
    libRevision: 1, cfgRevision: 1, totalBytes: 0,
    caps: { maxVisible: 16, maxPackages: 50, maxTotalBytes: 134217728 },
    probe() {}, get() { return { supported: true, packages: client.packages, libRevision: client.libRevision, cfgRevision: client.cfgRevision, config: client.config, caps: client.caps, totalBytes: client.totalBytes }; },
    subscribe(fn) { client.subs.push(fn); return () => { const i = client.subs.indexOf(fn); if (i >= 0) client.subs.splice(i, 1); }; },
  };
  const doc = mkEl('document');
  doc.body = mkEl('body');
  doc.createElement = (t) => mkEl(t);
  doc.activeElement = null;
  const menuCalls = [];
  const ctx = {
    document: doc,
    window: { zcode: null },
    stale: () => false,
    state: { lang: 'zh', mascotRoster: { c: 1, k: 1, d: 1, w: 1, m: 1 } },
    zuEsc: (s, o) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
    zuIcon: (n, s) => '<i data-zuicon="' + n + '"></i>',
    petLibEsc: (v, o) => ctx.zuEsc(v == null ? '' : v, o || { gt: true }),
    petLibSupported: () => client.supported,
    petLibState: () => client.get(),
    petLibCountText: () => 'count',
    petLibDrawThumbs: (card, pkgs) => { drawCalls.push(Array.prototype.slice.call(pkgs).map((p) => p.key)); },
    petLibCtlInput: () => {},
    petLibCtlChange: () => {},
    petLibPendingAddCount: () => 0,
    petLibRemoveAsk: (key) => { ctx.__removed = key; },
    zuPetLibOpenModal: () => {},
    zuMascotMountPreview: (stage, pose) => { previewCalls.mount.push([stage, pose]); },
    zuMascotStopPreview: () => { previewCalls.stop += 1; },
    zuMascotMasterOf: () => true,
    zuPetClient: client,
    zuPetMenu: { open(o) { menuCalls.push(o); return { close() {} }; }, close() {}, isOpen: () => false },
    zuPetQuota: { previewSet: (v) => { previewCalls.quota.push(v); } },
    setTimeout: () => 0, clearTimeout: () => {},
    __drawCalls: drawCalls, __setCfgCalls: setCfgCalls, __preview: previewCalls, __menu: menuCalls, __client: client,
  };
  ctx.L = (zh, en) => (ctx.state.lang === 'en' ? en : zh);
  Object.assign(ctx, over || {});
  return ctx;
}
function load(ctx) { vm.runInNewContext(SRC, ctx, { filename: '05-pet-center-ui.js' }); }

function pkg(key, fmt) {
  return { key, provider: 'petdex', id: key.replace(/^petdex-/, ''), displayName: 'Pet ' + key.slice(-1).toUpperCase(), author: 'a', license: null, format: fmt || 1, atlas: { sha256: 'b'.repeat(64) } };
}
function seedList(list, n, fmtFn) {
  list.children = [];
  for (let i = 0; i < n; i++) {
    const it = mkEl('div', 'zu-pet-item');
    it.setAttribute('data-key', 'petdex-p' + i);
    it.setAttribute('data-enabled', '0');
    const meta = mkEl('span', 'zu-pet-meta');
    meta.appendChild(mkEl('span', 'zu-pet-name'));
    meta.appendChild(mkEl('span', 'zu-pet-sub'));
    it.appendChild(meta);
    const tog = mkEl('button', 'zu-pet-act');
    tog.setAttribute('data-act', 'toggle');
    tog.setAttribute('aria-pressed', 'false');
    it.appendChild(tog);
    const rm = mkEl('button', 'zu-pet-act zu-pet-danger');
    rm.setAttribute('data-act', 'remove');
    it.appendChild(rm);
    list.appendChild(it);
  }
}

/* ---------- 静态纪律 ---------- */
test('分片静态纪律：顶层零副作用、禁词、无内联 svg、形参不叫 body、命名前缀', () => {
  assert.ok(!/\n\s*(const|let)\s/.test(SRC), '顶层只允许 var/function');
  assert.ok(!SRC.includes('setInterval(') && !SRC.includes('createVisibleInterval('), '禁词（含注释）');
  assert.ok(!SRC.includes('<svg'), '图标一律 zuIcon，不写内联 svg');
  assert.ok(!SRC.includes('(body'), 'JS 形参不叫 body');
  const sandbox = {};
  vm.runInNewContext(SRC, sandbox, { filename: '05-pet-center-ui.js' });
  for (const k of Object.keys(sandbox)) assert.ok(/^(petCenter|zuPetCenter|ZU_PET_CENTER)/.test(k), '顶层名带分片前缀: ' + k);
});

/* ---------- Tab 状态机 ---------- */
test('默认 manage；setTab 合法值切换、非法值忽略；getTab 回读', () => {
  const ctx = mkCtx(); load(ctx);
  assert.equal(ctx.zuPetCenter.getTab(), 'manage', '默认管理');
  ctx.zuPetCenter.setTab('preview');
  assert.equal(ctx.zuPetCenter.getTab(), 'preview');
  ctx.zuPetCenter.setTab('settings');
  assert.equal(ctx.zuPetCenter.getTab(), 'settings');
  ctx.zuPetCenter.setTab('nope');
  assert.equal(ctx.zuPetCenter.getTab(), 'settings', '非法值忽略');
  ctx.zuPetCenter.setTab('manage');
  assert.equal(ctx.zuPetCenter.getTab(), 'manage');
});

test('setTab("preview") 经 zuMascotMountPreview 启动预览；setTab("manage") 立即停止；返回管理不重启', () => {
  const ctx = mkCtx(); load(ctx);
  const { sec, stage } = makeSection(ctx);
  ctx.zuPetCenter.sync(sec);
  ctx.zuPetCenter.setTab('preview');
  assert.equal(ctx.__preview.mount.length, 1, '进入预览 Tab 启动一次');
  assert.equal(ctx.__preview.mount[0][0], stage, '舞台是当前 pane 的预览舞台');
  ctx.zuPetCenter.setTab('manage');
  assert.ok(ctx.__preview.stop >= 1, '离开预览立即停止');
  const mounts = ctx.__preview.mount.length;
  ctx.zuPetCenter.sync(sec);   // 返回管理后的日常 sync 不重启预览
  assert.equal(ctx.__preview.mount.length, mounts, '返回管理页不重启预览');
});

test('语言重建保留当前 Tab 但不启动预览：全新 DOM 上 sync 恢复 pane 显隐并释放旧预览', () => {
  const ctx = mkCtx(); load(ctx);
  const s1 = makeSection(ctx);
  ctx.zuPetCenter.sync(s1.sec);
  ctx.zuPetCenter.setTab('preview');
  const stops0 = ctx.__preview.stop;
  // 语言重建：新 section 元素（旧 DOM 整体丢弃）
  const s2 = makeSection(ctx);
  s2.sec.appendChild(s2.root);
  const mounts0 = ctx.__preview.mount.length;
  ctx.zuPetCenter.sync(s2.sec);
  assert.equal(ctx.zuPetCenter.getTab(), 'preview', 'Tab 保留');
  assert.equal(ctx.__preview.mount.length, mounts0, 'sync 不启动预览');
  assert.ok(ctx.__preview.stop >= stops0 + 1, '旧预览释放');
  const panes = s2.root.querySelectorAll('.zu-pet3-pane');
  const active = panes.filter((p) => !p.hidden);
  assert.equal(active.length, 1, '恰好一个活动 pane');
  assert.equal(active[0].getAttribute('data-pane'), 'preview', '预览 pane 可见');
  const tabs = s2.root.querySelectorAll('.zu-pet3-tab');
  assert.equal(tabs.filter((t) => t.getAttribute('aria-selected') === 'true').length, 1, '恰好一个选中 Tab');
  assert.equal(tabs[1].getAttribute('aria-selected'), 'true', '选中的是预览 Tab');
});

/* ---------- 列表：分页 / 搜索 / 筛选 / 钳页 / 过滤空态 ---------- */
function setupManage(ctx, n, enabledIdx) {
  const s = makeSection(ctx);
  seedList(s.list, n);
  ctx.__client.packages = [];
  for (let i = 0; i < n; i++) ctx.__client.packages.push(pkg('petdex-p' + i, i % 2 === 0 ? 1 : 2));
  (enabledIdx || []).forEach((i) => { s.list.children[i].setAttribute('data-enabled', '1'); s.list.children[i].querySelector('.zu-pet-act').setAttribute('aria-pressed', 'true'); ctx.__client.config.enabledCustomIds.push('petdex-p' + i); });
  ctx.zuPetCenter.sync(s.sec);
  return s;
}
const visibleItems = (s) => s.list.children.filter((it) => !it.hidden);

test('分页：>6 只每页 6，页码与翻页；≤6 只隐藏分页；删除后钳页', () => {
  const ctx = mkCtx(); load(ctx);
  const s = setupManage(ctx, 8);
  assert.equal(visibleItems(s).length, 6, '第一页 6 只');
  assert.equal(s.pager.hidden, false, '分页可见');
  assert.ok(s.pager.querySelector('.zu-pet3-pageinfo').textContent.indexOf('1 / 2') >= 0, '页码 1 / 2');
  s.pager.querySelector('.zu-pet3-pg-next').dispatch('click');
  assert.equal(visibleItems(s).length, 2, '第二页 2 只');
  assert.ok(s.pager.querySelector('.zu-pet3-pageinfo').textContent.indexOf('2 / 2') >= 0);
  // 删除 3 只（剩 5）→ 钳回第一页
  ctx.__client.packages = ctx.__client.packages.slice(0, 5);
  ctx.zuPetCenter.sync(s.sec);
  assert.ok(s.pager.querySelector('.zu-pet3-pageinfo').textContent.indexOf('1 / 1') >= 0, '钳页');
  assert.equal(visibleItems(s).length, 5);
  // ≤6 只隐藏分页
  ctx.__client.packages = ctx.__client.packages.slice(0, 4);
  ctx.zuPetCenter.sync(s.sec);
  assert.equal(s.pager.hidden, true, '≤6 只隐藏分页');
});

test('搜索（名称/ID 不区分大小写）与筛选（上场/休息/V1/V2）：过滤重置页码；过滤空态提示', () => {
  const ctx = mkCtx(); load(ctx);
  const s = setupManage(ctx, 8);
  s.pager.querySelector('.zu-pet3-pg-next').dispatch('click');
  const search = s.card.querySelectorAll('.zu-pet3-search')[0] || null;
  assert.ok(search, '搜索框存在');
  search.value = 'P3';   // displayName "Pet p4"? 名称含 p 大小写不敏感；ID petdex-p3
  search.dispatch('input');
  const vis = visibleItems(s);
  assert.equal(vis.length, 1, '命中一只');
  assert.equal(vis[0].getAttribute('data-key'), 'petdex-p3', '按 ID 命中');
  assert.ok(s.pager.querySelector('.zu-pet3-pageinfo').textContent.indexOf('1 / 1') >= 0, '过滤后页码重置');
  search.value = 'zzz-no-hit';
  search.dispatch('input');
  assert.equal(visibleItems(s).length, 0);
  assert.equal(s.card.querySelectorAll('.zu-pet3-filtered-empty')[0].hidden, false, '过滤空态可见');
  search.value = '';
  search.dispatch('input');
  // 筛选：上场（enabled）
  s.list.children[0].setAttribute('data-enabled', '1');
  ctx.__client.config.enabledCustomIds = ['petdex-p0'];
  const filter = s.card.querySelectorAll('.zu-pet3-filter')[0];
  assert.ok(filter, '筛选下拉存在');
  filter.value = 'active';
  filter.dispatch('change');
  const visA = visibleItems(s);
  assert.equal(visA.length, 1);
  assert.equal(visA[0].getAttribute('data-key'), 'petdex-p0');
  filter.value = 'v2';
  filter.dispatch('change');
  assert.equal(visibleItems(s).length, 4, 'V2 一半');
  filter.value = 'v1';
  filter.dispatch('change');
  assert.equal(visibleItems(s).length, 4, 'V1 一半');
  filter.value = 'rest';
  filter.dispatch('change');
  assert.equal(visibleItems(s).length, 6, '休息=未启用（7 只，首页 6）');
  assert.ok(s.pager.querySelector('.zu-pet3-pageinfo').textContent.indexOf('7') >= 0, '计数含总数 7');
  filter.value = 'all';
  filter.dispatch('change');
  assert.equal(visibleItems(s).length, 6, '全部（8 只仍按页，首页 6）');
  assert.ok(s.pager.querySelector('.zu-pet3-pageinfo').textContent.indexOf('8') >= 0, '计数含总数 8');
});

test('缩略图只挂当前页：petLibDrawThumbs 被包装，调用只收到当前页 pkgs', () => {
  const ctx = mkCtx(); load(ctx);
  const s = setupManage(ctx, 8);
  assert.equal(ctx.petLibDrawThumbs.__zuPet3Paged, true, '包装标记');
  ctx.__drawCalls.length = 0;
  const allPkgs = ctx.__client.packages.slice();
  ctx.petLibDrawThumbs(s.card, allPkgs);
  assert.deepEqual(ctx.__drawCalls[0], ['petdex-p0', 'petdex-p1', 'petdex-p2', 'petdex-p3', 'petdex-p4', 'petdex-p5'], '只传当前页 6 只');
  s.pager.querySelector('.zu-pet3-pg-next').dispatch('click');
  ctx.__drawCalls.length = 0;
  ctx.petLibDrawThumbs(s.card, allPkgs);
  assert.deepEqual(ctx.__drawCalls[0], ['petdex-p6', 'petdex-p7'], '翻页后是新一页');
});

/* ---------- 行「更多」菜单 ---------- */
test('行尾更多菜单：注入 .zu-pet3-more；移除走 petLibRemoveAsk；单宠预览记住 solo 并切预览 Tab；缺失门面 disabled+reason', () => {
  const ctx = mkCtx(); load(ctx);
  const s = setupManage(ctx, 2, [0]);
  const more = s.list.children[0].querySelector('.zu-pet3-more');
  assert.ok(more, '更多按钮已注入');
  assert.ok(s.list.children[0].querySelector('.zu-pet-danger').hidden, '原常驻移除按钮隐藏（收进菜单）');
  more.dispatch('click');
  assert.equal(ctx.__menu.length, 1, 'zuPetMenu.open 调用');
  const opts = ctx.__menu[0];
  const ids = opts.items.map((it) => it.id);
  assert.ok(ids.indexOf('primary') >= 0 && ids.indexOf('preview') >= 0 && ids.indexOf('persona') >= 0 && ids.indexOf('sleepset') >= 0 && ids.indexOf('remove') >= 0 && ids.indexOf('detail') >= 0, '六项齐全');
  assert.equal(opts.items[0].disabled, true, '无 zuPetBhv：设为主伙伴禁用');
  assert.ok(opts.items[0].reason && opts.items[0].reason.indexOf('需更新') >= 0, '中性 reason');
  // 选择单宠预览
  opts.onSelect('preview');
  assert.equal(ctx.zuPetCenter.getTab(), 'preview', '切到预览 Tab');
  // 移除
  more.dispatch('click');
  ctx.__menu[1].onSelect('remove');
  assert.equal(ctx.__removed, 'petdex-p0', '移除走 petLibRemoveAsk（zuConfirm 在其内部）');
});

/* ---------- 单宠 solo ---------- */
test('solo 应用：在阵容内隐藏其它 actor；未上场素材回退静态帧并标注；清空恢复', () => {
  const ctx = mkCtx(); load(ctx);
  const s = makeSection(ctx);
  const mkActor = (sp) => { const a = mkEl('div', 'zu-mascot-actor'); a.setAttribute('data-species', sp); s.stage.appendChild(a); return a; };
  const g = mkActor('g'); const c = mkActor('c'); const px = mkActor('petdex-p1');
  ctx.zuPetCenter.sync(s.sec);
  s.solo.value = 'native:g';
  s.solo.dispatch('change');
  assert.equal(g.hidden, false, '目标可见');
  assert.equal(c.hidden, true, '其它隐藏');
  assert.equal(px.hidden, true, '其它隐藏');
  s.solo.value = '';
  s.solo.dispatch('change');
  assert.equal(g.hidden, false && c.hidden, false, '清空恢复（阵容）');
  assert.equal(px.hidden, false, '清空恢复');
  // 未上场素材：静态回退（无 adapter 时只出标注，不抛错）
  ctx.__client.packages = [pkg('petdex-p9', 2)];
  s.solo.value = 'petdex-p9';
  s.solo.dispatch('change');
  const note = s.stage.querySelectorAll('.zu-pet3-solo-note');
  assert.ok(note.length >= 1, '静态预览标注出现');
  s.solo.value = '';
  s.solo.dispatch('change');
  ctx.zuPetCenter.stopPreview();
});

/* ---------- 经典合计 ---------- */
test('经典合计：原生 g..w 各 1、mini 组按 3 计 + 已启用第三方，上限 16', () => {
  const ctx = mkCtx(); load(ctx);
  const s = makeSection(ctx);
  ctx.state.mascotRoster = { g: 1, c: 1, m: 1 };
  ctx.__client.config.enabledCustomIds = ['petdex-a', 'petdex-b'];
  ctx.zuPetCenter.sync(s.sec);
  const t = s.classic.querySelector('.zu-pet3-actor-total').textContent;
  assert.ok(t.indexOf('7/16') >= 0, '1+1+3+2=7：' + t);
});

/* ---------- 行为配置守卫与依赖禁用 ---------- */
test('无 zuPetBhv：行为控件禁用 + 中性提示；有 zuPetBhv：值回填、依赖关闭子控件禁用且值保留、setCfg 点路径', () => {
  const ctx = mkCtx(); load(ctx);
  const s = makeSection(ctx);
  ctx.zuPetCenter.sync(s.sec);
  const bubble = s.settings.querySelectorAll('.zu-pet3-chk').filter((el) => el.getAttribute('data-bcfg') === 'work.bubble')[0];
  assert.equal(bubble.disabled, true, '缺门面禁用');
  assert.ok(s.settings.textContent.indexOf('需更新主进程') >= 0 || s.settings.querySelectorAll('.zu-pet3-hint').length >= 1, '中性提示');

  const bhvDoc = { work: { enabled: false, bubble: true, showTaskDetails: false }, balance: { enabled: true, lowThreshold: 20 }, physics: { preset: 'bouncy', enabled: true, freeThrow: false }, sleep: { dreamEnabled: true }, whisper: { mode: 'normal', autoAI: false, dailyMax: 20 } };
  const ctx2 = mkCtx({
    zuPetBhv: {
      cfg: () => bhvDoc,
      setCfg: (patch, done) => { ctx2.__setCfgCalls.push(patch); if (done) done({}); },
      onCfg: () => () => {},
      previewSet: (o) => { ctx2.__preview.bhv.push(o); },
    },
  });
  load(ctx2);
  const s2 = makeSection(ctx2);
  ctx2.zuPetCenter.sync(s2.sec);
  const q = (cls, path) => s2.settings.querySelectorAll(cls).filter((el) => el.getAttribute && el.getAttribute('data-bcfg') === path)[0];
  assert.equal(q('.zu-pet3-chk', 'work.bubble').checked, true, '值回填');
  assert.equal(q('.zu-pet3-chk', 'work.bubble').disabled, true, 'work.enabled=false → bubble 禁用');
  assert.equal(q('.zu-pet3-chk', 'work.bubble').checked, true, '禁用但值保留');
  assert.equal(q('.zu-pet3-sel', 'physics.preset').value, 'bouncy', 'select 回填');
  assert.equal(q('.zu-pet3-range', 'balance.lowThreshold').disabled, false, 'balance.enabled=true → 阈值可用');
  q('.zu-pet3-chk', 'work.bubble').checked = false;
  q('.zu-pet3-chk', 'work.bubble').dispatch('change');
  assert.equal(ctx2.__setCfgCalls.length, 1, 'setCfg 恰一次');
  assert.deepEqual({ ...ctx2.__setCfgCalls[0] }, { 'work.bubble': false }, 'flat 点路径 patch');
});

/* ---------- 展示控件回填（搬入互动设置 Tab） ---------- */
test('展示控件在互动设置 Tab 回填：placement/scale/radius/hover/look/摆件；V1 禁环视并显示说明', () => {
  const ctx = mkCtx(); load(ctx);
  const s = makeSection(ctx);
  ctx.__client.config = { enabledCustomIds: ['petdex-p0'], placement: 'free', scalePercent: 120, radius: 300, hoverEnabled: false, lookEnabled: true, freePositions: {} };
  ctx.__client.packages = [pkg('petdex-p0', 1)];   // 仅 V1 启用
  ctx.zuPetCenter.sync(s.sec);
  const segBtns = s.settings.querySelectorAll('.zu-pet-seg-btn');
  assert.equal(segBtns.filter((b) => b.getAttribute('data-placement') === 'free' && b.getAttribute('aria-pressed') === 'true').length, 1, 'placement aria');
  const ranges = s.settings.querySelectorAll('.zu-pet-range');
  const scale = ranges.filter((r) => r.getAttribute('data-ctl') === 'scale')[0];
  const radius = ranges.filter((r) => r.getAttribute('data-ctl') === 'radius')[0];
  assert.equal(scale.value, '120');
  assert.equal(radius.value, '300');
  assert.equal(radius.disabled, true, 'V1 禁半径');
  assert.equal(s.settings.querySelectorAll('.zu-pet-looknote')[0].hidden, false, 'V1 显示说明');
  const chks = s.settings.querySelectorAll('.zu-pet-chk');
  assert.equal(chks.filter((c) => c.getAttribute('data-ctl') === 'hover')[0].checked, false, 'hover 回填');
  const hab = s.settings.querySelectorAll('.zu-mascot-habitat-enable')[0];
  assert.equal(hab.checked, true, '摆件回填（默认开）');
});

/* ---------- 通知 / 天气门面 ---------- */
test('zuPetNotify 存在时状态行与测试按钮可用；缺失时禁用+提示', () => {
  const ctx = mkCtx(); load(ctx);
  const s = makeSection(ctx);
  ctx.zuPetCenter.sync(s.sec);
  assert.equal(s.settings.querySelectorAll('.zu-pet3-notify-test')[0].disabled, true, '缺门面禁用');
  const ctx2 = mkCtx({
    zuPetNotify: {
      status: () => ({ supported: true, permission: 'granted' }),
      test: (cat, done) => { ctx2.__notifyTest = cat; if (done) done({ ok: true, shown: true }); },
    },
  });
  load(ctx2);
  const s2 = makeSection(ctx2);
  ctx2.zuPetCenter.sync(s2.sec);
  const btn = s2.settings.querySelectorAll('.zu-pet3-notify-test')[0];
  assert.equal(btn.disabled, false, '门面在即可用');
  btn.dispatch('click');
  assert.equal(ctx2.__notifyTest, 'goal', '测试通知按当前类别发起');
});

/* ---------- 预览 fixture 与停止释放 ---------- */
test('预览 fixture：额度滑块 → zuPetQuota.previewSet；睡眠按钮 → zuPetBhv.previewSet；stopPreview 复位', () => {
  const ctx = mkCtx(); load(ctx);
  const s = makeSection(ctx);
  ctx.zuPetCenter.sync(s.sec);
  const quota = s.preview.querySelectorAll('.zu-pet3-quota-range')[0];
  quota.value = '35';
  quota.dispatch('input');
  assert.deepEqual(ctx.__preview.quota, [35], '额度 fixture');
  s.preview.querySelectorAll('.zu-pet3-quota-clear')[0].dispatch('click');
  assert.deepEqual(ctx.__preview.quota, [35, null], '清除');
  const ctx2 = mkCtx({ zuPetBhv: { cfg: () => null, setCfg: () => {}, onCfg: () => () => {}, previewSet: (o) => { ctx2.__preview.bhv.push(o); } } });
  load(ctx2);
  const s2 = makeSection(ctx2);
  ctx2.zuPetCenter.sync(s2.sec);
  s2.preview.querySelectorAll('.zu-pet3-sleep-btn')[0].dispatch('click');
  assert.equal(ctx2.__preview.bhv.length, 1, '睡眠 fixture 触发');
  assert.equal(ctx2.__preview.bhv[0].sleepPhase, 'enter', '睡眠 start');
  ctx2.zuPetCenter.stopPreview();
  assert.equal(ctx2.__preview.bhv[ctx2.__preview.bhv.length - 1].sleepPhase, null, '停止时复位睡眠');
  assert.equal(ctx2.__preview.quota[ctx2.__preview.quota.length - 1], null, '停止时复位额度');
});

/* ---------- 06 集成静态断言 ---------- */
test('06 骨架契约：三 Tab/搜索/筛选/分页/经典紧凑卡/31 个 data-pose/余额滑块/睡眠模拟/模拟标注；09/12 接线', () => {
  const s06 = readOverlayPart('06-instance-dom-and-styles.js');
  for (const cls of ['zu-pet3-tabs', 'zu-pet3-pane', 'zu-pet3-search', 'zu-pet3-filter', 'zu-pet3-pager', 'zu-pet3-classic', 'zu-pet3-solo-sel', 'zu-pet3-quota-range', 'zu-pet3-sleep-btn', 'zu-pet3-simnote', 'zu-mascot-preview-stage', 'zu-pet-card', 'zu-pet-status']) {
    assert.ok(s06.includes(cls), '06 含 ' + cls);
  }
  const poses = s06.match(/data-pose="([a-zA-Z-]+)"/g) || [];
  const vals = poses.map((m) => m.replace(/data-pose="|"/g, ''));
  for (const need of ['idle', 'idle-look', 'idle-wave', 'idle-laptop', 'walk', 'thinking', 'typing', 'building', 'compacting', 'music', 'conducting', 'happy', 'glmCode', 'chroma', 'dragonFlame', 'chaseDot', 'angry', 'slashPlan', 'slashLearnBulb', 'slashTeam', 'peek', 'notification', 'error', 'sleeping', 'waking', 'poke-left', 'poke-right', 'tickle', 'drag', 'squash']) {
    assert.ok(vals.indexOf(need) >= 0, 'data-pose 保留: ' + need);
  }
  const s09 = readOverlayPart('09-instance-settings-and-notes.js');
  assert.ok(s09.includes('zuPetCenter.sync'), '09 syncPanel 调 zuPetCenter.sync');
  assert.ok(s09.includes('zuPetCenter.setTab("manage")'), '进入分区/全新打开回管理 Tab');
  const s12 = readOverlayPart('12-instance-mount-and-boot.js');
  assert.ok(s12.includes('zuPetCenterBoot'), '12 boot 挂 zuPetCenterBoot');
});

/* ---------- boot 推送重 sync 与 dispose ---------- */
test('boot：订阅 zuPetClient 推送（view/config）→ 重 sync；dispose 退订并停预览', () => {
  const ctx = mkCtx(); load(ctx);
  const s = makeSection(ctx);
  ctx.zuPetCenter.sync(s.sec);
  ctx.zuPetCenterBoot();
  assert.equal(ctx.__client.subs.length, 1, '已订阅');
  ctx.zuPetCenterBoot();   // 幂等
  assert.equal(ctx.__client.subs.length, 1, '幂等');
  ctx.__drawCalls.length = 0;
  ctx.__client.subs[0]({ kind: 'view' });
  assert.ok(ctx.__drawCalls.length >= 1, '推送触发重 sync（缩略图补挂当前页）');
  ctx.zuPetCenter.setTab('preview');
  ctx.zuPetCenter.dispose();
  assert.equal(ctx.__client.subs.length, 0, '退订');
  assert.ok(ctx.__preview.stop >= 1, 'dispose 停预览');
});

/* ---------- 集成（主 Agent）：F 天气面板挂载、固定模型文本行、聊天背景授权 ---------- */
test('集成：zuPetEnv 在场时挂完整天气面板并收起回退行；缺席时回退行可见', () => {
  const mounted = [];
  const ctx = mkCtx({
    zuPetEnv: {
      mountSettings(el) { mounted.push(el); el.appendChild(mkEl('div', 'zu-pet3-env')); return el.firstChild; },
      unmountSettings() { ctx.__unmounted = (ctx.__unmounted || 0) + 1; },
      status: () => ({ supported: true, ready: false, busy: false, state: 'idle', view: null }),
      query() {},
    },
  });
  load(ctx);
  const s = makeSection(ctx);
  ctx.zuPetCenter.sync(s.sec);
  const host = s.settings.querySelectorAll('.zu-pet3-env-host')[0];
  const fb = s.settings.querySelectorAll('.zu-pet3-env-fallback')[0];
  assert.ok(host && fb, '挂载点与回退容器都在骨架里');
  assert.equal(mounted.length, 1, 'F 面板挂到挂载点');
  assert.strictEqual(mounted[0], host, '挂载点就是 .zu-pet3-env-host');
  assert.equal(host.querySelectorAll('.zu-pet3-env').length, 1, '面板盒在挂载点内');
  assert.equal(fb.hidden, true, 'F 在场：回退行收起（同一组键不出两套控件）');
  const ctx0 = mkCtx();
  load(ctx0);
  const s0 = makeSection(ctx0);
  ctx0.zuPetCenter.sync(s0.sec);
  const fb0 = s0.settings.querySelectorAll('.zu-pet3-env-fallback')[0];
  assert.ok(fb0 && !fb0.hidden, 'F 缺席：回退行可见');
  assert.ok(s0.settings.querySelectorAll('.zu-pet3-env-host').length === 1 && s0.settings.querySelectorAll('.zu-pet3-env').length === 0, 'F 缺席：挂载点留空');
});

test('集成：固定模型文本行回填与提交（trim；清空 = null）；聊天背景授权开关在场', () => {
  const bhvDoc = {
    chat: { mode: 'fixed', providerId: 'account:bigmodel-individual-coding-plan', modelId: 'GLM-5.4', historyRounds: 6, outputLimit: 512 },
    weather: { chatContextConsent: false },
  };
  const ctx = mkCtx({
    zuPetBhv: {
      cfg: () => bhvDoc,
      setCfg: (patch, done) => { ctx.__setCfgCalls.push(patch); if (done) done({ ok: true }); },
      onCfg: () => () => {},
    },
  });
  load(ctx);
  const s = makeSection(ctx);
  ctx.zuPetCenter.sync(s.sec);
  const q = (cls, path) => s.settings.querySelectorAll(cls).filter((el) => el.getAttribute && el.getAttribute('data-bcfg') === path)[0];
  const prov = q('.zu-pet3-text', 'chat.providerId');
  const mid = q('.zu-pet3-text', 'chat.modelId');
  assert.ok(prov && mid, '固定模型的供应商/模型名两行在场（否则「固定模型」无处可选）');
  assert.deepEqual([prov.value, mid.value, prov.disabled], ['account:bigmodel-individual-coding-plan', 'GLM-5.4', false], '文本回填');
  mid.value = '  GLM-5.3-FlashX  ';
  mid.dispatch('change');
  assert.deepEqual({ ...ctx.__setCfgCalls[0] }, { 'chat.modelId': 'GLM-5.3-FlashX' }, '首尾空白不入库');
  prov.value = '   ';
  prov.dispatch('change');
  assert.deepEqual({ ...ctx.__setCfgCalls[1] }, { 'chat.providerId': null }, '清空 = null（可空字符串路径）');
  const cc = q('.zu-pet3-chk', 'weather.chatContextConsent');
  assert.ok(cc, '聊天背景授权开关在场（F 的面板只有查询/IP 两项同意）');
  assert.equal(cc.checked, false);
});

test('集成：模板骨架含天气面板挂载点、聊天背景授权开关与固定模型两行（文本行）', () => {
  const ctx = mkCtx(); load(ctx);
  const html = ctx.zuPetCenterSettingsHtml();
  assert.ok(html.indexOf('class="zu-pet3-env-host"') > 0, '挂载点');
  assert.ok(html.indexOf('class="zu-pet3-env-fallback"') > 0, '回退容器');
  assert.ok(html.indexOf('data-bcfg="weather.chatContextConsent"') > 0, '聊天背景授权开关');
  assert.ok(/class="zu-pet3-text"[^>]*data-bcfg="chat\.providerId"/.test(html) && /class="zu-pet3-text"[^>]*data-bcfg="chat\.modelId"/.test(html), '固定模型文本行');
  assert.ok(html.indexOf('class="zu-pet3-env-host"') < html.indexOf('class="zu-pet3-env-fallback"'), '挂载点在回退容器之前');
});
