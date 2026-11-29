const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'wb-overlay.cjs'), 'utf8');

/* 切出 PAGE_VERSION..push 段（注入器侧注入/探针/推送逻辑），挂到沙箱里做行为级验证。
   main() 的定时器与 python 子进程不在切片范围，tick 装配用源码级断言锁一行换装点。 */
const sliceStart = source.indexOf("const PAGE_VERSION = '");
const sliceEnd = source.indexOf('/* ---------- 主循环 ---------- */');
assert.ok(sliceStart > 0 && sliceEnd > sliceStart, 'wb-overlay.cjs 切片锚点失配');
const slice = source.slice(sliceStart, sliceEnd)
  + '\n__out = { PAGE_VERSION, PAGE_SCRIPT, inject, probeExpression, probeMounted, ensureInjected, push };';

function load() {
  const ctx = { __out: null, console };
  vm.createContext(ctx);
  vm.runInContext(slice, ctx, { filename: 'wb-overlay-injector-slice.cjs' });
  return ctx.__out;
}

const mod = load();
const PAGE_SCRIPT_BYTES = Buffer.byteLength(mod.PAGE_SCRIPT, 'utf8');

function stubCdp(behavior) {
  const calls = [];
  return {
    calls,
    call(method, params) {
      const expression = String((params && params.expression) || '');
      calls.push({ method, expression, bytes: Buffer.byteLength(expression, 'utf8') });
      return Promise.resolve(behavior(expression));
    },
  };
}

function stablePage(expr) {
  // 探针命中：返回 true；整份 PAGE_SCRIPT：返回 'injected'；推送：空对象
  if (expr.startsWith('!!(')) return { result: { value: true } };
  if (expr === mod.PAGE_SCRIPT) return { result: { value: 'injected' } };
  return {};
}

function pageEnv({ version, hasUpdate, bar } = {}) {
  const w = { __zusageWB_version: version === undefined ? mod.PAGE_VERSION : version };
  if (hasUpdate !== null) w.__zusageWB_update = function () {};   // null = 缺失
  return {
    window: w,
    document: {
      getElementById(id) {
        return id === 'zusage-wb-bar' ? (bar === undefined ? { isConnected: true } : bar) : null;
      },
    },
  };
}

function evalProbe(env) {
  const ctx = Object.assign({}, env);
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  return vm.runInContext(mod.probeExpression(), ctx);
}

test('probe expression: 挂载且版本一致才判真（语义与 PAGE_SCRIPT 复用守卫一致）', () => {
  assert.equal(evalProbe(pageEnv({})), true);
  assert.equal(evalProbe(pageEnv({ version: 'wb-old' })), false);       // 版本不一致 → 全量注入
  assert.equal(evalProbe(pageEnv({ hasUpdate: null })), false);         // update 缺失 → 全量注入
  assert.equal(evalProbe(pageEnv({ bar: { isConnected: false } })), false);  // 节点被摘 → 全量注入
  assert.equal(evalProbe(pageEnv({ bar: null })), false);
});

test('probe expression: 极轻量（整份脚本的 1% 以下）', () => {
  const bytes = Buffer.byteLength(mod.probeExpression(), 'utf8');
  assert.ok(bytes < 300, 'probe 应在 300 字节内，实测 ' + bytes);
  assert.ok(bytes < PAGE_SCRIPT_BYTES / 100,
    'probe ' + bytes + 'B 应小于 PAGE_SCRIPT ' + PAGE_SCRIPT_BYTES + 'B 的 1%');
});

test('稳定态每拍：只发探针，不传整份 PAGE_SCRIPT', async () => {
  const cdp = stubCdp(stablePage);
  const injected = await mod.ensureInjected(cdp);
  assert.equal(injected, 'exists');
  assert.equal(cdp.calls.length, 1);
  assert.ok(cdp.calls[0].bytes < 300);
  // 一拍的完整形状（探针 + 数据推送）：2 次 evaluate，字节远小于旧行为
  await mod.push(cdp, { pct: 12.3 });
  assert.equal(cdp.calls.length, 2);
  const tickBytes = cdp.calls[0].bytes + cdp.calls[1].bytes;
  const oldTickBytes = PAGE_SCRIPT_BYTES + cdp.calls[1].bytes;
  assert.ok(tickBytes < oldTickBytes / 100,
    '稳定拍 ' + tickBytes + 'B 应小于旧每拍 ' + oldTickBytes + 'B 的 1%');
});

test('版本变化：探针失配 → 传输整份 PAGE_SCRIPT 自愈（重建后探针恢复命中）', async () => {
  let mounted = false;                       // 旧版本页面：探针失配
  const cdp = stubCdp((expr) => {
    if (expr.startsWith('!!(')) return { result: { value: mounted } };
    if (expr === mod.PAGE_SCRIPT) { mounted = true; return { result: { value: 'injected' } }; }
    return {};
  });
  assert.equal(await mod.ensureInjected(cdp), 'injected');   // 自愈拍：传整份
  assert.equal(cdp.calls.length, 2);
  assert.equal(cdp.calls[1].expression, mod.PAGE_SCRIPT);
  assert.equal(await mod.ensureInjected(cdp), 'exists');     // 之后恢复稳定拍
  assert.equal(cdp.calls.length, 3);
  assert.ok(cdp.calls[2].bytes < 300);
});

test('导航/上下文销毁（探针抛错）：当拍退回全量注入', async () => {
  const cdp = stubCdp((expr) => {
    if (expr.startsWith('!!(')) throw new Error('Execution context was destroyed');
    if (expr === mod.PAGE_SCRIPT) return { result: { value: 'injected' } };
    return {};
  });
  const injected = await mod.ensureInjected(cdp);
  assert.equal(injected, 'injected');
  assert.equal(cdp.calls.length, 2);
  assert.equal(cdp.calls[0].bytes < 300, true);
  assert.equal(cdp.calls[1].expression, mod.PAGE_SCRIPT);
});

test('节点丢失（bar isConnected=false）：探针失配走全量注入', async () => {
  let disconnected = true;
  const cdp = stubCdp((expr) => {
    if (expr.startsWith('!!(')) return { result: { value: !disconnected } };
    if (expr === mod.PAGE_SCRIPT) { disconnected = false; return { result: { value: 'injected' } }; }
    return {};
  });
  assert.equal(await mod.ensureInjected(cdp), 'injected');
  assert.equal(cdp.calls[1].expression, mod.PAGE_SCRIPT);
});

test('tick 装配：主循环经 ensureInjected（探针→按需全量），不再每拍无条件整份注入', () => {
  const main = source.slice(source.indexOf('async function main()'));
  assert.ok(main.includes('const injected = await ensureInjected(cdp);'),
    'tick 必须走 ensureInjected');
  assert.ok(!main.includes('await inject(cdp)'), 'tick 不得绕过探针直接整份注入');
});
