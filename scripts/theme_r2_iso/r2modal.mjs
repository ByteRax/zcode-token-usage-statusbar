/* A07W3B · R2 regression: SnowTale "自定义配置" dialog across real hide/restore cycles.
 * Scenario (per task brief): dialog open -> real minimize -> restore, x3 cycles; then
 * close the dialog and re-open once -> slot fields must equal the cold-start count (48
 * in W3). FrostRink dialog on the same path is the control (unaffected by the defect).
 * Hidden periods carry ZERO CDP/page traffic: minimize/restore go through the loopback
 * inspector (pid-guarded BrowserWindow API), waits are external sleeps.
 *
 * Usage: node r2modal.mjs <out-dir> [cycles=3]
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import * as identity from './identity.mjs';
import { inspectorPort } from './roots.mjs';
import { connect, sleep } from './cdp.mjs';

const outDir = process.argv[2] || '.';
const cycles = Number(process.argv[3] || 3);
mkdirSync(outDir, { recursive: true });
const cdp = await connect(identity.EXPECTED.port, { expected: identity.EXPECTED, log: () => {} });

const evalJson = async (expr) => {
  const r = await cdp.evaluate(expr);
  if (r && r.__error) throw new Error('eval: ' + JSON.stringify(r.__error).slice(0, 160));
  return r;
};
const shot = async (name) => {
  const vis = await cdp.evaluate('document.visibilityState');
  if (vis !== 'visible') throw new Error('hidden — refusing capture');
  const reply = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const p = outDir + '/' + name + '.png';
  writeFileSync(p, Buffer.from(reply.data, 'base64'));
  return p;
};
const COUNT = `(() => {
  const dlg = document.querySelector(".zu-theme-cfg");
  if (!dlg) return { open: false };
  const els = Array.from(dlg.querySelectorAll("input, select, textarea"));
  const vis = els.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
  const slots = Array.from(dlg.querySelectorAll("[data-cfg-slot], .zu-theme-cfg-slot"));
  return { open: true, fields: els.length, visibleFields: vis.length, slots: slots.length, emptySlots: slots.filter((s) => !s.childElementCount).length, title: ((dlg.querySelector("h3,h2,[class*=title]") || {}).textContent || "").trim() };
})()`;
const openDialog = (tid) => `(() => {
  const b = document.querySelector('[data-theme-config="${tid}"]');
  if (!b) return 'no-button';
  b.scrollIntoView({ block: 'center' });
  const r = b.getBoundingClientRect();
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: r.width };
})()`;
const closeDialog = `(() => { const x = document.querySelector(".zu-theme-cfg .zu-theme-cfg-close"); if (!x) return 'no-close'; x.click(); return 'closed'; })()`;

/* loopback inspector, pid-guarded (same fail-closed contract as collect.mjs) */
async function winCtl(expectedMainPid) {
  if (inspectorPort() === 9229) throw new Error('refusing 9229');
  const targets = await (await fetch('http://127.0.0.1:' + inspectorPort() + '/json')).json();
  const node = targets.find((t) => t.type === 'node');
  const ws = new WebSocket(node.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('inspector ws error')); });
  let seq = 0; const pending = new Map();
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const evRaw = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: 'JSON.stringify((function(){ ' + expr + ' })())', returnByValue: true });
    const v = r.result && r.result.result ? r.result.result.value : null;
    try { return v === null ? null : JSON.parse(v); } catch { return v; }
  };
  const pid = Number(await evRaw('return process.pid;'));
  if (pid !== Number(expectedMainPid)) { ws.close(); throw new Error('inspector pid mismatch (fail closed)'); }
  if ((await evRaw('return String(process.type);')) !== 'browser') { ws.close(); throw new Error('not browser process'); }
  return {
    minimize: async () => evRaw('const e = process.mainModule ? process.mainModule.require("electron") : require("electron"); const w = e.BrowserWindow.getAllWindows()[0]; w.minimize(); return JSON.stringify({ min: w.isMinimized() });'),
    restore: async () => evRaw('const e = process.mainModule ? process.mainModule.require("electron") : require("electron"); const w = e.BrowserWindow.getAllWindows()[0]; w.restore(); return JSON.stringify({ min: w.isMinimized(), visible: w.isVisible() });'),
    close: () => { try { ws.close(); } catch { } },
  };
}

const facts = identity.collectFacts(identity.EXPECTED.port);
const win = await winCtl(facts.mainPids[0]);
const log = { cycles: [], closeReopen: {}, frostrinkControl: {} };

const trustedClick = async (pos) => {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', buttons: 0, clickCount: 1 });
};

/* open SnowTale dialog (trusted click), record cold-start fields */
let pos = await evalJson(openDialog('snowtale'));
if (pos.w === 0) throw new Error('snowtale config button not visible');
await trustedClick(pos);
await sleep(1200);
const cold = await evalJson(COUNT);
log.coldStart = cold;
log.coldShot = await shot('r2-01-snowtale-cold-dialog');
if (!cold.open || cold.fields === 0) throw new Error('cold dialog already empty — scenario broken');

/* cycles: dialog stays open; hide (real minimize) -> 2s silent -> restore -> verify */
for (let i = 1; i <= cycles; i++) {
  await win.minimize();
  await sleep(2000); /* hidden, zero traffic */
  await win.restore();
  await sleep(1200);
  const vis = await cdp.evaluate('document.visibilityState');
  const st = await evalJson(COUNT);
  log.cycles.push({ cycle: i, visAfterRestore: vis, ...st });
  await shot('r2-cycle-' + i + '-after-restore');
  await sleep(600);
}

/* close and re-open once: acceptance = slot fields == cold-start count */
await evalJson(closeDialog);
await sleep(800);
const closedState = await evalJson(COUNT);
pos = await evalJson(openDialog('snowtale'));
await trustedClick(pos);
await sleep(1500);
const reopened = await evalJson(COUNT);
log.closeReopen = { closedState, reopened, expected: cold.fields, pass: reopened.open && reopened.fields === cold.fields };
log.reopenShot = await shot('r2-02-snowtale-reopened-dialog');

/* FrostRink control on the same path */
await evalJson(closeDialog);
await sleep(800);
pos = await evalJson(openDialog('frostrink'));
if (pos.w === 0) throw new Error('frostrink config button not visible');
await trustedClick(pos);
await sleep(1500);
const fr = await evalJson(COUNT);
log.frostrinkControl = { ...fr, pass: fr.open && fr.fields > 0 };
log.frostrinkShot = await shot('r2-03-frostrink-control-dialog');
await evalJson(closeDialog);

writeFileSync(outDir + '/r2-modal.json', JSON.stringify(log, null, 1));
console.log(JSON.stringify({
  cold: cold.fields,
  cycles: log.cycles.map((c) => ({ c: c.cycle, fields: c.fields, vis: c.visAfterRestore })),
  closeReopen: log.closeReopen.pass ? 'PASS ' + reopened.fields + '==' + cold.fields : 'FAIL ' + JSON.stringify({ reopened: reopened.fields, expected: cold.fields, open: reopened.open }),
  frostrink: log.frostrinkControl.open ? 'PASS ' + fr.fields : 'FAIL',
}, null, 1));
win.close(); cdp.close();
