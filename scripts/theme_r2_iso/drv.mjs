/* Theme R2 isolated instance · single-step driver (identity-checked, CDP 9405 only).
 *
 * Usage:
 *   node drv.mjs eval '<expression>'        main-world evaluate, JSON out
 *   node drv.mjs ieval '<expression>'       isolated-world (theme packages) evaluate
 *   node drv.mjs click '<selector>'         in-page el.click() (scrollIntoView first)
 *   node drv.mjs mclick '<selector>'        trusted mouse click (clickCount=1, button:left release)
 *   node drv.mjs mxy <x> <y>                trusted mouse click at raw viewport coordinates
 *   node drv.mjs bytext '<text>'            trusted click first visible button/menuitem starting with text
 *   node drv.mjs texts                      list visible buttons/menuitems (testid|text)
 *   node drv.mjs key <Name>                 trusted key (Escape/Enter/ArrowDown/…)
 *   node drv.mjs type '<text>'              Input.insertText
 *   node drv.mjs shot <out.png> [x y w h]   CDP screenshot (cross-check only)
 *   node drv.mjs sysshot <out.png>          system screencapture of the instance window (primary)
 *   node drv.mjs wheel <x> <y> <dy>         trusted mouse wheel scroll
 *   node drv.mjs wait <ms>
 *
 * Every invocation reconnects and re-runs the identity preflight (fail closed).
 */
import { connect, sleep } from './cdp.mjs';
import * as identity from './identity.mjs';
import { shotWindow } from './shots.mjs';

const [op, a, b, c, d, e] = process.argv.slice(2);
const cdp = await connect(identity.EXPECTED.port, { expected: identity.EXPECTED, log: () => {} });
let out = null;
if (op === 'eval') out = await cdp.evaluate(a);
else if (op === 'ieval') {
  await cdp.refreshContexts();
  const ctx = await cdp.themeContextId();
  if (!ctx) out = { __error: 'no theme world (no theme instance active?)' };
  else out = await cdp.evaluate(a, { contextId: ctx });
} else if (op === 'click') {
  out = await cdp.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(a)}); if (!el) return 'missing ' + ${JSON.stringify(a)}; el.scrollIntoView({ block: 'nearest' }); el.click(); return 'clicked ' + ${JSON.stringify(a)}; })()`);
} else if (op === 'mclick') out = await cdp.trustedClick(a);
else if (op === 'mxy') {
  const x = Number(a), y = Number(b);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  out = { ok: true, at: [x, y] };
}
else if (op === 'bytext') out = await cdp.trustedClickText(a);
else if (op === 'texts') {
  out = await cdp.evaluate(`Array.from(document.querySelectorAll('button, [role=menuitem], [role=option], [role=tab]')).filter((x) => x.offsetParent !== null).map((b) => ((b.getAttribute('data-testid') || '') + '|' + (b.textContent || '').trim().slice(0, 24)))`);
} else if (op === 'key') {
  await cdp.key(a);
  out = 'key ' + a;
} else if (op === 'type') {
  await cdp.insertText(a);
  out = 'typed ' + a.length + ' chars';
} else if (op === 'shot') {
  const clip = b !== undefined && b !== '' ? { x: Number(b), y: Number(c), width: Number(d), height: Number(e) } : undefined;
  out = await cdp.cdpShot(a, clip);
} else if (op === 'sysshot') {
  out = await shotWindow(a, identity.EXPECTED.port);
} else if (op === 'wheel') {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Number(a), y: Number(b), deltaX: 0, deltaY: Number(c) });
  out = { wheeled: [Number(a), Number(b)], dy: Number(c) };
} else if (op === 'wait') {
  await sleep(Number(a));
  out = 'waited ' + a;
} else {
  console.error('unknown op ' + op);
  cdp.close();
  process.exit(2);
}
cdp.close();
process.stdout.write(JSON.stringify(out) + '\n');
