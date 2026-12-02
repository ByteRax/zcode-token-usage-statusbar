'use strict';
/* 05-pet-library-ui 分片测试：纯函数文案/HTML、设置卡（06 静态骨架回填）与控件写回、
 * 添加弹窗状态机（provider 二选一 / exists 替换确认 / progress 三态 / Esc 中止 / 迟到回执丢弃）、
 * zuPetLibNotice / zuPetLibRestAll（§10.4 增补）、焦点陷阱与归还、登记点（主 Agent 集成后自动
 * 从 skip 变为断言）。直接读分片源码载入 vm，不依赖 overlay.js 产物（集成拼接前产物不含本分片
 * 属正常）。DOM 桩：querySelector 首查自动补齐稳定桩元素（忠实镜像真实 DOM「壳里总包含这些节点」）；
 * querySelectorAll 走 seed 表（_qa），closest 只支持类选择器（分片内全是类选择器）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { SRC_DIR, readOverlayPart } = require('./helpers/overlay-extract.cjs');
const vm = require('node:vm');

const SRC = readOverlayPart('05-pet-library-ui.js');
const ROOT = SRC_DIR.replace(/\/src\/overlay$/, '');
const rd = (p) => { try { return require('node:fs').readFileSync(require('node:path').join(ROOT, p), 'utf8'); } catch (e) { return ''; } };

/* 合同 §4 PET_ERR 全表（00-parse.cjs 定义；与分片 petLibErrText 一一对应） */
const PET_ERR_CODES = [
  'empty', 'too_long', 'multiline', 'control_char', 'second_command', 'unsupported_input', 'bad_id',
  'unsupported_flag', 'duplicate_flag', 'bad_raw_base', 'mixed_refs', 'unsafe_url', 'unsupported_host',
  'unsupported_provider', 'ambiguous_pair', 'script_too_large',
  'network', 'timeout', 'http_error', 'too_large', 'redirect_rejected',
  'bad_json', 'duplicate_json_key', 'proto_key', 'manifest_not_object', 'manifest_conflict', 'manifest_bad_field',
  'unknown_manifest_key', 'unsafe_sheet_path', 'bad_sprite_version', 'manifest_atlas_mismatch', 'bad_atlas',
  'id_mismatch', 'hash_mismatch', 'size_mismatch', 'bad_image', 'animated_image', 'bad_zip',
  'exists', 'conflict', 'limit', 'not_found', 'corrupt', 'unsupported_schema', 'io_error',
  'busy', 'cancelled', 'invalid', 'token_expired', 'token_invalid', 'unsupported',
];

function mkEl(tag) {
  const el = {
    tagName: String(tag).toUpperCase(), children: [], attrs: {}, listeners: {}, style: { setProperty(k, v) { this[k] = v; } },
    hidden: false, disabled: false, checked: false, value: '', textContent: '', parentNode: null, isConnected: true, focusCount: 0,
    _html: '', _htmlSets: 0, _q: {}, _qa: {},
  };
  Object.defineProperties(el, {
    innerHTML: {
      get() { return this._html; },
      set(v) { this._html = String(v); this._htmlSets += 1; this.children = []; },
    },
    className: { get() { return this.attrs['class'] || ''; }, set(v) { this.attrs['class'] = String(v); } },
    parentElement: { get() { return this.parentNode; } },
  });
  el.classList = {
    contains(c) { return (' ' + (el.attrs['class'] || '') + ' ').indexOf(' ' + c + ' ') >= 0; },
    add(c) { if (!el.classList.contains(c)) el.attrs['class'] = (el.attrs['class'] ? el.attrs['class'] + ' ' : '') + c; },
    remove(c) { el.attrs['class'] = ((' ' + (el.attrs['class'] || '') + ' ').replace(' ' + c + ' ', ' ')).trim(); },
  };
  el.setAttribute = (k, v) => { el.attrs[k] = String(v); };
  el.getAttribute = (k) => (k in el.attrs ? el.attrs[k] : null);
  el.removeAttribute = (k) => { delete el.attrs[k]; };
  el.appendChild = (c) => { el.children.push(c); c.parentNode = el; c.isConnected = el.isConnected; return c; };
  el.remove = () => {
    el.isConnected = false;
    if (el.parentNode) { const i = el.parentNode.children.indexOf(el); if (i >= 0) el.parentNode.children.splice(i, 1); el.parentNode = null; }
  };
  el.addEventListener = (t, f) => { (el.listeners[t] = el.listeners[t] || []).push(f); };
  el.removeEventListener = (t, f) => { const a = el.listeners[t] || []; const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); };
  el.dispatch = (t, ev) => { (el.listeners[t] || []).slice().forEach((f) => f(ev || { target: el })); };
  el.focus = () => { el.focusCount += 1; };
  el.getClientRects = () => (el.hidden ? [] : [{}]);
  el.contains = (c) => { let n = c; while (n) { if (n === el) return true; n = n.parentNode; } return false; };
  el.closest = (sel) => {
    const cls = sel && sel[0] === '.' ? sel.slice(1) : null;
    let n = el;
    while (n) {
      if (cls == null ? (typeof n.matchesSel === 'function' && n.matchesSel(sel)) : (n.classList && n.classList.contains(cls))) return n;
      n = n.parentNode;
    }
    return null;
  };
  el.querySelector = (s) => { if (!(s in el._q)) el._q[s] = mkEl('div'); return el._q[s]; };
  el.querySelectorAll = (s) => { if (!(s in el._qa)) el._qa[s] = []; return el._qa[s]; };
  el.getContext = () => ({});
  return el;
}

function mkCtx(over) {
  const calls = { setConfig: [], resolve: [], install: [], cancel: [], remove: [], importLocal: [], probe: [], confirm: [] };
  let confirmCb = null;
  const client = {
    supported: true,
    packages: [],
    config: { schemaVersion: 1, revision: 0, enabledCustomIds: [], placement: 'composer', lookEnabled: true, hoverEnabled: true, radius: 220, scalePercent: 100, freePositions: {} },
    libRevision: 4, cfgRevision: 7, totalBytes: 0,
    caps: { maxVisible: 8, maxPackages: 50, maxTotalBytes: 134217728 },
    tasks: [],
    failConfig: null,
    probe: (f) => { calls.probe.push(f); },
    get() {
      return { supported: client.supported, probed: true, packages: client.packages, libRevision: client.libRevision, cfgRevision: client.cfgRevision, config: client.config, tasks: client.tasks, caps: client.caps, totalBytes: client.totalBytes };
    },
    setConfig(patch, done) {
      calls.setConfig.push(patch);
      if (client.failConfig) { if (done) done({ ok: false, error: client.failConfig }); return; }
      client.cfgRevision += 1;
      if (patch) Object.assign(client.config, patch);
      if (done) done({ ok: true, revision: client.cfgRevision, config: client.config });
    },
    resolve(text, provider, done) { calls.resolve.push([text, provider]); client.__resolveDone = done; },
    install(token, approved, done) { calls.install.push([token, approved]); client.__installDone = done; },
    cancel(taskId, done) { calls.cancel.push(taskId); if (done) done({ ok: true, cancelled: true }); },
    remove(key, rev, done) { calls.remove.push([key, rev]); client.libRevision += 1; if (done) done({ ok: true, revision: client.libRevision }); },
    importLocal(done) { calls.importLocal.push(1); client.__localDone = done; },
    subscribe(fn) { client.__subs = client.__subs || []; client.__subs.push(fn); return () => { const i = client.__subs.indexOf(fn); if (i >= 0) client.__subs.splice(i, 1); }; },
  };
  const doc = mkEl('document');
  doc.body = mkEl('body');
  doc.createElement = (t) => mkEl(t);
  doc.activeElement = null;
  const ctx = Object.assign({
    document: doc,
    window: { zcode: null },
    stale: () => false,
    state: { lang: 'zh' },
    zuConfirm: (title, desc2, ok, onOk) => { calls.confirm.push([title, desc2, ok]); confirmCb = onOk; },
    zuIcon: (name, size) => '<i data-zuicon="' + name + '"></i>',
    zuPetClient: client,
    zuMascotCapCheck: () => ({ ok: client.config.enabledCustomIds.length < 8, count: client.config.enabledCustomIds.length, max: 8, msg: '' }),
    setTimeout: () => 0,
    clearTimeout: () => {},
  }, over || {});
  ctx.L = (zh, en) => (ctx.state.lang === 'en' ? en : zh);
  ctx.zuEsc = (s, o) => {
    let out = String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    if (o && o.gt) out = out.replace(/>/g, '&gt;');
    if (o && o.quote) out = out.replace(/"/g, '&quot;');
    return out;
  };
  ctx.__calls = calls;
  ctx.__client = client;
  ctx.__doc = doc;
  ctx.__confirmCb = () => confirmCb;
  return ctx;
}

function load(ctx) { vm.runInNewContext(SRC, ctx, { filename: '05-pet-library-ui.js' }); }
function boot(ctx) { vm.runInNewContext(SRC + '\nzuPetLibBoot();', ctx, { filename: '05-pet-library-ui.js' }); }

function mkPanelWithCard(ctx) {
  const panel = mkEl('div');
  const card = mkEl('div');
  card.setAttribute('class', 'zu-settings-card zu-pet-card');
  card.hidden = true;
  panel._q['.zu-pet-card'] = card;
  ctx.__doc.querySelector('.zu-pet-add');
  return { panel, card };
}
function seedCardCtls(card) {
  const scaleR = mkEl('input'); scaleR.setAttribute('data-ctl', 'scale');
  const radiusR = mkEl('input'); radiusR.setAttribute('data-ctl', 'radius');
  const hoverC = mkEl('input'); hoverC.setAttribute('data-ctl', 'hover');
  const lookC = mkEl('input'); lookC.setAttribute('data-ctl', 'look');
  const scaleVal = mkEl('span'); const radiusVal = mkEl('span');
  card._qa['.zu-pet-range'] = [scaleR, radiusR];
  card._qa['.zu-pet-chk'] = [hoverC, lookC];
  card._qa['.zu-pet-val'] = [scaleVal, radiusVal];
  return { scaleR, radiusR, hoverC, lookC, scaleVal, radiusVal };
}

function planOf(token) {
  return { token, provider: 'petdex', id: 'some-slug', displayName: 'Slug', author: null, license: null, format: 2, source: 'petdex', bytes: { manifest: 200, atlas: 15360 }, existing: null, replaceRequested: false, requiresProviderConfirmation: false, warnings: [] };
}
function pkgOf(key) {
  return { key, provider: 'petdex', id: key.replace(/^petdex-/, ''), displayName: 'Pet ' + key, author: 'someone', license: null, format: 1, width: 1536, height: 1872, createdAt: 0, rev: 1, sourceUrl: null, manifest: { name: 'pet.json', sha256: 'a'.repeat(64), bytes: 200 }, atlas: { name: 'sprite.webp', mime: 'image/webp', sha256: 'b'.repeat(64), bytes: 15360 } };
}
const plain = (x) => JSON.parse(JSON.stringify(x));
const hit = (cls, extra) => {
  const t = Object.assign({ closest: (sel) => (sel === cls ? t : null) }, extra);
  return t;
};

/* ---------- 静态纪律 ---------- */
test('分片静态纪律：顶层零副作用、禁词、无内联 svg、形参不叫 body', () => {
  assert.ok(!/\n\s*(const|let)\s/.test(SRC), '顶层只允许 var/function');
  assert.ok(!SRC.includes('setInterval(') && !SRC.includes('createVisibleInterval('), '禁词（含注释）');
  assert.ok(!SRC.includes('<svg'), '图标一律 zuIcon，不写内联 svg');
  assert.ok(!SRC.includes('(body'), 'JS 形参不叫 body');
  const sandbox = {};
  vm.runInNewContext(SRC, sandbox, { filename: '05-pet-library-ui.js' });
  const keys = Object.keys(sandbox);
  assert.ok(keys.length >= 30, '导出面齐');
  for (const k of keys) assert.ok(/^(petLib|zuPetLib|PET_LIB)/.test(k), '顶层名带分片前缀: ' + k);
});

/* ---------- 纯函数文案 ---------- */
test('PET_ERR 全表映射：每个错误码都有人话文案，不漏原始码', () => {
  const ctx = mkCtx(); load(ctx);
  for (const code of PET_ERR_CODES) {
    const t = ctx.petLibErrText(code, { detail: 'x' });
    assert.ok(typeof t === 'string' && t.length > 0, '文案缺失: ' + code);
    assert.ok(!t.includes(code) || code === 'exists', '文案不应回显原始码: ' + code);
    assert.ok(!t.includes('petlib'), '不带旧前缀');
  }
});
test('错误码参数化：http_error 带状态码、unknown_manifest_key 带键名、未知码兜底', () => {
  const ctx = mkCtx(); load(ctx);
  assert.ok(ctx.petLibErrText('http_error', { httpStatus: 503 }).includes('HTTP 503'));
  assert.ok(ctx.petLibErrText('unknown_manifest_key', { detail: 'weird_key' }).includes('weird_key'));
  assert.ok(ctx.petLibErrText('nope', { detail: 'boom' }).includes('安装失败'));
  assert.ok(ctx.petLibErrText('nope', {}).length > 0);
});
test('warnings / 阶段 / provider / 格式文案', () => {
  const ctx = mkCtx(); load(ctx);
  assert.ok(ctx.petLibWarningText('legacy_v2_normalized').includes('V2'));
  assert.ok(ctx.petLibWarningText('no_upstream_checksum').includes('校验'));
  assert.equal(ctx.petLibWarningText('nope'), '');
  assert.match(ctx.petLibPhaseText('download'), /下载/);
  assert.match(ctx.petLibPhaseText('verify'), /校验/);
  assert.match(ctx.petLibPhaseText('save'), /保存/);
  assert.equal(ctx.petLibPhaseText('other'), '');
  assert.equal(ctx.petLibProviderLabel('petdex'), 'Petdex');
  assert.equal(ctx.petLibProviderLabel('awesome-codex-pet'), 'Awesome Codex Pet');
  assert.match(ctx.petLibProviderLabel('local'), /本地导入/);
  assert.match(ctx.petLibProviderLabel(undefined), /未知/);
  assert.match(ctx.petLibFormatText(1), /V1/);
  assert.match(ctx.petLibFormatText(2), /V2/);
});
test('HTML 转义：不可信 displayName/author/license 不产生标签', () => {
  const ctx = mkCtx(); load(ctx);
  const evil = '<img src=x onerror=alert(1)>';
  const html = ctx.petLibItemHtml(Object.assign(pkgOf('petdex-ok'), { displayName: evil, author: '"><script>', license: '"onload' }), []);
  assert.ok(!html.includes('<img'), '无原始 img 标签');
  assert.ok(!html.includes('<script'), '无原始 script 标签');
  assert.ok(html.includes('&lt;img'), '已转义');
  const plan = ctx.petLibSummaryHtml(Object.assign(planOf('t'), { author: evil, license: '<b>' }));
  assert.ok(!plan.includes('<img'));
  assert.ok(plan.includes('&lt;b&gt;'), 'license 已转义');
});

/* ---------- 设置卡（06 静态骨架 + 本分片回填） ---------- */
test('设置卡：旧主进程隐藏入口且不 probe；支持时回填且 probe 一次、列表签名门控', () => {
  const ctx = mkCtx(); load(ctx);
  const { panel, card } = mkPanelWithCard(ctx);
  seedCardCtls(card);
  ctx.__client.supported = false;
  assert.equal(ctx.zuPetLibSyncPanel(panel), false);
  assert.equal(card.hidden, true);
  assert.equal(ctx.__calls.probe.length, 0, '不支持不发 probe');

  ctx.__client.supported = true;
  assert.equal(ctx.zuPetLibSyncPanel(panel), true);
  assert.equal(card.hidden, false);
  assert.equal(ctx.__calls.probe.length, 1);
  assert.match(card._q['.zu-pet-count'].textContent, /启用 0\/8 · 库 0\/50 · 素材 0\.0\/128 MiB/);
  assert.equal(card._q['.zu-pet-empty'].hidden, false, '空库显示引导（骨架带文案，回填只切 hidden）');
  assert.equal(card._q['.zu-pet-list']._html, '');

  assert.equal(card._q['.zu-pet-list']._htmlSets, 1, '首帧已回填（空列表赋一次）');
  ctx.zuPetLibSyncPanel(panel);
  assert.equal(card._q['.zu-pet-list']._htmlSets, 1, '列表签名未变不重绘');
  assert.equal(ctx.__calls.probe.length, 1, 'probe 只发一次');
});
test('设置卡：列表条目、V2 环视解锁、控件值回填与禁用态', () => {
  const ctx = mkCtx(); load(ctx);
  const { panel, card } = mkPanelWithCard(ctx);
  const ctl = seedCardCtls(card);
  const v2 = pkgOf('petdex-v2'); v2.format = 2;
  ctx.__client.packages = [pkgOf('petdex-v1'), v2];
  ctx.zuPetLibSyncPanel(panel);
  assert.equal(card._q['.zu-pet-empty'].hidden, true, '有库不显示空态');
  const listHtml = card._q['.zu-pet-list']._html;
  assert.ok(listHtml.includes('Pet petdex-v1') && listHtml.includes('petdex-v2'));
  assert.ok(listHtml.includes('许可证未知'), '缺许可证显示未知');
  assert.ok(listHtml.includes('aria-pressed="false"'), '未启用态');
  assert.equal(ctl.lookC.disabled, true, '无启用 V2：环视禁用');
  assert.equal(ctl.radiusR.disabled, true);
  assert.equal(card._q['.zu-pet-looknote'].hidden, false, 'V1 禁用解释行显示');
  assert.equal(ctl.scaleR.value, '100');
  assert.equal(ctl.radiusR.value, '220');
  assert.match(ctl.scaleVal.textContent, /100%/);
  assert.match(ctl.radiusVal.textContent, /220px/);

  ctx.__client.config.enabledCustomIds = ['petdex-v2'];
  ctx.zuPetLibSyncPanel(panel);
  assert.equal(ctl.lookC.disabled, false, '启用 V2 后环视解锁');
  assert.equal(ctl.radiusR.disabled, false);
  assert.equal(card._q['.zu-pet-looknote'].hidden, true, '解释行隐藏');
  assert.equal(ctl.lookC.checked, true);
  assert.match(card._q['.zu-pet-count'].textContent, /启用 1\/8/);
  const item = listHtmlAt(card);
  assert.ok(item.includes('aria-pressed="true"'), '启用态条目');
  function listHtmlAt(c) { return c._q['.zu-pet-list']._html; }

  ctx.__client.config.placement = 'free';
  ctx.__client.config.scalePercent = 150;
  ctx.__client.config.radius = 100;
  ctx.__client.config.hoverEnabled = false;
  ctx.__client.config.lookEnabled = false;
  ctx.zuPetLibSyncPanel(panel);
  assert.equal(ctl.scaleR.value, '150');
  assert.match(ctl.scaleVal.textContent, /150%/);
  assert.equal(ctl.radiusR.value, '100');
  assert.equal(ctl.hoverC.checked, false);
  assert.equal(ctl.lookC.checked, false);
  const segs = card._qa['.zu-pet-seg-btn'];
  assert.ok(segs, '分段按钮经 seed 表断言（真实 DOM 走 querySelectorAll）');
});
test('设置卡：控件写回（scale/radius/hover/look）走 setConfig', () => {
  const ctx = mkCtx(); load(ctx);
  const { panel, card } = mkPanelWithCard(ctx);
  const ctl = seedCardCtls(card);
  ctx.zuPetLibSyncPanel(panel);   /* 先 sync：填值并接线 */
  ctl.scaleR.value = '120'; ctl.radiusR.value = '300';
  ctl.hoverC.checked = false; ctl.lookC.checked = true;
  ctl.scaleR.dispatch('change');
  ctl.radiusR.dispatch('change');
  ctl.hoverC.dispatch('change');
  ctl.lookC.dispatch('change');
  assert.deepEqual(plain(ctx.__calls.setConfig), [
    { scalePercent: 120 }, { radius: 300 }, { hoverEnabled: false }, { lookEnabled: true },
  ]);
});
test('设置卡：接线一次性（data-zu-pet-wired 防重复挂监听）', () => {
  const ctx = mkCtx(); load(ctx);
  const { panel, card } = mkPanelWithCard(ctx);
  const ctl = seedCardCtls(card);
  ctx.zuPetLibSyncPanel(panel);
  ctx.zuPetLibSyncPanel(panel);
  assert.equal(ctl.scaleR.listeners.change.length, 1, '重复 sync 不重复挂监听');
});
test('zuPetLibNotice：写卡状态区 role=status；卡不在面板时空操作', () => {
  const ctx = mkCtx(); load(ctx);
  assert.doesNotThrow(() => ctx.zuPetLibNotice('早于任何 sync 的提示'), '未 sync 时静默');
  const { panel, card } = mkPanelWithCard(ctx);
  seedCardCtls(card);
  ctx.zuPetLibSyncPanel(panel);
  ctx.zuPetLibNotice('已达上限');
  const st = card._q['.zu-pet-status'];
  assert.equal(st.textContent, '已达上限');
  ctx.zuPetLibNotice(null);
  assert.equal(st.textContent, '');
});
test('上限口径归 zuMascotCapCheck：ok=false 拦截启用并透传 msg；G 缺席时放行', () => {
  const ctx = mkCtx(); load(ctx);
  const { panel, card } = mkPanelWithCard(ctx);
  seedCardCtls(card);
  ctx.__client.packages = [pkgOf('petdex-a')];
  ctx.zuPetLibSyncPanel(panel);
  ctx.zuMascotCapCheck = () => ({ ok: false, count: 8, max: 8, msg: '可见宠物已达上限（测试）' });

  const item = mkEl('div'); item.setAttribute('data-key', 'petdex-a'); item.classList.add('zu-pet-item');
  const toggleBtn = mkEl('button'); toggleBtn.setAttribute('data-act', 'toggle'); toggleBtn.classList.add('zu-pet-act');
  item.appendChild(toggleBtn);
  ctx.zuPetLibPanelClick({ target: toggleBtn }, panel);
  assert.equal(ctx.__calls.setConfig.length, 0, '超限不发请求');
  assert.match(card._q['.zu-pet-status'].textContent, /已达上限/);

  const ctx2 = mkCtx(); load(ctx2);
  delete ctx2.zuMascotCapCheck;   /* G 未集成：放行，交主进程 config 校验兜底 */
  const p2 = mkPanelWithCard(ctx2);
  seedCardCtls(p2.card);
  ctx2.__client.packages = [pkgOf('petdex-a')];
  ctx2.zuPetLibSyncPanel(p2.panel);
  const item2 = mkEl('div'); item2.setAttribute('data-key', 'petdex-a'); item2.classList.add('zu-pet-item');
  const toggle2 = mkEl('button'); toggle2.setAttribute('data-act', 'toggle'); toggle2.classList.add('zu-pet-act');
  item2.appendChild(toggle2);
  ctx2.zuPetLibPanelClick({ target: toggle2 }, p2.panel);
  assert.deepEqual(plain(ctx2.__calls.setConfig[0]), { enabledCustomIds: ['petdex-a'] });
});
test('zuPetLibRestAll：有启用项才发 CAS 清空；失败提示并 probe 回填；空库不发请求', () => {
  const ctx = mkCtx(); load(ctx);
  const { panel, card } = mkPanelWithCard(ctx);
  seedCardCtls(card);
  ctx.__client.packages = [pkgOf('petdex-a')];
  ctx.zuPetLibSyncPanel(panel);   /* 先 sync：petLibPanelRef 就位，失败提示才能落状态区 */
  assert.equal(ctx.zuPetLibRestAll(), false, '空启用不发请求');
  ctx.__client.config.enabledCustomIds = ['petdex-a', 'petdex-b'];
  assert.equal(ctx.zuPetLibRestAll(), true);
  assert.deepEqual(plain(ctx.__calls.setConfig[0]), { enabledCustomIds: [] });

  ctx.__client.config.enabledCustomIds = ['petdex-a'];
  ctx.__client.failConfig = 'conflict';
  ctx.__calls.setConfig.length = 0;
  ctx.__calls.probe.length = 0;
  assert.equal(ctx.zuPetLibRestAll(), true);
  assert.deepEqual(plain(ctx.__calls.setConfig[0]), { enabledCustomIds: [] });
  assert.equal(ctx.__calls.probe.length, 1, 'conflict 触发 probe');
  assert.match(card._q['.zu-pet-status'].textContent, /保存失败/, '失败经 zuPetLibNotice 提示');
});

test('zuPetLibPanelClick：启用/移除确认/位置/重置/添加，非宠物点击不消费', () => {
  const ctx = mkCtx(); load(ctx);
  const { panel, card } = mkPanelWithCard(ctx);
  seedCardCtls(card);
  ctx.__client.packages = [pkgOf('petdex-a')];
  ctx.zuPetLibSyncPanel(panel);

  const item = mkEl('div'); item.setAttribute('data-key', 'petdex-a'); item.classList.add('zu-pet-item');
  const toggleBtn = mkEl('button'); toggleBtn.setAttribute('data-act', 'toggle'); toggleBtn.classList.add('zu-pet-act');
  item.appendChild(toggleBtn);
  ctx.zuPetLibPanelClick({ target: toggleBtn }, panel);
  assert.deepEqual(plain(ctx.__calls.setConfig[0]), { enabledCustomIds: ['petdex-a'] });
  ctx.zuPetLibPanelClick({ target: toggleBtn }, panel);
  assert.deepEqual(plain(ctx.__calls.setConfig[1]), { enabledCustomIds: [] }, '再点一次停用');

  const rmBtn = mkEl('button'); rmBtn.setAttribute('data-act', 'remove'); rmBtn.classList.add('zu-pet-act'); rmBtn.classList.add('zu-pet-danger');
  item.appendChild(rmBtn);
  ctx.zuPetLibPanelClick({ target: rmBtn }, panel);
  assert.equal(ctx.__calls.confirm.length, 1, '移除走 zuConfirm');
  assert.ok(ctx.__calls.confirm[0][0].includes('移除'));
  ctx.__confirmCb()();
  assert.deepEqual(plain(ctx.__calls.remove[0]), ['petdex-a', 4]);

  const seg = mkEl('button'); seg.setAttribute('data-placement', 'free'); seg.classList.add('zu-pet-seg-btn');
  ctx.zuPetLibPanelClick({ target: seg }, panel);
  assert.deepEqual(plain(ctx.__calls.setConfig[ctx.__calls.setConfig.length - 1]), { placement: 'free' });

  const reset = mkEl('button');
  reset.classList.add('zu-pet-reset');
  ctx.zuPetLibPanelClick({ target: reset }, panel);
  assert.deepEqual(plain(ctx.__calls.setConfig[ctx.__calls.setConfig.length - 1]), { freePositions: {} });

  const addBtn = mkEl('button'); addBtn.classList.add('zu-pet-add');
  assert.equal(ctx.zuPetLibPanelClick({ target: addBtn }, panel), true, '添加宠物开弹窗');
  assert.equal(ctx.__doc.body.children.length, 1, '弹框根已挂');

  const other = mkEl('button');
  assert.equal(ctx.zuPetLibPanelClick({ target: other }, panel), false, '无关点击不消费');
});

/* ---------- 添加弹窗 ---------- */
function openModal(ctx) {
  boot(ctx);
  assert.equal(ctx.zuPetLibOpenModal(null), true);
  const root = ctx.__doc.body.children[ctx.__doc.body.children.length - 1];
  assert.equal(root.attrs['class'], 'zu-pet-lib-dlg');
  assert.equal(root.attrs.role, 'dialog');
  assert.equal(root.attrs['aria-modal'], 'true');
  return root;
}

test('弹窗：打开骨架、aria、解析→provider 二选一→重发→parsed→install', () => {
  const ctx = mkCtx();
  const root = openModal(ctx);
  const card = root.children[0];
  const inp = card._q['.zu-pet-lib-in'];
  assert.ok(inp.focusCount >= 1, '初始焦点入输入框');
  assert.ok(card._html.includes('在线安装') && card._html.includes('本地导入'));
  assert.ok(card._html.includes('role="status" aria-live="polite"'), 'aria-live 状态区（壳 HTML）');

  inp.value = 'npx petdex install some-slug';
  card.dispatch('click', { target: hit('.zu-pet-lib-resolve') });
  assert.deepEqual(ctx.__calls.resolve, [['npx petdex install some-slug', null]], '裸 slug 首发不带 provider');
  assert.match(card._q['.zu-pet-lib-status'].textContent, /解析中/);

  ctx.__client.__resolveDone({ ok: true, plan: Object.assign(planOf('t0'), { requiresProviderConfirmation: true, token: null }) });
  assert.ok(card._q['.zu-pet-lib-plan']._html.includes('data-provider="petdex"'));
  assert.ok(card._q['.zu-pet-lib-plan']._html.includes('awesome-codex-pet'), '两画廊二选一');

  card.dispatch('click', { target: hit('.zu-pet-lib-prov', { getAttribute: () => 'petdex' }) });
  assert.deepEqual(ctx.__calls.resolve[1], ['npx petdex install some-slug', 'petdex'], '带 provider 重发');

  ctx.__client.__resolveDone({ ok: true, plan: planOf('tok1') });
  assert.ok(card._q['.zu-pet-lib-plan']._html.includes('格式 V2'));
  assert.ok(card._q['.zu-pet-lib-plan']._html.includes('许可证未知'));
  assert.ok(card._q['.zu-pet-lib-foot']._html.includes('安装'));

  card.dispatch('click', { target: hit('.zu-pet-lib-install') });
  assert.deepEqual(ctx.__calls.install, [['tok1', false]], '先不带 replaceApproved');
  assert.match(card._q['.zu-pet-lib-status'].textContent, /下载中/);
  assert.ok(card._q['.zu-pet-lib-foot']._html.includes('取消'));
});

test('弹窗：exists→zuConfirm 替换→install(true)→done→启用开关→完成', () => {
  const ctx = mkCtx();
  const root = openModal(ctx);
  const card = root.children[0];
  const inp = card._q['.zu-pet-lib-in'];
  inp.value = 'x';
  card.dispatch('click', { target: hit('.zu-pet-lib-resolve') });
  const p = planOf('tok1');
  p.existing = { key: 'petdex-some-slug', displayName: 'Old Slug', format: 2 };
  ctx.__client.__resolveDone({ ok: true, plan: p });
  assert.ok(card._q['.zu-pet-lib-plan']._html.includes('将替换现有宠物'), '解析期预告替换');
  card.dispatch('click', { target: hit('.zu-pet-lib-install') });
  ctx.__client.__installDone({ ok: false, error: 'exists', detail: 'dup' });
  assert.equal(ctx.__calls.install.length, 1);
  assert.equal(ctx.__calls.confirm.length, 1, 'exists 出替换确认');
  assert.ok(ctx.__calls.confirm[0][0].includes('替换宠物'));
  assert.ok(ctx.__calls.confirm[0][1].includes('Old Slug'));
  ctx.__confirmCb()();
  assert.deepEqual(ctx.__calls.install[1], ['tok1', true], '确认后 replaceApproved');
  ctx.__client.__installDone({ ok: true, revision: 5, package: { key: 'petdex-some-slug' }, taskId: 't9' });
  assert.match(card._q['.zu-pet-lib-status'].textContent, /安装成功/);
  assert.match(card._q['.zu-pet-lib-status'].textContent, /已加入我的宠物/);
  assert.ok(card._q['.zu-pet-lib-plan']._html.includes('zu-pet-lib-ennow'));
  assert.ok(card._q['.zu-pet-lib-foot']._html.includes('完成'));
  card.dispatch('change', { target: hit('.zu-pet-lib-ennow', { checked: true }) });
  assert.deepEqual(plain(ctx.__calls.setConfig[0]), { enabledCustomIds: ['petdex-some-slug'] }, '成功后由用户手动启用');
  card.dispatch('click', { target: hit('.zu-pet-lib-done') });
  assert.equal(ctx.__doc.body.children.length, 0, '完成关弹框');
});

test('弹窗：成功后启用超限走 zuMascotCapCheck，恢复勾选并提示', () => {
  const ctx = mkCtx();
  const root = openModal(ctx);
  const card = root.children[0];
  const inp = card._q['.zu-pet-lib-in'];
  inp.value = 's';
  card.dispatch('click', { target: hit('.zu-pet-lib-resolve') });
  ctx.__client.__resolveDone({ ok: true, plan: planOf('tok1') });
  card.dispatch('click', { target: hit('.zu-pet-lib-install') });
  ctx.__client.__installDone({ ok: true, revision: 5, package: { key: 'petdex-some-slug' }, taskId: 't9' });
  ctx.zuMascotCapCheck = () => ({ ok: false, count: 8, max: 8, msg: '可见宠物已达上限（测试）' });
  card.dispatch('change', { target: hit('.zu-pet-lib-ennow', { checked: true }) });
  assert.equal(ctx.__calls.setConfig.length, 0, '超限不启用');
  assert.match(card._q['.zu-pet-lib-status'].textContent, /已达上限/);
});

test('弹窗：progress 三态、taskId 采纳、Esc 中止在途、迟到回执不重开', () => {
  const ctx = mkCtx();
  const opener = mkEl('button');
  boot(ctx);
  assert.equal(ctx.zuPetLibOpenModal(opener), true);
  const doc = ctx.__doc;
  const root = doc.body.children[0];
  const card = root.children[0];
  const inp = card._q['.zu-pet-lib-in'];
  inp.value = 's';
  card.dispatch('click', { target: hit('.zu-pet-lib-resolve') });
  ctx.__client.__resolveDone({ ok: true, plan: planOf('tok1') });
  card.dispatch('click', { target: hit('.zu-pet-lib-install') });
  assert.equal(ctx.__client.__subs.length, 1, 'boot 已订阅推送');

  const push = (msg) => ctx.__client.__subs[0](Object.assign({ protocol: 1 }, msg));
  push({ kind: 'progress', taskId: 't1', phase: 'download', received: 100, total: null });
  assert.ok(card._q['.zu-pet-lib-plan']._html.includes('zu-pet-indet'), 'total=null 不定进度');
  push({ kind: 'progress', taskId: 't1', phase: 'download', received: 50, total: 200 });
  assert.ok(card._q['.zu-pet-lib-plan']._html.includes('25%'), '定进度百分比');
  push({ kind: 'progress', taskId: 't1', phase: 'verify', received: 50, total: 200 });
  assert.match(card._q['.zu-pet-lib-status'].textContent, /校验中/);
  push({ kind: 'progress', taskId: 't1', phase: 'save', received: 50, total: 200 });
  assert.match(card._q['.zu-pet-lib-status'].textContent, /保存中/);
  push({ kind: 'progress', taskId: 'other', phase: 'save', received: 1, total: 1 });
  assert.ok(!card._q['.zu-pet-lib-plan']._html.includes('100%'), '他人任务不串台');

  doc.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {}, target: card });
  assert.ok(ctx.__calls.cancel.includes('t1'), 'Esc 中止在途任务');
  assert.equal(doc.body.children.length, 0, '弹框已摘除');
  assert.equal(opener.focusCount, 1, '焦点归还 opener');

  ctx.__client.__installDone({ ok: true, revision: 6, package: { key: 'petdex-some-slug' }, taskId: 't1' });
  assert.equal(doc.body.children.length, 0, '迟到回执不得重开面板');
  ctx.__client.__resolveDone({ ok: true, plan: planOf('tok2') });
  assert.equal(doc.body.children.length, 0, '迟到的 resolve 回执同样丢弃');
});

test('弹窗：无 progress 时 Esc 经 tasks 扫描找到 taskId 取消；遮罩点击关闭', () => {
  const ctx = mkCtx();
  boot(ctx);
  const doc = ctx.__doc;
  ctx.zuPetLibOpenModal(null);
  const root = doc.body.children[0];
  const card = root.children[0];
  const inp = card._q['.zu-pet-lib-in'];
  inp.value = 's';
  card.dispatch('click', { target: hit('.zu-pet-lib-resolve') });
  ctx.__client.__resolveDone({ ok: true, plan: planOf('tok1') });
  card.dispatch('click', { target: hit('.zu-pet-lib-install') });
  ctx.__client.tasks = [{ token: 'tok1', taskId: 't7' }];
  doc.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {}, target: card });
  assert.ok(ctx.__calls.cancel.includes('t7'), 'tasks 扫描兜底取消');

  ctx.zuPetLibOpenModal(null);
  const root2 = doc.body.children[0];
  root2.dispatch('mousedown', { target: root2 });
  assert.equal(doc.body.children.length, 0, '点遮罩关闭');
});

test('弹窗：本地导入 tab、取消回执、成功 plan；Enter 触发解析；空输入提示', () => {
  const ctx = mkCtx();
  boot(ctx);
  const doc = ctx.__doc;
  ctx.zuPetLibOpenModal(null);
  const root = doc.body.children[0];
  const card = root.children[0];
  card.dispatch('click', { target: hit('.zu-pet-lib-tab', { getAttribute: () => 'local' }) });
  assert.equal(card._q['[data-pane="online"]'].hidden, true, '在线 pane 收起');
  assert.equal(card._q['[data-pane="local"]'].hidden, false, '本地 pane 展开');
  card.dispatch('click', { target: hit('.zu-pet-lib-localpick') });
  assert.equal(ctx.__calls.importLocal.length, 1);
  ctx.__client.__localDone({ ok: true, cancelled: true });
  assert.equal(card._q['.zu-pet-lib-foot']._html, '', '取消后无可安装项');
  card.dispatch('click', { target: hit('.zu-pet-lib-localpick') });
  ctx.__client.__localDone({ ok: true, plan: Object.assign(planOf('tk2'), { provider: 'local', source: 'local' }) });
  assert.ok(card._q['.zu-pet-lib-foot']._html.includes('安装'));

  const inp = card._q['.zu-pet-lib-in'];
  card.dispatch('click', { target: hit('.zu-pet-lib-tab', { getAttribute: () => 'online' }) });
  inp.value = 'npx --yes @legeling/codex-pet install a--b';
  inp.dispatch('keydown', { key: 'Enter', preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(ctx.__calls.resolve[ctx.__calls.resolve.length - 1], ['npx --yes @legeling/codex-pet install a--b', null], '输入框 Enter 即解析');
  ctx.__client.__resolveDone({ ok: true, plan: planOf('tkA') });   /* 完成首次解析，回到可操作态 */

  inp.value = '   ';
  card.dispatch('click', { target: hit('.zu-pet-lib-resolve') });
  assert.match(card._q['.zu-pet-lib-status'].textContent, /先粘贴/, '空输入提示且不发请求');
  assert.equal(ctx.__calls.resolve.length, 1);
});

test('弹窗：焦点陷阱循环与 opener 归还回退', () => {
  const ctx = mkCtx();
  boot(ctx);
  const doc = ctx.__doc;
  ctx.zuPetLibOpenModal(null);
  const root = doc.body.children[0];
  const card = root.children[0];
  const b1 = mkEl('button'); const b2 = mkEl('button'); const b3 = mkEl('button');
  card._qa['button,input,select,textarea,[tabindex]'] = [b1, b2, b3];

  doc.activeElement = b3;
  doc.dispatch('keydown', { key: 'Tab', shiftKey: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(b1.focusCount, 1, '末尾 Tab 回到第一个');
  doc.activeElement = b1;
  doc.dispatch('keydown', { key: 'Tab', shiftKey: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(b3.focusCount, 1, '首元素 Shift+Tab 回到最后');
  doc.activeElement = null;
  doc.dispatch('keydown', { key: 'Tab', shiftKey: false, preventDefault() {}, stopPropagation() {} });
  assert.ok(b1.focusCount >= 1, '焦点不在框内时落回第一个可聚焦元素');

  const opener = mkEl('button');
  ctx.zuPetLibClose('x');
  ctx.zuPetLibOpenModal(opener);
  ctx.zuPetLibClose('x');
  assert.equal(opener.focusCount, 1, '归还 opener');

  const gone = mkEl('button');
  gone.remove();
  ctx.zuPetLibOpenModal(gone);
  ctx.zuPetLibClose('esc');
  assert.ok(doc._q['.zu-pet-add'].focusCount >= 1, 'opener 已脱离 DOM：回退设置卡添加按钮');
});

test('推送：view/config/ready 触发卡重 sync；protocol 不符忽略；stale 代自清订阅', () => {
  const ctx = mkCtx(); load(ctx);
  const { panel, card } = mkPanelWithCard(ctx);
  seedCardCtls(card);
  boot(ctx);
  ctx.zuPetLibSyncPanel(panel);
  ctx.__client.cfgRevision += 1;
  ctx.__client.packages = [pkgOf('petdex-x')];
  ctx.__client.config.enabledCustomIds = ['petdex-x'];
  ctx.__client.__subs[0]({ protocol: 1, kind: 'config' });
  assert.equal(card._q['.zu-pet-list']._htmlSets, 2, 'config 推送后列表按新签名重建');
  ctx.__client.__subs[0]({ protocol: 0, kind: 'config' });
  assert.equal(card._q['.zu-pet-list']._htmlSets, 2, 'protocol 不符忽略');

  const staleCtx = mkCtx(); load(staleCtx);
  let isStale = true;
  staleCtx.stale = () => isStale;
  boot(staleCtx);
  assert.equal((staleCtx.__client.__subs || []).length, 0, 'stale 代不订阅（boot 早退）');
});

/* ---------- 登记点（主 Agent 已按合同 §10.4 集成；此处做对称断言） ---------- */
test('九处登记点：.zu-pet-lib-dlg 进 ZU_UI_ROOTS/自清/no-drag/isOwnOverlay/OWN_LAYER_SEL/豁免/perf/规格/06 样式', (t) => {
  const uiA = rd('src/overlay/00-ui-a-tokens-and-icons.js');
  if (!uiA.includes('.zu-pet-lib-dlg')) return t.skip('共享段尚未集成');
  assert.ok(uiA.includes('".zu-pet-lib-dlg"'), '#1 ZU_UI_ROOTS');
  const bootSrc = rd('src/overlay/00-boot-state-i18n.js');
  assert.ok(bootSrc.includes('.zu-pet-lib-dlg'), '#2 启动自清');
  const s06 = rd('src/overlay/06-instance-dom-and-styles.js');
  assert.ok(/\.zu-pet-lib-dlg\{[^}]*no-drag|\.zu-ud-dlg,\.zu-pet-lib-dlg\{-webkit-app-region:no-drag\}/.test(s06), '#3 no-drag');
  const s08 = rd('src/overlay/08-instance-bridge-and-subrate.js');
  assert.ok(s08.includes('.zu-pet-lib-dlg'), '#4 tip 外点豁免');
  const s09 = rd('src/overlay/09-instance-settings-and-notes.js');
  assert.ok(s09.includes('.zu-pet-lib-dlg'), '#5 inModal 豁免');
  assert.ok(s09.includes('zuPetLibPanelClick') && s09.includes('zuPetLibSyncPanel'), '#5b sync/click 接线');
  const s10 = rd('src/overlay/10-instance-subpanel-and-composer.js');
  assert.ok(s10.includes('.zu-pet-lib-dlg') && /OWN_LAYER_SEL = "[^"]*zu-pet-lib-dlg/.test(s10), '#6/#7 isOwnOverlay + OWN_LAYER_SEL');
  const perf = rd('src/overlay/05-perf-observe.js');
  assert.ok(perf.includes('.zu-pet-lib-dlg'), '#8 性能观测自有 UI');
  const spec = rd('specs/ui-design-system.md');
  assert.ok(spec.includes('.zu-pet-lib-dlg'), '#9 §11 浮层表');
});
test('06 样式与「我的宠物」骨架并入（主 Agent splice 后自动生效）', (t) => {
  const s06 = rd('src/overlay/06-instance-dom-and-styles.js');
  if (!s06.includes('zu-pet-lib-bar')) return t.skip('06 样式/骨架待主 Agent 并入（等 H 交付片段）');
  assert.ok(s06.includes('.zu-pet-lib-card') && s06.includes('zu-pet-lib-bar'), '#3b 弹框样式块并入 06');
  assert.ok(s06.includes('zu-pet-card') && s06.includes('zu-pet-status'), '#3c 设置卡骨架（含状态区）在 06');
  assert.ok(/prefers-reduced-motion[^{]*\{[^}]*zu-pet-lib-bar/.test(s06) || s06.includes('zu-pet-lib-bar{animation:none'), 'reduced-motion 覆盖弹框进度动画');
});
test('ZU_ICONS 新图标登记：plus/external/folder/swap/trash（主 Agent 集成后生效）', (t) => {
  const uiA = rd('src/overlay/00-ui-a-tokens-and-icons.js');
  if (!uiA.includes('plus:')) return t.skip('共享段尚未集成');
  for (const name of ['plus', 'external', 'folder', 'swap', 'trash']) {
    assert.ok(new RegExp('\\n\\s*' + name + ":\\s*'<").test(uiA), '图标登记: ' + name);
  }
});

// ---------- 主 Agent 集成用例：缩略图走真实 05-pet-sprite 适配器与 05-pet-client 的回执形状 ----------
test('集成：缩略图按 05-pet-client 的 {ok, blob} 回执取图，位图就绪（onReady）才画，失败回执不画', async () => {
  const SPRITE = readOverlayPart('05-pet-sprite.js');
  const ctx = mkCtx();
  const draws = [];
  const ctx2d = {
    imageSmoothingEnabled: undefined,
    drawImage: (...a) => draws.push(a),
    getImageData: () => ({ data: new Uint8Array(192 * 208 * 4) }),
  };
  ctx.__doc.createElement = (tag) => { const el = mkEl(tag); el.getContext = () => ctx2d; return el; };
  let decodeCalls = 0;
  ctx.createImageBitmap = () => { decodeCalls++; return Promise.resolve(bitmap); };   // 真实解码器会给带尺寸的位图
  vm.runInNewContext(SPRITE, ctx, { filename: '05-pet-sprite.js' });
  load(ctx);
  const sha = 'a'.repeat(64);
  const pkgs = [Object.assign(pkgOf('petdex-boba'), { atlas: { sha256: sha } })];
  const bitmap = { width: 1536, height: 1872, closed: false, close() { this.closed = true; } };
  const replies = [];
  ctx.zuPetClient.loadAsset = (key, s, done) => { replies.push([key, s]); done(replies.length === 1 ? { ok: true, blob: bitmap, cached: false } : { ok: false, error: 'not_found' }); };
  const card = mkEl('div');
  const mkItem = (key) => { const it = mkEl('div'); it.setAttribute('data-key', key); const cv = mkEl('canvas'); cv.isConnected = true; cv.getContext = () => ctx2d; it._q['.zu-pet-thumb'] = cv; return it; };
  const okItem = mkItem('petdex-boba');
  const badItem = mkEl('div');   // 没有可加载的素材（第二条目不在库里）
  badItem.setAttribute('data-key', 'petdex-gone');
  card._qa['.zu-pet-item'] = [okItem, badItem];
  ctx.petLibDrawThumbs(card, pkgs);
  assert.deepEqual(replies, [['petdex-boba', sha]], 'only packages with an atlas sha are fetched');
  // 位图带 width/height 时解码同步落定：先有一次 alpha 扫描（整格 192×208），随后 onReady 画缩略帧
  assert.equal(okItem._q['.zu-pet-thumb'].width, 72, 'canvas sized from the adapter geometry');
  await new Promise((r) => setImmediate(r));
  assert.equal(draws.length, 2, 'one alpha scan + one thumbnail frame, nothing else');
  assert.deepEqual(draws[0].slice(1), [0, 0, 192, 208, 0, 0, 192, 208], 'alpha scan reads the idle cell at native size');
  assert.deepEqual(draws[1].slice(1), [0, 0, 192, 208, 0, 0, 72, 78], 'idle cell (0,0) drawn at 100% scale (72×78)');
  assert.equal(ctx.zuPetDiag().sprites, 0, 'thumbnail adapters are disposed after drawing');
  // Blob 入参（无 width/height）：解码异步，onReady 到了才画
  const blob = { size: 18894, type: 'image/webp' };
  const replies2 = [];
  ctx.zuPetClient.loadAsset = (key, s, done) => { replies2.push(key); done({ ok: true, blob }); };
  const item2 = mkItem('petdex-boba');
  card._qa['.zu-pet-item'] = [item2];
  const before = draws.length;
  ctx.petLibDrawThumbs(card, pkgs);
  assert.equal(draws.length, before, 'not drawn before the decode settles');
  await new Promise((r) => setImmediate(r));
  assert.equal(draws.length, before + 2, 'alpha scan + one thumbnail frame once the bitmap is ready');
  assert.equal(decodeCalls, 1);
  // 失败回执：不画、不抛
  const item3 = mkItem('petdex-boba');
  card._qa['.zu-pet-item'] = [item3];
  ctx.zuPetClient.loadAsset = (key, s, done) => done({ ok: false, error: 'not_found' });
  ctx.petLibDrawThumbs(card, pkgs);
  await new Promise((r) => setImmediate(r));
  assert.equal(draws.length, before + 2, 'failed asset replies draw nothing');
});
