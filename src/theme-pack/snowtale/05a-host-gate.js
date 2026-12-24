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
  if (roots.length !== 1 || !visible(roots[0])) return { verified: false };
  /* 锚定弹层豁免（判据与 reader 的 visible()、FrostRink 的网关与输入壳读取是同一条，改一处必改四处）：
   * Radix 模态弹层（宿主「选择模型」＝Popover modal:true）打开期间，aria-hidden 包的 hideOthers 给弹层
   * 以外的节点挂 aria-hidden="true"，并给自己处理过的节点加标记 data-aria-hidden="true"（撤销时一并
   * 移除）。只豁免「带这个标记」的 aria-hidden 祖先，且须有弹层壳在文档里（PopperContent wrapper，
   * 关闭即卸载；不要求壳可见——referenceHidden 时壳是 visibility:hidden 而 hideOthers 仍生效）。
   * 不带标记的 aria-hidden 与 inert 照旧判败：那是宿主自己藏起来的视图，或真模态对话框。本机 4.2.1
   * 实测根的祖先并没有被标（被标的是输入壳与芯片的祖先，见 reader），这一支是同族防御。 */
  var anchoredPopup = doc.querySelectorAll('[data-radix-popper-content-wrapper]').length > 0;
  if (hiddenForScene(roots[0])) return { verified: false };
  var shell = roots[0].querySelector('[data-workspace-shell]');
  var frame = shell && shell.querySelector('[data-workspace-conversation-frame]');
  if (!visible(shell) || !visible(frame) || !frame.querySelector('[data-v4-timeline-scroll="true"]')) return { verified: false };
  var covers = doc.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open],[data-testid="settings-page"],[data-settings-content-frame],[data-settings-panel-frame],[data-automations-content],.zu-settings.open,.zu-settings-backdrop,.zu-qd-dlg,webview');
  if (covers.length > 64) return { verified: false };
  /* A parked plugin sandbox <webview> keeps its layout box while the host hides the page behind the task list; it must not be treated as a modal cover, otherwise the scene suspends forever once any plugin UI has been opened (GOAL §6: only real Popup/Dialog suspends locally). */
  function parked(node) { return node && node.tagName === "WEBVIEW" && typeof node.closest === "function" && !!node.closest('[data-sandbox-page-parking="true"]'); }
  /* Radix 锚定弹层里的「dialog」不是模态遮挡：宿主「选择模型」面板＝Popover 内容（默认 role="dialog"），
   * 开着时命中 covers 清单 → covered → suspend 把画布藏掉＝主题肉眼消失（2026-12-24 真机 CDP 实证：
   * composer-model-panel 开着时 canvas visibility:hidden）。壳（PopperContent wrapper，关闭即卸载）内
   * 元素一律跳过；真对话框直挂 body、不在壳里，照常算遮挡。 */
  function anchoredCover(node) { return typeof node.closest === "function" && !!node.closest('[data-radix-popper-content-wrapper]'); }
  /* 祖先（含自身）的 inert／aria-hidden 命中里只要有一个不在豁免之列就算隐藏；被豁免的命中之外
   * 可能还有更远的命中（closest 只给最近一个），逐层往上判。 */
  function hiddenForScene(node) {
   var hit = node && typeof node.closest === "function" ? node.closest('[inert],[aria-hidden="true"]') : null;
   while (hit) {
    if (hit.hasAttribute("inert") || !(anchoredPopup && hit.getAttribute("data-aria-hidden") === "true")) return true;
    var up = hit.parentElement;
    hit = up && typeof up.closest === "function" ? up.closest('[inert],[aria-hidden="true"]') : null;
   }
   return false;
  }
  var covered = false;
  for (var i = 0; i < covers.length; i++) { if (parked(covers[i]) || anchoredCover(covers[i]) || !visible(covers[i])) continue; covered = true; break; }
  return { verified: true, mobile: false, covered: covered, modal: covered, viewKind: "workspace", external: zuThemeExternalState(doc, win),
   appearance: doc.documentElement.classList.contains("dark") ? "dark" : "light",
   reduceMotion: false,   /* 全局规则（站长 2026-12-18 裁定）：所有动画忽略系统「减少动态效果」 */ busy: busy !== false,
   capabilities: ["dom", "canvas2d"].concat(typeof win.AudioContext === "function" ? ["audio"] : []), channels: ["foreground", "interaction"] };
 } catch (error) { return { verified: false }; }
}
