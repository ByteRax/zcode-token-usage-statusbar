'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sliceInject } = require('./helpers/overlay-extract.cjs');

/* issue #549 主进程存储（实现在 domain-project-icons.cjs，主进程业务域；这里整段切片直跑）：
 * 缺文件=空配置不落盘；条件写 revision/entry.rev（ABA 防线）；损坏/未来 schema fail-closed
 * 且保留原文件字节；上限拒绝新增；锁文件互斥（陈旧接管、所有权释放）；载荷严格校验；
 * 回执经 deliverPluginRequest；推送经 executeJavaScript 广播。 */

function makeSandbox(tmp) {
  const receipts = [];
  const pushes = [];
  const wc = {
    isDestroyed: () => false,
    executeJavaScript: (js) => {
      pushes.push(js);
      return Promise.resolve(true);
    },
  };
  const sandbox = {
    fs, path, JSON, Promise, Object, Array, Number, String, Boolean, Date, Buffer, Math, Set, Map, RegExp, Error,
    HERE: tmp,
    LOG: () => { },
    process: {
      pid: 424242,
      kill: (pid, sig) => {   // 存活判定替身：424242（自身）与 777（假想活进程）存活，其余 ESRCH
        if (pid === 424242 || pid === 777) return true;
        const e = new Error('No such process'); e.code = 'ESRCH'; throw e;
      },
    },
    webContents: { getAllWebContents: () => [wc] },
    isMainWindowState: () => true,
    isLocalHostPage: () => true,
    setTimeout, clearTimeout, opTimeout: setTimeout, setInterval: () => 0, clearInterval: () => { },
    __receipts: receipts,
    __pushes: pushes,
    __deliver: (wcArg, requestId, result) => {
      receipts.push({ requestId, result });
      return Promise.resolve(true);
    },
  };
  sandbox.deliverPluginRequest = sandbox.__deliver;
  return { sandbox, receipts, pushes, wc };
}

function loadModule(tmp) {
  // 切片：从 ZUPICO_FILE 常量起，到域文件的模块导出之前（等锁等待用操作定时器 opTimeout，沙箱里给真实定时器）
  const src = sliceInject('const ZUPICO_FILE = "project-icons.json";', '\nmodule.exports = {', { file: 'domain-project-icons.cjs' });
  const { sandbox, receipts, pushes, wc } = makeSandbox(tmp);
  sandbox.window = undefined;
  vm.createContext(sandbox);
  vm.runInContext(src + '\nthis.__api = { ZUPICO_FILE, ZUPICO_LIMIT, zupicoValidHostId, zupicoValidIcon, zupicoReadState, zupicoView, zupicoSerialize, zupicoWriteFile, zupicoEnqueue, zupicoApply, zupicoBroadcast, handleProjectIconsRequest };', sandbox, { filename: 'inject-zupico.slice.cjs' });
  return { api: sandbox.__api, sandbox, receipts, pushes, wc };
}

function await_(p) { return p; }

const ICON_A = 'lucide:rocket';
const LOCAL = 'local';

test('storage: missing file = empty config, first set creates file with revision 1', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zupico-'));
  try {
    const { api } = loadModule(tmp);
    const st = api.zupicoReadState();
    assert.equal(st.state, 'ok');
    assert.equal(st.enabled, true);
    assert.equal(st.revision, 0);
    assert.deepEqual([...st.entries], [], 'vm 跨 realm 数组需展开比较');
    const r = await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p1', icon: ICON_A, expectedRev: null });
    assert.equal(r.error, undefined);
    assert.equal(r.revision, 1);
    const onDisk = JSON.parse(fs.readFileSync(path.join(tmp, 'project-icons.json'), 'utf8'));
    assert.equal(onDisk.revision, 1);
    assert.equal(onDisk.entries.length, 1);
    assert.equal(onDisk.entries[0].rev, 1);
    assert.equal(onDisk.entries[0].icon, ICON_A);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('storage: conditional write, conflict on stale expectedRev, ABA via delete+recreate', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zupico-'));
  try {
    const { api } = loadModule(tmp);
    await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p1', icon: ICON_A, expectedRev: null });
    // 陈旧期望：条目 rev=1，期望 null（期望不存在）→ conflict
    let r = await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p1', icon: 'lucide:bot', expectedRev: null });
    assert.equal(r.error, 'conflict');
    // 正确期望更新
    r = await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p1', icon: 'lucide:bot', expectedRev: 1 });
    assert.equal(r.revision, 2);
    assert.equal(r.entry.rev, 2);
    // 删除
    r = await api.zupicoEnqueue({ kind: 'reset', host: LOCAL, id: 'p1', expectedRev: 2 });
    assert.equal(r.revision, 3);
    // 删除后重建：rev 跳变，旧回执不能复用（ABA）
    r = await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p1', icon: ICON_A, expectedRev: null });
    assert.equal(r.revision, 4);
    assert.equal(r.entry.rev, 4);
    const staleReplay = await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p1', icon: 'lucide:bot', expectedRev: 2 });
    assert.equal(staleReplay.error, 'conflict', '删除前旧期望不得命中重建后的条目');
    // 复位不存在的映射且期望 null = noop，不落新 revision
    r = await api.zupicoEnqueue({ kind: 'reset', host: LOCAL, id: 'pX', expectedRev: null });
    assert.equal(r.revision, 4);
    assert.equal(r.noop, true);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('storage: corrupt / future schema / oversize fail closed, original bytes preserved', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zupico-'));
  try {
    const { api } = loadModule(tmp);
    const file = path.join(tmp, 'project-icons.json');
    // 截断损坏
    fs.writeFileSync(file, '{"schemaVersion":1,"revision":7,"enabled":tru', 'utf8');
    let st = api.zupicoReadState();
    assert.equal(st.state, 'corrupt');
    let r = await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p1', icon: ICON_A, expectedRev: null });
    assert.equal(r.error, 'corrupt');
    assert.equal(fs.readFileSync(file, 'utf8'), '{"schemaVersion":1,"revision":7,"enabled":tru', '原文件字节不得被覆盖');
    // 未来 schema
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 2, revision: 1, enabled: true, entries: [] }), 'utf8');
    st = api.zupicoReadState();
    assert.equal(st.state, 'unsupported-schema');
    r = await api.zupicoEnqueue({ kind: 'enable', enabled: false, expectedRevision: 1 });
    assert.equal(r.error, 'unsupported-schema');
    // 未知根键（可能来自更新版本）同样 unsupported-schema
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, revision: 1, enabled: true, entries: [], extra: 1 }), 'utf8');
    assert.equal(api.zupicoReadState().state, 'unsupported-schema');
    // 条目形状非法（污染键/多余键/rev>revision）
    fs.writeFileSync(file, '{"schemaVersion":1,"revision":1,"enabled":true,"entries":[{"host":"local","id":"a","icon":"lucide:rocket","rev":1,"onx":1}]}', 'utf8');
    assert.equal(api.zupicoReadState().state, 'corrupt');
    fs.writeFileSync(file, '{"schemaVersion":1,"revision":1,"enabled":true,"entries":[{"host":"local","id":"a","icon":"lucide:rocket","rev":9}]}', 'utf8');
    assert.equal(api.zupicoReadState().state, 'corrupt', 'rev>revision 拒绝');
    // 重复条目取最后一条
    fs.writeFileSync(file, '{"schemaVersion":1,"revision":2,"enabled":true,"entries":[{"host":"local","id":"a","icon":"lucide:rocket","rev":1},{"host":"local","id":"a","icon":"lucide:bot","rev":2}]}', 'utf8');
    st = api.zupicoReadState();
    assert.equal(st.state, 'ok');
    assert.equal(st.entries.length, 1);
    assert.equal(st.entries[0].icon, 'lucide:bot');
    // 超 1MiB
    const big = { schemaVersion: 1, revision: 1, enabled: true, entries: [] };
    fs.writeFileSync(file, JSON.stringify(big) + ' '.repeat(1024 * 1024 + 10), 'utf8');
    assert.equal(api.zupicoReadState().state, 'corrupt');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('storage: entry limit 4096 rejects new entries but keeps updates', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zupico-'));
  try {
    const { api } = loadModule(tmp);
    const file = path.join(tmp, 'project-icons.json');
    const entries = [];
    for (let i = 0; i < 4096; i++) entries.push({ host: 'local', id: 'p' + i, icon: 'lucide:rocket', rev: 1 });
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, revision: 1, enabled: true, entries }), 'utf8');
    let r = await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'new-one', icon: ICON_A, expectedRev: null });
    assert.equal(r.error, 'limit', '满员拒绝新增');
    r = await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p0', icon: 'lucide:bot', expectedRev: 1 });
    assert.equal(r.error, undefined, '满员仍允许更新既有条目');
    r = await api.zupicoEnqueue({ kind: 'reset', host: LOCAL, id: 'p1', expectedRev: 1 });
    assert.equal(r.error, undefined, '满员仍允许删除');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('storage: lock file protocol — live-owner lock yields busy, dead-owner lock taken over, lock released', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zupico-'));
  try {
    const { api } = loadModule(tmp);
    const lockPath = path.join(tmp, 'project-icons.json.lock');
    // 活主锁（pid 777，替身判定存活）：有界等待内拿不到 → busy；锁原样保留
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 777, ts: Date.now() }), 'utf8');
    const t0 = Date.now();
    const r = await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p1', icon: ICON_A, expectedRev: null });
    assert.ok(Date.now() - t0 >= 3000, '应有界等待而非立即失败');
    assert.equal(r.error, 'busy');
    assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid, 777, '活主新鲜锁不得被删除/覆盖');
    // 死主锁（pid 999999，ESRCH）：接管并完成写入（年龄判据不是必要条件）
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, ts: Date.now() }), 'utf8');
    const r2 = await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p1', icon: ICON_A, expectedRev: null });
    assert.equal(r2.error, undefined, '死主锁应被接管');
    assert.ok(!fs.existsSync(lockPath), '成功后锁必须释放（所有权核对删除）');
    const st = api.zupicoReadState();
    assert.equal(st.entries.length, 1);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('storage: io failure keeps old file and reports io_error', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zupico-'));
  try {
    const { api } = loadModule(tmp);
    const file = path.join(tmp, 'project-icons.json');
    await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p1', icon: ICON_A, expectedRev: null });
    const before = fs.readFileSync(file, 'utf8');
    const origRename = fs.renameSync;
    fs.renameSync = () => { throw new Error('EACCES simulated'); };
    try {
      const r = await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p2', icon: 'lucide:bot', expectedRev: null });
      assert.equal(r.error, 'io_error');
    } finally { fs.renameSync = origRename; }
    assert.equal(fs.readFileSync(file, 'utf8'), before, '写失败必须保留旧文件');
    const st = api.zupicoReadState();
    assert.equal(st.entries.length, 1);
    // 清理写失败的 tmp 残留
    await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p2', icon: 'lucide:bot', expectedRev: null });
    assert.equal(api.zupicoReadState().entries.length, 2);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('validation: host/id/icon strict, payload shape strict via handler receipts', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zupico-'));
  try {
    const { api, sandbox, receipts, pushes } = loadModule(tmp);
    assert.equal(api.zupicoValidHostId('local'), true);
    assert.equal(api.zupicoValidHostId(''), false);
    assert.equal(api.zupicoValidHostId('a\tb'), false, '控制字符拒绝');
    assert.equal(api.zupicoValidHostId('x'.repeat(257)), false);
    assert.equal(api.zupicoValidIcon('lucide:rocket'), true);
    assert.equal(api.zupicoValidIcon('lucide:nope'), false);
    assert.equal(api.zupicoValidIcon('lucide:__proto__'), false);
    assert.equal(api.zupicoValidIcon('<b>x</b>'), false);
    assert.equal(api.zupicoValidIcon('🚀'), true);
    assert.equal(api.zupicoValidIcon('x'.repeat(257)), false);

    // handler 层：非法载荷给明确错误回执；成功路径经 deliverPluginRequest 回执 + 广播推送
    const wc = { isDestroyed: () => false, executeJavaScript: () => Promise.resolve(true) };
    const send = (req) => new Promise((resolve) => {
      api.handleProjectIconsRequest(Object.assign({ requestId: 'r1' }, req), wc);
      setTimeout(() => resolve(receipts[receipts.length - 1]), 30);
    });
    let out = await send({ action: 'project-icon-set', host: '', id: 'p', icon: ICON_A, expectedRev: null });
    assert.equal(out.result.error, 'invalid', '空 host 拒绝');
    out = await send({ action: 'project-icon-set', host: LOCAL, id: 'p', icon: 'lucide:evil', expectedRev: null });
    assert.equal(out.result.error, 'invalid', '未登记图标拒绝');
    out = await send({ action: 'project-icon-set', host: LOCAL, id: 'p', icon: ICON_A, expectedRev: 'x' });
    assert.equal(out.result.error, 'invalid', 'expectedRev 类型拒绝');
    out = await send({ action: 'project-icons-enable', enabled: 'yes', expectedRevision: 0 });
    assert.equal(out.result.error, 'invalid', 'enabled 类型拒绝');
    out = await send({ action: 'project-icons-read' });
    assert.equal(out.result.ok, true);
    assert.equal(out.result.protocol, 1);
    out = await send({ action: 'project-icon-set', host: LOCAL, id: 'p', icon: ICON_A, expectedRev: null });
    assert.equal(out.result.ok, true);
    assert.equal(out.result.revision, 1);
    assert.ok(pushes.filter((p) => p.indexOf('__zusageProjectIcons') >= 0).length >= 1, '成功提交必须广播');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('storage: disabled gate — set/reset rejected with "disabled"; enable path unaffected', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zupico-'));
  try {
    const { api } = loadModule(tmp);
    const file = path.join(tmp, 'project-icons.json');
    await api.zupicoEnqueue({ kind: 'enable', enabled: false, expectedRevision: 0 });
    let r = await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p1', icon: ICON_A, expectedRev: null });
    assert.equal(r.error, 'disabled', '禁用态 set 拒绝（R1 B-MAJOR1）');
    r = await api.zupicoEnqueue({ kind: 'reset', host: LOCAL, id: 'p1', expectedRev: null });
    assert.equal(r.error, 'disabled', '禁用态 reset 拒绝');
    const st = api.zupicoReadState();
    assert.equal(st.entries.length, 0, '禁用期无条目写入');
    r = await api.zupicoEnqueue({ kind: 'enable', enabled: true, expectedRevision: 1 });
    assert.equal(r.error, undefined, 'enable 不受禁用门控');
    r = await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p1', icon: ICON_A, expectedRev: null });
    assert.equal(r.error, undefined, '重开后恢复写入');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('storage: non-ENOENT read failure = fail-closed, original file preserved (R1 B-MAJOR2)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zupico-'));
  const origRead = fs.readFileSync;
  try {
    const { api } = loadModule(tmp);
    const file = path.join(tmp, 'project-icons.json');
    await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p1', icon: ICON_A, expectedRev: null });
    const before = fs.readFileSync(file, 'utf8');
    fs.readFileSync = function (p, opts) {
      if (String(p).indexOf('project-icons.json') >= 0 && String(p).indexOf('.lock') < 0 && String(p).indexOf('.tmp') < 0) {
        const e = new Error('EBUSY simulated'); e.code = 'EBUSY'; throw e;
      }
      return origRead.call(fs, p, opts);
    };
    try {
      const st = api.zupicoReadState();
      assert.equal(st.state, 'corrupt', '读失败按 corrupt（不得当空配置）');
      const r = await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p2', icon: 'lucide:bot', expectedRev: null });
      assert.equal(r.error, 'corrupt', '读失败时写动作拒绝');
      assert.equal(origRead.call(fs, file, 'utf8'), before, '原文件字节保留');
    } finally { fs.readFileSync = origRead; }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('storage: takeover verification — competitor stealing the dead lock blocks the write (R1 B-MAJOR3)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zupico-'));
  const origRename = fs.renameSync;
  try {
    const { api } = loadModule(tmp);
    const lockPath = path.join(tmp, 'project-icons.json.lock');
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, ts: Date.now() }), 'utf8');   // 死主锁
    // 竞争者替身：每次接管 rename 落盘后立即把锁内容改写成自己的标记（模拟双等待者后写胜出）
    fs.renameSync = function (a, b) {
      const r = origRename.call(fs, a, b);
      if (String(b) === lockPath) fs.writeFileSync(lockPath, JSON.stringify({ pid: 888888, ts: Date.now() }), 'utf8');
      return r;
    };
    const r = await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p1', icon: ICON_A, expectedRev: null });
    assert.equal(r.error, 'busy', '锁被竞争者抢走：获取后核验失败 → 有界重试后 busy');
    const st = api.zupicoReadState();
    assert.equal(st.entries.length, 0, '竞争窗口内不得落盘');
    fs.renameSync = origRename;
    const r2 = await api.zupicoEnqueue({ kind: 'set', host: LOCAL, id: 'p1', icon: ICON_A, expectedRev: null });
    assert.equal(r2.error, undefined, '竞争解除后正常写入');
  } finally {
    fs.renameSync = origRename;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
