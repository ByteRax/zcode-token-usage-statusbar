# SnowFX 4.1 · schema-migration

- 等义控制核实：31 键逐键核对，无任何键能表达「AI 联动」或「鼠标扫风」→ 采用候选最小字段 `aiWeatherEnabled:false`、`pointerWindEnabled:false`（33 键）。
- 版本：`snowtale.schema` 1.0.0→**1.1.0**（内容寻址，必须升）；`snowtale` 1.2.5→**1.3.0**；依赖串 `snowtale@1.3.0 → pixi@8.23.0, fx@1.1.0, snowtale.schema@1.1.0`；fx／pixi 未变（无共享接口变更证据，FX 包零 diff）。
- 登记点（全部已同步）：`scripts/theme_pkg.py` PACKAGES、`90-entry.js`（PKG_VERSION 与 `__raxRequire` schema 串）、`15-snow-pack.js` manifest.version、`src/theme-contract.cjs` 与 `src/overlay/05-theme-catalog.js`（版本＋bytes，build 回填）、`plugins/` 副本与 `overlay.js`（`sync_plugin.py` 重建）、测试侧硬编码串（`tests/helpers/theme-pack-load.cjs`、`theme-pack-build`、`theme-pack-scene-host`、`theme-store`、`test_theme_pkg.py`、`overlay-theme-engine-hotswap`）。
- 算法：`theme-contract.cjs` `migrateSettings(schema, value)`＋声明式 `SETTINGS_MIGRATIONS`；落点 `theme-store.cjs` `get(schemas)`（读路径内存补齐，标 `migrated`／`incompatible`）与 `migrate(schemas)`（config 事务、文件锁内对当前字节 CAS 重算后原子写回）；`domain-theme.cjs` `getDoc()` 统一走它（并修掉 readdir 乱序取 schema 的隐患），写回成功才广播，失败 5s 节流重试、原存盘不动；`trialSettings` 按试用锁自己的 schema 迁移（否则加键更新的试用必 fault）。
- 性质：原值全保留；只补 defaults 里缺的键；未知键／非法值→报错并保留原存盘字节；同代幂等；逆迁移只剥取缺省值的新键，非缺省保留并报 `incompatible`；旧包按锁内容寻址配旧 schema，旧校验器读不到新键。
- 回归：`tests/theme-snowfx-41-schema-migration.test.cjs`（旧存盘／损坏／重复迁移／降级／下载失败／缓存不匹配，真 worker 事务）；`python3 -B -m unittest tests.test_theme_pkg tests.test_plugin_package` OK。
