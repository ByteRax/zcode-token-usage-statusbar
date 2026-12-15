'use strict';
/* 账号管家的快照切换 × 团队套餐选择（setting.json 的 team-coding-plan 新式 / legacy 键）：
 * 快照与切换备份随存当前登录家族团队选择的最小还原形态；切换 / 回滚把它写回目标家族的键
 * （按记录形态逐字还原，另一形态清除以免二义）；旧快照 / 备份缺该字段按个人处理（清掉目标家族
 * 的两个团队键）；启动期对账按切换目标（快照 / 备份）还原团队选择，目标读不到时按个人清键。
 * 夹具照抄 tests/account-hub.test.cjs 的 fixture(t) 与 identity()。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function identity(provider, userId, fields = {}) {
  return JSON.stringify({ "oauth:active_provider": provider,
    [`oauth:${provider}:user_info`]: JSON.stringify({ user_id: userId }),
    ...(provider !== "bigmodel" ? { zcodejwttoken: "fixture-session" } : {}), ...fields });
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-account-switch-team-"));
  const home = path.join(root, "desktop");
  const moved = path.join(root, "moved");
  const hostSettings = path.join(home, ".zcode", "v2", "setting.json");
  // 与 account-hub.test.cjs 同款：数据目录放假 HOME 下，execFile 换替身（任何平台都不冷启真实 PowerShell）
  const env = { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_DATA_BASE_DIR: path.join(root, "ignored"), ZUSAGE_ACCOUNTS_DIR: path.join(home, "zusage-accounts") };
  const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  for (const dir of [path.dirname(hostSettings), path.join(moved, ".zcode", "v2")]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123 }));
  fs.writeFileSync(path.join(path.dirname(hostSettings), "credentials.json"), "{}");
  const modules = ["../account-core.cjs", "../account-quota.cjs"];
  for (const m of modules) delete require.cache[require.resolve(m)];
  const aclSpy = t.mock.method(require("child_process"), "execFile", (_program, _args, _options, done) => { done(); });
  t.after(() => {
    aclSpy.mock.restore();
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    for (const m of modules) delete require.cache[require.resolve(m)];
    fs.rmSync(root, { recursive: true, force: true });
  });
  const [core] = modules.map((m) => require(m));
  return { core, hostSettings, moved };
}

/* ---------- 断言辅助 ---------- */
const teamSel = (org, proj, extra = {}) => Object.assign({ kind: "team-coding-plan", organizationId: org, projectId: proj }, extra);
// legacy 值形 = "team-plan:builtin:{fam}-coding-plan:{display}:{org}:{project}"（org/project 两段 URL 编码）
const legacySel = (fam, org, proj) => "team-plan:builtin:" + fam + "-coding-plan:my-team:" + encodeURIComponent(org) + ":" + encodeURIComponent(proj);
const readSetting = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const selOf = (file, fam) => (readSetting(file).providerFamilyConnectionSelections || {})[fam];

/* ---------- 1. captureSnapshot 记录当前家族的团队选择（最小还原形态） ---------- */

test("captureSnapshot records the current family's team selection in its minimal restorable form", (t) => {
  const { core, hostSettings, moved } = fixture(t);
  // 新式键：selection 对象带宿主内部键 productId——快照只存还原所需的最小字段
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, other: 123,
    providerFamilyConnectionSelections: { bigmodel: teamSel("org-a", "proj-a", { productId: "host-internal" }), zai: teamSel("org-z", "proj-z") } }));
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-a"));
  const { id } = core.captureSnapshot();
  assert.deepEqual(core.loadSnapshot(id).teamSelection, { family: "bigmodel", kind: "team-coding-plan", organizationId: "org-a", projectId: "proj-a" });
  assert.equal(JSON.stringify(core.loadSnapshot(id)).includes("host-internal"), false, "宿主内部键不入快照");
  // 未切团队（当前家族两个键都没有）：显式 null
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, other: 123 }));
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("zai", "user-b"));
  const b = core.captureSnapshot();
  assert.equal(core.loadSnapshot(b.id).teamSelection, null);
  // legacy 键：原样整串入快照（不解码）
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, other: 123,
    modelProviderFamilySelectedKeys: { bigmodel: legacySel("bigmodel", "机构 1", "项目/2") } }));
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-c"));
  const c = core.captureSnapshot();
  assert.deepEqual(core.loadSnapshot(c.id).teamSelection, { family: "bigmodel", legacy: legacySel("bigmodel", "机构 1", "项目/2") });
  // setting.json 读不到：字段缺省（序列化后省略，旧快照形状不变）
  fs.rmSync(hostSettings);
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-d"));
  const d = core.captureSnapshot();
  assert.equal(Object.hasOwn(core.loadSnapshot(d.id), "teamSelection"), false);
});

/* ---------- 2. 个人 B → 团队 A：恢复 A 的新式团队选择（同家族，家族字段不动） ---------- */

test("switching from a personal account to a team snapshot restores its new-style selection", (t) => {
  const { core, hostSettings, moved } = fixture(t);
  // A：团队账号，抓快照时 setting 里就是 A 的团队选择
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123,
    providerFamilyConnectionSelections: { bigmodel: teamSel("org-a", "proj-a") } }));
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-a"));
  const { id } = core.captureSnapshot();
  // B：个人账号接管宿主，setting 里没有 bigmodel 的团队键
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123 }));
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-b"));
  core.switchSnapshot(core.loadSnapshot(id));
  const setting = readSetting(hostSettings);
  assert.equal(core.currentAccount().userId, "user-a");
  assert.deepEqual(setting.providerFamilyConnectionSelections.bigmodel, { kind: "team-coding-plan", organizationId: "org-a", projectId: "proj-a" });
  assert.equal(setting.providerFamilyDomain, "bigmodel");   // 同家族切换：家族字段保持原值
  assert.equal(setting.other, 123);
});

/* ---------- 3. 团队 A → 个人 B：bigmodel 两个团队键被删，zai 家族原样保留 ---------- */

test("switching from a team account to a personal snapshot clears only that family's team keys", (t) => {
  const { core, hostSettings, moved } = fixture(t);
  const legacyBigmodel = legacySel("bigmodel", "org-old", "proj-old");
  const legacyZai = legacySel("zai", "org-z", "proj-z");
  // 先在无团队键的 setting 下抓 B 的个人快照（teamSelection=null）
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-b"));
  const { id: bId } = core.captureSnapshot();
  // A 登录期间宿主写入了 bigmodel 的团队选择（新式 + legacy），zai 家族的团队键也在盘上
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123,
    providerFamilyConnectionSelections: { bigmodel: teamSel("org-a", "proj-a"), zai: teamSel("org-z", "proj-z") },
    modelProviderFamilySelectedKeys: { bigmodel: legacyBigmodel, zai: legacyZai } }));
  // B 个人登录，但 setting 仍是 A 的团队选择——正是要修的「跨账号串用团队项目」场景
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-b"));
  core.switchSnapshot(core.loadSnapshot(bId));
  const setting = readSetting(hostSettings);
  assert.equal(core.currentAccount().userId, "user-b");
  // 目标家族（bigmodel）的两个团队键都被删；另一个家族（zai）的团队键原样保留
  assert.equal(setting.providerFamilyConnectionSelections.bigmodel, undefined);
  assert.equal(setting.modelProviderFamilySelectedKeys.bigmodel, undefined);
  assert.deepEqual(setting.providerFamilyConnectionSelections.zai, { kind: "team-coding-plan", organizationId: "org-z", projectId: "proj-z" });
  assert.equal(setting.modelProviderFamilySelectedKeys.zai, legacyZai);
  assert.equal(setting.providerFamilyDomain, "bigmodel");   // 同家族：家族字段原值，仅团队键被清
  assert.equal(setting.other, 123);
});

/* ---------- 4. 旧快照（没有 teamSelection 字段）：按个人处理，清掉目标家族的团队键 ---------- */

test("an old snapshot without teamSelection is treated as personal: the target family's team keys are cleared", (t) => {
  const { core, hostSettings, moved } = fixture(t);
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123,
    providerFamilyConnectionSelections: { bigmodel: teamSel("org-a", "proj-a") } }));
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-a"));
  // 旧版快照：手工构造，只有 credentials 字段
  fs.mkdirSync(core.STORE_DIR, { recursive: true });
  fs.writeFileSync(core.snapPath("old-snap"), JSON.stringify({ credentials: identity("bigmodel", "user-old") }));
  core.switchSnapshot(core.loadSnapshot("old-snap"));
  const setting = readSetting(hostSettings);
  assert.equal(core.currentAccount().userId, "user-old");
  // 宁可让用户重新选一次团队，也不能把 A 的团队项目串给旧快照的账号：父对象删空即移除
  assert.equal(setting.providerFamilyConnectionSelections, undefined);
  assert.equal(setting.modelProviderFamilySelectedKeys, undefined);
  assert.equal(setting.providerFamilyDomain, "bigmodel");
  assert.equal(setting.other, 123);
});

/* ---------- 5. 回滚（readLastBackup → switchSnapshot）：团队选择恢复为切换前 A 的 ---------- */

test("rollback via readLastBackup restores the team selection captured before the switch", (t) => {
  const { core, hostSettings, moved } = fixture(t);
  // A 的团队快照（A 登录时 setting 里是 A 的团队选择，带宿主内部键 productId）
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123,
    providerFamilyConnectionSelections: { bigmodel: teamSel("org-a", "proj-a", { productId: "host-internal" }) } }));
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-a"));
  core.captureSnapshot();   // A 的团队快照（A 登录时 setting 里是 A 的团队选择）
  // B 的个人快照（抓快照时 setting 无团队键 → teamSelection=null）
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123 }));
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-b"));
  const bId = core.captureSnapshot().id;
  // 切换发生时 A 还在宿主上：凭据是 A、setting 仍是 A 的团队选择（没人清过它）——切换的备份捕获的就是这份
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-a"));
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123,
    providerFamilyConnectionSelections: { bigmodel: teamSel("org-a", "proj-a", { productId: "host-internal" }) } }));
  core.switchSnapshot(core.loadSnapshot(bId));
  assert.equal(core.currentAccount().userId, "user-b");
  assert.equal(selOf(hostSettings, "bigmodel"), undefined, "切到 B：A 的团队键被清掉");
  // 备份随存切换前（A 登录时）的团队选择最小形态；多出的字段不影响 hasLastBackup 的指纹判定
  const backup = core.readLastBackup();
  assert.deepEqual(backup.teamSelection, { family: "bigmodel", kind: "team-coding-plan", organizationId: "org-a", projectId: "proj-a" });
  assert.equal(core.hasLastBackup(), true);
  // 回滚：备份作为 switchSnapshot 的 target，团队选择随之写回
  core.switchSnapshot(core.readLastBackup());
  assert.equal(core.currentAccount().userId, "user-a");
  assert.deepEqual(selOf(hostSettings, "bigmodel"), { kind: "team-coding-plan", organizationId: "org-a", projectId: "proj-a" });
  assert.equal(readSetting(hostSettings).providerFamilyDomain, "bigmodel");
  assert.equal(readSetting(hostSettings).other, 123);
});

/* ---------- 6. legacy 形态逐字还原 + 清掉另一形态的同家族键以免二义 ---------- */

test("a legacy team selection is restored verbatim and the new-style key of that family is cleared", (t) => {
  const { core, hostSettings, moved } = fixture(t);
  const legacyA = legacySel("bigmodel", "机构 A", "项目/A");
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123,
    modelProviderFamilySelectedKeys: { bigmodel: legacyA } }));
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-a"));
  const { id } = core.captureSnapshot();
  assert.deepEqual(core.loadSnapshot(id).teamSelection, { family: "bigmodel", legacy: legacyA });
  // B 接管后宿主写的是 B 的新式团队选择：切回 A（legacy 形态）必须逐字还原 legacy、清掉新式键
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123,
    providerFamilyConnectionSelections: { bigmodel: teamSel("org-b", "proj-b") } }));
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-b"));
  core.switchSnapshot(core.loadSnapshot(id));
  const setting = readSetting(hostSettings);
  assert.equal(core.currentAccount().userId, "user-a");
  assert.equal(setting.modelProviderFamilySelectedKeys.bigmodel, legacyA);
  assert.equal(setting.providerFamilyConnectionSelections, undefined);   // 只剩被清空的 bigmodel 键：父对象移除
  assert.equal(setting.other, 123);
});

/* ---------- 7. 失败回滚：setting.json 写盘被拦 → 原登录态已保留，团队选择保持切换前内容 ---------- */

test("a failed setting write keeps the pre-switch team selection intact", (t) => {
  const { core, hostSettings, moved } = fixture(t);
  // 切换前的 selection 带宿主内部键 productId：快照的最小形态与盘上不同，这次切换必然要写 setting.json
  const beforeText = JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123,
    providerFamilyConnectionSelections: { bigmodel: teamSel("org-a", "proj-a", { productId: "host-internal" }) } });
  fs.writeFileSync(hostSettings, beforeText);
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-a"));
  const { id } = core.captureSnapshot();   // A 的团队快照
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-b"));   // 当前登录是个人 B
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === hostSettings) throw new Error("fixture: blocked settings write");
    return rename(from, to);
  });
  assert.throws(() => core.switchSnapshot(core.loadSnapshot(id)), /原登录态已保留/);
  mock.mock.restore();
  // setting.json 逐字节保持切换前的内容（没有被部分写入），凭据仍是 B
  assert.equal(fs.readFileSync(hostSettings, "utf8"), beforeText);
  assert.equal(core.currentAccount().userId, "user-b");
});

/* ---------- 8. 启动期对账：补 providerFamilyDomain，并按切换目标还原团队选择 ---------- */

test("reconcileLastSwitch clears the target family's team keys when the target cannot be read", (t) => {
  const { core, hostSettings, moved } = fixture(t);
  const second = identity("zai", "user-z");
  fs.writeFileSync(core.CREDENTIALS_FILE, second);
  const targetKey = core.accountKeyOf(core.readChannel(JSON.parse(second)));
  // 家族不一致（setting=bigmodel、登录=zai）且两个家族的团队键都在盘上；待决记录没有 mode/id（读不到目标）
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123,
    providerFamilyConnectionSelections: { zai: teamSel("org-z", "proj-z") },
    modelProviderFamilySelectedKeys: { bigmodel: legacySel("bigmodel", "org-b", "proj-b") } }));
  core.writeLastSwitch({ state: "pending", at: 1, targetKey });
  assert.deepEqual(core.reconcileLastSwitch(), { interrupted: true, repaired: true });
  const setting = readSetting(hostSettings);
  assert.equal(setting.providerFamilyDomain, "zai");   // 家族补齐
  // 目标读不到 → 按个人处理：清掉目标家族（zai）的团队键；另一家族（bigmodel）的键原样保留
  assert.equal(setting.providerFamilyConnectionSelections, undefined);
  assert.equal(setting.modelProviderFamilySelectedKeys.bigmodel, legacySel("bigmodel", "org-b", "proj-b"));
  assert.equal(setting.other, 123);
  assert.deepEqual([core.readLastSwitch().state, core.readLastSwitch().outcome], ["done", "repaired"]);
});

/* ---------- 9. 对账按快照还原团队选择：凭据已写、setting.json 未写就中断的现场 ---------- */

test("reconcileLastSwitch restores the target snapshot's team selection after an interrupted switch", (t) => {
  const { core, hostSettings, moved } = fixture(t);
  // A 的团队快照（抓快照时 setting 里是 A 的团队选择）
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123,
    providerFamilyConnectionSelections: { bigmodel: teamSel("org-a", "proj-a") } }));
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-a"));
  const { id } = core.captureSnapshot();
  // 中断现场：凭据已是 A（写盘过了凭据这一步），setting.json 还是上一个账号的团队选择、家族字段也没同步
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "zai", other: 123,
    providerFamilyConnectionSelections: { bigmodel: teamSel("org-old", "proj-old") } }));
  const targetKey = core.accountKeyOf(core.readChannel(JSON.parse(identity("bigmodel", "user-a"))));
  core.writeLastSwitch({ state: "pending", at: 1, mode: "switch", id, targetKey });
  assert.deepEqual(core.reconcileLastSwitch(), { interrupted: true, repaired: true });
  const setting = readSetting(hostSettings);
  assert.equal(setting.providerFamilyDomain, "bigmodel");
  assert.deepEqual(setting.providerFamilyConnectionSelections.bigmodel, { kind: "team-coding-plan", organizationId: "org-a", projectId: "proj-a" });
  assert.equal(setting.other, 123);
});

/* ---------- 10. 对账（回滚模式）按备份还原团队选择 ---------- */

test("reconcileLastSwitch in rollback mode restores the backup's team selection", (t) => {
  const { core, hostSettings, moved } = fixture(t);
  const target = identity("bigmodel", "user-a");
  fs.writeFileSync(core.CREDENTIALS_FILE, target);
  fs.mkdirSync(core.BACKUP_DIR, { recursive: true });
  fs.writeFileSync(core.BACKUP_FILE, JSON.stringify({ credentials: target,
    teamSelection: { family: "bigmodel", kind: "team-coding-plan", organizationId: "org-a", projectId: "proj-a" } }));
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123,
    providerFamilyConnectionSelections: { bigmodel: teamSel("org-other", "proj-other") } }));
  const targetKey = core.accountKeyOf(core.readChannel(JSON.parse(target)));
  core.writeLastSwitch({ state: "pending", at: 1, mode: "rollback", id: null, targetKey });
  assert.deepEqual(core.reconcileLastSwitch(), { interrupted: true, repaired: true });
  assert.deepEqual(selOf(hostSettings, "bigmodel"), { kind: "team-coding-plan", organizationId: "org-a", projectId: "proj-a" });
});

/* ---------- 11. 新式还原时清掉同家族的 legacy 键（两键并存会二义） ---------- */

test("restoring a new-style team selection clears the same family's legacy key", (t) => {
  const { core, hostSettings, moved } = fixture(t);
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123,
    providerFamilyConnectionSelections: { bigmodel: teamSel("org-a", "proj-a") } }));
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-a"));
  const { id } = core.captureSnapshot();
  // 切换前盘上两键并存（B 的新式 + 上一位留下的 legacy）：还原 A 的新式形态后 legacy 键必须被清
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123,
    providerFamilyConnectionSelections: { bigmodel: teamSel("org-b", "proj-b") },
    modelProviderFamilySelectedKeys: { bigmodel: legacySel("bigmodel", "org-old", "proj-old") } }));
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-b"));
  core.switchSnapshot(core.loadSnapshot(id));
  const setting = readSetting(hostSettings);
  assert.deepEqual(setting.providerFamilyConnectionSelections.bigmodel, { kind: "team-coding-plan", organizationId: "org-a", projectId: "proj-a" });
  assert.equal(setting.modelProviderFamilySelectedKeys, undefined);
  assert.equal(setting.other, 123);
});

/* ---------- 12. 快照里的团队选择属于另一家族：不写入目标家族的键（按个人处理） ---------- */

test("a snapshot team selection recorded for another family is not applied", (t) => {
  const { core, hostSettings, moved } = fixture(t);
  fs.mkdirSync(core.STORE_DIR, { recursive: true });
  fs.writeFileSync(core.snapPath("x-fam"), JSON.stringify({ credentials: identity("bigmodel", "user-x"),
    teamSelection: { family: "zai", kind: "team-coding-plan", organizationId: "org-z", projectId: "proj-z" } }));
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123,
    providerFamilyConnectionSelections: { bigmodel: teamSel("org-b", "proj-b"), zai: teamSel("org-z", "proj-z") } }));
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-b"));
  core.switchSnapshot(core.loadSnapshot("x-fam"));
  const setting = readSetting(hostSettings);
  assert.equal(core.currentAccount().userId, "user-x");
  assert.equal(setting.providerFamilyConnectionSelections.bigmodel, undefined, "家族不符的记录不得写进目标家族的键");
  assert.deepEqual(setting.providerFamilyConnectionSelections.zai, { kind: "team-coding-plan", organizationId: "org-z", projectId: "proj-z" });
});
