'use strict';
/* v559 硬件传感器增强（Fastfetch 可选组件，specs/fastfetch-sensor-enhancement.md §6/§9/§10/§11）：
 * 覆盖 19 种卡片状态矩阵 + 契约 v2 修订项（dependency-unavailable / busy 中性 / 等待原生确认框）、
 * 全双语零裸中文泄露、真实进度与 committing 禁取消、checksum-mismatch 无忽略校验、aria-live 10% 节流、
 * 旧 loader 两套未知动作原文、推送 seq 乱序丢弃、热重注入接管、IPC 超时清理、原地刷新保焦点、
 * Tooltip 动态标签/副注/XSS/引导不下载、趋势按 source|primaryKind 切段、维护诊断脱敏字段。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { getNamedSlice, readOverlayPart } = require('./helpers/overlay-extract.cjs');

const CJK_OR_FULLWIDTH_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;

function makeSnap(over) {
  return Object.assign({
    apiVersion: 1,
    seq: 1,
    component: 'absent',
    sensor: 'unknown',
    source: null,
    version: null,
    pinnedVersion: '2.72.0',
    updateAvailable: false,
    platform: { os: 'darwin', arch: 'arm64', target: 'darwin-arm64', supported: true, reason: null },
    asset: { id: 'darwin-arm64', name: 'fastfetch-macos-universal.zip', bytes: 2120897 },
    elevated: false,
    operation: null,
    lastOperation: null,
    external: [],
    error: null,
  }, over || {});
}

/* 迷你卡片 DOM 桩，供原地刷新 / 焦点保持 / aria-live 节流测试 */
function makeCardDom() {
  const liveEl = { textContent: '', updates: 0 };
  Object.defineProperty(liveEl, '_text', { writable: true, value: '' });
  const liveProxy = {
    get textContent() { return liveEl._text; },
    set textContent(v) { liveEl._text = String(v); liveEl.updates++; },
    get updates() { return liveEl.updates; },
  };
  const contentEl = { innerHTML: '', __zuFfSig: '' };
  const buttons = new Map();
  const card = {
    focused: false,
    focusCount: 0,
    focus() { card.focused = true; card.focusCount++; doc.activeElement = card; },
    contains(el) { return el === card || [...buttons.values()].includes(el); },
    querySelector(sel) {
      if (sel === '[data-zu-rc-ff-content]') return contentEl;
      if (sel === '[data-zu-rc-ff-live]') return liveProxy;
      const m = sel.match(/^\[data-zu-rc-ff-act="([^"]+)"\](?:\[data-zu-rc-ff-cand="([^"]+)"\])?$/);
      if (m) {
        const key = m[1] + (m[2] ? ':' + m[2] : '');
        if (contentEl.innerHTML.includes('data-zu-rc-ff-act="' + m[1] + '"')) {
          if (!buttons.has(key)) {
            const b = {
              act: m[1], cand: m[2] || '', disabled: false, focused: false,
              getAttribute: (k) => (k === 'data-zu-rc-ff-act' ? m[1] : k === 'data-zu-rc-ff-cand' ? (m[2] || '') : null),
              focus() { b.focused = true; doc.activeElement = b; },
            };
            buttons.set(key, b);
          }
          const btn = buttons.get(key);
          const re = new RegExp('<button[^>]*data-zu-rc-ff-act="' + m[1] + '"[^>]*>');
          const tag = (contentEl.innerHTML.match(re) || [''])[0];
          btn.disabled = /\sdisabled\b/.test(tag);
          return btn;
        }
      }
      return null;
    },
  };
  const externalInput = { tagName: 'INPUT', focused: false, focus() { externalInput.focused = true; doc.activeElement = externalInput; } };
  const doc = {
    activeElement: null,
    querySelector(sel) {
      if (sel === '[data-zu-rc-ff-card]') return card;
      return null;
    },
  };
  return { doc, card, contentEl, liveEl: liveProxy, externalInput, buttons };
}

function loadEnv(opts) {
  opts = opts || {};
  const requests = [];
  const forgotten = [];
  const timers = new Map();
  let nextTimerId = 1;
  const setCfgCalls = [];
  let clipboardText = '';
  const dom = opts.dom || makeCardDom();
  const state = { lang: opts.lang || 'zh', show: { sysmon: 0 }, sysmonCfg: null };
  const ctx = {
    window: Object.assign({}, opts.window || {}),
    document: dom.doc,
    navigator: { clipboard: { writeText: (t) => { clipboardText = t; return Promise.resolve(); } } },
    state,
    L: (zh, en) => (state.lang === 'en' ? en : zh),
    FATAL: {},
    stale: () => !!opts.stale,
    instances: [],
    sysFrame: null,
    ls: () => '',
    lsSet: () => { },
    LS: { show: 'zusage3.show' },
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      const handle = { id, fn, ms, cleared: false, unrefed: false, unref() { handle.unrefed = true; } };
      timers.set(id, handle);
      return handle;
    },
    clearTimeout: (h) => {
      if (!h) return;
      const entry = typeof h === 'object' ? timers.get(h.id) : timers.get(h);
      if (entry) { entry.cleared = true; timers.delete(entry.id); }
    },
    pluginRequest: (action, payload, cb) => {
      const id = 'req-' + (requests.length + 1);
      requests.push({ id, action, payload, cb });
      if (opts.onRequest) opts.onRequest(action, payload, cb, id);
      return id;
    },
    forgetPluginRequest: (id) => { forgotten.push(id); },
  };
  vm.createContext(ctx);
  vm.runInContext(getNamedSlice('barOrderHelpers'), ctx);
  vm.runInContext(readOverlayPart('00-ui-a-tokens-and-icons.js'), ctx);
  vm.runInContext(readOverlayPart('05-resmon-fastfetch.js'), ctx);
  vm.runInContext(readOverlayPart('05-resmon-registry.js'), ctx);
  vm.runInContext(readOverlayPart('05-resmon-store.js'), ctx);
  if (opts.withReport) vm.runInContext(readOverlayPart('05-resmon-report.js'), ctx);
  ctx.persistSysmonCfg = () => { };
  ctx.sysmonWantRecalc = () => { };
  ctx.sysmonProjectFrame = (c, f) => f;
  ctx.state.sysmonCfg = ctx.zuRcDefaultCfg();
  if (opts.cfgPatch) ctx.zuRcSetCfg(opts.cfgPatch);
  const origSetCfg = ctx.zuRcSetCfg;
  ctx.zuRcSetCfg = (patch) => { setCfgCalls.push(patch); return origSetCfg(patch); };
  return {
    ctx, dom, requests, forgotten, timers, setCfgCalls,
    getClipboard: () => clipboardText,
    push: (snap) => ctx.window.__zusageFastfetch(snap),
    clickAct: (act, cand, disabled) => ctx.zuRcFfClick({
      disabled: !!disabled,
      getAttribute: (k) => (k === 'data-zu-rc-ff-act' ? act : k === 'data-zu-rc-ff-cand' ? (cand || '') : null),
    }),
  };
}

test('19 种卡片状态矩阵渲染完整（含全部阶段、sensor 能力、更新失败保 ready、外部版本、Linux 只读、旧 loader、总开关关闭）', () => {
  const scenarios = [
    ['1-absent-mac', makeSnap({ seq: 1, component: 'absent' }), ['未安装', 'darwin-arm64 · 2.72.0 · 2 MB', '一键安装 Fastfetch', '导入官方 ZIP', '检测已有 Fastfetch']],
    ['1-absent-win', makeSnap({ seq: 2, component: 'absent', platform: { os: 'win32', arch: 'x64', target: 'win32-x64', supported: true, reason: null }, asset: { id: 'win32-x64', name: 'fastfetch-windows-amd64.zip', bytes: 1515589 } }), ['ACPI', 'win32-x64 · 2.72.0 · 1.4 MB']],
    ['2-checking', makeSnap({ seq: 3, component: 'checking', sensor: 'checking' }), ['检测中', '正在检测已安装组件与传感器', 'zu-rc-ff-prog-ind', 'disabled']],
    ['3-external-found', makeSnap({ seq: 4, component: 'external-found', external: [{ candidateId: '0123456789abcdef0123456789abcdef', label: 'homebrew-arm' }] }), ['发现系统版本', '系统安装 · 非插件托管', 'Homebrew (Apple Silicon)', '授权使用系统版本', '安装插件托管版本', '导入官方 ZIP']],
    ['4-resolving', makeSnap({ seq: 5, component: 'installing', operation: { id: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', generation: 1, kind: 'install', phase: 'resolving', receivedBytes: 0, totalBytes: null, cancellable: true, startedAt: 1, errorCode: null } }), ['安装中', '正在解析官方发布信息', 'zu-rc-ff-prog-ind', '取消安装']],
    ['5-downloading-det', makeSnap({ seq: 6, component: 'installing', operation: { id: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', generation: 1, kind: 'install', phase: 'downloading', receivedBytes: 1060449, totalBytes: 2120897, cancellable: true, startedAt: 1, errorCode: null } }), ['安装中', '50%', '1 MB / 2 MB', '取消安装']],
    ['6-verifying', makeSnap({ seq: 7, component: 'installing', operation: { id: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', generation: 1, kind: 'install', phase: 'verifying', receivedBytes: 2120897, totalBytes: 2120897, cancellable: true, startedAt: 1, errorCode: null } }), ['校验中', 'SHA-256', 'zu-rc-ff-prog-ind']],
    ['7-extracting', makeSnap({ seq: 8, component: 'installing', operation: { id: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', generation: 1, kind: 'install', phase: 'extracting', receivedBytes: 2120897, totalBytes: 2120897, cancellable: true, startedAt: 1, errorCode: null } }), ['解压中', '正在安全解压运行文件', 'zu-rc-ff-prog-ind']],
    ['8-testing', makeSnap({ seq: 9, component: 'installing', operation: { id: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', generation: 1, kind: 'install', phase: 'testing', receivedBytes: 2120897, totalBytes: 2120897, cancellable: true, startedAt: 1, errorCode: null } }), ['验证中', '最小采样', 'zu-rc-ff-prog-ind']],
    ['9-committing', makeSnap({ seq: 10, component: 'installing', operation: { id: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', generation: 1, kind: 'install', phase: 'committing', receivedBytes: 2120897, totalBytes: 2120897, cancellable: false, startedAt: 1, errorCode: null } }), ['正在完成安装', '原子提交', '取消安装']],
    ['10-ready-available', makeSnap({ seq: 11, component: 'ready', sensor: 'available', source: 'managed', version: '2.72.0' }), ['已安装', '2.72.0', '插件托管', '传感器：全部可读', '重新检测', '重新安装', '卸载']],
    ['11-ready-partial', makeSnap({ seq: 12, component: 'ready', sensor: 'partial', source: 'managed', version: '2.72.0', elevated: true }), ['已安装', '部分可用（仅部分传感器可读）', '管理员权限下仅采集 GPU 温度']],
    ['12-ready-unknown-temp-off', makeSnap({ seq: 13, component: 'ready', sensor: 'unknown', source: 'managed', version: '2.72.0' }), ['已安装，开启温度监控后采样', '开启温度监控', '重新检测', '卸载']],
    ['13-ready-unavailable', makeSnap({ seq: 14, component: 'ready', sensor: 'unavailable', source: 'managed', version: '2.72.0' }), ['已安装', '硬件未提供可读温度传感器', '重新检测']],
    ['14-ready-permission-limited', makeSnap({ seq: 15, component: 'ready', sensor: 'permission-limited', source: 'managed', version: '2.72.0' }), ['已安装', 'zu-rc-ff-b-warn', '权限受限（未提权）']],
    ['15-ready-error', makeSnap({ seq: 16, component: 'ready', sensor: 'error', source: 'managed', version: '2.72.0', error: 'execution-failed' }), ['已安装', 'zu-rc-ff-b-warn', '采集异常', '组件运行失败']],
    ['16-ready-update-failed', makeSnap({ seq: 17, component: 'ready', sensor: 'available', source: 'managed', version: '2.71.0', updateAvailable: true, lastOperation: { id: '0f1e2d3c4b5a69788796a5b4c3d2e1f0', kind: 'update', phase: 'failed', errorCode: 'network-timeout', endedAt: 10 } }), ['已安装', '更新未完成，仍使用 2.71.0', '网络超时', '重试更新', '导入官方 ZIP', '复制诊断', '卸载']],
    ['17-failed-checksum', makeSnap({ seq: 18, component: 'failed', error: 'checksum-mismatch', lastOperation: { id: 'op3', kind: 'install', phase: 'failed', errorCode: 'checksum-mismatch', endedAt: 11 } }), ['安装失败', 'zu-rc-ff-b-danger', '校验失败，未运行下载文件', '重试安装', '导入官方 ZIP', '复制诊断']],
    ['17-failed-cancelled', makeSnap({ seq: 19, component: 'failed', error: 'cancelled', lastOperation: { id: 'op4', kind: 'install', phase: 'cancelled', errorCode: 'cancelled', endedAt: 12 } }), ['已取消', 'zu-rc-ff-b-subtle']],
    ['18-unsupported-linux', makeSnap({ seq: 20, component: 'unsupported', platform: { os: 'linux', arch: 'x64', target: null, supported: false, reason: 'linux-hwmon' }, asset: null }), ['平台说明', '系统使用内置 hwmon，无需安装']],
    ['18-unsupported-arm64', makeSnap({ seq: 21, component: 'unsupported', platform: { os: 'win32', arch: 'arm64', target: 'win32-arm64', supported: false, reason: 'target-disabled' }, asset: null }), ['平台说明', '暂未开放一键安装']],
  ];

  const env = loadEnv();
  for (const [name, snap, expected] of scenarios) {
    env.push(snap);
    const html = env.ctx.zuRcFfCardHtml();
    for (const piece of expected) {
      assert.ok(html.includes(piece), `${name} 缺少预期内容: ${piece}\n实际 HTML: ${html}`);
    }
    if (name === '17-failed-cancelled') {
      assert.ok(!html.includes('zu-rc-ff-b-danger'), '取消态不得报红');
    }
    if (name === '18-unsupported-linux') {
      assert.ok(!html.includes('data-zu-rc-ff-act="install"'), 'Linux 不得渲染安装按钮');
    }
    if (name === '6-verifying' || name === '7-extracting' || name === '8-testing' || name === '9-committing' || name === '4-resolving') {
      assert.ok(!/\d+%/.test(html), `${name} 阶段禁止伪造百分比: ${html}`);
    }
  }

  /* 外部授权版本：有取消授权、无卸载、无更新 */
  env.push(makeSnap({ seq: 30, component: 'ready', sensor: 'available', source: 'external', version: '2.72.0', updateAvailable: true }));
  const extHtml = env.ctx.zuRcFfCardHtml();
  assert.ok(extHtml.includes('系统安装 · 非插件托管'));
  assert.ok(extHtml.includes('取消授权'));
  assert.ok(extHtml.includes('改用托管版本'));
  assert.ok(!extHtml.includes('data-zu-rc-ff-act="uninstall"'), '外部版本不得有卸载按钮');
  assert.ok(!extHtml.includes('data-zu-rc-ff-act="update"'), '外部版本不得有更新按钮');

  /* 总开关关闭：所有操作按钮 disabled 且带 title */
  env.ctx.zuRcSetCfg({ enabled: false });
  env.push(makeSnap({ seq: 31, component: 'absent' }));
  const offHtml = env.ctx.zuRcFfCardHtml();
  const btns = offHtml.match(/<button[^>]*>/g) || [];
  assert.ok(btns.length >= 3);
  for (const b of btns) {
    assert.ok(/\sdisabled\b/.test(b), '资源中心总开关关闭时按钮必须禁用: ' + b);
    assert.ok(b.includes('主开关已关闭'), '禁用按钮需带原因提示: ' + b);
  }

  /* 移动远控页：不渲染卡片 */
  const mob = loadEnv({ window: { __zusageMobileMode: true } });
  assert.equal(mob.ctx.zuRcFfCardHtml(), '');
});

test('英文模式（lang === "en"）零裸中文泄露：全部 19 状态与全部 20 个规格错误码 + timeout', () => {
  const env = loadEnv({ lang: 'en' });
  const allErrors = [
    'network-timeout', 'network-failed', 'checksum-mismatch', 'archive-invalid',
    'unsupported-platform', 'architecture-mismatch', 'version-mismatch', 'execution-failed',
    'permission-limited', 'cancelled', 'user-declined', 'too-late', 'stale-operation',
    'busy', 'disk-space', 'read-only-path', 'integrity-failed', 'manifest-unapproved',
    'not-installed', 'dependency-unavailable', 'timeout',
  ];
  for (const code of allErrors) {
    const txt = env.ctx.zuRcFfErrText(code);
    assert.ok(txt.length > 0, `英文错误文案为空: ${code}`);
    assert.ok(!CJK_OR_FULLWIDTH_RE.test(txt), `英文错误码 ${code} 泄露中文或全角标点: ${txt}`);
  }
  assert.equal(env.ctx.zuRcFfErrText('dependency-unavailable'), 'Host Python runtime is unavailable; installation cannot start');
  assert.equal(env.ctx.zuRcFfErrText('busy'), 'Another operation is in progress');

  const snaps = [
    makeSnap({ seq: 1, component: 'absent' }),
    makeSnap({ seq: 2, component: 'absent', platform: { os: 'win32', arch: 'x64', target: 'win32-x64', supported: true, reason: null } }),
    makeSnap({ seq: 3, component: 'checking', sensor: 'checking' }),
    makeSnap({ seq: 4, component: 'external-found', external: [{ candidateId: 'fedcba9876543210fedcba9876543210', label: 'scoop' }] }),
    makeSnap({ seq: 5, component: 'installing', operation: { id: 'c1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d6', generation: 1, kind: 'install', phase: 'resolving', receivedBytes: 0, totalBytes: null, cancellable: true, startedAt: 1, errorCode: null } }),
    makeSnap({ seq: 6, component: 'installing', operation: { id: 'c1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d6', generation: 1, kind: 'install', phase: 'downloading', receivedBytes: 500000, totalBytes: 2000000, cancellable: true, startedAt: 1, errorCode: null } }),
    makeSnap({ seq: 7, component: 'installing', operation: { id: 'c1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d6', generation: 1, kind: 'install', phase: 'verifying', receivedBytes: 2000000, totalBytes: 2000000, cancellable: true, startedAt: 1, errorCode: null } }),
    makeSnap({ seq: 8, component: 'installing', operation: { id: 'c1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d6', generation: 1, kind: 'install', phase: 'extracting', receivedBytes: 2000000, totalBytes: 2000000, cancellable: true, startedAt: 1, errorCode: null } }),
    makeSnap({ seq: 9, component: 'installing', operation: { id: 'c1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d6', generation: 1, kind: 'install', phase: 'testing', receivedBytes: 2000000, totalBytes: 2000000, cancellable: true, startedAt: 1, errorCode: null } }),
    makeSnap({ seq: 10, component: 'installing', operation: { id: 'c1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d6', generation: 1, kind: 'install', phase: 'committing', receivedBytes: 2000000, totalBytes: 2000000, cancellable: false, startedAt: 1, errorCode: null } }),
    makeSnap({ seq: 11, component: 'ready', sensor: 'available', source: 'managed', version: '2.72.0' }),
    makeSnap({ seq: 12, component: 'ready', sensor: 'partial', source: 'managed', version: '2.72.0', elevated: true }),
    makeSnap({ seq: 13, component: 'ready', sensor: 'unknown', source: 'managed', version: '2.72.0' }),
    makeSnap({ seq: 14, component: 'ready', sensor: 'unavailable', source: 'managed', version: '2.72.0' }),
    makeSnap({ seq: 15, component: 'ready', sensor: 'permission-limited', source: 'managed', version: '2.72.0' }),
    makeSnap({ seq: 16, component: 'ready', sensor: 'error', source: 'managed', version: '2.72.0', error: 'execution-failed' }),
    makeSnap({ seq: 17, component: 'ready', sensor: 'available', source: 'managed', version: '2.71.0', updateAvailable: true, lastOperation: { id: 'o2', kind: 'update', phase: 'failed', errorCode: 'checksum-mismatch', endedAt: 2 } }),
    makeSnap({ seq: 18, component: 'ready', sensor: 'available', source: 'external', version: '2.72.0' }),
    makeSnap({ seq: 19, component: 'failed', error: 'dependency-unavailable', lastOperation: { id: 'o3', kind: 'install', phase: 'failed', errorCode: 'dependency-unavailable', endedAt: 3 } }),
    makeSnap({ seq: 20, component: 'unsupported', platform: { os: 'linux', arch: 'x64', target: null, supported: false, reason: 'linux-hwmon' }, asset: null }),
  ];
  for (const snap of snaps) {
    env.push(snap);
    const html = env.ctx.zuRcFfCardHtml();
    assert.ok(!CJK_OR_FULLWIDTH_RE.test(html), `英文状态 ${snap.component}/${snap.sensor}/${snap.operation && snap.operation.phase} 泄露中文: ${html}`);
  }
  env.ctx.zuRcFfSetRestartRequired();
  const rHtml = env.ctx.zuRcFfCardHtml();
  assert.ok(!CJK_OR_FULLWIDTH_RE.test(rHtml), `英文 restart-required 泄露中文: ${rHtml}`);
});

test('committing 禁用取消、checksum-mismatch 无忽略校验、downloading 未知总大小走不定进度', () => {
  const env = loadEnv();
  env.push(makeSnap({
    seq: 1, component: 'installing',
    operation: { id: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', generation: 1, kind: 'install', phase: 'committing', receivedBytes: 2120897, totalBytes: 2120897, cancellable: false, startedAt: 1, errorCode: null },
  }));
  const commitHtml = env.ctx.zuRcFfCardHtml();
  const cancelBtn = (commitHtml.match(/<button[^>]*data-zu-rc-ff-act="cancel"[^>]*>/) || [''])[0];
  assert.ok(cancelBtn && /\sdisabled\b/.test(cancelBtn), 'committing 阶段取消按钮必须禁用');
  assert.ok(cancelBtn.includes('不可取消'), 'committing 取消按钮需解释原因');

  env.push(makeSnap({
    seq: 2, component: 'installing',
    operation: { id: '0f1e2d3c4b5a69788796a5b4c3d2e1f0', generation: 1, kind: 'install', phase: 'downloading', receivedBytes: 65536, totalBytes: null, cancellable: true, startedAt: 1, errorCode: null },
  }));
  const indHtml = env.ctx.zuRcFfCardHtml();
  assert.ok(indHtml.includes('zu-rc-ff-prog-ind'), 'totalBytes=null 时必须使用不定进度条');
  assert.ok(!/\d+%/.test(indHtml), 'totalBytes=null 时不得显示百分比');

  env.push(makeSnap({
    seq: 3, component: 'failed', error: 'checksum-mismatch',
    lastOperation: { id: 'op3', kind: 'install', phase: 'failed', errorCode: 'checksum-mismatch', endedAt: 10 },
  }));
  const chkHtml = env.ctx.zuRcFfCardHtml();
  assert.ok(chkHtml.includes('校验失败，未运行下载文件'));
  assert.ok(!/忽略校验|ignore/i.test(chkHtml), 'checksum-mismatch 绝不得出现忽略校验按钮');
  assert.ok(chkHtml.includes('重试安装') && chkHtml.includes('导入官方 ZIP'));
});

test('契约修订 v2：等待原生确认框中性态、取消框回 absent、busy 中性提示不报红', () => {
  const env = loadEnv();
  env.push(makeSnap({ seq: 1, component: 'absent' }));
  env.clickAct('install');
  assert.equal(env.requests.length, 1);
  assert.equal(env.requests[0].action, 'resmon-fastfetch-install');
  const waitHtml = env.ctx.zuRcFfCardHtml();
  assert.ok(waitHtml.includes('等待确认'), '请求挂起期间显示等待确认中性态');
  assert.ok(waitHtml.includes('zu-rc-ff-b-subtle') && !waitHtml.includes('zu-rc-ff-b-danger'));

  /* 用户关闭确认框（user-declined）：回到 absent 且显示中性提示 */
  env.requests[0].cb({ ok: false, errorCode: 'user-declined' });
  const afterDecline = env.ctx.zuRcFfCardHtml();
  assert.ok(afterDecline.includes('未安装'), '取消确认框后回到 absent');
  assert.ok(afterDecline.includes('已取消确认'));
  assert.ok(!afterDecline.includes('zu-rc-ff-b-danger'));

  /* busy 回执：中性提示，不报红 */
  env.clickAct('detect');
  env.requests[1].cb({ ok: false, errorCode: 'busy' });
  const busyHtml = env.ctx.zuRcFfCardHtml();
  assert.ok(busyHtml.includes('已有操作正在进行，请稍候'));
  assert.ok(!busyHtml.includes('zu-rc-ff-notice-warn') && !busyHtml.includes('zu-rc-ff-b-danger'), 'busy 必须中性不报红');
});

test('旧 loader 两套错误原文均置 restart-required；推送 seq 乱序/重复丢弃；IPC 超时清理与长短预算', () => {
  /* 错误原文 1："unknown resmon action" */
  const e1 = loadEnv();
  let reply1 = null;
  e1.ctx.zuRcFfReq('resmon-fastfetch-status', {}, (r) => { reply1 = r; });
  assert.equal(e1.timers.size, 1);
  assert.equal([...e1.timers.values()][0].ms, 8000, '短动作超时 8000ms');
  assert.equal([...e1.timers.values()][0].unrefed, true, '兜底定时器必须 unref');
  e1.requests[0].cb({ ok: false, error: 'unknown resmon action' });
  assert.equal(e1.timers.size, 0, '回执结算后立即清定时器');
  assert.equal(e1.ctx.zuRcFfIsRestartRequired(), true);
  assert.ok(e1.ctx.zuRcFfCardHtml().includes('请完全重启 ZCode 以启用硬件传感器组件接口'));
  assert.equal(reply1.ok, false);

  /* 错误原文 2："unknown action: resmon-fastfetch-status" */
  const e2 = loadEnv();
  e2.ctx.zuRcFfReq('resmon-fastfetch-status', {}, () => { });
  e2.requests[0].cb({ ok: false, error: 'unknown action: resmon-fastfetch-status' });
  assert.equal(e2.ctx.zuRcFfIsRestartRequired(), true);

  /* 长动作（install）超时 120000ms + 到点调用 forgetPluginRequest */
  const e3 = loadEnv();
  let timedOut = null;
  e3.ctx.zuRcFfReq('resmon-fastfetch-install', {}, (r) => { timedOut = r; });
  const t = [...e3.timers.values()][0];
  assert.equal(t.ms, 120000, '原生确认框类动作超时 120000ms');
  t.fn();
  assert.equal(timedOut.errorCode, 'timeout');
  assert.deepEqual(e3.forgotten, ['req-1']);

  /* 推送 seq 单调递增：更旧与相同 seq 一律丢弃 */
  const e4 = loadEnv();
  e4.push(makeSnap({ seq: 5, component: 'ready', sensor: 'available', source: 'managed', version: '2.72.0' }));
  e4.push(makeSnap({ seq: 5, component: 'absent' }));
  e4.push(makeSnap({ seq: 3, component: 'failed', error: 'network-failed' }));
  assert.ok(e4.ctx.zuRcFfCardHtml().includes('已安装'), '乱序与同 seq 推送必须被丢弃');
});

test('aria-live 节流（跨 10% 或换阶段才播报）与原地刷新不夺外部输入框焦点、卡内按钮焦点恢复', () => {
  const env = loadEnv();
  env.dom.doc.activeElement = env.dom.externalInput;
  env.push(makeSnap({
    seq: 1, component: 'installing',
    operation: { id: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', generation: 1, kind: 'install', phase: 'downloading', receivedBytes: 410000, totalBytes: 1000000, cancellable: true, startedAt: 1, errorCode: null },
  }));
  assert.equal(env.dom.doc.activeElement, env.dom.externalInput, '外部采样间隔输入框焦点不得被夺走');
  assert.equal(env.dom.liveEl.updates, 1);
  assert.ok(env.dom.liveEl.textContent.includes('40%'));

  /* 44% 与 49% 同属 40% 档：视觉更新但 aria-live 不重复播报 */
  env.push(makeSnap({
    seq: 2, component: 'installing',
    operation: { id: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', generation: 1, kind: 'install', phase: 'downloading', receivedBytes: 440000, totalBytes: 1000000, cancellable: true, startedAt: 1, errorCode: null },
  }));
  env.push(makeSnap({
    seq: 3, component: 'installing',
    operation: { id: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', generation: 1, kind: 'install', phase: 'downloading', receivedBytes: 490000, totalBytes: 1000000, cancellable: true, startedAt: 1, errorCode: null },
  }));
  assert.ok(env.dom.contentEl.innerHTML.includes('49%'), '视觉进度已原地刷新');
  assert.equal(env.dom.liveEl.updates, 1, '同 10% 档内绝不逐字节播报');

  /* 跨到 50%：播报一次；同时卡内取消按钮聚焦在更新后保持 */
  const cancelBtn = env.dom.card.querySelector('[data-zu-rc-ff-act="cancel"]');
  cancelBtn.focus();
  env.push(makeSnap({
    seq: 4, component: 'installing',
    operation: { id: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', generation: 1, kind: 'install', phase: 'downloading', receivedBytes: 510000, totalBytes: 1000000, cancellable: true, startedAt: 1, errorCode: null },
  }));
  assert.equal(env.dom.liveEl.updates, 2, '跨 10% 档触发播报');
  assert.ok(env.dom.liveEl.textContent.includes('50%'));
  assert.equal(env.dom.doc.activeElement, cancelBtn, '卡内同 action 按钮焦点保持');

  /* 切换到 verifying 阶段：播报一次 */
  env.push(makeSnap({
    seq: 5, component: 'installing',
    operation: { id: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', generation: 1, kind: 'install', phase: 'verifying', receivedBytes: 1000000, totalBytes: 1000000, cancellable: true, startedAt: 1, errorCode: null },
  }));
  assert.equal(env.dom.liveEl.updates, 3);
  assert.ok(env.dom.liveEl.textContent.includes('SHA-256'));
});

test('一键开启温度监控走 zuRcSetCfg；维护诊断报告含脱敏 Fastfetch 字段；dispose 清理推送入口', () => {
  const env = loadEnv({ withReport: true });
  env.push(makeSnap({ seq: 1, component: 'ready', sensor: 'unknown', source: 'managed', version: '2.72.0' }));
  assert.equal(env.ctx.zuRcCfg().metrics.temperature, false);
  env.clickAct('enable-temp');
  assert.equal(env.ctx.zuRcCfg().metrics.temperature, true, '一键开启写入既有温度指标开关');
  assert.deepEqual(JSON.parse(JSON.stringify(env.setCfgCalls[0])), { metrics: { temperature: true } });

  const rep = env.ctx.zuRcReportText();
  assert.ok(rep.includes('硬件传感器组件（Fastfetch）：ready · v2.72.0 · managed · sensor=unknown'), '诊断报告带脱敏只读字段: ' + rep);
  assert.ok(!rep.includes('/Users/') && !rep.includes('https://'), '诊断报告不得含绝对路径或 URL');

  env.clickAct('copy-diag');
  assert.ok(env.getClipboard().includes('component=ready') && env.getClipboard().includes('version=2.72.0'));

  assert.equal(typeof env.ctx.window.__zusageFastfetch, 'function');
  env.ctx.zuRcFfDispose();
  assert.equal(env.ctx.window.__zusageFastfetch, undefined, 'dispose 清理本代推送入口');
});

test('样式契约锁：06 分片包含窄屏 wrap、overflow-wrap:anywhere 与视觉隐藏 live 节点规则', () => {
  const css = readOverlayPart('06-instance-dom-and-styles.js');
  assert.ok(css.includes('.zu-rc .zu-rc-ff-btns{display:flex;align-items:center;gap:6px;flex-wrap:wrap;'));
  assert.ok(css.includes('.zu-rc .zu-rc-ff-line{') && css.includes('overflow-wrap:anywhere'));
  assert.ok(css.includes('.zu-rc .zu-rc-ff-live{position:absolute;width:1px;height:1px;'));
  assert.ok(css.includes('.zu-rc-tip .zu-rc-ff-srow{'));
});

test('R2-B1：已安装态（component:"ready"）携带 operation 时渲染活跃操作进度、取消按钮并同步 aria-live', () => {
  const env = loadEnv();
  env.push(makeSnap({
    seq: 1,
    component: 'ready',
    source: 'managed',
    version: '2.71.0',
    pinnedVersion: '2.72.0',
    updateAvailable: true,
    operation: { id: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', generation: 1, kind: 'update', phase: 'downloading', receivedBytes: 100, totalBytes: 200, cancellable: true, startedAt: 1, errorCode: null },
  }));
  const html = env.ctx.zuRcFfCardHtml();
  assert.ok(html.includes('50%'), 'ready+operation 必须显示下载百分比');
  assert.ok(html.includes('zu-rc-ff-prog'), 'ready+operation 必须显示进度条');
  assert.ok(html.includes('data-zu-rc-ff-act="cancel"'), 'ready+operation 必须提供取消按钮');
  assert.ok(!html.includes('data-zu-rc-ff-act="update"'), '活跃操作期间不得显示互斥的更新按钮');
  assert.ok(!html.includes('data-zu-rc-ff-act="uninstall"'), '活跃操作期间不得显示互斥的卸载按钮');
  assert.ok(env.ctx.zuRcFfComputeLiveMsg().includes('50%'), 'aria-live 必须同步 ready+operation 进度');

  /* update / reinstall 点击进入等待确认，收到 operation 后切到活跃操作区 */
  const env2 = loadEnv();
  env2.push(makeSnap({ seq: 1, component: 'ready', source: 'managed', version: '2.71.0', updateAvailable: true }));
  env2.ctx.zuRcFfClick({ disabled: false, getAttribute: (k) => (k === 'data-zu-rc-ff-act' ? 'update' : null) });
  assert.ok(env2.ctx.zuRcFfCardHtml().includes('等待确认'), 'update 点击进入等待确认态');
  env2.push(makeSnap({
    seq: 2,
    component: 'ready',
    source: 'managed',
    version: '2.71.0',
    operation: { id: 'b1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', generation: 1, kind: 'update', phase: 'extracting', receivedBytes: 200, totalBytes: 200, cancellable: true, startedAt: 2, errorCode: null },
  }));
  assert.ok(env2.ctx.zuRcFfCardHtml().includes('解压中'), '收到 operation 后切到活跃操作区');
});

test('R2-M1：partial 传感器文案按 store coverage 区分 gpu-only / cpu-only / 通用', () => {
  const mk = (coverage, lang) => {
    const env = loadEnv({ lang });
    env.ctx.zuRcStoreSample = () => ({ state: 'ok', value: 51, coverage, values: { coverage, primaryKind: coverage === 'gpu-only' ? 'gpu' : 'cpu' } });
    env.push(makeSnap({ seq: 1, component: 'ready', sensor: 'partial', source: 'managed', version: '2.72.0' }));
    return env.ctx.zuRcFfCardHtml();
  };
  const hCpu = mk('cpu-only', 'zh');
  assert.ok(hCpu.includes('部分可用（仅 CPU，GPU 未提供）'), 'cpu-only 文案准确');
  assert.ok(!hCpu.includes('CPU 未提供'), 'cpu-only 严禁出现「CPU 未提供」');
  assert.ok(mk('gpu-only', 'zh').includes('部分可用（仅 GPU，CPU 未提供）'), 'gpu-only 文案准确');
  assert.ok(mk('', 'zh').includes('部分可用（仅部分传感器可读）'), '未知 coverage 走通用 partial 文案');
  assert.ok(mk('cpu-only', 'en').includes('Partial (CPU only; GPU unavailable)'), '英文 cpu-only 文案准确');
});

test('R2-M3：failed 态以 s.error 为准、integrity-failed 徽标准确、外部候选与取消授权按钮齐全', () => {
  const env = loadEnv();
  env.push(makeSnap({
    seq: 1,
    component: 'failed',
    source: 'external',
    error: 'integrity-failed',
    lastOperation: { id: 'c1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', kind: 'update', phase: 'failed', errorCode: 'network-timeout', endedAt: 10 },
    external: [{ candidateId: 'd1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', label: 'homebrew-arm' }],
  }));
  const html = env.ctx.zuRcFfCardHtml();
  assert.ok(html.includes('完整性异常'), 'integrity-failed 徽标为完整性异常');
  assert.ok(!html.includes('安装失败'), 'integrity-failed 徽标不得误称安装失败');
  assert.ok(html.includes('组件完整性校验失败'), 's.error 优先于陈旧的 lastOperation.errorCode');
  assert.ok(!html.includes('网络超时'), '陈旧 lastOperation.errorCode 不得掩盖 s.error');
  assert.ok(html.includes('data-zu-rc-ff-act="use-external"'), 'failed 态有 external 候选时渲染授权使用按钮');
  assert.ok(html.includes('data-zu-rc-ff-act="revoke"'), 'failed 态外部源提供取消授权按钮');
});

test('R2-M4：已取消跨窗提示、点击检测进入检测中、uninstalling 与 authorizing 新瞬态', () => {
  const env = loadEnv();
  env.push(makeSnap({ seq: 1, component: 'absent', lastOperation: { id: 'e1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', kind: 'install', phase: 'cancelled', errorCode: 'cancelled', endedAt: 10 } }));
  assert.ok(env.ctx.zuRcFfCardHtml().includes('已取消'), 'absent + lastOperation.phase=cancelled 显示已取消中性提示');

  env.ctx.zuRcFfClick({ disabled: false, getAttribute: (k) => (k === 'data-zu-rc-ff-act' ? 'detect' : null) });
  const hDet = env.ctx.zuRcFfCardHtml();
  assert.ok(hDet.includes('检测中') && hDet.includes('disabled'), '点击检测进入检测中并禁用按钮');

  env.push(makeSnap({ seq: 2, component: 'uninstalling' }));
  const hUn = env.ctx.zuRcFfCardHtml();
  assert.ok(hUn.includes('正在卸载…'), 'uninstalling 瞬态文案准确');
  assert.ok(hUn.includes('>卸载中<'), 'uninstalling 徽标为「卸载中」（正文分支必须命中，不能只靠头部 aria 文案蒙混）');
  assert.equal(/data-zu-rc-ff-act=/.test(hUn), false, 'uninstalling 期间不渲染任何操作按钮');

  env.push(makeSnap({ seq: 3, component: 'authorizing' }));
  const hAu = env.ctx.zuRcFfCardHtml();
  assert.ok(hAu.includes('正在验证外部 Fastfetch…（最长约 20 秒）'), 'authorizing 瞬态文案准确');
  assert.ok(hAu.includes('>验证中<'), 'authorizing 徽标为「验证中」');
  assert.equal(/data-zu-rc-ff-act=/.test(hAu), false, 'authorizing 期间不渲染任何操作按钮');
});

test('R2-M5 & m6：热重载交接、预推送旧 loader、systemStatus 门控、dispose 清理在途定时器、空 reqId 立即失败、温度关不显过期读数', () => {
  /* 热重载交接 */
  const env1 = loadEnv();
  env1.push(makeSnap({ seq: 5, component: 'ready', source: 'managed', version: '2.72.0', sensor: 'available' }));
  const env2 = loadEnv({ window: { __zusageFastfetchLast: env1.ctx.window.__zusageFastfetchLast } });
  assert.ok(env2.ctx.zuRcFfCardHtml().includes('2.72.0'), '新代启动接回 window.__zusageFastfetchLast 快照');

  /* 预推送旧 loader */
  const oldEnv = loadEnv({ window: { __zusagePluginState: { fastfetch: 0 } } });
  assert.equal(oldEnv.ctx.zuRcFfIsRestartRequired(), true, '__zusagePluginState.fastfetch !== 1 直接判旧 loader');
  assert.ok(oldEnv.ctx.zuRcFfCardHtml().includes('需重启'));

  /* supportsFeature("systemStatus") === false 门控 */
  const blkEnv = loadEnv();
  blkEnv.ctx.supportsFeature = (f) => f !== 'systemStatus';
  assert.equal(blkEnv.ctx.zuRcFfCardHtml(), '', '不支持 systemStatus 时不渲染卡片');
  blkEnv.ctx.zuRcFfStatusRequest(true);
  assert.equal(blkEnv.requests.length, 0, '不支持 systemStatus 时不发请求');

  /* pluginRequest 返回空 reqId 立即按失败处理，不卡 120s */
  const emptyReqEnv = loadEnv();
  emptyReqEnv.ctx.pluginRequest = () => '';
  let gotRes = null;
  emptyReqEnv.ctx.zuRcFfReq('resmon-fastfetch-install', {}, (r) => { gotRes = r; });
  assert.equal(gotRes && gotRes.ok, false, '空 reqId 立即失败');
  assert.equal(emptyReqEnv.timers.size, 0, '空 reqId 不遗留定时器');

  /* dispose 清理在途 zuRcFfReq 定时器 */
  const dispEnv = loadEnv();
  dispEnv.ctx.zuRcFfReq('resmon-fastfetch-install', {}, () => { });
  assert.ok(dispEnv.timers.size > 0, '在途请求已登记定时器');
  dispEnv.ctx.zuRcFfDispose();
  assert.equal(dispEnv.timers.size, 0, 'dispose 清理全部在途请求定时器');

  /* m6：温度开关关闭时不显示过期读数 */
  const m6Env = loadEnv();
  m6Env.ctx.zuRcStoreSample = () => ({ state: 'ok', value: 52.3, sampledAt: Date.now() - 60000, values: { sensors: [{ name: 'CPU', c: 52.3, kind: 'cpu' }] } });
  m6Env.ctx.zuRcStale = () => true;
  m6Env.push(makeSnap({ seq: 1, component: 'ready', source: 'managed', version: '2.72.0', sensor: 'available' }));
  const m6Html = m6Env.ctx.zuRcFfCardHtml();
  assert.ok(m6Html.includes('开启温度监控后采样'), '温度关显示开启提示');
  assert.ok(!m6Html.includes('52.3°C'), '温度关不同时显示过期读数');
});


test('R3-UI（N-1/N-2/N-3/N-4）：已安装态取消反馈、文案按操作种类区分、导入失败不渲染重试更新、完整性异常可直接检测', () => {
  const id = (c) => c.repeat(32);
  const act = (html, a) => html.includes('data-zu-rc-ff-act="' + a + '"');

  /* N-1：ready + lastOperation.phase=cancelled —— 正文与 aria-live 都要有「已取消」反馈 */
  const env = loadEnv();
  env.push(makeSnap({
    seq: 1, component: 'ready', source: 'managed', version: '2.72.0', sensor: 'available',
    lastOperation: { id: id('a'), kind: 'update', phase: 'cancelled', errorCode: 'cancelled', endedAt: 10 },
  }));
  const hCancel = env.ctx.zuRcFfCardHtml();
  assert.ok(hCancel.includes('>已取消<'), 'ready 态取消更新后正文显示中性「已取消」提示');
  assert.ok(hCancel.includes('已取消，仍使用当前版本'), 'aria-live 播报已取消');

  /* N-3：徽标与取消按钮按 op.kind 区分；默认安装文案不变 */
  env.push(makeSnap({
    seq: 2, component: 'ready', source: 'managed', version: '2.72.0', sensor: 'available',
    operation: { id: id('b'), generation: 1, kind: 'update', phase: 'downloading', receivedBytes: 100, totalBytes: 200, cancellable: true, startedAt: 1, errorCode: null },
  }));
  const hUpd = env.ctx.zuRcFfCardHtml();
  assert.ok(hUpd.includes('>更新中<'), '更新期间徽标为「更新中」');
  assert.ok(hUpd.includes('取消更新') && !hUpd.includes('取消安装'), '更新期间取消按钮为「取消更新」');
  env.push(makeSnap({
    seq: 3, component: 'installing',
    operation: { id: id('c'), generation: 1, kind: 'reinstall', phase: 'downloading', receivedBytes: 0, totalBytes: 200, cancellable: true, startedAt: 1, errorCode: null },
  }));
  const hRe = env.ctx.zuRcFfCardHtml();
  assert.ok(hRe.includes('>重装中<') && hRe.includes('取消重装'), '重装期间徽标与取消按钮为「重装中」「取消重装」');
  env.push(makeSnap({
    seq: 4, component: 'installing',
    operation: { id: id('d'), generation: 1, kind: 'import', phase: 'committing', receivedBytes: 200, totalBytes: 200, cancellable: false, startedAt: 1, errorCode: null },
  }));
  const hImp = env.ctx.zuRcFfCardHtml();
  assert.ok(hImp.includes('取消导入') && hImp.includes('正在完成导入，已不可取消'), '导入期间取消按钮与提交态提示按种类显示');
  assert.ok(hImp.includes('>正在完成导入<'), '导入提交阶段徽标为「正在完成导入」');
  env.push(makeSnap({
    seq: 5, component: 'installing',
    operation: { id: id('e'), generation: 1, kind: 'install', phase: 'resolving', receivedBytes: 0, totalBytes: 200, cancellable: true, startedAt: 1, errorCode: null },
  }));
  const hIns = env.ctx.zuRcFfCardHtml();
  assert.ok(hIns.includes('>安装中<') && hIns.includes('取消安装'), '默认安装文案保持「安装中」「取消安装」');

  /* N-2：已安装态导入失败 —— 不渲染「重试更新」，保留「导入官方 ZIP」 */
  env.push(makeSnap({
    seq: 6, component: 'ready', source: 'managed', version: '2.72.0', sensor: 'available',
    lastOperation: { id: id('f'), kind: 'import', phase: 'failed', errorCode: 'checksum-mismatch', endedAt: 20 },
  }));
  const hImpFail = env.ctx.zuRcFfCardHtml();
  assert.equal(act(hImpFail, 'update'), false, '导入失败后不出现「重试更新」');
  assert.ok(act(hImpFail, 'import') && act(hImpFail, 'copy-diag'), '导入失败后保留「导入官方 ZIP」与「复制诊断」');
  assert.ok(hImpFail.includes('导入未完成，仍使用 2.72.0'), '正文失败提示说明是导入未完成');
  env.push(makeSnap({
    seq: 7, component: 'ready', source: 'managed', version: '2.72.0', sensor: 'available',
    lastOperation: { id: id('9'), kind: 'update', phase: 'failed', errorCode: 'network-failed', endedAt: 20 },
  }));
  assert.ok(act(env.ctx.zuRcFfCardHtml(), 'update'), '更新失败后仍有「重试更新」');

  /* N-4：完整性异常态可直接「检测已有 Fastfetch」，并保留「复制诊断」 */
  env.push(makeSnap({ seq: 8, component: 'failed', source: 'external', error: 'integrity-failed' }));
  const hInt = env.ctx.zuRcFfCardHtml();
  assert.ok(act(hInt, 'detect'), '完整性异常态提供「检测已有 Fastfetch」');
  assert.ok(act(hInt, 'copy-diag') && act(hInt, 'revoke'), '完整性异常态保留「复制诊断」与外部源「取消授权」');
  env.push(makeSnap({ seq: 9, component: 'failed', source: 'managed', error: 'checksum-mismatch' }));
  const hChk = env.ctx.zuRcFfCardHtml();
  assert.equal(act(hChk, 'detect'), false, '普通安装失败态不渲染「检测已有 Fastfetch」');
  assert.ok(act(hChk, 'copy-diag'), '普通安装失败态保留「复制诊断」');
});

test('R4-7（N-8 残留）：已安装态的失败播报按 last.kind 区分——导入 / 重装 / 更新，中英各一套', () => {
  const id = (c) => c.repeat(32);
  const cases = [
    ['import', '导入未完成：', 'Import did not complete: ', '导入未完成，仍使用 2.72.0', 'Import did not complete; still using 2.72.0'],
    ['reinstall', '重装未完成：', 'Reinstall did not complete: ', '重装未完成，仍使用 2.72.0', 'Reinstall did not complete; still using 2.72.0'],
    ['update', '更新未完成：', 'Update did not complete: ', '更新未完成，仍使用 2.72.0', 'Update did not complete; still using 2.72.0'],
  ];
  for (const lang of ['zh', 'en']) {
    for (const [kind, zh, en, zhBody, enBody] of cases) {
      const env = loadEnv({ lang });
      env.push(makeSnap({
        seq: 1, component: 'ready', source: 'managed', version: '2.72.0', sensor: 'available',
        lastOperation: { id: id('f'), kind, phase: 'failed', errorCode: 'network-failed', endedAt: 10 },
      }));
      const html = env.ctx.zuRcFfCardHtml();
      const want = lang === 'en' ? en : zh;
      assert.ok(html.includes(want), `${lang}/${kind}: aria-live 播报应为「${want}」`);
      // 正文警示条是另一处独立渲染：必须紧跟提示块起始标签、按同一种类措辞（只查「导入未完成」会被同卡片的播报文字蒙混）
      const bodyWant = lang === 'en' ? enBody : zhBody;
      assert.ok(html.includes('<div class="zu-rc-ff-notice zu-rc-ff-notice-warn">' + bodyWant), `${lang}/${kind}: 正文提示应为「${bodyWant}…」`);
      // 同一张卡片里不得再出现别的种类的播报词与正文措辞
      for (const [k2, zh2, en2, zhBody2, enBody2] of cases) {
        if (k2 === kind) continue;
        const other = lang === 'en' ? en2 : zh2;
        assert.equal(html.includes(other), false, `${lang}/${kind}: 不应出现「${other}」`);
        const otherBody = lang === 'en' ? enBody2 : zhBody2;
        assert.equal(html.includes(otherBody), false, `${lang}/${kind}: 正文不应出现「${otherBody}」`);
      }
    }
  }
});

test('network-failed / network-timeout 文案如实：已自动重试仍失败 + 「导入官方 ZIP」替代路径', () => {
  const zhEnv = loadEnv();
  const zh = zhEnv.ctx.zuRcFfErrText('network-failed');
  assert.ok(zh.includes('重试'), '中文文案要说明已自动重试: ' + zh);
  assert.ok(zh.includes('导入官方 ZIP'), '中文文案要给出导入 ZIP 替代路径: ' + zh);
  const zhTimeout = zhEnv.ctx.zuRcFfErrText('network-timeout');
  assert.ok(zhTimeout.includes('重试') && zhTimeout.includes('导入官方 ZIP'), zhTimeout);
  const en = loadEnv({ lang: 'en' }).ctx.zuRcFfErrText('network-failed');
  assert.ok(/retr/i.test(en), '英文文案要说明已自动重试: ' + en);
  assert.ok(en.includes('Import official ZIP'), en);
  assert.ok(!CJK_OR_FULLWIDTH_RE.test(en), '英文文案不泄露中文: ' + en);
});

test('下载进行中 operation.attempts > 1 显示「第 N 次尝试」，缺省或首试不显示（可选字段，旧主进程不推）', () => {
  const base = {
    id: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4', generation: 1, kind: 'install', phase: 'downloading',
    receivedBytes: 1060449, totalBytes: 2120897, cancellable: true, startedAt: 1, errorCode: null,
  };
  const zh = loadEnv().ctx.zuRcFfProgressHtml({ ...base, attempts: 2 });
  assert.ok(zh.includes('第 2 次尝试'), zh);
  const en = loadEnv({ lang: 'en' }).ctx.zuRcFfProgressHtml({ ...base, attempts: 3 });
  assert.ok(en.includes('attempt 3'), en);
  assert.ok(!CJK_OR_FULLWIDTH_RE.test(en), '英文进度不泄露中文: ' + en);
  for (const op of [base, { ...base, attempts: 1 }, { ...base, attempts: '2' }]) {
    const html = loadEnv().ctx.zuRcFfProgressHtml(op);
    assert.ok(!html.includes('次尝试') && !html.includes('attempt'), 'attempts 缺省/1/非法时不显示: ' + html);
  }
});
