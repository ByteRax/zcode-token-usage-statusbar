/* tests/helpers/market-e2e-assembly.cjs —— MC-E2E 离线全栈装配器。
 * 按 scripts/build_market.py 的产物顺序（core→transport→providers→services，各目录文件名字典序）
 * 把真实分片拼进同一个函数作用域（与 helpers/market-slices.cjs 同法），驱动真实解析器、
 * 真实登记门/路由/批处理/熔断/缓存与 facade 出口。
 *
 * 装配方案（B，A 不可行）：mktBuildRegistry 的工厂表按真实 id 硬绑定适配器
 * （providers/01-admission.cjs 的 factories），合成源 id 无法通过登记门，改 src 才能换 id——
 * 禁改 src，故用真实 id（sina/tencent/eastmoney）+ 测试 admission 表（只含启用项，jin10 不进表）。
 * 出网拦截：deps.transport 注入按 URL 分发的假 transport（providers 只经 call.transport.fetch 出网）；
 * 同时把 node:https/dns/net/tls 换成「绊线」模块——任何绕过假 transport 的真实网络调用都会被
 * netViolations 记录并抛错，测试逐例断言 netViolations 为空。零真实网络由这两层共同保证。
 * wire 夹具全部字段值自拟合成（无真实上游数据），字段序按契约分册 §4 与 tests/market-providers.test.cjs
 * 的实测夹具同款；响应体以 UTF-8 造（假 transport 不带 decodeGbk，provDecode 回退 utf8）。 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const LAYER_ORDER = ["core", "transport", "providers", "services"];   // build_market.py 前四层，不含 lifecycle
const PART_RE = /^\d\d-[A-Za-z0-9_-]+\.cjs$/;
const NET_MODULES = ["node:https", "node:dns", "node:net", "node:tls"];

/* 进程级零网络守卫：绊线模块记录的全部触线（测试逐例断言为空）。 */
const netViolations = [];

function tripwireModule(name) {
  const boom = () => {
    netViolations.push(name);
    throw new Error("[market-e2e] 真实网络模块被调用: " + name + "（出网必须全部走假 transport）");
  };
  return new Proxy({}, { get() { return boom; } });
}

function buildSource(root) {
  const chunks = [];
  const r = root == null ? REPO_ROOT : root;
  for (const layer of LAYER_ORDER) {
    const dir = path.join(r, "src", "market", layer);
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir).filter((f) => PART_RE.test(f)).sort();
    for (const f of files) chunks.push(fs.readFileSync(path.join(dir, f), "utf8"));
  }
  return chunks.join("");
}

function loadFromSource(source, expose) {
  const names = (expose || []).slice();
  const tail = "\nreturn {" + names.map((n) => JSON.stringify(n) + ": typeof " + n + " === \"undefined\" ? undefined : " + n).join(",") + "};";
  const factory = new Function("require", "module", "exports", source + tail);
  const mod = { exports: {} };
  const sandboxRequire = (id) => {
    if (typeof id !== "string" || id.indexOf("node:") !== 0) {
      throw new Error("market-e2e-assembly: 只允许 node: 内置模块 require，实际 " + JSON.stringify(id));
    }
    if (NET_MODULES.indexOf(id) >= 0) return tripwireModule(id);
    return require(id);   // node:crypto（句柄铸造）等非网络内置用真模块
  };
  return factory(sandboxRequire, mod, mod.exports);
}

/* ---------- 时间与 wire 夹具（全部锚在 T0，无真实数据） ---------- */

const T0 = Date.UTC(2026, 11, 4, 8, 0, 0);   // 北京时间 2026-12-04（周五）16:00:00

function bjParts(ts) {
  const iso = new Date(ts + 8 * 3600e3).toISOString();
  return {
    date: iso.slice(0, 10),
    time: iso.slice(11, 19),
    compact: iso.slice(0, 10).replace(/-/g, "") + iso.slice(11, 19).replace(/:/g, ""),
  };
}

/* 新浪 hf_（14 字段）：[0]现价 [2]买价 [3]卖价 [4]最高 [5]最低 [6]时间 [7]昨收 [8]今开 [12]日期 [13]名称 */
function sinaHfRow(f) {
  const arr = new Array(14).fill("0");
  const p = bjParts(f.ts);
  arr[0] = f.price; arr[2] = f.buy != null ? f.buy : f.price; arr[3] = f.sell != null ? f.sell : f.price;
  arr[4] = f.high; arr[5] = f.low; arr[6] = p.time; arr[7] = f.prev; arr[8] = f.open;
  arr[12] = p.date; arr[13] = f.name || "伦敦金";
  return arr.join(",");
}

/* 新浪 fx_s（18 字段）：[0]时间 [5]昨收 [6]最高 [7]最低 [8]现价 [9]名称 [17]日期 */
function sinaFxRow(f) {
  const arr = new Array(18).fill("0");
  const p = bjParts(f.ts);
  arr[0] = p.time; arr[5] = f.prev; arr[6] = f.high; arr[7] = f.low; arr[8] = f.price;
  arr[9] = f.name; arr[17] = p.date;
  return arr.join(",");
}

/* 腾讯 qt（~ 分隔 ≥35 字段）：[1]名称 [2]代码（回校验） [3]现价 [4]昨收 [5]今开 [6]量 [30]时间
 * [31]涨跌额 [32]涨跌% [33]最高 [34]最低；f.time30 按家族给（sh/sz 紧凑 / us 美东横杠）。 */
function tencentQtRow(f) {
  const arr = new Array(38).fill("0");
  arr[1] = f.name; arr[2] = f.code; arr[3] = f.price; arr[4] = f.prev; arr[5] = f.open;
  arr[6] = f.volume != null ? f.volume : "0"; arr[30] = f.time30;
  arr[31] = f.change != null ? f.change : "0"; arr[32] = f.pct != null ? f.pct : "0";
  arr[33] = f.high; arr[34] = f.low;
  return arr.join("~");
}

/* 腾讯 hf_（逗号分隔 14 字段，与新浪 hf_ 同构但 [1] 是涨跌%）：[0]现价 [4]高 [5]低 [6]时间 [7]昨收 [8]今开 [12]日期 [13]名称 */
function tencentHfRow(f) {
  const arr = new Array(14).fill("0");
  const p = bjParts(f.ts);
  arr[0] = f.price; arr[1] = f.pct != null ? f.pct : "0"; arr[2] = f.buy != null ? f.buy : f.price;
  arr[3] = f.sell != null ? f.sell : f.price; arr[4] = f.high; arr[5] = f.low;
  arr[6] = p.time; arr[7] = f.prev; arr[8] = f.open; arr[12] = p.date; arr[13] = f.name || "伦敦金";
  return arr.join(",");
}

/* 新浪分时 minLine_1d 行：[时间HH:MM, 价格, …, 末列完整北京时间串]，末根锚在 endTs、逐分钟前推。
 * 价格 100.00 起按 i×0.01 升序编号，逐点可断言。 */
function sinaMinLineRows(count, endTs) {
  const rows = [];
  for (let i = count - 1; i >= 0; i--) {
    const ts = endTs - i * 60000;
    const p = bjParts(ts);
    rows.push([p.time.slice(0, 5), (100 + (count - 1 - i) * 0.01).toFixed(2), "0", "0", "0", p.date + " " + p.time]);
  }
  return rows;
}

/* 东财快讯页：{code:"1", data:{fastNewsList, sortEnd}}；showTime 北京时间串，条间隔 30 秒。 */
function eastNewsBody(codes, sortEnd, lastMs) {
  const list = codes.map((c, i) => {
    const p = bjParts(lastMs - (codes.length - 1 - i) * 30000);
    return {
      code: c, title: "测试快讯" + c, summary: "离线夹具摘要" + c,
      showTime: p.date + " " + p.time,
    };
  });
  return JSON.stringify({ code: "1", message: null, data: { fastNewsList: list, sortEnd } });
}

/* ---------- 假 loopback transport（按 URL 分发合成 wire 原文） ---------- */

function createFakeTransport(mkt) {
  const mktErr = mkt.mktErr;
  const own = (o, k) => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
  const state = {
    calls: [],            // 全部 fetch：{url, opts}
    unmatched: [],        // 没有分发到的 URL（测试断言为空）
    cursorMisses: [],     // 东财未知游标（回退首屏的次数，测试按需断言）
  };
  /* wire 表：sym → 行字符串；或失败指令对象 {httpStatus}|{timeout}|{network}|{badJson}（整请求级）。 */
  const wire = {
    sinaHq: Object.create(null),       // hq.sinajs.cn list= 逐符号行
    tencentQt: Object.create(null),    // qt.gtimg.cn q= 逐符号行
    sinaMinLine: Object.create(null),  // stock2.finance.sina.com.cn 分时（sym → 行数组或指令）
    eastPages: Object.create(null),    // np-listapi.eastmoney.com sortEnd → {codes, sortEnd, lastMs}
  };
  const RESP = (text) => ({ statusCode: 200, headers: {}, bytes: Buffer.from(text, "utf8") });
  function failLike(kind) {
    if (kind == null || typeof kind !== "object") return null;
    if (kind.httpStatus != null) throw mktErr("http", "upstream status", { httpStatus: kind.httpStatus });
    if (kind.timeout) throw mktErr("timeout", "request deadline");
    if (kind.network) throw mktErr("network", "transport error");
    if (kind.badJson) return RESP("{oops");
    return null;
  }

  async function fetch(url, opts) {
    state.calls.push({ url: String(url), opts: opts || null });
    const u = String(url);
    if (u.indexOf("https://hq.sinajs.cn/list=") === 0) {
      const syms = decodeURIComponent(u.slice(u.indexOf("list=") + 5)).split(",");
      const lines = [];
      for (const s of syms) {
        const e = own(wire.sinaHq, s);
        if (e === undefined) { lines.push("var hq_str_" + s + '="";'); continue; }   // 上游空行（停牌/无数据）形态
        const fail = failLike(e);
        if (fail) return fail;
        lines.push("var hq_str_" + s + '="' + e + '";');
      }
      return RESP(lines.join("\n"));
    }
    if (u.indexOf("https://qt.gtimg.cn/q=") === 0) {
      const syms = decodeURIComponent(u.slice(u.indexOf("q=") + 2)).split(",");
      const parts = [];
      for (const s of syms) {
        const e = own(wire.tencentQt, s);
        if (e === undefined) { parts.push("v_" + s + '="none_match";'); continue; }   // 腾讯无匹配占位形态
        const fail = failLike(e);
        if (fail) return fail;
        parts.push("v_" + s + '="' + e + '"');
      }
      return RESP(parts.join(";") + ";");
    }
    if (u.indexOf("https://stock2.finance.sina.com.cn/") === 0 && u.indexOf("getGlobalFuturesMinLine") >= 0) {
      const sym = decodeURIComponent(u.slice(u.indexOf("symbol=") + 7));
      const rows = own(wire.sinaMinLine, sym);
      const fail = failLike(rows);
      if (fail) return fail;
      const list = Array.isArray(rows) ? rows : [];
      return RESP("var _=" + "(" + JSON.stringify({ minLine_1d: list }) + ");");
    }
    if (u.indexOf("https://np-listapi.eastmoney.com/") === 0 && u.indexOf("getFastNewsList") >= 0) {
      const m = /[?&]sortEnd=([^&]*)/.exec(u);
      const cur = m ? decodeURIComponent(m[1]) : "";
      const page = own(wire.eastPages, cur);
      if (page === undefined) {
        state.cursorMisses.push(cur);
        return RESP(eastNewsBody([], "", T0));   // 未知游标按上游容错形态回空页（路由层对无绑定游标本就剥空）
      }
      const fail = failLike(page);
      if (fail) return fail;
      return RESP(eastNewsBody(page.codes, page.sortEnd, page.lastMs != null ? page.lastMs : T0));
    }
    state.unmatched.push(u);
    throw mktErr("network", "e2e transport: unexpected url");
  }

  /* transport 本体即返回值（fetch/state/wire 同体），装配处直接当 deps.transport 注入。 */
  const transport = { fetch };
  transport.state = state;
  transport.wire = wire;
  return transport;
}

/* ---------- 引擎装配：真实分片 + 测试登记表 + 假 transport ---------- */

const EXPOSE = ["mktCreateService", "mktErr", "MKT_INSTRUMENTS", "mktInstrumentOf", "MKT_DEFAULT_WATCHLIST"];

function assembleService(m, opts) {
  const o = opts == null ? {} : opts;
  const clock = { now: o.now != null ? o.now : T0 };
  const net = createFakeTransport(m);
  /* 测试 admission 表：只含启用项（真实 id，真实适配器工厂）；jin10 不进表 = 不可路由。 */
  const admission = [
    { id: "sina", admission: "APPROVED" },
    { id: "tencent", admission: "APPROVED" },
    { id: "eastmoney", admission: "APPROVED" },
  ];
  const svc = m.mktCreateService({
    now: () => clock.now,
    jitter: () => 0,
    admission,
    config: {
      providers: { sina: { enabled: true }, tencent: { enabled: true }, eastmoney: { enabled: true } },
      refreshBaseSeconds: 30,
    },
    transport: net,   // 假 transport 本体（providers 经 call.transport.fetch 出网）
  });
  svc.enable();
  return { svc, net, clock, dispose: () => svc.dispose() };
}

function createEngine(opts) {
  const m = loadFromSource(buildSource(REPO_ROOT), EXPOSE);
  return Object.assign({ m }, assembleService(m, opts));
}

/* 变异抽样：对拼接源做字符串替换后装载（不触碰仓库 src/**，只作用于内存里的副本）。
 * 用于验证主用例对「已修复缺陷的旧实现」会红。 */
function createMutatedEngine(find, replace, opts) {
  const source = buildSource(REPO_ROOT);
  if (source.indexOf(find) < 0) throw new Error("[market-e2e] mutation target not found: " + find);
  const m = loadFromSource(source.split(find).join(replace), EXPOSE);
  return Object.assign({ m }, assembleService(m, opts));
}

module.exports = {
  netViolations, T0, bjParts,
  sinaHfRow, sinaFxRow, tencentQtRow, tencentHfRow, sinaMinLineRows, eastNewsBody,
  createEngine, createMutatedEngine,
};
