"use strict";
// v613 自动使用重置卡·主进程写动作回归：setAutoResetCardPrefs 切片直跑（实现在 domain-settings.cjs，主进程业务域）——
// 键白名单丢弃未知键 / 非法值整包拒绝 / updateConfig 顶层 changes 整键替换（merge 是一层合并，删不掉旧键） / 广播+tick+回执。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");
const { spawnSync } = require("child_process");

const SRC = fs.readFileSync(path.join(__dirname, "..", "domain-settings.cjs"), "utf8");
const FROM = "const AUTO_RESET_CARD_KEYS = {";
const TO = "/* 侧边栏「上下文洞察」入口开关";
const at = SRC.indexOf(FROM);
const end = SRC.lastIndexOf(TO);   // 该注释在文件早段还有一处，取紧邻处理器的最后一次
assert.ok(at > 0 && end > at, "切片锚点在场（处理器紧邻 insights-entry 动作）");
const slice = SRC.slice(at, end);
assert.ok(slice.includes("async function setAutoResetCardPrefs"), "处理器在切片内");

function run(patch, cur, opts = {}) {
  const calls = { updates: [], broadcasts: 0, ticks: 0, invalidations: 0, replies: [], logs: [] };
  /* 解释器经统一解析器 pythonArgv()（切片外的 loader 级函数，与其余 updateConfig 调用点同款）；
   * 配置里的 python_path 不再被本处理器直接读取——夹具的配置缓存里故意不给它 */
  const pyArgv = (opts.cfg && opts.cfg.pythonArgv) || { exe: (opts.cfg && opts.cfg.python_path) || "py3", pre: [], source: "stub", epoch: 0 };
  const ctx = {
    console: { log: () => {} },
    LOG: (...a) => calls.logs.push(a.join(" ")),
    readCfgCached: () => (opts.readCfg ? opts.readCfg(calls) : { auto_reset_card: cur ? JSON.parse(JSON.stringify(cur)) : undefined }),
    pythonArgv: () => JSON.parse(JSON.stringify(pyArgv)),
    readCfgHooked: undefined,
    pluginUpdaterModule: () => ({ updateConfig: async (runtime, changes, py, defaults, merge, expect) => {   // 配置事务模块（热模块）：域每次取当前的
      calls.updates.push({ changes, py, merge, expect });
      if (opts.writer) return opts.writer(runtime, changes, py, defaults, merge, expect);   // 真实落盘用例：接 runtime_lock.py（expect 原样转交）
    } }),
    broadcastPluginState: () => { calls.broadcasts++; },
    quotaClientNow: () => ({ tick: () => { calls.ticks++; } }),   // 额度客户端归内核持有：域每次现读
    deliverPluginRequest: (wc, requestId, result) => calls.replies.push(result),
    invalidateCfgCache: () => { calls.invalidations++; },   // 内核的配置缓存失效（写后的双保险）
    HERE: opts.here || "/runtime",
    Object, Number, Array, JSON,
    setTimeout, clearTimeout,
  };
  vm.runInNewContext(slice + "\nsetAutoResetCardPrefs(" + JSON.stringify(patch) + ", null, 'req-1');", ctx);
  return { calls, done: () => new Promise((resolve) => setTimeout(resolve, 30)) };
}

test("valid patch merges onto existing config via updateConfig whole-key replace, then broadcasts and ticks", async () => {
  const { calls, done } = run({ enabled: true, min_used_percent: 95 }, { enabled: false, min_used_percent: 98 });
  await done();
  assert.equal(calls.updates.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.updates[0].py)), { exe: "py3", pre: [], source: "stub", epoch: 0 },
    "解释器取自统一解析器 pythonArgv()（与其余 updateConfig 调用点同款）");
  assert.deepEqual(JSON.parse(JSON.stringify(calls.updates[0].changes)), { auto_reset_card: { enabled: true, min_used_percent: 95 } });
  assert.deepEqual([calls.broadcasts, calls.ticks, calls.invalidations], [1, 1, 1], "写后广播、让额度客户端重评、显式失效内核的配置缓存各一次");
  assert.deepEqual(JSON.parse(JSON.stringify(calls.replies)), [{ ok: true, applied: { enabled: true, min_used_percent: 95 } }]);
});

test("invalid value rejects the whole patch without writing", async () => {
  for (const bad of [{ min_used_percent: 0 }, { min_used_percent: "98" }, { enabled: 1 }, { cooldown_min: 0.5 },
    { max_card_expire_min: 0 }, { high_water_poll_sec: 29 }]) {   // v621：其余键下限 1、快查 30（min_reset_remain_min 已整键移除，见下方用例）
    const { calls, done } = run(bad, { enabled: false });
    await done();
    assert.equal(calls.updates.length, 0, JSON.stringify(bad) + " 应拒绝");
    assert.equal(calls.replies[0].ok, false);
    assert.equal(calls.invalidations, 0, "没写就不失效缓存");
  }
});

test("unknown keys are dropped, valid sibling keys still apply; empty patch rejected", async () => {
  const { calls, done } = run({ enabled: true, rogue_key: "x" }, {});
  await done();
  assert.equal(calls.replies[0].ok, true);
  assert.equal("rogue_key" in calls.updates[0].changes.auto_reset_card, false);
  const empty = run({ rogue_only: 1 }, {});
  await empty.done();
  assert.equal(empty.calls.replies[0].ok, false);
  assert.match(empty.calls.replies[0].error, /no valid keys/);
});

test("v623: names inherited from Object.prototype are not whitelist keys (constructor / toString / __proto__)", async () => {
  // 审查自查：AUTO_RESET_CARD_KEYS[k] 对原型链上的名字取到真值（constructor 是函数、__proto__ 是对象），
  // 曾让 {constructor: 5} 这类补丁绕过「未知键静默丢弃」被写进 config.json。
  const only = run(JSON.parse('{"constructor": 5, "toString": 5, "__proto__": 5}'), {});
  await only.done();
  assert.equal(only.calls.replies[0].ok, false, "全是原型链名字：按「没有合法键」拒绝");
  assert.equal(only.calls.updates.length, 0, "不落盘");
  const mixed = run(JSON.parse('{"constructor": 5, "hasOwnProperty": 5, "enabled": true}'), {});
  await mixed.done();
  assert.equal(mixed.calls.replies[0].ok, true);
  const merged = mixed.calls.updates[0].changes.auto_reset_card;
  assert.deepEqual(Object.keys(merged), ["enabled"], "只落合法键");
  assert.equal(typeof merged.constructor, "function", "原型未被改写");
});

test("v656: min_used_percent floor is 50 — 50 accepted; 49 / 10 / 1 / 0 rejected whole", async () => {
  // 已用额度是「已用达到即核销」的门槛：旧规则下放宽过的 1~49 照搬会在已用个位数时把卡烧掉。
  // 四层同值：这里锁主进程白名单（settings 域）；界面校验表 / 输入框 min / 引擎归一化各有自己的用例与同值锁
  //（tests/quota-auto-reset.test.cjs 的「fixed numbers / four layers」用例）。
  const ok = run({ min_used_percent: 50 }, {});
  await ok.done();
  assert.equal(ok.calls.replies[0].ok, true, "50 是合法下限");
  assert.equal(ok.calls.updates[0].changes.auto_reset_card.min_used_percent, 50);
  for (const v of [49, 10, 1, 0]) {
    const bad = run({ min_used_percent: v }, {});
    await bad.done();
    assert.equal(bad.calls.replies[0].ok, false, "min_used_percent=" + v + " 低于下限 50：整包拒绝");
    assert.equal(bad.calls.updates.length, 0, "不落盘");
  }
});

test("v656: the retired min_reset_remain_min key is no longer a whitelist key — dropped silently, never written, does not void valid siblings", async () => {
  const only = run({ min_reset_remain_min: 1 }, { enabled: false, min_reset_remain_min: 30 });
  await only.done();
  assert.equal(only.calls.replies[0].ok, false, "补丁里只剩已移除的键：按「没有合法键」拒绝");
  assert.match(only.calls.replies[0].error, /no valid keys/);
  assert.equal(only.calls.updates.length, 0, "不落盘");
  const mixed = run({ min_reset_remain_min: 0, min_used_percent: 95 }, { enabled: false });
  await mixed.done();
  assert.equal(mixed.calls.replies[0].ok, true, "已移除的键不参与校验：哪怕填 0 也不拖垮同包的合法键");
  assert.deepEqual(Object.keys(mixed.calls.updates[0].changes.auto_reset_card), ["enabled", "min_used_percent"], "只落合法键");
});

test("v621: floor-1 card window and the 30s poll are accepted", async () => {
  const { calls, done } = run({ max_card_expire_min: 1, high_water_poll_sec: 30 }, {});
  await done();
  assert.equal(calls.replies[0].ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.updates[0].changes.auto_reset_card)), { max_card_expire_min: 1, high_water_poll_sec: 30 });
});

test("v625: a parameter save strips a legacy dry_run key; an enabled-only toggle keeps it", async () => {
  // dry_run 自 v617 整键移除；引擎对「开关开着 + dry_run:true」判配置损坏，出口是设置里保存一次
  const save = run({ min_used_percent: 95 }, { enabled: true, dry_run: true });
  await save.done();
  assert.equal(save.calls.replies[0].ok, true);
  assert.equal("dry_run" in save.calls.updates[0].changes.auto_reset_card, false, "参数保存清掉存量 dry_run");
  assert.deepEqual(Object.keys(save.calls.updates[0].changes.auto_reset_card).sort(), ["enabled", "min_used_percent"], "其余键原样保留");
  assert.equal("dry_run" in save.calls.replies[0].applied, false, "回执里的 applied 也不带它");
  const mixed = run({ enabled: false, cooldown_min: 20 }, { enabled: true, dry_run: true });
  await mixed.done();
  assert.equal("dry_run" in mixed.calls.updates[0].changes.auto_reset_card, false, "开关键与数值键同在的补丁也算参数保存");
  const toggle = run({ enabled: false }, { enabled: true, dry_run: true });
  await toggle.done();
  assert.equal(toggle.calls.replies[0].ok, true);
  assert.equal(toggle.calls.updates[0].changes.auto_reset_card.dry_run, true, "只拨开关不清：拨关再拨开仍是暂停");
  const clean = run({ min_used_percent: 95 }, { enabled: true });
  await clean.done();
  assert.equal("dry_run" in clean.calls.updates[0].changes.auto_reset_card, false, "delete 对不存在的键无副作用");
});

test("v656: a parameter save also strips the retired min_reset_remain_min key; an enabled-only toggle keeps it", async () => {
  // 「距重置超过」整键移除后的同款清理：引擎直接无视该键，留在 config.json 里只会误导人。
  const save = run({ min_used_percent: 95 }, { enabled: true, min_reset_remain_min: 30 });
  await save.done();
  assert.equal(save.calls.replies[0].ok, true);
  assert.deepEqual(Object.keys(save.calls.updates[0].changes.auto_reset_card).sort(), ["enabled", "min_used_percent"], "参数保存清掉存量 min_reset_remain_min");
  assert.equal("min_reset_remain_min" in save.calls.replies[0].applied, false, "回执里的 applied 也不带它（界面按 applied 种视图）");
  const toggle = run({ enabled: false }, { enabled: true, min_reset_remain_min: 30 });
  await toggle.done();
  assert.equal(toggle.calls.updates[0].changes.auto_reset_card.min_reset_remain_min, 30, "只拨开关不清（与 dry_run 同纪律）");
});

test("v656: the save reaches disk as a whole-key replacement — through the real runtime_lock.py a parameter save strips the retired keys", async (t) => {
  // 12-06 真机实测的缺陷：主进程 delete 掉 dry_run / min_reset_remain_min 后，把对象经 updateConfig 的 merge 落盘；
  // 而 runtime_lock.update_config 的 merge 是一层合并（磁盘上已有的子键全部保留）——旧键永远删不掉，
  // 存量 dry_run:true 的用户点多少次「保存」都恢复不了。上面的用例只记录传参（updateConfig 是桩），
  // 这里不桩：经真实 `runtime_lock.py --update-config` 写临时目录，再读回磁盘核对。
  // 解释器跟随环境（同 tests/plugin-updater.test.cjs 先例）：Windows 上没有 python3 别名，写死会让这条真实落盘回归在
  // Windows 开发机与 CI 的 windows 腿上静默跳过（每日巡检 W4-3）
  const PY = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const probe = spawnSync(PY, ["-c", "import sys; sys.exit(0)"], { encoding: "utf8", windowsHide: true });
  if (probe.error || probe.status !== 0) { t.skip("本机没有可用的 " + PY + "，真实落盘用例跳过"); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-arc-prefs-"));
  const RL = path.join(__dirname, "..", "runtime_lock.py");
  const onDisk = () => JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));
  const writer = async (runtime, changes, py, defaults, merge) => {   // 与 plugin-updater.cjs 的 updateConfig 同款展开（{exe, pre} 的 argv 前缀）、调用与校验
    const exe = py && typeof py === "object" ? py.exe : py;
    const pre = py && typeof py === "object" ? [].concat(Array.isArray(py.pre) ? py.pre : []) : [];
    const p = spawnSync(exe, [...pre, "-B", RL, "--update-config", runtime], { input: JSON.stringify({ changes, defaults, merge }), encoding: "utf8",
      windowsHide: true, env: Object.assign({}, process.env, { PYTHONDONTWRITEBYTECODE: "1" }) });
    assert.equal(p.status, 0, "runtime_lock.py --update-config 失败：" + p.stderr);
    const result = JSON.parse(p.stdout);
    if (result.ok !== true || typeof result.changed !== "boolean") throw new Error("配置更新没有返回有效确认");
    return result;
  };
  const LEGACY = { enabled: true, dry_run: true, min_reset_remain_min: 20, min_used_percent: 98, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 };
  const boot = (patch) => {
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ python_path: PY, auto_reset_card: LEGACY, other_key: 1 }, null, 1));
    return run(patch, LEGACY, { here: dir, cfg: { python_path: PY }, writer });
  };
  try {
    // ① 参数保存：磁盘上的 dry_run 与 min_reset_remain_min 真的没了，回执 applied 与磁盘一致
    const save = boot({ min_used_percent: 95, max_card_expire_min: 720 });
    await save.done();
    assert.equal(save.calls.replies[0].ok, true, JSON.stringify(save.calls.replies[0]));
    const after = onDisk();
    assert.deepEqual(after.auto_reset_card, { enabled: true, min_used_percent: 95, max_card_expire_min: 720, cooldown_min: 10, high_water_poll_sec: 60 },
      "磁盘上的 auto_reset_card 与回执一致：旧键已清");
    assert.deepEqual(JSON.parse(JSON.stringify(save.calls.replies[0].applied)), after.auto_reset_card, "回执里的 applied 就是磁盘上的那份（界面按它种视图；跨 VM 域对象先过 JSON 归一）");
    assert.equal(after.other_key, 1, "同级的其它配置键不动");
    assert.equal(save.calls.updates[0].merge, undefined, "不走 merge（一层合并删不掉旧键）");
    assert.equal(save.calls.updates[0].py.exe, PY, "解释器来自解析器结果（{exe, pre}）");
    assert.deepEqual(JSON.parse(JSON.stringify(save.calls.updates[0].py.pre)), []);
    // ② 只拨开关：旧键照旧保留（恢复真实核销只认显式保存）
    const toggle = boot({ enabled: false });
    await toggle.done();
    assert.equal(toggle.calls.replies[0].ok, true);
    assert.equal(onDisk().auto_reset_card.enabled, false);
    assert.equal(onDisk().auto_reset_card.dry_run, true, "只拨开关不清旧键");
    assert.equal(onDisk().auto_reset_card.min_reset_remain_min, 20);
    // ③ 非法补丁：不落盘
    const bad = boot({ min_used_percent: 49 });
    await bad.done();
    assert.equal(bad.calls.replies[0].ok, false);
    assert.deepEqual(onDisk().auto_reset_card, LEGACY);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("v656: the save path takes the interpreter from the unified resolver — a stale config python_path is never read directly", async () => {
  // 此前这里直接读 config 的 python_path 当命令：该值过期或托管资源轮换后，保存会一直「保存失败，请重试」
  // （同文件其余 updateConfig 调用点早已改走统一解析器）。夹具的配置缓存里不给 python_path：
  // 处理器若回退成直读缓存，拿到的就是平台默认解释器而不是解析器给的那一个。
  const resolver = { exe: "py", pre: ["-3"], source: "managed", epoch: 7 };
  const { calls, done } = run({ min_used_percent: 95 }, { enabled: false }, { cfg: { pythonArgv: resolver } });
  await done();
  assert.equal(calls.replies[0].ok, true, JSON.stringify(calls.replies[0]));
  assert.deepEqual(JSON.parse(JSON.stringify(calls.updates[0].py)), resolver, "解释器与 argv 前缀原样来自 pythonArgv()");
});

test("dispatch chain wires the action (whitelist contract)", () => {
  const { getInjectSlice } = require("./helpers/overlay-extract.cjs");
  const dispatch = getInjectSlice("pollPluginRequests");
  assert.ok(dispatch.includes('req.action === "auto-reset-card"'), "pollPluginRequests 白名单含 auto-reset-card");
  assert.ok(dispatch.includes("setAutoResetCardPrefs"), "分发调用处理器");
  assert.ok(dispatch.includes("setAutoResetCardPrefs(req.patch, wc, req.requestId)"), "回执必须传 req.requestId（裸 requestId 在轮询作用域不存在，实测无回执挂死等待确认）");
});

test("expire_gate_mode accepts or/and and rejects invalid values", async () => {
  const okAnd = run({ expire_gate_mode: "and", min_used_percent: 95 });
  await okAnd.done();
  assert.equal(okAnd.calls.replies[0].ok, true);
  assert.equal(okAnd.calls.updates[0].changes.auto_reset_card.expire_gate_mode, "and");

  const badMode = run({ expire_gate_mode: "xor", min_used_percent: 95 });
  await badMode.done();
  assert.equal(badMode.calls.replies[0].ok, false);
  assert.equal(badMode.calls.updates.length, 0);
});

/* ---------- 全面热更新 3.0：多窗／多写方冲突（specs/hot-update-3.md §S5） ---------- */

test("3.0 多窗冲突：锁内发现别的窗口改过 auto_reset_card → 按最新配置重算一次再提交，对方的子键保留", async () => {
  let disk = { enabled: true, min_used_percent: 80 }, n = 0;
  const h = run({ min_used_percent: 95 }, disk, {
    readCfg: () => ({ auto_reset_card: JSON.parse(JSON.stringify(disk)) }),
    writer: async (runtime, changes, py, defaults, merge, expect) => {
      n++;
      if (n === 1) {   // 读缓存之后、锁内写入之前：别的窗口写进了 cooldown_min
        disk = Object.assign({}, disk, { cooldown_min: 5 });
        throw Object.assign(new Error("revision_conflict: auto_reset_card"), { code: "revision_conflict", keys: ["auto_reset_card"] });
      }
      assert.deepEqual(JSON.parse(JSON.stringify(expect)), { auto_reset_card: disk }, "第二次提交带的期望值就是最新配置");
      disk = JSON.parse(JSON.stringify(changes.auto_reset_card));
      return { ok: true, changed: true };
    },
  });
  await h.done();
  assert.deepEqual(h.calls.updates.map((u) => JSON.parse(JSON.stringify(u.changes.auto_reset_card))),
    [{ enabled: true, min_used_percent: 95 }, { enabled: true, min_used_percent: 95, cooldown_min: 5 }],
    "第一次基于旧缓存（被拒），第二次合上了对方刚写的 cooldown_min");
  assert.deepEqual(h.calls.updates.map((u) => JSON.parse(JSON.stringify(u.expect))), [{ auto_reset_card: { enabled: true, min_used_percent: 80 } }, { auto_reset_card: { enabled: true, min_used_percent: 80, cooldown_min: 5 } }]);
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.replies)), [{ ok: true, applied: { enabled: true, min_used_percent: 95, cooldown_min: 5 } }]);
  assert.deepEqual([h.calls.broadcasts, h.calls.ticks], [1, 1], "只广播、只重评一次");
  assert.equal(h.calls.invalidations, 2, "冲突一次失效 + 写后失效");
});

test("3.0 冲突两次：如实回执 revision_conflict，不广播、不盲写；非冲突错误原样上浮", async () => {
  let n = 0;
  const h = run({ min_used_percent: 95 }, { enabled: true, min_used_percent: 80 }, {
    writer: async () => { n++; throw Object.assign(new Error("revision_conflict: auto_reset_card"), { code: "revision_conflict", keys: ["auto_reset_card"] }); },
  });
  await h.done();
  assert.equal(n, 2, "至多重算一次");
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.replies)), [{ ok: false, error: "revision_conflict" }]);
  assert.deepEqual([h.calls.broadcasts, h.calls.ticks], [0, 0]);
  const boom = run({ min_used_percent: 95 }, { enabled: true, min_used_percent: 80 }, { writer: async () => { throw new Error("disk full"); } });
  await boom.done();
  assert.equal(boom.calls.updates.length, 1, "非冲突错误不重试");
  assert.deepEqual(JSON.parse(JSON.stringify(boom.calls.replies)), [{ ok: false, error: "disk full" }]);
});

test("3.0 真 runtime_lock：期望值由锁内核对，冲突不落盘；重算后的提交带上对方的改动", async (t) => {
  const PY = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const probe = spawnSync(PY, ["-c", "import sys; sys.exit(0)"], { encoding: "utf8", windowsHide: true });
  if (probe.error || probe.status !== 0) { t.skip("本机没有可用的 " + PY + "，真实落盘用例跳过"); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-arc-conflict-"));
  const RL = path.join(__dirname, "..", "runtime_lock.py");
  const file = path.join(dir, "config.json");
  const onDisk = () => JSON.parse(fs.readFileSync(file, "utf8"));
  let first = true;
  const writer = async (runtime, changes, py, defaults, merge, expect) => {
    if (first) {   // 真实的并发写方：经同一个 runtime_lock 在读缓存之后写盘
      first = false;
      const other = spawnSync(PY, ["-B", RL, "--update-config", runtime], { input: JSON.stringify({ changes: {}, merge: { auto_reset_card: { cooldown_min: 7 } } }),
        encoding: "utf8", windowsHide: true, env: Object.assign({}, process.env, { PYTHONDONTWRITEBYTECODE: "1" }) });
      assert.equal(other.status, 0, other.stderr);
    }
    const p = spawnSync(PY, ["-B", RL, "--update-config", runtime], { input: JSON.stringify({ changes, defaults, merge, expect }), encoding: "utf8",
      windowsHide: true, env: Object.assign({}, process.env, { PYTHONDONTWRITEBYTECODE: "1" }) });
    const result = JSON.parse(p.stdout);
    if (p.status !== 0) throw Object.assign(new Error(result.error + ": " + result.keys.join(",")), { code: result.error, keys: result.keys });
    return result;
  };
  try {
    fs.writeFileSync(file, JSON.stringify({ auto_reset_card: { enabled: true, min_used_percent: 80 } }, null, 1));
    const h = run({ min_used_percent: 95 }, { enabled: true, min_used_percent: 80 }, { here: dir, cfg: { python_path: PY }, writer,
      readCfg: () => onDisk() });
    await h.done();
    assert.equal(h.calls.updates.length, 2, "第一次被锁内拒了、第二次通过：" + JSON.stringify(h.calls.replies) + h.calls.logs.join(";"));
    assert.equal(h.calls.updates[0].expect.auto_reset_card.min_used_percent, 80);
    assert.equal(h.calls.updates[1].expect.auto_reset_card.cooldown_min, 7, "重算时读到了对方的改动");
    assert.equal(onDisk().auto_reset_card.cooldown_min, 7, "对方的子键没有被整键替换盖掉");
    assert.equal(onDisk().auto_reset_card.min_used_percent, 95);
    assert.deepEqual(JSON.parse(JSON.stringify(h.calls.replies)), [{ ok: true, applied: { enabled: true, min_used_percent: 95, cooldown_min: 7 } }]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/* ---------- 每日巡检 2026-12-25 WDA-477：配置里还没有 auto_reset_card 键时的首次保存 ---------- */

test("WDA-477 首次保存（真 runtime_lock）：配置里还没有 auto_reset_card 键 → 一次写入成功，键就此建出来", async (t) => {
  // 缺陷（全面热更新 3.0 首版）：处理器把归一化后的 cur（键不在时是 {}）当期望值交给锁内，而锁内核对的是
  // current.get(key) != expect[key]——键不在时是 None，None != {} 永远成立：从没保存过这张卡的用户（新装）
  // 第一次打开开关就永远 revision_conflict。期望值必须如实带「读到的原值」：键不在就是 null（JSON 里丢不掉）。
  const PY = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const probe = spawnSync(PY, ["-c", "import sys; sys.exit(0)"], { encoding: "utf8", windowsHide: true });
  if (probe.error || probe.status !== 0) { t.skip("本机没有可用的 " + PY + "，真实落盘用例跳过"); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-arc-first-"));
  const RL = path.join(__dirname, "..", "runtime_lock.py");
  const file = path.join(dir, "config.json");
  const onDisk = () => JSON.parse(fs.readFileSync(file, "utf8"));
  const writer = async (runtime, changes, py, defaults, merge, expect) => {
    const p = spawnSync(PY, ["-B", RL, "--update-config", runtime], { input: JSON.stringify({ changes, defaults, merge, expect }), encoding: "utf8",
      windowsHide: true, env: Object.assign({}, process.env, { PYTHONDONTWRITEBYTECODE: "1" }) });
    const result = JSON.parse(p.stdout);
    if (p.status !== 0) throw Object.assign(new Error(result.error + ": " + result.keys.join(",")), { code: result.error, keys: result.keys });
    return result;
  };
  try {
    fs.writeFileSync(file, JSON.stringify({ other_key: 1 }, null, 1));
    const h = run({ enabled: true }, undefined, { here: dir, cfg: { python_path: PY }, writer, readCfg: () => onDisk() });
    await h.done();
    assert.deepEqual(JSON.parse(JSON.stringify(h.calls.replies)), [{ ok: true, applied: { enabled: true } }],
      "第一次保存成功：" + JSON.stringify(h.calls.replies) + h.calls.logs.join(";"));
    assert.equal(h.calls.updates.length, 1, "不是靠重算蒙对的：期望值一次就对");
    assert.equal(JSON.stringify(h.calls.updates[0].expect), '{"auto_reset_card":null}', "期望值如实带「键不在」（JSON null），不是归一化后的 {}");
    assert.deepEqual(onDisk(), { other_key: 1, auto_reset_card: { enabled: true } }, "键建出来了，同级的其它配置键不动");
    // 再保存一次（键已在）：走原有的「期望值＝读到的对象」路径
    const again = run({ min_used_percent: 95 }, undefined, { here: dir, cfg: { python_path: PY }, writer, readCfg: () => onDisk() });
    await again.done();
    assert.deepEqual(JSON.parse(JSON.stringify(again.calls.replies)), [{ ok: true, applied: { enabled: true, min_used_percent: 95 } }]);
    assert.deepEqual(onDisk().auto_reset_card, { enabled: true, min_used_percent: 95 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("WDA-477 首次保存的并发面：读到的「键不在」之后别的窗口把键建了出来 → 仍按冲突重算一次，不盖掉对方", async () => {
  // 键不在＝null 与「此刻键在」仍然核对得出来：期望值没有被简化成「不带期望」（那样这条窗口就又开了）。
  let disk = { other_key: 1 }, n = 0;
  const h = run({ enabled: true }, undefined, {
    readCfg: () => JSON.parse(JSON.stringify(disk)),
    writer: async (runtime, changes, py, defaults, merge, expect) => {
      n++;
      if (n === 1) {
        assert.equal(JSON.stringify(expect), '{"auto_reset_card":null}', "第一次带的是「键不在」");
        disk = Object.assign({}, disk, { auto_reset_card: { cooldown_min: 9 } });   // 读缓存之后、锁内写入之前
        throw Object.assign(new Error("revision_conflict: auto_reset_card"), { code: "revision_conflict", keys: ["auto_reset_card"] });
      }
      assert.deepEqual(JSON.parse(JSON.stringify(expect)), { auto_reset_card: { cooldown_min: 9 } }, "重算那次的期望值是最新的对象");
      disk = Object.assign({}, disk, { auto_reset_card: changes.auto_reset_card });
      return { ok: true, changed: true };
    },
  });
  await h.done();
  assert.equal(n, 2, "冲突一次、重算一次");
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.replies)), [{ ok: true, applied: { enabled: true, cooldown_min: 9 } }],
    "对方的 cooldown_min 并进了这次保存，没有被整键替换盖掉");
});

test("WDA-477 期望值带的是读到的原值：值不是对象（损坏的存量配置）时原样带，保存把它治成对象", async () => {
  const h = run({ enabled: true }, true);
  await h.done();
  assert.equal(JSON.stringify(h.calls.updates[0].expect), '{"auto_reset_card":true}', "原值 true 原样带（此前带 {}，与盘上的 true 永不相等）");
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.updates[0].changes)), { auto_reset_card: { enabled: true } });
  assert.equal(h.calls.replies[0].ok, true);
});
