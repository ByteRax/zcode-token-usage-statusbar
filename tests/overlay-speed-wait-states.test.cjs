const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { getNamedSlice, sliceOverlay, readOverlaySource } = require('./helpers/overlay-extract.cjs');

// v919 速度格三态（思路借鉴官方 z-devtools 的活动插槽：审批/提问等待先于工具动词、失败轮亮出错）：
// 等待审批 / 等待回答 / 出错。状态判断全部在 zuBarSpeedView（02 分片状态机）；
// 展示层（07 分片的面与图标、02 分片的左卡、11 分片的精简 chip、08 分片的展示协调器）只读结构化 kind 字段。

const NOW = 100000;
function model(lang = 'zh') {
  const ctx = { L: (zh, en) => (lang === 'en' ? en : zh), Date: { now: () => NOW } };
  vm.runInNewContext(sliceOverlay('  var ZU_TOOL_VERBS = {', '  /* v78：消息流 loading 状态词') + '\n' +
    getNamedSlice('zuBarSpeedView') + '\n' +
    sliceOverlay('    /* ---------- 速度格稳定占位：展示模型', '    function zuSpeedFaceHtml(view, autoWidth) {') + '\n', ctx);
  return ctx;
}
const plain = (o) => JSON.parse(JSON.stringify(o));
const running = (tool, extra = {}) => ({ complete: false, characterRate: null, observedMs: 1000, phase: 'tool', runningTool: tool, runningGroup: null, runningSubagents: [], ...extra });
const failed = (extra = {}) => ({ complete: true, state: 'failed', observedLive: true, tokenRate: null, outputTokens: null, ...extra });
const APPROVAL = () => running({ name: 'Bash', status: 'pendingApproval', startedAt: NOW - 12300 });
const QUESTION = () => running({ name: 'AskUserQuestion', status: 'running', startedAt: NOW - 5000 });

test('v919 状态机：pendingApproval 的工具行 → 等待审批（琥珀、无流光、计时从工具行起点算），先于工具动词与工具组', () => {
  const m = model('zh');
  const v = m.zuBarSpeedView(APPROVAL());
  assert.equal(v.kind, 'approval');
  assert.equal(v.cls, 'zu-wait');
  assert.equal(v.phase, 'waiting');
  assert.equal(v.word, false, '等待不是生成：不带流光');
  assert.equal(v.text, '等待审批 12.3s');
  assert.equal(v.statusText, '等待审批');
  assert.equal(v.elapsedMs, 12300);
  assert.equal(v.elapsedText, '12.3s');
  assert.equal(v.toolName, 'Bash');
  // 工具行没写起点（宿主 inputStreaming 行不写 startedAt）：只剩状态词，不出负数、不伪造 0s
  const noStart = m.zuBarSpeedView(running({ name: 'Bash', status: 'pendingApproval', startedAt: null }));
  assert.equal(noStart.kind, 'approval');
  assert.equal(noStart.text, '等待审批');
  assert.equal(noStart.elapsedMs, null);
  assert.equal(noStart.elapsedText, '');
  // 落在 ≥2 连续终端组尾也在等审批：等待态优先于组标签，计时仍从工具行自己起点算
  const grp = m.zuBarSpeedView(APPROVAL({ runningGroup: { kind: 'terminal', startedAt: NOW - 9000 } }));
  assert.equal(grp.kind, 'approval');
  assert.equal(grp.text, '等待审批 12.3s');
  const en = model('en').zuBarSpeedView(APPROVAL());
  assert.equal(en.text, 'Awaiting approval 12.3s');
  assert.equal(en.statusText, 'Awaiting approval');
});

test('v919 状态机：AskUserQuestion 运行中 → 等待回答；普通运行中的工具不受影响', () => {
  const m = model('zh');
  const v = m.zuBarSpeedView(QUESTION());
  assert.equal(v.kind, 'question');
  assert.equal(v.cls, 'zu-wait');
  assert.equal(v.word, false);
  assert.equal(v.text, '等待回答 5.0s');
  assert.equal(v.statusText, '等待回答');
  assert.equal(v.elapsedMs, 5000);
  assert.equal(model('en').zuBarSpeedView(QUESTION()).text, 'Awaiting answer 5.0s');
  // 对照：Bash 正常运行仍走工具动词分支（dim、流光、phase=tool）
  const tool = m.zuBarSpeedView(running({ name: 'Bash', status: 'running', startedAt: NOW - 1500 }));
  assert.equal(tool.kind, 'tool');
  assert.equal(tool.cls, 'dim');
  assert.equal(tool.phase, 'tool');
  assert.equal(tool.word, true);
  assert.equal(tool.text, '执行中 1.5s');
});

test('v919 状态机：亲历的失败轮 → 出错（红色、无流光）；没亲历的历史失败轮与用户停止照旧回退', () => {
  const m = model('zh');
  const v = m.zuBarSpeedView(failed());
  assert.equal(v.kind, 'error');
  assert.equal(v.cls, 'zu-err');
  assert.equal(v.phase, 'error');
  assert.equal(v.word, false);
  assert.equal(v.text, '出错');
  assert.equal(v.statusText, '本轮出错');
  const en = model('en').zuBarSpeedView(failed());
  assert.equal(en.text, 'Error');
  assert.equal(en.statusText, 'Turn failed');
  // 切换会话一步到位捞到的历史失败轮：没亲历，交回调用方回退 DB（返回 null）
  assert.equal(m.zuBarSpeedView(failed({ observedLive: false })), null);
  // 用户主动停止不是出错：缺口径时照旧回退 null，不出「出错」
  assert.equal(m.zuBarSpeedView(failed({ state: 'completedInterrupted' })), null);
  assert.equal(m.zuBarSpeedView(failed({ state: 'completedSuccess' })), null);
});

test('v919 展示层：面的标签与计时、图标类型与路径、全称签名', () => {
  const m = model('zh');
  m.ico = (paths) => '<svg class="ico">' + paths + '</svg>';
  vm.runInNewContext(sliceOverlay('    function zuSpeedIconHtml(view) {', '    /* 速度格全称：aria-label') + '\n', m);
  const a = m.zuBarSpeedView(APPROVAL());
  assert.deepEqual(plain(m.zuSpeedFace(a)), { label: '待批', value: '12s', unit: '', glue: false }, '等待审批面 = 待批 + 已等待时长');
  assert.equal(m.zuSpeedIconKind(a), 'lock');
  assert.equal(m.zuSpeedPhaseSig(a), 'lock');
  assert.ok(m.zuSpeedIconHtml(a).includes('<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'), '锁图标经 ico() 出口');
  // 无计时的等待面换成四字说法（v463 机制）
  const noStart = m.zuBarSpeedView(running({ name: 'Bash', status: 'pendingApproval', startedAt: null }));
  assert.equal(m.zuSpeedFace(noStart).label, '等待审批');
  assert.equal(model('en').zuSpeedFace(noStart).label, 'Waiting');
  // 英文带计时的短标签：内置浏览器用真实浮层样式量宽，Await 会被截成「Aw…」，定 Wait
  const enTimed = model('en');
  assert.equal(enTimed.zuSpeedFace(enTimed.zuBarSpeedView(APPROVAL())).label, 'Wait');
  const q = m.zuBarSpeedView(QUESTION());
  assert.deepEqual(plain(m.zuSpeedFace(q)), { label: '提问', value: '05s', unit: '', glue: false }, '计时与思考态同款两位补零');
  assert.equal(m.zuSpeedIconKind(q), 'help');
  assert.ok(m.zuSpeedIconHtml(q).includes('<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>'), '问号图标经 ico() 出口');
  const e = m.zuBarSpeedView(failed());
  assert.deepEqual(plain(m.zuSpeedFace(e)), { label: '出错', value: '', unit: '', glue: false }, '出错面只有标签');
  assert.equal(m.zuSpeedFace(e).label, '出错', '出错不在四字说法表里，保持原样');
  assert.equal(m.zuSpeedIconKind(e), 'alert');
  assert.equal(m.zuSpeedPhaseSig(e), 'alert');
  assert.ok(m.zuSpeedIconHtml(e).includes('<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>'), '警示图标经 ico() 出口');
  assert.equal(model('en').zuSpeedFace(e).label, 'Error');
});

test('v919 等待态优先于子代理合计速率：Agent 行自己待审批时不被子代理速率面盖住；性能 HUD 把两种等待态归到「等待」', () => {
  const m = model('zh');
  // 子代理合计视图新鲜（3 秒内、2 个在跑）——等待分支仍先于子代理分支
  const subSum = { rate: 120, at: NOW, count: 2 };
  const v = m.zuBarSpeedView(running({ name: 'Agent', status: 'pendingApproval', startedAt: NOW - 2000 }), 2, subSum, 0);
  assert.equal(v.kind, 'approval');
  assert.equal(v.text, '等待审批 2.0s');
  // 对照：同一个 Agent 行只是在跑（没待审批）→ 仍是子代理合计速率面
  const runningAgent = m.zuBarSpeedView(running({ name: 'Agent', status: 'running', startedAt: NOW - 2000 }), 2, subSum, 0);
  assert.equal(runningAgent.kind, 'subagent');
  // 性能 HUD（05 分片 zuHudDecide 是纯函数）：两种等待态显式归 "wait"，不再落到「工具执行中」
  const hud = {};
  vm.runInNewContext(sliceOverlay('  /* 状态机：按证据的强弱排序', '  function zuHudClock(ms) {') + '\nzuHudDecide;', hud);
  const st = running({ name: 'Bash', status: 'pendingApproval', startedAt: NOW - 2000 });
  assert.equal(hud.zuHudDecide({ speedView: v, stats: st, live: true, hasData: true }), 'wait');
  const q = m.zuBarSpeedView(QUESTION());
  assert.equal(hud.zuHudDecide({ speedView: q, stats: QUESTION(), live: true, hasData: true }), 'wait');
  // 显式映射排在思考分支之前：tracker 的 phase 仍是 thinking（最后活动行是推理行）时，等待态也不会被「思考中」抢走
  const thinking = { complete: false, phase: 'thinking', kinds: ['reasoning'] };
  assert.equal(hud.zuHudDecide({ speedView: { kind: 'approval' }, stats: thinking, live: true, hasData: true }), 'wait');
  assert.equal(hud.zuHudDecide({ speedView: { kind: 'question' }, stats: thinking, live: true, hasData: true }), 'wait');
  // 对照：没有工具在跑、tracker 的推理行排在种类集合首位 → 思考（indexOf 命中首位即算存在；工具态各自先于思考判定）
  assert.equal(hud.zuHudDecide({ speedView: null, stats: thinking, live: true, hasData: true }), 'think');
  assert.equal(hud.zuHudDecide({ speedView: { kind: 'tool' }, stats: thinking, live: true, hasData: true }), 'tool', '工具在跑时仍归工具态');
  // 对照：并行子代理仍在跑时 HUD 先归子代理态（与速度格「等待优先于子代理速率」方向相反，规格已写明）
  assert.equal(hud.zuHudDecide({ speedView: { kind: 'approval' }, stats: thinking, live: true, hasData: true, runningSubagents: 2 }), 'agent');
  const tool = m.zuBarSpeedView(running({ name: 'Bash', status: 'running', startedAt: NOW - 1500 }));
  assert.equal(hud.zuHudDecide({ speedView: tool, stats: running({ name: 'Bash', status: 'running' }), live: true, hasData: true }), 'tool', '对照：普通工具仍是 tool');
});

test('v919 tooltip 左卡：两种等待态以计时为主读数并带各自图标；出错态只有标题与说明', () => {
  const m = model('zh');
  m.esc = (s) => String(s);
  m.tpsBandText = () => '';
  vm.runInNewContext(sliceOverlay('    function speedLeftHTML(st, subLine, segs) {', '    var chart = speedChartHTML(o.segs, o.segsHover, o);') + '\n', m);
  const a = m.speedLeftHTML(m.zuBarSpeedView(APPROVAL()), '', []);
  assert.ok(a.includes('<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/>'), '左卡锁图标');
  assert.ok(a.includes('>等待审批</span>'), '标题=状态词');
  assert.ok(a.includes('<div class="zu-sl-main"><span class="zu-sl-val">12.3s</span></div>'), '主读数=已等待时长');
  assert.ok(a.includes('工具 · 等待你的确认'));
  const q = m.speedLeftHTML(m.zuBarSpeedView(QUESTION()), '', []);
  assert.ok(q.includes('<path d="M12 17h.01"/>') && q.includes('<span class="zu-sl-val">5.0s</span>'), '提问：问号 + 计时');
  const e = m.speedLeftHTML(m.zuBarSpeedView(failed()), '', []);
  assert.ok(e.includes('<path d="M12 8v4"/>') && e.includes('>本轮出错</span>'), '出错：警示图标 + 标题');
  assert.ok(!e.includes('zu-sl-val'), '出错态没有计时读数');
  assert.ok(e.includes('可在消息里查看报错或重试'));
});

test('v919 展示协调器：等待态按计时面节流（同态 1s 换一次读数）；出错态过防抖上屏且不会卡死', () => {
  const ctx = {
    ZU_SPEED_DISP_MS: { debounce: 180, minShow: 400, num: 600, color: 400, time: 1000 },
    bridge: { handle: { sid: 's1' }, turnId: 't1' },
  };
  vm.runInNewContext(getNamedSlice('speedDisp') + '\n', ctx);
  const pick = ctx.zuSpDispPick;
  const V = (kind, extra) => Object.assign({ kind, phase: null, cls: 'dim', text: kind }, extra);
  const a1 = V('approval', { phase: 'waiting', cls: 'zu-wait', elapsedMs: 1000, elapsedText: '1.0s', toolName: 'Bash' });
  const a2 = V('approval', { phase: 'waiting', cls: 'zu-wait', elapsedMs: 1600, elapsedText: '1.6s', toolName: 'Bash' });
  assert.equal(pick(a1, 1000), a1, '首拍立即');
  assert.equal(pick(a2, 1600), a1, '同态 600ms：计时面按 time=1000ms 节流，仍显示旧读数');
  assert.equal(pick(a2, 2000), a2, '满 1000ms：换新读数');
  // 等待 → 工具 → 出错：运行态之间的切换都过 180ms 防抖；出错上屏后下一轮的思考态照样能接上
  const tool = V('tool', { phase: 'tool', elapsedMs: 300, elapsedText: '0.3s', toolName: 'Bash' });
  const err = V('error', { phase: 'error', cls: 'zu-err', text: '出错' });
  const think = V('thinking', { phase: 'thinking', elapsedMs: 10, elapsedText: '0.0s' });
  assert.equal(pick(tool, 3000), a2, '等待 → 工具：候选刚出现，仍显示等待态');
  assert.equal(pick(tool, 3200), tool, '候选稳定 200ms：工具态上屏');
  assert.equal(pick(err, 3300), tool, '候选仅稳定 0ms：仍显示工具态');
  assert.equal(pick(err, 3479), tool, '100+ms：仍显示工具态');
  // 灰 → 红是变色：上一次变色（等待→工具，3200）起 400ms 内不再变色（颜色稳定规则），满 400ms 才切
  assert.equal(pick(err, 3599), tool, '变色未满 400ms：仍显示工具态');
  assert.equal(pick(err, 3600), err, '满 400ms 且候选已稳定 300ms：出错上屏');
  assert.equal(pick(err, 5000), err, '出错态保持');
  assert.equal(pick(think, 5100), err);
  assert.equal(pick(think, 5300), think, '下一轮开始：思考态过防抖后接上，不卡在出错');
});

test('v919 精简 chip：等待态带 zu-wait 类与面文案；样式只经语义 Token 取色', () => {
  const m = model('zh');
  m.ttEsc = (x) => String(x);
  vm.runInNewContext(sliceOverlay('    function zuSpeedFaceHtml(view, autoWidth) {', '    function zuSpeedIconHtml(view) {') + '\n', m);
  const sv = m.zuBarSpeedView(APPROVAL());
  const chip = { setAttribute(k, v) { this[k] = v; } };
  vm.runInNewContext(getNamedSlice('tpsChipFace') + '\n', {
    v: { kind: 'live', sv, face: sv }, chip, L: (zh) => zh, tpsBand: () => null, zuSpeedFaceHtml: m.zuSpeedFaceHtml,
  });
  assert.equal(chip.innerHTML, '<span class="zu-live zu-wait"><span class="zu-sp-label">待批</span><span class="zu-sp-val">12s</span></span>', '无流光类、带等待色类');
  assert.equal(chip['aria-label'], '生成速度 等待审批 12.3s');
  const ev = m.zuBarSpeedView(failed());
  const chip2 = { setAttribute(k, v) { this[k] = v; } };
  vm.runInNewContext(getNamedSlice('tpsChipFace') + '\n', {
    v: { kind: 'live', sv: ev, face: ev }, chip: chip2, L: (zh) => zh, tpsBand: () => null, zuSpeedFaceHtml: m.zuSpeedFaceHtml,
  });
  assert.equal(chip2.innerHTML, '<span class="zu-live zu-err"><span class="zu-sp-label">出错</span><span class="zu-sp-val"></span></span>');
  const src = readOverlaySource();
  assert.ok(src.includes('.zu-live.zu-wait{color:var(--zu-ui-c-warning,var(--color-warning,#f5b944))}'), '等待色走 warning 语义 Token（回退只兜宿主变量缺席）');
  assert.ok(src.includes('.zu-live.zu-err{color:var(--zu-ui-c-danger,var(--color-destructive,#ff6b57))}'), '出错色走 danger 语义 Token');
});
