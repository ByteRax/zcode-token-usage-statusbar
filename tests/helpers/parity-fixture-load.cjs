"use strict";
/* A08（theme-r2 W1）：两份 parity 测试共用的对账材料装载逻辑（01-REVIEW「P1 可复现」、
 * 05-COVERAGE「执行」第 1 条）。
 * 解析顺序：
 * 1. RAXBOX_CATALOG／RAXBOX_MATRIX 显式覆盖（还原旧对账时用）；置为非空字符串即生效。
 * 2. 缺省解析仓库内固定锚 tests/fixtures/theme-r2/（path.join(__dirname, …)，与 cwd／HOME 无关，
 *    CI 不依赖工作包或个人目录存在）。
 * 契约：显式覆盖路径或锚**坏、缺件、空、重复、损坏**一律抛错（测试失败）——绝不回退个人
 * Downloads 路径，绝不条件 skip。负向钉见 tests/theme-parity-fixtures.test.cjs。
 * 锚的字节来源与更新流程见 tests/fixtures/theme-r2/FIXTURE-README.md；禁止从 src/ 注册表反向
 * 生成锚。 */
const fs = require("node:fs");
const path = require("node:path");

const FIXTURE_DIR = path.join(__dirname, "..", "fixtures", "theme-r2");
const CATALOG_ENV = "RAXBOX_CATALOG";
const MATRIX_ENV = "RAXBOX_MATRIX";
const CATALOG_SECTIONS = ["weather", "buddies", "scenes", "palettes", "lights"];

/* 解析材料路径：返回 { p, source }，source 用于错误信息点名材料来自覆盖还是仓库锚。 */
function resolvePath(envVar, fileName) {
  const override = process.env[envVar];
  if (typeof override === "string" && override !== "") {
    return { p: override, source: `${envVar} 环境变量覆盖` };
  }
  return { p: path.join(FIXTURE_DIR, fileName), source: `仓库固定锚 tests/fixtures/theme-r2/${fileName}` };
}

function readText(p, source) {
  let text;
  try {
    text = fs.readFileSync(p, "utf8");
  } catch (err) {
    throw new Error(`对账材料不可读（${source}）：${p} —— ${err.code || err.message}` +
      `；覆盖路径坏/缺件一律失败，不回退个人路径、不 skip（05-COVERAGE 执行1）`);
  }
  if (!text.trim()) throw new Error(`对账材料为空文件（${source}）：${p}`);
  return text;
}

/* catalog.json：JSON 解析＋五段结构校验（段在、行有字符串 id、段内 id 不重复）。 */
function validateCatalog(catalog, p, source) {
  if (!catalog || typeof catalog !== "object" || Array.isArray(catalog)) {
    throw new Error(`catalog.json 顶层不是对象（${source}）：${p}`);
  }
  for (const section of CATALOG_SECTIONS) {
    const rows = catalog[section];
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new Error(`catalog.${section} 缺件或为空（${source}）：${p}`);
    }
    const seen = new Set();
    for (const row of rows) {
      if (!row || typeof row !== "object" || typeof row.id !== "string" || row.id === "") {
        throw new Error(`catalog.${section} 有行缺字符串 id（${source}）：${p}`);
      }
      if (seen.has(row.id)) throw new Error(`catalog.${section} 重复 id「${row.id}」（${source}）：${p}`);
      seen.add(row.id);
    }
  }
}

function loadCatalog() {
  const { p, source } = resolvePath(CATALOG_ENV, "catalog.json");
  const text = readText(p, source);
  let catalog;
  try {
    catalog = JSON.parse(text);
  } catch (err) {
    throw new Error(`catalog.json 损坏（${source}）：${p} —— JSON 解析失败：${err.message}`);
  }
  validateCatalog(catalog, p, source);
  return catalog;
}

/* matrix.csv：行解析（容忍 CRLF）＋表头与 ID 列校验＋ID 不重复。行文本按 `,` 切 4 列
 * （ID,范围,执行,判据；正文用全角标点，半角逗号即结构列界），列数漂移在此暴露。 */
function parseMatrixText(text, p, source) {
  const lines = text.split(/\r?\n/);
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  if (!lines.length || !/^ID,/.test(lines[0])) {
    throw new Error(`matrix.csv 表头漂移（${source}）：${p} —— 首行须以「ID,」开头，实际：` +
      (lines[0] ? JSON.stringify(lines[0].slice(0, 80)) : "<空>"));
  }
  const rows = [];
  const seen = new Set();
  for (let i = 1; i < lines.length; i++) {
    const fields = lines[i].split(",");
    if (fields.length !== 4 || !fields[0]) {
      throw new Error(`matrix.csv 第 ${i + 1} 行列数漂移（${source}）：${p} —— 须为 ID,范围,执行,判据 4 列`);
    }
    if (seen.has(fields[0])) throw new Error(`matrix.csv 重复 ID「${fields[0]}」（${source}）：${p}`);
    seen.add(fields[0]);
    rows.push({ id: fields[0], scope: fields[1], exec: fields[2], proof: fields[3], line: lines[i] });
  }
  if (!rows.length) throw new Error(`matrix.csv 无数据行（${source}）：${p}`);
  return { header: lines[0], rows, ids: rows.map((r) => r.id) };
}

function loadMatrix() {
  const { p, source } = resolvePath(MATRIX_ENV, "matrix.csv");
  return { path: p, source, ...parseMatrixText(readText(p, source), p, source) };
}

module.exports = {
  FIXTURE_DIR,
  CATALOG_ENV,
  MATRIX_ENV,
  CATALOG_SECTIONS,
  resolvePath,
  loadCatalog,
  loadMatrix,
  parseMatrixText,
  validateCatalog,
};
