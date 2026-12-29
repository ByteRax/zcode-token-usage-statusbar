    /* ---------- v80 in-card 挂载：条挂输入卡片内部、group/toolbar 工具行之后自占一行 ----------
     * 宿主 ChatPromptEditor 的工具行是卡片（flex-col gap-3）的最后一个子块；条作为其兄弟
     * 节点插在后面，卡片纯自适应高度自然长高（12px 间距 + 条高），与对话框融为一体。
     * 工具行 Tailwind 类名含 : / [ ] 特殊字符，querySelector 转义易碎 → 按直接子节点
     * className 子串匹配（同 zuDetAnchor 套路）。找不到工具行 = below-card 兜底形态。 */
    function toolbarRowOf(card) {
      try {
        var kids = card.children;
        for (var i = kids.length - 1; i >= 0; i--) {
          if (String(kids[i].className || "").indexOf("group/toolbar") >= 0) return kids[i];
        }
      } catch (e) { }
      return null;
    }
    /* v408（issue #408）：问询/权限确认面板（宿主 elicitation 弹层）没有 group/toolbar
     * 工具行，默认主题此前 mountInCard 失败 → below-card 兜底胶囊，用户实报「默认样式
     * 下问询时底部变成药丸浮层」。面板卡带 data-elicitation-dialog-card 时改挂面板内容列
     * 末行（data-elicitation-dialog-footer 之后），沿用 .zu-in 的扁平外观，不再走悬浮兜底。
     * 找不到 footer 时退化为整卡末尾；普通卡片（无该标记）仍返回 null，行为不变。 */
    function panelRowOf(card) {
      try {
        if (!card || !card.hasAttribute || !card.hasAttribute("data-elicitation-dialog-card")) return null;
        var footer = card.querySelector("[data-elicitation-dialog-footer]");
        if (footer && footer.parentElement && card.contains(footer.parentElement)) return footer.parentElement;
        return card;
      } catch (e) { return null; }
    }
    function mountInCard() {
      var row = cardCache ? toolbarRowOf(cardCache) : null;
      var host = row ? cardCache : (cardCache ? panelRowOf(cardCache) : null);
      if (!host) return false;
      try {
        if (bar.parentElement !== host) {
          var ref = row ? row.nextSibling : null;
          if (ref && ref.parentElement === host) host.insertBefore(bar, ref);
          else host.appendChild(bar);
        }
        cardHost = host;
        if (!bar.classList.contains("zu-in")) {
          bar.classList.add("zu-in");
          /* .zu-in 管不住内联声明：摘掉兜底形态写入的悬浮样式与锁宽；v779：并入形态类一并摘
           * （csMount 失败回退 in-card 时 width:max-content 等规则不能带进卡片行） */
          bar.classList.remove("zu-cs", "zu-cs-icon", "zu-caps");
          bar.style.position = ""; bar.style.zIndex = "";
          /* v784：只清行态 contents 残留并同步哨兵（原无条件清 display 会把 compact 隐藏态的
           * 「none」清掉且哨兵不动＝后续隐藏写点跳过，mobile-context 实测）——对齐 main 语义 */
          if (bar.style.display === "contents") { bar.style.display = ""; curDisplay = "flex"; }
          bar.style.left = ""; bar.style.top = ""; bar.style.minWidth = ""; bar.style.maxWidth = "";
          lastPos = [-1, -1];
        }
        return true;
      } catch (e) { return false; }
    }
    function mountBelowCard() {   // 兜底还原：无工具行（宿主改版/异形布局）时回到旧悬浮形态
      cardHost = null;
      if (!bar.classList.contains("zu-in") && bar.parentElement === document.body) return;
      bar.classList.remove("zu-in");
      bar.classList.remove("zu-cs", "zu-cs-icon", "zu-caps");   // v779：离开并入形态必须摘类（width:max-content 等规则不能带进悬浮形态）
      /* v784：只清行态 contents 残留并同步哨兵——原实现无条件清 display，compact 隐藏态经
       * legacy 链进来会把「none」清成「」且 curDisplay 哨兵不动，之后 applyBarTheme 的隐藏写点
       * 判「已是 none」跳过＝精简档条永隐失败（mobile-context 实测 ''!=='none'） */
      if (bar.style.display === "contents") { bar.style.display = ""; curDisplay = "flex"; }
      bar.style.position = "fixed"; bar.style.zIndex = "50";
      document.body.appendChild(bar);
      lastPos = [-1, -1];
    }

    /* ---------- v779（issue 903）并入 Composer 原生工具栏（cs 一族）----------
     * 条整只迁入 trailing 区 plugRow 的正常 flex 流：csBox（容器）> csGroup（pill 组）> bar＋分界线。
     * trailing 是 shrink-0、宿主 fit 只折原生控件（docs/issue-903-audit.md §9.1），让位靠自测宽帽：
     * csSyncWidth 量 room 写 csBox.style.maxWidth，条内既有窄宽三档/折叠机制对被帽宽度自动降档
     * （先降档→折低优先→「···」→横滚渐隐）；room 低于最小足迹整组 data-zu-off 隐藏。
     * 幂等：容器随实例只建一次；React 整子树重挂/换卡后由 track 的 csTrackReconcile 按引用补挂。 */
    var csBox = null, csGroup = null, csDivider = null;
    var csRow = null, csMode = false, csFailAt = 0, csLastRoot = null, csRowOkAt = 0, csTryAt = 0;   // csLastRoot=行锚根续命；csRowOkAt=行挂载成功时刻（回退宽限）；csTryAt=锚缺失冷却起点（v781）
    var csSynth = null;   // v805 自建同位胶囊行（宿主行缺席时在输入 surface 之前建的插件自有行，升格原生行即撤）
    var csDivEls = {}, csFoldAt = 0, csMergePrevL = null, csFoldPending = false;   // ✂ 分界线元素表（锚键→span）、行级折叠节流、合并左半边旧搭档、限频欠账（R2）
    var ZU_CS_MIN_W = 96;   // ···＋⚙＋内距＋间隙的最小可用足迹：低于此并入无意义，整组隐藏（极窄档）
    var ZU_CS_MORE_W = 48;   // Quota Monitor 1.1 R2：只放得下 ···（26＋计数＋内距）时整组折进 ···、⚙ 暂隐——额度等入口仍可达；再窄改挂原生行
    var csStarved = false, csStarvedAt = 0;   // R2：工具行余量连 ··· 都放不下（饿死）期间改挂原生行（见 csSyncWidth 工具行分支尾）；恢复线带迟滞（≥ZU_CS_MIN_W 才回工具行）
    /* Quota Monitor 1.1 R2（真实 Electron 4.2.1 复核后补）：饿死之后至少这么久之内不判挂回。饿死后的头几拍，宿主的按钮还停在「刚被本盒
       挤过」的收拢态（收放是脚本驱动的，跨帧才回宽），这时量的余量偏大——按它挂回，宿主的模型选择就留在被收窄的状态（480px 实录：额度关着
       264.7px、开着 222.7px）。按「盒不在」回稳后再量，才是挂回之后真实的余量。 */
    var CS_STARVE_SETTLE_MS = 400;
    /* Quota Monitor 1.1 R2（真实 Electron 4.2.1 复核后补）：工具行余量的取数状态（见 csRoomProbe）——csRoomMemo＝上一次采信的
       宿主占位与工具栏根宽；csRoomSettle＝还要让宿主单独回稳的帧数；csRoomRounds＝连着让了几轮；csBoxOofKeep＝本盒离场前的内联样式 */
    var csRoomMemo = null, csRoomSettle = 0, csRoomRounds = 0, csBoxOofKeep = null;
    var CS_ROOM_SETTLE_FRAMES = 2, CS_ROOM_FP_TOL = 24;
    function csWanted() {   // 布局开关：仅药丸样式档（2026-12-14 用户定案：输入框药丸布局属于药丸形态；手机端无桌面工具栏）
      return state.theme === "pill" && (state.csLayout === "auto" || state.csLayout === "native") &&
        !(typeof mobileMode !== "undefined" && mobileMode);
    }
    function csEnsureBox() {   // 容器三件套随实例只建一次（引用判在，重复初始化不重复创建）
      if (csBox && csBox.isConnected) return true;
      if (!csBox) {
        try {
          csBox = document.createElement("div");
          csBox.setAttribute("data-raxbox-composer-status", "true");
          csGroup = document.createElement("div");
          csGroup.setAttribute("data-raxbox-pill-group", "true");
          csDivider = document.createElement("span");
          csDivider.setAttribute("data-raxbox-composer-divider", "true");
          csDivider.setAttribute("aria-hidden", "true");
          csBox.appendChild(csGroup);
          csBox.appendChild(csDivider);
        } catch (e) { csBox = csGroup = csDivider = null; return false; }
      }
      return true;
    }
    function csSyncDivider() {   // 分界线按设置与组状态切换（组隐藏=插件簇不可见，一并收起）
      if (!csDivider) return;
      var shown = zuCsDividerVisible(state.csDivider, csMode && curDisplay === "flex",
        shrink === 0 && !foldedKeys);
      var want = shown ? "1" : "0";
      if (csDivider.getAttribute("data-zu-on") !== want) csDivider.setAttribute("data-zu-on", want);
    }
    /* v779 行内自愈观察器：宿主 React 换代时会整只摘掉胶囊行节点（我们的容器随之离场），条跌进
     * 「独立行回退→并回」翻转=hover 闪烁。观察行的父容器（layout 包装层，跨行代际稳定），变异微任务里
     * 重新发现新行并同步插回——React commit 后、绘制前完成，零闪帧。行/根整体离场（视图切换）时不动，
     * 交给 csTrackReconcile 的宽限回退 */
    var csRowMo = null;
    function csRowMoArm() {
      if (csRowMo) { try { csRowMo.disconnect(); } catch (eMoD) { } csRowMo = null; }
      var host = csRow && csRow.parentElement ? csRow.parentElement : null;
      if (!host || !csBox) return;
      try {
        csRowMo = new MutationObserver(function () {
          if (!csMode) return;
          var rootNow = (csLastRoot && csLastRoot.isConnected) ? csLastRoot : null;
          if (!rootNow) return;
          var rowNow = rootNow.querySelector('[data-testid="composer-status-row"]');
          if (rowNow && zuCsHidden(rowNow)) rowNow = null;   // v781：失活壳里的先序行副本不过挂载口径（zuCsPick 同款过滤）
          if (rowNow && rowNow !== csRow) { csRow = rowNow; csSynthRemove(); csRowMoArm(); }   // 行节点换代：重指并重挂观察器；v805 自建行升格原生行即撤
          if (!csRow || !csRow.isConnected) return;
          if (csBox.parentElement !== csRow) {
            if (bar.parentElement !== csGroup) csGroup.appendChild(bar);
            csRow.insertBefore(csBox, csRow.firstElementChild);
          }
        });
        csRowMo.observe(host, { childList: true });
      } catch (eMo) { csRowMo = null; }
    }
    /* v779 合并速度状态：行态把速度格与其后一格拼成一枚胶囊（内联样式——morph 经 zuBarKeepAttr
     * 保 style，条面更新不丢；折叠/分界线隔开时不拼）。写在 csApplyRowLayout 与 csFoldRow 尾部调用 */
    function csMergeApply() {
      var on = !!(state.csMergeSpeed && csBox && csBox.getAttribute("data-zu-kind") === "row");
      var speed = main.querySelector('.zu-main > .it[data-zu-key="speed"]');
      var next = null;
      if (on && speed) {
        var sib = speed.nextElementSibling;
        while (sib) {
          if (sib.classList && sib.classList.contains("zu-caps-div")) break;   // 分界线隔开不拼
          if (sib.classList && sib.classList.contains("it")) {
            /* v781：锚两侧不拼——用户把「原生胶囊」锚移到 speed 紧后时，DOM 后邻已被排到系统胶囊
             * 另一侧，视觉上两半被系统胶囊隔开，负 margin 还会拉扯系统胶囊（侧别由 csApplyRowLayout 盖章） */
            if (sib.getAttribute("data-zu-folded") !== "1" && speed.__zuCsSide === sib.__zuCsSide) next = sib;
            break;
          }
          sib = sib.nextElementSibling;
        }
      }
      function stamp(el, on2, right) {
        if (!el) return;
        var key = right ? "r" : "l";
        /* v785：与 csApplyRowLayout 同款记账＋实际值双核对（审查 MINOR-1）——宽限重试窗里 morph 抹掉合并
         * 内联（贴边直角/padding/margin/居中）而 __zuCsMerge 记账存活，只比记账就永不恢复，合并胶囊裂回两枚。
         * 哨兵取各自半边的贴边直角，按「有值」判合并（终审指认：Chromium 把数字零序列化成 0px，
         * 字面 === "0" 恒假会让「值不变不写」失守）；清理态哨兵恒空串 */
        var sentinel = right ? el.style.borderTopRightRadius : el.style.borderTopLeftRadius;
        if (on2 ? (el.__zuCsMerge === key && !!sentinel) : (!el.__zuCsMerge && !sentinel)) return;   // 值不变不写
        if (on2) {
          el.__zuCsMerge = key;
          if (right) {
            el.style.borderTopRightRadius = "0"; el.style.borderBottomRightRadius = "0";
            el.style.paddingRight = "6px"; el.style.marginRight = "-8px";   // 抵消行 gap，两半贴合
          } else {
            el.style.borderTopLeftRadius = "0"; el.style.borderBottomLeftRadius = "0";
            el.style.paddingLeft = "6px";
          }
          el.style.justifyContent = "center";   // 合并态两半内容居中（用户规格 2026-12-14）
        } else {
          el.__zuCsMerge = "";
          el.style.removeProperty("border-top-right-radius"); el.style.removeProperty("border-bottom-right-radius");
          el.style.removeProperty("padding-right"); el.style.removeProperty("margin-right");
          el.style.removeProperty("border-top-left-radius"); el.style.removeProperty("border-bottom-left-radius");
          el.style.removeProperty("padding-left");
          el.style.removeProperty("justify-content");
        }
      }
      stamp(speed, !!(on && next), true);
      stamp(next, !!(on && next), false);
      if (csMergePrevL && csMergePrevL !== next) stamp(csMergePrevL, false, false);   // 旧搭档清理（合并对象换格/关闭）
      csMergePrevL = (on && next) ? next : null;
    }
    /* v779 原生胶囊显隐：CSS data 属性抑制（与并入形态无关——宿主胶囊行独立存在；类型不存在即无害）。
     * 样式元素挂 body（同 morePanel/probeHost 先例，React 不清 body 外来节点），签名不变不写 */
    var csNativeStyleEl = null, csNativeStyleSig = "\u0000";
    function csNativeHideApply() {
      var hide = state.csNativeHide || [];
      var sig = hide.join("|");
      if (csNativeStyleEl && csNativeStyleSig === sig) return;
      try {
        if (!csNativeStyleEl || !csNativeStyleEl.isConnected) {
          /* 跨代去重：保留首个，删掉历史代际遗留的多余节点（否则旧规则残留、清空不生效） */
          var existing = document.querySelectorAll("style.zu-native-caps-hide");
          for (var e2 = 1; e2 < existing.length; e2++) { try { existing[e2].remove(); } catch (eRm) { } }
          csNativeStyleEl = existing[0] || null;
          if (!csNativeStyleEl) {
            csNativeStyleEl = document.createElement("style");
            csNativeStyleEl.className = "zu-native-caps-hide";
            (document.body || document.documentElement).appendChild(csNativeStyleEl);
          }
          /* 3.0：节点上记下此刻在用的代际。整代卸载时只摘自己这一代的（disposeOverlay）——插件停用／卸载后，
             不能被一条没人管的规则继续把宿主原生胶囊藏着；旧代清理晚于新代启动时也不会摘掉新代正在用的这份 */
          try { csNativeStyleEl.setAttribute("data-zusage-caps-gen", String(MY_GEN)); } catch (eGen) { }
        }
        var rules = [];
        for (var i = 0; i < hide.length; i++) {
          rules.push('[data-status-capsule="' + String(hide[i]).replace(/"/g, "") + '"]{display:none!important}');
        }
        csNativeStyleEl.textContent = rules.join("");
        csNativeStyleSig = sig;
      } catch (e) { FATAL.csNativeHideErr = String((e && e.stack) || e); }
    }
    function csApplyRowLayout() {   // 行态胶囊分界（幂等）：格按「ZCode 原生胶囊」锚分侧（flex order），✂ 分界线随锚格插放
      var order = state.barOrder || ZU_BAR_KEYS;
      var cells = main.querySelectorAll(":scope > .it");
      for (var i = 0; i < cells.length; i++) {
        var side = zuCsSideOf(cells[i].dataset.zuKey || "system", state.csNativeAfter, order);
        /* v785：记账须与实际内联值双核对——引用失效宽限重试窗（csTrackReconcile 置 csMode=false、
         * 最长 1.2s，真回退路径先跑 csLooseClean 清记账不中招）里 render morph 抹掉 style.order
         * （zuBarKeepAttr 非行态不保 style，防行态内联泄漏进独立形态），而 __zuCsSide 记账在元素上
         * 存活、side 又没变，只比记账就永远跳过补写：格子退化成 order:0、⚙ 独挂 -1 甩到最左
         * （2026-12-14 真机两次相隔十分钟探针实证：格 ord 全空、⚙ ord=-1 且持续不自愈）。 */
        var wantOrd = side === -1 ? "-1" : "1";
        if (cells[i].__zuCsSide !== side || cells[i].style.order !== wantOrd) { cells[i].style.order = wantOrd; cells[i].__zuCsSide = side; }
      }
      var tailSide = zuCsSideOf(order[order.length - 1] || "system", state.csNativeAfter, order);
      var tailEls = [moreButton, gear];
      for (var t = 0; t < tailEls.length; t++) {
        if (tailEls[t] && (tailEls[t].__zuCsSide !== tailSide || tailEls[t].style.order !== (tailSide === -1 ? "-1" : "1"))) { tailEls[t].style.order = tailSide === -1 ? "-1" : "1"; tailEls[t].__zuCsSide = tailSide; }
      }
      var want = {}, d, k;
      for (d = 0; d < state.csDivs.length; d++) want[state.csDivs[d]] = true;
      for (k in csDivEls) {
        if (!want[k] || !main.querySelector('.it[data-zu-key="' + k + '"]')) {
          try { csDivEls[k].remove(); } catch (eDiv) { }
          delete csDivEls[k];
        }
      }
      for (k in want) {
        var anchor = main.querySelector('.it[data-zu-key="' + k + '"]');
        if (!anchor) continue;
        var el = csDivEls[k];
        if (!el) {
          el = document.createElement("span");
          el.className = "zu-caps-div";
          el.setAttribute("data-zu-on", "1");
          el.setAttribute("aria-hidden", "true");
          csDivEls[k] = el;
        }
        var dSide = zuCsSideOf(k, state.csNativeAfter, order);
        if (el.__zuCsSide !== dSide || el.style.order !== (dSide === -1 ? "-1" : "1")) { el.style.order = dSide === -1 ? "-1" : "1"; el.__zuCsSide = dSide; }   // v785 同款双核对
        if (el.parentElement !== main || el.previousElementSibling !== anchor) main.insertBefore(el, anchor.nextSibling);
      }
      csMergeApply();
      csMascotLift();
    }
    /* v780 宠物舞台让位：行并入后胶囊行占据输入卡上沿，宠物地板（可被拖拽持久化）若落在行带内
     * 会整只陷进胶囊群里——动态量取「演员脚底−行顶」差值，把舞台抬到行顶（宠物踩胶囊顶，
     * 与参考效果一致）。节拍=05 物理环逐帧钩子（8Hz 节流）＋ csApplyRowLayout 对账兜底；
     * 拖拽中豁免（防拖靶漂移）；自由停放舞台（position:fixed，不锚在输入卡）跳过 */
    var csLiftAt = 0;
    function csMascotLift(evt) {
      try {
        if (!csMode || !csRow) return;
        if (evt && evt.dragging) return;
        var nowT = Date.now();
        if (csLiftAt && nowT - csLiftAt < 120) return;   // 8Hz 节流（钩子 30Hz）
        csLiftAt = nowT;
        var stg = null, all = document.querySelectorAll(".zu-mascot-stage");
        for (var si = 0; si < all.length; si++) {
          if (all[si].getAttribute("data-zusage-free") !== "1") { stg = all[si]; break; }   // 跳过自由停放浮窗舞台（按属性认——停靠舞台 v850 升层后同样是 position:fixed，不能再用计算样式区分）
        }
        if (!stg) return;
        var actor = stg.querySelector(".zu-mascot-actor");
        if (!actor) { if (stg.style.marginBottom) stg.style.marginBottom = ""; return; }
        var rr = csRow.getBoundingClientRect();
        if (rr.height <= 0) { if (stg.style.marginBottom) stg.style.marginBottom = ""; return; }   // 行隐藏/未布局：不抬
        /* 仅当存在与可见胶囊水平重叠的宠物时才测抬升：宠物落在两侧无遮挡空白区（双层地面已降到输入卡顶）时
         * 若误按整行 rr.top 抬舞台，会把整条舞台（含两侧宠物与摆件）双重抬升到半空。 */
        var pMinL = Infinity, pMaxR = -Infinity;
        function csWalkPills(node, depth) {
          if (!node || !node.children || depth > 6) return;
          for (var pi = 0; pi < node.children.length; pi++) {
            var ch = node.children[pi];
            var cs0 = typeof getComputedStyle === "function" ? getComputedStyle(ch) : null;
            if (cs0 && cs0.display === "contents") { csWalkPills(ch, depth + 1); continue; }
            if (cs0 && (cs0.visibility === "hidden" || cs0.display === "none" || cs0.opacity === "0" || cs0.position === "absolute" || cs0.position === "fixed")) continue;
            if (ch.className && String(ch.className).indexOf("zu-sr-only") >= 0) continue;
            var pr = ch.getBoundingClientRect();
            if (pr.width > 2 && pr.height > 2) {
              if (pr.left < pMinL) pMinL = pr.left;
              if (pr.right > pMaxR) pMaxR = pr.right;
            }
          }
        }
        csWalkPills(csRow, 0);
        if (!(pMaxR > pMinL)) { if (stg.style.marginBottom) stg.style.marginBottom = ""; return; }
        var actors = stg.querySelectorAll(".zu-mascot-actor"), targetActor = null;
        for (var ai = 0; ai < actors.length; ai++) {
          var ar0 = actors[ai].getBoundingClientRect();
          if (ar0.right > pMinL && ar0.left < pMaxR) { targetActor = actors[ai]; break; }
        }
        if (!targetActor) { if (stg.style.marginBottom) stg.style.marginBottom = ""; return; }
        var ar = targetActor.getBoundingClientRect();
        var cur = parseFloat(stg.style.marginBottom) || 0;
        var unliftedBottom = ar.bottom + cur;   // 还原未抬升时的脚底位置（当前 margin 已在 rect 里）
        var lift = Math.max(0, Math.round(unliftedBottom - rr.top + 2));
        if ((parseFloat(stg.style.marginBottom) || 0) !== lift) stg.style.marginBottom = lift + "px";
      } catch (eLift) { }
    }
    if (typeof window !== "undefined" && window) window.__zuCsMascotTick = csMascotLift;   // 05 物理环逐帧钩子（不新增定时器）
    function csFoldRow(live) {   // 行级折叠：测整行溢出（bar 已 contents 化，条内折叠机制量不到自身），低优先先折、富余回展；live＝信号帧即时调用（R2，见 csSyncWidthLive），不吃限频窗
      var now = Date.now();
      if (state.csPillMode === "full" || curDisplay !== "flex") return;
      if (!live && now - csFoldAt < 250) { csFoldPending = true; trackOvPending = true; return; }   // Quota Monitor 1.1 R2：限频窗口内的尺寸信号记为欠账，随后的对账拍（≤250ms，随既有 trackOverflowPass 节奏）补测最终尺寸——不新增定时器；同时记对账欠账，直接调用方（挂载当拍 / 设置重排）错过限频窗后由届满轻量帧补上最终尺寸
      if (!live) csFoldAt = now;   // 信号帧即时折叠不推进非 live 节流窗，避免紧随其后跨过 250ms 窗的对账拍被误跳过一帧
      csFoldPending = false;
      function vis(el) { return el.getAttribute("data-zu-folded") !== "1"; }
      /* Quota Monitor 1.1 R2：有效溢出＝滚动溢出＋被压掉的可收缩宿主叶子宽度。行里 goal / todo 胶囊 flex-shrink:1、标签可裁，
         放不下时它们先于滚动溢出让出宽度——只看 scrollWidth−clientWidth 量不到「插件格压着胶囊」这件事：逐帧收窄
         （拖拽窗口）时胶囊每步都吸收 20px，溢出恒为 0，整格折叠一次都不触发，停手后胶囊仍被额度 +N 压着 55px；
         而一步到位收窄时溢出越过胶囊的收缩余量才触发折叠，胶囊回到自然宽。同一宽度两种稳态。把被压掉的宽度加回去：
         折叠循环折到没有宿主叶子被压为止；回展试摊同理——摊开后有叶子被压就算放不下。叶子＝行真正的 flex 项（display:contents
         的层只下钻）；额度格自身不计（它的宽由组内选级定）。 */
      function squeezed() {
        if (typeof quotaLeafNatural !== "function") return 0;
        var sum = 0;
        (function walk(el) {
          var kids; try { kids = el.children; } catch (e) { return; }
          for (var i = 0; i < kids.length; i++) {
            var k = kids[i], cs = null, disp = "";
            if (k.getAttribute("data-zu-folded") === "1" || k.getAttribute("data-zu-key") === "quota") continue;
            try { cs = getComputedStyle(k); } catch (e2) { cs = null; }
            disp = cs ? String(cs.display) : "";
            if (disp === "none") continue;
            var pos = cs ? String(cs.position) : "";
            if (disp === "contents" || pos === "absolute" || pos === "fixed") { if (disp === "contents") walk(k); continue; }
            var w = k.getBoundingClientRect().width;
            if (w > 0) sum += quotaLeafNatural(k, cs, w) - w;
          }
        })(csRow);
        return sum > 0 ? sum : 0;
      }
      function ov() { return csRow.scrollWidth - csRow.clientWidth + squeezed(); }
      /* R2 两层布局协调：先让额度组在分配预算内选级（组内候选优先于整格折叠；行仍有溢出且组内还能收紧就跳过签名门
       * 立即重选——收缩无迟滞），再按全局优先级决定整格去留。quotaRowFit 幂等，由 11 分片提供；切片沙箱没有它就跳过。 */
      if (typeof quotaRowFit === "function" && state.quotaBarOn) quotaRowFit(ov() > 1);
      var cells = Array.prototype.slice.call(main.querySelectorAll(":scope > .it"));
      var guard = 0, focusFolded = false;
      var cntEl = moreButton.querySelector(".zu-more-count");
      /* Quota Monitor 1.1 R2：··· 首次出现要预留它的真实宽度（含计数）。原先折叠循环量的是按钮出现之前的行，循环结束后
         按钮才冒出来（隔离浏览器 641px 实录：本轮判「刚好放下」，按钮出现后仍溢出 5px，要到下一拍才再折一格——同一宽度
         经不同路径得到两种结果）。按钮与计数随手同步，循环每一步量的都是它真正占的宽。 */
      function syncMoreNow() {
        var k = cells.filter(function (c) { return !vis(c); }).length;
        csMoreVisible("1");
        if (cntEl && cntEl.textContent !== String(k)) cntEl.textContent = String(k);
      }
      if (ov() > 1) syncMoreNow();
      while (ov() > 1 && guard++ <= cells.length) {
        var cands = zuBarFoldOrder(cells.filter(vis).map(function (c) { return c.dataset.zuKey || "system"; }), state.barPriority);
        var foldedOne = false;
        for (var ci = 0; ci < cands.length; ci++) {
          var el = main.querySelector('.it[data-zu-key="' + cands[ci].key + '"]');
          if (el && vis(el)) { focusFolded = csHoldsFocus(el) || focusFolded; el.setAttribute("data-zu-folded", "1"); foldedOne = true; break; }   // R2：焦点在被折的格里（含额度来源子项）→ 折完交给 ···
        }
        if (!foldedOne) break;
        syncMoreNow();
      }
      if (ov() <= 1) {
        /* v782 试摊回展：scrollWidth 恒 ≥ clientWidth 量不出富余（v781 首版收回判定 ov()>1-FOLD_HYS
         * 即 ov()>-23 恒真，试摊被逐步撤销＝二轮审查抓回）——收回改与折叠外门同口径 ov()>1：
         * 试摊本身即测量，放不下才收回，天然带迟滞；放得下留展开继续摊下一格 */
        var backs = zuBarFoldOrder(cells.filter(function (c) { return !vis(c); }).map(function (c) { return c.dataset.zuKey || "system"; }), state.barPriority);
        for (var bi = backs.length - 1; bi >= 0; bi--) {
          var el2 = main.querySelector('.it[data-zu-key="' + backs[bi].key + '"]');
          if (!el2 || vis(el2)) continue;
          el2.setAttribute("data-zu-folded", "0");   // 试摊
          if (ov() > 1) { el2.setAttribute("data-zu-folded", "1"); break; }
        }
      }
      var n = cells.filter(function (c) { return !vis(c); }).length;
      csMoreVisible(n ? "1" : "0");
      var cnt = moreButton.querySelector(".zu-more-count");
      var wantCnt = n ? String(n) : "";
      if (cnt && cnt.textContent !== wantCnt) cnt.textContent = wantCnt;
      if (n) moreButton.setAttribute("aria-label", L("查看更多状态，已折叠 ", "More status items (") + n + (state.lang === "en" ? ")" : ""));
      if (n && morePanel.classList.contains("open")) moreEntriesRefresh();
      if (!n) closeMore(false);
      csMergeApply();   // v779：折叠改变速度格的后邻可见性，合并对随之拼/拆
      if (focusFolded) csFoldFocusMore();   // R2：焦点所在的格被整格折叠（display:none 会把焦点甩回 body）→ 交给 ··· 按钮
    }
    function csHoldsFocus(el) {   // 焦点在 el 之内（含来源子项）
      try { var ae = document.activeElement; return !!ae && ae !== document.body && (ae === el || (typeof el.contains === "function" && el.contains(ae))); } catch (e) { return false; }
    }
    function csFoldFocusMore() {   // 布局变化不是用户动作：静默聚焦（focus 开门类监听看各自抑制窗；额度面板认 __zuEscGuardUntil）
      if (!moreButton || moreButton.getAttribute("data-zu-visible") !== "1" || !moreButton.isConnected) return;
      moreButton.__zuEscGuardUntil = Date.now() + 400;
      try { moreButton.focus(); } catch (e) { }
    }
    var csFocusDebtUntil = 0;
    function csMoreVisible(v) {   // R2（复审）：··· 的显示标记只经这里改——它收起时焦点若在它上面（全部回展时 ··· 消失），交给盒里还画得出来的东西
      if (!moreButton) return;
      var held = csHoldsFocus(moreButton);
      if (moreButton.dataset.zuVisible !== v) moreButton.dataset.zuVisible = v;
      if (held && v === "0") csFocusRestore(true);
    }
    function csFocusRestore(hadFocus, retry) {   // R2（复审）：改挂（饿死／挂回）要摘盒重挂，原先在盒内的焦点随旧节点一起没了；挂回工具行之后几帧里 ··· 还会消失（全部回展），
      // 焦点若还在它上面也会被甩回 body。摘盒前盒内有焦点就记一笔「欠焦」，之后约 800ms 内逐帧盯着：焦点一丢就交给盒里此刻画得出来的东西
      if (hadFocus) csFocusDebtUntil = Date.now() + 800;
      if (!csFocusDebtUntil) return;
      var now = Date.now(), ae = null; try { ae = document.activeElement; } catch (e) { ae = null; }
      if (!csBox || !csBox.isConnected || now > csFocusDebtUntil) { csFocusDebtUntil = 0; return; }   // 超时／盒不在了：不再欠
      if (ae && ae !== document.body && !csHoldsFocus(bar)) { csFocusDebtUntil = 0; return; }   // 用户把焦点放到了插件之外：不再欠
      if (!ae || ae === document.body) {   // 焦点确实丢了：候选依次是额度 +N、···、⚙、盒里第一个可用按钮；只认此刻画得出来的（新挂载的面要到之后几帧才有尺寸）
        var cands = [], target = null, i;
        try { cands.push(csBox.querySelector(".zu-qmore:not([disabled])"), moreButton, csBox.querySelector(".zu-gear:not([disabled])"), csBox.querySelector("button:not([disabled])")); } catch (e2) { cands = []; }
        for (i = 0; i < cands.length && !target; i++) {
          var c = cands[i];
          if (!c || c.disabled || !c.isConnected) continue;
          try { if (c.getBoundingClientRect().width > 0) target = c; } catch (e3) { }
        }
        if (target) { target.__zuEscGuardUntil = now + 400; try { target.focus(); } catch (e5) { } }   // 同 csFoldFocusMore：静默聚焦
      }
      if ((retry || 0) >= 50 || typeof requestAnimationFrame !== "function") { csFocusDebtUntil = 0; return; }   // 盯到期满（约 800ms）
      try { requestAnimationFrame(function () { csFocusRestore(false, (retry || 0) + 1); }); } catch (e4) { csFocusDebtUntil = 0; }
    }
    /* Quota Monitor 1.1 R2：工具行形态的整格折叠——与行态 csFoldRow 同一梯子（先让额度组在预算内收紧，再按全局优先级折整格）、
     * 同一 250ms 限频。v779 起 csMode 整体跳过 syncBarOverflow，工具行里的条溢出宽帽时各格只是被 csGroup 的 overflow:hidden
     * 裁掉：被裁的格连同额度入口都点不到（隔离浏览器 toolbar@600 实录，基线同样如此）。这里按 main 的横滚溢出
     * （scrollWidth > clientWidth）折低优先格进 ···；回展与行态同款试摊（放不下才收回，天然带迟滞）。full 显示模式沿用
     * 「整格常显」不折；盒被极窄让位（display:none）或未布局时不量。 */
    function csFoldToolbar(live) {   // live＝信号帧即时调用（R2，见 csSyncWidthLive），不吃限频窗
      var now = Date.now();
      if (state.csPillMode === "full" || curDisplay !== "flex") return;
      if (!csBox || csBox.getAttribute("data-zu-off") === "1") return;
      if (!bar.isConnected || (typeof bar.getClientRects === "function" && bar.getClientRects().length === 0)) return;   // 盒被极窄让位 / 未布局：延迟到有效尺寸（不能拿 main.clientWidth 判——各格全折进 ··· 时它本来就是 0）
      if (!live && now - csFoldAt < 250) { csFoldPending = true; trackOvPending = true; return; }
      if (!live) csFoldAt = now;   // 同 csFoldRow：信号帧即时折叠不推进非 live 节流窗
      csFoldPending = false;
      function vis(el) { return el.getAttribute("data-zu-folded") !== "1"; }
      function ov() { return main.scrollWidth - main.clientWidth; }
      var cells = Array.prototype.slice.call(main.querySelectorAll(":scope > .it"));
      if (typeof quotaRowFit === "function" && state.quotaBarOn) quotaRowFit(ov() > 1);
      var guard = 0, focusFolded = false;
      var cntT = moreButton.querySelector(".zu-more-count");
      function syncMoreT() {   // ··· 与计数随手同步：折叠循环每一步量的都是它真正占的宽（首次出现＋计数变宽都算进去）
        var k = cells.filter(function (c) { return !vis(c); }).length;
        csMoreVisible("1");
        if (cntT && cntT.textContent !== String(k)) cntT.textContent = String(k);
      }
      if (ov() > 1) syncMoreT();
      while (ov() > 1 && guard++ <= cells.length) {
        var cands = zuBarFoldOrder(cells.filter(vis).map(function (c) { return c.dataset.zuKey || "system"; }), state.barPriority);
        var foldedOne = false;
        for (var ci = 0; ci < cands.length; ci++) {
          var el = main.querySelector('.it[data-zu-key="' + cands[ci].key + '"]');
          if (el && vis(el)) { focusFolded = csHoldsFocus(el) || focusFolded; el.setAttribute("data-zu-folded", "1"); foldedOne = true; break; }
        }
        if (!foldedOne) break;
        syncMoreT();
      }
      if (ov() <= 1) {
        var backs = zuBarFoldOrder(cells.filter(function (c) { return !vis(c); }).map(function (c) { return c.dataset.zuKey || "system"; }), state.barPriority);
        for (var bi = backs.length - 1; bi >= 0; bi--) {
          var el2 = main.querySelector('.it[data-zu-key="' + backs[bi].key + '"]');
          if (!el2 || vis(el2)) continue;
          el2.setAttribute("data-zu-folded", "0");   // 试摊
          if (ov() > 1) { el2.setAttribute("data-zu-folded", "1"); break; }
        }
      }
      var n = cells.filter(function (c) { return !vis(c); }).length;
      csMoreVisible(n ? "1" : "0");
      var cnt = moreButton.querySelector(".zu-more-count");
      var wantCnt = n ? String(n) : "";
      if (cnt && cnt.textContent !== wantCnt) cnt.textContent = wantCnt;
      if (n) moreButton.setAttribute("aria-label", L("查看更多状态，已折叠 ", "More status items (") + n + (state.lang === "en" ? ")" : ""));
      if (n && morePanel.classList.contains("open")) moreEntriesRefresh();
      if (!n) closeMore(false);
      if (focusFolded) csFoldFocusMore();
    }
    /* Quota Monitor 1.1 R2：工具行余量，与盒在不在位无关。原式 trailW−boxW 在让位态（盒 display:none）少了盒与邻居之间的那一个
     * 列间距——「隐藏→余量变大→恢复→余量变小→隐藏」每个对账拍翻转一次（隔离浏览器工具行 497/498px 往返实录）。这里按 trailing 里
     * 除本盒外的可见子项摊平（外边距后每项再带一个列间距＋trailing 自身内距 / 边框），两种状态同一个数；量不到子项（切片沙箱）退回原式。
     * 间距按「其它项个数」计而不是「其它项个数−1」：算的是盒在位时其它项连间距的占位（n 个其它项＋盒＝n 个间距），
     * 正等于在位态的 trailW−boxW——盒缺席时它们之间虽然只有 n−1 个间距，但盒一回来就要再占一个。
     * 量不到（锚不在）返回 -1。 */
    function csToolbarRoom(trailing, root) {   // 只取余量（既有调用点）；量不到返回 -1
      var p = csToolbarRoomParts(trailing, root);
      return p ? p.room : -1;
    }
    /* Quota Monitor 1.1 R2（真实 Electron 4.2.1 复核后补）：本盒离场——量余量 / 等宿主回稳时用（见 csRoomProbe）。absolute＝不占 trailing
     * 的宽；opacity:0 ＋ pointer-events:none＝多帧等待期间不绘制、不挡点击。不用 display:none / visibility:hidden——那会把盒内的焦点
     * 甩回 body。回场按离场前的内联样式还原（值不变不写；只在本盒确实离场的那几帧写，平时量余量不碰内联样式——宿主 MO 纪律）。 */
    function csBoxOutOfFlow(on) {
      if (!csBox) return;
      var st = csBox.style, k;
      if (on) {
        if (csBoxOofKeep) return;
        csBoxOofKeep = [st.position, st.left, st.top, st.opacity, st.pointerEvents];
        if (st.position !== "absolute") st.position = "absolute";
        if (st.left !== "0px") st.left = "0px";
        if (st.top !== "0px") st.top = "0px";
        if (st.opacity !== "0") st.opacity = "0";
        if (st.pointerEvents !== "none") st.pointerEvents = "none";
      } else if (csBoxOofKeep) {
        k = csBoxOofKeep; csBoxOofKeep = null;
        if (st.position !== k[0]) st.position = k[0];
        if (st.left !== k[1]) st.left = k[1];
        if (st.top !== k[2]) st.top = k[2];
        if (st.opacity !== k[3]) st.opacity = k[3];
        if (st.pointerEvents !== k[4]) st.pointerEvents = k[4];
      }
    }
    /* 余量与其输入：room＝宽帽；fp＝宿主占位（前导内容宽＋trailing 里其它可见子项宽），供 csRoomProbe 判断宿主是不是被挤过；
     * rootW＝工具栏根宽。量不到返回 null。 */
    function csToolbarRoomParts(trailing, root) {
      if (!trailing || !root) return null;
      try {
        var leadContent = zuCsPick(root, "[data-composer-leading-content]");
        /* csRow 即 trailing 本体（zuCsFindAnchor 契约：容器固定插成 trailing 直接子节点），
           root=csRow.parentElement=工具栏根；trailW 量 trailing（含自身 boxW，宽帽公式里抵消） */
        var boxW = csBox.offsetWidth || 0, trailW = trailing ? trailing.getBoundingClientRect().width : 0, others = -1;
        try {
          if (trailing && trailing.children && trailing.children.length > 1) {
            var sum = 0, cnt = 0, tcs0 = getComputedStyle(trailing), tGap = parseFloat(tcs0.columnGap) || 0, ti, tk, tcs, tw;
            for (ti = 0; ti < trailing.children.length; ti++) {
              tk = trailing.children[ti];
              if (tk === csBox) continue;
              tcs = getComputedStyle(tk);
              if (tcs.display === "none" || tcs.position === "absolute" || tcs.position === "fixed") continue;
              tw = tk.getBoundingClientRect().width;
              if (tw > 0) { sum += tw + (parseFloat(tcs.marginLeft) || 0) + (parseFloat(tcs.marginRight) || 0); cnt++; }
            }
            if (cnt > 0) others = sum + tGap * cnt + (parseFloat(tcs0.paddingLeft) || 0) + (parseFloat(tcs0.paddingRight) || 0) + (parseFloat(tcs0.borderLeftWidth) || 0) + (parseFloat(tcs0.borderRightWidth) || 0);
          }
        } catch (e2) { others = -1; }
        if (csBoxOofKeep) boxW = 0;   // 盒正离场：trailW 里本来就没有它，原式里不必再扣
        var leadW = leadContent ? leadContent.getBoundingClientRect().width : 0;
        return {
          room: zuCsRoom({
            rootW: root.clientWidth || 0,
            leadContentW: leadW,
            trailW: others >= 0 ? others : trailW,
            boxW: others >= 0 ? 0 : boxW,
            gap: (parseFloat(getComputedStyle(root).columnGap) || 12),
            safe: 8
          }),
          fp: leadW + (others >= 0 ? others : 0),
          rootW: root.clientWidth || 0
        };
      } catch (e) { return null; }
    }
    /* 余量探测（工具行形态宽帽的唯一取数口）。真实 Electron 4.2.1 复核：宿主自己的模式 / 模型选择按钮带粘性收放——被本盒旧宽度挤过
     * 一帧就收成图标（ResizeObserver 驱动的脚本，余量回来才再展开）。带着本盒量时看到的可能是收拢后的占位（前导内容 158→60px、
     * 右侧按钮组 297→164px），照它算宽帽就偏大（1100→800px 一步收窄实录：524px，按自然宽应是 294px），宿主从此展不回去、只剩图标。
     * 判据：量到的宿主占位比上一次采信的小了一截，或这是（重）挂后的首测——宿主可能正被挤着。这时让本盒真的离场两帧（不绘制），
     * 宿主按「盒不在」回稳后再量、再回场定帽。连让三轮占位仍在变小，就是宿主自己的收拢（窄宽度下宿主本来就会收按钮），照量到的算。
     * 返回余量（px，量不到 -1）；等待宿主回稳期间返回 null——调用方这一帧不动宽帽与折叠，并靠 trackDirty 让下一帧再进来。 */
    function csRoomProbe() {
      var root = csRow && csRow.parentElement ? csRow.parentElement : null;
      if (!root || !csBox) return null;
      if (csRoomSettle > 0) {
        csRoomSettle--;
        if (csRoomSettle > 0) { trackDirty = true; return null; }
        var ps = csToolbarRoomParts(csRow, root);
        csBoxOutOfFlow(false);
        if (!ps || !(ps.rootW > 0)) { csRoomMemo = null; return null; }
        csRoomMemo = ps; csRoomRounds = 0;
        return ps.room;
      }
      var p = csToolbarRoomParts(csRow, root);
      if (!p || !(p.rootW > 0)) return null;
      if (csRoomMemo && p.fp >= csRoomMemo.fp - CS_ROOM_FP_TOL) { csRoomMemo = p; csRoomRounds = 0; return p.room; }
      if (csRoomRounds >= 3) { csRoomMemo = p; return p.room; }
      csRoomRounds++;
      csRoomSettle = CS_ROOM_SETTLE_FRAMES;
      csBoxOutOfFlow(true);
      trackDirty = true;
      return null;
    }
    function csSyncWidth() {   // 自测宽帽（≤250ms 对账节奏，随 trackOverflowPass 调用；仅 toolbar 形态）
      if (!csMode || !csBox || !csBox.isConnected || curDisplay !== "flex") { csSyncDivider(); return; }
      if (csBox.getAttribute("data-zu-kind") === "row") {
        /* 行并入：格已 contents 化为原生行的 flex 子项——「原生胶囊锚」分侧 + ✂ 分界线 + 行级折叠；
         * 让位梯子=格免收缩（flex:0 0 auto）→ 低优先折叠 → 原生控件原样（系统胶囊即分界） */
        if (csBox.getAttribute("data-zu-off") === "1") csBox.removeAttribute("data-zu-off");
        if (csBox.getAttribute("data-zu-min")) csBox.removeAttribute("data-zu-min");   // R2：仅 ··· 的极窄态只属于工具行形态
        if (csBox.style.maxWidth) csBox.style.maxWidth = "";
        if (csStarved && state.csLayout === "native" && Date.now() - csStarvedAt >= CS_STARVE_SETTLE_MS) {   // R2：工具行饿死期间借挂原生行——余量回到 ≥ZU_CS_MIN_W 就挂回工具行（饿死后 CS_STARVE_SETTLE_MS 之内不判，等宿主回稳）
          var back = -1;
          try { var ta = cardCache ? zuCsFindAnchor(cardCache) : null; back = ta && ta.trailing ? csToolbarRoom(ta.trailing, ta.trailing.parentElement) : -1; } catch (eBack) { back = -1; }
          if (back >= ZU_CS_MIN_W) { var keepFocusBack = csHoldsFocus(csBox); csStarved = false; csTryAt = 0; csMount(); if (typeof quotaBarSync === "function") quotaBarSync(); csFocusRestore(keepFocusBack); return; }   // 挂回当拍就按新形态重选（不留上一形态的几何签名）
        }
        csApplyRowLayout();
        csFoldRow();
        csSyncDivider();   // 包裹层分界线行态由 CSS 隐藏（系统胶囊即分界），仅维持属性一致
        return;
      }
      var root = csRow && csRow.parentElement ? csRow.parentElement : null;   // 工具栏根（group/toolbar）
      if (!root) { csSyncDivider(); return; }
      var room = csRoomProbe();
      if (room === null) { csSyncDivider(); return; }   // 等宿主回稳（本盒离场中）／量不到：这一帧不动宽帽与折叠
      var before = csBox.style.maxWidth + "|" + (csBox.getAttribute("data-zu-off") || "") + (csBox.getAttribute("data-zu-min") || "");
      if (room >= ZU_CS_MIN_W) {
        var cap = room + "px";
        if (csBox.style.maxWidth !== cap) csBox.style.maxWidth = cap;   // 值不变不写（宿主 MO 纪律）
        if (csBox.getAttribute("data-zu-off") === "1") csBox.removeAttribute("data-zu-off");
        if (csBox.getAttribute("data-zu-min")) csBox.removeAttribute("data-zu-min");
      } else if (room >= ZU_CS_MORE_W) {
        /* Quota Monitor 1.1 R2：放不下 ···＋⚙ 但放得下 ···——不再整组消失：各格折进 ···（⚙ 暂隐），额度入口经菜单里的
           额度项仍可达（「more 本身放不下时仍有安全入口」） */
        var capM = room + "px";
        if (csBox.style.maxWidth !== capM) csBox.style.maxWidth = capM;
        if (csBox.getAttribute("data-zu-off") === "1") csBox.removeAttribute("data-zu-off");
        if (csBox.getAttribute("data-zu-min") !== "1") csBox.setAttribute("data-zu-min", "1");
      } else if (!csStarved) {
        /* Quota Monitor 1.1 R2：连 ··· 都放不下——原先整组让位（display:none），插件连同额度入口一起消失（隔离浏览器
           工具行 360px 实录：17 个来源一个都够不着）。改为改挂原生行：工具栏整只让还给原生控件，插件格与额度组走行形态
           （与 auto 布局同一条既有挂载链）。回到 ≥ZU_CS_MIN_W 再挂回工具行（迟滞：饿死线 MORE_W、恢复线 MIN_W，不来回翻）。 */
        var keepFocus = csHoldsFocus(csBox);   // R2（复审）：摘盒前记下盒内有没有焦点
        csStarved = true; csStarvedAt = Date.now(); csTryAt = 0;
        csSyncDivider();
        csMount();
        if (typeof quotaBarSync === "function") quotaBarSync();
        csFocusRestore(keepFocus);
        return;
      } else if (csBox.getAttribute("data-zu-off") !== "1") {
        csBox.style.maxWidth = "";
        csBox.setAttribute("data-zu-off", "1");   // 极窄：整组让位（原生 Context/发送保留；原生行也挂不上时的兜底）
      }
      csSyncDivider();
      /* Quota Monitor 1.1 R2：条内整格折叠随宽帽对账；宽帽 / 让位态变了就在同一拍让额度组按新上限重选
         （否则本帧额度组仍按旧帽选级，要到下一帧才跟上——工具行 17 项实录：帽从 699 掉到 237 的那一帧额度格还按旧预算展开） */
      csFoldToolbar();
      if (before !== csBox.style.maxWidth + "|" + (csBox.getAttribute("data-zu-off") || "") + (csBox.getAttribute("data-zu-min") || "")) {
        if (typeof quotaBarSync === "function") quotaBarSync();
      }
    }
    /* Quota Monitor 1.1 R2：信号帧里的即时对账（对账段 250ms 节流窗内由 track 帧调用）。对账段节流期间尺寸信号照样逐帧到，
       工具行形态的宽帽若等节流窗才更新，拖拽收窄窗口时插件盒保持旧宽——先把工具栏前导区（flex:1 min-width:0）挤成 0，再把
       模型选择与发送按钮推出输入框卡片外（真实 Electron 4.2.1 隔离实例 1405→1105px 连续 25 步实录：发送按钮右缘越出卡片
       165px，停手约 190ms 后才自愈）；行态里额度组到了最紧凑档、整格折叠还在等节流窗，压着的是宿主可收缩的 goal / todo 胶囊
       （隔离浏览器逐帧实录：goal 被挤到比额度关着时窄 55px）。上面各套件都是「一步改宽再等稳定」，照不到这个窗口。
       所以信号帧里当场做完三件便宜事：宽帽跟上（值不变不写）、额度组按新上限重选（候选宽走片段缓存）、整格折叠走一轮
       （live：不吃限频窗，一轮即止——信号帧每帧至多一次）。让位 / 饿死（要重挂）留给对账段。 */
    function csSyncWidthLive() {
      if (!csMode || !csBox || !csBox.isConnected || curDisplay !== "flex") return;
      if (csBox.getAttribute("data-zu-kind") === "row") {
        if (!csRow || csBox.getAttribute("data-zu-off") === "1") return;
        var ovf = false;
        try { ovf = csRow.scrollWidth - csRow.clientWidth > 1; } catch (e) { }
        if (typeof quotaRowFit === "function" && state.quotaBarOn) quotaRowFit(ovf);
        csFoldRow(true);
        return;
      }
      if (!csRow || !csRow.parentElement || csBox.getAttribute("data-zu-off") === "1" || csStarved) return;
      var room = csRoomProbe();
      if (room === null) return;   // 等宿主回稳（本盒离场中）／量不到
      if (!(room >= ZU_CS_MORE_W)) return;   // 连 ··· 都放不下：改挂原生行的迁移留给对账段
      var cap = room + "px", wasMin = csBox.getAttribute("data-zu-min") === "1", min = room < ZU_CS_MIN_W;
      if (csBox.style.maxWidth !== cap) csBox.style.maxWidth = cap;
      if (min !== wasMin) { if (min) csBox.setAttribute("data-zu-min", "1"); else csBox.removeAttribute("data-zu-min"); }
      csSyncDivider();
      if (typeof quotaBarSync === "function") quotaBarSync();   // 几何与内容都没变时它直接返回（不增测量）
      csFoldToolbar(true);
    }
    /* v781 行态遗留物清理（宽限回退/切形态重挂前调用）：✂ 线与格内联随 main/bar 一起走，不摘会
     * 污染回退形态（悬浮条上残留细线、合并 -8px 负 margin 与邻格重叠、zu-caps 皮混进悬浮态）。
     * 与 csDetach 的差异：不摘容器/观察器/条级样式——回退只是临时离场，行回归由 csMount 重贴 */
    function csLooseClean() {
      try { main.querySelectorAll(".zu-caps-div").forEach(function (d) { d.remove(); }); } catch (eDiv) { }
      csDivEls = {};
      try {
        var csCells = main.querySelectorAll(".zu-main > .it");
        for (var cc = 0; cc < csCells.length; cc++) {
          var csCell = csCells[cc];
          csCell.style.removeProperty("order");
          csCell.style.removeProperty("justify-content");
          csCell.style.removeProperty("border-top-right-radius"); csCell.style.removeProperty("border-bottom-right-radius");
          csCell.style.removeProperty("border-top-left-radius"); csCell.style.removeProperty("border-bottom-left-radius");
          csCell.style.removeProperty("padding-left"); csCell.style.removeProperty("padding-right");
          csCell.style.removeProperty("margin-left"); csCell.style.removeProperty("margin-right");
          delete csCell.__zuCsSide; delete csCell.__zuCsMerge;
        }
        moreButton.style.removeProperty("order"); gear.style.removeProperty("order");
        moreButton.__zuCsSide = undefined; gear.__zuCsSide = undefined;
      } catch (eStrip) { }
      bar.classList.remove("zu-cs", "zu-cs-icon", "zu-caps");
      if (bar.style.display === "contents") bar.style.display = "";   // 行态内联 contents 交回旧链
    }
    function csDetach() {   // 摘并入形态（切 standalone/off/药丸/精简）：容器随离场，bar 交回调用方重挂
      csMode = false; csRow = null;
      csFoldPending = false;   // R2：卸载即取消排队的补测
      csStarved = false; csStarvedAt = 0;   // R2：饿死态不跨挂载
      if (typeof csBoxOutOfFlow === "function") csBoxOutOfFlow(false);   // R2：离场等待不跨挂载——正在离场就按离场前的内联样式回场（typeof 守卫：用例会单独摘出本函数求值）
      csRoomMemo = null; csRoomSettle = 0; csRoomRounds = 0; csBoxOofKeep = null;
      csTryAt = 0;   // v815（每日巡检 2026-12-18 WDA-335）：自建行稳态的补探冷却几乎恒热，离场即清——切回行态的首拍要立即重挂
      if (csRowMo) { try { csRowMo.disconnect(); } catch (eMoD) { } csRowMo = null; }   // 先摘观察器再拆容器（防自愈回插）
      try {   // v784：还原与 csMascotLift 同款选取（跳过自由停放 fixed 舞台），防锚定舞台抬升残留
        var stgAll = document.querySelectorAll(".zu-mascot-stage");
        for (var si2 = 0; si2 < stgAll.length; si2++) {
          if (stgAll[si2].getAttribute("data-zusage-free") !== "1") { if (stgAll[si2].style.marginBottom) stgAll[si2].style.marginBottom = ""; break; }   // 同 csMascotLift 的选取
        }
      } catch (eStg) { }
      if (csBox) { try { csBox.remove(); } catch (e) { } }
      csSynthRemove();   // v805：离场撤自建同位行（standalone/off/切形态不留空行占位）
      csLooseClean();   // v781：✂ 线/格内联/形态皮清理收拢一处（宽限回退同款）
      bar.style.display = "";   // v779：行态 contents 内联值清掉
      bar.style.position = ""; bar.style.zIndex = ""; bar.style.left = ""; bar.style.top = "";
      bar.style.minWidth = ""; bar.style.maxWidth = ""; bar.style.visibility = "";
      lastPos = [-1, -1];
    }
    /* v805 自建同位胶囊行：宿主行缺席（干净会话无系统胶囊/连接错误横幅/初始化失败，asar 渲染条件
     * `e && !$r && init!=="failed"`）时在输入 surface 之前自建同槽位行，观感同原生并入；宿主行一出现
     * 即升格回原生行（csRowMoArm 观察器重指 + 此处每拍先试原生锚）并撤自建行。只认真 v4-composer 根
     * （csLastRoot 续命的是同一根可认；cardCache 是 surface 不是行槽位，不建——保持悬浮兜底）。 */
    function csSynthRemove() {
      if (!csSynth) return;
      try { csSynth.remove(); } catch (eSx) { }
      csSynth = null;
    }
    function csSynthAnchor(csRoot) {
      try {
        if (!csRoot || !csRoot.getAttribute || csRoot.getAttribute("data-testid") !== "v4-composer") return null;
        var surface = zuCsFindRowSlot(csRoot);
        if (!surface) return null;
        if (!csSynth || !csSynth.isConnected) {   // 断线残骸：清引用重建（分离节点等 GC）
          csSynthRemove();
          csSynth = document.createElement("div");
          csSynth.setAttribute("data-raxbox-composer-row-synth", "1");
        }
        if (csSynth.nextElementSibling !== surface) surface.parentElement.insertBefore(csSynth, surface);   // v805：插 surface 实际父层——csRoot 直子假设被宿主包装层打破时 insertBefore 会 NotFoundError、自建行静默建不出
        return { trailing: null, parent: csSynth, before: null, synth: true };
      } catch (eSynth) { return null; }
    }
    function csMount() {   // 找锚点并挂入；成功 true；失败限频记 FATAL 后 false（不抛错不阻塞主流程）
      if (!csWanted() || !cardCache || !csEnsureBox()) return false;
      /* 双形态：auto=并入宿主原生状态胶囊行（composer-status-row，胶囊皮）；native=插入输入框工具行（可选档）。
       * 行在 chat-composer-region（输入 surface 的兄弟区），搜索根必须是 v4-composer 整根、不能是 cardCache。
       * csLastRoot：composer 换绑窗口（setComposer 清 cardCache 后 heavy 才回填）里 closest 抓不到根，
       * 用上一根续命——否则 csMount 瞬时失败 → 回退独立行 → 下一拍又并回（hover 链反复重建=闪烁，2026-12-14 真机实录） */
      var kind = state.csLayout === "native" ? "toolbar" : "row";
      if (csStarved) kind = "row";   // Quota Monitor 1.1 R2：工具行饿死期间改挂原生行（auto 布局同款，自带整格折叠与 ··· 菜单）
      var a;
      if (kind === "row") {
        var csRoot = null;
        try { csRoot = composer && composer.closest && composer.closest('[data-testid="v4-composer"]'); } catch (eRoot) { }
        if (!csRoot || !csRoot.isConnected) csRoot = (csLastRoot && csLastRoot.isConnected) ? csLastRoot : cardCache;
        if (csRoot && csRoot.isConnected) csLastRoot = csRoot;
        a = zuCsFindRowAnchor(csRoot);
        if (!a) a = csSynthAnchor(csRoot);   // v805：原生行缺席→自建同位行（同槽位观感，升格由观察器/每拍重试接管）
      } else {
        a = zuCsFindAnchor(cardCache);
      }
      if (!a || !a.parent) {
        if (Date.now() - csFailAt > 30000) {
          csFailAt = Date.now();
          FATAL.csMountFail = { at: csFailAt, version: VERSION, kind: kind,
            card: !!(cardCache && cardCache.isConnected),
            composer: !!(composer && composer.isConnected),
            root: !!(csLastRoot && csLastRoot.isConnected),
            rowInRoot: !!(csLastRoot && csLastRoot.isConnected && csLastRoot.querySelector('[data-testid="composer-status-row"]')),
            synth: !!(csSynth && csSynth.isConnected),   // v805：自建同位行在场与否
            box: !!(csBox && csBox.isConnected),
            barConn: !!bar.isConnected };   // 限频诊断：锚点缺失现场（宿主改版/换绑窗口/胶囊行被 React 重建）
        }
        return false;
      }
      try {
        if (!a.synth) csSynthRemove();   // v805：升格原生行/换工具行形态即撤自建行；失败路径不撤——条还挂在自建行里，摘了宽限期就空白
        if (csBox.getAttribute("data-zu-kind") !== kind) { csLooseClean(); csBox.setAttribute("data-zu-kind", kind); }   // v782：kind 翻转（row↔toolbar）先剥行态格内联（order/合并对/✂线），防骑进工具行
        if (csBox.parentElement !== a.parent || csBox.nextElementSibling !== a.before) a.parent.insertBefore(csBox, a.before);   // 含就位校正（React 重排邻居后）
        if (bar.parentElement !== csGroup) csGroup.appendChild(bar);
        bar.classList.remove("zu-in");
        bar.classList.remove("zu-pill");   // v784：进 cs 形态即摘药丸皮（width:max-content 与 zu-caps/contents 打架）
        if (pillSurface) clearPillSurface();   // v784：离开浮动态同步解绑 surface 观察器（行态不占）
        bar.classList.toggle("zu-cs", kind === "toolbar");   // 工具行形态：28px 扁平格
        bar.classList.toggle("zu-caps", kind === "row");     // 行并入形态：独立胶囊皮（32px 圆角边框底）
        bar.classList.toggle("zu-cs-icon", state.csPillMode === "icon");   // 显示模式=仅图标（两形态共用藏值规则）
        bar.style.display = kind === "row" ? "contents" : "";   // v779：行态内联 contents（显形恢复点与之一致），其余形态交回原链
        bar.style.position = ""; bar.style.zIndex = ""; bar.style.left = ""; bar.style.top = "";
        bar.style.minWidth = ""; bar.style.maxWidth = ""; bar.style.visibility = "";
        csRow = a.parent; csMode = true; lastPos = [-1, -1];
        csRoomMemo = null;   // R2：（重）挂进工具栏后的首测先让宿主单独回稳——上一只盒或上一次离场前它可能正被挤着
        csRowOkAt = Date.now();   // 行挂载成功：回退独立行的宽限期起点
        if (kind === "row") csRowMoArm();
        else if (csRowMo) { try { csRowMo.disconnect(); } catch (eMoK) { } csRowMo = null; }   // v783：翻转去工具行必须摘行观察器——否则宿主行变异把工具行形态整只劫回原生行（就位早退固化，三轮审查指认的既有缺口）
        csSyncWidth();   // 挂载当拍先帽一次（toolbar 形态防自然宽瞬时撑挤原生控件；row 形态仅同步分界线）
        return true;
      } catch (e) {
        if (Date.now() - csFailAt > 30000) { csFailAt = Date.now(); FATAL.csMountErr = String((e && e.stack) || e); }
        return false;
      }
    }
    function csTrackReconcile() {   // 每帧纯引用读取；断挂/未挂时才动 DOM（React 整子树重挂自愈）
      if (!csWanted()) { if (csMode) csDetach(); return; }
      if (csMode) {
        if (csBox && csBox.isConnected && bar.isConnected && bar.parentElement === csGroup &&
            csRow && csRow.isConnected && csBox.parentElement === csRow) {
          if (csRow !== csSynth) return;   // 就位（原生行）
          /* v805：自建行挂载期不就位早退——按同款 250ms 冷却节奏重走 csMount 补探原生行升格
           * （csRowMoArm 观察器只盯 v4-composer 根直子插入，宿主把行插进常驻包装层时收不到事件）；
           * 无原生锚时 csSynthAnchor 复用已连线的自建行，就位校正守卫零 DOM 写。
           * v809（每日巡检 2026-12-17 WDA-303）：补探成功同样进冷却——v805 在成功后把 csTryAt 清零，下一帧
           * 立即再进 csMount：每帧两次全根 querySelectorAll＋新建行观察器＋十来次样式写，干净会话（正是自建行
           * 覆盖的场景）常驻 60Hz。引用失效仍由上面的就位检查逐帧兜底；升格靠观察器，冷却只是它的兜底轮询 */
          if (csTryAt && Date.now() - csTryAt < 250) return;
          csMount();   // v809：成功与否都按 250ms 冷却（原先成功即清零＝逐帧重挂）
          csTryAt = Date.now();
          return;
        }
        csMode = false;   // 引用失效：重走挂载（幂等，不重复创建）
        csTryAt = 0;   // v809：自建行补探留下的冷却不得拦住重挂（原生行在位时它本就是 0）
      }
      if (!cardCache) return;
      /* v782 锚点缺失冷却罩住 csMount 本体（v781 只罩了回退段——zuCsFindRowAnchor 的 closest+全树
       * 查询才是热路径大头）：首试立即、失败后 250ms 一试、成功清零恢复逐拍；就位早退在前面不经过此门 */
      if (csTryAt && Date.now() - csTryAt < 250) return;
      if (csMount()) { csTryAt = 0; releasePads(); cardMode = false; return; }
      csTryAt = Date.now();
      /* v779：锚点瞬态缺失（宿主胶囊行 React 重建窗口）先握住行形态宽限 1.2s 重试，不翻独立行——
       * 每次翻形态都是整行布局跳变（hover 链重建=用户看到的闪烁）；宽限耗尽才退独立行 */
      if (!bar.isConnected) {
        if (Date.now() - csRowOkAt > 1200) {
          /* v781：回退按主题分流（与 applyBarTheme 同款）＋先行态遗留物清理——
           * 药丸用户退悬浮胶囊而非默认皮进卡；✂ 线/合并内联/胶囊皮不摘会骑进回退形态 */
          csLooseClean();
          csSynthRemove();   // v805：对账宽限回退同款撤自建行（此路条必已断连＝行整链脱离文档，清引用即可；残骸由 csSynthAnchor 重建路径或 dispose 兜底）
          if (state.theme === "pill") {
            bar.classList.toggle("zu-pill", true);   // v784：csNow 时 :714 已摘药丸皮，回退须还皮（旧版宿主无行时否则永久降级默认皮）
            bar.style.minWidth = "";
            cardMode = false; mountBelowCard(); bindPillSurface(); ensureCardPad();
          }
          else { cardMode = mountInCard(); if (cardMode) releasePads(); else { mountBelowCard(); ensureCardPad(); } }
        }
      }
    }

    /* ---------- 定位：重活低频（找输入框/找卡片），逐帧只做矩形跟随 ---------- */
    var composer = null, cardCache = null, everMounted = false, lastMountDiagAt = 0;
    var curDisplay = "none", lastPos = [-1, -1], hideSince = 0;
    /* v80：true=条挂在输入卡片内部（group/toolbar 工具行之后）；false=旧 below-card 悬浮兜底 */
    var cardMode = false;
    /* v444（issue #452 规则 19）：track 几何段信号驱动。trackAt=上次几何段时刻；
     * trackCard=上次几何段时的 cardMode（翻转后的首帧必读）；trackDirty=脏标（条面重建、条面滚动、解除让位
     * 抑制、ResizeObserver 尺寸信号与视口变化时置位）；trackVw/trackVh=上一帧视口（无 window 尺寸的环境恒 0，
     * 永不误判变化）；trackFastUntil=视口变化后的逐帧保持期截止；trackFrames/trackPasses=走到门的帧数/执行
     * 几何段的次数。内嵌形态下几何段只在信号到来时执行（静止帧零读取），无 ResizeObserver 的环境退回
     * TRACK_IDLE_MS 兜底节奏（TRACK_IDLE_MS 仍被 11 分片精简浮层门引用，常量保留）。 */
    var TRACK_IDLE_MS = 100, TRACK_FAST_MS = 400;
    var trackAt = 0, trackCard = false, trackDirty = true, trackFastUntil = 0, trackFrames = 0, trackPasses = 0;
    var trackVw = typeof innerWidth === "number" ? innerWidth : 0, trackVh = typeof innerHeight === "number" ? innerHeight : 0;
    /* 崩塌守卫：宿主打开模态弹窗（v62）/原生设置页与幽灵壳（v61/v91/v566）没有插件侧信号，由
     * trackGuardStale（hcObserver 见 body 直属子层增删即置位——Radix 弹层/对话框 Portal 挂卸）或
     * ⚙ 面板开合当帧触发；否则按 TRACK_GUARD_MS（1s，⚙ 面板打开期间 TRACK_GUARD_OPEN_MS=250ms）做一次
     * 廉价结构探针（对话框/设置页标记计数 + composer 是否落设置视图，均不触发布局），签名变化才触发
     * 全量几何段（modalOpen/inGhostSubtree/命中测试真值判定仍在几何段内，收条迟滞与 v62/v566 语义不变）。 */
    var TRACK_GUARD_MS = 1000, TRACK_GUARD_OPEN_MS = 250;
    var TRACK_GUARD_SEL = '[role="dialog"],[role="alertdialog"],[data-testid="settings-page"],[data-settings-content-frame],[data-settings-panel-frame]';
    var trackGuardAt = 0, trackGuardSig = "\u0000", trackGuardStale = false, trackGuardPanel = false, trackV566Once = false;
    /* 溢出对账拆分：显隐判定随几何段信号走；窄宽探针/裁剪标注/syncBarOverflow 合并为几何段尾部单一对账段，
     * 内嵌形态至多每 TRACK_OV_MS（250ms）一次；错过节流的宽度类信号记 trackOvPending，由届满后的轻量帧
     * （只跑溢出段、不读显隐）补账，一次性尺寸信号不因节流丢失。悬浮/药丸形态不设门保持原逐帧。 */
    var TRACK_OV_MS = 250;
    var trackOvAt = 0, trackOvPending = false;
    /* v728：轻量帧（只补溢出对账欠账）的对账挪到浏览器渲染之后。rAF 回调排在样式重算/布局之前，在这里读几何
     * 会把宿主留给本帧的样式重算与布局强制进本回调（真机 trace：track 强制重排的大头是替宿主垫付的这一次）。
     * 做法是 rAF 帧只销账并排一个 0ms 任务，到点再跑溢出段；同一时刻至多一个在途任务，dispose 即清。
     * 隐藏期口径：文档隐藏时 rAF 停发、欠账不会被触发；到点时实例已失活或文档已隐藏则不补（复显由信号驱动全量帧）。 */
    var trackOvTimer = 0, trackOvPosted = false, trackOvSchedAt = 0;   /* 排程时的对账时刻：到点时不等 = 排程后已有全量帧对过账 */
    /* composer 与卡片宿主的 ResizeObserver：尺寸信号 → 置脏标（读 entry 不触发布局）。视口变化不经它——
     * 既有 innerWidth/innerHeight 逐帧标量比较就是信号；严禁全局 resize/scroll 监听。无 RO 的环境
     * （trackNoRo）整段退回 TRACK_IDLE_MS 兜底节奏。随实例 dispose 断开。 */
    var trackRo = null, trackRoComposer = null, trackRoHost = null;
    var trackNoRo = typeof ResizeObserver !== "function";
    try { if (trackNoRo) throw 0; trackRo = new ResizeObserver(function () { trackDirty = true; }); } catch (eRo) { trackRo = null; trackNoRo = true; }
    function trackObserveGeo() {
      if (!trackRo) return;
      /* v779：并入态观察几何主体——行态 bar 已 contents 化（无盒，RO 收不到），改观察原生行
       *（行宽随窗口/chip 增删变化=折叠信号）；工具行态观察条自身 */
      var host = csMode ? (csRow || bar) : (cardHost || cardCache);
      if (composer === trackRoComposer && host === trackRoHost) return;
      try { if (trackRoComposer) trackRo.unobserve(trackRoComposer); if (trackRoHost) trackRo.unobserve(trackRoHost); } catch (e) { }
      trackRoComposer = composer; trackRoHost = host;
      try { if (composer) trackRo.observe(composer); if (host) trackRo.observe(host); } catch (e) { }
    }
    function trackGuardDue(trackNow) {
      var panelOpen = panel.classList.contains("open");
      if (panelOpen !== trackGuardPanel) { trackGuardPanel = panelOpen; if (panelOpen) trackV566Once = true; }   // ⚙ 打开当帧安排一次 v566 检测（廉价查询，不触发几何段）
      if (trackGuardStale) { trackGuardStale = false; trackGuardAt = trackNow; return true; }
      if (trackNow - trackGuardAt < (panelOpen ? TRACK_GUARD_OPEN_MS : TRACK_GUARD_MS)) return false;
      trackGuardAt = trackNow;
      var sig = "";
      try { sig = String(document.querySelectorAll(TRACK_GUARD_SEL).length); } catch (e) { return true; }
      try { sig += composer && composer.isConnected && inSettingsView(composer) ? "s" : ""; } catch (e) { sig += "e"; }
      if (sig !== trackGuardSig) { trackGuardSig = sig; return true; }
      return false;
    }
    /* v408：in-card 的实际宿主（多数是 cardCache；elicitation 面板是其内容列 wrapper，
     * 条不在 cardCache 的直接子层）——帧级补挂与同卡去重按它判宿主 */
    var cardHost = null;
    var pillSurface = null, pillObserver = null, pillSyncFrame = 0, pillTransitionTimer = 0;
    /* F-01（规则 21）：track 的 rAF 循环武装标（= 已排队/正在执行的 track 帧）。隐藏帧早退后不再自调度
     * （后台形态下不再逐帧空转），由 hidden→visible 的 0ms 补拍槽重启（api.trackResume），heavy 拍兜底自愈。 */
    var trackArmed = false;
    var pillTransitions = new Map(), pillParent = null, pillAncestors = [], pillWasHighspeed = false;
    var pillProps = [
      ["backgroundColor", "--zu-pill-bg"],
      ["borderTopWidth", "--zu-pill-border-width"],
      ["borderTopStyle", "--zu-pill-border-style"],
      ["borderTopColor", "--zu-pill-border-color"],
      ["borderRadius", "--zu-pill-radius"]
    ];
    function findPillSurface() {
      if (!composer) return null;
      try {
        var highspeed = composer.closest('[data-highspeed-composer="true"],.highspeed-composer-surface');
        if (highspeed) return highspeed;
      } catch (e) { }
      return cardCache;
    }
    function syncPillSurface() {
      if (inactive() || state.theme !== "pill" || !pillSurface || !pillSurface.isConnected || document.hidden) return;
      try {
        var cs = getComputedStyle(pillSurface);
        for (var i = 0; i < pillProps.length; i++) {
          var value = cs[pillProps[i][0]];
          if (value && bar.style.getPropertyValue(pillProps[i][1]) !== value) bar.style.setProperty(pillProps[i][1], value);
        }
      } catch (e) { }
    }
    function queuePillSurface() {
      if (inactive() || state.theme !== "pill" || pillSyncFrame) return;
      pillSyncFrame = requestAnimationFrame(function () {
        pillSyncFrame = 0;
        prunePillTransitions();
        bindPillSurface();
        ensureCardPad();
        syncPillSurface();
      });
    }
    function prunePillTransitions() {
      pillTransitions.forEach(function (keys, target) {
        if (!composer || !target.isConnected || !target.contains(composer)) pillTransitions.delete(target);
      });
      if (!pillTransitions.size) {
        clearInterval(pillTransitionTimer);
        pillTransitionTimer = 0;
      }
    }
    function onPillTransition(e) {
      if (state.theme !== "pill" || !e.target || !composer) return;
      var key = (e.propertyName || e.animationName || "") + (e.type.indexOf("animation") === 0 ? ":a" : ":t");
      var keys = pillTransitions.get(e.target);
      if (e.type === "transitionrun" || e.type === "animationstart") {
        if (!e.target.contains(composer)) return;
        if (!keys) { keys = new Set(); pillTransitions.set(e.target, keys); }
        keys.add(key);
      } else if (keys) {
        keys.delete(key);
        if (!keys.size) pillTransitions.delete(e.target);
      }
      queuePillSurface();
      if (pillTransitions.size) {
        if (!pillTransitionTimer) pillTransitionTimer = visInterval(queuePillSurface, 80);   // F-01 规则 21：隐藏期间任务回调不执行
      } else {
        clearInterval(pillTransitionTimer);
        pillTransitionTimer = 0;
      }
    }
    function bindPillTransitions() {
      ["transitionrun", "transitionend", "transitioncancel", "animationstart", "animationend", "animationcancel"].forEach(function (type) {
        document.addEventListener(type, onPillTransition, true);
      });
    }
    function unbindPillTransitions() {
      ["transitionrun", "transitionend", "transitioncancel", "animationstart", "animationend", "animationcancel"].forEach(function (type) {
        document.removeEventListener(type, onPillTransition, true);
      });
      clearInterval(pillTransitionTimer);
      pillTransitionTimer = 0;
      pillTransitions.clear();
    }
    function clearPillSurface() {
      if (pillObserver) pillObserver.disconnect();
      pillObserver = null;
      if (pillSyncFrame) cancelAnimationFrame(pillSyncFrame);
      pillSyncFrame = 0;
      unbindPillTransitions();
      if (pillSurface) {
        ["pointerenter", "pointerleave", "focusin", "focusout"].forEach(function (type) {
          pillSurface.removeEventListener(type, queuePillSurface);
        });
      }
      pillSurface = null;
      pillLayoutAnchor = null;
      pillParent = null;
      pillAncestors = [];
      pillWasHighspeed = false;
      if (bar.style.removeProperty) pillProps.forEach(function (pair) { bar.style.removeProperty(pair[1]); });
    }
    function observePillAncestors() {
      if (!pillObserver || !pillSurface) return;
      var ancestors = [];
      for (var p = pillSurface.parentElement; p && p !== document.body; p = p.parentElement) ancestors.push(p);
      if (pillAncestors && ancestors.length === pillAncestors.length && ancestors.every(function (el, i) { return el === pillAncestors[i]; })) return;
      pillObserver.disconnect();
      pillObserver.observe(pillSurface, { attributes: true, childList: true, subtree: true, attributeFilter: ["class", "style", "data-phase", "data-highspeed-composer"] });
      ancestors.forEach(function (el) {
        pillObserver.observe(el, { attributes: true, childList: !!(el.classList && el.classList.contains("chat-composer-input-surface")), attributeFilter: ["class", "style", "data-highspeed-composer"] });
      });
      pillAncestors = ancestors;
    }
    function onPillMutations(records) {
      for (var i = 0; i < records.length; i++) {
        var record = records[i];
        if (record.type === "childList" && record.target && record.target.classList && record.target.classList.contains("chat-composer-input-surface")) {
          pillLayoutAnchor = pillSurface;
          for (var j = 0; j < record.target.children.length; j++) {
            var child = record.target.children[j];
            if (child.tagName === "P") { pillLayoutAnchor = record.target; break; }
          }
        }
      }
      queuePillSurface();
    }
    function bindPillSurface() {
      var highspeed = null;
      try { if (composer) highspeed = composer.closest('[data-highspeed-composer="true"],.highspeed-composer-surface'); } catch (e) { }
      if (state.theme === "pill" && composer && pillWasHighspeed && !highspeed) {
        var currentCard = composerCardOf(composer);
        if (currentCard && currentCard !== document.body) cardCache = currentCard;
      }
      pillWasHighspeed = !!highspeed;
      var next = state.theme === "pill" ? (highspeed || findPillSurface()) : null;
      pillLayoutAnchor = next;
      if (next && !highspeed) {
        try {
          var inputSurface = next.closest('.chat-composer-input-surface');
          var children = inputSurface && inputSurface.children;
          // 宠物舞台绝对定位，不参与宿主附件错误的占位。
          for (var i = children ? children.length - 1 : -1; i >= 0; i--) {
            var child = children[i];
            if (child.classList && child.classList.contains("zu-mascot-stage")) continue;
            if (child.tagName === "P") pillLayoutAnchor = inputSurface;
            break;
          }
        } catch (e) { }
      }
      if (next === pillSurface) {
        if (pillSurface && pillParent !== pillSurface.parentElement) {
          unbindPillTransitions();
          bindPillTransitions();
          pillParent = pillSurface.parentElement;
        }
        try { observePillAncestors(); } catch (e) { }
        return;
      }
      var layoutAnchor = pillLayoutAnchor;
      clearPillSurface();
      if (!next) return;
      pillLayoutAnchor = layoutAnchor;
      pillSurface = next;
      pillParent = next.parentElement;
      pillWasHighspeed = !!highspeed;
      bindPillTransitions();
      ["pointerenter", "pointerleave", "focusin", "focusout"].forEach(function (type) {
        pillSurface.addEventListener(type, queuePillSurface);
      });
      try {
        pillObserver = new MutationObserver(onPillMutations);
        pillAncestors = null;
        observePillAncestors();
      } catch (e) { }
      syncPillSurface();
    }
    /* 空态只临时露出原条/齿轮，保留精简偏好；ready 后恢复工具行 chip。
     * v498 C 阶段：空态判定与 render 取数同源——走平台 selectView（手机实现由 loader
     * 交付），state.data 缺席/畸形帧时手机实现按等待态返回，非 ready 即空态。 */
    function mobileEmpty() {
      if (!(typeof mobileMode !== "undefined" && mobileMode)) return false;
      var sel = zuPlat && typeof zuPlat.selectView === "function" ? zuPlat.selectView(state.data, { sid: instSid, pid: pid }) : null;
      return !sel || sel.state !== "ready";
    }
    function compactBarHidden() { return state.theme === "compact" && !mobileEmpty(); }
    function applyBarTheme() {
      foldDirty = true;
      closeMore(false);
      if (csMode && !csWanted()) csDetach();   // v779：切离并入（standalone/off/药丸/精简）先摘容器
      if (bar.getAttribute("data-zusage-theme") !== state.theme) main.scrollLeft = 0;
      var pill = state.theme === "pill", compact = compactBarHidden();
      var csNow = csWanted();   // v779：药丸样式 + 并入布局 → 条以胶囊皮并入原生行（输入框药丸布局仅药丸形态可选）
      bar.setAttribute("data-zusage-theme", state.theme);
      /* v784 根修：摘皮时机＝真进 cs 形态（csMode）。原 pill&&!csNow 在 spawn 早拍 composer 尚未发现时就把皮摘了，
       * 而挂载块因 cardCache 空整块跳过、applyBarTheme 又不自跑＝皮永丢（回退皮/垫高全错，夹具 gapAbove −8 实证）。
       * csMode 在此拍才置位由 csMount 成功路径负责（下方显式摘皮），早拍/宽限期保皮由 track 药丸支正常定位 */
      bar.classList.toggle("zu-pill", pill && !csMode);
      bar.classList.toggle("zu-compact", compact);
      /* v226 水平对齐类只在默认档存在（药丸恒 flex-start、精简条不可见），切档即摘；
       * ⚙ 面板对齐设置块随档显隐（面板高度契约只收紧不放大，重现时转为内容区滚动） */
      var just = state.theme === "default" ? state.barJust : "between";
      bar.classList.toggle("zu-just-start", just === "start");
      bar.classList.toggle("zu-just-end", just === "end");
      var justBlock = panel.querySelector(".zu-just-block");
      if (justBlock) justBlock.style.display = state.theme === "default" ? "" : "none";
      tip.classList.toggle("zu-pill-skin", pill);
      panel.querySelectorAll('.zu-theme-choice').forEach(function (r) { r.checked = state.theme === r.value; });
      if (compact) {
        /* v146 精简模式：条永久隐藏（display:none），样式表/ariaLive 随条保留（<style> 挂条内
         * 但作用域全局，隐藏不影响 chip 样式生效）；条挪到 body 脱离卡片，React 清卡片子树
         * 时不牵连。chips 照常由 enhance 系列/syncTpsChip 在 render/heavy 维护。 */
        clearPillSurface();
        cardMode = false;
        if (!bar.isConnected || bar.parentElement !== document.body) document.body.appendChild(bar);
        if (curDisplay !== "none") { bar.style.display = "none"; curDisplay = "none"; }
        compactHid = true;
        bar.style.minWidth = "";
        bar.style.maxWidth = "";
        bar.style.visibility = "";   // pillUnsafe 遗留隐藏一并还原（写入点仅 pill 分支，防御切档路径）
        releasePads();
        hideTip(true, "compact-theme");   // 条面 tooltip 的宿主格子已不存在，强制收起
      } else if (pill && !csNow) {
        cardMode = false;
        mountBelowCard();
        bar.style.minWidth = "";
        bindPillSurface();
        ensureCardPad();
      } else {
        /* 默认样式独立行 / 药丸+并入（cs 形态）：清药丸表面后按形态挂载 */
        clearPillSurface();
        main.scrollLeft = 0;
        bar.style.maxWidth = "";
        bar.style.visibility = "";   /* pillUnsafe 的安全隐藏是 pill 专属态（写入点仅 track 的 pill 分支），切回默认必须还原，否则条永久不可见 */
        if (composer) {
          var normalCard = composerCardOf(composer);
          if (normalCard && normalCard !== document.body) cardCache = normalCard;
        }
        if (cardCache) {
          /* v779（issue 903）：并入优先——csMount 成功即进原生胶囊行/工具行 flex 流（无 fixed 定位、无让位带）；
           * 锚点缺失回退：药丸样式退悬浮胶囊（其本态），默认样式退输入卡独立行再兜悬浮 */
          if (csNow) {
            csMode = false; cardMode = false; csRow = null;
            if (csMount()) releasePads();
            else if (Date.now() - csRowOkAt > 1200 || !bar.isConnected) {
              csLooseClean();   // v781：回退前摘行态遗留（✂ 线/合并内联/胶囊皮），防骑进悬浮/独立形态
              csSynthRemove();   // v805：回退悬浮前撤自建行——surface 换代态下搬走条会留 16px 空白占位带
              if (pill) {
                bar.classList.toggle("zu-pill", true);   // v784：同 csTrackReconcile 回退——还药丸皮＋重绑表面（:714 在 csNow 时摘过）
                bar.style.minWidth = "";
                cardMode = false; mountBelowCard(); bindPillSurface(); ensureCardPad();
              }
              else { cardMode = mountInCard(); if (cardMode) releasePads(); else { mountBelowCard(); ensureCardPad(); } }
            }
            /* else：锚点瞬态缺失宽限期内——bar 保持原位（行态 contents 已在），下一帧 csTrackReconcile 重试 */
          } else {
            csLooseClean();   // v781：离开并入（切默认/standalone/off）先摘遗留，csDetach 随后由对账收尾
            cardMode = mountInCard();
            if (cardMode) releasePads();
            else { mountBelowCard(); ensureCardPad(); }
          }
        }
      }
      if (!compactBarHidden()) {
        restoreTpsChip();   // v146：离开精简档立即摘工具行速率 chip（精简内由 render/heavy 重挂）
        /* v156：离开精简立即恢复显示（display:none 是 compact 专属态，不留到下一帧）并
         * 强制条面重建一次——compact 期 render 跳过 innerHTML，若条面 DOM 因热更占位/清子树
         * 处于空壳，签名相等会让空壳一直存活（用户实测：精简→默认后工具行下残留一条细线，
         * 数十秒后随数据变化才消失）。compactHid 区分初载 none：初载不提前露条（pill 定位
         * 契约依赖首帧前条不可见）。 */
        if (compactHid) {
          /* v781：恢复显形与 track 显形恢复点同款分流——行并入写 contents（本调用早先 csMount 已
           * 写过 contents，此处 curDisplay 为 compact 期遗留 "none"，无条件写 flex 会压过行态规则） */
          if (curDisplay !== "flex") {
            bar.style.display = (csMode && csBox && csBox.getAttribute("data-zu-kind") === "row") ? "contents" : "flex";
            curDisplay = "flex";
          }
          lastHtml = "";
          compactHid = false;
        }
      }
      shrink = 0;
      bar.classList.remove("zu-narrow", "zu-tight");
      bar.classList.remove("zu-speed-mid", "zu-speed-tight", "zu-sp-roomy");   // 药丸速度格档位、窄档真实空位标记随主题切换重置
      pillSpeedTier = 0;
      narrowFontKey = ""; narrowWidths = null;   // v728：探针测量值作废，下一次对账必重测（字体/主题已变）
      main.classList.remove("zu-clip", "zu-clip-left");
      render(state.data || { session: {}, last_turn: {}, today: {}, context_window: 0 });
      if (panel.classList.contains("open")) syncSettingsScroll();
    }

    function findDetRoot() {
      /* v174：会话根（最近 data-session-id 祖先）——确定性统计行按它判定归属实例，
       * 辅助对话与主分栏并存时同名 turn 不串 tracker。 */
      for (var p = composer; p && p !== document.body; p = p.parentElement) {
        if (p.hasAttribute && p.hasAttribute("data-session-id")) return p;
      }
      return null;
    }
    function setComposer(el) {
      if (typeof quotaFloatCache !== "undefined" && quotaFloatCache) restoreQuotaFloat();
      cancelGitRefresh();
      clearPillSurface();
      releasePads();   // 旧卡片的让位边距先还原（in-card 形态不需要让位带；兜底形态由 heavy 补回）
      composer = el;
      cardCache = null;
      cardMode = false;
      cardHost = null;
      /* v779：换 composer 只作废 csMode（下帧 csTrackReconcile 重挂）；csRow 保留——宿主胶囊行跨换绑存活，
       * 置空会让「重挂前的瞬态窗口」跌进独立行回退，条在两形态间来回翻（hover 闪烁根因） */
      csMode = false;
      csTryAt = 0;   // v815：同 csDetach——换绑输入区（切会话/宿主重挂）后的首拍不得被上一会话留下的补探冷却拦住
      detRootEl = el ? findDetRoot() : null;
      if (composer) {
        var c = composerCardOf(composer);
        if (c && c !== document.body) cardCache = c;
      }
      if (bar.classList.contains("zu-in")) mountBelowCard();   // 换卡先回落兜底形态，heavy 同 tick 重判挂载
    }
    /* ---------- v582 ZCode 增强：队列卡住自动执行 ----------
     * 宿主 v4 队列的唯一自动提升闸门要求 goal target 落为 complete，而验证器可能永远不被
     * 执行（运行时命令队列滞留让续跑循环静默退出，2026-12-04 实测），排队项就此卡死。
     * 这里在 heavy 拍上按窄口径代点队首「立即」：宿主自己想自动执行（面板 autoDrain=true）
     * 且会话空闲（快照 startNow 放行）但滞留 ≥8s 仍 queued。fiber onSendNow 直调优先
     * （与 onSendCompressionCommand 同款先例），DOM click 兜底；autoDrain=false（错误/手动
     * 暂停）、运行中、编辑锁、桥或快照缺失一律不动作（fail-closed），复用 heavy 无新增定时器。 */
    var ZU_QAUTORUN_STUCK_MS = 8000;   // 宿主自身 auto-drain 空闲后 ~100ms 内就提升队首；滞留超过该窗仍 queued 才算卡住
    var qAutorunSince = 0, qAutorunFired = null;
    function zuQueueAutorunTick() {
      if (!state.qAutorun) { qAutorunSince = 0; qAutorunFired = null; return; }
      var panel = null, root = composer;
      if (root && root.isConnected) {
        var scope = root.closest ? root.closest("[data-pane-id]") : null;
        if (scope) {
          panel = scope.querySelector('[data-testid="v4-queue"]');
        } else {   // 辅助对话等无 pane 标记：沿祖先有界爬升
          var anc = root.parentElement, n = 0;
          while (anc && n++ < 6) { if (!panel) panel = anc.querySelector('[data-testid="v4-queue"]'); anc = anc.parentElement; }
        }
      }
      if (!panel || !panel.isConnected) { qAutorunSince = 0; return; }   // v584：React 重渲染一拍断连不清同 id 尝试预算（id 换自然重置）
      if (panel.getAttribute("data-queue-auto-drain") !== "true") { qAutorunSince = 0; return; }   // 故意暂停：宿主要求用户显式裁决，不碰
      var qCnt = parseInt(panel.getAttribute("data-queue-count"), 10);
      if (!(qCnt > 0)) { qAutorunSince = 0; return; }
      var head = panel.querySelector('li[data-queue-item-id]');
      if (!head ||
          head.getAttribute("data-dispatch-state") !== "queued" ||
          head.getAttribute("data-edit-locked") === "true" ||
          head.getAttribute("data-edit-pending") === "true") { qAutorunSince = 0; return; }
      var h = bridge.handle, snap = null;
      if (h && !h.dead && h.store) {
        try { snap = handleSnapshot(h); } catch (eSnap) { snap = null; }
      }
      var ph = snap && snap.control && snap.control.phase;
      var mode = snap && snap.inputRouting && snap.inputRouting.mode;
      if (ph === "running" || ph === "prewarming" || mode !== "startNow") { qAutorunSince = 0; return; }   // 空闲门：运行中/验证中/队首冻结时宿主路由都是 enqueue 或 choice
      var id = head.getAttribute("data-queue-item-id") || "";
      if (!qAutorunSince) { qAutorunSince = Date.now(); return; }
      if (Date.now() - qAutorunSince < ZU_QAUTORUN_STUCK_MS) return;
      if (qAutorunFired && qAutorunFired.id === id && qAutorunFired.tries >= 2) return;   // 同项最多 2 次尝试（v584 起双通道抛错也计入）；宿主提升失败会自切 paused 让条件失配
      /* v584：触发沿用实时快照复核（handleSnapshot 有 ≤2s 新鲜窗，陈旧缓存可能把用户刚发起的新轮
       * 判成空闲——宿主 sendQueuedNow 语义是停当前轮再消费该项，不能拿旧缓存当放行依据）。
       * 仅触发沿一次整窗深拷贝可承受；live 读取本身抛错不放大（主门已按快照放行），形状缺失按否决。 */
      if (h && !h.dead && h.store) {
        var veto = false;
        try {
          var lsn = (h.store.getState() || {}).snapshot;
          var lph = lsn && lsn.control && lsn.control.phase;
          var lmode = lsn && lsn.inputRouting && lsn.inputRouting.mode;
          /* v585：control/inputRouting 任一形状缺失同样否决（规格「形状缺失按否决」的完整语义） */
          veto = !(lsn && lsn.control && lsn.inputRouting &&
                   lmode === "startNow" && lph !== "running" && lph !== "prewarming");
        } catch (eLive) { veto = false; }
        if (veto) { qAutorunSince = 0; return; }
      }
      var btn = head.querySelector('[data-testid^="v4-queue-item-send-now-"]');
      if (!btn) { qAutorunSince = 0; return; }
      var fn = fiberPropFrom(btn, "onSendNow"), sent = false;
      if (typeof fn === "function") {
        try { fn(id); sent = true; } catch (eFire) { FATAL.qAutorunErr = String(eFire && eFire.message || eFire); }
      }
      if (!sent) { try { btn.click(); sent = true; } catch (eClick) { FATAL.qAutorunErr = String(eClick && eClick.message || eClick); } }
      qAutorunSince = 0;
      qAutorunFired = (qAutorunFired && qAutorunFired.id === id) ? { id: id, tries: qAutorunFired.tries + 1 } : { id: id, tries: 1 };
      if (sent) {
        FATAL.qAutorunFired = (FATAL.qAutorunFired || 0) + 1;
        FATAL.qAutorunLastId = id;
      }
    }
    /* v349（issue #342 规则 18b）：单拍同步 ≥16ms（一帧预算）时
     * 跳拍降频（600ms→最长 2.4s），只在宿主主线程已被 guest 长帧/GC 占满时降低对账频率；
     * <16ms 立即回 600ms，健康机器逐字不变。setInterval 拓扑与 dispose 不变。 */
    var heavyLvl = 0, heavyRunAt = 0, heavyRunPerf = 0;
    function heavy() {
      if (inactive()) return;
      if (!trackArmed) trackKick();   // F-01 规则 21：兜底自愈——visibilitychange 丢失时由 heavy 拍重新武装 track 循环（隐藏中 trackKick 自拒）
      var nowMs = Date.now();
      /* 时钟回拨（NTP 步进/手动改时）后差值为负会恒小于跳拍窗，对账冻结到墙钟追回——负差一律视为到期，与 08 快照 age 门、v345 宽限的回拨口径一致 */
      if (heavyLvl > 0 && nowMs - heavyRunAt >= 0 && nowMs - heavyRunAt < 600 * heavyLvl) {
        /* 墙钟停走（上一拍与这一拍读到同一毫秒：测试夹具把 Date.now 冻结成常量等）：窗口改按单调钟计。否则首个
         * 不低于 16ms 的拍之后差值恒为 0，退避窗永不到期、对账永久跳拍——协调器派发的 composer 与会话同步不进实例。墙钟在走时读数不会原地不动，行为逐字不变。 */
        if (nowMs !== heavyRunAt || perfMs() - heavyRunPerf < 600 * heavyLvl) return;
      }
      heavyRunAt = nowMs;
      heavyRunPerf = perfMs();
      var heavyT0 = perfMs();
      if (pid === "auto") {
        /* 兜底模式（主文档找不到带 pane 标记的输入框，shadow/iframe 场景）：沿用原
         * 单条查找链路（findComposer 含 deepFind 穿透），会话判定走 mine/pickCurrent */
        var el = wantedEl && wantedEl.isConnected ? wantedEl : findComposer();
        if (el && el !== composer) setComposer(el);
        else if (!el && composer && !composer.isConnected) setComposer(null);
        else if (el && el === composer && (!detRootEl || !detRootEl.isConnected)) detRootEl = findDetRoot();   // v177：同款窗口期补算
      } else {
        /* v61.1 多实例：composer 由协调器按 pane 派发（wantedEl），本层只对账——
         * 元素被 React 重建/pane 关闭时清绑，等下一轮协调器重新派发 */
        if (wantedEl && wantedEl.isConnected) {
          if (wantedEl !== composer) setComposer(wantedEl);
          /* v177：窗口期补算——setComposer 落在宿主「composer 已挂、data-session-id 未写」
           * 窗口时 detRootEl 为 null 且元素引用不变不再重进 setComposer，宿主补写属性后
           * det 统计行/富文本归属链会持续失效；这里按拍补算一次自愈。 */
          else if (!detRootEl || !detRootEl.isConnected) detRootEl = findDetRoot();
        } else if (composer) {
          setComposer(null);
        }
        var nextScope = readPaneScope(wantedEl, pendingSid, pid);
        var nextScopeStamp = JSON.stringify(nextScope);
        if (pendingSid !== instSid || nextScopeStamp !== scopeStamp) {
          cancelGitRefresh();
          instSid = pendingSid;
          scopeStamp = nextScopeStamp;
          /* v262：state.data 尚未就位（空渲染不再污染共享数据）时也按当前会话空渲染一遍
           * ——pickedSid/refreshWants（Git 首查路径上报）都依赖 render 跑一遍，旧行为靠
           * 被污染的 state.data（EMPTY 非 null）侥幸驱动，条件写后必须显式兜住。 */
          if (state.data || instSid) render(state.data || { session: {}, last_turn: {}, today: {}, context_window: 0 });
          publishPaneDemand();
        }
      }
      if (!composer && slot === 0) collectDiag();   // 一直找不到输入框的窗口：周期性写环境诊断（everMounted 门防覆盖）
      if (compactBarHidden()) {
        /* v146 精简模式：条常驻 body 且 display:none——挂载/几何/让位带全部停用。唯一职责
         * 是保条存活（chip 样式 <style> 与 ariaLive 随条，React 清 body 子树时补挂），
         * cardCache 照常维护（chips 的宿主查询面），让位带还原。 */
        if (!bar.isConnected || bar.parentElement !== document.body) document.body.appendChild(bar);
        if (curDisplay !== "none") { bar.style.display = "none"; curDisplay = "none"; }
        releasePads();
        cardMode = false;
      }
      if (composer) {
        if (!cardCache || !cardCache.isConnected) {
          var c = composerCardOf(composer);
          cardCache = c && c !== document.body ? c : null;
        }
        if (state.theme !== "pill" && composer.getAttribute && composer.getAttribute("data-testid") === "v4-composer-input") {
          var liveCard = composerCardOf(composer);
          if (liveCard && liveCard !== cardCache && liveCard !== document.body) cardCache = liveCard;
        }
        if (compactBarHidden()) {
          if (cardCache) nativeCtxVal = readNativeCtx(cardCache);   // v146：上下文窗口自动识别的备源照常刷新
        } else if (cardCache) {
          if (csWanted()) {
            /* v779：行并入/工具行形态的挂载由 csTrackReconcile/csMount 全权接管（track 每帧引用对账）。
             * heavy 老链会每 600ms 把条从行里拽回输入卡（形态翻转→hover 闪烁的元凶，调用栈实证）——
             * 这里只保留 csMount 挂载安全网与上下文识别备源刷新 */
            if (!csMode && csMount()) releasePads();
            nativeCtxVal = readNativeCtx(cardCache);
          } else {
            /* v80：优先挂输入卡片内部（工具行下）；无工具行回落 below-card 兜底 + 让位带 */
            cardMode = state.theme !== "pill" && mountInCard();
            if (state.theme === "pill") { bindPillSurface(); syncPillSurface(); }
            if (cardMode) releasePads();
            else { mountBelowCard(); ensureCardPad(); }   // React 重渲染可能重建卡片/重置内联边距，对比后再补
            nativeCtxVal = readNativeCtx(cardCache);
          }
        } else if (cardMode) {
          mountBelowCard();
        }
      }
      enhanceCtxButton();   // v92：DOM 对账点（React 重渲染/按钮重建后兜回，幂等）
      enhanceQuotaChip();   // v96：额度 chip DOM 对账点（按钮重建/前插节点被挤走后兜回）
      enhanceModelPuller();   // v132：宿主设置页按钮 DOM 对账点（进设置页/React 重建后兜回，幂等）
      enhanceGitChip();     // v96：同点对账（React 重建工具行后重挂/位置兜回/紧凑态切换）
      syncMarketChip();     // v661：行情芯片 DOM 对账点（工具行 React 重建后兜回，幂等）
      enhancePromptBtn();   // v344：增强按钮 DOM 对账点（React 重建工具行/位置挤走后兜回）
      syncTpsChip();        // v146：速率 chip DOM 对账点（React 重建工具行/位置挤走后兜回；非精简主题内部门控摘除）
      if (typeof zuRcTick === "function") zuRcTick();     // v500：资源中心顶栏对账拍（内部 250ms 节流 + 24px 迟滞；typeof 守卫兼容切片沙箱）
      if (typeof syncSysmonChip === "function") syncSysmonChip();     // v356：系统状态 chip DOM 对账点（typeof 守卫兼容切片沙箱；非精简主题内部门控摘除）
      renderWorkflowCards();   // v332：工作流 run 卡 chip DOM 对账点（React 重建卡片后兜回；数据点在 render 尾部）
      renderRunningSubagentItems();   // v333：状态面板 Agents 行 chip DOM 对账点（React 高频重写 elapsed 后兜回）
      syncCompactionRows();   // v421：压缩分隔线标注 DOM 对账点（React 重渲染分隔线后兜回，幂等）
      syncCompactBtn();     // v105：弹层压缩按钮对账点（Observer 漏触发/节点移位后兜回）
      syncModelPeakBadges();   // v480：模型选择器倍率徽标对账点（弹层行 React 重建/复用换名后兜回，幂等）
      dedupBars();          // v169：同容器双条去重（Windows 最小化/还原双条，用户报告）
      if (state.data && pid === "auto") {
        var msid = typeof state.data.mine === "string" ? state.data.mine : null;
        var pSid;
        if (msid !== null) pSid = msid;   // mine 模式：泵会在会话切换时推新 payload，这里只需同步 pickedSid
        else {
          var pc = pickCurrent(state.data);
          pSid = pc ? (pc.sess ? pc.sess.sid : pc.want) : "";
        }
        if (pSid !== pickedSid) render(state.data);   // 切换了会话：立即按缓存 payload 重渲染
      }
      zuQueueAutorunTick();   // v582：队列卡住自动执行对账点（开关关/条件失配时内部即清零计时）
      var heavyCost = perfMs() - heavyT0;
      FATAL.heavyCost = Math.round(heavyCost);
      heavyLvl = heavyCost >= 16 ? Math.min(3, heavyLvl + 1) : 0;
    }
    if (typeof zuRcMarked === "function") heavy = zuRcMarked("heavy", heavy);   // v500：资源中心任务插桩（墙钟耗时，非 CPU；观测关闭时原样返回）
    /* v169 同容器双条去重（Windows 最小化/还原双条，用户报告）：窗口状态切换时宿主可能
     * 短暂保留旧视图副本/重建编辑框，协调器按 pane 键派发可能短暂出现两个实例、两根条
     * 落进同一张卡（或同为 body 兜底且矩形重叠）。规则：同一容器内可见 .zusage-root >1、
     * 或两根 body 兜底条矩形重叠过半时，data-zusage-slot 大的一根让位（hideBar 抑制，
     * 对手消失后自动解除）。拆分窗格各卡各条不受影响（按容器判定）。 */
    var dupSuppress = false;
    function barVisible(b) {
      if (!b || !b.isConnected) return false;
      var st = b.style;
      if (st.display === "none" || st.visibility === "hidden") return false;
      try { var cs = getComputedStyle(b); if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) < 0.1) return false; } catch (e) { }
      var r = b.getBoundingClientRect();
      return r.width > 40 && r.height > 8;
    }
    function barSlot(b) { var v = parseInt(b.getAttribute && b.getAttribute("data-zusage-slot"), 10); return isNaN(v) ? 99 : v; }
    function dedupBars() {
      if (compactBarHidden()) { if (dupSuppress) { dupSuppress = false; } return; }
      var rival = null;
      try {
        var bars = [];
        if (cardCache) {
          var kids = cardCache.querySelectorAll(".zusage-root");
          for (var i = 0; i < kids.length; i++) if (kids[i] !== bar && kids[i].isConnected) bars.push(kids[i]);
        }
        if (bar.parentElement === document.body) {
          document.querySelectorAll("body > .zusage-root").forEach(function (b) { if (b !== bar) bars.push(b); });
        }
        for (var j = 0; j < bars.length; j++) {
          var b = bars[j];
          var sameCard = cardHost && b.parentElement === cardHost;
          if (!sameCard && bar.parentElement === document.body) {
            var r1 = bar.getBoundingClientRect(), r2 = b.getBoundingClientRect();
            var ix = Math.max(0, Math.min(r1.right, r2.right) - Math.max(r1.left, r2.left));
            var iy = Math.max(0, Math.min(r1.bottom, r2.bottom) - Math.max(r1.top, r2.top));
            if (!(ix * iy > 0.5 * r1.width * r1.height && r2.height > 8)) continue;
          } else if (!sameCard) { continue; }
          if (barVisible(b)) { if (!rival || barSlot(b) < barSlot(rival)) rival = b; }   // 只被「可见的」对手压制；隐藏对手不构成冲突
        }
      } catch (e) { }
      if (rival && barSlot(rival) < barSlot(bar)) {
        if (!dupSuppress) { dupSuppress = true; hideBar(); }
        return;
      }
      if (dupSuppress) { dupSuppress = false; trackDirty = true; }   // v444：解除让位抑制后的下一帧复显，不等兜底节奏
    }
    function hideBar() {
      if (curDisplay !== "none") { bar.style.display = "none"; curDisplay = "none"; }
      if (typeof quotaFloatCache !== "undefined" && quotaFloatCache) hideQuotaFloat();
      clearPillClip();   // 条整体隐藏时内容裁剪一并解除（复显由 track 下一拍重写）
      /* v566：设置中心已改为应用视口独立居中窗口，不再锚定状态条——条临时隐藏（流式遮挡/切档/让位）
       * 不自动关闭设置窗；真实实例销毁由 dispose() 幂等关闭并释放遮罩与订阅。 */
      if (subPopOpen()) subPopClose(false, "bar-hidden");
      closeMore(false);   // v352：菜单挂 body 不随条隐藏，条隐时必须主动收（否则悬空在已消失的条上方）
      hideTip(true, "bar-hidden");   // 条面整体隐藏时 tooltip 必须跟着走（force 绕过总闸）
    }
    /* 超限气泡同步（track 每帧调）：位置贴条上沿、左缘对齐；条隐藏/超限解除/已关闭则藏。
     * exc 解除时复位 excGone，下次再超限会重新弹。display 切换与测量在同一同步块内
     * 完成后才绘制，无首帧闪位。 */
    function syncExcBubble() {
      var show = excOn && !excGone && curDisplay === "flex";
      if (!show) {
        if (!excOn) excGone = false;
        if (excBubble.style.display !== "none") excBubble.style.display = "none";
        return;
      }
      var sidStr = pickedSid || L("（未知）", "(unknown)");
      if (excSid.textContent !== sidStr) excSid.textContent = sidStr;
      if (excBubble.style.display !== "block") excBubble.style.display = "block";
      var br;
      if (csMode && csBox && csBox.getAttribute("data-zu-kind") === "row") {
        /* v781：行态 bar contents 化零矩形（气泡会被钉到左上 (8,8)）——量首个可见格，全折退原生行 */
        var visCell = main.querySelector('.zu-main > .it:not([data-zu-folded="1"])');
        br = (visCell || csRow || bar).getBoundingClientRect();
      } else br = bar.getBoundingClientRect();
      var r = excBubble.getBoundingClientRect();
      var left = Math.max(8, Math.round(Math.min(br.left, innerWidth - r.width - 8)));
      var top = Math.max(8, Math.round(br.top - r.height - 8));
      if (excBubble.style.left !== left + "px") excBubble.style.left = left + "px";
      if (excBubble.style.top !== top + "px") excBubble.style.top = top + "px";
    }
    /* 可见性判定（带卡片豁免）：输入框视觉卡片内部的装饰层（占位符/镜像/焦点层等）
     * 瞬时盖到输入框中心不算"被盖住"——逐帧严格判定会造成显示/隐藏来回横跳（闪烁）；
     * 设置页等真正的覆盖层不在卡片内，仍判为盖住。
     * 条外挂在输入框上方，不参与对输入框中心的遮挡（v12-v14 内嵌形态的自遮挡闪烁根因）。 */
    function coverOK(el) {
      var r = el.getBoundingClientRect();
      var rectKey = r.left + "," + r.top + "," + r.width + "," + r.height;
      var now = Date.now(), ch = coverCache.get(el);
      if (ch && ch.key === "c" && ch.rect === rectKey && now - ch.at < COVER_TTL) return ch.val;
      var val = cardHitOK(el, r);
      coverCache.set(el, { key: "c", rect: rectKey, val: val, at: now });
      return val;
    }
    function cardHitOK(el, r) {
      var hit;
      try { hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); } catch (e) { return true; }
      if (!hit) return false;
      if (hit === el || hit.contains(el) || el.contains(hit)) return true;
      if (cardCache && cardCache.contains(el) && cardCache.contains(hit)) return true;
      if (isOwnOverlay(hit)) return true;   // 自己的面板/气泡盖住输入框中心不算被盖（v40）
      return false;
    }
    /* 隐藏态诊断（v61）：条被判定不可见时周期性转储现场 —— body 直接子层的矩形/
     * pointer-events/透明度、elementFromPoint 命中链、幽灵子树判定与 body 的 pe 状态。
     * 定位"正常聊天窗口被误藏"类问题用；节流 4s，只写 __zusageDiag.hidden
     * （泵取回写 diag-<n>.json）。 */
    var lastHiddenDiagAt = 0;
    function elDesc(el) {
      if (!el) return String(el);
      var cls = el instanceof Element ? (el.getAttribute("class") || "") : "";
      return el.tagName + (el.id ? "#" + el.id : "") + (cls ? "." + String(cls).slice(0, 60) : "");
    }
    function diagHidden(r) {
      var now = Date.now();
      if (now - lastHiddenDiagAt < 4000) return;
      lastHiddenDiagAt = now;
      var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      var hit = null, chain = [], bodyPE = "";
      try {
        hit = document.elementFromPoint(cx, cy);
        chain = (document.elementsFromPoint(cx, cy) || []).slice(0, 8).map(elDesc);
        bodyPE = getComputedStyle(document.body).pointerEvents;
      } catch (e) { }
      var kids = [];
      try {
        var cs = document.body.children;
        for (var i = 0; i < cs.length; i++) {
          var el = cs[i], kr = el.getBoundingClientRect(), st = getComputedStyle(el);
          kids.push({
            el: elDesc(el),
            rect: [Math.round(kr.left), Math.round(kr.top), Math.round(kr.width), Math.round(kr.height)],
            pe: st.pointerEvents, op: st.opacity, vis: st.visibility, disp: st.display,
            covers: (kr.width >= 4 && kr.height >= 4 && cx >= kr.left && cx <= kr.right && cy >= kr.top && cy <= kr.bottom) ? 1 : 0,
          });
        }
      } catch (e) { }
      FATAL.hidden = {
        time: new Date().toISOString(),
        ghost: inGhostSubtree(composer),
        modal: modalOpen(),   // v62：模态弹窗判定（弹窗打开时条本就该收起，用于区分"误藏"与"应藏"）
        bodyPE: bodyPE,
        hit: elDesc(hit),
        chain: chain,
        composerCenter: [Math.round(cx), Math.round(cy)],
        composerRect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
        bodyKids: kids,
      };
    }
    /* 分屏现场诊断（v61）：转储全部可见 textarea 的祖先链（含 data-* 属性）、全页
     * iframe 的矩形与 src、pane/layout 相关 localStorage 键——用于确认"pane → 工作区/
     * 会话"能否从 DOM 映射（多实例状态条的数据源设计依据）。随 mount 诊断每 5s 刷新。 */
    function diagPanes() {
      try {
        var composers = [];
        document.querySelectorAll(COMPOSER_SEL + ",textarea").forEach(function (ta) {
          if (!visible(ta)) return;
          var r = ta.getBoundingClientRect();
          if (r.top < innerHeight * 0.4) return;
          var sess = null, pane = null, tag = elDesc(ta);
          for (var p = ta; p && p !== document.body; p = p.parentElement) {
            if (sess === null && p.hasAttribute && p.hasAttribute("data-session-id")) sess = p.getAttribute("data-session-id");
            if (pane === null && p.hasAttribute && p.hasAttribute("data-pane-id")) pane = p.getAttribute("data-pane-id");
          }
          composers.push({ tag: tag, rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], pane: pane, sess: sess });
        });
        var webviews = [];
        document.querySelectorAll("webview,iframe").forEach(function (fr) {
          var r = fr.getBoundingClientRect();
          webviews.push({ tag: fr.tagName, rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], src: String(fr.src || "").slice(0, 130) });
        });
        var attrHits = [];
        document.querySelectorAll("[data-session],[data-session-id],[data-workspace],[data-workspace-path],[data-pane],[data-pane-id],[data-task-id]").forEach(function (el) {
          var parts = [el.tagName];
          for (var i = 0; i < el.attributes.length; i++) {
            var a = el.attributes[i];
            if (/^data-(session|workspace|pane|task)/i.test(a.name)) parts.push(a.name + "=" + String(a.value).slice(0, 60));
          }
          attrHits.push(parts.join(" "));
        });
        var lsPane = [];
        try {
          Object.keys(localStorage).forEach(function (k) {
            if (/pane|split|layout|last-session/i.test(k)) lsPane.push(k + " = " + String(localStorage.getItem(k)).slice(0, 160));
          });
        } catch (e) { }
        FATAL.panes = { time: new Date().toISOString(), composers: composers, webviews: webviews.slice(0, 10), attrHits: attrHits.slice(0, 30), lsPane: lsPane.slice(0, 20) };
      } catch (e) { FATAL.panes = { err: String((e && e.stack) || e) }; }
    }


    /* 窄宽度折叠：基于真实布局测量，而非字符数猜测。折叠序=zuBarFoldOrder 纯函数（低优先
     * 先收、同级按显示序靠右先收；system 与 speed rank=-1 排最后候选，极端挤压、普通候选
     * 收尽仍溢出时照样折叠——speed 是设计稿「固定（始终显示）」语义：有有效数据才渲染，
     * 不伪造 0）。宽/字号(含字族)/优先级签名+foldDirty 门控
     * 重算；每帧另测一次溢出（流式原地改字会变宽，签名探测不到）；恢复带 FOLD_HYS 迟滞带，
     * 阈值附近数字刷新不再整格反复翻转。 */
    var foldDirty = true, foldWidth = -1, foldMainW = -1, foldFont = "", foldPrioritySig = "", foldedKeys = "";
    var speedRoomOthers = 0;   // 窄档下其它格未折叠的自然宽（整条档位探针第三档量得；窄档真实空位判定用）
    var foldTrigger = true;
    var speedMinOn = false;   // 速度格「极窄」档（data-zu-speed-min，仅图标）是否在用：离开折叠态时的清理判据
    var FOLD_HYS = 24;   // 迟滞带（px）：进入折叠 ov>1；折叠态需 slack≥FOLD_HYS 才尝试回展
    var ZU_NARROW_REMEASURE_MS = 1000;   /* v728：窄宽探针低频复核间隔——条面重建后距上次测量不足它时不重测（见 trackOverflowPass），欠账由 250ms 网格复核到满它 */
    /* 药丸速度格档位：药丸条按内容定宽、没有窄宽状态机——速度格
     * 档位随卡片可用宽度升降：条宽触顶（被 max-width 钳住）即降一档（同帧量到不再触顶为止，最多
     * 两步），升一档所需的宽度增量加 24px 迟滞带装得下才升。档宽差按 em 计：宽裕→中等 3.4em（上界
     * 3.38em 在界面字号 13px）、中等→紧张 3.8em（上界 3.7em 在 11px）——中等/紧张档缩字号、宽裕档
     * 不缩，上界不在同一字号处。估计偏小会在「升档后触顶→再降档」
     * 间振荡，tests/overlay-speed-slot 锁定估计 ≥ 真实档宽差）；字号缓存 5s。只在药丸档 track 帧里
     * 调用（width 复用该帧已量的条宽，不新增读取）。 */
    var pillSpeedTier = 0, pillSpeedEmAt = 0, pillSpeedEm = 14;
    function zuPillSpeedTierSync(width, avail) {
      var now = Date.now(), w = width;
      if (now - pillSpeedEmAt > 5000) {
        pillSpeedEmAt = now;
        try { pillSpeedEm = parseFloat(getComputedStyle(bar).fontSize) || 14; } catch (e) { }
      }
      function pillApply(t) {
        pillSpeedTier = t;
        bar.classList.toggle("zu-speed-mid", t === 1);
        bar.classList.toggle("zu-speed-tight", t === 2);
      }
      if (pillSpeedTier < 2 && w >= avail - 0.5) {
        pillApply(pillSpeedTier + 1);
        w = bar.getBoundingClientRect().width;
        if (pillSpeedTier < 2 && w >= avail - 0.5) pillApply(pillSpeedTier + 1);
      } else {
        while (pillSpeedTier > 0 && w + (pillSpeedTier === 2 ? 3.8 : 3.4) * pillSpeedEm + 24 <= avail) {
          pillApply(pillSpeedTier - 1);
          w = bar.getBoundingClientRect().width;
        }
      }
    }
    function barMorePosition() {
      if (!morePanel.classList.contains("open")) return;
      var a = moreButton.getBoundingClientRect(), h = morePanel.offsetHeight, w = morePanel.offsetWidth;
      var left = Math.round(Math.max(8, Math.min(a.right - w, innerWidth - w - 8)));
      var top = Math.round(Math.max(8, a.top - h - 7));
      /* 写前比较：菜单开着时每帧调用，同值跳写打断「读布局→写样式→再读」的强制重排链 */
      if (morePanel.style.left !== left + "px") morePanel.style.left = left + "px";
      if (morePanel.style.top !== top + "px") morePanel.style.top = top + "px";
    }
    function closeMore(restoreFocus) {
      if (!morePanel.classList.contains("open")) return;   // 关态早退：非 default 档每帧调用不再产生同值 DOM 写
      morePanel.classList.remove("open");
      moreButton.setAttribute("aria-expanded", "false");
      if (restoreFocus && moreButton.focus) moreButton.focus();
    }
    /* 菜单项实时值：速度格面是精简文案（标签+数值），完整状态词在 data-zu-full；
     * 其余格无该属性回退 textContent。两处同步点内联同一表达式（切片夹具按函数锚点提取，勿抽成外部助手）。 */
    function moreEntriesSync() {
      var list = Array.prototype.filter.call(main.querySelectorAll(":scope > .it"), function (el) {
        return el.dataset.zuFolded === "1";
      });
      morePanel.__zuSig = list.map(function (el) { return el.dataset.zuKey || ""; }).join("|");
      morePanel.innerHTML = '<div class="zu-more-title">' + L("已折叠项目", "Collapsed items") + ' (' + list.length + ')</div>';
      list.forEach(function (el) {
        var button = document.createElement("button");
        button.type = "button"; button.className = "zu-more-option";
        button.setAttribute("role", "menuitem");
        var key = el.dataset.zuKey || "";
        button.dataset.zuKey = key;
        var icon = el.querySelector("svg");
        if (icon) button.appendChild(icon.cloneNode(true));
        var name = document.createElement("span");
        name.className = "zu-more-name";
        var t = ZU_BAR_TITLES[key];
        name.textContent = t ? L(t[0], t[1]) : (key === "system" ? L("状态徽标", "Status badge") : key);
        button.appendChild(name);
        var value = document.createElement("span");
        value.className = "zu-more-value";
        value.textContent = (el.dataset && el.dataset.zuFull) || (el.textContent || "").trim();
        button.appendChild(value);
        button.__zuCell = el;   // 活格引用：点击/刷新按 key 现查活格（菜单打开期间条面会被数据泵重建）
        button.__tip = el.__tip;   // 兜底快照：活格查不到时仍有内容可弹
        morePanel.appendChild(button);
      });
    }
    /* 菜单开着时原地同步数值与 __tip（textContent/属性写，不 innerHTML、不抢焦点）——
     * 折叠项在菜单里跟条面同拍保鲜，点击弹出的 tooltip 不再是打开瞬间的静态值。 */
    function moreEntriesRefresh() {
      if (!morePanel.classList.contains("open")) return;
      var options = morePanel.querySelectorAll(".zu-more-option");
      if (!options.length) { moreEntriesSync(); return; }
      var sig = Array.prototype.map.call(options, function (b) { return b.dataset.zuKey || ""; }).join("|");
      if (sig !== morePanel.__zuSig) { moreEntriesSync(); return; }   // 折叠集变了：签名分支已关菜单，重建兜底
      Array.prototype.forEach.call(options, function (b) {
        var el = b.__zuCell;
        if (!el || !el.isConnected) {   // 数据泵重建后旧格断连：按 key 重查活格
          el = main.querySelector('.it[data-zu-key="' + (b.dataset.zuKey || "") + '"]') || null;
          b.__zuCell = el;
          if (!el) return;
        }
        if (el.dataset.zuFolded !== "1") return;
        var value = b.querySelector(".zu-more-value");
        if (value) {
          var v = (el.dataset && el.dataset.zuFull) || (el.textContent || "").trim();
          if (value.textContent !== v) value.textContent = v;
        }
        if (b.__tip !== el.__tip) b.__tip = el.__tip;
      });
    }
    /* 条面内容宽（statusbar-layout.md（git 历史）「真实布局测量」的补充 定案）：
     * .zu-main 用 space-between 摊开子项，scrollWidth 以 clientWidth 为下限——非溢出态恒等于
     * clientWidth（宿主实测：内容 151px 装进 300px 容器 scrollWidth=300），「富余 ≥FOLD_HYS 才回展」
     * 的判据因此从未成立：折叠循环每轮多折一格，折叠态的逐帧回展触发器是死分支。这里按可见子项
     * 宽度和计内容宽（可小于容器）。只在折叠重算与「已折叠且未溢出」的逐帧探测里调用，不进常规
     * 逐帧路径；折叠格 display:none 宽度为 0，另按 data-zu-folded 跳过。 */
    function zuBarContentWidth() {
      var kids = main.children, w = 0, n = 0;
      for (var i = 0; i < kids.length; i++) {
        if (kids[i].dataset && kids[i].dataset.zuFolded === "1") continue;
        var cw = kids[i].getBoundingClientRect().width;
        if (cw > 0) { w += cw; n++; }
      }
      return w + Math.max(0, n - 1);   // .zu-main gap:1px
    }
    function syncBarOverflow() {
      /* v779：行并入形态整函数跳过——bar/zu-main 已 contents 化（main 无盒），折叠由 csFoldRow
       * 按整行溢出接管；本函数的清折叠/关菜单动作会与行级折叠互相打架。 */
      if (csMode) return;
      /* 折叠只在 default 且窄宽已到 shrink===2（次要已藏）仍溢出时接管；其余档位清折叠态。
       * 注意不可在此摘 zu-clip：shrink<2 时无溢出本就无标注，shrink===2 的横滚渐隐由
       * 窄宽块（本函数之前）维护，折叠收敛后的修正走尾部 clipNow toggle。 */
      if (state.theme !== "default" || shrink !== 2) {
        csMoreVisible("0");
        if (foldDirty || foldedKeys || speedMinOn) {
          main.querySelectorAll("[data-zu-folded]").forEach(function (el) { el.removeAttribute("data-zu-folded"); });
          main.querySelectorAll("[data-zu-endlead]").forEach(function (el) { el.removeAttribute("data-zu-endlead"); });
          if (speedMinOn) { main.querySelectorAll("[data-zu-speed-min]").forEach(function (el) { delete el.dataset.zuSpeedMin; }); speedMinOn = false; }
          foldedKeys = "";
          foldDirty = false;
        }
        closeMore(false);
        foldTrigger = false;   // 门槛态重置触发器：否则从门槛态进 narrow 档后探针恒等初值，折叠永不评估（实机实证）
        return;
      }
      var cs = getComputedStyle(main);
      var width = bar.clientWidth;
      var font = cs.fontSize + "/" + cs.fontFamily;   // 字族切换不改 fontSize 但变项宽，一并进签名
      var prioritySig = JSON.stringify(state.barPriority);
      /* 门口同时记 .zu-main 自身宽度：折叠判据的容器是它（条宽不变而 main 可用宽变化时也要重算） */
      var mainW = main.clientWidth;
      if (!foldDirty && width === foldWidth && mainW === foldMainW && font === foldFont && prioritySig === foldPrioritySig) {
        /* 内容宽探测（带迟滞的双向触发器）：流式原地改字/宽度跳变不触发重建，签名不变但
         * 折叠需求可能已变。展开态 ov>1 即触发折叠；折叠态 slack≥FOLD_HYS 才触发回展尝试
         * ——单向「当前是否溢出」探针是错的：从「已折叠且刚好装下」直接变宽的状态不经过
         * 溢出态，探针永不翻转，折叠集冻结（pill 夹具实证）。每帧一次 scrollWidth 读，
         * 与 base track 同款成本。 */
        var ovNow = main.scrollWidth - mainW;
        if (foldedKeys && ovNow <= 1) ovNow = zuBarContentWidth() - mainW;   // 折叠且未溢出：取真实内容宽（富余可为负；scrollWidth 以 clientWidth 为下限量不出）
        var trigger = foldedKeys ? ovNow <= 1 - FOLD_HYS : ovNow > 1;
        if (trigger !== foldTrigger) { foldDirty = true; foldTrigger = trigger; }
        else { barMorePosition(); return; }
      }
      foldDirty = false; foldWidth = width; foldMainW = mainW; foldFont = font; foldPrioritySig = prioritySig;
      var rows = Array.prototype.slice.call(main.querySelectorAll(":scope > .it"));
      var separators = Array.prototype.slice.call(main.querySelectorAll(":scope > .sep"));
      rows.forEach(function (el) { el.dataset.zuFolded = "0"; delete el.dataset.zuEndlead; });   // data-zu-endlead（CSS/清理同名；曾误写驼峰 zuEndLead 生成 data-zu-end-lead 永不匹配）
      rows.forEach(function (el) { if (el.dataset.zuSpeedMin === "1") delete el.dataset.zuSpeedMin; });   // 速度格极窄档随折叠集每轮从头重算
      speedMinOn = false;
      separators.forEach(function (el) { el.dataset.zuFolded = "0"; });
      csMoreVisible("0");
      function syncSeparators() {
        separators.forEach(function (el) { el.dataset.zuFolded = "1"; });
        var previous = null;
        rows.forEach(function (el) {
          if (el.dataset.zuFolded === "1") return;
          if (previous) {
            var between = previous.nextElementSibling;
            while (between && between !== el) {
              if (between.classList.contains("sep")) { between.dataset.zuFolded = "0"; break; }
              between = between.nextElementSibling;
            }
          }
          previous = el;
        });
      }
      var candidates = zuBarFoldOrder(rows.map(function (el) { return el.dataset.zuKey || "system"; }), state.barPriority)
        .map(function (c) { return { el: rows[c.i] }; });
      var fi = 0;
      if (zuBarContentWidth() > main.clientWidth + 1) {
        csMoreVisible("1");
        for (; fi < candidates.length && zuBarContentWidth() > main.clientWidth + 1; fi++) {
          /* 速度格稳定占位：轮到速度格先降「极窄」（仅图标）
           * 再判溢出——装得下就停在这一步，仍溢出才折叠。固定语义的最后一步保留。 */
          var foldEl = candidates[fi].el;
          if (foldEl.dataset.zuKey === "speed" && foldEl.dataset.zuSpeedMin !== "1") {
            foldEl.dataset.zuSpeedMin = "1"; speedMinOn = true;
            if (zuBarContentWidth() <= main.clientWidth + 1) break;
          }
          foldEl.dataset.zuFolded = "1";
          syncSeparators();
        }
        /* 迟滞恢复：折叠到刚好 fit 后，富余 ≥FOLD_HYS 才回展一格——进入折叠 ov>1、
         * 退出需 slack≥FOLD_HYS，与旧 v66 收缩迟滞(+12/-120)同构的折叠版等价物。
         * 速度格极窄不在这里回展：降极窄的前提是完整宽溢出，同一轮里「解除后富余够」
         * 不可达；变宽后的解除靠每轮开头的清空（上方 rows.forEach）从头重算。 */
        while (fi < candidates.length) {
          var backEl = candidates[fi].el;
          backEl.dataset.zuFolded = "0";
          syncSeparators();
          if (zuBarContentWidth() <= main.clientWidth + 1 - FOLD_HYS) fi++;
          else { backEl.dataset.zuFolded = "1"; syncSeparators(); break; }
        }
      }
      speedMinOn = rows.some(function (el) { return el.dataset.zuSpeedMin === "1"; });
      syncSeparators();
      var hidden = rows.filter(function (el) { return el.dataset.zuFolded === "1"; });
      csMoreVisible(hidden.length ? "1" : "0");
      moreButton.querySelector(".zu-more-count").textContent = hidden.length ? String(hidden.length) : "";
      moreButton.setAttribute("aria-label", L("查看更多状态，已折叠 ", "More status items (") + hidden.length + (state.lang === "en" ? ")" : ""));
      /* 居右对齐：首格被折叠时 ：first-child 的 auto margin 落在隐藏格失效，剩余格会被
       * space-between 摊满整条——把 endlead 挪到第一个可见格接管右聚拢（规则见 06 分片）。 */
      if (state.barJust === "end") {
        for (var vi = 0; vi < rows.length; vi++) {
          if (rows[vi].dataset.zuFolded !== "1") { rows[vi].dataset.zuEndlead = "1"; break; }
        }
      }
      var signature = hidden.map(function (el) { return el.dataset.zuKey || ""; }).join("|");
      if (signature !== foldedKeys) {
        foldedKeys = signature;
        closeMore(false);
        if (tipFor && tipFor.closest && ((main.contains(tipFor) && tipFor.dataset.zuFolded === "1") ||
            (tipFor === moreButton && !hidden.length))) hideTip(true, "bar-hidden");   // 含零矩形锚：折叠集清空后 ⋯ 按钮隐藏
      }
      if (!hidden.length) closeMore(false);
      var ovEnd = main.scrollWidth - main.clientWidth;
      /* 触发器基线与逐帧探测同口径：折叠态按内容宽取富余（否则基线恒 false、逐帧恒 true，每帧重算） */
      foldTrigger = foldedKeys ? zuBarContentWidth() - main.clientWidth <= 1 - FOLD_HYS : ovEnd > 1;
      main.classList.toggle("zu-clip", ovEnd > 1);
      /* 打开的菜单不能每次数字刷新都 innerHTML 重建：会抢走焦点；原地同步数值即可。 */
      if (morePanel.classList.contains("open")) moreEntriesRefresh();
      barMorePosition();
    }
    /* 溢出对账段（specs/perf-lag-reduction.md 规则 19 信号驱动批）：窄宽三档探针、zu-clip 渐隐标注与
     * v352 折叠对账合并为每趟唯一的一个读-写对账段。内嵌形态由 track 的 TRACK_OV_MS 门节流（至多
     * 250ms 一次，错过的信号经 trackOvPending 由轻量帧补账）；悬浮/药丸形态每帧调用（内层 250ms
     * narrowCheckAt 只节流探针重测，窄宽状态机判定照旧逐帧）。显隐判定不在此段——它随几何段信号走。 */
    function trackOverflowPass(trackNow) {
      /* 节流基线只在「本段真会对账」时推进：default 档量不出容器宽（main.clientWidth 不可用）时
       * 不推进——旧实现的窄宽块由 narrowCheckAt 自节流，此处保持同款「跑不了就下次照常跑」。 */
      if (state.theme !== "default" || main.clientWidth > 0) trackOvAt = trackNow;
      /* 用脱离布局的副本量完整/紧凑自然宽度，避免 space-between 或宿主 flex
       * 把分配到的空白误算为内容宽度。不改真实条面。
       * 两道 250ms 门共用本帧的同一个时刻：narrowCheckAt 与上面的 trackOvAt 都记 trackNow，不另取
       * Date.now()——几何段走到这里之前先花掉 1~15ms，两个时间戳一旦相差 δ，届满补账帧恰落在
       * [trackOvAt+250, narrowCheckAt+250) 窗口时会被对账门放行、又被这道探针门判未到期而跳过档位
       * 状态机，欠账却已销，这次尺寸信号就此丢失（specs/perf-lag-reduction.md 规则 19）。 */
      if (state.theme === "default" && main.clientWidth > 0 && (trackNow < narrowCheckAt || trackNow - narrowCheckAt >= 250)) {
        narrowCheckAt = trackNow;
        var mainStyle = getComputedStyle(main);
        /* v728 按需重测。原实现以「条面 innerHTML 去掉速度格面」的串做测量签名：流式期文字每刷新一次签名就变，
         * 于是每 250ms 插三个克隆并强制布局一次（真机 trace 里 track 强制重排的主要来源）。档位只取决于各格
         * 自然宽，需要新测量的只有四种情形：
         *   ① 还没有测量值（首拍 / 换主题后作废）；② 字体或对齐变了（宽度整体漂移）；
         *   ③ 当前不在窄档而真实条面已溢出（格 flex:0 0 auto 不收缩，放不下必然体现在 scrollWidth）——
         *      立即量紧凑/窄档宽来决定降档；窄档下的溢出是常态（由折叠段接管），不触发重测；
         *   ④ 距上次测量已满 ZU_NARROW_REMEASURE_MS 且条面内容自上次测量后变过（内容签名见下）：低频复核，
         *      兜住条面重建与各格原地改字（额度 / 系统状态 / Git 等 chip 不经条面重建）。恢复到更宽档位本就
         *      带 +24px 迟滞，晚 ≤1s 不可感。内容没变就不测：悬浮形态逐帧对账，无条件到期会让静止的条每秒
         *      插三个克隆并强制布局一次，永不收敛（v728 回归，v755 收口）；字体仍在加载时照旧到期复核
         *      （字宽随字体就绪整体漂移，签名与 fontKey 都看不到）。
         * 内容签名 = 条面各直接子项（速度格除外）的类名与文字：不读几何、不序列化 innerHTML。速度格面文字与测量
         * 触发解耦的 v728 契约不变（探针按占位文案量，档位与走字无关）；类名入签名是为了分隔符显隐、格面换类
         * 这类不改字的宽度变化。
         * 条面自上次测量后内容变过而当拍不能测（距上次测量不足 1s）→ 记欠账 trackOvPending，由 250ms 网格
         * 复核到满 1s 再测，一次性内容变化不丢。前提：各格自然宽只随文字、类名与条面重建变化——新增「不改字、
         * 不改直接子项类名」的原地改宽写法时，须同步扩这里的签名。内嵌形态的原地改字不置脏，随下一信号帧发现。 */
        var fontKey = mainStyle.font + "|" + mainStyle.letterSpacing + "|" + mainStyle.fontVariantNumeric + "|" + state.barJust;
        var ovNow0 = shrink < 2 && main.scrollWidth - main.clientWidth > 1;
        var contentSig = "", kids = main.children || [];
        for (var ki = 0; ki < kids.length; ki++) {
          var kid = kids[ki];
          if (kid.classList && kid.classList.contains("zu-speed")) continue;
          contentSig += "\u0001" + kid.className + "\u0002" + kid.textContent;
        }
        var contentStale = barRebuildSeq !== narrowRebuildSeq || contentSig !== narrowSig;
        var fontsLoading = !!(document.fonts && document.fonts.status !== "loaded");
        /* 时钟回拨：距上次测量的差为负一律视为到期（与 trackAt 守卫同口径；对账门 trackOvAt、探针门 narrowCheckAt
         * 的 v728 同款处理见上），不让欠账滞留到时钟追回 */
        if (!narrowWidths || fontKey !== narrowFontKey || ovNow0 || trackNow < narrowMeasureAt ||
            (trackNow - narrowMeasureAt >= ZU_NARROW_REMEASURE_MS && (contentStale || fontsLoading))) {
          /* v757：探针挂进常驻容器 probeHost（06 分片随实例创建），不再挂 bar.parentElement。探针是条面的克隆、必须进
           * 文档才量得出宽：挂在宿主主区域容器里每插一次整棵主区域重算样式（真机 trace：可见期 40 秒 52 次测量，
           * 每次强制重算 300～1400 个元素，是可见期最大的单项开销）；直接挂 body 则是移除后 body 的全部子树在下一帧
           * 重算（成本只是被推迟）。挂进常驻容器后一次测量全程 5～10ms，三种挂法量出的宽度逐格相等（同机 A/B）。
           * 切片沙箱 / 容器不可用时退回原挂法，行为与此前一致。 */
          var probeHostEl = typeof probeHost !== "undefined" ? probeHost : null;
          if (probeHostEl && !probeHostEl.isConnected && document.body) { try { document.body.appendChild(probeHostEl); } catch (eH) { } }   // 被外部摘掉：挂回去
          var probeMount = (probeHostEl && probeHostEl.isConnected) ? probeHostEl : bar.parentElement;
          /* 三档各带终态类的一次性探针：三个克隆先全部构建并插入，再统一读取——每次重测至多一次
           * 强制布局（旧实现写→读→写→读→写→读至少三次）。窄档与真实布局同形（zu-tight+zu-narrow）。 */
          var zuProbeClone = function (cls, cls2) {
            var probe = document.createElement("div");
            probe.className = bar.className;
            probe.classList.remove("zu-narrow", "zu-tight", "zu-in", "zu-just-end", "zu-speed-mid", "zu-speed-tight", "zu-sp-roomy");
            if (cls) probe.classList.add(cls);
            if (cls2) probe.classList.add(cls2);
            probe.style.cssText = "position:fixed;left:-10000px;top:0;visibility:hidden;pointer-events:none;width:max-content;min-width:0;max-width:none";
            probe.style.fontFamily = mainStyle.fontFamily;
            probe.style.fontSize = mainStyle.fontSize;
            var probeMain = main.cloneNode(true);
            /* 探针量的是「未折叠自然宽」：克隆里的 data-zu-folded 会命中 06 的 display:none
             * 规则把已折叠格量成 0 宽，shrink 档据此误判「完整宽装得下」→ 反复展/折叠
             * 以约 2Hz 震荡（v352 探针写于折叠机制之前，串联时未教它剥折叠态）。 */
            probeMain.querySelectorAll("[data-zu-folded]").forEach(function (el) { el.removeAttribute("data-zu-folded"); });
            /* 同理剥速度格极窄档：折叠段内写入的 data-zu-speed-min 若被探针量到，自然宽会随
             * 档位反转（极窄装得下→离开折叠→恢复全宽→又溢出），与 v357 同款震荡环 */
            probeMain.querySelectorAll("[data-zu-speed-min]").forEach(function (el) { el.removeAttribute("data-zu-speed-min"); });
            /* 完成态紧凑占位：完成态的空标签会让速度格按 7.2em 下限量，整条会随
             * 「当前是不是完成态」升降档（一轮对话里反复切）。副本里给空标签填占位文字，恒按有状态词的档位占位量。 */
            var probeSpLabel = probeMain.querySelector(".it.zu-speed>.zu-live>.zu-sp-label");
            if (probeSpLabel && !probeSpLabel.textContent) probeSpLabel.textContent = "占位";
            probeMain.classList.remove("zu-clip", "zu-clip-left");
            probeMain.style.cssText = "width:max-content;min-width:max-content;flex:none;overflow:visible";
            /* v356 修复（用户实报「开启系统状态后整条抖动」）：format:"auto" 的系统状态面随
             * 档位切换（探针档位钩子换面）会改变探针测量的对象本身——full↔compact 面宽差
             * 大于迟滞带宽，档位↔面宽互相反转成震荡环。探针副本内把系统状态格固定为 full
             * 面（auto 的最宽形态）做保守判定：档位只由「假定 sysmon 占满宽」决定，切档后
             * 窄面变宽不再反馈进测量，环断；探针恒按 full 口径量，v728 起换面本身不再触发重测，full 口径
             * 下 narrowWidths 恒定、判定收敛不再切档。 */
            var probeSys = probeMain.querySelector('.it[data-zu-key="sysmon"]');
            if (probeSys) { try { probeSys.innerHTML = sysmonFaceHtml(state.sysmonCfg, sysFrame, "full"); } catch (eProbe) { } }
            probe.appendChild(probeMain);
            return { wrap: probe, main: probeMain };
          };
          /* v757：继承抄写。容器在 body 下，探针不再继承条面的祖先。外壳带着条的类名（条根规则自带的字体 / 令牌照常生效），
           * 这里只补「外壳在容器里实际算出的」与条面不同的那几项：影响文字宽度的可继承属性（字重 / 字距 / 字体特性……）、
           * 自定义属性（宿主字号令牌 --ui-font-size 若定义在比 body 更深的祖先上，格面字号会走回退值、档位判错），以及
           * lang（影响中日韩字形回退）。外壳此时已在容器里，直接拿它的计算样式比；当前宿主一笔不抄。
           * 先比后读宽度：没有差异时不多出一次样式计算，有差异时读到的是补齐后的宽。
           * 属性名一律写 CSS 的连字符形式：CSSStyleDeclaration 的 getPropertyValue 对非自定义属性名先整体转小写再查、
           * setProperty 不认带大写字母的属性名——驼峰写法两头都是空操作、不报错（真实浏览器实测踩到；桩不照 CSSOM 写就查不出）。 */
          var zuProbeInherit = function (wraps) {
            var inherit = ["font-weight", "font-style", "font-stretch", "font-variant-caps", "font-variant-numeric", "font-variant-ligatures",
              "font-variant-east-asian", "font-variant-position", "font-variant-emoji", "font-feature-settings", "font-kerning", "font-optical-sizing",
              "font-variation-settings", "font-palette", "letter-spacing", "word-spacing", "text-transform", "font-synthesis", "font-synthesis-weight",
              "font-synthesis-style", "font-synthesis-small-caps", "text-rendering", "text-autospace", "text-spacing-trim", "direction",
              "word-break", "overflow-wrap", "line-break", "hyphens", "writing-mode", "tab-size", "text-wrap"];   // 后七项管换行与制表宽：条面格现在都是 nowrap，先比后抄、一致时不花钱
            var diff = [], wrapStyle, i, k, v, w, d;
            try {
              wrapStyle = getComputedStyle(wraps[0]);
              for (i = 0; i < inherit.length; i++) {
                k = inherit[i]; v = mainStyle.getPropertyValue(k);
                if (v && v !== wrapStyle.getPropertyValue(k)) diff.push([k, v]);
              }
              for (i = 0; i < mainStyle.length; i++) {   // 自定义属性随计算样式的下标枚举（不支持的引擎枚举不到：循环体不执行）
                k = mainStyle[i];
                if (k.indexOf("--") !== 0) continue;
                v = mainStyle.getPropertyValue(k);
                if (v && v !== wrapStyle.getPropertyValue(k)) diff.push([k, v]);
              }
              var langEl = main.closest ? main.closest("[lang]") : null;
              var lang = (langEl && !(langEl.contains && langEl.contains(wraps[0])) ? (langEl.getAttribute("lang") || "") : "");
              for (w = 0; w < wraps.length; w++) {
                for (d = 0; d < diff.length; d++) wraps[w].style.setProperty(diff[d][0], diff[d][1]);
                if (lang) wraps[w].lang = lang;
              }
              return diff.length + (lang ? 1 : 0);
            } catch (e) {   // 静默退化成「不抄继承」会让继承不一致的宿主档位判错而无从查起：留痕（只加不改，随 FATAL 落 diag）
              try { FATAL.probeInheritErr = String((e && e.stack) || e); } catch (e2) { }
              return -1;
            }
          };
          var probeFull = zuProbeClone("", "");
          var probeTight = zuProbeClone("zu-tight", "");
          var probeNarrow = zuProbeClone("zu-tight", "zu-narrow");
          probeMount.appendChild(probeFull.wrap);
          probeMount.appendChild(probeTight.wrap);
          probeMount.appendChild(probeNarrow.wrap);
          if (probeMount === probeHostEl) zuProbeInherit([probeFull.wrap, probeTight.wrap, probeNarrow.wrap]);
          try {
            var fullWidth = probeFull.main.getBoundingClientRect().width;
            var tightWidth = probeTight.main.getBoundingClientRect().width;
            /* 第三档：窄档自然宽，减去速度格自己的紧凑占位 = 其它格未折叠时在窄档下要占的宽（窄档真实空位判定用，见下）。
             * 不用「其它格当前占的宽」：别的格被折叠后空位反而变大，速度格升档又和它们的回展互相触发 */
            var probeMain = probeNarrow.main;
            var probeSpeedCell = probeMain.querySelector(".it.zu-speed");
            speedRoomOthers = probeMain.getBoundingClientRect().width - (probeSpeedCell ? probeSpeedCell.getBoundingClientRect().width : 0);
            narrowWidths = [fullWidth, tightWidth];
            narrowMeasureAt = trackNow; narrowFontKey = fontKey; narrowRebuildSeq = barRebuildSeq; narrowSig = contentSig;
          } finally { probeFull.wrap.remove(); probeTight.wrap.remove(); probeNarrow.wrap.remove(); }
        } else if (contentStale) {
          trackOvPending = true;   // 条面内容变了但距上次测量不足 1s：欠账保留，250ms 网格复核到满 1s 的那一拍重测
        }
        var room = main.clientWidth, ns = shrink;
        if (shrink === 0) ns = narrowWidths[0] > room + 1 ? (narrowWidths[1] <= room + 1 ? 1 : 2) : 0;
        else if (shrink === 1) ns = narrowWidths[0] + 24 <= room ? 0 : (narrowWidths[1] > room + 1 ? 2 : 1);
        else ns = narrowWidths[0] + 24 <= room ? 0 : (narrowWidths[1] + 24 <= room ? 1 : 2);
        /* v784：并入态显示模式（csPillMode full/icon）覆盖曾写在这里，但本窄宽状态机整块被
         * theme==="default" 门控而 csMode 只在药丸下成立＝死代码；icon 档实际由 csMount 的
         * zu-cs-icon 类（藏值面）＋行折叠实现，full 档无额外动作，删除 */
        if (ns !== shrink) {
          shrink = ns;
          bar.classList.toggle("zu-tight", shrink > 0);
          bar.classList.toggle("zu-narrow", shrink === 2);
          foldDirty = true;   // 档位切换即重算折叠（折叠仅在 shrink===2 生效）
          try { sysmonApplyFace(); } catch (e) { }   // v356：format:"auto" 的系统状态面随档位切换（探针节流与迟滞沿用窄宽状态机，无新探针）
        }
        /* 窄档真实空位（speed-chip-stable-slot.md（git 历史）「窄档按真实空位」）：整条进窄档多因别的格放不下，压缩后常余大量
         * 空间，带状态词的速度面不必跟着收成「图标+数值」。空位 = 容器宽 − 其它格未折叠时在窄档下要占的宽
         * （speedRoomOthers，上面探针的第三档量得）——与折叠状态、速度格自身宽度都无关，不构成反馈环；装得下速度格
         * 固定宽（窄档 6.6em × 格字号）+ 右侧间隙 10px + FOLD_HYS 才升档，不够立即降（v459：宽度不随标签变，roomy 只管显示）。
         * 只在默认样式的窄档、既有 250ms 检查里执行，无新增测量；完成态本就无标签，不受影响。 */
        var speedRoomy = false;
        if (shrink === 2 && speedRoomOthers > 0) {
          var speedCell = main.querySelector(".it.zu-speed");
          if (speedCell) {
            var speedLeft = room - speedRoomOthers;
            var speedNeed = 6.6 * parseFloat(getComputedStyle(speedCell).fontSize) + 10;   // v459 与窄档速度格固定宽 6.6em（v746：默认条非窄档放宽到 7.6em，窄档不变）及其后分隔线 10px 间隙同源
            speedRoomy = speedLeft >= speedNeed + (bar.classList.contains("zu-sp-roomy") ? 0 : FOLD_HYS);
          }
        }
        if (speedRoomy !== bar.classList.contains("zu-sp-roomy")) {
          bar.classList.toggle("zu-sp-roomy", speedRoomy);
          foldDirty = true;   // 速度格占位变了，折叠重算一遍（占位在空位之内，不会因此折叠）
        }
      }
      var rightClip = state.theme === "default" && main.scrollLeft + main.clientWidth < main.scrollWidth - 1;
      var leftClip = state.theme === "default" && main.scrollLeft > 1;
      main.classList.toggle("zu-clip", rightClip);
      main.classList.toggle("zu-clip-left", leftClip);
      /* v352 优先级折叠（PR #345）：窄宽三档（完整/紧凑/藏次要）之后的空间不足由整格折叠
       * 接管——仅在 shrink===2（次要已藏）仍溢出时启用，宽了先经窄宽状态机恢复，折叠再
       * 按 FOLD_HYS 迟滞回展。全折仍装不下回到上面的横滚+渐隐兜底。 */
      syncBarOverflow();
      if (typeof csMode !== "undefined" && csMode && typeof csSyncWidth === "function") csSyncWidth();   // v779：并入态自测宽帽＋分界线，随对账段节奏（≤250ms；挂载当拍已在 csMount 预帽一次）；v784 typeof 守卫（VM 切片沙箱）
    }
    moreButton.addEventListener("click", function (e) {
      e.stopPropagation();
      if (morePanel.classList.contains("open")) { closeMore(true); return; }
      closeSettings(false);
      hideTip(true, "bar-hidden");
      if (subPopOpen()) subPopClose(false, "bar-hidden");   // 先收子代理浮层，避免菜单与浮层双层叠放
      moreEntriesSync();
      morePanel.classList.add("open");
      moreButton.setAttribute("aria-expanded", "true");
      barMorePosition();
      var first = morePanel.querySelector(".zu-more-option");
      if (first && first.focus) first.focus();   // 焦点入菜单：Escape/方向键从菜单内生效（APG menu 模式）
    });
    morePanel.addEventListener("click", function (e) {
      var option = e.target && e.target.closest && e.target.closest(".zu-more-option");
      if (!option) return;
      e.stopPropagation();
      var key = option.dataset.zuKey;
      if (key === "quota") {   // issue 982：状态栏额度格被折叠进菜单——以 ··· 按钮为锚打开来源面板（它不走统计卡 tooltip）
        closeMore(false);
        if (typeof quotaBarOpen === "function") quotaBarOpen();
        return;
      }
      if (key === "sub") {
        if (subPopOpen() && subPopEntry === moreButton && subPopMode === "pinned") {
          closeMore(true);   // pinned 再点入口=关浮层，焦点归还 ⋯ 按钮（对齐 .zu-sub 的 re-click 契约）
          subPopClose(false, "re-click");
        } else {
          closeMore(false);
          subPopShow(moreButton, true);
        }
        return;
      }
      var cell = main.querySelector('.it[data-zu-key="' + (option.dataset.zuKey || "") + '"]') || option.__zuCell;   // 点击现查：__zuCell 可能已被条面重建甩断
      var tipContent = cell && cell.isConnected && cell.dataset.zuFolded === "1" ? cell.__tip : option.__tip;
      if (tipContent) {
        moreButton.__tip = tipContent;   // 点击时从活格现取，不用打开菜单瞬间的快照
        closeMore(false);
        moreButton.focus();
        showTipFor(moreButton);
      }
    });
    morePanel.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { e.stopPropagation(); closeMore(true); hideTip(true, "escape"); return; }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
      var options = Array.prototype.slice.call(morePanel.querySelectorAll(".zu-more-option"));
      if (!options.length) return;
      e.preventDefault();
      var idx = options.indexOf(document.activeElement);
      var next = e.key === "ArrowDown" ? (idx < 0 ? 0 : idx + 1) :
        e.key === "ArrowUp" ? (idx < 0 ? options.length - 1 : idx - 1) :
        e.key === "Home" ? 0 : options.length - 1;
      if (next < 0) next = options.length - 1;
      else if (next >= options.length) next = 0;
      if (options[next] && options[next].focus) options[next].focus();
    });
    moreButton.addEventListener("keydown", function (e) {
      /* 焦点停在按钮上时菜单已开（外点关过又点开等路径）：Escape/↓ 也要可达 */
      if (!morePanel.classList.contains("open")) return;
      if (e.key === "Escape") { e.stopPropagation(); closeMore(false); hideTip(true, "escape"); }
      else if (e.key === "ArrowDown") {
        e.preventDefault();
        var firstOpt = morePanel.querySelector(".zu-more-option");
        if (firstOpt && firstOpt.focus) firstOpt.focus();
      }
    });
    listenGlobal(document, "pointerdown", function (e) {
      if (!morePanel.contains(e.target) && !moreButton.contains(e.target)) closeMore(false);
    }, true);
    /* F-01（specs/perf-lag-reduction.md 规则 26）：「每 5 秒同步全量 mount 诊断到 __zusageDiag.mount」只在
     * 插件状态 diag === true（主进程随 pushPluginState 推来的布尔，旧主进程缺失按 false）时执行；
     * 首帧与挂载形态切换后的首帧仍写一次——主进程首个推送帧恒写 diag 文件，mount 字段要完整。
     * 记账先于构建（与原 lastMountDiagAt 先记后建同款）：构建抛错不会变成逐帧重试。FATAL.* 计数字段不受影响。 */
    var mountDiagMode = "";
    function mountDiagDue(mode) {
      var first = mode !== mountDiagMode;
      var diagOn = typeof zuPluginDiagOn === "function" ? zuPluginDiagOn() : false;
      if (!first && !(diagOn && Date.now() - lastMountDiagAt > 5000)) return false;
      mountDiagMode = mode; lastMountDiagAt = Date.now();
      return true;
    }
    function trackKick() {
      if (trackArmed || inactive() || document.hidden) return;
      trackArmed = true;
      frame = requestAnimationFrame(track);
    }
    function track() {
      if (inactive()) return;   // 旧实例罢工，把舞台让给新实例
      var trackMarkT0 = null;   // v500 观测插桩改体内打点：只计实跑帧，空闲门早退帧不计
      try {
        /* v115：窗口不可见（最小化/被遮挡）时整帧跳过——渲染无意义；rAF 在多数后台形态
         * 已停发，这里兜住仍派帧的平台/形态。F-01 规则 21：这一帧早退后不再自调度（尾部的
         * trackKick 见隐藏即拒），恢复可见由 onVisibilityResume(…, 0) 重启（heavy 拍兜底），
         * 不再依赖后台仍派帧续上。 */
        if (document.hidden) return;
        syncExcBubble();   // 超限气泡：显示/隐藏/贴条定位（内部自判状态，隐藏分支零开销）
        /* F-01（规则 24）：药丸面的重挂检测（宿主把输入卡挪进新的 highspeed 外层等）原先靠 body 子树观察器
         * 顺带命中；hcObserver 收窄到 body 直属子节点后改由逐帧循环兜住——两次属性读取，非药丸档零开销，
         * 新祖先仍在其 highspeed 标记变化之前被 pillObserver 接管（不依赖 600ms 的 heavy）。 */
        if (pillSurface && pillSurface.parentElement !== pillParent) queuePillSurface();
        /* v566：宿主打开原生设置页或高优先级原生模态/alertdialog（非插件 qdGrantBusy 临时让位）时
         * 必须在 !composer 早退、compact 早退与 cardMode 空闲门之前立即收起设置中心，防止插件 z-popover
         * 遮罩压住宿主 z-50 原生对话框造成死锁；关闭态短路零开销，且普通 hideBar 临时隐藏不关设置。
         * 信号驱动批：检测随崩塌守卫走（Portal 挂卸/面板开合当帧、否则 ≤1s/面板开 250ms 廉价结构
         * 探针）——真值判定（querySelectorAll + isElVisible）原样保留，只是不再逐帧空转。
         * 守卫在 !composer / compact 早退**之前**求值（仅面板打开期间付这次廉价求值）：两条早退路径同样要能
         * 安排并执行本检测——P4 回归（宿主 alertdialog 压住设置中心造成死锁）正是在这两条早退上守住的；
         * 守卫若排在早退之后，这两条路径上永不求值、「面板打开当帧」的一次性标志也永不置位。 */
        var trackNow = Date.now(), trackGuardEvaluated = false, trackGuarded = false;
        if (panel.classList.contains("open")) { trackGuarded = trackGuardDue(trackNow); trackGuardEvaluated = true; }
        if ((trackGuarded || trackV566Once) && panel.classList.contains("open") && !(typeof qdGrantBusy !== "undefined" && qdGrantBusy)) {
          trackV566Once = false;   // 一次性：面板打开瞬间的 v566 检测（守卫帧照常重评）
          var zuHostSettingsNow = (composer && composer.isConnected && inSettingsView(composer));
          if (!zuHostSettingsNow) {
            try {
              /* 隐藏节点可能先于可见设置页出现，任一可见即命中（R2 复审 MINOR 收敛） */
              var zuSpEls = document.querySelectorAll('[data-testid="settings-page"],[data-settings-content-frame],[data-settings-panel-frame]');
              for (var zuSpI = 0; zuSpI < zuSpEls.length; zuSpI++) {
                if (typeof zuSettingsCoord === "object" && zuSettingsCoord && typeof zuSettingsCoord.isElVisible === "function") {
                  if (zuSettingsCoord.isElVisible(zuSpEls[zuSpI])) { zuHostSettingsNow = true; break; }
                } else { zuHostSettingsNow = true; break; }
              }
            } catch (eSp) { }
          }
          if (zuHostSettingsNow || modalOpenCached()) closeSettings(false);
        }
        if (!composer || !composer.isConnected) { hideSince = 0; hideBar(); return; }
        if (compactBarHidden()) {
          /* v146 精简模式：条已 display:none，几何/显隐/收缩全部停用（超限气泡由
           * syncExcBubble 的 curDisplay 门自兜隐藏）；面板周期跟随与诊断保留，帧循环自续。 */
          everMounted = true;
          if (typeof quotaFloatCache !== "undefined" && quotaFloatCache) trackCompactQuotaFloat();
          positionSubPop();   // v566：设置中心已改为视口 CSS 居中，compact 早退不再逐帧定位设置面板
          if (slot === 0 && mountDiagDue("compact")) {
            FATAL.mount = {
              version: VERSION, mode: "compact", theme: themeDark ? "dark" : "light", picked: pickedSid,
              tpsChip: !!(tpsChipCache && tpsChipCache.isConnected),
              quotaChip: !!(quotaChipCache && quotaChipCache.isConnected),
              gitChip: !!(gitChipCache && gitChipCache.isConnected)
            };
          }
          return;
        }
        if (csMode || csWanted()) {
          /* v779（issue 903）并入形态对账：每帧纯引用读取（csBox/bar/csRow 的 isConnected 与
           * 父子关系），React 整子树重挂/换卡后按引用补挂；失败回退链与 applyBarTheme 一致 */
          csTrackReconcile();
        } else if (cardMode) {
          /* v80 in-card 对账：React 整子树重挂（切会话 key 变化）会连外来节点一起丢，
           * 帧率级检查补挂；卡片本身被重建时 cardCache 断连，heavy 低频重找后再挂 */
          if (!bar.isConnected || bar.parentElement !== (cardHost || cardCache)) {
            cardMode = mountInCard();
            if (!cardMode) mountBelowCard();
          }
        } else if (cardCache && (state.theme === "pill" || !paddedCard || paddedCard.style.marginBottom !== CARD_MARGIN)) {
          ensureCardPad();   // 流式期间 React 重置内联边距时立刻补回（仅 below-card 兜底形态）
        }
        trackObserveGeo();   // ResizeObserver 目标随 composer/卡片宿主重挂重绑（引用未变时仅两次比较）
        /* v444（issue #452）+ 信号驱动批（specs/perf-lag-reduction.md 规则 19）：内嵌形态的条随输入卡片
         * 排版，几何读取只服务于显隐与溢出对账；宿主每帧改 DOM（流式输出/打字/虚拟列表滚动）时，这些
         * 读取会把本帧的样式重算与布局强制进本回调（真机实测 track 占渲染主线程 5.7–6.2%，93% 是读
         * 几何时被强制的样式重算与布局）。
         * 上方补挂对账仍每帧（纯 DOM 引用读取）；下方几何段在 cardMode 下按信号执行：脏标（条面重建/
         * 条面滚动/解除让位抑制/ResizeObserver 尺寸信号）、cardMode 翻转、视口变化（既有逐帧标量比较）
         * 立即读；视口保持期、⚙ 面板/子代理浮层/⋯ 菜单打开或收条迟滞（hideSince）未决期间逐帧；
         * 崩塌守卫到期（结构变化或 1s/250ms 廉价结构探针）读一次；溢出对账欠账到期走只读溢出段的轻量帧。
         * 其余帧零几何读取。药丸与 below-card 悬浮形态（cardMode 为假）不设门——条不随卡片排版，逐帧跟随。 */
        /* trackNow 已在本帧开头的 v566 守卫处取过（同一帧只用一个时刻，时钟回拨判定与守卫共用） */
        /* 时钟回拨：保持期截止时刻只在此前的视口变化时写入，回拨后会落在「未来」，不作废则门被撑开、逐帧执行到
         * 时钟追上。先于视口判断作废——回拨与视口变化落在同一帧时，本帧的视口变化照常重新武装保持期。 */
        if (trackNow < trackAt) trackFastUntil = 0;
        if ((innerWidth || 0) !== trackVw || (innerHeight || 0) !== trackVh) {
          trackVw = innerWidth || 0; trackVh = innerHeight || 0;
          trackDirty = true; trackFastUntil = trackNow + TRACK_FAST_MS;
        }
        trackFrames++;
        if (!trackGuardEvaluated) trackGuarded = trackGuardDue(trackNow);   // 面板关着时守卫到几何段才求值（关闭态在早退段零开销）
        /* v779：并入形态与 in-card 同为「随宿主排版」——几何段用同一信号门（geoFlow=cardMode||csMode） */
        var geoFlow = cardMode || csMode;
        if (geoFlow && trackNow >= trackFastUntil && !subPopOpen() && !morePanel.classList.contains("open") &&
            geoFlow === trackCard && !trackDirty && !hideSince && !trackGuarded &&
            !(trackNoRo && (trackNow - trackAt < 0 || trackNow - trackAt >= TRACK_IDLE_MS))) {
          /* 无信号帧：溢出对账欠账也未到期时整帧零几何读取；到期则把对账排到浏览器渲染之后（v728，见 trackOvTimer） */
          if (!(trackOvPending && (trackNow < trackOvAt || trackNow - trackOvAt >= TRACK_OV_MS))) return;
          if (curDisplay === "none") { trackOvPending = false; return; }   // 条隐藏期间不补账（复显由信号驱动全量帧）
          /* 已有在途的渲染后任务：欠账留给它，不在这里销账——它若因「排程后已被信号帧对过账」而作废，这笔欠账还在，
           * 下一帧重新排任务补上（在途期间销账会让这笔欠账丢到下一个信号帧。审查发现） */
          if (trackOvPosted) return;
          trackOvPending = false;
          if (typeof setTimeout !== "function") { trackOverflowPass(trackNow); positionSubPop(); everMounted = true; return; }   // 无定时器的沙箱：退回同步对账（与原轻量帧同款收尾）
          trackOvPosted = true; trackOvSchedAt = trackOvAt; trackOvTimer = setTimeout(trackOverflowAfterRender, 0);
          return;
        }
        trackCard = geoFlow; trackDirty = false; trackAt = trackNow; trackPasses++;
        if (typeof perfMs === "function") trackMarkT0 = perfMs();   // 实跑帧起点（空闲门早退的帧不置位，finally 不打点）
        var r = composer.getBoundingClientRect();
        var hostSettingsOpen = inSettingsView(composer);
        var hostModalOpen = modalOpenCached();
        var on = r.width > 60 && r.height > 14 && r.bottom > 0 && r.top < innerHeight &&
          !ghostOf(composer) &&          // 设置页等幽灵壳（opacity-0/inert）：视觉已隐藏（v61，v115 TTL 缓存）
          !hostSettingsOpen &&           // v91：设置页排除的第四处收口——已绑到设置页编辑框时不显示（防其它绑定路径漏排除）
          !hostModalOpen &&              // v62：模态弹窗（模型配置等）打开时整体收起，弹窗内容不归条管（issue #9；v115 TTL 缓存）
          (reallyVisible(composer, true) || coverOK(composer));
        if (!on) {
          if (slot === 0) diagHidden(r);   // 隐藏现场周期转储（v61，节流 4s；仅 0 号实例写，槽位共享）
          // 迟滞：连续 400ms 判定不可见才隐藏，瞬时失败（流式装饰层等）不闪
          if (!hideSince) hideSince = Date.now();
          if (Date.now() - hideSince > 400) { hideBar(); hideSince = 0; }   // 收条完成即回零：门重新闭合，复显由守卫/信号驱动
          return;
        }
        hideSince = 0;
        /* v177：让位抑制期间不得复显——dedupBars 只在 heavy（600ms）里锁 dupSuppress，
         * track 每帧无条件复显会把抑制打穿（首帧隐藏、次帧复显，此后 heavy 因已锁不再隐藏
         * = 双条永久并存，Windows 最小化/还原场景失效）。复显在 heavy 解除抑制后的下一帧发生。 */
        /* v779：行并入形态恢复显形必须写 display:contents——内联 flex 会压过行态 contents 规则，
         * bar 变回实体盒（width:max-content 拒收缩）整盒溢出盖到原生胶囊上（⚙ 被盖事故的根因）；
         * curDisplay 哨兵仍用 "flex"（各处比较语义不变），仅内联值按形态分流 */
        if (!dupSuppress && curDisplay !== "flex") {
          bar.style.display = (csMode && csBox && csBox.getAttribute("data-zu-kind") === "row") ? "contents" : "flex";
          curDisplay = "flex";
        }
        if (state.theme === "pill" && !csMode) {   // v779：并入态条在原生行内，无让位带/底部跟随/可见性翻转
          /* v784：药丸浮动态（含并入宽限期/宿主无行回退）必须绑 pillSurface——垫高目标与 margin
           * floor 都取自它（否则 pad=barH 少 16px，dock 场景 gapAbove −8 实证）；!pillSurface 门＝稳态零开销 */
          if (!pillSurface) bindPillSurface();
          ensureCardPad();
          adjustPillBottom();
          /* 不安全（无法让位且会盖住输入区）时不整条 display 切换：visibility 隐藏保持
           * offsetHeight 可测，几何/布局恢复后下一帧自动复显，无每帧显隐抖动。 */
          var wantVisibility = pillUnsafe ? "hidden" : "";
          if (bar.style.visibility !== wantVisibility) bar.style.visibility = wantVisibility;
        }
        /* 悬浮在输入框视觉卡片正下方（v58 定位回归）：v55-v57 改贴窗口底，新对话 hero 页
         * 输入框垂直居中时条与输入框彻底脱钩（用户点名回退）。让位带 24px 比条高+顶缝
         * 短 ~7px，条底落进原生底部留白、距窗口底 ~7px —— v54 的"条下 15px 空白"不复发。
         * 水平仍与卡片左缘对齐 */
        var anchor = (state.theme === "pill" && (pillLayoutAnchor || pillSurface)) || cardCache || composer;
        var ar = anchor.getBoundingClientRect();
        if (typeof quotaFloatCache !== "undefined" && quotaFloatCache && !dupSuppress) {
          var quotaAnchor = quotaFloatAnchorElement();
          positionQuotaFloat(quotaAnchor === anchor ? ar : quotaAnchor.getBoundingClientRect());
        }
        if (!cardMode && !csMode) {
          /* 悬浮在输入框视觉卡片正下方（v58 定位回归）：v55-v57 改贴窗口底，新对话 hero 页
           * 输入框垂直居中时条与输入框彻底脱钩（用户点名回退）。让位带 24px 比条高+顶缝
           * 短 ~7px，条底落进原生底部留白、距窗口底 ~7px —— v54 的"条下 15px 空白"不复发。
           * 水平仍与卡片左缘对齐。v80 起仅 below-card 兜底形态走这里；v779 起并入形态同样跳过
           * （条在工具栏 flex 流内，无 fixed 定位）。 */
          var left = Math.round(ar.left);
          var capChanged = false;
          /* 药丸与卡片底边间距 8px、距窗口底 8px（用户规格 2026-10-29）；默认兜底形态维持 4px/2px。 */
          var pillGap = state.theme === "pill" ? 8 : 4;
          var bottomGap = state.theme === "pill" ? 8 : 2;
          var bottomLimit = state.theme === "pill" && pillBottomLimit !== null ? pillBottomLimit : innerHeight;
          var top = Math.max(8, Math.min(Math.round(ar.bottom + pillGap), bottomLimit - bar.offsetHeight - bottomGap));
          if (state.theme === "pill") {
            var available = Math.max(0, Math.min(ar.width, innerWidth - 16));
            var maxW = Math.round(available) + "px";
            if (bar.style.minWidth) bar.style.minWidth = "";
            if (bar.style.maxWidth !== maxW) { bar.style.maxWidth = maxW; capChanged = true; }
            var width = bar.getBoundingClientRect().width;
            left = Math.max(8, Math.min(Math.round(ar.left + (ar.width - width) / 2), Math.round(innerWidth - width - 8)));
            zuPillSpeedTierSync(width, available);
          } else {
            /* 宽度锁死卡片（v63 对齐，v66 收缩）：min=max-width = 卡片实测宽。 */
            var minW = Math.max(60, Math.round(ar.width));
            if (bar.style.minWidth !== minW + "px") { bar.style.minWidth = minW + "px"; capChanged = true; }
            if (bar.style.maxWidth !== minW + "px") { bar.style.maxWidth = minW + "px"; capChanged = true; }
          }
          if (left !== lastPos[0] || top !== lastPos[1]) {
            bar.style.left = left + "px"; bar.style.top = top + "px";
            lastPos = [left, top];
          }
          /* Quota Monitor 1.1 R2：悬浮条的宽帽变了就让额度组按新帽当场重选。这条路上每帧只跟帽与定位，组内选级原先只在
             低频 heavy 的 enhanceQuotaChip 与数据帧的 render 里做——拖拽收窄窗口时药丸条逐帧变窄，额度格要等约 250ms 才收，
             期间被条裁掉（真实 Electron 4.2.1 隔离实例实录：条右缘始终贴着输入框，额度面越出条右缘最多 180px）。
             quotaBarSync 每次只量一次几何，几何与内容签名都没变时不重选；帽没变的帧不调。 */
          if (capChanged && state.quotaBarOn && state.quotaEnabled && typeof quotaBarSync === "function") quotaBarSync();
          /* issue #517：悬浮形态（药丸+兜底）都遮滚动内容，裁线=min(条上缘, 卡下缘)——
           * 贴卡下缘清空 gap 区；pillUnsafe（条 visibility 隐藏、没有可见条顶在那里）
           * 时不裁，防止只裁掉卡底一条却无条遮挡。每帧调用，函数内幂等。 */
          syncPillClip(pillUnsafe ? null : Math.min(top, Math.round(ar.bottom)));
        }
        /* 溢出对账段（窄宽探针/裁剪标注/折叠对账，见 trackOverflowPass）：内嵌形态至多每 TRACK_OV_MS
         * （250ms）一次；错过节流的宽度类信号记 trackOvPending，由届满轻量帧补账。悬浮/药丸形态
         * （cardMode 为假）不节流，保持原逐帧。节流基线由 trackOverflowPass 在对账段真正可执行时
         * 自行推进（量不出容器宽的环境不推进，保持旧逐段对账行为）。 */
        /* Quota Monitor 1.1 R2：并入形态下节流窗内的信号帧——宽帽与组内选级当场跟上（理由见 csSyncWidthLive） */
        if (csMode && trackNow >= trackOvAt && trackNow - trackOvAt < TRACK_OV_MS) csSyncWidthLive();
        if (!(cardMode || csMode) || trackNow < trackOvAt || trackNow - trackOvAt >= TRACK_OV_MS) {
          trackOvPending = false;
          trackOverflowPass(trackNow);
        } else if (cardMode || csMode) {
          trackOvPending = true;   // 本帧欠账：一次性宽度信号不因节流丢失（轻量帧不读显隐）
        }
        positionSubPop();
        everMounted = true;
        if (slot === 0 && mountDiagDue(csMode ? "composer" : cardMode ? "in-card" : "below-card")) {
          var br = bar.getBoundingClientRect(), bh = null;
          try { bh = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2); } catch (e) { }
          FATAL.mount = {
            version: VERSION, mode: csMode ? "composer" : cardMode ? "in-card" : "below-card", bodyPE: (function () { try { return getComputedStyle(document.body).pointerEvents; } catch (e) { return ""; } })(),
            panes: diagPanes(),
            theme: themeDark ? "dark" : "light",
            /* 字体跟随（v64）实测：条面计算字体 + 客户端两个字体变量的原值（验证 var 命中） */
            font: (function () {
              try {
                var rs = getComputedStyle(document.documentElement), cs = getComputedStyle(bar);
                return { fam: String(cs.fontFamily).slice(0, 90), size: cs.fontSize,
                  mono: String(rs.getPropertyValue("--font-mono")).slice(0, 80).trim(),
                  ui: String(rs.getPropertyValue("--ui-font-size")).trim() };
              } catch (e) { return "ERR:" + e; }
            })(),
            tip: (function () { return { stats: tipStats, disp: tip.style.display, barRect: (function () { var b = bar.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; })() }; })(),
            composerRect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
            anchorRect: [Math.round(ar.left), Math.round(ar.top), Math.round(ar.width), Math.round(ar.height)],
            barRect: [Math.round(br.left), Math.round(br.top), Math.round(br.width), Math.round(br.height)],
            /* 条中心命中元素：若被应用层盖住（z 序问题）此处直接暴露 */
            barHit: bh ? bh.tagName + "." + String(bh.className).slice(0, 40) : String(bh),
            bottomGap: Math.round(innerHeight - ar.bottom),
            nativeCtx: nativeCtxVal,
            quota: { providerId: effectiveQuotaProvider(), modelId: quotaModel, sourceId: quotaSourceId,
              selected: !!quotaSelection, status: lastQuota ? lastQuota.status : "unavailable", chip: !!quotaChipCache },
            trackFrames: trackFrames, trackPasses: trackPasses,   // v444：空闲门是否生效的现场证据（内嵌空闲态执行次数远小于帧数）
            picked: pickedSid,
            exc: excOn ? (excGone ? "on-gone" : "on") : 0,
            href: String(location.href).slice(0, 120),
            lsVals: (function () {
              try {
                var out = [];
                Object.keys(localStorage).forEach(function (k) {
                  /* 只转储本插件命名空间：宿主 localStorage 可能存任意键值（含会话/令牌类
                   * 数据），诊断文件不该整库带走（2026-10-24 审计 O9）。 */
                  if (String(k).indexOf("zusage") !== 0) return;
                  out.push(k + " = " + String(localStorage.getItem(k)).slice(0, 90));
                });
                var wk = [];
                Object.keys(window).forEach(function (k) {
                  if (/zcode|session|store|state|tab/i.test(k)) wk.push(k);
                });
                out.push("WINDOW_KEYS=" + wk.join("|").slice(0, 300));
                return out.join("\n").slice(0, 7000) || "(none)";
              } catch (e) { return "ERR:" + e; }
            })(),
            lastSessionVals: (function () {
              try {
                var out = [];
                Object.keys(localStorage).forEach(function (k) {
                  if (/last-session/i.test(k)) out.push(k.slice(22) + "=" + String(localStorage.getItem(k)).slice(0, 50));
                });
                return out.join(" | ").slice(0, 1000) || "(none)";
              } catch (e) { return "ERR:" + e; }
            })(),
          };
        }
      } catch (e) {
        trackNoteErr(e);
      } finally {
        if (trackMarkT0 != null && typeof zuPerfMark === "function" && typeof perfMs === "function") zuPerfMark("track", perfMs() - trackMarkT0);
        trackArmed = false;
        trackKick();   // 自调度循环：异常绝不能杀死循环（setInterval 无此问题，rAF 有）；隐藏帧不再自调度（F-01 规则 21：trackKick 见隐藏/失活即拒）
      }
    }
    function trackNoteErr(e) {   // track 与渲染后对账共用：5s 限频写 FATAL.trackErr
      if (Date.now() - (track.errAt || 0) > 5000) {
        track.errAt = Date.now();
        FATAL.trackErr = String((e && e.stack) || e);
      }
    }
    /* v728 渲染后轻量对账：只跑溢出段（对账欠账：条面内容重建 / 错过对账门的宽度类信号 / 探针的低频复核），不做任何
     * 显隐读取。由 track 的无信号帧经 setTimeout(0) 排到浏览器渲染之后（见 trackOvTimer 处注释）；到点时实例已失活、
     * 文档已隐藏或条已隐藏则不补。耗时照旧计入 track 插桩（口径不变）。 */
    function trackOverflowAfterRender() {
      trackOvTimer = 0; trackOvPosted = false;
      if (inactive()) return;
      if (document.hidden) { trackOvPending = true; return; }   // 排队后文档转隐藏：欠账重记，切回可见后的无信号帧再补（否则这次内容变化漏对账）
      if (curDisplay === "none") return;   // 排队后条被收起：不补账（复显由信号驱动全量帧）
      /* 排程后、到点前已有信号帧跑过全量段（主线程被长任务挡住时本任务会晚于下一帧）：溢出已对过账，这次作废，不重复读几何
       * （对账幂等，只是白跑一趟；审查发现） */
      if (trackOvAt !== trackOvSchedAt) return;
      trackOvPending = false;   // 本趟对账覆盖在途期间新记的欠账（探针满 1s 的低频复核欠账由对账段自己重记）
      var t0 = typeof perfMs === "function" ? perfMs() : null;
      try {
        trackOverflowPass(Date.now());
        positionSubPop();
        everMounted = true;
      } catch (e) { trackNoteErr(e); } finally {
        if (t0 != null && typeof zuPerfMark === "function" && typeof perfMs === "function") zuPerfMark("track", perfMs() - t0);
      }
    }

    /* v444：条面横向滚动后的下一帧重判裁剪渐隐（zu-clip/zu-clip-left）——事件只置脏标、不读几何；
     * 监听挂在条内 main 上，经 listenGlobal 登记，随实例 dispose 摘除。 */
    listenGlobal(main, "scroll", function () { trackDirty = true; });

    heavyTimer = visInterval(heavy, 600);   // F-01 规则 21：隐藏期间任务回调不执行（原生 id 仍归本实例，dispose 照旧 clearInterval）
    heavy();
    trackKick();
    /* v105：弹层压缩按钮的即时重注入观察器。弹层经 Portal 挂 body 时开/关即 body 直属子层增删，rAF 去抖
     * 合并同帧爆发；自身注入也会触发下一轮回查（存在性幂等，无环）。异常只降级为 heavy 兜底。
     * F-01（规则 24，issue #518）：只观察 document.body 的直属子节点（childList，不开 subtree）——
     * 此前 subtree:true 让流式期聊天区的每个节点插入都触发本回调（body 子树观察器风暴）；弹层内部
     * 重渲染改由 heavy（600ms）对账兜回。压缩分隔线标注不再由本观察器驱动：改由快照帧到达
     * （08 分片 render 尾部）、切回可见（api.trackResume）与 heavy 对账驱动，签名幂等、无变化不写 DOM。 */
    var hcObserver = null, hcObsQueued = false;
    try {
      hcObserver = new MutationObserver(function () {
        /* 信号驱动批（规则 19）：body 直属子层增删 = 弹层/对话框 Portal 挂卸 → 崩塌守卫失效
         * （v62 模态收条 / v566 宿主设置页收 ⚙ 的结构信号），下一帧全量几何段重判。 */
        trackGuardStale = true;
        if (state.theme === "pill" && pillSurface && pillSurface.parentElement !== pillParent) queuePillSurface();
        if (hcObsQueued) return;
        hcObsQueued = true;
        requestAnimationFrame(function () {
          hcObsQueued = false;
          syncCompactBtn();
          syncModelPeakBadges();   // v480：模型选择器弹层打开/行重建的即时重注入路径
        });
      });
      hcObserver.observe(document.body, { childList: true, subtree: false });
    } catch (e) { FATAL.cptErr = String(e); }

    syncPanel();
    csNativeHideApply();   // v779：启动即应用原生胶囊显隐（与并入形态无关的用户偏好）
    if (state.data) render(state.data);   // 已有共享数据（后 spawn 的实例）直接渲染，不用零值覆盖
    else render({ session: {}, last_turn: {}, today: {}, context_window: 0 });
    if (typeof zuCommunityPrefBootOnce === "function") zuCommunityPrefBootOnce();   // T025：实例首次就绪，槽空则只读一次 market-config-get（§5.4 启动只读，坏回包不重试零轮询；00 分片 T025 块）

    function dispose() {
      if (instanceDisposed) return;
      if (panel.classList.contains("open")) { try { closeSettings(false); } catch (eClose) { } }
      else if (typeof zuSettingsCoord === "object" && zuSettingsCoord && typeof zuSettingsCoord.deactivate === "function") {
        try { zuSettingsCoord.deactivate(settingsOwnerId); } catch (eDeact) { }
      }
      if (typeof epTestStop === "function") epTestStop();
      if (typeof __perfDiag !== "undefined" && __perfDiag && __perfDiag.cancelIfOwner) { try { __perfDiag.cancelIfOwner(typeof __perfDiagOwner !== "undefined" ? __perfDiagOwner : undefined); } catch (e) { } }   /* v670：只取消本实例武装的采样，不掐别人 */
      syncCompactionRows(true);
      instanceDisposed = true;
      /* 建议下一条提示词：实例销毁后不再有心跳来清理，必须显式摘除该 pane 的订阅、定时器与浮层 */
      if (typeof zuSuggestDetachPane === "function") { try { zuSuggestDetachPane(typeof api !== "undefined" ? api : null); } catch (eSug) { } }
      if (typeof cancelSubLiveUpdate === "function") cancelSubLiveUpdate();   // pane dispose cancels a queued child-store display projection
      if (typeof zuAhSettingsDispose === "function") zuAhSettingsDispose();
      if (typeof zuCommunityOpenDispose === "function") zuCommunityOpenDispose();   /* T021：社区打开提示条、在途记录与上限定时器随实例销毁（09 分片 T021 块） */
      if (typeof zuCommunityNavDispose === "function") zuCommunityNavDispose();   /* T028：侧栏社区导航入口随实例销毁释放持有，末持有者摘本代节点（引用计数，specs/community.md §3.2） */
      if (typeof zuPetLibClose === "function") { try { zuPetLibClose(true); } catch (e) { } }   // v554：宠物库弹窗随实例销毁收起（文档级单例，05-pet-library-ui）
      try { if (zuQdIoObj && typeof ZuQuotaDetail !== "undefined" && ZuQuotaDetail) ZuQuotaDetail.release(zuQdIoObj); } catch (eQd) { }   // 套餐额度详情：实例销毁即撤销其弹框绑定
      clearInterval(heavyTimer);
      /* v498：先走 startLiveSpeed 的 stop 路径（桌面=退订桥并清实例心跳，手机=空清理），下面
       * 的 clearInterval 与 bridgeDetach 兜底字面量、均与之幂等（评审 r1 MINOR-2：stop 不再
       * 悬空；复审修复：stop 本体即含 bridgeDetach，满足规格「stop 退订并清理实例计时器」）。 */
      if (typeof stopLiveSpeed === "function") stopLiveSpeed();
      clearInterval(bridge.timer);   // v71：pane 销毁即停能力检测并释放 store 订阅
      clearInterval(subRateTimer);   // v97：子代理面板速率刷新定时器
      subRateTimer = 0;
      subPopMode = "closed"; subPopEntry = null; subPopSig = "";   // v217：浮层态随实例销毁复位
      if (subPopHideTimer) { clearTimeout(subPopHideTimer); subPopHideTimer = 0; }
      /* v244：重启请求在途的两路还原定时器随实例销毁（热重载后旧实例闭包不留 90s 滞留） */
      if (relaunchAckTimer) { clearTimeout(relaunchAckTimer); relaunchAckTimer = 0; }
      if (relaunchAliveTimer) { clearTimeout(relaunchAliveTimer); relaunchAliveTimer = 0; }
      if (relaunchConfirmTimer) { clearTimeout(relaunchConfirmTimer); relaunchConfirmTimer = 0; }   // v379 review：5s 确认还原定时器随实例销毁
      if (typeof stopQianwenPoll === "function") stopQianwenPoll();   // issue #399：千问登录状态轮询随实例销毁
      bridgeDetach(bridge.handle);
      cancelAnimationFrame(frame);
      cancelTipGrace();
      tipHoverCancel();   // v439：悬停门槛排程随实例销毁，不留跨代定时器
      trackArmed = false;   // F-01 规则 21：循环随实例销毁熄火（heavy 自愈与 trackResume 均经 inactive() 自拒）
      trackOvPending = false;   // v728：在途的渲染后对账随实例销毁撤销
      if (trackOvTimer) { clearTimeout(trackOvTimer); trackOvTimer = 0; }
      trackOvPosted = false;
      if (excCopied) clearTimeout(excCopied.timer);
      if (themeObserver) themeObserver.disconnect();
      clearPillSurface();
      if (quotaSelectionObserver) quotaSelectionObserver.disconnect();
      quotaSelectionObserver = null; quotaPaneRoot = null; quotaSelection = null;
      if (hcObserver) hcObserver.disconnect();   // v105：停弹层压缩按钮观察器
      if (trackRo) { trackRo.disconnect(); trackRo = null; }   // 信号驱动批：track 尺寸信号观察器随实例销毁
      clearTimeout(acFlashTimer); acFlashTimer = 0;   // v189：阈值行高亮计时器随实例销毁
      closeCompactDlg();   // v105：本实例打开的确认弹框与 Esc/Enter 监听一并摘除
      cleanupMpModal();   // v130：本实例打开的模型拉取弹窗与 Esc 监听一并摘除（body 级 DOM 不随 pane 走）
      restoreModelPuller();   // v132：pane 关闭后同步摘除宿主设置页按钮（其余实例的 enhance 会重建）
      globalListeners.forEach(function (binding) {
        binding[0].removeEventListener(binding[1], binding[2], binding[3]);
      });
      globalListeners = [];
      releasePads();
      if (ctxBtnCache) { restoreCtxButton(ctxBtnCache); ctxBtnCache = null; }   // v92：还原原生按钮形态
      restoreQuotaChip();   // v95：摘除额度 chip（不留孤儿节点）
      if (quotaRespProbe) { try { quotaRespProbe.remove(); } catch (e) { } quotaRespProbe = null; }   // v382：离屏测量节点随实例销毁
      /* v382 收口 review：测试/诊断缝按实例创建覆盖赋值，quotaSeamInst 是本实例闭包令牌（11 分片），
       * 只有缝仍归属本实例（最后创建者）时才删键，防多实例下先建者 dispose 抄掉后建实例的缝。 */
      if (typeof window !== "undefined" && window.__zusageQuotaFns && window.__zusageQuotaFns.__zuInst === quotaSeamInst) {
        try { delete window.__zusageQuotaFns; } catch (e) { window.__zusageQuotaFns = undefined; }
      }
      /* v383：Git 响应式测试/诊断缝同款按实例清理（本实例闭包令牌 gitSeamInst 在 11 分片） */
      if (typeof window !== "undefined" && window.__zusageGitFns && window.__zusageGitFns.__zuInst === gitSeamInst) {
        try { delete window.__zusageGitFns; } catch (e) { window.__zusageGitFns = undefined; }
      }
      restoreEnhanceBtn(true);   // v344：摘除增强按钮（清相位与定时器，不留孤儿节点）；v344.3：dispose 中断在途增强请求
      restoreTpsChip();   // v146：摘除精简模式速率 chip（含在显 tooltip）
      restoreMarketChip();   // v661：摘掉行情芯片（含在显详情卡；pane 回收时防卡悬挂）
      restoreGitChip();   // v96：摘掉本 pane 的 Git chip（含在显 tooltip）
      restoreSysmonChip();   // v356：摘掉本 pane 的系统状态 chip（含在显 tooltip）
      /* v779（issue 903）：并入容器随实例摘除（bar 已在下方 bar.remove() 一并带走或独立摘除） */
      if (csRowMo) { try { csRowMo.disconnect(); } catch (eMoD) { } csRowMo = null; }
      if (csBox) { try { csBox.remove(); } catch (e) { } }
      if (typeof csBoxOutOfFlow === "function") csBoxOutOfFlow(false);   // R2：离场等待不跨挂载（typeof 守卫同 csDetach）
      csSynthRemove();   // v805：dispose 同步撤自建同位行（dispose 不走 csDetach；pane 回收循环里漏摘会每轮叠一条 16px 空白占位带）
      csBox = csGroup = csDivider = null; csMode = false; csRow = null;
      csRoomMemo = null; csRoomSettle = 0; csRoomRounds = 0; csBoxOofKeep = null;
      try { if (typeof window !== "undefined" && window && window.__zuCsMascotTick === csMascotLift) window.__zuCsMascotTick = null; } catch (eHook) { }   // 摘物理环钩子（仅本人注册时——多实例后注册者覆盖前者，前者 dispose 不得误摘）
      if (typeof sysmonWantRecalc === "function") sysmonWantRecalc();   // v356 review：dispose 后 chip 早退分支不触发重算，须无条件补发（末实例销毁即停采样）
      /* v180 review：行内速率 chip 挂在宿主 Agent 行内（非条面自家节点），dispose
       * 不摘会在 pane 输入框暂时不可见被协调器回收时冻结在旧速率上、悬停还弹出
       * 已 dispose 实例的 tooltip——趁 wantedEl/composer 尚在按 pane 根摘净。
       * v334：工作流卡（.zu-wfrun）与状态面板行（.zu-substat）chip 同性质同摘。 */
      try {
        var srr = subRowPaneRoot();
        if (srr) {
          var staleChips = srr.querySelectorAll(".zu-subrate,.zu-wfrun,.zu-substat");
          for (var sc = 0; sc < staleChips.length; sc++) { try { staleChips[sc].remove(); } catch (e) { } }
          if (subTipFor && (srr.contains(subTipFor) || !subTipFor.isConnected)) hideSubTip();
        }
      } catch (e) { }
      wantedEl = composer = cardCache = null;
      closeMore(false);
      morePanel.remove();
      if (typeof probeHost !== "undefined" && probeHost) probeHost.remove();   // v757：窄宽探针的常驻容器随实例摘除
      bar.remove();
      panel.remove();   // v80：面板挂 body，dispose 需单独摘除
      var arcBodyDlg = typeof arcLogDlgFind === "function" ? arcLogDlgFind() : null;
      if (arcBodyDlg) arcBodyDlg.remove();   // v619：记录弹框挂 body（逃面板 transform 困局），dispose 只摘**本实例**的（按令牌，不误删别的窗格的）
      if (typeof arcLogDlgEsc === "function") arcLogDlgEsc(null, false);   // v623：摘掉弹框打开期间挂的 Escape 监听
      subPanel.remove();
      if (typeof statChartClose === "function") statChartClose();
      tip.remove();
      excBubble.remove();
    }
    /* ==================== T027 社区讨论导航挂载（specs/community.md §3.2、bridge-contract §5.3/§5.4） ====================
     * 门控为真（05 分片 zuCommunityNavEnabled 读 window.__zusagePluginState.community 最小布尔投影）且锚点
     * （本插件 insights 条目，zuCommunityNavFindAnchor 属性严格全等定位）在位时，在锚点之后插入一枚独立
     * <button type="button">（不嵌进锚点内部、不克隆不替换宿主节点，nav.primary 既有条目零增删零换序）。
     * 类名整串借宿主条目（同一文档命中宿主编译产物：悬停态/焦点环/深浅主题/reduced-motion 全随宿主 Token，
     * 零自有颜色、字号与层级字面量）；图标 zuIcon("messageSquare")（清单里社区视图的 icon 写作
     * message-square；ZU_ICONS 的键只许字母数字——zuUiLocalShape 的登记形状检查，带连字符会让
     * 「随包图标就地更新」整包被拒——故登记名去掉连字符；T059 起登记进 00-ui-a，此前借用 chat 气泡；工厂带 typeof 守卫，错名静默落 dot 占位，
     * 故有静态用例钉住注册表里有这个键）；可访问名走 L() 双语（title/aria-label＋可见文字节点）。
     * 点击复用 openCommunity（同一函数对象，09 分片 T017/T021 打开链：500ms 合并窗/在途记录/提示条全共用，
     * 不另起请求通道）；preventDefault＋stopPropagation 不冒泡成宿主点击；pointerdown 只 stopPropagation
     * （宿主导航容器按 pointerdown 收焦点/选中态，不误认；不 preventDefault——会连带取消后续 click）；
     * keydown Enter/Space 等价点击且 preventDefault 抑制按钮原生二次 click。监听只挂自有节点（节点摘除即
     * 监听消失），零 document/window 级监听、零定时器、零观察器——React 重绘的局部观察与合并
     * 刷新归 T029，本函数幂等可被任意节拍重复调用。
     * 节点带 data-zusage-community-nav（05 分片常量，对账识别）＋代际属性（热重载旧代残留由新一代摘除自愈；
     * 同代多实例只认领不重建，恰一个节点）。门控翻假（更高 revision 的 sidebarVisible:false 经 T025 槽→
     * syncUpdate 必达）与锚点缺席（§3.2「找不到锚点则不挂」，fail-closed）都只经实例缓存摘自有节点——
     * 门控为假的整条路径零 DOM 查询零建监听。缓存指向的节点被外层抛弃（React 重建容器）即视为无节点重建。
     * 调度：api.syncUpdate 包装（T025 槽变化→实例通知必经）＋spawn 尾首拍；本实例 dispose 的完整卸载
     * （摘节点）归 T028 接线，偏好仅关闭时不调 zuCommunityOpenDispose（在途打开存活到终态，T021 接口）。
     * T028 卸载口径（specs/community.md §3.2「关闭、销毁、热更新时移除自有节点与监听」）：三条卸载
     * 路径全走实例缓存与 05 分片的文档级持有计数（zuCommunityNavHold/Release）——①关开关＝门控翻假，
     * sync 内 Unmount（缓存空即零开销，末持有者先到先摘）；②销毁＝dispose 接线 zuCommunityNavDispose
     * （引用计数归 0 才摘本代节点，其余实例先销毁时节点存活、恰一个仍可点）；③热更新＝旧代 stale/
     * instanceDisposed 双守卫不再对账（迟到的 sync 挂不回去），新代首拍 sweep 本代标记的旧残留重建，
     * 旧代计数随旧代 dispose 收敛归 0 且摘除核对代际、不误伤新代节点。卸载零残留：只 remove 自有
     * 节点本身，宿主 nav.primary 既有条目（含 insights）零增删零换序零属性写入。
     * T029 React 重绘（specs/community.md §3.2）：主路径仍是 syncUpdate（幂等自愈：锚点换了就搬、
     * 重复恰一个、四类重绘最迟一拍收敛）；观察器只做条件性补充——仅门控真且节点已挂时建立，观察
     * 锚点容器的父层＋容器本身（局部，绝不 document／body），rAF 合并回调（一拍 N 次变更一次
     * sync），回调只调幂等 sync；门控翻假／锚点缺席 unmount／实例 dispose 立即 disconnect，未启用
     * 社区导航时全文档零观察器。监听归属（A01 建议）：处理器数组随节点存，认领即重绑到认领实例
     * 闭包——先挂实例 dispose 后点击仍走存活实例的 openCommunity。无周期定时器、无 Fiber、无
     * 中文文本匹配。 */
    var ZU_CMTY_NAV_GEN_ATTR = "data-zusage-community-nav-gen";
    var ZU_CMTY_NAV_DOT_ATTR = "data-zusage-community-nav-dot";
    var zuCmtyNavNode = null;   /* 本实例认领的自有导航按钮（实例缓存：摘除走缓存、门控假零查询；多实例共享同一 DOM 节点） */
    /* ---------- T066 未读小圆点（specs/community.md §6「仅社区入口」）----------
     * 圆点是导航按钮的子节点（随按钮节点同生共死：unmount／dispose／门控翻假摘按钮即摘圆点，
     * 无独立清理路径）；显示条件＝05 分片 zuCommunityNavUnread()（持久槽未读位）为真。
     * 上色用宿主语义色变量（零裸色：色值全部来自 var，宿主缺失时回落插件 Token 同源变量）；
     * 尺寸是自有几何常量（非颜色/字号/层级）。幂等：状态不变零写（含位置对账的值守卫）。 */
    function zuCommunityNavDotOf(n) {
      try {
        for (var c = n.firstChild; c; c = c.nextSibling) {
          if (c.nodeType === 1 && c.getAttribute && c.getAttribute(ZU_CMTY_NAV_DOT_ATTR) === "1") return c;
        }
      } catch (eScan) { }
      return null;
    }
    function zuCommunityNavDotSync(n, doc, want) {
      var dot = zuCommunityNavDotOf(n);
      if (want && !dot) {
        try {
          dot = doc.createElement("span");
          dot.setAttribute(ZU_CMTY_NAV_DOT_ATTR, "1");
          dot.setAttribute("aria-hidden", "true");
          dot.style.backgroundColor = "var(--zu-ui-c-danger,var(--color-destructive))";   /* 无回退：T027 块零裸色；内层写法登记在 tests/overlay-ui-token-wraps 的 GOLD_FORMS */
          dot.style.width = "7px";
          dot.style.height = "7px";
          dot.style.borderRadius = "9999px";
          dot.style.marginLeft = "6px";
          dot.style.marginRight = "2px";
          dot.style.display = "inline-block";
          dot.style.flex = "0 0 auto";
          n.appendChild(dot);
        } catch (eDot) { }
      } else if (!want && dot && dot.parentNode) {
        try { dot.parentNode.removeChild(dot); } catch (eDotRm) { }
      }
      try {
        /* 位置对账：标签刷新重排后圆点恒在末子节点（值守卫，就位零写）。末子节点读取兼容两套夹具桩：
         * assets-view-dom 有 lastChild；mini-dom 没有（退化到 lastElementChild——文字节点不算元素，语义相同）。 */
        var last = (n.lastChild !== undefined) ? n.lastChild : n.lastElementChild;
        if (dot && dot.parentNode === n && last !== dot) n.appendChild(dot);
      } catch (ePos) { }
    }
    function zuCommunityNavUnmount() {
      zuCmtyNavObsStop();   /* T029：卸载即断开局部观察器（观察器空时是零成本空转；先于缓存早退，防「缓存空但观察器仍在」的残留） */
      var n = zuCmtyNavNode;
      zuCmtyNavNode = null;
      if (!n) return;
      try { if (typeof zuCommunityNavRelease === "function") zuCommunityNavRelease(); } catch (eNavRel) { }   /* T028：缓存非空即持有一次，摘除即释放（引用计数平衡；缓存空不释放别人的计数） */
      try {
        if (n.parentNode && typeof n.removeChild === "function") n.parentNode.removeChild(n);
        else if (typeof n.remove === "function") n.remove();
      } catch (eNavRm) { }
    }
    /* 监听绑定/重绑（T029，A01 复核建议）：处理器数组随节点存（zuCmtyNavHandlers），认领路径按它
     * 摘旧绑新——监听归属转移到认领（存活）实例闭包，先挂实例 dispose 后点击仍走活实例的
     * openCommunity。绑定只发生在 Build 与认领两处，普通 sync 只做引用比对不动监听（无翻烙饼）。 */
    function zuCommunityNavBind(b) {
      var handlers = [
        ["click", function (ev) {   /* 与设置底栏入口同一条打开链（T021：合并窗按窗口语义跨入口生效） */
          try { if (ev && ev.stopPropagation) ev.stopPropagation(); } catch (eStop) { }
          try { if (ev && ev.preventDefault) ev.preventDefault(); } catch (ePre) { }
          openCommunity(ev);
        }],
        ["pointerdown", function (ev) {   /* 按下不冒泡：宿主导航容器不误认；不 preventDefault（会取消后续 click） */
          try { if (ev && ev.stopPropagation) ev.stopPropagation(); } catch (ePd) { }
        }],
        ["keydown", function (ev) {   /* 键盘等价路径（09 分片提示条同款判定）；preventDefault 抑制原生二次 click */
          if (ev && (ev.key === "Enter" || ev.key === " ")) {
            try { if (ev.stopPropagation) ev.stopPropagation(); } catch (eKs) { }
            try { if (ev.preventDefault) ev.preventDefault(); } catch (eKp) { }
            openCommunity(ev);
          }
        }]
      ];
      for (var i = 0; i < handlers.length; i++) {
        try { b.addEventListener(handlers[i][0], handlers[i][1]); } catch (eBind) { }
      }
      try { b.zuCmtyNavHandlers = handlers; } catch (eStore) { }
      return handlers;
    }
    function zuCommunityNavRebind(n) {
      var old = null;
      try { old = n && n.zuCmtyNavHandlers ? n.zuCmtyNavHandlers : null; } catch (eOldH) { old = null; }
      if (old) {
        for (var i = 0; i < old.length; i++) {
          try { n.removeEventListener(old[i][0], old[i][1]); } catch (eUn) { }
        }
      }
      return zuCommunityNavBind(n);
    }
    function zuCommunityNavBuild(anchor, label) {
      var doc = typeof document !== "undefined" ? document : null;
      if (!anchor || !doc || typeof doc.createElement !== "function") return null;
      var b;
      try { b = doc.createElement("button"); } catch (eCreate) { return null; }
      if (!b || typeof b.setAttribute !== "function") return null;
      try {
        b.setAttribute("type", "button");   /* 独立 button[type=button]，可聚焦、原生键盘语义 */
        var cls = anchor.getAttribute("class");   /* 借宿主条目类名：悬停/焦点环/主题全随宿主，不写自有颜色字号 */
        if (cls) b.setAttribute("class", cls);
        b.setAttribute(ZU_COMMUNITY_NAV_ATTR, "1");   /* 05 分片常量：本模块自有导航按钮标记 */
        b.setAttribute(ZU_CMTY_NAV_GEN_ATTR, String(MY_GEN));   /* 代际随节点：换代残留可识别摘除 */
        if (label) { b.setAttribute("title", label); b.setAttribute("aria-label", label); }   /* 可访问名走 L() 双语 */
      } catch (eAttr) { return null; }
      try {
        if (typeof zuIcon === "function" && typeof doc.createElement === "function") {
          var holder = doc.createElement("span");
          holder.innerHTML = zuIcon("messageSquare", 16, "size-4");   /* 固定工厂产物（ZU_ICONS 的 messageSquare），无用户输入 */
          if (holder.firstChild) b.appendChild(holder.firstChild);
        }
        if (label && typeof doc.createTextNode === "function") b.appendChild(doc.createTextNode(label));
      } catch (eBody) { }
      try { zuCommunityNavBind(b); } catch (eListen) { }
      return b;
    }
    function zuCommunityNavSync(scope) {
      if (typeof instanceDisposed !== "undefined" && instanceDisposed) return;   /* T028：已销毁实例的迟到 sync（instances 数组不摘除，帧推送仍会调到）不再做任何导航对账——含门控真时的锚点查询，卸载后 syncUpdate 路径零本模块 DOM 开销 */
      if (typeof stale === "function" && stale()) return;   /* 换代旧实例不再动 DOM（新一代 sync 接管/清理） */
      if (typeof mobileMode !== "undefined" && mobileMode) { zuCommunityNavUnmount(); return; }   /* 远控页无宿主导航 */
      var enabled = false;
      try { enabled = typeof zuCommunityNavEnabled === "function" ? !!zuCommunityNavEnabled() : false; } catch (eGate) { enabled = false; }
      if (!enabled) { zuCommunityNavUnmount(); return; }   /* 门控为假（含翻假）：只走缓存摘除，零 DOM 查询零建监听 */
      var anchor = null;
      try { anchor = typeof zuCommunityNavFindAnchor === "function" ? zuCommunityNavFindAnchor(scope) : null; } catch (eFind) { anchor = null; }
      var doc = typeof document !== "undefined" ? document : null;
      var bar = anchor && anchor.parentNode ? anchor.parentNode : null;
      if (!anchor || !bar || !doc) { zuCommunityNavUnmount(); return; }   /* 锚点缺席 fail-closed（§3.2「找不到锚点则不挂」） */
      if (zuCmtyNavNode && (!zuCmtyNavNode.parentNode || typeof zuCmtyNavNode.parentNode.nodeType !== "number")) {
        zuCmtyNavNode = null;   /* 自有节点被外层抛弃（React 重建导航容器等）：按无节点重建 */
        try { if (typeof zuCommunityNavRelease === "function") zuCommunityNavRelease(); } catch (eOrphRel) { }   /* T028：抛弃即释放持有，重建时再 Hold（计数不涨） */
      }
      var unread = false;
      try { unread = typeof zuCommunityNavUnread === "function" ? zuCommunityNavUnread() === true : false; } catch (eUnread) { unread = false; }   /* T066：未读位（持久槽），缺函数按无圆点 */
      var label = L("社区讨论", "Community") + (unread ? L("（有未读动态）", " (unread)") : "");   /* T066：可访问名带未读态 */
      if (!zuCmtyNavNode) {
        var existing = null;
        try { existing = typeof zuCommunityNavOwn === "function" ? zuCommunityNavOwn(scope) : null; } catch (eOwn) { existing = null; }
        if (existing && typeof existing.getAttribute === "function" &&
            existing.getAttribute(ZU_CMTY_NAV_GEN_ATTR) === String(MY_GEN)) {
          zuCmtyNavNode = existing;   /* 同窗同代兄弟实例先挂的：认领不重建（多实例/多拍恰一个节点） */
          try { if (typeof zuCommunityNavHold === "function") zuCommunityNavHold(); } catch (eAdoptHold) { }   /* T028：认领也是持有（引用计数），否则先挂实例先销毁会把仍存活的节点摘走 */
          try { zuCommunityNavRebind(existing); } catch (eAdoptRe) { }   /* T029（A01 建议）：认领即重绑——监听归属转移到认领实例闭包，先挂实例 dispose 后点击走活实例的 openCommunity */
        } else {
          if (existing) { try { existing.parentNode.removeChild(existing); } catch (eOld) { } existing = null; }   /* 上一代残留：摘除自愈（旧代的持有由旧代实例自己的 dispose 收敛） */
          var built = null;
          try { built = zuCommunityNavBuild(anchor, label); } catch (eBuild) { built = null; }
          if (!built) return;   /* 造不出（缺 document/属性不可写）：fail-closed 不挂、不报错 */
          try { bar.insertBefore(built, anchor.nextSibling); } catch (eIns) { return; }
          zuCmtyNavNode = built;
          try { if (typeof zuCommunityNavHold === "function") zuCommunityNavHold(); } catch (eBuildHold) { }   /* T028：新建持有 */
        }
      }
      var n = zuCmtyNavNode;
      try {
        if (n.parentNode !== bar || anchor.nextSibling !== n) bar.insertBefore(n, anchor.nextSibling);   /* 位置对账：锚点被 React 重建/条目重排后搬回锚点之后（insertBefore 移动保留监听） */
      } catch (ePos) { }
      try { zuCommunityNavDotSync(n, doc, unread); } catch (eDotSync) { }   /* T066：圆点增删与就位（幂等，状态不变零写）；随按钮节点同生共死 */
      try {
        if (n.getAttribute("title") !== label) {   /* 可访问名跟随语言与未读态（title/aria-label＋可见文字节点；文字节点摘旧插新不动圆点——它不是文字节点） */
          n.setAttribute("title", label);
          n.setAttribute("aria-label", label);
          for (var c = n.firstChild; c; ) {
            var nxt = c.nextSibling;
            if (c.nodeType === 3) { try { n.removeChild(c); } catch (eTxt) { } }
            c = nxt;
          }
          if (typeof doc.createTextNode === "function") n.appendChild(doc.createTextNode(label));
          try { var d2 = zuCommunityNavDotOf(n); var last2 = (n.lastChild !== undefined) ? n.lastChild : n.lastElementChild; if (d2 && last2 !== d2) n.appendChild(d2); } catch (eDotPos) { }   /* T066：标签重插后圆点归位末子节点 */
        }
      } catch (eLbl) { }
      try { zuCmtyNavObsEnsure(bar); } catch (eEns) { }   /* T029：门控真且节点已挂才持有局部观察器（随容器换位重挂）；门控假/unmount/dispose 路径不经过这里 */
    }
    /* ---------- T029 React 重绘（specs/community.md §3.2「重绘：优先复用 Overlay 更新节拍，必要时
     * 只观察导航局部容器并合并刷新」）---------- 主路径仍是实例 syncUpdate（幂等：锚点换了就搬、
     * 重复恰一个），观察器只补「容器被换/条目重建后等不到下一次帧推送」的空窗：仅门控为真且自有
     * 节点已挂时建立，观察对象＝锚点容器的父层（容器整段被换也能收到）＋容器本身（条目级增删），
     * 绝不观察 document／body；回调经 rAF 合并（一拍 N 次变更一次 sync；无 rAF 的切片沙箱直接
     * 同步调幂等 sync）；门控翻假／锚点缺席 unmount／实例 dispose 立即 disconnect——未启用社区
     * 导航时全文档零观察器。回调里只调幂等的 zuCommunityNavSync（缺省 document scope，
     * 健康态恰一次锚点查询、零 DOM 写入，观察器自身写入引发的下一拍天然终止）。 */
    var zuCmtyNavObserver = null, zuCmtyNavObsBar = null, zuCmtyNavObsQueued = 0;
    function zuCmtyNavObsStop() {
      try { if (zuCmtyNavObserver && typeof zuCmtyNavObserver.disconnect === "function") zuCmtyNavObserver.disconnect(); } catch (eStop) { }
      zuCmtyNavObserver = null; zuCmtyNavObsBar = null;
    }
    function zuCmtyNavObsFire() {
      if (zuCmtyNavObsQueued) return;
      zuCmtyNavObsQueued = 1;
      if (typeof requestAnimationFrame !== "function") { zuCmtyNavObsQueued = 0; try { zuCommunityNavSync(); } catch (eFire) { } return; }
      requestAnimationFrame(function () {
        zuCmtyNavObsQueued = 0;
        try { zuCommunityNavSync(); } catch (eRaf) { }
      });
    }
    function zuCmtyNavObsEnsure(bar) {
      if (typeof MutationObserver !== "function" || !bar) return;   /* 沙箱/老内核无观察器：退化为 sync 节拍自愈 */
      var parent = bar.parentElement || bar;   /* 局部：导航容器的父层（容器整段被换也能收到）；父层缺席退化为容器本身 */
      if (zuCmtyNavObserver) {
        if (zuCmtyNavObsBar === bar) return;
        try { if (typeof zuCmtyNavObserver.disconnect === "function") zuCmtyNavObserver.disconnect(); } catch (eRe) { }
      }
      try {
        if (!zuCmtyNavObserver) zuCmtyNavObserver = new MutationObserver(zuCmtyNavObsFire);
        zuCmtyNavObserver.observe(parent, { childList: true });
        if (parent !== bar) zuCmtyNavObserver.observe(bar, { childList: true });
        zuCmtyNavObsBar = bar;
      } catch (eObs) { zuCmtyNavObsStop(); }
    }
    /* T028 实例销毁路径（dispose 接线）：释放本实例持有；计数归 0 的最后一个持有者把本代节点从
     * DOM 摘掉（零残留：不留占位/属性/监听——监听随节点消失），其余实例先销毁时节点存活、缓存与
     * 监听原样（点开链同代内仍通：seam 是进程级，pane 级 dispose 只清该实例的在途与提示条）。
     * 摘除前核对节点代际：热更换代时本代节点可能已被新一代 sweep 换新（parentNode 已空或 gen 已
     * 是新代）——只摘本代的，绝不误伤新一代重建的节点；旧代实例此后 instanceDisposed/stale 双守卫
     * 不再做任何对账，旧代迟到的 sync 挂不回去。偏好仅关闭走门控翻假路径（sync 内 Unmount，引用
     * 计数随之归 0），不经这里；这里也不调 zuCommunityOpenDispose（在途打开存活到终态，T021 接口）。 */
    function zuCommunityNavDispose() {
      zuCmtyNavObsStop();   /* T029：实例销毁即断开本实例的局部观察器（其余实例的观察器与节点不受影响，其下一拍 sync 会重新 Ensure） */
      var n = zuCmtyNavNode;
      zuCmtyNavNode = null;
      var left = 1;
      try { left = typeof zuCommunityNavRelease === "function" ? zuCommunityNavRelease() : 1; } catch (eRel) { left = 1; }
      if (left > 0 || !n) return;   /* 还有别的实例持有：节点留着（其余实例仍恰一个且可点） */
      try {
        var mine = !n.getAttribute || n.getAttribute(ZU_CMTY_NAV_GEN_ATTR) === String(MY_GEN);   /* 只摘本代：换代后缓存指向的可能是新一代节点 */
        if (mine && n.parentNode && typeof n.removeChild === "function") n.parentNode.removeChild(n);
        else if (mine && typeof n.remove === "function") n.remove();
      } catch (eDispRm) { }
    }
    /* 3.0 渲染端热更新状态迁移（U01）：元素在设置面板内的稳定定位——data 属性优先，其次面板内的 tag.class 链。
     * 热更新是整条重注入（分片共享同一闭包，无法局部替换），上一代在卸载前导出、新代首个实例认领。 */
    function zuUiPath(el) {
      if (!el || el === panel || !(el.closest && panel.contains) || !panel.contains(el)) return null;
      var key = el.getAttribute ? el.getAttribute("data-arc-key") : null;
      if (key) return '[data-arc-key="' + key + '"]';
      var sec = el.getAttribute ? el.getAttribute("data-sec") : null;
      if (sec && el.classList && el.classList.contains("zu-navitem")) return '.zu-navitem[data-sec="' + sec + '"]';
      var parts = [], cur = el;
      while (cur && cur !== panel && cur.tagName) {
        var parent = cur.parentElement;
        var same = parent ? Array.prototype.filter.call(parent.children, function (c) { return c.tagName === cur.tagName; }) : [cur];
        parts.unshift(cur.tagName.toLowerCase() + (cur.classList && cur.classList.length ? "." + cur.classList[0] : "") +
          (same.length > 1 ? ":nth-of-type(" + (same.indexOf(cur) + 1) + ")" : ""));
        cur = parent;
      }
      return parts.join(" > ") || null;
    }
    var pendingUiImport = null;   /* 3.0：已认领、还没导入的上一代快照（导入排在下一只 0ms 定时器上；后台标签页里它可能被拖到近一秒） */
    var api = {
      pid: pid, slot: slot, dispose: dispose,
      uiOwner: function () { return settingsOwnerId; },   /* 3.0：热更新状态迁移的实例身份（面板归属 id） */
      /* 3.0：认领到的快照先扣在实例上，导入的那只定时器到点才套用。这段时间里再热更新一次，导出的必须还是这份快照——
       * 此时面板还没恢复，按现状导出就成了「面板关着」，用户的状态在这一连串重注入里丢掉 */
      deferUiImport: function (snap) {
        pendingUiImport = snap;
        setTimeout(function () { try { api.importUiState(snap); } catch (e) { } }, 0);
      },
      /* 3.0：导出可迁移的 UI 状态——面板开合、分区、滚动、焦点与选区、未保存的草稿与筛选文本。
       * fields：面板里全部可编辑文本类字段（文本／数字等 input、textarea、select；勾选框与按钮不算）的当前值，按稳定路径。
       *   带「保存」按钮的文本框（行情 Token 等）、筛选框、正在键入的输入都靠它带过去；新代回填后相同的值原样不动，
       *   不同的写回（不派发事件，不触发任何保存）。
       * drafts：核销参数里「改过没保存」的——已触发 change 的（arcDirty），以及正在键入、还没失焦的（面板的草稿标记是
       *   change 时才打的：只认 arcDirty 会恰好漏掉正在输入的那一格）；后者值与已保存的相同就不算。 */
      exportUiState: function () {
        if (inactive()) return null;
        if (pendingUiImport) return pendingUiImport;   /* 认领了还没导入：用户的状态是那份快照，不是尚未恢复的现状 */
        var isOpen = panel.classList.contains("open");
        var body = panel.querySelector(".zu-settings-body");
        var focusEl = document.activeElement;
        var focusPath = isOpen && focusEl && panel.contains(focusEl) ? zuUiPath(focusEl) : null;
        var drafts = {}, fields = null;
        var view = !isOpen ? null : (typeof lastQuotaAll !== "undefined" && lastQuotaAll && typeof lastQuotaAll === "object" &&
          lastQuotaAll.autoReset && typeof lastQuotaAll.autoReset === "object" ? lastQuotaAll.autoReset : null);
        if (isOpen) {
          var eds = panel.querySelectorAll("input, textarea, select");
          for (var i = 0; i < eds.length; i++) {
            var ed = eds[i], ty = String(ed.type || ed.tagName.toLowerCase()).toLowerCase();
            if (ed.disabled || ty === "checkbox" || ty === "radio" || ty === "button" || ty === "submit" || ty === "reset" || ty === "hidden" || ty === "file" || ty === "image") continue;
            var path = zuUiPath(ed);
            if (!path) continue;
            var k = ed.getAttribute("data-arc-key");
            var editing = ed === focusEl && (!view || !view.cfg || String(view.cfg[k]) !== ed.value);
            if (k && ed.classList.contains("zu-arc-num") && ((state.arcDirty && state.arcDirty[k]) || editing)) drafts[k] = ed.value;
            if (!fields) fields = {};
            fields[path] = ed.value;
          }
        }
        var op = panel.querySelector("select.zu-arc-op");
        return { owner: settingsOwnerId, pid: pid, slot: slot, open: isOpen,
          section: typeof activeSettingsSec === "function" ? activeSettingsSec() : null,
          scroll: body && isOpen ? [body.scrollTop, body.scrollLeft] : null,
          focus: focusPath,
          selection: focusPath && focusEl && typeof focusEl.selectionStart === "number" ? [focusEl.selectionStart, focusEl.selectionEnd] : null,
          drafts: drafts,
          draftOp: isOpen && op && state.arcDirty && state.arcDirty.expire_gate_mode ? op.value : null,
          fields: fields };
      },
      /* 3.0：按上一代的快照恢复。面板原本开着才恢复；文本类字段先整体写回（新代已按配置回填过，只有不同的才动），
       * 再把草稿标回 dirty（不被真值回填冲掉）；焦点只在文档仍有焦点时落回原元素（宿主输入框的焦点从不属于这里：
       * 焦点在面板外就不记；写回的焦点让各处回填的「正在输入不覆写」豁免照常生效）。任何一步失败都不影响新代运行。 */
      importUiState: function (snap) {
        pendingUiImport = null;
        if (!snap || !snap.open || inactive()) return false;
        if (!(typeof openSettings === "function" && openSettings(snap.section ? { section: snap.section } : {})) &&
            !panel.classList.contains("open")) return false;
        try {
          if (snap.fields && typeof snap.fields === "object") {
            for (var p in snap.fields) {
              if (!Object.prototype.hasOwnProperty.call(snap.fields, p)) continue;
              var f = panel.querySelector(p);
              if (f && typeof f.value === "string" && !f.disabled && f.value !== snap.fields[p]) f.value = snap.fields[p];
            }
          }
          if (snap.drafts && typeof snap.drafts === "object") {
            for (var k in snap.drafts) {
              if (!Object.prototype.hasOwnProperty.call(snap.drafts, k)) continue;
              var el = panel.querySelector('.zu-arc-num[data-arc-key="' + k + '"]');
              if (!el) continue;
              el.value = snap.drafts[k];
              if (!state.arcDirty || typeof state.arcDirty !== "object") state.arcDirty = {};
              state.arcDirty[k] = true;
            }
          }
          if (snap.draftOp) {
            var op = panel.querySelector("select.zu-arc-op");
            if (op) { op.value = snap.draftOp; if (!state.arcDirty || typeof state.arcDirty !== "object") state.arcDirty = {}; state.arcDirty.expire_gate_mode = true; }
          }
          var body = panel.querySelector(".zu-settings-body");
          if (body && snap.scroll) { body.scrollTop = snap.scroll[0]; body.scrollLeft = snap.scroll[1]; }
          if (snap.focus && typeof document.hasFocus === "function" && document.hasFocus()) {
            var target = panel.querySelector(snap.focus);
            if (target && typeof target.focus === "function") {
              target.focus();
              if (snap.selection && typeof target.setSelectionRange === "function") { try { target.setSelectionRange(snap.selection[0], snap.selection[1]); } catch (eSel) { } }
            }
          }
        } catch (eUi) { }
        return true;
      },
      csRelayout: function () { foldDirty = true; if (csMode) csSyncWidth(); csNativeHideApply(); },   // v779：分界锚/显隐变更后的即时重排（不重挂）
      csFoldPending: function () { return csFoldPending; },   // Quota Monitor 1.1 R2：行级折叠的限频欠账（只读诊断：为 true 表示还有一次最终尺寸补测排队）
      ownsComposer: function (el) { return !inactive() && composer === el; },
      openMascotSettings: function (host) {
        if (inactive() || !host || typeof zuMascotHostOf !== "function" || zuMascotHostOf(wantedEl || composer) !== host) return false;
        if (typeof zuPetCenter !== "undefined" && zuPetCenter) { try { zuPetCenter.setTab("manage"); } catch (ePcM) { } }   // v574：右键直达落「宠物管理」Tab
        if (typeof openSettings === "function") {
          openSettings({ section: "mascot", focusOrigin: document.activeElement });
          return true;
        }
        if (!panel.classList.contains("open")) gear.click();
        activateSettingsSec("mascot");
        var nav = panel.querySelector('.zu-navitem[data-sec="mascot"]');
        if (nav && nav.focus) nav.focus();
        return true;
      },
      attach: function (el, sid) {   // 协调器派发：pane 最靠下的可见输入框 + 其 data-session-id
        if (inactive()) return;
        var nextSid = sid || "";
        var mascotSessionChanged = pendingSid && nextSid && pendingSid !== nextSid;
        wantedEl = el;
        pendingSid = nextSid;
        if (typeof zuMascotNotify === "function" && el) {
          try { zuMascotNotify(el, mascotSessionChanged ? null : undefined); } catch (e) { }
        }
        heavy();   // 立即对账（composer 重建/pane 关闭的最快收敛路径）
      },
      render: render,
      applyBarTheme: applyBarTheme,
      syncUpdate: function () { syncUpdate(); try { if (typeof zuCommunityNavSync === "function") zuCommunityNavSync(); } catch (eCmtyNavSync) { } },   /* T027：社区导航入口挂实例 sync 节拍（T025 槽变化→实例通知必经；门控假零 DOM 查询；分片缺席的切片沙箱直接跳过） */
      themeBusy: function () { return zuThemePaneBusy; },
      themeCapabilityChanged: function () {
        /* The client may have been replaced (hot reload / theme domain coming online after boot).
         * A center bound to the old client would stay disabled forever, so rebuild it whenever
         * the theme section is the active section and the bound client differs from the live one.
         * typeof guards keep this safe in builds without the theme shards (mobile userscript). */
        var centerStale = zuThemeCenterInstance && typeof zuThemeClientRef === "function" && zuThemeClientRef() !== zuThemeCenterInstanceClient;
        var clientGone = typeof zuThemeClient === "undefined" || !zuThemeClient;
        if ((clientGone || centerStale) && typeof zuThemeCenterStop === "function") zuThemeCenterStop();
        if (panel.classList.contains("open") && typeof zuThemeNavAtBuild !== "undefined" && zuThemeNavAtBuild !== zuSectionVisible("theme")) {
          buildPanel(); syncPanel(); activateSettingsSec(activeSettingsSec());
        }
        else if (centerStale && panel.classList.contains("open") && activeSettingsSec() === "theme" && !clientGone) zuThemeCenterStart();
        else if (zuThemeCenterInstance && panel.classList.contains("open") && activeSettingsSec() === "theme" &&
          typeof zuThemeCenterInstance.refresh === "function") { try { zuThemeCenterInstance.refresh(); } catch (e) { } }   /* v802: 就绪跃迁轻量重同步,按钮态不再停留在 boot 早期 */
      },
      rebuild: function () {
        gear.setAttribute("aria-label", L("打开状态条设置", "Open status bar settings"));
        buildPanel();
        rebuildExcBubble();
        syncPanel();
      },
      getSid: function () { return pickedSid || ""; },
      /* 建议下一条提示词：pane 身份（UI 归属，不参与去重）与当前 composer 节点 */
      getPaneId: function () { return String(pid); },
      getComposer: function () { return inactive() ? null : wantedEl; },
      getQuotaSelection: function () {
        if (inactive()) return null;
        if (quotaSelection) return quotaSelection;
        var sid = instSid || pickedSid || "";
        return sid ? { sid: sid, providerId: effectiveQuotaProvider(), modelId: quotaModel } : null;
      },
      getScope: function () { return inactive() ? null : readPaneScope(wantedEl, pickedSid, pid); },
      gitTouch: function () {
        if (inactive()) return;
        enhanceGitChip();
      },   // v96：主进程推送 git 状态后即时对账（不等 heavy）
      /* v71 确定性历史行数据源：DOM turn id（turnId 或 productTurnId 形态）→ tracker 统计 */
      statsFor: function (tid) {
        var h = bridge.handle;
        if (!h || h.dead || typeof tid !== "string") return null;
        if (!sideHandleValid(h)) { bridgeDetach(h); updateLive(); return null; }
        var s = h.tracker.get(tid);
        if (!s) {
          var key = h.alias[tid];
          if (key && key !== tid) s = h.tracker.get(key);
        }
        return s;
      },
      /* v174：本实例的会话根（detach/dispose 后为 null）——确定性统计行归属判定用 */
      detRoot: function () { return !inactive() && detRootEl && detRootEl.isConnected ? detRootEl : null; },
      /* v174：tid 是否本实例当前活跃轮（productTurnId 或经 alias 映射）——富文本只追活跃轮 */
      isCurrentTurn: function (tid) {
        var h = bridge.handle;
        if (!sideHandleValid(h) || !tid) return false;
        if (tid === bridge.turnId) return true;
        return h.alias[tid] === bridge.turnId;
      },
      /* v86 诊断：桥接绑定状态与当前快照窗口（行数/序号/代际）——重启后历史轮可见性取决于它 */
      bridgeInfo: function () {
        var h = bridge.handle, info = { bound: !!(h && !h.dead), sid: h ? String(h.sid).slice(-8) : "", rebinds: bridge.rebinds || 0 };
        /* v360（issue #321）：静态桥属性在场标志——沿 wantedEl 上溯到会话根（与 readPaneScope
         * 同一门）查 data-zusage-scope-version=1。0 = 静态桥缺席（表外版本未登记、桥补装
         * pending：Windows asar 被运行中客户端占用时 ensure_deployed 转待替换链，重启前恒如此），
         * scope 读取走 fiber 兜底或无桥回退——富文本回推的 noKey 计数与它对读即知失败层。 */
        try {
          var el = wantedEl;
          while (el && !(el.hasAttribute && el.hasAttribute("data-session-id"))) el = el.parentElement;
          info.scopeAttrs = !!(el && el.getAttribute && el.getAttribute("data-zusage-scope-version") === "1") ? 1 : 0;
        } catch (e) { }
        if (!info.bound) return info;
        var snap = null;
        try { var st = h.store.getState(); snap = st && st.snapshot; } catch (e) { info.err = String(e); }
        if (snap) {
          info.win = snap.rows && Array.isArray(snap.rows.window) ? snap.rows.window.length : null;
          info.seq = snap.seq;
          info.epoch = String(snap.logEpoch).slice(0, 12);
          info.heads = 0;
          try { snap.rows.window.forEach(function (r) { if (r && r.kind === "turnHeader") info.heads++; }); } catch (e) { }
        }
        return info;
      },
      /* v800（GitCode #1）：交出本轮记下的权威起点（updateLive 写 bridge.turnStarts）。切走再切回后、重绑前
       * 实例交不出 stats，轮播「工作中 X 秒」靠它续计，不从 0 重计。会话取 loading 行所属窗格（切回瞬间
       * DOM 先于实例换会话），没有行再取实例当前会话。逐问速率行关着时没有桥，照旧不带起点。 */
      rotatorStats: function (rowSid) {
        if (inactive()) return null;
        var turnStarts = state.rateLine && bridge.turnStarts ? bridge.turnStarts : null;
        return { stats: liveStatsCur,
                 startedAt: turnStarts ? (turnStarts[rowSid || instSid || pickedSid || ""] || null) : null,
                 model: quotaModel, provider: quotaProvider, session: lastView && lastView.session };
      },
      /* 轮播实时速度段：把子代理速率槽位（08 分片
       * subRate.slots，键=子会话 sid）原引用交给轮播按 loading 行所属窗格逐行取数——
       * 只读引用零拷贝，槽位值由既有 store 通知链原地更新。 */
      subRateSlots: function () { return inactive() ? null : subRate.slots; },
      liveEl: function () { return liveEl; },   // 测试缝：实时段节点引用
      liveIconKind: function () { return liveIconCur; },   // 测试缝：当前 chip 图标（v713 值域=zuSpeedIconKind：think/wrench/bot/bots/layers/code/bolt/空）
      /* v356 系统状态：帧驱动的原地格面刷新 + 订阅意愿上报（格可见/格 tooltip/设置页/精简
       * chip 任一成立即 want；projectPath 仅本地 scope 上报，主进程据此定位项目卷）。 */
      sysmonTick: function () { if (!inactive()) sysmonApplyFace(); },
      /* F-01 规则 21、22、24：hidden→visible 的 0ms 补拍槽（12 分片末的模块级单槽遍历 instances 调到这里）——
       * 重启 track rAF 循环，并补一次压缩分隔线标注对账（隐藏期 heavy 被门控停拍）。幂等：已武装/隐藏中无操作。 */
      trackResume: function () {
        if (inactive() || document.hidden) return;
        syncCompactionRows();
        trackKick();
      },
      sysmonInterested: function () {
        var r = { want: false, projectPath: "" };
        if (inactive()) return r;
        try {
          if (state.show.sysmon && state.theme !== "compact" && curDisplay !== "none" &&
            main.querySelector('.it[data-zu-key="sysmon"]')) r.want = true;
          /* v500：资源中心开着（cfg.enabled，2026-11-29 起与状态条「系统状态」格的开关分开、两套并行）时本分栏也算需要采样——
           * 它的项目路径必须随订阅上报（否则主进程拿不到项目路径、帧里的项目卷列表为空，顶栏「存储」恒显 —）；
           * 状态条那一格开没开由上式单独决定，两者互不抑制。远端分栏（带工作区身份）不在这里单独触发采样：
           * 顶栏显示的是本机资源，整窗远端时它不挂、也没有别的显示面，白采没有意义（2026-11-29 审查发现）。 */
          var scRc = null;
          try { scRc = api.getScope(); } catch (eScRc) { scRc = null; }
          if (typeof zuRcMasterOn === "function" && zuRcMasterOn() && curDisplay !== "none" && !(scRc && scRc.identity)) r.want = true;
          if (tipFor && tipFor.dataset && tipFor.dataset.zuKey === "sysmon" && tip.style.display === "block") { r.want = true; r.details = true; }
          if (panel.classList.contains("open")) {
            var sysCard = panel.querySelector(".zu-syscfg"), sysBody = panel.querySelector(".zu-settings-body");
            if (sysCard && sysBody && !sysCard.closest("[hidden]")) {
              var cardRect = sysCard.getBoundingClientRect(), bodyRect = sysBody.getBoundingClientRect();
              if (cardRect.bottom > bodyRect.top && cardRect.top < bodyRect.bottom) r.want = true;
            }
          }
          /* v500：资源中心设置分区在面板可视区内 → 需要采样与明细（与上方系统状态配置卡同款几何判位） */
          if (typeof zuRcSettingsHtml === "function") {
            var rcSec = panel.querySelector('.zu-settings-section[data-sec="resmon"]'), rcBody = panel.querySelector(".zu-settings-body");
            if (rcSec && rcBody && !rcSec.hidden) {
              var rcRect = rcSec.getBoundingClientRect(), rcBodyRect = rcBody.getBoundingClientRect();
              if (rcRect.bottom > rcBodyRect.top && rcRect.top < rcBodyRect.bottom) { r.want = true; r.details = true; }
            }
          }
          if (typeof sysmonChipMounted === "function" && sysmonChipMounted()) r.want = true;
          /* v445：getScope 只是本 api 对象的属性、不是作用域里的变量——此前裸调必抛
           * ReferenceError 被下面的 catch 吞掉，projectPath 恒空，主进程永远定位不到项目卷。 */
          var sc = api.getScope();
          if (sc && sc.sid && !sc.identity && sc.workspacePath) r.projectPath = sc.workspacePath;
        } catch (e) { }
        return r;
      },
    };
    instances.push(api);
    try { zuUiStateAdopt(api); } catch (eUiAdopt) { }   /* 3.0：热更新后新代的首个实例认领上一代留下的 UI 快照 */
    try { if (typeof zuThemeBoot === "function") zuThemeBoot(); } catch (eThemeBoot) { }
    /* v509：设计 Token 样式表每 document 每代一份；00-ui-a 分片缺席的切片沙箱直接跳过 */
    try { if (typeof zuUiEnsureStyle === "function") zuUiEnsureStyle(document); } catch (e) { }
    /* 3.0：就地更新入口每 document 挂一次（幂等；整代卸载时只摘本代的）——主进程只差 Token／图标数据的发布走它，不重注入 */
    try { if (typeof zuUiEnsureLocalEntry === "function") zuUiEnsureLocalEntry(); } catch (e) { }
    /* 3.0：节点上记下此刻在用的代际，整代卸载时随代际摘除（disposeOverlay 只摘自己这一代的；旧代清理晚于新代启动时不会摘掉新代的） */
    try { var zuUiStyleNow = document.querySelector("style.zu-ui-style"); if (zuUiStyleNow && zuUiStyleNow.setAttribute) zuUiStyleNow.setAttribute("data-zusage-ui-gen", String(MY_GEN)); } catch (e) { }
    /* v512：任务侧栏「后台运行中」标识是进程级分片，顶层零副作用——随首个实例创建在此幂等启动；分片缺席的切片沙箱直接跳过 */
    try { if (typeof zuTbrBoot === "function") zuTbrBoot(); } catch (e) { }
    /* v578：项目行「运行中」转圈是进程级分片，顶层零副作用——随首个实例创建在此幂等启动；分片缺席的切片沙箱直接跳过 */
    try { if (typeof zuProjRunBoot === "function") zuProjRunBoot(); } catch (e) { }
    /* v563：侧栏「归档管理」快捷按钮是进程级分片，顶层零副作用——随首个实例创建在此幂等启动；分片缺席的切片沙箱直接跳过 */
    try { if (typeof zuArchBoot === "function") zuArchBoot(); } catch (e) { }
    /* 左栏「市场行情」入口是进程级分片，顶层零副作用——随首个实例创建在此幂等启动；分片缺席的切片沙箱直接跳过 */
    try { if (typeof zuMktNavBoot === "function") zuMktNavBoot(); } catch (e) { }
    /* T027：社区讨论左侧导航入口——实例级挂载（复用 09 分片 openCommunity），spawn 首拍幂等 sync：
     * 门控为假零 DOM 查询零监听（specs/community.md §3.2）；React 重绘的局部观察与合并刷新归 T029 */
    try { if (typeof zuCommunityNavSync === "function") zuCommunityNavSync(); } catch (e) { }
    /* v603：套餐限额恢复自动续跑是进程级分片，顶层零副作用——随首个实例创建在此幂等启动；
     * 默认关（zusage3.autoResume 仅显式 "1" 开），关闭时零足迹；分片缺席的切片沙箱直接跳过 */
    try { if (typeof zuQarBoot === "function") zuQarBoot(); } catch (e) { }
    /* v628：聊天报错自动重试是进程级分片，顶层零副作用——随首个实例创建在此幂等启动；
     * 默认关（zusage3.errRetry 仅显式 "1" 开），关闭时零足迹；分片缺席的切片沙箱直接跳过 */
    try { if (typeof zuCerBoot === "function") zuCerBoot(); } catch (e) { }
    /* 会话资源中心右键入口（specs/session-assets-invoke.md §3）：进程级分片，顶层零副作用——随首个实例创建在此幂等启动；
     * 只认插件状态帧 sessionAssets 三个能力值（任一缺失或非 true 即关闭、零足迹），分片缺席的切片沙箱直接跳过 */
    try { if (typeof zuSessionAssetsBoot === "function") zuSessionAssetsBoot(); } catch (e) { }
    /* 平滑打字光标：进程级分片，顶层零副作用——随首个实例创建在此幂等启动（specs/smooth-caret.md） */

    try { if (typeof zuCaretBoot === "function") zuCaretBoot(); } catch (e) { }
    /* 建议下一条提示词：进程级分片，顶层零副作用——随首个实例创建在此幂等启动 */
    try { if (typeof zuSuggestBoot === "function") zuSuggestBoot(); } catch (e) { }
    /* 像素伙伴：进程级分片，顶层零副作用——随首个实例创建在此幂等启动 */
    try { if (typeof zuMascotBoot === "function") zuMascotBoot(); } catch (e) { }
    /* 宠物库界面：进程级分片，顶层零副作用——随首个实例创建在此幂等启动；
     * 旧冷主进程没有能力旗标 `petLibrary` 时分片自己不渲染入口、不发任何 pet-* 请求 */
    try { if (typeof zuPetLibBoot === "function") zuPetLibBoot(); } catch (e) { }
    /* 智能伙伴 3.0 额度情绪：进程级分片，顶层零副作用——未 start 时 onFrame 自吞，故随首个实例创建在此幂等启动
     *（smart-pet-quota-notify.md（git 历史）；只置位、无定时器无监听器，热重载后由新代重新置位） */
    try { if (typeof zuPetQuota !== "undefined" && zuPetQuota && typeof zuPetQuota.start === "function") zuPetQuota.start(); } catch (e) { }
    /* 宠物三 Tab 设置中心与推送重 sync：进程级分片，顶层零副作用——随首个实例创建在此幂等启动
     * （smart-pet-center-ui.md（git 历史）；右键菜单 zuPetMenu 无需 boot，按需打开） */
    try { if (typeof zuPetCenterBoot === "function") zuPetCenterBoot(); } catch (e) { }
    /* 宠物库主进程推送入口（window.__zusagePetLib，每代一次挂载并覆盖旧代，移动端远控页不挂不探）。
     * 能力旗标 petLibrary 只推给可信主窗口：别处的文档没有旗标，客户端自己不发任何 pet-* 请求 */
    try {
      if (!(typeof mobileMode !== "undefined" && mobileMode) &&
          typeof zuPetClient !== "undefined" && zuPetClient && typeof window !== "undefined" &&
          !(window.__zusagePetLib && window.__zusagePetLib._zuGen === MY_GEN)) {
        var petPushFn = function (msg) { try { zuPetClient.onPush(msg); } catch (e2) { } };
        petPushFn._zuGen = MY_GEN;
        window.__zusagePetLib = petPushFn;
        if (!zuPetClient.get().probed) zuPetClient.probe(false);
      }
    } catch (e) { }
    applyBarTheme();
    publishPaneDemand();
    return api;
  }
  /* 3.0 渲染端热更新状态迁移（U01）的文档级入口，每代挂载一次、旧代卸载时只摘自己那代：
   * - window.__zusageExportState：主桥重注入前取上一代全部实例的 UI 快照（面板、分区、滚动、焦点、草稿）；
   * - window.__zusageUiBusy：输入法组合进行中（组合中重注入会打断输入，主桥据此把这一窗的重注入延后）；
   * - window.__zusagePendingState：主桥在新代脚本前放进来的快照，新代实例按 owner（settingsOwnerId）认领，
   *   认领一次即清（之后同一实例在本代内重建不再重放）；
   * - window.__zusageBootedAt：本代首个实例建成的时刻（{ at, _zuGen }）——部署工具据此记「动盘 → 渲染端生效」的直测值。 */
  var zuComposing = 0, zuUiStateInstalled = false, zuUiCompStart = null, zuUiCompEnd = null;
  function zuUiInPlugin(target) {
    try { return !!(target && target.closest && target.closest(".zusage-root, .zu-settings, .zusage-panel, .zusage-tip-root, .zusage-exc")); }
    catch (e) { return false; }
  }
  function zuUiStateInstall() {
    if (zuUiStateInstalled) return;
    zuUiStateInstalled = true;
    try {
      zuUiCompStart = function (e) { if (zuUiInPlugin(e.target)) zuComposing++; };
      zuUiCompEnd = function (e) { if (zuUiInPlugin(e.target) && zuComposing > 0) zuComposing--; };
      document.addEventListener("compositionstart", zuUiCompStart, true);
      document.addEventListener("compositionend", zuUiCompEnd, true);
    } catch (e) { }
    var exportFn = function () {
      var out = [];
      for (var i = 0; i < instances.length; i++) {
        var one = instances[i] && typeof instances[i].exportUiState === "function" ? instances[i].exportUiState() : null;
        if (one) out.push(one);
      }
      return { schema: 1, gen: MY_GEN, instances: out };
    };
    exportFn._zuGen = MY_GEN;
    window.__zusageExportState = exportFn;
    var busyFn = function () { return zuComposing > 0; };
    busyFn._zuGen = MY_GEN;
    window.__zusageUiBusy = busyFn;
    var booted = { at: Date.now(), _zuGen: MY_GEN };
    window.__zusageBootedAt = booted;   /* 3.0：本代建成时刻（取证读 at）；整代卸载时只摘本代的 */
  }
  /* 本代卸载时摘掉自己挂的两只文档级监听（disposeOverlay 调用）：不摘的话每次热更新都在 document 上多留两只
     引用死代闭包的监听。没挂过或已摘过时是空操作。 */
  function zuUiStateDispose() {
    if (!zuUiStateInstalled) return;
    try { if (zuUiCompStart) document.removeEventListener("compositionstart", zuUiCompStart, true); } catch (e) { }
    try { if (zuUiCompEnd) document.removeEventListener("compositionend", zuUiCompEnd, true); } catch (e) { }
    zuUiCompStart = null; zuUiCompEnd = null; zuComposing = 0;
  }
  function zuUiStateAdopt(api) {
    zuUiStateInstall();
    var pending = window.__zusagePendingState;
    if (!pending || typeof pending !== "object" || !Array.isArray(pending.instances)) return false;
    for (var i = 0; i < pending.instances.length; i++) {
      var snap = pending.instances[i];
      /* 认领按分栏身份（pid）对：owner 里带槽位号，会话切换后同一分栏回到另一个槽位时 owner 会变、pid 不变。
         同一个 pid 至多一个实例在用；对不上槽位的快照也只被它自己的分栏认领，不会被别的分栏套用（U02）。 */
      if (snap && ((typeof api.uiOwner === "function" && snap.owner === api.uiOwner()) || (api.pid !== undefined && snap.pid === api.pid && snap.pid))) {
        pending.instances.splice(i, 1);   /* 只摘认领的这一条：别的分栏的快照原地留给它自己的实例 */
        window.__zusagePendingState = pending.instances.length ? pending : null;   /* 都被认领了才清 */
        api.deferUiImport(snap);
        return true;
      }
    }
    return false;
  }
  /* F-01 规则 22：切回可见的错峰补拍——模块级单槽，每次 hidden→visible 各至多
   * 一次，多实例/多分栏共享（防惊群）。0ms 槽：重启全部实例的 track rAF 循环；300ms 槽：主进程补拉——
   * 经既有插件请求通道发 stats-wake，主进程立即发起一帧泵查询并推送（旧主进程回 unknown action，无副作用）。
   * requestId 只作身份、不登记回执回调（补拉无需回包；登记会在主进程不回执时占满回调表）。
   * 50ms（桥心跳）与 150ms（有界补扫）两槽归 08、01、03 分片各自登记。 */
  if (typeof onVisibilityResume === "function") {
    onVisibilityResume(function () {
      for (var i = 0; i < instances.length; i++) {
        try { if (instances[i].trackResume) instances[i].trackResume(); } catch (e) { FATAL.trackResumeErr = String((e && e.stack) || e); }
      }
    }, 0);
    onVisibilityResume(function () {
      if (typeof mobileMode !== "undefined" && mobileMode) return;   // 移动端接收页没有主进程轮询插件请求
      try {
        pluginRequest("stats-wake", { requestId: "zusage-" + MY_GEN + "-" + (++pluginRequestSeq) });
      } catch (e) { FATAL.statsWakeErr = String(e); }
    }, 300);
  }
/* 产物末尾以 `//# sourceURL=zusage-overlay.js
})();` 收尾 boot 闭包——overlay-rate/lifecycle 测试在此注入内窥代码，
 * 需要访问闭包内 state 与 renderAll；12 是最后一个分片，必须保留该收尾。 */
//# sourceURL=zusage-overlay.js
})();
