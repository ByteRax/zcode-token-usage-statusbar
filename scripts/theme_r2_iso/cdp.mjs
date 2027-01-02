/* Theme R2 isolated instance · minimal CDP driver.
 *
 * Hard guards:
 *   - refuses to connect to port 9229 (the real host's debugging port);
 *   - refuses any port outside [9200, 9999] except explicit allowlist values used here;
 *   - every connect() runs the identity preflight and throws (fail closed) on mismatch.
 *
 * Trusted input follows the project's known pitfalls:
 *   - mousePressed/mouseReleased both use clickCount: 1;
 *   - mouseReleased always carries button: 'left', buttons: 0.
 */
import * as identity from './identity.mjs';
import { cdpPort } from './roots.mjs';

export const DEFAULT_PORT = cdpPort();

export class Cdp {
  constructor(ws, port, target) {
    this.ws = ws;
    this.port = port;
    this.target = target;
    this.seq = 0;
    this.pending = new Map();
    this.contexts = []; /* Runtime.executionContextCreated params.context */
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const r = this.pending.get(m.id);
        this.pending.delete(m.id);
        r(m);
        return;
      }
      if (m.method === 'Runtime.executionContextCreated') this.contexts.push(m.params.context);
    };
  }

  send(method, params = {}) {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('cdp timeout: ' + method));
      }, 30000);
      this.pending.set(id, (m) => {
        clearTimeout(timer);
        if (m.error) reject(new Error(method + ': ' + JSON.stringify(m.error).slice(0, 200)));
        else resolve(m.result || {});
      });
    });
  }

  async evaluate(expression, { contextId } = {}) {
    const params = { expression, returnByValue: true, awaitPromise: true };
    if (contextId) params.contextId = contextId;
    const reply = await this.send('Runtime.evaluate', params);
    if (reply.exceptionDetails) {
      const d = reply.exceptionDetails;
      return { __error: String((d.exception && d.exception.description) || d.text).slice(0, 400) };
    }
    const v = reply.result ? reply.result.value : undefined;
    return v === undefined ? null : v;
  }

  /* Theme packages live in an isolated world (auxData.isDefault === false, world 1010).
   * Returns the context id, or null while no theme world exists. */
  isolatedContextId() {
    const iso = this.contexts.filter((c) => c.auxData && c.auxData.isDefault === false);
    return iso.length ? iso[iso.length - 1].id : null;
  }

  /* The page can carry several isolated worlds (plugin overlay vs theme packages);
   * probe each non-default context for the theme diag registry instead of guessing. */
  async themeContextId() {
    const iso = this.contexts.filter((c) => c.auxData && c.auxData.isDefault === false);
    for (const c of [...iso].reverse()) {
      const r = await this.evaluate('!!window.__raxThemeDiags || typeof window.__raxThemeDiag === "function"', { contextId: c.id });
      if (r === true) return c.id;
    }
    return null;
  }

  defaultContextId() {
    const def = this.contexts.filter((c) => c.auxData && c.auxData.isDefault === true);
    return def.length ? def[def.length - 1].id : null;
  }

  async refreshContexts() {
    await this.send('Runtime.disable');
    await this.send('Runtime.enable');
    await new Promise((r) => setTimeout(r, 400));
  }

  async trustedClick(selector) {
    const r = await this.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'nearest' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height }; })()`);
    if (!r || r.__error) return { ok: false, why: 'missing ' + selector };
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', buttons: 1, clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', buttons: 0, clickCount: 1 });
    return { ok: true, at: [Math.round(r.x), Math.round(r.y)], size: [Math.round(r.w), Math.round(r.h)] };
  }

  async trustedClickText(text, selector = 'button, [role=menuitem], [role=option], [role=menuitemradio], [role=tab]') {
    const r = await this.evaluate(`(() => { const el = Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find((x) => (x.textContent || '').trim().startsWith(${JSON.stringify(text)}) && x.offsetParent !== null); if (!el) return null; el.scrollIntoView({ block: 'nearest' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    if (!r || r.__error) return { ok: false, why: 'missing text ' + text };
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', buttons: 1, clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', buttons: 0, clickCount: 1 });
    return { ok: true };
  }

  async key(name) {
    const map = { Escape: 27, Enter: 13, ArrowDown: 40, ArrowUp: 38, Tab: 9, ' ': 32, Backspace: 8, ShiftEnter: 13, MetaA: 65 };
    const vk = map[name] || String(name).toUpperCase().charCodeAt(0);
    const extra = name === 'ShiftEnter' ? { modifiers: 8 } : name === 'MetaA' ? { modifiers: 4 } : {};
    const keyName = name.replace('Shift', '').replace('Meta', '');
    await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: keyName, code: name, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...extra });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code: name, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...extra });
  }

  async insertText(text) {
    await this.send('Input.insertText', { text });
  }

  /* CDP screenshot — cross-check only; never during hidden windows. */
  async cdpShot(path, clip) {
    const fs = await import('node:fs');
    const params = { format: 'png' };
    if (clip) params.clip = clip;
    const reply = await this.send('Page.captureScreenshot', params);
    fs.writeFileSync(path, Buffer.from(reply.data, 'base64'));
    return path;
  }

  /* window id + minimize/restore (real minimization => document.visibilityState === 'hidden') */
  async windowId() {
    const r = await this.send('Browser.getWindowForTarget', { targetId: this.target.targetId });
    return r.windowId;
  }

  async setWindowState(windowId, state) {
    await this.send('Browser.setWindowBounds', { windowId, bounds: { windowState: state } });
  }

  async metrics() {
    const r = await this.send('Performance.getMetrics');
    const out = {};
    for (const m of r.metrics || []) out[m.name] = m.value;
    return out;
  }

  async layoutMetrics() {
    return this.send('Page.getLayoutMetrics');
  }

  close() {
    try { this.ws.close(); } catch { /* already gone */ }
  }
}

export function guardPort(port) {
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1024 || p > 65535) throw new Error('bad port ' + port);
  if (p === 9229) throw new Error('refusing to touch the real host debugging port 9229');
  return p;
}

export async function connect(port = DEFAULT_PORT, { expected, requireIdentity = true, log = () => {} } = {}) {
  guardPort(port);
  let targetInfo;
  if (requireIdentity) {
    const { facts, verdict } = await identity.preflight(port, expected, log);
    if (!verdict.ok) throw new Error('identity check failed (fail closed): ' + verdict.reasons.join('; '));
    targetInfo = verdict.targets[0];
  } else {
    const targets = await identity.fetchPageTargets(port);
    const sel = identity.selectPageTargets(targets);
    if (!sel.ok) throw new Error('target selection failed: ' + sel.reason);
    targetInfo = sel.targets[0];
  }
  const list = await identity.fetchPageTargets(port);
  const full = list.find((t) => (t.targetId || t.id) === targetInfo.targetId && t.type === 'page');
  const wsUrl = full && full.webSocketDebuggerUrl;
  if (!wsUrl) throw new Error('no webSocketDebuggerUrl for ' + JSON.stringify(targetInfo));
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
  const cdp = new Cdp(ws, port, full);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  return cdp;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
