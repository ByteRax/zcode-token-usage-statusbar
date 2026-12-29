'use strict';
/* tests/community-view-detail-comments.test.cjs —— B-F 详情页评论并发取全（59-detail.js）的离线回归。
 * 契约（SUMMARY-B §3 B-F）：首页回包带 totalPages 后余下页按批并发取全——自第 1 页起每 4 页一批、
 * 批内全部在途、批间串行（第 5 页要等第 2–4 页都结算才发起，同时在途 ≤4，对齐参考的
 * COMMUNITY_THREAD_PAGE_CONCURRENCY）；挂载严格按页序（先回包的后页进缓冲，前驱补齐才按序上屏）；
 * 切帖代次守卫（迟到旧帖整段丢弃、不再泵页）；失败即停（已挂楼层保留、缓冲不画，错误行重试从
 * 缺失的最小页继续，已取页不重复取）；总页数上限 15；工具层 cancelled 静默停链；评论区头部
 * 常显「回到底部」钮撤除（#zc-detail-bottom 不再创建、.zc-stream-jump-btn 样式清理），浮胶囊
 * #zc-detail-jump（距底 >64px 显示）行为原样；C05 无「加载更多」控件不变。
 * 断言纪律：不对 DOM 节点做 equal——一律 assert.ok(a === b, msg)，数组先映射成字符串再比。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf, SRC_DIR } = H;

const WEB = 'https://github.com/ByteRax/zcode-token-usage-statusbar/';
const topic = (over) => Object.assign({
  number: 7, title: '详情话题七', state: 'open', kind: 'issue', status: 'open', draft: false,
  author: 'alice', authorAvatar: null, authorAssociation: 'OWNER', labelColors: {}, labels: [],
  body: '正文', bodyTruncated: false, bodyLength: 2,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z',
  closedAt: null, commentsCount: 2, locked: false, pull: null,
}, over || {});
const DETAIL_OK = (n) => ({ ok: true, status: 200, topic: topic({ number: n }), links: { original: WEB + 'issues/' + n, commentsAnchor: null } });
const comment = (id, over) => Object.assign({
  id, type: 'issue', author: 'bob', authorAvatar: null, body: '评论正文 ' + id, bodyTruncated: false,
  createdAt: '2026-01-03T00:00:00Z', updatedAt: '2026-01-03T00:00:00Z',
  htmlUrl: null, review: null,
}, over || {});
const commentsPage = (items, hasNext, totalPages) => ({
  ok: true, issue: 7, items: items, page: 1, perPage: 100,
  hasNext: hasNext === true, totalPages: totalPages === undefined ? null : totalPages,
  review: null, deduped: 0, truncated: false,
});
const LIST_OK = {
  ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0,
  items: [{ number: 1, title: 't1', state: 'open', user: 'a', labels: [], comments: 0, kind: 'issue', status: 'open', merged: null, pull_request: null, updated_at: '2026-01-02T00:00:00Z' }],
};
const TOOLS_OK = {
  community_list: LIST_OK,
  community_ready: { ok: true },
  community_detail: (input) => DETAIL_OK(input && input.issue ? input.issue : 7),
  community_reaction_list: { ok: true, items: [] },
};
const boot = (tools, opts) => H.boot(Object.assign({}, TOOLS_OK, tools || {}), opts);
const openDetail = async (view, n) => { view.zc.select(n); await flush(); };
const ids = (view) => Array.from(view.el('zc-detail-comments').querySelectorAll('.zc-comment')).map((n) => n.id);
const seqOf = (arr) => JSON.stringify(arr);

/* ======================================================================
 * 并发取全：批内并发、批间串行、在途 ≤4
 * ====================================================================== */
test('并发取全：totalPages 6 → 首页后恰 5 次调用；第 5 页等第 2–4 页都结算才发起、全程在途 ≤4', async () => {
  const calls = [];
  const hangs = {};
  let resolved = 1;   /* 第 1 页由即时桩直接结算（在途度量从首页结算后起算） */
  let maxInflight = 0;
  const view = await boot({
    community_comments: (input) => {
      const page = input && input.page ? input.page : 1;
      calls.push(page);
      maxInflight = Math.max(maxInflight, calls.length - resolved);
      if (page === 1) return commentsPage([comment(11)], true, 6);
      const h = hangTool();
      hangs[page] = h;
      return h;
    },
  });
  await openDetail(view, 7);
  await flush();
  assert.ok(seqOf(calls) === seqOf([1, 2, 3, 4]), '首页结算后第一批＝第 2–4 页（第 5 页未抢跑）');
  assert.ok(maxInflight <= 4, '同时在途 ≤4');
  assert.ok(view.el('zc-comment-11') !== null, '首页楼层在场');
  resolved += 1; hangs[2].resolve(commentsPage([comment(21)], true, 6));
  await flush();
  resolved += 1; hangs[3].resolve(commentsPage([comment(31)], true, 6));
  await flush();
  assert.ok(seqOf(calls) === seqOf([1, 2, 3, 4]), '第 4 页未结算前第 5 页不发起（批间串行）');
  resolved += 1; hangs[4].resolve(commentsPage([comment(41)], true, 6));
  await flush();
  assert.ok(seqOf(calls) === seqOf([1, 2, 3, 4, 5, 6]), '第一批全结算后第二批＝第 5–6 页（首页后恰 5 次调用）');
  assert.ok(maxInflight <= 4, '全程在途 ≤4');
  const hangP5 = hangs[5];
  const hangP6 = hangs[6];
  resolved += 1; hangP5.resolve(commentsPage([comment(51)], true, 6));
  await flush();
  resolved += 1; hangP6.resolve(commentsPage([comment(61)], false, 6));
  await flush();
  assert.ok(seqOf(ids(view)) === seqOf(['zc-comment-11', 'zc-comment-21', 'zc-comment-31', 'zc-comment-41', 'zc-comment-51', 'zc-comment-61']), '六页楼层全部按序挂载');
  assert.ok(view.el('zc-comment-21').textContent.includes('#L101'), '第 2 页首条绝对楼层 #L101');
  assert.ok(view.el('zc-comment-61').textContent.includes('#L501'), '第 6 页首条绝对楼层 #L501');
  assert.ok(view.el('zc-detail-more') === null, '无「加载更多」控件（C05）');
  assert.ok(view.text().includes('加载更多评论') === false, '控件与词条零残留');
  assert.ok(view.text().includes('评论加载失败') === false, '取全过程零错误行');
});

test('按页序挂载：同批内第 4、3 页先回包不上屏，第 2 页补齐后按页序一次挂出', async () => {
  const hangs = {};
  const view = await boot({
    community_comments: (input) => {
      const page = input && input.page ? input.page : 1;
      if (page === 1) return commentsPage([comment(11), comment(12)], true, 4);
      const h = hangTool();
      hangs[page] = h;
      return h;
    },
  });
  await openDetail(view, 7);
  await flush();
  hangs[4].resolve(commentsPage([comment(41)], true, 4));
  await flush();
  hangs[3].resolve(commentsPage([comment(31)], true, 4));
  await flush();
  assert.ok(view.el('zc-comment-41') === null, '第 4 页先回包不画（前驱缺页，缓存不画）');
  assert.ok(view.el('zc-comment-31') === null, '第 3 页同样等待');
  assert.ok(seqOf(ids(view)) === seqOf(['zc-comment-11', 'zc-comment-12']), '已挂楼层只有首页');
  hangs[2].resolve(commentsPage([comment(21)], true, 4));
  await flush();
  assert.ok(seqOf(ids(view)) === seqOf(['zc-comment-11', 'zc-comment-12', 'zc-comment-21', 'zc-comment-31', 'zc-comment-41']), '前驱补齐后按页序一次上屏');
  assert.ok(view.el('zc-comment-41').textContent.includes('#L301'), '第 4 页楼层号按页偏移＝#L301');
});

/* ======================================================================
 * 失败即停与重试接续
 * ====================================================================== */
test('失败即停：批内页失败后不发起下一批；已挂楼层保留、缺页后的已取页不画', async () => {
  const calls = [];
  const view = await boot({
    community_comments: (input) => {
      const page = input && input.page ? input.page : 1;
      calls.push(page);
      if (page === 1) return commentsPage([comment(11)], true, 12);
      if (page === 2) return { ok: false, error: 'server_error', kind: 'server' };
      return commentsPage([comment(page * 10)], true, 12);
    },
  });
  await openDetail(view, 7);
  await flush();
  assert.ok(seqOf(calls) === seqOf([1, 2, 3, 4]), '第一批并发取 2–4；失败后第二批（5–8）不再发起');
  assert.ok(view.el('zc-comment-11') !== null, '首页楼层保留');
  assert.ok(view.el('zc-comment-30') === null, '页 3 楼层不画（前驱缺页）');
  assert.ok(view.text().includes('评论加载失败'), '错误行在场');
  assert.ok(view.text().includes('服务暂时不可用'), '错误按 kind 文案');
});

test('中间页失败：后续已取页缓存不画；重试从缺失的最小页继续、缓存页不重复取、接续取全', async () => {
  const calls = [];
  const hangs = {};
  let failPage3 = true;
  const view = await boot({
    community_comments: (input) => {
      const page = input && input.page ? input.page : 1;
      calls.push(page);
      if (page === 2 || page === 4) {
        const h = hangTool();
        hangs[page] = h;
        return h;
      }
      if (page === 3) return failPage3 ? { ok: false, error: 'rate_limited', kind: 'limited' } : commentsPage([comment(31)], true, 6);
      return commentsPage([comment(page * 10)], true, 6);
    },
  });
  await openDetail(view, 7);
  await flush();
  hangs[4].resolve(commentsPage([comment(41)], true, 6));
  await flush();
  hangs[2].resolve(commentsPage([comment(21)], true, 6));
  await flush();
  /* 页 3 的失败回包是即时桩：在 openDetail 的 flush 里已结算（errKind 置位、第二批停发） */
  assert.ok(seqOf(calls) === seqOf([1, 2, 3, 4]), '第一批照发（失败前）；错误后第二批不发起');
  assert.ok(seqOf(ids(view)) === seqOf(['zc-comment-10', 'zc-comment-21']), '只挂到页 2（页 4 已取到但缓存不画）');
  assert.ok(view.el('zc-comment-41') === null, '页 4 楼层不在场');
  assert.ok(view.text().includes('评论加载失败：请求受限'), '错误行在场');
  failPage3 = false;
  view.click('#zc-detail-cmt-retry');
  await flush();
  assert.ok(seqOf(calls) === seqOf([1, 2, 3, 4, 3, 5, 6]), '重试恰从缺失页（3）继续；页 4 用缓存不重复取；随后接续第二批');
  assert.ok(seqOf(ids(view)) === seqOf(['zc-comment-10', 'zc-comment-21', 'zc-comment-31', 'zc-comment-41', 'zc-comment-50', 'zc-comment-60']), '取全后全部按序挂载');
  assert.ok(view.el('zc-detail-comments').querySelectorAll('#zc-comment-41').length === 1, '缓存页只挂一份');
  assert.ok(view.text().includes('评论加载失败') === false, '重试成功后错误行撤除');
});

/* ======================================================================
 * 切帖代次守卫与上限
 * ====================================================================== */
test('切帖丢弃：第 2 批在途时切走，迟到回包整段丢弃、不再泵页；新帖走自己的链', async () => {
  const fetched = [];
  const hangs = {};
  const view = await boot({
    community_comments: (input) => {
      const issue = input && input.issue ? input.issue : 0;
      const page = input && input.page ? input.page : 1;
      fetched.push(issue + ':' + page);
      if (issue === 7 && page > 1) {
        const h = hangTool();
        hangs[page] = h;
        return h;
      }
      return commentsPage([comment(issue * 1000 + page)], issue === 7 && page === 1, issue === 7 ? 6 : 1);
    },
  });
  await openDetail(view, 7);
  await flush();
  assert.ok(fetched.indexOf('7:1') >= 0 && fetched.indexOf('7:2') >= 0, '首页结算后第一批（含第 2 页）已在途');
  view.zc.select(9);
  await flush();
  assert.ok(fetched.indexOf('9:1') >= 0, '新帖首页已取（hasNext=false 即止）');
  hangs[2].resolve(commentsPage([comment(7002)], true, 6));
  hangs[3].resolve(commentsPage([comment(7003)], true, 6));
  hangs[4].resolve(commentsPage([comment(7004)], true, 6));
  await flush();
  assert.ok(fetched.indexOf('7:5') < 0, '迟到旧帖回包不再泵下一批');
  assert.ok(fetched.indexOf('9:2') < 0, '新帖不误续旧帖的链');
  assert.ok(view.el('zc-comment-7002') === null && view.el('zc-comment-7004') === null, '旧帖迟到楼层不落 DOM');
  assert.ok(view.el('zc-comment-9001') !== null, '新帖楼层在场');
});

test('总页数上限：totalPages 40 仍封顶 15 页（批次＝1｜2-4｜5-8｜9-12｜13-15），批间在途 ≤4，封顶是静默停止', async () => {
  const calls = [];
  const hangs = {};
  let resolved = 1;   /* 第 1 页由即时桩直接结算（在途度量从首页结算后起算） */
  let maxInflight = 0;
  const view = await boot({
    community_comments: (input) => {
      const page = input && input.page ? input.page : 1;
      calls.push(page);
      maxInflight = Math.max(maxInflight, calls.length - resolved);
      if (page === 1) return commentsPage([comment(page)], true, 40);
      const h = hangTool();
      hangs[page] = h;
      return h;
    },
  });
  await openDetail(view, 7);
  await flush();
  const waves = [[2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15]];
  for (const wave of waves) {
    const launched = [1].concat(waves.slice(0, waves.indexOf(wave) + 1).flat());
    assert.ok(seqOf(calls) === seqOf(launched), '第 ' + wave[0] + ' 页所在批恰在此前批次结算后发起');
    for (const page of wave) {
      resolved += 1;
      hangs[page].resolve(commentsPage([comment(page)], true, 40));
    }
    await flush();
  }
  assert.ok(calls.length === 15, '第 15 页后不再发起第 16 页（上限对齐参考）');
  assert.ok(maxInflight <= 4, '批间并发 ≤4');
  assert.ok(view.zc.detail.state().commentsMounted === 15, '15 页各一条全挂载');
  assert.ok(view.text().includes('评论加载失败') === false, '封顶是静默停止，不是错误态');
  assert.ok(view.el('zc-detail-more') === null, '封顶后也不出现「加载更多」控件');
});

test('cancelled 静默：批内页取消 → 停链不泵下一批、不翻错误行；刷新本帖整段重走并发链', async () => {
  const calls = [];
  let cancelled = true;
  const view = await boot({
    community_comments: (input) => {
      const page = input && input.page ? input.page : 1;
      calls.push(page);
      if (page === 1) return commentsPage([comment(11)], true, 9);
      if (cancelled) return { ok: false, error: 'cancelled' };
      return commentsPage([comment(page * 10)], true, 9);
    },
  });
  await openDetail(view, 7);
  await flush();
  assert.ok(seqOf(calls) === seqOf([1, 2, 3, 4]), '取消只发生在第一批（第二、三批不再发起）');
  assert.ok(view.el('zc-comment-11') !== null, '首页楼层保留');
  assert.ok(view.text().includes('评论加载失败') === false, 'cancelled 不翻错误行');
  assert.ok(view.el('zc-detail-cmt-retry') === null, '也没有重试行（静默停链）');
  cancelled = false;
  view.click('#zc-detail-refresh');
  await flush();
  assert.ok(seqOf(calls.slice(-9)) === seqOf([1, 2, 3, 4, 5, 6, 7, 8, 9]), '刷新本帖后并发链整段重走到尽');
  assert.ok(view.el('zc-comment-90') !== null, '重取楼层挂载');
});

/* ======================================================================
 * 撤除头部常显「回到底部」钮；浮胶囊行为原样
 * ====================================================================== */
test('撤除：#zc-detail-bottom 不再创建、.zc-stream-jump-btn 样式清理；浮胶囊距底 >64px 显示、点击滚底、≤64px 隐藏', async () => {
  const view = await boot({ community_comments: () => commentsPage([comment(11)], false, 1) });
  await openDetail(view, 7);
  await flush();
  assert.ok(view.el('zc-detail-bottom') === null, '#zc-detail-bottom 不在场');
  const head = view.q('.zc-stream-head');
  assert.ok(head !== null && head.querySelector('.zc-stream-jump-btn') === null, '评论区头部无 jump 钮');
  const pill = view.el('zc-detail-jump');
  assert.ok(pill !== null, '浮胶囊 #zc-detail-jump 保留');
  assert.ok(pill.getAttribute('aria-label') === '一键回到底部最新楼层', '浮胶囊 aria 原样');
  const table = view.zc.strings();
  assert.ok(typeof table.zh['detail.bottom'] === 'string' && typeof table.zh['detail.bottom.title'] === 'string', 'bottom 词条保留（浮胶囊仍引用）');
  const container = view.el('zc-detail');
  container.setGeometry({ scrollHeight: 4000, clientHeight: 743 });
  container.scrollTop = 0;
  container.fire('scroll', {});
  assert.ok(pill.getAttribute('hidden') === null, '距底 >64px＝显示（阈值不变）');
  view.click(pill);
  assert.ok(container.scrollTop === 4000, '点击滚到容器末尾');
  container.fire('scroll', {});
  assert.ok(pill.getAttribute('hidden') !== null, '距底 ≤64px＝隐藏');
  const modSrc = fs.readFileSync(path.join(SRC_DIR, '59-detail.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(SRC_DIR, '19-css-detail.js'), 'utf8');
  assert.ok(modSrc.includes('zc-detail-bottom') === false, '59 分片零 #zc-detail-bottom 痕迹');
  assert.ok(cssSrc.includes('zc-stream-jump-btn') === false, '19 分片零 .zc-stream-jump-btn 规则');
});
