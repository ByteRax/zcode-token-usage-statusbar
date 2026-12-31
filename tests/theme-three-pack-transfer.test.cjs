'use strict';
/* 三真包 buddyTransfer 四步握手集成（W3-A02 r3，IF-v1.1 §B.2，A10 r2 N1 的真链回归钉）：
 * 真 FrostRink 的 penguins 场景（真 transferPoint 落点）自发 transferReady → 真 Core 仲裁发
 * transferOffer（source=frostrink）→ 真 SnowTale 物理（真 zuLinkBuddyTransferable 接单）回
 * transferAccepted → Core 发 transferPrepare（source=snowtale）→ 真 FrostRink 备隐形替身回
 * transferPrepared → Core 发 transferHide（source=frostrink）→ 真 SnowTale 隐藏企鹅回 transferHidden →
 * Core 双发 transferCommit（source=snowtale）／transferDone（source=frostrink）→ 握手完成。
 * 钉死的双层断裂（A10 r2 N1 运行时反例）：
 *   层 A——握手 report 在夹具同步路由下零间隔，≤4Hz 门若不分 kind 必吞 transferPrepared（Core
 *   drops.linkDrops>0、链停在 hide 步 2s 后 abort）；
 *   层 B——Core→包 hide/commit/done/abort 帧缺 source（或多 reason）被真包精确键集＋枚举校验整帧
 *   丢弃（snowtale linkDrops.shape>0／frostrink dropped 涨），双包都不做本地清理。
 * 中途 abort（超时自愈链，A10 r2 N1 的生产场景）：夹具吞掉 Core 收到的 transferHidden report——
 * 真企鹅已隐藏、替身已备，链卡在 hide 步 → Core 2000ms 步进超时双发 transferAbort（先接收方
 * source=snowtale、后源方 source=frostrink，内部因由 timeout 按勘误枚举映射 unsafe）→ 两包校验
 * 全过（丢弃账零增长）并执行本地清理（restoreTransfer／releaseStandIn），无 commit/done。
 * 观测面：Core 流量（type link/linkReport 全帧）、Core drops、双包 diag 行丢弃账（snowtale
 * linkDrops.shape／frostrink dropped）。交接内部状态（zuTransfer／standIn 可见性）是包内私有，
 * 归 A03／A05 各自的单测；本文件只钉「帧过双包真校验且全链完成」。
 * 时钟：createThemeTestClock 同轴喂包世界与 Core 会话；夹具 tests/helpers/theme-three-pack.cjs。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createThemeTestClock } = require('./helpers/snowfx-test-clock.cjs');
const { createThreePackWorld } = require('./helpers/theme-three-pack.cjs');

const XFER_KEYS = ['__raxTheme', 'dir', 'generation', 'instance', 'kind', 'seq', 'source', 'token', 'type', 'version'];
const XFER_ABORT_KEYS = XFER_KEYS.concat(['reason']).sort();

async function mountPair(trio) {
  /* W4（A05 播放列表）：spec.defaults 的新装默认是 playlistMode "weighted"（14 槽全选），会盖过固定 scene；
   * 这里显式回到 legacy 让 scene: 'penguins' 生效——交接接收方只在 penguins／delivery 场景有落点 */
  const frostSettings = Object.assign({}, trio.meta.frostrink.spec.defaults, { scene: 'penguins', playlistMode: 'legacy', idleSeconds: 10 });
  /* SnowTale 调成平静世界（只留 3 只企鹅、关雪球／雪人／铲车／雪橇）：接单资格（stroll/idle 且非攀爬／
   * 携带／避险）常态可用，吸收真包随机性；同时压低帧分配（长拨钟跑真包渲染会持续积堆）。 */
  const snowSettings = Object.assign({}, trio.meta.snowtale.spec.defaults, {
    blizzard: false, snowballs: false, snowmen: false, autoClear: false,
    sleigh: false, santa: false, sleighRelease: false,
    buddyPuppy: 0, buddyPenguin: 3, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0,
  });
  await trio.mountLiveInOrder(['snowtale', 'frostrink'], { settings: { frostrink: frostSettings, snowtale: snowSettings } });
  await trio.pump();
  await trio.waitUntil(() => ['snowtale', 'frostrink'].every((id) => {
    const r = trio.instanceOfTheme(id, 'live');
    return r && trio.readyFrames(r.instance).length >= 1 && trio.firstFrames(r.instance).length >= 1;
  }), { label: 'snowtale+frostrink ready+firstFrame' });
  return {
    snow: trio.instanceOfTheme('snowtale', 'live'),
    frost: trio.instanceOfTheme('frostrink', 'live'),
  };
}

const reports = (trio, kind) => trio.pkgFrames('linkReport').filter((f) => f.kind === kind);
const hostKind = (trio, id, kind) => trio.hostFrames(id, 'link').filter((f) => f.kind === kind);

/* 解冻重冻一个周期：closeTransfer 重置 transferReadySent，等下一个落点窗口重新武装 transferReady。
 * 长拨钟一律 500ms 分片、每片查 pred——第二波握手可能在分片内同步完成，2000ms 步进超时定时器
 * 不允许在 pred 捕获前先触发（abort 用例要停在 hide 步）。 */
async function thawRecycle(trio, pred) {
  const f = trio.instanceOfTheme('frostrink', 'live');
  trio.packWorldWindow.postMessage({ __raxTheme: f.nonce, dir: 'host', instance: f.instance, type: 'suspend', reason: 'cycle' });
  trio.packWorldWindow.postMessage({ __raxTheme: f.nonce, dir: 'host', instance: f.instance, type: 'resume', reason: 'cycle' });
  for (const ms of [11000, 6000]) {
    for (let done = 0; done < ms; done += 500) {
      if (pred && pred()) return;
      await trio.advance(500);
    }
  }
}

/* 闲置 10s（freezing）→ 5.5s 结冰（frozen）→ penguins 追逐／归队段出现落点 → 真 transferReady；
 * ready 后整条链同步路由一拍完成。真 SnowTale 无合格伙伴即拒收（闩住不重试）——拒收立刻解冻重冻
 * 等下一个窗口（真实包随机性由拨钟＋平静世界设置吸收）。总拨钟时长有硬上限（长拨钟跑真包渲染
 * 会持续积堆），平静世界设置下通常首个窗口即接单。 */
async function driveTo(trio, pred, { cycles = 3 } = {}) {
  let handled = 0;
  const chunk = async (ms) => { for (let done = 0; done < ms; done += 500) { if (pred()) return true; await trio.advance(500); } return pred(); };
  if (await chunk(11000)) return true;
  if (await chunk(6000)) return true;
  for (let c = 0; c < cycles; c++) {
    for (let t = 0; t < 45; t++) {
      if (pred()) return true;
      await trio.advance(1000);
      if (reports(trio, 'transferRejected').length > handled) { handled = reports(trio, 'transferRejected').length; await thawRecycle(trio, pred); if (pred()) return true; break; }
    }
    if (pred()) return true;
  }
  return pred();
}

test('真包四步握手全链完成：ready→offer→accepted→prepared→hide→hidden→commit+done；Core→包帧过双包真校验（丢弃账零增长）、零 abort', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  const { snow, frost } = await mountPair(trio);
  const snowDrops0 = trio.diagRow(snow.instance).linkDrops;
  const frostDropped0 = trio.diagRow(frost.instance).dropped;
  const done = await driveTo(trio, () => hostKind(trio, snow.instance, 'transferDone').length >= 1, { cycles: 6 });
  assert.ok(done, '真链四步握手完成（transferDone 发出）');

  /* 包→Core report：同一 token 四跳顺序完整；无合格伙伴的尝试按拒收闩住（≤6 次，不重试风暴） */
  const accepted = reports(trio, 'transferAccepted');
  assert.equal(accepted.length, 1, '真 SnowTale 恰接单一跳');
  const token = accepted[0].token;
  assert.match(token, /^[0-9a-f]{32}$/, 'token 32 位十六进制');
  assert.equal(accepted[0].species, 'penguin');
  const ready = reports(trio, 'transferReady');
  assert.ok(ready.length >= 1 && ready.every((f) => f.scene === 'penguins'), '真 transferReady 已发出（penguins 落点）');
  assert.ok(reports(trio, 'transferRejected').length <= 6, '拒收的尝试有界（每窗至多一次）');
  const prepared = reports(trio, 'transferPrepared');
  const hidden = reports(trio, 'transferHidden');
  assert.equal(prepared.length, 1, '真 FrostRink 恰备替身一跳');
  assert.equal(hidden.length, 1, '真 SnowTale 恰隐藏一跳');
  assert.equal(prepared[0].token, token);
  assert.equal(hidden[0].token, token);

  /* Core→包五帧（按成功 token 各恰一帧）：键集恰为信封 4＋version/generation/seq/source/kind/token
   * （offer 多 scene），source 取对端；全部过真包校验（丢弃账相对基线零增长） */
  const offer = hostKind(trio, snow.instance, 'transferOffer').filter((f) => f.token === token);
  const hide = hostKind(trio, snow.instance, 'transferHide').filter((f) => f.token === token);
  const doneF = hostKind(trio, snow.instance, 'transferDone').filter((f) => f.token === token);
  const prepare = hostKind(trio, frost.instance, 'transferPrepare').filter((f) => f.token === token);
  const commit = hostKind(trio, frost.instance, 'transferCommit').filter((f) => f.token === token);
  assert.equal(offer.length, 1);
  assert.equal(hide.length, 1, 'hide 恰一帧（层 A 修复：prepared 零间隔不被限速吞）');
  assert.equal(doneF.length, 1);
  assert.equal(prepare.length, 1);
  assert.equal(commit.length, 1, 'commit 恰一帧（层 B 修复：带 source 过 frostrink 真校验）');
  assert.deepEqual(Object.keys(offer[0]).sort(), XFER_KEYS.concat(['scene']).sort(), 'offer 恰 11 键');
  for (const [name, frame, src] of [['hide', hide[0], 'frostrink'], ['done', doneF[0], 'frostrink'], ['prepare', prepare[0], 'snowtale'], ['commit', commit[0], 'snowtale']]) {
    assert.deepEqual(Object.keys(frame).sort(), XFER_KEYS, name + ' 恰 10 键（信封 4＋version/generation/seq/source/kind/token）');
    assert.equal(frame.source, src, name + ' 的 source 取对端');
    assert.equal(frame.version, 1);
  }
  assert.equal(hostKind(trio, snow.instance, 'transferAbort').length + hostKind(trio, frost.instance, 'transferAbort').length, 0, '成功链路零 abort');
  assert.equal(trio.drops().linkDrops, 0, 'Core 零丢弃（层 A：握手 report 零间隔全放行）');
  const sd = trio.diagRow(snow.instance).linkDrops;
  assert.equal(sd.shape, 0, 'SnowTale 形状零丢弃（层 B：offer/hide/done 带对端 source 过真校验）');
  assert.equal(sd.stale, snowDrops0.stale, 'SnowTale stale 账相对基线不涨');
  assert.equal(sd.seq, snowDrops0.seq);
  /* frost 的 dropped（未知帧账）恰等于发给它自己的 rinkPhase 帧数（rinkReset 的 waiting 撤相广播
   * 不排除来源、真包 onLink 不收 rinkPhase——W2 既有行为）；transferPrepare/Commit 必须零贡献 */
  const rinkPhaseToFrost = hostKind(trio, frost.instance, 'rinkPhase').length;
  assert.equal(trio.diagRow(frost.instance).dropped, frostDropped0 + rinkPhaseToFrost, 'FrostRink 未知帧账只含撤相 waiting（prepare/commit 带对端 source 过真校验）');
  trio.disposeSession();
});

test('中途丢 report 的真超时自愈：吞掉 Core 的 transferHidden → hide 步卡住 → Core 步进超时双发 abort（先接收方后源方、source 取对端、reason 枚举内）→ 双包真校验零丢弃、无 commit/done', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  const { snow, frost } = await mountPair(trio);
  const snowDrops0 = trio.diagRow(snow.instance).linkDrops;
  const frostDropped0 = trio.diagRow(frost.instance).dropped;

  /* 吞掉 Core 收到的 SnowTale transferHidden report（只拦主世界这一跳；包世界照常处理——真企鹅已
   * 隐藏、替身已备）。同步路由下 hide 步的在途态只存在于 report 丢失之后：Core 的 2000ms 步进
   * 超时在同一个拨钟分片内触发双发 abort——这正是 A10 r2 N1 复现的「report 丢失→超时自愈」生产
   * 链，修后 abort 帧必须带对端 source＋枚举 reason 才能驱动双包本地清理（企鹅回平台／替身释放）。
   * 桥把每帧派发给两个世界，拦 Core 必须包主世界监听。 */
  const orig = trio.mainWorld.listeners.slice();
  const swallow = (data) => !!data && data.type === 'linkReport' && data.instance === snow.instance && data.kind === 'transferHidden';
  trio.mainWorld.listeners.splice(0, trio.mainWorld.listeners.length, ...orig.map((fn) => (ev) => { if (swallow(ev.data)) return; fn(ev); }));

  const armed = await driveTo(trio, () => hostKind(trio, snow.instance, 'transferHide').length >= 1, { cycles: 3 });
  assert.ok(armed, '链到达 hide 步（hidden report 被 Core 侧吞掉）');
  /* token 按「本笔链」配对（A10 复核 3 偶发红根因）：更早被拒收的尝试各留一笔 transferOffer
   * （Core 拒收路径只清状态、不发 abort——05-theme-session linkDispatch transferRejected 分支），
   * 按「第 0 个」取 offer 会配到旧 token。hide 帧是 pred 钉住的本笔链帧，以它为 token 锚，
   * 再经 accepted[0].token 与 abort 的 frame.token 把各跳配到同一 token（恰一断言全部保留）。 */
  const token = hostKind(trio, snow.instance, 'transferHide')[0].token;
  const accepted = reports(trio, 'transferAccepted');
  assert.equal(accepted.length, 1, '真 SnowTale 已接单（企鹅锁定并隐藏）');
  assert.equal(accepted[0].token, token, '接单帧与本笔链同 token');
  assert.equal(hostKind(trio, frost.instance, 'transferCommit').length, 0, 'report 丢失：永不 commit');
  assert.equal(trio.hostFrames(snow.instance, 'link').some((f) => f.kind === 'transferDone'), false, '永不 done');

  const ra = hostKind(trio, frost.instance, 'transferAbort');
  const sa = hostKind(trio, snow.instance, 'transferAbort');
  assert.equal(ra.length, 1, '接收方（FrostRink）收到 abort（先）→ 释放替身');
  assert.equal(sa.length, 1, '源方（SnowTale）收到 abort（后）→ 企鹅回平台');
  /* 顺序按全局到达序断言（两个实例各自的帧列表索引不能互比：weatherSummary 等其它 link 帧会改变各自下标） */
  const order = trio.trafficOrder();
  assert.ok(order.indexOf(order.find((t) => t.dir === 'host' && t.instance === frost.instance && t.type === 'link' && t.data.kind === 'transferAbort')) <
             order.indexOf(order.find((t) => t.dir === 'host' && t.instance === snow.instance && t.type === 'link' && t.data.kind === 'transferAbort')), 'abort 顺序：接收方在前');
  for (const [name, frame, src] of [['发给接收方', ra[0], 'snowtale'], ['发给源方', sa[0], 'frostrink']]) {
    assert.deepEqual(Object.keys(frame).sort(), XFER_ABORT_KEYS, name + ' 的 abort 恰 11 键（多 reason）');
    assert.equal(frame.source, src, name + ' 的 source 取对端（缺 source 被真包整帧丢弃＝N1 层 B）');
    assert.equal(frame.token, token);
    assert.equal(frame.reason, 'unsafe', '步进超时的内部因由按勘误枚举映射 unsafe 上线');
  }
  assert.equal(trio.drops().linkDrops, 0, 'Core 零丢弃');
  const sd = trio.diagRow(snow.instance).linkDrops;
  assert.equal(sd.shape, 0, 'abort 帧过 SnowTale 真校验（source＋枚举 reason）：形状零丢弃→restoreTransfer 已执行');
  assert.equal(sd.stale, snowDrops0.stale, 'SnowTale stale 账相对基线不涨');
  assert.equal(sd.seq, snowDrops0.seq);
  /* frost 的 dropped（未知帧账）恰等于发给它自己的 rinkPhase 帧数（rinkReset 的 waiting 撤相广播
   * 不排除来源、真包 onLink 不收 rinkPhase——W2 既有行为）；transferPrepare/Abort 必须零贡献 */
  const rinkPhaseToFrost = hostKind(trio, frost.instance, 'rinkPhase').length;
  assert.equal(trio.diagRow(frost.instance).dropped, frostDropped0 + rinkPhaseToFrost, 'FrostRink 未知帧账只含撤相 waiting（abort 帧带对端 source 过真校验→releaseStandIn 已执行）');
  trio.disposeSession();
});
