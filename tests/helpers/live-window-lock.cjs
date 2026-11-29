/* 连真机 CDP 的测试套件互斥锁（.zcode/rules/tests.md §4）。
 *
 * `overlay-git-geometry` 与 `overlay-quota-geometry` 发现 9229 在听就会连运行中的 ZCode，并对同一个页面做视口
 * 仿真（Emulation.setDeviceMetricsOverride）。node --test 按文件并行，两个进程并行时互相改写视口，各自量到
 * 对方的中间状态（2026-11-29 实证：单跑与 --test-concurrency=1 全过；两种顺序并行都必败）。
 *
 * 锁文件放系统临时目录：独占创建（wx）即持锁，文件里记持有者 PID；持有者在 finally 与进程退出时删除，持锁期间
 * 每 TOUCH_MS 刷新一次文件 mtime。等锁的每条路径都落到超时判定与休眠，绝不空转；等锁超时直接抛错（带持有者 PID
 * 与锁路径），不静默跳过——假绿比红更糟。
 *
 * 陈旧判定（持有者崩溃遗留）：① 持有者进程已不存在；② 文件年龄超过 STALE_MS——活着的持有者会定期刷新 mtime，
 * 所以「PID 还活着但文件早就不再刷新」只可能是崩溃后 PID 被别的进程复用（Windows 上很频繁），不能当成活锁干等。
 * 接管必须先拿到「接管锁」（锁文件路径 + '.takeover'，同样独占创建）：拿到后重新判一次陈旧再删，拿不到就回去等
 * ——两个等待者同时判为陈旧时，只有一个能动锁文件，后到者不会删掉别人刚建的新锁。接管锁只在几毫秒的窗口内
 * 持有，持有者若恰在此刻崩溃，按 mtime 超过 TAKEOVER_STALE_MS 由后来者清掉。
 *
 * 只串行化连真机的套件，其余 VM 测试照常并行。新增「连真机并改视口 / 派发输入」的套件必须复用默认实例。
 * 已接受的取舍：持有者进程被挂起超过 STALE_MS（机器睡眠、断点）或系统时钟前跳时，锁会被后来者按年龄接管，出现
 * 双方同时持锁——后果是可见的几何断言失败，不是假通过；这类场景本就不该出现在一次测试运行里。
 * `createLiveWindowLock(lockPath, { touchMs, waitMs })` 供单元测试用独立路径检验判定、接管与等锁超时，
 * 不碰真实套件在用的锁。 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_LOCK_PATH = path.join(os.tmpdir(), 'zusage-live-window.lock');
const STALE_MS = 60000;            /* 文件年龄阈值：远大于单个几何套件的几秒耗时；活着的持有者靠定期刷新留在阈值内 */
const WAIT_MS = 600000;           /* 等锁上限：只是最后防线——遗留锁最迟在 STALE_MS 内可被接管，活着的持有者靠刷新 mtime 表明还在用；
                                      * 另一套真机套件在高负载下单个用例就能跑两分多钟（2026-11-29 实测 143 秒），上限太短会让排队的一方反被判失败 */
const TAKEOVER_STALE_MS = 10000;   /* 接管锁的正常持有时间只有几毫秒 */
const TOUCH_MS = STALE_MS / 3;     /* 持锁期间刷新锁文件 mtime 的周期 */
const POLL_MS = 100;

function createLiveWindowLock(lockPath, opts) {
  const takeoverPath = lockPath + '.takeover';
  const touchMs = opts && opts.touchMs > 0 ? opts.touchMs : TOUCH_MS;
  const waitMs = opts && opts.waitMs > 0 ? opts.waitMs : WAIT_MS;

  function readOwner(file) {
    try {
      const pid = parseInt(fs.readFileSync(file, 'utf8').trim(), 10);
      return Number.isInteger(pid) && pid > 0 ? pid : null;
    } catch (e) {
      return null;
    }
  }

  function pidAlive(pid) {
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }   /* EPERM = 存在但无权发信号 */
  }

  function ageMs(file) {
    try { return Date.now() - fs.statSync(file).mtimeMs; } catch (e) { return 0; }
  }

  function touch() {
    try { const now = new Date(); fs.utimesSync(lockPath, now, now); } catch (e) { }
  }

  /* 陈旧：持有者进程已不在；或文件年龄超过 STALE_MS（含「读不出 PID」（持有者写入 PID 前崩溃）与「PID 被复用」） */
  function isStale() {
    const owner = readOwner(lockPath);
    if (owner !== null && !pidAlive(owner)) return true;
    return ageMs(lockPath) > STALE_MS;
  }

  function tryAcquire() {
    let fd;
    try {
      fd = fs.openSync(lockPath, 'wx');
    } catch (e) {
      if (e.code === 'EEXIST') return false;
      throw e;
    }
    try { fs.writeSync(fd, String(process.pid)); } finally { fs.closeSync(fd); }
    return true;
  }

  function release() {
    if (readOwner(lockPath) === process.pid) { try { fs.unlinkSync(lockPath); } catch (e) { } }
  }

  function withTakeoverLock(fn) {
    if (ageMs(takeoverPath) > TAKEOVER_STALE_MS) { try { fs.unlinkSync(takeoverPath); } catch (e) { } }
    let fd;
    try {
      fd = fs.openSync(takeoverPath, 'wx');
    } catch (e) {
      if (e.code === 'EEXIST') return false;   /* 别的等待者正在接管：回去等 */
      throw e;
    }
    try {
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      fd = undefined;
      fn();
      return true;
    } finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch (e) { } }
      try { fs.unlinkSync(takeoverPath); } catch (e) { }
    }
  }

  /* 接管陈旧锁：在接管锁内重新判定后再删。删不掉（Windows 上文件被别的进程独占打开等）不重试，交回主循环的
   * 休眠与超时。 */
  function claimStale() {
    return withTakeoverLock(() => {
      if (isStale()) { try { fs.unlinkSync(lockPath); } catch (e) { } }
    });
  }

  /* 持锁执行 fn（可为异步）；无论成败都释放。 */
  async function withLiveWindowLock(fn) {
    const started = Date.now();
    while (!tryAcquire()) {
      if (isStale()) claimStale();
      if (Date.now() - started > waitMs) {
        throw new Error('live window lock busy: ' + lockPath + ' (holder pid ' + readOwner(lockPath) + ')');
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    const keepAlive = setInterval(touch, touchMs);   /* 让等锁方能靠文件年龄区分「还在用」与「崩溃后 PID 被复用」 */
    if (typeof keepAlive.unref === 'function') keepAlive.unref();
    process.once('exit', release);
    try {
      return await fn();
    } finally {
      clearInterval(keepAlive);
      release();
    }
  }

  return {
    withLiveWindowLock, LOCK_PATH: lockPath, TAKEOVER_PATH: takeoverPath,
    STALE_MS, WAIT_MS: waitMs, TAKEOVER_STALE_MS, TOUCH_MS: touchMs, POLL_MS,
    _internals: { isStale, claimStale, tryAcquire, release, pidAlive, touch },
  };
}

module.exports = createLiveWindowLock(DEFAULT_LOCK_PATH);
module.exports.createLiveWindowLock = createLiveWindowLock;
module.exports.DEFAULT_LOCK_PATH = DEFAULT_LOCK_PATH;
