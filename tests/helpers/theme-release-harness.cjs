#!/usr/bin/env node
"use strict";
/* 工具产出 ⇄ 真域 对拍桩（tests/test_theme_pkg.py 调用）：
 *   node theme-release-harness.cjs --release <发布件目录：stable.json＋objects/> --trust <dev-trust.cjs> --work <空目录> [--python <解释器>]
 * 把 scripts/theme_pkg.py 一条龙（build → catalog → sign）产出的发布件，经假 transport（按文件字节应答）喂给
 * 根目录的真 domain-theme.cjs（与运行目录同一份字节）＋真存储（theme-store.cjs＋Python worker）＋真文件系统：
 * theme-check → 首装 → theme-apply（设置按工具产出的结构描述包校验）。打印一行 JSON；任何一步不符 ok=false 并以 1 退出。
 * 2026-12-17 真机缺陷回归：打包工具与域对「结构描述包」的格式口径曾各说各话（工具出 iife-factory，
 * 域只认 json-data），夹具包是裸 JSON 所以单测全绿、真机整份清单被判 unsupported_format。 */
const fs = require("node:fs");
const path = require("node:path");
const { loadThemeDomain, makeWindow, realTokensPayload } = require("./theme-fixtures.cjs");
const contract = require("../../theme-contract.cjs");
const { createThemeStore } = require("../../src/theme-store.cjs");

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const release = arg("--release"), trustPath = arg("--trust"), work = arg("--work"), python = arg("--python") || "python3";
const out = (obj, code) => { process.stdout.write(JSON.stringify(obj) + "\n"); process.exit(code); };

(async () => {
  const root = path.join(work, "raxbox-theme");
  const trust = Object.assign({}, require(path.resolve(trustPath)));
  const file = (name) => fs.readFileSync(path.join(release, name));
  /* 假 transport：清单 URL 的末段是 stable.json，对象 URL 的末段是 <assetName>；其余 404 */
  const transport = { calls: [], request({ url }) {
    const base = new URL(url).pathname.split("/").pop();
    const name = base === "stable.json" ? base : /^([0-9a-f]{64}\.(br|gz))$/.test(base) ? path.join("objects", base) : null;
    const data = name && fs.existsSync(path.join(release, name)) ? file(name) : null;
    this.calls.push(base);
    return new Promise((resolve) => setImmediate(() => {
      if (!data) { resolve({ status: 404, headers: {}, abort() {}, read: () => Promise.resolve(null) }); return; }
      let sent = false;
      resolve({ status: 200, headers: { "content-length": String(data.length) }, abort() {},
        read: () => { if (sent) return Promise.resolve(null); sent = true; return Promise.resolve(data); } });
    }));
  } };
  const mkStore = () => createThemeStore({ root, contract: contract.zuThemeContract(), python: () => ({ exe: python, pre: [] }) });
  const store = mkStore();
  const h = loadThemeDomain({ deps: { themeStore: mkStore(), themeContract: contract.zuThemeContract(),
    themeTrust: { configured: true, trust }, assetsRoot: path.join(root, "assets"), parseThemeJson: contract.parseThemeJson, transport },
    services: { fs } });
  const wc = makeWindow(1);
  const pump = async (fn, what) => {
    for (let i = 0; i < 20000; i++) {
      await h.flush(2);
      const v = fn();
      if (v) return v;
      await h.timers.advance(25);
    }
    throw new Error(what + " did not arrive");
  };
  const tokens = realTokensPayload();
  try {
    const check = await h.request(wc, { action: "theme-check", protocol: 1, themeId: "snowtale", lang: "zh", tokens });
    if (!check.ok) out({ ok: false, step: "theme-check", reply: check }, 1);
    const reply = await h.request(wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: (await store.get()).doc.revision, lang: "zh", tokens });
    if (!reply.ok) out({ ok: false, step: "theme-prepare", reply }, 1);
    const trial = await pump(() => wc.themeEvents.find((e) => e.type === "trial") || null, "trial");
    const ready = await h.request(wc, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial.token });
    const op = await pump(() => { const o = h.inst.api.debugOps().get(reply.operationId); return o && o.finished ? o : null; }, "terminal");
    if (op.stage !== "done" || !ready.ok) out({ ok: false, step: "install", stage: op.stage, error: op.error, ready, events: wc.themeEvents.map((e) => e.error || e.type) }, 1);
    /* 设置校验取的是域从结构描述包切出的 schema：桩这边只按同一壳形读字面量来构造合法／越界两份设置 */
    const doc = (await store.get()).doc;
    const entry = doc.lock.packages.find((p) => p.id === "snowtale.schema");
    const raw = fs.readFileSync(path.join(root, "assets", "objects", entry.rawSha256), "utf8");
    const spec = JSON.parse(raw.slice(raw.indexOf("__raxExports.schema = ") + 22, raw.lastIndexOf(";")));
    const density = spec.fields.density;
    const apply = (settings) => h.request(wc, { action: "theme-apply", protocol: 1, expectedRevision: doc.revision,
      candidate: { activeThemeId: "builtin.native", runtime: { quality: "adaptive" }, settings } });
    const good = await apply({ snowtale: Object.assign({}, spec.defaults, { density: density.min }) });
    const bad = await h.request(wc, { action: "theme-apply", protocol: 1, expectedRevision: good.ok ? good.snapshot.revision : doc.revision,
      candidate: { activeThemeId: "builtin.native", runtime: { quality: "adaptive" }, settings: { snowtale: Object.assign({}, spec.defaults, { density: density.max + 1 }) } } });
    const objects = fs.readdirSync(path.join(root, "assets", "objects")).length;
    if (!good.ok || bad.error !== "invalid_config") {
      out({ ok: false, step: "theme-apply", good, bad, specKeys: Object.keys(spec) }, 1);
    }
    out({ ok: true, latest: check.latest, version: doc.lock.version, transferred: op.tr, objects, schemaFields: Object.keys(spec.fields).length, hits: transport.calls }, 0);
  } catch (e) {
    out({ ok: false, step: "exception", error: String(e && e.stack || e) }, 1);
  }
})();
