"use strict";
/* tests/community-fix/FIX-019.test.cjs —— 独立回归与复核（FIX-019）回归入口。
 * 本文件是整个 CommunityFix 修复包的回归入口：verify 流水线原样跑 FIX-002…018 的 16 支
 * 定向测试，不会跑本文件；本文件自身必须全绿，并负责四组独立回归断言：
 *   1) 探针复跑（cwd＝树根，读 plugins/ 构建产物）：
 *      · sync → exit 0 且 stdout 含 PASS（FIX-006/008 取消结算契约：旧代两种时序都终结）；
 *      · prefs → exit ∈ {0, 2}：exit 2＝INCOMPATIBLE「signature changed: zcListPrefsShape」
 *        ＝FIX-002 删除 zcListPrefsShape 后的预期路径（CONTRACT 预见），等价真实行为用例由
 *        prefs-replacement.md 独立核实（首行 PASS；依据 FIX-004 分片重演 fix004-probe-shard
 *        覆盖探针两种时序）；exit 0 时必须含 PASS（给未来探针修复留门）。
 *   2) python3 -B scripts/build_community_view.py --check → exit 0（产物与分片一致）。
 *   3) 16 支 FIX 测试文件存在且用例数不少于 FIX-019 开卡时在册数（防删用例；
 *      FIX-017 经 perfTest 包装器声明，统一按 test(/perfTest( 双模式计数）。
 *   4) L1 源码锚点：各卡修复符号在册（防回退）；community-github.cjs 搜索限定符不含默认
 *      is:issue 硬拼（FIX-009 回归锚）。
 * 探针套件目录默认 <homedir>/Downloads/CommunityFix，可用环境变量 ZC_FIX_KIT 覆盖。
 * 全部子进程零网络；prefs 探针仅用临时偏好目录（脚本自清理）。 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const PY = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");

const ROOT = path.join(__dirname, "..", "..");
const PLUGIN = path.join(ROOT, "plugins", "zcode-token-usage-statusbar");
const KIT = process.env.ZC_FIX_KIT || path.join(os.homedir(), "Downloads", "CommunityFix");

/* ---------- 1) 探针复跑 ---------- */

function runProbe(mode) {
  const probes = path.join(KIT, "probes.cjs");
  assert.ok(fs.existsSync(probes), "探针套件在册（" + probes + "；可用 ZC_FIX_KIT 覆盖）");
  return spawnSync(process.execPath, [probes, mode], { cwd: ROOT, encoding: "utf8" });
}

test("探针 sync：exit 0 且 PASS（旧代 sync 两种时序均有限结算，FIX-006/008 契约）", () => {
  const r = runProbe("sync");
  assert.equal(r.status, 0, "sync 探针 exit 0（stdout：" + (r.stdout || "").trim() + "／stderr：" + (r.stderr || "").trim() + "）");
  assert.ok((r.stdout || "").includes("PASS"), "sync 探针输出含 PASS");
  assert.ok((r.stdout || "").includes("resolve cancelled") && (r.stdout || "").includes("reject cancelled"),
    "两种时序（回包 resolve／reject）均按取消结算");
});

test("探针 prefs：exit ∈ {0,2}；exit 2＝INCOMPATIBLE zcListPrefsShape（等价用例见 prefs-replacement.md）", () => {
  const r = runProbe("prefs");
  assert.ok(r.status === 0 || r.status === 2, "prefs 探针退出码 0 或 2，实得 " + r.status +
    "（stdout：" + (r.stdout || "").trim() + "／stderr：" + (r.stderr || "").trim() + "）");
  if (r.status === 2) {
    assert.ok((r.stderr || "").includes("zcListPrefsShape"),
      "INCOMPATIBLE 原因＝signature changed: zcListPrefsShape（FIX-002 删除该函数的预期路径）");
    console.log("[FIX-019] prefs 探针 INCOMPATIBLE（signature changed: zcListPrefsShape）＝预期路径：" +
      "等价真实行为用例见 prefs-replacement.md（FIX-004 分片重演 fix004-probe-shard.log PASS 覆盖探针两种时序）。");
  } else {
    assert.ok((r.stdout || "").includes("PASS"), "prefs 探针转 PASS 后输出含 PASS（探针修复留门）");
  }
});

/* ---------- 2) 构建一致性 ---------- */

test("build_community_view.py --check：构建产物与分片源码一致（exit 0）", () => {
  const r = spawnSync(PY, ["-B", "scripts/build_community_view.py", "--check"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, "build --check exit 0（stdout：" + (r.stdout || "").trim() + "／stderr：" + (r.stderr || "").trim() + "）");
});

/* ---------- 3) 16 支 FIX 测试文件存在且用例数不少于开卡在册数 ---------- */

/* FIX-019 开卡（2027-01-02，基线 9e19f7f1 全集成树）grep 实测在册数；
 * FIX-017 经 perfTest( 包装器声明（4 支），其余 test( 计数。 */
const FIX_TEST_FLOORS = {
  "FIX-002.test.cjs": 6,
  "FIX-003.test.cjs": 16,
  "FIX-004.test.cjs": 11,
  "FIX-006.test.cjs": 12,
  "FIX-007.test.cjs": 6,
  "FIX-008.test.cjs": 12,
  "FIX-009.test.cjs": 11,
  "FIX-010.test.cjs": 12,
  "FIX-011.test.cjs": 10,
  "FIX-012.test.cjs": 8,
  "FIX-013.test.cjs": 7,
  "FIX-014.test.cjs": 12,   /* 开卡时 12；FIX-019 D 步补 2 支后实为 14，下限仍按开卡在册数 */
  "FIX-015.test.cjs": 14,
  "FIX-016.test.cjs": 10,
  "FIX-017.test.cjs": 4,
  "FIX-018.test.cjs": 5,
};

test("16 支 FIX 测试文件在册且用例数不少于开卡基线（防删用例）", () => {
  const names = Object.keys(FIX_TEST_FLOORS);
  assert.equal(names.length, 16, "在册清单恰 16 支（不含只读卡 FIX-001/005 与本卡）");
  for (const name of names) {
    const file = path.join(__dirname, name);
    assert.ok(fs.existsSync(file), name + " 存在");
    const src = fs.readFileSync(file, "utf8");
    const count = (src.match(/^\s*(?:test|perfTest)\(/gm) || []).length;
    assert.ok(count >= FIX_TEST_FLOORS[name],
      name + " 用例数 " + count + " ≥ 开卡在册 " + FIX_TEST_FLOORS[name]);
  }
});

/* ---------- 4) L1 源码锚点（防修复回退） ---------- */

const L1_ANCHORS = [
  ["src/community-view/48-filters.js", ["zcFiltersCancelled"], "FIX-006/008 取消结算"],
  ["src/community-view/68-fg-sync.js", ["runId", "extRuns"], "FIX-007 runId 归属＋优先源"],
  ["src/community-view/49-search.js", ["zcSearchKindOf"], "FIX-009 搜索 kind"],
  ["src/community-view/30-state.js", ["ZC_PREFS", "zcPrefsPatch"], "FIX-002 统一偏好快照 Store"],
  ["src/community-view/54-list.js", ["patch: { leftCollapsed"], "FIX-004 列表 patch 载荷"],
  ["src/community-view/53-nav-toggle.js", ["patch: { sidebarVisible"], "FIX-004 导航 patch 载荷"],
  ["plugins/zcode-token-usage-statusbar/extension-community.cjs", ["openReadyState", "OPEN_SCAN_EXTRA_MAX"], "FIX-011/013"],
  ["plugins/zcode-token-usage-statusbar/community-preferences.cjs", [".preferences.lock", "resolvePatch", "commitLocked"], "FIX-003/014"],
  ["plugins/zcode-token-usage-statusbar/community-auth.cjs", ["sessionEpoch"], "FIX-015 会话纪元"],
  ["src/community-view/60-composer.js", ["snapshot.identityKey", "zcComposerSnapshotOwned"], "FIX-015 提交快照冻结身份键"],
  ["src/community-view/69-identity.js", ["gestures", "statusBaseline"], "FIX-015 手势代次对账"],
];

test("L1 源码锚点：各卡修复符号在册（防回退）", () => {
  for (const [rel, symbols, why] of L1_ANCHORS) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    for (const sym of symbols) {
      assert.ok(src.includes(sym), rel + " 含 " + sym + "（" + why + "）");
    }
  }
});

test("L1 源码锚点：community-github.cjs 搜索限定符不含默认 is:issue 硬拼（FIX-009 回归锚）", () => {
  const src = fs.readFileSync(path.join(PLUGIN, "community-github.cjs"), "utf8");
  assert.ok(src.includes("SEARCH_KIND_VALUES"), "kind 枚举在册（all|issue|pr）");
  assert.ok(/SEARCH_KEYS[^;]*\bkind: true/.test(src), "SEARCH_KEYS 收录 kind");
  assert.doesNotMatch(src, /\+\s*["'] is:issue["']/, "不得恢复「SEARCH_REPO_QUALIFIER + \" is:issue\"」默认硬拼");
});
