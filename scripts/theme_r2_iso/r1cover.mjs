/* A07W3B · R1 regression: enable Obsidian while the settings panel is OPEN (panel covers
 * the scene). S2 acceptance: must reach 使用中 within 8s, NO init_failed (R1 first-frame
 * cover exemption). Records a 250ms timeline of card state + core status, captures CDP
 * evidence shots, and dumps theme health (health.failed must not gain new entries).
 *
 * Usage: node r1cover.mjs <out-dir>
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import * as identity from './identity.mjs';
import { connect, sleep } from './cdp.mjs';

const outDir = process.argv[2] || '.';
mkdirSync(outDir, { recursive: true });
const cdp = await connect(identity.EXPECTED.port, { expected: identity.EXPECTED, log: () => {} });

const evalJson = async (expr) => {
  const r = await cdp.evaluate(expr);
  if (r && r.__error) throw new Error('eval: ' + JSON.stringify(r.__error).slice(0, 160));
  return r;
};
const shot = async (name) => {
  const reply = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const p = outDir + '/' + name + '.png';
  writeFileSync(p, Buffer.from(reply.data, 'base64'));
  return p;
};
const STATE = `(() => {
  const g = (s) => { const e = document.querySelector(s); return e ? (e.textContent || "").trim() : null; };
  const card = document.querySelector('[data-theme-card="obsidian"]');
  const cr = card ? card.getBoundingClientRect() : null;
  const apply = document.querySelector('[data-theme-apply="obsidian"]');
  const ar = apply ? apply.getBoundingClientRect() : null;
  const d = (window.__zusageThemeDiag && typeof window.__zusageThemeDiag === "function") ? window.__zusageThemeDiag() : null;
  const st = d && d.status;
  return {
    t: Date.now(),
    vis: document.visibilityState,
    cardVisible: !!cr && cr.width > 0,
    applyText: ar && ar.width > 0 ? "present" : "gone",
    stateText: g('[data-theme-state="obsidian"]'),
    runText: g('[data-theme-run="obsidian"]'),
    errText: g('[data-theme-error="obsidian"]'),
    core: st ? { state: st.state, paused: st.paused, themeIds: st.themeIds, instances: (st.instances || []).map((i) => ({ themeId: i.themeId, phase: i.phase })), lastFault: st.lastFault || null } : null,
  };
})()`;
const HEALTH = `(() => {
  try { const d = window.__zusageThemeDiag(); return d && d.status ? { health: d.status.health || null, lastFaults: d.status.lastFaults || null } : null; } catch (e) { return String(e).slice(0, 100); }
})()`;

const before = await evalJson(STATE);
const healthBefore = await evalJson(HEALTH);
const p0 = await shot('r1-01-before-panel-open');
if (!before.cardVisible || before.applyText !== 'present') {
  console.log(JSON.stringify({ fatal: 'obsidian apply button not visible — open the settings panel on the Theme section first', before }, null, 1));
  process.exit(1);
}

/* trusted click on the apply button center */
const clickAt = `(() => { const a = document.querySelector('[data-theme-apply="obsidian"]'); const r = a.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`;
const pos = await evalJson(clickAt);
const t0 = Date.now();
await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y });
await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', buttons: 1, clickCount: 1 });
await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', buttons: 0, clickCount: 1 });

/* 250ms timeline for 12s */
const timeline = [];
let reachedAt = null;
while (Date.now() - t0 < 12000) {
  const s = await evalJson(STATE);
  timeline.push({ ms: Date.now() - t0, ...s });
  if (reachedAt === null && /使用中/.test(s.stateText || '')) reachedAt = Date.now() - t0;
  if (reachedAt !== null && Date.now() - t0 > reachedAt + 1000) break;
  await sleep(250);
}
const midShot = reachedAt !== null ? await shot('r1-02-after-in-use') : null;
const after = await evalJson(STATE);
const healthAfter = await evalJson(HEALTH);

const verdict = {
  reachedInUseMs: reachedAt,
  within8s: reachedAt !== null && reachedAt <= 8000,
  initFailed: timeline.some((x) => /init_failed|初始化失败/.test((x.errText || '') + (x.stateText || ''))),
  coreReady: after.core && after.core.state === 'ready',
  obsidianPhase: (after.core && (after.core.instances || []).find((i) => i.themeId === 'obsidian') || {}).phase || null,
  newFaults: JSON.stringify(healthAfter) !== JSON.stringify(healthBefore) ? { before: healthBefore, after: healthAfter } : 'none',
};
writeFileSync(outDir + '/r1-timeline.json', JSON.stringify({ before, healthBefore, clickAt: pos, timeline, after, healthAfter, verdict }, null, 1));
console.log(JSON.stringify({ verdict, p0, midShot }, null, 1));
cdp.close();
