/* SnowFX 5.2 R2 · 第三十节：铲雪车运动与真实卸雪的动力学助手。
 * 全是纯函数／小状态对象，宿主（10-snow-physics 的既有铲车状态机）在固定节奏调用：
 *   卸雪    dumpBegin／dumpPortion（前重后轻排空，Σ＝斗载、末步补齐）／dumpTarget（每趟不同、可复现的
 *           落点形态：带丘三段＝坡脚→坡中→上坡＋±(3..9)px 抖动；无丘终点外一条带）／dumpChunks（可见落块 0–3）。
 *   重量感  squatStep（负载下蹲：二阶欠阻尼，过冲 ≤12%、输出钳 [0,1.12]，状态挂调用方对象）
 *           spill（重载从斗侧逃逸 ≤ 本步切雪量 6%）。
 *   车辙    rutBegin／rutExtend／rutEnd／rutCover／rutDisturb／rutStep／rutList／rutReset——纯视觉＋压实痕迹
 *           （不带质量；物理残底由 extract 的 PLOW_RESIDUE 负责），有界 ≤12 段、同面相邻合并、list 复用。
 * 顶层无副作用；热路径零分配（固定容量数组＋复用对象＋池化点）；随机数只经注入的 rng（tripId 派生本趟
 * 私有 LCG，固定种子可复现）。函数声明提升：10／14 的调用点不依赖分片拼接顺序。 */

/* ── 小工具：确定性 LCG（mulberry32 同族）与 tripId 散列 ── */
/* SnowFX 5.2 R2：落点形态要「每趟不同、同 tripId 可复现」——不能吃共享随机流（会被别的调用挤偏位），
 * 用 tripId 散列＋创建期 salt 派生本趟私有 LCG 状态。 */
function raxPlowDynHash32(n) {
  var h = n | 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) | 0;
  return (h ^ (h >>> 16)) >>> 0;
}
function raxPlowDynNext(st) {   /* st = { v: uint32 }，返回 [0,1) */
  st.v = (st.v + 0x6D2B79F5) | 0;
  var t = Math.imul(st.v ^ (st.v >>> 15), 1 | st.v);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
/* 世界锚定、确定性的边缘小起伏（±1px 内）：同一 x 每帧同值，不消耗任何随机流。 */
function raxPlowDynWobble(x) {
  return Math.sin(x * 0.29) * 0.6 + Math.sin(x * 0.113 + 1.7) * 0.4;
}
function raxPlowDynNum(x) { return typeof x === "number" && x === x && x !== Infinity && x !== -Infinity; }
function raxPlowDynClamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

function raxSnowPlowDynamicsCreate(opts) {
  var rng = opts && typeof opts.rng === "function" ? opts.rng : null;
  /* SnowFX 5.2 R2：rng 缺席或吐出非法值时回退 0.5（保持确定性），不引入 Math.random（固定种子可复现是硬约束）。 */
  function next() {
    if (!rng) return 0.5;
    try { var v = rng(); return typeof v === "number" && v >= 0 && v < 1 ? v : 0.5; } catch (e) { return 0.5; }
  }
  var salt = (next() * 4294967296) >>> 0;

  /* ── 卸雪趟状态（一次 dumpBegin 一趟；dumpPortion/dumpTarget/dumpChunks 都读它） ── */
  var trip = { on: false, total: 0, left: 0, t: 0, dir: 1, dune: true, lcg: { v: 0 },
    bFoot: 0.36, bMid: 0.34, footA: 7, footB: 22, midB: 40, topB: 56 };
  var tgt = { offset: 0, spread: 6 };   /* 复用对象：dumpTarget 每步都调，不建新对象 */

  /* ── 车辙存储：固定容量（≤12 段；berms 固定 2 端、uneven ≤20 点），段与点都进池复用 ── */
  var RUT_MAX = 12, RUT_UNEVEN_MAX = 20, RUT_MERGE_GAP = 48, RUT_UNEVEN_STEP = 13, RUT_DECAY_TAU = 150;
  var ruts = [], rutPool = [], unevenPool = [];
  function rutAlloc() {
    var r = rutPool.pop();
    if (r) return r;
    r = { region: -1, x0: 0, x1: 0, dir: 1, strength: 0, age: 0, open: false, cover: 0, wobbleAmp: 0.8,
      berms: [{ x: 0, h: 0 }, { x: 0, h: 0 }], uneven: [] };
    return r;
  }
  function rutDrop(r) {
    while (r.uneven.length) unevenPool.push(r.uneven.pop());
  }
  function rutAddUneven(r, x) {
    if (r.uneven.length >= RUT_UNEVEN_MAX) return;
    var p = unevenPool.pop();
    if (!p) p = { x: 0, a: 0 };
    p.x = x; p.a = raxPlowDynWobble(x);
    r.uneven.push(p);
  }
  function rutRecycleAt(idx) {
    var r = ruts[idx];
    ruts.splice(idx, 1);
    rutDrop(r);
    rutPool.push(r);
  }
  function rutFindOpen(region) {
    for (var i = 0; i < ruts.length; i++) if (ruts[i].open && ruts[i].region === region) return ruts[i];
    return null;
  }
  /* 雪堤摆在段的两个端头（侧向推挤的残雪在一维视图上就是车道两端的矮包）；高度由端点 x 确定性给出。 */
  function rutPlaceBerms(r) {
    r.berms[0].x = r.x0 + 3; r.berms[0].h = 1.3 + Math.abs(Math.sin(r.x0 * 0.077)) * 1.1;
    r.berms[1].x = r.x1 - 3; r.berms[1].h = 1.3 + Math.abs(Math.sin(r.x1 * 0.077)) * 1.1;
  }
  function rutTrim() {
    /* SnowFX 5.2 R2：段数上限的收口——先并同面最近邻，并不动再丢最弱（有界，不无界增长）。 */
    while (ruts.length > RUT_MAX) {
      var bi = -1, bj = -1, best = Infinity, wi = 0, i, j;
      for (i = 0; i < ruts.length; i++) for (j = i + 1; j < ruts.length; j++) {
        if (ruts[i].region !== ruts[j].region) continue;
        var gap = Math.max(0, Math.max(ruts[i].x0, ruts[j].x0) - Math.min(ruts[i].x1, ruts[j].x1));
        if (gap < best) { best = gap; bi = i; bj = j; }
      }
      if (bj >= 0 && best <= RUT_MERGE_GAP * 2) {
        ruts[bi].x0 = Math.min(ruts[bi].x0, ruts[bj].x0);
        ruts[bi].x1 = Math.max(ruts[bi].x1, ruts[bj].x1);
        rutRecycleAt(bj);
        continue;
      }
      for (i = 1; i < ruts.length; i++) if (ruts[i].strength < ruts[wi].strength) wi = i;
      rutRecycleAt(wi);
    }
  }

  return {
    /* ── 卸雪 ── */
    /* 卸雪开始：tripId 派生本趟形态（三段带宽、段界地标、抖动流）——每趟不同、同种子可复现。 */
    dumpBegin: function (tripId, totalMass, dir, hasDune) {
      trip.on = true;
      trip.total = Math.max(0, Number(totalMass) || 0);
      trip.left = trip.total;
      trip.t = 0;
      trip.dir = dir >= 0 ? 1 : -1;
      trip.dune = hasDune !== false;
      trip.lcg.v = raxPlowDynHash32(((Number(tripId) | 0) ^ salt) >>> 0) ^ 0x9E3779B9;
      /* 三段带宽（上坡 25–35%／坡中 30–40%／坡脚余量归一 ≈30–45%）：按本趟 LCG 抽，趟趟不同。 */
      var wUp = 0.25 + 0.10 * raxPlowDynNext(trip.lcg);
      var wMid = 0.30 + 0.10 * raxPlowDynNext(trip.lcg);
      var wFoot = Math.max(0.25, 1 - wUp - wMid);
      var s = wUp + wMid + wFoot;
      trip.bFoot = wFoot / s; trip.bMid = wMid / s;
      /* 段界地标（px，丘内缘为 0、往丘里为正）：坡脚 5–9 → 18–26 → 坡中界 34–46 → 丘里端 52–68。
       * 抖动 ±(3..9)px 后坡脚仍 ≥2、丘里端仍 ≥43，三段互不越界（分段断言的稳定边界）。 */
      trip.footA = 5 + 4 * raxPlowDynNext(trip.lcg);
      trip.footB = trip.footA + 13 + 4 * raxPlowDynNext(trip.lcg);
      trip.midB = trip.footB + 16 + 4 * raxPlowDynNext(trip.lcg);
      trip.topB = trip.midB + 18 + 4 * raxPlowDynNext(trip.lcg);
    },
    /* 本步卸出质量：前重后轻的排空曲线 C(t)=1−(1−t)²（前 30% 时间 ≈51%>40%），Σ＝totalMass、末步补齐余量。 */
    dumpPortion: function (t01, dt) {
      if (!trip.on || !(trip.left > 0)) return 0;
      void dt;   /* 曲线按进度 t01 计；dt 仅入参兼容（节奏已由状态机的 PLOW_UNLOAD_T 钉死） */
      var t = t01 >= 1 ? 1 : (t01 > 0 ? t01 : 0);
      if (t <= trip.t) return 0;   /* 时间没前进（同一步重复问）不给料 */
      var c0 = 1 - (1 - trip.t) * (1 - trip.t);
      var c1 = 1 - (1 - t) * (1 - t);
      var m = trip.total * (c1 - c0);
      if (m > trip.left || t >= 1) m = trip.left;   /* 末步补齐：不留残余 */
      trip.t = t;
      trip.left -= m;
      return m;
    },
    /* 落点相对丘脚的偏移（px，调用方乘 dir 再加丘脚／终点锚）与散布。返回复用对象，零分配。 */
    dumpTarget: function (t01) {
      var t = t01 > 0 ? (t01 > 1 ? 1 : t01) : 0;
      var jAmp = 3 + 6 * raxPlowDynNext(trip.lcg);   /* 每块 ±(3..9)px 抖动 */
      var jit = (2 * raxPlowDynNext(trip.lcg) - 1) * jAmp;
      if (!trip.on || !trip.dune) {
        /* 无丘：沿终点外一条带（基线口径 8..68px，钳进 [4,72] 保证是「一条带」而不是散点）。 */
        tgt.offset = raxPlowDynClamp(8 + 60 * t + jit, 4, 72);
        tgt.spread = 7 + 3 * t;
        return tgt;
      }
      var bFoot = trip.bFoot, bMid = trip.bMid, a, b;
      if (t < bFoot) { a = trip.footA; b = trip.footB; t = t / bFoot; }                                     /* 坡脚 */
      else if (t < bFoot + bMid) { a = trip.footB; b = trip.midB; t = (t - bFoot) / bMid; }                 /* 坡中 */
      else { a = trip.midB; b = trip.topB; t = (t - bFoot - bMid) / Math.max(1e-6, 1 - bFoot - bMid); }     /* 上坡 */
      tgt.offset = raxPlowDynClamp(a + (b - a) * t + jit, 2, 60);
      tgt.spread = 4 + 5 * t;   /* 越往丘里散得越开 */
      return tgt;
    },
    /* 本步可见落块数（0–3）：前段密、末段断——排空曲线的可见版。 */
    dumpChunks: function (t01) {
      if (!trip.on || !(trip.total > 0)) return 0;
      var t = t01 > 0 ? (t01 > 1 ? 1 : t01) : 0;
      var n = t < 0.12 ? 3 : t < 0.3 ? 2 : t < 0.62 ? 1 : 0;
      if (n > 0 && raxPlowDynNext(trip.lcg) < 0.25) n -= 1;
      return n;
    },
    /* ── 重量感 ── */
    /* 负载下蹲：二阶欠阻尼弹簧（ω=16、ζ=0.6 → 过冲 ≈9.5%≤12%、0.45s 内 2% 收敛）。
     * s 是调用方的复用状态对象（铲车对象本身即可，状态存 __sqY/__sqV）；输出钳 [0,1.12]。 */
    squatStep: function (s, load, dt) {
      if (!s) return 0;
      var y = typeof s.__sqY === "number" ? s.__sqY : 0;
      var v = typeof s.__sqV === "number" ? s.__sqV : 0;
      var target = load > 1 ? 1 : (load > 0 ? load : 0);
      var left = dt > 0 ? (dt > 0.1 ? 0.1 : dt) : 0;   /* 长帧钳 0.1s，防积分爆掉 */
      while (left > 1e-9) {
        var h = left > 1 / 60 ? 1 / 60 : left;   /* ≤1/60 子步：ωh≈0.27，半隐式欧拉稳定 */
        v += (256 * (target - y) - 19.2 * v) * h;   /* ω²=256、2ζω=19.2 */
        y += v * h;
        left -= h;
      }
      if (y < 0) { y = 0; if (v < 0) v = 0; }         /* 钳下限：不把车压进地里（回弹克制） */
      if (y > 1.12) { y = 1.12; if (v > 0) v = 0; }   /* 钳上限：过冲 ≤12% */
      s.__sqY = y; s.__sqV = v;
      return y;
    },
    /* 重载侧漏：load>0.75 才漏，≤ 本步切雪量的 6%。调用方把返回值从 bladeLoad 扣掉、deposit 到刃侧后方。 */
    spill: function (load, cutMass) {
      var c = cutMass > 0 ? cutMass : 0;
      if (!(load > 0.75) || !(c > 0)) return 0;
      return c * (0.03 + 0.03 * next());
    },
    /* ── 车辙 ── */
    rutBegin: function (region, x, dir) {
      if (!raxPlowDynNum(x)) return;
      var r = rutFindOpen(region), i;
      if (!r) {
        /* 同面近旁（含已收口段）先并：铲车折返／接续不产生碎段。 */
        for (i = 0; i < ruts.length; i++) {
          var e = ruts[i];
          if (e.region === region && x >= e.x0 - RUT_MERGE_GAP && x <= e.x1 + RUT_MERGE_GAP) { r = e; break; }
        }
      }
      if (!r) {
        r = rutAlloc();
        r.region = region; r.x0 = x; r.x1 = x; r.strength = 1; r.age = 0; r.cover = 0;
        r.dir = dir >= 0 ? 1 : -1;
        r.wobbleAmp = 0.6 + Math.abs(raxPlowDynWobble(x * 0.37)) * 0.8;   /* 世界锚定：同地点同起伏 */
        r.berms[0].h = 0; r.berms[1].h = 0;
        rutAddUneven(r, x);
        ruts.push(r);
        rutTrim();
      }
      r.open = true;
      if (x < r.x0) r.x0 = x;
      if (x > r.x1) r.x1 = x;
    },
    rutExtend: function (region, xFront) {
      var r = rutFindOpen(region);
      if (!r || !raxPlowDynNum(xFront)) return;
      var last = r.uneven.length ? r.uneven[r.uneven.length - 1].x : r.x0;
      if (xFront - last >= RUT_UNEVEN_STEP) rutAddUneven(r, xFront);
      if (xFront < r.x0) r.x0 = xFront;
      if (xFront > r.x1) r.x1 = xFront;
    },
    rutEnd: function (region, x) {
      var r = rutFindOpen(region);
      if (!r) return;
      if (raxPlowDynNum(x)) { if (x < r.x0) r.x0 = x; if (x > r.x1) r.x1 = x; }
      r.open = false;
      rutPlaceBerms(r);
    },
    /* 新雪落在车辙上（deposit 时按 x 通知）：按重叠比加深覆盖——加速衰减并埋平雪堤。 */
    rutCover: function (region, x, mass, width) {
      var m = mass > 0 ? mass : 0, w = width > 0 ? width : 8;
      if (!(m > 0) || !raxPlowDynNum(x)) return;
      for (var i = 0; i < ruts.length; i++) {
        var r = ruts[i];
        if (r.region !== region || x + w < r.x0 || x - w > r.x1) continue;
        var lo = Math.max(r.x0, x - w), hi = Math.min(r.x1, x + w);
        var ov = (hi - lo) / (2 * w);
        if (!(ov > 0)) continue;
        r.cover += m * ov;
        r.strength -= Math.min(0.4, m * 0.004 * ov);
        for (var b = 0; b < r.berms.length; b++) {
          if (Math.abs(r.berms[b].x - x) < w + 8) r.berms[b].h *= 1 - 0.5 * ov;
        }
      }
    },
    /* 每步衰减：无新雪时按很慢的时间常数 RUT_DECAY_TAU=150s（≥120s；120s 时仍余 0.2）；归零即移除。 */
    rutStep: function (dt) {
      if (!ruts.length) return;
      var d = dt > 0 ? dt : 0, w = 0, i;
      for (i = 0; i < ruts.length; i++) {
        var r = ruts[i];
        r.age += d;
        r.strength -= d / RUT_DECAY_TAU;
        if (r.strength > 0.01) ruts[w++] = r;
        else { rutDrop(r); rutPool.push(r); }   /* 只还池不 splice：写指针压实，遍历索引不走样 */
      }
      ruts.length = w;   /* 有界数组的原地压实（保序，绘制顺序稳定） */
    },
    /* 物理扰动（鼠标挖雪／球滚过／铲车再过）：强度按半径核（1−(dx/r)²，支持域＝半径 r）衰减，雪堤一并压平。 */
    rutDisturb: function (region, x, radius) {
      if (!raxPlowDynNum(x)) return;
      var rad = radius > 8 ? radius : 8;
      for (var i = 0; i < ruts.length; i++) {
        var r = ruts[i];
        if (r.region !== region) continue;
        var dx = x < r.x0 ? r.x0 - x : (x > r.x1 ? x - r.x1 : 0);
        if (dx >= rad) continue;
        var fall = 1 - (dx / rad) * (dx / rad);
        r.strength -= 0.5 * fall;
        for (var b = 0; b < r.berms.length; b++) {
          var bdx = r.berms[b].x < x ? x - r.berms[b].x : r.berms[b].x - x;
          if (bdx < rad) r.berms[b].h *= 1 - 0.6 * (1 - (bdx / rad) * (bdx / rad));
        }
      }
    },
    /* 列表（复用数组与段对象；主代理在每项上挂 topAt(x)／baseY 供绘制取雪面）。先并同面相邻段。 */
    rutList: function () {
      var w = 0, i;
      for (i = 0; i < ruts.length; i++) {
        var r = ruts[i];
        if (w > 0 && ruts[w - 1].region === r.region && r.x0 - ruts[w - 1].x1 <= RUT_MERGE_GAP) {
          var m = ruts[w - 1];
          m.x0 = Math.min(m.x0, r.x0);   /* 乱序重叠段也并进来（x0 不只靠 push 时的有序假设） */
          m.x1 = Math.max(m.x1, r.x1);
          if (r.strength > m.strength) m.strength = r.strength;
          if (r.open === true) m.open = true;
          rutPlaceBerms(m);
          rutDrop(r);
          rutPool.push(r);   /* 只还池不 splice：由末尾 ruts.length = w 统一收掉 */
          continue;
        }
        ruts[w++] = r;
      }
      ruts.length = w;
      return ruts;
    },
    rutReset: function () {
      while (ruts.length) { var r = ruts.pop(); rutDrop(r); rutPool.push(r); }
    }
  };
}

/* ══ SnowFX 5.2 R2 · 车辙绘制（两条后端共享几何） ══
 * GPU（42 的 syncSurfaceFx）与 Canvas2D（11-render）都从 snapshot.ruts 读——共享 raxSnowRutsTraceBand／
 * TraceBerm：只发 moveTo／lineTo／quadraticCurveTo／closePath（Pixi Graphics 与 CanvasRenderingContext2D
 * 同签名；逐句调用不链式——Canvas2D 的 moveTo 返回 undefined，链式会在回退后端直接崩，39 已踩过）。
 * 画面＝压实带（比两侧略平略冷的低 alpha 带，沿雪面 topAt 起伏、边缘带世界锚定的小起伏）＋两端低矮雪堤。
 * 拿不到 topAt(x)／baseY 的段不画（主代理在 drawSnapshot 时给每项挂；拿不到就不画是契约）。 */

/* 配色取 39 的雪堆调色板（同一组数值）：压实带＝mid→bot 混 0.55（明显偏冷）、雪堤＝混 0.25（略冷略亮）。
 * 缓存按主题算一次（活动期每帧都来问，不逐帧做 toString）。 */
var RAX_RUT_COLORS = {};
function raxSnowRutsColor(light) {
  var key = light ? "light" : "dark";
  if (!RAX_RUT_COLORS[key]) {
    var pal = (typeof RAX_SNOW_PILE_PALETTES === "object" && RAX_SNOW_PILE_PALETTES) ? RAX_SNOW_PILE_PALETTES[key] : null;
    var mid = pal && pal.mid ? pal.mid : [0.87, 0.91, 0.95];
    var bot = pal && pal.bot ? pal.bot : [0.65, 0.73, 0.82];
    var mix = function (a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; };
    var chan = function (v) { return Math.round(255 * Math.max(0, Math.min(1, v))); };
    var css = function (v) { return "rgb(" + chan(v[0]) + "," + chan(v[1]) + "," + chan(v[2]) + ")"; };
    var band = mix(mid, bot, 0.55), berm = mix(mid, bot, 0.25);
    RAX_RUT_COLORS[key] = {
      band: (chan(band[0]) << 16) | (chan(band[1]) << 8) | chan(band[2]),
      berm: (chan(berm[0]) << 16) | (chan(berm[1]) << 8) | chan(berm[2]),
      bandCss: css(band), bermCss: css(berm)
    };
  }
  return RAX_RUT_COLORS[key];
}
function raxSnowRutsBandAlpha(strength) { return 0.10 + 0.16 * strength; }   /* 克制：最深 0.26 */
function raxSnowRutsBermAlpha(strength) { return 0.16 + 0.20 * strength; }

/* 雪面 y：topAt(x) 优先（主代理挂的当前雪面采样），非有限回退 baseY。 */
function raxRutsSurfaceY(rut, x) {
  var y = rut.topAt(x);
  return typeof y === "number" && y === y ? y : rut.baseY;
}
/* 车辙带的边缘小起伏：用段上记录的世界锚定起伏点（rut.uneven），离开点阵的范围用全局 wobble——确定性。 */
function raxRutsWobble(rut, x) {
  var amp = typeof rut.wobbleAmp === "number" ? rut.wobbleAmp : 0.8;
  var n = rut.uneven.length, i;
  for (i = n - 1; i >= 0; i--) if (rut.uneven[i].x <= x) {
    if (i === n - 1) return rut.uneven[i].a * amp;
    var a0 = rut.uneven[i], a1 = rut.uneven[i + 1], f = (x - a0.x) / Math.max(1e-6, a1.x - a0.x);
    return (a0.a * (1 - f) + a1.a * f) * amp;
  }
  return n ? rut.uneven[0].a * amp : raxPlowDynWobble(x) * amp;
}
/* 压实带：沿雪面从 x0 到 x1（≤26 个采样、列间中点二次贝塞尔，与 39 的雪浪顶线同款），
 * 底边＝顶边＋depth（2.0+1.8×strength）反向回来，闭合多边形。只发路径指令，填充由后端自己做。 */
function raxSnowRutsTraceBand(path, rut) {
  if (!rut || typeof rut.topAt !== "function" || !raxPlowDynNum(rut.baseY)) return false;
  var x0 = rut.x0, x1 = rut.x1;
  if (!raxPlowDynNum(x0) || !raxPlowDynNum(x1) || x1 - x0 < 4) return false;
  var strength = rut.strength > 1 ? 1 : (rut.strength > 0 ? rut.strength : 0);
  if (strength <= 0.01) return false;
  var depth = 2.0 + 1.8 * strength;
  var span = x1 - x0, n = Math.ceil(span / 16), step;
  if (n > 26) n = 26; if (n < 2) n = 2;
  step = span / n;
  var k, xa, xb, ya, yb;
  path.moveTo(x0, raxRutsSurfaceY(rut, x0) + raxRutsWobble(rut, x0));
  for (k = 1; k <= n; k++) {   /* 顶边（雪面线） */
    xa = x0 + (k - 1) * step; xb = x0 + k * step;
    ya = raxRutsSurfaceY(rut, xa) + raxRutsWobble(rut, xa);
    yb = raxRutsSurfaceY(rut, xb) + raxRutsWobble(rut, xb);
    path.quadraticCurveTo(xa + step / 2, (ya + yb) / 2, xb, yb);
  }
  for (k = n; k >= 1; k--) {   /* 底边（压进雪里的深度）反向 */
    xb = x0 + k * step; xa = x0 + (k - 1) * step;
    yb = raxRutsSurfaceY(rut, xb) + raxRutsWobble(rut, xb) + depth;
    ya = raxRutsSurfaceY(rut, xa) + raxRutsWobble(rut, xa) + depth;
    path.quadraticCurveTo(xa + step / 2, (ya + yb) / 2, xa, ya);
  }
  path.closePath();
  return true;
}
/* 雪堤小弧：berm = {x, h}，鼓包宽 5+1.6h、高随段强度折减——低矮、克制。 */
function raxSnowRutsTraceBerm(path, rut, berm) {
  if (!rut || typeof rut.topAt !== "function" || !raxPlowDynNum(rut.baseY)) return false;
  if (!berm || !raxPlowDynNum(berm.x) || !(berm.h > 0.25)) return false;
  var strength = rut.strength > 1 ? 1 : (rut.strength > 0 ? rut.strength : 0);
  var h = Math.min(4.5, berm.h) * (0.35 + 0.65 * strength);
  if (!(h > 0.25)) return false;
  var y = raxRutsSurfaceY(rut, berm.x) + raxRutsWobble(rut, berm.x);
  var w = 5 + h * 1.6;
  path.moveTo(berm.x - w, y);
  path.quadraticCurveTo(berm.x - w * 0.25, y - h * 1.2, berm.x, y - h);
  path.quadraticCurveTo(berm.x + w * 0.25, y - h * 1.2, berm.x + w, y);
  path.closePath();
  return true;
}
/* GPU 后端：自己负责 clear（空列表／undefined 也 clear 后返回 false）；返回是否真的画了。 */
function raxSnowRutsDraw(gfx, ruts, opts) {
  if (gfx && typeof gfx.clear === "function") gfx.clear();
  if (!gfx || !ruts || !ruts.length || typeof gfx.fill !== "function") return false;
  var col = raxSnowRutsColor(opts && opts.light === true);
  var drew = false, i, b, rut, strength;
  for (i = 0; i < ruts.length; i++) {
    rut = ruts[i];
    strength = rut ? (rut.strength > 1 ? 1 : (rut.strength > 0 ? rut.strength : 0)) : 0;
    if (raxSnowRutsTraceBand(gfx, rut) === true) {
      gfx.fill({ color: col.band, alpha: raxSnowRutsBandAlpha(strength) });
      drew = true;
    }
    if (rut && rut.berms) {
      for (b = 0; b < rut.berms.length; b++) {
        if (raxSnowRutsTraceBerm(gfx, rut, rut.berms[b]) === true) {
          gfx.fill({ color: col.berm, alpha: raxSnowRutsBermAlpha(strength) });
          drew = true;
        }
      }
    }
  }
  return drew;
}
/* Canvas2D 后端：同一份 trace（ctx 即路径），beginPath／fill 由本后端自己配对；无 clear（整帧重画）。 */
function raxSnowRutsDrawCanvas(ctx, ruts, opts) {
  if (!ctx || !ruts || !ruts.length || typeof ctx.fill !== "function") return false;
  var col = raxSnowRutsColor(opts && opts.light === true);
  var drew = false, i, b, rut, strength, prevAlpha = ctx.globalAlpha;
  for (i = 0; i < ruts.length; i++) {
    rut = ruts[i];
    strength = rut ? (rut.strength > 1 ? 1 : (rut.strength > 0 ? rut.strength : 0)) : 0;
    ctx.beginPath();
    if (raxSnowRutsTraceBand(ctx, rut) === true) {
      ctx.globalAlpha = raxSnowRutsBandAlpha(strength);
      ctx.fillStyle = col.bandCss;
      ctx.fill();
      ctx.globalAlpha = prevAlpha;
      drew = true;
    }
    if (rut && rut.berms) {
      for (b = 0; b < rut.berms.length; b++) {
        ctx.beginPath();
        if (raxSnowRutsTraceBerm(ctx, rut, rut.berms[b]) === true) {
          ctx.globalAlpha = raxSnowRutsBermAlpha(strength);
          ctx.fillStyle = col.bermCss;
          ctx.fill();
          ctx.globalAlpha = prevAlpha;
          drew = true;
        }
      }
    }
  }
  return drew;
}
