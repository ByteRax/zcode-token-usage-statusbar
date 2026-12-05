'use strict';
/* UI Lab 生成物与 QA 复刻页的同源锁（ui-design-system.md（git 历史） §13；docs/ui/DESIGN.md）。
 * 生成物 docs/ui/ui-lab.html 由 scripts/ui_lab_build.py 拼出；这里核对它没有和生产文件脱节：
 * 内嵌的生产文件指纹必须等于磁盘上的现值（任何一份被 Lab 加载的文件改了而没重新生成，这里就红），
 * 内联脚本必须能解析，数据帧只能来自合成会话，复刻页的浮层加载器在 harness 替换前后两条路径都要成立。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const rd = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const sha = (rel) => crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex');
const page = rd('docs/ui/ui-lab.html');
const labSrc = rd('docs/ui/src/ui-lab.src.html');
const SYNTHETIC = ['sess_main', 'sess_other', 'sess_old'];

test('生成物：头部带「自动生成」标记，内嵌的 ZU_LAB 可解析，四种数据帧齐全', () => {
  assert.match(page.slice(0, 200), /自动生成（python3 -B scripts\/ui_lab_build\.py）/);
  const m = /window\.ZU_LAB = (\{[^\n]*\});<\/script>/.exec(page);
  assert.ok(m, 'ZU_LAB 不见了');
  const lab = JSON.parse(m[1]);
  assert.deepEqual(Object.keys(lab.frames).sort(), ['empty', 'error', 'long', 'normal']);
  assert.equal(lab.generator, 'scripts/ui_lab_build.py');
  assert.ok(Number.isInteger(lab.fixed_now_ms) && lab.fixed_now_ms > 0);
});

test('同源：内嵌的每份生产文件指纹等于磁盘现值（改了被 Lab 加载的文件就必须重新生成）', () => {
  const lab = JSON.parse(/window\.ZU_LAB = (\{[^\n]*\});<\/script>/.exec(page)[1]);
  assert.deepEqual(Object.keys(lab.sources).sort(), ['overlay.js', 'src/overlay/00-ui-a-tokens-and-icons.js', 'src/overlay/00-ui-b-primitives.js',
    'src/overlay/00-ui-c-formatters.js', 'tests/speed-tooltip-host/host.html'].sort());
  for (const [rel, digest] of Object.entries(lab.sources)) assert.equal(digest, sha(rel), rel + ' 的指纹过期：运行 python3 -B scripts/ui_lab_build.py');
});

test('数据帧只含合成会话：空库帧是空壳，长值帧累计过千万、标题超长，错误帧带 stats_error', () => {
  const f = JSON.parse(/window\.ZU_LAB = (\{[^\n]*\});<\/script>/.exec(page)[1]).frames;
  const allSids = (fr) => [fr.session.sid, ...(fr.known_sids || []), ...(fr.recent || []).map((r) => r.sid), ...((fr.speed_history || {}).sids || [])].filter(Boolean);
  for (const name of Object.keys(f)) {
    for (const sid of allSids(f[name])) assert.ok(SYNTHETIC.includes(sid) || /^sess_subagent_[0-9a-f]{42}$/.test(sid), name + ' 帧里出现了非合成会话 ' + sid);
  }
  assert.equal(f.empty.session.turns, 0);
  assert.equal(f.normal.session.sid, 'sess_main');
  assert.ok(f.normal.session.turns > 10 && f.normal.session.total > 1e6);
  assert.ok(f.long.session.total > 1e7, 'long 帧累计应过千万');
  assert.ok((f.long.session.title || '').length > 100, 'long 帧标题应超长');
  assert.equal(f.error.stats_error && typeof f.error.stats_error.message, 'string');
  assert.deepEqual(Object.keys(f.error.stats_error).sort(), ['at', 'message']);
});

test('生成物里的内联脚本都能解析；画廊脚本就是 docs/ui/src/ui-lab.gallery.js 的原文', () => {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m, n = 0;
  while ((m = re.exec(page))) { assert.doesNotThrow(() => new vm.Script(m[1]), '第 ' + (n + 1) + ' 段内联脚本语法错误'); n++; }
  assert.equal(n, 2, '恰好两段内联脚本（ZU_LAB 与外壳）');
  const g = /var GALLERY_JS = ("(?:[^"\\]|\\.)*");/.exec(page);
  assert.ok(g, '画廊脚本字面量不见了');
  assert.equal(JSON.parse(g[1]), rd('docs/ui/src/ui-lab.gallery.js'));
});

test('外壳源文件的三个占位符各出现一次，生成物里一个都不剩', () => {
  for (const marker of ['<!--@HOST_STYLES-->', '/*@ZU_LAB*/', '/*@GALLERY_JS*/']) {
    assert.equal(labSrc.split(marker).length - 1, 1, '源文件里 ' + marker);
    assert.equal(page.includes(marker), false, '生成物里残留 ' + marker);
  }
});

test('复刻页加载器：harness 全量替换占位符后 url 就是那个地址；独立打开时占位符原样保留且先注入 turn-stats', () => {
  const host = rd('tests/speed-tooltip-host/host.html');
  const loaderOf = (text) => { const m = /<script>\n\(function \(\) \{\n  var url = "([^"]*)";([\s\S]*?)\n\}\)\(\);\n<\/script>/.exec(text); assert.ok(m, '加载器脚本不见了'); return { url: m[1], body: m[2] }; };
  const standalone = loaderOf(host);
  assert.equal(standalone.url, '__OVERLAY_URL__');
  assert.match(standalone.body, /document\.write\('<script src="' \+ new URL\('\.\.\/\.\.\/turn-stats\.js', location\.href\)\.href \+ '"><\\\/script>'\)/);
  const url = 'file:///tmp/runtime/overlay.js';
  const harness = loaderOf(host.split('__OVERLAY_URL__').join(url));
  assert.equal(harness.url, url);
  assert.doesNotThrow(() => new vm.Script('(function () {\n  var url = "' + harness.url + '";' + harness.body + '\n})();'));
  // 独立分支真的可执行：?ov= 生效、缺省回落到仓库根
  const run = (search, href, body) => { const w = { URL, location: { search, href }, document: { write: (s) => w.written.push(s) }, written: [] }; new vm.Script('(function () {\n  var url = "' + (body === undefined ? '__OVERLAY_URL__' : url) + '";' + (body === undefined ? standalone.body : body) + '\n})();').runInNewContext(w); return w.written; };
  assert.deepEqual(run('?ov=' + encodeURIComponent('file:///x/ov.js'), 'file:///r/tests/speed-tooltip-host/host.html'), ['<script src="file:///r/turn-stats.js"></script>', '<script src="file:///x/ov.js"></script>']);
  assert.deepEqual(run('', 'file:///r/tests/speed-tooltip-host/host.html'), ['<script src="file:///r/turn-stats.js"></script>', '<script src="file:///r/overlay.js"></script>']);
  assert.deepEqual(run('', 'file:///r/tests/speed-tooltip-host/host.html', harness.body), ['<script src="' + url + '"></script>'], 'harness 路径只注入 overlay，不多注入 turn-stats');
});

test('画廊把 Token 样式表挂在真实根类上：清单第一项带选择符点号，赋 className 前必须剥掉', () => {
  const sb = {}; vm.createContext(sb); vm.runInContext(rd('src/overlay/00-ui-a-tokens-and-icons.js'), sb);
  assert.match(sb.ZU_UI_ROOTS[0], /^\.[a-z0-9-]+$/, '画廊用的是清单第一项，它必须是纯类选择符（属性选择符不能当 className）');
  assert.match(rd('docs/ui/src/ui-lab.gallery.js'), /root\.className = ZU_UI_ROOTS\[0\]\.replace\(\/\^\\\.\/, ''\)/);
  assert.match(rd('docs/ui/src/ui-lab.gallery.js'), /zuUiEnsureStyle\(document\);/, '必须用生产的注入函数，不手写样式表');
});

test('UI Lab 桥只在复刻页里、只认带 zuLab 标记的消息，且不含界面实现', () => {
  const host = rd('tests/speed-tooltip-host/host.html');
  assert.match(host, /window\.addEventListener\('message', function \(ev\) \{\s*var d = ev\.data;\s*if \(!d \|\| d\.zuLab !== 1 \|\| typeof d\.cmd !== 'string'\) return;/);
  for (const cmd of ['ping', 'theme', 'font', 'frame', 'open', 'close']) assert.ok(host.includes("d.cmd === '" + cmd + "'"), '桥缺少命令 ' + cmd);
});
