"use strict";
// 用 CommonJS 写这个测试文件：全量脚本 scripts/check_all.py 只收 tests/*.test.cjs，.mjs 测试不会被执行。
// 入口是 CommonJS（顶层 extension-main.cjs，见 specs/context-insights-extension.md §5）：经 createRequire 加载。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const { EventEmitter } = require("node:events");
const requirePlugin = createRequire(__filename);
// 扩展进程按 ZUSAGE_PLUGIN_RUNTIME 定位运行目录（未设则用标准的 ~/.zcode/zcode-token-usage-statusbar）：
// 测试指向临时目录，activate() 的 mkdir / watch / 轮询都不落在个人运行目录上（AGENTS.md §6）
const RUNTIME_TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-runtime-"));
process.env.ZUSAGE_PLUGIN_RUNTIME = RUNTIME_TMP;
process.on("exit", () => { try { fs.rmSync(RUNTIME_TMP, { recursive: true, force: true }); } catch { /* ignore */ } });
const { activate, enrichContextPaths, revealOrOpenFolder, contextDiff } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");

test("extension.mjs phase 1: dot badge, views, context_snapshot and commands", async () => {
  const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-data-"));
  const slotUpdates = [];
  const openedViews = [];
  const registeredViews = {};
  const registeredCommands = {};

  const ctx = {
    extension: {
      id: "zcode-token-usage-statusbar",
      version: "1.5.25",
      path: path.resolve("plugins/zcode-token-usage-statusbar"),
      dataPath,
    },
    log: { info() {}, warn() {}, error() {} },
    slots: {
      update(itemId, patch, scope) {
        slotUpdates.push({ itemId, patch, scope });
      },
    },
    views: {
      register(id, def) {
        registeredViews[id] = def;
        return { dispose() {} };
      },
      async open(id, scope) {
        openedViews.push({ id, scope });
      },
    },
    commands: {
      register(id, run) {
        registeredCommands[id] = run;
        return { dispose() {} };
      },
    },
    env: {
      async get() { return { locale: "zh-CN" }; },
      onDidChange() { return { dispose() {} }; },
    },
    workbench: {
      async visibleSessions() {
        return [{ sessionId: "sess_1", isDraft: false, focused: true }];
      },
      onDidChange() { return { dispose() {} }; },
    },
    context: {
      async get({ sessionId }) {
        return sessionId === "sess_1"
          ? { sessionId: "sess_1", estimatedTokens: 1200, categories: [{ id: "messages", tokens: 1200, chars: 4800 }] }
          : null;
      },
      onDidChange() { return { dispose() {} }; },
    },
  };

  const handle = await activate(ctx);
  try {
    // 1. First activation sets dot badge on insights
    // （行情挂载在真实清单声明市场贡献时会另发 market / market-chip 两条 visible:false；本文件只看 insights 条目）
    assert.deepEqual(slotUpdates.find((u) => u.itemId === "insights"), { itemId: "insights", patch: { badge: "dot" }, scope: "app" });

    // 2. Opening insights view clears dot badge and persists ui-state.json
    const closeListeners = [];
    registeredViews.insights.onDidOpen({
      id: "v-ins-1",
      notify() {},
      onDidClose(fn) { closeListeners.push(fn); return { dispose() {} }; },
    });
    assert.deepEqual(slotUpdates.filter((u) => u.itemId === "insights")[1], { itemId: "insights", patch: { badge: null }, scope: "app" });
    const persisted = JSON.parse(fs.readFileSync(path.join(dataPath, "ui-state.json"), "utf8"));
    assert.equal(persisted.insightsSeen, true);

    // 3. context_snapshot returns composition for focused session
    const snap = await registeredViews.context.tools.context_snapshot.run({}, { view: { id: "v-ctx-1", sessionId: "sess_1" } });
    assert.equal(snap.status, "ready");
    assert.equal(snap.sessionId, "sess_1");
    assert.equal(snap.composition.estimatedTokens, 1200);

    // 4. Commands call views.open
    await registeredCommands["open-insights"]({ scope: { kind: "app" } });
    await registeredCommands["open-context"]({ scope: { kind: "session", sessionId: "sess_1" } });
    assert.deepEqual(openedViews, [
      { id: "insights", scope: "app" },
      { id: "context", scope: { sessionId: "sess_1" } },
    ]);
  } finally {
    handle.dispose();
    fs.rmSync(dataPath, { recursive: true, force: true });
  }
});

test("enrichContextPaths resolves instruction files, skills, bundled skills, MCP tools and workspace", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ctx-paths-"));
  try {
    const homeDir = path.join(tmp, "home");
    const wsDir = path.join(tmp, "ws");
    const appRes = path.join(tmp, "Resources");
    const plugDir = path.join(homeDir, ".zcode", "cli", "plugins", "cache", "mkt", "my-plug", "1.0.0");

    fs.mkdirSync(path.join(homeDir, ".zcode", "skills", "lark-drive"), { recursive: true });
    fs.writeFileSync(path.join(homeDir, ".zcode", "skills", "lark-drive", "SKILL.md"), "# lark");
    fs.writeFileSync(path.join(homeDir, ".zcode", "AGENTS.md"), "# global");
    fs.mkdirSync(wsDir, { recursive: true });
    fs.writeFileSync(path.join(wsDir, "AGENTS.md"), "# ws");
    fs.mkdirSync(path.join(appRes, "glm", "packages", "pdf-plugin", "skills", "pdf"), { recursive: true });
    fs.writeFileSync(path.join(appRes, "glm", "packages", "pdf-plugin", "skills", "pdf", "SKILL.md"), "# pdf");
    fs.writeFileSync(path.join(appRes, "glm", "zcode.cjs"), "// engine");
    fs.mkdirSync(path.join(plugDir, "skills", "plug-skill"), { recursive: true });
    fs.writeFileSync(path.join(plugDir, "skills", "plug-skill", "SKILL.md"), "# plug");
    fs.writeFileSync(path.join(plugDir, ".mcp.json"), JSON.stringify({ mcpServers: { demo: {} } }));

    const composition = {
      categories: [
        {
          id: "meta_user_context",
          tokens: 1000,
          chars: 4000,
          items: [{ name: path.join(wsDir, "AGENTS.md"), tokens: 800 }],
        },
        {
          id: "skills",
          tokens: 500,
          chars: 2000,
          items: [
            { name: "lark-drive", tokens: 200 },
            { name: "pdf", tokens: 150 },
            { name: "my-plug:plug-skill", tokens: 150 },
          ],
        },
        {
          id: "mcp_tool_schemas",
          tokens: 300,
          chars: 1200,
          items: [{ name: "mcp__demo__ping", tokens: 300 }],
        },
        {
          id: "system_prompt",
          tokens: 200,
          chars: 800,
          items: [{ name: "Core", tokens: 200 }],
        },
      ],
    };

    const res = enrichContextPaths(composition, {
      homeDir,
      workspaceDir: wsDir,
      appResourcesDir: appRes,
      installedPlugins: [{ id: "my-plug@mkt", name: "my-plug", installPath: plugDir }],
    });

    assert.equal(res.workspaceDir, wsDir);
    assert.equal(res.itemPaths.meta_user_context[path.join(wsDir, "AGENTS.md")], path.join(wsDir, "AGENTS.md"));
    assert.equal(res.itemPaths.skills["lark-drive"], path.join(homeDir, ".zcode", "skills", "lark-drive", "SKILL.md"));
    assert.equal(res.itemPaths.skills["pdf"], path.join(appRes, "glm", "packages", "pdf-plugin", "skills", "pdf", "SKILL.md"));
    assert.equal(res.itemPaths.skills["my-plug:plug-skill"], path.join(plugDir, "skills", "plug-skill", "SKILL.md"));
    assert.equal(res.itemPaths.mcp_tool_schemas["mcp__demo__ping"], path.join(plugDir, ".mcp.json"));
    assert.equal(res.categories.system_prompt[0].path, path.join(appRes, "glm", "zcode.cjs"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("revealOrOpenFolder enforces allowedRoots and reveals files vs opens directories", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-open-folder-"));
  try {
    const allowedDir = path.join(tmp, "allowed");
    const subFile = path.join(allowedDir, "AGENTS.md");
    fs.mkdirSync(allowedDir, { recursive: true });
    fs.writeFileSync(subFile, "hi");

    const calls = [];
    const mockExec = (cmd, args, _opts, cb) => {
      calls.push({ cmd, args });
      cb(null);
    };

    // Rejects outside allowedRoots
    const denied = await revealOrOpenFolder("/etc/passwd", {
      allowedRoots: [allowedDir],
      platform: "darwin",
      execFn: mockExec,
      homeDir: allowedDir,
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.error, "forbidden-path");
    assert.equal(calls.length, 0);

    // Reveals file with -R on darwin (never executes file)
    const fileRes = await revealOrOpenFolder(subFile, {
      allowedRoots: [allowedDir],
      platform: "darwin",
      execFn: mockExec,
      homeDir: allowedDir,
    });
    assert.equal(fileRes.ok, true);
    assert.deepEqual(calls[0], { cmd: "open", args: ["-R", subFile] });

    // Opens directory directly on darwin
    const dirRes = await revealOrOpenFolder(allowedDir, {
      allowedRoots: [allowedDir],
      platform: "darwin",
      execFn: mockExec,
      homeDir: allowedDir,
    });
    assert.equal(dirRes.ok, true);
    assert.equal(calls[1].cmd, "open");
    assert.equal(calls[1].args.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("browserOptions clamps limits and only forwards well-formed turnId / before cursor", async () => {
  const { browserOptions } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  assert.deepEqual(browserOptions(undefined), { limit: 80, offset: 0 });
  assert.deepEqual(browserOptions({ limit: 9999, offset: -5 }), { limit: 300, offset: 0 });
  assert.deepEqual(browserOptions({ limit: "40", offset: "3" }), { limit: 40, offset: 3 });
  assert.deepEqual(browserOptions({ limit: "x", offset: null }), { limit: 80, offset: 0 });
  assert.deepEqual(browserOptions({ turnId: "turn_1" }), { limit: 80, offset: 0, turnId: "turn_1" });
  assert.deepEqual(browserOptions({ turnId: "" }), { limit: 80, offset: 0 }, "空轮号不透传");
  assert.deepEqual(browserOptions({ turnId: "x".repeat(129) }), { limit: 80, offset: 0 }, "超长轮号不透传");
  assert.deepEqual(browserOptions({ before: { s: 4, t: 1700000000000, id: "m4" } }), { limit: 80, offset: 0, before: { s: 4, t: 1700000000000, id: "m4" } });
  assert.deepEqual(browserOptions({ before: { s: "7", id: 5 } }), { limit: 80, offset: 0, before: { s: 7, t: 0, id: "5" } });
  assert.deepEqual(browserOptions({ before: { t: 1 } }), { limit: 80, offset: 0 }, "游标缺 s 不透传");
  assert.deepEqual(browserOptions({ before: { s: "x", t: 1 } }), { limit: 80, offset: 0 }, "游标 s 非数字不透传");
  assert.deepEqual(browserOptions({ before: { s: null, t: 1 } }), { limit: 80, offset: 0 }, "游标 s 为 null 不透传");
  assert.deepEqual(browserOptions({ before: { s: "", t: 1 } }), { limit: 80, offset: 0 }, "游标 s 为空串不透传（Number(\"\") 会变成 0）");
  assert.deepEqual(browserOptions({ before: { s: "  12 ", t: 1, id: "m" } }), { limit: 80, offset: 0, before: { s: 12, t: 1, id: "m" } }, "数字字符串照收");
  assert.deepEqual(browserOptions({ before: { s: Infinity } }), { limit: 80, offset: 0 }, "游标 s 为 Infinity 不透传");
  assert.deepEqual(browserOptions({ before: "4" }), { limit: 80, offset: 0 }, "游标不是对象不透传");
  const b = browserOptions({ before: { s: 1, id: "x".repeat(200) } });
  assert.equal(b.before.id.length, 128, "id 截断");
});

test("capture config helpers read/write the on/off switch atomically (temp path, never the real runtime dir)", async () => {
  const { readCaptureConfig, writeCaptureConfig } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-capture-"));
  const cfg = path.join(dir, "req-capture.json");
  try {
    assert.deepEqual(readCaptureConfig(cfg), { enabled: false }, "文件不存在=关闭");
    assert.deepEqual(writeCaptureConfig(cfg, true), { enabled: true });
    assert.deepEqual(JSON.parse(fs.readFileSync(cfg, "utf8")), { enabled: true }, "只写 enabled 一个键");
    assert.deepEqual(writeCaptureConfig(cfg, false), { enabled: false });
    assert.deepEqual(JSON.parse(fs.readFileSync(cfg, "utf8")), { enabled: false });
    assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith(".")).length, 0, "临时文件已改名，不留残骸");
    assert.deepEqual(writeCaptureConfig(cfg, "yes"), { enabled: false }, "非布尔值一律当关闭，不写 enabled:\"yes\"");
    assert.deepEqual(JSON.parse(fs.readFileSync(cfg, "utf8")), { enabled: false });
    fs.writeFileSync(cfg, "{broken");
    assert.deepEqual(readCaptureConfig(cfg), { enabled: false }, "损坏配置按关闭");
    fs.writeFileSync(cfg, '{"enabled":"yes"}');
    assert.deepEqual(readCaptureConfig(cfg), { enabled: false }, "只有布尔 true 才算开启");
    fs.writeFileSync(cfg, "[true]");
    assert.deepEqual(readCaptureConfig(cfg), { enabled: false });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("revealOrOpenFolder: a symlink inside the allowed root that resolves outside is refused", async () => {
  const { revealOrOpenFolder } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-symlink-"));
  const root = path.join(base, "root");
  const outside = path.join(base, "outside");
  const real = path.join(base, "root", "real");
  // finally 里要摘这条链接：不能声明在 try 块内（块级作用域，finally 看不见，摘除会静默失败）
  const link = path.join(root, "escape");
  fs.mkdirSync(root); fs.mkdirSync(outside); fs.mkdirSync(real);
  try {
    // Windows 建目录符号链接要特权，junction 免特权、同样被 realpath 解析：用它覆盖同一条越界守卫
    fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
    const opened = [];
    const execFn = (cmd, args, opts, cb) => { opened.push(args[0]); cb(null); };
    const opts = { allowedRoots: [root], platform: "darwin", execFn, homeDir: base };
    assert.deepEqual(await revealOrOpenFolder(path.join(root, "escape"), opts), { ok: false, error: "forbidden-path" });
    assert.deepEqual(opened, [], "没有调用任何打开命令");
    assert.equal((await revealOrOpenFolder(real, opts)).ok, true, "对照：根内的真实目录照常打开");
    assert.equal(opened.length, 1);
  } finally {
    // 先摘链接再递归清理：Node 的 rmSync(recursive) 在 Windows 上会把 junction 当目录、顺着它删目标内容，
    // 清到悬空处半途放弃，每跑一次在 %TEMP% 留一份残骸（目标 outside 在 base 内，不会越界）
    try { fs.unlinkSync(link); } catch { /* ignore */ }
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("insights_open_session rejects session ids that are not shaped like sess_<id>", async () => {
  const { activate } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  const opened = [];
  const registeredViews = {};
  const ctx = {
    extension: { id: "zcode-token-usage-statusbar", version: "t", path: path.resolve("plugins/zcode-token-usage-statusbar"), dataPath: fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-sid-")) },
    log: { info() {}, warn() {}, error() {} },
    slots: { update() {} },
    views: { register(id, def) { registeredViews[id] = def; return { dispose() {} }; }, async open() {} },
    sessions: { async openSession(arg) { opened.push(arg); } },
    commands: { register() { return { dispose() {} }; } },
    env: { async get() { return { locale: "zh-CN" }; }, onDidChange() { return { dispose() {} }; } },
    workbench: { async visibleSessions() { return []; }, onDidChange() { return { dispose() {} }; } },
    context: { async get() { return null; }, onDidChange() { return { dispose() {} }; } },
  };
  const handle = await activate(ctx);
  try {
    const run = (sessionId) => registeredViews.insights.tools.insights_open_session.run({ sessionId });
    assert.deepEqual(await run("../etc/passwd"), { ok: false, error: "invalid sessionId" });
    assert.deepEqual(await run("sess_../x"), { ok: false, error: "invalid sessionId" });
    assert.deepEqual(await run("msg_abc"), { ok: false, error: "invalid sessionId" });
    assert.deepEqual(await run("sess_" + "a".repeat(121)), { ok: false, error: "invalid sessionId" });
    assert.deepEqual(opened, [], "形状不对的没有交给宿主");
    assert.deepEqual(await run("sess_5f40506b-dfd2-4834-b948-844a9066f4e0"), { ok: true });
    assert.equal(opened.length, 1);
  } finally { handle.dispose(); fs.rmSync(ctx.extension.dataPath, { recursive: true, force: true }); }
});

test("zusage CLI: interpreter candidates follow the main bridge (configured -> derived managed entries -> hooks chain)", () => {
  const { pythonCandidates, readJsonSafe } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-py-"));
  try {
    // 运行目录锚点派生的宿主托管稳定入口（bin/zcode-python，production→preview），排在 PATH 名之前：
    // 扩展宿主没被注入 preinstalled bin PATH 时也能命中。
    // 只列真实存在的入口：机器没有托管资源时不加注定 ENOENT 的候选。
    const exeName = (plat) => (plat === "win32" ? "zcode-python.exe" : "zcode-python");
    const managed = (plat, release) => path.join(path.dirname(dir), "preinstalled-tools", release, "bin", exeName(plat));
    for (const release of ["production", "preview"]) {
      const bin = path.join(path.dirname(dir), "preinstalled-tools", release, "bin");
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, exeName("win32")), "");
      fs.writeFileSync(path.join(bin, exeName("darwin")), "");
    }
    // 没有配置：托管入口 + hooks 的回退链（宿主托管解释器 zcode-python 打头；Windows 没有 python3 别名，所以 python 在 python3 前）
    assert.deepEqual(pythonCandidates(dir, "win32"),
      [[managed("win32", "production")], [managed("win32", "preview")], ["zcode-python"], ["python"], ["python3"], ["py", "-3"]]);
    assert.deepEqual(pythonCandidates(dir, "darwin").slice(2),
      [["zcode-python"], ["python3"], ["python"], ["py", "-3"]]);
    // 配置里的 python_path 优先：安装与 SessionStart 经 reconcile 维护它（托管入口/自动值）
    const configured = path.join(dir, "Python312", "python.exe");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ python_path: "  " + configured + "  " }));
    assert.equal(pythonCandidates(dir, "darwin")[0][0], configured);
    assert.equal(pythonCandidates(dir, "darwin").length, 7);
    assert.deepEqual(pythonCandidates(dir, "darwin").slice(1, 3), [[managed("darwin", "production")], [managed("darwin", "preview")]]);
    // 与链里的候选同名时不重复列；带 BOM 的 config.json 也要读得出（主桥读宿主 config.json 同款处理）
    fs.writeFileSync(path.join(dir, "config.json"), "﻿" + JSON.stringify({ python_path: "python" }));
    assert.deepEqual(readJsonSafe(path.join(dir, "config.json")), { python_path: "python" });
    assert.deepEqual(pythonCandidates(dir, "darwin"),
      [["python"], [managed("darwin", "production")], [managed("darwin", "preview")], ["zcode-python"], ["python3"], ["py", "-3"]]);
    // 配置损坏：退回回退链，不抛
    fs.writeFileSync(path.join(dir, "config.json"), "{broken");
    assert.deepEqual(pythonCandidates(dir, "win32"),
      [[managed("win32", "production")], [managed("win32", "preview")], ["zcode-python"], ["python"], ["python3"], ["py", "-3"]]);
    // 入口不存在（如未装托管资源）：不列入派生候选，回退链照常
    fs.rmSync(path.join(path.dirname(dir), "preinstalled-tools"), { recursive: true, force: true });
    assert.deepEqual(pythonCandidates(dir, "win32"), [["zcode-python"], ["python"], ["python3"], ["py", "-3"]]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("zusage CLI: an unusable interpreter yields to the next candidate; a script failure does not", async () => {
  const { runZusageCli, interpreterUnusable } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  // 错误对象照 execFile 的真实形状写（见下面的真进程用例）：拉不起来 code 是字符串，非零退出 code 是数值的退出码
  for (const err of [{ code: "ENOENT" }, { code: "EINVAL" }, { code: "EACCES" }, { code: "ENOTDIR" }, { code: 9009 }]) {
    assert.equal(interpreterUnusable(err), true, "不可用：" + JSON.stringify(err));
  }
  assert.equal(interpreterUnusable({ status: 9009 }), false, "退出码不在 status 上：这种形状不是 execFile 会给的");
  for (const err of [null, { status: 1 }, { code: 1, message: "boom" }, { status: 2 }]) {
    assert.equal(interpreterUnusable(err), false, "脚本自身失败：" + JSON.stringify(err));
  }
  const calls = [];
  // python、python3 不在 PATH；py 能启动但……；第 4 个候选（配置里的解释器）才真正跑起来
  const replies = [{ err: { code: "ENOENT" } }, { err: { code: "ENOENT" } }, { err: { code: 9009, message: "Python was not found; run without arguments to install from the Microsoft Store" } },
                   { stdout: JSON.stringify({ ok: true, n: 1 }) }];
  const execFile = (file, args, opts, cb) => {
    calls.push({ file, args, opts });
    const r = replies.shift();
    setImmediate(() => cb(r.err || null, r.stdout || ""));
  };
  const candidates = [["python"], ["python3"], ["py", "-3"], [path.join(dirOf("opt"), "venv", "bin", "python3")]];
  const out = await runZusageCli(path.join(dirOf("plugin"), "dir"), ["insights", "7"], { execFile, candidates });
  assert.deepEqual(out, { ok: true, n: 1 });
  assert.deepEqual(calls.map((c) => c.file), ["python", "python3", "py", candidates[3][0]]);
  assert.deepEqual(calls[2].args, ["-3", "-B", "-X", "utf8", path.join(dirOf("plugin"), "dir", "zusage.py"), "insights", "7"],
    "-3 在脚本之前；-X utf8 让 stderr 也按 UTF-8 写（zusage.py 只钉了 stdout）");
  assert.equal(calls[0].opts.windowsHide, true, "不闪控制台窗口");
  const failing = (_file, _args, _opts, cb) => setImmediate(() => cb({ status: 1, message: "Traceback" }, ""));
  assert.deepEqual(await runZusageCli(path.join(dirOf("plugin"), "dir"), ["session-stats", "s"], { execFile: failing, candidates }),
    { ok: false, error: "Traceback" }, "脚本自己失败：如实报错，不换解释器重跑");
  const missing = (_file, _args, _opts, cb) => setImmediate(() => cb({ code: "ENOENT" }, ""));
  const gone = await runZusageCli(path.join(dirOf("plugin"), "dir"), [], { execFile: missing,
    candidates: [["python"], ["python3"]] });
  assert.deepEqual(gone, { ok: false, error: "python not found (python: ENOENT; python3: ENOENT)" }, "全部不可用时带上各候选的原因");
  function dirOf(name) { return process.platform === "win32" ? path.parse(process.cwd()).root + name : "/" + name; }
});

test("atomic JSON write retries a transiently locked target and never leaves a .tmp behind", () => {
  const { renameWithRetry } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-rename-"));
  const realRename = fs.renameSync;
  const refusal = (code) => () => { const e = new Error(code + ": operation not permitted"); e.code = code; throw e; };
  try {
    const target = path.join(dir, "ext-open-request.json");
    fs.writeFileSync(target, "old");
    let left = 2;
    fs.renameSync = (a, b) => { if (left > 0) { left -= 1; refusal("EPERM")(); } return realRename(a, b); };
    const tmp = path.join(dir, ".ext-open-request.tmp.1");
    fs.writeFileSync(tmp, "new");
    renameWithRetry(tmp, target);
    assert.equal(fs.readFileSync(target, "utf8"), "new");
    assert.deepEqual(fs.readdirSync(dir), ["ext-open-request.json"], "瞬时被拒后重试成功，临时文件不残留");

    fs.renameSync = refusal("EPERM");
    fs.writeFileSync(path.join(dir, ".stuck.tmp"), "x");
    assert.throws(() => renameWithRetry(path.join(dir, ".stuck.tmp"), target), /EPERM/);
    assert.deepEqual(fs.readdirSync(dir), ["ext-open-request.json"], "始终被拒：抛出并清掉临时文件");

    fs.renameSync = refusal("ENOENT");
    fs.writeFileSync(path.join(dir, ".other.tmp"), "x");
    assert.throws(() => renameWithRetry(path.join(dir, ".other.tmp"), target), /ENOENT/);
    assert.deepEqual(fs.readdirSync(dir), ["ext-open-request.json"], "非瞬时错误不重试，临时文件同样清掉");
  } finally { fs.renameSync = realRename; fs.rmSync(dir, { recursive: true, force: true }); }
});

test("zusage CLI (real spawn, Windows): a candidate that exits 9009 yields to the next one", { skip: process.platform !== "win32" }, async () => {
  // 替身用例里的错误形状是人写的，这里用真进程锁死：execFile 把非零退出的退出码放在 err.code（数值）上，
  // 没有 status 字段——按 err.status 判 9009 的实现在替身用例里绿、在真机上不成立
  const { runZusageCli } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  const plugin = path.resolve("plugins/zcode-token-usage-statusbar");
  const reply = path.join(RUNTIME_TMP, "reply.json");
  fs.writeFileSync(reply, '{"ok":true}');
  try {
    const out = await runZusageCli(plugin, ["insights", "7"], { candidates: [
      ["cmd.exe", "/c", "exit", "9009"],   // 应用商店占位别名的行为：能启动、退出码 9009
      ["cmd.exe", "/c", "type", reply, "&", "rem"],   // 下一个候选：回一行合法 JSON，rem 吃掉后面的脚本参数
    ] });
    assert.deepEqual(out, { ok: true }, "9009 让位给下一个候选");
    const gone = await runZusageCli(plugin, [], { candidates: [["cmd.exe", "/c", "exit", "9009"]] });
    assert.deepEqual(gone, { ok: false, error: "python not found (cmd.exe: exit 9009)" });
  } finally { fs.rmSync(reply, { force: true }); }
});

function minimalCtx(opened) {
  return {
    extension: { id: "zcode-token-usage-statusbar", version: "t", path: path.resolve("plugins/zcode-token-usage-statusbar"),
      dataPath: fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-poll-")) },
    log: { info() {}, warn() {}, error() {} },
    slots: { update() {} },
    views: { register() { return { dispose() {} }; },
      async open(id, scope) { opened.push(scope === undefined ? id : { id, sessionId: scope.sessionId }); } },
    commands: { register() { return { dispose() {} }; } },
    env: { async get() { return { locale: "zh-CN" }; }, onDidChange() { return { dispose() {} }; } },
    workbench: { async visibleSessions() { return []; }, onDidChange() { return { dispose() {} }; } },
    context: { async get() { return null; }, onDidChange() { return { dispose() {} }; } },
  };
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/* 有界等待：条件成立即返回，至多等 5 秒（#747 同族去噪——固定 sleep 在满载机器上是竞窗，
 * 本文件的「写请求 → sleep(150) → 断言效果」在全量并跑时两次红在同一条用例上） */
const waitFor = async (predicate, label) => {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(10);
  }
  assert.ok(predicate(), "5 秒内没有等到：" + label);
};

test("open-request bridge: a request file that predates activation is not replayed; later requests are picked up and gated by the sessionId shape; dispose stops the poll", async () => {
  const { activate, runtimeDir } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  assert.equal(runtimeDir, RUNTIME_TMP, "测试经 ZUSAGE_PLUGIN_RUNTIME 指向临时运行目录，不碰个人运行目录");
  const reqPath = path.join(runtimeDir, "ext-open-request.json");
  const opened = [];
  const intervals = [];
  const realSetInterval = global.setInterval, realClearInterval = global.clearInterval;
  global.setInterval = (fn, ms) => { const id = { fn, ms, cleared: false }; intervals.push(id); return id; };
  global.clearInterval = (id) => { if (id && typeof id === "object") id.cleared = true; };
  let handle = null;
  try {
    fs.writeFileSync(reqPath, JSON.stringify({ id: "before-activate", viewId: "insights", ts: Date.now() }));
    handle = await activate(minimalCtx(opened));
    await sleep(250);   // 激活即取一次种子（异步 stat）
    // macOS 的 fs.watch 会把建监听之前刚落盘的写入补发给新 watcher：上面这 250ms 里 watcher 路径
    // 已经排定并处理过一次，靠的是激活时按 id 种下的去重，而不是轮询的 mtime 种子
    assert.deepEqual(opened, [], "激活前已在的请求文件不当成新请求，不重放");
    const poll = intervals.find((i) => i.ms === 10000);
    assert.ok(poll, "登记了 10 秒轮询");
    assert.equal(intervals.length, 1, "只有这一个周期定时器，没有快轮询档");
    // 平台无关的锁：直接触碰请求文件（id 与内容不变、mtime 前移），让 watcher 与轮询两条路径都
    // 再次排定处理——已种下的 id 必须被去重（Windows / Linux 的 fs.watch 不补发既有文件，
    // 只靠上面那次自然事件在这两个平台上锁不住这层保护）
    const touched = new Date(Date.now() + 4000);
    fs.utimesSync(reqPath, touched, touched);
    poll.fn();
    await sleep(150);
    assert.deepEqual(opened, [], "激活前已在的请求文件经 watcher / 轮询再次被看到也不重放（按 id 去重）");
    const bump = (body) => {
      fs.writeFileSync(reqPath, JSON.stringify({ ts: Date.now(), ...body }));
      const later = new Date(Date.now() + 5000);
      fs.utimesSync(reqPath, later, later);   // 文件系统时钟粒度粗时两次写入可能同 mtime：显式拨后
    };
    bump({ id: "after-1", viewId: "context", sessionId: "../x" });
    poll.fn();
    await sleep(150);
    assert.deepEqual(opened, ["context"], "形状不对的 sessionId 不带会话打开");
    // 前缀对、形状不对（sess_../x）：只认前缀的旧写法会把它当会话 id 带上，必须按同一道正则门拒掉
    bump({ id: "after-1b", viewId: "context", sessionId: "sess_../x" });
    poll.fn();
    await sleep(150);
    assert.deepEqual(opened, ["context", "context"], "形状不对的 sessionId 不带会话打开（不止看前缀）");
    bump({ id: "after-2", viewId: "context", sessionId: "sess_5f40506b-dfd2-4834-b948-844a9066f4e0" });
    poll.fn();
    await sleep(150);
    assert.deepEqual(opened, ["context", "context", { id: "context", sessionId: "sess_5f40506b-dfd2-4834-b948-844a9066f4e0" }]);
    handle.dispose();
    assert.equal(poll.cleared, true, "dispose 清掉轮询");
  } finally {
    if (handle) handle.dispose();
    global.setInterval = realSetInterval;
    global.clearInterval = realClearInterval;
    try { fs.rmSync(reqPath, { force: true }); } catch { /* ignore */ }
  }
});

test("open-request bridge: a watcher that reports an error is closed and rebuilt by the next poll, and the poll delivers on its own", async () => {
  const { activate } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  fs.rmSync(path.join(RUNTIME_TMP, "ext-open-request.json"), { force: true });   // 上一条用例收尾已删，这里不依赖它
  const opened = [];
  const intervals = [];
  const realSetInterval = global.setInterval, realClearInterval = global.clearInterval, realWatch = fs.watch;
  global.setInterval = (fn, ms) => { const id = { fn, ms, cleared: false }; intervals.push(id); return id; };
  global.clearInterval = (id) => { if (id && typeof id === "object") id.cleared = true; };
  const watchers = [];
  fs.watch = (dir, cb) => {
    const w = new EventEmitter();
    w.closed = 0;
    w.close = () => { w.closed++; };
    watchers.push(w);
    return w;
  };
  let handle = null;
  try {
    handle = await activate(minimalCtx(opened));
    const poll = intervals.find((i) => i.ms === 10000);
    assert.ok(poll, "登记了 10 秒轮询");
    assert.equal(watchers.length, 1, "激活时建一个 watcher");
    // fs.watch 报 error 后不再派发事件：必须关掉并置空，留给轮询重建——否则唤起链到进程重启前只剩轮询
    watchers[0].emit("error", new Error("EPERM"));
    assert.equal(watchers[0].closed, 1, "报 error 的 watcher 被关掉");
    poll.fn();
    await sleep(150);
    assert.equal(watchers.length, 2, "下一次轮询重建了 watcher");
    assert.equal(watchers[1].closed, 0);
    // 轮询兜底要能独立送达：这里的 watcher 是不会派发事件的替身，新请求只靠轮询被看到
    // （真实监听在场的用例里，把轮询换成空操作照样能靠 fs.watch 过，锁不住这条路）
    const reqPath = path.join(RUNTIME_TMP, "ext-open-request.json");
    fs.writeFileSync(reqPath, JSON.stringify({ id: "after-rebuild", viewId: "context", sessionId: "sess_5f40506b-dfd2-4834-b948-844a9066f4e0", ts: Date.now() }));
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(reqPath, later, later);
    poll.fn();
    await sleep(150);
    assert.deepEqual(opened, [{ id: "context", sessionId: "sess_5f40506b-dfd2-4834-b948-844a9066f4e0" }], "watcher 不派发事件时，新请求经轮询送达");
    handle.dispose();
    assert.equal(watchers[1].closed, 1, "dispose 关掉在场的 watcher");
  } finally {
    if (handle) handle.dispose();
    global.setInterval = realSetInterval;
    global.clearInterval = realClearInterval;
    fs.watch = realWatch;
    try { fs.rmSync(path.join(RUNTIME_TMP, "ext-open-request.json"), { force: true }); } catch { /* ignore */ }
  }
});

test("insights_entry_enabled: only an explicit boolean false hides the nav entry, via slots.update on the insights item at app scope", async () => {
  // 侧边栏「上下文洞察」入口开关：扩展进程激活时读运行目录 config.json
  const { activate, runtimeDir } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  const cfgPath = path.join(runtimeDir, "config.json");
  const slotUpdates = [];
  const ctx = minimalCtx([]);
  ctx.slots = { update(itemId, patch, scope) { slotUpdates.push({ itemId, patch, scope }); } };
  const visiblePatches = () => slotUpdates.filter((u) => u.itemId === "insights" && "visible" in u.patch);
  const run = async (raw) => {
    slotUpdates.length = 0;
    if (raw === null) fs.rmSync(cfgPath, { force: true }); else fs.writeFileSync(cfgPath, raw);
    (await activate(ctx)).dispose();
    return visiblePatches();
  };
  try {
    // 显式 false：激活即隐藏左侧主导航的「上下文洞察」条目（App 作用域）
    const hidden = [{ itemId: "insights", patch: { visible: false }, scope: "app" }];
    assert.deepEqual(await run(JSON.stringify({ insights_entry_enabled: false })), hidden);
    assert.deepEqual(await run('{"insights_entry_enabled": false, "python_path": "python3"}'), hidden, "与其它键共存时同样生效");
    // 缺字段 / true / 非布尔：保持显示，不发 visible 补丁
    for (const raw of ["{}", '{"insights_entry_enabled": true}', '{"insights_entry_enabled": "false"}',
                       '{"insights_entry_enabled": 0}', '{"insights_entry_enabled": null}']) {
      assert.deepEqual(await run(raw), [], "不该隐藏：" + raw);
    }
    // 没有配置文件、损坏、非对象：同样保持显示
    for (const raw of [null, "{broken", "[false]", "null", '"false"']) {
      assert.deepEqual(await run(raw), [], "不该隐藏：" + String(raw));
    }
    // 带 BOM 的 config.json（部分 Windows 编辑器与 PowerShell 会写出）：readJsonSafe 先去掉 U+FEFF，同样生效
    assert.deepEqual(await run("\uFEFF" + JSON.stringify({ insights_entry_enabled: false })), hidden, "带 BOM 的配置同样隐藏");
    // 对照：缺字段时激活只发蓝点这一条更新，隐藏开关不影响蓝点逻辑
    assert.deepEqual(await run("{}"), []);
    assert.deepEqual(slotUpdates.filter((u) => u.itemId === "insights"), [{ itemId: "insights", patch: { badge: "dot" }, scope: "app" }], "缺字段时激活只发蓝点");
    // 宿主的 slots.update 抛错（如条目未声明）不能打断激活：吞掉异常，蓝点与视图注册照常进行
    const acceptingSlots = ctx.slots;
    const registeredViews = [];
    ctx.views.register = (id) => { registeredViews.push(id); return { dispose() {} }; };
    ctx.slots = {
      update(itemId, patch, scope) {
        if ("visible" in patch) throw new Error("not-declared");
        slotUpdates.push({ itemId, patch, scope });
      },
    };
    slotUpdates.length = 0;
    fs.writeFileSync(cfgPath, JSON.stringify({ insights_entry_enabled: false }));
    let handle = null;
    try {
      handle = await activate(ctx);
      assert.deepEqual(slotUpdates.filter((u) => u.itemId === "insights"), [{ itemId: "insights", patch: { badge: "dot" }, scope: "app" }], "插槽抛错后激活继续走到蓝点");
      // 行情视图在上下文与性能三个视图之后注册；它的两条 visible 补丁同样被上面的桩拒掉，不影响注册
      assert.deepEqual(registeredViews, ["insights", "context", "performance", "performance-overview", "performance-models", "market", "community"], "插槽抛错后视图照常注册（性能三页在上下文之后、行情挂载之前；社区讨论在行情挂载之后）");
    } finally {
      if (handle) handle.dispose();
      ctx.slots = acceptingSlots;
    }
  } finally {
    fs.rmSync(cfgPath, { force: true });
    fs.rmSync(ctx.extension.dataPath, { recursive: true, force: true });
  }
});

/* v504（issue #541）入口开关即时生效的夹具：替换身 slots.update
   （可按需让 visible 补丁抛错）、替换身 setInterval 与 fs.watch（watcher 替身保留回调，测试手动派发事件）。 */
function insightsLiveSetup(onVisible) {
  const slotUpdates = [], attempts = [], intervals = [], watchers = [];
  const ctx = minimalCtx([]);
  ctx.slots = {
    update(itemId, patch, scope) {
      if (itemId === "insights" && "visible" in patch) { attempts.push(patch.visible); if (onVisible) onVisible(); }
      slotUpdates.push({ itemId, patch, scope });
    },
  };
  const real = { setInterval: global.setInterval, clearInterval: global.clearInterval, watch: fs.watch };
  global.setInterval = (fn, ms) => { const id = { fn, ms, cleared: false }; intervals.push(id); return id; };
  global.clearInterval = (id) => { if (id && typeof id === "object") id.cleared = true; };
  fs.watch = (dir, cb) => { const w = new EventEmitter(); w.cb = cb; w.closed = 0; w.close = () => { w.closed++; }; watchers.push(w); return w; };
  const cfgPath = path.join(RUNTIME_TMP, "config.json");
  const writeCfg = (raw) => fs.writeFileSync(cfgPath, raw);
  return {
    ctx, slotUpdates, attempts, intervals, watchers, cfgPath, writeCfg,
    visible: () => slotUpdates.filter((u) => u.itemId === "insights" && "visible" in u.patch).map((u) => u.patch.visible),
    poll: () => intervals.find((i) => i.ms === 10000).fn(),
    restore() {
      global.setInterval = real.setInterval; global.clearInterval = real.clearInterval; fs.watch = real.watch;
      fs.rmSync(cfgPath, { force: true }); fs.rmSync(ctx.extension.dataPath, { recursive: true, force: true });
    },
  };
}

test("insights entry: config changes apply live via the poll and the watcher; unreadable config keeps the current state", async () => {
  const { activate } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  const h = insightsLiveSetup();
  let handle = null;
  try {
    h.writeCfg("{}");
    handle = await activate(h.ctx);
    assert.equal(h.intervals.length, 1, "没有新增周期定时器：入口开关复用请求文件的 10 秒轮询");
    h.poll();
    await sleep(150);
    assert.deepEqual(h.visible(), [], "显示状态：激活后的第一次轮询值没变，不发补丁");
    // 轮询路径：改成 false → 隐藏
    h.writeCfg(JSON.stringify({ insights_entry_enabled: false }));
    h.poll();
    await sleep(150);
    assert.deepEqual(h.visible(), [false], "轮询看到配置变化后隐藏");
    assert.deepEqual(h.slotUpdates.filter((u) => "visible" in u.patch).at(-1), { itemId: "insights", patch: { visible: false }, scope: "app" });
    // watcher 路径：改回 true → 恢复显示（清除覆盖）
    h.writeCfg(JSON.stringify({ insights_entry_enabled: true }));
    h.watchers.at(-1).cb("rename", "config.json");
    await sleep(150);
    assert.deepEqual(h.visible(), [false, null], "watcher 看到配置变化后恢复显示");
    // 别的文件的事件不触发；值没变不重打
    h.watchers.at(-1).cb("change", "other.json");
    h.poll();
    await sleep(150);
    assert.deepEqual(h.visible(), [false, null], "值没变不重打");
    // 隐藏期间读到损坏配置：保持隐藏，不闪回
    h.writeCfg(JSON.stringify({ insights_entry_enabled: false }));
    h.watchers.at(-1).cb("rename", "config.json");
    await sleep(150);
    h.writeCfg("{broken");
    h.poll();
    await sleep(150);
    assert.deepEqual(h.visible(), [false, null, false], "损坏配置不改变当前可见性");
    // 非布尔 "false"：按显示
    h.writeCfg(JSON.stringify({ insights_entry_enabled: "false" }));
    h.watchers.at(-1).cb("change", "config.json");
    await sleep(150);
    assert.deepEqual(h.visible(), [false, null, false, null]);
    // 轮询不比对 mtime：mtime 与上一拍完全相同、内容变了也要生效（时钟粒度粗的文件系统上连续两次写入会这样）
    const stamp = new Date(1700000000000);   // 整毫秒：写回后 stat 读到的 mtimeMs 与它逐位相等
    h.writeCfg(JSON.stringify({ insights_entry_enabled: false }));
    fs.utimesSync(h.cfgPath, stamp, stamp);
    h.poll();
    await sleep(150);
    assert.deepEqual(h.visible(), [false, null, false, null, false], "先按这枚 mtime 隐藏一次");
    h.writeCfg("{}");
    fs.utimesSync(h.cfgPath, stamp, stamp);
    h.poll();
    await sleep(150);
    assert.deepEqual(h.visible(), [false, null, false, null, false, null], "mtime 没变但内容变了：轮询照样生效");
    // watcher 报 error 被关掉后：轮询兜底
    h.writeCfg(JSON.stringify({ insights_entry_enabled: false }));
    const broken = h.watchers.at(-1);
    broken.emit("error", new Error("EPERM"));
    assert.equal(broken.closed, 1, "报 error 的 watcher 被关掉");
    h.poll();
    await sleep(150);
    assert.deepEqual(h.visible(), [false, null, false, null, false, null, false], "watcher 不在场时由轮询兜底");
    handle.dispose();
    assert.equal(h.intervals[0].cleared, true, "dispose 清掉轮询");
    assert.equal(h.watchers.at(-1).closed, 1, "dispose 关掉在场的 watcher");
  } finally {
    if (handle) handle.dispose();
    h.restore();
  }
});

test("insights entry: a rejected visible patch leaves the local state unchanged, so the next change retries", async () => {
  const { activate } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  let reject = true;   // visible 补丁先被宿主拒收（如条目未声明），测试中途放开
  const h = insightsLiveSetup(() => { if (reject) throw new Error("not-declared"); });
  let handle = null;
  try {
    h.writeCfg(JSON.stringify({ insights_entry_enabled: false }));
    handle = await activate(h.ctx);
    assert.deepEqual(h.visible(), [], "被拒收：没有生效的补丁");
    assert.ok(h.attempts.length >= 1, "激活时尝试过隐藏");
    await sleep(150);   // 激活时轮询还会补拍一次：同样被拒收
    assert.deepEqual(h.visible(), [], "补拍同样被拒收，仍无生效补丁");
    h.writeCfg(JSON.stringify({ insights_entry_enabled: true }));
    h.watchers.at(-1).cb("rename", "config.json");
    await sleep(150);
    assert.equal(h.attempts.includes(null), false, "本地状态仍是「显示」：改成 true 不发「恢复显示」补丁");
    reject = false;
    h.writeCfg(JSON.stringify({ insights_entry_enabled: false }));
    h.watchers.at(-1).cb("rename", "config.json");
    await sleep(150);
    assert.deepEqual(h.visible(), [false], "拒收解除后，再次隐藏时重试并被接受");
  } finally {
    if (handle) handle.dispose();
    h.restore();
  }
});

test("insights entry: a watcher event without a filename (platforms that pass null) is treated as a config change", async () => {
  const { activate } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  const h = insightsLiveSetup();
  let handle = null;
  try {
    h.writeCfg(JSON.stringify({ insights_entry_enabled: false }));
    handle = await activate(h.ctx);
    assert.deepEqual(h.visible(), [false]);
    await sleep(150);   // 激活时排下的防抖定时器先落定：否则它会在配置改完后重读，替被测的 watcher 路径补刀、掩盖变异
    h.writeCfg(JSON.stringify({ insights_entry_enabled: true }));
    h.watchers.at(-1).cb("rename", null);
    await sleep(150);
    assert.deepEqual(h.visible(), [false, null], "filename 为 null：两个文件都查，配置变化生效");
  } finally {
    if (handle) handle.dispose();
    h.restore();
  }
});

test("insights entry: dispose cancels a pending debounce, and a second event replaces the first timer", async () => {
  const { activate } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  const h = insightsLiveSetup();
  let handle = null;
  try {
    h.writeCfg("{}");
    handle = await activate(h.ctx);
    h.writeCfg(JSON.stringify({ insights_entry_enabled: false }));
    h.watchers.at(-1).cb("rename", "config.json");
    h.watchers.at(-1).cb("change", "config.json");   // 第二个事件应顶掉第一个定时器，而不是两个并存
    handle.dispose();
    handle = null;
    await sleep(150);
    assert.deepEqual(h.visible(), [], "停用后不再发补丁：挂起的防抖定时器都已被清掉");
  } finally {
    if (handle) handle.dispose();
    h.restore();
  }
});

test("insights entry: the poll tick applies immediately and is not held back by a pending debounce", async () => {
  const { activate } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  const h = insightsLiveSetup();
  let handle = null;
  try {
    h.writeCfg("{}");
    handle = await activate(h.ctx);
    await sleep(150);   // 激活期排下的防抖先落定
    h.writeCfg(JSON.stringify({ insights_entry_enabled: false }));
    h.watchers.at(-1).cb("rename", "config.json");   // 挂起一个 30ms 的防抖
    h.poll();                                          // 轮询这一拍不等防抖
    assert.deepEqual(h.visible(), [false], "轮询当拍即生效，不被挂起的防抖推迟");
  } finally {
    if (handle) handle.dispose();
    h.restore();
  }
});

test("market mount three-state: activation in a plugin dir WITHOUT extension-market.cjs writes marketMountError.missing=true to ext-status.json", async () => {
  // v661 三态自诊断：部署缺行情挂载件时（2026-12-07 事故形态），激活吞掉 MODULE_NOT_FOUND 但把
  // missing 标记写进 ext-status.json，面板才能区分「文件缺失」与「未运行」。变异 M5（missing 恒 false）由本用例抓住。
  const dir = RUNTIME_TMP;   // extension-main 经 ZUSAGE_PLUGIN_RUNTIME（模块级已设）写这里
  const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-data-"));
  const pluginDir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-plugin-nomkt-"));
  let handle = null;
  try {
    // 插件目录只有 manifest 与 extension-main 本体（复制），刻意不放 extension-market.cjs
    fs.mkdirSync(path.join(pluginDir, ".zcode-plugin"), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, ".zcode-plugin", "plugin.json"), JSON.stringify({
      name: "zcode-token-usage-statusbar",
      extension: { contributes: { views: [{ id: "market" }], commands: [{ id: "open-market" }] } },
      slots: { "sidePane.launcher": [{ id: "market", target: { view: "market" } }], "composer.status": [{ id: "market-chip", target: { command: "open-market" } }] },
    }));
    fs.copyFileSync(path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "extension-main.cjs"), path.join(pluginDir, "extension-main.cjs"));
    fs.writeFileSync(path.join(dir, "inject-main.cjs"), "// stub");
    const { activate } = createRequire(path.join(pluginDir, "extension-main.cjs"))("./extension-main.cjs");
    const ctx = {
      extension: { id: "zcode-token-usage-statusbar", version: "test", path: pluginDir, dataPath },
      log: { info() {}, warn() {}, error() {} },
      slots: { update() {} },
      views: { register() { return { dispose() {} }; }, async open() {} },
      commands: { register() { return { dispose() {} }; } },
      env: { async get() { return { locale: "zh-CN" }; }, onDidChange() { return { dispose() {} }; } },
      workbench: { async visibleSessions() { return []; }, onDidChange() { return { dispose() {} }; } },
      context: { async get() { return null; }, onDidChange() { return { dispose() {} }; } },
    };
    handle = await activate(ctx);
    const status = JSON.parse(fs.readFileSync(path.join(dir, "ext-status.json"), "utf8"));
    assert.equal(status.marketMountError && status.marketMountError.missing, true,
      "缺 extension-market.cjs → marketMountError.missing=true（变异 M5 恒 false 时本用例红）");
    assert.ok(typeof status.marketMountError.message === "string" && status.marketMountError.message.length > 0);
    handle.dispose();
  } finally {
    if (handle) { try { handle.dispose(); } catch { /* ignore */ } }
    fs.rmSync(path.join(dir, "ext-status.json"), { force: true });
    fs.rmSync(path.join(dir, "inject-main.cjs"), { force: true });
    fs.rmSync(dataPath, { recursive: true, force: true });
    fs.rmSync(pluginDir, { recursive: true, force: true });
  }
});

test("session locate bridge: writes ext-status.json when inject-main.cjs is present, handles viewId=session and writes ext-open-ack.json", async () => {
  const dir = RUNTIME_TMP;
  const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-data-"));
  const pluginDir = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
  const injectStub = path.join(dir, "inject-main.cjs");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(injectStub, "// stub");
  const { activate } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
  const openedSessions = [];
  let handle = null;
  try {
    const ctx = {
      extension: { id: "zcode-token-usage-statusbar", version: "test", path: pluginDir, dataPath },
      log: { info() {}, warn() {}, error() {} },
      slots: { update() {} },
      views: { register() { return { dispose() {} }; }, async open() {} },
      commands: { register() { return { dispose() {} }; } },
      env: { async get() { return { locale: "zh-CN" }; }, onDidChange() { return { dispose() {} }; } },
      workbench: { async visibleSessions() { return []; }, onDidChange() { return { dispose() {} }; } },
      context: { async get() { return null; }, onDidChange() { return { dispose() {} }; } },
      sessions: { async openSession(arg) { openedSessions.push(arg); } },
      grants: { async request() { return { granted: ["sessions.write"] }; } },
    };
    handle = await activate(ctx);
    const status = JSON.parse(fs.readFileSync(path.join(dir, "ext-status.json"), "utf8"));
    assert.equal(status.openSession, true);
    assert.equal(status.grantRequest, true);
    // v661 三态自诊断：行情挂载在本夹具里能正常加载（真实插件目录）→ 键存在且为 null；
    // 缺文件路径（missing:true）由部署现场给出，形状契约在此锁定
    assert.equal("marketMountError" in status, true, "ext-status 携带 marketMountError 键");
    assert.equal(status.marketMountError, null);
    const reqId = "sess-req-" + Date.now();
    fs.writeFileSync(path.join(dir, "ext-open-request.json"), JSON.stringify({
      id: reqId,
      viewId: "session",
      sessionId: "sess_target_9",
      ts: Date.now(),
    }));
    await waitFor(() => openedSessions.length > 0, "locate 请求被处理");
    assert.deepEqual(openedSessions, [{ sessionId: "sess_target_9" }]);
    let ack = null;
    await waitFor(() => {
      try { ack = JSON.parse(fs.readFileSync(path.join(dir, "ext-open-ack.json"), "utf8")); } catch { ack = null; }
      return ack !== null && ack.id === reqId;
    }, "locate 的 open-ack 写出");
    assert.equal(ack.ok, true);
    const grantReqId = "grant-req-" + Date.now();
    fs.writeFileSync(path.join(dir, "ext-open-request.json"), JSON.stringify({
      id: grantReqId,
      viewId: "grant",
      ts: Date.now(),
    }));
    let grantAck = null;
    await waitFor(() => {
      try { grantAck = JSON.parse(fs.readFileSync(path.join(dir, "ext-open-ack.json"), "utf8")); } catch { grantAck = null; }
      return grantAck !== null && grantAck.id === grantReqId;
    }, "grant 的 open-ack 写出");
    assert.equal(grantAck.ok, true);
    assert.equal(grantAck.granted, true);
    const statusAfter = JSON.parse(fs.readFileSync(path.join(dir, "ext-status.json"), "utf8"));
    assert.equal(statusAfter.sessionsGranted, true);
    handle.dispose();
    handle = null;
    assert.equal(fs.existsSync(path.join(dir, "ext-status.json")), false, "dispose 清理 ext-status.json");

    /* 重启 ZCode：扩展进程用同一 dataPath 重新激活，授权状态须从 ui-state.json 恢复，不回退成 null */
    handle = await activate(ctx);
    const statusRestart = JSON.parse(fs.readFileSync(path.join(dir, "ext-status.json"), "utf8"));
    assert.equal(statusRestart.sessionsGranted, true, "重启后授权状态从持久化恢复");
  } finally {
    if (handle) handle.dispose();
    for (const f of ["inject-main.cjs", "ext-status.json", "ext-open-request.json", "ext-open-ack.json"]) {
      try { fs.unlinkSync(path.join(dir, f)); } catch {}
    }
    fs.rmSync(dataPath, { recursive: true, force: true });
  }
});

/* ---------- 上下文构成「和上一份比」（思路借鉴官方 z-devtools 的 contextDiff）：纯函数 + 扩展进程的快照历史 ---------- */
test("contextDiff: total / per-category / per-item added, changed, removed; definition categories flagged; model switch", () => {
  const before = { estimatedTokens: 1000, model: { modelId: "m1" }, categories: [
    { id: "messages", tokens: 600, items: [{ name: "u", tokens: 100 }, { name: "tool", tokens: 500 }] },
    { id: "mcp_tool_schemas", tokens: 300, items: [{ name: "srv/x", tokens: 300 }] },
    { id: "skills", tokens: 100, items: [] },
  ] };
  const after = { providerContextTokens: 1400, estimatedTokens: 9999, model: { modelId: "m1" }, categories: [
    { id: "messages", tokens: 800, items: [{ name: "u", tokens: 100 }, { name: "tool", tokens: 400 }, { name: "new", tokens: 300 }] },
    { id: "mcp_tool_schemas", tokens: 500, items: [{ name: "srv/x", tokens: 300 }, { name: "srv/y", tokens: 200 }] },
  ] };
  const d = contextDiff(before, after);
  assert.equal(d.totalBefore, 1000);
  assert.equal(d.totalAfter, 1400, "用量优先取 providerContextTokens（与视图同一优先级）");
  assert.equal(d.total, 400);
  assert.deepEqual(d.categories, [
    { id: "messages", before: 600, after: 800, delta: 200 },
    { id: "mcp_tool_schemas", before: 300, after: 500, delta: 200 },
    { id: "skills", before: 100, after: 0, delta: -100 },
  ]);
  assert.deepEqual(d.items.messages, { added: [{ name: "new", tokens: 300 }], removed: [], changed: [{ name: "tool", before: 500, after: 400 }] });
  assert.deepEqual(d.items.mcp_tool_schemas, { added: [{ name: "srv/y", tokens: 200 }], removed: [], changed: [] });
  assert.deepEqual(d.definitions, ["mcp_tool_schemas", "skills"], "定义类变化单列；消息增长不算（每步都长）");
  assert.equal(d.model, null);
  // 条目换血但总量不变：类别 delta=0，条目一增一减仍要报出来
  const swap = contextDiff(
    { categories: [{ id: "system_tool_schemas", tokens: 300, items: [{ name: "A", tokens: 300 }] }] },
    { categories: [{ id: "system_tool_schemas", tokens: 300, items: [{ name: "B", tokens: 300 }] }] });
  assert.deepEqual(swap.categories, []);
  assert.deepEqual(swap.items.system_tool_schemas, { added: [{ name: "B", tokens: 300 }], removed: [{ name: "A", tokens: 300 }], changed: [] });
  assert.deepEqual(swap.definitions, ["system_tool_schemas"]);
  assert.equal(swap.total, null, "两边都没有用量：total 为 null，不伪造 0");
  assert.deepEqual(contextDiff({ model: { modelId: "a" } }, { model: { modelId: "b" } }).model, { before: "a", after: "b" }, "换模型单列");
  assert.deepEqual(contextDiff({ categories: [{ id: "messages", tokens: 5, items: [{ name: "x", tokens: 5 }] }] },
    { categories: [{ id: "messages", tokens: 5, items: [{ name: "x", tokens: 5 }] }] }).items, {}, "token 没变的条目不算变化");
  assert.equal(contextDiff(null, {}), null, "缺一边返回 null");
  assert.doesNotThrow(() => contextDiff({ categories: "nope" }, { categories: [{ id: 7, items: null }] }), "畸形输入不抛");
});

test("context_snapshot: 和上一份比——每步一帧留快照、同指纹不推进、只给可见会话取分项", async () => {
  const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-data-"));
  const registeredViews = {};
  let comp = { estimatedTokens: 1000, model: { modelId: "m" }, categories: [
    { id: "messages", tokens: 600, items: [{ name: "u", tokens: 100 }] },
    { id: "mcp_tool_schemas", tokens: 400, items: [{ name: "srv/x", tokens: 400 }] } ] };
  const getCalls = [];
  let ctxChanged = null;
  const ctx = {
    extension: { id: "zcode-token-usage-statusbar", version: "0", path: path.resolve("plugins/zcode-token-usage-statusbar"), dataPath },
    log: { info() {}, warn() {}, error() {} },
    slots: { update() {} },
    views: { register(id, def) { registeredViews[id] = def; return { dispose() {} }; }, async open() {} },
    commands: { register() { return { dispose() {} }; } },
    env: { async get() { return { locale: "zh-CN" }; }, onDidChange() { return { dispose() {} }; } },
    workbench: { async visibleSessions() { return [{ sessionId: "sess_1", isDraft: false, focused: true }]; }, onDidChange() { return { dispose() {} }; } },
    context: {
      async get({ sessionId }) { getCalls.push(sessionId); return sessionId === "sess_1" ? comp : null; },
      onDidChange(cb) { ctxChanged = cb; return { dispose() {} }; },
    },
  };
  const handle = await activate(ctx);
  try {
    const run = () => registeredViews.context.tools.context_snapshot.run({}, { view: { id: "v-ctx-1", sessionId: "sess_1" } });
    const settle = () => new Promise((r) => setImmediate(r));
    let snap = await run();
    assert.equal(snap.contextDiff, null, "第一份没有可比的上一份");
    snap = await run();
    assert.equal(snap.contextDiff, null, "同一份重读：不推进历史，仍只有一份");
    comp = { estimatedTokens: 1400, model: { modelId: "m" }, categories: [
      { id: "messages", tokens: 800, items: [{ name: "u", tokens: 100 }, { name: "n", tokens: 700 }] },
      { id: "mcp_tool_schemas", tokens: 600, items: [{ name: "srv/x", tokens: 400 }, { name: "srv/y", tokens: 200 }] } ] };
    ctxChanged({ sessionId: "sess_1" });   // 宿主推来新的一帧
    await settle();
    snap = await run();
    assert.equal(snap.contextDiff.total, 400);
    assert.deepEqual(snap.contextDiff.definitions, ["mcp_tool_schemas"]);
    assert.deepEqual(snap.contextDiff.items.mcp_tool_schemas.added, [{ name: "srv/y", tokens: 200 }]);
    assert.ok(Number.isFinite(snap.contextDiff.beforeAt) && Number.isFinite(snap.contextDiff.afterAt), "两份快照的时刻一并下发");
    snap = await run();
    assert.equal(snap.contextDiff.total, 400, "视图刷新读到的还是这一步：差分不因重读而清空");
    // 同一帧连推两次（宿主一帧可多次通知）：单在途、做完再问，结果不会多出一份空差分
    ctxChanged({ sessionId: "sess_1" });
    ctxChanged({ sessionId: "sess_1" });
    await settle();
    await settle();
    snap = await run();
    assert.equal(snap.contextDiff.total, 400, "重复帧不改变差分");
    // 不在工作台可见列表里、也没有视图打开的会话：不取分项
    const seen = getCalls.length;
    ctxChanged({ sessionId: "sess_other" });
    await settle();
    assert.equal(getCalls.length, seen, "非可见会话零查询");
  } finally {
    handle.dispose();
    fs.rmSync(dataPath, { recursive: true, force: true });
  }
});

/* ---------- 审查第 1 轮：乱序回放（MAJOR）与历史推进/在途/淘汰的守卫（变异存活的补锁） ---------- */
const PROBE_CTX = "plugins/zcode-token-usage-statusbar";
const compOfProbe = (over = {}) => ({ estimatedTokens: 1000, model: { modelId: "m" }, categories: [
  { id: "messages", tokens: 600, items: [{ name: "a", tokens: 100 }, { name: "b", tokens: 500 }] },
  { id: "skills", tokens: 400, items: [] }], ...over });

test("context_snapshot 历史：迟到的旧帧不记到新帧之后；只换条目或只换模型也推进；单在途补问；取分项失败回 null；同步抛错不卡采样", async () => {
  const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-data-"));
  const registeredViews = {};
  const pending = [];        // ctx.context.get 的挂起请求 { sessionId, resolve, reject }，按发出顺序
  const getCalls = [];
  let ctxChanged = null, throwNext = false;
  const ctx = {
    extension: { id: "zcode-token-usage-statusbar", version: "0", path: path.resolve(PROBE_CTX), dataPath },
    log: { info() {}, warn() {}, error() {} },
    slots: { update() {} },
    views: { register(id, def) { registeredViews[id] = def; return { dispose() {} }; }, async open() {} },
    commands: { register() { return { dispose() {} }; } },
    env: { async get() { return { locale: "zh-CN" }; }, onDidChange() { return { dispose() {} }; } },
    workbench: { async visibleSessions() { return [{ sessionId: "sess_1", isDraft: false, focused: true }]; }, onDidChange() { return { dispose() {} }; } },
    context: {
      get({ sessionId }) {
        getCalls.push(sessionId);
        if (throwNext) { throwNext = false; throw new Error("sync boom"); }
        return new Promise((resolve, reject) => pending.push({ sessionId, resolve, reject }));
      },
      onDidChange(cb) { ctxChanged = cb; return { dispose() {} }; },
    },
  };
  const handle = await activate(ctx);
  const settle = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); };
  const run = (sessionId = "sess_1") => registeredViews.context.tools.context_snapshot.run({}, { view: { id: "v-ctx-1", sessionId } });
  const snapWith = (comp) => { const p = run(); pending[pending.length - 1].resolve(comp); return p; };
  try {
    const compA = compOfProbe();
    const compB = compOfProbe({ estimatedTokens: 1400, categories: [{ id: "messages", tokens: 1000, items: [{ name: "a", tokens: 100 }, { name: "b", tokens: 900 }] }, { id: "skills", tokens: 400, items: [] }] });
    const compC = compOfProbe({ estimatedTokens: 1800, categories: [{ id: "messages", tokens: 1400, items: [{ name: "a", tokens: 500 }, { name: "b", tokens: 900 }] }, { id: "skills", tokens: 400, items: [] }] });
    // 1) 乱序：视图刷新先发出（未返回），一步完成触发采样先返回，再让先发出的旧帧迟返
    const first = run();
    ctxChanged({ sessionId: "sess_1" });
    assert.equal(getCalls.length, 2, "两条通道各发出一次取分项");
    pending[1].resolve(compB);
    await settle();
    pending[0].resolve(compA);
    assert.equal((await first).contextDiff, null, "旧帧迟返被丢弃：历史里只有 B，没有可比的上一份");
    assert.equal((await snapWith(compB)).contextDiff, null, "同一份重读仍只有一份");
    assert.equal((await snapWith(compC)).contextDiff.total, 400, "再进一步才有差分，方向＝新 − 旧（B → C）");
    // 2) 只换条目（类总量不变）也要推进
    const d1 = compOfProbe({ categories: [{ id: "messages", tokens: 600, items: [{ name: "a", tokens: 500 }, { name: "b", tokens: 100 }] }, { id: "skills", tokens: 400, items: [] }] });
    const d2 = compOfProbe({ categories: [{ id: "messages", tokens: 600, items: [{ name: "a", tokens: 100 }, { name: "b", tokens: 500 }] }, { id: "skills", tokens: 400, items: [] }] });
    await snapWith(d1);
    const s12 = await snapWith(d2);
    assert.equal(s12.contextDiff.total, 0, "d1 → d2 总量不变");
    assert.deepEqual(s12.contextDiff.items.messages.changed.map((x) => x.name), ["a", "b"], "指纹含条目：总量不变、条目此消彼长照样推进");
    // 3) 只换模型（token 全同）也推进
    const sm = await snapWith(compOfProbe({ model: { modelId: "m2" } }));
    assert.deepEqual(sm.contextDiff.model, { before: "m", after: "m2" }, "指纹含模型");
    assert.equal(sm.contextDiff.total, 0);
    // 4) 单在途：在途期间连来两帧，做完只补问一次；补问期间没新帧就不再问
    const n0 = getCalls.length;
    ctxChanged({ sessionId: "sess_1" });
    ctxChanged({ sessionId: "sess_1" });
    ctxChanged({ sessionId: "sess_1" });
    assert.equal(getCalls.length, n0 + 1, "在途时只发出一个请求");
    pending[n0].resolve(compOfProbe());
    await settle();
    assert.equal(getCalls.length, n0 + 2, "在途期间的帧合并成一次补问");
    pending[n0 + 1].resolve(compOfProbe());
    await settle();
    assert.equal(getCalls.length, n0 + 2, "补问期间没有新帧：不再问");
    // 5) 取分项失败：快照照常返回，差分回 null（不拿旧历史冒充）
    const fp = run();
    pending[pending.length - 1].reject(new Error("boom"));
    const sf = await fp;
    assert.equal(sf.composition, null);
    assert.equal(sf.contextDiff, null, "这一份没取到分项：没有差分可显示");
    // 6) 同步抛错：采样状态清掉，下一帧照常取
    const n1 = getCalls.length;
    throwNext = true;
    ctxChanged({ sessionId: "sess_1" });
    assert.equal(getCalls.length, n1 + 1);
    ctxChanged({ sessionId: "sess_1" });
    assert.equal(getCalls.length, n1 + 2, "同步抛错后没有卡在在途");
    pending[pending.length - 1].resolve(compOfProbe());
    await settle();
  } finally {
    handle.dispose();
    fs.rmSync(dataPath, { recursive: true, force: true });
  }
});

test("context_snapshot 历史：会话封顶淘汰最久没更新的其它会话（时钟回拨也不自逐）；被淘汰会话的在途帧不冻结后续帧", async () => {
  const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-data-"));
  const registeredViews = {};
  const pending = [];        // ctx.context.get 的挂起请求 { sessionId, resolve }，按发出顺序
  let ctxChanged = null, nowMs = 1000;
  const sessions = Array.from({ length: 10 }, (_, i) => ({ sessionId: "sess_" + (i + 1), isDraft: false, focused: i === 0 }));
  const ctx = {
    extension: { id: "zcode-token-usage-statusbar", version: "0", path: path.resolve(PROBE_CTX), dataPath },
    log: { info() {}, warn() {}, error() {} },
    slots: { update() {} },
    views: { register(id, def) { registeredViews[id] = def; return { dispose() {} }; }, async open() {} },
    commands: { register() { return { dispose() {} }; } },
    env: { async get() { return { locale: "zh-CN" }; }, onDidChange() { return { dispose() {} }; } },
    workbench: { async visibleSessions() { return sessions; }, onDidChange() { return { dispose() {} }; } },
    context: {
      get({ sessionId }) { return new Promise((resolve) => pending.push({ sessionId, resolve })); },
      onDidChange(cb) { ctxChanged = cb; return { dispose() {} }; },
    },
  };
  const realNow = Date.now;
  Date.now = () => nowMs;   // 时刻由用例设定：能造出「时钟回拨」与「谁最久没更新」
  let handle;
  try {
    handle = await activate(ctx);
    const settle = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); };
    const comp = (est) => compOfProbe({ estimatedTokens: est });
    const fire = async (sid, est) => { ctxChanged({ sessionId: sid }); pending[pending.length - 1].resolve(comp(est)); await settle(); };
    const snapWith = (sid, est) => { const p = registeredViews.context.tools.context_snapshot.run({}, { view: { id: "v", sessionId: sid } }); pending[pending.length - 1].resolve(comp(est)); return p; };

    // A. 被淘汰的会话恰有在途取分：那一帧带着旧的大序号回来重记入史，之后取号计数若被清零，
    //    后续若干帧会被当成「迟到旧帧」误丢——差分卡冻结（审查第 2 轮 MAJOR）
    nowMs = 100;
    await fire("sess_1", 1001);
    for (let k = 2; k <= 5; k++) { nowMs = 100 + k * 10; await fire("sess_1", 1000 + k); }   // sess_1 已取号 5 次
    for (let i = 2; i <= 8; i++) { nowMs = 200 + i; await fire("sess_" + i, 2000 + i); }        // 共 8 个会话，sess_1 最久没更新
    ctxChanged({ sessionId: "sess_1" });                                     // 第 6 帧（seq 6）在途
    nowMs = 400;
    await fire("sess_9", 3009);                                              // 第 9 个会话：淘汰最久没更新的 sess_1
    pending[pending.length - 2].resolve(comp(1006));                         // 在途帧迟返，重记入史
    await settle();
    nowMs = 410; await fire("sess_1", 1007);
    nowMs = 420; await fire("sess_1", 1008);
    nowMs = 430; await fire("sess_1", 1009);
    const sA = await snapWith("sess_1", 1009);                               // 同一份重读：不新增，只读历史
    assert.equal(sA.contextDiff && sA.contextDiff.total, 1, "淘汰后在途帧迟返不冻结：后续帧照常入史（1008 → 1009）");

    // B. 淘汰确实落在最久没更新的其它会话：sess_2（A 段里已被淘汰过）重新建起来、两份、时刻（150/151）早于其余会话，
    //    再来一个新会话把会话数顶到 9 —— 被淘汰的是 sess_2（先有差分、后只剩重读的一份），不是别的
    nowMs = 150; await fire("sess_2", 6000);
    nowMs = 151; await fire("sess_2", 6001);
    assert.equal((await snapWith("sess_2", 6001)).contextDiff.total, 1, "前置：sess_2 有差分");
    nowMs = 500; await fire("sess_3", 8000);
    assert.equal((await snapWith("sess_2", 6001)).contextDiff, null, "sess_2 被淘汰：只剩这次重读的一份");
    // C. 时钟回拨：新写入的会话时刻最早（50），也不自逐——淘汰的是别的会话里时刻最早的
    nowMs = 50; await fire("sess_10", 7000);
    nowMs = 60; await fire("sess_10", 7001);
    assert.equal((await snapWith("sess_10", 7001)).contextDiff.total, 1, "当前会话的历史还在（7000 → 7001）");
  } finally {
    Date.now = realNow;
    if (handle) handle.dispose();
    fs.rmSync(dataPath, { recursive: true, force: true });
  }
});
