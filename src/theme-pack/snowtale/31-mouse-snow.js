/* SnowFX 5.2 R2 · 第三十一节：鼠标扫雪的分级交互——「该做多少」的判定层。
 * 只算分级与强度，不碰 DOM（14-snow-input 的既有两处 document 级 pointermove 通道继续持有事件）、
 * 不碰地形（真实采样由 10 的物理入口做）。三个入口：
 *   raxSnowPointerCreate()         → 复用状态（速度低通、上一采样、滞回档位、输出对象）；
 *   raxSnowPointerSample(st,t,x,y) → { speed, vx, vy, tier }（复用对象）：速度＝最近 80ms 窗内首末采样的位移／时间，
 *       不同回报率（125Hz／1000Hz）同一手势得到同一速度、匀速不衰减；一拍折算 >24000px/s 的瞬移或 dt<4ms 的连发不采纳；
 *       >120ms 无采样视为手势已断：速度按空窗的位移／时间重算，不沿用空窗前的速度（不残留外力）；
 *       tier：0 慢(<250px/s)／1 中(250–900)／2 快(900–2200)／3 极快(>2200)，升降档双阈值滞回。
 *   raxSnowPointerEffect(tier,speed) → { tier, trench, ridge, avalanche, cornice, powder, trace }（复用对象）：
 *       各通道强度 0..1，随速度单调、跨档不回退、极快在 3200px/s 封顶。
 * 顶层无副作用、热路径零分配（全部返回模块／状态上的复用对象）、不消耗随机数。 */

/* 档位与滞回：升档用名义阈值，降档用 0.70×阈值——950↔850 这种阈值附近来回不逐拍翻档。 */
var RAX_PTR_TIER_UP = [250, 900, 2200];     /* 升到 1／2／3 的速度线 */
var RAX_PTR_TIER_DOWN = [0, 175, 630, 1540];/* 从 1／2／3 降一档的速度线（0.70×；终审：注释原写 0.72，与数值不符） */
var RAX_PTR_WIN = 0.08;        /* 速度窗 80ms：窗内首末采样点的位移／时间——匀速手势不衰减、与回报率无关 */
var RAX_PTR_RING = 24;         /* 窗内采样环：1000Hz 鼠标按 ≥4ms 一拍入环，80ms 窗最多 20 拍，24 格够用；满了丢最老 */
var RAX_PTR_GAP = 0.12;       /* >120ms 无采样＝手势断：窗清到只剩空窗前那一拍，速度按空窗重算 */
var RAX_PTR_MIN_DT = 0.004;   /* dt<4ms 视为连发噪声不采纳（基准不动，下一拍凑满再算） */
var RAX_PTR_JUMP_SPEED = 24000; /* 瞬移判据按速度：一拍折算超过 24000px/s（人手甩不出来的量级）视为指针瞬移不采纳 */
var RAX_PTR_CAP = 3200;       /* 极快封顶：速度钳在这里，强度不再增长 */

function raxSnowPointerCreate() {
  /* SnowFX 5.2 R2：一个指针一套状态；out 是 sample 的复用返回对象（热路径零分配的承载体）。
   * rt／rx／ry＝最近的采样环（毫秒、像素），last*＝上一拍基准。 */
  return { has: false, lastT: 0, lastX: 0, lastY: 0, vx: 0, vy: 0, speed: 0, tier: 0, n: 0, i: 0,
    rt: new Float64Array(RAX_PTR_RING), rx: new Float64Array(RAX_PTR_RING), ry: new Float64Array(RAX_PTR_RING),
    out: { speed: 0, vx: 0, vy: 0, tier: 0 } };
}

function raxSnowPointerSample(st, t, x, y) {
  var out = st.out, i, k, span, vx, vy;
  if (!st.has) {
    /* 首个采样：入环当窗的起点（下一拍的速度按到它的位移折算），速度为零（不拿 0 间隔去除位置）。 */
    st.has = true; st.n = 0; st.i = 0;
    st.lastT = t; st.lastX = x; st.lastY = y;
    st.rt[0] = t; st.rx[0] = x; st.ry[0] = y; st.n = 1; st.i = 1;
    st.vx = 0; st.vy = 0; st.speed = 0; st.tier = 0;
    out.speed = 0; out.vx = 0; out.vy = 0; out.tier = 0;
    return out;
  }
  if (!(t > st.lastT)) {
    /* 时钟没走（同一时间戳的连发）：基准挪到新位置，估计保持。 */
    st.lastX = x; st.lastY = y;
    out.speed = st.speed; out.vx = st.vx; out.vy = st.vy; out.tier = st.tier;
    return out;
  }
  var dt = (t - st.lastT) / 1000;
  if (dt < RAX_PTR_MIN_DT) return out;   /* 连发采样：不采纳（基准不动，下一拍凑满再算） */
  var dx = x - st.lastX, dy = y - st.lastY, jump = RAX_PTR_JUMP_SPEED * dt;
  if (dx * dx + dy * dy > jump * jump) {
    /* 瞬移（一拍折算 >24000px/s）：不采纳速度，基准挪过去、采样环作废——下一拍从新位置按真实位移折算。
     * 按速度而不是按位移判：隔了半秒挪 1200px 是真实的快甩（约 2400px/s），不是瞬移。 */
    st.lastT = t; st.lastX = x; st.lastY = y; st.n = 0; st.i = 0;
    out.speed = st.speed; out.vx = st.vx; out.vy = st.vy; out.tier = st.tier;
    return out;
  }
  if (dt >= RAX_PTR_GAP) {
    /* SnowFX 5.2 R2：空窗（>120ms 没动）之后手势已断——窗里只留空窗前的那一拍：速度按这段空窗的位移／时间
     * 重算（停顿后轻挪一下只是微风），绝不沿用空窗前的速度（不残留外力）。 */
    st.n = 0; st.i = 0;
    st.rt[0] = st.lastT; st.rx[0] = st.lastX; st.ry[0] = st.lastY;
    st.n = 1; st.i = 1;
  }
  st.lastT = t; st.lastX = x; st.lastY = y;
  /* 入环（满了丢最老），再在环里找「不早于 t−80ms 的最早一拍」：速度＝到它的位移／时间。
   * 匀速手势在窗内不衰减（旧版按 80ms 一拍折算的速度原样保留），125Hz 与 1000Hz 的同一手势得到同一个数；
   * 手势头 80ms 窗不足就按已有跨度平均（起点即手势起点）。 */
  st.rt[st.i] = t; st.rx[st.i] = x; st.ry[st.i] = y;
  st.i = (st.i + 1) % RAX_PTR_RING; if (st.n < RAX_PTR_RING) st.n++;
  var oldest = (st.i - st.n + RAX_PTR_RING) % RAX_PTR_RING, found = -1;
  for (i = 0; i + 1 < st.n; i++) {              /* 当前拍之前、窗沿之后最早的一拍（窗＝最近 80ms） */
    var j = (oldest + i) % RAX_PTR_RING;
    if (st.rt[j] >= t - RAX_PTR_WIN * 1000) { found = j; break; }
  }
  /* 窗里没有更早的拍（手势刚起或刚空窗过）：取当前拍之前最近的那一拍——手势头按已有跨度平均，
   * 不去拉更老的拍（那会把速度摊小：旧版按「上一拍的位移／时间」折算，这里同口径）。 */
  k = found >= 0 ? found : (st.i - 2 + RAX_PTR_RING * 2) % RAX_PTR_RING;
  span = (t - st.rt[k]) / 1000;
  if (st.n > 1 && span > 0) {
    vx = (x - st.rx[k]) / span; vy = (y - st.ry[k]) / span;
  } else { vx = 0; vy = 0; }
  st.vx = vx; st.vy = vy;
  st.speed = Math.sqrt(vx * vx + vy * vy);
  /* 滞回分档：先升（高档优先判，可跨档直上）后降（0.72×阈值），一次采样到位。 */
  var tier = st.tier;
  for (i = 2; i >= 0; i--) if (tier < i + 1 && st.speed >= RAX_PTR_TIER_UP[i]) { tier = i + 1; break; }
  while (tier > 0 && st.speed < RAX_PTR_TIER_DOWN[tier]) tier--;
  st.tier = tier;
  out.speed = st.speed; out.vx = vx; out.vy = vy; out.tier = tier;
  return out;
}

/* 分级强度（0..1）：段内随速度线性、段界连续（跨档不回退）、tier3 在 RAX_PTR_CAP 处封顶。
 * 复用模块级对象：一个输入层一次只有一个活跃效果，无需每拍新建。 */
var RAX_PTR_EFFECT = { tier: 0, trench: 0, ridge: 0, avalanche: 0, cornice: 0, powder: 0, trace: 0 };
function raxSnowPointerEffect(tier, speed) {
  var ef = RAX_PTR_EFFECT, t = tier | 0, s = speed > 0 ? speed : 0, u;
  if (t > 3) t = 3; if (t < 0) t = 0;
  if (s > RAX_PTR_CAP) s = RAX_PTR_CAP;   /* 极快封顶 */
  if (t === 0) u = s / RAX_PTR_TIER_UP[0];
  else if (t === 1) u = (s - 250) / 650;
  else if (t === 2) u = (s - 900) / 1300;
  else u = (s - 2200) / 1000;
  if (u > 1) u = 1; if (u < 0) u = 0;
  ef.tier = t;
  /* 慢速：顶层粉雪轻微移动＋极浅痕迹（仅视觉＋极小压实，不改质量）；中速起才有雪沟；
   * 快速起才有雪脊侵蚀／雪檐受损／小型雪崩；极快整体更强但已封顶。段界数值首尾相接（单调不回退）。 */
  ef.trace = t === 0 ? 0.15 + 0.25 * u : t === 1 ? 0.40 + 0.15 * u : t === 2 ? 0.55 + 0.15 * u : 0.70 + 0.20 * u;
  ef.powder = t === 0 ? 0.10 + 0.15 * u : t === 1 ? 0.25 + 0.20 * u : t === 2 ? 0.45 + 0.30 * u : 0.75 + 0.20 * u;
  ef.trench = t === 0 ? 0 : t === 1 ? 0.30 + 0.40 * u : t === 2 ? 0.70 + 0.25 * u : 0.95 + 0.05 * u;
  ef.ridge = t < 2 ? 0 : t === 2 ? 0.35 + 0.40 * u : 0.75 + 0.25 * u;
  ef.cornice = t < 2 ? 0 : t === 2 ? 0.30 + 0.35 * u : 0.65 + 0.30 * u;
  ef.avalanche = t < 2 ? 0 : t === 2 ? 0.20 + 0.30 * u : 0.50 + 0.35 * u;
  return ef;
}
