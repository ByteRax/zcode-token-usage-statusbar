'use strict';
/* M26 前景槽回归钉（RaxBox 2.1 W1-A09；matrix M26「前景槽位仅按所有权归还」的多主题细化；IF-v1 §4）。
 * 会话级单租约 zuThemeEnvAcquire("theme", generation, revoke)：三包 live 时销毁一包，租约不释放、
 * 其余两包不收 suspend；最后一包销毁才归还（恰一次）；PC4 伙伴随后可重新持有；伙伴先占槽时三包
 * 一起等待、归还后各恢复恰一次。夹具法同 tests/overlay-theme-session.test.cjs 409／451／470：
 * 真 05-theme-session 分片＋client 桩＋envStub（假 acquire／release／revoke），实例用桩帧驱动
 * （租约是 Core 侧行为，不依赖真包）。基线预期大多为绿——本文件是回归钉，防 W1 多主题改造引入逐包抢租约。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const dom = require(path.join(ROOT, 'tests/helpers/theme-core-dom.cjs'));

const SESSION_FILES = ['05-theme-client.js', '05-theme-stats.js', '05-theme-session.js'];
const THEME_IDS = ['frostrink', 'obsidian', 'snowtale'];

function trioDoc(revision, ids, previousLocks) {
  const locks = {};
  for (const id of ids) locks[id] = { themeId: id, version: '1.0.0', digest: 'digest-' + id };
  return { schemaVersion: 3, revision, activeThemeIds: ids.slice(), locks, previousLocks: previousLocks || {}, runtime: { quality: 'adaptive' }, settings: {} };
}

function harness({ initialIds = [], busy = false } = {}) {
  const ctx = vm.createContext({ setTimeout, clearTimeout });
  for (const name of SESSION_FILES) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/overlay', name), 'utf8'), ctx, { filename: name });
  }
  let revision = 1;
  const client = { requests: [], subs: [], evtSubs: [], current: trioDoc(revision, initialIds) };
  client.snapshot = () => client.current && JSON.parse(JSON.stringify(client.current));
  client.subscribe = (fn) => { client.subs.push(fn); return () => { client.subs = client.subs.filter((x) => x !== fn); }; };
  client.onEvent = (fn) => { client.evtSubs.push(fn); return () => { client.evtSubs = client.evtSubs.filter((x) => x !== fn); }; };
  client.publish = (next) => { client.current = next; client.subs.slice().forEach((fn) => fn()); };
  client.request = (action, payload, done) => { client.requests.push({ action, payload, done }); return 'r' + client.requests.length; };
  client.lang = () => 'zh';
  client.tokens = () => ({ scene: {}, color: {} });
  client.loadError = () => null;
  const world = dom.sessionWorld();
  const stats = { recorded: [], record(metric, count) { stats.recorded.push([metric, count]); } };
  const envStub = {
    revokes: [], released: [], busy,
    acquire(owner, generation, revoke) { envStub.revokes.push(revoke); if (envStub.busy) return { ok: false, code: 'lease_busy' }; return { ok: true, token: { owner, n: envStub.revokes.length } }; },
  };
  ctx.zuThemeEnvAcquire = envStub.acquire;
  ctx.zuThemeEnvRelease = (token) => { envStub.released.push(token); return true; };
  const raw = ctx.zuThemeCreateSession({ client, document: world.document, window: world.window, generation: 1, statistics: stats });
  const session = {
    status: () => JSON.parse(JSON.stringify(raw.status())),
    drops: () => JSON.parse(JSON.stringify(raw.drops())),
    workChanged: raw.workChanged, dispose: raw.dispose,
  };
  /* 对所有未应答的 theme-load 回合法载入回执；返回 instance/nonce。 */
  const mountReplies = () => {
    const out = [];
    client.requests.forEach((req, index) => {
      if (req.action !== 'theme-load' || req.done === null) return;
      const instance = ('aaaa000' + index).repeat(4), nonce = ('bbbb111' + index).repeat(4);
      req.done({ ok: true, instance, nonce, lockDigest: 'digest-x' + index, version: '1.0.0' });
      req.done = null;
      out.push({ instance, nonce });
    });
    return out;
  };
  const firstFrame = (m) => world.receive({ __raxTheme: m.nonce, dir: 'pkg', instance: m.instance, type: 'firstFrame', t: 1 });
  const posted = (type) => world.posted.filter((m) => m.type === type);
  const postedTo = (type, instance) => world.posted.filter((m) => m.type === type && m.instance === instance);
  const publishIds = (ids) => { revision += 1; client.publish(trioDoc(revision, ids, client.current.locks)); };
  return { ctx, client, world, stats, envStub, session, raw, mountReplies, firstFrame, posted, postedTo, publishIds };
}

test('M26：三包 live 逐一撤下不释放租约；最后一包才归还；PC4 伙伴随后可重新持有', () => {
  const h = harness({ initialIds: THEME_IDS });
  const mounts = h.mountReplies();
  assert.equal(mounts.length, 3, '三包载入');
  for (const m of mounts) h.firstFrame(m);
  assert.equal(h.envStub.revokes.length, 1, '三包同跑只借一次槽（会话级单租约，IF-v1 §4）');
  assert.deepEqual(h.envStub.released, [], '主题运行期间持有');

  /* 逐包撤下：租约不释放、其余两包不收 suspend */
  h.publishIds(['frostrink', 'obsidian']);
  assert.deepEqual(h.envStub.released, [], '撤下 snowtale 不归还租约');
  assert.equal(h.posted('suspend').length, 0, '其余两包不收 suspend');
  h.publishIds(['obsidian']);
  assert.deepEqual(h.envStub.released, [], '撤下 frostrink 仍不归还');
  assert.equal(h.posted('suspend').length, 0, 'obsidian 不收 suspend');

  /* 最后一包销毁才归还：恰一次、按所有权 */
  h.publishIds([]);
  assert.deepEqual(h.envStub.released, [{ owner: 'theme', n: 1 }], '最后一包销毁才归还，恰一次');

  /* PC4 伙伴随后可重新持有：主题重新激活借新租约，伙伴经 revoke 收回 */
  h.publishIds(['snowtale']);
  const [second] = h.mountReplies();
  h.firstFrame(second);
  assert.equal(h.envStub.revokes.length, 2, '重新激活借新租约');
  h.envStub.revokes[1]('pc4');
  assert.equal(h.postedTo('suspend', second.instance).length, 1, '伙伴收槽：在跑实例挂起');
  h.world.flushTimers();   /* 伙伴用完归还 → 守卫重借 */
  assert.equal(h.envStub.revokes.length, 3, '槽位空闲后重借');
  assert.equal(h.postedTo('resume', second.instance).length, 1, '归还后恢复恰一次');
  h.session.dispose();
  assert.equal(h.envStub.released.length, 2, 'dispose 归还手上租约');
});

test('M26：伙伴先占槽时三包一起等待；槽位归还后各恢复恰一次、无重复恢复', () => {
  let busy = true;
  const h = harness({ initialIds: THEME_IDS });
  h.ctx.zuThemeEnvAcquire = (owner, generation, revoke) => { h.envStub.revokes.push(revoke); return busy ? { ok: false, code: 'lease_busy' } : { ok: true, token: { owner, n: h.envStub.revokes.length } }; };
  h.ctx.zuThemeEnvRelease = (token) => { h.envStub.released.push(token); return true; };
  const mounts = h.mountReplies();
  assert.equal(mounts.length, 3);
  for (const m of mounts) h.firstFrame(m);
  assert.ok(h.envStub.revokes.length >= 1, '首帧时尝试借槽');
  assert.deepEqual(h.envStub.released, [], '没借到就没有可归还的');
  assert.equal(h.posted('suspend').length, 0, '从未持有就没有 suspend：三包一起等待');
  assert.equal(h.posted('resume').length, 0, '等待期无恢复帧');

  busy = false;   /* 伙伴归还 */
  h.world.flushTimers();   /* 250ms 重试档 */
  const revoked = h.envStub.revokes[h.envStub.revokes.length - 1];
  assert.ok(revoked, '重试借到活令牌');

  revoked('pc4');   /* 伙伴随后要槽：三包各挂起一次 */
  assert.equal(h.posted('suspend').length, 3, '三包一起挂起');
  for (const m of mounts) assert.equal(h.postedTo('suspend', m.instance).length, 1, '每包恰一条 suspend');

  h.world.flushTimers();   /* 伙伴用完 → 守卫放行后重借 */
  assert.equal(h.posted('resume').length, 3, '归还后三包各恢复一次');
  for (const m of mounts) assert.equal(h.postedTo('resume', m.instance).length, 1, '每包恰一条 resume（无重复恢复）');
  h.world.flushTimers();
  assert.equal(h.posted('resume').length, 3, '再放时钟不叠加恢复');
  assert.deepEqual(h.envStub.released, [], '主题仍在跑，租约不还');
  h.session.dispose();
  assert.equal(h.envStub.released.length, 1, 'dispose 归还恰一次');
});
