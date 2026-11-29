// 只读核验（应用范围 = ZCode 进程树）：经 CDP 在主窗口里调用浮层的只读取值函数，打印各样本状态。不发任何输入、不改页面。
// 用法：node /tmp/rc-guard/tree_verify.cjs [label]
const http = require("http");
const label = process.argv[2] || "probe";
const expr = `(function () {
  var R = window.__zusageRc;
  if (!R || typeof R.sample !== "function") return JSON.stringify({ err: "no-rc", gen: window.__zusageGen });
  var out = { gen: window.__zusageGen, rcGen: R.gen, master: typeof R.master === "function" ? R.master() : null, now: Date.now() };
  var ids = ["cpu", "memory", "processes", "network", "diskIo", "gpu", "uptime", "storage", "performance"];
  ids.forEach(function (id) {
    ["electron", "system"].forEach(function (sc) {
      var s = null;
      try { s = R.sample(id, sc); } catch (e) { s = { state: "throw", reason: String(e && e.message) }; }
      if (!s) { out[id + ":" + sc] = null; return; }
      out[id + ":" + sc] = { state: s.state, q: s.quality, v: s.value, values: s.values, coverage: s.coverage, source: s.source,
        reason: s.reason, ageMs: typeof s.sampledAt === "number" ? Date.now() - s.sampledAt : null, iv: s.sampleIntervalMs };
    });
  });
  try {
    var ps = R.sample("processes", "electron");
    out.procList = ps && ps.detail && ps.detail.list ? ps.detail.list.slice(0, 40).map(function (p) {
      return (p.type === "Process" ? (p.service || "?") : p.type) + "#" + p.pid + " cpu=" + (typeof p.cpu === "number" ? p.cpu : "-") + " rssMB=" + (typeof p.rss === "number" ? Math.round(p.rss / 1048576) : "-");
    }) : null;
    out.truncated = !!(ps && ps.detail && ps.detail.truncated);
  } catch (e) { out.procListErr = String(e && e.message); }
  try { out.cfgRc = { pnet: R.cfg && R.cfg.procNetIntervalMs, enabled: R.cfg && R.cfg.enabled, scopes: R.cfg && R.cfg.enabledScopes }; } catch (e) { }
  try { var g = window.__zusageRc.view ? null : null; } catch (e) { }
  try { out.gpuView = typeof R.view === "function" ? (function () { var v = R.view("gpu", "electron"); return v ? { title: v.title, text: v.text, state: v.state } : null; })() : null; } catch (e) { out.gpuViewErr = String(e && e.message); }
  return JSON.stringify(out);
})()`;
http.get("http://127.0.0.1:9229/json/list", (res) => {
  let buf = ""; res.on("data", (c) => { buf += c; });
  res.on("end", () => {
    const page = JSON.parse(buf).find((p) => p.type === "page" && /app\.asar\/out\/renderer/.test(p.url || ""));
    if (!page) { console.error("NO_PAGE"); process.exit(1); }
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    const done = (code) => { try { ws.close(); } catch (e) {} process.exit(code); };
    ws.addEventListener("open", () => { ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: expr, returnByValue: true, awaitPromise: true } })); });
    ws.addEventListener("error", () => { console.error("WS_ERROR"); done(1); });
    ws.addEventListener("message", (ev) => {
      const d = JSON.parse(ev.data);
      if (d.id !== 1) return;
      if (d.result && d.result.exceptionDetails) { console.error("EVAL_ERROR", JSON.stringify(d.result.exceptionDetails).slice(0, 400)); return done(1); }
      const raw = d.result.result.value;
      require("fs").writeFileSync("/tmp/rc-guard/tree-verify-" + label + ".json", raw);
      const o = JSON.parse(raw);
      console.log("[" + label + "] __zusageGen=" + o.gen + " rcGen=" + o.rcGen + " master=" + o.master + " cfgRc=" + JSON.stringify(o.cfgRc || null));
      if (o.err) { console.log("  " + o.err); return done(0); }
      ["cpu:electron", "memory:electron", "processes:electron", "network:electron", "diskIo:electron", "gpu:electron", "uptime:electron", "gpu:system", "cpu:system"].forEach((k) => {
        const s = o[k];
        if (!s) { console.log("  " + k.padEnd(20) + " (无样本)"); return; }
        console.log("  " + k.padEnd(20) + ("state=" + s.state).padEnd(16) + ("q=" + (s.q || "-")).padEnd(16) + ("v=" + (s.v === null || s.v === undefined ? "null" : (typeof s.v === "number" ? Math.round(s.v * 100) / 100 : s.v))).padEnd(18) +
          ("cov=" + (s.coverage || "-")).padEnd(30) + ("src=" + (s.source || "-")).padEnd(22) + (s.reason ? "reason=" + s.reason + " " : "") + "age=" + s.ageMs + "ms" + (s.iv ? " iv=" + s.iv : ""));
        if (s.values) console.log("      values=" + JSON.stringify(s.values));
      });
      if (o.procList) { console.log("  进程明细 " + o.procList.length + " 行" + (o.truncated ? "（已截断）" : "")); o.procList.forEach((l) => console.log("      " + l)); }
      if (o.gpuView) console.log("  GPU 视图标题: " + o.gpuView.title + "  text=" + o.gpuView.text);
      done(0);
    });
  });
}).on("error", (e) => { console.error("CDP_DOWN " + e.message); process.exit(1); });
