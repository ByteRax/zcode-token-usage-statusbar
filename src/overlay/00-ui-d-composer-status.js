/* src/overlay/00-ui-d-composer-status.js —— issue 903：状态条并入 ZCode 原生 Composer 工具栏的纯函数层。
 * 只放无副作用的函数声明（顶层不许有语句；函数声明提升跨分片可见）：设置值归一、隐藏壳判定、
 * 锚点发现、可用宽度计算、分界线显隐判定。实例侧挂载/对账/清理在 12-instance-mount-and-boot.js
 * （csMount* 一族）；CSS 在 06 分片条内样式表（.zu-cs / [data-raxbox-composer-*] 规则组）。
 *
 * 锚点只用 ZCode 源码里稳定的结构标记（packages/ui/src/prompt-editor/ChatPromptEditor.tsx、
 * packages/ui/src/chat-input-toolbar/contextUsage.tsx）：
 *   [data-composer-trailing-actions] 工具栏右侧区（ml-auto flex shrink-0，永不收缩）
 *   [data-testid="chat-context-usage-trigger"] 原生上下文用量环（可能不渲染）
 *   [data-testid="chat-model-select-trigger"] 模型选择器（会话切换会被 React 重建）
 * 不依赖 Tailwind 类名；只用 mini-dom 与浏览器共有的选择器子集（标签/类/属性/逗号列表）。
 * 审计全文：docs/issue-903-audit.md。 */

/* 布局模式：auto=有原生工具栏锚点就并入、找不到退回输入卡独立行；native=同 auto（语义上「强制尝试」，
 * 锚点缺失同样退回，不做悬浮定位）；standalone=旧行为（条自占输入卡一行）；off=隐藏状态条
 * （精简档的 chip 不受影响）。 */
function zuCsLayoutNormalize(v) { return v === "native" || v === "standalone" || v === "off" ? v : "auto"; }
/* 分界线：auto=并入且插件组可见时显示；show=常显；hide=隐藏；wide=仅完整展开档（未收缩未折叠）显示。 */
function zuCsDividerNormalize(v) { return v === "show" || v === "hide" || v === "wide" ? v : "auto"; }
/* 药丸显示：auto=空间不足自动降档折叠；full=恒图文完整面；icon=恒仅图标。 */
function zuCsPillModeNormalize(v) { return v === "full" || v === "icon" ? v : "auto"; }

/* 节点或其祖先是否处在宿主的隐藏/失活壳里：设置页打开时的底层工作区带 inert + aria-hidden、
 * useComposerToolbarFit 的离屏探针同样 inert + aria-hidden（探针只在其 update() 同步栈内存活，
 * 此判定是双保险）、未激活的 Tab 带 data-state=inactive。 */
function zuCsHidden(el) {
  try { return !!(el && el.closest && el.closest('[inert],[aria-hidden="true"],[data-state="inactive"],.hidden,.invisible')); } catch (e) { return true; }
}

/* 在 root 内取第一个「不在隐藏/探针壳里」的匹配节点（探针是工具栏的深拷贝，会带着同样的 testid）。 */
function zuCsPick(root, sel) {
  try {
    var list = root.querySelectorAll(sel);
    for (var i = 0; i < list.length; i++) if (!zuCsHidden(list[i])) return list[i];
  } catch (e) { }
  return null;
}

/* 在 Composer 根内找原生「状态胶囊行」（2026-12-13 用户提供真实 DOM 定案）：宿主把 todo/git
 * 等系统胶囊渲染在 [data-testid="composer-status-row"]（flex justify-center gap-2，empty:hidden——
 * 空时隐藏、有子节点即显，常驻 DOM）。插件胶囊行并入它即与系统胶囊肩并肩，row 是可收缩的
 * 正常 flex 容器（min-w-0 max-w-full），插件组 min-width:0 自然让位（自动避让），无需自测宽帽。
 * v915：ZCode 4.2.4 起行装在折叠容器里（h-0 overflow-y-clip，仅有未 inert 的原生胶囊才 h-12）——
 * 无原生胶囊的会话里行仍在 DOM、只是被容器裁掉；仍按行并入（不走自建行：原生胶囊时有时无，走自建行
 * 会在胶囊消失时又塌回去），容器高度由 06 分片的 v915 规则随「可见的插件行态盒」撑开。
 * 注意搜索根必须是 [data-testid="v4-composer"] 整根：行在 chat-composer-region（输入 surface
 * 的兄弟区），从 cardCache（surface）里 query 永远查不到（2026-12-13 真机实证）。
 * 插入点=行首子节点之前（插件簇在左、分界线隔开原生簇）。找不到返回 null。 */
function zuCsFindRowAnchor(root) {
  try {
    if (!root || !root.querySelector || zuCsHidden(root)) return null;
    var row = zuCsPick(root, '[data-testid="composer-status-row"]');
    if (!row) return null;
    return { trailing: null, parent: row, before: row.firstElementChild };
  } catch (e) { return null; }
}

/* v805 自建同位胶囊行的槽位锚：宿主只在「有系统胶囊（目标/git diff/活动）且无连接错误横幅、
 * 会话初始化未失败」时才渲染 composer-status-row（2026-12-16 asar 实证渲染条件
 * `e && !$r && init!=="failed"`——干净会话整行缺席，12-13「行常驻 DOM」结论只覆盖有胶囊会话）。
 * 行缺席时插件在输入 surface 之前自建同槽位胶囊行（观感同原生并入），surface 用宿主语义类名
 * .chat-composer-input-surface（非 Tailwind 工具类，asar 稳定标记）。root 隐藏/缺 surface 返回
 * null（调用方维持悬浮兜底，不建行）。 */
function zuCsFindRowSlot(root) {
  try {
    if (!root || !root.querySelector || zuCsHidden(root)) return null;
    return zuCsPick(root, ".chat-composer-input-surface");
  } catch (e) { return null; }
}

/* 工具行并入（csLayout=native 可选档）的锚点：返回 {trailing, parent, before}，找不到返回 null
 * （调用方退回独立形态，不抛错）。容器固定插成 [data-composer-trailing-actions] 的直接子节点、
 * 位于原生簇（上下文环/模型选择器升层后的顶层包裹）之前。真实 DOM 在环外有多层包裹 span
 * （2026-12-13 真机 chain 取证实测，插进包裹层内部会让宽帽 root 选错、极窄隐藏后无法恢复），
 * 所以从命中节点沿祖先升到 trailing 的直接子层再插，不猜具体层数。
 * 回退：环与模型都缺（未渲染/异形布局）→ trailing 首子节点之前。 */
function zuCsFindAnchor(card) {
  try {
    if (!card || !card.querySelector || zuCsHidden(card)) return null;
    var trailing = zuCsPick(card, "[data-composer-trailing-actions]");
    if (!trailing) return null;
    var ref = zuCsPick(trailing, '[data-testid="chat-context-usage-trigger"]') ||
      zuCsPick(trailing, '[data-testid="chat-model-select-trigger"]');
    if (ref) {
      while (ref.parentElement && ref.parentElement !== trailing) ref = ref.parentElement;   // 升到 trailing 直接子层
    } else {
      ref = trailing.firstElementChild;   // 异形布局兜底：trailing 最前
    }
    if (!ref) return null;
    return { trailing: trailing, parent: trailing, before: ref };
  } catch (e) { return null; }
}

/* 插件容器可占用的最大宽度（自测宽帽——trailing 是 shrink-0，纯 flex 不会先压插件；
 * 宿主 fit 只折原生控件，必须由插件自己让位）。纯函数，参数全是已量得的像素数：
 * room = 工具栏总宽 − 前导区原生内容宽 − 右侧区其它子项宽 − 列间距 − 安全余量；负数夹到 0。 */
function zuCsRoom(m) {
  var room = (m.rootW || 0) - (m.leadContentW || 0) - ((m.trailW || 0) - (m.boxW || 0)) -
    (m.gap == null ? 12 : m.gap) - (m.safe == null ? 8 : m.safe);
  return room > 0 ? Math.floor(room) : 0;
}

/* Quota Monitor 1.1 R2 两层布局协调：额度组在各挂载形态下的组内预算（纯函数，像素数由调用方量得）。
 * total＝容器内容宽；others＝额度格之外全部可见项的宽（原生行：宿主可见胶囊＋插件其它格 / 分隔线 / ··· / ⚙；
 * 独立药丸 / 卡内条：其它格、分隔符、已有的 ···）；gap＝容器真实列间距（不再按「每格固定减 1」估）；
 * box＝额度格自身盒模型；safe＝安全余量。额度格插在这些项之间，间隔数＝其它可见项的个数。
 * reserve：moreShown=false 且连最紧凑档（仅 +N，宽 minNeed）都放不下时，整行必然进入折叠态、··· 按钮会首次出现——
 * 预留它的真实宽度 moreW＋一个间距，本拍选出的档位才不会在按钮出现后立刻溢出一档。
 * 总宽非有限或 ≤0 返回 null：量不到有效尺寸就是未知，未知宽度不等于无限（调用方延迟到有效尺寸再选级）。 */
function zuQuotaGroupRoom(m) {
  if (!m || !isFinite(m.total) || m.total <= 0) return null;
  var others = m.others || [], gap = isFinite(m.gap) && m.gap > 0 ? m.gap : 0, sum = 0, n = 0;
  for (var i = 0; i < others.length; i++) if (others[i] > 0) { sum += others[i]; n++; }
  var box = isFinite(m.box) && m.box > 0 ? m.box : 0, safe = isFinite(m.safe) ? m.safe : 4;
  var avail = m.total - sum - gap * n - box - safe;
  var minNeed = isFinite(m.minNeed) ? m.minNeed : 0, moreW = isFinite(m.moreW) ? m.moreW : 0;
  if (!m.moreShown && moreW > 0 && avail < minNeed) avail -= (moreW + gap);
  return avail > 0 ? Math.floor(avail) : 0;
}

/* 分界线是否显示：groupShown=并入态且插件组当前可见（未被极窄隐藏）；wideFull=条处于完整展开档
 * （shrink===0 且无折叠项）。 */
function zuCsDividerVisible(mode, groupShown, wideFull) {
  var m = zuCsDividerNormalize(mode);
  if (m === "hide") return false;
  if (m === "show") return groupShown;
  if (m === "wide") return !!(groupShown && wideFull);
  return !!groupShown;
}

/* v779 胶囊分界侧别纯函数（供 VM 测试与渲染端共用）：-1=排系统胶囊左侧、1=右侧。
 * nativeAfter="__start__" 全右、"__end__" 全左（现状缺省）；锚键缺席回左。 */
function zuCsSideOf(key, nativeAfter, order) {
  if (nativeAfter === "__start__") return 1;
  if (nativeAfter === "__end__") return -1;
  var ki = order.indexOf(key), ni = order.indexOf(nativeAfter);
  if (ki < 0 || ni < 0) return -1;
  return ki <= ni ? -1 : 1;
}
