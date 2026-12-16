function zuThemeExternalState(doc, win) {
  try {
    if (typeof doc.getElementById !== "function") return "unknown";
    var style = doc.getElementById("zprism-theme-style");
    var detected = !!(style && style.isConnected && style.sheet && !style.sheet.disabled && style.sheet.cssRules.length &&
      doc.documentElement.getAttribute("data-zprism-theme") && (!style.media || win.matchMedia(style.media).matches));
    var names = ["zprism-beam", "zprism-rim", "zprism-aura", "zb-prism-caret"];
    for (var index = 0; index < names.length; index++) {
      var node = doc.getElementById(names[index]);
      if (!node || !node.isConnected || !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      var bounds = node.getBoundingClientRect();
      if (bounds.width > 0 && bounds.height > 0 && bounds.right > 0 && bounds.bottom > 0 && bounds.left < win.innerWidth && bounds.top < win.innerHeight) return "possible_conflict";
    }
    return detected ? "detected" : "none";
  } catch (error) { return "unknown"; }
}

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

function zuThemeReadWorkspaceGate(doc, win, mobile, busy) {
  function visible(node) {
    if (!node || !node.isConnected || !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    var bounds = node.getBoundingClientRect();
    return bounds.width > 0 && bounds.height > 0 && bounds.right > 0 && bounds.bottom > 0 && bounds.left < win.innerWidth && bounds.top < win.innerHeight;
  }
  try {
    /* 用户明确要求失焦与获焦持续播放，不因窗口失焦中断或重装场景；仅在页面隐藏或移动端停播。 */
    if (mobile !== false || doc.visibilityState !== "visible") return { verified: false };
    var roots = doc.querySelectorAll('[data-root-workspace-surface="interactive"]');
    if (roots.length !== 1 || !visible(roots[0]) || roots[0].closest('[inert],[aria-hidden="true"]')) return { verified: false };
    var shell = roots[0].querySelector('[data-workspace-shell]');
    var frame = shell && shell.querySelector('[data-workspace-conversation-frame]');
    if (!visible(shell) || !visible(frame) || !frame.querySelector('[data-v4-timeline-scroll="true"]')) return { verified: false };
    var covers = doc.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open],[data-testid="settings-page"],[data-settings-content-frame],[data-settings-panel-frame],[data-automations-content],.zu-settings.open,.zu-settings-backdrop,.zu-qd-dlg,webview');
    if (covers.length > 64) return { verified: false };
    /* A parked plugin sandbox <webview> keeps its layout box while the host hides the page behind
     * the task list; it must not be treated as a modal cover, otherwise the scene suspends forever
     * once any plugin UI has been opened (GOAL §6: only real Popup/Dialog suspends locally). */
    function parkedSandbox(node) {
      return node && node.tagName === "WEBVIEW" && typeof node.closest === "function" &&
        !!node.closest('[data-sandbox-page-parking="true"]');
    }
    var visibleCovers = Array.prototype.filter.call(covers, function (node) { return !parkedSandbox(node) && visible(node); });
    var covered = visibleCovers.length > 0;
    var editorVisible = covered && visibleCovers.every(function (node) {
      return typeof node.matches === "function" && node.matches(".zu-settings.open,.zu-settings-backdrop");
    }) && visibleCovers.some(function (node) { return node.matches(".zu-settings.open") && !!node.querySelector("[data-theme-preview]"); });
    return { verified: true, mobile: false, covered: covered, editorVisible: editorVisible, modal: covered, viewKind: "workspace", external: zuThemeExternalState(doc, win),
      appearance: doc.documentElement.classList.contains("dark") ? "dark" : "light",
      reduceMotion: win.matchMedia("(prefers-reduced-motion: reduce)").matches !== false, busy: busy !== false,
      /* "garland" was removed on explicit user request (2026-12-14) and must not be advertised. */
      capabilities: ["particles", "accumulation", "snowballs", "snowmen", "plow", "trees", "sleigh", "gifts", "meteors"].concat(typeof win.AudioContext === "function" ? ["sound"] : []),
      channels: ["foreground", "interaction"] };
  } catch (error) { return { verified: false }; }
}

/* Pure rounded-rect & surface profile helpers (viewport CSS px, Y down). */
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
  return Object.freeze({ tl: tl * f, tr: tr * f, br: br * f, bl: bl * f });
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
  return zuThemeNormalizeRadii({ tl: tl, tr: tr, br: br, bl: bl }, width, height);
}

function zuThemeTopProfileY(x, rect, radii) {
  var xL = rect.x, xR = rect.x + rect.width, yT = rect.y;
  var tl = radii ? radii.tl : 0, tr = radii ? radii.tr : 0;
  if (tl > 0.01 && x < xL + tl) {
    var uL = Math.max(-1, Math.min(0, (x - (xL + tl)) / tl));
    return yT + tl * (1 - Math.sqrt(Math.max(0, 1 - uL * uL)));
  }
  if (tr > 0.01 && x > xR - tr) {
    var uR = Math.max(0, Math.min(1, (x - (xR - tr)) / tr));
    return yT + tr * (1 - Math.sqrt(Math.max(0, 1 - uR * uR)));
  }
  return yT;
}

function zuThemeBottomProfileY(x, rect, radii) {
  var xL = rect.x, xR = rect.x + rect.width, yB = rect.y + rect.height;
  var bl = radii ? radii.bl : 0, br = radii ? radii.br : 0;
  if (bl > 0.01 && x < xL + bl) {
    var uL = Math.max(-1, Math.min(0, (x - (xL + bl)) / bl));
    return yB - bl * (1 - Math.sqrt(Math.max(0, 1 - uL * uL)));
  }
  if (br > 0.01 && x > xR - br) {
    var uR = Math.max(0, Math.min(1, (x - (xR - br)) / br));
    return yB - br * (1 - Math.sqrt(Math.max(0, 1 - uR * uR)));
  }
  return yB;
}

function zuThemeFindComposerShell(composer, visibleFn, win) {
  if (!composer || typeof composer.querySelector !== "function") return null;
  var surface = composer.querySelector(".chat-composer-input-surface");
  if (!visibleFn(surface)) return null;
  /* Highspeed or draft contextHeader renders the visible rounded shell on .chat-composer-input-surface itself;
   * normal conversations render the visible rounded bg-input shell on inner [data-composer-layout]. */
  var isHighspeed = typeof surface.getAttribute === "function" && surface.getAttribute("data-highspeed-composer") === "true";
  var surfStyle = win && typeof win.getComputedStyle === "function" ? win.getComputedStyle(surface) : null;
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
      surfaces.push({ sourceId: surface.id, epoch: surface.epoch, anchor: anchor, raised: surface.raised, contour: surface.contour, kind: surface.kind === "ledge" || ledge ? "ledge" : "floor",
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
      if (candidate.raised) item.raised = Object.freeze({ left: candidate.raised.left, right: candidate.raised.right, y: candidate.raised.y });
      unique.push(Object.freeze(item));
      if (unique.length > 128) return fail("no_surface");
    }
  }
  var combined = layeredOut.concat(unique);
  if (!combined.length) return fail("no_surface");
  var kindOrder = { ledge: 0, capsule: 1, floor: 2 };
  combined.sort(function (a, b) { return (kindOrder[a.kind] !== undefined ? kindOrder[a.kind] : 2) - (kindOrder[b.kind] !== undefined ? kindOrder[b.kind] : 2); });
  /* Capsule micro-surfaces are decorative snow caps: under region-budget pressure they yield
   * first (keep the first 6) so every pane's structural ledge and ground stay inside the slice. */
  if (combined.length > 16) {
    var capsuleKept = 0, keptRegions = [];
    for (var ki = 0; ki < combined.length; ki++) {
      if (combined[ki].kind === "capsule" && ++capsuleKept > 6) continue;
      keptRegions.push(combined[ki]);
    }
    combined = keptRegions;
  }
  /* 4 panes x (ground + composer + capsule) + sidebar + slack; never silently overwrite a real
   * pane surface with the optional sidebar region. */
  var maxRegions = hasLayered ? 16 : 4;
  var availableRegions = combined.length;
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
    protectedTruncated: observation.protectedTruncated === true,
    protectedRects: Object.freeze(protectedRects),
    snowViewport: snowViewport, hardZones: hardZones, readingZones: readingZones,
    capabilities: Object.freeze(observation.capabilities.slice()), channels: Object.freeze(observation.channels.slice()) }) };
}

/* On-demand geometry sampling. The caller owns invalidation and must supply a
 * verified view gate; this function never starts an observer or a frame loop. */
function zuThemeCreateHostReader(opts) {
  var doc = opts.document, win = opts.window, ids = new WeakMap(), tracked = [], nextId = 0, rev = 0, previous = "";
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
    dirty = true; lastGood = null;
  }
  function fail(reason) { invalidate(); return { ok: false, reason: reason }; }
  /* Single ancestor walk for both clipping and visibility: the old rect()/visible() pair climbed
   * the same 128-level chain twice and called getComputedStyle up to 256 times per node, which
   * was the main cost of a structural host re-read during AI streaming. */
  function measure(el, checkInert) {
    var r = el.getBoundingClientRect(), left = r.left, top = r.top, right = r.left + r.width, bottom = r.top + r.height;
    var parent = el, depth = 0, visibleOk = true;
    if (checkInert === true && typeof el.closest === "function" && el.closest('[inert],[aria-hidden="true"]')) return { rect: null, visible: false };
    while (parent && depth++ < 128) {
      var style = win.getComputedStyle(parent), clipX = /^(hidden|clip|scroll|auto)$/.test(style.overflowX || style.overflow || ""),
        clipY = /^(hidden|clip|scroll|auto)$/.test(style.overflowY || style.overflow || "");
      if (visibleOk && (!style || style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0 ||
          style.contentVisibility === "hidden" || style.contentVisibility === "auto")) visibleOk = false;
      if (visibleOk && style && style.clipPath && style.clipPath !== "none" && !zuThemeClipLeavesArea(style.clipPath, parent)) visibleOk = false;
      if (clipX || clipY) {
        /* display:contents generates no box (getBoundingClientRect 0x0) and clips nothing even
         * when overflow is specified — the plugin's .zu-caps/.zu-main wrappers are exactly that
         * shape; intersecting with their empty box zeroed real chips out of every surface. */
        if (style.display !== "contents") {
          var box = parent.getBoundingClientRect();
          if (clipX) { left = Math.max(left, box.left); right = Math.min(right, box.left + box.width); }
          if (clipY) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.top + box.height); }
        }
      }
      parent = parent.parentElement;
    }
    if (parent) throw new Error("ancestor depth");
    return { rect: { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }, visible: visibleOk };
  }
  function rect(el) {
    var measured = measure(el);
    return measured.rect;
  }
  function visible(el) {
    if (!el || el.isConnected !== true || typeof el.getBoundingClientRect !== "function" || typeof el.closest !== "function" ||
        el.closest('[inert],[aria-hidden="true"]')) return false;
    var measured = measure(el, true);
    return measured.visible && measured.rect && measured.rect.width > 0 && measured.rect.height > 0;
  }
  function read() {
    try {
      var gate = opts.readGate();
      if (!gate || gate.verified !== true) return fail("unverified_view");
      if (gate.covered === true || gate.modal === true) {
        var blocked = fail("covered"); blocked.editorVisible = gate.editorVisible === true; return blocked;
      }
      if (gate.external === "possible_conflict" || gate.external === "unknown") return fail("external_owner");
      var scope = gate.scope === undefined ? "workspace" : gate.scope;
      if (["composer", "workspace", "window"].indexOf(scope) < 0) return fail("unsupported_scope");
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
        var card = zuThemeFindComposerShell(composer, visible, win), hasCard = visible(card);
        if (hasCard) {
          var box = rect(card), leftEdge = Math.max(area.x, box.x), rightEdge = Math.min(area.x + area.width, box.x + box.width);
          var cardStyle = typeof win.getComputedStyle === "function" ? win.getComputedStyle(card) : null;
          var cardRadii = zuThemeParseRadii(cardStyle, box.width, box.height);
          var capsules = composer.querySelectorAll('[data-testid="composer-status-row"] [data-status-capsule],[data-testid="composer-status-row"] .zu-caps [data-zu-key],[data-testid="v4-queue"]');
          if (capsules.length > 32) return fail("no_surface");
          var composerOccluders = [], capsuleEntries = [], minCapTop = box.y;
          for (var c = 0; c < capsules.length; c++) {
            if (!visible(capsules[c])) continue;
            var cap = rect(capsules[c]);
            if (cap.y >= box.y || cap.y + cap.height < box.y - 96 || cap.x >= rightEdge || cap.x + cap.width <= leftEdge) continue;
            var capStyle = typeof win.getComputedStyle === "function" ? win.getComputedStyle(capsules[c]) : null;
            var capRadii = zuThemeParseRadii(capStyle, cap.width, cap.height);
            var capId = typeof capsules[c].getAttribute === "function" ? capsules[c].getAttribute("data-status-capsule") : null;
            var zuKey = !capId && typeof capsules[c].getAttribute === "function" ? capsules[c].getAttribute("data-zu-key") : null;
            if (hardZones.length >= HARD_ZONE_CAP) return fail("no_surface");   /* 胶囊将失去硬保护：fail closed */
            hardZones.push(cap);
            composerOccluders.push({ role: capId ? ("capsule." + capId) : (zuKey ? "capsule.zu." + zuKey : "queue"), x: cap.x, y: cap.y, width: cap.width, height: cap.height, radii: capRadii });
            if (cap.y < minCapTop) minCapTop = cap.y;
            /* Register an independent micro-surface for every chip-sized status capsule — host
             * pills and the plugin's own stat chips alike get the Git-capsule treatment: a snow
             * cap on the pill top plus the Composer drift capped to the gap beneath, so no chip
             * is buried. Cards and oversized containers stay out via the chip bounds. */
            if (cap.height <= 64 && cap.width >= 24 && cap.width <= 480) {
              if (!ids.has(capsules[c])) { ids.set(capsules[c], ++nextId); tracked.push(capsules[c]); }
              seen.push(capsules[c]);
              capsuleEntries.push({ el: capsules[c], rect: cap, radii: capRadii, id: capId || (zuKey ? "zu." + zuKey : "queue") });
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
        } else surfaces.push({ id: "timeline." + ids.get(timeline), epoch: ids.get(timeline), connected: true,
          visible: true, inert: false, legal: true, rect: area, dockIndex: protectedRects.length });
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
                if (typeof columns[col].querySelectorAll === "function") {
                  var blocks = columns[col].querySelectorAll("p,h1,h2,h3,h4,h5,h6,li,pre,blockquote,table,button,[data-testid]");
                  for (var bi = 0; bi < blocks.length && readingZones.length < 96; bi++) {
                    var blk = blocks[bi];
                    if (blk.parentElement && blk.parentElement.closest && blk.parentElement.closest("pre,li,table,button")) continue;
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
            surfaces.push({ id: "sidebar.empty", epoch: ids.get(scroll), connected: true, visible: true, inert: false, legal: true,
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
      // SnowTale V1 deliberately ignores the OS reduced-motion preference.
      var keyObservation = Object.assign({}, observation); delete keyObservation.reduceMotion;
      var key = JSON.stringify(keyObservation);
      if (key !== previous) { rev++; previous = key; }
      observation.rev = rev;
      var result = zuThemeHostSnapshot(observation);
      if (!result.ok) return fail(result.reason);
      tracked = tracked.filter(function (node) { if (seen.indexOf(node) >= 0) return true; ids.delete(node); return false; });
      dirty = false; lastGood = { rev: result.snapshot.rev, root: root };
      return result;
    } catch (e) { return fail("no_surface"); }
  }
  function isCurrent(snapshot) {
    if (!snapshot || dirty || !lastGood || lastGood.rev !== snapshot.rev) return false;
    if (doc.visibilityState !== "visible") return false;
    return !!(lastGood.root && lastGood.root.isConnected === true);
  }
  return { read: read, isCurrent: isCurrent, invalidate: invalidate };
}
