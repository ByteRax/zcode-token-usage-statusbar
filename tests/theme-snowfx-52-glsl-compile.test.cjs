'use strict';
/* SnowFX 5.2 · 雪堆着色器的真实编译守卫（浏览器用例；没有 Chrome 的机器显式跳过）。
 *
 * 教训（本轮实证）：改 41 的片元着色器时漏了一个变量声明，GLSL 编译失败——生产代码对此是静默回退到
 * Graphics 纯色带的（pileMode＝graphics-fallback），截图看着「像一张白幕」却不报任何错，Node 侧的文本守卫
 * （theme-snowfx-shape／41-render 的正则）全部绿。这里用生产自己的预编译函数 raxSnowValidateSnowGlsl
 * 在真实 WebGL2／WebGL1 里把两套 GLSL 真编译、真链接；回退路径从此不可能被当成成功交付。
 * 起的是独立临时 profile 的无头 Chrome，不碰用户正在运行的 Chrome／ZCode。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const pack = require('./helpers/theme-pack-load.cjs');

const chromeCandidates = [process.env.ZUSAGE_TEST_CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/chromium', '/usr/bin/google-chrome',
  /* Windows（与 tests/helpers/pill-theme-fixture.cjs 同一份候选）：此前只列 macOS／Linux，Windows 上本用例恒 SKIP，
   * 雪堆 GLSL 在 Windows 的 WebGL（ANGLE）里从未被真编译过（每日巡检 2026-12-24）。 */
  process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe'),
  process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Google/Chrome/Application/chrome.exe')].filter(Boolean);
const chrome = chromeCandidates.find((file) => { try { fs.accessSync(file, fs.constants.X_OK); return true; } catch (e) { return false; } });
const skipReason = !chrome ? 'Chromium/Chrome not available' : typeof WebSocket !== 'function' ? 'Node WebSocket not available' : false;

async function evalInChrome(expression) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'snowfx52-glsl-'));
  const fixture = path.join(temp, 'fixture.html');
  fs.writeFileSync(fixture, '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
  const args = ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update',
    '--disable-extensions', '--disable-sync', '--no-proxy-server', '--use-mock-keychain', '--password-store=basic',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--user-data-dir=' + path.join(temp, 'profile'), pathToFileURL(fixture).href];
  if (process.platform === 'linux') args.push('--no-sandbox', '--disable-dev-shm-usage');
  const proc = spawn(chrome, args, { stdio: 'ignore' });
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    let port = null;
    for (let i = 0; i < 200 && !port; i++) { try { port = fs.readFileSync(path.join(temp, 'profile', 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch (e) { await delay(100); } }
    if (!port) throw new Error('isolated Chrome did not start');
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const page = targets.find((t) => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP timed out')), 30000);
      ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) { clearTimeout(timer); resolve(m); } };
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    });
    ws.close();
    if (reply.result && reply.result.exceptionDetails) throw new Error('page exception: ' + JSON.stringify(reply.result.exceptionDetails.exception || reply.result.exceptionDetails.text));
    return reply.result.result.value;
  } finally {
    /* 用完即清：Chrome 被杀后它的子进程可能还在写 profile，有界等它退出再删、删不动重试几次；删不掉也不让用例变红。
     * （收口审查第三轮追查：这条用例此前只杀进程、从不删临时目录，每跑一次留一份 profile。） */
    const running = proc.exitCode === null && !proc.signalCode;
    if (running) proc.kill('SIGKILL');
    if (running) await new Promise((resolve) => { const timer = setTimeout(resolve, 3000); proc.once('exit', () => { clearTimeout(timer); resolve(); }); });   // 输给 exit 的定时器要清掉，否则把测试进程多拖 3 秒
    for (let i = 0; i < 3; i++) {
      try { fs.rmSync(temp, { recursive: true, force: true }); break; } catch (e) { await delay(200); }
    }
  }
}

test('雪堆 GLSL 真实编译：ES 300 与 ES 100 两套都在真实 WebGL 里编译并链接通过（否则生产会静默回退成纯色带）',
  { skip: skipReason }, async () => {
    const source = pack.fragmentSource('39-snow-display') + pack.fragmentSource('41-scene-pile-mesh');
    const expression = `(() => {
      ${source}
      const out = { renderer: null, results: {} };
      const c2 = document.createElement('canvas'); const gl2 = c2.getContext('webgl2');
      if (!gl2) { out.results.es300 = { skipped: 'no webgl2 in this headless Chrome' }; }
      else {
        out.renderer = String(gl2.getParameter(gl2.RENDERER));
        const ext = gl2.getExtension('WEBGL_debug_renderer_info');
        if (ext) out.unmasked = String(gl2.getParameter(ext.UNMASKED_RENDERER_WEBGL));
        out.results.es300 = raxSnowValidateSnowGlsl(gl2, true);
      }
      const c1 = document.createElement('canvas'); const gl1 = c1.getContext('webgl');
      if (!gl1) out.results.es100 = { skipped: 'no webgl1 in this headless Chrome' };
      else out.results.es100 = raxSnowValidateSnowGlsl(gl1, false);
      return out;
    })()`;
    const out = await evalInChrome(expression);
    assert.ok(out.results.es300 || out.results.es100, '至少有一套 GLSL 在真实 GL 里验过：' + JSON.stringify(out));
    for (const [name, result] of Object.entries(out.results)) {
      if (result.skipped) continue;
      assert.equal(result.ok, true, name + ' 编译／链接必须通过（renderer=' + out.unmasked + '）：' + (result.error || ''));
    }
    /* 两套都没被真实验到＝这条守卫在这台机器上没生效，不算通过。 */
    assert.ok(Object.values(out.results).some((r) => r.ok === true), '没有可用的 WebGL 上下文：' + JSON.stringify(out));
  });
