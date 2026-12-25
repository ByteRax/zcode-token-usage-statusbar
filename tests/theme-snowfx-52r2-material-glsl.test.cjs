'use strict';
/* SnowFX 5.2 R2 · 升级后雪面着色器的真实编译守卫（浏览器用例；没有 Chrome 的机器显式跳过）。
 * 照 theme-snowfx-52-glsl-compile.test.cjs 的 Chrome 探测与临时 profile 写法：材质升级后的模板
 * （曲率 AO／新鲜断面／风纹／层 uniform）必须在真实 WebGL2 与 WebGL1 里编译并链接通过；
 * 同时验证 46-snow-material 缺席（旧夹具形态）时 41 的内建回退表产出的同构文本也能编译。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const pack = require('./helpers/theme-pack-load.cjs');

const chromeCandidates = [process.env.ZUSAGE_TEST_CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/chromium', '/usr/bin/google-chrome'].filter(Boolean);
const chrome = chromeCandidates.find((file) => { try { fs.accessSync(file, fs.constants.X_OK); return true; } catch (e) { return false; } });
const skipReason = !chrome ? 'Chromium/Chrome not available' : typeof WebSocket !== 'function' ? 'Node WebSocket not available' : false;

async function evalInChrome(expression) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'snowfx52r2-glsl-'));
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
    const running = proc.exitCode === null && !proc.signalCode;
    if (running) proc.kill('SIGKILL');
    if (running) await new Promise((resolve) => { const timer = setTimeout(resolve, 3000); proc.once('exit', () => { clearTimeout(timer); resolve(); }); });
    for (let i = 0; i < 3; i++) {
      try { fs.rmSync(temp, { recursive: true, force: true }); break; } catch (e) { await delay(200); }
    }
  }
}

test('升级后的雪面 GLSL 真实编译：ES 300 与 ES 100 两套（含 46 在场与缺席回退两种文本）在真实 WebGL 里编译链接通过',
  { skip: skipReason }, async () => {
    const withMat = pack.fragmentSource('39-snow-display') + pack.fragmentSource('41-scene-pile-mesh') + pack.fragmentSource('46-snow-material');
    const withoutMat = pack.fragmentSource('39-snow-display') + pack.fragmentSource('41-scene-pile-mesh');
    const expression = `(() => {
      const out = { results: {} };
      const validate = (tag, source, gl2) => {
        const w = new Function('gl2', 'gl1', source + '\\nreturn { v300: (g) => raxSnowValidateSnowGlsl(g, true), v100: (g) => raxSnowValidateSnowGlsl(g, false) };');
        const api = w(gl2, gl1);
        out.results[tag + ':es300'] = gl2 ? api.v300(gl2) : { skipped: 'no webgl2 in this headless Chrome' };
        out.results[tag + ':es100'] = api.v100(gl2 || gl1);
      };
      const c2 = document.createElement('canvas'); const gl2 = c2.getContext('webgl2');
      const c1 = document.createElement('canvas'); const gl1 = c1.getContext('webgl');
      if (!gl2 && !gl1) { out.results.skipped = 'no webgl contexts in this headless Chrome'; return out; }
      validate('with46', ${JSON.stringify(withMat)}, gl2);
      validate('fallback', ${JSON.stringify(withoutMat)}, gl2);
      return out;
    })()`;
    const out = await evalInChrome(expression);
    for (const [name, result] of Object.entries(out.results)) {
      if (result.skipped) continue;
      assert.equal(result.ok, true, name + ' 编译／链接必须通过：' + (result.error || ''));
    }
    assert.ok(Object.values(out.results).some((r) => r.ok === true), '没有可用的 WebGL 上下文：' + JSON.stringify(out));
    assert.ok(!out.results.skipped, '两种文本都要验过：' + JSON.stringify(out.results));
  });
