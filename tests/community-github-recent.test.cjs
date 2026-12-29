'use strict';
/* tests/community-github-recent.test.cjs —— listRecentComments（2026-12-28 参考对齐，
 * 弹幕池数据源：GET /repos/{o}/{r}/issues/comments?sort=created&direction=desc）离线回归。
 * 覆盖：路径／方法逐字、归一化＋issueNumber 提取（本仓库 issue_url 命中、外域置 null、缺列 null）、
 * 非数组 bad_json、perPage 越界 invalid_input 零请求、游客预算耗尽本地拒绝零请求、
 * 带身份豁免本地桶（桶空也放行且不扣币）——服务端限流窗口对谁都生效。 */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const gh = require('../plugins/zcode-token-usage-statusbar/community-github.cjs');

const T0 = 1766800000000;
const fakeClock = (t) => { const c = { t }; c.now = () => c.t; c.advance = (ms) => { c.t += ms; }; return c; };
function countingTransport(handler) {
  const calls = [];
  const fn = (req) => { calls.push({ method: req.method, path: req.path, headers: req.headers }); return Promise.resolve(handler(req, calls.length)); };
  fn.calls = calls;
  return fn;
}
const commentRow = (id, over = {}) => Object.assign({
  id, user: { login: 'alice', avatar_url: null }, body: '评论正文 ' + id,
  created_at: '2026-12-27T00:00:00Z', updated_at: '2026-12-27T00:00:00Z',
  html_url: 'https://github.com/ByteRax/zcode-token-usage-statusbar/issues/1102#issuecomment-' + id,
  issue_url: 'https://api.github.com/repos/ByteRax/zcode-token-usage-statusbar/issues/1102',
}, over);
const RECENT_PATH = '/repos/ByteRax/zcode-token-usage-statusbar/issues/comments?sort=created&direction=desc&per_page=30';

test('T1 路径逐字（sort=created&direction=desc）、归一化＋issueNumber 提取；外域与缺列 issue_url 置 null', async () => {
  const rows = [
    commentRow(1),
    commentRow(2, { issue_url: 'https://api.github.com/repos/evil/other/issues/3' }),
    commentRow(3, { issue_url: undefined }),
    commentRow(4, { issue_url: 'https://api.github.com/repos/ByteRax/zcode-token-usage-statusbar/issues/0' }),
  ];
  const transport = countingTransport(() => Promise.resolve({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(rows)) }));
  const client = gh.createGithubClient({ transport, now: () => T0 });
  const out = await client.listRecentComments();
  assert.equal(out.ok, true);
  assert.equal(transport.calls.length, 1);
  assert.equal(transport.calls[0].method, 'GET');
  assert.equal(transport.calls[0].path, RECENT_PATH, '路径逐字（常量仓库限定）');
  assert.equal(out.items.length, 4, '四条都归一（issueNumber 可为 null）');
  assert.deepEqual(out.items.map((i) => i.issueNumber), [1102, null, null, null]);
  assert.deepEqual(out.items.map((i) => i.type), ['issue', 'issue', 'issue', 'issue'], '无 review 标记按 issue 行');
  assert.equal(out.items[0].body, '评论正文 1');
});

test('T2 perPage 越界／非法：invalid_input 零请求；缺省 30', async () => {
  const transport = countingTransport(() => Promise.resolve({ status: 200, headers: {}, body: Buffer.from('[]') }));
  const client = gh.createGithubClient({ transport, now: () => T0 });
  for (const bad of [{ perPage: 0 }, { perPage: 101 }, { perPage: '30' }, { perPage: 1.5 }]) {
    const out = await client.listRecentComments(bad);
    assert.equal(out.ok, false);
    assert.equal(out.error, 'invalid_input');
  }
  const extra = await client.listRecentComments({ perPage: 30, extra: 1 });
  assert.equal(extra.error, 'invalid_input', '未知键拒绝');
  assert.equal(transport.calls.length, 0, '零请求');
  const ok = await client.listRecentComments({ perPage: 100 });
  assert.equal(ok.ok, true, '上限 100 放行');
  assert.ok(transport.calls[0].path.endsWith('per_page=100'));
});

test('T3 非数组回包：bad_json', async () => {
  const transport = countingTransport(() => Promise.resolve({ status: 200, headers: {}, body: Buffer.from(JSON.stringify({ message: 'x' })) }));
  const client = gh.createGithubClient({ transport, now: () => T0 });
  const out = await client.listRecentComments();
  assert.equal(out.ok, false);
  assert.equal(out.error, 'bad_json');
});

test('T4 游客预算耗尽：本地拒绝零请求、gateState=budget；带身份豁免本地桶（桶空也放行且不扣币）', async () => {
  const clock = fakeClock(T0);
  const gate = gh.createRateGate({ now: clock.now });
  for (let i = 0; i < 10; i += 1) gate.tryAcquire('read');   // 打满突发 10
  const transport = countingTransport(() => Promise.resolve({ status: 200, headers: {}, body: Buffer.from('[]') }));
  const guest = gh.createGithubClient({ transport, now: clock.now, rateGate: gate });
  const refused = await guest.listRecentComments();
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'rate_limited');
  assert.equal(refused.local, true);
  assert.equal(refused.gateState, 'budget');
  assert.equal(transport.calls.length, 0, '本地拒绝零请求');
  const authed = gh.createGithubClient({
    transport, now: clock.now, rateGate: gate, tokenGetter: () => 'gh-token-placeholder',
  });
  const ok = await authed.listRecentComments();
  assert.equal(ok.ok, true, '带身份豁免本地桶（服务端额度）');
  assert.equal(transport.calls.length, 1);
  assert.equal(gate.status().remaining.read, 0, '豁免不扣币');
});
