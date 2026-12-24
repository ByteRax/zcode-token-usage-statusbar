/* FrostRink host workspace gate & composer geometry reader (spec §8.5.1).
 * Relies on zuThemeExternalState inlined at package prefix from 05-theme-external.js.
 * Reads the verified ZCode composer shell rect, border radii and empty-input state directly
 * from the shared DOM without touching any host JS closures. */
/* Anchored-popup exemption: one predicate for this pack's gate and its composer reader. SnowTale's gate
 * and reader carry the same predicate — change all of them together. While a Radix modal popup (the
 * host model picker is a Popover with modal:true) is open, hideOthers() from the aria-hidden package
 * sets aria-hidden="true" outside the popup and tags every node it processed with
 * data-aria-hidden="true" (removed on undo). Only such a tagged aria-hidden ancestor is exempt, and
 * only while a popper shell is in the document (the shell need not be visible: with referenceHidden
 * it is visibility:hidden while hideOthers is still in force). Untagged aria-hidden and inert keep
 * their meaning — a view the host hid itself, or a real modal dialog. An exempted hit may have a
 * farther one (closest returns the nearest), so keep walking up. */
function zuFrostRinkA11yHidden(node, anchoredPopup) {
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
    try { anchoredPopup = doc.querySelectorAll('[data-radix-popper-content-wrapper]').length > 0; } catch (error) { anchoredPopup = false; }
    if (roots.length !== 1 || !visible(roots[0]) || zuFrostRinkA11yHidden(roots[0], anchoredPopup)) return { verified: false };
    var shell = roots[0].querySelector("[data-workspace-shell]");
    var frame = shell && shell.querySelector("[data-workspace-conversation-frame]");
    if (!visible(shell) || !visible(frame) || !frame.querySelector('[data-v4-timeline-scroll="true"]')) return { verified: false };
    var covers = doc.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open],[data-testid="settings-page"],[data-settings-content-frame],[data-settings-panel-frame],[data-automations-content],.zu-settings.open,.zu-settings-backdrop,.zu-qd-dlg,webview');
    if (covers.length > 64) return { verified: false };
    function parked(node) { return node && node.tagName === "WEBVIEW" && typeof node.closest === "function" && !!node.closest('[data-sandbox-page-parking="true"]'); }
    /* A "dialog" inside a Radix popper shell is an anchored popup, not a modal cover. Same logic as the
     * SnowTale gate, where the live host (2026-12-24) showed the model picker (Popover content, default
     * role="dialog") suspending the scene with its canvas hidden whenever it opened; this pack was not
     * verified on the live host on its own. Real dialogs portal straight to body and are not inside
     * the shell, so they still count. */
    function anchoredCover(node) { return typeof node.closest === "function" && !!node.closest('[data-radix-popper-content-wrapper]'); }
    var covered = false;
    for (var i = 0; i < covers.length; i++) { if (parked(covers[i]) || anchoredCover(covers[i]) || !visible(covers[i])) continue; covered = true; break; }
    var external = typeof zuThemeExternalState === "function" ? zuThemeExternalState(doc, win) : "none";
    var reduceMotion = false;
    try { reduceMotion = !!(typeof win.matchMedia === "function" && win.matchMedia("(prefers-reduced-motion: reduce)").matches); } catch (e) { }
    return {
      verified: true, hidden: hidden, mobile: false, covered: covered, modal: covered, viewKind: "workspace", external: external,
      appearance: doc.documentElement && doc.documentElement.classList && doc.documentElement.classList.contains("dark") ? "dark" : "light",
      reduceMotion: reduceMotion, busy: busy !== false,
      capabilities: ["dom", "canvas2d"], channels: ["foreground", "interaction"]
    };
  } catch (error) { return { verified: false }; }
}

function zuFrostRinkParseRadii(style, width, height) {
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
  if (!style || w <= 0 || h <= 0) return { tl: 14, tr: 14, br: 14, bl: 14 };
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
    cornerShape: cs
  };
}

function zuFrostRinkFindComposer(doc, win) {
  /* Same anchored-popup predicate as the gate above: while the model picker is open, hideOthers()
   * tags the ancestors of the input shell, and without the exemption every candidate read as hidden —
   * the caller then thaws instantly or re-fits the frost layer onto the whole dock. */
  var anchoredPopup = false;
  try { anchoredPopup = doc.querySelectorAll('[data-radix-popper-content-wrapper]').length > 0; } catch (error) { anchoredPopup = false; }
  function visible(node) {
    if (!node || !node.isConnected || typeof node.getBoundingClientRect !== "function") return false;
    if (zuFrostRinkA11yHidden(node, anchoredPopup)) return false;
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
    var shell = null;
    if (visible(surface)) {
      var isHighspeed = typeof surface.getAttribute === "function" && surface.getAttribute("data-highspeed-composer") === "true";
      var st = typeof win.getComputedStyle === "function" ? win.getComputedStyle(surface) : null;
      var bg = st && typeof st.backgroundColor === "string" ? st.backgroundColor.trim() : "";
      var hasBg = !!bg && bg !== "transparent" && !/,\s*0(?:\.0+)?\s*\)$/.test(bg);
      if (isHighspeed || hasBg) shell = surface;
      else {
        var inner = surface.querySelector("[data-composer-layout]");
        shell = visible(inner) ? inner : surface;
      }
    } else shell = dock;
    if (!visible(shell)) continue;
    var rect = shell.getBoundingClientRect();
    var style = typeof win.getComputedStyle === "function" ? win.getComputedStyle(shell) : null;
    var candidate = {
      root: root, dock: dock, shell: shell,
      rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
      radii: zuFrostRinkParseRadii(style, rect.width, rect.height)
    };
    if (!best || (doc.activeElement && dock.contains(doc.activeElement))) best = candidate;
  }
  return best;
}

function zuFrostRinkIsComposerEmpty(dock) {
  if (!dock || typeof dock.querySelectorAll !== "function") return true;
  var inputs = dock.querySelectorAll('textarea, input[type="text"], [contenteditable="true"]');
  for (var i = 0; i < inputs.length; i++) {
    var el = inputs[i];
    var raw = typeof el.value === "string" ? el.value : (el.textContent || "");
    if (String(raw).replace(/[\u200B-\u200D\uFEFF\s]+/g, "").length > 0) return false;
  }
  return true;
}
