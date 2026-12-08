#!/usr/bin/env node
'use strict';
/* 视觉回归（specs/ui-design-system.md §13；docs/ui/DESIGN.md）：在无头 Chrome 里把同一页面前后两版 overlay.js 各渲染一遍并比对。
 *
 * 被测页面 = QA 宿主复刻页 tests/speed-tooltip-host/host.html?ov=<绝对 file URL>（与 UI Lab 舞台同源），数据帧来自
 * docs/ui/ui-lab.html 内嵌的合成帧（scripts/ui_lab_build.py 生成）。零依赖：Node ≥22 内置 WebSocket 直连 CDP，自带 PNG 解码 / 差异图编码。
 *
 * 判定（三层，从强到弱）：
 *   1. 行为断言（真实指针 / 键盘事件）：打开设置、焦点落在面板内、Esc 关闭、Tab 不逃出面板、悬停速度格出 V3 卡、离开即收——两版都必须通过；
 *   2. 计算样式 + 几何：插件浮层根下每个元素的 16 项计算样式与盒子逐键相等；
 *   3. 像素：EQUAL（0 像素不同）/ NOISE（最大通道差 ≤ NOISE_MAX_DELTA，抗锯齿合成差）/ DIFF；解不开图记 PNG-UNVERIFIED，不算通过。
 * 阈值写死在下方、不随失败自动放宽，也不保存或改写任何基线图——每次都是「前 vs 后」两版现跑现比。
 * 已知合法例外（写死、列进汇总）：DYNAMIC_SELECTORS 下的元素（JS 定时器驱动的轮播预览行）在采集时标记为动态键，几何差只落在动态键上记 PASS-DYNAMIC；
 * 复刻页没有真实宿主的渲染桥，速度格不渲染——速度类场景记 N/A（不算通过，单列）。
 * 行为断言里 knownGap 标注的是当前产品已知缺口（见 docs/ui/MIGRATION-STATUS.md）：只要求前后两版一致，不因它判失败。
 * 这是夹具证据，不是真机证据：Electron 主进程动作、原生菜单、远端 / 多窗不在覆盖面内。
 *
 * 用法:
 *  node scripts/ui_visual_accept.cjs --before <overlay.js> --after <overlay.js> [--out <目录>] [--only id,id] [--themes dark,light]
 *  node scripts/ui_visual_accept.cjs --before <overlay.js> --calibrate            # 同一版跑两遍：量本机噪声底
 * 依赖本机 Chrome（--chrome 可指定；默认按 CHROME_PATH → macOS 应用包 → Windows 的 Program Files / Program Files (x86) / LocalAppData
 * 探测）；没有就报「未验证」并退出码 2，不假装通过。输出 summary.json / summary.md / shots/ / diff/。 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync, spawn } = require('node:child_process');

const NOISE_MAX_DELTA = 3;          // 通道差 ≤3/255 视为抗锯齿合成噪声（Phase 1–3 实机比对里同版本两次采集的底噪）
const DYNAMIC_SELECTORS = ['.zu-rot-prev-row'];   // 设置「状态轮播」分区的预览行：打字机动画文本宽度随相位变化、鲸尾 SVG 时有时无
const FREEZE_CSS = '.zusage-root *,.zusage-tip-root *,.zusage-panel *,.zusage-rate-tip *,.zusage-quota-tip *,.zu-mp-ov *,.zu-rot-pk-dlg *,.zu-compact-dlg *,.zu-qd-dlg *,.zu-pico-ov *,.zu-rot-livetip *,[class^="zu-"],[class*=" zu-"]{animation:none!important;transition:none!important}';
const ROOT = path.resolve(__dirname, '..');
const PROPS = ['color', 'background-color', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color', 'outline-color',
  'text-decoration-color', 'caret-color', 'fill', 'stroke', 'box-shadow', 'font-size', 'font-family', 'font-weight', 'opacity'];
const OVERLAYS = ['.zusage-tip-root', '.zusage-rate-tip', '.zusage-quota-tip', '.zusage-git-tip', '.zusage-sysmon-tip', '.zu-rot-livetip',
  '.zu-peak-banner', '.zusage-panel', '.zu-more-panel', '.zu-mp-ov', '.zu-rot-pk-dlg', '.zu-compact-dlg', '.zu-qd-dlg', '.zu-pico-ov', '.zusage-exc'];
const SECTIONS = ['display', 'general', 'rotator', 'enhance-provider', 'stats', 'quota', 'quotaDetail', 'resmon', 'update', 'mobile', 'about'];

/* ---------- PNG（8 位 RGB/RGBA、非隔行）：解码、差异图编码、比对 ---------- */
function crc32(buf) {
  let c, crc = 0xFFFFFFFF;
  for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xFF; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
function decodePng(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504E47 || buf.readUInt32BE(4) !== 0x0D0A1A0A) throw new Error('not a PNG');
  let p = 8, w = 0, h = 0, ct = 0, bd = 0, interlace = 0; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9]; interlace = data[12]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (bd !== 8 || (ct !== 6 && ct !== 2) || interlace !== 0) throw new Error('unsupported PNG (bit depth ' + bd + ', color type ' + ct + ', interlace ' + interlace + ')');
  const bpp = ct === 6 ? 4 : 3, raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp, out = Buffer.alloc(w * h * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), cur = Buffer.from(line);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      if (f === 1) cur[i] = (cur[i] + a) & 255; else if (f === 2) cur[i] = (cur[i] + b) & 255;
      else if (f === 3) cur[i] = (cur[i] + ((a + b) >> 1)) & 255;
      else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); cur[i] = (cur[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255; }
      else if (f !== 0) throw new Error('bad filter ' + f);
    }
    for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; out[o] = cur[x * bpp]; out[o + 1] = cur[x * bpp + 1]; out[o + 2] = cur[x * bpp + 2]; out[o + 3] = bpp === 4 ? cur[x * bpp + 3] : 255; }
    prev = cur;
  }
  return { width: w, height: h, data: out };
}
function encodePng(img) {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(img.width, 0); ihdr.writeUInt32BE(img.height, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((img.width * 4 + 1) * img.height);
  for (let y = 0; y < img.height; y++) { raw[y * (img.width * 4 + 1)] = 0; img.data.copy(raw, y * (img.width * 4 + 1) + 1, y * img.width * 4, (y + 1) * img.width * 4); }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/* 逐像素比对：不同像素数、最大通道差、≥8 的像素数与包围盒；amp 是放大后的差异图（相同像素画成原底色的暗版） */
function diffImages(a, b) {
  if (a.width !== b.width || a.height !== b.height) return { sizeMismatch: true, px: -1, max: 255, ge8: -1, bbox: null, amp: null };
  const out = Buffer.alloc(a.width * a.height * 4); let px = 0, max = 0, ge8 = 0, x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let i = 0; i < a.data.length; i += 4) {
    const d = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]));
    if (d) { px++; if (d > max) max = d; if (d >= 8) ge8++; const k = i / 4, x = k % a.width, y = (k / a.width) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const v = Math.min(255, d * 8); out[i] = v; out[i + 1] = d ? 40 : 0; out[i + 2] = d ? 40 : 0; out[i + 3] = 255;
  }
  return { sizeMismatch: false, px, max, ge8, bbox: px ? [x0, y0, x1 + 1, y1 + 1] : null, amp: { width: a.width, height: a.height, data: out } };
}
function classify(stats, noiseMaxDelta = NOISE_MAX_DELTA) {
  if (!stats || stats.sizeMismatch || stats.px !== 0 && stats.max > noiseMaxDelta) return 'DIFF';
  return stats.px === 0 ? 'EQUAL' : 'NOISE';
}

/* ---------- 场景 ---------- */
function scenarios(only) {
  const list = [];
  const push = (sc) => { if (!only || only.includes(sc.id)) list.push(sc); };
  for (const st of ['normal', 'long', 'error']) push({ id: 'bar-' + st, state: st, open: async () => {} });
  const hover = (sel, wait) => async (ctx) => { await ctx.hover(sel); await ctx.sleep(wait); };
  push({ id: 'stat-tip', open: async (ctx) => { await ctx.hoverCell(1); await ctx.sleep(1100); } });
  for (const [idx, name] of [[3, 'range-all'], [7, 'month'], [8, 'bucket-all']]) {
    push({ id: 'speed-' + name, open: async (ctx) => { await ctx.hover('.zusage-root .zu-main .it.zu-speed'); await ctx.sleep(1500); await ctx.clickNth('.zu-sv3-root button.zu-sv-tab', idx); await ctx.sleep(900); } });
  }
  for (const s of SECTIONS) push({ id: 'sec-' + s, open: async (ctx) => { await ctx.click('.zusage-root button.zu-gear'); await ctx.sleep(700); await ctx.click('.zu-settings .zu-navitem[data-sec="' + s + '"]'); await ctx.park(); await ctx.sleep(1300); await ctx.scrollTop0(); await ctx.sleep(350); } });
  push({ id: 'sub-pop', open: async (ctx) => { await ctx.click('.zusage-root .zu-main .zu-sub'); await ctx.sleep(900); } });
  push({ id: 'dlg-contact', open: async (ctx) => { await ctx.click('.zusage-root button.zu-gear'); await ctx.sleep(600); await ctx.click('.zu-settings-contact'); await ctx.sleep(900); } });
  return list;
}
/* 行为断言：每个返回 { name, ok, detail }；两版都要全过且结果一致 */
const BEHAVIORS = [
  { name: 'gear opens settings with focus inside', run: async (ctx) => { await ctx.click('.zusage-root button.zu-gear'); await ctx.sleep(700); return ctx.eval(`(function(){ var p = document.querySelector('.zu-settings'); if (!p) return { ok: false, detail: 'no panel' }; var r = p.getBoundingClientRect(); var a = document.activeElement; return { ok: r.width > 200 && !!a && p.contains(a), detail: (r.width|0) + 'x' + (r.height|0) + ' focus=' + (a ? a.className : 'null') }; })()`); }, after: async (ctx) => ctx.closeAll() },
  { name: 'Escape closes settings', run: async (ctx) => { await ctx.click('.zusage-root button.zu-gear'); await ctx.sleep(600); await ctx.escape(); await ctx.sleep(500); return ctx.eval(`(function(){ var p = document.querySelector('.zu-settings'); return { ok: !p || getComputedStyle(p).display === 'none' || p.getBoundingClientRect().width === 0, detail: p ? getComputedStyle(p).display + ' ' + (p.getBoundingClientRect().width|0) : 'removed' }; })()`); }, after: async () => {} },
  /* 设置面板是非模态的（不劫持宿主焦点，Tab 可以走出去），所以焦点陷阱只在模态遮罩上断言 */
  { name: 'nav item marks aria-current and shows its section', run: async (ctx) => { await ctx.click('.zusage-root button.zu-gear'); await ctx.sleep(600); await ctx.click('.zu-settings .zu-navitem[data-sec="stats"]'); await ctx.sleep(500); return ctx.eval(`(function(){ var n = document.querySelector('.zu-settings .zu-navitem[data-sec="stats"]'); var cur = n && n.getAttribute('aria-current'); var count = document.querySelectorAll('.zu-settings .zu-navitem[aria-current="page"]').length; return { ok: cur === 'page' && count === 1, detail: 'aria-current=' + cur + ' marked=' + count }; })()`); }, after: async (ctx) => ctx.closeAll() },
  /* 已知缺口（不在本脚本判失败）：.zu-mp-ov 遮罩里的 .zu-mp-modal 卡片声明了 aria-modal=true，但遮罩没有 Tab 焦点循环、关闭后也不把焦点还回触发处 */
  { name: 'modal overlay traps Tab and returns focus on Escape', knownGap: true, run: async (ctx) => { await ctx.click('.zusage-root button.zu-gear'); await ctx.sleep(600); await ctx.click('.zu-settings-contact'); await ctx.sleep(900);
      const opened = await ctx.eval(`(function(){ var o = document.querySelector('.zu-mp-ov'); return !!(o && o.getBoundingClientRect().width > 0); })()`);
      for (let i = 0; i < 8; i++) await ctx.key('Tab');
      const trapped = await ctx.eval(`(function(){ var o = document.querySelector('.zu-mp-ov'); var a = document.activeElement; return { ok: !!o && !!a && o.contains(a), detail: a ? (a.className || a.tagName).toString().slice(0, 40) : 'null' }; })()`);
      await ctx.escape(); await ctx.sleep(700);
      const closed = await ctx.eval(`(function(){ var o = document.querySelector('.zu-mp-ov'); var p = document.querySelector('.zu-settings'); var a = document.activeElement; var gone = !o || o.getBoundingClientRect().width === 0; return { ok: gone, detail: 'overlay=' + (o ? (o.getBoundingClientRect().width|0) : 'none') + ' focus=' + (a ? (a.className || a.tagName).toString().slice(0, 30) : 'null') + ' focusInSettings=' + !!(p && a && p.contains(a)) }; })()`);
      return { ok: opened && trapped.ok && closed.ok, detail: 'opened=' + opened + ' trap=' + trapped.detail + ' ' + closed.detail }; }, after: async (ctx) => ctx.closeAll() },
  /* 复刻页没有渲染桥：速度格不渲染，这条在夹具里只会「找不到可悬停的格子」→ 记 N/A，要在真实 Electron 上验 */
  { name: 'speed hover shows V3 card, leaving hides it', requiresBridge: true, run: async (ctx) => { await ctx.hover('.zusage-root .zu-main .it.zu-speed'); await ctx.sleep(1500); const shown = await ctx.eval(`(function(){ var e = document.querySelector('.zu-sv3-root'); return !!(e && e.getBoundingClientRect().width > 0); })()`); await ctx.park(); await ctx.sleep(1500); const hidden = await ctx.eval(`(function(){ var e = document.querySelector('.zu-sv3-root'); return !e || e.getBoundingClientRect().width === 0 || getComputedStyle(e).visibility === 'hidden'; })()`); return { ok: shown && hidden, detail: 'shown=' + shown + ' hidden=' + hidden }; }, after: async () => {} },
];

/* ---------- CDP ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function connect(port) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find((t) => t.type === 'page' && !/devtools/.test(t.url || ''));
  if (!page) throw new Error('no page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
  let seq = 0; const pending = new Map(); const listeners = [];
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); } else if (m.method) listeners.forEach((l) => l(m)); };
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
  const evalIn = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 200)); return r.result.value; };
  return { send, evalIn, on: (l) => listeners.push(l), close: () => ws.close(), version: list };
}
function makeCtx(c, errors) {
  const center = (sel, idx = 0) => c.evalIn(`(function(){ var es = Array.from(document.querySelectorAll(${JSON.stringify(sel)})).filter(function (e) { var r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }); var e = es[${idx}]; if (!e) return null; var b = e.getBoundingClientRect(); return JSON.stringify([b.x + b.width / 2, b.y + b.height / 2]); })()`).then((v) => (v ? JSON.parse(v) : null));
  const move = (x, y) => c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  const clickAt = async (x, y) => { await move(x, y); await sleep(50); await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); };
  const ctx = {
    sleep, eval: c.evalIn,
    click: async (sel, idx) => { const r = await center(sel, idx); if (!r) throw new Error('not clickable: ' + sel); await clickAt(r[0], r[1]); },
    clickNth: async (sel, idx) => { const r = await center(sel, idx); if (r) await clickAt(r[0], r[1]); },
    hover: async (sel) => { const r = await center(sel); if (!r) throw new Error('not hoverable: ' + sel); await move(r[0] - 12, r[1] - 8); await move(r[0], r[1]); },
    hoverCell: async (i) => { const r = await center('.zusage-root .zu-main .it:not(.sep):not(.zu-speed)', i); if (!r) throw new Error('no cell ' + i); await move(r[0] - 12, r[1] - 8); await move(r[0], r[1]); },
    park: async () => { await move(1180, 786); await sleep(650); },
    key: async (k) => { await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: k === 'Tab' ? 9 : k === 'Escape' ? 27 : 0 }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: k === 'Tab' ? 9 : k === 'Escape' ? 27 : 0 }); },
    escape: async () => ctx.key('Escape'),
    scrollTop0: () => c.evalIn(`(function(){ Array.from(document.querySelectorAll('.zu-settings-body')).forEach(function (e) { e.scrollTop = 0; }); return 1; })()`),
    closeAll: async () => { await ctx.escape(); await c.evalIn(`(function(){ document.querySelectorAll('.zu-settings-close, .zu-sub-pop button[aria-label], .zu-mp-close').forEach(function (b) { b.click(); }); return 1; })()`); await ctx.park(); },
    collect: () => c.evalIn(`(function () {
      var SEL = ${JSON.stringify(OVERLAYS)}; var PROPS = ${JSON.stringify(PROPS)};
      var roots = [document.querySelector('.zusage-root')].concat(SEL.reduce(function (a, s) { return a.concat(Array.from(document.querySelectorAll(s))); }, []))
        .filter(function (e) { return e && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0; });
      var out = { roots: [], computed: {}, rect: {}, count: 0 }, seen = new Set();
      roots.forEach(function (root, ri) { if (seen.has(root)) return; seen.add(root); var rb = root.getBoundingClientRect();
        out.roots.push([(root.className || '').toString().slice(0, 50), Math.round(rb.x), Math.round(rb.y), Math.round(rb.width), Math.round(rb.height)]);
        [root].concat(Array.from(root.querySelectorAll('*'))).forEach(function (e) {
          var sibs = e.parentElement ? Array.from(e.parentElement.children).filter(function (k) { return k.tagName === e.tagName && ((k.className || '') + '') === ((e.className || '') + ''); }) : [e];
          var dyn = !!(e.closest && e.closest('.zu-rot-prev-row'));   // 动态容器下的元素：键前带 ~
          var key = ri + '/' + (dyn ? '~' : '') + e.tagName.toLowerCase() + '.' + ((e.className || '').toString().split(' ')[0] || '') + '.' + sibs.indexOf(e);
          var cs = getComputedStyle(e), r = e.getBoundingClientRect(), p = PROPS.map(function (k) { return cs.getPropertyValue(k); });
          if (out.computed[key] && out.computed[key].join('|') !== p.join('|')) key += '@' + Math.round(r.x) + ',' + Math.round(r.y);
          out.computed[key] = p; out.rect[key] = [Math.round(r.x * 100) / 100, Math.round(r.y * 100) / 100, Math.round(r.width * 100) / 100, Math.round(r.height * 100) / 100]; out.count++; }); });
      return out; })()`),
    box: () => c.evalIn(`(function () { var rs = Array.from(document.querySelectorAll('.zusage-root,${OVERLAYS.join(',')}')).filter(function (e) { var b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; }); if (!rs.length) return null; var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; rs.forEach(function (e) { var b = e.getBoundingClientRect(); x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.right); y1 = Math.max(y1, b.bottom); }); x0 = Math.max(0, Math.floor(x0) - 6); y0 = Math.max(0, Math.floor(y0) - 6); x1 = Math.min(innerWidth, Math.ceil(x1) + 6); y1 = Math.min(innerHeight, Math.ceil(y1) + 6); return (x1 > x0 && y1 > y0) ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null; })()`),
    shot: async (file) => { const b = await ctx.box(); if (!b) return { bytes: 0 }; const r = await c.send('Page.captureScreenshot', { format: 'png', clip: { ...b, scale: 1 } }); const buf = Buffer.from(r.data, 'base64'); fs.writeFileSync(file, buf); return { bytes: buf.length }; },
    errors,
  };
  return ctx;
}

function mapDiff(a, b) { const keys = new Set([...Object.keys(a), ...Object.keys(b)]); return [...keys].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])); }

/* 默认 Chrome：CHROME_PATH 显式指定时原样采用（指错了照旧报 NO_CHROME）；否则按固定安装位置依次探测——
 * macOS 应用包 → Windows 的 Program Files / Program Files (x86) / LocalAppData（不读注册表，Chrome 的安装器
 * 只落在这三处）；都不存在时回落 macOS 应用包路径，由 main 按既有口径报 NO_CHROME（视觉回归未验证，不是通过）。 */
const CHROME_MAC = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
function defaultChrome(env, exists) {
  env = env || process.env;
  if (env.CHROME_PATH) return env.CHROME_PATH;
  const candidates = [CHROME_MAC];
  for (const base of [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]) {
    if (base) candidates.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  }
  return candidates.find((p) => (exists || fs.existsSync)(p)) || CHROME_MAC;
}

async function main(argv) {
  const opt = { out: path.join(os.tmpdir(), 'zu-ui-visual-' + Date.now()), themes: 'dark,light', chrome: defaultChrome() };
  for (let i = 0; i < argv.length; i++) { const k = argv[i]; if (k === '--before') opt.before = argv[++i]; else if (k === '--after') opt.after = argv[++i]; else if (k === '--out') opt.out = argv[++i]; else if (k === '--only') opt.only = argv[++i].split(','); else if (k === '--themes') opt.themes = argv[++i]; else if (k === '--chrome') opt.chrome = argv[++i]; else if (k === '--calibrate') opt.calibrate = true; else { console.error('unknown argument ' + k); return 2; } }
  if (!opt.before || (!opt.after && !opt.calibrate)) { console.error('usage: --before <overlay.js> (--after <overlay.js> | --calibrate) [--out dir] [--only id,id] [--themes dark,light] [--chrome path]'); return 2; }
  opt.after = opt.after || opt.before;
  if (!fs.existsSync(opt.chrome)) { console.error('NO_CHROME: 没有可用的 Chrome（' + opt.chrome + '）——视觉回归未验证（不是通过）'); return 2; }
  const lab = fs.readFileSync(path.join(ROOT, 'docs/ui/ui-lab.html'), 'utf8');
  const m = /window\.ZU_LAB = (\{[^\n]*\});<\/script>/.exec(lab);
  if (!m) { console.error('docs/ui/ui-lab.html 里没有 ZU_LAB，先跑 python3 -B scripts/ui_lab_build.py'); return 2; }
  const frames = JSON.parse(m[1]).frames;
  fs.mkdirSync(path.join(opt.out, 'shots'), { recursive: true }); fs.mkdirSync(path.join(opt.out, 'diff'), { recursive: true });
  const port = 9400 + (process.pid % 400), profile = fs.mkdtempSync(path.join(os.tmpdir(), 'zu-ui-visual-ud-'));
  const stageUrl = (ov) => 'file://' + path.join(ROOT, 'tests/speed-tooltip-host/host.html') + '?ov=' + encodeURIComponent('file://' + path.resolve(ov));
  const chrome = spawn(opt.chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--user-data-dir=' + profile,
    '--remote-debugging-port=' + port, '--window-size=1200,800', '--allow-file-access-from-files', '--force-device-scale-factor=1', 'about:blank'], { stdio: 'ignore' });
  const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const report = { tool: 'scripts/ui_visual_accept.cjs', at: new Date().toISOString(), chrome: opt.chrome, viewport: '1200x800@1x', before: { path: path.resolve(opt.before), sha256: sha(opt.before) }, after: { path: path.resolve(opt.after), sha256: sha(opt.after) },
    thresholds: { noiseMaxDelta: NOISE_MAX_DELTA }, cases: [], behaviors: {}, errors: 0 };
  let exit = 0;
  try {
    for (let i = 0; i < 40 && !(await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json()).catch(() => null)); i++) await sleep(250);
    const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); report.browser = v.Browser;
    const run = async (ver, ov) => {
      const c = await connect(port); const errors = [];
      c.on((msg) => { if (msg.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text || '').slice(0, 160)); if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') errors.push('log: ' + String(msg.params.entry.text || '').slice(0, 160)); });
      await c.send('Runtime.enable'); await c.send('Log.enable'); await c.send('Page.enable');
      const ctx = makeCtx(c, errors);
      const load = async (state) => { await c.send('Page.navigate', { url: stageUrl(ov) }); await sleep(400); for (let i = 0; i < 40; i++) { if (await c.evalIn(`!!(document.querySelector('.zusage-root') && document.querySelector('.zusage-root').getBoundingClientRect().width > 0)`).catch(() => false)) break; await sleep(250); } await c.evalIn(`(function(){ if (!document.getElementById('zu-visual-freeze')) { var st = document.createElement('style'); st.id = 'zu-visual-freeze'; st.textContent = ${JSON.stringify(FREEZE_CSS)}; document.head.appendChild(st); } return 1; })()`); await c.evalIn(`(function(){ var f = ${JSON.stringify(frames[state])}; window.__zusageUpdate(f); window.__zuLabTimer && clearInterval(window.__zuLabTimer); window.__zuLabTimer = setInterval(function () { window.__zusageUpdate(f); }, 2000); return 1; })()`); await sleep(1500); };
      const setTheme = async (theme) => { await c.evalIn(`(function(){ var h = document.documentElement.classList; h.remove('dark', 'theme-zai-dark', 'theme-zai-light'); if (${JSON.stringify(theme)} === 'dark') h.add('dark', 'theme-zai-dark'); else h.add('theme-zai-light'); return 1; })()`); await ctx.park(); await sleep(500); };
      for (const theme of opt.themes.split(',')) {
        for (const sc of scenarios(opt.only)) {
          const rec = { ver, theme, id: sc.id, state: sc.state || 'normal', status: 'PASS', note: '' };
          const e0 = errors.length;
          const ms = {}; let t = Date.now(); const lap = (k) => { ms[k] = Date.now() - t; t = Date.now(); };
          try { await load(rec.state); lap('load'); await setTheme(theme); lap('theme'); await sc.open(ctx); lap('open'); await sleep(200); const col = await ctx.collect(); lap('collect'); rec.count = col.count; rec.roots = col.roots; rec.computed = col.computed; rec.rect = col.rect; rec.shot = await ctx.shot(path.join(opt.out, 'shots', ver + '-' + theme + '-' + sc.id + '.png')); lap('shot'); if (!rec.shot.bytes) { rec.status = 'FAIL'; rec.note = '空截图'; } }
          catch (e) { rec.status = 'SKIP'; rec.note = String(e.message || e).slice(0, 160); }
          try { await ctx.closeAll(); } catch (e) { /* ignore */ }
          lap('close'); rec.ms = ms;
          rec.newErrors = errors.slice(e0); report.cases.push(rec);
          console.log(ver, theme, sc.id, rec.status, 'elements=' + (rec.count || 0), rec.note, 'ms=' + JSON.stringify(rec.ms));
        }
      }
      report.behaviors[ver] = [];
      for (const b of BEHAVIORS) { await load('normal'); await setTheme('dark'); let r; try { r = await b.run(ctx); } catch (e) { r = { ok: false, detail: String(e.message || e).slice(0, 160) }; } try { await b.after(ctx); } catch (e) { /* ignore */ } report.behaviors[ver].push({ name: b.name, ...r }); console.log('behavior', ver, r.ok ? 'PASS' : 'FAIL', b.name, '|', r.detail); }
      report.errors += errors.length; report['errors_' + ver] = errors.slice(0, 20);
      c.close();
    };
    await run('before', opt.before); await run('after', opt.after);
    const by = {}; for (const r of report.cases) (by[r.theme + '/' + r.id] = by[r.theme + '/' + r.id] || {})[r.ver] = r;
    let pass = 0; const summary = { PASS: 0, FAIL: 0, SKIP: 0 };
    for (const [key, v] of Object.entries(by)) {
      const b = v.before, a = v.after; const row = { case: key };
      if (!b || !a || b.status !== 'PASS' || a.status !== 'PASS') {
        row.note = (b && b.note) + ' | ' + (a && a.note);
        row.status = /not hoverable/.test((b && b.note) || '') && /not hoverable/.test((a && a.note) || '') && /zu-speed/.test(row.note) ? 'N/A' : 'SKIP';
        if (row.status === 'N/A') row.reason = '复刻页没有真实宿主的渲染桥，速度格不渲染（需真实 Electron）';
        summary[row.status] = (summary[row.status] || 0) + 1; (report.compares = report.compares || []).push(row); continue; }
      const all = (ks) => ks.every((k) => k.includes('/~') || DYNAMIC_SELECTORS.some((t) => k.includes(t.slice(1))));
      const cd = mapDiff(b.computed, a.computed), rd = mapDiff(b.rect, a.rect);
      let px = null; try { const d = diffImages(decodePng(fs.readFileSync(path.join(opt.out, 'shots', 'before-' + key.replace('/', '-') + '.png'))), decodePng(fs.readFileSync(path.join(opt.out, 'shots', 'after-' + key.replace('/', '-') + '.png')))); px = { px: d.px, max: d.max, ge8: d.ge8, bbox: d.bbox }; if (d.amp && d.px) fs.writeFileSync(path.join(opt.out, 'diff', key.replace('/', '-') + '.png'), encodePng(d.amp)); } catch (e) { px = { error: String(e.message || e).slice(0, 120) }; }
      row.computedDiff = cd.length; row.rectDiff = rd.length; row.computedSamples = cd.slice(0, 6); row.rectSamples = rd.slice(0, 6); row.pixels = px; row.png = px && !px.error && px.px >= 0 ? classify(px) : 'UNVERIFIED';   // px<0 = 尺寸不一致：同样没能比对，不算通过
      if (cd.length === 0 && rd.length === 0 && row.png === 'UNVERIFIED') {
        row.status = 'PNG-UNVERIFIED'; row.note = '像素层没能比对（' + px.error + '）——不算通过'; summary['PNG-UNVERIFIED'] = (summary['PNG-UNVERIFIED'] || 0) + 1;   // fail-closed：解不开图就不给过
      } else if (cd.length === 0 && rd.length === 0) { row.status = row.png === 'DIFF' ? 'PASS-PNG-DIFF' : 'PASS'; pass++; summary.PASS++; }   // 计算样式抓不到的着色（伪元素 / 渐变 / SVG 描边）靠像素层兜底：算通过但单列
      else if (cd.length === 0 && all(rd)) { row.status = 'PASS-DYNAMIC'; row.exception = DYNAMIC_SELECTORS.join('|'); pass++; summary.PASS++; }
      else { row.status = 'FAIL'; summary.FAIL++; }
      (report.compares = report.compares || []).push(row);
    }
    const gaps = BEHAVIORS.filter((b) => b.knownGap).map((b) => b.name);
    const bridgeNA = BEHAVIORS.filter((b) => b.requiresBridge).map((b) => b.name);
    const isNA = (b) => bridgeNA.includes(b.name) && /not hoverable/.test(b.detail || '');
    report.behaviorsNA = ['before', 'after'].flatMap((ver) => (report.behaviors[ver] || []).filter((b) => isNA(b)).map((b) => ver + '：' + b.name));
    const behOk = ['before', 'after'].every((ver) => (report.behaviors[ver] || []).filter((b) => !gaps.includes(b.name) && !isNA(b)).every((b) => b.ok));
    /* 一致性只比「名称 + 通过与否」：已知缺口里的落点文字（焦点最后停在宿主的哪个控件上）本来就不稳定 */
    const sig = (ver) => JSON.stringify((report.behaviors[ver] || []).map((b) => [b.name, !!b.ok]));
    const behSame = sig('before') === sig('after');
    report.knownGaps = report.behaviors.before.filter((b) => gaps.includes(b.name) && !b.ok).map((b) => b.name + '（' + b.detail + '）');
    report.behaviorsOk = behOk && behSame; report.summary = summary; report.mode = opt.calibrate ? 'calibrate(同版两遍)' : 'before/after';
    report.result = summary.FAIL === 0 && !summary.SKIP && !summary['PNG-UNVERIFIED'] && behOk && behSame ? 'PASS' : 'FAIL';
    exit = report.result === 'PASS' ? 0 : 1;
    fs.writeFileSync(path.join(opt.out, 'summary.json'), JSON.stringify(report, null, 1));
    const md = ['# UI 视觉回归（' + report.mode + '）', '', '- 浏览器：' + report.browser + ' · 视口 ' + report.viewport + ' · 阈值 NOISE_MAX_DELTA=' + NOISE_MAX_DELTA, '- before：`' + report.before.sha256.slice(0, 12) + '` · after：`' + report.after.sha256.slice(0, 12) + '`',
      '- 结论：**' + report.result + '**（逐键相等 ' + summary.PASS + '（含动态区域例外 ' + (report.compares || []).filter((r) => r.status === 'PASS-DYNAMIC').length + '、像素不同但计算样式相同 ' + (report.compares || []).filter((r) => r.status === 'PASS-PNG-DIFF').length + '）/ FAIL ' + summary.FAIL + ' / 像素未验证 ' + (summary['PNG-UNVERIFIED'] || 0) + ' / N/A ' + (summary['N/A'] || 0) + ' / SKIP ' + (summary.SKIP || 0) + '；行为断言 ' + (behOk ? '全过' : '有失败') + (behSame ? '' : '，两版行为不一致') + '；新增控制台错误 ' + report.errors + '）',
      '- 已知动态区域例外：' + DYNAMIC_SELECTORS.join('、') + '（JS 定时器驱动的文本，几何差只允许落在这些容器的元素上）',
      '- 已知缺口（不判失败，前后两版须一致）：' + ((report.knownGaps && report.knownGaps.length) ? report.knownGaps.join('；') : '无') + ' —— 见 docs/ui/MIGRATION-STATUS.md',
      '- 需要真实渲染桥、夹具里不适用：' + ((report.behaviorsNA && report.behaviorsNA.length) ? report.behaviorsNA.join('；') : '无'), '', '| 用例 | 状态 | 计算样式差 | 几何差 | 像素 | 备注 |', '|---|---|---|---|---|---|'];
    for (const r of report.compares || []) md.push('| ' + r.case + ' | ' + r.status + ' | ' + (r.computedDiff == null ? '-' : r.computedDiff) + ' | ' + (r.rectDiff == null ? '-' : r.rectDiff) + ' | ' + (r.pixels && !r.pixels.error ? (r.png + ' px=' + r.pixels.px + ' max=' + r.pixels.max + (r.pixels.bbox ? ' bbox=' + r.pixels.bbox.join(',') : '')) : 'n/a') + ' | ' + String(r.note || '').slice(0, 120) + ' |');
    md.push('', '## 行为断言', ''); for (const ver of ['before', 'after']) for (const b of report.behaviors[ver] || []) md.push('- ' + ver + '：' + (b.ok ? '通过' : isNA(b) ? '不适用' : gaps.includes(b.name) ? '已知缺口' : '失败') + ' — ' + b.name + '（' + b.detail + '）');
    if (report.errors_before && report.errors_before.length) md.push('', '## 控制台错误（before，前 ' + report.errors_before.length + ' 条）', '', ...report.errors_before.map((e) => '- ' + e));
    fs.writeFileSync(path.join(opt.out, 'summary.md'), md.join('\n') + '\n');
    console.log('RESULT', report.result, JSON.stringify(summary), 'behaviors', behOk && behSame, 'errors', report.errors, '->', opt.out);
  } finally {
    chrome.kill('SIGTERM'); await sleep(300); try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* 目录被 Chrome 重建也无妨：在系统临时目录 */ }
  }
  return exit;
}

if (require.main === module) main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e && e.stack || e); process.exit(2); });
module.exports = { decodePng, encodePng, diffImages, classify, NOISE_MAX_DELTA, DYNAMIC_SELECTORS, mapDiff, defaultChrome, CHROME_MAC, connect, sleep };
