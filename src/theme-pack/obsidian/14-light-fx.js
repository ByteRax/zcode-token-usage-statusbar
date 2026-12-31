/* Obsidian 2.1 light-fx controller (IF-v2 §G/§I, catalog.lights ×10; clean-room MIT).
 * One Canvas2D overlay on the composer (same mounting contract as the legacy rim) that
 * renders the selected light effect. Modes: rainbow | aurora | breath | duet | pointer |
 * spark | glass | progress | halo | solid ("legacy" keeps the classic prism rim and never
 * reaches this controller). Global scalars: intensity 0-100, width 1-4px, speed 0.25-2×,
 * spread 0-24px, saturation 0-150%.
 *
 * Proof contracts (catalog.lights, asserted in tests):
 * - rainbow    hue walks the border by NORMALIZED PATH LENGTH (arc-length parameterized
 *              rounded-rect polyline) → continuous phase around corners, seamless wrap;
 * - aurora     two low-frequency bands with de-phased centers;
 * - breath     fixed hue, brightness-only oscillation;
 * - duet       two counter-propagating beams, additive brightness clamped at meet;
 * - pointer    pointer projects to nearest border point, retracts smoothly on leave;
 * - spark      tangential particles, hard-capped pool, confined to the outer pad ring
 *              (never drawn inward over text);
 * - glass      edge-normal highlight refraction only — never reads host pixels
 *              (no getImageData / drawImage of host content anywhere);
 * - progress   consumes ONLY reliable progress (setProgress); with no data it renders an
 *              indeterminate traveling segment and never fabricates a percentage;
 * - halo       soft static glow drawn once, zero redraw once stable (needsFrame=false);
 * - solid      single static stroke, no shadow, no animation.
 *
 * Intensity 0 / disabled stop the loop (needsFrame=false, canvas cleared); static modes
 * converge to zero animation frames; mode switches never touch layout, cursor or hit
 * testing (pointer-events:none overlay, geometry independent of mode). Phase advances by
 * dt integration only → identical result at 60 Hz and 240 Hz. Unified color source with
 * the horizon worker (ZU_OBSIDIAN_PHASE_RGB / palette def), unified pause clock (dt from
 * the host loop, same state pushed to both). No network, no fonts, no third-party libs. */
function zuObsidianCreateLightFx(opts) {
  var doc = opts.doc, win = opts.win;
  var onWake = typeof opts.onWake === "function" ? opts.onWake : function () { };
  var canvas = null, hostEl = null, mounted = false;
  var lastRect = null, lastRadii = null;
  var mode = "legacy", enabled = true, paused = false, dark = true;
  var ambient = 0.75, intensity = 60, widthPx = 1.5, speed = 1, spread = 12, saturation = 100;
  var paletteDef = null, paletteId = "";
  var tSec = 0, frames = 0;
  var pathPts = null, pathCum = null, pathTotal = 0, pathKey = "";
  /* 语义状态光（IF-v1.1 D 色表，主线程统一算色）与天气偏移（IF-v2 §I，只染光边） */
  var semantic = "idle", semanticAt = 0, aiPhase = "idle", riskLevel = "normal";
  var previewName = null, previewIsPhase = false, savedPhase = null, savedSemantic = null;
  var weatherLight = "neutral", weatherMix = 0, weatherTarget = 0;
  var progress = null;
  /* pointer 模式：弧长投影 + 平滑强度（离开缓退） */
  var ptrU = 0, ptrStrength = 0, ptrTargetStrength = 0, ptrActive = false;
  /* spark：限额粒子池 */
  var particles = [], sparkCarry = 0;
  var dirty = true, lastDrew = false;

  var PAD = 4;

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function fract(v) { return v - Math.floor(v); }
  function effIntensity() { return clamp(intensity, 0, 100) / 100; }

  function ensureCanvas(shell) {
    var parent = shell && shell.parentElement ? shell.parentElement : null;
    if (!parent) return null;
    if (canvas && hostEl !== parent) {
      if (typeof canvas.remove === "function") canvas.remove();
      canvas = null;
    }
    if (!canvas) {
      canvas = doc.createElement("canvas");
      canvas.className = "zu-obs-fx-canvas";
      canvas.setAttribute("aria-hidden", "true");
      canvas.setAttribute("data-zu-obsidian-fx", "1");
      if (canvas.style) {
        canvas.style.position = "absolute";
        canvas.style.pointerEvents = "none";
      }
      parent.appendChild(canvas);
      hostEl = parent;
    }
    return canvas;
  }

  function clearCanvas() {
    if (!canvas || canvas.width <= 0 || canvas.height <= 0) return;
    var ctx = null;
    try { ctx = canvas.getContext("2d"); } catch (e) { }
    if (ctx && typeof ctx.clearRect === "function") ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function syncGeometry(comp) {
    if (!enabled || !comp || comp.isHighspeed || !comp.shell) {
      if (canvas && canvas.style) canvas.style.display = "none";
      return false;
    }
    var cv = ensureCanvas(comp.shell);
    if (!cv) return false;
    lastRect = comp.rect;
    lastRadii = comp.radii;
    var refEl = (cv.offsetParent && typeof cv.offsetParent.getBoundingClientRect === "function") ? cv.offsetParent : hostEl;
    var parentRect = refEl && refEl.getBoundingClientRect ? refEl.getBoundingClientRect() : comp.rect;
    var left = comp.rect.x - parentRect.x - PAD;
    var top = comp.rect.y - parentRect.y - PAD;
    var w = comp.rect.width + PAD * 2, h = comp.rect.height + PAD * 2;
    var dpr = Math.min(2, Math.max(1, Number(win.devicePixelRatio) || 1));
    var pw = Math.max(1, Math.round(w * dpr)), ph = Math.max(1, Math.round(h * dpr));
    if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
    if (cv.style) {
      cv.style.display = "";
      cv.style.left = left + "px";
      cv.style.top = top + "px";
      cv.style.right = "auto";
      cv.style.bottom = "auto";
      cv.style.width = w + "px";
      cv.style.height = h + "px";
    }
    mounted = true;
    dirty = true;
    return true;
  }

  /* ---- 归一化路径长度：圆角矩形周长采样（superellipse 指数与 rim 同式），弧长参数 u∈[0,1)。 */
  function buildPath() {
    if (!lastRect) return;
    var key = lastRect.x + "," + lastRect.y + "," + lastRect.width + "," + lastRect.height + "," +
      (lastRadii ? lastRadii.tl + "." + lastRadii.tr + "." + lastRadii.br + "." + lastRadii.bl + "." + lastRadii.cornerExp : "");
    if (key === pathKey && pathPts) return;
    pathKey = key;
    var r = lastRadii || { tl: 16, tr: 16, br: 16, bl: 16, cornerExp: 1 };
    /* 与 canvas 尺寸一致：路径跨 rect + 两侧各 PAD，描边中心正好压在宿主边框位置 */
    var x = PAD, y = PAD, w = lastRect.width + PAD * 2, h = lastRect.height + PAD * 2;
    function q(v, dim) { return Math.max(0, Math.min(v, dim * 0.5)); }
    var tl = q(r.tl || 0, Math.min(w, h)), tr = q(r.tr || 0, Math.min(w, h)), br = q(r.br || 0, Math.min(w, h)), bl = q(r.bl || 0, Math.min(w, h));
    var exp = Number(r.cornerExp) > 1.05 ? Number(r.cornerExp) : 1;
    var nPow = 2 / Math.max(1, 2 * exp);
    var pts = [];
    function corner(cx, cy, rx, ry, a0, a1) {
      if (rx < 0.5 || ry < 0.5) { pts.push([cx, cy]); return; }
      var steps = Math.max(4, Math.min(16, Math.round((rx + ry) / 3)));
      for (var i = 0; i <= steps; i++) {
        var a = a0 + (a1 - a0) * (i / steps);
        var ca = Math.cos(a), sa = Math.sin(a);
        pts.push([
          cx + Math.sign(ca) * Math.pow(Math.abs(ca), nPow) * rx,
          cy + Math.sign(sa) * Math.pow(Math.abs(sa), nPow) * ry
        ]);
      }
    }
    pts.push([x + tl, y]);
    pts.push([x + w - tr, y]);
    corner(x + w - tr, y + tr, tr, tr, Math.PI * 1.5, Math.PI * 2);
    pts.push([x + w, y + h - br]);
    corner(x + w - br, y + h - br, br, br, 0, Math.PI * 0.5);
    pts.push([x + bl, y + h]);
    corner(x + bl, y + h - bl, bl, bl, Math.PI * 0.5, Math.PI);
    pts.push([x, y + tl]);
    corner(x + tl, y + tl, tl, tl, Math.PI, Math.PI * 1.5);
    var cum = [0], total = 0, i;
    for (i = 1; i < pts.length; i++) {
      total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      cum.push(total);
    }
    /* 首尾去重闭合：末点≈首点时丢弃末点并记总长 */
    if (pts.length > 2 && Math.hypot(pts[pts.length - 1][0] - pts[0][0], pts[pts.length - 1][1] - pts[0][1]) < 0.75) {
      pts.pop();
      cum.pop();
    }
    pathPts = pts;
    pathCum = cum;
    pathTotal = Math.max(1, total);
  }

  function pathPointAt(u) {
    if (!pathPts || pathPts.length < 2) return { x: PAD, y: PAD, nx: 0, ny: -1 };
    var target = fract(u) * pathTotal;
    var lo = 0, hi = pathCum.length - 1;
    while (lo + 1 < hi) {
      var mid = (lo + hi) >> 1;
      if (pathCum[mid] <= target) lo = mid; else hi = mid;
    }
    var segLen = Math.max(1e-6, pathCum[hi] - pathCum[lo]);
    var k = (target - pathCum[lo]) / segLen;
    var ax = pathPts[lo][0], ay = pathPts[lo][1], bx = pathPts[hi][0], by = pathPts[hi][1];
    var dx = bx - ax, dy = by - ay;
    var len = Math.hypot(dx, dy) || 1;
    return { x: ax + dx * k, y: ay + dy * k, nx: dy / len, ny: -dx / len };
  }

  function segmentCount() {
    return Math.max(48, Math.min(220, Math.round(pathTotal / 4)));
  }

  /* ---- 统一取色：语义状态 > 天气偏移 > 色板 accent（Worker 与主线程共用同一张表）。 */
  function accentRgb() {
    if (paletteDef && paletteDef.glowRgb && paletteDef.glowRgb.length === 3) return paletteDef.glowRgb.slice(0, 3);
    return dark ? [102, 157, 246] : [37, 99, 235];
  }
  function effSemantic() {
    var age = Math.max(0, Date.now() - semanticAt);
    if (previewName && age > 4000) endSemanticPreview(); /* 预览兜底到期（宿主主定时器之外的第二道） */
    var base = previewName && !previewIsPhase ? previewName : semantic;
    var cur = base;
    if (cur === "long-task-complete" && age > 1400) cur = "idle";
    else if (cur === "error" && age > 1500) cur = "idle";
    else if (cur === "input-flash" && age > 420) cur = "idle";
    else if (cur === "focus-fade" && age > 900) cur = "idle";
    if (cur !== base && previewName && !previewIsPhase) endSemanticPreview();
    return cur;
  }
  function baseRgbNow() {
    var sem = effSemantic();
    var table = (typeof ZU_OBSIDIAN_PHASE_RGB === "object" && ZU_OBSIDIAN_PHASE_RGB) || {};
    var riskError = riskLevel === "critical" || sem === "error";
    var rgb = null;
    if (riskError) rgb = table.error || [240, 92, 87];
    else if (riskLevel === "warn") rgb = table.warn || [242, 184, 74];
    else if (sem === "awaiting-decision") rgb = table.awaiting || [245, 189, 74];
    else if (sem === "long-task-complete") rgb = table.success || [61, 207, 143];
    else if (aiPhase === "thinking") rgb = table.thinking || [153, 117, 242];
    else if (aiPhase === "generating") rgb = table.generating || [56, 125, 250];
    else if (aiPhase === "tool") rgb = table.tool || [31, 173, 204];
    if (!rgb) rgb = accentRgb();
    /* 天气只做色调外部偏移，风险色优先不被覆盖；neutral＝无偏移 */
    if (!riskError && riskLevel !== "warn" && weatherMix > 0.001) {
      var wTable = (typeof ZU_OBSIDIAN_WEATHER_LIGHT_RGB === "object" && ZU_OBSIDIAN_WEATHER_LIGHT_RGB) || {};
      var wr = weatherLight !== "neutral" ? wTable[weatherLight] : null;
      if (wr) rgb = [
        Math.round(rgb[0] * (1 - weatherMix) + wr[0] * weatherMix),
        Math.round(rgb[1] * (1 - weatherMix) + wr[1] * weatherMix),
        Math.round(rgb[2] * (1 - weatherMix) + wr[2] * weatherMix)
      ];
    }
    return rgb;
  }
  function applySaturation(rgb) {
    var s = clamp(saturation, 0, 150) / 100;
    if (s === 1) return rgb;
    var hsl = zuObsidianRgbToHsl(rgb);
    hsl[1] = clamp(hsl[1] * s, 0, 1);
    return zuObsidianHslToRgb(hsl);
  }
  /* 直接格式化传入 rgb 的 HSL（饱和度缩放已在 applySaturation 完成，这里不二次缩放） */
  function hsla(rgb, alpha, lightBoost) {
    var hsl = zuObsidianRgbToHsl(rgb);
    return "hsla(" + Math.round(hsl[0]) + "," + Math.round(clamp(hsl[1], 0, 1) * 100) + "%," +
      Math.round(clamp(hsl[2] + (lightBoost || 0), 0, 1) * 100) + "%," + alpha.toFixed(3) + ")";
  }

  /* ---- pointer 投影：client 坐标 → 最近路径点弧长位置 */
  function projectToPath(clientX, clientY) {
    if (!lastRect) return 0;
    buildPath();
    var lx = clientX - lastRect.x + PAD, ly = clientY - lastRect.y + PAD;
    /* 点到线段投影（顶点最近会把长直边中点误吸附到端点） */
    var best = 0, bestD = Infinity, bestU = 0;
    for (var i = 1; i < pathPts.length; i++) {
      var ax = pathPts[i - 1][0], ay = pathPts[i - 1][1], bx = pathPts[i][0], by = pathPts[i][1];
      var dx = bx - ax, dy = by - ay;
      var len2 = dx * dx + dy * dy;
      var t = len2 > 1e-9 ? ((lx - ax) * dx + (ly - ay) * dy) / len2 : 0;
      t = t < 0 ? 0 : (t > 1 ? 1 : t);
      var px = ax + dx * t, py = ay + dy * t;
      var d = (px - lx) * (px - lx) + (py - ly) * (py - ly);
      if (d < bestD) {
        bestD = d;
        var segStart = pathCum[i - 1];
        bestU = (segStart + Math.sqrt(len2) * t) / pathTotal;
      }
    }
    return bestU;
  }
  function setPointer(clientX, clientY, active) {
    if (!active || !lastRect || !enabled || paused) { ptrActive = false; ptrTargetStrength = 0; return false; }
    ptrU = projectToPath(clientX, clientY);
    ptrActive = true;
    ptrTargetStrength = 1;
    return true;
  }
  function clearPointer() {
    ptrActive = false;
    ptrTargetStrength = 0;
  }

  function isStaticMode() {
    return mode === "solid" || mode === "halo" || mode === "glass";
  }

  function needsFrame() {
    if (mode === "legacy" || !enabled || paused) return false;
    if (effIntensity() <= 0.001 || ambient <= 0.005) return false;
    if (weatherMix !== weatherTarget) return true;
    if (mode === "solid" || mode === "halo") return dirty;
    if (mode === "glass") return dirty || Math.abs(ptrTargetStrength - ptrStrength) > 0.01;
    if (mode === "pointer") return ptrTargetStrength > 0.001 || Math.abs(ptrTargetStrength - ptrStrength) > 0.01;
    if (mode === "spark") return particles.length > 0 || sparkCarry > 0 || ptrActive;
    return true; /* rainbow / aurora / breath / duet / progress 为持续低频动画 */
  }

  function gauss(u, center, sigma) {
    var d = u - center;
    d = Math.abs(d);
    if (d > 0.5) d = 1 - d; /* 周期距离：接缝两侧连续 */
    var s = Math.max(1e-4, sigma);
    return Math.exp(-(d * d) / (2 * s * s));
  }

  function strokePath(ctx, colorAt, lineWidth) {
    var n = segmentCount();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (var i = 0; i < n; i++) {
      var u0 = i / n, u1 = (i + 1) / n;
      var midU = (u0 + u1) / 2;
      var pm = pathPointAt(midU);
      var p0 = pathPointAt(u0), p1 = pathPointAt(u1);
      var col = colorAt(midU, pm);
      if (!col || col[3] <= 0.004) continue;
      ctx.strokeStyle = col;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
    }
  }

  function draw(dt, force) {
    if (!canvas || !lastRect || paused || !enabled || mode === "legacy" || ambient <= 0.005 || effIntensity() <= 0.001) {
      if (lastDrew) { lastDrew = false; clearCanvas(); }
      if (weatherMix !== weatherTarget) weatherMix = weatherTarget;
      particles.length = 0;
      sparkCarry = 0;
      return false;
    }
    var safeDt = Math.min(0.08, Math.max(0.0005, dt || 0.016));
    tSec += safeDt * speed;
    /* 天气偏移平滑响应（~420ms）；静态／零预算由宿主就地贴色，不在这里拖动画账 */
    if (weatherMix !== weatherTarget) {
      var dir = weatherTarget > weatherMix ? 1 : -1;
      weatherMix += dir * Math.min(Math.abs(weatherTarget - weatherMix), safeDt * 2.4);
      if ((dir > 0 && weatherMix > weatherTarget) || (dir < 0 && weatherMix < weatherTarget)) weatherMix = weatherTarget;
    }
    /* 指针强度缓动（进入抬起、离开缓退） */
    var pStep = Math.min(1, Math.max(0.1, safeDt * 9));
    ptrStrength += (ptrTargetStrength - ptrStrength) * pStep;
    if (Math.abs(ptrTargetStrength - ptrStrength) < 0.01) ptrStrength = ptrTargetStrength;

    var ctx = null;
    try { ctx = canvas.getContext("2d"); } catch (e) { }
    if (!ctx || typeof ctx.clearRect !== "function") { return false; }
    /* 纯静态模式（halo／solid／glass 无指针动量）：稳定后零重绘——脏标与指针缓动都不在就不动笔 */
    if (isStaticMode() && !dirty && !force && Math.abs(ptrTargetStrength - ptrStrength) <= 0.01) {
      return false;
    }
    var dpr = Math.min(2, Math.max(1, Number(win.devicePixelRatio) || 1));
    var w = lastRect.width + PAD * 2, h = lastRect.height + PAD * 2;
    if (typeof ctx.setTransform === "function") ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    buildPath();

    var effA = effIntensity() * Math.min(1, ambient * 1.12) * (dark ? 0.95 : 0.8);
    var base = applySaturation(baseRgbNow());
    var lineW = clamp(widthPx, 1, 4);
    var spreadK = clamp(spread, 0, 24) / 24;
    var drew = false;
    var m = mode;

    if (m === "rainbow") {
      var hueShift = tSec * 0.09;
      strokePath(ctx, function (u) {
        var hue = fract(u + hueShift) * 360;
        return "hsla(" + Math.round(hue) + "," + Math.round(clamp(saturation, 0, 150)) + "%,62%," + (effA * 0.9).toFixed(3) + ")";
      }, lineW);
      if (spreadK > 0.02) {
        strokePath(ctx, function (u) {
          var hue = fract(u + hueShift) * 360;
          return "hsla(" + Math.round(hue) + "," + Math.round(clamp(saturation, 0, 150)) + "%,60%," + (effA * 0.16 * spreadK).toFixed(3) + ")";
        }, lineW + spreadK * 3.2);
      }
      drew = true;
    } else if (m === "aurora") {
      var cA = fract(tSec * 0.031), cB = fract(tSec * 0.023 + 0.5); /* 两条低频色带相位错开 */
      var sU = 0.10 + spreadK * 0.08;
      var hA = zuObsidianRgbToHsl(base)[0], hB = (hA + 45) % 360;
      strokePath(ctx, function (u) {
        var wA = gauss(u, cA, sU), wB = gauss(u, cB, sU * 1.25);
        var hue = wA >= wB ? hA : hB;
        var v = Math.max(wA, wB);
        return v <= 0.01 ? null : "hsla(" + Math.round(hue) + "," + Math.round(clamp(saturation, 0, 150)) + "%,58%," + (effA * v * 0.85).toFixed(3) + ")";
      }, lineW + 0.6);
      drew = true;
    } else if (m === "breath") {
      /* 固定色相平滑调亮度：整圈同相呼吸，不移动 */
      var bPhase = 0.5 + 0.5 * Math.sin(tSec * 1.7);
      var light = 0.40 + 0.24 * bPhase;
      strokePath(ctx, function () {
        return hsla(base, effA * (0.45 + 0.45 * bPhase), light - zuObsidianRgbToHsl(base)[2]);
      }, lineW);
      drew = true;
    } else if (m === "duet") {
      var dA = fract(tSec * 0.10), dB = fract(1 - tSec * 0.10);
      var dSigma = 0.045 + spreadK * 0.05;
      var hD = zuObsidianRgbToHsl(base)[0], hD2 = (hD + 180) % 360;
      strokePath(ctx, function (u) {
        var wA = gauss(u, dA, dSigma), wB = gauss(u, dB, dSigma);
        /* 相遇亮度钳制：加性叠加后封顶 */
        var v = Math.min(1, wA + wB);
        if (v <= 0.012) return null;
        var hue = wA >= wB ? hD : hD2;
        return "hsla(" + Math.round(hue) + "," + Math.round(clamp(saturation, 0, 150)) + "%,60%," + (effA * v).toFixed(3) + ")";
      }, lineW);
      drew = true;
    } else if (m === "pointer") {
      if (ptrStrength > 0.006) {
        var pSigma = 0.05 + spreadK * 0.05;
        strokePath(ctx, function (u) {
          var v = gauss(u, ptrU, pSigma) * ptrStrength;
          return v <= 0.012 ? null : hsla(base, effA * v, 0.06);
        }, lineW + 0.4);
        drew = true;
      }
    } else if (m === "spark") {
      /* 边缘粒子：切向运动、池限额（≤48）、只画在外侧 pad 环带内（不越入文字） */
      var maxP = Math.min(48, 12 + Math.round(clamp(spread, 0, 24) * 1.2));
      sparkCarry += safeDt * (5 + speed * 7);
      while (sparkCarry >= 1 && particles.length < maxP) {
        sparkCarry -= 1;
        var dirSign = Math.random() < 0.5 ? 1 : -1;
        particles.push({
          u: ptrActive ? fract(ptrU + (Math.random() - 0.5) * 0.06) : Math.random(),
          du: dirSign * (0.008 + Math.random() * 0.02),
          life: 0, maxLife: 1.4 + Math.random() * 1.6
        });
      }
      if (particles.length >= maxP) sparkCarry = Math.min(sparkCarry, 1);
      var sH = zuObsidianRgbToHsl(base)[0];
      for (var i = particles.length - 1; i >= 0; i--) {
        var pt = particles[i];
        pt.life += safeDt;
        pt.u = fract(pt.u + pt.du);
        if (pt.life >= pt.maxLife) { particles.splice(i, 1); continue; }
        var fade = Math.sin(Math.PI * (pt.life / pt.maxLife));
        var pos = pathPointAt(pt.u);
        var off = 1.6 + (i % 3) * 0.8; /* 恒为正值＝只向外侧偏移 */
        var px = pos.x + pos.nx * off, py = pos.y + pos.ny * off;
        ctx.fillStyle = "hsla(" + Math.round((sH + i * 4) % 360) + "," + Math.round(clamp(saturation, 0, 150)) + "%,64%," + (effA * fade * 0.9).toFixed(3) + ")";
        ctx.beginPath();
        ctx.arc(px, py, 1.1 + fade * 1.2, 0, Math.PI * 2);
        ctx.fill();
      }
      drew = particles.length > 0;
    } else if (m === "glass") {
      /* 液态玻璃折射：边缘法线 × 定向光的高光带（只模拟自身局部，不采集宿主像素） */
      var lx = -0.62, ly = -0.78;
      strokePath(ctx, function (u, p) {
        var normDot = clamp(p.nx * lx + p.ny * ly, 0, 1);
        var v = Math.pow(normDot, 1.7);
        if (ptrStrength > 0.01) v = Math.min(1, v + gauss(u, ptrU, 0.06) * 0.55 * ptrStrength);
        return v <= 0.02 ? null : "rgba(255,255,255," + (effA * v * 0.55).toFixed(3) + ")";
      }, lineW + 0.8);
      drew = true;
    } else if (m === "progress") {
      if (progress === null || typeof progress !== "number" || !(progress >= 0 && progress <= 1)) {
        /* 无可靠进度：不定长光段（总长 16% 周长游走），绝不造百分比 */
        var head = fract(tSec * 0.16), segLen = 0.16;
        strokePath(ctx, function (u) {
          var d = Math.abs(u - head);
          if (d > 0.5) d = 1 - d;
          if (d > segLen) return null;
          var v = Math.cos((d / segLen) * Math.PI * 0.5);
          return hsla(base, effA * v * 0.9, 0.04);
        }, lineW);
      } else {
        var done = clamp(progress, 0, 1);
        strokePath(ctx, function (u) {
          return u <= done ? hsla(base, effA * 0.95, 0.05) : hsla(base, effA * 0.12, 0);
        }, lineW);
      }
      drew = true;
    } else if (m === "halo") {
      /* 柔和静态光晕：三层同色渐弱描边；画完即稳定（needsFrame→false，零重绘） */
      var layers = [[lineW + spreadK * 6, 0.10], [lineW + spreadK * 3, 0.22], [lineW, 0.42]];
      for (var li = 0; li < layers.length; li++) {
        (function (lw, al) {
          strokePath(ctx, function () { return hsla(base, effA * al, 0.03); }, lw);
        })(layers[li][0], layers[li][1]);
      }
      drew = true;
    } else if (m === "solid") {
      /* 静态纯色边框：单色单描边，无阴影无动画 */
      strokePath(ctx, function () { return hsla(base, effA * 0.95, 0); }, lineW);
      drew = true;
    }

    if (drew) {
      frames++;
      lastDrew = true;
      dirty = false; /* 本帧已表达当前全部状态（含 force 的就地重绘）：静态模式由此收敛 */
    } else {
      lastDrew = false;
    }
    return drew;
  }

  function configure(cfg) {
    if (!cfg) return;
    if (cfg.mode) {
      var nextMode = String(cfg.mode);
      if (nextMode !== mode) {
        mode = nextMode;
        particles.length = 0;
        sparkCarry = 0;
        dirty = true;
        if (mode === "legacy" || mode === "off") clearCanvas();
      }
    }
    if (cfg.paletteId) paletteId = cfg.paletteId;
    if (cfg.paletteDef) paletteDef = cfg.paletteDef;
    if (typeof cfg.dark === "boolean") dark = cfg.dark;
    if (typeof cfg.ambient === "number") {
      var wasLive = ambient > 0.005;
      ambient = cfg.ambient;
      if (wasLive && ambient <= 0.005) { clearCanvas(); lastDrew = false; }
    }
    if (typeof cfg.enabled === "boolean") {
      enabled = cfg.enabled;
      if (!enabled) { clearPointer(); clearCanvas(); lastDrew = false; particles.length = 0; }
    }
    if (typeof cfg.paused === "boolean") {
      paused = cfg.paused;
      if (paused) { clearCanvas(); lastDrew = false; }
    }
    /* 五参数：生效＋边界钳制（0 强度直接清画布不驱动空循环） */
    if (typeof cfg.intensity === "number") {
      intensity = cfg.intensity;
      dirty = true;
      if (effIntensity() <= 0.001) { clearCanvas(); lastDrew = false; particles.length = 0; }
    }
    if (typeof cfg.width === "number") { widthPx = cfg.width; dirty = true; }
    if (typeof cfg.speed === "number") { speed = clamp(cfg.speed, 0.25, 2); dirty = true; }
    if (typeof cfg.spread === "number") { spread = cfg.spread; dirty = true; }
    if (typeof cfg.saturation === "number") { saturation = cfg.saturation; dirty = true; }
  }

  function setSemanticState(next) {
    if (!next || next === semantic) return;
    semantic = next;
    semanticAt = Date.now();
    if (isStaticMode()) dirty = true;
  }
  function setAiPhase(phase) {
    var p = phase && typeof phase === "string" ? phase : "idle";
    if (p === aiPhase) return;
    aiPhase = p;
    if (isStaticMode()) dirty = true;
  }
  function setRisk(level) {
    var v = level && typeof level === "string" ? level : "normal";
    if (v === riskLevel) return;
    riskLevel = v;
    if (isStaticMode()) dirty = true;
  }
  function setWeatherLight(kind, opts) {
    var k = ZU_OBSIDIAN_WEATHER_LIGHTS && ZU_OBSIDIAN_WEATHER_LIGHTS.indexOf(kind) >= 0 ? kind : "neutral";
    if (k === weatherLight) return false;
    weatherLight = k;
    weatherTarget = k === "neutral" ? 0 : 1;
    /* 纯静态模式任何策略档都就地贴色（X20：不因天气强制开启动画——一次重绘不是动画） */
    if (isStaticMode()) { weatherMix = weatherTarget; dirty = true; return false; }
    /* animate=false（静态策略／零预算／禁用）就地上色：直接贴合目标不留缓动账 */
    if (!opts || !opts.animate || !enabled || paused || ambient <= 0.005 || effIntensity() <= 0.001) {
      weatherMix = weatherTarget;
    }
    return weatherMix !== weatherTarget;
  }
  function setProgress(v) {
    /* 只接受可靠进度（0..1 有限数）；其余一律视为无数据 → 不定长光段 */
    progress = typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null;
    if (isStaticMode()) dirty = true;
  }
  /* 手动预览：相位名（idle/thinking/generating/tool/unknown）走相位通道（恢复真实相位），
   * 状态名（success/error/awaiting…）走语义通道；预览期间压住真实语义通道（sticky 态如
   * awaiting 不抢预览色），结束／到期一并恢复；统一 4s 兜底到期回落真实遥测。 */
  function endSemanticPreview() {
    if (previewIsPhase && savedPhase !== null) aiPhase = savedPhase;
    if (savedSemantic !== null) semantic = savedSemantic;
    savedPhase = null;
    savedSemantic = null;
    previewIsPhase = false;
    previewName = null;
    if (isStaticMode()) dirty = true;
  }
  function setSemanticPreview(name) {
    if (name === null || name === undefined) { endSemanticPreview(); return; }
    var n = String(name);
    if (!previewName && savedSemantic === null && semantic !== "idle") savedSemantic = semantic;
    if (n === "idle" || n === "thinking" || n === "generating" || n === "tool" || n === "unknown") {
      previewIsPhase = true;
      if (savedPhase === null) savedPhase = aiPhase;
      aiPhase = n;
      if (savedSemantic !== null) semantic = "idle";
    } else {
      previewIsPhase = false;
      semantic = n;
      semanticAt = Date.now();
    }
    previewName = n;
    semanticAt = Date.now();
    if (isStaticMode()) dirty = true;
  }

  function dispose() {
    clearPointer();
    particles.length = 0;
    sparkCarry = 0;
    clearCanvas();
    lastDrew = false;
    if (canvas && typeof canvas.remove === "function") canvas.remove();
    canvas = null;
    hostEl = null;
    pathPts = null;
    pathCum = null;
    pathKey = "";
    mounted = false;
    dirty = true;
  }

  return {
    syncGeometry: syncGeometry,
    setPointer: setPointer,
    clearPointer: clearPointer,
    setSemanticState: setSemanticState,
    setAiPhase: setAiPhase,
    setRisk: setRisk,
    setWeatherLight: setWeatherLight,
    setProgress: setProgress,
    setSemanticPreview: setSemanticPreview,
    configure: configure,
    needsFrame: needsFrame,
    draw: draw,
    dispose: dispose,
    isStaticMode: isStaticMode,
    info: function () {
      return {
        mode: mode,
        mounted: mounted,
        frames: frames,
        enabled: enabled,
        paused: paused,
        particles: particles.length,
        pathPts: pathPts ? pathPts.length : 0,
        pathTotal: Math.round(pathTotal * 100) / 100,
        semantic: effSemantic(),
        aiPhase: aiPhase,
        risk: riskLevel,
        weatherLight: weatherLight,
        weatherMix: Math.round(weatherMix * 1000) / 1000,
        progress: progress,
        preview: previewName,
        ptrU: Math.round(ptrU * 10000) / 10000,
        ptrStrength: Math.round(ptrStrength * 1000) / 1000,
        sparkU: particles.length > 0 ? Math.round(particles[particles.length - 1].u * 10000) / 10000 : null,
        sparkDir: particles.length > 0 ? Math.sign(particles[particles.length - 1].du) : null,
        t: Math.round(tSec * 1000) / 1000,
        params: {
          intensity: intensity,
          width: widthPx,
          speed: speed,
          spread: spread,
          saturation: saturation
        }
      };
    }
  };
}
