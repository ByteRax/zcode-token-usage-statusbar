'use strict';
/* tests/community-view-singleton.test.cjs —— T014 视图单例（specs/community.md §4；契约 §3.4/§4）。
 * 被测链：假宿主 views（模拟 T004 §3 的宿主单例语义）→ extension-community.cjs 的
 * onDidOpen／onDidClose 登记与状态资源 → src/community-view/ 页面实例的保活／重开。
 * 假宿主语义（evidence/T004 §3 宿主事实）：tab id 固定 extension-view:<全局viewId>，同 id 已有
 * 活标签只聚焦（新建与聚焦各记一次 focus）、不重建实例、不再触发 onDidOpen；关标签 → dispose →
 * onDidClose；再开全新实例；视图未注册 → not-declared；无监听窗 → host-unavailable。
 * 打开请求的消费端（谁去调 ctx.views.open("community","app")）属 T019/T020，尚未实现：
 * 这里由假宿主直接驱动，只验证「宿主单例语义＋挂载登记＋页面保活／重开」这一段。
 * 断言写法遵守仓库约定（docs/rules/tests.md 12）：DOM 查询只做存在性／恒等（assert.ok(a === b)），
 * 不把 DOM 查询结果直接当 assert.equal 的实际值（CV-70）；等异步效果用 flush，不固定 sleep。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, callsOf } = H;

const PLUGIN = path.resolve(__dirname, '..', 'plugins', 'zcode-token-usage-statusbar');
const { createCommunityMount } = require(path.join(PLUGIN, 'extension-community.cjs'));

const PAGE_TOOLS = { community_list: { ok: true, items: [] }, community_ready: { ok: true } };

/* ---------- 假宿主 views：按 T004 §3 的宿主单例语义模拟 ----------
 * tab 检查在任何 await 之前同步完成：同 tick 并发 open 也按「首个建标签、其余聚焦」结算。
 * onDidClose 的逐监听 try/catch 是对宿主交付事件的健壮性建模（真实交付行为归 T067 实测）。 */
function makeFakeHost() {
  const defs = new Map();
  const tabs = new Map();
  const state = {
    opens: [],            // 每次 open 的原始参数 { id, scope }
    openArgc: [],         // 每次 open 的实参个数（钉「恰 (id, scope) 两个」）
    focusCount: 0,
    didOpenCalls: 0,
    instances: [],
    registrations: [],
    disposeCount: 0,
    hostDown: false,      // 模拟「无监听窗」→ host-unavailable
  };
  const host = {
    state,
    onTabCreate: null,    // 有页面接线的环境用：新建标签时装载页面
    onTabClose: null,     // 关标签后丢弃页面（实例随标签销毁）
    tabCount() { let n = 0; for (const t of tabs.values()) { if (t.alive) n += 1; } return n; },
    aliveTab(id) { const t = tabs.get(id); return t && t.alive ? t : null; },
    register(id, def) {
      state.registrations.push({ id, def });
      defs.set(id, def);
      return { dispose() { state.disposeCount += 1; defs.delete(id); } };
    },
    async open(id, scope) {
      state.opens.push({ id, scope });
      state.openArgc.push(arguments.length);
      const def = defs.get(id);
      if (!def) { const e = new Error('view not declared: ' + id); e.code = 'not-declared'; throw e; }
      if (state.hostDown) { const e = new Error('no listening window'); e.code = 'host-unavailable'; throw e; }
      const existing = tabs.get(id);
      if (existing && existing.alive) {
        state.focusCount += 1;
        return existing;   // 只聚焦：不建实例、不再触发 onDidOpen
      }
      const closeListeners = [];
      const instance = {
        instanceId: 'inst-' + (state.instances.length + 1),
        viewId: id,
        scope,
        onDidClose(fn) { if (typeof fn === 'function') closeListeners.push(fn); },
        notify() {},
      };
      const tab = { id, instance, alive: true, closeListeners };
      tabs.set(id, tab);
      state.instances.push(instance);
      state.didOpenCalls += 1;
      def.onDidOpen(instance);   // 挂载模块的 onDidOpen 自身吞错，这里不额外兜
      state.focusCount += 1;     // 新建标签同样落在焦点上
      if (host.onTabCreate) await host.onTabCreate(tab);
      return tab;
    },
    closeTab(id) {
      const tab = tabs.get(id);
      if (!tab || !tab.alive) return false;
      tab.alive = false;
      for (const fn of tab.closeListeners) {
        try { fn(); } catch (e) { void e; }   // 单监听异常不阻断其余监听
      }
      if (host.onTabClose) host.onTabClose(tab);
      return true;
    },
  };
  return host;
}

/* mount 的 onDidClose 监听登记在 instance.closeListeners 上，closeTab 据此回调。
 * 为了让假宿主能取到监听表，instance 上暴露 closeListeners（真实宿主内部等价物）。 */

/* ---------- 有页面接线的环境：宿主单例 × 挂载登记 × 页面装载 一链到底 ---------- */
async function makeWired() {
  const host = makeFakeHost();
  const mount = createCommunityMount({ views: host }, {});
  await mount.activate();
  const env = { host, mount, def: host.state.registrations[0].def, pages: [] };
  host.onTabCreate = async (tab) => {
    const instance = tab.instance;
    const def = env.def;
    const page = await H.boot({
      community_list: PAGE_TOOLS.community_list,
      /* 页面的 ready 调用走挂载模块的真工具：实例上下文 = 宿主实例 */
      community_ready: (input) => def.tools.community_ready.run(input, { view: instance }),
    });
    tab.page = page;
    env.pages.push(page);
  };
  host.onTabClose = (tab) => { tab.page = null; };
  return env;
}

function stateResource(def) {
  const uri = Object.keys(def.resources)[0];
  return async () => JSON.parse(await def.resources[uri].read());
}

/* ======================================================================
 * 宿主单例语义 × 挂载登记
 * ====================================================================== */
test('连续打开十次：标签恒 1、onDidOpen 恰 1 次、聚焦记录 10 次、openViews 为 1', async () => {
  const host = makeFakeHost();
  const mount = createCommunityMount({ views: host }, {});
  await mount.activate();
  for (let i = 0; i < 10; i += 1) await host.open('community', 'app');
  assert.equal(host.tabCount(), 1, '同视图重复打开复用同一标签');
  assert.equal(host.state.didOpenCalls, 1, '只有首次打开触发 onDidOpen');
  assert.equal(host.state.instances.length, 1);
  assert.equal(host.state.focusCount, 10, '每次打开（含新建）都落在焦点上');
  assert.equal(host.state.opens.length, 10);
  assert.equal(mount.status().openViews, 1);
  assert.equal(mount.status().state, 'active');
  const snapshot = await stateResource(host.state.registrations[0].def)();
  assert.equal(snapshot.openViews, 1, '状态资源与登记表一致');
});

test('十次 open 的参数恰为 ("community","app")：两个实参、scope 恒 app、不带 sessionId 或其它输入', async () => {
  const host = makeFakeHost();
  const mount = createCommunityMount({ views: host }, {});
  await mount.activate();
  for (let i = 0; i < 10; i += 1) await host.open('community', 'app');
  for (const rec of host.state.opens) {
    assert.deepEqual(Object.keys(rec).sort(), ['id', 'scope']);
    assert.equal(rec.id, 'community');
    assert.equal(rec.scope, 'app');
  }
  for (const argc of host.state.openArgc) assert.equal(argc, 2, '打开只传 id 与 scope 两个实参');
  assert.equal(JSON.stringify(host.state.opens).includes('sessionId'), false);
  assert.equal(mount.status().openViews, 1);
});

test('关闭标签后再开：onDidClose 触发→openViews 0；再开是新实例、onDidOpen 第二次、openViews 1', async () => {
  const host = makeFakeHost();
  const mount = createCommunityMount({ views: host }, {});
  await mount.activate();
  await host.open('community', 'app');
  const first = host.state.instances[0];
  assert.equal(mount.status().openViews, 1);
  assert.equal(host.closeTab('community'), true);
  assert.equal(mount.status().openViews, 0, '关闭实例从登记表移除');
  assert.equal(host.tabCount(), 0);
  assert.equal(host.closeTab('community'), false, '重复关闭已关标签是 no-op');
  await host.open('community', 'app');
  const second = host.state.instances[1];
  assert.ok(second !== first, '再开拿到全新实例');
  assert.equal(host.state.didOpenCalls, 2, '每次新开都触发 onDidOpen');
  assert.equal(host.state.instances.length, 2);
  assert.equal(host.state.focusCount, 2);
  assert.equal(mount.status().openViews, 1);
});

test('ready 登记只对活实例生效：旧实例 close 后不再计入 openViews，状态资源口径一致', async () => {
  const host = makeFakeHost();
  const mount = createCommunityMount({ views: host }, {});
  await mount.activate();
  const def = host.state.registrations[0].def;
  const read = stateResource(def);
  const ready = def.tools.community_ready;
  const v1 = { onDidClose(fn) { this.close = fn; } };
  def.onDidOpen(v1);
  assert.deepEqual(await ready.run({ ready: true }, { view: v1 }), { ok: true, ready: true, viewId: 'community' });
  assert.equal((await read()).openViews, 1);
  v1.close();
  assert.equal((await read()).openViews, 0, '关闭后状态资源不再计入旧实例');
  assert.deepEqual(await ready.run({ ready: true }, { view: v1 }), { ok: true, ready: true, viewId: 'community' },
    '对已关实例的迟到 ready 仍回 ok（不抛）');
  assert.equal((await read()).openViews, 0, '迟到 ready 不得复活 openViews 计数');
  const v2 = { onDidClose(fn) { this.close = fn; } };
  def.onDidOpen(v2);
  await ready.run({ ready: true }, { view: v2 });
  assert.equal((await read()).openViews, 1, '只有新实例计入');
  v2.close();
  assert.equal((await read()).openViews, 0);
  assert.equal(mount.status().openViews, 0);
});

test('假宿主 open 抛 host-unavailable：mount 不崩、openViews 不增、状态资源可读', async () => {
  const host = makeFakeHost();
  const mount = createCommunityMount({ views: host }, {});
  await mount.activate();
  host.state.hostDown = true;
  await assert.rejects(host.open('community', 'app'), (e) => e.code === 'host-unavailable');
  assert.equal(mount.status().state, 'active', '打开失败不禁用挂载模块');
  assert.equal(mount.status().openViews, 0);
  assert.equal(host.state.didOpenCalls, 0);
  assert.equal(host.state.instances.length, 0);
  assert.equal(host.tabCount(), 0);
  const snapshot = await stateResource(host.state.registrations[0].def)();
  assert.equal(snapshot.openViews, 0);
  assert.equal(typeof snapshot.ts, 'number');
});

test('Disposable dispose（扩展停用）后再 open：宿主按 not-declared 拒绝，mount inactive、不抛', async () => {
  const host = makeFakeHost();
  const mount = createCommunityMount({ views: host }, {});
  await mount.activate();
  await host.open('community', 'app');
  assert.equal(mount.status().state, 'active');
  mount.deactivate();
  assert.equal(host.state.disposeCount, 1, '停用注销视图注册');
  assert.equal(mount.status().state, 'inactive');
  assert.equal(mount.status().openViews, 0);
  await assert.rejects(host.open('community', 'app'), (e) => e.code === 'not-declared');
  assert.equal(mount.status().state, 'inactive', '停用后的 open 不改变挂载状态');
  assert.equal(host.state.opens.length, 2, '打开请求本身已被宿主记录（消费端据此回 ACK，归 T019/T020）');
});

/* ======================================================================
 * 页面实例保活／重开（harness 装载 src/community-view/ 分片）
 * ====================================================================== */
test('聚焦已有标签保留页面状态与滚动位置；关闭再开重新初始化', async () => {
  const env = await makeWired();
  await env.host.open('community', 'app');
  assert.equal(env.pages.length, 1, '新建标签装载一次页面');
  const page = env.pages[0];
  await flush();
  assert.equal(page.state().generation, 1, '首屏取数一代');
  page.zc.setLang('en-US');                       // 模块内存：语言态已迁移
  page.el('zc-list').scrollTop = 123;             // 列表滚动位置
  const genBefore = page.state().generation;
  await env.host.open('community', 'app');
  await env.host.open('community', 'app');
  assert.equal(env.pages.length, 1, '聚焦不重建页面');
  assert.equal(env.host.state.focusCount, 3);
  assert.equal(page.state().generation, genBefore, '聚焦不触发重新取数');
  assert.equal(page.state().lang, 'en', '模块内存保持');
  assert.ok(page.el('zc-list').scrollTop === 123, '滚动位置保留');
  env.host.closeTab('community');
  assert.equal(env.mount.status().openViews, 0);
  await env.host.open('community', 'app');
  assert.equal(env.pages.length, 2, '关闭后再开装载全新页面');
  const fresh = env.pages[1];
  assert.ok(fresh.zc !== page.zc, '新实例是新的页面命名空间');
  await flush();
  assert.equal(fresh.state().generation, 1, '新实例重新走首屏取数');
  assert.equal(fresh.state().lang, 'zh', '语言回到初始');
  assert.ok(fresh.el('zc-list').scrollTop === 0, '滚动位置归零');
});

test('页面 boot 只发生一次：聚焦不重复调用 community_ready／community_list；新实例的首次 boot 才再调', async () => {
  const env = await makeWired();
  await env.host.open('community', 'app');
  const page = env.pages[0];
  await flush();
  assert.equal(callsOf(page, 'community_ready').length, 1);
  assert.equal(callsOf(page, 'community_list').length, 1);
  assert.ok(callsOf(page, 'community_ready')[0].input.ready === true);
  assert.deepEqual(callsOf(page, 'community_list')[0].input, {});
  /* 契约不变量是「ready 早于 list」的相对顺序（§3.3），不是绝对位置：其它模块（如 T024 的导航开关）在挂载时
   * 读取偏好属于合法的穿插调用，启动序因此是 preferences → ready → list（T024 集成轮把本断言由 calls[0]/[1] 改为相对顺序）。 */
  const firstReady = page.calls.findIndex((c) => c.name === 'community_ready');
  const firstList = page.calls.findIndex((c) => c.name === 'community_list');
  assert.ok(firstReady >= 0 && firstList >= 0 && firstReady < firstList,
    'ready 早于 list（契约 §3.3：先通知就绪再取数）');
  const totalBefore = page.calls.length;
  await env.host.open('community', 'app');
  await env.host.open('community', 'app');
  assert.equal(env.pages.length, 1);
  assert.equal(page.calls.length, totalBefore, '聚焦不给页面任何新调用');
  env.host.closeTab('community');
  await env.host.open('community', 'app');
  const fresh = env.pages[1];
  await flush();
  assert.equal(callsOf(fresh, 'community_ready').length, 1, '新实例首次 boot 恰一次 ready');
  assert.equal(callsOf(fresh, 'community_list').length, 1, '新实例首次 boot 恰一次 list');
});

test('跨实例隔离：两个独立页面上下文（模拟两窗各自实例）互不共享 ZC 状态', async () => {
  const a = await H.boot(PAGE_TOOLS);
  const b = await H.boot(PAGE_TOOLS);
  await flush();
  assert.ok(a.zc !== b.zc, '两份页面脚本是两个命名空间');
  a.zc.setLang('en-US');
  a.el('zc-list').scrollTop = 77;
  assert.equal(a.state().lang, 'en');
  assert.equal(b.state().lang, 'zh', 'B 的语言不受 A 影响');
  assert.ok(b.el('zc-list').scrollTop === 0, 'B 的滚动不受 A 影响');
  assert.ok(a.el('zc-list').scrollTop === 77);
  assert.equal(callsOf(a, 'community_ready').length, 1);
  assert.equal(callsOf(b, 'community_ready').length, 1, 'B 自己完成一次 ready');
});

test('十次开合循环：每轮新实例、每轮页面恰一次 ready、终态登记归零', async () => {
  const env = await makeWired();
  for (let i = 0; i < 10; i += 1) {
    await env.host.open('community', 'app');
    assert.equal(env.mount.status().openViews, 1);
    env.host.closeTab('community');
    assert.equal(env.mount.status().openViews, 0, '第 ' + (i + 1) + ' 轮关闭后归零');
  }
  await flush();
  assert.equal(env.host.state.instances.length, 10);
  assert.equal(env.host.state.didOpenCalls, 10);
  assert.equal(env.pages.length, 10);
  assert.equal(env.host.tabCount(), 0, '终态无活标签');
  assert.equal(env.mount.status().openViews, 0);
  env.pages.forEach((page, i) => {
    assert.equal(callsOf(page, 'community_ready').length, 1, '第 ' + (i + 1) + ' 轮页面恰一次 ready');
  });
});

/* ======================================================================
 * 登记．健壮性边界
 * ====================================================================== */
test('close 交付中单监听抛错不破坏登记表；注册期 onDidClose 抛错不炸 onDidOpen', async () => {
  const host = makeFakeHost();
  const mount = createCommunityMount({ views: host }, {});
  await mount.activate();
  const def = host.state.registrations[0].def;
  await host.open('community', 'app');
  const instance = host.state.instances[0];
  instance.onDidClose(() => { throw new Error('bad close listener'); });
  assert.doesNotThrow(() => host.closeTab('community'), 'close 交付不因单监听异常而抛');
  assert.equal(mount.status().openViews, 0, '挂载模块自己的 close 监听照常生效');
  assert.equal(host.tabCount(), 0);

  const bad = { onDidClose() { throw new Error('register boom'); } };
  assert.doesNotThrow(() => def.onDidOpen(bad), '实例不支持 onDidClose 登记时吞掉');
  assert.equal(mount.status().state, 'active');
  assert.equal(mount.status().openViews, 1, '打开登记先于 close 监听登记，实例计入');
  const snapshot = await stateResource(def)();
  assert.equal(typeof snapshot.openViews, 'number', '状态资源仍可读');
  assert.equal(typeof snapshot.ts, 'number');
});

/* ======================================================================
 * 静态守卫
 * ====================================================================== */
test('静态守卫：views.register("community" 全插件恰一处；页面分片不靠 localStorage／sessionStorage 保活', () => {
  const mod = fs.readFileSync(path.join(PLUGIN, 'extension-community.cjs'), 'utf8');
  const main = fs.readFileSync(path.join(PLUGIN, 'extension-main.cjs'), 'utf8');
  const count = (src) => (src.match(/views\.register\(\s*["']community["']/g) || []).length;
  assert.equal(count(mod), 1);
  assert.equal(count(main), 0, 'extension-main.cjs 不直接注册 community');
  const offenders = [];
  for (const name of H.listParts()) {
    const src = fs.readFileSync(path.join(H.SRC_DIR, name), 'utf8');
    if (src.includes('localStorage') || src.includes('sessionStorage')) offenders.push(name);
  }
  assert.deepEqual(offenders, [], '实例保活不靠浏览器持久化（分片零存储接口）');
});
