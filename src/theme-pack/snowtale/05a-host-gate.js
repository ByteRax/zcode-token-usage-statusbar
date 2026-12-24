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
  /* Radix 锚定弹层（宿主「选择模型」面板＝Popover modal:true）开着时会经 aria-hidden 包的 hideOthers
   * 把工作区祖先整棵标 aria-hidden="true"。工作区此刻仍是可见真视图，不能据此判「视图没了」走拆机
   * （2026-12-24 真机：选模型时雪景整片消失，关弹层后积雪/伙伴从零重播）。弹层壳（PopperContent
   * wrapper，关闭即卸载）在场＝这个标记来自锚定弹层，放行为正常视图；壳不在场维持原保护。真正的
   * 全屏遮挡（设置页/对话框）仍由下面 covers 清单按 covered 挂起，不受此豁免影响。 */
  var anchoredPopup = doc.querySelectorAll('[data-radix-popper-content-wrapper]').length > 0;
  if (roots[0].closest('[inert],[aria-hidden="true"]') && !anchoredPopup) return { verified: false };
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
  var covered = false;
  for (var i = 0; i < covers.length; i++) { if (parked(covers[i]) || anchoredCover(covers[i]) || !visible(covers[i])) continue; covered = true; break; }
  return { verified: true, mobile: false, covered: covered, modal: covered, viewKind: "workspace", external: zuThemeExternalState(doc, win),
   appearance: doc.documentElement.classList.contains("dark") ? "dark" : "light",
   reduceMotion: false,   /* 全局规则（站长 2026-12-18 裁定）：所有动画忽略系统「减少动态效果」 */ busy: busy !== false,
   capabilities: ["dom", "canvas2d"].concat(typeof win.AudioContext === "function" ? ["audio"] : []), channels: ["foreground", "interaction"] };
 } catch (error) { return { verified: false }; }
}
