# P 组弱断言 / 未测子项补强补丁（第二轮）

依据 `specs/zcode-resource-performance-kit/delivery/case-matrix-P.md`「测试缺口」第 2、3、4、7、8、9、10 条，在既有两个测试文件内追加 6 个用例（未新增文件、未改任何产品代码）。工作在只读快照内完成，活动工作树未动。

- 补丁：`/tmp/rc-patch-p2-gaps-tests.diff`（unified diff，`git apply` 校验通过，路径头 `a/tests/...` `b/tests/...`）
- 完整文件：`/tmp/rc-patch-p2-gaps-tests/tests/overlay-perf-observe.test.cjs`、`/tmp/rc-patch-p2-gaps-tests/tests/overlay-perf-patches.test.cjs`

## 新增用例与所锁契约

| 文件 | 用例 | 锁定的契约 |
|---|---|---|
| overlay-perf-patches.test.cjs | 场景下限：quiet 单独把面板期下限从 300 抬到 400，关闭当拍回落（P13） | `ZU_PATCH_FLOOR_QUIET_MS=400` 只在 quiet applied 且面板开时经 `zuPatchEffMs` 即时合成（不进 1s 缓存）：开 quiet 后 300ms（paneHold 档）不放行、400ms 放行；关 quiet 后当拍回落 300ms。原「quiet 单独抬 400」只是用例标题，用例体未开 quiet |
| overlay-perf-patches.test.cjs | React 重订阅：退订后再订阅窗口不清零（P11） | throttle 窗口按 store 实例存 WeakMap（`zuPatchMakeThrottleSubscribe` 的 `winOf`）：off → 重新 subscribe → 窗口内 notify 合并（不因重订阅立即放行）、唯一尾随定时器必达；出窗后（`agePerf` 推进 performance.now 墙钟）首通知照常立即 |
| overlay-perf-patches.test.cjs | 外部 lagfix 检测/冲突/迁移全程不调用外部入口、不写外部配置（P15） | 用真实实现（report 分片切片 `zuRcLagfixDetect` + 迁移块）跑行为链：9 个外部 window 入口（`__lagfixObs/__lagfixOff/__lagfixSettings/__lagfixCollect/__lagfixDiag/__lagfixTest/__lagfixDataDir/__lagfixLogStats/__lagfixUpdate`，全部按实现识别名挂计数桩且真值在场）全程零调用；六类检测信号（observer/console/prelude/dom 节点/dom 属性/localStorage）齐、旧设置只读带出；真实信号喂 `zuPatchExternal` → 冲突 deferred；`zuRcMigrateApply` 补丁一律导入为关；`lagfix.settings.v1` 零写入、原样保留 |
| overlay-perf-patches.test.cjs | P16 切预设只写模式与补丁：载荷键不含预算键，切后 thresholds 等原样保留 | 真实 `zuRcSetModeApply`（settings 分片切片）：observe 载荷键 ⊆ {protectionMode, patches, customPatchSnapshot}、补丁全关；custom 载荷键 ⊆ {protectionMode, patches}；balanced 验收前到达即忽略不写；切预设后 `thresholds/collectSec/observations/throttleMs/diagnostics` 逐字段原样（含载荷层与合并结果两层断言） |
| overlay-perf-observe.test.cjs | 帧间隔四档参数化（P01）：16/8.3/6.9/4.2ms 的 P50 与 30s 窗裁剪一致、逐帧序列不混档 | 60/120/144/240Hz 四档：每档 n/max/mean/P50 等于档位、`zuPerfFrameSeries` 逐帧不混档、advance 31s 后 n=0 且 p50=null（真实时间窗裁剪各档一致、无帧不伪造 0）。原矩阵只测 16ms 与 1ms 两点 |
| overlay-perf-observe.test.cjs | 跨 pane / 多窗不串计数（P02/P05）：双 pane 交叉 fireSeq 按会话隔离提交与桶，双窗事件 w 隔离 | 双 pane（不同 sid/testid）交替 fireSeq：`zuPerfCommitHit` 按 sid 分键 → commit 间隔只来自各 pane 自身前后两拍（交叉拍间值 100/1000/200 不入环）、`sessions` 桶 frames 按 sid 各自计数；第二 env（独立 renderer 实例）交叉切会话：`switch` 事件 `w`（winId）两窗不同、`p`/`s`（pane/sid 标识）同窗双 pane 不同、切换记录互不串 |

## 变异验证（快照内改产品源 → 用例红 → 还原绿）

| 变异 | 目标用例 | 结果 |
|---|---|---|
| `05-perf-patches.js`：`ZU_PATCH_FLOOR_QUIET_MS` 400→300 | P13 quiet | 红（仅该用例 fail）→ 还原绿 |
| `05-perf-patches.js`：`wrapped()` 开头插入 `win.last = -1e9`（模拟重订阅清窗） | P11 重订阅 | 红（该用例 + 既有窗口语义用例 11 个 fail）→ 还原绿 |
| `05-resmon-report.js`：`zuRcLagfixDetect` 内调用 `window.__lagfixOff()` | P15 零调用 | 红（仅该用例 fail）→ 还原绿 |
| `05-resmon-settings.js`：observe 载荷塞入 `thresholds: { warnMs: 0 }` | P16 载荷键 | 红（仅该用例 fail）→ 还原绿 |
| `05-perf-observe.js`：`zuPerfCommitHit` 的 `var key = sid || "?"` → `var key = "?"`（跨 pane 合并） | P02/P05 | 红（仅该用例 fail）→ 还原绿 |
| `05-perf-observe.js`：`ZU_PERF_WINDOW_MS` 30000→150（窗口裁剪失效） | P01 四档 | 红（该用例 + 既有窗口用例 7 个 fail）→ 还原绿 |

还原后已 `cmp` 确认四个被变异的产品文件与活动工作树逐字节一致（settings 分片随后另有并行会话的合法改动，见下）。

## 最终测试结果

经看门狗（`--test-reporter=tap`）：`tests/overlay-perf-observe.test.cjs` + `tests/overlay-perf-patches.test.cjs`

```
# tests 95
# pass 95
# fail 0
```

（observe 33→35、patches 56→60。）在活动工作树并行会话更新 `src/overlay/` 后又同步最新分片复跑一遍，仍 95/95。

## 不适用 / 未覆盖条目（引规格原话）

- **P12「搜索 / 导出 / 手动全载放行」——本批不补用例**。实现面：`zuPatchMakeLoadAllGuard`（`src/overlay/05-perf-patches.js:941`）的放行判别只有 `zuPatchShareActiveNow()`（share 4 选择器组 + 点击后 15s 意图位）与行数条件，没有导出/搜索/手动全载的入口判别；VM 级无法为「宿主是否经 loadAllOlder 触发这些入口」编造断言。规格依据（`specs/zcode-resource-performance-kit/phase0/06-patch-port-design.md` 契约表第 7 行原话）：「分享/导出/搜索/手动全载入口标识 | LO:5116 | bigSession 保持拦截即有风险 → unverified 不装」——即宿主入口标识属未验证契约，当前宿主上 bigSession 本就整体 unverified。perf-patches.md §B 的目标行为「分享（share 选择器组＋点击后 15s 意图位）/导出/搜索/明确手动全载放行」中只有分享面已在既有用例直接断言，其余三个入口待宿主验证登记后按真机路径补测（case-matrix-P P12 行已列为 PARTIAL 缺口）。
- **P01 系统睡眠（合盖）**：只能真机验证（case-matrix-P 真机清单原话「手动合盖睡眠再唤醒」），本批只补 Hz 档位参数化。另按矩阵记录：spec/perf-observe.md §H P01 写 ring 上限 3600、实现与测试为 7200，规格漂移留给规格对齐（本补丁不改码）。
- **P15「真实 lagfix 共存 / 卸载链路」**：需安装上游 zcode-lagfix 真机验证（矩阵真机清单），本补丁只补 VM 级零调用桩断言。

## 给主代理的合并提示

- 快照制作后，活动工作树的 `src/overlay/05-resmon-settings.js` 被并行会话推进过一版（顶栏入口文案/`why` 分支，16:35）。本补丁 P16 用的 4 处切片锚点（`var ZU_RC_PATCHES = [`、`function zuRcSetFail(where) {`、`function zuRcSetApply(patch) {`、`function zuRcSetModeApply(mode) {` 及各自结束锚）已在新版文件上一一复核仍唯一存在，且已把最新 `src/overlay/` 同步进快照复跑 95/95 通过。
- 两个测试文件只追加（observe 文件尾部 +78 行、patches 文件尾部 +190 行与 require 行加 `sliceOverlay`），不新增文件、不改产品代码。
