'use strict';
/* 05-pet-center-ui 分片测试（specs/smart-pet-center-ui.md）：三 Tab 紧凑设置中心。
 * 覆盖：静态纪律、默认 manage / setTab/getTab、预览只在活动 Tab（切换启动/离开停止/语言重建保留 Tab
 * 不启动预览）、分页/搜索/筛选/钳页/过滤空态、缩略图只挂当前页（petLibDrawThumbs 包装）、
 * 行「更多」菜单（disabled+reason / 单宠预览接线 / 移除走 petLibRemoveAsk）、轻量对话框（Esc / 挂载后初始焦点 /
 * 焦点回流 / 人设草稿守卫 / 名字随语言，v626）、单宠 solo 应用与
 * 未上场静态回退（含 loadAsset 同步回执）、原生 solo 按种类名对号（舞台 data-species 取自真代码）、观察器不自激、经典合计 /16（mini=3）、
 * 发送测试通知（结果反馈 / 伙伴演出同款气泡与动作 / 设置弹框临时让位与收场）、
 * 「聊天模型」一个下拉（跟随 + 按供应商分组的可用模型；三键联动写回；已存一对不在列表时原样显示；列表拉取的缓存/退避/能力缺席/dispose）、
 * 数值滑块跟 schema 上下界 + 实时读数 + AI 碎碎念日上限不受开关限制、行为配置守卫与依赖禁用值保留、展示控件回填（搬入
 * 互动设置 Tab）、通知/天气/聊天门面守卫、boot 推送重 sync、dispose。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, readOverlayPart } = require('./helpers/overlay-extract.cjs');
const vm = require('node:vm');

const SRC = readOverlayPart('05-pet-center-ui.js');

/* 舞台 actor 的 data-species 与身份键的对应关系从 05-pixel-mascot.js 的真代码取，不手抄（v590 教训：
 * 旧用例给 actor 种的是阵容键 'g'/'c'，真机是种类名 'glm'/'clawd'，原生 solo 永远对不上却全绿）。 */
const MASCOT_SRC = readOverlayPart('05-pixel-mascot.js');
const TABLE_SRC = /\n\s*var (ZU_MASCOT_PETKEY_NATIVE = \{[^}]*\});/.exec(MASCOT_SRC)[1];
function mascotFnSrc(name) {
  const a = MASCOT_SRC.indexOf('\n  function ' + name + '(');
  assert.ok(a >= 0, '05-pixel-mascot.js 里有 ' + name);
  return MASCOT_SRC.slice(a, MASCOT_SRC.indexOf('\n  function ', a + 1));
}
const REAL = vm.runInNewContext('var ' + TABLE_SRC + ';\n' + mascotFnSrc('zuMascotActorPetKey') +
  '\n;({ table: ZU_MASCOT_PETKEY_NATIVE, actorPetKey: zuMascotActorPetKey })', {});
/* 真机上舞台有哪些原生（即 data-species 的取值）：真代码 zuMascotNativeList 按阵容给出。它读自由变量 state，按次求值 */
const realNativeList = (roster) => vm.runInNewContext('var state = { mascotRoster: roster };\n' + mascotFnSrc('zuMascotNativeList') + '\n;zuMascotNativeList()', { roster });

/* ---------- 迷你 DOM（类选择器树扫描；与分片「只用 .cls 简单选择器」的约定互锁） ---------- */
let seq = 0;
let childListHook = null;   /* 子节点变化钩子（appendChild / remove / innerHTML=）：默认不挂，假 MutationObserver 用例才挂 */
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
    parentElement: { get() { return el._parent; } },   /* 对话框摘根走 parentElement（真机与 parentNode 同一节点） */
    isConnected: { get() { return true; } },
    innerHTML: { get() { return ''; }, set() { el.children = []; if (childListHook) childListHook(el); } },
  });
  el.classList = {
    contains(c) { return (' ' + (el.attrs['class'] || '') + ' ').indexOf(' ' + c + ' ') >= 0; },
    add(c) { if (!el.classList.contains(c)) el.attrs['class'] = (el.attrs['class'] ? el.attrs['class'] + ' ' : '') + c; },
    remove(c) { el.attrs['class'] = ((' ' + (el.attrs['class'] || '') + ' ').replace(' ' + c + ' ', ' ')).trim(); },
  };
  el.setAttribute = (k, v) => { el.attrs[k] = String(v); };
  el.getAttribute = (k) => (k in el.attrs ? el.attrs[k] : null);
  el.removeAttribute = (k) => { delete el.attrs[k]; };
  /* 子节点变化钩子：默认不挂；假 MutationObserver 用例靠它得知 childList 变化并投递回调（真实观察器只看 childList） */
  el.appendChild = (c) => { el.children.push(c); c._parent = el; if (childListHook) childListHook(el); return c; };
  el.remove = () => { if (el._parent) { const p = el._parent; const i = p.children.indexOf(el); if (i >= 0) p.children.splice(i, 1); el._parent = null; if (childListHook) childListHook(p); } };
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
    (function walk(n) { Array.prototype.forEach.call(n.children || [], (c) => { if (cls != null && c.classList && c.classList.contains(cls)) out.push(c); walk(c); }); })(el);   // children 可能是 HTMLCollection 形状（withHtmlCollectionChildren），不能假定数组
    return out;
  };
  el.querySelector = (s) => el.querySelectorAll(s)[0] || null;
  Object.assign(el, props || {});
  return el;
}

/* v593「聊天模型」一个下拉的真实行结构：label.zu-pet3-row > select.zu-pet3-modelsel + span > em.zu-pet3-modelsel-note。
 * select.value 按真实浏览器语义：只接受当前选项里存在的值（optgroup 内的也算），否则落空串——迷你 DOM 的 value 是裸属性，
 * 不这么实现就测不出「选中项其实不在选项里」。__flat() 把 option 摊平（组内的也按顺序列出）。 */
function mkModelRow() {
  const sel = mkEl('select', 'zu-pet3-modelsel');
  let raw = '';
  const flat = () => { const out = []; sel.children.forEach((c) => { if (c.tagName === 'OPTGROUP') c.children.forEach((o) => out.push(o)); else out.push(c); }); return out; };
  Object.defineProperty(sel, 'value', { configurable: true, get() { return raw; }, set(v) { raw = flat().some((o) => o.value === String(v)) ? String(v) : ''; } });
  sel.__flat = flat;
  const row = mkEl('label', 'zu-pet3-row'); row.appendChild(sel);
  const sp = mkEl('span'); const note = mkEl('em', 'zu-pet3-modelsel-note'); sp.appendChild(note); row.appendChild(sp);
  return row;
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
  ctl2.appendChild(mkEl('span', 'zu-pet3-notify-status zu-pet3-notify-result'));   // v591：发送结果反馈位
  /* 聊天背景授权开关（集成期补入模板） */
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
  sc3.appendChild(mkEl('div', 'zu-pet3-chat-status'));   /* 「聊天与人设」摘要行（模板里紧邻下拉之前） */
  sc3.appendChild(mkModelRow());   /* v593：「聊天模型」一个下拉（高级配置 › 聊天与人设的首行） */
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
    ZU_MASCOT_PETKEY_NATIVE: REAL.table,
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
test('分片静态纪律：宠物各分片不得对 .children 直接用数组方法（HTMLCollection 没有 slice/map/forEach，真机抛错且被守卫吞掉）', () => {
  const dir = path.join(ROOT, 'src', 'overlay');
  const parts = fs.readdirSync(dir).filter((n) => /^05-pet-.*\.js$/.test(n) || n === '05-pixel-mascot.js').sort();
  assert.ok(parts.length >= 10, '宠物分片清单要能被读到：' + parts.length);
  for (const f of parts) {
    const src = readOverlayPart(f);
    assert.ok(!/\.children\.(slice|map|forEach|filter|find|some|every|reduce)\(/.test(src), f + ': el.children 是 HTMLCollection，先 Array.prototype.slice.call 再用');
  }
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

/* ---------- 轻量对话框（v626 每日巡检 WDA-100 / WDA-101）：Esc / 初始焦点 / 焦点回流 / 人设草稿守卫 ---------- */
/* 焦点记录：迷你 DOM 的 focus() 只计数，反映不出「调 focus 那一刻元素在不在文档里」。这里把 focus 换成
 * 记下当时是否已挂在 body 下——实现把 focus 写在 appendChild 之前就会留下 detached（真机上挂载前调 focus 不生效）。 */
function withFocusLog(ctx) {
  const doc = ctx.document, mk = doc.createElement, log = [];
  doc.createElement = (t) => {
    const el = mk(t);
    el.focus = () => { el.focusCount += 1; doc.activeElement = el; let n = el; while (n && n !== doc.body) n = n._parent; log.push({ el, inDoc: n === doc.body }); };
    return el;
  };
  return log;
}
function mkBhv(ctx, bhvDoc) {
  ctx.__setCfgCalls = [];
  return { cfg: () => bhvDoc, setCfg: (patch, done) => { ctx.__setCfgCalls.push(patch); if (done) done({}); }, onCfg: () => () => {}, previewSet() {}, sleepState: () => 'awake' };
}
const dlgRoot = (ctx) => ctx.document.body.children.filter((c) => c.classList.contains('zu-pet3-dlg'))[0] || null;
function openDlg(ctx, s, row, action) {   /* 走真实入口：行尾「更多」→ 菜单项 → petCenterRowAction；返回 opener */
  const more = s.list.children[row].querySelector('.zu-pet3-more');
  more.dispatch('click');
  ctx.__menu[ctx.__menu.length - 1].onSelect(action);
  return more;
}
const btnByText = (root, text) => root.querySelectorAll('.zu-pet3-dlgbtn').filter((b) => b.textContent === text)[0];
function escEv(stopped) { return { preventDefault() { stopped.n += 1; }, stopPropagation() { stopped.n += 1; } }; }

test('对话框 Esc 可关（WDA-100）：在场期间挂 document 捕获 keydown，Escape 摘根并摘监听；IME 组字态与其它键不动；关闭后不残留监听', () => {
  const ctx = mkCtx(); load(ctx);
  const s = setupManage(ctx, 2, [0]);
  openDlg(ctx, s, 0, 'detail');
  const root = dlgRoot(ctx);
  assert.ok(root, '详情对话框已挂到 body');
  assert.equal((ctx.document.listeners.keydown || []).length, 1, '在场期间恰一个 keydown 监听');
  ctx.document.dispatch('keydown', { key: 'a' });
  assert.equal(dlgRoot(ctx), root, '其它键不关');
  const stopped = { n: 0 };
  ctx.document.dispatch('keydown', Object.assign({ key: 'Escape', isComposing: true }, escEv(stopped)));
  ctx.document.dispatch('keydown', Object.assign({ key: 'Escape', keyCode: 229 }, escEv(stopped)));
  assert.equal(dlgRoot(ctx), root, 'IME 组字态的 Esc 归输入法，不关对话框');
  assert.equal(stopped.n, 0, '组字态不抢键（不 preventDefault / stopPropagation）');
  ctx.document.dispatch('keydown', Object.assign({ key: 'Escape' }, escEv(stopped)));
  assert.equal(dlgRoot(ctx), null, 'Escape 关掉对话框');
  assert.equal(stopped.n, 2, 'Escape 被对话框消费掉，不再冒到设置面板');
  assert.equal((ctx.document.listeners.keydown || []).length, 0, '关闭即摘监听');
  assert.equal(ctx.document.body.children.length, 0, '根已摘除');
  ctx.document.dispatch('keydown', { key: 'Escape' });   // 关闭后的 Esc 空转，不抛错
});

test('确认框在上层时让位（WDA-100）：petLibConfirmOpen 为真时 Esc 不关对话框、不抢事件；确认框关了以后才关', () => {
  const ctx = mkCtx(); load(ctx);
  const s = setupManage(ctx, 2, [0]);
  let confirmOpen = true;
  ctx.petLibConfirmOpen = () => confirmOpen;
  openDlg(ctx, s, 0, 'detail');
  const root = dlgRoot(ctx);
  const stopped = { n: 0 };
  ctx.document.dispatch('keydown', Object.assign({ key: 'Escape' }, escEv(stopped)));
  assert.equal(dlgRoot(ctx), root, '确认框在：对话框不动');
  assert.equal(stopped.n, 0, 'Esc 归确认框');
  confirmOpen = false;
  ctx.document.dispatch('keydown', Object.assign({ key: 'Escape' }, escEv(stopped)));
  assert.equal(dlgRoot(ctx), null, '确认框关了以后 Esc 才关对话框');
});

test('初始焦点在挂载之后落进卡片（WDA-100）：详情 = ✕、人设 = textarea、睡姿 = 第一个选项，三者调 focus 时都已在文档里', () => {
  const ctx = mkCtx(); load(ctx);
  ctx.zuPetBhv = mkBhv(ctx, { pets: {} });
  const s = setupManage(ctx, 2, [0]);
  const log = withFocusLog(ctx);
  openDlg(ctx, s, 0, 'detail');
  assert.equal(log.length, 1, '详情：恰一次 focus');
  assert.ok(log[0].inDoc, 'focus 发生在根挂到文档之后（挂载前调 focus 真机上不生效）');
  assert.ok(log[0].el.classList.contains('zu-pet3-dlgx'), '详情落 ✕');
  ctx.petCenterCloseDlg();
  log.length = 0;
  openDlg(ctx, s, 0, 'persona');
  assert.equal(log.length, 1, '人设：恰一次 focus');
  assert.ok(log[0].inDoc && log[0].el.tagName === 'TEXTAREA', '人设落 textarea，且在文档里');
  ctx.petCenterCloseDlg();
  log.length = 0;
  openDlg(ctx, s, 0, 'sleepset');
  assert.equal(log.length, 1, '睡姿也有初始焦点');
  assert.ok(log[0].inDoc && log[0].el.classList.contains('zu-pet3-dlgbtn'), '睡姿落第一个选项，且在文档里');
  ctx.petCenterCloseDlg();
});

test('关闭后焦点回到 opener（WDA-100）：✕ / 遮罩 / Esc / 保存 / 清除 / 睡姿选项都回流；opener 已脱离文档不回流；单例重开时先关的旧对话框不回流', () => {
  const ctx = mkCtx(); load(ctx);
  ctx.zuPetBhv = mkBhv(ctx, { pets: {} });
  const s = setupManage(ctx, 2, [0]);
  let more = openDlg(ctx, s, 0, 'detail');
  assert.equal(more.focusCount, 0, '打开不动 opener 的焦点');
  dlgRoot(ctx).querySelector('.zu-pet3-dlgx').dispatch('click');
  assert.equal(dlgRoot(ctx), null, '✕ 关闭');
  assert.equal(more.focusCount, 1, '✕ 关闭后焦点回到「更多」');
  more = openDlg(ctx, s, 0, 'detail');
  dlgRoot(ctx).dispatch('mousedown');   // 点遮罩（target = 根）
  assert.equal(dlgRoot(ctx), null, '点遮罩关闭');
  assert.equal(more.focusCount, 2, '遮罩关闭后回流');
  more = openDlg(ctx, s, 0, 'persona');
  dlgRoot(ctx).querySelector('.zu-pet3-dlgta').value = '新人设';
  btnByText(dlgRoot(ctx), '保存').dispatch('click');
  assert.equal(dlgRoot(ctx), null, '保存即关');
  assert.equal(more.focusCount, 3, '保存后回流');
  assert.deepEqual({ ...ctx.__setCfgCalls[0] }, { 'pets.petdex-p0.persona': '新人设' }, '保存写回');
  more = openDlg(ctx, s, 0, 'persona');
  btnByText(dlgRoot(ctx), '清除').dispatch('click');
  assert.equal(more.focusCount, 4, '清除后回流');
  assert.deepEqual({ ...ctx.__setCfgCalls[1] }, { 'pets.petdex-p0.persona': '' }, '清除写回空串');
  more = openDlg(ctx, s, 0, 'sleepset');
  dlgRoot(ctx).querySelector('.zu-pet3-dlgbtn').dispatch('click');
  assert.equal(more.focusCount, 5, '睡姿选项关闭后回流');
  more = openDlg(ctx, s, 0, 'detail');
  ctx.document.dispatch('keydown', { key: 'Escape' });
  assert.equal(more.focusCount, 6, 'Esc 关闭后回流');
  // opener 已被列表重绘摘掉：不往脱离文档的元素上还焦点
  let goneFocus = 0;
  ctx.petCenterDetailDlg('petdex-p1', { isConnected: false, focus() { goneFocus += 1; } });
  dlgRoot(ctx).querySelector('.zu-pet3-dlgx').dispatch('click');
  assert.equal(goneFocus, 0, 'opener 不在文档里就不回流');
  // 单例重开：旧对话框被新的顶掉时不回流（焦点马上转进新对话框）
  const openerA = { isConnected: true, focus() { goneFocus += 1; } };
  const openerB = { isConnected: true, focus() { goneFocus += 1; } };
  ctx.petCenterDetailDlg('petdex-p0', openerA);
  ctx.petCenterDetailDlg('petdex-p1', openerB);
  assert.equal(goneFocus, 0, '顶掉旧对话框不回流');
  ctx.zuPetCenter.dispose();
  assert.equal(dlgRoot(ctx), null, 'dispose 关掉对话框');
  assert.equal(goneFocus, 1, 'dispose 关闭时焦点回到当前对话框的 opener');
});

test('人设草稿守卫（WDA-101）：没改动时 Esc / 遮罩直接关；改动后先 zuConfirm，确认才关且不写配置；确认框在时 Esc 只归确认框；确认通道缺席时直接关', () => {
  const ctx = mkCtx(); load(ctx);
  ctx.zuPetBhv = mkBhv(ctx, { pets: {} });
  const confirms = [];
  ctx.zuConfirm = (title, desc, okText, onOk) => { confirms.push({ title, desc, okText, onOk }); };
  const s = setupManage(ctx, 2, [0]);
  openDlg(ctx, s, 0, 'persona');
  assert.ok(dlgRoot(ctx), '人设对话框已挂');
  ctx.document.dispatch('keydown', { key: 'Escape' });
  assert.equal(dlgRoot(ctx), null, '草稿没改：Esc 直接关');
  assert.equal(confirms.length, 0, '没改不动用确认');
  openDlg(ctx, s, 0, 'persona');
  let root = dlgRoot(ctx);
  const ta = root.querySelector('.zu-pet3-dlgta');
  ta.value = '新写的人设';
  ctx.document.dispatch('keydown', { key: 'Escape' });
  assert.equal(dlgRoot(ctx), root, '有未保存改动：Esc 不直接关');
  assert.equal(confirms.length, 1, '先弹确认');
  assert.ok(String(confirms[0].title).indexOf('未保存') >= 0, '确认标题点明「未保存」');
  assert.equal(ta.value, '新写的人设', '草稿还在');
  ctx.petLibConfirmOpen = () => true;   // 确认框还开着：Esc 归它（zuConfirm 自己的监听负责关）
  ctx.document.dispatch('keydown', { key: 'Escape' });
  assert.equal(dlgRoot(ctx), root, '确认框在时 Esc 不关对话框');
  assert.equal(confirms.length, 1, '不重复弹确认');
  ctx.petLibConfirmOpen = () => false;
  confirms[0].onOk();
  assert.equal(dlgRoot(ctx), null, '点「放弃」才关');
  assert.equal(ctx.__setCfgCalls.length, 0, '放弃不写配置');
  openDlg(ctx, s, 0, 'persona');
  dlgRoot(ctx).querySelector('.zu-pet3-dlgta').value = '又改了';
  dlgRoot(ctx).dispatch('mousedown');
  assert.equal(confirms.length, 2, '点遮罩同样先确认');
  assert.ok(dlgRoot(ctx), '对话框还在');
  confirms[1].onOk();
  ctx.zuPetBhv = mkBhv(ctx, { pets: { 'petdex-p0': { persona: '原本人设' } } });
  openDlg(ctx, s, 0, 'persona');
  assert.equal(dlgRoot(ctx).querySelector('.zu-pet3-dlgta').value, '原本人设', '打开回填已存人设');
  ctx.document.dispatch('keydown', { key: 'Escape' });
  assert.equal(dlgRoot(ctx), null, '已存人设没动：直接关');
  assert.equal(confirms.length, 2);
  // 确认通道缺席（旧代 / 极简夹具）：直接关，不困住用户
  const bare = mkCtx(); load(bare);
  bare.zuPetBhv = mkBhv(bare, { pets: {} });
  const sb = setupManage(bare, 2, [0]);
  openDlg(bare, sb, 0, 'persona');
  dlgRoot(bare).querySelector('.zu-pet3-dlgta').value = 'x';
  assert.doesNotThrow(() => bare.document.dispatch('keydown', { key: 'Escape' }));
  assert.equal(dlgRoot(bare), null, '没有 zuConfirm 时直接关');
});

test('dispose 关掉对话框并摘监听；热更旧代收到 Esc 自清', () => {
  const ctx = mkCtx(); load(ctx);
  const s = setupManage(ctx, 2, [0]);
  openDlg(ctx, s, 0, 'detail');
  assert.equal((ctx.document.listeners.keydown || []).length, 1);
  ctx.zuPetCenter.dispose();
  assert.equal(dlgRoot(ctx), null, 'dispose 关掉对话框');
  assert.equal((ctx.document.listeners.keydown || []).length, 0, '监听随之摘除');
  const st = mkCtx(); load(st);
  const s2 = setupManage(st, 2, [0]);
  openDlg(st, s2, 0, 'detail');
  st.stale = () => true;
  st.document.dispatch('keydown', { key: 'Escape' });
  assert.equal(dlgRoot(st), null, '旧代自清');
  assert.equal((st.document.listeners.keydown || []).length, 0);
});

test('「Claude 蟹」随界面语言（WDA-102）：预览对象下拉在英文界面给英文名；下拉与经典伙伴卡的名字都不得写死', () => {
  const ctx = mkCtx(); load(ctx);
  const s = makeSection(ctx);
  ctx.state.lang = 'en';
  ctx.zuPetCenter.sync(s.sec);
  const names = Array.prototype.slice.call(s.solo.children).map((o) => [o.value, o.textContent]);
  assert.deepEqual(names, [['', 'Current lineup'], ['native:g', 'GLM Xiaozhi'], ['native:c', 'Claude Crab'], ['native:k', 'Gemini Cat'], ['native:d', 'GPT White Dragon'], ['native:w', 'DeepSeek Whale'], ['native:m', 'Mini Crabs']], '六个原生选项都是英文名');
  assert.equal((SRC.match(/"native:[a-z]", L\(/g) || []).length, 6, '下拉的六项都经 L()');
  const s06 = readOverlayPart('06-instance-dom-and-styles.js');
  assert.equal((s06.match(/zu-pet3-cname">' \+ L\(/g) || []).length, 6, '经典伙伴六张卡的名字都经 L()（首帧 HTML）');
});

/* ---------- 单宠 solo ---------- */
test('solo 应用：在阵容内隐藏其它 actor；未上场素材回退静态帧并标注；清空恢复', () => {
  const ctx = mkCtx(); load(ctx);
  const s = makeSection(ctx);
  const mkActor = (sp) => { const a = mkEl('div', 'zu-mascot-actor'); a.setAttribute('data-species', sp); s.stage.appendChild(a); return a; };
  const g = mkActor('glm'); const c = mkActor('clawd'); const px = mkActor('petdex-p1');   // 真机 data-species：原生是种类名、第三方是库包键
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

/* ---------- 原生 solo 按种类名对号（v590 真机缺陷：拿阵容键比 data-species，原生永远匹配不上） ---------- */
/* 期望集不重写分片的判断：每个 actor 的身份键取自真代码 zuMascotActorPetKey（种类名 → native:键），
 * 「可见」= 身份键等于所选值，或选的是 mini 组（native:m）而身份键是 native:m0|m1|m2。 */
test('原生 solo：舞台 data-species 是真机形态的种类名，六个原生选项各自只留对号伙伴；未上场的原生画对应种类的静态帧', () => {
  const draws = [];
  const ctx = mkCtx({ zuMascotDraw: (_g, kind, pose) => { draws.push([kind, pose]); } });
  const mkEl0 = ctx.document.createElement;
  ctx.document.createElement = (t) => { const el = mkEl0(t); if (String(t).toLowerCase() === 'canvas') el.getContext = () => ({}); return el; };   // 静态帧画布要能取 2d 上下文
  load(ctx);
  const s = makeSection(ctx);
  const full = [...realNativeList({ g: 1, c: 1, k: 1, d: 1, w: 1, m: 1 })];
  assert.deepEqual(full, ['glm', 'clawd', 'cat', 'dragon', 'whale', 'cowboy', 'shades', 'wizard'], '真代码全阵容的种类名（= 真机 data-species）');
  for (const sp of full) { const a = mkEl('div', 'zu-mascot-actor'); a.setAttribute('data-species', sp); s.stage.appendChild(a); }
  const px = mkEl('div', 'zu-mascot-actor'); px.setAttribute('data-species', 'petdex-p1'); s.stage.appendChild(px);
  ctx.zuPetCenter.sync(s.sec);
  ctx.zuPetCenter.setTab('preview');
  const visible = () => s.stage.querySelectorAll('.zu-mascot-actor').filter((a) => !a.hidden).map((a) => a.getAttribute('data-species'));
  const expectVisible = (key) => full.filter((sp) => {
    const pk = REAL.actorPetKey({ kind: sp });
    return pk === 'native:' + key || (key === 'm' && /^native:m[0-2]?$/.test(pk));
  });
  assert.deepEqual(expectVisible('m'), ['cowboy', 'shades', 'wizard'], '夹具自检：mini 组三只');
  for (const key of ['g', 'c', 'k', 'd', 'w', 'm']) {
    s.solo.value = 'native:' + key;
    s.solo.dispatch('change');
    assert.deepEqual(visible(), expectVisible(key), 'native:' + key + ' 只留对号伙伴');
    assert.equal(s.stage.querySelectorAll('.zu-pet3-solostatic').length, 0, '目标在场：不出静态框');
  }
  assert.deepEqual(visible(), ['cowboy', 'shades', 'wizard']);
  s.solo.value = 'petdex-p1';
  s.solo.dispatch('change');
  assert.deepEqual(visible(), ['petdex-p1'], '第三方：data-species 就是库包键');
  /* 未上场的原生（阵容里没有它）：静态帧画的是该键对应的种类；以前把键当种类名传给 zuMascotDraw，画出来是空白 */
  s.stage.innerHTML = '';
  const drg = mkEl('div', 'zu-mascot-actor'); drg.setAttribute('data-species', 'dragon'); s.stage.appendChild(drg);   // 场上只剩白龙
  for (const [key, species] of [['k', 'cat'], ['g', 'glm'], ['c', 'clawd'], ['w', 'whale'], ['m', 'cowboy']]) {
    draws.length = 0;
    s.solo.value = 'native:' + key;
    s.solo.dispatch('change');
    assert.deepEqual(visible(), [], 'native:' + key + ' 未上场：在场的都藏起来');
    assert.equal(s.stage.querySelectorAll('.zu-pet3-solostatic').length, 1, '恰好一个静态框');
    assert.ok(full.includes(species), '期望值是真机种类名');
    assert.deepEqual(draws, [[species, 'idle']], 'zuMascotDraw 收到种类名而不是阵容键');
  }
  s.solo.value = '';
  s.solo.dispatch('change');
  assert.deepEqual(visible(), ['dragon'], '回到当前阵容全部可见');
  ctx.zuPetCenter.stopPreview();
});

/* ---------- 数值滑块跟 schema + 实时读数；AI 碎碎念日上限不受开关限制（v592，specs/smart-pet-center-ui.md §5） ---------- */
const CFG_UI_SRC = /(^|\n)var (ZU_PET_CFG_UI = \{[\s\S]*?\n\});/.exec(readOverlayPart('05-pet-config-core.js'))[2];
const REAL_CFG_UI = vm.runInNewContext('(' + CFG_UI_SRC + ')', {});
function withSliderRows(s, paths) {
  /* 把夹具里的裸滑块换成真实行结构：label.zu-pet3-row > input + span > span.zu-pet3-t > b.zu-pet3-val（夹具没有的路径现建一个） */
  const rows = {};
  const anyBare = s.settings.querySelectorAll('.zu-pet3-range')[0];
  const host = anyBare.parentNode;
  for (const path of paths) {
    const old = s.settings.querySelectorAll('.zu-pet3-range').filter((el) => el.getAttribute('data-bcfg') === path)[0];
    if (old) old.remove();
    const inp = mkEl('input', 'zu-pet3-range'); inp.setAttribute('data-bcfg', path);
    /* 真实 <input type=range> 的 value 会被当前 min/max 钳制（缺省 0–100）：夹具按同款语义实现，才测得出「先界后值」 */
    let raw = '';
    Object.defineProperty(inp, 'value', { configurable: true, get() { return raw; }, set(v) {
      const lo = inp.min === undefined || inp.min === '' ? 0 : Number(inp.min);
      const hi = inp.max === undefined || inp.max === '' ? 100 : Number(inp.max);
      const n = Number(v); raw = String(isFinite(n) ? Math.min(hi, Math.max(lo, n)) : v);
    } });
    const row = mkEl('label', 'zu-pet3-row'); row.appendChild(inp);
    const sp = mkEl('span'); const t = mkEl('span', 'zu-pet3-t'); t.appendChild(mkEl('b', 'zu-pet3-val')); sp.appendChild(t); row.appendChild(sp);
    host.appendChild(row);
    rows[path] = row;
  }
  return rows;
}
test('数值滑块的 min/max 取自渲染端 schema（AI 碎碎念日上限 0–500）并带实时读数；该滑块不再受 AI 自动碎碎念开关限制', () => {
  const calls = [];
  const bhvDoc = { work: { enabled: false, bubble: true, showTaskDetails: false }, balance: { enabled: true, lowThreshold: 20 }, whisper: { mode: 'normal', customMin: 8, autoAI: false, dailyMax: 20 },
    chat: { mode: 'follow', historyRounds: 6, outputLimit: 512 }, sleep: { dreamEnabled: false, dreamMin: 15, dreamMax: 30 } };
  const ctx = mkCtx({ ZU_PET_CFG_UI: REAL_CFG_UI, zuPetBhv: { cfg: () => bhvDoc, setCfg: (patch, done) => { calls.push(patch); if (done) done({}); }, onCfg: () => () => {}, previewSet() {} } });
  load(ctx);
  const s = makeSection(ctx);
  const rows = withSliderRows(s, ['whisper.dailyMax', 'chat.outputLimit', 'balance.lowThreshold']);
  const q = (path) => s.settings.querySelectorAll('.zu-pet3-range').filter((el) => el.getAttribute('data-bcfg') === path)[0];
  const qc = (path) => s.settings.querySelectorAll('.zu-pet3-chk').filter((el) => el.getAttribute('data-bcfg') === path)[0];
  ctx.zuPetCenter.sync(s.sec);
  assert.deepEqual([String(q('whisper.dailyMax').min), String(q('whisper.dailyMax').max)], ['0', '500'], 'AI 碎碎念日上限 0–500');
  assert.deepEqual([String(q('chat.outputLimit').min), String(q('chat.outputLimit').max)], ['64', '1024'], '输出预算 64–1024（缺省 0–100 时 512 根本设不进去）');
  assert.deepEqual([String(q('balance.lowThreshold').min), String(q('balance.lowThreshold').max)], ['1', '95']);
  assert.equal(q('whisper.dailyMax').value, '20', '先界后值：回填值不被旧上界钳');
  assert.equal(q('chat.outputLimit').value, '512');
  assert.equal(q('whisper.dailyMax').disabled, false, 'AI 自动碎碎念关着也能拖（依赖禁用规则的例外）');
  assert.equal(qc('work.bubble').disabled, true, '其它依赖禁用不变：work.enabled=false → work.bubble 禁用');
  assert.equal(q('balance.lowThreshold').disabled, false);
  assert.equal(rows['whisper.dailyMax'].querySelectorAll('.zu-pet3-val')[0].textContent, '20', '读数 = 当前值');
  assert.equal(rows['chat.outputLimit'].querySelectorAll('.zu-pet3-val')[0].textContent, '512');
  q('whisper.dailyMax').value = '300';
  q('whisper.dailyMax').dispatch('input');
  assert.equal(rows['whisper.dailyMax'].querySelectorAll('.zu-pet3-val')[0].textContent, '300', '拖动过程中实时读数');
  assert.equal(calls.length, 0, '拖动中不落盘');
  q('whisper.dailyMax').dispatch('change');
  assert.deepEqual({ ...calls[0] }, { 'whisper.dailyMax': 300 }, '松手才落盘');
  assert.match(SRC, /每天至多次数（0–500），开启「AI 自动碎碎念」后生效。/, '说明文案：范围 500 + 生效条件');
  assert.doesNotMatch(SRC, /"whisper\.dailyMax": *"whisper\.autoAI"/, '依赖表里不再有日上限');
});
test('渲染端 schema 缺席时：滑块按浏览器缺省 0–100、读数照出、不抛错', () => {
  const ctx = mkCtx({ zuPetBhv: { cfg: () => ({ whisper: { autoAI: false, dailyMax: 20 } }), setCfg() {}, onCfg: () => () => {}, previewSet() {} } });
  load(ctx);
  const s = makeSection(ctx);
  const rows = withSliderRows(s, ['whisper.dailyMax']);
  assert.doesNotThrow(() => ctx.zuPetCenter.sync(s.sec));
  const el = s.settings.querySelectorAll('.zu-pet3-range').filter((x) => x.getAttribute('data-bcfg') === 'whisper.dailyMax')[0];
  assert.deepEqual([el.min, el.max], ['0', '100'], '等于浏览器缺省范围');
  assert.equal(el.disabled, false);
  assert.equal(rows['whisper.dailyMax'].querySelectorAll('.zu-pet3-val')[0].textContent, '20');
});

/* ---------- 「聊天模型」一个下拉（v593，specs/smart-pet-center-ui.md §5） ---------- */
const PLAN = 'account:bigmodel-individual-coding-plan';
const key = (pid, mid) => JSON.stringify([pid, mid]);
const MODELS_A = [
  { providerId: PLAN, modelId: 'GLM-4.6', providerName: 'BigModel Coding Plan' },
  { providerId: PLAN, modelId: 'glm-4.6', providerName: 'BigModel Coding Plan' },   // 套餐模型的小写写法：与规范写法只差大小写
  { providerId: PLAN, modelId: 'GLM-4.5-Air', providerName: 'BigModel Coding Plan' },
  { providerId: 'custom-relay', modelId: 'gpt-4o', providerName: '我的中转' },
  { providerId: 'host:custom', modelId: 'glm-4.6', providerName: '' },             // 无名供应商 → 组名用 id
  { providerId: '', modelId: 'bad' }, null, 'junk', { providerId: 'p' },            // 形状不合法：丢弃
];
/* zuPetBhv 门面（聊天能力就绪）+ 可控的 zuPetClient.request + 可拨的时钟；回执由用例手动投递 */
function mkModelCtx(bhvDoc, over) {
  const calls = [], reqs = [];
  let now = 1700000000000;
  const bhv = { cfg: () => bhvDoc, setCfg: (patch, done) => { calls.push(patch); if (done) done({ ok: true }); }, onCfg: () => () => {}, caps: () => ({ chat: { supported: true } }) };
  class FakeDate extends Date { static now() { return now; } }
  const ctx = mkCtx(Object.assign({ zuPetBhv: bhv, zuPetClient: { request: (action, payload, done, ms) => { reqs.push({ action, payload, done, ms }); } }, Date: FakeDate }, over || {}));
  load(ctx);
  return { ctx, calls, reqs, advance: (ms) => { now += ms; } };
}
const modelSel = (s) => s.settings.querySelectorAll('.zu-pet3-modelsel')[0];
const modelNote = (s) => modelSel(s).parentNode.querySelector('.zu-pet3-modelsel-note').textContent;

test('聊天模型下拉：选项 = 跟随当前模型 + 按供应商分组（只差大小写的重复只留规范写法、坏条目丢弃、多于一个供应商时带供应商名）；不带 data-bcfg；签名不变不重建选项', () => {
  const h = mkModelCtx({ chat: { mode: 'follow', providerId: PLAN, modelId: 'GLM-4.6', historyRounds: 6, outputLimit: 512 } });
  const s = makeSection(h.ctx);
  h.ctx.zuPetCenter.sync(s.sec);
  assert.equal(h.reqs.length, 1, '首次回填发一条 pet-lib-chat-models');
  assert.deepEqual([h.reqs[0].action, { ...h.reqs[0].payload }], ['pet-lib-chat-models', {}]);
  assert.equal(modelSel(s).value, 'follow', 'mode=follow → 选中「跟随当前模型」（即使存着一对固定模型）');
  assert.equal(modelSel(s).disabled, false);
  assert.match(modelNote(s), /正在读取可用模型/);
  h.reqs[0].done({ ok: true, protocol: 1, models: MODELS_A });   // 回执到达 → 重 sync
  const sel = modelSel(s);
  assert.deepEqual(sel.children.filter((c) => c.tagName === 'OPTGROUP').map((g) => g.getAttribute('label')), ['BigModel Coding Plan', '我的中转', 'host:custom'], '按供应商分组；无名供应商用 id');
  assert.deepEqual(sel.__flat().map((o) => [o.value, o.textContent]), [
    ['follow', '跟随当前模型'],
    [key(PLAN, 'GLM-4.6'), 'GLM-4.6 · BigModel Coding Plan'],
    [key(PLAN, 'GLM-4.5-Air'), 'GLM-4.5-Air · BigModel Coding Plan'],
    [key('custom-relay', 'gpt-4o'), 'gpt-4o · 我的中转'],
    [key('host:custom', 'glm-4.6'), 'glm-4.6 · host:custom'],
  ]);
  assert.equal(sel.__flat().some((o) => o.value === key(PLAN, 'glm-4.6')), false, '小写重复写法不单列');
  assert.equal(sel.getAttribute('data-bcfg'), null, '不走通用 sel 的单路径回填');
  assert.match(modelNote(s), /跟随当前会话的模型，或从可用模型里固定一个/);
  const first = sel.__flat()[1];
  h.ctx.zuPetCenter.sync(s.sec);
  assert.equal(sel.__flat()[1], first, '签名不变：不重建选项（重建会关掉用户正打开的原生菜单）');
  assert.equal(h.reqs.length, 1, '缓存期内不再发请求');
  assert.equal(h.calls.length, 0, '回填不写配置');
  /* 只有一个供应商时选项文字不带供应商名 */
  h.advance(5 * 60 * 1000 + 1); h.ctx.zuPetCenter.sync(s.sec);
  h.reqs[1].done({ ok: true, protocol: 1, models: MODELS_A.slice(0, 3) });
  assert.deepEqual(modelSel(s).__flat().map((o) => o.textContent), ['跟随当前模型', 'GLM-4.6', 'GLM-4.5-Air']);
  /* 语言进了签名：切英文即重建 */
  h.ctx.state.lang = 'en'; h.ctx.zuPetCenter.sync(s.sec);
  assert.deepEqual(modelSel(s).__flat().map((o) => o.textContent), ['Follow current model', 'GLM-4.6', 'GLM-4.5-Air']);
  assert.match(modelNote(s), /Follow the session's model/);
});

test('聊天模型下拉：选模型一次写三键（fixed + 供应商 + 模型）；选跟随只写 chat.mode；三键反推选中项（小写旧值对到规范写法）；不在列表的已存一对原样显示并提示', () => {
  const h = mkModelCtx({ chat: { mode: 'fixed', providerId: PLAN, modelId: 'glm-4.6', historyRounds: 6, outputLimit: 512 } });
  const s = makeSection(h.ctx);
  const sel = modelSel(s);
  h.ctx.zuPetCenter.sync(s.sec);
  h.reqs[0].done({ ok: true, protocol: 1, models: MODELS_A });
  assert.equal(sel.value, key(PLAN, 'GLM-4.6'), '已存的小写写法对到规范写法的选项');
  assert.equal(sel.__flat().some((o) => o.value === key(PLAN, 'glm-4.6')), false, '不为旧写法单列一项');
  assert.doesNotMatch(modelNote(s), /不在可用列表/);
  sel.value = key('custom-relay', 'gpt-4o'); sel.dispatch('change');
  assert.deepEqual({ ...h.calls[0] }, { 'chat.mode': 'fixed', 'chat.providerId': 'custom-relay', 'chat.modelId': 'gpt-4o' }, '一次补丁三键恒配套');
  sel.value = 'follow'; sel.dispatch('change');
  assert.deepEqual({ ...h.calls[1] }, { 'chat.mode': 'follow' }, '跟随只写 mode（已存的一对保留，切回固定不用重选）');
  sel.value = 'not-an-option'; sel.dispatch('change');
  assert.equal(h.calls.length, 2, '不是选项的值不写');
  /* 已存的一对不在列表（供应商丢了 Key / 旧版手填）：原样显示、不改写 */
  const h2 = mkModelCtx({ chat: { mode: 'fixed', providerId: 'ghost-provider', modelId: 'glm-x' } });
  const s2 = makeSection(h2.ctx);
  const sel2 = modelSel(s2);
  h2.ctx.zuPetCenter.sync(s2.sec);
  assert.doesNotMatch(modelNote(s2), /不在可用列表/, '列表还没到：不说「不在列表」');
  h2.reqs[0].done({ ok: true, protocol: 1, models: MODELS_A });
  const last = sel2.__flat()[sel2.__flat().length - 1];
  assert.deepEqual([last.value, last.textContent, last.parentNode.getAttribute('label')], [key('ghost-provider', 'glm-x'), 'glm-x · ghost-provider', '已保存（不在可用列表）'], '原样显示已存的一对');
  assert.equal(sel2.value, key('ghost-provider', 'glm-x'), '选中项不被改写');
  assert.match(modelNote(s2), /不在可用列表/);
  assert.equal(h2.calls.length, 0, '不悄悄改写用户已存的配置');
  /* fixed 但一对为空（旧数据）：仍显示「已保存」那一项，不落到「跟随」冒充 */
  const h3 = mkModelCtx({ chat: { mode: 'fixed' } });
  const s3 = makeSection(h3.ctx);
  const sel3 = modelSel(s3);
  h3.ctx.zuPetCenter.sync(s3.sec);
  h3.reqs[0].done({ ok: true, protocol: 1, models: MODELS_A });
  assert.equal(sel3.value, key('', ''));
  assert.match(modelNote(s3), /不在可用列表/);
});

test('聊天模型列表拉取：在途不重复发；缓存 5 分钟；失败退避 30 秒并保留旧列表；model_unavailable → 提示需更新主进程；空列表提示；dispose 后迟到回执作废', () => {
  const h = mkModelCtx({ chat: { mode: 'follow' } });
  const s = makeSection(h.ctx);
  const sel = modelSel(s);
  const sync = () => h.ctx.zuPetCenter.sync(s.sec);
  sync();
  sync();
  assert.equal(h.reqs.length, 1, '在途期间不重复发');
  h.reqs[0].done({ ok: true, protocol: 1, models: [] });
  assert.match(modelNote(s), /没有可选的模型/);
  assert.equal(sel.value, 'follow', '空列表时仍可跟随');
  h.advance(5 * 60 * 1000 - 1); sync();
  assert.equal(h.reqs.length, 1, '5 分钟内不重发');
  h.advance(2); sync();
  assert.equal(h.reqs.length, 2, '过期即重发');
  h.reqs[1].done({ ok: true, protocol: 1, models: MODELS_A });
  assert.equal(sel.__flat().length, 5, '跟随 + 4 个模型（小写重复写法不单列）');
  h.advance(5 * 60 * 1000 + 1); sync();
  h.reqs[2].done({ ok: false, error: 'timeout' });
  assert.equal(sel.__flat().length, 5, '刷新失败保留上次成功列表');
  assert.match(modelNote(s), /读取失败/);
  sync();
  assert.equal(h.reqs.length, 3, '失败后 30 秒内不重发');
  h.advance(30 * 1000 + 1); sync();
  assert.equal(h.reqs.length, 4);
  h.reqs[3].done({ ok: false, error: 'model_unavailable' });
  assert.match(modelNote(s), /需更新主进程后可用/);
  /* 第一条就 model_unavailable：没有列表，只剩跟随 */
  const h4 = mkModelCtx({ chat: { mode: 'follow' } });
  const s4 = makeSection(h4.ctx);
  h4.ctx.zuPetCenter.sync(s4.sec);
  h4.reqs[0].done({ ok: false, error: 'model_unavailable' });
  assert.equal(modelSel(s4).__flat().length, 1, '不发明任何选项');
  assert.equal(modelSel(s4).value, 'follow');
  assert.match(modelNote(s4), /需更新主进程后可用/);
  /* dispose 之后的迟到回执：不写入缓存 */
  const h5 = mkModelCtx({ chat: { mode: 'follow' } });
  const s5 = makeSection(h5.ctx);
  h5.ctx.zuPetCenter.sync(s5.sec);
  assert.equal(h5.reqs.length, 1);
  h5.ctx.zuPetCenter.dispose();
  h5.reqs[0].done({ ok: true, protocol: 1, models: MODELS_A });
  assert.equal(h5.ctx.zuPetCenterModels.list, null, 'dispose 之后的回执不写入缓存');
  assert.equal(h5.ctx.zuPetCenterModels.loading, false);
});

test('聊天模型下拉：聊天能力缺席（旧主进程）不发请求、提示需更新主进程、只剩跟随；门面缺失 / 配置未加载时禁用并给中性提示', () => {
  const reqs = [];
  const ctx = mkCtx({ zuPetBhv: { cfg: () => ({ chat: { mode: 'follow' } }), setCfg() {}, onCfg: () => () => {}, caps: () => ({ chat: { supported: false, reason: 'restart-required' } }) },
    zuPetClient: { request: (a, p, d) => { reqs.push(d); } } });
  load(ctx);
  const s = makeSection(ctx);
  ctx.zuPetCenter.sync(s.sec);
  assert.equal(reqs.length, 0, '能力缺席不发请求');
  assert.equal(modelSel(s).__flat().length, 1, '只剩跟随');
  assert.equal(modelSel(s).disabled, false, '下拉本身可用（仍能看能切）');
  assert.match(modelNote(s), /需更新主进程后可用/);
  assert.equal(ctx.zuPetCenterModels.chatOk, false);
  const ctx0 = mkCtx(); load(ctx0);   // 没有 zuPetBhv 门面
  const s0 = makeSection(ctx0);
  ctx0.zuPetCenter.sync(s0.sec);
  assert.equal(modelSel(s0).disabled, true);
  assert.match(modelNote(s0), /需更新主进程后可用/);
  const ctx2 = mkCtx({ zuPetBhv: { cfg: () => null, setCfg() {}, onCfg: () => () => {} } }); load(ctx2);   // 门面在、配置未加载
  const s2 = makeSection(ctx2);
  ctx2.zuPetCenter.sync(s2.sec);
  assert.equal(modelSel(s2).disabled, true);
  assert.match(modelNote(s2), /等待行为配置加载/);
});

test('「聊天与人设」摘要行跟已存的聊天模型走：固定 → 「聊天模型：<模型名>」；跟随 → 「聊天模型：跟随当前会话」；门面缺席 / 配置未加载给中性提示（v593：此前读不存在的 status().model，恒显跟随）', () => {
  const chat = { status: () => ({ open: false, sending: false, petKey: null, supported: true, modelMode: 'follow' }) };   // 门面真实形状：没有 model 字段
  const doc = { chat: { mode: 'fixed', providerId: PLAN, modelId: 'GLM-4.6', historyRounds: 6, outputLimit: 512 } };
  const h = mkModelCtx(doc, { zuPetChat: chat });
  const s = makeSection(h.ctx);
  const line = () => s.settings.querySelectorAll('.zu-pet3-chat-status')[0].textContent;
  h.ctx.zuPetCenter.sync(s.sec);
  assert.equal(line(), '聊天模型：GLM-4.6', '固定 → 模型名');
  doc.chat = { mode: 'follow', providerId: PLAN, modelId: 'GLM-4.6' }; h.ctx.zuPetCenter.sync(s.sec);
  assert.equal(line(), '聊天模型：跟随当前会话', '跟随：已存的一对不显示');
  doc.chat = { mode: 'fixed' }; h.ctx.zuPetCenter.sync(s.sec);
  assert.equal(line(), '聊天模型：—', 'fixed 但模型名为空（旧数据）：不冒充跟随');
  h.ctx.state.lang = 'en'; doc.chat = { mode: 'fixed', providerId: PLAN, modelId: 'GLM-4.6' }; h.ctx.zuPetCenter.sync(s.sec);
  assert.equal(line(), 'Chat model: GLM-4.6');
  h.ctx.state.lang = 'zh'; doc.chat = { mode: 'follow' }; h.ctx.zuPetCenter.sync(s.sec);
  assert.equal(line(), '聊天模型：跟随当前会话');
  const h0 = mkModelCtx(null, { zuPetChat: chat });   // 门面在、配置未加载
  const s0 = makeSection(h0.ctx);
  h0.ctx.zuPetCenter.sync(s0.sec);
  assert.match(s0.settings.querySelectorAll('.zu-pet3-chat-status')[0].textContent, /等待行为配置加载/);
  const h1 = mkModelCtx(doc);   // 没有 zuPetChat 门面
  const s1 = makeSection(h1.ctx);
  h1.ctx.zuPetCenter.sync(s1.sec);
  assert.match(s1.settings.querySelectorAll('.zu-pet3-chat-status')[0].textContent, /需更新主进程后可用/);
  const ctx3 = mkCtx({ zuPetChat: chat }); load(ctx3);   // 有 zuPetChat、没有 zuPetBhv 门面
  const s3 = makeSection(ctx3);
  ctx3.zuPetCenter.sync(s3.sec);
  assert.match(s3.settings.querySelectorAll('.zu-pet3-chat-status')[0].textContent, /需更新主进程后可用/);
});

/* ---------- 发送测试通知：结果反馈 + 伙伴演出 + 设置弹框临时让位（v591，specs/smart-pet-center-ui.md §5） ---------- */
function notifyHarness(over) {
  const timers = new Map(), cleared = [], says = [], anims = [], tests = [];
  let tid = 0, reply = null;
  const stageRec = { stage: { isConnected: true } };
  const ctx = mkCtx(Object.assign({
    setTimeout: (fn, ms) => { timers.set(++tid, { fn, ms }); return tid; },
    clearTimeout: (id) => { cleared.push(id); timers.delete(id); },
    zuPetQuotaStageOf: () => stageRec,
    zuPetBhv: {
      cfg: () => null, setCfg() {}, onCfg: () => () => {}, previewSet() {},
      say: (...a) => { says.push(a); return { cancel() {} }; },
      requestAnim: (...a) => { anims.push(a); },
    },
    zuPetNotify: { status: () => null, test: (cat, done) => { tests.push(cat); reply = done; } },
  }, over || {}));
  load(ctx);
  const s = makeSection(ctx);
  const panel = mkEl('div', 'panel zu-settings'); panel.classList.add('open');
  const bd = mkEl('div', 'zu-settings-backdrop'); bd.classList.add('open');
  ctx.document.appendChild(bd);
  panel.appendChild(s.sec);
  ctx.zuPetCenter.sync(s.sec);
  ctx.zuPetCenter.setTab('settings');
  const result = () => s.settings.querySelectorAll('.zu-pet3-notify-result')[0].textContent;
  const btn = s.settings.querySelectorAll('.zu-pet3-notify-test')[0];
  const cat = s.settings.querySelectorAll('.zu-pet3-notify-cat')[0];
  const peeking = () => [panel.classList.contains('zu-pet3-peek'), bd.classList.contains('zu-pet3-peek')];
  const fireAll = () => { const list = [...timers.values()]; timers.clear(); list.forEach((t) => t.fn()); };
  return { ctx, s, panel, bd, timers, cleared, says, anims, tests, stageRec, result, btn, cat, peeking, fireAll, reply: (r) => reply(r) };
}
test('发送测试通知：点击即「正在发送…」，主舞台伙伴演出同款气泡与动作，设置面板与遮罩临时隐藏 4 秒后原样回来并把焦点还给按钮', () => {
  const h = notifyHarness();
  assert.match(SRC, /class="zu-pet3-notify-status zu-pet3-notify-result" role="status" aria-live="polite"/, '结果反馈位在骨架里');
  h.btn.focusCount = 0;
  h.btn.dispatch('click');
  assert.equal(h.result(), '正在发送…');
  assert.deepEqual(h.tests, ['goal'], '按所选类别发给主进程（默认 goal）');
  assert.deepEqual(h.peeking(), [true, true], '面板与遮罩进入让位');
  assert.ok(h.panel.classList.contains('open'), '面板保持打开态（分区/Tab/滚动都不动）');
  /* vm 沙箱里建的对象/数组跨 realm，strict deepEqual 会假失败：逐字段比（本仓第 5 次踩，见记忆） */
  const flatSay = (a) => [a[0] === h.stageRec, a[1], a[2], a[3], a[4].ttlMs, Object.keys(a[4]).join()];
  const flatAnim = (a) => [a[0] === h.stageRec, a[1], a[2], a[3], a[4].kind, Object.keys(a[4]).join()];
  assert.deepEqual([h.says.length, flatSay(h.says[0])], [1, [true, null, 'success', '搞定！', 10000, 'ttlMs,mergeKey']], 'success 气泡：主舞台、显式 TTL、独立合并键');
  assert.deepEqual([h.anims.length, flatAnim(h.anims[0])], [1, [true, null, 'success', 4000, 'success', 'kind']], '语义动作 success');
  assert.deepEqual([...h.timers.values()].map((t) => t.ms), [4000]);
  assert.equal(h.btn.focusCount, 0);
  h.fireAll();
  assert.deepEqual(h.peeking(), [false, false], '到点摘类');
  assert.equal(h.btn.focusCount, 1, '焦点还给测试按钮');
  /* 回执到达（面板已回来）：结果文案落在按钮旁 */
  h.reply({ ok: true, protocol: 1, shown: true, supported: true });
  assert.equal(h.result(), '已发送 · 请看屏幕右上角的系统通知');
  /* 四个类别各对应真实事件同款的气泡种类与语义动作 */
  const want = { goal: ['success', '搞定！', 'success'], waiting: ['waiting', '在等你确认…', 'waiting'], error: ['error', '这轮出错了', 'error'], exhausted: ['lowQuota', '额度耗尽了', 'balance-empty'] };
  for (const [c, [kind, text, anim]] of Object.entries(want)) {
    h.cat.value = c;
    h.btn.dispatch('click');
    const say = h.says[h.says.length - 1], an = h.anims[h.anims.length - 1];
    assert.deepEqual([say[0] === h.stageRec, say[2], say[3], say[4].mergeKey, an[0] === h.stageRec, an[2], an[3], an[4].kind], [true, kind, text, 'notify-test:' + c, true, anim, 4000, kind], c);
    assert.ok(h.says[h.says.length - 1][4].ttlMs > 0, c + '：waiting 种类缺省不过期，这里必须带 TTL');
    assert.deepEqual(h.peeking(), [true, true]);
  }
  assert.deepEqual(h.tests, ['goal', 'goal', 'waiting', 'error', 'exhausted']);
  h.ctx.zuPetCenter.stopPreview();
});
test('发送测试通知的回执文案：只按回执形状说话，不把 ok:true 冒充「已显示」；英文分支同样', () => {
  const h = notifyHarness();
  const cases = [
    [{ ok: true, shown: true }, '已发送 · 请看屏幕右上角的系统通知'],
    [{ ok: true, shown: false, reason: 'show-failed' }, '系统没有显示这条通知：请到「系统设置 › 通知」检查 ZCode 的通知样式，并确认没有开专注模式。'],
    [{ ok: false, error: 'unsupported' }, '当前环境不支持系统通知。'],
    [{ ok: false, error: 'unavailable' }, '该能力需更新主进程后可用'],
    [{ ok: false, error: 'timeout' }, '没有收到回执，请重试。'],
    [null, '没有收到回执，请重试。'],
  ];
  for (const [res, text] of cases) { h.btn.dispatch('click'); h.reply(res); assert.equal(h.result(), text); }
  h.fireAll();
  h.ctx.state.lang = 'en';
  h.btn.dispatch('click');
  assert.equal(h.result(), 'Sending…');
  h.reply({ ok: true, shown: false });
  assert.equal(h.result(), 'The system did not display it: check ZCode under System Settings › Notifications, and make sure Focus is off.');
  h.reply({ ok: true, shown: true });
  assert.equal(h.result(), 'Sent · check the system notification at the top-right of your screen');
  h.ctx.zuPetCenter.stopPreview();
});
test('发送测试通知：没有主舞台 / 气泡没排上时不让位（避免 4 秒空白），结果反馈照给', () => {
  for (const over of [{ zuPetQuotaStageOf: () => null }, { zuPetBhv: { cfg: () => null, say: () => null } }]) {
    const h = notifyHarness(over);
    h.btn.dispatch('click');
    assert.deepEqual(h.peeking(), [false, false]);
    assert.equal(h.timers.size, 0, '没有让位计时');
    assert.equal(h.result(), '正在发送…');
    h.reply({ ok: true, shown: true });
    assert.equal(h.result(), '已发送 · 请看屏幕右上角的系统通知');
  }
});
test('发送测试通知的让位收场：关设置即恢复并清计时；让位期间重复点击只重置计时；面板已关闭时不抢焦点', () => {
  const h = notifyHarness();
  h.btn.dispatch('click');
  const first = [...h.timers.keys()][0];
  h.btn.dispatch('click');
  assert.deepEqual(h.cleared, [first], '旧计时被清');
  assert.equal(h.timers.size, 1, '始终只有一个让位计时');
  assert.equal(h.says.length, 2);
  h.ctx.zuPetCenter.endPeek();   // closeSettings 的钩子
  assert.deepEqual(h.peeking(), [false, false]);
  assert.equal(h.timers.size, 0);
  h.btn.dispatch('click');
  assert.deepEqual(h.peeking(), [true, true]);
  h.panel.classList.remove('open');   // 用户在让位期间关了设置
  h.fireAll();
  assert.equal(h.btn.focusCount, 0, '面板已关闭：不把焦点抢回去');
  h.ctx.zuPetCenter.stopPreview();
  /* sync 遇到重建的新 DOM：让位状态清零 */
  const h2 = notifyHarness();
  h2.btn.dispatch('click');
  h2.s.root.setAttribute('data-zu-pet3-wired', '0');
  h2.ctx.zuPetCenter.sync(h2.s.sec);
  assert.deepEqual(h2.peeking(), [false, false]);
  assert.equal(h2.timers.size, 0);
  h2.ctx.zuPetCenter.stopPreview();
});

test('契约：closeSettings 调 zuPetCenter.endPeek()；让位样式只隐藏可见性（06 骨架）', () => {
  const M = readOverlayPart('06-instance-dom-and-styles.js');
  const fn = M.slice(M.indexOf('function closeSettings(restoreFocus) {'), M.indexOf('function closeSettings(restoreFocus) {') + 700);
  assert.match(fn, /typeof zuPetCenter !== "undefined" && zuPetCenter && typeof zuPetCenter\.endPeek === "function"[^\n]*zuPetCenter\.endPeek\(\)/, '关设置即结束让位（否则 4 秒内重开面板会不可见）');
  assert.ok(M.includes('".zu-settings.zu-pet3-peek,.zu-settings-backdrop.zu-pet3-peek{visibility:hidden}"'), '面板与遮罩的让位样式：只隐藏可见性，保持打开态');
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

/* ---------- 集成（主 Agent）：F 天气面板挂载、聊天背景授权 ---------- */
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

test('集成：聊天背景授权开关在场', () => {
  const bhvDoc = { chat: { mode: 'follow', historyRounds: 6, outputLimit: 512 }, weather: { chatContextConsent: false } };
  const ctx = mkCtx({
    zuPetBhv: { cfg: () => bhvDoc, setCfg: (patch, done) => { ctx.__setCfgCalls.push(patch); if (done) done({ ok: true }); }, onCfg: () => () => {} },
  });
  load(ctx);
  const s = makeSection(ctx);
  ctx.zuPetCenter.sync(s.sec);
  const cc = s.settings.querySelectorAll('.zu-pet3-chk').filter((el) => el.getAttribute('data-bcfg') === 'weather.chatContextConsent')[0];
  assert.ok(cc, '聊天背景授权开关在场（F 的面板只有查询/IP 两项同意）');
  assert.equal(cc.checked, false);
});

test('集成：模板骨架含天气面板挂载点、聊天背景授权开关；聊天模型是一个下拉（v593：没有跟随/固定下拉，也没有两个手填框）', () => {
  const ctx = mkCtx(); load(ctx);
  const html = ctx.zuPetCenterSettingsHtml();
  assert.ok(html.indexOf('class="zu-pet3-env-host"') > 0, '挂载点');
  assert.ok(html.indexOf('class="zu-pet3-env-fallback"') > 0, '回退容器');
  assert.ok(html.indexOf('data-bcfg="weather.chatContextConsent"') > 0, '聊天背景授权开关');
  assert.ok(/<label class="zu-pet3-row"><select class="zu-pet3-modelsel" aria-label="聊天模型"><\/select><span>聊天模型<em class="zu-pet3-modelsel-note"><\/em><\/span><\/label>/.test(html), '聊天模型一个下拉 + 行内提示位');
  for (const gone of ['data-bcfg="chat.mode"', 'data-bcfg="chat.providerId"', 'data-bcfg="chat.modelId"', 'zu-pet3-text']) assert.equal(html.indexOf(gone), -1, '不再有：' + gone);
  assert.ok(html.indexOf('class="zu-pet3-modelsel"') < html.indexOf('data-bcfg="chat.historyRounds"'), '下拉在「携带历史轮数」之前（原三格的位置）');
  assert.ok(html.indexOf('class="zu-pet3-chat-status" role="status"') > 0 && html.indexOf('class="zu-pet3-chat-status"') < html.indexOf('class="zu-pet3-modelsel"'), '摘要行在「聊天与人设」里、紧邻下拉之前');
  assert.ok(html.indexOf('class="zu-pet3-env-host"') < html.indexOf('class="zu-pet3-env-fallback"'), '挂载点在回退容器之前');
});

/* ---------- 真实 DOM 形状：children 是 HTMLCollection（没有数组方法） ---------- */
/* 迷你 DOM 把 children 做成数组，数组方法在夹具里能用、在浏览器里抛 TypeError 并被 sync 调用处的守卫吞掉
 * （v590 真机：「预览对象」下拉 0 个选项、sync 自此中断、其后的互动设置回填不执行）。这里把元素的 children
 * 换成 HTMLCollection 形状的对象，appendChild / removeChild / textContent="" 按真实语义改集合。 */
function withHtmlCollectionChildren(el, ctx) {
  const col = {
    length: 0,
    item(i) { return this[i] || null; },
    [Symbol.iterator]() { let i = 0; const self = this; return { next() { return i < self.length ? { value: self[i++], done: false } : { value: undefined, done: true }; } }; },
  };
  el.children = col;
  el.appendChild = (c) => { col[col.length++] = c; c._parent = el; return c; };
  el.removeChild = (c) => {
    for (let i = 0; i < col.length; i++) {
      if (col[i] !== c) continue;
      for (let j = i; j + 1 < col.length; j++) col[j] = col[j + 1];
      delete col[col.length - 1]; col.length--; c._parent = null; return c;
    }
    return null;
  };
  el.remove = () => { if (el._parent && el._parent.removeChild) el._parent.removeChild(el); };
  Object.defineProperty(el, 'textContent', { configurable: true, get: () => el._text || '', set(v) { el._text = v; if (v === '') while (col.length) el.removeChild(col[0]); } });
  /* 之后经 document.createElement 新建的节点（option）：remove() 走父节点的 removeChild，同真实 DOM */
  const mk = ctx.document.createElement;
  ctx.document.createElement = (t) => { const e = mk(t); e.remove = () => { if (e._parent && e._parent.removeChild) e._parent.removeChild(e); }; return e; };
  return el;
}
test('children 是 HTMLCollection 时：sync 不抛错，「预览对象」下拉 7 个选项、默认「当前阵容」；选择后再 sync 保持选中；互动设置回填不被中断', () => {
  const bhvDoc = {
    work: { enabled: false, bubble: true, showTaskDetails: false }, balance: { enabled: true, lowThreshold: 20 },
    physics: { preset: 'bouncy', enabled: true, freeThrow: false }, sleep: { dreamEnabled: true },
    notification: { enabled: false, whenFocused: false, completion: false, goal: true, waiting: true, error: true, exhausted: true },
    whisper: { mode: 'normal', customMin: 8, autoAI: false, dailyMax: 20 }, chat: { mode: 'follow', providerId: null, modelId: null, historyRounds: 6, outputLimit: 512 },
    weather: { mode: 'manual', city: null, lookupConsent: false, ipConsent: false, chatContextConsent: false }, pets: {},
  };
  const ctx = mkCtx({ zuPetBhv: { cfg: () => bhvDoc, setCfg: (patch, done) => { if (done) done({}); }, onCfg: () => () => {}, previewSet() {} } });
  load(ctx);
  const s = makeSection(ctx);
  withHtmlCollectionChildren(s.solo, ctx);
  s.solo.appendChild(mkEl('option'));   // 上一轮留下的旧选项：要先清掉
  assert.doesNotThrow(() => ctx.zuPetCenter.sync(s.sec), 'v590 真机缺陷：petCenterClearChildren 里的 el.children.slice() 在这里抛 TypeError');
  const opts = Array.prototype.slice.call(s.solo.children);
  assert.deepEqual(opts.map((o) => [o.value, o.textContent]), [['', '当前阵容'], ['native:g', 'GLM 小智'], ['native:c', 'Claude 蟹'], ['native:k', 'Gemini 猫'], ['native:d', 'GPT 白龙'], ['native:w', 'DeepSeek 蓝鲸'], ['native:m', '迷你小蟹角']]);
  assert.equal(s.solo.value, '', '默认 = 当前阵容');
  const q = (cls, p) => s.settings.querySelectorAll(cls).filter((el) => el.getAttribute('data-bcfg') === p)[0];
  assert.equal(q('.zu-pet3-chk', 'work.bubble').checked, true, 'sync 没在预览 pane 中断：互动设置照常回填');
  assert.equal(q('.zu-pet3-chk', 'work.bubble').disabled, true, 'work.enabled=false → bubble 禁用');
  s.solo.value = 'native:k';
  s.solo.dispatch('change');
  assert.equal(ctx.zuPetCenterSolo, 'native:k');
  ctx.zuPetCenter.sync(s.sec);
  assert.equal(s.solo.children.length, 7, '重 sync 重建选项');
  assert.equal(s.solo.value, 'native:k', '保持选中');
});
test('第三方静态帧：素材已缓存时 loadAsset 同步回执，画框已先挂上舞台，首帧画得出来；异步回执同样画得出；回执到达前已切走则不建 adapter；离开即释放', async () => {
  let s, mode = 'sync';   // sync = 缓存命中（用户先看过「宠物管理」页缩略图后的常态）：loadAsset 立刻回执、adapter 立刻就绪
  const draws = [], asked = [];
  let created = 0;
  const topOf = (n) => { let x = n; while (x && x._parent) x = x._parent; return x; };
  const ctx = mkCtx({
    petLibClient: () => ctx.__client,
    zuPetCreateSpriteAdapter: (opts) => {
      created++;
      const ad = { disposed: false, released: 0, animator: { enter() {} }, frameAt() {},
        draw(g) { draws.push({ cv: g._cv, boxesOnStage: s.stage.querySelectorAll('.zu-pet3-solostatic').length }); },
        dispose() { this.disposed = true; this.released++; } };
      if (mode === 'sync') opts.onReady(ad);
      else setTimeout(() => { if (!ad.disposed) opts.onReady(ad); }, 0);   // 异步：位图解码晚一步才就绪
      return ad;
    },
  });
  /* 画布的 isConnected 按真实语义：挂在 section 树里才算连着（迷你 DOM 缺省恒为 true，测不出「画框还没挂上/已撤掉」） */
  const mkEl0 = ctx.document.createElement;
  ctx.document.createElement = (t) => {
    const el = mkEl0(t);
    if (String(t).toLowerCase() !== 'canvas') return el;
    const cv = Object.create(el);
    Object.defineProperty(cv, 'isConnected', { get() { const t0 = topOf(cv); return !!t0 && t0.tagName === 'SECTION'; } });
    el.getContext = () => ({ _cv: cv });
    return cv;
  };
  load(ctx);
  s = makeSection(ctx);
  ctx.__client.packages = [pkg('petdex-p9', 2)];
  ctx.__client.loadAsset = (key, sha, done) => {
    asked.push([key, sha, mode]);
    if (mode === 'sync') done({ ok: true, blob: { size: 9 }, cached: true });
    else setTimeout(() => done({ ok: true, blob: { size: 9 }, cached: true }), 0);
  };
  const tick = () => new Promise((r) => setTimeout(r, 10));
  /* 等到条件成立（最多 5s），不能固定等一拍：事件循环被抢 CPU 时（CI 上多路测试并行），10ms 的 tick 会排到
   * 「回执 → adapter 就绪」这条 0ms 定时器链的中间，固定等一拍就假红（2026-12-04 main 的每夜 CI，macOS x64 / Windows） */
  const until = async (fn, what) => { for (let i = 0; i < 500 && !fn(); i++) await tick(); assert.ok(fn(), what); };
  ctx.zuPetCenter.sync(s.sec);
  ctx.zuPetCenter.setTab('preview');
  /* 同步回执 */
  s.solo.value = 'petdex-p9';
  s.solo.dispatch('change');
  assert.deepEqual(asked, [['petdex-p9', 'b'.repeat(64), 'sync']], '取素材一次');
  assert.equal(created, 1);
  assert.equal(draws.length, 1, '首帧画了（真机缺陷：画框在取素材之后才挂上舞台，同步回执里画布还没连上 → 直接放弃，静态帧永远空白）');
  assert.equal(draws[0].boxesOnStage, 1, '画的时候画框已经在舞台里');
  const boxes = s.stage.querySelectorAll('.zu-pet3-solostatic');
  assert.equal(boxes.length, 1, '恰好一个静态框');
  const cv = boxes[0].children.filter((c) => c.tagName === 'CANVAS')[0];   // 迷你 DOM 只认单类选择器
  assert.equal(cv, draws[0].cv, '画的就是静态框里的画布');
  assert.equal(cv.width, 72);
  assert.equal(cv.height, 78);
  const ad1 = ctx.zuPetCenterStaticAd;
  assert.ok(ad1, '静态 adapter 记在案，离开时能释放');
  s.solo.value = '';
  s.solo.dispatch('change');
  assert.equal(ad1.released, 1, '回到当前阵容释放静态 adapter');
  assert.equal(ctx.zuPetCenterStaticAd, null);
  /* 异步回执：到了再画 */
  mode = 'async';
  s.solo.value = 'petdex-p9';
  s.solo.dispatch('change');
  assert.equal(draws.length, 1, '异步回执还没到');
  await until(() => draws.length === 2, '异步回执到了再画（5s 内没有第二帧）');
  assert.equal(draws[1].boxesOnStage, 1);
  const ad2 = ctx.zuPetCenterStaticAd;
  /* 异步回执到达前用户已切走：画框已撤，回执里不建 adapter、不画 */
  s.solo.value = 'petdex-p8';
  ctx.__client.packages.push(pkg('petdex-p8', 2));
  s.solo.dispatch('change');
  assert.equal(created, 2, '回执未到，还没建 adapter');
  s.solo.value = '';
  s.solo.dispatch('change');
  assert.equal(ad2.released, 1);
  await tick();
  assert.equal(created, 2, '画框已撤：迟到的回执不建 adapter');
  assert.equal(draws.length, 2, '也不画');
  assert.equal(s.stage.querySelectorAll('.zu-pet3-solostatic').length, 0);
  ctx.zuPetCenter.stopPreview();
  assert.equal(ctx.zuPetCenterStaticAd, null, 'stopPreview 后没有残留的静态 adapter');
});
test('petCenterClearChildren：HTMLCollection 形状的 children 不抛错、逐个摘除、文本清空', () => {
  const ctx = mkCtx(); load(ctx);
  const el = withHtmlCollectionChildren(mkEl('div'), ctx);
  const a = ctx.document.createElement('option'), b = ctx.document.createElement('option');
  el.appendChild(a); el.appendChild(b);
  el._text = 'leftover';
  assert.equal(el.children.length, 2);
  assert.doesNotThrow(() => ctx.petCenterClearChildren(el));
  assert.equal(el.children.length, 0);
  assert.equal(el.textContent, '');
  assert.equal(a._parent, null);
  assert.equal(b._parent, null);
});

/* ---------- 假 MutationObserver：舞台 childList 变化后投递回调（v590 真机：回调里清框再重建，页面死循环） ---------- */
/* 真实观察器在当前同步段结束后的微任务里投递；这里在 settle() 的每一轮把待投递的观察器各投一次。
 * 正常流程几轮就收敛；回调每次都改舞台子节点的话投递会一直继续——超过上限记为风暴，用例失败而不是挂死。 */
test('solo 观察器不会自激：目标不在阵容时静态框只建一次；阵容重建后过滤重应用；目标上场即撤框；回到当前阵容即断开', async () => {
  const ctx = mkCtx(); load(ctx);
  const observers = [];
  ctx.MutationObserver = class {   // 分片在调用时才查 typeof MutationObserver，load 之后挂上也生效
    constructor(cb) { this.cb = cb; this.active = false; this.target = null; observers.push(this); }
    observe(t) { this.target = t; this.active = true; }
    disconnect() { this.active = false; this.target = null; }
  };
  const s = makeSection(ctx);
  const glm = mkEl('div', 'zu-mascot-actor'); glm.setAttribute('data-species', 'glm'); s.stage.appendChild(glm);
  ctx.zuPetCenter.sync(s.sec);
  ctx.zuPetCenter.setTab('preview');
  const pending = new Set();
  let deliveries = 0, storm = false;
  childListHook = (el) => { for (const o of observers) if (o.active && o.target === el) pending.add(o); };
  const settle = async () => {
    for (let round = 0; round < 40; round++) {
      if (pending.size) {
        const list = [...pending]; pending.clear();
        for (const o of list) {
          deliveries++;
          if (deliveries > 40) { storm = true; pending.clear(); break; }
          o.cb([{ type: 'childList' }]);
        }
      }
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  const boxes = () => s.stage.querySelectorAll('.zu-pet3-solostatic').length;
  try {
    s.solo.value = 'native:k';   // Gemini 猫不在阵容里 → 静态框
    s.solo.dispatch('change');
    await settle();
    assert.equal(storm, false, '观察器回调必须收敛（真机：渲染进程 100%+ CPU 卡死），投递 ' + deliveries + ' 次');
    assert.equal(boxes(), 1, '静态框恰好一个');
    assert.equal(glm.hidden, true, '在场的 GLM 隐藏');
    assert.equal(observers.length, 1);
    assert.ok(observers[0].active, 'solo 期间观察器在岗');
    assert.ok(deliveries <= 3, '选择一次的投递次数很少：' + deliveries);
    /* 阵容重建（舞台清空来了新 actor）：过滤重应用，静态框补回且只有一个 */
    s.stage.innerHTML = '';
    const glm2 = mkEl('div', 'zu-mascot-actor'); glm2.setAttribute('data-species', 'glm'); s.stage.appendChild(glm2);
    await settle();
    assert.equal(storm, false);
    assert.equal(glm2.hidden, true, '新 actor 也被过滤');
    assert.equal(boxes(), 1, '重建后静态框仍恰好一个');
    /* 目标上了场：静态框撤掉，只留它 */
    const cat = mkEl('div', 'zu-mascot-actor'); cat.setAttribute('data-species', 'cat'); s.stage.appendChild(cat);
    await settle();
    assert.equal(storm, false);
    assert.equal(cat.hidden, false, '目标 actor 可见');
    assert.equal(boxes(), 0, '目标已上场，静态框撤掉');
    /* 回到当前阵容：全部可见、观察器断开 */
    s.solo.value = '';
    s.solo.dispatch('change');
    await settle();
    assert.equal(storm, false);
    assert.equal(glm2.hidden, false);
    assert.equal(cat.hidden, false);
    assert.equal(observers[0].active, false, '离开 solo 断开观察器');
  } finally { childListHook = null; }
});

test('v613 窄卡（zu-pet3card ≤520px）：头部两行网格 + 横幅移到列表后（G01-A08 修复源码锁）', () => {
  const css = readOverlayPart('06-instance-dom-and-styles.js');
  assert.ok(css.includes('@container zu-pet3card (max-width:520px)'), '窄卡容器查询存在');
  assert.ok(css.includes('grid-template-areas:\\"title add\\" \\"count count\\"'), '头部两行网格：标题+添加 / 计数');
  assert.ok(css.includes('grid-template-columns:minmax(0,1fr) auto'), '头部两列模板：标题列伸缩、添加列自适应');
  assert.ok(css.includes('.zu-settings .zu-pet-title{grid-area:title}.zu-settings .zu-pet-count{grid-area:count;min-width:0}.zu-settings .zu-pet-add{grid-area:add}'), 'grid-area 指派行被锁定（删指派会退化成自动布局）');
  assert.ok(css.includes('.zu-settings .zu-pet-builtin{order:1}'), '内置横幅移到列表之后');
  assert.ok(css.includes('.zu-settings .zu-pet3-filtered-empty,.zu-settings .zu-pet3-pager,.zu-settings .zu-pet-empty,.zu-settings .zu-pet-note{order:2}'), '分页/空态/本机说明排在横幅后');
  assert.ok(css.includes('.zu-settings .zu-pet-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}'), '宽卡头部 flex 布局原样保留');
});
