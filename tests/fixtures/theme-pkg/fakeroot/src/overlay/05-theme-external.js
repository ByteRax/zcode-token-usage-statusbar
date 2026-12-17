/* src/overlay/05-theme-external.js —— 外部主题冲突探测（规格 §3.4/§8.5.1）。
 * 源码只此一份：按文件名序进 overlay（Core 用它在面板里禁用「应用」，沿用现网「检测到其他
 * 主题扩展时不可选」的行为），并由构建工具内联进 SnowTale 包（包内网关与 status() 也读它）。
 * 硬约束：不得依赖任何插件闭包名、不得出现雪专属词汇；静态扫描（tests/overlay-theme-gate.test.cjs）看守。 */
function zuThemeExternalState(doc, win) { try { if (typeof doc.getElementById !== "function") return "unknown"; var style = doc.getElementById("zprism-theme-style");
 var detected = !!(style && style.isConnected && style.sheet && !style.sheet.disabled && style.sheet.cssRules.length && doc.documentElement.getAttribute("data-zprism-theme") && (!style.media || win.matchMedia(style.media).matches));
 var names = ["zprism-beam", "zprism-rim", "zprism-aura", "zb-prism-caret"];
 for (var index = 0; index < names.length; index++) { var node = doc.getElementById(names[index]);
 if (!node || !node.isConnected || !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
 var bounds = node.getBoundingClientRect();
 if (bounds.width > 0 && bounds.height > 0 && bounds.right > 0 && bounds.bottom > 0 && bounds.left < win.innerWidth && bounds.top < win.innerHeight) return "possible_conflict"; }
 return detected ? "detected" : "none"; } catch (error) { return "unknown"; } }
