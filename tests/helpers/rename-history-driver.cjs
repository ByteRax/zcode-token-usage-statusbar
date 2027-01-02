"use strict";
/* A02 历史版本客户端驱动夹具（RaxBox 改名 R2 · 角色 A02）。
 *
 * 加载各 tag 的「真实历史模块字节」（由 git show <tag>:<file> 提取，清单见
 * RUN/agents/a02-historical/INDEX.json），在依赖注入沙箱里驱动每个历史版本自己的
 * plugin-updater/plugin-release/plugin-storage，模拟「仓库已改名
 * ByteRax/zcode-token-usage-statusbar → ByteRax/RaxBox」场景。
 * 红线：禁止用新版 updater 替代旧客户端——每个 tag 只 require 自己目录下的历史模块。
 *
 * 注入面与 tests/plugin-release-updater.test.cjs 的 fixture 同款（fetchRelease /
 * prepareRelease / cli / acquireLock / sync / notify / probeRename / channel /
 * readReleaseCatalog），全部走临时 HOME 与临时 ZCODE_STORAGE_DIR，绝不触碰真实 ~/.zcode。
 *
 * 历史模块字节默认由本仓库 `git show <tag>:<file>` 现场提取（tag 对象就在仓库里，测试自包含、
 * CI 与任何 clone 都能跑），逐文件核对下方 HISTORY_BLOBS 的 blob SHA——有人移动了 tag 或改写
 * 历史会立刻报错而不是悄悄测到别的字节。ZUSAGE_RENAME_HISTORY_ROOT 可指向已提取的目录覆盖
 * （如 RUN 证据目录）；git 不可用或 clone 不含这些 tag（浅克隆）时 historyAvailable() 返回
 * false，调用方 skip 并点名缺哪个 tag。 */
const { execFileSync } = require("child_process");

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const OLD_REPO = "ByteRax/zcode-token-usage-statusbar";
const NEW_REPO = "ByteRax/RaxBox";
const GITCODE_REPO = "tanranran/zcode-token-usage-statusbar";   // GitCode 镜像固定名（NOTES_GITCODE_MIRROR）
const PLUGIN = "zcode-token-usage-statusbar";
const MARKET = "zusage-marketplace";
const PLUGIN_ID = PLUGIN + "@" + MARKET;
const HISTORY_TAGS = ["v1.4.0", "v1.4.5", "v1.5.14", "v1.5.15", "v1.5.44"];
const HISTORY_FILES = ["plugin-updater.cjs", "plugin-release.cjs", "plugin-storage.cjs"];
/* 各 tag 历史模块的 git blob SHA（来源 RUN/agents/a02-historical/INDEX.json，2027-01-01 用
 * git rev-parse --verify <tag>:<file> 逐一核对）。缺项表示该 tag 没有这个文件。 */
const HISTORY_BLOBS = Object.freeze({
  "v1.4.0": { "plugin-updater.cjs": "ad9768e2c64e6a6e51ad346f2834f5d473c80ce5", "plugin-release.cjs": "39bb03ce1e60d93f185f318fe8d171b27c1a104d", "plugin-storage.cjs": "7b1070ae854d83be5b2fd6f5d9ebd62b56523f19" },
  "v1.4.5": { "plugin-updater.cjs": "2781539b99b3919949a7395e797339ae74841435", "plugin-release.cjs": "39bb03ce1e60d93f185f318fe8d171b27c1a104d", "plugin-storage.cjs": "7b1070ae854d83be5b2fd6f5d9ebd62b56523f19" },
  "v1.5.14": { "plugin-updater.cjs": "31c812a5f731a628baa71aab8f503710be9bf3cf", "plugin-release.cjs": "c3fcf620f2378a0bec8321e1cbffec3f9c9ba90a", "plugin-storage.cjs": "7b1070ae854d83be5b2fd6f5d9ebd62b56523f19" },
  "v1.5.15": { "plugin-updater.cjs": "e44d92132b3b0944782070bcd71c1bcd3efd81b3", "plugin-release.cjs": "0d8e39a9b58b6d24cdd4bc72e464401c264c8d08", "plugin-storage.cjs": "7b1070ae854d83be5b2fd6f5d9ebd62b56523f19" },
  "v1.5.44": { "plugin-updater.cjs": "e6df9d62207795171d520f75132a851ec26246cf", "plugin-release.cjs": "cffc1bf9062b20a52313e4ce0c2a1983f925fe97", "plugin-storage.cjs": "7b1070ae854d83be5b2fd6f5d9ebd62b56523f19" },
});
const REPO_ROOT = path.resolve(__dirname, "..", "..");

const clone = (value) => JSON.parse(JSON.stringify(value));
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

/* 提取缓存：同一进程内每个 tag 只提取一次；提取目录进程退出后由系统清理 tmp。 */
const extracted = new Map();
function gitShow(tag, file) {
  return execFileSync("git", ["-C", REPO_ROOT, "show", tag + ":" + file], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 8 * 1024 * 1024 });
}
function gitBlob(tag, file) {
  return execFileSync("git", ["-C", REPO_ROOT, "rev-parse", "--verify", "--quiet", tag + ":" + file], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
}
function extractHistory(tag) {
  if (extracted.has(tag)) return extracted.get(tag);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-rename-history-src-" + tag + "-"));
  extracted.set(tag, dir);   // 先登记再提取：中途抛错也由 exit 清理
  const expected = HISTORY_BLOBS[tag] || {};
  for (const file of HISTORY_FILES) {
    const want = expected[file];
    if (!want) continue;
    const blob = gitBlob(tag, file);
    if (blob !== want) throw new Error("历史模块 " + tag + ":" + file + " 的 blob 是 " + (blob || "(不存在)") + "，与事实锁记录的 " + want + " 不符（tag 被移动或历史被改写？）");
    fs.writeFileSync(path.join(dir, file), gitShow(tag, file));
  }
  return dir;
}
/* 进程退出时清掉提取目录（历史模块 require 后已驻内存，文件句柄不再需要）。 */
process.on("exit", () => {
  for (const dir of extracted.values()) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { } }
});
function historyRoot(tag) {
  return process.env.ZUSAGE_RENAME_HISTORY_ROOT
    ? path.join(process.env.ZUSAGE_RENAME_HISTORY_ROOT, tag)
    : extractHistory(tag);
}
function historyAvailable(tag) {
  tag = tag || "v1.5.44";
  if (process.env.ZUSAGE_RENAME_HISTORY_ROOT) return fs.existsSync(path.join(historyRoot(tag), "plugin-updater.cjs"));
  try { gitBlob(tag, "plugin-updater.cjs"); return true; }
  catch (e) { return false; }   // 无 git 或 clone 不含该 tag（浅克隆）
}
/* 加载某 tag 的真实历史 updater 模块。相对 require（./plugin-release.cjs、
 * ./plugin-storage.cjs）解析到同目录历史字节，与主仓库当前源码完全无关。 */
function loadHistory(tag) {
  const dir = historyRoot(tag);
  const file = path.join(dir, "plugin-updater.cjs");
  if (!fs.existsSync(file)) throw new Error("历史夹具缺失：" + file);
  return { dir, history: require(file) };
}

/* 构建一个可驱动的历史客户端沙箱。参数：
 *   t        node:test 上下文（注册清理）；测试外传 null 时自行清理
 *   tag      "v1.4.0" | "v1.4.5" | "v1.5.14" | "v1.5.15" | "v1.5.44"
 *   version  已安装版本（写入 installed_plugins.json，默认 "1.5.44"）
 *   variant  "github"（注册 GitHub Release 渠道）| "gitcode"（注册 GitCode 镜像渠道）
 * 场景开关（改名模拟核心，均可运行中改写）：
 *   f.apiRepos        假 GitHub API 应答的仓库名集合；改名后 GitHub 对旧名 30x，响应体
 *                     按当前名规范化——默认同时收录旧名与新名，资产行 URL 一律新名。
 *   f.apiMode         "renamed"（正常应答、资产 URL 新名）| "ok-old"（资产 URL 仍旧名，
 *                     模拟未改名基线）| "timeout" | "403" | "offline"
 *   f.newVersion      新版（B）版本号；资产行/清单按它发布
 *   f.newManifestRepo 新包 release-manifest.json 的 repository（发布交界场景可设旧名）
 *   f.catalog         渠道清单 entry {version, repoName}（宿主缓存清单的 source.url 指向名）
 *   f.catalogAfterRefresh  marketplace update 后清单变为（null=不变）
 *   f.mirrorVersion   官方 GitCode 镜像提供的版本（v1.5.44 第三跳；null=镜像缺包）
 *   f.probe           "new"（探测返回新名）| "null"（无证据）| "throw" | "old"（探测返回旧名=改回）
 *   f.downloadMode    "ok" | "fail-network"（下载 GitHub 资产报网络错误，半通场景）
 * 记录面：
 *   f.requests        请求顺序（URL 明文，不含凭据）
 *   f.probes          probeRename 调用参数
 *   f.states          notify 快照
 *   f.calls / f.events / f.installs / f.syncs / f.prepared
 */
function createFixture({ t = null, tag, version = "1.5.44", variant = "github", settings = {} }) {
  if (!HISTORY_TAGS.includes(tag)) throw new Error("未知历史 tag：" + tag);
  const { dir: tagDir, history } = loadHistory(tag);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-rename-history-"));
  const cleanup = () => fs.rmSync(base, { recursive: true, force: true });
  if (t && typeof t.after === "function") t.after(cleanup);
  const home = path.join(base, "home"), runtime = path.join(base, "runtime");
  const storage = path.join(base, "storage");
  const inventory = path.join(storage, "cli", "plugins");
  const marketRoot = path.join(inventory, "marketplaces", MARKET);
  for (const folder of [runtime, marketRoot]) fs.mkdirSync(folder, { recursive: true });
  const configFile = path.join(runtime, "config.json");
  const stateFile = path.join(runtime, "plugin-update.json");
  const recordFile = path.join(inventory, "installed_plugins.json");
  const knownFile = path.join(inventory, "known_marketplaces.json");
  const catalogFile = path.join(marketRoot, "marketplace.json");
  writeJson(configFile, { python_path: "python3", lang: "en", ...settings });

  const regSource = variant === "gitcode"
    ? { source: "git", url: "https://gitcode.com/" + GITCODE_REPO + ".git", ref: "plugin-releases-gitcode" }
    : { source: "github", repo: OLD_REPO, ref: "plugin-releases" };
  const installPath = path.join(base, "installed", PLUGIN);
  fs.mkdirSync(installPath, { recursive: true });
  const record = { id: PLUGIN_ID, version, scope: "user", enabled: true, installPath,
    source: clone(regSource) };

  const f = { tag, tagDir, base, home, runtime, storage, inventory, configFile, stateFile,
    recordFile, knownFile, catalogFile, catalog: null, record, variant, cleanup,
    requests: [], probes: [], events: [], calls: [], installs: [], syncs: [], prepared: [], states: [],
    apiRepos: new Set([OLD_REPO, NEW_REPO]), apiMode: "renamed",
    newVersion: "1.6.0", newManifestRepo: NEW_REPO,
    catalog: { version: version, repoName: OLD_REPO },
    catalogAfterRefresh: null, mirrorVersion: "1.6.0", mirrorMode: "ok", probe: "new", downloadMode: "ok",
    cleanupCount: 0, offline: false };
  f.historyDir = tagDir;

  f.writeKnown = () => writeJson(knownFile, { version: 1, marketplaces: [{ id: MARKET, source: clone(regSource) }] });
  f.writeRecord = () => writeJson(recordFile, { version: 1, plugins: [record] });
  f.writeCatalog = (entry) => {
    const { version: v, repoName } = entry || f.catalog;
    // 清单 sha256 必须与对应资产行的 manifest.asset.sha256 一致（真实发布链同一产物），
    // 否则 v1.5.14+ 的 catalogSha256 交叉校验会把夹具失真误报成客户端行为。
    const manifestSha = repoName === OLD_REPO
      ? f.oldReleaseRow(v).manifest.asset.sha256
      : f.newReleaseRow().manifest.asset.sha256;
    f.catalogRow = { name: PLUGIN, version: v, source: { source: "url", type: "zip",
      url: "https://github.com/" + repoName + "/releases/download/v" + v + "/" + PLUGIN + "-v" + v + ".zip",
      sha256: manifestSha,
      path: "plugins/" + PLUGIN, stripRoot: false } };
    f.catalogDoc = { name: MARKET, plugins: [clone(f.catalogRow)] };
    writeJson(catalogFile, f.catalogDoc);
  };
  f.state = () => { try { return readJson(stateFile); } catch (e) { return null; } };

  /* 新版（改名后）Release：API 响应体按当前名规范化——资产 URL 默认新名；
   * f.assetRepo 可覆盖（反向改名=GitHub 已改回旧名，响应体按旧名规范化）。 */
  f.newReleaseRow = () => {
    const v = f.newVersion;
    const assetRepo = f.assetRepo || NEW_REPO;
    const base = "https://github.com/" + assetRepo + "/releases/download/v" + v + "/";
    const manifest = { schemaVersion: 1, repository: f.newManifestRepo, version: v, tag: "v" + v,
      pluginId: PLUGIN_ID, asset: { name: PLUGIN + "-v" + v + ".zip", size: 1024,
        sha256: crypto.createHash("sha256").update("package-" + v + "-" + f.newManifestRepo).digest("hex") } };
    return { manifest, bytes: Buffer.from("package " + v),
      row: { tag_name: "v" + v, draft: false, prerelease: false, assets: [
        { name: PLUGIN + "-v" + v + ".zip", state: "uploaded", size: 1024, browser_download_url: base + PLUGIN + "-v" + v + ".zip" },
        { name: "release-manifest.json", state: "uploaded", size: Buffer.byteLength(JSON.stringify(manifest)),
          browser_download_url: base + "release-manifest.json" }] } };
  };
  /* 旧名基线行（未改名对照 / v1.5.45 A 版按旧名发布的交界场景）。 */
  f.oldReleaseRow = (oldVersion) => {
    const v = oldVersion || f.catalog.version;
    const base = "https://github.com/" + OLD_REPO + "/releases/download/v" + v + "/";
    const manifest = { schemaVersion: 1, repository: OLD_REPO, version: v, tag: "v" + v,
      pluginId: PLUGIN_ID, asset: { name: PLUGIN + "-v" + v + ".zip", size: 512,
        sha256: crypto.createHash("sha256").update("package-" + v + "-old").digest("hex") } };
    return { manifest, bytes: Buffer.from("package old " + v),
      row: { tag_name: "v" + v, draft: false, prerelease: false, assets: [
        { name: PLUGIN + "-v" + v + ".zip", state: "uploaded", size: 512, browser_download_url: base + PLUGIN + "-v" + v + ".zip" },
        { name: "release-manifest.json", state: "uploaded", size: Buffer.byteLength(JSON.stringify(manifest)),
          browser_download_url: base + "release-manifest.json" }] } };
  };
  /* 官方 GitCode 镜像行（v1.5.44 三跳；与 checkGitcodeMirrorRelease 的消费形状同构）。 */
  f.mirrorDoc = () => {
    if (!f.mirrorVersion) return [];
    const v = f.mirrorVersion;
    return [{ tag_name: "v" + v, draft: false, prerelease: false,
      created_at: "2027-01-01T00:00:00Z" }];
  };
  f.mirrorManifest = () => {
    const v = f.mirrorVersion;
    const base = "https://gitcode.com/" + GITCODE_REPO + "/releases/download/v" + v + "/";
    const manifest = { schemaVersion: 1, repository: f.newManifestRepo, version: v, tag: "v" + v,
      pluginId: PLUGIN_ID, asset: { name: PLUGIN + "-v" + v + ".zip", size: 2048,
        sha256: crypto.createHash("sha256").update("mirror-" + v + "-" + f.newManifestRepo).digest("hex") } };
    return { manifest, bytes: Buffer.from("mirror package " + v),
      manifestUrl: base + "release-manifest.json",
      archiveUrl: base + PLUGIN + "-v" + v + ".zip" };
  };

  /* 网络层：模拟 GitHub API（旧名 30x 后响应体新名）、GitHub 资产下载、GitCode API/下载。 */
  f.fetch = async (url, limit) => {
    f.requests.push(url);
    if (f.offline) throw new Error("fixture offline");
    if (url.startsWith("https://api.github.com/repos/")) {
      const m = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases\?/.exec(url);
      const repo = m && decodeURIComponent(m[1]);
      if (!repo || !f.apiRepos.has(repo)) throw new Error("404 not found: " + url);
      if (f.apiMode === "timeout") throw new Error("请求超时 (ETIMEDOUT)");
      if (f.apiMode === "403") throw new Error("Release 请求失败 (403)");
      if (f.apiMode === "offline") throw new Error("getaddrinfo ENOTFOUND api.github.com");
      if (f.apiMode === "ok-old") return Buffer.from(JSON.stringify([f.oldReleaseRow().row]));
      return Buffer.from(JSON.stringify([f.newReleaseRow().row]));   // "renamed"：资产 URL 新名
    }
    if (url.startsWith("https://github.com/") && url.endsWith("/release-manifest.json")) {
      // 发布交界的两个真包：新名构建（manifest 新名）或旧名构建（manifest 旧名）。
      const assetRepo = f.assetRepo || NEW_REPO;
      if (url.includes("/" + assetRepo + "/")) return Buffer.from(JSON.stringify(f.newReleaseRow().manifest));
      return Buffer.from(JSON.stringify(f.oldReleaseRow().manifest));
    }
    if (url.startsWith("https://github.com/") && url.endsWith(".zip")) {
      const assetRepo = f.assetRepo || NEW_REPO;
      if (f.downloadMode === "fail-network" && url.includes("/" + assetRepo + "/"))
        throw new Error("socket disconnected before secure TLS connection");
      if (url.includes("/" + assetRepo + "/")) return f.newReleaseRow().bytes;
      return f.oldReleaseRow().bytes;
    }
    if (url.startsWith("https://api.gitcode.com/")) {
      f.events.push("mirror-api");
      if (f.mirrorMode === "fail") throw new Error("GitCode 镜像请求失败");
      return Buffer.from(JSON.stringify(f.mirrorDoc()));
    }
    if (url.startsWith("https://gitcode.com/") && url.endsWith("release-manifest.json"))
      return Buffer.from(JSON.stringify(f.mirrorManifest().manifest));
    if (url.startsWith("https://gitcode.com/") && url.endsWith(".zip"))
      return f.mirrorManifest().bytes;
    throw new Error("unexpected fetch: " + url);
  };

  /* 改名探测桩：真实 probeRepositoryRename 走 api.github.com 30x / 网页 HEAD；这里按
   * f.probe 直接给出结论并记录调用，隔离网络。f.afterProbe 在探测应答前调用，
   * 用于模拟「探测期间网络态恶化」（U07：探测命中后二次 API 超时）。 */
  f.options_probeRename = async (repository) => {
    f.probes.push(repository);
    if (typeof f.afterProbe === "function") { const hook = f.afterProbe; f.afterProbe = null; hook(); }
    if (f.probe === "new") return NEW_REPO;
    if (f.probe === "old") return OLD_REPO;
    if (f.probe === "throw") throw new Error("probe failed");
    return null;
  };

  f.channelDoc = () => ({ kind: "release",
    flavor: variant === "gitcode" ? "gitcode" : "github",
    repository: variant === "gitcode" ? GITCODE_REPO : OLD_REPO,
    marketplace: { id: MARKET, source: clone(regSource) } });

  const cli = async (args, onSpawn) => {
    f.calls.push([...args]);
    f.events.push(args[0] === "marketplace" ? "marketplace" : args[0]);
    if (args[0] === "list") {
      // v1.4.x 直接消费对象形态；v1.5.14+ 的 listOverview 两种形态都收。
      return { installed: [{ id: PLUGIN_ID, version: f.record.version, enabled: f.record.enabled !== false,
        scope: "user", diagnostics: [] }], available: [], diagnostics: [] };
    }
    if (args[0] === "marketplace") {
      if (f.catalogAfterRefresh) f.catalog = clone(f.catalogAfterRefresh);   // 宿主刷新把清单跟上/跟不上
      f.writeCatalog();
      return { diagnostics: [] };
    }
    // install：模拟宿主 plugins install——按 pendingRelease 意图提交新版安装记录与清单缓存。
    f.installs.push([...args]);
    const intent = f.state();
    if (!intent || intent.pendingSync !== true) throw new Error("fixture: install 前没有待同步意图");
    const pending = intent.pendingRelease;
    const release = pending && pending.release;
    const newVersion = release && release.version;
    if (!newVersion) throw new Error("fixture: 意图缺 release");
    f.record.version = newVersion;
    f.record.source = { source: "url", type: "zip",
      url: release.mirror === true || release.flavor === "gitcode"
        ? "https://gitcode.com/" + GITCODE_REPO + "/releases/download/v" + newVersion + "/" + PLUGIN + "-v" + newVersion + ".zip"
        : "https://github.com/" + release.repository + "/releases/download/v" + newVersion + "/" + PLUGIN + "-v" + newVersion + ".zip",
      sha256: (pending.manifest && pending.manifest.asset && pending.manifest.asset.sha256) || "0".repeat(64),
      path: "plugins/" + PLUGIN, stripRoot: false };
    f.writeRecord();
    f.writeCatalog({ version: newVersion, repoName: release.repository });
    return { ok: true, diagnostics: [] };
  };

  const prepareRelease = async (release, onProgress) => {
    f.events.push("prepare:" + release.version + (release.mirror === true ? ":mirror" : ""));
    let manifest, bytes;
    if (release.mirror === true) { const m = f.mirrorManifest(); manifest = m.manifest; bytes = m.bytes; }
    else if (release.repository === NEW_REPO) { const r = f.newReleaseRow(); manifest = r.manifest; bytes = r.bytes; }
    else { const r = f.oldReleaseRow(release.version); manifest = r.manifest; bytes = r.bytes; }
    if (f.downloadMode === "fail-network" && release.mirror !== true)
      throw new Error("socket disconnected before secure TLS connection");
    const directory = fs.mkdtempSync(path.join(base, "prepared-"));
    fs.writeFileSync(path.join(directory, "downloaded-manifest.json"), JSON.stringify(manifest));
    f.prepared.push(directory);
    return { directory, release, manifest: clone(manifest), bytes, cleanup: () => {
      f.cleanupCount++; fs.rmSync(directory, { recursive: true, force: true }); } };
  };

  f.options = { home, runtime, env: { ZCODE_STORAGE_DIR: storage }, resourcesPath: base,
    executable: process.execPath,
    now: () => f.clock, fetchRelease: f.fetch, prepareRelease, cli,
    probeRename: f.options_probeRename, channel: f.channelDoc,
    readReleaseCatalog: () => { try { return readJson(catalogFile); } catch (e) { return null; } },
    acquireLock: async () => () => {},
    sync: async (root) => { f.events.push("sync"); f.syncs.push(root);
      return { changed: [], preserved: [], restartRecorded: true }; },
    notify: (state) => f.states.push(clone(state)) };
  f.clock = 1000000000;
  f.writeKnown(); f.writeRecord(); f.writeCatalog();
  /* 用历史模块自己的 createUpdater 装载客户端——绝不混入主仓库当前源码。 */
  f.restart = () => history.createUpdater(f.options);
  f.updater = f.restart();
  return f;
}

module.exports = { OLD_REPO, NEW_REPO, GITCODE_REPO, PLUGIN, MARKET, PLUGIN_ID, HISTORY_TAGS,
  historyRoot, historyAvailable, loadHistory, createFixture, clone, readJson, writeJson };
