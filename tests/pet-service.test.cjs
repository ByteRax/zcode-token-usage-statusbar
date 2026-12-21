/* pet-service.test.cjs（D）——06-service.cjs 协议编排：动作白名单、计划 token、并发闸、
 * 取消、进度与分块推送、本地导入（dialog 注入）、在线链（fetchBounded/resolveHeadSha 注入）。
 * 零联网、零真实 ~/.zcode、store 用 04-store 真实实现 + 临时目录、config 用按合同 §6 形状的
 * 桩（05-config.cjs 就绪后由主 Agent 集成真实 config 用例）。 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { loadPetLibrary } = require("./helpers/pet_load.cjs");
const REPO_ROOT = path.join(__dirname, "..");

const pet = loadPetLibrary();

const HEAD_SHA = "a".repeat(40);
const PET_ID = "cutepet--alice";
const PET_KEY = "acp-" + PET_ID;
const MANIFEST_URL = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/" + HEAD_SHA + "/pets/" + PET_ID + "/pet.json";
const ATLAS_URL = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/" + HEAD_SHA + "/pets/" + PET_ID + "/spritesheet.webp";
const INDEX_URL = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/" + HEAD_SHA + "/install-manifest.json";

/* ---------- fixtures ---------- */

function riffWebp(width, height) {
  // 扩展格式 = VP8X（Alpha 位 0x10）+ 图像块；只有 VP8X 的缓冲区不是完整 WebP（02-image 现要求图像块在场）
  const payload = Buffer.alloc(10);
  payload[0] = 0x10;
  payload.writeUIntLE(width - 1, 4, 3);
  payload.writeUIntLE(height - 1, 7, 3);
  const bits = (width - 1) + ((height - 1) * 16384);
  const img = Buffer.from([0x2f, bits & 0xFF, (bits >>> 8) & 0xFF, (bits >>> 16) & 0xFF, (bits >>> 24) & 0xFF]);
  const body = [Buffer.from("WEBP", "latin1")];
  const head = Buffer.alloc(8);
  head.write("VP8X", 0, "latin1");
  head.writeUInt32LE(10, 4);
  const head2 = Buffer.alloc(8);
  head2.write("VP8L", 0, "latin1");
  head2.writeUInt32LE(img.length, 4);
  body.push(head, payload, head2, img);
  const out = Buffer.concat([Buffer.from("RIFF", "latin1"), Buffer.alloc(4)].concat(body));
  out.writeUInt32LE(4 + 8 + 10 + 8 + img.length, 4);
  return out;
}

function sha256(buf) { return crypto.createHash("sha256").update(buf).digest("hex"); }

function makePetJson(id) {
  return Buffer.from(JSON.stringify({ id, displayName: "Cute Pet", spritesheetPath: "spritesheet.webp", spriteVersionNumber: 1 }), "utf8");
}

const ATLAS_BYTES = riffWebp(1536, 1872);

function acpIndex(id, mSha, mBytes, aSha, aBytes) {
  return Buffer.from(JSON.stringify({
    schemaVersion: 1,
    pets: { [id]: { petJsonSha256: mSha, petJsonBytes: mBytes, spritesheetSha256: aSha, spritesheetBytes: aBytes, spriteVersionNumber: 1, spritesheetWidth: 1536, spritesheetHeight: 1872 } },
  }), "utf8");
}

/* ---------- stubs（按合同 §6/§7 形状） ---------- */

function stubConfig() {
  let revision = 0;
  let config = { schemaVersion: 1, revision: 0, enabledCustomIds: [], placement: "composer", lookEnabled: true, hoverEnabled: true, radius: 220, scalePercent: 100, freePositions: {} };
  const PATCH_KEYS = ["enabledCustomIds", "placement", "lookEnabled", "hoverEnabled", "radius", "scalePercent", "freePositions"];
  return {
    get() { return { state: "ok", revision, config: JSON.parse(JSON.stringify(config)) }; },
    set(expectedRevision, patch) {
      if (expectedRevision !== revision) return Promise.reject(pet.petErr("conflict"));
      const keys = Object.keys(patch || {});
      for (let i = 0; i < keys.length; i++) {
        if (PATCH_KEYS.indexOf(keys[i]) < 0) return Promise.reject(pet.petErr("invalid", keys[i]));
      }
      revision += 1;
      config = Object.assign({}, config, patch, { revision });
      return Promise.resolve({ ok: true, revision, config: JSON.parse(JSON.stringify(config)) });
    },
  };
}

function stubBus() {
  const pushes = [];
  const replies = [];
  return {
    pushes,
    replies,
    push: (wc, msg) => { pushes.push(msg); return Promise.resolve(true); },
    broadcast: (msg) => { pushes.push(msg); return Promise.resolve(true); },
    deliver: (wc, requestId, result) => { replies.push({ requestId, result }); return Promise.resolve(true); },
    replyOf(id) { return replies.filter((r) => r.requestId === id).pop(); },
  };
}

function makeFetchBounded(urlMap, state) {
  return async function (url, opts) {
    state.calls.push(url);
    const spec = urlMap[url];
    if (!spec) throw pet.petErr("network", "stub unexpected url");
    if (spec.hang) {
      return new Promise((resolve, reject) => {
        const on = () => reject(Object.assign(new Error("aborted"), { code: "cancelled" }));
        if (opts.signal && opts.signal.aborted) return on();
        opts.signal.addEventListener("abort", on);
      });
    }
    if (opts.signal && opts.signal.aborted) throw pet.petErr("cancelled");
    if (opts.onProgress) opts.onProgress(spec.bytes.length, spec.bytes.length);   // 模拟 petFetchBounded 的流式进度语义
    return { bytes: spec.bytes, finalUrl: url, hops: [url] };
  };
}

function makeService(opts) {
  opts = opts || {};
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pet-service-test-"));
  const bus = stubBus();
  const state = { calls: [] };
  let nowMs = 1700000000000;
  const lib = pet.createPetLibrary({
    store: pet.createPetStore({ root: path.join(tmp, "pets") }),
    config: opts.config || stubConfig(),
    fetchBounded: opts.fetchBounded || makeFetchBounded(opts.fetchMap || {}, state),
    resolveHeadSha: opts.resolveHeadSha || (async () => HEAD_SHA),
    nativeImage: opts.nativeImage || null,
    dialog: opts.dialog || null,
    BrowserWindow: opts.BrowserWindow || null,
    push: bus.push,
    deliver: bus.deliver,
    broadcast: opts.broadcast !== undefined ? opts.broadcast : bus.broadcast,
    log: function () { },
    now: opts.now || (() => nowMs),
  });
  return {
    tmp, bus, state, lib,
    setNow: (v) => { nowMs = v; },
    cleanup: () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } },
  };
}

function okAcpFetchMap(overrides) {
  const mBytes = makePetJson(PET_ID);
  const aBytes = ATLAS_BYTES;
  const map = {
    [INDEX_URL]: { bytes: acpIndex(PET_ID, sha256(mBytes), mBytes.length, sha256(aBytes), aBytes.length) },
    [MANIFEST_URL]: { bytes: mBytes },
    [ATLAS_URL]: { bytes: aBytes },
  };
  return overrides ? Object.assign(map, overrides) : map;
}

/* 向 index 追加另一个 acp id 的合法记录与其 pet.json 资源 */
function mapWithExtraAcp(map, id) {
  const mBytes = makePetJson(id);
  const idx = JSON.parse(map[INDEX_URL].bytes.toString("utf8"));
  idx.pets[id] = { petJsonSha256: sha256(mBytes), petJsonBytes: mBytes.length, spritesheetSha256: sha256(ATLAS_BYTES), spritesheetBytes: ATLAS_BYTES.length, spriteVersionNumber: 1, spritesheetWidth: 1536, spritesheetHeight: 1872 };
  map[INDEX_URL] = { bytes: Buffer.from(JSON.stringify(idx)) };
  map["https://raw.githubusercontent.com/legeling/awesome-codex-pet/" + HEAD_SHA + "/pets/" + id + "/pet.json"] = { bytes: mBytes };
  return map;
}

let reqSeq = 0;
function req(action, extra) {
  reqSeq += 1;
  return Object.assign({ action, requestId: "r" + reqSeq }, extra || {});
}

async function resolveAndInstall(svc, wc, opts) {
  opts = opts || {};
  const r1 = req("pet-lib-resolve", { text: "npx --yes @legeling/codex-pet install " + PET_ID });
  await svc.lib.handle(r1, wc);
  const plan = svc.bus.replyOf(r1.requestId).result;
  assert.strictEqual(plan.ok, true, "resolve failed: " + JSON.stringify(plan));
  const r2 = req("pet-lib-install", { token: plan.plan.token, replaceApproved: opts.replaceApproved });
  await svc.lib.handle(r2, wc);
  return { plan: plan.plan, reply: svc.bus.replyOf(r2.requestId).result };
}

/* ---------- tests ---------- */

test("list/config-get reply with frozen protocol envelope and caps", async () => {
  const svc = makeService();
  try {
    await svc.lib.handle(req("pet-lib-list"), { id: 1 });
    const r = svc.bus.replyOf("r" + reqSeq).result;
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.protocol, 1);
    assert.strictEqual(r.revision, 0);
    assert.deepStrictEqual(r.packages, []);
    assert.strictEqual(r.caps.maxPackages, 50);
    await svc.lib.handle(req("pet-config-get"), { id: 1 });
    const c = svc.bus.replyOf("r" + reqSeq).result;
    assert.strictEqual(c.ok, true);
    assert.strictEqual(c.config.placement, "composer");
  } finally { svc.cleanup(); }
});

test("strict key whitelist: extra keys are invalid, unknown sub-actions unsupported", async () => {
  const svc = makeService();
  try {
    await svc.lib.handle(req("pet-lib-list", { evil: 1 }), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.error, "invalid");
    await svc.lib.handle(req("pet-lib-frobnicate"), { id: 1 });
    const r = svc.bus.replyOf("r" + reqSeq).result;
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.kind, "unsupported");
    await svc.lib.handle(req("evil-action"), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.kind, "unsupported");
    const badReq = { action: "pet-lib-list", requestId: "x".repeat(121) };
    await svc.lib.handle(badReq, { id: 1 });
    assert.strictEqual(svc.bus.replies.length, 3);   // 非法 requestId 不回执
  } finally { svc.cleanup(); }
});

test("pet-config-set enforces CAS and broadcasts config", async () => {
  const svc = makeService();
  try {
    await svc.lib.handle(req("pet-config-set", { expectedRevision: 0, patch: { radius: 300 } }), { id: 1 });
    const ok = svc.bus.replyOf("r" + reqSeq).result;
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.config.radius, 300);
    const frames = svc.bus.pushes.filter((m) => m.kind === "config");
    assert.strictEqual(frames.length, 1);
    await svc.lib.handle(req("pet-config-set", { expectedRevision: 0, patch: { radius: 200 } }), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.error, "conflict");
    await svc.lib.handle(req("pet-config-set", { expectedRevision: 1, patch: { schemaVersion: 9 } }), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.error, "invalid");
  } finally { svc.cleanup(); }
});

test("bare slug resolves to provider confirmation; install with that token is rejected", async () => {
  const svc = makeService({ fetchMap: mapWithExtraAcp(okAcpFetchMap(), "justapet") });   // 带 provider 重发后 resolve 会拉 index
  try {
    const r1 = req("pet-lib-resolve", { text: "justapet" });
    await svc.lib.handle(r1, { id: 1 });
    const plan = svc.bus.replyOf(r1.requestId).result;
    assert.strictEqual(plan.ok, true);
    assert.strictEqual(plan.plan.requiresProviderConfirmation, true);
    assert.strictEqual(plan.plan.provider, null);
    const r2 = req("pet-lib-install", { token: plan.plan.token });
    await svc.lib.handle(r2, { id: 1 });
    assert.strictEqual(svc.bus.replyOf(r2.requestId).result.error, "invalid");
    const r3 = req("pet-lib-resolve", { text: "justapet", provider: "awesome-codex-pet" });
    await svc.lib.handle(r3, { id: 1 });
    const plan2 = svc.bus.replyOf(r3.requestId).result;
    assert.strictEqual(plan2.ok, true);
    assert.strictEqual(plan2.plan.provider, "awesome-codex-pet");
    assert.strictEqual(plan2.plan.requiresProviderConfirmation, false);
  } finally { svc.cleanup(); }
});

test("acp resolve + install downloads, verifies, persists and broadcasts view", async () => {
  const svc = makeService({ fetchMap: okAcpFetchMap() });
  try {
    const { reply } = await resolveAndInstall(svc, { id: 1 });
    assert.strictEqual(reply.ok, true);
    assert.strictEqual(reply.protocol, 1);
    assert.strictEqual(reply.package.key, PET_KEY);
    assert.strictEqual(reply.package.format, 1);
    assert.strictEqual(reply.package.atlas.mime, "image/webp");
    const view = svc.bus.pushes.filter((m) => m.kind === "view");
    assert.strictEqual(view.length, 1);
    assert.strictEqual(view[0].packages.length, 1);
    const progress = svc.bus.pushes.filter((m) => m.kind === "progress");
    assert.ok(progress.length >= 2);
    assert.deepStrictEqual(progress.map((p) => p.phase), ["download", "verify", "save"]);
    assert.strictEqual(progress[0].taskId, reply.taskId);
  } finally { svc.cleanup(); }
});

test("acp manifest with upstream gallery field kind installs after channel-boundary strip; raw-byte reconciliation intact (2026-12)", async () => {
  /* 上游画廊生成器给 pet.json 加了 "kind":"object"（真机 happynailong--aquaxyy 实测）：渠道边界
   * 剥除后可装；index 对账哈希仍按含 kind 的原始字节（记录改按剥除后字节必 hash_mismatch）；
   * 落盘保留上游原文（acp 有上游校验和，与 share 渠道落盘剥除件不同）。 */
  const mBytes = Buffer.from(JSON.stringify({ id: PET_ID, displayName: "Cute Pet", description: "A belly-laughing pet.", spriteVersionNumber: 1, spritesheetPath: "spritesheet.webp", kind: "object" }), "utf8");
  const map = okAcpFetchMap();
  map[INDEX_URL] = { bytes: acpIndex(PET_ID, sha256(mBytes), mBytes.length, sha256(ATLAS_BYTES), ATLAS_BYTES.length) };
  map[MANIFEST_URL] = { bytes: mBytes };
  const svc = makeService({ fetchMap: map });
  try {
    const { reply } = await resolveAndInstall(svc, { id: 1 });
    assert.strictEqual(reply.ok, true, JSON.stringify(reply));
    assert.strictEqual(reply.package.key, PET_KEY);
    const savedRaw = fs.readFileSync(path.join(svc.tmp, "pets", "packages", PET_KEY, "gen-1", "pet.json"));
    assert.deepStrictEqual(JSON.parse(savedRaw.toString("utf8")), JSON.parse(mBytes.toString("utf8")), "落盘保留上游原文（含 kind）");
    /* 对账仍咬原始字节：index 记录若按剥除后字节的哈希/长度给，安装必须 hash_mismatch */
    const stripped = Buffer.from(JSON.stringify({ id: PET_ID, displayName: "Cute Pet", description: "A belly-laughing pet.", spriteVersionNumber: 1, spritesheetPath: "spritesheet.webp" }), "utf8");
    const wrongRec = okAcpFetchMap();
    wrongRec[INDEX_URL] = { bytes: acpIndex(PET_ID, sha256(stripped), stripped.length, sha256(ATLAS_BYTES), ATLAS_BYTES.length) };
    wrongRec[MANIFEST_URL] = { bytes: mBytes };
    const svc2 = makeService({ fetchMap: wrongRec });
    try {
      const { reply: r2 } = await resolveAndInstall(svc2, { id: 1 });
      assert.strictEqual(r2.ok, false);
      assert.strictEqual(r2.error, "hash_mismatch");
      assert.strictEqual(r2.stage, "verify");
    } finally { svc2.cleanup(); }
  } finally { svc.cleanup(); }
});

test("resolve rejects unknown index record; install rejects hash mismatch and id mismatch", async () => {
  const svc = makeService({ fetchMap: okAcpFetchMap() });
  try {
    const r1 = req("pet-lib-resolve", { text: "npx --yes @legeling/codex-pet install ghost--x" });
    await svc.lib.handle(r1, { id: 1 });
    assert.strictEqual(svc.bus.replyOf(r1.requestId).result.error, "not_found");

    const badHash = okAcpFetchMap();
    const m = makePetJson(PET_ID);
    badHash[INDEX_URL] = { bytes: acpIndex(PET_ID, sha256(m) === "x".repeat(64) ? "y".repeat(64) : "f".repeat(64), m.length, sha256(ATLAS_BYTES), ATLAS_BYTES.length) };
    const svc2 = makeService({ fetchMap: badHash });
    try {
      const { reply } = await resolveAndInstall(svc2, { id: 1 });
      assert.strictEqual(reply.ok, false);
      assert.strictEqual(reply.error, "hash_mismatch");
      assert.strictEqual(reply.stage, "verify");
    } finally { svc2.cleanup(); }

    const wrongId = okAcpFetchMap();
    wrongId[MANIFEST_URL] = { bytes: makePetJson("other--id") };
    const svc3 = makeService({ fetchMap: wrongId });
    try {
      const { reply } = await resolveAndInstall(svc3, { id: 1 });
      assert.strictEqual(reply.error, "id_mismatch");
    } finally { svc3.cleanup(); }
  } finally { svc.cleanup(); }
});

test("same content reinstall is idempotent; different content replies exists and keeps token; approved flow replaces", async () => {
  const map = okAcpFetchMap();
  const svc = makeService({ fetchMap: map });
  try {
    const first = await resolveAndInstall(svc, { id: 1 });
    assert.strictEqual(first.reply.ok, true);
    // 同键同内容（index 记录的哈希/字节与既有包逐项一致，合同 §6）：plan 不要求确认，install 幂等成功、不下载、不写盘
    const r1 = req("pet-lib-resolve", { text: "npx --yes @legeling/codex-pet install " + PET_ID });
    await svc.lib.handle(r1, { id: 1 });
    const plan = svc.bus.replyOf(r1.requestId).result.plan;
    assert.strictEqual(plan.replaceRequested, false);
    assert.strictEqual(plan.sameContent, true);
    assert.strictEqual(plan.existing.key, PET_KEY);
    const callsBefore = svc.state.calls.length;
    const rSame = req("pet-lib-install", { token: plan.token });
    await svc.lib.handle(rSame, { id: 1 });
    const idem = svc.bus.replyOf(rSame.requestId).result;
    assert.strictEqual(idem.ok, true, JSON.stringify(idem));
    assert.strictEqual(idem.revision, first.reply.revision, "idempotent install does not bump the library revision");
    assert.strictEqual(idem.package.key, PET_KEY);
    assert.strictEqual(svc.state.calls.length, callsBefore, "no download for identical content");
    assert.strictEqual(svc.lib.status().tokens, 0, "the idempotent install consumes its token");
    // 上游更新（displayName 变了 → manifest 哈希变）：exists 且保留 token；确认后替换
    const m2 = Buffer.from(JSON.stringify({ id: PET_ID, displayName: "Cute Pet v2", spritesheetPath: "spritesheet.webp", spriteVersionNumber: 1 }), "utf8");
    map[INDEX_URL] = { bytes: acpIndex(PET_ID, sha256(m2), m2.length, sha256(ATLAS_BYTES), ATLAS_BYTES.length) };
    map[MANIFEST_URL] = { bytes: m2 };
    const r2 = req("pet-lib-resolve", { text: "npx --yes @legeling/codex-pet install " + PET_ID });
    await svc.lib.handle(r2, { id: 1 });
    const plan2 = svc.bus.replyOf(r2.requestId).result.plan;
    assert.strictEqual(plan2.replaceRequested, true);
    assert.strictEqual(plan2.sameContent, false);
    const r3 = req("pet-lib-install", { token: plan2.token });
    await svc.lib.handle(r3, { id: 1 });
    const ex = svc.bus.replyOf(r3.requestId).result;
    assert.strictEqual(ex.error, "exists");
    assert.ok(String(ex.detail).indexOf(PET_KEY) >= 0);   // detail 是 ≤120 安全串；结构化确认信息走 plan.existing
    const r4 = req("pet-lib-install", { token: plan2.token, replaceApproved: true });
    await svc.lib.handle(r4, { id: 1 });
    const ok = svc.bus.replyOf(r4.requestId).result;
    assert.strictEqual(ok.ok, true, JSON.stringify(ok));
    assert.strictEqual(ok.package.displayName, "Cute Pet v2");
    assert.ok(ok.revision > idem.revision);
  } finally { svc.cleanup(); }
});

test("token lifecycle: expiry, cross-window replay, single use", async () => {
  const svc = makeService({ fetchMap: okAcpFetchMap() });
  try {
    const r1 = req("pet-lib-resolve", { text: "npx --yes @legeling/codex-pet install " + PET_ID });
    await svc.lib.handle(r1, { id: 1 });
    const token = svc.bus.replyOf(r1.requestId).result.plan.token;
    svc.setNow(1700000000000 + 11 * 60 * 1000);
    await svc.lib.handle(req("pet-lib-install", { token }), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.error, "token_expired");

    const svc2 = makeService({ fetchMap: okAcpFetchMap() });
    try {
      const a = req("pet-lib-resolve", { text: "npx --yes @legeling/codex-pet install " + PET_ID });
      await svc2.lib.handle(a, { id: 1 });
      const tok = svc2.bus.replyOf(a.requestId).result.plan.token;
      await svc2.lib.handle(req("pet-lib-install", { token: tok }), { id: 2 });
      assert.strictEqual(svc2.bus.replyOf("r" + reqSeq).result.error, "token_invalid");
      const b = req("pet-lib-install", { token: tok });
      await svc2.lib.handle(b, { id: 1 });
      assert.strictEqual(svc2.bus.replyOf(b.requestId).result.ok, true);
      await svc2.lib.handle(req("pet-lib-install", { token: tok }), { id: 1 });
      assert.strictEqual(svc2.bus.replyOf("r" + reqSeq).result.error, "token_invalid");
    } finally { svc2.cleanup(); }
  } finally { svc.cleanup(); }
});

test("concurrency caps: 2 global, 1 per sender; cancel aborts pending install", async () => {
  const mBytes = makePetJson(PET_ID);
  const r = {
    [INDEX_URL]: okAcpFetchMap()[INDEX_URL],
    [MANIFEST_URL]: { bytes: mBytes, hang: true },   // install 挂在 manifest 下载
  };
  const svc = makeService({ fetchMap: r });
  try {
    const resolveText = "npx --yes @legeling/codex-pet install " + PET_ID;
    const p1 = req("pet-lib-resolve", { text: resolveText });
    await svc.lib.handle(p1, { id: 1 });
    const tok1 = svc.bus.replyOf(p1.requestId).result.plan.token;
    const p2 = req("pet-lib-resolve", { text: resolveText });
    await svc.lib.handle(p2, { id: 1 });
    const tok2 = svc.bus.replyOf(p2.requestId).result.plan.token;
    const i1 = req("pet-lib-install", { token: tok1 });
    const installPromise = svc.lib.handle(i1, { id: 1 });
    await new Promise((r2) => setTimeout(r2, 20));
    const st1 = svc.lib.status();
    assert.strictEqual(st1.tasks.length, 1);
    // 同窗第二个任务 → busy(sender)
    const i2 = req("pet-lib-install", { token: tok2 });
    await svc.lib.handle(i2, { id: 1 });
    assert.strictEqual(svc.bus.replyOf(i2.requestId).result.error, "busy");
    // 第二窗填满全局 2；第三窗的 resolve 与安装任务共用名额 → busy(global)（J-R1-MAIN-07：在途 resolve 受并发限流）
    const pA = req("pet-lib-resolve", { text: resolveText });
    await svc.lib.handle(pA, { id: 2 });
    const tokA = svc.bus.replyOf(pA.requestId).result.plan.token;
    const iA = req("pet-lib-install", { token: tokA });
    svc.lib.handle(iA, { id: 2 });
    await new Promise((r2) => setTimeout(r2, 20));
    assert.strictEqual(svc.lib.status().tasks.length, 2);
    const pB = req("pet-lib-resolve", { text: resolveText });
    await svc.lib.handle(pB, { id: 3 });
    assert.strictEqual(svc.bus.replyOf(pB.requestId).result.error, "busy");
    assert.strictEqual(svc.bus.replyOf(pB.requestId).result.detail, "global");
    assert.strictEqual(svc.lib.status().tokens, 1, "a rejected resolve issues no token (only the uninstalled plan of window 1 is left)");
    // 取消窗 1 任务
    const st = svc.lib.status();
    const task1 = st.tasks.filter((t) => t.wcId === 1)[0];
    await svc.lib.handle(req("pet-lib-cancel", { taskId: task1.taskId }), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.cancelled, true);
    await installPromise;
    assert.strictEqual(svc.bus.replyOf(i1.requestId).result.error, "cancelled");
    await svc.lib.handle(req("pet-lib-cancel", { taskId: task1.taskId }), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.cancelled, false);
    svc.lib.disposeAll();
  } finally { svc.cleanup(); }
});

test("cancelByWc aborts tasks and drops tokens for that window", async () => {
  const svc = makeService({ fetchMap: okAcpFetchMap() });
  try {
    const p1 = req("pet-lib-resolve", { text: "npx --yes @legeling/codex-pet install " + PET_ID });
    await svc.lib.handle(p1, { id: 7 });
    const tok = svc.bus.replyOf(p1.requestId).result.plan.token;
    svc.lib.cancelByWc(7);
    await svc.lib.handle(req("pet-lib-install", { token: tok }), { id: 7 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.error, "token_invalid");
    svc.lib.disposeAll();
    assert.strictEqual(svc.lib.status().tasks.length, 0);
    assert.strictEqual(svc.lib.status().tokens, 0);
  } finally { svc.cleanup(); }
});

test("resolve is registered per window: cancelByWc / disposeAll abort its download and a late completion issues no token", { timeout: 10000 }, async () => {
  let captured = null;
  let release = null;
  const base = makeFetchBounded(okAcpFetchMap(), { calls: [] });
  const svc = makeService({
    fetchBounded: (url, opts) => {
      if (!url.endsWith("install-manifest.json")) return base(url, opts);
      captured = opts.signal;
      return new Promise((resolve) => { release = () => resolve({ bytes: okAcpFetchMap()[INDEX_URL].bytes }); });   // 替身不理会中止信号
    },
  });
  try {
    const text = "npx --yes @legeling/codex-pet install " + PET_ID;
    const p1 = req("pet-lib-resolve", { text });
    const pending = svc.lib.handle(p1, { id: 77 });
    await new Promise((r) => setTimeout(r, 10));
    svc.lib.cancelByWc(77);
    assert.strictEqual(captured.aborted, true, "cancelByWc aborts the in-flight resolve download");
    release();
    await pending;
    const late = svc.bus.replyOf(p1.requestId).result;
    assert.strictEqual(late.ok, false);
    assert.strictEqual(late.error, "cancelled");
    assert.strictEqual(svc.lib.status().tokens, 0, "no orphan token for a dead window");
    assert.strictEqual(svc.lib.status().tasks.length, 0, "the in-flight resolve leaves no task row behind");
    const p2 = req("pet-lib-resolve", { text });
    const pending2 = svc.lib.handle(p2, { id: 1 });
    await new Promise((r) => setTimeout(r, 10));
    const captured2 = captured;
    svc.lib.disposeAll();
    assert.strictEqual(captured2.aborted, true, "disposeAll (hot swap / quit) aborts in-flight resolves too");
    release();
    await pending2;
    assert.strictEqual(svc.lib.status().tokens, 0);
  } finally { svc.cleanup(); }
});

test("ABA: a package installed or removed by another window after resolve makes the stale plan conflict", { timeout: 10000 }, async () => {
  const map = okAcpFetchMap();
  const mB = Buffer.from(JSON.stringify({ id: PET_ID, displayName: "Other Window", spritesheetPath: "spritesheet.webp", spriteVersionNumber: 1 }), "utf8");
  let serveB = false;
  const svc = makeService({
    fetchBounded: (url, opts) => {
      if (serveB && url === MANIFEST_URL) return Promise.resolve({ bytes: mB });
      if (serveB && url === INDEX_URL) return Promise.resolve({ bytes: acpIndex(PET_ID, sha256(mB), mB.length, sha256(ATLAS_BYTES), ATLAS_BYTES.length) });
      return makeFetchBounded(map, svc.state)(url, opts);
    },
  });
  try {
    const A = { id: 1 };
    const B = { id: 2 };
    const text = "npx --yes @legeling/codex-pet install " + PET_ID;
    const ra = req("pet-lib-resolve", { text });
    await svc.lib.handle(ra, A);
    const planA = svc.bus.replyOf(ra.requestId).result.plan;
    assert.strictEqual(planA.existing, null, "window A resolved while the package did not exist");
    serveB = true;
    const rb = req("pet-lib-resolve", { text });
    await svc.lib.handle(rb, B);
    const ib = req("pet-lib-install", { token: svc.bus.replyOf(rb.requestId).result.plan.token });
    await svc.lib.handle(ib, B);
    assert.strictEqual(svc.bus.replyOf(ib.requestId).result.ok, true);
    // 窗 A 的计划是「包不存在」时签发的：即便带 replaceApproved 也不得覆盖别的窗口刚装的包
    serveB = false;
    const ia = req("pet-lib-install", { token: planA.token, replaceApproved: true });
    await svc.lib.handle(ia, A);
    assert.strictEqual(svc.bus.replyOf(ia.requestId).result.error, "conflict");
    let view = svc.lib.view();
    assert.strictEqual(view.packages.length, 1);
    assert.strictEqual(view.packages[0].displayName, "Other Window", "the stale plan overwrote nothing");
    // 反向：resolve 时包在、install 前被别的窗口删掉 → 同样 conflict（重新 resolve 即可）
    const rc = req("pet-lib-resolve", { text });
    await svc.lib.handle(rc, A);
    const planC = svc.bus.replyOf(rc.requestId).result.plan;
    assert.strictEqual(planC.existing.key, PET_KEY);
    const rm = req("pet-lib-remove", { key: PET_KEY, expectedRevision: view.revision });
    await svc.lib.handle(rm, B);
    assert.strictEqual(svc.bus.replyOf(rm.requestId).result.ok, true, JSON.stringify(svc.bus.replyOf(rm.requestId).result));
    const ic = req("pet-lib-install", { token: planC.token, replaceApproved: true });
    await svc.lib.handle(ic, A);
    assert.strictEqual(svc.bus.replyOf(ic.requestId).result.error, "conflict");
    view = svc.lib.view();
    assert.strictEqual(view.packages.length, 0);
  } finally { svc.cleanup(); }
});

test("token caps: oldest plan yields at the per-window cap, global cap holds, expired tokens are swept", { timeout: 15000 }, async () => {
  const svc = makeService({ fetchMap: okAcpFetchMap() });
  const resolve = async (wc) => {
    const r = req("pet-lib-resolve", { text: "npx --yes @legeling/codex-pet install " + PET_ID });
    await svc.lib.handle(r, wc);
    const res = svc.bus.replyOf(r.requestId).result;
    assert.strictEqual(res.ok, true, JSON.stringify(res));
    return res.plan.token;
  };
  try {
    const mine = [];
    for (let i = 0; i < 5; i++) mine.push(await resolve({ id: 1 }));
    assert.strictEqual(svc.lib.status().tokens, 4, "per-window cap");
    await svc.lib.handle(req("pet-lib-install", { token: mine[0] }), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.error, "token_invalid", "the oldest plan of the window was evicted");
    assert.strictEqual(mine[4].length > 0, true);
    svc.lib.cancelByWc(1);
    // 全局上限：4 个窗口 × 4 = 16；第 5 个窗口签发时挤掉全局最早的那个（窗 1 的第一个计划）
    const rows = [];
    for (let w = 1; w <= 4; w++) {
      const row = [];
      for (let i = 0; i < 4; i++) row.push(await resolve({ id: w }));
      rows.push(row);
    }
    assert.strictEqual(svc.lib.status().tokens, 16);
    await resolve({ id: 5 });
    assert.strictEqual(svc.lib.status().tokens, 16, "global cap");
    await svc.lib.handle(req("pet-lib-install", { token: rows[0][0] }), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.error, "token_invalid", "the globally oldest plan was evicted");
    await svc.lib.handle(req("pet-lib-install", { token: rows[0][1] }), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.ok, true, "later plans of the same window survive");
    // 过期清扫：TTL 过后下一次签发顺手清掉全部过期令牌
    svc.lib.cancelByWc(1);
    svc.lib.cancelByWc(2);
    svc.lib.cancelByWc(3);
    svc.lib.cancelByWc(4);
    assert.ok(svc.lib.status().tokens >= 1);
    svc.setNow(1700000000000 + 11 * 60 * 1000);
    await resolve({ id: 9 });
    assert.strictEqual(svc.lib.status().tokens, 1, "expired tokens are swept on the next issue");
  } finally { svc.cleanup(); }
});

test("import-local stats the picked path before reading: directory or oversized file replies bad_zip without a read", { timeout: 15000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pet-import-stat-"));
  const big = path.join(dir, "big.zip");
  fs.closeSync(fs.openSync(big, "w"));
  fs.truncateSync(big, 16 * 1024 * 1024 + 1);   // 稀疏文件：逻辑 16MiB+1，不占盘
  const realRead = fs.promises.readFile;
  let reads = 0;
  fs.promises.readFile = function () { reads += 1; return realRead.apply(this, arguments); };
  try {
    for (const pair of [[dir, "not a regular file"], [big, "zip too large"]]) {
      const svc = makeService({
        dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [pair[0]] }) },
        BrowserWindow: { fromWebContents: (wc) => ({ id: wc.id }) },
      });
      try {
        const r = req("pet-lib-import-local");
        await svc.lib.handle(r, { id: 1 });
        const res = svc.bus.replyOf(r.requestId).result;
        assert.strictEqual(res.ok, false, JSON.stringify(res));
        assert.strictEqual(res.error, "bad_zip");
        assert.strictEqual(res.detail, pair[1]);
        assert.strictEqual(svc.lib.status().tokens, 0);
      } finally { svc.cleanup(); }
    }
    assert.strictEqual(reads, 0, "neither a directory nor an oversized archive reaches readFile");
  } finally {
    fs.promises.readFile = realRead;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("petdex two-file download keeps progress total null (Content-Length is never locked in as the total)", { timeout: 10000 }, async () => {
  const script = "curl -e https://petdex.dev/ https://assets.petdex.dev/pets/boba-123/petjson.json\ncurl -e https://petdex.dev/ https://assets.petdex.dev/pets/boba-123/sprite.webp\n";
  const man = Buffer.from(JSON.stringify({ id: "boba", displayName: "Boba", description: "otter", spritesheetPath: "spritesheet.webp" }), "utf8");   // 真实 petdex 清单：声明的永远是逻辑名
  let tick = 1000;
  const svc = makeService({
    now: () => tick,
    fetchBounded: async (url, opts) => {
      if (url.includes("/install/")) return { bytes: Buffer.from(script) };
      tick += 300;
      if (url.endsWith("petjson.json")) {
        if (opts.onProgress) { opts.onProgress(20, man.length); tick += 300; opts.onProgress(man.length, man.length); }
        return { bytes: man };
      }
      if (opts.onProgress) { opts.onProgress(10, ATLAS_BYTES.length); tick += 300; opts.onProgress(ATLAS_BYTES.length, ATLAS_BYTES.length); }
      return { bytes: ATLAS_BYTES };
    },
  });
  try {
    const r1 = req("pet-lib-resolve", { text: "npx petdex install boba" });
    await svc.lib.handle(r1, { id: 1 });
    const plan = svc.bus.replyOf(r1.requestId).result;
    assert.strictEqual(plan.ok, true, JSON.stringify(plan));
    const i1 = req("pet-lib-install", { token: plan.plan.token });
    await svc.lib.handle(i1, { id: 1 });
    assert.strictEqual(svc.bus.replyOf(i1.requestId).result.ok, true, JSON.stringify(svc.bus.replyOf(i1.requestId).result));
    const dl = svc.bus.pushes.filter((m) => m.kind === "progress" && m.phase === "download");
    assert.ok(dl.length >= 2, "download progress was reported");
    assert.deepStrictEqual(dl.map((m) => m.total), dl.map(() => null), "total stays null while the byte total is unknown");
    assert.deepStrictEqual(dl.map((m) => m.received), dl.map((m) => m.received).sort((a, b) => a - b), "received is monotonic");
    const last = svc.bus.pushes.filter((m) => m.kind === "progress").pop();
    assert.strictEqual(last.total, ATLAS_BYTES.length + man.length, "verify/save phases report the exact total");
  } finally { svc.cleanup(); }
});

test("petdex real shapes install: V1 sprite.webp and V2 sprite-v2.webp are stored under the declared spritesheet.webp; wrong pairing is rejected", { timeout: 10000 }, async () => {
  const run = async function (version, imageFile, expectOk) {
    const script = "curl -e https://petdex.dev/ https://assets.petdex.dev/curated/boba/petjson" + (version === 2 ? "-v2" : "") + ".json\n" +
      "curl -e https://petdex.dev/ https://assets.petdex.dev/curated/boba/" + imageFile + "\n";
    const man = Buffer.from(JSON.stringify(version === 2
      ? { id: "boba", displayName: "Boba", description: "otter", spriteVersionNumber: 2, spritesheetPath: "spritesheet.webp" }
      : { id: "boba", displayName: "Boba", description: "otter", spritesheetPath: "spritesheet.webp" }), "utf8");
    const svc = makeService({
      fetchBounded: async (url) => {
        if (url.includes("/install/")) return { bytes: Buffer.from(script) };
        if (url.endsWith(".json")) return { bytes: man };
        return { bytes: riffWebp(1536, version === 2 ? 2288 : 1872) };   // 图集高度随版本：V2 是 1536×2288
      },
    });
    try {
      const text = "npx petdex install boba";
      const r1 = req("pet-lib-resolve", { text });
      await svc.lib.handle(r1, { id: 1 });
      const plan = svc.bus.replyOf(r1.requestId).result;
      if (!expectOk) {
        // 版本与文件不配对在解析层就被拒（parsePetdexScript 要求 -v2 成对）；校验链里的配对核对是第二道防线
        assert.strictEqual(plan.ok, false, JSON.stringify(plan));
        assert.strictEqual(plan.error, "ambiguous_pair");
        assert.strictEqual(svc.lib.status().tokens, 0);
        return;
      }
      assert.strictEqual(plan.ok, true, JSON.stringify(plan));
      assert.strictEqual(plan.plan.format, version);
      const i1 = req("pet-lib-install", { token: plan.plan.token });
      await svc.lib.handle(i1, { id: 1 });
      const res = svc.bus.replyOf(i1.requestId).result;
      assert.strictEqual(res.ok, true, JSON.stringify(res));
      assert.strictEqual(res.package.atlas.name, "spritesheet.webp", "stored under the declared logical name");
      assert.strictEqual(res.package.format, version);
      assert.strictEqual(svc.lib.view().packages.length, 1);
    } finally { svc.cleanup(); }
  };
  await run(1, "sprite.webp", true);        // mochi 形态（2026-12-02 实抓：petjson.json + sprite.webp）
  await run(2, "sprite-v2.webp", true);     // boba 形态（petjson-v2.json + sprite-v2.webp）
  await run(1, "sprite-v2.webp", false);    // 版本与文件不配对 → 解析层拒绝
});

test("broadcast fallback and default fan-out: push-only pushes the initiating window; electron.webContents derives the fan-out", { timeout: 15000 }, async () => {
  const pushes = [];
  const replies = [];
  const push = (wc, msg) => { pushes.push([wc.id, msg.kind]); return Promise.resolve(true); };
  const deliver = (wc, requestId, result) => { replies.push({ requestId, result }); return Promise.resolve(true); };
  const wcA = { id: 1 };
  const wcB = { id: 2 };
  const tmp1 = fs.mkdtempSync(path.join(os.tmpdir(), "pet-bcast-"));
  const lib = pet.createPetLibrary({
    store: pet.createPetStore({ root: tmp1 }), config: pet.createPetConfig({ root: tmp1 }), push, deliver,
  });
  try {
    assert.strictEqual(lib.status().broadcast, false, "no fan-out registry → status does not claim cross-window broadcast");
    await lib.handle({ action: "pet-config-set", requestId: "s1", expectedRevision: 0, patch: { radius: 300 } }, wcA);
    assert.strictEqual(replies[0].result.ok, true, JSON.stringify(replies[0].result));
    assert.deepStrictEqual(pushes, [[1, "config"]], "the initiating window still stays consistent");
  } finally { lib.disposeAll(); fs.rmSync(tmp1, { recursive: true, force: true }); }
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), "pet-bcast-"));
  const lib2 = pet.createPetLibraryDefault({
    // builtinSeed:false 关闭种子：本测试只关心广播扇出序列（种子行为有专测「内置素材包」）
    root: tmp2, builtinSeed: false, electron: { webContents: { getAllWebContents: () => [wcA, wcB] } }, push, deliver,
  });
  try {
    assert.strictEqual(lib2.status().broadcast, true);
    pushes.length = 0;
    await lib2.handle({ action: "pet-config-set", requestId: "s2", expectedRevision: 0, patch: { radius: 300 } }, wcA);
    assert.strictEqual(replies[replies.length - 1].result.ok, true, JSON.stringify(replies[replies.length - 1].result));
    assert.deepStrictEqual(pushes, [[1, "config"], [2, "config"]], "default assembly fans out to every window via push");
  } finally { lib2.disposeAll(); fs.rmSync(tmp2, { recursive: true, force: true }); }
});

test("builtin seed (v558): installs the bundled package once, default disabled, idempotent by key", { timeout: 10000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pet-seed-"));
  const lib = pet.createPetLibraryDefault({ root: tmp, electron: { webContents: { getAllWebContents: () => [] } }, push: () => Promise.resolve(false), deliver: () => Promise.resolve(false) });
  try {
    await new Promise((r) => setTimeout(r, 120));
    const st = lib.view();
    const seeded = st.packages.find((x) => x.key === "local-glm-girl");
    assert.ok(seeded, "builtin package seeded into the library");
    assert.equal(seeded.format, 2, "seeded as the V2 atlas");
    assert.ok(!(st.state && st.state.enabled), "default config untouched (not enabled)");
    const revision = st.revision;
    lib.disposeAll();
    const lib2 = pet.createPetLibraryDefault({ root: tmp, electron: { webContents: { getAllWebContents: () => [] } }, push: () => Promise.resolve(false), deliver: () => Promise.resolve(false) });
    try {
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(lib2.view().revision, revision, "second start does not re-install (idempotent)");
    } finally { lib2.disposeAll(); }
  } finally { lib.disposeAll(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("builtin seed (v558): user removal is remembered and never re-seeded; foreign same-key package is not overwritten", { timeout: 10000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pet-seed2-"));
  fs.writeFileSync(path.join(tmp, "builtin-state.json"), JSON.stringify({ removedKeys: ["local-glm-girl"] }));
  const lib = pet.createPetLibraryDefault({ root: tmp, electron: { webContents: { getAllWebContents: () => [] } }, push: () => Promise.resolve(false), deliver: () => Promise.resolve(false) });
  try {
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(!lib.view().packages.some((x) => x.key === "local-glm-girl"), "removed builtin is not re-seeded");
  } finally { lib.disposeAll(); }
  // 同键异内容：用户自己的同名包不被覆盖
  // phase 3：清掉 removedKeys 遮蔽（让种子真跑到同键守卫），再预置用户自导的同键异内容包
  fs.writeFileSync(path.join(tmp, "builtin-state.json"), JSON.stringify({}));
  // 预置一只用户自导的同键异内容包（V1 清单 + 本地 webp）：种子绝不能覆盖它
  const store2 = pet.createPetStore({ root: tmp });
  const mText = makePetJson("glm-girl");
  const aBuf = ATLAS_BYTES;
  await store2.install({
    key: "local-glm-girl", provider: "local", id: "glm-girl", displayName: "自导同键", author: null, license: null,
    sourceUrl: null, format: 1, width: 1536, height: 1872,
    manifest: { name: "pet.json", bytes: mText, sha256: crypto.createHash("sha256").update(mText).digest("hex") },
    atlas: { name: "spritesheet.webp", mime: "image/webp", bytes: aBuf, sha256: crypto.createHash("sha256").update(aBuf).digest("hex") },
    replaceApproved: false, expectedRev: null, signal: null,
  });
  const idxBefore = JSON.parse(fs.readFileSync(path.join(tmp, "index.json"), "utf8"));
  const foreign = idxBefore.packages.find((x) => x.key === "local-glm-girl");
  assert.ok(foreign, "precondition: a foreign same-key package exists");
  const lib3 = pet.createPetLibraryDefault({ root: tmp, electron: { webContents: { getAllWebContents: () => [] } }, push: () => Promise.resolve(false), deliver: () => Promise.resolve(false) });
  try {
    await new Promise((r) => setTimeout(r, 120));
    const idxAfter = JSON.parse(fs.readFileSync(path.join(tmp, "index.json"), "utf8"));
    const after = idxAfter.packages.find((x) => x.key === "local-glm-girl");
    assert.ok(after, "foreign same-key package survives the restart");
    assert.equal(after.manifest.sha256, foreign.manifest.sha256, "manifest bytes untouched");
    assert.notEqual(after.manifest.sha256, "f3a37ca8a3683b7066da41d3d9352bf46e5bfcf55e566bd2211ae055d657e3a9", "still the foreign package, not the builtin");
    assert.equal(after.atlas.sha256, foreign.atlas.sha256, "atlas bytes untouched");
    assert.equal(idxAfter.revision, idxBefore.revision, "no write happened at all");
  } finally { lib3.disposeAll(); }
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("import-local is registered as in-flight: a window destroyed while the dialog is open gets no token (J-R2-MAIN-05)", { timeout: 10000 }, async () => {
  const zipPath = path.join(os.tmpdir(), "pet-import-cancel-" + process.pid + "-" + Date.now() + ".zip");
  fs.writeFileSync(zipPath, makeZip([
    { name: "pet.json", data: makePetJson("localgirl") },
    { name: "spritesheet.webp", data: ATLAS_BYTES },
  ]));
  let releaseDialog = null;
  const svc = makeService({
    dialog: { showOpenDialog: () => new Promise((resolve) => { releaseDialog = () => resolve({ canceled: false, filePaths: [zipPath] }); }) },
    BrowserWindow: { fromWebContents: (wc) => ({ id: wc.id }) },
  });
  try {
    const r1 = req("pet-lib-import-local");
    const pending = svc.lib.handle(r1, { id: 88 });
    await new Promise((r) => setTimeout(r, 10));
    svc.lib.cancelByWc(88);           // 选文件期间窗口销毁
    releaseDialog();
    await pending;
    const res = svc.bus.replyOf(r1.requestId).result;
    assert.strictEqual(res.ok, false, JSON.stringify(res));
    assert.strictEqual(res.error, "cancelled");
    assert.strictEqual(svc.lib.status().tokens, 0, "no orphan token for the dead window");
    // 存活窗口照常导入
    const alive = makeService({
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [zipPath] }) },
      BrowserWindow: { fromWebContents: (wc) => ({ id: wc.id }) },
    });
    try {
      const r2 = req("pet-lib-import-local");
      await alive.lib.handle(r2, { id: 1 });
      assert.strictEqual(alive.bus.replyOf(r2.requestId).result.ok, true, JSON.stringify(alive.bus.replyOf(r2.requestId).result));
    } finally { alive.cleanup(); }
  } finally { svc.cleanup(); try { fs.unlinkSync(zipPath); } catch (e) { } }
});

test("import-local does not hang on a FIFO and re-checks the size through the open handle (J-R2-MAIN-06)", { timeout: 15000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pet-import-fifo-"));
  const big = path.join(dir, "big.zip");
  fs.closeSync(fs.openSync(big, "w"));
  fs.truncateSync(big, 16 * 1024 * 1024 + 1);   // 稀疏文件：逻辑 16MiB+1
  const realStat = fs.promises.stat;
  fs.promises.stat = function (p) {   // 骗过第一道 stat：把超大文件报成 100 字节
    return realStat.call(fs.promises, p).then((st) => (p === big ? { isFile: () => true, size: 100 } : st));
  };
  try {
    const picks = [];
    if (process.platform !== "win32") {   // Windows 没有 FIFO
      const fifo = path.join(dir, "p.zip");
      require("node:child_process").execFileSync("mkfifo", [fifo]);
      picks.push([fifo, "not a regular file"]);
    }
    picks.push([big, "zip too large"]);
    for (const pair of picks) {
      const svc = makeService({
        dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [pair[0]] }) },
        BrowserWindow: { fromWebContents: (wc) => ({ id: wc.id }) },
      });
      try {
        const r = req("pet-lib-import-local");
        await svc.lib.handle(r, { id: 1 });
        const res = svc.bus.replyOf(r.requestId).result;
        assert.strictEqual(res.ok, false, JSON.stringify(res));
        assert.strictEqual(res.error, "bad_zip", pair[0]);
        assert.strictEqual(res.detail, pair[1]);
      } finally { svc.cleanup(); }
    }
  } finally {
    fs.promises.stat = realStat;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a package removed by another window during the replace download makes the install conflict instead of resurrecting it (J-R2-MAIN-03)", { timeout: 10000 }, async () => {
  const map = okAcpFetchMap();
  const mB = Buffer.from(JSON.stringify({ id: PET_ID, displayName: "Upstream v2", spritesheetPath: "spritesheet.webp", spriteVersionNumber: 1 }), "utf8");
  let serveB = false;
  const base = makeFetchBounded(map, { calls: [] });
  let hang = false;
  let release = null;
  const svc = makeService({
    fetchBounded: (url, opts) => {
      if (serveB && url === INDEX_URL) return Promise.resolve({ bytes: acpIndex(PET_ID, sha256(mB), mB.length, sha256(ATLAS_BYTES), ATLAS_BYTES.length) });
      if (url === MANIFEST_URL) {
        if (hang) return new Promise((resolve) => { release = () => resolve({ bytes: mB }); });   // 替换下载挂在 manifest
        if (serveB) return Promise.resolve({ bytes: mB });
      }
      return base(url, opts);
    },
  });
  try {
    const text = "npx --yes @legeling/codex-pet install " + PET_ID;
    const first = await resolveAndInstall(svc, { id: 1 });
    assert.strictEqual(first.reply.ok, true);
    serveB = true;                      // 上游内容变了：这次替换必须真的下载
    hang = true;
    const r1 = req("pet-lib-resolve", { text });
    await svc.lib.handle(r1, { id: 1 });
    const plan = svc.bus.replyOf(r1.requestId).result.plan;
    assert.strictEqual(plan.sameContent, false);
    const i1 = req("pet-lib-install", { token: plan.token, replaceApproved: true });
    const pending = svc.lib.handle(i1, { id: 1 });
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(typeof release, "function", "install is waiting on the manifest download");
    const rev = svc.lib.view().revision;
    const rm = req("pet-lib-remove", { key: PET_KEY, expectedRevision: rev });
    await svc.lib.handle(rm, { id: 2 });     // 另一窗口在下载期间删掉该包
    assert.strictEqual(svc.bus.replyOf(rm.requestId).result.ok, true);
    release();
    await pending;
    const res = svc.bus.replyOf(i1.requestId).result;
    assert.strictEqual(res.ok, false, JSON.stringify(res));
    assert.strictEqual(res.error, "conflict");
    assert.strictEqual(svc.lib.view().packages.length, 0, "the removed package is not resurrected");
    assert.strictEqual(svc.lib.status().tokens, 0);
  } finally { svc.cleanup(); }
});

test("remove enforces expectedRevision and replies not_found for unknown keys", async () => {
  const svc = makeService({ fetchMap: okAcpFetchMap() });
  try {
    const first = await resolveAndInstall(svc, { id: 1 });
    const rev = first.reply.revision;
    await svc.lib.handle(req("pet-lib-remove", { key: PET_KEY, expectedRevision: rev + 5 }), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.error, "conflict");
    await svc.lib.handle(req("pet-lib-remove", { key: "acp-notthere--x", expectedRevision: rev }), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.error, "not_found");
    await svc.lib.handle(req("pet-lib-remove", { key: "../evil", expectedRevision: rev }), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.error, "invalid");
    await svc.lib.handle(req("pet-lib-remove", { key: PET_KEY, expectedRevision: rev }), { id: 1 });
    const ok = svc.bus.replyOf("r" + reqSeq).result;
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.revision, rev + 1);
    const views = svc.bus.pushes.filter((m) => m.kind === "view");
    assert.ok(views.length >= 2);
    assert.strictEqual(views[views.length - 1].packages.length, 0);
  } finally { svc.cleanup(); }
});

test("remove succeeds with view.revision after installing two packages and broadcasts view and config", async () => {
  const PET_ID_2 = "secondpet--bob";
  const PET_KEY_2 = "acp-" + PET_ID_2;
  const map = mapWithExtraAcp(okAcpFetchMap(), PET_ID_2);
  map["https://raw.githubusercontent.com/legeling/awesome-codex-pet/" + HEAD_SHA + "/pets/" + PET_ID_2 + "/spritesheet.webp"] = { bytes: ATLAS_BYTES };
  const svc = makeService({ fetchMap: map });
  try {
    const first = await resolveAndInstall(svc, { id: 1 });
    assert.strictEqual(first.reply.ok, true);
    const r2 = req("pet-lib-resolve", { text: "npx --yes @legeling/codex-pet install " + PET_ID_2 });
    await svc.lib.handle(r2, { id: 1 });
    const plan2 = svc.bus.replyOf(r2.requestId).result;
    assert.strictEqual(plan2.ok, true, JSON.stringify(plan2));
    const i2 = req("pet-lib-install", { token: plan2.plan.token });
    await svc.lib.handle(i2, { id: 1 });
    assert.strictEqual(svc.bus.replyOf(i2.requestId).result.ok, true);

    const view = svc.lib.view();
    assert.strictEqual(view.packages.length, 2);
    assert.strictEqual(view.revision, 2);
    const firstPkg = view.packages.find((p) => p.key === PET_KEY);
    assert.strictEqual(firstPkg.rev, 1, "first package rev stays 1 while library revision advanced to 2");

    // 传旧包 rev（1）而非库 view.revision（2）→ conflict
    const bad = req("pet-lib-remove", { key: PET_KEY, expectedRevision: firstPkg.rev });
    await svc.lib.handle(bad, { id: 1 });
    assert.strictEqual(svc.bus.replyOf(bad.requestId).result.error, "conflict");

    // 传 view.revision（2）移除第一只 → 成功并广播 view 与 config
    const pushCountBefore = svc.bus.pushes.length;
    const rm = req("pet-lib-remove", { key: PET_KEY, expectedRevision: view.revision });
    await svc.lib.handle(rm, { id: 1 });
    const reply = svc.bus.replyOf(rm.requestId).result;
    assert.strictEqual(reply.ok, true, JSON.stringify(reply));
    assert.strictEqual(reply.revision, 3);
    const newPushes = svc.bus.pushes.slice(pushCountBefore);
    const viewPush = newPushes.find((m) => m.kind === "view");
    const cfgPush = newPushes.find((m) => m.kind === "config");
    assert.ok(viewPush, "remove broadcasts view frame");
    assert.ok(cfgPush, "remove broadcasts config frame");
    assert.strictEqual(viewPush.revision, 3);
    assert.deepStrictEqual(viewPush.packages.map((p) => p.key), [PET_KEY_2]);
  } finally { svc.cleanup(); }
});

test("get-asset pushes bounded chunks then chunk-end; enforces key grammar and sha256", async () => {
  const svc = makeService({ fetchMap: okAcpFetchMap() });
  try {
    await resolveAndInstall(svc, { id: 1 });
    const sha = sha256(ATLAS_BYTES);
    await svc.lib.handle(req("pet-lib-get-asset", { key: PET_KEY, sha256: sha }), { id: 1 });
    const reply = svc.bus.replyOf("r" + reqSeq).result;
    assert.strictEqual(reply.ok, true);
    assert.strictEqual(reply.kind, "atlas");
    assert.strictEqual(reply.chunkBytes, 262144);
    assert.strictEqual(reply.chunks, 1);
    const chunks = svc.bus.pushes.filter((m) => m.kind === "chunk");
    const ends = svc.bus.pushes.filter((m) => m.kind === "chunk-end");
    assert.strictEqual(chunks.length, 1);
    assert.strictEqual(chunks[0].seq, 0);
    assert.strictEqual(chunks[0].total, 1);
    assert.ok(Buffer.from(chunks[0].b64, "base64").equals(ATLAS_BYTES));
    assert.strictEqual(ends.length, 1);
    assert.strictEqual(ends[0].bytes, ATLAS_BYTES.length);
    await svc.lib.handle(req("pet-lib-get-asset", { key: PET_KEY, sha256: "f".repeat(64) }), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.error, "hash_mismatch");
    await svc.lib.handle(req("pet-lib-get-asset", { key: "acp-nope--x", sha256: sha }), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.error, "not_found");
    await svc.lib.handle(req("pet-lib-get-asset", { key: "../evil", sha256: sha }), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.error, "invalid");
  } finally { svc.cleanup(); }
});

test("get-asset stops pushing chunks when the window is gone", async () => {
  /* 两块合法 WebP：VP8X + VP8L 图像块之后带一个大 pad chunk（RIFF size 与实际长度一致，图片头校验可过） */
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x10;
  vp8x.writeUIntLE(1535, 4, 3);
  vp8x.writeUIntLE(1871, 7, 3);
  const vp8l = Buffer.from([0x2f, 0xff, 0xff, 0xff, 0x6f]);   // 1536×1872 minus-one 位域
  const pad = Buffer.alloc(262200);
  const inner = [Buffer.from("WEBP", "latin1")];
  let innerSize = 4;
  for (const [fourcc, payload] of [["VP8X", vp8x], ["VP8L", vp8l], ["FAKE", pad]]) {
    const head = Buffer.alloc(8);
    head.write(fourcc, 0, "latin1");
    head.writeUInt32LE(payload.length, 4);
    inner.push(head, payload);
    innerSize += 8 + payload.length;
  }
  const atlas = Buffer.concat([Buffer.from("RIFF", "latin1"), Buffer.alloc(4)].concat(inner));
  atlas.writeUInt32LE(innerSize, 4);
  const map = okAcpFetchMap();
  map[ATLAS_URL] = { bytes: atlas };
  const mBytes = makePetJson(PET_ID);
  map[INDEX_URL] = { bytes: acpIndex(PET_ID, sha256(mBytes), mBytes.length, sha256(atlas), atlas.length) };
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), "pet-service-test2-"));
  const pushes = [];
  const replies = [];
  try {
    const lib = pet.createPetLibrary({
      store: pet.createPetStore({ root: path.join(tmp2, "pets") }),
      config: stubConfig(),
      fetchBounded: makeFetchBounded(map, { calls: [] }),
      resolveHeadSha: async () => HEAD_SHA,
      push: (wc, msg) => {
        if (msg.kind === "chunk" && msg.seq >= 1) return Promise.resolve(false);   // 窗口已毁
        pushes.push(msg);
        return Promise.resolve(true);
      },
      deliver: (wc, requestId, result) => { replies.push({ requestId, result }); return Promise.resolve(true); },
    });
    const r1 = req("pet-lib-resolve", { text: "npx --yes @legeling/codex-pet install " + PET_ID });
    await lib.handle(r1, { id: 1 });
    const tok = replies.filter((x) => x.requestId === r1.requestId)[0].result.plan.token;
    const i1 = req("pet-lib-install", { token: tok });
    await lib.handle(i1, { id: 1 });
    const g1 = req("pet-lib-get-asset", { key: PET_KEY, sha256: sha256(atlas) });
    await lib.handle(g1, { id: 1 });
    assert.strictEqual(replies.filter((x) => x.requestId === g1.requestId)[0].result.chunks, 2);
    const chunkMsgs = pushes.filter((m) => m.kind === "chunk");
    assert.strictEqual(chunkMsgs.length, 1);   // seq1 起 push 返回 false → 停止
    assert.strictEqual(pushes.filter((m) => m.kind === "chunk-end").length, 0);
  } finally {
    try { fs.rmSync(tmp2, { recursive: true, force: true }); } catch (e) { }
  }
});

test("import-local: dialog cancel, unsupported env, and full zip import", async () => {
  const svc = makeService();
  try {
    await svc.lib.handle(req("pet-lib-import-local"), { id: 1 });
    assert.strictEqual(svc.bus.replyOf("r" + reqSeq).result.kind, "unsupported");

    const cancelSvc = makeService({
      dialog: { showOpenDialog: async () => ({ canceled: true }) },
      BrowserWindow: { fromWebContents: (wc) => ({ id: wc.id }) },
    });
    try {
      await cancelSvc.lib.handle(req("pet-lib-import-local"), { id: 1 });
      const r = cancelSvc.bus.replyOf("r" + reqSeq).result;
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.cancelled, true);
    } finally { cancelSvc.cleanup(); }

    // 合法 zip（根布局两文件；01-zip 的 builder 逻辑在此内联最小版）
    const zip = makeZip([
      { name: "pet.json", data: makePetJson("localgirl") },
      { name: "spritesheet.webp", data: ATLAS_BYTES },
    ]);
    const zipPath = path.join(os.tmpdir(), "pet-import-" + process.pid + "-" + Date.now() + ".zip");
    fs.writeFileSync(zipPath, zip);
    const importSvc = makeService({
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [zipPath] }) },
      BrowserWindow: { fromWebContents: (wc) => ({ id: wc.id }) },
    });
    try {
      const r1 = req("pet-lib-import-local");
      await importSvc.lib.handle(r1, { id: 1 });
      const plan = importSvc.bus.replyOf(r1.requestId).result;
      assert.strictEqual(plan.ok, true, JSON.stringify(plan));
      assert.strictEqual(plan.plan.provider, "local");
      assert.strictEqual(plan.plan.id, "localgirl");
      const i1 = req("pet-lib-install", { token: plan.plan.token });
      await importSvc.lib.handle(i1, { id: 1 });
      const done = importSvc.bus.replyOf(i1.requestId).result;
      assert.strictEqual(done.ok, true, JSON.stringify(done));
      assert.strictEqual(done.package.key, "local-localgirl");
      assert.strictEqual(done.package.format, 1);
    } finally { importSvc.cleanup(); try { fs.unlinkSync(zipPath); } catch (e) { } }
  } finally { svc.cleanup(); }
});

test("import-local rejects malicious zips without touching the store", async () => {
  const evil = makeZip([
    { name: "pet.json", data: makePetJson("localgirl") },
    { name: "spritesheet.webp", data: ATLAS_BYTES },
    { name: "extra.sh", data: Buffer.from("rm -rf") },
  ]);
  const evilPath = path.join(os.tmpdir(), "pet-evil-" + process.pid + ".zip");
  fs.writeFileSync(evilPath, evil);
  const svc = makeService({
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [evilPath] }) },
    BrowserWindow: { fromWebContents: (wc) => ({ id: wc.id }) },
  });
  try {
    const r1 = req("pet-lib-import-local");
    await svc.lib.handle(r1, { id: 1 });
    const r = svc.bus.replyOf(r1.requestId).result;
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error, "bad_zip");
    assert.strictEqual(r.stage, "verify");
    assert.strictEqual(svc.lib.view().packages.length, 0);
  } finally { svc.cleanup(); try { fs.unlinkSync(evilPath); } catch (e) { } }
});

/* issue #672：本地导入对不合规 id 的确定性归一化（仅 local 渠道传 allowIdNormalize，在线渠道零变化）。
 * 复用上方 makeZip / riffWebp / ATLAS_BYTES 夹具，dialog 桩驱动 import-local 出 plan。 */
let import672Seq = 0;
async function importLocalPlan672(manifestObj, atlasBytes) {
  import672Seq += 1;
  const zip = makeZip([
    { name: "pet.json", data: Buffer.from(JSON.stringify(manifestObj), "utf8") },
    { name: "spritesheet.webp", data: atlasBytes },
  ]);
  const zipPath = path.join(os.tmpdir(), "pet-import-672-" + process.pid + "-" + import672Seq + ".zip");
  fs.writeFileSync(zipPath, zip);
  const svc = makeService({
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [zipPath] }) },
    BrowserWindow: { fromWebContents: (wc) => ({ id: wc.id }) },
  });
  const r1 = req("pet-lib-import-local");
  await svc.lib.handle(r1, { id: 1 });
  const plan = svc.bus.replyOf(r1.requestId).result;
  return {
    svc, plan,
    cleanup: () => { svc.cleanup(); try { fs.unlinkSync(zipPath); } catch (e) { } },
  };
}

test("import-local normalizes an unsafe id like Momoka into momoka and installs under the normalized key (issue #672)", async () => {
  const { svc, plan, cleanup } = await importLocalPlan672(
    { id: "Momoka", displayName: "Momoka", spritesheetPath: "spritesheet.webp", spriteVersionNumber: 1 },
    ATLAS_BYTES,
  );
  try {
    assert.strictEqual(plan.ok, true, JSON.stringify(plan));
    assert.strictEqual(plan.plan.provider, "local");
    assert.strictEqual(plan.plan.id, "momoka");
    assert.ok(plan.plan.warnings.indexOf("id_normalized") >= 0, "id_normalized warning present: " + JSON.stringify(plan.plan.warnings));
    // install 全链：归一化是确定性的，install 重校验不误触 id_mismatch，库内 id 为归一值
    const i1 = req("pet-lib-install", { token: plan.plan.token });
    await svc.lib.handle(i1, { id: 1 });
    const done = svc.bus.replyOf(i1.requestId).result;
    assert.strictEqual(done.ok, true, JSON.stringify(done));
    const row = svc.lib.view().packages.find((x) => x.key === "local-momoka");
    assert.ok(row, "package installed under normalized key");
    assert.strictEqual(row.id, "momoka");
  } finally { cleanup(); }
});

test("import-local falls back to an ascii displayName when the id key is missing (issue #672)", async () => {
  const { plan, cleanup } = await importLocalPlan672(
    { displayName: "Zizimo", spritesheetPath: "spritesheet.webp", spriteVersionNumber: 1 },
    ATLAS_BYTES,
  );
  try {
    assert.strictEqual(plan.ok, true, JSON.stringify(plan));
    assert.strictEqual(plan.plan.id, "zizimo");
    assert.ok(plan.plan.warnings.indexOf("id_normalized") >= 0, "id_normalized warning present: " + JSON.stringify(plan.plan.warnings));
  } finally { cleanup(); }
});

test("import-local rejects a manifest whose id cannot be normalized from id or displayName (issue #672)", async () => {
  const { plan, cleanup } = await importLocalPlan672(
    { id: "小白", displayName: "小白", spritesheetPath: "spritesheet.webp", spriteVersionNumber: 1 },
    ATLAS_BYTES,
  );
  try {
    assert.strictEqual(plan.ok, false, JSON.stringify(plan));
    assert.strictEqual(plan.error, "manifest_bad_field");
    assert.strictEqual(plan.stage, "verify");
  } finally { cleanup(); }
});

test("import-local collects legacy_v2_normalized before id_normalized in order (issue #672)", async () => {
  // 无 spriteVersionNumber + V2 尺寸（1536×2288）→ legacy V2；id 同时不合规 → 双归一
  const { plan, cleanup } = await importLocalPlan672(
    { id: "Momoka", displayName: "Momoka", spritesheetPath: "spritesheet.webp" },
    riffWebp(1536, 2288),
  );
  try {
    assert.strictEqual(plan.ok, true, JSON.stringify(plan));
    assert.strictEqual(plan.plan.id, "momoka");
    assert.strictEqual(plan.plan.format, 2);
    assert.deepStrictEqual(plan.plan.warnings, ["legacy_v2_normalized", "id_normalized"]);
  } finally { cleanup(); }
});

/* 最小 ZIP 构造（store/布局两文件；详尽对抗用例在 pet-zip.test.cjs） */
function makeZip(entries) {
  const parts = [];
  const centrals = [];
  let offset = 0;
  const crc = (b) => pet.petZipCrc32(b);
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "latin1");
    const c = crc(e.data);
    const lh = Buffer.alloc(30 + nameBuf.length);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt32LE(c, 14);
    lh.writeUInt32LE(e.data.length, 18);
    lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lh, 30);
    parts.push(lh, e.data);
    const ce = Buffer.alloc(46 + nameBuf.length);
    ce.writeUInt32LE(0x02014b50, 0);
    ce.writeUInt16LE(20, 6);
    ce.writeUInt32LE(c, 16);
    ce.writeUInt32LE(e.data.length, 20);
    ce.writeUInt32LE(e.data.length, 24);
    ce.writeUInt16LE(nameBuf.length, 28);
    ce.writeUInt32LE(offset, 42);
    nameBuf.copy(ce, 46);
    centrals.push(ce);
    offset += lh.length + e.data.length;
  }
  const cdStart = offset;
  const cd = Buffer.concat(centrals);
  parts.push(cd);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(cdStart, 16);
  parts.push(eocd);
  return Buffer.concat(parts);
}

/* v554 真机验收：nativeImage 解不了 WebP，画廊图集的真实解码由发起窗口的渲染进程完成（createImageBitmap）。
 * 锁：只对 WebP 调一次、userGesture=false、脚本里只嵌 base64 与固定 MIME、宽高不符或解码失败 → bad_image 且库不落包。 */
test("WebP atlas is really decoded by the requesting renderer; mismatch or failure replies bad_image and persists nothing", async () => {
  const seen = [];
  const wc = { id: 1, isDestroyed: () => false, executeJavaScript: async (js, userGesture) => {
    seen.push({ js, userGesture });
    assert.ok(/\{type:"image\/webp"\}/.test(js), "fixed webp mime");
    return { width: 1536, height: 1872 };
  } };
  const svc = makeService({ fetchMap: okAcpFetchMap() });
  try {
    const { reply } = await resolveAndInstall(svc, wc);
    assert.strictEqual(reply.ok, true, JSON.stringify(reply));
    assert.strictEqual(seen.length, 1, "decoder invoked exactly once");
    assert.strictEqual(seen[0].userGesture, false);
    assert.ok(seen[0].js.startsWith('(function(){var s=atob("'), "only base64 is embedded");
    const b64 = /atob\("([A-Za-z0-9+/=]*)"\)/.exec(seen[0].js);
    assert.ok(b64, "base64 payload present");
    assert.deepStrictEqual(Buffer.from(b64[1], "base64"), ATLAS_BYTES, "payload is the downloaded atlas bytes");
    assert.ok(seen[0].js.indexOf("x.close()") > 0, "bitmap is closed after reading its size");
  } finally { svc.cleanup(); }

  // 真实 Electron 的 nativeImage 对 WebP 直接抛错：窗口没了就没有任何解码器，必须 bad_image（不静默只查头部）
  const electronLike = { createFromBuffer: () => { throw new Error("webp unsupported by nativeImage"); } };
  for (const [label, wc2] of [
    ["decoder returns other dims", { id: 2, isDestroyed: () => false, executeJavaScript: async () => ({ width: 1536, height: 2288 }) }],
    ["decoder rejects", { id: 3, isDestroyed: () => false, executeJavaScript: async () => { throw new Error("Uncaught RangeError"); } }],
    ["window destroyed before decode", { id: 4, isDestroyed: () => true, executeJavaScript: async () => ({ width: 1536, height: 1872 }) }],
  ]) {
    const svc2 = makeService({ fetchMap: okAcpFetchMap(), nativeImage: electronLike });
    try {
      const { reply } = await resolveAndInstall(svc2, wc2);
      assert.strictEqual(reply.ok, false, label);
      assert.strictEqual(reply.error, "bad_image", label);
      assert.strictEqual(reply.stage, "verify", label);
      const r = req("pet-lib-list");
      await svc2.lib.handle(r, { id: 9 });
      assert.deepStrictEqual(svc2.bus.replyOf(r.requestId).result.packages, [], label + ": nothing persisted");
    } finally { svc2.cleanup(); }
  }
});

test("brand-new package install with replaceApproved:true succeeds instead of false conflict (J-R2F-01)", async () => {
  const svc = makeService({ fetchMap: okAcpFetchMap() });
  try {
    const { reply } = await resolveAndInstall(svc, { id: 1 }, { replaceApproved: true });
    assert.strictEqual(reply.ok, true, JSON.stringify(reply));
    assert.strictEqual(reply.package.key, PET_KEY);
    assert.strictEqual(svc.lib.view().packages.length, 1);
  } finally { svc.cleanup(); }
});

test("petdex manifest declaring spritesheet.png while fetched atlas is WebP is rejected with manifest_atlas_mismatch (J-R2F-03)", async () => {
  for (const [label, version, sheetPath, expectOk] of [
    ["V1 spritesheet.png vs webp", 1, "spritesheet.png", false],
    ["V2 spritesheet.png vs webp", 2, "spritesheet.png", false],
    ["V1 sprite.webp vs webp", 1, "sprite.webp", true],
  ]) {
    const script = "curl -e https://petdex.dev/ https://assets.petdex.dev/curated/boba/petjson" + (version === 2 ? "-v2" : "") + ".json\n" +
      "curl -e https://petdex.dev/ https://assets.petdex.dev/curated/boba/" + (version === 2 ? "sprite-v2.webp" : "sprite.webp") + "\n";
    const man = Buffer.from(JSON.stringify({ id: "boba", displayName: "Boba", spritesheetPath: sheetPath, spriteVersionNumber: version }), "utf8");
    const svc = makeService({
      fetchBounded: async (url) => {
        if (url.includes("/install/")) return { bytes: Buffer.from(script) };
        if (url.endsWith(".json")) return { bytes: man };
        return { bytes: riffWebp(1536, version === 2 ? 2288 : 1872) };
      },
    });
    try {
      const r1 = req("pet-lib-resolve", { text: "npx petdex install boba" });
      await svc.lib.handle(r1, { id: 1 });
      const plan = svc.bus.replyOf(r1.requestId).result;
      assert.strictEqual(plan.ok, true, label + ": " + JSON.stringify(plan));
      const i1 = req("pet-lib-install", { token: plan.plan.token });
      await svc.lib.handle(i1, { id: 1 });
      const res = svc.bus.replyOf(i1.requestId).result;
      if (expectOk) {
        assert.strictEqual(res.ok, true, label + ": " + JSON.stringify(res));
        assert.strictEqual(res.package.atlas.name, sheetPath);
      } else {
        assert.strictEqual(res.ok, false, label + ": " + JSON.stringify(res));
        assert.strictEqual(res.error, "manifest_atlas_mismatch", label);
        assert.strictEqual(res.stage, "verify", label);
        assert.strictEqual(svc.lib.view().packages.length, 0, label + ": nothing persisted");
      }
    } finally { svc.cleanup(); }
  }
});

test("import-local enforces per-window and global concurrency caps and releases its slot on cancel or dialog error (J-R2F-04)", { timeout: 10000 }, async () => {
  const pendingDialogs = [];
  let failNextDialog = false;
  const svc = makeService({
    fetchMap: okAcpFetchMap(),
    dialog: {
      showOpenDialog: () => {
        if (failNextDialog) { failNextDialog = false; return Promise.reject(new Error("dialog boom")); }
        return new Promise((resolve) => { pendingDialogs.push(resolve); });
      },
    },
    BrowserWindow: { fromWebContents: (wc) => ({ id: wc.id }) },
  });
  try {
    // 同窗并发 3 次 import-local：只打开 1 个对话框，其余直接回 busy(sender)
    const r1 = req("pet-lib-import-local");
    const r2 = req("pet-lib-import-local");
    const r3 = req("pet-lib-import-local");
    const p1 = svc.lib.handle(r1, { id: 1 });
    const p2 = svc.lib.handle(r2, { id: 1 });
    const p3 = svc.lib.handle(r3, { id: 1 });
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(pendingDialogs.length, 1, "only one dialog opens per window");
    await p2;
    await p3;
    assert.strictEqual(svc.bus.replyOf(r2.requestId).result.error, "busy");
    assert.strictEqual(svc.bus.replyOf(r2.requestId).result.detail, "sender");
    assert.strictEqual(svc.bus.replyOf(r3.requestId).result.error, "busy");
    // 窗口 1 只占 1 个槽位，窗口 2 仍可走在线 resolve（不误报 busy:global）
    const w2r = req("pet-lib-resolve", { text: "npx --yes @legeling/codex-pet install " + PET_ID });
    await svc.lib.handle(w2r, { id: 2 });
    assert.strictEqual(svc.bus.replyOf(w2r.requestId).result.ok, true, "window 2 is not blocked by window 1");
    // 窗口 2 再占满第 2 槽 → 窗口 3 被全局并发闸拒为 busy(global)
    const r4 = req("pet-lib-import-local");
    const p4 = svc.lib.handle(r4, { id: 2 });
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(pendingDialogs.length, 2);
    const r5 = req("pet-lib-import-local");
    await svc.lib.handle(r5, { id: 3 });
    assert.strictEqual(svc.bus.replyOf(r5.requestId).result.error, "busy");
    assert.strictEqual(svc.bus.replyOf(r5.requestId).result.detail, "global");
    // 窗口 1 取消对话框 → 槽位释放 → 窗口 3 对话框抛错也必须释放槽位
    pendingDialogs.shift()({ canceled: true });
    await p1;
    assert.strictEqual(svc.bus.replyOf(r1.requestId).result.cancelled, true);
    failNextDialog = true;
    const r6 = req("pet-lib-import-local");
    await svc.lib.handle(r6, { id: 3 });
    assert.strictEqual(svc.bus.replyOf(r6.requestId).result.ok, false);
    assert.strictEqual(svc.bus.replyOf(r6.requestId).result.error, "io_error");
    // 出错后槽位已释放，窗口 3 再次 import-local 不得卡死在 busy
    const r7 = req("pet-lib-import-local");
    const p7 = svc.lib.handle(r7, { id: 3 });
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(pendingDialogs.length, 2, "slot released after dialog error");
    while (pendingDialogs.length) pendingDialogs.shift()({ canceled: true });
    await Promise.all([p4, p7]);
  } finally { svc.cleanup(); }
});

test("import-local bounded zip reader loops through POSIX short reads and rejects files growing past 16 MiB as bad_zip (J-R2F-05)", { timeout: 15000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pet-shortread-"));
  const zipPath = path.join(dir, "ok.zip");
  const zipBuf = makeZip([
    { name: "pet.json", data: makePetJson("shortread") },
    { name: "spritesheet.webp", data: ATLAS_BYTES },
  ]);
  fs.writeFileSync(zipPath, zipBuf);
  const growPath = path.join(dir, "grow.zip");
  fs.writeFileSync(growPath, Buffer.alloc(64));

  const realOpen = fs.promises.open;
  let shortReadCalls = 0;
  let growClosed = false;
  fs.promises.open = async function (p, flags) {
    const fh = await realOpen.call(fs.promises, p, flags);
    if (p === zipPath) {
      return {
        stat: () => fh.stat(),
        read: (buf, off, len, pos) => {
          shortReadCalls += 1;
          return fh.read(buf, off, Math.min(len, 19), pos);   // 强制每次短读 19 字节
        },
        close: () => fh.close(),
      };
    }
    if (p === growPath) {
      const targetSize = 16 * 1024 * 1024 + 1;
      return {
        stat: async () => ({ isFile: () => true, size: 64 }),
        read: async (buf, off, len, pos) => {
          if (pos >= targetSize) return { bytesRead: 0, buffer: buf };
          const n = Math.min(len, targetSize - pos);
          buf.fill(0, off, off + n);
          return { bytesRead: n, buffer: buf };
        },
        close: async () => { growClosed = true; return fh.close(); },
      };
    }
    return fh;
  };
  try {
    const svc1 = makeService({
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [zipPath] }) },
      BrowserWindow: { fromWebContents: (wc) => ({ id: wc.id }) },
    });
    try {
      const r1 = req("pet-lib-import-local");
      await svc1.lib.handle(r1, { id: 1 });
      const res1 = svc1.bus.replyOf(r1.requestId).result;
      assert.strictEqual(res1.ok, true, JSON.stringify(res1));
      assert.strictEqual(res1.plan.id, "shortread");
      assert.ok(shortReadCalls >= 10, "reader looped over short reads: calls=" + shortReadCalls);
    } finally { svc1.cleanup(); }

    const svc2 = makeService({
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [growPath] }) },
      BrowserWindow: { fromWebContents: (wc) => ({ id: wc.id }) },
    });
    try {
      const r2 = req("pet-lib-import-local");
      await svc2.lib.handle(r2, { id: 1 });
      const res2 = svc2.bus.replyOf(r2.requestId).result;
      assert.strictEqual(res2.ok, false, JSON.stringify(res2));
      assert.strictEqual(res2.error, "bad_zip");
      assert.strictEqual(res2.detail, "zip too large");
      assert.strictEqual(growClosed, true, "file handle closed after overflow");
    } finally { svc2.cleanup(); }
  } finally {
    fs.promises.open = realOpen;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------- v572 第三渠道 codex-pets.net（share-data → download ZIP 双件） ---------- */

const SHARE_ID = "muscle-liang-realistic";
const SHARE_KEY = "cxp-" + SHARE_ID;
const SHARE_ATLAS = riffWebp(1536, 2288);   // V2

function makePetJsonV2(id) {
  /* 真实载荷形状（2026-12-03 codex-pets.net 实测 ZIP）：带画廊自有字段 kind/description——
   * 首版夹具漏抄导致假绿，真机安装报 unknown_manifest_key(kind) */
  return Buffer.from(JSON.stringify({ id, displayName: "Muscle Liang（梁武锋）", description: "A fan-made meme pet.", kind: "person", spritesheetPath: "spritesheet.webp", spriteVersionNumber: 2 }), "utf8");
}

function okShareFetchMap(overrides) {
  const mBytes = makePetJsonV2(SHARE_ID);
  const zipBytes = makeZip([
    { name: "pet.json", data: mBytes },
    { name: "spritesheet.webp", data: SHARE_ATLAS },
  ]);
  const map = {
    ["https://codex-pets.net/api/pets/" + SHARE_ID + "/share-data"]: {
      bytes: Buffer.from(JSON.stringify({ pet: { id: SHARE_ID, displayName: "Muscle Liang", ownerName: "RaphaelXie", spriteVersionNumber: 2, kind: "person" } }), "utf8"),
    },
    ["https://codex-pets.net/api/pets/" + SHARE_ID + "/download"]: { bytes: zipBytes },
  };
  return overrides ? Object.assign(map, overrides) : map;
}

test("codex-pet-share: resolve(share-data) + install(download ZIP) 在线链全通", async () => {
  const svc = makeService({ fetchMap: okShareFetchMap() });
  try {
    const r1 = req("pet-lib-resolve", { text: "npx codex-pets add " + SHARE_ID });
    await svc.lib.handle(r1, { id: 1 });
    const plan = svc.bus.replyOf(r1.requestId).result;
    assert.strictEqual(plan.ok, true, JSON.stringify(plan));
    assert.strictEqual(plan.plan.provider, "codex-pet-share");
    assert.strictEqual(plan.plan.id, SHARE_ID);   // planFrame 不透出 kind（合同 §3 计划形状）
    assert.deepStrictEqual(plan.plan.warnings, ["no_upstream_checksum"]);
    const r2 = req("pet-lib-install", { token: plan.plan.token });
    await svc.lib.handle(r2, { id: 1 });
    const reply = svc.bus.replyOf(r2.requestId).result;
    assert.strictEqual(reply.ok, true, JSON.stringify(reply));
    assert.strictEqual(reply.package.key, SHARE_KEY);
    assert.strictEqual(reply.package.format, 2);
    assert.strictEqual(svc.state.calls.length, 2, "恰两跳：share-data + download");
    assert.ok(svc.state.calls[0].endsWith("/share-data"));
    assert.ok(svc.state.calls[1].endsWith("/download"));
    /* 渠道边界归一化：落盘清单不含画廊自有字段（真机 unknown_manifest_key(kind) 回归） */
    const saved = JSON.parse(fs.readFileSync(path.join(svc.tmp, "pets", "packages", SHARE_KEY, "gen-1", "pet.json"), "utf8"));
    assert.strictEqual(saved.id, SHARE_ID);
    assert.strictEqual(saved.description, "A fan-made meme pet.", "白名单字段保留");
    assert.ok(!("kind" in saved), "kind 已在渠道边界剥除");
  } finally { svc.cleanup(); }
});

test("codex-pet-share: pet.id 与 slug 不一致 / downloadUrl 跨主机 / 相对路径不规范 都拒绝", async () => {
  // pet.id 不一致
  const badId = okShareFetchMap();
  badId["https://codex-pets.net/api/pets/" + SHARE_ID + "/share-data"] = {
    bytes: Buffer.from(JSON.stringify({ pet: { id: "other-pet", displayName: "X" } }), "utf8"),
  };
  const svc1 = makeService({ fetchMap: badId });
  try {
    const r1 = req("pet-lib-resolve", { text: "npx codex-pets add " + SHARE_ID });
    await svc1.lib.handle(r1, { id: 1 });
    assert.strictEqual(svc1.bus.replyOf(r1.requestId).result.error, "bad_json");
  } finally { svc1.cleanup(); }

  // downloadUrl 指向其它主机
  const evil = okShareFetchMap();
  evil["https://codex-pets.net/api/pets/" + SHARE_ID + "/share-data"] = {
    bytes: Buffer.from(JSON.stringify({ pet: { id: SHARE_ID, downloadUrl: "https://evil.example/x" } }), "utf8"),
  };
  const svc2 = makeService({ fetchMap: evil });
  try {
    const r = req("pet-lib-resolve", { text: "npx codex-pets add " + SHARE_ID });
    await svc2.lib.handle(r, { id: 1 });
    assert.strictEqual(svc2.bus.replyOf(r.requestId).result.error, "bad_json");
    assert.deepStrictEqual(svc2.state.calls, ["https://codex-pets.net/api/pets/" + SHARE_ID + "/share-data"], "第二跳绝不发出");
  } finally { svc2.cleanup(); }

  // downloadUrl 非法形状（不以 / 开头）
  const weird = okShareFetchMap();
  weird["https://codex-pets.net/api/pets/" + SHARE_ID + "/share-data"] = {
    bytes: Buffer.from(JSON.stringify({ pet: { id: SHARE_ID, downloadUrl: "api/pets/x/download" } }), "utf8"),
  };
  const svc3 = makeService({ fetchMap: weird });
  try {
    const r = req("pet-lib-resolve", { text: "npx codex-pets add " + SHARE_ID });
    await svc3.lib.handle(r, { id: 1 });
    assert.strictEqual(svc3.bus.replyOf(r.requestId).result.error, "bad_json");
  } finally { svc3.cleanup(); }
});
