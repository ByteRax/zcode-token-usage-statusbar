'use strict';
/* tests/overlay-pet-semantics.test.cjs —— PC4 Beta 语义层边界（D3 §3/§4；契约锁 §3）。
 * 分片经 tests/helpers/overlay-extract.cjs 读取、node:vm 跑进手工 context（顶层零副作用，只取符号）。
 * 注意：vm 产物跨 realm，deepEqual 一律先经 snap() 落回本 realm 再比较。 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

function loadSemantics() {
  const src = readOverlayPart('05-pet-semantics.js');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInNewContext(src, sandbox, { filename: '05-pet-semantics.js' });
  return sandbox;
}
const S = loadSemantics().ZU_PC4_SEMANTICS;
const { classifyTopic, matchMeme, filterSafeText, TOPICS, MEMES } = S;

const snap = v => JSON.parse(JSON.stringify(v));
const padBeyond = '今朝很好。'.repeat(420);   // 2100 码点无关键词中性填充，超过 2048 截断线

/* ---------- 注册表形状（registry 基线契约锁） ---------- */
test('TOPICS: 12 topics with registry ids in table order', () => {
  assert.equal(TOPICS.length, 12);
  assert.deepEqual(snap(TOPICS.map(t => t.id)),
    ['code', 'debug', 'test', 'review', 'deploy', 'git', 'design', 'research', 'data', 'write', 'planning', 'general']);
  assert.equal(TOPICS[TOPICS.length - 1].id, 'general');
  assert.equal(TOPICS[TOPICS.length - 1].keywords.length, 0, 'general 恒为兜底、无关键词');
});
test('TOPICS: every keyword list has 8-20 functional entries', () => {
  for (const t of TOPICS) {
    if (t.id === 'general') continue;
    assert.ok(t.keywords.length >= 8 && t.keywords.length <= 20, `${t.id}: ${t.keywords.length}`);
  }
});
test('MEMES: 13 memes keep registry ids, zh and priorities', () => {
  assert.equal(MEMES.length, 13);
  const byId = {};
  for (const m of MEMES) byId[m.id] = m;
  const expected = {
    kyun: 13, omg: 12, doge: 11, sike: 10, worship: 9, peace: 8, doubt: 7,
    wakuwaku: 6, smilepain: 5, ojisan: 4, deploy: 3, meeting: 2, review: 1
  };
  for (const [id, prio] of Object.entries(expected)) {
    assert.ok(byId[id], id);
    assert.equal(byId[id].priority, prio, `${id} priority`);
  }
});
test('MEMES: registry baseline aliases retained; strict three have no bare english word', () => {
  const byId = {};
  for (const m of MEMES) byId[m.id] = m;
  // registry 基线别名逐条保留
  for (const [id, base] of Object.entries({
    kyun: ['kyun', '心动', '啾咪'], omg: ['OMG', '天哪', '震惊'], doge: ['doge', '狗头'],
    sike: ['sike', '开玩笑啦', '骗你的'], worship: ['膜拜', '大佬受我一拜', 'worship'],
    peace: ['peace', '比耶'], doubt: ['怀疑人生', 'questioning life'],
    wakuwaku: ['waku waku', 'wakuwaku', '哇库哇库'], smilepain: ['笑中带泪', '苦笑', 'smilepain'],
    ojisan: ['ojisan', '大叔梗'], deploy: ['部署成功啦', 'deploy 梗', '起飞！'],
    meeting: ['开会摸鱼', '会议梗', 'meeting meme'], review: ['审查一下.jpg', 'review meme', '放大镜审查']
  })) {
    for (const a of base) assert.ok(byId[id].aliases.includes(a), `${id} 保底别名 ${a}`);
  }
  // deploy/meeting/review：别名只能是显式口语短语，不含裸英文单词词条
  for (const id of ['deploy', 'meeting', 'review']) {
    for (const a of byId[id].aliases) {
      const bare = a.trim().toLowerCase() === id;
      assert.ok(!bare, `${id} 不得有裸词别名`);
    }
  }
});

/* ---------- filterSafeText ---------- */
test('filterSafeText: fenced and inline code stripped', () => {
  const r = filterSafeText('x1\n```\nfunction refactor deploy\n```\ny2');
  assert.equal(r.text, 'x1 y2');
  assert.equal(r.stripped, true);
  const r2 = filterSafeText('see `doge` now');
  assert.equal(r2.text, 'see now');
  assert.equal(r2.stripped, true);
});
test('filterSafeText: URL, path token, secret-like stripped', () => {
  assert.equal(filterSafeText('at https://example.com/refactor?a=1 end').text, 'at end');
  assert.equal(filterSafeText('open src/overlay/refactor.js here').text, 'open here');
  const hex = '3fa9c0dd11e5b0a9b8e2f1c4d5a6b7c8';
  const r = filterSafeText(`key ${hex} done`);
  assert.equal(r.text, 'key done');
  assert.equal(r.stripped, true);
  const b64 = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbg==';
  assert.ok(!filterSafeText(`token ${b64} end`).text.includes(b64.slice(0, 10)));
});
test('filterSafeText: plain text untouched (stripped=false)', () => {
  const r = filterSafeText('普通的一句话 keep this');
  assert.equal(r.text, '普通的一句话 keep this');
  assert.equal(r.stripped, false);
});
test('filterSafeText: null/empty safe', () => {
  assert.deepEqual(snap(filterSafeText(null)), { text: '', stripped: false });
  assert.deepEqual(snap(filterSafeText('')), { text: '', stripped: false });
});

/* ---------- classifyTopic：12 主题中英文正例 ---------- */
const topicPositives = [
  ['code', '帮我重构这个函数的实现'],
  ['code', 'please refactor this function'],
  ['debug', '这里报错了，帮我排查异常'],
  ['debug', 'got a bug, need to debug the crash'],
  ['test', '跑一下测试看断言有没有过'],
  ['test', 'run the regression tests'],
  ['review', '帮我看下这个 PR，代码审查一下'],
  ['review', 'please review my patch'],
  ['deploy', '准备部署上线'],
  ['deploy', 'trigger the build pipeline'],
  ['git', '先提交再合并分支'],
  ['git', 'git commit and push to the branch'],
  ['design', '调整界面配色和样式'],
  ['design', 'improve the ui layout'],
  ['research', '先调研一下相关资料'],
  ['research', 'search for prior research'],
  ['data', '统计一下这批数据的指标'],
  ['data', 'run a sql query on the dataset'],
  ['write', '帮我把文档润色一下'],
  ['write', 'update the readme document'],
  ['planning', '把需求拆分成小任务排期'],
  ['planning', 'add it to the roadmap and plan the milestone']
];
for (const [topic, text] of topicPositives) {
  test(`classifyTopic positive: ${topic} <- ${text}`, () => {
    const r = classifyTopic(text);
    assert.equal(r.topicId, topic, JSON.stringify(r));
    assert.ok(r.confidence === 'strong' || r.confidence === 'medium', JSON.stringify(r));
  });
}
test('classifyTopic: single medium keyword keeps topic (调研=medium)', () => {
  assert.equal(classifyTopic('先调研一下相关资料').confidence, 'medium');
});

/* ---------- 弱信号 / 清洗联动 / tie-break / maxLen ---------- */
function expectGeneralWeak(text) {
  const r = classifyTopic(text);
  assert.deepEqual(snap(r), { topicId: 'general', confidence: 'weak' }, text);
}
test('classifyTopic: weak single short word falls back to general', () => {
  expectGeneralWeak('ui');
  expectGeneralWeak('这个方案很不错');
});
test('classifyTopic: fenced/inline code keywords do not count', () => {
  expectGeneralWeak('看看这段：\n```\nfunction refactor deploy\n```\n谢谢');
  expectGeneralWeak('检查 `bug` 这个词');
});
test('classifyTopic: URL and path tokens stripped before matching', () => {
  expectGeneralWeak('参考 https://example.com/refactor 记录');
  expectGeneralWeak('看下 src/overlay/refactor.js 文件');
});
test('classifyTopic: fixed tie-break by TOPICS table order (code beats planning)', () => {
  // 「代码」与「计划」各 4 权重同分 → 表序 code 在前
  assert.equal(classifyTopic('写代码之前的计划').topicId, 'code');
});
test('classifyTopic: latin word boundary (debugging hits; audio does not)', () => {
  assert.equal(classifyTopic('crypto debugging').topicId, 'debug');   // debugging 关键词命中
  assert.equal(classifyTopic('the ui layout is off').topicId, 'design');
  // audio 内嵌 ui：词边界挡住 → design 无证据 → general
  expectGeneralWeak('listen to the audio track');
});
test('classifyTopic: maxLen truncation (default 2048, keyword beyond cutoff ignored)', () => {
  const beyond = padBeyond + '测试测试';
  assert.ok(Array.from(beyond).length > 2048);
  expectGeneralWeak(beyond);
  assert.equal(classifyTopic('测试。' + padBeyond).topicId, 'test');   // 截断前仍在场 → 命中
});
test('classifyTopic: invalid input -> general weak', () => {
  expectGeneralWeak('');
  expectGeneralWeak(null);
  expectGeneralWeak(123);
});

/* ---------- matchMeme：13 梗中英正例 ---------- */
const memePositives = [
  ['kyun', '看到这一幕有点心动', '心动'],
  ['kyun', 'kyun~', 'kyun'],
  ['kyun', 'aww so cute', 'aww'],
  ['omg', 'OMG 这也太惊人了吧', 'OMG'],
  ['omg', '天哪，太快了', '天哪'],
  ['omg', 'oh my god what a save', 'oh my god'],
  ['doge', '狗头保命', '狗头'],
  ['doge', 'classic doge moment', 'doge'],
  ['doge', '神评无疑', '神评'],
  ['sike', '骗你的啦', '骗你的'],
  ['sike', 'sike! got you', 'sike'],
  ['sike', '开玩笑啦', '开玩笑啦'],
  ['worship', '膜拜大佬', '膜拜'],
  ['worship', '大佬受我一拜', '大佬受我一拜'],
  ['worship', 'worship the code', 'worship'],
  ['peace', '比耶庆祝', '比耶'],
  ['peace', 'peace and love', 'peace'],
  ['peace', '这把赢了', '赢了'],
  ['peace', '耶✌', '✌'],
  ['doubt', '开始怀疑人生了', '怀疑人生'],
  ['doubt', 'questioning life choices', 'questioning life'],
  ['wakuwaku', '好期待新版本，搓手手', '搓手手'],
  ['wakuwaku', 'waku waku!', 'waku waku'],
  ['wakuwaku', '哇库哇库', '哇库哇库'],
  ['smilepain', '苦笑', '苦笑'],
  ['smilepain', '笑中带泪的一天', '笑中带泪'],
  ['ojisan', '大叔梗发言', '大叔梗'],
  ['ojisan', 'ojisan moment', 'ojisan'],
  ['ojisan', '大叔笑了', '大叔笑了'],
  ['deploy', '部署成功啦', '部署成功啦'],
  ['deploy', '部署成功啦，起飞！', '部署成功啦'],
  ['deploy', '起飞！', '起飞！'],
  ['deploy', '上线啦', '上线啦'],
  ['meeting', '开会摸鱼中', '开会摸鱼'],
  ['meeting', '会议梗预定', '会议梗'],
  ['meeting', 'meeting meme time', 'meeting meme'],
  ['review', '审查一下.jpg', '审查一下.jpg'],
  ['review', '放大镜审查', '放大镜审查'],
  ['review', 'review meme here', 'review meme']
];
for (const [meme, text, alias] of memePositives) {
  test(`matchMeme positive: ${meme} <- ${text}`, () => {
    const r = matchMeme(text);
    assert.ok(r, `应为 ${meme}`);
    assert.equal(r.memeId, meme, JSON.stringify(r));
    assert.equal(r.matched, alias, JSON.stringify(r));
    assert.equal(typeof r.pos, 'number');
    assert.ok(r.pos >= 0);
  });
}

/* ---------- 词边界 / 清洗联动 / 否定 / 引号 / 裸词负例 ---------- */
test('matchMeme: english word boundary negatives (dogecoin / sikes)', () => {
  assert.equal(matchMeme('my dogecoin bag is heavy'), null);
  assert.equal(matchMeme('that really sikes me out'), null);
});
test('matchMeme: meme words inside code blocks never trigger', () => {
  assert.equal(matchMeme('看看这段 `doge` 表情'), null);
  assert.equal(matchMeme('```\n放大镜\n```'), null);
});
test('matchMeme: negation context filters the alias', () => {
  assert.equal(matchMeme('我才不心动呢'), null);
  assert.equal(matchMeme('没骗你的哦'), null);
  assert.equal(matchMeme('never kyun again'), null);   // 否定词在匹配点前 8 字符窗口内
  assert.equal(matchMeme('not kyun now'), null);
});
test('matchMeme: quoted mention is discarded', () => {
  assert.equal(matchMeme('她说「doge」很好笑'), null);
  assert.equal(matchMeme('他写了"放大镜"三个字'), null);
});
test('matchMeme: strict three never fire on bare english words', () => {
  assert.equal(matchMeme('deploy the service now'), null);
  assert.equal(matchMeme('schedule the meeting tomorrow'), null);
  assert.equal(matchMeme('start the code review please'), null);
});
test('matchMeme: bare colloquial nouns removed from deploy/review (daily speech negatives)', () => {
  // 裸「起飞」「放大镜」已从别名表移除：日常语（航空/实物）不得触发梗；显式形仍在
  const byId = {};
  for (const m of MEMES) byId[m.id] = m;
  assert.ok(!byId.deploy.aliases.includes('起飞'), '裸「起飞」不得回潮（保留「起飞！」）');
  assert.ok(!byId.review.aliases.includes('放大镜'), '裸「放大镜」不得回潮（保留「放大镜审查」）');
  assert.equal(matchMeme('飞机马上起飞了'), null);
  assert.equal(matchMeme('帮我找个放大镜看小字'), null);
  assert.equal(matchMeme('飞机马上起飞了！快看'), null, '带感叹号的航空语仍不触发（「起飞！」要求紧邻）');
  assert.equal(matchMeme('起飞！').memeId, 'deploy', '显式口语形「起飞！」保留');
  assert.equal(matchMeme('放大镜审查').memeId, 'review', '显式口语形「放大镜审查」保留');
});
test('matchMeme: explicit:true bypasses negation and quote filters (not code stripping)', () => {
  assert.deepEqual(snap(matchMeme('我才不心动呢', { explicit: true })), { memeId: 'kyun', matched: '心动', pos: 3 });
  assert.equal(matchMeme('她说「放大镜审查」', { explicit: true }).memeId, 'review');
  assert.equal(matchMeme('```\n狗头\n```', { explicit: true }), null, '代码内提及任何模式都不算');
});
test('matchMeme: enabled:false disables matching', () => {
  assert.equal(matchMeme('狗头保命', { enabled: false }), null);
});
test('matchMeme: invalid input -> null', () => {
  assert.equal(matchMeme(null), null);
  assert.equal(matchMeme(''), null);
  assert.equal(matchMeme(123), null);
  assert.equal(matchMeme('普通一句话，什么梗都没有'), null);
});

/* ---------- 同消息多梗取一：显式 > 最长别名 > priority ---------- */
test('matchMeme: longest alias wins across memes', () => {
  // 笑中带泪(4) > 狗头(2) → smilepain，尽管 doge priority 更高
  assert.equal(matchMeme('笑中带泪，狗头保命').memeId, 'smilepain');
});
test('matchMeme: equal alias length falls back to registry priority', () => {
  // 苦笑(smilepain,5) vs 心动(kyun,13) 同为 2 字 → kyun
  assert.equal(matchMeme('又苦笑又心动').memeId, 'kyun');
});
test('matchMeme: explicit invocation alias beats longer casual alias', () => {
  // "review meme"（调用式别名）> "部署成功啦"（更长但非调用式）
  const r = matchMeme('review meme，部署成功啦');
  assert.equal(r.memeId, 'review');
  assert.equal(r.matched, 'review meme');
});

/* ---------- maxLen 与 pos 口径 ---------- */
test('matchMeme: maxLen truncation drops keyword beyond cutoff', () => {
  const beyond = padBeyond + '狗头';
  assert.ok(Array.from(beyond).length > 2048);
  assert.equal(matchMeme(beyond), null);
  assert.equal(matchMeme('狗头' + padBeyond).memeId, 'doge');
});
test('matchMeme: pos is index in cleaned+folded text', () => {
  assert.equal(matchMeme('abc 狗头 def').pos, 4);
  assert.equal(matchMeme('kyun!').pos, 0);
});
