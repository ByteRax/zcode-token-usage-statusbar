/* RaxBox Foundation Phase II S07：evSpeed ⚙ 开关行与功能生命周期。
 * v754 重放 12-07 的 v658+v660：开关行迁「通用」分区＋偏好默认开（opt-out）。
 * 锁定：06 分片开关行在通用分区（增强分区无残留）；09 分片回填（缺键/损坏 JSON
 * 按开、仅显式 false 关）+ 点击委托（开=delete 键不落存储、关=写显式 false、
 * 关闭经 detachAll 回收）与 wire 生命周期衔接；三处接线静态钉（防静默移除）。
 * 委托块在实例闭包内，VM 切片成本高于静态断言——行为语义由 localStorage 写入
 * 形态的结构断言 + wire 测试（overlay-event-reducer-wire）承担，此处静态钉按
 * R1-B/S05 教训必须逐条可红。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const shard = (name) => fs.readFileSync(path.join(ROOT, 'src', 'overlay', name), 'utf8');

test('S07-static: 06 分片开关行在通用分区（.zu-ev-speed settingRow；增强分区无残留）', () => {
  const src = shard('06-instance-dom-and-styles.js');
  assert.match(src, /settingRow\('<input type="checkbox" class="zu-ev-speed">'/,
    '开关行被移除即红');
  assert.match(src, /事件归约器实时速度/, '标签文案在场');
  assert.match(src, /与旧的直读完全一致/, 'v754 文案（消除默认翻转后「现状」歧义）');
  assert.match(src, /默认开启，需要重新绑定会话/, '默认开启文案');
  /* v658 迁分区：通用分区=「强制 K/M/B 单位」之后、「开发者：悬浮窗常驻」（末位）之前 */
  const kmb = src.indexOf('class="zu-force-kmb"');
  const ev = src.indexOf('class="zu-ev-speed"');
  const dev = src.indexOf('class="zu-dev-keep-tip"');
  assert.ok(kmb !== -1 && ev !== -1 && dev !== -1, '三行均在场');
  assert.ok(kmb < ev && ev < dev, '顺序：force-kmb < ev-speed < dev-keep-tip（v658 迁移语义）');
});

test('S07-static: 09 分片回填与委托三件套在场（opt-out 语义）', () => {
  const src = shard('09-instance-settings-and-notes.js');
  assert.match(src, /querySelector\("\.zu-ev-speed"\)/, '回填查询被移除即红');
  assert.match(src, /_evPrefs\.evSpeed === false/, '回填解析与 wire optIn 同一语义（仅显式 false 关）');
  /* 变异防守（12-10 审查）：回填勾选态的取反结构整体钉住——仅去掉 ! 的「语义精确反转」
     不破坏任何子串断言，必须钉完整表达式形态才可红 */
  assert.match(src, /evSpeedBox\.checked = !\(_evPrefs && typeof _evPrefs === "object" && !Array\.isArray\(_evPrefs\) && _evPrefs\.evSpeed === false\);/,
    '回填取反结构（checked=非显式 false）被破坏即红');
  assert.match(src, /evSpeedBox\.checked = true; \}   \/\/ v754/, '损坏 JSON 同缺键按默认开');
  assert.match(src, /t2\.classList\.contains\("zu-ev-speed"\)/, '点击委托被移除即红');
  assert.match(src, /if \(t2\.checked\) delete _evPrefs\.evSpeed;/, '开启路径删除偏好键（缺省开不落存储）');
  assert.match(src, /else _evPrefs\.evSpeed = false;/, '关闭路径写显式 false');
  assert.match(src, /ZUsageEventReducerWire\.detachAll\(\)/, '关闭经 detachAll 全量回收（生命周期即刻生效）');
});

test('S07-static: wire 的 optIn 解析与 09 回填同键同语义（zusage3.evSpeed，缺省开）', () => {
  const wire = shard('05-event-reducer-wire.js');
  assert.match(wire, /getItem\("zusage3"\)/, 'wire 读同一偏好键');
  assert.match(wire, /if \(!raw\) return true;/, '缺键=默认开');
  assert.match(wire, /evSpeed === false/, '仅显式 false 关（与 09 回填同一严格 false 语义）');
  assert.match(wire, /catch \(e\) \{ return true; \}/, '损坏 JSON 同缺键按开');
});

test('S07-behavior: localStorage 写入形态（模拟委托体，opt-out）', () => {
  // 委托体的偏好写法在测试环境以同构函数锁定（实例闭包内联代码的镜像）
  function applyToggle(raw, checked) {
    let prefs = raw ? JSON.parse(raw) : {};
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) prefs = {};
    if (checked) delete prefs.evSpeed;   // v754 开=缺省，未写过偏好不落键
    else prefs.evSpeed = false;          // v754 关=显式 opt-out
    return JSON.stringify(prefs);
  }
  const opened = applyToggle(JSON.stringify({ evSpeed: false, other: 1 }), true);
  assert.deepEqual(JSON.parse(opened), { other: 1 }, '开：只删 evSpeed，保留未知键（缺省开不落键）');
  const closed = applyToggle(undefined, false);
  assert.deepEqual(JSON.parse(closed), { evSpeed: false }, '关：写显式 false');
  assert.throws(() => applyToggle('{not json', true), JSON.parse ? undefined : Error,
    '损坏 JSON 由调用方 catch 兜底（09 内 try/catch）');
});
