'use strict';
/* tests/community-fix/FIX-017.test.cjs —— 大索引压力测量（CR-10：体积大不等于卡顿，
 * 真实测量与推断分开）。夹具沿用 tests/helpers/community-view-harness.cjs 的口径
 * （内存拼接分片 + assets-view-dom 桩 + 假时钟 + 假 window.zcode.callTool），零真实网络、
 * 零固定 sleep（结算一律 setImmediate flush）。基线对比按租约口径用
 * `git show HEAD:src/community-view/<分片>` 把 HEAD（9e19f7f1）版本同样拼一份「基线页面」
 * 在同进程同口径跑同一脚本；本文件不读也不写 plugins/ 产物。
 *
 * 合成数据（纯公式确定性生成，可复现，无随机数）：
 *   · 2000 条摘要：number 1..2000；30% 为 PR（i%10<3），PR 中 i%3===0 为 merged；
 *     非 merged 时 i%5<3 为 open 否则 closed（counts＝{all:2000, prs:600, issues:1400,
 *     open:1001, closed:999}，由同一公式实时计算并随索引首页下发）；标签取 12 名基数池
 *     （每条按 [2,1,3,1,2,0,1,2,3,1] 循环取 0..3 个，单一标签约 266 条命中）；作者 40 个
 *     登录名循环（重复率：每人恰 50 条）；标题 10 个模板循环拼接编号（模板重复、编号唯一）；
 *     comments=(i*13)%51；updated_at 自 2026-12-31 起每号回退 2 小时（索引序＝编号序）。
 *   · 详情评论：每帖恰 200 条（id=900000+帖号*1000+k），回包带 totalPages=2（走 ≤4 并发
 *     取全通道）；作者 40 登录名循环；正文 ~80 字模板。
 *   · 100 条动态：comment 形状（type:'issue'、带 issueNumber），createdAt 在列表条目之后
 *     （2026-12-31T23:00 起每条回退 1 分钟——活动池按 atMs 留最近 100 条，动态必须比
 *     列表条目新才会进池），经与 58-ticker-controls 生产同形的
 *     ZC.ticker.ingest("comments",{ok:true,items},meta) 灌入。
 *
 * 度量口径（每场景每版本至少 3 轮，数字只作同机同进程多轮对比，不设耗时硬断言）：
 *   · 节点数：假 DOM 树可达 SNode 计数（含文本节点）；监听器：全部节点 listeners 计数
 *     （含 window）；定时器：假时钟 pending；请求峰值：假桥 callTool 并发在途最大值；
 *     堆：process.memoryUsage().heapUsed 场景前后差（--expose-gc 不可用时如实注明）；
 *     耗时：performance.now 取 p50/p95/max。
 * 断言只锁「有界」类不变量（对集成版）：100 帖切换后监听器/定时器/节点回到首切水平、
 * 不随切换次数线性增长；索引分类/标签/排序/计数零请求（§15.1 本地完成）；评论池 ≤28、
 * 车道恒 2；窗口化首屏 80 卡；计数徽标与合成 counts 一致、标签过滤命中数与公式一致。
 * 耗时绝对值不进断言（满载机会假红），只进 TAP 诊断。Mock 数字不推断实机帧率。 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const nodeTest = require('node:test');
const { performance } = require('node:perf_hooks');

const H = require('../helpers/community-view-harness.cjs');
const { makeDocument } = require('../helpers/assets-view-dom.cjs');

const ROOT = path.join(__dirname, '..', '..');
const flush = H.flush;

/* ---------- 合成数据（公式确定性，规则见文件头） ---------- */
const LABEL_POOL = ['bug', 'gui', 'docs', 'perf', 'enh', 'win', 'mac', 'linux', 'i18n', 'css', 'auth', 'cache'];
const LABEL_COUNT_CYCLE = [2, 1, 3, 1, 2, 0, 1, 2, 3, 1];
const TITLE_TPL = ['fix: crash on', 'feat: add', 'chore: bump', 'docs: clarify', 'perf: speed up', 'refactor: split', 'test: cover', 'ci: retry', 'style: align', 'build: sign'];

function buildItems(n) {
  const items = [];
  for (let i = 1; i <= n; i += 1) {
    const isPull = i % 10 < 3;
    const merged = isPull && i % 3 === 0;
    const state = merged ? 'closed' : (i % 5 < 3 ? 'open' : 'closed');
    const labels = [];
    for (let k = 0; k < LABEL_COUNT_CYCLE[i % 10]; k += 1) labels.push(LABEL_POOL[(i * 7 + k * 5) % LABEL_POOL.length]);
    items.push({
      number: i,
      title: TITLE_TPL[i % TITLE_TPL.length] + ' thing #' + i,
      state,
      user: 'user' + (i % 40),
      labels,
      comments: (i * 13) % 51,
      kind: isPull ? 'pull' : 'issue',
      status: merged ? 'merged' : state,
      merged,
      draft: isPull && i % 50 === 7,
      pull_request: isPull ? { merged_at: merged ? '2026-06-01T00:00:00Z' : null } : null,
      created_at: new Date(Date.parse('2026-12-30T00:00:00Z') - i * 2 * 3600e3 - (i % 72 + 1) * 3600e3).toISOString(),
      updated_at: new Date(Date.parse('2026-12-31T00:00:00Z') - i * 2 * 3600e3).toISOString(),
    });
  }
  return items;
}
function countsOf(items) {
  let prs = 0;
  let open = 0;
  for (const it of items) {
    if (it.kind === 'pull' || (it.pull_request && it.pull_request !== null)) prs += 1;
    if (it.state === 'open' || it.status === 'open') open += 1;
  }
  return { all: items.length, issues: items.length - prs, prs, open, closed: items.length - open };
}
function commentFor(issue, k) {
  return {
    id: 900000 + issue * 1000 + k,
    type: 'issue',
    author: 'user' + (k % 40),
    authorAvatar: null,
    body: '评论正文 ' + k + ' —— ' + 'pressure sample text for the big index scenario. '.repeat(1),
    bodyTruncated: false,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-02T00:00:00Z',
    htmlUrl: 'https://github.com/o/r/issues/' + issue + '#issuecomment-' + (900000 + k),
    review: null,
  };
}
const COMMENTS_PER_ISSUE = 200;
function commentsPageFor(issue, input) {
  const page = Math.max(1, (input && input.page) || 1);
  const items = [];
  for (let k = (page - 1) * 100; k < Math.min(page * 100, COMMENTS_PER_ISSUE); k += 1) items.push(commentFor(issue, k));
  return { ok: true, issue, items, page, perPage: 100, hasNext: page * 100 < COMMENTS_PER_ISSUE, totalPages: Math.ceil(COMMENTS_PER_ISSUE / 100), review: null, deduped: 0, truncated: false };
}
/* 100 条动态：比列表条目新（atMs 更大才会留在活动池），issueNumber 摊在 1..500 */
function buildActivity(count) {
  const items = [];
  for (let k = 0; k < count; k += 1) {
    const item = commentFor((k % 500) + 1, k);
    item.issueNumber = (k % 500) + 1;
    item.createdAt = new Date(Date.parse('2026-12-31T23:00:00Z') - k * 60000).toISOString();
    item.updatedAt = item.createdAt;
    items.push(item);
  }
  return items;
}
const ACTIVITY = buildActivity(100);
const ITEMS = buildItems(2000);
const COUNTS = countsOf(ITEMS);
const INDEX_PAGE_SIZE = 200;
const EXPECTED_LABEL_HITS = ITEMS.filter((it) => it.labels.indexOf(LABEL_POOL[0]) >= 0).length;

/* ---------- 工具桩（显式提供 community_index：10 页 ×200，页 1 带 counts） ---------- */
function makeTools() {
  const pageCount = Math.ceil(ITEMS.length / INDEX_PAGE_SIZE);
  return {
    community_index: (input) => {
      const action = input && input.action === 'sync' ? 'sync' : 'load';
      if (action === 'sync') return { ok: true, action: 'sync', changed: [], removed: [], unchanged: true, reloaded: false };
      const page = Math.min(Math.max(1, (input && input.page) || 1), pageCount);
      const slice = ITEMS.slice((page - 1) * INDEX_PAGE_SIZE, page * INDEX_PAGE_SIZE);
      const data = { ok: true, action: 'load', page, pageCount, pageSize: INDEX_PAGE_SIZE, total: ITEMS.length, items: slice, truncated: false, complete: true, fetchedAt: '2026-12-30T00:00:00Z', cursor: null, source: 'network' };
      if (page === 1) data.counts = COUNTS;
      return data;
    },
    community_ready: { ok: true },
    community_preferences: { ok: true, preferences: { sidebarVisible: true, revision: 1 } },
    community_activity: { ok: true, items: [] },
    community_detail: (input) => ({
      ok: true,
      status: 200,
      topic: { number: input.issue, title: '话题 #' + input.issue, state: 'open', kind: 'issue', status: 'open', draft: false, author: 'user' + (input.issue % 40), authorAvatar: null, labels: ['bug'], body: '正文 ' + input.issue, bodyTruncated: false, bodyLength: 10, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', closedAt: null, commentsCount: COMMENTS_PER_ISSUE, locked: false, pull: null },
      links: { original: null, commentsAnchor: null },
    }),
    community_comments: (input) => commentsPageFor(input.issue, input),
    community_reaction_list: { ok: true, items: [] },
  };
}

/* ---------- 两个版本的页面：工作树（集成版）与 HEAD（基线版，git show 内存拼接） ---------- */
const HTML_CACHE = {};
function pageHtml(version) {
  if (HTML_CACHE[version]) return HTML_CACHE[version];
  const parts = H.listParts();
  const chunks = parts.map((name) => {
    if (version === 'worktree') return fs.readFileSync(path.join(H.SRC_DIR, name), 'utf8');
    return execFileSync('git', ['-C', ROOT, 'show', 'HEAD:src/community-view/' + name], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  });
  const html = chunks.join('');
  assert.ok(html.startsWith('<!doctype html'), version + ' 页面应以 doctype 开头');
  assert.ok(html.trimEnd().endsWith('</html>'), version + ' 页面应以 </html> 收尾');
  HTML_CACHE[version] = html;
  return html;
}

/* ---------- 计量：节点 / 监听器 / 定时器 / 并发在途 / 堆 / 耗时 ---------- */
function countNodes(root) {
  let count = 0;
  (function walk(node) { node.children.forEach((c) => { count += 1; walk(c); }); })(root);
  return count;
}
function countListeners(root) {
  let count = 0;
  (function walk(node) {
    const map = node.listeners || {};
    for (const key of Object.keys(map)) count += map[key].length;
    (node.children || []).forEach(walk);
  })(root);
  return count;
}
function heapUsedMb() {
  /* --expose-gc 下先收一次堆再取样（前后同口径）；无 gc 权限时原样取样并在诊断里注明 */
  if (typeof global.gc === 'function') global.gc();
  return process.memoryUsage().heapUsed / 1048576;
}
function statsOf(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const pick = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  return { n: sorted.length, p50: pick(0.5), p95: pick(0.95), max: sorted[sorted.length - 1] };
}
const ms = (v) => Number(v).toFixed(1);

/* 本地装载器：与 community-view-harness.loadView 同一套沙箱与假桥，差置两处——
 * ① 页面 HTML 由调用方给定（工作树或 HEAD 基线）；② callTool 带并发在途计量。 */
const LIVE_VIEWS = new Set();
async function makeView(version) {
  let script = H.extractScript(pageHtml(version));
  assert.equal(script.split(H.BOOT_TAIL).length - 1, 1, version + ' 启动锚点应恰一处');
  script = script.replace(H.BOOT_TAIL, '    window.__zc = { ZC: ZC };\n' + H.BOOT_TAIL);
  const doc = makeDocument();
  const clock = H.makeClock();
  const calls = [];
  const net = { inFlight: 0, peak: 0, byName: {} };
  const resetPeak = () => { net.peak = net.inFlight; };
  const tools = makeTools();
  const window = { listeners: {} };
  window.zcode = {
    get hostContext() { return { theme: 'dark', locale: 'zh-CN' }; },
    callTool(name, input) {
      const record = { name, input: H.plain(input) };
      calls.push(record);
      net.byName[name] = (net.byName[name] || 0) + 1;
      net.inFlight += 1;
      if (net.inFlight > net.peak) net.peak = net.inFlight;
      const tool = tools[name];
      let out;
      try { out = typeof tool === 'function' ? tool(H.plain(input), record) : tool; } catch (e) { net.inFlight -= 1; return Promise.reject(e instanceof Error ? e : new Error(String(e))); }
      return Promise.resolve(out).then((data) => { net.inFlight -= 1; return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data }; }, (e) => { net.inFlight -= 1; throw e; });
    },
  };
  const sandbox = {
    window,
    document: doc,
    navigator: { language: 'zh-CN' },
    console: { log: () => {}, warn: () => {}, error: () => {} },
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
  vm.runInContext(script, sandbox, { filename: 'fix017-' + version + '.js' });
  const ZC = window.__zc.ZC;
  const view = {
    version, doc, window, zc: ZC, calls, clock, net, resetPeak,
    el: (id) => doc.getElementById(id),
    q: (sel) => doc.body.querySelector(sel),
    qa: (sel) => doc.body.querySelectorAll(sel),
    metrics() { return { nodes: countNodes(doc), listeners: countListeners(doc) + countListeners({ listeners: window.listeners, children: [] }), timers: clock.pending() }; },
    callsOf: (name) => calls.filter((c) => c.name === name),
  };
  LIVE_VIEWS.add(view);
  return view;
}
async function closeView(view) {
  try {
    const mods = view.zc.modules;
    for (let i = mods.length - 1; i >= 0; i -= 1) {
      const m = mods[i] && mods[i].module;
      if (m && typeof m.unmount === 'function') m.unmount();
    }
  } catch (e) { /* 清理失败不改变用例结果 */ }
  LIVE_VIEWS.delete(view);
}
/* 测量用例包装：超时放宽（压力场景分钟级），结束（含失败）逆序 unmount 全部视图 */
function perfTest(name, timeoutMs, fn) {
  return nodeTest(name, { timeout: timeoutMs }, async (t) => {
    try {
      await fn(t);
    } finally {
      for (const view of LIVE_VIEWS) await closeView(view);
      LIVE_VIEWS.clear();
    }
  });
}

/* ---------- 场景脚本 ---------- */
/* ①：boot（2000 条经 10 页索引进 ZC_FILTERS.all）→ 分类/标签/排序/计数全本地跑一遍 */
async function bootFor(version) {
  const view = await makeView(version);
  const heapBefore = heapUsedMb();
  const t0 = performance.now();
  await flush();
  const bootMs = performance.now() - t0;
  return { view, bootMs, heapBefore };
}
async function runListOps(view) {
  const ops = [];
  const step = async (label, fn) => {
    const t0 = performance.now();
    fn();
    await flush();
    ops.push({ label, ms: performance.now() - t0 });
  };
  const callsBefore = view.calls.length;
  await step('category:issues', () => view.zc.filters.setCategory('issues'));
  const issuesVisible = view.zc.filters.items().length;
  const issuesBadge = view.q('#zc-list .zc-pane-head .zc-badge.is-blue').textContent;
  await step('category:prs', () => view.zc.filters.setCategory('prs'));
  const prsVisible = view.zc.filters.items().length;
  await step('category:open', () => view.zc.filters.setCategory('open'));
  await step('category:closed', () => view.zc.filters.setCategory('closed'));
  await step('category:all', () => view.zc.filters.setCategory('all'));
  await step('sort:comments', () => view.zc.filters.setSort('comments'));
  await step('sort:created', () => view.zc.filters.setSort('created'));
  await step('sort:updated', () => view.zc.filters.setSort('updated'));
  await step('label:' + LABEL_POOL[0], () => view.zc.filters.setLabel(LABEL_POOL[0]));
  const labelVisible = view.zc.filters.items().length;
  await step('label:clear', () => view.zc.filters.setLabel(''));
  const localCalls = view.calls.slice(callsBefore).map((c) => c.name);
  return { ops, issuesVisible, issuesBadge, prsVisible, labelVisible, localCalls };
}
/* ②：连切 100 帖（首切做暖身并取基线计量，其后 99 次逐次计时）；
 * 切换会按防御扩窗把 81..100 号新挂进窗口（每张新卡合法带 click/keydown 两个监听），
 * 所以「不线性增长」的口径拆成两条：
 *   a) 增长量只许来自扩窗：监听增长 ≤ 新挂卡数×2＋裕量；
 *   b) 同帖重选 30 次（窗口零新挂）：监听/定时器/节点必须完全持平（纯泄漏探针）。 */
async function runSwitches(view, t) {
  view.resetPeak();
  const t0 = performance.now();
  view.zc.select(1);
  await flush();
  const firstMs = performance.now() - t0;
  const m1 = view.metrics();
  const cards1 = view.qa('.zc-card').length;
  const perSwitch = [];
  for (let i = 2; i <= 100; i += 1) {
    const ts = performance.now();
    view.zc.select(i);
    await flush();
    perSwitch.push(performance.now() - ts);
  }
  const m100 = view.metrics();
  const cards100 = view.qa('.zc-card').length;
  const lastIssue100 = view.zc.state.currentIssue;
  /* 同帖重选：窗口不再扩，资源必须持平 */
  view.resetPeak();
  const flatBefore = view.metrics();
  const samePost = [];
  for (let i = 0; i < 30; i += 1) {
    const ts = performance.now();
    view.zc.select(1);
    await flush();
    samePost.push(performance.now() - ts);
  }
  const flatAfter = view.metrics();
  return { firstMs, m1, m100, cards1, cards100, samples: perSwitch, peak: view.net.peak, heapBefore: heapUsedMb(), lastIssue100, lastIssueFlat: view.zc.state.currentIssue, samePost, flatBefore, flatAfter };
}
/* ③：单帖 200 条评论渲染（fresh 视图首切即 ③ 的口径） */
async function runCommentsRender(view) {
  view.resetPeak();
  const heapBefore = heapUsedMb();
  const t0 = performance.now();
  view.zc.select(1);
  await flush();
  const ms1 = performance.now() - t0;
  const comments = view.qa('.zc-comment').length;
  const lastId = 900000 + 1 * 1000 + (COMMENTS_PER_ISSUE - 1);
  const lastInDom = view.el('zc-comment-' + lastId) !== null;
  return { ms1, comments, lastInDom, metrics: view.metrics(), peak: view.net.peak, heapBefore };
}
/* ④：100 条动态经生产同形 ingest 灌弹幕池，二次重复灌入验证去重有界 */
async function runTickerFeed(view) {
  const host = view.el('zc-ticker');
  const nodesBefore = host ? countNodes(host) : 0;
  const t0 = performance.now();
  const added1 = view.zc.ticker.ingest('comments', { ok: true, items: ACTIVITY }, {});
  await flush();
  const ms1 = performance.now() - t0;
  const stats1 = view.zc.ticker.stats();
  const nodes1 = view.el('zc-ticker') ? countNodes(view.el('zc-ticker')) : 0;
  const t2 = performance.now();
  const added2 = view.zc.ticker.ingest('comments', { ok: true, items: ACTIVITY }, {});
  await flush();
  const ms2 = performance.now() - t2;
  const stats2 = view.zc.ticker.stats();
  return { added1, added2, ms1, ms2, stats1, stats2, nodesBefore, nodes1 };
}

const ROUNDS = 3;
const roundLine = (version, round, tag, extra) => '  [' + version + ' r' + round + '] ' + tag + ' ' + extra;

/* ---------- 场景①：2000 条灌索引 + 本地分类/标签/排序/计数 ---------- */
perfTest('FIX-017① 2000 条索引：分类/标签/排序/计数本地完成（集成版 vs HEAD 基线，3 轮）', 240000, async (t) => {
  t.diagnostic('env node=' + process.version + ' platform=' + os.platform() + ' arch=' + os.arch() + ' cpus=' + os.cpus().length + ' exposeGc=' + (typeof global.gc === 'function') + ' baseline=HEAD(9e19f7f1) rounds=' + ROUNDS);
  const expect = { all: 2000, issues: 1400, prs: 600 };
  for (let round = 1; round <= ROUNDS; round += 1) {
    for (const version of ['worktree', 'head']) {
      const { view, bootMs, heapBefore } = await bootFor(version);
      try {
        assert.equal(view.zc.state.phase, 'ready', version + ' boot 后应 ready');
        assert.equal(view.zc.filters.rawItems().length, expect.all, version + ' 全量索引应整体进 ZC_FILTERS.all');
        const result = await runListOps(view);
        assert.deepEqual(view.calls.slice(0).filter((c) => c.name === 'community_index').length, 10, version + ' 索引取数＝首页＋余 9 页');
        if (version === 'worktree') {
          /* 有界/正确性断言只锁集成版；基线只测同口径数字 */
          assert.equal(view.qa('.zc-card').length, 80, '首屏窗口化 80 卡（2000 条不全量挂 DOM）');
          assert.equal(countNodes(view.doc) < 2000 * 10, true, '整树节点数远小于全量渲染量级');
          assert.ok(view.net.byName.community_counts === undefined, '本地计数不得调 community_counts');
          assert.deepEqual(result.localCalls, [], '分类/标签/排序零请求（§15.1 本地完成）');
          assert.ok(result.issuesBadge.indexOf('1400 条') >= 0, '计数徽标＝counts.issues，实际「' + result.issuesBadge + '」');
          assert.equal(result.issuesVisible, expect.issues, '话题分类可见数与合成 counts 一致');
          assert.equal(result.prsVisible, expect.prs, 'PR 分类可见数与合成 counts 一致');
          assert.equal(view.zc.filters.labels().length, LABEL_POOL.length, '标签基数＝12（2000 条全量聚合）');
          assert.equal(result.labelVisible, EXPECTED_LABEL_HITS, '标签过滤命中数与公式一致（' + EXPECTED_LABEL_HITS + '）');
        } else {
          assert.equal(view.qa('.zc-card').length > 0, true, '基线版出卡片（可测）');
        }
        const heapAfter = heapUsedMb();
        t.diagnostic(roundLine(version, round, '①列表', 'boot=' + ms(bootMs) + 'ms nodes=' + countNodes(view.doc) + ' cards=' + view.qa('.zc-card').length + ' listeners=' + view.metrics().listeners + ' timers=' + view.clock.pending() + ' bootPeak=' + view.net.peak + ' heapΔ=' + (heapAfter - heapBefore).toFixed(1) + 'MB'));
        t.diagnostic(roundLine(version, round, '①分位', result.ops.map((o) => o.label + '=' + ms(o.ms) + 'ms').join(' ')));
      } finally {
        await closeView(view);
      }
    }
  }
});

/* ---------- 场景②：连续切 100 帖 + 资源回归（监听/定时器/节点有界） ---------- */
perfTest('FIX-017② 连续切 100 帖：监听器/定时器/节点回基线不线性增长（集成版 vs HEAD 基线，3 轮）', 300000, async (t) => {
  for (let round = 1; round <= ROUNDS; round += 1) {
    for (const version of ['worktree', 'head']) {
      const { view, bootMs } = await bootFor(version);
      try {
        const heapBefore = heapUsedMb();
        const result = await runSwitches(view, t);
        const heapAfter = heapUsedMb();
        const timing = statsOf(result.samples);
        if (version === 'worktree') {
          /* 资源回归断言（有界类）：增长只许来自防御扩窗的新挂卡，不得有每切一份的累计 */
          assert.equal(result.lastIssue100, 100, '第 100 帖选中在案');
          assert.equal(result.lastIssueFlat, 1, '同帖重选落在 #1');
          assert.equal(result.m100.timers, result.m1.timers, '定时器回首切水平（不随切换累计），实际 ' + result.m1.timers + '→' + result.m100.timers);
          assert.ok(result.m100.timers <= 2, '稳态定时器个位数（fgSync 单链），实际 ' + result.m100.timers);
          const newCards = result.cards100 - result.cards1;
          const listenerGrowth = result.m100.listeners - result.m1.listeners;
          assert.ok(listenerGrowth <= newCards * 2 + 10, '监听增长仅来自扩窗新卡（每卡恰 2 个）：新挂 ' + newCards + ' 卡、监听增长 ' + listenerGrowth);
          const nodeGrowth = result.m100.nodes - result.m1.nodes;
          assert.ok(nodeGrowth <= newCards * 60 + 200, '节点增长仅来自扩窗新卡：新挂 ' + newCards + ' 卡、节点增长 ' + nodeGrowth);
          assert.ok(result.peak <= 4, '切换期并发在途峰值有界（评论取全 ≤4），实际 ' + result.peak);
          assert.equal(result.flatAfter.listeners, result.flatBefore.listeners, '同帖重选 30 次监听器完全持平（纯泄漏探针），实际 ' + result.flatBefore.listeners + '→' + result.flatAfter.listeners);
          assert.equal(result.flatAfter.timers, result.flatBefore.timers, '同帖重选 30 次定时器持平');
          assert.equal(result.flatAfter.nodes, result.flatBefore.nodes, '同帖重选 30 次节点持平');
        }
        const flatTiming = statsOf(result.samePost);
        t.diagnostic(roundLine(version, round, '②切换', 'boot=' + ms(bootMs) + 'ms 首切=' + ms(result.firstMs) + 'ms 99切 p50=' + ms(timing.p50) + ' p95=' + ms(timing.p95) + ' max=' + ms(timing.max) + ' cards ' + result.cards1 + '→' + result.cards100 + ' peak=' + result.peak + ' heapΔ=' + (heapAfter - heapBefore).toFixed(1) + 'MB'));
        t.diagnostic(roundLine(version, round, '②资源', '首切 nodes/listeners/timers=' + result.m1.nodes + '/' + result.m1.listeners + '/' + result.m1.timers + ' 百切=' + result.m100.nodes + '/' + result.m100.listeners + '/' + result.m100.timers + ' 同帖30切 p50=' + ms(flatTiming.p50) + ' p95=' + ms(flatTiming.p95) + ' max=' + ms(flatTiming.max) + ' flat ' + result.flatBefore.nodes + '/' + result.flatBefore.listeners + '/' + result.flatBefore.timers + '→' + result.flatAfter.nodes + '/' + result.flatAfter.listeners + '/' + result.flatAfter.timers));
      } finally {
        await closeView(view);
      }
    }
  }
});

/* ---------- 场景③：单帖 200 条评论渲染 ---------- */
perfTest('FIX-017③ 单帖 200 条评论：全量挂载有界、楼层完整（集成版 vs HEAD 基线，3 轮）', 240000, async (t) => {
  for (let round = 1; round <= ROUNDS; round += 1) {
    for (const version of ['worktree', 'head']) {
      const { view, bootMs } = await bootFor(version);
      try {
        const result = await runCommentsRender(view);
        const heapAfter = heapUsedMb();
        if (version === 'worktree') {
          assert.equal(result.comments, COMMENTS_PER_ISSUE, '200 条评论全部挂载（.zc-comment）');
          assert.equal(result.lastInDom, true, '末楼层（第 200 楼）在 DOM');
          assert.ok(result.metrics.nodes <= 2000 * 10 + COMMENTS_PER_ISSUE * 40, '整树节点有界（列表窗口 + 200 楼的合理倍数内），实际 ' + result.metrics.nodes);
          assert.ok(result.peak <= 4, '评论取全并发在途 ≤4，实际 ' + result.peak);
        }
        t.diagnostic(roundLine(version, round, '③评论', 'boot=' + ms(bootMs) + 'ms 首切渲染=' + ms(result.ms1) + 'ms comments=' + result.comments + ' nodes=' + result.metrics.nodes + ' listeners=' + result.metrics.listeners + ' timers=' + result.metrics.timers + ' peak=' + result.peak + ' heapΔ=' + (heapAfter - result.heapBefore).toFixed(1) + 'MB'));
      } finally {
        await closeView(view);
      }
    }
  }
});

/* ---------- 场景④：100 条动态灌弹幕池（池钳 28、双道、去重有界） ---------- */
perfTest('FIX-017④ 100 条动态灌弹幕池：池 ≤28、双道、重复灌入去重（集成版 vs HEAD 基线，3 轮）', 240000, async (t) => {
  for (let round = 1; round <= ROUNDS; round += 1) {
    for (const version of ['worktree', 'head']) {
      const { view, bootMs } = await bootFor(version);
      try {
        const heapBefore = heapUsedMb();
        const result = await runTickerFeed(view);
        const heapAfter = heapUsedMb();
        if (version === 'worktree') {
          assert.ok(result.added1 > 0, '100 条动态应被活动池收下（added=' + result.added1 + '）');
          assert.ok(result.stats1.pool <= 28, '池有界 ≤28（100 进池钳 28），实际 ' + result.stats1.pool);
          assert.equal(result.stats1.laneCount, 2, '双道');
          assert.ok(result.stats1.shown <= 28, '上台条目 ≤28，实际 ' + result.stats1.shown);
          assert.ok(result.nodes1 <= result.nodesBefore + 400, '弹幕轨节点有界（两道 × ≤14 行的合理倍数），实际 Δ' + (result.nodes1 - result.nodesBefore));
          assert.ok(result.stats2.pool <= 28, '重复灌入后池仍有界 ≤28，实际 ' + result.stats2.pool);
          assert.ok(result.stats2.activeKeys.length <= 28, '重复灌入不重复上台（键数 ≤28），实际 ' + result.stats2.activeKeys.length);
        }
        t.diagnostic(roundLine(version, round, '④弹幕', 'boot=' + ms(bootMs) + 'ms ingest#1=' + ms(result.ms1) + 'ms added=' + result.added1 + ' pool=' + result.stats1.pool + ' lanes=' + result.stats1.laneCount + ' shown=' + result.stats1.shown + ' trackNodesΔ=' + (result.nodes1 - result.nodesBefore) + ' ingest#2(重复)=' + ms(result.ms2) + 'ms added=' + result.added2 + ' pool=' + result.stats2.pool + ' keys=' + result.stats2.activeKeys.length + ' heapΔ=' + (heapAfter - heapBefore).toFixed(1) + 'MB'));
      } finally {
        await closeView(view);
      }
    }
  }
});
