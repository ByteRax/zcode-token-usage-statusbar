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
  /* 经典四套走 ZU_OBSIDIAN_PALETTES 原表（原样式不动）；2.1 变体（"<base>-dark|light"）走
   * 15-palette-gen 生成器。缺省回退 obsidian 与旧行为一致。 */
  var pal = (typeof zuObsidianGetPalette === "function" && zuObsidianGetPalette(paletteId)) || ZU_OBSIDIAN_PALETTES.obsidian;
  var isVariant = !ZU_OBSIDIAN_PALETTES[paletteId];
  var accentKey = settings && settings.accent && settings.accent !== "follow" ? settings.accent : null;
  var accDef = accentKey && !isVariant ? ZU_OBSIDIAN_ACCENTS[accentKey] : null;
  var brand = accDef ? (pal.dark ? accDef.dark : accDef.light) : pal.brand;
  /* 十二令牌组（06-ART）：经典四套缺省派生；2.1 变体由生成器给出对比度已验证的值。
   * 新令牌只落 --zu-obs-* 前缀，不触碰语法高亮／diff／ANSI／状态条语义色变量。 */
  var tokWarn = pal.warn || (pal.dark ? "#e8b34b" : "#8a5a10");
  var tokError = pal.error || (pal.dark ? "#ef6a63" : "#b3382f");
  var tokEditorBg = pal.editorBg || pal.card;
  var tokCodeBg = pal.codeBg || pal.input;
  var tokCodeFg = pal.codeFg || pal.fg;
  var tokFocus = pal.focus || brand;
  var tokSep = pal.sep || pal.border;
  var accentSoft = accDef ? zuObsidianAlphaColor(brand, pal.dark ? 0.16 : 0.11) : pal.accent;
  var translucent = !settings || settings.surfaceMode !== "solid";
  var lines = [];
  var rootSel = 'html[data-zu-obsidian-palette="' + paletteId + '"]';
  /* Scope host palette overrides strictly to ZCode's workspace and host overlays
   * so plugin-owned dialogs (.zu-settings / .zu-theme-cfg / .zu-theme-menu) keep
   * ZCode's native button and accent colors untouched. */
  var hostScope = [
    rootSel + " [data-root-workspace-surface]",
    rootSel + " [data-radix-popper-content-wrapper]",
    rootSel + ' [role="dialog"]:not(.zu-settings):not(.zu-theme-cfg)',
    rootSel + ' [role="menu"]:not(.zu-theme-menu)',
    rootSel + ' [role="listbox"]'
  ].join(",");

  if (settings && settings.enablePalette !== false) {
    lines.push(hostScope + "{");
    lines.push("  color-scheme:" + (pal.dark ? "dark" : "light") + ";");
    lines.push("  --color-background:" + (translucent ? zuObsidianAlphaColor(pal.bg, pal.bgAlpha || (pal.dark ? 0.90 : 0.92)) : pal.bg) + ";");
    lines.push("  --color-background-win-alt:" + pal.bgWinAlt + ";");
    lines.push("  --color-background-alt:" + zuObsidianAlphaColor(pal.bgWinAlt, pal.dark ? 0.72 : 0.78) + ";");
    lines.push("  --color-sidebar:" + (translucent ? zuObsidianAlphaColor(pal.sidebar, pal.dark ? 0.88 : 0.90) : pal.sidebar) + ";");
    lines.push("  --color-header:" + (translucent ? zuObsidianAlphaColor(pal.header, pal.dark ? 0.88 : 0.92) : pal.header) + ";");
    lines.push("  --color-panel:" + (translucent ? zuObsidianAlphaColor(pal.panel, pal.panelAlpha || (pal.dark ? 0.90 : 0.94)) : pal.panel) + ";");
    lines.push("  --color-card:" + (translucent ? zuObsidianAlphaColor(pal.card, pal.dark ? 0.88 : 0.95) : pal.card) + ";");
    lines.push("  --color-card-border:" + pal.border + ";");
    lines.push("  --color-popover:" + zuObsidianAlphaColor(pal.popover, pal.popoverAlpha || (pal.dark ? 0.98 : 0.99)) + ";");
    lines.push("  --color-popover-header:" + pal.header + ";");
    lines.push("  --color-popover-border:" + pal.border + ";");
    lines.push("  --color-input:" + (translucent ? zuObsidianAlphaColor(pal.input, pal.inputAlpha || (pal.dark ? 0.78 : 0.92)) : pal.input) + ";");
    lines.push("  --color-input-focused:" + (translucent ? zuObsidianAlphaColor(pal.inputFocused, pal.dark ? 0.88 : 0.97) : pal.inputFocused) + ";");
    lines.push("  --color-input-border:" + pal.border + ";");
    lines.push("  --color-input-border-hover:" + pal.borderHover + ";");
    lines.push("  --color-input-border-focused:" + (isVariant
      ? zuObsidianAlphaColor(tokFocus, pal.dark ? 0.62 : 0.55)
      : zuObsidianAlphaColor(brand, pal.dark ? 0.56 : 0.48)) + ";");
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
    /* 06-ART 扩展令牌：编辑器／代码块／警告／错误／焦点／分隔——仅 --zu-obs-* 前缀，
     * 不覆盖宿主语法高亮、diff 红绿、终端 ANSI 与状态条语义色（测试钉住）。 */
    lines.push("  --zu-obs-editor-bg:" + (translucent ? zuObsidianAlphaColor(tokEditorBg, pal.dark ? 0.92 : 0.95) : tokEditorBg) + ";");
    lines.push("  --zu-obs-code-bg:" + (translucent ? zuObsidianAlphaColor(tokCodeBg, pal.dark ? 0.92 : 0.95) : tokCodeBg) + ";");
    lines.push("  --zu-obs-code-fg:" + tokCodeFg + ";");
    lines.push("  --zu-obs-warn:" + tokWarn + ";");
    lines.push("  --zu-obs-error:" + tokError + ";");
    lines.push("  --zu-obs-focus:" + tokFocus + ";");
    lines.push("  --zu-obs-sep:" + tokSep + ";");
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
      : "inset 0 1px 0 rgba(255,255,255,0.9),0 4px 14px -8px rgba(15,23,42,0.12)") + ";border:1px solid " + pal.border + ";transition:border-color 180ms ease,box-shadow 180ms ease;}");
    lines.push(rootSel + " [data-v4-user-input-bubble]:hover{border-color:" + pal.borderHover + ";box-shadow:" + (pal.dark
      ? "inset 0 1px 0 rgba(255,255,255,0.14),0 6px 20px -8px " + zuObsidianAlphaColor(brand, 0.24)
      : "inset 0 1px 0 rgba(255,255,255,0.96),0 6px 18px -8px " + zuObsidianAlphaColor(brand, 0.16)) + ";}");
    lines.push(rootSel + ' [role="dialog"]:not(.zu-settings):not(.zu-theme-cfg),' + rootSel + ' [role="menu"]:not(.zu-theme-menu),' + rootSel + ' [role="listbox"]{background-color:' + zuObsidianAlphaColor(pal.popover, pal.dark ? 0.98 : 0.99) + ";backdrop-filter:blur(18px) saturate(125%);-webkit-backdrop-filter:blur(18px) saturate(125%);}");
    lines.push(rootSel + " [data-composer-layout]{backdrop-filter:blur(16px) saturate(135%);-webkit-backdrop-filter:blur(16px) saturate(135%);transition:box-shadow 200ms ease,border-color 200ms ease;}");
    lines.push(rootSel + " [data-composer-layout]:focus-within{box-shadow:" + (pal.dark
      ? "inset 0 1px 0 rgba(255,255,255,0.09),0 0 0 1px " + zuObsidianAlphaColor(brand, 0.34) + ",0 14px 36px -12px " + zuObsidianAlphaColor(brand, 0.26)
      : "inset 0 1px 0 rgba(255,255,255,0.96),0 0 0 1px " + zuObsidianAlphaColor(brand, 0.28) + ",0 10px 28px -10px " + zuObsidianAlphaColor(brand, 0.18)) + ";}");
    /* Antigravity-style high-contrast ceramic circular send button */
    var sendSel = rootSel + ' [data-composer-layout] [data-testid="v4-composer-send"]';
    var sendBg = pal.dark ? (paletteId === "warm" ? "#f6f1e9" : "#f2f3f7") : (paletteId === "alabaster" ? "#1e1914" : "#111827");
    var sendFg = pal.dark ? (paletteId === "warm" ? "#1b1815" : "#0e1015") : "#ffffff";
    var sendGrad = pal.dark
      ? "linear-gradient(180deg,rgba(255,255,255,0.68) 0%,rgba(255,255,255,0) 58%)"
      : "linear-gradient(180deg,rgba(255,255,255,0.16) 0%,rgba(255,255,255,0) 58%)";
    var sendShadow = pal.dark
      ? "inset 0 1px 0 #ffffff,0 2px 8px rgba(0,0,0,0.42),0 0 0 1px rgba(255,255,255,0.16)"
      : "inset 0 1px 0 rgba(255,255,255,0.18),0 2px 8px rgba(15,23,42,0.22)";
    var sendDisBg = pal.dark ? "rgba(255,255,255,0.12)" : (paletteId === "alabaster" ? "rgba(42,32,20,0.11)" : "rgba(15,23,42,0.10)");
    var sendDisFg = pal.dark ? "rgba(255,255,255,0.40)" : (paletteId === "alabaster" ? "rgba(42,32,20,0.40)" : "rgba(15,23,42,0.38)");
    lines.push(sendSel + "{width:30px !important;height:30px !important;min-width:30px !important;padding:0 !important;border:none !important;border-radius:9999px !important;transition:transform 140ms cubic-bezier(0.22,1,0.36,1),filter 140ms ease,background-color 180ms ease,color 180ms ease,box-shadow 180ms ease !important;}");
    lines.push(sendSel + ":not(:disabled){background-color:" + sendBg + " !important;background-image:" + sendGrad + " !important;color:" + sendFg + " !important;box-shadow:" + sendShadow + " !important;opacity:1 !important;}");
    lines.push(sendSel + ":not(:disabled) svg{color:" + sendFg + " !important;stroke:" + sendFg + " !important;stroke-width:2.15 !important;}");
    lines.push(sendSel + ":not(:disabled):hover{background-color:" + sendBg + " !important;filter:brightness(" + (pal.dark ? "1.04" : "1.14") + ");transform:scale(1.04);box-shadow:" + (pal.dark
      ? "inset 0 1px 0 #ffffff,0 4px 12px rgba(0,0,0,0.46),0 0 0 1px rgba(255,255,255,0.28)"
      : "inset 0 1px 0 rgba(255,255,255,0.22),0 4px 12px rgba(15,23,42,0.28)") + " !important;}");
    lines.push(sendSel + ":not(:disabled):active{transform:scale(0.94);}");
    lines.push(sendSel + ":disabled{background-color:" + sendDisBg + " !important;background-image:none !important;color:" + sendDisFg + " !important;box-shadow:inset 0 1px 0 " + (pal.dark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.06)") + " !important;opacity:1 !important;cursor:default !important;}");
    lines.push(sendSel + ":disabled svg{color:" + sendDisFg + " !important;stroke:" + sendDisFg + " !important;stroke-width:2 !important;}");
    /* 4-color orbital stop/cancel button matching Antigravity running state */
    var stopBase = rootSel + " [data-composer-layout] ";
    var stopTargets = [
      stopBase + '[data-testid="v4-stop"]',
      stopBase + '[data-testid="v4-composer-stop"]',
      stopBase + '[data-testid="v4-composer-cancel"]',
      stopBase + 'button[aria-label*="停止"]',
      stopBase + 'button[aria-label*="Stop"]'
    ];
    function stopJoin(suffix) {
      return stopTargets.map(function (s) { return s + suffix; }).join(",");
    }
    var stopCore = pal.dark ? "#111318" : "#ffffff";
    var stopSq = pal.dark ? "#f8fafc" : "#111827";
    lines.push("@keyframes zuObsOrbitSpin{from{transform:rotate(0deg);}to{transform:rotate(360deg);}}");
    lines.push(stopJoin("") + "{position:relative !important;width:30px !important;height:30px !important;min-width:30px !important;padding:0 !important;border:none !important;border-radius:9999px !important;background:" + stopCore + " !important;overflow:hidden !important;animation:none !important;box-shadow:" + (pal.dark
      ? "0 0 12px rgba(66,133,244,0.22),0 2px 8px rgba(0,0,0,0.48)"
      : "0 0 10px rgba(37,99,235,0.16),0 2px 8px rgba(15,23,42,0.16)") + " !important;}");
    lines.push(stopJoin("::before") + "{content:'' !important;position:absolute !important;inset:-4px !important;background:conic-gradient(from 0deg,#4285f4,#9b72cb,#ea4335,#fbbc04,#4285f4) !important;animation:zuObsOrbitSpin 1.6s linear infinite !important;z-index:0 !important;pointer-events:none !important;}");
    lines.push(stopJoin("::after") + "{content:'' !important;position:absolute !important;inset:2px !important;border-radius:9999px !important;background:" + stopCore + " !important;z-index:1 !important;pointer-events:none !important;}");
    lines.push(stopJoin(" svg") + "{position:relative !important;z-index:2 !important;width:10px !important;height:10px !important;color:" + stopSq + " !important;fill:" + stopSq + " !important;stroke:" + stopSq + " !important;animation:none !important;}");
    lines.push(stopJoin(" > span") + "," + stopJoin(" > div") + "{position:relative !important;z-index:2 !important;animation:none !important;}");
  }

  /* Soften dock bottom gradient fade so background horizon/ripple stays visible under composer */
  if (settings && (settings.enableHorizon !== false || settings.enableRipple !== false)) {
    lines.push(rootSel + ' [data-workspace-conversation-frame="true"]{position:relative;isolation:isolate;}');
    lines.push(rootSel + ' [data-v4-timeline-scroll="true"]{position:relative;z-index:1;}');
    lines.push(rootSel + ' [data-v4-composer-dock="true"]::after{opacity:0 !important;display:none !important;}');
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
  lines.push(".zu-obs-rim-canvas{position:absolute;display:block;pointer-events:none;z-index:30;}");
  lines.push("@keyframes zuObsComposerSubmitKick{0%{transform:translate3d(0,0,0) scale(1);filter:brightness(1);box-shadow:0 0 0 0 rgba(102,157,246,0);}18%{transform:translate3d(0,3px,0) scale(0.974);filter:brightness(1.08);box-shadow:0 0 28px 2px rgba(102,157,246,0.42),0 0 12px 0 rgba(155,114,203,0.34);}46%{transform:translate3d(0,-2.5px,0) scale(1.015);filter:brightness(1.12);box-shadow:0 0 36px 4px rgba(155,114,203,0.28),0 0 16px 0 rgba(234,67,53,0.22);}74%{transform:translate3d(0,0.8px,0) scale(0.996);filter:brightness(1.03);box-shadow:0 0 14px 0 rgba(102,157,246,0.12);}100%{transform:translate3d(0,0,0) scale(1);filter:brightness(1);box-shadow:0 0 0 0 rgba(102,157,246,0);}}");
  lines.push(rootSel + ' [data-composer-layout][data-zu-obs-submit-kick="1"],' + rootSel + ' [data-composer-layout][data-zu-obs-submit-kick="1"] ~ .zu-obs-rim-canvas{animation:zuObsComposerSubmitKick 420ms cubic-bezier(0.22,1,0.36,1) both;transform-origin:50% 60%;will-change:transform,box-shadow;}');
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
