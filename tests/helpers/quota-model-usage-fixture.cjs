/* tests/overlay-quota-model-usage-browser.test.cjs 专用的隔离浏览器夹具与启动器。
 * 范式照 tests/helpers/pill-theme-fixture.cjs：隔离 headless Chrome、file:// 夹具页
 * （tests/fixtures/quota-model-usage/actual.html，真实 turn-stats.js + overlay.js 生产产物）、用完清理。
 * 启动器直接复用 pill 夹具的 startBrowser（同一 Chrome 探测/隔离/清扫链，不另起炉灶）；
 * 本文件只有夹具与启动器，不含用例。 */
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const pill = require('./pill-theme-fixture.cjs');

const skipReason = pill.skipReason;
const overlay = fs.readFileSync(path.join(__dirname, '..', '..', 'overlay.js'), 'utf8');
const turnStats = fs.readFileSync(path.join(__dirname, '..', '..', 'turn-stats.js'), 'utf8');
const fixtureUrl = pathToFileURL(path.join(__dirname, '..', 'fixtures', 'quota-model-usage', 'actual.html')).href;
const delay = pill.delay;


/* 打开夹具页（query 不含 fixture=1 时自动补）并等生产链就绪：overlay 注入 → 真实 chip 挂出 */
async function open(b, query = '') {
  const token = Math.random().toString(36).slice(2);
  const q = (query ? query + '&' : '') + 'fixture=1&case=' + token;
  await b.call('Page.navigate', { url: fixtureUrl + '?' + q });
  await b.waitFor('document.readyState === "complete" && document.title === "mu-ready"', 'mu fixture page not ready (overlay/chip)', 400);
}

module.exports = { skipReason, overlay, turnStats, fixtureUrl, delay, startBrowser: pill.startBrowser, open };
