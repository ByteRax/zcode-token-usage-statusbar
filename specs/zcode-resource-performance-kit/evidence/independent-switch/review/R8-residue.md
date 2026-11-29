# R8 全仓残留引用清查（resource-center 工作树）

日期：2026-11-29；范围：全工作树（排除 .git/、.worktrees/、node_modules/、specs/zcode-resource-performance-kit/evidence/）。
定向回归：overlay-resmon-{hooks,settings,registry,topbar,store,tooltip} + overlay-perf-{observe,patches,patch-registry} + overlay-sysmon + overlay-lifecycle + overlay-subagent-row 共 12 文件，430/430 全绿。

## A. 代码与测试残留：3 处（1 处仅注释、2 处属 specs 设计期冻结物）

1. tests/overlay-lifecycle.test.cjs:1061 | `h.window.__zusageRc.master(1);   // 观测总门（state.show.sysmon）` | 注释把 master 等同于 state.show.sysmon（旧借用语义），实际 master 已写 cfg.enabled；行为断言本身正确（用例全绿、无让位假设） | 建议改注释为「观测总门（cfg.enabled）」；同文件 1053 行「（此时 sysmon=0，观测未启）」措辞同源过时。
2. specs/zcode-resource-performance-kit/demo/index.html:14,23,24,25,54 | `defaults=()=>({enabled:true,location:'header',...})`、`cfg.location==='legacy'`、设置页「展示位置」select | 设计期 QA 原型页仍实现已删除的 location/legacy 与「展示位置」设置项 | 设计冻结物，非产品代码；建议在 kit 顶部加「已过时」标注或按 plans/01 的 2026-11-29 决定同步，由维护者决定。
3. specs/zcode-resource-performance-kit/tools/test_demo.py:51、tools/render_designs.py:58 | `demo.config({location:"legacy"})` / `demo.config({location:'legacy'})` | 同上，驱动原型页的旧配置键 | 同上。

无行为级残留：src/overlay 与产物 overlay.js 中 zuRcMountSync / zuRcBootMounted / zuRcTopMountPulse / zu-rc-loc / cfg.location 读取全部为 0 命中；`delete out.location`（05-resmon-registry.js:218）是合法迁移。zuRcMounted 仅剩定义+门面（05-resmon-zz-boot.js:232/241 ↔ 产物 22633/22624），无任何让位/采样消费方；zuRcTopMounted 仅 topbar 内部（05-resmon-topbar.js:137/141/152）+ 门面 mounted()。master() 全部调用点（overlay-lifecycle、resmon_live_accept.cjs、门面自身）均只当 cfg.enabled 总开关用，无调用方假设其联动状态条格。state.show.sysmon 的 12 处命中全部是状态条格自身开关（07:1549 格面、11:1919 compact chip、12:1418 窄宽探针、种子默认、promo/host.html 夹具、测试格开关断言），合法。

## B. 主进程 / Python：0 处

inject-main.cjs、sysmon-client.cjs、mobile-relay.cjs、zusage.py、usage_mcp.py、resmon_tool.py、其余 scripts/*.py|*.cjs：show.sysmon / location / 挂载符号均 0 命中。RC 采样意愿由 12-instance-mount-and-boot.js:1423 的 `zuRcMasterOn()`（cfg.enabled）独立上报，与格开关（1418 行）互不抑制——新规则已落实。scripts/resmon_live_accept.cjs、resmon_fixture_shots.py、resmon_fixture_accept.sh 均按「两套独立开关」写（master=cfg.enabled，格开关经真实复选框恢复）。

## C. 技能 / 命令 / 规则文档：0 处

commands/resource-monitor.md、skills/**、.zcode/skills/**、.zcode/rules/*.md、AGENTS.md、config.example.json、tests/README.md：无「用排序卡系统状态开关资源中心」、无「展示位置」残留。docs/user-guide.md:319 明确「两个独立的开关，可以同时开着」；specs/resource-performance-center.md:127、specs/resource-center-ui.md:32、plans/01-product-ui-spec.md:5 均带 2026-11-29 决定记录。phase0/07、phase0/08:104、review/05|08|11|14|15|16|18 为审查期快照（按当时代码描述旧门控/location），属冻结审计记录，resource-center-interfaces.md:102/296 已写明「不再/已删除」。

## D. 插件副本一致性：一致

cmp 逐字节一致（14 文件）：overlay.js、inject-main.cjs、turn-stats.js、quota-client.cjs、model-puller.cjs、mobile-relay.cjs、engine-patch.cjs、sysmon-client.cjs、usage_mcp.py、zusage.py、token_rate.py、token_pricing.py、usage_stats.py、renderer_bridge.py。

## 其他核对

- 生成产物 overlay.js / plugins/…/overlay.js 与 src/overlay 分片命中行号一一对应，无产物领先/滞后。
- zusage-mobile.user.js / zusage-mobile.debug.user.js 内嵌 OVERLAY_CODE 不含资源中心（__zusageRc=0、zuRcMasterOn=0），为发版前旧快照——按仓库规则油猴发布快照只在正式发版时重建，非残留缺陷；提醒：正式发版前需跑 build_mobile_userscript.py。
