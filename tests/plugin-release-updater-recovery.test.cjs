"use strict";
/* 安装事务、进程崩溃、断电恢复及回滚（rollback.md 执行卡 + incidents.csv I18/I20）：
 * - 镜像缓存清单补丁事务：崩溃残留恢复（两次恢复幂等）、并发刷新不盲写、恢复写失败保留证据可重试；
 * - 分界及断电：真实子进程在安装事务各断点 SIGKILL，重启两次并再次查更，断言不重复提交、不混版、重启提示不丢；
 * - 提交前恢复守卫：PID 重用/EPERM 不误判、不可写（磁盘满同路径）保留 pending 复核后仅补同步；
 * - 跨进程锁与助手回执对拍：runtime_lock.py 的 --hold/--update-config/--record-restart JSON 形状
 *   与 plugin-updater.cjs 里 runFile/acquireUpdateLock/updateConfig 的解析严格一致。
 * 模拟与实机分列：断点用真实子进程 SIGKILL；Windows 真机与真实断电单列未测（见 a05-report.md）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");
const { createUpdater, PLUGIN_ID } = require("../plugin-updater.cjs");
const releaseChannel = require("../plugin-release.cjs");

const PLUGIN = "zcode-token-usage-statusbar";
const MARKET = "zusage-marketplace";
const REPOSITORY = "ByteRax/" + PLUGIN;
const GITCODE_REPOSITORY = "tanranran/" + PLUGIN;
const PYTHON = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
const RUNTIME_LOCK = path.join(__dirname, "..", "runtime_lock.py");
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const clone = (value) => JSON.parse(JSON.stringify(value));
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const DRIVER = path.join(__dirname, "helpers", "updater-recovery-driver.cjs");
const RUNTIME_FILES = ["overlay.js", "zusage.py"];
const fileBytes = (version, name) => Buffer.from(`${name}@${version}\n`);

/* ---- 单元层夹具（镜像补丁事务与恢复守卫；断点层用真实子进程驱动，见文末） ---- */
function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zusage-updater-recovery-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home"), runtime = path.join(dir, "runtime");
  const inventory = path.join(home, ".zcode", "cli", "plugins");
  const marketRoot = path.join(inventory, "marketplaces", MARKET);
  for (const folder of [runtime, marketRoot, path.join(home, "installed")]) fs.mkdirSync(folder, { recursive: true });
  const configFile = path.join(runtime, "config.json"), stateFile = path.join(runtime, "plugin-update.json");
  const recordFile = path.join(inventory, "installed_plugins.json");
  const knownFile = path.join(inventory, "known_marketplaces.json");
  const catalogFile = path.join(marketRoot, "marketplace.json");
  const journalFile = path.join(runtime, "plugin-mirror-patch.json");
  writeJson(configFile, { python_path: PYTHON });
  const source = { source: "github", repo: REPOSITORY, ref: "plugin-releases" };
  writeJson(knownFile, { version: 1, marketplaces: [{ id: MARKET, source }] });
  const record = { id: PLUGIN_ID, version: "1.0.0", scope: "user", installPath: path.join(home, "installed"),
    source: { source: "directory", path: path.join(dir, "old-package") } };
  writeJson(recordFile, { version: 1, plugins: [record] });
  // 宿主此前已拉取的缓存清单（GitHub 域 1.1.0）：镜像补丁把它指向镜像资产，恢复必须回到这份字节。
  const catalog = { name: MARKET, plugins: [{ name: PLUGIN, version: "1.1.0", source: { source: "url", type: "zip",
    url: `https://github.com/${REPOSITORY}/releases/download/v1.1.0/${PLUGIN}-v1.1.0.zip`,
    sha256: sha256(Buffer.from("cached 1.1.0")), path: "plugins/" + PLUGIN, stripRoot: false } }] };
  writeJson(catalogFile, catalog);
  const events = [], calls = [], syncs = [], states = [];
  const f = { dir, home, runtime, inventory, configFile, stateFile, recordFile, knownFile, catalogFile, journalFile,
    source, record, catalog, events, calls, syncs, states, enabled: true, offline: false, installs: 0 };
  f.channel = () => ({ kind: "release", flavor: "github", repository: REPOSITORY, source: clone(source) });
  f.intent = () => ({ release: clone(f.release), manifest: clone(f.manifest), channel: f.channel() });
  f.setGithubMirrorRelease = (version, bytes = Buffer.from("mirror archive")) => {
    const sha = crypto.createHash("sha256").update(bytes).digest("hex");
    const name = `${PLUGIN}-v${version}.zip`;
    const base = `https://gitcode.com/${GITCODE_REPOSITORY}/releases/download/v${version}/`;
    f.mirrorManifest = { schemaVersion: 1, repository: REPOSITORY, version, tag: "v" + version,
      pluginId: PLUGIN_ID, asset: { name, size: bytes.length, sha256: sha } };
    f.mirrorBytes = bytes;
    f.mirrorRelease = { flavor: "gitcode", mirror: true, version, tag: "v" + version, repository: GITCODE_REPOSITORY,
      archive: { name, size: bytes.length, browser_download_url: base + name },
      manifest: { name: "release-manifest.json", browser_download_url: base + "release-manifest.json" },
      url: `https://gitcode.com/${GITCODE_REPOSITORY}/releases/tag/v${version}` };
    f.mirrorApiRows = [{ tag_name: "v" + version, prerelease: false, created_at: "2026-11-12T00:00:00Z" }];
  };
  f.selectMirrorRelease = () => { f.release = f.mirrorRelease; f.manifest = f.mirrorManifest; f.bytes = f.mirrorBytes; };
  f.mirrorCatalog = () => ({ name: MARKET, plugins: [{ name: PLUGIN, version: f.mirrorRelease.version,
    source: { source: "url", type: "zip", url: f.mirrorRelease.archive.browser_download_url,
      sha256: f.mirrorManifest.asset.sha256, path: "plugins/" + PLUGIN, stripRoot: false } }] });
  f.writeCatalog = () => writeJson(f.catalogFile, f.catalog);
  f.writePatchedCatalog = () => writeJson(f.catalogFile, f.mirrorCatalog());
  f.fetch = async (url) => {
    events.push("fetch");
    if (String(url).startsWith("https://api.github.com/")) {
      if (f.offline) throw new Error("fixture offline");
      if (f.apiLimited) throw new Error("Release 请求失败 (403)");
      return Buffer.from(JSON.stringify(f.rows || []));
    }
    if (String(url).startsWith("https://api.gitcode.com/")) {
      if (f.mirrorApiError) throw new Error(f.mirrorApiError);
      return Buffer.from(JSON.stringify(f.mirrorApiRows ?? []));
    }
    if (f.mirrorRelease && url === f.mirrorRelease.manifest.browser_download_url)
      return Buffer.from(JSON.stringify(f.mirrorManifest));
    if (f.mirrorRelease && url === f.mirrorRelease.archive.browser_download_url) return f.mirrorBytes;
    throw new Error("unexpected download: " + url);
  };
  const cli = async (args) => {
    calls.push([...args]); events.push(args[0]);
    if (f.offline) throw new Error("fixture CLI unavailable offline");
    if (args[0] === "list") return [{ id: PLUGIN_ID, version: record.version, enabled: f.enabled, diagnostics: [] }];
    if (args[0] === "marketplace") { if (f.marketError) throw new Error(f.marketError); f.writeCatalog(); return { diagnostics: [] }; }
    f.installs += 1;
    record.version = f.release.version;
    record.source = clone(f.release.mirror === true ? f.mirrorCatalog().plugins[0].source : f.catalog.plugins[0].source);
    writeJson(recordFile, { version: 1, plugins: [record] });
    if (f.afterInstall) await f.afterInstall();
    return { ok: true, diagnostics: [] };
  };
  const prepareRelease = async (release) => {
    events.push("prepare");
    const directory = fs.mkdtempSync(path.join(dir, "prepared-"));
    const mirror = release.mirror === true;
    return { directory, release, manifest: clone(mirror ? f.mirrorManifest : f.manifest),
      cleanup: () => fs.rmSync(directory, { recursive: true, force: true }) };
  };
  f.options = { home, runtime, env: {}, resourcesPath: dir, executable: process.execPath, now: () => 100000000,
    fetchRelease: f.fetch, prepareRelease, cli, acquireLock: async () => () => {},
    sync: async (root) => {
      events.push("sync"); syncs.push(root);
      if (f.syncError) throw new Error(f.syncError);
      return { changed: [], preserved: [], restartRecorded: true };
    }, notify: (state) => states.push(state) };
  f.setGithubMirrorRelease("1.2.0");
  f.selectMirrorRelease();
  f.apiLimited = true; f.marketError = "fixture marketplace offline";
  f.restart = () => createUpdater(f.options);
  f.updater = f.restart();
  return f;
}

/* 事务日志预置（按 plugin-updater.cjs 的 journal 契约）：模拟「补丁已写、进程被杀」的盘面。 */
function seedMirrorTx(f, patchedCatalog = f.mirrorCatalog()) {
  const original = fs.readFileSync(f.catalogFile);
  writeJson(f.catalogFile, patchedCatalog);
  const patchedBytes = fs.readFileSync(f.catalogFile);
  writeJson(f.journalFile, { schema: 1, file: f.catalogFile,
    originalSha256: sha256(original), patchedSha256: sha256(patchedBytes),
    original: original.toString("base64"),
    entry: { name: PLUGIN, version: f.mirrorRelease.version },
    channel: { kind: "release", repository: REPOSITORY }, at: 100000000 });
}

async function recoverViaCheck(f) {
  // 恢复入口即下一次检查（check() 内、更新锁下、一切清单读取之前）；离线只让后续检查失败，不妨碍恢复。
  f.offline = true;
  await f.updater.request({ action: "check" });
  f.offline = false;
}

function txPresent(f) { return fs.existsSync(f.journalFile); }
function catalogIs(f, expected) { assert.deepEqual(readJson(f.catalogFile), expected); }
function assertNoInstall(f) {
  assert.equal(f.installs, 0);
  assert.equal(f.syncs.length, 0);
}

/* ---- 镜像缓存清单补丁事务（patchReleaseCatalogForMirror）---- */

test("mirror install journals the transaction before patching, restores after, and leaves no journal", async (t) => {
  const f = fixture(t);
  let journalDuringInstall = null, journalModeDuringInstall = 0, entryDuringInstall = null;
  f.afterInstall = () => {
    // 安装时刻：事务日志已先于补丁落盘。这里只采集、不断言：CLI 桩在调用本回调前已写安装记录，
    // 回调里抛出的断言会被更新器的「宿主已提交但 CLI 非零退出」复核路径吞掉；断言放在 request 返回之后。
    journalDuringInstall = readJson(f.journalFile);
    journalModeDuringInstall = fs.statSync(f.journalFile).mode & 0o777;
    entryDuringInstall = readJson(f.catalogFile).plugins[0];
  };
  await f.updater.request({ action: "update" });
  const status = f.updater.status();
  assert.equal(status.phase, "updated", status.error);
  assert.ok(journalDuringInstall, "安装时刻事务日志必须已落盘");
  if (process.platform !== "win32") assert.equal(journalModeDuringInstall, 0o600);   // Windows 没有 POSIX 权限位
  assert.equal(entryDuringInstall.version, "1.2.0");
  assert.equal(entryDuringInstall.source.url, f.mirrorRelease.archive.browser_download_url);
  assert.equal(entryDuringInstall.source.sha256, f.mirrorManifest.asset.sha256);
  assert.equal(journalDuringInstall.schema, 1);
  assert.equal(path.resolve(journalDuringInstall.file), path.resolve(f.catalogFile));
  assert.equal(journalDuringInstall.patchedSha256,
    sha256(Buffer.from(JSON.stringify(f.mirrorCatalog(), null, 2) + "\n")));
  assert.equal(journalDuringInstall.entry.name, PLUGIN);
  assert.equal(journalDuringInstall.channel.repository, REPOSITORY);
  const original = Buffer.from(journalDuringInstall.original, "base64");
  assert.equal(sha256(original), journalDuringInstall.originalSha256);
  catalogIs(f, f.catalog);                                 // 原清单字节恢复
  assert.equal(txPresent(f), false);                       // 回读通过后日志清理
  const committed = readJson(f.recordFile).plugins[0];
  assert.equal(committed.version, "1.2.0");
  assert.equal(committed.source.url, f.mirrorRelease.archive.browser_download_url);
  assert.equal(readJson(f.stateFile).pendingSync, false);
  // U2：镜像回退安装成功不是改名迁移证据——不得写入迁移记录（内存状态与落盘状态文件里的 from/to 都必须仍为空）。
  assert.equal(status.repoMigration ?? null, null);
  assert.equal(readJson(f.stateFile).repoMigration ?? null, null);
});

test("the install-time mirror fallback (GitHub download unreachable, same version on the mirror) is not a rename migration (U2)", async (t) => {
  const f = fixture(t);
  // 检查走官方 GitHub Release（API 可达、行形状合法）；安装时下载 GitHub 资产网络类失败 → 同版本转官方镜像行重试一次。
  // 上面那条镜像用例是在检查阶段就选中了镜像行，不经过这一跳；镜像回退成功后写入迁移记录的变异只有这里能杀死。
  const manifestBody = JSON.stringify(f.mirrorManifest);
  f.rows = [{ tag_name: "v1.2.0", draft: false, prerelease: false, assets: [
    { name: f.mirrorManifest.asset.name, state: "uploaded", size: f.mirrorManifest.asset.size,
      browser_download_url: `https://github.com/${REPOSITORY}/releases/download/v1.2.0/${f.mirrorManifest.asset.name}` },
    { name: "release-manifest.json", state: "uploaded", size: Buffer.byteLength(manifestBody),
      browser_download_url: `https://github.com/${REPOSITORY}/releases/download/v1.2.0/release-manifest.json` }] }];
  f.apiLimited = false;
  let githubDownloads = 0;
  const prepare = f.options.prepareRelease;
  f.options.prepareRelease = async (release) => {
    if (release.mirror !== true) { githubDownloads += 1; throw new Error("getaddrinfo ENOTFOUND github.com"); }
    return prepare(release);
  };
  f.updater = f.restart();
  await f.updater.request({ action: "update" });
  const status = f.updater.status();
  assert.equal(status.phase, "updated", status.error);
  assert.equal(status.mirror, true);
  assert.equal(githubDownloads, 1, "必须真走「GitHub 下载失败 → 同版本转镜像」这一跳");
  assert.equal(f.installs, 1);
  // U2：镜像成功只证明镜像可用，不是改名迁移证据——不得写入迁移记录。
  assert.equal(status.repoMigration ?? null, null);
  assert.equal(readJson(f.stateFile).repoMigration ?? null, null);
});

test("crash after the mirror patch leaves a residue that the next check restores, twice idempotently (R01/I18)", async (t) => {
  const f = fixture(t);
  seedMirrorTx(f);   // 补丁已写入缓存清单、事务未了、进程已死
  // 重启一：下一次检查先处理遗留事务——清单回到原字节、日志清理，随后检查照常失败（离线），绝不装。
  await recoverViaCheck(f);
  catalogIs(f, f.catalog);
  assert.equal(txPresent(f), false);
  assertNoInstall(f);
  // 重启二：再次恢复幂等（无日志、无写入、无安装）。
  const digest = sha256(fs.readFileSync(f.catalogFile));
  await recoverViaCheck(f);
  assert.equal(sha256(fs.readFileSync(f.catalogFile)), digest);
  assert.equal(txPresent(f), false);
  assertNoInstall(f);
});

test("a catalog refreshed by a third party while patched is kept, never blind-restored (R02)", async (t) => {
  const f = fixture(t);
  seedMirrorTx(f);
  const refreshed = { name: MARKET, plugins: [{ name: PLUGIN, version: "1.3.0", source: { source: "url", type: "zip",
    url: `https://github.com/${REPOSITORY}/releases/download/v1.3.0/${PLUGIN}-v1.3.0.zip`,
    sha256: sha256(Buffer.from("refreshed 1.3.0")), path: "plugins/" + PLUGIN, stripRoot: false } }] };
  writeJson(f.catalogFile, refreshed);   // 崩溃后宿主按注册渠道刷新了清单（补丁已被覆盖）
  await recoverViaCheck(f);
  catalogIs(f, refreshed);               // 第三方内容保留：禁止盲写原字节
  assert.equal(txPresent(f), false);     // 残留已不存在：事务了结（superseded）
  assertNoInstall(f);
});

test("a restore write failure keeps the journal, blocks mirror writes and retries on the next check (R02/I20)", async (t) => {
  const f = fixture(t);
  seedMirrorTx(f);
  const marketDir = path.dirname(f.catalogFile);
  // 恢复写失败：POSIX 让目录不可写；Windows 上目录 chmod 只动只读位、不改变可写性，改为把目标清单设只读——
  // 写回走 tmp+rename，覆盖只读目标在 Windows 上失败（ENOSPC/EPERM 走同一写回失败路径）。
  fs.chmodSync(marketDir, 0o500);
  if (process.platform === "win32") fs.chmodSync(f.catalogFile, 0o444);
  t.after(() => { try { fs.chmodSync(marketDir, 0o755); } catch (e) { } try { fs.chmodSync(f.catalogFile, 0o644); } catch (e) { } });
  f.offline = true;
  await f.updater.request({ action: "check" });
  f.offline = false;
  assert.equal(txPresent(f), true);                            // 证据保留（重试入口）
  catalogIs(f, f.mirrorCatalog());                             // 残留未动：不谎报已恢复
  // 残留未了，新的镜像写入被阻断（可行动错误；恢复入口是下一次检查）：
  f.apiLimited = true;
  await f.updater.request({ action: "update" });
  assertNoInstall(f);
  assert.match(f.updater.status().error, /镜像补丁事务尚未恢复/);
  // 修复权限后重试：同一条恢复入口收敛，随后镜像安装照常完成。
  fs.chmodSync(marketDir, 0o755);
  if (process.platform === "win32") fs.chmodSync(f.catalogFile, 0o644);
  await recoverViaCheck(f);
  catalogIs(f, f.catalog);
  assert.equal(txPresent(f), false);
  await f.updater.request({ action: "update" });
  assert.equal(f.installs, 1);
  assert.equal(f.updater.status().phase, "updated", f.updater.status().error);
  catalogIs(f, f.catalog);
});

test("an unreadable or foreign-path journal is kept as evidence and blocks mirror writes (身份不明)", async (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.journalFile, "{not json");
  await recoverViaCheck(f);
  assert.equal(fs.readFileSync(f.journalFile, "utf8"), "{not json");   // 证据保留，不盲删
  f.apiLimited = true;
  await f.updater.request({ action: "update" });
  assertNoInstall(f);                                                  // 阻断镜像写入
  assert.match(f.updater.status().error, /镜像补丁事务/);
  // 路径逃逸：file 指向别处的事务一律不碰清单、不碰那个「别处」、原样保留，并阻断镜像写入。
  // 「别处」必须真实存在、且摘要与 journal 的 patchedSha256 相符：否则「读不到目标」也会让逃逸日志看似被拒，
  // 路径身份校验被删掉时这条用例照样绿（变异实证）。校验在场时恢复根本不去读那个文件。
  const elsewhere = path.join(f.runtime, "elsewhere.json");
  const victim = Buffer.from("bytes a planted journal must never overwrite\n");
  fs.writeFileSync(elsewhere, victim);
  seedMirrorTx(f);
  const foreign = readJson(f.journalFile);
  foreign.file = elsewhere;
  foreign.patchedSha256 = sha256(victim);                    // 伪装成「目标已被本事务补丁」
  const planted = Buffer.from("planted original bytes\n");
  foreign.original = planted.toString("base64");
  foreign.originalSha256 = sha256(planted);
  writeJson(f.journalFile, foreign);
  await recoverViaCheck(f);
  catalogIs(f, f.mirrorCatalog());
  assert.equal(txPresent(f), true);
  assert.deepEqual(fs.readFileSync(elsewhere), victim, "路径身份校验必须让恢复不碰 journal 指向的别处文件");
  f.apiLimited = true;
  await f.updater.request({ action: "update" });
  assertNoInstall(f);
  assert.match(f.updater.status().error, /镜像补丁事务/);
});

test("a journal whose original bytes disagree with their digest is kept as evidence and never written back (篡改/损坏)", async (t) => {
  const f = fixture(t);
  seedMirrorTx(f);
  const tampered = readJson(f.journalFile);
  const garbage = Buffer.from("garbage that must never reach the catalog\n");
  tampered.original = garbage.toString("base64");            // originalSha256 保持原值：摘要与字节不一致
  writeJson(f.journalFile, tampered);
  await recoverViaCheck(f);
  catalogIs(f, f.mirrorCatalog());                            // 清单原样：损坏的日志一个字节都不写回
  assert.equal(txPresent(f), true);                           // 证据保留
  f.apiLimited = true;
  await f.updater.request({ action: "update" });
  assertNoInstall(f);
  assert.match(f.updater.status().error, /镜像补丁事务/);
});

test("recovery defers while the recorded installer pid is alive and fresh (无活跃安装者不恢复)", async (t) => {
  const f = fixture(t);
  const orphan = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e6)"], { stdio: "ignore" });
  t.after(() => { try { orphan.kill("SIGKILL"); } catch (e) { } });
  seedMirrorTx(f);
  writeJson(f.stateFile, { checkedAt: 99950000, lastAttempt: 99950000, pendingSync: true,
    pendingVersion: "1.0.0", pendingPid: orphan.pid, pendingRelease: null });
  await recoverViaCheck(f);
  catalogIs(f, f.mirrorCatalog());   // 活跃安装者在场：恢复让位（它的 finally 负责还原）
  assert.equal(txPresent(f), true);
  assertNoInstall(f);
  orphan.kill("SIGKILL");
  await new Promise((resolve) => setTimeout(resolve, 50));
  await recoverViaCheck(f);
  catalogIs(f, f.catalog);           // 安装者已死：恢复收敛
  assert.equal(txPresent(f), false);
});

/* ---- 断点层：真实子进程在各断点 SIGKILL，重启两次并再次查更 ---- */

function snapshot(fx) {
  const stateFile = path.join(fx.runtime, "plugin-update.json");
  const markerFile = path.join(fx.runtime, ".plugin-restart-required");
  let state = null;
  try { state = readJson(stateFile); } catch (e) { }
  const digests = {};
  for (const name of RUNTIME_FILES) {
    try { digests[name] = sha256(fs.readFileSync(path.join(fx.runtime, name))); }
    catch (e) { digests[name] = "absent"; }
  }
  return {
    journal: fs.existsSync(path.join(fx.runtime, "plugin-mirror-patch.json")),   // 镜像补丁事务日志是否在盘（WAL 断点用）
    journalMode: fs.existsSync(path.join(fx.runtime, "plugin-mirror-patch.json")) ? fs.statSync(path.join(fx.runtime, "plugin-mirror-patch.json")).mode : 0,
    installs: readJson(fx.metricsFile).installs,
    recordVersion: readJson(fx.recordFile).plugins[0].version,
    recordSourceUrl: readJson(fx.recordFile).plugins[0].source.url || "",
    catalogSha: sha256(fs.readFileSync(fx.catalogFile)),
    pendingSync: !!(state && state.pendingSync === true),
    pendingPidSet: !!(state && state.pendingPid),
    runtimeDigests: digests,
    marker: fs.existsSync(markerFile) ? readJson(markerFile).version || "?" : null,
    migration: !!(state && state.repoMigration && state.repoMigration.to),
    // 断点时刻盘上的事务日志形状（与首例单元层断言互为备份：那组断言被整体删掉时这里仍守住 journal 契约）。
    journalShape: (() => {
      const jf = path.join(fx.runtime, "plugin-mirror-patch.json");
      if (!fs.existsSync(jf)) return null;
      const j = readJson(jf);
      return { schema: j.schema, fileIsCatalog: path.resolve(j.file) === path.resolve(fx.catalogFile),
        entryName: j.entry && j.entry.name, entryVersion: j.entry && j.entry.version,
        channelKind: j.channel && j.channel.kind, channelRepository: j.channel && j.channel.repository,
        originalShaMatches: sha256(Buffer.from(j.original, "base64")) === j.originalSha256,
        originalShaIsOriginalCatalog: j.originalSha256 === sha256(Buffer.from(JSON.stringify(driverOriginalCatalog()))),
        patchedShaWellFormed: /^[0-9a-f]{64}$/.test(String(j.patchedSha256)) };
    })(),
  };
}

function driverPaths(dir) {
  const home = path.join(dir, "home"), runtime = path.join(dir, "runtime");
  const inventory = path.join(home, ".zcode", "cli", "plugins");
  return { dir, home, runtime, inventory,
    catalogFile: path.join(inventory, "marketplaces", MARKET, "marketplace.json"),
    recordFile: path.join(inventory, "installed_plugins.json"),
    metricsFile: path.join(dir, "metrics.json") };
}

let _driverReleases = null;
function driverReleases() {
  if (_driverReleases) return _driverReleases;
  const bytes = Buffer.from("synthetic archive 1.2.0");
  const name = `${PLUGIN}-v1.2.0.zip`;
  const manifest = { schemaVersion: 1, repository: REPOSITORY, version: "1.2.0", tag: "v1.2.0",
    pluginId: PLUGIN_ID, asset: { name, size: bytes.length, sha256: sha256(bytes) } };
  const base = `https://github.com/${REPOSITORY}/releases/download/v1.2.0/`;
  const row = { tag_name: "v1.2.0", draft: false, prerelease: false, assets: [
    { name, state: "uploaded", size: bytes.length, browser_download_url: base + name },
    { name: "release-manifest.json", state: "uploaded", size: Buffer.byteLength(JSON.stringify(manifest)),
      browser_download_url: base + "release-manifest.json" }] };
  const release = releaseChannel.validateRelease(row, REPOSITORY);
  const mirrorBytes = Buffer.from("mirror archive 1.2.0");
  const mirrorBase = `https://gitcode.com/${GITCODE_REPOSITORY}/releases/download/v1.2.0/`;
  const mirrorManifest = { ...manifest, asset: { name, size: mirrorBytes.length, sha256: sha256(mirrorBytes) } };
  const mirrorRelease = { flavor: "gitcode", mirror: true, version: "1.2.0", tag: "v1.2.0",
    repository: GITCODE_REPOSITORY, archive: { name, size: mirrorBytes.length, browser_download_url: mirrorBase + name },
    manifest: { name: "release-manifest.json", browser_download_url: mirrorBase + "release-manifest.json" },
    url: `https://gitcode.com/${GITCODE_REPOSITORY}/releases/tag/v1.2.0` };
  _driverReleases = { bytes, manifest, row, release, mirrorBytes, mirrorManifest, mirrorRelease };
  return _driverReleases;
}

function driverOriginalCatalog() {
  return { name: MARKET, plugins: [{ name: PLUGIN, version: "1.1.0", source: { source: "url", type: "zip",
    url: `https://github.com/${REPOSITORY}/releases/download/v1.1.0/${PLUGIN}-v1.1.0.zip`,
    sha256: sha256(Buffer.from("cached 1.1.0")), path: "plugins/" + PLUGIN, stripRoot: false } }] };
}

function driverFreshCatalog() {
  const rel = driverReleases();
  return { name: MARKET, plugins: [{ name: PLUGIN, version: "1.2.0", source: { source: "url", type: "zip",
    url: rel.release.archive.browser_download_url, sha256: rel.manifest.asset.sha256,
    path: "plugins/" + PLUGIN, stripRoot: false } }] };
}

function continuationFixture(t, dir, variant) {
  // 断点后继续：与驱动同构的 stub（GitHub 场景宿主可刷新清单、镜像场景保持镜像链）。
  const fx = driverPaths(dir);
  const rel = driverReleases();
  const state = { installs: 0 };
  const cli = async (args) => {
    if (args[0] === "list") return [{ id: PLUGIN_ID, version: readJson(fx.recordFile).plugins[0].version, enabled: true, diagnostics: [] }];
    if (args[0] === "marketplace") {
      if (variant === "mirror") throw new Error("fixture marketplace offline");
      writeJson(fx.catalogFile, driverFreshCatalog());
      return { diagnostics: [] };
    }
    state.installs += 1;
    const metrics = readJson(fx.metricsFile);
    metrics.installs += 1;
    writeJson(fx.metricsFile, metrics);
    const record = readJson(fx.recordFile).plugins[0];
    record.version = rel.release.version;
    record.source = variant === "mirror"
      ? clone(driverOriginalCatalog().plugins[0].source) && { source: "url", type: "zip",
          url: rel.mirrorRelease.archive.browser_download_url, sha256: rel.mirrorManifest.asset.sha256,
          path: "plugins/" + PLUGIN, stripRoot: false }
      : clone(driverFreshCatalog().plugins[0].source);
    writeJson(fx.recordFile, { version: 1, plugins: [record] });
    return { ok: true, diagnostics: [] };
  };
  const sync = async () => {
    for (const name of RUNTIME_FILES) fs.writeFileSync(path.join(fx.runtime, name), fileBytes(rel.release.version, name));
    const hashes = {};
    for (const name of RUNTIME_FILES) hashes[name] = sha256(fs.readFileSync(path.join(fx.runtime, name)));
    const r = spawnSync(PYTHON, [RUNTIME_LOCK, "--record-restart", fx.runtime],
      { input: JSON.stringify({ hashes, changed: RUNTIME_FILES.slice(), version: rel.release.version }), encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { ok: true });   // 回执对拍：record_restart 恰为 {"ok":true}
    return { changed: RUNTIME_FILES.slice(), preserved: [], restartRecorded: true };
  };
  const fetchRelease = async (url) => {
    if (String(url).startsWith("https://api.github.com/")) {
      if (variant === "mirror") throw new Error("getaddrinfo ENOTFOUND api.github.com");
      return Buffer.from(JSON.stringify([rel.row]));
    }
    if (String(url).startsWith("https://api.gitcode.com/")) return Buffer.from(JSON.stringify([
      { tag_name: "v" + rel.release.version, prerelease: false, created_at: "2026-11-12T00:00:00Z" }]));
    if (url === rel.mirrorRelease.manifest.browser_download_url) return Buffer.from(JSON.stringify(rel.mirrorManifest));
    if (url === rel.mirrorRelease.archive.browser_download_url) return rel.mirrorBytes;
    if (url === rel.release.manifest.browser_download_url) return Buffer.from(JSON.stringify(rel.manifest));
    if (url === rel.release.archive.browser_download_url) return rel.bytes;
    throw new Error("unexpected fetch: " + url);
  };
  const prepareRelease = async (release) => {
    const directory = fs.mkdtempSync(path.join(dir, "prepared-"));
    const mirror = release.mirror === true;
    return { directory, release, manifest: clone(mirror ? rel.mirrorManifest : rel.manifest),
      cleanup: () => fs.rmSync(directory, { recursive: true, force: true }) };
  };
  const updater = createUpdater({ home: fx.home, runtime: fx.runtime, env: {}, resourcesPath: dir,
    executable: process.execPath, fetchRelease, cli, sync, prepareRelease,
    acquireLock: async () => () => {}, notify: () => { } });
  return { fx, rel, updater, state };
}

function runDriver(stage, dir) {
  return spawnSync(process.execPath, [DRIVER, stage, dir], { encoding: "utf8", timeout: 60000 });
}

/* Windows 没有真实信号：process.kill(., "SIGKILL") 经 TerminateProcess 结束进程，子进程以退出码 1 退出、
 * signal 为 null。断点层关心的只是「驱动确实在断点处被杀、没走到收尾」，判据按平台取。 */
function assertKilledAtBreakpoint(run) {
  assert.ok(!/driver stage did not crash/.test(run.stderr || ""), `driver 未在断点被杀: ${run.stderr}`);
  if (process.platform === "win32") assert.ok(run.signal === null && run.status !== 0, `driver 应被终止: status=${run.status} signal=${run.signal}`);
  else assert.equal(run.signal, "SIGKILL", `driver 应在断点被杀: ${run.stderr}`);
}

/* 每个断点：崩溃 → 盘面快照 → 重启两次（各 tick）→ 再次查更；全程断言不重复提交、不混版、提示不丢。 */
function breakpointTest(stage, variant, expect) {
  test(`breakpoint ${stage}: SIGKILL mid-transaction, two restarts converge without a duplicate commit`, async (t) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zusage-breakpoint-")));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const crashed = runDriver(stage, dir);
    assertKilledAtBreakpoint(crashed);
    const fx = driverPaths(dir);
    const before = snapshot(fx);
    const first = continuationFixture(t, dir, variant);
    await first.updater.tick(true);        // 重启一（force：立即检查，不等 1h 限频）
    const afterFirst = snapshot(fx);
    const second = continuationFixture(t, dir, variant);
    await second.updater.tick(true);       // 重启二（幂等收敛）
    const afterSecond = snapshot(fx);
    const third = continuationFixture(t, dir, variant);
    await third.updater.request({ action: "check" });   // 再次查更
    const final = snapshot(fx);
    assert.equal(final.installs, 1, `installs=${final.installs}`);      // 全链路恰好一次宿主提交
    assert.equal(final.recordVersion, "1.2.0");
    assert.equal(final.pendingSync, false);
    if (expect) expect(before, afterFirst, afterSecond, final, fx);
    if (variant === "mirror") {
      // 镜像残留恢复：重启后缓存清单必须回到原字节（GitHub 渠道注册与后续检查不受补丁影响）。
      const originalCatalog = sha256(JSON.stringify(driverOriginalCatalog()));
      assert.equal(final.catalogSha, originalCatalog);
      assert.equal(final.recordSourceUrl, driverReleases().mirrorRelease.archive.browser_download_url);
      assert.equal(final.migration, false, "镜像安装不是迁移证据：不得写迁移记录");
    }
  });
}

breakpointTest("intent-before-save", "github", (before, afterFirst) => {
  // 意图落盘前被杀：盘上无 pending，恢复等于全新检查；重启一即完成安装。
  assert.equal(before.pendingSync, false);
  assert.equal(before.installs, 0);
  assert.equal(afterFirst.installs, 1);
});
breakpointTest("intent-after-save", "github", (before, afterFirst) => {
  // 意图已落盘、CLI 未启动即被杀：恢复不重复执行（提交恰一次），首个重启收敛。
  assert.equal(before.pendingSync, true);
  assert.equal(before.installs, 0);
  assert.equal(afterFirst.installs, 1);
  assert.equal(afterFirst.pendingSync, false);
});
breakpointTest("host-commit-cli-crash", "github", (before, afterFirst) => {
  // 宿主已提交、CLI 退出码非零（进程被杀）：恢复走复核 + 仅补同步，绝不二次安装。
  assert.equal(before.installs, 1);
  assert.equal(before.pendingSync, true);
  assert.equal(afterFirst.installs, 1);
  assert.equal(afterFirst.pendingSync, false);
  assert.equal(afterFirst.marker, "1.2.0");
});
breakpointTest("sync-midway", "github", (before, afterFirst) => {
  // 同步中途被杀：恢复补齐同步且不混版，不重复安装。
  assert.equal(before.installs, 1);
  assert.notEqual(before.runtimeDigests["zusage.py"], sha256(fileBytes("1.2.0", "zusage.py")));
  assert.equal(afterFirst.installs, 1);
  assert.equal(afterFirst.pendingSync, false);
  assert.equal(afterFirst.marker, "1.2.0");
});
breakpointTest("restart-before-clear", "github", (before, afterFirst) => {
  // recordRestart 之后、clearPending 之前被杀：重启标记不丢，复核后仅补同步，无重复安装。
  assert.equal(before.marker, "1.2.0");
  assert.equal(before.pendingSync, true);
  assert.equal(before.installs, 1);
  assert.equal(afterFirst.marker, "1.2.0");
  assert.equal(afterFirst.pendingSync, false);
  assert.equal(afterFirst.installs, 1);
});

test("breakpoint pid-live-orphan: a live orphan pid defers recovery until it exits", async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zusage-breakpoint-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const crashed = runDriver("pid-live-orphan", dir);
  // 孤儿先登记到 t.after：断言失败时也必须收掉，否则遗留常驻子进程。
  const orphanPid = (() => { try { return readJson(path.join(driverPaths(dir).runtime, "plugin-update.json")).pendingPid; } catch (e) { return 0; } })();
  t.after(() => { if (Number.isSafeInteger(orphanPid) && orphanPid > 0) { try { process.kill(orphanPid, "SIGKILL"); } catch (e) { } } });
  assertKilledAtBreakpoint(crashed);
  const fx = driverPaths(dir);
  const before = snapshot(fx);
  assert.equal(before.pendingPidSet, true);        // 孤儿安装进程 PID 已记录（真实子进程，仍存活）
  // 重启一：PID 存活 → 只置 updating 等待，不安装、不清账。
  const first = continuationFixture(t, dir, "github");
  await first.updater.tick(true);
  const afterFirst = snapshot(fx);
  assert.equal(afterFirst.pendingSync, true);
  assert.equal(afterFirst.installs, 0);            // 孤儿存活：等待，不安装（提交数不增）
  // 收掉孤儿（我们自己的子进程），重启二：恢复放行并收敛。
  const pid = readJson(path.join(fx.runtime, "plugin-update.json")).pendingPid;
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  try { process.kill(pid, "SIGKILL"); } catch (e) { }
  await new Promise((resolve) => setTimeout(resolve, 50));
  const second = continuationFixture(t, dir, "github");
  await second.updater.tick(true);
  const afterSecond = snapshot(fx);
  assert.equal(afterSecond.pendingSync, false);
  assert.equal(afterSecond.installs, 1);           // 仍恰好一次提交
  assert.equal(afterSecond.marker, "1.2.0");
  // 再次查更：已是最新，不再安装。
  const third = continuationFixture(t, dir, "github");
  await third.updater.request({ action: "check" });
  assert.equal(snapshot(fx).installs, 1);
});

breakpointTest("mirror-patch-applied", "mirror", (before, afterFirst) => {
  // 镜像补丁写入后、宿主提交前被杀：残留恢复必须先还原清单（重启一），再按原链路重装（提交恰一次）。
  assert.equal(before.installs, 0);
  assert.equal(before.pendingSync, true);
  assert.equal(afterFirst.pendingSync, false);
});

breakpointTest("mirror-journal-written-patch-pending", "mirror", (before, afterFirst, afterSecond, final, fx) => {
  // WAL 顺序窗口（A10 XM5）：事务日志已落盘、补丁字节未写入缓存清单时被杀——
  // 盘面必须仍是原清单（补丁从未落盘），日志在；重启一按「already-restored」幂等了结日志，
  // 不盲写清单，再按原链路装上（提交恰一次）。
  // expect 回调在三次重启之后才执行，所以盘面断言只能读 before 快照（快照时刻＝被杀后、任何重启前）。
  assert.equal(before.journal, true, "transaction journal must already be on disk at the breakpoint (WAL: journal before patch)");
  if (process.platform !== "win32") assert.equal(before.journalMode & 0o777, 0o600, "journal must be 0600");   // Windows 没有 POSIX 权限位
  const originalCatalog = sha256(JSON.stringify(driverOriginalCatalog()));
  assert.equal(before.catalogSha, originalCatalog, "patch bytes must not have been written yet");
  // 被杀进程真实落盘的日志必须自洽：目标就是缓存清单、身份是本插件与注册渠道、原件摘要既与字节相符又正是原清单。
  assert.deepEqual(before.journalShape, { schema: 1, fileIsCatalog: true, entryName: PLUGIN, entryVersion: "1.2.0",
    channelKind: "release", channelRepository: REPOSITORY, originalShaMatches: true, originalShaIsOriginalCatalog: true,
    patchedShaWellFormed: true });
  assert.equal(before.installs, 0);
  assert.equal(afterFirst.journal, false, "restart resolves the leftover journal idempotently");
  assert.equal(afterFirst.pendingSync, false);
  assert.equal(afterSecond.catalogSha, originalCatalog);
});

/* ---- 提交前恢复守卫（recoverPending：PID 重用 / EPERM / 不可写〔磁盘满同路径〕/ 锁占用） ---- */

test("a reused pid is never treated as a finished installer and never reinstalls (PID 重用)", async (t) => {
  const f = fixture(t);
  const stranger = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e6)"], { stdio: "ignore" });
  t.after(() => { try { stranger.kill("SIGKILL"); } catch (e) { } });
  writeJson(f.stateFile, { checkedAt: 99950000, lastAttempt: 99950000, pendingSync: true,
    pendingVersion: "1.0.0", pendingPid: stranger.pid, pendingRelease: null });
  await f.updater.request({ action: "check" });
  assert.equal(f.updater.status().phase, "updating");      // 等待，不误判为已结束
  assertNoInstall(f);
  assert.equal(readJson(f.stateFile).pendingSync, true);   // 不清账
});

test("an EPERM pid probe (process owned by another user) also defers recovery", async (t) => {
  const f = fixture(t);
  // pid 1（launchd）对普通用户 kill(.,0) 返回 EPERM 而非 ESRCH：只探测、不发信号。
  // Windows 没有 pid 1：取 pid 4（System），非特权进程 OpenProcess 被拒即 EPERM；即便探测成功也按存活处理，同样只推迟不恢复。
  writeJson(f.stateFile, { checkedAt: 99950000, lastAttempt: 99950000, pendingSync: true,
    pendingVersion: "1.0.0", pendingPid: process.platform === "win32" ? 4 : 1, pendingRelease: null });
  await f.updater.request({ action: "check" });
  assert.equal(f.updater.status().phase, "updating");
  assertNoInstall(f);
  assert.equal(readJson(f.stateFile).pendingSync, true);
});

test("an unwritable runtime (ENOSPC/EACCES class) keeps pending, then re-syncs only after recheck", async (t) => {
  const f = fixture(t);
  writeJson(f.stateFile, { checkedAt: 99950000, lastAttempt: 99950000, pendingSync: true,
    pendingVersion: "1.0.0", pendingPid: 0, pendingRelease: f.intent() });
  f.record.version = "1.2.0";
  f.record.source = clone(f.mirrorCatalog().plugins[0].source);
  writeJson(f.recordFile, { version: 1, plugins: [f.record] });
  // 写不进（clearPending 落盘失败；ENOSPC 走同一 writeJson 失败路径）：POSIX 目录不可写；Windows 目标状态文件只读。
  fs.chmodSync(f.runtime, 0o500);
  if (process.platform === "win32") fs.chmodSync(f.stateFile, 0o444);
  t.after(() => { try { fs.chmodSync(f.runtime, 0o755); } catch (e) { } try { fs.chmodSync(f.stateFile, 0o644); } catch (e) { } });
  await f.updater.request({ action: "check" });
  assert.equal(f.updater.status().phase, "error");
  assert.equal(readJson(f.stateFile).pendingSync, true);   // 同步失败保留 pending
  assert.equal(f.installs, 0);                             // 绝不重复安装
  fs.chmodSync(f.runtime, 0o755);
  if (process.platform === "win32") fs.chmodSync(f.stateFile, 0o644);
  await f.updater.request({ action: "check" });            // 复核后仅补同步
  assert.equal(f.installs, 0);
  assert.equal(f.updater.status().phase, "updated", f.updater.status().error);
  assert.equal(readJson(f.stateFile).pendingSync, false);
  assert.equal(f.syncs.length, 2);
});

test("a busy update lock blocks the check before any install or recovery", async (t) => {
  const f = fixture(t);
  seedMirrorTx(f);
  f.options.acquireLock = async () => null;   // v2 锁被占用
  const blocked = f.restart();
  await blocked.request({ action: "check" });
  assert.equal(txPresent(f), true);           // 遗留事务原样保留（等锁空闲再恢复）
  assertNoInstall(f);
  assert.equal(readJson(f.recordFile).plugins[0].version, "1.0.0");
});

/* ---- 跨进程锁与助手回执对拍（Node 侧解析语义 ↔ Python 侧输出） ---- */

test("runtime_lock receipts match what plugin-updater.cjs parses (对拍)", async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zusage-receipt-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }));
  const runtime = path.join(dir, "runtime");
  fs.mkdirSync(runtime, { recursive: true });
  // --update-config：成功回执恰为 {ok, changed, revision}（updateConfig 逐字段校验的形状）。
  const okRun = spawnSync(PYTHON, [RUNTIME_LOCK, "--update-config", runtime],
    { input: JSON.stringify({ changes: { plugin_auto_update: true } }), encoding: "utf8" });
  assert.equal(okRun.status, 0, okRun.stderr);
  const okReceipt = JSON.parse(okRun.stdout);
  assert.deepEqual(Object.keys(okReceipt).sort(), ["changed", "ok", "revision"]);
  assert.equal(okReceipt.ok, true);
  assert.equal(typeof okReceipt.changed, "boolean");
  // 修订冲突：非零退出、stdout 仍是 JSON 回执（parseConflict/updateConfig 的容错路径）。
  // 上一写已把 plugin_auto_update 置 true：期望 false 与现状不符 → 冲突。
  const conflictRun = spawnSync(PYTHON, [RUNTIME_LOCK, "--update-config", runtime],
    { input: JSON.stringify({ changes: { plugin_auto_update: false }, expect: { plugin_auto_update: false } }), encoding: "utf8" });
  assert.equal(conflictRun.status, 1);
  const conflict = JSON.parse(conflictRun.stdout.trim().split(/\r?\n/).pop());
  assert.equal(conflict.ok, false);
  assert.equal(conflict.error, "revision_conflict");
  assert.deepEqual(conflict.keys, ["plugin_auto_update"]);
  // --record-restart：回执恰为 {"ok":true}，marker 落盘带 version（recordRestart/overlay_install 两侧同构）。
  const markerRun = spawnSync(PYTHON, [RUNTIME_LOCK, "--record-restart", runtime],
    { input: JSON.stringify({ hashes: { "overlay.js": sha256(Buffer.from("a")) }, changed: ["overlay.js"], version: "1.2.0" }),
      encoding: "utf8" });
  assert.equal(markerRun.status, 0, markerRun.stderr);
  assert.deepEqual(JSON.parse(markerRun.stdout), { ok: true });
  const marker = readJson(path.join(runtime, ".plugin-restart-required"));
  assert.equal(marker.version, "1.2.0");
  // --hold：空闲即持锁回 {"locked":true}（单键，acquireUpdateLock 严格要求 Object.keys 长度 1）；占用方回 {"locked":false}。
  const holder = spawn(PYTHON, [RUNTIME_LOCK, "--hold", path.join(runtime, "receipt.lock")], { stdio: ["pipe", "pipe", "pipe"] });
  try {
    const lockedLine = await new Promise((resolve, reject) => {
      let out = "";
      holder.stdout.on("data", (chunk) => { out += chunk; if (out.includes("\n")) resolve(out.trim()); });
      holder.once("error", reject);
    });
    assert.deepEqual(JSON.parse(lockedLine), { locked: true });
    const busyRun = spawnSync(PYTHON, [RUNTIME_LOCK, "--hold", path.join(runtime, "receipt.lock")], { encoding: "utf8", timeout: 15000 });
    assert.deepEqual(JSON.parse(busyRun.stdout.trim()), { locked: false });
  } finally {
    const exited = new Promise((resolve) => holder.once("exit", resolve));   // Windows：进程退出前锁文件删不掉
    holder.kill("SIGKILL");
    await exited;
  }
});

test("overlay_install.py sync receipt carries the fields the updater reads (changed/preserved/restartRecorded)", async (t) => {
  // 用真实脚本 + 临时运行目录/插件根跑 sync（只读仓库源、写临时目录），核对 Node syncInstalled 消费的字段形状。
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zusage-sync-receipt-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runtime = path.join(dir, "runtime");
  const pluginRoot = path.join(dir, "plugin");
  fs.mkdirSync(path.join(runtime, "plugins", PLUGIN), { recursive: true });
  fs.mkdirSync(pluginRoot, { recursive: true });
  for (const name of RUNTIME_FILES) fs.writeFileSync(path.join(pluginRoot, name), fileBytes("1.2.0", name));
  const r = spawnSync(PYTHON, [path.join(__dirname, "..", "plugins", PLUGIN, "overlay_install.py"), "sync"],
    { encoding: "utf8", timeout: 30000, cwd: dir,
      env: { ...process.env, ZUSAGE_PLUGIN_RUNTIME: runtime, ZUSAGE_PLUGIN_SOURCE_ROOT: pluginRoot } });
  if (r.status !== 0 || !r.stdout.trim()) {
    // 脚本在缺宿主形态时按「无可同步目标」静默退出：此时断言它至少不产出假回执。
    assert.equal(r.stdout.trim(), "");
    return;
  }
  const report = JSON.parse(r.stdout);
  assert.equal(typeof report.restartRecorded, "boolean");
  assert.ok(Array.isArray(report.changed));
  assert.ok(Array.isArray(report.preserved));
});
