const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { sliceInject } = require('./helpers/overlay-extract.cjs');

// issue #279 查漏补缺：dbDir() 镜像宿主 agent 会话库解析（v3.17.1
// onboarding/localUsageEvidence.resolveAgentSessionDbPath：写库方 agent 不消费
// dataBaseDir）——env ZCODE_SESSION_DB_PATH/ZCODE_SESSION_DB（双别名键序取后）>
// ~/.zcode/cli/config.json 的 storage.sessionDbPath > dataBaseDir 迁移目录
// （库存在才用，3.17.x 兼容）> ~/.zcode/cli/db。issue #294 补两库并存的新鲜度
// 仲裁：候选 db.sqlite/-wal 最新 mtime 落后 HOME 默认库即回落（-shm 不算）。
// 切出「db 活动戳」整段跑各分支。
// dbStamp 随常驻查询泵迁入 domain-stats-pump.cjs（只用 dbFile / path / fs）：切片拼在内核段后面
const block = sliceInject('/* db 活动戳', '/* 远端粘性标记、待重试表与身份→目标键映射是常驻查询泵域的状态')   // 结束锚原是「/* 远端状态按」
  + '\n' + sliceInject('function dbStamp() {', '\n/* 远端状态按 (sid, workspaceIdentity) 隔离', { file: 'domain-stats-pump.cjs' });

function makeHome(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-dbdir-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, 'home');
  fs.mkdirSync(path.join(home, '.zcode', 'v2'), { recursive: true });
  fs.mkdirSync(path.join(home, '.zcode', 'cli'), { recursive: true });
  return { base, home };
}

function writeJson(file, value, { bom = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = typeof value === 'string' ? value : JSON.stringify(value);
  fs.writeFileSync(file, bom ? '\uFEFF' + body : body);
}

function touchDb(base) {
  const db = path.join(base, '.zcode', 'cli', 'db', 'db.sqlite');
  fs.mkdirSync(path.dirname(db), { recursive: true });
  fs.writeFileSync(db, '');
  return db;
}

// statPaths 记录 dbStamp 实际探测的文件路径，证明监听/活动戳跟随解析后的目录；
// mtimes 按绝对路径覆盖 statSync 返回的 mtimeMs（新鲜度仲裁用），缺省仍为 42
function runBlock({ env = {}, home = '/fake-home', configPath = '', statPaths, mtimes } = {}) {
  const sandbox = vm.createContext({
    process: { env },
    path,
    CONFIG: configPath,
    fs: {
      existsSync: (p) => fs.existsSync(p),
      readFileSync: (p, enc) => fs.readFileSync(p, enc),
      statSync: (p) => {
        if (statPaths) statPaths.push(String(p));
        return { mtimeMs: (mtimes && mtimes[String(p)]) ?? 42 };
      },
    },
    app: { getPath: (name) => (name === 'home' ? home : '/fake-' + name) },
    LOG: () => {},
  });
  vm.runInContext(block + '\nthis.__api = { dbFile, dbDir, dbStamp, resolveHostDbDir, resolveConfiguredDbPath };', sandbox);
  return sandbox.__api;
}

test('默认无任何配置：回落 <home>/.zcode/cli/db', (t) => {
  const { home } = makeHome(t);
  const api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home } });
  assert.equal(api.resolveHostDbDir(), path.join(home, '.zcode', 'cli', 'db'));
});

test('env ZCODE_SESSION_DB_PATH 显式库路径最高优先', (t) => {
  const { base, home } = makeHome(t);
  const db = touchDb(base);
  const api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_SESSION_DB_PATH: db } });
  assert.equal(api.resolveHostDbDir(), path.dirname(db));
});

test('env 双别名按 env 键序取后者（宿主 adapter 赋值序同款）', (t) => {
  const { base, home } = makeHome(t);
  const db = touchDb(path.join(base, 'a'));
  const db2 = touchDb(path.join(base, 'b'));
  const api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_SESSION_DB_PATH: db, ZCODE_SESSION_DB: db2 } });
  assert.equal(api.resolveHostDbDir(), path.dirname(db2));
  const api2 = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_SESSION_DB: db2, ZCODE_SESSION_DB_PATH: db } });
  assert.equal(api2.resolveHostDbDir(), path.dirname(db));
});

test('env 双别名后值为空白：弃用整个 env 来源（宿主 pickEnvSessionDbPath 同款）', (t) => {
  const { base, home } = makeHome(t);
  const db = touchDb(base);
  // 空串（非空白）才能区分新旧语义：旧「跳过 falsy 取前非空」会回读 db 目录
  let api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_SESSION_DB_PATH: db, ZCODE_SESSION_DB: '' } });
  assert.equal(api.resolveHostDbDir(), path.join(home, '.zcode', 'cli', 'db'));
  api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_SESSION_DB_PATH: db, ZCODE_SESSION_DB: '  ' } });
  assert.equal(api.resolveHostDbDir(), path.join(home, '.zcode', 'cli', 'db'));
});

test('env ~/ 展开为 home，相对值忽略回落', (t) => {
  const { home } = makeHome(t);
  const api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_SESSION_DB_PATH: '~/custom/db.sqlite' } });
  assert.equal(api.resolveHostDbDir(), path.join(home, 'custom'));
  const api2 = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_SESSION_DB_PATH: 'relative/db.sqlite' } });
  assert.equal(api2.resolveHostDbDir(), path.join(home, '.zcode', 'cli', 'db'));
});

test('~/.zcode/cli/config.json 的 storage.sessionDbPath 次优先', (t) => {
  const { home } = makeHome(t);
  writeJson(path.join(home, '.zcode', 'cli', 'config.json'), { storage: { sessionDbPath: '~/custom/db.sqlite' } });
  const api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home } });
  assert.equal(api.resolveHostDbDir(), path.join(home, 'custom'));
});

test('CLI config 损坏/相对值不致命，继续回落', (t) => {
  const { home } = makeHome(t);
  writeJson(path.join(home, '.zcode', 'cli', 'config.json'), '{broken');
  let api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home } });
  assert.equal(api.resolveHostDbDir(), path.join(home, '.zcode', 'cli', 'db'));
  writeJson(path.join(home, '.zcode', 'cli', 'config.json'), { storage: { sessionDbPath: 'relative/db.sqlite' } });
  api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home } });
  assert.equal(api.resolveHostDbDir(), path.join(home, '.zcode', 'cli', 'db'));
});

test('dataBaseDir 迁移目录：库存在才用（3.17.x 兼容），无库回落 HOME', (t) => {
  const { base, home } = makeHome(t);
  const migrated = path.join(base, 'migrated');
  writeJson(path.join(home, '.zcode', 'v2', 'setting.json'), { dataBaseDir: migrated });
  let api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home } });
  assert.equal(api.resolveHostDbDir(), path.join(home, '.zcode', 'cli', 'db'));
  const db = touchDb(migrated);
  api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home } });
  assert.equal(api.resolveHostDbDir(), path.dirname(db));
});

test('ZCODE_DATA_BASE_DIR env 作为迁移标记同样走存在性分支；setting.json 优先', (t) => {
  const { base, home } = makeHome(t);
  const migrated = path.join(base, 'migrated');
  // 无库时 env 迁移标记不命中（存在性分支负例）
  let api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_DATA_BASE_DIR: migrated } });
  assert.equal(api.resolveHostDbDir(), path.join(home, '.zcode', 'cli', 'db'));
  const db = touchDb(migrated);
  api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_DATA_BASE_DIR: migrated } });
  assert.equal(api.resolveHostDbDir(), path.dirname(db));
  // setting.json 优先于 env 迁移标记
  writeJson(path.join(home, '.zcode', 'v2', 'setting.json'), { dataBaseDir: migrated });
  const other = path.join(base, 'other');
  const db2 = touchDb(other);
  const api2 = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_DATA_BASE_DIR: other } });
  assert.equal(api2.resolveHostDbDir(), path.dirname(db));
});

test('setting.json 相对/波浪号 dataBaseDir 不入存在性分支', (t) => {
  const { home } = makeHome(t);
  writeJson(path.join(home, '.zcode', 'v2', 'setting.json'), { dataBaseDir: 'relative/dir' });
  let api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home } });
  assert.equal(api.resolveHostDbDir(), path.join(home, '.zcode', 'cli', 'db'));
  writeJson(path.join(home, '.zcode', 'v2', 'setting.json'), { dataBaseDir: '~/abs-sub' });
  api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home } });
  assert.equal(api.resolveHostDbDir(), path.join(home, '.zcode', 'cli', 'db'));
});

test('setting.json 带 UTF-8 BOM 仍能读出 dataBaseDir；损坏不连累 env 迁移标记', (t) => {
  const { base, home } = makeHome(t);
  const migrated = path.join(base, 'migrated');
  const db = touchDb(migrated);
  writeJson(path.join(home, '.zcode', 'v2', 'setting.json'), { dataBaseDir: migrated }, { bom: true });
  const api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home } });
  assert.equal(api.resolveHostDbDir(), path.dirname(db));
  writeJson(path.join(home, '.zcode', 'v2', 'setting.json'), '{broken');
  const api2 = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_DATA_BASE_DIR: migrated } });
  assert.equal(api2.resolveHostDbDir(), path.dirname(db));
});

test('issue #294 陈旧迁移库仲裁：候选落后 HOME 默认库即回落', (t) => {
  const { base, home } = makeHome(t);
  const migrated = path.join(base, 'migrated');
  const migDb = touchDb(migrated);
  const homeDb = touchDb(home);
  const mtimes = { [migDb]: 1_700_000_000, [homeDb]: 1_700_001_000 };
  writeJson(path.join(home, '.zcode', 'v2', 'setting.json'), { dataBaseDir: migrated });
  const api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home }, mtimes });
  assert.equal(api.resolveHostDbDir(), path.join(home, '.zcode', 'cli', 'db'));
});

test('候选仅 -wal 更新也算持续写入：仍采纳迁移目录（#279 两库并存）', (t) => {
  const { base, home } = makeHome(t);
  const migrated = path.join(base, 'migrated');
  const migDb = touchDb(migrated);
  const homeDb = touchDb(home);
  const mtimes = {
    [migDb]: 1_700_000_000,
    [migDb + '-wal']: 1_700_002_000,
    [homeDb]: 1_700_001_000,
  };
  writeJson(path.join(home, '.zcode', 'v2', 'setting.json'), { dataBaseDir: migrated });
  const api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home }, mtimes });
  assert.equal(api.resolveHostDbDir(), path.dirname(migDb));
});

test('-shm 更新不算写入：仅 -shm 新的候选仍视为陈旧', (t) => {
  const { base, home } = makeHome(t);
  const migrated = path.join(base, 'migrated');
  const migDb = touchDb(migrated);
  const homeDb = touchDb(home);
  const mtimes = {
    [migDb]: 1_700_000_000,
    [migDb + '-shm']: 1_700_003_000,
    [homeDb]: 1_700_001_000,
  };
  writeJson(path.join(home, '.zcode', 'v2', 'setting.json'), { dataBaseDir: migrated });
  const api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home }, mtimes });
  assert.equal(api.resolveHostDbDir(), path.join(home, '.zcode', 'cli', 'db'));
});

test('新鲜度恰等：按 >= 语义仍采纳候选（与旧存在性行为连续）', (t) => {
  const { base, home } = makeHome(t);
  const migrated = path.join(base, 'migrated');
  const migDb = touchDb(migrated);
  const homeDb = touchDb(home);
  const mtimes = { [migDb]: 1_700_000_000, [homeDb]: 1_700_000_000 };
  writeJson(path.join(home, '.zcode', 'v2', 'setting.json'), { dataBaseDir: migrated });
  const api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home }, mtimes });
  assert.equal(api.resolveHostDbDir(), path.dirname(migDb));
});

test('显式 env 来源不经仲裁：指定较旧库仍原样返回（规格产品规则 5）', (t) => {
  const { base, home } = makeHome(t);
  const migrated = path.join(base, 'migrated');
  const migDb = touchDb(migrated);
  const homeDb = touchDb(home);
  const mtimes = { [migDb]: 1_700_000_000, [homeDb]: 1_700_001_000 };
  const api = runBlock({
    env: { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_SESSION_DB_PATH: migDb },
    mtimes,
  });
  assert.equal(api.resolveHostDbDir(), path.dirname(migDb));
});

test('显式 CLI config 来源不经仲裁：指定较旧库仍原样返回', (t) => {
  const { base, home } = makeHome(t);
  const migrated = path.join(base, 'migrated');
  const migDb = touchDb(migrated);
  const homeDb = touchDb(home);
  const mtimes = { [migDb]: 1_700_000_000, [homeDb]: 1_700_001_000 };
  writeJson(path.join(home, '.zcode', 'cli', 'config.json'), { storage: { sessionDbPath: migDb } });
  const api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home }, mtimes });
  assert.equal(api.resolveHostDbDir(), path.dirname(migDb));
});

test('ZCODE_DATA_BASE_DIR env 候选同走新鲜度仲裁', (t) => {
  const { base, home } = makeHome(t);
  const migrated = path.join(base, 'migrated');
  const migDb = touchDb(migrated);
  const homeDb = touchDb(home);
  const mtimes = { [migDb]: 1_700_000_000, [homeDb]: 1_700_001_000 };
  const api = runBlock({
    env: { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_DATA_BASE_DIR: migrated },
    mtimes,
  });
  assert.equal(api.resolveHostDbDir(), path.join(home, '.zcode', 'cli', 'db'));
});

test('dbStamp 探测解析后目录下的 db.sqlite/-wal/-shm', (t) => {
  const { base, home } = makeHome(t);
  const db = touchDb(base);
  const statPaths = [];
  const api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_SESSION_DB_PATH: db }, statPaths });
  assert.equal(api.dbStamp(), 42);
  assert.deepEqual(statPaths, ['db.sqlite', 'db.sqlite-wal', 'db.sqlite-shm']
    .map((f) => path.join(path.dirname(db), f)));
});

test('hosts.zcode.db_path 覆盖：两跳优先序、空值遮蔽、~/ 与 $VAR 展开及自定义库文件名 dbStamp 探测', (t) => {
  const { base, home } = makeHome(t);
  const scriptCfg = path.join(base, 'runtime', 'config.json');
  const dataCfg = path.join(home, '.zcode', 'zcode-token-usage-statusbar', 'config.json');
  const customA = path.join(base, 'a', 'usage.sqlite');
  const customB = path.join(base, 'b', 'custom.db');

  // 仅第二跳（标准运行目录）配置生效，且自定义库文件名进入 dbStamp 探测
  writeJson(dataCfg, { hosts: { zcode: { db_path: customB } } });
  const statPaths = [];
  let api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home }, configPath: scriptCfg, statPaths });
  assert.equal(api.dbFile(), customB);
  assert.equal(api.dbDir(), path.dirname(customB));
  assert.equal(api.resolveHostDbDir(), path.join(home, '.zcode', 'cli', 'db'));
  assert.equal(api.dbStamp(), 42);
  assert.deepEqual(statPaths, ['custom.db', 'custom.db-wal', 'custom.db-shm']
    .map((f) => path.join(path.dirname(customB), f)));

  // 第一跳（脚本同目录 CONFIG）优先于第二跳
  writeJson(scriptCfg, { hosts: { zcode: { db_path: customA } } });
  api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home }, configPath: scriptCfg });
  assert.equal(api.dbFile(), customA);
  assert.equal(api.dbDir(), path.dirname(customA));

  // 第一跳 zcode 空对象或空 db_path 遮蔽第二跳，回落默认宿主解析
  writeJson(scriptCfg, { hosts: { zcode: { db_path: '' } } });
  api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home }, configPath: scriptCfg });
  assert.equal(api.dbFile(), path.join(home, '.zcode', 'cli', 'db', 'db.sqlite'));

  // ~/ 与 $VAR 展开
  writeJson(scriptCfg, { hosts: { zcode: { db_path: '$CUSTOM_ROOT/sub/usage.sqlite' } } });
  api = runBlock({ env: { ZCODE_DESKTOP_HOME_DIR: home, CUSTOM_ROOT: path.join(home, 'envdir') }, configPath: scriptCfg });
  assert.equal(api.dbFile(), path.join(home, 'envdir', 'sub', 'usage.sqlite'));
});
