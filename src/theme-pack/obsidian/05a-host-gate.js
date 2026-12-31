/* Obsidian host workspace gate & ZCode geometry reader (spec §8.5.1, MIT).
 * Relies on zuThemeExternalState inlined at package prefix from 05-theme-external.js.
 * Keeps the exact same anchored-popup exemption predicate as SnowTale and FrostRink. */
function zuObsidianA11yHidden(node, anchoredPopup) {
  var hit = node && typeof node.closest === "function" ? node.closest('[inert],[aria-hidden="true"]') : null;
  while (hit) {
    if (hit.hasAttribute("inert") || !(anchoredPopup && hit.getAttribute("data-aria-hidden") === "true")) return true;
    var up = hit.parentElement;
    hit = up && typeof up.closest === "function" ? up.closest('[inert],[aria-hidden="true"]') : null;
  }
  return false;
}

function zuThemeReadWorkspaceGate(doc, win, mobile, busy) {
  function visible(node) {
    if (!node || !node.isConnected) return false;
    if (typeof node.checkVisibility === "function" && !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    var b = node.getBoundingClientRect();
    return b.width > 0 && b.height > 0 && b.right > 0 && b.bottom > 0 && b.left < win.innerWidth && b.top < win.innerHeight;
  }
  try {
    if (mobile !== false) return { verified: false };
    var hidden = doc.visibilityState !== "visible";
    var roots = doc.querySelectorAll('[data-root-workspace-surface="interactive"]');
    var anchoredPopup = false;
    try { anchoredPopup = doc.querySelectorAll("[data-radix-popper-content-wrapper]").length > 0; } catch (e) { anchoredPopup = false; }
    if (roots.length !== 1 || !visible(roots[0]) || zuObsidianA11yHidden(roots[0], anchoredPopup)) return { verified: false };
    var shell = roots[0].querySelector("[data-workspace-shell]");
    var frame = shell && shell.querySelector("[data-workspace-conversation-frame]");
    var scroll = frame && frame.querySelector('[data-v4-timeline-scroll="true"]');
    if (!visible(shell) || !visible(frame) || !scroll) return { verified: false };
    var covers = doc.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open],[data-testid="settings-page"],[data-settings-content-frame],[data-settings-panel-frame],[data-automations-content],.zu-settings.open,.zu-settings-backdrop,.zu-qd-dlg,webview');
    if (covers.length > 64) return { verified: false };
    function parked(node) { return node && node.tagName === "WEBVIEW" && typeof node.closest === "function" && !!node.closest('[data-sandbox-page-parking="true"]'); }
    function anchoredCover(node) { return typeof node.closest === "function" && !!node.closest("[data-radix-popper-content-wrapper]"); }
    var covered = false;
    for (var i = 0; i < covers.length; i++) {
      if (parked(covers[i]) || anchoredCover(covers[i]) || !visible(covers[i])) continue;
      covered = true;
      break;
    }
    var external = typeof zuThemeExternalState === "function" ? zuThemeExternalState(doc, win) : "none";
    var isHome = zuObsidianIsHomeTimeline(scroll);
    return {
      verified: true,
      hidden: hidden,
      mobile: false,
      covered: covered,
      modal: covered,
      viewKind: isHome ? "home" : "workspace",
      external: external,
      appearance: doc.documentElement && doc.documentElement.classList && doc.documentElement.classList.contains("dark") ? "dark" : "light",
      reduceMotion: false,   /* 全局规则（站长 2026-12-18 裁定）：所有动画忽略系统「减少动态效果」 */
      busy: busy !== false,
      capabilities: ["dom", "canvas2d"].concat(zuObsidianSupportsWebGL2(doc) ? ["webgl2"] : []),
      channels: ["foreground", "interaction"]
    };
  } catch (error) { return { verified: false }; }
}

function zuObsidianIsHomeTimeline(scroll) {
  if (!scroll || typeof scroll.getAttribute !== "function") return false;
  var count = scroll.getAttribute("data-render-unit-count");
  var hasMsgLayer = false;
  try { hasMsgLayer = !!(scroll.querySelector && scroll.querySelector('[data-v4-timeline-message-layer="true"]')); } catch (e) { }
  return count === "0" && !hasMsgLayer;
}

function zuObsidianSupportsWebGL2(doc) {
  /* 探针画布自生自灭：能力探测后立即 remove（门控每次读取都会走到这里，不释放＝每轮泄漏一张） */
  var c = null;
  try {
    if (!doc || typeof doc.createElement !== "function") return false;
    c = doc.createElement("canvas");
    if (!c || typeof c.getContext !== "function") return false;
    var gl = c.getContext("webgl2", { alpha: true, antialias: false, depth: false, stencil: false });
    if (!gl) return false;
    var ext = gl.getExtension && gl.getExtension("WEBGL_lose_context");
    if (ext && typeof ext.loseContext === "function") ext.loseContext();
    return true;
  } catch (e) { return false; }
  finally {
    if (c && typeof c.remove === "function") { try { c.remove(); } catch (e) { } }
  }
}

function zuObsidianParseCornerExp(cornerShape) {
  if (typeof cornerShape !== "string") return 1;
  var s = cornerShape.trim().toLowerCase();
  if (s === "squircle") return 2;
  var m = /^superellipse\(\s*([0-9.]+)\s*\)$/.exec(s);
  if (m) {
    var k = parseFloat(m[1]);
    if (Number.isFinite(k) && k > 0) return k;
  }
  return 1;
}

function zuObsidianParseRadii(style, width, height) {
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
  var w = Math.max(0, Number(width) || 0), h = Math.max(0, Number(height) || 0);
  if (!style || w <= 0 || h <= 0) return { tl: 16, tr: 16, br: 16, bl: 16, cornerShape: "", cornerExp: 1 };
  var ref = Math.min(w, h), fallback = parseOne(style.borderRadius, ref);
  var tl = style.borderTopLeftRadius !== undefined ? parseOne(style.borderTopLeftRadius, ref) : fallback;
  var tr = style.borderTopRightRadius !== undefined ? parseOne(style.borderTopRightRadius, ref) : fallback;
  var br = style.borderBottomRightRadius !== undefined ? parseOne(style.borderBottomRightRadius, ref) : fallback;
  var bl = style.borderBottomLeftRadius !== undefined ? parseOne(style.borderBottomLeftRadius, ref) : fallback;
  var f = 1;
  if (tl + tr > w) f = Math.min(f, w / (tl + tr));
  if (bl + br > w) f = Math.min(f, w / (bl + br));
  if (tl + bl > h) f = Math.min(f, h / (tl + bl));
  if (tr + br > h) f = Math.min(f, h / (tr + br));
  var cs = "";
  try {
    cs = typeof style.cornerShape === "string" && style.cornerShape.trim()
      ? style.cornerShape.trim()
      : (typeof style.getPropertyValue === "function" ? String(style.getPropertyValue("corner-shape") || "").trim() : "");
  } catch (e) { cs = ""; }
  return {
    tl: tl * f, tr: tr * f, br: br * f, bl: bl * f,
    cornerShape: cs,
    cornerExp: zuObsidianParseCornerExp(cs)
  };
}

function zuObsidianFindWorkspaceFrame(doc, win) {
  var anchoredPopup = false;
  try { anchoredPopup = doc.querySelectorAll("[data-radix-popper-content-wrapper]").length > 0; } catch (e) { }
  var roots = doc.querySelectorAll('[data-root-workspace-surface="interactive"]');
  if (roots.length !== 1) return null;
  var root = roots[0];
  if (zuObsidianA11yHidden(root, anchoredPopup)) return null;
  var shell = root.querySelector("[data-workspace-shell]");
  var frame = shell && shell.querySelector("[data-workspace-conversation-frame]");
  var scroll = frame && frame.querySelector('[data-v4-timeline-scroll="true"]');
  if (!shell || !frame || !scroll) return null;
  var b = frame.getBoundingClientRect ? frame.getBoundingClientRect() : null;
  if (!b || b.width <= 0 || b.height <= 0) return null;
  return {
    root: root,
    shell: shell,
    frame: frame,
    scroll: scroll,
    isHome: zuObsidianIsHomeTimeline(scroll),
    rect: { x: b.left, y: b.top, width: b.width, height: b.height }
  };
}

function zuObsidianFindComposer(doc, win) {
  var anchoredPopup = false;
  try { anchoredPopup = doc.querySelectorAll("[data-radix-popper-content-wrapper]").length > 0; } catch (e) { }
  function visible(node) {
    if (!node || !node.isConnected || typeof node.getBoundingClientRect !== "function") return false;
    if (zuObsidianA11yHidden(node, anchoredPopup)) return false;
    var b = node.getBoundingClientRect();
    return b.width >= 80 && b.height >= 32 && b.right > 0 && b.bottom > 0 && b.left < win.innerWidth && b.top < win.innerHeight;
  }
  var root = doc.querySelector('[data-root-workspace-surface="interactive"]');
  if (!root) return null;
  var timelines = root.querySelectorAll('[data-v4-timeline-scroll="true"]');
  var best = null;
  for (var i = 0; i < timelines.length && i < 4; i++) {
    var dock = timelines[i].querySelector('[data-v4-composer-dock-content="true"]');
    if (!visible(dock)) continue;
    var surface = dock.querySelector(".chat-composer-input-surface");
    var isHighspeed = !!(surface && typeof surface.getAttribute === "function" && surface.getAttribute("data-highspeed-composer") === "true");
    var layout = surface ? surface.querySelector("[data-composer-layout]") : dock.querySelector("[data-composer-layout]");
    var shell = visible(layout) ? layout : (visible(surface) ? surface : dock);
    if (!visible(shell)) continue;
    var rect = shell.getBoundingClientRect();
    var style = typeof win.getComputedStyle === "function" ? win.getComputedStyle(shell) : null;
    var candidate = {
      root: root,
      dock: dock,
      surface: surface || shell,
      shell: shell,
      isHighspeed: isHighspeed,
      rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
      radii: zuObsidianParseRadii(style, rect.width, rect.height)
    };
    if (!best || (doc.activeElement && dock.contains(doc.activeElement))) best = candidate;
  }
  return best;
}

function zuObsidianResolvePalette(settings, hostAppearance) {
  var follow = !settings || settings.followHostAppearance !== false;
  var dark = hostAppearance !== "light";
  /* IF-v2 §G：palette2 为 2.1 十款预设的独立键（legacy＝继续用旧 palette 字段）；跟随宿主
   * 只在深浅两个变体里选一个（限定 id "<base>-dark|light"），不跟随保持设计侧（原设基色）。 */
  var p2 = settings && settings.palette2 ? settings.palette2 : "legacy";
  if (p2 !== "legacy" && typeof ZU_OBSIDIAN_PALETTE_BASES === "object" && ZU_OBSIDIAN_PALETTE_BASES[p2]) {
    var wantDark = follow ? dark : ZU_OBSIDIAN_PALETTE_BASES[p2].darkSide;
    return p2 + (wantDark ? "-dark" : "-light");
  }
  var chosen = settings && settings.palette ? settings.palette : "obsidian";
  if (!follow) return chosen;
  if (dark) return chosen === "alabaster" ? "warm" : (chosen === "crystal" ? "obsidian" : chosen);
  return chosen === "warm" ? "alabaster" : (chosen === "obsidian" ? "crystal" : chosen);
}

function zuObsidianPaletteIsDark(paletteId) {
  /* 2.1 限定 id 后缀优先；经典四套维持原映射。 */
  if (typeof zuObsidianPaletteIsDarkId === "function") {
    var variantDark = zuObsidianPaletteIsDarkId(paletteId);
    if (variantDark !== null) return variantDark;
  }
  return paletteId === "obsidian" || paletteId === "warm";
}
