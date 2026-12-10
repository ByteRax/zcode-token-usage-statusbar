# Review 问题逐项闭环

| 项 | 问题 | 根因 | 修复 | 测试 |
|---|---|---|---|---|
| P1-01 | 步进后用新物理坐标反推上一帧 DOM rect 基准（坐标错位+scale 污染） | rect 读取时机错 | habGeom 缓存+zuHabSpringStep 统一入口；物理帧零 DOM 查询 | habitat-core 弹簧/边界 10 例 |
| P1-02 | habFinish 弹簧分支早退跳过 capture 释放与监听摘除；异指针 up 抢先清手势 | 手势生命周期与物理动画耦合 | habFinishGesture 幂等统一出口（验 pointerId→解监听→释放→转换）；lostpointercapture 纳入；删除尾部 dragSt 脏写 | runtime 异指针/cancel/blur 3 例 |
| P1-03 | 五类舞台生命周期路径清理不全 | 清理散落 | habitatCleanup 幂等清全量+PopulateStage/DisposeCore/SyncHabitatEl/tick 自愈接线 | runtime 关闭/重铺/幂等 dispose 3 例 |
| P1-04 | habSyncGround 只挂 liftChanged；落体目标不随地面更新 | 失效面窄 | AdjustStage 失效钩子 habGeomInvalidateFor+落体目标随 habGeom 刷新重取 zuHabGroundY | habitat-core 动态地面/地面越界 2 例 |
| P2-01 | Q 弹/落体/恢复动画竞争 | 无代际 | 相位驱动（SQUASHING 中 down 清落体目标+恢复 scale；单循环纪律） | runtime 落体中再抓取 1 例 |
| P2-03 | 宠物恒 false reduced 污染天气层 | 收口过宽 | zuMascotSystemReducedMotion 拆分：环境层真读偏好、宠物物理保持忽略 | env-ui main 批 PE-018 测试 |
| P2-04 | 物理帧逐帧 getBoundingClientRect+querySelector | 无缓存 | habGeom 缓存（失效事件刷新）；稳定布局物理帧零 DOM 查询 | runtime 稳定布局断言 |
| P2-05 | elementFromPoint 单次未命中即清历史档 | 判定过粗 | 保留 habClampRestore rAF 重试；新增 zuHabValidHistory 起拖校验 | habitat-core 历史校验例 |

## 修复过程中的真缺陷（对抗自测抓到）
- habFinish 尾部残留 `dragSt = null`：异指针 up 经此清掉手势归属→活动指针 up 空跑、监听常驻（合成甩尾复现+调用栈定案）
- 钳制上下限倒挂：`Math.max` 下限 > 新上限时钳制形同虚设（v734 引入、v740 只封顶修复）
- zuPetPhysSquashFor 返回对象未拆字段：Q 弹从未起弹（MutationObserver 抓 style 真值定位）

## 对抗 Review（独立子代理）闭环——3 P0 / 1 P1 / 8 P2 全部修复

| 级 | 问题 | 修复 | 验证 |
|---|---|---|---|
| P0-1 | 根 overlay.js 手工手术插坏行且误提交（合入即坏包） | 从干净 src 重跑 build_overlay 重建＋镜像 cp＋ui-lab 重生成；packaging 测试三等 OK | build --check ＋ node --check ＋ test_plugin_package OK |
| P0-2 | move-beyond 从未发射——弹簧落体整条链死亡（PRESSED 停滞） | habMove 越阈处发射 move-beyond＋rec.habPhase 同步 | runtime 落体测试断言 habPhase='dropping'＋pump rafQ 真跑积分 |
| P0-3 | habGeom 边界为视口坐标未换算平移系——抓取即飞出屏幕并持久化坏档 | habGeomRefresh 改用 wrap.offsetLeft/offsetTop 未变换原点（不含 transform/scale）换算 bounds | runtime 几何夹具＋落体 x 稳定断言 |
| P1 | SQUASHING 无 done 发射点——首次落体后相永久卡死 | habSquashStart 收尾发射 done→IDLE＋teardown 自愈 | runtime 落体→再抓取链路测试 |
| P2-1 | 异指针 up 落入轻点分支误触换款 | habFinishGesture 三态返回（null=拒绝）；habFinish 拒绝即 return | runtime 异指针测试 |
| P2-2 | 轻落地伪造 420 冲击（与软阈语义矛盾） | 无峰值冲击跳过 Q 弹 | core 软阈语义测试 |
| P2-3 | habDown 漏 rec.habDrop 同步 | 补桥接 | runtime 落体再抓取断言 |
| P2-4 | tick 物理关分支漏 rec.habPhase | 补同步 | 观测口径一致 |
| P2-5 | squash rAF 不受 teardown 管辖 | isConnected 自愈＋cleanup 清 scale | habitatCleanup 测试 |
| P2-6 | runtime 测试假通过（rafQ 不泵/恒真断言/DBG 残留） | 泵驱动真跑＋断言精确化＋残留清理 | 全绿 |
| P2-7/8 | 棘轮弱化＋core 纯度注释措辞 | 收窄单选＋注释如实（时段池本地墙钟例外） | 棘轮测试 |

**假绿教训**：对抗审查前的 184/184 绿是假象——假 DOM 无几何、rafQ 从不泵，恰好把
P0-2/P0-3 两条问题路径排除在覆盖外。修复后 runtime 测试泵 rafQ 真跑落体链。
