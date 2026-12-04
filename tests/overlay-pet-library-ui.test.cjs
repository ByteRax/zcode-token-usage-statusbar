'use strict';
/* 05-pet-library-ui 分片测试：纯函数文案/HTML、设置卡（06 静态骨架回填）与控件写回、
 * 添加弹窗状态机（provider 二选一 / exists 替换确认 / progress 三态 / Esc 中止 / 迟到回执丢弃）、
 * zuPetLibNotice / zuPetLibRestAll（§10.4 增补）、焦点陷阱与归还、登记点（主 Agent 集成后自动
 * 从 skip 变为断言）。直接读分片源码载入 vm，不依赖 overlay.js 产物（集成拼接前产物不含本分片
 * 属正常）。DOM 桩：querySelector 首查自动补齐稳定桩元素（忠实镜像真实 DOM「壳里总包含这些节点」）；
 * querySelectorAll 走 seed 表（_qa），closest 只支持类选择器（分片内全是类选择器）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ROOT, readOverlayPart } = require('./helpers/overlay-extract.cjs');
const vm = require('node:vm');

const SRC = readOverlayPart('05-pet-library-ui.js');
const CLIENT_SRC = readOverlayPart('05-pet-client.js');
const SPRITE_SRC = readOverlayPart('05-pet-sprite.js');
/* ROOT 取自测试助手（path.join 结果在 win32 下是反斜杠，不能用 /\/src\/overlay$/ 正则去尾）；rd 读不到直接抛：
 * 读失败返回空串会让「不含某写法」这类否定断言假绿（2026-12-02 Windows CI 实证） */
const rd = (p) => require('node:fs').readFileSync(require('node:path').join(ROOT, p), 'utf8');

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
  const calls = { setConfig: [], resolve: [], install: [], cancel: [], remove: [], importLocal: [], probe: [], confirm: [], withdraw: [] };
  let confirmCb = null;
  const client = {
    supported: true,
    packages: [],
    config: { schemaVersion: 1, revision: 0, enabledCustomIds: [], placement: 'composer', lookEnabled: true, hoverEnabled: true, radius: 220, scalePercent: 100, freePositions: {} },
    libRevision: 4, cfgRevision: 7, totalBytes: 0,
    caps: { maxVisible: 16, maxPackages: 50, maxTotalBytes: 134217728 },   // v557 起上限 16
    tasks: {},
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
    /* v613：按 action 撤回渲染端发送队列（真实实现在 05-pet-client）；桩与真实现同语义——只撤三种弹框 action 并记账，过滤语义另由 overlay-pet-client 专测在真实现上钉住 */
    withdrawQueued() {
      calls.withdraw.push(1);
      const q = ctx.__win && ctx.__win.__zusagePluginRequests;
      if (!q) return 0;
      let n = 0;
      for (let i = q.length - 1; i >= 0; i--) {
        if (q[i].action === 'pet-lib-resolve' || q[i].action === 'pet-lib-import-local' || q[i].action === 'pet-lib-install') { q.splice(i, 1); n++; }
      }
      return n;
    },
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
    window: { zcode: null, __zusagePluginRequests: [] },
    stale: () => false,
    state: { lang: 'zh' },
    zuConfirm: (title, desc2, ok, onOk) => { calls.confirm.push([title, desc2, ok]); confirmCb = onOk; },
    zuIcon: (name, size) => '<i data-zuicon="' + name + '"></i>',
    zuPetClient: client,
    zuMascotCapCheck: (delta) => {
      const n = client.config.enabledCustomIds.length + (delta || 0);
      return { ok: n <= 16, count: n, max: 16, msg: n > 16 ? '可见宠物已达上限' : '' };
    },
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
  ctx.__win = ctx.window;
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
/* 从真实渲染的 HTML 串里解析匹配片段的 <button ...> 节点，还原真实 class 与 data-* 属性，杜绝手造假类名测试。 */
function parseBtnFromHtml(html, attrNeedle) {
  const re = /<button\b([^>]*)>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const attrsStr = m[1];
    if (attrNeedle && !attrsStr.includes(attrNeedle)) continue;
    const btn = mkEl('button');
    const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
    let a;
    while ((a = attrRe.exec(attrsStr)) !== null) btn.setAttribute(a[1], a[2]);
    return btn;
  }
  return null;
}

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
test('petdex 本地导入兼容（issue #672）：manifest_bad_field 带 detail 后缀、id_normalized 警示中英可用', () => {
  const ctx = mkCtx(); load(ctx);
  assert.equal(ctx.petLibErrText('manifest_bad_field', { detail: 'id' }), '清单字段不合法。 (id)', 'detail 以后缀缀在文案后');
  assert.equal(ctx.petLibErrText('manifest_bad_field'), '清单字段不合法。', '无 detail 不加后缀');
  assert.ok(ctx.petLibWarningText('id_normalized').includes('规范化'), '中文警示文案');
  ctx.state.lang = 'en';
  assert.ok(ctx.petLibWarningText('id_normalized').includes('normalized'), '英文警示文案');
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
  assert.match(card._q['.zu-pet-count'].textContent, /启用 0\/16 · 库 0\/50 · 素材 0\.0\/128 MiB/);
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
  assert.ok(/<div class="zu-pet-item"[^>]*data-enabled="0"/.test(listHtml), '未启用条目用 data-enabled="0"');
  assert.ok(!/<div class="zu-pet-item"[^>]*aria-pressed/.test(listHtml), '非交互 .zu-pet-item 不标 aria-pressed');
  assert.ok(/<button[^>]*data-act="toggle"[^>]*aria-pressed="false"/.test(listHtml), '交互开关按钮保留 aria-pressed');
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
  assert.match(card._q['.zu-pet-count'].textContent, /启用 1\/16/);
  const item = listHtmlAt(card);
  assert.ok(/<div class="zu-pet-item"[^>]*data-enabled="1"/.test(item), '启用态条目用 data-enabled="1"');
  assert.ok(/<button[^>]*data-act="toggle"[^>]*aria-pressed="true"/.test(item), '启用态按钮 aria-pressed="true"');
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
  const provHtml = card._q['.zu-pet-lib-plan']._html;
  assert.ok(provHtml.includes('data-provider="petdex"'));
  assert.ok(provHtml.includes('awesome-codex-pet'), '两画廊二选一');
  const petdexBtn = parseBtnFromHtml(provHtml, 'data-provider="petdex"');
  const acpBtn = parseBtnFromHtml(provHtml, 'data-provider="awesome-codex-pet"');
  assert.ok(petdexBtn && acpBtn, '真实 HTML 渲染出两个画廊按钮');
  assert.ok(petdexBtn.classList.contains('zu-pet-lib-prov') && acpBtn.classList.contains('zu-pet-lib-prov'), '两个按钮都带 .zu-pet-lib-prov 类');

  card.dispatch('click', { target: petdexBtn });
  assert.deepEqual(ctx.__calls.resolve[1], ['npx petdex install some-slug', 'petdex'], '点击真实渲染按钮带 provider 重发');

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

test('弹窗：plan.sameContent（同键同内容）不预告替换，install 直接成功且不出 zuConfirm', () => {
  const ctx = mkCtx();
  const root = openModal(ctx);
  const card = root.children[0];
  const inp = card._q['.zu-pet-lib-in'];
  inp.value = 'x';
  card.dispatch('click', { target: hit('.zu-pet-lib-resolve') });
  const p = planOf('tok1');
  p.existing = { key: 'petdex-some-slug', displayName: 'Old Slug', format: 2 };
  p.sameContent = true;
  p.replaceRequested = false;
  ctx.__client.__resolveDone({ ok: true, plan: p });
  const html = card._q['.zu-pet-lib-plan']._html;
  assert.ok(!html.includes('将替换现有宠物'), '同内容不预告替换');
  assert.ok(html.includes('内容相同，无需替换'), '同内容给出幂等提示');
  assert.ok(html.includes('Old Slug'), '提示点名既有宠物');
  card.dispatch('click', { target: hit('.zu-pet-lib-install') });
  assert.deepEqual(ctx.__calls.install[0], ['tok1', false], '不带 replaceApproved（主进程按哈希幂等成功）');
  ctx.__client.__installDone({ ok: true, revision: 5, package: { key: 'petdex-some-slug' }, taskId: null });
  assert.equal(ctx.__calls.confirm.length, 0, '全程不出替换确认');
  assert.match(card._q['.zu-pet-lib-status'].textContent, /安装成功/);
  assert.ok(card._q['.zu-pet-lib-foot']._html.includes('完成'));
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

test('跨分片真实集成（05-pet-client + 05-pet-library-ui）：progress 三态、taskId 采纳、Esc 中止在途、view/config 自动刷新、迟到回执不重开', () => {
  const reqs = [];
  const ctx = mkCtx({
    FATAL: {},
    pluginRequest(action, extra, done) { reqs.push({ action, extra, done }); },
    window: { zcode: null, __zusagePluginState: { petLibrary: true } },
  });
  delete ctx.zuPetClient;   // 使用真实 05-pet-client.js，不伪造带 protocol 的订阅事件
  vm.runInNewContext(CLIENT_SRC, ctx, { filename: '05-pet-client.js' });
  boot(ctx);
  const { panel, card: settingsCard } = mkPanelWithCard(ctx);
  seedCardCtls(settingsCard);
  // 真实主进程推送初始 view + config
  ctx.zuPetClient.onPush({ protocol: 1, kind: 'view', revision: 1, packages: [], totalBytes: 0 });
  ctx.zuPetClient.onPush({ protocol: 1, kind: 'config', revision: 1, config: { schemaVersion: 1, revision: 1, enabledCustomIds: [], placement: 'composer', lookEnabled: true, hoverEnabled: true, radius: 220, scalePercent: 100, freePositions: {} } });
  assert.equal(ctx.zuPetLibSyncPanel(panel), true);
  const setsBefore = settingsCard._q['.zu-pet-list']._htmlSets;

  // 真实主进程推送新包（rev 2）：zuPetClient.notify 不带 protocol，UI 必须收到并刷新列表
  ctx.zuPetClient.onPush({ protocol: 1, kind: 'view', revision: 2, packages: [pkgOf('petdex-x')], totalBytes: 15360 });
  assert.equal(settingsCard._q['.zu-pet-list']._htmlSets, setsBefore + 1, '真实 view 推送触发设置卡列表重绘');

  // 非法 protocol 在 zuPetClient.onPush 层被拒，不触发 UI 更新
  ctx.zuPetClient.onPush({ protocol: 0, kind: 'view', revision: 3, packages: [], totalBytes: 0 });
  assert.equal(settingsCard._q['.zu-pet-list']._htmlSets, setsBefore + 1, 'protocol 不符在 client 入口被忽略');

  // 弹窗安装 + 真实 progress 推送驱动三态与取消
  const opener = mkEl('button');
  const doc = ctx.__doc;
  assert.equal(ctx.zuPetLibOpenModal(opener), true);
  const root = doc.body.children[0];
  const card = root.children[0];
  const inp = card._q['.zu-pet-lib-in'];
  inp.value = 's';
  card.dispatch('click', { target: hit('.zu-pet-lib-resolve') });
  reqs.find((r) => r.action === 'pet-lib-resolve').done({ ok: true, protocol: 1, plan: planOf('tok1') });
  card.dispatch('click', { target: hit('.zu-pet-lib-install') });
  const installReq = reqs.find((r) => r.action === 'pet-lib-install');

  ctx.zuPetClient.onPush({ protocol: 1, kind: 'progress', taskId: 't1', phase: 'download', received: 100, total: null });
  assert.ok(card._q['.zu-pet-lib-plan']._html.includes('zu-pet-indet'), 'total=null 不定进度');
  ctx.zuPetClient.onPush({ protocol: 1, kind: 'progress', taskId: 't1', phase: 'download', received: 50, total: 200 });
  assert.ok(card._q['.zu-pet-lib-plan']._html.includes('25%'), '定进度百分比');
  ctx.zuPetClient.onPush({ protocol: 1, kind: 'progress', taskId: 't1', phase: 'verify', received: 50, total: 200 });
  assert.match(card._q['.zu-pet-lib-status'].textContent, /校验中/);
  ctx.zuPetClient.onPush({ protocol: 1, kind: 'progress', taskId: 't1', phase: 'save', received: 50, total: 200 });
  assert.match(card._q['.zu-pet-lib-status'].textContent, /保存中/);
  ctx.zuPetClient.onPush({ protocol: 1, kind: 'progress', taskId: 'other', phase: 'save', received: 1, total: 1 });
  assert.ok(!card._q['.zu-pet-lib-plan']._html.includes('100%'), '他人任务不串台');

  doc.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {}, target: card });
  const cancelReq = reqs.find((r) => r.action === 'pet-lib-cancel');
  assert.ok(cancelReq && cancelReq.extra.taskId === 't1', 'Esc 中止在途任务并发送真实 pet-lib-cancel');
  assert.equal(doc.body.children.length, 0, '弹框已摘除');
  assert.equal(opener.focusCount, 1, '焦点归还 opener');

  installReq.done({ ok: true, protocol: 1, revision: 6, package: { key: 'petdex-some-slug' }, taskId: 't1' });
  assert.equal(doc.body.children.length, 0, '迟到回执不得重开面板');
});

test('弹窗：无 progress 时 Esc 经真实 st.tasks 映射扫描找到 taskId 取消（不误取消早于本次安装的旧任务）；遮罩点击关闭', () => {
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
  // 预埋一条更早的历史任务，确保不会误取消
  ctx.__client.tasks = {
    't-old': { phase: 'save', received: 100, total: 100, at: Date.now() - 10000 },
  };
  card.dispatch('click', { target: hit('.zu-pet-lib-install') });
  // 按 05-pet-client 真实映射形状写入本次任务（无 token / taskId 属性）
  ctx.__client.tasks['t7'] = { phase: 'download', received: 50, total: 100, at: Date.now() + 5 };
  doc.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {}, target: card });
  assert.deepEqual(ctx.__calls.cancel, ['t7'], 'st.tasks 映射兜底精准取消本次活跃任务');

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

test('推送：真实 05-pet-client config/view 通知触发卡重 sync；stale 代不订阅且自清', () => {
  const ctx = mkCtx({ FATAL: {}, pluginRequest() {} });
  delete ctx.zuPetClient;
  vm.runInNewContext(CLIENT_SRC, ctx, { filename: '05-pet-client.js' });
  const { panel, card } = mkPanelWithCard(ctx);
  seedCardCtls(card);
  boot(ctx);
  ctx.zuPetClient.onPush({ protocol: 1, kind: 'view', revision: 1, packages: [], totalBytes: 0 });
  ctx.zuPetClient.onPush({ protocol: 1, kind: 'config', revision: 1, config: { enabledCustomIds: [], placement: 'composer', lookEnabled: true, hoverEnabled: true, radius: 220, scalePercent: 100, freePositions: {} } });
  ctx.zuPetLibSyncPanel(panel);
  const sets0 = card._q['.zu-pet-list']._htmlSets;
  ctx.zuPetClient.onPush({ protocol: 1, kind: 'view', revision: 2, packages: [pkgOf('petdex-x')], totalBytes: 15360 });
  ctx.zuPetClient.onPush({ protocol: 1, kind: 'config', revision: 2, config: { enabledCustomIds: ['petdex-x'], placement: 'composer', lookEnabled: true, hoverEnabled: true, radius: 220, scalePercent: 100, freePositions: {} } });
  assert.ok(card._q['.zu-pet-list']._htmlSets >= sets0 + 2, '真实 view/config 推送触发列表按新签名重建');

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
  /* Pet 3.0（specs/smart-pet-center-ui.md）：右键菜单根 .zu-pet3-menu 与轻对话框根 .zu-pet3-dlg 是新的 body 级根，
   * 与 .zu-pet-lib-dlg 九处同权登记（子菜单 flyout .zu-pet3-sub 挂菜单根内，自清选择器一并兜底）。 */
  assert.ok(uiA.includes('".zu-pet3-menu"') && uiA.includes('".zu-pet3-dlg"'), 'pet3 #1 ZU_UI_ROOTS');
  assert.ok(bootSrc.includes('.zu-pet3-menu') && bootSrc.includes('.zu-pet3-sub') && bootSrc.includes('.zu-pet3-dlg'), 'pet3 #2 启动自清');
  assert.ok(/\.zu-pet3-menu[^{]*\{[^}]*no-drag/.test(s06) && /\.zu-pet3-dlg[^{]*\{[^}]*no-drag/.test(s06) && /\.zu-pet3-sub[^{]*\{[^}]*no-drag/.test(s06), 'pet3 #3 no-drag');
  assert.ok(s08.includes('.zu-pet3-menu') && s08.includes('.zu-pet3-dlg'), 'pet3 #4 tip 外点豁免');
  assert.ok(s09.includes('.zu-pet3-menu') && s09.includes('.zu-pet3-dlg'), 'pet3 #5 inModal 豁免');
  assert.ok(/OWN_LAYER_SEL = "[^"]*zu-pet3-menu/.test(s10) && s10.includes('.zu-pet3-dlg'), 'pet3 #6/#7 isOwnOverlay + OWN_LAYER_SEL');
  assert.ok(perf.includes('.zu-pet3-menu') && perf.includes('.zu-pet3-dlg'), 'pet3 #8 性能观测自有 UI');
  assert.ok(spec.includes('.zu-pet3-menu') && spec.includes('.zu-pet3-dlg'), 'pet3 #9 §11 浮层表');
  const s01 = rd('src/overlay/01-git-and-doc-tooltips.js');
  assert.ok(/ZU_SET_CHILD_MODAL_SEL = "[^"]*zu-pet3-menu/.test(s01) && /ZU_SET_OWN_DIALOG_SEL = "[^"]*zu-pet3-dlg/.test(s01), 'pet3 设置面板子弹窗白名单');
  /* 聊天浮窗根 .zu-pet3-chat（specs/smart-pet-env-chat.md）与样式表 style.zu-pet3-chat-style：同权登记 */
  assert.ok(uiA.includes('".zu-pet3-chat"'), 'chat #1 ZU_UI_ROOTS');
  assert.ok(bootSrc.includes('.zu-pet3-chat,style.zu-pet3-chat-style'), 'chat #2 启动自清（含样式表）');
  assert.ok(/\.zu-pet3-chat[^{]*\{[^}]*no-drag/.test(s06), 'chat #3 no-drag');
  assert.ok(s08.includes('.zu-pet3-chat') && s09.includes('.zu-pet3-chat'), 'chat #4/#5 tip 外点豁免 + inModal');
  assert.ok(/OWN_LAYER_SEL = "[^"]*zu-pet3-chat/.test(s10), 'chat #6/#7 isOwnOverlay + OWN_LAYER_SEL');
  assert.ok(perf.includes('.zu-pet3-chat'), 'chat #8 性能观测自有 UI');
  assert.ok(/ZU_SET_CHILD_MODAL_SEL = "[^"]*zu-pet3-chat/.test(s01), 'chat 设置面板子弹窗白名单');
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

/* ---------- 第一轮对抗审查修复回归（J-R1-RENDER-10/18/20/21/23） ---------- */
test('面板重建后列表签名门重置（v561 fix 回归防护：0e314a38 合并丢行事故）', () => {
  const ctx = mkCtx(); load(ctx);
  const { panel, card } = mkPanelWithCard(ctx);
  seedCardCtls(card);
  const pkg = pkgOf('petdex-x');
  ctx.__client.packages = [pkg];
  ctx.zuPetLibSyncPanel(panel);
  const sets1 = card._q['.zu-pet-list']._htmlSets;
  assert.ok(sets1 >= 1, 'first sync renders the list');
  // 模拟面板重建：新建 panel + card（新 DOM），但 petLibPanelRef 需指向新 panel
  const { panel: panel2, card: card2 } = mkPanelWithCard(ctx);
  seedCardCtls(card2);
  card2._q['.zu-pet-list'] = card2._q['.zu-pet-list'] || mkEl('div');
  // 如果 listSig 没有因面板变化重置，card2 的列表不会被填充
  ctx.zuPetLibSyncPanel(panel2);
  assert.ok(card2._q['.zu-pet-list']._htmlSets >= 1 || card2._q['.zu-pet-list'].innerHTML.length > 0,
    'new panel instance forces list re-render (petLibListSig was reset)');
});

test('内置宠横幅（v558）：在库未启用且未关闭时展示，一键启用走 toggle 路径，关闭写 localStorage 并隐藏', () => {
  const ctx = mkCtx(); load(ctx);
  const { panel, card } = mkPanelWithCard(ctx);
  seedCardCtls(card);
  // 假 DOM：横幅外壳与三节点手工挂进注册表（与 06 骨架节点一一对应）
  const banner = mkEl('div'); banner.setAttribute('class', 'zu-pet-builtin'); banner.hidden = true;
  const bName = mkEl('span'); bName.setAttribute('class', 'zu-pet-builtin-name');
  const bOn = mkEl('button'); bOn.setAttribute('class', 'zu-pet-builtin-on');
  const bX = mkEl('button'); bX.setAttribute('class', 'zu-pet-builtin-x');
  banner._q['.zu-pet-builtin-name'] = bName;
  banner._q['.zu-pet-builtin-on'] = bOn;
  banner._q['.zu-pet-builtin-x'] = bX;
  card._q['.zu-pet-builtin'] = banner;
  const builtin = pkgOf('petdex-x'); builtin.key = 'local-glm-girl'; builtin.displayName = '智谱娘 · 小谱'; builtin.format = 2;
  ctx.__client.packages = [builtin];
  ctx.zuPetLibSyncPanel(panel);
  assert.equal(banner.hidden, false, 'seeded-but-disabled builtin shows the banner');
  assert.equal(bName.textContent, '智谱娘 · 小谱', 'banner shows the display name');
  const deltas = [];
  ctx.zuMascotCapCheck = (d) => { deltas.push(d || 0); return { ok: true, count: 1, max: 16, msg: '' }; };
  // 横幅按钮走面板级点击委托（与列表开关同通道）；目标节点的 closest 以 hit 桩直供命中
  const onHit = hit('.zu-pet-builtin-on');
  ctx.zuPetLibPanelClick({ target: onHit }, panel);
  assert.deepEqual(deltas, [1], 'one-click enable goes through petLibToggleKey (cap-checked)');
  assert.deepEqual(plain(ctx.__calls.setConfig), [{ enabledCustomIds: ['local-glm-girl'] }], 'enable writes the config');
  ctx.__client.config.enabledCustomIds = ['local-glm-girl'];
  ctx.zuPetLibSyncPanel(panel);
  assert.equal(banner.hidden, true, 'enabled builtin hides the banner');

  // 关闭：写 localStorage 且立即隐藏；关闭后再 sync 不再出现
  const store2 = {};
  const bannerX = mkEl('button'); bannerX.setAttribute('class', 'zu-pet-builtin-x');
  banner.appendChild(bannerX);   // parentNode 链接通 closest('.zu-pet-builtin')
  ctx.localStorage = { getItem: (k) => (k in store2 ? store2[k] : null), setItem: (k, v) => { store2[k] = String(v); } };
  ctx.__client.config.enabledCustomIds = [];
  ctx.zuPetLibSyncPanel(panel);
  assert.equal(banner.hidden, false, 'disabled again shows the banner');
  ctx.zuPetLibPanelClick({ target: bannerX }, panel);
  assert.equal(store2['zusage3.petBuiltinHint'], '1', 'dismiss persists to localStorage');
  assert.equal(banner.hidden, true, 'dismiss hides immediately');
  ctx.zuPetLibSyncPanel(panel);
  assert.equal(banner.hidden, true, 'dismissed stays hidden across syncs');
});

test('上限校验 delta=1：已有 16 只可见宠时启用新宠（列表与弹窗立即启用）均传 delta=1 拦截第 17 只', () => {
  const ctx = mkCtx(); load(ctx);
  const { panel, card } = mkPanelWithCard(ctx);
  seedCardCtls(card);
  ctx.__client.packages = [pkgOf('petdex-new')];
  const deltas = [];
  // 模拟已满 16 只可见宠（count = 16 + enabledCustom + delta；v557 起上限 16）
  ctx.zuMascotCapCheck = (delta) => {
    deltas.push(delta);
    const n = 16 + ctx.__client.config.enabledCustomIds.length + (delta || 0);
    return { ok: n <= 16, count: n, max: 16, msg: n > 16 ? '可见宠物已达上限（最多 16 只）' : '' };
  };
  ctx.zuPetLibSyncPanel(panel);

  const item = mkEl('div'); item.setAttribute('data-key', 'petdex-new'); item.classList.add('zu-pet-item');
  const toggleBtn = mkEl('button'); toggleBtn.setAttribute('data-act', 'toggle'); toggleBtn.classList.add('zu-pet-act');
  item.appendChild(toggleBtn);
  ctx.zuPetLibPanelClick({ target: toggleBtn }, panel);
  assert.deepEqual(deltas, [1], 'petLibToggleKey 以 delta=1 调用 zuMascotCapCheck');
  assert.equal(ctx.__calls.setConfig.length, 0, '第 17 只被拒绝');
  assert.match(card._q['.zu-pet-status'].textContent, /最多 16 只/);

  // 弹窗安装成功后勾选「立即启用」同样传 delta=1
  const root = openModal(ctx);
  const mcard = root.children[0];
  mcard._q['.zu-pet-lib-in'].value = 'new';
  mcard.dispatch('click', { target: hit('.zu-pet-lib-resolve') });
  ctx.__client.__resolveDone({ ok: true, plan: planOf('tok-cap') });
  mcard.dispatch('click', { target: hit('.zu-pet-lib-install') });
  ctx.__client.__installDone({ ok: true, revision: 5, package: { key: 'petdex-new' }, taskId: 't-cap' });
  const enNow = hit('.zu-pet-lib-ennow', { checked: true });
  mcard.dispatch('change', { target: enNow });
  assert.deepEqual(deltas, [1, 1], 'petLibModalChange 同样以 delta=1 调用 zuMascotCapCheck');
  assert.equal(enNow.checked, false, '拦截后恢复未勾选');
  assert.equal(ctx.__calls.setConfig.length, 0);
});

test('zuConfirm 叠在 .zu-pet-lib-dlg 上时 petLibOnKey 放行 Tab 与 Escape，确认框关闭后恢复接管', () => {
  const ctx = mkCtx();
  const doc = ctx.__doc;
  const origQs = doc.querySelector;
  let confirmDlg = null;
  doc.querySelector = (s) => (s === '.zu-compact-dlg' ? confirmDlg : origQs(s));
  let confirmClosed = false;
  ctx.zuConfirm = (title, desc, okText, onOk) => {
    confirmDlg = mkEl('div');
    confirmDlg.className = 'zu-compact-dlg';
    doc.body.appendChild(confirmDlg);
    const okBtn = mkEl('button'); okBtn.className = 'zu-compact-ok';
    doc.activeElement = okBtn;
    const onConfKey = (ev) => {
      if (ev.key === 'Escape') {
        confirmClosed = true;
        doc.removeEventListener('keydown', onConfKey);
        confirmDlg.remove();
        confirmDlg = null;
        doc.activeElement = null;
      }
    };
    doc.addEventListener('keydown', onConfKey);
  };
  const root = openModal(ctx);
  const card = root.children[0];
  const modalBtn = mkEl('button');
  card._qa['button,input,select,textarea,[tabindex]'] = [modalBtn];
  card._q['.zu-pet-lib-in'].value = 'dup';
  card.dispatch('click', { target: hit('.zu-pet-lib-resolve') });
  ctx.__client.__resolveDone({ ok: true, plan: planOf('tok-dup') });
  card.dispatch('click', { target: hit('.zu-pet-lib-install') });
  ctx.__client.__installDone({ ok: false, error: 'exists' });

  // zuConfirm 激活时按 Tab 不得劫持焦点回底层弹框
  doc.dispatch('keydown', { key: 'Tab', shiftKey: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(modalBtn.focusCount, 0, 'zuConfirm 激活时 Tab 不劫回底层弹框');
  // 按 Escape 只关闭 zuConfirm，底层 .zu-pet-lib-dlg 仍保留在可安装态
  doc.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(confirmClosed, true, 'zuConfirm 收到 Escape 并关闭');
  assert.equal(doc.body.children.length, 1, '底层 .zu-pet-lib-dlg 仍打开');
  // 确认框已关闭，再按 Escape 才关闭 .zu-pet-lib-dlg
  doc.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(doc.body.children.length, 0, '确认框关闭后底层弹框恢复响应 Escape');
});

test('petLibErrText 返回纯文本：textContent 无 &lt; 露出，HTML 位 errbox 只转义一次', () => {
  const ctx = mkCtx(); load(ctx);
  const raw = ctx.petLibErrText('unknown_manifest_key', { detail: '<bad>&key' });
  assert.ok(raw.includes('<bad>&key'), '纯文本保留原始字符给 textContent');
  assert.ok(!raw.includes('&lt;') && !raw.includes('&amp;'), '纯文本不提前转义');
  const fallback = ctx.petLibErrText('unknown_code_xyz', { detail: '<a>&b' });
  assert.ok(fallback.includes('<a>&b') && !fallback.includes('&lt;'), '兜底错误同样返回纯文本');
  const errHtml = ctx.petLibPlanHtml({ phase: 'error', error: { error: 'unknown_manifest_key', detail: '<bad>&key' } });
  assert.ok(errHtml.includes('&lt;bad&gt;&amp;key'), 'HTML 位转义一次');
  assert.ok(!errHtml.includes('&amp;lt;') && !errHtml.includes('<bad>'), '无双重转义也无原始标签');
});

test('petLibDrawThumbs 同步失败（bad_atlas）通过 onError(_c, adp) 立即 dispose 释放 slot.refs', () => {
  const ctx = mkCtx({ window: { zcode: null, __zusageDiag: {} } });
  vm.runInNewContext(SPRITE_SRC, ctx, { filename: '05-pet-sprite.js' });
  let created = null;
  const origCreate = ctx.zuPetCreateSpriteAdapter;
  ctx.zuPetCreateSpriteAdapter = (opts) => {
    created = origCreate(opts);
    return created;
  };
  load(ctx);
  const sha = '8'.repeat(64);
  ctx.zuPetClient.loadAsset = (_k, _s, done) => done({ ok: true, blob: { width: 500, height: 500, close() {} } });
  const cv = mkEl('canvas'); cv.isConnected = true;
  const item = mkEl('div'); item.setAttribute('data-key', 'local-bad'); item._q['.zu-pet-thumb'] = cv;
  const card = mkEl('div'); card._qa['.zu-pet-item'] = [item];
  ctx.petLibDrawThumbs(card, [{ key: 'local-bad', format: 2, atlas: { sha256: sha } }]);
  assert.ok(created, 'adapter 已创建');
  assert.equal(created.disposed, true, '同步 onError 立即 dispose 适配器');
  assert.equal(created.slot.refs, 0, 'slot.refs 归零无泄漏');
});

test('界面细节：遮罩语义 Token、滑块 input 实时读数、英文界面 Petdex 外链切换、06 样式对齐 data-enabled', () => {
  // (a) & (b) 06 样式不含未定义 --zu-pet-scrim，且条目激活选择器改用 data-enabled="1"
  const s06 = rd('src/overlay/06-instance-dom-and-styles.js');
  assert.ok(!s06.includes('--zu-pet-scrim'), '不再引用未定义的 --zu-pet-scrim');
  assert.ok(s06.includes('color-mix(in srgb,var(--zu-ui-c-bg,var(--color-background,#111)) 45%,transparent)'), '遮罩对齐 --zu-ui-c-bg 语义 Token');
  assert.ok(s06.includes('.zu-pet-item[data-enabled=\\"1\\"]'), '条目高亮改用 data-enabled="1"');
  assert.ok(!s06.includes('.zu-pet-item[aria-pressed=\\"true\\"]'), '移除非交互容器的 aria-pressed 样式');

  // (c) 尺寸 / 环视半径滑块 input 实时更新读数且不提前发 setConfig
  const ctx = mkCtx(); load(ctx);
  const { panel, card } = mkPanelWithCard(ctx);
  const ctl = seedCardCtls(card);
  ctx.zuPetLibSyncPanel(panel);
  ctl.scaleR.value = '135';
  ctl.scaleR.dispatch('input');
  assert.equal(ctl.scaleVal.textContent, '135%', 'scale 滑块拖动实时更新读数');
  ctl.radiusR.value = '340';
  ctl.radiusR.dispatch('input');
  assert.equal(ctl.radiusVal.textContent, '340px', 'radius 滑块拖动实时更新读数');
  assert.equal(ctx.__calls.setConfig.length, 0, 'input 阶段不频繁发 setConfig，松手 change 才写');

  // (d) 英文界面 Petdex 切 /docs，中文保持 /zh/docs，CodexPet 保持 /zh/install
  ctx.state.lang = 'zh';
  const zhShell = ctx.petLibShellHtml();
  assert.ok(zhShell.includes('data-url="https://petdex.dev/zh/collections"'), 'Petdex 指向中文合集页（v562 用户指定）');
  assert.ok(zhShell.includes('data-url="https://codexpet.top/#gallery"'), 'CodexPet 指向画廊合集页（v561）');
  assert.ok(zhShell.includes('data-url="https://codex-pets.net/"'), 'Codex Pets 渠道指向 codex-pets.net（v572 用户指定）');
  assert.ok(zhShell.includes('>Codex Pets <'), '渠道按钮文案 Codex Pets（v572）');
  const petUiSrc = readOverlayPart('05-pet-library-ui.js');
  assert.ok(petUiSrc.includes('if (provider === "codex-pet-share") return "Codex Pets";'), 'provider 标签映射在位（v572）');
  assert.ok(petUiSrc.includes('三个画廊'), 'unsupported_input 文案升级为三画廊');
  ctx.state.lang = 'en';
  const enShell = ctx.petLibShellHtml();
  assert.ok(enShell.includes('data-url="https://petdex.dev/zh/collections"'), '英文界面同指中文合集页（v562）');
  assert.ok(enShell.includes('data-url="https://codexpet.top/#gallery"'), '英文界面同指画廊合集页（v561 起不分语言）');
});

/* ---------- 第二轮对抗审查与真机预验修复回归（J-R2-RENDER-05/07、真机 3/4、重置联动） ---------- */
test('J-R2-RENDER-05：15 原生在场 + 异步启用 1 只第三方在途时，再点第 16 只原生（或第 2 只第三方）被 zuMascotCapCheck 拦截；回执后恢复', () => {
  const ctx = mkCtx();
  let nativeCount = 15;
  let pendingCb = null;
  let pendingPatch = null;
  ctx.__client.setConfig = (patch, done) => {
    ctx.__calls.setConfig.push(patch);
    pendingPatch = patch;
    pendingCb = done;
  };
  ctx.zuMascotCapCheck = (delta) => {
    const n = nativeCount + ctx.__client.config.enabledCustomIds.length + (delta || 0);
    return { ok: n <= 16, count: n, max: 16, msg: n > 16 ? '可见宠物上限 16 只' : '' };
  };
  load(ctx);
  const { panel, card } = mkPanelWithCard(ctx);
  seedCardCtls(card);
  ctx.__client.packages = [pkgOf('petdex-a'), pkgOf('petdex-b')];
  ctx.zuPetLibSyncPanel(panel);

  // 第 1 步：点击启用第三方 petdex-a（15+0+1=16 放行，但 setConfig 异步在途）
  ctx.petLibToggleKey('petdex-a');
  assert.equal(ctx.__calls.setConfig.length, 1);
  assert.deepEqual(plain(pendingPatch), { enabledCustomIds: ['petdex-a'] });

  // 第 2 步：在途期间再次点同一 key 防重入；点另一只第三方 petdex-b 被拒
  ctx.petLibToggleKey('petdex-a');
  assert.equal(ctx.__calls.setConfig.length, 1, '同一 key 在途防重入');
  ctx.petLibToggleKey('petdex-b');
  assert.equal(ctx.__calls.setConfig.length, 1, '第 2 只第三方在途超限被拒');

  // 第 3 步：在途期间点原生花名册第 16 只（09 分片先将原生数置 16 再调 zuMascotCapCheck()）
  nativeCount = 16;
  const nativeCap = ctx.zuMascotCapCheck();
  assert.equal(nativeCap.ok, false, '在途第三方计入上限，第 16 只原生被拒');
  assert.equal(nativeCap.count, 17);

  // 第 4 步：模拟 config 推送先于回执落地——不重复计双份
  nativeCount = 15;
  ctx.__client.config.enabledCustomIds = ['petdex-a'];
  const afterPush = ctx.zuMascotCapCheck();
  assert.equal(afterPush.ok, true, 'config 推送已落盘后不重复计算在途键');
  assert.equal(afterPush.count, 16);

  // 第 5 步：模拟回执失败后在途记录立即释放
  ctx.__client.config.enabledCustomIds = [];
  pendingCb({ ok: false, error: 'conflict' });
  const afterFail = ctx.zuMascotCapCheck();
  assert.equal(afterFail.ok, true, '回执结算后在途计数归零');
  assert.equal(afterFail.count, 15);
});

test('J-R2-RENDER-07：parsing 阶段关闭/按 Esc 触发 petLibCancelTask 时不扫描 st.tasks 误取消历史任务', () => {
  const ctx = mkCtx();
  ctx.__client.tasks = {
    'old-finished-task-99': { phase: 'save', received: 100, total: 100, at: 5000 },
  };
  const root = openModal(ctx);
  const card = root.children[0];
  card._q['.zu-pet-lib-in'].value = 'boba';
  card.dispatch('click', { target: hit('.zu-pet-lib-resolve') });
  assert.equal(ctx.__calls.resolve.length, 1);
  // parsing 阶段按 Esc 关闭弹框：绝不能误取消 old-finished-task-99
  ctx.__doc.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {}, target: card });
  assert.deepEqual(ctx.__calls.cancel, [], 'parsing 阶段关闭不得扫描 st.tasks 取消无关历史任务');
});

test('真机问题 3：添加弹框各态文案在中英文下都只出现一次（无 status/plan 双行重复），且保留计划卡片信息行', () => {
  const countOcc = (s, sub) => (sub ? s.split(sub).length - 1 : 0);
  for (const lang of ['zh', 'en']) {
    const ctx = mkCtx();
    ctx.state.lang = lang;
    const root = openModal(ctx);
    const card = root.children[0];
    const combined = () => String(card._q['.zu-pet-lib-status'].textContent || '') + '\n' + String(card._q['.zu-pet-lib-plan']._html || '');

    // 1. parsing
    card._q['.zu-pet-lib-in'].value = 'boba';
    card.dispatch('click', { target: hit('.zu-pet-lib-resolve') });
    const parseLabel = lang === 'en' ? 'Parsing…' : '解析中…';
    assert.equal(countOcc(combined(), parseLabel), 1, lang + ' parsing 文案只出现一次');

    // 2. parsed：保留全部信息行（来源/ID/格式/作者/许可/大小/警告）
    const p = Object.assign(planOf('tok-3'), { author: 'alice', license: 'CC BY-NC 4.0', warnings: ['no_upstream_checksum'] });
    ctx.__client.__resolveDone({ ok: true, plan: p });
    const planHtml = card._q['.zu-pet-lib-plan']._html;
    assert.ok(planHtml.includes('Petdex') && planHtml.includes('some-slug') && planHtml.includes('V2') && planHtml.includes('alice') && planHtml.includes('CC BY-NC 4.0') && planHtml.includes('MiB'), lang + ' 保留计划卡片信息行');
    assert.ok(planHtml.includes('zu-pet-lib-warn'), lang + ' 保留警告行');
    assert.equal(card._q['.zu-pet-lib-status'].textContent, '', lang + ' parsed 态 status 为空');

    // 3. installing（无总量 total:null 时不得重复「下载中…」）
    card.dispatch('click', { target: hit('.zu-pet-lib-install') });
    const dlLabel = lang === 'en' ? 'Downloading…' : '下载中…';
    assert.equal(countOcc(combined(), dlLabel), 1, lang + ' downloading 无总量时文案只出现一次');
    assert.ok(card._q['.zu-pet-lib-plan']._html.includes('zu-pet-indet'), lang + ' 仍保留不定进度条');
    // 有总量时 status 是阶段名、plan 是百分比与字节数，互不重复
    ctx.__client.__subs.forEach((fn) => fn({ kind: 'progress', taskId: 't-p3', phase: 'download', received: 100, total: 200 }));
    assert.equal(countOcc(combined(), dlLabel), 1, lang + ' downloading 有总量时阶段文案仍只出现一次');
    assert.ok(card._q['.zu-pet-lib-plan']._html.includes('50%'), lang + ' 有总量时展示百分比');

    // 4. error（清单与图集不一致只出现一次，且无 status 重复）
    ctx.__client.__installDone({ ok: false, error: 'manifest_atlas_mismatch' });
    const errLabel = lang === 'en' ? 'The manifest and the spritesheet disagree.' : '清单与图集不一致。';
    assert.equal(countOcc(combined(), errLabel), 1, lang + ' error 文案只出现一次');
    assert.equal(card._q['.zu-pet-lib-status'].textContent, '', lang + ' error 态 status 留空不重复');

    // 5. done（安装成功 · 已加入我的宠物只出现一次，保留「立即启用」复选框）
    card.dispatch('click', { target: hit('.zu-pet-lib-retry') });
    ctx.__client.__installDone({ ok: true, revision: 6, package: { key: 'petdex-some-slug' }, taskId: 't-p4' });
    const doneLabel = lang === 'en' ? 'Installed · Added to My pets' : '安装成功 · 已加入我的宠物';
    assert.equal(countOcc(combined(), doneLabel), 1, lang + ' done 文案只出现一次');
    assert.ok(card._q['.zu-pet-lib-plan']._html.includes('zu-pet-lib-ennow'), lang + ' done 保留立即启用复选框');
    assert.ok(!card._q['.zu-pet-lib-plan']._html.includes('zu-pet-lib-okbox'), lang + ' done 不再渲染重复的 okbox');
  }
});

test('真机问题 4（UI 侧）：收到 client suspend 事件时设置卡与弹窗显示中性「等待窗口回到前台…」文案，恢复可见后清空/还原（中英双语）', () => {
  for (const lang of ['zh', 'en']) {
    const ctx = mkCtx();
    ctx.state.lang = lang;
    boot(ctx);
    const { panel, card } = mkPanelWithCard(ctx);
    seedCardCtls(card);
    card.querySelector('.zu-pet-status');
    ctx.zuPetLibSyncPanel(panel);
    const waitRe = lang === 'en' ? /Waiting for the window/ : /等待窗口回到前台/;

    // 设置卡挂起 → 中性提示；恢复 → 清空
    ctx.__client.__subs.forEach((fn) => fn({ kind: 'suspend', on: true }));
    assert.match(card._q['.zu-pet-status'].textContent, waitRe, lang + ' 设置卡显示中性等待文案');
    assert.ok(!/失败|failed/i.test(card._q['.zu-pet-status'].textContent), lang + ' 不报失败');
    ctx.__client.__subs.forEach((fn) => fn({ kind: 'suspend', on: false }));
    assert.equal(card._q['.zu-pet-status'].textContent, '', lang + ' 恢复后清空等待文案');

    // 弹窗在 parsing 阶段挂起 → 显示中性等待文案；恢复 → 还原回解析中文案
    const root = openModal(ctx);
    const mcard = root.children[0];
    mcard._q['.zu-pet-lib-in'].value = 'boba';
    mcard.dispatch('click', { target: hit('.zu-pet-lib-resolve') });
    ctx.__client.__subs.forEach((fn) => fn({ kind: 'suspend', on: true }));
    assert.match(mcard._q['.zu-pet-lib-status'].textContent, waitRe, lang + ' 弹窗显示中性等待文案');
    assert.equal(mcard._q['.zu-pet-lib-status'].className, 'zu-pet-lib-status', lang + ' 中性样式不标红');
    ctx.__client.__subs.forEach((fn) => fn({ kind: 'suspend', on: false }));
    assert.match(mcard._q['.zu-pet-lib-status'].textContent, lang === 'en' ? /Parsing/ : /解析中/, lang + ' 恢复后还原阶段文案');
    ctx.zuPetLibClose('x');
  }
});

test('重置位置联动：点击 .zu-pet-reset 发 setConfig 后调用 zuMascotFreeReset（存在时调用、不存在或抛错时均不抛）', () => {
  // 1. 存在全局 zuMascotFreeReset：在 setConfig({ freePositions: {} }) 之后被调用
  const order = [];
  const ctx = mkCtx({ zuMascotFreeReset: () => { order.push('reset'); } });
  const origSet = ctx.__client.setConfig;
  ctx.__client.setConfig = (patch, done) => { order.push(['setConfig', patch]); return origSet(patch, done); };
  load(ctx);
  const { panel, card } = mkPanelWithCard(ctx);
  seedCardCtls(card);
  ctx.zuPetLibSyncPanel(panel);
  const resetBtn = mkEl('button');
  resetBtn.classList.add('zu-pet-reset');
  assert.equal(ctx.zuPetLibPanelClick({ target: resetBtn }, panel), true);
  assert.equal(order.length, 2);
  assert.deepEqual(plain(order[0]), ['setConfig', { freePositions: {} }]);
  assert.equal(order[1], 'reset', 'setConfig 之后立即调用 zuMascotFreeReset');

  // 2. zuMascotFreeReset 不存在时也不抛
  const ctx2 = mkCtx();
  delete ctx2.zuMascotFreeReset;
  load(ctx2);
  const p2 = mkPanelWithCard(ctx2);
  seedCardCtls(p2.card);
  ctx2.zuPetLibSyncPanel(p2.panel);
  const resetBtn2 = mkEl('button');
  resetBtn2.classList.add('zu-pet-reset');
  assert.doesNotThrow(() => ctx2.zuPetLibPanelClick({ target: resetBtn2 }, p2.panel));
  assert.deepEqual(plain(ctx2.__calls.setConfig[0]), { freePositions: {} });

  // 3. zuMascotFreeReset 内部抛错也不外泄
  const ctx3 = mkCtx({ zuMascotFreeReset: () => { throw new Error('boom'); } });
  load(ctx3);
  const p3 = mkPanelWithCard(ctx3);
  seedCardCtls(p3.card);
  ctx3.zuPetLibSyncPanel(p3.panel);
  const resetBtn3 = mkEl('button');
  resetBtn3.classList.add('zu-pet-reset');
  assert.doesNotThrow(() => ctx3.zuPetLibPanelClick({ target: resetBtn3 }, p3.panel));
});

/* ---------- 第三轮修复回归：petLibSetConfig 在途串行 + 末次意图队列（真机连点 conflict 缺陷） ---------- */
function mkCasHarness(opts) {
  const o = opts || {};
  let serverRev = 1;
  let nativeCount = o.nativeCount || 0;
  let serverCfg = Object.assign(
    { schemaVersion: 1, revision: 1, enabledCustomIds: [], placement: 'composer', lookEnabled: true, hoverEnabled: true, radius: 220, scalePercent: 100, freePositions: {} },
    o.config ? plain(o.config) : {}
  );
  const sent = [];
  const inflight = [];
  const ctx = mkCtx({
    FATAL: {},
    window: { zcode: null, __zusagePluginState: { petLibrary: true } },
    pluginRequest(action, extra, done) {
      if (action === 'pet-config-set') {
        const rec = { expectedRevision: extra.expectedRevision, patch: plain(extra.patch), done };
        sent.push({ expectedRevision: rec.expectedRevision, patch: plain(rec.patch) });
        inflight.push(rec);
        return;
      }
      if (action === 'pet-lib-list') {
        done({ ok: true, protocol: 1, revision: 1, packages: o.packages || [pkgOf('petdex-a'), pkgOf('petdex-b')], totalBytes: 0, caps: { maxVisible: 16, maxPackages: 50, maxTotalBytes: 134217728 } });
        return;
      }
      if (action === 'pet-config-get') {
        done({ ok: true, protocol: 1, revision: serverRev, config: plain(serverCfg) });
        return;
      }
    },
  });
  delete ctx.zuPetClient;
  vm.runInNewContext(CLIENT_SRC, ctx, { filename: '05-pet-client.js' });
  ctx.zuMascotCapCheck = (delta) => {
    const st = ctx.zuPetClient.get();
    const en = st && st.config && Array.isArray(st.config.enabledCustomIds) ? st.config.enabledCustomIds.length : 0;
    const n = nativeCount + en + (delta || 0);
    return { ok: n <= 16, count: n, max: 16, msg: n > 16 ? '可见宠物已达上限（最多 16 只）' : '' };
  };
  boot(ctx);
  const pkgs = o.packages || [pkgOf('petdex-a'), pkgOf('petdex-b')];
  ctx.zuPetClient.onPush({ protocol: 1, kind: 'view', revision: 1, packages: pkgs, totalBytes: 0, caps: { maxVisible: 16, maxPackages: 50, maxTotalBytes: 134217728 } });
  ctx.zuPetClient.onPush({ protocol: 1, kind: 'config', revision: serverRev, config: plain(serverCfg) });
  const { panel, card } = mkPanelWithCard(ctx);
  const ctl = seedCardCtls(card);
  card.querySelector('.zu-pet-status');
  ctx.zuPetLibSyncPanel(panel);

  function mkToggleBtn(key) {
    const item = mkEl('div'); item.setAttribute('data-key', key); item.classList.add('zu-pet-item');
    const btn = mkEl('button'); btn.setAttribute('data-act', 'toggle'); btn.classList.add('zu-pet-act');
    item.appendChild(btn);
    return btn;
  }
  function flushNext(overrideErr) {
    assert.ok(inflight.length > 0, '应有在途 pet-config-set 待结算');
    const req = inflight.shift();
    if (overrideErr) {
      req.done({ ok: false, error: overrideErr });
      return;
    }
    if (req.expectedRevision !== serverRev) {
      req.done({ ok: false, error: 'conflict' });
      return;
    }
    serverRev += 1;
    serverCfg = Object.assign({}, serverCfg, req.patch, { revision: serverRev });
    ctx.zuPetClient.onPush({ protocol: 1, kind: 'config', revision: serverRev, config: plain(serverCfg) });
    req.done({ ok: true, protocol: 1, revision: serverRev, config: plain(serverCfg) });
  }
  return {
    ctx, panel, card, ctl, sent, inflight, mkToggleBtn, flushNext,
    getServerCfg: () => plain(serverCfg),
    getServerRev: () => serverRev,
    setNativeCount: (n) => { nativeCount = n; },
    statusText: () => card._q['.zu-pet-status'].textContent,
  };
}

test('R3-UI-01：同一键 1 拍内连点两次 → 只发 2 条请求、第 2 条带新 expectedRevision、最终态=第 2 次点击、无失败文案（含 3 连点奇偶一致）', () => {
  const h = mkCasHarness();
  const btnA = h.mkToggleBtn('petdex-a');

  // 1 拍内对同一键连点两次（关 → 开 → 关）
  h.ctx.zuPetLibPanelClick({ target: btnA }, h.panel);
  h.ctx.zuPetLibPanelClick({ target: btnA }, h.panel);
  assert.equal(h.sent.length, 1, '在途期间第 2 次点击先排队不并发发送');
  assert.equal(h.sent[0].expectedRevision, 1);
  assert.deepEqual(h.sent[0].patch, { enabledCustomIds: ['petdex-a'] });
  assert.equal(h.statusText(), '', '排队期间无失败/冲突提示');

  // 第 1 条结算后自动按最新 revision 与最新 config 发第 2 条
  h.flushNext();
  assert.equal(h.sent.length, 2, '第 1 条结算后拉起排队的第 2 次点击');
  assert.equal(h.sent[1].expectedRevision, 2, '第 2 条携带更新后的 expectedRevision');
  assert.deepEqual(h.sent[1].patch, { enabledCustomIds: [] }, '第 2 条求值为停用');
  assert.equal(h.statusText(), '', '无失败提示');

  h.flushNext();
  assert.equal(h.sent.length, 2, '一共只发 2 条请求');
  assert.deepEqual(h.getServerCfg().enabledCustomIds, [], '最终状态等于第 2 次点击结果');
  assert.equal(h.statusText(), '', '全程无失败或 conflict 文案');

  // 真机场景：1 拍内对同一键连点 3 次（关 → 开 → 关 → 开）
  const h3 = mkCasHarness();
  const btnA3 = h3.mkToggleBtn('petdex-a');
  h3.ctx.zuPetLibPanelClick({ target: btnA3 }, h3.panel);
  h3.ctx.zuPetLibPanelClick({ target: btnA3 }, h3.panel);
  h3.ctx.zuPetLibPanelClick({ target: btnA3 }, h3.panel);
  assert.equal(h3.sent.length, 1, '3 连点期间仅首条在途');
  h3.flushNext();
  assert.equal(h3.sent.length, 1, '第 3 次期望态已由首条满足，不发冗余写入');
  assert.deepEqual(h3.getServerCfg().enabledCustomIds, ['petdex-a'], '3 连点最终保持启用');
  assert.equal(h3.statusText(), '', '3 连点无 conflict 文案');
});

test('R3-UI-02：快速启用两只不同宠物 → 在途串行、第 2 条基于最新 config 求值、最终 enabledCustomIds 同时含两只', () => {
  const h = mkCasHarness();
  const btnA = h.mkToggleBtn('petdex-a');
  const btnB = h.mkToggleBtn('petdex-b');

  h.ctx.zuPetLibPanelClick({ target: btnA }, h.panel);
  h.ctx.zuPetLibPanelClick({ target: btnB }, h.panel);
  assert.equal(h.sent.length, 1, '启用 B 排队等 A 结算，不并发冲突');
  assert.deepEqual(h.sent[0].patch, { enabledCustomIds: ['petdex-a'] });

  h.flushNext();
  assert.equal(h.sent.length, 2, 'A 结算后自动发出 B');
  assert.equal(h.sent[1].expectedRevision, 2, 'B 带最新 expectedRevision');
  assert.deepEqual(h.sent[1].patch, { enabledCustomIds: ['petdex-a', 'petdex-b'] }, 'B 基于最新 config 追加，不覆盖 A');

  h.flushNext();
  assert.deepEqual(h.getServerCfg().enabledCustomIds, ['petdex-a', 'petdex-b'], '最终同时包含两只宠物');
  assert.equal(h.statusText(), '', '无失败提示');
});

test('R3-UI-03：停用宠物 + 切换停放位置连发 → 串行无 conflict、两者都落盘；控件连发末次生效', () => {
  const h = mkCasHarness({ config: { enabledCustomIds: ['petdex-a'], placement: 'composer' } });
  const btnA = h.mkToggleBtn('petdex-a');
  const segFree = mkEl('button'); segFree.setAttribute('data-placement', 'free'); segFree.classList.add('zu-pet-seg-btn');

  h.ctx.zuPetLibPanelClick({ target: btnA }, h.panel);
  h.ctx.zuPetLibPanelClick({ target: segFree }, h.panel);
  assert.equal(h.sent.length, 1, '停放位置排队等待停用请求结算');
  assert.deepEqual(h.sent[0].patch, { enabledCustomIds: [] });

  h.flushNext();
  assert.equal(h.sent.length, 2, '停用结算后发出停放位置');
  assert.equal(h.sent[1].expectedRevision, 2);
  assert.deepEqual(h.sent[1].patch, { placement: 'free' });

  h.flushNext();
  assert.deepEqual(h.getServerCfg().enabledCustomIds, [], '停用已落盘');
  assert.equal(h.getServerCfg().placement, 'free', '停放位置已落盘');
  assert.equal(h.statusText(), '', '无 conflict 提示');

  // 滑块 + 复选框 + 重置位置同拍连发：仅首条立即发，排队槽保留末次意图
  const resetBtn = mkEl('button'); resetBtn.classList.add('zu-pet-reset');
  h.ctl.scaleR.value = '120'; h.ctl.scaleR.dispatch('change');
  h.ctl.hoverC.checked = false; h.ctl.hoverC.dispatch('change');
  h.ctx.zuPetLibPanelClick({ target: resetBtn }, h.panel);
  assert.equal(h.sent.length, 3, '同拍多次控件修改仅首条在途');
  h.flushNext();
  assert.equal(h.sent.length, 4, '首条结算后发送末次意图');
  assert.equal(h.sent[3].expectedRevision, 4);
  assert.deepEqual(h.sent[3].patch, { freePositions: {} });
  h.flushNext();
  assert.equal(h.getServerCfg().scalePercent, 120);
  assert.equal(h.statusText(), '', '全程无 conflict 提示');
});

test('R3-UI-04：第一条请求失败时，排队的意图仍然发出并按最新配置求值', () => {
  const h = mkCasHarness();
  const btnA = h.mkToggleBtn('petdex-a');
  const btnB = h.mkToggleBtn('petdex-b');

  h.ctx.zuPetLibPanelClick({ target: btnA }, h.panel);
  h.ctx.zuPetLibPanelClick({ target: btnB }, h.panel);
  assert.equal(h.sent.length, 1, '第 2 条尚在排队');

  // 第 1 条真正失败：提示失败，同时拉起排队的 B，且 B 基于最新空配置（不含失败的 A）求值
  h.flushNext('io_error');
  assert.match(h.statusText(), /保存失败/, '真正失败按既有逻辑提示');
  assert.equal(h.sent.length, 2, '首条失败后排队的意图仍然发出');
  assert.equal(h.sent[1].expectedRevision, 1, '首条未落盘，第 2 条沿用当前 revision');
  assert.deepEqual(h.sent[1].patch, { enabledCustomIds: ['petdex-b'] }, '基于最新配置求值，不夹带失败的 A');

  h.flushNext();
  assert.deepEqual(h.getServerCfg().enabledCustomIds, ['petdex-b'], '排队意图成功落盘');
  assert.equal(h.ctx.zuMascotCapCheck().count, 1, '在途待增计数结算后干净释放');
});

test('R3-UI-05：上限校验（在途 1 只待增时点另一只到第 17 只，及排队后原生增宠致发送时超 16）→ 拦截并提示上限、原生计数不失真', () => {
  // 场景 A：14 原生 + A 在途（15）+ 点 B（点击时 16 放行排队），期间原生新增到 15 → A 落盘后总计 16，B 在发送时被拦截
  const h = mkCasHarness({ nativeCount: 14 });
  const btnA = h.mkToggleBtn('petdex-a');
  const btnB = h.mkToggleBtn('petdex-b');

  h.ctx.zuPetLibPanelClick({ target: btnA }, h.panel);
  assert.equal(h.sent.length, 1);
  h.ctx.zuPetLibPanelClick({ target: btnB }, h.panel);
  assert.equal(h.sent.length, 1, 'B 排队等 A 结算');

  // 原生花名册新增第 15 只：排队中的 B 不提前写进 petLibInFlightAdds，原生只看到 15+1(在途A)=16，不失真
  h.setNativeCount(15);
  const midCap = h.ctx.zuMascotCapCheck();
  assert.equal(midCap.ok, true, '排队中的 B 不虚增原生花名册看到的在途计数');
  assert.equal(midCap.count, 16);

  // A 结算落盘（此时 15 原生 + 1 第三方 A = 16），拉起排队的 B → 发送时复核 zuMascotCapCheck(1) 为 17，拦截不发
  h.flushNext();
  assert.equal(h.sent.length, 1, '发送时拦截第 17 只，不发第 2 条 setConfig');
  assert.match(h.statusText(), /上限/, '发送时拦截提示上限文案');
  assert.deepEqual(h.getServerCfg().enabledCustomIds, ['petdex-a']);
  const afterCap = h.ctx.zuMascotCapCheck();
  assert.equal(afterCap.ok, true, '拦截后在途待增计数干净');
  assert.equal(afterCap.count, 16);

  // 场景 B：15 原生 + A 在途（已达 16）时再点 B（第 17 只）→ 立即拦截提示上限且结算后也不补发
  const h2 = mkCasHarness({ nativeCount: 15 });
  const btnA2 = h2.mkToggleBtn('petdex-a');
  const btnB2 = h2.mkToggleBtn('petdex-b');
  h2.ctx.zuPetLibPanelClick({ target: btnA2 }, h2.panel);
  assert.equal(h2.sent.length, 1);
  h2.ctx.zuPetLibPanelClick({ target: btnB2 }, h2.panel);
  assert.equal(h2.sent.length, 1, '第 17 只被拦截');
  assert.match(h2.statusText(), /上限/, '提示上限文案');
  h2.flushNext();
  assert.equal(h2.sent.length, 1, 'A 结算后仍不会发出被拒的 B');
  assert.deepEqual(h2.getServerCfg().enabledCustomIds, ['petdex-a']);
});

/* ---------- v613 取消接线：先撤回渲染端发送队列，再走 taskId 兜底（specs/pet-library.md「中止在途任务」） ---------- */
test('v613 取消接线 1：parsing 阶段按 Esc 关闭 → 撤回发送队列 1 次、不误发 cancel、弹框已关不再撤回', () => {
  const ctx = mkCtx();
  ctx.__client.tasks = {
    'old-finished-task-99': { phase: 'save', received: 100, total: 100, at: 5000 },
  };
  // 真实世界里 resolve 请求已入渲染端发送队列、尚未被泵取走（桩只记账不入队，这里手工补一条）
  ctx.__win.__zusagePluginRequests.push({ action: 'pet-lib-resolve', requestId: 'r1' });
  const root = openModal(ctx);
  const card = root.children[0];
  card._q['.zu-pet-lib-in'].value = 'boba';
  card.dispatch('click', { target: hit('.zu-pet-lib-resolve') });
  assert.equal(ctx.__calls.resolve.length, 1);
  assert.equal(ctx.__calls.withdraw.length, 0, '未中止前不撤回');
  ctx.__doc.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {}, target: card });
  assert.equal(ctx.__calls.withdraw.length, 1, 'parsing 关闭先撤回发送队列');
  assert.equal(ctx.__win.__zusagePluginRequests.length, 0, '队列的 pet-lib-resolve 条目已被撤回');
  assert.deepEqual(ctx.__calls.cancel, [], 'parsing 阶段无 taskId，不误发 cancel（含 st.tasks 兜底）');
  ctx.petLibCancelTask();
  assert.equal(ctx.__calls.withdraw.length, 1, '撤回只在弹框生命周期内：弹框已关（petLibM=null）不再撤回');
  assert.deepEqual(ctx.__calls.cancel, []);
});

test('v613 取消接线 2：installing 阶段点取消 → 撤回队列里的 pet-lib-install、无 taskId 不发 cancel', () => {
  const ctx = mkCtx();
  const root = openModal(ctx);
  const card = root.children[0];
  card._q['.zu-pet-lib-in'].value = 'boba';
  card.dispatch('click', { target: hit('.zu-pet-lib-resolve') });
  ctx.__client.__resolveDone({ ok: true, plan: planOf('tok-w9') });
  card.dispatch('click', { target: hit('.zu-pet-lib-install') });
  assert.equal(ctx.__calls.install.length, 1, '已进入 installing（桩回执未结算，phase 停在 installing）');
  assert.equal(ctx.__calls.withdraw.length, 0, '安装进行中未中止不撤回');
  // 安装请求仍排在发送队列里等泵取走；同时种一条非弹框请求验证不误伤
  ctx.__win.__zusagePluginRequests.push({ action: 'pet-lib-install', requestId: 'r9' }, { action: 'turn-text', sid: 's1' });
  card.dispatch('click', { target: hit('.zu-pet-lib-cancel') });
  assert.equal(ctx.__calls.withdraw.length, 1, 'installing 收尾撤回发送队列');
  assert.deepEqual(ctx.__win.__zusagePluginRequests.map((r) => r.action), ['turn-text'], '只撤 pet-lib-install，非弹框条目保留');
  assert.deepEqual(ctx.__calls.cancel, [], '桩未派发 taskId（client.tasks 为空），不误发 cancel');
  assert.match(card._q['.zu-pet-lib-status'].textContent, /已取消/, '弹框进入已取消态');
});
