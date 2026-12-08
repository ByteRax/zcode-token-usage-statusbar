const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fx = require('./helpers/pill-theme-fixture.cjs');

const psArgs = ['-axww', '-o', 'pid=,ppid=,etime=,command='];
/* ps 不可用（无 ps 或不认 -axww/-o etime=）时与夹具同口径降级：夹具本体静默吞错，进程相关用例整体跳过 */
const psUsable = (() => { try { execFileSync('ps', psArgs, { encoding: 'utf8' }); return true; } catch { return false; } })();
const psSkip = process.platform === 'win32' || !psUsable ? 'win32 无 ps / ps 不可用，与夹具同口径降级' : false;
const psRows = () => fx.parsePillChromeRows(execFileSync('ps', psArgs, { encoding: 'utf8' }));
const isAlive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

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

test('SIGKILL 补刀前必须重过完整判据（命令行与陈旧性缺一不可）', { timeout: 40000, skip: process.platform === 'win32' ? 'win32 无 sh/ps' : false }, async () => {
  /* 用 PATH 注入的假 ps 驱动两相实验，每相第 1 次扫描都给「孤儿、带 prefix、etime 年轻」的
   * stale 行（真实 pid 作靶，SIGTERM 真发/真记账），第 2 次（3s 补刀轮）给同 pid 的两类复用行：
   *   相 A：无 prefix 的无辜行——杀「按 stale pid 集合直接补 SIGKILL」（连命令行都不重查）；
   *   相 B：带 prefix 但活父＋年轻的行——parse 认、陈旧判据不认——杀「只重查命令行、
   *          不重查陈旧性」的中间形态（R1-A MINOR / R1-B 缺口 f）。
   * 间谍 process.kill 记账：正确实现两相都只许 SIGTERM，多出一条 SIGKILL 即被杀。
   * 必须放在文件第一个用例并先等 3.2s：模块加载清扫的 3s 补刀定时器要先在真实 ps 上烧完，
   * 否则它会打进假 ps 把计数污染成 3（本文件后面 e2e 用例的定时器泄漏同理无消费者）。 */
  await fx.delay(3200);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-pill-sweeptest-fakeps-'));
  const fakeScript = path.join(temp, 'fake.js');
  fs.writeFileSync(fakeScript, 'setInterval(() => {}, 1e9);\n');
  const dummy = spawn(process.execPath, [fakeScript], { stdio: 'ignore' });   // 给伪行一个真实 pid 作靶
  const counter = path.join(temp, 'n');
  const staleRow = `  ${dummy.pid}     1       00:01 node ${fakeScript} --user-data-dir=${path.join(temp, 'zusage-pill-test-fakeps')}`;
  const reuseRows = [
    ['pid 复用成无 prefix 的无辜进程', `  ${dummy.pid}     1       00:01 node ${fakeScript} --user-data-dir=${path.join(temp, 'innocent-reused')}`],
    ['pid 复用成带 prefix 的活实例（活父+年轻）', `  ${dummy.pid}  ${process.pid}       00:01 node ${fakeScript} --user-data-dir=${path.join(temp, 'zusage-pill-test-fakeps')}`],
  ];
  const psScript = path.join(temp, 'ps');
  fs.writeFileSync(psScript,
    `#!/bin/sh\nn=$(cat ${JSON.stringify(counter)} 2>/dev/null || echo 0); n=$((n+1)); echo "$n" >${JSON.stringify(counter)}\n` +
    `if [ "$n" = 1 ]; then echo ${JSON.stringify(staleRow)}; else cat ${JSON.stringify(path.join(temp, 'row2'))}; fi\n`);
  fs.chmodSync(psScript, 0o755);
  const savedPath = process.env.PATH;
  const origKill = process.kill;
  const calls = [];
  try {
    for (const [label, reuseRow] of reuseRows) {
      fs.writeFileSync(counter, '0');
      fs.writeFileSync(path.join(temp, 'row2'), reuseRow + '\n');
      calls.length = 0;
      process.env.PATH = temp + path.delimiter + savedPath;
      process.kill = function (pid, sig) { calls.push([pid, sig]); return origKill.call(process, pid, sig); };
      let killed;
      try {
        killed = fx.sweepStaleBrowsers();
        await fx.delay(3600);   // 等 3s 补刀窗口过去（假 ps 第 2 次被调即补刀轮）
      } finally {
        process.kill = origKill;
        process.env.PATH = savedPath;
      }
      assert.equal(killed, 1, `${label}：第一轮扫描必须命中伪行（ps 替换未生效或判据坏了）`);
      /* 断言假 ps 真被第 2 次调用：等待没盖住 3s 补刀窗（或补刀被去掉）时，实验本身必须红，
       * 不能静默放过（R2-B 实测把 3600 改 2000 会全绿——本断言堵死该盲区）。 */
      assert.equal(Number(fs.readFileSync(counter, 'utf8')), 2, `${label}：假 ps 必须被补刀轮第 2 次调用`);
      /* 只要求「有 SIGTERM、无 SIGKILL」：不 deepEqual 全序列，未来加 kill(pid,0) 存活探针这类
       * 无害重构不得假红（R2-B）。 */
      const sigs = calls.filter(([pid, sig]) => pid === dummy.pid && sig !== 0).map(([, sig]) => sig);
      assert.ok(sigs.includes('SIGTERM'), `${label}：第一轮 SIGTERM 必须发出，实际：${sigs.join(',') || '无'}`);
      assert.ok(!sigs.includes('SIGKILL'), `${label}：补刀必须重过完整判据，不许 SIGKILL，实际发了：${sigs.join(',')}`);
    }
  } finally {
    try { dummy.kill('SIGKILL'); } catch {}
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('sweepStaleBrowsers 端到端：孤儿实例被真杀掉', { timeout: 30000, skip: psSkip }, async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-pill-test-sweeptest-'));
  /* 伪造实例：子壳里后台化后随壳退出被收养成孤儿（ppid≤1），$! 落盘 pidfile 拿确定性 pid；
   * ps 行再按该 pid 精确匹配（并行批跑时其它 pill 文件加载触发的模块级清扫与本用例同判据）。
   * 必须用脚本文件不能 -e——node 会把 -e 之后的未知旗标当坏选项秒退，假进程就活不到被清扫。
   * 刻意不用真 Chrome——本用例验证的是清扫器的发现与击杀链路。 */
  const fakeScript = path.join(temp, 'fake.js');
  const pidFile = path.join(temp, 'fake.pid');
  fs.writeFileSync(fakeScript, 'setInterval(() => {}, 1e9);\n');
  spawn('sh', ['-c',
    `( ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeScript)} --user-data-dir=${JSON.stringify(path.join(temp, 'profile'))} >/dev/null 2>&1 & echo $! >${JSON.stringify(pidFile)} ) & wait`],
    { stdio: 'ignore' });
  let row, fakePid = 0;
  try {
    for (let i = 0; i < 100 && !row; i++) {   // 等壳退出、节点被收养（ppid≤1）且 ps 可见
      await fx.delay(50);
      if (!fakePid) { try { fakePid = Number(fs.readFileSync(pidFile, 'utf8').trim()) || 0; } catch {} }
      row = psRows().find(r => r.command.includes('zusage-pill-test-sweeptest') && r.ppid <= 1 && (!fakePid || r.pid === fakePid));
    }
    /* 并行批跑下假孤儿可能被其它 worker 的模块级清扫抢先收走——那同样是清扫链路真实生效的
     * 证据；清扫器真坏掉时（同克隆内所有 worker 共用同一份实现）谁也收不走，本用例仍会红。 */
    const preKilled = !row && fakePid > 0 && !isAlive(fakePid);
    assert.ok(row || preKilled, `伪造孤儿实例没有被 ps 看到且仍存活（pid=${fakePid || '未知'}）`);
    if (row) {
      fx.sweepStaleBrowsers();
      let alive = isAlive(row.pid);
      for (let i = 0; i < 100 && alive; i++) { await fx.delay(50); alive = isAlive(row.pid); }
      assert.ok(!alive, '孤儿实例必须在清扫（自己或并行 worker 的模块清扫）后退出');
    }
  } finally {
    if (fakePid && isAlive(fakePid)) { try { process.kill(fakePid, 'SIGKILL'); } catch {} }
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
