'use strict';
/* tests/community-fix/FIX-012.test.cjs —— 偏好写超时幂等（FIX-012，CR-08）。承接 FIX-002/003/004：
 * · 每笔偏好写有独立 settled 标志与代次（在途意图 gen）：超时是「结果未知」——结算后迟到的
 *   旧响应整包丢弃，不按旧代次写态、不再清账（先超时后成功）；
 * · 超时先重读权威快照（community_preferences 读进共享 Store 校准），重读确认「用户最新意图
 *   未落位」才重发（承最新意图值而非旧写载荷，至多一次）——禁止未经确认反复写；
 * · 去抖 timer（writeTimer 槽）与请求超时兜底 timer（reqTimer 槽）两套生命周期互不误清：
 *   在途写上去抖新调度不得杀掉请求计时器；旧写的结算／超时不得清掉新请求的计时器；
 * · 成功结算清自己 timer，超时兜底不迟到触发（先成功后超时）；
 * · 销毁重挂：unmount 清意图槽后，重挂的他方读／冲突回包随服务端事实校准（A01 复核指出的
 *   变异③缺口——「去 unmount 清槽」全套件存活——本文件两条锁定用例钉死，列表＋导航对称）；
 * · 全部时序用假时钟（view.advance）＋deferred 挂起桥（hangTool），零固定 sleep；超时兜底
 *   timer 在结算路径 .finally 清理并 unref。
 * 夹具复用 tests/helpers/community-view-harness.cjs（内存拼接分片＋假时钟＋可编程桥）；
 * 磁盘断言用临时目录真实 community-preferences.cjs；网络零依赖。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const H = require('../helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf } = H;

const PREFS_CJS = path.join(__dirname, '..', '..', 'plugins', 'zcode-token-usage-statusbar', 'community-preferences.cjs');

const ITEM = { number: 1, title: 'demo', state: 'open', user: 'alice', labels: [], comments: 0, kind: 'issue', status: 'open', merged: null, pull_request: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', draft: false };
const LIST_OK = { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0, items: [ITEM] };
const READY_OK = { ok: true };
const PREFS_OFF = { ok: true, preferences: { sidebarVisible: false, revision: 0, leftCollapsed: false } };

const writeCalls = (view) => callsOf(view, 'community_settings');
const readCount = (view) => callsOf(view, 'community_preferences').length;

/* 真后端（照 FIX-004 夹具）：临时目录 community-preferences.cjs 当 settings 服务，磁盘可断言。
 * settings 桩默认每笔挂起（hangs 顺序入队）：挂起＝服务端未落账（读到的仍是旧磁盘）；
 * 「服务端其实已落账」由用例调 hang.h.apply() 先真写磁盘再 resolve——迟到旧成功回包允许
 * 撒谎（不 apply 只 resolve），恰好用来锁定「结果未知后迟到的旧响应不写态」。 */
function makeBackend(opts) {
  const o = opts || {};
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-fix012-'));
  const prefs = require(PREFS_CJS).createPreferences({ dataPath: root });
  fs.mkdirSync(path.join(root, 'community'), { recursive: true });
  fs.writeFileSync(prefs.path, JSON.stringify(Object.assign({
    sidebarVisible: false, revision: 0, leftCollapsed: false, keepUnknown: { a: 1 },
  }, o.seed || {})));
  const hangs = [];
  const tools = {
    community_list: LIST_OK,
    community_ready: READY_OK,
    community_preferences: () => ({ ok: true, preferences: prefs.read() }),
    community_settings: (input) => {
      const h = hangTool();
      h.apply = () => prefs.patch(input);   /* 服务端落账（返回成功回包负载） */
      hangs.push({ input, h });
      return h;
    },
  };
  return {
    tools, prefs, hangs,
    disk: () => JSON.parse(fs.readFileSync(prefs.path, 'utf8')),
    dispose: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

/* 真实成功结算：服务端先落账，再以落账后的真实负载回包 */
const settleOk = (hang) => { hang.h.resolve(hang.h.apply()); };

/* 只卸载／重挂目标模块（list 或 nav-toggle）：锁定的就是该模块 unmount 的清槽行为。
 * harness 的 after-each 逆序强制 unmount 同一入口，语义一致。 */
function cycle(view, name) {
  const entry = view.zc.modules.find((e) => e.name === name);
  assert.ok(entry && typeof entry.module.unmount === 'function', '模块已登记且可卸载: ' + name);
  entry.module.unmount();
  entry.module.mount();
}

/* ======================================================================
 * ① 先超时后成功：超时＝结果未知——先重读权威快照校准，迟到旧成功整包忽略
 * ====================================================================== */
test('①先超时后成功：超时先重读权威快照（读前零写）→确认未落位才重发恰一次→迟到旧成功不写态不清账', async () => {
  const be = makeBackend();
  try {
    const view = await H.boot(be.tools);
    await flush();
    assert.equal(readCount(view), 2, '前置：启动读两次（列表载入＋导航同步）');
    view.click('#zc-pane-collapse');   /* 折叠：乐观＋去抖 300ms */
    view.advance(300);
    await flush();
    assert.equal(be.hangs.length, 1, '前置：首写在途（挂起）');
    assert.deepEqual(be.disk(), { sidebarVisible: false, revision: 0, leftCollapsed: false, keepUnknown: { a: 1 } }, '前置：磁盘未动');
    view.advance(15000);   /* 首写超时兜底到点 */
    assert.equal(writeCalls(view).length, 1, '关键：超时本身零写（先重读，禁止未经确认反复写）');
    assert.equal(readCount(view), 3, '关键：超时先重读权威快照（恰好一次）');
    await flush();   /* 权威读校准 Store → 确认未落位 → 重发（承最新意图，至多一次） */
    assert.equal(writeCalls(view).length, 2, '重读确认未落位（磁盘仍 rev0/left=false ≠ 意图 true）→重发恰一笔');
    assert.deepEqual(be.hangs[1].input, { expectedRevision: 0, confirmed: true, patch: { leftCollapsed: true } }, '重发 CAS 基准＝权威快照 revision');
    assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '超时后 Store 已按权威快照校准（折叠回正展开态）');
    be.hangs[0].h.resolve({ ok: true, revision: 9, sidebarVisible: false, leftCollapsed: true });   /* 旧写迟到「成功」 */
    await flush();
    assert.equal(writeCalls(view).length, 2, '迟到旧成功不触发任何新写（settled 拦截）');
    assert.deepEqual(be.disk(), { sidebarVisible: false, revision: 0, leftCollapsed: false, keepUnknown: { a: 1 } }, '迟到旧成功不按旧代次写态（磁盘仍 rev0，未跳 9）');
    assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '迟到旧成功不回正旧乐观折叠');
    settleOk(be.hangs[1]);   /* 重发成功（服务端真落账后回包） */
    await flush();
    assert.deepEqual(be.disk(), { sidebarVisible: false, revision: 1, leftCollapsed: true, keepUnknown: { a: 1 } }, '重发成功落盘：折叠落位、未知字段保留');
    assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', 'UI 折叠');
  } finally { be.dispose(); }
});

/* ======================================================================
 * ② 先成功后超时：成功结算清自己 timer；新请求 timer 不被旧结算误清
 * ====================================================================== */
test('②先成功后超时：成功结算后超时兜底不迟到触发（零重读零回滚）；后笔超时照常走重读＋确认重发', async () => {
  const be = makeBackend();
  try {
    const view = await H.boot(be.tools);
    await flush();
    view.click('#zc-pane-collapse');
    view.advance(300);
    await flush();
    assert.equal(be.hangs.length, 1, '前置：首写在途');
    settleOk(be.hangs[0]);   /* 首写成功结算（服务端真落账后回包） */
    await flush();
    assert.deepEqual(be.disk(), { sidebarVisible: false, revision: 1, leftCollapsed: true, keepUnknown: { a: 1 } }, '前置：首写落盘');
    assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '前置：折叠生效');
    view.advance(15000);   /* 首写的超时兜底若未被成功结算清掉，此刻会迟到触发 */
    assert.equal(readCount(view), 2, '关键：成功结算已清自己 timer——零重读');
    assert.equal(writeCalls(view).length, 1, '关键：零补写零回滚（先成功后超时不翻案）');
    assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '已落账的折叠不被迟到超时回滚');
    view.click('#zc-pane-collapse');   /* 第二笔（展开） */
    view.advance(300);
    await flush();
    assert.equal(be.hangs.length, 2, '前置：第二笔在途');
    assert.deepEqual(be.hangs[1].input, { expectedRevision: 1, confirmed: true, patch: { leftCollapsed: false } }, '第二笔以最新 revision 为基准');
    view.advance(15000);   /* 第二笔自己的超时兜底到点——证明旧写结算没误清新请求 timer */
    assert.equal(readCount(view), 3, '第二笔超时先重读权威快照（首笔结算未误清它的 timer）');
    await flush();   /* 权威读：rev1/left=true ≠ 最新意图 false → 重发恰一次 */
    assert.equal(writeCalls(view).length, 3, '重读确认未落位 → 重发恰一笔');
    assert.deepEqual(be.hangs[2].input, { expectedRevision: 1, confirmed: true, patch: { leftCollapsed: false } }, '重发以权威 revision 为基准、承最新意图（展开）');
    settleOk(be.hangs[2]);
    await flush();
    assert.deepEqual(be.disk(), { sidebarVisible: false, revision: 2, leftCollapsed: false, keepUnknown: { a: 1 } }, '重发落盘');
    assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '终态展开');
  } finally { be.dispose(); }
});

/* ======================================================================
 * 连续折叠：debounce 合并、每笔独立 settled 与代次
 * ====================================================================== */
test('连续折叠：快速多次 setCollapsed 去抖合并恰一笔；前笔成功结算不连累后笔——后笔超时独立走重读重发', async () => {
  const be = makeBackend();
  try {
    const view = await H.boot(be.tools);
    await flush();
    view.zc.list.setCollapsed(true);
    view.zc.list.setCollapsed(false);
    view.zc.list.setCollapsed(true);   /* 去抖窗内快速三次：只该发出最后一笔 */
    view.advance(300);
    await flush();
    assert.equal(writeCalls(view).length, 1, '去抖合并：三次快速切换只发一笔');
    assert.deepEqual(be.hangs[0].input, { expectedRevision: 0, confirmed: true, patch: { leftCollapsed: true } }, '发出的最新意图（收起）');
    assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '乐观折叠');
    settleOk(be.hangs[0]);   /* 首笔成功（服务端真落账，独立 settled） */
    await flush();
    assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '首笔落账');
    view.zc.list.setCollapsed(false);   /* 新一笔写（新意图新代次） */
    view.advance(300);
    await flush();
    assert.equal(be.hangs.length, 2, '前置：第二笔在途');
    assert.deepEqual(be.hangs[1].input, { expectedRevision: 1, confirmed: true, patch: { leftCollapsed: false } }, '第二笔独立代次：以 rev1 为基准');
    view.advance(15000);   /* 第二笔超时——前笔成功结算不得清掉它的 timer */
    assert.equal(readCount(view), 3, '第二笔超时兜底照常触发（先重读）');
    await flush();
    assert.equal(writeCalls(view).length, 3, '重读确认未落位 → 重发恰一笔');
    assert.deepEqual(be.hangs[2].input, { expectedRevision: 1, confirmed: true, patch: { leftCollapsed: false } }, '重发承最新意图（展开）');
    settleOk(be.hangs[2]);
    await flush();
    assert.deepEqual(be.disk(), { sidebarVisible: false, revision: 2, leftCollapsed: false, keepUnknown: { a: 1 } }, '终态落盘展开');
  } finally { be.dispose(); }
});

/* ======================================================================
 * 两套 timer 互不误清：在途写上去抖新调度不清请求计时器；旧写超时不复活（最新意图优先）
 * ====================================================================== */
test('两套 timer 互不误清：在途写上去抖新调度不清请求计时器（两笔各自超时各重读一次），旧写超时不按旧值复活', async () => {
  const be = makeBackend();
  try {
    const view = await H.boot(be.tools);
    await flush();
    view.click('#zc-pane-collapse');   /* W1（收起）在途 */
    view.advance(300);
    await flush();
    view.click('#zc-pane-collapse');   /* W1 在途期间调度 W2（展开）：不得清 W1 的请求计时器 */
    view.advance(300);
    await flush();
    assert.equal(be.hangs.length, 2, '前置：两笔各挂在途');
    view.advance(14701);   /* 时钟至 15301：只有 W1 的请求计时器（300＋15000）到点 */
    assert.equal(readCount(view), 3, '关键：W1 超时兜底照常触发（去抖调度没杀掉请求计时器）——先重读');
    view.advance(1000);    /* 时钟至 16301：W2 的请求计时器（600＋15000）也到点 */
    assert.equal(readCount(view), 4, 'W2 超时也各自重读一次（两套 timer 互不误清）');
    await flush();   /* 两次权威读都确认：磁盘 rev0/left=false；最新用户意图＝false（W2 的展开） */
    assert.equal(writeCalls(view).length, 2, '权威 left=false 已是最新意图（false）→两笔都不重发，零盲写');
    assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '随权威快照校准为展开（最新意图）');
    be.hangs[0].h.resolve({ ok: true, revision: 5, sidebarVisible: false, leftCollapsed: true });   /* W1 迟到旧成功 */
    await flush();
    assert.equal(writeCalls(view).length, 2, '迟到旧成功不写态不触发重发');
    be.hangs[1].h.resolve({ ok: false, error: 'network' });   /* W2 迟到失败 */
    await flush();
    assert.equal(view.el('zc-toast').hidden, true, '列表链全程静默');
    assert.deepEqual(be.disk(), { sidebarVisible: false, revision: 0, leftCollapsed: false, keepUnknown: { a: 1 } }, '磁盘未被任何迟到回包改动');
  } finally { be.dispose(); }
});

/* ======================================================================
 * A01 缺口锁定（列表）：unmount 清槽→重挂→他方读回包随服务端事实校准折叠
 * ====================================================================== */
test('销毁重挂（列表）：unmount 清折叠意图槽，重挂后他方读回包随服务端事实校准；旧写迟到回包按 epoch 整体丢弃', async () => {
  const be = makeBackend();
  try {
    const view = await H.boot(be.tools);
    await flush();
    view.click('#zc-pane-collapse');   /* 折叠：乐观 collapsed，去抖 */
    view.advance(300);
    await flush();
    assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '前置：乐观折叠');
    assert.equal(be.hangs.length, 1, '前置：写在途（意图槽占用中）');
    cycle(view, 'list');   /* 销毁→重挂列表模块（unmount 清意图槽／两套 timer／换代） */
    await flush();   /* 重挂的载入读回包：left=false（服务端事实） */
    assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '关键：重挂后他方读回包随服务端事实校准折叠（unmount 已清槽，apply 闸不拦）');
    be.hangs[0].h.resolve({ ok: true, revision: 9, sidebarVisible: false, leftCollapsed: true });   /* 旧代写迟到回包 */
    await flush();
    assert.equal(writeCalls(view).length, 1, '旧代迟到回包零新写');
    assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '旧代迟到回包不回正折叠、不校准 Store（epoch 整体丢弃）');
    assert.deepEqual(be.disk(), { sidebarVisible: false, revision: 0, leftCollapsed: false, keepUnknown: { a: 1 } }, '磁盘不动');
  } finally { be.dispose(); }
});

/* ======================================================================
 * A01 缺口锁定（导航对称）：unmount 清 sidebarVisible 意图槽→重挂→读回包校准
 * ====================================================================== */
test('销毁重挂（导航对称）：unmount 清 sidebarVisible 意图槽，重挂后读回包随服务端事实校准开关', async () => {
  const be = makeBackend();
  try {
    const view = await H.boot(be.tools);
    await flush();
    view.click('#zc-nav-switch');   /* 开导航：乐观 true，写在途 */
    assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '前置：乐观开启');
    assert.equal(be.hangs.length, 1, '前置：写在途（意图槽占用中）');
    cycle(view, 'nav-toggle');   /* 销毁→重挂导航模块 */
    await flush();   /* 重挂的同步读回包：side=false */
    assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'false', '关键：重挂后读回包随服务端事实校准（unmount 已清槽，apply 闸不拦）');
    be.hangs[0].h.resolve({ ok: false, error: 'network' });   /* 旧代写迟到失败 */
    await flush();
    assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'false', '旧代迟到结算不改状态（epoch 丢弃）');
    assert.equal(view.el('zc-toast').hidden, true, '旧代迟到失败零提示（不归此视图）');
    assert.equal(writeCalls(view).length, 1, '零新写');
  } finally { be.dispose(); }
});

/* ======================================================================
 * 导航侧①先超时后成功：重读→确认未落位重发恰一次；迟到旧成功不按旧代次推进
 * ====================================================================== */
test('导航先超时后成功：超时重读权威快照→确认未落位重发恰一次；迟到旧成功忽略（revision 不被旧代次推进）', async () => {
  const hangs = [];
  const view = await H.boot(Object.assign({}, {
    community_list: LIST_OK,
    community_ready: READY_OK,
    community_preferences: PREFS_OFF,
  }, {
    community_settings: (input) => {
      const h = hangTool();
      hangs.push({ input, h });
      return h;
    },
  }));
  await flush();
  view.click('#zc-nav-switch');   /* 想开：乐观 true，W1 挂起 */
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '前置：乐观开启');
  view.advance(15000);   /* W1 超时＝结果未知 */
  assert.equal(writeCalls(view).length, 1, '超时本身零写');
  await flush();   /* 超时结算（.then 微任务）先重读权威快照 */
  assert.equal(readCount(view), 3, '超时先重读权威快照');
  await flush();   /* 权威 side=false ≠ 意图 true → 重发恰一次 */
  assert.equal(writeCalls(view).length, 2, '重读确认未落位 → 重发恰一笔');
  assert.deepEqual(hangs[1].input, { expectedRevision: 0, confirmed: true, patch: { sidebarVisible: true } }, '重发以权威 revision 为基准');
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '重发承用户最新意图（乐观重申）');
  hangs[0].h.resolve({ ok: true, revision: 9, sidebarVisible: true, leftCollapsed: false });   /* 旧写迟到「成功」 */
  await flush();
  assert.equal(writeCalls(view).length, 2, '迟到旧成功零新写');
  hangs[1].h.resolve({ ok: true, revision: 1, sidebarVisible: true, leftCollapsed: false });   /* 重发成功 */
  await flush();
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '重发落账：导航开');
  assert.equal(view.el('zc-nav-switch').disabled, false, '结算后控件恢复');
  view.click('#zc-nav-switch');   /* 再切换：用 Store 现值做基准——若迟到旧成功被误采纳，基准会是 9 */
  await flush();
  const last = writeCalls(view)[writeCalls(view).length - 1];
  assert.deepEqual(last.input, { expectedRevision: 1, confirmed: true, patch: { sidebarVisible: false } }, '下一笔基准＝1（重发的成功回包），迟到旧成功的 rev9 未被采纳');
});

/* ======================================================================
 * 导航超时重读的两条岔路：权威已同步（静默收敛零重发）／读失败（本地收敛＋提示，零写）
 * ====================================================================== */
test('导航超时重读岔路：权威已是目标值静默收敛不重发；读失败按失败口径本地回滚＋提示但不盲写', async () => {
  /* 岔路 A：写入其实已在服务端生效（回包在路上丢了）——重读发现已同步，静默收敛零重发 */
  let server = { sidebarVisible: false, revision: 0, leftCollapsed: false };
  const landed = await H.boot({
    community_list: LIST_OK,
    community_ready: READY_OK,
    community_preferences: () => ({ ok: true, preferences: { ...server } }),
    community_settings: (input) => {
      /* 服务端照常落账，只是回包永不送达（超时＝页面侧结果未知，服务端事实已翻转） */
      server = { sidebarVisible: input.patch.sidebarVisible, revision: server.revision + 1, leftCollapsed: false };
      return hangTool();
    },
  });
  await flush();
  landed.click('#zc-nav-switch');   /* 想开：服务端已落账 side=true rev1，页面不知道 */
  landed.advance(15000);
  await flush();   /* 超时结算 → 重读：权威 side=true 恰是目标值 */
  assert.equal(writeCalls(landed).length, 1, '权威 side=true 已是目标值：不重发');
  assert.ok(landed.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '随权威快照保持开启');
  assert.equal(landed.el('zc-nav-switch').disabled, false, '结算后控件恢复');
  assert.equal(landed.el('zc-toast').hidden, true, '静默收敛零提示');
  assert.equal(readCount(landed), 3, '超时恰好重读一次');

  /* 岔路 B：重读也失败——结果仍未知，不写（零补写），本地回滚＋超时提示 */
  const hangRead = hangTool();
  const unknown = await H.boot(Object.assign({}, {
    community_list: LIST_OK,
    community_ready: READY_OK,
    community_preferences: hangRead,
    community_settings: hangTool(),
  }));
  unknown.click('#zc-nav-switch');
  assert.ok(unknown.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '前置：乐观开启');
  unknown.advance(15000);
  await flush();   /* 超时结算 → 先重读（挂在桩上） */
  assert.equal(readCount(unknown), 3, '超时先重读');
  hangRead.resolve({ ok: false, error: 'network' });   /* 重读失败 */
  await flush();
  assert.ok(unknown.el('zc-nav-switch').getAttribute('aria-checked') === 'false', '读失败：本地收敛回切换前（不是再写）');
  assert.ok(unknown.el('zc-toast').textContent.includes('请求超时'), '失败口径提示保留');
  assert.equal(writeCalls(unknown).length, 1, '关键：读不到权威事实就不补写（禁止未经确认反复写）');
});
