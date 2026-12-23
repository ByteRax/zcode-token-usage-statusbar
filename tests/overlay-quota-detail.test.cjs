'use strict';
/* 套餐额度消耗明细 · 纯逻辑分片测试
 * 覆盖：范围窗口、summary 归一化（null 传播/超额/秒→毫秒）、信封校验、分类映射、
 * 对照行（差值恒不计算）、CSV 防公式注入、记录导出行（只含元数据）、历史序列归一化、
 * 快照热力（缺失/零/值/部分/异常 + 月网格）、状态与原因文案。无 DOM、无网络、无真库。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const CORE = readOverlayPart('05-quota-detail-core.js');
const ctx = {};
vm.runInNewContext(CORE, ctx, { filename: '05-quota-detail-core.js' });
const C = ctx.ZuQuotaDetailCore;
assert.ok(C && typeof C.rangeWindow === 'function', 'core 分片应导出 ZuQuotaDetailCore');

/* ---------- 范围窗口 ---------- */

test('rangeWindow: today/7d/30d 按本机自然日，首尾两天含、toMs 排他', () => {
  const now = new Date(2026, 10, 15, 18, 30).getTime();   // 2026-11-15 18:30 本地
  const t = C.rangeWindow('today', now);
  assert.equal(t.fromMs, new Date(2026, 10, 15, 0, 0, 0, 0).getTime());
  assert.equal(t.toMs, new Date(2026, 10, 16, 0, 0, 0, 0).getTime());
  const w7 = C.rangeWindow('7d', now);
  assert.equal(w7.fromMs, new Date(2026, 10, 9, 0, 0, 0, 0).getTime());
  assert.equal(w7.toMs, new Date(2026, 10, 16, 0, 0, 0, 0).getTime());
  const w30 = C.rangeWindow('30d', now);
  assert.equal(w30.fromMs, new Date(2026, 9, 17, 0, 0, 0, 0).getTime());
  assert.equal(w30.toMs, new Date(2026, 10, 16, 0, 0, 0, 0).getTime());
  assert.equal(w30.key, '30d');
  assert.equal(w7.key, '7d');
});

test('rangeWindow: all 传 (0, now)；未知范围回退 30d', () => {
  const now = 1770000000000;
  const a = C.rangeWindow('all', now);
  assert.deepEqual([a.fromMs, a.toMs, a.key], [0, now, 'all']);
  assert.equal(C.rangeWindow('nonsense', now).key, '30d');
});

/* ---------- summary 归一化 ---------- */

test('normSummary: null 传播（任一字段非有限数即 null），不从百分比反推', () => {
  const s = C.normSummary({ used: 3, limit: null, remaining: undefined, usedPct: '7', resetAtMs: 1769900000 });
  assert.equal(s.used, 3);
  assert.equal(s.limit, null);
  assert.equal(s.remaining, null);
  assert.equal(s.usedPct, null, '非数字 usedPct 不接受');
  assert.equal(s.resetAtMs, 1769900000000, '秒要换毫秒');
  assert.equal(C.normSummary(null), null);
  assert.equal(C.normSummary('x'), null);
});

test('normSummary: over 标记（显式或 used>limit）与 remainPct；0 与 100 合法', () => {
  assert.equal(C.normSummary({ used: 105, limit: 100, usedPct: 105, remaining: 0 }).over, true);
  assert.equal(C.normSummary({ used: 1, limit: 100, usedPct: 1, remaining: 99, over: false }).over, false);
  const z = C.normSummary({ used: 0, limit: 40, usedPct: 0, remaining: 40 });
  assert.equal(z.usedPct, 0);
  assert.equal(z.remainPct, 100);
  const full = C.normSummary({ used: 40, limit: 40, usedPct: 100, remaining: 0 });
  assert.equal(full.remainPct, 0);
  assert.equal(full.over, false);
});

test('clampPct 钳到 [0,100]，非数字为 null', () => {
  assert.equal(C.clampPct(120), 100);
  assert.equal(C.clampPct(-3), 0);
  assert.equal(C.clampPct(55.5), 55.5);
  assert.equal(C.clampPct(null), null);
  assert.equal(C.clampPct(Infinity), null);
});

/* ---------- 信封与对照 ---------- */

test('validReply/errText: ok===true 才放行；error 串提取', () => {
  assert.equal(C.validReply({ ok: true }), true);
  assert.equal(C.validReply({ ok: false, error: 'x' }), false);
  assert.equal(C.validReply(null), false);
  assert.equal(C.errText({ ok: false, error: 'boom' }), 'boom');
  assert.equal(C.errText({ ok: false }), null);
  assert.equal(C.errText('x'), null);
});

test('localEnvelope: disabled / unavailable / ready+data 三形态；失败原因取 reason（生产链路形状）', () => {
  const dis = C.localEnvelope({ ok: true, epoch: 1, status: 'disabled', reason: 'local_disabled' });
  assert.equal(dis.disabled, true);
  assert.equal(dis.reason, 'local_disabled');
  // Python 失败信封与主桥枚举结果都把原因放在 reason（此前只读 error，用户看到的是「输出异常」而不是真实原因）
  for (const reason of ['db_locked', 'db_missing', 'no_table', 'schema_changed', 'timeout', 'spawn_failed', 'too_large', 'bad_request', 'bad_output', 'account_changed']) {
    const bad = C.localEnvelope({ v: 1, ok: false, status: 'unavailable', reason, range: null, categories: [], coverage: null, data: null });
    assert.equal(bad.ok, false, reason);
    assert.equal(bad.status, 'unavailable', reason);
    assert.equal(bad.reason, reason, '原因原样保留：' + reason);
    assert.ok(C.reasonText(reason).zh, '原因有中文文案：' + reason);
  }
  assert.equal(C.localEnvelope({ ok: false, status: 'unavailable', reason: 'timeout' }).reason, 'timeout', '主桥超时枚举结果');
  assert.equal(C.localEnvelope({ ok: false, error: 'unknown action: quota-detail-local' }).reason, 'unknown action: quota-detail-local', '旧主进程的 error 文案兜底');
  assert.equal(C.localEnvelope(null).reason, 'bad_output', '无信封');
  const ok = C.localEnvelope({ ok: true, status: 'ready', categories: [{ id: 'web-reader' }], data: { rows: [] }, coverage: { firstMs: 1 } });
  assert.equal(ok.disabled, false);
  assert.deepEqual(ok.data, { rows: [] });
  assert.equal(ok.categories.length, 1);
});

test('byCategoryRows：Python 字典形状与数组形状都归一成 [{id,calls}]（独立审查发现的两端错位）', () => {
  const plain = (x) => JSON.parse(JSON.stringify(x));   // core 在 vm 上下文里求值，数组跨 realm
  // zusage.py tool-usage summary 实测：{"search-prime": 3, "web-reader": 1}
  const fromDict = plain(C.byCategoryRows({ 'search-prime': 3, 'web-reader': 1, bad: 'x' }));
  assert.deepEqual(fromDict, [{ id: 'search-prime', calls: 3 }, { id: 'web-reader', calls: 1 }]);
  const fromArr = plain(C.byCategoryRows([{ id: 'web-reader', calls: 2 }, { id: 'search-prime', calls: 5 }, { calls: 9 }, null]));
  assert.deepEqual(fromArr, [{ id: 'search-prime', calls: 5 }, { id: 'web-reader', calls: 2 }]);
  assert.deepEqual(plain(C.byCategoryRows([{ id: 'a', calls: 1 }, { id: 'b', calls: 1 }])), [{ id: 'a', calls: 1 }, { id: 'b', calls: 1 }], '同次数按 id 稳定排序');
  assert.deepEqual(plain(C.byCategoryRows(undefined)), []);
  assert.deepEqual(plain(C.byCategoryRows(null)), []);
  const env = C.localEnvelope({ ok: true, status: 'partial', data: { calls: 4, byCategory: { 'search-prime': 3, 'web-reader': 1 }, sessions: 2 } });
  assert.deepEqual(plain(env.data.byCategory), [{ id: 'search-prime', calls: 3 }, { id: 'web-reader', calls: 1 }], '信封里就地归一：下游 Array.isArray 判定成立');
  assert.equal(env.data.calls, 4, '其余字段不动');
  assert.equal(env.data.sessions, 2);
  const envArr = C.localEnvelope({ ok: true, status: 'ready', data: { byCategory: [{ id: 'x', calls: 2 }] } });
  assert.deepEqual(plain(envArr.data.byCategory), [{ id: 'x', calls: 2 }], '数组形状原样通过');
  const envRec = C.localEnvelope({ ok: true, status: 'ready', data: { rows: [], total: 0 } });
  assert.deepEqual(plain(envRec.data), { rows: [], total: 0 }, '没有 byCategory 的数据（记录页）不凭空加字段');
});

test('compareRows: 并集行、缺失侧 null、差值恒 null（归属未确认不计算）', () => {
  const rows = C.compareRows({ 'search-prime': 71, 'web-reader': null }, { 'search-prime': 26 });
  const byId = {};
  rows.forEach((r) => { byId[r.id] = r; });
  assert.equal(byId['search-prime'].server, 71);
  assert.equal(byId['search-prime'].local, 26);
  assert.equal(byId['search-prime'].delta, null);
  assert.equal(byId['web-reader'].server, null, '全 null 序列合计为 null');
  assert.equal(byId['web-reader'].local, null, '本机缺席恒 — 不是 0');
  assert.equal(byId['web-reader'].delta, null);
  assert.equal(C.compareRows(null, null).length, 0);
});

test('sumSeries: 全 null 返回 null 不返回 0；混合取非 null 之和', () => {
  assert.equal(C.sumSeries([null, null]), null);
  assert.equal(C.sumSeries([1, null, 2]), 3);
  assert.equal(C.sumSeries(undefined), null);
  assert.equal(C.sumSeries([]), null);
});

/* ---------- 分类映射 ---------- */

test('catMeta: 精确名单命中（色/双语/cls），未知中性灰', () => {
  const sp = C.catMeta('search-prime');
  assert.equal(sp.zh, '联网搜索');
  assert.equal(sp.en, 'Web search');
  assert.equal(sp.color, '#a78bfa');
  assert.equal(sp.cls, 'official');
  assert.equal(C.catMeta('web-reader').color, '#60a5fa');
  assert.equal(C.catMeta('zread').cls, 'candidate');
  assert.equal(C.catMeta('happyhorse-video').color, '#fb923c');
  assert.equal(C.catMeta('image-search').color, '#34d399');
  assert.equal(C.catMeta('zcode-site').color, '#94a3b8');
  const unk = C.catMeta('mystery-tool');
  assert.equal(unk.color, '#9ca3af', '未知分类中性色');
  assert.equal(unk.zh, 'mystery-tool');
  assert.equal(C.catMeta(null).zh, '未知分类');
  assert.equal(C.accent('mcp'), '#ff913c');
  assert.equal(C.accent('tool'), '#8964e7');
});

/* ---------- CSV ---------- */

test('csvCell: 公式注入前缀（= + - @ 与前导空白/控制字符）与引号包裹', () => {
  assert.equal(C.csvCell('=1+1'), "'=1+1");
  assert.equal(C.csvCell('+cmd'), "'+cmd");
  assert.equal(C.csvCell('-2'), "'-2");
  assert.equal(C.csvCell('@x'), "'@x");
  assert.equal(C.csvCell(' leading'), "' leading");
  assert.equal(C.csvCell('\ttab'), "'\ttab");
  assert.equal(C.csvCell('\rCR'), '"\'\rCR"', '控制字符先加前缀，随后因含 CR 再加引号包裹');
  assert.equal(C.csvCell('plain,with,commas'), '"plain,with,commas"');
  assert.equal(C.csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(C.csvCell('42'), '42');
  assert.equal(C.csvCell(null), '');
});

test('csvDoc: BOM + CRLF + 表头行', () => {
  const txt = C.csvDoc(['a', 'b'], [[1, '=x'], [null, 'y']]);
  assert.ok(txt.startsWith('\ufeff'), '导出文本以 BOM 开头');
  assert.ok(txt.includes('\r\n'));
  const lines = txt.slice(1).split('\r\n');
  assert.equal(lines[0], 'a,b');
  assert.equal(lines[1], "1,'=x");
  assert.equal(lines[2], ',y');
});

test('recordsCsvRows: 只含元数据（无路径/正文），标题截断，计费恒 unverified', () => {
  const longTitle = 'x'.repeat(300);
  const rows = C.recordsCsvRows([{
    timestampMs: new Date(2026, 10, 15, 9, 5).getTime(),
    rawToolName: 'webReader', categoryId: 'web-reader',
    sessionTitle: longTitle, sessionId: 'sess_abcdefghij'.repeat(8),
    turnNumber: 5, status: 'completed', agentKind: 'main', durationMs: 1500
  }]);
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.length, 10);
  assert.equal(r[1], 'webReader');
  assert.ok(r[3].endsWith('…') && r[3].length <= 121, '会话标题按 120 截断');
  assert.ok(r[4].length <= 49, '会话 ID 截断（48 + 省略号）');
  assert.equal(r[5], '5');
  assert.equal(r[6], 'completed');
  assert.equal(r[8], '1.5s');
  assert.equal(r[9], 'unverified');
  const empty = C.recordsCsvRows([{ timestampMs: null, turnNumber: null, durationMs: null }]);
  assert.equal(empty[0][0], '', '缺失时间为空串由消费端补 —');
  assert.equal(empty[0][5], '');
  assert.equal(empty[0][8], '');
});

test('trunc: 上限截断加省略号，短串原样', () => {
  assert.equal(C.trunc('abc', 5), 'abc');
  assert.equal(C.trunc('abcdef', 5), 'abcde…');
  assert.equal(C.trunc(null), '');
  assert.equal(C.trunc(123), '123');
});

/* ---------- 历史序列 ---------- */

test('normalizeHistory: 缺项补 null 对齐、长度不齐容忍、非法回包 null', () => {
  const h = C.normalizeHistory({
    ok: true, epoch: 1, range: '7d', granularity: 'day',
    xTime: ['12-01', '12-02', '12-03'], xStartMs: [1, 2],
    series: [{ id: 'search-prime', zh: '联网搜索', en: 'Web search', unit: 'calls', values: [4, null] }]
  });
  assert.equal(h.xTime.length, 3);
  assert.deepEqual(h.series[0].values, [4, null, null], '缺失补 null 不补 0');
  assert.deepEqual(h.xStartMs, [1, 2, null]);
  assert.equal(h.granularity, 'day');
  assert.equal(C.normalizeHistory({ ok: false }), null);
  assert.equal(C.normalizeHistory({ ok: true, xTime: 'x', series: [] }), null);
  assert.equal(C.normalizeHistory({ ok: true, xTime: ['a'], series: [null] }), null, '非法 series 项整包拒绝');
  assert.equal(C.normalizeHistory('nope'), null);
});

/* ---------- 快照热力 ---------- */

test('heatDays: 同日取最后观测、缺失/零/值/部分（仅今日）/异常、分母为当日 limit', () => {
  const now = new Date(2026, 10, 15, 12, 0).getTime();   // 2026-11-15
  const day = (d, h) => new Date(2026, 10, d, h || 0).getTime();
  const days = [
    { periodKey: '2026-11-13', used: 8, limit: 1000, samples: 2, fetchedAtMs: day(13, 1) },
    { periodKey: '2026-11-13', used: 12, limit: 1000, samples: 3, fetchedAtMs: day(13, 9) },   // 后观测覆盖
    { periodKey: '2026-11-14', used: 0, limit: 1000, samples: 1, fetchedAtMs: day(14, 9) },
    { periodKey: day(15) / 1000, used: 5, limit: 500, samples: 1, fetchedAtMs: day(15, 8) },   // 秒时间戳键 + 今日部分观测
    { periodKey: '2026-11-12', used: 3, limit: 1000, samples: 1, anomaly: true, fetchedAtMs: day(12, 9) },
    { periodKey: 'garbage', used: 9, limit: 100 }
  ];
  const hs = C.heatDays(days, now);
  const byKey = {};
  hs.forEach((c) => { byKey[c.key] = c; });
  assert.equal(byKey['2026-11-13'].used, 12, '同日取 fetchedAt 最大的一条');
  assert.equal(byKey['2026-11-13'].state, 'value');
  assert.equal(byKey['2026-11-14'].state, 'zero');
  assert.equal(byKey['2026-11-14'].partial, false, '非今日不标部分观测');
  assert.equal(byKey['2026-11-15'].partial, true, '今日 samples>0 标部分观测');
  assert.equal(byKey['2026-11-15'].pct, 1, '分母是当日自己的 limit（5/500）');
  assert.equal(byKey['2026-11-12'].anomaly, true);
  assert.ok(!byKey.garbage, '解析不出日期键的条目丢弃');
  assert.ok(!byKey['2026-11-11'], '缺席日不生成条目（由网格侧渲染为缺失）');
  const missing = C.heatDays([{ periodKey: '2026-11-10', used: null, limit: null, samples: 0, fetchedAtMs: day(10) }], now);
  assert.equal(missing[0].state, 'missing');
  assert.equal(missing[0].pct, null);
});

test('heatDays: periodKey 线上形状是日历日（可带 day: 前缀）；数字串是周期终点，不认（独立审查第二轮 MAJOR）', () => {
  const now = new Date(2026, 10, 15, 12, 0).getTime();
  const at = new Date(2026, 10, 13, 9, 0).getTime();
  const midnightAfter = new Date(2026, 10, 14, 0, 0, 0, 0).getTime();   // 11-13 这一天的周期终点
  const rows = [
    { periodKey: '2026-11-13', used: 8, limit: 1000, fetchedAtMs: at },
    { periodKey: '2026-11-13T00:00:00.000Z', used: 1, limit: 1000, fetchedAtMs: at + 1 },   // ISO 串前缀命中同一日
    { periodKey: String(midnightAfter), used: 999, limit: 1000, fetchedAtMs: at + 2 },   // 未折算的终点数字串：丢弃，不画到 11-14
    { periodKey: 'day:2026-11-13', used: 9, limit: 1000, fetchedAtMs: at + 3 }   // 落盘键的兜底形状：最后观测，应胜出
  ];
  const hs = C.heatDays(rows, now);
  assert.equal(hs.length, 1, '四条折成同一天，数字串那条不落任何日');
  assert.equal(hs[0].key, '2026-11-13');
  assert.equal(hs[0].used, 9, '同日取 fetchedAtMs 最大的一条（day: 前缀那条被认下）');
});

test('monthGrid: 周一起始、占位空格与月天数正确', () => {
  const weeks = C.monthGrid(2026, 10);   // 2026-11：11-01 是周日 → 首行 6 个 null
  assert.equal(weeks[0][6], new Date(2026, 10, 1).getTime());
  assert.equal(weeks[0][0], null);
  assert.equal(weeks.flat().filter((x) => x !== null).length, 30);
  assert.ok(weeks.every((w) => w.length === 7));
  const feb = C.monthGrid(2026, 1);      // 2026-02 平年 28 天
  assert.equal(feb.flat().filter((x) => x !== null).length, 28);
});

/* ---------- 状态与原因 ---------- */

test('statusText/reasonText: 枚举命中与未知回退', () => {
  assert.equal(C.statusText('ready').zh, '正常');
  assert.equal(C.statusText('ready').en, 'Up to date');
  assert.equal(C.statusText('no_quota').zh, '无额度数据');
  assert.equal(C.statusText('weird').zh, 'weird', '未知状态原样展示不虚构');
  assert.equal(C.statusText(null).zh, '未知状态');
  assert.equal(C.reasonText('no_verified_navigation').zh, '当前宿主没有已验证的会话跳转通道');
  assert.equal(C.reasonText('db_locked').en, 'Usage DB is busy, try again shortly');
  assert.equal(C.reasonText('db_locked').zh, '用量库正忙，请稍后重试', 'v876：忙锁文案不出 "locked" 原话');
  assert.equal(C.reasonText(undefined).zh, '');
  assert.equal(C.reasonText('internal').zh, '内部错误', 'Python 兜底原因码有文案，不裸显枚举串');
  assert.equal(C.reasonText('unsupported_host').zh, '当前数据宿主不支持本机用量查询');
  assert.equal(C.reasonText('unsupported_host').en, 'Local usage lookup is not supported for this host');
  assert.equal(C.reasonText('extension_unavailable').zh, '需要启用 ZCode 扩展插件后可用');
  assert.equal(C.reasonText('session_deleted').zh, '原会话已删除或不存在');
  assert.equal(C.reasonText('invalid_session_id').zh, '会话 ID 格式不支持跳转');
  assert.equal(C.reasonText('open_failed').zh, '无法在 ZCode 中打开该会话');
});

test('statusText: 记录行 error =「失败」，数据源（scope=source）error =「获取失败」（同词不同义）', () => {
  assert.equal(C.statusText('error').zh, '失败');
  assert.equal(C.statusText('error').en, 'Failed');
  assert.equal(C.statusText('error', 'source').zh, '获取失败');
  assert.equal(C.statusText('error', 'source').en, 'Fetch failed');
  assert.equal(C.statusText('stale', 'source').zh, '数据已过期', '其余状态两用同词');
  assert.equal(C.statusText('stale').zh, '数据已过期');
});

/* ---------- 快照 list 回包 ---------- */

test('normalizeSnapshots: 字段缺省归一（recording 恒布尔、days 恒数组）', () => {
  const s = C.normalizeSnapshots({ ok: true, epoch: 1, days: [{ periodKey: '2026-11-01' }], recording: true, retentionDays: 90 });
  assert.equal(s.recording, true);
  assert.equal(s.days.length, 1);
  assert.equal(s.retentionDays, 90);
  assert.equal(s.scopeKnown, true, '缺字段按已知账号处理');
  const s2 = C.normalizeSnapshots({ ok: true });
  assert.equal(s2.days.length, 0);
  assert.equal(s2.recording, false);
  assert.equal(C.normalizeSnapshots({ ok: false }), null);
});

/* ---------- 数字与时间 ---------- */

test('fmtInt/fmtDT/fmtDur: 千分位、本机时间、耗时；缺失空串', () => {
  assert.equal(C.fmtInt(4000), '4,000');
  assert.equal(C.fmtInt(1234567), '1,234,567');
  assert.equal(C.fmtInt(null), '');
  assert.equal(C.fmtDT(new Date(2026, 10, 15, 9, 5).getTime()), '2026-11-15 09:05');
  assert.equal(C.fmtDT(null), '');
  assert.equal(C.fmtDate(new Date(2026, 10, 3).getTime()), '2026-11-03');
  assert.equal(C.fmtDur(1500), '1.5s');
  assert.equal(C.fmtDur(62000), '1m2s');
  assert.equal(C.fmtDur(3780000), '1h3m');
  assert.equal(C.fmtDur(0), '');
});

test('core fmtDTShort: 今年省略年份、跨年带年份、无效返回空串（v514 记录表窄时间列不折行）', () => {
  const now = new Date(2026, 10, 30, 13, 0).getTime();
  assert.equal(C.fmtDTShort(new Date(2026, 10, 30, 12, 50).getTime(), now), '11-30 12:50');
  assert.equal(C.fmtDTShort(new Date(2025, 11, 28, 9, 5).getTime(), now), '2025-12-28 09:05');
  assert.equal(C.fmtDTShort(null, now), '');
  assert.equal(C.fmtDTShort(0, now), '');
  assert.equal(C.fmtDTShort(NaN, now), '');
});

/* ---------- 自定义日期范围（D05） ---------- */

test('rangeWindow custom: 按本机自然日对齐、首尾两天都算、toMs 排他；超过 30 天保留最近 30 天并标 clamped；非法退回近 30 天', () => {
  const d = (y, m, dd, h = 0) => new Date(y, m, dd, h, 0, 0, 0).getTime();
  const w = C.rangeWindow('custom', 0, { fromMs: d(2026, 10, 3, 15), toMs: d(2026, 10, 9, 13) });
  assert.equal(w.key, 'custom');
  assert.deepEqual([w.fromMs, w.toMs, w.clamped], [d(2026, 10, 3), d(2026, 10, 10), false], '非日界输入也对齐到零点，末日 11-09 计入');
  const w30 = C.rangeWindow('custom', 0, { fromMs: d(2026, 8, 1), toMs: d(2026, 9, 1) });         // 9-01..9-30，恰好 30 天
  assert.deepEqual([w30.fromMs, w30.toMs, w30.clamped], [d(2026, 8, 1), d(2026, 9, 1), false]);
  const w31 = C.rangeWindow('custom', 0, { fromMs: d(2026, 9, 1), toMs: d(2026, 10, 1) });        // 10-01..10-31，31 天 → 10-02..10-31
  assert.deepEqual([w31.fromMs, w31.toMs, w31.clamped], [d(2026, 9, 2), d(2026, 10, 1), true]);
  const xm = C.rangeWindow('custom', 0, { fromMs: d(2026, 10, 28), toMs: d(2026, 11, 3) });       // 跨月 11-28..12-02
  assert.deepEqual([xm.fromMs, xm.toMs], [d(2026, 10, 28), d(2026, 11, 3)]);
  const now = new Date(2026, 10, 30, 13).getTime();
  const bads = [undefined, null, {}, { fromMs: 5, toMs: 5 }, { fromMs: 9, toMs: 4 }, { fromMs: '1', toMs: '2' }, { fromMs: NaN, toMs: 99 }, { fromMs: 8.9e15, toMs: 9.0e15 }];
  for (const bad of bads) {
    const fb = C.rangeWindow('custom', now, bad);
    assert.deepEqual([fb.key, fb.fromMs, fb.toMs], ['30d', new Date(2026, 10, 1).getTime(), new Date(2026, 11, 1).getTime()], '非法自定义退回近 30 天（与 30d 预设同窗口）：' + JSON.stringify(bad));
  }
  assert.equal(C.rangeWindow('7d', now, { fromMs: 1, toMs: 2 }).key, '7d', '预设范围不受 custom 影响');
  assert.equal(C.rangeWindow('custom', now).key, '30d');
});

test('日期输入：dateInputValue / parseDateInput 往返，不存在的日期为 NaN；customFromInputs 的三种原因', () => {
  const ms = new Date(2026, 10, 5, 9, 30).getTime();
  assert.equal(C.dateInputValue(ms), '2026-11-05');
  assert.equal(C.parseDateInput('2026-11-05'), new Date(2026, 10, 5).getTime());
  assert.ok(Number.isNaN(C.parseDateInput('2026-02-30')), '2 月 30 日不存在');
  assert.ok(Number.isNaN(C.parseDateInput('2026-11-5')), '格式必须补零');
  assert.ok(Number.isNaN(C.parseDateInput('')), '空');
  assert.equal(C.RANGE_MAX_DAYS, 30);
  const plain = (x) => JSON.parse(JSON.stringify(x));   // VM 里建的对象原型不同，先拍平再比
  assert.deepEqual(plain(C.customFromInputs('2026-08-02', '2026-08-31')), { win: { key: 'custom', fromMs: new Date(2026, 7, 2).getTime(), toMs: new Date(2026, 8, 1).getTime(), clamped: false } });   // 30 天
  assert.deepEqual(plain(C.customFromInputs('2026-08-01', '2026-08-31')), { error: 'too_long' }, '31 天：不替用户改日期，交回原因');
  assert.deepEqual(plain(C.customFromInputs('2026-11-09', '2026-11-03')), { error: 'order' });
  assert.deepEqual(plain(C.customFromInputs('', '2026-11-03')), { error: 'empty' });
  assert.deepEqual(plain(C.customFromInputs('2026-02-30', '2026-11-03')), { error: 'empty' });
});

/* ---------- 今日累计观测（§7 / §9） ---------- */

test('normalizeObs / todayObs: 脏点丢弃、旧行空数组；取今天最后观测的那行；超过 40 点等距抽稀且保留首尾', () => {
  const plain = (x) => JSON.parse(JSON.stringify(x));
  const now = new Date(2026, 10, 30, 15, 0).getTime();
  const at = (h, m) => new Date(2026, 10, 30, h, m).getTime();
  assert.deepEqual(plain(C.normalizeObs({ obs: [{ t: 1, used: 2 }, { t: 'x', used: 3 }, { t: 4 }, null, [1, 2]] })), [{ t: 1, used: 2 }], '只留 {t, used} 都是有限数的点');
  assert.deepEqual(plain(C.normalizeObs({})), [], '旧行没有 obs');
  assert.deepEqual(plain(C.normalizeObs(null)), []);
  const days = [
    { periodKey: '2026-11-29', used: 40, fetchedAtMs: at(9, 0), obs: [{ t: at(9, 0), used: 40 }] },     // 昨天：不取
    { periodKey: '2026-11-30', used: 3, fetchedAtMs: at(8, 0), obs: [{ t: at(8, 0), used: 3 }] },       // 今天较早的一行
    { periodKey: '2026-11-30', used: 20, fetchedAtMs: at(14, 0), obs: [{ t: at(9, 5), used: 5 }, { t: at(11, 30), used: 12 }, { t: at(14, 0), used: 20 }] }   // 今天最后观测的行
  ];
  assert.deepEqual(plain(C.todayObs(days, now)).map((p) => p.used), [5, 12, 20], '取今天最后观测的那行的观测点');
  assert.deepEqual(plain(C.todayObs(days.slice(0, 1), now)), [], '今天没有行 → 空');
  assert.deepEqual(plain(C.todayObs([], now)), []);
  const many = { periodKey: '2026-11-30', fetchedAtMs: 1, obs: Array.from({ length: 95 }, (_, i) => ({ t: at(0, 0) + i * 60000, used: i })) };
  const thinned = plain(C.todayObs([many], now));
  assert.equal(thinned.length, 40, '抽稀到 40 点');
  assert.deepEqual([thinned[0].used, thinned[39].used], [0, 94], '首尾保留');
  assert.ok(thinned.every((p, i) => i === 0 || p.t > thinned[i - 1].t), '抽稀后仍严格升序、无重复点');
  const s = C.normalizeSnapshots({ ok: true, days: [{ periodKey: '2026-11-30', obs: [{ t: 1, used: 1 }, { t: 2 }] }, { periodKey: '2026-11-29' }] });
  assert.deepEqual(plain(s.days.map((d) => d.obs)), [[{ t: 1, used: 1 }], []], 'normalizeSnapshots 给每行补上归一后的 obs');
  const cells = C.heatDays([{ periodKey: '2026-11-30', used: 1, limit: 10, fetchedAtMs: now, obs: [{ t: now, used: 1 }] }], now);
  assert.deepEqual(plain(cells[0].obs), [{ t: now, used: 1 }], '热力格带上观测点');
  assert.equal(C.fmtClock(at(9, 5)), '09:05');
  assert.equal(C.fmtClock(null), '');
});

/* ---------- 按日对照（§10） ---------- */

test('compareDays: 服务端日桶与本机日桶按本地日期对齐；任一侧缺失为 null；missing 的本机日合计 null；小时粒度合并成「今日」一行', () => {
  const plain = (x) => JSON.parse(JSON.stringify(x));
  const now = new Date(2026, 10, 30, 15).getTime();
  const d = (y, m, dd) => new Date(y, m, dd).getTime();
  const hist = { granularity: 'day', xTime: ['2026-11-28', '2026-11-29', '2026-11-30'], xStartMs: [d(2026, 10, 28), d(2026, 10, 29), d(2026, 10, 30)],
    series: [{ id: 'search-prime', values: [10, 20, null] }, { id: 'web-reader', values: [5, null, 3] }] };
  const trend = { ok: true, status: 'ready', data: { bucket: 'day', points: [
    { startMs: d(2026, 10, 28), total: 8, byCategory: { 'search-prime': 8 }, state: 'observed' },
    { startMs: d(2026, 10, 29), total: 0, byCategory: {}, state: 'missing' },
    { startMs: d(2026, 10, 30), total: 4, byCategory: [{ id: 'web-reader', calls: 4 }], state: 'partial' },
    { startMs: d(2026, 11, 1), total: 9, byCategory: {}, state: 'missing' }   // 未来桶：缺失
  ] } };
  const days = plain(C.compareDays(hist, trend));
  assert.deepEqual(days.map((x) => [x.key, x.server, x.local, x.localState]), [
    ['2026-11-28', 15, 8, 'observed'],
    ['2026-11-29', 20, null, 'missing'],          // 本机缺失 → null（界面显 —），不是 0
    ['2026-11-30', 3, 4, 'partial'],              // 服务端 search-prime 缺（null）只剩 web-reader 3；本机当天未完
    ['2026-12-01', null, null, 'missing']         // 只有本机 future 桶：两侧都 null
  ], '按日期升序');
  assert.deepEqual(plain(days[2].serverBy), { 'web-reader': 3 }, '缺失分类不进当日明细');
  assert.deepEqual(plain(days[2].localBy), { 'web-reader': 4 }, '本机 byCategory 数组形状也认');
  assert.deepEqual(plain(days[0].localBy), { 'search-prime': 8 }, '本机 byCategory 字典形状也认');
  // 小时粒度：所有桶并进「今日」一行
  // 小时桶跨过本地零点（昨晚 23:00 与今天 00:30）也并进「今日」一行：小时粒度的「今日」范围是一个整体，不按桶的时间戳拆成两天
  const n0 = new Date(now);
  const hourly = { granularity: 'hour', xTime: ['23:00:00', '00:30:00'], xStartMs: [new Date(n0.getFullYear(), n0.getMonth(), n0.getDate() - 1, 23, 0).getTime(), new Date(n0.getFullYear(), n0.getMonth(), n0.getDate(), 0, 30).getTime()], series: [{ id: 'search-prime', values: [2, 3] }] };
  assert.deepEqual(plain(C.compareDays(hourly, null, now)).map((x) => [x.key, x.server, x.local]), [[C.dateInputValue(now), 5, null]], '小时桶按指定日期合并成一行（时间可注入，测试不依赖真实今日）');
  const realNow = Date.now(), r0 = new Date(realNow);   // 不传 nowMs：按真实当前日期，默认行为不变
  const hourlyNow = { granularity: 'hour', xTime: ['23:00:00', '00:30:00'], xStartMs: [new Date(r0.getFullYear(), r0.getMonth(), r0.getDate() - 1, 23, 0).getTime(), realNow], series: [{ id: 'search-prime', values: [2, 3] }] };
  assert.deepEqual(plain(C.compareDays(hourlyNow, null)).map((x) => [x.key, x.server]), [[C.dateInputValue(Date.now()), 5]], '不传 nowMs 时按真实今日合并成一行');
  // 只有一侧
  assert.deepEqual(plain(C.compareDays(null, trend)).map((x) => [x.server, x.local]).slice(0, 1), [[null, 8]], '没有服务端数据：服务端 null');
  assert.deepEqual(plain(C.compareDays(hist, { ok: false, status: 'unavailable', reason: 'db_locked' })).map((x) => x.local), [null, null, null], '本机不可用：本机全 null');
  assert.deepEqual(plain(C.compareDays(null, null)), []);
  // 全 null 的服务端桶：合计仍 null
  const allNull = { granularity: 'day', xTime: ['2026-11-28'], xStartMs: [d(2026, 10, 28)], series: [{ id: 'search-prime', values: [null] }] };
  assert.equal(plain(C.compareDays(allNull, null))[0].server, null, '缺序列不是 0');
  assert.equal(C.dayLabel(C.dateInputValue(now), now, now), '今日');
  assert.equal(C.dayLabel('2026-11-28', d(2026, 10, 28), now), '11-28');
  assert.equal(C.dayLabel('2025-12-28', d(2025, 11, 28), now), '2025-12-28', '跨年带年份');
  assert.equal(C.dayLabel('', null, now), '');
});

test('reasonText busy：查询超过每窗在途上限被终止时，界面写明原因（中英文）', () => {
  assert.equal(C.reasonText('busy').zh, '查询太多，请稍后重试');
  assert.equal(C.reasonText('busy').en, 'Too many queries, try again shortly');
});
