/* SnowFX 5.2 · 真机冒烟用例的变异记录（手动工具，不进任何测试门禁）。
 *
 * 把 19-gpu-mpm.js 的 WGSL 逐处改坏，每条变异跑一次 tests/theme-snowfx-52-gpu-real.test.cjs（无头 Chrome＋真实 GPU），
 * 把「是否被抓」与用例报出的原因写进 evidence/snowfx52/real-gpu/mutations.json，并记下被测提交与日期——
 * 变异记录由脚本产出，不是手抄（收口审查终审）。Node 的假 GPU 设备执行不了 WGSL，所以这八条只有真机用例抓得到。
 *
 * 只读仓库：变异只落在系统临时目录里的一份只读副本上，用完即清；仓库里只写 mutations.json 这一个文件。
 * 要求工作树的 src／tests／scripts/snowfx52_pages 与 HEAD 一致（否则记下的提交号对不上被测代码），不一致以非零码退出。
 * 用法：node scripts/snowfx52_real_gpu_mutations.mjs        零 npm 依赖。 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(fileURLToPath(import.meta.url), '..');
const ROOT = resolve(here, '..');
const OUT = resolve(ROOT, 'evidence', 'snowfx52', 'real-gpu', 'mutations.json');
const TEST = 'tests/theme-snowfx-52-gpu-real.test.cjs';
const REL = 'src/theme-pack/snowtale/19-gpu-mpm.js';
const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let head = null;
try {
  head = git(['rev-parse', 'HEAD']);
  git(['diff', '--quiet', 'HEAD', '--', 'src/', 'tests/', 'scripts/snowfx52_pages/']);
} catch (e) {
  process.stdout.write('停止：取不到提交号，或工作树的 src／tests／scripts/snowfx52_pages 与 HEAD 不一致（先提交再跑）。\n');
  process.exit(2);
}

/* 只读副本：真机用例经 tests/helpers/theme-pack-load.cjs 读 src/theme-pack/snowtale/*.js，页面脚本读 scripts/snowfx52_pages/。 */
const DST = mkdtempSync(join(tmpdir(), 'snowfx52-mut-'));
const copy = (rel) => { mkdirSync(resolve(DST, rel, '..'), { recursive: true }); copyFileSync(resolve(ROOT, rel), resolve(DST, rel)); };
for (const f of readdirSync(resolve(ROOT, 'src/theme-pack/snowtale'))) if (f.endsWith('.js')) copy('src/theme-pack/snowtale/' + f);
for (const f of readdirSync(resolve(ROOT, 'scripts/snowfx52_pages'))) copy('scripts/snowfx52_pages/' + f);
for (const f of readdirSync(resolve(ROOT, 'tests/helpers'))) if (f.endsWith('.cjs')) copy('tests/helpers/' + f);
for (const rel of ['src/overlay/05-theme-external.js', 'src/theme-engine/runtime/fx-batch.js', TEST]) copy(rel);
const file = resolve(DST, REL);
const orig = readFileSync(resolve(ROOT, REL), 'utf8');

/* 每条变异只改一个片段；锚点必须恰好命中一次，否则这条变异无效（不能拿没改到的变异当「被抓」）。 */
const once = (s, a) => { const n = s.split(a).length - 1; if (n !== 1) throw new Error('锚点命中 ' + n + ' 次（需恰好 1 次）：' + a.slice(0, 50)); };
const P2G_NAN = 'var pt = particles[i];\n  /* 非有限位置（NaN／Inf）：重置后本子步无贡献，位置原样保留（与 17 的 P2G 同口径）。 */\n  if (badFloat(pt.pos.x) || badFloat(pt.pos.y)) { particles[i] = resetPt(pt); return; }\n';
const MUTATIONS = [
  ['极分解读回转置', (s) => { const a = 'let ra = Rv[0][0]; let rb = Rv[0][1]; let rc = Rv[1][0]; let rd = Rv[1][1];'; once(s, a); return s.replace(a, 'let ra = Rv[0][0]; let rb = Rv[1][0]; let rc = Rv[0][1]; let rd = Rv[1][1];'); }],
  ['F 更新乘法序', (s) => { const a = 'var nF = F * g;'; once(s, a); return s.replace(a, 'var nF = g * F;'); }],
  ['删铲面扫掠碰撞', (s) => { const a = 'if (P.bladeX < 1e8) {'; once(s, a); return s.replace(a, 'if (P.bladeX < -1e9) {'); }],
  ['投回方向翻转', (s) => { const a = 'pt.pos.x = face + faceDir * 0.05;'; once(s, a); return s.replace(a, 'pt.pos.x = face - faceDir * 0.05;'); }],
  ['删偏应变上限', (s) => { const a = 'if (trF < 1.0) {'; once(s, a); return s.replace(a, 'if (trF < -1e9) {'); }],
  /* 速度上限是模板插进 WGSL 的常数：VMAX² 与 VMAX 两处一起改，等于只改这一个上限。 */
  ['速度上限 480→999', (s) => { if (!s.includes('${ZU_GPU_MPM_VMAX2.toFixed(1)}') || !s.includes('${ZU_GPU_MPM_VMAX.toFixed(1)}')) throw new Error('速度上限的锚点缺失'); return s.split('${ZU_GPU_MPM_VMAX2.toFixed(1)}').join('998001.0').split('${ZU_GPU_MPM_VMAX.toFixed(1)}').join('999.0'); }],
  ['p2g 退化 F 不重置（旧写法）', (s) => { const a = 'if (badFloat(J) || abs(J) < 1e-6) { particles[i] = resetPt(pt); return; }'; once(s, a); return s.replace(a, 'if (badFloat(J) || abs(J) < 1e-6) { return; }'); }],
  ['p2g 去掉 NaN 位置守卫', (s) => { once(s, P2G_NAN); return s.replace(P2G_NAN, 'var pt = particles[i];\n'); }],
];

/* 跳过不算通过、也不算被抓：没有 Chrome／WebGPU 时用例显式 SKIP，这批记录就不可信。 */
function run(label, text) {
  try {
    writeFileSync(file, text);
    const r = spawnSync('node', ['--test', TEST], { cwd: DST, encoding: 'utf8', timeout: 240000 });
    const out = (r.stdout || '') + (r.stderr || '');
    const skipped = /^\s*ℹ skipped [1-9]/m.test(out);
    const line = out.split('\n').find((l) => /AssertionError/.test(l)) || '';
    return { skipped, killed: r.status !== 0 && !skipped, message: r.status === 0 ? '通过' : skipped ? 'SKIP（不算）' : line.replace(/^\s*AssertionError \[ERR_ASSERTION\]:\s*/, '').trim().slice(0, 400) };
  } finally { writeFileSync(file, orig); }
}

let failed = false;
try {
  const base = run('未变异', orig);
  if (base.killed || base.skipped) { process.stdout.write('停止：未变异的基线没有通过（' + base.message.slice(0, 120) + '）。\n'); process.exit(1); }
  const mutations = [];
  for (const [name, fn] of MUTATIONS) {
    const r = run(name, fn(orig));
    mutations.push({ mutation: name, killed: r.killed, message: r.message });
    process.stdout.write((r.killed ? '被抓  ' : '存活（!!）  ') + name + (r.killed ? '' : '  ' + r.message.slice(0, 120)) + '\n');
    if (!r.killed) failed = true;
  }
  const record = {
    head, date: new Date().toISOString().slice(0, 19) + 'Z',
    note: '由 scripts/snowfx52_real_gpu_mutations.mjs 产出：每条变异只改 19-gpu-mpm.js 里一个 WGSL 片段（速度上限一条改的是模板插进 WGSL 的两个常数），其余不动；判红的是 ' + TEST + '（无头 Chrome＋真实 GPU）。变异只落在临时副本上，被测的 src 与 head 逐字节相同。',
    mutations,
  };
  writeFileSync(OUT, JSON.stringify(record, null, 1) + '\n');
  process.stdout.write('被抓 ' + mutations.filter((m) => m.killed).length + '／' + mutations.length + '；记录写入 ' + OUT + '（head ' + head.slice(0, 8) + '）\n');
} finally { rmSync(DST, { recursive: true, force: true }); }
process.exit(failed ? 1 : 0);
