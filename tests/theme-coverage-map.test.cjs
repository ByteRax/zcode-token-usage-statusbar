"use strict";
/* A08（theme-r2 W1）：116 项覆盖分母守卫（05-COVERAGE「matrix.csv 逐字保留 M01–M36、48 项内容、
 * X01–X20、J01–J12」「不得删除行或修改分母」）。读仓库内固定锚 tests/fixtures/theme-r2/
 * （字节来源见该目录 FIXTURE-README.md；锚完整性 sha256 在 theme-parity-fixtures.test.cjs）：
 * - matrix 与 coverage 的 ID 各 116、集合相等且行序一致（防分母漂移、防删行）；
 * - ID 构成对账：M01–M36（36）＋ 五段扩展（weather/buddies/scenes/palettes/lights 共 48）＋
 *   X01–X20（20）＋ J01–J12（12）＝ 116；
 * - coverage.required 每行非空且只含 integration／unit／mac／win 四层（层名漂移即红）；
 * - coverage.owner 只能是 A01–A10，group 与 matrix 的「范围」列逐行一致；
 * - catalog ↔ matrix 互锁（锚内部自洽，不依赖 src）：五段 id 与对应前缀行一一对应，
 *   scenes 段行序＝catalog.scenes 序。
 * 本文件只守「分母与锚的结构」；ID → 测试用例的覆盖映射表由 A08 维护在证据目录
 * coverage-map.csv（E/agents/A08/），总表由主代理写。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const parity = require("./helpers/parity-fixture-load.cjs");

const FIXTURE_DIR = parity.FIXTURE_DIR;
const MATRIX_PATH = path.join(FIXTURE_DIR, "matrix.csv");
const COVERAGE_PATH = path.join(FIXTURE_DIR, "coverage.csv");
const CATALOG_PATH = path.join(FIXTURE_DIR, "catalog.json");
const LEGAL_LAYERS = new Set(["integration", "unit", "mac", "win"]);

/* 直接读仓库锚（不经 RAXBOX_* 覆盖：分母守卫钉的就是仓库内这份锚）。 */
function loadAnchor() {
  const matrix = parity.parseMatrixText(fs.readFileSync(MATRIX_PATH, "utf8"), MATRIX_PATH, "仓库固定锚");
  const covText = fs.readFileSync(COVERAGE_PATH, "utf8");
  const covLines = covText.split(/\r?\n/).filter((l) => l.trim() !== "");
  assert.match(covLines[0], /^ID,owner,required,group$/, "coverage.csv 表头漂移");
  const coverage = covLines.slice(1).map((line, i) => {
    const fields = line.split(",");
    assert.equal(fields.length, 4, `coverage.csv 第 ${i + 2} 行列数漂移：${line.slice(0, 80)}`);
    return { id: fields[0], owner: fields[1], required: fields[2], group: fields[3], line };
  });
  const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));
  return { matrix, coverage, catalog };
}

test("分母不变量：matrix 与 coverage 各 116 项、ID 集合相等、行序一致", () => {
  const { matrix, coverage } = loadAnchor();
  assert.equal(matrix.ids.length, 116, "matrix.csv 116 项（M36＋48＋X20＋J12）");
  assert.equal(coverage.length, 116, "coverage.csv 116 项");
  assert.deepEqual(coverage.map((r) => r.id), matrix.ids, "coverage 行序＝matrix 行序（两文件同包同源，错位即漂移）");
  assert.deepEqual(new Set(coverage.map((r) => r.id)).size, 116, "coverage ID 无重复");
  assert.deepEqual([...new Set(coverage.map((r) => r.id))].sort(), [...new Set(matrix.ids)].sort(), "coverage 的 ID 集合与 matrix 相等");
});

test("116 构成对账：M01–M36 ＋ 五段扩展 48 ＋ X01–X20 ＋ J01–J12", () => {
  const { matrix } = loadAnchor();
  const ids = matrix.ids;
  const mRows = ids.filter((id) => /^M\d+$/.test(id));
  const xRows = ids.filter((id) => /^X\d+$/.test(id));
  const jRows = ids.filter((id) => /^J\d+$/.test(id));
  const extRows = ids.filter((id) => /^(weather|buddies|scenes|palettes|lights)-/.test(id));
  const accounted = new Set([...mRows, ...xRows, ...jRows, ...extRows]);
  assert.equal(mRows.length, 36, "M01–M36 共 36 项");
  assert.equal(xRows.length, 20, "X01–X20 共 20 项");
  assert.equal(jRows.length, 12, "J01–J12 共 12 项");
  assert.equal(extRows.length, 48, "五段扩展共 48 项（8 天气＋6 伙伴＋14 场景＋10 配色＋10 光效）");
  assert.equal(accounted.size, 116, "四段并为 116、无编外 ID（历史措辞原样保留，含 M30/M36/X19 的「签名」字样行）");
});

test("coverage.required 合法：每行非空且只含 integration／unit／mac／win；owner 限 A01–A10", () => {
  const { coverage } = loadAnchor();
  for (const row of coverage) {
    const layers = row.required.split(" ").filter(Boolean);
    assert.ok(layers.length >= 1, `${row.id} required 层为空`);
    for (const layer of layers) {
      assert.ok(LEGAL_LAYERS.has(layer), `${row.id} 出现非法层「${layer}」（只允许 integration/unit/mac/win）`);
    }
    assert.match(row.owner, /^A\d{2}$/, `${row.id} owner「${row.owner}」不在 A01–A10 命名空间`);
  }
});

test("coverage.group 与 matrix「范围」列逐行一致（同包原件的内部互锁）", () => {
  const { matrix, coverage } = loadAnchor();
  const byId = new Map(matrix.rows.map((r) => [r.id, r]));
  for (const row of coverage) {
    assert.equal(row.group, byId.get(row.id).scope, `${row.id} 的 group 与 matrix 范围列不一致`);
  }
});

test("catalog ↔ matrix 五段互锁：id 一一对应、scenes 行序＝catalog.scenes 序（锚自洽，不依赖 src）", () => {
  const { matrix, catalog } = loadAnchor();
  const sections = [
    ["weather", "weather-", 8],
    ["buddies", "buddies-", 6],
    ["scenes", "scenes-", 14],
    ["palettes", "palettes-", 10],
    ["lights", "lights-", 10],
  ];
  const matrixIds = matrix.ids;
  for (const [section, prefix, count] of sections) {
    const catIds = catalog[section].map((r) => r.id);
    assert.equal(catIds.length, count, `catalog.${section} ${count} 项`);
    const matrixRows = matrixIds.filter((id) => id.startsWith(prefix));
    assert.equal(matrixRows.length, count, `matrix 的 ${prefix}* 行共 ${count} 项`);
    assert.deepEqual(matrixRows, catIds.map((id) => prefix + id), `matrix ${prefix}* 行序与集合＝catalog.${section}（含 ${prefix} 前缀）`);
  }
  assert.equal(catalog.weather.length + catalog.buddies.length + catalog.scenes.length + catalog.palettes.length + catalog.lights.length, 48,
    "catalog 五段合计 48 项（与 matrix 扩展行同分母）");
});
