# ZCode 桌面 4.0.0（macOS）多主窗口可达性审计

日期：2026-11-29。对象：`/Applications/ZCode.app/Contents/Resources/app.asar`（4.0.0，纯字节扫描）、`~/Workspace/AI/ZCode`（3.18.2 源码镜像，旁证）、本工作树 `inject-main.cjs`。全部只读；未连接任何调试端口、未启动应用、未联网。

## 结论

4.0.0 的全部主窗口创建入口（app-ready、macOS activate、Dock/托盘、`open-url` 深链、`second-instance` 转发）都收敛到 `ensurePrimaryWindow`——它**优先复用既有窗口，仅在零窗口时才创建**，因此正常用户路径上不存在第二个「主窗口」。第二个实例（`open -n`）拿不到单实例锁直接退出，工作区/深链请求被转发给首实例并路由到既有窗口。本仓库 `inject-main.cjs` 的逐窗订阅/并集链路本身支持多主窗，若宿主未来开放多窗能力无需改造；但当前会把隐藏辅助窗口（更新状态窗、CUA 面板等）误认为主窗注入浮层。

置信度：不可达结论 **高（约 85%）**。唯一保留：bundle 已 minify，未排除某条极冷僻的动态创建路径（见「不确定项」）。

## 证据

### 1. `new BrowserWindow` 调用点与「主窗口」概念

全 asar 内 `.BrowserWindow(`（依赖注入形态）仅 1 处；主窗口构造走直接别名 `new ez(`，另查得 `new ` + 别名形态如下：

**主窗口（唯一真正的会话窗）** — 工厂 `cA`（`i(cA,"createBrowserWindow")` @322116207），构造 @322113197：

```
function cA(e){...n=new ez({width:o.width,height:o.height,minWidth:480,minHeight:640,
title:e.title,icon:e.iconPath,autoHideMenuBar:fz(),...gz(),
webPreferences:{preload:e.preloadPath,contextIsolation:!0,nodeIntegration:!1,
webviewTag:!0,zoomFactor:r,additionalArguments:[`--device-id=...`]}})
n.webContents.setWindowOpenHandler(({url:a,disposition:c})=>(wl(a)?
n.webContents.send(R.OpenBrowserUrl,...):...warn("blocked unsupported popup protocol"),
{action:"deny"})),...Promise.resolve(fl(n,"index",e.bootstrap))...}
```

特征：`gz()`（@322106933 附近，`i(gz,"buildDesktopWindowVisualOptions")`）darwin 分支 `titleBarStyle:"hidden",trafficLightPosition,vibrancy:"under-window"`；加载渲染端 `index` 页；弹窗一律 `action:"deny"`，白名单 URL 转回**同一窗口**的内置浏览器面板（`OpenBrowserUrl`）。

**CUA 权限拖拽面板（macOS，辅助窗）** — `Px`/`createRealCuaPermissionPanelWindow` @322298542（全 asar 唯一 `.BrowserWindow(` 命中）：

```
r=new e.BrowserWindow({...t,type:"panel",frame:!1,transparent:!0,hasShadow:!0,resizable:!1,
movable:!1,minimizable:!1,maximizable:!1,fullscreenable:!1,focusable:!1,skipTaskbar:!0,show:!1,
webPreferences:{preload:e.preloadPath,contextIsolation:!0,nodeIntegration:!1}})
...r.loadFile(`${e.rendererDir}/cua-permission-panel.html`)
```

另有 `createSystemSettingsWindowWatcher` @322300850——是**观察 macOS 系统设置窗口位置**的进程 watcher（`lsappinfo`），不是 ZCode 自己的窗口。更新状态小窗（`ud` 里的排除项 `wt`、`nd`/`syncUpdateStatusWindowChrome` @322411200 附近）在 4.0.0 仍存在。

**多实例概念**：存在窗口**列表**与多窗记账，但无多窗创建——

- `function Ke(){return Ge.getAllWindows().filter(e=>!e.isDestroyed()&&!Ws.ownsWindow(e))} i(Ke,"getApplicationWindowsExcludingCuaIndicator")` @322411091
- `function ud(){return Ke().filter(e=>e!==wt&&!ti.has(e))} i(ud,"getMainApplicationWindows")`（同区域；排除更新状态窗等）
- 每个入口取窗口一律 `Ke()[0]`：如 `resolveApplicationWindow:i(()=>Ke()[0]??null,"resolveApplicationWindow")` @322418240、@322428474
- `windowWorkspaceMap:id`（窗→工作区集合，多窗感知记账）@322424293；`focusWorkspaceInExistingWindow`（DA）@322163816：遍历各窗已开工作区并聚焦，找不到才在**当前窗**注册，从不新建窗

### 2. 用户可达的第二个主窗口入口——逐条排除

- **单实例锁** @322418175：`var Q5=ee.requestSingleInstanceLock(ZI(process.argv));Q5||ee.quit();`——`open -n` 的第二实例直接退出。
- **`second-instance` 转发** @322418240 → `qA`（`handleSecondInstanceWorkspaceRequest`）@322175661：解析 argv/additionalData 里的工作区路径，强制升级期拦截并 `focusForceUpdateGateWindow()`，否则 `handleOpenWorkspacePath(r,{resolveApplicationWindow:e.resolveApplicationWindow})`——聚焦既有窗。
- **工作区打开路由 `rm`/`handleOpenWorkspacePath`** @321913720：目标窗口 = `resolveApplicationWindow() ?? getFocusedWindow() ?? getAllWindows()[0]`，然后 `o.webContents.send(R.OpenWorkspacePath,e)` 发给**既有窗**，或缓存待渲染端就绪（`kr={path:e}`）；函数全程无任何窗口创建调用。
- **深链 `Mc`/`handleDeepLink`** @321914766 附近：`zcode://` 解析后工作区路径同样进 `rm`；payment 回调发给既有窗。全 asar `zcode://` 共 6 处，均为 OAuth 回调 `zcode://oauth/callback`（@318747696、@321239823 等 redirectUri）。
- **`open-url`** @322417748：`if(r&&Ke().length===0){...ee.isReady()&&ri.ensurePrimaryWindow("open-url-workspace");return}`——只在**零窗口**时建主窗。
- **macOS activate** @322429807：`ee.on("activate",()=>{ri.ensurePrimaryWindow("app-activate")})`；Dock @322163492（`dock-show-current-window`）、托盘 @322422228（`tray-show-current-window`）同款。
- **`ensurePrimaryWindow` 本体**（`createPrimaryWindowCoordinator` 产物）@321897604：`revealExistingWindow()` 复用（restore/show/focus），否则单飞 promise 建一次；`if(o()){...window became available before create...;return}` 防并发双建。
- **渲染端 IPC**：`handle("/window` 0 命中；`ipcMain.handle` 白名单里 `R.ActivateOrSetWorkspace` @322332554 只聚焦/登记，`R.OpenWorkspacePath` 是主→渲单向；`createMainWindow`/`openNewWindow`/`openInNewWindow` 均 0 命中。主窗与插件沙箱 guest 的 `setWindowOpenHandler` 均 `deny`，无 `window.open` 出口。
- **菜单/快捷键**：「新建窗口」「New Window」全 asar **0 命中**；`CmdOrCtrl+N` @322056545 配「新建任务」（i18n 键 `project.createTask`，@349310147 区域），与已知线索（菜单仅新建任务/打开工作区/关闭/最小化/缩放/前置全部）一致。
- app-ready @322428474：`await ri.ensurePrimaryWindow("app-ready");let u=Ke()[0]`；`window-all-closed`：`process.platform!=="darwin"&&ee.quit()`。

### 3. 3.18.2 源码镜像旁证（`packages/desktop/src/main/`）

- `index.ts:2205` `const gotTheLock = app.requestSingleInstanceLock(...)`，`index.ts:2852` `activate → ensurePrimaryWindow("app-activate")`，`index.ts:2196` `open-url` 同 4.0.0。
- `primaryWindowCoordinator.ts`：`ensurePrimaryWindow` = 遍历 `listWindows()` 复用（崩了销毁重建）→ 单飞 promise；注释明说意图：「最新版首次启动就可能并发创建两个主窗口。这里用单飞 promise 收敛成一次创建」——多窗曾是**要修的 bug**，不是功能。
- `createWindowInstance`（index.ts:2027）全文件唯一调用点在协调器内（index.ts:1201）；`getMainApplicationWindows()`（index.ts:1821）= `getAllWindows()` 过滤。
- 其余 `new BrowserWindow` 全是辅助窗：更新状态窗（index.ts:1907）、隐藏 1×1 localStorage 迁移窗（chromeLocalStorageManager.ts:589）、**资源管理器单例窗**（resourceManagerWindow.ts:263「如果已有实例则聚焦，不重复创建」）、强升弹窗（forceUpdatePrompt.ts:498，modal）、CUA 指示器（windowsCuaOperationIndicator.ts:68）、提示对话框（desktopCommandHandlers.ts:359）。3.18.2 即为「单主窗 + 若干辅助窗」模型。

### 4. 本仓库加载器的多窗路径

见下一节（`file:line` 均为 `inject-main.cjs`）。

### 5. 判定

**不可达（高置信度）**。4.0.0 上没有任何用户可达入口能开出第二个承载会话分栏的主窗口；要实测多窗并集，需要宿主开放多主窗创建的版本（上游代码保留了 `windowWorkspaceMap`/`focusWorkspaceInExistingWindow` 等多窗记账，具备开放基础），或 instrumented/dev 构建（`ELECTRON_RENDERER_URL` 开发模式）里显式调用 `createWindowInstance`——生产 4.0.0 无法触达。

## 本仓库加载器的多窗路径

文件：`~/Workspace/AI/Python/zcode-token-usage-statusbar/.worktrees/resource-center/inject-main.cjs`（3488 行，冷文件）。

- **窗口判定** `isMainWindowState` :196-198——`wc.getType() === "window"`。按 Electron 语义，**任何** BrowserWindow 拥有的 webContents 都返回 `"window"`（`type:"panel"` 选项不改变它），所以更新状态窗、CUA 面板、强升弹窗都会通过；`isLocalHostPage` :3044-3051 只验 `file:` 且位于 `process.resourcesPath` 内——CUA 面板加载的 `rendererDir/cua-permission-panel.html` 在 asar 内，**同样通过**。
- **注入与订阅入口** `hook` :3413-3454：`web-contents-created` :3453 + 启动扫尾 :3454；:3414 仅挡非 `"window"` 类型；:3448-3449 `dom-ready`/`did-finish-load` → `injectOverlay`（:3394-3411，门控 = `isMainWindowState` + `isLocalHostPage`）。`pushOnce` :200-218（按窗注入 `mine`/`scope_bindings`/`remote_evidence` :208-213）；泵窗口集合 :824 `webContents.getAllWebContents().filter((wc) => isMainWindowState(wc)...)`；`hasWindows()` :612-614 同判定（`residentAllowed` :615-617 依赖）。
- **逐窗记账全部按 `wc.id` 键**：:223-235（`activeSid`/`windowWorkspaces`/`windowTasks`/`scopeBindings`/`windowQuotaSelections`/`sysmonSubs`/`sysmonConfigs`/`sysmonPaths`/`sysmonRcProto`）；销毁清理 :3418-3438（:3428 `sysmonSubs.delete` → `sysmonSyncSubscribed()`，末窗关闭 `stopResident` :3431-3437）；泵侧兜底修剪 :826-836（:835 死窗摘 sysmon 订阅）。
- **sysmon/资源中心订阅链（多窗并集已实现）**：`handleSysmonRequest` :1546-1594 按窗登记 want/cfg/paths/proto（:1568-1571 按窗协商 proto 2/1）；`sysmonWantAny` :1468-1471；`sysmonSyncSubscribed` :1472-1506——metrics 取并集（:1480-1483）、`intervalMs` 取最小（:1484-1487）、**`unionRc` 多窗 rc 并集** :1491-1494、`setProjectPaths` 全窗路径并集去重限 32（:1500-1503）；帧分发 :1512-1532 只推 `sysmonSubs.get(wc.id)===true` 的窗（:1516），按窗剥 v2（:1519-1526）与按窗过滤项目卷（:1527-1530）；推帧门 :1462-1463。发送侧信任门 `trustedSender` :246-254。
- **若宿主真开出第二个主窗口**：路径完全支持——每窗独立注入、独立 `mine`/scope 绑定、独立 sysmon/RC 订阅、并集合并、销毁即摘（显式为多窗设计，见 :204-205「按窗口注入 mine……不再多窗口共享同一个猜测」、:842-844 v10 分屏多实例注释、:1488-1490 V2 多窗 rc 并集注释）。无需改造。
- **辅助窗误认风险（现状存在、影响有限）**：辅助窗（更新状态小窗、CUA 面板、强升弹窗）两道门都过 → 会被注入浮层 JS、计入泵窗口集合与 `hasWindows()`；但 sysmon/RC 订阅必须由页面自身经 `pollPluginRequests` 可信通道主动协商，这些页面无会话 UI、overlay 挂不上状态条，实际不会发出订阅 → **不会出现「面板被登记为 sysmon 订阅者」**。残余代价：无谓的注入执行、泵 eval、以及辅助窗存活期间 `hasWindows()` 为真推迟 `stopResident`（空闲零进程回收延迟）。

## 不确定项

1. bundle 已 minify 且未运行应用（任务禁止连调试端口）：无法运行时穷举 `executeDesktopCommand`（`Bg`）注册的桌面命令清单，理论上不排除某条冷僻命令间接触发第二次 `cA`/`createWindowInstance`；静态上未见任何此类调用点。
2. `ti`（`ud` 的排除集合）成员未逐一确认，推测为 CUA 面板等辅助窗注册表；不影响结论方向。
3. 「辅助窗注入浮层」的实际行为（更新状态窗/CUA 面板里 overlay 的执行与是否真的永不发 sysmon-sub）是静态推断，未实机验证；若未来宿主给辅助窗加上会话 UI 需复核。
4. 4.0.0 是否保留 3.18.2 的资源管理器单例窗（`resourceManagerWindow`）未在 asar 单独确认（minify 后字符串难锚定）；即便存在，也是单例聚焦语义，不构成第二主窗。
