'use strict';
/* 三真包 link 集成回归钉（W2-A09，IF-v1.1 §B.1）：
 * 真实 FrostRink 包的 rinkPhase 边沿（waiting→freezing→frozen→thawing→waiting）经真 Core 会话
 * （05-theme-session 分片）仲裁后，中继给真 Obsidian 实例与 link 能力顶位实例（真 SnowTale 的
 * link 声明归 A03/A04，本轮以 caps.link 旧形状桩走 theme-load 真链顶位，只断言收到帧）。
 * 覆盖四条集成语义：
 *   1) 边沿广播：Core 只在边沿重编号转发（seq 按目标各自单调、载荷恰 10 键），来源实例除外；
 *      Obsidian 消费后 diag 行 linkPhase 随相推进、rim 的冰蓝上色目标 iceTarget 置 1（缓动可观测）；
 *   2) 撤相：FrostRink live 实例销毁 → 消费者各收恰一次 waiting（rinkReset 清缓存）；
 *   3) trial：trial 实例的 linkReport 被 Core 丢弃计数（不广播），且 trial 包侧自发零上报；
 *   4) 偏好关：zuThemePolicyPref 返回 link:false 的关沿 → 消费者恰收一次 waiting，此后包侧仍在发的
 *      rinkPhase 一律丢弃计数、不再转发。
 * 时钟：三真包的闲置/结冰时长与 Core 的 linkReport ≤4Hz 速率门都走 createThemeTestClock 的
 * 同一条可拨时间轴（夹具 clock 模式），用例全确定性、零真实等待。
 * 夹具：tests/helpers/theme-three-pack.cjs（三真包同 vm 世界共享 window ＋ 真会话分片双世界桥）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createThemeTestClock } = require('./helpers/snowfx-test-clock.cjs');
const { createThreePackWorld } = require('./helpers/theme-three-pack.cjs');

/* frostrink 挂载设置：idleSeconds 取最短档（10s），scene 钉 hockey（确定性，30–60fps 帧 loop）。 */
const frostSettingsOf = (trio) => Object.assign({}, trio.meta.frostrink.spec.defaults, { scene: 'hockey', idleSeconds: 10 });

/* 组一桌：FrostRink（真实，link 源）＋ Obsidian（真实，caps.link 消费者）＋ SnowTale 顶位桩（caps.link）。 */
async function mountTable(trio, { settings } = {}) {
  await trio.mountLiveInOrder(['frostrink', 'obsidian'], { settings: settings || { frostrink: frostSettingsOf(trio) } });
  const stubSnow = trio.mountStubLive({ themeId: 'snowtale', version: '9.9.9', caps: { ai: 1, link: 1 } });
  await trio.pump();
  await trio.waitAllReady();
  const frost = trio.instanceOfTheme('frostrink', 'live');
  const obs = trio.instanceOfTheme('obsidian', 'live');
  return { frost, obs, stubSnow };
}

/* 拨真闲置链：10s 闲置边沿（freezing）→ 5.5s 结冰完成（frozen）。 */
async function freezeTo(trio) {
  await trio.advance(11000);
  await trio.advance(6000);
}

const rinkPhases = (trio, id) => trio.hostFrames(id, 'link').filter((f) => f.kind === 'rinkPhase').map((f) => f.phase);

test('真包边沿→Core 仲裁→消费者收帧：FrostRink 四边沿各转发一次，Obsidian 消费推进 linkPhase／rim 冰蓝目标', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  const { frost, obs, stubSnow } = await mountTable(trio);

  /* 挂载阶段零联动帧（waiting 是默认态不发帧；IF-v1.1 §B.1 禁心跳） */
  assert.deepEqual(rinkPhases(trio, obs.instance), [], '挂载后无 rinkPhase 转发');
  assert.deepEqual(rinkPhases(trio, stubSnow.instance), [], '顶位 SnowTale 同样静默');

  await trio.advance(11000);
  assert.deepEqual(rinkPhases(trio, obs.instance), ['freezing'], '闲置边沿：freezing 恰一次');
  await trio.advance(6000);
  assert.deepEqual(rinkPhases(trio, obs.instance), ['freezing', 'frozen'], '结冰完成边沿：frozen 恰一次');

  /* Core→包中继帧形状（IF-v1.1 §B：信封 4 键＋version/generation/seq/source/kind/phase）；
   * seq 按目标实例各自单调；来源实例（FrostRink）不收自己的相 */
  for (const id of [obs.instance, stubSnow.instance]) {
    const frames = trio.hostFrames(id, 'link');
    assert.equal(frames.length, 2, '消费者恰好两帧');
    for (const f of frames) {
      assert.equal(Object.keys(f).length, 10, 'link 帧恰 10 键（信封 4＋载荷 6）');
      assert.equal(f.version, 1);
      assert.equal(f.generation, 1, 'generation＝会话代');
      assert.equal(f.source, 'frostrink');
      assert.equal(f.kind, 'rinkPhase');
    }
    const seqs = frames.map((f) => f.seq);
    assert.ok(seqs[0] >= 1 && seqs[1] > seqs[0], 'seq 按目标单调递增');
  }
  assert.equal(trio.hostFrames(frost.instance, 'link').length, 0, '来源实例不收自己的 rinkPhase');

  /* Obsidian 消费可观测：diag 行 linkPhase 推进到 frozen；rim 的冰蓝上色目标随相置 1（缓动由包内帧循环执行） */
  assert.equal(trio.diagRow(obs.instance).linkPhase, 'frozen', 'Obsidian 消费后 linkPhase＝frozen');
  const rim = trio.diagRow(obs.instance).rim;
  if (rim) {
    assert.equal(rim.iceTarget, 1, 'rim 冰蓝上色目标随 frozen 置 1');
    assert.ok(rim.iceMix > 0, '冰蓝缓动已起步（iceMix 向目标推进）');
  }

  /* frozen→thawing：真实输入路径（composer 卡上的 keydown → 解冻边沿）；thawing→waiting：解冻 800ms 完成 */
  trio.dom.card.emit('keydown', { type: 'keydown' });
  assert.deepEqual(rinkPhases(trio, obs.instance), ['freezing', 'frozen', 'thawing'], '输入解冻边沿：thawing 恰一次');
  await trio.advance(1000);
  assert.deepEqual(rinkPhases(trio, obs.instance), ['freezing', 'frozen', 'thawing', 'waiting'], '解冻完成边沿：waiting 恰一次');
  assert.deepEqual(rinkPhases(trio, stubSnow.instance), ['freezing', 'frozen', 'thawing', 'waiting'], '顶位 SnowTale 收到同一组帧');
  assert.equal(trio.diagRow(obs.instance).linkPhase, 'waiting', 'Obsidian 恢复 waiting');
  if (rim) assert.equal(trio.diagRow(obs.instance).rim.iceTarget, 0, '解冻后 rim 冰蓝目标归 0（恢复原配色）');

  /* 全链零丢弃（4Hz 门在这些间隔下不拦：边沿间隔 ≥0.8s） */
  assert.equal(trio.drops().linkDrops, 0, `零丢弃：${JSON.stringify(trio.drops())}`);
  trio.disposeSession();
});

test('FrostRink live 实例销毁 → Core 向每个消费者发恰一次 waiting 并清缓存', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  const { frost, obs, stubSnow } = await mountTable(trio);
  await freezeTo(trio);
  assert.deepEqual(rinkPhases(trio, obs.instance), ['freezing', 'frozen'], '前置：已到 frozen');

  const beforeObs = trio.hostFrames(obs.instance, 'link').length;
  const beforeSnow = trio.hostFrames(stubSnow.instance, 'link').length;
  /* 真实撤链路：发布缩窄快照（FrostRink 出局）→ 会话 destroy → linkInstanceGone → rinkReset('dispose') */
  trio.publish(trio.snapshotWith(['obsidian', 'snowtale']));
  await trio.pump();

  assert.equal(trio.status().instances.some((i) => i.themeId === 'frostrink'), false, 'FrostRink 实例已离场（会话在册表）');
  const afterObs = trio.hostFrames(obs.instance, 'link');
  const afterSnow = trio.hostFrames(stubSnow.instance, 'link');
  assert.equal(afterObs.length, beforeObs + 1, 'Obsidian 恰新增一帧');
  assert.equal(afterSnow.length, beforeSnow + 1, '顶位 SnowTale 恰新增一帧');
  const waitingFrame = afterObs[afterObs.length - 1];
  assert.equal(waitingFrame.kind, 'rinkPhase');
  assert.equal(waitingFrame.phase, 'waiting', '撤相帧＝waiting');
  assert.equal(afterSnow[afterSnow.length - 1].phase, 'waiting', 'SnowTale 收到同一撤相帧');
  assert.equal(trio.diagRow(obs.instance).linkPhase, 'waiting', 'Obsidian 恢复原配色（waiting）');
  trio.disposeSession();
});

test('trial FrostRink：上报被 Core 丢弃计数且不广播；trial 实例自身冻结链零上报', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  await trio.mountLiveInOrder(['obsidian']);
  const obs = trio.instanceOfTheme('obsidian', 'live');
  const trial = trio.emitTrial({ themeId: 'frostrink' });
  await trio.pump();

  const dropsBefore = trio.drops().linkDrops;
  trio.pkgToMain({ __raxTheme: trial.nonce, dir: 'pkg', instance: trial.instance, type: 'linkReport',
    version: 1, generation: 1, seq: 1, kind: 'rinkPhase', phase: 'frozen' });
  assert.equal(trio.drops().linkDrops, dropsBefore + 1, 'trial 的 rinkReport 丢弃计数（IF-v1.1 §B：trial 不收不发）');
  assert.equal(trio.hostFrames(obs.instance, 'link').length, 0, '不向消费者广播');

  /* trial 实例真跑冻结链也零自发上报（包侧 sendLinkReport 的 live 门） */
  await trio.advance(12000);
  const selfReports = trio.pkgFrames('linkReport').filter((f) => f.instance === trial.instance);
  assert.equal(selfReports.length, 0, 'trial 冻结链零 linkReport');
  assert.equal(trio.drops().linkDrops, dropsBefore + 1, '自然推进不再新增丢弃');
  trio.disposeSession();
});

test('link 偏好关：关沿向消费者发恰一次 waiting；此后包侧仍在发的 rinkPhase 只丢弃不再转发', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  const { frost, obs, stubSnow } = await mountTable(trio);
  trio.session.policyChanged();   /* 记 linkPrev＝true（关沿判定需要先有「开」的账） */
  await freezeTo(trio);
  assert.deepEqual(rinkPhases(trio, obs.instance), ['freezing', 'frozen'], '前置：开态下 frozen 已转发');

  const beforeObs = trio.hostFrames(obs.instance, 'link').length;
  const beforeSnow = trio.hostFrames(stubSnow.instance, 'link').length;
  trio.ctxA.zuThemePolicyPref = () => ({ mode: 'auto', link: false });
  trio.session.policyChanged();   /* 偏好沿：开→关 → rinkReset('link_off') */

  assert.equal(trio.hostFrames(obs.instance, 'link').length, beforeObs + 1, '关沿给 Obsidian 恰一帧');
  assert.equal(trio.hostFrames(obs.instance, 'link')[beforeObs].phase, 'waiting', '关沿帧＝waiting');
  assert.equal(trio.hostFrames(stubSnow.instance, 'link').length, beforeSnow + 1, '关沿给 SnowTale 恰一帧');
  assert.equal(trio.diagRow(obs.instance).linkPhase, 'waiting', 'Obsidian 已恢复 waiting');

  /* 包侧不知道偏好：输入解冻照常发 thawing／waiting 两帧 → Core 全部丢弃，零转发 */
  const dropsBefore = trio.drops().linkDrops;
  trio.dom.card.emit('keydown', { type: 'keydown' });
  await trio.advance(1000);
  assert.equal(trio.drops().linkDrops, dropsBefore + 2, `关态下包侧两帧全丢弃计数（drops=${JSON.stringify(trio.drops())}）`);
  assert.equal(trio.hostFrames(obs.instance, 'link').length, beforeObs + 1, 'Obsidian 不再收到转发');
  assert.equal(trio.hostFrames(stubSnow.instance, 'link').length, beforeSnow + 1, 'SnowTale 不再收到转发');
  assert.deepEqual(trio.pkgFrames('linkReport').filter((f) => f.instance === frost.instance && f.kind === 'rinkPhase').map((f) => f.phase),
    ['freezing', 'frozen', 'thawing', 'waiting'], '包侧四边沿照发（偏好是 Core 侧仲裁）');
  trio.disposeSession();
});
