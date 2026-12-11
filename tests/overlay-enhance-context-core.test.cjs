'use strict';
/* A04 纯逻辑分片测试（issue #553）：轮次归一、白名单正文、预算与截断。
 * 被测对象 src/overlay/05-enhance-context-core.js（分片源码，VM 加载，函数声明即 ctx 全局）。
 * 跨 realm 比较一律 JSON 序列化或展开，不用 Node 域 instanceof / assert.throws(…, TypeError)。 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlayPart('05-enhance-context-core.js');
const ctx = vm.createContext({});
vm.runInContext(SRC, ctx, { filename: '05-enhance-context-core.js' });

const SID = 'sess_synth_a04';
const utf8 = (s) => ctx.zuEcUtf8Length(s);

function plain(v) { return JSON.parse(JSON.stringify(v)); }
let RID = 0;
function hdr(tid, extra) {
  return Object.assign({ rowId: ++RID, turnId: tid, productTurnId: tid, kind: 'turnHeader', origin: 'userInput', executionKind: 'agent', state: 'completedSuccess' }, extra || null);
}
function urow(tid, text, extra) { return Object.assign({ rowId: ++RID, turnId: tid, kind: 'userInput', origin: 'realUser', text }, extra || null); }
function arow(tid, text, extra) { return Object.assign({ rowId: ++RID, turnId: tid, kind: 'assistantText', state: 'complete', text }, extra || null); }
function orow(tid, kind, extra) { return Object.assign({ rowId: ++RID, turnId: tid, kind }, extra || null); }
function turn(tid, u, a, opts) {
  const o = opts || {};
  const rows = [hdr(tid, o.headerExtra)];
  if (u !== undefined) rows.push(urow(tid, u, o.userExtra));
  if (a !== undefined) rows.push(arow(tid, a, o.asstExtra));
  return rows;
}
function snap(rows, rowsExtra, snapExtra) {
  return Object.assign({
    sessionId: SID, logEpoch: 'epoch-a04', seq: 7, control: { phase: 'idle' },
    rows: Object.assign({ firstRowId: rows.length ? rows[0].rowId : null, totalCount: rows.length, window: rows }, rowsExtra || null),
  }, snapExtra || null);
}
const BASE_OPTS = { sid: SID, requestedTurns: 10, maxChars: 20000, capacityTokens: 1000000, fixedTokens: 0, draftText: '' };
function build(rows, opts, snapOverride) {
  return plain(ctx.zuEcBuild(snapOverride || snap(rows), Object.assign({}, BASE_OPTS, opts || {})));
}
function hasLoneSurrogate(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (!(d >= 0xdc00 && d <= 0xdfff)) return true;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) return true;
  }
  return false;
}
function noLoneSurrogateIn(res) {
  return res.messages.every((m) => !hasLoneSurrogate(m.content));
}
function fenceCount(s) { return (s.match(/^[ \t]*```/gm) || []).length; }
const MARK = '\n…[已截断]';

test('ZU_EC_* 常量与合同逐项一致', () => {
  assert.equal(ctx.ZU_EC_VERSION, 1);
  assert.deepEqual([...ctx.ZU_EC_TURNS], [1, 3, 5, 10]);
  assert.deepEqual([...ctx.ZU_EC_CHARS], [4000, 8000, 12000, 20000]);
  assert.equal(ctx.ZU_EC_MAX_BYTES, 80000);
  assert.equal(ctx.ZU_EC_MAX_MESSAGES, 20);
  assert.equal(ctx.ZU_EC_OUTPUT_RESERVE, 2048);
  assert.equal(ctx.ZU_EC_UNKNOWN_CAPACITY, 8192);
  assert.equal(ctx.ZU_EC_CAPACITY_MAX, 1000000);
  assert.equal(ctx.ZU_EC_MIN_TAIL_CHARS, 200);
});

test('zuEcUtf8Length / zuEcEstTokens 基础口径', () => {
  assert.equal(utf8(''), 0);
  assert.equal(utf8('abc'), 3);
  assert.equal(utf8('中文'), 6);
  assert.equal(utf8('😀'), 4);
  assert.equal(utf8('a中😀'), 1 + 3 + 4);
  assert.equal(utf8(null), 0);
  assert.equal(utf8(42), 0);
  assert.equal(utf8(undefined), 0);
  assert.equal(ctx.zuEcEstTokens('abcd'), 2);
  assert.equal(ctx.zuEcEstTokens('abcde'), 3);
  assert.equal(ctx.zuEcEstTokens('中文中'), 5); // 9 字节 → ceil(9/2)
  assert.equal(ctx.zuEcEstTokens(''), 0);
  assert.equal(ctx.zuEcEstTokens(7), 0);
});

test('zuEcSanitizeUserText：epilogueStart、链接剥离、占位中性化、控制符', () => {
  assert.equal(ctx.zuEcSanitizeUserText('正文', undefined), '正文');
  assert.equal(ctx.zuEcSanitizeUserText('正文+引擎附加', 2), '正文');
  assert.equal(ctx.zuEcSanitizeUserText('引擎附加', 0), '');
  assert.equal(ctx.zuEcSanitizeUserText('短', 99), '短'); // 超界不截
  assert.equal(ctx.zuEcSanitizeUserText('短', 1.5), '短'); // 非整数不截
  assert.equal(ctx.zuEcSanitizeUserText('看 [源码](src/app.ts) 与 [文档](<docs/guide.md>)。', undefined), '看 源码 与 文档。');
  assert.equal(ctx.zuEcSanitizeUserText('[$部署](skills/x/SKILL.md) [@机器人](plugin://b1) [@名](zcode-element://e1) [#会话](#sess_x1)', undefined), '$部署 @机器人 @名 #会话');
  assert.equal(ctx.zuEcSanitizeUserText('[手写](https://example.com/a?b=1) [内网](http://10.0.0.1:8/y)', undefined), '[手写](https://example.com/a?b=1) [内网](http://10.0.0.1:8/y)');
  assert.equal(ctx.zuEcSanitizeUserText('[\\[转义\\]](rel/path)', undefined), '[转义]');
  assert.equal(ctx.zuEcSanitizeUserText('改 ⟦1:old.ts⟧', undefined), '改 ［1:old.ts］');
  assert.equal(ctx.zuEcSanitizeUserText('a\u0001b\u0007c\u001fd\u007fe', undefined), 'abcde');
  assert.equal(ctx.zuEcSanitizeUserText('保\t留\n换行', undefined), '保\t留\n换行');
  assert.equal(ctx.zuEcSanitizeUserText(null, undefined), '');
  assert.equal(ctx.zuEcSanitizeUserText(42, undefined), '');
});

test('zuEcSanitizeAssistantText：保留链接、中性化占位、剔除控制符', () => {
  assert.equal(ctx.zuEcSanitizeAssistantText('见 [文件](src/x.ts) 与 [官网](https://e.com)。'), '见 [文件](src/x.ts) 与 [官网](https://e.com)。');
  assert.equal(ctx.zuEcSanitizeAssistantText('占位 ⟦2:seg⟧ 结束'), '占位 ［2:seg］ 结束');
  assert.equal(ctx.zuEcSanitizeAssistantText('a\u0000b'), 'ab');
  assert.equal(ctx.zuEcSanitizeAssistantText(undefined), '');
});

test('zuEcGroupTurns：分组、header、升序、rowId 去重', () => {
  const dup = arow('t1', '答');
  const rows = [hdr('t1'), urow('t1', '问'), dup, dup, urow('t2', '相同文本'), urow('t2', '相同文本'), arow('t2', '答二')];
  const groups = plain(ctx.zuEcGroupTurns(rows));
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.key), ['t1', 't2']);
  assert.equal(groups[0].rows.length, 3); // header + userInput + assistant（重复 rowId 只留首次）
  assert.equal(groups[1].rows.length, 3); // 相同文本不同行都保留
  assert.equal(groups[0].header.kind, 'turnHeader');
  const noHeader = plain(ctx.zuEcGroupTurns([urow('t9', '孤行'), arow('t9', '孤答')]));
  assert.equal(noHeader[0].header, null);
  assert.deepEqual(plain(ctx.zuEcGroupTurns([])), []);
  assert.deepEqual(plain(ctx.zuEcGroupTurns(null)), []);
});

test('形状校验：bad_snapshot、sid 必填、draftSession、冻结', () => {
  const rows = turn('t1', '问', '答');
  assert.deepEqual(plain(ctx.zuEcBuild(null, { sid: SID })), {
    state: 'unavailable', requestedTurns: 3, actualTurns: 0, truncated: false, reason: 'bad_snapshot',
    messages: [], turnKeys: [], contextChars: 0, contextBytes: 0, scannedRows: 0,
  });
  assert.equal(plain(ctx.zuEcBuild(snap(rows), {})).reason, 'bad_snapshot'); // opts.sid 必填
  assert.equal(plain(ctx.zuEcBuild(Object.assign(snap(rows), { sessionId: 'sess_other' }), BASE_OPTS)).reason, 'bad_snapshot');
  assert.equal(plain(ctx.zuEcBuild({ sessionId: SID }, BASE_OPTS)).reason, 'bad_snapshot');
  assert.equal(plain(ctx.zuEcBuild(snap(rows, { window: 'nope' }), BASE_OPTS)).reason, 'bad_snapshot');
  const draftRes = plain(ctx.zuEcBuild(snap(rows), Object.assign({}, BASE_OPTS, { draftSession: true })));
  assert.equal(draftRes.state, 'empty');
  assert.equal(draftRes.reason, 'draft_session');
  assert.equal(draftRes.actualTurns, 0);
  const raw = ctx.zuEcBuild(snap(rows), Object.assign({}, BASE_OPTS, { requestedTurns: 1 }));
  assert.ok(Object.isFrozen(raw), '结果对象冻结');
  assert.ok(Object.isFrozen(raw.messages), 'messages 数组冻结');
  assert.ok([...raw.messages].every((m) => Object.isFrozen(m)), '每条消息冻结');
});

test('A10：editRerun 轮算用户轮；被替代/旧分支行不在 window 时不采', () => {
  const rows = [
    ...turn('t1', '问1 SYNTH_A_KEEP', '答1 SYNTH_A_DONE_1'),
    ...turn('t2', '改成绿色，布局仍不变。', '已按绿色方案执行。', { headerExtra: { origin: 'editRerun' } }),
  ];
  const res = build(rows, { requestedTurns: 3 });
  assert.equal(res.state, 'used');
  assert.equal(res.actualTurns, 2); // editRerun 按用户轮计入
  assert.deepEqual(res.messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.equal(res.messages[2].content, '改成绿色，布局仍不变。');
  const dumped = JSON.stringify(res);
  assert.ok(dumped.includes('SYNTH_A_DONE_1'));
  assert.ok(!dumped.includes('SYNTH_SUPERSEDED_DENY')); // 旧分支行不在 window，绝不出现
  assert.equal(res.scannedRows, rows.length);
});

test('A11：尾部的 running/failed/completedInterrupted 轮跳过（还不算历史）；历史中段的同类轮停止；纯内部轮可跳过', () => {
  for (const state of ['running', 'failed', 'completedInterrupted']) {
    const rows = [...turn('t1', '问旧', '答旧'), ...turn('t2', '问新 SYNTH_PENDING_DENY', '答新', { headerExtra: { state } })];
    const res = build(rows, { requestedTurns: 3 });
    // 尾部未完成轮只是「还不算历史」：其行一律不外发，但更早的完成轮照常纳入（用户在生成中打下一条草稿是常态；
    // A09 整链审查实证：把流式尾轮当缺口会让带运行中轮的会话恒 0 历史）
    assert.equal(res.state, 'used', state);
    assert.equal(res.reason, undefined, state);
    assert.equal(res.actualTurns, 1, state);
    assert.deepEqual(res.messages.map((m) => m.content), ['问旧', '答旧'], state);
    assert.ok(!JSON.stringify(res).includes('SYNTH_PENDING_DENY'), state);
    // 只有尾部未完成轮、没有更早的完成轮：空
    const only = build([...turn('t2', '问新 SYNTH_PENDING_DENY', '答新', { headerExtra: { state } })], { requestedTurns: 3 });
    assert.equal(only.state, 'empty', state);
    assert.equal(only.reason, 'no_history', state);
    assert.ok(!JSON.stringify(only).includes('SYNTH_PENDING_DENY'), state);
  }
  // 尾部完成但无助手正文（如只跑了工具）的轮同样跳过，不阻断更早的完成轮
  const noText = build([...turn('t1', '问旧', '答旧'), hdr('t9', { state: 'completedSuccess' }), urow('t9', 'SYNTH_NOTEXT_DENY')], { requestedTurns: 3 });
  assert.equal(noText.state, 'used');
  assert.deepEqual(noText.messages.map((m) => m.content), ['问旧', '答旧']);
  assert.ok(!JSON.stringify(noText).includes('SYNTH_NOTEXT_DENY'));
  // 缺口在中间：只纳入缺口之后（更新）的轮，且不判 partial（§11 修订第 2 条）
  const gapRows = [
    ...turn('t1', 'SYNTH_OLDER_DENY 问', 'SYNTH_OLDER_DENY 答'),
    ...turn('t2', 'SYNTH_GAP_DENY 问', 'SYNTH_GAP_DENY 答', { headerExtra: { state: 'running' } }),
    ...turn('t3', '问三', '答三'),
  ];
  const gapRes = build(gapRows, { requestedTurns: 5, }, snap(gapRows, { firstRowId: (gapRows[0].rowId || 1) - 100 }));
  assert.equal(gapRes.state, 'used');
  assert.equal(gapRes.reason, undefined);
  assert.equal(gapRes.actualTurns, 1);
  assert.equal(gapRes.messages[0].content, '问三');
  assert.ok(!JSON.stringify(gapRes).includes('SYNTH_OLDER_DENY'));
  // 纯内部轮跳过且不阻断更旧轮；controlOnly 同样跳过
  for (const headerExtra of [{ origin: 'workflowLaunch' }, { origin: 'backgroundResult' }, { origin: 'goalContinuation' }, { origin: 'userInput', executionKind: 'controlOnly' }]) {
    const rows = [
      ...turn('t1', '问一', '答一'),
      ...turn('t2', 'SYNTH_INTERNAL_DENY 问', 'SYNTH_INTERNAL_DENY 答', { headerExtra }),
      ...turn('t3', '问三', '答三'),
    ];
    const res = build(rows, { requestedTurns: 3 });
    assert.equal(res.actualTurns, 2, JSON.stringify(headerExtra));
    assert.equal(res.messages[0].content, '问一');
    assert.ok(!JSON.stringify(res).includes('SYNTH_INTERNAL_DENY'));
  }
});

test('尾部轮无 header → tail_unknown；中间残轮停止向旧遍历', () => {
  const tailRows = [...turn('t1', '问', '答'), urow('t9', 'SYNTH_TAIL_DENY 问'), arow('t9', 'SYNTH_TAIL_DENY 答')];
  const tailRes = build(tailRows, { requestedTurns: 3 });
  assert.equal(tailRes.state, 'unavailable');
  assert.equal(tailRes.reason, 'tail_unknown');
  assert.equal(tailRes.actualTurns, 0);
  assert.deepEqual(tailRes.messages, []);
  const onlyTail = build([urow('t9', '问'), arow('t9', '答')], { requestedTurns: 1 });
  assert.equal(onlyTail.reason, 'tail_unknown');
  // 中间残轮：纳入其后（更新）的轮后停止；即使 hasOlderRows 也不判 partial
  const midRows = [...turn('t1', 'SYNTH_RESIDUAL_DENY', 'x'), urow('t2', '残问'), arow('t2', '残答'), ...turn('t3', '问三', '答三')];
  const midRes = build(midRows, { requestedTurns: 3 }, snap(midRows, { firstRowId: 1 }));
  assert.equal(midRes.state, 'used');
  assert.equal(midRes.reason, undefined);
  assert.equal(midRes.actualTurns, 1);
  assert.ok(!JSON.stringify(midRes).includes('SYNTH_RESIDUAL_DENY'));
});

test('A12：1/3/5/10 轮按真轮数取；多段 assistant/user 正文聚合并保序', () => {
  const rows = [];
  for (let i = 1; i <= 6; i++) {
    if (i === 6) {
      rows.push(...turn('t6', '问6一', '答6甲'));
      rows.push(urow('t6', '问6二'), arow('t6', '答6乙'), arow('t6', '答6丙'));
    } else {
      rows.push(...turn('t' + i, '问' + i, '答' + i));
    }
  }
  for (const [n, want] of [[1, 1], [3, 3], [5, 5], [10, 6]]) {
    const res = build(rows, { requestedTurns: n });
    assert.equal(res.actualTurns, want, 'requestedTurns=' + n);
    assert.equal(res.messages.length, want * 2);
    assert.equal(res.state, 'used');
  }
  const all = build(rows, { requestedTurns: 10 });
  assert.equal(all.messages[0].content, '问1'); // 时间顺序：最旧在前
  assert.equal(all.messages[10].content, '问6一\n\n问6二'); // 多段 user 聚合
  assert.equal(all.messages[11].content, '答6甲\n\n答6乙\n\n答6丙'); // 多段 assistant 聚合
  // 真轮数而非消息数/2：6 轮里共有 8 条正文行，若按行数/2 会得 4
  assert.equal(all.actualTurns, 6);
});

test('A13：重复 rowId 去重；同文本不同行不误删', () => {
  const dup = arow('t1', '答');
  const rows = [hdr('t1'), urow('t1', '问'), dup, dup];
  const res = build(rows, { requestedTurns: 1 });
  assert.equal(res.messages[1].content, '答'); // 重复行只保留一次
  const sameRows = [hdr('t2'), urow('t2', '相同文本'), urow('t2', '相同文本'), arow('t2', '答')];
  const sameRes = build(sameRows, { requestedTurns: 1 });
  assert.equal(sameRes.messages[0].content, '相同文本\n\n相同文本'); // 合法相同文本不误删
});

test('A14：hasOlderRows → partial/window_truncated；无更旧行 → no_history', () => {
  const rows = [...turn('t1', '问1', '答1'), ...turn('t2', '问2', '答2')];
  const partial = build(rows, { requestedTurns: 5 }, snap(rows, { firstRowId: rows[0].rowId - 10 }));
  assert.equal(partial.state, 'partial');
  assert.equal(partial.reason, 'window_truncated');
  assert.equal(partial.actualTurns, 2);
  assert.equal(partial.truncated, false);
  assert.deepEqual(partial.messages.map((m) => m.content), ['问1', '答1', '问2', '答2']);
  const runRows = [...turn('t1', 'SYNTH_RUN_DENY', 'SYNTH_RUN_DENY', { headerExtra: { state: 'running' } })];
  assert.deepEqual(
    { state: build([], { requestedTurns: 3 }).state, reason: build([], { requestedTurns: 3 }).reason },
    { state: 'empty', reason: 'no_history' },
  );
  const emptyOlder = build(runRows, { requestedTurns: 3 }, snap(runRows, { firstRowId: 1 }));
  assert.equal(emptyOlder.state, 'empty');
  assert.equal(emptyOlder.reason, 'window_truncated');
  const emptyNoOlder = build(runRows, { requestedTurns: 3 });
  assert.equal(emptyNoOlder.reason, 'no_history');
});

test('A16：reasoning/toolCall/subagent/hookInvocation/timelineMarker/unreadable canary 不外发', () => {
  const rows = [
    hdr('t1'),
    orow('t1', 'reasoning', { text: 'SYNTH_REASONING_DENY' }),
    orow('t1', 'toolCall', { inputText: 'SYNTH_TOOL_INPUT_DENY', input: { file_path: 'SYNTH_TOOL_PATH_DENY' } }),
    orow('t1', 'artifact', { text: 'SYNTH_ARTIFACT_DENY' }),
    orow('t1', 'subagent', { text: 'SYNTH_SUBAGENT_DENY' }),
    orow('t1', 'hookInvocation', { text: 'SYNTH_HOOK_DENY' }),
    orow('t1', 'timelineMarker', { text: 'SYNTH_MARKER_DENY', marker: { summaryRef: 'SYNTH_MARKER_DENY' } }),
    orow('t1', 'unreadable', { text: 'SYNTH_UNREADABLE_DENY' }),
    urow('t1', '正式提问'),
    arow('t1', '正式回答 SYNTH_A_DONE'),
  ];
  const res = build(rows, { requestedTurns: 3 });
  const dumped = JSON.stringify(res);
  for (const canary of ['SYNTH_REASONING_DENY', 'SYNTH_TOOL_INPUT_DENY', 'SYNTH_TOOL_PATH_DENY', 'SYNTH_ARTIFACT_DENY', 'SYNTH_SUBAGENT_DENY', 'SYNTH_HOOK_DENY', 'SYNTH_MARKER_DENY', 'SYNTH_UNREADABLE_DENY']) {
    assert.ok(!dumped.includes(canary), canary);
  }
  assert.ok(dumped.includes('正式提问') && dumped.includes('正式回答 SYNTH_A_DONE'));
});

test('A17：结构化字段不外发；非 http(s) 链接只留 label；用户手写 http(s) 保留', () => {
  const text = '查看 [源码](src/button.tsx) 与 [$部署](skills/deploy/SKILL.md) 以及 [@机器人](plugin://bot) [#会话](#sess_x1) [@名](zcode-element://e1)；文档 [链接](https://example.com/x) 内网 [本地](http://10.0.0.1:8/y)；裸 $skill /cmd @agent #sess_z';
  const rows = [...turn('t1', text, '答复完成。', {
    userExtra: {
      attachments: [{ ref: 'SYNTH_ATTACH_DENY', fileName: 'a.png', mime: 'image/png' }],
      conversationQuotes: [{ text: 'SYNTH_QUOTE_DENY', path: 'q.ts' }],
    },
  })];
  const res = build(rows, { requestedTurns: 1 });
  const user = res.messages[0].content;
  const dumped = JSON.stringify(res);
  for (const deny of ['SYNTH_ATTACH_DENY', 'SYNTH_QUOTE_DENY', 'src/button.tsx', 'skills/deploy', 'plugin://', 'zcode-element://', 'sess_x1', 'sess_z']) {
    assert.ok(!dumped.includes(deny), deny);
  }
  // 裸会话引用 #sess_z（宿主无标签形态，id 即显示文字）是内部标识：中性化为类别词 #session（集成审查修正）
  for (const keep of ['源码', '$部署', '@机器人', '#会话', '@名', '[链接](https://example.com/x)', '[本地](http://10.0.0.1:8/y)', '$skill /cmd @agent #session']) {
    assert.ok(user.includes(keep), keep);
  }
});

test('集成修正：引用链接目标含括号/<...> 形态也只留 label；裸会话 id 中性化；轮键为 __proto__ 不崩', () => {
  // 目标带括号：宿主 LINK_MENTION_MARKDOWN_PATTERN 允许裸目标含 "("，旧正则不匹配会把路径原样外发
  const paren = ctx.zuEcSanitizeUserText('看 [按钮](./src/a(b).tsx) 与 [带括号](../x)/y) 尾', undefined);
  assert.equal(paren, '看 按钮 与 带括号/y) 尾');
  const angled = ctx.zuEcSanitizeUserText('[文](<skills/a b/SKILL.md>) [网](<https://e.example/x>) [反斜杠](dir\\(1\\).ts)', undefined);
  assert.equal(angled, '文 [网](<https://e.example/x>) 反斜杠');
  // 裸会话 id：行首、空白后、以及紧邻标点（`切到#sess_abc,再`）都中性化；句末的 "." 不吞（只在后跟 id 字符时属于 id）；
  // 相近写法（#session 后无下划线）不动。第二轮审查 MINOR：旧正则要求后随空白/串尾，紧邻标点的 id 会原样外发
  const sess = ctx.zuEcSanitizeUserText('#sess_abc 继续 参考 #session_xyz. 之后 #sessions_no 切到#sess_q9,再（#session_z.）尾#sess_end', undefined);
  assert.equal(sess, '#session 继续 参考 #session. 之后 #sessions_no 切到#session,再（#session.）尾#session');
  assert.equal(ctx.zuEcSanitizeUserText('(#sess_x) #session_y.c a#sess_z', undefined), '(#session) #session a#sess_z');   // 括号包裹、id 内部的 ".c" 属于 id；前紧贴字母/数字的不是引用标记（与宿主 INLINE_MENTION_TOKEN_PATTERN 同模型）
  // 轮键撞 Object.prototype 键名：无原型键表，不抛、不串组
  const odd = [...turn('constructor', '问A', '答A'), ...turn('__proto__', '问B', '答B')];
  const oddRes = build(odd, { requestedTurns: 3 });
  assert.equal(oddRes.state, 'used');
  assert.deepEqual(oddRes.messages.map((m) => m.content), ['问A', '答A', '问B', '答B']);
});

test('集成修正：窗口首组是被截断的残轮（轮头在更早行）= 窗口已耗尽 → hasOlderRows 时 partial', () => {
  // 尾窗从某轮中间截起：首组只有该轮的残行、没有 turnHeader（宿主 rows.window 截尾 60 行的常态）
  const rows = [urow('t0', 'SYNTH_CUT_DENY'), arow('t0', 'SYNTH_CUT_DENY'), ...turn('t1', '问1', '答1'), ...turn('t2', '问2', '答2')];
  const partial = build(rows, { requestedTurns: 5 }, snap(rows, { firstRowId: 1 })); // 全序首行是 rowId 1，窗口首行 rowId 不是它
  assert.equal(partial.state, 'partial');
  assert.equal(partial.reason, 'window_truncated');
  assert.equal(partial.actualTurns, 2);
  assert.equal(partial.truncated, false);
  assert.ok(!JSON.stringify(partial).includes('SYNTH_CUT_DENY'));
  // 窗口已覆盖全序（无更旧行）：首组残轮只是会话首部的无轮头行，不判 partial
  const whole = build(rows, { requestedTurns: 5 });
  assert.equal(whole.state, 'used');
  assert.equal(whole.reason, undefined);
  assert.equal(whole.actualTurns, 2);
  // 取满 N 之前没走到残组：used（requestedTurns 只认 1/3/5/10）
  const enough = build(rows, { requestedTurns: 1 }, snap(rows, { firstRowId: 1 }));
  assert.equal(enough.state, 'used');
  assert.equal(enough.actualTurns, 1);
  // 成不了完整链接的保持原样（目标含未转义空白、缺右括号）；"\[" 是转义括号按正文保留；
  // a[0](x) 按 markdown 语义本就是链接（与宿主 parseMentionMarkdown 的文件引用判定同模型），只留 label
  assert.equal(ctx.zuEcSanitizeUserText('数组 a[0](x) 与 \\[转义](y) 和 [空 格](a b) 与 [缺](c', undefined), '数组 a0 与 \\[转义](y) 和 [空 格](a b) 与 [缺](c');
  assert.equal(ctx.zuEcSanitizeUserText('[嵌 [套] label](p/q) 与 [a\\]b](z)', undefined), '嵌 [套] label 与 a]b');
});

function budgetTurn(tid) {
  const u = 'u:' + tid + ':' + 'x'.repeat(197 - tid.length); // 恰 200 字符（纯 ASCII，字节同）
  const a = 'a:' + tid + ':' + 'y'.repeat(1597 - tid.length); // 恰 1600 字符
  return { rows: turn(tid, u, a), u, a };
}

test('B01：4000/8000/12000/20000 上限执行，旧轮先舍，最终恢复时间顺序', () => {
  const turns = [];
  const rows = [];
  for (let i = 1; i <= 10; i++) {
    const t = budgetTurn('t' + i);
    turns[i] = t;
    rows.push(...t.rows);
  }
  assert.equal(rows[0].text, undefined); // 首行是 turnHeader
  const by4000 = build(rows, { requestedTurns: 10, maxChars: 4000 });
  assert.equal(by4000.actualTurns, 2); // 1800×2=3600 ≤ 4000，第 3 轮 5400 > 4000
  assert.equal(by4000.truncated, true);
  assert.equal(by4000.reason, 'budget');
  assert.equal(by4000.messages[0].content, turns[9].u); // 时间顺序：t9 在前
  assert.equal(by4000.messages[2].content, turns[10].u);
  assert.equal(by4000.contextChars, 3600);
  assert.equal(by4000.contextBytes, 3600);
  assert.ok(!JSON.stringify(by4000).includes(turns[1].u));
  const by8000 = build(rows, { requestedTurns: 10, maxChars: 8000 });
  assert.equal(by8000.actualTurns, 4);
  assert.equal(by8000.messages[0].content, turns[7].u);
  const by12000 = build(rows, { requestedTurns: 10, maxChars: 12000 });
  assert.equal(by12000.actualTurns, 6);
  assert.equal(by12000.messages[0].content, turns[5].u);
  const by20000 = build(rows, { requestedTurns: 10, maxChars: 20000 });
  assert.equal(by20000.actualTurns, 10);
  assert.equal(by20000.truncated, false);
  assert.equal(by20000.reason, undefined);
  assert.equal(by20000.messages.length, 20);
  assert.equal(by20000.messages[0].content, turns[1].u);
});

test('B02：最新轮巨大——行边界截断、围栏奇偶回退、不拆代理对；不安全时 budget_exhausted', () => {
  const plain1 = Array.from({ length: 80 }, (_, i) => 'plain ' + i + ' 😀').join('\n') + '\n';
  const code = '```js\n' + Array.from({ length: 200 }, (_, i) => 'code ' + i + ' SYNTH_CODE_CANARY').join('\n') + '\n```\n';
  const bigAsst = plain1 + code;
  const rows = [...turn('told', '问旧', '答旧'), ...turn('tnew', 'u'.repeat(500), bigAsst)];
  const res = build(rows, { requestedTurns: 3, maxChars: 4000, capacityTokens: 8192 });
  assert.equal(res.state, 'used');
  assert.equal(res.actualTurns, 1);
  assert.equal(res.truncated, true);
  assert.equal(res.reason, 'budget');
  assert.equal(res.messages[0].content, 'u'.repeat(500));
  const kept = res.messages[1].content;
  assert.ok(kept.endsWith(MARK), '末尾截断标记');
  assert.ok(kept.length + 500 <= 4000, '总字符不超上限');
  assert.ok(kept.includes('plain 0'), '围栏前内容保留');
  assert.ok(!kept.includes('SYNTH_CODE_CANARY'), '截点后内容丢弃');
  assert.equal(fenceCount(kept) % 2, 0, '不产生未闭合围栏');
  assert.ok(noLoneSurrogateIn(res), '不拆代理对');
  // (a) user 超最新轮限额（3000 > 4000×0.6）且整轮超限 → budget_exhausted
  const bigUser = build(turn('t1', '问'.repeat(3000), '答'.repeat(2000)), { requestedTurns: 1, maxChars: 4000 });
  assert.equal(bigUser.state, 'budget_exhausted');
  assert.equal(bigUser.reason, 'budget');
  assert.deepEqual(bigUser.messages, []);
  // (b) 助手文本切不出完整行 → budget_exhausted
  const noNl = build(turn('t1', 'q'.repeat(100), 'q'.repeat(5000)), { requestedTurns: 1, maxChars: 4000 });
  assert.equal(noNl.state, 'budget_exhausted');
  // (c) token 维度余量不足（余量 < est(user)+100）→ budget_exhausted
  const tokGate = build(turn('t1', 'u'.repeat(500), '答'.repeat(1500)), { requestedTurns: 1, maxChars: 4000, capacityTokens: 8192, fixedTokens: 4600 });
  assert.equal(tokGate.state, 'budget_exhausted');
  // (a2) 包裹错误的行数组（无有效行）→ fail-closed tail_unknown
  const wrapped = build([turn('t1', '问', '答')], { requestedTurns: 1, maxChars: 4000 });
  assert.equal(wrapped.state, 'unavailable');
  assert.equal(wrapped.reason, 'tail_unknown');
  // (d) 截点后无围栏（偶数）→ 正常保留围栏前的行
  const fenced = '```\n' + 'c'.repeat(100) + '\n```\n' + 'y'.repeat(4000) + '\n';
  const evenRes = build(turn('t1', 'u'.repeat(100), fenced), { requestedTurns: 1, maxChars: 4000, capacityTokens: 8192 });
  assert.equal(evenRes.state, 'used');
  const evenKept = evenRes.messages[1].content;
  assert.equal(fenceCount(evenKept), 2, '完整围栏对保留');
  assert.ok(evenKept.includes('ccc') && evenKept.endsWith(MARK));
  assert.ok(noLoneSurrogateIn(evenRes));
});

test('B03：草稿 20000 字符永不截断；只通过 token 预算影响历史', () => {
  const rows = [...turn('t1', '问一', '答一'), ...turn('t2', '问二', '答二'), ...turn('t3', '问三', '答三')];
  const withDraft = build(rows, { requestedTurns: 3, draftText: 'd'.repeat(20000) });
  const noDraft = build(rows, { requestedTurns: 3, draftText: '' });
  assert.deepEqual(withDraft.messages, noDraft.messages); // 大容量下结果一致，草稿不进输出
  assert.equal(withDraft.actualTurns, 3);
  assert.ok(!JSON.stringify(withDraft).includes('dddd'));
  const squeezed = build(rows, { requestedTurns: 3, draftText: 'd'.repeat(20000), capacityTokens: 8192 });
  assert.equal(squeezed.state, 'budget_exhausted'); // est(草稿)=10000 > limitTokens → 0 历史
  assert.deepEqual(squeezed.messages, []);
});

test('B04：多语言/引号/反斜杠/控制符——JSON 可往返，字符与字节分别受限', () => {
  const userText = '中文 "引号" \\反斜杠\t制表😀 控制符\u0001\u0007剔除\u007f保留\n换行';
  const rows = [hdr('t1'), urow('t1', userText), arow('t1', '答\\"混合🎉')];
  const res = build(rows, { requestedTurns: 1, maxChars: 4000 });
  const dumped = JSON.stringify(res);
  const reparsed = JSON.parse(dumped);
  assert.deepEqual(reparsed.messages, res.messages); // JSON 往返一致
  assert.ok(res.messages[0].content.includes('\t') && res.messages[0].content.includes('\n'));
  assert.ok(res.messages[0].content.includes('😀') && res.messages[1].content.includes('🎉'));
  assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(res.messages[0].content), '控制符已剔除');
  assert.ok(res.contextChars <= 4000);
  const sumBytes = [...res.messages].reduce((acc, m) => acc + utf8(m.content), 0);
  assert.equal(res.contextBytes, sumBytes);
  assert.ok(res.contextBytes <= 80000 && res.contextBytes > 0);
});

test('B05：capacityTokens 已知/未知按 8192 兜底', () => {
  const asst = Array.from({ length: 400 }, () => 'a'.repeat(29)).join('\n'); // 11999 字符、有行边界，est ≈ 6000 token
  const rows = [...turn('t1', 'u'.repeat(100), asst)];
  const big = build(rows, { requestedTurns: 1, capacityTokens: 32768 });
  assert.equal(big.state, 'used');
  assert.equal(big.truncated, false);
  assert.equal(big.reason, undefined);
  assert.equal(big.messages[1].content.length, 11999);
  const unknown = build(rows, { requestedTurns: 1, capacityTokens: 8192 });
  assert.equal(unknown.state, 'used');
  assert.equal(unknown.truncated, true);
  assert.ok(unknown.messages[1].content.endsWith(MARK));
  assert.ok(unknown.messages[1].content.length < 12000);
  for (const cap of [4096, 'abc', undefined, 8191, 1000001]) {
    const res = build(rows, { requestedTurns: 1, capacityTokens: cap });
    assert.deepEqual(
      { state: res.state, actualTurns: res.actualTurns, truncated: res.truncated, content: res.messages[1] && res.messages[1].content },
      { state: unknown.state, actualTurns: unknown.actualTurns, truncated: unknown.truncated, content: unknown.messages[1].content },
      'capacityTokens=' + String(cap),
    );
  }
});

test('B06：预算不足以保留任何历史 → budget_exhausted、0 历史', () => {
  const rows = [...turn('t1', 'u'.repeat(100), 'a'.repeat(300))];
  const res = build(rows, { requestedTurns: 1, capacityTokens: 8192, fixedTokens: 5000 });
  assert.equal(res.state, 'budget_exhausted');
  assert.equal(res.reason, 'budget');
  assert.equal(res.actualTurns, 0);
  assert.deepEqual(res.messages, []);
  assert.equal(res.contextChars, 0);
  assert.equal(res.contextBytes, 0);
  assert.ok(!JSON.stringify(res).includes('aaaa'));
});

test('B08：历史 ⟦N:…⟧ 中性化为全角括号，不产生可识别占位 token', () => {
  const rows = [...turn('t1', '改一下 ⟦1:old.ts⟧ 的入口', '见 ⟦2:seg⟧ 说明')];
  const res = build(rows, { requestedTurns: 1 });
  assert.ok(res.messages[0].content.includes('［1:old.ts］'));
  assert.ok(res.messages[1].content.includes('［2:seg］'));
  assert.ok(!JSON.stringify(res).includes('⟦'));
});

test('性能探针：1k/10k 合成行纯逻辑耗时 < 500ms（报告 p50/p95）', () => {
  function genRows(nTurns) {
    const rows = [];
    let rid = 1;
    for (let i = 0; i < nTurns; i++) {
      const tid = 't' + i;
      rows.push({ rowId: rid++, turnId: tid, productTurnId: tid, kind: 'turnHeader', origin: 'userInput', executionKind: 'agent', state: 'completedSuccess' });
      rows.push({ rowId: rid++, turnId: tid, kind: 'reasoning', text: '第' + i + '段思考' });
      rows.push({ rowId: rid++, turnId: tid, kind: 'toolCall', toolName: 'Read', inputText: 'x'.repeat(200) });
      rows.push({ rowId: rid++, turnId: tid, kind: 'userInput', origin: 'realUser', text: '第' + i + '问 ' + 'u'.repeat(180) });
      rows.push({ rowId: rid++, turnId: tid, kind: 'assistantText', state: 'complete', text: '第' + i + '答 ' + 'a'.repeat(400) });
    }
    return rows;
  }
  for (const nTurns of [200, 2000]) {
    const rows = genRows(nTurns);
    const durations = [];
    let last = null;
    for (let run = 0; run < 7; run++) {
      const t0 = performance.now();
      last = build(rows, { requestedTurns: 10 });
      durations.push(performance.now() - t0);
    }
    durations.sort((a, b) => a - b);
    const p50 = durations[3];
    const p95 = durations[Math.min(durations.length - 1, Math.ceil(durations.length * 0.95) - 1)];
    console.log('[perf] rows=' + rows.length + ' p50=' + p50.toFixed(2) + 'ms p95=' + p95.toFixed(2) + 'ms max=' + durations[durations.length - 1].toFixed(2) + 'ms actualTurns=' + last.actualTurns);
    assert.equal(last.actualTurns, 10);
    assert.ok(durations.every((d) => d < 500), '单次 < 500ms');
  }
});

/* ---- 跨域等价用例自检（A06 的 puller 校验对同一文件全绿的前置把关）----
 * 按冻结合同 §4 enhanceContextCheck 复刻迷你校验（fixedTokens 以 0 计，合法例容量留足余量），
 * reason 规则按 §11 修订第 1/3 条。 */
function miniCheck(context, draftText, capacityTokens, maxChars) {
  const TURNS = [1, 3, 5, 10];
  const utf8len = (s) => {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.codePointAt(i);
      if (c >= 0x10000) { n += 4; i += 1; continue; }
      n += c <= 0x7f ? 1 : c <= 0x7ff ? 2 : 3;
    }
    return n;
  };
  const est = (s) => Math.ceil(utf8len(s) / 2);
  const plainObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v) &&
    (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
  const ownKeys = (v) => Object.keys(v);
  if (!plainObj(context) || Array.isArray(context)) return { ok: false, error: 'shape' };
  const keys = ownKeys(context);
  if (keys.some((k) => k === '__proto__' || k === 'constructor' || k === 'prototype')) return { ok: false, error: 'keys' };
  const need = ['version', 'requestedTurns', 'state', 'actualTurns', 'truncated', 'messages'];
  if (keys.some((k) => !['version', 'requestedTurns', 'state', 'actualTurns', 'truncated', 'reason', 'messages'].includes(k)) ||
      need.some((k) => !(k in context))) return { ok: false, error: 'keys' };
  if (context.version !== 1) return { ok: false, error: 'version' };
  if (!TURNS.includes(context.requestedTurns)) return { ok: false, error: 'turns' };
  if (context.state !== 'used' && context.state !== 'partial') return { ok: false, error: 'state' };
  if (!Number.isInteger(context.actualTurns) || context.actualTurns < 1 || context.actualTurns > context.requestedTurns) return { ok: false, error: 'count' };
  if (typeof context.truncated !== 'boolean') return { ok: false, error: 'keys' };
  if (context.reason !== undefined && context.reason !== 'window_truncated' && context.reason !== 'budget') return { ok: false, error: 'keys' };
  if (context.state === 'partial' && context.reason !== 'window_truncated') return { ok: false, error: 'keys' };
  if (context.state === 'used' && context.reason === 'window_truncated') return { ok: false, error: 'keys' };
  if (context.state === 'used' && context.truncated === true && context.reason !== 'budget') return { ok: false, error: 'keys' };
  const ms = context.messages;
  if (!Array.isArray(ms)) return { ok: false, error: 'messages' };
  if (ms.length !== context.actualTurns * 2 || ms.length < 2 || ms.length > 20) return { ok: false, error: 'count' };
  for (let i = 0; i < ms.length; i++) {
    const m = ms[i];
    if (!plainObj(m) || ownKeys(m).length !== 2 || !('role' in m) || !('content' in m)) return { ok: false, error: 'role' };
    const wantRole = i % 2 === 0 ? 'user' : 'assistant';
    if (m.role !== wantRole) return { ok: false, error: 'role' };
    if (typeof m.content !== 'string' || !m.content || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(m.content)) return { ok: false, error: 'content' };
  }
  const totalChars = ms.reduce((a, m) => a + m.content.length, 0);
  if (totalChars > Math.min(maxChars, 20000)) return { ok: false, error: 'size' };
  const totalBytes = ms.reduce((a, m) => a + utf8len(m.content), 0);
  if (totalBytes > 80000) return { ok: false, error: 'bytes' };
  let serialized;
  try { serialized = JSON.stringify(context).length; } catch (e) { return { ok: false, error: 'serialize' }; }
  if (serialized > 400000) return { ok: false, error: 'serialize' };
  const capacity = Number.isInteger(capacityTokens) && capacityTokens >= 8192 && capacityTokens <= 1000000 ? capacityTokens : 8192;
  const limitTokens = Math.max(0, capacity - 2048 - Math.max(1024, Math.floor(capacity * 0.05)) - 0 - est(typeof draftText === 'string' ? draftText : ''));
  const historyTokens = ms.reduce((a, m) => a + est(m.content), 0);
  if (historyTokens > limitTokens) return { ok: false, error: 'budget' };
  return { ok: true, budget: { limitTokens, historyTokens } };
}

test('enhance-context-cases.json：31 例全数符合期望（含 §11 reason 规则）', () => {
  const raw = fs.readFileSync(path.join(__dirname, 'helpers', 'enhance-context-cases.json'), 'utf8');
  const cases = JSON.parse(raw);
  assert.ok(cases.length >= 16);
  const legal = cases.filter((c) => c.expect.ok);
  const illegal = cases.filter((c) => !c.expect.ok);
  assert.ok(legal.length >= 8 && illegal.length >= 8);
  for (const c of cases) {
    assert.ok(plainObjKeysOk(c), 'case 字段齐全: ' + c.id);
    const got = miniCheck(c.context, c.draftText, c.capacityTokens, c.maxChars);
    assert.equal(got.ok, c.expect.ok, c.id + ' → ' + JSON.stringify(got));
    if (!c.expect.ok) assert.equal(got.error, c.expect.error, c.id);
  }
  // §11 修订第 3 条：合法例必须同时含 used+truncated+budget 与 partial
  assert.ok(legal.some((c) => c.context.state === 'used' && c.context.truncated === true && c.context.reason === 'budget'));
  assert.ok(legal.some((c) => c.context.state === 'partial'));
  assert.ok(legal.every((c) => c.context.state !== 'used' || c.context.reason !== 'window_truncated'));
  // 错误码覆盖（bytes/serialize 无法由静态 JSON 构造，见报告说明）
  const covered = new Set(illegal.map((c) => c.expect.error));
  for (const code of ['shape', 'keys', 'version', 'turns', 'state', 'count', 'messages', 'role', 'content', 'size', 'budget']) {
    assert.ok(covered.has(code), '缺错误码用例: ' + code);
  }
});

function plainObjKeysOk(c) {
  return typeof c.id === 'string' && c.context !== undefined && // shape 例的 context 故意非对象
    typeof c.draftText === 'string' && typeof c.capacityTokens === 'number' &&
    typeof c.maxChars === 'number' && c.expect && typeof c.expect.ok === 'boolean';
}

/* ---------- 建议专用：严格目标轮与保结尾截断（本轮新增，此前零覆盖） ---------- */

test('建议严格模式：目标轮不是窗口内最新一组 → turn_identity_mismatch（绝不回退用旧轮）', () => {
  const rows = [...turn('t1', '问1', '答1'), ...turn('t2', '问2', '答2')];
  const res = build(rows, { requestedTurns: 3, targetTurnKey: 't1' });
  assert.equal(res.state, 'unavailable');
  assert.equal(res.reason, 'turn_identity_mismatch');
  assert.equal(res.messages.length, 0);
});

test('建议严格模式：目标轮是最新一组且完成 → used，turnKeys 末位即目标轮', () => {
  const rows = [...turn('t1', '问1', '答1'), ...turn('t2', '问2', '答2')];
  const res = build(rows, { requestedTurns: 3, targetTurnKey: 't2' });
  assert.equal(res.state, 'used');
  assert.equal(res.actualTurns, 2);
  assert.deepEqual(res.turnKeys, ['t1', 't2']);
  assert.equal(res.messages[res.messages.length - 1].role, 'assistant');
  assert.equal(res.targetTurnKey, 't2');
});

test('建议严格模式：目标轮仍在运行 / 缺助手正文 → turn_identity_mismatch', () => {
  const running = [...turn('t1', '问1', '答1'), hdr('t2', { state: 'running' }), urow('t2', '问2')];
  assert.equal(build(running, { requestedTurns: 3, targetTurnKey: 't2' }).reason, 'turn_identity_mismatch');
  const noAssistant = [...turn('t1', '问1', '答1'), hdr('t2'), urow('t2', '问2')];
  assert.equal(build(noAssistant, { requestedTurns: 3, targetTurnKey: 't2' }).reason, 'turn_identity_mismatch');
});

test('建议严格模式：目标轮之后紧跟内部轮（后台结果）不算「非最新」→ used', () => {
  /* 12-11 真机：后台任务完成通知被宿主写成独立 backgroundResult 轮，紧跟真用户轮落进窗口，
   * 严格模式把目标轮误判成非最新而整轮作废。内部轮不占「最新一轮」名额。 */
  const rows = [
    ...turn('t1', '问1', '答1'),
    ...turn('t2', '问2', '答2'),
    hdr('t3', { origin: 'backgroundResult' }),
    arow('t3', '后台任务完成通知'),
  ];
  const res = build(rows, { requestedTurns: 3, targetTurnKey: 't2' });
  assert.equal(res.state, 'used');
  assert.equal(res.targetTurnKey, 't2');
  assert.deepEqual(res.turnKeys, ['t1', 't2'], '内部轮不得混进采集结果');
  assert.equal(res.messages[res.messages.length - 1].role, 'assistant');
});

test('建议严格模式：目标轮自身是内部轮 → 仍 turn_identity_mismatch（不借旧轮冒充本轮）', () => {
  const rows = [
    ...turn('t1', '问1', '答1'),
    hdr('t2', { origin: 'backgroundResult' }),
    arow('t2', '后台任务完成通知'),
  ];
  const res = build(rows, { requestedTurns: 3, targetTurnKey: 't2' });
  assert.equal(res.state, 'unavailable');
  assert.equal(res.reason, 'turn_identity_mismatch');
  assert.equal(res.messages.length, 0);
});

test('keepTail：超长助手正文保留结尾（结论与待确认问题在结尾）', () => {
  const head = 'A'.repeat(6000);
  const tail = '结论：已修复。是否继续运行测试验证？';
  const rows = turn('t1', '修一下这个 bug', head + tail);
  const res = build(rows, { requestedTurns: 1, maxChars: 4000, capacityTokens: 8192, keepTail: true });
  assert.equal(res.state, 'used');
  const assistant = res.messages[res.messages.length - 1].content;
  assert.ok(assistant.endsWith(tail), '助手结尾必须保留');
  assert.ok(assistant.length <= 4000);
});

test('keepTail：超长 CJK 用户正文按开头截断，不再整轮 budget_exhausted', () => {
  const longUser = '用户粘贴的长日志：' + '汉'.repeat(12500);
  const rows = turn('t1', longUser, '已修复，要跑测试吗？');
  const res = build(rows, { requestedTurns: 1, maxChars: 7200, capacityTokens: 8192, keepTail: true });
  assert.notEqual(res.state, 'budget_exhausted', '长用户正文不应让整轮无建议');
  assert.equal(res.state, 'used');
  const user = res.messages[0].content;
  assert.ok(user.startsWith('用户粘贴的长日志：'), '用户正文保开头');
  assert.ok(user.length < longUser.length);
  assert.equal(res.messages[res.messages.length - 1].role, 'assistant');
});

test('keepTail 缺省时行为与普通增强逐字节一致（零行为变化）', () => {
  const rows = turn('t1', '问', '答');
  const a = build(rows, { requestedTurns: 1 });
  const b = build(rows, { requestedTurns: 1, keepTail: false });
  assert.deepEqual(a, b);
  assert.equal(a.turnKeys.length, 1);
});

test('keepTail：ASCII 长正文按实测 token 密度截断，不被按 CJK 最坏口径过压', () => {
  const longUser = 'log line\n'.repeat(3000);
  const rows = turn('t1', longUser, '已修复，要跑测试吗？');
  const res = build(rows, { requestedTurns: 1, maxChars: 7200, capacityTokens: 8192, keepTail: true });
  assert.equal(res.state, 'used');
  const user = res.messages[0].content;
  assert.ok(user.length > 2000, 'ASCII 正文不应被压到 1.3k：实际 ' + user.length);
  assert.ok(user.length <= 2880 + 7, '仍受字符配额约束：实际 ' + user.length);
});

test('keepTail 缺省时预算分支与普通增强逐字节一致（超预算轮仍是 budget_exhausted）', () => {
  const rows = turn('t1', '汉'.repeat(9000), '答'.repeat(9000));
  const a = build(rows, { requestedTurns: 1, maxChars: 4000, capacityTokens: 8192 });
  const b = build(rows, { requestedTurns: 1, maxChars: 4000, capacityTokens: 8192, keepTail: false });
  assert.deepEqual(a, b);
  assert.equal(a.state, 'budget_exhausted', '普通增强语义不变');
  const c = build(rows, { requestedTurns: 1, maxChars: 4000, capacityTokens: 8192, keepTail: true });
  assert.notEqual(c.state, 'budget_exhausted', '建议场景才启用保结尾与用户截断');
});
