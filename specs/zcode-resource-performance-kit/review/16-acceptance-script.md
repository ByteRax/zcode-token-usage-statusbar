# 16 · resmon_live_accept.cjs 验收脚本审查（真机运行前）

审查对象：`scripts/resmon_live_accept.cjs`（活动工作树，只读）。
**注意**：审查期间该文件被作者同步修改（861 → 892 行，mtime 2026-11-29 13:42:12，HEAD d2adf4a + 未提交改动）。本报告的 `file:line` 与结论全部基于 **892 行版**（已核对：Escape 已加 `--allow-esc` 门、SIGTERM 已加处理器、restore 已清 acc-mark / 还原面板开合——这些早期发现已在新版消失，不再列出）。

## 结论

**有 1 个 BLOCKER 必须先修**：CDP 断连 / 渲染页重载后脚本既不恢复配置也不重连，会把 tour 中途的配置（含 master 开关与 P-patches 的补丁态）无声留在用户窗口。修完 BLOCKER 与 MAJOR-1/2 后可在真实窗口运行；SIGKILL 属不可恢复残留，只能靠运行纪律规避。

## BLOCKER

### B1 · CDP 断连 / 渲染页重载后无恢复、无重连，配置残留且进程可能挂死
- 严重度：BLOCKER
- 位置：`scripts/resmon_live_accept.cjs:73-101`（Cdp 类）、`:871`（`await withTimeout(S[id](), SCENE_MS, id)`）、`:883-885`（`finally { await restore(); }`）
- 关键原文：Cdp 类只挂了 `open`/`error`（仅用于 ready）与 `message` 监听，**没有 `close` 监听**；`send()` 把 pending 挂进 Map 后对 socket 死亡无感知：
  ```js
  send(method, params) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  ```
- 为什么是问题：真机跑一轮约 4–6 分钟、45+ 场景，期间用户若刷新窗口 / 宿主重建 renderer，WebSocket 死亡后：
  1. `restore()` 里的 `ev("!!window.__zusageRc")`、LS 兜底回写（`:334-335`）都不带超时；若 `ws.send` 不抛而 pending 永不结算（socket 半死、渲染进程忙），**进程永久挂死，summary.json 不落盘，restore 未执行**；
  2. 若 `send` 同步抛错，restore 外层 catch 只记一条 `RESTORE FAIL` 就放弃——**没有任何重连重试**，用户 localStorage 里留下的是脚本最后 persist 的 tour 配置（metrics 全开、skin、protectionMode custom、`zusage3.sec/resTab` 被改），S00 起手 `master(false)`（`:368` 附近）还可能把用户的资源中心留在关闭态。头部注释宣称「跑完（……中途崩溃）一律走 restore()」，与实现不符。
- 最小修法：
  ```js
  // Cdp 构造器内补：
  this.ws.addEventListener("close", () => { this.dead = true; });
  // finally 改为：
  } finally {
    await restore();
    if (cdp.dead) {                                  // 断连：重连一次再补一次 restore
      const pages = await listPages().catch(() => []);
      const p2 = pages.find((p) => /renderer\/index\.html/.test(p.url || "")) || pages[0];
      if (p2) {
        const cdp2 = new Cdp(p2.webSocketDebuggerUrl);
        await cdp2.ready.catch(() => {});
        await cdp2.send("Runtime.enable").catch(() => {});
        // 用 cdp2 重建 ev 后重跑 restore()；仍失败则 console.error 大字警告「配置未恢复」
      } else console.error("!! 渲染页不可达，用户配置未被恢复，请手动检查 localStorage");
    }
  }
  ```

## MAJOR

### M1 · `withTimeout` 不取消场景：超时场景续跑，可在 restore 前后再次改写配置、并造成 S17–S22 重复记录
- 严重度：MAJOR
- 位置：`scripts/resmon_live_accept.cjs:110-119`（withTimeout）、`:871`、场景尾部状态变更点（如 `:612` S42 尾 `await setCfg({ location: "header" })`、`:799` P-patches 循环 `patchOne`）
- 关键原文：
  ```js
  function withTimeout(promise, ms, label) {
    let timer = null;
    return Promise.race([ promise, new Promise((resolve, reject) => { timer = setTimeout(() => reject(...), ms); ...
  ```
- 为什么是问题：`Promise.race` 只放弃等待，场景协程继续跑。一个超时场景（SCENE_MS=150s，例如渲染进程被别的负载拖慢）苏醒后的 `setCfg`/`master`/`patchOne`/`viewport` 会与后续场景甚至 `restore()` 交错：P-patches 超时后，stale 循环可在 restore 的 LS 兜底回写**之后**再 `persistSysmonCfg`，落一个 custom 全关快照进用户 LS；S16 超时后 stale 续跑还会再记 S19–S22，与主循环刚补的 NOT_RUN 占位形成同 id 双记（`counts` 按 status 计数即翻倍，`:884`）。
- 最小修法：加全局闸门，在所有状态变更 helper 入口检查：
  ```js
  let aborted = false;                 // 与 restore 同级
  // finally 开头：aborted = true;
  const setCfg = async (patch) => { if (aborted) return false; ... };
  async function viewport(w, h) { if (aborted) return; ... }
  // patchOne、restore 内的 neutral() 同样处理
  ```

### M2 · S09/S10 顶栏缺失仍判 PASS（S11 同类缺陷的残留）
- 严重度：MAJOR
- 位置：`scripts/resmon_live_accept.cjs:506-517`（responsive）
- 关键原文：
  ```js
  let st = "PASS", notes = [];
  if (g.root && g.root.w) { const c = checkTop(...); if (!c.ok) st = "FAIL"; }
  else { notes.push("无顶栏根（隐藏入口）：..." ); }        // st 仍是 "PASS"
  rec(id, name + " 窄屏", st, ...);
  ```
- 为什么是问题：1024/800px 按 designs/09、10 应保留（降密度）顶栏；若回归导致入口整体消失，这两个场景记 PASS（reason 里只有一句备注），汇总 PASS 计数虚高。S11 的同款问题已修成 FAIL（`:498`），S09/S10 漏改。
- 最小修法：
  ```js
  } else { st = "FAIL"; notes.push(w + "px 顶栏未挂载（designs " + name + " 应保留降级入口）：" + (g.monClass || "")); }
  ```

### M3 · S31 与 S27–S30 只断言控件存在，不验证行为；S31 标题宣称「及恢复」却根本不测恢复
- 严重度：MAJOR（假通过类）
- 位置：`scripts/resmon_live_accept.cjs:692-697`（S31）、`:667-691`（S27–S30）
- 关键原文（S31）：
  ```js
  const allFound = EXP_KEYS.every((k) => found[k]);
  rec("S31-experimental", "31 设置 · 四项实验性优化及恢复", allFound ? "PASS" : "FAIL", ...
  ```
- 为什么是问题：四个实验开关只要**存在**就 PASS；「打开 → appliedState=applied → 关回 off」的恢复链完全没跑。开关接线坏了（点了不落配置、applied 永远 off）也能全绿。S27/S28/S29/S30 同类：只数行数/按钮数（`rows===11 && shift===22`、`int===8 && th===7`、`obs===15`、`patches===13`），不动任何一个控件。
- 最小修法（S31，最小代价拿到行为证据）：
  ```js
  await ev("(function (p) { var r = window.__zusageRc.setCfg(p); if (!r || !r.ok) throw new Error('setCfg'); return true; })({ patches: { pace: true } })");
  await sleep(1400);
  const applied = /"appliedState":"applied"/.test(JSON.stringify(window.__zusageRc.patches()));
  await ev("... setCfg({ patches: { pace: false } })");   // 关回，restore 仍兜底
  // rec 条件改为 allFound && applied
  ```
  S27–S30 若暂不补交互，至少把 reason 里的「结构存在」口径写进 results.md 表头，避免读表人当成行为验收。

## MINOR

### m1 · `setCfg` 的 360ms 重建等待小于最坏重建延迟，且 no-op setCfg 会把 `data-rc-acc-mark` 留在用户按钮上
- 位置：`scripts/resmon_live_accept.cjs:355-359`
- 原文：`if (marked) await waitFor("!document.querySelector('.zu-rc-root [data-rc-acc-mark=\"1\"]')", 360, 25);`
- 问题：顶栏重建走 600ms 对账拍 + 250ms 节流（`05-resmon-topbar.js:111-123`），最坏 ~850ms 才换节点；360ms 等不到就继续点，按下/松开之间重建仍可能吞点击（S06 偶发失败的原始竞态未完全关闭，只会变偶发 FAIL，不会假通过）。另外 setCfg 传相同值时（如 S14 `:614` 重复 ALL_ON）可能不触发重建，标记属性留在用户真实按钮上直到下一次重建（restore `:318` 会兜底摘除，但运行中途残留）。
- 修法：等待上限提到 1200ms；waitFor 超时后主动 `querySelectorAll('[data-rc-acc-mark]').forEach(removeAttribute)` 再继续。

### m2 · restore 的 `setCfg(cfgBackup)` 会覆写内存里的 `customPatchSnapshot`（LS 由兜底字节写挽回）
- 位置：`scripts/resmon_live_accept.cjs:329-333`；`src/overlay/05-resmon-registry.js:259-261`
- 原文（registry）：`if (cur.protectionMode === "custom") next.customPatchSnapshot = Object.assign({}, cur.patches);`
- 问题：P-patches 把 protectionMode 停在 `custom`；restore 切回用户原模式（非 custom）时，registry 把脚本的全关快照写进 `next.customPatchSnapshot` 并 persist。最终 LS 被字节级回写纠正，但**内存态**与 LS 不一致直到重载；若用户在重载前又改任一设置，persist 会把被覆写的快照写回 LS，用户原自定义快照丢失。
- 修法：restore 在 `setCfg(cfgBackup)` 之后补一句 `setCfg({ protectionMode: backup.protectionMode, patches: backup.patches, customPatchSnapshot: backup.customPatchSnapshot })`（第二次调用 toMode===cur，不再触发快照改写路径），或接受现状并在注释里写明依赖兜底字节写。

### m3 · S23 `manual:true` 但状态记 PASS，计入 PASS 计数
- 位置：`scripts/resmon_live_accept.cjs:569`
- 原文：`rec("S23-browser", ..., ok ? "PASS" : "FAIL", { shot: s, manual: true, reason: "...真实 guest 归因需打开内置浏览器面板人工复核" });`
- 问题：文本断言（边界注记存在）是有效的，但 `pass: status === "PASS"` 使它进 PASS 计数，读者容易当成场景全项通过。修法：状态记 `"MANUAL"`（文本存在与否放 reason），或 summary counts 单列 `PASS(manual)`。

### m4 · S26-nav 在 S32 内无条件记 PASS
- 位置：`scripts/resmon_live_accept.cjs:704`
- 原文：`rec("S26-nav", "设置导航出现「资源与性能中心」分区", "PASS", { reason: "resmon 导航项与分区已验证（26–32 各步）" });`
- 问题：它不是独立断言——若 `openResmonSec` 在 S32 抛错（导航项缺失），S32 记 FAIL 而 S26-nav 这行**根本不出现**（也不在 ORDER，无占位）；若 S32 的 `ok` 为假（如 dlog 缺失），S26-nav 仍记 PASS。语义与汇总脱钩。修法：把 S26-nav 并入 ORDER 用真实判定，或改为 `sel === "true" ? "PASS" : "FAIL"` 与 S32 同源。

### m5 · S12 注入值固定，依赖用户阈值默认值
- 位置：`scripts/resmon_live_accept.cjs:601-611`（cpu 93 / mem 92.4 / disk free 6%）
- 问题：用户若把 cpuCrit 调到 >93、memCrit >92.4、diskFreeCrit <6，注入帧不触发红色，场景假 FAIL。修法：注入前读 `cfg().thresholds`，按阈值 +10 动态生成注入值。

### m6 · 截图区域含工作区路径与用量信息，隐私边界比「会话正文」宽
- 位置：`scripts/resmon_live_accept.cjs:154-176`（REGIONS 的 `header` / `bar` 区域）
- 问题：`header[data-testid="workspace-header"]` 整宽截图包含 `workspace-path`（项目绝对路径/目录名）；`.zusage-root` 状态条包含模型名与 token 用量。证据目录若外发（贴 issue、归档）即带出这些信息。技术裁剪本身正确（见「已核对」）。修法：header 区域改为只截 `header` 右侧操作组（`lastElementChild` 的 rect），bar 区域保留（本就是被测对象），README/说明里写明证据目录含项目路径。

### m7 · 依赖 Node ≥21 的全局 WebSocket，无引擎守卫
- 位置：`scripts/resmon_live_accept.cjs:75`
- 问题：`new WebSocket(url)` 在 Node <21 无全局定义，构造即 ReferenceError。失败发生在任何变更之前（安全失败），但报错信息不友好。修法：入口检查 `typeof WebSocket === "function"` 并提示 Node 版本。

## 逐场景断言一览

「假通过？」= 最坏情况下功能没生效是否仍记 PASS。

| id | 判定条件摘要 | 假通过？ | 建议 |
|---|---|---|---|
| S00-baseline | 关后 3s 内 `.zu-rc-root` 消失；`g.root` 不存在 | 否（负向断言实在） | — |
| S13-loading | cpu view state ∈ loading/unknown，否则 NOT_RUN | 否（NOT_RUN 不计 pass） | — |
| S01-default | checkTop 几何全过（c.ok） | **是（弱）**：0 个指标段的空顶栏、scope 非系统也能过 | 补 `/系统|System/.test(g.scopeTxt) && g.metrics >= 2` |
| S02-A | c.ok && legend===1 && !legendInline | 否 | — |
| S03-B | c.ok && legendInline===1 && legend===1 | 否（已修） | — |
| S04-electron | c.ok && scopeTxt 匹配 应用/App | 否 | — |
| S05-plugin | 同上（插件/Plugin） | 否 | — |
| S06-menu | open && escClosed && items 精确序 && menuitemradio && checked===1 | 否（真窗口经外点关闭，reason 已标注） | — |
| S07-all | c.ok && vis+fold===11 && fold===ovfN && ovf 存在性一致 | 否 | — |
| S08-overflow | open && menuitem && rows===+N && hasAll | 弱：不校验折叠项与菜单行一一对应 | 可接受 |
| S09-1024 | 仅 checkTop；无根时**仍 PASS** | **是（M2）** | 见 M2 |
| S10-800 | 同上 | **是（M2）** | 见 M2 |
| S11-icon | 无根判 FAIL + iconly + data-rc-icon；S11-restore 校验视口还原 | 否（已修） | — |
| S16-overview | opened && 锚点下方 && 宽≤450.5 && head/foot && tabs===6 | 否 | — |
| S17–S22 | aria-selected 目标 Tab && chars>40 && 无横向溢出 | 弱：chars>40 对错误文案也成立 | 可接受（有截图） |
| T-esc | 真窗口恒 NOT_RUN（--allow-esc 才真测） | 否 | — |
| S23-browser | 边界注记文本存在；manual:true 但记 PASS | 计数口径问题（m3） | 见 m3 |
| S25-narrow-tip | w≤iw−15 && x≥0 && 无横滚；stats 只报不判 | 弱：0 统计卡也能过 | 补 `j.stats > 0` |
| S12-critical | reds≥3 && redIcos≥1（注入帧） | 否（假 FAIL 风险见 m5） | — |
| S14-stale | 头部含 过期/stale，否则 NOT_RUN | 否 | — |
| S15-unavailable | caps 含 temperature:system && cpu:plugin && 文本 不适用/共享进程，否则 NOT_RUN | 否 | — |
| S26-display | aria-selected && skins===3 && master && chars>200 | 弱（存在性） | 可接受 |
| S27-order | rows===11 && shift===22 && sel && prio===11 | **是（M3，纯存在性，不测拖拽/移位）** | 见 M3 |
| S28-resources | int===8 && th===7 && therr；caps 只报不判 | **是（M3）** | 补 `j.caps > 0` 及至少一项 caps 文本 |
| S29-observe | obs===15 && main | **是（M3，不测开关行为）** | 见 M3 |
| S30-optimize | presets===3 && patches===13 && balancedDisabled===true | **是（M3）** | 见 M3 |
| S31-experimental | 四个开关**存在**即 PASS；标题称「及恢复」 | **是（M3）** | 见 M3 |
| S32-maintenance | 6 个 act 按钮 && dlog 存在 | 存在性（可接受）；S26-nav 见 m4 | — |
| S34–S37 | 子页存在 && 文本正则 && 返回钮存在 | 弱（单侧正则），有截图佐证 | 可接受 |
| S38-narrow-set | ox===false && secOx===false（null 判 FAIL） | 否 | — |
| S39-light-set | 页面确实变浅色才 PASS，否则 MANUAL | 否（已修） | — |
| S33-conflict | lagfix()===null && 无横幅；检测到外部 lagfix 判 FAIL | 否（保守方向正确） | — |
| S40-remote | 恒 NOT_RUN | 否 | — |
| S41-disabled | 顶栏撤除 && `.it`>0 | 边缘：用户状态条合法为空时假 FAIL | reason 已带计数，可接受 |
| S42-legacy | 顶栏未挂 && 旧位置格存在 | 否 | — |
| P-observe | started && frame.n>0 && p95 有限，遮挡时如实 FAIL | 否 | — |
| P-report | 长度>400 && 无 /Users//http 路径 URL | 否（负向脱敏检查） | — |
| P-patches | 13 项均有状态条目 && 全关后无 applied | 否（中断残留见矩阵） | — |
| RESTORE | 四键逐字节与备份一致 | 否（但断连时可能根本没跑到，见 B1） | — |

## 残留状态矩阵

✱=会残留；—=已恢复/不适用。LS 四键=zusage3.show/sysmonCfg/sec/resTab。

| 结束方式 | LS 四键 | master 开关 | 内存 cfg 与 LS 分歧 | P-patches 补丁态 | 视口/媒体模拟 | Tooltip/菜单/面板 | data-rc-acc-mark | 进程/输出 |
|---|---|---|---|---|---|---|---|---|
| 正常结束 | 恢复（字节级校验） | 恢复 | 短暂（见 m2，重载即消） | 恢复 | 清除 | 关闭（面板还原开合态） | 摘除 | summary/results 落盘 |
| 单场景抛错 | 同上 | 同上 | 同上 | 同上 | 同上 | 面板由 restore 关 | 同上 | 该场景记 FAIL |
| 单场景超时（150s） | **可能被 stale 续跑改写（M1）** | 同左 | 同左 | **可能留 applied（M1）** | stale 续跑可能再改 | 同左 | 可能残留 | S17–S22 可能双记 |
| --max-ms 用尽 | 恢复（未跑场景记 NOT_RUN） | 恢复 | 短暂 | 恢复 | 清除 | 关闭 | 摘除 | 正常落盘 |
| SIGINT 一次 | 恢复 | 恢复 | 短暂 | 恢复（restore 内 setCfg 回原模式触发卸载） | 清除 | 关闭 | 摘除 | exit 130，无 summary |
| SIGINT 二次 | **残留** | **残留** | 是 | **残留 applied** | **残留** | **残留** | 残留 | exit 130，无任何输出 |
| SIGTERM | 恢复（:350 已挂处理器） | 恢复 | 短暂 | 恢复 | 清除 | 关闭 | 摘除 | exit 130，无 summary |
| SIGKILL / 崩溃 | **全部残留（S00 起即 master off）** | **残留** | — | **最后 applied 的补丁留到下次重载** | **Emulation override 留存** | **残留** | 残留 | 无输出（不可程序化恢复，只能运行纪律规避） |
| 渲染页重载 / CDP 断连 | **残留（脚本版本被新页面读走）** | **残留** | 重载后按 LS 生效 | 配置若停在 custom 关闭态则不 applied | 重载清模拟 | 重载清浮层 | 消失 | **可能永久挂死或仅记 RESTORE FAIL（B1）** |

另：`resmon-log-config`（诊断日志）**不会被脚本打开**——它由 `cfg.diagnostics.log` 驱动（`05-resmon-settings.js:1243-1263`），脚本对 `[data-zu-rc-key="diaglog"]` 只做存在性检查（`:701`），P-observe 设的是 `observe:true`（perf 观测器，非日志），restore 经 setCfg(cfgBackup)+LS 兜底双双覆盖。`window.__zuPatchDevBypass` 仅内存，restore 与 P-patches 自身都会删除；SIGKILL 后随页面重载消失。

## 已核对无问题项

- **Escape 键路径**（C 项重点）：真实窗口默认不发任何按键——`pressEsc` 走 `closeOverlays()`（tipHide + body pointerdown，`:226-235`）；`Input.dispatchKeyEvent` 仅在 `--allow-esc`（无头夹具）下发 Escape，T-esc 在真窗口如实记 NOT_RUN（`:557`）。无在输入框按键的可能。
- **鼠标点击**：全部 `clickSel` 目标均为插件 UI（.zu-gear、.zu-navitem、.zu-rc-tab、data-zu-rc-act、.zu-rc-scope、.zu-rc-ovf），无会话区点击；`neutral()` 只 mouseMoved（button:"none"）。rect→dispatch 间 120ms 布局漂移属固有低概率风险，命中错位时点的是插件相邻控件。
- **无其他副作用**：不输入文本、不发送消息、不动剪贴板、不触发下载（S34 明确不点复制/下载，`:726`）；滚动仅限设置面板内（`.zu-settings-body.scrollTop`、resmon 控件 scrollIntoView）；文件写入仅在 `OUT` 目录；`resetall`/`restore`/`report` 等危险 act 按钮从不点击。
- **S12 注入帧代际安全**：store 对 gen 回退按「采样器重启」整帧接受（`05-resmon-store.js:75-83`），合成 gen=900001 不会毒化后续真实帧。
- **S16 Tab 循环指针中性化**（D3）：循环前 `await neutral(); await sleep(400);`（`:543-545`），循环内走 `__zusageRc.tip()` API，不在指针下切页——已按 2026-11-29 夹具教训修复。
- **shot() 区域裁剪**（D1）：clip 坐标取自 `getBoundingClientRect`（视口 CSS px）+ `captureBeyondViewport:false` + `innerWidth/innerHeight` 收边，三者同一坐标系；dpr≠1 只放大输出像素不偏移区域；模拟视口场景（S09/10/11/25/38）读的是模拟后 innerWidth，自洽。不会漏 header/panel/tip/menu/bar 五类区域，正文不进截图（隐私边界见 m6）。
- **restore 完整性**（能跑到的路径上）：LS 四键字节级回写+校验、master 还原、setCfg(cfgBackup)、清视口/媒体模拟、删 dev bypass、摘 acc-mark、面板还原 `panelOpen0` 开合态、tipHide+外点关菜单；RESTORE 不一致会如实记 FAIL。
- **信号处理**：SIGINT/SIGTERM 均先 restore 再 exit 130（`:343-350`）；二次信号立即退出（设计取舍，已列入矩阵）。
- **NOT_RUN/MANUAL 语义**：`pass: status === "PASS"`，NOT_RUN/MANUAL 不计通过；S17–S22 占位去重逻辑（`:868-872`）在 S16 正常完成时正确。
- **补丁链为渲染端内存包装**（非引擎文件改写）：`05-perf-patch-registry.js` 只包装 target[method] 引用，还原只认自己的包装、host 换引用记 hostReplaced；P-patches 结束断言「全关后无 applied」，restore 的 setCfg 回原模式触发 zuPatchSync 卸载。
- P-patches 之后 S05 的 setCfg 回 system、S42 尾回 header 等「场景自清理」均在，未发现依赖隐式顺序的配置泄漏（超时续跑除外，见 M1）。
