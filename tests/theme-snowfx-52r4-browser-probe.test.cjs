"use strict";
/* SnowFX 5.2 R4 · 浏览器用例的环境探测与跳过语义（P2-02 修复的回归）。
 *
 * 上一轮审阅留下的风险（2026-12-28 复现）：真实材质输出用例在页面里拿不到 WebGL2 时写的是 `test.skip(msg); return;`
 * ——模块级 test.skip() 只是登记一条被跳过的合成子测试，当前测试体照常跑；提前 return 之后父用例被记成 pass
 * （node v26 实测：`ok 1 - … # SKIP` 只落在子测试上）。同一类问题还有三处：三个 GLSL 真编译守卫各自内联了一份
 * Chrome 探测，只凭「文件存在且可执行」入选——启动脚本在、主程序不在的环境里整条用例等 20 秒后以「did not start」变红，
 * 而不是「环境不可用、明确 SKIP」；页面里一套 WebGL 上下文都没有时以断言失败收场（应为 SKIP）。
 *
 * 这里钉住：
 *   ① 测试体里不再出现模块级 `test.skip(`（浏览器用例的运行时跳过一律 `t.skip(`）；
 *   ② 52r3 真实材质输出用例带 `t` 参数、页面内缺 WebGL2 时 `t.skip`；
 *   ③ 三个 GLSL 编译守卫在页面里没有任何 WebGL 上下文时显式 `t.skip`（编译／链接失败照旧 FAIL）；
 *   ④ headless-chrome-eval 的候选探测：真跑一次带时限的 `--version`，主程序不在／卡死／不是 Chrome 的候选不入选、
 *      落到下一个候选；每个进程只探一次；
 *   ⑤ 探测通过的无头实例起不来是「执行失败」（CHROME_START_FAILED），不是「环境不可用」。
 * ④⑤ 用子进程装 helper（探测结果按进程缓存，只能一进程一份），假 Chrome 是临时目录里的 shell 脚本——Windows 上跳过这两条。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const HELPER = path.join(__dirname, "helpers", "headless-chrome-eval.cjs");
const WIN = process.platform === "win32";
const SELF = path.join("tests", "theme-snowfx-52r4-browser-probe.test.cjs");   /* 与下面 path.join("tests", f) 同一种分隔符：Windows 上是反斜杠 */   /* 本文件：守卫自己不得不写出这个记号，扫自己没有意义 */
const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");
/* 去掉块注释与整行注释（只为准确找代码里的记号；注释里提到它不算违规）。 */
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
/* 模块级 test.skip( 的记号：前面不是标识符字符、也不是 `.`（t.skip 是上下文方法，不算）。拼出来，免得守卫自己带着它。 */
const MODULE_SKIP = new RegExp("(^|[^\\w$.])" + "test" + "\\s*\\??\\.\\s*(?:\\[[\"']skip[\"']\\]|skip\\b)");   // test.skip(／test?.skip(／test["skip"]( 都算

/* ① 模块级 test.skip( 不得出现在测试体里：扫 SnowFX 用例、测试助手，以及所有引用无头浏览器助手的用例（真机才跑的用例不止 SnowFX 一族——
 * R4.1 对抗审查 P2：overlay-theme-render 等同样走 headless-chrome-eval 的文件以前不在扫描面里）。 */
test("SnowFX 浏览器用例的测试体里没有模块级 test.skip()：运行时跳过一律走 t.skip()，不会被记成通过", () => {
  const usesHeadless = (rel) => /headless-chrome-eval/.test(fs.readFileSync(path.join(__dirname, "..", rel), "utf8"));
  const files = fs.readdirSync(__dirname).filter((f) => /^theme-snowfx-.*\.test\.cjs$/.test(f)).map((f) => path.join("tests", f))
    .concat(fs.readdirSync(__dirname).filter((f) => /\.test\.cjs$/.test(f) && !/^theme-snowfx-/.test(f)).map((f) => path.join("tests", f)).filter(usesHeadless))
    .concat(fs.readdirSync(path.join(__dirname, "helpers")).filter((f) => /\.cjs$/.test(f)).map((f) => path.join("tests", "helpers", f)).filter(usesHeadless));
  const offenders = [];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
    if (rel === SELF) continue;
    stripComments(src).split("\n").forEach((line, i) => { if (MODULE_SKIP.test(line)) offenders.push(rel + ":" + (i + 1)); });
  }
  assert.deepEqual(offenders, [], "这几处把模块级的 test.skip 写进了测试体（应改成 t.skip）：" + offenders.join("、"));
  assert.ok(files.length > 40, "扫描覆盖到了 SnowFX 用例文件：" + files.length);
});

/* ② 52r3 真实材质输出：页面内缺 WebGL2 是环境缺失——SnowFX 5.2 R4.2 起页面如实报 contexts、判定走共享 assertPixelMeasurement
 *    （只有 contexts.webgl2 为 false 才 t.skip；空结果／缺字段／NaN 一律 FAIL，见 theme-snowfx-52r42-pixel-result）。 */
test("真实材质输出用例带 t 参数：页面里没有 WebGL2 时由共享判定 t.skip，而不是模块级 test.skip 后 return 被记成通过", () => {
  const src = read("theme-snowfx-52r3-material-output.test.cjs");
  assert.match(src, /async \(t\) => \{/, "测试回调带 TestContext 参数");
  const code = stripComments(src);
  assert.match(code, /if \(!gl\) return \{ contexts: \{ webgl2: false \}, results: \{\} \};/, "页面拿不到 WebGL2 时如实报上下文事实（不是一句 skipped）");
  assert.match(code, /assertPixelMeasurement\(t, out, \{ backends: \{ gl2: "webgl2" \}/, "判定交给共享函数");
  assert.doesNotMatch(code, MODULE_SKIP, "不再调用模块级的 test 点 skip");
  assert.doesNotMatch(code, /t\.skip\(/, "测试体里不再自己写 t.skip（跳过只由共享判定给出）");
});

/* ⑤ SnowFX 5.2 R4.2（P2-01）：三份真实像素用例的结果语义都走共享判定（helpers/pixel-validation-result.cjs）——测试体里不得再写
 *    「没有结果就跳过」「有结果但没有 out 就跳过」这类分支（旧写法把 {}／null／缺字段都记成 SKIP）。 */
test("三份真实像素用例的判定走共享 assertPixelMeasurement，测试体里没有「没结果就跳过」的分支", () => {
  const USES = { "theme-snowfx-52r4-material-parity.test.cjs": /assertTwoBackendParity\(t, m|assertFourBackendParity\(t, m/,   /* 判定在页面助手里 */
    "theme-snowfx-52r3-material-output.test.cjs": /assertPixelMeasurement\(/, "theme-snowfx-52r4-canvas-depth.test.cjs": /assertPixelMeasurement\(/, "helpers/snowfx-material-parity-page.cjs": /assertPixelMeasurement\(/ };
  for (const [rel, uses] of Object.entries(USES)) {
    const src = read(rel), code = stripComments(src);
    assert.match(code, uses, rel + " 引入并使用共享判定");
    assert.match(code, /require\(["']\.\/(?:helpers\/)?(?:pixel-validation-result|snowfx-material-parity-page)\.cjs["']\)/, rel + " 经共享模块判定（助手之间用 ./ 相对路径）");
    assert.doesNotMatch(code, /if \([^)]*!m \|\| !m\.results[^)]*\) \{\s*t\.skip/, rel + " 不再「没有结果就跳过」");
    assert.doesNotMatch(code, /if \([^)]*!r \|\| r\.skipped \|\| !r\.out[^)]*\) \{\s*t\.skip/, rel + " 不再「有结果但没有 out 就跳过」");
    assert.doesNotMatch(code, /t\.skip\(/, rel + " 测试体／页面助手里不自己写 t.skip（跳过只由共享判定给出）");
    assert.doesNotMatch(code, /\.skipped\)\s*\{\s*t\.skip/, rel + " 不再见到页面里的 skipped 就跳过");
  }
});

/* ③ GLSL 真编译守卫：判定只有一份（helpers/webgl-validation-result.cjs）——只有上下文建不出来才是环境缺失，编译／链接失败、
 * 缺结果、坏结构一律断言失败；测试体不再自己写「没有 ok 就跳过」。判定矩阵与真 GPU 故障注入见 theme-snowfx-52r4-glsl-result。 */
test("三个 GLSL 真编译守卫的判定走共享 assertWebGLValidationResults，并共用 headless-chrome-eval 的探测", () => {
  for (const rel of ["theme-snowfx-52-glsl-compile.test.cjs", "theme-snowfx-52r2-material-glsl.test.cjs", "theme-snowfx-52r2-wave-glsl.test.cjs"]) {
    const src = read(rel), code = stripComments(src);
    assert.match(src, /require\(["']\.\/helpers\/headless-chrome-eval\.cjs["']\)/, rel + " 用共享 helper，不再内联 Chrome 探测");
    assert.doesNotMatch(src, /fs\.accessSync\([^)]*X_OK/, rel + " 不再凭可执行位认定 Chrome 可用");
    assert.match(code, /async \(t\) => \{/, rel + " 测试回调带 TestContext 参数");
    assert.match(code, /require\(["']\.\/helpers\/webgl-validation-result\.cjs["']\)/, rel + " 引入共享判定");
    assert.match(code, /return assertWebGLValidationResults\(t, out, VARIANTS,/, rel + " 判定交给共享函数");
    assert.match(code, /out\.contexts\.webgl2 = !!gl2;\s*out\.contexts\.webgl = !!gl1;/, rel + " 上下文事实在拿到上下文后如实回写");
    assert.doesNotMatch(code, /\.ok\s*(?:===?|!==)\s*(?:true|false)/, rel + " 不再按「有没有成功结果」推断 WebGL 在不在（P1-01 的历史缺陷）");
    assert.doesNotMatch(code, /t\s*\??\.\s*\[?["']?skip\b/, rel + " 跳过只由共享判定在全部变体都缺上下文时给出");
  }
});

const fakeDirs = [];
test.after(() => { for (const d of fakeDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { } } });   /* 假 Chrome 的临时目录用完即清 */
function fakeChrome(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snowfx52r4-fake-"));
  fakeDirs.push(dir);
  const file = path.join(dir, "fake-chrome");
  fs.writeFileSync(file, "#!/bin/sh\n" + body + "\n");
  fs.chmodSync(file, 0o755);
  return file;
}
/* 子进程里装 helper：探测在模块加载时做一次，只能这样换环境。script 写进 -e。 */
function inChild(chromeEnv, script, timeoutMs) {
  const env = Object.assign({}, process.env);
  if (chromeEnv === null) delete env.ZUSAGE_TEST_CHROME; else env.ZUSAGE_TEST_CHROME = chromeEnv;
  const res = spawnSync(process.execPath, ["-e", script, HELPER], { env, encoding: "utf8", timeout: timeoutMs || 90000 });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error("子进程失败：" + res.stderr.slice(-600));
  return JSON.parse(res.stdout);
}
const REPORT = "const h=require(process.argv[1]);process.stdout.write(JSON.stringify({skip:h.skipReason,chrome:h.chrome,version:h.chromeVersion}))";
const PROBE = { skip: WIN ? "shell 假 Chrome 只在类 Unix 上跑" : false };

test("候选探测：启动脚本在、主程序不在的 chromium 不入选（旧写法凭可执行位入选，用例等 20 秒后以「did not start」变红）", { skip: PROBE.skip }, () => {
  const fake = fakeChrome('exec /nonexistent-' + process.pid + '/chromium "$@"');
  const t0 = Date.now();
  const r = inChild(fake, REPORT);
  assert.notEqual(r.chrome, fake, "主程序不在的启动脚本被拒绝");
  assert.ok(r.chrome || r.skip, "要么落到下一个可用候选，要么明确给出跳过原因：" + JSON.stringify(r));
  assert.ok(Date.now() - t0 < 30000, "探测有界（实测 " + (Date.now() - t0) + "ms）");
});

test("候选探测：--version 卡死的候选在时限内被放弃，不无限等", { skip: PROBE.skip }, () => {
  const fake = fakeChrome("sleep 60");
  const t0 = Date.now();
  const r = inChild(fake, REPORT);
  const ms = Date.now() - t0;
  assert.notEqual(r.chrome, fake, "卡死的候选被拒绝");
  assert.ok(ms < 30000, "卡死的候选在时限内放弃（实测 " + ms + "ms）");
  assert.ok(r.chrome || r.skip, "结论自洽：" + JSON.stringify(r));
});

test("候选探测：能跑但不是 Chrome 的可执行文件不入选", { skip: PROBE.skip }, () => {
  const fake = fakeChrome("echo hello; exit 0");
  const r = inChild(fake, REPORT);
  assert.notEqual(r.chrome, fake, "输出不像 Chrome 的候选被拒绝");
  assert.ok(r.chrome || r.skip, "结论自洽：" + JSON.stringify(r));
});

test("真实启动失败是执行失败（CHROME_START_FAILED），不混成环境不可用；时限可调", { skip: PROBE.skip }, () => {
  /* 过得了 --version 探测、但带着无头参数起不来（卡死）的假 Chrome：evalInChrome 必须以明确的错误码拒绝，而不是等满缺省 20 秒抛裸 Error。 */
  const fake = fakeChrome('if [ "$1" = "--version" ]; then echo "Google Chrome 999.0.0.0 fake"; exit 0; fi\nsleep 60');
  const script = "const h=require(process.argv[1]);" +
    "h.evalInChrome('1',{startTimeoutMs:1500}).then(()=>{process.stdout.write(JSON.stringify({ok:true}))},(e)=>{process.stdout.write(JSON.stringify({code:e.code||null,message:String(e.message)}))})";
  const r = inChild(fake, script);
  assert.equal(r.ok, undefined, "evalInChrome 没有成功");
  assert.equal(r.code, "CHROME_START_FAILED", "错误码是 CHROME_START_FAILED：" + JSON.stringify(r));
});

/* ── SnowFX 5.2 R4.1：隔离实例求值器的故障路径（假进程＋假 /json＋假套接字，目录是真的）。
 * 原则：Chrome 已被探测选中之后，启动／CDP／页面执行的任何异常都是带错误码的「执行失败」，绝不等同于环境不可用；
 * 进程一退出、套接字一关立即收场，不等满时限；临时 profile 在所有出口都清。 */
const { createHeadlessEvaluator, parseDevToolsPort } = require(HELPER);
function fakeRuntime(script) {
  script = script || {};
  const state = { listeners: new Map(), sockets: [], fetches: 0, killed: 0 };
  const proc = {
    once(ev, fn) { state.listeners.set(ev, (state.listeners.get(ev) || []).concat(fn)); return proc; },
    removeListener(ev, fn) { state.listeners.set(ev, (state.listeners.get(ev) || []).filter((f) => f !== fn)); return proc; },
    kill() { state.killed++; setImmediate(() => emit("exit", null, "SIGKILL")); return true; },
  };
  function emit(ev) { const fns = state.listeners.get(ev) || []; state.listeners.set(ev, []); for (const fn of fns) fn(...Array.prototype.slice.call(arguments, 1)); }
  class FakeSocket {
    constructor(url) { this.url = url; this.sent = []; state.sockets.push(this); setImmediate(() => { if (this.onopen) this.onopen(); }); }   /* 真套接字异步打开；求值器在这之前已挂好 onopen */
    send(text) { this.sent.push(JSON.parse(text)); if (script.onSend) setImmediate(() => script.onSend(this)); }
    close() { this.closed = true; }
  }
  const deps = {
    chrome: "/fake/chrome", chromeVersion: "Fake Chrome 1.0", skipReason: false,
    spawn() { if (script.onSpawn) setImmediate(() => script.onSpawn(emit, state)); return proc; },
    fetch: async (url) => { state.fetches++; return script.onFetch ? script.onFetch(url) : { json: async () => [{ type: "page", webSocketDebuggerUrl: "ws://fake/devtools/page/1" }] }; },
    WebSocket: FakeSocket,
    mkdtempSync(prefix) { state.temp = fs.mkdtempSync(path.join(os.tmpdir(), "snowfx-fake-eval-")); fakeDirs.push(state.temp); return state.temp; },
    pathToFileURL: (p) => "file:///fake/fixture.html",
  };
  state.deps = deps;
  return state;
}
const QUICK = { timeoutMs: 250, startTimeoutMs: 400 };
const portFile = (state) => path.join(state.temp, "profile", "DevToolsActivePort");
const writePort = (state, text) => { fs.mkdirSync(path.join(state.temp, "profile"), { recursive: true }); fs.writeFileSync(portFile(state), text); };
const openPort = (state) => { fs.mkdirSync(path.join(state.temp, "profile"), { recursive: true }); fs.writeFileSync(portFile(state), "9333\n/devtools/browser/abc\n"); };
const expectCode = async (state, expression, code, opts) => {
  const t0 = Date.now();
  await assert.rejects(createHeadlessEvaluator(state.deps)(expression, opts || QUICK), (e) => { assert.equal(e.code, code, "错误码：" + e.message); return true; });
  return Date.now() - t0;
};
const cleanedUp = (evaluator, state) => { assert.ok(state.temp && !fs.existsSync(state.temp), "临时 profile 已清：" + state.temp); assert.deepEqual(evaluator.leftoverProfiles, [], "没有清不掉的残留"); };

test("求值器：浏览器被选中后开不出调试端口 → CHROME_START_FAILED（执行失败，不是环境不可用），有界且清掉临时 profile", async () => {
  const state = fakeRuntime();
  const evaluator = createHeadlessEvaluator(state.deps);
  const ms = await expectCode(state, "1", "CHROME_START_FAILED");
  assert.ok(ms < 4000, "按 startTimeoutMs 收场（实测 " + ms + "ms）");
  cleanedUp(evaluator, state);
});

test("求值器：DevToolsActivePort 内容不完整时不被当成端口——先写半截再写完整，求值照常成功；端口首行必须是十进制端口号", async () => {
  const state = fakeRuntime({ onSpawn(emit) { writePort(state, "93"); setTimeout(() => fs.writeFileSync(portFile(state), "\n"), 60); setTimeout(() => writePort(state, "9333\n/devtools/browser/abc\n"), 120); },
    onSend(ws) { ws.onmessage({ data: JSON.stringify({ id: 1, result: { result: { value: 42 } } }) }); } });
  const evaluator = createHeadlessEvaluator(state.deps);
  assert.equal(await evaluator("life", QUICK), 42);
  assert.equal(state.killed, 1, "用完杀掉自己起的那个实例");
  assert.equal(state.sockets[0].url, "ws://fake/devtools/page/1", "连的是 /json 给出的页面套接字");
  cleanedUp(evaluator, state);
  assert.equal(parseDevToolsPort("9333\n/devtools/browser/abc\n"), "9333");
  for (const bad of ["", "\n", "por", "93", "0", "65536", " 9333x", "localhost:9333", "65536\n/devtools/browser/abc\n", "99999\n/x\n"]) assert.equal(parseDevToolsPort(bad), null, "残缺内容或越界不是端口：" + JSON.stringify(bad));
  assert.equal(parseDevToolsPort("65535\n/devtools/browser/abc\n"), "65535", "端口上界 65535 可接受");
});

test("求值器：浏览器进程在开出调试端口之前就退出（崩溃）→ 立即 CHROME_EXITED，不等满时限", async () => {
  const state = fakeRuntime({ onSpawn(emit) { setTimeout(() => emit("exit", 1, null), 50); } });
  const evaluator = createHeadlessEvaluator(state.deps);
  const ms = await expectCode(state, "1", "CHROME_EXITED", { timeoutMs: 250, startTimeoutMs: 5000 });
  assert.ok(ms < 2500, "进程一退出就收场，不等满 5 秒的启动时限（实测 " + ms + "ms）");
  cleanedUp(evaluator, state);
});

test("求值器：spawn 自己报错（比如二进制突然不可执行）→ CHROME_START_FAILED，不抛未捕获的 error 事件", async () => {
  const state = fakeRuntime({ onSpawn(emit) { setTimeout(() => emit("error", Object.assign(new Error("spawn EACCES"), { code: "EACCES" })), 20); } });
  const evaluator = createHeadlessEvaluator(state.deps);
  await assert.rejects(evaluator("1", QUICK), (e) => e.code === "CHROME_START_FAILED" && /could not be spawned: spawn EACCES/.test(e.message));
  cleanedUp(evaluator, state);
});

test("求值器：调试端口开了但 /json 里一直没有页面目标（页面启动失败）→ CHROME_START_FAILED，原因带上最后一次的故障", async () => {
  const state = fakeRuntime({ onSpawn() { openPort(state); }, onFetch: async () => ({ json: async () => [{ type: "browser", webSocketDebuggerUrl: "ws://fake/devtools/browser/1" }] }) });
  const evaluator = createHeadlessEvaluator(state.deps);
  const ms = await expectCode(state, "1", "CHROME_START_FAILED");
  assert.ok(ms < 4000, "有时限（实测 " + ms + "ms）");
  assert.ok(state.fetches >= 2, "在时限内重试过取页面目标：" + state.fetches);
  cleanedUp(evaluator, state);
});

test("求值器：调试套接字打开之前就关闭／一直打不开 → CHROME_START_FAILED，都是启动阶段的有界失败", async () => {
  const closedEarly = fakeRuntime({ onSpawn() { openPort(closedEarly); } });
  closedEarly.deps.WebSocket = class { constructor() { setImmediate(() => this.onclose({ code: 1006 })); } send() { assert.fail("没打开就 send"); } close() { } };
  const a = createHeadlessEvaluator(closedEarly.deps);
  await assert.rejects(a("1", QUICK), (e) => e.code === "CHROME_START_FAILED" && /closed before opening \(code 1006\)/.test(e.message));
  cleanedUp(a, closedEarly);
  const never = fakeRuntime({ onSpawn() { openPort(never); } });
  never.deps.WebSocket = class { send() { assert.fail("没打开就 send"); } close() { } };
  const b = createHeadlessEvaluator(never.deps);
  const ms = await expectCode(never, "1", "CHROME_START_FAILED");
  assert.ok(ms < 4000, "套接字打不开也按启动时限收场（实测 " + ms + "ms）");
  cleanedUp(b, never);
});

test("求值器：应答到达前调试套接字关闭（CDP 连接中断）→ 立即 CDP_CLOSED，不等满求值时限", async () => {
  const state = fakeRuntime({ onSpawn() { openPort(state); }, onSend(ws) { ws.onclose({ code: 1006, reason: "gone" }); } });
  const evaluator = createHeadlessEvaluator(state.deps);
  const ms = await expectCode(state, "1", "CDP_CLOSED", { timeoutMs: 5000, startTimeoutMs: 1000 });
  assert.ok(ms < 2500, "套接字一关就收场（实测 " + ms + "ms）");
  assert.match(String(state.sockets[0].sent[0].method), /Runtime\.evaluate/);
  cleanedUp(evaluator, state);
});

test("求值器：页面永不应答 → CDP_TIMEOUT（执行失败，带求值时限）；应答前浏览器进程退出 → 立即 CHROME_EXITED", async () => {
  const hang = fakeRuntime({ onSpawn() { openPort(hang); } });
  const a = createHeadlessEvaluator(hang.deps);
  const ms = await expectCode(hang, "new Promise(() => {})", "CDP_TIMEOUT", { timeoutMs: 300, startTimeoutMs: 1000 });
  assert.ok(ms < 2500, "按求值时限收场（实测 " + ms + "ms）");
  cleanedUp(a, hang);
  const crash = fakeRuntime({ onSpawn(emit) { openPort(crash); setTimeout(() => emit("exit", 7, null), 80); } });
  const b = createHeadlessEvaluator(crash.deps);
  const ms2 = await expectCode(crash, "1", "CHROME_EXITED", { timeoutMs: 5000, startTimeoutMs: 1000 });
  assert.ok(ms2 < 2500, "进程一退出就收场（实测 " + ms2 + "ms）");
  cleanedUp(b, crash);
});

test("求值器：页面 JavaScript 异常 → PAGE_EXCEPTION（带异常原文）；CDP 回 error → CDP_ERROR；回话不是 JSON／没有 result → CDP_PROTOCOL", async () => {
  const cases = [
    [(ws) => ws.onmessage({ data: JSON.stringify({ id: 1, result: { exceptionDetails: { exception: { description: "Error: boom" } } } }) }), "PAGE_EXCEPTION", /Error: boom/],
    [(ws) => ws.onmessage({ data: JSON.stringify({ id: 1, error: { code: -32000, message: "Execution context was destroyed" } }) }), "CDP_ERROR", /-32000.*Execution context was destroyed/],
    [(ws) => ws.onmessage({ data: "not json" }), "CDP_PROTOCOL", /not JSON/],
    [(ws) => ws.onmessage({ data: JSON.stringify({ id: 1, result: {} }) }), "CDP_PROTOCOL", /no (evaluation )?result/],
  ];
  for (const [reply, code, re] of cases) {
    const state = fakeRuntime({ onSpawn() { openPort(state); }, onSend: reply });
    const evaluator = createHeadlessEvaluator(state.deps);
    await assert.rejects(evaluator("1", QUICK), (e) => e.code === code && re.test(e.message), code + "：" + "应匹配 " + re);
    cleanedUp(evaluator, state);
  }
});

test("求值器：没有可用浏览器 → CHROME_UNAVAILABLE；Node 缺 fetch／WebSocket → CDP_UNAVAILABLE（都不建临时目录）", async () => {
  const none = fakeRuntime();
  none.deps.chrome = null; none.deps.skipReason = "Chromium/Chrome not available (fake)";
  await assert.rejects(createHeadlessEvaluator(none.deps)("1", QUICK), (e) => e.code === "CHROME_UNAVAILABLE" && /not available \(fake\)/.test(e.message));
  assert.equal(none.temp, undefined, "没有浏览器时不建临时 profile");
  const noWs = fakeRuntime();
  noWs.deps.WebSocket = null;
  await assert.rejects(createHeadlessEvaluator(noWs.deps)("1", QUICK), (e) => e.code === "CDP_UNAVAILABLE");
  const noFetch = fakeRuntime();
  noFetch.deps.fetch = null;
  await assert.rejects(createHeadlessEvaluator(noFetch.deps)("1", QUICK), (e) => e.code === "CDP_UNAVAILABLE");
});

test("共享 helper 的契约：导出 skipReason／chrome／chromeVersion／browserNote／evalInChrome／createHeadlessEvaluator；有 Chrome 时 skipReason 为 false 且 chromeVersion 带版本串", () => {
  const h = require(HELPER);
  assert.equal(typeof h.evalInChrome, "function");
  assert.equal(typeof h.createHeadlessEvaluator, "function");
  for (const key of ["skipReason", "chrome", "chromeVersion", "browserNote"]) assert.ok(Object.prototype.hasOwnProperty.call(h, key), "导出 " + key);
  if (h.chrome) {
    assert.equal(h.skipReason, false, "有可用 Chrome 就不跳过");
    assert.match(String(h.chromeVersion), /\d+\.\d+/, "版本串：" + h.chromeVersion);
    assert.ok(String(h.browserNote).startsWith(h.chrome), "browserNote 写明实际选中的浏览器：" + h.browserNote);
    /* 显式指定的路径不可用、落到别的候选时，browserNote 必须把落选的候选与原因写出来（回退不再无声）。 */
    if (h.chromeCandidates[0] !== h.chrome) assert.match(String(h.browserNote), /落选：/, "回退到后面的候选时要报告落选原因：" + h.browserNote);
  } else assert.ok(typeof h.skipReason === "string" && h.skipReason.length > 0, "没有可用 Chrome 时 skipReason 是非空原因：" + String(h.skipReason));
});
