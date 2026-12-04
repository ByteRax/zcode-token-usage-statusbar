'use strict';
/* Pet 3.0 主进程 Python 运行器的契约回归（inject-main.cjs 的 petRunPython；消费方 = 通知服务
 * src/pet/11-notify-service.cjs 的 onDbEvent，契约见 roles/G-integration.md §1）：
 * 成功回执 = stdout **字符串**（通知服务按 typeof out !== "string" 即视为失败——曾错接成 {stdout, stderr} 对象，
 * 合在一起会让系统通知永不触发）；超时 / 起不来进程 / 非零退出分别 reject timeout / spawn / exit_<code>。
 * 用本机 Python 真实起进程；找不到解释器的平台整文件跳过并报告。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { sliceInject } = require('./helpers/overlay-extract.cjs');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'inject-main.cjs'), 'utf8');

function findPython() {
  const candidates = [['python3'], ['python'], ['py', '-3']];
  for (const argv of candidates) {
    try {
      const r = cp.spawnSync(argv[0], argv.slice(1).concat(['-c', 'import sys; print(sys.version_info[0])']), { timeout: 8000 });
      if (r.status === 0 && String(r.stdout).trim() >= '3') return argv;
    } catch (e) { }
  }
  return null;
}
const PY = findPython();

function makeRunner(exe, pre) {
  const logs = [];
  const sandbox = { Promise, Error, Math, Number, String, setTimeout, clearTimeout, spawn: cp.spawn, LOG: (...a) => { logs.push(a.map(String).join(' ')); }, pythonArgv: () => ({ exe, pre }) };
  vm.createContext(sandbox);
  vm.runInContext(sliceInject('function petRunPython(args, timeoutMs) {', 'function petFocusTrustedWindow() {', { inclusiveEnd: false }), sandbox);
  return { run: (args, ms) => sandbox.petRunPython(args, ms), logs };
}

test('petRunPython: resolves the stdout string (notify service contract), not an object', { timeout: 20000 }, async (t) => {
  if (!PY) return t.skip('本机没有可用的 Python 3 解释器');
  const r = makeRunner(PY[0], PY.slice(1));
  const out = await r.run(['-c', 'import sys; sys.stdout.write(\'{"ok":1}\\n\'); sys.stderr.write("noise")'], 8000);
  assert.equal(typeof out, 'string', '回执是 stdout 字符串');
  /* Windows 上 Python 文本模式 stdout 的行尾是 CRLF；消费方只做 JSON.parse，两种行尾等价 */
  assert.equal(out.replace(/\r\n/g, '\n'), '{"ok":1}\n');
  assert.deepEqual(r.logs, [], 'stderr 不进回执也不刷日志（退出码 0）');
});

test('petRunPython: timeout kills the child and rejects timeout; non-zero exit rejects exit_<code>; bad executable rejects spawn', { timeout: 20000 }, async (t) => {
  if (!PY) return t.skip('本机没有可用的 Python 3 解释器');
  const r = makeRunner(PY[0], PY.slice(1));
  const t0 = Date.now();
  await assert.rejects(r.run(['-c', 'import time; time.sleep(8)'], 400), (e) => e.message === 'timeout');
  assert.ok(Date.now() - t0 < 6000, '超时即结算并 kill，不等子进程自然结束');
  await assert.rejects(r.run(['-c', 'import sys; sys.exit(3)'], 8000), (e) => e.message === 'exit_3');
  assert.equal(await r.run(['-c', 'pass'], 8000), '', '之后的成功调用照常结算（每次调用各自一次性结算）');
  const bad = makeRunner(path.join(ROOT, '__no_such_python__'), []);
  await assert.rejects(bad.run(['-c', 'pass'], 8000), (e) => e.message === 'spawn');
});
