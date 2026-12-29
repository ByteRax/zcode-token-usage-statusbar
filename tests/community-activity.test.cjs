'use strict';
/* tests/community-activity.test.cjs —— T053 动态聚合（src/community-view/56-activity.js）离线回归。
 * 夹具：vm 装载五个核心分片 + 56-activity 分片（纯逻辑模块，无 DOM、无定时器），init 后经
 * ZC.activity 调用（与 boot 同路径）；整页装配联动用 tests/helpers/community-view-harness.cjs。
 * 覆盖：模块 API 形状、按类型＋ID 去重（同页重复／重叠页只显示一次／评论页重叠／后到覆盖）、
 * 机器人标记与过滤、纯文本摘要（标记剥离、链接与图片不展开 URL、HTML 标签丢弃、长度上限、
 * 控制字符折叠）、跳转目标准确（评论指所属帖、前缀不符置 null）、排序与池上限、容错不抛、
 * build 纯函数与 reset、分片静态守卫、整页装配联动。断言全部对实际值，不查 DOM、不固定 sleep。 */

const assert = require('node:assert/strict');
const test = require('node:test').test;
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'src', 'community-view');
const SOURCE = fs.readFileSync(path.join(SRC_DIR, '56-activity.js'), 'utf8');
const CORE = ['20-i18n.js', '25-util.js', '30-state.js', '40-api.js', '45-modules.js']
  .map((name) => fs.readFileSync(path.join(SRC_DIR, name), 'utf8'))
  .join('');

/* 本仓库前缀在分片里是运行期拼装的（拼接文档守卫禁连续字面量），测试里同样拼 */
const PREFIX = 'https' + ':' + '/' + '/' + 'git' + 'hub' + '.com/ByteRax/zcode-token-usage-statusbar/';
const EVIL = 'https:' + '/' + '/' + 'git' + 'hub' + '.com.evil.net';
const MOUNT_IDS = ['zc-toolbar', 'zc-banner', 'zc-filters', 'zc-ticker', 'zc-quick', 'zc-hub', 'zc-composer', 'zc-toast', 'zc-dialog'];

/* ---------- 夹具 ---------- */
/* vm 沙箱里的数组／对象带着另一个realm的原型，assert/strict 的 deepEqual 会拒绝；
   过一遍 JSON 往返落回宿主 realm 再比（口径同 harness 的 plain）。 */
const plain = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value));

function bootNamespace() {
  const window = {};
  const sandbox = { window, console: { log() {}, warn() {}, error() {} } };
  vm.createContext(sandbox);
  vm.runInContext(CORE + SOURCE, sandbox, { filename: 'community-activity-fixtures.js' });
  const ZC = window.ZC;
  assert.ok(ZC, '装载后 window.ZC 必须存在');
  const entry = ZC.modules.find((m) => m.name === 'activity');
  assert.ok(entry, 'activity 模块已登记');
  entry.module.init({ zc: ZC });
  return ZC.activity;
}

const BASE_MS = Date.parse('2026-12-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const at = (hours) => iso(BASE_MS + hours * 3600000);

function topic(number, opts = {}) {
  const item = {
    number,
    title: opts.title === undefined ? '话题 ' + number : opts.title,
    state: opts.state || 'open',
    user: opts.login === undefined ? 'alice' : opts.login,
    labels: opts.labels || [],
    comments: opts.comments === undefined ? 0 : opts.comments,
    created_at: opts.created_at === undefined ? at(1) : opts.created_at,
    updated_at: opts.updated_at === undefined ? opts.created_at === undefined ? at(1) : opts.created_at : opts.updated_at,
    closed_at: opts.closed_at === undefined ? null : opts.closed_at,
    draft: !!opts.draft,
    pull_request: opts.pull === undefined ? null : { merged_at: opts.merged_at === undefined ? null : opts.merged_at },
  };
  item.html_url = 'html_url' in opts ? opts.html_url : null;
  return item;
}

function comment(id, opts = {}) {
  return {
    id,
    type: opts.type || 'issue',
    author: opts.author === undefined ? 'bob' : opts.author,
    authorAvatar: opts.avatar === undefined ? null : opts.avatar,
    body: opts.body === undefined ? '评论 ' + id : opts.body,
    bodyTruncated: !!opts.bodyTruncated,
    createdAt: opts.createdAt === undefined ? at(2) : opts.createdAt,
    updatedAt: opts.updatedAt === undefined ? opts.createdAt === undefined ? at(2) : opts.createdAt : opts.updatedAt,
    htmlUrl: opts.htmlUrl === undefined ? null : opts.htmlUrl,
    review: null,
  };
}

function listResult(items) {
  return { ok: true, source: 'network', fresh: true, fetchedAt: 0, page: 1, perPage: 25, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, items };
}
const commentsResult = (items) => listResult(items);

/* ======================================================================
 * 模块 API
 * ====================================================================== */
test('模块 API：ZC.register 恰一处、init 后命名空间齐全、init 可重复调用', () => {
  const ns = bootNamespace();
  /* T069 起新增 isBot（bot 判定口径唯一出口，48-filters「隐藏机器人」消费）——加法性适配 */
  assert.deepEqual(Object.keys(ns).sort(), ['MAX_ENTRIES', 'SUMMARY_MAX', 'build', 'create', 'isBot']);
  assert.equal(ns.MAX_ENTRIES, 100, '活动池上限与规格 §8 一致');
  assert.equal(ns.SUMMARY_MAX, 120);
  assert.equal(ns.isBot('dependabot[bot]'), true, 'isBot：[bot] 后缀');
  assert.equal(ns.isBot('Dependabot'), true, 'isBot：已知基名不区分大小写');
  assert.equal(ns.isBot({ login: 'github-actions[bot]' }), true, 'isBot：对象形取 login');
  assert.equal(ns.isBot('alice'), false, 'isBot：普通人名不算');
  assert.equal(ns.isBot('my-dependabot'), false, 'isBot：基名须全名精确，前缀不算');
  assert.equal(ns.isBot(null), false, 'isBot：缺失作者不算');
  const feed = ns.create();
  assert.deepEqual(Object.keys(feed).sort(), ['entries', 'push', 'reset', 'stats']);
  assert.equal(feed.entries().length, 0);
  assert.equal((SOURCE.match(/ZC\.register\(/g) || []).length, 1, '分片只登记一次');
});

/* ======================================================================
 * 聚合基本形状
 * ====================================================================== */
test('聚合：话题与评论各归一条，形状统一，stats 计数正确，时间倒序', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  assert.equal(feed.push('list', listResult([topic(7, { comments: 3, labels: [{ name: 'bug' }, 'ui'], created_at: at(1) })])), 1);
  assert.equal(feed.push('comments', commentsResult([comment(501, { createdAt: at(9) })]), { issue: 7 }), 1);
  const entries = feed.entries();
  assert.equal(entries.length, 2);
  assert.equal(entries[0].kind, 'comment', '评论（12-02+9h）比话题（12-01+1h）新，在前');
  assert.equal(entries[1].kind, 'topic');
  const t = entries[1];
  assert.equal(t.key, 'topic:7');
  assert.equal(t.id, 7);
  assert.equal(t.issue, 7);
  assert.equal(t.isPull, false);
  assert.equal(t.status, 'open');
  assert.equal(t.merged, null);
  assert.equal(t.draft, false);
  assert.equal(t.actor, 'alice');
  assert.equal(t.bot, false);
  assert.equal(t.title, '话题 7');
  assert.equal(t.summary, '');
  assert.equal(t.url, null);
  assert.deepEqual(plain(t.labels), ['bug', 'ui']);
  assert.equal(t.comments, 3);
  assert.deepEqual(plain(t.target), { kind: 'topic', number: 7 });
  assert.equal(typeof t.atMs, 'number');
  assert.ok(t.atMs > 0);
  assert.equal(t.atText, at(1));
  const c = entries[0];
  assert.equal(c.key, 'comment:501');
  assert.equal(c.issue, 7);
  assert.equal(c.summary, '评论 501');
  assert.equal(c.isPull, false);
  assert.equal(c.status, null);
  assert.deepEqual(plain(c.target), { kind: 'comment', issue: 7, commentId: 501 });
  const stats = feed.stats();
  assert.equal(stats.total, 2);
  assert.equal(stats.topics, 1);
  assert.equal(stats.comments, 1);
  assert.equal(stats.bots, 0);
  assert.equal(stats.duplicates, 0);
  assert.equal(stats.dropped, 0);
  assert.equal(stats.skipped, 0);
});

/* ======================================================================
 * 去重（卡面举证：重叠页只显示一次）
 * ====================================================================== */
test('去重：同一页 push 两次只显示一次', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  const page = listResult([topic(1), topic(2), topic(3)]);
  assert.equal(feed.push('list', page), 3);
  assert.equal(feed.push('list', page), 0, '全部命中已存在的键');
  assert.equal(feed.entries().length, 3);
  assert.equal(feed.stats().duplicates, 3);
});

test('去重：列表页因更新漂移重叠，重叠话题只显示一次', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  const page1 = listResult(Array.from({ length: 25 }, (_, i) => topic(i + 1)));
  const page2 = listResult(Array.from({ length: 18 }, (_, i) => topic(13 + i)));
  assert.equal(feed.push('list', page1), 25);
  assert.equal(feed.push('list', page2), 5, '18 条中 13 条是重叠，只新增 5 条');
  const entries = feed.entries();
  assert.equal(entries.length, 30, '重叠的 13 个话题只显示一次');
  assert.deepEqual(plain(entries.map((e) => e.id).sort((a, b) => a - b)), Array.from({ length: 30 }, (_, i) => i + 1));
  assert.equal(new Set(entries.map((e) => e.key)).size, 30, '键无重复');
  assert.equal(feed.stats().duplicates, 13);
});

test('去重：评论分页重叠只显示一次，target 仍指向所属帖', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  const page1 = commentsResult(Array.from({ length: 10 }, (_, i) => comment(100 + i, { createdAt: at(i + 1) })));
  const page2 = commentsResult(Array.from({ length: 10 }, (_, i) => comment(105 + i, { createdAt: at(i + 6) })));
  feed.push('comments', page1, { issue: 12 });
  feed.push('comments', page2, { issue: 12 });
  const entries = feed.entries();
  assert.equal(entries.length, 15, '重叠的 5 条只显示一次');
  assert.equal(new Set(entries.map((e) => e.target.commentId)).size, 15);
  entries.forEach((e) => {
    assert.equal(e.kind, 'comment');
    assert.equal(e.target.issue, 12, '跳转目标一律是所属帖 12');
  });
});

test('去重：同键后到的新数据覆盖旧条目（状态刷新），条数不变', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('list', listResult([topic(7, { state: 'open', created_at: at(1) })]));
  feed.push('list', listResult([topic(7, { state: 'closed', created_at: at(1) })]));
  const entries = feed.entries();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].status, 'closed', '保留后到的最新状态');
  assert.equal(feed.stats().duplicates, 1);
});

/* ======================================================================
 * 机器人
 * ====================================================================== */
test('机器人：[bot] 后缀与已知基名标记 bot:true，大小写不敏感，非精确匹配不算', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('comments', commentsResult([
    comment(1, { author: 'github-actions[bot]' }),
    comment(2, { author: 'Dependabot' }),
    comment(3, { author: 'CODECOV' }),
    comment(4, { author: 'alice' }),
    comment(5, { author: 'my-dependabot' }),
    comment(6, { author: 'someone-bot' }),
    comment(7, { author: null }),
  ]), { issue: 3 });
  const byId = new Map(feed.entries().map((e) => [e.id, e]));
  assert.equal(byId.get(1).bot, true);
  assert.equal(byId.get(2).bot, true, '已知基名表精确匹配');
  assert.equal(byId.get(3).bot, true, '匹配与整体大小写无关');
  assert.equal(byId.get(4).bot, false);
  assert.equal(byId.get(5).bot, false, '基名表是全名精确匹配，前缀不算');
  assert.equal(byId.get(6).bot, false, '没有 [bot] 后缀的普通名字不算');
  assert.equal(byId.get(7).bot, false, '作者缺失不算机器人');
  assert.equal(feed.stats().bots, 3);
});

test('机器人：filterBots 默认 false（标而不剔），开启才剔除并计数', () => {
  const ns = bootNamespace();
  const kept = ns.create();
  kept.push('comments', commentsResult([comment(1, { author: 'dependabot[bot]' }), comment(2, { author: 'alice' })]), { issue: 5 });
  assert.equal(kept.entries().length, 2, '默认保留并标记');
  assert.equal(kept.entries().find((e) => e.id === 1).bot, true);
  const feed = ns.create({ filterBots: true });
  feed.push('comments', commentsResult([comment(1, { author: 'dependabot[bot]' }), comment(2, { author: 'alice' })]), { issue: 5 });
  const entries = feed.entries();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].actor, 'alice');
  const stats = feed.stats();
  assert.equal(stats.filterBots, true);
  assert.equal(stats.botsFiltered, 1);
});

/* ======================================================================
 * 纯文本摘要
 * ====================================================================== */
test('摘要：Markdown 标记剥离成单行纯文本', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('comments', commentsResult([
    comment(1, { body: '# 标题\n\n**粗** 与 ~~删~~ 及 `码` 尾' }),
    comment(2, { body: '- 项一\n- 项二\n\n1. 第一\n2. 第二' }),
    comment(3, { body: '> 引用内容\n\n---' }),
    comment(4, { body: 'snake_case 保留 与 _斜体_ 去除' }),
    comment(5, { body: '```js\nvar x = 1;\n```\n\n普通文字' }),
    comment(6, { body: '| A | B |\n| --- | --- |\n| 1 | 2 |' }),
  ]), { issue: 8 });
  const byId = new Map(feed.entries().map((e) => [e.id, e]));
  assert.equal(byId.get(1).summary, '标题 粗 与 删 及 码 尾');
  assert.equal(byId.get(2).summary, '项一 项二 第一 第二');
  assert.equal(byId.get(3).summary, '引用内容', '引用标记与水平线都去掉');
  assert.equal(byId.get(4).summary, 'snake_case 保留 与 斜体 去除', '成词下划线保留，强调下划线去掉');
  assert.equal(byId.get(5).summary, 'var x = 1; 普通文字', '围栏标记行丢弃，代码内容按文本保留');
  assert.equal(byId.get(6).summary, 'A B 1 2', '表格拆成文字，分隔行丢弃');
  const all = byId.get(1).summary + byId.get(2).summary + byId.get(3).summary;
  assert.ok(!/[#*`~>|]/.test(all), '标记字符不出现');
});

test('摘要：链接只留文字、图片只留 alt，都不展开 URL；裸地址按字面文本保留', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('comments', commentsResult([
    comment(1, { body: '见 [说明文档](' + PREFIX + 'blob/main/README.md) 即可' }),
    comment(2, { body: '截图 ![界面](https://img.example.net/a.png) 在楼下' }),
    comment(3, { body: '去 https://forum.example.org/t/123 看看' }),
    comment(4, { body: '坏链接 [x](' }),
    comment(5, { body: '![](https://img.example.net/b.png) 无字图' }),
  ]), { issue: 2 });
  const byId = new Map(feed.entries().map((e) => [e.id, e]));
  assert.equal(byId.get(1).summary, '见 说明文档 即可');
  assert.ok(!byId.get(1).summary.includes('git' + 'hub'), '链接目标不进摘要');
  assert.equal(byId.get(2).summary, '截图 界面 在楼下');
  assert.ok(!byId.get(2).summary.includes('example.net'), '图片地址不进摘要');
  assert.equal(byId.get(3).summary, '去 https://forum.example.org/t/123 看看', '裸地址是正文里的字面文本，原样保留');
  assert.equal(byId.get(4).summary, '坏链接 x', '未闭合链接的目标连同后半段一律丢弃，只剩文字');
  assert.equal(byId.get(5).summary, '无字图', '空 alt 的图片整体消失');
});

test('摘要：原始 HTML 标签丢弃，实体按字面保留，产物不含 ASCII 角括号（残留全角化）', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('comments', commentsResult([
    comment(1, { body: '<b>粗</b> 与 <script>alert(1)</script> 尾' }),
    comment(2, { body: '实体 &amp; 与 &lt;tag&gt; 原样' }),
    comment(3, { body: '比较 1 < 2 与 <https://x.example/a> 自动链接' }),
  ]), { issue: 4 });
  const byId = new Map(feed.entries().map((e) => [e.id, e]));
  assert.equal(byId.get(1).summary, '粗 与 alert(1) 尾', '标签壳丢弃，文字保留');
  assert.ok(!byId.get(1).summary.includes('<') && !byId.get(1).summary.includes('>'), '产物不含 ASCII 角括号');
  assert.equal(byId.get(2).summary, '实体 &amp; 与 &lt;tag&gt; 原样', '实体是纯文本：不二次解码、也不做转义产物');
  assert.equal(byId.get(3).summary, '比较 1 ＜ 2 与 自动链接', '比较符全角化保留语义，自动链接目标整体丢弃');
});

/* A06 复核 FAIL（512ba73c4a35）后的硬不变量守卫：无论剥离器怎么被垫片构造绕过，
 * 标题与摘要的最终输出绝不包含 ASCII 的 < 与 >（残留一律全角化）。 */
test('硬不变量：恶意样本批（含 A06 三个复现反例）的摘要与标题都不含 < 与 >', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  const padding1 = '*'.repeat(300);
  const padding2 = '~'.repeat(300);
  const padding3 = '*'.repeat(250);
  const samples = [
    '<img onerror=alert(1) src=x' + padding1 + '>boom',          // A06 复现反例 1：垫片被输出端塌缩
    '<svg onload=alert(1)' + padding2 + '>boom',                  // A06 复现反例 2
    '<a href=' + padding3 + '><script>alert(1)</script>',         // A06 复现反例 3
    '<img onerror=alert(1) src=x>',
    '<svg onload=alert(1)>',
    '<script>alert(1)</script>',
    ']]><script>',
    '[x](javascript:alert(1))',
    '<a href="javascript:alert(1)">x</a>',
    '<'.repeat(3000) + 'x' + '>'.repeat(3000),                    // 超长嵌套角括号
    'a < b 与 c > d',                                             // 合法比较符：全角化保语义
  ];
  feed.push('comments', commentsResult(samples.map((body, i) => comment(700 + i, { body }))), { issue: 21 });
  // 同一批恶意串同时打在标题上（标题走同一道 zcActText 归一）
  feed.push('list', listResult(samples.map((title, i) => topic(800 + i, { title, created_at: at(3) }))));
  const entries = feed.entries();
  entries.forEach((e) => {
    assert.ok(e.summary.indexOf('<') === -1 && e.summary.indexOf('>') === -1, 'comment#' + e.id + ' 摘要含 ASCII 角括号: ' + e.summary);
    assert.ok(e.title.indexOf('<') === -1 && e.title.indexOf('>') === -1, 'topic#' + e.id + ' 标题含 ASCII 角括号: ' + e.title);
  });
  const byCid = new Map(entries.filter((e) => e.kind === 'comment').map((e) => [e.id, e]));
  assert.ok(!byCid.get(700).summary.includes('<img'), 'A06 反例 1 不再透出 img 标签: ' + byCid.get(700).summary);
  assert.ok(byCid.get(700).summary.includes('＜img'), '残留角括号全角化保文字: ' + byCid.get(700).summary);
  assert.ok(byCid.get(700).summary.includes('boom'), '文字内容保留');
  assert.ok(byCid.get(701).summary.includes('＜svg'), 'A06 反例 2 同样全角化');
  assert.equal(byCid.get(703).summary, '', '完整形态的 img 标签被剥器整段丢弃，摘要为空');
  assert.equal(byCid.get(706).summary, ']]＞', '孤立 ]]> 的 > 按字面文本全角化保留');
  assert.ok(byCid.get(709).summary.includes('＜'), '超长嵌套角括号全部全角化');
  assert.equal(byCid.get(710).summary, 'a ＜ b 与 c ＞ d', '合法比较符全角化保语义');
  const byTid = new Map(entries.filter((e) => e.kind === 'topic').map((e) => [e.id, e]));
  assert.ok(byTid.get(800).title.includes('＜img'), '标题路径同一道全角化');
  assert.ok(byTid.get(800).title.indexOf('<') === -1 && byTid.get(800).title.indexOf('>') === -1);
});

test('硬不变量：截断在全角化之后按字符数计算，120 上限内无 ASCII 角括号', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('comments', commentsResult([comment(1, { body: '<'.repeat(300) + '正文在最后' })]), { issue: 6 });
  const e = feed.entries()[0];
  assert.equal(e.summary.length, 120, '全角化后仍按字符数截断');
  assert.ok(e.summary.endsWith('…'));
  assert.equal(e.truncated, true);
  assert.ok(e.summary.indexOf('<') === -1 && e.summary.indexOf('>') === -1);
  assert.ok(e.summary.indexOf('正文') === -1, '全角化计长在前，300 个角括号截断时正文已超窗');
});

test('硬不变量：bidi／零宽控制字符在折叠层直接丢弃（堵方向重排视觉欺骗）', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('comments', commentsResult([
    comment(1, { body: '反\u202E排序\u202C还原\u200B混排\uFEFF收尾' }),
    comment(2, { body: '隔离\u2066括号\u2069效果' }),
  ]), { issue: 9 });
  const byId = new Map(feed.entries().map((e) => [e.id, e]));
  assert.equal(byId.get(1).summary, '反排序还原混排收尾', 'bidi 覆写与零宽字符不留痕');
  assert.equal(byId.get(2).summary, '隔离括号效果', 'bidi 隔离符同样丢弃');
  feed.entries().forEach((e) => {
    for (let i = 0; i < e.summary.length; i += 1) {
      const code = e.summary.charCodeAt(i);
      assert.ok(!(code >= 8203 && code <= 8207) && !(code >= 8234 && code <= 8238) && !(code >= 8288 && code <= 8297) && code !== 65279, '不含 bidi／零宽字符');
    }
  });
});

test('摘要：120 字符上限，超出截断以 … 结尾并标 truncated', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('comments', commentsResult([comment(1, { body: '字'.repeat(300) })]), { issue: 6 });
  feed.push('list', listResult([topic(2, { title: '标'.repeat(300) })]));
  const entries = feed.entries();
  const c = entries.find((e) => e.kind === 'comment');
  const t = entries.find((e) => e.kind === 'topic');
  assert.equal(c.summary.length, 120);
  assert.equal(c.summary.slice(0, 119), '字'.repeat(119));
  assert.ok(c.summary.endsWith('…'));
  assert.equal(c.truncated, true);
  assert.equal(t.title.length, 120);
  assert.equal(t.truncated, true);
  const short = ns.create();
  short.push('comments', commentsResult([comment(3, { body: '短' })]), { issue: 6 });
  assert.equal(short.entries()[0].truncated, false);
});

test('摘要：空白折叠成单行，控制字符清除；非字符串正文落空串不抛', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('comments', commentsResult([
    comment(1, { body: 'a\n\n  b\t\tc\u0007d\u00a0e' }),
    comment(2, { body: null }),
    comment(3, { body: '' }),
  ]), { issue: 9 });
  const byId = new Map(feed.entries().map((e) => [e.id, e]));
  assert.equal(byId.get(1).summary, 'a b c d e');
  assert.equal(byId.get(2).summary, '');
  assert.equal(byId.get(3).summary, '');
  feed.entries().forEach((e) => {
    for (let i = 0; i < e.summary.length; i += 1) {
      assert.ok(e.summary.charCodeAt(i) >= 32 && e.summary.charCodeAt(i) !== 127, '不含控制字符');
    }
  });
});

/* ======================================================================
 * 跳转目标（卡面举证：跳转目标准确）
 * ====================================================================== */
test('跳转：评论 target 指向所属帖而非别处；所属帖号逐条解析（条目 issueNumber 优先、meta 回退），皆无的逐条跳过', () => {
  /* 2026-12-28 参考对齐：全仓最新评论每条各属一帖（条目 issueNumber），批次 meta.issue 仍是
     开帖评论页的回退来源；两者皆无的那一条逐条跳过（不再整批）。 */
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('comments', commentsResult([comment(900), comment(901)]), { issue: 41 });
  feed.push('comments', commentsResult([comment(902)]), { issue: 99 });
  feed.push('comments', commentsResult([comment(903)]));
  feed.push('comments', commentsResult([comment(904)]), { issue: 0 });
  feed.push('comments', commentsResult([comment(905)]), { issue: 'x' });
  feed.push('comments', commentsResult([comment(906)]), null);
  feed.push('comments', commentsResult([
    Object.assign(comment(907), { issueNumber: 77 }),
    Object.assign(comment(908), { issueNumber: 0 }),
  ]), null);   /* 条目自带 issueNumber：77 收录、0 跳过 */
  const entries = feed.entries();
  assert.equal(entries.length, 4, '旧语义的 4 条无帖号评论逐条跳过；issueNumber=77 的收录');
  const targets = new Map(entries.map((e) => [e.id, e.target]));
  assert.deepEqual(plain(targets.get(900)), { kind: 'comment', issue: 41, commentId: 900 });
  assert.deepEqual(plain(targets.get(901)), { kind: 'comment', issue: 41, commentId: 901 });
  assert.deepEqual(plain(targets.get(902)), { kind: 'comment', issue: 99, commentId: 902 });
  assert.deepEqual(plain(targets.get(907)), { kind: 'comment', issue: 77, commentId: 907 }, '条目 issueNumber 优先');
  assert.equal(feed.stats().skipped, 5, '逐条跳过（903／904／905／906／908）');
});

test('跳转：外链只保留以本仓库前缀开头的 html_url，其余置 null', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('list', listResult([
    topic(1, { html_url: PREFIX + 'issues/1' }),
    topic(2, { html_url: 'https://evil.example/issues/2' }),
    topic(3, { html_url: EVIL + '/ByteRax/zcode-token-usage-statusbar/issues/3' }),
    topic(4, {}),
  ]));
  const byNumber = new Map(feed.entries().map((e) => [e.id, e]));
  assert.equal(byNumber.get(1).url, PREFIX + 'issues/1', '本仓库前缀保留');
  assert.equal(byNumber.get(2).url, null);
  assert.equal(byNumber.get(3).url, null, '前缀逐字符匹配，伪装域名不算');
  assert.equal(byNumber.get(4).url, null, '数据没带外链就是 null');
});

/* ======================================================================
 * 话题状态
 * ====================================================================== */
test('话题状态：closed 与 merged 分开，draft／unknown／缺 pull_request 覆盖', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('list', listResult([
    topic(1),
    topic(2, { state: 'closed' }),
    topic(3, { state: 'closed', pull: true, merged_at: at(5) }),
    topic(4, { state: 'closed', pull: true, merged_at: null }),
    topic(5, { pull: true, draft: true }),
    topic(6, { state: 'weird' }),
    topic(7, { pull: true, merged_at: at(5), login: null }),
  ]));
  const byId = new Map(feed.entries().map((e) => [e.id, e]));
  assert.equal(byId.get(1).status, 'open');
  assert.equal(byId.get(1).merged, null, '普通议题没有 merged 语义');
  assert.equal(byId.get(2).status, 'closed');
  assert.equal(byId.get(2).merged, null);
  assert.equal(byId.get(3).status, 'merged', 'closed 且带 merged_at 才是 merged');
  assert.equal(byId.get(3).merged, true);
  assert.equal(byId.get(3).isPull, true);
  assert.equal(byId.get(4).status, 'closed', '缺 merged_at 不猜 merged');
  assert.equal(byId.get(4).merged, false);
  assert.equal(byId.get(5).status, 'open');
  assert.equal(byId.get(5).draft, true);
  assert.equal(byId.get(6).status, 'unknown');
  assert.equal(byId.get(7).actor, null);
  assert.equal(byId.get(7).bot, false);
});

test('评论只取 type==="issue"，type==="review" 的审阅行丢弃', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('comments', commentsResult([
    comment(1, { type: 'issue' }),
    comment(2, { type: 'review' }),
    comment(3),
  ]), { issue: 5 });
  assert.deepEqual(plain(feed.entries().map((e) => e.id)), [1, 3]);
  assert.equal(feed.stats().skipped, 1);
});

/* ======================================================================
 * 排序与上限
 * ====================================================================== */
test('排序：时间倒序，解析失败的排最后，同刻按类型加 ID 稳定', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('list', listResult([
    topic(1, { created_at: at(3) }),
    topic(2, { created_at: at(1) }),
    topic(3, { created_at: 'not-a-date', updated_at: '也不行' }),
  ]));
  feed.push('comments', commentsResult([
    comment(10, { createdAt: at(2) }),
    comment(11, { createdAt: at(3) }),
    comment(12, { createdAt: '垃圾' }),
  ]), { issue: 1 });
  assert.deepEqual(
    plain(feed.entries().map((e) => e.key)),
    ['comment:11', 'topic:1', 'comment:10', 'topic:2', 'comment:12', 'topic:3'],
    '同刻评论在话题前；解析失败的两条按类型加 ID 垫底'
  );
});

test('上限：默认 100 条，超出丢最旧并计数；maxEntries 可调、非法回默认、防呆封顶', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  const items = Array.from({ length: 120 }, (_, i) => topic(i + 1, { created_at: iso(BASE_MS + (i + 1) * 60000) }));
  assert.equal(feed.push('list', listResult(items)), 120);
  const entries = feed.entries();
  assert.equal(entries.length, 100);
  assert.equal(entries[0].id, 120, '最新在前');
  assert.equal(entries[99].id, 21);
  assert.ok(!entries.some((e) => e.id === 20), '最旧的 20 条被丢');
  const stats = feed.stats();
  assert.equal(stats.dropped, 20);
  assert.equal(stats.max, 100);

  const small = ns.create({ maxEntries: 5 });
  small.push('list', listResult(items));
  assert.equal(small.entries().length, 5);
  assert.equal(small.entries()[0].id, 120, '只留最新的 5 条');
  assert.equal(ns.create({ maxEntries: 0 }).stats().max, 100, '非法值回默认');
  assert.equal(ns.create({ maxEntries: 'x' }).stats().max, 100);
  assert.equal(ns.create({ maxEntries: 99999 }).stats().max, 1000, '防呆硬上限');
});

/* ======================================================================
 * 容错与状态管理
 * ====================================================================== */
test('容错：ok:false、缺字段、非对象、未知 kind 一律跳过不抛', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  assert.equal(feed.push('list', { ok: false, error: 'rate_limited' }), 0);
  assert.equal(feed.push('list', { ok: false, error: 'x', degraded: { code: 'rate_limited', retryable: true } }), 0, '缓存回退与降级附件同样跳过');
  assert.equal(feed.push('list', null), 0);
  assert.equal(feed.push('list', undefined), 0);
  assert.equal(feed.push('list', 'junk'), 0);
  assert.equal(feed.push('list', {}), 0);
  assert.equal(feed.push('list', { ok: true }), 0, '缺 items 数组');
  assert.equal(feed.push('list', { ok: true, items: 'x' }), 0);
  assert.equal(feed.push('bogus', listResult([topic(1)])), 0, '未知 kind 直接忽略');
  assert.equal(feed.push('comments', listResult([comment(1)])), 0, 'comments 缺 meta 且条目无 issueNumber：逐条跳过');
  assert.equal(feed.push('list', listResult([{ nope: 1 }, topic(2), null, { number: -3 }, { number: 1.5 }])), 1, '坏条目逐条跳过');
  assert.equal(feed.stats().skipped, 13);
  assert.equal(feed.entries().length, 1);
  assert.equal(feed.entries()[0].id, 2);
});

test('build：纯函数一次性聚合，状态独立，支持 options', () => {
  const ns = bootNamespace();
  const sources = [
    { kind: 'list', result: listResult([topic(1, { created_at: at(1) }), topic(2, { created_at: at(3), login: 'dependabot' })]) },
    { kind: 'comments', result: commentsResult([comment(5, { createdAt: at(2) })]), meta: { issue: 1 } },
    { kind: 'comments', result: commentsResult([Object.assign(comment(6), { issueNumber: 9 })]), meta: null },
    null,
  ];
  const entries = ns.build(sources);
  assert.deepEqual(plain(entries.map((e) => e.key)), ['topic:2', 'comment:5', 'comment:6', 'topic:1'], '条目 issueNumber 使 meta:null 批也能收录');
  const filtered = ns.build(sources, { filterBots: true });
  assert.deepEqual(plain(filtered.map((e) => e.key)), ['comment:5', 'comment:6', 'topic:1'], '机器人被过滤');
  assert.equal(ns.build(sources).length, 4, '多次 build 互不影响');
  assert.equal(ns.build([]).length, 0);
  assert.equal(ns.build(undefined).length, 0);
});

test('reset：清空条目与累计计数，之后可继续使用', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('list', listResult([topic(1)]));
  feed.push('list', listResult([topic(1)]));
  feed.reset();
  assert.equal(feed.entries().length, 0);
  const stats = feed.stats();
  assert.equal(stats.total, 0);
  assert.equal(stats.duplicates, 0);
  assert.equal(stats.dropped, 0);
  assert.equal(stats.skipped, 0);
  assert.equal(feed.push('list', listResult([topic(2)])), 1, 'reset 后可继续');
});

test('entries：返回拷贝，改动不影响池内状态；target 也单独拷贝', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('list', listResult([topic(1, { labels: ['a'] })]));
  const first = feed.entries();
  first[0].title = '改掉';
  first[0].labels.push('b');
  first[0].target.number = 999;
  const second = feed.entries();
  assert.equal(second[0].title, '话题 1');
  assert.deepEqual(plain(second[0].labels), ['a']);
  assert.equal(second[0].target.number, 1);
});

test('形状容错：user／labels 的对象与字符串两态都收，评论 author 同理', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('list', listResult([
    Object.assign(topic(1), { user: { login: 'carol', avatar_url: 'https://img.example/u.png' } }),
    Object.assign(topic(2), { user: null }),
  ]));
  feed.push('comments', commentsResult([
    Object.assign(comment(10), { author: { login: 'dave' } }),
  ]), { issue: 1 });
  const byId = new Map(feed.entries().map((e) => [e.id, e]));
  assert.equal(byId.get(1).actor, 'carol', '对象形取 login');
  assert.equal(byId.get(1).authorAvatar, 'https://img.example/u.png');
  assert.equal(byId.get(2).actor, null);
  assert.equal(byId.get(2).authorAvatar, null, '字符串登录名不当头像用');
  assert.equal(byId.get(10).actor, 'dave');
});

/* ======================================================================
 * 分片静态守卫（与骨架守卫同口径）
 * ====================================================================== */
/* 剥注释（保留换行），字符串与模板字面量保留；口径同 tests/community-view-skeleton.test.cjs */
function stripComments(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
    } else if (c === '/' && d === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out.push('\n');
        i += 1;
      }
      i += 2;
      out.push(' ');
    } else if (c === '\'' || c === '"' || c === '`') {
      const quote = c;
      out.push(c);
      i += 1;
      while (i < src.length && src[i] !== quote) {
        if (src[i] === '\\') { out.push(src[i], src[i + 1]); i += 2; continue; }
        out.push(src[i]);
        i += 1;
      }
      out.push(quote);
      i += 1;
    } else {
      out.push(c);
      i += 1;
    }
  }
  return out.join('');
}

test('分片顶层只有声明与一行 ZC.register(，无禁用接口、无定时器、无存储', () => {
  const CODE = stripComments(SOURCE);
  const allowed = /^ {4}(?:var [A-Za-z_$][\w$]* = (?:\{|\[|"|'|`|\d|true\b|false\b|null\b)|function [A-Za-z_$][\w$]*\(|\};?|\];?|\)|"use strict";|window\.ZC = ZC;|ZC\.register\()/;
  const offenders = [];
  CODE.split('\n').forEach((line, index) => {
    if (!/^ {4}\S/.test(line)) return;
    if (!allowed.test(line)) offenders.push((index + 1) + ': ' + line.trim().slice(0, 70));
  });
  assert.deepEqual(offenders, [], '顶层出现声明以外的语句');
  const forbidden = [
    [/\beval\s*\(/, 'eval'], [/new\s+Function\s*\(/, 'new Function'],
    [/\binnerHTML\b/, 'innerHTML'], [/insertAdjacentHTML/, 'insertAdjacentHTML'],
    [/\bfetch\s*\(/, 'fetch'], [/\bXMLHttpRequest\b/, 'XMLHttpRequest'], [/\bWebSocket\b/, 'WebSocket'],
    [/\bimport\s*\(/, '动态 import'], [/\brequire\s*\(/, 'require'],
    [/\bsetTimeout\b/, 'setTimeout'], [/\bsetInterval\b/, 'setInterval'], [/requestAnimationFrame/, 'requestAnimationFrame'],
    [/\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/, '浏览器存储'],
    [/javascript:/i, '伪协议字面量'], [/document\./, 'document 访问（纯逻辑模块零 DOM）'],
  ];
  const hits = forbidden.filter(([re]) => re.test(CODE)).map(([, name]) => name);
  assert.deepEqual(hits, [], '出现禁用接口: ' + hits.join('、'));
});

test('分片源码不出现连续仓库外链、协议串、帖号与参考仓库痕迹（含注释）', () => {
  assert.ok(!/github\.com/i.test(SOURCE), '分片源码不出现连续仓库域名字面量');
  assert.ok(!/https?:\/\//.test(SOURCE), '分片源码不出现完整协议串字面量');
  assert.ok(!/(?<!\w)161(?!\w)/.test(SOURCE), '分片源码不出现孤立帖号');
  assert.ok(!/#161\b/.test(SOURCE), '分片源码不出现帖号引用');
  assert.ok(!/elvisc06|antigravity/i.test(SOURCE), '分片源码不出现参考仓库痕迹');
});

/* ======================================================================
 * 整页装配联动
 * ====================================================================== */
test('整页装配：56 分片参与拼接、脚本可解析、boot 后模块在册且不改挂载点', async () => {
  const H = require('./helpers/community-view-harness.cjs');
  const { html, parts } = H.assemble();
  assert.ok(parts.includes('56-activity.js'), '分片参与拼接');
  assert.ok(parts.indexOf('56-activity.js') > parts.indexOf('53-nav-toggle.js'), '排在 nav-toggle 之后');
  assert.ok(parts.indexOf('56-activity.js') < parts.indexOf('60-composer.js'), '排在 composer 之前');
  assert.equal((html.match(/<script>/g) || []).length, 1, '仍是单 script 文档');
  const script = H.extractScript(html);
  assert.doesNotThrow(() => new vm.Script(script, { filename: 'community-activity-assembled.js' }), '拼接脚本可解析');
  assert.ok(!/github\.com/i.test(html) && !/https?:\/\//.test(html), '拼接文档无敏感字面量');

  const view = await H.boot({ community_list: { ok: true, items: [] }, community_ready: { ok: true } });
  const entry = view.zc.modules.find((m) => m.name === 'activity');
  assert.ok(entry, 'activity 模块经 boot 在册');
  assert.equal(typeof view.zc.activity.build, 'function');
  assert.equal(typeof view.zc.activity.create, 'function');
  /* 并行路会增删／挪动顶层槽位（#zc-resilience 韧性条、#zc-quick 挪左列等）：
     本路只钉「既有槽位的相对次序不变」——原序表作为子序列出现即可，插入位不钉 */
  const isSubsequence = (needle, hay) => {
    let i = 0;
    for (const id of hay) { if (id === needle[i]) i += 1; }
    return i === needle.length;
  };
  assert.ok(isSubsequence(MOUNT_IDS.filter((id) => id !== 'zc-quick'), view.mountOrder()), '纯逻辑模块不改既有槽位相对次序（并行路新增槽位不限）');
  const feed = view.zc.activity.create();
  feed.push('list', listResult([topic(5, { created_at: at(1) })]));
  assert.equal(feed.entries()[0].target.number, 5, 'boot 之后纯逻辑可直接使用');
});

/* T054 复核补充：120 上限按码点计，截断点不在代理对中间下刀（emoji 边界） */
test('硬不变量补充：120 上限按码点计，emoji 不会被截成孤立代理码元', () => {
  const ns = bootNamespace();
  const feed = ns.create();
  feed.push('comments', commentsResult([comment(1, { body: '👍'.repeat(100) })]), { issue: 6 });
  feed.push('list', listResult([
    topic(2, { title: '评'.repeat(119) + '👍' + '尾'.repeat(10) }),   // 截断点恰落在代理对上
    topic(3, { title: '👍'.repeat(50) }),                              // 50 个码点，不触发截断
  ]));
  const entries = feed.entries();
  const byId = new Map(entries.map((e) => [e.id, e]));
  const c = byId.get(1);
  assert.equal(Array.from(c.summary).length, 100, '100 个码点未超 120 上限，原样保留');
  assert.equal(c.truncated, false);
  const t2 = byId.get(2);
  assert.equal(t2.truncated, true);
  const t2Points = Array.from(t2.title);
  assert.equal(t2Points.length, 120, '按码点截到 119＋…');
  assert.ok(t2.title.endsWith('…'));
  assert.ok(t2.title.indexOf('👍') === -1, '边界上的 emoji 整个丢弃而非切成半个');
  assert.ok(t2.title.indexOf('尾') === -1, '被截掉的字符不残留');
  for (const ch of t2Points) {
    const code = ch.codePointAt(0);
    assert.ok(!(code >= 0xD800 && code <= 0xDBFF) && !(code >= 0xDC00 && code <= 0xDFFF), '不残留孤立代理码元');
  }
  const t3 = byId.get(3);
  assert.equal(Array.from(t3.title).length, 50);
  assert.equal(t3.truncated, false);
});
