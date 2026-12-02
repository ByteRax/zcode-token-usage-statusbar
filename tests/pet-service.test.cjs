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
    fetchBounded: makeFetchBounded(opts.fetchMap || {}, state),
    resolveHeadSha: opts.resolveHeadSha || (async () => HEAD_SHA),
    nativeImage: opts.nativeImage || null,
    dialog: opts.dialog || null,
    BrowserWindow: opts.BrowserWindow || null,
    push: bus.push,
    deliver: bus.deliver,
    broadcast: opts.broadcast !== undefined ? opts.broadcast : bus.broadcast,
    log: function () { },
    now: () => nowMs,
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

test("install without replaceApproved replies exists and keeps token; approved flow replaces", async () => {
  const svc = makeService({ fetchMap: okAcpFetchMap() });
  try {
    const first = await resolveAndInstall(svc, { id: 1 });
    assert.strictEqual(first.reply.ok, true);
    const r1 = req("pet-lib-resolve", { text: "npx --yes @legeling/codex-pet install " + PET_ID });
    await svc.lib.handle(r1, { id: 1 });
    const plan = svc.bus.replyOf(r1.requestId).result.plan;
    assert.strictEqual(plan.replaceRequested, true);
    assert.strictEqual(plan.existing.key, PET_KEY);
    const r2 = req("pet-lib-install", { token: plan.token });
    await svc.lib.handle(r2, { id: 1 });
    const ex = svc.bus.replyOf(r2.requestId).result;
    assert.strictEqual(ex.error, "exists");
    assert.ok(String(ex.detail).indexOf(PET_KEY) >= 0);   // detail 是 ≤120 安全串；结构化确认信息走 plan.existing
    const r3 = req("pet-lib-install", { token: plan.token, replaceApproved: true });
    await svc.lib.handle(r3, { id: 1 });
    const ok = svc.bus.replyOf(r3.requestId).result;
    assert.strictEqual(ok.ok, true);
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
    // 第二窗填满全局 2；第三窗 → busy(global)
    const pA = req("pet-lib-resolve", { text: resolveText });
    await svc.lib.handle(pA, { id: 2 });
    const tokA = svc.bus.replyOf(pA.requestId).result.plan.token;
    const iA = req("pet-lib-install", { token: tokA });
    svc.lib.handle(iA, { id: 2 });
    await new Promise((r2) => setTimeout(r2, 20));
    const pB = req("pet-lib-resolve", { text: resolveText });
    await svc.lib.handle(pB, { id: 3 });
    const tokB = svc.bus.replyOf(pB.requestId).result.plan.token;
    const iB = req("pet-lib-install", { token: tokB });
    await svc.lib.handle(iB, { id: 3 });
    assert.strictEqual(svc.bus.replyOf(iB.requestId).result.error, "busy");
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

/* v550 真机验收：nativeImage 解不了 WebP，画廊图集的真实解码由发起窗口的渲染进程完成（createImageBitmap）。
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
