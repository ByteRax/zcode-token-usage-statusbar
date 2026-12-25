/* Classic Obsidian 4-palette CSS layer for ZCode (clean-room MIT).
 * Maps obsidian (cool dark), warm (warm charcoal), crystal (crisp light), and
 * alabaster (warm paper light) onto ZCode's --color-* custom properties while
 * respecting Electron vibrancy transparency when surfaceMode === "translucent". */
var ZU_OBSIDIAN_PALETTES = Object.freeze({
  obsidian: Object.freeze({
    dark: true,
    bg: "#0e0f13",
    bgWinAlt: "#17181f",
    sidebar: "#090a0d",
    header: "#0f1015",
    panel: "#111218",
    card: "#15161d",
    popover: "#191b23",
    input: "#14151c",
    inputFocused: "#181a22",
    fg: "#f1f3f8",
    fgSubtle: "#9aa0b0",
    fgSubtlest: "rgba(210, 216, 232, 0.56)",
    border: "rgba(218, 228, 255, 0.11)",
    borderHover: "rgba(218, 228, 255, 0.22)",
    hover: "rgba(255, 255, 255, 0.06)",
    selected: "rgba(255, 255, 255, 0.11)",
    bubble: "rgba(255, 255, 255, 0.075)",
    brand: "#669df6",
    accent: "rgba(102, 157, 246, 0.16)",
    rimStops: ["#7cc4ff", "#669df6", "#a78bfa", "#f472b6", "#fbbf24"],
    glowRgb: [102, 157, 246],
    glowAltRgb: [167, 139, 250],
    rippleInk: [146, 152, 168],
    rippleWave: [204, 214, 236]
  }),
  warm: Object.freeze({
    dark: true,
    bg: "#151412",
    bgWinAlt: "#201e1a",
    sidebar: "#100f0d",
    header: "#181614",
    panel: "#1a1815",
    card: "#1f1c18",
    popover: "#23201c",
    input: "#1d1b18",
    inputFocused: "#23201c",
    fg: "#f4efe6",
    fgSubtle: "#b2a799",
    fgSubtlest: "rgba(228, 218, 202, 0.56)",
    border: "rgba(245, 235, 218, 0.12)",
    borderHover: "rgba(245, 235, 218, 0.24)",
    hover: "rgba(245, 235, 218, 0.065)",
    selected: "rgba(245, 235, 218, 0.12)",
    bubble: "rgba(245, 235, 218, 0.08)",
    brand: "#e08a58",
    accent: "rgba(224, 138, 88, 0.18)",
    rimStops: ["#fde68a", "#f2b84b", "#e08a58", "#d97757", "#f0a37e"],
    glowRgb: [224, 138, 88],
    glowAltRgb: [242, 184, 75],
    rippleInk: [176, 166, 152],
    rippleWave: [232, 160, 118]
  }),
  crystal: Object.freeze({
    dark: false,
    bg: "#f4f7fc",
    bgWinAlt: "#e9eff8",
    sidebar: "#eaf0f8",
    header: "#f8faff",
    panel: "#ffffff",
    card: "#ffffff",
    popover: "#fcfdff",
    input: "#ffffff",
    inputFocused: "#ffffff",
    fg: "#0f172a",
    fgSubtle: "#475569",
    fgSubtlest: "rgba(51, 65, 85, 0.72)",
    border: "rgba(15, 23, 42, 0.12)",
    borderHover: "rgba(15, 23, 42, 0.24)",
    hover: "rgba(15, 23, 42, 0.045)",
    selected: "rgba(37, 99, 235, 0.10)",
    bubble: "#e9f0fa",
    brand: "#2563eb",
    accent: "rgba(37, 99, 235, 0.11)",
    rimStops: ["#0ea5e9", "#2563eb", "#7c3aed", "#e11d48", "#d97706"],
    glowRgb: [37, 99, 235],
    glowAltRgb: [124, 58, 237],
    rippleInk: [88, 102, 128],
    rippleWave: [37, 99, 235]
  }),
  alabaster: Object.freeze({
    dark: false,
    bg: "#f7f4ee",
    bgWinAlt: "#ede8dd",
    sidebar: "#eee9df",
    header: "#fbf9f4",
    panel: "#fffdf9",
    card: "#fffdf9",
    popover: "#fdfbf7",
    input: "#fffdf9",
    inputFocused: "#ffffff",
    fg: "#1e1914",
    fgSubtle: "#5a4f42",
    fgSubtlest: "rgba(74, 62, 50, 0.74)",
    border: "rgba(42, 32, 20, 0.13)",
    borderHover: "rgba(42, 32, 20, 0.26)",
    hover: "rgba(42, 32, 20, 0.05)",
    selected: "rgba(194, 89, 52, 0.11)",
    bubble: "#efe9dd",
    brand: "#c25934",
    accent: "rgba(194, 89, 52, 0.12)",
    rimStops: ["#f59e0b", "#d97706", "#ea580c", "#c25934", "#eab308"],
    glowRgb: [194, 89, 52],
    glowAltRgb: [217, 119, 6],
    rippleInk: [108, 96, 82],
    rippleWave: [194, 89, 52]
  })
});

var ZU_OBSIDIAN_ACCENTS = Object.freeze({
  cobalt: Object.freeze({ dark: "#669df6", light: "#2563eb", rimDark: ["#7ce2ff", "#4285f4", "#2563eb", "#60a5fa"], rimLight: ["#0ea5e9", "#0284c7", "#2563eb", "#4f46e5"] }),
  iris: Object.freeze({ dark: "#a58af8", light: "#7c3aed", rimDark: ["#ddd6fe", "#a78bfa", "#7c3aed", "#c084fc"], rimLight: ["#8b5cf6", "#7c3aed", "#9333ea", "#db2777"] }),
  amber: Object.freeze({ dark: "#f2b84b", light: "#d97706", rimDark: ["#fde68a", "#fbbf24", "#d97706", "#ea580c"], rimLight: ["#f59e0b", "#d97706", "#ea580c", "#b45309"] }),
  mono: Object.freeze({ dark: "#d4d7e0", light: "#334155", rimDark: ["#f8fafc", "#cbd5e1", "#94a3b8", "#64748b"], rimLight: ["#334155", "#475569", "#64748b", "#94a3b8"] })
});

function zuObsidianAlphaColor(hex, alpha) {
  var h = String(hex || "").replace(/^#/, "");
  if (h.length !== 6) return hex;
  var r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return "rgba(" + r + "," + g + "," + b + "," + alpha + ")";
}

function zuObsidianBuildPaletteCss(paletteId, settings) {
  var pal = ZU_OBSIDIAN_PALETTES[paletteId] || ZU_OBSIDIAN_PALETTES.obsidian;
  var accentKey = settings && settings.accent && settings.accent !== "follow" ? settings.accent : null;
  var accDef = accentKey ? ZU_OBSIDIAN_ACCENTS[accentKey] : null;
  var brand = accDef ? (pal.dark ? accDef.dark : accDef.light) : pal.brand;
  var accentSoft = accDef ? zuObsidianAlphaColor(brand, pal.dark ? 0.16 : 0.11) : pal.accent;
  var translucent = !settings || settings.surfaceMode !== "solid";
  var lines = [];
  var rootSel = 'html[data-zu-obsidian-palette="' + paletteId + '"]';

  if (settings && settings.enablePalette !== false) {
    lines.push(rootSel + "{");
    lines.push("  color-scheme:" + (pal.dark ? "dark" : "light") + ";");
    lines.push("  --color-background:" + (translucent ? zuObsidianAlphaColor(pal.bg, pal.dark ? 0.90 : 0.92) : pal.bg) + ";");
    lines.push("  --color-background-win-alt:" + pal.bgWinAlt + ";");
    lines.push("  --color-background-alt:" + zuObsidianAlphaColor(pal.bgWinAlt, pal.dark ? 0.72 : 0.78) + ";");
    lines.push("  --color-sidebar:" + (translucent ? zuObsidianAlphaColor(pal.sidebar, pal.dark ? 0.88 : 0.90) : pal.sidebar) + ";");
    lines.push("  --color-header:" + (translucent ? zuObsidianAlphaColor(pal.header, pal.dark ? 0.88 : 0.92) : pal.header) + ";");
    lines.push("  --color-panel:" + (translucent ? zuObsidianAlphaColor(pal.panel, pal.dark ? 0.90 : 0.94) : pal.panel) + ";");
    lines.push("  --color-card:" + (translucent ? zuObsidianAlphaColor(pal.card, pal.dark ? 0.88 : 0.95) : pal.card) + ";");
    lines.push("  --color-card-border:" + pal.border + ";");
    lines.push("  --color-popover:" + zuObsidianAlphaColor(pal.popover, pal.dark ? 0.98 : 0.99) + ";");
    lines.push("  --color-popover-header:" + pal.header + ";");
    lines.push("  --color-popover-border:" + pal.border + ";");
    lines.push("  --color-input:" + (translucent ? zuObsidianAlphaColor(pal.input, pal.dark ? 0.78 : 0.92) : pal.input) + ";");
    lines.push("  --color-input-focused:" + (translucent ? zuObsidianAlphaColor(pal.inputFocused, pal.dark ? 0.88 : 0.97) : pal.inputFocused) + ";");
    lines.push("  --color-input-border:" + pal.border + ";");
    lines.push("  --color-input-border-hover:" + pal.borderHover + ";");
    lines.push("  --color-input-border-focused:" + zuObsidianAlphaColor(brand, pal.dark ? 0.56 : 0.48) + ";");
    lines.push("  --color-border:" + pal.border + ";");
    lines.push("  --color-border-hover:" + pal.borderHover + ";");
    lines.push("  --color-hover:" + pal.hover + ";");
    lines.push("  --color-selected:" + pal.selected + ";");
    lines.push("  --color-user-message-bubble:" + pal.bubble + ";");
    lines.push("  --color-foreground:" + pal.fg + ";");
    lines.push("  --color-foreground-subtle:" + pal.fgSubtle + ";");
    lines.push("  --color-foreground-subtlest:" + pal.fgSubtlest + ";");
    lines.push("  --color-brand:" + brand + ";");
    lines.push("  --color-accent:" + accentSoft + ";");
    lines.push("  --shadow-composer-soft:" + (pal.dark
      ? "inset 0 1px 0 rgba(255,255,255,0.06),0 14px 36px -14px rgba(0,0,0,0.68)"
      : "inset 0 1px 0 rgba(255,255,255,0.92),0 10px 28px -10px rgba(15,23,42,0.14)") + ";");
    lines.push("}");

    if (!translucent) {
      lines.push(rootSel + " [data-workspace-shell]{background-color:" + pal.bg + ";}");
    }
    lines.push(rootSel + ' [data-project-sidebar-panel="navigation"]{background-color:var(--color-sidebar);color:var(--color-foreground);}');
    lines.push(rootSel + ' [data-project-sidebar-panel="navigation"] .text-foreground-subtle{color:var(--color-foreground-subtle) !important;}');
    lines.push(rootSel + ' [data-project-sidebar-panel="navigation"] .text-foreground-subtlest{color:var(--color-foreground-subtlest) !important;}');
    lines.push(rootSel + ' [data-project-sidebar-panel="navigation"] .text-foreground{color:var(--color-foreground) !important;}');
    lines.push(rootSel + " [data-v4-user-input-bubble]{box-shadow:" + (pal.dark
      ? "inset 0 1px 0 rgba(255,255,255,0.07),0 4px 16px -8px rgba(0,0,0,0.55)"
      : "inset 0 1px 0 rgba(255,255,255,0.9),0 4px 14px -8px rgba(15,23,42,0.12)") + ";border:1px solid " + pal.border + ";}");
    lines.push(rootSel + ' [role="dialog"],' + rootSel + ' [role="menu"],' + rootSel + ' [role="listbox"],' + rootSel + " .zu-settings," + rootSel + " .zu-theme-cfg{background-color:" + zuObsidianAlphaColor(pal.popover, pal.dark ? 0.98 : 0.99) + ";backdrop-filter:blur(18px) saturate(125%);-webkit-backdrop-filter:blur(18px) saturate(125%);}");
    lines.push(rootSel + " [data-composer-layout]{backdrop-filter:blur(16px) saturate(135%);-webkit-backdrop-filter:blur(16px) saturate(135%);}");
  }

  /* Soften dock bottom gradient fade so background horizon/ripple stays visible under composer */
  if (settings && (settings.enableHorizon !== false || settings.enableRipple !== false)) {
    lines.push(rootSel + ' [data-workspace-conversation-frame="true"]{position:relative;isolation:isolate;}');
    lines.push(rootSel + ' [data-v4-timeline-scroll="true"]{position:relative;z-index:1;}');
    lines.push(rootSel + ' [data-v4-composer-dock="true"]::after{opacity:0.42;}');
  }

  var corner = settings && settings.corners ? settings.corners : "native";
  if (corner !== "native") {
    var rad = corner === "sharp" ? "10px" : corner === "soft" ? "24px" : "16px";
    var brad = corner === "sharp" ? "10px" : corner === "soft" ? "20px" : "14px";
    lines.push(rootSel + " [data-composer-layout]{corner-shape:round;border-radius:" + rad + " !important;}");
    lines.push(rootSel + " [data-v4-user-input-bubble]{corner-shape:round;border-radius:" + brad + " !important;}");
  }

  lines.push(".zu-obs-bg-layer{position:absolute;inset:0;width:100%;height:100%;overflow:hidden;pointer-events:none;z-index:0;border-radius:inherit;}");
  lines.push(".zu-obs-bg-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none;}");
  lines.push(".zu-obs-rim-canvas{position:absolute;inset:-1px;width:calc(100% + 2px);height:calc(100% + 2px);display:block;pointer-events:none;z-index:30;}");
  return lines.join("\n");
}

function zuObsidianEnsureStyle(doc, id, css) {
  if (!doc || typeof doc.getElementById !== "function") return null;
  var el = doc.getElementById(id);
  if (!el && typeof doc.createElement === "function") {
    el = doc.createElement("style");
    el.id = id;
    if (typeof el.setAttribute === "function") el.setAttribute("data-zu-theme-obsidian", "1");
    (doc.head || doc.documentElement).appendChild(el);
  }
  if (el && el.textContent !== css) el.textContent = css;
  return el;
}

function zuObsidianRemoveStyle(doc, id) {
  if (!doc || typeof doc.getElementById !== "function") return;
  var el = doc.getElementById(id);
  if (el && typeof el.remove === "function") el.remove();
}
