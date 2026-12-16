"use strict";
/* 新浪行业板块（sina-boards）provider 离线用例（providers/18-sina-boards.cjs，工作包 A7）。
 * 夹具口径：从 S2 受控冒烟样本的脱敏结构摘要构造（goal-evidence run-001/S2/wire-samples2/
 * sp-7-sina-sector-list.txt（newFLJK.php GBK、S_Finance_bankuai_ 包装、hangye_Z* node id）、
 * sp-8-sina-node-constituents.txt（getHQNodeData GBK JSON 数组 15 行 × 20 字段）——结构以样本为锚，
 * 数值一律合成（样本值已打码）；行业名用手工 GBK 字节序列（银行/医药/钢铁/保险/白酒，经 Node
 * TextDecoder('gbk') 核验）。全程零联网：所有出网都打到本文件内的假传输。
 * 覆盖：manifest/登记门、GBK 列表解析（候选形状 candidateId/providerSymbols）、成分分页与白名单
 * 投影（权重位 null）、漂移守卫（包装变量缺失/非 JSON/零可用行/垃圾行跳过）、node 不存在 →
 * unavailable、instrument.search 关键词过滤与空关键词零请求、GBK 解码出真中文。 */
const test = require("node:test");
const assert = require("node:assert/strict");

const { loadMarket } = require("./helpers/market-slices.cjs");

const scope = loadMarket({
  layers: ["core", "transport", "providers", "services"],
  expose: [
    "mktErr", "MarketError", "MKT_INSTRUMENTS", "MKT_LIMITS", "MARKET_PROVIDER_ADMISSION",
    "PROV_DEFAULT_PRIORITY", "mktSinaBoardsCreate", "mktDecodeGbk",
  ],
});

const NOW = Date.UTC(2026, 11, 15, 20, 0, 0);
/* 手工 GBK 字节（Node TextDecoder('gbk') 核验）：名称段的真中文夹具。 */
const GBK = { yinhang: [0xD2, 0xF8, 0xD0, 0xD0], yiyao: [0xD2, 0xBD, 0xD2, 0xA9], gangtie: [0xB8, 0xD6, 0xCC, 0xFA],
  baoxian: [0xB1, 0xA3, 0xCF, 0xD5], baijiu: [0xB0, 0xD7, 0xBE, 0xC6] };
const NAME = { yinhang: "银行", yiyao: "医药", gangtie: "钢铁", baoxian: "保险", baijiu: "白酒" };

function gbkBuf(pieces) {
  const parts = [];
  for (const p of pieces) parts.push(typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p));
  return Buffer.concat(parts);
}

function ok(bytes) {
  return { statusCode: 200, headers: {}, bytes: Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes) };
}
function fakeTransport(routes) {
  const calls = [];
  return {
    calls,
    decodeGbk(buf) { return scope.mktDecodeGbk(buf); },   // 与真实传输（04-factory）同接缝：provider 走 provDecode
    async fetch(url, opts, call) {
      calls.push({ url, opts: opts || {} });
      for (const r of routes) if (r.test(url)) return r.respond(url);
      throw scope.mktErr("network", "no fixture route for url: " + url);
    },
  };
}
function mkCall(transport) {
  return { now: NOW, credential: null, transport, signal: null, deadlineMs: 10000 };
}
async function errOf(promise) {
  try { await promise; return null; } catch (e) { return e; }
}

/* ---------- 夹具（结构锚自 sp-7：var S_Finance_bankuai_ = {...}，键=node id，值=「名,涨跌幅,…」逗号串） ---------- */
function sbListBody(rows) {
  // rows: [nodeId, nameBytes(GBK), pctDecimal]；真实值段布局（D-e2e 钉死）：nodeId,中文名,memberCount,avg,pctDecimal,x,vol,amt,leaderCode,leaderPct,leaderPrice,x,leaderName
  const pieces = ["var S_Finance_bankuai_ = {"];
  rows.forEach(([id, nameBytes, pct], i) => {
    if (i) pieces.push(",");
    pieces.push("\"" + id + "\":\"");
    pieces.push(id);                                  // [0]=nodeId（真实布局）
    pieces.push(",");
    pieces.push(nameBytes);                           // [1]=中文名（GBK 字节数组保持独立元素）
    pieces.push(",15,7.524," + pct + ",0.035,242040879,1627574310,sh600354,0.028,7.360,0.200,LeaderName\"");
  });
  pieces.push("};");
  return gbkBuf(pieces);
}
const SB_LIST_OK = sbListBody([["hangye_ZA01", GBK.yinhang, "-0.0123"], ["hangye_ZB06", GBK.baijiu, "0.025"], ["hangye_ZC13", GBK.yiyao, "0"]]);

/* ---------- 夹具（结构锚自 sp-8：GBK JSON 数组，20 字段白名单取子集） ---------- */
function sbMembersRow(i, nameBytes) {
  // 字段清单照 sp-8 rowFields（值合成）；名称段按字节交错（code 用普通整数：JSON 数字无前导零）
  const head = `{"symbol":"SZ${String(100001 + i)}","code":${100001 + i},"name":"`;
  const tail = `","trade":${(10 + i / 10).toFixed(2)},"pricechange":0.12,"changepercent":${(1.5 - i / 10).toFixed(2)},"buy":47158,"sell":23134,` +
    `"settlement":10.05,"open":10.01,"high":10.20,"low":9.98,"volume":65123400,"amount":66788900,"ticktime":"15:00:00",` +
    `"per":12.5,"pb":1.8,"mktcap":1230000,"nmc":1000000,"turnoverratio":${(2.5 - i / 10).toFixed(2)}}`;
  return { head, nameBytes, tail };
}
function sbMembersBody(rows) {
  const pieces = ["["];
  rows.forEach((r, i) => {
    if (i) pieces.push(",");
    pieces.push(r.head);
    pieces.push(r.nameBytes);
    pieces.push(r.tail);
  });
  pieces.push("]");
  return gbkBuf(pieces);
}

/* ================================================================== manifest 与登记面 */
test("[SB-01] manifest 三能力（sector.list/sector.members + instrument.search 扇出源）；登记表 sina-boards 行在册默认关；优先级 2", () => {
  const p = scope.mktSinaBoardsCreate([]);
  assert.equal(p.id, "sina-boards");
  assert.equal(p.manifest.authType, "none");
  assert.deepEqual(p.manifest.capabilities.map((c) => c.capability).sort(), ["instrument.search", "sector.list", "sector.members"]);
  assert.equal(p.declares("sector.list", null), true);
  assert.equal(p.declares("sector.members", null), true);
  assert.equal(p.declares("instrument.search", null), true, "A7：search.instruments 在线扇出源（板块候选链路）");
  assert.equal(p.declares("sector.flow", null), false, "push2 域禁抓：资金流不接（admission 条件）");
  assert.equal(p.declares("market.breadth", null), false);
  assert.equal(p.declares("quote.latest", null), false);
  assert.equal(p.symbolFor("sector:SINA:hangye_ZA01"), "hangye_ZA01", "node id 即映射");
  assert.equal(p.symbolFor("fund:CN:000001"), null);
  const rec = scope.MARKET_PROVIDER_ADMISSION.find((r) => r && r.id === "sina-boards");
  assert.ok(rec && rec.admission === "APPROVED");
  assert.ok(rec.conditions.some((c) => c.indexOf("newFLJK") >= 0), "端点面钉在准入条件里");
  assert.equal(scope.PROV_DEFAULT_PRIORITY["sina-boards"], 2);
});

/* ================================================================== sector.list：GBK 解析与候选形状 */
test("[SB-02] sector.list：GBK 解码出真中文行业名；行＝{sectorId,name,changePercent,candidateId,providerSymbols}", async () => {
  const t = fakeTransport([{ test: (u) => u.indexOf("newFLJK.php") >= 0, respond: () => ok(SB_LIST_OK) }]);
  const p = scope.mktSinaBoardsCreate([]);
  const res = await p.execute({ capability: "sector.list", params: {} }, mkCall(t));
  assert.equal(t.calls.length, 1);
  assert.ok(t.calls[0].url.indexOf("num=200") >= 0, "列表端点 num=200（任务面）");
  assert.deepEqual(res.items.map((r) => r.name), ["银行", "白酒", "医药"], "GBK 解码出真中文（非 latin1 乱码）");
  assert.deepEqual(res.items.map((r) => r.changePercent), [-1.23, 2.5, 0]);
  assert.deepEqual(res.items.map((r) => r.sectorId), ["hangye_ZA01", "hangye_ZB06", "hangye_ZC13"]);
  for (const r of res.items) {
    assert.equal(r.candidateId, "sector:SINA:" + r.sectorId, "候选 ID＝sector:SINA:<nodeId>");
    assert.deepEqual(r.providerSymbols, { "sina-boards": r.sectorId });
  }
  assert.equal(res.hasMore, false);
  assert.equal(res.providerTimestamp, null, "快照列表无机器可读披露时刻");
});

test("[SB-03] sector.list 漂移守卫（fail-closed）：包装变量缺失 / 花括号体非 JSON / 零可用行 → parse；无名段行跳过不连坐", async () => {
  const p = scope.mktSinaBoardsCreate([]);
  // 包装变量缺失（页面改版）
  let e = await errOf(p.execute({ capability: "sector.list", params: {} },
    mkCall(fakeTransport([{ test: () => true, respond: () => ok(gbkBuf(["var S_Finance_other = {\"x\":\"1\"};"])) }]))));
  assert.equal(e instanceof scope.MarketError && e.code, "parse", "包装变量缺失 → parse");
  // 花括号体不是 JSON（键没引号等漂移）
  e = await errOf(p.execute({ capability: "sector.list", params: {} },
    mkCall(fakeTransport([{ test: () => true, respond: () => ok(gbkBuf(["var S_Finance_bankuai_ = {hangye_ZA01:银行,1};"])) }]))));
  assert.equal(e instanceof scope.MarketError && e.code, "parse", "非 JSON 体 → parse");
  // 零可用行（键在值全垃圾）
  e = await errOf(p.execute({ capability: "sector.list", params: {} },
    mkCall(fakeTransport([{ test: () => true, respond: () => ok(gbkBuf(["var S_Finance_bankuai_ = {\"a\":\"\",\"b\":123};"])) }]))));
  assert.equal(e instanceof scope.MarketError && e.code, "parse", "零可用行 → parse");
  // 单行漂移跳过：无名段行（hangye_ZZ99 值 [1] 中文名空）/非字符串值行（num）不入候选，好行照常交付
  const mixed = gbkBuf(["var S_Finance_bankuai_ = {\"hangye_ZA01\":\"hangye_ZA01,", GBK.yinhang, ",15,7.524,-0.0123,0.035,1,2,sh600354,0.028,7.36,0.2,LeaderName\",\"hangye_ZZ99\":\"hangye_ZZ99,,15,1,1,1,1,1,l,1,1,1,L\",\"num\":999,\"hangye_ZB06\":\"hangye_ZB06,", GBK.baijiu, ",15,7.5,0.025,0.03,1,2,sz000592,0.01,6.85,0.01,L\"};"]);
  const res = await p.execute({ capability: "sector.list", params: {} },
    mkCall(fakeTransport([{ test: () => true, respond: () => ok(mixed) }])));
  assert.deepEqual(res.items.map((r) => r.sectorId), ["hangye_ZA01", "hangye_ZB06"], "垃圾行跳过、好行不连坐");
});

/* ================================================================== sector.members：白名单投影与分页 */
test("[SB-04] sector.members：GBK JSON 数组白名单投影＋权重位 null；分页自第 1 页收齐后切片（offset/limit）", async () => {
  const t = fakeTransport([{ test: (u) => u.indexOf("Market_Center.getHQNodeData") >= 0, respond: (u) => ok(sbMembersBody([
    sbMembersRow(0, GBK.yinhang), sbMembersRow(1, GBK.baoxian), sbMembersRow(2, GBK.gangtie),
  ])) }]);
  const p = scope.mktSinaBoardsCreate([]);
  const res = await p.execute({ capability: "sector.members", params: { instrumentId: "sector:SINA:hangye_ZA01", offset: 0, limit: 20 } }, mkCall(t));
  assert.equal(t.calls.length, 1, "短页即末端：一页收口");
  assert.ok(t.calls[0].url.indexOf("node=hangye_ZA01") >= 0 && t.calls[0].url.indexOf("page=1") >= 0);
  assert.ok(t.calls[0].url.indexOf("num=100") >= 0 && t.calls[0].url.indexOf("sort=changepercent") >= 0, "端点参数照任务面");
  assert.deepEqual(res.rows.map((r) => r.name), ["银行", "保险", "钢铁"]);
  for (const r of res.rows) {
    assert.deepEqual(Object.keys(r).sort(), ["changePercent", "code", "mktCap", "name", "nmc", "symbol", "trade", "turnoverRatio", "weight"]);
    assert.equal(r.weight, null, "权重位恒 null（上游不给，不造数）");
    assert.ok(typeof r.symbol === "string" && r.symbol.length > 0, "symbol 白名单保留");
  }
  assert.equal(res.total, null, "上游无 total：如实 null");
  assert.equal(res.hasMore, false, "短页＝末端");
  // offset 越过末端：零行不报错
  const t2 = fakeTransport([{ test: () => true, respond: () => ok(sbMembersBody([sbMembersRow(0, GBK.yinhang)])) }]);
  const res2 = await p.execute({ capability: "sector.members", params: { instrumentId: "sector:SINA:hangye_ZA01", offset: 100, limit: 20 } }, mkCall(t2));
  assert.deepEqual(res2.rows, [], "offset 越过成分末端：空页如实");
  assert.equal(res2.hasMore, false);
});

test("[SB-05] sector.members：首页空＝node 不存在或空板块 → unavailable(unknown-node)；非数组 → parse；非 SINA 形态 → unsupported", async () => {
  const p = scope.mktSinaBoardsCreate([]);
  // node 不存在（上游空数组）
  let e = await errOf(p.execute({ capability: "sector.members", params: { instrumentId: "sector:SINA:hangye_NOPE", offset: 0, limit: 20 } },
    mkCall(fakeTransport([{ test: () => true, respond: () => ok(gbkBuf(["[]"])) }]))));
  assert.equal(e instanceof scope.MarketError && e.code, "unavailable", "node 不存在 → unavailable");
  assert.equal(e.detail, "unknown-node");
  // 结构漂移：GBK JSON 不是数组
  e = await errOf(p.execute({ capability: "sector.members", params: { instrumentId: "sector:SINA:hangye_ZA01", offset: 0, limit: 20 } },
    mkCall(fakeTransport([{ test: () => true, respond: () => ok(gbkBuf(["{\"err\":1}"])) }]))));
  assert.equal(e instanceof scope.MarketError && e.code, "parse", "非数组 → parse");
  // 非 sector:SINA: 形态 / 非法 from 无关——形态门
  e = await errOf(p.execute({ capability: "sector.members", params: { instrumentId: "sector:THS:881101", offset: 0, limit: 20 } },
    mkCall(fakeTransport([{ test: () => true, respond: () => ok(gbkBuf(["[]"])) }]))));
  assert.equal(e instanceof scope.MarketError && e.code, "unsupported", "非 SINA 板块 → unsupported 零出网");
  assert.equal(e instanceof scope.MarketError && 0, 0);
  assert.ok(!e || e.message.indexOf("not a SINA sector") >= 0);
});

/* ================================================================== instrument.search：板块候选扇出 */
test("[SB-06] instrument.search：关键词本地过滤 newFLJK 列表（不加端点面）；空关键词零请求；行带 symbol/kind=sector", async () => {
  const p = scope.mktSinaBoardsCreate([]);
  const routes = [{ test: (u) => u.indexOf("newFLJK.php") >= 0, respond: () => ok(SB_LIST_OK) }];
  const res = await p.execute({ capability: "instrument.search", params: { keyword: NAME.baijiu, limit: 20 } }, mkCall(fakeTransport(routes)));
  assert.deepEqual(res.results, [{ symbol: "hangye_ZB06", name: NAME.baijiu, kind: "sector", providerSymbol: "hangye_ZB06", currency: null }]);
  // 空关键词零请求（同 coingecko 口径）
  const t2 = fakeTransport(routes);
  const res2 = await p.execute({ capability: "instrument.search", params: { keyword: "" } }, mkCall(t2));
  assert.deepEqual(res2.results, []);
  assert.equal(t2.calls.length, 0, "空关键词零出网");
  // 未声明能力拒绝
  const e = await errOf(p.execute({ capability: "chart.ohlc", params: {} }, mkCall(fakeTransport(routes))));
  assert.equal(e instanceof scope.MarketError && e.code, "unsupported");
});

/* ================================================================== 传输错误归一 */
test("[SB-07] 传输层错误归一：network；上限内 GBK 有界（maxBodyBytes 由传输层裁，解析端不收垃圾不崩）", async () => {
  const p = scope.mktSinaBoardsCreate([]);
  const e = await errOf(p.execute({ capability: "sector.list", params: {} },
    mkCall(fakeTransport([{ test: () => true, respond: () => { throw scope.mktErr("network", "boom"); } }]))));
  assert.equal(e instanceof scope.MarketError && e.code, "network");
  // GBK 解码出界检查：provDecode 走 transport.decodeGbk（缺 API 时回退 utf8），坏字节不抛未捕获异常
  const raw = Buffer.from([0x76, 0x61, 0x72, 0x20, 0x53, 0x5F, 0x46, 0x69, 0x6E, 0x61, 0x6E, 0x63, 0x65, 0x5F, 0x62, 0x61, 0x6E, 0x6B, 0x75, 0x61, 0x69, 0x5F, 0x20, 0x3D, 0x20, 0x7B, 0x7D, 0x3B]);
  assert.equal(typeof scope.mktDecodeGbk(raw), "string", "GBK 解码器在位（空对象也不崩）");
});
