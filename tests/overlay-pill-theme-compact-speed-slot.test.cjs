const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  skipReason,
  overlay,
  turnStats,
  delay,
  getJson,
  startBrowser,
  fixtureHtml,
  payload,
  reset,
  liveProbeBoot,
  liveGeo,
  choose,
  themes,
  compareSurface,
  ZU_SLOT_PX,
  ZU_SPEED_GAP_PX,
  speedSlotProbe,
  tsbGeo,
  tsbFaceProbe,
} = require('./helpers/pill-theme-fixture.cjs');
const { createCompactChipChain, sharedBrowser } = require('./helpers/pill-theme-compact-chain.cjs');

test('speed slot in the compact toolbar chip through the live data chain (isolated fixture)', { skip: skipReason, timeout: 180000 }, async t => {
  const b = await startBrowser(t);
  const { hostToolbar, hostCss, gitState, noQuota, H, T, TOOL, push, geo, face, settle, setup, bind, runChain, assertStableSlot } = createCompactChipChain(b);

  /* 宽裕 161.2 / 中等 126.1 / 紧张 85.8px（chip 字号 13px，v469 起是各档上限）：空位决定档位；挂载当拍就选对档，
   * chip 先让位，宿主按钮不被压缩 */
  for (const [name, room, tier] of [['wide tier', 275, 'wide'], ['mid tier', 140, 'mid'], ['tight tier', 100, 'tight'], ['narrower than the tight tier', 20, 'tight']]) {
    await t.test(`${name}: content-sized chip under the ${tier} cap through 思考 → 生成 → 正在读取 → 读取 → 生成 → 完成; left neighbour and host controls stay put`, async () => {
      await setup(room);
      const g0 = await geo();
      assert.equal(g0.tier, tier, `${name}: tier chosen at mount (room ${g0.room}px)`);
      const g = await runChain();
      assertStableSlot(g, name, tier);
      if (tier !== 'tight' || room >= 85.8) {
        assert.equal(g0.hostCompact, false, `${name}: host controls not compacted at mount`);
        assert.equal(g.final.everCompact, false, `${name}: host compaction never observed from remount to the end`);
      }
    });
  }

});
