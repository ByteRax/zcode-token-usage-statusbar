const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const url = require("url");

/* 画廊契约 fixture（tests/fixtures/pet-gallery/）一致性测试。零联网：全部断言基于入库的
 * 小体积文本 fixture（来源与指纹见同目录 MANIFEST.json；HTML 原文不入库，摘要见
 * pages-summary.md）。上游素材（图集二进制）绝不入库。 */

const FIX = path.join(__dirname, "fixtures", "pet-gallery");
const SHA_RE = /^[0-9a-f]{64}$/;
const HEX40_RE = /^[0-9a-f]{40}$/;

function sha256Of(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(FIX, name), "utf8"));
}

/* ---------- 1. fixture 完整性：MANIFEST 逐文件核对 sha256/bytes，且无未登记文件 ---------- */

test("MANIFEST covers every fixture file with matching sha256 and bytes", () => {
  const manifest = readJson("MANIFEST.json");
  assert.equal(HEX40_RE.test(manifest.pinnedCommits["legeling/awesome-codex-pet"]), true, "acp 钉 40 位提交");
  assert.equal(HEX40_RE.test(manifest.pinnedCommits["openai/skills"]), true, "openai/skills 钉 40 位提交");
  const listed = new Map(manifest.files.map((f) => [f.name, f]));
  const actual = fs.readdirSync(FIX).filter((n) => n !== "MANIFEST.json");
  for (const name of actual) {
    const entry = listed.get(name);
    assert.ok(entry, `未登记的 fixture 文件：${name}（更新 MANIFEST.json 后再入库）`);
    assert.equal(sha256Of(path.join(FIX, name)), entry.sha256, `sha256 漂移：${name}（来源变化须重抓并更新记录）`);
    assert.equal(fs.statSync(path.join(FIX, name)).size, entry.bytes, `字节数漂移：${name}`);
  }
  assert.deepEqual([...listed.keys()].sort(), actual.sort(), "MANIFEST 登记条目与目录实况一致（无多余登记）");
});

/* ---------- 2. 上游命令生成器（install-command.mjs，blob f98bce4c 钉定）行为 ---------- */

test("install-command.mjs: slug grammar, ref=main, --raw-base full sha", async () => {
  const mod = await import(url.pathToFileURL(path.join(FIX, "install-command.mjs")).href);
  assert.equal(typeof mod.npmInstallCommand, "function");
  assert.equal(
    mod.npmInstallCommand("firefly--lingxiaotian"),
    "npx --yes @legeling/codex-pet install firefly--lingxiaotian",
    "ref=main 不带 --raw-base 后缀"
  );
  const sha = "f391d5a4b9f2217bdeaeee1b6e7b42b1e6c55007";
  assert.equal(
    mod.npmInstallCommand("agamemnon--kazecreator", sha),
    `npx --yes @legeling/codex-pet install agamemnon--kazecreator --raw-base https://raw.githubusercontent.com/legeling/awesome-codex-pet/${sha}`,
    "ref=40 位 SHA 生成 --raw-base 钉定 URL"
  );
  assert.doesNotThrow(() => mod.npmInstallCommand("<pet-slug--author-slug>"), "占位符是合法模板值");
  assert.doesNotThrow(() => mod.npmInstallCommand("a-b--c-d"), "pet/author 段内允许单连字符");
  assert.throws(() => mod.npmInstallCommand("Firefly--lingxiaotian"), /Invalid pet id/, "大写被上游语法拒绝");
  assert.throws(() => mod.npmInstallCommand("a--b--c"), /Invalid pet id/, "author 段不允许 --");
  assert.throws(() => mod.npmInstallCommand("firefly"), /Invalid pet id/, "缺 author 段拒绝");
  assert.throws(() => mod.npmInstallCommand("firefly--lingxiaotian", ".."), /Invalid install ref/, "ref 禁 ..");
  assert.throws(() => mod.npmInstallCommand("firefly--lingxiaotian", "ma in"), /Invalid install ref/, "ref 字符白名单");
});

/* ---------- 3. 上游远端安装器（install-pet-remote.mjs）文本锚点（不 import、不执行） ---------- */

test("install-pet-remote.mjs keeps its verification chain anchors", () => {
  const src = fs.readFileSync(path.join(FIX, "install-pet-remote.mjs"), "utf8");
  assert.ok(src.includes("must use HTTPS"), "rawBase 强制 HTTPS");
  assert.ok(src.includes("Invalid install manifest schema"), "schemaVersion!==1 拒绝");
  assert.ok(src.includes("size does not match the install manifest"), "字节数对账");
  assert.ok(src.includes("failed SHA-256 verification"), "pet.json 与图集双 SHA-256 校验");
  assert.ok(src.includes("pet.json id does not match the requested pet id"), "id 与请求对账");
  assert.ok(src.includes("spritesheetPath must be spritesheet.webp"), "spritesheetPath 白名单");
  assert.ok(src.includes("spriteVersionNumber: record.spriteVersionNumber ?? 1") || src.includes("?? 1"), "缺版本按 V1 兜底");
});

/* ---------- 4. install-manifest 摘录：schema、字段集、尺寸二分 ---------- */

const MANIFEST_RECORD_KEYS = ["name", "localizedNames", "spriteVersionNumber", "petJsonSha256", "petJsonBytes", "spritesheetSha256", "spritesheetBytes", "spritesheetWidth", "spritesheetHeight"];
const MANIFEST_RECORD_REQUIRED = MANIFEST_RECORD_KEYS.filter((k) => k !== "localizedNames");

test("install-manifest excerpt: schemaVersion 1, verbatim records, size dichotomy", () => {
  const excerpt = readJson("install-manifest.excerpt.json");
  const meta = excerpt._excerptMeta;
  assert.equal(excerpt.schemaVersion, 1);
  assert.equal(meta.repository, "legeling/awesome-codex-pet");
  assert.equal(meta.ref, "main", "上游 manifest.ref 是分支名——钉 commit 是本项目增强，不是上游行为");
  assert.equal(meta.totalEntries, 388);
  assert.equal(meta.counts.v1, 142);
  assert.equal(meta.counts.v2, 246);
  assert.equal(SHA_RE.test(meta.fullSha256), true);
  assert.equal(meta.fullBytes, 173683, "全量 index 体积记录（预算按 ≥256KiB 设定）");
  assert.deepEqual(new Set(meta.topLevelKeys), new Set(["schemaVersion", "repository", "ref", "pets"]));

  const ids = Object.keys(excerpt.pets);
  assert.equal(ids.length, 12, "摘录恰好 12 条");
  for (const id of ids) {
    const rec = excerpt.pets[id];
    assert.ok(id.includes("--"), `id 形态 <pet-slug>--<author-slug>：${id}`);
    for (const key of Object.keys(rec)) assert.ok(MANIFEST_RECORD_KEYS.includes(key), `未知记录字段 ${key}（@${id}）`);
    for (const key of MANIFEST_RECORD_REQUIRED) assert.ok(key in rec, `缺必填字段 ${key}（@${id}）`);
    assert.ok(SHA_RE.test(rec.petJsonSha256) && SHA_RE.test(rec.spritesheetSha256), `sha256 形态（@${id}）`);
    assert.ok(Number.isInteger(rec.petJsonBytes) && rec.petJsonBytes > 0, `petJsonBytes 正整数（@${id}）`);
    assert.ok(Number.isInteger(rec.spritesheetBytes) && rec.spritesheetBytes > 0, `spritesheetBytes 正整数（@${id}）`);
    const v = rec.spriteVersionNumber;
    assert.ok(v === 1 || v === 2, `spriteVersionNumber ∈ {1,2}（@${id}）`);
    assert.equal(rec.spritesheetWidth, 1536, `宽度恒 1536（@${id}）`);
    assert.equal(rec.spritesheetHeight, v === 1 ? 1872 : 2288, `尺寸二分（@${id}）`);
    // 上游记录没有 author/license 字段：署名只能从 id 后缀与站点页面取（合同 §8）
    assert.ok(!("author" in rec) && !("license" in rec), `记录不含 author/license（@${id}）`);
  }
  // V1/V2 与有/无 localizedNames 各半
  const v1 = ids.filter((id) => excerpt.pets[id].spriteVersionNumber === 1);
  const v2 = ids.filter((id) => excerpt.pets[id].spriteVersionNumber === 2);
  assert.equal(v1.length, 6);
  assert.equal(v2.length, 6);
  assert.ok(ids.includes("firefly--lingxiaotian") && ids.includes("agamemnon--kazecreator"), "含两个存档 pet.json 对应的样本");
  assert.equal(ids.filter((id) => "localizedNames" in excerpt.pets[id]).length, 6);
});

/* ---------- 5. pet.json 四样本：两种 provider × 两种版本形态 ---------- */

test("pet.json samples: acp V1/V2 and petdex curated-V2/community-V1 shapes (synthetic samples, upstream text not committed)", () => {
  /* 2026-12-02 许可收口：上游 manifest 是 CC BY-NC 4.0 素材描述 / 许可证未标注，不入库；这里只钉「字段集合与版本字段的有无」这一事实形态 */
  const v1 = readJson("petjson-v1-acp-sample.json");
  assert.deepEqual(Object.keys(v1).sort(), ["description", "displayName", "id", "spritesheetPath"], "acp V1 manifest 无版本字段");
  assert.equal(v1.id, "sample-v1--someone");
  assert.equal(v1.spritesheetPath, "spritesheet.webp");

  const v2 = readJson("petjson-v2-acp-sample.json");
  assert.deepEqual(Object.keys(v2).sort(), ["description", "displayName", "id", "spriteVersionNumber", "spritesheetPath"]);
  assert.equal(v2.spriteVersionNumber, 2, "acp V2 必带 spriteVersionNumber:2");
  assert.equal(v2.id, "sample-v2--someone");
  assert.equal(v2.spritesheetPath, "spritesheet.webp");

  const curated = readJson("petjson-petdex-v2-sample.json");
  assert.equal(curated.spriteVersionNumber, 2, "petdex curated V2 带版本字段");
  assert.equal(curated.id, "sample-curated", "petdex id 是裸 slug（目录名不作身份，合同 §8 以 id 核对）");
  assert.equal(curated.spritesheetPath, "spritesheet.webp");

  const community = readJson("petjson-petdex-v1-sample.json");
  assert.ok(!("spriteVersionNumber" in community), "petdex community 形态缺版本 → V1（legacy_v2 归一化仅限显式本地修复）");
  assert.equal(community.id, "sample-community");
  assert.equal(community.spritesheetPath, "spritesheet.webp");

  // 四个样本在 MANIFEST 里必须登记为合成（本仓库自写）
  const manifest = readJson("MANIFEST.json");
  for (const name of ["petjson-v1-acp-sample.json", "petjson-v2-acp-sample.json", "petjson-petdex-v2-sample.json", "petjson-petdex-v1-sample.json"]) {
    assert.equal(manifest.files.find((f) => f.name === name).origin, "synthetic", `${name} 不得是上游原文`);
  }
});

/* ---------- 6. petdex 安装脚本：双路由配对（文本扫描，不执行） ---------- */

function scanPetdexAssets(text) {
  const urls = [...new Set(text.match(/https:\/\/assets\.petdex\.dev\/[^\s'"]+/g) || [])];
  return urls.map((u) => {
    const withoutBase = u.slice("https://assets.petdex.dev/".length);
    const dir = withoutBase.slice(0, withoutBase.lastIndexOf("/"));
    return { url: u, dir, file: withoutBase.slice(withoutBase.lastIndexOf("/") + 1) };
  });
}

test("petdex scripts: exactly one json+sprite pair per script, same dir, paired -v2 suffix", () => {
  /* 合成脚本（上游脚本许可证未标注，不入库）：只保留「一 json 一 webp、同目录、-v2 后缀成对、带 Referer 来源」这一结构事实 */
  const cases = [
    { file: "petdex-install-sample-curated.txt", dir: "curated/sample-curated", json: "petjson-v2.json", sprite: "sprite-v2.webp" },
    { file: "petdex-install-sample-community.txt", dir: "pets/sample-community-0123456789ab", json: "petjson.json", sprite: "sprite.webp" },
  ];
  for (const c of cases) {
    const text = fs.readFileSync(path.join(FIX, c.file), "utf8");
    const assets = scanPetdexAssets(text);
    assert.equal(assets.length, 2, `${c.file} 恰好一对资源`);
    const jsonAsset = assets.find((a) => /^petjson.*\.json$/.test(a.file));
    const spriteAsset = assets.find((a) => /^sprite.*\.webp$/.test(a.file));
    assert.ok(jsonAsset && spriteAsset, `${c.file} 一 json 一 webp`);
    assert.equal(jsonAsset.dir, spriteAsset.dir, `${c.file} 配对按目录前缀（落盘名与远端名不同名）`);
    assert.equal(jsonAsset.dir, c.dir);
    assert.equal(jsonAsset.file, c.json);
    assert.equal(spriteAsset.file, c.sprite);
    const v2 = jsonAsset.file.startsWith("petjson-v2");
    assert.equal(spriteAsset.file.startsWith("sprite-v2"), v2, `${c.file} 后缀成对（-v2 同有同无）`);
    assert.ok(text.includes("https://petdex.dev/"), `${c.file} 带 Referer 来源（固定公开常量，非凭据）`);
    assert.ok(!/\blocalhost\b|127\.0\.0\.1/.test(text), `${c.file} 无本地地址资源`);
  }
});

/* ---------- 7. 两份合同 md：V1 官方基线 vs V2 画廊扩展 ---------- */

test("contract documents: official V1 baseline vs gallery V2 extension", () => {
  const v2 = fs.readFileSync(path.join(FIX, "codex-pet-contract-v2.md"), "utf8");
  assert.ok(v2.includes("1536x2288") && v2.includes("8 columns x 11 rows") && v2.includes("192x208"));
  assert.ok(v2.includes("spriteVersionNumber: 2"));
  assert.ok(v2.includes("`000` means up / 12 o'clock"), "罗盘 0°=上");
  assert.ok(v2.includes("22.5"), "顺时针 22.5° 步进");
  assert.ok(v2.includes("deadzone"), "neutral 是无向量死区，不是 0°");
  assert.ok(v2.includes("1536x1872"), "V2 合同明确 9 行尺寸只是中间产物");
  // 官方 V1 合同：上游仓库（openai/skills）无 LICENSE 文件，原文不入库；这里读的是本仓库撰写的事实摘要
  const official = fs.readFileSync(path.join(FIX, "openai-codex-pet-contract.facts.md"), "utf8");
  assert.ok(official.includes("1536x1872") && official.includes("8 columns x 9 rows") && official.includes("192x208"));
  assert.ok(!official.includes("spriteVersionNumber"), "官方 V1 合同无版本字段（缺省 V1）");
  assert.ok(!official.includes("1536x2288"), "官方无 11 行布局");
});

/* ---------- 8. parse-cases.json：给 C 的 12 例用例表结构 ---------- */

const PARSE_ERR_CODES = ["empty", "too_long", "multiline", "control_char", "second_command", "unsupported_input", "bad_id", "unsupported_flag", "duplicate_flag", "bad_raw_base", "mixed_refs", "unsafe_url", "unsupported_host", "unsupported_provider", "ambiguous_pair", "script_too_large"];
const PLAN_KINDS = ["command", "slug", "detail-url", "petdex-script"];

test("parse-cases.json: 12 well-formed cases for 00-parse.cjs", () => {
  const table = readJson("parse-cases.json");
  assert.equal(table.version, 1);
  assert.ok(Array.isArray(table.cases) && table.cases.length === 12, "恰好 12 例");
  for (const c of table.cases) {
    assert.ok(c.name, "每例有名字");
    assert.ok(typeof c.input === "string" || typeof c.inputFile === "string", "输入为文本或 fixture 文件");
    if (typeof c.inputFile === "string") {
      assert.ok(fs.existsSync(path.join(FIX, c.inputFile)), `inputFile 存在：${c.inputFile}`);
    }
    assert.ok(c.expect, "有期望");
    if (c.expect.error) {
      assert.ok(PARSE_ERR_CODES.includes(c.expect.error), `错误码属于合同 §4 PET_ERR：${c.expect.error}`);
    } else {
      assert.ok(PLAN_KINDS.includes(c.expect.kind), `kind 合法：${c.expect.kind}`);
      if (c.expect.id) assert.equal(typeof c.expect.id, "string");
      if (c.expect.ref) assert.ok(c.expect.ref === "main" || HEX40_RE.test(c.expect.ref), "ref 只认 main 或 40 位 SHA（合同 §9）");
      if (c.expect.requiresProviderConfirmation === false) assert.ok(c.expect.provider, "无需确认时 provider 已定");
    }
  }
  // 关键锚点：codexpet 详情页真实形态与 petdex 双路由都在表内
  const joined = JSON.stringify(table.cases);
  assert.ok(joined.includes("codexpet.top/pets/firefly--lingxiaotian"), "含 /pets/<id> 形态（无语言前缀）");
  assert.ok(joined.includes("codexpet.top/zh/pets/"), "含 404 形态的负例");
  assert.ok(joined.includes("curated/sample-curated/petjson-v2.json") && joined.includes("pets/sample-community-0123456789ab/petjson.json"), "petdex 双路由样本（合成脚本：curated/<slug>/-v2 与 pets/<slug>-<hash>/经典）");
  assert.ok(joined.includes("codex-pets.net"), "历史 ZIP 画廊负例");
});

/* ---------- 9. 页面证据摘要：codexpet 详情 URL 形态记录 ---------- */

test("pages-summary.md records the live URL shapes (200 vs 404 probes)", () => {
  const summary = fs.readFileSync(path.join(FIX, "pages-summary.md"), "utf8");
  assert.ok(summary.includes("**`https://codexpet.top/pets/<pet-slug--author-slug>` → 200**"), "记录 /pets/<id> 200");
  assert.ok(summary.includes("`https://codexpet.top/zh/pets/<id>` → 404"), "记录 /zh/pets/<id> 404");
  assert.ok(summary.includes("https://codexpet.top/en/install` — **404**"), "记录 /en/install 404");
  assert.ok(summary.includes("CC BY-NC 4.0"), "记录站点级素材许可");
  assert.ok(summary.includes("6,8,8,4,5,8,6,6,6"), "记录 petdex 页面实证的标准帧表");
  assert.ok(summary.includes("blob `3215bd5d") && summary.includes("blob `f98bce4c"), "记录与开发包一致的两个 blob");
});
