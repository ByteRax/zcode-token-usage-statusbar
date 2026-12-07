const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const fx = require('./helpers/pill-theme-fixture.cjs');

/* RaxBox Performance：打开延迟基准工具（tests/perf-hud-bench.cjs）的冒烟守护。
 * 基准本身不进发现集（数字只作同机多轮对比），但工具会随夹具签名、浮层类名漂移而静默腐烂——
 * 这里只验它「还能跑通、还能出结构完整的报告」，不验任何延迟数字（那不是跨机可断言的东西）。
 * 真实浏览器一段在没有 Chromium 的机器上显式跳过；语法与 hud 模式拒跑两段恒跑。 */
const REPO = path.join(__dirname, '..');
const BENCH = path.join(__dirname, 'perf-hud-bench.cjs');
const run = promisify(execFile);

test('perf-hud-bench parses as a script', () => {
  new vm.Script(fs.readFileSync(BENCH, 'utf8'), { filename: BENCH });
});

test('perf-hud-bench refuses hud mode honestly until the HUD exists', { timeout: 30000 }, async t => {
  const hasHud = fs.readFileSync(path.join(REPO, 'overlay.js'), 'utf8').includes('zu-perf-hud');
  if (hasHud) { t.skip('性能 HUD 已在 overlay.js 里：hud 模式的实跑归 HUD 自己的用例'); return; }
  await assert.rejects(
    run(process.execPath, [BENCH, '--mode', 'hud', '--smoke'], { cwd: REPO, timeout: 25000 }),
    err => {
      assert.equal(err.code, 2, 'HUD 未实现时必须以 2 退出，不能给出数字');
      assert.match(String(err.stderr), /没有性能 HUD/);
      assert.doesNotMatch(String(err.stdout), /渲染延迟|P50/, '拒跑时不得输出任何延迟数字');
      return true;
    });
});

test('perf-hud-bench smoke: classic speed card opens in isolated Chromium and the report is complete', { skip: fx.skipReason, timeout: 150000 }, async () => {
  const out = path.join(os.tmpdir(), `zusage-perf-bench-smoke-${process.pid}-${Date.now()}.json`);
  try {
    const { stdout } = await run(process.execPath, [BENCH, '--mode', 'v3', '--smoke', '--json', out],
      { cwd: REPO, timeout: 140000, maxBuffer: 1024 * 1024 });
    const report = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(report.schema, 2);
    assert.equal(report.mode, 'v3');
    assert.equal(report.smoke, true);
    assert.equal(report.runs, 1, '--smoke 只取 1 个样本');
    assert.equal(report.warmup, 5);
    assert.equal(report.render_ms.dom_visible.n, 1);
    for (const key of ['dom_visible', 'first_frame']) {
      const s = report.render_ms[key];
      assert.ok(Number.isFinite(s.p50) && s.p50 >= 0 && s.p95 >= s.p50, key + ' 的分位必须是非负有限数且 P95 不小于 P50');
    }
    assert.ok(Number.isFinite(report.first_open_ms) && report.first_open_ms >= 0);
    assert.ok(report.cell.w > 0 && report.cell.h > 0, '速度格必须有尺寸');
    assert.ok(report.dom.panel_subtree > 0, '经典速度卡子树必须在浮层里渲染出来');
    assert.equal(report.cycles_50.before, null, '--smoke 跳过 50 次开合');
    assert.equal(report.cycles_50.after, null);
    assert.equal(report.idle.timer_callbacks, null, '--smoke 跳过空闲段');
    const env = report.environment;
    // 固定环境字段：没有这些，同机对比就说不清是在什么条件下量出来的
    assert.match(env.plugin_version, /^v\d+$/, '必须记下被量的浮层版本');
    assert.ok(env.os_release && env.platform && env.arch && env.cpu && env.cores > 0);
    assert.equal(env.turn_stats, true, '页面必须按线上注入序带 turn-stats.js');
    assert.ok(env.overlay_bytes > 0 && env.frame_bytes > 0);
    assert.match(env.host, /无宿主/);
    assert.match(stdout, /插件 v\d+/, '人读输出也要带版本');
  } finally {
    fs.rmSync(out, { force: true });
  }
});
