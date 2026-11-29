# P06 / P08 测试缺口补强（只改测试，未动产品代码）

补丁：`/tmp/rc-patch-p-gaps-tests.diff`（unified diff，头为 `a/tests/…` / `b/tests/…`，可 `git apply`；已在活动工作树的干净副本上 `patch -p1 --dry-run` 通过且应用结果与 `/tmp/rc-patch-p-gaps-tests/` 下两份完整文件逐字节一致）。
改动的文件只有两个测试文件；活动工作树全程未动，全部工作在只读快照完成。未运行 sync_plugin.py / deploy_hot.py / resmon_*，未连接 9229/9333/9334/9335。

## 新增用例（5 个）

### overlay-perf-observe.test.cjs（26 → 29 例）

1. **补页差分分类（P06）**——锁差分口径的真实契约：首次采集只建 `firstRowId` 基线、不记事件；首行 id 无变化（对应「resolve 回来行数没变」与「reject 且无 DOM 变化」在差分层不可观测）不产生事件；首行变化恰记一条 `older` 事件 `v.firstChanged===1`、质量 `q==="estimated"`（方向与行数不可得）；明细项 `{t, mt, changed:1}`；version key（指纹未变发 `[]`）；时间线缺失 `detected=0` 不伪造检测。
2. **稳定组排除窗（P08）**——行为断言（非字段存在性）：未切换时 `sinceSwitchMs===null`、`switchRecent===0`（无样本不冒充排除）；真实切换后 0s/29s `switchRecent===1`、31s `===0`；回前台后 2.9s 与边界 3.0s（`<=3000` 含）`refocusRecent===1`、3.1s `===0`；hidden 期 `sinceVisibleMs===null` → `refocusRecent===0`（未知样本丢弃，不视为 false 也不视为排除），且 `sinceSwitchMs` 不受 hidden 影响。夹具时钟 `env.pump/advance` 推进，无真实等待。
3. **LoAF 不归 guest（P08）**——选中 guest（webview=1）在场时：`src/partition/title` 全程零读取（getter 陷阱计数为空，只读结构存在性）；laf 事件 `ctx` 键集合恒为 `["lag","src"]`（无 guest/webview/URL 字段）；明细 schema 十键固定（无 guest 归因字段）；脚本只留 basename（`app.bundle.js`，URL 的 query 不入明细）+时长+invoker 截断；styleMs 求和正确；guest 在场不改变 laf 归因域。

### overlay-perf-patches.test.cjs（52 → 54 例）

4. **loadOlder 包装（P06）**——经完整安装链（pace 持层）锁：以 store 为 `this` 调原方法（身份断言 `thises[i] === store`）；原 Promise 引用原样返回（`ret === store.trace.ret`，非重建）；同步异常原样抛出（`caught === err` 同一错误对象）；参数透传（`[60]`）；无参形状不补参数（`[]`）；显式 `undefined` 不折叠为无参（`args.length===1`）。
5. **loadOlder 行数边界与触发质量（P06）**——backfill：恰好 3000 行（`<=3000` 含边界）注入 120 行页、3001 行直通（`[]`）；pace：陈化出挂载 5s 豁免窗后滚动触发+大窗口先放行一次，600ms 间隔内滚动再触发返回**独立**已结算 promise（`ret !== trace.ret`）且不碰原方法（调用数不变）；全程每次放行都以 store 为 this。

## 变异验证（快照内改产品分片 → 跑 → 还原 → 绿）

| 变异 | 位置 | 结果 |
|---|---|---|
| M1 `sinceVisibleMs <= 3000` → `<= 0` | 05-perf-observe.js:1223 | 红：稳定组排除窗（28 pass / 1 fail）|
| M2 `sinceSwitchMs <= 30000` → `<= 0` | 05-perf-observe.js:1224 | 红：稳定组排除窗（28 / 1）|
| M3 laf 事件 ctx 注入 `webview` 字段 | 05-perf-observe.js:770 | 红：LoAF 不归 guest（28 / 1）|
| M4 older 差分去掉首调基线条件 | 05-perf-observe.js:907 | 红：补页差分分类（28 / 1）|
| M5 `callOrig(this,…)` → `callOrig(undefined,…)` | 05-perf-patches.js:914 | 红：两个新 loadOlder 用例 + 1 个既有 backfill 用例（51 / 3）|
| M6 backfill `rows <= 3000` → `< 3000` | 05-perf-patches.js:877 | 红：行数边界与触发质量（53 / 1）|

每次变异后从备份还原原文件（`diff -q` 校验还原一致），还原后全绿。

## 最终结果

- `node --test tests/overlay-perf-observe.test.cjs tests/overlay-perf-patches.test.cjs`（看门狗 `python3 -B /tmp/rc-guard/run.py <快照> --timeout 240 --guard -- …`）：**83 pass / 0 fail / 0 skipped**（observe 29 + patches 54）。
- 用例运行时长约 0.4s，无真实等待、无网络。

## 实现未覆盖的通过条件（未写用例，仅在此说明）

1. **P06 观测侧 older 的 trigger/ok/行数分类**：spec/perf-observe.md §E 规定 `older` 事件 `v={ms, ok, rowsBefore, rowsAfter}`、`ctx={trigger, mode:"diff"|"wrapped"}`，§H P06 要求「resolve 无变化/reject/首次分类」。实现没有这套分类：观测侧只有首行差分（`{firstChanged:1}`、q=estimated，05-perf-observe.js:897-917），perf-patches 的 loadOlder 共享包装也不产生任何观测事件、不区分 resolve/reject/首次为记录目的（仅 pace 首调豁免内部用 `callsSeen`）。与规格的字段级偏差属实现缺口，未编造断言；差分层等价行为（无变化/reject 不可观测、首次建基线）已由用例 1 锁定。
2. **P06「触发质量」诊断计数标记**：`__zuPatchPace`/`__zuPatchPage` 写在包装工厂返回的内层函数上（05-perf-patches.js:916-917），Registry 再包一代际外壳后才写回 `store.loadOlder`（05-perf-patch-registry.js:311-321），标记从外部不可达，且全仓无消费方、无公共缝。已用行为断言（skip 不碰原方法/独立 promise、≤3000 注入 120、3000 边界含）覆盖同语义；标记对象本身未断言。
3. **P08「稳定组」分组函数**：规格「归因分组在报告侧」，实现没有独立分组逻辑，快照只暴露 `refocusRecent`/`switchRecent` 两个排除输入（05-perf-observe.js:1223-1224）；已按这两个字段做行为断言。报告侧文字说明（05-resmon-report.js:289、396、532）不属本次断言范围。
4. **P08「旧样本 null」**：webview 1/0/null 三态既有用例已覆盖（原 479 行用例）；本次补 hidden 期 `sinceVisibleMs===null` 与未切换 `sinceSwitchMs===null` 两处。
