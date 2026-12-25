/* SnowFX 5.2 R2 · 雪檐与局部断裂（28-cornice）。
 * 为什么这样写：
 * - 高度场表达不了悬垂结构，雪檐用「局部附加几何体」表达：每檐带 id／supportRange／anchorX／
 *   length／thickness／mass／density／strength／damage／state／age，挂在承载面的列区间上。
 * - 质量必须真实转移：生长经 pile.takeMass（迎风宽窗，见 takeSnow；没有 takeMass 的面退回 takeColumns）从坡面取雪
 *   （取不到就不长），断裂后经
 *   pile.giveMass（同面坡脚）或 ctx.depositBelow（落到下面第一个能承接的非檐口面）回填；接不住的
 *   以 {type:"lost"} 事件报给主代理记 retired——质量不凭空出现或消失，co.totalMass() 是「挂檐＋在途
 *   块体」的新账桶。
 * - 触发用「唤醒集合」：notify 只入队（≤8 条、近邻合并），step 只检查触发点附近的檐与支撑列；
 *   形成探测用旋转游标每维护拍查 3 列（非 O(列数) 逐帧扫描），无风时零成本。
 * - 稳定雪檐低节拍（每 RAX_CORNICE_TICK=15 物理步维护一次：生长／侵蚀检查／超载检查／累积唤醒）；
 *   只有 stressed／cracking／detaching／falling 的才每步推进。断裂走渐进损伤（每拍增量 ≤0.5），
 *   禁止整座雪丘同步震动；块体有界（2–5 块）、寿命短，落地即回填并按冲击强度压实／触发二次滑落。 */
var RAX_CORNICE_TICK = 15;        /* 稳定雪檐的维护节拍（物理步） */
var RAX_CORNICE_WIND_MIN = 24;    /* 形成与生长所需的最小风速（16 号风场量级 ±260）。风设置 0 时只剩阵风（峰值 ≈22），不成檐：
                                   * 「无风」就是无风——檐要风持续把雪吹过棱线才长得出来（复核：阈值 12 时阵风也会起檐） */
var RAX_CORNICE_MAX_ENTRIES = 16; /* 全场雪檐总数上限（每面每侧另有 maxPerSide） */
var RAX_CORNICE_MAX_WAKES = 8;
var RAX_CORNICE_DROP_MIN = 6;     /* 肩部判定：3 列内落差 ≥6px 才算陡肩 */
var RAX_CORNICE_THICK_MIN = 9;    /* 地面雪檐：锚点雪厚 ≥9px 才形成 */
var RAX_CORNICE_LEDGE_THICK = 5;  /* 输入框边（composer）：雪厚 ≥5px 即可 */
var RAX_CORNICE_FEED_R = 24;      /* SnowFX 5.2 R2 复核二：地面雪檐生长取雪的宽窗半径（px），核心理在锚点迎风侧 0.6R 处 */
var RAX_CORNICE_FEED_R_LEDGE = 14; /* 输入框边（薄条）的宽窗半径：整条檐口才几十像素，窗太大就刮不到边上的雪 */
var RAX_CORNICE_SPACING = 34;     /* 同面同侧两条雪檐的最小间距（px）：一条坡肩至多一两个檐，不成串 */

function raxSnowCorniceCreate(opts) {
  var injectedRng = opts && typeof opts.rng === "function" ? opts.rng : null;
  var maxPerSide = opts && Number.isFinite(opts.maxPerSide) ? Math.max(1, Math.min(3, opts.maxPerSide | 0)) : 3;
  var maxBreaks = opts && Number.isFinite(opts.maxActiveBreaks) ? Math.max(1, Math.min(3, opts.maxActiveBreaks | 0)) : 2;
  var seedState = 0x51ED2707;
  function nextRng() {
    if (injectedRng) return injectedRng();
    seedState = (Math.imul(seedState, 1664525) + 1013904223) >>> 0;
    return seedState / 4294967296;
  }
  var i, k;
  var pool = [];
  for (i = 0; i < RAX_CORNICE_MAX_ENTRIES; i++) {
    var blocks = [];
    for (k = 0; k < 5; k++) blocks.push({ x: 0, y: 0, vx: 0, vy: 0, r: 0, rot: 0, spin: 0, mass: 0, landed: true });
    pool.push({
      used: false, id: 0, region: -1, side: "right", x: 0, y: 0, dir: 1, length: 0, thickness: 3,
      mass: 0, density: 1, strength: 0.6, damage: 0, state: "attached", age: 0, fade: 1,
      maxLen: 26, sr0: 0, sr1: 0, count: 0, pend: 0, detT: 0, fadeT: 0, depT: 0,
      massAtBreak: 0, avDone: false, blocks: blocks,
      item: { id: 0, region: -1, side: "right", x: 0, y: 0, dir: 1, length: 0, thickness: 3, mass: 0,
        density: 1, strength: 0.6, damage: 0, state: "attached", age: 0, fade: 1,
        supportRange: [0, 0], blocks: blocks }
    });
  }
  var wakes = [];
  for (i = 0; i < RAX_CORNICE_MAX_WAKES; i++) wakes.push({ used: false, kind: "", region: -1, x: 0, strength: 0 });
  var events = [], evPool = [], listArr = [], stepCount = 0, nextId = 1;
  /* SnowFX 5.2 R2 对抗审阅（物理轮观察 2）：旧写法恰 16 条＝maxActiveBreaks=2 时的单步事件上限，零余量——maxActiveBreaks=3
   * 或任何新增事件源都会静默丢弃 lost 事件（块体落地即出 cornice 桶，事件丢了质量就无桶可归）。扩到 2 倍。 */
  for (i = 0; i < 32; i++) evPool.push({ type: "", region: -1, x: 0, mass: 0 });
  var evN = 0;
  function pushEvent(type, region, x, mass) {
    if (evN >= evPool.length) return;
    var e = evPool[evN++];
    e.type = type; e.region = region; e.x = x; e.mass = mass;
    events.push(e);
  }
  var ctx0 = null;
  function windXOf(ctx) {
    var w = ctx ? ctx.wind : null;
    if (typeof w === "number") return Number.isFinite(w) ? w : 0;
    if (w && Number.isFinite(w.x)) return w.x;
    return 0;
  }
  function colIndexAt(view, x) {
    var bins = view.bins, lo = 0, hi = view.count - 1;
    if (!bins || view.count < 1) return 0;
    while (lo + 1 < hi) { var mid = (lo + hi) >> 1; if (x < bins[mid].left) hi = mid - 1; else if (x >= bins[mid].right) lo = mid + 1; else { lo = mid; break; } }
    return Math.max(0, Math.min(view.count - 1, lo));
  }
  function colMassAt(view, i) { return view.heights[i] * (view.density ? view.density[i] : 1) * view.binW[i]; }
  function supportMass(e, view) {
    var s = 0;
    for (var j = e.sr0; j <= e.sr1; j++) s += colMassAt(view, j);
    return s;
  }
  function activeBreakCount() {
    var n = 0;
    for (var s = 0; s < pool.length; s++) {
      var st = pool[s].state;
      if (pool[s].used && (st === "detaching" || st === "falling" || st === "breaking")) n++;
    }
    return n;
  }
  function countSide(region, side) {
    var n = 0;
    for (var s = 0; s < pool.length; s++) if (pool[s].used && pool[s].region === region && pool[s].side === side) n++;
    return n;
  }
  function hasNear(region, x) {
    for (var s = 0; s < pool.length; s++) if (pool[s].used && pool[s].region === region && Math.abs(pool[s].x - x) < RAX_CORNICE_SPACING) return true;
    return false;
  }
  /* SnowFX 5.2 R2 复核二：雪檐长的雪从迎风侧宽窗「风蚀」来——takeMass 的余弦核（半径 RAX_CORNICE_FEED_R，核心理在锚点迎风侧
   * 0.9R 处），模拟风把迎风坡面的雪吹过棱线。旧写法只从锚下 4 列取（takeColumns）：成檐一次掏 10px、每拍再掏 1.6px，三秒就在
   * 坡肩挖出一条沟（2026-12-25 预览实证：丘肩 108→27px），沟壁又满足「陡肩」判据，一路成串。宽窗下每列每拍只掉零点几像素，
   * 读作风蚀，不成沟。质量照旧真实转移（pile.extracted ↔ cornice 桶），取不到就不长。 */
  function takeSnow(pile, e, want) {
    /* 优先走按高度等剖面削的 skimMass（列密度不均时 takeMass 会把坡面削成锯齿，见 10 的注释）；没有它的面退回 takeMass。 */
    var R = e.side === "ledge" ? RAX_CORNICE_FEED_R_LEDGE : RAX_CORNICE_FEED_R, cx = e.x - e.dir * R * 0.6;
    if (typeof pile.skimMass === "function") {
      var gotS = pile.skimMass(cx, R, want);
      if (gotS > 0) return gotS;
    }
    if (typeof pile.takeMass === "function") {
      var got = pile.takeMass(cx, R, want);
      if (got > 0) return got;
    }
    return pile.takeColumns(e.sr0, e.sr1 + 1, want);
  }
  /* 形成尝试：风够、雪够、肩够陡（composer 认卡片两端），支撑列的雪量够才从 pile 真取质量。 */
  function tryForm(pile, region, wc) {
    var view = pile.view();
    if (!view || !view.heights || !Number.isFinite(view.x0) || view.count < 8) return;
    var windX = windXOf(ctx0);
    if (Math.abs(windX) < RAX_CORNICE_WIND_MIN) return;   /* 无风不成檐 */
    var dir = windX > 0 ? 1 : -1;
    var role = view.role === "composer" ? "composer" : "ground";
    var side = role === "composer" ? "ledge" : (dir > 0 ? "right" : "left");
    if (countSide(region, side) >= maxPerSide) return;
    var h = view.heights, base = view.base, dens = view.density, bins = view.bins, binW = view.binW;
    var anchor = -1, j;
    if (role === "composer") {
      /* 输入框两端：找风向上那一端的最后一段有雪列（檐口悬出卡片边） */
      if (dir > 0) {
        for (j = view.count - 1; j >= Math.max(0, view.count - 15); j--) if (h[j] >= RAX_CORNICE_LEDGE_THICK) { anchor = j; break; }
      } else {
        for (j = 0; j < Math.min(view.count, 15); j++) if (h[j] >= RAX_CORNICE_LEDGE_THICK) { anchor = j; break; }
      }
    } else {
      var lo = Math.max(0, wc - 6), hi = Math.min(view.count - 4, wc + 6);
      for (var c = lo; c <= hi; c++) {
        if (h[c] < RAX_CORNICE_THICK_MIN) continue;
        var drop = 0;
        for (k = 1; k <= 3; k++) {
          var d = c + dir * k;
          if (d < 0 || d >= view.count || Math.abs(base[d] - base[c]) > 2) break;
          if (h[c] - h[d] > drop) drop = h[c] - h[d];
        }
        if (drop >= RAX_CORNICE_DROP_MIN) { anchor = c; break; }
      }
    }
    if (anchor < 0) return;
    var anchorX = dir > 0 ? bins[anchor].right : bins[anchor].left;
    if (hasNear(region, anchorX)) return;
    var thickness = Math.max(2.5, Math.min(role === "composer" ? 8 : 12, h[anchor] * 0.5));
    var density = dens ? dens[anchor] : 1;
    var comp = Math.max(0, Math.min(1, (density - 1) / 1.2));
    var sr0 = Math.max(0, anchor - 3), sr1 = Math.min(view.count - 1, anchor + 1);
    var slot = null;
    for (var s = 0; s < pool.length; s++) if (!pool[s].used) { slot = pool[s]; break; }
    if (!slot) return;
    var lenT = 4 + nextRng() * 6;   /* 初期以 4–10px 的自然雪舌为主 */
    var want = lenT * thickness * density;
    var avail = 0;
    for (j = sr0; j <= sr1; j++) avail += colMassAt(view, j);
    if (avail < want * 1.35) return;   /* 支撑雪量不够：不形成、不动账 */
    var feed = { x: anchorX, dir: dir, sr0: sr0, sr1: sr1, side: side };
    var got = takeSnow(pile, feed, want);
    var len = got / (thickness * density);
    if (!(len >= 2.5)) {
      /* 取到的雪不足以立檐：原样还回去（giveMass 落回锚点列），质量账不留尾巴 */
      var backX = Math.max(view.x0 + 1, Math.min(view.x1 - 1, dir > 0 ? bins[anchor].right - 0.6 : bins[anchor].left + 0.6));
      pile.giveMass(backX, got);
      return;
    }
    slot.used = true; slot.id = nextId++; slot.region = region; slot.side = side;
    slot.x = anchorX; slot.y = base[anchor] - h[anchor]; slot.dir = dir;
    slot.length = len; slot.thickness = thickness; slot.mass = got;
    slot.density = density; slot.strength = 0.55 + 0.45 * comp;
    slot.damage = 0; slot.state = "attached"; slot.age = 0; slot.fade = 1;
    slot.maxLen = role === "composer" ? 12 : 26;
    slot.sr0 = sr0; slot.sr1 = sr1; slot.count = view.count;
    slot.pend = 0; slot.detT = 0; slot.fadeT = 0; slot.depT = 0; slot.massAtBreak = 0; slot.avDone = false;
    for (k = 0; k < 5; k++) { var b = slot.blocks[k]; b.r = 0; b.mass = 0; b.landed = true; b.vx = 0; b.vy = 0; }
  }
  function spawnBlocks(e) {
    var n = e.mass < 150 ? 2 : (3 + (nextRng() < 0.5 ? 0 : 1));   /* 小檐 2 块、大檐 3–4 块（≤5） */
    var per = e.mass / n, remaining = e.mass;
    e.massAtBreak = e.mass;
    for (k = 0; k < 5; k++) { var b0 = e.blocks[k]; b0.r = 0; b0.mass = 0; b0.landed = false; b0.vx = 0; b0.vy = 0; }
    for (k = 0; k < n; k++) {
      var b = e.blocks[k];
      var share = k === n - 1 ? remaining : per;
      remaining -= share;
      b.mass = share;
      b.r = Math.max(1.6, Math.min(4.5, 1.7 + share / Math.max(4, e.thickness * 3)));
      b.x = e.x + e.dir * (e.length * (0.45 + 0.16 * k) + 1) + (nextRng() - 0.5) * 2.4;
      b.y = e.y + e.thickness * 0.35 + nextRng() * 1.6;
      b.vx = e.dir * (12 + nextRng() * 34);
      b.vy = -6 + nextRng() * 22;
      b.spin = (nextRng() - 0.5) * 7;
      b.rot = (nextRng() - 0.5) * 0.6;
      b.landed = false;
    }
    e.mass = 0;
    /* 雪粉只在 tier 0 出、每次断裂一拍（调用次数有界）。 */
    if (ctx0.tier === 0 && typeof ctx0.spawnPowder === "function")
      ctx0.spawnPowder(e.x + e.dir * e.length * 0.7, e.y + 2, e.dir * 30, -35, 4);
  }
  function landBlock(e, b, pile) {
    var view = pile && typeof pile.view === "function" ? pile.view() : null;
    var accepted = 0, lost = 0;
    if (view && b.x >= view.x0 + 0.5 && b.x <= view.x1 - 0.5) {
      /* SnowFX 5.2 R2 复核：经 place（只收能收的、拒收不入 capLoss）——块体质量在全部落点都拒收前都在雪檐手里，
       * 余量经下面的 lost 事件离场（场景账本记 retired）。旧写法走 giveMass：同一段质量先记进本面 capLoss、再记 retired，双计。 */
      if (typeof pile.place !== "function") accepted = pile.giveMass(b.x, b.mass);
      else {
        /* SnowFX 5.2 R2 复核二：块体落地摊开——整块质量压在一个落点上，place 的核（半径≈8px）把它堆成一根 +20–30px 的尖柱
         * （2026-12-25 预览实证：断裂块体的落点处一排尖齿，要等 relax 抹一秒）。断裂的雪块落地即碎：按质量均分成 3–5 份、
         * 对称摊在约 ±12px 上，每份一次 place（落点在面外或满列的那份照旧被拒，余量走下面的 depositBelow／lost）。总量不变。 */
        var shares = b.mass < 40 ? 3 : 5, half = (shares - 1) * 0.5, per = b.mass / shares, kb;
        for (kb = 0; kb < shares; kb++) accepted += pile.place(b.x + (kb - half) * 5.5, kb === shares - 1 ? b.mass - per * (shares - 1) : per);
      }
    }
    var rest = b.mass - accepted;
    if (rest > 1e-9 && typeof ctx0.depositBelow === "function") {
      var got2 = ctx0.depositBelow(e.region, b.x, rest);
      lost = Math.max(0, rest - (Number.isFinite(got2) ? got2 : 0));
    } else if (rest > 1e-9) lost = rest;
    if (accepted > 1e-9) pushEvent("land", e.region, b.x, accepted);
    if (lost > 1e-9) pushEvent("lost", e.region, b.x, lost);   /* 接不住的报给主代理记 retired */
    if (typeof ctx0.impact === "function") ctx0.impact(e.region, b.x, b.r * 0.6);
    b.landed = true; b.vx = 0; b.vy = 0; b.spin = 0;
  }
  function blocksAllLanded(e) {
    for (var k2 = 0; k2 < 5; k2++) { var b = e.blocks[k2]; if (b.r > 0 && !b.landed) return false; }
    return true;
  }
  /* 稳定檐的维护拍：侵蚀检查／超载检查／累积唤醒损伤／取雪生长。每拍增量钳 0.5（渐进断裂）。 */
  function maintainAttached(e, pile) {
    var view = pile.view();
    if (!view || view.count !== e.count) return;
    var add = 0;
    if (supportMass(e, view) < e.mass * 0.55) add += 0.35;   /* 支撑被掏：跟进垮落 */
    var safeLen = 8 + 14 * e.strength;
    if (e.length > safeLen) add += Math.min(0.5, 0.12 + (e.length - safeLen) * 0.05);   /* 积雪负载过高 */
    if (e.pend > 0) { add += e.pend; e.pend = 0; }
    if (add > 0.5) add = 0.5;
    if (add > 0) e.damage = Math.min(1, e.damage + add);
    if (e.length < e.maxLen && e.damage < 1 && Math.abs(windXOf(ctx0)) >= RAX_CORNICE_WIND_MIN) {
      var want = 1.6 * e.thickness * e.density;
      var got = takeSnow(pile, e, want);
      if (got > 0) { e.mass += got; e.length = e.mass / (e.thickness * e.density); }
    }
  }
  var cursorCol = 0, cursorRegion = 0, ledgeFlip = false;
  function probeTick() {
    /* 旋转游标：每拍只看一个面的 3 列（composer 看一端），无风时在上游就短路为零成本。 */
    var piles = ctx0.piles;
    if (!piles || !piles.length) return;
    if (Math.abs(windXOf(ctx0)) < RAX_CORNICE_WIND_MIN) return;
    var guard = 0;
    while (guard++ < 8) {
      if (cursorRegion >= piles.length) { cursorRegion = 0; cursorCol = 0; }
      var pile = piles[cursorRegion];
      if (!pile || typeof pile.view !== "function") { cursorRegion++; cursorCol = 0; continue; }
      var view = pile.view();
      if (!view || view.count < 8) { cursorRegion++; cursorCol = 0; continue; }
      if (view.role === "composer") {
        tryForm(pile, cursorRegion, ledgeFlip ? 4 : view.count - 5);
        ledgeFlip = !ledgeFlip;
        cursorRegion++; cursorCol = 0;
        return;
      }
      if (cursorCol >= view.count) { cursorRegion++; cursorCol = 0; continue; }
      var wc = Math.min(view.count - 1, cursorCol + 1);
      tryForm(pile, cursorRegion, wc);
      cursorCol += 3;
      return;
    }
  }
  function step(dt, ctx) {
    events.length = 0; evN = 0;
    var nUsed = 0, nWake = 0, s;
    for (s = 0; s < pool.length; s++) if (pool[s].used) nUsed++;
    for (s = 0; s < wakes.length; s++) if (wakes[s].used) nWake++;
    if (nUsed === 0 && nWake === 0) {
      /* 静止快路径：无檐无唤醒时，只在有风且到了维护拍才做 3 列的形成探测；否则零成本。 */
      if (!ctx || !(dt > 0)) return events;
      ctx0 = ctx;
      if (Math.abs(windXOf(ctx)) >= RAX_CORNICE_WIND_MIN && ++stepCount % RAX_CORNICE_TICK === 0) probeTick();
      return events;
    }
    if (!ctx || !(dt > 0)) {
      for (s = 0; s < wakes.length; s++) wakes[s].used = false;
      return events;
    }
    ctx0 = ctx;
    stepCount++;
    var tick = stepCount % RAX_CORNICE_TICK === 0;
    var windX = windXOf(ctx);
    /* 1. 唤醒：给命中的檐累积损伤（attached 的到维护拍才结算，stressed+ 每步结算） */
    for (s = 0; s < wakes.length; s++) {
      var w = wakes[s];
      if (!w.used) continue;
      w.used = false;
      var pile = ctx.piles ? ctx.piles[w.region] : null;
      var value = 0.35 * (w.kind === "landing" ? 1.5 : w.kind === "plow-impact" ? 1.3 : w.kind === "avalanche" ? 1.2 : 1) * w.strength;
      for (var e2 = 0; e2 < pool.length; e2++) {
        var en = pool[e2];
        if (!en.used || en.region !== w.region) continue;
        var view = pile && typeof pile.view === "function" ? pile.view() : null;
        var swLo = view ? view.bins[en.sr0].left - 8 : en.x - 16;
        var swHi = view ? view.bins[en.sr1].right + 8 : en.x + 16;
        if (Math.abs(w.x - en.x) > en.length + 10 && (w.x < swLo || w.x > swHi)) continue;
        if (value > en.pend) en.pend = value;
      }
      if (pile && typeof pile.view === "function") tryForm(pile, w.region, colIndexAt(pile.view(), w.x));
    }
    /* 2. 逐檐推进 */
    for (s = 0; s < pool.length; s++) {
      var e = pool[s];
      if (!e.used) continue;
      e.age += dt;
      var pile = ctx.piles ? ctx.piles[e.region] : null;
      var live = pile && typeof pile.view === "function" ? pile.view() : null;
      if (!live || live.count !== e.count) {
        /* 面换代／消失：支撑没了。还挂着的檐立刻转块体（不走 maxBreaks 门——面没了必须马上安置质量）；
         * 在途块体经 depositBelow 落到下面的面，质量不凭空消失、也不悄悄丢弃。 */
        if (e.mass > 0 && e.state !== "falling" && e.state !== "breaking" && e.state !== "deposited") {
          spawnBlocks(e);
          pushEvent("break", e.region, e.x, e.massAtBreak);
          e.state = "falling";
        } else if (e.state === "falling") {
          for (k = 0; k < 5; k++) { var bG = e.blocks[k]; if (bG.r > 0 && !bG.landed) landBlock(e, bG, null); }
        }
      }
      if (e.state === "attached" || e.state === "stressed" || e.state === "cracking") {
        /* 挂着的檐（含已受伤的）都走同一套维护：超载／侵蚀检查在维护拍，唤醒损伤 stressed+ 每步结算。 */
        if (e.state !== "attached" && e.pend > 0) { e.damage = Math.min(1, e.damage + Math.min(0.5, e.pend)); e.pend = 0; }
        if (tick && live) maintainAttached(e, pile);
        if (e.state === "attached" && e.damage > 0.15) e.state = "stressed";
        if (e.state !== "cracking" && e.damage >= 0.5) e.state = "cracking";
        if (e.damage >= 1) {
          if (activeBreakCount() < maxBreaks) { e.state = "detaching"; e.detT = 0; pushEvent("break", e.region, e.x, e.mass); }
          else e.damage = 1;   /* 活动断裂满员：原地等待（裂纹已满，不掉） */
        }
      }
      if (e.state === "detaching") {
        e.detT += dt;
        if (e.detT >= 0.15) { spawnBlocks(e); e.state = "falling"; }
      }
      if (e.state === "falling") {
        if (live && pile) {
          for (k = 0; k < 5; k++) {
            var b = e.blocks[k];
            if (b.r <= 0 || b.landed) continue;
            b.vy = Math.min(720, b.vy + 980 * dt);
            b.x += b.vx * dt; b.y += b.vy * dt; b.rot += b.spin * dt;
            var colI = colIndexAt(live, b.x);
            var top = live.base[colI] - live.heights[colI];
            if (b.x < live.x0 + 0.5 || b.x > live.x1 - 0.5 || b.y >= top - 0.5) landBlock(e, b, pile);
          }
        }
        if (blocksAllLanded(e)) {
          e.state = "breaking"; e.fadeT = 0;
          if (!e.avDone && e.massAtBreak >= 180 && typeof ctx.avalanche === "function") {
            e.avDone = true;
            ctx.avalanche("cornice-break", e.region, e.x + e.dir * e.length * 0.7, Math.min(1, e.massAtBreak / 240));
          }
        }
      }
      if (e.state === "breaking") {
        e.fadeT += dt;
        e.fade = Math.max(0, 1 - e.fadeT / 0.25);
        if (e.fadeT >= 0.25) { e.state = "deposited"; e.depT = 0; }
      }
      if (e.state === "deposited") {
        e.fade = 0;
        e.depT += dt;
        if (e.depT >= 0.05) e.used = false;
      }
    }
    /* 3. 维护拍：形成探测（旋转游标，风不够时零成本） */
    if (tick) probeTick();
    return events;
  }
  function notify(kind, region, x, strength) {
    if (!Number.isFinite(x) || !Number.isFinite(strength) || !Number.isInteger(region) || region < 0) return;
    strength = Math.max(0, Math.min(1, strength));
    for (var s = 0; s < wakes.length; s++) {
      var w = wakes[s];
      if (w.used && w.region === region && Math.abs(w.x - x) < 14) {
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
  function totalMass() {
    var sum = 0;
    for (var s = 0; s < pool.length; s++) {
      var e = pool[s];
      if (!e.used) continue;
      sum += e.mass;
      for (var k2 = 0; k2 < 5; k2++) {
        var b = e.blocks[k2];
        if (b.r > 0 && !b.landed) sum += b.mass;
      }
    }
    return sum;
  }
  function refreshItems() {
    listArr.length = 0;
    for (var s = 0; s < pool.length; s++) {
      var e = pool[s];
      if (!e.used) continue;
      var it = e.item;
      it.id = e.id; it.region = e.region; it.side = e.side; it.x = e.x; it.y = e.y; it.dir = e.dir;
      it.length = e.length; it.thickness = e.thickness; it.mass = e.mass; it.density = e.density;
      it.strength = e.strength; it.damage = e.damage; it.state = e.state; it.age = e.age; it.fade = e.fade;
      it.supportRange[0] = e.sr0; it.supportRange[1] = e.sr1;
      listArr.push(it);
    }
  }
  function list() { refreshItems(); return listArr; }
  function reset() {
    for (var s = 0; s < pool.length; s++) pool[s].used = false;
    for (var w = 0; w < wakes.length; w++) wakes[w].used = false;
    events.length = 0; evN = 0; listArr.length = 0; stepCount = 0; cursorCol = 0; cursorRegion = 0;
  }
  return { notify: notify, step: step, list: list, totalMass: totalMass, reset: reset };
}

/* ── 绘制共享几何 ──
 * SnowFX 5.2 R2 复核二（2026-12-25 预览对照实证重画）：旧写法的檐体是一枚半透明的灰蓝扁豆（pal.mid、α0.95），悬在坡肩外读作
 * 一片玻璃／纸片；断裂后块体不画、檐体原样留在锚点上——画面里是「浮在空中的纸片」。重画口径：
 *   · 檐体＝翻卷的雪舌：顶面自根部微微隆起、到檐尖下垂，底面收回坡面；整体近白（pal.top）不透明——它是被风吹过棱线堆出来的新雪；
 *   · 悬垂下缘一道冷灰阴影带（闭合带，不是一条线）：卷舌背光的下沿；
 *   · 顶面一道窄高光带；裂纹照旧；
 *   · 断裂（falling）起檐体不画，改画在途块体——不规则七边雪块随 rot 转、下半面背光，落地即没入雪面。
 * part 0＝檐体、1＝顶面高光带、2＝裂纹线、3＝下缘阴影带（闭合）、4＋2k＝第 k 个在途块体、5＋2k＝该块体的背光下半面。
 * path 是任意带 moveTo／lineTo／quadraticCurveTo／closePath 的对象；逐句调用、不链式。 */
function raxSnowCornicePath(path, c, part) {
  if (!c) return path;
  var dir = c.dir === -1 ? -1 : 1, x = c.x, y = c.y, len = c.length, th = c.thickness;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(len) || !Number.isFinite(th) || len < 0.3 || th < 0.4) return path;
  var rw = Math.min(len * 0.5 + 2, th * 0.6 + 2.5);   /* 根部埋进坡里的宽度：檐连着雪面 */
  var droop = Math.min(th * 0.5, 1.5 + len * 0.2);    /* 檐尖下垂：越长垂得越多（上限半厚） */
  var tipX = x + dir * len, tipY = y + droop;
  var rootX = x - dir * rw;
  if (part >= 4) return raxSnowCorniceBlockPath(path, c, part - 4);
  if (part === 0) {
    path.moveTo(rootX, y + 1.2);
    path.quadraticCurveTo(x + dir * len * 0.45, y - th * 0.24, tipX, tipY);
    path.quadraticCurveTo(x + dir * len * 0.97, y + th * 0.6, x + dir * len * 0.55, y + th * 0.78);
    path.quadraticCurveTo(x + dir * len * 0.12, y + th * 0.92, x - dir * rw * 0.2, y + th * 0.6);
    path.closePath();
  } else if (part === 1) {
    path.moveTo(rootX, y + 1);
    path.quadraticCurveTo(x + dir * len * 0.45, y - th * 0.24, tipX, tipY);
    path.quadraticCurveTo(x + dir * len * 0.5, y + th * 0.14, rootX, y + th * 0.34);
    path.closePath();
  } else if (part === 2) {
    var d = c.damage > 1 ? 1 : c.damage < 0 ? 0 : c.damage;
    var n = d > 0.85 ? 3 : d > 0.5 ? 2 : d > 0.25 ? 1 : 0;
    for (var i = 0; i < n; i++) {
      var u = 0.22 + i * 0.3;
      var cx0 = x + dir * len * u, cy0 = y + 0.5;
      var cx1 = cx0 - dir * 2.2, cy1 = y + th * (0.55 + 0.35 * u);
      path.moveTo(cx0, cy0);
      path.quadraticCurveTo(cx0 - dir * 0.6, (cy0 + cy1) * 0.5, cx1, cy1);
    }
  } else if (part === 3) {
    path.moveTo(tipX, tipY);
    path.quadraticCurveTo(x + dir * len * 0.97, y + th * 0.6, x + dir * len * 0.55, y + th * 0.78);
    path.quadraticCurveTo(x + dir * len * 0.12, y + th * 0.92, x - dir * rw * 0.2, y + th * 0.6);
    path.lineTo(x - dir * rw * 0.2, y + th * 0.36);
    path.quadraticCurveTo(x + dir * len * 0.12, y + th * 0.62, x + dir * len * 0.55, y + th * 0.5);
    path.quadraticCurveTo(x + dir * len * 0.86, y + th * 0.38, tipX, tipY);
    path.closePath();
  }
  return path;
}
/* 在途块体：c.blocks[k]（r>0 且未落地）的一块不规则雪块。half＝0 整块、1 只取局部下半（背光面）。
 * 顶点半径按固定表起伏（1.15±0.25，横向再压扁 1.25 倍），随块体自转 rot 转。 */
var RAX_CORNICE_BLOCK_K = [1.0, 0.82, 1.08, 0.9, 1.05, 0.86, 0.96];
function raxSnowCorniceBlockPath(path, c, part) {
  var b = c && c.blocks ? c.blocks[part >> 1] : null;
  if (!b || !(b.r > 0) || b.landed || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return path;
  var half = part & 1, r = b.r * 1.25, rot = Number.isFinite(b.rot) ? b.rot : 0;
  var cs = Math.cos(rot), sn = Math.sin(rot), n = 7, first = true;
  for (var i = 0; i < n; i++) {
    var ang = i * 6.283185307179586 / n + 0.3;
    var sy = Math.sin(ang);
    if (half && sy < -0.12) continue;                    /* 背光半面：只留局部 y≥0（朝下）的顶点 */
    var rad = r * RAX_CORNICE_BLOCK_K[i];
    var lx = Math.cos(ang) * rad * 1.25, ly = sy * rad;
    var px = b.x + lx * cs - ly * sn, py = b.y + lx * sn + ly * cs;
    if (first) { path.moveTo(px, py); first = false; } else path.lineTo(px, py);
  }
  if (!first) path.closePath();
  return path;
}
function raxSnowCorniceFlying(c) {
  if (!c || !c.blocks || !(c.state === "falling" || c.state === "breaking")) return 0;
  var n = 0;
  for (var k = 0; k < 5; k++) if (c.blocks[k] && c.blocks[k].r > 0 && !c.blocks[k].landed) n++;
  return n;
}
/* 配色取 39 的 RAX_SNOW_PILE_PALETTES（本分片在 39 之前求值，运行期惰性取并缓存）。 */
var RAX_CORNICE_COLORS = {};
function raxSnowCorniceColors(light) {
  var key = light ? "light" : "dark";
  if (RAX_CORNICE_COLORS[key]) return RAX_CORNICE_COLORS[key];
  var pal = typeof RAX_SNOW_PILE_PALETTES === "object" && RAX_SNOW_PILE_PALETTES && RAX_SNOW_PILE_PALETTES[key] ?
    RAX_SNOW_PILE_PALETTES[key] :
    (light ? { top: [0.976, 0.984, 0.996], mid: [0.878, 0.918, 0.957], bot: [0.663, 0.741, 0.831], contact: [0.400, 0.502, 0.635] }
           : { top: [0.961, 0.973, 0.988], mid: [0.847, 0.890, 0.937], bot: [0.631, 0.718, 0.812], contact: [0.435, 0.525, 0.647] });
  function chan(v) { return Math.round(255 * Math.max(0, Math.min(1, v))); }
  function hex(c) { return (chan(c[0]) << 16) | (chan(c[1]) << 8) | chan(c[2]); }
  function css(v) { return "#" + v.toString(16); }
  function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
  var body = hex(pal.top), shine = hex(mix(pal.top, [1, 1, 1], 0.7)), under = hex(mix(pal.mid, pal.contact, 0.5));
  var out = { body: body, bodyCss: css(body), bodyAlpha: 0.97,
    top: shine, topCss: css(shine), topAlpha: 0.5,
    shadow: under, shadowCss: css(under), shadowAlpha: light ? 0.5 : 0.55,
    crack: hex(pal.contact), crackCss: css(hex(pal.contact)), crackAlpha: light ? 0.52 : 0.45 };
  RAX_CORNICE_COLORS[key] = out;
  return out;
}
/* GPU 后端：本函数自己负责 clear；空列表 clear 后返回 false、不落命令。 */
function raxSnowCorniceDraw(gfx, list, opts) {
  if (!gfx || typeof gfx.clear !== "function") return false;
  gfx.clear();
  if (!list || !list.length) return false;
  var light = !!(opts && (opts.light || opts.appearance === "light"));
  var c = raxSnowCorniceColors(light);
  for (var i = 0; i < list.length; i++) {
    var e = list[i];
    if (!e) continue;
    var fade = Math.max(0, Math.min(1, e.fade === undefined ? 1 : e.fade));
    if (fade <= 0.02) continue;
    if (raxSnowCorniceFlying(e)) { raxSnowCorniceDrawBlocks(e, c, fade, gfx,
      function (part, color, alpha) { raxSnowCornicePath(gfx, e, part); gfx.fill({ color: color, alpha: alpha }); });
      continue; }
    raxSnowCornicePath(gfx, e, 0);
    gfx.fill({ color: c.body, alpha: c.bodyAlpha * fade });
    raxSnowCornicePath(gfx, e, 3);
    gfx.fill({ color: c.shadow, alpha: c.shadowAlpha * fade });
    raxSnowCornicePath(gfx, e, 1);
    gfx.fill({ color: c.top, alpha: c.topAlpha * fade });
    if (e.damage > 0.25 && fade > 0.6) {
      raxSnowCornicePath(gfx, e, 2);
      gfx.stroke({ color: c.crack, alpha: c.crackAlpha, width: 1 });
    }
  }
  return true;
}
/* 在途块体（两后端同一份几何、同一组数值）：整块檐体色、局部下半面阴影色。 */
function raxSnowCorniceDrawBlocks(e, c, fade, path, paint) {
  var n = raxSnowCorniceFlying(e);
  for (var k = 0; k < 5 && n > 0; k++) {
    var b = e.blocks[k];
    if (!b || !(b.r > 0) || b.landed) continue;
    n--;
    paint(4 + 2 * k, c.body, c.bodyAlpha * fade);
    paint(5 + 2 * k, c.shadow, c.shadowAlpha * 0.7 * fade);
  }
}
/* Canvas2D 回退：同一份几何、同一组数值。 */
function raxSnowCorniceDrawCanvas(ctx, list, opts) {
  if (!ctx || typeof ctx.beginPath !== "function") return false;
  if (!list || !list.length) return false;
  var light = !!(opts && opts.light);
  var c = raxSnowCorniceColors(light);
  for (var i = 0; i < list.length; i++) {
    var e = list[i];
    if (!e) continue;
    var fade = Math.max(0, Math.min(1, e.fade === undefined ? 1 : e.fade));
    if (fade <= 0.02) continue;
    if (raxSnowCorniceFlying(e)) { raxSnowCorniceDrawBlocks(e, c, fade, ctx,
      function (part, color, alpha) { ctx.beginPath(); raxSnowCornicePath(ctx, e, part); ctx.globalAlpha = alpha; ctx.fillStyle = part & 1 ? c.shadowCss : c.bodyCss; ctx.fill(); });
      continue; }
    ctx.globalAlpha = c.bodyAlpha * fade;
    ctx.fillStyle = c.bodyCss;
    ctx.beginPath();
    raxSnowCornicePath(ctx, e, 0);
    ctx.fill();
    ctx.globalAlpha = c.shadowAlpha * fade;
    ctx.fillStyle = c.shadowCss;
    ctx.beginPath();
    raxSnowCornicePath(ctx, e, 3);
    ctx.fill();
    ctx.globalAlpha = c.topAlpha * fade;
    ctx.fillStyle = c.topCss;
    ctx.beginPath();
    raxSnowCornicePath(ctx, e, 1);
    ctx.fill();
    if (e.damage > 0.25 && fade > 0.6) {
      ctx.globalAlpha = c.crackAlpha;
      ctx.strokeStyle = c.crackCss;
      ctx.lineWidth = 1;
      ctx.beginPath();
      raxSnowCornicePath(ctx, e, 2);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  return true;
}
