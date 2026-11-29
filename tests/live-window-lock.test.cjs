const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');
const { createLiveWindowLock } = require('./helpers/live-window-lock.cjs');

/* 连真机套件互斥锁的单元测试（.zcode/rules/tests.md §4）：用临时目录里的独立锁路径检验判定、接管与互斥，
 * 不碰两个几何套件在用的真实锁。独立审查先后指出过三个边界：陈旧锁删不掉时不能空转（且空转回归必须变红，
 * 不能挂死）；两个等待者同时判为陈旧时后到者不能误删别人刚建的新锁（接管必须先拿接管锁再重新判定）；
 * Windows 上 PID 复用频繁，崩溃遗留的锁不能因为 PID 被别的进程占用而被当成活锁。 */

function fixture(t, opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-lock-test-'));
  const lockPath = path.join(dir, 'live.lock');
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { } });
  const lock = createLiveWindowLock(lockPath, opts);
  return { dir, lockPath, takeoverPath: lock.TAKEOVER_PATH, lock, write: (content) => fs.writeFileSync(lockPath, String(content)) };
}

function deadPid() {
  const child = spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' });
  assert.ok(child.pid > 0, 'spawned a short-lived child to get a PID that is no longer alive');
  return child.pid;
}

function livePid(t) {
  const child = spawn(process.execPath, ['-e', 'setTimeout(function () {}, 4000)'], { stdio: 'ignore' });
  t.after(() => { try { child.kill(); } catch (e) { } });
  return child.pid;
}

function ageFile(file, ms) {
  const old = new Date(Date.now() - ms);
  fs.utimesSync(file, old, old);
}

test('acquire → run → release leaves no lock or takeover file behind', async (t) => {
  const f = fixture(t);
  const seen = await f.lock.withLiveWindowLock(async () => {
    assert.equal(fs.readFileSync(f.lockPath, 'utf8'), String(process.pid), 'lock file records the holder PID');
    return 42;
  });
  assert.equal(seen, 42);
  assert.equal(fs.existsSync(f.lockPath), false);
  assert.equal(fs.existsSync(f.takeoverPath), false);
});

test('a second caller waits for the first one to leave (mutual exclusion inside one process)', async (t) => {
  const f = fixture(t);
  const events = [];
  const first = f.lock.withLiveWindowLock(async () => { events.push('A-in'); await new Promise((r) => setTimeout(r, 250)); events.push('A-out'); });
  const second = f.lock.withLiveWindowLock(async () => { events.push('B-in'); });
  await Promise.all([first, second]);
  assert.deepEqual(events, ['A-in', 'A-out', 'B-in']);
});

test('the lock is released when the guarded function throws, and the error is not swallowed', async (t) => {
  const f = fixture(t);
  await assert.rejects(f.lock.withLiveWindowLock(async () => { throw new Error('boom'); }), /boom/);
  assert.equal(fs.existsSync(f.lockPath), false);
  assert.equal(await f.lock.withLiveWindowLock(async () => 'again'), 'again');
});

test('isStale: dead owner → stale; live owner with a fresh file → not stale; anything older than STALE_MS → stale', (t) => {
  const f = fixture(t);
  const stale = f.lock._internals.isStale;
  assert.equal(stale(), false, 'no lock file is not stale');
  f.write(process.pid);
  assert.equal(stale(), false, 'own live PID, fresh file');
  f.write(livePid(t));
  assert.equal(stale(), false, 'another live process, fresh file');
  f.write(deadPid());
  assert.equal(stale(), true, 'owner process is gone');
  f.write('');
  assert.equal(stale(), false, 'empty file written just now (holder has not recorded its PID yet)');
  ageFile(f.lockPath, f.lock.STALE_MS + 5000);
  assert.equal(stale(), true, 'empty file older than STALE_MS');
  f.write(livePid(t));
  ageFile(f.lockPath, f.lock.STALE_MS + 5000);                              /* writing resets mtime: age it afterwards */
  assert.equal(stale(), true, 'PID alive but the file stopped being refreshed long ago: the crashed holder\'s PID was reused');
});

test('the holder keeps the lock file fresh while it holds it, so a live holder is never judged stale by age', async (t) => {
  const f = fixture(t, { touchMs: 80 });
  await f.lock.withLiveWindowLock(async () => {
    const entered = Date.now();
    await new Promise((r) => setTimeout(r, 300));
    const lastTouch = fs.statSync(f.lockPath).mtimeMs - entered;
    assert.ok(lastTouch >= 150, `lock file mtime refreshed while held (last touch ${Math.round(lastTouch)}ms after entry)`);
    assert.equal(f.lock._internals.isStale(), false, 'live holder is not stale');
  });
  assert.equal(fs.existsSync(f.lockPath), false);
});

test('claimStale removes a stale lock under the takeover lock, and never touches a live one', (t) => {
  const f = fixture(t);
  f.write(deadPid());
  assert.equal(f.lock._internals.claimStale(), true);
  assert.equal(fs.existsSync(f.lockPath), false, 'stale lock removed');
  assert.equal(fs.existsSync(f.takeoverPath), false, 'takeover lock released');
  f.write(process.pid);                                                   /* a live lock held by someone else, seen from a waiter */
  assert.equal(f.lock._internals.claimStale(), true);
  assert.equal(fs.readFileSync(f.lockPath, 'utf8'), String(process.pid), 'live lock left untouched');
  assert.equal(fs.existsSync(f.takeoverPath), false);
});

test('claimStale declines while another waiter holds the takeover lock (no check-then-delete race)', (t) => {
  const f = fixture(t);
  f.write(deadPid());
  fs.writeFileSync(f.takeoverPath, String(process.pid));                  /* another waiter is mid-takeover */
  assert.equal(f.lock._internals.claimStale(), false, 'could not get the takeover lock → did nothing');
  assert.equal(fs.existsSync(f.lockPath), true, 'lock untouched by the second waiter');
  ageFile(f.takeoverPath, f.lock.TAKEOVER_STALE_MS + 5000);                /* that waiter crashed mid-takeover */
  assert.equal(f.lock._internals.claimStale(), true, 'stale takeover lock cleared, then took over');
  assert.equal(fs.existsSync(f.lockPath), false);
});

test('withLiveWindowLock takes over a lock left by a crashed holder promptly', async (t) => {
  const f = fixture(t);
  f.write(deadPid());
  const t0 = Date.now();
  assert.equal(await f.lock.withLiveWindowLock(async () => 'took over'), 'took over');
  assert.ok(Date.now() - t0 < 3000, 'takeover happened within a few polls, not after STALE_MS');
  assert.equal(fs.existsSync(f.lockPath), false);
});

test('a stale lock that cannot be unlinked yet does not spin: polling stays bounded, then it proceeds once the file can go', async (t) => {
  const f = fixture(t);
  f.write(deadPid());
  const realUnlink = fs.unlinkSync, realOpen = fs.openSync;
  let opens = 0, blocked = true;
  fs.unlinkSync = (p, ...rest) => {
    if (blocked && String(p) === f.lockPath) { const e = new Error('EBUSY'); e.code = 'EBUSY'; throw e; }   /* e.g. held open by another process */
    return realUnlink.call(fs, p, ...rest);
  };
  /* 空转会把事件循环占死、让下面的计时器永远触发不了，所以必须在同步循环内部把「挂死」变成红例：助手只吞
   * openSync 的 EEXIST，其余错误原样抛出（statSync 的异常会被 ageMs 吞掉，不能用它）。每一轮轮询调用 2 次
   * openSync（抢锁、抢接管锁），计数一越界就抛一个不带 code 的错误。 */
  fs.openSync = (...args) => {
    if (++opens > 500) throw new Error('spin detected: openSync called ' + opens + ' times while the lock could not be removed');
    return realOpen.apply(fs, args);
  };
  t.after(() => { fs.unlinkSync = realUnlink; fs.openSync = realOpen; });
  let early = null;
  const run = f.lock.withLiveWindowLock(async () => 'in').catch((e) => { early = e; return 'failed'; });
  await new Promise((r) => setTimeout(r, 350));
  const pollsWhileBlocked = opens / 2;
  blocked = false;
  assert.equal(await run, 'in', early ? 'waiter failed while blocked: ' + early.message : undefined);
  assert.ok(pollsWhileBlocked >= 2 && pollsWhileBlocked <= 12,
    `bounded polling while the stale lock could not be removed (polls: ${pollsWhileBlocked})`);
  assert.equal(fs.existsSync(f.lockPath), false);
});

test('a live holder that outlasts the wait budget makes the waiter reject with busy; the guarded function never runs', async (t) => {
  const f = fixture(t, { touchMs: 40, waitMs: 250 });
  let releaseFirst = null;
  const first = f.lock.withLiveWindowLock(() => new Promise((r) => { releaseFirst = r; }));
  await new Promise((r) => setTimeout(r, 100));                      /* 第一个调用者已持锁，并在持续刷新 */
  assert.equal(fs.readFileSync(f.lockPath, 'utf8'), String(process.pid));
  const t0 = Date.now();
  let ran = false;
  await assert.rejects(
    f.lock.withLiveWindowLock(async () => { ran = true; }),
    (err) => /live window lock busy/.test(err.message) && err.message.includes(f.lockPath) &&
      err.message.includes('holder pid ' + process.pid));
  assert.equal(ran, false, '超时后被保护的函数没有运行：等不到锁是红例，不是静默放行');
  assert.ok(Date.now() - t0 >= 200, `等满了预算才拒绝（${Date.now() - t0}ms）`);
  assert.equal(f.lock._internals.isStale(), false, '持有者一直活着并刷新：锁没有被当成陈旧接管');
  assert.equal(fs.readFileSync(f.lockPath, 'utf8'), String(process.pid), '活锁仍归第一个调用者');
  releaseFirst();
  await first;
  assert.equal(fs.existsSync(f.lockPath), false, '第一个调用者随后正常释放');
});

test('timeouts and thresholds: the wait budget is above the stale threshold so a leftover lock is always reclaimable', () => {
  const lock = createLiveWindowLock(path.join(os.tmpdir(), 'zusage-lock-threshold-check.lock'));
  assert.ok(lock.WAIT_MS > lock.STALE_MS, `WAIT_MS ${lock.WAIT_MS} > STALE_MS ${lock.STALE_MS}`);
  assert.ok(lock.TAKEOVER_STALE_MS < lock.STALE_MS);
  assert.ok(lock.TOUCH_MS > 0 && lock.TOUCH_MS < lock.STALE_MS, 'the holder refreshes the file well inside the stale threshold');
  assert.ok(lock.POLL_MS > 0);
});
