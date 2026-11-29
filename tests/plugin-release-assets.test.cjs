"use strict";
/* Release 恰含四份资产（插件 ZIP、release-manifest.json、两份油猴脚本，specs/mobile-userscript-build.md）：
 * 更新器按精确文件名挑选 ZIP 与清单，多出的资产不参与匹配；缺 ZIP 或缺清单照旧拒绝。
 * 全部走 plugin-release.cjs 的真实校验与下载函数，网络层用替身，不做源码字符串匹配。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { checkRelease, validateRelease, downloadRelease, gitcodeReleaseFromCatalog, PLUGIN_ID } = require("../plugin-release.cjs");

const REPOSITORY = "ByteRax/zcode-token-usage-statusbar";
const MIRROR = "tanranran/zcode-token-usage-statusbar";
const USERSCRIPTS = ["zusage-mobile.user.js", "zusage-mobile.debug.user.js"];
const compareVersions = (a, b) => {
  const [x, y] = [a, b].map((value) => value.split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};
function release(version, repository = REPOSITORY, host = "github.com") {
  const base = `https://${host}/${repository}/releases/download/v${version}/`;
  const asset = (name, size) => ({ name, state: "uploaded", size, browser_download_url: base + name });
  return { tag_name: "v" + version, draft: false, prerelease: false,
    assets: [asset(`zcode-token-usage-statusbar-v${version}.zip`, 3), asset("release-manifest.json", 512),
      ...USERSCRIPTS.map((name) => asset(name, 1024))] };
}
function manifestFor(selected, bytes) {
  return { schemaVersion: 1, repository: selected.repository, version: selected.version, tag: selected.tag,
    pluginId: PLUGIN_ID, asset: { name: selected.archive.name, size: bytes.length,
      sha256: crypto.createHash("sha256").update(bytes).digest("hex") } };
}
/* 只应答清单与 ZIP 两个地址：任何别的请求（包括油猴脚本资产）都让用例失败。 */
function packageFor(selected, bytes = Buffer.from("zip")) {
  const manifest = manifestFor(selected, bytes), requested = [];
  const fetch = async (url) => {
    requested.push(url);
    if (url === selected.manifest.browser_download_url) return Buffer.from(JSON.stringify(manifest));
    if (url === selected.archive.browser_download_url) return bytes;
    throw new Error("unexpected request: " + url);
  };
  return { manifest, requested, fetch };
}
function fakeUnpack() {
  const calls = [];
  const runUnpack = async (command, args) => {
    calls.push(args);
    const output = args[args.indexOf("--output") + 1];
    return { ok: true, version: args[args.indexOf("--version") + 1], marketplaceRoot: output,
      pluginRoot: path.join(output, "plugins", "zcode-token-usage-statusbar") };
  };
  return { calls, runUnpack };
}

test("four-asset release validates and picks only the plugin zip and manifest by exact name", () => {
  const row = release("1.4.0");
  assert.deepEqual(row.assets.map((asset) => asset.name).sort(),
    ["release-manifest.json", "zcode-token-usage-statusbar-v1.4.0.zip", ...USERSCRIPTS].sort());
  const selected = validateRelease(row, REPOSITORY);
  assert.ok(selected, "四份资产的 Release 必须被接受");
  assert.equal(selected.archive.name, "zcode-token-usage-statusbar-v1.4.0.zip");
  assert.equal(selected.manifest.name, "release-manifest.json");
  assert.equal(selected.manifest, row.assets[1]);
  assert.deepEqual([selected.flavor, selected.version, selected.tag, selected.repository], ["github", "1.4.0", "v1.4.0", REPOSITORY]);
});

test("extra assets never take part in zip or manifest matching, even with hostile metadata", () => {
  const row = release("1.4.0");
  // 多出的资产带着本会让校验抛错的元数据（未上传完、大小为 0、来源在别的主机）：它们不参与校验
  for (const asset of row.assets.slice(2)) Object.assign(asset, { state: "starter", size: 0, browser_download_url: "https://evil.example/" + asset.name });
  row.assets.push(
    { name: "zcode-token-usage-statusbar-v1.4.0.zip.bak", state: "uploaded", size: 1, browser_download_url: "https://evil.example/a" },
    { name: "release-manifest.json.bak", state: "uploaded", size: 1, browser_download_url: "https://evil.example/b" },
    { name: "zcode-token-usage-statusbar-v1.4.0.zip.sig", state: "uploaded", size: 1, browser_download_url: "https://evil.example/c" });
  const selected = validateRelease(row, REPOSITORY);
  assert.ok(selected, "相似名字的资产不得挤占精确匹配");
  assert.equal(selected.archive.browser_download_url, `https://github.com/${REPOSITORY}/releases/download/v1.4.0/zcode-token-usage-statusbar-v1.4.0.zip`);
  assert.equal(selected.manifest.browser_download_url, `https://github.com/${REPOSITORY}/releases/download/v1.4.0/release-manifest.json`);
});

test("missing zip or missing manifest is still rejected with both userscripts present", () => {
  for (const missing of ["zcode-token-usage-statusbar-v1.4.0.zip", "release-manifest.json"]) {
    const row = release("1.4.0");
    row.assets = row.assets.filter((asset) => asset.name !== missing);
    assert.deepEqual(row.assets.map((asset) => asset.name).sort(), [...USERSCRIPTS, missing === "release-manifest.json"
      ? "zcode-token-usage-statusbar-v1.4.0.zip" : "release-manifest.json"].sort());
    assert.equal(validateRelease(row, REPOSITORY), null, `缺 ${missing} 必须拒绝`);
  }
});

test("duplicate userscripts are ignored but a duplicate zip or manifest is rejected", () => {
  const row = release("1.4.0");
  row.assets.push({ ...row.assets[2] });
  assert.ok(validateRelease(row, REPOSITORY));
  for (const index of [0, 1]) {
    const duplicated = release("1.4.0");
    duplicated.assets.push({ ...duplicated.assets[index] });
    assert.equal(validateRelease(duplicated, REPOSITORY), null, `${duplicated.assets[index].name} 重复必须拒绝`);
  }
});

test("checkRelease skips an incomplete newer release and keeps the complete older one", async () => {
  const incomplete = release("1.5.0");
  incomplete.assets = incomplete.assets.filter((asset) => asset.name !== "release-manifest.json");
  const complete = release("1.4.0");
  const fetch = async (url) => {
    assert.equal(url, `https://api.github.com/repos/${REPOSITORY}/releases?per_page=100&page=1`);
    return Buffer.from(JSON.stringify([incomplete, complete]));
  };
  const selected = await checkRelease(REPOSITORY, compareVersions, fetch);
  assert.equal(selected.version, "1.4.0");
  await assert.rejects(checkRelease(REPOSITORY, compareVersions, async () => Buffer.from(JSON.stringify([incomplete]))), /尚无带完整发布包的正式 Release/);
});

test("download fetches only the manifest and zip of a four-asset release and hands just those to the unpacker", async () => {
  const selected = validateRelease(release("1.4.0"), REPOSITORY);
  const pkg = packageFor(selected), unpack = fakeUnpack();
  const result = await downloadRelease(selected, "python3", pkg.fetch, unpack.runUnpack);
  try {
    assert.deepEqual(pkg.requested, [selected.manifest.browser_download_url, selected.archive.browser_download_url]);
    assert.deepEqual(result.manifest, pkg.manifest);
    assert.equal(unpack.calls.length, 1);
    const args = unpack.calls[0];
    assert.equal(args[args.indexOf("--repository") + 1], REPOSITORY);
    assert.equal(args[args.indexOf("--version") + 1], "1.4.0");
    const directory = path.dirname(args[args.indexOf("--archive") + 1]);
    // 下载目录里只有清单与 ZIP（替身解包器不建目录）：两份油猴脚本从不被下载
    assert.deepEqual(fs.readdirSync(directory).sort(), ["release-manifest.json", "zcode-token-usage-statusbar-v1.4.0.zip"]);
  } finally { result.cleanup(); }
  assert.equal(fs.existsSync(result.marketplaceRoot), false, "cleanup 移除下载目录");
  // 字节不符照旧失败：四资产不放松 SHA256 校验（换成同样长度的假字节，让失败落在哈希而不是大小上）
  const declared = packageFor(selected);
  const swapped = async (url) => url === selected.archive.browser_download_url ? Buffer.from("bad") : declared.fetch(url);
  await assert.rejects(downloadRelease(selected, "python3", swapped, unpack.runUnpack), /SHA256/);
});

test("gitcode catalog release whose mirror carries the same four assets downloads only its zip and manifest", async () => {
  const tag = "v1.4.0", archive = "zcode-token-usage-statusbar-v1.4.0.zip", sha256 = "a".repeat(64);
  const catalog = { name: "zusage-marketplace", plugins: [{ name: "zcode-token-usage-statusbar", version: "1.4.0", source: {
    source: "url", type: "zip", url: `https://gitcode.com/${MIRROR}/releases/download/${tag}/${archive}`, sha256,
    path: "plugins/zcode-token-usage-statusbar", stripRoot: false } }] };
  const selected = gitcodeReleaseFromCatalog(catalog, MIRROR);
  assert.equal(selected.flavor, "gitcode");
  const bytes = Buffer.from("zip"), pkg = packageFor(selected, bytes), unpack = fakeUnpack();
  pkg.manifest.repository = REPOSITORY;   // 镜像的 manifest 记的是打包时的上游仓库
  const result = await downloadRelease(selected, "python3", pkg.fetch, unpack.runUnpack);
  try {
    assert.deepEqual(pkg.requested, [selected.manifest.browser_download_url, selected.archive.browser_download_url]);
    assert.ok(pkg.requested.every((url) => url.startsWith(`https://gitcode.com/${MIRROR}/releases/download/${tag}/`)));
    const args = unpack.calls[0];
    assert.equal(args[args.indexOf("--repository") + 1], REPOSITORY);
  } finally { result.cleanup(); }
});
