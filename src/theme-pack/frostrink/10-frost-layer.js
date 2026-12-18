/* FrostRink frosted glass overlay & crystalline ice-crack canvas renderer.
 * Positions strictly over the verified composer shell with pointer-events:none,
 * smooth CSS freeze/thaw transitions, adaptive dark/light frost palettes and
 * procedural corner frost crystals + ice cracks. */
function zuFrostRinkCreateLayer(opts) {
  var doc = opts.document, win = opts.window, hostLayer = opts.layer, res = opts.res || null;
  var box = doc.createElement("div");
  box.setAttribute("data-zu-frostrink-box", "1");
  box.style.cssText =
    "position:fixed;pointer-events:none;overflow:hidden;box-sizing:border-box;" +
    "opacity:0;transform:scale(0.996);will-change:opacity,transform;" +
    "transition:opacity 240ms ease,transform 240ms ease;z-index:2;";

  var frostCanvas = doc.createElement("canvas");
  frostCanvas.setAttribute("aria-hidden", "true");
  frostCanvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;display:block;";

  var sceneCanvas = doc.createElement("canvas");
  sceneCanvas.setAttribute("aria-hidden", "true");
  sceneCanvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;display:block;image-rendering:pixelated;";

  box.appendChild(frostCanvas);
  box.appendChild(sceneCanvas);
  if (hostLayer && typeof hostLayer.appendChild === "function") hostLayer.appendChild(box);
  if (res) res.add("canvases", 2);

  var lastGeomSig = "", lastFrostSig = "";
  var width = 0, height = 0, dpr = 1;

  function drawCracks(ctx, w, h, dark, enabled) {
    ctx.clearRect(0, 0, w, h);
    /* Edge frost vignette */
    var grad = ctx.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.18, w * 0.5, h * 0.5, Math.max(w, h) * 0.65);
    if (dark) {
      grad.addColorStop(0, "rgba(182,224,252,0.04)");
      grad.addColorStop(0.75, "rgba(154,208,248,0.16)");
      grad.addColorStop(1, "rgba(216,240,255,0.34)");
    } else {
      grad.addColorStop(0, "rgba(235,248,255,0.08)");
      grad.addColorStop(0.72, "rgba(196,230,254,0.28)");
      grad.addColorStop(1, "rgba(148,205,248,0.42)");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    if (!enabled) return;

    /* Crisp crystalline corner frost & hairline ice cracks (matching AI Studio winter motif) */
    ctx.save();
    ctx.lineCap = "round";
    var crackStroke = dark ? "rgba(225,244,255,0.52)" : "rgba(255,255,255,0.86)";
    var crackShadow = dark ? "rgba(92,162,224,0.36)" : "rgba(128,184,230,0.48)";

    function strokeBranch(pts, lineW) {
      if (pts.length < 2) return;
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.strokeStyle = crackShadow;
      ctx.lineWidth = lineW + 1.2;
      ctx.stroke();
      ctx.strokeStyle = crackStroke;
      ctx.lineWidth = lineW;
      ctx.stroke();
    }

    /* Bottom-left hairline crack */
    strokeBranch([[2, h * 0.72], [w * 0.07, h * 0.76], [w * 0.12, h * 0.88], [w * 0.15, h - 2]], 1.1);
    /* Top-right crystalline fracture */
    strokeBranch([[w - 2, h * 0.18], [w - Math.min(72, w * 0.12), h * 0.34], [w - Math.min(110, w * 0.19), h * 0.52]], 1.0);
    strokeBranch([[w - Math.min(54, w * 0.09), h * 0.28], [w - Math.min(82, w * 0.14), h * 0.20]], 0.8);
    /* Mid-right skate crack */
    if (w > 340) {
      strokeBranch([[w * 0.58, 2], [w * 0.60, h * 0.34], [w * 0.625, h * 0.56]], 0.9);
      strokeBranch([[w * 0.39, h - 2], [w * 0.41, h * 0.66]], 0.9);
    }

    /* Corner frost fern crystals (top-right & bottom-left) */
    function fern(cx, cy, angle, len, depth) {
      if (depth <= 0 || len < 4) return;
      var ex = cx + Math.cos(angle) * len, ey = cy + Math.sin(angle) * len;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(ex, ey);
      ctx.strokeStyle = dark ? "rgba(216,240,255,0.34)" : "rgba(255,255,255,0.68)";
      ctx.lineWidth = Math.max(0.6, depth * 0.45);
      ctx.stroke();
      var midX = (cx + ex) * 0.5, midY = (cy + ey) * 0.5;
      fern(midX, midY, angle + 0.52, len * 0.55, depth - 1);
      fern(midX, midY, angle - 0.52, len * 0.55, depth - 1);
    }
    fern(w - 4, 6, Math.PI * 0.78, Math.min(34, h * 0.42), 3);
    fern(w - 6, 18, Math.PI * 0.92, Math.min(28, h * 0.34), 2);
    fern(5, h - 5, -Math.PI * 0.22, Math.min(26, h * 0.32), 2);

    /* Subtle frosted sparkle dots */
    var dots = [
      [0.31, 0.74, 1.5], [0.325, 0.78, 1.1], [0.61, 0.24, 1.6], [0.62, 0.30, 1.2],
      [0.64, 0.26, 1.0], [0.18, 0.28, 1.2], [0.84, 0.68, 1.3], [0.46, 0.18, 1.0]
    ];
    ctx.fillStyle = dark ? "rgba(232,248,255,0.45)" : "rgba(255,255,255,0.82)";
    for (var d = 0; d < dots.length; d++) {
      ctx.beginPath();
      ctx.arc(w * dots[d][0], h * dots[d][1], dots[d][2], 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function update(rect, radii, settings, appearance, reduceMotion) {
    var w = Math.max(1, Math.round(rect.width)), h = Math.max(1, Math.round(rect.height));
    var r = radii || { tl: 14, tr: 14, br: 14, bl: 14 };
    var dark = appearance === "dark";
    var blur = Math.max(0, Math.min(10, Math.round(settings.blurPx)));
    var alpha = Math.max(0.35, Math.min(0.95, Number(settings.frostOpacity) || 0.78));
    var geomSig = [Math.round(rect.x), Math.round(rect.y), w, h, Math.round(r.tl), Math.round(r.tr), Math.round(r.br), Math.round(r.bl)].join(",");
    if (geomSig !== lastGeomSig) {
      lastGeomSig = geomSig;
      width = w; height = h;
      dpr = Math.min(2, Math.max(1, Number(win.devicePixelRatio) || 1));
      box.style.left = Math.round(rect.x) + "px";
      box.style.top = Math.round(rect.y) + "px";
      box.style.width = w + "px";
      box.style.height = h + "px";
      box.style.borderRadius = [r.tl, r.tr, r.br, r.bl].map(function (v) { return Math.round(v) + "px"; }).join(" ");
      frostCanvas.width = Math.round(w * dpr);
      frostCanvas.height = Math.round(h * dpr);
      lastFrostSig = "";
    }
    var frostSig = [dark ? "d" : "l", blur, alpha.toFixed(2), settings.frostCracks ? "1" : "0", reduceMotion ? "rm" : "an"].join("|");
    if (frostSig !== lastFrostSig) {
      lastFrostSig = frostSig;
      box.style.transition = reduceMotion ? "none" : "opacity 240ms ease,transform 240ms ease";
      box.style.backdropFilter = blur > 0 ? "blur(" + blur + "px) saturate(1.18)" : "none";
      box.style.webkitBackdropFilter = box.style.backdropFilter;
      if (dark) {
        box.style.background =
          "linear-gradient(180deg, rgba(164,212,248," + (alpha * 0.28).toFixed(3) + ") 0%, rgba(128,188,236," + (alpha * 0.22).toFixed(3) + ") 50%, rgba(152,208,248," + (alpha * 0.30).toFixed(3) + ") 100%)";
        box.style.border = "1px solid rgba(186,228,255," + Math.min(0.65, alpha * 0.62).toFixed(3) + ")";
        box.style.boxShadow = "inset 0 0 18px rgba(176,226,255,0.22), inset 0 1px 0 rgba(235,248,255,0.34)";
      } else {
        box.style.background =
          "linear-gradient(180deg, rgba(210,236,254," + (alpha * 0.86).toFixed(3) + ") 0%, rgba(234,247,255," + (alpha * 0.72).toFixed(3) + ") 52%, rgba(196,228,252," + (alpha * 0.88).toFixed(3) + ") 100%)";
        box.style.border = "1px solid rgba(130,188,236," + Math.min(0.85, alpha * 0.88).toFixed(3) + ")";
        box.style.boxShadow = "inset 0 0 20px rgba(255,255,255,0.68), inset 0 1px 0 rgba(255,255,255,0.92)";
      }
      var fctx = null;
      try { fctx = frostCanvas.getContext("2d"); } catch (e) { }
      if (fctx) {
        fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawCracks(fctx, w, h, dark, settings.frostCracks !== false);
      }
    }
    return { width: width, height: height, canvas: sceneCanvas };
  }

  function setFrozen(frozen) {
    box.style.opacity = frozen ? "1" : "0";
    box.style.transform = frozen ? "scale(1)" : "scale(0.996)";
  }

  function dispose() {
    try { if (box.parentNode) box.parentNode.removeChild(box); } catch (e) { }
    if (res) res.add("canvases", -2);
  }

  return { update: update, setFrozen: setFrozen, dispose: dispose, element: box, canvas: sceneCanvas };
}
