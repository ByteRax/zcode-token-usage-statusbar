/* pet-library 解析分片（src/pet/00-parse.cjs）回归：冻结合同 §4/§5/§9 + C P0 报告 §4 的
 * 61 例清单。petdex 安装脚本用例读的是**合成脚本文本**（结构取自 2026-12-02 公开脚本：首部详情页链接、
 * Referer 变量、一对 curl 下载行）；上游脚本文本许可证未标注，不入库。只加载解析分片，
 * 不联网、不读真实 ~/.zcode、不碰根产物。 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadPetLibrary } = require("./helpers/pet_load.cjs");
const p = loadPetLibrary({ slices: ["00-parse.cjs"] });

const SHA40 = "a".repeat(40);
const RAW_MAIN = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/main";
const RAW_SHA = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/" + SHA40;

/* 抛错断言：返回稳定错误码（petErr 的 .code），没抛则返回 null。 */
function codeOf(fn) {
  try { fn(); } catch (e) { return e && e.code; }
  return null;
}
function throws(fn, expect, label) {
  assert.equal(codeOf(fn), expect, label || "");
}

/* 合成的 petdex 风格安装脚本（上游脚本文本许可证未标注，不入库）：保留解析器依赖的结构——首部一行非 assets 的详情页链接、
 * Referer 变量、一对 curl 下载行（curated 路由 petjson-v2.json + sprite-v2.webp）。URL 形态取自 2026-12-02 的公开脚本。 */
const BOBA_SCRIPT = String.raw`#!/bin/sh
# Synthetic installer for tests; detail page: https://petdex.dev/pets/boba
set -e
PET_DIR="$HOME/.codex/pets/boba"
PETDEX_REFERER="https://petdex.dev/"
mkdir -p "$PET_DIR"
curl -fsSL -e "$PETDEX_REFERER" -o "$PET_DIR/pet.json" 'https://assets.petdex.dev/curated/boba/petjson-v2.json'
curl -fsSL -e "$PETDEX_REFERER" -o "$PET_DIR/spritesheet.webp" 'https://assets.petdex.dev/curated/boba/sprite-v2.webp'
echo done`;
/* 同上，community 路由（带哈希后缀的目录、petjson.json + sprite.webp） */
const MOCHI_SCRIPT = String.raw`#!/bin/sh
# Synthetic installer for tests; detail page: https://petdex.dev/pets/mochi
set -e
PET_DIR="$HOME/.codex/pets/mochi"
PETDEX_REFERER="https://petdex.dev/"
mkdir -p "$PET_DIR"
curl -fsSL -e "$PETDEX_REFERER" -o "$PET_DIR/pet.json" 'https://assets.petdex.dev/pets/mochi-c8ceaf04b7d3/petjson.json'
curl -fsSL -e "$PETDEX_REFERER" -o "$PET_DIR/spritesheet.webp" 'https://assets.petdex.dev/pets/mochi-c8ceaf04b7d3/sprite.webp'
echo done`;

test("错误码表与 provider 常量（合同 §4 冻结清单全量在列）", () => {
  for (const c of ["empty", "too_long", "multiline", "control_char", "second_command", "unsupported_input", "bad_id",
    "unsupported_flag", "duplicate_flag", "bad_raw_base", "mixed_refs", "unsafe_url", "unsupported_host",
    "unsupported_provider", "ambiguous_pair", "script_too_large", "network", "timeout", "http_error", "too_large",
    "redirect_rejected", "bad_json", "duplicate_json_key", "proto_key", "manifest_not_object", "manifest_conflict",
    "manifest_bad_field", "unknown_manifest_key", "unsafe_sheet_path", "bad_sprite_version", "manifest_atlas_mismatch",
    "bad_atlas", "id_mismatch", "hash_mismatch", "size_mismatch", "bad_image", "animated_image", "bad_zip",
    "exists", "conflict", "limit", "not_found", "corrupt", "unsupported_schema", "io_error",
    "busy", "cancelled", "invalid", "token_expired", "token_invalid", "unsupported"]) {
    assert.equal(p.PET_ERR[c], c, c);
  }
  assert.deepEqual(p.PROVIDERS.petdex.pairForms, [["petjson.json", "sprite.webp"], ["petjson-v2.json", "sprite-v2.webp"]]);
  assert.equal(p.PROVIDERS["awesome-codex-pet"].rawHost, "raw.githubusercontent.com");
});

test("petErr 形状：{code, detail?, message}，字符串 detail 去控制字符并截 120", () => {
  const e1 = p.petErr("bad_id");
  assert.equal(e1.code, "bad_id");
  assert.equal(e1.detail, undefined);
  assert.equal(typeof e1.message, "string");
  const e2 = p.petErr("unknown_manifest_key", "evil\nkey\u0001".padEnd(130, "x"));
  assert.equal(e2.code, "unknown_manifest_key");
  assert.ok(!/[\n\u0001]/.test(e2.detail));
  assert.ok(e2.detail.length <= 120);
  const e3 = p.petErr("exists", { key: "acp-a--b", displayName: "A", format: 1 });
  assert.deepEqual(e3.detail, { key: "acp-a--b", displayName: "A", format: 1 });
});

test("正向：codex npm 官方命令（含版本钉 / --raw-base / --force / --no-stats / 乱序）", () => {
  const plain = p.parsePetInput("npx --yes @legeling/codex-pet install hello--author");
  assert.deepEqual(plain, { provider: "awesome-codex-pet", kind: "pair", id: "hello--author", ref: "main", replaceRequested: false, requiresProviderConfirmation: false });
  const pinned = p.parsePetInput("npx --yes @legeling/codex-pet@0.1.0 install boba--creator --raw-base " + RAW_SHA + " --force --no-stats");
  assert.equal(pinned.ref, SHA40);
  assert.equal(pinned.replaceRequested, true);
  const bare = p.parsePetInput("npx @legeling/codex-pet install x--y");
  assert.equal(bare.id, "x--y");
  const mainPin = p.parsePetInput("npx --yes @legeling/codex-pet install a--b --raw-base " + RAW_MAIN);
  assert.equal(mainPin.ref, "main");
  const forceOnly = p.parsePetInput("npx --yes @legeling/codex-pet install a--b --force");
  assert.equal(forceOnly.replaceRequested, true);
  const noStats = p.parsePetInput("npx --yes @legeling/codex-pet install a--b --no-stats");
  assert.equal(noStats.replaceRequested, false);
  const reordered = p.parsePetInput("npx -y @legeling/codex-pet install a--b --no-stats --raw-base " + RAW_SHA);
  assert.equal(reordered.ref, SHA40);
  const cpet = p.parsePetInput("cpet install a--b");
  const legacyAlias = p.parsePetInput("codex-pet install a--b");
  assert.equal(cpet.id, "a--b");
  assert.equal(legacyAlias.id, "a--b");
});

test("正向：petdex 命令与链接（文档/脚本实证形态）", () => {
  assert.deepEqual(p.parsePetInput("npx petdex install boba"), { provider: "petdex", kind: "petdex-script", id: "boba", replaceRequested: false, requiresProviderConfirmation: false });
  assert.equal(p.parsePetInput("npx -y petdex@1.2.3 install boba").id, "boba");
  assert.equal(p.parsePetInput("npx petdex@latest install glm").id, "glm");   // v562 @latest
  assert.equal(p.parsePetInput("https://petdex.dev/zh/pets/glm").id, "glm");   // v562 详情页链接
  assert.equal(p.parsePetInput("petdex install boba-2").id, "boba-2");
  assert.equal(p.parsePetInput("curl -sSf https://petdex.dev/install/boba | sh").id, "boba");
  assert.equal(p.parsePetInput("curl -fsSL https://petdex.dev/install/boba | bash").id, "boba");
  assert.equal(p.parsePetInput("https://petdex.dev/pets/boba").id, "boba");
  assert.equal(p.parsePetInput("https://petdex.dev/zh/pets/boba").id, "boba");
  assert.equal(p.parsePetInput("https://petdex.dev/install/boba").id, "boba");
  assert.equal(p.parsePetInput("https://petdex.dev/zh/install/boba").id, "boba");
});

test("正向：codexpet 详情页只认 /pets/<slug--author>（合同 §9：/zh 404 不收）；裸 slug 行为", () => {
  const d = p.parsePetInput("https://codexpet.top/pets/hello--author");
  assert.deepEqual(d, { provider: "awesome-codex-pet", kind: "pair", id: "hello--author", ref: "main", replaceRequested: false, requiresProviderConfirmation: false });
  throws(() => p.parsePetInput("https://codexpet.top/zh/pets/hello--author"), "unsupported_input", "zh 前缀 404 不收");
  throws(() => p.parsePetInput("https://www.codexpet.top/pets/hello--author"), "unsupported_host", "www 不在白名单");
  const bare = p.parsePetInput("boba");
  assert.deepEqual(bare, { provider: null, kind: null, id: "boba", replaceRequested: false, requiresProviderConfirmation: true });
  /* 双段裸 slug：provider 由语法唯一确定，直接给 acp（参考实现 pet-core.test.cjs:2 同语义） */
  const bareSlug = p.parsePetInput("hello--author");
  assert.equal(bareSlug.provider, "awesome-codex-pet");
  assert.equal(bareSlug.requiresProviderConfirmation, false);
});

test("parsePetInputAs：裸 slug 二次确认重发（provider 枚举外 unsupported_provider；非简单 slug bad_id）", () => {
  assert.deepEqual(p.parsePetInputAs("petdex", "boba"), { provider: "petdex", kind: "petdex-script", id: "boba", replaceRequested: false, requiresProviderConfirmation: false });
  const acp = p.parsePetInputAs("awesome-codex-pet", "boba");
  assert.equal(acp.provider, "awesome-codex-pet");
  assert.equal(acp.kind, "pair");
  assert.equal(acp.ref, "main");
  throws(() => p.parsePetInputAs("codex-pets.net", "boba"), "unsupported_provider");
  throws(() => p.parsePetInputAs("acp", "boba"), "unsupported_provider", "必须用 provider 全名");
  throws(() => p.parsePetInputAs("petdex", "hello--author"), "bad_id", "双段不是简单 slug");
  throws(() => p.parsePetInputAs("petdex", "BOBA"), "bad_id");
  throws(() => p.parsePetInputAs("petdex", "https://petdex.dev/pets/boba"), "bad_id");
  throws(() => p.parsePetInputAs("petdex", ""), "empty");
});

test("正向：历史 shell 官方用法行（--proto/--tlsv1.2 惰性）与 --raw-base 对账", () => {
  const official = p.parsePetInput("curl -fsSL --proto '=https' --tlsv1.2 " + RAW_MAIN + "/scripts/install-pet.sh | bash -s -- hello--author");
  assert.deepEqual(official, { provider: "awesome-codex-pet", kind: "pair", id: "hello--author", ref: "main", replaceRequested: false, requiresProviderConfirmation: false });
  const legacy = p.parsePetInput("curl -fsSL " + RAW_SHA + "/scripts/install-pet.sh | bash -s -- --raw-base " + RAW_SHA + " a--b");
  assert.equal(legacy.ref, SHA40);
  const mixedOk = p.parsePetInput("curl -fsSL --proto '=https' --tlsv1.2 " + RAW_SHA + "/scripts/install-pet.sh | bash -s -- --raw-base " + RAW_SHA + " a--b");
  assert.equal(mixedOk.ref, SHA40);
  throws(() => p.parsePetInput("curl -fsSL " + RAW_MAIN + "/scripts/install-pet.sh | bash -s -- --raw-base " + RAW_SHA + " a--b"), "mixed_refs", "URL ref 与 raw-base 不一致");
  throws(() => p.parsePetInput("curl -fsSL " + RAW_MAIN + "/scripts/install-pet.sh | bash -s -- --raw-base https://raw.githubusercontent.com/evil/repo/main a--b"), "bad_raw_base", "raw-base 指向别的仓库");
  throws(() => p.parsePetInput("curl -fsSL " + RAW_MAIN + "/scripts/install-pet.sh | bash -s -- --raw-base " + RAW_SHA.slice(0, -4) + " a--b"), "bad_raw_base", "非 40 位 SHA");
  const shellForce = p.parsePetInput("curl -fsSL --proto '=https' --tlsv1.2 " + RAW_MAIN + "/scripts/install-pet.sh | bash -s -- --force hello--author");
  assert.equal(shellForce.replaceRequested, true, "上游脚本真实支持 --force，惰性接受为覆盖提示");
  assert.equal(p.parsePetInput("curl -fsSL " + RAW_MAIN + "/scripts/install-pet.sh | bash -s -- --no-stats a--b").replaceRequested, false);
  throws(() => p.parsePetInput("curl -fsSL " + RAW_MAIN + "/scripts/install-pet.sh | bash -s -- --force --force a--b"), "duplicate_flag", "shell flag 重复");
});

test("正向：petdex 脚本（合成文本；curated/-v2 形态与 pets/<slug>-<hash>/经典形态）", () => {
  const boba = p.parsePetdexScript(BOBA_SCRIPT);
  assert.deepEqual(boba, { provider: "petdex", kind: "pair", manifestUrl: "https://assets.petdex.dev/curated/boba/petjson-v2.json", imageUrl: "https://assets.petdex.dev/curated/boba/sprite-v2.webp" });
  const mochi = p.parsePetdexScript(MOCHI_SCRIPT);
  assert.deepEqual(mochi, { provider: "petdex", kind: "pair", manifestUrl: "https://assets.petdex.dev/pets/mochi-c8ceaf04b7d3/petjson.json", imageUrl: "https://assets.petdex.dev/pets/mochi-c8ceaf04b7d3/sprite.webp" });
  /* 脚本里的非 assets URL（详情页/referer）是惰性文本，不得导致拒绝——两条真实脚本已覆盖 */
  /* 等价的最小脚本（含查询串一致）也应通过 */
  const q = p.parsePetdexScript("x https://assets.petdex.dev/a/petjson.json?v=1 y https://assets.petdex.dev/a/sprite.webp?v=1");
  assert.equal(q.manifestUrl, "https://assets.petdex.dev/a/petjson.json?v=1");
  assert.equal(q.imageUrl, "https://assets.petdex.dev/a/sprite.webp?v=1");
});

test("petdex 脚本负向：对数/目录/查询串/后缀/超限", () => {
  const M = "https://assets.petdex.dev/a/petjson.json";
  const I = "https://assets.petdex.dev/a/sprite.webp";
  throws(() => p.parsePetdexScript(M + " " + I + " https://assets.petdex.dev/b/petjson.json"), "ambiguous_pair", "两个 manifest");
  throws(() => p.parsePetdexScript(M + " " + I + " https://assets.petdex.dev/b/sprite.webp"), "ambiguous_pair", "两个图");
  throws(() => p.parsePetdexScript(M + " https://assets.petdex.dev/b/sprite.webp"), "ambiguous_pair", "跨目录");
  throws(() => p.parsePetdexScript(M + " " + I + "?v=2"), "ambiguous_pair", "查询串不同");
  throws(() => p.parsePetdexScript("https://assets.petdex.dev/a/petjson-v2.json " + I), "ambiguous_pair", "后缀不成对（-v2 配经典）");
  throws(() => p.parsePetdexScript("https://assets.petdex.dev/a/petjson-v1.json https://assets.petdex.dev/a/sprite-v1.webp"), "ambiguous_pair", "未观测后缀 fail-closed");
  throws(() => p.parsePetdexScript(M), "ambiguous_pair", "只有 manifest");
  throws(() => p.parsePetdexScript("a".repeat(2 * 1024 * 1024 + 1)), "script_too_large", ">2MiB");
  throws(() => p.parsePetdexScript("https://assets.petdex.dev/%2e%2e/a/petjson.json https://assets.petdex.dev/%2e%2e/a/sprite.webp"), "unsafe_url", "编码点段");
  throws(() => p.parsePetdexScript(null), "script_too_large");
  /* 同目录+同查询串之外的合法形态变体：-v2 对（真实 boba 的最小化） */
  const v2 = p.parsePetdexScript("https://assets.petdex.dev/curated/boba/petjson-v2.json https://assets.petdex.dev/curated/boba/sprite-v2.webp");
  assert.equal(v2.kind, "pair");
});

test("命令面负向：第二条命令 / 分隔符 / 命令替换 / 重定向", () => {
  const base = "npx --yes @legeling/codex-pet install hello--author";
  throws(() => p.parsePetInput(base + "; rm -rf /"), "second_command");
  throws(() => p.parsePetInput(base + " && echo pwned"), "second_command");
  throws(() => p.parsePetInput(base + " || echo pwned"), "second_command");
  throws(() => p.parsePetInput("echo `id`"), "second_command");
  throws(() => p.parsePetInput("echo $(whoami)"), "second_command");
  throws(() => p.parsePetInput(base + " > /tmp/x"), "second_command");
  throws(() => p.parsePetInput(base + " < /etc/hosts"), "second_command");
  throws(() => p.parsePetInput("curl -sSf https://petdex.dev/install/boba | zsh"), "second_command", "管道给非白名单解释器");
  throws(() => p.parsePetInput("hello--author; rm -rf /"), "second_command", "裸 slug 夹带");
});

test("URL 负向：协议 / userinfo / 端口 / hash / 编码与点段 / 反斜杠 / 主机", () => {
  throws(() => p.parsePetInput("http://petdex.dev/install/boba"), "unsafe_url", "非 https");
  throws(() => p.parsePetInput("https://user:pass@petdex.dev/install/boba"), "unsafe_url", "userinfo");
  throws(() => p.parsePetInput("https://petdex.dev:8443/install/boba"), "unsafe_url", "非标准端口");
  throws(() => p.parsePetInput("https://petdex.dev/pets/boba#frag"), "unsafe_url", "hash");
  throws(() => p.parsePetInput("https://petdex.dev/%2e%2e/a"), "unsafe_url", "编码点段");
  throws(() => p.parsePetInput("https://petdex.dev/pets/boba/../boba"), "unsafe_url", "明文点段");
  throws(() => p.parsePetInput("https://petdex.dev%2f.evil/x"), "unsafe_url");
  throws(() => p.parsePetInput("https://petdex.dev\\evil/install/boba"), "unsafe_url", "反斜杠");
  throws(() => p.parsePetInput("https://127.0.0.1/install/boba"), "unsupported_host", "IPv4 字面量");
  throws(() => p.parsePetInput("https://[::1]/install/boba"), "unsafe_url", "IPv6 字面量（主机带冒号，原始串显式端口预检先拦；归一化前就是 IP 字面量）");
  throws(() => p.parsePetInput("https://petdex.dev:443/install/boba"), "unsafe_url", "显式默认端口 :443（归一化后看不出来，必须查原始串）");
  throws(() => p.parsePetInput("https://petdex.dev.evil.com/install/boba"), "unsupported_host", "同形后缀域");
  throws(() => p.parsePetInput("https://petdex.dev./install/boba"), "unsupported_host", "尾点域");
  throws(() => p.parsePetInput("https://petdex.dev@localhost/install/boba"), "unsafe_url", "userinfo 指向本机");
});

test("curl 管道形态指向非白名单主机或协议相对 URL：给出主机/链接错误而非 second_command", () => {
  throws(() => p.parsePetInput("curl -sSf https://example.com/install/x | sh"), "unsupported_host", "curl 非白名单主机应报 unsupported_host");
  throws(() => p.parsePetInput("curl -fsSL https://example.com/install/x | bash"), "unsupported_host", "curl -fsSL | bash 非白名单主机");
  throws(() => p.parsePetInput("curl -sSf //evil.example/install/x | sh"), "unsafe_url", "协议相对 //host 缺 https:// 方案，应报 unsafe_url");
  throws(() => p.parsePetInput("curl -sSf http://petdex.dev/install/boba | sh"), "unsafe_url", "curl http:// 非 https");
  // 合法 petdex curl 形态不受影响
  assert.deepEqual(p.parsePetInput("curl -sSf https://petdex.dev/install/boba | sh"), {
    provider: "petdex", kind: "petdex-script", id: "boba", replaceRequested: false, requiresProviderConfirmation: false,
  });
  assert.equal(p.parsePetInput("curl -fsSL https://petdex.dev/install/boba | bash").id, "boba");
  // 仍夹带其它命令或管道给非白名单解释器时，继续判 second_command
  throws(() => p.parsePetInput("curl -sSf https://example.com/install/x | sh; rm -rf /"), "second_command", "管道后夹带第二条命令");
  throws(() => p.parsePetInput("curl -sSf https://petdex.dev/install/boba | zsh"), "second_command", "非 sh/bash 解释器");
  // 主机合法但参数/形状非官方（单条命令）：unsupported_input，而不是「一次只能装一只」
  throws(() => p.parsePetInput("curl -sSL https://petdex.dev/install/boba | sh"), "unsupported_input", "非官方 -sSL 形态");
  throws(() => p.parsePetInput("curl https://petdex.dev/install/boba | bash -s -- --force"), "unsupported_input", "petdex 链接带 acp 式尾参");
  // 没有 URL 的管道 / 夹带第二条命令仍是 second_command
  throws(() => p.parsePetInput("curl -sSf | sh"), "second_command", "管道前没有 URL");
  throws(() => p.parsePetInput("curl -sSf https://petdex.dev/install/boba | sh && rm -rf /"), "second_command", "夹带第二条命令");
});

test("flag / id / 长度 / 空白负向", () => {
  throws(() => p.parsePetInput("npx --yes @legeling/codex-pet install a--b --verbose"), "unsupported_flag");
  throws(() => p.parsePetInput("npx --yes @legeling/codex-pet install a--b --force --force"), "duplicate_flag");
  throws(() => p.parsePetInput("npx --yes @legeling/codex-pet install a--b --raw-base"), "bad_raw_base", "缺值");
  throws(() => p.parsePetInput("npx --yes @legeling/codex-pet install a--b --raw-base https://raw.githubusercontent.com/evil/repo/main"), "bad_raw_base");
  throws(() => p.parsePetInput("npx --yes @legeling/codex-pet install a--b --raw-base https://example.com/" + SHA40), "unsupported_host", "raw-base 主机不在白名单");
  throws(() => p.parsePetInput("x".repeat(4097)), "too_long", "字符帽");
  throws(() => p.parsePetInput("б".repeat(2049)), "too_long", "UTF-8 字节帽（2049 字符=4098 字节）");
  throws(() => p.parsePetInput(""), "empty");
  throws(() => p.parsePetInput("   "), "empty", "纯空白");
  throws(() => p.parsePetInput("boba\n"), "multiline");
  throws(() => p.parsePetInput("b\u0001oba"), "control_char");
  throws(() => p.parsePetInput("npx petdex install CON"), "bad_id", "Windows 保留名");
  throws(() => p.parsePetInput("npx --yes @legeling/codex-pet install con--x"), "bad_id", "保留名首段");
  throws(() => p.parsePetInput("BOBA"), "bad_id", "大写");
  throws(() => p.parsePetInput("a---b"), "bad_id", "非法双段结构");
  throws(() => p.parsePetInput("con"), "bad_id");
  throws(() => p.parsePetInput("nul"), "bad_id");
  throws(() => p.parsePetInput("com1"), "bad_id");
  throws(() => p.parsePetInput("lpt9"), "bad_id");
  throws(() => p.parsePetInput("ｂｏｂａ"), "unsupported_input", "全角同形字拒（NFKC 恒等校验）");
  throws(() => p.parsePetInput("-boba"), "bad_id", "前导连字符");
  throws(() => p.parsePetInput("boba-"), "bad_id", "尾连字符");
});

test("unsupported_input / unsupported_provider 分流（含历史画廊识别不联网）", () => {
  throws(() => p.parsePetInput("https://petdex.dev/api/admin"), "unsupported_input");
  throws(() => p.parsePetInput("https://petdex.dev/pets/boba?token=foo"), "unsupported_input", "详情页带查询串");
  throws(() => p.parsePetInput("https://codexpet.top/"), "unsupported_input");
  throws(() => p.parsePetInput("npx something-else install a--b"), "unsupported_input");
  throws(() => p.parsePetInput("https://codex-pets.net/api/pets/foo/download?v=abc"), "unsupported_provider", "历史 zip 画廊识别但不联网");
  throws(() => p.parsePetInput("https://www.codex-pets.net/api/pets/foo/download"), "unsupported_provider");
  throws(() => p.parsePetInput(42), "unsupported_input");
});

test("parsePetJson 严格性：重复键 / 原型污染 / 非有限数 / 文法", () => {
  assert.deepEqual(p.parsePetJson('{"id":"a","pet_id":"a"}'), { id: "a", pet_id: "a" });
  assert.deepEqual(p.parsePetJson('  [1, 2, {"a": null}]  '), [1, 2, { a: null }]);
  throws(() => p.parsePetJson('{"id":"a","id":"b"}'), "duplicate_json_key");
  throws(() => p.parsePetJson('{"__proto__":{}}'), "proto_key");
  throws(() => p.parsePetJson('{"a":{"constructor":1}}'), "proto_key", "任意深度");
  throws(() => p.parsePetJson('{"prototype":1}'), "proto_key");
  throws(() => p.parsePetJson('{"a":1e999}'), "bad_json", "Infinity");
  throws(() => p.parsePetJson('{"a":-1e999}'), "bad_json", "-Infinity");
  throws(() => p.parsePetJson('NaN'), "bad_json");
  throws(() => p.parsePetJson('{"a":01}'), "bad_json", "前导零");
  throws(() => p.parsePetJson('{"a":1,}'), "bad_json", "尾逗号");
  throws(() => p.parsePetJson('{"a":1} x'), "bad_json", "顶层余文");
  throws(() => p.parsePetJson('\uFEFF{}'), "bad_json", "BOM");
  throws(() => p.parsePetJson('{"a":"\\u00"}'), "bad_json", "坏 \\u 转义");
  assert.deepEqual(p.parsePetJson('{"a":\t"b"}'), { a: "b" }, "制表符是合法空白");
  throws(() => p.parsePetJson("[".repeat(66) + "]".repeat(66)), "bad_json", "深度帽（value 深度上限 64，66 层必触）");
  assert.deepEqual(p.parsePetJson("[".repeat(64) + "]".repeat(64)), JSON.parse("[".repeat(64) + "]".repeat(64)), "64 层仍可用");
  throws(() => p.parsePetJson(''), "bad_json");
  throws(() => p.parsePetJson(undefined), "bad_json");
});

test("validatePetManifest：未知键 / 冲突 id / 字段 / 路径 / 版本（合同 §9）", () => {
  const ok = p.validatePetManifest({ id: "boba", displayName: "Boba" });
  assert.deepEqual(ok, { id: "boba", displayName: "Boba", description: "", spritesheetPath: "spritesheet.webp", spriteVersionNumber: 1 });
  throws(() => p.validatePetManifest(null), "manifest_not_object");
  throws(() => p.validatePetManifest([]), "manifest_not_object");
  throws(() => p.validatePetManifest({ id: "a", pet_id: "b" }), "manifest_conflict");
  throws(() => p.validatePetManifest({ id: "../a" }), "manifest_bad_field");
  throws(() => p.validatePetManifest({ id: "CON" }), "manifest_bad_field");
  throws(() => p.validatePetManifest({ id: "a", pet_id: "a", displayName: "x".repeat(121) }), "manifest_bad_field", "超 120");
  throws(() => p.validatePetManifest({ id: "a", displayName: "bad\u202ename" }), "manifest_bad_field", "双向控制符");
  throws(() => p.validatePetManifest({ id: "a", displayName: "bad\u200bname" }), "manifest_bad_field", "零宽 U+200B");
  throws(() => p.validatePetManifest({ id: "a", displayName: "bad\ufeffname" }), "manifest_bad_field", "BOM 字符");
  throws(() => p.validatePetManifest({ id: "a", displayName: "  " }), "manifest_bad_field", "纯空白");
  throws(() => p.validatePetManifest({ id: "a", description: 42 }), "manifest_bad_field", "description 非字符串");
  throws(() => p.validatePetManifest({ id: "a", description: "bad\u202edesc" }), "manifest_bad_field", "description 双向控制符");
  throws(() => p.validatePetManifest({ id: "a", description: "bad\u00a0desc".replace(/\u00a0/g, "\u200f") }), "manifest_bad_field", "description 隐形 RLM");
  throws(() => p.validatePetManifest({ id: "a", spritesheetPath: "../s.webp" }), "unsafe_sheet_path");
  throws(() => p.validatePetManifest({ id: "a", spritesheetPath: "a/b.webp" }), "unsafe_sheet_path");
  throws(() => p.validatePetManifest({ id: "a", spritesheetPath: "/abs.webp" }), "unsafe_sheet_path");
  throws(() => p.validatePetManifest({ id: "a", spritesheetPath: "sprite.png" }), "unsafe_sheet_path", "白名单三值之外");
  assert.equal(p.validatePetManifest({ id: "a", spritesheetPath: "sprite.webp" }).spritesheetPath, "sprite.webp");
  throws(() => p.validatePetManifest({ id: "a", spriteVersionNumber: "2" }), "bad_sprite_version");
  throws(() => p.validatePetManifest({ id: "a", spriteVersionNumber: 3 }), "bad_sprite_version");
  throws(() => p.validatePetManifest({ id: "a", author: "x" }), "unknown_manifest_key", "author 不在冻结键集");
  throws(() => p.validatePetManifest({ id: "a", license: "CC0" }), "unknown_manifest_key", "manifest 无许可字段，未知来源显示「许可证未知」");
  const u = codeOf(() => p.validatePetManifest({ id: "a", evilKey: 1 }));
  assert.equal(u, "unknown_manifest_key");
  assert.deepEqual(p.parsePetJson('{"a":1}'), { a: 1 });
});

test("validatePetManifest：声明版本与实际图集尺寸对账；legacy V2 仅显式本地修复", () => {
  assert.equal(p.validatePetManifest({ id: "boba", spriteVersionNumber: 2 }, { width: 1536, height: 2288 }).spriteVersionNumber, 2);
  assert.equal(p.validatePetManifest({ id: "boba", spriteVersionNumber: 1 }, { width: 1536, height: 1872 }).spriteVersionNumber, 1);
  throws(() => p.validatePetManifest({ id: "boba", spriteVersionNumber: 2 }, { width: 1536, height: 1872 }), "manifest_atlas_mismatch", "声明 V2 实际 V1");
  throws(() => p.validatePetManifest({ id: "boba", spriteVersionNumber: 1 }, { width: 1536, height: 2288 }), "manifest_atlas_mismatch", "声明 V1 实际 V2");
  throws(() => p.validatePetManifest({ id: "boba" }, { width: 1536, height: 2288 }), "manifest_atlas_mismatch", "缺版本历史 V2：在线一律拒绝");
  throws(() => p.validatePetManifest({ id: "boba" }, { width: 1536, height: 2288 }, { allowLegacyV2: false }), "manifest_atlas_mismatch", "显式关也不许");
  const legacy = p.validatePetManifest({ id: "boba" }, { width: 1536, height: 2288 }, { allowLegacyV2: true });
  assert.equal(legacy.spriteVersionNumber, 2);
  assert.equal(legacy.legacyV2Normalized, true, "服务层据此出 warnings:[legacy_v2_normalized]");
  throws(() => p.validatePetManifest({ id: "boba" }, { width: 1536, height: 2080 }), "bad_atlas", "非契约尺寸");
  assert.equal(p.validatePetManifest({ id: "boba" }).spriteVersionNumber, 1, "无 dims 不对账，缺省 1");
});

/* issue #672：petdex 清单 id 违规（大写/空格/下划线/冒号/纯中文/键缺失，全量 5407 份扫描实证 248 只）
 * 仅本地导入显式归一化。模式仿 legacyV2Normalized——allowIdNormalize:true 才生效，返回带
 * idNormalized:true；在线三渠道不传、行为零变化。 */
test("petNormalizePetId 纯函数：NFKC / 小写 / 连跑折叠 / 掐头尾 / 截 128 / 保留名拒", () => {
  assert.equal(p.petNormalizePetId("Momoka"), "momoka");
  assert.equal(p.petNormalizePetId("ＭＯＭＯＫＡ"), "momoka", "全角经 NFKC 折叠");
  assert.equal(p.petNormalizePetId("Pearl Houzuki"), "pearl-houzuki", "空格折叠为 -");
  assert.equal(p.petNormalizePetId("heimeiqiu_new"), "heimeiqiu-new", "下划线折叠为 -");
  assert.equal(p.petNormalizePetId("custom:xuefei"), "custom-xuefei", "冒号折叠为 -");
  assert.equal(p.petNormalizePetId("崩坏学园2_红理惠"), "2", "非 [a-z0-9] 连跑折叠，只剩 2");
  assert.equal(p.petNormalizePetId("  Rem  "), "rem", "首尾空白掐掉");
  assert.equal(p.petNormalizePetId("b".repeat(200)), "b".repeat(128), "截 128");
  assert.equal(p.petNormalizePetId("con"), null, "归一后仍是 Windows 保留名");
  assert.equal(p.petNormalizePetId(""), null, "空串");
  assert.equal(p.petNormalizePetId("滋滋墨"), null, "纯中文归一为空");
  assert.equal(p.petNormalizePetId(42), null, "非字符串");
  assert.equal(p.petNormalizePetId(undefined), null);
});

test("validatePetManifest id 归一化（仅 allowIdNormalize:true）：petdex 违规 id 矩阵与缺键兜底", () => {
  const cases = [
    ["Momoka", "momoka"],
    ["Pearl Houzuki", "pearl-houzuki"],
    ["heimeiqiu_new", "heimeiqiu-new"],
    ["custom:xuefei", "custom-xuefei"],
    ["崩坏学园2_红理惠", "2"],
    ["ＭＯＭＯＫＡ", "momoka"],
    ["  Rem  ", "rem"],
  ];
  for (const [raw, want] of cases) {
    const out = p.validatePetManifest({ id: raw, displayName: "Display" }, undefined, { allowIdNormalize: true });
    assert.equal(out.id, want, raw);
    assert.equal(out.idNormalized, true, raw);
  }
  const missing = p.validatePetManifest({ displayName: "Zizimo" }, undefined, { allowIdNormalize: true });
  assert.equal(missing.id, "zizimo", "id 键缺失由 displayName 兜底归一");
  assert.equal(missing.idNormalized, true);
  const alias = p.validatePetManifest({ pet_id: "Pearl Houzuki", displayName: "Pearl" }, undefined, { allowIdNormalize: true });
  assert.equal(alias.id, "pearl-houzuki", "pet_id 旧别名同样参与归一");
  assert.equal(alias.idNormalized, true);
});

test("validatePetManifest id 归一化：归一不出仍 manifest_bad_field", () => {
  throws(() => p.validatePetManifest({ displayName: "滋滋墨" }, undefined, { allowIdNormalize: true }), "manifest_bad_field", "id 缺失且 displayName 纯中文");
  throws(() => p.validatePetManifest({}, undefined, { allowIdNormalize: true }), "manifest_bad_field", "id 与 displayName 全缺");
  throws(() => p.validatePetManifest({ id: "con", displayName: "Con" }, undefined, { allowIdNormalize: true }), "manifest_bad_field", "id 与 displayName 都归一成保留名");
  throws(() => p.validatePetManifest({ id: "" }, undefined, { allowIdNormalize: true }), "manifest_bad_field", "空串 id（displayName 兜底与 id 同源同败）");
});

test("validatePetManifest id 归一化：不传/false 行为零变化；displayName/description 既有校验不变", () => {
  throws(() => p.validatePetManifest({ id: "Momoka", displayName: "Momoka" }), "manifest_bad_field", "缺省 opts 不归一");
  throws(() => p.validatePetManifest({ id: "Momoka", displayName: "Momoka" }, undefined, { allowIdNormalize: false }), "manifest_bad_field", "显式 false 不归一");
  const plain = p.validatePetManifest({ id: "boba", displayName: "Boba" }, undefined, { allowIdNormalize: true });
  assert.ok(!("idNormalized" in plain), "合法 id 不产生 idNormalized 键");
  assert.deepEqual(plain, { id: "boba", displayName: "Boba", description: "", spritesheetPath: "spritesheet.webp", spriteVersionNumber: 1 });
  throws(() => p.validatePetManifest({ id: "a", displayName: "bad\u202ename" }, undefined, { allowIdNormalize: true }), "manifest_bad_field", "displayName 双向控制符仍拒");
  throws(() => p.validatePetManifest({ id: "a", displayName: "Boba", description: "x\u200by" }, undefined, { allowIdNormalize: true }), "manifest_bad_field", "description 零宽仍拒");
  let det = null;
  try { p.validatePetManifest({ id: "Momoka", displayName: "bad\u202ename" }, undefined, { allowIdNormalize: true }); } catch (e) { det = e && e.detail; }
  assert.equal(det, "displayName", "id 归一成功后 displayName 校验仍独立生效");
});

test("atlasVersion / safePetId / petKeyOf / isPetKey", () => {
  assert.equal(p.atlasVersion(1536, 1872), 1);
  assert.equal(p.atlasVersion(1536, 2288), 2);
  throws(() => p.atlasVersion(1536, 2080), "bad_atlas");
  throws(() => p.atlasVersion(NaN, 1872), "bad_atlas");
  throws(() => p.atlasVersion("1536", 1872), "bad_atlas");
  for (const good of ["boba", "boba-2", "hello--author", "a", "a".repeat(128)]) assert.equal(p.safePetId(good), true, good);
  for (const bad of ["", "a".repeat(129), "BOBA", "-a", "a-", "con", "nul", "com1", "lpt9", "con--x", "a--", "ｂ", "a_b", "a.b"]) {
    assert.equal(p.safePetId(bad), false, bad);
  }
  assert.equal(p.petKeyOf("awesome-codex-pet", "Boba"), "acp-boba", "NFKC+小写折叠");
  assert.equal(p.petKeyOf("petdex", "boba"), "petdex-boba");
  assert.equal(p.petKeyOf("local", "X_y"), "local-x_y");
  throws(() => p.petKeyOf("acp", "boba"), "bad_id", "provider 必须全名");
  throws(() => p.petKeyOf("evil", "boba"), "bad_id");
  assert.equal(p.petKeyOf("petdex", "CON"), "petdex-con", "NFKC+小写折叠是 petKeyOf 的设计行为（合同 §5）");
  throws(() => p.petKeyOf("petdex", 42), "bad_id");
  assert.equal(p.isPetKey("acp-a--b"), true);
  assert.equal(p.isPetKey("local-x_y"), true);
  assert.equal(p.isPetKey("petdex-b"), true);
  assert.equal(p.isPetKey("evil-b"), false);
  assert.equal(p.isPetKey("acp-"), false);
  assert.equal(p.isPetKey("acp-" + "a".repeat(120)), false, "超键长帽");
  assert.equal(p.isPetKey(42), false);
  assert.equal(p.isPetKey("native:boba"), false, "库键不含 native:*，不要拿它校验接口键");
});

test("plan 不变量：parsePetInput/As 输出不含任何 URL；petdex URL 只在 parsePetdexScript 输出", () => {
  const plans = [
    p.parsePetInput("npx --yes @legeling/codex-pet install hello--author"),
    p.parsePetInput("npx --yes @legeling/codex-pet install boba--creator --raw-base " + RAW_SHA + " --force --no-stats"),
    p.parsePetInput("npx petdex install boba"),
    p.parsePetInput("curl -sSf https://petdex.dev/install/boba | sh"),
    p.parsePetInput("https://codexpet.top/pets/hello--author"),
    p.parsePetInput("https://petdex.dev/pets/boba"),
    p.parsePetInput("boba"),
    p.parsePetInputAs("petdex", "boba"),
  ];
  for (const plan of plans) assert.ok(!/https?:/.test(JSON.stringify(plan)), JSON.stringify(plan));
  const pair = p.parsePetdexScript(BOBA_SCRIPT);
  assert.ok(/^https:\/\/assets\.petdex\.dev\//.test(pair.manifestUrl));
  assert.ok(/^https:\/\/assets\.petdex\.dev\//.test(pair.imageUrl));
});

/* 第一轮审查 J-R1-MAIN-10 / 14 的回归 */
test("manifest: inherited Object key names are unknown keys; C1 and line/paragraph separators are unsafe text; explicit default port is unsafe", () => {
  for (const k of ["toString", "hasOwnProperty", "valueOf", "constructor", "__proto__", "isPrototypeOf"]) {
    const m = JSON.parse('{"id":"boba","' + k + '":1}');
    throws(() => p.validatePetManifest(m), "unknown_manifest_key", k);   // 经 parsePetJson 入口时 __proto__ 更早被 proto_key 拦下
    if (k === "__proto__" || k === "constructor" || k === "prototype") throws(() => p.parsePetJson('{"id":"boba","' + k + '":1}'), "proto_key", k + " via parsePetJson");
  }
  for (const bad of ["\u0085", "\u009b", "\u2028", "\u2029", "\u200b", "\u202e"]) {
    throws(() => p.validatePetManifest({ id: "boba", displayName: "Bo" + bad + "ba" }), "manifest_bad_field", "displayName " + JSON.stringify(bad));
    throws(() => p.validatePetManifest({ id: "boba", displayName: "Boba", description: "x" + bad }), "manifest_bad_field", "description " + JSON.stringify(bad));
  }
  throws(() => p.parsePetInput("https://petdex.dev:443/install/boba"), "unsafe_url", "显式默认端口 :443（归一化后看不出来，必须查原始串）");
});

/* v572 第三渠道 codex-pets.net（npm codex-pets 0.3.0 源码实证；用户指定渠道页 https://codex-pets.net/） */
test("codex-pets add 命令 → codex-pet-share/share-zip plan；URL 形态仍 unsupported_provider", () => {
  assert.deepStrictEqual(p.parsePetInput("npx codex-pets add muscle-liang-realistic"),
    { provider: "codex-pet-share", kind: "share-zip", id: "muscle-liang-realistic", replaceRequested: false, requiresProviderConfirmation: false });
  assert.equal(p.parsePetInput("npx -y codex-pets@latest add foo").id, "foo");
  assert.equal(p.parsePetInput("npx --yes codex-pets@0.3.0 add foo-bar").id, "foo-bar");
  assert.equal(p.parsePetInput("codex-pets add foo").id, "foo");
  throws(() => p.parsePetInput("npx codex-pets install foo"), "unsupported_input", "动词不是 add");
  throws(() => p.parsePetInput("npx codex-pets add Foo"), "bad_id", "大写被 safePetId 拒");
  throws(() => p.parsePetInput("npx codex-pets add"), "unsupported_input", "缺 slug");
  throws(() => p.parsePetInput("npx codex-pets add foo; rm -rf /"), "second_command");
  // 键与裸 slug 确认链
  assert.equal(p.petKeyOf("codex-pet-share", "X-Y"), "cxp-x-y", "NFKC+小写折叠");
  assert.equal(p.isPetKey("cxp-x"), true);
  assert.equal(p.isPetKey("acp-x"), true);
  const asPlan = p.parsePetInputAs("codex-pet-share", "just-a-slug");
  assert.equal(asPlan.provider, "codex-pet-share");
  assert.equal(asPlan.kind, "share-zip");
  assert.equal(asPlan.id, "just-a-slug");
  throws(() => p.parsePetInputAs("codex-pets", "foo"), "unsupported_provider", "provider 必须全名 codex-pet-share");
  // 主机进白名单（curl 形态不再 unsupported_host），但 URL/分享页写法仍不支持（无 URL 结构证据）
  assert.equal(codeOf(() => p.parsePetInput("curl -sSf https://codex-pets.net/api/pets/foo/download | sh")), "unsupported_input");
  throws(() => p.parsePetInput("https://codex-pets.net/pets/muscle-liang-realistic"), "unsupported_provider");
  throws(() => p.parsePetInput("https://codex-pets.net/"), "unsupported_provider");
  // 渠道边界归一化：白名单七键保留、画廊自有字段（kind）剥除、继承键不受影响
  const norm = p.petNormalizeManifestKeys({ id: "x", kind: "person", description: "d", toString: 1 });
  assert.deepStrictEqual([...Object.keys(norm)], ["id", "description"]);
  assert.deepEqual([...Object.keys(norm)], ["id", "description"]);
  throws(() => p.petNormalizeManifestKeys("x"), "manifest_not_object");
});

/* v900 字符串解析改分段切片：与 JSON.parse 逐字等价；控制字符 fail-closed */
test('parsePetJson 字符串：转义、\\uXXXX 与代理对与 JSON.parse 逐字等价；裸控制字符、反斜杠结尾、非法转义一律 bad_json', () => {
  const srcs = ['""', '"plain"', '"a\\/b"', '"a\\\\b"', '"a\\"b"', '"a\\nb\\tc\\rd\\bf\\f"', '"a\\u0041b"', '"\\u4e2d\\u6587"', '"\\ud83d\\ude00"', '"\\ud83d\\ude00\\ud83d\\ude01"'];
  for (const src of srcs) {
    const want = JSON.parse(src);
    assert.equal(p.parsePetJson(src), want, src);
    assert.equal(p.parsePetJson('{"k":' + src + '}').k, want, '嵌套 ' + src);
  }
  for (let c = 0; c < 0x20; c++) throws(() => p.parsePetJson('"a' + String.fromCharCode(c) + 'b"'), 'bad_json', '裸控制字符 U+' + c);
  for (const bad of ['"abc\\', '"\\u12', '"\\x41"']) {
    assert.throws(() => JSON.parse(bad), SyntaxError, '对照：JSON.parse 也拒绝 ' + bad);
    throws(() => p.parsePetJson(bad), 'bad_json', bad);
  }
});

test('URL 形态未带尾斜杠或带端口的 codex-pets.net 链接仍回 unsupported_provider（历史画廊识别）', () => {
  throws(() => p.parsePetInput('https://codex-pets.net'), 'unsupported_provider');
  throws(() => p.parsePetInput('https://codex-pets.net?download=1'), 'unsupported_provider');   // 不带路径：前面的正则（要求尾随斜杠）不命中，靠 URL 分支识别
});
