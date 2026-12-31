"use strict";
/* 扩展集成钉（W4-A09，IF-v2 §I weatherSummary）：真 SnowTale（三真包夹具）是天气源——
 * 1) 上报形状：linkReport { version:1, generation, seq, kind:"weatherSummary", scene, wind, light }，
 *    包→Core 整帧恰 11 键（信封 4＋载荷 7）；Core→包转发帧带 source 共 12 键；scene ∈ first|light|heavy|storm|clear|aurora|holiday
 *    （legacy 不上报），wind 为 −1..1 的有限数（physics 归一、两位小数），light ∈ warm|cool|neutral|aurora|holiday。
 * 2) 速率与边沿：zuWeatherSummaryGate 只在变化时发（场景／light 变化或风迟滞 ≥0.08）、任意两次
 *    间隔 ≥0.5s（≤2Hz）——拨钟模式下按 400ms 窗逐窗断言（窗内 ≤1 帧＝<2.5Hz，两帧需隔 ≥0.5s）；
 *    过渡收敛后（wind/scene/light 不再变化）零上报；legacy 档零上报。
 * 3) Core 路由（A02 r3 落地后常绿）：Core 已登记 caps.weather，weatherSummary 按
 *    link { source:"snowtale", kind:"weatherSummary", … } 转发给声明了 caps.weather 的 live 消费者
 *    （obsidian 已声明；frostrink 待 A05-W4 后声明，按包工厂源现况探测）；转发帧恰 12 键（信封 4＋载荷 8，
 *    source 是 IF-v2 §I 契约键）；来源销毁 → 消费者收 { scene:"clear", wind:0, light:"neutral" } 撤销外部偏移。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { createThreePackWorld } = require("./helpers/theme-three-pack.cjs");
const { createThemeTestClock } = require("./helpers/snowfx-test-clock.cjs");

const ROOT = path.resolve(__dirname, "..");
const SESSION_SRC = fs.readFileSync(path.join(ROOT, "src", "overlay", "05-theme-session.js"), "utf8");
const CORE_WEATHER_CAPS = /ZU_THEME_CAPS\s*=\s*\{[^}]*weather:\s*1/.test(SESSION_SRC);
const WEATHER_SCENES = ["first", "light", "heavy", "storm", "clear", "aurora", "holiday"];
const LIGHTS = ["warm", "cool", "neutral", "aurora", "holiday"];
/* 声明了 caps.weather 的包（消费者路由面按包工厂源现况探测——A05 落地前后 frostrink 不同）。 */
const WEATHER_CONSUMER_PACKS = ["frostrink", "obsidian"].filter((id) =>
  /weather:\s*1/.test(fs.readFileSync(path.join(ROOT, "src", "theme-pack", id, "20-scene-host.js"), "utf8")));

const summarize = (frames) => frames.filter((f) => f.kind === "weatherSummary");
const stormSettings = (trio) => ({ snowtale: Object.assign({}, trio.meta.snowtale.spec.defaults, { weatherScene: "storm" }) });
/* 只等本用例挂载的实例 ready＋首帧（三包夹具的 waitAllReady 等全部三包，不适用单包／部分挂载）。 */
const waitFirstFrame = (trio, mount) => trio.waitUntil(() =>
  trio.readyFrames(mount.instance).length >= 1 && trio.firstFrames(mount.instance).length >= 1,
  { label: "mount ready+firstFrame " + mount.themeId });

test("真 SnowTale weatherSummary：形状／枚举／范围／≤2Hz／只在变化时发；收敛后零上报；切档即新报", async () => {
  const trio = createThreePackWorld({ clock: createThemeTestClock() });
  try {
    const [mount] = await trio.mountLiveInOrder(["snowtale"], { settings: stormSettings(trio) });
    await waitFirstFrame(trio, mount);
    const reportsOf = () => summarize(trio.pkgFrames("linkReport").filter((f) => f.instance === mount.instance));

    /* 过渡期（3–8s smoothstep，风 0→0.9 连续变化）：迟滞 0.08 放行、任意 400ms 窗 ≤1 帧（≤2.5Hz 上界，
     * 0.5s 间隔的两个合法帧不可能同窗）。 */
    let frames = reportsOf();
    for (let w = 0; w < 26; w++) {           /* 26×400ms＝10.4s ≥ 最长过渡 8s */
      await trio.advance(400, { step: 100 });
      const now = reportsOf();
      assert.ok(now.length - frames.length <= 1, `400ms 窗内至多 1 帧（第 ${w} 窗新增 ${now.length - frames.length}）`);
      frames = now;
    }
    assert.ok(frames.length >= 2, "风暴过渡至少上报两次（首报＋风迟滞）");
    const seqs = frames.map((f) => f.seq);
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), "seq 按发送侧单调");
    for (const f of frames) {
      assert.equal(f.version, 1, "version 1");
      assert.equal(f.generation, 1, "generation＝挂载代");
      assert.equal(f.__raxTheme, mount.nonce, "信封 nonce 配对");
      assert.equal(Object.keys(f).length, 11, "整帧恰 11 键（信封 4＋version/generation/seq/kind/scene/wind/light）");
      assert.ok(WEATHER_SCENES.includes(f.scene), "scene 在七情景枚举内：" + f.scene);
      assert.equal(typeof f.wind, "number");
      assert.ok(Number.isFinite(f.wind) && f.wind >= -1 && f.wind <= 1, "wind 是 −1..1 的有限数：" + f.wind);
      assert.equal(f.wind, Math.round(f.wind * 100) / 100, "wind 两位小数（gate 归一）");
      assert.ok(LIGHTS.includes(f.light), "light 在五枚举内：" + f.light);
    }
    const settled = frames[frames.length - 1];
    assert.equal(settled.scene, "storm");
    assert.equal(settled.light, "cool", "storm 档 light＝cool（catalog 表）");
    /* 收敛值在目标 0.9 的迟滞带内（门在距上次已发值 <0.08 时关窗，末值停在带内，不必恰等 0.9）。 */
    assert.ok(Math.abs(settled.wind - 0.9) <= 0.08, "收敛值在 storm 目标风 0.9 的迟滞带内：" + settled.wind);

    /* 收敛后零上报：目标不再变化，迟滞门关闭（只在变化时发）。 */
    await trio.advance(5000, { step: 100 });
    assert.equal(reportsOf().length, frames.length, "收敛后零新增上报");

    /* 手选切档＝变化：settings 帧改 weatherScene clear → scene/light 变化放行（light cool→warm）。 */
    const clearSettings = { snowtale: Object.assign({}, trio.meta.snowtale.spec.defaults, { weatherScene: "clear" }) };
    trio.publish(trio.snapshotWith(["snowtale"], { settings: clearSettings, revision: 2 }));
    trio.flushMainTimers();
    await trio.advance(3000, { step: 100 });
    const switched = reportsOf().slice(frames.length);
    assert.ok(switched.some((f) => f.scene === "clear" && f.light === "warm"), "切档后上报新情景（scene/light 变化放行）");
  } finally {
    trio.disposeSession();
  }
});

test("legacy 档零上报；schema defaults 是新用户 natural（IF-v2 §G 两套值不混）", async () => {
  const trio = createThreePackWorld({ clock: createThemeTestClock() });
  try {
    /* legacy 必须显式给：spec.defaults 的 weatherScene＝natural（新装首提交默认），legacy 哨兵只在
     * 主进程 SETTINGS_MIGRATIONS（旧用户缺键迁移）——本用例同时钉住这两套值不混。 */
    assert.equal(trio.meta.snowtale.spec.defaults.weatherScene, "natural", "schema defaults＝新用户 natural");
    const legacy = { snowtale: Object.assign({}, trio.meta.snowtale.spec.defaults, { weatherScene: "legacy" }) };
    const [mount] = await trio.mountLiveInOrder(["snowtale"], { settings: legacy });
    await waitFirstFrame(trio, mount);
    await trio.advance(6000, { step: 100 });
    const frames = trio.pkgFrames("linkReport").filter((f) => f.kind === "weatherSummary");
    assert.equal(frames.length, 0, "legacy 档不发 weatherSummary（summarySample 返回 null）");
  } finally {
    trio.disposeSession();
  }
});

test("Core 路由：已登记 caps.weather 时转发给声明方 live 消费者；来源销毁撤销（clear/0/neutral）", async () => {
  /* A02 r3 已落：caps.weather 是 ZU_THEME_CAPS 契约键（IF-v2 §I）——登记缺失视为 Core 回归失败，
   * 不再条件 skip（r1 写条件时 A02 未落地；落地后按 W4-A09-02 转常绿断言）。 */
  assert.ok(CORE_WEATHER_CAPS, "05-theme-session.js 的 ZU_THEME_CAPS 已登记 weather:1（IF-v2 §I 契约）");
  assert.ok(WEATHER_CONSUMER_PACKS.length >= 1, "至少一个包声明了 caps.weather 消费者（obsidian；frostrink 待 A05）");
  const trio = createThreePackWorld({ clock: createThemeTestClock() });
  try {
    const ids = ["snowtale", ...WEATHER_CONSUMER_PACKS];
    const mounted = await trio.mountLiveInOrder(ids, { settings: stormSettings(trio) });
    await trio.pump();
    await trio.waitUntil(() => ids.every((id) => {
      const rec = trio.instanceOfTheme(id, "live");
      return rec && trio.firstFrames(rec.instance).length >= 1;
    }), { label: "mounted packs firstFrame" });
    for (let w = 0; w < 26; w++) await trio.advance(400, { step: 100 });
    const source = mounted[0];
    const last = summarize(trio.pkgFrames("linkReport").filter((f) => f.instance === source.instance)).pop();
    assert.ok(last, "源已上报（前置）");
    /* 转发形状：link { source:"snowtale", kind:"weatherSummary", scene, wind, light }，generation＝消费者挂载代。 */
    for (const consumer of mounted.slice(1)) {
      const fwd = trio.hostFrames(consumer.instance, "link").filter((f) => f.kind === "weatherSummary");
      assert.ok(fwd.length >= 1, consumer.themeId + " 收到转发");
      const f = fwd[fwd.length - 1];
      assert.equal(f.source, "snowtale", "source 标记天气源");
      assert.equal(f.scene, last.scene);
      assert.equal(f.wind, last.wind, "转发值＝源上报值");
      assert.equal(f.light, last.light);
      assert.equal(f.generation, 1, "generation＝消费者挂载代");
      assert.equal(Object.keys(f).length, 12, "转发帧 12 键（信封 4＋version/generation/seq/source/kind＋scene/wind/light；IF-v2 §I：Core→包带 source）");
      assert.equal(f.source, "snowtale", "转发帧 source＝天气源");
    }
    /* 来源销毁 → 撤销外部偏移：消费者收 { clear, 0, neutral }（来源实例退出快照）。 */
    trio.publish(trio.snapshotWith(ids.slice(1), { settings: stormSettings(trio), revision: 3 }));
    trio.flushMainTimers();
    await trio.advance(800, { step: 100 });
    for (const consumer of mounted.slice(1)) {
      const rev = trio.hostFrames(consumer.instance, "link").filter((f) => f.kind === "weatherSummary");
      const lastRev = rev[rev.length - 1];
      assert.ok(lastRev, consumer.themeId + " 有撤销帧");
      assert.deepEqual({ scene: lastRev.scene, wind: lastRev.wind, light: lastRev.light },
        { scene: "clear", wind: 0, light: "neutral" }, consumer.themeId + " 收到撤销快照");
    }
  } finally {
    trio.disposeSession();
  }
});
