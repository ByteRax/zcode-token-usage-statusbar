'use strict';
/* W3 回归（RaxBox Theme Engine 2.1 R2 稳定性专项）：SnowTale 自定义配置弹框 slot 会话级失效。
 *
 * 缺陷态（A07W3 候选真机复测 sfo-06，E/visual/candidate/index.md §1 附注）：同一实例多次隐藏/恢复
 * 循环后再开「自定义配置」弹框，[data-theme-settings-slot] 不填充（fields=0）；FrostRink 同路径正常
 * （frostrink/20-scene-host.onUi 有 `ui && uiSlot !== slot` 重绑，snowtale 没有——docs/theme-packages.md
 * §8.3「onUi 检测 slot 节点变化防止绑定旧节点」）；冷启动后恢复。会话生命周期级 slot 失效。
 *
 * 包侧两条修复不变量（隐藏期零 DOM 工作不变；恢复只做一次受控重绘；观察器恢复时重臂；不轮询）：
 *  S1 onUi 检测 slot 节点变化：Core 换了槽元素（同名属性易主），界面必须重绑新节点；
 *  S2 弹框开着期间隐藏，槽子树被清／槽节点被换：恢复可见恰好一次受控重绘（表单字段数与首帧一致），
 *     隐藏期零写入、无 ui 帧重发（Core 侧 resume 不重发 ui 由 Core 修，包侧自愈）。
 * 断言纪律：actual/expected 一律标量，绝不放 DOM 节点。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeUiHarness } = require('./helpers/snowtale-ui-fixture.cjs');

function typeInput(slot, key, value) {
  const input = slot.querySelector('[data-theme-field="' + key + '"]');
  input.value = String(value);
  const handler = slot.listeners.find(([type]) => type === 'input');
  handler[1]({ target: input });
  return input;
}

test('S1 ui 换新 slot 节点：重绑新节点（§8.3；基线画进离树旧槽，新槽 fields=0）', () => {
  const h = makeUiHarness();
  const a = h.makeSlot();
  assert.equal(h.ui(h.id), true, 'ui 帧接受（byRef 经实例属性解析槽元素）');
  const first = h.fields(a);
  assert.ok(first >= 31, '首帧表单字段渲染');
  a.remove();                       // 弹框重建：旧槽元素离树（真机：modal 元素整体换新）
  const b = h.makeSlot();           // 新槽元素，同名 data-zu-theme-slot 属性
  assert.equal(h.ui(h.id), true, '再开弹框：Core 照发 ui（close 帧未曾到达）');
  assert.equal(h.fields(b), first, '新 slot 必须被填充且字段数与首帧一致（基线 0＝画进旧槽）');
  assert.equal(h.fields(a), 0, '旧槽离树本就空（基线恰恰画进这里）');
  /* 重绑后绑定有效：经新槽改字段，edit 帧到 Core。 */
  const sentBefore = h.sent.filter((m) => m.type === 'edit').length;
  typeInput(b, 'maxPileDepth', 40);
  const edit = h.sent.filter((m) => m.type === 'edit').pop();
  assert.equal(h.sent.filter((m) => m.type === 'edit').length, sentBefore + 1, '输入恰好上送一帧 edit');
  assert.equal(edit.type, 'edit');
  assert.equal(edit.settings.maxPileDepth, 40);
});

test('S2 弹框开着隐藏×3 循环，隐藏期子树被清：恢复可见恰一次重绘，字段数与首帧一致、草稿保留', () => {
  const h = makeUiHarness();
  const a = h.makeSlot();
  h.ui(h.id);
  const first = h.fields(a);
  assert.ok(first >= 31, '首帧表单字段渲染');
  typeInput(a, 'density', 200);     // 用户未保存草稿（edit 流出，Core 不重发 ui）
  const edits = h.sent.filter((m) => m.type === 'edit').length;
  assert.ok(edits >= 1, '草稿 edit 已上送');
  for (let i = 0; i < 3; i++) {
    h.visibility('hidden');
    h.wipeSlot(a);                  // 宿主／Core 在隐藏期清空槽子树（load 会重置计数，wipe 后取基准）
    const afterWipe = a.innerHTMLSets;
    h.deliverMutations();           // 观察器回调在隐藏期到达：只记 dirty
    assert.equal(a.innerHTMLSets - afterWipe, 0, '隐藏期零 DOM 写入');
    h.visibility('visible');        // 恢复边沿：受控重绘恰一次
    assert.equal(h.fields(a), first, '恢复后表单字段数与首帧一致（第 ' + (i + 1) + ' 轮；基线 0）');
    assert.equal(a.innerHTMLSets - afterWipe, 1, '每次恢复恰好一次重绘（不轮询、不多次）');
  }
  assert.equal(a.querySelector('[data-theme-field="density"]').value, '200', '受控重绘保留用户未保存草稿');
  assert.equal(h.sent.filter((m) => m.type === 'edit').length, edits, '自愈不重复上送 edit');
});

test('S2b 隐藏期整槽节点被换：恢复可见重绑当前槽节点，字段数与首帧一致', () => {
  const h = makeUiHarness();
  const a = h.makeSlot();
  h.ui(h.id);
  const first = h.fields(a);
  h.visibility('hidden');
  a.remove();                       // 宿主在隐藏期把弹框槽元素整体换掉
  const b = h.makeSlot();
  h.deliverMutations();             // 隐藏期：只记 dirty，零 DOM 工作
  assert.equal(b.innerHTMLSets, 0, '隐藏期不往新槽写任何内容');
  h.visibility('visible');
  assert.equal(h.fields(b), first, '恢复后新槽被填充且字段数与首帧一致（基线 0）');
  assert.equal(h.fields(a), 0, '旧槽不再被写');
});

test('S3 守卫：弹框开着完整 hidden→visible 循环（子树完好）——表单原样、零重绘', () => {
  const h = makeUiHarness();
  const a = h.makeSlot();
  h.ui(h.id);
  const first = h.fields(a);
  const writes0 = a.innerHTMLSets;
  for (let i = 0; i < 3; i++) { h.visibility('hidden'); h.visibility('visible'); }
  assert.equal(h.fields(a), first, '表单仍在');
  assert.equal(a.innerHTMLSets - writes0, 0, '子树完好时恢复不重绘（受控重绘只发生在真丢失后）');
});

test('S4 守卫：open:false 清槽；同槽重开原地重填（既有行为钉住）', () => {
  const h = makeUiHarness();
  const a = h.makeSlot();
  h.ui(h.id);
  const first = h.fields(a);
  assert.ok(first >= 31);
  h.closeUi();
  assert.equal(a.innerHTML, '', '关闭清空槽位');
  assert.equal(h.fields(a), 0);
  h.ui(h.id);
  assert.equal(h.fields(a), first, '同槽重开重填');
  h.closeUi();
  assert.equal(h.dom.docEvents.get('visibilitychange'), undefined, '关闭后不残留 document 监听');
  assert.ok(h.observers.every((o) => o.closed), '关闭后槽观察器全部断开');
});

test('S5 守卫：dispose 拆干净——ui 监听与槽观察器随 dispose 移除', () => {
  const h = makeUiHarness();
  const a = h.makeSlot();
  h.ui(h.id);
  assert.ok(h.fields(a) >= 31);
  assert.notEqual(h.dom.docEvents.get('visibilitychange'), undefined, '打开期间有恢复边沿监听');
  h.instance.handle({ __raxTheme: h.nonce, dir: 'host', instance: h.id, type: 'dispose' });
  assert.equal(h.dom.docEvents.get('visibilitychange'), undefined, 'dispose 后无 document 监听残留');
  assert.ok(h.observers.every((o) => o.closed), 'dispose 后槽观察器全部断开');
  h.visibility('hidden');
  h.wipeSlot(a);
  h.visibility('visible');
  assert.equal(h.fields(a), 0, 'dispose 后不再有任何自愈动作');
});
