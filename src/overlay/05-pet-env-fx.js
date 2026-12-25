/* ---------------------------------------------------------------------------
 * ZCode Pet 4.0 Beta · 环境 Canvas 渲染器（D4 04-weather-environment（PC4 Beta 工作包文档，未入库）「环境渲染器」）
 * 进程级分片，顶层零副作用（只 var/function 声明）；由持有方（05-pet-env-ui / mascot 接线）
 * 创建并驱动：pc4CreateEnvFx(opts) → {mount, update, dispose, status}。
 *
 * 硬预算（冻结值，读 ZU_PC4_ENV_BUDGET，缺席时内置同值兜底）：同窗口至多 1 层（模块级槽位
 * 登记，第二实例 mount 拒绝 layer-busy）；帧率空闲 ≤30fps / 工作 ≤15fps（rAF 自调度节流，
 * 绝不用 setInterval）；粒子 local ≤24 / window ≤64，工作档 ≤1/3；DPR ≤2、backing pixels
 * ≤2M；reduced-motion 恒静态（只画静态帧，永不恢复动态）；document.hidden/失焦（注入的
 * hidden 探针或 update 传入 hidden）立即停拍——rAF 停车不空转，恢复由下一次 update/resize
 * 拉起；scope=off、无有效快照立即清层停车。连续长帧（>50ms × 3）自动降静态，稳定 30s 迟滞
 * 恢复（防振荡）。降级/恒静态的一切补帧（update/onResize/mount/tick 在途兜底）走静态路径
 * （dt=0 不推进粒子、不计长帧）；update 的 changed 逐键值比较（键存在≠变化），longStreak
 * 只随真实动态帧清零（F-P2 三闸，tests/overlay-pet-env-fx.test.cjs 锁定）。
 *
 * 安全边界：canvas 由注入的 canvasFactory 创建（生产 document.createElement("canvas")），样式
 * position:absolute 铺满宿主容器、pointer-events:none、aria-hidden，不设 zIndex、不改窗口
 * bounds/z-order/焦点；每帧不读布局——几何缓存，单 ResizeObserver（contentRect）+挂载时一次
 * 量测，dispose 全清 rAF/observer/canvas/槽位。dayNight 是与天气独立的维度（本地墙钟摆件），
 * scope=off 只禁天气层不禁合法昼夜。七类视觉按 D4 表：雨线/雪花/局部闪电图标（不闪全屏）/
 * 斜雨/霜雾边缘晶粒/半透明局部雾/暖色细热浪/风线叶片。
 *
 * 不读宿主 DOM 之外的任何东西；不联网；不写配置。opts 注入 {canvasFactory, now, raf, caf,
 * resizeObserver, hidden, dpr, rng}——测试全打桩；生产缺省取全局实现。
 *
 * 绘制观感（PC4 Beta 预览轮播批）：七类视觉为雨双层圆帽线+落地溅弧/雪远近层+近层六角星芒/
 * 闪电伪随机窗闪（分叉+局部光晕，不闪全屏）/四边霜环+菱形晶粒/三条渐隐雾带（动态帧极慢漂）/
 * 下半区细波纹+上升小气泡/弧形流线+自转小叶；太阳=微光晕+八向光芒，月亮=月牙+双星。
 * 绘制与粒子构建抽成分片级共享函数（pc4EnvFx*），设置面板预览轮播（05-pet-env-ui）与正式层
 * 同一套代码；预览自管 rAF、不占 PC4_ENV_FX_SLOT 槽位。
 *
 * D+2 扩展（合同 §1，全部向后兼容）：①o.own 独立实例——不查不占 PC4_ENV_FX_SLOT，dispose
 * 不清槽位；o.canvas 自带画布——mount 不创建/不挂 RO/不量测，几何经新公开方法
 * setCanvasSize(w,h,d) 下发（语义同 applyGeometry：同值零写零重建零重画、变值补帧）；
 * o.classify 类目判定覆盖（缺省=全局 zuPetEnvFxCategory）。②update({demoCat}) 演示类目键——
 * own 实例非 null 时直取类目并跳过 view/classify/资格门，null 回正常语义，值比较进 changed；
 * 生产实例按值存储但 classify 路径优先。③setRegion({regions}) 多区域模式——确定性规整
 * （floor/丢非法/排序/去重/截取前 regionMax）、并集盒几何、每区域专属粒子与溅落池、逐区域
 * clip+平移绘制、F02 三分类多区域版；单元素数组等价单区域路径，单区域行为零变化。
 * ④G04 生产侧 frost 停车——霜为静态内容零运动，schedule 不进循环并撤销在途帧，稳态 rAF=0。
 * ------------------------------------------------------------------------- */

/* 单层槽位：每个 overlay 注入（=每个窗口）至多一个挂活的环境层。 */
var PC4_ENV_FX_SLOT = { holder: null };

/* 预算兜底（正常拼接时读 05-pet-env-core 的 ZU_PC4_ENV_BUDGET，两处值必须一致）。
 * regionMax 为 D+2 新增（多区域上限，只收紧不放宽，既有键零变更）。 */
var PC4_ENV_FX_BUDGET_FALLBACK = {
  fpsIdle: 30, fpsWork: 15,
  particlesLocal: 24, particlesWindow: 64, workScale: 1 / 3,
  dprMax: 2, backingPixelsMax: 2000000,
  longFrameMs: 50, longFrameStreak: 3, staticRecoverMs: 30000,
  regionMax: 4
};

/* demoCat 合法类目集（与 zuPetEnvFxCategory 七类输出一致；表外值按 null 处理回正常语义）。 */
var PC4_ENV_FX_DEMO_CATS = { rain: 1, snow: 1, wind: 1, frost: 1, fog: 1, heat: 1, thunder: 1 };

/* 场景调色板解析：色值只登记在 00-ui-a ZU_TOKENS.scene（纯常量族，非宿主变量映射）；本分片
 * 零散落色值（UI 一致性棘轮），注册表缺席（隔离测试沙箱）回空串=画布沿用默认。 */
function pc4EnvSceneCol(name) {
  try {
    if (typeof ZU_TOKENS !== "undefined" && ZU_TOKENS && ZU_TOKENS.scene) {
      var v = ZU_TOKENS.scene[name];
      if (typeof v === "string") return v;
    }
  } catch (eT) { }
  return "";
}

/* ---------- 共享绘制核心（正式层与设置面板预览同一套代码；PC4 Beta 预览轮播） ----------
 * 粒子数规则、推进语义（dt=0 静态帧只画不推进）与正式层完全一致；预览不占 PC4_ENV_FX_SLOT，
 * 只消费本组函数。所有色值经 pc4EnvSceneCol（ZU_TOKENS.scene），分片零散落色值。
 * 周期性内容（雾带漂移/雷闪/热浪气泡）只在 dt>0 的动态帧生效：静态帧不闪不漂不升（雷在静态帧无指示，本批声明的语义）。 */

/* 各类粒子数（与 pc4EnvFxBuildParticles 构建规则一一对应；fog 恒 0）。 */
function pc4EnvFxExpectedCount(cat, want) {
  if (!cat) return 0;
  if (cat === "thunder") return Math.max(1, Math.floor(want / 2));
  if (cat === "heat") return Math.min(want, 8);
  if (cat === "frost") return Math.min(want, 16);
  if (cat === "fog") return 0;   // 雾带按几何直接画（PE-006：期望值=实际值，等值守卫不再每拍重建）
  return want;   // rain/snow/wind
}

/* 粒子构建：字段随观感扩展（near=雨近批、splash=雨溅落计时、big=雪近层星芒、phase=风叶旋转），
 * 数量规则与拆分前逐字节一致（tests/overlay-pet-env-fx.test.cjs 粒子预算锁定）。 */
function pc4EnvFxBuildParticles(cat, w, h, n, rng) {
  var out = [];
  if (!cat || w <= 0 || h <= 0 || !(n > 0)) return out;
  var i, edge, m;
  if (cat === "rain" || cat === "thunder") {
    var count = cat === "thunder" ? Math.max(1, Math.floor(n / 2)) : n;
    for (i = 0; i < count; i++) {
      out.push({
        x: rng() * w, y: rng() * h,
        vy: 90 + rng() * 120, vx: 18 + rng() * 14,
        len: 7 + rng() * 9, seed: rng(),
        near: rng() < 0.45
      });
    }
  } else if (cat === "snow") {
    for (i = 0; i < n; i++) {
      var sr = 1 + rng() * 1.7;
      out.push({
        x: rng() * w, y: rng() * h,
        vy: 14 + rng() * 18, sway: 6 + rng() * 10, phase: rng() * 6.28,
        r: sr, seed: rng(), big: sr > 1.9
      });
    }
  } else if (cat === "wind") {
    for (i = 0; i < n; i++) {
      out.push({
        x: rng() * w, y: rng() * h,
        vx: 60 + rng() * 60, len: 10 + rng() * 14, leaf: rng() < 0.3,
        phase: rng() * 6.28, seed: rng()
      });
    }
  } else if (cat === "heat") {
    for (i = 0; i < Math.min(n, 8); i++) {
      out.push({
        x: w * (0.15 + 0.7 * rng()), base: h * (0.55 + 0.35 * rng()),
        amp: 2 + rng() * 2, phase: rng() * 6.28, seed: rng(), rise: rng() * 30
      });
    }
  } else if (cat === "frost") {
    /* 霜雾边缘晶粒：贴边静态小晶粒，区别于普通雪（不下落） */
    for (i = 0; i < Math.min(n, 16); i++) {
      edge = rng();
      m = 14;
      var fx2 = edge < 0.5 ? (rng() < 0.5 ? m : w - m) : rng() * w;
      var fy2 = edge < 0.5 ? rng() * h : (rng() < 0.5 ? m : h - m);
      out.push({ x: fx2, y: fy2, r: 1 + rng() * 1.6, seed: rng() });
    }
  }
  return out;
}

/* ---------- P3 视觉层（Pixel Habitat 冻结合同：design/visual-contract.json + specs/03）----------
 * 构图对齐 scene-lab 原型：云层/近远层/地面装饰/柔边，全部经 pc4EnvSceneCol（ZU_TOKENS.scene）取色。
 * 替身 ctx 兼容：createRadialGradient/ellipse/translate/rotate/scale 缺席时逐级回退（既有合同）。
 * 周期内容（雾漂/热纹/涟漪/闪）只在 dt>0 动态帧生效；静态帧画冻结相位（雷静态不闪）。 */

/* 软光晕：优先径向渐变；替身回退三层同心圆（dayNight 同款套路）。 */
function pc4EnvFxSoftGlow(ctx, x, y, r, col, alpha) {
  if (typeof ctx.createRadialGradient === "function") {
    try {
      var g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, col);
      g.addColorStop(1, col.length === 7 && col.charAt(0) === "#" ? col + "00" : col);   // 渐隐到透明（替 col 常量即 8 位 hex 时原样）
      ctx.save();
      ctx.globalAlpha = (alpha || 0.2) * 0.5;
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
      ctx.restore();
      return;
    } catch (eG) { /* 落回同心圆 */ }
  }
  var rings = [[1, 0.05], [0.62, 0.09], [0.3, 0.14]];
  for (var i = 0; i < 3; i++) {
    ctx.save();
    ctx.globalAlpha = (alpha || 0.2) * (rings[i][1] / 0.14) * 0.5;
    ctx.fillStyle = col;
    ctx.beginPath();
    if (typeof ctx.ellipse === "function") ctx.ellipse(x, y, r * rings[i][0], r * rings[i][0], 0, 0, 6.2832);
    else ctx.arc(x, y, r * rings[i][0], 0, 6.2832);
    ctx.fill();
    ctx.restore();
  }
}

/* 三轴晶片（雪近层/霜晶纹共用）。 */
function pc4EnvFxCrystal(ctx, x, y, r, col, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = col;
  ctx.lineWidth = 0.8;
  ctx.lineCap = "round";
  for (var k = 0; k < 3; k++) {
    var ang = k * 1.0472, dx = Math.cos(ang) * r, dy = Math.sin(ang) * r;
    ctx.beginPath();
    ctx.moveTo(x - dx, y - dy);
    ctx.lineTo(x + dx, y + dy);
    ctx.stroke();
  }
  ctx.restore();
}

/* 折线（风流线/热纹共用；替身 ctx 无 lineJoin 只影响观感不拦截）。 */
function pc4EnvFxPoly(ctx, pts, col, width, alpha) {
  ctx.save();
  ctx.strokeStyle = col;
  ctx.globalAlpha = alpha;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();
  ctx.restore();
}

/* 云簇（雨/雷/雪共用；storm=冷云）。 */
function pc4EnvFxCloud(ctx, x, y, w, alpha, storm) {
  var col = pc4EnvSceneCol(storm ? "env-cloud-storm" : "env-cloud");
  if (!col) return;
  var puffs = [[-0.22, 0, 0.26, 6], [0, -3, 0.29, 8], [0.24, 1, 0.25, 6], [0, 3, 0.47, 4]];
  for (var i = 0; i < puffs.length; i++) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = col;
    ctx.beginPath();
    var px = x + w * puffs[i][0], py = y + puffs[i][1], prx = w * puffs[i][2], pry = puffs[i][3];
    if (typeof ctx.ellipse === "function") ctx.ellipse(px, py, prx, pry, 0, 0, 6.2832);
    else ctx.arc(px, py, Math.min(prx, pry), 0, 6.2832);
    ctx.fill();
    ctx.restore();
  }
}

/* 共享四时相判定（生产 dnPhaseNow 与设置预览 prevPhase 同一函数；D+ §8.4）。 */
function pc4EnvDnPhaseOf(nowMs) {
  var hr = 12;
  try { hr = new Date(nowMs).getHours(); } catch (e) { /* 钟不可得按正午 */ }
  if (hr >= 6 && hr < 9) return "dawn";
  if (hr >= 9 && hr < 17) return "day";
  if (hr >= 17 && hr < 19) return "dusk";
  return "night";
}

/* 昼夜摆件（右上角）：四时相（06–09 晨 / 09–17 日 / 17–19 暮 / 19–06 夜，本地墙钟，仅装饰）。
 * 晨/暮太阳暖色变体；夜=月牙+四星。纯静态装饰（不闪不转），静态帧与动态帧同形。 */
function pc4EnvFxDrawDayNight(ctx, w, h, phase) {
  if (!ctx || w <= 0 || h <= 0) return;
  var cx = w - 21, cy = Math.min(22, h * 0.5), r = 8;
  var i, ang;
  ctx.save();
  if (phase === "night") {
    var mcol = pc4EnvSceneCol("env-moon");
    if (!mcol) { ctx.restore(); return; }
    pc4EnvFxSoftGlow(ctx, cx, cy, 26, mcol, 0.18);
    /* 月牙：外弧+偏移内弧反向闭合（fill 隐式闭合，替身 ctx 无 closePath 也可画） */
    ctx.globalAlpha = 0.94;
    ctx.fillStyle = mcol;
    ctx.beginPath();
    ctx.arc(cx, cy, r, -1.05, 1.05, false);
    ctx.arc(cx - 4.5, cy, r * 0.86, 0.92, -0.92, true);
    ctx.fill();
    var scol = pc4EnvSceneCol("env-star");
    if (scol) {
      ctx.globalAlpha = 0.65;
      ctx.fillStyle = scol;
      for (i = 0; i < 4; i++) {
        var sx = w - 45 - i * 10, sy = 9 + (i * 7) % 15;
        ctx.fillRect(sx, sy, 1.5, 1.5);
      }
    }
  } else {
    var col = pc4EnvSceneCol(phase === "dusk" ? "env-sun-dusk" : phase === "dawn" ? "env-sun-dawn" : "env-sun");
    if (!col) { ctx.restore(); return; }
    pc4EnvFxSoftGlow(ctx, cx, cy, 24, col, 0.2);
    ctx.globalAlpha = 0.96;
    ctx.fillStyle = col;
    ctx.beginPath();
    if (typeof ctx.ellipse === "function") ctx.ellipse(cx, cy, 6.5, 6.5, 0, 0, 6.2832);
    else ctx.arc(cx, cy, 6.5, 0, 6.2832);
    ctx.fill();
    ctx.globalAlpha = 0.75;
    ctx.strokeStyle = col;
    ctx.lineWidth = 1;
    ctx.lineCap = "round";
    ctx.beginPath();
    for (i = 0; i < 8; i++) {
      ang = i * 0.7854;
      ctx.moveTo(cx + 9 * Math.cos(ang), cy + 9 * Math.sin(ang));
      ctx.lineTo(cx + 12 * Math.cos(ang), cy + 12 * Math.sin(ang));
    }
    ctx.stroke();
  }
  ctx.restore();
}

/* 溅落/涟漪环（PE-007 事件池的 D 观感）：落地椭圆环扩散渐隐（q: 0→1 生命周期归一）。 */
function pc4EnvFxSplashRing(ctx, x, groundY, q, col) {
  ctx.save();
  ctx.globalAlpha = 0.54 * (1 - q);
  ctx.strokeStyle = col;
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (typeof ctx.ellipse === "function") ctx.ellipse(x, groundY, 2 + q * 6, 1 + q, 0, 0, 6.2832);
  else ctx.arc(x, groundY, 2 + q * 3, 0, 6.2832);
  ctx.stroke();
  ctx.restore();
}

/* 雨溅落事件池步进（PE-007）：dt>0 递减寿命，静态帧冻结不推进。 */
function pc4EnvFxStepSplashes(splashes, dt) {
  var n = 0;
  for (var i = splashes.length - 1; i >= 0; i--) {
    var sp = splashes[i];
    if (dt > 0) {
      sp.t -= dt;
      if (!(sp.t > 0)) { splashes.splice(i, 1); continue; }
    }
    n++;
  }
  return n;
}

/* 七类天气观感（dt>0 推进粒子与周期内容；dt=0 静态帧只画冻结相位：不闪、不漂、不升）。
 * groundY：地面线（演员脚线；区域模式 112 高时 = h-8）。 */
function pc4EnvFxDrawCategory(ctx, w, h, cat, particles, dt, tMs, splashes) {
  if (!ctx || !cat || w <= 0 || h <= 0) return;
  var i, p, col;
  var groundY = h - Math.max(8, Math.round(h * 0.07));
  var span = Math.min(w - 8, 216);
  var left = Math.max(4, (w - span) / 2);
  var mod = function (x, n2) { return ((x % n2) + n2) % n2; };
  if (cat === "rain" || cat === "thunder") {
    /* 雨/雷：低亮云层 + 近/远两批雨线（不同宽长透明度）+ 落地溅环/涟漪；
     * 雷=疏雨淡线+冷云+局部枝闪（非周期独立事件，静态/reduced 不闪，不闪全屏）。 */
    var storm = cat === "thunder";
    /* F14：先老化既有溅落事件——本帧新生事件自下帧起算寿命（大 dt 帧不再秒杀刚落地的溅落） */
    if (splashes && splashes.length) pc4EnvFxStepSplashes(splashes, dt);
    pc4EnvFxCloud(ctx, left + span * 0.26, 21, span * 0.39, storm ? 0.64 : 0.35, storm);
    pc4EnvFxCloud(ctx, left + span * 0.65, 16, span * 0.32, 0.28, storm);
    var rcol = pc4EnvSceneCol("env-rain");
    var scol = pc4EnvSceneCol("env-splash");
    ctx.lineCap = "round";
    for (i = 0; i < particles.length; i++) {
      p = particles[i];
      var prevX = p.x, prevY = p.y;
      if (dt > 0) {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
      }
      /* F14：落地横越在 wrap 前判定，落点取帧内运动区间（前后坐标）与地面线的线性插值——
       * 旧实现 push 的 x 是 wrap 后重生位置，溅落会出现在下一滴重生点。 */
      var crossed = false, landX = 0;
      if (dt > 0 && p.near && prevY <= groundY && p.y > groundY) {
        var ft = (groundY - prevY) / (p.y - prevY);
        landX = prevX + (p.x - prevX) * ft;
        crossed = true;
      }
      if (p.y > h + 12) { p.y = -12; p.x = p.seed * w; }
      if (p.x > w + 12) p.x = -12;
      ctx.globalAlpha = (storm ? 0.5 : 1) * (p.near ? 0.69 : 0.32);
      ctx.strokeStyle = rcol;
      ctx.lineWidth = p.near ? 1.35 : 0.7;
      var ln = p.near ? 10 + p.seed * 6 : 5 + p.seed * 5;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - p.vx * 0.06 * (p.near ? 1.1 : 0.75), p.y - ln * (p.near ? 1.2 : 0.8));
      ctx.stroke();
      if (crossed && splashes && splashes.length >= 16) splashes.shift();
      if (crossed && splashes) splashes.push({ x: landX, y: groundY, t: 0.3 });
    }
    if (splashes && splashes.length) {
      for (i = 0; i < splashes.length; i++) {
        var sp = splashes[i];
        if (sp.x > left - 8 && sp.x < left + span + 8) {
          var gy = typeof sp.y === "number" ? sp.y : groundY;   // 落点 y 随事件存档（旧池条目回退地面线）
          pc4EnvFxSplashRing(ctx, sp.x, gy, 1 - sp.t / 0.3, scol || rcol);
        }
      }
    }
    if (cat === "rain") {
      /* 地面周期涟漪（≤3 道循环扩散；静态冻结相位） */
      if (scol) {
        var nr = Math.min(3, Math.floor(particles.length / 4));
        for (i = 0; i < nr; i++) {
          var xx = left + span * (0.18 + i * 0.31);
          var q = dt > 0 ? mod(tMs * 0.0009 + i * 0.28, 1) : 0.35;
          ctx.save();
          ctx.globalAlpha = 0.31 * (1 - q);
          ctx.strokeStyle = scol;
          ctx.lineWidth = 1;
          ctx.beginPath();
          if (typeof ctx.ellipse === "function") ctx.ellipse(xx, groundY + 2, 3 + q * 8, 1 + q * 2, 0, 0, 6.2832);
          else ctx.arc(xx, groundY + 2, 3 + q * 4, 0, 6.2832);
          ctx.stroke();
          ctx.restore();
        }
      }
    } else if (dt > 0 && tMs >= 0 && splashes && splashes.__strikeUntil > tMs) {
      /* 非周期枝闪（实例排期；不闪全屏；局部光晕+主枝+侧枝） */
      var bx = left + span * 0.70, by = h * 0.2;
      pc4EnvFxSoftGlow(ctx, bx, by + 18, 24, pc4EnvSceneCol("env-bolt-core") || pc4EnvSceneCol("env-bolt"), 0.21);
      var bcol = pc4EnvSceneCol("env-bolt-core") || pc4EnvSceneCol("env-bolt");
      var brcol = pc4EnvSceneCol("env-bolt-branch") || bcol;
      pc4EnvFxPoly(ctx, [[bx - 5, by], [bx + 4, by + 13], [bx - 1, by + 14], [bx + 7, by + 28], [bx + 3, by + 37]], bcol, 1.6, 0.95);
      pc4EnvFxPoly(ctx, [[bx + 1, by + 13], [bx + 13, by + 18], [bx + 17, by + 26]], brcol, 0.8, 0.8);
    }
  } else if (cat === "snow") {
    /* 雪：云层 + 近层晶片/远层小点（sway 摇摆）+ 地面装饰雪粒（静态点缀，不虚构积雪） */
    pc4EnvFxCloud(ctx, left + span * 0.43, 19, span * 0.55, 0.23, false);
    col = pc4EnvSceneCol("env-snow");
    var crystalCol = pc4EnvSceneCol("env-snow-crystal") || col;
    for (i = 0; i < particles.length; i++) {
      p = particles[i];
      if (dt > 0) {
        p.phase += dt * 1.2;
        p.y += p.vy * dt;
        p.x += Math.sin(p.phase) * p.sway * dt;
      }
      if (p.y > h + 4) { p.y = -4; p.x = p.seed * w; }
      if (p.big) pc4EnvFxCrystal(ctx, p.x, p.y, 2.8, crystalCol, 0.85);
      else {
        ctx.save();
        ctx.globalAlpha = 0.5;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 0.8 + (p.r - 1) * 0.47, 0, 6.2832);
        ctx.fill();
        ctx.restore();
      }
    }
    var gcol = pc4EnvSceneCol("env-snow-ground");
    if (gcol) {
      for (i = 0; i < 8; i++) {
        ctx.save();
        ctx.globalAlpha = 0.58;
        ctx.fillStyle = gcol;
        ctx.beginPath();
        if (typeof ctx.ellipse === "function") ctx.ellipse(left + span * (i + 0.5) / 8, groundY + 1, 2 + (i % 3), 0.9, 0, 0, 6.2832);
        else ctx.arc(left + span * (i + 0.5) / 8, groundY + 1, 2, 0, 6.2832);
        ctx.fill();
        ctx.restore();
      }
    }
  } else if (cat === "frost") {
    /* 霜：贴边晶纹（上边一行+地面一行）+ 地面亮线 + 左缘斜纹；无矩形框、不落雪、静态结霜 */
    col = pc4EnvSceneCol("env-frost");
    var fcol = pc4EnvSceneCol("env-frost-line") || col;
    var ecol = pc4EnvSceneCol("env-frost-edge") || col;
    for (i = 0; i < particles.length; i++) {
      p = particles[i];
      var topRow = i % 3 === 0;
      var fy = topRow ? h * 0.12 + (p.seed * h * 0.1) : groundY - 2 - ((p.seed * 97) % 1) * 4;
      pc4EnvFxCrystal(ctx, p.x, fy, 2 + ((p.seed * 61) % 1) * 3, col, 0.58 + ((p.seed * 23) % 1) * 0.25);
    }
    pc4EnvFxPoly(ctx, [[left, groundY], [left + span, groundY]], fcol, 1.3, 0.48);
    for (i = 0; i < 5; i++) {
      pc4EnvFxPoly(ctx, [[left + i * 3, groundY - 11 - i], [left + 9 + i * 3, groundY - 3]], ecol, 0.65, 0.31);
    }
  } else if (cat === "fog") {
    /* 雾：2–3 层柔边半透明带（径向渐隐；替身回退三层同心椭圆），动态帧极慢漂移 */
    col = pc4EnvSceneCol("env-fog-band") || pc4EnvSceneCol("env-fog");
    for (i = 0; i < 3; i++) {
      var drift = dt > 0 ? Math.sin(tMs * 0.00008 + i * 2.1) * w * 0.03 : 0;
      var fx = left + span / 2 + (i - 1) * 6 + drift;
      var fy = h * (0.35 + 0.16 * i);
      var rx = span * 0.49, ry = Math.max(6, h * 0.13);
      var aBase = i === 2 ? 0.29 : 0.2;
      if (typeof ctx.createRadialGradient === "function") {
        try {
          ctx.save();
          ctx.translate(fx, fy);
          if (typeof ctx.scale === "function") ctx.scale(rx / ry, 1);
          var gg = ctx.createRadialGradient(0, 0, 0, 0, 0, ry);
          var colA = col.length === 7 && col.charAt(0) === "#" ? col + "cc" : col;
          var colB = col.length === 7 && col.charAt(0) === "#" ? col + "00" : col;
          gg.addColorStop(0, colA);
          gg.addColorStop(0.55, col.length === 7 && col.charAt(0) === "#" ? col + "55" : col);
          gg.addColorStop(1, colB);
          ctx.globalAlpha = aBase;
          ctx.fillStyle = gg;
          ctx.beginPath();
          ctx.arc(0, 0, ry, 0, 6.2832);
          ctx.fill();
          ctx.restore();
          continue;
        } catch (eF) { /* 落回同心椭圆 */ }
      }
      var ringsF = [[1, aBase * 0.35], [0.6, aBase * 0.6], [0.3, aBase]];
      for (var kF = 0; kF < 3; kF++) {
        ctx.save();
        ctx.globalAlpha = ringsF[kF][1];
        ctx.fillStyle = col;
        ctx.beginPath();
        if (typeof ctx.ellipse === "function") ctx.ellipse(fx, fy, rx * ringsF[kF][0], ry * ringsF[kF][0], 0, 0, 6.2832);
        else ctx.arc(fx, fy, ry * ringsF[kF][0], 0, 6.2832);
        ctx.fill();
        ctx.restore();
      }
    }
  } else if (cat === "heat") {
    /* 热：局部暖光 + 稀疏上行热纹（细波纹折线，升顶循环；静态冻结） */
    col = pc4EnvSceneCol("env-heat-glow") || pc4EnvSceneCol("env-heat");
    var wispCol = pc4EnvSceneCol("env-heat-wisp") || col;
    pc4EnvFxSoftGlow(ctx, w * 0.51, groundY - h * 0.16, Math.max(28, h * 0.55), col, 0.24);
    var wc = pc4EnvSceneCol("env-heat");
    for (i = 0; i < particles.length; i++) {
      p = particles[i];
      if (dt > 0) p.phase += dt * 2.4;
      var wy = groundY - mod((dt > 0 ? tMs * 0.008 : 0) + p.rise, Math.max(20, h * 0.42));
      var wob = Math.sin(p.phase) * 1.5;
      pc4EnvFxPoly(ctx, [[p.x, wy + 9], [p.x - 2, wy + 5], [p.x + 2 + wob * 0.4, wy], [p.x - 1 + wob, wy - 5]], wispCol, 0.85, 0.32 + ((p.seed * 41) % 1) * 0.16);
    }
  } else if (cat === "wind") {
    /* 风：远近方向一致的轻柔流线（四点折线）+ 少数自转装饰叶片（不表示真实风向） */
    var lcol = pc4EnvSceneCol("env-wind-line") || pc4EnvSceneCol("env-wind");
    var leafCol = pc4EnvSceneCol("env-leaf");
    ctx.lineCap = "round";
    for (i = 0; i < particles.length; i++) {
      p = particles[i];
      if (dt > 0) {
        p.x += p.vx * dt;
        p.phase += dt * 3;
      }
      if (p.x > w + 20) { p.x = -20; p.y = p.seed * h; }
      pc4EnvFxPoly(ctx, [[p.x - 12, p.y + 2], [p.x - 5, p.y], [p.x + 5, p.y], [p.x + 10, p.y - 2]], lcol, 0.8 + ((p.seed * 13) % 1) * 0.5, 0.3 + ((p.seed * 7) % 1) * 0.21);
      if (p.leaf && leafCol) {
        if (typeof ctx.translate === "function" && typeof ctx.rotate === "function") {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(Math.sin(p.phase) * 0.9);
          ctx.globalAlpha = 0.8;
          ctx.fillStyle = leafCol;
          ctx.beginPath();
          if (typeof ctx.ellipse === "function") ctx.ellipse(0, 0, 3.4, 1.5, 0, 0, 6.2832);
          else ctx.arc(0, 0, 2, 0, 6.2832);
          ctx.fill();
          ctx.restore();
        } else {   /* 替身 ctx 无变换：退化画圆点叶 */
          ctx.save();
          ctx.globalAlpha = 0.8;
          ctx.fillStyle = leafCol;
          ctx.beginPath();
          ctx.arc(p.x, p.y, 2, 0, 6.2832);
          ctx.fill();
          ctx.restore();
        }
      }
    }
  }
  ctx.globalAlpha = 1;
}

function pc4CreateEnvFx(opts) {
  var o = opts || {};
  var now = typeof o.now === "function" ? o.now : function () { return Date.now(); };
  /* D+ §10.1 单调钟：动画 dt/绘制期限/雷闪/溅落寿命/长帧检测与恢复迟滞一律走单调时间接缝
   * （墙钟回拨不得冻结/加速动画）；缺省 performance.now()，测试可注入 monotonicNow（缺省回退 now）。 */
  var monoNow = typeof o.monotonicNow === "function" ? o.monotonicNow
    : (typeof performance !== "undefined" && typeof performance.now === "function" ? function () { return performance.now(); } : now);
  var raf = typeof o.raf === "function" ? o.raf : function (cb) { return requestAnimationFrame(cb); };
  var caf = typeof o.caf === "function" ? o.caf : function (h) { cancelAnimationFrame(h); };
  var makeObserver = typeof o.resizeObserver === "function"
    ? o.resizeObserver
    : function (cb) { return new ResizeObserver(cb); };
  var canvasFactory = typeof o.canvasFactory === "function"
    ? o.canvasFactory
    : function () { return document.createElement("canvas"); };
  var hiddenProbe = typeof o.hidden === "function"
    ? o.hidden
    : function () { return typeof document !== "undefined" && document.hidden === true; };
  var dprProbe = typeof o.dpr === "function"
    ? o.dpr
    : function () { return typeof devicePixelRatio === "number" && isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1; };
  var rng = typeof o.rng === "function" ? o.rng : Math.random;
  var B = (typeof ZU_PC4_ENV_BUDGET === "object" && ZU_PC4_ENV_BUDGET) ? ZU_PC4_ENV_BUDGET : PC4_ENV_FX_BUDGET_FALLBACK;
  /* D+2 §1.1：类目判定覆盖（预览演示页注入固定类目）；缺省=全局 zuPetEnvFxCategory 现状不变。 */
  var classify = typeof o.classify === "function" ? o.classify
    : (typeof zuPetEnvFxCategory === "function" ? zuPetEnvFxCategory : null);
  var own = o.own === true;           // D+2 §1.1：独立实例——mount 不查不占槽位，dispose 不清槽位
  var extCanvas = o.canvas || null;   // D+2 §1.1：自带画布——不创建/不 appendChild/不建 RO/不量测
  var regionMax = typeof B.regionMax === "number" && B.regionMax >= 1 ? Math.floor(B.regionMax) : 4;   // D+2 §1.3
  var freshOf = typeof zuPetEnvIsFresh === "function" ? zuPetEnvIsFresh : function (v, n) {
    return !!(v && typeof v === "object" && typeof v.expiresAt === "number" && n < v.expiresAt && v.stale !== true);
  };

  var self = { id: "envfx" };
  var disposed = false;
  var mounted = false;
  var host = null;
  var canvas = null;
  var ctx = null;
  var observer = null;
  var rafHandle = null;
  var parkedForHidden = false;
  var needsStaticRepaint = false;
  var inactiveCleared = false;         // D+ §10.5：失效场景只清屏一次（同值 update 不再连续 clearRect）

  var geo = { w: 0, h: 0, dpr: 1 };
  var regionX = 0, regionY = 0;  // 区域模式原点（stage 本地 CSS px；自由停放舞台由持方按演员锚点下发）
  var regionMode = false;        // 区域模式：几何由 setRegion 权威下发，宿主 RO 不再覆盖（QA-修复：RO 竞态把整舞台 backing 塞回区域 CSS 盒 → 太阳等被非均匀拉伸）
  var zones = null;              // D+2 §1.3：多区域模式（≥2 规整矩形，{x,y,w,h,particles,splashes,builtKey}）；null=单区域/铺满
  var zoneUx = 0, zoneUy = 0;    // 多区域并集盒原点（stage 本地 CSS px；clip/平移用画布本地坐标=区域-并集原点）
  var state = {
    view: null,
    scope: "off",
    dayNight: false,
    busy: false,
    reduceMotion: false,
    hidden: false
  };
  var category = null;
  var demoCat = null;            // D+2 §1.2：演示类目（own 实例消费；生产实例按值存储但 classify 优先）
  var tier = "idle";
  var degraded = false;          // 连续长帧降级（30s 迟滞可恢复）
  var staticPermanent = false;   // reduced-motion：恒静态、永不恢复动态
  var degradedSince = 0;
  var longStreak = 0;
  var lastPaint = 0;
  var nextPaintAt = 0;           // PE-020：下一帧期限（漂移校正调度）
  var strikeNextAt = 0;          // PE-026：下一次雷闪时刻（非周期：4.35s~13s 随机间隔，dt 推进）
  var strikeUntil = 0;           // 当前闪窗结束时刻（0.5s）
  var lastDnBucket = "";         // 上帧昼夜时相（""=未画/关闭）：update 值比较的钟控分量
  var particles = [];
  var builtKey = null;          // 构建键 "类:数"（PE-005）：等数量换类不复用旧 schema；同类同键不重建
  var viewSig = "";             // 语义签名（PE-009）：快照按值域比较，不用对象引用等价
  var splashes = [];            // 雨溅落事件池（有界 ≤16，PE-007）

  /* 快照语义签名：只取渲染/资格相关值域（身份、纪元、类目来源、新鲜度来源）。
   * 缺对象回 ""；与引用比较解耦——同值新对象不重画，新值同对象必重画。 */
  function viewSigOf(v) {
    if (!v || typeof v !== "object") return "";
    return [v.placeId, v.placeEpoch, v.weatherCode, v.temperatureC, v.apparentC,
      v.windKph, v.humidityPercent, v.stale === true, v.expiresAt, v.fetchedAt].join("|");
  }

  /* ---------- 计划与资格 ---------- */

  function weatherEligible() {
    /* D+2 §1.2：demoCat 演示语义——own 实例非 null 时跳过 scope/view/classify 资格门。 */
    if (own && demoCat) return true;
    if (state.scope !== "local" && state.scope !== "window") return false;
    if (!state.view || !freshOf(state.view, now())) return false;
    return classify ? !!classify(state.view) : false;
  }

  function recomputePlan() {
    var wx = weatherEligible();
    /* D+2 §1.2：own+demoCat → 类目直取（跳过 view/classify）；否则 classify 正常路径（现状不变）。 */
    category = wx ? (own && demoCat ? demoCat : (classify ? classify(state.view) : null)) : null;
    tier = state.busy === true ? "work" : "idle";
    return wx || state.dayNight === true;
  }

  function particleBudgetFor(base) {
    if (tier === "work") base = Math.floor(base * B.workScale);
    return Math.max(0, Math.floor(base));
  }

  function particleBudget() {
    return particleBudgetFor(state.scope === "window" ? B.particlesWindow : B.particlesLocal);
  }

  /* 多区域每区域预算（D+2 §1.3/§1.4）：local 档同规则；合计上限=regionMax×此值。 */
  function zoneBudget() {
    return particleBudgetFor(B.particlesLocal);
  }

  /* 各类粒子数（共享核心同规则，供档位变化后的重建判定）。 */
  function expectedParticleCount(cat, want) {
    return pc4EnvFxExpectedCount(cat, want);
  }

  /* D+2 §1.3：多区域重建。force=原子提交全量重建；否则每区域 O(1) 守卫自幂等（与单区域
   * rebuildParticlesIfNeeded 同规则）。粒子/溅落池/builtKey 区域私有；雷闪窗全局单份，
   * 发生过重建时与单区域同规则重排首次闪。 */
  function rebuildZones(force) {
    var rebuilt = force === true;
    var bud = zoneBudget();
    for (var i = 0; i < zones.length; i++) {
      var z = zones[i];
      var want = pc4EnvFxExpectedCount(category, bud);
      var key = (category || "") + ":" + want;
      if (!force && z.particles.length === want && z.builtKey === key) continue;
      z.particles = pc4EnvFxBuildParticles(category, z.w, z.h, bud, rng);
      z.splashes = [];
      z.builtKey = key;
      rebuilt = true;
    }
    if (rebuilt && category === "thunder") {
      strikeUntil = 0;
      strikeNextAt = monoNow() + 2600 + rng() * 6000;   // 进雷首次闪：2.6s~8.6s 后
    }
  }

  function rebuildParticles() {
    if (zones) { rebuildZones(true); return; }   // 多区域：全量重建（重建权在 setRegionMulti 原子提交）
    builtKey = (category || "") + ":" + pc4EnvFxExpectedCount(category, particleBudget());
    particles = pc4EnvFxBuildParticles(category, geo.w, geo.h, particleBudget(), rng);
    splashes = [];   // 场景重建 = 旧溅落事件一并作废（落点属于旧几何）
    if (category === "thunder") {
      strikeUntil = 0;
      strikeNextAt = monoNow() + 2600 + rng() * 6000;   // 进雷首次闪：2.6s~8.6s 后
    }
  }

  function rebuildParticlesIfNeeded() {
    if (zones) {   // D+2 §1.3：多区域每区域守卫（类目/档位变化经此通道按新预算重建）
      if (geo.w > 0 && geo.h > 0) rebuildZones(false);
      return;
    }
    /* F15：零几何期望粒子数恒 0——资格/构建键/实际粒子数/几何四方一致；零面积不重建空数组、
     * 不重排雷闪（旧实现 expected 仍 24 → 每拍重建）。恢复有效面积由 applyGeometry 恰好初始化一次。 */
    if (!(geo.w > 0 && geo.h > 0)) {
      builtKey = (category || "") + ":0";
      if (particles.length > 0) { particles = []; splashes = []; }
      return;
    }
    var want = expectedParticleCount(category, particleBudget());
    var key = (category || "") + ":" + want;
    if (particles.length !== want || builtKey !== key) rebuildParticles();
  }

  /* ---------- 几何（缓存；只在挂载/resize 时读，帧内绝不读布局） ---------- */

  /* 生效 DPR（F12/setRegion/setCanvasSize 共用同一规则）：显式 d（D+2 自带画布接缝）优先，
   * 否则探针；钳 ≤dprMax；backing 预算二次收敛。 */
  function effectiveDprWith(w, h, dExplicit) {
    var d = typeof dExplicit === "number" && isFinite(dExplicit) && dExplicit > 0 ? dExplicit : dprProbe();
    if (!isFinite(d) || d <= 0) d = 1;
    d = Math.min(d, B.dprMax);
    if (w > 0 && h > 0 && w * h * d * d > B.backingPixelsMax) {
      d = Math.sqrt(B.backingPixelsMax / (w * h));   // 不设下限：极端大宿主仍保 ≤2M backing
    }
    return d;
  }

  function effectiveDprFor(w, h) {
    return effectiveDprWith(w, h, undefined);
  }

  function applyGeometry(w, h, dExplicit) {
    w = Math.max(0, Number(w) || 0);
    h = Math.max(0, Number(h) || 0);
    var d = effectiveDprWith(w, h, dExplicit);
    if (w === geo.w && h === geo.h && d === geo.dpr) return;   // 同值 resize：零 backing 写入、零重建（PE-010）
    if (!(w > 0 && h > 0)) {   // 零几何：不写 backing、不重建粒子；真实尺寸由下次 RO/update 拉起
      geo = { w: 0, h: 0, dpr: d };
      particles = [];
      splashes = [];
      return;
    }
    geo = { w: w, h: h, dpr: d };
    if (canvas) {
      canvas.width = Math.max(1, Math.floor(w * d));
      canvas.height = Math.max(1, Math.floor(h * d));
    }
    inactiveCleared = false;   // F15：backing 被重写（内容清空）——下一次失效场景允许清屏一次
    if (!zones) rebuildParticles();   // 多区域模式重建权在 setRegionMulti（原子提交恰一次）
  }

  function measureFromHost() {
    if (!host) return;
    try {
      var r = typeof host.getBoundingClientRect === "function" ? host.getBoundingClientRect() : null;
      if (r && r.width > 0 && r.height > 0) { applyGeometry(r.width, r.height); return; }
    } catch (e) { /* 受限环境：等 ResizeObserver 首拍 */ }
  }

  function onResize(entries) {
    if (disposed || !mounted) return;
    if (regionMode) return;   // 区域模式：几何权威在 setRegion（演员锚点每拍下发），宿主 RO 尺寸不覆盖
    var rect = null;
    if (entries && entries.length && entries[0] && entries[0].contentRect) rect = entries[0].contentRect;
    if (rect) applyGeometry(rect.width, rect.height);
    else measureFromHost();
    if (parkedForHidden || effectiveHidden()) return;
    if (!recomputePlan()) { if (!inactiveCleared) { clearLayer(); inactiveCleared = true; } return; }   // F15：同值回调不重复 clearRect
    /* F-P2①：降级/恒静态的 resize 补帧走静态路径（dt=0，不推进粒子） */
    var rn = monoNow();
    paint(rn, degraded || staticPermanent);
    nextPaintAt = rn + frameInterval();
    schedule();
  }

  /* ---------- 绘制 ---------- */

  /* 昼夜时相（06–09 晨 / 09–17 日 / 17–19 暮 / 19–06 夜；本地墙钟，仅装饰不冒充天文）。
   * drawDayNight 与 update 的值比较共用同一取值；钟不可得按正午。 */
  function dnPhaseNow() {
    return pc4EnvDnPhaseOf(now());
  }

  function drawDayNight() {
    if (!ctx || state.dayNight !== true || geo.w <= 0) return;
    var ph = dnPhaseNow();
    lastDnBucket = ph;
    pc4EnvFxDrawDayNight(ctx, geo.w, geo.h, ph);
  }

  function drawCategory(dt, tMs) {
    if (!ctx || !category) return;
    /* tMs 由 paint 传入（不在此调 now()：时间桩序列的消耗次数是测试合同的一部分） */
    pc4EnvFxDrawCategory(ctx, geo.w, geo.h, category, particles, dt, typeof tMs === "number" ? tMs : 0, splashes);
  }

  function paint(n, staticFrame) {
    if (disposed || !mounted || !canvas || !ctx) return;
    if (geo.w <= 0 || geo.h <= 0) return;   // 零几何：零可见面积零成本（不清旧 backing、不画、不测长帧）
    var t0 = n;
    if (ctx.setTransform) {
      try { ctx.setTransform(geo.dpr, 0, 0, geo.dpr, 0, 0); } catch (e) { /* 替身无变换也不拦 */ }
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);   // 多区域：整幅只清一次，逐区域 clip 后分绘（D+2 §1.3）
    /* F-P2④：静态帧 dt 恒 0——reduced-motion/降级的补帧不推进粒子（逐拍 update 不得把静态层动画化） */
    var dt = !staticFrame && lastPaint > 0 && n > lastPaint ? Math.min((n - lastPaint) / 1000, 0.5) : 0;
    if (dt > 0 && category === "thunder") {
      /* PE-026 非周期雷闪排期：只随动态帧推进；间隔 4.35s~13.05s 随机，闪窗 0.5s（多区域同窗单份） */
      if (n >= strikeNextAt) {
        strikeUntil = n + 500;
        strikeNextAt = n + 4350 + rng() * 8700;
      }
    }
    if (zones) paintZones(dt, n);
    else {
      if (splashes) splashes.__strikeUntil = strikeUntil;
      drawDayNight();
      drawCategory(dt, n);
    }
    inactiveCleared = false;   // 有真实画面后，下一次失效允许清屏一次
    lastPaint = n;
    /* 长帧测量只随真实动态帧（F-P2③）：静态帧不测量、不清零 longStreak；reduced-motion 的恒
     * 静态也不进此测量。清零只发生在本帧真实动态推进且帧耗健康时。 */
    if (!staticFrame && !staticPermanent) {
      var dur = monoNow() - t0;
      if (dur > B.longFrameMs) longStreak++;
      else longStreak = 0;
      if (longStreak >= B.longFrameStreak) {
        degraded = true;
        degradedSince = monoNow();   // F01：迟滞起点与恢复判定同用单调钟（墙钟回拨/前进不得冻结或提前恢复）
        longStreak = 0;
      }
    }
  }

  /* 多区域逐区域绘制（D+2 §1.3）：整幅已清一次；逐区域 save→beginPath+rect+clip（替身 ctx
   * 缺 clip/rect 时跳过裁剪）→平移到区域画布本地原点→drawDayNight（区域右上）+drawCategory
   * （区域 w/h+专属粒子/溅落）→restore。时相每帧取一次（与单区域钟桩消耗次数一致）。 */
  function paintZones(dt, n) {
    var ph = state.dayNight === true ? dnPhaseNow() : null;
    if (ph !== null) lastDnBucket = ph;
    var canClip = typeof ctx.clip === "function" && typeof ctx.beginPath === "function" && typeof ctx.rect === "function";
    var canShift = typeof ctx.translate === "function";
    for (var i = 0; i < zones.length; i++) {
      var z = zones[i];
      if (!(z.w > 0 && z.h > 0)) continue;
      ctx.save();
      if (canClip) {
        ctx.beginPath();
        ctx.rect(z.x - zoneUx, z.y - zoneUy, z.w, z.h);
        ctx.clip();
      }
      if (canShift) ctx.translate(z.x - zoneUx, z.y - zoneUy);
      if (ph !== null) pc4EnvFxDrawDayNight(ctx, z.w, z.h, ph);
      if (category) {
        if (z.splashes) z.splashes.__strikeUntil = strikeUntil;
        pc4EnvFxDrawCategory(ctx, z.w, z.h, category, z.particles, dt, typeof n === "number" ? n : 0, z.splashes);
      }
      ctx.restore();
    }
  }

  function clearLayer() {
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function effectiveHidden() {
    return state.hidden === true || hiddenProbe();
  }

  /* ---------- 循环（rAF 自调度；隐藏/无场景即停车，绝不空转） ---------- */

  function frameInterval() {
    return 1000 / (tier === "work" ? B.fpsWork : B.fpsIdle);
  }

  function schedule() {
    if (disposed || !mounted || parkedForHidden) return;
    if (staticPermanent) return;   // 恒静态：不进循环
    /* D7 硬门「关天气动态循环 0」：昼夜摆件是静态装饰（小时粒度才变），无天气类目即不进循环——
     * 重画只发生在 mount/update/resize/持方整点刷新（05-pixel-mascot 总拍 hourly 检查）。 */
    if (!category) return;
    /* G04 frost 停车（D+2 §1.3/AC-D2-10/M-D2-4）：霜为静态内容零运动——不进循环；在途帧一并
     * 撤销，稳态 rAF=0。首建/变更/恢复的恰好一帧由 mount/update/resize/region 既有补帧路径给出
     * （RM/降级走 paint(n,true) 静态路径，needsStaticRepaint 机制复用现状）。 */
    if (category === "frost") {
      if (rafHandle !== null) { try { caf(rafHandle); } catch (eF) { } rafHandle = null; }
      return;
    }
    if (rafHandle !== null) return;
    if (geo.w <= 0 || geo.h <= 0) return;   // 零几何不空转：真实尺寸由 onResize/update 拉起
    rafHandle = raf(tick);
  }

  function tick() {
    rafHandle = null;
    if (disposed || !mounted) return;
    if (staticPermanent) {         // update() 置位后仍有一帧在途：补一次静态帧后停车
      if (needsStaticRepaint) { paint(monoNow(), true); needsStaticRepaint = false; }   // F01：补帧同走单调钟
      return;
    }
    var n = monoNow();
    if (effectiveHidden()) {
      parkedForHidden = true;      // 停拍：不重排；恢复靠下一次 update()/resize
      return;
    }
    if (!recomputePlan()) {
      if (!inactiveCleared) { clearLayer(); inactiveCleared = true; }   // D+ §10.5：只清一次
      return;
    }
    if (degraded) {
      /* PE-019：降级静态无 rAF 巡检——30s 迟滞恢复由持方既有拍（update）驱动；
       * 若恢复点恰有在途帧，就地补一次动态帧后停车。 */
      if (n - degradedSince >= B.staticRecoverMs) {
        degraded = false;
        lastPaint = 0;
        paint(n);
        nextPaintAt = n + frameInterval();   // F13：恢复只交当前帧，下期限基于未来调度点
        schedule();
      }
      return;
    }
    /* PE-020：漂移校正期限调度（nextPaintAt 累计），替代 ceil 单阈值——60Hz 下 30fps 目标实得
     * ~30fps。F13：过期债务直接丢弃（活跃长暂停后恢复只交当前帧，不追赶历史期限）；仅量化级
     * 迟到（迟 < 一帧）保留 cadence 漂移校正。 */
    if (n >= nextPaintAt) {
      paint(n);
      var iv = frameInterval();
      nextPaintAt = n - nextPaintAt > iv ? n + iv : nextPaintAt + iv;
      if (degraded) return;   // 本帧触发降级（3 连长帧）：循环停车，恢复走持方拍（PE-019）
    }
    schedule();
  }

  /* ---------- 对外接口 ---------- */

  function mount(hostEl) {
    if (disposed) return { ok: false, reason: "disposed" };
    if (mounted) return { ok: true };
    if (!hostEl || typeof hostEl.appendChild !== "function") return { ok: false, reason: "invalid-host" };
    /* D+2 §1.1：own 独立实例不查不占槽位（预览/测试与生产层同窗并存）；dispose 亦不清槽位。 */
    if (!own) {
      if (PC4_ENV_FX_SLOT.holder && PC4_ENV_FX_SLOT.holder !== self) {
        return { ok: false, reason: "layer-busy" };   // 同窗口至多 1 层
      }
      PC4_ENV_FX_SLOT.holder = self;
    }
    host = hostEl;
    if (extCanvas) {
      /* D+2 §1.1：自带画布已在 DOM——不创建/不 appendChild/不改样式/不建 RO/不量测；
       * 几何由持方经 setCanvasSize(w,h,d) 等价通道下发。 */
      canvas = extCanvas;
      ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
    } else {
      canvas = canvasFactory();
      if (canvas) {
        canvas.className = "zu-pc4-env-fx-layer";
        var st = canvas.style || (canvas.style = {});
        st.position = "absolute";
        st.left = "0";
        st.top = "0";
        st.width = "100%";
        st.height = "100%";
        st.pointerEvents = "none";
        if (typeof canvas.setAttribute === "function") canvas.setAttribute("aria-hidden", "true");
        host.appendChild(canvas);
        ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
      }
      observer = makeObserver(onResize);
      if (observer && typeof observer.observe === "function") observer.observe(hostEl);
      measureFromHost();
    }
    mounted = true;
    recomputePlan();
    rebuildParticles();
    var mn = monoNow();
    paint(mn, degraded || staticPermanent);   // F-P2①：首帧同样过降级/恒静态门
    nextPaintAt = mn + frameInterval();
    schedule();
    return { ok: true };
  }

  function update(next) {
    if (disposed) return status();
    var s = next && typeof next === "object" ? next : {};
    /* F-P2②：changed 改逐键「值比较」——键存在≠变化，持方（mascot 总拍）同值全键 update
     * 不置 changed。dayNight 开着时把昼夜桶（6:00/18:00 翻转）并进比较：钟控内容变化也是
     * 真变化，下面的「无变化不重画」才不冻结摆件。 */
    var changed = false, nv;
    if ("view" in s) {
      nv = s.view || null;
      var ns = viewSigOf(nv);
      if (ns !== viewSig) changed = true;   // PE-009：语义同值（不同引用）不重画；值变（含新 expiresAt/fetchedAt）必重画
      state.view = nv;
      viewSig = ns;
    }
    if ("scope" in s) { nv = s.scope === "local" || s.scope === "window" ? s.scope : "off"; if (nv !== state.scope) changed = true; state.scope = nv; }
    if ("dayNight" in s) { nv = s.dayNight === true; if (nv !== state.dayNight) changed = true; state.dayNight = nv; }
    if ("busy" in s) { nv = s.busy === true; if (nv !== state.busy) changed = true; state.busy = nv; }
    if ("reduceMotion" in s) { nv = s.reduceMotion === true; if (nv !== state.reduceMotion) changed = true; state.reduceMotion = nv; }
    if ("hidden" in s) { nv = s.hidden === true; if (nv !== state.hidden) changed = true; state.hidden = nv; }
    /* D+2 §1.2：演示类目键——own 实例非 null 时直取类目；生产实例按值存储但 classify 路径优先。
     * 表外值按 null 处理（回正常语义）；PE-009 同族值比较进 changed。 */
    if ("demoCat" in s) {
      nv = s.demoCat && typeof s.demoCat === "string" && PC4_ENV_FX_DEMO_CATS[s.demoCat] ? s.demoCat : null;
      if (nv !== demoCat) changed = true;
      demoCat = nv;
    }
    if (state.dayNight === true && lastDnBucket !== "" && dnPhaseNow() !== lastDnBucket) changed = true;
    staticPermanent = state.reduceMotion;
    needsStaticRepaint = staticPermanent;
    /* F-P2③：longStreak 清零只随真实动态帧推进（paint 内测量路径），update 入口一律不清——
     * 持方逐拍 update 不得清零，否则连续长帧阈值永不达成、degraded 不可进入。 */
    var wasParked = parkedForHidden;
    parkedForHidden = false;                 // 恢复尝试（隐藏解除后由本调用拉起）
    var active = recomputePlan();
    /* 粒子核对保持每拍（期望数与现值的 O(1) 守卫自幂等）：恒静态也要在类目/档位新成立时
     * 画得出粒子——④ 的落点是 paint 的 dt=0（静态帧零推进），不是让静态层缺粒子。 */
    rebuildParticlesIfNeeded();
    if (effectiveHidden()) { parkedForHidden = true; return status(); }
    if (!active) { if (!inactiveCleared) { clearLayer(); inactiveCleared = true; } return status(); }
    if (staticPermanent) {
      needsStaticRepaint = false;
      /* F-P2①②：恒静态补帧走静态路径，且只在真变化（含昼夜桶翻转/解除停拍）时补——同值总拍不重画 */
      if (changed || wasParked) paint(monoNow(), true);   // F01：静态补帧同走单调钟（不污染 lastPaint）
      return status();
    }
    /* PE-019：降级期 update 只补静态帧（dt=0），动态恢复由既有拍的 30s 迟滞判定在此驱动；
     * 降级期循环已停车（无 rAF 巡检），恢复拍就地补动态帧并重新武装。 */
    if (degraded) {
      var dn = monoNow();
      if (dn - degradedSince >= B.staticRecoverMs) {
        degraded = false;
        lastPaint = 0;
        paint(dn);
        nextPaintAt = dn + frameInterval();   // F13：恢复只交当前帧
        schedule();
        return status();
      }
      if (changed || wasParked) paint(dn, true);
      return status();
    }
    if (!changed && !wasParked) { schedule(); return status(); }   // 同值总拍：循环保活即可，不重复帧
    var pn = monoNow();
    paint(pn);
    nextPaintAt = pn + frameInterval();
    schedule();
    return status();
  }

  /* 换宿主复用（P1 复用 owner）：canvas 迁挂新宿主 + 重挂 observer + 重量测；槽位归属不变。
   * 失败（宿主非法/迁挂异常）回 {ok:false}——调用方走既有 dispose+重建链。 */
  function reattach(hostEl) {
    if (disposed) return { ok: false, reason: "disposed" };
    if (!mounted) return { ok: false, reason: "not-mounted" };
    if (!hostEl || typeof hostEl.appendChild !== "function") return { ok: false, reason: "invalid-host" };
    if (host === hostEl) return { ok: true };
    if (canvas && host && typeof host.removeChild === "function") {
      try { host.removeChild(canvas); } catch (e0) { /* 旧宿主已摘 */ }
    }
    host = hostEl;
    try { host.appendChild(canvas); } catch (e1) { return { ok: false, reason: "adopt-failed" }; }
    if (observer) {
      if (typeof observer.disconnect === "function") { try { observer.disconnect(); } catch (e2) { } }
      if (typeof observer.observe === "function") { try { observer.observe(hostEl); } catch (e3) { } }
    }
    regionMode = false;
    regionX = 0;
    regionY = 0;
    zones = null;   // D+2 §1.3：退出多区域模式
    if (canvas && canvas.style) {   // 回默认铺满模式（区域模式由 setRegion 重新下发）
      canvas.style.left = "0";
      canvas.style.top = "0";
      canvas.style.width = "100%";
      canvas.style.height = "100%";
    }
    measureFromHost();
    return { ok: true };
  }

  /* 复位为铺满模式（window 作用域/整舞台层）：清区域偏移并按宿主重量测。 */
  function clearRegion() {
    if (disposed || !mounted) return status();
    if (!regionMode && regionX === 0 && regionY === 0) return status();
    regionMode = false;
    regionX = 0;
    regionY = 0;
    zones = null;   // D+2 §1.3：退出多区域模式
    if (canvas && canvas.style) {
      canvas.style.left = "0";
      canvas.style.top = "0";
      canvas.style.width = "100%";
      canvas.style.height = "100%";
    }
    measureFromHost();
    if (parkedForHidden || effectiveHidden()) return status();
    if (!recomputePlan()) { if (!inactiveCleared) { clearLayer(); inactiveCleared = true; } return status(); }   // F15
    if (geo.w <= 0 || geo.h <= 0) return status();
    var n = monoNow();
    paint(n, degraded || staticPermanent);
    nextPaintAt = n + frameInterval();
    schedule();
    return status();
  }

  /* 区域模式（PE-014/PE-016）：持方（自由停放舞台）按演员锚点下发有限区域（stage 本地 CSS px）。
   * F02：几何变更「前」按旧状态分类（同值/真纯平移/尺寸或 DPR 变/零面积进出）——旧实现先
   * applyGeometry 再比较新值，真实尺寸变化恒被误判纯平移跳过 paint → backing 被清空后静态场景
   * 永久空白。F12：同值早退补比 DPR（区域模式忽略宿主 RO，DPR 变化只能经此接缝重算）。
   * region=null/零面积 → 零几何停车。 */
  function setRegion(r) {
    if (disposed || !mounted) return status();
    /* D+2 §1.3：regions 数组 → 多区域模式；否则单区域路径（含 null，行为零变化）。 */
    if (r && Array.isArray(r.regions)) return setRegionMulti(r.regions);
    zones = null;   // 单区域路径：退出多区域模式（既有单区域可观测行为零变化）
    var x = Math.floor(Number(r && r.x) || 0);   // D+ §7.2：stage 本地负坐标合法（视口相对偏移/宠物上方），不再归零钳制
    var y = Math.floor(Number(r && r.y) || 0);
    var w = Math.max(0, Math.floor(Number(r && r.w) || 0));
    var h = Math.max(0, Math.floor(Number(r && r.h) || 0));
    if (!isFinite(x) || !isFinite(y)) return status();   // 非有限坐标拒绝（不迁移场景）
    var d = effectiveDprFor(w, h);
    if (regionMode && w === geo.w && h === geo.h && x === regionX && y === regionY && d === geo.dpr) return status();   // 同值（含 DPR）：零写入零重画
    var wasRegion = regionMode;
    var panOnly = wasRegion && geo.w > 0 && geo.h > 0 && w === geo.w && h === geo.h && d === geo.dpr;   // 真纯平移：箱与 backing 均不变
    regionMode = true;
    applyGeometry(w, h);   // 原子提交：backing 写入 + 粒子重建按新状态一次完成
    regionX = x;
    regionY = y;
    if (canvas && canvas.style) {
      canvas.style.left = x + "px";
      canvas.style.top = y + "px";
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
    }
    /* D+ §10.5：真纯平移只更新投影（canvas.style.left/top），不重画不调度——
     * 平移不改变场景内容与裁剪，无需 paint（M13 强制重画变异对应回归）。 */
    if (panOnly) return status();
    if (parkedForHidden || effectiveHidden()) return status();
    if (w === 0 || h === 0) { if (!inactiveCleared) { clearLayer(); inactiveCleared = true; } return status(); }
    if (!recomputePlan()) { if (!inactiveCleared) { clearLayer(); inactiveCleared = true; } return status(); }   // F15：只清一次
    if (geo.w <= 0 || geo.h <= 0) return status();   // 零几何：不补帧（paint 亦有守卫）
    var n = monoNow();
    paint(n, degraded || staticPermanent);
    nextPaintAt = n + frameInterval();
    schedule();
    return status();
  }

  /* ---------- D+2 §1.3 多区域模式（setRegion({regions:[…]})，≥2 规整矩形） ----------
   * 确定性规整：floor → 丢非有限坐标/零负面积矩形 → (x asc,y asc) 排序 → 全等去重 →
   * 截取前 regionMax。画布几何=规整矩形集的并集盒（backing 走 effectiveDprFor ≤2M 收敛）。
   * F02 语义多区域版：同形同 DPR=零动作（幂等早退）；刚体平移（并集与各矩形尺寸、区域局部
   * 排布不变、仅整体原点移动）=只改投影零 paint；其余变化（含同并集的局部重排）=原子提交
   * 恰一次（backing 按需写入+全区域重建+补帧）。单元素数组/全空走单区域路径等价。 */
  function normalizeRegions(list) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (!it || typeof it !== "object") continue;
      var nx = Number(it.x), ny = Number(it.y), nw = Number(it.w), nh = Number(it.h);
      if (!isFinite(nx) || !isFinite(ny) || !isFinite(nw) || !isFinite(nh)) continue;   // 非有限坐标丢弃
      var w = Math.max(0, Math.floor(nw)), h = Math.max(0, Math.floor(nh));
      if (!(w > 0 && h > 0)) continue;   // 零负面积丢弃
      out.push({ x: Math.floor(nx), y: Math.floor(ny), w: w, h: h });
    }
    out.sort(function (a, b) { return a.x - b.x || a.y - b.y; });   // (x asc, y asc)
    var ded = [];
    for (var j = 0; j < out.length; j++) {
      var p = out[j], q = ded.length ? ded[ded.length - 1] : null;
      if (q && q.x === p.x && q.y === p.y && q.w === p.w && q.h === p.h) continue;   // 全等去重（排序后相邻）
      ded.push(p);
    }
    if (ded.length > regionMax) ded = ded.slice(0, regionMax);   // M-D2-1：只取前 regionMax
    return ded;
  }

  function setRegionMulti(list) {
    var norm = normalizeRegions(list);
    if (!norm.length) { zones = null; return setRegion(null); }           // 全空 → 等价 setRegion(null) 停车
    if (norm.length === 1) { zones = null; return setRegion(norm[0]); }   // 收敛单区域 → 单区域路径（幂等等价）
    var ux = norm[0].x, uy = norm[0].y, ur = norm[0].x + norm[0].w, ub = norm[0].y + norm[0].h;
    for (var i = 1; i < norm.length; i++) {
      if (norm[i].x < ux) ux = norm[i].x;
      if (norm[i].y < uy) uy = norm[i].y;
      if (norm[i].x + norm[i].w > ur) ur = norm[i].x + norm[i].w;
      if (norm[i].y + norm[i].h > ub) ub = norm[i].y + norm[i].h;
    }
    var uw = ur - ux, uh = ub - uy;
    var d = effectiveDprFor(uw, uh);
    if (regionMode && zones && geo.w === uw && geo.h === uh && geo.dpr === d &&
        zones.length === norm.length) {
      var same = true;
      for (var k = 0; k < norm.length; k++) {
        if (zones[k].x !== norm[k].x || zones[k].y !== norm[k].y ||
            zones[k].w !== norm[k].w || zones[k].h !== norm[k].h) { same = false; break; }
      }
      if (same) return status();   // M-D2-2：规整形+DPR 全等 → 零写入零重画（幂等早退）
      var panOnly = true;
      for (var m2 = 0; m2 < norm.length; m2++) {
        if (zones[m2].w !== norm[m2].w || zones[m2].h !== norm[m2].h ||
            zones[m2].x - zoneUx !== norm[m2].x - ux ||
            zones[m2].y - zoneUy !== norm[m2].y - uy) { panOnly = false; break; }
      }
      if (panOnly) {   // 刚体平移：只改投影（style.left/top），零 paint 零重建零 backing 写入
        /* 原地改 x/y：保留各区域私有粒子/溅落池/builtKey（尺寸与排布不变，状态整体有效） */
        for (var pz = 0; pz < zones.length; pz++) {
          zones[pz].x = norm[pz].x;
          zones[pz].y = norm[pz].y;
        }
        zoneUx = ux;
        zoneUy = uy;
        if (canvas && canvas.style) {
          canvas.style.left = ux + "px";
          canvas.style.top = uy + "px";
        }
        return status();
      }
    }
    regionMode = true;
    zones = norm;
    zoneUx = ux;
    zoneUy = uy;
    applyGeometry(uw, uh);   // 尺寸/DPR 变 → backing 写入（多区域重建权在下方，恰一次）
    rebuildZones(true);      // 原子提交：全区域重建恰一次
    if (canvas && canvas.style) {
      canvas.style.left = ux + "px";
      canvas.style.top = uy + "px";
      canvas.style.width = uw + "px";
      canvas.style.height = uh + "px";
    }
    if (parkedForHidden || effectiveHidden()) return status();
    if (uw === 0 || uh === 0) { if (!inactiveCleared) { clearLayer(); inactiveCleared = true; } return status(); }
    if (!recomputePlan()) { if (!inactiveCleared) { clearLayer(); inactiveCleared = true; } return status(); }   // F15：只清一次
    if (geo.w <= 0 || geo.h <= 0) return status();   // 零几何：不补帧（paint 亦有守卫）
    var n = monoNow();
    paint(n, degraded || staticPermanent);
    nextPaintAt = n + frameInterval();
    schedule();
    return status();
  }

  /* D+2 §1.1：自带画布几何接缝（o.canvas）——持方量测 CSS 尺寸与 DPR，backing 写入/重建归核心。
   * 语义同 applyGeometry：同值（PE-010）零写零重建零重画；变值重写 backing+重建+补帧；
   * 零几何停车（等下次下发）。 */
  function setCanvasSize(w, h, d) {
    if (disposed || !mounted) return status();
    var w2 = Math.max(0, Number(w) || 0);
    var h2 = Math.max(0, Number(h) || 0);
    var d2 = effectiveDprWith(w2, h2, d);
    if (w2 === geo.w && h2 === geo.h && d2 === geo.dpr) return status();   // 同值：零写入零重画
    applyGeometry(w2, h2, d2);
    if (parkedForHidden || effectiveHidden()) return status();
    if (!recomputePlan()) { if (!inactiveCleared) { clearLayer(); inactiveCleared = true; } return status(); }   // F15
    var rn = monoNow();
    paint(rn, degraded || staticPermanent);
    nextPaintAt = rn + frameInterval();
    schedule();
    return status();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (rafHandle !== null) { try { caf(rafHandle); } catch (e) { } rafHandle = null; }
    if (observer && typeof observer.disconnect === "function") { try { observer.disconnect(); } catch (e) { } }
    observer = null;
    if (canvas && host && typeof host.removeChild === "function") {
      try { host.removeChild(canvas); } catch (e) { /* 宿主已移除 */ }
    }
    canvas = null;
    ctx = null;
    host = null;
    particles = [];
    splashes = [];
    zones = null;   // D+2 §1.3：区域集一并作废
    if (PC4_ENV_FX_SLOT.holder === self) PC4_ENV_FX_SLOT.holder = null;   // own 实例从未占槽（条件恒假）
  }

  function status() {
    /* D+2 §1.3/§1.4：regions=多区域规整个数（单区域=1，未挂=0）；particlesTotal=Σ各区域粒子
     * （G05 窗口合计计数器，AC27 闭环载体）。 */
    var total = particles.length;
    if (zones) {
      total = 0;
      for (var i = 0; i < zones.length; i++) total += zones[i].particles.length;
    }
    return {
      mounted: mounted,
      disposed: disposed,
      category: category,
      tier: tier,
      scope: state.scope,
      particles: particles.length,
      regions: mounted ? (zones ? zones.length : 1) : 0,
      particlesTotal: total,
      width: Math.round(geo.w),
      height: Math.round(geo.h),
      dpr: geo.dpr,
      backingPixels: canvas ? canvas.width * canvas.height : 0,
      static: degraded || staticPermanent,
      parked: parkedForHidden,
      armed: rafHandle !== null,
      strikeIn: category === "thunder" && strikeUntil > monoNow()   // 只读诊断（PE-026；F01：与 strikeUntil 同单调纪元）
    };
  }

  return {
    mount: mount,
    reattach: reattach,
    setRegion: setRegion,
    clearRegion: clearRegion,
    setCanvasSize: setCanvasSize,
    update: update,
    dispose: dispose,
    status: status,
    ownsSlot: function () { return !own && PC4_ENV_FX_SLOT.holder === self; }
  };
}
