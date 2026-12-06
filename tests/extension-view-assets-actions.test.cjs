'use strict';
/* tests/extension-view-assets-actions.test.cjs —— 会话资源中心视图页的文件动作（P4，动作分册 §8、§9）。
 * 被测对象：plugins/zcode-token-usage-statusbar/extension-view-assets.js 的 <script> 段。
 * 覆盖：启用矩阵逐格与能力位原因文案、工具入参形状（只有 assetId / generation / viewCurrent）、
 * 在途与另存为专属文案、changed 的内联确认（取消不发第二次、确认带 viewCurrent）、
 * 三种终态的提示文案（中英、表外兜底、pending 不显示成功）、查询调度（6 短 + 1 长、通知 / 焦点 / 可见性、
 * 定稿后不再查、换绑 / 关闭清零）、action_status 回 expired 的收尾、浮层工具栏与三种详情形态、
 * 320 宽不溢出（钉规则）、语言切换时待定文案跟着换、按钮颜色来自变量、恶意文件名不进提示。
 * 夹具与既有视图页测试共用 tests/helpers/assets-view-harness.cjs。 */

const assert = require('node:assert/strict');

const H = require('./helpers/assets-view-harness.cjs');
const { test, flush, pageSource, extractScript, snap, asset, assets, page, NO_SESSIONS, readyTools, boot, callsOf, lastCall, setViewport } = H;

const SCRIPT = extractScript(pageSource());
const CSS = pageSource().match(/<style>([\s\S]*?)<\/style>/)[1];

/* 能力位为真的快照（P4 的页面按 capabilities.actions 渲染动作行） */
function actionSnap(overrides) {
  return snap(Object.assign({ capabilities: { actions: true, preview: true, manualScope: true, actionsReason: '' } }, overrides || {}));
}
function actionTools(items, extra) {
  return Object.assign({
    assets_snapshot: () => actionSnap(),
    assets_list: () => page(items || assets(3)),
    assets_sessions: () => NO_SESSIONS,
  }, extra || {});
}
const FILE_ACTIONS = ['file-open', 'file-reveal', 'file-export', 'file-copypath'];
function detailButtons(view) {
  return FILE_ACTIONS.map((action) => view.q('#sa-detail-body [data-sa-action="' + action + '"]'));
}
async function selectFirst(view) {
  setViewport(view, 1280);
  view.click('[data-sa-id="a0"]');
  await flush();
}
function toastOf(view) {
  return view.el('sa-toast').hidden ? '' : view.el('sa-toast').textContent;
}
function cssRule(name) {
  const at = CSS.indexOf(name + ' {');
  return at < 0 ? '' : CSS.slice(at, CSS.indexOf('}', at));
}

test('静态守卫：文件动作不走 confirm、不解析 HTML、不联网；产物仍过既有禁用接口清单', () => {
  // 既有全量守卫在 tests/extension-view-assets.test.cjs（stripComments 后扫整份脚本），这里钉动作分册最要紧的几条
  for (const bad of [/window\.confirm\s*\(/, /\binnerHTML\b/, /\bouterHTML\b/, /\bpostMessage\b/, /\bfetch\s*\(/,
    /new\s+Function\b/, /\beval\s*\(/, /\blocalStorage\b/, /\bXMLHttpRequest\b/]) {
    assert.ok(!bad.test(SCRIPT), '脚本里出现了禁用接口 ' + bad);
  }
  const refs = SCRIPT.match(/assets_(?:open|reveal|export|copy_path|action_status)/g) || [];
  assert.ok(refs.length >= 5, '五个动作工具都在 API 层');
});

test('能力位为假：四个动作按钮一个都不渲染，说明行按 actionsReason 写具体原因（中英）', async () => {
  const view = await boot(actionTools(assets(3), {
    assets_snapshot: () => snap({ capabilities: { actions: false, preview: true, manualScope: true, actionsReason: 'zero_patch' } }),
  }));
  await selectFirst(view);
  assert.deepEqual(detailButtons(view), [null, null, null, null], '不摆假按钮：能力位为假不渲染');
  assert.equal(view.q('#sa-detail-body .sa-detail-note').textContent, '当前是零补丁安装，不能操作文件。完整安装后可用。');
  view.setContext({ locale: 'en-US' });
  await flush();
  assert.equal(view.q('#sa-detail-body .sa-detail-note').textContent, "File actions need the full install — zero-patch mode can't touch files.", '英文原因');
});

test('能力位的另外两个原因（探测中 / 主桥够不着）：中英文案逐键', async () => {
  const view = await boot(actionTools(assets(3), {
    assets_snapshot: () => snap({ capabilities: { actions: false, preview: true, manualScope: true, actionsReason: 'bridge_probing' } }),
  }));
  await selectFirst(view);
  assert.equal(view.q('#sa-detail-body .sa-detail-note').textContent, '正在确认文件操作是否可用，请稍后再试。');
  view.tool('assets_snapshot', () => snap({ capabilities: { actions: false, preview: true, manualScope: true, actionsReason: 'bridge_unavailable' } }));
  view.notify();
  view.advance(500);
  await flush();
  assert.equal(view.q('#sa-detail-body .sa-detail-note').textContent, '主桥没有响应。更新插件后请完全退出，再重新打开 ZCode。');
  view.setContext({ locale: 'en-US' });
  await flush();
  assert.equal(view.q('#sa-detail-body .sa-detail-note').textContent, "The main bridge isn't responding. Fully quit and reopen ZCode after updating.");
  // 快照没给 actionsReason（旧扩展进程）：沿用「后续版本提供」那句（此刻语言已是英文）
  view.tool('assets_snapshot', () => snap({ capabilities: { actions: false, preview: true, manualScope: true } }));
  view.notify();
  view.advance(500);
  await flush();
  assert.equal(view.q('#sa-detail-body .sa-detail-note').textContent, 'File actions (open, reveal, save as) arrive in a later version.');
});

test('启用矩阵：已知不可用（缺失 / 无权限 / 不支持）禁用并写原因；已变动与未知不禁用', async () => {
  const view = await boot(actionTools([
    asset(0, { availability: 'missing' }), asset(1, { availability: 'denied' }),
    asset(2, { availability: 'unsupported' }), asset(3, { availability: 'changed', integrity: 'mutable', source: 'reference' }),
    asset(4, { availability: 'unknown', integrity: 'mutable', source: 'reference' }),
  ]));
  const cases = [
    ['a0', '原文件已经不在磁盘上了。'], ['a1', '出于安全，这个位置不能从这里操作。'], ['a2', '此类文件暂不支持这样操作。'],
  ];
  for (const [id, reason] of cases) {
    view.click('[data-sa-id="' + id + '"]');
    await flush();
    const buttons = detailButtons(view);
    assert.equal(buttons.length, 4, id + ' 四个按钮都在');
    for (const btn of buttons) {
      assert.equal(btn.disabled, true, id + ' 禁用');
      assert.equal(btn.getAttribute('title'), reason, id + ' 禁用原因可访问');
    }
  }
  for (const id of ['a3', 'a4']) {
    view.click('[data-sa-id="' + id + '"]');
    await flush();
    assert.deepEqual(detailButtons(view).map((btn) => btn.disabled), [false, false, false, false], id + ' 已变动 / 未知不禁用（changed 走内联确认）');
  }
});

test('启用矩阵：附件类没有「定位」与「复制路径」，标题写「保存在会话记录里，没有原文件」；文件引用四个都可用', async () => {
  const view = await boot(actionTools([asset(0, { integrity: 'saved' }), asset(1, { integrity: 'mutable', source: 'reference' })]));
  view.click('[data-sa-id="a0"]');
  await flush();
  const [open, reveal, exp, copy] = detailButtons(view);
  assert.equal(open.disabled, false, '附件类可以打开（另存为暂存的字节）');
  assert.equal(exp.disabled, false, '附件类可以另存为');
  assert.equal(reveal.disabled, true, '附件类没有定位');
  assert.equal(copy.disabled, true, '附件类没有复制路径');
  assert.equal(reveal.getAttribute('title'), '保存在会话记录里，没有原文件');
  assert.equal(copy.getAttribute('title'), '保存在会话记录里，没有原文件');
  view.click('[data-sa-id="a1"]');
  await flush();
  assert.deepEqual(detailButtons(view).map((btn) => btn.disabled), [false, false, false, false], '文件引用四个都可用');
});

test('点击 → 工具入参形状：只有 assetId 与 generation（代际回显），没有路径也没有别的键；确认重发才带 viewCurrent', async () => {
  const calls = [];
  let status = { ok: true, actionRef: 't1', action: 'open', status: 'pending', generation: 7 };
  const view = await boot(actionTools([asset(0, { integrity: 'mutable', source: 'reference' })], {
    assets_open: (input) => { calls.push(input); return { ok: true, actionRef: 't1', action: 'open', generation: 7 }; },
    assets_action_status: () => status,
  }));
  await selectFirst(view);
  view.click('[data-sa-action="file-open"]');
  await flush();
  assert.deepEqual(calls, [{ assetId: 'a0', generation: 7 }], '入参只有 assetId 与 generation');
  assert.equal(callsOf(view, 'assets_open').length, 1);
  // 让第一个动作定稿，腾出在途位（短查询的第一拍在 250ms）
  status = { ok: true, actionRef: 't1', action: 'open', status: 'succeeded', generation: 7 };
  view.advance(250);
  await flush();
  assert.equal(view.state().fileActions.pending.a0, undefined);
  view.advance(3000);   // 收掉成功提示的定时器
  // changed：先按原样失败一次（不带 viewCurrent），详情栏问过、用户确认后才带
  view.tool('assets_open', (input) => { calls.push(input); return { error: { code: 'changed', reason: 'view_current_required' } }; });
  view.click('[data-sa-action="file-open"]');
  await flush();
  assert.deepEqual(calls[1], { assetId: 'a0', generation: 7 }, '第一次因 changed 失败，入参仍干净');
  assert.ok(view.state().fileActions.ask, '详情栏记下要问的问题');
  view.tool('assets_open', (input) => { calls.push(input); return { ok: true, actionRef: 't1b', action: 'open', generation: 7 }; });
  view.tool('assets_action_status', (input) => input.actionRef === 't1b' ? status : { error: { code: 'expired' } });
  view.click('[data-sa-action="file-confirm"]');
  await flush();
  assert.deepEqual(calls[2], { assetId: 'a0', generation: 7, viewCurrent: true }, '确认后带 viewCurrent: true');
});

test('在途：同一资源四个按钮全禁用、显示「正在处理…」；另存为显示专属文案；在途时不发第二个动作', async () => {
  let status = { ok: true, actionRef: 't2', action: 'export', status: 'pending', generation: 7 };
  const view = await boot(actionTools([asset(0)], {
    assets_export: () => ({ ok: true, actionRef: 't2', action: 'export', generation: 7 }),
    assets_action_status: () => status,
    assets_open: () => { throw new Error('在途时不应再发动作'); },
  }));
  await selectFirst(view);
  view.click('[data-sa-action="file-export"]');
  await flush();
  assert.equal(view.state().fileActions.pending.a0.action, 'export');
  assert.deepEqual(detailButtons(view).map((btn) => btn.disabled), [true, true, true, true], '在途：四个全禁用');
  assert.equal(view.q('#sa-detail-body .sa-detail-note').textContent, '另存为对话框已打开，请选择保存位置', '另存为的专属文案');
  const exportBtn = view.q('[data-sa-action="file-export"]');
  assert.equal(exportBtn.getAttribute('title'), '另存为对话框已打开，请选择保存位置', '禁用按钮的可访问原因');
  view.click('[data-sa-action="file-open"]');
  await flush();
  assert.equal(callsOf(view, 'assets_open').length, 0, '在途时点了别的动作也不发');
  // 另存为定稿后，再挂一个「打开」的在途：非另存为的在途显示「正在处理…」
  status = { ok: true, actionRef: 't2', action: 'export', status: 'succeeded', generation: 7 };
  view.advance(250);
  await flush();
  assert.equal(view.state().fileActions.pending.a0, undefined, '另存为已定稿');
  view.advance(3000);   // 收掉成功提示的定时器
  view.tool('assets_export', () => ({ error: { code: 'busy' } }));
  view.tool('assets_open', () => ({ ok: true, actionRef: 't3', action: 'open', generation: 7 }));
  status = { ok: true, actionRef: 't3', action: 'open', status: 'pending', generation: 7 };
  view.click('[data-sa-action="file-open"]');
  await flush();
  assert.equal(view.state().fileActions.pending.a0.actionRef, 't3');
  assert.equal(view.q('#sa-detail-body .sa-detail-note').textContent, '正在处理…', '非另存为的在途文案');
  assert.deepEqual(detailButtons(view).map((btn) => btn.disabled), [true, true, true, true], '在途期间仍是全禁用');
});

test('changed 流程：内联问一次；取消不发第二次、什么都不做；确认后带 viewCurrent 重发并走完成功', async () => {
  const opens = [];
  const view = await boot(actionTools([asset(0, { availability: 'changed', integrity: 'mutable', source: 'reference' })], {
    assets_open: (input) => {
      opens.push(input);
      return opens.length <= 2 ? { error: { code: 'changed', reason: 'view_current_required' } }
        : { ok: true, actionRef: 't4', action: 'open', generation: 7 };
    },
    assets_action_status: () => ({ ok: true, actionRef: 't4', action: 'open', status: 'pending', generation: 7 }),
  }));
  await selectFirst(view);
  view.click('[data-sa-action="file-open"]');
  await flush();
  assert.equal(opens.length, 1);
  assert.equal(view.state().fileActions.ask.action, 'open', '详情栏里记下要问的问题');
  assert.equal(view.q('#sa-detail-body .sa-ask-text').textContent, '文件在磁盘上已经改变。要打开的是现在的文件。');
  assert.ok(view.q('#sa-detail-body [data-sa-action="file-confirm"]'), '有确认按钮');
  view.click('[data-sa-action="file-cancel"]');
  await flush();
  assert.equal(opens.length, 1, '取消不发第二次');
  assert.equal(view.state().fileActions.ask, null, '问题收起');
  assert.deepEqual(detailButtons(view).map((btn) => btn.disabled), [false, false, false, false], '取消后按钮恢复');
  assert.equal(toastOf(view), '', '取消什么都不做：没有提示');
  // 再来一次，这次确认
  view.click('[data-sa-action="file-open"]');
  await flush();
  assert.deepEqual(opens[1], { assetId: 'a0', generation: 7 }, '重试仍不带 viewCurrent');
  assert.ok(view.state().fileActions.ask, '又问了一次');
  view.click('[data-sa-action="file-confirm"]');
  await flush();
  assert.deepEqual(opens[2], { assetId: 'a0', generation: 7, viewCurrent: true }, '确认重发带 viewCurrent');
  assert.equal(view.state().fileActions.pending.a0.action, 'open', '重发后在途');
});

test('changed 提问从浮层工具栏发起：浮层收起、问题看得见、焦点落到「打开现在的文件」；浮层里切到别的资源时把那份资源选进详情栏', async () => {
  const preview = { generation: 7, state: 'ok', mode: 'image', data: H.PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 1, height: 1 };
  const view = await boot(actionTools([
    asset(0, { type: 'image', mime: 'image/png', integrity: 'mutable', source: 'reference' }),
    asset(1, { type: 'image', mime: 'image/png', integrity: 'mutable', source: 'reference' }),
  ], {
    assets_preview: () => preview,
    assets_open: () => ({ error: { code: 'changed', reason: 'view_current_required' } }),
  }));
  await selectFirst(view);
  view.dblclick('[data-sa-id="a0"]');
  await flush();
  assert.equal(view.el('sa-lightbox').hidden, false, '浮层开着');
  view.click('#sa-lb-open');
  await flush();
  assert.equal(view.el('sa-lightbox').hidden, true, '浮层收起：它是模态的，盖着详情栏里的问题');
  assert.ok(view.q('#sa-detail-body .sa-ask-text'), '问题在详情栏里');
  const active = view.doc.activeElement;
  assert.equal(active && active.getAttribute('data-sa-action'), 'file-confirm', '焦点落到「打开现在的文件」');
  view.click('[data-sa-action="file-cancel"]');
  await flush();
  // 浮层里前后切换：动的是另一份资源，问题同样要看得见
  view.dblclick('[data-sa-id="a0"]');
  await flush();
  view.click('#sa-lb-next');
  await flush();
  view.click('#sa-lb-open');
  await flush();
  assert.equal(callsOf(view, 'assets_open')[1].input.assetId, 'a1', '浮层里切到的是第二份资源');
  assert.equal(view.state().selectedId, 'a1', '那份资源被选进详情栏，问题渲染在它的动作区里');
  assert.equal(view.el('sa-lightbox').hidden, true);
  assert.ok(view.q('#sa-detail-body .sa-ask-text'), '问题看得见');
});

test('路径形态标记（相对路径 / UNC / 设备命名空间，数据层回 unavailable 带标记）落安全文案，不用泛泛的「操作没有完成」', async () => {
  for (const reason of ['relative_path', 'unc_path', 'device_path']) {
    const view = await boot(actionTools([asset(0, { integrity: 'mutable', source: 'reference' })], {
      assets_open: () => ({ error: { code: 'unavailable', reason } }),
    }));
    await selectFirst(view);
    view.click('[data-sa-action="file-open"]');
    await flush();
    assert.equal(toastOf(view), '出于安全，这个位置不能从这里操作。', reason);
  }
});

test('结果提示：三种终态 × 代表性的原因（中英）；取消只给「已取消」；表外标记按 fail 兜底；pending 绝不提示', async () => {
  let status = { ok: true, actionRef: 't5', action: 'reveal', status: 'pending', generation: 7 };
  const view = await boot(actionTools([asset(0, { integrity: 'mutable', source: 'reference' })], {
    assets_reveal: () => ({ ok: true, actionRef: 't5', action: 'reveal', generation: 7 }),
    assets_action_status: () => status,
  }));
  await selectFirst(view);
  view.click('[data-sa-action="file-reveal"]');
  await flush();
  assert.equal(toastOf(view), '', 'pending 不显示成功也不显示失败');
  // succeeded → 弱提示
  status = { ok: true, actionRef: 't5', action: 'reveal', status: 'succeeded', generation: 7 };
  view.fireWindow('focus');   // 焦点触发一次查询（同时验证兜底通道）
  await flush();
  assert.equal(toastOf(view), '已在文件管理器中显示');
  view.advance(3000);
  // cancelled → 只有一句「已取消」（短查询的第一拍把结果取回来）
  view.tool('assets_reveal', () => ({ ok: true, actionRef: 't6', action: 'reveal', generation: 7 }));
  status = { ok: true, actionRef: 't6', action: 'reveal', status: 'cancelled', generation: 7 };
  view.tool('assets_action_status', () => status);
  view.click('[data-sa-action="file-reveal"]');
  await flush();
  view.advance(250);
  await flush();
  assert.equal(toastOf(view), '已取消');
  view.advance(3000);
  // failed → 按原因给具体文案
  view.tool('assets_reveal', () => ({ ok: true, actionRef: 't7', action: 'reveal', generation: 7 }));
  status = { ok: true, actionRef: 't7', action: 'reveal', status: 'failed', error: { code: 'denied', reason: 'deny_list' }, generation: 7 };
  view.click('[data-sa-action="file-reveal"]');
  await flush();
  view.advance(250);
  await flush();
  assert.equal(toastOf(view), '出于安全，这个位置不能从这里操作。');
  view.advance(3000);
  // 表外标记 → fail 兜底；英文
  view.tool('assets_reveal', () => ({ ok: true, actionRef: 't8', action: 'reveal', generation: 7 }));
  status = { ok: true, actionRef: 't8', action: 'reveal', status: 'failed', error: { code: 'unavailable', reason: 'brand_new_marker' }, generation: 7 };
  view.click('[data-sa-action="file-reveal"]');
  await flush();
  view.advance(250);
  await flush();
  assert.equal(toastOf(view), '操作没有完成。');
  view.advance(3000);
  view.setContext({ locale: 'en-US' });
  await flush();
  view.tool('assets_reveal', () => ({ ok: true, actionRef: 't9', action: 'reveal', generation: 7 }));
  status = { ok: true, actionRef: 't9', action: 'reveal', status: 'failed', error: { code: 'local_missing' }, generation: 7 };
  view.click('[data-sa-action="file-reveal"]');
  await flush();
  view.advance(250);
  await flush();
  assert.equal(toastOf(view), 'The original file is no longer on disk.');
});

test('工具的同步失败也按原因表提示；denied 不带已知原因时落到安全文案；busy 提示稍后再试', async () => {
  let reply = { error: { code: 'denied', reason: 'executable_file' } };
  const view = await boot(actionTools([asset(0, { integrity: 'mutable', source: 'reference' })], {
    assets_open: () => reply,
  }));
  await selectFirst(view);
  view.click('[data-sa-action="file-open"]');
  await flush();
  assert.equal(toastOf(view), '出于安全，可执行文件和脚本不从这里直接打开。可以另存为，或在文件管理器里打开。');
  view.advance(3000);
  reply = { error: { code: 'busy' } };
  view.click('[data-sa-action="file-open"]');
  await flush();
  assert.equal(toastOf(view), '正在处理其它操作，请稍后再试。');
  view.advance(3000);
  reply = { error: { code: 'denied', reason: 'worker_denied_marker' } };   // 数据分册的拒绝标记：同用安全那句
  view.click('[data-sa-action="file-open"]');
  await flush();
  assert.equal(toastOf(view), '出于安全，这个位置不能从这里操作。');
});

test('查询调度：6 次翻倍短查询（250ms 起）与 65 秒处一次长查询，时刻与次数都对；定稿后不再查', async () => {
  let status = { ok: true, actionRef: 'tA', action: 'open', status: 'pending', generation: 7 };
  const view = await boot(actionTools([asset(0)], {
    assets_open: () => ({ ok: true, actionRef: 'tA', action: 'open', generation: 7 }),
    assets_action_status: () => status,
  }));
  await selectFirst(view);
  view.click('[data-sa-action="file-open"]');
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, 0, '登记时不立刻查');
  const steps = [250, 500, 1000, 2000, 4000, 8000];
  let total = 0;
  for (let i = 0; i < steps.length; i += 1) {
    view.advance(steps[i]);
    await flush();
    total += steps[i];
    assert.equal(callsOf(view, 'assets_action_status').length, i + 1, '第 ' + (i + 1) + ' 次短查询在 ' + total + 'ms');
  }
  view.advance(40000);
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, 6, '短查询至多 6 次');
  view.advance(9250);   // t = 65000：长查询在这一拍触发
  await flush();        // 先让它的应答结算，再往前拨钟（各步之间结算，不跨步）
  assert.equal(callsOf(view, 'assets_action_status').length, 7, '65 秒处的一次长查询');
  view.advance(60000);
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, 7, '调度到此为止：不长轮询');
  // 定稿之后调度与兜底都不再查
  status = { ok: true, actionRef: 'tA', action: 'open', status: 'succeeded', generation: 7 };
  view.fireWindow('focus');
  await flush();
  assert.equal(toastOf(view), '已用默认应用打开');
  view.advance(120000);
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, 8, '定稿前最后一次查询，之后不再查');
  assert.equal(view.clock.pending(), 0, '定时器清零');
});

test('通知到达即查；焦点与重新可见触发；触发查询不占短查询的预算', async () => {
  let status = { ok: true, actionRef: 'tB', action: 'open', status: 'pending', generation: 7 };
  const view = await boot(actionTools([asset(0)], {
    assets_open: () => ({ ok: true, actionRef: 'tB', action: 'open', generation: 7 }),
    assets_action_status: () => status,
  }));
  await selectFirst(view);
  view.click('[data-sa-action="file-open"]');
  await flush();
  view.notify();   // 主通道：扩展进程收讫结果后通知视图
  view.advance(250);
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, 1, '这一拍是短查询自己的节奏（通知的合并窗口还没到）');
  view.advance(250);   // t = 500ms：通知合并窗口到期，sync 里再查一次
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, 2, '通知到达后也查');
  view.fireWindow('focus');
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, 3, '重新获得焦点触发');
  view.visible('hidden');
  view.fireWindow('focus');   // 隐藏时焦点触发不查
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, 3, 'hidden 时不查');
  view.visible('visible');
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, 4, '重新可见触发');
  status = { ok: true, actionRef: 'tB', action: 'open', status: 'succeeded', generation: 7 };
  view.fireWindow('focus');
  await flush();
  assert.equal(toastOf(view), '已用默认应用打开');
});

test('assets_action_status 回 expired：按失败收口（fail 文案）、在途清空、不再查询', async () => {
  const view = await boot(actionTools([asset(0)], {
    assets_open: () => ({ ok: true, actionRef: 'tC', action: 'open', generation: 7 }),
    assets_action_status: () => ({ error: { code: 'expired' } }),
  }));
  await selectFirst(view);
  view.click('[data-sa-action="file-open"]');
  await flush();
  view.advance(250);
  await flush();
  assert.equal(toastOf(view), '操作没有完成。');
  assert.equal(view.state().fileActions.pending.a0, undefined, '在途清空');
  const after = callsOf(view, 'assets_action_status').length;
  view.advance(120000);
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, after, '收口后不再查询');
  assert.equal(view.clock.pending(), 0);
});

test('换绑：在途动作的定时器清零、状态清空；旧回包不作数', async () => {
  let generation = 7;
  const view = await boot(actionTools([asset(0)], {
    assets_open: () => ({ ok: true, actionRef: 'tD', action: 'open', generation: 7 }),
    assets_action_status: () => ({ ok: true, actionRef: 'tD', action: 'open', status: 'pending', generation: 7 }),
    assets_targets: () => ({ items: [{ token: 'tok', kind: 'project', label: 'next', remote: false }], nextCursor: null }),
    assets_select_scope: () => { generation = 8; return { generation: 8, status: 'loading', scope: { kind: 'project', label: 'next', sessions: 1, membersComplete: true } }; },
    assets_snapshot: () => actionSnap({ generation }),
    assets_list: () => page(assets(2), null, { generation }),
  }));
  await selectFirst(view);
  view.click('[data-sa-action="file-open"]');
  await flush();
  assert.equal(view.state().fileActions.pending.a0.action, 'open');
  view.click('#sa-scope-btn');
  await flush();
  view.click('#sa-picker-list [data-sa-action="picker-whole"]');
  await flush();
  assert.equal(view.state().generation, 8);
  assert.deepEqual(view.state().fileActions, { pending: {}, ask: null }, '换绑后在途清空');
  const after = callsOf(view, 'assets_action_status').length;
  view.advance(70000);
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, after, '换绑后不再为旧动作查询');
  assert.equal(Object.keys(view.mods.saActions.file.byRef).length, 0, '句柄表清空');
});

test('关闭页面：查询定时器与长查询全部清零', async () => {
  const view = await boot(actionTools([asset(0)], {
    assets_open: () => ({ ok: true, actionRef: 'tE', action: 'open', generation: 7 }),
    assets_action_status: () => ({ ok: true, actionRef: 'tE', action: 'open', status: 'pending', generation: 7 }),
  }));
  await selectFirst(view);
  view.click('[data-sa-action="file-open"]');
  await flush();
  assert.ok(view.clock.pending() > 0, '有短查询与长查询在排程');
  view.dispose();
  assert.equal(view.clock.pending(), 0, '关闭后定时器清零');
});

test('预览浮层工具栏：四个动作按钮都在、复制文件名保持在末项；工具栏按资源走同一启用矩阵', async () => {
  const view = await boot(actionTools([asset(0, { type: 'image', mime: 'image/png', integrity: 'saved' })], {
    assets_preview: () => ({ generation: 7, state: 'ok', mode: 'image', data: H.PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 1, height: 1 }),
  }));
  await selectFirst(view);
  view.dblclick('[data-sa-id="a0"]');
  await flush();
  assert.equal(view.el('sa-lightbox').hidden, false);
  const footButtons = view.qa('#sa-lightbox .sa-dialogfoot [data-sa-action]').map((node) => node.getAttribute('data-sa-action'));
  assert.deepEqual(footButtons, ['lb-prev', 'lb-next', 'lb-zoom-out', 'lb-zoom-in', 'lb-fit', 'file-open', 'file-reveal', 'file-export', 'file-copypath', 'lb-copy'],
    '工具栏里有四个动作按钮，复制文件名仍是末项（Tab 循环的落点不变）');
  const reveal = view.el('sa-lb-reveal');
  const copy = view.el('sa-lb-copypath');
  assert.equal(reveal.disabled, true, '附件类：定位禁用');
  assert.equal(copy.disabled, true, '附件类：复制路径禁用');
  assert.equal(reveal.getAttribute('title'), '保存在会话记录里，没有原文件');
  assert.equal(view.el('sa-lb-open').disabled, false, '打开可用');
  // 能力位为假：工具栏整组不显示
  const capped = await boot(actionTools([asset(0, { type: 'image', mime: 'image/png' })], {
    assets_snapshot: () => snap({ capabilities: { actions: false, preview: true, manualScope: true } }),
    assets_preview: () => ({ generation: 7, state: 'ok', mode: 'image', data: H.PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 1, height: 1 }),
  }));
  await selectFirst(capped);
  capped.dblclick('[data-sa-id="a0"]');
  await flush();
  assert.equal(capped.el('sa-lb-fileactions').hidden, true, '能力位为假不摆假按钮');
});

test('浮层工具栏在途：另存为按钮位置显示专属文案、按钮禁用；详情栏同步', async () => {
  const view = await boot(actionTools([asset(0, { type: 'image', mime: 'image/png', integrity: 'saved' })], {
    assets_preview: () => ({ generation: 7, state: 'ok', mode: 'image', data: H.PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 1, height: 1 }),
    assets_export: () => ({ ok: true, actionRef: 'tF', action: 'export', generation: 7 }),
    assets_action_status: () => ({ ok: true, actionRef: 'tF', action: 'export', status: 'pending', generation: 7 }),
  }));
  await selectFirst(view);
  view.dblclick('[data-sa-id="a0"]');
  await flush();
  view.click('#sa-lb-export');
  await flush();
  assert.equal(callsOf(view, 'assets_export')[0].input.assetId, 'a0', '浮层工具栏发起的动作入参同样干净');
  assert.equal(view.el('sa-lb-export-label').textContent, '另存为对话框已打开，请选择保存位置');
  assert.equal(view.el('sa-lb-export').disabled, true);
  assert.equal(view.q('#sa-detail-body .sa-detail-note').textContent, '另存为对话框已打开，请选择保存位置', '详情栏同步显示');
});

test('三种详情形态（宽侧栏 / 中抽屉 / 窄全屏）动作行都在；320 宽不横向溢出（钉规则）', async () => {
  const view = await boot(actionTools([asset(0, { integrity: 'mutable', source: 'reference' })]));
  for (const [width, name] of [[1280, 'wide'], [760, 'mid'], [415, 'narrow'], [320, 'narrow']]) {
    setViewport(view, width);
    view.click('[data-sa-id="a0"]');
    await flush();
    const buttons = detailButtons(view);
    assert.equal(buttons.length, 4, name + ' 四个按钮都在');
    assert.deepEqual(buttons.map((btn) => btn.disabled), [false, false, false, false], name + ' 可用资源四个都启用');
    view.click('#sa-detail-close');
    await flush();
  }
  // 离线夹具没有 CSS 引擎：钉住不溢出的规则与它们的写法（真机几何由 320 宽截图把关）
  assert.equal(/\.sa-btn \{[^}]*\bwhite-space:\s*nowrap;/.test(CSS), true, '按钮文字不折行');
  assert.equal(/\.sa-btn > span \{[^}]*\bmin-width:\s*0;[^}]*\boverflow:\s*hidden;[^}]*\btext-overflow:\s*ellipsis;/.test(CSS), true, '按钮内文字放不下用省略号，不把动作区撑破');
  assert.equal(/\.sa-detail-actions \{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/.test(CSS), true, '动作行两列轨道都允许收缩到 0');
  assert.equal(/\.sa-ask-text \{[^}]*\boverflow-wrap:\s*anywhere;/.test(CSS), true, '确认问题长句可以断行');
  assert.equal(/\.sa-dialogfoot \{[^}]*\bflex-wrap:\s*wrap;/.test(CSS), true, '浮层工具栏放得下就排一行，放不下换行');
  const view2 = await boot(actionTools([asset(0, { integrity: 'mutable', source: 'reference' })]));
  setViewport(view2, 320);
  view2.click('[data-sa-id="a0"]');
  await flush();
  const buttons = detailButtons(view2);
  assert.ok(buttons.every((btn) => !btn.getAttribute('style')), '按钮没有内联的固定宽高');
  assert.ok(buttons.every((btn) => btn.classList.contains('sa-btn')), '按钮走统一的 .sa-btn（尺寸全部来自样式）');
});

test('语言切换时待定文案跟着换（详情栏与浮层工具栏）；浮层工具栏按钮的文案中英即时', async () => {
  const view = await boot(actionTools([asset(0, { type: 'image', mime: 'image/png', integrity: 'saved' })], {
    assets_preview: () => ({ generation: 7, state: 'ok', mode: 'image', data: H.PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 1, height: 1 }),
    assets_export: () => ({ ok: true, actionRef: 'tG', action: 'export', generation: 7 }),
    assets_action_status: () => ({ ok: true, actionRef: 'tG', action: 'export', status: 'pending', generation: 7 }),
  }));
  await selectFirst(view);
  view.dblclick('[data-sa-id="a0"]');
  await flush();
  assert.equal(view.el('sa-lb-export-label').textContent, '另存为…');
  view.click('#sa-lb-export');
  await flush();
  assert.equal(view.el('sa-lb-export-label').textContent, '另存为对话框已打开，请选择保存位置');
  view.setContext({ locale: 'en-US' });
  await flush();
  assert.equal(view.el('sa-lb-export-label').textContent, 'The save dialog is open — choose where to save', '浮层工具栏的待定文案');
  assert.equal(view.q('#sa-detail-body .sa-detail-note').textContent, 'The save dialog is open — choose where to save', '详情栏的待定文案');
  assert.equal(view.el('sa-lb-open').getAttribute('aria-label'), 'Open', '按钮文案即时');
});

test('深浅主题：按钮与确认块的颜色只来自宿主变量链，规则里没有任何写死的颜色', () => {
  // 既有主题用例断言宿主变量落到根元素；这里钉动作区新规则只引用既有 --sa-* 变量（两套主题各有一份取值）
  for (const name of ['.sa-ask', '.sa-ask-text', '.sa-ask-actions']) {
    const rule = cssRule(name);
    assert.ok(rule.length > 0, '有 ' + name + ' 规则');
    assert.ok(!/[#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(rule.replace(/var\([^)]*\)/g, '')), name + ' 的取值全部在 var() 里：' + rule);
  }
  const vars = ['--sa-border-strong', '--sa-r-md', '--sa-soft', '--sa-fg', '--sa-line', '--sa-border'];
  for (const v of vars) {
    assert.ok(new RegExp('var\\(' + v.replace(/[-]/g, '\\$&') + '[,)]').test(CSS), '产物里引用了 ' + v);
  }
  const btn = cssRule('.sa-btn');
  assert.ok(/background:\s*var\(--sa-card\)/.test(btn) && /color:\s*var\(--sa-fg\)/.test(btn) && /border:\s*var\(--sa-line\)\s*solid\s*var\(--sa-border\)/.test(btn), '动作按钮沿用 .sa-btn 的变量配色');
});

test('提示是常量：恶意文件名经 changed、失败与成功的全流程，提示里始终没有它', async () => {
  const evil = '"><img src=x onerror=globalThis.__pwned=1>.png';
  let status = { ok: true, actionRef: 'tH', action: 'open', status: 'pending', generation: 7 };
  let openReply = { error: { code: 'changed', reason: 'view_current_required' } };
  const toasts = [];
  const view = await boot(actionTools([asset(0, { name: evil, integrity: 'mutable', source: 'reference', availability: 'changed' })], {
    assets_open: () => openReply,
    assets_action_status: () => status,
  }));
  await selectFirst(view);
  view.click('[data-sa-action="file-open"]');
  await flush();
  assert.ok(view.state().fileActions.ask, 'changed 进入内联确认');
  toasts.push(toastOf(view));
  openReply = { ok: true, actionRef: 'tH', action: 'open', generation: 7 };
  view.click('[data-sa-action="file-confirm"]');
  await flush();
  toasts.push(toastOf(view));
  status = { ok: true, actionRef: 'tH', action: 'open', status: 'failed', error: { code: 'unavailable', reason: 'open_failed' }, generation: 7 };
  view.fireWindow('focus');
  await flush();
  toasts.push(toastOf(view));
  assert.deepEqual(toasts.filter(Boolean), ['系统没能打开它。'], '途中的每条提示都是常量');
  assert.equal(view.el('sa-toast').textContent.indexOf(evil), -1, '提示里没有文件名');
  assert.equal(view.el('sa-toast').textContent.indexOf('img src'), -1, '提示里没有文件名的任何部分');
});

/* ======================================================================
 * P4 修复轮（fixpage）：审查发现的回归钉
 * ====================================================================== */
test('「文件变了」提问期间：浮层工具栏四个按钮同样禁用、title 用问题句；问题只压它自己那份资源', async () => {
  const preview = { generation: 7, state: 'ok', mode: 'image', data: H.PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 1, height: 1 };
  const view = await boot(actionTools([
    asset(0, { type: 'image', mime: 'image/png', integrity: 'mutable', source: 'reference' }),
    asset(1, { type: 'image', mime: 'image/png', integrity: 'mutable', source: 'reference' }),
  ], {
    assets_preview: () => preview,
    assets_open: (input) => (input.assetId === 'a0' ? { error: { code: 'changed', reason: 'view_current_required' } }
      : { ok: true, actionRef: 'lb1', action: 'open', generation: 7 }),
    assets_action_status: () => ({ ok: true, actionRef: 'lb1', action: 'open', status: 'pending', generation: 7 }),
  }));
  await selectFirst(view);
  view.click('[data-sa-action="file-open"]');   // 对 a0 提问（changed）
  await flush();
  assert.ok(view.state().fileActions.ask, 'a0 的问题已提出');
  view.dblclick('[data-sa-id="a0"]');           // 带着问题打开同一份资源的浮层
  await flush();
  assert.equal(view.el('sa-lightbox').hidden, false);
  const lbButtons = ['sa-lb-open', 'sa-lb-reveal', 'sa-lb-export', 'sa-lb-copypath'].map((id) => view.el(id));
  assert.deepEqual(lbButtons.map((btn) => btn.disabled), [true, true, true, true], '提问期间浮层四按钮全禁用');
  assert.ok(lbButtons.every((btn) => btn.getAttribute('title') === '文件在磁盘上已经改变。要打开的是现在的文件。'), 'title 用问题句');
  view.click('[data-sa-action="file-cancel"]');
  await flush();
  assert.deepEqual(lbButtons.map((btn) => btn.disabled), [false, false, false, false], '问题收起后浮层按钮恢复');
  // 反例：问题压着 a0 时，浮层里打开的是 a1 —— a1 的按钮不被 a0 的问题连坐
  await flush();
  view.click('[data-sa-action="file-open"]');   // 再对 a0 提问
  await flush();
  view.dblclick('[data-sa-id="a1"]');
  await flush();
  assert.equal(view.state().fileActions.ask.assetId, 'a0');
  assert.deepEqual(['sa-lb-open', 'sa-lb-reveal', 'sa-lb-export', 'sa-lb-copypath'].map((id) => view.el(id).disabled),
    [false, false, false, false], '别人的问题不禁用当前资源的按钮');
});

test('runFile 入口复查启用矩阵：程序化派发绕不过缺失 / 不支持与附件类的定位；该放行的照常放行', async () => {
  const view = await boot(actionTools([
    asset(0, { availability: 'missing' }),
    asset(1, { integrity: 'saved' }),
    asset(2, { availability: 'unsupported' }),
    asset(3, { integrity: 'mutable', source: 'reference' }),
  ], {
    assets_open: () => ({ ok: true, actionRef: 'g1', action: 'open', generation: 7 }),
    assets_reveal: () => ({ ok: true, actionRef: 'g2', action: 'reveal', generation: 7 }),
    assets_action_status: () => ({ ok: true, actionRef: 'g1', action: 'open', status: 'pending', generation: 7 }),
  }));
  await selectFirst(view);
  const run = view.mods.saActions.runFile;
  const find = view.mods.saItems.find;
  run('open', find('a0'));      // 缺失：四个动作都禁用
  run('open', find('a2'));      // 不支持：四个动作都禁用
  run('reveal', find('a1'));    // 附件类：定位禁用
  run('copyPath', find('a1'));  // 附件类：复制路径禁用
  await flush();
  assert.equal(callsOf(view, 'assets_open').length, 0, '缺失与不支持的资源发不出动作');
  assert.equal(callsOf(view, 'assets_reveal').length, 0, '附件类发不出定位');
  // 反例（守卫只拦该拦的）：附件类可以打开，文件引用四个都放行
  run('open', find('a1'));
  await flush();
  assert.equal(callsOf(view, 'assets_open').length, 1, '附件类的打开放行');
  run('reveal', find('a3'));
  await flush();
  assert.equal(callsOf(view, 'assets_reveal').length, 1, '文件引用的定位放行');
});

test('同一 actionRef 重复登记：先撤旧调度再登记新的，短查询与长查询都不双耗', async () => {
  const view = await boot(actionTools([asset(0)], {
    assets_open: () => ({ ok: true, actionRef: 'dup1', action: 'open', generation: 7 }),
    assets_action_status: () => ({ ok: true, actionRef: 'dup1', action: 'open', status: 'pending', generation: 7 }),
  }));
  await selectFirst(view);
  const track = view.mods.saActions.fileTrack;
  track('dup1', 'open', 'a0');
  assert.equal(view.clock.pending(), 2, '登记一次：短查询与长查询各一个定时器');
  track('dup1', 'open', 'a0');   // 同一 actionRef 又来一次：旧的先撤
  assert.equal(view.clock.pending(), 2, '重复登记后仍是两个定时器，不是四个');
  view.advance(250);
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, 1, '第一拍只查一次');
  view.advance(500);
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, 2, '短查询单链翻倍：第二拍也只查一次');
  // 逐拍推进（每步之间让回包结算）：单次大步长会把中途发出的查询连同 15 秒后的超时一起跑掉，是夹具时钟的边界
  for (const step of [1000, 2000, 4000, 8000]) { view.advance(step); await flush(); }
  assert.equal(callsOf(view, 'assets_action_status').length, 6, '短查询仍是单链的 6 拍');
  view.advance(40000);
  await flush();
  view.advance(9250);            // t = 65 秒：长查询一拍
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, 7, '6 短 + 1 长，与单次登记完全一致');
  view.advance(60000);
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, 7, '之后不再查');
});

test('status 应答顶层 reason=scope_changed：取消给专属句；其余取消（含别的顶层标记）仍是一句「已取消」', async () => {
  let status = { ok: true, actionRef: 'sc1', action: 'open', status: 'pending', generation: 7 };
  const view = await boot(actionTools([asset(0)], {
    assets_open: () => ({ ok: true, actionRef: 'sc1', action: 'open', generation: 7 }),
    assets_action_status: () => status,
  }));
  await selectFirst(view);
  view.click('[data-sa-action="file-open"]');
  await flush();
  status = { ok: true, actionRef: 'sc1', action: 'open', status: 'cancelled', reason: 'scope_changed', generation: 7 };
  view.advance(250);
  await flush();
  assert.equal(toastOf(view), '范围已经切换，这次操作已取消。', '顶层 scope_changed 标记给专属句');
  assert.equal(lastCall(view, 'assets_action_status').input.actionRef, 'sc1', '查询入参仍只有 actionRef');
  view.advance(3000);
  // 反例 1：cancelled 不带 reason → 「已取消」
  view.tool('assets_open', () => ({ ok: true, actionRef: 'sc2', action: 'open', generation: 7 }));
  status = { ok: true, actionRef: 'sc2', action: 'open', status: 'cancelled', generation: 7 };
  view.click('[data-sa-action="file-open"]');
  await flush();
  view.advance(250);
  await flush();
  assert.equal(toastOf(view), '已取消');
  view.advance(3000);
  // 反例 2：cancelled 带别的顶层标记 → 仍是「已取消」
  view.tool('assets_open', () => ({ ok: true, actionRef: 'sc3', action: 'open', generation: 7 }));
  status = { ok: true, actionRef: 'sc3', action: 'open', status: 'cancelled', reason: 'worker_gone', generation: 7 };
  view.click('[data-sa-action="file-open"]');
  await flush();
  view.advance(250);
  await flush();
  assert.equal(toastOf(view), '已取消');
});

test('unsupported 的禁用句一刀切：不再是「不是普通文件」，中英都走 actions.reason.unsupported', async () => {
  const view = await boot(actionTools([asset(0, { availability: 'unsupported' }), asset(1, { integrity: 'mutable', source: 'reference' })]));
  await selectFirst(view);
  assert.deepEqual(detailButtons(view).map((btn) => btn.disabled), [true, true, true, true]);
  assert.ok(detailButtons(view).every((btn) => btn.getAttribute('title') === '此类文件暂不支持这样操作。'), '中文禁用句');
  view.setContext({ locale: 'en-US' });
  await flush();
  assert.ok(detailButtons(view).every((btn) => btn.getAttribute('title') === "This file type can't be handled this way yet."), '英文禁用句');
  // 反例：可用的资源 title 仍是动作名，不吃禁用句
  view.setContext({ locale: 'zh-CN' });
  await flush();
  view.click('[data-sa-id="a1"]');
  await flush();
  assert.deepEqual(detailButtons(view).map((btn) => btn.disabled), [false, false, false, false], '可用的资源不禁用');
  assert.equal(detailButtons(view)[0].getAttribute('title'), '打开', '可用资源的 title 是动作名');
});

test('changed 提问遇到资源已被后台刷新挤出列表：不建 ask，按「文件已改变」提示收口', async () => {
  const view = await boot(actionTools([asset(0, { integrity: 'mutable', source: 'reference' })], {
    assets_open: () => ({ error: { code: 'changed', reason: 'view_current_required' } }),
  }));
  await selectFirst(view);
  view.click('[data-sa-action="file-open"]');   // 正例（现状路径）：资源还在列表里 → 正常提问
  await flush();
  assert.ok(view.state().fileActions.ask, '资源在列表里：问题照常提出');
  view.click('[data-sa-action="file-cancel"]');
  await flush();
  // 反例：动作在途时列表重取把资源挤出（换筛选即重取首页），changed 回包才到
  let releaseOpen;
  view.tool('assets_open', () => new Promise((resolve) => { releaseOpen = resolve; }));
  view.click('[data-sa-action="file-open"]');
  await flush();
  view.tool('assets_list', () => page([]));
  view.change('#sa-f-status', 'unavailable');
  await flush();
  assert.equal(view.state().selectedId, '', '重取后资源已不在列表');
  releaseOpen({ error: { code: 'changed', reason: 'view_current_required' } });
  await flush();
  assert.equal(view.state().fileActions.ask, null, '不建不可见的悬挂问题');
  assert.equal(toastOf(view), '文件在磁盘上已经改变。', '改按「文件已改变」提示收口');
});

test('状态查询超时不再误判主桥死：保持 pending，+30 秒补偿一次；补偿成功照常收口（总查询次数钉死）', async () => {
  let hang = true;
  let status = { ok: true, actionRef: 'cx1', action: 'open', status: 'pending', generation: 7 };
  const view = await boot(actionTools([asset(0)], {
    assets_open: () => ({ ok: true, actionRef: 'cx1', action: 'open', generation: 7 }),
    assets_action_status: () => (hang ? new Promise(() => {}) : status),
  }));
  await selectFirst(view);
  view.click('[data-sa-action="file-open"]');
  await flush();
  view.advance(250);      // 第一拍状态查询挂死
  await flush();
  view.advance(15250);    // t = 15.5 秒：api 层超时归一为 timeout → 保持 pending、停短链、安排补偿
  await flush();
  assert.equal(view.state().fileActions.pending.a0 && view.state().fileActions.pending.a0.actionRef, 'cx1', '超时不清 pending');
  assert.equal(toastOf(view), '', '也不立即报失败');
  assert.equal(callsOf(view, 'assets_action_status').length, 5,
    '查询只到短链被停为止：250/750/1750/3750/7750 五拍（迟到的超时不再叠加收口）');
  hang = false;
  status = { ok: true, actionRef: 'cx1', action: 'open', status: 'succeeded', generation: 7 };
  view.advance(30000);    // t = 45.5 秒：补偿查询拿到 succeeded
  await flush();
  assert.equal(toastOf(view), '已用默认应用打开', '补偿成功照常收口');
  assert.equal(view.state().fileActions.pending.a0, undefined);
  assert.equal(callsOf(view, 'assets_action_status').length, 6, '总查询次数：五拍短查询 + 一次补偿');
  view.advance(3000);     // 收掉成功提示的定时器
  view.advance(120000);
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, 6, '定稿后不再查');
  assert.equal(view.clock.pending(), 0, '定时器清零');
});

test('补偿查询也失败：按 failed/timeout 收口（主桥那句），查询次数恰好六次后停', async () => {
  const view = await boot(actionTools([asset(0)], {
    assets_open: () => ({ ok: true, actionRef: 'cx2', action: 'open', generation: 7 }),
    assets_action_status: () => new Promise(() => {}),   // 状态查询一直挂死
  }));
  await selectFirst(view);
  view.click('[data-sa-action="file-open"]');
  await flush();
  view.advance(250);
  view.advance(15250);    // 第一次超时 → 安排补偿（+30 秒），短链停
  await flush();
  assert.equal(view.state().fileActions.pending.a0 && view.state().fileActions.pending.a0.actionRef, 'cx2', '第一次超时保持 pending');
  assert.equal(callsOf(view, 'assets_action_status').length, 5, '补偿前只发过五拍短查询');
  view.advance(30000);    // 补偿查询同样挂死
  view.advance(15250);    // 补偿也超时 → 这才收口
  await flush();
  assert.equal(toastOf(view), '主桥没有响应。更新插件后请完全退出，再重新打开 ZCode。', '提示仍用现句（failText 的 timeout 分支）');
  assert.equal(view.state().fileActions.pending.a0, undefined, '在途清空');
  assert.equal(callsOf(view, 'assets_action_status').length, 6, '恰好六次查询：五拍短查询 + 一次补偿');
  view.advance(3000);     // 收掉失败提示的定时器
  view.advance(120000);
  await flush();
  assert.equal(callsOf(view, 'assets_action_status').length, 6, '收口后不再有第七次查询');
  assert.equal(view.clock.pending(), 0, '定时器清零');
});
