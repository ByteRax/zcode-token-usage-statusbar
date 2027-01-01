"use strict";
/* RaxBox 仓库改名 R2 · A04 专项回归（工作包 upgrade.md U1–U3 ＋ DELTA.md）。
 * U1 官方镜像门禁统一判定（检查/下载共用 isOfficialGithubRegistration）；
 * U2 镜像成功不得记成迁移成功 ＋ 官方仓库 ID 锚（1416473835）＋ owner 限定；
 * U3 双源分歧分类、最多一次重查、纯网络不探测、健康路径请求数；
 * DELTA 安装前后两次校验（清单超前重选、同号异摘要拦截、镜像锚保留）与跨版本序列化契约。
 * 夹具与 tests/plugin-release-updater.test.cjs 同构；差异：时钟可推进、镜像与多仓库名路由可注入。
 * 改名夹具刻意保留旧名注册（brand-rename-runbook §4 红线③），B 形态常量经参数注入验证。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const https = require("https");
const { createUpdater, PLUGIN_ID, INTERVAL_MS, verifyRuntimeSync } = require("../plugin-updater.cjs");
const { validateRelease, validateManifest, githubReleaseFromCatalog, gitcodeReleaseFromCatalog,
  isOfficialGithubRegistration, defaultLookupFullName, probeRepositoryRename,
  GITHUB_UPSTREAM_REPOSITORY, GITHUB_UPSTREAM_REPOSITORY_ID, GITHUB_UPSTREAM_FORMER_REPOSITORY,
  MAX_JSON } = require("../plugin-release.cjs");

const PLUGIN = "zcode-token-usage-statusbar";
const MARKET = "zusage-marketplace";
const REPOSITORY = "ByteRax/" + PLUGIN;              // 官方当前名（A 阶段＝旧名，改后翻转）
const GITCODE_REPOSITORY = "tanranran/" + PLUGIN;
const RENAMED = "ByteRax/zcode-speed-bar";           // 模拟改名目标（同 owner 新名，B 阶段的 RaxBox 位）
const FIRST_RENAME = "ByteRax/zcode-first-name";
const EVIL_REPO = "evil/other-name";                 // 跨 owner 探测目标：永不构成迁移证据
const OFFICIAL_ID = 1416473835;
const clone = (value) => JSON.parse(JSON.stringify(value));
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

function fixture(t, settings = {}, variant = "github") {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zusage-rename-a04-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home"), runtime = path.join(dir, "runtime");
  const inventory = path.join(home, ".zcode", "cli", "plugins");
  const marketRoot = path.join(inventory, "marketplaces", MARKET);
  for (const folder of [runtime, marketRoot, path.join(home, "installed")]) fs.mkdirSync(folder, { recursive: true });
  const configFile = path.join(runtime, "config.json"), stateFile = path.join(runtime, "plugin-update.json");
  const recordFile = path.join(inventory, "installed_plugins.json");
  const knownFile = path.join(inventory, "known_marketplaces.json");
  const catalogFile = path.join(marketRoot, "marketplace.json");
  writeJson(configFile, { python_path: process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3"),
    lang: "en", ...settings });
  const source = variant === "gitcode"
    ? { source: "git", url: `https://gitcode.com/${GITCODE_REPOSITORY}.git`, ref: "plugin-releases-gitcode" }
    : { source: "github", repo: REPOSITORY, ref: "plugin-releases" };
  const channelRepository = variant === "gitcode" ? GITCODE_REPOSITORY : REPOSITORY;
  const record = { id: PLUGIN_ID, version: "1.0.0", scope: "user", installPath: path.join(home, "installed"),
    source: { source: "directory", path: path.join(dir, "old-package") } };
  const events = [], calls = [], syncs = [], prepared = [], states = [];
  const f = { dir, home, runtime, inventory, configFile, stateFile, recordFile, knownFile, catalogFile,
    source, record, events, calls, syncs, prepared, states, enabled: true, cleanupCount: 0,
    clock: 100000000, apiStatus: 0 };
  f.writeKnown = () => writeJson(knownFile, { version: 1, marketplaces: [{ id: MARKET, source: clone(source) }] });
  f.writeRecord = () => writeJson(recordFile, { version: 1, plugins: [record] });
  f.channel = () => ({ kind: "release", flavor: variant === "gitcode" ? "gitcode" : "github",
    repository: channelRepository, source: clone(source) });
  f.setGitcodeRelease = (version, bytes = Buffer.from("synthetic archive"), manifest = null) => {
    const sha = cryptoHash(bytes);
    f.manifest = manifest || { schemaVersion: 1, repository: REPOSITORY, version, tag: "v" + version,
      pluginId: PLUGIN_ID, asset: { name: `${PLUGIN}-v${version}.zip`, size: bytes.length, sha256: sha } };
    f.bytes = bytes;
    f.catalog = { name: MARKET, plugins: [{ name: PLUGIN, version, source: { source: "url", type: "zip",
      url: `https://gitcode.com/${GITCODE_REPOSITORY}/releases/download/v${version}/${PLUGIN}-v${version}.zip`,
      sha256: f.manifest.asset.sha256, path: "plugins/" + PLUGIN, stripRoot: false } }] };
    f.release = gitcodeReleaseFromCatalog(f.catalog, GITCODE_REPOSITORY);
  };
  f.setRelease = (version, bytes = Buffer.from("synthetic archive"), manifest = null) => {
    const base = `https://github.com/${REPOSITORY}/releases/download/v${version}/`;
    const name = `${PLUGIN}-v${version}.zip`;
    f.manifest = manifest || { schemaVersion: 1, repository: REPOSITORY, version, tag: "v" + version,
      pluginId: PLUGIN_ID, asset: { name, size: bytes.length, sha256: cryptoHash(bytes) } };
    f.bytes = bytes;
    f.row = { tag_name: "v" + version, draft: false, prerelease: false, assets: [
      { name, state: "uploaded", size: bytes.length, browser_download_url: base + name },
      { name: "release-manifest.json", state: "uploaded", size: Buffer.byteLength(JSON.stringify(f.manifest)),
        browser_download_url: base + "release-manifest.json" },
    ] };
    f.release = validateRelease(f.row, REPOSITORY);
    validateManifest(f.manifest, f.release);
    f.catalog = { name: MARKET, plugins: [{ name: PLUGIN, version, source: { source: "url", type: "zip",
      url: f.release.archive.browser_download_url, sha256: f.manifest.asset.sha256,
      path: "plugins/" + PLUGIN, stripRoot: false } }] };
    f.rows = [f.row];
  };
  f.setGithubMirrorRelease = (version, bytes = Buffer.from("mirror archive")) => {
    const sha = cryptoHash(bytes);
    const name = `${PLUGIN}-v${version}.zip`;
    const base = `https://gitcode.com/${GITCODE_REPOSITORY}/releases/download/v${version}/`;
    f.mirrorManifest = { schemaVersion: 1, repository: REPOSITORY, version, tag: "v" + version,
      pluginId: PLUGIN_ID, asset: { name, size: bytes.length, sha256: sha } };
    f.mirrorBytes = bytes;
    f.mirrorRelease = { flavor: "gitcode", mirror: true, version, tag: "v" + version, repository: GITCODE_REPOSITORY,
      archive: { name, size: bytes.length, browser_download_url: base + name },
      manifest: { name: "release-manifest.json", browser_download_url: base + "release-manifest.json" },
      url: `https://gitcode.com/${GITCODE_REPOSITORY}/releases/tag/v${version}` };
    f.mirrorApiRows = [{ tag_name: "v" + version, prerelease: false, created_at: "2027-01-01T00:00:00Z" }];
  };
  f.fetch = async (url, limit) => {
    events.push("fetch");
    if (variant === "gitcode") {
      if (url.startsWith("https://api.gitcode.com/")) { events.push("mirror-api"); return Buffer.from(JSON.stringify(f.mirrorApiRows ?? [])); }
      if (f.mirrorRelease && url === f.mirrorRelease.manifest.browser_download_url) return Buffer.from(JSON.stringify(f.mirrorManifest));
      if (url === f.release.manifest.browser_download_url) return Buffer.from(JSON.stringify(f.manifest));
      if (url === f.release.archive.browser_download_url) return f.bytes;
      throw new Error("unexpected gitcode download: " + url);
    }
    if (url.startsWith("https://api.github.com/")) {
      assert.equal(limit, 4 * 1024 * 1024);
      if (f.offline) throw new Error("fixture offline");
      if (f.apiLimited) { events.push("api-403"); throw new Error("Release 请求失败 (403)"); }
      if (f.apiStatus) throw new Error(`Release 请求失败 (${f.apiStatus})`);
      const api = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases\?/.exec(url);
      if (f.apiRoutes && api) {
        const route = f.apiRoutes[api[1]];
        if (route === "timeout") throw new Error("Release 请求超时");
        if (!route) throw new Error("unexpected API name: " + api[1]);
        return Buffer.from(JSON.stringify(f.rows));
      }
      assert.equal(url, `https://api.github.com/repos/${REPOSITORY}/releases?per_page=100&page=1`);
      return Buffer.from(JSON.stringify(f.rows));
    }
    if (url.startsWith("https://api.gitcode.com/")) {
      events.push("mirror-api");
      if (f.mirrorApiError) throw new Error(f.mirrorApiError);
      return Buffer.from(JSON.stringify(f.mirrorApiRows ?? []));
    }
    if (f.mirrorRelease && url === f.mirrorRelease.manifest.browser_download_url) {
      events.push("mirror-manifest");
      if (f.mirrorManifestError) throw new Error(f.mirrorManifestError);
      return Buffer.from(JSON.stringify(f.mirrorManifest));
    }
    if (f.mirrorRelease && url === f.mirrorRelease.archive.browser_download_url) { events.push("mirror-archive"); return f.mirrorBytes; }
    if (url === f.release.manifest.browser_download_url) return Buffer.from(JSON.stringify(f.manifest));
    if (url === f.release.archive.browser_download_url) return f.bytes;
    throw new Error("unexpected github download: " + url);
  };
  let listCount = 0;
  const cli = async (args) => {
    calls.push([...args]); events.push(args[0] === "marketplace" ? "marketplace" : args[0]);
    if (f.offline) throw new Error("fixture CLI unavailable offline");
    if (args[0] === "list") {
      assert.deepEqual(args, ["list"]);
      if (f.afterList) await f.afterList(++listCount);
      const rows = [{ id: PLUGIN_ID, version: record.version, enabled: f.enabled, scope: "user", diagnostics: [] }];
      if (f.projectScopeRow) rows.unshift(f.projectScopeRow);
      return rows;
    }
    if (args[0] === "marketplace") {
      assert.deepEqual(args, ["marketplace", "update", MARKET]);
      if (f.marketError) throw new Error(f.marketError);
      writeJson(catalogFile, f.catalog);
      if (f.afterMarket) await f.afterMarket();
      return { diagnostics: [] };
    }
    assert.deepEqual(args, ["install", PLUGIN_ID, "--scope", "user"]);
    const intent = readJson(stateFile);
    assert.equal(intent.pendingSync, true); assert.equal(intent.pendingVersion, record.version);
    assert.deepEqual(intent.pendingRelease, f.intent());
    if (f.installErrorBeforeCommit) throw new Error("fixture installer failed before commit");
    if (!f.skipCommit) {
      record.version = f.hostInstallsCatalog ? readJson(catalogFile).plugins[0].version : f.release.version;
      record.source = clone(readJson(catalogFile).plugins[0].source);
      f.writeRecord();
    }
    if (f.afterInstall) await f.afterInstall();
    if (f.installErrorAfterCommit) throw new Error("fixture installer exited after commit");
    return { ok: true, diagnostics: [] };
  };
  const prepareRelease = async (release, onProgress) => {
    events.push("prepare");
    if (release.mirror === true) assert.deepEqual(release, f.mirrorRelease);
    else assert.deepEqual(release, f.release);
    if (f.prepareError && release.mirror !== true) {
      if (f.onGitHubPrepareFail) f.onGitHubPrepareFail();
      throw new Error(f.prepareError);
    }
    const manifest = clone(validateManifest(release.mirror === true ? f.mirrorManifest : (f.prepareManifest || f.manifest), release));
    const directory = fs.mkdtempSync(path.join(dir, "prepared-")); prepared.push(directory);
    if (f.afterPrepare) await f.afterPrepare();
    return { directory, release, manifest, cleanup: () => {
      events.push("cleanup"); f.cleanupCount++; fs.rmSync(directory, { recursive: true, force: true });
    } };
  };
  f.intent = () => ({ release: clone(f.release), manifest: clone(f.manifest), channel: f.channel() });
  f.seedPending = (pendingRelease = f.intent()) => {
    record.version = f.release.version; record.source = clone(f.catalog.plugins[0].source); f.writeRecord();
    writeJson(stateFile, { checkedAt: f.clock, lastAttempt: f.clock, pendingSync: true,
      pendingVersion: "1.0.0", pendingPid: 0, pendingRelease });
  };
  f.options = { home, runtime, env: {}, resourcesPath: dir, executable: process.execPath, now: () => f.clock,
    fetchRelease: f.fetch, prepareRelease, cli, acquireLock: async () => () => {},
    sync: async (root) => {
      events.push("sync"); syncs.push(root); assert.equal(root, record.installPath);
      return { changed: [], preserved: [], restartRecorded: true };
    }, notify: (state) => states.push(state) };
  f.setRelease("1.1.0"); f.writeKnown(); f.writeRecord();
  f.restart = () => createUpdater(f.options);
  f.updater = f.restart();
  return f;
}
function cryptoHash(bytes) { return require("crypto").createHash("sha256").update(bytes).digest("hex"); }
function assertNoInstall(f) {
  assert.equal(f.calls.filter((args) => args[0] === "install" || args[0] === "update").length, 0);
  assert.equal(f.syncs.length, 0);
}
function assertCleaned(f) {
  assert.equal(f.cleanupCount, f.prepared.length);
  for (const directory of f.prepared) assert.equal(fs.existsSync(directory), false);
}
/* 改名夹具：把 Release/清单整体搬到 target 名（GitHub 对改名仓库把响应体规范化为新名）。 */
function renamedFixtureTo(f, target, bytes, manifest) {
  f.setRelease("1.1.0", bytes);
  const row = clone(f.row);
  for (const asset of row.assets) asset.browser_download_url = asset.browser_download_url.replace(`/${REPOSITORY}/`, `/${target}/`);
  f.row = row; f.rows = [row];
  f.release = validateRelease(row, target);
  if (manifest) f.manifest = manifest; else f.manifest.repository = target;   // 改名后发布的新包烙新名
  f.catalog = { name: MARKET, plugins: [{ name: PLUGIN, version: "1.1.0", source: { source: "url", type: "zip",
    url: `https://github.com/${target}/releases/download/v1.1.0/${PLUGIN}-v1.1.0.zip`, sha256: f.manifest.asset.sha256,
    path: "plugins/" + PLUGIN, stripRoot: false } }] };
  f.intent = () => ({ release: clone(f.release), manifest: clone(f.manifest), channel: { ...f.channel(), repository: target } });
}

/* ---------- U1：官方身份统一判定（检查与下载两处门禁共用） ---------- */

test("isOfficialGithubRegistration accepts exactly the official identity combinations, A-form and injected B-form", () => {
  const OLD_NAME = "ByteRax/zcode-token-usage-statusbar", NEW_NAME = "ByteRax/RaxBox";
  const migration = { from: OLD_NAME, to: NEW_NAME, at: 1 };
  // A 形态：官方当前名＝旧名、官方旧名常量为 null——注册名命中即官方，迁移支恒 false
  assert.equal(GITHUB_UPSTREAM_FORMER_REPOSITORY, null);
  assert.equal(isOfficialGithubRegistration(OLD_NAME, null), true);
  assert.equal(isOfficialGithubRegistration(OLD_NAME, migration), true);   // 记录存在也不影响（当前名命中在前）
  assert.equal(isOfficialGithubRegistration("somefork/" + PLUGIN, migration), false);
  assert.equal(isOfficialGithubRegistration("somefork/" + PLUGIN, { from: "somefork/old", to: OLD_NAME, at: 1 }), false);
  assert.equal(isOfficialGithubRegistration(OLD_NAME.toLowerCase(), null), true);
  // B 形态（注入常量组合：当前名=新名、旧名=旧名）——改名翻转常量后本表必须原样保持绿
  const B = [NEW_NAME, OLD_NAME];
  assert.equal(isOfficialGithubRegistration(NEW_NAME, null, ...B), true);            // 新注册
  assert.equal(isOfficialGithubRegistration(OLD_NAME, migration, ...B), true);       // 老注册已迁移：仍享官方镜像
  assert.equal(isOfficialGithubRegistration(OLD_NAME, null, ...B), false);           // 老注册未迁移：不镜像（走探测）
  assert.equal(isOfficialGithubRegistration(OLD_NAME, { from: OLD_NAME, to: "ByteRax/other", at: 1 }, ...B), false);
  assert.equal(isOfficialGithubRegistration(OLD_NAME, { from: "third/party", to: NEW_NAME, at: 1 }, ...B), false);   // 第三方迁到官方
  assert.equal(isOfficialGithubRegistration(OLD_NAME, { from: NEW_NAME, to: NEW_NAME, at: 1 }, ...B), false);        // 形状合法但语义不符
  assert.equal(isOfficialGithubRegistration("somefork/" + PLUGIN, migration, ...B), false);                          // fork 永不官方
  assert.equal(isOfficialGithubRegistration(undefined, migration, ...B), false);
  assert.equal(isOfficialGithubRegistration(NEW_NAME, "broken", ...B), true);        // 支①不依赖迁移记录形状
});

test("a seeded migration record cannot make a fork registration eligible for the official mirror", async (t) => {
  // state.repoMigration 是本更新的门禁输入之一：fork 注册＋格式合法的迁移记录也不得解锁镜像
  //（证明 updater 真的把迁移记录传进统一判定，且判定按官方身份组合拒绝）。
  const f = fixture(t);
  const fork = "somefork/zcode-token-usage-statusbar";
  writeJson(f.knownFile, { version: 1, marketplaces: [{ id: MARKET, source: { source: "github", repo: fork, ref: "plugin-releases" } }] });
  f.setGithubMirrorRelease("1.2.0");
  f.apiLimited = true;
  f.marketError = "fixture marketplace offline";
  f.options = { ...f.options, probeRename: async () => null };
  f.updater = f.restart();
  writeJson(f.stateFile, { checkedAt: 1, lastAttempt: 1, repoMigration: { from: fork, to: REPOSITORY, at: 1 } });
  await f.updater.request({ action: "check" });
  assert.equal(f.updater.status().phase, "error");
  assert.doesNotMatch(f.updater.status().error, /镜像回退/);
  assert.equal(f.events.includes("mirror-api"), false);
  assertNoInstall(f);
});

test("an official registration keeps the mirror after a restart with a migration record (four-state: migrated)", async (t) => {
  const f = fixture(t);
  f.setGithubMirrorRelease("1.2.0");
  f.apiLimited = true;
  f.marketError = "fixture marketplace offline";
  writeJson(f.stateFile, { checkedAt: 1, lastAttempt: 1, repoMigration: { from: REPOSITORY, to: RENAMED, at: 1 } });
  f.updater = f.restart();
  await f.updater.request({ action: "check" });
  const status = f.updater.status();
  assert.equal(status.phase, "available", status.error);
  assert.equal(status.checkedVia, "release-mirror");
  assert.equal(readJson(f.stateFile).repoMigration.to, RENAMED);   // 镜像可用性回退不动迁移记录
});

test("a mirror without the pinned download version keeps the original download error", async (t) => {
  // 下载回退只准同版本：镜像缺选定版本的 manifest（404）时不装别的版本，
  // 镜像侧失败合并到原始下载错误之后，且不安装。
  const f = fixture(t);
  f.setRelease("1.1.0");
  f.setGithubMirrorRelease("1.1.0");
  f.mirrorManifestError = "Release 请求失败 (404)";   // 镜像缺 v1.1.0 的发布 manifest
  f.prepareError = "Release 请求超时";
  await f.updater.request({ action: "update" });
  assert.equal(f.updater.status().phase, "error");
  assert.match(f.updater.status().error, /Release 请求超时/);
  assert.match(f.updater.status().error, /GitCode 镜像重试也失败/);
  assertNoInstall(f);
  assertCleaned(f);
});

/* ---------- U2：镜像成功不得记成迁移成功；官方 ID 锚；owner 限定 ---------- */

test("mirror success during a rename retry neither writes nor clears the migration record", async (t) => {
  // U2 主缺陷复现：首次检查清单名不符 → 探测命中 → 按新名重查时 API 超时、清单失败、
  // 镜像成功——镜像结果证明不了新名，BASE 会把镜像行当迁移证据写入 repoMigration（粘滞）。
  const f = fixture(t);
  renamedFixtureTo(f, RENAMED);
  f.setGithubMirrorRelease("1.1.0");
  f.marketError = "fixture marketplace offline";
  let probes = 0;
  f.apiRoutes = { [REPOSITORY]: "ok", [RENAMED]: "timeout" };
  f.options = { ...f.options, fetchRelease: f.fetch,
    probeRename: async (repo) => { probes++; assert.equal(repo, REPOSITORY); return RENAMED; } };
  f.updater = f.restart();
  await f.updater.request({ action: "check" });
  const status = f.updater.status();
  assert.equal(status.phase, "error");   // 迁移未证实：如实报错，不静默降级到镜像
  assert.match(status.error, /仓库已改名为 ByteRax\/zcode-speed-bar，按新名重新检查仍失败/);
  assert.match(status.error, /Release 请求超时/);
  assert.equal(probes, 1);
  assert.equal(readJson(f.stateFile).repoMigration, null);
  assertNoInstall(f);
});

test("mirror success during a rename-back retry keeps the persisted migration record", async (t) => {
  // 对称缺陷：探测答「改回注册名」后重查失败、镜像成功——BASE 会据此清除迁移记录。
  // 记录有意粘滞（install-release.md §6），只有证实改回才清除；镜像成功不是证据。
  const f = fixture(t);
  f.setRelease("1.1.0");   // 仓库实际已在注册名上（改回后的世界）
  f.setGithubMirrorRelease("1.1.0");
  f.marketError = "fixture marketplace offline";
  let probes = 0;
  f.apiRoutes = { [FIRST_RENAME]: "ok", [REPOSITORY]: "timeout" };
  f.options = { ...f.options, fetchRelease: f.fetch,
    probeRename: async (repo) => { probes++; assert.equal(repo, FIRST_RENAME); return REPOSITORY; } };
  f.updater = f.restart();
  writeJson(f.stateFile, { checkedAt: 1, lastAttempt: 1, repoMigration: { from: REPOSITORY, to: FIRST_RENAME, at: 1 } });
  await f.updater.request({ action: "check" });
  assert.equal(f.updater.status().phase, "error");
  assert.match(f.updater.status().error, /仓库已改名为 ByteRax\/zcode-token-usage-statusbar，按新名重新检查仍失败/);
  assert.equal(probes, 1);
  assert.deepEqual(readJson(f.stateFile).repoMigration, { from: REPOSITORY, to: FIRST_RENAME, at: 1 });
});

test("a probe answer owned by another owner is not migration evidence", async (t) => {
  // 迁移豁免只服务「同 owner 改名」（install-release.md §6）：跨 owner 目标（仓库转移/抢注）
  // 不作迁移证据，保留原始错误，绝不按陌生名重查或落盘记录。
  const f = fixture(t);
  renamedFixtureTo(f, EVIL_REPO);
  let probes = 0;
  f.options = { ...f.options, fetchRelease: f.fetch,
    probeRename: async (repo) => { probes++; assert.equal(repo, REPOSITORY); return EVIL_REPO; } };
  f.updater = f.restart();
  await f.updater.request({ action: "check" });
  const status = f.updater.status();
  assert.equal(status.phase, "error");
  assert.match(status.error, /资产来源或大小无效/);
  assert.doesNotMatch(status.error, /仓库已改名为/);
  assert.equal(probes, 1);
  assert.equal(readJson(f.stateFile).repoMigration, null);
  assertNoInstall(f);
});

test("defaultLookupFullName enforces the official repository ID and never downgrades to the web leg on conflict", async (t) => {
  // 官方名探测的 ID 锚（U2）：API 给出形状合法但 ID 不符的仓库（旧名被抢注/易主）时抛带 .code
  // 的明确冲突；probeRepositoryRename 不得降级到网页 HEAD（HEAD 给不出 ID，会绕过锚）。
  const headCalls = { n: 0 };
  t.mock.method(https, "request", () => { headCalls.n++; throw new Error("web leg forbidden"); });
  const { EventEmitter } = require("events");
  const serve = (t2, body) => {
    t2.mock.method(https, "get", (url, options, callback) => {
      const response = new EventEmitter();
      response.statusCode = 200; response.headers = {}; response.resume = () => { };
      const request = new EventEmitter();
      request.setTimeout = () => { };
      queueMicrotask(() => {
        callback(response);
        response.complete = true;   // fetchBytes 的 end 处理器核对 complete 标志
        response.emit("data", Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)));
        response.emit("end");
      });
      return request;
    });
  };
  await t.test("wrong ID with a well-formed row is a coded conflict, no web leg", async (st) => {
    serve(st, { id: 9999999, name: "zcode-speed-bar", full_name: RENAMED, owner: { login: "ByteRax" } });
    await assert.rejects(defaultLookupFullName(REPOSITORY), (error) =>
      error.code === "GITHUB_UPSTREAM_REPOSITORY_ID_CONFLICT" && /ID 与官方上游不符/.test(error.message));
    assert.equal(await probeRepositoryRename(REPOSITORY), null);
    assert.equal(headCalls.n, 0);   // 冲突是定论：不降级到 HEAD
  });
  await t.test("the true official ID is accepted and the served full_name wins", async (st) => {
    serve(st, { id: OFFICIAL_ID, name: "zcode-speed-bar", full_name: RENAMED, owner: { login: "ByteRax" } });
    assert.equal(await defaultLookupFullName(REPOSITORY), RENAMED);
    assert.equal(await probeRepositoryRename(REPOSITORY), RENAMED);
  });
  await t.test("the unchanged repository answers with its own name: no rename", async (st) => {
    serve(st, { id: OFFICIAL_ID, name: PLUGIN, full_name: REPOSITORY, owner: { login: "ByteRax" } });
    assert.equal(await probeRepositoryRename(REPOSITORY), null);
  });
  await t.test("non-official repositories keep the shape-only rule (fork renames still probe)", async (st) => {
    serve(st, { id: 424242, name: "renamed-fork", full_name: "somefork/renamed-fork", owner: { login: "somefork" } });
    assert.equal(await defaultLookupFullName("somefork/zcode-token-usage-statusbar"), "somefork/renamed-fork");
  });
});

/* ---------- U3：双源分歧分类、重查上限、请求数、退避边界 ---------- */

test("a stale catalog success masks the API rename signal and never probes (old catalog keeps working)", async (t) => {
  // API 已按新名规范化（来源异常）但旧清单暂时成功：清单行自洽可装（GitHub 下载重定向跟随），
  // 检查不失败也就不探测——渠道清单纠正（E 步改写）后自愈。钉住这条不花额外请求的路径。
  const f = fixture(t);
  const oldCatalog = clone(f.catalog);   // setRelease 的注册名清单
  renamedFixtureTo(f, RENAMED);
  f.catalog = oldCatalog;
  let probes = 0;
  f.options = { ...f.options, probeRename: async () => { probes++; return RENAMED; } };
  f.updater = f.restart();
  await f.updater.request({ action: "check" });
  const status = f.updater.status();
  assert.equal(status.phase, "available", status.error);
  assert.equal(status.checkedVia, "release-catalog");
  assert.equal(status.latestVersion, "1.1.0");
  assert.equal(probes, 0);
  assert.equal(f.events.includes("mirror-api"), false);
  assertNoInstall(f);
});

test("a network-class API error with a catalog-layer rename mismatch still classifies as rename and migrates", async (t) => {
  // catalogFallback 拼接「API 超时；渠道清单回退也失败: 清单下载源与注册仓库或版本不一致」：
  // 改名信号在第二层，分类必须扫整条组合文案——探测命中并迁移，而不是当纯网络失败吞掉。
  const f = fixture(t);
  renamedFixtureTo(f, RENAMED);
  let probes = 0;
  f.apiRoutes = { [REPOSITORY]: "timeout", [RENAMED]: "ok" };
  f.options = { ...f.options, fetchRelease: f.fetch,
    probeRename: async (repo) => { probes++; assert.equal(repo, REPOSITORY); return RENAMED; } };
  f.updater = f.restart();
  await f.updater.request({ action: "check" });
  const status = f.updater.status();
  assert.equal(status.phase, "available", status.error);
  assert.equal(status.checkedVia, "release-api");
  assert.equal(probes, 1);
  assert.deepEqual({ from: readJson(f.stateFile).repoMigration.from, to: readJson(f.stateFile).repoMigration.to },
    { from: REPOSITORY, to: RENAMED });
});

test("a rename retry rechecks at most once", async (t) => {
  // 探测命中后的一次重查仍报来源不符（仓库又改名了，API 行与清单都指向新新名）：
  // 不再二次探测，包装错误如实上报，迁移记录不落盘——下轮检查从注册名重新判定。
  const f = fixture(t);
  renamedFixtureTo(f, RENAMED);
  let probes = 0;
  const renamedRows = clone(f.rows);   // 注册名应答：RENAMED 的 URL（首次失配）
  const twiceRenamed = clone(f.rows);  // RENAMED 名应答：已再次改到 EVIL 名（重查仍失配）
  for (const row of twiceRenamed) for (const asset of row.assets)
    asset.browser_download_url = asset.browser_download_url.replace(`/${RENAMED}/`, `/${EVIL_REPO}/`);
  f.options = { ...f.options, probeRename: async () => { probes++; return RENAMED; },
    fetchRelease: async (url) => {
      f.events.push("fetch");
      const api = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases\?/.exec(String(url));
      assert.ok(api, "unexpected fetch: " + url);
      if (api[1] === RENAMED) return Buffer.from(JSON.stringify(twiceRenamed));
      assert.equal(api[1], REPOSITORY);
      return Buffer.from(JSON.stringify(renamedRows));
    } };
  f.catalog.plugins[0].source.url = f.catalog.plugins[0].source.url.replace(`/${RENAMED}/`, `/${EVIL_REPO}/`);   // 清单兜底同样失配
  f.updater = f.restart();
  await f.updater.request({ action: "check" });
  assert.equal(f.updater.status().phase, "error");
  assert.match(f.updater.status().error, /仓库已改名为 ByteRax\/zcode-speed-bar，按新名重新检查仍失败：.*资产来源或大小无效/);
  assert.equal(probes, 1);
  assert.equal(readJson(f.stateFile).repoMigration, null);
  assertNoInstall(f);
});

test("healthy and migrated checks keep the BASE request count (one API page, zero probes)", async (t) => {
  const f = fixture(t);
  await f.updater.request({ action: "check" });
  assert.equal(f.updater.status().phase, "available");
  assert.equal(f.events.filter((e) => e === "fetch").length, 1);
  assertNoInstall(f);

  const g = fixture(t);
  renamedFixtureTo(g, RENAMED);
  let probes = 0;
  g.apiRoutes = { [REPOSITORY]: "ok", [RENAMED]: "ok" };
  g.options = { ...g.options, fetchRelease: g.fetch,
    probeRename: async () => { probes++; return RENAMED; } };
  g.updater = g.restart();
  await g.updater.request({ action: "check" });          // 首轮：迁移建立（1 页 API＋1 次探测）
  assert.equal(readJson(g.stateFile).repoMigration.to, RENAMED);
  const fetches = g.events.filter((e) => e === "fetch").length;
  g.updater = g.restart();                                // 迁移后重启：直接按新名查，零探测
  await g.updater.request({ action: "check" });
  assert.equal(g.updater.status().phase, "available");
  assert.equal(g.events.filter((e) => e === "fetch").length - fetches, 1);
  assert.equal(probes, 1);
});

test("a rejected old-name package does not poison the version: retry after correction, GitCode still installs it", async (t) => {
  // U3 拒绝语义的边界：旧包 manifest 仍写旧名时拒绝当新包安装；失败按可清口径落盘，
  // 远端纠正后同一版本可重试装上；GitCode 渠道对同号旧名包照常可装。
  const f = fixture(t);
  renamedFixtureTo(f, RENAMED);
  f.manifest.repository = REPOSITORY;   // 改名前构建的包
  let probes = 0;
  f.apiRoutes = { [REPOSITORY]: "ok", [RENAMED]: "ok" };
  f.options = { ...f.options, fetchRelease: f.fetch,
    probeRename: async () => { probes++; return RENAMED; } };
  f.updater = f.restart();
  await f.updater.request({ action: "update" });
  assert.equal(f.updater.status().phase, "error");
  assert.match(f.updater.status().error, /manifest 与正式版本、来源或资源不一致/);
  assertNoInstall(f); assertCleaned(f);
  const saved = readJson(f.stateFile);
  assert.deepEqual({ version: saved.lastFailure.version, channel: saved.lastFailure.channel }, { version: "1.1.0", channel: "release" });
  assert.equal(typeof saved.lastAttempt, "number");
  // 远端纠正（重新构建烙新名的包，sha 不变）后重试：不进永久退避，同一版本装上并清账
  f.manifest.repository = RENAMED;
  f.clock += INTERVAL_MS + 1000;
  await f.updater.tick();
  assert.equal(f.updater.status().phase, "updated", f.updater.status().error);
  assert.equal(f.syncs.length, 1);
  assert.equal(readJson(f.stateFile).lastFailure, null);
  assert.equal(probes, 1);   // 迁移记录已生效：重试不再探测

  const g = fixture(t, {}, "gitcode");
  g.setGitcodeRelease("1.1.0");   // 镜像渠道的包就是旧名 manifest（打包时的上游名）
  await g.updater.request({ action: "update" });
  assert.equal(g.updater.status().phase, "updated", g.updater.status().error);
  assert.equal(g.syncs.length, 1);
});

test("non-network HTTP statuses never reach the mirror; rate limits and timeouts do", async (t) => {
  for (const [status, mirrorExpected] of [[404, false], [304, false], [429, true], [403, true]]) {
    await t.test(`status ${status}`, async (st) => {
      const f = fixture(st);
      f.setGithubMirrorRelease("1.1.0");
      f.apiStatus = status;
      f.marketError = "fixture marketplace offline";
      f.options = { ...f.options, probeRename: async () => null };
      f.updater = f.restart();
      await f.updater.request({ action: "check" });
      const reached = f.events.includes("mirror-api");
      assert.equal(reached, mirrorExpected, `status ${status}: mirror ${mirrorExpected ? "required" : "forbidden"}`);
      if (!mirrorExpected) {
        assert.equal(f.updater.status().phase, "error");
        assert.match(f.updater.status().error, new RegExp(`请求失败 \\(${status}\\)`));
      } else {
        assert.equal(f.updater.status().phase, "available", f.updater.status().error);
      }
      assertNoInstall(f);
    });
  }
});

/* ---------- DELTA：安装前后两次校验 ---------- */

test("a catalog that moved ahead of the checked release cancels the intent and fully reselects once", async (t) => {
  // 检查选定 A → 安装前刷新清单已是 B：宿主按缓存清单只会装 B（未经本轮校验）。
  // 取消旧意图、按刷新后的清单完整重选一轮，装的是重新下载并校验过的 B。
  const f = fixture(t);
  f.setRelease("1.1.0");
  writeJson(f.catalogFile, f.catalog);
  let markets = 0;
  f.afterMarket = () => {
    markets++;
    if (markets > 1) return;   // 重选后的第二次刷新：清单仍是 B
    const bytes = Buffer.from("brand new archive");
    const manifest = { schemaVersion: 1, repository: REPOSITORY, version: "1.2.0", tag: "v1.2.0",
      pluginId: PLUGIN_ID, asset: { name: `${PLUGIN}-v1.2.0.zip`, size: bytes.length, sha256: cryptoHash(bytes) } };
    f.setRelease("1.2.0", bytes, manifest);   // 刷新后的清单与 Release 行都指向 B
    f.release = githubReleaseFromCatalog(f.catalog, REPOSITORY);   // 重选后按清单行期望
    writeJson(f.catalogFile, f.catalog);
  };
  await f.updater.request({ action: "update" });
  const status = f.updater.status();
  assert.equal(status.phase, "updated", status.error);
  assert.equal(status.latestVersion, "1.2.0");
  assert.equal(f.calls.filter((args) => args[0] === "install").length, 1);
  assert.equal(f.syncs.length, 1);
  assert.equal(readJson(f.recordFile).plugins[0].version, "1.2.0");
  assert.equal(readJson(f.stateFile).pendingRelease, null);
  assertCleaned(f);   // 旧意图的下载字节随重选清理，重选后的下载随收尾清理
});

test("a reselection that still disagrees stops without installing", async (t) => {
  // 重选一轮后清单又变了（或与重选结果仍不一致）：停，绝不安装未核验的版本。
  const f = fixture(t);
  f.setRelease("1.1.0");
  writeJson(f.catalogFile, f.catalog);
  let markets = 0;
  f.afterMarket = () => {
    markets++;
    f.setRelease(markets === 1 ? "1.2.0" : "1.3.0", Buffer.from("archive for " + markets));
    f.release = githubReleaseFromCatalog(f.catalog, REPOSITORY);
    writeJson(f.catalogFile, f.catalog);
  };
  await f.updater.request({ action: "update" });
  const status = f.updater.status();
  assert.equal(status.phase, "error");
  assert.match(status.error, /重选一轮后仍是 v1\.3\.0/);
  assert.equal(f.calls.filter((args) => args[0] === "install").length, 0);
  assert.equal(f.syncs.length, 0);
  assert.equal(readJson(f.recordFile).plugins[0].version, "1.0.0");
  assertCleaned(f);
});

test("a same-version digest disagreement between the catalog and the download blocks the install", async (t) => {
  // 同号异摘要（I16 坏包形态）：API 选定行无摘要锚、清单有真摘要、下载到的是异内容 manifest——
  // 安装前拦截，不切镜像、不启动安装器、版本不前进。
  const f = fixture(t);
  f.setRelease("1.1.0");
  writeJson(f.catalogFile, f.catalog);
  f.manifest = { ...clone(f.manifest), asset: { ...clone(f.manifest).asset, sha256: "e".repeat(64) } };
  await f.updater.request({ action: "update" });
  const status = f.updater.status();
  assert.equal(status.phase, "error");
  assert.match(status.error, /摘要不一致（同版本不同内容）/);
  assert.equal(f.calls.filter((args) => args[0] === "install").length, 0);
  assert.equal(f.syncs.length, 0);
  assert.equal(readJson(f.recordFile).plugins[0].version, "1.0.0");
  assertCleaned(f);
});

test("the mirror conversion carries the catalog sha256 anchor and blocks a mismatched mirror payload", async (t) => {
  // 清单回退行（锚 H）下载失败转镜像：锚必须跟到落盘——镜像同版本字节摘要 E ≠ H 时，
  // 下载后立即拦截（发布链双渠道同产物同 sha256，锚不符即镜像内容有异）。
  const f = fixture(t);
  f.setRelease("1.1.0", Buffer.from("github archive"));           // 清单行锚 H
  f.release = githubReleaseFromCatalog(f.catalog, REPOSITORY);    // 检查走清单兜底（API 限流）
  const mirrorBytes = Buffer.from("tampered mirror payload");     // 镜像同版本异内容
  f.setGithubMirrorRelease("1.1.0", mirrorBytes);
  f.mirrorRelease = { ...f.mirrorRelease, catalogSha256: f.release.catalogSha256 };   // 转换行带上锚
  f.apiLimited = true;
  writeJson(f.catalogFile, f.catalog);
  f.prepareError = "Release 请求超时";
  f.onGitHubPrepareFail = () => { };
  await f.updater.request({ action: "update" });
  const status = f.updater.status();
  assert.equal(status.phase, "error");
  assert.match(status.error, /发布 manifest 与渠道清单的 SHA256 不一致/);
  assert.equal(f.calls.filter((args) => args[0] === "install").length, 0);
  assert.equal(f.syncs.length, 0);
  assert.deepEqual(readJson(f.catalogFile), f.catalog);   // 清单未被镜像补丁触碰
  assertCleaned(f);
});

test("an anchored mirror intent installs, persists the anchor and recovers across restarts", async (t) => {
  // 正向：镜像行带锚安装成功，意图与提交复核都按锚校验；带锚意图跨重启恢复；
  // 篡改payload 使其与锚不符时保持 pending，重启绝不静默同步。
  const f = fixture(t);
  f.setRelease("1.1.0", Buffer.from("github archive"));
  f.release = githubReleaseFromCatalog(f.catalog, REPOSITORY);
  f.setGithubMirrorRelease("1.1.0", f.bytes);   // 镜像同产物同字节
  f.mirrorRelease = { ...f.mirrorRelease, catalogSha256: f.release.catalogSha256 };
  f.apiLimited = true;
  writeJson(f.catalogFile, f.catalog);
  f.prepareError = "Release 请求超时";
  f.onGitHubPrepareFail = () => { f.release = f.mirrorRelease; f.manifest = f.mirrorManifest; };
  await f.updater.request({ action: "update" });
  const status = f.updater.status();
  assert.equal(status.phase, "updated", status.error);
  assert.equal(status.checkedVia, "release-mirror");
  assert.equal(f.syncs.length, 1);
  assert.equal(readJson(f.recordFile).plugins[0].source.url, f.mirrorRelease.archive.browser_download_url);
  assert.deepEqual(readJson(f.catalogFile), f.catalog);

  // 带锚镜像意图跨重启恢复（覆盖恢复测试）
  const g = fixture(t);
  g.setRelease("1.1.0", Buffer.from("github archive"));
  g.release = githubReleaseFromCatalog(g.catalog, REPOSITORY);
  g.setGithubMirrorRelease("1.1.0", g.bytes);
  g.mirrorRelease = { ...g.mirrorRelease, catalogSha256: g.release.catalogSha256 };
  g.release = g.mirrorRelease; g.manifest = g.mirrorManifest;
  g.seedPending(g.intent());
  const rec = readJson(g.recordFile);
  rec.plugins[0].source = { source: "url", type: "zip", url: g.mirrorRelease.archive.browser_download_url,
    sha256: g.mirrorManifest.asset.sha256, path: "plugins/" + PLUGIN, stripRoot: false };
  writeJson(g.recordFile, rec);
  const restored = g.restart(); await restored.tick();
  assert.equal(restored.status().phase, "updated", restored.status().error);
  assert.equal(g.syncs.length, 1);
  assert.equal(readJson(g.stateFile).pendingRelease, null);

  // payload 与锚不符：保持 pending，离线重启两次都不动
  const bad = fixture(t);
  bad.setRelease("1.1.0", Buffer.from("github archive"));
  bad.release = githubReleaseFromCatalog(bad.catalog, REPOSITORY);
  bad.setGithubMirrorRelease("1.1.0", Buffer.from("tampered"));
  bad.mirrorRelease = { ...bad.mirrorRelease, catalogSha256: bad.release.catalogSha256 };
  bad.release = bad.mirrorRelease;
  bad.manifest = clone(bad.mirrorManifest);
  const tamperedIntent = bad.intent();
  tamperedIntent.manifest.asset.sha256 = "e".repeat(64);
  bad.seedPending(tamperedIntent);
  const rec2 = readJson(bad.recordFile);
  rec2.plugins[0].source = { source: "url", type: "zip", url: bad.mirrorRelease.archive.browser_download_url,
    sha256: "e".repeat(64), path: "plugins/" + PLUGIN, stripRoot: false };
  writeJson(bad.recordFile, rec2);
  bad.offline = true;
  for (let i = 0; i < 2; i++) {
    const blocked = bad.restart(); await blocked.tick();
    assert.equal(blocked.status().phase, "error");
    assert.equal(blocked.status().pendingSync, true);
    assert.match(blocked.status().error, /SHA256 不一致/);
    assert.deepEqual(readJson(bad.stateFile).pendingRelease, tamperedIntent);
    assert.equal(bad.syncs.length, 0);
  }
});

/* ---------- DELTA：其余注入场景与跨版本序列化契约 ---------- */

test("a project-scope duplicate record never satisfies the user-scope update chain", async (t) => {
  const f = fixture(t);
  f.projectScopeRow = { id: PLUGIN_ID, version: "9.9.9", scope: "project", enabled: true, installPath: "/elsewhere" };
  await f.updater.request({ action: "check" });
  assert.equal(f.updater.status().phase, "available");
  assert.equal(f.updater.status().currentVersion, "1.0.0");   // 版本取自 user 记录，不是 project 行
  await f.updater.request({ action: "update" });
  assert.equal(f.updater.status().phase, "updated", f.updater.status().error);
  assert.equal(f.syncs.length, 1);
  assert.equal(readJson(f.recordFile).plugins[0].version, "1.1.0");
});

test("a corrupted state file rebuilds defaults and keeps updating", async (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.stateFile, "{broken json");
  await f.updater.request({ action: "update" });
  assert.equal(f.updater.status().phase, "updated", f.updater.status().error);
  const saved = readJson(f.stateFile);   // 已被合法状态覆盖
  assert.equal(saved.pendingSync, false);
  assert.equal(saved.repoMigration, null);
});

test("an unwritable state file aborts before any installer launch", async (t) => {
  const f = fixture(t);
  fs.rmSync(f.stateFile, { force: true });
  fs.mkdirSync(f.stateFile);   // 占位成目录：任何落盘都失败
  t.after(() => fs.rmSync(f.stateFile, { force: true, recursive: true }));
  await f.updater.request({ action: "update" });
  const status = f.updater.status();
  assert.equal(status.phase, "error");
  assertNoInstall(f);
  assert.equal(f.events.includes("fetch"), false);   // 在检查落盘处即停，不进入下载/安装
  assert.equal(readJson(f.recordFile).plugins[0].version, "1.0.0");
});

test("state files written by v1.5.15/v1.5.44 keep working: exact key set, anchorless intents recover", async (t) => {
  // 序列化契约（A04）：旧版写入的九键状态、无 catalogSha256 的 github API 行意图与
  // gitcode 清单行意图，升级后必须原样可读、可恢复；未知新键必须被忽略而不是崩溃。
  const f = fixture(t);
  fs.mkdirSync(path.join(f.record.installPath, ".zcode-plugin"), { recursive: true });
  writeJson(path.join(f.record.installPath, ".zcode-plugin", "plugin.json"), { name: PLUGIN, version: "1.1.0" });
  f.record.version = "1.1.0"; f.record.enabled = true;
  f.record.source = clone(f.catalog.plugins[0].source); f.writeRecord();
  const legacyState = { checkedAt: 1, lastAttempt: 1, pendingSync: true, pendingVersion: "1.0.0", pendingPid: 0,
    pendingRelease: f.intent(), lastFailure: null, lastError: null, repoMigration: null };
  writeJson(f.stateFile, { ...clone(legacyState), aFutureKey: { ignored: true } });
  const restored = f.restart(); await restored.tick();
  assert.equal(restored.status().phase, "updated", restored.status().error);
  assert.equal(f.syncs.length, 1);

  const g = fixture(t, {}, "gitcode");
  g.setGitcodeRelease("1.1.0");
  const legacyGitcodeRow = gitcodeReleaseFromCatalog(g.catalog, GITCODE_REPOSITORY);
  delete legacyGitcodeRow.catalogSha256;   // v1.5.44 的 gitcodeReleaseFromCatalog 不带摘要锚
  g.release = legacyGitcodeRow;
  g.seedPending({ release: legacyGitcodeRow, manifest: clone(g.manifest), channel: g.channel() });
  const restoredGitcode = g.restart(); await restoredGitcode.tick();
  assert.equal(restoredGitcode.status().phase, "updated", restoredGitcode.status().error);
  assert.equal(g.syncs.length, 1);
});

test("save() persists exactly the cross-version key contract", async (t) => {
  const f = fixture(t);
  renamedFixtureTo(f, RENAMED);
  f.apiRoutes = { [REPOSITORY]: "ok", [RENAMED]: "ok" };
  f.options = { ...f.options, fetchRelease: f.fetch, probeRename: async () => RENAMED };
  f.updater = f.restart();
  await f.updater.request({ action: "update" });
  assert.equal(f.updater.status().phase, "updated", f.updater.status().error);
  const saved = readJson(f.stateFile);
  assert.deepEqual(Object.keys(saved).sort(),
    ["checkedAt", "lastAttempt", "lastError", "lastFailure", "pendingPid", "pendingRelease", "pendingSync", "pendingVersion", "repoMigration"]);
  assert.deepEqual(Object.keys(saved.repoMigration).sort(), ["at", "from", "to"]);
  assert.equal(saved.repoMigration.from, REPOSITORY);
  assert.equal(saved.repoMigration.to, RENAMED);
});

test("MAX_JSON is untouched by the ID anchor work", () => {
  assert.equal(MAX_JSON, 256 * 1024);
  assert.equal(GITHUB_UPSTREAM_REPOSITORY_ID, OFFICIAL_ID);
  assert.equal(GITHUB_UPSTREAM_REPOSITORY, "ByteRax/zcode-token-usage-statusbar");   // A 阶段值冻结
});
