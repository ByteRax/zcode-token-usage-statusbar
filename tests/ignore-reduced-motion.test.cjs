'use strict';
/* 全局规则（站长 2026-12-18 裁定）：本插件所有动画效果忽略系统「减少动态效果」。
 * 本测试是这条规则的守卫：src/ 里出现任何 prefers-reduced-motion 的判定或降级（CSS
 * @media 块、matchMedia 查询）即红——新增动画不得再按该系统设置降级。注释里的历史
 * 记载不受限，但为了守卫简单可靠，注释也不应再写这个媒体查询文本。 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const ALLOWED = new Set();   // 无豁免文件；确需引用该词的历史文档放 docs/，不放 src/

test('全局规则：src/ 不含任何 prefers-reduced-motion 判定或降级（站长 2026-12-18 裁定）', () => {
  const hits = [];
  (function walk(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) { walk(p); continue; }
      if (!/\.(js|cjs|mjs|css)$/.test(name)) continue;
      const text = fs.readFileSync(p, 'utf8');
      if (text.includes('prefers-reduced-motion')) hits.push(path.relative(ROOT, p));
    }
  })(SRC);
  assert.deepEqual(hits, ALLOWED.size === 0 ? [] : [...ALLOWED],
    'src/ 出现 prefers-reduced-motion（全局规则：所有动画忽略系统减少动态效果）: ' + hits.join(', '));
});
