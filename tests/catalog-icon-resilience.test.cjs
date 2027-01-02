"use strict";
/* CDN 失效与双渠道图标（RaxBox 改名 R2/A07，prepare/SURFACES §4-S05）：
 * marketplace.json 的 plugins[0].icon 是 jsDelivr 展示地址（docs/maintaining.md「改名清单」§4：
 * CDN 缓存过期后可能 404，只影响图标外观）。本文件钉住消费端的既有韧性——icon 不参与渠道清单、
 * 发布 manifest 与安装下载的任何校验路径：icon 缺失、死链、不可达都不得影响清单被接受与安装链路。
 * 生成端透传（icon 从 marketplace.json 拷入渠道清单）由 tests/test_plugin_contract.py 的
 * test_release_catalog_preserves_marketplace_localization 钉，这里不重复。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { githubReleaseFromCatalog, validateManifest, downloadRelease, PLUGIN_ID } = require("../plugin-release.cjs");
const crypto = require("crypto");
const path = require("path");

const REPO = "ByteRax/zcode-token-usage-statusbar";
const VERSION = "1.5.6";
const SHA = "b".repeat(64);
const DEAD_ICON = "https://cdn.jsdelivr.net/gh/ByteRax/zcode-token-usage-statusbar@main/docs/promo/icon.webp"; // A 阶段真实地址；改名后若 CDN 失效即成死链
const catalogWith = (icon) => {
  const entry = { name: "zcode-token-usage-statusbar", version: VERSION,
    source: { source: "url", type: "zip",
      url: `https://github.com/${REPO}/releases/download/v${VERSION}/zcode-token-usage-statusbar-v${VERSION}.zip`,
      sha256: SHA, path: "plugins/zcode-token-usage-statusbar", stripRoot: false } };
  if (icon !== undefined) entry.icon = icon;
  return { name: "zusage-marketplace", plugins: [entry] };
};

test("channel catalog without any icon key is accepted (icon is display-only)", () => {
  const selected = githubReleaseFromCatalog(catalogWith(undefined), REPO);
  assert.equal(selected.version, VERSION);
  assert.equal(selected.flavor, "github");
});

test("channel catalog with unreachable icon URL (CDN 404) is accepted unchanged", () => {
  for (const icon of [DEAD_ICON, "https://cdn.invalid.example/no-such-icon.webp", ""]) {
    const selected = githubReleaseFromCatalog(catalogWith(icon), REPO);
    assert.equal(selected.version, VERSION, `icon=${icon} 不得影响清单接受`);
  }
});

test("release manifest validation never reads the icon field", () => {
  const selected = githubReleaseFromCatalog(catalogWith(DEAD_ICON), REPO);
  const manifest = { schemaVersion: 1, repository: REPO, version: VERSION, tag: selected.tag,
    pluginId: PLUGIN_ID, asset: { name: selected.archive.name, size: 603706, sha256: SHA } };
  assert.doesNotThrow(() => validateManifest(manifest, selected), "无 icon 的 manifest 必须照常通过");
  assert.doesNotThrow(() => validateManifest({ ...manifest, icon: DEAD_ICON }, selected), "icon 死链的 manifest 必须照常通过");
});

test("install flow (downloadRelease) never requests the icon URL", async () => {
  const selected = githubReleaseFromCatalog(catalogWith(DEAD_ICON), REPO);
  const bytes = Buffer.from("zip");
  const manifest = { schemaVersion: 1, repository: REPO, version: VERSION, tag: selected.tag,
    pluginId: PLUGIN_ID, asset: { name: selected.archive.name, size: bytes.length,
      sha256: crypto.createHash("sha256").update(bytes).digest("hex") } };
  const requested = [];
  const fetch = async (url) => {
    requested.push(String(url));
    if (url === selected.manifest.browser_download_url) return Buffer.from(JSON.stringify(manifest));
    if (url === selected.archive.browser_download_url) return bytes;
    throw new Error("unexpected fetch: " + url);
  };
  const runUnpack = (python, args) => {
    const out = args[args.indexOf("--output") + 1];
    return { ok: true, version: VERSION, marketplaceRoot: out, pluginRoot: path.join(out, "plugins", "zcode-token-usage-statusbar") };
  };
  const result = await downloadRelease(selected, "python3", fetch, runUnpack);
  assert.ok(result);
  assert.deepEqual(requested.sort(), [selected.archive.browser_download_url, selected.manifest.browser_download_url].sort(),
    "安装链只请求 manifest 与 ZIP：icon URL 不可达也不得阻断安装");
});
