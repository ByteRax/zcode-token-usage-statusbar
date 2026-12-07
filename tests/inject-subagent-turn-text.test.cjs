const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { getInjectSlice, readInjectSource } = require('./helpers/overlay-extract.cjs');

// v458 子代理统计行（subagent-turn-stats-line.md（git 历史） 规则 5）：主桥 queryTurnText 对
// sess_subagent_* 前缀 sid 且带 turnRef（窗格里这一轮的页面轮号）的请求改走
// token_rate --turn-ref——按轮号只认这一轮、轮已结束才出数。没有 turnRef 的子代理 sid、
// sess_dwf-* 与其它 sid 一律维持 --current 口径（hook 只给用户提问记 promptTs，子会话带
// --current 必然 fail-closed 空输出，但绝不会取到别的轮）。sid 边界与主渲染端
// zuSubDetEnsure 同款正则（后缀 ≤72）；turnRef 与 sid 同一套字符白名单、长度 ≤80。

function harness(opts) {
  opts = opts || {};
  const spawned = [], delivered = [];
  const wc = { isDestroyed: () => false, executeJavaScript: code => { delivered.push(code); return Promise.resolve(); } };
  const ctx = vm.createContext({
    JSON, Buffer, console,
    TOKEN_RATE: '/pkg/token_rate.py',
    readCfgCached: () => ({ python_path: 'python3' }),
    pythonArgv: () => ({ exe: 'python3', pre: [], source: 'stub', epoch: 0 }),
    reprobePython: () => { },
    LOG: () => {},
    isLocalHostPage: () => true,
    spawn: (cmd, args, o) => {
      spawned.push({ cmd: cmd, args: args, opts: o });
      return {
        stdout: { on() {} }, stderr: { on() {} }, kill() {},
        on(ev, cb) { if (ev === 'close') setImmediate(() => cb(opts.code === undefined ? 0 : opts.code)); },
      };
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    scope: { track: (p) => p },   // 域把查询生命周期登记为代际在途操作（排水用）：切片直跑时记账即可
  });
  const fn = vm.runInContext(getInjectSlice('turnTextQuery') + '\nqueryTurnText', ctx);
  return { fn, wc, spawned, delivered };
}

const argsOf = h => h.spawned[0].args;
const val = (args, name) => args[args.indexOf(name) + 1];
/* 调用形参与主进程处理器一致：queryTurnText(sid, wc, cn===0, forceKmb, unitEpoch, cost===0, turnRef) */
const call = (h, sid, turnRef) => h.fn(sid, h.wc, false, false, '7:1', false, turnRef);

test('v458 主桥：子代理 sid 带页面轮号 → --turn --turn-ref <轮号> --session <sid>（不带 --current）', () => {
  const h = harness();
  call(h, 'sess_subagent_abc12', 'msg_mwt9w9x9_9');
  const args = argsOf(h);
  assert.equal(args[0], '/pkg/token_rate.py');
  assert.equal(args[1], '--turn');
  assert.equal(args.includes('--current'), false);
  assert.equal(val(args, '--turn-ref'), 'msg_mwt9w9x9_9');
  assert.equal(val(args, '--session'), 'sess_subagent_abc12');
  // 格式上界：80 字符放行；首字符是下划线或数字也放行（真库轮号是 msg_ 开头，规则只禁首字符 -）
  for (const ok of ['a'.repeat(80), '_msg_1', '9']) {
    const k = harness();
    call(k, 'sess_subagent_abc12', ok);
    assert.equal(k.spawned.length, 1, ok);
    assert.equal(argsOf(k).includes('--turn-ref'), true, ok);
    assert.equal(argsOf(k).includes('--current'), false, ok);
  }
});

test('v458 主桥：子代理 sid 不带轮号 → 维持 --current（不按会话取「最新一轮」，宁可不出行）', () => {
  for (const ref of [undefined, null, '']) {
    const h = harness();
    call(h, 'sess_subagent_abc12', ref);
    const args = argsOf(h);
    assert.equal(args.includes('--current'), true, String(ref));
    assert.equal(args.includes('--turn-ref'), false, String(ref));
  }
});

test('v458 主桥：非法轮号（空白 / 控制字符 / 超长 / 以 - 开头 / 非字符串）不进 --turn-ref', () => {
  for (const ref of ['msg 1', 'msg\n1', 'a'.repeat(81), '-x', '--json', 42, { id: 'msg_1' }, true]) {
    const h = harness();
    call(h, 'sess_subagent_abc12', ref);
    const args = argsOf(h);
    assert.equal(args.includes('--current'), true, String(ref));
    assert.equal(args.includes('--turn-ref'), false, String(ref));
  }
});

test('v458 主桥：主会话 sid 即使带轮号也保留 --current（既有口径不回归）', () => {
  const h = harness();
  call(h, 'sess_main1', 'msg_mwt9w9x9_9');
  const args = argsOf(h);
  assert.equal(args[2], '--current');   // 紧跟 --turn
  assert.equal(args.includes('--turn-ref'), false);
  assert.equal(val(args, '--session'), 'sess_main1');
});

test('v458 主桥：sess_dwf-* 与 sess_subagentfoo（无下划线）不在子代理前缀内，带轮号也仍带 --current', () => {
  for (const sid of ['sess_dwf-xyz', 'sess_subagentfoo']) {
    const h = harness();
    call(h, sid, 'msg_1');
    const args = argsOf(h);
    assert.equal(args.includes('--current'), true, sid);
    assert.equal(args.includes('--turn-ref'), false, sid);
  }
});

test('v458 主桥：外层 sid 总长门 80 字符（超出整单拒绝：不 spawn、不回推）', () => {
  // 总长 ≤80 的子代理 sid 正常 spawn
  const ok = harness();
  call(ok, 'sess_subagent_' + 'a'.repeat(66), 'msg_1');
  assert.equal(ok.spawned.length, 1);
  assert.equal(argsOf(ok).includes('--turn-ref'), true);
  // 总长 81：整单拒绝（与前缀分支无关）
  const long = harness();
  call(long, 'sess_subagent_' + 'a'.repeat(67), 'msg_1');
  assert.equal(long.spawned.length, 0);
  assert.equal(long.delivered.length, 0);
});

test('v458 主桥：cn/forceKmb/noCost 开关在轮号分支同样透传', () => {
  const h = harness();
  h.fn('sess_subagent_x', h.wc, true, true, null, true, 'msg_1');
  const args = argsOf(h);
  assert.equal(args.includes('--no-cn-units'), true);
  assert.equal(args.includes('--force-kmb'), true);
  assert.equal(args.includes('--no-cost'), true);
  assert.equal(args.includes('--current'), false);
  assert.equal(val(args, '--turn-ref'), 'msg_1');
});

test('v458 主桥：子会话查空（轮没结束 / 库未追上）仍按 empty 原因回推，回推只带 sid 不带轮号明文', async () => {
  const h = harness({ code: 0 });
  call(h, 'sess_subagent_x', 'msg_t2');
  /* 等回推到达而不是等固定 20ms：夹具把子进程 close 放在 setImmediate 上，全量并行负载下进程被调度出去超过
   * 20ms 时，恢复后事件循环先跑到期的定时器、后跑 setImmediate，断言就会先于回推执行（2026-11-29 全量实证
   * 0 !== 1，单跑通过）。上限 2 秒，仍未到达则由下面的断言照常报失败。 */
  for (const deadline = Date.now() + 2000; !h.delivered.length && Date.now() < deadline;) await new Promise(r => setTimeout(r, 5));
  assert.equal(h.delivered.length, 1);
  assert.ok(h.delivered[0].indexOf('__zusageDeliverTurnText') > 0);
  assert.ok(h.delivered[0].indexOf('"empty"') > 0);
  assert.equal(h.delivered[0].indexOf('msg_t2'), -1, '轮号不回传（渲染端按在途请求自己归档）');
});

test('v458 主桥：处理器把渲染端的 turnRef 透传给 queryTurnText（非字符串按缺省处理）', () => {
  const src = readInjectSource();
  assert.ok(src.includes('function queryTurnText(sid, wc, plainUnits, forceKmb, unitEpoch, noCost, turnRef, lang) {'), '签名带 turnRef（issue #607 起第八参 lang）');
  const i = src.indexOf('req.action === "turn-text" && typeof req.sid === "string"');
  assert.ok(i > 0, 'turn-text 处理分支缺失');
  const call = src.slice(i, src.indexOf('} else if', i));
  assert.ok(call.includes('req.cost === 0,\n            typeof req.turnRef === "string" ? req.turnRef : "", req.lang)'), 'turnRef 与 lang 透传');
});

/* issue #607（turn-text-cost-and-format.md（git 历史） 规则 8）：渲染端 ⚙ 语言经请求 lang 转达给 token_rate.py——
   只有 lang === "en" 才加 --lang en；缺省（旧渲染端不带字段）、"zh" 与任何非法值都不加，Python 侧缺省中文。 */
test('issue #607 主桥：lang === "en" → 参数带 --lang en；缺省 / "zh" / 非法值一律不带', () => {
  for (const [lang, expected] of [['en', true], ['zh', false], [undefined, false], [null, false], ['', false],
    ['en-US', false], ['EN', false], [42, false], [true, false], ['--json', false], [{ lang: 'en' }, false]]) {
    const h = harness();
    h.fn('sess_main_abc12', h.wc, false, false, '7:1', false, '', lang);
    const args = argsOf(h);
    assert.deepEqual(args.slice(0, 5), ['/pkg/token_rate.py', '--turn', '--current', '--session', 'sess_main_abc12'], 'lang=' + String(lang));
    assert.equal(args.includes('--lang'), expected, 'lang=' + String(lang));
  }
  // 带上语言时 --lang en 是最后两个参数；子代理 --turn-ref 路径同样带
  const main = harness();
  main.fn('sess_main_abc12', main.wc, true, true, '7:1', true, '', 'en');
  assert.deepEqual(argsOf(main), ['/pkg/token_rate.py', '--turn', '--current', '--session', 'sess_main_abc12',
    '--no-cn-units', '--force-kmb', '--no-cost', '--lang', 'en']);
  const sub = harness();
  sub.fn('sess_subagent_abc12', sub.wc, false, false, '7:1', false, 'msg_mwt9w9x9_9', 'en');
  assert.deepEqual(argsOf(sub), ['/pkg/token_rate.py', '--turn', '--turn-ref', 'msg_mwt9w9x9_9', '--session', 'sess_subagent_abc12',
    '--lang', 'en']);
});

/* 行为桩（不靠源码字面量）：渲染端请求真的经 pollPluginRequests 分发到 queryTurnText 时，第八参就是 req.lang；
   子代理窗格请求的 turnRef 与 lang 两个分量同时透传。切片与桩的写法同 tests/inject-autocompact.test.cjs。 */
test('issue #607 主桥（行为桩）：pollPluginRequests 把 turn-text 请求的 lang / turnRef / cn / cost 按位传给 queryTurnText', async () => {
  const path = require('path');
  const HOST_URL = require('url').pathToFileURL(path.join(path.sep, 'client', 'resources', 'app', 'out', 'main', 'index.js')).href;
  const dispatch = (request) => {
    const wc = { isDestroyed: () => false, getURL: () => HOST_URL, executeJavaScript: async () => [request] };
    const calls = [];
    vm.runInNewContext(getInjectSlice('pollPluginRequests') + '\npollPluginRequests();', {
      path, fileURLToPath: require('url').fileURLToPath,
      process: { platform: process.platform, resourcesPath: path.join(path.sep, 'client', 'resources') },
      webContents: { getAllWebContents: () => [wc] },
      isMainWindowState: () => true, isLocalHostPage: () => true,
      pluginRequestBusy: false,
      pluginUpdater: null, quotaClient: null, enginePatcher: null, modelPuller: null, gitTick: async () => { },
      setAnswerRateLine: () => { }, setRestartNotice: () => { }, setQuotaEnabled: () => { }, setResetBadgeEnabled: () => { },
      handleQuotaProviders: () => { }, handleQuotaSourceRequest: () => { }, handleModelPullRequest: () => { },
      queryTurnText: (...args) => { calls.push(args); }, quotaEnabled: () => true, enhanceEnabled: () => true,
      deliverPluginRequest: () => { },
      LOG: () => { }, setTimeout, clearTimeout, Promise,
    });
    return { calls, wc };
  };
  /* pollPluginRequests 是 async：等分发落账再断言。不硬等固定时长（慢环境会虚假红）——轮询到回执为止，上限 2s（同上文 empty 回执用例）*/
  const settled = async (calls, n) => {
    for (const deadline = Date.now() + 2000; calls.length < n && Date.now() < deadline;) await new Promise(resolve => setTimeout(resolve, 5));
  };
  const en = dispatch({ action: 'turn-text', sid: 'sess_main_abc12', cn: 0, forceKmb: true, cost: 1, lang: 'en', unitEpoch: '9:3' });
  await settled(en.calls, 1);
  assert.deepEqual(en.calls.map(a => Array.from(a, (v, i) => i === 1 ? v === en.wc : v)), [
    ['sess_main_abc12', true, true, true, '9:3', false, '', 'en']]);
  const sub = dispatch({ action: 'turn-text', sid: 'sess_subagent_abc12', cn: 1, forceKmb: false, cost: 0, lang: 'en', unitEpoch: '9:4', turnRef: 'msg_mwt9w9x9_9' });
  await settled(sub.calls, 1);
  assert.deepEqual(sub.calls.map(a => Array.from(a, (v, i) => i === 1 ? v === sub.wc : v)), [
    ['sess_subagent_abc12', true, false, false, '9:4', true, 'msg_mwt9w9x9_9', 'en']]);
  // 旧渲染端不带 lang：第八参是 undefined（queryTurnText 侧按缺省中文处理）
  const legacy = dispatch({ action: 'turn-text', sid: 'sess_main_abc12', cn: 1, unitEpoch: '9:5' });
  await settled(legacy.calls, 1);
  assert.equal(legacy.calls.length, 1);
  assert.equal(legacy.calls[0][7], undefined);
});
