/* FrostRink freeze-timeline walk (VISIBLE period only; polling during hidden is banned).
 * Sequence: typing state (0%, melted) -> trusted Meta+A/Backspace to truly empty the
 * Lexical composer -> neutral blur click -> poll animPhase every 300ms, taking equidistant
 * shots across the observed freezing span -> final frozen (100%).
 * The pack diag exposes no freezeProgress number, so mid states are time-sampled along
 * the freezing animation; each shot's animPhase observation is recorded (see report).
 *
 * Usage: node frwalk.mjs <out-dir> [neutralX neutralY]
 */
import { writeFileSync } from 'node:fs';
import * as identity from './identity.mjs';
import { connect, sleep } from './cdp.mjs';

const outDir = process.argv[2] || '.';
const nx = Number(process.argv[3] || 300), ny = Number(process.argv[4] || 620);
const cdp = await connect(identity.EXPECTED.port, { expected: identity.EXPECTED, log: () => {} });

const shot = async (name) => {
  const vis = await cdp.evaluate('document.visibilityState');
  if (vis !== 'visible') throw new Error('hidden — refusing capture');
  const reply = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const p = outDir + '/' + name + '.png';
  writeFileSync(p, Buffer.from(reply.data, 'base64'));
  return p;
};
const diag = async () => {
  const ctx = await cdp.themeContextId();
  return cdp.evaluate(`(() => { const d = window.__raxThemeDiags && window.__raxThemeDiags.frostrink && window.__raxThemeDiags.frostrink(); return d ? { phase: d.animPhase, frozen: d.frozen, frames: d.frames } : null; })()`, { contextId: ctx });
};

const timeline = [];
/* 0%: typing keeps the input melted */
await cdp.trustedClick('[data-testid=v4-composer-input]');
await cdp.insertText('melt');
await sleep(500);
timeline.push({ t: Date.now(), ...await diag(), mark: 'typing-0pct' });
const p0 = await shot('frostrink-00-focused-0pct');

/* trusted clear (Lexical) */
await cdp.key('MetaA');
await cdp.key('Backspace');
await sleep(300);
/* blur to neutral */
await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: nx, y: ny });
await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: nx, y: ny, button: 'left', buttons: 1, clickCount: 1 });
await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: nx, y: ny, button: 'left', buttons: 0, clickCount: 1 });

const t0 = Date.now();
let freezingAt = null, frozenAt = null, shotsTaken = 0, lastShotAt = -1e9;
const SHOT_GAP = 450; /* equidistant sampling across the freezing span */
for (;;) {
  await sleep(250);
  const d = await diag();
  const t = Date.now() - t0;
  timeline.push({ t, ...d });
  if (d && d.phase === 'freezing' && freezingAt === null) freezingAt = t;
  if (d && d.phase === 'freezing' && t - lastShotAt >= SHOT_GAP && shotsTaken < 3) {
    lastShotAt = t;
    shotsTaken += 1;
    const p = await shot('frostrink-freezing-' + shotsTaken);
    timeline.push({ t: Date.now() - t0, shot: p, ...await diag() });
  }
  if (d && d.phase === 'frozen') { frozenAt = t; break; }
  if (t > 120000) { timeline.push({ timeout: true }); break; }
}
const p100 = await shot('frostrink-100-frozen');
/* thaw midpoint: type one char, shoot mid-thaw */
await cdp.trustedClick('[data-testid=v4-composer-input]');
await cdp.insertText('x');
await sleep(120);
const dThaw = await diag();
if (dThaw && dThaw.phase === 'thawing') {
  timeline.push({ t: Date.now() - t0, ...dThaw, mark: 'thawing' });
}
const pThaw = await shot('frostrink-thaw-midpoint');
cdp.close();
writeFileSync(outDir + '/frostrink-timeline.json', JSON.stringify({ timeline, freezingAt, frozenAt, shots: { p0, pThaw } }, null, 1));
console.log(JSON.stringify({ freezingAt, frozenAt, freezingSpanMs: frozenAt !== null && freezingAt !== null ? frozenAt - freezingAt : null, shotsTaken }));
