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
 * ------------------------------------------------------------------------- */

/* 单层槽位：每个 overlay 注入（=每个窗口）至多一个挂活的环境层。 */
var PC4_ENV_FX_SLOT = { holder: null };

/* 预算兜底（正常拼接时读 05-pet-env-core 的 ZU_PC4_ENV_BUDGET，两处值必须一致）。 */
var PC4_ENV_FX_BUDGET_FALLBACK = {
  fpsIdle: 30, fpsWork: 15,
  particlesLocal: 24, particlesWindow: 64, workScale: 1 / 3,
  dprMax: 2, backingPixelsMax: 2000000,
  longFrameMs: 50, longFrameStreak: 3, staticRecoverMs: 30000
};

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
  return want;   // rain/snow/wind；fog 不用粒子（雾带按几何直接画）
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
        near: rng() < 0.45, splash: 0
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

/* 昼夜摆件（右上角 w-26,26）：太阳=核心圆+双层微光晕+八向光芒；月亮=月牙 path+双星。
 * 纯静态装饰（不闪不转），静态帧与动态帧同形。 */
function pc4EnvFxDrawDayNight(ctx, w, h, isDay) {
  if (!ctx || w <= 0 || h <= 0) return;
  var cx = w - 26, cy = Math.min(26, h * 0.5), r = 9;   /* 矮画布自适应：光晕（r*2.2）在 h<52 时上下贴边内收 */
  var col = isDay ? pc4EnvSceneCol("env-sun") : pc4EnvSceneCol("env-moon");
  if (!col) return;
  var i, ang;
  ctx.save();
  if (isDay) {
    /* 双层微光晕（低 alpha 同心圆，替代径向渐变：替身 ctx 无 createRadialGradient 也可画） */
    ctx.globalAlpha = 0.10;
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.arc(cx, cy, r * 2.2, 0, 6.2832); ctx.fill();
    ctx.globalAlpha = 0.16;
    ctx.beginPath(); ctx.arc(cx, cy, r * 1.55, 0, 6.2832); ctx.fill();
    /* 核心圆 */
    ctx.globalAlpha = 0.62;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, 6.2832); ctx.fill();
    /* 八向光芒（圆帽短线） */
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.5;
    ctx.lineCap = "round";
    ctx.beginPath();
    for (i = 0; i < 8; i++) {
      ang = i * 0.7854;   // π/4
      ctx.moveTo(cx + Math.cos(ang) * r * 1.35, cy + Math.sin(ang) * r * 1.35);
      ctx.lineTo(cx + Math.cos(ang) * r * 1.95, cy + Math.sin(ang) * r * 1.95);
    }
    ctx.stroke();
  } else {
    /* 月牙：外弧（朝右开口）+ 偏移内弧反向闭合（fill 隐式闭合，替身 ctx 无 closePath 也可画） */
    ctx.globalAlpha = 0.72;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(cx, cy, r, -1.05, 1.05, false);
    ctx.arc(cx - 4.5, cy, r * 0.86, 0.92, -0.92, true);
    ctx.fill();
    /* 双星（小十字）点缀在左侧 */
    ctx.globalAlpha = 0.55;
    ctx.strokeStyle = col;
    ctx.lineWidth = 1;
    ctx.lineCap = "round";
    var stars = [[cx - 15, cy - 9, 2.4], [cx - 9, cy + 10, 1.8]];
    for (i = 0; i < stars.length; i++) {
      var sx = stars[i][0], sy = stars[i][1], sl = stars[i][2];
      ctx.beginPath();
      ctx.moveTo(sx - sl, sy); ctx.lineTo(sx + sl, sy);
      ctx.moveTo(sx, sy - sl); ctx.lineTo(sx, sy + sl);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/* 七类天气观感（dt>0 时推进粒子并做周期内容；dt=0 静态帧只画不推进、不闪、不漂）。 */
function pc4EnvFxDrawCategory(ctx, w, h, cat, particles, dt, tMs) {
  if (!ctx || !cat || w <= 0 || h <= 0) return;
  var i, p, col;
  if (cat === "rain" || cat === "thunder") {
    /* 雨：近/远两批（近批粗长亮）；落地短溅弧。雷雨同层雨略淡，闪电按伪随机窗闪现。 */
    ctx.lineCap = "round";
    for (i = 0; i < particles.length; i++) {
      p = particles[i];
      if (dt > 0) {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.splash > 0) p.splash -= dt;
      }
      if (p.y > h + 12) { p.y = -12; p.x = p.seed * w; if (dt > 0) p.splash = 0.3; }
      if (p.x > w + 12) p.x = -12;
      ctx.globalAlpha = (cat === "thunder" ? 0.22 : 0.3) * (p.near ? 1.35 : 0.7);
      if (ctx.globalAlpha > 0.42) ctx.globalAlpha = 0.42;
      ctx.strokeStyle = pc4EnvSceneCol("env-rain");
      ctx.lineWidth = p.near ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - p.vx * 0.06 * (p.near ? 1.25 : 0.8), p.y - p.len * (p.near ? 1.3 : 0.75));
      ctx.stroke();
      /* 溅落小弧（近批且在层底才画） */
      if (p.near && p.splash > 0 && p.y > h - 10) {
        ctx.globalAlpha = 0.3 * (p.splash / 0.3);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(p.x, h - 2, 2.4, 3.34, 6.1);
        ctx.stroke();
      }
    }
    if (cat === "thunder" && dt > 0) {
      /* 闪电：6s 伪随机窗闪 0.18s（局部小区域，不闪全屏）；分叉锯齿+底部光晕 */
      var tphase = (tMs / 1000 + 2.1) % 6;
      if (tphase < 0.18) {
        var bx = w * 0.5, by = h * 0.22;
        var bcol = pc4EnvSceneCol("env-bolt");
        ctx.globalAlpha = 0.16;
        ctx.fillStyle = bcol;
        ctx.beginPath();
        if (typeof ctx.ellipse === "function") ctx.ellipse(bx, by + 14, 34, 16, 0, 0, 6.2832);
        else ctx.arc(bx, by + 14, 22, 0, 6.2832);
        ctx.fill();
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = bcol;
        ctx.lineWidth = 2;
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx - 5, by + 9);
        ctx.lineTo(bx + 1, by + 11);
        ctx.lineTo(bx - 4, by + 21);
        ctx.stroke();
        /* 侧支 */
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(bx - 2, by + 10);
        ctx.lineTo(bx + 5, by + 16);
        ctx.stroke();
      }
    }
  } else if (cat === "snow") {
    /* 雪：远层小点慢、近层大点带六角星芒（big），sway 摇摆 */
    col = pc4EnvSceneCol("env-snow");
    for (i = 0; i < particles.length; i++) {
      p = particles[i];
      if (dt > 0) {
        p.phase += dt * 1.2;
        p.y += p.vy * dt;
        p.x += Math.sin(p.phase) * p.sway * dt;
      }
      if (p.y > h + 4) { p.y = -4; p.x = p.seed * w; }
      ctx.globalAlpha = p.big ? 0.6 : 0.34;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, 6.2832);
      ctx.fill();
      if (p.big) {
        ctx.globalAlpha = 0.4;
        ctx.strokeStyle = col;
        ctx.lineWidth = 0.8;
        var kr = p.r * 1.6;
        ctx.beginPath();
        ctx.moveTo(p.x - kr, p.y); ctx.lineTo(p.x + kr, p.y);
        ctx.moveTo(p.x, p.y - kr); ctx.lineTo(p.x, p.y + kr);
        ctx.moveTo(p.x - kr * 0.7, p.y - kr * 0.7); ctx.lineTo(p.x + kr * 0.7, p.y + kr * 0.7);
        ctx.moveTo(p.x - kr * 0.7, p.y + kr * 0.7); ctx.lineTo(p.x + kr * 0.7, p.y - kr * 0.7);
        ctx.stroke();
      }
    }
  } else if (cat === "frost") {
    /* 霜：四边渐弱霜环（上重下轻；替身 ctx 无 fillRect 时跳过霜环只画晶粒）+ 贴边菱形晶粒 */
    col = pc4EnvSceneCol("env-frost");
    if (typeof ctx.fillRect === "function") {
      var edge = Math.min(12, h * 0.28);
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.3;
      ctx.fillRect(0, 0, w, edge);                 /* 上边重 */
      ctx.globalAlpha = 0.2;
      ctx.fillRect(0, h - edge * 0.6, w, edge * 0.6);   /* 下边轻 */
      ctx.fillRect(0, 0, edge * 0.7, h);           /* 左 */
      ctx.fillRect(w - edge * 0.7, 0, edge * 0.7, h);   /* 右 */
    }
    for (i = 0; i < particles.length; i++) {
      p = particles[i];
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - p.r);
      ctx.lineTo(p.x + p.r * 0.7, p.y);
      ctx.lineTo(p.x, p.y + p.r);
      ctx.lineTo(p.x - p.r * 0.7, p.y);
      ctx.fill();   /* fill 隐式闭合（替身 ctx 无 closePath） */
    }
  } else if (cat === "fog") {
    /* 三条水平雾带（左右渐隐椭圆），动态帧极慢漂移；静态帧固定相位 */
    col = pc4EnvSceneCol("env-fog");
    for (i = 0; i < 3; i++) {
      var drift = dt > 0 ? Math.sin(tMs * 0.00008 + i * 2.1) * w * 0.03 : 0;
      var fx = w * (0.22 + 0.28 * i) + drift;
      var fy = h * (0.45 + 0.14 * i);
      ctx.globalAlpha = 0.15 + i * 0.02;
      ctx.fillStyle = col;
      ctx.beginPath();
      if (typeof ctx.ellipse === "function") ctx.ellipse(fx, fy, w * 0.24, h * 0.1, 0, 0, 6.2832);
      else ctx.arc(fx, fy, h * 0.09, 0, 6.2832);
      ctx.fill();
    }
  } else if (cat === "heat") {
    /* 热浪：下半区双层细波纹 + 缓慢上升小气泡（升顶渐隐循环） */
    col = pc4EnvSceneCol("env-heat");
    for (i = 0; i < particles.length; i++) {
      p = particles[i];
      if (dt > 0) p.phase += dt * 2.4;
      ctx.globalAlpha = 0.18;
      ctx.strokeStyle = col;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(p.x, p.base);
      ctx.quadraticCurveTo(p.x + 8, p.base - p.amp, p.x + 16, p.base);
      ctx.quadraticCurveTo(p.x + 24, p.base + p.amp * (0.5 + 0.5 * Math.sin(p.phase)), p.x + 32, p.base);
      ctx.stroke();
      /* 上升气泡 */
      var cycle = ((dt > 0 ? tMs * 0.012 : 0) + p.rise) % 30;
      var byy = p.base - 4 - cycle;
      ctx.globalAlpha = 0.26 * (1 - cycle / 30);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(p.x + 6 + Math.sin(p.phase) * 3, byy, 1.4, 0, 6.2832);
      ctx.fill();
    }
  } else if (cat === "wind") {
    /* 风：两层弧形流线（quadratic 上扬）+ 旋转小叶（椭圆自转） */
    col = pc4EnvSceneCol("env-wind");
    ctx.lineCap = "round";
    for (i = 0; i < particles.length; i++) {
      p = particles[i];
      if (dt > 0) {
        p.x += p.vx * dt;
        p.phase += dt * 3;
      }
      if (p.x > w + 20) { p.x = -20; p.y = p.seed * h; }
      ctx.globalAlpha = i % 2 === 0 ? 0.32 : 0.18;
      ctx.strokeStyle = col;
      ctx.lineWidth = i % 2 === 0 ? 1.4 : 1;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.quadraticCurveTo(p.x - p.len * 0.5, p.y - 3, p.x - p.len, p.y - 1);
      ctx.stroke();
      if (p.leaf) {
        ctx.globalAlpha = 0.5;
        ctx.fillStyle = pc4EnvSceneCol("env-leaf");
        if (typeof ctx.translate === "function" && typeof ctx.rotate === "function") {
          ctx.save();
          ctx.translate(p.x - p.len * 0.5, p.y + 2);
          ctx.rotate(Math.sin(p.phase) * 0.9);
          ctx.beginPath();
          if (typeof ctx.ellipse === "function") ctx.ellipse(0, 0, 2.6, 1.1, 0, 0, 6.2832);
          else ctx.arc(0, 0, 1.8, 0, 6.2832);
          ctx.fill();
          ctx.restore();
        } else {   /* 替身 ctx 无变换：退化画圆点叶 */
          ctx.beginPath();
          ctx.arc(p.x - p.len * 0.5, p.y + 2, 1.8, 0, 6.2832);
          ctx.fill();
        }
      }
    }
  }
  ctx.globalAlpha = 1;
}

function pc4CreateEnvFx(opts) {
  var o = opts || {};
  var now = typeof o.now === "function" ? o.now : function () { return Date.now(); };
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
  var classify = typeof zuPetEnvFxCategory === "function" ? zuPetEnvFxCategory : null;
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

  var geo = { w: 0, h: 0, dpr: 1 };
  var state = {
    view: null,
    scope: "off",
    dayNight: false,
    busy: false,
    reduceMotion: false,
    hidden: false
  };
  var category = null;
  var tier = "idle";
  var degraded = false;          // 连续长帧降级（30s 迟滞可恢复）
  var staticPermanent = false;   // reduced-motion：恒静态、永不恢复动态
  var degradedSince = 0;
  var longStreak = 0;
  var lastPaint = 0;
  var lastDnBucket = -1;         // 上帧昼夜桶（1=昼 0=夜 -1=未画/关闭）：update 值比较的钟控分量
  var particles = [];

  /* ---------- 计划与资格 ---------- */

  function weatherEligible() {
    if (state.scope !== "local" && state.scope !== "window") return false;
    if (!state.view || !freshOf(state.view, now())) return false;
    return classify ? !!classify(state.view) : false;
  }

  function recomputePlan() {
    var wx = weatherEligible();
    category = wx && classify ? classify(state.view) : null;
    tier = state.busy === true ? "work" : "idle";
    return wx || state.dayNight === true;
  }

  function particleBudget() {
    var base = state.scope === "window" ? B.particlesWindow : B.particlesLocal;
    if (tier === "work") base = Math.floor(base * B.workScale);
    return Math.max(0, Math.floor(base));
  }

  /* 各类粒子数（共享核心同规则，供档位变化后的重建判定）。 */
  function expectedParticleCount(cat, want) {
    return pc4EnvFxExpectedCount(cat, want);
  }

  function rebuildParticles() {
    particles = pc4EnvFxBuildParticles(category, geo.w, geo.h, particleBudget(), rng);
  }

  function rebuildParticlesIfNeeded() {
    var want = expectedParticleCount(category, particleBudget());
    if (particles.length !== want) rebuildParticles();
  }

  /* ---------- 几何（缓存；只在挂载/resize 时读，帧内绝不读布局） ---------- */

  function applyGeometry(w, h) {
    w = Math.max(0, Number(w) || 0);
    h = Math.max(0, Number(h) || 0);
    var d = dprProbe();
    if (!isFinite(d) || d <= 0) d = 1;
    d = Math.min(d, B.dprMax);
    if (w > 0 && h > 0 && w * h * d * d > B.backingPixelsMax) {
      d = Math.sqrt(B.backingPixelsMax / (w * h));   // 不设下限：极端大宿主仍保 ≤2M backing
    }
    geo = { w: w, h: h, dpr: d };
    if (canvas) {
      canvas.width = Math.max(1, Math.floor(w * d));
      canvas.height = Math.max(1, Math.floor(h * d));
    }
    rebuildParticles();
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
    var rect = null;
    if (entries && entries.length && entries[0] && entries[0].contentRect) rect = entries[0].contentRect;
    if (rect) applyGeometry(rect.width, rect.height);
    else measureFromHost();
    if (parkedForHidden || effectiveHidden()) return;
    if (!recomputePlan()) { clearLayer(); return; }
    /* F-P2①：降级/恒静态的 resize 补帧走静态路径（dt=0，不推进粒子）；恒静态 schedule 自行空转 */
    paint(now(), degraded || staticPermanent);
    schedule();
  }

  /* ---------- 绘制 ---------- */

  /* 昼夜桶（6:00/18:00 翻转）：drawDayNight 与 update 的值比较共用同一取值，钟不可得按正午。 */
  function dnBucketNow() {
    var hr = 12;
    try { hr = new Date(now()).getHours(); } catch (e) { /* 钟不可得按正午 */ }
    return hr >= 6 && hr < 18 ? 1 : 0;
  }

  function drawDayNight() {
    if (!ctx || state.dayNight !== true || geo.w <= 0) return;
    var isDay = dnBucketNow() === 1;
    lastDnBucket = isDay ? 1 : 0;
    pc4EnvFxDrawDayNight(ctx, geo.w, geo.h, isDay);
  }

  function drawCategory(dt, tMs) {
    if (!ctx || !category) return;
    /* tMs 由 paint 传入（不在此调 now()：时间桩序列的消耗次数是测试合同的一部分） */
    pc4EnvFxDrawCategory(ctx, geo.w, geo.h, category, particles, dt, typeof tMs === "number" ? tMs : 0);
  }

  function paint(n, staticFrame) {
    if (disposed || !mounted || !canvas || !ctx) return;
    var t0 = n;
    if (ctx.setTransform) {
      try { ctx.setTransform(geo.dpr, 0, 0, geo.dpr, 0, 0); } catch (e) { /* 替身无变换也不拦 */ }
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    /* F-P2④：静态帧 dt 恒 0——reduced-motion/降级的补帧不推进粒子（逐拍 update 不得把静态层动画化） */
    var dt = !staticFrame && lastPaint > 0 && n > lastPaint ? Math.min((n - lastPaint) / 1000, 0.5) : 0;
    drawDayNight();
    drawCategory(dt, n);
    lastPaint = n;
    /* 长帧测量只随真实动态帧（F-P2③）：静态帧不测量、不清零 longStreak；reduced-motion 的恒
     * 静态也不进此测量。清零只发生在本帧真实动态推进且帧耗健康时。 */
    if (!staticFrame && !staticPermanent) {
      var dur = now() - t0;
      if (dur > B.longFrameMs) longStreak++;
      else longStreak = 0;
      if (longStreak >= B.longFrameStreak) {
        degraded = true;
        degradedSince = now();
        longStreak = 0;
      }
    }
  }

  function clearLayer() {
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function effectiveHidden() {
    return state.hidden === true || hiddenProbe();
  }

  /* ---------- 循环（rAF 自调度；隐藏/无场景即停车，绝不空转） ---------- */

  function schedule() {
    if (disposed || !mounted || rafHandle !== null || parkedForHidden) return;
    if (staticPermanent) return;   // 恒静态：不进循环
    /* D7 硬门「关天气动态循环 0」：昼夜摆件是静态装饰（小时粒度才变），无天气类目即不进循环——
     * 重画只发生在 mount/update/resize/持方整点刷新（05-pixel-mascot 总拍 hourly 检查）。 */
    if (!category) return;
    rafHandle = raf(tick);
  }

  function tick() {
    rafHandle = null;
    if (disposed || !mounted) return;
    if (staticPermanent) {         // update() 置位后仍有一帧在途：补一次静态帧后停车
      if (needsStaticRepaint) { paint(now(), true); needsStaticRepaint = false; }
      return;
    }
    var n = now();
    if (effectiveHidden()) {
      parkedForHidden = true;      // 停拍：不重排；恢复靠下一次 update()/resize
      return;
    }
    if (!recomputePlan()) {
      clearLayer();                // 无有效场景：清层停车（update/resize 再拉起）
      return;
    }
    if (degraded) {
      if (n - degradedSince >= B.staticRecoverMs) {
        degraded = false;          // 稳定 30s 迟滞恢复（防振荡）
        lastPaint = 0;
        paint(n);                  // 恢复首帧走动态路径；longStreak 由 paint 按帧耗重记（F-P2③）
      }
      schedule();                  // 降级巡检：只比时间戳，不重画
      return;
    }
    var iv = Math.ceil(1000 / (tier === "work" ? B.fpsWork : B.fpsIdle));
    if (n - lastPaint >= iv) paint(n);
    schedule();
  }

  /* ---------- 对外接口 ---------- */

  function mount(hostEl) {
    if (disposed) return { ok: false, reason: "disposed" };
    if (mounted) return { ok: true };
    if (!hostEl || typeof hostEl.appendChild !== "function") return { ok: false, reason: "invalid-host" };
    if (PC4_ENV_FX_SLOT.holder && PC4_ENV_FX_SLOT.holder !== self) {
      return { ok: false, reason: "layer-busy" };   // 同窗口至多 1 层
    }
    PC4_ENV_FX_SLOT.holder = self;
    host = hostEl;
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
    mounted = true;
    recomputePlan();
    rebuildParticles();
    paint(now(), degraded || staticPermanent);   // F-P2①：首帧同样过降级/恒静态门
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
    if ("view" in s) { nv = s.view || null; if (nv !== state.view) changed = true; state.view = nv; }
    if ("scope" in s) { nv = s.scope === "local" || s.scope === "window" ? s.scope : "off"; if (nv !== state.scope) changed = true; state.scope = nv; }
    if ("dayNight" in s) { nv = s.dayNight === true; if (nv !== state.dayNight) changed = true; state.dayNight = nv; }
    if ("busy" in s) { nv = s.busy === true; if (nv !== state.busy) changed = true; state.busy = nv; }
    if ("reduceMotion" in s) { nv = s.reduceMotion === true; if (nv !== state.reduceMotion) changed = true; state.reduceMotion = nv; }
    if ("hidden" in s) { nv = s.hidden === true; if (nv !== state.hidden) changed = true; state.hidden = nv; }
    if (state.dayNight === true && lastDnBucket >= 0 && dnBucketNow() !== lastDnBucket) changed = true;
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
    if (!active) { clearLayer(); return status(); }
    if (staticPermanent) {
      needsStaticRepaint = false;
      /* F-P2①②：恒静态补帧走静态路径，且只在真变化（含昼夜桶翻转/解除停拍）时补——同值总拍不重画 */
      if (changed || wasParked) paint(now(), true);
      return status();
    }
    /* F-P2①②：降级期 update 只补静态帧（dt=0，不推进粒子、不计长帧），同值总拍只保巡检；
     * 动态恢复仍由 tick 的 30s 迟滞判定 */
    if (degraded) {
      if (changed || wasParked) paint(now(), true);
      schedule();
      return status();
    }
    if (!changed && !wasParked) { schedule(); return status(); }   // 同值总拍：循环保活即可，不重复帧
    paint(now());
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
    if (PC4_ENV_FX_SLOT.holder === self) PC4_ENV_FX_SLOT.holder = null;
  }

  function status() {
    return {
      mounted: mounted,
      disposed: disposed,
      category: category,
      tier: tier,
      scope: state.scope,
      particles: particles.length,
      width: Math.round(geo.w),
      height: Math.round(geo.h),
      dpr: geo.dpr,
      backingPixels: canvas ? canvas.width * canvas.height : 0,
      static: degraded || staticPermanent,
      parked: parkedForHidden,
      armed: rafHandle !== null
    };
  }

  return {
    mount: mount,
    update: update,
    dispose: dispose,
    status: status
  };
}
