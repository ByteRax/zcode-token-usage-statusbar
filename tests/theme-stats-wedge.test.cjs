"use strict";
/* 2.1 A06-01/A06-02 统计楔死回归（CP1 exp1 场景 A/B 转正）：
 * 场景 A：seq>1 批首投瞬时失败（io_error）后清空 → expired_source 必须触发队列重置
 *         （sequence 归零重 Pin），批次以新 generation 重新入账（旧实现 firstAttempt 门闩死）。
 * 场景 B：seq=1 批首投失败后清空 → client admission 必须在 expired 时删除重 Pin
 *         （旧实现已钉路径不删除，seq=1 永久楔死）。
 * 全链真实：zuThemeCreateClient＋zuThemeStatsQueue（vm 沙箱真分片）→ 真 createThemeStore
 * ＋真 theme-store-worker.py（python3 spawn）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-config.js"), "utf8"), ctx);
const contract = ctx.zuThemeConfigContract();
const core = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-client.js"), "utf8"), core);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-stats.js"), "utf8"), core);

function makeWorld() {
  let failNextAdd = false;
  const { createThemeStore } = require(path.join(ROOT, "src/theme-store.cjs"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s1-wedge-"));
  const store = createThemeStore({ root, contract });
  const wire = [];
  const client = core.zuThemeCreateClient({
    target: {}, contract, isAvailable: () => true,
    request(action, payload, done) {
      setImmediate(() => {
        (async () => {
          if (action === "theme-stats-get") { wire.push(["get"]); done(await store.stats()); }
          else if (action === "theme-stats-add") {
            wire.push(["add", payload.batch.seq, payload.batch.generation]);
            if (failNextAdd) { failNextAdd = false; done({ ok: false, error: "io_error" }); return; }
            done(await store.stats(payload.batch));
          }
          else if (action === "theme-stats-clear") done(await store.stats(null, true));
          else done({ ok: false, error: "invalid_request" });
        })();
      });
      return "req";
    },
  });
  client.start();
  let tickFn = null;
  const queue = core.zuThemeStatsQueue(client, require("node:crypto").webcrypto, null, {
    setTimeout(fn) { tickFn = fn; return 1; },
    clearTimeout() { tickFn = null; },
  });
  const tick = async (n = 1) => { for (let i = 0; i < n; i++) { const f = tickFn; tickFn = null; if (f) f(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); } };
  return { store, queue, wire, root, setFailNext: () => { failNextAdd = true; }, tick };
}

/* CV-78：等异步效果用带上限的轮询，不固定 sleep 后直接断言。
 * 驱动式：每轮 fire 一次心跳 tick（撞 sending 是空转）＋20ms 真实让出（python spawn 完成窗口）。 */
async function waitFor(fn, ms = 3000) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (fn()) return true;
    if (Date.now() > deadline) return fn();
    await new Promise((r) => setTimeout(r, 10));
  }
}
async function driveTicks(w, ms = 5000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    await w.tick(1);
    if (w.queue.unsaved() === false) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return w.queue.unsaved() === false;
}

test("A06-01 场景 B：seq=1 首投失败＋clear 后重 Pin 恢复入账（旧实现永久楔死）", async () => {
  const w = makeWorld();
  try {
    w.setFailNext();                       // get 成功钉 gen0，add 注入 io_error
    w.queue.record("snowmenBuilt");        // seq=1
    /* 等首次 add 已带钉死的 gen0 发出（保证钉 0 落地）——否则 get 跨越 clear 时会直接 Pin 到
     * 新 generation 一次入账（合法时序，但那样本用例就测不到 expired→重 Pin 路径）。 */
    assert.ok(await waitFor(() => w.wire.some((e) => e[0] === "add" && e[1] === 1 && e[2] === 0)), "首次 add 携带 gen0 已发出");
    const cleared = await w.store.stats(null, true);   // 另一窗口清空 → generation 1
    assert.equal(cleared.ok, true);
    assert.ok(await driveTicks(w), "管线恢复（旧实现 unsaved 永驻）");
    const view = await w.store.stats();
    assert.equal(view.total.snowmenBuilt, 1, "批次经重 Pin 以新 generation 入账（不再停 0）");
    const gets = w.wire.filter((entry) => entry[0] === "get").length;
    assert.ok(gets >= 2, `expired 后重新 get 准入（线序实测 ${gets} 次 get）`);
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test("A06-02 场景 A：seq>1 首投失败＋clear 后队列重置重新准入（旧实现 firstAttempt 门闩死）", async () => {
  const w = makeWorld();
  try {
    w.queue.record("snowmenBuilt");        // seq=1 正常入账
    assert.ok(await waitFor(() => w.queue.unsaved() === false), "seq=1 正常入账");
    w.setFailNext();                       // seq=2 首投 io_error
    w.queue.record("snowmenBuilt");
    assert.ok(await waitFor(() => w.queue.unsaved() === true), "首投失败后 unsaved");
    const cleared = await w.store.stats(null, true);
    assert.equal(cleared.ok, true);
    assert.ok(await driveTicks(w), "管线恢复");
    const view = await w.store.stats();
    assert.equal(view.total.snowmenBuilt, 1, "滞留批次经队列重置＋重新准入入账（旧实现永停 0）");
    assert.equal(w.queue.unsaved(), false, "管线恢复");
    const resets = w.wire.filter((entry) => entry[0] === "add" && entry[1] === 1 && entry[2] === 1).length;
    assert.ok(resets >= 1, `sequence 归零后以 generation 1 重新准入（实测 ${resets} 次）`);
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test("A06-03 有界读：小文件快路径精确、超限/截断文件走事务 fail-closed（读有界 65537B）", async () => {
  const { createThemeStore } = require(path.join(ROOT, "src/theme-store.cjs"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s1-bounded-"));
  try {
    const store = createThemeStore({ root, contract });
    const batch = { source: "a".repeat(32), seq: 1, delta: { landedFlakes: 3, snowmenBuilt: 0, cleansCompleted: 0 } };
    assert.equal((await store.stats(batch)).ok, true);
    // 正常小文件：快路径可证 no-op 仍精确（seq<=last，不双计）
    const dup = await store.stats(batch);
    assert.equal(dup.ok, true);
    assert.equal(dup.changed, false);
    // 截断/超限文件：fstat 门或截断解析拒绝快路径 → 事务路径 fail-closed（不虚构、不覆盖损坏文件）
    const statsFile = path.join(root, "theme-stats.json");
    const original = fs.readFileSync(statsFile, "utf8");
    fs.writeFileSync(statsFile, original + " ".repeat(200000) + original, "utf8");
    const over = await store.stats({ ...batch, seq: 2, delta: { landedFlakes: 1, snowmenBuilt: 0, cleansCompleted: 0 } });
    assert.equal(over.ok, false, "损坏文件拒绝写入（fail-closed）");
    const brokenView = await store.stats();
    assert.equal(brokenView.ok, false, "get 同样 fail-closed（损坏态不虚构视图）");
    // 修复文件后恢复
    fs.writeFileSync(statsFile, original, "utf8");
    const healed = await store.stats({ ...batch, seq: 2, delta: { landedFlakes: 1, snowmenBuilt: 0, cleansCompleted: 0 } });
    assert.equal(healed.ok, true, "文件修复后恢复正常");
    const view = await store.stats();
    assert.equal(view.total.landedFlakes, 4, "事务路径计数正确（3+1）");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("A09-01 config 有界读：超限配置 fail-closed、小配置快路径照常", async () => {
  const { createThemeStore } = require(path.join(ROOT, "src/theme-store.cjs"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s1-config-"));
  try {
    const store = createThemeStore({ root, contract });
    const got = await store.get();   // 无配置文件：默认值（ENOENT 分支）
    assert.equal(got.ok, true);
    const cfgFile = path.join(root, "theme-config.json");
    const doc = Object.assign(contract.defaults(), { revision: 1 });
    fs.writeFileSync(cfgFile, JSON.stringify(doc), "utf8");
    const ok = await store.get();
    assert.equal(ok.ok, true, "合法小配置读取正常（有界读不破坏快路径）");
    fs.writeFileSync(cfgFile, "x".repeat(200000), "utf8");   // 超限：fstat 门拒绝（不放大读）
    const over = await store.get();
    assert.equal(over.ok, false, "超限配置 fail-closed");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
