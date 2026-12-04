"use strict";
// v613 自动使用 5 小时重置卡·设置 UI 回归（specs/auto-reset-card.md §6b）：
// ZCode 增强分区位置锁 / 参数卡标记齐全 / arcStatusText 分支 / saveAutoResetPrefs 校验与提交 /
// syncAutoResetBlock 回填与置灰降级。全部切片直跑，零 DOM 依赖。
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("vm");
const { sliceOverlay } = require("./helpers/overlay-extract.cjs");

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
  for (const m of [['min_used_percent', 10], ['min_reset_remain_min', 1], ['max_card_expire_min', 1], ['cooldown_min', 1], ['high_water_poll_sec', 30]]) {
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
});

function fakePanel(opts) {
  const inputs = {};
  for (const [k, v] of Object.entries(opts.nums || {})) {
    inputs['.zu-arc-num[data-arc-key="' + k + '"]'] = { value: String(v), getAttribute: () => k };
  }
  const box = { checked: false, disabled: false };
  const dry = { checked: !!opts.dry };
  const params = {
    off: null,
    classList: { toggle: (cls, force) => { if (cls === "zu-arc-off") params.off = force; } },
    querySelector: (sel) => (sel === ".zu-arc-dry" ? dry : sel === ".zu-arc-status-head" ? opts.status : inputs[sel] || null),
  };
  const dlg = opts.dialog || null;   // v613 记录弹框桩（sync 尾部会刷新可见的弹框）
  const panel = {
    querySelector: (sel) => (sel === ".zu-auto-reset-card" ? box : sel === ".zu-auto-reset-params" ? params
      : sel === ".zu-arc-logdlg" ? dlg : inputs[sel] || (sel === ".zu-arc-dry" ? dry : sel === ".zu-arc-status-head" ? opts.status : null)),
  };
  return { panel, box, dry, params, status: opts.status, inputs };
}

test("saveAutoResetPrefs: invalid value rejected without request, valid patch submitted and clears dirty", () => {
  const reqs = [];
  const feedback = [];
  const status = { textContent: "" };
  const ctx = Object.assign(fakePanel({ nums: { min_used_percent: "", min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 }, status }), {
    L: (z) => z,
    state: { arcDirty: { min_used_percent: true } },
    showSettingsFeedback: (err, pending, detail) => feedback.push([!!err, !!pending, detail || ""]),
    pluginRequest: (action, extra, done) => { reqs.push([action, extra]); done({ ok: true }); },
    inactive: () => false,
    document: { activeElement: null },
    lastQuotaAll: null,
    setTimeout, clearTimeout,
  });
  runFn(sliceOverlay("function arcFmtClock", "function syncPanel"), ctx);   // 组合切片：含 syncAutoResetBlock 真实现
  ctx.saveAutoResetPrefs();
  assert.equal(reqs.length, 0, "空值非法：不发请求");
  assert.equal(feedback[0][0], true, "错误反馈");
  assert.equal(feedback[0][1], false, "非 pending");
  assert.match(feedback[0][2], /已用阈值 需为 10~100 的整数/);   // v617 提示带字段与合法范围

  ctx.panel.querySelector('.zu-arc-num[data-arc-key="min_used_percent"]').value = "10";   // v617 新下限边界值
  ctx.saveAutoResetPrefs();
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0][0], "auto-reset-card");
  assert.deepEqual(JSON.parse(JSON.stringify(reqs[0][1].patch)), { min_used_percent: 10, min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 });
  assert.equal(ctx.state.arcDirty, null, "成功后清脏标记");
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
});

test("v620 arcDescText: plain words that follow the current inputs", () => {
  const ctx = { L: (z, e) => (global.__lang === "en" ? e : z), state: {} };
  runFn(sliceOverlay("function arcFmtClock", "function syncAutoResetBlock"), ctx);
  const f = ctx.arcDescText;
  assert.match(f(null), /开启后/);
  const d = f({ min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10 });
  assert.match(d, /已用 98% 以上/);
  assert.match(d, /还超过 120 分钟/);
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
