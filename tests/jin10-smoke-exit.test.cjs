'use strict';
/* scripts/jin10_smoke.mjs 的退出码回归（每日巡检 WDA-206）：金十冒烟是准入证据的入口，手动或被自动化流程调用，
 * 结论必须进退出码——以前除缺 Token（2）之外一律 0，401、网络失败、回包不是 JSON 都与成功同码，
 * 照进存档 / 自动化流程时会把没过的冒烟当成功入库。
 * 不联网：用 --import 预载一个 fetch 替身（同进程替换全局 fetch），按场景回 200 / 401 / 抛错 / 非 JSON。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'jin10_smoke.mjs');
const TOKEN = 'smoke-token-DoNotLeak-0123456789abcdef';
const STUB = `
globalThis.fetch = async (url, init) => {
  const mode = process.env.JIN10_SMOKE_STUB || 'ok';
  if (mode === 'netfail') throw new Error('stub: network down ' + init.headers.Authorization);
  const { id, method } = JSON.parse(init.body);
  if (mode === 'unauth') return new Response('unauthorized for ' + init.headers.Authorization, { status: 401 });
  /* 401 配一个能解析成 JSON、但没有 JSON-RPC error 字段的响应体：只有「状态不是 2xx」这一条能判它没过 */
  if (mode === 'unauth-json') return new Response(JSON.stringify({ code: 401, msg: 'stub: unauthorized ' + init.headers.Authorization, success: false }),
    { status: 401, headers: { 'content-type': 'application/json' } });
  if (mode === 'nonjson') return new Response('<html>gateway maintenance</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  const result = method === 'initialize' ? { protocolVersion: '2025-06-18' }
    : method === 'tools/list' ? { tools: [{ name: 'get_quote' }] }
    /* MCP 工具级错误：载荷在 result.isError 里，不在 JSON-RPC error 字段 */
    : (mode === 'toolerror' ? { content: [{ type: 'text', text: 'stub: quota exceeded' }], isError: true }
      : { content: [{ type: 'text', text: 'XAUUSD 2400' }] });
  if (mode === 'rpcerror' && method === 'tools/list') {
    return new Response('data: ' + JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message: 'stub rpc failure' } }) + '\\n\\n',
      { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }
  return new Response('event: message\\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n\\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } });
};
`;

function run(t, { stub = 'ok', token = TOKEN, quote = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jin10-smoke-exit-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* best effort */ } });
  const preload = path.join(dir, 'fetch-stub.mjs');
  const outDir = path.join(dir, 'evidence');
  fs.writeFileSync(preload, STUB, 'utf8');
  const env = { ...process.env, JIN10_SMOKE_STUB: stub, JIN10_SMOKE_QUOTE: quote ? '1' : '' };
  if (token) env.JIN10_TOKEN = token; else delete env.JIN10_TOKEN;
  // --import 在 Windows 上只认 file:// URL（绝对路径会报 ERR_UNSUPPORTED_ESM_URL_SCHEME）
  const proc = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, SCRIPT, outDir], { env, encoding: 'utf8', timeout: 60000 });
  const saved = fs.existsSync(outDir) ? fs.readdirSync(outDir).filter((n) => n.endsWith('.json')).map((n) => fs.readFileSync(path.join(outDir, n), 'utf8')) : [];
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr, saved };
}

test('jin10 smoke: a passing run exits 0 and records ok:true', (t) => {
  const r = run(t, { quote: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.saved.length, 1, '证据落盘一份');
  const doc = JSON.parse(r.saved[0]);
  assert.equal(doc.ok, true);
  assert.deepEqual(doc.steps.map((s) => [s.name, s.status]), [['initialize', 200], ['tools/list', 200], ['tools/call get_quote', 200]]);
  assert.ok(!/冒烟未通过/.test(r.stderr), '通过时不报失败');
});

for (const [stub, why] of [['unauth', 'HTTP 401'], ['unauth-json', 'HTTP 401 + JSON 体（无 JSON-RPC error）'], ['netfail', '网络失败'], ['nonjson', '回包不是 JSON'], ['rpcerror', 'JSON-RPC 报错']]) {
  test(`jin10 smoke: ${why} exits 1 and still writes the evidence`, (t) => {
    const r = run(t, { stub });
    assert.equal(r.status, 1, '失败冒烟不得与成功同码\n' + r.stdout + r.stderr);
    assert.match(r.stderr, /冒烟未通过/);
    assert.equal(r.saved.length, 1, '失败现场照常落盘');
    assert.equal(JSON.parse(r.saved[0]).ok, false);
  });
}

test('jin10 smoke: a tool-level error (result.isError on get_quote) exits 1', (t) => {
  const r = run(t, { stub: 'toolerror', quote: true });
  assert.equal(r.status, 1, '工具级失败不得当成功\n' + r.stdout + r.stderr);
  assert.match(r.stderr, /冒烟未通过/);
  assert.equal(JSON.parse(r.saved[0]).ok, false);
});

test('jin10 smoke: a missing token still exits 2 without touching the network', (t) => {
  const r = run(t, { token: '' });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(r.saved.length, 0);
});

test('jin10 smoke: the token never appears in stdout, stderr or the saved evidence', (t) => {
  for (const stub of ['ok', 'unauth', 'netfail']) {
    const r = run(t, { stub });
    for (const text of [r.stdout, r.stderr, ...r.saved]) {
      assert.ok(!text.includes(TOKEN), `${stub}: 泄露 Token`);
      assert.ok(!text.includes(TOKEN.slice(0, 16)), `${stub}: 泄露 Token 片段`);
    }
  }
});
