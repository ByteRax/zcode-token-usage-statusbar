# SnowFX 4.1 · architecture（前置关卡产出）

基线：`da5d7d43`（＝origin/main，主树干净）；工作树 `.worktrees/snowfx-4.1`，分支 `goal/snowfx-4.1`。
用户报告的 `snowtale@1.2.4` 已过时：仓库为 **1.2.5**（fx@1.1.0／pixi@8.23.0／schema@1.0.0 与报告一致，31 字段核实无误）。
生产数据根现装 **snowtale@1.2.3**（31 键）；1.2.4／1.2.5 无 tag、未随插件发布。本轮产出 **snowtale@1.3.0 + snowtale.schema@1.1.0**。

## 调用图（改前，file 均在 `src/theme-pack/snowtale/`）

```
Core 主世界 05-theme-session ──postMessage(env{busy,mobile,panelOpen})──▶ 20-scene-host.onEnv
                                                                      └─▶ 07-document.setEnv / workChanged / invalidate
Core 04-coordinator ◀─ notifyListener ── 07-document.docSnapshot ── runtime.reconcile ──▶ 15-snow-pack provider
15 provider.mount ──▶ zuSnowCreateSimulation(10) ──▶ zuThemeCreateEngineRenderer(13) ──▶ raxCreateSnowTaleScene(42； piles 41； flakes 45+FX fx-batch)
                 └─▶ zuThemeCreateRenderer(11 Canvas2D 过渡/回退)      └─▶ zuSnowCreateInput(14) + zuSnowCreateBell(12)
```

## 每波文件所有权（并行写不重叠）

| 路 | 文件 | 波次 |
|---|---|---|
| 主代理 | 13、15、90-entry、01-config 之外的版本登记点、specs、构建 | 全部 |
| 物理路 | 10、43 | W1（F6）、W2（F11、F12 模拟侧、F13 源）、W3（F3） |
| 渲染路 | 39、40、41、42、45、11 | W1（F1、F5）、W2（F1 图集、F2、F3、F4、F13） |
| 输入音频路 | 14、12 | W3（F3 菜单、F12、F14） |
| 协议路 | src/overlay/05-theme-*、08、theme-contract、theme-store(+worker)、domain-theme、01、20、07、21、theme_pkg.py | W4（F7–F10、schema） |
| 装饰路 | 10、11、14、21、39、40、42、43 | W5（F15） |

## 复用而非重建（「不得重复建设底层机制」）

- 调度：沿用 FX 的单一 ticker 与 42 的 `step/render`；新增的雪体子步（≈20Hz）、AI 平滑、访客节拍全部挂在既有 `fixedStep` 内，**零新增 ticker／定时器**。
- 风场：物理层既有 `windBase = wind*150 + gust` 扩成 `wind()`／`wind(x,y)` 单一来源，围巾／尘埃／鼠标风／风声都读它。
- 事件：礼物意图走既有 `queueGift` 队列（有界、按模拟钟过期）；雪屑走既有 `clumps` 池（≤64）；星火走 `sparkles`（≤48）。
- 音频：`zuSnowCreateBell` 原地升级为总线，导出面不变；一份白噪声缓冲共用。
- 协议：ai 扩展挂在既有 `env`（去抖 150ms 既有通道），离散事件新增一个白名单 type `event`；速度数据取自 08 已有的 `liveRateFor` 调用点，不新增扫描。
- 迁移：挂在既有 `theme-store` 事务与 CAS 上，不另起存储路径。

## 资源上限（冻结于前置关卡，本轮新增项全部有界）

粒子：`windowLimit ≤ 950`（不变）；雪块池 64、星火 48、爆裂 48、闪光 24（不变）；脚印 64（新）；鼠标风脉冲 ≤4（新）；
光源池 ≤12（新）；音频同时发声 ≤16、节点 ≤24（新，原无上限）；礼物意图队列 24（不变）；实例化批缓冲按需翻倍（不变）；
纹理：雪flake 图集 1 张（8×6×64px@2x）、极光带 256×128、雾条 256×36、装饰 3 张小图——每个后端实例各一份，dispose 归零。
