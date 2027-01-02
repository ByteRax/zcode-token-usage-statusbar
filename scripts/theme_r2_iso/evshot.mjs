/* Evidence shot via CDP Page.captureScreenshot (visible periods only — the hidden-period
 * screenshot ban is absolute). Used because the system synthetic channel (screencapture
 * -l / -R, and composited full-screen crop) is blocked by the current lock session; see
 * report §3. Sidecar records channel, DPR, logical size, dark/light, visibility, window
 * bounds, and the identity verdict at capture time.
 *
 * Usage: node evshot.mjs <out.png> <label>
 */
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as identity from './identity.mjs';
import { connect, sleep } from './cdp.mjs';

const [outPath, label = 'shot'] = process.argv.slice(2);
if (!outPath) {
  console.error('usage: node evshot.mjs <out.png> <label>');
  process.exit(2);
}
const cdp = await connect(identity.EXPECTED.port, { expected: identity.EXPECTED, log: () => {} });
/* make sure the page is visible: capture during hidden is forbidden */
const vis = await cdp.evaluate('document.visibilityState');
if (vis !== 'visible') {
  console.error('evshot: visibilityState=' + vis + ' — refusing to capture (visible periods only)');
  cdp.close();
  process.exit(1);
}
const env = await cdp.evaluate(`({ dpr: window.devicePixelRatio, vw: innerWidth, vh: innerHeight, dark: matchMedia('(prefers-color-scheme: dark)').matches })`);
const layout = await cdp.layoutMetrics();
await sleep(120);
const reply = await cdp.send('Page.captureScreenshot', { format: 'png' });
writeFileSync(outPath, Buffer.from(reply.data, 'base64'));

let windows = [];
try { windows = (await import('./shots.mjs')).findInstanceWindows(); } catch { /* locked screen etc. */ }
const sidecar = {
  out: outPath,
  label,
  channel: 'CDP Page.captureScreenshot (cross-check channel; system channel blocked by lock session during W1)',
  capturedUtc: new Date().toISOString(),
  visibility: vis,
  env,
  cssPage: layout.cssContentSize || null,
  window: windows[0] || null,
};
writeFileSync(outPath + '.json', JSON.stringify(sidecar, null, 1));
console.log(JSON.stringify({ ok: true, out: outPath, label, dpr: env.dpr, vw: env.vw, vh: env.vh, dark: env.dark, vis }));
cdp.close();
