"use strict";
// 行情配置锁（specs/market-settings-panel.md §2.2）的共享用例契约。
// 主进程桥（inject-main.cjs）与行情扩展（extension-market.cjs）各持一份实现；两侧的测试文件各调用一次
// registerLockContract()，用同一组用例描述同一份行为——先有这份契约，再各侧实现。跨层用例再调用
// registerLostUpdateContract() 把两侧实现放到同一把锁上对撞。
//
//   const { registerLockContract, registerLostUpdateContract } = require("./market-config-lock-contract.cjs");
//   registerLockContract({ name: "主进程桥", withLock, tmp });
//   registerLostUpdateContract({ a: withLockA, b: withLockB, tmp });   // tmp: () => 空的临时目录
//
// withLock(dir, fn, opts) 的契约：
//   - 返回 Promise<{ok:true, value} | {ok:false, error:{code:"busy"}}>；取到锁后才调 fn（fn 可同步可异步），
//     fn 的返回值放在 value；fn 抛错或拒绝 → 原样抛出，且锁已放掉；
//   - opts = { waitMs = 2000, staleMs = 10000, retryMs = 25 }（用例里缩短，保证跑得快）；
//   - 锁文件 <dir>/market-config.json.lock：独占创建（wx），内容恰是本进程 pid 的十进制文本，用完即删；
//     mtime 早于「现在 − staleMs」视为残留，删掉后重试；不可重入；放锁只删自己创建的那一把
//     （持锁期间锁文件被别人换过就不动它）。

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const LOCK_NAME = "market-config.json.lock";
const lockPath = (dir) => path.join(dir, LOCK_NAME);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function registerLockContract({ name, withLock, tmp }) {
  test(`${name}：无锁时立即取到，持锁期间锁文件存在且写着 pid，用完即删`, { timeout: 10000 }, async () => {
    const dir = tmp();
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
    const r = await withLock(
      dir,
      () => {
        assert.strictEqual(fs.readFileSync(lockPath(dir), "utf8"), String(process.pid));
        return 7;
      },
      { waitMs: 1000 },
    );
    assert.deepStrictEqual(r, { ok: true, value: 7 });
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
  });

  test(`${name}：新鲜锁被占 → 等满 waitMs 才回 busy，不删对方的锁`, { timeout: 10000 }, async () => {
    const dir = tmp();
    fs.writeFileSync(lockPath(dir), "999999");
    const t0 = Date.now();
    const r = await withLock(dir, () => assert.fail("不该进 fn"), { waitMs: 150, retryMs: 20 });
    assert.deepStrictEqual(r, { ok: false, error: { code: "busy" } });
    assert.ok(Date.now() - t0 >= 120, "应等满 waitMs 再放弃");
    assert.strictEqual(fs.readFileSync(lockPath(dir), "utf8"), "999999");
  });

  test(`${name}：残留锁（mtime 超过 staleMs）→ 删掉后取锁成功`, { timeout: 10000 }, async () => {
    const dir = tmp();
    fs.writeFileSync(lockPath(dir), "1");
    const old = new Date(Date.now() - 5000);
    fs.utimesSync(lockPath(dir), old, old);
    const r = await withLock(dir, () => "done", { waitMs: 1000, staleMs: 1000 });
    assert.deepStrictEqual(r, { ok: true, value: "done" });
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
  });

  test(`${name}：等待期间对方放锁 → 等待方取到`, { timeout: 10000 }, async () => {
    const dir = tmp();
    fs.writeFileSync(lockPath(dir), "999999");
    setTimeout(() => {
      try {
        fs.unlinkSync(lockPath(dir));
      } catch (_) {
        /* 已被删就算了 */
      }
    }, 80);
    const r = await withLock(dir, () => "got", { waitMs: 3000, retryMs: 20 });
    assert.deepStrictEqual(r, { ok: true, value: "got" });
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
  });

  test(`${name}：不可重入——持锁跨越 await 期间再取锁回 busy，外层照常完成`, { timeout: 10000 }, async () => {
    const dir = tmp();
    const r = await withLock(
      dir,
      async () => {
        const inner = await withLock(dir, () => assert.fail("内层不该进 fn"), { waitMs: 120, retryMs: 20 });
        assert.deepStrictEqual(inner, { ok: false, error: { code: "busy" } });
        await sleep(60);
        return "outer";
      },
      { waitMs: 1000 },
    );
    assert.deepStrictEqual(r, { ok: true, value: "outer" });
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
  });

  test(`${name}：fn 抛错或拒绝 → 锁照样放掉、错误原样抛出，之后还能再取到`, { timeout: 10000 }, async () => {
    const dir = tmp();
    await assert.rejects(
      withLock(
        dir,
        () => {
          throw new Error("boom");
        },
        { waitMs: 1000 },
      ),
      /boom/,
    );
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
    await assert.rejects(
      withLock(
        dir,
        async () => {
          throw new Error("boom-async");
        },
        { waitMs: 1000 },
      ),
      /boom-async/,
    );
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
    assert.deepStrictEqual(await withLock(dir, () => 1, { waitMs: 1000 }), { ok: true, value: 1 });
  });

  test(`${name}：持锁期间锁文件被外部删掉 → 放锁不抛、结果照常`, { timeout: 10000 }, async () => {
    const dir = tmp();
    const r = await withLock(
      dir,
      () => {
        fs.unlinkSync(lockPath(dir));
        return "ok";
      },
      { waitMs: 1000 },
    );
    assert.deepStrictEqual(r, { ok: true, value: "ok" });
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
  });

  test(`${name}：放锁只删自己创建的那一把——持锁期间锁文件被别人换过，放锁后别人的锁还在`, { timeout: 10000 }, async () => {
    const dir = tmp();
    const r = await withLock(
      dir,
      () => {
        fs.unlinkSync(lockPath(dir));              // 自己的锁被别人按「残留」判定删掉
        fs.writeFileSync(lockPath(dir), "999999"); // 后继者接手
        return "done";
      },
      { waitMs: 1000 },
    );
    assert.deepStrictEqual(r, { ok: true, value: "done" });
    assert.strictEqual(fs.readFileSync(lockPath(dir), "utf8"), "999999", "别人的锁没被放锁动作误删");
  });

  test(`${name}：并发读改写 12 次，一次不丢`, { timeout: 20000 }, async () => {
    const dir = tmp();
    const counter = path.join(dir, "counter.txt");
    fs.writeFileSync(counter, "0");
    const one = () =>
      withLock(
        dir,
        async () => {
          const n = Number(fs.readFileSync(counter, "utf8"));
          await sleep(5);
          fs.writeFileSync(counter, String(n + 1));
        },
        { waitMs: 5000 },
      );
    const rs = await Promise.all(Array.from({ length: 12 }, one));
    assert.ok(rs.every((x) => x.ok), "等待窗口足够长，不应有 busy");
    assert.strictEqual(fs.readFileSync(counter, "utf8"), "12");
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
  });
}

function registerLostUpdateContract({ a, b, tmp }) {
  test("两侧锁互斥：A 持锁时 B 取不到（busy），A 照常完成", { timeout: 10000 }, async () => {
    const dir = tmp();
    const r = await a(
      dir,
      async () => {
        const rb = await b(dir, () => assert.fail("B 不该进 fn"), { waitMs: 150, retryMs: 20 });
        assert.deepStrictEqual(rb, { ok: false, error: { code: "busy" } });
        return "a";
      },
      { waitMs: 1000 },
    );
    assert.deepStrictEqual(r, { ok: true, value: "a" });
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
    // 反过来也一样：B 持锁时 A 取不到
    const r2 = await b(
      dir,
      async () => {
        const ra = await a(dir, () => assert.fail("A 不该进 fn"), { waitMs: 150, retryMs: 20 });
        assert.deepStrictEqual(ra, { ok: false, error: { code: "busy" } });
        return "b";
      },
      { waitMs: 1000 },
    );
    assert.deepStrictEqual(r2, { ok: true, value: "b" });
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
  });

  test("两侧并发读改写 16 次（各 8 次）一次不丢", { timeout: 20000 }, async () => {
    const dir = tmp();
    const counter = path.join(dir, "counter.txt");
    fs.writeFileSync(counter, "0");
    const via = (lock) => (i) =>
      lock(
        dir,
        async () => {
          const n = Number(fs.readFileSync(counter, "utf8"));
          await sleep(5 + i);
          fs.writeFileSync(counter, String(n + 1));
        },
        { waitMs: 5000 },
      );
    const [fa, fb] = [via(a), via(b)];
    const rs = await Promise.all(Array.from({ length: 16 }, (_, i) => (i % 2 ? fb(i) : fa(i))));
    assert.ok(rs.every((x) => x.ok), "等待窗口足够长，不应有 busy");
    assert.strictEqual(fs.readFileSync(counter, "utf8"), "16");
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
  });
}

module.exports = { registerLockContract, registerLostUpdateContract, LOCK_NAME };
