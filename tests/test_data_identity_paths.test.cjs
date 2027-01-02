"use strict";
/* D1 身份审计事实锁（RaxBox 改名 R2 · A03）：Node 侧路径解析集合不随品牌／仓库变量变化。
 *
 * 覆盖（prepare/data.md D1「默认零搬迁」）：
 *  - inject-main.cjs 的 CONFIG（脚本同目录，inject-main.cjs:68）与 secondHop
 *    （<home>/.zcode/zcode-token-usage-statusbar/config.json，inject-main.cjs:973）两跳读取：
 *    冲突先到者整段胜出、缺键第二跳补齐、显式 false／空串遮蔽第二跳（inject-main.cjs:987）、
 *    BOM 按损坏跳过（inject-main.cjs:978）、~/$VAR/${VAR}/%VAR% 展开（inject-main.cjs:949-966）。
 *  - resolveHostDbDir 四层链的静态形状（env 双别名→CLI config storage.sessionDbPath→
 *    setting.json dataBaseDir→默认 <home>/.zcode/cli/db）。
 *  - plugin-storage.cjs resolvePluginStorage 跟随宿主存储位置，品牌类 env 不参与。
 *  - 静态源锁：inject-main.cjs 无 getName()/app.name/productName 派生目录；主题根是固定字面量
 *    raxbox-theme（inject-main.cjs:4489）；overlay_install.py 运行目录与 PLUGIN_ID 固定字面量
 *    （overlay_install.py:118-132）。
 * 全程隔离沙箱与临时目录，不触碰真实 ~/.zcode。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const REPO = path.resolve(__dirname, "..");
const INJECT_SOURCE = fs.readFileSync(path.join(REPO, "inject-main.cjs"), "utf8");

/* 与本审计无关的品牌／仓库类环境变量：在场不得改变任何解析结果（D1 主断言）。 */
const BRAND_ENV = {
  RAXBOX_NAME: "RaxBox",
  RAXBOX_REPO: "ByteRax/RaxBox",
  GITHUB_REPOSITORY: "ByteRax/RaxBox",
  npm_package_name: "raxbox",
  ZCODE_APP_NAME: "RaxBox",
};

/* ---------- 从 inject-main.cjs 原文切片加载纯路径函数（真实源码，不复制逻辑） ---------- */
function slice(from, to) {
  const a = INJECT_SOURCE.indexOf(from);
  const b = INJECT_SOURCE.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `切片锚点存在: ${from}`);
  return INJECT_SOURCE.slice(a, b);
}

function loadDbPathFns() {
  const code = slice("function expandDbPathVars", "let DB_FILE = null;");
  const sandbox = {
    path,
    app: { getPath: () => SANDBOX_HOME },
    process: { env: {} },
    fs: { readFileSync: (file) => fs.readFileSync(file, "utf8") },   // 配置全在临时目录：真实读盘
  };
  vm.createContext(sandbox);
  new vm.Script(code, { filename: "inject-main.cjs#db-path" }).runInContext(sandbox);
  return sandbox;
}

let SANDBOX_HOME = "";
function tempRoot(t, label) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "a03-identity-" + label + "-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeCfg(root, rel, obj) {
  let file;
  if (obj === undefined) { file = root; obj = rel; }   // writeCfg(file, obj) 形态
  else file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof obj === "string" ? obj : JSON.stringify(obj), "utf8");
  return file;
}

test("[D1] first hop (script-adjacent CONFIG) wins the whole segment on conflict; second hop only fills missing keys", (t) => {
  const root = tempRoot(t, "conflict");
  const home = path.join(root, "home");
  SANDBOX_HOME = home;
  const first = writeCfg(root, "runtime/config.json", { hosts: { zcode: { db_path: path.join(root, "first 假库.sqlite") } } });
  writeCfg(home, path.join(".zcode", "zcode-token-usage-statusbar", "config.json"),
    { hosts: { zcode: { db_path: path.join(root, "second.sqlite") } } });
  const sb = loadDbPathFns();
  sb.process.env = { HOME: home };
  assert.equal(sb.resolveConfiguredDbPath(first), path.join(root, "first 假库.sqlite"), "两处冲突：先到者整段胜出");
  assert.equal(sb.resolveConfiguredDbPath(""), path.join(root, "second.sqlite"), "无第一跳：第二跳生效");
  // 第一跳存在但没有 hosts.zcode.db_path：第二跳补缺
  const partial = writeCfg(root, "runtime2/config.json", { other: 1 });
  assert.equal(sb.resolveConfiguredDbPath(partial), path.join(root, "second.sqlite"), "缺键由第二跳补齐");
});

test("[D1] explicit false / empty / non-string db_path in first hop shadows the second hop and falls to host db dir", (t) => {
  const root = tempRoot(t, "false");
  const home = path.join(root, "home");
  SANDBOX_HOME = home;
  const second = writeCfg(home, path.join(".zcode", "zcode-token-usage-statusbar", "config.json"),
    { hosts: { zcode: { db_path: path.join(root, "second.sqlite") } } });
  const firstHop = path.join(root, "runtime", "config.json");
  for (const bad of [false, "", "   ", 7, null]) {
    writeCfg(firstHop, { hosts: { zcode: { db_path: bad } } });
    const sb = loadDbPathFns();
    sb.process.env = { HOME: home };
    assert.equal(sb.resolveConfiguredDbPath(firstHop), "", `db_path=${JSON.stringify(bad)} 按先到者整段胜出返回空（回落宿主默认库，不建第二套目录）`);
  }
});

test("[D1] BOM is treated as broken on both hops; expansion supports ~, $VAR, ${VAR}, %VAR%, spaces and CJK", (t) => {
  const root = tempRoot(t, "expand");
  const home = path.join(root, "home");
  SANDBOX_HOME = home;
  const bomFirst = writeCfg(root, "runtime/config.json", "\uFEFF" + JSON.stringify({ hosts: { zcode: { db_path: "/x.sqlite" } } }));
  writeCfg(home, path.join(".zcode", "zcode-token-usage-statusbar", "config.json"),
    { hosts: { zcode: { db_path: "~/带 空格 目 录/a03.sqlite" } } });
  const sb = loadDbPathFns();
  sb.process.env = { HOME: home, A03_DB_DIR: path.join(root, "var 目录"), HOME_BACKUP: home };
  assert.equal(sb.resolveConfiguredDbPath(bomFirst), path.join(home, "带 空格 目 录", "a03.sqlite"),
    "BOM 第一跳按损坏跳过，落到第二跳并展开 ~");
  const secondHop = path.join(home, ".zcode", "zcode-token-usage-statusbar", "config.json");
  for (const [template, label] of [["$A03_DB_DIR/db.sqlite", "$VAR 展开"], ["${A03_DB_DIR}/db.sqlite", "${VAR} 展开"], ["%A03_DB_DIR%/db.sqlite", "%VAR% 展开（Windows 同款）"]]) {
    writeCfg(secondHop, { hosts: { zcode: { db_path: template } } });
    assert.equal(sb.resolveConfiguredDbPath(""), path.join(root, "var 目录", "db.sqlite"), label);
  }
});

test("[D1] brand/repo env vars never change resolution (inject-main two-hop + storage dir)", (t) => {
  const root = tempRoot(t, "brand");
  const home = path.join(root, "home");
  SANDBOX_HOME = home;
  writeCfg(home, path.join(".zcode", "zcode-token-usage-statusbar", "config.json"),
    { hosts: { zcode: { db_path: "~/中文 库/db.sqlite" } } });
  const plain = loadDbPathFns();
  plain.process.env = { HOME: home, USERPROFILE: home };
  const branded = loadDbPathFns();
  branded.process.env = { HOME: home, USERPROFILE: home, ...BRAND_ENV };
  assert.equal(branded.resolveConfiguredDbPath(""), plain.resolveConfiguredDbPath(""));

  const { resolvePluginStorage } = require(path.join(REPO, "plugin-storage.cjs"));
  fs.mkdirSync(path.join(home, ".git"), { recursive: true });
  const dir = path.join(root, "带 空格 存储");
  writeCfg(home, path.join(".zcode", "cli", "config.json"), { storage: { dir } });
  const base = resolvePluginStorage(home, {});
  assert.equal(base, path.join(dir, "cli", "plugins"));
  assert.equal(resolvePluginStorage(home, { ...BRAND_ENV }), base, "品牌 env 不参与存储位置解析");
});

test("[D1] static source lock: no name-derived directories; identity literals frozen", (t) => {
  // inject-main.cjs：CONFIG / ZUSAGE / secondHop / 主题根 / 假密钥全是 HERE（运行目录）或 HOME 固定字面量
  assert.match(INJECT_SOURCE, /const CONFIG = path\.join\(HERE, "config\.json"\);/);
  assert.match(INJECT_SOURCE, /const ZUSAGE = path\.join\(HERE, "zusage\.py"\);/);
  assert.match(INJECT_SOURCE, /const secondHop = path\.join\(home, "\.zcode", "zcode-token-usage-statusbar", "config\.json"\);/);
  assert.match(INJECT_SOURCE, /path\.join\(data, "raxbox-theme"\)/, "主题根固定字面量（inject-main.cjs:4489）");
  assert.match(INJECT_SOURCE, /const QUOTA_SECRETS = path\.join\(HERE, "quota-secrets\.json"\);/);
  assert.doesNotMatch(INJECT_SOURCE, /getName\(|app\.name|productName/, "不允许按应用名派生路径");
  // 注入行与 asar 路径都不读品牌 env
  assert.doesNotMatch(INJECT_SOURCE, /env\.[A-Z_]*RAXBOX|process\.env\.PLUGIN_NAME/);

  // zusage.py：CONFIG_PATH 靠近脚本；第二跳与 req-capture 固定字面量（Python 侧测试另有行为锁）
  const zusageSource = fs.readFileSync(path.join(REPO, "zusage.py"), "utf8");
  assert.match(zusageSource, /CONFIG_PATH = Path\(__file__\)\.parent \/ "config\.json"/);
  assert.match(zusageSource, /Path\.home\(\) \/ "\.zcode" \/ "zcode-token-usage-statusbar" \/ "config\.json"/);
  assert.doesNotMatch(zusageSource, /environ\.get\("RAXBOX|getenv\("RAXBOX/);

  // overlay_install.py：运行目录与市场身份是冻结字面量——改名后一个都不能变
  const overlaySource = fs.readFileSync(path.join(REPO, "plugins", "zcode-token-usage-statusbar", "overlay_install.py"), "utf8");
  assert.match(overlaySource, /return real_home\(\) \/ "\.zcode" \/ "zcode-token-usage-statusbar"/);
  assert.match(overlaySource, /PLUGIN_ID = "zcode-token-usage-statusbar@zusage-marketplace"/);
  assert.match(overlaySource, /MARKETPLACE_ID = "zusage-marketplace"/);

  // resolveHostDbDir 四层链静态形状（env 双别名→CLI config→setting.json→默认）
  assert.match(INJECT_SOURCE, /ZCODE_SESSION_DB_PATH" \|\| k === "ZCODE_SESSION_DB"/);
  assert.match(INJECT_SOURCE, /cfg\.storage && cfg\.storage\.sessionDbPath/);
  assert.match(INJECT_SOURCE, /"\.zcode", "v2", "setting\.json"/);
  assert.match(INJECT_SOURCE, /path\.join\(home, "\.zcode", "cli", "db"\)/);
});
