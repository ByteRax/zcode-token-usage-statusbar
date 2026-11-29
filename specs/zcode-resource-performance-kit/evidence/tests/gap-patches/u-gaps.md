# U 矩阵测试缺口补强（3 用例 + 1 项实现未覆盖）

补丁：/tmp/rc-patch-u-gaps-tests.diff（unified diff，路径头 a/tests/... b/tests/...，可 git apply）
完整文件副本：/tmp/rc-patch-u-gaps-tests/tests/
快照内全部产品文件已逐字节还原（cmp 校验通过），活动工作树未动。

## 新用例与锁定的契约

1. tests/overlay-resmon-registry.test.cjs「图标几何：全部图标统一 viewBox/stroke 口径、无内联宽高、未知名兜底 activity、class 可定制」
   - 契约（U08 SVG 尺寸一致）：真实 `zuRcIcon`（src/overlay/05-resmon-registry.js）对 `ZU_RC_ICONS` 全部 37 个图标输出统一前缀 `<svg class="zu-rc-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ... aria-hidden="true">`；开标签无内联 ` width=`/` height=`（显示尺寸由 CSS 控制，`grip` 路径内的 stroke-width="3" 不受影响）；输出以 `</svg>` 闭合且有图形内容；未知名兜底 activity（与 `zuRcIcon('activity')` 严格相等）；第二参 class 生效。为此把 `ZU_RC_ICONS` 加入 load() 的 api 导出（仅测试装载清单，一行）。
   - 变异：registry 分片 `stroke-width="1.7"`→`"1.9"` → 该用例红（前缀不匹配）；还原后 12/12 绿。

2. tests/overlay-resmon-tooltip.test.cjs「明细排序：进程表按 CPU/内存/类型三键重排；任务耗时表 P95 降序前 8 行」
   - 契约（U04 明细排序）：Electron Tab 进程明细默认按 CPU 降序；`[data-zu-rc-sort]` select 经壳根 change 委托切 memory（rss 降序）与 type（localeCompare 字典序）后行序（PID 提取）相应重排；插件 Tab 任务耗时表按 P95 降序取前 8 行（10 个任务夹具 → task9..task2，task0/task1 截掉）。
   - 变异：05-resmon-tooltip.js CPU 比较器 `(b.cpu||0)-(a.cpu||0)` 翻转为升序 → 该用例红；还原后 29/29 绿。

3. tests/test_release_tool.py「test_third_party_notices_repo_only_never_packaged」
   - 契约（缺口 11）：仓库根 `THIRD_PARTY_NOTICES.md` 存在且含 "ck-ys/zcode-lagfix" 与 "MIT"；该文件不在 `release_tool.NAMES`（ZIP 内容集）与 `tool.SOURCES`（插件文件集），构建产物 zip 根与 plugins/ 前缀下均无它。
   - 变异 a：把 "THIRD_PARTY_NOTICES.md" 加进 `release_tool.NAMES` → setUpClass 构建期即被旧版解包器拒绝（"non-whitelisted ZIP path: THIRD_PARTY_NOTICES.md"，既有 fail-closed 守卫在更上游，用例的 assertNotIn 到不了）——说明「进包」回归实际由解包白名单兜底，本用例补的是白名单漂移前的显式文档化断言。变异 b：把声明文件里的 "ck-ys/zcode-lagfix" 改掉 → 用例红（assertIn 失败）；还原后全套 77 tests OK。

## 实现未覆盖（未写用例）

- U09「外部探针手动取消」：`zuRcSetProbeRun`（05-resmon-settings.js:1430）只有 1s 频控 + 8s 兜底超时 + 状态行文案；`data-zu-rc-act` 只有 probe（开说明页）/runprobe（发起），无取消动作；主进程 `handleResmonRequest`（inject-main.cjs:1929 起）只有 resmon-log-config/append/status/report-save/lagfix-scan/migrate-read/probe/caps，无取消 action；`resmonProbeRun` 的 powershell `execFile` 也不保留可 kill 的子进程句柄。文案里「有超时与取消」中的「取消」实现未落地，按约定不编断言。

## 最终结果

- node --test tests/overlay-resmon-registry.test.cjs：# tests 12 / # pass 12 / # fail 0
- node --test tests/overlay-resmon-tooltip.test.cjs：# tests 29 / # pass 29 / # fail 0
- python3 -B -m unittest tests/test_release_tool.py：Ran 77 tests / OK
- 均经 /tmp/rc-guard/run.py 看门狗（--timeout 240 --guard）在快照内运行，离线、未触真实 ~/.zcode 与调试端口。
