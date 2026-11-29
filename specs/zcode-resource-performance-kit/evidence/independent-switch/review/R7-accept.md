# R7 · resmon_live_accept.cjs 真机验收脚本改动审查（2026-11-29）

审查对象：`.worktrees/resource-center/scripts/resmon_live_accept.cjs`（1184 行，未跟踪新文件）、
`scripts/resmon_fixture_shots.py`、`scripts/resmon_fixture_accept.sh`。
旁证源码：`src/overlay/05-resmon-zz-boot.js`、`05-resmon-registry.js`、`05-resmon-settings.js`、
`06/07/08/09/11/12-*.js`。只读审查，未运行脚本、未连 CDP。

## 结论：发现 7 个问题（MAJOR 1 / MINOR 4 / 疑点 2）

### [MAJOR M1] restore() 里 setCellSwitch 抛错时，会话内内存态恢复不了，RESTORE 却按 LS 记 PASS
- 位置：`scripts/resmon_live_accept.cjs:413-421`（恢复分支）、`:481-498`（setCellSwitch）、`:423-426`（FAIL 分支）
- 证据：
```js
if (cellTouched) { try { await setCellSwitch(origSysmon); } catch (e) { console.error("RESTORE_CELL_ERR", e.message); } }
/* 字节级回写兜底 … */
await ev("(function (b) { Object.keys(b).forEach(…) })(" + JSON.stringify(backup) + ")");
const after = await ev(LSEXPR);
const same = LSKEYS.every((k) => after[k] === backup[k]);
rec("RESTORE", "恢复用户原配置", same ? "PASS" : "FAIL", …);
```
- 推演：LS 四键会被字节级回写兜住（这一点成立），但判定只看 LS。setCellSwitch 依赖真实鼠标点开面板
  （`.zu-gear` → nav display → 复选框），restore 恰在异常 / 超时 / Ctrl-C 后运行，正是面板打不开、
  窗口最小化、CDP 最不稳的时刻；一旦它抛错被 catch 吞掉，内存 `state.show.sysmon` 停在脚本最后一次
  写入值，用户当轮会话那一格持续显示错误状态直到下一次重注入/重载，而 results.md 里 RESTORE=PASS。
- 影响：用户「正在用」的会话内配置视觉态未恢复 + 恢复结论虚报。持久层（LS）已恢复，属部分缺口。
- 建议：cellTouched 时先读当前 DOM/内存值，`setCellSwitch` 失败后补一次直写内存+重渲染兜底
  （如 `state.show.sysmon` 经 `__zusageRc` 不可行，则把 RESTORE 判据改为「LS 一致 && (!cellTouched || 格状态===origSysmon)」，
  至少在 catch 分支给 RESTORE 记 FAIL 或在 reason 里注明「格开关未验证，已按 LS 兜底」）。

### [MINOR M2] S41/S42 的「格存在」断言在远端 / 非本地分栏、精简主题下无守卫假 FAIL
- 位置：`resmon_live_accept.cjs:1025-1029`（S41 barCells>0、cellOn）、`:1036-1053`（S42 A/C 步）、`:500`（CELL）
- 证据：`src/overlay/07-instance-render-and-tips.js:1550`：
```js
if (state.show.sysmon && !d.remote && !d.not_local) { … it(sysFace, …) }
```
  `src/overlay/11-instance-toolbar-chips.js:1919` chip 同门。S41 还断言 `barCells = querySelectorAll('.it').length > 0`。
- 推演：当前分栏是远端会话（或 not_local）时 `state.show.sysmon=1` 但格与 chip 永不渲染 → S42-A「两个都开」、
  C「格仍在」、S41 cellOn 全部假 FAIL；用户条面为精简主题时 `.it` 格不存在，S41 的 `barCells > 0` 恒 0 → 假 FAIL
  （chip 分支 CELL 选择器已覆盖，S42 不受此项影响）。
- 影响：误判 FAIL，报告会把环境当成「两套并行」缺陷。
- 建议：场景开头探测 `state.show.sysmon && (远端||not_local)` 或 `state.theme==="compact"` 时对该子断言记
  NOT_RUN/BLOCKED，S41 的 barCells 断言按主题分支（精简主题改查 `.zu-sysm` 或跳过）。

### [MINOR M3] S25 以状态条格为锚时不查可见性：折叠格（display:none 仍在 DOM）会让 tip 锚定不可见元素
- 位置：`resmon_live_accept.cjs:738-759`
- 证据：`src/overlay/06-instance-dom-and-styles.js:236`「折叠格 data-zu-folded display:none」——折叠格**留在 DOM**；
  `__zusageRc.tip(selector…)`（05-resmon-zz-boot.js:222）只做 `querySelector`，不查可见性。390px 下 sysmon
  默认低优先级正是折叠第一顺位。
- 推演：`waitFor("!!querySelector(CELL)")` 对 display:none 的折叠格照样返回真 → 选它当锚 → tip 相对不可见
  矩形定位，宽/越界断言可能白拿 PASS 或莫名 FAIL，截图里 tip 与「锚点」脱节。
- 影响：25 号场景证据失真（两个方向都可能）。
- 建议：选锚时加可见性检查（`getBoundingClientRect().width>0 && getComputedStyle().display!=="none"`），
  不可见则按「无可用锚点」记 BLOCKED。

### [MINOR M4] cfgBackup=null 但 restore 时 __zusageRc 已存在的窄窗口：master(false) 会关掉用户开着的资源中心
- 位置：`resmon_live_accept.cjs:379-380`（备份）、`:402-404`（master 恢复）
- 证据：`cfgBackup = await ev("window.__zusageRc ? JSON.stringify(cfg()) : null")` 在场景循环的
  `__zusageRc` 存在性检查（:1134）之前执行；restore 里 `master(cfgBackupObj && cfgBackupObj.enabled === true ? "true" : "false")`。
- 推演：脚本启动瞬间门面未挂（热重注入间隙）而到场景循环/restore 时已挂：cfgBackupObj=null → master 恒 false，
  用户原 enabled=true 被内存态关掉；LS 字节回写挽回持久值，但内存 enabled=false 直到下次改配置/重载。
- 影响：极端时序下资源中心当轮会话被静默关闭，RESTORE 仍 PASS。
- 建议：cfgBackupObj 为 null 时跳过 master/setCfg 分支（只做 LS 回写），与「__zusageRc 不存在」同路径处理。

### [MINOR M5] resmon_fixture_shots.py 的 cfg() 不检查 setCfg 返回值，被拒 patch 会让夹具证据失真
- 位置：`scripts/resmon_fixture_shots.py:128-130`
- 证据：`page.evaluate("(p) => window.__zusageRc.setCfg(p)", patch)` —— zuRcSetCfg 阈值关系非法等会返回
  `{ok:false,errors}` 且不写入。
- 影响：截图按「配置已生效」命名存档，实际是旧配置的画面，夹具证据误导比对。
- 建议：`cfg()` 里校验 `r.ok`，失败时记 FAIL 结果条目。

### [疑点 Q1] SIGINT/SIGTERM 时当前场景协程未被闸门吊销，可与 restore 并发写配置
- 位置：`resmon_live_accept.cjs:429-438`（信号处理）、`:152-157`（gate 只看 TOK/ABORTED）
- 推演：onSignal 不置 `tok.live=false` 也不置 ABORTED，正在跑的场景下一次 CDP 调用仍放行，与 restore 的
  开合面板 / master 切换 / LS 回写交错；理论上场景可在字节回写之后再把 LS 写脏（此后进程 exit 130，不再复核）。
  属既有设计，非本批改动引入；窗口小但真实。
- 建议：onSignal 里先 `if (TOK) TOK.live = false;` 再 restore。

### [疑点 Q2] S14 的其它订阅源会让采样不停——但只退化为 NOT_RUN，不会误判
- 位置：`resmon_live_accept.cjs:778-802`；`src/overlay/12-instance-mount-and-boot.js:1414-1443`（sysmonInterested）、
  `00-boot-state-i18n.js:665-700`（want 汇总）
- 推演：want 来源=格可见、格 tooltip、设置页系统状态卡可视、RC 分区可视、chip、`zuRcMasterOn()`。S14 只关掉
  格与顶栏两源；若进场景时面板开着且 resmon 分区可视（wasOpen 保持开着）或格 tooltip 开着，26s 内采样不停，
  重订后无 stale → seen=false → NOT_RUN（诚实）。cell0 为假时路径与旧版完全一致。反向（把「没停干净」误判
  成「停采复现失败」的 FAIL）不存在。

## 已核对无问题的路径

- 门面语义：`master(on)` = `zuRcSetCfg({enabled:!!on})`，注释与实现一致，不碰 `state.show.sysmon`
  （05-resmon-zz-boot.js:217-220）。RC 总开关复选框虽带 `data-k="sysmon"`（05-resmon-settings.js:371），
  但 09 分片 panel change 委托首行先经 `zuRcSettingsChange`（09:2565-2566）→ `zuRcSetChange` 对
  `.zu-rc-master` 返回 true 拦截（05-resmon-settings.js:1071），不会漏进 `state.show[t2.dataset.k]` 通配分支
  （09:3011-3016）；通配分支末尾 `renderAll(false)` 同步重渲染，persist() 同步落 LS。
- setCellSwitch 选择器唯一：`input.zu-layout-vis` 仅排序卡生成（06:2424），位于 `[data-sec="display"]` 分区
  （06:2285/2531/2548）；change 只在 `checked!==on` 时派发——cellTouched 在「无需改动」时也置真，
  多恢复一次是 no-op，无害。
- 恢复链顺序正确：tipHide/外点 → clearViewport → 摘标记 → 面板开合回 panelOpen0 → master → setCfg 全量 →
  同模式二次 setCfg（修 custom 快照被覆写的内存态，注释所述路径与 zuRcSetCfg 的预设语义核实相符）→
  setCellSwitch → LS 字节回写 → 逐键比对 → PASS/FAIL；restore 自身异常有独立 FAIL 分支；最多三轮重连重试。
- 面板开合：closePanel → pressEsc → ALLOW_ESC=false 走 `tipHide()` + body pointerdown 外点，真实窗口零按键；
  全脚本 `key()` 仅 pressEsc 一处调用（:298），无 Page.navigate/reload/location 写入；截图全部经 REGIONS
  区域裁剪（插件自有区域，margin 2/10px），无整窗截图。wasOpen 保持面板开着对后续场景影响有限
  （openResmonSec/closePanel 均幂等），仅截图多带面板区域。
- 时序与误判：格的存在性由 `state.show` + renderAll 同步决定，无帧依赖（无帧显 loading 面，
  00-boot-state-i18n.js:359-363 仅全指标关才返回空串，S42-A 已先 setCfg 保 cpu 开）；折叠格 display:none
  留在 DOM，querySelector 仍命中 → B/D 不会因折叠假 PASS、A/C 不会因折叠假 FAIL；S42-B `waitFor(格存在)` 
  方向正确（存在=FAIL），C 步 4s 充裕（渲染同步、900ms sleep 只是给顶栏节流留量，格不依赖它）；
  B/D 精简主题 chip 卸载经 renderAll→syncSysmonChip（11:1917-1921）同步。
- S41 新增断言本身逻辑成立：`show0===show1`、`enabled1===false`、`cellOn=!show1||格存在` 在格原关时
  不假 PASS（show0===show1 已覆盖「没动」语义）。S14 cell0 为假时与旧版一致。
- S26：05-resmon-settings.js 已无 `data-zu-rc-fid="loc"`，「展示位置」删除断言（`!j.loc`）成立。
- ORDER/清单：`S42-legacy` 在 scripts/、src/、specs/ 源码中无残留（仅历史 evidence 输出目录，属运行产物）；
  resmon_fixture_accept.sh 无 legacy 引用、`--only` 透传正确；shots.py 已加 `cfg({"enabled": True})` 并以
  parallel-statusbar-cell 取代 legacy 截图，夹具预置 show.sysmon 与启用态自洽。
- --only 单跑前置：S42-parallel（自开面板、master(true) 自建）、S14-stale（setCfg+master 自建，cell0 读 LS）、
  S41-disabled（自建关闭态，结尾 rc 关着由 restore 兜回）均自给自足；S25 在顶栏与格都不在时如实 BLOCKED。
