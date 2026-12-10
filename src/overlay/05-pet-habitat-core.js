/* ---------------------------------------------------------------------------
 * 05-pet-habitat-core.js（PC4 Habitat Core · PR #864 专项重构 P1-01/P1-02/P1-04）
 * ——昼夜像素摆件的纯状态与物理逻辑层（Single Source of Truth）。
 *
 * 职责：合法活动区域计算、统一边界求解（位置回界+法向速度仅外向反转）、
 * 手势状态机纯转换表、动态地面纯计算、落体收敛判定、历史坐标校验、时段池选款。
 *
 * 边界（Pure Core 纪律）：
 * - 不依赖真实 DOM/window/document/localStorage/真实时钟；不创建定时器或 rAF。
 * - 弹簧积分函数由调用方注入（springFn 形参）——本分片字典序在 05-pet-physics-core
 *   之前，无法直接引用其函数；运行时（05-pixel-mascot）传入 zuPetPhysStepSpring。
 * - 所有坐标一律「未变换布局坐标系」：以舞台原点为基准的 transform 平移量，
 *   调用方（Runtime）负责用未变换锚点换算，禁止用含 scale 的 DOM rect 反推。
 *
 * 坐标体系（Single Source of Truth）：
 *   Stage Layout Coordinates（宿主布局）
 *     → Stable Ornament Origin（未变换基准锚点 bx/by）
 *     → Physics Local Coordinates（habSpring.x/y 平移量）
 *     → Constraint Solver（zuHabSolveBounds 统一求解）
 *     → Render Transform（translate(round(x), round(y))）
 * 持久化坐标 = 最终显示坐标（收敛后的 habOff），历史恢复须过 zuHabValidHistory。
 * ------------------------------------------------------------------------- */

/* 手势/动画状态机相（Explicit State Machine）。
 * IDLE ─down→ PRESSED ─越阈→ DRAGGING ─up/cancel/blur→ DROPPING ─触地→ SQUASHING ─完→ IDLE
 * PRESSED ─未越阈 up→ IDLE（点击换款由 Runtime 处理）；任意相 ─dispose→ DISPOSED。 */
var ZU_HAB_PHASE = {
  IDLE: "idle", PRESSED: "pressed", DRAGGING: "dragging",
  DROPPING: "dropping", SQUASHING: "squashing", DISPOSED: "disposed"
};

/* 落体 Q 弹强度口径（与宠物物理同参：软/硬落下限与时长）。 */
var ZU_HAB_SQ_SOFT_SPEED = 300;   // px/s，低于不形变（轻微落地允许无感）
var ZU_HAB_EDGE_PAD = 4;          // 边界内衬（px）
var ZU_HAB_DROP_TOLERANCE = 1.2;  // 落体收敛位置容差（px）
var ZU_HAB_DROP_VY_IDLE = 50;     // 落体收敛速度容差（px/s）

/* ---------- 手势状态机（纯转换表；幂等，非法迁移原样返回） ---------- */
function zuHabGestureNext(phase, event) {
  if (phase === ZU_HAB_PHASE.DISPOSED) return phase;
  if (event === "dispose") return ZU_HAB_PHASE.DISPOSED;
  switch (phase) {
    case ZU_HAB_PHASE.IDLE:
      if (event === "down") return ZU_HAB_PHASE.PRESSED;
      break;
    case ZU_HAB_PHASE.PRESSED:
      if (event === "move-beyond") return ZU_HAB_PHASE.DRAGGING;
      if (event === "up" || event === "cancel") return ZU_HAB_PHASE.IDLE;   // 点击换款由 Runtime 依据 moved 决定
      break;
    case ZU_HAB_PHASE.DRAGGING:
      if (event === "up" || event === "cancel") return ZU_HAB_PHASE.DROPPING;
      break;
    case ZU_HAB_PHASE.DROPPING:
      if (event === "touch") return ZU_HAB_PHASE.SQUASHING;
      break;
    case ZU_HAB_PHASE.SQUASHING:
      if (event === "done") return ZU_HAB_PHASE.IDLE;
      break;
  }
  return phase;
}

/* ---------- 合法活动区域（纯计算；一次算清，全路径共用） ----------
 * hostRect：输入卡容器未变换布局矩形 {left,right,top,bottom}（无 scale 时=布局值）。
 * inputTop：输入框文字区顶缘视口 y（null=无法量测，退回容器底）。
 * vpW/vpH：视口尺寸。返回 {minX,maxX,minY,maxY,ok}；ok=false 表示几何不可用（Runtime 降级）。 */
function zuHabBounds(hostRect, inputTop, vpW, vpH, w, h) {
  if (!hostRect || !(hostRect.width > w + 8)) return { ok: false };
  var minX = hostRect.left + ZU_HAB_EDGE_PAD, maxX = hostRect.right - w - ZU_HAB_EDGE_PAD;
  var yMaxBase = (inputTop != null) ? inputTop : hostRect.bottom;
  var maxY = yMaxBase - h - 2;
  var minY = (vpH > h + 8) ? ZU_HAB_EDGE_PAD : 0;
  if (!(maxX > minX) || !(maxY > minY)) return { ok: false };
  return { minX: minX, maxX: maxX, minY: minY, maxY: maxY, ok: true };
}

/* ---------- 统一边界求解（唯一碰撞入口；直接拖拽/弹簧/落体/历史恢复共用） ----------
 * 位置立即恢复到界内；仅当速度朝向边界外时法向按 restitution 反转（防重复反弹与能量注入）。
 * velocity 可为 null（纯位置钳位场景，如历史恢复）。 */
function zuHabSolveBounds(phys, bounds, restitution) {
  if (!bounds || !bounds.ok) return phys;
  if (phys.x < bounds.minX) { phys.x = bounds.minX; if (phys.vx < 0) phys.vx = -phys.vx * restitution; }
  else if (phys.x > bounds.maxX) { phys.x = bounds.maxX; if (phys.vx > 0) phys.vx = -phys.vx * restitution; }
  if (phys.y < bounds.minY) { phys.y = bounds.minY; if (phys.vy < 0) phys.vy = -phys.vy * restitution; }
  else if (phys.y > bounds.maxY) { phys.y = bounds.maxY; if (phys.vy > 0) phys.vy = -phys.vy * restitution; }
  return phys;
}

/* ---------- 动态地面（纯计算；lift/queueLift/文字区顶缘三源合一，且须落在合法区域内） ----------
 * 有胶囊抬升（lift）：地面=lift−queueLift（贴输入卡顶缘）；否则 0（舞台底=同一位置）。
 * 地面若越出合法区域（极窄/布局未就绪），夹回界内——不产生永久无法收敛的目标。 */
function zuHabGroundY(lift, queueLift, bounds) {
  var g = lift ? lift - (queueLift || 0) : 0;
  if (bounds && bounds.ok) g = Math.max(bounds.minY, Math.min(bounds.maxY, g));
  return g;
}

/* ---------- 弹簧步进＋边界求解（物理帧唯一入口；springFn 注入） ----------
 * 顺序：积分 → 边界求解 → 返回。调用方随后只做视觉写入，不再读取 DOM 几何。 */
function zuHabSpringStep(phys, tx, ty, springFn, preset, dtSec, bounds) {
  if (typeof springFn === "function") springFn(phys, tx, ty, preset, dtSec);
  return zuHabSolveBounds(phys, bounds, preset && preset.restitution);
}

/* ---------- 落体收敛（纯判定） ---------- */
function zuHabDropSettled(phys, groundY) {
  return Math.abs(phys.y - groundY) < ZU_HAB_DROP_TOLERANCE && Math.abs(phys.vy) < ZU_HAB_DROP_VY_IDLE;
}

/* ---------- 历史坐标校验（纯；NaN/非有限→安全停靠；越界→钳回；视口外→安全停靠） ----------
 * 返回 {x, y, restored}：restored=false 表示原值非法已回退安全停靠点（sx, sy）。 */
function zuHabValidHistory(x, y, bounds, sx, sy) {
  if (!isFinite(x) || !isFinite(y)) return { x: sx, y: sy, restored: false };
  if (!bounds || !bounds.ok) return { x: sx, y: sy, restored: false };
  if (x < bounds.minX || x > bounds.maxX || y < bounds.minY || y > bounds.maxY) {
    var c = zuHabSolveBounds({ x: x, y: y, vx: 0, vy: 0 }, bounds, 0);
    return { x: c.x, y: c.y, restored: true };
  }
  return { x: x, y: y, restored: true };
}

/* ---------- 时段池选款（纯；V1 原样：夜 6 款发光/早/午/晚三池，整点换款顺序非随机） ---------- */
function zuHabPickMode(customIdx, habitats) {
  if (customIdx >= 0 && habitats && habitats.length) return habitats[customIdx % habitats.length];
  var h = 12;
  try { h = new Date().getHours(); } catch (e) { }
  var pool = (h >= 21 || h < 6) ? habitats.slice(0, 6)
    : (h < 11) ? ["coffee", "cactus", "books"]
      : (h < 17) ? ["cactus", "coffee", "books", "vinyl", "crystal"]
        : ["lantern", "lamp", "starjar", "candle", "vinyl"];
  return pool[h % pool.length];
}
