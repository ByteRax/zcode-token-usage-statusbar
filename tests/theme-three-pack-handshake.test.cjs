'use strict';
/* 红测 A（RaxBox 2.1 W1-A09；02-FOUNDATION S1.1 第 1 条前半，matrix M04／M05 的基础；IF-v1 §2）。
 * 真三包（snowtale／frostrink／obsidian 工厂原文）在同一个隔离世界（共享同一 window）与真会话分片
 * （05-theme-client／stats／session）完成握手。
 *
 * 先红断言（基线必红）：Core 发给 Obsidian 实例的 env 必须带 ai 快照（IF-v1 §2.3）——基线
 * 05-theme-session.js 的 r.aiOk 版本门（ZU_THEME_AI_VER="1.3.0"）在 obsidian 1.0.7 上永不成立。
 * 反证钉（基线既有行为，应绿）：FrostRink 只声明 diag，env 不带 ai；无 caps 的旧契约包按版本门——
 * snowtale ≥1.3.0 仍得 ai、obsidian 1.0.7 不得 ai（旧形状桩包钉住 Core 的兼容授予规则，包升版后仍绿）。
 * M05 基础钉（应绿）：重复 ready 幂等不重放 env；乱序错误实例帧只计丢弃；success 冷却内无重复庆祝。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createThreePackWorld } = require('./helpers/theme-three-pack.cjs');

test('真三包握手：Core 发给 Obsidian 实例的 env 带 ai 快照（IF-v1 §2.3）', async () => {
  const trio = createThreePackWorld();
  const mounted = await trio.mountLiveInOrder(['snowtale', 'frostrink', 'obsidian']);
  await trio.waitAllReady();

  /* 夹具可用性（基线绿）：三包 ready 版本各归各（boot.version 锁钉）、首帧都到、桥零丢弃 */
  for (const m of mounted) {
    const ready = trio.readyFrames(m.instance);
    assert.equal(ready.length, 1, m.themeId + ' ready 恰一次');
    assert.equal(ready[0].version, trio.meta[m.themeId].version, m.themeId + ' ready 版本＝包自报版本');
    assert.equal(trio.firstFrames(m.instance).length >= 1, true, m.themeId + ' firstFrame 到达');
  }
  const dropsA = trio.drops();
  assert.equal(Object.values(dropsA).every((v) => v === 0), true, `握手零丢弃：${JSON.stringify(dropsA)}`);   // drops 键集随协议演进（v1.0.3 增 unknownCap），钉「每个计数器都为 0」而非键集
  assert.equal(trio.status().instances.length, 3, '三实例在册');

  /* AI 快照：busy → aiUpdate（首个有变化的样本立即广播，≤4Hz 合并不拦首拍） */
  trio.session.workChanged(true);
  trio.flushMainTimers();
  trio.session.aiUpdate({ tps: 42, phase: 'generating', contextPct: 30, quotaPct: 10 });
  trio.flushMainTimers();
  const envOf = (id) => {
    const rec = trio.instanceOfTheme(id, 'live');
    return trio.envFrames(rec.instance).pop();
  };

  /* 先红断言（M04 核心）：Obsidian 的 env 带 ai 且相位／速度如实（IF-v1 §2.3 形状） */
  const obsEnv = envOf('obsidian');
  assert.ok(obsEnv, 'Obsidian 收到 env 帧');
  assert.ok(obsEnv.ai, 'Obsidian 实例的 env 必须带 ai 快照（基线 r.aiOk 版本门对 1.0.7 永不成立 → 此断言红）');
  assert.equal(obsEnv.ai.version, 1);
  assert.equal(obsEnv.ai.phase, 'generating');
  assert.equal(obsEnv.ai.speedTps, 42);
  assert.equal(obsEnv.ai.contextRisk, 'normal');
  assert.equal(obsEnv.ai.quotaRisk, 'normal');
  /* env 形状红线（IF-v1 §2.3）：载荷键只许 busy/mobile/panelOpen/ai（桥上的信封键 __raxTheme/dir/instance/type 先剥掉），
   * 不新增聊天内容／光标文本／账号／路径／密钥。 */
  for (const key of Object.keys(obsEnv).filter((k) => !['__raxTheme', 'dir', 'instance', 'type'].includes(k))) {
    assert.ok(['busy', 'mobile', 'panelOpen', 'ai'].includes(key), 'env 载荷键在白名单内：' + key);
  }

  /* 旧 SnowTale 仍收原 AI（基线绿钉；W1 后按 caps／legacy 授予同样成立） */
  const snowEnv = envOf('snowtale');
  assert.ok(snowEnv && snowEnv.ai, '无 caps 的 SnowTale ≥1.3.0 仍得 ai（旧契约不回退）');
  assert.equal(snowEnv.ai.speedTps, 42);

  /* FrostRink 只声明 diag：env 不带 ai（基线绿钉；W1 后按 caps 仍不带） */
  const frostEnv = envOf('frostrink');
  assert.ok(frostEnv, 'FrostRink 收到 env 帧');
  assert.equal(frostEnv.ai, undefined, 'FrostRink（只声明 diag）的 env 不带 ai');

  /* M05 基础钉 1：重复 ready 幂等——不改结果、不重复回放 env（IF-v1 §2.2） */
  const snowRec = trio.instanceOfTheme('snowtale', 'live');
  const envCountBefore = trio.envFrames(snowRec.instance).length;
  trio.pkgToMain({ __raxTheme: snowRec.nonce, dir: 'pkg', instance: snowRec.instance, type: 'ready', hostApi: 1, version: trio.meta.snowtale.version });
  assert.equal(trio.envFrames(snowRec.instance).length, envCountBefore, '重复 ready 不重放 env');

  /* M05 基础钉 2：乱序错误实例帧只计丢弃，不影响在册实例 */
  trio.pkgToMain({ __raxTheme: 'a'.repeat(32), dir: 'pkg', instance: 'f'.repeat(32), type: 'firstFrame', t: 1 });
  assert.ok(trio.drops().badEnvelope >= 1, '未知实例帧计入 badEnvelope');
  assert.equal(trio.status().instances.length, 3, '错误实例帧不动在册实例');

  /* 离散事件基线：success 只投授予实例、冷却内不重播（无重复庆祝） */
  assert.equal(trio.session.themeEvent('success'), true);
  assert.equal(trio.session.themeEvent('success'), false, '30s 冷却内第二个 success 被抑制');
  const snowEvents = trio.eventFrames(snowRec.instance);
  assert.equal(snowEvents.length, 1, 'SnowTale 恰收一次 success');
  assert.equal(snowEvents[0].kind, 'success');
  assert.ok(Number.isSafeInteger(snowEvents[0].seq) && snowEvents[0].seq >= 1, 'seq 单调安全整数');
  assert.equal(snowEvents[0].version, 1);
  trio.disposeSession();
});

test('旧包反证钉：无 caps 的旧契约包按版本门授予（基线既有行为，应绿）', async () => {
  const trio = createThreePackWorld();
  /* 旧形状桩包（真引导形态激活、自登记 message 监听）：obsidian@1.0.7 与 snowtale@1.5.10，均无 caps。 */
  const legacyObsidian = trio.emitTrial({ themeId: 'obsidian', operationId: 'op-legacy-obs', stub: true, stubVersion: '1.0.7' });
  const legacySnowtale = trio.emitTrial({ themeId: 'snowtale', operationId: 'op-legacy-snow', stub: true, stubVersion: '1.5.10' });
  await trio.pump(4);
  assert.equal(trio.readyFrames(legacyObsidian.instance).length, 1, '旧 obsidian 桩 ready（夹具可用）');
  assert.equal(trio.readyFrames(legacySnowtale.instance).length, 1, '旧 snowtale 桩 ready（夹具可用）');

  trio.session.workChanged(true);
  trio.flushMainTimers();
  trio.session.aiUpdate({ tps: 7, phase: 'thinking', contextPct: 95, quotaPct: 5 });
  trio.flushMainTimers();

  const obsEnv = trio.envFrames(legacyObsidian.instance).pop();
  assert.ok(obsEnv, '旧 obsidian 收到 env');
  assert.equal(obsEnv.ai, undefined, '无 caps 的 obsidian 1.0.7 不得 ai（基线行为；W1 后 legacy 规则不变）');
  const snowEnv = trio.envFrames(legacySnowtale.instance).pop();
  assert.ok(snowEnv, '旧 snowtale 收到 env');
  assert.ok(snowEnv.ai, '无 caps 的 snowtale ≥1.3.0 仍得 ai（基线行为）');
  assert.equal(snowEnv.ai.speedTps, 7);
  const dropsB = trio.drops();
  assert.equal(Object.values(dropsB).every((v) => v === 0), true, `反证钉零丢弃：${JSON.stringify(dropsB)}`);
  trio.disposeSession();
});
