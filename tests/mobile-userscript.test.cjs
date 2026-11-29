/* 在临时目录按当前源码构建油猴脚本（仓库不保留产物）：校验地址、内嵌桌面代码与只读 --check，并在 VM 中启动构建结果。 */
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { after } = require('node:test');

const ROOT = path.join(__dirname, '..');
const BUILDER = path.join(ROOT, 'scripts', 'build_mobile_userscript.py');
const NAMES = ['zusage-mobile.user.js', 'zusage-mobile.debug.user.js'];
const ASSET_BASE = 'https://github.com/ByteRax/zcode-token-usage-statusbar/releases/latest/download/';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-userscript-'));
const out = path.join(scratch, 'out');
const python = process.env.ZUSAGE_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
function run(args) {
  return spawnSync(python, ['-B', BUILDER, ...args], { cwd: ROOT, encoding: 'utf8',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, maxBuffer: 16 * 1024 * 1024 });
}
const build = run(['--out-dir', out]);
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
// 找不到 Python 时带原因跳过（不给空串：空串会让用例体照跑、失败却计为 SKIP）
const missing = build.error && build.error.code === 'ENOENT' && `未找到 Python（${python}）：用 ZUSAGE_TEST_PYTHON 指定解释器`;
function built(name) {
  assert.equal(build.status, 0, build.stderr || build.error?.message);
  return fs.readFileSync(path.join(out, name), 'utf8');
}
function embedded(source) {
  const prefix = 'var OVERLAY_CODE = ', start = source.indexOf(prefix);
  assert.ok(start >= 0);
  const match = source.slice(start + prefix.length).match(/^"(?:[^"\\]|\\.)*"/);
  assert.ok(match);
  return JSON.parse(match[0]);
}
/* 产物级 Buffer 比较不走 assert.deepEqual：其失败路径把整块数据字符串化再逐行
 * diff，MB 级产物不一致时实测涨到 6~7GB 近乎挂死（2026-11-17 全量套件触发）。
 * equals 快速判定，失败只报首个差异偏移与长度。 */
function assertBytesEqual(actual, expected, hint) {
  if (actual.equals(expected)) return;
  const n = Math.min(actual.length, expected.length);
  let at = n;
  for (let i = 0; i < n; i++) {
    if (actual[i] !== expected[i]) { at = i; break; }
  }
  assert.fail(`${hint} (first diff at byte ${at}; length ${actual.length} vs ${expected.length})`);
}
function boot(source) {
  const nodes = [], timers = new Map(), updates = [], embeddedScripts = [];
  let context, nextTimer = 0;
  function node(tag) {
    const el = { tag, style: {}, className: '', textContent: '', children: [], parentNode: null,
      appendChild(child) {
        this.children.push(child); child.parentNode = this;
        if (child.tag === 'script') {
          embeddedScripts.push(child.textContent);
          new vm.Script(child.textContent, { filename: 'embedded-desktop-overlay.js' });
          assert.equal(context.__zusageMobileMode, true);
          context.__zusageOverlay = true;
          context.__zusageUpdate = value => updates.push(value);
          context.__zusageDispose = () => { context.__zusageOverlay = false; };
        }
      },
      removeChild(child) { this.children = this.children.filter(item => item !== child); child.parentNode = null; },
    };
    nodes.push(el); return el;
  }
  const document = { readyState: 'complete', createElement: node, head: node('head'), body: node('body'), documentElement: node('html'),
    addEventListener() {}, removeEventListener() {} };
  class WS { static OPEN = 1; constructor() { this.readyState = 1; } }
  const sandbox = { document, WebSocket: WS, URL, location: { href: 'https://zcode.z.ai/remote/' },
    localStorage: { getItem() { return null; }, setItem() {} }, console: { info() {} },
    addEventListener() {}, removeEventListener() {}, setInterval: fn => { timers.set(++nextTimer, fn); return nextTimer; },
    setTimeout: fn => { timers.set(++nextTimer, fn); return nextTimer; }, clearInterval: id => timers.delete(id), clearTimeout: id => timers.delete(id),
    fetch() { throw new Error('user script must not download a UI'); } };
  sandbox.window = sandbox; context = vm.createContext(sandbox);
  vm.runInContext(source, context, { filename: 'built-userscript.js' });
  return { nodes, document, updates, embeddedScripts, timers, context };
}

test('built products stay out of the repository and point at their own release assets', { skip: missing }, () => {
  const desktop = {};
  let version;
  for (const name of NAMES) {
    const source = built(name);
    new vm.Script(source, { filename: name });   // 构建结果本身必须是合法脚本
    const header = source.split('// ==/UserScript==')[0];
    const field = (key) => {
      const match = header.match(new RegExp('^// @' + key + '\\s+(\\S+)$', 'm'));
      assert.ok(match, `${name} is missing @${key}`);
      return match[1];
    };
    // 两变体各自指向最新正式 Release 的同名资产：调试版更新后仍是调试版
    assert.equal(field('downloadURL'), ASSET_BASE + name, name);
    assert.equal(field('updateURL'), ASSET_BASE + name, name);
    version = version || field('version');
    assert.equal(field('version'), version, '正式版与调试版共享 @version');
    desktop[name] = Buffer.from(embedded(source), 'utf8');
  }
  const meta = fs.readFileSync(path.join(ROOT, 'src/mobile/00-meta.js'), 'utf8').match(/^\/\/ @version\s+(\S+)$/m);
  assert.equal(version, meta[1], '构建不改 @version');
  assertBytesEqual(desktop[NAMES[0]], desktop[NAMES[1]], 'variants embed different desktop overlays');
  assert.ok(desktop[NAMES[0]].length > 0);
  for (const name of NAMES) assert.equal(fs.existsSync(path.join(ROOT, name)), false, `${name} 不得留在仓库根`);
  assert.deepEqual(fs.readdirSync(out).sort(), [...NAMES].sort());
  // 刚构建的目录通过只读核对；手改后必须失败，且不改写被改的文件
  const fresh = run(['--check', '--out-dir', out]);
  assert.equal(fresh.status, 0, fresh.stderr);
  const drifted = path.join(scratch, 'drifted');
  fs.cpSync(out, drifted, { recursive: true });
  const file = path.join(drifted, NAMES[0]), tampered = fs.readFileSync(file, 'utf8') + '\n// drift\n';
  fs.writeFileSync(file, tampered);
  const check = run(['--check', '--out-dir', drifted]);
  assert.equal(check.status, 1, 'hand-edited product must fail --check');
  assert.match(check.stderr, /zusage-mobile\.user\.js/);
  assert.equal(fs.readFileSync(file, 'utf8'), tampered, '--check must be read-only');
});

test('actual release activates the embedded desktop code with waiting and no receiver UI', { skip: missing }, () => {
  const source = built(NAMES[0]);
  const h = boot(source);
  assert.equal(h.embeddedScripts.length, 1);
  assert.equal(h.embeddedScripts[0], embedded(source));
  assert.equal(h.updates.length, 1); assert.equal(h.updates[0].mobile.state, 'waiting');
  assert.equal(h.nodes.filter(el => el.parentNode).length, 0, 'formal receiver creates no status/settings/debug DOM');
  assert.equal(h.timers.size, 2);
  h.context.__zmDispose(); assert.equal(h.timers.size, 0);
});

test('actual debug creates only its diagnostic panel and toggle, cleaned by dispose', { skip: missing }, () => {
  const source = built(NAMES[1]);
  const h = boot(source);
  const attached = h.nodes.filter(el => el.parentNode);
  assert.deepEqual(attached.map(el => el.className || el.tag).sort(), ['style', 'zm-dbg', 'zm-toggle']);
  assert.match(attached.find(el => el.className === 'zm-dbg').textContent, /内嵌桌面 overlay/);
  assert.equal(h.embeddedScripts[0], embedded(source));
  h.context.__zmDispose(); assert.equal(h.nodes.filter(el => el.parentNode).length, 0);
});
