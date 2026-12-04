# 像素伙伴统一物理（Pet 3.0 · 角色 D）

规格来源：工作包 `specs/03-PHYSICS.md`、冻结接口 `interfaces.md` §6、裁决 §13；算法参考 dsh-pet（MIT, Copyright (c) 2026 PC2005-cloud, pin bea9f734）的 spring/release/sling/collide/squash 概念，实现为独立编写代码，不复制素材与独立桌宠窗口链路。钉住边界：唯一物理驱动仍是 `05-pixel-mascot.js` 的 actor/舞台调度（100ms 主循环 + 物理 rAF `zuMascotPhysTick`），禁止第二套循环；预览不碰真实舞台，跨窗不碰撞。

## 1. 单位与调度

- 坐标 CSS px（窗口/舞台相对）；速度 px/s；时间秒；事件样本毫秒。物理/轨迹时钟 `zuMascotPhysNow()`：`perfMs`/`performance.now` 优先，回退 `Date.now()`（夹具可控）。
- **核心层（`05-pet-physics-core.js`）一律 px / px/s / 秒**。运行时既有飞行字段 `vx/vy` 是 px/16.6ms-tick（钉住测试 `overlay-pixel-mascot.test.cjs` "pets land at button height…" 直接以 `vy=32` 驱动飞行），属于**适配器保留单位**：核心层出入参在边界换算（1 px/tick = 60.24 px/s），不得把 tick 速度直接当 px/s 使用。
- 唯一动态调度 = 现有 rAF `zuMascotPhysTick`：「弹簧跟随 / 飞行 / 弹弓飞行 / 碰撞未静止 / 挤压缩放未结束」任一存在才 arm，全部静止即 cancel；dt 钳 4..40ms（封顶值随主线「调度预算与几何缓存」，specs/pixel-mascot.md「物理 rAF 环」——同一条链还带来运动中至多 30 步/秒的预算，任一演员拖拽中豁免、弹簧跟随保持每帧；拉环门的运动态判据是该规格三种与本节几种的并集）、飞行子步上限 8（每子步位移 ≤12px），不追赶隐藏期间时间（arm 时 `PhysLastTs=0` 重置）。无 rAF 环境沿用 `zuMascotRenderStage` 的同步分支（每拍直调 `zuMascotStepPhysics`，测试夹具无 rAF）。
- 100ms 主循环不写处于动态体（拖拽弹簧中 / flying / physBusyUntil 未到期）的位置；transform 单点写：拖拽/飞行/碰撞期间由物理步写，手势按压期（直跟/弹弓拉线）由指针事件写，两态互斥。

## 2. 纯函数契约（`05-pet-physics-core.js`，顶层零副作用）

| 函数 | 契约 |
|---|---|
| `ZU_PET_PHYS_PRESETS` | `steady/bouncy/playful` 三组 `{k,c,restitution,power,squash}`，restitution ∈ 0.55–0.9 |
| `zuPetPhysPreset(name)` | 按名取预设，未知/缺省回退 bouncy |
| `zuPetPhysStepSpring(body,targetX,targetY,preset,dtSec)` | 半隐式欧拉 `v += (k*(t-x)-c*v)*dt*dt`（k/c 同乘 preset.power，形态不变收敛变快）；就地更新 `body{x,y,vx,vy}` 并返回；dt 负值按 0、>0.05 钳 0.05；非有限入参原样返回不动 |
| `zuPetPhysSoftClampSpeed(speed,cap)` | `speed<=0→0`；否则 `cap*(1-e^(-speed/cap))` 单调软钳 |
| `zuPetPhysTrailPush(trail,sample,now)` | 追加 `{t,x,y}`；丢弃非有限分量与时间倒序样本；裁掉 200ms 窗外旧样本；数组长度 ≤24 |
| `zuPetPhysReleaseVelocity(trail,now)` | 最近 150ms 窗口；最后样本距 now >150ms 或窗口跨度 <20ms → `{vx:0,vy:0}`；段 <8ms 合并、非有限/倒序过滤；速度=端点位移×(1-0.5)+窗口峰值×0.5，再乘 (1+min(max(accel,0)/8000,1)*0.6) 加速度增益；软钳 1600 px/s；低于死区 350 px/s → `{0,0}`。方向取端点位移（抗抖）。落地冲击速度一律用积分中的真实速度，不用此估计值 |
| `zuPetPhysSlingCandidate(prevDown,down)` | 两次按下 `{t,x,y}`：Δt<280ms 且平面距离 ≤12px → true；非有限/时间倒序 → false。「同 actor」由调用方按每 actor 字段保证 |
| `zuPetPhysSlingPower(anchor,pointer,actorW,preset)` | 拉距 `dist=|pointer-anchor|`；`power=dist/(0.6*actorW)`（actorW≤0 回退 72）软限幅 2.2；`speed=900*powerSoft*preset.power` 再软钳 1600；方向取**反向** `-pull/|pull|`；dist<1e-3 → 全零（零拉距安全释放）。返回 `{power,speed,vx,vy,dist}` |
| `zuPetPhysCollide(bodies,opts)` | AABB 严格重叠（贴边不算）；按对冲量（动量守恒、质量∝w*h、恢复系数 opts.restitution、法向接近速度 vrel≤0 跳过）、按质量与尺寸半程分离（零距离取确定轴 X、按 id 定符号）；`movable:false`（睡眠/菜单障碍）不受冲量不位移；`opts.exempt(a,b)` 豁免对（叠塔 pair）；迭代 ≤8、bodies ≤16（>16 直接返回原样）；NaN/Infinity 逐对跳过。不改入参，返回 `{bodies:[新对象],impacts:[{a,b,speed,key}]}`；`opts.pairs`（key→上次毫秒）+ `opts.cooldownMs`（默认 260）只门控 impacts 上报（物理照解），实现接触反馈不每帧泡 |
| `zuPetPhysSquashFor(speed,preset)` | 冲击速度 px/s → `{amount,durationMs:220}`；`t=clamp((|v|-300)/(1500-300),0,1)`，`amount=preset.squash*(0.35+0.65*t)`；t=0 → amount 0（轻落不压） |
| `zuPetPhysSquashScale(amount,u)` | u∈[0,1] 恢复进度 → `{sx,sy}`：下压段 u<0.4 ease-in 到 `sy=1-amount`，回弹段 ease-out-back 过冲 ≤1.08；全程 `sx=1/sy`（钳 [0.5,2.3] 仅作安全网），面积近似保持（|sx*sy-1|≤0.05）；u≥1 → `{sx:1,sy:1}` |
| `zuPetPhysClampRegion(body,region)` | 把 `body{x,y,w,h,vx,vy}` 位置钳进 `region{x0,y0,x1,y1}`（空间小于身体时钳到 x0/y0，确定性）；撞边置 `hit:[..]` 并按 `body.bounce` 反弹法向速度（缺省 0=贴住）。不改入参，返回新 body |

## 3. 预设参数表（最终值与调参依据）

| 预设 | k (1/s²) | c (1/s) | ζ=c/(2√k) | restitution | power | squash |
|---|---|---|---|---|---|---|
| steady | 140 | 34 | ≈1.44 过阻尼 | 0.55 | 0.85 | 0.35 |
| bouncy（默认） | 200 | 26 | ≈0.92 近临界 | 0.68 | 1.0 | 0.45 |
| playful | 300 | 20 | ≈0.58 轻过冲 | 0.80 | 1.2 | 0.55 |

其余全局参数（本检出小舞台校准，非 dsh 生搬）：

| 参数 | 值 | 依据 |
|---|---|---|
| 轨迹保留窗 | 200ms | 规格钉死 |
| 释放估计窗 / 停滞判旧 | 150ms / 150ms | 规格钉死；dsh 同值 |
| 最小样本跨度 / 段最小 dt | 20ms / 8ms | 规格钉死 |
| 释放死区 | 350 px/s | composer 舞台宽 300–500px：350px/s 的快挥约 0.6s 横穿半台，再低观感即「放下」；dsh 500px/s 面向 640×360 竞技场，直接照搬在小舞台偏钝 |
| 速度软钳 | 1600 px/s | 1600px/s ≈ 0.25s 横穿 400px 舞台；dsh 3600 是大竞技场+重力 1400 的值，小舞台会穿墙观感（虽被钳住但反弹过烈） |
| 弹弓锚速（power=1） | 900 px/s | 0.6×72=43px 拉距 → 900px/s ≈ 15 px/tick，与旧甩抛钳 ±14 px/tick 同量级，手感连续；dsh 1200 偏烈 |
| 弹弓力度软限幅 | 2.2 | 上限约 2×，软限幅曲线 `2.2*(1-e^(-p/2.2))`，再经 1600 软钳兜底 |
| 拖拽阈值 | 5 CSS px | 裁决 §13（原 actor 3px 改 5，摆件已是 5） |
| 弹弓候选窗 / 位置容差 | 280ms / ≤12px | 裁决 §13（不按 dsh 200ms/无容差） |
| 碰撞恢复系数 | 按预设 0.55/0.68/0.80 | 规格区间 0.55–0.9；<1 防持续增能（dsh 互撞 0.995 不采纳） |
| 飞行重力（composer） | 0.62 px/tick² ≈ 2250 px/s² | 旧飞行原值迁移（钉住测试直接断言该积分），边界换算后约 1.5× 真实观感，小舞台上「落地干脆」 |
| 飞行寿命 | 3000ms | 规格建议 3s 或静止结束 |
| 子步 | 每子步 ≤12px、≤8 子步 | 1600px/s×50ms=80px/帧 → 7 子步封顶，防高速穿叠塔检测窗 |
| 静止判定（free） | 速度 <25px/s 累计 300ms | dsh quiet 规则移植（20px/s×300ms，本检出取 25 抵消钳位抖动） |
| 挤压 | 300/1500 px/s 软硬界、220ms、脚底 origin | 规格钉死；面积近似保持见 §2 |
| pair 冷却 | 260ms | 接触反馈不每帧泡（约 15 拍一次） |

调参证据：以上数值以像素伙伴舞台实测量纲推得（composer 240–500px、actor 72×56/40×36、旧甩抛钳 ±14px/tick≈±843px/s、旧重力 0.62px/tick²），本检出为静态校准；实机手感复验按 §13 测试计划与工作包 06-ACCEPTANCE G04 录屏项执行（本角色未部署实机，见 report）。

## 4. 手势状态机

`idle → pressed → drag|sling → flight|settle → idle`；每 actor 至多一个 active pointer，沿用既有 capture/取消出口。

- 左键按下才受理；移动超过 **5px** 才成 drag（`dragMoved`）。
- **弹弓候选**：第二次按下距上次按下 <280ms、同 actor、按下点距离 ≤12px → candidate；只有该次持续按住并越过拖拽阈值才转 sling。候选未转正就松手 → 照常按单击计数（4 连/6 连不受影响）；sling 转正即清 `clicks[]` 与 `pokeStreak`（不触发 tickle/angry）。
- 第一次纯点击保留原轻戳/计数链（poke-left/right、450ms 4 连 tickle、3s 窗 6 连生气、GLM 星光、Gemini 极光、白龙喷火、slash 道具、叠塔原样）。
- 睡眠：手动睡眠（`zuPetBhv.isManualAsleep(actor)`，缺分片时视为否）的 actor 单击只唤醒（`zuPetBhv.setSleep(petKey,false)`，缺分片时降级为本地唤醒），不计数、不拖拽、不弹弓；自动打盹唤醒路径原样。右键不改变左键状态。
- reduced motion：拖放可用（直接贴指针），禁弹簧/甩抛/弹弓/挤压缩放/巡逻/环视；碰撞退化为只做位置分离。
- `physics.enabled=false`：整套新物理关闭，手势=旧直跟+旧甩抛模型（旧路径保留），仅拖拽阈值按裁决统一 5px。
- 菜单打开（`rec.menuYield`，C2 接线时由 `zuPetBhv.menuOpen` 写入）：巡逻让位；打开路径经 `zuMascotCancelAllDrags(true)` 取消拖拽并安全落位（集成说明见 roles/D-integration.md）。

## 5. 弹簧拖拽与甩抛

- 弹簧拖拽默认开（preset bouncy）：composer 舞台、有 rAF、非 reduced、`physics.enabled` 时，按下即 arm 物理 rAF；pointermove 只更新弹簧目标（钳位口径与旧路径一致：x∈[0,maxX]、y∈[minY,floor+dragBelowFloor]）与轨迹样本，不直写 transform；rAF 步半隐式积分逼近目标，跟手不抖。free/预览/无 rAF/reduced/关闭时保持旧直跟。
- 轨迹 `moveSamples` 复用字段，窗口 200ms（`zuPetPhysTrailPush`），样本记录钳位后的目标位置。
- 释放：`zuPetPhysReleaseVelocity`（px/s）→ 死区以下不抛、走旧落点逻辑（叠塔/贴地+squash 姿态）；以上则换算 px/tick 起飞（钳 |vx|≤27、vy∈[-30,10]），重力 0.62px/tick²、撞墙按预设 restitution 反弹、叠塔下落捕获、寿命 3s 强制落地，落点写 userPlaced/homeX 与落地挤压（真实冲击速度 → `zuPetPhysSquashFor` → 缩放 Q 弹 + squash 姿态）。
- 取消不投掷：任何取消出口速度置零、安全落位。

## 6. 弹弓

- 锚点=第二次按下时的真实 actor 中心；sling 期 actor 直跟指针（拉线即时），释放时 `zuPetPhysSlingPower` 出速度（反向、力度=拉距/(0.6×actorWidth) 软限幅），经死区判定后起飞；零拉距安全释放=按普通落点处理。
- 拉线与有限预测轨迹只在 sling 活跃且可见时绘制：舞台内 `.zu-pet3-sling-line`（拉线）+ ≤12 个 `.zu-pet3-sling-dot`（预测落点），样式只用 currentColor/opacity/几何内联样式（无新颜色/字号/层级字面量），pointer-events:none；预测点用与飞行完全相同的积分常量模拟（防误导方向）。结束/取消即移除。

## 7. 碰撞

- 默认开（`physics.collide`）；只在同舞台、非预览；≤16 actor（120 pair 上限），无 active 动态体（无 flying、无残留速度、无碰撞窗）时不扫描。
- 稳定 actor ID：`actor.physId`（创建序分配）。叠塔 pair（`stackedOn`/`zuMascotIsDescendant` 双向）豁免；拖拽中 actor 不参与（指针权威）；睡着/菜单中（`rec.menuYield`）actor 当静止障碍（movable:false）：不醒、不动、不被弹起，动态体按墙反弹。
- 冲量+按质量与尺寸半程分离、零距离确定轴、迭代 ≤8；碰撞后 `physBusyUntil=now+600` 保持 rAF 至静止，速度小于 3px/s 归零防常转；同时撞墙/3+ 碰撞逐对解算；NaN/极小舞台逐对跳过并钳位。
- 接触反馈（受撞方挤压缩放）按 pair 冷却 260ms，不每帧泡、不因重叠无限反弹。

## 8. Q 弹

- 冲击速度（飞行落地、碰撞冲量）→ `zuPetPhysSquashFor` → 220ms 缩放动画（`zuPetPhysSquashScale`），`transform-origin:50% 100%`（脚底）只经 `style.scale` 独立属性分层，不写 transform、不改碰撞框/拖拽锚点/塔位（SyncTowerPositions/EnforceGroundAndMini 坐标不受影响）；结束清 `style.scale`。旧 squash 姿态（squashUntil）保持原样不动。reduced motion 下不启用缩放。

## 9. free（自由停放）

- 默认仍拖到哪里停哪里：不甩抛、不重力、不叠塔、不碰撞起飞；释放走旧落点+一次 CAS 保存（`zuMascotFreeSave`，取消不存）。
- `physics.freeThrow` 显式开启才有界飞行：释放速度过死区 → 舞台内窗口边界（FreeBounds：窗口−标题栏 48px）内飞行；`freeGravity` 独立默认关（关=惯性滑行+线性衰减，开=向下重力至窗口底）；每子步钳进安全区、碰壁按预设 restitution 反弹；与活动输入矩形相交沿安全轴（优先竖直）推开、法向速度置零，不遮输入、不截点击、不跨屏。可用空间小于 1.5×actor 尺寸禁飞（按普通落点处理，等效回原位）。
- settle（静止 300ms 或寿命 3s）后更新归一化 `fx/fy` 并**一次** CAS 保存（仅 sprite 键，原生键保持会话内语义）；取消/隐藏不保存、不提交迟到位置。
- 窗口缩放/DPI：飞行中每帧按最新 WinSize 取边界自动钳制；落定 actor 的重钳走既有 FreeTick（飞行中跳过重钳的接线说明见 roles/D-integration.md）。

## 10. 取消出口

pointercancel / lostpointercapture / window blur / 页面 hidden / dispose / 舞台脱离 / 菜单打开 / resize 全部经 `zuMascotEndDrag(rec,actor,{cancel:true})` 或 `zuMascotCancelAllDrags(true)`：不投掷、不落盘、释放 capture、清轨迹与弹弓候选、拆弹弓 UI；在途态登记三处收口——`zuMascotTick` hidden 分支、`zuMascotCancelAllDrags`（扩接：飞行中 actor 一律安全落定不保存）、`zuMascotDisposeCore`（既有 CancelAllDrags(true) 覆盖）。

## 11. 诊断

`window.__zusageDiag.pet` 原地更新（不替换对象）：`raf`（原声明无写点）改为物理 rAF arm 时置 1、cancel/静止时置 0；新增 `physActive`（当前动态体计数，随 tick 原地更新）。缺 sprite 分片时经 `zuPetDiagEnsure` typeof 守卫，探针缺席则跳过。

## 12. 配置读取

`physics` 段读取：`typeof zuPetBhv !== "undefined" && zuPetBhv.cfg()` 可能返回 null → 回退 `typeof ZU_PET_CFG_DEFAULTS !== "undefined" ? ZU_PET_CFG_DEFAULTS.physics : {preset:"bouncy",enabled:true,slingshot:true,collide:true,freeThrow:false,freeGravity:false}`。字段缺项逐项回退同款默认；preset 未知回退 bouncy。

## 13. 测试计划

- 纯函数（`tests/overlay-pet-physics-core.test.cjs`）：30/60/120Hz 与抖动时间轴一致性、超长 dt、NaN/Infinity、零距离、极小舞台、释放窗过滤（停滞/短跨度/倒序/非有限）、弹弓力度 0/最大/反向/斜拉、碰撞不穿透/停稳/无持续增能/静止障碍不动/叠塔豁免/pair 冷却、挤压面积近似与恢复曲线、区域钳制反弹。
- 运行时（`tests/overlay-mascot-physics.test.cjs`，vm 夹具照 `overlay-mascot-pet-wiring.test.cjs`）：手势状态机（拖动 vs 单击 vs 4 连/6 连 vs 双按弹弓）、睡眠单击只唤醒、1/8/16 只互撞与静止障碍、5 层叠塔不破坏、free off/on、六种取消出口、菜单/resize 收口、reduced motion、物理关闭走旧路径、rAF arm/cancel 与 `diag.pet.raf/physActive` 归零、隐藏停物理且恢复不追帧。
- 既有钉住测试全量回归（A4a §13 清单），只按真实规格变化修改并逐条记录理由。
