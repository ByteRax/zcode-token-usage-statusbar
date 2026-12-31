'use strict';
/* 红测 B（RaxBox 2.1 W1-A09；02-FOUNDATION S1.1 第 1 条后半，matrix M02／M07（兼 M06 并存面）；IF-v1 §3.1）。
 * 六种挂载顺序（SFO／SOF／FSO／FOS／OSF／OFS）逐一挂载三真包再逐一撤下：每个实例的
 * window.__raxThemeDiags[instance] 行归属（themeId／version／mode）不随最后写入者变；销毁一个只删
 * 自己的键、其余行保留；全部销毁后单入口 __raxThemeDiag() 仍是返回零资源快照的函数。
 *
 * 先红断言（基线必红）：基线三包只写 __raxThemeDiags[themeId]（snowtale/20-scene-host.js:215-217、
 * frostrink/:663-665、obsidian/:555-557），没有 instance 键 → 行归属断言全红；基线销毁语义不一（snowtale/
 * frostrink dispose 不清钩子、obsidian 守卫式删除单入口），SFO／FSO 序全部销毁后单入口被删 → 零快照断言红。
 * 绿钉（基线应绿）：每包图层元素互不触碰；重复 mount 原地吸收。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createThreePackWorld, MOUNT_ORDERS } = require('./helpers/theme-three-pack.cjs');

const SHORT = { snowtale: 'S', frostrink: 'F', obsidian: 'O' };
const ZERO_BUCKETS = ['tickers', 'listeners', 'textures', 'canvases', 'audioContexts'];

for (const order of MOUNT_ORDERS) {
  test(`诊断归属不随最后写入者变：挂载序 ${order.map((id) => SHORT[id]).join('')}，逐一撤下（M02／M07）`, async () => {
    const trio = createThreePackWorld();
    const mounted = await trio.mountLiveInOrder(order);
    await trio.waitAllReady();
    const layerOf = (m) => trio.made.find((n) => n.getAttribute('data-zu-theme-instance') === m.instance);

    /* (a) instance 键行归属（先红：基线只有 themeId 键，无 instance 键） */
    for (const m of mounted) {
      const row = trio.diagRow(m.instance);
      assert.ok(row, `${m.themeId} 的 __raxThemeDiags[${m.instance.slice(0, 4)}…] 行必须存在（IF-v1 §3.1）`);
      assert.equal(row.instance, m.instance, `${m.themeId} 行的 instance 字段`);
      assert.equal(row.themeId, m.themeId, `${m.themeId} 行的 themeId 字段`);
      assert.equal(row.version, trio.meta[m.themeId].version, `${m.themeId} 行的 version 字段＝锁钉版本`);
      assert.equal(row.mode, 'live', `${m.themeId} 行的 mode 字段`);
      /* 登记值读取时现算（IF-v1 §3.1 v1.0.1 勘误）：隔帧再取，t 前进，不是静态数据行。
       * row.t 是 Date.now()（毫秒分辨率）：两次读之间 pump 可能不足 1ms 真实时钟，等 ≥4ms 再读，
       * 否则相邻两毫秒内取值会偶然相等（主树 OFS 序曾复现）。 */
      const before = row;
      await new Promise((resolve) => setTimeout(resolve, 4));
      const after = trio.diagRow(m.instance);
      assert.ok(after, `${m.themeId} 行二次取值仍在`);
      assert.ok(after.t > before.t, `${m.themeId} 行的 t 随真实时钟前进（现算，不陈旧）`);
    }
    /* (b) themeId 键（旧消费者）与 instance 键同源：themeId 行也带 instance 字段 */
    for (const m of mounted) {
      const themed = trio.diags()[m.themeId];
      assert.ok(themed, `${m.themeId} 的 themeId 键保留（旧消费者兼容）`);
      const themedRow = typeof themed === 'function' ? themed() : themed;
      assert.ok(themedRow && typeof themedRow === 'object', `${m.themeId} 的 themeId 行可取值`);
      assert.equal(themedRow.instance, m.instance, `${m.themeId} 的 themeId 行归属本实例`);
    }
    /* (c) 样式层级：每包自己的图层元素，激活序定层级，互不覆写（绿钉） */
    for (const m of mounted) {
      const layer = layerOf(m);
      assert.ok(layer, `${m.themeId} 有自己的图层元素`);
      assert.equal(layer.getAttribute('data-theme-id'), m.themeId);
    }

    /* (d) 逐一撤下：只删自己的键、其余行保留；单入口让给幸存实例（先红） */
    for (let i = 0; i < mounted.length; i++) {
      const victim = mounted[i];
      const survivors = mounted.slice(i + 1);
      trio.publish(trio.snapshotWith(survivors.map((s) => s.themeId)));
      await trio.pump();
      if (survivors.length) {
        for (const s of survivors) {
          const row = trio.diagRow(s.instance);
          assert.ok(row, `撤下 ${SHORT[victim.themeId]} 后，${s.themeId} 的行仍在`);
          assert.equal(row.instance, s.instance, `撤下 ${SHORT[victim.themeId]} 后，${s.themeId} 行归属不变`);
        }
        const owner = trio.diagOwner();
        assert.ok(
          survivors.some((s) => s.instance === owner),
          `撤下 ${SHORT[victim.themeId]} 后单入口让给幸存实例（owner=${String(owner).slice(0, 4)}…）`
        );
        for (const s of survivors) {
          const layer = layerOf(s);
          assert.ok(layer && layer.getAttribute('data-zu-theme-instance') === s.instance,
            `撤下 ${SHORT[victim.themeId]} 不动 ${s.themeId} 的图层`);
        }
      } else {
        /* (e) 全部销毁后单入口仍是可用函数并返回零资源快照（先红：SFO／FSO 序 obsidian 殿后删除单入口） */
        const fn = trio.diagFn();
        assert.equal(typeof fn, 'function', '全部销毁后单入口 __raxThemeDiag 仍是函数');
        const zero = fn();
        assert.ok(zero && typeof zero === 'object', '单入口返回快照');
        assert.equal(zero.instances, 0, 'instances 归零');
        for (const k of ZERO_BUCKETS) assert.equal(zero[k], 0, `${k} 归零`);
        assert.equal(trio.status().instances.length, 0, '会话侧也无在册实例');
        const drops = trio.drops();
        assert.equal(Object.values(drops).every((v) => v === 0), true, `全链零丢弃：${JSON.stringify(drops)}`);   // 键集随协议演进（v1.0.3 增 unknownCap），钉值为零不钉键集
      }
    }
    trio.disposeSession();
  });
}

test('同 ID live＋trial 并存不互覆；试用撤销后归还（M06／M07；IF-v1 §3.1）', async () => {
  const trio = createThreePackWorld();
  const mounted = await trio.mountLiveInOrder(['frostrink', 'obsidian', 'snowtale']);   /* FSO */
  await trio.waitAllReady();
  const live = trio.instanceOfTheme('snowtale', 'live');
  const trial = trio.emitTrial({ themeId: 'snowtale', operationId: 'op-same-id' });
  await trio.pump();

  /* 两行并存、互不覆写（先红：基线只有 themeId 键且被 trial 覆写） */
  const liveRow = trio.diagRow(live.instance);
  const trialRow = trio.diagRow(trial.instance);
  assert.ok(liveRow, 'snowtale live 实例行存在');
  assert.ok(trialRow, 'snowtale trial 实例行存在');
  assert.equal(liveRow.mode, 'live', 'live 行 mode＝live');
  assert.equal(trialRow.mode, 'trial', 'trial 行 mode＝trial');
  assert.equal(liveRow.themeId, 'snowtale');
  assert.equal(trialRow.themeId, 'snowtale');
  assert.notEqual(liveRow, trialRow, 'live 与 trial 是两份归属，不互覆');

  /* 撤销试用 → trial 行删除、live 行保留（M07「试用覆盖后撤销」，先红） */
  trio.emitEvent({ type: 'progress', operationId: 'op-same-id', stage: 'cancelled' });
  await trio.pump();
  assert.equal(trio.status().instances.some((r) => r.id === trial.instance), false, '试用实例已销毁');
  assert.equal(trio.diagRow(trial.instance), null, '销毁只删自己的键：trial 行已删');
  const liveAfter = trio.diagRow(live.instance);
  assert.ok(liveAfter, '撤销试用后 live 行保留');
  assert.equal(liveAfter.instance, live.instance, 'live 行归属不变');
  assert.equal(liveAfter.mode, 'live');
  /* 其余两包行不受牵连 */
  for (const other of mounted.filter((m) => m.themeId !== 'snowtale')) {
    const row = trio.diagRow(other.instance);
    assert.ok(row, `${other.themeId} 行不受同 ID 试用牵连`);
  }
  /* 单入口让给仍在运行的实例（先红：基线 snowtale dispose 不清钩子，单入口仍指向已销毁的 trial） */
  const owner = trio.diagOwner();
  const survivors = mounted.map((m) => m.instance);
  assert.ok(survivors.includes(owner), `单入口让给幸存实例（owner=${String(owner).slice(0, 4)}…）`);

  /* 图层层级（绿钉）：trial 图层已摘除，live 图层与其它包图层原位 */
  const liveLayer = trio.made.find((n) => n.getAttribute('data-zu-theme-instance') === live.instance);
  assert.ok(liveLayer && liveLayer.getAttribute('data-theme-mode') === 'live', 'live 图层原位');
  /* made 是创建日志：remove 后节点仍在列表里，摘除要查节点自身——Core destroy 会打 released 标记并
   * 从 body 摘除（makeLayer 元素的 remove 置 parent=null），两层证据都验。 */
  const trialLayer = trio.made.find((n) => n.getAttribute('data-zu-theme-instance') === trial.instance);
  assert.ok(trialLayer, 'trial 图层节点曾创建（made 是创建日志）');
  assert.equal(trialLayer.hasAttribute('data-zu-theme-released'), true, 'trial 图层已打 released 标记');
  assert.equal(trialLayer.parent === null || !trio.dom.doc.body.children.includes(trialLayer), true, 'trial 图层已从文档摘除');
  trio.disposeSession();
});
