"use strict";
/* 断点崩溃驱动（rollback.md「分界及断电测试」）：以真实子进程加载真实 createUpdater，
 * 在安装事务的指定阶段用 SIGKILL 杀掉自身（模拟断电／进程被杀），不留任何清理机会。
 * 用法：node updater-recovery-driver.cjs <stage> <fixture-dir>
 * 退出形态：被杀时 signal=SIGKILL；跑完（不应发生）时以非零退出如实暴露。
 *
 * 阶段契约（与 tests/plugin-release-updater-recovery.test.cjs 一一对应）：
 *   intent-before-save     写意图：plugin-update.json 首次带 pendingSync:true 落盘前
 *   intent-after-save      写意图落盘后、CLI 启动前（install stub 一被调用即杀）
 *   pid-live-orphan        CLI 已启动、PID 已记录：stub 拉起真子进程后杀自身（孤儿存活）
 *   host-commit-cli-crash  宿主清单已提交（installed_plugins.json 已写新版本）后杀
 *   sync-midway            运行目录同步中（同步只拷了第一个文件）杀
 *   restart-before-clear   recordRestart 之后、clearPending 之前杀
 *   mirror-patch-applied   镜像补丁已写入缓存清单（安装 stub 验到补丁生效）后杀
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");
const { createUpdater, PLUGIN_ID } = require("../../plugin-updater.cjs");
const releaseChannel = require("../../plugin-release.cjs");

const PLUGIN = "zcode-token-usage-statusbar";
const MARKET = "zusage-marketplace";
const REPOSITORY = "ByteRax/" + PLUGIN;
const GITCODE_REPOSITORY = "tanranran/" + PLUGIN;
const OLD_VERSION = "1.0.0", NEW_VERSION = "1.2.0";
const STAGES = new Set(["intent-before-save", "intent-after-save", "pid-live-orphan", "host-commit-cli-crash",
  "sync-midway", "restart-before-clear", "mirror-patch-applied", "mirror-journal-written-patch-pending"]);
// 走镜像第三跳的断点（GitHub API 不可达 → 官方镜像回退安装）。
const MIRROR_STAGES = new Set(["mirror-patch-applied", "mirror-journal-written-patch-pending"]);
const PYTHON = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
const RUNTIME_FILES = ["overlay.js", "zusage.py"];
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const fileBytes = (version, name) => Buffer.from(`${name}@${version}\n`);

function buildFixture(dir) {
  const home = path.join(dir, "home"), runtime = path.join(dir, "runtime");
  const inventory = path.join(home, ".zcode", "cli", "plugins");
  const marketRoot = path.join(inventory, "marketplaces", MARKET);
  for (const folder of [runtime, marketRoot, path.join(home, "installed")]) fs.mkdirSync(folder, { recursive: true });
  const configFile = path.join(runtime, "config.json");
  const catalogFile = path.join(marketRoot, "marketplace.json");
  const recordFile = path.join(inventory, "installed_plugins.json");
  const knownFile = path.join(inventory, "known_marketplaces.json");
  const metricsFile = path.join(dir, "metrics.json");
  writeJson(configFile, { python_path: PYTHON });
  const source = { source: "github", repo: REPOSITORY, ref: "plugin-releases" };
  writeJson(knownFile, { version: 1, marketplaces: [{ id: MARKET, source }] });
  const record = { id: PLUGIN_ID, version: OLD_VERSION, scope: "user", installPath: path.join(home, "installed"),
    source: { source: "directory", path: path.join(dir, "old-package") } };
  writeJson(recordFile, { version: 1, plugins: [record] });
  writeJson(metricsFile, { installs: 0 });
  // 宿主此前已拉取的缓存清单（GitHub 域 1.1.0 旧缓存）：镜像补丁把它指向镜像资产，恢复回到这份字节。
  const catalog = { name: MARKET, plugins: [{ name: PLUGIN, version: "1.1.0", source: { source: "url", type: "zip",
    url: `https://github.com/${REPOSITORY}/releases/download/v1.1.0/${PLUGIN}-v1.1.0.zip`,
    sha256: sha256(Buffer.from("cached 1.1.0")), path: "plugins/" + PLUGIN, stripRoot: false } }] };
  writeJson(catalogFile, catalog);
  for (const name of RUNTIME_FILES) fs.writeFileSync(path.join(runtime, name), fileBytes(OLD_VERSION, name));
  return { home, runtime, inventory, configFile, catalogFile, recordFile, knownFile, metricsFile, record };
}

// 官方 GitHub Release 1.2.0 行 + 官方 GitCode 镜像 1.2.0 行 + 刷新后的 1.2.0 渠道清单（与主测试夹具同构）。
function buildReleases() {
  const bytes = Buffer.from("synthetic archive 1.2.0");
  const name = `${PLUGIN}-v${NEW_VERSION}.zip`;
  const manifest = { schemaVersion: 1, repository: REPOSITORY, version: NEW_VERSION, tag: "v" + NEW_VERSION,
    pluginId: PLUGIN_ID, asset: { name, size: bytes.length, sha256: sha256(bytes) } };
  const base = `https://github.com/${REPOSITORY}/releases/download/v${NEW_VERSION}/`;
  const row = { tag_name: "v" + NEW_VERSION, draft: false, prerelease: false, assets: [
    { name, state: "uploaded", size: bytes.length, browser_download_url: base + name },
    { name: "release-manifest.json", state: "uploaded", size: Buffer.byteLength(JSON.stringify(manifest)),
      browser_download_url: base + "release-manifest.json" }] };
  const release = releaseChannel.validateRelease(row, REPOSITORY);
  const mirrorBytes = Buffer.from("mirror archive 1.2.0");
  const mirrorBase = `https://gitcode.com/${GITCODE_REPOSITORY}/releases/download/v${NEW_VERSION}/`;
  const mirrorManifest = { ...manifest, asset: { name, size: mirrorBytes.length, sha256: sha256(mirrorBytes) } };
  const mirrorRelease = { flavor: "gitcode", mirror: true, version: NEW_VERSION, tag: "v" + NEW_VERSION,
    repository: GITCODE_REPOSITORY, archive: { name, size: mirrorBytes.length, browser_download_url: mirrorBase + name },
    manifest: { name: "release-manifest.json", browser_download_url: mirrorBase + "release-manifest.json" },
    url: `https://gitcode.com/${GITCODE_REPOSITORY}/releases/tag/v${NEW_VERSION}` };
  return { bytes, manifest, row, release, mirrorBytes, mirrorManifest, mirrorRelease };
}

function commitInstall(fx, entrySource) {
  // 模拟宿主 CLI 的提交：安装记录写新版本与下载源 + 安装计数 +1（防重复提交的断言锚）。
  const metrics = readJson(fx.metricsFile);
  metrics.installs += 1;
  writeJson(fx.metricsFile, metrics);
  fx.record.version = NEW_VERSION;
  fx.record.source = { ...entrySource };
  writeJson(fx.recordFile, { version: 1, plugins: [fx.record] });
}

function recordRestartMarker(fx) {
  // 真实 runtime_lock.py --record-restart：marker 文件由真助手写入（与 recordRestart 的输入同构）。
  const helper = path.join(__dirname, "..", "..", "runtime_lock.py");
  const hashes = {};
  for (const name of RUNTIME_FILES) hashes[name] = sha256(fs.readFileSync(path.join(fx.runtime, name)));
  const r = spawnSync(PYTHON, [helper, "--record-restart", fx.runtime],
    { input: JSON.stringify({ hashes, changed: RUNTIME_FILES.slice(), version: NEW_VERSION }), encoding: "utf8" });
  if (r.status !== 0) throw new Error("record-restart failed: " + r.stderr);
}

function killSelf() { process.kill(process.pid, "SIGKILL"); }

async function main() {
  const stage = process.argv[2];
  const dir = path.resolve(process.argv[3]);
  if (!STAGES.has(stage) || !dir) throw new Error("usage: driver <stage> <fixture-dir>; got " + stage);
  fs.mkdirSync(dir, { recursive: true });
  if (stage === "intent-before-save") {
    // 写意图断点：首次带 pendingSync:true 的状态文件落盘前 SIGKILL（写前窗口）。
    const originalWrite = fs.writeFileSync;
    fs.writeFileSync = function (file, data, ...rest) {
      if (String(file).endsWith(`plugin-update.json.${process.pid}.tmp`) && String(data).includes('"pendingSync": true')) {
        killSelf();
      }
      return originalWrite.call(fs, file, data, ...rest);
    };
  }
  if (stage === "mirror-journal-written-patch-pending") {
    // WAL 顺序断点（A10 XM5）：事务日志已原子落盘、补丁字节尚未写入缓存清单的窗口——
    // 拦下补丁临时文件的首次 writeFileSync（marketplace.json.zusage-mirror.<pid>.tmp），
    // 此刻 plugin-mirror-patch.json 必须已在盘上（日志先行），否则不是我们要的窗口，如实抛错。
    const originalWrite = fs.writeFileSync;
    fs.writeFileSync = function (file, data, ...rest) {
      if (/marketplace\.json\.zusage-mirror\.\d+\.tmp$/.test(String(file))) {
        if (!fx || !fs.existsSync(path.join(fx.runtime, "plugin-mirror-patch.json"))) {   // fx 在闭包里取：此刻夹具早已建好
          throw new Error("WAL order violated: patch write attempted before the transaction journal existed");
        }
        killSelf();
      }
      return originalWrite.call(fs, file, data, ...rest);
    };
  }
  const fx = buildFixture(dir);
  const rel = buildReleases();
  const events = [];
  const githubSource = { source: "url", type: "zip", url: rel.release.archive.browser_download_url,
    sha256: rel.manifest.asset.sha256, path: "plugins/" + PLUGIN, stripRoot: false };
  const freshCatalog = { name: MARKET, plugins: [{ name: PLUGIN, version: NEW_VERSION, source: { ...githubSource } }] };

  const cli = async (args, onSpawn) => {
    events.push(args[0]);
    if (args[0] === "list") return [{ id: PLUGIN_ID, version: fx.record.version, enabled: true, diagnostics: [] }];
    if (args[0] === "marketplace") {
      if (MIRROR_STAGES.has(stage)) throw new Error("fixture marketplace offline");   // 驱动镜像第三跳
      writeJson(fx.catalogFile, freshCatalog);   // 宿主 CLI 刷新：缓存清单更新为 1.2.0（GitHub 域）
      return { diagnostics: [] };
    }
    // install：
    if (stage === "intent-after-save") killSelf();
    if (stage === "pid-live-orphan") {
      // 真实孤儿安装进程：独立子进程存活，驱动被杀后它仍在——恢复方必须探到「安装仍在进行」。
      const orphan = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e6)"], { detached: true, stdio: "ignore" });
      orphan.unref();
      if (typeof onSpawn === "function") onSpawn(orphan.pid);
      killSelf();
    }
    if (stage === "mirror-patch-applied") {
      const entry = readJson(fx.catalogFile).plugins[0];
      if (entry.version !== rel.mirrorRelease.version ||
          entry.source.url !== rel.mirrorRelease.archive.browser_download_url)
        throw new Error("mirror patch not applied at install time");
      killSelf();   // 补丁在缓存清单上、宿主尚未提交：恢复必须还原清单并保住注册渠道
    }
    if (stage === "host-commit-cli-crash") {
      commitInstall(fx, githubSource);
      killSelf();   // 已提交但退出码非零（进程被杀）：恢复走 verifyReleaseCommit + syncInstalled
    }
    commitInstall(fx, githubSource);
    return { ok: true, diagnostics: [] };
  };
  const sync = async () => {
    if (stage === "sync-midway") {
      // 同步中途：第一个文件已写、第二个未写——恢复必须补齐且不混版。
      fs.writeFileSync(path.join(fx.runtime, RUNTIME_FILES[0]), fileBytes(NEW_VERSION, RUNTIME_FILES[0]));
      killSelf();
    }
    for (const name of RUNTIME_FILES) fs.writeFileSync(path.join(fx.runtime, name), fileBytes(NEW_VERSION, name));
    recordRestartMarker(fx);
    if (stage === "restart-before-clear") killSelf();   // 重启标记已写、pending 未清：恢复不得丢提示
    return { changed: RUNTIME_FILES.slice(), preserved: [], restartRecorded: true };
  };
  const fetchRelease = async (url) => {
    if (String(url).startsWith("https://api.github.com/")) {
      if (MIRROR_STAGES.has(stage)) throw new Error("getaddrinfo ENOTFOUND api.github.com");
      return Buffer.from(JSON.stringify([rel.row]));
    }
    if (String(url).startsWith("https://api.gitcode.com/")) return Buffer.from(JSON.stringify([
      { tag_name: "v" + NEW_VERSION, prerelease: false, created_at: "2026-11-12T00:00:00Z" }]));
    if (url === rel.mirrorRelease.manifest.browser_download_url) return Buffer.from(JSON.stringify(rel.mirrorManifest));
    if (url === rel.mirrorRelease.archive.browser_download_url) return rel.mirrorBytes;
    if (url === rel.release.manifest.browser_download_url) return Buffer.from(JSON.stringify(rel.manifest));
    if (url === rel.release.archive.browser_download_url) return rel.bytes;
    throw new Error("unexpected fetch: " + url);
  };
  const prepareRelease = async (release) => {
    const directory = fs.mkdtempSync(path.join(dir, "prepared-"));
    const mirror = release.mirror === true;
    return { directory, release, manifest: JSON.parse(JSON.stringify(mirror ? rel.mirrorManifest : rel.manifest)),
      cleanup: () => fs.rmSync(directory, { recursive: true, force: true }) };
  };

  const updater = createUpdater({
    home: fx.home, runtime: fx.runtime, env: {}, resourcesPath: dir, executable: process.execPath,
    fetchRelease, cli, sync, prepareRelease, acquireLock: async () => () => {},
    notify: () => { },
  });
  await updater.request({ action: "update" });
  // 走到这里说明该阶段没触发断点：如实以非零退出暴露（不应发生）。
  process.stderr.write("driver stage did not crash: " + stage + " events=" + JSON.stringify(events) + "\n");
  process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write("driver error: " + (error && error.message || error) + "\n");
  process.exitCode = 1;
});
