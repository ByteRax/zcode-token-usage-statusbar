/* SnowFX 5.2 R2 · 局部雪崩与坡面滑移（29-avalanche）。
 * 为什么这样写：
 * - 高度场承担主要滑落：雪崩＝列间质量通量，全部经 pile.shiftMass（Σ h·ρ·w 严格不变；供体质量、
 *   接收容量都在适配层钳死）。本模块只决定「搬多少、往哪搬、何时停」，不绕过容量、不造雪。
 * - 触发用「唤醒集合」：没有触发、没有活动区时 step 直接返回——不扫列、不分配、不消耗 rng。
 *   notify 只入队（≤12 条、同面近邻合并），step 里只检查触发点 ±14 列的稳定度，绝不做 O(列数) 扫描。
 * - 稳定角（Static，tan 45° 起，压实雪最高 tan 55°）与动态停止角（Dynamic，tan 33°）分开，
 *   滞回避免同一坡度反复抖动；被接管区间主代理让 relax 跳过（av.ranges），这里用带动量的通量在
 *   0.3–0.9s 内完成可见滑移，而不是 relax 的一遍抹平。
 * - 全部通量按步首快照计算再应用；每列每步至多一次流出、流出量 ≤ 快照质量，故应用顺序不影响
 *   结果（shiftMass 的供体钳制永不生效），镜像初值得到镜像终态、无左右偏置。
 * - 可见表现只给数据：list() 供渲染画裂口与滑移雪块；粉雪经 ctx.spawnPowder（tier≥1 不出，调用有界）。 */
var RAX_AVALANCHE_STATIC_TAN = 1.0;    /* tan 45°：新雪失稳下限 */
var RAX_AVALANCHE_DYNAMIC_TAN = 0.65;  /* tan 33°：滑动雪的停止角（滞回下沿） */
var RAX_AVALANCHE_WINDOW_COLS = 72;    /* 单个活动区最多接管 72 列（≈216px） */
var RAX_AVALANCHE_WAKE_COLS = 6;       /* 唤醒检查半径（±6 列≈±18px）：只看触发点脚下的坡，
                                          不让几列之外的铲斗壁／挖出的立壁抢走这次触发 */
var RAX_AVALANCHE_MAX_ACTIVE = 8;      /* 全场活动区上限（每面另有 maxActivePerSide） */
var RAX_AVALANCHE_MAX_WAKES = 12;      /* 唤醒队列上限（满时只留更强的） */
var RAX_AVALANCHE_VMAX = 240;          /* 滑速上限 px/s（滑移全程 0.3–0.9s） */
var RAX_AVALANCHE_ACCEL = 620;         /* 超过动态角的下滑加速度 px/s² */
var RAX_AVALANCHE_FRICTION = 1.6;      /* 速度阻尼 /s */
var RAX_AVALANCHE_MAX_AGE = 2.6;       /* 活动区强制结算年龄 */
var RAX_AVALANCHE_HOLD = 0.22;         /* 低于动态角持续多久后进入 settle */
var RAX_AVALANCHE_SETTLE_T = 0.4;      /* settle 相位展示时长 */
var RAX_AVALANCHE_GRACE = 6;           /* 下坡方向平缓列的跟随余量（坡脚进窗） */
var RAX_AVALANCHE_FLUX_MAX = 0.35;     /* SnowFX 5.2 R2 复核二：单步通量占本列快照质量的上限（CFL 型，见 advanceActive） */
var RAX_AVALANCHE_MOUSE_COLS = 16;     /* 鼠标快扫触发的接管上限（列，≈48px）：只让被扫出的沟壁就地塌落，不带动整面坡
                                          （复核：一次 1400px/s 的扫过曾接管 194px 的整面丘坡，两秒内把扫出的沟重新填平） */

function raxSnowAvalancheCreate(opts) {
  var injectedRng = opts && typeof opts.rng === "function" ? opts.rng : null;
  var maxPerRegion = opts && Number.isFinite(opts.maxActivePerSide) ? Math.max(1, Math.min(3, opts.maxActivePerSide | 0)) : 1;
  /* 只在真正需要随机（裂口位置）时才走 rng；未注入时用固定种子的 LCG，保证无 rng 也确定。 */
  var seedState = 0x2F6E2B1;
  function nextRng() {
    if (injectedRng) return injectedRng();
    seedState = (Math.imul(seedState, 1664525) + 1013904223) >>> 0;
    return seedState / 4294967296;
  }
  var WIN = RAX_AVALANCHE_WINDOW_COLS, i, k;
  var slots = [];
  for (i = 0; i < RAX_AVALANCHE_MAX_ACTIVE; i++) {
    var slabs = [{ x: 0, y: 0, w: 0, h: 0, vx: 0 }, { x: 0, y: 0, w: 0, h: 0, vx: 0 }, { x: 0, y: 0, w: 0, h: 0, vx: 0 }];
    slots.push({
      used: false, id: 0, region: -1, i0: 0, i1: 0, count: 0, age: 0, phase: "start", dir: 1,
      holdLow: 0, settleT: 0, intensity: 0, movedTotal: 0, evSlideT: 0, evImpactT: 0, byMouse: false,
      v: new Float64Array(WIN + 2), m: new Float64Array(WIN + 2), topY: new Float64Array(WIN + 2),
      inM: new Float64Array(WIN + 2), inMV: new Float64Array(WIN + 2), blocked: new Uint8Array(WIN + 2),
      fTo: new Int32Array(WIN), fV: new Float64Array(WIN),   /* 第一遍借位暂存：fTo＝流向、fV＝通量请求 */
      cracks: new Float32Array(8), crackYs: new Float32Array(8), nCracks: 0,
      slabs: slabs, item: { id: 0, region: -1, x0: 0, x1: 0, phase: "start", age: 0, intensity: 0,
        cracks: { xs: null, n: 0 }, crackYs: null, slabs: slabs,
        /* SnowFX 5.2 R2 复核：滑动带（被扰动的雪面：沿雪面每隔几列一个采样点），给两条后端画暗带。复用数组。 */
        scarX: new Float32Array(40), scarY: new Float32Array(40), scarN: 0 }
    });
    slots[i].item.cracks.xs = slots[i].cracks;
    slots[i].item.crackYs = slots[i].crackYs;
  }
  var wakes = [];
  for (i = 0; i < RAX_AVALANCHE_MAX_WAKES; i++) wakes.push({ used: false, kind: "", region: -1, x: 0, strength: 0 });
  var events = [], evPool = [], listArr = [], rangesScratch = [], nextId = 1;
  for (i = 0; i < 24; i++) evPool.push({ type: "", region: -1, x: 0, mass: 0 });
  var evN = 0;
  function pushEvent(type, region, x, mass) {
    if (evN >= evPool.length) return;
    var e = evPool[evN++];
    e.type = type; e.region = region; e.x = x; e.mass = mass;
    events.push(e);
  }
  function countActiveIn(region) {
    var n = 0;
    for (var s = 0; s < slots.length; s++) if (slots[s].used && slots[s].region === region) n++;
    return n;
  }
  function findActiveIn(region) {
    for (var s = 0; s < slots.length; s++) if (slots[s].used && slots[s].region === region) return slots[s];
    return null;
  }
  function colIndexAt(view, x) {
    var bins = view.bins, lo = 0, hi = view.count - 1;
    if (!bins || view.count < 1) return 0;
    while (lo + 1 < hi) { var mid = (lo + hi) >> 1; if (x < bins[mid].left) hi = mid - 1; else if (x >= bins[mid].right) lo = mid + 1; else { lo = mid; break; } }
    return Math.max(0, Math.min(view.count - 1, lo));
  }
  /* 该列对的雪面坡度（带符号，正＝向 +x 下坡）与静止角（压实雪更高）。 */
  function pairSteep(view, i) {
    var topL = view.base[i] - view.heights[i], topR = view.base[i + 1] - view.heights[i + 1];
    var dx = view.binW && view.binW.length > i ? (view.binW[i] + view.binW[i + 1]) * 0.5 : 3;
    return dx > 1e-6 ? (topR - topL) / dx : 0;
  }
  function staticAt(view, i) {
    var d = view.density;
    var rho = d ? Math.max(d[i] || 1, d[i + 1] || 1) : 1;
    var comp = Math.max(0, Math.min(1, (rho - 1) / 1.2));
    return RAX_AVALANCHE_STATIC_TAN + 0.42 * comp;
  }
  /* 从种子列对沿 dir 扩窗：下坡方向带 GRACE 列余量（坡脚要进窗），上坡方向只沿陡坡收。
   * 台阶（承载线突变 >2px）是挡墙，两侧都不越过。窗口列数封顶 WIN。 */
  function expandWindow(view, seedPair, dir, maxCols) {
    var n = view.count, h = view.heights, base = view.base, binW = view.binW, cap = maxCols && maxCols > 0 ? Math.min(WIN, maxCols | 0) : WIN;
    function topY(c) { return base[c] - h[c]; }
    function dxOf(a, b) { return binW && binW.length > Math.max(a, b) ? (binW[a] + binW[b]) * 0.5 : 3; }
    var i0 = seedPair, i1 = seedPair + 1, guard = 0, lowRun = 0;
    var edge = dir > 0 ? i1 : i0;
    while (guard++ < 2 * WIN) {
      var nxt = edge + dir;
      if (nxt < 0 || nxt >= n || Math.abs(base[nxt] - base[edge]) > 2) break;
      var dx = dxOf(edge, nxt);
      var steep = dx > 1e-6 ? (topY(nxt) - topY(edge)) / dx : 0;
      if (steep > RAX_AVALANCHE_DYNAMIC_TAN * 0.5) { edge = nxt; lowRun = 0; }
      else if (lowRun < RAX_AVALANCHE_GRACE) { edge = nxt; lowRun++; }
      else break;
    }
    if (dir > 0) i1 = edge; else i0 = edge;
    edge = dir > 0 ? i0 : i1;
    guard = 0;
    while (guard++ < 2 * WIN) {
      var up = edge - dir;
      if (up < 0 || up >= n || Math.abs(base[up] - base[edge]) > 2) break;
      var dx2 = dxOf(up, edge);
      var steep2 = dx2 > 1e-6 ? (topY(edge) - topY(up)) / dx2 : 0;
      if (steep2 > RAX_AVALANCHE_DYNAMIC_TAN * 0.5) edge = up; else break;
    }
    if (dir > 0) i0 = edge; else i1 = edge;
    if (i1 - i0 + 1 > cap) {   /* 超出上限：保住种子列对——两头对称收，下坡侧多留一格 */
      var over = i1 - i0 + 1 - cap, takeUp = Math.min(over, Math.max(0, (dir > 0 ? seedPair - i0 : i1 - seedPair - 1))), takeDown = over - takeUp;
      if (dir > 0) { i0 += takeUp; i1 -= takeDown; } else { i1 -= takeUp; i0 += takeDown; } }
    if (i1 - i0 + 1 > WIN) { if (dir > 0) i0 = i1 - WIN + 1; else i1 = i0 + WIN - 1; }
    var mass = 0, c;
    for (c = i0; c <= i1; c++) mass += h[c] * (view.density ? view.density[c] : 1) * (binW ? binW[c] : 3);
    return { i0: i0, i1: i1, mass: mass };
  }
  function takeover(wake, view, seedPair, dir, win) {
    var slot = null;
    for (var s = 0; s < slots.length; s++) if (!slots[s].used) { slot = slots[s]; break; }
    if (!slot) return;
    slot.used = true; slot.id = nextId++; slot.region = wake.region;
    slot.i0 = win.i0; slot.i1 = win.i1; slot.count = view.count; slot.dir = dir;
    slot.age = 0; slot.phase = "start"; slot.holdLow = 0; slot.settleT = 0;
    slot.intensity = 0.6; slot.movedTotal = 0; slot.evSlideT = 0; slot.evImpactT = 0; slot.byMouse = wake.kind === "mouse-fast";
    slot.v.fill(0); slot.blocked.fill(0);
    /* 裂口：失稳面上段 2–4 道，位置走注入的 rng（同种子可复现）。 */
    slot.nCracks = 2 + ((nextRng() * 3) | 0);
    if (slot.nCracks > 4) slot.nCracks = 4;
    var upSpan = Math.max(1, ((slot.i1 - slot.i0) * 0.5) | 0);
    for (k = 0; k < slot.nCracks; k++) {
      var cc = slot.i0 + ((nextRng() * (upSpan + 1)) | 0);
      if (cc > slot.i1) cc = slot.i1;
      var bins = view.bins;
      slot.cracks[k] = (bins[cc].left + bins[cc].right) * 0.5;
      slot.crackYs[k] = view.base[cc] - view.heights[cc];
    }
    var wc = colIndexAt(view, wake.x);
    var wx = (view.bins[wc].left + view.bins[wc].right) * 0.5;
    var wy = view.base[wc] - view.heights[wc];
    pushEvent("start", wake.region, wx, win.mass);
    /* 粉雪只在 tier 0、只在启动这一拍出（调用次数有界）。 */
    if (ctx0.tier === 0 && typeof ctx0.spawnPowder === "function") ctx0.spawnPowder(wx, wy, dir * 55, -34, 5);
  }
  /* 唤醒：已有活动区就并窗，否则在 ±14 列里找超过静止角的坡段；不值得接管就丢弃。 */
  function processWake(wake) {
    var pile = ctx0.piles ? ctx0.piles[wake.region] : null;
    if (!pile || typeof pile.view !== "function") return;
    var view = pile.view();
    if (!view || !view.heights || !Number.isFinite(view.x0) || view.count < 3) return;
    var existing = findActiveIn(wake.region);
    if (existing) {
      var wc = colIndexAt(view, wake.x);
      if (wc < existing.i0 && existing.i0 > 0) existing.i0 = Math.max(0, Math.max(wc - 2, existing.i0 - 8));
      if (wc > existing.i1 && existing.i1 < view.count - 1) existing.i1 = Math.min(view.count - 1, Math.min(wc + 2, existing.i1 + 8));
      /* SnowFX 5.2 R2 复核：鼠标快扫起的局部塌落不因后续扫过的唤醒并成整面坡——鼠标起的区只留鼠标上限那么宽，
       * 以触发列为锚、下坡侧多留一格；铲车卸雪／雪檐脱落起的大区不受鼠标唤醒影响（也不被它截短）。 */
      var capW = existing.byMouse ? RAX_AVALANCHE_MOUSE_COLS : WIN;
      if (existing.i1 - existing.i0 + 1 > capW) {
        var over = existing.i1 - existing.i0 + 1 - capW, upMax = Math.max(0, existing.dir > 0 ? wc - existing.i0 : existing.i1 - wc);
        var takeUp = Math.min(over, upMax), takeDown = over - takeUp;
        if (existing.dir > 0) { existing.i0 += takeUp; existing.i1 -= takeDown; } else { existing.i1 -= takeUp; existing.i0 += takeDown; }
      }
      if (existing.i1 - existing.i0 + 1 > WIN) existing.i0 = existing.i1 - WIN + 1;
      return;
    }
    if (countActiveIn(wake.region) >= maxPerRegion) return;
    var wc2 = colIndexAt(view, wake.x);
    var lo = Math.max(0, wc2 - RAX_AVALANCHE_WAKE_COLS), hi = Math.min(view.count - 2, wc2 + RAX_AVALANCHE_WAKE_COLS);
    var best = -1, bestMag = 0, bestDir = 0, bestDist = 0, s;
    for (s = lo; s <= hi; s++) {
      if (Math.abs(view.base[s + 1] - view.base[s]) > 2) continue;   /* 台阶不是雪坡 */
      var steep = pairSteep(view, s), mag = Math.abs(steep);
      if (!(mag > staticAt(view, s))) continue;
      /* 平票的取舍要镜像对称：先比离触发点的距离，再比下坡侧（否则镜像世界会选到另一头）。 */
      var dist = Math.abs((s + 0.5) - wc2);
      if (best < 0 || mag > bestMag + 1e-9 ||
          (mag > bestMag - 1e-9 && (dist < bestDist - 1e-9 ||
            (dist < bestDist + 1e-9 && ((steep > 0 && s > best) || (steep < 0 && s < best)))))) {
        best = s; bestMag = mag; bestDir = steep > 0 ? 1 : -1; bestDist = dist;
      }
    }
    if (best < 0) return;   /* 坡度没过静止角：不接管（ranges 保持 null） */
    var win = expandWindow(view, best, bestDir, wake.kind === "mouse-fast" ? RAX_AVALANCHE_MOUSE_COLS : 0);
    if (!(win.mass > 0.5)) return;
    takeover(wake, view, best, bestDir, win);
  }
  /* 活动区推进：步首快照 → 按快照算速度与通量 → shiftMass 应用 → 动量混合 → 收敛判定。 */
  function advanceActive(a, dt) {
    var pile = ctx0.piles ? ctx0.piles[a.region] : null;
    if (!pile || typeof pile.view !== "function") { a.used = false; return; }
    var view = pile.view();
    if (!view || !view.heights || view.count !== a.count || a.i1 >= view.count) { a.used = false; return; }
    a.age += dt;
    var h = view.heights, base = view.base, dens = view.density, binW = view.binW, bins = view.bins;
    var cnt = a.i1 - a.i0 + 1, totalMass = 0, maxV = 0, moved = 0;
    for (k = 0; k < cnt; k++) {
      var gi = a.i0 + k;
      a.m[k] = h[gi] * (dens ? dens[gi] : 1) * binW[gi];
      a.topY[k] = base[gi] - h[gi];
      a.inM[k] = 0; a.inMV[k] = 0;
      totalMass += a.m[k];
    }
    a.m[cnt] = 0; a.inM[cnt] = 0; a.inMV[cnt] = 0;   /* 窗口可能比上一拍短：清掉尾部残值 */
    /* 第一遍：速度更新＋通量请求（全按快照，不碰高度场）。 */
    for (k = 0; k < cnt; k++) {
      var gi = a.i0 + k;
      /* SnowFX 5.2 R2 复核二：流向与坡度看「跨 2 列的平均落差」而不是紧邻一列——紧邻落差下，1–2 列的小鼓包就让上游列当拍停流、
       * 鼓包列自己加速，质量在列间一顿一走地跳，滑动头 0.1–0.3s 坡面碎成 2 列周期的尖齿（2026-12-25 预览实证 ±10–15px）。
       * 平均后同一段坡上的列同向同速地整体下滑（雪板），质量仍然只搬给紧邻列。窗边不足 2 列时按现有的列数平均。 */
      var sR = Math.min(2, cnt - 1 - k), sL = Math.min(2, k);
      var dropR = sR > 0 ? (a.topY[k + sR] - a.topY[k]) / sR : 0;
      var dropL = sL > 0 ? (a.topY[k - sL] - a.topY[k]) / sL : 0;
      var dir = 0, steep = 0, dx = binW[gi];
      if (a.v[k] !== 0) {
        dir = a.v[k] > 0 ? 1 : -1;
        steep = (dir > 0 ? dropR : dropL) / dx;
      } else if (dropR > dropL) { if (dropR > 0) { dir = 1; steep = dropR / dx; } }
      else if (dropL > dropR && dropL > 0) { dir = -1; steep = dropL / dx; }
      /* 两侧落差相等（对称峰／谷）时不选边：镜像地形必须得到镜像结果。 */
      a.fTo[k] = dir;   /* 借位暂存本列流向 */
      a.fV[k] = 0;
      if (dir !== 0) {
        if (steep > RAX_AVALANCHE_DYNAMIC_TAN) a.v[k] += RAX_AVALANCHE_ACCEL * Math.min(1.2, steep - RAX_AVALANCHE_DYNAMIC_TAN) * dt * dir;
        else if (Math.abs(a.v[k]) < 12 || steep < RAX_AVALANCHE_DYNAMIC_TAN * 0.7) a.v[k] = 0;
        else a.v[k] *= Math.max(0, 1 - 3.5 * dt);
        a.v[k] -= a.v[k] * RAX_AVALANCHE_FRICTION * dt;
      } else {
        a.v[k] *= Math.max(0, 1 - 6 * dt);
        if (Math.abs(a.v[k]) < 2) a.v[k] = 0;
      }
      if (a.v[k] > RAX_AVALANCHE_VMAX) a.v[k] = RAX_AVALANCHE_VMAX;
      else if (a.v[k] < -RAX_AVALANCHE_VMAX) a.v[k] = -RAX_AVALANCHE_VMAX;
      var av = Math.abs(a.v[k]);
      if (av > maxV) maxV = av;
      /* 通量请求：向 dir 邻居，量＝快照质量 × 本拍越过界面的比例（≤ 快照质量）。 */
      if (dir !== 0 && a.m[k] > 0.01 && av * dt > dx * 0.004) {
        var gj = gi + dir;
        var ok = gj >= 0 && gj < view.count && Math.abs(base[gj] - base[gi]) <= 2;
        if (ok && dir > 0 && gj > a.i1) ok = false;   /* 窗外不再扩（扩窗只在接管时做）：当作挡墙停住 */
        if (ok && dir < 0 && gj < a.i0) ok = false;
        /* SnowFX 5.2 R2 复核二：单步通量占比封顶——3px 列上的显式搬运，速度到 240px/s 时一步要搬整列质量的 1.33 倍（钳到 100%），
         * 整列整列地跳格：坡面在滑动头 0.1–0.3s 里碎成一排 2 列周期的尖齿（2026-12-25 预览实证，列间锯齿 13px）。
         * CFL 型限制：一步最多搬本列的 RAX_AVALANCHE_FLUX_MAX；滑动感由速度状态与雪块／粉雪层表达，质量输送上限
         * ≈0.35×3px×60≈63px/s。 */
        /* 第二道闸（复核二）：一步至多搬走「与下游列落差的一半」——只按速度限量时，落差 0.1px 的两列之间也在整份搬运，接收列一步
         * 高过给出列、下一拍再倒回去，洼地里来回晃（2026-12-25 预览实证：雪崩头 0.1s 列间 ±25px）。落差闸让搬运只会把坡面
         * 抹平、不会翻过去；陡坡上仍由速度闸管（落差大时落差闸不起作用）。 */
        if (ok) {
          var bySpeed = a.m[k] * Math.min(RAX_AVALANCHE_FLUX_MAX, av * dt / dx);
          /* 落差取「紧邻接收列」的（流向与坡度可以看 2 列平均，搬运只给紧邻列——用平均落差限量会越过只低一点的紧邻列、堆出鼓包） */
          /* 落差符号：沿流向「下坡」为正（topY＝base−h，下坡列的 topY 更大），与 dropR／dropL 同口径、不乘 dir */
          var immN = dir > 0 ? k + 1 : k - 1, immDrop = immN >= 0 && immN < cnt ? a.topY[immN] - a.topY[k] : 0;
          /* SnowFX 5.2 R2 终审：半落差换成质量要同时看两侧——给出列掉 Δ/2 至多放出 Δ·ρ给出·w给出/2，接收列涨 Δ/2 至多收进
           * Δ·ρ接收·w接收/2（10 的 shiftMass 按接收列自己的密度落高度）。取两者较小者：由更「轻」（ρ·列宽 更小）的一侧定上限，
           * 两侧的高程变化就都不超过落差的一半。旧写法只按给出列密度换算——给出列压实（ρ 3）、接收列是新雪（ρ 1）时，
           * 接收列一步涨 1.5 倍落差，比给出列还高，下一拍再倒回去。 */
          var gj = gi + dir, rhoD = dens && dens[gi] > 0 ? dens[gi] : 1, rhoR = dens && dens[gj] > 0 ? dens[gj] : 1;
          var wR = binW && binW[gj] > 0 ? binW[gj] : dx;
          var byDrop = (immDrop > 0 ? immDrop : 0) * Math.min(rhoD * dx, rhoR * wR) * 0.5;
          a.fV[k] = Math.min(bySpeed, byDrop);
        }
      }
    }
    /* 第二遍：按流向「上游→下游」应用（每列至多一次流出、量≤快照质量，顺序只影响同一接收列的
     * 多路汇入先后；固定为流向序后，镜像地形得到逐位镜像的结果，无左右偏置）。 */
    for (var j = 0; j < cnt; j++) {
      k = a.dir > 0 ? j : cnt - 1 - j;
      var flux = a.fV[k];
      if (!(flux > 1e-6)) { a.blocked[k] = 0; continue; }
      var gi = a.i0 + k, dir = a.fTo[k];
      var got = pile.shiftMass(gi, gi + dir, flux);
      moved += got;
      var to = gi + dir - a.i0;
      a.inM[to] += flux; a.inMV[to] += a.v[k] * flux;
      if (got < flux * 0.4) {
        /* 接收端满了／被挡：撞墙，别无休止地推 */
        a.blocked[k] = a.blocked[k] + 1;
        if (a.blocked[k] >= 4) a.v[k] = 0; else if (a.blocked[k] >= 2) a.v[k] *= 0.35;
        var avB = Math.abs(a.v[k]);
        if (avB > 90 && a.age - a.evImpactT > 0.15) {
          a.evImpactT = a.age;
          pushEvent("impact", a.region, (bins[gi].left + bins[gi].right) * 0.5, flux);
        }
      } else a.blocked[k] = 0;
    }
    /* 动量混合（按快照质量加权，应用一次）：下游列继承上游速度。 */
    for (k = 0; k <= cnt; k++) {
      if (a.inM[k] > 1e-9) a.v[k] = (a.v[k] * a.m[k] + a.inMV[k]) / (a.m[k] + a.inM[k]);
    }
    a.movedTotal += moved;
    a.evSlideT += dt;
    if (a.phase !== "settle") {
      a.phase = a.age < 0.12 ? "start" : "slide";
      if (a.evSlideT > 0.12 && moved > 1) {
        a.evSlideT = 0;
        pushEvent("slide", a.region, (bins[a.i1].left + bins[a.i1].right) * 0.5, moved);
        if (ctx0.tier === 0 && typeof ctx0.spawnPowder === "function" && a.age < 1.2)
          ctx0.spawnPowder((bins[a.i1].left + bins[a.i1].right) * 0.5, base[a.i1] - h[a.i1] + 2, 80, -46, 2);
      }
    }
    var target = Math.min(1, maxV / 120);
    a.intensity += (target - a.intensity) * Math.min(1, 10 * dt);
    /* 收敛：质量搬完或全体低速且本拍几乎没动，持续 HOLD 后进入 settle；MAX_AGE 兜底。 */
    if (a.phase !== "settle") {
      if (totalMass < 0.5 || (maxV < 2 && moved < 0.02)) a.holdLow += dt; else a.holdLow = 0;
      if (a.holdLow >= RAX_AVALANCHE_HOLD || a.age > RAX_AVALANCHE_MAX_AGE) {
        a.phase = "settle";
        for (k = 0; k <= cnt; k++) a.v[k] = 0;
        pushEvent("settle", a.region, (bins[a.i1].left + bins[a.i1].right) * 0.5, a.movedTotal);
      }
    } else {
      a.settleT += dt;
      if (a.settleT >= RAX_AVALANCHE_SETTLE_T) a.used = false;
    }
  }
  function refreshList() {
    listArr.length = 0;
    for (var s = 0; s < slots.length; s++) {
      var a = slots[s];
      if (!a.used) continue;
      var pile = ctx0 && ctx0.piles ? ctx0.piles[a.region] : null;
      var view = pile && typeof pile.view === "function" ? pile.view() : null;
      var it = a.item;
      it.id = a.id; it.region = a.region; it.phase = a.phase; it.age = a.age; it.intensity = Math.max(0, Math.min(1, a.intensity));
      it.cracks.n = a.nCracks;
      if (view) {
        it.x0 = view.bins[a.i0].left; it.x1 = view.bins[a.i1].right;
        /* 雪块：取窗口里「质量×速度」最大的列作头部，再向两侧补最多两块。 */
        var cnt = a.i1 - a.i0 + 1, bestK = -1, bestScore = 0, k2;
        for (k2 = 0; k2 < cnt; k2++) {
          var gi = a.i0 + k2;
          var mm = view.heights[gi] * (view.density ? view.density[gi] : 1) * view.binW[gi];
          var score = mm * Math.abs(a.v[k2]);
          if (mm > 0.05 && score > bestScore) { bestScore = score; bestK = k2; }
        }
        var used = 0;
        if (bestK >= 0) {
          for (k2 = 0; k2 < 3; k2++) {
            var off = bestK + (k2 === 0 ? 0 : k2 === 1 ? -5 : 4);
            if (off < 0 || off >= cnt) continue;
            var g2 = a.i0 + off;
            var m2 = view.heights[g2] * (view.density ? view.density[g2] : 1) * view.binW[g2];
            if (!(m2 > 0.05)) continue;
            var sl = a.slabs[used];
            sl.x = (view.bins[g2].left + view.bins[g2].right) * 0.5;
            sl.y = view.base[g2] - view.heights[g2];
            sl.w = Math.min(14, view.binW[g2] * 3.5);
            sl.h = view.heights[g2];
            sl.vx = a.v[off];
            used++;
            if (used >= 3) break;
          }
        }
        /* 池化的 3 个雪块对象常驻，没用的置空（w=0）——不能裁剪共享数组的 length。 */
        for (k2 = used; k2 < 3; k2++) { a.slabs[k2].w = 0; a.slabs[k2].h = 0; a.slabs[k2].vx = 0; }
        /* 滑动带采样：窗口里每隔 step 列取雪面顶一点（≤40 点） */
        var stepS = Math.max(1, Math.floor(cnt / 40)), sn = 0;
        for (k2 = 0; k2 < cnt && sn < 40; k2 += stepS) {
          var g3 = a.i0 + k2;
          it.scarX[sn] = (view.bins[g3].left + view.bins[g3].right) * 0.5;
          it.scarY[sn] = view.base[g3] - view.heights[g3];
          sn++;
        }
        it.scarN = sn;
      } else { for (k2 = 0; k2 < 3; k2++) { a.slabs[k2].w = 0; a.slabs[k2].h = 0; a.slabs[k2].vx = 0; } it.scarN = 0; }
      listArr.push(it);
    }
  }
  var ctx0 = null;
  function step(dt, ctx) {
    events.length = 0; evN = 0;
    var nActive = 0, nWake = 0, s;
    for (s = 0; s < slots.length; s++) if (slots[s].used) nActive++;
    for (s = 0; s < wakes.length; s++) if (wakes[s].used) nWake++;
    if (nActive === 0 && nWake === 0) return events;   /* 静止零更新：不扫列、不分配、不碰 rng */
    if (!(dt > 0) || !ctx) {
      for (s = 0; s < wakes.length; s++) wakes[s].used = false;
      return events;
    }
    ctx0 = ctx;
    for (s = 0; s < wakes.length; s++) {
      var wk = wakes[s];
      if (!wk.used) continue;
      wk.used = false;
      processWake(wk);
    }
    for (s = 0; s < slots.length; s++) if (slots[s].used) advanceActive(slots[s], dt);
    refreshList();
    return events;
  }
  function notify(kind, region, x, strength) {
    if (!Number.isFinite(x) || !Number.isFinite(strength) || !Number.isInteger(region) || region < 0) return;
    strength = Math.max(0, Math.min(1, strength));
    /* 同面近邻合并（≤16px 取更强者）：降雪／铲车这类高频源不会把队列打爆。 */
    for (var s = 0; s < wakes.length; s++) {
      var w = wakes[s];
      if (w.used && w.region === region && Math.abs(w.x - x) < 16) {
        if (strength > w.strength) { w.strength = strength; w.x = x; w.kind = String(kind || ""); }
        return;
      }
    }
    for (var t = 0; t < wakes.length; t++) {
      var w2 = wakes[t];
      if (!w2.used) { w2.used = true; w2.kind = String(kind || ""); w2.region = region; w2.x = x; w2.strength = strength; return; }
    }
    var weakest = null;
    for (var u = 0; u < wakes.length; u++) if (!weakest || wakes[u].strength < weakest.strength) weakest = wakes[u];
    if (weakest && strength > weakest.strength) { weakest.kind = String(kind || ""); weakest.region = region; weakest.x = x; weakest.strength = strength; }
  }
  function ranges(region) {
    rangesScratch.length = 0;
    for (var s = 0; s < slots.length; s++) {
      var a = slots[s];
      if (a.used && a.region === region) { rangesScratch.push(a.i0); rangesScratch.push(a.i1); }
    }
    return rangesScratch.length ? rangesScratch : null;
  }
  function list() {
    if (ctx0) refreshList();
    return listArr;
  }
  function reset() {
    for (var s = 0; s < slots.length; s++) slots[s].used = false;
    for (var w = 0; w < wakes.length; w++) wakes[w].used = false;
    events.length = 0; evN = 0; listArr.length = 0;
  }
  function activeCount() {
    var n = 0;
    for (var s = 0; s < slots.length; s++) if (slots[s].used) n++;
    return n;
  }
  return { notify: notify, step: step, ranges: ranges, list: list, reset: reset, activeCount: activeCount };
}

/* ── 绘制共享几何：path 是任意带 moveTo／lineTo／quadraticCurveTo／closePath 的对象 ──
 * part 0＝滑移雪块（圆角块，随 vx 移动）、part 1＝雪块冷色底边、part 2＝裂口线（freshCut 的口子）。
 * 逐句调用不链式（Pixi 返回自身、Canvas 返回 undefined）。 */
function raxSnowAvalanchePath(path, a, part) {
  if (!a) return path;
  var slabs = a.slabs, i;
  if (part === 0) {
    for (i = 0; i < slabs.length; i++) {
      var s = slabs[i];
      if (!s || !(s.w > 0.4) || !(s.h > 0.2) || !Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
      /* SnowFX 5.2 R2 复核：雪块是「骑在雪面上的一坨」——旧写法从雪面顶再往上立一个整列高度，浮在雪面上空。
       * 现在：顶＝雪面顶−min(雪块高, 6)，底＝雪面顶＋1（压进雪里一点），宽随列距。 */
      var l = s.x - s.w * 0.5, r = s.x + s.w * 0.5, t = s.y - Math.min(s.h * 0.9, 6), b = s.y + 1, rr = Math.min(2.6, s.w * 0.3);
      path.moveTo(l + rr, t);
      path.lineTo(r - rr, t);
      path.quadraticCurveTo(r, t, r, t + rr);
      path.lineTo(r, b);
      path.lineTo(l, b);
      path.lineTo(l, t + rr);
      path.quadraticCurveTo(l, t, l + rr, t);
      path.closePath();
    }
  } else if (part === 1) {
    for (i = 0; i < slabs.length; i++) {
      var s1 = slabs[i];
      if (!s1 || !(s1.w > 0.4) || !Number.isFinite(s1.x) || !Number.isFinite(s1.y)) continue;
      path.moveTo(s1.x - s1.w * 0.5 + 0.8, s1.y + 0.6);
      path.lineTo(s1.x + s1.w * 0.5 - 0.8, s1.y + 0.6);
    }
  } else if (part === 3 && a.scarN > 1 && a.scarX) {
    /* 滑动带：沿雪面顶一条 5px 深的暗带（被扰动的雪） */
    path.moveTo(a.scarX[0], a.scarY[0] - 0.5);
    for (i = 1; i < a.scarN; i++) path.lineTo(a.scarX[i], a.scarY[i] - 0.5);
    for (i = a.scarN - 1; i >= 0; i--) path.lineTo(a.scarX[i], a.scarY[i] + 5);
    path.closePath();
  } else if (part === 2 && a.cracks && a.cracks.xs) {
    for (i = 0; i < a.cracks.n; i++) {
      var cx = a.cracks.xs[i], cy = a.crackYs && Number.isFinite(a.crackYs[i]) ? a.crackYs[i] : 0;
      if (!Number.isFinite(cx)) continue;
      path.moveTo(cx, cy);
      path.lineTo(cx + 2.6, cy + 4.2);
      path.lineTo(cx + 1.4, cy + 8);
    }
  }
  return path;
}
/* 配色取 39 的 RAX_SNOW_PILE_PALETTES（分片求值序在 39 之前，这里运行期惰性取并缓存）。 */
var RAX_AVALANCHE_COLORS = {};
function raxSnowAvalancheColors(light) {
  var key = light ? "light" : "dark";
  if (RAX_AVALANCHE_COLORS[key]) return RAX_AVALANCHE_COLORS[key];
  var pal = typeof RAX_SNOW_PILE_PALETTES === "object" && RAX_SNOW_PILE_PALETTES && RAX_SNOW_PILE_PALETTES[key] ?
    RAX_SNOW_PILE_PALETTES[key] :
    (light ? { top: [0.976, 0.984, 0.996], mid: [0.878, 0.918, 0.957], bot: [0.663, 0.741, 0.831], contact: [0.400, 0.502, 0.635] }
           : { top: [0.961, 0.973, 0.988], mid: [0.847, 0.890, 0.937], bot: [0.631, 0.718, 0.812], contact: [0.435, 0.525, 0.647] });
  function chan(v) { return Math.round(255 * Math.max(0, Math.min(1, v))); }
  function hex(c) { return (chan(c[0]) << 16) | (chan(c[1]) << 8) | chan(c[2]); }
  function lift(c, t) { return [c[0] + (1 - c[0]) * t, c[1] + (1 - c[1]) * t, c[2] + (1 - c[2]) * t]; }
  function css(v) { return "#" + v.toString(16); }
  var slab = hex(lift(pal.top, 0.3)), contact = hex(pal.contact);
  var out = { slab: slab, slabCss: css(slab), slabAlpha: 0.92, edge: contact, edgeCss: css(contact), edgeAlpha: light ? 0.4 : 0.34,
    crack: contact, crackCss: css(contact), crackAlpha: light ? 0.5 : 0.42,
    /* SnowFX 5.2 R2 复核：滑动带（被扰动的雪）与雪块底影 */
    scar: contact, scarCss: css(contact), scarAlpha: light ? 0.20 : 0.24 };
  RAX_AVALANCHE_COLORS[key] = out;
  return out;
}
/* GPU 后端：本函数自己负责 clear（主代理调用前不再 clear）；空列表 clear 后返回 false。 */
function raxSnowAvalancheDraw(gfx, list, opts) {
  if (!gfx || typeof gfx.clear !== "function") return false;
  gfx.clear();
  if (!list || !list.length) return false;
  var light = !!(opts && (opts.light || opts.appearance === "light"));
  var c = raxSnowAvalancheColors(light);
  for (var i = 0; i < list.length; i++) {
    var a = list[i];
    if (!a) continue;
    var fade = Math.max(0.35, Math.min(1, 0.4 + a.intensity * 0.6));
    var settleFade = a.phase === "settle" ? Math.max(0, 1 - (a.age || 0)) : 1;
    raxSnowAvalanchePath(gfx, a, 3);
    gfx.fill({ color: c.scar, alpha: c.scarAlpha * fade * settleFade });
    raxSnowAvalanchePath(gfx, a, 0);
    gfx.fill({ color: c.slab, alpha: c.slabAlpha * fade });
    raxSnowAvalanchePath(gfx, a, 1);
    gfx.stroke({ color: c.edge, alpha: c.edgeAlpha * fade, width: 1 });
    if (a.cracks && a.cracks.n > 0) {
      raxSnowAvalanchePath(gfx, a, 2);
      gfx.stroke({ color: c.crack, alpha: c.crackAlpha, width: 1 });
    }
  }
  return true;
}
/* Canvas2D 回退：同一份几何、同一组数值。 */
function raxSnowAvalancheDrawCanvas(ctx, list, opts) {
  if (!ctx || typeof ctx.beginPath !== "function") return false;
  if (!list || !list.length) return false;
  var light = !!(opts && opts.light);
  var c = raxSnowAvalancheColors(light);
  for (var i = 0; i < list.length; i++) {
    var a = list[i];
    if (!a) continue;
    var fade = Math.max(0.35, Math.min(1, 0.4 + a.intensity * 0.6));
    var settleFade = a.phase === "settle" ? Math.max(0, 1 - (a.age || 0)) : 1;
    ctx.globalAlpha = c.scarAlpha * fade * settleFade;
    ctx.fillStyle = c.scarCss;
    ctx.beginPath();
    raxSnowAvalanchePath(ctx, a, 3);
    ctx.fill();
    ctx.globalAlpha = c.slabAlpha * fade;
    ctx.fillStyle = c.slabCss;
    ctx.beginPath();
    raxSnowAvalanchePath(ctx, a, 0);
    ctx.fill();
    ctx.globalAlpha = c.edgeAlpha * fade;
    ctx.strokeStyle = c.edgeCss;
    ctx.lineWidth = 1;
    ctx.beginPath();
    raxSnowAvalanchePath(ctx, a, 1);
    ctx.stroke();
    if (a.cracks && a.cracks.n > 0) {
      ctx.globalAlpha = c.crackAlpha;
      ctx.strokeStyle = c.crackCss;
      ctx.beginPath();
      raxSnowAvalanchePath(ctx, a, 2);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  return true;
}
