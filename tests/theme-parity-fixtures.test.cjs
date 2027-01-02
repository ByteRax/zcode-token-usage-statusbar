"use strict";
/* A08（theme-r2 W1）：对账材料装载契约的负向与可移植性钉（05-COVERAGE「执行」第 1 条、
 * 01-REVIEW「P1 可复现」）。钉的是两份 parity 测试（theme-pack-scene-catalog-parity／
 * theme-palettes-lights-parity）共用的装载逻辑 tests/helpers/parity-fixture-load.cjs：
 * - 显式覆盖路径（RAXBOX_CATALOG／RAXBOX_MATRIX）坏、缺件、空、重复、损坏、重排、字段漂移
 *   一律**失败**（非零退出）而不是 skip——缺省锚 tests/fixtures/theme-r2/ 缺失同样失败；
 * - 干净环境（无 RAXBOX_*、cwd 无关）下两份 parity 必须 PASS 且零 skip（CI 不得依赖工作包
 *   或个人 Downloads 存在）；Windows 换行（CRLF）与 win32 风格路径组合在本机模拟，真 win
 *   属 BLOCKED（无设备，见 A08 报告）；
 * - 源级守卫：parity 与装载器不得再出现个人绝对路径（/Users/、Downloads）、不得有条件 skip、
 *   路径必须 path.join(__dirname, …) 组合（防「把 Downloads 回退加回来」的回归）；
 * - 锚完整性：三个 fixture 的 sha256 必须与 FIXTURE-README.md 登记值逐字节一致（锚被改动
 *   而未走更新流程即红）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");

const parity = require("./helpers/parity-fixture-load.cjs");

const FIXTURE_DIR = parity.FIXTURE_DIR;
const SCENE_PARITY = path.join(__dirname, "theme-pack-scene-catalog-parity.test.cjs");
const PALETTE_PARITY = path.join(__dirname, "theme-palettes-lights-parity.test.cjs");
const BOTH_PARITY = [SCENE_PARITY, PALETTE_PARITY];
const LOADER_SRC = path.join(__dirname, "helpers", "parity-fixture-load.cjs");
const README_PATH = path.join(FIXTURE_DIR, "FIXTURE-README.md");

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "theme-parity-fixtures-"));
test.after(() => { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); });

function caseDir(name) {
  const p = path.join(TMP_ROOT, name);
  fs.mkdirSync(p, { recursive: true });
  return p;
}
function withEnv(extra, fn) {
  const savedCat = process.env.RAXBOX_CATALOG;
  const savedMat = process.env.RAXBOX_MATRIX;
  const set = (k, v) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  set("RAXBOX_CATALOG", extra.RAXBOX_CATALOG);
  set("RAXBOX_MATRIX", extra.RAXBOX_MATRIX);
  try {
    fn();
  } finally {
    set("RAXBOX_CATALOG", savedCat);
    set("RAXBOX_MATRIX", savedMat);
  }
}
/* 无 RAXBOX_* 的基线 env（子进程用；不继承外层覆盖，也不携带外层 test runner 的
 * NODE_TEST_CONTEXT——否则孙进程 --test 判定「递归 run」直接跳过文件）。 */
function baseEnv(extra) {
  const env = { ...process.env };
  delete env.RAXBOX_CATALOG;
  delete env.RAXBOX_MATRIX;
  delete env.NODE_TEST_CONTEXT;
  return Object.assign(env, extra || {});
}
/* 以 cwd=os.tmpdir()（与仓库无关）跑 parity：{ code, out, pass, fail, skipped }。 */
function runParity(files, extraEnv) {
  const r = spawnSync(process.execPath, ["--test", ...files], {
    cwd: os.tmpdir(),
    env: baseEnv(extraEnv),
    encoding: "utf8",
    timeout: 60000,
  });
  const out = String(r.stdout || "") + String(r.stderr || "");
  const num = (label) => {
    const m = new RegExp(`^ℹ ${label} (\\d+)$`, "m").exec(out);
    return m ? Number(m[1]) : -1;
  };
  return { code: r.status, signal: r.signal, out, pass: num("pass"), fail: num("fail"), skipped: num("skipped") };
}
function assertSummaryRan(r, label) {
  assert.notEqual(r.pass, -1, `${label}：node --test 摘要缺失（signal=${r.signal}）\n${r.out.slice(-2000)}`);
}
function writeFixtureCopy(dir, fileName, transform) {
  const raw = fs.readFileSync(path.join(FIXTURE_DIR, fileName), "utf8");
  const p = path.join(dir, fileName);
  fs.writeFileSync(p, transform ? transform(raw) : raw);
  return p;
}
function mutateCatalog(dir, mutate) {
  return writeFixtureCopy(dir, "catalog.json", (raw) => {
    const catalog = JSON.parse(raw);
    mutate(catalog);
    return JSON.stringify(catalog, null, 2);
  });
}

/* ---------- 源级守卫：个人路径回退与条件 skip 不得回归 ---------- */

test("源级守卫：两份 parity 与装载器无 /Users/ 绝对路径、无 Downloads 引用、路径经 path.join 组合", () => {
  for (const [label, p] of [["scene parity", SCENE_PARITY], ["palette parity", PALETTE_PARITY], ["loader", LOADER_SRC]]) {
    const src = fs.readFileSync(p, "utf8");
    assert.equal(src.includes("/Users/"), false, `${label} 含个人绝对路径 /Users/（01-REVIEW P1 可复现）`);
    assert.equal(/Downloads[\\/]/.test(src), false, `${label} 引用个人目录的 Downloads 路径（CI 不得依赖工作包）`);
    if (label !== "loader") {
      assert.match(src, /require\("\.\/helpers\/parity-fixture-load\.cjs"\)/, `${label} 必须经共用装载器取材料`);
      assert.equal(/\bskip:\s/.test(src), false, `${label} 不得再有条件 skip 选项`);
    }
  }
  const loader = fs.readFileSync(LOADER_SRC, "utf8");
  assert.match(loader, /path\.join\(__dirname/, "装载器锚路径必须由 __dirname 组合（与 cwd 无关）");
  assert.equal(loader.includes("+ \"/\""), false, "装载器不得手工拼路径分隔符（win32 兼容）");
});

/* ---------- 装载器单元钉：默认锚解析＋覆盖路径坏/缺件/空/重复/损坏 ---------- */

test("装载器默认解析仓库锚：无环境变量时取 tests/fixtures/theme-r2/，且与 cwd 无关", () => {
  withEnv({ RAXBOX_CATALOG: undefined, RAXBOX_MATRIX: undefined }, () => {
    assert.equal(parity.resolvePath(parity.CATALOG_ENV, "catalog.json").p, path.join(FIXTURE_DIR, "catalog.json"));
    const catalog = parity.loadCatalog();
    assert.deepEqual(
      [catalog.weather.length, catalog.buddies.length, catalog.scenes.length, catalog.palettes.length, catalog.lights.length],
      [8, 6, 14, 10, 10], "锚 catalog：8 天气、6 伙伴、14 场景、10 配色、10 光效");
    assert.equal(parity.loadMatrix().ids.length, 116, "锚 matrix：116 项");
  });
});

test("装载器：RAXBOX_* 置空字符串视同未设（仍走仓库锚，不当作路径失败）", () => {
  withEnv({ RAXBOX_CATALOG: "", RAXBOX_MATRIX: "" }, () => {
    assert.equal(parity.resolvePath(parity.CATALOG_ENV, "catalog.json").source.includes("仓库固定锚"), true);
  });
});

test("装载器：好覆盖（锚副本）可整份替换材料并读出同内容", () => {
  const dir = caseDir("good-override");
  withEnv({
    RAXBOX_CATALOG: writeFixtureCopy(dir, "catalog.json"),
    RAXBOX_MATRIX: writeFixtureCopy(dir, "matrix.csv"),
  }, () => {
    assert.equal(parity.loadCatalog().scenes.length, 14);
    assert.equal(parity.loadMatrix().ids.length, 116);
    assert.equal(parity.loadMatrix().source.includes("环境变量覆盖"), true);
  });
});

test("装载器负向：覆盖路径缺件／空／损坏／结构缺段／段内重复 id 各自抛错且点名路径", () => {
  const dir = caseDir("bad-catalog");
  const missing = path.join(dir, "missing.json");
  const empty = path.join(dir, "empty.json");
  const corrupt = path.join(dir, "corrupt.json");
  const noSections = path.join(dir, "no-sections.json");
  const dupId = mutateCatalog(dir, (c) => { c.scenes[1].id = c.scenes[0].id; });
  fs.writeFileSync(empty, "");
  fs.writeFileSync(corrupt, "{ not json");
  fs.writeFileSync(noSections, "{}");
  withEnv({ RAXBOX_CATALOG: missing, RAXBOX_MATRIX: undefined }, () => {
    assert.throws(() => parity.loadCatalog(), (err) => {
      assert.match(err.message, /不可读/);
      assert.match(err.message, /不回退个人路径/);
      assert.ok(err.message.includes(missing), "错误必须点名覆盖路径本身（不许静默换候选）");
      return true;
    }, "缺件（路径不存在）必须失败");
  });
  withEnv({ RAXBOX_CATALOG: empty, RAXBOX_MATRIX: undefined }, () => {
    assert.throws(() => parity.loadCatalog(), /为空文件/, "空文件必须失败");
  });
  withEnv({ RAXBOX_CATALOG: corrupt, RAXBOX_MATRIX: undefined }, () => {
    assert.throws(() => parity.loadCatalog(), /损坏/, "损坏 JSON 必须失败");
  });
  withEnv({ RAXBOX_CATALOG: noSections, RAXBOX_MATRIX: undefined }, () => {
    assert.throws(() => parity.loadCatalog(), /catalog\.weather 缺件/, "结构缺段必须失败");
  });
  withEnv({ RAXBOX_CATALOG: dupId, RAXBOX_MATRIX: undefined }, () => {
    assert.throws(() => parity.loadCatalog(), /scenes 重复 id/, "段内重复 id 必须失败");
  });
});

test("装载器负向：matrix 覆盖路径缺件／空／表头漂移／列数漂移／重复 ID 各自抛错", () => {
  const dir = caseDir("bad-matrix");
  const missing = path.join(dir, "missing.csv");
  const empty = path.join(dir, "empty.csv");
  const headerDrift = path.join(dir, "header.csv");
  const colDrift = path.join(dir, "cols.csv");
  const dup = path.join(dir, "dup.csv");
  fs.writeFileSync(empty, "   \n");
  fs.writeFileSync(headerDrift, "id,范围,执行,判据\nM01,组合,x,y\n");
  fs.writeFileSync(colDrift, "ID,范围,执行,判据\nM01,组合,x,y,多余\n");
  const raw = fs.readFileSync(path.join(FIXTURE_DIR, "matrix.csv"), "utf8");
  const lines = raw.split(/\r?\n/);
  const firstData = lines[1];
  fs.writeFileSync(dup, lines[0] + "\n" + firstData + "\n" + firstData + "\n");
  const bad = (p, re, msg) => withEnv({ RAXBOX_CATALOG: undefined, RAXBOX_MATRIX: p }, () => {
    assert.throws(() => parity.loadMatrix(), re, msg);
  });
  bad(missing, /不可读/, "matrix 覆盖缺件必须失败");
  bad(empty, /为空文件/, "matrix 空文件必须失败");
  bad(headerDrift, /表头漂移/, "表头漂移必须失败");
  bad(colDrift, /列数漂移/, "半角逗号列数漂移必须失败");
  bad(dup, /重复 ID「M01」/, "重复 ID 必须失败");
});

/* ---------- 行为钉（spawn 两份 parity）：坏材料必须失败而非 skip；干净环境必须 PASS ---------- */

test("行为钉：干净环境（无 RAXBOX_*、cwd=/tmp）下两份 parity 全 PASS 且零 skip（CI 口径）", () => {
  const r = runParity(BOTH_PARITY, {});
  assert.equal(r.code, 0, `干净环境必须退出 0（signal=${r.signal}）\n${r.out.slice(-2000)}`);
  assertSummaryRan(r, "干净环境");
  assert.equal(r.fail, 0, "干净环境零失败");
  assert.equal(r.skipped, 0, "干净环境零 skip（条件 skip 即回归 P1 可复现）");
  assert.equal(r.pass, 4, "两份 parity 共 4 项");
});

test("行为钉：好覆盖（CRLF 换行模拟 Windows 版 fixture）下两份 parity 全 PASS", () => {
  const dir = caseDir("crlf-override");
  const crlf = (raw) => raw.replace(/\r?\n/g, "\r\n");
  const r = runParity(BOTH_PARITY, {
    RAXBOX_CATALOG: writeFixtureCopy(dir, "catalog.json", crlf),
    RAXBOX_MATRIX: writeFixtureCopy(dir, "matrix.csv", crlf),
  });
  assert.equal(r.code, 0, `CRLF 版材料必须能过（win32 换行模拟；signal=${r.signal}）\n${r.out.slice(-2000)}`);
  assertSummaryRan(r, "CRLF 覆盖");
  assert.equal(r.skipped, 0, "CRLF 也不许 skip");
  assert.equal(r.pass, 4);
});

test("行为钉：覆盖路径缺件 → 两份 parity 全失败、零 skip，且输出点名覆盖路径、无 Downloads 回退", () => {
  const missing = path.join(caseDir("spawn-missing"), "nope.json");
  const r = runParity(BOTH_PARITY, { RAXBOX_CATALOG: missing });
  assert.notEqual(r.code, 0, "缺件覆盖必须非零退出（fail 而非 skip）");
  assertSummaryRan(r, "缺件覆盖");
  assert.equal(r.skipped, 0, "缺件覆盖零 skip");
  assert.equal(r.fail, 4, "4 项全部失败（装载器在用例体内抛错）");
  assert.ok(r.out.includes(missing), "输出点名覆盖路径");
  assert.equal(r.out.includes("/Users/hmey/Downloads"), false, "绝不回退个人 Downloads");
});

test("行为钉：覆盖路径空文件 → 两份 parity 全失败、零 skip", () => {
  const empty = path.join(caseDir("spawn-empty"), "empty.json");
  fs.writeFileSync(empty, "");
  const r = runParity(BOTH_PARITY, { RAXBOX_CATALOG: empty });
  assert.notEqual(r.code, 0, "空覆盖必须失败");
  assertSummaryRan(r, "空覆盖");
  assert.equal(r.skipped, 0);
  assert.equal(r.fail, 4);
});

test("行为钉：覆盖路径损坏 JSON → 两份 parity 全失败、零 skip", () => {
  const corrupt = path.join(caseDir("spawn-corrupt"), "corrupt.json");
  fs.writeFileSync(corrupt, "{ not json");
  const r = runParity(BOTH_PARITY, { RAXBOX_CATALOG: corrupt });
  assert.notEqual(r.code, 0, "损坏覆盖必须失败");
  assertSummaryRan(r, "损坏覆盖");
  assert.equal(r.skipped, 0);
  assert.equal(r.fail, 4);
});

test("行为钉：catalog 场景重排（对不上注册表槽位序）→ scene parity 失败、零 skip", () => {
  const dir = caseDir("spawn-reorder");
  const p = mutateCatalog(dir, (c) => { [c.scenes[0], c.scenes[1]] = [c.scenes[1], c.scenes[0]]; });
  const r = runParity([SCENE_PARITY], { RAXBOX_CATALOG: p });
  assert.notEqual(r.code, 0, "场景重排必须失败");
  assertSummaryRan(r, "场景重排");
  assert.equal(r.skipped, 0);
  assert.ok(r.fail >= 1);
});

test("行为钉：catalog 字段漂移（hockey.seconds 28→29）→ scene parity 失败、零 skip", () => {
  const dir = caseDir("spawn-drift");
  const p = mutateCatalog(dir, (c) => { c.scenes.find((s) => s.id === "hockey").seconds = 29; });
  const r = runParity([SCENE_PARITY], { RAXBOX_CATALOG: p });
  assert.notEqual(r.code, 0, "字段漂移必须失败");
  assertSummaryRan(r, "字段漂移");
  assert.equal(r.skipped, 0);
  assert.ok(r.fail >= 1);
});

test("行为钉：catalog 配色字段漂移（obsidian21.base 换色）→ palettes parity 失败、零 skip", () => {
  const dir = caseDir("spawn-pal-drift");
  const p = mutateCatalog(dir, (c) => { c.palettes.find((x) => x.id === "obsidian21").base = "#111215"; });
  const r = runParity([PALETTE_PARITY], { RAXBOX_CATALOG: p });
  assert.notEqual(r.code, 0, "配色漂移必须失败");
  assertSummaryRan(r, "配色漂移");
  assert.equal(r.skipped, 0);
  assert.ok(r.fail >= 1);
});

test("行为钉：matrix 丢一条 scenes-* 行 → scene parity 清单互锁失败、零 skip", () => {
  const dir = caseDir("spawn-matrix-drop");
  const p = writeFixtureCopy(dir, "matrix.csv", (raw) =>
    raw.split(/\r?\n/).filter((line) => !line.startsWith("scenes-hockey,")).join("\n"));
  const r = runParity([SCENE_PARITY], { RAXBOX_MATRIX: p });
  assert.notEqual(r.code, 0, "matrix 缺项必须失败");
  assertSummaryRan(r, "matrix 缺项");
  assert.equal(r.skipped, 0);
  assert.ok(r.fail >= 1);
});

test("行为钉：matrix scenes-* 行重排 → scene parity 清单互锁失败、零 skip", () => {
  const dir = caseDir("spawn-matrix-reorder");
  const p = writeFixtureCopy(dir, "matrix.csv", (raw) => {
    const lines = raw.split(/\r?\n/);
    const i = lines.findIndex((l) => l.startsWith("scenes-hockey,"));
    const j = lines.findIndex((l) => l.startsWith("scenes-fishing,"));
    [lines[i], lines[j]] = [lines[j], lines[i]];
    return lines.join("\n");
  });
  const r = runParity([SCENE_PARITY], { RAXBOX_MATRIX: p });
  assert.notEqual(r.code, 0, "matrix 重排必须失败");
  assertSummaryRan(r, "matrix 重排");
  assert.equal(r.skipped, 0);
  assert.ok(r.fail >= 1);
});

/* ---------- 锚完整性：fixture 字节必须与 FIXTURE-README.md 的 sha256 登记一致 ---------- */

test("锚完整性：catalog.json／matrix.csv／coverage.csv 的 sha256 与 FIXTURE-README.md 登记值一致", () => {
  const readme = fs.readFileSync(README_PATH, "utf8");
  const table = new Map();
  for (const m of readme.matchAll(/^([0-9a-f]{64})  (catalog\.json|matrix\.csv|coverage\.csv)$/gm)) {
    table.set(m[2], m[1]);
  }
  assert.deepEqual([...table.keys()].sort(), ["catalog.json", "coverage.csv", "matrix.csv"],
    "FIXTURE-README.md 必须登记全部三个 fixture 的 sha256（64位小写hex＋两空格＋文件名）");
  for (const [name, expected] of table) {
    const actual = crypto.createHash("sha256").update(fs.readFileSync(path.join(FIXTURE_DIR, name))).digest("hex");
    assert.equal(actual, expected, `${name} 与 FIXTURE-README.md 登记值不符——锚被改动而未走更新流程`);
  }
});
