"use strict";
/* 扩展集成钉（W4-A09；theme-r2 W1 A08 改造）：Obsidian 十配色／十光效 ↔ RaxBox catalog.json 对账
 * （06-ART「十款配色／十种光效」；08-VERIFY 扩展验证）。
 * - 配色三面对账：catalog.palettes（id／name／base／accent）↔ 15-palette-gen 的
 *   ZU_OBSIDIAN_PALETTE_BASES（基色逐字节＝设计侧锚）↔ obsidian.schema 的 palette2 枚举
 *   （IF-v2 §G 设置面，去 legacy 后的 id 序＝catalog 序）。hex 比较大小写不敏感（目录大写、
 *   源码大写，比较仍归一），但两侧都不得用非法 hex。
 * - 光效两面对账：catalog.lights 的 id 序 ↔ lightFx 枚举（去 legacy）↔ 14-light-fx draw() 分派链
 *   里的 `m === "<id>"` 模式集（代码级：每种光效都有真实渲染分支，不是只有注释）。
 * - 行为面（动静切换／高刷／后端回退／X17 两两组合）在 theme-pack-obsidian-lights／-palettes 套件，
 *   本文件只钉「目录、schema 与实现不说三套话」。
 * 对账材料（tests/helpers/parity-fixture-load.cjs）：缺省解析仓库内固定锚
 * tests/fixtures/theme-r2/catalog.json（path.join(__dirname, …)，与 cwd／HOME 无关，CI 不依赖
 * 工作包存在）；RAXBOX_CATALOG 环境变量可显式覆盖以还原旧对账，但覆盖路径或锚坏、缺件、空、
 * 重复、损坏一律失败——已删除个人 Downloads 回退与条件 skip（01-REVIEW「P1 可复现」）。
 * 负向与可移植性钉见 theme-parity-fixtures.test.cjs；锚字节来源见 tests/fixtures/theme-r2/FIXTURE-README.md。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const parity = require("./helpers/parity-fixture-load.cjs");

const ROOT = path.resolve(__dirname, "..");
const pack = require("./helpers/theme-pack-load.cjs");

/* 15-palette-gen.js 的基色表（bare vm：该分片无 DOM 依赖，纯 var 声明＋纯函数）。 */
function loadPaletteBases() {
  const sb = {};
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src", "theme-pack", "obsidian", "15-palette-gen.js"), "utf8"),
    sb, { filename: "obsidian/15-palette-gen.js" });
  const bases = sb.ZU_OBSIDIAN_PALETTE_BASES;
  if (!bases || typeof bases !== "object") throw new Error("ZU_OBSIDIAN_PALETTE_BASES lost");
  return bases;
}
const HEX_OK = (s) => typeof s === "string" && /^#[0-9a-fA-F]{6}$/.test(s);
const normHex = (s) => String(s).toLowerCase();

test("十配色三面对账：catalog.palettes ↔ ZU_OBSIDIAN_PALETTE_BASES ↔ palette2 枚举（id 序／名／base／accent）", () => {
  const catalog = parity.loadCatalog();
  const bases = loadPaletteBases();
  const spec = pack.packSettingsSpecOf("obsidian");
  const enumIds = spec.fields.palette2.values.filter((v) => v !== "legacy");
  const catIds = catalog.palettes.map((p) => p.id);
  assert.equal(catalog.palettes.length, 10, "catalog 十配色");
  assert.equal(enumIds.length, 10, "palette2 枚举去 legacy 后十项（IF-v2 §G）");
  assert.deepEqual(enumIds, catIds, "schema 枚举 id 序＝catalog 序（新用户按目录序预览）");
  assert.deepEqual(Object.keys(bases), catIds, "palette-gen 基色表 id 序＝catalog 序");
  for (const row of catalog.palettes) {
    const def = bases[row.id];
    assert.ok(def, "palette-gen 有该 id： " + row.id);
    assert.equal(def.name, row.name, row.id + " 名一致");
    assert.ok(HEX_OK(row.base) && HEX_OK(row.accent), row.id + " catalog hex 合法");
    assert.ok(HEX_OK(def.base) && HEX_OK(def.accent), row.id + " palette-gen hex 合法");
    assert.equal(normHex(def.base), normHex(row.base), row.id + " base 基色逐字一致（设计侧锚）");
    assert.equal(normHex(def.accent), normHex(row.accent), row.id + " accent 一致");
  }
  /* 反向钉：基色表不得夹带 catalog 外的 id（六款旧配色不进 palette2 新面）。 */
  for (const id of Object.keys(bases)) assert.ok(catIds.includes(id), "palette-gen 无 catalog 外 id：" + id);
});

test("十光效两面对账：catalog.lights ↔ lightFx 枚举 ↔ 14-light-fx draw() 分派的 m=== 模式集", () => {
  const catalog = parity.loadCatalog();
  const spec = pack.packSettingsSpecOf("obsidian");
  const enumIds = spec.fields.lightFx.values.filter((v) => v !== "legacy");
  const catIds = catalog.lights.map((l) => l.id);
  assert.equal(catalog.lights.length, 10, "catalog 十光效");
  assert.equal(enumIds.length, 10, "lightFx 枚举去 legacy 后十项（IF-v2 §G）");
  assert.deepEqual(enumIds, catIds, "schema 枚举 id 序＝catalog 序");

  const fxSource = fs.readFileSync(path.join(ROOT, "src", "theme-pack", "obsidian", "14-light-fx.js"), "utf8");
  const drawn = [...new Set([...fxSource.matchAll(/(^|[^a-zA-Z0-9_])m === "([a-z]+)"/g)].map((m) => m[2]))];
  assert.deepEqual(drawn.sort(), [...catIds].sort(), "draw() 分派的模式集＝catalog 光效集（每个 id 都有渲染分支、无编外分支）");
});
