# SnowFX 4.1 · surface-map（宿主承载面，以真实 DOM 接口为准，不硬编码坐标）

承载面由包内宿主读取器 `05-host.js` 的 `read()` 从真实 DOM 量出（规则见 `specs/snowtale-scene-v2.md` §8、§10.2–§10.4），本轮**未改几何读取**：

| surface（role/kind） | DOM 来源 | 默认厚度（用户设置 maxPileDepth 的函数） | 本轮新增 |
|---|---|---|---|
| 檐口 ledge（输入卡片顶沿＝设置里的「Dock 积雪」） | `[data-composer-layout]` 卡片顶边，角跟 `corner-shape` 超椭圆 | 4–14px 档 | 冰棱（两端各 ≤3 枚，`accumulation && dockSnow`）；脚印（伙伴走过） |
| 地面 ground（窗口安全区底部＝「窗口积雪」） | 视口底部安全区域，被输入卡片这块实体控件分出侧区 | 8–36px 档（含 1.6× 雪丘） | 路灯（≤2/pane）、篝火（≤1）、低层雾条（≤36px 高） |
| 胶囊 capsule（状态行 `data-status-capsule`、并入行 `.zu-caps [data-zu-key]`、`.zu-gear`） | 宿主状态行与插件并入行里的胶囊外框 | 2–6px 档 | 压实光泽随密度（材质） |
| 遮挡物 occluders（面上方实体控件） | 快照 `surfaceOccluders` | — | 不变（§10.3 四条规则照旧） |

隐藏／移除／重排／缩放／滚动／跨屏 DPR：走既有 `setGeometry` 两阶段迁移（§10.2）与 FX 的 DPR 重武装（§9）；本轮几何迁移改为**按质量搬雪并带密度**（`importSegment(left,right,mass,rho)`）。
装饰层 `pointer-events:none`；互动仅限：❄ 雪球手柄、⋯ 场景菜单、既有抓取链，新增的篝火点击命中半径 ≤22px 且排在宿主控件守卫之后。
hardZones／readingZones：鼠标扫风避开 hardZones；极光带与雾条在 readingZones 上方压低或不画。
