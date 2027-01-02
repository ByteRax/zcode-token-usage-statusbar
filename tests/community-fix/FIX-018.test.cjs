'use strict';
/* tests/community-fix/FIX-018.test.cjs —— FIX-018「分发与升级」契约（A04 执行，MAIN 复核）。
 * 覆盖四段分发链的只读审计断言与临时目录内的升级/卸载模拟：
 * 1. 源码→构建：src/community-view/NN-*.js 经 scripts/build_community_view.py 两次构建逐字节一致，
 *    且与仓库镜像产物 plugins/…/extension-view-community.js 逐字节一致；仓库内 --check 通过。
 * 2. 镜像→安装文件：两份 plugin.json（.zcode-plugin／.claude-plugin）完全相等（slots／grants／views
 *    随之相等），社区 11 个插件面文件在 sync_plugin 台账、release_unpack 白名单与 packageLayout 全登记。
 * 3. 冷/热分类：社区运行链每个文件都按 scripts/deploy_hot.py 的常量落进恰好一个部署类
 *    （HOT_FILES／DOMAIN_FILES／PLUGIN_COLD_FILES／PLUGIN_VIEW_FILES），无遗漏、无重叠、不在
 *    NONDEPLOY_FILES，且全部可被 --files 点名（DEPLOYABLE_FILES）。
 * 4. 升级/卸载模拟（os.tmpdir() 沙箱，用 release_unpack.unpack 走真实校验解包）：升级覆盖插件树后
 *    <dataPath>/community/preferences.json 逐字节保留；卸载（删插件缓存副本＋运行目录 .main-gen）
 *    允许集合不含 dataPath，执行后用户偏好与其余运行文件原样保留。绝不触碰真实安装与运行目录。
 * 所有子进程用 python3 -B（不写 .pyc），cwd 显式指定并在断言里核实。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const PY = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");

const ROOT = path.join(__dirname, "..", "..");
const PLUGIN_DIR = path.join(ROOT, "plugins", "zcode-token-usage-statusbar");
const VIEW_NAME = "extension-view-community.js";
const BUILD_SCRIPT = path.join("scripts", "build_community_view.py");

/* 社区运行链（桌面链真正参与运行的文件；不含 plugin.json／hooks 等纯登记件） */
const COMMUNITY_PLUGIN_FACE = [
  "extension-community.cjs",
  "community-preferences.cjs", "community-github.cjs", "community-participation.cjs",
  "community-upload.cjs", "community-local.cjs", "community-oauth.cjs",
  "community-auth.cjs", "community-cache.cjs", "community-write.cjs",
];
const COMMUNITY_RUNTIME_CHAIN = ["overlay.js", "domain-market-settings.cjs", ...COMMUNITY_PLUGIN_FACE, VIEW_NAME];

const PREFS_REL = path.join("data", "community", "preferences.json");
const PREFS_BYTES = Buffer.from(
  '{"revision":2,"sidebarVisible":false,"unreadCounts":{"general":3},"futureField":{"nested":[1,2,3]}}\n',
  "utf8",
);

function assertDir(dir, label) {
  assert.ok(fs.existsSync(dir) && fs.statSync(dir).isDirectory(), label + " 必须是存在的目录");
}

/* 显式 cwd 的 python3 -B 子进程；调用方负责断言退出码 */
function runPython(args, cwd, input) {
  assertDir(cwd, "python 子进程 cwd");
  return spawnSync(PY, ["-B", ...args], { cwd, encoding: "utf8", input });
}

/* 提取 deploy_hot.py 的部署分类常量（模块级无副作用，已核实不写任何文件） */
const DEPLOY_CLASSIFY_PY = `
import importlib.util, json, sys
from pathlib import Path
root = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(root))
spec = importlib.util.spec_from_file_location("deploy_hot_audit", root / "scripts" / "deploy_hot.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
names = ("HOT_FILES", "COLD_FILES", "DOMAIN_FILES", "SYNC_ONLY_FILES",
         "PLUGIN_COLD_FILES", "PLUGIN_VIEW_FILES", "NONDEPLOY_FILES", "DEPLOYABLE_FILES")
out = {name: list(getattr(module, name)) for name in names}
out["LEDGER"] = list(module._LEDGER_FILES) + list(module._LEDGER_PLUGIN_ONLY)
print(json.dumps(out, ensure_ascii=False))
`;

/* 读取 sync_plugin 台账与 release_unpack 白名单（纯常量模块，导入无副作用） */
const MANIFEST_AUDIT_PY = `
import importlib.util, json, sys
from pathlib import Path
root = Path(sys.argv[1]).resolve()
def load(name, rel):
    spec = importlib.util.spec_from_file_location(name, root / rel)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module
sp = load("sync_plugin_audit", "sync_plugin.py")
ru = load("release_unpack_audit", "release_unpack.py")
print(json.dumps({
    "FILES": list(sp.FILES),
    "PLUGIN_ONLY": list(sp.PLUGIN_ONLY_FILES),
    "RELEASE_PLUGIN": list(ru.PLUGIN_FILES),
    "ALLOWED": sorted(ru.ALLOWED_FILES),
}, ensure_ascii=False))
`;

/* B：临时沙箱内的升级＋卸载模拟。断言全部通过打印 ALL OK 并退出 0；任何一条失败打印 FAIL 并退出 1。 */
const UPGRADE_SIM_PY = `
import hashlib, json, os, shutil, sys, zipfile
from pathlib import Path
REPO = Path(sys.argv[1]).resolve()
WORK = Path(sys.argv[2]).resolve()
PLUGIN = "zcode-token-usage-statusbar"
PREFIX = "plugins/" + PLUGIN + "/"
failures = []
def check(cond, label):
    print(("PASS " if cond else "FAIL ") + label)
    if not cond:
        failures.append(label)
def sha(data):
    return hashlib.sha256(data).hexdigest()

market_root = WORK / "market-root"      # 假旧版安装（＝marketplace 缓存里的插件副本树）
runtime = WORK / "runtime"              # 假稳定运行目录
data_path = WORK / "data"               # 假 dataPath（用户数据）
prefs_file = data_path / "community" / "preferences.json"

(old_plugin := market_root / PREFIX).mkdir(parents=True)
main_gen = runtime / ".main-gen" / "ready"
main_gen.mkdir(parents=True)
(main_gen / "market.json").write_text('{"group":"market"}', encoding="utf-8")
(runtime / "overlay.js").write_text("// old runtime overlay\\n", encoding="utf-8")
prefs_file.parent.mkdir(parents=True)
prefs_file.write_bytes(PREFS_SNAPSHOT)

(old_plugin / "extension-main.cjs").write_text("// old extension-main\\n", encoding="utf-8")
old_prefs = old_plugin / "community-preferences.cjs"
old_prefs.write_text("// old prefs v0\\n", encoding="utf-8")
old_manifest = {"name": PLUGIN, "version": "1.5.43", "packageLayout": {"schemaVersion": 1, "files": [
    PREFIX + "extension-main.cjs", PREFIX + "community-preferences.cjs"]}}
(old_plugin / ".zcode-plugin").mkdir()
(old_plugin / ".zcode-plugin" / "plugin.json").write_text(json.dumps(old_manifest), encoding="utf-8")

manifest = json.loads((REPO / "plugins" / PLUGIN / ".zcode-plugin" / "plugin.json").read_text(encoding="utf-8"))
version = manifest["version"]
layout_files = manifest["packageLayout"]["files"]
zip_path = WORK / (PLUGIN + "-v" + version + ".zip")
with zipfile.ZipFile(zip_path, "w") as archive:
    for rel in sorted(set(layout_files)):
        source = REPO / rel
        archive.write(str(source), arcname=rel)
payload = zip_path.read_bytes()
release_manifest = {"schemaVersion": 1, "repository": "ByteRax/" + PLUGIN, "version": version,
                    "tag": "v" + version, "pluginId": PLUGIN + "@zusage-marketplace",
                    "asset": {"name": zip_path.name, "size": len(payload), "sha256": sha(payload)}}
manifest_path = WORK / "release-manifest.json"
manifest_path.write_text(json.dumps(release_manifest), encoding="utf-8")

sys.path.insert(0, str(REPO))
import release_unpack
unpacked = WORK / "unpacked"
result = release_unpack.unpack(zip_path, manifest_path, "ByteRax/" + PLUGIN, version, unpacked)
check(result.get("ok") is True, "release_unpack.unpack 全量校验通过并解包")

touched = set()
for rel in layout_files:
    dst = market_root / rel
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(unpacked / rel, dst)
    touched.add(rel)
check(sha(prefs_file.read_bytes()) == sha(PREFS_SNAPSHOT), "升级覆盖插件树后 dataPath 偏好逐字节保留")
check(all(name.startswith(PREFIX) or name in ("LICENSE", "marketplace.json") for name in touched),
      "升级清单全部路径都在插件前缀或包级双文件内（没有任何 dataPath 路径）")
check((market_root / (PREFIX + "extension-view-community.js")).is_file(), "升级后社区视图页就位")
new_manifest = json.loads((market_root / (PREFIX + ".zcode-plugin/plugin.json")).read_text(encoding="utf-8"))
check(any(v.get("id") == "community" for v in new_manifest["extension"]["contributes"]["views"]),
      "升级后 plugin.json 声明 community 视图")

allowed = set(release_unpack.ALLOWED_FILES) | {str(runtime / ".main-gen")}
data_str = str(data_path)
check(all(not a.startswith(data_str + os.sep) and a != data_str for a in allowed),
      "卸载允许集合（ZIP 白名单 ∪ .main-gen）不含 dataPath 路径")
shutil.rmtree(market_root)   # GUI 卸载：清插件缓存副本
shutil.rmtree(main_gen)      # overlay_install.py remove：只清 .main-gen，其余运行文件保留
check(prefs_file.read_bytes() == PREFS_SNAPSHOT, "卸载后 dataPath 偏好逐字节保留")
check(prefs_file.parent.is_dir(), "卸载后 dataPath/community 目录仍在")
check((runtime / "overlay.js").is_file(), "卸载后其余运行文件保留以便重装")
if failures:
    print("FAILED: " + "; ".join(failures))
    sys.exit(1)
print("ALL OK")
`;

test("A.1 构建可复现：两次构建逐字节一致且等于工作树镜像产物；仓库 --check 通过", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fix018-build-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  assert.ok(tmp.startsWith(os.tmpdir()), "沙箱必须落在 os.tmpdir() 下");

  const repo = path.join(tmp, "repo");
  fs.mkdirSync(path.join(repo, "scripts"), { recursive: true });
  fs.cpSync(path.join(ROOT, "src", "community-view"), path.join(repo, "src", "community-view"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, BUILD_SCRIPT), path.join(repo, BUILD_SCRIPT));

  const build = () => {
    const out = path.join(repo, "plugins", "zcode-token-usage-statusbar", VIEW_NAME);
    const result = runPython([path.join(repo, BUILD_SCRIPT)], repo);
    assert.equal(result.status, 0, "构建退出码 0（stderr: " + result.stderr + "）");
    assert.ok(fs.existsSync(out), "构建产物已落盘");
    return fs.readFileSync(out);
  };
  const first = build();
  const second = build();
  assert.ok(first.equals(second), "两次构建逐字节一致");
  const mirror = fs.readFileSync(path.join(PLUGIN_DIR, VIEW_NAME));
  assert.ok(first.equals(mirror), "构建产物与工作树镜像产物逐字节一致");

  const check = runPython([path.join(ROOT, BUILD_SCRIPT), "--check"], ROOT);
  assert.equal(check.status, 0, "工作树内 --check 逐字节一致（stderr: " + check.stderr + "）");
});

test("A.3 两份 plugin.json 完全相等（slots／grants／views），社区文件在三处清单全登记", (t) => {
  const zcode = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, ".zcode-plugin", "plugin.json"), "utf8"));
  const claude = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, ".claude-plugin", "plugin.json"), "utf8"));
  assert.deepEqual(claude, zcode, "两份清单逐键相等");
  assert.deepEqual(claude.slots, zcode.slots, "slots 相等");
  assert.deepEqual(claude.extension.grants, zcode.extension.grants, "grants 相等");
  assert.deepEqual(claude.extension.contributes.views, zcode.extension.contributes.views, "views 相等");

  const audit = runPython(["-", ROOT], ROOT, MANIFEST_AUDIT_PY);
  assert.equal(audit.status, 0, "清单审计子进程退出码 0（stderr: " + audit.stderr + "）");
  const lists = JSON.parse(audit.stdout);
  const pluginFace = [...COMMUNITY_PLUGIN_FACE, VIEW_NAME];
  for (const name of pluginFace) {
    assert.ok(lists.PLUGIN_ONLY.includes(name), name + " 在 sync_plugin.PLUGIN_ONLY_FILES 登记");
    assert.ok(lists.RELEASE_PLUGIN.includes(name), name + " 在 release_unpack.PLUGIN_FILES 登记");
    assert.ok(lists.ALLOWED.includes("plugins/zcode-token-usage-statusbar/" + name),
      name + " 在 release_unpack.ALLOWED_FILES 白名单");
    const rel = "plugins/zcode-token-usage-statusbar/" + name;
    assert.ok(zcode.packageLayout.files.includes(rel), rel + " 在 packageLayout.files 登记");
  }
  for (const name of ["overlay.js", "domain-market-settings.cjs"]) {
    assert.ok(lists.FILES.includes(name), name + " 在 sync_plugin.FILES（根正本）登记");
  }
});

test("A.4 社区运行链文件按 deploy_hot.py 常量分类无遗漏：热／业务域热换／插件冷面／沙箱视图页恰好其一", (t) => {
  const audit = runPython(["-", ROOT], ROOT, DEPLOY_CLASSIFY_PY);
  assert.equal(audit.status, 0, "分类审计子进程退出码 0（stderr: " + audit.stderr + "）");
  const c = JSON.parse(audit.stdout);
  const buckets = {
    "HOT_FILES（渲染层热文件）": c.HOT_FILES,
    "DOMAIN_FILES（主进程业务域整组热换）": c.DOMAIN_FILES,
    "PLUGIN_COLD_FILES（插件缓存面，完全重启生效）": c.PLUGIN_COLD_FILES,
    "PLUGIN_VIEW_FILES（沙箱视图页）": c.PLUGIN_VIEW_FILES,
  };
  const expected = {
    "overlay.js": Object.keys(buckets)[0],
    "domain-market-settings.cjs": Object.keys(buckets)[1],
    [VIEW_NAME]: Object.keys(buckets)[3],
  };
  for (const name of COMMUNITY_PLUGIN_FACE) expected[name] = Object.keys(buckets)[2];

  const allClassified = Object.values(buckets).flat();
  for (const name of COMMUNITY_RUNTIME_CHAIN) {
    const hits = Object.entries(buckets).filter(([, files]) => files.includes(name)).map(([label]) => label);
    assert.equal(hits.length, 1, name + " 恰好落在 " + expected[name] + "（实际: " + hits.join(",") + "）");
    assert.equal(hits[0], expected[name], name + " 的分类与契约一致");
    assert.ok(c.DEPLOYABLE_FILES.includes(name), name + " 可被 deploy_hot --files 点名");
    assert.ok(!c.NONDEPLOY_FILES.includes(name), name + " 不得落入 NONDEPLOY_FILES");
    assert.ok(c.LEDGER.includes(name), name + " 在分发台账（FILES ∪ PLUGIN_ONLY_FILES）");
  }
});

test("B 升级模拟保留偏好：release_unpack 全量校验后覆盖插件树，dataPath 偏好逐字节不变", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fix018-upgrade-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const driver = path.join(tmp, "upgrade_sim.py");
  fs.writeFileSync(driver, "PREFS_SNAPSHOT = bytes(" + JSON.stringify(PREFS_BYTES.toString("latin1")) + ", \"latin1\")\n"
    + UPGRADE_SIM_PY, "utf8");
  const result = runPython([driver, ROOT, tmp], tmp);
  assert.equal(result.status, 0, "升级/卸载模拟全部断言通过（输出:\\n" + result.stdout + result.stderr + "）");
  assert.ok(result.stdout.includes("ALL OK"), "模拟以 ALL OK 收尾");

  /* 节点侧独立复核：沙箱内偏好文件与构造字节完全一致，且 dataPath 目录仍在 */
  const prefs = path.join(tmp, PREFS_REL);
  assert.ok(fs.existsSync(prefs), "dataPath/community/preferences.json 仍在");
  assert.ok(PREFS_BYTES.equals(fs.readFileSync(prefs)), "偏好文件逐字节等于升级前（sidebarVisible/revision/未知字段都在）");
});

test("B 卸载模拟不碰用户数据：允许集合不含 dataPath，执行后偏好与其余运行文件原样", (t) => {
  /* 同一沙箱由上一用例重建即可独立复算；这里直接复用驱动里的卸载断言，节点侧只做结果复核 */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fix018-uninstall-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const driver = path.join(tmp, "uninstall_sim.py");
  fs.writeFileSync(driver, "PREFS_SNAPSHOT = bytes(" + JSON.stringify(PREFS_BYTES.toString("latin1")) + ", \"latin1\")\n"
    + UPGRADE_SIM_PY, "utf8");
  const result = runPython([driver, ROOT, tmp], tmp);
  assert.equal(result.status, 0, "卸载模拟断言通过（输出:\\n" + result.stdout + result.stderr + "）");
  for (const label of [
    "卸载允许集合（ZIP 白名单 ∪ .main-gen）不含 dataPath 路径",
    "卸载后 dataPath 偏好逐字节保留",
    "卸载后 dataPath/community 目录仍在",
    "卸载后其余运行文件保留以便重装",
  ]) {
    assert.ok(result.stdout.includes("PASS " + label), "驱动断言通过: " + label);
  }
});
