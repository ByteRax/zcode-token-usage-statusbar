# UI 一致性迁移状态（Phase 0 库存的逐条结论）

本表由 Phase 0 的全量库存（76 个 UI 条目）逐条给出最终状态与证据，是 [ui-design-system.md](../../specs/ui-design-system.md) §9「迁移率按库存的适用条目计」的明细。数字与状态对应浮层代际 v509 / v513 / v516 落地后的主线；之后的新改动不回写本表——需要重算时按下面的规则重新盘点，不要手改个别行。

## 状态的含义（取最弱的一项）

| 状态 | 含义 |
|---|---|
| migrated | 这一条的公共视觉语义已由设计系统提供（语义 Token、公共原语、格式化公共层或图标注册表），并且没有登记在册的剩余债务 |
| deferred | 颜色取值已经全部经语义 Token（宿主变量可达时取值逐处不变），但外壳 / 结构统一没有做，已登记为规格 §11.3 的债务 |
| unchanged-compatible | 不需要迁移、或迁移不适用：本端自有实现（别名 / 常量已备、由黄金样本锁住）、非视觉的挂载 / 数据链、所在分片没有可映射的宿主颜色引用 |
| N/A | 基线时不存在或不可达。本表里原来只有一条（套餐额度明细弹框，基线时不存在）；它其后已新增，所以按现行规则重新判定、不再计 N/A（表中为 deferred：Token 层已迁、外壳未统一） |

## 汇总

- 适用条目 76 / 76（N/A 0 条；逐条状态 migrated 6 + deferred 59 + unchanged-compatible 11 = 76）。
- **Token 层**：桌面分片里宿主变量名能映射到语义 Token 的颜色引用 100% 已包装（合计 1040 处、20 个分片，规则锁 `tests/overlay-ui-token-wraps.test.cjs` 要求候选恒为 0）；映射不上的 135 处（19 个宿主变量）登记在规格 §11.3。
- **结构 / 原语层**：公共原语 3 个、调用点 4 处；格式化纯函数 7 个、桌面薄 wrapper 5 个；图标注册表 1 个（资源中心字典已收敛为别名视图）。其余外壳统一列为债务。
- 逐条状态：migrated 6、deferred 59、unchanged-compatible 11。
- 口径提醒：deferred 占多数是如实的——「颜色经 Token」是机械可验证的共性，已经全量做完；「外壳长得一样」做不到逐字节不变，没有硬做。

## 已知缺口（本轮发现、未修改生产行为）

- `.zu-mp-ov`（联系我 / 模型拉取遮罩）里的 `.zu-mp-modal` 卡片声明了 `aria-modal="true"`，但遮罩没有 Tab 焦点循环，Esc 关闭后也不把焦点还回触发处；`scripts/ui_visual_accept.cjs` 把它记为已知缺口（不判失败，要求前后两版一致）。设置面板与子代理面板是非模态的，Tab 走出去属于既有设计。
- 不可映射的 19 个宿主变量里有 8 个在宿主中根本不存在（恒取各自的回退字面量），语义明确的几项需要逐处核对桌面对比度后单独迁移。

## 明细

| 条目 | 端面 / 类别 | 组件 | 归属 | 状态 | 依据与证据 |
|---|---|---|---|---|---|
| `desktop-chart-heat` | desktop / charts | 热力日历(月份导航) | 04、04、04 | **deferred** | 宿主颜色引用 109 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 04、04、04；测试 overlay-speed-v3-heat.test.cjs, overlay-speed-heatmap.test.cjs |
| `desktop-chart-model-table` | desktop / charts | 统计卡模型明细表(五列 token·次数·费用·? + 副行/卡片化) | 07 | **deferred** | 宿主颜色引用 9 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 07；测试 overlay-stat-responsive.test.cjs, overlay-session-tip-layout.test.cjs |
| `desktop-chart-quota-segs` | desktop / charts | .zu-quota 分段轨道(quotaSegs/进度) | 11、11 | **migrated** | 分段走 zuQuotaSegHtml（规格 §11.1）；宿主颜色引用 10 处经语义 Token；分片 11、11；测试 overlay-quota-geometry.test.cjs, overlay-quota-chip.test.cjs |
| `desktop-chart-resmon-trend` | desktop / charts | 资源六 Tab tooltip 内趋势图 | 05、05、05 | **deferred** | 宿主颜色引用 272 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 05、05、05；测试 overlay-resmon-tooltip.test.cjs |
| `desktop-chart-speed-bars` | desktop / charts | V3 速度柱状图(zu-sv 图区) | 04、04、04 | **deferred** | 宿主颜色引用 109 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 04、04、04；测试 overlay-speed-v3-charts.test.cjs, overlay-speed-chart.test.cjs |
| `desktop-chip-gear` | desktop / statusbar_chip | ⚙齿轮(条最右)+更新红点 | 01、06 | **deferred** | 宿主颜色引用 601 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 01、06；测试 overlay-notes.test.cjs, overlay-lifecycle.test.cjs |
| `desktop-chip-more-fold` | desktop / statusbar_chip | 「···」入口+body 级 .zu-more-panel | 06、07、12 | **deferred** | 宿主颜色引用 568 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 06、07、12；测试 overlay-statusbar-layout.test.cjs, overlay-settings.test.cjs |
| `desktop-chip-rotator` | desktop / statusbar_chip | 状态条轮播段(zu-rot-*) | 04、04、04 | **deferred** | 宿主颜色引用 381 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 04、04、04；测试 overlay-status-rotator.test.cjs |
| `desktop-chip-speed-cell` | desktop / statusbar_chip | 状态条速度格(.ico+数值,固定槽) | 07、12 | **deferred** | 宿主颜色引用 9 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 07、12；测试 overlay-speed-slot.test.cjs, overlay-rate.test.cjs |
| `desktop-chip-stat-cells` | desktop / statusbar_chip | 本轮/会话/工具/今日/子代理/项目 数字格(data-zu-key) | 06、07 | **deferred** | 宿主颜色引用 568 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 06、07；测试 overlay-statusbar-layout.test.cjs, overlay-subagent-row.test.cjs |
| `desktop-chip-statusbar-row` | desktop / statusbar_chip | .zusage-root | 06、12 | **deferred** | 宿主颜色引用 559 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 06、12；测试 overlay-statusbar-layout.test.cjs, overlay-compact.test.cjs |
| `desktop-dialog-compact-confirm` | desktop / complex_interaction | .zu-compact-dlg(压缩上下文确认) | 06、11、11 | **deferred** | 宿主颜色引用 569 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 06、11、11；测试 overlay-compact.test.cjs, overlay-tip-outside-close.test.cjs |
| `desktop-dialog-confirm-shell` | desktop / complex_interaction | zuConfirm(title,desc,okText,onOk) 通用确认框 | 01 | **deferred** | 宿主颜色引用 42 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 01；测试 overlay-enhance-history-table.test.cjs |
| `desktop-dialog-model-pull` | desktop / complex_interaction | .zu-mp-host/.zu-mp-ov(模型拉取/选择供应商/联系我 全屏遮 | 06、09 | **deferred** | 宿主颜色引用 561 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 06、09；测试 overlay-model-pull.test.cjs, overlay-model-confirmation.test.cjs |
| `desktop-dialog-quota-detail` | desktop / complex_interaction | (不存在) | 05、05 | **deferred** | 基线（v507）时不存在，其后新增；宿主颜色引用 62 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 05、05；测试 — |
| `desktop-dialog-rotator-pack` | desktop / complex_interaction | .zu-rot-pk-dlg(词包查看全屏弹框) | 05、05、05 | **deferred** | 宿主颜色引用 272 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 05、05、05；测试 overlay-status-rotator.test.cjs |
| `desktop-rotator-preview-card` | desktop / complex_interaction | ⚙轮播分区底部实时预览卡(rotPreview) | 05、05、05 | **deferred** | 宿主颜色引用 274 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 05、05、05；测试 overlay-status-rotator.test.cjs, overlay-settings.test.cjs |
| `desktop-settings-about` | desktop / settings | section.zu-settings-section[data-sec=abo | 06 | **deferred** | 宿主颜色引用 559 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 06；测试 overlay-settings.test.cjs |
| `desktop-settings-autocompact` | desktop / settings | 自动压缩阈值注入设置(开关+百分比数值+状态行) | 09 | **deferred** | 宿主颜色引用 2 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 09；测试 overlay-autocompact.test.cjs |
| `desktop-settings-bar-order` | desktop / settings | .zu-layout-card 排序卡(barOrderSettingsHtml | 06、09 | **deferred** | 宿主颜色引用 561 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 06、09；测试 overlay-statusbar-layout.test.cjs, overlay-settings.test.cjs |
| `desktop-settings-display` | desktop / settings | data-sec=display 通用区(显示项/排布/单位/语言/cmdk 加 | 09 | **deferred** | 宿主颜色引用 2 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 09；测试 overlay-settings.test.cjs, overlay-cmdk-widen.test.cjs |
| `desktop-settings-enhance-provider` | desktop / settings | data-sec=enhance-provider 提示词增强供应商+测试区 | 09 | **deferred** | 宿主颜色引用 2 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 09；测试 overlay-prompt-enhance.test.cjs, overlay-enhance-test-area.test.cjs |
| `desktop-settings-general` | desktop / settings | section.zu-settings-section[data-sec=gen | 06、09 | **deferred** | 宿主颜色引用 561 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 06、09；测试 overlay-settings.test.cjs, overlay-ctxbtn.test.cjs |
| `desktop-settings-mobile-relay` | desktop / settings | section.zu-settings-section[data-sec=mob | 06、09 | **deferred** | 宿主颜色引用 561 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 06、09；测试 overlay-mobile-context.test.cjs, mobile-relay-gating.test.cjs |
| `desktop-settings-perf-patches` | desktop / settings | 性能优化补丁设置(9 常规+4 实验,登记/还原) | 05、05、05 | **deferred** | 宿主颜色引用 272 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 05、05、05；测试 overlay-perf-patches.test.cjs, overlay-perf-patch-registry.test.cjs |
| `desktop-settings-quota-sources` | desktop / settings | data-sec=quota 额度源面板(.zu-quota-enable/.z | 09 | **deferred** | 宿主颜色引用 2 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 09；测试 overlay-settings.test.cjs, quota-source-lifecycle.test.cjs |
| `desktop-settings-resmon` | desktop / settings | 资源与性能中心五分类设置(.zu-rc-tabs role=tablist) | 05、05、05 | **deferred** | 宿主颜色引用 272 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 05、05、05；测试 overlay-resmon-settings.test.cjs |
| `desktop-settings-rotator` | desktop / settings | section.zu-settings-section[data-sec=rot | 05、05、05 | **deferred** | 宿主颜色引用 274 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 05、05、05；测试 overlay-status-rotator.test.cjs, overlay-settings.test.cjs |
| `desktop-settings-shell` | desktop / settings | .zusage-panel+.zu-settings-section[data- | 09 | **deferred** | 宿主颜色引用 2 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 09；测试 overlay-settings.test.cjs, overlay-lifecycle.test.cjs |
| `desktop-settings-stats` | desktop / settings | section.zu-settings-section[data-sec=sta | 06、09 | **deferred** | 宿主颜色引用 561 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 06、09；测试 overlay-settings.test.cjs, overlay-det-backfill.test.cjs |
| `desktop-settings-update` | desktop / settings | data-sec=update 更新分区+.zu-notes-history 历 | 09 | **deferred** | 宿主颜色引用 2 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 09；测试 overlay-notes.test.cjs, plugin-updater.test.cjs |
| `desktop-states-empty-compact-turn` | desktop / states | 压缩轮不显示「本轮统计不可用」;真实零输出轮仍明示(v74) | 03、06 | **deferred** | 宿主颜色引用 559 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 03、06；测试 overlay-compaction-rows.test.cjs |
| `desktop-states-loading-det` | desktop / states | [data-zusage-loading-status] 加载占位行 | 03 | **unchanged-compatible** | 逻辑层分片（02 / 03）没有可映射的宿主颜色引用；速率档位色、状态色属业务色，按不变量不并入语义 Token（规格「目标与不变量」）；分片 03；测试 overlay-det-backfill.test.cjs, overlay-det-line-grace.test.cjs |
| `desktop-states-quota-status` | desktop / states | quotaStatusText 状态文案(正常/stale/error/team | 01 | **deferred** | 宿主颜色引用 42 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 01；测试 overlay-quota-chip.test.cjs |
| `desktop-states-resmon-severity` | desktop / states | 指标注册表(severity 预警档位/face/cfg) | 05、05、05 | **deferred** | 宿主颜色引用 272 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 05、05、05；测试 overlay-resmon-registry.test.cjs, overlay-sysmon.test.cjs |
| `desktop-states-speed-kinds` | desktop / states | 速度八态 kind 体系(avg/real/estimate/tool/tool | 02 | **unchanged-compatible** | 逻辑层分片（02 / 03）没有可映射的宿主颜色引用；速率档位色、状态色属业务色，按不变量不并入语义 Token（规格「目标与不变量」）；分片 02；测试 overlay-tps-band.test.cjs, overlay-speed-v2.test.cjs |
| `desktop-subpanel-detail` | desktop / complex_interaction | .zusage-panel 子代理浮层+.zu-sub-pop 预览 | 08、10 | **migrated** | 子代理行式 tooltip 的 CSS 走 zuRtCss（规格 §11.1）；宿主颜色引用 7 处经语义 Token；分片 08、10；测试 overlay-subpanel.test.cjs, overlay-substat.test.cjs |
| `desktop-tip-cost` | desktop / stat_tooltip | 统计卡费用列+fx 悬停(fmtMoney/costTipRow) | 07 | **migrated** | 金额走 zuMoney 薄 wrapper（规格 §12）；宿主颜色引用 9 处经语义 Token；分片 07；测试 overlay-cost-tip.test.cjs, overlay-fx-tip-keepalive.test.cjs |
| `desktop-tip-ctx-compact-annotation` | desktop / stat_tooltip | .zu-ctx-bkd-tok+.zusage-ctx-bkd-tip(压缩标注 | 06、11、11 | **deferred** | 宿主颜色引用 569 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 06、11、11；测试 overlay-compaction-rows.test.cjs, overlay-ctxband.test.cjs |
| `desktop-tip-enhance-history` | desktop / stat_tooltip | 增强历史表面板(清空/删除经 zuConfirm) | 01、09 | **deferred** | 宿主颜色引用 44 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 01、09；测试 overlay-enhance-history-table.test.cjs, overlay-enhance-cache.test.cjs |
| `desktop-tip-git` | desktop / stat_tooltip | .tip.zusage-git-tip | 01 | **deferred** | 宿主颜色引用 42 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 01；测试 overlay-git-chip.test.cjs, overlay-git-geometry.test.cjs |
| `desktop-tip-project` | desktop / stat_tooltip | .zu-project-tip.zu-stat-tip--project[dat | 07 | **deferred** | 宿主颜色引用 9 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 07；测试 overlay-project-tip.test.cjs, overlay-stat-responsive.test.cjs |
| `desktop-tip-quota` | desktop / stat_tooltip | .zusage-quota-tip(quotaTipHTML) | 01 | **migrated** | 行与 CSS 走 zuRtRow / zuRtCss（规格 §11.1）；宿主颜色引用 42 处经语义 Token；分片 01；测试 overlay-quota-chip.test.cjs, overlay-quota-geometry.test.cjs |
| `desktop-tip-resmon` | desktop / stat_tooltip | .zu-rc-tabs/.zu-rc-stat/.zu-rc-tbl 六 Tab | 05、05、05 | **deferred** | 宿主颜色引用 272 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 05、05、05；测试 overlay-resmon-tooltip.test.cjs, overlay-resmon-scope.test.cjs |
| `desktop-tip-session` | desktop / stat_tooltip | .zu-stat-tip--session[data-zu-w=600] | 07 | **deferred** | 宿主颜色引用 9 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 07；测试 overlay-session-tip-layout.test.cjs, overlay-stat-responsive.test.cjs |
| `desktop-tip-speed-v3` | desktop / stat_tooltip | .zu-sv-*/.zu-sv3-fpop(V3 速度统计卡) | 04、04、04 | **deferred** | 宿主颜色引用 109 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 04、04、04；测试 overlay-speed-v3-view.test.cjs, overlay-speed-v3-core.test.cjs |
| `desktop-tip-subrate` | desktop / stat_tooltip | .zusage-subrate-tip(.rt-row 行式) | 01、08 | **deferred** | 宿主颜色引用 49 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 01、08；测试 overlay-subrate.test.cjs, overlay-subagent-row.test.cjs |
| `desktop-tip-today` | desktop / stat_tooltip | .zu-stat-tip--today[data-zu-w=600] | 07 | **deferred** | 宿主颜色引用 9 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 07；测试 overlay-today-tip-layout.test.cjs, overlay-stat-responsive.test.cjs |
| `desktop-tip-tools` | desktop / stat_tooltip | .zu-stat-tip--tools[data-zu-w=450] | 07 | **deferred** | 宿主颜色引用 9 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 07；测试 overlay-tools-tip-layout.test.cjs |
| `desktop-tip-tps-band-legend` | desktop / stat_tooltip | tpsBandLegend 档位说明(速率 tooltip/compact tp | 02 | **unchanged-compatible** | 逻辑层分片（02 / 03）没有可映射的宿主颜色引用；速率档位色、状态色属业务色，按不变量不并入语义 Token（规格「目标与不变量」）；分片 02；测试 overlay-tps-band.test.cjs, overlay-speed-slot.test.cjs |
| `desktop-tip-turn` | desktop / stat_tooltip | .zu-stat-tip.zu-stat-tip--turn[data-zu-w | 07 | **deferred** | 宿主颜色引用 9 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 07；测试 overlay-turn-tip-layout.test.cjs, overlay-rate.test.cjs |
| `desktop-tip-upd-note` | desktop / stat_tooltip | .zusage-upd-note-tip(齿轮悬停更新日志卡) | 01 | **deferred** | 宿主颜色引用 42 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 01；测试 overlay-notes.test.cjs |
| `ext-view-context` | extension / other_surface | ui://zcode-token-usage-statusbar/context | extension-view-context.j | **unchanged-compatible** | 本端自有实现：别名 / 常量已备、无生产消费者，行为由黄金样本锁住（规格 §6）；分片 extension-view-context.j；测试 extension-views.test.cjs, extension-phase1.test.cjs |
| `ext-view-insights` | extension / other_surface | ui://zcode-token-usage-statusbar/insight | extension-view-insights. | **unchanged-compatible** | 本端自有实现：别名 / 常量已备、无生产消费者，行为由黄金样本锁住（规格 §6）；分片 extension-view-insights.；测试 extension-views.test.cjs |
| `host-cmdk-widen` | host_integrated / other_surface | <html>[data-zusage-cmdk]:has(>[data-slot | 06、09 | **deferred** | 宿主颜色引用 561 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 06、09；测试 overlay-cmdk-widen.test.cjs |
| `host-compact-capsule` | host_integrated / complex_interaction | .zu-compact-btn(原生 hover-card-content 内全 | 06、11、11 | **deferred** | 宿主颜色引用 569 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 06、11、11；测试 overlay-ctxbtn.test.cjs, overlay-autocompact.test.cjs |
| `host-ctxbtn-enhance` | host_integrated / statusbar_chip | [data-testid=chat-context-usage-trigger] | 11、11 | **deferred** | 宿主颜色引用 10 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 11、11；测试 overlay-ctxbtn.test.cjs, overlay-ctxband.test.cjs |
| `host-det-line` | host_integrated / other_surface | [data-zusage-deterministic](逐问统计行,挂宿主消息流 | 03 | **unchanged-compatible** | 逻辑层分片（02 / 03）没有可映射的宿主颜色引用；速率档位色、状态色属业务色，按不变量不并入语义 Token（规格「目标与不变量」）；分片 03；测试 overlay-det-backfill.test.cjs, overlay-det-line-grace.test.cjs |
| `host-enhance-btn` | host_integrated / statusbar_chip | .zu-enhance(工具行提示增强按钮) | 09、11、11 | **deferred** | 宿主颜色引用 12 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 09、11、11；测试 overlay-prompt-enhance.test.cjs, overlay-enhance-actions.test.cjs |
| `host-git-chip` | host_integrated / statusbar_chip | .zu-git(宿主工具行,速率格锚位) | 01、06、11 | **deferred** | 宿主颜色引用 611 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 01、06、11；测试 overlay-git-chip.test.cjs, overlay-git-geometry.test.cjs |
| `host-model-peak-badge` | host_integrated / other_surface | [data-testid^=chat-model-select-item-] 行 | 11、11 | **deferred** | 宿主颜色引用 10 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 11、11；测试 overlay-model-peak-badge.test.cjs |
| `host-open-folder` | host_integrated / complex_interaction | [data-zusage-open-folder](项目 Radix 菜单注入项 | 05、05、05 | **deferred** | 宿主颜色引用 272 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 05、05、05；测试 overlay-project-open-folder.test.cjs |
| `host-quota-chip` | host_integrated / statusbar_chip | .zu-quota(原生上下文按钮左侧) | 11、11 | **deferred** | 宿主颜色引用 10 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 11、11；测试 overlay-quota-chip.test.cjs, overlay-quota-responsive.test.cjs |
| `host-reset-card` | host_integrated / statusbar_chip | .zu-ctxrst(工具行内额度组左侧) | 11、11 | **deferred** | 宿主颜色引用 10 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 11、11；测试 overlay-ctxbtn.test.cjs, overlay-font-fit.test.cjs |
| `host-resmon-topbar` | host_integrated / statusbar_chip | .zu-rc-root/.zu-rc-monitor(顶栏指标簇,margin- | 05、05、05 | **migrated** | 图标字典收敛为 ZU_ICONS 别名视图（规格 §5）；宿主颜色引用 272 处经语义 Token；分片 05、05、05；测试 overlay-resmon-topbar.test.cjs, overlay-sysmon.test.cjs |
| `host-substat-chip` | host_integrated / statusbar_chip | .zu-substat(状态面板行 chip) | 08 | **deferred** | 宿主颜色引用 7 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 08；测试 overlay-substat.test.cjs, overlay-subagent-row.test.cjs |
| `host-sysmon-chip` | host_integrated / statusbar_chip | .zu-sysm(系统状态 chip,face 表情/值)+.zusage-sy | 11、11 | **deferred** | 宿主颜色引用 10 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 11、11；测试 overlay-sysmon.test.cjs, sysmon-client.test.cjs |
| `host-toolbar-row-mount` | host_integrated / other_surface | 工具行 React 兄弟插入区(前导区/锚位 cua-entry;缺工具行时问询 | 11、11、12 | **deferred** | 宿主颜色引用 10 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 11、11、12；测试 overlay-statusbar-layout.test.cjs, overlay-lifecycle.test.cjs |
| `host-tps-chip` | host_integrated / statusbar_chip | .zu-tsb(精简主题工具行速率 chip) | 11、11 | **deferred** | 宿主颜色引用 10 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 11、11；测试 overlay-compact.test.cjs, overlay-font-fit.test.cjs |
| `host-wfrun-chip` | host_integrated / statusbar_chip | .zu-wfrun(工作流 run 卡 chip,暗/亮 zu-light) | 08 | **deferred** | 宿主颜色引用 7 处已全部经语义 Token（取值不变）；外壳 / 结构未统一，列规格 §11.3 债务；分片 08；测试 overlay-wfrun.test.cjs, overlay-substat.test.cjs |
| `mobile-debug-panel` | mobile / other_surface | .zm-dbg 面板+.zm-toggle ☰ 按钮(仅 DEBUG_BUILD | 40-fallback-ui.js | **unchanged-compatible** | 移动端自有调试面板：读不到宿主变量，Token 失效时回落各处原回退（规格 §6）；分片 40-fallback-ui.js；测试 mobile-userscript.test.cjs |
| `mobile-reuse-desktop` | mobile / other_surface | __ZM_OVERLAY_SOURCE__ 内嵌完整桌面 overlay(状态条 | 20-overlay-loader.js | **migrated** | 复用桌面产物，随桌面 Token 层迁移；无宿主变量时回落各处原回退（规格 §6）；分片 20-overlay-loader.js；测试 mobile-userscript.test.cjs, mobile-userscript-behavior.test.cjs |
| `wb-settings-panel` | workbuddy / settings | .zs-*(状态条设置面板,localStorage zusagewb.pref | wb-overlay.cjs PAGE_SCRI | **unchanged-compatible** | 本端自有实现：别名 / 常量已备、无生产消费者，行为由黄金样本锁住（规格 §6）；分片 wb-overlay.cjs PAGE_SCRI；测试 wb-overlay-injector.test.cjs |
| `wb-states-stale` | workbuddy / states | 整条 .stale 类(opacity .45+dot 灰) | wb-overlay.cjs PAGE_SCRI | **unchanged-compatible** | 本端自有实现：别名 / 常量已备、无生产消费者，行为由黄金样本锁住（规格 §6）；分片 wb-overlay.cjs PAGE_SCRI；测试 wb-overlay-injector.test.cjs |
| `wb-statusbar` | workbuddy / statusbar_chip | #zusage-wb(.cr-input-container 末尾整行) | wb-overlay.cjs PAGE_SCRI | **unchanged-compatible** | 本端自有实现：别名 / 常量已备、无生产消费者，行为由黄金样本锁住（规格 §6）；分片 wb-overlay.cjs PAGE_SCRI；测试 wb-overlay-injector.test.cjs |
| `wb-tooltip-pop` | workbuddy / stat_tooltip | #zusage-wb-tip(renderPop)+分段速度卡(tband 55 | wb-overlay.cjs PAGE_SCRI | **unchanged-compatible** | 本端自有实现：别名 / 常量已备、无生产消费者，行为由黄金样本锁住（规格 §6）；分片 wb-overlay.cjs PAGE_SCRI；测试 wb-overlay-injector.test.cjs |
