const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fx = require('./helpers/pill-theme-fixture.cjs');

const psArgs = ['-axww', '-o', 'pid=,ppid=,etime=,command='];
const psRows = () => fx.parsePillChromeRows(execFileSync('ps', psArgs, { encoding: 'utf8' }));

test('parsePillChromeRows 只认挂在 zusage-pill-test 目录上的浏览器主进程', () => {
  const psOut = [
    '  101     1 2-03:04:05 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless --user-data-dir=/var/folders/T/zusage-pill-test-aB12cd/profile --remote-debugging-port=0',
    '  102   101 00:00:04 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome Helper (Renderer) --type=renderer --user-data-dir=/var/folders/T/zusage-pill-test-aB12cd/profile',
    '  103     1 5-01:02:03 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/Users/me/Library/Application Support/Google/Chrome',
    '  104     1 00:00:01 /bin/zsh -c pkill -f zusage-pill-test-aB12cd',
    '  105   999 00:00:01 node --test tests/overlay-pill-theme.test.cjs',
  ].join('\n');
  const rows = fx.parsePillChromeRows(psOut);
  assert.deepEqual(rows.map(r => r.pid), [101], 'Helper(--type=)、真实 Chrome（无 prefix 目录）、裸提 prefix 的 shell、无关进程都不得入选');
  assert.equal(rows[0].ppid, 1);
  assert.equal(rows[0].etime, '2-03:04:05');
});

test('etimeToMs 解析三种形态；陈旧判定=孤儿立清、活父低龄放过、活父超龄照清', () => {
  assert.equal(fx.etimeToMs('00:00'), 0);
  assert.equal(fx.etimeToMs('29:59'), 29 * 60000 + 59000);
  assert.equal(fx.etimeToMs('1:00:00'), 3600000);
  assert.equal(fx.etimeToMs('2-03:04:05'), ((2 * 24 + 3) * 60 + 4) * 60000 + 5000);
  assert.equal(fx.isStalePillChrome({ pid: 1, ppid: 1, etime: '00:05' }), true, '孤儿（父死被 init 收养）即使很年轻也是死实例');
  assert.equal(fx.isStalePillChrome({ pid: 2, ppid: 900, etime: '00:05' }), false, '活父+低龄=可能是在跑实例，绝不动');
  assert.equal(fx.isStalePillChrome({ pid: 3, ppid: 900, etime: '31:00' }), true, '活父但超龄=挂死泄漏');
  assert.equal(fx.isStalePillChrome({ pid: 4, ppid: 900, etime: '29:00' }), false, '阈值内不动');
  assert.ok(fx.SWEEP_STALE_MS > 140000, '阈值必须高于全仓最长的 bench 段超时（140s）');
});

test('sweepStaleDirs 删超龄目录、留新鲜目录', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-pill-test-dirsweeptest-'));
  const oldDir = path.join(os.tmpdir(), 'zusage-pill-test-sweeptest-old-' + path.basename(base).slice(-6));
  const freshDir = path.join(os.tmpdir(), 'zusage-pill-test-sweeptest-fresh-' + path.basename(base).slice(-6));
  fs.mkdirSync(oldDir, { recursive: true });
  fs.mkdirSync(freshDir, { recursive: true });
  const old = new Date(Date.now() - fx.SWEEP_STALE_MS - 60000);
  fs.utimesSync(oldDir, old, old);
  try {
    fx.sweepStaleDirs();
    assert.equal(fs.existsSync(oldDir), false, '超龄目录必须被删');
    assert.equal(fs.existsSync(freshDir), true, '新鲜目录不得误删');
  } finally {
    fs.rmSync(oldDir, { recursive: true, force: true });
    fs.rmSync(freshDir, { recursive: true, force: true });
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('sweepStaleBrowsers 端到端：孤儿实例被真杀掉', { timeout: 20000, skip: process.platform === 'win32' ? 'win32 无 ps' : false }, async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-pill-test-sweeptest-'));
  /* 伪造实例：经 sh 后台化后随 sh 退出被收养成孤儿（ppid≤1），命令行带匹配的 --user-data-dir。
   * 必须用脚本文件不能 -e——node 会把 -e 之后的未知旗标当坏选项秒退，假进程就活不到被清扫。
   * 刻意不用真 Chrome——本用例验证的是清扫器的发现与击杀链路。 */
  const fakeScript = path.join(temp, 'fake.js');
  fs.writeFileSync(fakeScript, 'setInterval(() => {}, 1e9);\n');
  spawn('sh', ['-c',
    `${JSON.stringify(process.execPath)} ${JSON.stringify(fakeScript)} --user-data-dir=${JSON.stringify(path.join(temp, 'profile'))} >/dev/null 2>&1 &`],
    { stdio: 'ignore' });
  let row;
  try {
    for (let i = 0; i < 100 && !row; i++) {   // 等 sh 退出、节点被收养（ppid≤1）且 ps 可见
      await fx.delay(50);
      row = psRows().find(r => r.command.includes('zusage-pill-test-sweeptest') && r.ppid <= 1);
    }
    assert.ok(row, '伪造孤儿实例没有被 ps 看到');

    const killed = fx.sweepStaleBrowsers();
    assert.ok(killed >= 1, '清扫必须至少命中伪造孤儿');

    let alive = true;
    for (let i = 0; i < 100 && alive; i++) {
      await fx.delay(50);
      alive = (() => { try { process.kill(row.pid, 0); return true; } catch { return false; } })();
    }
    assert.ok(!alive, '孤儿实例必须在 SIGTERM 后退出');
  } finally {
    if (row) { try { process.kill(row.pid, 'SIGKILL'); } catch {} }
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
