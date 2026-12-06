"use strict";
// v613 自动使用 5 小时重置卡·设置 UI 回归（specs/auto-reset-card.md §6b）：
// ZCode 增强分区位置锁 / 参数卡标记齐全 / arcStatusText 分支 / saveAutoResetPrefs 校验与提交 /
// syncAutoResetBlock 回填与置灰降级。全部切片直跑，零 DOM 依赖。
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("vm");
const fs = require("fs");
const path = require("path");
const { sliceOverlay, readOverlayPart } = require("./helpers/overlay-extract.cjs");

function runFn(slice, ctx) {
  vm.runInNewContext(slice, ctx);
  return ctx;
}

test("auto-reset row sits third in ZCode 增强 (after qresume and q-autorun)", () => {
  const frag = sliceOverlay('data-sec="zcode-enhance"', 'data-sec="stats"');
  const at = (s) => frag.indexOf(s);
  assert.ok(at('class="zu-qresume"') >= 0, "自动续跑行在本分区（v606 位置锁）");
  assert.ok(at('class="zu-qresume"') < at('class="zu-q-autorun"'), "自动续跑保持首位");
  assert.ok(at('class="zu-q-autorun"') < at('class="zu-auto-reset-card"'), "自动核销卡在队列自动执行之后");
  assert.ok(at('class="zu-auto-reset-card"') < at('class="zu-auto-reset-params'), "参数卡紧随开关行");
  assert.ok(frag.includes('class="zu-arc-status-head" role="status"'), "状态文字内联在标题后");
  /* v626（12-05 用户要求：不要放设置底部——底部反馈行所有分区共用）：保存 / 开关的反馈位紧跟状态头、同在开关行标题里
   * （源码里 settingRow 的标题实参；说明 <em> 是 settingRow 运行时拼的），字符序锁住位置；样式与状态头同一条规则 */
  const rowAt = frag.indexOf('settingRow(\'<input type="checkbox" class="zu-auto-reset-card">');
  const headAt = frag.indexOf('<span class="zu-arc-status-head" role="status"></span><span class="zu-arc-feedback" role="status"></span>');
  assert.ok(rowAt > 0 && headAt > rowAt && headAt < frag.indexOf('<span class="zu-arc-desc"></span>'),
    "反馈位紧跟状态头（同在开关行标题里、在触发说明之前）");
  const s06 = readOverlayPart("06-instance-dom-and-styles.js");
  assert.ok(s06.includes('.zu-settings .zu-arc-status-head,.zu-settings .zu-arc-feedback{font-size:var(--zu-ui-fs-xs,'),
    "反馈位与状态头同一条样式规则");
  /* 失败态要红：弱化色那条必须带 :not(.zu-feedback-error)——通用错误色规则 .zu-feedback-error 只有一个类，
   * 优先级压不过这里的两个类（真机实测：不带 :not 时失败态挂上了错误类却仍是灰的） */
  assert.ok(s06.includes('.zu-settings .zu-arc-feedback:not(.zu-feedback-error){color:var(--zu-ui-c-text-subtle,'),
    "弱化色带 :not(.zu-feedback-error)：失败态让位给通用红色规则");
  assert.ok(!/\.zu-arc-feedback\{[^}]*(color|margin-left):/.test(s06), "反馈位不带 :not 的规则里不得声明颜色或外边距（颜色会盖住错误色；外边距会让「 · 」分隔比状态头内部宽）");
  assert.ok(s06.includes('.zu-settings .zu-arc-status-head{margin-left:8px}'), "8px 间距只留给状态头（它与标题之间）");
  assert.ok(frag.includes('class="zu-arc-lbl"'), "标签定宽成列");
});

test("params card carries five numeric inputs, save and status", () => {
  const frag = sliceOverlay('class="zu-auto-reset-params', 'class="zu-task-bg-badge"');
  for (const key of ["min_used_percent", "min_reset_remain_min", "max_card_expire_min", "cooldown_min", "high_water_poll_sec"]) {
    assert.ok(frag.includes('data-arc-key="' + key + '"'), key + " 输入在场");
  }
  assert.ok(frag.includes('class="zu-arc-save"'), "保存按钮在场");
  /* v622：按钮行并入参数网格内（贴第二行行尾省一行高度）——锁「在 .zu-arc-grid 内部、且是最后一个子项」。
   * 只查类名存在查不出位置；用「grid 开标签 < actions < grid 闭标签」的字符序锁住嵌套关系 */
  const gOpen = frag.indexOf('<div class="zu-arc-grid">'), gClose = frag.indexOf("</div>", frag.indexOf('data-arc-key="high_water_poll_sec"'));
  const acts = frag.indexOf('<div class="zu-arc-actions">');
  assert.ok(gOpen > 0 && acts > gOpen, "按钮行在参数网格内（非网格外的独立行）");
  assert.ok(acts > frag.indexOf('data-arc-key="high_water_poll_sec"'), "按钮行排在最后一个输入之后");
  assert.ok(gClose > acts, "网格闭标签在按钮行之后——按钮行是网格的末位子项");
  /* CSS 同锁：贴行尾靠 margin-left:auto（丢了它按钮会紧贴「快查间隔」而非靠右）；去掉 justify-content:flex-end（独立行时代的遗留） */
  const cssFrag = sliceOverlay(".zu-settings .zu-arc-actions{", "\n");
  assert.ok(/\.zu-arc-actions\{[^}]*margin-left:auto/.test(cssFrag), "按钮行 margin-left:auto 贴行尾");
  assert.ok(frag.indexOf('class="zu-arc-save"') >= 0 && frag.indexOf('class="zu-arc-save"') < frag.indexOf('class="zu-arc-logbtn"'), "保存与查看记录并排");
  assert.ok(frag.includes('class="zu-arc-logbtn"'), "查看记录按钮在场");
  assert.ok(frag.includes('class="zu-arc-logdlg" hidden'), "记录弹框默认隐藏");
  assert.ok(frag.includes('class="zu-arc-logcard"') && frag.includes("aria-modal"), "模态卡壳（统计详情同款）");
  assert.ok(frag.includes('class="zu-arc-loghead"') && frag.includes('class="zu-arc-logttl"'), "图标+标题头在场");
  assert.ok(frag.includes('class="zu-arc-logdlg-close"'), "关闭按钮在场");
  assert.ok(frag.includes('class="zu-arc-logtbl"'), "记录表在场");
  assert.ok(frag.includes('class="zu-arc-logempty" hidden'), "空态提示在场");
  assert.ok(frag.includes('class="zu-arc-logfoot"'), "口径脚注在场");
  /* v621（用户拍板）：五键下限 1、快查间隔下限 30——输入框 min 属性与校验表同步，防「界面放行、后端拒绝」 */
  for (const m of [['min_used_percent', 1], ['min_reset_remain_min', 1], ['max_card_expire_min', 1], ['cooldown_min', 1], ['high_water_poll_sec', 30]]) {
    const at = frag.indexOf('data-arc-key="' + m[0] + '"');
    assert.ok(at >= 0, m[0] + " 在场");
    assert.ok(frag.slice(at, at + 90).indexOf('min="' + m[1] + '"') >= 0, m[0] + " 输入框 min=" + m[1]);
  }
});

test("arcStatusText branches: missing / configError / frozen / off / armed", () => {
  const ctx = { L: (z) => z, state: {} };
  runFn(sliceOverlay("function arcFmtClock", "function syncAutoResetBlock"), ctx);
  const f = ctx.arcStatusText;
  assert.match(f(null), /需更新插件/);
  assert.match(f({ configError: "threshold invalid" }), /配置无效/);
  assert.match(f({ frozen: true, frozenReason: "consecutive failures", enabled: true }), /已暂停：consecutive failures/);
  assert.equal(f({ enabled: false }), "已关闭");
  const armed = f({ enabled: true, cooldownSec: 42, lastDecision: { ok: true, percent: 98 } });
  assert.match(armed, /待命中/);
  assert.match(armed, /冷却 42s/);
  assert.match(armed, /判定 98%/);
  const last = f({ enabled: true, lastResult: { ok: true, at: new Date(2026, 11, 4, 18, 47).getTime() } });
  assert.match(last, /待命中/);
  assert.match(last, /上次核销 12-04 18:47/);
  /* v625：存量 dry_run 暂停——开关行只有一行宽，状态头只放短句（原因在触发说明那一行，见 syncArcDesc 用例） */
  assert.equal(f({ configError: "dry_run removed", enabled: true }), "已暂停：点「保存」恢复");
  const en = { L: (z, e) => e, state: {} };
  runFn(sliceOverlay("function arcFmtClock", "function syncAutoResetBlock"), en);
  assert.equal(en.arcStatusText({ configError: "dry_run removed", enabled: true }), "Paused: click Save to resume");
  assert.match(en.arcStatusText({ configError: "threshold invalid" }), /Invalid config/);
});

/* v626 内联反馈位桩（.zu-arc-feedback）：记文案与错误态（zu-feedback-error） */
function mkFb() {
  const n = { textContent: "", err: false, classList: { toggle: (cls, force) => { if (cls === "zu-feedback-error") n.err = !!force; } } };
  return n;
}
const ARC_VALID = { min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 };
function fakePanel(opts) {
  const inputs = {};
  for (const [k, v] of Object.entries(opts.nums || {})) {
    inputs['.zu-arc-num[data-arc-key="' + k + '"]'] = { value: String(v), getAttribute: () => k };
  }
  const box = { checked: false, disabled: false };
  const dry = { checked: !!opts.dry };
  const fb = mkFb();
  const params = {
    off: null,
    classList: { toggle: (cls, force) => { if (cls === "zu-arc-off") params.off = force; } },
    querySelector: (sel) => (sel === ".zu-arc-dry" ? dry : sel === ".zu-arc-status-head" ? opts.status : inputs[sel] || null),
  };
  const dlg = opts.dialog || null;   // v613 记录弹框桩（sync 尾部会刷新可见的弹框）
  const panel = {
    querySelector: (sel) => (sel === ".zu-auto-reset-card" ? box : sel === ".zu-auto-reset-params" ? params
      : sel === ".zu-arc-logdlg" ? dlg : sel === ".zu-arc-feedback" ? fb : inputs[sel] || (sel === ".zu-arc-dry" ? dry : sel === ".zu-arc-status-head" ? opts.status : null)),
  };
  return { panel, box, dry, params, status: opts.status, inputs, fb };
}

test("saveAutoResetPrefs: invalid value rejected without request, valid patch submitted and clears dirty", () => {
  const reqs = [];
  let footer = 0;
  const status = { textContent: "" };
  const ctx = Object.assign(fakePanel({ nums: { min_used_percent: "", min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 }, status }), {
    L: (z) => z,
    state: { arcDirty: { min_used_percent: true } },
    showSettingsFeedback: () => { footer++; },   // 底部全局反馈行：本分区不该再写它（v626）
    pluginRequest: (action, extra, done) => { reqs.push([action, extra]); done({ ok: true }); },
    inactive: () => false,
    document: { activeElement: null },
    lastQuotaAll: null,
    setTimeout, clearTimeout,
  });
  runFn(sliceOverlay("function arcFmtClock", "function syncPanel"), ctx);   // 组合切片：含 syncAutoResetBlock 真实现
  ctx.saveAutoResetPrefs();
  assert.equal(reqs.length, 0, "空值非法：不发请求");
  assert.equal(ctx.fb.textContent, " · 已用阈值 需为 1~100 的整数", "v617 提示带字段与合法范围（v632 起下限 1）——v626 起写在状态头后的反馈位");
  assert.equal(ctx.fb.err, true, "校验失败：错误态");
  assert.equal(footer, 0, "不写设置底部的全局反馈行");

  ctx.panel.querySelector('.zu-arc-num[data-arc-key="min_used_percent"]').value = "10";   // v617 新下限边界值
  ctx.saveAutoResetPrefs();
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0][0], "auto-reset-card");
  assert.deepEqual(JSON.parse(JSON.stringify(reqs[0][1].patch)), { min_used_percent: 10, min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 });
  assert.equal(ctx.state.arcDirty, null, "成功后清脏标记");
  assert.equal(ctx.fb.textContent, " · 已保存", "回执成功：内联显已保存");
  assert.equal(ctx.fb.err, false, "成功态不标红");
  assert.equal(footer, 0, "全程不写底部反馈行");
});

test("saveAutoResetPrefs: unknown action error marks stale and re-syncs", () => {
  const status = { textContent: "" };
  const ctx = Object.assign(fakePanel({ nums: { min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 }, status }), {
    L: (z) => z,
    state: {},
    showSettingsFeedback: () => {},
    pluginRequest: (action, extra, done) => done({ ok: false, error: "unknown action: auto-reset-card" }),
    inactive: () => false,
    document: { activeElement: null },
    lastQuotaAll: { autoReset: { enabled: true, dryRun: false, cfg: { min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 } } },
    setTimeout, clearTimeout,
  });
  runFn(sliceOverlay("function arcFmtClock", "function syncPanel"), ctx);   // 组合切片：含 syncAutoResetBlock 真实现
  ctx.saveAutoResetPrefs();
  assert.equal(ctx.state.autoResetActionStale, true, "旧主进程动作未知 → 置陈旧标记");
  assert.equal(ctx.fb.textContent, " · 保存失败，请重试", "失败回执：内联错误（v626）");
  assert.equal(ctx.fb.err, true);
  /* 变异审查（M05）：删掉失败路径里的 syncAutoResetBlock() 后此前没有用例变红——用例名写着 re-syncs 却只断言了标记。
   * 这里断言 sync 的两个效果：动作过期后开关置灰、状态头换成重启提示 */
  assert.equal(ctx.box.disabled, true, "动作未知：重新同步后开关置灰");
  assert.match(ctx.status.textContent, /完全重启/, "动作未知：状态头提示需完全重启");
});

test("v626 inline feedback: pending until the receipt, saved / failed inline; editing a value clears it; the toggle shares the slot", () => {
  // 12-05 用户要求：保存 / 开关的反馈放状态头之后，不放设置底部（底部那条反馈行所有分区共用）。
  const PENDING = " · 操作已发出，等待确认…";
  const boot = (pluginRequest, extra) => {
    const foot = { n: 0 };
    const ctx = Object.assign(fakePanel({ nums: ARC_VALID, status: { textContent: "· 待命中" } }), Object.assign({
      L: (z) => z, state: { arcDirty: {} },
      showSettingsFeedback: () => { foot.n++; },   // 底部全局反馈行：一次都不该被写
      pluginRequest, inactive: () => false, document: { activeElement: null }, lastQuotaAll: null, setTimeout, clearTimeout,
    }, extra || {}));
    runFn(sliceOverlay("function arcFmtClock", "function syncPanel"), ctx);   // 真实 arcFeedback / syncAutoResetBlock / syncArcDesc
    return { ctx, foot };
  };
  // change 委托里「开关 + 参数输入」两支（含顶层 return，包一层函数再跑）
  const HANDLER = "(function () {\n" + sliceOverlay('if (t2.classList.contains("zu-auto-reset-card")) {', 'if (t2.classList.contains("zu-task-bg-badge")) {') + "\n})()";
  // ① 保存：回执前「操作已发出」，回执后「已保存」；状态头不被反馈覆盖
  let done;
  const a = boot((action, extra, d) => { done = d; });
  a.ctx.saveAutoResetPrefs();
  assert.equal(a.ctx.fb.textContent, PENDING, "回执前：操作已发出，等待确认");
  assert.equal(a.ctx.fb.err, false, "等待中不标红");
  assert.equal(a.ctx.status.textContent, "· 待命中", "反馈不写状态头（状态头只归额度视图刷新）");
  /* 变异审查（M11）：规格「两个节点互不覆盖」此前没有用例锁——额度视图每帧刷新状态头，不得顺手抹掉等待中的反馈
   * （真机失焦窗口的请求通道 5 秒一拍，等待态会跨多帧） */
  a.ctx.lastQuotaAll = { autoReset: { enabled: true, cooldownSec: 42, cfg: ARC_VALID } };
  a.ctx.syncAutoResetBlock();
  assert.equal(a.ctx.fb.textContent, PENDING, "额度视图刷新不清等待中的反馈");
  assert.equal(a.ctx.status.textContent, "· 待命中 · 冷却 42s", "状态头照常由视图刷新（这一帧确实写过状态头，反馈位却没被动）");
  done({ ok: true });
  assert.equal(a.ctx.fb.textContent, " · 已保存", "回执成功：内联已保存");
  assert.equal(a.ctx.state.arcDirty, null, "成功后清脏标记");
  assert.equal(a.foot.n, 0, "保存全程不写底部全局反馈行");
  // ② 回执失败：红色「保存失败」
  const b = boot((action, extra, d) => d({ ok: false, error: "config write failed" }), { lastQuotaAll: { autoReset: { enabled: true, cfg: ARC_VALID } } });
  b.ctx.saveAutoResetPrefs();
  assert.equal(b.ctx.fb.textContent, " · 保存失败，请重试");
  assert.equal(b.ctx.fb.err, true, "失败态标红");
  assert.equal(b.foot.n, 0);
  // ③ 编辑任一参数即清（「已保存」不能挂在一堆未保存的改动旁边）
  a.ctx.t2 = { value: "50", classList: { contains: (c) => c === "zu-arc-num" }, getAttribute: (n) => (n === "data-arc-key" ? "min_used_percent" : null) };
  runFn(HANDLER, a.ctx);
  assert.equal(a.ctx.fb.textContent, "", "一动参数就清掉上一次的反馈");
  assert.equal(a.ctx.fb.err, false);
  assert.equal(a.ctx.state.arcDirty.min_used_percent, true, "编辑标记照常记下");
  // ④ 开关走同一个反馈位：回执前「操作已发出」、成功「已保存」；失败回滚开关并标红
  let doneT, lastExtra;
  a.ctx.pluginRequest = (action, extra, d) => { doneT = d; lastExtra = extra; };
  a.ctx.t2 = { checked: true, classList: { contains: (c) => c === "zu-auto-reset-card" } };
  runFn(HANDLER, a.ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(lastExtra.patch)), { enabled: true }, "开关补丁只有 enabled");
  assert.equal(a.ctx.fb.textContent, PENDING, "拨开关：反馈同样内联");
  assert.equal(a.ctx.fb.err, false, "开关等待中不标红");
  doneT({ ok: true });
  assert.equal(a.ctx.fb.textContent, " · 已保存", "开关回执成功：内联已保存（变异批 M4 存活暴露：此前只测了开关的失败路径）");
  assert.equal(a.foot.n, 0, "开关成功回执不写底部反馈行");
  a.ctx.t2 = { checked: true, classList: { contains: (c) => c === "zu-auto-reset-card" } };
  runFn(HANDLER, a.ctx);
  doneT({ ok: false, error: "unknown action: auto-reset-card" });
  assert.equal(a.ctx.t2.checked, false, "失败回滚开关");
  assert.equal(a.ctx.state.autoResetActionStale, true, "动作未知的回执照样置陈旧标记");
  assert.equal(a.ctx.fb.textContent, " · 保存失败，请重试");
  assert.equal(a.ctx.fb.err, true, "开关失败态标红");
  assert.equal(a.foot.n, 0, "开关全程不写底部全局反馈行");
  /* 变异审查（M06）：开关失败路径里的 syncAutoResetBlock() 同样要有断言咬住——动作过期后开关置灰、状态头换成重启提示
   * （① 里已给 a 一份额度视图，这里的置灰只可能来自 stale 标记） */
  assert.equal(a.ctx.box.disabled, true, "动作未知：重新同步后开关置灰");
  assert.match(a.ctx.status.textContent, /完全重启/, "动作未知：状态头提示需完全重启");
  // ⑤ 英文界面同款：等待、已保存、失败、校验提示（变异审查 M15：英文失败文案此前无锁）
  let doneE;
  const en = boot((action, extra, d) => { doneE = d; }, { L: (z, e) => e });
  en.ctx.saveAutoResetPrefs();
  assert.equal(en.ctx.fb.textContent, " · Sent; awaiting confirmation…", "英文等待态");
  assert.equal(en.ctx.fb.err, false);
  doneE({ ok: true });
  assert.equal(en.ctx.fb.textContent, " · Saved");
  en.ctx.pluginRequest = (action, extra, d) => d({ ok: false, error: "boom" });
  en.ctx.saveAutoResetPrefs();
  assert.equal(en.ctx.fb.textContent, " · Save failed; try again", "英文失败态");
  assert.equal(en.ctx.fb.err, true);
  en.ctx.panel.querySelector('.zu-arc-num[data-arc-key="min_used_percent"]').value = "0";
  en.ctx.saveAutoResetPrefs();
  assert.equal(en.ctx.fb.textContent, " · Used threshold must be a whole number from 1~100", "英文校验提示");
  assert.equal(en.ctx.fb.err, true);
  // ⑥ 迟到回执：实例已停用（inactive）后到达的回执不再动反馈与脏标记（既有守卫，此前从未被 true 的桩走过）
  let doneL;
  const late = boot((action, extra, d) => { doneL = d; }, { inactive: () => true });
  late.ctx.saveAutoResetPrefs();
  assert.equal(late.ctx.fb.textContent, PENDING, "停用前已发出的等待提示");
  doneL({ ok: true });
  assert.equal(late.ctx.fb.textContent, PENDING, "停用后迟到的回执不写反馈");
  assert.notEqual(late.ctx.state.arcDirty, null, "停用后迟到的回执不清脏标记");
  late.ctx.pluginRequest = (action, extra, d) => { doneL = d; };
  late.ctx.t2 = { checked: true, classList: { contains: (c) => c === "zu-auto-reset-card" } };
  runFn(HANDLER, late.ctx);
  doneL({ ok: false, error: "late" });
  assert.equal(late.ctx.t2.checked, true, "停用后迟到的失败回执不回滚开关");
  assert.equal(late.ctx.fb.textContent, PENDING, "停用后迟到的失败回执不写反馈");
});

test("v631 receipt seeds the cached view: status flips on the receipt, engine fields preserved, old receipts keep today's behavior", () => {
  // 12-05 用户实测：拨开开关后「已关闭」挂了几秒、参数卡锁着——状态头读的是上一班数据帧。
  // 回执带 applied（主进程返回的写入后全量配置）时立即种进缓存视图；旧回执（无 applied）保持原行为。
  const APPLIED_ON = { enabled: true, min_used_percent: 10, min_reset_remain_min: 120, max_card_expire_min: 20, cooldown_min: 10, high_water_poll_sec: 60 };
  const HANDLER = "(function () {\n" + sliceOverlay('if (t2.classList.contains("zu-auto-reset-card")) {', 'if (t2.classList.contains("zu-task-bg-badge")) {') + "\n})()";
  const boot = (lastQuotaAll) => {
    const foot = { n: 0 };
    const ctx = Object.assign(fakePanel({ nums: ARC_VALID, status: { textContent: "· 旧" } }), {
      L: (z) => z, state: { arcDirty: {} },
      showSettingsFeedback: () => { foot.n++; },
      pluginRequest: () => {}, inactive: () => false, document: { activeElement: null },
      lastQuotaAll, setTimeout, clearTimeout,
    });
    runFn(sliceOverlay("function arcFmtClock", "function syncPanel"), ctx);   // 真实 arcSeedApplied / syncAutoResetBlock / syncArcDesc
    return { ctx, foot };
  };
  // ① 开关开：无视图时种出新视图，状态头立即「待命中」、参数卡解锁
  let doneT;
  const a = boot(null);
  a.ctx.pluginRequest = (action, extra, d) => { doneT = d; };
  a.ctx.t2 = { checked: true, classList: { contains: (c) => c === "zu-auto-reset-card" } };
  runFn(HANDLER, a.ctx);
  doneT({ ok: true, applied: APPLIED_ON });
  assert.equal(a.ctx.lastQuotaAll.autoReset.enabled, true, "回执 ok 即种入 enabled");
  assert.deepEqual(JSON.parse(JSON.stringify(a.ctx.lastQuotaAll.autoReset.cfg)), { min_used_percent: 10, min_reset_remain_min: 120, max_card_expire_min: 20, cooldown_min: 10, high_water_poll_sec: 60 }, "cfg 来自 applied");
  assert.equal(a.ctx.status.textContent, "· 待命中", "状态头不等下一班数据帧");
  assert.equal(a.ctx.params.off, false, "参数卡解锁");
  assert.equal(a.ctx.box.checked, true);
  assert.equal(a.ctx.fb.textContent, " · 已保存");
  assert.equal(a.foot.n, 0);
  // ② 引擎侧字段保留、prev 与其它帧字段不被原地改
  const prev = { enabled: false, frozen: true, frozenReason: "consecutive failures", cooldownSec: 42, configError: "", cfg: { min_used_percent: 50, min_reset_remain_min: 60, max_card_expire_min: 60, cooldown_min: 5, high_water_poll_sec: 60 }, log: [{ at: 1, k: "ok" }] };
  const prevSnapshot = JSON.parse(JSON.stringify(prev));
  const frame = { autoReset: prev, other: 1 };
  const b = boot(frame);
  b.ctx.pluginRequest = (action, extra, d) => { doneT = d; };
  b.ctx.t2 = { checked: true, classList: { contains: (c) => c === "zu-auto-reset-card" } };
  runFn(HANDLER, b.ctx);
  doneT({ ok: true, applied: APPLIED_ON });
  const seeded = b.ctx.lastQuotaAll.autoReset;
  assert.equal(seeded.frozen, true, "frozen 等引擎侧字段原样保留");
  assert.equal(seeded.frozenReason, "consecutive failures");
  assert.equal(seeded.cooldownSec, 42);
  assert.equal(seeded.log.length, 1, "记录保留");
  assert.deepEqual(JSON.parse(JSON.stringify(prev)), prevSnapshot, "prev 对象未被原地改");
  assert.equal(frame.other, 1, "帧上其它字段保留");
  assert.equal(b.ctx.lastQuotaAll.other, 1);
  assert.notEqual(b.ctx.lastQuotaAll, frame, "lastQuotaAll 换成新对象（不可变替换）");
  assert.match(b.ctx.status.textContent, /已暂停：consecutive failures/, "冻结态不被回执掩盖（解冻仍归引擎）");
  // ③ 开关关：种入 enabled=false，状态头立即「已关闭」
  const c = boot(null);
  c.ctx.pluginRequest = (action, extra, d) => { doneT = d; };
  c.ctx.t2 = { checked: false, classList: { contains: (c) => c === "zu-auto-reset-card" } };
  runFn(HANDLER, c.ctx);
  doneT({ ok: true, applied: Object.assign({}, APPLIED_ON, { enabled: false }) });
  assert.equal(c.ctx.lastQuotaAll.autoReset.enabled, false);
  assert.equal(c.ctx.status.textContent, "· 已关闭", "关：状态头同样立即翻转");
  assert.equal(c.ctx.params.off, true, "关：参数卡照常锁上");
  // ④ 参数保存清 configError；只拨开关保留（v625 语义不变）
  const d = boot({ autoReset: { enabled: true, configError: "dry_run removed", cfg: ARC_VALID } });
  const desc = { textContent: "" };   // 说明行桩（syncArcDesc 只认 .zu-arc-desc）
  d.ctx.panel.querySelector = ((orig) => (sel) => (sel === ".zu-arc-desc" ? desc : orig(sel)))(d.ctx.panel.querySelector);
  d.ctx.panel.querySelectorAll = (sel) => (sel === ".zu-arc-num[data-arc-key]" ? Object.values(d.ctx.inputs) : []);
  let doneS;
  d.ctx.pluginRequest = (action, extra, cd) => { doneS = cd; };
  d.ctx.saveAutoResetPrefs();
  doneS({ ok: true, applied: APPLIED_ON });
  assert.equal(d.ctx.state.arcCfgError, "", "参数保存后试运行损坏已消除");
  assert.match(desc.textContent, /自动用掉/, "说明回到正常触发条件");
  assert.equal(d.ctx.status.textContent, "· 待命中", "不再显「已暂停：点「保存」恢复」");
  const e = boot({ autoReset: { enabled: false, configError: "threshold invalid", cfg: ARC_VALID } });
  e.ctx.pluginRequest = (action, extra, cd) => { doneT = cd; };
  e.ctx.t2 = { checked: true, classList: { contains: (c) => c === "zu-auto-reset-card" } };
  runFn(HANDLER, e.ctx);
  doneT({ ok: true, applied: APPLIED_ON });
  assert.equal(e.ctx.lastQuotaAll.autoReset.configError, "threshold invalid", "只拨开关不动 configError");
  assert.match(e.ctx.status.textContent, /配置无效/, "阈值损坏仍显暂停（等真实帧复核）");
  // ⑤ 旧回执（无 applied）与形状不对的 applied：不种、不重画，行为与此前完全相同
  const f = boot(null);
  f.ctx.pluginRequest = (action, extra, cd) => { doneS = cd; };
  f.ctx.saveAutoResetPrefs();
  doneS({ ok: true });
  assert.equal(f.ctx.lastQuotaAll, null, "无 applied：不种");
  assert.equal(f.ctx.status.textContent, "· 旧", "无 applied：不重画（旧主进程行为不变）");
  assert.equal(f.ctx.fb.textContent, " · 已保存", "反馈照常");
  const g = boot(null);
  g.ctx.pluginRequest = (action, extra, cd) => { doneS = cd; };
  g.ctx.saveAutoResetPrefs();
  doneS({ ok: true, applied: { enabled: true, min_used_percent: 10, min_reset_remain_min: 120, max_card_expire_min: 20, cooldown_min: 10 } });   // 缺 high_water_poll_sec
  assert.equal(g.ctx.lastQuotaAll, null, "缺键不种半个视图");
  assert.equal(g.ctx.status.textContent, "· 旧");
});

test("v621 renderer validation locks floor-1 thresholds and 30s poll: 0 / 0 / 29 rejected with range hint, 1 / 1 / 30 submitted", () => {
  // 变异批 M12 存活暴露的缺口：把保存校验换成内联旧范围表（下限 0/0/60）时没有任何用例变红——
  // 渲染端对新下限的拦截此前没有被锁住（主进程白名单另有 inject 用例）。
  const base = { min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 };
  function run(nums) {
    const reqs = []; const foot = { n: 0 };
    const ctx = Object.assign(fakePanel({ nums: Object.assign({}, base, nums) }), {
      L: (z) => z, state: { arcDirty: {} },
      showSettingsFeedback: () => { foot.n++; },   // v626：校验提示写内联反馈位，不写底部
      pluginRequest: (action, extra) => { reqs.push([action, extra]); },
      inactive: () => false, document: { activeElement: null }, lastQuotaAll: null, setTimeout, clearTimeout,
    });
    runFn(sliceOverlay("function arcFmtClock", "function syncPanel"), ctx);
    ctx.saveAutoResetPrefs();
    return { reqs, fb: ctx.fb.textContent, foot: foot.n };
  }
  for (const [k, v, hint] of [["min_reset_remain_min", 0, /距重置超过 需为 1~300 的整数/],
    ["max_card_expire_min", 0, /卡到期少于 需为 1~43200 的整数/], ["high_water_poll_sec", 29, /快查间隔 需为 30~600 的整数/],
    ["min_used_percent", 98.5, /已用阈值 需为 1~100 的整数/],   // 变异审查（M01）：整数判定
    ["min_used_percent", 101, /已用阈值 需为 1~100 的整数/],   // 变异审查（M03）：上边界
    ["min_used_percent", 0, /已用阈值 需为 1~100 的整数/]]) {   // v632：下限 1，0 仍属损坏拦下

    const r = run({ [k]: v });
    assert.equal(r.reqs.length, 0, k + "=" + v + " 界面拦下，不发请求");
    assert.match(r.fb, hint);
    assert.equal(r.foot, 0, "校验提示不写底部反馈行");
  }
  const ok = run({ min_reset_remain_min: 1, max_card_expire_min: 1, high_water_poll_sec: 30 });
  assert.equal(ok.reqs.length, 1, "下限边界值放行提交");
  assert.deepEqual(JSON.parse(JSON.stringify(ok.reqs[0][1].patch)),
    { min_used_percent: 98, min_reset_remain_min: 1, max_card_expire_min: 1, cooldown_min: 10, high_water_poll_sec: 30 });
  const hi = run({ min_used_percent: 100, max_card_expire_min: 43200, cooldown_min: 300, high_water_poll_sec: 600 });
  assert.equal(hi.reqs.length, 1, "上限边界值放行提交（上界含端点）");
});

test("v620 arcDescText: plain words that follow the current inputs", () => {
  const ctx = { L: (z, e) => (global.__lang === "en" ? e : z), state: {} };
  runFn(sliceOverlay("function arcFmtClock", "function syncAutoResetBlock"), ctx);
  const f = ctx.arcDescText;
  assert.match(f(null), /开启后/);
  const d = f({ min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10 });
  assert.match(d, /已用 98% 以上/);
  assert.match(d, /还超过 120 分钟/);
  assert.match(d, /距离5 小时窗口还超过 120 分钟/);   // v623 措辞（用户要求）：点名「5 小时窗口」，不再说「自动恢复」
  assert.ok(!/距离自动恢复/.test(d), "旧措辞不残留");
  assert.match(d, /有 120 分钟内要过期的重置卡/);
  assert.match(d, /三条都满足才会触发/);
  assert.match(d, /用完后 10 分钟内不再重复用/);
  const low = f({ min_used_percent: 10, min_reset_remain_min: 120, max_card_expire_min: 5, cooldown_min: 30 });
  assert.match(low, /已用 10% 以上/);
  assert.match(low, /有 5 分钟内要过期的重置卡/);
  assert.match(low, /用完后 30 分钟内/);
  assert.ok(!/98%|2 小时|一小时内/.test(low), "不残留写死的默认值或臆造的冷却时长");
  const one = f({ min_used_percent: 50, min_reset_remain_min: 1, max_card_expire_min: 1, cooldown_min: 1 });
  assert.match(one, /还超过 1 分钟.*有 1 分钟内要过期的重置卡/);   // v621：下限 1 可成句
  assert.match(one, /用完后 1 分钟内/);
  assert.ok(!/未过期/.test(one), "v621：「不限/未过期」分支已随 0 语义移除");
  global.__lang = "en";
  try {
    const en = f({ min_used_percent: 10, min_reset_remain_min: 120, max_card_expire_min: 5, cooldown_min: 30 });
    assert.match(en, /10% used or more/);
    assert.match(en, /over 120 min away/);
    assert.match(en, /within 5 min/);
    assert.match(en, /waits 30 min/);
  } finally { global.__lang = "zh"; }
});

test("v623 body-level log dialog: owned per instance, closes on backdrop/× click, click handler wired once", () => {
  // R2 审查 MAJOR 的回归：弹框迁挂 body 后三处操作（迁挂让位 / dispose 摘除 / 关面板收起）曾用无主的
  // document.querySelector("body > .zu-arc-logdlg")——多窗格下 B 实例会删掉 A 的节点，A 的「查看记录」此后永久失灵。
  // 最小假 DOM：两个实例各自的 panel + 一个共享 body。
  function mkNode(cls) {
    const n = { className: cls, hidden: true, children: [], parent: null, listeners: {}, wired: 0,
      addEventListener: (t, f) => { n.listeners[t] = f; n.wired++; },
      remove() { const p = this.parent; if (p) p.children = p.children.filter((c) => c !== this); this.parent = null; },
      querySelector: () => null };
    return n;
  }
  function mkPanel() {
    const dlg = mkNode("zu-arc-logdlg");
    const panel = { querySelector: (sel) => (sel === ".zu-arc-logdlg" ? dlg : null) };
    return { panel, dlg };
  }
  const body = { children: [], appendChild(n) { if (n.parent) n.remove(); n.parent = this; this.children.push(n); } };
  const A = mkPanel(), B = mkPanel();
  const slice = sliceOverlay("function arcLogDlgOwner", "function syncArcLogDlg");   // 三个归属助手：Owner / Find / El
  function boot(p, owner) {
    const ctx = { L: (z) => z, state: {}, panel: p.panel, document: { body, activeElement: null }, settingsOwnerId: owner,
      lastQuotaAll: null, showSettingsFeedback: () => {}, pluginRequest: () => {}, inactive: () => false };
    runFn(slice, ctx);
    return ctx;
  }
  const a = boot(A, "set-0-pidA"), b = boot(B, "set-1-pidB");
  // ① A 先迁挂：打本实例令牌
  const aDlg = a.arcLogDlgEl();
  assert.equal(aDlg.__zuArcOwner, "set-0-pidA", "迁挂时打本实例令牌");
  assert.equal(body.children.length, 1);
  // ② B 再迁挂：不得动 A 的节点
  const bDlg = b.arcLogDlgEl();
  assert.equal(bDlg.__zuArcOwner, "set-1-pidB");
  assert.equal(body.children.length, 2, "两个实例各有一个 body 级弹框");
  assert.ok(body.children.includes(aDlg) && aDlg.parent === body, "A 的节点仍在 body 上，没被 B 删掉");
  // ③ 各自只找得到自己的
  assert.equal(a.arcLogDlgFind(), aDlg);
  assert.equal(b.arcLogDlgFind(), bDlg);
  // ④ A 关面板：只收起 A 的
  const cs = sliceOverlay("if (panel.parentNode || panel.parentElement) panel.remove();", "if (typeof srcOrderReset");
  const ctxA2 = { panel: { parentNode: null, parentElement: null, remove: () => {} }, state: { arcDirty: {} }, document: { querySelector: () => null },
    arcLogDlgFind: a.arcLogDlgFind };
  bDlg.hidden = false;   // B 已打开弹框
  runFn(cs, ctxA2);
  assert.equal(aDlg.hidden, true, "A 关面板收起 A 的弹框");
  assert.equal(bDlg.hidden, false, "B 打开着的弹框不受 A 关面板影响");
  // ⑤ A dispose：只摘 A 的
  a.arcLogDlgFind().remove();
  assert.equal(body.children.includes(aDlg), false, "A 的节点被摘除");
  assert.ok(body.children.includes(bDlg) && bDlg.hidden === false, "B 的节点原样保留、仍是打开态");
  // ⑥ 令牌失配的节点不算自己的（防退回无主匹配）
  const rogue = mkNode("zu-arc-logdlg"); rogue.__zuArcOwner = "someone-else"; body.appendChild(rogue);
  assert.equal(b.arcLogDlgFind(), bDlg, "无主/他属节点不被认领");
  // ⑦ 节点自绑的关闭（挂 body 后面板的点击委托够不着；变异批 M20 存活暴露此交互无锁）：
  //    点背板（target 即弹框）或 × 关闭钮收起，点卡片内部不收
  aDlg.hidden = false;
  aDlg.listeners.click({ target: aDlg });
  assert.equal(aDlg.hidden, true, "点背板关闭");
  aDlg.hidden = false;
  aDlg.listeners.click({ target: { closest: (s) => (s === ".zu-arc-logdlg-close" ? {} : null) } });
  assert.equal(aDlg.hidden, true, "点 × 关闭");
  aDlg.hidden = false;
  aDlg.listeners.click({ target: { closest: () => null } });
  assert.equal(aDlg.hidden, false, "点卡片内部不关闭");
  // ⑧ 点击监听只绑一次：节点被摘掉后再次取用会重新迁挂，但不叠监听（叠了会一次点击多次结算）
  a.arcLogDlgEl();
  assert.equal(aDlg.wired, 1, "点击监听只绑一次");
});

test("v620 closeSettings drops unsaved draft: arcDirty cleared so reopen refills saved config", () => {
  // 最小行为切片：closeSettings 里「摘面板 + 收弹框 + 清脏标记」三步（锚点钉在摘面板那行，避开整函数的兄弟依赖）
  const slice = sliceOverlay("if (panel.parentNode || panel.parentElement) panel.remove();", "if (typeof srcOrderReset");
  assert.ok(slice.indexOf("state.arcDirty = null") > 0, "清脏标记紧随摘面板");
  const ctx = { panel: { parentNode: document0(), parentElement: null, remove: () => { ctx.panel.parentNode = null; } },
    state: { arcDirty: { min_used_percent: true, cooldown_min: true } }, document: { querySelector: () => null } };
  function document0() { return {}; }
  runFn(slice, ctx);
  assert.equal(ctx.state.arcDirty, null, "关面板丢弃未保存草稿");
  // 守卫：state 缺席（极端装配）不得抛
  const ctx2 = { panel: { parentNode: null, parentElement: null, remove: () => {} }, document: { querySelector: () => null } };
  assert.doesNotThrow(() => runFn(slice, ctx2));
});

test("v620 syncArcDesc: reads draft inputs, flags incomplete values", () => {
  const mk = (nums) => {
    const status = { textContent: "" };
    const desc = { textContent: "" };
    const ctx = Object.assign(fakePanel({ nums, status }), { L: (z) => z, state: {}, lastQuotaAll: null,
      showSettingsFeedback: () => {}, pluginRequest: () => {}, inactive: () => false, document: { activeElement: null } });
    ctx.panel.querySelector = ((orig) => (sel) => (sel === ".zu-arc-desc" ? desc : orig(sel)))(ctx.panel.querySelector);
    ctx.panel.querySelectorAll = (sel) => (sel === ".zu-arc-num[data-arc-key]" ? Object.values(ctx.inputs) : []);   // 假 DOM 桩：输入框集合
    return { ctx, desc };
  };
  const a = mk({ min_used_percent: 10, min_reset_remain_min: 120, max_card_expire_min: 5, cooldown_min: 10 });
  runFn(sliceOverlay("function arcFmtClock", "function syncAutoResetBlock"), a.ctx);
  a.ctx.syncArcDesc();
  assert.match(a.desc.textContent, /已用 10% 以上.*有 5 分钟内要过期/);
  const b = mk({ min_used_percent: "", min_reset_remain_min: 120, max_card_expire_min: 5, cooldown_min: 10 });
  runFn(sliceOverlay("function arcFmtClock", "function syncAutoResetBlock"), b.ctx);
  b.ctx.syncArcDesc();
  assert.match(b.desc.textContent, /请填写完整的触发条件/);
  /* v621：越界值（含存量损坏配置回显的 0）显「哪项不合法、范围多少」，不拼像会触发的说明 */
  for (const [nums, re] of [
    [{ min_used_percent: 10, min_reset_remain_min: 120, max_card_expire_min: 0, cooldown_min: 10 }, /卡到期少于 需为 1~43200 的整数/],
    [{ min_used_percent: 10, min_reset_remain_min: 0, max_card_expire_min: 5, cooldown_min: 10 }, /距重置超过 需为 1~300 的整数/],
    [{ min_used_percent: 10, min_reset_remain_min: 120, max_card_expire_min: 5, cooldown_min: 10, high_water_poll_sec: 29 }, /快查间隔 需为 30~600 的整数/],
  ]) {
    const c = mk(nums);
    runFn(sliceOverlay("function arcFmtClock", "function syncAutoResetBlock"), c.ctx);
    c.ctx.syncArcDesc();
    assert.match(c.desc.textContent, re);
    assert.ok(!/自动用掉/.test(c.desc.textContent), "越界时不得出现「自动用掉」这类像会触发的措辞");
  }
});

test("v625 dry_run pause: syncAutoResetBlock records the error code, status stays short, the reason sits on the desc line", () => {
  const status = { textContent: "" };
  const desc = { textContent: "" };
  const cfg = { min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 };
  const dlg = { hidden: false, querySelector: (sel) => (sel === "tbody" ? { innerHTML: "" } : sel === ".zu-arc-logempty" ? { hidden: true } : null) };
  const ctx = Object.assign(fakePanel({ nums: cfg, status, dialog: dlg }), {
    L: (z) => z, state: {}, showSettingsFeedback: () => {}, pluginRequest: () => {}, inactive: () => false,
    document: { activeElement: null }, lastQuotaAll: { autoReset: { enabled: true, configError: "dry_run removed", cfg } },
  });
  ctx.panel.querySelector = ((orig) => (sel) => (sel === ".zu-arc-desc" ? desc : orig(sel)))(ctx.panel.querySelector);
  ctx.panel.querySelectorAll = (sel) => (sel === ".zu-arc-num[data-arc-key]" ? Object.values(ctx.inputs) : []);
  runFn(sliceOverlay("function arcFmtClock", "function saveAutoResetPrefs"), ctx);
  ctx.syncAutoResetBlock();
  assert.equal(ctx.state.arcCfgError, "dry_run removed", "原因码从额度视图记进 state");
  assert.equal(status.textContent, "· 已暂停：点「保存」恢复", "开关行只有一行宽：状态头只放短句");
  assert.match(desc.textContent, /试运行开关（dry_run）.*点「保存」/, "原因与出口在触发说明那一行");
  assert.ok(!/自动用掉/.test(desc.textContent), "暂停时不拼像会触发的说明");
  assert.equal(ctx.params.off, false, "开关开着：参数卡不置灰（要能点到保存）");
  // 英文界面同款
  const en = Object.assign(fakePanel({ nums: cfg, status: { textContent: "" }, dialog: dlg }), {
    L: (z, e) => e, state: {}, showSettingsFeedback: () => {}, pluginRequest: () => {}, inactive: () => false,
    document: { activeElement: null }, lastQuotaAll: { autoReset: { enabled: true, configError: "dry_run removed", cfg } },
  });
  en.panel.querySelector = ((orig) => (sel) => (sel === ".zu-arc-desc" ? desc : orig(sel)))(en.panel.querySelector);
  en.panel.querySelectorAll = (sel) => (sel === ".zu-arc-num[data-arc-key]" ? Object.values(en.inputs) : []);
  runFn(sliceOverlay("function arcFmtClock", "function saveAutoResetPrefs"), en);
  en.syncAutoResetBlock();
  assert.match(desc.textContent, /dry_run.*Click Save/, "英文原因句");
  // 视图恢复健康：原因行让位给正常触发说明
  ctx.lastQuotaAll = { autoReset: { enabled: true, configError: "", cfg } };
  ctx.syncAutoResetBlock();
  assert.equal(ctx.state.arcCfgError, "");
  assert.match(desc.textContent, /自动用掉/, "恢复后回到正常的触发说明");
});

test("arc log dialog renderer: rows reversed, escaped, empty state toggled", () => {
  const status = { textContent: "" };
  const tb = { innerHTML: "" };
  const empty = { hidden: true };
  const dlg = { hidden: false, querySelector: (sel) => (sel === "tbody" ? tb : sel === ".zu-arc-logempty" ? empty : null) };
  const ctx = Object.assign(fakePanel({ nums: { min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 }, status, dry: false, dialog: dlg }), {
    L: (z) => z, state: {},
    showSettingsFeedback: () => {}, pluginRequest: () => {}, inactive: () => false,
    document: { activeElement: null },
    lastQuotaAll: { autoReset: { enabled: true, log: [   // 时间升序（ring 追加序）
      { at: new Date(2026, 11, 4, 18, 45).getTime(), k: "<script>", p: null, x: 'a<b>&"c' },
      { at: new Date(2026, 11, 4, 18, 46).getTime(), k: "veto", p: 98, x: "below_percent" },
      { at: new Date(2026, 11, 4, 18, 47).getTime(), k: "ok", p: 100, bf: 0 },
      { at: new Date(2026, 11, 4, 18, 48).getTime(), k: "ok", p: 23, bf: 77, af: 100 },
    ] } },
  });
  runFn(sliceOverlay("function arcFmtClock", "function saveAutoResetPrefs"), ctx);
  ctx.syncArcLogDlg();
  const rows = tb.innerHTML;
  assert.ok(rows.indexOf("18:48:00") >= 0 && rows.indexOf("18:48:00") < rows.indexOf("18:45:00"), "最新在前（倒序）且时间到秒");
  assert.match(rows, /核销成功/);
  assert.match(rows, /剩余 77% → 100%/);   // v619 重置前 → 重置后剩余
  assert.match(rows, /剩余 0%/);            // af 未补时只显重置前剩余
  assert.ok(rows.indexOf("&lt;script&gt;") >= 0, "事件名转义");
  assert.ok(rows.indexOf("a&lt;b&gt;&amp;&quot;c") >= 0, "说明转义");
  assert.ok(rows.indexOf("<script>") === -1, "无未转义注入");
  ctx.lastQuotaAll = null;
  ctx.syncArcLogDlg();
  assert.equal(empty.hidden, false, "空态提示显示");
  assert.equal(tb.innerHTML, "");
});

test("v633 事件附目标卡：中英文各自的括号写法，英文界面不出现全角括号（每日巡检 D-01）", () => {
  const mk = (Lfn) => {
    const tb = { innerHTML: "" };
    const dlg = { hidden: false, querySelector: (sel) => (sel === "tbody" ? tb : sel === ".zu-arc-logempty" ? { hidden: true } : null) };
    const at = new Date(2026, 11, 4, 18, 46).getTime();
    const ctx = Object.assign(fakePanel({ nums: { min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 }, status: { textContent: "" }, dry: false, dialog: dlg }), {
      L: Lfn, state: {}, showSettingsFeedback: () => {}, pluginRequest: () => {}, inactive: () => false,
      document: { activeElement: null },
      lastQuotaAll: { autoReset: { enabled: true, log: [{ at, k: "hit", p: 98, ce: at + 60000 }] } },
    });
    runFn(sliceOverlay("function arcFmtClock", "function saveAutoResetPrefs"), ctx);
    ctx.syncArcLogDlg();
    return tb.innerHTML;
  };
  const zh = mk((z) => z), en = mk((z, e) => e);
  assert.match(zh, /判定命中（2026-12-04 18:47 到期的卡）/, "中文：全角括号与「到期的卡」");
  assert.match(en, /Hit \(card expiring 2026-12-04 18:47\)/, "英文：半角括号");
  assert.ok(!/[（）]/.test(en), "英文界面不出现全角括号：" + en);
});

test("v623 syncArcLogDlg is a no-op for a never-opened dialog: no icon clone, no body migration, no throw", () => {
  // 全量 512 例红灯的根因（overlay-bridge 76 例）：面板在实例启动时就会同步一次，假 DOM 对未建树的查询惰性造桩，
  // 弹框桩没有 hidden 属性（undefined）——曾被当成「打开」去克隆图标，图标源桩没有 cloneNode → 抛错 →
  // 整个浮层实例起不来。锁三件事：闭着的弹框不克隆、不迁挂、不抛错；显式打开后才补图标。
  const calls = { cloneSrc: 0, icoAppend: 0, bodyAppend: 0 };
  const srcStub = { cloneNode: () => { calls.cloneSrc++; return {}; } };   // 可克隆的图标源（打开后换上）
  const ico = { firstChild: null, appendChild: () => { calls.icoAppend++; } };
  let src = {};   // 未打开时：惰性桩，没有 cloneNode
  const dlg = {};   // hidden 为 undefined：从未显式打开
  const panel = { querySelector: (sel) => (sel === ".zu-arc-logdlg" ? dlg : sel === '.zu-navitem[data-sec="stats"] svg' ? src : null) };
  const body = { children: [], appendChild: () => { calls.bodyAppend++; } };
  const ctx = { L: (z) => z, state: {}, panel, document: { body, activeElement: null }, settingsOwnerId: "set-0-p",
    lastQuotaAll: null, showSettingsFeedback: () => {}, pluginRequest: () => {}, inactive: () => false };
  runFn(sliceOverlay("function arcFmtClock", "function saveAutoResetPrefs"), ctx);
  assert.doesNotThrow(() => ctx.syncArcLogDlg(), "未打开的弹框同步不抛错");
  assert.equal(calls.cloneSrc, 0, "闭着的弹框不克隆图标");
  assert.equal(calls.icoAppend, 0);
  assert.equal(calls.bodyAppend, 0, "闭着的弹框不迁挂 body");
  assert.equal(dlg.hidden, undefined, "不动弹框自身状态");
  // 显式打开后才补图标
  dlg.hidden = false; dlg.querySelector = (sel) => (sel === ".zu-arc-logico" ? ico : null); src = srcStub;
  ctx.syncArcLogDlg();
  assert.equal(calls.cloneSrc, 1, "打开后克隆一次图标");
  assert.equal(calls.icoAppend, 1);
});

test("v623 Escape closes an open log dialog and unbinds the document listener; binding is idempotent and ignores IME / other keys", () => {
  // R6 复审 MINOR：弹框登记为设置面板子模态后，面板自己的 Escape 处理会整体让位——弹框不接 Esc 就没人关它。
  const docL = [];
  const mkDocument = (withAdd) => Object.assign({ body: { children: [], appendChild() {} }, activeElement: null }, withAdd ? {
    addEventListener: (type, fn, capture) => { docL.push({ type, fn, capture }); },
    removeEventListener: (type, fn) => { const i = docL.findIndex((x) => x.fn === fn); if (i >= 0) docL.splice(i, 1); },
  } : {});
  const boot = (document) => {
    const ctx = { L: (z) => z, state: {}, panel: { querySelector: () => null }, document, settingsOwnerId: "set-0-p",
      lastQuotaAll: null, showSettingsFeedback: () => {}, pluginRequest: () => {}, inactive: () => false };
    runFn(sliceOverlay("function arcLogDlgOwner", "function syncArcLogDlg"), ctx);
    return ctx;
  };
  const ctx = boot(mkDocument(true));
  const d = { hidden: false };   // 打开中的弹框
  ctx.arcLogDlgEsc(d, true); ctx.arcLogDlgEsc(d, true);
  assert.equal(docL.length, 1, "同一时刻至多一个监听，重复挂不叠加");
  assert.deepEqual(JSON.parse(JSON.stringify([docL[0].type, docL[0].capture])), ["keydown", true], "keydown 捕获阶段");
  let prevented = 0, stopped = 0;
  const ev = (o) => Object.assign({ preventDefault() { prevented++; }, stopPropagation() { stopped++; } }, o);
  docL[0].fn(ev({ key: "a" })); assert.equal(d.hidden, false, "非 Escape 不动");
  docL[0].fn(ev({ key: "Escape", isComposing: true })); assert.equal(d.hidden, false, "IME 组合态不抢键");
  docL[0].fn(ev({ keyCode: 229, key: "Escape" })); assert.equal(d.hidden, false, "keyCode 229 同样不抢");
  assert.equal(docL.length, 1, "以上都不摘监听");
  docL[0].fn(ev({ key: "Escape" }));
  assert.equal(d.hidden, true, "Esc 关闭弹框");
  assert.equal(docL.length, 0, "关闭即摘除监听");
  assert.deepEqual([prevented, stopped], [1, 1], "Esc 归弹框：不再冒泡给面板的关闭处理");
  ctx.arcLogDlgEsc(null, false);
  assert.equal(docL.length, 0, "没有监听时摘除不抛、不变负");
  d.hidden = true; ctx.arcLogDlgEsc(d, true);
  docL[0].fn(ev({ key: "Escape" }));
  assert.equal(docL.length, 1, "弹框已关：Esc 不动作（关面板后残留的一拍不会把状态改坏）");
  ctx.arcLogDlgEsc(null, false);
  const bare = boot(mkDocument(false));   // 无 addEventListener 的替身：挂不上也不抛
  assert.doesNotThrow(() => bare.arcLogDlgEsc({ hidden: false }, true));
});

test("v623 Escape listener is bound on open and unbound on every close path; dialog carries color-scheme parity", () => {
  // 调用点的源码契约：四处缺一处都会漏摘或漏挂（打开与面板委托关闭两支在同一个大委托处理器里，切片成本高）。
  const s09 = readOverlayPart("09-instance-settings-and-notes.js");
  assert.ok(s09.includes("if (dlg2) { dlg2.hidden = false; syncArcLogDlg(); arcLogDlgEsc(dlg2, true); }"), "打开即挂 Esc 监听");
  assert.equal(s09.split("{ d.hidden = true; arcLogDlgEsc(null, false); }").length - 1, 1, "节点自绑的关闭处理摘监听");
  const closeSlice = sliceOverlay("if (panel.parentNode || panel.parentElement) panel.remove();", "if (typeof srcOrderReset");
  assert.ok(closeSlice.indexOf("arcBodyDlg.hidden = true") > 0 && closeSlice.indexOf("arcLogDlgEsc(null, false)") > closeSlice.indexOf("arcBodyDlg.hidden = true"),
    "关面板：收起弹框后摘监听");
  /* dispose 切片的起点必须用 dispose 独有的行：`var arcBodyDlg = …` 在 06 的 closeSettings 里也有，从它起切会顺带
   * 带上关面板那行的摘除调用，dispose 漏摘时照样绿（变异实测存活过一次）。 */
  const disposeSlice = sliceOverlay("panel.remove();   // v80：面板挂 body，dispose 需单独摘除", "subPanel.remove();");
  assert.ok(!disposeSlice.includes("arcBodyDlg.hidden = true") && disposeSlice.includes("arcBodyDlg.remove()"), "切片落在 dispose 内");
  assert.ok(disposeSlice.includes("arcLogDlgEsc(null, false)"), "dispose：摘节点同时摘监听");
  const s06 = readOverlayPart("06-instance-dom-and-styles.js");
  assert.ok(/\.zu-settings \.zu-arc-logdlg,body>\.zu-arc-logdlg\{[^}]*color-scheme:light\}/.test(s06) && s06.includes("html.dark .zu-arc-logdlg{color-scheme:dark}"),
    "原生配色随主题（深色主题下记录区的滚动条不显亮色）");
});

test("v623 log dialog root is registered everywhere a body-level plugin layer must be", () => {
  // 与统计详情弹框的「九处登记」同款（tests/overlay-usage-detail-dialog.test.cjs）。v618 落地时一处都没登记，
  // 颜色只能靠在节点上手写 Token 声明——被 Token 包装棘轮判为裸出现；登记齐全后走宿主变量透传。
  const rd = (f) => readOverlayPart(f);
  assert.ok(rd("00-ui-a-tokens-and-icons.js").includes('".zu-arc-logdlg", ".zusage-exc"'), "#1 ZU_UI_ROOTS（Token 根）");
  assert.ok(rd("00-boot-state-i18n.js").includes(".zu-qd-entries,.zu-arc-logdlg,#zu-qd-style"), "#2 启动自清");
  assert.ok(/\.zu-settings \.zu-arc-logdlg,body>\.zu-arc-logdlg\{[^}]*-webkit-app-region:no-drag[^}]*\}/.test(rd("06-instance-dom-and-styles.js")),
    "#3 no-drag（自有规则，不并入联合规则）");
  assert.ok(rd("08-instance-bridge-and-subrate.js").includes('t.closest(".zu-arc-logdlg,.zu-rot-pk-dlg'), "#4 tip 外点弹框豁免");
  assert.ok(rd("09-instance-settings-and-notes.js").includes('t.closest(".zu-arc-logdlg,.zu-rot-pk-dlg'), "#5 inModal 豁免");
  const s10 = rd("10-instance-subpanel-and-composer.js");
  assert.ok(s10.includes('el.closest(".zu-arc-logdlg,.zusage-tip-root,.panel,'), "#6 isOwnOverlay 名单");
  assert.ok(s10.includes('var OWN_LAYER_SEL = ".zu-arc-logdlg,.zusage-panel,'), "#7 OWN_LAYER_SEL");
  assert.ok(rd("05-perf-observe.js").includes('var ZU_PERF_OWN_UI_SEL = ".zu-arc-logdlg,.zusage-root,'), "#8 性能观测自有 UI 归属");
  const spec = fs.readFileSync(path.join(__dirname, "..", "specs", "ui-design-system.md"), "utf8");
  assert.ok(spec.includes("自动核销记录弹框（`.zu-arc-logdlg`") && spec.includes("桌面浮层共 36 个"), "#9 设计系统 §11 浮层表与总数");
  const s01 = rd("01-git-and-doc-tooltips.js");
  assert.ok(s01.includes('var ZU_SET_CHILD_MODAL_SEL = ".zu-arc-logdlg,') && s01.includes('var ZU_SET_OWN_DIALOG_SEL = ".zu-arc-logdlg,'),
    "#10 设置面板子模态白名单（点弹框背板不连带关面板、不被当成宿主弹窗）");
  assert.ok(fs.readFileSync(path.join(__dirname, "..", "overlay.js"), "utf8").includes("body>.zu-arc-logdlg"), "构建产物含弹框根规则");
});

test("syncAutoResetBlock: no view greys with update hint, armed view fills cfg, disabled view greys", () => {
  const status = { textContent: "" };
  const mk = (lastQuotaAll, stale) => {
    const dlg = { hidden: false, querySelector: (sel) => (sel === "tbody" ? { innerHTML: "" } : sel === ".zu-arc-logempty" ? { hidden: true } : null) };
    const ctx = Object.assign(fakePanel({ nums: { min_used_percent: "", min_reset_remain_min: "", max_card_expire_min: "", cooldown_min: "", high_water_poll_sec: "" }, status, dry: true, dialog: dlg }), {
      L: (z) => z, state: { autoResetActionStale: !!stale },
      showSettingsFeedback: () => {}, pluginRequest: () => {}, inactive: () => false,
      document: { activeElement: null }, lastQuotaAll,
    });
    runFn(sliceOverlay("function arcFmtClock", "function saveAutoResetPrefs"), ctx);   // 含 arcStatusText/syncAutoResetBlock
    return ctx;
  };
  const a = mk(null, false);
  a.syncAutoResetBlock();
  assert.equal(a.params.off, true, "无视图：参数卡置灰");
  assert.match(a.status.textContent, /需更新插件/);

  const b = mk({ autoReset: { enabled: true, dryRun: false, cfg: { min_used_percent: 95, min_reset_remain_min: 90, max_card_expire_min: 60, cooldown_min: 5, high_water_poll_sec: 120 } } }, false);
  b.syncAutoResetBlock();
  assert.equal(b.params.off, false, "开启态参数卡可用");
  assert.equal(b.box.checked, true);
  assert.equal(b.box.disabled, false);
  assert.equal(String(b.panel.querySelector('.zu-arc-num[data-arc-key="min_used_percent"]').value), "95");   // 假元素无 DOM 强转
  assert.equal(String(b.panel.querySelector('.zu-arc-num[data-arc-key="high_water_poll_sec"]').value), "120");
  assert.match(b.status.textContent, /待命中/);

  const c = mk({ autoReset: { enabled: false, dryRun: true, cfg: { min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 } } }, false);
  c.syncAutoResetBlock();
  assert.equal(c.params.off, true, "关闭态参数卡置灰");
  assert.match(c.status.textContent, /已关闭/);

  const d = mk({ autoReset: { enabled: true, dryRun: false, cfg: { min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 } } }, true);
  d.syncAutoResetBlock();
  assert.equal(d.box.disabled, true, "动作过期：开关置灰");
  assert.match(d.status.textContent, /完全重启/);

  const e = mk({ autoReset: { enabled: true, dryRun: false, frozen: true, frozenReason: "consecutive failures", cfg: { min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 } } }, false);
  e.syncAutoResetBlock();
  assert.match(e.status.textContent, /已暂停：consecutive failures/);
});
