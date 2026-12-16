function zuThemePaintSnowThumbnail(canvas) {
  var seed = 42, ctx = canvas.getContext("2d");
  var scene = zuSnowCreateSimulation({ width: 240, height: 96, maxDepth: 10, preview: true,
    rng: function () { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; },
    surfaces: [{ id: "thumbnail", epoch: 0, x0: 0, x1: 240, top: 0, baseY: 96, legal: true }] });
  scene.configure({ density: 340, flakeSize: 1.35, wind: 0, busy: false });
  scene.seedStatic();
  ctx.setTransform(canvas.width / 240, 0, 0, canvas.height / 96, 0, 0);
  ctx.clearRect(0, 0, 240, 96);
  zuThemePaintSnow(ctx, scene.snapshot(), false);
}

function zuThemeHexRgb(hex) {
  if (typeof hex !== "string" || hex.length < 7 || hex[0] !== "#") return [255, 255, 255];
  return [parseInt(hex.slice(1, 3), 16) || 0, parseInt(hex.slice(3, 5), 16) || 0, parseInt(hex.slice(5, 7), 16) || 0];
}
function zuThemeRgba(hex, alpha) {
  var base = typeof hex === "string" && hex.length >= 7 && hex[0] === "#" ? hex.slice(0, 7) : ZU_TOKENS.scene["env-snow-crystal"];
  var aa = Math.round(Math.max(0, Math.min(1, alpha)) * 255).toString(16).padStart(2, "0");
  return base + aa;
}
function zuThemeMix(hexA, hexB, t) {
  var a = zuThemeHexRgb(hexA), b = zuThemeHexRgb(hexB);
  var ch = function (i) { return Math.round(a[i] + (b[i] - a[i]) * t).toString(16).padStart(2, "0"); };
  return "#" + ch(0) + ch(1) + ch(2);
}
function zuThemeBrighten(hex, whiteFraction) {
  var a = zuThemeHexRgb(hex);
  var ch = function (i) { return Math.round(a[i] + (255 - a[i]) * whiteFraction).toString(16).padStart(2, "0"); };
  return "#" + ch(0) + ch(1) + ch(2);
}

function zuThemePaintSnow(ctx, snapshot, light) {
  /* Volume-shaded snow pile fallback: mild [1,4,6,4,1]/16 smoothing, neutral cool-white
   * vertical gradient and soft interior contact shading (no shifted underside shadow or gold rim). */
  var bodyColor = ZU_TOKENS.scene["env-snow-crystal"];
  var shadeColor = ZU_TOKENS.scene["env-snow-ground"];
  var rimColor = ZU_TOKENS.scene["env-sun"];
  var pureWhite = zuThemeBrighten(bodyColor, 0.94);
  var coolMid = zuThemeMix(bodyColor, pureWhite, light ? 0.62 : 0.48);
  var coolBot = ZU_TOKENS.scene["env-rain"] ? zuThemeMix(shadeColor, ZU_TOKENS.scene["env-rain"], light ? 0.32 : 0.44) : shadeColor;
  var hasGrad = typeof ctx.createRadialGradient === "function";
  var hasLinGrad = typeof ctx.createLinearGradient === "function";
  snapshot.piles.forEach(function (pile) {
    function strip(left, right, base) {
      if (!(right > left)) return;
      var first = 0, end = pile.heights.length;
      while (first < end && pile.binEdges && pile.binEdges[first][1] <= left) first++;
      while (end > first && pile.binEdges && pile.binEdges[end - 1][0] >= right) end--;
      if (end <= first) return;
      var idx = first;
      while (idx < end) {
        while (idx < end && !(pile.heights[idx] > 0.02)) idx++;
        if (idx >= end) break;
        var segS = idx;
        while (idx < end && pile.heights[idx] > 0.02) idx++;
        var segE = idx, n = segE - segS, maxH = 0;
        var xs = [], ys = [];
        for (var r = 0; r < n; r++) {
          var raw = pile.heights[segS + r];
          var wSum = 0, vSum = 0, kern = [1, 4, 6, 4, 1];
          for (var k = -2; k <= 2; k++) {
            var jj = r + k;
            if (jj < 0 || jj >= n) continue;
            wSum += kern[k + 2]; vSum += pile.heights[segS + jj] * kern[k + 2];
          }
          var sm = raw * 0.65 + (wSum > 0 ? vSum / wSum : raw) * 0.35;
          var bl = pile.binEdges ? pile.binEdges[segS + r][0] : pile.x0 + (segS + r) * pile.binWidth;
          var br = pile.binEdges ? pile.binEdges[segS + r][1] : Math.min(right, bl + pile.binWidth);
          xs.push(Math.max(left, Math.min(right, (bl + br) * 0.5)));
          ys.push(sm);
          if (sm > maxH) maxH = sm;
        }
        if (!(maxH > 0.02)) continue;
        var xStart = Math.max(left, pile.binEdges ? pile.binEdges[segS][0] : pile.x0 + segS * pile.binWidth);
        var xEnd = Math.min(right, pile.binEdges ? pile.binEdges[segE - 1][1] : pile.x0 + segE * pile.binWidth);
        if (hasLinGrad) {
          var lg = ctx.createLinearGradient(0, base - maxH, 0, base);
          lg.addColorStop(0, pureWhite);
          lg.addColorStop(0.55, coolMid);
          lg.addColorStop(1, coolBot);
          ctx.fillStyle = lg;
        } else ctx.fillStyle = coolMid;
        ctx.globalAlpha = 0.96;
        ctx.beginPath(); ctx.moveTo(xStart, base);
        if (segS === first) ctx.lineTo(xStart, base - ys[0]);
        for (var j = 0; j < n; j++) {
          var px = xs[j], py = base - ys[j];
          if (j === 0 && segS > first && typeof ctx.quadraticCurveTo === "function") ctx.quadraticCurveTo(xStart, py, px, py);
          else if (j > 0 && typeof ctx.quadraticCurveTo === "function") {
            var mx = (xs[j - 1] + px) * 0.5, my = (base - ys[j - 1] + py) * 0.5;
            ctx.quadraticCurveTo(xs[j - 1], base - ys[j - 1], mx, my);
          } else ctx.lineTo(px, py);
        }
        ctx.lineTo(xs[n - 1], base - ys[n - 1]);
        if (segE === end) ctx.lineTo(xEnd, base - ys[n - 1]);
        ctx.lineTo(xEnd, base); ctx.closePath(); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    if (pile.baseProfile && !pile.raised) {
      /* Per-bin real base profile (rounded capsule/composer, occluded ground gap). */
      var idxP = 0, all = pile.heights.length;
      while (idxP < all) {
        while (idxP < all && !(pile.heights[idxP] > 0.02)) idxP++;
        if (idxP >= all) break;
        var sP = idxP;
        while (idxP < all && pile.heights[idxP] > 0.02) idxP++;
        var eP = idxP, maxH = 0;
        /* 2.1 A05-01：顶线与 strip() 同款 [1,4,6,4,1] 低通＋0.65/0.35 混合＋二次中点曲线——
         * 旧实现逐 bin 直角阶梯（baseProfile 分支恒走、strip() 平滑成死代码），预览/回退后端
         * 剪影与 GPU 后端（PCHIP）视觉漂移。物理 heights 只读不写，语义零变化。 */
        var nP = eP - sP, xsP = [], ysP = [];
        for (var q = 0; q < nP; q++) {
          var rawH = pile.heights[sP + q];
          var wSum = 0, vSum = 0, kern = [1, 4, 6, 4, 1];
          for (var k = -2; k <= 2; k++) {
            var jj = q + k;
            if (jj < 0 || jj >= nP) continue;
            wSum += kern[k + 2]; vSum += pile.heights[sP + jj] * kern[k + 2];
          }
          var sm = rawH * 0.65 + (wSum > 0 ? vSum / wSum : rawH) * 0.35;
          xsP.push((pile.binEdges[sP + q][0] + pile.binEdges[sP + q][1]) * 0.5);
          ysP.push(sm);
          if (sm > maxH) maxH = sm;
        }
        if (!(maxH > 0.02)) continue;
        var hasLin = typeof ctx.createLinearGradient === "function";
        var lgP = hasLin ? ctx.createLinearGradient(0, pile.baseY - maxH, 0, pile.baseY) : null;
        if (lgP) { lgP.addColorStop(0, pureWhite); lgP.addColorStop(0.55, coolMid); lgP.addColorStop(1, coolBot); ctx.fillStyle = lgP; }
        else ctx.fillStyle = coolMid;
        ctx.globalAlpha = 0.96;
        ctx.beginPath();
        ctx.moveTo(pile.binEdges[sP][0], pile.baseProfile[sP]);
        for (var t = 0; t < nP; t++) {
          var pxP = xsP[t], pyP = pile.baseProfile[sP + t] - ysP[t];
          if (t === 0) ctx.lineTo(pxP, pyP);
          else if (typeof ctx.quadraticCurveTo === "function") {
            var mxP = (xsP[t - 1] + pxP) * 0.5;
            var myP = (pile.baseProfile[sP + t - 1] - ysP[t - 1] + pyP) * 0.5;
            ctx.quadraticCurveTo(xsP[t - 1], pile.baseProfile[sP + t - 1] - ysP[t - 1], mxP, myP);
          } else ctx.lineTo(pxP, pyP);
        }
        ctx.lineTo(pile.binEdges[eP - 1][1], pile.baseProfile[eP - 1] - ysP[nP - 1]);
        for (var u = eP - 1; u >= sP; u--) ctx.lineTo(pile.binEdges[u][1], pile.baseProfile[u]);
        ctx.closePath(); ctx.fill();
      }
      ctx.globalAlpha = 1;
      return;
    }
    if (!pile.raised) { strip(pile.x0, pile.x1, pile.baseY); return; }
    var left = Math.max(pile.x0, Math.min(pile.x1, pile.raised.left));
    var right = Math.max(pile.x0, Math.min(pile.x1, pile.raised.right));
    strip(pile.x0, left, pile.baseY); strip(left, right, pile.raised.y); strip(right, pile.x1, pile.baseY);
  });
  /* SnowTale layers carry their own alpha; Canvas2D y is top-down so hNorm = 1 - y/height. */
  var layerAlpha = [[0.36, 0.56], [0.65, 0.85], [0.88, 1.0]];
  var snow = ZU_TOKENS.scene["env-snow-crystal"], gold = ZU_TOKENS.scene["env-sun"];
  var crystalWhite = zuThemeMix(snow, pureWhite, 0.82);
  var clock = Number.isFinite(snapshot.clock) ? snapshot.clock : 0;
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  snapshot.flakes.forEach(function (flake) {
    var viewportHeight = snapshot.viewport && Number.isFinite(snapshot.viewport.height) ? snapshot.viewport.height : 745;
    var hNorm = Math.max(0, Math.min(1, 1 - flake.y / viewportHeight));
    var fade = 0.45 + 0.55 * Math.min(1, hNorm / 0.75);
    /* node.size is the full texture width; the texture is 96 units wide and
     * the six arms reach 0.45*96 = 43.2 units from the centre. */
    var x = flake.x, y = flake.y, size = (flake.visualRadius || flake.radius) * fade;
    var arm = size * 0.45;
    var alphaRange = layerAlpha[flake.layer] || layerAlpha[2];
    var alpha = ((alphaRange[0] + alphaRange[1]) / 2) * fade;
    if (flake.sparkle) {
      /* SnowTale makeSparkleFlakeTexture: golden radial glow, six arms with
       * two V-chevrons each, then a near-white core. */
      var tw = Number.isFinite(snapshot.clock) ? (0.62 + 0.38 * Math.sin(clock * 4.2 + (flake.phase || 0) * 3)) : 1;
      var glowR = size * 0.34;
      if (hasGrad) {
        var gg = ctx.createRadialGradient(x, y, 0, x, y, glowR);
        gg.addColorStop(0, zuThemeRgba(gold, 0.55));
        gg.addColorStop(1, zuThemeRgba(gold, 0));
        ctx.globalAlpha = alpha * tw;
        ctx.fillStyle = gg;
      } else {
        ctx.globalAlpha = alpha * 0.65;
        ctx.fillStyle = gold;
      }
      ctx.beginPath(); ctx.arc(x, y, glowR, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = Math.min(1, alpha * tw + 0.18);
      ctx.strokeStyle = crystalWhite;
      ctx.lineWidth = Math.max(0.95, size * 0.0354);   /* 3.4 / 96 */
      var rot = Number.isFinite(flake.rotation) ? flake.rotation : 0;
      ctx.beginPath();
      for (var armIndex = 0; armIndex < 6; armIndex++) {
        var angle = rot + armIndex * Math.PI / 3, cos = Math.cos(angle), sin = Math.sin(angle);
        ctx.moveTo(x, y); ctx.lineTo(x + cos * arm, y + sin * arm);
        /* inner V at 20% and outer V at 33%, spread +-0.924 rad, length 11%/9.5% */
        var chevrons = [[0.20, 0.11], [0.33, 0.095]];
        for (var chevron = 0; chevron < 2; chevron++) {
          var frac = chevrons[chevron][0], len = chevrons[chevron][1];
          var bx = x + cos * size * frac, by = y + sin * size * frac;
          for (var side = -1; side <= 1; side += 2) {
            var ba = angle + side * (Math.PI / 3.4);
            ctx.moveTo(bx, by); ctx.lineTo(bx + Math.cos(ba) * size * len, by + Math.sin(ba) * size * len);
          }
        }
      }
      ctx.stroke();
      ctx.globalAlpha = Math.min(1, alpha * tw + 0.22);
      ctx.fillStyle = pureWhite;
      ctx.beginPath(); ctx.arc(x, y, size * 0.054, 0, Math.PI * 2); ctx.fill();   /* 5.2 / 96 */
    } else {
      /* SnowTale makeFlakeTexture: soft warm-white radial glow fading to 0 at edge. */
      if (hasGrad) {
        var sr = Math.max(1.8, size * 0.34);
        var sg = ctx.createRadialGradient(x, y, 0, x, y, sr);
        sg.addColorStop(0, zuThemeRgba(pureWhite, 1));
        sg.addColorStop(0.32, zuThemeRgba(crystalWhite, 0.72));
        sg.addColorStop(0.62, zuThemeRgba(gold, 0.18));
        sg.addColorStop(1, zuThemeRgba(gold, 0));
        ctx.globalAlpha = alpha * 0.92;
        ctx.fillStyle = sg;
        ctx.beginPath(); ctx.arc(x, y, sr, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.globalAlpha = alpha * 0.9;
        ctx.fillStyle = snow;
        ctx.beginPath(); ctx.arc(x, y, Math.max(0.6, size * 0.12), 0, Math.PI * 2); ctx.fill();
      }
    }
  });
  ctx.globalAlpha = 1;
}

function zuThemePaintPlow(ctx, style, dir, waveMass) {
  /* SnowTale makeSnowplow: sprite space x -35..39, y 0..36, nose to +x, y up.
   * dir = -1 mirrors X so the blade leads left while ctx.scale stays positive. */
  var scene = ZU_TOKENS.scene, colors = ZU_TOKENS.color;
  var storm = scene["env-cloud-storm"], moon = scene["env-moon"] || scene["env-fog"] || storm;
  var snow = scene["env-snow-crystal"], glass = scene["env-splash"] || scene["env-frost-line"] || snow;
  var red = colors["c-danger"].fallback, green = colors["c-success"].fallback;
  var palette = style === "christmas" ? { body: red, trim: scene["env-sun"], accent: green, beacon: scene["env-sun"], blade: scene["env-sun-dawn"], edge: scene["env-sun-dusk"] } :
    style === "gingerbread" ? { body: scene["env-sun-dusk"], trim: snow, accent: red, beacon: red, blade: snow, edge: red } :
    style === "ice" ? { body: scene["env-rain"], trim: scene["env-frost"], accent: scene["env-rain"], beacon: snow, blade: scene["env-frost-line"] || scene["env-frost"], edge: scene["env-frost"] } :
    { body: scene["env-sun"], trim: scene["env-sun-dusk"], accent: storm, beacon: colors["c-warning"].fallback, blade: moon, edge: storm };
  var tire = storm, hub = moon;
  var now = Date.now();
  /* engine vibration y +0.8 / -0.8, 0.09s each; wheel turn 0.45s per revolution */
  var bounce = Math.floor(now / 90) % 2 ? 0.8 : -0.8, spin = (now % 450) / 450 * Math.PI * 2;
  var mirror = dir === -1 ? -1 : 1;
  function X(v) { return v * mirror; }
  function Y(v) { return -v + bounce; }
  function fill(color) { ctx.fillStyle = color; ctx.fill(); }
  function roundRect(cx, cy, w, h, r, color) {
    var l = X(cx) - w / 2, t = Y(cy + h / 2), rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    if (ctx.roundRect) { ctx.roundRect(l, t, w, h, rr); }
    else {
      ctx.moveTo(l + rr, t); ctx.lineTo(l + w - rr, t); ctx.arc(l + w - rr, t + rr, rr, -Math.PI / 2, 0);
      ctx.lineTo(l + w, t + h - rr); ctx.arc(l + w - rr, t + h - rr, rr, 0, Math.PI / 2);
      ctx.lineTo(l + rr, t + h); ctx.arc(l + rr, t + h - rr, rr, Math.PI / 2, Math.PI);
      ctx.lineTo(l, t + rr); ctx.arc(l + rr, t + rr, rr, Math.PI, Math.PI * 1.5); ctx.closePath();
    }
    fill(color);
  }
  function circle(cx, cy, r, color, alpha) {
    ctx.globalAlpha = alpha === undefined ? 1 : alpha;
    ctx.beginPath(); ctx.arc(X(cx), Y(cy), r, 0, Math.PI * 2); fill(color); ctx.globalAlpha = 1;
  }
  function quad(cx, cy, x, y) { if (ctx.quadraticCurveTo) ctx.quadraticCurveTo(X(cx), Y(cy), X(x), Y(y)); else ctx.lineTo(X(x), Y(y)); }
  ctx.save();
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  if (style === "ice") ctx.strokeStyle = palette.trim, ctx.lineWidth = 3.2;
  else { ctx.lineWidth = 0.8; ctx.strokeStyle = palette.edge; }

  /* Cargo load: gifts on Santa Red, snow mound on the others */
  if (style === "christmas") {
    roundRect(-24, 27, 11, 10, 1.5, green);
    roundRect(-24, 27, 2.5, 10, 0, palette.trim);
    roundRect(-11, 28, 12, 12, 1.5, palette.trim);
    roundRect(-11, 28, 2.5, 12, 0, palette.body);
  } else {
    ctx.beginPath(); ctx.moveTo(X(-32), Y(24)); quad(-18, 31, -4, 24); ctx.closePath(); fill(snow);
  }

  /* Rear bed */
  roundRect(-18, 16, 32, 16, 3.5, palette.body);
  if (style === "gingerbread") {
    [-27, -19, -11].forEach(function (sx) {
      ctx.save(); ctx.translate(X(sx), Y(13)); if (ctx.rotate) ctx.rotate(0.38);
      roundRect(0, 0, 3.5, 9, 1, palette.accent); ctx.restore();
    });
    roundRect(-18, 23, 32, 3, 1.5, palette.trim);
    [-26, -18, -10].forEach(function (cx) { circle(cx, 20, 1.8, cx === -18 ? green : palette.accent); });
  } else if (style === "christmas") {
    roundRect(-18, 16, 32, 3, 1.2, palette.trim);
    ctx.strokeStyle = palette.accent; ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.arc(X(-18), Y(16), 4.5, 0, Math.PI * 2); ctx.stroke();
    circle(-18, 20, 1.3, palette.body);
  } else if (style === "ice") {
    roundRect(-18, 16, 32, 3.5, 1.5, palette.trim);
    [-25, -18, -11].forEach(function (sx) { circle(sx, 16, 1.6, snow); });
  } else {
    [-27, -19, -11].forEach(function (sx) {
      ctx.save(); ctx.translate(X(sx), Y(13)); if (ctx.rotate) ctx.rotate(0.38);
      roundRect(0, 0, 3.5, 9, 1, palette.accent); ctx.restore();
    });
  }

  /* Cab */
  roundRect(11, 19, 24, 22, 4.5, palette.body);
  roundRect(11, 29.2, 23, 3.5, 1.7, palette.trim);
  roundRect(15, 22, 12, 10, 2, glass);

  /* Roof beacon */
  var phase = (now % 520) / 520;
  circle(12, 33.5, 6.5, palette.beacon, 0.16 + 0.79 * (phase < 0.5 ? phase * 2 : 2 - phase * 2));
  roundRect(12, 32.5, 5.5, 4.2, 1.5, palette.beacon);

  /* Chassis / runners */
  if (style === "ice") {
    ctx.strokeStyle = palette.trim; ctx.lineWidth = 3.2;
    ctx.beginPath(); ctx.moveTo(X(-35), Y(2)); ctx.lineTo(X(24), Y(2)); quad(30, 2, 31, 8); ctx.stroke();
    [-20, 14].forEach(function (sx) { roundRect(sx, 5, 3, 6, 1, palette.trim); });
  } else {
    roundRect(-4, 7, 60, 5, 2, storm);
    [-20, 14].forEach(function (wx) {
      circle(wx, 5.5, 5.5, tire);
      circle(wx, 5.5, 2.3, hub);
      ctx.save(); ctx.translate(X(wx), Y(5.5)); if (ctx.rotate) ctx.rotate(-spin);
      roundRect(0, 0, 3.5, 1, 0, tire); ctx.restore();
    });
  }

  /* Front plow arm & curved blade */
  roundRect(28, 6, 14, 3.5, 1.5, palette.edge);
  ctx.beginPath(); ctx.moveTo(X(32), Y(18)); quad(34, 7, 39, 0.5); ctx.lineTo(X(35), Y(0.5));
  quad(31, 7, 29, 17); ctx.closePath(); fill(palette.blade);
  ctx.strokeStyle = palette.edge; ctx.lineWidth = 0.8; ctx.stroke();
  /* SnowTale growing snow ridge wave right ahead of the blade */
  var wm = Number.isFinite(waveMass) ? waveMass : 0;
  if (wm > 0.6) {
    var ww = 18 + wm * 1.5, wh = 5 + wm * 0.72;
    ctx.beginPath(); ctx.moveTo(X(37), Y(0));
    quad(37 + 0.15 * ww, 0.9 * wh, 37 + 0.45 * ww, wh);
    quad(37 + 0.78 * ww, 0.65 * wh, 37 + ww, 0);
    ctx.closePath();
    ctx.globalAlpha = 0.97; fill(snow);
    ctx.globalAlpha = 0.7; ctx.strokeStyle = scene["env-snow-ground"]; ctx.lineWidth = 0.6; ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

/* One owned, clipped Canvas2D surface; no work is scheduled before mount. */
function zuThemeCreateRenderer(opts) {
  var canvas = null, ctx = null, host = null, frame = null, epoch = 0, lastTime = null, lastDraw = null;
  var disposed = false, active = false, longFrames = 0, bindings = [], animationTime = 0;
  var drawnFrames = 0, particles = 0, objects = 0, backingPixels = 0, regions = 0;
  var failedModules = Object.create(null);
  function paintModule(name, paint, snapshot, light) {
    if (failedModules[name]) return;
    ctx.save();
    try { paint(snapshot, light); }
    catch (error) { failedModules[name] = true; }
    finally { ctx.restore(); }
  }
  function validHost(value) {
    if (!value || value.visible !== true || value.focused !== true || !value.viewport ||
        !Number.isFinite(value.viewport.width) || !Number.isFinite(value.viewport.height) ||
        value.viewport.width <= 0 || value.viewport.height <= 0 || value.viewport.width > 1000000 || value.viewport.height > 1000000 ||
        !Array.isArray(value.surfaces) || !value.surfaces.length || value.surfaces.length > 16 ||
        (value.appearance !== "light" && value.appearance !== "dark")) return false;
    /* 复审：滚动后的承载面允许部分越出视口（timeline 横滚、输入框滚动），只要与视口相交
     * 即为合法承载——完全出界的面不产生可见绘制（ctx clip 兜底）。物理坐标仍由快照原样
     * 传给物理层，渲染端不做裁剪改写。 */
    return value.surfaces.every(function (surface) {
      var r = surface && surface.rect;
      return !!r && [r.x, r.y, r.width, r.height].every(Number.isFinite) &&
        r.width > 0 && r.height > 0 &&
        r.x < value.viewport.width && r.x + r.width > 0 &&
        r.y < value.viewport.height && r.y + r.height > 0;
    });
  }
  function visible() {
    try { return !!opts.document && opts.document.visibilityState === "visible"; }
    catch (e) { return false; }
  }
  function park() {
    active = false; epoch++; lastTime = null; lastDraw = null;
    if (frame !== null) { try { opts.window.cancelAnimationFrame(frame); } catch (e) { } frame = null; }
    try { opts.simulation.park(); } catch (e) { }
  }
  function dispose() {
    if (disposed) return;
    disposed = true; park();
    while (bindings.length) {
      var binding = bindings.pop();
      try { binding[0].removeEventListener(binding[1], binding[2]); } catch (e) { }
    }
    if (canvas) { try { canvas.remove(); } catch (e) { } }
    canvas = null; ctx = null; host = null;
  }
  function draw() {
    var snapshot = opts.simulation.drawSnapshot ? opts.simulation.drawSnapshot() : opts.simulation.snapshot(), light = host.appearance === "light";
    var w = host.viewport.width, h = host.viewport.height;
    var pureWhite = zuThemeBrighten(ZU_TOKENS.scene["env-snow-crystal"], 0.92);
    var hasGrad = typeof ctx.createRadialGradient === "function";
    function paintSnowball(bx, by, br, brot) {
      if (hasGrad) {
        var g = ctx.createRadialGradient(bx - br * 0.24, by - br * 0.28, 0, bx, by, br * 1.1);
        g.addColorStop(0, pureWhite);
        g.addColorStop(0.55, ZU_TOKENS.scene["env-snow-crystal"]);
        g.addColorStop(1, zuThemeMix(ZU_TOKENS.scene["env-snow-ground"], ZU_TOKENS.scene["env-rain"], 0.45));
        ctx.fillStyle = g;
      } else {
        ctx.fillStyle = ZU_TOKENS.scene["env-snow-crystal"];
      }
      ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fill();
      if (hasGrad && br >= 5) {
        ctx.save(); ctx.translate(bx, by); ctx.rotate(brot || 0);
        ctx.fillStyle = zuThemeMix(ZU_TOKENS.scene["env-snow-ground"], ZU_TOKENS.scene["env-rain"], 0.55);
        for (var sp = 0; sp < 7; sp++) {
          var sa = sp * 2.399, sr = br * (0.25 + (sp % 3) * 0.22);
          ctx.globalAlpha = 0.28 + (sp % 2) * 0.14;
          ctx.beginPath(); ctx.arc(Math.cos(sa) * sr, Math.sin(sa) * sr, Math.max(0.7, br * 0.075), 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore(); ctx.globalAlpha = 1;
      }
    }
    ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.save(); ctx.beginPath();
    host.surfaces.forEach(function (surface) {
      var r = surface.rect, step = surface.raised;
      if (!step) { ctx.rect(r.x, r.y, r.width, r.height); return; }
      var left = Math.max(r.x, Math.min(r.x + r.width, step.left)), right = Math.min(r.x + r.width, Math.max(r.x, step.right));
      ctx.rect(r.x, r.y, left - r.x, r.height);
      var raisedTop = Math.min(r.y, step.y - 48);
      ctx.rect(left, raisedTop, right - left, Math.max(0, step.y - raisedTop));
      ctx.rect(right, r.y, r.x + r.width - right, r.height);
    });
    ctx.clip();
    zuThemePaintSnow(ctx, snapshot, light);
    if (snapshot.glints && snapshot.glints.length) paintModule("glints", drawGlints, snapshot, light);
    ctx.restore();   /* 解除表面裁剪：以下所有前景角色允许完整伸出表面（雪人礼帽、伙伴头顶、鹿角、树尖、雪橇），不被齐头截断或胶囊挖洞 */
    snapshot.balls.forEach(function (ball) { paintSnowball(ball.x, ball.y, ball.radius, ball.rotation); });
    if (snapshot.gifts && snapshot.gifts.length) paintModule("gifts", drawGifts, snapshot, light);
    if (snapshot.buddies && snapshot.buddies.length) paintModule("buddies", drawBuddies, snapshot, light);
    if (snapshot.cannons && snapshot.cannons.length) paintModule("cannons", drawCannons, snapshot, light);
    if (snapshot.parachutes && snapshot.parachutes.length) paintModule("parachutes", drawParachutes, snapshot, light);
    if (snapshot.clumps && snapshot.clumps.length) paintModule("clumps", drawClumps, snapshot, light);
    if (snapshot.sparkles && snapshot.sparkles.length) paintModule("sparkles", drawSparkles, snapshot, light);
    if (snapshot.bursts && snapshot.bursts.length) paintModule("bursts", drawBursts, snapshot, light);
    if (snapshot.prizes && snapshot.prizes.length) paintModule("prizes", drawPrizes, snapshot, light);
    if (snapshot.auroras && snapshot.auroras.length) paintModule("auroras", drawAuroras, snapshot, light);
    if (snapshot.meteors && snapshot.meteors.length) paintModule("meteors", drawMeteors, snapshot, light);
    if (snapshot.trees && snapshot.trees.length) paintModule("trees", drawTrees, snapshot, light);
    if (snapshot.sleigh) paintModule("sleigh", drawSleigh, snapshot, light);
    if (snapshot.plow || snapshot.plowExit) paintModule("plow", drawPlow, snapshot, light);
    snapshot.snowmen.forEach(function (man) {
      ctx.save();
      var radii = man.masses.map(function (mass) { return Math.sqrt(mass / (Math.PI * 0.7)); });
      if (man.wobbleT > 0) {
        ctx.translate(man.x, man.bottomY + radii[0]);
        ctx.rotate(Math.sin(man.wobbleT * 24) * 0.1 * (man.wobbleT / 0.45));
        ctx.translate(-man.x, -(man.bottomY + radii[0]));
      }
      var ys = [], y = man.bottomY, previous = 0;
      radii.forEach(function (radius, index) {
        if (index) y -= previous + radius * 0.82;
        ys.push(y); previous = radius;
      });
      /* Base, body, head 3D balls with 18% SnowTale overlap */
      radii.forEach(function (radius, index) { paintSnowball(man.x, ys[index], radius, index * 1.1); });
      var dark = ZU_TOKENS.scene["env-cloud-storm"];
      var wood = zuThemeMix(ZU_TOKENS.scene["env-sun-dusk"], dark, 0.55);
      var red = ZU_TOKENS.color["c-danger"].fallback;
      if (radii.length >= 2) {
        var B = radii[1], by = ys[1];
        /* Forked wooden stick arms */
        ctx.strokeStyle = wood; ctx.lineWidth = Math.max(1.2, B * 0.09); ctx.lineCap = "round";
        [-1, 1].forEach(function (sx) {
          ctx.beginPath(); ctx.moveTo(man.x + sx * B * 0.85, by - B * 0.15); ctx.lineTo(man.x + sx * B * 1.75, by - B * 0.65);
          ctx.moveTo(man.x + sx * B * 1.4, by - B * 0.45); ctx.lineTo(man.x + sx * B * 1.55, by - B * 0.85); ctx.stroke();
        });
        /* 3 coal buttons */
        ctx.fillStyle = dark;
        for (var btn = 0; btn < 3; btn++) {
          ctx.beginPath(); ctx.arc(man.x, by - B * (0.35 - 0.33 * btn), Math.max(0.8, B * 0.07), 0, Math.PI * 2); ctx.fill();
        }
      }
      var R = radii[radii.length - 1], hy = ys[ys.length - 1];
      /* Red scarf + tilted hanging tail */
      ctx.fillStyle = red;
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") ctx.roundRect(man.x - R * 0.85, hy + R * 0.68, R * 1.7, Math.max(1.5, R * 0.3), R * 0.12);
      else ctx.rect(man.x - R * 0.85, hy + R * 0.68, R * 1.7, Math.max(1.5, R * 0.3));
      ctx.fill();
      ctx.save(); ctx.translate(man.x + R * 0.44, hy + R * 0.9); if (ctx.rotate) ctx.rotate(-0.15);
      ctx.fillStyle = red;
      ctx.fillRect(-R * 0.14, 0, Math.max(1.2, R * 0.28), Math.max(2, R * 0.72));
      ctx.restore();
      /* Coal eyes & 5-dot smile */
      ctx.fillStyle = dark;
      for (var eye = -1; eye <= 1; eye += 2) {
        ctx.beginPath(); ctx.arc(man.x + eye * R * 0.3, hy - R * 0.22, Math.max(0.9, R * 0.09), 0, Math.PI * 2); ctx.fill();
      }
      for (var sm = 0; sm < 5; sm++) {
        var sa = Math.PI * (0.2 + 0.15 * sm);
        ctx.beginPath(); ctx.arc(man.x + Math.cos(sa) * R * 0.42, hy + Math.sin(sa) * R * 0.42 + R * 0.05, Math.max(0.65, R * 0.05), 0, Math.PI * 2); ctx.fill();
      }
      /* Carrot nose */
      ctx.fillStyle = ZU_TOKENS.scene["env-heat"] || ZU_TOKENS.scene["env-sun-dusk"];
      ctx.beginPath(); ctx.moveTo(man.x + R * 0.02, hy - R * 0.06); ctx.lineTo(man.x + R * 0.78, hy + R * 0.04);
      ctx.lineTo(man.x + R * 0.02, hy + R * 0.12); ctx.closePath(); ctx.fill();
      /* Top hat: brim, crown, red ribbon band */
      ctx.fillStyle = dark;
      var brimH = Math.max(2.2, R * 0.22), crownH = R * 0.85, bandH = Math.max(1.6, R * 0.18);
      ctx.fillRect(man.x - R * 0.775, hy - R * 0.88 - brimH / 2, R * 1.55, brimH);
      ctx.fillRect(man.x - R * 0.5, hy - R * 1.32 - crownH / 2, R * 1.0, crownH);
      ctx.fillStyle = red;
      ctx.fillRect(man.x - R * 0.51, hy - R * 1.03 - bandH / 2, R * 1.02, bandH);
      ctx.restore();
    });
    drawnFrames++;
    particles = snapshot.flakes.length + (snapshot.meteors || []).length;
    objects = snapshot.balls.length + snapshot.snowmen.length + (snapshot.trees || []).length + (snapshot.gifts || []).length +
      (snapshot.plow ? 1 : 0) + (snapshot.sleigh ? 1 : 0);
    backingPixels = canvas.width * canvas.height; regions = host.surfaces.length;
  }
  /* 呼吸闪烁圣诞彩灯串已按用户要求整体移除（含 Canvas2D 回落路径）。 */

  function drawTrees(snapshot) {
    /* SnowTale makeChristmasTree: 83pt tall 3-tier scalloped evergreen with snow caps,
     * 2 base gifts, 6 glowing twinkling ornaments, pulsing 5-point star & up to 9 hung gifts. */
    var scene = ZU_TOKENS.scene, colors = ZU_TOKENS.color;
    var leaf = scene["env-leaf"], green = colors["c-success"].fallback, red = colors["c-danger"].fallback;
    var gold = scene["env-sun"], dawn = scene["env-sun-dawn"], snow = scene["env-snow-crystal"], dark = scene["env-cloud-storm"];
    var trunkCol = zuThemeMix(scene["env-sun-dusk"], dark, 0.52);
    var tiers = [
      [11, 38, 28, zuThemeMix(green, dark, 0.58)],
      [28, 56, 22, zuThemeMix(green, dark, 0.42)],
      [46, 72, 15, leaf]
    ];
    var ornaments = [
      [-12, 20, red], [6, 23, gold], [16, 17, scene["env-heat"] || gold],
      [-8, 37, gold], [9, 41, red], [0, 56, dawn]
    ];
    var hangSlots = [[-14, 20], [13, 23], [0, 28], [-11, 36], [11, 40], [-6, 48], [7, 52], [-3, 58], [4, 63]];
    var animate = !host.reduceMotion && opts.quality !== "eco", hasGrad = typeof ctx.createRadialGradient === "function";
    var curve = typeof ctx.quadraticCurveTo === "function";
    snapshot.trees.forEach(function (tree) {
      var surface = host.surfaces[tree.region];
      if (!surface || surface.rect.width < 18) return;
      /* actorScale < 1 only for the embedded settings preview, where the surface is a miniature
       * stand-in for the real Composer/Ground; the live scene always renders at 1. */
      var actor = typeof opts.actorScale === "number" && opts.actorScale > 0 ? opts.actorScale : 1;
      var wantScale = (tree.scale || (0.84 * (1 + (tree.growth || 0) * 0.14))) * actor;
      var sc = Math.min(wantScale, Math.max(0.28, (surface.rect.height - 6) / 86), Math.max(0.28, (surface.rect.width - 4) / 58));
      var sway = snapshot.treeDrop && snapshot.treeDrop.id === tree.id ? Math.sin(snapshot.treeDrop.elapsed * 8) * 0.08 :
        tree.shakeT > 0 ? Math.sin(tree.shakeT * 38) * 0.11 * (tree.shakeT / 0.36) : 0;
      var treeX = Math.max(surface.rect.x + 28 * sc, Math.min(surface.rect.x + surface.rect.width - 28 * sc, tree.x));
      ctx.save();
      ctx.translate(treeX, tree.baseY);
      if (sway && ctx.rotate) ctx.rotate(sway);
      ctx.scale(sc, sc);
      /* Trunk */
      ctx.fillStyle = trunkCol; ctx.fillRect(-5.5, -14, 11, 14);
      /* 3 foliage tiers + curved white snow caps */
      tiers.forEach(function (tier) {
        var bY = tier[0], tY = tier[1], hw = tier[2];
        ctx.fillStyle = tier[3];
        ctx.beginPath(); ctx.moveTo(0, -tY);
        if (curve) {
          ctx.quadraticCurveTo(hw * 0.52, -((bY + tY) * 0.5 - 2), hw, -bY);
          ctx.quadraticCurveTo(hw * 0.45, -(bY - 2), 0, -(bY + 3.5));
          ctx.quadraticCurveTo(-hw * 0.45, -(bY - 2), -hw, -bY);
          ctx.quadraticCurveTo(-hw * 0.52, -((bY + tY) * 0.5 - 2), 0, -tY);
        } else {
          ctx.lineTo(hw, -bY); ctx.lineTo(0, -(bY + 3.5)); ctx.lineTo(-hw, -bY);
        }
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = dark; ctx.globalAlpha = 0.35; ctx.lineWidth = 1; ctx.stroke();
        /* Snow caps along branch edges */
        ctx.globalAlpha = 0.82; ctx.strokeStyle = snow; ctx.lineWidth = 2; ctx.lineCap = "round";
        ctx.beginPath(); ctx.moveTo(-hw * 0.82, -(bY + 2.2));
        if (curve) ctx.quadraticCurveTo(-hw * 0.45, -(bY + 1.5), -hw * 0.18, -(bY + 6)); else ctx.lineTo(-hw * 0.18, -(bY + 6));
        ctx.moveTo(hw * 0.2, -(bY + 5.8));
        if (curve) ctx.quadraticCurveTo(hw * 0.5, -(bY + 1.2), hw * 0.8, -(bY + 2)); else ctx.lineTo(hw * 0.8, -(bY + 2));
        ctx.stroke(); ctx.globalAlpha = 1;
      });
      /* 2 static base gift boxes */
      ctx.fillStyle = red; ctx.fillRect(-20.5, -9.5, 11, 9.5);
      ctx.fillStyle = gold; ctx.fillRect(-16.1, -9.5, 2.2, 9.5);
      ctx.fillStyle = zuThemeMix(green, dark, 0.35); ctx.fillRect(9, -8.6, 10, 8.6);
      ctx.fillStyle = gold; ctx.fillRect(12.9, -8.6, 2.2, 8.6);
      /* 6 twinkling ornament bulbs + soft glow */
      ornaments.forEach(function (orn, oi) {
        var period = 1.1 + (oi % 3) * 0.36;
        var wave = animate ? 0.5 + 0.5 * Math.sin(animationTime * Math.PI * 2 / period + (tree.phase || 0) + oi * 0.9) : 0.8;
        var oa = 0.35 + 0.65 * wave;
        if (hasGrad) {
          ctx.save(); ctx.globalCompositeOperation = "lighter";
          var og = ctx.createRadialGradient(orn[0], -orn[1], 0, orn[0], -orn[1], 5.5);
          og.addColorStop(0, zuThemeRgba(orn[2], 0.9)); og.addColorStop(1, zuThemeRgba(orn[2], 0));
          ctx.globalAlpha = oa; ctx.fillStyle = og;
          ctx.beginPath(); ctx.arc(orn[0], -orn[1], 5.5, 0, Math.PI * 2); ctx.fill();
          ctx.restore();
        }
        ctx.globalAlpha = oa; ctx.fillStyle = orn[2];
        ctx.beginPath(); ctx.arc(orn[0], -orn[1], 2.3, 0, Math.PI * 2); ctx.fill();
      });
      ctx.globalAlpha = 1;
      /* Hung mini-gifts placed by buddies */
      if (tree.hungGifts && tree.hungGifts.length) {
        var gcols = [red, green, gold, snow];
        tree.hungGifts.forEach(function (hg, hi) {
          var slot = hangSlots[hi % hangSlots.length], pop = hg.popT > 0 ? 1 + (hg.popT / 0.24) * 0.3 : 1;
          ctx.save(); ctx.translate(slot[0], -slot[1]); ctx.scale(0.54 * pop, 0.54 * pop);
          ctx.fillStyle = gcols[hg.style % 4]; ctx.fillRect(-8, -7, 16, 14);
          ctx.fillStyle = gold; ctx.fillRect(-1.6, -7, 3.2, 14); ctx.fillRect(-8, -1.6, 16, 3.2);
          ctx.restore();
        });
      }
      /* Pulsing 5-point golden star on top */
      var starScale = animate ? 1.04 + 0.1 * Math.sin(animationTime * Math.PI / 0.9 + (tree.phase || 0)) : 1;
      ctx.save(); ctx.translate(0, -76); ctx.scale(starScale, starScale);
      ctx.fillStyle = gold; ctx.strokeStyle = dawn; ctx.lineWidth = 0.8;
      ctx.beginPath();
      for (var sv = 0; sv < 10; sv++) {
        var sa = sv * Math.PI / 5 - Math.PI / 2, sr = sv % 2 === 0 ? 7.2 : 3.2;
        if (sv === 0) ctx.moveTo(Math.cos(sa) * sr, Math.sin(sa) * sr); else ctx.lineTo(Math.cos(sa) * sr, Math.sin(sa) * sr);
      }
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.restore();
      ctx.restore();
    });
  }
  function drawGifts(snapshot) {
    /* SnowTale makeChristmasGiftBox：4 种尺寸 × 4 套配色；盒身、礼盒盖、波点、十字丝带、蝴蝶结。
     * 参考源坐标 y 向上，这里以礼物中心为原点取负映射；礼盒底边落在 gift.y + 3（原 6×6 占位的底边）。 */
    var scene = ZU_TOKENS.scene, colors = ZU_TOKENS.color;
    var red = colors["c-danger"].fallback, green = colors["c-success"].fallback, gold = scene["env-sun"];
    var ink = colors["c-text-inverse"].fallback, cream = scene["env-snow-crystal"], glow = scene["env-heat-glow"];
    var sizes = [[18, 16], [21, 15], [16, 19], [20, 18]];
    var themes = [
      { box: [red, 0.82], lid: [red, 1], ribbon: [gold, 1], dot: [cream, 0.75] },
      { box: [green, 0.6], lid: [green, 0.85], ribbon: [red, 1], dot: [glow, 0.75] },
      { box: [gold, 1], lid: [glow, 1], ribbon: [red, 0.88], dot: [cream, 0.75] },
      { box: [cream, 1], lid: [red, 1], ribbon: [green, 0.85], dot: [red, 0.75] }];
    function shape(x, y, w, h, r) {
      var left = x - w / 2, top = -y - h / 2, rr = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(left, top, w, h, rr);
      else {
        ctx.moveTo(left + rr, top); ctx.arc(left + w - rr, top + rr, rr, -Math.PI / 2, 0);
        ctx.arc(left + w - rr, top + h - rr, rr, 0, Math.PI / 2); ctx.arc(left + rr, top + h - rr, rr, Math.PI / 2, Math.PI);
        ctx.arc(left + rr, top + rr, rr, Math.PI, Math.PI * 1.5); ctx.closePath();
      }
    }
    function paint(fill, alpha, outline) {
      ctx.globalAlpha = alpha; ctx.fillStyle = fill; ctx.fill();
      if (outline !== undefined) { ctx.globalAlpha = outline; ctx.strokeStyle = ink; ctx.lineWidth = 0.6; ctx.stroke(); }
    }
    function circle(x, y, r) { ctx.beginPath(); ctx.arc(x, -y, r, 0, Math.PI * 2); }
    snapshot.gifts.forEach(function (gift) {
      var style = Number.isInteger(gift.style) ? gift.style : (gift.id || 0), sz = sizes[style % 4], th = themes[style % 4], w = sz[0], h = sz[1];
      ctx.save(); ctx.translate(gift.x, gift.y + 3 - h / 2); if (gift.rot && ctx.rotate) ctx.rotate(gift.rot);
      shape(0, 0, w, h, 2.5); paint(th.box[0], th.box[1], 0.16);
      shape(0, h / 2 - 1.8, w + 2.4, 4.5, 1.5); paint(th.lid[0], th.lid[1], 0.16);
      [-w * 0.26, w * 0.26].forEach(function (dx) { circle(dx, -h * 0.14, 1.4); paint(th.dot[0], th.dot[1]); });
      shape(0, 0, 3.6, h + 2.4, 0); paint(th.ribbon[0], th.ribbon[1]);
      shape(0, -1, w + 1.8, 3.2, 0); paint(th.ribbon[0], th.ribbon[1]);
      [-1, 1].forEach(function (sx) {
        ctx.save(); ctx.translate(sx * 3.5, -(h / 2 + 2.6)); ctx.rotate(sx * 0.35);
        ctx.beginPath(); ctx.ellipse(0, 0, 3.25, 2.1, 0, 0, Math.PI * 2);
        paint(th.ribbon[0], th.ribbon[1]);
        ctx.globalAlpha = 0.35; ctx.strokeStyle = cream; ctx.lineWidth = 0.5; ctx.stroke();
        ctx.restore();
      });
      circle(0, h / 2 + 1.8, 2); paint(th.ribbon[0], th.ribbon[1]);
      ctx.restore();
    });
  }
  function drawMeteors(snapshot) {
    /* SnowTale stepMeteor：冰蓝辉光尾 + 亮白核尾（尾长 = 0.36s 位移）+ 流星头；
     * 尘埃每 0.06s 一颗共 14 颗、各 0.5s 淡出缩小；流星 0.45s 起用 0.60s 淡出。
     * 物理层只给位置与 age，速度由相邻两帧位移 / age 差求得；首帧按物理层常规速度 (120, 3) 取尾向。
     * 抖动用首见位置做种子的确定性伪随机，逐帧稳定。 */
    var scene = ZU_TOKENS.scene, track = drawMeteors.track || (drawMeteors.track = Object.create(null)), seen = Object.create(null);
    function rnd(seed) { var v = Math.sin(seed * 12.9898 + 78.233) * 43758.5453; return v - Math.floor(v); }
    snapshot.meteors.forEach(function (meteor) {
      var prev = track[meteor.region], vel = { x: 120, y: 3 }, origin = { x: meteor.x, y: meteor.y };
      if (prev && meteor.age > prev.age) {
        vel = { x: (meteor.x - prev.x) / (meteor.age - prev.age), y: (meteor.y - prev.y) / (meteor.age - prev.age) }; origin = prev.origin;
      }
      track[meteor.region] = { x: meteor.x, y: meteor.y, age: meteor.age, origin: origin }; seen[meteor.region] = true;
      var fade = meteor.age < 0.45 ? 1 : Math.max(0, 1 - (meteor.age - 0.45) / 0.6), head = scene["env-sun-dawn"];
      var seed = origin.x * 7.13 + origin.y * 3.71;
      for (var k = 0; k < 14; k++) {
        var life = meteor.age - 0.06 * (k + 1);
        if (!(life >= 0) || life >= 0.5) continue;
        var s = seed + k * 1.618, golden = rnd(s) < 0.5, gone = life / 0.5;
        ctx.globalAlpha = (golden ? 0.95 : 1) * (1 - gone);
        ctx.fillStyle = golden ? scene["env-heat-glow"] : scene["env-snow-crystal"];
        ctx.beginPath();
        ctx.arc(meteor.x - vel.x * life + (rnd(s + 0.31) - 0.5) * 8, meteor.y - vel.y * life + (rnd(s + 0.57) - 0.5) * 8,
          (1.4 + rnd(s + 0.83) * 1.4) * (1 - 0.8 * gone), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.lineCap = "round";
      ctx.strokeStyle = ctx.shadowColor = scene["env-ripple"]; ctx.shadowBlur = 5;
      ctx.globalAlpha = 0.72 * fade; ctx.lineWidth = 4.6;
      ctx.beginPath(); ctx.moveTo(meteor.x - vel.x * 0.36, meteor.y - vel.y * 0.36); ctx.lineTo(meteor.x, meteor.y); ctx.stroke();
      ctx.strokeStyle = scene["env-snow-crystal"]; ctx.globalAlpha = 0.92 * fade; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(meteor.x - vel.x * 0.36, meteor.y - vel.y * 0.36); ctx.lineTo(meteor.x, meteor.y); ctx.stroke();
      ctx.globalAlpha = fade; ctx.fillStyle = head; ctx.shadowColor = head; ctx.shadowBlur = 8.5;
      ctx.beginPath(); ctx.arc(meteor.x, meteor.y, 4.2, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
    });
    Object.keys(track).forEach(function (key) { if (!seen[key]) delete track[key]; });
    ctx.globalAlpha = 1;
  }
  function drawSleigh(snapshot) {
    if (!snapshot.sleigh || !host.surfaces[snapshot.sleigh.region]) return;
    var sleigh = snapshot.sleigh, lane = host.surfaces[sleigh.region].rect, withSanta = sleigh.santa === true;
    var colors = ZU_TOKENS.color, scene = ZU_TOKENS.scene;
    function shade(hex, k) {
      var channel = function (index) { return Math.round(parseInt(hex.slice(index, index + 2), 16) * (1 - k) + parseInt(scene["env-cloud-storm"].slice(index, index + 2), 16) * k).toString(16).padStart(2, "0"); };
      return "#" + channel(1) + channel(3) + channel(5);
    }
    var pal = { brown: shade(scene["env-sun-dusk"], 0.12), darkBrown: shade(scene["env-sun-dusk"], 0.45), midBrown: shade(scene["env-sun-dusk"], 0.3),
      antler: shade(scene["env-sun-dusk"], 0.6), belly: shade(scene["env-sun-dawn"], 0.15),
      cream: scene["env-sun-dawn"], red: colors["c-danger"].fallback, deepRed: colors["c-warning"].fallback,
      gold: scene["env-sun"], green: colors["c-success"].fallback, sack: scene["env-sun-dusk"], white: scene["env-snow-crystal"],
      face: scene["env-sun-dawn"], ink: scene["env-cloud-storm"] };
    var animate = !host.reduceMotion && opts.quality !== "eco", time = animate ? animationTime : 0;
    // rig = (x, y, scale, color, lead, phase, z)，y 轴向上，与 SnowTale 一致（下方用 scale(1,-1) 翻转）
    var rig = withSanta ? [[12, -2, 0.82, "darkBrown", false, 0.10, 0.8], [34, 9, 0.78, "midBrown", false, 0.04, 1.0],
      [84, 4, 0.76, "darkBrown", false, 0.12, 1.4], [128, 15, 0.74, "brown", true, 0.00, 1.8]] :
      [[15, 0, 0.82, "darkBrown", false, 0.08, 1.0], [78, 13, 0.72, "brown", true, 0, 2.0]];
    var skyFlight = sleigh.y < lane.y;
    var vw = (host.viewport && host.viewport.width) || (lane.x + lane.width);
    var unit = withSanta ? 0.76 : 0.62;
    var size = skyFlight ? Math.min(1, vw / (320 * unit)) : Math.min(1, lane.width / (320 * unit), lane.height / (64 * unit));
    var sdir = sleigh.dir === -1 ? -1 : 1;
    var sc = unit * size, step = host.surfaces[sleigh.region].raised;
    var leftPad = (sdir > 0 ? 134 : 178) * sc, rightPad = (sdir > 0 ? 178 : 134) * sc;
    var boundL = skyFlight ? 0 : lane.x, boundR = skyFlight ? vw : (lane.x + lane.width);
    var cx = leftPad + rightPad <= (boundR - boundL) ? Math.max(boundL + leftPad, Math.min(boundR - rightPad, sleigh.x)) : (boundL + boundR) * 0.5;
    var maxCy = step && Number.isFinite(step.y) ? step.y - 44 * sc : lane.y + lane.height - 26 * sc;
    var minCy = skyFlight ? Math.min(48 * sc, maxCy) : Math.min(lane.y + 30 * sc, maxCy);
    ctx.translate(cx, Math.max(minCy, Math.min(maxCy, sleigh.y)));
    var actor = typeof opts.actorScale === "number" && opts.actorScale > 0 ? opts.actorScale : 1;
    ctx.scale(sdir * size * unit * actor, -size * unit * actor);
    function ell(color, x, y, w, h) {
      ctx.fillStyle = color; ctx.beginPath();
      if (typeof ctx.ellipse === "function") ctx.ellipse(x, y, w / 2, h / 2, 0, 0, Math.PI * 2);
      else { ctx.save(); ctx.translate(x, y); ctx.scale(1, h / w); ctx.arc(0, 0, w / 2, 0, Math.PI * 2); ctx.restore(); }
      ctx.fill();
    }
    function circle(color, x, y, r, alpha) {
      ctx.fillStyle = color; ctx.globalAlpha = alpha === undefined ? 1 : alpha;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1;
    }
    function box(color, x, y, w, h, radius) {
      ctx.fillStyle = color; ctx.beginPath();
      if (radius && typeof ctx.roundRect === "function") ctx.roundRect(x - w / 2, y - h / 2, w, h, radius); else ctx.rect(x - w / 2, y - h / 2, w, h);
      ctx.fill();
    }
    function turn(x, y, angle, paint) { ctx.save(); ctx.translate(x, y); ctx.rotate(angle); paint(); ctx.restore(); }
    function poly(color, points) {
      ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(points[0][0], points[0][1]);
      for (var p = 1; p < points.length; p++) ctx.lineTo(points[p][0], points[p][1]);
      ctx.closePath(); ctx.fill();
    }
    function part(u, up, down) { return u < up ? u / up : (up + down - u) / down; }
    var bob = animate ? part(time % 0.9, 0.45, 0.45) : 1;
    ctx.translate(0, 5 * (bob * 2 - 1)); ctx.rotate(0.04 * (bob * 2 - 1));
    if (withSanta) { ctx.save(); ctx.globalAlpha = 0.14; ell(pal.gold, -10, 8, 240, 92); ctx.restore(); }

    ctx.strokeStyle = pal.gold; ctx.lineCap = "round"; ctx.lineWidth = 1.6; ctx.beginPath();
    rig.forEach(function (d) { ctx.moveTo(-46, 12); ctx.quadraticCurveTo((d[0] - 46) * 0.5, d[1] - 6, d[0] + 28 * d[2], d[1] + 8 * d[2]); });
    ctx.stroke();

    rig.forEach(function (d) {
      var color = pal[d[3]], legs = [-24, -9, 9, 24], stems = [29, 41], branches = [[9, -0.85, -5], [15, 0.8, 5], [21, -0.75, -5]];
      ctx.save(); ctx.translate(d[0], d[1]); ctx.scale(d[2], d[2]);
      poly(pal.cream, [[-31, 5], [-47, 13], [-42, -2]]);
      stems.forEach(function (x) { turn(x, 23, 0, function () {
        turn(0, 10, 0.12, function () { box(pal.antler, 0, 0, 3, 24, 1.5); });
        branches.forEach(function (b) { turn(b[2], b[0], b[1], function () { box(pal.antler, 0, 0, 2.5, 13, 1.2); }); });
      }); });
      legs.forEach(function (x, i) {
        var swing = i % 2 ? -0.72 : 0.72, u = animate ? ((time - d[5] - i * 0.025) % 0.34 + 0.34) % 0.34 : 0.34;
        turn(x, -10, u < 0.17 ? swing * u / 0.17 : swing * (0.34 - u) / 0.17, function () { box(color, 0, -11, 5, 26, 2); });
      });
      ell(color, -2, 0, 67, 34); ell(pal.belly, 1, -6, 43, 14);
      ell(color, 35, 11, 27, 31); ell(pal.cream, 28, 24, 9, 14);
      turn(25, 4, -0.35, function () { box(pal.red, 0, 0, 11, 22, 4); });
      circle(pal.gold, 31, -5, 3.4); ell(pal.cream, 50, 5, 25, 14);
      if (d[4]) { circle(pal.red, 63, 6, 8, 0.28); circle(pal.red, 63, 6, 4.4); } else circle(pal.darkBrown, 62, 6, 2.8);
      circle(pal.antler, 42, 15, 2.1);
      ctx.restore();
    });

    ctx.lineWidth = 5; ctx.beginPath(); ctx.moveTo(-132, -31);
    if (typeof ctx.bezierCurveTo === "function") ctx.bezierCurveTo(-112, -38, -64, -38, -42, -31);
    else { ctx.quadraticCurveTo(-122, -34.5, -87.75, -36.25); ctx.quadraticCurveTo(-53, -34.5, -42, -31); }
    ctx.quadraticCurveTo(-22, -32, -24, -14); ctx.stroke();
    [-108, -52].forEach(function (x) { box(pal.gold, x, -23, 4, 18, 2); });
    function gift(x, y, w, h, color, ribbon) { box(color, x, y, w, h, 2); box(ribbon, x, y, 4, h); box(ribbon, x, y, w, 4); }
    if (withSanta) {
      ell(pal.sack, -102, 18, 34, 34); gift(-108, 31, 15, 14, pal.green, pal.gold); gift(-94, 29, 14, 16, pal.cream, pal.red);
    } else { gift(-94, 18, 24, 25, pal.green, pal.cream); gift(-68, 16, 27, 21, pal.cream, pal.red); }
    ctx.fillStyle = pal.red; ctx.beginPath(); ctx.moveTo(-130, 12); ctx.quadraticCurveTo(-88, 4, -44, 10);
    ctx.quadraticCurveTo(-36, -8, -34, -19); ctx.lineTo(-116, -19); ctx.quadraticCurveTo(-129, -4, -130, 12); ctx.closePath(); ctx.fill();
    turn(-124, 22, -0.14, function () { box(pal.deepRed, 0, 0, 11, 56, 5.5); });
    box(pal.gold, -86, 9, 86, 5.5, 2.8);
    if (withSanta) {
      ctx.save(); ctx.globalAlpha = 0.28; ell(pal.ink, -86, -12, 78, 18); ctx.restore();
      ctx.save(); ctx.translate(-66, 20);
      ell(pal.red, -1, -2, 32, 30); box(pal.white, 4, -2, 5.5, 24, 2.5); ell(pal.white, 0, 10, 24, 8);
      box(pal.ink, -1, -6, 28, 5.5, 2); box(pal.gold, 4, -6, 7.5, 6.5, 1.2);
      circle(pal.face, 1, 16, 10.5); circle(pal.red, 2.5, 14, 2.6, 0.45); circle(pal.red, 8.5, 14, 2.6, 0.45);
      ell(pal.white, 3, 7, 22, 18); ell(pal.white, 5, 2, 14, 11); ell(pal.white, 6, 12, 13, 5);
      ell(pal.white, 2, 21, 4.5, 2); ell(pal.white, 7.5, 21, 4.5, 2); circle(pal.ink, 2.8, 18.5, 1.4); circle(pal.ink, 7.5, 18.5, 1.4); circle(pal.red, 7.8, 15.2, 2.4);
      ctx.fillStyle = pal.red; ctx.beginPath(); ctx.moveTo(-9, 21); ctx.lineTo(11, 21); ctx.quadraticCurveTo(-2, 38, -16, 31); ctx.closePath(); ctx.fill();
      box(pal.white, 1, 21, 22, 6, 3); circle(pal.white, -16, 31, 4);
      turn(8, 4, 0, function () { box(pal.red, 7, 0, 17, 6.5, 3); circle(pal.white, 16, 0, 3.8); });
      var wave = time % 0.84;
      turn(-4, 8, !animate ? 0 : wave < 0.42 ? 0.25 * wave / 0.42 : 0.25 - 0.43 * (wave - 0.42) / 0.42, function () {
        box(pal.red, -6, 6, 15, 6, 3); circle(pal.white, -13, 11, 3.5); });
      ctx.restore();
      ctx.save(); ctx.globalAlpha = 0.85; box(pal.white, -84, 10.5, 68, 2.5, 1.2); ctx.restore();
    }
  }
  function drawPlow(snapshot) {
    if (snapshot.plow && host.surfaces[snapshot.plow.region]) {
      var plow = snapshot.plow, rect = host.surfaces[plow.region].rect;
      /* Same unified anchors as the GPU path: physics owns scale/dir/support line. */
      var size = Number.isFinite(plow.scale) && plow.scale > 0 ? plow.scale : Math.min(1, rect.width / 80, rect.height / 42);
      var model = plow.model || { wheelA: -14, wheelB: 20, blade: -39 };
      var dir = plow.dir === -1 ? -1 : 1;
      var center = Number.isFinite(plow.scale) && plow.scale > 0
        ? plow.x
        : Math.max(rect.x + 40 * size, Math.min(rect.x + rect.width - 36 * size, plow.x));
      var pileP = snapshot.piles && snapshot.piles[plow.region];
      function surfY(x) {
        if (!pileP || !pileP.binEdges) return rect.y + rect.height;
        if (pileP.supportSpan) x = Math.max(pileP.supportSpan.left, Math.min(pileP.supportSpan.right, x));
        var lo = 0, hi = pileP.binEdges.length - 1;
        while (lo < hi) { var mid = (lo + hi) >>> 1; if (x >= pileP.binEdges[mid][1]) lo = mid + 1; else hi = mid; }
        var b = pileP.baseProfile ? pileP.baseProfile[lo] : pileP.baseY;
        return b - (pileP.heights ? pileP.heights[lo] : 0);
      }
      var axP = center + dir * model.wheelA * size, bxP = center + dir * model.wheelB * size;
      var ayP = surfY(axP), byP = surfY(bxP), floor = (ayP + byP) * 0.5;
      if (!Number.isFinite(floor)) floor = rect.y + rect.height;
      ctx.translate(center, floor);
      ctx.rotate(Math.max(-0.35, Math.min(0.35, Math.atan2(byP - ayP, bxP - axP))));
      /* zuThemePaintPlow mirrors internally (dir=-1 => shovel LEFT); flip again for dir=+1 so the
      /* shovel always leads in the travel direction, matching the GPU path. */
      ctx.scale(-dir * size, size);
      zuThemePaintPlow(ctx, plow.style, -1, plow.waveMass);
    }
    /* 2.1 A05-02：退出动画——与 GPU 路径（snow-scene syncPlowExit / SnowTale Festive:1113-1141）
     * 同轨迹：window/dock 面 0.72s 二次弧（rotate 0.96·dir、scale −45%·t、0.44s 后线性淡出），
     * ground 面原地 0.3s 线性淡出。plowExit 在场时活跃 plow 必为 null（物理侧同帧交接）。 */
    var exit = snapshot.plowExit;
    if (exit) {
      var tExit = Math.max(0, Math.min(1, exit.age / exit.life));
      var isGround = exit.routeClass === "ground";
      var dirE = exit.dir === -1 ? -1 : 1;
      var sizeE = Number.isFinite(exit.scale) && exit.scale > 0 ? exit.scale : 1;
      var arcT = isGround ? 0 : tExit;
      var exX = exit.x + dirE * 26 * sizeE * arcT;
      var exY = exit.y + (isGround ? 0 : 78 * sizeE * arcT * arcT);
      var alphaE = isGround ? Math.max(0, 1 - tExit) : (tExit < 0.44 ? 1 : Math.max(0, 1 - (tExit - 0.44) / 0.56));
      var scaleE = isGround ? 1 : 1 - 0.45 * tExit;
      ctx.save();
      ctx.globalAlpha = alphaE;
      ctx.translate(exX, exY);
      ctx.rotate(isGround ? 0 : dirE * 0.96 * tExit);
      ctx.scale(-dirE * sizeE * scaleE, sizeE * scaleE);
      zuThemePaintPlow(ctx, exit.style || "classic", -1, exit.waveMass);
      ctx.restore();
    }
  }
  function drawGlints(snapshot) {
    var gold = ZU_TOKENS.scene["env-sun"], hasGrad = typeof ctx.createRadialGradient === "function";
    ctx.save(); ctx.globalCompositeOperation = "lighter";
    snapshot.glints.forEach(function (gl) {
      var t = gl.age / gl.life;
      var sc = t < 0.26 ? 0.35 + (t / 0.26) * 0.8 : 1.15 - ((t - 0.26) / 0.74) * 0.55;
      var a = t < 0.26 ? 0.9 : Math.max(0, 0.75 * (1 - (t - 0.26) / 0.74));
      var r = 7 * sc;
      if (hasGrad) {
        var gg = ctx.createRadialGradient(gl.x, gl.y, 0, gl.x, gl.y, r);
        gg.addColorStop(0, zuThemeRgba(gold, 1)); gg.addColorStop(0.5, zuThemeRgba(gold, 0.35)); gg.addColorStop(1, zuThemeRgba(gold, 0));
        ctx.fillStyle = gg;
      } else ctx.fillStyle = gold;
      ctx.globalAlpha = a; ctx.beginPath(); ctx.arc(gl.x, gl.y, r, 0, Math.PI * 2); ctx.fill();
    });
    ctx.restore();
  }
  function drawClumps(snapshot) {
    var snow = ZU_TOKENS.scene["env-snow-crystal"];
    snapshot.clumps.forEach(function (cl) {
      ctx.globalAlpha = Math.max(0, 0.95 * (1 - cl.age / cl.life));
      ctx.fillStyle = snow;
      ctx.beginPath(); ctx.arc(cl.x, cl.y, cl.r, 0, Math.PI * 2); ctx.fill();
    });
    ctx.globalAlpha = 1;
  }
  function drawSparkles(snapshot) {
    var gold = ZU_TOKENS.scene["env-sun"], ice = ZU_TOKENS.scene["env-splash"] || ZU_TOKENS.scene["env-snow-crystal"];
    snapshot.sparkles.forEach(function (sp) {
      var gone = sp.age / sp.life;
      ctx.globalAlpha = Math.max(0, 0.92 * (1 - gone));
      ctx.fillStyle = sp.gold ? gold : ice;
      ctx.beginPath(); ctx.arc(sp.x, sp.y, sp.r * (1 - 0.8 * gone), 0, Math.PI * 2); ctx.fill();
    });
    ctx.globalAlpha = 1;
  }
  function drawBursts(snapshot) {
    var red = ZU_TOKENS.color["c-danger"].fallback, gold = ZU_TOKENS.scene["env-sun"], snow = ZU_TOKENS.scene["env-snow-crystal"];
    snapshot.bursts.forEach(function (bu) {
      var a = Math.max(0, 1 - bu.age / bu.life);
      ctx.globalAlpha = a; ctx.fillStyle = bu.heart ? red : bu.gold ? gold : snow;
      var r = (bu.heart ? 3.2 : 2.4) * (0.4 + 0.6 * a);
      ctx.beginPath(); ctx.arc(bu.x, bu.y, r, 0, Math.PI * 2); ctx.fill();
    });
    ctx.globalAlpha = 1;
  }
  function drawAuroras(snapshot) {
    var col = ZU_TOKENS.color["c-success"].fallback;
    snapshot.auroras.forEach(function (au) {
      var t = au.age / au.life;
      ctx.globalAlpha = Math.max(0, 0.85 * (1 - t));
      ctx.strokeStyle = col; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(au.x, au.y, 16 * (1 + 4.5 * t), 0, Math.PI * 2); ctx.stroke();
    });
    ctx.globalAlpha = 1;
  }
  function drawPrizes(snapshot) {
    var gold = ZU_TOKENS.scene["env-sun"], red = ZU_TOKENS.color["c-danger"].fallback, brown = ZU_TOKENS.scene["env-sun-dusk"], snow = ZU_TOKENS.scene["env-snow-crystal"];
    snapshot.prizes.forEach(function (pr) {
      var t = pr.age / pr.life, rise = Math.min(1, pr.age / 0.55);
      var y = pr.startY - 40 * (1 - (1 - rise) * (1 - rise));
      var a = pr.age > 1.35 ? Math.max(0, 1 - (pr.age - 1.35) / 0.45) : 1;
      var sc = pr.age < 0.25 ? 0.2 + (pr.age / 0.25) * 1.0 : 1.1;
      ctx.save(); ctx.translate(pr.x, y); ctx.rotate(Math.sin(pr.age * 16) * 0.16); ctx.scale(sc, sc);
      ctx.globalAlpha = a * 0.34; ctx.fillStyle = gold; ctx.beginPath(); ctx.arc(0, 0, 12, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = a;
      if (pr.kind === 0) {
        /* Teddy bear */
        ctx.fillStyle = brown; ctx.beginPath(); ctx.arc(-4.5, -5.5, 2.5, 0, Math.PI * 2); ctx.arc(4.5, -5.5, 2.5, 0, Math.PI * 2); ctx.arc(0, -1, 5.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = ZU_TOKENS.scene["env-cloud-storm"]; ctx.beginPath(); ctx.arc(-1.8, -2, 0.9, 0, Math.PI * 2); ctx.arc(1.8, -2, 0.9, 0, Math.PI * 2); ctx.fill();
      } else if (pr.kind === 1) {
        /* Candy cane */
        ctx.strokeStyle = red; ctx.lineWidth = 3; ctx.lineCap = "round";
        ctx.beginPath(); ctx.moveTo(0, 6); ctx.lineTo(0, -3); ctx.arc(3, -3, 3, Math.PI, 0); ctx.stroke();
        ctx.strokeStyle = snow; ctx.lineWidth = 1.2; ctx.stroke();
      } else if (pr.kind === 2) {
        /* Golden star */
        ctx.fillStyle = gold; ctx.beginPath();
        for (var k = 0; k < 10; k++) { var ang = k * Math.PI / 5 - Math.PI / 2, rad = k % 2 ? 3.2 : 7; if (!k) ctx.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad); else ctx.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad); }
        ctx.closePath(); ctx.fill();
      } else {
        /* Golden bell */
        ctx.fillStyle = gold; ctx.beginPath(); ctx.arc(0, -1, 5.5, Math.PI, 0); ctx.lineTo(6.5, 5); ctx.lineTo(-6.5, 5); ctx.closePath(); ctx.fill();
        ctx.beginPath(); ctx.arc(0, 6.2, 2, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    });
    ctx.globalAlpha = 1;
  }
  function drawParachuteCanopy(cx, cy, sc) {
    /* SnowTale makeParachuteNode: scalloped red/cream dome, gold trim & gem, 4 white cords. */
    var red = ZU_TOKENS.color["c-danger"].fallback, gold = ZU_TOKENS.scene["env-sun"], cream = ZU_TOKENS.scene["env-snow-crystal"];
    var curve = typeof ctx.quadraticCurveTo === "function";
    ctx.save(); ctx.translate(cx, cy); ctx.scale(sc, sc);
    ctx.strokeStyle = cream; ctx.globalAlpha = 0.72; ctx.lineWidth = 1;
    [-19, -7.5, 7.5, 19].forEach(function (tx) { ctx.beginPath(); ctx.moveTo(0, 20); ctx.lineTo(tx, 0); ctx.stroke(); });
    ctx.globalAlpha = 0.96; ctx.fillStyle = red; ctx.strokeStyle = gold; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(-22, 0);
    if (curve) {
      ctx.quadraticCurveTo(0, -28, 22, 0);
      ctx.quadraticCurveTo(16.5, -3, 11, 0); ctx.quadraticCurveTo(5.5, -3, 0, 0);
      ctx.quadraticCurveTo(-5.5, -3, -11, 0); ctx.quadraticCurveTo(-16.5, -3, -22, 0);
    } else { ctx.arc(0, 0, 22, Math.PI, 0); }
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = cream; ctx.beginPath(); ctx.moveTo(-8.5, -0.5);
    if (curve) ctx.quadraticCurveTo(0, -27, 8.5, -0.5); else ctx.lineTo(8.5, -0.5);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = gold; ctx.beginPath(); ctx.arc(0, -15, 2.6, 0, Math.PI * 2); ctx.fill();
    ctx.restore(); ctx.globalAlpha = 1;
  }
  function drawParachutes(snapshot) {
    snapshot.parachutes.forEach(function (pa) {
      var t = pa.age / pa.life;
      ctx.save(); ctx.globalAlpha = Math.max(0, 1 - t);
      drawParachuteCanopy(pa.x, pa.y, 1 - 0.35 * t);
      ctx.restore();
    });
  }

  function drawCannons(snapshot) {
    /* SnowTale fireSnowballCannon: red/gold barrel + glowing fuse + carriage wheel + rising smoke puffs. */
    var scene = ZU_TOKENS.scene, colors = ZU_TOKENS.color;
    var red = colors["c-danger"].fallback, gold = scene["env-sun"], wood = zuThemeMix(scene["env-sun-dusk"], scene["env-cloud-storm"], 0.45), snow = scene["env-snow-crystal"];
    snapshot.cannons.forEach(function (cn) {
      var pop = cn.age < 0.14 ? 0.1 + (cn.age / 0.14) * 1.02 : cn.age < 0.24 ? 1.12 - ((cn.age - 0.14) / 0.1) * 0.12 :
        cn.age > cn.life - 0.24 ? Math.max(0.1, (cn.life - cn.age) / 0.24) : 1;
      var alpha = cn.age > cn.life - 0.24 ? Math.max(0, (cn.life - cn.age) / 0.24) : 1;
      ctx.save(); ctx.globalAlpha = alpha;
      ctx.translate(cn.x - cn.dir * cn.recoil, cn.y); ctx.scale(cn.dir * pop, pop);
      /* Barrel */
      ctx.save(); ctx.translate(0, -11); ctx.rotate(-cn.aim);
      ctx.fillStyle = gold; ctx.beginPath(); ctx.arc(-6.5, 0, 3.4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = red; ctx.strokeStyle = gold; ctx.lineWidth = 1.4;
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") ctx.roundRect(-5, -5.5, 24, 11, 3.2); else ctx.rect(-5, -5.5, 24, 11);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = gold; ctx.fillRect(17, -7, 5, 14);
      if (!cn.fired) {
        ctx.fillStyle = gold; ctx.beginPath(); ctx.arc(-3, -7, 2.5 + Math.sin(cn.age * 35) * 0.6, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
      /* Wooden carriage wheel */
      ctx.fillStyle = wood; ctx.strokeStyle = gold; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.arc(-1, -7.5, 7.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = gold; ctx.beginPath(); ctx.arc(-1, -7.5, 2.5, 0, Math.PI * 2); ctx.fill();
      /* Rising smoke puffs after shot */
      if (cn.fired) {
        [0.5, 1.05, 1.7].forEach(function (st) {
          var sa = cn.age - st;
          if (sa > 0 && sa < 0.75) {
            var pt = sa / 0.75;
            ctx.globalAlpha = alpha * 0.65 * (1 - pt); ctx.fillStyle = snow;
            ctx.beginPath(); ctx.arc(Math.cos(cn.aim) * 22 + pt * 14, -11 - Math.sin(cn.aim) * 22 - pt * 26, 3.5 + pt * 6, 0, Math.PI * 2); ctx.fill();
          }
        });
      }
      ctx.restore();
    });
    ctx.globalAlpha = 1;
  }
  function drawBuddies(snapshot) {
    if (typeof zuThemeWinterShapes !== "object" || !zuThemeWinterShapes) return;
    var scene = ZU_TOKENS.scene, danger = ZU_TOKENS.color["c-danger"].fallback;
    var ink = { R: danger, G: ZU_TOKENS.color["c-success"].fallback, Y: scene["env-sun"], K: scene["env-cloud-storm"], C: danger,
      F: scene["env-snow-crystal"], S: scene["env-frost"], W: scene["env-sun-dawn"], N: scene["env-rain"], O: scene["env-heat"], B: scene["env-sun-dusk"] };
    function paintPart(part, ox, oy, rot, sc) {
      var type = part[0], cos = Math.cos(rot), sin = Math.sin(rot);
      var at = function (px, py) { return [ox + (px * cos - py * sin) * sc, oy - (px * sin + py * cos) * sc]; };
      var fillIt = function (code) { ctx.globalAlpha = code === "C" ? 0.74 : 1; ctx.fillStyle = ink[code]; ctx.fill(); ctx.globalAlpha = 1; };
      var pr = rot + (type === "e" || type === "r" ? (type === "e" ? part[6] : part[7]) || 0 : 0);
      if (type === "e" || type === "c") {
        var p = at(part[1], part[2]); ctx.beginPath();
        ctx.ellipse(p[0], p[1], (type === "e" ? part[3] : part[3] * 2) * sc / 2, (type === "e" ? part[4] : part[3] * 2) * sc / 2, -pr, 0, Math.PI * 2);
        fillIt(part[type === "e" ? 5 : 4]); return;
      }
      ctx.beginPath();
      if (type === "r") {
        var hw = part[3] / 2, hh = part[4] / 2, rad = part[5];
        var corners = [[hw - rad, hh - rad, 0], [-hw + rad, hh - rad, 90], [-hw + rad, -hh + rad, 180], [hw - rad, -hh + rad, 270]];
        for (var c = 0; c < 4; c++) for (var a = 0; a <= 3; a++) {
          var ang = (corners[c][2] + a * 30) * Math.PI / 180;
          var rp = at(part[1] + corners[c][0] + rad * Math.cos(ang), part[2] + corners[c][1] + rad * Math.sin(ang));
          if (c === 0 && a === 0) ctx.moveTo(rp[0], rp[1]); else ctx.lineTo(rp[0], rp[1]);
        }
        ctx.closePath(); fillIt(part[6]); return;
      }
      for (var s = type === "s" ? 3 : 2; s < part.length; s++) {
        var seg = part[s];
        if (seg[0] === "m" || seg[0] === "l") { var sp = at(seg[1], seg[2]); if (seg[0] === "m") ctx.moveTo(sp[0], sp[1]); else ctx.lineTo(sp[0], sp[1]); }
        else { var cp = at(seg[1], seg[2]), ep = at(seg[3], seg[4]); ctx.quadraticCurveTo(cp[0], cp[1], ep[0], ep[1]); }
      }
      if (type === "p") { ctx.closePath(); fillIt(part[1]); return; }
      ctx.strokeStyle = ink[part[1]]; ctx.lineWidth = part[2] * sc; ctx.lineCap = "round"; ctx.stroke();
    }
    snapshot.buddies.forEach(function (b) {
      var fig = zuThemeWinterShapes[b.kind];
      if (!fig) return;
      ctx.save();
      ctx.translate(b.x, b.y - (b.hopY || 0));
      if (b.hasParachute) {
        ctx.save(); if (ctx.rotate) ctx.rotate((b.parachuteSway || 0) * 0.55);
        drawParachuteCanopy(0, -48, 1.2);
        ctx.restore();
      }
      if (b.wallSide !== 0) {
        ctx.rotate(b.wallSide < 0 ? Math.PI / 2 : -Math.PI / 2);
      } else {
        var spinAngle = b.spinT > 0 && b.spinDur > 0 ? (1 - b.spinT / b.spinDur) * Math.PI * 2 : 0;
        if (ctx.rotate) ctx.rotate((b.tilt || 0) + spinAngle);
      }
      var sc = 1.24;
      ctx.scale((b.dir < 0 ? -1 : 1) * (b.scaleX || 1), b.scaleY || 1);
      var stride = b.walking ? Math.sin(animationTime * 11 + b.idx) : 0;
      for (var i = 0; i < fig.back.length; i++) paintPart(fig.back[i], 0, 0, 0, sc);
      paintPart(fig.feet[0], 0, -Math.max(0, stride * 1.8), 0, sc);
      for (var j = 0; j < fig.body.length; j++) paintPart(fig.body[j], 0, 0, 0, sc);
      paintPart(fig.feet[1], 0, -Math.max(0, -stride * 1.8), 0, sc);
      for (var f = 0; f < fig.front.length; f++) paintPart(fig.front[f], 0, 0, 0, sc);
      for (var h = 0; h < fig.head.parts.length; h++) paintPart(fig.head.parts[h], fig.head.at[0] * sc, -fig.head.at[1] * sc, 0, sc);
      for (var p = 0; p < fig.paw.parts.length; p++) paintPart(fig.paw.parts[p], fig.paw.at[0] * sc, -fig.paw.at[1] * sc, b.pawSwing || 0, sc);
      if (b.carriedGift !== null && b.carriedGift !== undefined) {
        ctx.fillStyle = ink.R; ctx.fillRect(-7, -58, 14, 12);
        ctx.fillStyle = ink.Y; ctx.fillRect(-1.5, -58, 3, 12); ctx.fillRect(-7, -53.5, 14, 3);
      }
      ctx.restore();
    });
  }
  function fault(reason) {
    if (disposed) return;
    if (reason === "budget_long_frame") park(); else dispose();
    try { if (typeof opts.onFault === "function") opts.onFault(reason); } catch (e) { }
  }
  function schedule(ticket) {
    try { frame = opts.window.requestAnimationFrame(function (time) { tick(ticket, time); }); }
    catch (e) { fault("frame_unavailable"); }
  }
  function tick(ticket, time) {
    if (disposed || !active || ticket !== epoch) return;
    frame = null;
    try {
      /* 2.1 A02-06：hidden（可见性瞬态）→ suspend 保状态；真失效（代际失效/坏帧）才 fault */
      if (!Number.isFinite(time)) { fault("host_changed"); return; }
      if (!visible()) { suspend(); return; }
      if (opts.isCurrent() !== true) { fault("host_changed"); return; }
      var interval = host.busy ? 1000 / 15 : 1000 / 30;
      if (lastDraw === null || time - lastDraw >= interval) {
        var start = opts.now();
        if (lastTime !== null) {
          var delta = Math.max(0, (time - lastTime) / 1000);
          opts.simulation.advance(delta);
          animationTime += Math.min(delta, 0.067);
        }
        lastTime = time; lastDraw = time; draw();
        var elapsed = opts.now() - start;
        longFrames = elapsed > 50 ? longFrames + 1 : 0;
        if (longFrames >= 3) { fault("budget_long_frame"); return; }
      }
      if (active && ticket === epoch) schedule(ticket);
    } catch (e) { fault("render_failed"); }
  }
  function mount(snapshot) {
    if (disposed || canvas || !validHost(snapshot) || !opts.scope || typeof opts.scope.defer !== "function" ||
        !opts.root || typeof opts.root.appendChild !== "function" || typeof opts.isCurrent !== "function" ||
        typeof opts.now !== "function" || !opts.window || !visible()) return false;
    try {
      host = { viewport: { width: snapshot.viewport.width, height: snapshot.viewport.height }, appearance: snapshot.appearance,
        reduceMotion: snapshot.reduceMotion !== false, busy: snapshot.busy !== false,
        surfaces: Array.isArray(snapshot.surfaces) && snapshot.surfaces.length
          ? snapshot.surfaces.map(function (surface) { var r = surface.rect; return { raised: surface.raised, rect: { x: r.x, y: r.y, width: r.width, height: r.height } }; })
          : (host && host.surfaces) || [] };
      canvas = opts.document.createElement("canvas");
      canvas.setAttribute("data-zu-theme-canvas", "");
      canvas.style.cssText = "position:" + (opts.embedded === true ? "absolute" : "fixed") + ";inset:0;pointer-events:none;app-region:no-drag;-webkit-app-region:no-drag";
      var w = snapshot.viewport.width, h = snapshot.viewport.height;
      var dpr = Number.isFinite(opts.window.devicePixelRatio) && opts.window.devicePixelRatio > 0 ? opts.window.devicePixelRatio : 1;
      var scale = Math.min(dpr, 2, Math.sqrt(2000000 / (w * h)), 32767 / w, 32767 / h);
      canvas.width = Math.max(1, Math.floor(w * scale)); canvas.height = Math.max(1, Math.floor(h * scale));
      if (canvas.width * canvas.height > 2000000) throw new Error("canvas budget");
      canvas.style.width = opts.embedded === true ? "100%" : w + "px";
      canvas.style.height = opts.embedded === true ? "100%" : h + "px";
      ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no context");
      opts.scope.defer(dispose);
      /* 2.1 A02-06：hidden 与 Pixi 后端对齐为 suspend（pause 保状态，恢复走既有 reconcile→
       * provider.resume 链），不再 fault("host_changed") 整组 revoke＋重挂。pagehide（真离开）维持 fault。 */
      var visibility = function () { if (opts.document.visibilityState !== "visible") suspend(); };
      var pagehide = function () { fault("host_changed"); };
      bindings.push([opts.document, "visibilitychange", visibility]);
      opts.document.addEventListener("visibilitychange", visibility);
      bindings.push([opts.window, "pagehide", pagehide]);
      opts.window.addEventListener("pagehide", pagehide);
      opts.root.appendChild(canvas);
      if (opts.isCurrent() !== true) throw new Error("stale");
      if (host.reduceMotion || opts.quality === "eco") { draw(); return true; }
      active = true; var ticket = ++epoch; schedule(ticket);
      if (!active) { dispose(); return false; }
      return active;
    } catch (e) { dispose(); return false; }
  }
  /* Lifecycle parity with the Pixi backend (contract 03 §3): suspend hides nothing here (the
   * canvas keeps its last painted frame), resume restarts the single RAF loop with a fresh
   * time baseline — never catching up history — and static previews stay static (one draw,
   * no loop). updateHost re-reads viewport/surfaces/appearance/busy and resizes the backing
   * store under the same 2M pixel budget as mount; physical coordinates stay CSS px. */
  function suspend() {
    if (disposed) return false;
    park();
    /* Visual parity with the Pixi backend: a covered (modal/dialog) scene hides its canvas
     * instead of freezing the last frame in place, so the area around dialogs looks the same
     * on both render paths. resume() restores it. */
    if (canvas) { try { canvas.style.visibility = "hidden"; } catch (e) { } }
    return true;
  }
  function resume() {
    if (disposed || !canvas || !host) return false;
    if (!visible() || opts.isCurrent() !== true) return false;
    try { canvas.style.visibility = ""; } catch (e) { }
    lastTime = null;
    if (host.reduceMotion || opts.quality === "eco") {
      try { draw(); } catch (error) { fault("render_failed"); return false; }
      return true;
    }
    if (!active) { active = true; var ticket = ++epoch; schedule(ticket); }
    return active;
  }
  function updateHost(next) {
    if (disposed || !canvas || !validHost(next)) return false;
    var prevW = host ? host.viewport.width : 0, prevH = host ? host.viewport.height : 0;
    host = { viewport: { width: next.viewport.width, height: next.viewport.height }, appearance: next.appearance,
      reduceMotion: next.reduceMotion !== false, busy: next.busy !== false,
      surfaces: Array.isArray(next.surfaces) && next.surfaces.length
        ? next.surfaces.map(function (surface) { var r = surface.rect; return { raised: surface.raised, rect: { x: r.x, y: r.y, width: r.width, height: r.height } }; })
        : (host && host.surfaces) || [] };
    var w = host.viewport.width, h = host.viewport.height;
    var dpr = Number.isFinite(opts.window.devicePixelRatio) && opts.window.devicePixelRatio > 0 ? opts.window.devicePixelRatio : 1;
    if (w !== prevW || h !== prevH || dpr !== updateHost.__lastDpr) {
      updateHost.__lastDpr = dpr;   /* 复审 D4：纯 DPR 变化（跨屏/缩放）同样重算背板，CSS 视口不变也生效 */
      var scale = Math.min(dpr, 2, Math.sqrt(2000000 / (w * h)), 32767 / w, 32767 / h);
      canvas.width = Math.max(1, Math.floor(w * scale)); canvas.height = Math.max(1, Math.floor(h * scale));
      if (canvas.width * canvas.height > 2000000) { fault("canvas budget"); return false; }
      canvas.style.width = opts.embedded === true ? "100%" : w + "px";
      canvas.style.height = opts.embedded === true ? "100%" : h + "px";
    }
    if (!active) {
      try { draw(); } catch (error) { fault("render_failed"); return false; }
    }
    return true;
  }
  function redraw() {
    if (disposed || !canvas || !visible() || !opts.isCurrent()) return false;
    if (!active) { try { draw(); } catch (error) { fault("render_failed"); return false; } }
    return true;
  }
  function diagnostics() { return { frames: drawnFrames, particles: particles, objects: objects, pixels: backingPixels, regions: regions, active: active, failedModules: Object.keys(failedModules) }; }
  function setAppearance(value) {
    if (disposed || !host || (value !== "dark" && value !== "light")) return false;
    host.appearance = value;
    return redraw();
  }
  return { mount: mount, park: park, suspend: suspend, resume: resume, updateHost: updateHost,
    dispose: dispose, redraw: redraw, setAppearance: setAppearance, diagnostics: diagnostics };
}
