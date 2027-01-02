'use strict';
/* tests/community-fix/FIX-004.test.cjs —— 修复「列表覆盖导航」：字段级 patch 写＋冲突按最新快照
 * 重放仍有效的意图最多一次（FIX-004）。承接 FIX-002 共享 Store 与 FIX-003 patch 契约：
 * · 导航写者只发 patch:{sidebarVisible}、列表写者只发 patch:{leftCollapsed}——两端只写自己
 *   的字段，收起状态独立持久化，任何一方的写都不再整对象回写对方字段；
 * · 冲突回包以服务端 current 全字段校准共享 Store，然后按最新快照重放仍有效的意图最多一次：
 *   同一字段已有更新意图（在途意图代次变了）→ 旧意图丢弃；校准后已是目标值 → 视为已同步；
 *   重放本身再冲突 → 不再重放（至多一次）；
 * · 风险②（FIX-002 交接）：无关字段变化不再连累失败回滚——在途意图代次未变且乐观值仍在场
 *   就可靠回滚；在途期间被意图挡下的服务端校准值（held）优先作为回滚目标，不把服务端事实
 *   拖回切换前值；
 * · 风险③（FIX-002 交接）：某字段有在途写意图时，他方回包跳过校准该字段——成功回包不再
 *   瞬时回正在途乐观折叠；
 * · 磁盘与重载：桥后端用真实 community-preferences.cjs（临时目录），序列走完后断言磁盘对象
 *   （含未知字段保留）并新开 Store 重读磁盘核对——不允许只改 UI。
 * 夹具复用 tests/helpers/community-view-harness.cjs（内存拼接分片＋假时钟＋可编程桥）；
 * 网络零依赖（桥完全 mock），不读也不写 plugins/ 构建产物。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const H = require('../helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf } = H;

const PREFS_CJS = path.join(__dirname, '..', '..', 'plugins', 'zcode-token-usage-statusbar', 'community-preferences.cjs');

/* 就绪相位的列表回包（#zc-pane-collapse 只在 ready 相位渲染） */
const ITEM = { number: 1, title: 'demo', state: 'open', user: 'alice', labels: [], comments: 0, kind: 'issue', status: 'open', merged: null, pull_request: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', draft: false };
const LIST_OK = { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0, items: [ITEM] };

/* 真后端夹具：临时目录里的 community-preferences.cjs 当桥的 settings 服务；
 * 种子文件带未知字段 keepUnknown（验证单字段写保留未知字段）。返回句柄含磁盘断言帮手。 */
function makeRealBackend(seed) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-fix004-'));
  const prefs = require(PREFS_CJS).createPreferences({ dataPath: root });
  fs.mkdirSync(path.join(root, 'community'), { recursive: true });
  fs.writeFileSync(prefs.path, JSON.stringify(Object.assign({
    sidebarVisible: false, revision: 0, leftCollapsed: false, keepUnknown: { a: 1 },
  }, seed || {})));
  const tools = {
    community_list: LIST_OK,
    community_ready: { ok: true },
    community_preferences: () => ({ ok: true, preferences: prefs.read() }),
    community_settings: (input) => (input && input.patch !== undefined ? prefs.patch(input) : prefs.write(input)),
  };
  return {
    tools, prefs,
    disk: () => JSON.parse(fs.readFileSync(prefs.path, 'utf8')),
    dispose: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

const writeCalls = (view) => callsOf(view, 'community_settings');

/* ======================================================================
 * 卡片验收三条序列（真后端磁盘）
 * ====================================================================== */
test('序列① 先开导航后收/展列表：sidebarVisible 存活、leftCollapsed 独立落盘、未知字段保留', async () => {
  const be = makeRealBackend();
  try {
    const view = await H.boot(be.tools);
    view.click('#zc-nav-switch');   /* 开导航 */
    await flush();
    assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '导航开');
    assert.deepEqual(be.disk(), { sidebarVisible: true, revision: 1, leftCollapsed: false, keepUnknown: { a: 1 } }, '开导航落盘只动 sidebarVisible（revision 1，leftCollapsed 与未知字段原样）');
    view.click('#zc-pane-collapse');   /* 收起 */
    view.advance(300);
    await flush();
    assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '列表收起');
    assert.deepEqual(be.disk(), { sidebarVisible: true, revision: 2, leftCollapsed: true, keepUnknown: { a: 1 } }, '收起落盘只动 leftCollapsed：sidebarVisible 仍 true（不被列表写覆盖）');
    view.click('#zc-pane-collapse');   /* 展开 */
    view.advance(300);
    await flush();
    assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '列表展开');
    assert.deepEqual(be.disk(), { sidebarVisible: true, revision: 3, leftCollapsed: false, keepUnknown: { a: 1 } }, '展开落盘：导航字段仍存活、revision 单调 3、未知字段保留');
    const calls = writeCalls(view);
    assert.deepEqual(calls[0].input, { expectedRevision: 0, confirmed: true, patch: { sidebarVisible: true } }, '导航写只发自己的字段（patch 形态）');
    assert.deepEqual(calls[1].input, { expectedRevision: 1, confirmed: true, patch: { leftCollapsed: true } }, '列表写只发自己的字段（收起独立持久化，不搭 sidebarVisible）');
    assert.deepEqual(calls[2].input, { expectedRevision: 2, confirmed: true, patch: { leftCollapsed: false } }, '展开写只发 leftCollapsed');
  } finally { be.dispose(); }
});

test('序列② 先关导航后收/展列表：反向序列同样两字段各自落盘', async () => {
  const be = makeRealBackend({ sidebarVisible: true });
  try {
    const view = await H.boot(be.tools);
    view.click('#zc-nav-switch');   /* 关导航 */
    await flush();
    assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'false', '导航关');
    view.click('#zc-pane-collapse');
    view.advance(300);
    await flush();
    view.click('#zc-pane-collapse');
    view.advance(300);
    await flush();
    assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '展开态收尾');
    assert.deepEqual(be.disk(), { sidebarVisible: false, revision: 3, leftCollapsed: false, keepUnknown: { a: 1 } }, '关导航＋收起＋展开后磁盘终值：side=false 保持、left=false、revision 3、未知字段保留');
  } finally { be.dispose(); }
});

test('序列③ 先折叠列表再开导航一次生效：列表旧 revision 冲突不挡导航写，重放不整对象覆盖', async () => {
  const be = makeRealBackend();
  try {
    const view = await H.boot(be.tools);
    view.click('#zc-pane-collapse');   /* 先折叠（乐观＋去抖 300ms） */
    view.click('#zc-nav-switch');      /* 随即开导航：W-nav expected0 直接成功 rev1 */
    view.advance(300);                 /* 去抖到点 W-list expected0 → 冲突 → 校准 → 重放 */
    await flush();
    assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '导航开一次生效（不被列表旧 revision 的冲突挡住）');
    assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '折叠也生效（重放按最新快照成功）');
    assert.deepEqual(be.disk(), { sidebarVisible: true, revision: 2, leftCollapsed: true, keepUnknown: { a: 1 } }, '两字段同时落位：side=true（导航写成功）、left=true（重放落盘）、未知字段保留');
    const navCalls = writeCalls(view).filter((c) => c.input.patch && c.input.patch.sidebarVisible !== undefined);
    assert.equal(navCalls.length, 1, '导航写恰好一笔');
    assert.deepEqual(navCalls[0].input, { expectedRevision: 0, confirmed: true, patch: { sidebarVisible: true } }, '导航写基准 rev0');
    const listCalls = writeCalls(view).filter((c) => c.input.patch && c.input.patch.leftCollapsed !== undefined);
    assert.equal(listCalls.length, 2, '列表写＝首写＋冲突重放恰一次');
    assert.deepEqual(listCalls[0].input, { expectedRevision: 0, confirmed: true, patch: { leftCollapsed: true } }, '首写基准 rev0（发出早于导航成功）');
    assert.deepEqual(listCalls[1].input, { expectedRevision: 1, confirmed: true, patch: { leftCollapsed: true } }, '重放以冲突回包的最新 revision 1 为基准');
  } finally { be.dispose(); }
});

test('探针时序：隐藏式外部写推高 revision → 首写冲突 → 按最新快照重放一次落盘（leftCollapsed 落盘）', async () => {
  const be = makeRealBackend();
  try {
    const view = await H.boot(be.tools);
    await flush();   /* 页面已读 rev0；隐藏式外部写推高磁盘（页面 Store 不知道） */
    assert.ok(be.prefs.write({ sidebarVisible: true, expectedRevision: 0, confirmed: true }).ok, '前置：外部写成功，磁盘 rev1 side=true');
    view.click('#zc-pane-collapse');   /* 首写 expected0 → 必冲突 */
    view.advance(300);
    await flush();
    assert.deepEqual(be.disk(), { sidebarVisible: true, revision: 2, leftCollapsed: true, keepUnknown: { a: 1 } }, '重放后落盘：外部写的 side=true 存活、折叠值 left=true 落盘（旧版这里 side 被覆盖回 false 或折叠不落盘）');
    view.click('#zc-pane-collapse');   /* 第二笔不再冲突：直接成功 */
    view.advance(300);
    await flush();
    assert.deepEqual(be.disk(), { sidebarVisible: true, revision: 3, leftCollapsed: false, keepUnknown: { a: 1 } }, '第二笔展开照常落盘');
    const listCalls = writeCalls(view).filter((c) => c.input.patch && c.input.patch.leftCollapsed !== undefined);
    assert.deepEqual(listCalls.map((c) => c.input.expectedRevision), [0, 1, 2], 'revision 轨迹：首写 0（冲突）→ 重放 1 → 第二笔 2，重放恰一次');
  } finally { be.dispose(); }
});

/* ======================================================================
 * 重放规则：至多一次；同字段新意图优先、旧意图丢弃
 * ====================================================================== */
test('重放至多一次：连续冲突只重放一笔就停，不再无限重试（列表侧，零提示）', async () => {
  let srvRev = 2;
  const view = await H.boot({
    community_list: LIST_OK,
    community_ready: { ok: true },
    community_preferences: { ok: true, preferences: { sidebarVisible: false, revision: 0, leftCollapsed: false } },
    community_settings: () => {
      srvRev += 1;
      return { ok: false, error: 'conflict', current: { sidebarVisible: true, revision: srvRev, leftCollapsed: false } };
    },
  });
  view.click('#zc-pane-collapse');
  view.advance(300);
  await flush();
  assert.equal(writeCalls(view).length, 2, '首写＋重放恰两笔，第二笔冲突后不再重放');
  view.advance(2000);
  await flush();
  assert.equal(writeCalls(view).length, 2, '等待后仍只有两笔（无无限重试）');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '以 current 校准：折叠随服务端事实回正');
  assert.equal(view.el('zc-toast').hidden, true, '列表链静默零提示');
});

test('重放至多一次（导航侧）：校准后已是目标值不重放；再切换冲突重放一笔后停', async () => {
  const view = await H.boot({
    community_list: LIST_OK,
    community_ready: { ok: true },
    community_preferences: { ok: true, preferences: { sidebarVisible: false, revision: 0, leftCollapsed: false } },
    community_settings: { ok: false, error: 'conflict', current: { sidebarVisible: true, revision: 3, leftCollapsed: false } },
  });
  view.click('#zc-nav-switch');   /* 想开：current side=true 已是目标值 → 校准即同步，不重放 */
  await flush();
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', 'current 已是目标值：视为已同步');
  assert.equal(writeCalls(view).length, 1, '不重放');
  view.click('#zc-nav-switch');   /* 再切换想关：冲突 → 重放一笔 → 再冲突 → 停 */
  await flush();
  assert.equal(writeCalls(view).length, 3, '首写＋重放恰一笔，共三笔（第二笔冲突不再重放）');
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '重放再冲突仍以 current 为准');
  assert.equal(view.el('zc-toast').hidden, false, '重放终败给出冲突提示');
  assert.ok(view.el('zc-toast').textContent.includes('设置已在别处更新，已同步'));
  view.click('#zc-nav-switch');   /* 下次点击用最新基准 */
  await flush();
  const last = writeCalls(view)[writeCalls(view).length - 1];
  assert.equal(last.input.expectedRevision, 3, '重放回包的 current 校准了下一笔基准');
  assert.deepEqual(last.input, { expectedRevision: 3, confirmed: true, patch: { sidebarVisible: false } }, '导航写仍是 patch 形态');
});

test('同字段新意图优先：在途首写的冲突回包到达前用户已改主意 → 旧意图丢弃、不重放旧值', async () => {
  let hang = null;
  const view = await H.boot({
    community_list: LIST_OK,
    community_ready: { ok: true },
    community_preferences: { ok: true, preferences: { sidebarVisible: true, revision: 5, leftCollapsed: false } },
    community_settings: (input) => {
      if (input.patch && input.patch.leftCollapsed !== undefined) { hang = hangTool(); return hang; }
      return { ok: true, revision: input.expectedRevision + 1, sidebarVisible: true, leftCollapsed: false };
    },
  });
  view.click('#zc-pane-collapse');   /* 意图 true */
  view.advance(300);
  await flush();
  const w1 = hang;   /* 首写（true）在途 */
  assert.ok(w1, '前置：首写在途');
  view.click('#zc-pane-collapse');   /* 新意图 false（调度即新意图） */
  view.advance(300);
  await flush();
  const w2 = hang;   /* 新意图的写（false）也在途 */
  assert.ok(w2 && w2 !== w1, '前置：新意图的写也在途');
  w1.resolve({ ok: false, error: 'conflict', current: { sidebarVisible: true, revision: 6, leftCollapsed: false } });
  await flush();
  assert.equal(writeCalls(view).length, 2, '旧意图（true）的冲突不触发重放——新意图（false）已接管该字段');
  w2.resolve({ ok: false, error: 'conflict', current: { sidebarVisible: true, revision: 7, leftCollapsed: false } });
  await flush();
  assert.equal(writeCalls(view).length, 2, '新意图（false）冲突：校准后已是目标值 false → 同步即止，不重放');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '终态展开（用户最新意图）');
  assert.equal(view.el('zc-toast').hidden, true, '列表链全程静默');
});

/* ======================================================================
 * FIX-002 交接风险②③
 * ====================================================================== */
test('风险②：列表成功回包推进无关字段后导航写失败——乐观 side 仍被可靠回滚（不被 tick 连累滞留）', async () => {
  let hang = null;
  const view = await H.boot({
    community_list: LIST_OK,
    community_ready: { ok: true },
    community_preferences: { ok: true, preferences: { sidebarVisible: false, revision: 0, leftCollapsed: false } },
    community_settings: (input) => {
      if (input.patch && input.patch.leftCollapsed !== undefined) return { ok: true, revision: 1, sidebarVisible: false, leftCollapsed: true };
      hang = hangTool();   /* 导航写在途 */
      return hang;
    },
  });
  view.click('#zc-pane-collapse');
  view.advance(300);
  await flush();   /* 列表写成功：rev1 left=true（导航尚未发起） */
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '前置：折叠已落账');
  view.click('#zc-nav-switch');   /* 乐观 side=true，写在途 */
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '前置：乐观开启');
  hang.resolve({ ok: false, error: 'network' });
  await flush();
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'false', '关键：无关字段的 Store 变化不连累回滚，乐观 side 被可靠清掉（风险②不再滞留）');
  assert.ok(view.el('zc-toast').textContent.includes('导航开关保存失败'), '失败提示照常');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '已成功的 left=true 不被回滚波及');
});

test('风险②补：在途期间被意图挡下的服务端事实作回滚目标——失败不把服务端值拖回切换前', async () => {
  let hang = null;
  const view = await H.boot({
    community_list: LIST_OK,
    community_ready: { ok: true },
    community_preferences: { ok: true, preferences: { sidebarVisible: false, revision: 0, leftCollapsed: false } },
    community_settings: (input) => {
      if (input.patch && input.patch.leftCollapsed !== undefined) {
        return { ok: false, error: 'conflict', current: { sidebarVisible: true, revision: 4, leftCollapsed: false } };
      }
      hang = hangTool();
      return hang;
    },
  });
  view.click('#zc-nav-switch');   /* 导航先发：乐观 side=true，在途 */
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '前置：乐观开启');
  view.click('#zc-pane-collapse');
  view.advance(300);
  await flush();   /* 列表写冲突：current side=true rev4——side 有在途意图，校准被挡下（风险③），事实暂存 */
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '风险③：他方回包不回正在途乐观 side');
  hang.resolve({ ok: false, error: 'network' });
  await flush();
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '失败回滚落到暂存的服务端事实 true（不拖回切换前 false）');
  assert.ok(view.el('zc-toast').textContent.includes('导航开关保存失败'), '失败提示照常');
  view.click('#zc-nav-switch');   /* 再切换以最新事实为基准 */
  await flush();
  const last = writeCalls(view)[writeCalls(view).length - 1];
  assert.equal(last.input.expectedRevision, 4, '下一笔写基准取暂存事实的 revision');
  assert.deepEqual(last.input, { expectedRevision: 4, confirmed: true, patch: { sidebarVisible: false } }, '想关：patch side=false');
});

test('风险③：导航成功回包（全字段）不回正在途乐观折叠——有在途意图的字段跳过校准，写结算后收敛', async () => {
  let listHang = null;
  const view = await H.boot({
    community_list: LIST_OK,
    community_ready: { ok: true },
    community_preferences: { ok: true, preferences: { sidebarVisible: false, revision: 0, leftCollapsed: false } },
    community_settings: (input) => {
      if (input.patch && input.patch.leftCollapsed !== undefined) { listHang = hangTool(); return listHang; }
      return { ok: true, revision: 9, sidebarVisible: true, leftCollapsed: false };   /* 导航成功回包带服务端旧 left=false */
    },
  });
  view.click('#zc-pane-collapse');   /* 折叠（乐观 true，去抖在途窗口） */
  view.click('#zc-nav-switch');      /* 导航写在列表写之前发出并立即成功 */
  view.advance(300);
  await flush();
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '导航开成功');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '关键：成功回包的 left=false 不回正在途乐观折叠（风险③）');
  listHang.resolve({ ok: false, error: 'conflict', current: { sidebarVisible: true, revision: 10, leftCollapsed: false } });
  await flush();
  assert.ok(listHang, '前置：冲突校准后重放已发出（挂在桩上）');
  listHang.resolve({ ok: true, revision: 11, sidebarVisible: true, leftCollapsed: true });   /* 重放成功 */
  await flush();
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '列表冲突校准后重放折叠意图并成功，终态收起');
  const listCalls = writeCalls(view).filter((c) => c.input.patch && c.input.patch.leftCollapsed !== undefined);
  assert.deepEqual(listCalls.map((c) => c.input.expectedRevision), [0, 10], '列表写轨迹：首写 rev0 冲突 → 重放 rev10 成功');
});

/* ======================================================================
 * 磁盘与重载（不允许只改 UI）
 * ====================================================================== */
test('重载一致：新开 Store 读磁盘与序列终态一致；后续写以磁盘 revision 为基准', async () => {
  const be = makeRealBackend();
  try {
    const view = await H.boot(be.tools);
    view.click('#zc-nav-switch');
    await flush();
    view.click('#zc-pane-collapse');
    view.advance(300);
    await flush();
    assert.deepEqual(be.disk(), { sidebarVisible: true, revision: 2, leftCollapsed: true, keepUnknown: { a: 1 } }, '前置：序列终态已落盘');
    const reloaded = await H.boot(be.tools);   /* 模拟重载：全新页面/Store 读同一磁盘 */
    await flush();
    assert.ok(reloaded.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '重载后导航开关回放磁盘值');
    assert.equal(reloaded.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '重载后折叠回放磁盘值');
    reloaded.click('#zc-nav-switch');   /* 重载后首写必须以磁盘 revision 2 为基准 */
    await flush();
    const calls = writeCalls(reloaded);
    assert.deepEqual(calls[calls.length - 1].input, { expectedRevision: 2, confirmed: true, patch: { sidebarVisible: false } }, '重载后首写基准＝磁盘 revision');
    assert.equal(be.prefs.read().revision, 3, '磁盘 revision 推进到 3');
  } finally { be.dispose(); }
});
