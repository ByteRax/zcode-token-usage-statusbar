/* 05a-host-gate.js —— 宿主几何网关（规格 §3.4/§8.5.1）。
 * 网关只属于 SnowTale 包：唯一调用方是包内 reader／registry.resolve（05-host.js、07-document.js），
 * Core 不调用它，所以不进 overlay——常驻体积只计真正常驻的代码（§14 勘误）；Core 只留
 * 外部冲突探测 zuThemeExternalState（05-theme-external.js，构建时内联进包，网关经它取 external）。
 * 硬约束：除本函数外不得依赖任何插件闭包名；与现网唯一差异是能力名泛化为
 * dom/canvas2d（+audio），场景能力清单由包侧在 resolve 时并入。静态扫描
 * （tests/overlay-theme-gate.test.cjs）看守。 */
function zuThemeReadWorkspaceGate(doc, win, mobile, busy) {
 function visible(node) { if (!node || !node.isConnected || !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  var b = node.getBoundingClientRect();
  return b.width > 0 && b.height > 0 && b.right > 0 && b.bottom > 0 && b.left < win.innerWidth && b.top < win.innerHeight; }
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
  /* A parked plugin sandbox <webview> keeps its layout box while the host hides the page behind the task list; it must not be treated as a modal cover, otherwise the scene suspends forever once any plugin UI has been opened (GOAL §6: only real Popup/Dialog suspends locally). */
  function parked(node) { return node && node.tagName === "WEBVIEW" && typeof node.closest === "function" && !!node.closest('[data-sandbox-page-parking="true"]'); }
  var covered = false;
  for (var i = 0; i < covers.length; i++) { if (parked(covers[i]) || !visible(covers[i])) continue; covered = true; break; }
  return { verified: true, mobile: false, covered: covered, modal: covered, viewKind: "workspace", external: zuThemeExternalState(doc, win),
   appearance: doc.documentElement.classList.contains("dark") ? "dark" : "light",
   reduceMotion: win.matchMedia("(prefers-reduced-motion: reduce)").matches !== false, busy: busy !== false,
   capabilities: ["dom", "canvas2d"].concat(typeof win.AudioContext === "function" ? ["audio"] : []), channels: ["foreground", "interaction"] };
 } catch (error) { return { verified: false }; }
}
