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
const SELF = "tests/theme-snowfx-52r4-browser-probe.test.cjs";   /* 本文件：守卫自己不得不写出这个记号，扫自己没有意义 */
const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");
/* 去掉块注释与整行注释（只为准确找代码里的记号；注释里提到它不算违规）。 */
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
/* 模块级 test.skip( 的记号：前面不是标识符字符、也不是 `.`（t.skip 是上下文方法，不算）。拼出来，免得守卫自己带着它。 */
const MODULE_SKIP = new RegExp("(^|[^\\w$.])" + "test" + "\\.skip\\(");

/* ① 模块级 test.skip( 不得出现在测试体里（只扫 SnowFX 用例与测试助手；别的套件不在本轮范围）。 */
test("SnowFX 浏览器用例的测试体里没有模块级 test.skip()：运行时跳过一律走 t.skip()，不会被记成通过", () => {
  const files = fs.readdirSync(__dirname).filter((f) => /^theme-snowfx-.*\.test\.cjs$/.test(f)).map((f) => path.join("tests", f))
    .concat(fs.readdirSync(path.join(__dirname, "helpers")).filter((f) => /\.cjs$/.test(f)).map((f) => path.join("tests", "helpers", f)));
  const offenders = [];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
    if (rel === SELF) continue;
    stripComments(src).split("\n").forEach((line, i) => { if (MODULE_SKIP.test(line)) offenders.push(rel + ":" + (i + 1)); });
  }
  assert.deepEqual(offenders, [], "这几处把模块级的 test.skip 写进了测试体（应改成 t.skip）：" + offenders.join("、"));
  assert.ok(files.length > 40, "扫描覆盖到了 SnowFX 用例文件：" + files.length);
});

/* ② 52r3 真实材质输出：页面内缺 WebGL2 → t.skip（父用例本身被记成 SKIP，断言不执行）。 */
test("真实材质输出用例带 t 参数：页面里没有 WebGL2 时 t.skip，而不是模块级 test.skip 后 return 被记成通过", () => {
  const src = read("theme-snowfx-52r3-material-output.test.cjs");
  assert.match(src, /async \(t\) => \{/, "测试回调带 TestContext 参数");
  const code = stripComments(src);
  assert.match(code, /if \(m && m\.skipped\) \{\s*t\.skip\(m\.skipped\);/, "页面内 skipped → t.skip(m.skipped)");
  assert.doesNotMatch(code, MODULE_SKIP, "不再调用模块级的 test 点 skip");
});

/* ③ GLSL 真编译守卫：页面里一套 WebGL 上下文都没有＝环境不可用 → 显式 SKIP；编译／链接失败照旧是断言失败。 */
test("三个 GLSL 真编译守卫在页面里没有任何 WebGL 上下文时显式 t.skip，并共用 headless-chrome-eval 的探测", () => {
  for (const rel of ["theme-snowfx-52-glsl-compile.test.cjs", "theme-snowfx-52r2-material-glsl.test.cjs", "theme-snowfx-52r2-wave-glsl.test.cjs"]) {
    const src = read(rel);
    assert.match(src, /require\(["']\.\/helpers\/headless-chrome-eval\.cjs["']\)/, rel + " 用共享 helper，不再内联 Chrome 探测");
    assert.doesNotMatch(src, /fs\.accessSync\([^)]*X_OK/, rel + " 不再凭可执行位认定 Chrome 可用");
    assert.match(src, /async \(t\) => \{/, rel + " 测试回调带 TestContext 参数");
    assert.match(src, /t\.skip\(/, rel + " 没有 WebGL 上下文时显式 t.skip");
    assert.match(src, /assert\.equal\((?:result|r)\.ok, true/, rel + " 编译／链接失败仍是断言失败（FAIL）");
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

test("共享 helper 的契约：导出 skipReason／chrome／chromeVersion／evalInChrome；有 Chrome 时 skipReason 为 false 且 chromeVersion 带版本串", () => {
  const h = require(HELPER);
  assert.equal(typeof h.evalInChrome, "function");
  assert.ok(Object.prototype.hasOwnProperty.call(h, "skipReason") && Object.prototype.hasOwnProperty.call(h, "chrome") && Object.prototype.hasOwnProperty.call(h, "chromeVersion"));
  if (h.chrome) { assert.equal(h.skipReason, false, "有可用 Chrome 就不跳过"); assert.match(String(h.chromeVersion), /\d+\.\d+/, "版本串：" + h.chromeVersion); }
  else assert.ok(typeof h.skipReason === "string" && h.skipReason.length > 0, "没有可用 Chrome 时 skipReason 是非空原因：" + String(h.skipReason));
});
