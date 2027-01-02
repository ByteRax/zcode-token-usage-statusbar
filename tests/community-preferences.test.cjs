"use strict";
// T022 偏好默认值回归：community-preferences.cjs 只有字面量 true 才启用 sidebarVisible，
// 缺字段／损坏 JSON／字符串 "false"／数字 1 等反例一律隐藏（契约 §5.1，community.md #1/#7/#12）。
// T023 追加：write() 原子落盘（CAS＋临时文件 wx＋rename）、重启保留、写失败保留旧值、
// 未知字段与危险键写回、serializePrefs 键序稳定。T022 既有用例除两处被实现更替的断言外未改动。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const MODULE_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-preferences.cjs");
const prefs = require(MODULE_PATH);

function hidden(result) {
  assert.equal(result.sidebarVisible, false);
  assert.equal(result.revision, 0);
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "zusage-community-prefs-"));
}

test("缺字段：{} 与 {revision:3} 都回默认隐藏、revision 0", () => {
  hidden(prefs.normalize({}));
  hidden(prefs.normalize({ revision: 3 }));
  hidden(prefs.parsePrefsText('{"revision":3}'));
});

test("损坏 JSON：'{'、''、'null'、'[]'、'42' 全部隐藏，不抛出", () => {
  for (const text of ["{", "", "null", "[]", "42"]) {
    hidden(prefs.parsePrefsText(text));
  }
  hidden(prefs.parsePrefsText(undefined));
  hidden(prefs.parsePrefsText(null));
});

test("sidebarVisible 反例：只有字面量 true 才显示", () => {
  const bad = ['"false"', '"true"', "0", "1", "null", "[]", "{}"];
  for (const encoded of bad) {
    const result = prefs.parsePrefsText(`{"sidebarVisible":${encoded},"revision":4}`);
    assert.equal(result.sidebarVisible, false, `sidebarVisible=${encoded} 必须隐藏`);
    assert.equal(result.revision, 0, `sidebarVisible=${encoded} 属损坏输入，revision 归零`);
  }
  hidden(prefs.normalize({ sidebarVisible: "false", revision: 4 }));
  hidden(prefs.normalize({ sidebarVisible: 1, revision: 4 }));
});

test("revision 非法：-1、1.5、\"2\"、null、超安全整数 → 隐藏且 revision 0", () => {
  for (const revision of [-1, 1.5, "2", null, Number.MAX_SAFE_INTEGER + 1, Number.NaN]) {
    const result = prefs.normalize({ sidebarVisible: true, revision });
    hidden(result);
  }
});

test("合法输入：true+revision 5 显示；显式 false 隐藏但 revision 保留", () => {
  assert.deepEqual(prefs.parsePrefsText('{"sidebarVisible":true,"revision":5}'), { sidebarVisible: true, revision: 5, leftCollapsed: false });
  assert.deepEqual(prefs.normalize({ sidebarVisible: false, revision: 7 }), { sidebarVisible: false, revision: 7, leftCollapsed: false });
  // 关闭态 revision 保留是 CAS 单调性的前提（§5.2 恢复默认也递增 revision）。
  assert.deepEqual(prefs.parsePrefsText('{"sidebarVisible":false,"revision":2}'), { sidebarVisible: false, revision: 2, leftCollapsed: false });
  // T071：leftCollapsed 读侧形状——true 保留、非布尔按键归 false。
  assert.deepEqual(prefs.parsePrefsText('{"sidebarVisible":false,"revision":2,"leftCollapsed":true}'), { sidebarVisible: false, revision: 2, leftCollapsed: true });
  assert.deepEqual(prefs.normalize({ sidebarVisible: false, revision: 2, leftCollapsed: "yes" }), { sidebarVisible: false, revision: 2, leftCollapsed: false });
});

test("未知字段兼容：extra 原样带回；__proto__／constructor／prototype 不进入结果", () => {
  const withExtra = prefs.normalize({ sidebarVisible: true, revision: 1, foo: "bar", nested: { a: 1 } });
  assert.deepEqual(withExtra, { sidebarVisible: true, revision: 1, leftCollapsed: false, extra: { foo: "bar", nested: { a: 1 } } });
  assert.deepEqual(prefs.normalize({ sidebarVisible: true, revision: 1, leftCollapsed: true, foo: 1 }), { sidebarVisible: true, revision: 1, leftCollapsed: true, extra: { foo: 1 } }, "leftCollapsed 不进 extra");
  hidden(prefs.normalize({ sidebarVisible: "x", revision: 1, foo: "bar" }));
  // JSON.parse 会把 __proto__ 变成自有键，归一时必须丢弃。
  const polluted = prefs.parsePrefsText('{"__proto__":{"x":1},"sidebarVisible":true,"revision":1}');
  assert.deepEqual(polluted, { sidebarVisible: true, revision: 1, leftCollapsed: false });
  assert.ok(!("x" in polluted));
  const protoText = '{"constructor":1,"prototype":2,"sidebarVisible":true,"revision":1,"keep":true}';
  assert.deepEqual(prefs.parsePrefsText(protoText), { sidebarVisible: true, revision: 1, leftCollapsed: false, extra: { keep: true } });
});

test("DEFAULTS 冻结、值为 false/0；归一结果每次是新对象，改动不污染 DEFAULTS", () => {
  assert.ok(Object.isFrozen(prefs.DEFAULTS));
  assert.equal(prefs.DEFAULTS.sidebarVisible, false);
  assert.equal(prefs.DEFAULTS.revision, 0);
  const a = prefs.normalize({});
  const b = prefs.normalize({});
  assert.notEqual(a, b);
  assert.notEqual(a, prefs.DEFAULTS);
  a.sidebarVisible = true;
  a.revision = 99;
  assert.equal(prefs.DEFAULTS.sidebarVisible, false);
  assert.equal(prefs.DEFAULTS.revision, 0);
  hidden(prefs.normalize({}));
});

test("resolveWrite：成功递增并带回 extra；conflict 带当前值；形状不符回 invalid_input", () => {
  const ok = prefs.resolveWrite(
    { sidebarVisible: false, revision: 0, extra: { foo: "bar" } },
    { expectedRevision: 0, sidebarVisible: true, confirmed: true },
  );
  assert.deepEqual(ok, { ok: true, next: { sidebarVisible: true, revision: 1, leftCollapsed: false, extra: { foo: "bar" } } });
  // T071：可选 leftCollapsed——显式写入 / 缺省保持原值 / 非布尔拒绝 / 与 extra 并存。
  const collapsed = prefs.resolveWrite(
    { sidebarVisible: true, revision: 1, leftCollapsed: true, extra: { foo: "bar" } },
    { expectedRevision: 1, sidebarVisible: false, confirmed: true },
  );
  assert.deepEqual(collapsed, { ok: true, next: { sidebarVisible: false, revision: 2, leftCollapsed: true, extra: { foo: "bar" } } }, "缺省 leftCollapsed＝保持原值");
  const explicit = prefs.resolveWrite(
    { sidebarVisible: true, revision: 1, leftCollapsed: true },
    { expectedRevision: 1, sidebarVisible: false, leftCollapsed: false, confirmed: true },
  );
  assert.deepEqual(explicit, { ok: true, next: { sidebarVisible: false, revision: 2, leftCollapsed: false } }, "显式 leftCollapsed 覆盖原值");
  const collapsedCurrent = prefs.resolveWrite(
    { sidebarVisible: true, revision: 1 },
    { expectedRevision: 1, sidebarVisible: false, leftCollapsed: true, confirmed: true },
  );
  assert.deepEqual(collapsedCurrent, { ok: true, next: { sidebarVisible: false, revision: 2, leftCollapsed: true } }, "无原值时显式写入生效");
  assert.deepEqual(
    prefs.resolveWrite({ sidebarVisible: false, revision: 0 }, { expectedRevision: 0, sidebarVisible: true, leftCollapsed: "yes", confirmed: true }),
    { ok: false, error: "invalid_input" },
    "非布尔 leftCollapsed 拒绝",
  );
  assert.deepEqual(
    prefs.resolveWrite({ sidebarVisible: false, revision: 0 }, { expectedRevision: 0, sidebarVisible: true, leftCollapsed: true, extra: 1, confirmed: true }),
    { ok: false, error: "invalid_input" },
    "第五键拒绝",
  );

  const conflict = prefs.resolveWrite(
    { sidebarVisible: true, revision: 3 },
    { expectedRevision: 0, sidebarVisible: false, confirmed: true },
  );
  assert.deepEqual(conflict, { ok: false, error: "conflict", current: { sidebarVisible: true, revision: 3, leftCollapsed: false } });

  // confirmed 必须 === true。
  for (const confirmed of [false, 1, "true", undefined]) {
    assert.deepEqual(
      prefs.resolveWrite({ sidebarVisible: false, revision: 0 }, { expectedRevision: 0, sidebarVisible: true, confirmed }),
      { ok: false, error: "invalid_input" },
      `confirmed=${JSON.stringify(confirmed)}`,
    );
  }
  // 多键、少键都算 invalid_input。
  assert.deepEqual(
    prefs.resolveWrite({ sidebarVisible: false, revision: 0 }, { expectedRevision: 0, sidebarVisible: true, confirmed: true, force: 1 }),
    { ok: false, error: "invalid_input" },
  );
  assert.deepEqual(
    prefs.resolveWrite({ sidebarVisible: false, revision: 0 }, { sidebarVisible: true, confirmed: true }),
    { ok: false, error: "invalid_input" },
  );
  // 字段类型错、请求与当前值非严格对象。
  assert.deepEqual(
    prefs.resolveWrite({ sidebarVisible: false, revision: 0 }, { expectedRevision: "0", sidebarVisible: true, confirmed: true }),
    { ok: false, error: "invalid_input" },
  );
  assert.deepEqual(
    prefs.resolveWrite({ sidebarVisible: false, revision: 0 }, { expectedRevision: -1, sidebarVisible: true, confirmed: true }),
    { ok: false, error: "invalid_input" },
  );
  assert.deepEqual(
    prefs.resolveWrite({ sidebarVisible: false, revision: 0 }, { expectedRevision: 0, sidebarVisible: "true", confirmed: true }),
    { ok: false, error: "invalid_input" },
  );
  for (const badRequest of [null, "x", [], 42]) {
    assert.deepEqual(prefs.resolveWrite({ sidebarVisible: false, revision: 0 }, badRequest), { ok: false, error: "invalid_input" });
  }
  for (const badCurrent of [null, "x", [], {}, { revision: -1 }]) {
    assert.deepEqual(
      prefs.resolveWrite(badCurrent, { expectedRevision: 0, sidebarVisible: true, confirmed: true }),
      { ok: false, error: "invalid_input" },
    );
  }
});

test("createPreferences：缺文件回默认；读合法文件正确；注入 fs 抛错回默认（write 行为由 T023 追加用例覆盖）", () => {
  const dir = makeTempDir();
  try {
    const factory = prefs.createPreferences({ dataPath: dir });
    assert.equal(factory.path, path.join(dir, "community", "preferences.json"));
    hidden(factory.read());

    fs.mkdirSync(path.join(dir, "community"));
    fs.writeFileSync(factory.path, '{"sidebarVisible":true,"revision":5}');
    assert.deepEqual(factory.read(), { sidebarVisible: true, revision: 5, leftCollapsed: false });

    fs.writeFileSync(factory.path, "{");
    hidden(factory.read());

    fs.writeFileSync(factory.path, '{"sidebarVisible":false,"revision":2,"future":"keep"}');
    assert.deepEqual(factory.read(), { sidebarVisible: false, revision: 2, leftCollapsed: false, extra: { future: "keep" } });

    const throwingFs = { readFileSync() { throw new Error("injected failure"); } };
    hidden(prefs.createPreferences({ dataPath: dir, fs: throwingFs }).read());

    assert.throws(() => prefs.createPreferences(null), /options/);
    assert.throws(() => prefs.createPreferences({}), /dataPath/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("静态守卫：源码含字面量 sidebarVisible: false，无 eval/定时器/env/日志/参考仓引用", () => {
  const source = fs.readFileSync(MODULE_PATH, "utf8");
  // 与 gates.py guard(22) 同一正则。
  assert.match(source, /sidebarVisible["']?\s*:\s*false\b/);
  for (const banned of ["eval(", "new Function(", "shell: true", "setInterval(", "setTimeout(", "process.env", "console.log("]) {
    assert.ok(!source.includes(banned), `不得出现 ${banned}`);
  }
  assert.ok(!source.includes("elvisc06/antigravity-context-viewer"));
  assert.ok(!source.includes("#161"));
  // FIX-003（2027-01-02）：模块新增导出 resolvePatch（字段级 CAS 补丁决策纯函数），导出面断言同步——
  // 本卡唯一合法行为变更，其余守卫（banned 串、字面量正则）原样。
  assert.deepEqual(Object.keys(prefs).sort(), ["DEFAULTS", "createPreferences", "normalize", "parsePrefsText", "resolvePatch", "resolveWrite", "serializePrefs"]);
});

// ---------------------------------------------------------------------------
// T023 持久化追加用例（以下均为新增，T022 既有用例不再改动）。
// ---------------------------------------------------------------------------

test("write 成功：CAS 返回形状、read 复读一致、第二实例同值（重启保留）、权限 0o600", () => {
  const dir = makeTempDir();
  try {
    const store = prefs.createPreferences({ dataPath: dir });
    assert.deepEqual(
      store.write({ expectedRevision: 0, sidebarVisible: true, confirmed: true }),
      { ok: true, revision: 1, sidebarVisible: true, leftCollapsed: false },
    );
    assert.deepEqual(store.read(), { sidebarVisible: true, revision: 1, leftCollapsed: false });
    // 重启保留：全新 store 实例指向同一 dataPath，读到相同 sidebarVisible 与 revision。
    const reopened = prefs.createPreferences({ dataPath: dir });
    assert.deepEqual(reopened.read(), { sidebarVisible: true, revision: 1, leftCollapsed: false });
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(store.path).mode & 0o777, 0o600);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("conflict：expectedRevision 过期回 conflict 且不落盘；已有文件时字节不变", () => {
  const dir = makeTempDir();
  try {
    // 反例 1：文件尚不存在（current 为默认 revision 0），过期 expectedRevision → conflict，且目录都不创建。
    const fresh = prefs.createPreferences({ dataPath: dir });
    assert.deepEqual(
      fresh.write({ expectedRevision: 5, sidebarVisible: true, confirmed: true }),
      { ok: false, error: "conflict", current: { sidebarVisible: false, revision: 0, leftCollapsed: false } },
    );
    assert.equal(fs.existsSync(path.join(dir, "community")), false);

    // 反例 2：已有合法文件，过期请求 → conflict，磁盘逐字节不变。
    fs.mkdirSync(path.join(dir, "community"));
    fs.writeFileSync(fresh.path, '{"sidebarVisible":true,"revision":1}');
    const before = fs.readFileSync(fresh.path);
    assert.deepEqual(
      fresh.write({ expectedRevision: 0, sidebarVisible: false, confirmed: true }),
      { ok: false, error: "conflict", current: { sidebarVisible: true, revision: 1, leftCollapsed: false } },
    );
    assert.ok(fs.readFileSync(fresh.path).equals(before));
    // invalid_input 同样不落盘。
    assert.deepEqual(
      fresh.write({ expectedRevision: 1, sidebarVisible: "true", confirmed: true }),
      { ok: false, error: "invalid_input" },
    );
    assert.ok(fs.readFileSync(fresh.path).equals(before));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function failingFs(brokenMethod) {
  const mock = Object.assign({}, fs);
  mock[brokenMethod] = () => { throw new Error(`injected ${brokenMethod} failure`); };
  return mock;
}

test("写失败保留旧值：renameSync 抛错 → write_failed、旧文件逐字节不变、无临时文件残留", () => {
  const dir = makeTempDir();
  try {
    fs.mkdirSync(path.join(dir, "community"));
    const store = prefs.createPreferences({ dataPath: dir, fs: failingFs("renameSync") });
    fs.writeFileSync(store.path, '{"sidebarVisible":true,"revision":3}');
    const before = fs.readFileSync(store.path);
    assert.deepEqual(
      store.write({ expectedRevision: 3, sidebarVisible: false, confirmed: true }),
      { ok: false, error: "write_failed" },
    );
    assert.ok(fs.readFileSync(store.path).equals(before));
    assert.deepEqual(store.read(), { sidebarVisible: true, revision: 3, leftCollapsed: false });
    assert.deepEqual(fs.readdirSync(path.join(dir, "community")).sort(), ["preferences.json"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("写失败保留旧值：writeFileSync 抛错 → write_failed、旧文件逐字节不变、无临时文件残留", () => {
  const dir = makeTempDir();
  try {
    fs.mkdirSync(path.join(dir, "community"));
    const store = prefs.createPreferences({ dataPath: dir, fs: failingFs("writeFileSync") });
    fs.writeFileSync(store.path, '{"sidebarVisible":true,"revision":3}');
    const before = fs.readFileSync(store.path);
    assert.deepEqual(
      store.write({ expectedRevision: 3, sidebarVisible: false, confirmed: true }),
      { ok: false, error: "write_failed" },
    );
    assert.ok(fs.readFileSync(store.path).equals(before));
    assert.deepEqual(store.read(), { sidebarVisible: true, revision: 3, leftCollapsed: false });
    assert.deepEqual(fs.readdirSync(path.join(dir, "community")).sort(), ["preferences.json"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("目录不可写：write_failed 且旧文件原样（root 环境跳过，权限位模拟不生效）", (t) => {
  if (process.platform === "win32") {
    t.skip("Windows 上 chmod 目录只影响只读位、不改变可写性，无法用权限位模拟写失败");
    return;
  }
  if (process.getuid && process.getuid() === 0) {
    t.skip("root 不受目录权限位限制，此平台无法用只读目录模拟写失败");
    return;
  }
  const dir = makeTempDir();
  try {
    fs.mkdirSync(path.join(dir, "community"));
    const store = prefs.createPreferences({ dataPath: dir });
    fs.writeFileSync(store.path, '{"sidebarVisible":true,"revision":3}');
    const before = fs.readFileSync(store.path);
    fs.chmodSync(path.join(dir, "community"), 0o500);
    try {
      assert.deepEqual(
        store.write({ expectedRevision: 3, sidebarVisible: false, confirmed: true }),
        { ok: false, error: "write_failed" },
      );
      assert.ok(fs.readFileSync(store.path).equals(before));
      assert.deepEqual(fs.readdirSync(path.join(dir, "community")).sort(), ["preferences.json"]);
    } finally {
      fs.chmodSync(path.join(dir, "community"), 0o700);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("未知字段兼容：write 后 foo 保留在文件顶层；__proto__ 不进入文件内容", () => {
  const dir = makeTempDir();
  try {
    fs.mkdirSync(path.join(dir, "community"));
    const store = prefs.createPreferences({ dataPath: dir });
    // 磁盘上未知字段 foo 与危险键 __proto__ 并存：读时 extra 只含 foo，危险键被丢弃。
    fs.writeFileSync(store.path, '{"sidebarVisible":true,"revision":4,"foo":"bar","__proto__":{"x":1}}');
    assert.deepEqual(store.read(), { sidebarVisible: true, revision: 4, leftCollapsed: false, extra: { foo: "bar" } });
    assert.deepEqual(
      store.write({ expectedRevision: 4, sidebarVisible: false, confirmed: true }),
      { ok: true, revision: 5, sidebarVisible: false, leftCollapsed: false },
    );
    const text = fs.readFileSync(store.path, "utf8");
    const onDisk = JSON.parse(text);
    assert.equal(onDisk.sidebarVisible, false);
    assert.equal(onDisk.revision, 5);
    assert.equal(onDisk.foo, "bar");
    assert.ok(!text.includes('"__proto__"'), "产物 JSON 文本不得含 \"__proto__\"");
    // 写回后未知字段仍兼容可读。
    assert.deepEqual(store.read(), { sidebarVisible: false, revision: 5, leftCollapsed: false, extra: { foo: "bar" } });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("串行两次写：revision 单调 +1，恢复默认（false）同样递增", () => {
  const dir = makeTempDir();
  try {
    const store = prefs.createPreferences({ dataPath: dir });
    assert.deepEqual(
      store.write({ expectedRevision: 0, sidebarVisible: true, confirmed: true }),
      { ok: true, revision: 1, sidebarVisible: true, leftCollapsed: false },
    );
    assert.deepEqual(
      store.write({ expectedRevision: 1, sidebarVisible: false, confirmed: true }),
      { ok: true, revision: 2, sidebarVisible: false, leftCollapsed: false },
    );
    assert.deepEqual(store.read(), { sidebarVisible: false, revision: 2, leftCollapsed: false });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("单文件源：目录里只有 preferences.json、零临时文件；serializePrefs 键序稳定且丢危险键", () => {
  const dir = makeTempDir();
  try {
    const store = prefs.createPreferences({ dataPath: dir });
    store.write({ expectedRevision: 0, sidebarVisible: true, confirmed: true });
    assert.deepEqual(fs.readdirSync(path.join(dir, "community")), ["preferences.json"]);
    assert.equal(fs.readFileSync(store.path, "utf8"), '{"sidebarVisible":true,"revision":1,"leftCollapsed":false}');

    // 键序稳定：sidebarVisible、revision 在前，extra 其余按字母序展开在顶层。
    assert.equal(
      prefs.serializePrefs({ sidebarVisible: true, revision: 2, extra: { z: 1, a: 2 } }),
      '{"sidebarVisible":true,"revision":2,"leftCollapsed":false,"a":2,"z":1}',
    );
    assert.equal(prefs.serializePrefs({ sidebarVisible: false, revision: 0 }), '{"sidebarVisible":false,"revision":0,"leftCollapsed":false}');
    assert.equal(
      prefs.serializePrefs({ sidebarVisible: true, revision: 1, leftCollapsed: true }),
      '{"sidebarVisible":true,"revision":1,"leftCollapsed":true}',
    );
    assert.equal(
      prefs.serializePrefs({ sidebarVisible: true, revision: 1, extra: { nested: { a: 1 } } }),
      '{"sidebarVisible":true,"revision":1,"leftCollapsed":false,"nested":{"a":1}}',
    );
    // 危险键直接丢弃（只浅处理，绝不深合并）；深层的自有 __proto__ 值经 stringify 原样落盘但不在顶层。
    const polluted = JSON.parse('{"__proto__":{"x":1},"a":1,"constructor":2,"prototype":3}');
    const text = prefs.serializePrefs({ sidebarVisible: false, revision: 7, extra: polluted });
    assert.equal(text, '{"sidebarVisible":false,"revision":7,"leftCollapsed":false,"a":1}');
    assert.ok(!text.includes("__proto__") && !text.includes("constructor") && !text.includes("prototype"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// T057 追加：ui（布局偏好）服务级单测（A02 对 T045 的非阻断项——补齐与 ticker/quickIssue
// 同层级的服务级回归）。工具层（community_ui_prefs）的形状校验在 extension-community-tools。
// ---------------------------------------------------------------------------

test("ui 读缺省：无文件与坏形状按键归缺省 320；越界／非整数／字符串都按缺省，不抛出", () => {
  const dir = makeTempDir();
  try {
    const store = prefs.createPreferences({ dataPath: dir });
    assert.deepEqual(store.readUi(), { splitWidth: 320 }, "无文件回缺省");
    fs.mkdirSync(path.join(dir, "community"));
    fs.writeFileSync(store.path, '{"sidebarVisible":true,"revision":1,"ui":{"splitWidth":9999}}');
    assert.deepEqual(store.readUi(), { splitWidth: 320 }, "越界值按键归缺省（工具侧拒绝在先，这里是读坏档兜底）");
    fs.writeFileSync(store.path, '{"sidebarVisible":true,"revision":1,"ui":{"splitWidth":"400","columns":2}}');
    assert.deepEqual(store.readUi(), { splitWidth: 320 }, "非整数／未知键不采纳");
    fs.writeFileSync(store.path, '{"sidebarVisible":true,"revision":1,"ui":"wide"}');
    assert.deepEqual(store.readUi(), { splitWidth: 320 }, "ui 非对象回缺省");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ui 写入：严格补丁合并（其余键保留）；非法补丁 invalid_input 零写；与同文件其它键互不覆盖", () => {
  const dir = makeTempDir();
  try {
    const store = prefs.createPreferences({ dataPath: dir });
    fs.mkdirSync(path.join(dir, "community"));
    // 预置：侧栏偏好 + ticker + quickIssue
    fs.writeFileSync(store.path, '{"sidebarVisible":true,"revision":3,"ticker":{"folded":true,"paused":false,"speed":1.5},"quickIssue":7}');
    assert.deepEqual(
      store.updateUi({ splitWidth: 480 }),
      { ok: true, ui: { splitWidth: 480 } },
    );
    const onDisk = JSON.parse(fs.readFileSync(store.path, "utf8"));
    assert.deepEqual(onDisk.ui, { splitWidth: 480 }, "ui 落盘");
    assert.equal(onDisk.sidebarVisible, true, "侧栏偏好不被 ui 写覆盖");
    assert.equal(onDisk.revision, 3, "revision 不被 ui 写动");
    assert.deepEqual(onDisk.ticker, { folded: true, paused: false, speed: 1.5 }, "ticker 不丢");
    assert.equal(onDisk.quickIssue, 7, "quickIssue 不丢");
    // 非法补丁：越界／非整数／未知键／空补丁／非对象
    const before = fs.readFileSync(store.path);
    for (const patch of [{ splitWidth: 239 }, { splitWidth: 721 }, { splitWidth: 320.5 }, { splitWidth: "480" }, { columns: 2 }, {}, "wide", null]) {
      assert.deepEqual(store.updateUi(patch), { ok: false, error: "invalid_input" }, JSON.stringify(patch));
    }
    assert.ok(fs.readFileSync(store.path).equals(before), "非法补丁零写（逐字节不变）");
    assert.deepEqual(store.readUi(), { splitWidth: 480 }, "读回值不变");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ui 写失败保留旧值：renameSync 抛错 → write_failed、旧 ui 值逐字节保留、无临时文件残留", () => {
  const dir = makeTempDir();
  try {
    fs.mkdirSync(path.join(dir, "community"));
    const store = prefs.createPreferences({ dataPath: dir, fs: failingFs("renameSync") });
    fs.writeFileSync(store.path, '{"sidebarVisible":true,"revision":2,"ui":{"splitWidth":400}}');
    const before = fs.readFileSync(store.path);
    assert.deepEqual(store.updateUi({ splitWidth: 480 }), { ok: false, error: "write_failed" });
    assert.ok(fs.readFileSync(store.path).equals(before), "旧文件逐字节不变");
    assert.deepEqual(store.readUi(), { splitWidth: 400 }, "旧 ui 值保留");
    assert.deepEqual(fs.readdirSync(path.join(dir, "community")), ["preferences.json"], "无临时文件残留");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// T071（2026-12-29 参考对齐）：ticker 增 draft（弹幕草稿，字符串 ≤240，缺省空串；
// 超长或非串非法）。服务级回归与 ui 同层。
// ---------------------------------------------------------------------------

test("ticker draft 读缺省：无文件与坏形状 draft 归空串；≤240 原样带回；超长／非串读侧归空串，不抛出", () => {
  const dir = makeTempDir();
  try {
    const store = prefs.createPreferences({ dataPath: dir });
    assert.deepEqual(store.readTicker(), { folded: false, paused: false, speed: 1, draft: "" }, "无文件回缺省（draft 空串）");
    fs.mkdirSync(path.join(dir, "community"));
    fs.writeFileSync(store.path, '{"sidebarVisible":true,"revision":1,"ticker":{"draft":"草稿内容"}}');
    assert.deepEqual(store.readTicker().draft, "草稿内容", "合法 draft 原样带回");
    fs.writeFileSync(store.path, '{"sidebarVisible":true,"revision":1,"ticker":{"draft":' + JSON.stringify("长".repeat(241)) + '}}');
    assert.equal(store.readTicker().draft, "", "超 240 读侧归空串");
    fs.writeFileSync(store.path, '{"sidebarVisible":true,"revision":1,"ticker":{"draft":42}}');
    assert.equal(store.readTicker().draft, "", "非串读侧归空串");
    fs.writeFileSync(store.path, '{"sidebarVisible":true,"revision":1,"ticker":"fast"}');
    assert.deepEqual(store.readTicker(), { folded: false, paused: false, speed: 1, draft: "" }, "ticker 非对象整体回缺省");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ticker draft 写入：合法补丁合并落盘；恰 240 放行、241 拒；非串／未知键／空补丁 invalid_input 零写；同文件其它键互不覆盖", () => {
  const dir = makeTempDir();
  try {
    const store = prefs.createPreferences({ dataPath: dir });
    fs.mkdirSync(path.join(dir, "community"));
    fs.writeFileSync(store.path, '{"sidebarVisible":true,"revision":3,"quickIssue":7}');
    assert.deepEqual(
      store.updateTicker({ draft: "正在输入的弹幕…" }),
      { ok: true, ticker: { folded: false, paused: false, speed: 1, draft: "正在输入的弹幕…" } },
    );
    const onDisk = JSON.parse(fs.readFileSync(store.path, "utf8"));
    assert.deepEqual(onDisk.ticker, { folded: false, paused: false, speed: 1, draft: "正在输入的弹幕…" }, "draft 落盘");
    assert.equal(onDisk.sidebarVisible, true, "侧栏偏好不被 ticker 写覆盖");
    assert.equal(onDisk.quickIssue, 7, "quickIssue 不丢");
    assert.deepEqual(store.updateTicker({ draft: "长".repeat(240) }), { ok: true, ticker: { folded: false, paused: false, speed: 1, draft: "长".repeat(240) } }, "恰 240 放行");
    const before = fs.readFileSync(store.path);
    for (const patch of [{ draft: "长".repeat(241) }, { draft: 42 }, { draft: null }, { folded: "yes" }, { nope: 1 }, {}, "x", null]) {
      assert.deepEqual(store.updateTicker(patch), { ok: false, error: "invalid_input" }, JSON.stringify(String(patch)).slice(0, 30));
    }
    assert.ok(fs.readFileSync(store.path).equals(before), "非法补丁零写（逐字节不变）");
    assert.equal(store.readTicker().draft, "长".repeat(240), "读回值不变");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("静态守卫（T023 追加）：无凭证字样、无动态执行／定时器／env／日志；serializePrefs 已导出", () => {
  const source = fs.readFileSync(MODULE_PATH, "utf8");
  assert.match(source, /sidebarVisible["']?\s*:\s*false\b/);
  for (const banned of ["eval(", "new Function(", "shell: true", "setInterval(", "setTimeout(", "process.env", "console.log("]) {
    assert.ok(!source.includes(banned), `不得出现 ${banned}`);
  }
  assert.ok(!/token|secret|password|authorization/i.test(source), "不得出现凭证字样（不区分大小写）");
  assert.equal(typeof prefs.serializePrefs, "function");
});
