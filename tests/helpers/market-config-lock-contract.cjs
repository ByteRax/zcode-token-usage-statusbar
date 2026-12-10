"use strict";
// 行情配置锁的共享用例契约。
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
//   - opts = { waitMs = 2000, staleMs = 10000, retryMs = 25, leaseMs = 60000 }（用例里缩短，保证跑得快）；
//   - 锁文件 <dir>/market-v4-config.json.lock（V4 独立命名空间，契约 B）：独占创建（wx），内容恰是 JSON {"pid","token","createdAt"}
//     （ADR D25：token 是 ≥8 字节随机 hex，createdAt 是取锁时刻毫秒数），用完即删；
//     残留回收（ADR D25，取代「mtime 超 staleMs 即删」）：mtime 超过 staleMs **且**
//     （锁内 pid 已死——ESRCH 算死、EPERM 算活；**或** 租约超 leaseMs——有 createdAt 按它算，否则退回
//     mtime 年龄）才删掉重试；pid 活且租约未超 → 继续等（慢事务不被活持有者抢）；删除前仍双 stat 核 inode；
//     释放只删自己的锁：读回锁内容，token 与自己一致才 unlink（不一致 = 锁已被别人持有，不删）；
//     旧格式（纯 pid 十进制文本）锁按 pid 判死活、按 mtime 年龄算租约，保持可回收；不可重入。

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const LOCK_NAME = "market-v4-config.json.lock";
const CONFIG_NAME = "market-v4-config.json";
const lockPath = (dir) => path.join(dir, LOCK_NAME);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cp = require("node:child_process");

/* 必死进程的 pid（跑完即退）：判「pid 已死」的用例共用一个，整个进程生命周期只 spawn 一次。 */
let deadPidPromise = null;
function deadPid() {
  if (!deadPidPromise) {
    deadPidPromise = new Promise((resolve, reject) => {
      const child = cp.spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
      child.on("close", () => resolve(child.pid));
      child.on("error", reject);
    });
  }
  return deadPidPromise;
}

/* 「恒存在但普通用户无权向它发信号」的进程（判「pid 活、EPERM 算活」的用例用）：POSIX 是 pid 1；Windows 上
 * pid 1 不存在（ESRCH，会被判成死持有者），等价物是 System 进程 pid 4（OpenProcess 被拒 → EPERM）——
 * 与 inject-market-settings.test.cjs 的 statusAlive 用例同款取值。 */
const PROTECTED_PID = process.platform === "win32" ? 4 : 1;

/* 伪造一把外部锁：JSON {pid, token, createdAt} + 可选回拨 mtime/createdAt。 */
async function forgeLock(dir, { pid, token, ageMs, createdAgoMs } = {}) {
  const now = Date.now();
  const createdAt = now - (createdAgoMs === undefined ? (ageMs || 0) : createdAgoMs);
  fs.writeFileSync(lockPath(dir), JSON.stringify({
    pid: pid === undefined ? process.pid : pid,
    token: token || "f".repeat(16),
    createdAt,
  }));
  if (ageMs) {
    const old = new Date(now - ageMs);
    fs.utimesSync(lockPath(dir), old, old);
  }
}

function registerLockContract({ name, withLock, tmp }) {
  test(`${name}：无锁时立即取到，持锁期间锁文件存在且写着 JSON {pid,token,createdAt}（token ≥8 字节 hex），用完即删`, { timeout: 10000 }, async () => {
    const dir = tmp();
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
    const r = await withLock(
      dir,
      () => {
        const raw = JSON.parse(fs.readFileSync(lockPath(dir), "utf8"));
        assert.strictEqual(raw.pid, process.pid, "内容带本进程 pid");
        assert.strictEqual(typeof raw.createdAt, "number", "内容带取锁时刻");
        assert.match(raw.token, /^[0-9a-f]{16,}$/, "token 是 ≥8 字节随机 hex");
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

  test(`${name}：残留锁（mtime 超过 staleMs 且锁内 pid 已死）→ 删掉后取锁成功`, { timeout: 10000 }, async () => {
    const dir = tmp();
    await forgeLock(dir, { pid: await deadPid(), ageMs: 5000 });
    const r = await withLock(dir, () => "done", { waitMs: 1000, staleMs: 1000 });
    assert.deepStrictEqual(r, { ok: true, value: "done" });
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
  });

  test(`${name}：旧格式残留锁（纯 pid 文本、pid 已死、mtime 超时）→ 仍可回收（升级兼容）`, { timeout: 10000 }, async () => {
    const dir = tmp();
    fs.writeFileSync(lockPath(dir), String(await deadPid()));
    const old = new Date(Date.now() - 5000);
    fs.utimesSync(lockPath(dir), old, old);
    const r = await withLock(dir, () => "done", { waitMs: 1000, staleMs: 1000 });
    assert.deepStrictEqual(r, { ok: true, value: "done" });
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
  });

  test(`${name}：pid 活（EPERM 算活）且租约未超：mtime 超过 staleMs 也不回收 → busy，慢事务 60 秒内不被活进程抢`, { timeout: 10000 }, async () => {
    const dir = tmp();
    // 前提自检：这个 pid 在本机必须判「活」（信号 0 成功或 EPERM）；被判死的话本条测的就不是「活持有者」，
    // 红在前提上而不是红在实现上，报错能直接区分两者
    let probeErr = null;
    try { process.kill(PROTECTED_PID, 0); } catch (e) { probeErr = e && e.code; }
    assert.notEqual(probeErr, "ESRCH", `受保护 pid ${PROTECTED_PID} 在本机被判死，用例前提不成立`);
    await forgeLock(dir, { pid: PROTECTED_PID, ageMs: 5000, createdAgoMs: 3000 });   // mtime 5s 前、createdAt 3s 前：双 stat 已超 stale，但持有者活着、租约远未到
    const r = await withLock(dir, () => assert.fail("不该进 fn"), { waitMs: 150, retryMs: 20, staleMs: 1000 });
    assert.deepStrictEqual(r, { ok: false, error: { code: "busy" } });
    const raw = JSON.parse(fs.readFileSync(lockPath(dir), "utf8"));
    assert.strictEqual(raw.token, "f".repeat(16), "活持有者的锁没有被回收");
  });

  test(`${name}：pid 活但租约超上限（createdAt 距今超 60 秒）→ 回收成功`, { timeout: 10000 }, async () => {
    const dir = tmp();
    await forgeLock(dir, { pid: process.pid, ageMs: 61000, createdAgoMs: 61000 });
    const r = await withLock(dir, () => "done", { waitMs: 1000, staleMs: 1000 });
    assert.deepStrictEqual(r, { ok: true, value: "done" });
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
  });

  test(`${name}：伪造死 pid + 超 10s 残留锁 → 回收成功（与上一条合看：死活判定按 kill 语义）`, { timeout: 10000 }, async () => {
    const dir = tmp();
    await forgeLock(dir, { pid: await deadPid(), ageMs: 11000, createdAgoMs: 11000 });
    const r = await withLock(dir, () => "done", { waitMs: 1000, staleMs: 10000 });
    assert.deepStrictEqual(r, { ok: true, value: "done" });
    assert.strictEqual(fs.existsSync(lockPath(dir)), false);
  });

  test(`${name}：释放只删自己的锁——持锁期间锁文件内容被换成外来 token（同 inode），放锁后外来锁还在`, { timeout: 10000 }, async () => {
    const dir = tmp();
    const r = await withLock(
      dir,
      () => {
        const mine = JSON.parse(fs.readFileSync(lockPath(dir), "utf8"));
        fs.writeFileSync(lockPath(dir), JSON.stringify({ pid: process.pid, token: "a".repeat(16), createdAt: mine.createdAt + 1 }));
        return "done";
      },
      { waitMs: 1000 },
    );
    assert.deepStrictEqual(r, { ok: true, value: "done" });
    const raw = JSON.parse(fs.readFileSync(lockPath(dir), "utf8"));
    assert.strictEqual(raw.token, "a".repeat(16), "外来 token 的锁没有被放锁动作误删");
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

/* revision 递增契约（ADR D25 / 设置面板分册 §2.2）：两侧实现在同一把锁上对同一份 market_watchlist.revision
 * 做并发「读 → +1 → 原子写」，一次不丢、终值 = 总次数——revision 的递增纪律与锁互斥由两侧共同保证。
 * V4：文件 market-v4-config.json（schema raxbox.market.config/4），自选 revision 语义不变。 */
function registerRevisionContract({ a, b, tmp }) {
  test("两侧锁下并发 revision+1（各 6 次）：计数一次不丢、终值 12", { timeout: 20000 }, async () => {
    const dir = tmp();
    const cfg = path.join(dir, CONFIG_NAME);
    const bump = async () => {
      let rev = 0;
      try { rev = JSON.parse(fs.readFileSync(cfg, "utf8")).market_watchlist.revision; } catch { /* 首次：0 */ }
      if (!Number.isInteger(rev) || rev < 0) rev = 0;
      await sleep(3);
      const tmpPath = cfg + ".tmp." + Math.random().toString(36).slice(2);
      fs.writeFileSync(tmpPath, JSON.stringify({ schema: "raxbox.market.config/4", version: 4, market_watchlist: { revision: rev + 1 } }));
      fs.renameSync(tmpPath, cfg);
      return rev + 1;
    };
    const via = (lock) => () => lock(dir, bump, { waitMs: 5000 });
    const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? via(b)() : via(a)())));
    assert.ok(rs.every((x) => x.ok), "等待窗口足够长，不应有 busy");
    assert.strictEqual(JSON.parse(fs.readFileSync(cfg, "utf8")).market_watchlist.revision, 12);
  });
}

/* 锁写失败清场契约（与主进程桥 inject-main.cjs zuMarketAcquireLock 的 catch-unlink 同语义）：
 * 锁文件已 wx 独占建出、写内容失败（ENOSPC 等）→ 撤掉自己刚建出的这把再原样抛出。
 * 不撤的后果：0 字节空锁读不出 pid 与租约，残留要等满 leaseMs（60 秒）才能回收，期间所有写入方全 busy。
 * provoke(dir) 由各侧用自己的 fs 注入实现（扩展侧换 fs 模块重载挂载、桥侧换沙箱 fs），必须以
 * 「写锁内容失败」的原错误拒绝；withLock 传各侧**未注入**的正常实现（验证失败清场后立即可重新取锁）。 */
function registerLockWriteFailureContract({ name, withLock, provoke, tmp }) {
  test(`${name}：锁文件建出但写内容失败 → 撤掉自己这把、错误原样抛出、0 字节空锁不残留、随后立即可取`, { timeout: 10000 }, async () => {
    const dir = tmp();
    await assert.rejects(provoke(dir), /ENOSPC/);
    assert.strictEqual(fs.existsSync(lockPath(dir)), false, "写锁内容失败后空锁不残留");
    assert.deepStrictEqual(await withLock(dir, () => "ok", { waitMs: 1000 }), { ok: true, value: "ok" },
      "失败清场后立即可重新取锁（不必等残留回收）");
  });
}

/* revision 只增不清（ADR D25 写入方纪律）：预置 revision=5 的自选后，两个写入方并发做「整键替换写」
 * （不带 revision——写入方在锁内读当前值 +1 落盘，页面/对端不传 revision），16 次一次不丢：
 * 终值 21（5+16）、内容仍在——整键替换既不把 revision 清零、也不把客户端值写回。
 * 与 registerRevisionContract 的差别：那份锁「+1 递增本身」的互斥，这份锁「整键替换写面不清零」。 */
function registerRevisionOnlyIncrementsContract({ a, b, tmp }) {
  test("revision 只增不清：预置 5，两侧并发整键替换写（写入方读改写 +1）各 8 次 → 终值 21、items 保留", { timeout: 20000 }, async () => {
    const dir = tmp();
    const cfg = path.join(dir, CONFIG_NAME);
    const seed = { schema: "raxbox.market.config/4", version: 4,
      market_watchlist: { version: 4, items: ["commodity:spot:XAUUSD"], highFreq: [], groups: [], memberships: {}, revision: 5 } };
    fs.writeFileSync(cfg, JSON.stringify(seed));
    const bump = async () => {
      let rev = 0;
      try { rev = JSON.parse(fs.readFileSync(cfg, "utf8")).market_watchlist.revision; } catch { /* 首次：0 */ }
      if (!Number.isInteger(rev) || rev < 0) rev = 0;
      await sleep(3);
      const tmpPath = cfg + ".tmp." + Math.random().toString(36).slice(2);
      fs.writeFileSync(tmpPath, JSON.stringify({
        schema: "raxbox.market.config/4", version: 4, market_enabled: true,
        market_watchlist: { version: 4, items: ["commodity:spot:XAUUSD"], highFreq: [], groups: [], memberships: {}, revision: rev + 1 },
      }));
      fs.renameSync(tmpPath, cfg);
      return rev + 1;
    };
    const via = (lock) => () => lock(dir, bump, { waitMs: 5000 });
    const rs = await Promise.all(Array.from({ length: 16 }, (_, i) => (i % 2 ? via(b)() : via(a)())));
    assert.ok(rs.every((x) => x.ok), "等待窗口足够长，不应有 busy");
    const final = JSON.parse(fs.readFileSync(cfg, "utf8")).market_watchlist;
    assert.strictEqual(final.revision, 21, "整键替换写 16 次：revision 只增不清（5+16）");
    assert.deepEqual(final.items, ["commodity:spot:XAUUSD"], "自选内容保留");
    assert.strictEqual(fs.existsSync(path.join(dir, LOCK_NAME)), false);
  });
}

module.exports = { registerLockContract, registerLostUpdateContract, registerRevisionContract,
  registerRevisionOnlyIncrementsContract, registerLockWriteFailureContract, LOCK_NAME, CONFIG_NAME };
