/* Obsidian 2.1 palette variant generator (IF-v2 §G, 06-ART "十款配色"; clean-room MIT).
 * Ten catalog presets (id/base/accent from RaxBox catalog.json palettes). Each preset
 * yields TWO usable variants: the design side keeps the catalog base color verbatim,
 * the opposite side keeps the hue and walks the lightness ladder. Follow-host only
 * picks a variant (qualified id "<base>-dark" / "<base>-light").
 *
 * All text/control contrast is COMPUTED (WCAG 2.x relative luminance) and auto-stepped
 * until targets hold: body text >=4.5:1 against the synthesized (translucent-composited)
 * surface chain at both underlay extremes (pure white / pure black — alpha auto-raised
 * toward solid when either extreme fails), focus & key controls >=3:1.
 * No syntax-highlight / diff / terminal-ANSI / status-semantic custom properties are
 * touched here; new tokens are emitted under the --zu-obs-* prefix only. */

var ZU_OBSIDIAN_PALETTE_BASES = Object.freeze({
  obsidian21: Object.freeze({ name: "深邃黑紫", base: "#111216", accent: "#8B5CF6", darkSide: true }),
  arctic: Object.freeze({ name: "极地冰蓝", base: "#EAF4FF", accent: "#60A5FA", darkSide: false }),
  aurora: Object.freeze({ name: "极光青绿", base: "#071D24", accent: "#34D399", darkSide: true }),
  sakura: Object.freeze({ name: "樱花浅粉", base: "#FFF1F5", accent: "#F472B6", darkSide: false }),
  sunset: Object.freeze({ name: "落日暖橙", base: "#251822", accent: "#FB923C", darkSide: true }),
  graphite: Object.freeze({ name: "石墨灰", base: "#202124", accent: "#A1A1AA", darkSide: true }),
  cyberpunk: Object.freeze({ name: "霓虹赛博", base: "#100A20", accent: "#22D3EE", darkSide: true }),
  paper: Object.freeze({ name: "暖白纸张", base: "#F7F5EF", accent: "#927B61", darkSide: false }),
  forest: Object.freeze({ name: "森林深绿", base: "#10231E", accent: "#86EFAC", darkSide: true }),
  midnight: Object.freeze({ name: "午夜深蓝", base: "#0B1020", accent: "#818CF8", darkSide: true })
});

/* 语义状态光统一色源（06-ART + IF-v1.1 D；与 12-horizon-glow paletteColors 的 0-1 通道同源，
 * 供 Worker 与主线程共用同一张表：horizon 通道 = 表值/255，光效层直接用 0-255）。 */
var ZU_OBSIDIAN_PHASE_RGB = Object.freeze({
  thinking: Object.freeze([153, 117, 242]),
  generating: Object.freeze([56, 125, 250]),
  tool: Object.freeze([31, 173, 204]),
  success: Object.freeze([61, 207, 143]),
  error: Object.freeze([240, 92, 87]),
  warn: Object.freeze([242, 184, 74]),
  awaiting: Object.freeze([245, 189, 74])
});

/* weatherSummary link（IF-v2 §I）：光边色调外部偏移，只染光效不写宿主配色；neutral＝无偏移。 */
var ZU_OBSIDIAN_WEATHER_LIGHT_RGB = Object.freeze({
  warm: Object.freeze([255, 178, 102]),
  cool: Object.freeze([130, 190, 255]),
  neutral: null,
  aurora: Object.freeze([96, 235, 190]),
  holiday: Object.freeze([245, 100, 120])
});

var ZU_OBSIDIAN_WEATHER_LIGHTS = Object.freeze(["warm", "cool", "neutral", "aurora", "holiday"]);

function zuObsidianHexToRgb(hex) {
  var h = String(hex || "").replace(/^#/, "");
  if (h.length !== 6 || !/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function zuObsidianRgbToHex(rgb) {
  function b(v) { var s = Math.max(0, Math.min(255, Math.round(v))).toString(16); return s.length < 2 ? "0" + s : s; }
  return "#" + b(rgb[0]) + b(rgb[1]) + b(rgb[2]);
}

function zuObsidianRgbToHsl(rgb) {
  var r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
  var max = Math.max(r, g, b), min = Math.min(r, g, b), h = 0, s = 0, l = (max + min) / 2;
  if (max !== min) {
    var d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0));
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, s, l];
}

function zuObsidianHslToRgb(hsl) {
  var h = ((hsl[0] % 360) + 360) % 360, s = Math.max(0, Math.min(1, hsl[1])), l = Math.max(0, Math.min(1, hsl[2]));
  var c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2, rgb;
  if (h < 60) rgb = [c, x, 0];
  else if (h < 120) rgb = [x, c, 0];
  else if (h < 180) rgb = [0, c, x];
  else if (h < 240) rgb = [0, x, c];
  else if (h < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return [Math.round((rgb[0] + m) * 255), Math.round((rgb[1] + m) * 255), Math.round((rgb[2] + m) * 255)];
}

/* WCAG 2.x relative luminance + contrast ratio（测试直接复用这两个函数断言达标）。 */
function zuObsidianRelLum(rgb) {
  function lin(u) {
    var v = u / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}

function zuObsidianContrastRatio(a, b) {
  var la = zuObsidianRelLum(a), lb = zuObsidianRelLum(b);
  var hi = Math.max(la, lb), lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

function zuObsidianOverRgb(topRgb, alpha, underRgb) {
  return [
    Math.round(topRgb[0] * alpha + underRgb[0] * (1 - alpha)),
    Math.round(topRgb[1] * alpha + underRgb[1] * (1 - alpha)),
    Math.round(topRgb[2] * alpha + underRgb[2] * (1 - alpha))
  ];
}

function zuObsidianShiftL(rgb, dl, ds) {
  var hsl = zuObsidianRgbToHsl(rgb);
  hsl[2] = Math.max(0, Math.min(1, hsl[2] + dl));
  if (typeof ds === "number") hsl[1] = Math.max(0, Math.min(1, ds));
  return zuObsidianHslToRgb(hsl);
}

function zuObsidianHueShift(rgb, dh) {
  var hsl = zuObsidianRgbToHsl(rgb);
  hsl[0] = (hsl[0] + dh + 360) % 360;
  return zuObsidianHslToRgb(hsl);
}

function zuObsidianMinContrast(rgb, backgrounds) {
  var worst = Infinity;
  for (var i = 0; i < backgrounds.length; i++) {
    var c = zuObsidianContrastRatio(rgb, backgrounds[i]);
    if (c < worst) worst = c;
  }
  return worst;
}

/* 自动调阶：保持色相沿亮度步进直至 min(contrast) 达标；极端兜底落到近白/近黑。 */
function zuObsidianEnsureTextContrast(rgb, backgrounds, target) {
  if (zuObsidianMinContrast(rgb, backgrounds) >= target) return rgb;
  var hsl = zuObsidianRgbToHsl(rgb);
  var lightAway = zuObsidianMinContrast(zuObsidianHslToRgb([hsl[0], hsl[1], Math.min(1, hsl[2] + 0.04)]), backgrounds) >
    zuObsidianMinContrast(zuObsidianHslToRgb([hsl[0], hsl[1], Math.max(0, hsl[2] - 0.04)]), backgrounds);
  var dir = lightAway ? 0.025 : -0.025;
  for (var i = 0; i < 48; i++) {
    hsl[2] = Math.max(0, Math.min(1, hsl[2] + dir));
    var next = zuObsidianHslToRgb(hsl);
    if (zuObsidianMinContrast(next, backgrounds) >= target) return next;
  }
  return lightAway ? [250, 251, 253] : [15, 17, 23];
}

/* 变体生成。返回与 ZU_OBSIDIAN_PALETTES 同形（经典键全量）＋扩展令牌（editor/code/warn/error/
 * focus/sep）＋透明底合成安全所需的面板 alpha。所有正文/控件对比度在此计算并自动调阶。 */
var zuObsidianVariantCache = new Map();

function zuObsidianBuildPaletteVariant(id, wantDark) {
  var key = id + (wantDark ? "|d" : "|l");
  if (zuObsidianVariantCache.has(key)) return zuObsidianVariantCache.get(key);
  var def = ZU_OBSIDIAN_PALETTE_BASES[id];
  var fallback = { dark: true, bg: "#0e0f13", fg: "#f1f3f8", brand: "#669df6", focus: "#669df6", codeBg: "#14151c", codeFg: "#f1f3f8", editorBg: "#111218", warn: "#e8b34b", error: "#ef6a63", bgAlpha: 0.90, panelAlpha: 0.90, inputAlpha: 0.78, popoverAlpha: 0.98 };
  if (!def) return fallback;
  var baseRgb = zuObsidianHexToRgb(def.base) || [14, 15, 19];
  var accRgb = zuObsidianHexToRgb(def.accent) || [102, 157, 246];
  var dark = !!wantDark;
  var baseHsl = zuObsidianRgbToHsl(baseRgb);
  var H = baseHsl[0];
  var keepDesign = def.darkSide === dark;

  function surf(dl, sat) {
    var l = keepDesign ? baseHsl[2] + dl : (dark ? Math.max(0.012, Math.min(0.30, 0.075 + dl)) : Math.max(0.80, Math.min(1, 0.955 + dl)));
    return zuObsidianHslToRgb([H, typeof sat === "number" ? sat : Math.min(0.30, Math.max(0.06, baseHsl[1] * (dark ? 1.05 : 0.85))), l]);
  }
  function surfHex(dl, sat) { return zuObsidianRgbToHex(surf(dl, sat)); }

  var bg = keepDesign ? baseRgb : surf(0);
  var bgL = zuObsidianRgbToHsl(bg)[2];
  var sidebar = keepDesign ? zuObsidianShiftL(bg, -0.022) : surf(-0.018);
  var header = keepDesign ? zuObsidianShiftL(bg, 0.018) : surf(0.015);
  var panel = keepDesign ? zuObsidianShiftL(bg, 0.030) : surf(0.030);
  var card = keepDesign ? zuObsidianShiftL(bg, 0.046) : surf(0.036);
  var popover = keepDesign ? zuObsidianShiftL(bg, 0.062) : surf(0.040);
  var input = keepDesign ? zuObsidianShiftL(bg, 0.024) : surf(-0.006);
  var inputFocused = keepDesign ? zuObsidianShiftL(bg, 0.050) : surf(0.010);
  var bgWinAlt = keepDesign ? zuObsidianShiftL(bg, 0.080) : surf(-0.035);
  var editorBg = keepDesign ? zuObsidianShiftL(bg, 0.012) : surf(0.020);
  var codeBg = keepDesign ? zuObsidianShiftL(bg, 0.038) : surf(-0.030);

  /* 合成底色链（透明底亮暗两端极值）：under ∈ {黑, 白}，bg→panel→popover/input 逐层叠加。 */
  var bgAlpha = dark ? 0.90 : 0.92, panelAlpha = dark ? 0.90 : 0.94, inputAlpha = dark ? 0.78 : 0.92, popoverAlpha = dark ? 0.98 : 0.99;
  function chain(alphaBg, alphaPanel, alphaInput, alphaPopover, under) {
    var bgC = zuObsidianOverRgb(bg, alphaBg, under);
    return {
      bg: bgC,
      panel: zuObsidianOverRgb(panel, alphaPanel, bgC),
      input: zuObsidianOverRgb(input, alphaInput, bgC),
      popover: zuObsidianOverRgb(popover, alphaPopover, bgC)
    };
  }
  function worstChain(alphaBg, alphaPanel, alphaInput, alphaPopover) {
    var a = chain(alphaBg, alphaPanel, alphaInput, alphaPopover, [0, 0, 0]);
    var b = chain(alphaBg, alphaPanel, alphaInput, alphaPopover, [255, 255, 255]);
    return { dark: a, light: b };
  }
  function textSurfaces(alphaBg, alphaPanel, alphaInput, alphaPopover) {
    var w = worstChain(alphaBg, alphaPanel, alphaInput, alphaPopover);
    return [w.dark.bg, w.light.bg, w.dark.panel, w.light.panel, w.dark.popover, w.light.popover, w.dark.input, w.light.input];
  }
  /* 必要时自动增实：任一极端下正文不可读就整档抬 alpha，直到达标或全实。 */
  var fgStart = zuObsidianHslToRgb([H, Math.min(0.30, baseHsl[1] * 0.6 + 0.06), dark ? 0.93 : 0.15]);
  var bodies = textSurfaces(bgAlpha, panelAlpha, inputAlpha, popoverAlpha);
  while (zuObsidianMinContrast(fgStart, bodies) < 4.5 && (bgAlpha < 1 || panelAlpha < 1 || inputAlpha < 1 || popoverAlpha < 1)) {
    bgAlpha = Math.min(1, bgAlpha + 0.02);
    panelAlpha = Math.min(1, panelAlpha + 0.02);
    inputAlpha = Math.min(1, inputAlpha + 0.03);
    popoverAlpha = Math.min(1, popoverAlpha + 0.005);
    bodies = textSurfaces(bgAlpha, panelAlpha, inputAlpha, popoverAlpha);
  }
  var fg = zuObsidianEnsureTextContrast(fgStart, bodies, 4.5);
  var panelSolids = [panel, popover, input, card, editorBg, codeBg, bg];
  var fgSubtle = zuObsidianEnsureTextContrast(zuObsidianHslToRgb([H, Math.min(0.18, baseHsl[1] * 0.5), dark ? 0.74 : 0.38]), panelSolids, 4.5);
  var codeFg = zuObsidianEnsureTextContrast(fg, panelSolids, 4.5);
  var warn = zuObsidianEnsureTextContrast(zuObsidianHslToRgb([38, 0.82, dark ? 0.62 : 0.34]), panelSolids, 4.5);
  var error = zuObsidianEnsureTextContrast(zuObsidianHslToRgb([4, 0.74, dark ? 0.66 : 0.42]), panelSolids, 4.5);
  /* 焦点与关键控件 ≥3:1（对 bg 与 panel 双底），色相保持 */
  var ctrlSurfaces = [bg, panel];
  var focus = zuObsidianEnsureTextContrast(accRgb, ctrlSurfaces, 3.2);
  var brand = zuObsidianEnsureTextContrast(accRgb, ctrlSurfaces, 3.0);

  var fgHex = zuObsidianRgbToHex(fg);
  function rgba(rgb, a) { return "rgba(" + rgb[0] + "," + rgb[1] + "," + rgb[2] + "," + a + ")"; }
  var rimAcc = accRgb;
  var def2 = {
    dark: dark,
    variant: dark ? "dark" : "light",
    baseId: id,
    bg: zuObsidianRgbToHex(bg),
    bgWinAlt: zuObsidianRgbToHex(bgWinAlt),
    sidebar: zuObsidianRgbToHex(sidebar),
    header: zuObsidianRgbToHex(header),
    panel: zuObsidianRgbToHex(panel),
    card: zuObsidianRgbToHex(card),
    popover: zuObsidianRgbToHex(popover),
    input: zuObsidianRgbToHex(input),
    inputFocused: zuObsidianRgbToHex(inputFocused),
    editorBg: zuObsidianRgbToHex(editorBg),
    codeBg: zuObsidianRgbToHex(codeBg),
    codeFg: zuObsidianRgbToHex(codeFg),
    fg: fgHex,
    fgSubtle: zuObsidianRgbToHex(fgSubtle),
    fgSubtlest: rgba(fgSubtle, dark ? 0.62 : 0.70),
    border: rgba(fg, dark ? 0.13 : 0.14),
    borderHover: rgba(fg, dark ? 0.24 : 0.26),
    hover: rgba(dark ? [255, 255, 255] : fg, dark ? 0.06 : 0.05),
    selected: rgba(brand, dark ? 0.16 : 0.12),
    bubble: rgba(dark ? [228, 236, 250] : [26, 38, 62], dark ? 0.07 : 0.05),
    brand: zuObsidianRgbToHex(brand),
    accent: rgba(brand, dark ? 0.16 : 0.11),
    focus: zuObsidianRgbToHex(focus),
    warn: zuObsidianRgbToHex(warn),
    error: zuObsidianRgbToHex(error),
    sep: rgba(fg, dark ? 0.10 : 0.11),
    bgAlpha: bgAlpha,
    panelAlpha: panelAlpha,
    inputAlpha: inputAlpha,
    popoverAlpha: popoverAlpha,
    rimStops: [
      zuObsidianRgbToHex(zuObsidianShiftL(zuObsidianHueShift(rimAcc, -18), dark ? 0.18 : -0.06)),
      def.accent,
      zuObsidianRgbToHex(zuObsidianHueShift(rimAcc, 28)),
      zuObsidianRgbToHex(zuObsidianShiftL(zuObsidianHueShift(rimAcc, -42), dark ? 0.30 : -0.12)),
      def.accent
    ],
    glowRgb: rimAcc,
    glowAltRgb: zuObsidianHueShift(rimAcc, 42),
    rippleInk: fgSubtle,
    rippleWave: zuObsidianShiftL(rimAcc, dark ? 0.14 : -0.08)
  };
  zuObsidianVariantCache.set(key, def2);
  return def2;
}

/* 限定 id（"<base>-dark"|"<base>-light"）与基础 id 的换算。 */
function zuObsidianPaletteSplitId(id) {
  var s = String(id || "");
  var m = /^(.+)-(dark|light)$/.exec(s);
  if (m && ZU_OBSIDIAN_PALETTE_BASES[m[1]]) return { base: m[1], variant: m[2] };
  return null;
}
function zuObsidianPaletteBaseOf(id) {
  var split = zuObsidianPaletteSplitId(id);
  return split ? split.base : id;
}
function zuObsidianPaletteIsDarkId(id) {
  var split = zuObsidianPaletteSplitId(id);
  if (split) return split.variant === "dark";
  return null;
}
/* 统一取色入口：经典四套走原表（原样式不动），2.1 走生成变体。 */
function zuObsidianGetPalette(id) {
  if (ZU_OBSIDIAN_PALETTES[id]) return ZU_OBSIDIAN_PALETTES[id];
  var split = zuObsidianPaletteSplitId(id);
  if (split) return zuObsidianBuildPaletteVariant(split.base, split.variant === "dark");
  return ZU_OBSIDIAN_PALETTES[id] || null;
}
