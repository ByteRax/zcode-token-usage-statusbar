# tests/fixtures/theme-pkg/

`scripts/theme_pkg.py` 与 `tests/test_theme_pkg.py` 的夹具树（specs/theme-on-demand.md §3、§13）。

| 路径 | 用途 |
|---|---|
| `fixture-rain/*.js` | `fixture.rain@1.0.0` 测试主题包源码（deps：`pixi@8.23.0`＋`fx@1.0.1`），验证共享依赖拓扑与 §3.3 入口导出面 |
| `stub-pixi/00-stub-pixi.js` | `pixi@8.23.0` 假替身（11 名导出的桩），测试装载时按 `pixi@8.23.0` 注册 |
| `stub-fx/00-stub-fx.js` | `fx@1.0.1` 假替身（3 名导出的桩），测试装载时按 `fx@1.0.1` 注册 |
| `fakeroot/` | 一个最小仓库根：带 `src/theme-engine/`（fx 夹具层）、`src/theme-pack/snowtale/`、`src/overlay/` 主题分片、存储/资产桩、两份 `plugin.json`；供 build／catalog／sign／dry-run／resident／release-inputs 全链演练（T27） |
| `pkg-loader.cjs` | 主题包装载器（node vm）：空沙箱求值工厂、逐包注册依赖（冻结导出）、记录 require 拓扑、执行 activate 探针；只被 `tests/test_theme_pkg.py` 以子进程调用 |

规则：夹具源码不得引用任何真实仓库闭包名；`fakeroot/` 内不得出现 Pixi 标记子串与雪专属标记子串
（`zuSnowCreateSimulation`、`raxCreateSnowTaleScene`），否则 `release-inputs` 用例自相矛盾。
