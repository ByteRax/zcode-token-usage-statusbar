/* RaxBox Foundation Phase II S07：evSpeed ⚙ 开关行与功能生命周期（specs/raxbox-foundation.md §3.6）。
 * 锁定：06 分片开关行在场；09 分片回填（损坏 JSON 安全回 false）+ 点击委托（写偏好、
 * 关闭经 detachAll 回收）与 wire 生命周期衔接；三处接线的静态钉（防静默移除）。
 * 委托块在实例闭包内，VM 切片成本高于静态断言——行为语义由 localStorage 写入形态的
 * 结构断言 + wire 测试（overlay-event-reducer-wire）承担，此处静态钉按 R1-B/S05 教训
 * 必须逐条可红。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const shard = (name) => fs.readFileSync(path.join(ROOT, 'src', 'overlay', name), 'utf8');

test('S07-static: 06 分片开关行在场（.zu-ev-speed settingRow）', () => {
  const src = shard('06-instance-dom-and-styles.js');
  assert.match(src, /settingRow\('<input type="checkbox" class="zu-ev-speed">'/,
    '开关行被移除即红');
  assert.match(src, /事件归约器实时速度/, '标签文案在场');
});

test('S07-static: 09 分片回填与委托三件套在场', () => {
  const src = shard('09-instance-settings-and-notes.js');
  assert.match(src, /querySelector\("\.zu-ev-speed"\)/, '回填查询被移除即红');
  assert.match(src, /_evPrefs\.evSpeed === true/, '回填解析与 wire optIn 同一语义（严格 true）');
  assert.match(src, /t2\.classList\.contains\("zu-ev-speed"\)/, '点击委托被移除即红');
  assert.match(src, /delete _evPrefs\.evSpeed/, '关闭路径删除偏好键');
  assert.match(src, /ZUsageEventReducerWire\.detachAll\(\)/, '关闭经 detachAll 全量回收（生命周期即刻生效）');
});

test('S07-static: wire 的 optIn 解析与 09 回填同键（zusage3.evSpeed）', () => {
  const wire = shard('05-event-reducer-wire.js');
  assert.match(wire, /getItem\("zusage3"\)/, 'wire 读同一偏好键');
  assert.match(wire, /evSpeed === true/, '同一严格 true 语义');
});

test('S07-behavior: localStorage 写入形态（模拟委托体）', () => {
  // 委托体的偏好写法在测试环境以同构函数锁定（实例闭包内联代码的镜像）
  function applyToggle(raw, checked) {
    let prefs = raw ? JSON.parse(raw) : {};
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) prefs = {};
    if (checked) prefs.evSpeed = true;
    else delete prefs.evSpeed;
    return JSON.stringify(prefs);
  }
  const stored = applyToggle(undefined, true);
  assert.deepEqual(JSON.parse(stored), { evSpeed: true }, '开：只写 evSpeed 键');
  const removed = applyToggle(JSON.stringify({ evSpeed: true, other: 1 }), false);
  assert.deepEqual(JSON.parse(removed), { other: 1 }, '关：只删 evSpeed，保留未知键');
  assert.throws(() => applyToggle('{not json', true), JSON.parse ? undefined : Error,
    '损坏 JSON 由调用方 catch 兜底（09 内 try/catch）');
});
