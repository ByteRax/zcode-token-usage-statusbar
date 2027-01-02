'use strict';
/* Theme Engine 2.1 · 同一代码候选的两种配置（08「统一证据裁决」：兼容配置 C 与全开配置 D 各留设置快照摘要）。
 *
 * C＝兼容配置（旧用户升级态）：三包启用，全部新键取 legacy 哨兵（weatherScene/buddyAutonomy/snowDetail=legacy、
 *   playlistMode=legacy＋scene=random＋14 槽空、palette2/lightFx=legacy），其余为各包 schema defaults。
 * D＝全开配置（新装默认＋扩展全开）：weatherScene=natural、buddyAutonomy=active、snowDetail=rich、
 *   playlistMode=weighted（14 槽全选）、palette2=obsidian21、lightFx=rainbow。
 * 两种配置下三真包都必须：全部 ready＋firstFrame、零 fault、Core 零丢弃、每包诊断行可读且 caps 齐全、
 * 设置原样送达包（mount 载荷 settings 与配置逐键相等）。配置摘要（sha256 前 16 位）随断言打印，供台账绑定。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createThreePackWorld } = require('./helpers/theme-three-pack.cjs');
const { createThemeTestClock } = require('./helpers/snowfx-test-clock.cjs');
const pack = require('./helpers/theme-pack-load.cjs');

const IDS = ['snowtale', 'frostrink', 'obsidian'];
const clone = (v) => JSON.parse(JSON.stringify(v));
const slot = (i, suffix) => 'pl' + String(i).padStart(2, '0') + suffix;

function buildConfig(kind) {
  const settings = {};
  for (const id of IDS) settings[id] = clone(pack.packSettingsSpecOf(id).defaults);
  if (kind === 'C') {
    Object.assign(settings.snowtale, { weatherScene: 'legacy', buddyAutonomy: 'legacy', snowDetail: 'legacy' });
    Object.assign(settings.frostrink, { playlistMode: 'legacy', scene: 'random' });
    for (let i = 0; i < 14; i++) { settings.frostrink[slot(i, 'Scene')] = -1; settings.frostrink[slot(i, 'W')] = 3; settings.frostrink[slot(i, 'D')] = '1'; }
    Object.assign(settings.obsidian, { palette2: 'legacy', lightFx: 'legacy', lightIntensity: 60, lightWidth: 1.5, lightSpeed: 1, lightSpread: 12, lightSaturation: 100 });
  } else {
    Object.assign(settings.snowtale, { weatherScene: 'natural', buddyAutonomy: 'active', snowDetail: 'rich' });
    settings.frostrink.playlistMode = 'weighted';
    for (let i = 0; i < 14; i++) { settings.frostrink[slot(i, 'Scene')] = i; settings.frostrink[slot(i, 'W')] = 3; settings.frostrink[slot(i, 'D')] = '1'; }
    Object.assign(settings.obsidian, { palette2: 'obsidian21', lightFx: 'rainbow', lightIntensity: 80, lightWidth: 2, lightSpeed: 1, lightSpread: 12, lightSaturation: 120 });
  }
  return { activeThemeIds: IDS.slice(), runtime: { quality: 'adaptive' }, settings };
}

for (const kind of ['C', 'D']) {
  test(`配置 ${kind}（${kind === 'C' ? '兼容' : '全开'}）：三真包全就绪、零 fault、设置逐键送达、诊断行齐全`, async () => {
    const cfg = buildConfig(kind);
    const digest = crypto.createHash('sha256').update(JSON.stringify(cfg)).digest('hex').slice(0, 16);
    const clock = createThemeTestClock();
    const trio = createThreePackWorld({ clock });
    try {
      await trio.mountLiveInOrder(IDS, { settings: cfg.settings });
      await trio.pump();
      await trio.waitAllReady();
      await trio.advance(5000); await trio.pump();   /* R2 时钟纪律：advance 严格 await（唯一推时入口，禁止并发拨钟） */
      const st = trio.status();
      assert.equal(st.instances.length, 3, '三实例在跑');
      assert.ok(st.instances.every((r) => r.state === 'ready'), '全部 ready：' + JSON.stringify(st.instances.map((r) => [r.themeId, r.state])));
      assert.equal(trio.pkgFrames('fault').length, 0, '零 fault');
      const d = trio.drops();
      assert.equal(d.badEnvelope + d.badPayload + d.postFailed + d.unknownType + d.linkDrops, 0, 'Core 零丢弃：' + JSON.stringify(d));
      for (const id of IDS) {
        const rec = trio.instanceOfTheme(id, 'live');
        const mounts = trio.hostFrames(rec.instance, 'mount');
        assert.equal(mounts.length, 1);
        assert.deepEqual(mounts[0].settings, cfg.settings[id], `${id} mount 载荷设置与配置逐键相等`);
        const caps = st.instances.find((r) => r.id === rec.instance).caps;
        assert.equal(caps.diag, true, `${id} 诊断能力已协商`);
        const row = trio.diagRow(rec.instance);
        assert.ok(row && row.themeId === id && row.mode === 'live', `${id} 诊断行可读`);
      }
      /* 版本＝统一抬升后的值（与 scripts/theme_pkg.py PACKAGES 一致，动态取） */
      assert.deepEqual(IDS.map((id) => pack.packEntryVersionOf(id)), ['1.6.0', '1.3.0', '1.1.0']);
      assert.deepEqual(IDS.map((id) => pack.packSchemaKeyOf(id)), ['snowtale.schema@1.2.0', 'frostrink.schema@1.1.0', 'obsidian.schema@1.1.0']);
      console.log(`[config ${kind}] digest=${digest} versions=${IDS.map((id) => id + '@' + pack.packEntryVersionOf(id)).join(',')}`);
    } finally { try { trio.disposeSession(); } catch (e) { } }
  });
}
