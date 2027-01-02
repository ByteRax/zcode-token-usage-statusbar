"use strict";
/* 监督核静态守卫必须覆盖仓库里**真实的**业务域文件（根目录与插件副本）。
 *
 * 背景（RaxBox 改名 R2 · H01 真机 2027-01-01）：main-supervisor.test.cjs 用的是 demo 域文件，
 * 没有任何用例对真实 domain-*.cjs 跑 staticGuard；A07 把 domain-supporters.cjs 的常量写成多行
 * 数组，收尾 "];" 顶格被 TOP_LEVEL_OK 判「顶层副作用语句」——单测与 check_all --quick 全绿，
 * 直到真实宿主的热换被监督核拒绝才暴露（旧代继续服务、新字节永不加载）。本用例把这道门
 * 提前到测试期：任何域文件字节改动若过不了监督核，这里先红。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { staticGuard } = require("../main-supervisor.cjs");

const ROOT = path.resolve(__dirname, "..");
const COPY = path.join(ROOT, "plugins", "zcode-token-usage-statusbar");
const isDomain = (name) => /^domain-[a-z0-9-]+\.cjs$/.test(name);

function domainFiles(dir) {
  return fs.readdirSync(dir).filter(isDomain).sort().map((name) => path.join(dir, name));
}

const rootDomains = domainFiles(ROOT);
assert.ok(rootDomains.length >= 10, "expected the real business-domain files at the repository root, found " + rootDomains.length);

for (const file of rootDomains) {
  const name = path.basename(file);
  test(`staticGuard accepts the real domain file ${name} (root)`, () => {
    const verdict = staticGuard({ text: fs.readFileSync(file, "utf8") });
    assert.equal(verdict, null, verdict || "");
  });
  const copy = path.join(COPY, name);
  if (fs.existsSync(copy)) {
    test(`staticGuard accepts the real domain file ${name} (plugin copy, byte-identical to root)`, () => {
      assert.ok(fs.readFileSync(file).equals(fs.readFileSync(copy)), `${name}: plugin copy differs from root; run sync_plugin.py`);
      const verdict = staticGuard({ text: fs.readFileSync(copy, "utf8") });
      assert.equal(verdict, null, verdict || "");
    });
  }
}

test("staticGuard rejects a top-level statement that is not a declaration (negative control)", () => {
  // 多行数组的收尾 "];" 顶格——正是 H01 真机抓到的形态
  const bad = '"use strict";\nconst X = [\n  "a",\n];\nfunction f() { return X; }\nmodule.exports = { f };\n';
  assert.match(staticGuard({ text: bad }), /顶层副作用语句/);
});
