/* A07W3B · one hide/restore cycle with full field-label capture, to determine whether the
 * mid-cycle SnowTale dialog (34 controls) is a subset of the canonical reopened form (48).
 * Usage: node r2labels.mjs <x> <y> <out.json>  (x,y = snowtale 自定义配置 button center)
 */
import { writeFileSync } from 'node:fs';
import * as identity from './identity.mjs';
import { inspectorPort } from './roots.mjs';
import { connect, sleep } from './cdp.mjs';

const x = Number(process.argv[2]), y = Number(process.argv[3]);
const outPath = process.argv[4];
const cdp = await connect(identity.EXPECTED.port, { expected: identity.EXPECTED, log: () => {} });
const ev = async (e) => { const r = await cdp.evaluate(e); if (r && r.__error) throw new Error(JSON.stringify(r.__error).slice(0, 120)); return r; };
const LABELS = `(() => {
  const dlg = document.querySelector(".zu-theme-cfg");
  if (!dlg) return { open: false };
  const els = Array.from(dlg.querySelectorAll("input, select, textarea"));
  return { open: true, fields: els.length, labels: els.map((e) => { const l = e.closest("label"); return (l ? l.textContent : (e.name || e.type)).replace(/\\s+/g, " ").trim().slice(0, 14); }) };
})()`;
const trusted = async () => {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
};

const targets = await (await fetch('http://127.0.0.1:' + inspectorPort() + '/json')).json();
const node = targets.find((t) => t.type === 'node');
const ws = new WebSocket(node.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws')); });
let seq = 0; const pending = new Map();
ws.onmessage = (ev2) => { const m = JSON.parse(ev2.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const evRaw = async (expr) => { const r = await send('Runtime.evaluate', { expression: 'JSON.stringify((function(){ ' + expr + ' })())', returnByValue: true }); return JSON.parse(r.result.result.value); };
const pidOk = Number(await evRaw('return process.pid;')) === Number(identity.collectFacts(identity.EXPECTED.port).mainPids[0]);
if (!pidOk) { ws.close(); throw new Error('pid mismatch'); }
const ctl = {
  minimize: () => evRaw('const e = process.mainModule ? process.mainModule.require("electron") : require("electron"); e.BrowserWindow.getAllWindows()[0].minimize(); return "min";'),
  restore: () => evRaw('const e = process.mainModule ? process.mainModule.require("electron") : require("electron"); e.BrowserWindow.getAllWindows()[0].restore(); return "res";'),
};

/* open dialog, wait LONG (3s) for full fill, capture canonical open-state labels */
await trusted();
await sleep(3000);
const opened = await ev(LABELS);
/* cycle: hide 2s -> restore -> wait 3s -> capture mid-cycle labels */
await ctl.minimize();
await sleep(2000);
await ctl.restore();
await sleep(3000);
const mid = await ev(LABELS);
const vis = await cdp.evaluate('document.visibilityState');
writeFileSync(outPath, JSON.stringify({ opened, mid, visAfterRestore: vis }, null, 1));
const setA = new Set(opened.labels || []), setB = new Set(mid.labels || []);
const missingInMid = (opened.labels || []).filter((l) => !setB.has(l));
const extraInMid = (mid.labels || []).filter((l) => !setA.has(l));
console.log(JSON.stringify({ openedFields: opened.fields, midFields: mid.fields, vis, missingInMid, extraInMid }, null, 1));
ws.close(); cdp.close();
