"use strict";
/* 扩展集成钉（W4-A09，IF-v1.1 §B.2 buddyTransfer 接收方 × 三真包夹具）：
 * 真 FrostRink（接收方）＋真 Core 仲裁（05-theme-session xfer 状态机）＋真桥，验证接收方对 Core 的
 * prepare／commit／abort（带 source:"snowtale"）的处理：
 * 1) ready→offer→accepted→prepare→prepared：真 frostrink 冻结＋落点钩子（window.__zuStubScenes 桩场景，
 *    A05 宿主锚点法——测试内补丁只改 createSceneByKey 分发点的内存副本，生产分片零改动）发
 *    transferReady → Core 向 SnowTale 顶位桩发 transferOffer（source:"frostrink"）→ 源方接受（包→Core
 *    linkReport 从桩实例注入）→ Core 向 frostrink 发 transferPrepare（source:"snowtale"）→ 真接收方
 *    prepareStandIn＋回 transferPrepared。
 * 2) hidden→commit+done：替身可见（transferCommit → showStandIn）。
 * 3) 步超时：prepared 后卡住 hide 步 → Core 2000ms 超时 abort 双方，真接收方 releaseStandIn；
 *    abort 后闩住（无新 transferReady 就无新 offer，不重试风暴）。
 * 4) 源方主动中止（v1.1.1）：包→Core transferAbort{reason:"dragging"} → Core 中止接收方并释放替身。
 * 与 theme-pack-frostrink-link.test.cjs（单包直驱宿主入口）互补：本文件走 Core 仲裁全链。
 * A02 r3 已落（W4-A09-02 复核）：Core→包全部 transfer 帧（offer／prepare／hide／commit／done／abort）
 * 统一带 source（IF v1.1.2），buddyTransfer report kind 全部豁免 ≤4Hz 报告门——后半链三用例转常绿
 * 断言（登记缺失＝Core 回归，测试开头显式断言，不再条件 skip）。
 * 场景钉（W4 A05 播放列表落地后）：settings.playlistMode 默认 weighted（01-config），playlist 引擎
 * 接管选场、手工 scene 被忽略——夹具显式 playlistMode:"legacy"（现行固定选场语义）把活跃场景钉在
 * penguins，createSceneByKey 锚点补丁才能接住桩场景。
 * 时钟纪律（拨钟模式）：拨钟只走 trio.clock.advanceFrame／consume——trio.advance 每步都 flush 主世界
 * 手动定时器，会把在途交接的 2000ms 步定时器当场打超时；arming 一步（自愈拍查落点→transferReady→
 * offer）必须无 flush。源方回执同源间隔 ≥300ms（clock.consume；豁免落地后属保守冗余，保留确定性）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { createThreePackWorld } = require("./helpers/theme-three-pack.cjs");
const { createThemeTestClock } = require("./helpers/snowfx-test-clock.cjs");
const pack = require("./helpers/theme-pack-load.cjs");

const ROOT = path.resolve(__dirname, "..");
const SESSION_SRC = fs.readFileSync(path.join(ROOT, "src", "overlay", "05-theme-session.js"), "utf8");
/* A02 r3 已落：Core→包 transfer 帧统一带 source。旧「无 source 的 commit 帧字面」消失＝落地；
 * 本文件据此把后半链三用例从条件 skip 转常绿断言（登记缺失＝Core 回归，用例开头显式失败）。 */
const CORE_XFER_SOURCE = !/\{ kind: "transferCommit", token: frame\.token \}\)/.test(SESSION_SRC);

/* 宿主单一分发点锚（与 theme-pack-frostrink-link 同法）：桩场景经 window.__zuStubScenes 注入。 */
const CREATE_ANCHOR = "function createSceneByKey(key) {";
const CREATE_PATCHED = 'function createSceneByKey(key) { if (typeof window !== "undefined" && window.__zuStubScenes && window.__zuStubScenes[key]) return window.__zuStubScenes[key];';

/* 桩场景：满足宿主场景合同的最小对象＋buddyTransfer 四钩子（记账断言用）。 */
function makeStubScene(name) {
  return {
    name, hiDpi: true,
    prepared: [], shown: [], released: [],
    setup() {}, resize() {}, dispose() {}, step() {}, render() {},
    actorCount() { return 3; },
    transferPoint() { return { x: 10, y: 10, phase: "chase", round: 0 }; },
    prepareStandIn(token) { this.prepared.push(token); return true; },
    showStandIn(token) { this.shown.push(token); return true; },
    releaseStandIn(token) { this.released.push(token); return true; }
  };
}

/* 组一桌：真 frostrink（工厂源在内存里打 createSceneByKey 锚点）＋SnowTale 顶位桩（caps.link）。 */
async function mountTable(trio) {
  const patched = pack.buildPackFactorySourceFor("frostrink").replace(CREATE_ANCHOR, CREATE_PATCHED);
  assert.notEqual(patched, pack.buildPackFactorySourceFor("frostrink"), "createSceneByKey 锚点在真工厂源里存在");
  vm.runInContext("__raxRegister(" + JSON.stringify(trio.meta.frostrink.entryKey) + ", (" + patched + "))", trio.ctxB, { filename: "frostrink@patched", timeout: 30000 });
  trio.packWorldWindow.__zuStubScenes = { penguins: makeStubScene("penguins") };
  /* W4 播放列表：新装默认 playlistMode "weighted" 会盖过固定 scene，显式 legacy 让 penguins 生效 */
  const settings = { frostrink: Object.assign({}, trio.meta.frostrink.spec.defaults, { scene: "penguins", playlistMode: "legacy", idleSeconds: 10 }) };
  const [frost] = await trio.mountLiveInOrder(["frostrink"], { settings });
  const stubSnow = trio.mountStubLive({ themeId: "snowtale", version: "9.9.9", caps: { link: 1 } });
  await trio.pump();
  await trio.waitUntil(() => trio.readyFrames(frost.instance).length >= 1 && trio.firstFrames(frost.instance).length >= 1 &&
    trio.readyFrames(stubSnow.instance).length >= 1 && trio.firstFrames(stubSnow.instance).length >= 1, { label: "frostrink+stub ready" });
  return { frost, stubSnow, scene: trio.packWorldWindow.__zuStubScenes.penguins };
}
/* 冻到稳态（闲置 10s→freezing；＋5.5s→frozen），再拨过 ≤5s 低频自愈拍——arming 只拨钟不冲手动定时器。 */
async function freezeAndArm(trio) {
  await trio.advance(11000);
  await trio.advance(6000);
  trio.clock.advanceFrame(5200);
  return trio.pkgFrames("linkReport").filter((f) => f.kind === "transferReady");
}
const linkTo = (trio, instance, kind) => trio.hostFrames(instance, "link").filter((f) => f.kind === kind);
const reportsOf = (trio, kind) => trio.pkgFrames("linkReport").filter((f) => f.kind === kind);
/* 源方回执从桩实例注入（stub 工厂不回 link 帧；包→Core 链路经真桥与真校验）。同源两条回执之间隔 300ms（≤4Hz 门）。 */
const reportFrom = (trio, stub, seq, kind, extra) => trio.pkgToMain(Object.assign(
  { __raxTheme: stub.nonce, dir: "pkg", instance: stub.instance, type: "linkReport", version: 1, generation: 1, seq, kind }, extra || {}));
const accepted = (trio, stub, token) => {
  reportFrom(trio, stub, 1, "transferAccepted", { token, species: "penguin" });
  trio.clock.consume(300);   /* 同源下一条回执过 ≤4Hz 报告门 */
};

test("接收方前半链：transferReady→offer→accepted→prepare→prepared（真 frostrink 备替身并回执）", async () => {
  const trio = createThreePackWorld({ clock: createThemeTestClock() });
  try {
    const { frost, stubSnow, scene } = await mountTable(trio);
    const ready = await freezeAndArm(trio);
    assert.equal(ready.length, 1, "冻结＋落点就绪：transferReady 恰一次");
    assert.equal(ready[0].scene, "penguins", "scene＝活跃场景 id");
    assert.deepEqual(Object.keys(ready[0]).length, 9, "ready 帧恰 9 键（信封 4＋version/generation/seq/kind/scene）");
    const offer = linkTo(trio, stubSnow.instance, "transferOffer")[0];
    assert.ok(offer, "Core 向源方发 transferOffer");
    assert.equal(offer.source, "frostrink", "offer 的 source＝接收方");
    assert.equal(offer.scene, "penguins");
    assert.equal(Object.keys(offer).length, 11, "offer 帧恰 11 键（信封 4＋version/generation/seq/source/kind/token/scene）");
    assert.ok(/^[0-9a-f]{32}$/.test(offer.token), "token 是 32 位十六进制");
    const token = offer.token;

    accepted(trio, stubSnow, token);
    const prepare = linkTo(trio, frost.instance, "transferPrepare")[0];
    assert.ok(prepare, "Core 向接收方发 transferPrepare");
    assert.equal(prepare.source, "snowtale", "prepare 的 source＝源方");
    assert.equal(prepare.token, token);
    assert.equal(Object.keys(prepare).length, 10, "prepare 帧恰 10 键");
    assert.deepEqual(reportsOf(trio, "transferPrepared").map((f) => f.token), [token], "真接收方 prepareStandIn 后回 transferPrepared");
    assert.deepEqual(scene.prepared, [token], "prepareStandIn 钩子收到 token");
    assert.equal(linkTo(trio, stubSnow.instance, "transferHide").length, 1, "Core 向源方发 transferHide（prepared 后）");
  } finally {
    trio.disposeSession();
  }
});

test("接收方后半链：hidden→commit+done（替身 showStandIn 可见、done 回源方）", async () => {
  assert.ok(CORE_XFER_SOURCE, "Core→包 transfer 帧统一带 source（IF v1.1.2；A02 r3 落地为常绿断言）");
  const trio = createThreePackWorld({ clock: createThemeTestClock() });
  try {
    const { frost, stubSnow, scene } = await mountTable(trio);
    await freezeAndArm(trio);
    const token = linkTo(trio, stubSnow.instance, "transferOffer")[0].token;
    accepted(trio, stubSnow, token);
    reportFrom(trio, stubSnow, 2, "transferHidden", { token });
    const commit = linkTo(trio, frost.instance, "transferCommit")[0];
    assert.ok(commit, "Core 向接收方发 transferCommit");
    assert.equal(commit.source, "snowtale", "commit 带来源标记（IF v1.1.2）");
    assert.equal(commit.token, token);
    assert.equal(Object.keys(commit).length, 10, "commit 帧恰 10 键");
    assert.deepEqual(scene.shown, [token], "transferCommit → showStandIn（替身可见）");
    const done = linkTo(trio, stubSnow.instance, "transferDone")[0];
    assert.ok(done && done.source === "frostrink", "Core 向源方发 transferDone（source＝对端 frostrink，IF v1.1.2：发给谁就带对端）");
    assert.equal(linkTo(trio, frost.instance, "transferAbort").length + linkTo(trio, stubSnow.instance, "transferAbort").length, 0, "成功链路零 abort");
    assert.deepEqual(scene.released, [], "成功链路不释放（替身留场，替身同一时刻 ≤1）");
  } finally {
    trio.disposeSession();
  }
});

test("步超时 2000ms：prepared 后卡住 → Core abort 双方、真接收方 releaseStandIn；abort 后闩住不重试", async () => {
  assert.ok(CORE_XFER_SOURCE, "Core→包 transfer 帧统一带 source（IF v1.1.2；A02 r3 落地为常绿断言）");
  const trio = createThreePackWorld({ clock: createThemeTestClock() });
  try {
    const { frost, stubSnow, scene } = await mountTable(trio);
    await freezeAndArm(trio);
    const token = linkTo(trio, stubSnow.instance, "transferOffer")[0].token;
    accepted(trio, stubSnow, token);
    assert.equal(linkTo(trio, frost.instance, "transferPrepare").length, 1, "prepare 已发（前置）");
    assert.deepEqual(scene.prepared, [token], "替身已备（前置）");
    assert.equal(reportsOf(trio, "transferPrepared").length, 1, "prepared 已回（前置）");
    /* 不回 transferHidden：hide 步 2000ms 超时（advance 的 flush 打手动定时器）→ abort 双方。 */
    await trio.advance(2100, { step: 100 });
    const ra = linkTo(trio, frost.instance, "transferAbort"), sa = linkTo(trio, stubSnow.instance, "transferAbort");
    assert.equal(ra.length, 1, "接收方收 transferAbort");
    assert.equal(sa.length, 1, "源方收 transferAbort");
    assert.equal(ra[0].source, "snowtale", "abort 帧带来源标记（IF v1.1.2）");
    assert.ok(typeof ra[0].reason === "string" && ra[0].reason.length > 0, "abort 带 reason");
    assert.deepEqual(scene.released, [token], "超时 abort → 真接收方 releaseStandIn");
    /* 不重试风暴：无新 transferReady 就无新 offer（拨时间也不触发；transferReady 每次场景激活一次已闩）。 */
    const offers = linkTo(trio, stubSnow.instance, "transferOffer").length;
    await trio.advance(5000, { step: 200 });
    assert.equal(linkTo(trio, stubSnow.instance, "transferOffer").length, offers, "abort 后闩住：不再自动发 offer");
  } finally {
    trio.disposeSession();
  }
});

test("源方主动中止（v1.1.1）：transferAbort{dragging} → Core 中止接收方并释放替身", async () => {
  assert.ok(CORE_XFER_SOURCE, "Core→包 transfer 帧统一带 source（IF v1.1.2；A02 r3 落地为常绿断言）");
  const trio = createThreePackWorld({ clock: createThemeTestClock() });
  try {
    const { frost, stubSnow, scene } = await mountTable(trio);
    await freezeAndArm(trio);
    const token = linkTo(trio, stubSnow.instance, "transferOffer")[0].token;
    accepted(trio, stubSnow, token);
    assert.deepEqual(scene.prepared, [token], "替身已备（前置）");
    reportFrom(trio, stubSnow, 2, "transferAbort", { token, reason: "dragging" });
    const ra = linkTo(trio, frost.instance, "transferAbort");
    assert.equal(ra.length, 1, "接收方收源方发起的 abort");
    assert.equal(ra[0].source, "snowtale", "中止转发带来源标记");
    assert.equal(ra[0].reason, "dragging");
    assert.deepEqual(scene.released, [token], "真接收方释放替身");
    assert.equal(linkTo(trio, frost.instance, "transferCommit").length, 0, "中止后不 commit");
    assert.equal(linkTo(trio, stubSnow.instance, "transferDone").length, 0, "中止后无 done");
  } finally {
    trio.disposeSession();
  }
});
