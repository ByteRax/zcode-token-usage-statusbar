"use strict";
// 会话资源中心 · P4 文件动作的 Windows 兼容面（specs/session-assets-actions.md §4 / §5.6 / §6）。
// Windows 没有真机（分册 §14 第 3 条）：这一组用离线 A/B 钉扩展进程侧的 win32 形态——
// isExecName 的 win32 表（含 py / pyw）与反斜杠基本文件名取法、tightenName 对反斜杠 / 保留设备名 /
// 尾部点与空格的处理、票据 / 结果 / 暂存文件名在 path.win32 词法下的拼接不变量。全部纯函数与纯字符串，
// 不起真实子进程、不碰真实 ZCode；平台差异用临时改写 process.platform 模拟（测完必须还原，见 W0）。
// 主进程赎回侧的路径 / 目的地规则已有 POSIX 与 win32 双跑表（tests/inject-assets-actions.test.cjs），
// 后缀表内容的两进程逐字契约在 tests/test_assets_actions_contract.py——这里不重复，只钉运行时行为。
const { test } = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const M = require("../plugins/zcode-token-usage-statusbar/extension-assets.cjs");

const REAL_PLATFORM = process.platform;

/* 动作分册 §5.6 的三张清单（逐字照抄分册文本，独立于源码；内容契约另由 test_assets_actions_contract.py 核对） */
const SPEC_EXEC_EXTENSIONS = {
  darwin: ["app", "command", "tool", "terminal", "scpt", "scptd", "applescript", "workflow", "action", "pkg", "mpkg",
    "fileloc", "inetloc", "webloc", "mobileconfig", "jar", "osax", "prefpane"],
  win32: ["exe", "com", "bat", "cmd", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta", "lnk", "url",
    "scr", "pif", "msi", "msp", "reg", "cpl", "inf", "appref-ms", "settingcontent-ms", "jar", "py", "pyw"],
  linux: ["desktop", "sh", "run", "appimage", "jar"],
};

/* 动作分册 §4 的协议文件族正则（票据 / 结果）；请求 / 应答两族用模块导出的同一份常量 */
const TICKET_RE = /^assets-ticket-([0-9a-f]{32})\.json$/;
const RESULT_RE = /^assets-result-([0-9a-f]{32})\.json$/;
const HEX32 = "0123456789abcdef0123456789abcdef";
const WIN_RUNTIME = "C:\\Users\\w\\.zcode\\zcode-token-usage-statusbar";
const STAGING_DIR = WIN_RUNTIME + "\\assets-staging\\" + HEX32;

/* 临时把 process.platform 换成目标平台再跑 fn：模块在调用点读 process.platform，改写即可生效；
 * 无论 fn 成败都还原，并在还原后核对（先例：tests/account-hub.test.cjs 的 ACL 夹具）。 */
function withPlatform(plat, fn) {
  Object.defineProperty(process, "platform", { value: plat, configurable: true });
  try {
    fn();
  } finally {
    Object.defineProperty(process, "platform", { value: REAL_PLATFORM, configurable: true });
  }
}

test("W0 平台模拟的自证：withPlatform 生效且必定还原", () => {
  withPlatform("win32", () => assert.strictEqual(process.platform, "win32"));
  assert.strictEqual(process.platform, REAL_PLATFORM, "还原必须发生");
  withPlatform("linux", () => withPlatform("darwin", () => assert.strictEqual(process.platform, "darwin")));
  assert.strictEqual(process.platform, REAL_PLATFORM, "嵌套也要还原到真值");
});

test("W1 win32 表逐条命中：分册 §5.6 清单里每个后缀经反斜杠路径都命中；表常量没有清单之外的条目", () => {
  withPlatform("win32", () => {
    for (const ext of SPEC_EXEC_EXTENSIONS.win32) {
      assert.strictEqual(M.isExecName("C:\\Users\\w\\setup." + ext), true, "ext=" + ext);
    }
    // 全部走基本文件名：深层目录与裸文件名同判
    assert.strictEqual(M.isExecName("a\\b\\c\\x." + SPEC_EXEC_EXTENSIONS.win32[0]), true);
    assert.strictEqual(M.isExecName("x." + SPEC_EXEC_EXTENSIONS.win32[0]), true);
    // 表常量反向核对：win32 表里的每个条目都在分册清单内（多出来的、拼错的在这里红）
    for (const ext of M.ASSETS_EXEC_EXTENSIONS.win32) {
      assert.ok(SPEC_EXEC_EXTENSIONS.win32.includes(ext), "win32 表的条目应在分册清单内: " + ext);
    }
  });
});

test("W2 isExecName 的 win32 取法：NFKC、转小写、结尾点与空格、正反斜杠基本文件名；无扩展名与非字符串不命中", () => {
  withPlatform("win32", () => {
    assert.strictEqual(M.isExecName("C:\\dir\\PAYLOAD.EXE"), true, "大小写不敏感");
    assert.strictEqual(M.isExecName("C:\\dir\\x.py  "), true, "结尾空格：系统会吞掉");
    assert.strictEqual(M.isExecName("C:\\dir\\x.py."), true, "结尾点：系统会吞掉");
    assert.strictEqual(M.isExecName("C:\\dir\\x.py. . "), true, "结尾点空混合同理");
    assert.strictEqual(M.isExecName("C:\\ｄｉｒ\\ｘ．ｐｙ"), true, "NFKC 归一：全角目录、全角点");
    assert.strictEqual(M.isExecName("ｄｉｒ／ｘ．ｐｙ"), true, "NFKC 把全角正斜杠折成真分隔符再取基本名");
    assert.strictEqual(M.isExecName("C:/mixed\\dir/x.pyw"), true, "正反斜杠混用同理");
    assert.strictEqual(M.isExecName("C:\\x\\.py"), true, "规格取法是最后一个点之后：名 .py 的扩展名是 py（Windows 同判）");
    assert.strictEqual(M.isExecName("C:\\tools\\runme"), false, "没有扩展名");
    assert.strictEqual(M.isExecName("C:\\notes.txt"), false, "win32 清单之外的普通后缀");
    assert.strictEqual(M.isExecName("  "), false, "剥掉尾空格后什么都没有");
    assert.strictEqual(M.isExecName(""), false);
    assert.strictEqual(M.isExecName(null), false);
    assert.strictEqual(M.isExecName(undefined), false);
    assert.strictEqual(M.isExecName(42), false);
  });
});

test("W3 只查本平台表：强制 darwin / linux 时 win32 专属后缀不命中，各平台自己的清单照常命中", () => {
  const winOnly = ["exe", "bat", "cmd", "ps1", "vbs", "hta", "lnk", "url", "scr", "pif", "msi", "reg", "cpl",
    "appref-ms", "settingcontent-ms", "py", "pyw"];
  for (const plat of ["darwin", "linux"]) {
    withPlatform(plat, () => {
      for (const ext of winOnly) {
        assert.strictEqual(M.isExecName("C:\\x\\f." + ext), false, plat + " 不命中 win32 专属后缀 " + ext);
      }
      for (const ext of SPEC_EXEC_EXTENSIONS[plat]) {
        assert.strictEqual(M.isExecName("/x/f." + ext), true, plat + " 命中本平台后缀 " + ext);
      }
    });
  }
});

test("W4 tightenName 的 win32 形态：反斜杠 / UNC / 混合分隔剥成基本文件名，穿越段剥不掉目标名，控制字符与代理项替换，120 码元硬截断", () => {
  assert.strictEqual(M.tightenName("C:\\Users\\w\\report final.png"), "report final.png");
  assert.strictEqual(M.tightenName("\\\\server\\share\\docs\\file.txt"), "file.txt", "UNC 取最后一段");
  assert.strictEqual(M.tightenName("C:/Users\\w/mixed.txt"), "mixed.txt", "正反斜杠混用");
  assert.strictEqual(M.tightenName("..\\..\\evil.txt"), "evil.txt", "穿越段剥成基本名");
  assert.strictEqual(M.tightenName("C:\\..\\x.txt"), "x.txt");
  assert.strictEqual(M.tightenName("dir\\"), null, "以分隔符结尾：基本名为空");
  assert.strictEqual(M.tightenName("dir/"), null);
  assert.strictEqual(M.tightenName("\\"), null);
  assert.strictEqual(M.tightenName("///"), null);
  assert.strictEqual(M.tightenName("a\u0000b.txt"), "a_b.txt", "控制字符替换成下划线");
  assert.strictEqual(M.tightenName("x\u2028y.txt"), "x_y.txt", "U+2028 行分隔符同 Controls 处理");
  assert.strictEqual(M.tightenName("a\u{1F600}b.txt"), "a__b.txt", "增补平面字符占两个码元，逐码元替换");
  assert.strictEqual(M.tightenName("x".repeat(200)).length, M.SUGGESTED_NAME_MAX, "硬截到 120 码元");
  assert.strictEqual(M.tightenName("x".repeat(200)), "x".repeat(M.SUGGESTED_NAME_MAX));
  assert.strictEqual(M.tightenName("\u{1F600}".repeat(100)).length, M.SUGGESTED_NAME_MAX,
    "代理项替换成对下划线后再截断：长度按码元数计");
  assert.strictEqual(M.tightenName("."), null);
  assert.strictEqual(M.tightenName(".."), null);
  assert.strictEqual(M.tightenName(""), null);
  assert.strictEqual(M.tightenName(null), null);
  assert.strictEqual(M.tightenName(undefined), null);
  assert.strictEqual(M.tightenName(7), null);
});

test("W5 tightenName 按规格放行的 win32 形态（钉现状，防无声变化）：保留设备名、结尾点与空格、盘符段", () => {
  // 动作分册 §6 只要求「基本文件名、≤120 码元、无控制字符、不是 ./..」；保留设备名与结尾点空格是
  // Windows 文件系统语义，由下游把关：主进程赎回侧的目的地 / 路径规则（win32 双跑表）与暂存写失败按
  // no_target 收口。这里钉住现状：将来若在收紧一环加防护，这些断言就是要有意更新的事实。
  for (const name of ["con", "prn", "aux", "nul", "com1", "lpt9", "nul.txt", "com1.zip"]) {
    assert.strictEqual(M.tightenName(name), name, "保留设备名形态按规格放行: " + name);
  }
  assert.strictEqual(M.tightenName("report."), "report.", "结尾点原样保留");
  assert.strictEqual(M.tightenName("report. "), "report. ", "结尾点与空格原样保留");
  assert.strictEqual(M.tightenName(" x.txt"), " x.txt", "前导空格不是规格里的收紧项");
  // R1 审查 P3-4 收紧：冒号（Windows 盘符 / ADS 语法）在收紧一环替换成下划线（2026-12-06 修复，有意更新此钉）
  assert.strictEqual(M.tightenName("C:"), "C_", "裸盘符段的冒号替换成下划线");
  assert.strictEqual(M.tightenName("C:evil.txt"), "C_evil.txt", "盘符相对形态的冒号同样替换");
});

test("W6 win32 词法下的文件名拼接不变量：票据 / 结果名过 path.win32.join 后基本名仍精确匹配族正则；点开头的临时文件名永不进任何族", () => {
  const ticketName = "assets-ticket-" + HEX32 + ".json";
  const resultName = "assets-result-" + HEX32 + ".json";
  for (const name of [ticketName, resultName]) {
    const joined = path.win32.join(WIN_RUNTIME, name);
    assert.strictEqual(path.win32.dirname(joined), WIN_RUNTIME, "win32 join 不改目录段: " + name);
    assert.strictEqual(path.win32.basename(joined), name, "win32 join 不改文件名: " + name);
  }
  assert.ok(TICKET_RE.test(path.win32.basename(path.win32.join(WIN_RUNTIME, ticketName))), "win32 扫目录按同一正则仍认得票据");
  assert.ok(RESULT_RE.test(path.win32.basename(path.win32.join(WIN_RUNTIME, resultName))), "结果文件同理");
  assert.ok(M.REQ_RE.test("assets-req-000000000001-" + HEX32 + ".json"), "请求族正则（导出常量）对 win32 词法中立");
  assert.ok(M.ACK_RE.test("assets-ack-" + HEX32 + ".json"), "应答族正则同理");
  // 写入方的临时文件名（extension-assets 的 atomicWriteText 与主进程的结果临时文件，动作分册 §4）：
  // 都以 "." 开头，不得匹配任何族正则——读取方与启动清理永远不会把它们当协议文件。
  const pid = 4321;
  const stamp = 1700000000000;
  const temps = [
    "." + ticketName + ".tmp." + pid + "." + stamp,
    ".assets-result.tmp." + pid + "." + stamp,
    ".assets-req-000000000001-" + HEX32 + ".json.tmp." + pid + "." + stamp,
  ];
  for (const temp of temps) {
    assert.ok(temp.startsWith("."), "临时文件名以点开头: " + temp);
    assert.ok(!TICKET_RE.test(temp), "不匹配票据族");
    assert.ok(!RESULT_RE.test(temp), "不匹配结果族");
    assert.ok(!M.REQ_RE.test(temp), "不匹配请求族");
    assert.ok(!M.ACK_RE.test(temp), "不匹配应答族");
  }
});

test("W7 tightenName 的全部输出在 path.win32.join 下不越出暂存目录（纯字符串性质，覆盖 win32 词法）", () => {
  const nasty = [
    "C:\\Users\\w\\a.txt", "..\\..\\a.txt", "../a.txt", "a/b/c.txt", "\\\\srv\\s\\a.txt",
    "....txt", "a．txt", "con", "nul.txt", ".. ", "...", "....", "C:", "a\u0000b", "\u{1F600}".repeat(80) + ".txt",
    "x".repeat(300), " n .txt ", ".\\a.txt", "./a.txt", "dir\\sub\\a.txt", "／etc／passwd", "ａ．ｔｘｔ",
  ];
  for (const raw of nasty) {
    const out = M.tightenName(raw);
    if (out === null) continue;
    assert.ok(!/[\\/]/.test(out), "输出不含任何路径分隔符: " + JSON.stringify(raw));
    assert.notStrictEqual(out, ".", "输出不是 .");
    assert.notStrictEqual(out, "..", "输出不是 ..");
    const joined = path.win32.join(STAGING_DIR, out);
    assert.strictEqual(path.win32.dirname(joined), STAGING_DIR, "win32 词法下仍在暂存目录内: " + JSON.stringify(raw) + " -> " + out);
    // 暂存最终路径拼进票据时同理：path 字段与 suggestedName 的目录段必须自洽
    const stagedPath = path.win32.join(WIN_RUNTIME, "assets-staging", HEX32, out);
    assert.strictEqual(stagedPath, STAGING_DIR + "\\" + out, "票据 path 的拼接形状: " + JSON.stringify(raw));
  }
});
