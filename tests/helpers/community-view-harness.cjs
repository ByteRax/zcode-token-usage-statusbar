'use strict';
/* tests/helpers/community-view-harness.cjs —— 社区视图页骨架的离线夹具。
 * 与 assets-view-harness 的差别：不读构建产物，而是从 src/community-view/ 读分片、按文件名序在内存里
 * 拼接（与 scripts/build_community_view.py 同一套校验：排他命名、非空、末尾换行、无 CRLF、
 * doctype 开头、</html> 收尾），所以测试不依赖也不产生 plugins/ 顶层产物。
 * DOM 桩复用 assets-view-dom.cjs（SNode / makeDocument）；另配假时钟与可编程的假 window.zcode.callTool
 * （成功 / 抛错 / 拒绝 / 挂起都能摆）。载入前把启动分片末尾的 `zcBoot();` 锚点改写成
 * 「先导出命名空间、再启动」，测试经 view.zc 读状态、经 window.__zc 拿 ZC。 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const nodeTest = require('node:test');

const { makeDocument } = require('./assets-view-dom.cjs');

const ROOT = path.join(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'src', 'community-view');
const PART_RE = /^\d\d-[A-Za-z0-9_-]+\.js$/;
const REQUIRED_PARTS = ['00-head.js', '05-css-tokens.js', '10-css-shell.js', '20-i18n.js', '25-util.js', '30-state.js', '40-api.js', '45-modules.js', '50-shell.js', '90-boot.js', '99-tail.js'];
const BOOT_TAIL = '    zcBoot();\n  })();\n';

const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r)); };
const plain = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value));
/* 每个用例限时：假时钟下「永不回包」是合法夹具，没有时限的话一个漏结算的 Promise 会让整个文件挂死 */
/* T057 加固：本文件创建的视图登记在 LIVE_VIEWS，每个用例结束（含失败路径）后强制逆序 unmount
 * 并出清——「去清理」类变异（模块 unmount 被变异掉／用例漏 unmount）的表现是用例本身变红，
 * 而不是把挂起的假时钟定时器与 document 级监听带进后续用例或进程终态。
 * 另注（楔死机理，A06 复核 T056 发现的根因）：失败断言若以 DOM 节点为 actual（如
 * assert.equal(view.el(...), null)），node:assert 构造 AssertionError 时会对 actual 做
 * util.inspect——SNode 图带 parentNode 回链，inspect 沿 parentNode×children 呈 O(N²) 重打印
 * （单个快捷行可达 ~29MB、约 90s 的同步风暴），node --test 文件级表现为「楔死」。
 * 因此：断言 DOM 存在性一律走仓库口径 assert.ok(node === null, msg)（字符串 actual，见
 * 各 community-view-*.test.cjs），本夹具的 after-each 清理只兜定时器/监听跨用例泄漏。 */
const LIVE_VIEWS = new Set();
const test = (name, fn) => nodeTest(name, { timeout: 20000 }, async (t) => {
  try {
    await fn(t);
  } finally {
    for (const view of LIVE_VIEWS) {
      try {
        const mods = view.zc.modules;
        for (let i = mods.length - 1; i >= 0; i -= 1) {
          const m = mods[i] && mods[i].module;
          if (m && typeof m.unmount === 'function') m.unmount();
        }
      } catch (e) { /* 清理失败不改变用例本身的结果 */ }
    }
    LIVE_VIEWS.clear();
  }
});

/* ---------- 分片读取与内存拼接（与构建器同一套规则）---------- */
function listParts() {
  let names;
  try {
    names = fs.readdirSync(SRC_DIR);
  } catch (e) {
    throw new Error('community-view-harness: 读不到分片目录 ' + SRC_DIR + '（应先创建 src/community-view/ 的 NN-*.js 分片）: ' + e.message);
  }
  const strays = names.filter((name) => !PART_RE.test(name));
  if (strays.length) throw new Error('community-view-harness: 分片目录里出现不匹配 NN-*.js 的条目: ' + strays.join(', '));
  const parts = names.sort().filter((name) => fs.statSync(path.join(SRC_DIR, name)).isFile());
  if (!parts.length) throw new Error('community-view-harness: 分片目录为空: ' + SRC_DIR);
  if (parts[0] !== '00-head.js') throw new Error('community-view-harness: 首个分片必须是 00-head.js，实际 ' + parts[0]);
  return parts;
}

function assemble() {
  const parts = listParts();
  const missing = REQUIRED_PARTS.filter((name) => !parts.includes(name));
  if (missing.length) throw new Error('community-view-harness: 缺少必需分片: ' + missing.join(', '));
  const chunks = parts.map((name) => {
    const data = fs.readFileSync(path.join(SRC_DIR, name), 'utf8');
    if (!data) throw new Error('community-view-harness: 分片为空: ' + name);
    if (!data.endsWith('\n')) throw new Error('community-view-harness: 分片末尾缺换行: ' + name);
    if (data.includes('\r\n')) throw new Error('community-view-harness: 分片含 CRLF: ' + name);
    return data;
  });
  const html = chunks.join('');
  if (!html.startsWith('<!doctype html')) throw new Error('community-view-harness: 拼接产物未以 <!doctype html 开头');
  if (!html.endsWith('</html>\n') || !html.trimEnd().endsWith('</html>')) throw new Error('community-view-harness: 拼接产物未以 </html> 收尾');
  return { html, parts };
}

function extractScript(html) {
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  if (!m) throw new Error('community-view-harness: 拼接产物里找不到 <script> 段');
  return m[1];
}

/* ---------- 假时钟：setTimeout 登记到期时刻，advance(ms) 按到期顺序执行；不真等 ---------- */
/* community_index 别名用的索引首页形状（与服务端 community_index load 的回包同构；页大小与服务端常量同值） */
const INDEX_ALIAS_PAGE_SIZE = 200;
function indexCountsOf(items) {
  let prs = 0; let open = 0;
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    if (it.kind === 'pull' || (it.pull_request && it.pull_request !== null) || it.pull !== undefined) prs += 1;
    if (it.state === 'open' || it.status === 'open') open += 1;
  }
  return { all: items.length, issues: items.length - prs, prs, open, closed: items.length - open };
}
function indexFromList(data) {
  if (!data || typeof data !== 'object' || data.ok !== true) return data;   /* 失败负载原样透传（kind／retryAt 等） */
  const items = Array.isArray(data.items) ? data.items : [];
  const out = {
    ok: true, action: 'load', full: true, page: 1, pageCount: 1, pageSize: INDEX_ALIAS_PAGE_SIZE,
    total: items.length, items, counts: indexCountsOf(items), truncated: false, complete: true,
    fetchedAt: data.fetchedAt, cursor: null, source: data.source, fresh: data.fresh, prLookupsTruncated: data.prLookupsTruncated,
  };
  if (data.degraded !== undefined && data.degraded !== null) out.degraded = data.degraded;
  if (data.unchanged === true) out.unchanged = true;
  if (typeof data.retryAt === 'string') out.retryAt = data.retryAt;
  if (typeof data.retryText === 'string') out.retryText = data.retryText;
  return out;
}
function makeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  const clock = {
    setTimeout(fn, ms) {
      seq += 1;
      timers.set(seq, { at: now + Math.max(0, Number(ms) || 0), fn });
      return seq;
    },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let next = null;
        for (const [id, t] of timers) { if (t.at <= target && (!next || t.at < next.t.at || (t.at === next.t.at && id < next.id))) next = { id, t }; }
        if (!next) break;
        timers.delete(next.id);
        now = next.t.at;
        next.t.fn();
      }
      now = target;
    },
    pending() { return timers.size; },
    now() { return now; },
  };
  return clock;
}

/* 挂起工具：返回带 resolve / reject 的 pending Promise。直接当工具用（挂起），
 * 或在工厂函数里返回它（每次调用产生一个新挂起），用例稍后结算制造「迟到回包」。 */
function hangTool() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  promise.resolve = (data) => resolve(data === undefined ? {} : data);
  promise.reject = (reason) => reject(reason === undefined ? new Error('hung tool rejected') : reason);
  return promise;
}

/* ---------- 载入视图页。opts: { tools, bridge, theme, locale, styles, noBoot } ---------- */
function loadView(opts = {}) {
  const { html } = assemble();
  let script = extractScript(html);
  if (script.split(BOOT_TAIL).length !== 2) throw new Error('community-view-harness: 启动分片末尾的锚点不是恰好一处');
  const exportsCode = '    window.__zc = { ZC: ZC };\n';
  script = script.replace(BOOT_TAIL, opts.noBoot ? '    window.__zc = { ZC: ZC };\n  })();\n' : exportsCode + BOOT_TAIL);

  const doc = makeDocument();
  const clock = makeClock();
  const calls = [];
  const logs = [];
  const tools = Object.assign({}, opts.tools || {});
  let hostContext = null;
  if (opts.bridge !== false) {
    hostContext = Object.assign(
      { theme: opts.theme === undefined ? 'dark' : opts.theme },
      opts.locale !== null ? { locale: opts.locale === undefined ? 'zh-CN' : opts.locale } : {},
      opts.styles ? { styles: { variables: opts.styles } } : {}
    );
  }
  const language = opts.locale === undefined || opts.locale === null ? 'zh-CN' : opts.locale;

  const window = { listeners: {} };
  const zcode = {
    get hostContext() { return hostContext; },
    callTool(name, input) {
      /* community_index 别名（2026-12-29 B1 全仓索引）：页面改从 community_index（load／sync）取列表后，
         既有用例仍用 community_list 夹具供数据——用例没有显式提供 community_index 工具时，把
           · {action:"load", page:1[, force]} → community_list({} 或 {refresh:true})，回包包成索引首页
             （total＝条数、pageCount 1、counts 按条目算；degraded／unchanged／retryAt 原样透传）；
           · {action:"load", page>1}          → 空页（pageCount 已是 1，不发请求、零记录）；
           · {action:"sync"}                  → 「无变更」回包，零记录（旧用例的请求数断言不变）。
         调用记录仍记 community_list（名与入参同旧口径）。需要精确断言 community_index 的新用例直接提供
         该工具桩，别名即不生效。 */
      let aliased = false;
      if (name === 'community_index' && !Object.prototype.hasOwnProperty.call(tools, 'community_index') && tools.community_list !== undefined) {
        const action = input && input.action === 'sync' ? 'sync' : 'load';
        const page = input && typeof input.page === 'number' ? input.page : 1;
        if (action === 'sync') {
          const data = { ok: true, action: 'sync', changed: [], removed: [], unchanged: true, reloaded: false };
          return Promise.resolve({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
        }
        if (page > 1) {
          const data = { ok: true, action: 'load', page, pageCount: 1, pageSize: INDEX_ALIAS_PAGE_SIZE, total: 0, items: [], complete: true };
          return Promise.resolve({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
        }
        aliased = true;
        name = 'community_list';
        input = input && input.force === true ? { refresh: true } : {};
      }
      const record = { name, input: plain(input) };
      calls.push(record);
      const tool = tools[name];
      let out;
      try {
        out = typeof tool === 'function' ? tool(plain(input), record) : tool;
      } catch (e) {
        return Promise.reject(e instanceof Error ? e : new Error(String(e)));
      }
      if (out instanceof Error) return Promise.reject(out);
      return Promise.resolve(out).then((data) => {
        const shaped = aliased ? indexFromList(data) : data;
        return { content: [{ type: 'text', text: JSON.stringify(shaped) }], structuredContent: shaped };
      });
    },
  };
  if (opts.bridge !== false) window.zcode = zcode;

  const navigator = { language };
  const sandbox = {
    window,
    document: doc,
    navigator,
    console: { log: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    Promise,
    JSON,
    Error,
    Object,
    Array,
    String,
  };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: 'community-view-skeleton.js' });

  const ZC = window.__zc ? window.__zc.ZC : null;
  if (!ZC) throw new Error('community-view-harness: 页面没有导出 window.__zc.ZC（启动锚点变了？）');
  const view = {
    doc, window, zc: ZC, calls, logs, clock, plain, flush,
    navigator,   /* 沙箱内 navigator 本体：用例可挂 clipboard 桩（writeText 记录）验证自动复制 */
    el: (id) => doc.getElementById(id),
    q: (sel) => doc.body.querySelector(sel),
    qa: (sel) => doc.body.querySelectorAll(sel),
    state: () => plain(ZC.state),
    phase: () => ZC.state.phase,
    text: () => doc.body.textContent,
    tool: (name, fn) => { tools[name] = fn; },
    click: (sel) => {
      const node = typeof sel === 'string' ? doc.body.querySelector(sel) : sel;
      if (!node) throw new Error('community-view-harness: 点不到节点 ' + sel);
      return node.fire('click', {});
    },
    advance: (ms) => clock.advance(ms),
    setContext: (ctx) => { hostContext = Object.assign({}, hostContext, ctx); },
    /* 顺序读 body 直接子元素里带 id 的挂载点，用于断言区块顺序 */
    mountOrder: () => doc.body.children
      .flatMap((node) => node.children)
      .map((node) => node.id)
      .filter(Boolean),
  };
  LIVE_VIEWS.add(view);   /* T057：用例结束后由 test 包装器强制逆序 unmount（见上方说明） */
  return view;
}

async function boot(tools, opts) {
  const view = loadView(Object.assign({ tools }, opts || {}));
  await flush();
  return view;
}

function callsOf(view, name) {
  return view.calls.filter((call) => call.name === name);
}

/* 宿主沙箱桥 openExternal 的真契约（宿主 aliasRuntime：openExternal(input){ app.openLink({ url: input.href }) }）：
   只收 { href }。假桥照真桥的形状写——传字符串时 href 为 undefined，真桥把它当 invalid link 静默丢弃，
   这里记成 null：用例断言「打开了哪些 href」时就会红（2026-12-28 真机：传字符串＝点了没反应）。 */
function hostOpenExternal(sink) {
  return (input) => {
    const href = input && typeof input === 'object' && typeof input.href === 'string' ? input.href : null;
    if (sink) sink.push(href);
  };
}

module.exports = {
  loadView, boot, flush, plain, test, makeClock, hangTool, callsOf, hostOpenExternal,
  assemble, listParts, extractScript, SRC_DIR, REQUIRED_PARTS, PART_RE, BOOT_TAIL,
};
