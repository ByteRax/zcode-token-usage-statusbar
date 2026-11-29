# R2 并行审查笔记（A 资源中心 / B 状态条格 独立开关）

## 结论：2 MAJOR + 1 MINOR，无残留引用问题

### M1（MAJOR）资源中心总开关刷新/重开窗即丢，v2 迁移永不生效
- 链条：`src/overlay/00-boot-state-i18n.js:855` `state.sysmonCfg = loadSysmonCfg()` → `loadSysmonCfg`（00:199-204）在 00 顶层加载期 `zuRcRegReady()` 为 false（`ZU_RC_METRICS` 是 05-resmon-registry.js:13 的顶层 var，尚未赋值；loadSysmonCfg 注释自己写明这一点）→ 走 V1 `normalizeSysmonCfg`（00:172-197，**新建对象只含 V1 键，丢 schemaVersion/enabled/skin 等全部 V2 键**）→ zz-boot 升级句 `05-resmon-zz-boot.js:310-312` 对**已被剥离的**对象跑 `zuRcRegNormalize`，enabled 规则 `c.enabled===true?…:c.schemaVersion===2`（05-resmon-registry.js:166 区域）读到 undefined → **enabled=false**。
- node 复演：stored={schemaVersion:2,enabled:true} → 00:855 后 schemaVersion=undefined/enabled=undefined → 升级后 enabled=false；若直接对 stored 归一化本应 true。
- 后果：设置里开总开关（zuRcSetCfg 正确持久化 enabled:true 到 localStorage）→ 刷新页面/新开窗口后 RC 自行关闭（顶栏消失、设置主开关显示关）；注释宣称的「v498 开发机 v2 配置按开迁移」同样永不生效。多窗也不一致（A 窗开着、B 窗读到关）。
- 修法方向：zz-boot 升级句改为直接对 localStorage 原始 JSON `zuRcRegNormalize`（或让 loadSysmonCfg 在注册表未就绪时保留原始 V2 键透传）。

### M2（MAJOR）B 的「系统状态」设置卡任意改动会运行中静默关掉资源中心
- 位置：`src/overlay/09-instance-settings-and-notes.js:2626-2643`（指标/卷/警告色）、2648-2660（格式）、2674-2700（间隔/阈值）——全部 `state.sysmonCfg = normalizeSysmonCfg(...)`（V1）+ `persistSysmonCfg()`。
- V1 归一化剥掉 enabled/schemaVersion → `zuRcMasterOn()`（zz-boot，读 cfg.enabled===true）变 false → 下一拍 `zuRcTopSync`（05-resmon-topbar.js:120-124）拆顶栏、`zuRcWantsSamples` 停报；持久化后刷新也丢（叠加 M1）。同时 sysmon-sub 因 schemaVersion 丢失退化为 V1 信封（00:695-703 的 rc 块分支不再走）。
- 违反「关掉其中一个，另一个不受影响」——用户只是改了 B 卡一个阈值/勾一项指标，A 整个消失。
- 修法方向：这三处写路径改走 `zuRcNormalizeCfg`（注册表就绪时恒可用，参照 06:3363 跨窗同步的条件选择）。

### m1（MINOR）全远端窗口 RC 开着仍订阅采样
- `src/overlay/12-instance-mount-and-boot.js:1417-1420`：RC 分支只查 `zuRcMasterOn() && curDisplay !== "none"`，不排除远端 pane；远端格本就不渲染（07:1549 `!d.remote`），顶栏整窗远端也不挂（topbar `zuRcTopAllRemote`）。旧行为 `zuRcMounted()` 在全远端窗为 false、不采。现在 A 无任何显示面仍发 sysmon-sub want:true。仅浪费，无 UI 错误。

## 已核对无问题项
- 残留：`zuRcMountSync`/`zuRcBootMounted`/`zuRcTopMountPulse` 在 src 与产物零残留；`zuRcMounted` 仅剩 zz-boot:241 定义 + 门面 `mounted:`（232）供测试（overlay-resmon-topbar.test.cjs 的 `H.api.mounted()`），无 ReferenceError 风险；tests/overlay-resmon-hooks.test.cjs 已改为断言「不存在」。
- 05-perf-observe:299 `var mainOn = zuRcMasterOn()`（裸调）：同一 boot 闭包内函数声明提升，产物运行安全；测试夹具已注 zuRcMasterOn 替身（overlay-perf-observe/patches/tooltip/topbar/resmon-hooks 均有）。
- 订阅重算触发：切 B 复选框（09:3019-3025 checkbox 分支 → persist + renderAll(false)）→ render(d)（08:931）尾部 08:1150 `sysmonWantRecalc()` 同步重算；切 RC 总开关（settings zuRcSetMasterApply → zuRcSetCfg → registry:274-278 persist + sysmonWantRecalc(true) + storeNotify → zuRcTopOnStore → zuRcTopSync）及时；B 不被 renderAll 波及（不调 renderAll，格不重建不闪）。
- 精简 chip：挂载点在工具行 git chip 之后（11:1969-1975），与顶栏（标题栏）无共享锚点；restoreSysmonChip 摘除干净（11:1987-1993）。
- 默认/药丸格：sysmonFaceHtml 无早退后与 07:1549 渲染条件、07:1057 applyFace、12:1419 查询自洽。
- Tooltip：A（ZU_RC_TIP，锚顶栏，mouseleave 260ms 宽限/Esc/外点关）与 B（实例 tip）元素、监听互不相干，可先后打开不互卡；两者都经 sysmonWantRecalc sig 去重。
- 观测/补丁/日志归 cfg.enabled（05-perf-observe:299、05-perf-patches hunk、zuRcSetLogConfig），符合规则 1；B 独立于三者。

## 组合推演表
| 资源中心 | 状态条格 | 主题 | want | A 顶栏 | B | 备注 |
|---|---|---|---|---|---|---|
| 开 | 开 | default/pill | ✓(两路) | 挂 | 格显 | projectPath 随订阅上报 |
| 开 | 关 | default/pill | ✓(RC 路) | 挂 | 无 | 本次修复目标：路径经 12 分片 RC 分支上报 |
| 关 | 开 | default/pill | ✓(格) | 无 | 格显 | tooltip 开→details |
| 关 | 关 | default/pill | ✗ | 无 | 无 | 发停订 |
| 开 | 开 | compact | ✓ | 挂 | chip 挂 | 两挂载点不同，可并存 |
| 开 | 关 | compact | ✓ | 挂 | 无 | |
| 关 | 开 | compact | ✓(chip) | 无 | chip | |
| 关 | 关 | compact | ✗ | 无 | 无 | |
| 开 | 任意 | 任意 | ✓ | 全远端不挂 | 远端格不渲染 | 远端 pane 仍报 want（m1） |
| 任意 | 任意 | 任意 | ✓ | 窄宽→图标入口仍算挂载 | 格进「···」仍算 want（与旧一致） | inactive 分栏不报 |
| M2 触发后 | 任意 | 任意 | 退化 | 被拆 | 不受影响 | 改 B 卡任一项 → A 消失 |
