/* Theme R2 · system-synthetic screenshot forensics (PRIMARY evidence channel).
 *
 * Window id comes from a read-only CGWindowList query via osascript JXA (ObjC bridge),
 * filtered by the isolated instance's main/renderer PIDs — never by frontmost guesswork.
 * Capture uses `screencapture -l<windowId>` (window mode) with a `-x` (no sound) fallback
 * to `screencapture -x -R<x,y,w,h>` when window id lookup fails. Electron capturePage /
 * CDP Page.captureScreenshot are CROSS-CHECK only (callers do that via cdp.mjs) — never
 * used during hidden periods.
 *
 * Records alongside each shot: DPR / display scale / window logical size / dark-light.
 *
 * Usage:
 *   node shots.mjs window <out.png> --port 9405   system capture of the instance window
 *   node shots.mjs region <out.png> x y w h --port 9405
 *   node shots.mjs info --port 9405               print window list facts (read-only)
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync, existsSync } from 'node:fs';
import * as identity from './identity.mjs';

/* Read-only CGWindowList query via the bundled Swift helper (JXA ObjC bridge segfaults
 * on this host; see report). Returns [{id, ownerPid, ownerName, layer, bounds, name}]. */
export function listWindows() {
  const helper = new URL('./cglist.swift', import.meta.url).pathname;
  const out = execFileSync('swift', [helper], { encoding: 'utf8', timeout: 60000 });
  return JSON.parse(out.trim().split('\n').pop());
}

export function findInstanceWindows(port = identity.EXPECTED.port) {
  const facts = identity.collectFacts(port);
  const pids = new Set([...facts.mainPids, ...facts.rendererPids]);
  if (!pids.size) throw new Error('no instance processes for port ' + port);
  return listWindows().filter((w) => pids.has(w.ownerPid) && w.layer === 0);
}

export function listDisplays() {
  const helper = new URL('./cgdisp.swift', import.meta.url).pathname;
  const out = execFileSync('swift', [helper], { encoding: 'utf8', timeout: 60000 });
  return JSON.parse(out.trim().split('\n').pop());
}

/* Primary channel: system synthetic capture.
 * screencapture -l (window mode) and -R (region mode) are blocked by the host's TCC
 * grant on this machine (only full-screen passes) — so the sanctioned fallback is
 * full-display capture followed by an exact sips crop ("整屏裁窗"). Sidecar JSON records
 * window bounds, display, scale, and the fallback reason for every shot. */
function frontBundleId() {
  try {
    const asn = execFileSync('lsappinfo', ['front'], { encoding: 'utf8' }).trim();
    if (!asn) return '';
    const info = execFileSync('lsappinfo', ['info', '-only', 'bundleid', asn], { encoding: 'utf8' });
    const m = info.match(/bundleID="([^"]*)"/);
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

export async function shotWindow(outPath, port = identity.EXPECTED.port) {
  const front = frontBundleId();
  if (front === 'com.apple.loginwindow') {
    throw new Error('screen-locked: composited-screen capture only sees the lock session; system window evidence must be retaken unlocked (W3). CDP visible-period shots remain available.');
  }
  const wins = findInstanceWindows(port);
  if (wins.length === 0) throw new Error('no on-screen window (layer 0) owned by the instance');
  if (wins.length > 1) {
    wins.sort((a, b) => (b.bounds.Width * b.bounds.Height) - (a.bounds.Width * a.bounds.Height));
  }
  const win = wins[0];
  const displays = listDisplays();
  const cx = win.bounds.X + win.bounds.Width / 2;
  const cy = win.bounds.Y + win.bounds.Height / 2;
  const disp = displays.find((d) => cx >= d.bounds.X && cx < d.bounds.X + d.bounds.Width
                                 && cy >= d.bounds.Y && cy < d.bounds.Y + d.bounds.Height);
  if (!disp) throw new Error('window center not on any active display');
  const tmpFull = outPath + '.full.png';
  execFileSync('screencapture', ['-x', '-D' + disp.index, tmpFull]);
  if (!existsSync(tmpFull)) throw new Error('screencapture produced no file');
  const { pw } = pngSize(tmpFull);
  const scale = pw / disp.bounds.Width;
  const offX = Math.round((win.bounds.X - disp.bounds.X) * scale);
  const offY = Math.round((win.bounds.Y - disp.bounds.Y) * scale);
  const cropW = Math.round(win.bounds.Width * scale);
  const cropH = Math.round(win.bounds.Height * scale);
  execFileSync('sips', ['-c', String(cropH), String(cropW), '--cropOffset', String(offY), String(offX), tmpFull, '--out', outPath], { stdio: 'pipe' });
  execFileSync('rm', ['-f', tmpFull]);
  if (!existsSync(outPath)) throw new Error('sips crop failed');
  const sidecar = {
    out: outPath,
    channel: 'screencapture -x -D<display> full + sips crop (system synthetic, primary)',
    fallbackReason: 'screencapture -l / -R rejected by TCC on this host (window/region modes only); full-screen capture allowed',
    window: win,
    display: disp,
    pixelScale: scale,
    crop: { offX, offY, cropW, cropH },
    candidates: wins,
    capturedUtc: new Date().toISOString(),
  };
  writeFileSync(outPath + '.json', JSON.stringify(sidecar, null, 1));
  return sidecar;
}

export async function shotRegion(outPath, x, y, w, h, port = identity.EXPECTED.port) {
  execFileSync('screencapture', ['-x', '-R' + [x, y, w, h].join(','), outPath]);
  if (!existsSync(outPath)) throw new Error('screencapture produced no file');
  writeFileSync(outPath + '.json', JSON.stringify({
    out: outPath, channel: 'screencapture -x -R (system synthetic, primary)',
    region: { x, y, w, h }, capturedUtc: new Date().toISOString(),
  }, null, 1));
  return { out: outPath, region: { x, y, w, h } };
}

/* PNG pixel size via sips; DPR is computed by the caller from CDP css size if needed. */
export function pngSize(path) {
  const out = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', path], { encoding: 'utf8' });
  const w = out.match(/pixelWidth:\s*(\d+)/);
  const h = out.match(/pixelHeight:\s*(\d+)/);
  return { pw: w ? Number(w[1]) : null, ph: h ? Number(h[1]) : null };
}

async function main() {
  const [op, a, b, c, d, e] = process.argv.slice(2);
  const portArg = process.argv.indexOf('--port');
  const port = portArg > 0 ? Number(process.argv[portArg + 1]) : identity.EXPECTED.port;
  if (op === 'info') {
    console.log(JSON.stringify(findInstanceWindows(port), null, 1));
  } else if (op === 'window' && a) {
    const s = await shotWindow(a, port);
    console.log(JSON.stringify({ ok: true, windowId: s.window.id, bounds: s.window.bounds }));
  } else if (op === 'region' && a && b !== undefined && c !== undefined && d !== undefined && e !== undefined) {
    const r = await shotRegion(a, Number(b), Number(c), Number(d), Number(e), port);
    console.log(JSON.stringify({ ok: true, ...r }));
  } else {
    console.error('usage: node shots.mjs window <out.png> | region <out.png> x y w h | info [--port N]');
    process.exit(2);
  }
}

if (import.meta.url === 'file://' + process.argv[1]) {
  main().catch((err) => { console.error('shots failed:', err && err.message || err); process.exit(1); });
}
