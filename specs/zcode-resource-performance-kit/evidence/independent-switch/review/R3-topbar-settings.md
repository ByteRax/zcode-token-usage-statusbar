# R3 审查笔记：顶栏总开关独立化 / 展示位置删除 / 浮层恒下方

审查对象：worktree `.worktrees/resource-center` 未提交改动（整个功能分支，diff 仅作参照）。
核对基线：`src/overlay/05-resmon-{registry,settings,topbar,tooltip,zz-boot}.js`、`06/09` 分片接线、`overlay.js` 产物、`tests/overlay-resmon-*.test.cjs`。
只读审查：`python3 scripts/build_overlay.py --check` 与 `node --check overlay.js` 均通过（产物与分片一致、语法 OK）。

## 结论：发现 1 个问题（MAJOR 0 / MINOR 1 / 疑点 0）

### [MINOR M1] 总开关复选框残留 `data-k="sysmon"`，语言切换后会被状态条开关的通用回填临时写错勾选态

- 位置：
  - `src/overlay/05-resmon-settings.js:371`（总开关仍带 `data-k="sysmon"`）
  - `src/overlay/06-instance-dom-and-styles.js:2650-2652`（buildPanel 通用回填 `cb.checked = !!state.show[cb.dataset.k]`）
- 证据：
  ```js
  // 05-resmon-settings.js:371
  ctrl: zuRcSetSwitch("zu-rc-master", 'data-k="sysmon"', master, false, "master"),
  // 06:2650-2652（buildPanel，语言切换路径，注释明确「不走 syncPanel」）
  panel.querySelectorAll("input[type=checkbox][data-k]").forEach(function (cb) {
    cb.checked = !!state.show[cb.dataset.k];
  });
  ```
- 推演：语言 radio（06:2533）在面板公共区、resmon section（06:2609）之外，用户在 resmon 分区可见时即可切语言 → 09:2990 `buildPanel()` 重建分区 → 06:2651 把 `.zu-rc-master` 勾选态写成 `state.show.sysmon`。此后无同步纠正：syncPanel 的纠正（09:2010 误填 → 09:2088 `zuRcSettingsSync` → `zuRcSetSync` 1895 行 `master.checked = zuRcSetMaster()`）不在这条路径上；唯一兜底是 boot 201-208 `zuRcSettingsLive` ≤1 次/秒的周期回填。若 `state.show.sysmon` 与 `cfg.enabled` 不同（新规则下两套独立、允许不同），总开关勾选态会反向显示最长约 1 秒，随后被纠正。真实值不受影响（只改显示，不落配置），但违反新规则「两个独立开关」的 UI 语义。
- 影响：开了资源中心（cfg.enabled=true）但状态条「系统状态」格关着（state.show.sysmon=0）的用户，在 resmon 分区里切语言 → 总开关复选框闪变「未勾选」（显示与旁边「已开启」文字矛盾）约 1 秒。反向组合同理。
- 建议修法：总开关去掉 `data-k="sysmon"`（改用 `data-zu-rc-fid="master"` 或专用属性即可，`zuRcSetChange` 只认 class `zu-rc-master`，不读该属性）；或在 06:2651 通用回填排除 `.zu-rc` 子树。前者更小。

## 已核对无问题的路径

1. 残留引用（重点 1）
   - `src/overlay/*.js` 无任何 `cfg.location` / `c.location` / `.location ===` 读取（仅 registry 193 行注释提及删除史）；原因码 `"legacy"` 0 命中；`zu-rc-loc`、`data-zu-rc-fid="loc"` 0 命中；`zuRcTopMountPulse` / `zuRcMountSync` / `zuRcBootMounted` 调用 0 命中（定义已删）。用户可见文案无「原状态栏」「已退回」。
   - `tests/`：`overlay-resmon-settings.test.cjs:165,413`、`overlay-resmon-hooks.test.cjs:161-163`、`overlay-resmon-topbar.test.cjs:988-994`、`overlay-resmon-registry.test.cjs:128,336-344` 均为新行为的正向/负向断言（旧 location 输入被忽略、无挂载脉冲），不是旧替身。tests 中 resmon 系列对总开关的替身已全部是 `cfg.enabled`（tooltip 测试 179 行注释明确）。
2. 顶栏状态原因（重点 2）
   - `zuRcTopStatus`（topbar 140-150）分支封闭：mounted / mobile→off / !cfg→unavailable / !master→off / allRemote→remote / empty→empty / 几何→no-anchor|narrow|pending。`zuRcTopWhy` 取值集 pending/mounted/no-anchor/narrow，status 把非几何值归一 pending（149 行），开关翻转读到过时原因被排除。
   - `zuRcSetTopNote`（settings 334-347）映射覆盖全部 why；master=false 且非 unavailable →「总开关已关闭」；unavailable 单列；未知归「等待布局判定」（master=true 且决策未跑的设计内状态）。master=true 且 why=off 仅 mobile 可达，mobile 不渲染设置分区。「等待布局判定」不会错误落在应显示具体原因的情形。中英文一致，无 legacy 表述。
3. 零开销与开→关清理（重点 3）
   - `zuRcTopSync`（topbar 113-126）：总开关关 → `if (zuRcTopRoot) zuRcTopTeardown(); return;`，不进 250ms 节流段（setTimeout 只在 126 行之后）；翻转前已排定的尾随定时器回调经 `zuRcTopAlive()` + `zuRcTopRun` 首行 `!zuRcMasterOn() → teardown → return` 守卫，无副作用不重排。
   - `zuRcTopTeardown`（161-183）：菜单、RO/MO、document pointerdown/keydown、store 退订、root remove、visible/decidedAt/cfgSig/geomDirty 全复位。
   - `zuRcTopWhy` 与 `FATAL.rcTopRemote`/`rcAnchor` 不在 teardown 复位：非缺陷——status 的 pending 归一消化 `zuRcTopWhy`，两个 FATAL 在 `zuRcTopRun` 重挂路径清零（225/245 行）；改动前同款行为，非本次回归。
   - 重开后恢复由 `zuRcTick`（boot 185，守卫仅 stale/mobile）每拍驱动，不依赖已退订的 store 回调。
4. 设置页（重点 4、6）
   - `zuRcSetMaster`（17933）只读 `cfg.enabled`；总开关行 name/desc 中英文准确表达「与状态条『系统状态』格独立、可同时开」；`zuRcSetOffMaster`「主开关已关闭」指资源中心自身，语义不错位。
   - `zuRcSetSync` 回填列表（19700-19705）已无 `.zu-rc-loc`，其余选择器（fmt/active/pair/collect/budget）不依赖它；`master.checked = zuRcSetMaster()`（1895）兜住 syncPanel 路径。
   - change 方向无混淆：分区根 `class="zu-rc"`（968 行）使命中 09:2566 门控 → `zuRcSetChange` 对 `zu-rc-master` return true → 09:3012 `state.show[t2.dataset.k]` 不会执行（`zuRcSetChange` 内也无按 `dataset.k === "sysmon"` 的分支）。CSS 无按 `data-k="sysmon"` 的选择器，`.zu-layout-vis` 样式作用域不覆盖 `.zu-rc-master`。
   - `zuRcSetMasterApply` 被拒提前 return 不留不一致：registry `zuRcSetCfg` 273 行在 merge/persist 之前拒绝，cfg 不变 → 「已开启/已关闭」文字与其它控件禁用态本就正确；复选框手动回退后三者一致。跳过的 `sysmonWantRecalc`/`zuRcSetLogConfig` 在 cfg 未变时本无操作。旧实现失败时同样只有 FATAL 计数、无可见红字，非回归。（注：275 行 persistSysmonCfg 异常被吞、ok 仍 true，回退分支对 enabled patch 实际不可达。）
5. 浮层定位（重点 5）
   - 产品调用点共 5 处，全在 topbar：699/707/711（指标项 bindTip，锚=顶栏元素）、977/983（菜单项，`zuRcTopMenuTipAnchor` 退化到监控根，仍在顶栏内）。`__zusageRc.tip(selector)`（boot 225-230）是 QA 句柄，src 产品代码无其它调用。
   - `zuRcTipShow` 有 `anchor.isConnected` 守卫（1076）；`zuRcTipRender` 不重定位（place 只在 Show 时调），锚点断开不会把浮层摆到 (8,7)。顶栏撤除时 pin 着的 tooltip 留存至下一次 pointerdown/Esc（document 捕获 1044-1045）——改动前 teardown 同样不关 tooltip，非本次回归。
   - 恒 `y = min(vh-40, r.bottom+7)`：锚点恒为窗口顶部顶栏，下方展开不会遮输入区。
6. 总开关联动面
   - `zuRcPerfStart`（13015）、`zuPatchTick`（15852）改读 `zuRcMasterOn()`（同闭包函数声明，构建闭包符号校验 + node --check 通过）；09 实例 wants（39745 附近）rc 开着即订阅采样（项目路径上报），与状态条那格半条互不抑制；`sysmonFaceHtml` / `syncSysmonChip` 的 `zuRcMounted` 短路删除符合「两套并行显示」；`__zusageRc.master(on)` 走 `zuRcSetCfg({enabled})` 不碰 `state.show.sysmon`（registry 测试 347-360 锁定）。
   - 迁移语义（registry）：enabled 显式布尔照用；v2 缺键按开；v1/无配置关；`delete out.location`（218 行），与测试断言一致。
