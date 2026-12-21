  /* ---------- v578 项目行「运行中」转圈 ----------
   * 收起的项目行（fiber props.isOpen === false）且项目内任一会话实时 phase ∈ { running, prewarming }
   * 时，在行内名称 span 之前注入一枚旋转圈——用户规格（2026-12-03）：仅收起显示、位置在名称 span
   * 之前（图标槽之后）。展开时不叠加：宿主已在运行中的会话行行首转圈，项目级圈与 unread 点同语义，
   * 只补「收起后看不见会话行」的场景。状态源与宿主会话行转圈完全同源：行节点沿 React fiber 上溯
   * （≤48 层，同 05-project-open-folder；真机 4.0.0 实测约 35 层）取 memoizedProps.tasks，读宿主
   * controller 帧流烙在任务对象上的实时活动 sidecar __zcodeSessionActivity.phase（跨窗口全局：
   * 别的窗口在跑的会话同样带 phase）。不读本地 DB——用量是请求完成才入库，表达不了「生成中」；
   * 也不自建跨窗口聚合——行与工作区的归属匹配有歧义。收起行的 phase 变化不产生任何 DOM 变更
   * （React 输出等价、无 mutation 记录），纯 DOM 镜像抓不到「开始跑与跑完」，周期对账拍不可省。
   * 判定 fail-closed：fiber 键缺席、tasks 非数组、project 与 isOpen 形态不符、名称锚找不到，该行
   * 一律不注入；宿主改版退化成功能消失，不报错。hasBackgroundWork 不点亮（与宿主会话行转圈同口径，
   * 后台工作另有 v512 任务侧栏标识管辖）。
   * 对账：启动首拍 + setTimeout 自续约 1500ms（结算即清句柄并 unref，隐藏窗口只续约不干活，切回
   * 可见后最迟一个周期内自然对齐；不登记 onVisibilityResume——补拍登记表是四个模块级单槽的防惊群
   * 预算，同 v512 取舍）。1500ms 避开任务侧栏标识的 1200ms 与心跳慢档 1000ms（用例按毫秒值认领
   * 定时器）。本分片顶层零副作用（与 05-task-background-running 同纪律）：由 spawnInstance 末尾
   * 幂等启动，切片沙箱求值到本段不产生定时器与 DOM。移动远控模式无宿主项目侧栏，启动即退。
   * 显示开关（用户规格 2026-12-03：与项目行转圈一起在 ⚙ 通用各给一枚，缺省开、仅显式 "0" 关）：
   * projRunSpin 关→对账按不可亮走既有孤儿清理摘除存量圈（不特判返回，同 v523 taskBgBadge 纪律）；
   * sessRunSpin 关→样式表追加行首转圈抑制规则（宿主原生行为改不了，只做视觉抑制；覆盖项目侧栏
   * 会话行 li[data-testid^="task-item-"] 与工作区任务侧栏行 li[data-task-item-key] 两面，行首结构
   * LI>DIV>.animate-spin，真机 4.1.2 取证；.zu-tbr 徽标与状态点无该类、不受波及）。样式表按
   * 「代际 + 会话行开关」签名重建，翻转下一拍（≤1500ms）生效。
   * inject-main、快照协议、Python 零改动。 */
  var ZU_PRUN_ATTR = "data-zusage-proj-run";
  var ZU_PRUN_GEN_ATTR = "data-zusage-proj-run-gen";
  var ZU_PRUN_ROW_SEL = '[data-testid="virtual-project-row"]';
  var ZU_PRUN_TOGGLE_SEL = '[data-testid="virtual-project-toggle"]';
  var ZU_PRUN_NAME_SEL = ".truncate.text-ui-base";
  var ZU_PRUN_INTERVAL_MS = 1500;
  var ZU_PRUN_MAX_HOPS = 48;
  /* 12px 宿主同款「运行中」开口弧线（lucide loader-circle，前景弱色与项目名 text-foreground-subtle
   * 同族）。v578 的 1.5px border 圆弧环被用户实报「没有转动的动画」（2026-12-08）：活体
   * 探针实证 transform 确实在动（键帧注册、playState running、宿主动画能力正常），但 12px 面积＋
   * 单缺口细边环的旋转肉眼不可辨——按用户给的宿主参考件改版，与宿主会话行转圈完全同款；旋转动画
   * 直接引用宿主自家 @keyframes spin（参考件 animate-spin 的动画源，真机 CSSOM 实证注册且活跃），
   * 与宿主改动同进退。颜色走设计 Token（.zu-proj-run 登记 ZU_UI_ROOTS）喂 currentColor，Token
   * 样式表缺席时回退宿主变量再回退继承；svg 显式 display:block 定宽高（v688 教训：宿主页面 svg
   * reset 不可依赖）。按全局规则（站长 2026-12-18 裁定）不设减少动效守卫：宿主 animate-spin 亦无守卫，守卫会
   * 复现「圈停宿主转」的异貌。 */
  var ZU_PRUN_STYLE =
    ".zu-proj-run{display:inline-block;flex:none;width:12px;height:12px;pointer-events:none;" +
    "color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));" +
    "animation:spin 1s linear infinite}" +
    ".zu-proj-run>svg{display:block;width:100%;height:100%}";
  var zuProjRunTimer = 0, zuProjRunStyleEl = null;
  var zuProjRunStyleSess = -1;   // 样式表当前内容对应的会话行开关签名（-1=未建）
  var zuProjRunOwner = (typeof WeakMap === "function") ? new WeakMap() : null;   // 行 → 标识
  /* 显示开关（state 未定义/缺省/非 0 一律按开启处理，切片沙箱与旧代 state 安全） */
  function zuProjRunOn() {
    try { return !(typeof state === "object" && state && state.projRunSpin === 0); } catch (e) { return true; }
  }
  function zuProjRunSessOn() {
    try { return !(typeof state === "object" && state && state.sessRunSpin === 0); } catch (e) { return true; }
  }
  /* 会话行首转圈抑制规则（sessRunSpin=0 时追加进样式表）：行首结构 LI>DIV(relative 容器)>.animate-spin，
   * 直系三层收紧作用域；.zu-tbr 徽标与错误/未读状态点无 animate-spin 类，不受波及 */
  var ZU_PRUN_SESS_OFF_RULE =
    'li[data-testid^="task-item-"]>div>.animate-spin' +
    ",li[data-task-item-key]>div>.animate-spin{display:none!important}";
  function zuProjRunFails() {
    FATAL.projRunErr = (FATAL.projRunErr || 0) + 1;
  }
  function zuProjRunFiberOf(el) {
    try {
      var ks = Object.keys(el);
      for (var i = 0; i < ks.length; i++) {
        if (ks[i].indexOf("__reactFiber$") === 0) return el[ks[i]];
      }
    } catch (e) { }
    return null;
  }
  /* 行元素 → fiber 上溯取项目节点 props：tasks + project + isOpen 三者齐才认（防抓到别的祖先层
   * 恰好带数组的 props）。取不到返回 null，该行不注入。 */
  function zuProjRunPropsOf(row) {
    try {
      var f = zuProjRunFiberOf(row);
      for (var i = 0; f && i < ZU_PRUN_MAX_HOPS; i++, f = f.return) {
        var p = f.memoizedProps;
        if (p && typeof p === "object" && Array.isArray(p.tasks) &&
            p.project && typeof p.project === "object" && !Array.isArray(p.project) &&
            typeof p.isOpen === "boolean") return p;
      }
    } catch (e) { }
    return null;
  }
  function zuProjRunRunningCount(props) {
    var tasks = props.tasks, n = 0;
    for (var i = 0; i < tasks.length; i++) {
      var a = tasks[i] && tasks[i].__zcodeSessionActivity;
      if (a && (a.phase === "running" || a.phase === "prewarming")) n++;
    }
    return n;
  }
  /* 行 → 名称容器（items-baseline span，注入点 = 它之前、图标槽之后）。结构对不上返回 null。
   * 名称 span 取 toggle 按钮内首个弱色文本；展开时行子树里的会话行标题虽也带同款类，但展开态本就
   * 不注入，且按钮子树在文档序上先于会话列表。 */
  function zuProjRunAnchorOf(row) {
    try {
      var btn = row.querySelector(ZU_PRUN_TOGGLE_SEL);
      var name = btn ? btn.querySelector(ZU_PRUN_NAME_SEL) : null;
      var wrap = name ? name.parentElement : null;
      return (wrap && wrap.parentNode === btn) ? wrap : null;
    } catch (e) { return null; }
  }
  function zuProjRunTitle(count) {
    return L(count + " 个会话运行中", count + (count === 1 ? " session running" : " sessions running"));
  }
  function zuProjRunBuild() {
    var el = document.createElement("span");
    el.className = "zu-proj-run";
    el.setAttribute(ZU_PRUN_ATTR, "1");
    el.setAttribute("role", "img");
    el.setAttribute(ZU_PRUN_GEN_ATTR, String(MY_GEN));   // 代际归属：晚到的旧代 dispose 不摘本代的圈
    /* 宿主会话行转圈同款 loader-circle 弧线：固定工厂产物、无用户输入（05-market-nav innerHTML
     * 同款）；typeof 守卫＝切片沙箱/旧代安全（pet-center 先例），缺席退化为空壳圈（对账照常） */
    if (typeof zuIcon === "function") el.innerHTML = zuIcon("loaderCircle", 12);
    return el;
  }
  /* 对账一拍：每行至多一枚、位置紧贴名称容器之前；孤儿（不属于任何在册行的圈）摘除。
   * 行重挂载后 WeakMap 旧值随旧行脱离文档，新行按「无圈」走重建；被 React 挪位的圈按位置对账归位。 */
  function zuProjRunSync() {
    if (stale()) return;
    try {
      zuProjRunEnsureStyle();   // 会话行开关翻转即换样式表内容（签名不符才重建，每拍一次查询）
      var rows = document.querySelectorAll(ZU_PRUN_ROW_SEL), live = new Set(), i, row, mark;
      for (i = 0; i < rows.length; i++) {
        row = rows[i];
        mark = zuProjRunOwner ? zuProjRunOwner.get(row) : null;
        if (mark && mark.parentNode === null) mark = null;   // 归属记录失效：圈已被摘（dispose 竞态等）
        var props = zuProjRunPropsOf(row);
        var count = (props && props.isOpen === false && zuProjRunOn()) ? zuProjRunRunningCount(props) : 0;
        var anchor = count > 0 ? zuProjRunAnchorOf(row) : null;
        if (!(count > 0 && anchor)) {
          if (zuProjRunOwner) zuProjRunOwner.delete(row);
          continue;   // 归属它的圈（若在）交给下方孤儿清理摘除
        }
        if (!mark) {
          mark = zuProjRunBuild();
          if (zuProjRunOwner) zuProjRunOwner.set(row, mark);
        }
        if (mark.parentNode !== anchor.parentNode || mark.nextElementSibling !== anchor) {
          anchor.parentNode.insertBefore(mark, anchor);
        }
        var t = zuProjRunTitle(count);
        if (mark.getAttribute("title") !== t) {
          mark.setAttribute("title", t);
          mark.setAttribute("aria-label", t);
        }
        live.add(mark);
      }
      /* 孤儿：不属于任何在册行的圈（行重挂载、被挪走、上一代残留）；集合是快照 */
      var marks = document.querySelectorAll("[" + ZU_PRUN_ATTR + "]");
      for (i = 0; i < marks.length; i++) if (!live.has(marks[i])) marks[i].remove();
    } catch (e) { zuProjRunFails(); }
  }
  /* 自续约对账拍：结算即清句柄；stale（换代）则链到此为止；隐藏窗口只续约不干活（规则 21 同款门控）。
   * unref 让测试进程与非浏览器宿主不被这条链挂住。 */
  function zuProjRunTick() {
    zuProjRunTimer = 0;
    if (stale()) return;
    if (!zuDocHidden()) zuProjRunSync();
    zuProjRunArm();
  }
  function zuProjRunArm() {
    if (zuProjRunTimer || typeof setTimeout !== "function") return;
    zuProjRunTimer = setTimeout(zuProjRunTick, ZU_PRUN_INTERVAL_MS);
    if (zuProjRunTimer && typeof zuProjRunTimer.unref === "function") zuProjRunTimer.unref();
  }
  function zuProjRunStop() {
    if (zuProjRunTimer) { try { clearTimeout(zuProjRunTimer); } catch (e) { } }
    zuProjRunTimer = 0;
  }
  /* 样式表按「代际 + 会话行开关」双签名归属（与 Token 样式表「每 document 每代一份」同纪律）：
   * 节点上记 MY_GEN，内容随 sessRunSpin 翻转重建；dispose 只摘本代的——热重载时旧代清理若晚于
   * 新代启动，不会摘掉新代正在用的一份。Token 缺席期回退宿主变量，基础段每代内容相同。 */
  function zuProjRunEnsureStyle() {
    var sessOff = zuProjRunSessOn() ? 0 : 1;
    var st = document.querySelector("style.zu-proj-run-style");
    if (st && (st.getAttribute(ZU_PRUN_GEN_ATTR) !== String(MY_GEN) || zuProjRunStyleSess !== sessOff)) {
      st.remove(); st = null;
    }
    if (!st) {
      st = document.createElement("style");
      st.className = "zu-proj-run-style";
      st.setAttribute(ZU_PRUN_GEN_ATTR, String(MY_GEN));
      st.textContent = ZU_PRUN_STYLE + (sessOff ? ZU_PRUN_SESS_OFF_RULE : "");
      (document.head || document.documentElement).appendChild(st);
      zuProjRunStyleSess = sessOff;
    }
    zuProjRunStyleEl = st;
  }
  function zuProjRunDispose() {
    zuProjRunStop();
    try {
      var ms = document.querySelectorAll("[" + ZU_PRUN_ATTR + "]"), i;
      for (i = 0; i < ms.length; i++) {   // 只摘本代的圈（节点上同样记着代际）
        if (ms[i].getAttribute(ZU_PRUN_GEN_ATTR) === String(MY_GEN)) ms[i].remove();
      }
    } catch (e) { }
    try {
      /* zuProjRunEnsureStyle 只认本代创建的节点，zuProjRunStyleEl 因此只指向本代的样式表，摘除无需再校验代际 */
      if (zuProjRunStyleEl && zuProjRunStyleEl.parentNode) zuProjRunStyleEl.parentNode.removeChild(zuProjRunStyleEl);
    } catch (e) { }
    zuProjRunStyleEl = null;
  }
  /* 启动（spawnInstance 末尾调用，每个实例创建一次，全部步骤幂等） */
  function zuProjRunBoot() {
    if (mobileMode) return;   // 远控页面没有宿主项目侧栏
    try { zuProjRunEnsureStyle(); } catch (e) { zuProjRunFails(); }
    zuProjRunSync();   // 首拍：热重载重注入后立即补一次
    zuProjRunArm();
  }
