/* SnowFX 5.2 · 主题预览（手动工具，不进任何测试门禁）。
 *
 * 用实际构建出的主题包（scripts/theme_pkg.py build，不回填工作树）在独立临时 profile 的无头 Chrome 里
 * 真实挂载 SnowTale：真实 PixiJS（vendored 8.23.0）＋真实 fx 包＋真实 GLSL 雪堆材质，仿 ZCode 工作区 DOM。
 * 固定种子（Math.random 换成种子 LCG——包的 rng 取自 Math.random），按场景推进若干秒后截图。
 *
 * 层级声明：这是「Chromium 预览（真实主题包＋WebGL 后端）」，不是 ZCode Electron 真机，也不是隔离世界。
 * 只起独立进程，不读、不写、不连用户正在运行的 Chrome 或 ZCode。零 npm 依赖。
 *
 * 用法：node scripts/snowfx52_preview.mjs --out <目录> [--scene <名>[,<名>...]]
 *       [--baseline-root <仓库>]   （基线也出一套同场景同种子的截图，便于前后对比）
 * 场景定义见下方 SCENES；每个场景输出 <场景>-<标签>.png 与同名的 .json（种子、设置、层级、场景统计）。
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const here = resolve(fileURLToPath(import.meta.url), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback; };
const PY = process.env.ZUSAGE_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const CHROME = arg('--chrome', process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
if (!existsSync(CHROME)) { process.stdout.write('没有 Chrome，用 --chrome 指定：' + CHROME + '\n'); process.exit(2); }

/* 场景：宽屏深色为默认调试场景；每个场景给定视口、主题、设置覆盖与推进秒数。 */
const SCENES = {
  '01-fresh-dark-wide': { w: 1440, h: 900, dpr: 2, theme: 'dark', settings: {}, seconds: 2.0 },
  '02-snowfall-dark-wide': { w: 1440, h: 900, dpr: 2, theme: 'dark', settings: {}, seconds: 14.0 },
  '03-light-wide': { w: 1440, h: 900, dpr: 2, theme: 'light', settings: {}, seconds: 6.0 },
  '04-narrow-dark': { w: 760, h: 720, dpr: 2, theme: 'dark', settings: {}, seconds: 6.0 },
  '05-plow-dark-wide': { w: 1440, h: 900, dpr: 2, theme: 'dark', settings: { autoClear: true, sweepIntervalMin: 1 }, seconds: 9.0 },
  '06-dpr1-dark-wide': { w: 1440, h: 900, dpr: 1, theme: 'dark', settings: {}, seconds: 6.0 },
  /* 特写：只截窗口底部 260px（两侧雪丘与输入框下沿），看轮廓与材质 */
  '07-closeup-dark-wide': { w: 1440, h: 900, dpr: 2, theme: 'dark', settings: {}, seconds: 14.0, clip: [0, 640, 1440, 260] },
  '08-closeup-light-wide': { w: 1440, h: 900, dpr: 2, theme: 'light', settings: {}, seconds: 14.0, clip: [0, 640, 1440, 260] },
  /* 左丘放大（2×）：看材质分层、坡向光照与角色接触 */
  '09-left-dune-zoom': { w: 1440, h: 900, dpr: 2, theme: 'dark', settings: {}, seconds: 14.0, clip: [0, 760, 560, 140], clipScale: 2 },
  '10-left-dune-zoom-light': { w: 1440, h: 900, dpr: 2, theme: 'light', settings: {}, seconds: 14.0, clip: [0, 760, 560, 140], clipScale: 2 },
  /* 铲雪车与窄屏：浅色主题下推雪、卸雪时刻（斗里的雪倒到同侧丘脚）、浅色窄屏带铲车。
   * Canvas2D 回退后端不出图：在这个页面骨架里 eco 档与 --disable-webgl 两种方式在基线（0ec3d35a）上就挂载失败
   * （mount_failed／render_failed），属既有行为；Canvas2D 的绘制一致性由 Node 记录型上下文的测试覆盖（tests/theme-snowfx-52-gpu-layout、
   * theme-snowfx-41-render），不拿别的东西冒充回退路径的截图。 */
  '11-plow-light-wide': { w: 1440, h: 900, dpr: 2, theme: 'light', settings: { autoClear: true, sweepIntervalMin: 1 }, seconds: 9.0 },
  '12-plow-unload-dark-wide': { w: 1440, h: 900, dpr: 2, theme: 'dark', settings: { autoClear: true, sweepIntervalMin: 1 }, seconds: 9.0, clip: [0, 640, 1440, 260] },
  '13-narrow-light-plow': { w: 760, h: 720, dpr: 2, theme: 'light', settings: { autoClear: true, sweepIntervalMin: 1 }, seconds: 7.0 }
};
const wantScenes = (arg('--scene', '') || Object.keys(SCENES).join(',')).split(',').map((s) => s.trim()).filter(Boolean);
for (const s of wantScenes) if (!SCENES[s]) { process.stdout.write('未知场景：' + s + '\n'); process.exit(2); }
const SEED = Number(arg('--seed', '520252'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/* 临时目录用完即清。Chrome 被杀后它的子进程可能还在往 profile 里写：有界等它退出再删，删不动重试几次；
 * 仍删不掉就如实说一声，不把一次成功的截图变成异常（收口审查第三轮）。 */
async function cleanup(dir, proc) {
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    try { proc.kill('SIGKILL'); } catch (e) { }
    await new Promise((r) => { const timer = setTimeout(r, 3000); proc.once('exit', () => { clearTimeout(timer); r(); }); });
  }
  for (let i = 0; i < 3; i++) {
    try { rmSync(dir, { recursive: true, force: true }); return; } catch (e) { await sleep(200); }
  }
  process.stdout.write('  临时目录没删掉（可手动删）：' + dir + '\n');
}

/* 1. 构建（gzip 产物便于 Node 解压），不回填工作树。构建或取包途中抛错时，刚建的临时目录当场删。 */
function build(root) {
  const out = mkdtempSync(join(tmpdir(), 'snowfx52-dist-'));
  try {
    execFileSync(PY, ['-B', join(root, 'scripts', 'theme_pkg.py'), 'build', '--root', root, '--out', out, '--no-backfill', '--compression', 'gzip'], { stdio: ['ignore', 'ignore', 'pipe'] });
    const map = JSON.parse(readFileSync(join(out, 'build-map.json'), 'utf8'));
    const pick = (id) => {
      const entry = (map.packages || []).find((p) => p.id === id);
      if (!entry) throw new Error('构建产物缺包 ' + id);
      return gunzipSync(readFileSync(join(out, 'objects', entry.assetName))).toString('utf8');
    };
    return { outDir: out, pixi: pick('pixi'), fx: pick('fx'), schema: pick('snowtale.schema'), snowtale: pick('snowtale') };
  } catch (e) { try { rmSync(out, { recursive: true, force: true }); } catch (e2) { } throw e; }
}

/* 2. 仿 ZCode 工作区的页面：只带宿主读取器认得的骨架与真实主题色（取自安装版样式表的语义色）。 */
const THEME_CSS = `
:root { --color-background: #f8f8f8; --color-foreground: oklch(20.5% 0 0); --color-card: #fff; --color-border: #0d0d0d1a; }
html.dark { --color-background: #161616; --color-foreground: oklch(97% 0 0); --color-card: #2b2b2b; --color-border: #ffffff1a; }
html, body { margin: 0; height: 100%; background: var(--color-background); color: var(--color-foreground); font: 14px/1.5 -apple-system, sans-serif; }
#shell { position: fixed; inset: 0; display: flex; flex-direction: column; }
#frame { position: absolute; inset: 0; }
#timeline { position: absolute; left: 0; right: 0; top: 0; bottom: 0; overflow: hidden; }
.msg { margin: 28px auto; width: 46%; padding: 14px 18px; border-radius: 14px; background: var(--color-card); border: 1px solid var(--color-border); }
#dock { position: absolute; left: 0; right: 0; bottom: 28px; display: flex; justify-content: center; }
#card { width: 46%; min-width: 320px; height: 148px; border-radius: 32px; background: var(--color-card); border: 1px solid var(--color-border); box-shadow: 0 12px 40px #0003; }
#theme-layer { position: fixed; inset: 0; pointer-events: none; z-index: 5; }`;
const PAGE = (theme) => `<!doctype html><html class="${theme}"><head><meta charset="utf-8"><style>${THEME_CSS}</style></head><body>
<div data-root-workspace-surface="interactive" style="position:fixed;inset:0">
  <div data-workspace-shell="true" id="shell"><div data-workspace-conversation-frame="true" id="frame">
    <div data-v4-timeline-scroll="true" id="timeline">
      <div class="msg">帮我看看这段轮询逻辑为什么在高并发下会丢消息？</div>
      <div class="msg">先看队列的入队与出队是不是同一条线程在消费。</div>
      <div data-v4-composer-dock-content="true" id="dock"><div class="chat-composer-input-surface" id="card" data-composer-layout="standard"></div></div>
    </div></div></div></div>
<div id="theme-layer" data-zu-theme-instance="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"></div></body></html>`;

/* 3. 页面脚本：按主进程引导头的次序装包、激活、挂载。固定种子＝Math.random 换成 LCG。 */
function pageScript(built, settings, seconds, seed, runtime) {
  const ids = { pixi: 'pixi@' + built.pixi.match(/raxbox-theme-pkg pixi@([\d.]+)/)[1], fx: 'fx@' + built.fx.match(/raxbox-theme-pkg fx@([\d.]+)/)[1],
    schema: 'snowtale.schema@' + built.schema.match(/raxbox-theme-pkg snowtale\.schema@([\d.]+)/)[1] };
  return `(async () => {
  let s = ${seed} >>> 0;
  Math.random = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | 0; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const evalPkg = (text) => new Function('return (' + text + ');')();
  const PIXI = {}; evalPkg(${JSON.stringify(built.pixi)})(() => { throw new Error('pixi has no deps'); }, PIXI);
  const FX = {}; const SCHEMA = {}; const PKG = {};
  const require = (id) => {
    if (id === ${JSON.stringify(ids.pixi)}) return Object.freeze(PIXI);
    if (id === ${JSON.stringify(ids.fx)}) return Object.freeze(FX);
    if (id === ${JSON.stringify(ids.schema)}) return Object.freeze(SCHEMA);
    throw new Error(' undeclared dependency: ' + id);
  };
  evalPkg(${JSON.stringify(built.fx)})(require, FX);
  evalPkg(${JSON.stringify(built.schema)})(require, SCHEMA);
  evalPkg(${JSON.stringify(built.snowtale)})(require, PKG);
  const tokens = { scene: {}, color: {} };
  for (const sheet of document.styleSheets) { try { for (const rule of sheet.cssRules) { if (!rule.selectorText) continue; for (const prop of rule.style) if (prop.startsWith('--color-')) { const key = prop.slice(8); const bucket = /background|foreground|card|border/.test(key) ? 'color' : 'scene'; (tokens[bucket] = tokens[bucket] || {})[key] = rule.style.getPropertyValue(prop).trim(); } } } catch (e) { } }
  const instance = 'a'.repeat(32), nonce = 'b'.repeat(32);
  const handle = PKG.pkg.activate({ instance, nonce, themeId: 'snowtale', version: PKG.pkg.version, lockDigest: 'c'.repeat(64), lang: 'zh', tokens, post: (m) => { (window.__posts = window.__posts || []).push(String(m.type) + (m.phase ? ':' + m.phase : '') + (m.code ? ':' + m.code : '')); } });
  handle.handle({ __raxTheme: nonce, dir: 'host', instance, type: 'mount', mode: 'live', generation: 1, layer: 'a'.repeat(32),   // 图层按 32 位十六进制实例 id 查回（byRef）
    settings: Object.assign({}, SCHEMA.schema.defaults, ${JSON.stringify(settings)}), runtime: ${JSON.stringify(runtime || { quality: 'adaptive' })}, env: { busy: false, mobile: false, panelOpen: false } });
  const t0 = performance.now(), trace = [];
  await new Promise((done) => { let last = 0; const tick = (now) => {
    if (now - last > 500) { last = now; const d = window.__raxThemeDiag ? window.__raxThemeDiag() : null; trace.push([Math.round(now - t0), d && d.phase, d && d.scene, d && d.sceneReason, d && d.instances, (window.__posts || []).length, document.querySelectorAll('canvas').length]); }
    if (now - t0 >= ${seconds * 1000}) done(); else requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
  /* 诊断钩子是 defineProperty 的 getter（不是函数）：直接读属性即取值。 */
  const stats = window.__raxSceneStats || null;
  /* 几何摘要：每个面的真实高度场（物理层数字，不靠看图猜）——峰高、峰位、容量、每 12 列一个采样。 */
  let surfaces = null, snowViewport = null;
  try {
    const g = window.__raxGeometrySnapshot || null;
    snowViewport = g && g.snowViewport ? g.snowViewport : null;
    surfaces = g && g.surfaces ? g.surfaces.map((sf) => {
      const hs = sf.heights || [], cps = sf.capProfile || [], step = Math.max(1, Math.floor(hs.length / 60));
      let maxH = 0, argmax = -1, capMax = 0; for (let i = 0; i < hs.length; i++) { if (hs[i] > maxH) { maxH = hs[i]; argmax = i; } if (cps[i] > capMax) capMax = cps[i]; }
      const w = sf.rect.width / Math.max(1, hs.length);
      return { id: sf.id, role: sf.role, rect: sf.rect, cols: hs.length, maxH: +maxH.toFixed(2), peakAtX: +(sf.rect.x + (argmax + 0.5) * w).toFixed(1), capMax: +capMax.toFixed(2), occluders: sf.occluders.length,
        sample: hs.filter((_, i) => i % step === 0).map((v) => +v.toFixed(1)) };
    }) : null;
  } catch (e) { surfaces = { error: String(e) }; }
  return { version: PKG.pkg.version, posts: window.__posts || [], trace, snowViewport, webgl: !!document.createElement('canvas').getContext('webgl2'), visibility: document.visibilityState, focus: document.hasFocus(),
    stats: stats && JSON.parse(JSON.stringify(stats, (k, v) => typeof v === 'function' ? undefined : v)), surfaces };
})()`;
}

/* 任何一步抛错（端口没开、页面异常、连接断开）都走 finally：Chrome 被杀、profile 被删。 */
async function shoot(label, built, sceneName, scene, outDir, seed) {
  const profile = mkdtempSync(join(tmpdir(), 'snowfx52-profile-'));
  let proc = null;
  try {
    const html = join(profile, 'page.html');
    writeFileSync(html, PAGE(scene.theme));
    proc = spawn(CHROME, ['--headless=new', `--user-data-dir=${join(profile, 'p')}`, '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
      '--hide-scrollbars', '--mute-audio', '--window-size=' + scene.w + ',' + scene.h, 'about:blank'], { stdio: 'ignore' });
    let port = null;
    for (let i = 0; i < 200 && !port; i++) { try { port = readFileSync(join(profile, 'p', 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch (e) { await sleep(100); } }
    if (!port) throw new Error('Chrome 没有打开调试端口');
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const page = targets.find((t) => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    let seq = 0; const pending = new Map(); const logs = [];
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      if (m.method === 'Log.entryAdded') logs.push(m.params.entry.level + ': ' + m.params.entry.text); };
    const send = (method, params = {}) => new Promise((r) => { const i = ++seq; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
    await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: scene.w, height: scene.h, deviceScaleFactor: scene.dpr, mobile: false });
    await send('Page.navigate', { url: 'file://' + html });
    await sleep(400);
    const reply = await send('Runtime.evaluate', { expression: pageScript(built, scene.settings, scene.seconds, seed, scene.runtime), awaitPromise: true, returnByValue: true });
    let meta = { label, scene: sceneName, seed, layer: scene.layer || 'chromium-preview-real-pack-webgl', viewport: [scene.w, scene.h], dpr: scene.dpr, theme: scene.theme, settings: scene.settings, runtime: scene.runtime || { quality: 'adaptive' }, seconds: scene.seconds };
    if (reply.result && reply.result.exceptionDetails) meta.error = JSON.stringify(reply.result.exceptionDetails).slice(0, 800);
    else meta.result = reply.result.result.value;
    const shot = await send('Page.captureScreenshot', scene.clip ? { format: 'png', clip: { x: scene.clip[0], y: scene.clip[1], width: scene.clip[2], height: scene.clip[3], scale: scene.clipScale || 1 } } : { format: 'png' });
    const file = join(outDir, sceneName + '-' + label + '.png');
    writeFileSync(file, Buffer.from(shot.result.data, 'base64'));
    meta.logs = logs.slice(-8);
    writeFileSync(file.replace(/\.png$/, '.json'), JSON.stringify(meta, null, 2));
    ws.close();
    return meta;
  } finally { await cleanup(profile, proc); }
}

let failed = false;
const outDir = resolve(arg('--out', 'evidence/snowfx52/preview'));
mkdirSync(outDir, { recursive: true });
const targets = [{ label: arg('--label', 'snowfx52'), root: resolve(here, '..') }];
const baseline = arg('--baseline-root', null);
if (baseline) targets.unshift({ label: 'baseline', root: resolve(baseline) });
for (const t of targets) {
  const built = build(t.root);
  try {
  for (const name of wantScenes) {
    const meta = await shoot(t.label, built, name, SCENES[name], outDir, SEED);
    /* 雪堆必须走 GLSL 网格：着色器编译失败是静默回退到纯色带的（Graphics），截图看着像幕布却不报错。 */
    const pileMode = meta.result && meta.result.stats ? meta.result.stats.pileMode : null;
    const glslOk = pileMode === 'mesh-glsl';
    process.stdout.write((meta.error || !glslOk ? '失败  ' : '完成  ') + name + '-' + t.label + (meta.error ? '  ' + meta.error : !glslOk ? '  雪堆没走 GLSL 网格：pileMode=' + pileMode : '  版本 ' + meta.result.version + '  ' + pileMode + '  ' + meta.result.posts.filter((p) => /^status|fault/.test(p)).join(',')) + '\n');
    if (!glslOk && !meta.error) failed = true;
  }
  } finally { await cleanup(built.outDir, null); }   /* 临时构建产物用完即清 */
}
process.stdout.write('截图写入 ' + outDir + '\n层级：Chromium 预览（实际构建的主题包＋真实 PixiJS WebGL）；不是 ZCode Electron 真机。\n');
process.exit(failed ? 1 : 0);
