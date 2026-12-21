const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const adapter = require('./helpers/qm11-r2-probe-adapter.cjs');

/* RaxBox Quota Monitor 1.1 R2——工作包 probe.cjs 的黑盒断言，由真实生产适配器（tests/helpers/qm11-r2-probe-adapter.cjs：
 * 整份 overlay.js 进 VM 的 quota-chip-harness ＋ 真实 quota-client.cjs 配假 fetch）驱动。
 * 设 ZU_QM11_R2=<包目录> 时读包内 vectors.json 并直接调用包内 probe.cjs 的 run(adapter)；未设时用下面的逐字副本与
 * 文件内逐条等价的镜像断言。适配器只做观察映射——模拟的只有网络、凭据、时间，不等于真机验收。
 * 设 ZU_QM11_R2_PROBE_OUT=<路径> 时把观察结果落盘（证据）。 */

const PKG = process.env.ZU_QM11_R2 ? path.resolve(process.env.ZU_QM11_R2) : '';
const VECTORS = PKG ? JSON.parse(fs.readFileSync(path.join(PKG, 'vectors.json'), 'utf8')) : {
  pin: { initial: Array.from({ length: 16 }, (_, i) => 'vendor:' + i), attempt: 'vendor:16', remove: 'vendor:4', current: 'different' },
  key: [{ remaining: 8, currency: 'USD' }, { remaining: 0, currency: 'USD' }, { remaining: 0, currency: 'CNY' }],
  balance: [null, { amount: 0, currency: 'USD' }, { amount: 0, currency: 'CNY' }],
  team: { provider: 'account:bigmodel-team-coding-plan', personal: 'bigmodel', team: 'bigmodel-team', sentinel: 98765, teamEntry: null },
  race: ['request:A', 'switch:B', 'success:B', 'failure:A', 'success:A'],
  geometry: [360, 480, 639, 640, 641, 800, 1100],
};

/* 镜像断言：与包内 probe.cjs 的 run() 逐条等价（未设包目录时用；设了也跑一遍，防包脚本与镜像漂移） */
function mirrorProbe(v, o) {
  const { initial, attempt, remove, current } = v.pin;
  for (const key of ['checked', 'persisted', 'subscribed', 'otherWindow', 'reloaded']) {
    assert.deepEqual([...o.rejected[key]].sort(), [...initial].sort(), key);
  }
  assert.deepEqual(o.rejected.persisted, initial);
  assert.deepEqual(o.mixed, [...initial]);   // pinned-only：当前项不上面
  assert.deepEqual(o.afterReplace, [...initial.filter(id => id !== remove), attempt]);
  for (const key of ['keyText', 'balanceText']) {
    assert.equal(o[key].length, 3);
    assert.ok(o[key].every(x => typeof x === 'string'));
    assert.equal(new Set(o[key]).size, 3, key + ': ' + o[key].join(' | '));
  }
  assert.equal(o.sameCheckboxNode, true);
  assert.equal(o.reorderExtraRequests, 0);
  for (const key of ['bar', 'group', 'toolbar', 'float']) {
    const t = o.team[key];
    assert.equal(t.id, v.team.team, key);
    assert.equal(t.personalEntryUsed, false, key);
    assert.equal(t.personalActionEnabled, false, key);
    assert.doesNotMatch(JSON.stringify(t), /98765/, key);
  }
  assert.equal(o.finalAccount, 'B');
  assert.equal(o.staleWrites, 0);
}

test('R2 probe: production observations satisfy the package probe — pin rejection, mixed list, replace, three-frame amounts, team isolation, race end state', async () => {
  const o = await adapter(structuredClone(VECTORS));
  if (process.env.ZU_QM11_R2_PROBE_OUT) {
    fs.mkdirSync(path.dirname(process.env.ZU_QM11_R2_PROBE_OUT), { recursive: true });
    fs.writeFileSync(process.env.ZU_QM11_R2_PROBE_OUT, JSON.stringify(o, null, 1));
  }
  mirrorProbe(VECTORS, o);
  /* 竞态的过程态（包内 probe.cjs 只断言末态与零错误写入）：success:B 落地后来源是 B；晚到的 failure:A 落地后仍是 B——
     去掉 settleError 的代际守卫时，晚到失败会把来源改成 network_error（余额对象还留着，只盯余额数值发现不了） */
  assert.equal(o.afterSuccessB, 'B', 'after success:B the source shows account B');
  assert.equal(o.afterFailure, 'B', 'a late failure from the old account does not move the source off B');
  if (PKG) await require(path.join(PKG, 'probe.cjs'))(adapter);   // 包内 run(adapter)：再用包内 vectors 驱动一遍
});
