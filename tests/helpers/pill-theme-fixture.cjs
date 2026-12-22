/* tests/overlay-pill-theme*.test.cjs 共用的隔离浏览器夹具与页面侧探针。
 * 从 tests/overlay-pill-theme.test.cjs 拆出：那个文件曾是全量里最慢的单个文件（约 198 秒、7 个顶层用例在
 * 一个进程里串行），按用例拆成多个文件后 node --test 才能把它们并行跑。这里只有夹具与纯函数探针，
 * 不含用例；夹具代码与各用例正文逐字未变。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');


/* Full renderer script in a real, isolated browser document. There is no Electron,
 * database, host profile, network service, or source-code instrumentation here.
 * On machines without Chromium or Node's WebSocket this suite explicitly skips. */
const chromeCandidates = [
  process.env.ZUSAGE_TEST_CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
  process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe'),
  process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Google/Chrome/Application/chrome.exe'),
].filter(Boolean);
const chrome = chromeCandidates.find(file => {
  try { fs.accessSync(file, fs.constants.X_OK); return true; } catch { return false; }
});
const skipReason = !chrome ? 'Chromium/Chrome not available' : typeof WebSocket !== 'function' ? 'Node WebSocket not available' : false;
const overlay = fs.readFileSync(path.join(__dirname, '..', '..', 'overlay.js'), 'utf8');
const turnStats = fs.readFileSync(path.join(__dirname, '..', '..', 'turn-stats.js'), 'utf8');   // 统计内核（线上注入序：先于 overlay.js）
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/* ---------- 探针子树的文本度量桩化（确定性 DOM 度量）的单一源码 ----------
 * 三轮 CI 实证（run 47631044419/47634723060）：「数值不裁尾」的布局判定依赖真实字体前进距——linux 回退字体
 * 偏宽、windows DirectWrite 雅黑偏窄、缺中文字体时 CJK 按 .notdef tofu 宽渲染，任何「绝对像素 + 补偿」方案
 * 都被测试机字体牵着走（第二轮的逐项补偿在 windows 上仍差最后 1~2px）。终极方案=测量桩化：探针/liveGeo
 * 执行期间对速度格子树 patch Element.prototype.getBoundingClientRect 与 Range.getBoundingClientRect——
 * 文本盒（.zu-sp-label/.zu-sp-val/.zu-sp-unit）与精简 chip（.zu-tsb）的宽度按确定性前进距表（ZU_FIT_ADV：
 * 数字 556、点/冒号/空格/斜杠 278、k/s 500、d/h 556、CJK 恒 1em、其余拉丁 600）求和：label 的桩盒模拟
 * flex 收缩（min(自然桩宽, 数值/单位让位后的可用宽)）、chip 盒 = min(档位上限, 桩内容 + 水平 padding)、
 * left 按可见兄弟桩链排列，top/height 用原生。子树外的元素与子树内的 CSS/SVG 值（格宽 6.6em、icon、gap、
 * padding）仍读原生——四平台的探针读数逐字节一致，守卫=「桩化度量下的布局逻辑」确定性断言：溢出判定/
 * 邻格不动/tier 让位语义全保留，产品 CSS 回归照红。桩只在探针执行窗口生效（给子树根打 data-zu-fit-stub
 * 标 + patch 原型，finally 还原），不污染其他测试的 DOM 度量。zuCanonPx 是纯函数（Node 侧可直测锁表）；
 * 探针/liveGeo 函数体引用桩化宿主作自由变量，经 inFitEnv 注入同一份源码进页面执行——单一源码，页面与
 * Node 永不漂移。 */
const ZU_FIT_ADV = { '.': 278, ':': 278, ' ': 278, '/': 278, k: 500, s: 500, t: 278, d: 556, h: 556,
  0: 556, 1: 556, 2: 556, 3: 556, 4: 556, 5: 556, 6: 556, 7: 556, 8: 556, 9: 556 };
const zuCanonPx = (text, fs) => [...String(text)].reduce((w, ch) => {
  const c = ch.codePointAt(0);
  return w + (c >= 0x2e80 ? 1000 : ZU_FIT_ADV[ch] !== undefined ? ZU_FIT_ADV[ch] : 600) * fs / 1000;
}, 0);
/* 桩化宿主（页面侧执行；Node 侧仅作为源码载体）：begin(*roots) 打标+patch 原型，end(*roots) 去标+还原 */
function zuFitStubHost() {
  const nativeRect = Element.prototype.getBoundingClientRect;
  const nativeRange = Range.prototype.getBoundingClientRect;
  const MARK = 'data-zu-fit-stub';
  const inRoot = el => !!(el && el.closest && el.closest('[' + MARK + ']'));
  const visible = el => getComputedStyle(el).display !== 'none';
  const fsOf = el => parseFloat(getComputedStyle(el).fontSize) || 13;
  const gapOf = live => parseFloat(getComputedStyle(live).columnGap || getComputedStyle(live).gap) || 0;
  const stubSpanRect = el => {
    const native = nativeRect.call(el);
    if (!visible(el)) return new DOMRect(0, 0, 0, 0);   // 与原生一致：display:none 的盒子是全零矩形
    const fs = fsOf(el);
    const live = el.parentElement && el.parentElement.classList.contains('zu-live') ? el.parentElement : null;
    if (!live) return new DOMRect(native.left, native.top, zuCanonPx(el.textContent, fs), native.height);   // 不在 .zu-live 链内：只桩宽
    const liveRect = nativeRect.call(live), gap = gapOf(live);
    /* 桩链两遍算：先求每个可见项的自然桩宽，label（flex:0 1 auto）收缩到「其余项 + 全部间隙」让位后的
     * 可用宽（数值/单位 flex:0 0 auto 不收缩），再按收缩后的盒宽排出 left——链自洽，收缩面的桩 left 与
     * 真实 flex 布局同语义（前序兄弟若用自然宽，长标签面会把数值推出格、桩余量误负） */
    const items = [], widths = [];
    for (const sib of live.children) {
      if (!visible(sib)) continue;
      items.push(sib); widths.push(zuCanonPx(sib.textContent, fs));
    }
    const total = widths.reduce((a, w) => a + w, 0) + Math.max(0, items.length - 1) * gap;
    const li = items.findIndex(sib => sib.classList.contains('zu-sp-label'));
    if (li >= 0) widths[li] = Math.min(widths[li], Math.max(liveRect.width - (total - widths[li]), 0));
    let x = liveRect.left;
    let found = new DOMRect(0, 0, 0, 0);
    items.forEach((sib, i) => {
      if (sib === el) found = new DOMRect(x, native.top, widths[i], native.height);
      x += widths[i] + gap;
    });
    return found;
  };
  const chipRect = el => {
    const native = nativeRect.call(el);
    const live = el.querySelector('.zu-live');
    if (!live) return native;
    const fs = fsOf(el), gap = gapOf(live);
    let chain = 0, n = 0;
    for (const sib of live.children) {
      if (!visible(sib)) continue;
      chain += zuCanonPx(sib.textContent, fs); n++;
    }
    chain += Math.max(0, n - 1) * gap;
    const cs = getComputedStyle(el);
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const capEm = el.classList.contains('zu-speed-tight') ? 6.6 : el.classList.contains('zu-speed-mid') ? 9.7 : 12.4;   // 与 06 分片三档上限同源
    return new DOMRect(native.left, native.top, Math.min(capEm * fs, chain + padX), native.height);
  };
  const rectFor = el => {
    if (!inRoot(el) || !el.classList) return null;
    if (el.classList.contains('zu-sp-label') || el.classList.contains('zu-sp-val') || el.classList.contains('zu-sp-unit')) return stubSpanRect(el);
    if (el.classList.contains('zu-tsb')) return chipRect(el);
    return null;   // cell/live/icon/邻格等：CSS em/SVG/像素确定，读原生
  };
  const installed = { on: false };
  return {
    begin() {
      for (const r of arguments) if (r) r.setAttribute(MARK, '1');
      if (installed.on) return;
      installed.on = true;
      Element.prototype.getBoundingClientRect = function() { const s = rectFor(this); return s || nativeRect.call(this); };
      Range.prototype.getBoundingClientRect = function() {
        const node = this.commonAncestorContainer;
        const el = node && (node.nodeType === 1 ? node : node.parentElement);
        const s = rectFor(el);
        if (s) return s;
        if (el && inRoot(el)) {   // 子树内非文本盒的 Range（如 .zu-live 全链）：桩自然宽（不收缩——Range 语义=自然几何）
          const native = nativeRange.call(this);
          let w;
          if (el.classList.contains('zu-live')) {
            let chain = 0, n = 0; const gap = gapOf(el);
            for (const sib of el.children) { if (!visible(sib)) continue; chain += zuCanonPx(sib.textContent, fsOf(el)); n++; }
            w = chain + Math.max(0, n - 1) * gap;
          } else w = zuCanonPx(el.textContent, fsOf(el));
          return new DOMRect(native.left, native.top, w, native.height);
        }
        return nativeRange.call(this);
      };
    },
    end() {
      for (const r of arguments) if (r) r.removeAttribute(MARK);
      if (!installed.on) return;
      installed.on = false;
      Element.prototype.getBoundingClientRect = nativeRect;
      Range.prototype.getBoundingClientRect = nativeRange;
    },
  };
}
const ZU_FIT_PRELUDE = 'const ZU_FIT_ADV=' + JSON.stringify(ZU_FIT_ADV) + ';const zuCanonPx=' + zuCanonPx.toString() + ';const zuFitStubHost=' + zuFitStubHost.toString() + ';';
/* 页面侧自包含执行形式：包一层 IIFE 给探针/liveGeo 提供 zuCanonPx/zuFitStubHost 自由变量 */
const inFitEnv = fn => '(() => { ' + ZU_FIT_PRELUDE + ' return (' + fn.toString() + ')(); })()';

function getJson(port, url) {
  return new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: url }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(text)); } catch (err) { reject(err); }
      });
    }).on('error', reject);
  });
}

/* CDP 传输层：一次调用只在收到同 id 的回包时结算。socket 断开、出错或超时必须把在途调用全部拒收——
 * 否则任何一次不回包（Chrome 渲染进程卡死或被杀、页面侧 Promise 永不落定）都会让等它的 await 永远
 * 悬着：node:test 的 timeout 只把用例记失败，不会中止在途的 await，整个测试进程就挂在「已标红但不退出」
 * （实证：Chrome 退出后 15 秒，未改动的传输层里那条调用仍不结算）。
 * 单次调用的上限远高于页面侧任何有界等待（最长 20s），只兜「对端不再回话」。 */
const CDP_CALL_TIMEOUT_MS = 120000;
function createCdpTransport(socket, opts = {}) {
  const timeoutMs = opts.timeoutMs === undefined ? CDP_CALL_TIMEOUT_MS : opts.timeoutMs;
  const setTimer = opts.setTimeout || setTimeout;
  const clearTimer = opts.clearTimeout || clearTimeout;
  let id = 0;
  const pending = new Map();
  function rejectAll(message) {
    for (const entry of pending.values()) {
      clearTimer(entry.timer);
      entry.reject(new Error(message));
    }
    pending.clear();
  }
  socket.addEventListener('message', event => {
    const msg = JSON.parse(String(event.data));
    if (!msg.id || !pending.has(msg.id)) return;
    const { resolve, reject, timer } = pending.get(msg.id);
    pending.delete(msg.id);
    clearTimer(timer);
    if (msg.error) reject(new Error(msg.error.message));
    else resolve(msg.result);
  });
  socket.addEventListener('close', () => rejectAll('CDP socket closed'));
  socket.addEventListener('error', () => rejectAll('CDP socket error'));
  function call(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const next = ++id;
      const timer = setTimer(() => {
        pending.delete(next);
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms without a reply`));
      }, timeoutMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
      pending.set(next, { resolve, reject, timer });
      const msg = sessionId ? { id: next, method, params, sessionId } : { id: next, method, params };
      try { socket.send(JSON.stringify(msg)); }
      catch (e) { pending.delete(next); clearTimer(timer); reject(e); }
    });
  }
  return { call, pendingSize: () => pending.size };
}

async function startBrowser(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-pill-test-'));
  const profile = path.join(temp, 'profile');
  const fixture = path.join(temp, 'fixture.html');
  fs.writeFileSync(fixture, '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
  const args = [
    '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-extensions',
    '--disable-sync', '--disable-features=OptimizationHints,MediaRouter', '--no-proxy-server',
    '--use-mock-keychain', '--password-store=basic',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, pathToFileURL(fixture).href,
  ];
  // Linux runner 的沙箱限制（无 SUID 助手/受限 userns）会让 Chrome 起不来或调试口迟迟不开
  // （ubuntu-latest 实证整批夹具「isolated Chrome did not start」）；旗标只降沙箱隔离、
  // 不改变被测语义——夹具本就以 --user-data-dir 隔离宿主环境。
  // （与 main #662 的修法一致：按平台门控，macOS/Windows 不带这两个旗标。）
  if (process.platform === "linux") args.push("--no-sandbox", "--disable-dev-shm-usage");
  // Windows 上不覆写 HOME / USERPROFILE：Chrome 的「远程调试需要非默认数据目录」检查在
  // 被改写的用户目录下会把这里显式给出的 --user-data-dir 判成默认目录，直接拒开调试口
  // （读不到 DevToolsActivePort，整个文件在 Windows 上恒以「isolated Chrome did not start」
  // 失败——真实浏览器几何锁因此在 Windows 上零覆盖）。隔离由 --user-data-dir 与下面几个
  // 目录变量保证。
  const isolatedEnv = {
    ...process.env, TMPDIR: temp,
    XDG_CONFIG_HOME: path.join(temp, 'config'), XDG_CACHE_HOME: path.join(temp, 'cache'),
    APPDATA: path.join(temp, 'roaming'), LOCALAPPDATA: path.join(temp, 'local'),
  };
  if (process.platform !== 'win32') Object.assign(isolatedEnv, { HOME: temp, USERPROFILE: temp });
  const proc = spawn(chrome, args, { stdio: 'ignore', env: isolatedEnv });
  let spawnError;
  proc.on('error', err => { spawnError = err; });
  let socket;
  t.after(async () => {
    if (socket && socket.readyState < 2) socket.close();
    if (proc.exitCode === null && !proc.signalCode) {
      const exited = new Promise(resolve => proc.once('exit', resolve));
      proc.kill();
      await Promise.race([exited, delay(2000)]);
      if (proc.exitCode === null && !proc.signalCode) {
        proc.kill('SIGKILL');
        await Promise.race([exited, delay(2000)]);
      }
      if (process.platform === 'win32') await delay(500);
    }
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
  });
  const portFile = path.join(profile, 'DevToolsActivePort');
  let port;
  /* 首启冷启动在 2 核共享 runner 上实测可超 9s（macos-x64 首个夹具 9.2s 才开、其余 5s 内）：
   * 预算 5s 边际超时造成「部分平台部分夹具红」，放宽到 30s（600×50ms）。 */
  for (let i = 0; i < 600; i++) {
    if (spawnError) throw spawnError;
    if (proc.exitCode !== null) throw new Error('Chrome exited before opening its debugging port');
    try { port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]); } catch {}
    if (port) break;
    await delay(50);
  }
  assert.ok(port, 'isolated Chrome did not start');
  let target;
  for (let i = 0; i < 100; i++) {
    try { target = (await getJson(port, '/json/list')).find(x => x.type === 'page'); } catch {}
    if (target) break;
    await delay(50);
  }
  assert.ok(target && target.webSocketDebuggerUrl, 'fixture page not found');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const transport = createCdpTransport(socket);
  const call = transport.call;
  async function evaluate(expression) {
    const out = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text);
    return out.result.value;
  }
  async function waitFor(expression, message, budget = 160) {
    /* v177：默认 5s→8s——冷启动+负载下 bars 挂载偶发超 5s（双向 flake 实测）；
     * 个别慢等待可传更大 budget。 */
    for (let i = 0; i < budget; i++) {
      if (await evaluate(expression)) return;
      await delay(50);
    }
    assert.fail(message || 'timed out waiting for ' + expression);
  }
  await call('Page.enable');
  await call('Runtime.enable');
  await call('Network.enable');
  await call('Network.setBlockedURLs', { urls: ['http://*', 'https://*'] });
  // Chrome 159 headless 未开焦点仿真时，Escape 会隐藏页面停掉 rAF，且 dispatchMouseEvent 会卡满 5.1s（与 market-browser-session / quota-browser-pool 同口径）
  await call('Emulation.setFocusEmulationEnabled', { enabled: true });
  await waitFor('document.readyState === "complete" && location.protocol === "file:"', 'initial fixture page did not load');
  return { call, evaluate, waitFor, url: pathToFileURL(fixture).href, port };
}

const fixtureHtml = `
<style>
  /* 配色取自安装版 app.asar 的 zai-light/zai-dark 构建令牌与 highspeed-activation.css：
     浅卡 #ffffff + rgba(13,13,13,.1) 边、深卡 #2b2b2b + rgba(255,255,255,.1)、圆角 16px（rounded-2xl）、
     Highspeed 稳定态紫边 #6041ff、深色 surface #151515；聚焦只变边框透明度（0.1→0.15），与宿主一致。
     各状态保持可区分，供断言药丸样式跟随。 */
  html, body { margin: 0; height: 100%; background: #f8f8f8 }
  .pane { position: absolute; top: 500px; width: 440px }
  #pane-a { left: 50px } #pane-b { left: 700px }
  .card, .highspeed-composer-surface { box-sizing: border-box; border: 1px solid rgba(13, 13, 13, 0.1); border-radius: 16px; background: #ffffff; }
  .card { display: flex; flex-direction: column; padding: 8px }
  .card:focus-within { border-color: rgba(13, 13, 13, 0.15) }
  html.dark .card { background: #2b2b2b; border-color: rgba(255, 255, 255, 0.1) }
  html.dark .card:focus-within { border-color: rgba(255, 255, 255, 0.15) }
  .highspeed-composer-surface { position: relative; background: #ffffff; border-color: transparent }
  /* Unequal insets make the outer surface's center and bottom differ from the inner card. */
  #switch-surface.highspeed-composer-surface { padding: 7px 50px 14px 10px }
  .highspeed-composer-surface .card { background: transparent; border-color: transparent }
  html.dark .highspeed-composer-surface { background: #151515 }
  html.dark .highspeed-composer-surface:focus-within { border-color: rgba(255, 255, 255, 0.15) }
  .highspeed-composer-surface:has([data-phase="stable"]) { border-color: #6041ff !important }
  .highspeed-composer-surface:focus-within { border-color: rgba(13, 13, 13, 0.15) }
  .highspeed-composer-surface:focus-within:has([data-phase="stable"]) { border-color: #6041ff !important }
  .phase-marker { position: absolute; width: 0; height: 0 }
  textarea { box-sizing: border-box; width: 100%; height: 58px; resize: none }
  .group\\/toolbar { display: flex; height: 30px; align-items: center; justify-content: end }
</style>
<div id="pane-a" class="pane" data-pane-id="a" data-session-id="sid_a">
  <div id="card-a" class="card"><textarea aria-label="Composer A"></textarea><div class="group/toolbar"><span><button data-testid="chat-context-usage-trigger" aria-label="上下文总量 200,000"><svg><circle></circle><circle></circle></svg></button></span></div></div>
</div>
<div id="pane-b" class="pane" data-pane-id="b" data-session-id="sid_b">
  <div id="highspeed" class="highspeed-composer-surface" data-highspeed-composer="true"><i class="phase-marker" data-phase="starting"></i><div id="card-b" class="card"><textarea aria-label="Composer B"></textarea><div class="group/toolbar"><span><button data-testid="chat-context-usage-trigger" aria-label="上下文总量 200,000"><svg><circle></circle><circle></circle></svg></button></span></div></div></div>
</div>`;

const payload = {
  remote_evidence: false, not_local: [], today: { total: 582500, input: 500000, output: 82500, requests: 9 },
  recent: ['a', 'b'].map(id => ({
    sid: 'sid_' + id, workspace_identity: '', total: 582500, input: 500000, output: 82500,
    cache_read: 250000, requests: 9, turns: 3, ctx: 63400, context_window: 200000, last_at: 1,
    last_turn: { total: 125000, input: 100000, output: 25000, cache_read: 50000, requests: 3, duration_ms: 9000, avg_duration_ms: 3500, avg_ttft_ms: 700 },
    last: { tps: 92, duration_ms: 3500, ttft_ms: 700, provider_id: 'account:bigmodel-individual-coding-plan', model: 'GLM-test' },
    tools: { total: 3, errors: 0, list: [] },
  })),
  quota: { status: 'ok', providerId: 'account:bigmodel-individual-coding-plan', stale: false, error: '',
    windows: { fiveHour: { percent: 26, resetsAt: null, details: [] }, weekly: { percent: 12, resetsAt: null, details: [] } }, tools: { used: 48, total: 4000 } },
};

async function reset(browser, { stored, brokenRead = false, brokenWrite = false, width = 1200, narrow = false, freeze600 = false, withKernel = false, ls = {}, dsf = 1 } = {}) {
  await browser.call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: dsf, mobile: false });
  const token = Math.random().toString(36).slice(2);
  await browser.call('Page.navigate', { url: browser.url + '?case=' + token });
  await browser.waitFor(`document.readyState === "complete" && location.search === '?case=${token}'`, 'fixture page did not load');
  await browser.evaluate(`(() => {
    document.body.innerHTML = ${JSON.stringify(fixtureHtml)};
    localStorage.clear();
    ${stored === undefined ? '' : `localStorage.setItem('zusage3.theme', ${JSON.stringify(stored)});`}
    ${Object.entries(ls).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n')}
    window.__testWrites = [];
    const originalSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k, v) {
      window.__testWrites.push([k, String(v)]);
      if (${brokenWrite} && k === 'zusage3.theme') throw new Error('storage denied');
      return originalSet.call(this, k, v);
    };
    ${brokenRead ? `const originalGet = Storage.prototype.getItem; Storage.prototype.getItem = function(k) { if (k === 'zusage3.theme') throw new Error('storage denied'); return originalGet.call(this, k); };` : ''}
    ${freeze600 ? `const nativeInterval = window.setInterval; window.__blocked600 = 0; window.__ran600 = 0;
      window.setInterval = function(fn, ms, ...args) { return nativeInterval.call(this, function() {
        if (ms === 600 && window.__freeze600) { window.__blocked600++; return; }
        if (ms === 600) window.__ran600++;
        return fn(...args);
      }, ms); };` : ''}
    ${narrow ? `document.querySelector('#pane-b').remove(); Object.assign(document.querySelector('#pane-a').style, { left: '-50px', width: '600px' });` : ''}
  })()`);
  if (withKernel) {   // 走实时数据链的用例：先装桥接口与统计内核，再注入 overlay（注入序同线上）
    await browser.evaluate(`(${liveProbeBoot.toString()})()`);
    await browser.evaluate(turnStats);
  }
  await browser.evaluate(overlay);
  const count = narrow ? 1 : 2;
  await browser.waitFor(`document.querySelectorAll('.zusage-root').length === ${count} && [...document.querySelectorAll('.zusage-root')].every(b => getComputedStyle(b).display !== 'none')`, 'bars did not mount');
  await browser.evaluate(`window.__zusageUpdate(${JSON.stringify(payload)})`);
  await browser.waitFor(`document.querySelectorAll('.zu-quota').length === ${count}`, 'test quota chips did not mount');
  // A payload changes the bar width; positioning follows on the next animation frame.
  await browser.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
}

/* ---------- 实时数据链（updateLive）用例的页面侧辅助，经 toString() 送进夹具页面 ---------- */
/* 伪造 renderer 会话 store 桥（与 tests/overlay-bridge.test.cjs 的 harness 同语义）+ 快照构造器。
 * 注入序与线上一致：桥接口 → turn-stats.js → overlay.js。 */
function liveProbeBoot() {
  const P = window.__liveProbe = { sessions: [] };
  P.mkStore = snapshot => { const subs = new Set(); return { state: snapshot,
    getState() { return this.state === null ? null : { snapshot: this.state, status: 'live' }; },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); }, off() {},
    set(s) { this.state = s; for (const fn of [...subs]) fn(); } }; };
  P.snap = (seq, rows) => ({ sessionId: 'sid_a', logEpoch: 'e1', seq, rows: { window: rows } });
  P.header = (state, extra) => Object.assign({ rowId: 1, turnId: 't1', productTurnId: 'pt1', kind: 'turnHeader', state }, extra || {});
  P.text = value => ({ rowId: 2, turnId: 't1', productTurnId: 'pt1', kind: 'assistantText', text: value });
  P.tool = (status, extra) => Object.assign({ rowId: 5, turnId: 't1', productTurnId: 'pt1', kind: 'toolCall', toolName: 'Read', inputText: '{}', status }, extra || {});
  window.__zusageConversationDiagnostics = () => ({ keys: P.sessions.map(s => s.key), sessions: P.sessions });
  window.__zusageGetExistingConversationStore = scope => {
    if (!scope || typeof scope.sessionId !== 'string') return null;
    const ws = (typeof scope.workspaceIdentity === 'string' && scope.workspaceIdentity.trim()) || scope.workspacePath;
    if (!ws) return null;
    const remote = scope.remoteSessionId || '__base__';
    const entry = P.sessions.find(s => s.topic === 'conversation/' + scope.sessionId && s.key === remote + ' ' + ws);
    return entry && entry.store || null;
  };
  /* pane-a 的速度格：卡内形态的条在 #pane-a 里；药丸条挂在 body 级——按实例序取第一条（a 在前） */
  P.cell = () => {
    const bars = [...document.querySelectorAll('.zusage-root')];
    const bar = bars.find(x => x.closest('#pane-a')) || bars[0];
    return bar ? bar.querySelector('.zu-main > .it.zu-speed') : null;
  };
}
/* 速度格与邻格的几何（CSS 像素，保留两位）与语义。图标按类名/路径区分：脑（思考）/ 扳手（工具）/ 闪电。 */
function liveGeo() {
  const cell = window.__liveProbe.cell();
  if (!cell) return null;
  const stub = zuFitStubHost();
  stub.begin(cell);   // 文本度量桩化（见文件头）：快照内 label/val/unit 盒读数四平台一致
  try {
    const r = e => { if (!e) return null; const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(x => Math.round(x * 100) / 100); };
    const ico = cell.querySelector('.ico'), live = cell.querySelector('.zu-live');
    const lab = cell.querySelector('.zu-sp-label'), val = cell.querySelector('.zu-sp-val'), unit = cell.querySelector('.zu-sp-unit');
    const main = cell.closest('.zu-main'), bar = cell.closest('.zusage-root'), card = document.querySelector('#card-a');
    const iconKind = !ico ? null : ico.classList.contains('zu-think') ? 'think' : /M14\.5 2\.5a6 6/.test(ico.innerHTML) ? 'tool' : 'bolt';
    const cells = [...main.querySelectorAll(':scope > .it')].filter(e => e.dataset.zuFolded !== '1').map(e => [e.dataset.zuKey, r(e)]);
    const c = card.getBoundingClientRect(), br = bar.getBoundingClientRect();
    return { label: lab ? lab.textContent : null, value: val ? val.textContent : null, unit: unit ? unit.textContent : null,
      cls: live.className, iconKind, cell: r(cell), icon: r(ico), live: r(live), labelRect: r(lab), val: r(val), unitRect: r(unit),
      labelClipped: lab && getComputedStyle(lab).display !== 'none' ? lab.scrollWidth > lab.clientWidth + 0.5 : null,   // v460：两字状态词在固定宽里必须完整
      pill: bar.classList.contains('zu-pill'), iconOnly: cell.dataset.zuSpeedMin === '1',
      padL: Math.round(parseFloat(getComputedStyle(cell).paddingLeft) * 100) / 100,   // v462：默认条左内边距 0（图标贴格左缘），药丸保留
      cells, scrollLeft: main.scrollLeft, bar: r(bar), barCenter: br.left + br.width / 2, cardCenter: c.left + c.width / 2,
      roomy: bar.classList.contains('zu-sp-roomy'), fontPx: parseFloat(getComputedStyle(cell).fontSize),
      barCls: bar.className, tier: bar.classList.contains('zu-narrow') ? 'narrow' : bar.classList.contains('zu-tight') ? 'tight'
        : bar.classList.contains('zu-speed-tight') ? 'pill-tight' : bar.classList.contains('zu-speed-mid') ? 'pill-mid' : 'wide',
      aria: cell.getAttribute('aria-label'), full: cell.dataset.zuFull,
      ariaLive: cell.getAttribute('aria-live') || (cell.closest('[aria-live]') ? 'ancestor' : null),
      iconAriaHidden: ico ? ico.getAttribute('aria-hidden') : null, focusable: cell.tabIndex };   // 图标是装饰（aria-hidden），含义由 aria-label 承载
  } finally { stub.end(cell); }
}

/* 面板关闭态不在文档：夹具一律经公开路径取面板，不读实例闭包、
 * 不手改挂载关系——齿轮打开（面板挂回 body；单活协调器保证同时只有一片在档）→ 操作/读取（此时
 * document.querySelector('.zu-settings') 就是被打开的这一片）→ ✕ 关闭（面板整树重新脱离文档）。收尾态与旧夹具
 * 「关闭态面板常驻文档」等价：已构建、未打开；compact 档条隐藏时齿轮的程序化 click 照常打开面板（实测）。
 * 打开前先关掉任何在档面板：齿轮是 toggle，同一片开着再点会关掉，每次都从确定态起步。 */
const SETTINGS_OPEN = panelIndex => `(() => {
  for (const p of document.querySelectorAll('.zu-settings.open')) p.querySelector('.zu-settings-close').click();
  const bar = document.querySelectorAll('.zusage-root')[${panelIndex}];
  if (!bar) throw new Error('settings: bar ${panelIndex} missing');
  const gear = bar.querySelector('.zu-gear');
  if (!gear) throw new Error('settings: gear ${panelIndex} missing');
  gear.click();
  if (document.querySelectorAll('.zu-settings.open').length !== 1) throw new Error('settings: panel ${panelIndex} did not open');
})()`;
const SETTINGS_CLOSE = `(() => {
  for (const p of document.querySelectorAll('.zu-settings.open')) p.querySelector('.zu-settings-close').click();
  if (document.querySelector('.zu-settings')) throw new Error('settings: a closed panel is still in the document');
})()`;
async function openSettingsPanel(browser, panelIndex = 0) { await browser.evaluate(SETTINGS_OPEN(panelIndex)); }
async function withSettings(browser, panelIndex, body) {
  await openSettingsPanel(browser, panelIndex);
  try { return await body(); } finally { await browser.evaluate(SETTINGS_CLOSE); }
}
/* 打开第 panelIndex 片面板后在页面里执行 expression（面板在档），读完关闭；返回 expression 的值 */
async function readSettings(browser, panelIndex, expression) {
  return withSettings(browser, panelIndex, () => browser.evaluate(expression));
}

async function choose(browser, value, panelIndex = 0) {
  await withSettings(browser, panelIndex, () => browser.evaluate(`(() => {
    const input = document.querySelector('.zu-settings .zu-theme-choice[value="${value}"]');
    if (!input) throw new Error('theme choice ${value} missing');
    input.click();
  })()`));
}

async function themes(browser) {
  return browser.evaluate(`[...document.querySelectorAll('.zusage-root')].map(b => b.getAttribute('data-zusage-theme'))`);
}

async function compareSurface(browser, barIndex, selector) {
  return browser.evaluate(`(() => {
    const bar = document.querySelectorAll('.zusage-root')[${barIndex}];
    const surface = document.querySelector(${JSON.stringify(selector)});
    const keys = ['backgroundColor', 'borderTopWidth', 'borderTopStyle', 'borderTopColor', 'borderRadius'];
    const read = el => { const s = getComputedStyle(el); return Object.fromEntries(keys.map(k => [k, s[k]])); };
    return { bar: read(bar), surface: read(surface) };
  })()`);
}

/* 速度格稳定占位的真实布局探针（speed-chip-stable-slot.md（git 历史）；在夹具页面里执行，自包含）：对真实
   overlay 建出来的状态条，逐档（默认四档 + 药丸三档）逐状态面写入格面并量矩形。状态面与
   zuSpeedFaceHtml 同构、不经数据链（展示时机由 overlay-speed-slot 锁）。越界判据=最后一个可见项
   右缘超过速度格内容区右缘（亚像素）——scrollWidth/clientWidth 是取整整数，会掩盖 1~3px 的越界
   （紧张档 6.4em 时期「思考 23:59:59」实测越界 1.5px 即被掩盖）。量完全部还原。带状态词的面与完成态（无状态词）分开记：前者用档位占位
   （speedW/turnL），后者用紧凑占位（plainW/plainTurnL），同一类内宽度与邻格位置必须唯一。 */
/* v459 速度格固定宽，与 CSS 同源（全部格面同宽，随格字号缩放）；其后分隔线间隙 10px。
 * v746：默认条非窄档 7.6em（数量面的单位放得下）；窄档与药丸维持 6.6em（这两档隐藏数量面的单位）。
 * 判据按档位名分支——名里带「紧张」= 窄档（类 zu-narrow；bar-chain 快照的 tier 是 'narrow'）、带「药丸」或
 * 'pill' = 药丸 → 6.6em；其余（「默认 宽裕」「默认 中等」= 类 zu-tight；快照 tier 'wide'/'tight'）→ 7.6em。
 * 两套档位名不要混：探针的「默认 中等」= zu-tight，「默认 紧张」= zu-tight + zu-narrow。 */
const ZU_SLOT_PX = (fs, tier) => (/narrow|紧张|药丸|pill/.test(String(tier || '')) ? 6.6 : 7.6) * fs;
const ZU_SPEED_GAP_PX = 10;

function speedSlotProbe() {
  const bar = document.querySelector('#pane-a .zusage-root'), main = bar.querySelector('.zu-main');
  const speed = main.querySelector('.it.zu-speed');
  if (!speed) return { error: 'speed cell missing' };
  const F = (label, val, unit) => '<span class="zu-sp-label">' + label + '</span><span class="zu-sp-val">' + val + '</span>' + (unit ? '<span class="zu-sp-unit dim">' + unit + '</span>' : '');
  const G = (label, val, unit) => '<span class="zu-sp-label zu-sp-glue">' + label + '</span><span class="zu-sp-val">' + val + '</span>' + (unit ? '<span class="zu-sp-unit dim zu-sp-unit-glue">' + unit + '</span>' : '');   // v461+v485 子代理面：标签与数值贴紧，放得下带贴紧单位（药丸档由 CSS 隐藏单位、维持 v461 面）
  const C = (cnt, val, unit) => '<span class="zu-sp-label zu-sp-cnt dim">' + cnt + '</span><span class="zu-sp-val">' + val + '</span>' + (unit ? '<span class="zu-sp-unit dim zu-sp-unit-glue">' + unit + '</span>' : '');   // v713/v746 条面并行数量面：与 zuSpeedFaceHtml 对「xN + 数值 (+ 单位)」的产出同构
  const faces = {
    real201: F('', '201', 't/s'), hist: F('', '201.4', 't/s'), real99: F('', '9.9', 't/s'), real250: F('', '250.0', 't/s'),
    est: F('生成', '128.6', 't/s'), estMax: F('生成', '9999.9', 't/s'), estK: F('生成', '12.9k', 't/s'),
    thinkHalf: F('思考', '0.5s'), think: F('思考', '6:33'), thinkHour: F('思考', '1:05:00'), thinkDay: F('思考', '23:59:59'), thinkOver: F('思考', '1天3时'),
    tool: F('读取', '01s'), group: F('查阅', '03s'), skill: F('代码审查与修复', '12s'),
    sub1: G('子', '128.6', 't/s'), sub3: G('子·', '28.8', 't/s'), sub12: G('子', '1286.5'),
    /* v746 数量面预算边界：前两条「计数标签+数值」合计 7 字符带单位（07 分片预算放行），第三条 8 字符让单位 */
    cnt2v5: C('x2', '435.9', 't/s'), cnt12v4: C('x12', '45.2', 't/s'), cnt12v5: C('x12', '435.9', ''),
    enThink: F('Think', '23:59:59'), enOver: F('Think', '1d 3h'), enAgt: G('A', '128.6', 't/s'), enAgt4: G('Ag·', '28.8', 't/s'), enAgtLong: G('A', '1286.5'), enGen: F('Gen', '9999.9', 't/s'), enSkill: F('code-review-and-fix', '12s'),
    /* v463 无计时面：四字说法（与 zuSpeedFace 的 ZU_SPEED_NAKED 同文案；中文四字等宽，取表里最宽的英文说法；Thinking 等更宽的词实测在最紧的档放不下，不入表） */
    nakedRun: F('正在执行', ''), nakedCtx: F('正在读取', ''), nakedEn: F('Running', ''), nakedEnWide: F('Sending', ''),
  };
  const tiers = [
    ['默认 宽裕', [], null, ''], ['默认 中等', ['zu-tight'], null, ''], ['默认 紧张', ['zu-tight', 'zu-narrow'], null, ''], ['默认 极窄', ['zu-tight', 'zu-narrow'], '1', ''],
    ['药丸 宽裕', ['zu-pill'], null, 'p'], ['药丸 中等', ['zu-pill', 'zu-speed-mid'], null, 'p'], ['药丸 紧张', ['zu-pill', 'zu-speed-tight'], null, 'p'],
  ];
  const first = speed.querySelector('.zu-live');
  const origLive = first && first.outerHTML;
  const save = { barStyle: bar.getAttribute('style'), barCls: bar.className, rootVar: document.documentElement.style.getPropertyValue('--ui-font-size') };
  const R = e => e.getBoundingClientRect();
  /* 文本度量桩化（见文件头「探针子树的文本度量桩化」）：执行窗口内速度格子树的 label/val/unit 盒与 Range
   * 按确定性前进距表求宽——四平台读数逐字节一致，下面的余量/越界判据都是桩化度量下的布局逻辑断言 */
  const setFace = html => {
    const cur = speed.querySelector('.zu-live'), next = '<span class="zu-live zu-sky">' + html + '</span>';
    if (cur) cur.outerHTML = next; else speed.insertAdjacentHTML('beforeend', next);
  };
  const setVar = v => { if (v) document.documentElement.style.setProperty('--ui-font-size', v); else document.documentElement.style.removeProperty('--ui-font-size'); };
  const res = {};
  const stub = zuFitStubHost();
  try {
    stub.begin(speed);   // 文本度量桩化：执行窗口内速度格子树的盒/Range 读数确定（finally 里还原）
    const lockBase = Math.round(R(bar.parentElement).width) + 'px';
    for (const ui of ['', '11px', '20px']) {
      setVar(ui || save.rootVar);
      for (const [name, cls, min, mode] of tiers) {
        bar.className = 'zusage-root' + (mode === 'p' ? ' zu-pill' : ' zu-in') + cls.map(c => ' ' + c).join('');
        const lock = mode === 'p' ? '' : lockBase;
        bar.style.minWidth = lock; bar.style.maxWidth = lock;
        if (min) speed.dataset.zuSpeedMin = min; else delete speed.dataset.zuSpeedMin;
        const turn = main.querySelector('.it[data-zu-key="turn"]');
        const row = { fs: getComputedStyle(speed).fontSize, speedW: [], plainW: [], turnL: [], plainTurnL: [], overflow: [], minSlack: Infinity, minLead: Infinity, nakedClip: [] , glueVis: [], cntClip: [] };
        res[(ui || 'default') + ' ' + name] = row;
        row.padL = Math.round(parseFloat(getComputedStyle(speed).paddingLeft) * 100) / 100;   // v462：默认条非仅图标档为 0（图标贴格左缘），药丸与仅图标档保留
        row.iconInset = speed.querySelector('.ico') ? Math.round((R(speed.querySelector('.ico')).left - R(speed).left) * 100) / 100 : null;
        const set = mode === 'min' ? { real201: faces.real201, hist: faces.hist } : faces;
        for (const [key, html] of Object.entries(set)) {
          setFace(html);
          const cs = getComputedStyle(speed), box = R(speed);
          const items = [...speed.querySelectorAll('.zu-live > *')].filter(e => getComputedStyle(e).display !== 'none');
          const plain = /^<span class="zu-sp-label"><\/span>/.test(html);   // 完成态（无状态词）用紧凑占位，与带状态词的面分开记
          (plain ? row.plainW : row.speedW).push(Math.round(box.width * 100) / 100);
          if (turn) (plain ? row.plainTurnL : row.turnL).push(Math.round(R(turn).left * 100) / 100);
          if (!items.length) continue;
          /* v456 上限=速度态宽：数值本体（.zu-sp-val，flex 不收缩）必须完整；unit「t/s」是 dim 辅助，
           * 在 9999.9/子代理长数值面允许随钳制裁尾几像素，不算越界。文本度量已桩化（见函数头），余量是
           * 确定性读数，四平台同值 */
          const valEl = speed.querySelector('.zu-live > .zu-sp-val');
          const slack = (box.right - parseFloat(cs.paddingRight)) - R(valEl).right;   // 数值右缘余量（<0 即数字被裁）
          const lead = R(items[0]).left - R(speed.querySelector('.zu-live')).left;    // 左侧余量：内容成组靠左，恒为 0（v448）
          row.minSlack = Math.min(row.minSlack, Math.round(slack * 100) / 100);
          row.minLead = Math.min(row.minLead, Math.round(lead * 100) / 100);
          /* v463：无计时面的四字说法在标签可见的档位里不得被省略。v477 起固定宽速度格里空数值位 display:none，
           * 标签可用宽就是 .zu-live 宽。判溢出用文本自然宽（Range 桩宽，亚像素）对标签盒（桩收缩盒）宽：
           * scrollWidth / clientWidth 是取整值，半像素级的省略看不出来（zh-CN 雅黑下 Sending / Reading
           * 各超盒约 0.55px，旧判据放过）。省略判据=自然桩宽 > 桩收缩盒——与真实 flex 收缩同语义。 */
          const nakedLab = key.startsWith('naked') && speed.querySelector('.zu-live > .zu-sp-label');
          if (nakedLab) {
            const range = document.createRange();
            range.selectNodeContents(nakedLab);
            if (range.getBoundingClientRect().width > nakedLab.getBoundingClientRect().width + 0.25) row.nakedClip.push(key);
          }
          /* v746：数量面的 xN 计数不得被省略（标签槽是唯一可收缩项，单位放不下时先丢的就是计数）。判据同上：
           * 自然桩宽 > 桩收缩盒；标签被档位规则隐藏时不判 */
          const cntLab = speed.querySelector('.zu-live > .zu-sp-cnt');
          if (cntLab && getComputedStyle(cntLab).display !== 'none') {
            const range = document.createRange();
            range.selectNodeContents(cntLab);
            if (range.getBoundingClientRect().width > cntLab.getBoundingClientRect().width + 0.25) row.cntClip.push(key);
          }
          if (slack < -0.05) row.overflow.push(key);
          /* v485：子代理贴紧单位在默认条可见、药丸三档（宽裕/中等/紧张）由 .zu-pill 规则隐藏；
           * 行为级断言（审查 MINOR：仅有源码串锁时，删除/降级药丸规则只靠精确串兜底） */
          if (html.includes('zu-sp-unit-glue')) {
            const liveEl = speed.querySelector('.zu-live');
            const liveShown = !!liveEl && getComputedStyle(liveEl).display !== 'none';
            if (liveShown) {
              const u = liveEl.querySelector('.zu-sp-unit');
              const shownU = !!u && getComputedStyle(u).display !== 'none';
              /* 期望矩阵：默认宽裕/中等可见；默认紧张档由既有 zu-narrow 规则隐藏；药丸三档全隐藏；极窄档 .zu-live 整体隐藏跳过 */
              const expectShown = mode !== 'p' && !cls.includes('zu-narrow');
              if (shownU !== expectShown) row.glueVis.push(key + (mode === 'p' ? '@pill' : '@bar') + (shownU ? ':shown' : ':hidden'));
            }
          }
        }
      }
    }
  } finally {
    stub.end(speed);   // 先拆桩再还原 DOM：原型 patch 不溢出探针执行窗口
    setVar(save.rootVar);
    bar.setAttribute('style', save.barStyle || ''); bar.className = save.barCls;
    if (origLive && speed.querySelector('.zu-live')) setFace(origLive.replace(/^<span class="zu-live[^"]*">/, '').replace(/<\/span>$/, ''));
    delete speed.dataset.zuSpeedMin;
  }
  return res;
}


/* ---------- 精简主题工具栏速率 chip（.zu-tsb）走完整数据链 ----------
 * 宿主工具行同构（packages/ui/src/prompt-editor/ChatPromptEditor.tsx + useComposerToolbarFit.ts）：前导区可用宽度 =
 * flex:1 的 [data-composer-leading-actions]；前导内容 = 宿主按钮（可压缩的 Plan、cua）+ 本插件 chip，不收缩；尾随区在右。
 * 宿主压缩只模拟第一级：完整布局放不下时把 Plan 的文字收成图标（data-composer-compact），从完整布局量、状态粘滞，
 * 由 ResizeObserver / MutationObserver 在本插件 chip 插入之后的后续帧触发——与真宿主同一时序。 */
function tsbGeo() {
  const chip = document.querySelector('#pane-a .zu-tsb');
  if (!chip) return null;
  const r = e => { if (!e) return null; const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(x => Math.round(x * 100) / 100); };
  const r2 = x => Math.round(x * 100) / 100;
  const lead = chip.closest('[data-composer-leading-actions]'), content = chip.closest('[data-composer-leading-content]'), root = lead && lead.parentElement;
  const live = chip.querySelector('.zu-live'), lab = chip.querySelector('.zu-sp-label'), val = chip.querySelector('.zu-sp-val'), unit = chip.querySelector('.zu-sp-unit');
  const shown = e => !!e && getComputedStyle(e).display !== 'none';
  const items = live ? [...live.children].filter(shown) : [];
  const cs = getComputedStyle(chip), box = chip.getBoundingClientRect();
  return { chip: r(chip), cua: r(chip.previousElementSibling), git: r(chip.nextElementSibling), plan: r(root && root.querySelector('.hplan')),
    room: lead ? r2(lead.getBoundingClientRect().width - (content.getBoundingClientRect().width - box.width)) : null,
    hostCompact: !!(root && (root.querySelector('[data-composer-compact]') || root.dataset.composerModelIcon || root.dataset.composerProviderCompact)),
    everCompact: !!window.__hostEverCompact,
    tier: chip.classList.contains('zu-speed-tight') ? 'tight' : chip.classList.contains('zu-speed-mid') ? 'mid' : 'wide',
    label: lab.textContent, value: val.textContent, unit: unit ? unit.textContent : null, unitShown: shown(unit), labelShown: shown(lab),
    slack: items.length ? r2((box.right - parseFloat(cs.paddingRight)) - items[items.length - 1].getBoundingClientRect().right) : null,
    labelClipped: shown(lab) && lab.scrollWidth > lab.clientWidth + 0.5,
    contentLeft: r2(box.left + parseFloat(cs.paddingLeft)), valLeft: r2(val.getBoundingClientRect().left),
    labelLeft: shown(lab) ? r2(lab.getBoundingClientRect().left) : null, labelRight: shown(lab) ? r2(lab.getBoundingClientRect().right) : null,
    sameNode: chip === window.__tsbRef, aria: chip.getAttribute('aria-label'), icon: !!chip.querySelector('.ico'), focusable: chip.tabIndex };
}
/* 逐档 × 逐状态面量精简 chip：数值不越界、标签不被裁、有状态词而无数值的面不是空壳（v475）。例外只有顶到上限的长标签
 * （中等档装不下的长技能名；v475 起含原始工具名的无计时面在中等/紧张档顶到上限——v461 起子代理面是「子·X」，
 * 两个「×12 + 四位数」面不再需要豁免）——标签省略号是设计内的降级（完整文字在 tooltip 与 aria-label）。量完还原。 */
function tsbFaceProbe(faces) {
  const chip = document.querySelector('#pane-a .zu-tsb'), save = { html: chip.innerHTML, cls: chip.className }, bad = [];
  const clipOk = { mid: ['技能 代码审查与修复 12s', '无计时 AskUserQuestion'], tight: ['无计时 AskUserQuestion'] };
  const r2 = x => Math.round(x * 100) / 100;
  try {
    for (const [tier, cls] of [['wide', ''], ['mid', 'zu-speed-mid'], ['tight', 'zu-speed-tight']]) {
      chip.className = 'zu-tsb' + (cls ? ' ' + cls : '');
      for (const [key, html] of Object.entries(faces)) {
        chip.innerHTML = '<span class="zu-live">' + html + '</span>';
        const cs = getComputedStyle(chip), box = chip.getBoundingClientRect(), live = chip.querySelector('.zu-live'), lab = chip.querySelector('.zu-sp-label');
        const shown = e => getComputedStyle(e).display !== 'none';
        const items = [...live.children].filter(shown);
        const slack = r2((box.right - parseFloat(cs.paddingRight)) - items[items.length - 1].getBoundingClientRect().right);
        const clipped = shown(lab) && lab.scrollWidth > lab.clientWidth + 0.5;
        /* v475：只有状态词、没有数值的面（后台智能体合成的「正在派发」、未开始计时的「正在执行」等）在紧张档去掉状态词后
         * chip 只剩内边距——chip 没有图标承载状态，这就是用户看到的「速度 chip 被隐藏」。状态词必须可见。 */
        const blank = !!lab.textContent && !chip.querySelector('.zu-sp-val').textContent && !shown(lab);
        /* v476：会话均兜底面的「均」字（zu-sp-avg）在任何档位都不得去掉——紧张档去掉后，窄窗里的裸数字会冒充最后一轮真实速度 */
        const markHidden = !!lab && lab.classList.contains('zu-sp-avg') && !shown(lab);
        if (slack < -0.05 || blank || markHidden || (clipped && !(clipOk[tier] || []).includes(key))) bad.push([tier, key, slack, clipped, blank, markHidden]);
      }
    }
  } finally { chip.className = save.cls; chip.innerHTML = save.html; }
  return bad;
}


/* 探针/liveGeo 的页面侧执行形式（注入环境字体补偿的单一源码后自包含执行）。
 * 消费方一律用这两个常量 b.evaluate(SPEED_SLOT_PROBE_SRC)——直接 toString() 探针函数会缺桩化宿主自由变量
 * 自由变量。纯函数同时导出，供自检用例在 Node 侧喂三平台度量样本直测（不依赖 runner 字体）。 */
const SPEED_SLOT_PROBE_SRC = inFitEnv(speedSlotProbe);

/* v746 窄档有余量（zu-tight + zu-narrow + zu-sp-roomy）下的数量面：窄档格宽仍是 6.6em，06 分片规则隐藏数量面的单位
 * （否则可收缩的标签槽会把 xN 计数挤成省略号——审查 MAJOR）。面表与 zuSpeedFaceHtml 对「x2 + 五字符」的产出同构：
 * 带单位（预算放行时的真实 DOM）与不带单位各一，三种界面字号各量一遍。量完全部还原。 */
function speedSlotRoomyCountProbe() {
  const bar = document.querySelector('#pane-a .zusage-root'), main = bar && bar.querySelector('.zu-main');
  const speed = main && main.querySelector('.it.zu-speed');
  if (!speed) return { error: 'speed cell missing' };
  const C = (val, unit) => '<span class="zu-sp-label zu-sp-cnt dim">x2</span><span class="zu-sp-val">' + val + '</span>' + (unit ? '<span class="zu-sp-unit dim zu-sp-unit-glue">' + unit + '</span>' : '');
  const P = '<span class="zu-sp-label"></span><span class="zu-sp-val">435.9</span><span class="zu-sp-unit dim">t/s</span>';   // 完成态（无状态词）面：反向对照——隐藏规则只许作用于数量面，非数量面的单位在这里必须还在
  const faces = { cntUnit: C('435.9', 't/s'), cntNoUnit: C('435.9', ''), plainUnit: P };
  const first = speed.querySelector('.zu-live');
  const origLive = first && first.outerHTML;
  const save = { barStyle: bar.getAttribute('style'), barCls: bar.className, rootVar: document.documentElement.style.getPropertyValue('--ui-font-size') };
  const R = e => e.getBoundingClientRect();
  const nat = el => { const range = document.createRange(); range.selectNodeContents(el); return Math.round(range.getBoundingClientRect().width * 100) / 100; };
  const setFace = html => {
    const cur = speed.querySelector('.zu-live'), next = '<span class="zu-live zu-sky">' + html + '</span>';
    if (cur) cur.outerHTML = next; else speed.insertAdjacentHTML('beforeend', next);
  };
  const setVar = v => { if (v) document.documentElement.style.setProperty('--ui-font-size', v); else document.documentElement.style.removeProperty('--ui-font-size'); };
  const res = {};
  const stub = zuFitStubHost();
  try {
    stub.begin(speed);
    const lockBase = Math.round(R(bar.parentElement).width) + 'px';
    for (const ui of ['', '11px', '20px']) {
      setVar(ui || save.rootVar);
      bar.className = 'zusage-root zu-in zu-tight zu-narrow zu-sp-roomy';
      bar.style.minWidth = lockBase; bar.style.maxWidth = lockBase;
      const row = { fs: getComputedStyle(speed).fontSize, cellW: Math.round(R(speed).width * 100) / 100, roomy: bar.classList.contains('zu-sp-roomy'), faces: {} };
      res[(ui || 'default')] = row;
      for (const [key, html] of Object.entries(faces)) {
        setFace(html);
        const liveEl = speed.querySelector('.zu-live'), lab = speed.querySelector('.zu-live > .zu-sp-label'), val = speed.querySelector('.zu-live > .zu-sp-val'), unit = speed.querySelector('.zu-live > .zu-sp-unit');
        row.faces[key] = { label: lab.textContent, counted: !!speed.querySelector('.zu-live > .zu-sp-cnt'), value: val.textContent,
          liveShown: getComputedStyle(liveEl).display !== 'none', labelShown: getComputedStyle(lab).display !== 'none',
          labBox: Math.round(R(lab).width * 100) / 100, labNat: nat(lab), valBox: Math.round(R(val).width * 100) / 100, valNat: nat(val),
          unitShown: !!unit && getComputedStyle(unit).display !== 'none' };
      }
    }
  } finally {
    stub.end(speed);
    setVar(save.rootVar);
    bar.setAttribute('style', save.barStyle || ''); bar.className = save.barCls;
    if (origLive && speed.querySelector('.zu-live')) setFace(origLive.replace(/^<span class="zu-live[^"]*">/, '').replace(/<\/span>$/, ''));
  }
  return res;
}
const SPEED_SLOT_ROOMY_CNT_SRC = inFitEnv(speedSlotRoomyCountProbe);
const LIVE_GEO_SRC = inFitEnv(liveGeo);

/* ---------- 残留浏览器自愈清扫 ---------- */
/* t.after 的清理只在测试进程正常走完生命周期才执行；进程被硬杀（门禁超时强杀/整批取消）时
 * headless Chrome 会成批泄漏并长期烧 CPU（12-08 实证：一次硬杀留下 27 个主进程挂了近一天，
 * 每个 Helper 各烧 ~0.1 核）。夹具被加载时兜底清一遍。判据只认「必死无疑」的实例，
 * 绝不误伤并行在跑的活实例（node --test 每文件一个进程，本夹具会同时被多个 worker 加载）：
 *   - 浏览器主进程（无 --type= 旗标，Helper 随主进程退）的 --user-data-dir 指向 zusage-pill-test-*
 *     临时目录，且父进程已死（孤儿被 launchd/init 收养，ppid≤1）或存活已超 SWEEP_STALE_MS
 *     （活用例的浏览器寿命以秒计——全仓最长的 bench 段超时 140s，30 分钟不可能是活实例）；
 *   - 临时目录按 mtime 超龄才删（目录 mtime 只在建目录时落定，活实例不会超龄）。
 * 只发 SIGTERM（12-08 的 27 个一轮全清）；3s 后对同批 pid 里仍活着且命令行仍匹配的补 SIGKILL
 * （重查命令行防 pid 复用误伤）。win32 没有 ps，跳过进程清扫；任何一步失败都静默吞掉——
 * 这是卫生措施，绝不能反过来弄红任何用例。 */
const SWEEP_PREFIX = 'zusage-pill-test-';
const SWEEP_STALE_MS = 30 * 60 * 1000;

/* ps 文本 → 候选行。命令行必须经 --user-data-dir= 挂到 zusage-pill-test-* 目录上（裸提 prefix 的
 * shell/测试进程不算），且无 --type=（只清主进程）。 */
function parsePillChromeRows(psOut) {
  const rows = [];
  for (const line of String(psOut).split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);
    if (!m) continue;
    const command = m[4];
    const dirArg = command.split('--user-data-dir=')[1];
    if (!dirArg || !dirArg.split(/\s/)[0].includes(SWEEP_PREFIX)) continue;
    if (/--type(?:=|\s)/.test(command)) continue;
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), etime: m[3], command });
  }
  return rows;
}

/* etime（[[dd-]hh:]mm:ss，macOS/linux procps 同形）→ 毫秒 */
function etimeToMs(etime) {
  const [days, clock] = etime.includes('-') ? etime.split('-') : ['0', etime];
  const [ss, mm, hh = 0] = clock.split(':').map(Number).reverse();
  return (Number(days) * 24 + hh) * 3600000 + mm * 60000 + ss * 1000;
}

function isStalePillChrome(row) {
  return row.ppid <= 1 || etimeToMs(row.etime) >= SWEEP_STALE_MS;
}

const psArgs = ['-axww', '-o', 'pid=,ppid=,etime=,command='];
function sweepStaleBrowsers() {
  if (process.platform === 'win32') return 0;
  let stale;
  try { stale = parsePillChromeRows(execFileSync('ps', psArgs, { encoding: 'utf8' })).filter(isStalePillChrome); }
  catch { return 0; }
  const kill = (pid, sig) => { try { process.kill(pid, sig); } catch {} };
  for (const { pid } of stale) kill(pid, 'SIGTERM');
  if (stale.length) {
    const pids = new Set(stale.map(r => r.pid));
    setTimeout(() => {
      try {
        /* 补刀前重过一遍完整判据（不只重查命令行）：3s 内 pid 复用且新进程恰好也挂 prefix
         * 时，只有仍满足孤儿/超龄的才补 SIGKILL。 */
        for (const { pid } of parsePillChromeRows(execFileSync('ps', psArgs, { encoding: 'utf8' })).filter(isStalePillChrome)) {
          if (pids.has(pid)) kill(pid, 'SIGKILL');
        }
      } catch {}
    }, 3000).unref();
  }
  return stale.length;
}

function sweepStaleDirs() {
  let names;
  try { names = fs.readdirSync(os.tmpdir()); } catch { return; }
  for (const name of names) {
    if (!name.startsWith(SWEEP_PREFIX)) continue;
    const dir = path.join(os.tmpdir(), name);
    try {
      if (Date.now() - fs.statSync(dir).mtimeMs < SWEEP_STALE_MS) continue;
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {}
  }
}

try { sweepStaleDirs(); sweepStaleBrowsers(); } catch {}

module.exports = {
  skipReason,
  overlay,
  turnStats,
  delay,
  getJson,
  startBrowser,
  createCdpTransport,
  fixtureHtml,
  payload,
  reset,
  liveProbeBoot,
  liveGeo,
  openSettingsPanel,
  withSettings,
  readSettings,
  choose,
  themes,
  compareSurface,
  ZU_SLOT_PX,
  ZU_SPEED_GAP_PX,
  speedSlotProbe,
  SPEED_SLOT_PROBE_SRC,
  SPEED_SLOT_ROOMY_CNT_SRC,
  LIVE_GEO_SRC,
  ZU_FIT_ADV,
  zuCanonPx,
  tsbGeo,
  tsbFaceProbe,
  SWEEP_PREFIX,
  SWEEP_STALE_MS,
  parsePillChromeRows,
  etimeToMs,
  isStalePillChrome,
  sweepStaleBrowsers,
  sweepStaleDirs,
};
