"use strict";
/* 扩展集成钉（W4-A09）：FrostRink 场景注册表 ↔ RaxBox catalog.json 对账（05-RINK 场景清单；
 * 08-VERIFY「扩展验证」：matrix 扩展项要能对到仓库内的真实定义面）。
 * - ZU_FR_SCENE_DEFS（src/theme-pack/frostrink/17-scene-registry.js，IF-v1 §8 单一无副作用注册点）
 *   的 14 项与 catalog.scenes 逐项相等：id／seconds／fps，且顺序一致——A05 播放列表槽位
 *   plNNScene 的 0..13 下标即这份顺序，顺序错位＝槽位选择静默换场。（显示名不作逐字对账：注册表
 *   用短 UI 名「风筝／滑冰」，catalog 用全名「放风筝／花样滑冰」，差异已单独报告所属方。）
 * - catalog.scenes 的 id 集与 matrix.csv 的 scenes-* 扩展行一一对应（清单互锁：catalog 漏场或
 *   matrix 漏项都在此暴露）。
 * - 行为面（两轮场景／预览动作／缩放／切场／解冻，proof 判据）不在本文件：工厂级覆盖在
 *   theme-pack-frostrink-scenes-w2／-w4 与 A06 场景套件，这里只钉「注册表与目录不说两套话」。
 * catalog／matrix 路径：RAXBOX_CATALOG／RAXBOX_MATRIX 环境变量可覆盖，缺省用工作包绝对路径；
 * 两处都不可达时条件 skip（注明条件，不算通过）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const REG_PATH = path.join(ROOT, "src", "theme-pack", "frostrink", "17-scene-registry.js");
const CATALOG_CANDIDATES = [process.env.RAXBOX_CATALOG, "/Users/hmey/Downloads/RaxBox/catalog.json"].filter(Boolean);
const MATRIX_CANDIDATES = [process.env.RAXBOX_MATRIX, "/Users/hmey/Downloads/RaxBox/matrix.csv"].filter(Boolean);

const catalogPath = CATALOG_CANDIDATES.find((p) => fs.existsSync(p)) || null;
const matrixPath = MATRIX_CANDIDATES.find((p) => fs.existsSync(p)) || null;
const SKIP_MSG = "工作包 catalog.json／matrix.csv 不可达（设 RAXBOX_CATALOG／RAXBOX_MATRIX 或恢复 " +
  CATALOG_CANDIDATES[CATALOG_CANDIDATES.length - 1] + "）——对账无从做起";

/* 注册表纯数据装载（17-scene-registry.js 无副作用，bare vm 直载读表）。 */
function loadSceneDefs() {
  const sb = {};
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(REG_PATH, "utf8"), sb, { filename: "frostrink/17-scene-registry.js" });
  const defs = sb.ZU_FR_SCENE_DEFS;
  if (!Array.isArray(defs) || !defs.length) throw new Error("ZU_FR_SCENE_DEFS lost or empty");
  return defs;
}
function loadCatalog() { return JSON.parse(fs.readFileSync(catalogPath, "utf8")); }

test("场景注册表与 catalog.scenes 全量对账：14 项 id／seconds／fps 逐项相等且顺序一致", { skip: catalogPath ? false : SKIP_MSG }, () => {
  const defs = loadSceneDefs();
  const catalog = loadCatalog().scenes;
  assert.equal(defs.length, 14, "注册表 14 项（A05 播放列表槽位 0..13 的下标面）");
  assert.equal(catalog.length, 14, "catalog.scenes 14 项");
  defs.forEach((def, i) => {
    const row = catalog[i];
    assert.equal(def.id, row.id, `第 ${i} 项 id 顺序一致（槽位下标序）：${def.id} vs ${row.id}`);
    assert.equal(def.seconds, row.seconds, `${def.id} 轮换时长与 catalog 一致`);
    assert.equal(def.fps, row.fps, `${def.id} 活跃帧率上限与 catalog 一致`);
    assert.equal(typeof def.factory, "string", `${def.id} 有工厂键`);
    assert.equal(def.factory, row.id, `${def.id} 工厂键＝场景 id`);
  });
  /* defs 来自 bare vm 上下文（另一 realm 的 Array），deepStrictEqual 比原型会误判——先落成主世界纯数据 */
  assert.deepEqual(JSON.parse(JSON.stringify(defs.map((d) => d.id))), catalog.map((c) => c.id), "id 序列全等（含 14 项外无多余）");
});

test("catalog.scenes 与 matrix.csv 的 scenes-* 扩展行一一对应（清单互锁）", { skip: catalogPath && matrixPath ? false : SKIP_MSG }, () => {
  const ids = loadCatalog().scenes.map((s) => s.id);
  const matrixIds = fs.readFileSync(matrixPath, "utf8").split(/\r?\n/).slice(1)
    .map((line) => (line.match(/^scenes-([a-z0-9]+),/) || [])[1]).filter(Boolean);
  assert.deepEqual(matrixIds, ids, "matrix.csv 的 scenes-* 行序＝catalog.scenes id 序（68 扩展项的 scenes 段不缺项）");
});
