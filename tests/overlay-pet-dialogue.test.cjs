'use strict';
/* tests/overlay-pet-dialogue.test.cjs —— PC4 Beta 语料选择器与质量门边界（D3 §1；契约锁 §4）。
 * 分片经 tests/helpers/overlay-extract.cjs 读取、node:vm 跑进手工 context（顶层零副作用，只取符号）。
 * 随机一律用可复现桩（固定序列 / mulberry32 固定种子），合成语料集在测试内程序生成；
 * 另有一条真实唯一源 docs/pc4/corpus.json 的过门回归（门必须认自家数据）。 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

function loadDialogue() {
  const src = readOverlayPart('05-pet-dialogue.js');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInNewContext(src, sandbox, { filename: '05-pet-dialogue.js' });
  return sandbox;
}
const D = loadDialogue().ZU_PC4_DIALOGUE;
const { pick, validateCorpus, corpusQuotaReport } = D;

const snap = v => JSON.parse(JSON.stringify(v));   // vm 产物跨 realm，deepEqual 前先落回本 realm

const PERSONAS = ['default', 'worker', 'tech', 'gentle', 'playful', 'calm'];
const TOPIC_IDS = ['code', 'debug', 'test', 'review', 'deploy', 'git', 'design', 'research', 'data', 'write', 'planning', 'general'];
const MEME_IDS = ['kyun', 'omg', 'doge', 'sike', 'worship', 'peace', 'doubt', 'wakuwaku', 'smilepain', 'ojisan', 'deploy', 'meeting', 'review'];

/* ---------- rng 桩 ---------- */
function rngAlways(v) { return () => v; }
function seqRng(values) {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)];
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- 语料桩 ---------- */
function E(id, category, subtype, over) {
  return Object.assign({
    id,
    category,
    subtype,
    zh: '内容' + id,
    en: 'line ' + id,
    topics: ['general'],
    personas: PERSONAS.slice(),
    tone: 'playful',
    weight: 3
  }, over || {});
}

/* ---------- 导出形状 ---------- */
test('exports: pick/validateCorpus/corpusQuotaReport are functions', () => {
  assert.equal(typeof pick, 'function');
  assert.equal(typeof validateCorpus, 'function');
  assert.equal(typeof corpusQuotaReport, 'function');
});

/* ---------- pick：硬过滤 ---------- */
test('pick: category filter', () => {
  const c = [E('w1', 'work', 'thinking'), E('d1', 'daily', 'general')];
  const r = pick(c, { category: 'work', persona: 'default', lang: 'zh' }, { rng: rngAlways(0) });
  assert.equal(r.entry.id, 'w1');
  assert.equal(r.poolSize, 1);
});
test('pick: subtype filter', () => {
  const c = [E('a', 'work', 'thinking'), E('b', 'work', 'typing'), E('t', 'work', 'thinking')];
  const r = pick(c, { category: 'work', subtype: 'typing', persona: 'default', lang: 'zh' }, { rng: rngAlways(0) });
  assert.equal(r.entry.id, 'b');
  assert.equal(r.poolSize, 1);
});
test('pick: persona filter (hard, missing persona -> null)', () => {
  const c = [E('t1', 'work', 'thinking', { personas: ['tech'] })];
  assert.equal(pick(c, { category: 'work', persona: 'default', lang: 'zh' }, { rng: rngAlways(0) }), null);
  assert.equal(pick(c, { category: 'work', persona: 'tech', lang: 'zh' }, { rng: rngAlways(0) }).entry.id, 't1');
});
test('pick: lang filter (empty en text excluded)', () => {
  const c = [E('e1', 'daily', 'general', { en: '' })];
  assert.equal(pick(c, { category: 'daily', persona: 'default', lang: 'en' }, { rng: rngAlways(0) }), null);
  assert.equal(pick(c, { category: 'daily', persona: 'default', lang: 'zh' }, { rng: rngAlways(0) }).entry.id, 'e1');
  assert.equal(pick(c, { category: 'daily', persona: 'default', lang: 'fr' }, { rng: rngAlways(0) }), null, '未知语言 fail-closed');
});
test('pick: topic strict filter (exact topic only)', () => {
  const c = [E('a', 'chat', 'debug', { topics: ['debug'] }), E('b', 'chat', 'general')];
  const r = pick(c, { category: 'chat', topic: 'debug', persona: 'default', lang: 'zh' }, { rng: rngAlways(0) });
  assert.equal(r.entry.id, 'a');
  assert.equal(r.poolSize, 1);
});
test('pick: guard rails (no rng / bad query / empty entries -> null)', () => {
  const c = [E('a', 'chat', 'general')];
  assert.equal(pick(c, { category: 'chat', persona: 'default', lang: 'zh' }, {}), null, '缺 rng fail-closed');
  assert.equal(pick(null, { category: 'chat', persona: 'default', lang: 'zh' }, { rng: rngAlways(0) }), null);
  assert.equal(pick(c, null, { rng: rngAlways(0) }), null);
  assert.equal(pick([], { category: 'meme', persona: 'default', lang: 'zh' }, { rng: rngAlways(0) }), null);
  assert.equal(pick(c, { persona: 'default', lang: 'zh' }, { rng: rngAlways(0) }), null, '缺 category');
});

/* ---------- pick：recent 排除与放宽链 ---------- */
test('pick: recent exclusion inside strict pool', () => {
  const c = [E('a', 'chat', 'general'), E('b', 'chat', 'general'), E('cc', 'chat', 'general')];
  const r = pick(c, { category: 'chat', persona: 'default', lang: 'zh', excludeRecent: ['a', 'b'] }, { rng: rngAlways(0) });
  assert.equal(r.entry.id, 'cc');
  assert.equal(r.poolSize, 1);
});
test('pick: widen to category general pool when subtype pool exhausted', () => {
  // 严格池（thinking+debug 主题）全部最近展示过 → 通用池（同 category，topics 含 general）接住
  const c = [
    E('t1', 'work', 'thinking', { topics: ['debug'] }),
    E('t2', 'work', 'typing', { topics: ['general'] })
  ];
  const r = pick(c, { category: 'work', subtype: 'thinking', topic: 'debug', persona: 'default', lang: 'zh', excludeRecent: ['t1'] }, { rng: rngAlways(0) });
  assert.equal(r.entry.id, 't2');
  assert.equal(r.poolSize, 1);
});
test('pick: relax history when even the widened pool is exhausted', () => {
  const c = [E('a', 'work', 'thinking', { topics: ['debug'] })];
  const q = { category: 'work', subtype: 'thinking', topic: 'debug', persona: 'default', lang: 'zh', excludeRecent: ['a'] };
  const r = pick(c, q, { rng: rngAlways(0) });
  assert.equal(r.entry.id, 'a', '放宽历史：返回最近展示过的条目');
  assert.equal(r.poolSize, 1);
});
test('pick: relax:false keeps strict pool only', () => {
  const c = [
    E('t1', 'work', 'thinking', { topics: ['debug'] }),
    E('t2', 'work', 'typing', { topics: ['general'] })
  ];
  const q = { category: 'work', subtype: 'thinking', topic: 'debug', persona: 'default', lang: 'zh', excludeRecent: ['t1'] };
  assert.equal(pick(c, q, { rng: rngAlways(0), relax: false }), null);
});
test('pick: recentMax window (default 20, only the tail excluded)', () => {
  const c = [];
  for (let i = 0; i < 22; i++) c.push(E('e' + i, 'chat', 'general'));
  const exclude = [];
  for (let i = 0; i <= 21; i++) exclude.push('e' + i);   // 22 个 ID 全量入列
  const r = pick(c, { category: 'chat', persona: 'default', lang: 'zh', excludeRecent: exclude }, { rng: rngAlways(0) });
  assert.equal(r.entry.id, 'e0', '默认窗口 20 只排除最近 20 个（e2..e21），e0/e1 落在窗口外');
  assert.equal(r.poolSize, 2);
  const r2 = pick(c, { category: 'chat', persona: 'default', lang: 'zh', excludeRecent: exclude }, { rng: rngAlways(0), recentMax: 30 });
  assert.equal(r2.entry.id, 'e0');
  assert.equal(r2.poolSize, 22, '窗口 30 覆盖全部历史 → 全排除 → 放宽历史回满池');
});
test('pick: pool fully empty -> null (宁可不说)', () => {
  const c = [E('a', 'work', 'thinking')];
  assert.equal(pick(c, { category: 'meme', persona: 'default', lang: 'zh' }, { rng: rngAlways(0) }), null);
});

/* ---------- pick：加权抽样 ---------- */
test('pick: weighted sampling honors weight with injected rng', () => {
  const c = [E('heavy', 'chat', 'general', { weight: 5 }), E('light', 'chat', 'general', { weight: 1 })];
  // 总权重 6：r*6=4.8 < 5 → heavy；r*6=5.7 ≥ 5 → light
  assert.equal(pick(c, { category: 'chat', persona: 'default', lang: 'zh' }, { rng: rngAlways(0.8) }).entry.id, 'heavy');
  assert.equal(pick(c, { category: 'chat', persona: 'default', lang: 'zh' }, { rng: rngAlways(0.95) }).entry.id, 'light');
});
test('pick: invalid weights clamp to 1', () => {
  const c = [E('a', 'chat', 'general', { weight: 0 }), E('b', 'chat', 'general', { weight: 9 })];
  // 两者都钳为 1，总权重 2：0.6*2=1.2 → b；0.2*2=0.4 → a
  assert.equal(pick(c, { category: 'chat', persona: 'default', lang: 'zh' }, { rng: rngAlways(0.6) }).entry.id, 'b');
  assert.equal(pick(c, { category: 'chat', persona: 'default', lang: 'zh' }, { rng: rngAlways(0.2) }).entry.id, 'a');
});
test('pick: reproducible with fixed seed', () => {
  const c = [];
  for (let i = 0; i < 40; i++) c.push(E('x' + i, 'daily', 'general', { weight: (i % 5) + 1 }));
  const q = { category: 'daily', persona: 'tech', lang: 'zh' };
  const r1 = pick(c, q, { rng: mulberry32(42) });
  const r2 = pick(c, q, { rng: mulberry32(42) });
  assert.deepEqual([r1.entry.id, r1.poolSize], [r2.entry.id, r2.poolSize]);
});
test('pick: no side effects on inputs', () => {
  const c = [E('a', 'chat', 'general'), E('b', 'chat', 'debug', { topics: ['debug'] })];
  const before = JSON.stringify(c);
  const q = { category: 'chat', topic: 'debug', persona: 'default', lang: 'zh', excludeRecent: ['b'] };
  pick(c, q, { rng: mulberry32(7) });
  pick(c, q, { rng: mulberry32(7), relax: false });
  assert.equal(JSON.stringify(c), before);
  assert.deepEqual(q.excludeRecent, ['b']);
});

/* ---------- validateCorpus：600 条合规数据 ---------- */
function buildCompliant600() {
  const plan = [
    ['work', ['thinking', 'typing', 'tool', 'subagent', 'compacting', 'success', 'error'], 120, 'general'],
    ['topic', TOPIC_IDS, 90, null],
    ['daily', ['general', 'worker'], 90, 'general'],
    ['meme', MEME_IDS, 65, 'general'],
    ['care', ['sedentary', 'stalled', 'return', 'latenight'], 45, 'general'],
    ['weather', ['thunder', 'snow', 'rain', 'frost', 'fog', 'heat', 'wind'], 45, 'general'],
    ['dream', ['general'], 40, 'general'],
    ['greeting', ['morning', 'evening'], 35, 'general'],
    ['manual', ['click', 'wave'], 35, 'general'],
    ['chat', ['general', 'debug'], 35, 'general']
  ];
  const entries = [];
  let n = 0;
  for (const [cat, subs, total, topicsMode] of plan) {
    const base = Math.floor(total / subs.length);
    const rem = total - base * subs.length;
    for (let si = 0; si < subs.length; si++) {
      const per = base + (si < rem ? 1 : 0);
      for (let k = 0; k < per; k++) {
        n++;
        entries.push({
          id: `${cat}.${subs[si]}.${String(n).padStart(4, '0')}`,
          category: cat,
          subtype: subs[si],
          zh: `样例${n}号${cat}语句，用于合规语料测试。`,
          en: `Sample ${cat} line ${n} for the compliant corpus test.`,
          topics: [cat === 'topic' ? subs[si] : topicsMode],
          personas: PERSONAS.slice(),
          tone: 'playful',
          weight: 3
        });
      }
    }
  }
  return entries;
}

test('validateCorpus: compliant 600-entry corpus passes with exact counts', () => {
  const entries = buildCompliant600();
  assert.equal(entries.length, 600);
  const r = validateCorpus({ entries });
  assert.equal(r.ok, true, JSON.stringify(r.errors.slice(0, 5)));
  assert.equal(r.errors.length, 0);
  assert.equal(r.counts.total, 600);
  assert.equal(r.counts.byCategory.work, 120);
  assert.equal(r.counts.byCategory.meme, 65);
  assert.equal(r.counts.matrix.work.thinking, 18, '120/7=17 余 1 → 首个 subtype 18');
  assert.equal(r.counts.matrix.work.error, 17);
  assert.equal(r.counts.matrix.topic.code, 8, '90/12=7 余 6 → 前 6 个主题 8');
  assert.equal(r.counts.matrix.topic.general, 7);
  assert.equal(r.counts.matrix.meme.kyun, 5, '65/13 恰好 5');
  assert.equal(r.counts.matrix.care.sedentary, 12, '45/4=11 余 1 → 12');
  assert.equal(r.counts.matrix.weather.wind, 6, '45/7=6 余 3 → 前 3 个 7');
  assert.ok(r.warnings.length >= 1, '合成语料高度相似 → 近重复告警（不算失败）');
  assert.ok(r.warnings.length <= 500, '告警有上限，不刷爆返回值');
  assert.ok(r.counts.nearDupPairs > 0);
});

/* ---------- validateCorpus：真实唯一源过门回归（合成语料之外，防「门不认自家数据」复发） ---------- */
test('validateCorpus: real corpus docs/pc4/corpus.json passes ok:true', () => {
  const corpusPath = path.join(__dirname, '..', 'docs', 'pc4', 'corpus.json');
  assert.ok(fs.existsSync(corpusPath), '真实语料唯一源在盘');
  const raw = JSON.parse(fs.readFileSync(corpusPath, 'utf8'));
  assert.ok(Array.isArray(raw.entries), 'corpus.json 结构为 {note, entries[]}');
  assert.ok(raw.entries.length >= 608, '真实语料不少于基线 608 条');
  const r = validateCorpus(raw);
  assert.equal(r.ok, true, JSON.stringify((r.errors || []).slice(0, 5)));
  assert.equal(r.errors.length, 0);
  assert.equal(r.counts.total, raw.entries.length);
});

/* ---------- validateCorpus：违规判定（小语料定向断言，配额错误必然并存，用 some 匹配） ---------- */
test('validateCorpus: duplicate id is an error', () => {
  const entries = [E('dup', 'work', 'thinking'), E('dup', 'work', 'typing')];
  const r = validateCorpus({ entries });
  assert.ok(r.errors.some(m => /duplicate id dup/.test(m)), JSON.stringify(r.errors));
});
test('validateCorpus: missing/illegal fields are errors', () => {
  const r = validateCorpus({ entries: [{}] });
  for (const re of [/id missing/, /unknown category/, /subtype missing/, /zh missing/, /en missing/, /topics missing/, /personas missing/, /tone missing/, /weight must be/]) {
    assert.ok(r.errors.some(m => re.test(m)), `${re} 未命中: ${JSON.stringify(r.errors)}`);
  }
});
test('validateCorpus: unknown category / subtype / topic / persona values', () => {
  const r = validateCorpus({ entries: [
    E('a', 'holiday', 'x'),
    E('b', 'work', 'dancing'),
    E('c', 'work', 'thinking', { topics: ['unknown-topic'] }),
    E('d', 'work', 'thinking', { personas: ['queen'] }),
    E('e', 'weather', 'sunny')
  ] });
  assert.ok(r.errors.some(m => /unknown category "holiday"/.test(m)));
  assert.ok(r.errors.some(m => /unknown subtype "dancing" for work/.test(m)));
  assert.ok(r.errors.some(m => /unknown topic "unknown-topic"/.test(m)));
  assert.ok(r.errors.some(m => /unknown persona "queen"/.test(m)));
  assert.ok(r.errors.some(m => /unknown subtype "sunny" for weather/.test(m)));
});
test('validateCorpus: weight must be integer 1..5', () => {
  const r = validateCorpus({ entries: [E('w0', 'work', 'thinking', { weight: 0 }), E('w6', 'work', 'typing', { weight: 6 }), E('wf', 'work', 'tool', { weight: 2.5 })] });
  assert.equal(r.errors.filter(m => /weight must be/.test(m)).length, 3);
});
test('validateCorpus: length red lines (zh>60, en>160)', () => {
  const r = validateCorpus({ entries: [E('long1', 'work', 'thinking', { zh: '好'.repeat(61) }), E('long2', 'work', 'typing', { en: 'a'.repeat(161) })] });
  assert.ok(r.errors.some(m => /zh too long \(61 > 60\)/.test(m)));
  assert.ok(r.errors.some(m => /en too long \(161 > 160\)/.test(m)));
});
test('validateCorpus: exact duplicates after NFKC+casefold+punct strip', () => {
  const r = validateCorpus({ entries: [
    E('z1', 'work', 'thinking', { zh: '今天也要加油干活呀！' }),
    E('z2', 'work', 'typing', { zh: '今天也要加油干活呀' }),          // 仅差标点 → 折叠后同键
    E('e1', 'work', 'tool', { en: 'Please Fix This!' }),
    E('e2', 'work', 'subagent', { en: 'please fix this' })           // 大小写+标点 → 同键
  ] });
  assert.ok(r.errors.some(m => /duplicate zh text/.test(m)));
  assert.ok(r.errors.some(m => /duplicate en text/.test(m)));
});
test('validateCorpus: near duplicates warn (Jaccard>0.6) but do not fail', () => {
  const r = validateCorpus({ entries: [
    E('n1', 'work', 'thinking', { zh: '今天也要加油干活呀' }),
    E('n2', 'work', 'typing', { zh: '今天也要加油干活啦' }),            // zh 3-gram J=0.75
    E('n3', 'work', 'tool', { en: 'please help me fix this weird bug asap' }),
    E('n4', 'work', 'subagent', { en: 'please help me fix this weird bug now' })  // en 4-gram J=2/3
  ] });
  assert.ok(r.warnings.some(m => /near-dup zh/.test(m)), JSON.stringify(r.warnings));
  assert.ok(r.warnings.some(m => /near-dup en/.test(m)), JSON.stringify(r.warnings));
  assert.ok(!r.errors.some(m => /duplicate/.test(m)), '近重复不是精确重复');
  assert.ok(r.errors.every(m => /quota/.test(m)), '除配额外无其他错误');
});
test('validateCorpus: quota shortfalls (category and subtype minima) are errors', () => {
  const r = validateCorpus({ entries: [E('q1', 'work', 'thinking'), E('q2', 'work', 'thinking')] });
  assert.ok(r.errors.some(m => /quota category work: 2 < 120/.test(m)));
  assert.ok(r.errors.some(m => /quota work\.thinking: 2 < 10/.test(m)));
  assert.ok(r.errors.some(m => /quota work\.typing: 0 < 10/.test(m)));
  assert.ok(r.errors.some(m => /quota topic\.code: 0 < 5/.test(m)));
  assert.ok(r.errors.some(m => /quota meme\.kyun: 0 < 5/.test(m)));
  assert.ok(r.errors.some(m => /quota care\.sedentary: 0 < 8/.test(m)));
  assert.ok(r.errors.some(m => /quota weather\.rain: 0 < 5/.test(m)));
  assert.equal(r.ok, false);
});
test('validateCorpus: non-array entries -> immediate fail', () => {
  assert.equal(validateCorpus(null).ok, false);
  const errs = validateCorpus(null).errors;
  assert.equal(errs.length, 1);
  assert.equal(errs[0], 'entries: not an array');
  assert.equal(validateCorpus({ entries: 'nope' }).ok, false);
  assert.equal(validateCorpus({ entries: [null, 3, 'x'] }).errors.filter(m => /not an object/.test(m)).length, 3);
});

/* ---------- corpusQuotaReport ---------- */
test('corpusQuotaReport: category x subtype matrix counts', () => {
  const entries = [
    E('a', 'work', 'thinking'), E('b', 'work', 'thinking'), E('c', 'work', 'typing'),
    E('d', 'daily', 'general'), E('e', 'daily', 'general'), E('f', 'chat', 'debug', { topics: ['debug'] })
  ];
  const r = corpusQuotaReport({ entries });
  assert.equal(r.total, 6);
  assert.deepEqual(snap(r.byCategory), { work: 3, daily: 2, chat: 1 });
  assert.deepEqual(snap(r.matrix), { work: { thinking: 2, typing: 1 }, daily: { general: 2 }, chat: { debug: 1 } });
});
test('corpusQuotaReport: tolerant of garbage input', () => {
  assert.deepEqual(snap(corpusQuotaReport(null)), { total: 0, byCategory: {}, matrix: {} });
  const r = corpusQuotaReport({ entries: [null, 'x', E('a', 'holiday', 'x'), E('b', 'work', 'thinking')] });
  assert.equal(r.total, 2, '只计对象条目（非法 category 的条目入 total、不入 byCategory）');
  assert.deepEqual(snap(r.byCategory), { work: 1 });
  assert.deepEqual(snap(r.matrix), { work: { thinking: 1 } });
});
