'use strict';
/* tests/community-view-local-retry.test.cjs —— 本地节流自动续等（src/community-view/40-api.js 的
 * zcApiLocalWait／zcApiCall 续等分支）的离线回归。夹具：tests/helpers/community-view-harness.cjs
 * （noBoot 装载、假时钟、可编程 callTool），零真实网络。
 * 背景：扩展侧读预算（每分钟 30 次、突发 10）在打开话题的扇出里把晚到的请求「零请求退回」
 * （code=busy、kind=limited、带 retryAt），真机表现为「PR 信息加载失败：请求受限」——这不是
 * GitHub 限流，页面应等到 retryAt 再发同一笔。
 * 覆盖：busy＋近期 retryAt → 续等恰一次后成功（同入参、至多 MAX 次）；连续 busy 用完次数按原样
 * 结算；服务端限流（rate_limited）／无 retryAt 的 busy／retryAt 过远的 busy 都不续等；等待期
 * abortAll 按 cancelled 结算且迟到不再发；整笔调用的 15 秒总预算不变（续等计时在内）。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, callsOf, SRC_DIR } = H;

const busyAt = (offsetMs, extra) => Object.assign({ ok: false, error: 'busy', kind: 'limited', retryable: true, retryAt: new Date(Date.now() + offsetMs).toISOString() }, extra || {});
const OK_DETAIL = { ok: true, topic: { number: 12, title: 't' } };
/* 依次回放 replies；用完以后一直回最后一条 */
const replay = (replies) => {
  let i = 0;
  return () => { const out = replies[Math.min(i, replies.length - 1)]; i += 1; return out; };
};
const load = (tools) => H.loadView({ tools, noBoot: true });

test('busy＋近期 retryAt：等到点再发同一笔，成功结算；入参逐次相同', async () => {
  const view = load({ community_detail: replay([busyAt(200), OK_DETAIL]) });
  const out = view.zc.api.detail(12);
  await flush();
  assert.equal(callsOf(view, 'community_detail').length, 1, '首笔回 busy 后不立刻重发');
  view.advance(300);
  await flush();
  const res = await out;
  assert.equal(res.ok, true, '续等后拿到成功回包');
  const calls = callsOf(view, 'community_detail');
  assert.equal(calls.length, 2, '恰续等一次');
  assert.deepEqual(calls[0].input, calls[1].input, '续等发的是同一笔（入参相同）');
});

test('连续 busy：用完续等次数（2 次）后按原样结算 busy，共 3 次调用', async () => {
  const view = load({ community_comments: replay([busyAt(100)]) });
  const out = view.zc.api.comments(12);
  await flush();
  /* 假时钟同步推进、回包走微任务：每一轮「推进到续等钟到点 → 让回包结算」之间要 flush 一次 */
  for (let round = 0; round < 3; round += 1) { view.advance(300); await flush(); }
  const res = await out;
  assert.equal(res.ok, false);
  assert.equal(res.code, 'busy');
  assert.equal(callsOf(view, 'community_comments').length, 3, '首发＋至多两次续等');
});

test('不续等的四种：服务端限流 rate_limited、无 retryAt 的 busy、retryAt 过远（>8s）的 busy、成功回包', async () => {
  const a = load({ community_detail: replay([{ ok: false, error: 'rate_limited', kind: 'limited', retryable: true, retryAt: new Date(Date.now() + 200).toISOString() }]) });
  const ra = await a.zc.api.detail(1);
  a.advance(5000);
  await flush();
  assert.equal(ra.code, 'rate_limited');
  assert.equal(callsOf(a, 'community_detail').length, 1, '服务端限流不续等');

  const b = load({ community_detail: replay([{ ok: false, error: 'busy', kind: 'limited', retryable: true }]) });
  const rb = await b.zc.api.detail(1);
  b.advance(5000);
  await flush();
  assert.equal(rb.code, 'busy');
  assert.equal(callsOf(b, 'community_detail').length, 1, '无 retryAt 的 busy 不续等');

  const c = load({ community_detail: replay([busyAt(60000)]) });
  const rc = await c.zc.api.detail(1);
  c.advance(5000);
  await flush();
  assert.equal(rc.code, 'busy');
  assert.equal(callsOf(c, 'community_detail').length, 1, 'retryAt 过远的 busy 不续等');

  const d = load({ community_detail: replay([OK_DETAIL]) });
  const rd = await d.zc.api.detail(1);
  d.advance(5000);
  await flush();
  assert.equal(rd.ok, true);
  assert.equal(callsOf(d, 'community_detail').length, 1, '成功回包零续等');
});

test('等待期 abortAll：按 cancelled 结算，续等钟被清，之后不再发第二笔', async () => {
  const view = load({ community_detail: replay([busyAt(200), OK_DETAIL]) });
  const out = view.zc.api.detail(12);
  await flush();
  assert.equal(callsOf(view, 'community_detail').length, 1);
  view.zc.api.abortAll();
  const res = await out;
  assert.equal(res.ok, false);
  assert.equal(res.code, 'cancelled');
  view.advance(5000);
  await flush();
  assert.equal(callsOf(view, 'community_detail').length, 1, '取消后续等钟不再触发调用');
});

test('总预算不变：续等时间计入整笔调用的 15 秒超时，超时按 timeout 结算', async () => {
  const view = load({ community_detail: replay([busyAt(7500)]) });
  const out = view.zc.api.detail(12);
  await flush();
  view.advance(7600);   /* 第一次续等到点 → 再回 busy（再等 7.5s） */
  await flush();
  view.advance(7600);   /* 累计 15.2s > 15s：超时兜底先结算 */
  await flush();
  const res = await out;
  assert.equal(res.ok, false);
  assert.equal(res.code, 'timeout');
  assert.ok(callsOf(view, 'community_detail').length <= 3, '调用次数不超过首发＋两次续等');
});

test('静态守卫：40-api 分片的续等只认 busy＋retryAt，上限常量在场', () => {
  const src = fs.readFileSync(path.join(SRC_DIR, '40-api.js'), 'utf8');
  assert.ok(src.includes('var ZC_API_LOCAL_RETRY_MAX = 2;'), '续等次数上限常量');
  assert.ok(src.includes('var ZC_API_LOCAL_WAIT_MAX_MS = 8000;'), '续等时限常量');
  assert.ok(src.includes('normalized.code !== "busy"'), '续等只认 busy');
  assert.ok(src.includes('typeof data.retryAt === "string"'), '续等只认带 retryAt 的回包');
  assert.ok(!/innerHTML|http:\/\/|https:\/\//.test(src.replace(/\/\*[\s\S]*?\*\//g, '')), '零 HTML 拼接、零连续协议字面量（剥注释）');
});
