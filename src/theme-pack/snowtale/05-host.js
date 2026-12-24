/* SnowTale host geometry reader. The generic read gate (zuThemeReadWorkspaceGate,
 * zuThemeExternalState) lives in the neighbouring 05a-host-gate.js, a package shard like
 * this one (function declarations hoist, so load order does not matter); everything below
 * reads the verified DOM directly (the isolated world shares the host DOM, spec §2/§8.5.1).
 * zuThemeClipLeavesArea is host-only, so it stays here instead of inflating the gate. */
/* Parse a CSS inset() clip and report whether any positive area remains. Non-inset shapes
 * (circle/ellipse/polygon/path) are treated as "leaves area" to stay permissive: the caller
 * only needs to reject fully clipped subtrees, and a wrong true keeps the previous behaviour
 * of not registering (guarded by the rect/viewport checks). */
function zuThemeClipLeavesArea(clip, node) {
  try {
    var m = /^inset\((.*)\)$/i.exec(String(clip).trim());
    if (!m) return true;
    var body = m[1].trim();
    if (!body) return true;
    var parts = body.split(/\s+/).filter(Boolean);
    if (parts.length > 4) return true;
    var r = node.getBoundingClientRect(), w = r.width, h = r.height;
    if (!(w > 0) || !(h > 0)) return false;
    function px(v, full) {
      v = String(v).trim();
      if (/calc\(/i.test(v)) return NaN;                      // let NaN mean "unknown" -> permissive
      if (/^-?\d*\.?\d+(px)?$/.test(v)) return parseFloat(v);
      var pm = /^(-?\d*\.?\d+)%$/.exec(v);
      if (pm) return parseFloat(pm[1]) / 100 * full;
      return NaN;
    }
    var top = px(parts[0], h), right = parts.length > 1 ? px(parts[1], w) : top,
        bottom = parts.length > 2 ? px(parts[2], h) : top, left = parts.length > 3 ? px(parts[3], w) : right;
    if (![top, right, bottom, left].every(Number.isFinite)) return true;
    return (w - left - right) > 0.5 && (h - top - bottom) > 0.5;
  } catch (e) { return true; }
}
/* Pure rounded-rect & surface profile helpers (viewport CSS px, Y down). */
/* corner-shape（CSS Borders 4）。宿主输入框卡片在支持的引擎上是 squircle：同样的半径下比圆弧更贴角——ZCode 4.2.1 的
 * [data-composer-layout] 在 @supports 里写 corner-shape: squircle; border-radius: 32px，按圆弧建模时雪的底线整段落在卡片可见边角
 * 里侧 3–11px，压出「圆角细尖角」（2026-12-19 隔离实例：32px 红框对照物＋命中测试量实）。形状记成超椭圆指数 n：角内
 * (1−u)^n + (1−v)^n = 1，u、v 是离角端点的距离各占半径的比例；圆弧 n＝2。引擎把计算值序列化成 superellipse(k)，n＝2^k：
 * squircle＝superellipse(2)→4、round＝superellipse(1)→2、bevel＝superellipse(0)→1（Chromium 152 上逐个量过）。直角
 * （square＝superellipse(infinity)）与超出上限的指数都夹到 256：曲线贴到方角上，比回落圆弧更接近真实边角。认不出的值、
 * 以及凹角（scoop／notch，n<1）一律按圆弧。指数随 radii 走（etl／etr／ebr／ebl，只在不是圆弧时带上）。 */
function zuThemeCornerExp(text) {
  var t = String(text === undefined || text === null ? "" : text).trim().toLowerCase();
  if (t === "squircle") return 4;
  if (t === "bevel") return 1;
  if (t === "square" || t === "superellipse(infinity)") return 256;
  var m = /^superellipse\((-?\d+(?:\.\d+)?)\)$/.exec(t);
  if (!m) return 2;
  var n = Math.pow(2, parseFloat(m[1]));
  return n >= 256 ? 256 : n >= 1 ? n : 2;
}
/* 角内下落量：r 半径，u 离切点的距离占半径的比例（0＝切点，1＝角的端点），e 超椭圆指数（缺省圆弧）。 */
function zuThemeCornerDrop(r, u, e) {
  u = Math.max(0, Math.min(1, u));
  if (!(typeof e === "number" && e >= 1) || e === 2) return r * (1 - Math.sqrt(Math.max(0, 1 - u * u)));
  return r * (1 - Math.pow(1 - Math.pow(u, e), 1 / e));
}
function zuThemeNormalizeRadii(raw, width, height) {
  var w = Math.max(0, Number(width) || 0), h = Math.max(0, Number(height) || 0);
  var tl = Math.max(0, Number(raw && raw.tl) || 0);
  var tr = Math.max(0, Number(raw && raw.tr) || 0);
  var br = Math.max(0, Number(raw && raw.br) || 0);
  var bl = Math.max(0, Number(raw && raw.bl) || 0);
  if (w <= 0 || h <= 0) return Object.freeze({ tl: 0, tr: 0, br: 0, bl: 0 });
  /* CSS Backgrounds & Borders Level 3 corner overlap scale-down factor */
  var f = 1;
  if (tl + tr > w) f = Math.min(f, w / (tl + tr));
  if (bl + br > w) f = Math.min(f, w / (bl + br));
  if (tl + bl > h) f = Math.min(f, h / (tl + bl));
  if (tr + br > h) f = Math.min(f, h / (tr + br));
  var out = { tl: tl * f, tr: tr * f, br: br * f, bl: bl * f };
  /* 超椭圆指数（zuThemeCornerExp）只在半径 > 0 且不是圆弧时随行；圆弧仍是原来的四键对象 */
  ["tl", "tr", "br", "bl"].forEach(function (c) {
    var e = raw && raw["e" + c];
    if (out[c] > 0 && typeof e === "number" && e >= 1 && e <= 256 && e !== 2) out["e" + c] = e;
  });
  return Object.freeze(out);
}

function zuThemeParseRadii(style, width, height) {
  if (!style) return zuThemeNormalizeRadii(null, width, height);
  function parseOne(val, ref) {
    if (typeof val !== "string" || !val) return 0;
    var tok = val.trim().split(/\s+/)[0];
    if (!tok) return 0;
    if (tok.endsWith("%")) {
      var pct = parseFloat(tok);
      return Number.isFinite(pct) ? (pct / 100) * ref : 0;
    }
    var px = parseFloat(tok);
    return Number.isFinite(px) && px > 0 ? px : 0;
  }
  var ref = Math.min(width || 0, height || 0);
  var fallback = parseOne(style.borderRadius, ref);
  var tl = style.borderTopLeftRadius !== undefined ? parseOne(style.borderTopLeftRadius, ref) : fallback;
  var tr = style.borderTopRightRadius !== undefined ? parseOne(style.borderTopRightRadius, ref) : fallback;
  var br = style.borderBottomRightRadius !== undefined ? parseOne(style.borderBottomRightRadius, ref) : fallback;
  var bl = style.borderBottomLeftRadius !== undefined ? parseOne(style.borderBottomLeftRadius, ref) : fallback;
  return zuThemeNormalizeRadii({ tl: tl, tr: tr, br: br, bl: bl,
    etl: zuThemeCornerExp(style.cornerTopLeftShape), etr: zuThemeCornerExp(style.cornerTopRightShape),
    ebr: zuThemeCornerExp(style.cornerBottomRightShape), ebl: zuThemeCornerExp(style.cornerBottomLeftShape) }, width, height);
}

function zuThemeTopProfileY(x, rect, radii) {
  var xL = rect.x, xR = rect.x + rect.width, yT = rect.y;
  var tl = radii ? radii.tl : 0, tr = radii ? radii.tr : 0;
  if (tl > 0.01 && x < xL + tl) {
    var uL = Math.max(-1, Math.min(0, (x - (xL + tl)) / tl));
    return yT + zuThemeCornerDrop(tl, -uL, radii && radii.etl);
  }
  if (tr > 0.01 && x > xR - tr) {
    var uR = Math.max(0, Math.min(1, (x - (xR - tr)) / tr));
    return yT + zuThemeCornerDrop(tr, uR, radii && radii.etr);
  }
  return yT;
}

function zuThemeBottomProfileY(x, rect, radii) {
  var xL = rect.x, xR = rect.x + rect.width, yB = rect.y + rect.height;
  var bl = radii ? radii.bl : 0, br = radii ? radii.br : 0;
  if (bl > 0.01 && x < xL + bl) {
    var uL = Math.max(-1, Math.min(0, (x - (xL + bl)) / bl));
    return yB - zuThemeCornerDrop(bl, -uL, radii && radii.ebl);
  }
  if (br > 0.01 && x > xR - br) {
    var uR = Math.max(0, Math.min(1, (x - (xR - br)) / br));
    return yB - zuThemeCornerDrop(br, uR, radii && radii.ebr);
  }
  return yB;
}

function zuThemeFindComposerShell(composer, visibleFn, getStyle) {
  if (!composer || typeof composer.querySelector !== "function") return null;
  var surface = composer.querySelector(".chat-composer-input-surface");
  if (!visibleFn(surface)) return null;
  /* Highspeed or draft contextHeader renders the visible rounded shell on .chat-composer-input-surface itself;
   * normal conversations render the visible rounded bg-input shell on inner [data-composer-layout]. */
  var isHighspeed = typeof surface.getAttribute === "function" && surface.getAttribute("data-highspeed-composer") === "true";
  var surfStyle = getStyle ? getStyle(surface) : null;
  var bgText = surfStyle && typeof surfStyle.backgroundColor === "string" ? surfStyle.backgroundColor.trim() : "";
  var surfBg = !!bgText && bgText !== "transparent" && !/,\s*0(?:\.0+)?\s*\)$/.test(bgText);
  if (isHighspeed || surfBg) return surface;
  var inner = typeof surface.querySelector === "function" ? surface.querySelector("[data-composer-layout]") : null;
  if (inner && visibleFn(inner)) return inner;
  return surface;
}

/* Host observations are supplied by a verified adapter; no selector fallback,
 * listener or geometry read is performed by this pure snapshot boundary. */
function zuThemeHostSnapshot(observation) {
  function fail(reason) { return { ok: false, reason: reason }; }
  if (!observation || observation.hostId !== "zcode" || observation.mobile !== false) return fail("unsupported_host");
  if (observation.visible !== true) return fail("hidden");
  if (observation.focused !== true) return fail("blur");
  if (observation.covered !== false || observation.modal !== false || observation.viewKind !== "workspace") return fail("covered");
  var viewport = observation.viewport;
  if (!viewport || !Number.isFinite(viewport.width) || !Number.isFinite(viewport.height) || viewport.width <= 0 || viewport.height <= 0 || !Number.isFinite(viewport.width * viewport.height) ||
      !Number.isSafeInteger(observation.rev) || observation.rev < 0 || !Array.isArray(observation.surfaces) || observation.surfaces.length > 64 ||
      !Array.isArray(observation.protectedRects) || observation.protectedRects.length > 64 ||
      !Array.isArray(observation.capabilities) || observation.capabilities.length > 64 ||
      !observation.capabilities.every(function (value) { return typeof value === "string"; }) ||
      !Array.isArray(observation.channels) || observation.channels.length > 16 ||
      !observation.channels.every(function (value) { return typeof value === "string"; }) ||
      (observation.appearance !== "light" && observation.appearance !== "dark")) return fail("no_surface");
  var protectedRects = [];
  for (var j = 0; j < observation.protectedRects.length; j++) {
    var protectedRect = observation.protectedRects[j];
    if (!protectedRect || ![protectedRect.x, protectedRect.y, protectedRect.width, protectedRect.height].every(Number.isFinite) ||
        protectedRect.width < 0 || protectedRect.height < 0 || !Number.isFinite(protectedRect.x + protectedRect.width) ||
        !Number.isFinite(protectedRect.y + protectedRect.height)) return fail("no_surface");
    protectedRects.push(Object.freeze({ x: protectedRect.x, y: protectedRect.y, width: protectedRect.width, height: protectedRect.height }));
  }
  function subtract(box, p, dock) {
    var left = Math.max(box.x, p.x), top = Math.max(box.y, p.y);
    var r = Math.min(box.right, p.x + p.width), b = Math.min(box.bottom, p.y + p.height);
    if (!(r > left && b > top)) return [box];
    var next = [];
    if (dock) {
      // Only the strip directly above the verified dock has a ledge.
      if (left > box.x) next.push({ x: box.x, y: box.y, right: left, bottom: box.bottom });
      if (r < box.right) next.push({ x: r, y: box.y, right: box.right, bottom: box.bottom });
      if (top > box.y) next.push({ x: left, y: box.y, right: r, bottom: top });
      if (b < box.bottom) next.push({ x: left, y: b, right: r, bottom: box.bottom });
      return next;
    }
    if (top > box.y) next.push({ x: box.x, y: box.y, right: box.right, bottom: top });
    if (b < box.bottom) next.push({ x: box.x, y: b, right: box.right, bottom: box.bottom });
    if (left > box.x) next.push({ x: box.x, y: top, right: left, bottom: b });
    if (r < box.right) next.push({ x: r, y: top, right: box.right, bottom: b });
    return next;
  }
  var surfaces = [], ids = Object.create(null);
  var layeredOut = [], hasLayered = false;
  function freezeOccluders(list) {
    var out = [];
    if (!Array.isArray(list)) return Object.freeze(out);
    for (var oi = 0; oi < list.length && out.length < 32; oi++) {
      var o = list[oi];
      if (!o || ![o.x, o.y, o.width, o.height].every(Number.isFinite) || o.width <= 0 || o.height <= 0) continue;
      out.push(Object.freeze({
        role: typeof o.role === "string" ? o.role : "solid",
        x: o.x, y: o.y, width: o.width, height: o.height,
        radii: zuThemeNormalizeRadii(o.radii, o.width, o.height)
      }));
    }
    return Object.freeze(out);
  }
  for (var i = 0; i < observation.surfaces.length; i++) {
    var surface = observation.surfaces[i], rect = surface && surface.rect;
    if (!surface || typeof surface.id !== "string" || !/^[a-zA-Z0-9._-]{1,80}$/.test(surface.id) || ids[surface.id] ||
        surface.connected !== true || surface.visible !== true || surface.inert !== false || surface.legal !== true ||
        !Number.isSafeInteger(surface.epoch) || surface.epoch < 0 || !rect ||
        ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0 ||
        !Number.isFinite(rect.x + rect.width) || !Number.isFinite(rect.y + rect.height)) continue;
    var x = Math.max(0, rect.x), y = Math.max(0, rect.y);
    var right = Math.min(viewport.width, rect.x + rect.width), bottom = Math.min(viewport.height, rect.y + rect.height);
    if (!(right > x && bottom > y)) continue;
    ids[surface.id] = true;
    if (surface.layered === true) {
      hasLayered = true;
      var lBounds = Object.freeze({ x: x, y: y, width: right - x, height: bottom - y });
      var lRadii = zuThemeNormalizeRadii(surface.radii, lBounds.width, surface.shellHeight || lBounds.height);
      var lSpan = surface.supportSpan && Number.isFinite(surface.supportSpan.left) && Number.isFinite(surface.supportSpan.right)
        ? Object.freeze({ left: Math.max(x, surface.supportSpan.left), right: Math.min(right, surface.supportSpan.right) })
        : Object.freeze({ left: x, right: right });
      var lAllowed = surface.allowed ? Object.freeze({
        snow: surface.allowed.snow !== false,
        pet: surface.allowed.pet !== false,
        vehicle: surface.allowed.vehicle !== false,
        snowball: surface.allowed.snowball !== false,
        snowman: surface.allowed.snowman !== false,
        maxConcurrentActors: Number.isInteger(surface.allowed.maxConcurrentActors) ? surface.allowed.maxConcurrentActors : 6
      }) : Object.freeze({ snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 });
      var lItem = {
        id: surface.id, sourceId: surface.id, epoch: surface.epoch,
        paneKey: typeof surface.paneKey === "string" ? surface.paneKey : null,
        kind: surface.kind === "capsule" ? "capsule" : (surface.kind === "ledge" ? "ledge" : "floor"),
        role: typeof surface.role === "string" ? surface.role : (surface.kind === "capsule" ? "capsule" : (surface.kind === "ledge" ? "composer" : "ground")),
        subtype: typeof surface.subtype === "string" ? surface.subtype : null,
        layerKey: typeof surface.layerKey === "string" ? surface.layerKey : (surface.role || "ground"),
        rect: lBounds, radii: lRadii, supportSpan: lSpan,
        occluders: freezeOccluders(surface.occluders),
        allowed: lAllowed,
        maxDepth: Number.isFinite(surface.maxDepth) && surface.maxDepth > 0 ? surface.maxDepth : null,
        degradeReason: typeof surface.degradeReason === "string" ? surface.degradeReason : null
      };
      layeredOut.push(Object.freeze(lItem));
      continue;
    }
    var pieces = [{ x: x, y: y, right: right, bottom: bottom }];
    for (var k = 0; k < protectedRects.length; k++) {
      var p = protectedRects[k], next = [];
      for (var n = 0; n < pieces.length; n++) {
        next.push.apply(next, subtract(pieces[n], p, surface.dockIndex === k));
      }
      if (next.length > 128) return fail("no_surface");
      pieces = next;
    }
    pieces.sort(function (a, b) { return a.y - b.y || a.x - b.x || a.bottom - b.bottom || a.right - b.right; });
    for (var m = 0; m < pieces.length; m++) {
      var piece = pieces[m];
      var dock = Number.isInteger(surface.dockIndex) && protectedRects[surface.dockIndex];
      var ledge = dock && piece.bottom === dock.y && piece.x >= dock.x && piece.right <= dock.x + dock.width;
      var anchor = null;
      if (dock && dock.width > 0 && dock.height > 0) {
        if (piece.x === dock.x && piece.right === dock.x + dock.width) {
          if (ledge) anchor = "dock-top";
          else if (piece.bottom === bottom && piece.y === dock.y + dock.height) anchor = "dock-bottom";
        } else if (piece.bottom === bottom) {
          if (piece.x === x && piece.right === dock.x) anchor = "dock-left";
          else if (piece.x === dock.x + dock.width && piece.right === right) anchor = "dock-right";
        }
      }
      if (surface.contour && piece.bottom !== bottom) continue;
      surfaces.push({ sourceId: surface.id, epoch: surface.epoch, paneKey: surface.paneKey, anchor: anchor, raised: surface.raised, contour: surface.contour, kind: surface.kind === "ledge" || ledge ? "ledge" : "floor",
        rect: { x: piece.x, y: piece.y, width: piece.right - piece.x, height: piece.bottom - piece.y } });
      if (surfaces.length > 128) return fail("no_surface");
    }
  }
  if (!surfaces.length && !layeredOut.length) return fail("no_surface");
  surfaces.sort(function (a, b) { return b.rect.width * b.rect.height - a.rect.width * a.rect.height || (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0); });
  var unique = [];
  for (var q = 0; q < surfaces.length; q++) {
    var candidate = surfaces[q], cr = candidate.rect;
    var remaining = [{ x: cr.x, y: cr.y, right: cr.x + cr.width, bottom: cr.y + cr.height }];
    for (var u = 0; u < unique.length; u++) {
      var rest = [];
      for (var z = 0; z < remaining.length; z++) rest.push.apply(rest, subtract(remaining[z], unique[u].rect));
      if (rest.length > 128) return fail("no_surface");
      remaining = rest;
    }
    remaining.sort(function (a, b) { return (b.right - b.x) * (b.bottom - b.y) - (a.right - a.x) * (a.bottom - a.y) || a.y - b.y || a.x - b.x; });
    for (var v = 0; v < remaining.length; v++) {
      var region = remaining[v], bounds = Object.freeze({ x: region.x, y: region.y, width: region.right - region.x, height: region.bottom - region.y });
      var kind = region.bottom === cr.y + cr.height ? candidate.kind : "floor";
      var stable = candidate.anchor && region.bottom === cr.y + cr.height && region.x === cr.x && region.right === cr.x + cr.width;
      if (candidate.contour && region.bottom !== cr.y + cr.height) continue;
      var item = { id: candidate.sourceId + ":" + (stable ? candidate.anchor : [bounds.x, bounds.y, bounds.width, bounds.height].join(",")), sourceId: candidate.sourceId, epoch: candidate.epoch, kind: kind, rect: bounds };
      if (typeof candidate.paneKey === "string" && candidate.paneKey) item.paneKey = candidate.paneKey;   /* legacy 回退面：pane 段带到快照（semanticKey 与装饰预算按 pane 分组） */
      if (candidate.raised) item.raised = Object.freeze({ left: candidate.raised.left, right: candidate.raised.right, y: candidate.raised.y });
      unique.push(Object.freeze(item));
      if (unique.length > 128) return fail("no_surface");
    }
  }
  var combined = layeredOut.concat(unique);
  if (!combined.length) return fail("no_surface");
  var kindOrder = { ledge: 0, capsule: 1, floor: 2 };
  combined.sort(function (a, b) { return (kindOrder[a.kind] !== undefined ? kindOrder[a.kind] : 2) - (kindOrder[b.kind] !== undefined ? kindOrder[b.kind] : 2); });
  /* Capsule micro-surfaces are decorative snow caps: under region-budget pressure they yield first so every
   * pane's structural ledge and ground stay inside the 16-surface slice (SnowFX v2.1 R2 · V06).
   * The remainder is handed out by stable pane round-robin — one capsule per pane, then a second, and so on —
   * so a 17th surface only costs its own pane one capsule instead of cutting the list back to six capsules
   * across every pane. Inside a pane, capsules that were present in the previous snapshot sort first (a slot the
   * user can already see is the last thing to go), then by x. `previousSurfaceIds` is an optional list of the
   * ids of the previous snapshot; it never comes from an untrusted source and changes no validation. */
  var rawRegions = combined.length, capsuleRoom = 0;
  if (hasLayered && combined.length > 16) {
    var structural = [], capsules = [];
    for (var ki = 0; ki < combined.length; ki++) (combined[ki].kind === "capsule" ? capsules : structural).push(combined[ki]);
    capsuleRoom = Math.max(0, 16 - structural.length);
    var groups = Object.create(null), paneOrder = [], wasVisible = Object.create(null);
    (observation.previousSurfaceIds || []).forEach(function (id) { wasVisible[id] = true; });
    capsules.forEach(function (c) {
      var key = c.paneKey || "";
      if (!groups[key]) { groups[key] = []; paneOrder.push(key); }
      groups[key].push(c);
    });
    /* Pane order for the cross-pane turns: a pane whose capsule was already visible keeps its turn first, then the
     * order the panes appear in the document (left to right). Never by paneKey string — that is an internal
     * reader id and would hand the last slot to whichever key sorts first (independent review r1-geometry P3-3). */
    paneOrder.sort(function (a, b) {
      var av = groups[a].some(function (c) { return wasVisible[c.id]; }) ? 0 : 1, bv = groups[b].some(function (c) { return wasVisible[c.id]; }) ? 0 : 1;
      return av - bv;   /* stable sort keeps document order among equals */
    });
    paneOrder.forEach(function (key) {
      groups[key].sort(function (a, b) { return (wasVisible[b.id] ? 1 : 0) - (wasVisible[a.id] ? 1 : 0) || a.rect.x - b.rect.x || (a.id < b.id ? -1 : 1); });
    });
    var picked = [];
    for (var round = 0; picked.length < capsuleRoom; round++) {
      var taken = false;
      for (var g = 0; g < paneOrder.length && picked.length < capsuleRoom; g++) {
        if (groups[paneOrder[g]][round]) { picked.push(groups[paneOrder[g]][round]); taken = true; }
      }
      if (!taken) break;
    }
    combined = structural.concat(picked);
  }
  /* 4 panes x (ground + composer + capsule) + sidebar + slack; never silently overwrite a real
   * pane surface with the optional sidebar region. */
  var maxRegions = hasLayered ? 16 : 4;
  /* Counts are honest about what came in: availableRegions is the pre-truncation total, so `truncated` is true
   * whenever anything was dropped (before, the capsule cut ran first and a 17→16 truncation read as "nothing lost"). */
  var availableRegions = rawRegions;
  surfaces = combined.slice(0, maxRegions);
  var sidebar = combined.find(function (region) { return region.sourceId === "sidebar.empty"; });
  if (sidebar && surfaces.indexOf(sidebar) < 0) {
    if (surfaces.length < maxRegions) surfaces.push(sidebar);
    else if (!hasLayered) surfaces[maxRegions - 1] = sidebar;   /* legacy dock fallback keeps its sidebar edge */
  }
  function freezeRects(list, limit) {
    var out = [];
    if (!Array.isArray(list)) return Object.freeze(out);
    for (var fi = 0; fi < list.length && out.length < limit; fi++) {
      var q = list[fi];
      if (!q || ![q.x, q.y, q.width, q.height].every(Number.isFinite) || q.width <= 0 || q.height <= 0) continue;
      var lx = Math.max(0, q.x), ly = Math.max(0, q.y);
      var rx = Math.min(viewport.width, q.x + q.width), by = Math.min(viewport.height, q.y + q.height);
      if (rx > lx && by > ly) out.push(Object.freeze({ x: lx, y: ly, width: rx - lx, height: by - ly }));
    }
    return Object.freeze(out);
  }
  var snowViewport = null;
  if (observation.snowViewport && [observation.snowViewport.x, observation.snowViewport.y, observation.snowViewport.width, observation.snowViewport.height].every(Number.isFinite)) {
    var sv = observation.snowViewport;
    var svX = Math.max(0, sv.x), svY = Math.max(0, sv.y);
    var svR = Math.min(viewport.width, sv.x + sv.width), svB = Math.min(viewport.height, sv.y + sv.height);
    if (svR > svX && svB > svY) snowViewport = Object.freeze({ x: svX, y: svY, width: svR - svX, height: svB - svY });
  }
  if (Array.isArray(observation.hardZones) && observation.hardZones.length > 64) return fail("no_surface");   /* B3：硬区超限不得静默截断 */
  var hardZones = freezeRects(observation.hardZones, 64);
  var readingZones = freezeRects(observation.readingZones, 96);
  return { ok: true, snapshot: Object.freeze({ hostId: "zcode", visible: true, focused: true, rev: observation.rev,
    appearance: observation.appearance, reduceMotion: observation.reduceMotion !== false,
    busy: observation.busy !== false, viewport: Object.freeze({ width: viewport.width, height: viewport.height }),
    surfaces: Object.freeze(surfaces), availableRegions: availableRegions, truncated: availableRegions > maxRegions,
    regionsSelected: surfaces.length, regionsDropped: availableRegions - surfaces.length, capsuleRoom: capsuleRoom,
    protectedTruncated: observation.protectedTruncated === true,
    protectedRects: Object.freeze(protectedRects),
    snowViewport: snowViewport, hardZones: hardZones, readingZones: readingZones,
    capabilities: Object.freeze(observation.capabilities.slice()), channels: Object.freeze(observation.channels.slice()) }) };
}

/* On-demand geometry sampling. The caller owns invalidation and must supply a
 * verified view gate; this function never starts an observer or a frame loop. */
function zuThemeCreateHostReader(opts) {
  var doc = opts.document, win = opts.window, ids = new WeakMap(), tracked = [], nextId = 0, rev = 0, previous = "", lastIds = null;
  /* Freshness tracking for isCurrent(): any mark that could move geometry invalidates the
   * reader, so "not invalidated since the last successful read + workspace root still
   * connected + document still visible" is a sound cheap proxy for "this snapshot is still
   * the truth". The old implementation ran a full re-read (timeline-wide scan) on every
   * reconcile just to compare revision numbers. */
  var dirty = true, lastGood = null;
  /* 复审 B0/B1：失效只作废「快照新鲜度」，绝不重编号节点身份。WeakMap 里的 id 是
   * timeline/胶囊的稳定 surface 身份（physicalSignature 与物理迁移键都消费它）——
   * 以前这里连 WeakMap 一起清空，流式纯文本尾沿也会让 Ground 从 timeline.1.ground
   * 重编号成 timeline.3.ground，物理层判定为承载面更换：活动铲雪车被清、积雪重建。
   * 身份退休本来就有专门机制：read() 尾部的 seen-filter 把本轮未再见到的节点从
   * tracked/WeakMap 中注销（React 真换节点时走的就是那条路）。previous 置空保持
   * 「失效后下一个快照必为新 rev」的旧语义；dirty/lastGood 供 isCurrent 廉价校验。 */
  function invalidate() {
    previous = "";
    dirty = true; lastGood = null;   /* lastIds（上一帧的面 id）保留：它只决定截断时谁先让位，不参与新鲜度判断 */
    pass = null;
  }
  function fail(reason) { invalidate(); return { ok: false, reason: reason }; }
  /* 单趟读数缓存——#993 的「measure 单趟布局缓存」与 SnowFX R2 的「一趟 read() 里的重复读数合并」合流后共用这一张表。
   * 一次 read() 会把几十个节点各量两遍（visible 一次、rect 一次），候选的祖先链又互相重叠：隔离 Electron 真机剖面
   * （2026-12-19）一次结构性重读近 2,800 次 getComputedStyle（实测 2,768 与 2,929）、900 多次 getBoundingClientRect，
   * 绝大多数是重复的。读的过程是同步的、中间不改 DOM，所以按元素记住这一趟的计算样式、矩形与整次量测结果；
   * 表只在一次 read() 里存活（入口重建，finally 与 invalidate() 清掉），read() 之外的调用一律现算，不留跨趟缓存。 */
  var pass = null;
  function styleOf(el) {
    if (typeof win.getComputedStyle !== "function") return null;
    if (!pass) return win.getComputedStyle(el);
    var style = pass.styles.get(el);
    if (!style) { style = win.getComputedStyle(el); pass.styles.set(el, style); }
    return style;
  }
  function rectOf(el) {
    if (!pass) return el.getBoundingClientRect();
    var box = pass.rects.get(el);
    if (!box) { box = el.getBoundingClientRect(); pass.rects.set(el, box); }
    return box;
  }
  /* CSSStyleDeclaration 是实时对象。共享祖先只在本趟解析一次，定位逃逸仍按各自路径计算。 */
  function layoutOf(parent) {
    var cached = pass && pass.layout.get(parent);
    if (cached) return cached;
    var style = styleOf(parent), position = style.position;
    var clips = /^(hidden|clip|scroll|auto)$/;
    var layout = {
      position: position,
      clipX: style.display !== "contents" && clips.test(style.overflowX || style.overflow || ""),
      clipY: style.display !== "contents" && clips.test(style.overflowY || style.overflow || ""),
      visible: style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) !== 0 &&
        style.contentVisibility !== "hidden" && style.contentVisibility !== "auto" &&
        (!style.clipPath || style.clipPath === "none" || zuThemeClipLeavesArea(style.clipPath, parent)),
      containing: position === "absolute" || position === "relative" || position === "fixed" ||
          (!!style.transform && style.transform !== "none") || (!!style.filter && style.filter !== "none") || (!!style.perspective && style.perspective !== "none") ||
          /^(paint|layout|strict|content)/.test(style.contain || "")
    };
    if (pass) pass.layout.set(parent, layout);
    return layout;
  }
  /* Single ancestor walk for both clipping and visibility: the old rect()/visible() pair climbed
   * the same 128-level chain twice and called getComputedStyle up to 256 times per node, which
   * was the main cost of a structural host re-read during AI streaming. */
  function measureRaw(el) {
    var hit = pass && pass.measured.get(el);
    if (hit) return { rect: { x: hit.rect.x, y: hit.rect.y, width: hit.rect.width, height: hit.rect.height }, visible: hit.visible };
    var r = rectOf(el), left = r.left, top = r.top, right = r.left + r.width, bottom = r.top + r.height;
    var parent = el, depth = 0, visibleOk = true;
    /* Clip escape (real Electron, 2026-12-19): the side-pane full view is a fixed layer mounted above an
     * overflow:auto conversation column 803px wide while the view itself is 1392px. Clipping by every overflow
     * ancestor cut the composer and ground surfaces at 1055px — no snow on the right half of the card, the right-hand
     * capsules not carried. An absolutely/fixed positioned box is only clipped by overflow ancestors at or above its
     * containing block: `absolute` searches upward for a positioned/transformed ancestor, `fixed` only for a
     * transformed/filtered/painted-contained one. Visibility still follows every ancestor. */
    var ownStyle = styleOf(el), escape = ownStyle && ownStyle.position === "fixed" ? 2 : (ownStyle && ownStyle.position === "absolute" ? 1 : 0);
    while (parent && depth++ < 128) {
      var layout = layoutOf(parent), position = layout.position;
      if (!layout.visible) visibleOk = false;
      if (parent !== el && escape && layout.containing && (escape === 1 || position !== "fixed")) escape = 0;
      if ((parent === el || !escape) && (layout.clipX || layout.clipY)) {
        var box = rectOf(parent);
        if (layout.clipX) { left = Math.max(left, box.left); right = Math.min(right, box.left + box.width); }
        if (layout.clipY) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.top + box.height); }
      }
      if (parent !== el && !escape) { if (position === "absolute") escape = 1; else if (position === "fixed") escape = 2; }
      parent = parent.parentElement;
    }
    if (parent) throw new Error("ancestor depth");
    var measured = { rect: { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }, visible: visibleOk };
    if (pass) pass.measured.set(el, measured);
    return { rect: { x: left, y: top, width: measured.rect.width, height: measured.rect.height }, visible: visibleOk };
  }
  function rect(el) {
    var measured = measureRaw(el);
    return measured.rect;
  }
  /* 锚定弹层豁免（判据与网关 hiddenForScene()、FrostRink 的网关与输入壳读取是同一条，改一处必改四处）：
   * Radix 模态弹层（宿主模型面板＝Popover modal:true）打开期间，aria-hidden 包的 hideOthers 给弹层以外
   * 的节点挂 aria-hidden="true"，并给自己处理过的节点加标记 data-aria-hidden="true"（撤销时一并移除）。
   * 本机 4.2.1 实测：时间线根本身不被标（网关看不到），输入壳与芯片的祖先会被标——不豁免则
   * hasCard=false，雪檐、芯片帽、地面整块承载面退化成 dock 边条（2026-12-24 真机：打开模型列表
   * 雪堆立马清空）。只豁免「带这个标记」的 aria-hidden 祖先，且须有弹层壳在文档里（不要求壳可见：
   * referenceHidden 时壳是 visibility:hidden 而 hideOthers 仍生效）；不带标记的 aria-hidden 与 inert
   * 照旧算隐藏——那是宿主自己藏起来的视图，或真模态对话框。每趟 read() 入口判一次壳在不在
   * （visible() 是热路径，不逐节点查文档）。已知残余：弹层期间宿主原本就 aria-hidden 的祖先也会带
   * 标记而被一并豁免（撤销后恢复；只在它有非零几何时才生效）。 */
  var anchoredPopup = false;
  /* 函数体与网关的 hiddenForScene()、FrostRink 的 zuFrostRinkA11yHidden() 逐字相同——
   * tests/overlay-theme-gate.test.cjs 抽取三处函数体去空白比对，看守同步。 */
  function hiddenForScene(node) {
    var hit = node && typeof node.closest === "function" ? node.closest('[inert],[aria-hidden="true"]') : null;
    while (hit) {
      if (hit.hasAttribute("inert") || !(anchoredPopup && hit.getAttribute("data-aria-hidden") === "true")) return true;
      var up = hit.parentElement;
      hit = up && typeof up.closest === "function" ? up.closest('[inert],[aria-hidden="true"]') : null;
    }
    return false;
  }
  function visible(el) {
    if (!el || el.isConnected !== true || typeof el.getBoundingClientRect !== "function" || typeof el.closest !== "function") return false;
    if (hiddenForScene(el)) return false;
    var measured = measureRaw(el);
    return measured.visible && measured.rect && measured.rect.width > 0 && measured.rect.height > 0;
  }
  function read() {
    try {
      try { anchoredPopup = doc.querySelectorAll('[data-radix-popper-content-wrapper]').length > 0; } catch (ePopup) { anchoredPopup = false; }
      var gate = opts.readGate();
      if (!gate || gate.verified !== true) return fail("unverified_view");
      if (gate.covered === true || gate.modal === true) return fail("covered");
      if (gate.external === "possible_conflict" || gate.external === "unknown") return fail("external_owner");
      var scope = gate.scope === undefined ? "workspace" : gate.scope;
      if (["composer", "workspace", "window"].indexOf(scope) < 0) return fail("unsupported_scope");
      pass = { styles: new Map(), layout: new Map(), rects: new Map(), measured: new Map() };   /* 本趟读数的合并表；finally 里清掉 */
      var root = doc.querySelector('[data-root-workspace-surface="interactive"]');
      if (!visible(root)) return fail("no_surface");
      var timelines = Array.from(root.querySelectorAll('[data-v4-timeline-scroll="true"]'));
      if (!timelines.length || timelines.length > 4) return fail("no_surface");
      var surfaces = [], protectedRects = [], seen = [];
      var snowViewport = null, hardZones = [], readingZones = [];
      /* Long sessions can exceed the old 31-rect budget (dense streaming transcript). Soft
       * reading protection degrades locally beyond PROTECTED_SOFT_CAP (scene keeps running,
       * protectedTruncated surfaces in diagnostics); hard zones — the interactive controls a
       * snowdrift must never cover — still fail closed when one cannot be protected. */
      var PROTECTED_SOFT_CAP = 40, HARD_ZONE_CAP = 64, protectedTruncated = false;   // 硬区满＝关键控件将失去遮挡保护：fail closed（复审 B3）
      for (var i = 0; i < timelines.length; i++) {
        var timeline = timelines[i];
        if (!visible(timeline)) continue;
        var composer = timeline.querySelector('[data-v4-composer-dock-content="true"]');
        if (!visible(composer)) {
          if (timelines.length === 1) return fail("no_surface");
          continue;
        }
        if (!ids.has(timeline)) { ids.set(timeline, ++nextId); tracked.push(timeline); }
        seen.push(timeline);
        var paneEl = typeof timeline.closest === "function" ? timeline.closest("[data-pane-id]") : null;
        var paneKey = (paneEl && typeof paneEl.getAttribute === "function" && paneEl.getAttribute("data-pane-id")) || ("pane-" + ids.get(timeline));
        var bounds = rect(timeline), dock = rect(composer), area = bounds;
        if (scope === "composer") {
          var left = Math.max(bounds.x, dock.x - 64), top = Math.max(bounds.y, dock.y - 64);
          var right = Math.min(bounds.x + bounds.width, dock.x + dock.width + 64);
          var bottom = Math.min(bounds.y + bounds.height, dock.y + dock.height + 64);
          if (right <= left || bottom <= top) continue;
          area = { x: left, y: top, width: right - left, height: bottom - top };
        }
        var svBox = scope === "composer" ? area : { x: bounds.x, y: bounds.y, width: Math.max(0, bounds.width - 16), height: Math.min(bounds.height, win.innerHeight - bounds.y) };
        if (svBox.width > 0 && svBox.height > 0) {
          if (!snowViewport) snowViewport = svBox;
          else {
            var uL = Math.min(snowViewport.x, svBox.x), uT = Math.min(snowViewport.y, svBox.y);
            var uR = Math.max(snowViewport.x + snowViewport.width, svBox.x + svBox.width);
            var uB = Math.max(snowViewport.y + snowViewport.height, svBox.y + svBox.height);
            snowViewport = { x: uL, y: uT, width: uR - uL, height: uB - uT };
          }
        }
        var card = zuThemeFindComposerShell(composer, visible, styleOf), hasCard = visible(card);   /* 它只用到 getComputedStyle：走本趟合并表 */
        if (hasCard) {
          var box = rect(card), leftEdge = Math.max(area.x, box.x), rightEdge = Math.min(area.x + area.width, box.x + box.width);
          var cardStyle = styleOf(card);
          var cardRadii = zuThemeParseRadii(cardStyle, box.width, box.height);
          /* Native chips and the queue live under the host status row; the plugin's merged row
           * (`.zu-caps [data-zu-key]`) is taken wherever the plugin mounted it. The host only renders
           * composer-status-row when it has system capsules, so a clean or centered composer carries a
           * plugin-built row as a plain sibling above the card — scoping those chips to the host row left
           * them out there: no chip snow, one continuous drift over the row (real Electron, 2026-12-19). */
          var capsules = composer.querySelectorAll('[data-testid="composer-status-row"] [data-status-capsule],[data-testid="v4-queue"],.zu-caps [data-zu-key],.zu-caps .zu-gear');
          if (capsules.length > 32) return fail("no_surface");
          /* 排队盒子是卡片的可见顶沿（宿主 4.2.1，真机 2026-12-20）：有排队消息时 [data-testid="v4-queue"] 是输入壳顶上一段圆角顶、
           * 带边框底色的高盒（每条 47px，与输入壳叠 28px），状态行仍在盒子正上方 16px。以前只把它当一颗「胶囊」候选：高盒不承载、
           * 只进遮挡体，状态行离输入壳 117px、超出 96px 的悬空窗口被整行丢掉——胶囊面没了、伙伴不再避让，还站在输入壳顶沿上
           * 盖住盒子里的排队行。高盒（≥40px、横向与输入壳齐平、贴着输入壳顶）并入卡片盒：檐口落到盒顶，胶囊回到窗口里，
           * 盒子的顶圆角当卡片的顶圆角（并入后盒顶就是卡片顶，下面按「不在卡片顶之上」自然筛掉，不再当胶囊）。矮盒照旧走胶囊候选。 */
          var queueEl = null, queueBox = null;
          for (var qc = 0; qc < capsules.length; qc++) {
            if (!queueEl && typeof capsules[qc].getAttribute === "function" && capsules[qc].getAttribute("data-testid") === "v4-queue") queueEl = capsules[qc];
          }
          if (queueEl && visible(queueEl)) {
            queueBox = rect(queueEl);
            if (queueBox.height >= 40 && queueBox.y < box.y && queueBox.y + queueBox.height >= box.y - 4 && Math.abs(queueBox.x - box.x) <= 2 && Math.abs(queueBox.x + queueBox.width - box.x - box.width) <= 2) {
              var queueRadii = zuThemeParseRadii(styleOf(queueEl), queueBox.width, queueBox.height);
              box = { x: box.x, y: queueBox.y, width: box.width, height: box.y + box.height - queueBox.y };
              cardRadii = zuThemeNormalizeRadii({ tl: queueRadii.tl, tr: queueRadii.tr, br: cardRadii.br, bl: cardRadii.bl, etl: queueRadii.etl, etr: queueRadii.etr, ebr: cardRadii.ebr, ebl: cardRadii.ebl }, box.width, box.height);
            } else queueBox = null;
          }
          var composerOccluders = [], capsuleEntries = [], minCapTop = box.y, capsuleOuter = [];
          for (var c = 0; c < capsules.length; c++) {
            if (!visible(capsules[c])) continue;
            var cap = rect(capsules[c]);
            if (cap.y >= box.y || cap.y + cap.height < box.y - 96 || cap.x >= rightEdge || cap.x + cap.width <= leftEdge) continue;
            /* Nested candidates carry once, by the visible outer frame (document order: the outer comes first). */
            var nestedIn = -1;
            for (var ne = 0; ne < capsuleOuter.length && nestedIn < 0; ne++) {
              if (capsuleOuter[ne] !== capsules[c] && typeof capsuleOuter[ne].contains === "function" && capsuleOuter[ne].contains(capsules[c])) nestedIn = ne;
            }
            if (nestedIn >= 0) continue;
            capsuleOuter.push(capsules[c]);
            var capStyle = styleOf(capsules[c]);
            var capRadii = zuThemeParseRadii(capStyle, cap.width, cap.height);
            var capId = typeof capsules[c].getAttribute === "function" ? capsules[c].getAttribute("data-status-capsule") : null;
            var zuKey = !capId && typeof capsules[c].getAttribute === "function" ? capsules[c].getAttribute("data-zu-key") : null;
            /* The plugin's settings button in the merged row is chip-shaped but carries no data-zu-key. */
            var zuGear = !capId && !zuKey && typeof capsules[c].classList === "object" && capsules[c].classList.contains("zu-gear");
            var capName = capId || (zuKey ? "zu." + zuKey : (zuGear ? "zu.gear" : "queue"));
            if (hardZones.length >= HARD_ZONE_CAP) return fail("no_surface");   /* 胶囊将失去硬保护：fail closed */
            hardZones.push(cap);
            composerOccluders.push({ role: capId ? ("capsule." + capId) : (zuKey || zuGear ? "capsule." + capName : "queue"), x: cap.x, y: cap.y, width: cap.width, height: cap.height, radii: capRadii });
            if (cap.y < minCapTop) minCapTop = cap.y;
            /* Register an independent micro-surface for every chip-sized status capsule — host
             * pills and the plugin's own stat chips alike get the Git-capsule treatment: a snow
             * cap on the pill top plus the Composer drift capped to the gap beneath, so no chip
             * is buried. Cards and oversized containers stay out via the chip bounds. */
            if (cap.height <= 64 && cap.width >= 24 && cap.width <= 480) {
              if (!ids.has(capsules[c])) { ids.set(capsules[c], ++nextId); tracked.push(capsules[c]); }
              seen.push(capsules[c]);
              capsuleEntries.push({ el: capsules[c], rect: cap, radii: capRadii, id: capName });
            }
          }
          var limit = bounds.x + bounds.width - 16, base = Math.min(bounds.y + bounds.height, win.innerHeight);
          var compRight = Math.min(rightEdge, limit);
          var ledgeSky = Math.max(area.y, Math.min(box.y - 64, minCapTop - 28));
          if (compRight - leftEdge >= 12 && box.y - ledgeSky >= 12) {
            var cInsetL = Math.min(cardRadii.tl * 0.45, 14), cInsetR = Math.min(cardRadii.tr * 0.45, 14);
            surfaces.push({
              id: "timeline." + ids.get(timeline) + ".composer", epoch: ids.get(timeline), paneKey: paneKey,
              connected: true, visible: true, inert: false, legal: true, layered: true,
              kind: "ledge", role: "composer", layerKey: "composer",
              rect: { x: leftEdge, y: ledgeSky, width: compRight - leftEdge, height: box.y - ledgeSky },
              shellHeight: box.height, radii: cardRadii,
              supportSpan: { left: leftEdge + cInsetL, right: compRight - cInsetR },
              occluders: composerOccluders,
              allowed: { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 }
            });
          }
          for (var ce = 0; ce < capsuleEntries.length; ce++) {
            var entry = capsuleEntries[ce], cr = entry.rect, crd = entry.radii;
            var capSky = Math.max(bounds.y, cr.y - 48);
            var flatL = cr.x + crd.tl, flatR = cr.x + cr.width - crd.tr;
            var flatW = Math.max(0, flatR - flatL);
            var capPetOk = flatW >= 40, capVehOk = flatW >= 58;
            var degradeReason = !capPetOk ? "insufficient-support" : (!capVehOk ? "vehicle-insufficient-support" : null);
            if (cr.width >= 16 && cr.y - capSky >= 8) {
              surfaces.push({
                id: "timeline." + ids.get(timeline) + ".capsule." + entry.id + (ce > 0 ? "." + ce : ""),
                epoch: ids.get(entry.el), paneKey: paneKey,
                connected: true, visible: true, inert: false, legal: true, layered: true,
                kind: "capsule", role: "capsule", subtype: entry.id, layerKey: "capsule",
                rect: { x: cr.x, y: capSky, width: cr.width, height: cr.y - capSky },
                shellHeight: cr.height, radii: crd,
                supportSpan: { left: flatL, right: flatR },
                occluders: [],
                maxDepth: Math.min(9.5, Math.max(4.5, cr.height * 0.28)),
                allowed: { snow: true, pet: capPetOk, vehicle: capVehOk, snowball: false, snowman: false, maxConcurrentActors: 1 },
                degradeReason: degradeReason
              });
            }
          }
          if (scope !== "composer" && limit - bounds.x >= 12 && base - bounds.y >= 12) {
            var groundOccluders = [{ role: "composer", x: box.x, y: box.y, width: box.width, height: box.height, radii: cardRadii }];
            surfaces.push({
              id: "timeline." + ids.get(timeline) + ".ground", epoch: ids.get(timeline), paneKey: paneKey,
              connected: true, visible: true, inert: false, legal: true, layered: true,
              kind: "floor", role: "ground", layerKey: "ground",
              rect: { x: bounds.x, y: bounds.y, width: limit - bounds.x, height: base - bounds.y },
              shellHeight: base - bounds.y, radii: { tl: 0, tr: 0, br: 0, bl: 0 },
              supportSpan: { left: bounds.x + 6, right: limit - 6 },
              occluders: groundOccluders,
              allowed: { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 }
            });
          }
        } else surfaces.push({ id: "timeline." + ids.get(timeline), epoch: ids.get(timeline), paneKey: paneKey, connected: true,
          visible: true, inert: false, legal: true, rect: area, dockIndex: protectedRects.length });   /* legacy 回退面同样带 paneKey：高度场与装饰不跨 pane 继承 */
        protectedRects.push(hasCard ? box : dock);
        if (hardZones.length >= HARD_ZONE_CAP) return fail("no_surface");   /* 输入框承载盒将失去硬保护：fail closed */
        hardZones.push(hasCard ? box : dock);
        var nodes = timeline.querySelectorAll('[data-v4-timeline-message-layer="true"],:is(button,input,textarea,[contenteditable="true"],[role="menu"],[role="toolbar"],a[href]):not([data-v4-timeline-message-layer="true"] *)');
        var inspected = 0;
        for (var j = 0; j < nodes.length; j++) {
          var node = nodes[j];
          var inMessage = node.closest && node.closest('[data-v4-timeline-message-layer="true"]');
          if (inMessage && inMessage !== node) continue;
          if (++inspected > 128) return fail("no_surface");
          if (composer.contains(node) || !visible(node)) continue;
          // The message wrapper fills the viewport even when the last turn ends above the dock.
          if (inMessage === node && hasCard && node.querySelectorAll) {
            var columns = node.querySelectorAll('[data-v4-turn-unit="true"],:scope > [data-v4-timeline-content-column="true"]:not([data-v4-timeline-virtual-history]):not([data-v4-turn-unit])');
            if (columns.length > 128) return fail("no_surface");
            if (columns.length) {
              /* In ZCode the sticky composer dock sits above the scrolled turn
               * padding; never let a turn-unit's bottom padding push the input
               * ledge below the status-capsule shelf (raised.y). */
              var ledgeCapY = Math.min(box.y, minCapTop) - 28;
              for (var col = 0; col < columns.length; col++) {
                if (!visible(columns[col])) continue;
                var colRect = rect(columns[col]);
                if (colRect.y + colRect.height > ledgeCapY) {
                  colRect = { x: colRect.x, y: colRect.y, width: colRect.width, height: Math.max(0, ledgeCapY - colRect.y) };
                }
                if (colRect.height > 0) {
                  if (protectedRects.length < PROTECTED_SOFT_CAP) protectedRects.push(colRect);
                  else protectedTruncated = true;
                }
                /* Collect fine-grained visible text/code/card blocks for soft reading protection
                 * while keeping blank inter-turn / inter-paragraph gaps open for mid-window snow. */
                var addedInner = 0;
                if (readingZones.length < 96 && typeof columns[col].querySelectorAll === "function") {
                  var blocks = columns[col].querySelectorAll("p,h1,h2,h3,h4,h5,h6,li,pre,blockquote,table,button,[data-testid]");
                  for (var bi = 0; bi < blocks.length && readingZones.length < 96; bi++) {
                    var blk = blocks[bi];
                    if (blk.parentElement && blk.parentElement.closest && blk.parentElement.closest("pre,li,table,button")) continue;
                    /* 裁剪只能缩小盒子，屏外文本无需再查祖先；放 closest 过滤之后，嵌套块不再白付一次几何。 */
                    var raw = rectOf(blk);
                    if (raw.width <= 0 || raw.height <= 0 || raw.top + raw.height <= bounds.y || raw.top >= box.y) continue;
                    if (!visible(blk)) continue;
                    var br = rect(blk);
                    if (br.width <= 0 || br.height <= 0 || br.y + br.height <= bounds.y || br.y >= box.y) continue;
                    if (br.height > bounds.height * 0.65 && blk.children && blk.children.length > 1) continue;
                    readingZones.push(br);
                    addedInner++;
                  }
                }
                if (!addedInner && colRect.height > 0 && readingZones.length < 96) readingZones.push(colRect);
              }
              continue;
            }
          }
          var nr = rect(node);
          if (protectedRects.length < PROTECTED_SOFT_CAP) protectedRects.push(nr);
          else protectedTruncated = true;
          if (hardZones.length < HARD_ZONE_CAP) hardZones.push(nr);
          else return fail("no_surface");   /* an interactive control lost its hard protection: fail closed */
        }
        var sb = { x: bounds.x + Math.max(0, bounds.width - 16), y: bounds.y, width: Math.min(bounds.width, 16), height: bounds.height };
        protectedRects.push(sb);
        if (hardZones.length >= HARD_ZONE_CAP) return fail("no_surface");   /* 滚动条将失去硬保护：fail closed */
        hardZones.push(sb);
      }
      if (!surfaces.length) return fail("no_surface");
      if (scope === "window") {
        var scroll = root.querySelector('[data-workspace-sidebar-panel="true"] [data-testid="sidebar-task-list-region"] .overflow-y-auto.overflow-x-hidden');
        if (visible(scroll) && scroll.children.length === 1 && visible(scroll.firstElementChild)) {
          var list = rect(scroll), content = rect(scroll.firstElementChild);
          var edge = list.y + list.height - 8, start = Math.max(list.y, content.y + content.height + 8);
          if (edge - start >= 32 && list.width >= 48 && doc.elementFromPoint(list.x + 16, edge - 1) === scroll &&
              doc.elementFromPoint(list.x + 16, start + 1) === scroll) {
            if (!ids.has(scroll)) { ids.set(scroll, ++nextId); tracked.push(scroll); }
            seen.push(scroll);
            surfaces.push({ id: "sidebar.empty", epoch: ids.get(scroll), paneKey: "sidebar", connected: true, visible: true, inert: false, legal: true,
              rect: { x: list.x + 4, y: start, width: 24, height: edge - start } });
          }
        }
      }
      var observation = { hostId: "zcode", mobile: gate.mobile, visible: doc.visibilityState === "visible", focused: doc.visibilityState === "visible",
        covered: gate.covered, modal: gate.modal, viewKind: gate.viewKind, appearance: gate.appearance,
        reduceMotion: gate.reduceMotion, busy: gate.busy, viewport: { width: win.innerWidth, height: win.innerHeight },
        surfaces: surfaces, protectedRects: protectedRects, protectedTruncated: protectedTruncated,
        snowViewport: snowViewport, hardZones: hardZones, readingZones: readingZones,
        capabilities: gate.capabilities, channels: gate.channels };
      // SnowFX v2（I03）：减少动态效果参与关键观测——系统偏好翻转要推进 revision，运行时据此整组重配
      // （静态画面没有交互通道，属于租约字段变化）。V1 曾有意忽略该偏好。
      var keyObservation = observation;
      var key = JSON.stringify(keyObservation);
      if (key !== previous) { rev++; previous = key; }
      observation.rev = rev;
      var result = zuThemeHostSnapshot(lastIds ? Object.assign({}, observation, { previousSurfaceIds: lastIds }) : observation);
      if (!result.ok) return fail(result.reason);
      tracked = tracked.filter(function (node) { if (seen.indexOf(node) >= 0) return true; ids.delete(node); return false; });
      lastIds = result.snapshot.surfaces.map(function (region) { return region.id; });
      dirty = false; lastGood = { rev: result.snapshot.rev, root: root };
      return result;
    } catch (e) { return fail("no_surface"); }
    finally { pass = null; }   /* 成功趟、失败趟都即弃缓存：不持元素与样式对象到下一次失效 */
  }
  function isCurrent(snapshot) {
    if (!snapshot || dirty || !lastGood || lastGood.rev !== snapshot.rev) return false;
    if (doc.visibilityState !== "visible") return false;
    return !!(lastGood.root && lastGood.root.isConnected === true);
  }
  return { read: read, isCurrent: isCurrent, invalidate: invalidate };
}
