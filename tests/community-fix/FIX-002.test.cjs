'use strict';
/* tests/community-fix/FIX-002.test.cjs —— 统一偏好快照 Store（FIX-002）回归。
 * 页面侧单一 Store（30-state.js 的 zcPrefs*）管理 revision／sidebarVisible／leftCollapsed，
 * 导航开关（53）与列表折叠（54）两个写者的全部成功／冲突回包走同一 reducer：
 * · 两组件同时订阅：一次偏好回包两处 UI 一起更新；
 * · 乱序回包：revision 低于当前的回包一律拒绝（不降版本、不回退字段、零提示）；
 * · 冲突回包以服务端 current 全字段校准（不再只校准 revision）；
 * · FIX-001 序列一回归：导航先开、列表去抖写后发——列表写以 Store 新鲜 sidebarVisible 过
 *   CAS，成功回包不再把导航字段整对象覆盖回旧值；
 * · 写失败回滚只动自己字段，不覆盖另一写者已成功的字段；期间已被其他回包校准则跳过回滚；
 * · 折叠写全入口走 Store：59 展开钮（ZC.list.setCollapsed）也乐观进 Store，写失败静默后
 *   订阅回放不得按旧折叠值把刚展开的面板重新折起；
 * · 卸载清订阅：组件卸载后 Store 再变更／迟到回包都不触发其渲染路径。
 * 夹具复用 tests/helpers/community-view-harness.cjs（内存拼接分片＋假时钟＋可编程桥）；
 * 桥完全 mock（community_settings 桩与扩展侧 community-preferences.cjs 同口径的最小 CAS
 * 语义），不读也不写 plugins/ 产物。 */

const assert = require('node:assert/strict');
const H = require('../helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf } = H;

/* 就绪相位的列表回包（#zc-pane-collapse 只在 ready 相位渲染）：条目形状照 48-filters 消费面 */
const ITEM = { number: 1, title: 'demo', state: 'open', user: 'alice', labels: [], comments: 0, kind: 'issue', status: 'open', merged: null, pull_request: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', draft: false };
const LIST_OK = { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0, items: [ITEM] };

const readPrefs = (sidebarVisible, revision, leftCollapsed) => ({
  ok: true,
  preferences: { sidebarVisible, revision, leftCollapsed },
});

/* 与扩展侧 community-preferences.cjs 同口径的最小 CAS 服务端桩：
 * expectedRevision 不符回 conflict＋current（服务端当前全字段）；成功推进 revision 并按
 * 写入字段落账（未携带字段保持原值）。FIX-004 起页面写走契约 §5.2 的 patch 形态
 * {expectedRevision, confirmed, patch:{...}}——按 patch 内 boolean 字段采纳；旧顶层字段
 * 分支保留＝兼容旧形态载荷。 */
function makeServer(state) {
  const cur = Object.assign({ sidebarVisible: false, revision: 0, leftCollapsed: false }, state);
  const server = (input) => {
    if (input.expectedRevision !== cur.revision) {
      return {
        ok: false,
        error: 'conflict',
        current: { sidebarVisible: cur.sidebarVisible, revision: cur.revision, leftCollapsed: cur.leftCollapsed },
      };
    }
    cur.revision += 1;
    const patch = input.patch || {};
    if (typeof input.sidebarVisible === 'boolean') cur.sidebarVisible = input.sidebarVisible;
    if (typeof input.leftCollapsed === 'boolean') cur.leftCollapsed = input.leftCollapsed;
    if (typeof patch.sidebarVisible === 'boolean') cur.sidebarVisible = patch.sidebarVisible;
    if (typeof patch.leftCollapsed === 'boolean') cur.leftCollapsed = patch.leftCollapsed;
    return { ok: true, revision: cur.revision, sidebarVisible: cur.sidebarVisible, leftCollapsed: cur.leftCollapsed };
  };
  return server;
}

const BOOT = (community_preferences, community_settings) => ({
  community_list: LIST_OK,
  community_ready: { ok: true },
  community_preferences,
  community_settings,
});

/* 导航写与列表写按载荷区分（FIX-004 patch 形态）：导航 payload 含 patch:{sidebarVisible}，
 * 列表 payload 含 patch:{leftCollapsed}。 */

test('共同订阅：一次偏好回包同时刷新导航开关与列表折叠（单一 Store）', async () => {
  const view = await H.boot(BOOT(readPrefs(false, 0, false), makeServer()));
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'false', '前置：开关读自偏好 false');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '前置：折叠读自偏好展开');
  view.tool('community_preferences', readPrefs(true, 5, true));   /* 外部（其他窗口）已改 */
  view.click('#zc-settings-btn');   /* 打开设置浮层触发导航重读（页面侧唯一读触发点） */
  await flush();
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '导航开关随新回包翻真');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '同一份回包经 Store 同步列表折叠（两个订阅者一起更新）');
});

test('乱序回包：冲突 current（更高 revision）先落，迟到的低版本成功回包被拒——revision 不降、字段不回退、零提示', async () => {
  let nav = null;
  let list = null;
  const settings = (input) => {
    if (input.patch && input.patch.sidebarVisible !== undefined) { nav = hangTool(); return nav; }   /* 导航写挂起（FIX-004 patch 形态） */
    list = hangTool();   /* 列表写挂起 */
    return list;
  };
  const view = await H.boot(BOOT(readPrefs(false, 0, false), settings));
  view.click('#zc-nav-switch');      /* 导航写 W-nav（expected 0；乐观 side=true） */
  view.click('#zc-pane-collapse');   /* 列表折叠（乐观 left=true） */
  view.advance(300);                 /* 去抖到点，W-list（expected 0）发出 */
  await flush();
  assert.ok(nav && list, '前置：两笔写在途');
  /* 别的窗口先写了两版（rev1、rev2 side=false）；W-list 预期 0 → 冲突，current=rev2 全字段。
     FIX-004 风险③：side 有导航在途意图 → 校准跳过 side（服务端事实暂存 held），left/revision
     照常校准，随后按最新快照重放折叠意图（重放挂在桩上）。 */
  list.resolve({ ok: false, error: 'conflict', current: { sidebarVisible: false, revision: 2, leftCollapsed: false } });
  await flush();
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '风险③：side 有在途意图，冲突 current 不回正乐观 sidebarVisible（leftCollapsed 与 revision 照常校准）');
  /* W-nav 的成功回包迟到且只推进到 rev1（乱序／重复回包）：低于当前 rev2 必须整体拒绝；
     被拒后经 held 收敛回服务端事实 false（零提示） */
  nav.resolve({ ok: true, revision: 1, sidebarVisible: true });
  await flush();
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'false', '低版本成功回包不回退 sidebarVisible（经 held 收敛回服务端事实）');
  assert.equal(view.el('zc-toast').hidden, true, '被拒回包零提示零副作用');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, 'leftCollapsed 保持 current 校准值');
  view.click('#zc-nav-switch');      /* 再切换：CAS 基准必须是 rev2 而不是被拖回去的 1 */
  await flush();
  const calls = callsOf(view, 'community_settings');
  assert.deepEqual(calls[calls.length - 1].input, { expectedRevision: 2, confirmed: true, patch: { sidebarVisible: true } }, 'revision 停在 2，旧回包没有降版本（FIX-004 patch 形态）');
});

test('FIX-001 序列一回归：导航先开、列表去抖写后发——列表写冲突后按最新快照自动重放（FIX-004：只发 patch:{leftCollapsed}，不再整对象回写覆盖导航字段）', async () => {
  const server = makeServer({ sidebarVisible: false, revision: 0, leftCollapsed: false });
  let listHang = null;
  let listInput = null;
  const settings = (input) => {
    if (input.patch && input.patch.leftCollapsed !== undefined && listHang === null) {
      listInput = input;
      listHang = hangTool();   /* 第一笔列表写挂起，制造「导航写先落账」的交错 */
      return listHang;
    }
    return server(input);
  };
  const view = await H.boot(BOOT(readPrefs(false, 0, false), settings));
  view.click('#zc-pane-collapse');   /* 折叠（去抖 300ms） */
  view.advance(300);                 /* W-list 发出（expected 0），挂起 */
  view.click('#zc-nav-switch');      /* 导航开（expected 0）→ 服务端成功 rev1 side=true */
  await flush();
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '前置：导航开成功');
  /* 服务端按真实 CAS 语义回包：W-list 预期 0 已过期 → conflict＋current（rev1 全字段）
     → 校准后按最新快照自动重放恰一次（FIX-004；取代旧口径「冲突只校准、需用户再点一次重写」） */
  listHang.resolve(server(listInput));
  await flush();
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '冲突校准后导航字段保持服务端事实');
  const writes = callsOf(view, 'community_settings').filter((c) => c.input.patch && c.input.patch.leftCollapsed !== undefined);
  assert.equal(writes.length, 2, '首写＋冲突重放恰两笔（重放取代旧口径的用户再点）');
  assert.deepEqual(
    writes[1].input,
    { expectedRevision: 1, confirmed: true, patch: { leftCollapsed: true } },
    '重放以冲突校准后的新鲜 revision 为基准、只声明 leftCollapsed（基线缺陷：sidebarVisible:false 整对象回写）'
  );
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '列表写成功回包不再把导航字段覆盖回旧值');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '折叠经重放照常生效');
});

test('写失败回滚：只回滚自己字段不覆盖另一写者已成功字段；期间已被其他回包校准则跳过回滚', async () => {
  /* 场景 A：list 写已成功（rev1 left=true），nav 写失败 → 只回滚 side，left 不动 */
  const serverA = makeServer({ sidebarVisible: false, revision: 0, leftCollapsed: false });
  let hang = null;
  const settingsA = (input) => {
    if (input.patch && input.patch.sidebarVisible !== undefined) { hang = hangTool(); return hang; }   /* 场景内唯一一笔导航写，挂起（FIX-004 patch 形态） */
    return serverA(input);
  };
  const view = await H.boot(BOOT(readPrefs(false, 0, false), settingsA));
  view.click('#zc-pane-collapse');
  view.advance(300);
  await flush();   /* W-list 成功 rev1 left=true */
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '前置：列表折叠已成功落账');
  view.click('#zc-nav-switch');   /* W-nav expected1 挂起；乐观 side=true */
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '前置：乐观更新生效');
  hang.resolve({ ok: false, error: 'network' });
  await flush();
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'false', '失败回滚 side 到切换前');
  assert.ok(view.el('zc-toast').textContent.includes('导航开关保存失败'), '失败提示照常');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '另一写者已成功的 leftCollapsed 不被回滚波及');

  /* 场景 B：nav 在途期间列表冲突 current 到达——side 被风险③挡下（服务端事实 true 暂存
     held），失败回滚落到暂存事实（不拖回切换前 false） */
  let hang2 = null;
  const settingsB = (input) => {
    if (input.patch && input.patch.sidebarVisible !== undefined) { hang2 = hangTool(); return hang2; }   /* 导航写恒挂起（FIX-004 patch 形态） */
    /* 别的窗口已把 side 打开到 rev1：列表写 expected0 → 冲突；重放 expected1 → 再冲突（桩恒冲突）即停 */
    return { ok: false, error: 'conflict', current: { sidebarVisible: true, revision: 1, leftCollapsed: false } };
  };
  const view2 = await H.boot(BOOT(readPrefs(false, 0, false), settingsB));
  view2.click('#zc-nav-switch');   /* W-nav expected0 挂起；乐观 side=true */
  assert.ok(view2.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '前置：乐观更新生效');
  view2.click('#zc-pane-collapse');
  view2.advance(300);
  await flush();   /* W-list 冲突：current side=true rev1——side 有在途意图被风险③挡下（暂存 held），重放再冲突即停 */
  assert.ok(view2.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '校准后开关仍 true（服务端事实）');
  hang2.resolve({ ok: false, error: 'network' });
  await flush();
  assert.ok(view2.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '失败回滚落到暂存的服务端事实 true（不被拖回切换前 false）');
  assert.ok(view2.el('zc-toast').textContent.includes('导航开关保存失败'), '失败提示照常');
});

/* 返工轮补（复核风险①）：59 详情展开钮经 ZC.list.setCollapsed 走同一持久化链——该入口
 * 也必须乐观进 Store（zcPrefsPatch），否则展开写静默失败后 Store 仍停旧折叠值，任何其它
 * Store 变更触发订阅回放时会把刚展开的面板按旧值重新折起。 */
const DETAIL_TOPIC = { number: 7, title: 'd7', state: 'open', kind: 'issue', status: 'open', draft: false, author: 'alice', authorAvatar: null, authorAssociation: 'OWNER', labelColors: {}, labels: [], body: 'b', bodyTruncated: false, bodyLength: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', closedAt: null, commentsCount: 0, locked: false, pull: null };
const DETAIL_OK = { ok: true, status: 200, topic: DETAIL_TOPIC, links: { original: 'https://example.com/issues/7', commentsAnchor: 'https://example.com/issues/7#comments' } };
const COMMENTS_EMPTY = { ok: true, issue: 7, items: [], page: 1, perPage: 100, hasNext: false, totalPages: null, review: null, deduped: 0, truncated: false };
const REACTIONS_EMPTY = { ok: true, items: [] };

test('展开钮写失败不回放旧折叠值：setCollapsed 乐观进 Store，静默失败后订阅回放不把面板重新折起', async () => {
  const server = makeServer({ sidebarVisible: true, revision: 0, leftCollapsed: true });
  let listWrite = null;
  let navWrite = null;
  const settings = (input) => {
    if (input.patch && input.patch.leftCollapsed !== undefined) { listWrite = hangTool(); return listWrite; }   /* FIX-004 patch 形态 */
    navWrite = hangTool();
    return navWrite;
  };
  const view = await H.boot(Object.assign(BOOT(readPrefs(true, 0, true), settings), {
    community_detail: DETAIL_OK,
    community_comments: COMMENTS_EMPTY,
    community_reaction_list: REACTIONS_EMPTY,
  }));
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '前置：偏好读回折叠态');
  view.zc.select(7);   /* 打开详情：59 的展开钮进场 */
  await flush();
  const expand = view.q('.zc-expand-left-btn');
  assert.ok(expand !== null, '前置：展开钮在场');
  view.click(expand);   /* 59 展开钮 → ZC.list.setCollapsed(false) */
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '展开立即生效');
  view.advance(300);   /* 去抖到点，展开写发出 */
  await flush();
  const writes = callsOf(view, 'community_settings').filter((c) => c.input.patch && c.input.patch.leftCollapsed !== undefined);
  assert.deepEqual(writes[0].input, { expectedRevision: 0, confirmed: true, patch: { leftCollapsed: false } }, '展开写只声明 leftCollapsed、以 Store 现值为基准（59 展开钮入口走同一持久化链）');
  listWrite.resolve({ ok: false, error: 'network' });   /* 展开写静默失败：不提示、不回滚内存态 */
  await flush();
  assert.equal(view.el('zc-toast').hidden, true, '列表写失败静默（零提示）');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '静默失败后展开保持');
  view.click('#zc-nav-switch');   /* 另一写者制造 Store 变更（导航写随后失败回滚） */
  await flush();
  navWrite.resolve({ ok: false, error: 'network' });
  await flush();
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '关键：写失败后 Store 回放不得按旧折叠值把刚展开的面板重新折起');
});

test('卸载清订阅：组件卸载后 Store 再变更／迟到回包都不触发其渲染路径', async () => {
  /* 场景 1：list 卸载后 nav 写成功推进 Store——卸载组件的折叠渲染不得被订阅泄漏复活 */
  const server = makeServer({ sidebarVisible: false, revision: 0, leftCollapsed: false });
  const view = await H.boot(BOOT(readPrefs(false, 0, false), server));
  view.click('#zc-pane-collapse');
  view.advance(300);
  await flush();   /* left=true rev1，折叠属性在场 */
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '前置：折叠生效');
  const listEntry = view.zc.modules.find((m) => m.name === 'list');
  listEntry.module.unmount();   /* 卸载清订阅（unmount 同时复位折叠属性） */
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '前置：卸载复位折叠属性');
  view.click('#zc-nav-switch');   /* nav toggle：expected1 → 成功 rev2 side=true（Store 变更） */
  await flush();
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '在册组件照常渲染');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, 'list 已卸载：Store 变更不再触发其渲染（订阅已清）');

  /* 场景 2：list 卸载后迟到的冲突回包（current 带 leftCollapsed:true）也不得触发其渲染 */
  let hang2 = null;
  const settings2 = (input) => { hang2 = hangTool(); return hang2; };
  const view2 = await H.boot(BOOT(readPrefs(false, 0, false), settings2));
  view2.click('#zc-pane-collapse');
  view2.advance(300);
  await flush();   /* W-list 挂起 */
  const listEntry2 = view2.zc.modules.find((m) => m.name === 'list');
  listEntry2.module.unmount();
  assert.equal(view2.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '前置：卸载复位折叠属性');
  hang2.resolve({ ok: false, error: 'conflict', current: { sidebarVisible: true, revision: 4, leftCollapsed: true } });
  await flush();
  assert.equal(view2.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '卸载后迟到的冲突回包不触发折叠渲染');
});
