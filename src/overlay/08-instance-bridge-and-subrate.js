    /* ---------- renderer store 桥客户端（v71，实例级）：一个 pane 一个订阅 ----------
     * 低频（2s）能力检测：API 在 + diagnostics 里有本 pane 会话的 topic → 绑定 store；
     * 绑定后 tracker.ingest 由订阅推送驱动（实时），store 关闭/换代（getState null /
     * 快照 sessionId 变）→ off 释放，下轮 tick 重绑。全链路失败 = 降级 DB 路径。 */
    /* v540：ZU_C2T_MEMO 已迁至 02 分片真正模块级有界内存 LRU（MAX=64，跨 pane/重挂共享，不落盘）。
     * 本辅助仅读取本 pane 实时模型选择器 quotaSelection（绝不读取滞后的 lastView.session.last），
     * 仅在 sid/provider/model 三者齐全时返回权威模型键，否则回退空串交由会话槽 s:${sid} 承接。 */
    function paneLiveModelKey(sid) {
      if (sid && typeof quotaSelection !== "undefined" && quotaSelection &&
          quotaSelection.sid === sid && quotaSelection.providerId && quotaSelection.modelId) {
        return quotaSelection.providerId + "\x1f" + quotaSelection.modelId;
      }
      return "";
    }
    function bridgeDetach(handle) {
      if (!handle || handle.dead) return;
      if (typeof cancelSubLiveUpdate === "function") cancelSubLiveUpdate();
      if (typeof hbStop === "function" && inactive()) hbStop();   // F-01 rule 25: heartbeat chain timer is released with the instance (dispose-time detach)
      handle.dead = true;
      handle.snap = null;   // issue #309：整窗快照记录不随已死 handle 滞留
      try { if (handle.off) handle.off(); } catch (e) { }   // 停订阅 + dispose tracker
      try { handle.store.off(); } catch (e) { }
      /* v766（每日巡检 WDA-192）：桥每次绑定拿到的都是新的租约句柄（turn-stats.js zuWrapStore 每次调用返回一个新包装），两个按对象
       * 判重的 wire 认不出「同一会话、新句柄」。句柄已 off、不再转发通知，绑在它上面的事件归约 wire 与投影登记
       * 一并放掉——冷启动后宿主上报的活动任务来回变，不放则每次重绑多一条（95 秒 25 次）。 */
      try { if (typeof ZUsageEventReducerWire !== "undefined" && ZUsageEventReducerWire && typeof ZUsageEventReducerWire.release === "function") ZUsageEventReducerWire.release(handle.store); } catch (e) { }
      try { if (typeof ZUsagePerfProjectionWire !== "undefined" && ZUsagePerfProjectionWire && typeof ZUsagePerfProjectionWire.unbind === "function") ZUsagePerfProjectionWire.unbind(handle.store); } catch (e) { }
      if (bridge.handle === handle) { bridge.handle = null; bridge.turnId = ""; }
      subRateDetach();   // 主桥释放（换代/切换/世代失效）时子代理速率桥一并释放
    }
    /* ---------- 子代理运行期速率桥（v97）：主会话 rows 的 subagent 行自带
     * childSessionId（turn-stats 的 runningSubagents 集合），据此用同一套 zuTryBindStore
     * 为**每个**运行中的子代理绑定会话 store，字符增量 ÷ c2t 估算各自输出 tok/s；
     * 主 chip 显示合计（Σ 有效槽位，并行 ≥2 个时动词后缀 ×N），tooltip/明细面板按
     * 槽位逐个展示。运行中请求未入库（DB 完成才写行，150s 实测零 running 行），这是
     * 唯一的实时来源；子代理思考文本若不进 rows（与主会话同款限制），characterRate
     * 为 null，该槽位速率缺席。生命周期跟随主桥：主桥释放/换代即全解绑；行结束
     * （runningSubagents 收敛）下一次 updateLive 自然解绑。
     * 上限保护：宿主 schema 允许 64 个并行 subagent，全绑会让订阅失控——只绑
     * rowId 最大（最新派发）的前 8 个，其余不估算（turn-stats 已按 rowId 升序给出）。 */
    var MAX_SUB_SLOTS = 8;
    var subRate = { slots: {}, sum: { rate: null, at: 0, count: 0 } };
    var subLiveFrame = null, subLiveFrameEpoch = 0, subBindingSync = false;
    function cancelSubLiveUpdate() {
      if (subLiveFrame === null) return;
      var frame = subLiveFrame;
      subLiveFrame = null;
      subLiveFrameEpoch++;
      try { if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame); } catch (e) { }
    }
    function scheduleSubLiveUpdate() {
      if (inactive() || subBindingSync) return;   // 同步首绑回调由当前 updateLive 尾部自然投影
      if (typeof requestAnimationFrame !== "function") {
        try { updateLive(); } catch (e) { FATAL.subLiveErr = String((e && e.stack) || e); }
        return;
      }
      if (subLiveFrame !== null) return;
      var epoch = subLiveFrameEpoch;
      try {
        subLiveFrame = requestAnimationFrame(function () {
          if (subLiveFrameEpoch !== epoch) return;   // 回调已经出队时，旧实例也不得刷新
          subLiveFrame = null;
          if (inactive()) return;
          try { updateLive(); } catch (e) { FATAL.subLiveErr = String((e && e.stack) || e); }
        });
      } catch (e) {
        subLiveFrame = null;
        try { updateLive(); } catch (err) { FATAL.subLiveErr = String((err && err.stack) || err); }
      }
    }
    /* 释放槽位的绑定资源但保留槽位（want/retryAt）：绑定失败/首调 detach 时等待
     * 2s 后重试；对未绑定槽位（handle 为 null）调用也安全。 */
    function subSlotReset(sl) {
      if (sl.handle) sl.handle.dead = true;
      try { if (sl.off) sl.off(); } catch (e) { }
      try { if (sl.store) sl.store.off(); } catch (e) { }
      if (sl.tracker) { try { sl.tracker.dispose(); } catch (e) { } }
      sl.handle = null; sl.store = null; sl.tracker = null; sl.off = null;
      sl.rate = null; sl.calib = null; sl.st = "";   // v180：清 st，防诊断把重试窗口计成 bound/rate
      sl.retryAt = Date.now() + 2000;
    }
    function subSlotDetach(sid) {   // 彻底移除槽位（行结束/主桥释放）
      var sl = subRate.slots[sid];
      if (!sl) return;
      subSlotReset(sl);
      delete subRate.slots[sid];
    }
    function subRateDetach() {   // 全解绑（主桥释放/换代/世代失效）
      for (var sid in subRate.slots) subSlotDetach(sid);
      subRate.sum = { rate: null, at: 0, count: 0 };
    }
    /* 合计视图：Σ 3 秒内有效的槽位速率；全部无效/过期（含时钟回拨）时为 {rate:null}（chip 回退状态词）。 */
    function subRateRecompute() {
      var now = Date.now(), sum = 0, at = 0, count = 0;
      for (var sid in subRate.slots) {
        var sl = subRate.slots[sid];
        if (sl.rate != null && now - sl.at >= 0 && now - sl.at <= 3000) { sum += sl.rate; count++; if (sl.at > at) at = sl.at; }
      }
      subRate.sum = count ? { rate: sum, at: at, count: count } : { rate: null, at: 0, count: 0 };
    }
    /* 单槽位展示文案（tooltip/明细面板共用）：有效速率 →「估 X t/s」；已绑但无速率
     * （思考期）→「估算中…」；未绑槽位 → 空串。 */
    function subRateSlotText(sid) {
      var sl = subRate.slots[sid];
      if (!sl) return "";
      var now = Date.now();
      return sl.rate != null && now - sl.at >= 0 && now - sl.at <= 3000
        ? L("估 ", "est ") + sl.rate.toFixed(1) + L(" t/s", " t/s")
        : L("估算中…", "estimating…");
    }
    /* ---------- 子代理行内速率 chip（v176）：把逐槽位估算/快照真实值投到会话流 Agent 行 ----------
     * 宿主 v4 行 testid = TID_V4_SUBAGENT_OPEN_SIDE_PANE + childSessionId（宿主 e2e 锁定的
     * 稳定契约），与上面 subRate 槽位键天然同源，两态互补：
     * ① 运行中槽位 3s 内有估算速率 →「估 X t/s」；思考期无字符流不显示（行内流光动画
     *    已指示运行中）；
     * ② 槽位收敛后读泵快照 sub.list 的 tps_avg（已完成段加权平均真实速率，查询无时间窗，
     *    重启后历史行也能回填）→「X t/s」；槽位解绑与泵推送之间有几秒无 chip 间隙，属预期。
     * chip 插在 .tool-summary-content 之后（缺该节点退回行末尾）；React 对未知末尾节点
     * 通常不回收，行虚拟化卸载/整行重挂时 chip 随节点消亡——本函数无状态对账，每拍按期望
     * 形态幂等重建，不持有 chip 引用。扫描根 = composer/wantedEl 祖先链最近
     * [data-session-id]（本 pane 会话壳）：分屏同会话时两实例各管各 pane，绝不互相覆写。
     * 悬停 tooltip 内容构建器挂 chip.__zuT，显隐由模块级 subTip 的委托监听驱动。 */
    var SUBROW_TID_PREFIX = "v4-subagent-open-side-pane-";
    function subRowPaneRoot() {
      var el = (composer && composer.isConnected) ? composer : (wantedEl && wantedEl.isConnected ? wantedEl : null);
      try {
        while (el && !(el.hasAttribute && el.hasAttribute("data-session-id"))) el = el.parentElement;
      } catch (e) { return null; }
      return el && el.isConnected ? el : null;
    }
    function subRowDurText(ms) {
      if (!(ms >= 1000)) return sec(ms);
      var total = Math.floor(ms / 1000), m = Math.floor(total / 60), s = total % 60;
      return m ? L(m + "分" + (s ? s + "秒" : ""), m + "m" + (s ? " " + s + "s" : "")) : L(total + "秒", total + "s");
    }
    /* tooltip 构建器收「数据包」而非元素：模块 showSubTip 的调用约定是
     * el.__zuT.buildTip(el.__zuT)（同 tpsChipTipHTML(t)），包里携带取数所需
     * 全部字段——v178 首版误按元素取 __zu* 导致全部 undefined、tooltip 恒显
     * 「— t/s」+无名（实机截图定案）。 */
    function subRowTipHTML(t) {
      var csid = t.csid || "", mode = t.mode || "";
      var s1 = null, list = (lastSub && lastSub.list) || [];
      for (var i = 0; i < list.length; i++) if (list[i] && list[i].sid === csid) { s1 = list[i]; break; }
      var name = (s1 && (String(s1.task || "").trim() || String(s1.title || "").trim())) ||
        String(t.title || "").trim() || L("子代理", "Sub-agent");
      var agent = s1 && s1.agent ? String(s1.agent) : "";
      /* 作用域样式挂在内容串里（同 quotaTip/tpsTip）：浮层是 body 级共享元素，样式随内容走 */
      var out = "<style>" +
        '.zusage-subrate-tip .rt-h{font-weight:600;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));margin:0 0 7px;overflow-wrap:anywhere}' +
        zuRtCss(".zusage-subrate-tip", true) +
        ".zusage-subrate-tip .sub-agent{font-weight:400;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:.9em}" +
        "</style>";
      out += '<div class="rt-h">' + ttEsc(name) + (agent ? ' <span class="sub-agent">' + ttEsc(agent) + "</span>" : "") + "</div>";
      var rateTxt = (t.rate || "—") + L(" t/s", " t/s");
      if (mode === "run") {
        /* v334：状态面板「运行中」兜底态（无槽位无数据）——既无估算也无将来的估算，
         * 不挂估速口径，只显事实与 DB 已知量。 */
        out += ttRow(L("状态", "State"), L("运行中", "running"));
        if (s1) {
          if (s1.input != null) out += ttRow(L("输入", "Input"), fmt(s1.input) + L(" token", " tokens"));
          out += ttRow(L("输出", "Output"), fmt(s1.output) + L(" token（含思考）", " tokens (thinking incl.)"));
          out += ttRow(L("请求数", "Requests"), (s1.requests || 0) + L(" 次", " requests"));
        }
        return out;
      }
      if (mode === "est") {
        out += ttRow(L("估速", "Estimate"), rateTxt);
        var sl = subRate.slots[csid];
        if (sl && sl.store) {
          try {
            var st = sl.store.getState(), snap = st && st.snapshot;
            var tid = zuActiveTurnId(snap), ts = (tid && sl.tracker) ? sl.tracker.get(tid) : null;
            if (ts && ts.startedAt) out += ttRow(L("已运行", "Running for"), subRowDurText(Date.now() - ts.startedAt));
            if (ts && ts.totalCharacters > 0) {
              var c2t = sl.calib || (typeof zuC2tRead === "function" && zuC2tRead("", csid)) || DEFAULT_CHARS_PER_TOKEN;
              out += ttRow(L("累计输出", "Output"), "≈" + fmt(ts.totalCharacters / c2t) + L(" token", " tokens"));
            }
          } catch (e) { }
        }
        out += ttRow(L("口径", "Basis"), L("字符增量估算；完成后切换真实值", "Text-delta estimate; actual value on completion"));
      } else {
        out += ttRow(L("平均速率", "Average rate"), rateTxt);
        if (s1) {
          if (s1.input != null) out += ttRow(L("输入", "Input"), fmt(s1.input) + L(" token", " tokens"));
          out += ttRow(L("输出", "Output"), fmt(s1.output) + L(" token（含思考）", " tokens (thinking incl.)"));
          out += ttRow(L("请求数", "Requests"), (s1.requests || 0) + L(" 次", " requests"));
          if (s1.started || s1.last) out += ttRow(L("起始时间", "Time span"),
            (s1.started ? fmtStartS(s1.started) : "—") + " - " + (s1.last ? fmtStartS(s1.last) : "—"));
        }
        out += ttRow(L("口径", "Basis"), L("已完成段加权平均（Σ输出 ÷ Σ生成耗时）", "Completed-segment weighted average"));
      }
      return out;
    }
    function renderSubAgentRows() {
      if (inactive()) return;
      if (!(composer && composer.isConnected) && !(wantedEl && wantedEl.isConnected)) return;
      var rootEl = subRowPaneRoot();
      if (!rootEl) return;
      /* v178 ⚙「子代理行内速率」门：关闭即摘净本 pane 已有 chip 并收起本 pane 的悬停
       * 浮层，重开由 0.1s 心跳自然重建；只门控行内展示——槽位估算与主 chip「子代理
       * 运行中 · 估 X t/s」合计是独立功能，照常工作。 */
      if (!state.show.subRate) {
        var staleChips = rootEl.querySelectorAll(".zu-subrate");
        for (var sc = 0; sc < staleChips.length; sc++) { try { staleChips[sc].remove(); } catch (e) { } }
        /* 只收本类 chip 的浮层（v334 修复）：宽条件会在 subRate 关 + wfChip 开时杀掉
         * 悬停中的 .zu-wfrun/.zu-substat tooltip（10Hz 心跳常驻执行，闪烁）；其它类
         * chip 的断连收起由各自渲染器尾部分支与 dispose 链负责。 */
        if (subTipFor && subTipFor.classList && subTipFor.classList.contains("zu-subrate") &&
            (rootEl.contains(subTipFor) || !subTipFor.isConnected)) hideSubTip();
        return;
      }
      var now = Date.now(), list = (lastSub && lastSub.list) || [], bySid = {};
      for (var i = 0; i < list.length; i++) if (list[i] && list[i].sid) bySid[list[i].sid] = list[i];
      var rows;
      try { rows = rootEl.querySelectorAll('[data-testid^="' + SUBROW_TID_PREFIX + '"]'); } catch (e) { return; }
      var dark = true;
      try { dark = document.documentElement.classList.contains("dark"); } catch (e) { }
      for (var r = 0; r < rows.length; r++) {
        var el = rows[r], tattr = String(el.getAttribute("data-testid") || "");
        if (tattr.length <= SUBROW_TID_PREFIX.length) continue;
        var csid = tattr.slice(SUBROW_TID_PREFIX.length);
        var sl = subRate.slots[csid];
        var rate = (sl && sl.rate != null && now - sl.at <= 3000) ? sl.rate : null;
        var mode = rate != null ? "est" : "";
        if (!mode && bySid[csid] && bySid[csid].tps_avg > 0) { rate = bySid[csid].tps_avg; mode = "real"; }
        var chip = el.querySelector(".zu-subrate");
        if (!mode) { if (chip) { try { chip.remove(); } catch (e) { } } continue; }
        var band = tpsBand(rate);
        var bandCls = band ? band.cls : "ok";
        /* 十档色的浅色加深版是后代选择器（.zu-light .ok），档位类挂内层 span、
         * zu-light 挂 chip 本体（同 syncTpsChip 结构），两态切换只换内层。 */
        var cls = "zu-subrate" + (dark ? "" : " zu-light");
        var txt = (mode === "est" ? L("估 ", "est ") : "") + rate.toFixed(1) + L(" t/s", " t/s");
        var sig = mode + "|" + bandCls + "|" + cls + "|" + txt;
        if (!chip) {
          chip = document.createElement("span");
          chip.className = cls;
          chip.innerHTML = '<span class="' + bandCls + '">' + ttEsc(txt) + "</span>";
          chip.__zuSig = sig;
          var anchor = el.querySelector(".tool-summary-content") || el;
          try {
            if (anchor === el) el.appendChild(chip);
            else anchor.parentNode.insertBefore(chip, anchor.nextSibling);
          } catch (e) { continue; }
        } else if (chip.parentElement !== el) {
          try { el.appendChild(chip); } catch (e) { }
        }
        if (chip.__zuSig !== sig) {
          chip.__zuSig = sig;
          chip.className = cls;
          /* v757：内容刷新走树同步（只改文字节点与档位类，不删内层 span 重建——每次重建都是在宿主主区域里插节点） */
          if (typeof zuHtmlSync === "function") zuHtmlSync(chip, '<span class="' + bandCls + '">' + ttEsc(txt) + "</span>");
          else chip.innerHTML = '<span class="' + bandCls + '">' + ttEsc(txt) + "</span>";
        }
        chip.setAttribute("data-zusage-csid", csid);
        /* tooltip 数据包（buildTip 收包不收元素，见 subRowTipHTML 注释）：
         * showSubTip 以 el.__zuT.buildTip(el.__zuT) 调用，取数全走包内字段。 */
        chip.__zuT = { buildTip: subRowTipHTML, csid: csid, mode: mode,
                       rate: rate.toFixed(1), title: el.getAttribute("title") || "" };
      }
      if (subTipFor && subTipFor.isConnected && subTipFor.__zuT) showSubTip(subTipFor);   // 悬停中随推送刷新（签名幂等不重建）
      else if (subTipFor && !subTipFor.isConnected) hideSubTip();
    }
    /* ---------- 工作流 run 卡 chip（v332）：会话流的宿主动态
     * 工作流卡片（[data-testid="workflow-card"]，data-workflow-run-id 携带 runId）注入
     * 运行汇总。数据双源：
     * ① 泵快照 sub.list 的 sess_dwf-<runId> 前缀行（完成态，每 ask 落库后随推送刷新）——
     *    run 级聚合速率按 tps_out/tps_gen 分量 Σout ÷ Σgen 加权（不能对各 tps_avg 直接
     *    平均）；旧快照缺分量字段时只显 token。
     * ② 卡 DOM 实时状态：data-workflow-card-state + 卡内 [data-agent-status] 计 running
     *    数（会话流内药丸不带 session id，只能提供 run 级计数）。
     * 悬停 tooltip 复用 subTip 浮层与 01 的委托监听（判定含 .zu-wfrun，不加新监听）；
     * 签名幂等、不持有 chip 引用，React 重建由 render 与 heavy（600ms）两处对账兜回。
     * 调用点=render 尾部与 compact 短路尾部（数据点）+ heavy（DOM 对账点），不上 100ms
     * 心跳（specs/perf-lag-reduction.md 热路径预算；状态点延迟 ≤600ms 属预期）。 */
    var WF_CARD_TID = "workflow-card";
    /* 按「已知 runId 集合」前缀匹配分组，不从 sid 反推 runId——runId 自身含 `-`
     * （dwfrun-<uuid>），取首个 `-` 会错切成 "dwfrun"；runId 以 DOM 卡的
     * data-workflow-run-id 为准（宿主同源值），sess_dwf-<runId>- 前缀匹配可靠。 */
    function wfRunsFromList(runIds) {
      var out = {}, list = (lastSub && lastSub.list) || [];
      for (var i = 0; i < list.length; i++) {
        var it = list[i];
        if (!it || !it.sid || String(it.sid).indexOf("sess_dwf-") !== 0) continue;
        for (var r = 0; r < runIds.length; r++) {
          if (String(it.sid).indexOf("sess_dwf-" + runIds[r] + "-") !== 0) continue;
          var g = out[runIds[r]];
          if (!g) g = out[runIds[r]] = { runId: runIds[r], total: 0, requests: 0, outSum: 0, genSum: 0, actors: [] };
          g.total += it.total || 0;
          g.requests += it.requests || 0;
          g.outSum += it.tps_out || 0;
          g.genSum += it.tps_gen || 0;
          g.actors.push(it);
          break;
        }
      }
      return out;
    }
    function wfRunStateOf(card) {
      var st = card.getAttribute("data-workflow-card-state") ||
               card.getAttribute("data-workflow-run-status") || "";
      var running = 0, pills = null;
      try { pills = card.querySelectorAll("[data-agent-status]"); } catch (e) { pills = null; }
      if (pills) {
        for (var i = 0; i < pills.length; i++) {
          if (String(pills[i].getAttribute("data-agent-status") || "") === "running") running++;
        }
      }
      return { state: st, running: running, pills: pills ? pills.length : 0 };
    }
    /* tooltip 构建器收包不收元素（同 subRowTipHTML 约定）：showSubTip 以
     * el.__zuT.buildTip(el.__zuT) 调用，取数全走包内字段。 */
    function wfRunTipHTML(t) {
      /* v371：作用域前缀改 .zusage-subrate-tip——浮层宿主类名恒为 tip zusage-subrate-tip
       * （showSubTip 从不挂 zusage-wfrun-tip），旧前缀整段 CSS 是死代码，wf-name 的
       * 单行省略/数值右对齐从未生效；wf-* 类仅本构建器产出，改前缀不影响其它 tip 内容 */
      var out = "<style>" +
        '.zusage-subrate-tip .rt-h{font-weight:600;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));margin:0 0 7px;overflow-wrap:anywhere}' +
        '.zusage-subrate-tip .rt-row{display:flex;gap:12px;margin:4px 0;align-items:flex-start}' +
        '.zusage-subrate-tip .rt-row b{flex:0 0 86px;min-width:0;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-weight:500}' +
        '.zusage-subrate-tip .rt-row span{min-width:0;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));overflow-wrap:anywhere}' +
        /* v373：两个构建器共用 subTip DOM、每次只注入自己的 style——.sub-agent 徽标样式
         * 原仅 subRowTipHTML 携带，wf tip 的 runShort 命中不到（既存问题，v371 改作用域后
         * 同段收尾补齐）：灰色小字，不随 runShort 长度撑破 */
        '.zusage-subrate-tip .sub-agent{font-weight:400;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:.9em;overflow-wrap:anywhere}' +
        ".zusage-subrate-tip .wf-actor{display:flex;gap:8px;margin:3px 0;font-size:.92em;align-items:baseline}" +
        ".zusage-subrate-tip .wf-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
        ".zusage-subrate-tip .wf-num{flex:0 0 auto;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-variant-numeric:tabular-nums}" +
        "</style>";
      out += '<div class="rt-h">' + ttEsc(L("工作流", "Workflow")) + ' <span class="sub-agent">' + ttEsc(t.runShort) + "</span></div>";
      var stText = t.running > 0 ? L("运行中 · ", "running · ") + t.running + L(" 个执行中", " active")
        : (t.state || L("未知", "unknown"));   // 原文进 ttRow 由其统一转义（v334：去内层 ttEsc 防双重转义）
      out += ttRow(L("状态", "State"), stText);
      out += ttRow(L("Token 合计", "Tokens"), fmt(t.total));
      if (t.rate != null) {
        out += ttRow(L("聚合速率", "Aggregate rate"), t.rate + L(" t/s", " t/s"));
        out += ttRow(L("口径", "Basis"), L("已完成段加权平均（Σ输出 ÷ Σ生成耗时）；运行中部分完成后计入",
          "Completed-segment weighted average; in-flight asks count in as they settle"));
      }
      out += ttRow(L("请求数", "Requests"), t.requests + L(" 次", " requests"));
      if (t.actors && t.actors.length) {
        out += '<div class="rt-row"><b>' + ttEsc(L("执行者", "Actors")) + "</b><span>";
        for (var i = 0; i < t.actors.length; i++) {
          var a = t.actors[i];
          out += '<div class="wf-actor"><span class="wf-name">' + ttEsc(a.name) + "</span>" +
            '<span class="wf-num">' + fmt(a.total) + (a.tps != null ? " · " + a.tps + L(" t/s", " t/s") : "") + "</span></div>";
        }
        out += "</span></div>";
      }
      return out;
    }
    function renderWorkflowCards() {
      if (inactive()) return;
      if (!(composer && composer.isConnected) && !(wantedEl && wantedEl.isConnected)) return;
      var rootEl = subRowPaneRoot();
      if (!rootEl) return;
      /* ⚙「工作流卡汇总」门（同 subRate 门语义）：关闭即摘净本 pane chip 并收起悬停浮层，
       * 重开由 render/heavy 对账自然重建。 */
      if (!state.show.wfChip) {
        var staleWf = rootEl.querySelectorAll(".zu-wfrun");
        for (var wc = 0; wc < staleWf.length; wc++) { try { staleWf[wc].remove(); } catch (e) { } }
        if (subTipFor && subTipFor.classList && subTipFor.classList.contains("zu-wfrun")) hideSubTip();
        return;
      }
      var cards;
      try { cards = rootEl.querySelectorAll('[data-testid="' + WF_CARD_TID + '"]'); } catch (e) { return; }
      if (!cards.length) return;
      /* 摘除单卡旧 chip（v334）：run 失败/取消且无任何 ask 落库、或宿主摘掉状态属性后，
       * 不满足渲染条件的卡不再保留上一拍的「运行中」残留。 */
      var wfChipStale = function (card0) {
        var old = card0.querySelector(".zu-wfrun");
        if (old) { try { old.remove(); } catch (e) { } }
      };
      var runIds = [];
      for (var rc = 0; rc < cards.length; rc++) {
        var rid0 = String(cards[rc].getAttribute("data-workflow-run-id") || "");
        if (rid0) runIds.push(rid0);
        else wfChipStale(cards[rc]);   // v335：runId 被宿主剥掉同样算不满足条件，摘残留（空 runIds 早退前执行）
      }
      if (!runIds.length) return;
      var runs = wfRunsFromList(runIds);
      var dark = true;
      try { dark = document.documentElement.classList.contains("dark"); } catch (e) { }
      for (var c = 0; c < cards.length; c++) {
        var card = cards[c];
        var runId = String(card.getAttribute("data-workflow-run-id") || "");
        if (!runId) { wfChipStale(card); continue; }
        var dom = wfRunStateOf(card);
        if (!dom.state && !dom.pills) { wfChipStale(card); continue; }   // 无状态属性的卡不认（防宿主同名 testid 漂移出别物；全缺与它重合，不单列）
        var g = runs[runId] || { runId: runId, total: 0, requests: 0, outSum: 0, genSum: 0, actors: [] };
        var rate = g.genSum > 0 ? g.outSum * 1000 / g.genSum : null;   // tps_gen 分量是毫秒（同 _rated_tps：Σout ÷ (Σgen/1000)）
        var bandCls = "ok", parts = [];
        if (g.total > 0) parts.push(fmt(g.total));
        if (rate != null) {
          bandCls = (tpsBand(rate) || { cls: "ok" }).cls;
          parts.push(rate.toFixed(1) + L(" t/s", " t/s"));
        }
        if (!parts.length && dom.running > 0) parts.push(L("运行中", "running"));
        if (!parts.length) { wfChipStale(card); continue; }   // 无 token、无速率、也不在跑：摘旧 chip
        var txt = parts.join(L(" · ", " · "));
        var cls = "zu-wfrun" + (dark ? "" : " zu-light");
        var sig = bandCls + "|" + cls + "|" + txt + "|" + dom.state + "|" + dom.running;
        var chip = card.querySelector(".zu-wfrun");
        if (!chip) {
          chip = document.createElement("span");
          chip.className = cls;
          chip.__zuSig = "";
          var anchor0 = card.querySelector(".workflow-card-status");
          try {
            if (anchor0) anchor0.parentNode.insertBefore(chip, anchor0.nextSibling);
            else card.appendChild(chip);
          } catch (e) { continue; }
        }
        if (chip.__zuSig !== sig) {
          chip.__zuSig = sig;
          chip.className = cls;
          /* v757：内容刷新走树同步（只改文字节点与档位类，不删内层 span 重建——每次重建都是在宿主主区域里插节点） */
          if (typeof zuHtmlSync === "function") zuHtmlSync(chip, '<span class="' + bandCls + '">' + ttEsc(txt) + "</span>");
          else chip.innerHTML = '<span class="' + bandCls + '">' + ttEsc(txt) + "</span>";
        }
        /* tooltip 包每拍重写（v334）：requests/actor 名只进包不进 sig——ask 空结算或
         * 任务名后补时保持「打开瞬间内容最新」。 */
        var actors = [];
        for (var ai = 0; ai < g.actors.length; ai++) {
          var a0 = g.actors[ai];
          actors.push({ name: (String(a0.task || "").trim() || String(a0.title || "").trim() || String(a0.sid || "").slice(-6)),
                        total: a0.total || 0, tps: (a0.tps_avg > 0 ? a0.tps_avg.toFixed(1) : null) });
        }
        chip.__zuT = { buildTip: wfRunTipHTML, runId: runId, runShort: runId.slice(-12), state: dom.state,
                       running: dom.running, total: g.total, requests: g.requests,
                       rate: (rate != null ? rate.toFixed(1) : null), actors: actors };
      }
      if (subTipFor && subTipFor.isConnected && subTipFor.__zuT) showSubTip(subTipFor);   // 悬停中随推送刷新（签名幂等不重建）
      else if (subTipFor && !subTipFor.isConnected) hideSubTip();
    }
    /* 心跳读快照（issue #309 规则 10）：100ms 心跳不得对桥包装
     * getState()——桥 v2 每次读都是整窗深拷贝（O(window)：本机 374 行 ≈1ms，报告者 6868 行 ≈86ms；
     * 心跳每拍读两次就把主线程占满）。通知回调已把最新快照记在 handle 上（snap/snapAt），心跳路径的
     * 消费方（bridgeTick 健康检查、subRunningList、「思考中」合成）都读这份记录。记录超过
     * SNAP_FRESH_MS 无更新才回源 getState() 一次并回写——这次回源兼作 store 关闭/换代的探活
     * （读到 null 或 sessionId 变，调用方按既有语义脱离重绑）；pane 切会话由 handle.sid/sideKey
     * 与当前会话的比对即时重绑，不靠探活。age<0（系统时钟回拨）按陈旧处理，不让记录永远「新鲜」。 */
    var SNAP_FRESH_MS = 2000, SNAP_SRC_BUDGET_MS = 8;   // v349：回源实测 ≥8ms（规则 12 同阈值）时新鲜窗退避
    function handleSnapshot(h) {
      if (!h || h.dead || !h.store) return null;
      var now = Date.now();
      if (typeof h.snapAt === "number") {
        var age = now - h.snapAt;
        if (age >= 0 && age < SNAP_FRESH_MS * (1 << (h.freshMul || 0))) return h.snap || null;
      }
      var snap = null, t0 = perfMs();
      try { var st = h.store.getState(); snap = (st && st.snapshot) || null; } catch (e) { snap = null; }
      /* v349（issue #342 规则 18a）：回源即整窗深拷贝，长窗口
       * 会话单次可达几十 ms（报告者 6868 行 ≈86ms）——实测 ≥8ms 时把本 handle 的新鲜窗
       * 逐档退避 2s→4s→8s，<8ms 立即回 1 档（小窗口/新会话自动恢复 2s）。影响面只有
       * 静默期「思考中已观察 Xs」走字粒度与探活延迟（≤8s）；活跃期快照由通知回调写入，
       * 本不回源；pane 切会话仍即时重绑。 */
      var cost = perfMs() - t0;
      FATAL.snapSrcMs = Math.round(cost);
      h.freshMul = cost >= SNAP_SRC_BUDGET_MS ? Math.min(2, (h.freshMul || 0) + 1) : 0;
      h.snap = snap;
      h.snapAt = now;
      return snap;
    }
    /* ---------- 运行中子代理集合补给（v333）：
     * rows 行（turn-stats 透传，父会话尾部 60 行窗口内）∪ 桥快照 backgroundWorks 的
     * 后台智能体条目——后台运行中用户继续对话会把启动行滚出窗口，backgroundWorks
     * 是事件驱动 state 键、窗口无关（kind 闭集 bash|subagent|workflow，status 闭集
     * running|resultPending|failed|cancelled，resultPending=已完成不计）；条目投递后
     * 消失，由既有对账自然解绑槽位。snapshot.subagents.running 与 rows 同窗口派生，
     * 不作补给源。 */
    function subRunningList(stats) {
      var list = (stats && !stats.complete && Array.isArray(stats.runningSubagents)) ? stats.runningSubagents.slice() : [];
      var h = bridge.handle;
      if (!h || h.dead || !h.store) return list;
      var snap = handleSnapshot(h);   // issue #309：读通知回调记下的快照，不在 100ms 心跳里 getState()
      /* 会话校验（v334）：pane 原地切会话后、bridgeTick 重绑前的一拍内不得并入上一
       * 会话的后台任务清单（同函数族既有的 snap.sessionId 校验纪律）。 */
      if (!snap || snap.sessionId !== h.sid) return list;
      var works = snap.backgroundWorks;
      if (!Array.isArray(works)) return list;
      for (var i = 0; i < works.length; i++) {
        var w = works[i];
        if (w && w.kind === "subagent" && w.status === "running" &&
            typeof w.childSessionId === "string" && w.childSessionId) {
          var dup = false;
          for (var j = 0; j < list.length; j++) if (list[j] && list[j].childSessionId === w.childSessionId) { dup = true; break; }
          if (!dup) list.push({ childSessionId: w.childSessionId });
        }
      }
      return list;
    }
    if (typeof zuRcMarked === "function") subRunningList = zuRcMarked("subRunningList", subRunningList);   // v500：资源中心任务插桩（墙钟耗时，非 CPU；观测关闭时原样返回）
    /* ---------- 状态面板 Agents 行速率 chip（v333）：
     * 宿主状态面板 Agents 分区行（v4-running-subagent-item + data-child-session-id，
     * e2e 锁定）是后台智能体的主要运行态 UI，宿主只有 elapsed 计时无用量。行内注入
     * .zu-substat（独立类名：不被 subRate 门的摘净选择器误伤，但同受 state.show.subRate
     * 门控）——槽位估算（3s 内）→「估 X t/s」；槽位在但无字符流 →「估算中…」；无槽位
     * → sub.list tps_avg 回填 →「X t/s」；全缺 →「运行中」。tooltip 复用 subRowTipHTML
     * 数据包与 subTip 浮层（01 委托判定含 .zu-substat）。调用点=render 尾部 + heavy
     * （600ms 对账），不上 100ms 心跳（热路径预算）。锚点为宿主内部 testid，漂移时
     * 零命中 no-op。 */
    function renderRunningSubagentItems() {
      if (inactive()) return;
      if (!(composer && composer.isConnected) && !(wantedEl && wantedEl.isConnected)) return;
      var rootEl = subRowPaneRoot();
      if (!rootEl) return;
      if (!state.show.subRate) {   // 子代理速率族共用开关：关即摘净并收起本 pane 悬停浮层
        var staleStat = rootEl.querySelectorAll(".zu-substat");
        for (var sc = 0; sc < staleStat.length; sc++) { try { staleStat[sc].remove(); } catch (e) { } }
        if (subTipFor && subTipFor.classList && subTipFor.classList.contains("zu-substat")) hideSubTip();
        return;
      }
      var now = Date.now(), list = (lastSub && lastSub.list) || [], bySid = {};
      for (var li = 0; li < list.length; li++) if (list[li] && list[li].sid) bySid[list[li].sid] = list[li];
      var rows;
      try { rows = rootEl.querySelectorAll('[data-testid="v4-running-subagent-item"]'); } catch (e) { return; }
      var dark = true;
      try { dark = document.documentElement.classList.contains("dark"); } catch (e) { }
      for (var r = 0; r < rows.length; r++) {
        var el = rows[r];
        var csid = String(el.getAttribute("data-child-session-id") || "");
        if (!csid) continue;
        var sl = subRate.slots[csid];
        var rate = (sl && sl.rate != null && now - sl.at <= 3000) ? sl.rate : null;
        var bandCls = "ok", txt, mode = "est";
        if (rate != null) {
          var band = tpsBand(rate);
          bandCls = band ? band.cls : "ok";
          txt = L("估 ", "est ") + rate.toFixed(1) + L(" t/s", " t/s");
        } else if (bySid[csid] && bySid[csid].tps_avg > 0) {
          rate = bySid[csid].tps_avg;   // 转场瞬间（行还在、槽位刚解绑）回填真实均速
          bandCls = (tpsBand(rate) || { cls: "ok" }).cls;
          txt = rate.toFixed(1) + L(" t/s", " t/s");
          mode = "real";
        } else if (sl) {
          bandCls = "dim";   // 绑定中/思考期：无字符流不显估算，估速口径仍适用（等待字符流）
          txt = L("估算中…", "estimating…");
        } else {
          bandCls = "dim";
          txt = L("运行中", "running");
          mode = "run";   // v334：无槽位无数据，既无估算也无将来的估算，tooltip 不挂估速口径
        }
        var chip = el.querySelector(".zu-substat");
        var cls = "zu-substat" + (dark ? "" : " zu-light");
        var sig = mode + "|" + bandCls + "|" + cls + "|" + txt;
        if (!chip) {
          chip = document.createElement("span");
          chip.className = cls;
          chip.__zuSig = "";   // 置空走下方内容分支首建即写（预设 sig 会跳过 innerHTML，chip 恒空白）
          try { el.appendChild(chip); } catch (e) { continue; }
        } else if (chip.parentElement !== el) {
          /* v334：宿主结构变更可能把 chip 裹进更深容器——回位到行直接子节点，保住
           * margin-left:auto 靠右定位（renderSubAgentRows 同款守卫）。 */
          try { el.appendChild(chip); } catch (e) { }
        }
        if (chip.__zuSig !== sig) {
          chip.__zuSig = sig;
          chip.className = cls;
          /* v757：内容刷新走树同步（只改文字节点与档位类，不删内层 span 重建——每次重建都是在宿主主区域里插节点） */
          if (typeof zuHtmlSync === "function") zuHtmlSync(chip, '<span class="' + bandCls + '">' + ttEsc(txt) + "</span>");
          else chip.innerHTML = '<span class="' + bandCls + '">' + ttEsc(txt) + "</span>";
        }
        chip.setAttribute("data-zusage-csid", csid);
        chip.__zuT = { buildTip: subRowTipHTML, csid: csid, mode: mode,
                       rate: (rate != null ? rate.toFixed(1) : ""), title: el.getAttribute("title") || "" };
      }
      if (subTipFor && subTipFor.isConnected && subTipFor.__zuT) showSubTip(subTipFor);   // 悬停中随推送刷新（签名幂等不重建）
      else if (subTipFor && !subTipFor.isConnected) hideSubTip();
    }
    /* ---------- 主格子代理运行态合成（v336）：
     * 后台智能体经 backgroundWorks 补给进槽位后，主会话自身无实时轮（空闲/上一轮已
     * 完成）时速度格仍静态显示会话均——合成 runningTool=Agent 态让 zuBarSpeedView 走
     * 既有子代理分支（「子代理运行中 · 估 X t/s」×N，槽位有估算时；绑定中/思考期
     * 降级为状态词），后台全部结束（槽位解绑）自动回落会话均。主会话自己的轮在跑
     * 时优先返回原 stats（v87 合成分支先行、工具/正文态不被覆盖）。 */
    function synthesizeBackgroundStats(stats) {
      if (stats && !stats.complete) return stats;
      var want = [];
      for (var sid in subRate.slots) {
        if (subRate.slots[sid] && subRate.slots[sid].want) want.push({ childSessionId: sid });
      }
      if (!want.length) return stats;
      return {
        complete: false, characterRate: null,
        runningTool: { name: "Agent", startedAt: null,
                       childSessionId: want[want.length - 1].childSessionId },
        phase: "tool", observedMs: 0, observedLive: true, totalCharacters: 0,
        runningSubagents: want,
      };
    }
    /* 每次主桥数据到达时 reconcile：不在 runningSubagents 里的槽位解绑，新出现的
     * 尝试绑定（槽位级 2s 节流——updateLive 挂在 0.1s 心跳上，不节流会让 diag 全表
     * 枚举跟着心跳空转）。 */
    function subRateTick(runningSubagents) {
      var list = [];
      if (runningSubagents) {
        /* turn-stats 按 rowId 升序给出（最早在前）；超上限时从尾部取，保住的是
         * 最新派发的 8 个（v180 review 修正：旧实现取头部=最早派发，与注释相反） */
        for (var i = runningSubagents.length - 1; i >= 0 && list.length < MAX_SUB_SLOTS; i--) {
          var cs = runningSubagents[i] && runningSubagents[i].childSessionId;
          if (cs && list.indexOf(cs) < 0) list.push(cs);
        }
      }
      for (var sid in subRate.slots) if (list.indexOf(sid) < 0) subSlotDetach(sid);
      for (var j = 0; j < list.length; j++) {
        if (!subRate.slots[list[j]]) {
          subRate.slots[list[j]] = { handle: null, store: null, tracker: null, off: null,
                                     rate: null, at: 0, calib: null, retryAt: 0, want: list[j], st: "" };
        }
        subTryBindSlot(subRate.slots[list[j]]);
      }
      subRateRecompute();
      /* v179 定位诊断：原地写字段（对象不换引用），随 ~15 次泵拉取落 diag-*.json。
       * 绑定与否按 handle 判（v180 review：reset 重试窗口的槽位残留旧 st 会把
       * 已解绑槽位计成 bound/rate），未绑定槽位一律入 noStore 桶。 */
      var dBound = 0, dRate = 0, dThink = 0, dCalib = 0, dNo = 0;
      for (var dKey in subRate.slots) {
        var dSl = subRate.slots[dKey];
        if (!dSl.handle) { dNo++; continue; }
        dBound++;
        if (dSl.st === "rate") dRate++;
        else if (dSl.st === "thinking") dThink++;
        else if (dSl.st === "calib") dCalib++;
      }
      SUBRATE_DIAG.want = list.length;
      SUBRATE_DIAG.bound = dBound;
      SUBRATE_DIAG.rate = dRate;
      SUBRATE_DIAG.think = dThink;
      SUBRATE_DIAG.calib = dCalib;
      SUBRATE_DIAG.noStore = dNo;
      SUBRATE_DIAG.acqFn = typeof window.__zusageAcquireConversationStore === "function" ? 1 : 0;
      SUBRATE_DIAG.t = Date.now();
    }
    function subTryBindSlot(sl) {
      var nowBind = Date.now();
      if (sl.retryAt > nowBind + 2000) sl.retryAt = 0;   // v540：系统时钟回拨保护，防 retryAt 卡死
      if (sl.handle || nowBind < sl.retryAt) return;
      var store = zuTryBindStore(sl.want);
      if (store) {
        sl.st = "bound";
      } else {
        /* v179：后台运行子代理在宿主注册表里没有现成 store（目录面板不下钻不订阅，
         * T2 上线以来运行期估算从未真正工作过的根因）。桥 v2 提供
         * __zusageAcquireConversationStore：按本 pane 已验证 scope 的父工作区
         * acquire 子会话租约（同下钻路径，refcount 计数、off 时 release）。
         * 仅 sess_subagent_ 前缀 + 本地会话；桥未升级（v1）时为 null，退回 2s 重试。 */
        var scope = readPaneScope(wantedEl, pickedSid || instSid, pid);
        if (scope && !scope.remoteSessionId) store = zuAcquireSubStore(sl.want, scope);
        if (!store) {
          sl.st = "noStore";
          sl.retryAt = Date.now() + 2000;
          return;   // 注册表里还没有该 topic 且不可 acquire：2s 后再试
        }
        sl.st = "acquired";
      }
      var h = { dead: false, sid: sl.want };
      var tracker = TURN_STATS.createTracker();
      sl.handle = h; sl.store = store; sl.tracker = tracker;
      var offFn = TURN_STATS.subscribeStore(store, tracker, function (st) {
        if (inactive() || h.dead) { subSlotReset(sl); subRateRecompute(); return; }
        /* issue #309 复审：st 是本次通知已读的 state，不再 store.getState()（同主桥，规则 11） */
        var snap = st && st.snapshot;
        if (!snap || snap.sessionId !== sl.want) { subSlotReset(sl); subRateRecompute(); return; }   // 关闭/换代：重置待重试
        var tid = zuActiveTurnId(snap);
        var stats = tid ? tracker.get(tid) : null;
        if (stats && !stats.complete) {
          if (stats.characterRate != null) {
            sl.rate = stats.characterRate /
              (sl.calib || (typeof zuC2tRead === "function" && zuC2tRead("", sl.want)) || DEFAULT_CHARS_PER_TOKEN);
            sl.at = Date.now();
            sl.st = "rate";
          } else {
            sl.rate = null;   // 思考期无可测字符流：该槽位缺席合计
            sl.st = "thinking";
          }
        } else if (stats && stats.complete) {
          var subCal = typeof zuC2tCalibrate === "function"
            ? zuC2tCalibrate(stats, sl.calib, "", sl.want, sl.calibTurnId, tid, Date.now())
            : (stats.observedLive && stats.state === "completedSuccess" && !stats.isCompact && !stats.windowTruncated &&
               !(tid && sl.calibTurnId === tid) && stats.outputTokens >= 40 && stats.totalCharacters >= 40 &&
               (stats.totalCharacters / stats.outputTokens) >= 0.6 && (stats.totalCharacters / stats.outputTokens) <= 8.0
               ? (function () {
                   var c = Math.max(1.0, Math.min(6.0, stats.totalCharacters / stats.outputTokens));
                   return (typeof sl.calib === "number" && isFinite(sl.calib) && sl.calib >= 1.0 && sl.calib <= 6.0)
                     ? (0.35 * c + 0.65 * sl.calib) : c;
                 })() : null);
          if (subCal != null) {
            sl.calib = subCal;   // v540：子代理 c2t 自校准过同款 8 项防污染门控
            sl.calibTurnId = tid || "";
            sl.st = "calib";
          }
        }
        subRateRecompute();
        /* 回调跑在宿主 store 的通知分发里，异常会冒进宿主其它订阅者（泵入口对 render 同款包裹） */
        scheduleSubLiveUpdate();
      });
      sl.off = offFn;
      /* subscribeStore 会同步首调一次回调：首调即 reset（换代/sessionId 不匹配）时
       * h.dead 已置位，offFn 是悬挂订阅的解绑函数——直接判 offFn 会把它当成功绑定
       * 写回（10Hz 重绑抖动 + 订阅泄漏，review P1）。按 h.dead 判定：显式释放 offFn
       * （幂等，兼带 dispose tracker），subSlotReset 自带 2s 节流防心跳空转。 */
      if (!offFn || h.dead) {
        if (offFn) { try { offFn(); } catch (e) { } }
        subSlotReset(sl);
      }
    }
    function sideHandleValid(handle) {
      if (!handle || handle.dead) return false;
      var sid = instSid || pickedSid || "";
      if (handle.sideKey === null) return sid === handle.sid;   // v174：主分栏也校验会话——切会话后、下次 bridgeTick 重绑前不得读旧 tracker
      var scope = readPaneScope(wantedEl, sid, pid);
      var key = scope && JSON.stringify([scope.sid, scope.identity, scope.workspacePath, scope.remoteSessionId]);
      return sid === handle.sid && key === handle.sideKey;
    }
    function bridgeTick() {
      if (inactive()) return;
      if (typeof zuStreamSyncInst === "function") zuStreamSyncInst();   // F-01 rule 23: keep this instance's stream watch bound to its session
      if (!state.rateLine || !TURN_STATS) { bridgeDetach(bridge.handle); updateLive(); return; }
      var sid = instSid || pickedSid || "";
      if (!sid) { bridgeDetach(bridge.handle); updateLive(); return; }
      /* v174：辅助对话实例必须有可信 scope（桥属性在位且校验通过）才绑 store——registry
       * 按 (remote, workspace) 精确匹配，匹配不到就保持 DB 降级；无 scope 时不猜归属。 */
      var sideScope = null;
      if (String(pid).indexOf("selection-side-chat:") === 0) {
        /* pickedSid 在首轮 render 前可能滞后（bootstrap 窗口），回退 instSid 与 heavy 同语义 */
        sideScope = readPaneScope(wantedEl, pickedSid || instSid, pid);
        if (!sideScope || sideScope.identity !== "" || sideScope.remoteSessionId !== "") {
          bridgeDetach(bridge.handle); updateLive(); return;
        }
      }
      var sideKey = sideScope ? JSON.stringify([sideScope.sid, sideScope.identity, sideScope.workspacePath, sideScope.remoteSessionId]) : null;
      if (bridge.handle) {
        if (bridge.handle.sid === sid && bridge.handle.sideKey === sideKey) {
          /* issue #309：健康检查读 handle 上的快照记录（handleSnapshot：≤2s 回源一次兼作探活），
           * 100ms 心跳不再每拍 getState()。 */
          var snap = handleSnapshot(bridge.handle);
          /* 绑定健康：store 可能在工具执行期间（查阅/编辑等）很久不推新快照——
           * 仍按本轮 2s 心跳刷新一次，让「已观察 Xs」能继续走字，而不是整段
           * 工具执行时间里界面像冻住；updateLive 内部按文本/类名是否真变化
           * 做了去重写入，这里多调用一次不会造成多余的 DOM 抖动。 */
          if (snap && snap.sessionId === bridge.handle.sid) { updateLive(); return; }
        }
        bridgeDetach(bridge.handle);   // pane 切会话 / store 关闭或换代：释放后重绑
      }
      var store = zuTryBindStore(sid, sideScope && {
        identity: sideScope.identity, workspacePath: sideScope.workspacePath, remoteSessionId: sideScope.remoteSessionId,
      });
      if (!store) { updateLive(); return; }   // 无桥 / 无匹配 session：降级（DB 路径不变），下轮再探
      var tracker = TURN_STATS.createTracker();
      var initModelKey = paneLiveModelKey(sid);
      var initC2t = typeof zuC2tRead === "function" ? zuC2tRead(initModelKey, sid) : null;
      var handle = { dead: false, sid: sid, sideKey: sideKey, store: store, tracker: tracker, alias: {}, off: null, charsPerToken: initC2t, calibTurnId: "", turnIdSeen: "", turnModelKey: initModelKey, bornAt: Date.now(), snap: null, snapAt: null, pc4SubSeen: null };
      var off = TURN_STATS.subscribeStore(store, tracker, function (st) {
        if (inactive() || handle.dead) return;
        if (typeof zuBridgeEvent === "function") zuBridgeEvent();   // F-01 rule 25: a store notification is bridge activity (heartbeat back to the fast gear)
        if (!sideHandleValid(handle)) { bridgeDetach(handle); updateLive(); return; }
        /* issue #309：st 是 subscribeStore 本次通知已读的 state（桥 v2 每读一次 = 一份整窗深拷贝），
         * 直接用，不再 getState()；同时记到 handle 上供 100ms 心跳消费（handleSnapshot）。 */
        var snap = st && st.snapshot;
        if (!snap || snap.sessionId !== sid) { bridgeDetach(handle); updateLive(); return; }   // 换代/关闭：下轮 tick 重绑
        handle.snap = snap;
        handle.snapAt = Date.now();
        var rows = snap.rows && snap.rows.window;
        if (Array.isArray(rows)) {
          for (var i = 0; i < rows.length; i++) {
            var r = rows[i];
            if (r && typeof r.turnId === "string") handle.alias[r.turnId] = r.productTurnId || r.turnId;
          }
        }
        bridge.turnId = zuActiveTurnId(snap);
        /* 建议下一条提示词：把本次通知已读的 state 交给生命周期适配（零额外 getState、
         * 零额外整窗深拷贝）；触发判定只看宿主权威 control.phase，与速度统计解耦。 */
        if (typeof zuSuggestObserve === "function" && typeof api !== "undefined" && api) {
          try { zuSuggestObserve(api, st, true); } catch (eSug) { }
        }
        try { pc4SubmittedScan(handle, rows); } catch (ePc4s) { }   // PC4 提交行就地分类（consent 门；runtime 缺席零开销）
        if (typeof zuBridgeTurnDone === "function") zuBridgeTurnDone();   // F-01 rule 23: active turn just completed -> request one bounded rescan
        /* 同上：宿主 store 通知分发内的回调不留异常出口 */
        try { updateLive(); } catch (e) { FATAL.bridgeLiveErr = String((e && e.stack) || e); }
      });
      if (!off) {   // store 接口不合约定：退回降级
        try { store.off(); } catch (e) { }
        tracker.dispose();
        updateLive();
        return;
      }
      /* 首次同步回调可能已解绑；此时 off 尚未保存，必须释放悬挂订阅。 */
      if (handle.dead) { try { off(); } catch (e) { } updateLive(); return; }
      handle.off = off;
      bridge.handle = handle;
      bridge.rebinds = (bridge.rebinds || 0) + 1;   // 诊断：本 pane 实例绑定/重绑次数
      if (typeof ZUsageEventReducerWire !== "undefined" && ZUsageEventReducerWire) {
        ZUsageEventReducerWire.ensure(store);   // S05：每 store 一条事件 wire（幂等），opt-out 消费见 liveRateFor
      }
      if (typeof ZUsagePerfProjectionWire !== "undefined" && ZUsagePerfProjectionWire) ZUsagePerfProjectionWire.bind(store);   // P2：性能实时投影（按需挂载，无消费者零订阅）
      updateLive();   // subscribeStore 首次同步回调已 ingest 初始快照，这里补挂实时段
    }
    if (typeof zuRcMarked === "function") bridgeTick = zuRcMarked("bridgeTick", bridgeTick);   // v500：资源中心任务插桩（墙钟耗时，非 CPU；观测关闭时原样返回）
    function updateLive() {
      if (typeof cancelSubLiveUpdate === "function") cancelSubLiveUpdate();   // 主会话及其它同步更新消费待执行的子代理展示刷新
      /* v73：合并「生成速度」chip 后，桥数据持续存在（生成中→完成，同一套
       * ico+'<span class="zu-live CLS">'+TEXT 结构）时只原地改 textContent/className，
       * 不重建条面（v33 原则）；桥「有/无」切换才会改变 chip 结构（图标出现/消失、
       * 退回 DB 的两段式拼接），需要整条重渲染。 */
      var h = bridge.handle;
      if (h && !sideHandleValid(h)) { bridgeDetach(h); h = null; }
      var stats = (state.rateLine && h && !h.dead && bridge.turnId) ? h.tracker.get(bridge.turnId) : null;
      /* v87：绑定成功但 turnHeader 还没到——桥活着就别让 chip 空着，按绑定时长合成
       * "思考中"，turnHeader 到位后自然切换为真实统计。v116 条件按宿主源码收紧：
       * control.phase==="running"（verifier/长轮 header 滑出，轮真的在跑）。宿主 wire/hydrate
       * 快照的 rows.window 截为全序尾 60 行（PROTOCOL_V4_LIMITS.snapshotTailWindowRows；渲染端
       * reducer 之后增量只增不截，窗口可达数千行，见 specs/perf-lag-reduction.md），
       * 末轮行数超窗口的闲置会话整窗没有 turnHeader——旧条件「行非空」会让这类会话
       * 永久合成"思考中"（用户停了任务还亮着、切走切回每次重绑重新计时）。
       * v381：撤掉 v116 的「draft 且窗口为空」析取项。宿主源码复核（3.18.x product-projection.ts
       * onTurnStarted）：userInput/turnHeader 行与 phase:"running" 在同一 reducer 批次原子生效，
       * draft 窗口为空 ⇔ 该会话从未有过任何输入（辅助对话新建后未发消息时宿主已建好 store，
       * pane 一开就绑上 → v87/v116 的「新会话空窗」合成让它永久假「思考中」并按绑定时长
       * 走字——用户实报：什么都没干的辅助对话一直显示思考中 4 分 30 秒）。发送动作后到
       * TurnStarted 事件到达的亚秒级窗口不显示思考中（速度格退回 DB 静态数字），可接受。
       * control 缺失或 phase 未知的旧形状一律不合成（字段缺失是常态不是错误）。 */
      if (!stats && h && !h.dead && bridge.handle && h.store) {
        try {
          var snap0 = handleSnapshot(h);   // issue #309：读快照记录，不在 100ms 心跳里 getState()
          if (snap0 && snap0.sessionId === h.sid) {
            var ph0 = snap0.control && snap0.control.phase;
            if (ph0 === "running") {
              /* v800（GitCode #1）：带上本轮起点。长轮切走再切回后重绑，hydrate 尾窗里没有 turnHeader，
               * 拿不到 tracker.get() 的 startedAt；此前合成对象不带它，轮播「工作中 X 秒」与速度格「思考」
               * 只能从重绑时刻起算（用户实报：实际数分钟显示 14 秒）。起点取 control.activeWorks
               * （zuRunningTurnStartedAt），拿不到时为 null——下游按无起点处理，行为同前。 */
              stats = { complete: false, characterRate: null, runningTool: null,
                        phase: "thinking", observedMs: Math.max(0, Date.now() - (h.bornAt || Date.now())),
                        startedAt: typeof zuRunningTurnStartedAt === "function" ? zuRunningTurnStartedAt(snap0.control) : null,
                        observedLive: true, totalCharacters: 0 };
              bridge.turnId = bridge.turnId || "";
            }
          }
        } catch (e) { }
      }
      if (h && stats && !stats.complete && bridge.turnId) {
        if (h.turnIdSeen !== bridge.turnId) {
          var liveMk = typeof paneLiveModelKey === "function" ? paneLiveModelKey(h.sid) : "";
          h.turnIdSeen = bridge.turnId;
          h.turnModelKey = liveMk;   // 新轮无条件重设，防止无模型身份时把新轮写坏上一轮模型槽
          if (typeof zuC2tRead === "function") {
            /* 新轮直接从模块级 LRU 重读：同模型在其它 pane 完成校准后，本 pane 下一轮立即可见 */
            h.charsPerToken = zuC2tRead(liveMk, h.sid);
          }
        } else if (!h.turnModelKey && typeof paneLiveModelKey === "function") {
          var lateMk = paneLiveModelKey(h.sid);
          if (lateMk) {
            h.turnModelKey = lateMk;
            if (typeof zuC2tRead === "function") h.charsPerToken = zuC2tRead(lateMk, h.sid);
          }
        }
      }
      if (h && stats && stats.complete) {
        /* 仅当本轮未完成期确实由本 pane 记录了权威模型键（turnIdSeen === bridge.turnId）时才写入模型槽，
         * 防止运行中开关 rateLine 等路径把上一轮模型键错写到本轮（Reviewer 2 MAJOR 收口）。 */
        var authMk = (bridge.turnId && h.turnIdSeen === bridge.turnId) ? (h.turnModelKey || "") : "";
        var nextC2t = typeof zuC2tCalibrate === "function"
          ? zuC2tCalibrate(stats, h.charsPerToken, authMk, h.sid, h.calibTurnId, bridge.turnId, Date.now())
          : null;
        if (nextC2t != null) {
          h.charsPerToken = nextC2t;   // v540：8 项防污染门控 + 有界 EMA 校准，写入模块级 LRU
          h.calibTurnId = bridge.turnId || "";
        }
      }
      subBindingSync = true;
      try { subRateTick(subRunningList(stats)); }   // 运行中子代理逐个绑/解速率桥（v333：∪ backgroundWorks 补给，窗口滚出不丢）
      finally { subBindingSync = false; }
      stats = synthesizeBackgroundStats(stats);   // v336：主会话无实时轮而后台槽位在跑——合成子代理运行态（速度格不再静态）
      try { pc4BridgeFeed(stats); } catch (ePc4f) { }   // PC4 相位快照喂拍（本 pane 为泵确认的当前会话才上报）
      if (typeof zuThemePaneBusy !== "undefined") {
        /* 没有实时统计可看时按宿主 control 判在途（zuThemeControlBusy）。2026-12-19 之前这里拿 "idle" 比较，而宿主没有这个阶段：
         * 已结束的会话只要没有可看的统计（重启后、切会话后、末轮 turnHeader 滑出尾窗）就一直算忙，雪景粒子 ÷3、不出自动雪橇。
         * 草稿会话（宿主把还没发过第一条输入的会话标成 data-session-id="draft"，没有可绑定的 store）同理：按宿主的 draft 阶段算闲。 */
        /* SnowFX 4.1 · 审查 B P1-1：control 快照原先只在「没有可看的统计」分支里读（snap0），而完成轮的统计在尾窗内恒非空，
         * 于是 themeControl 恒 null、running→completedSuccess 边沿从不评估——默认配置下 success／submitPulse 基本发不出。
         * 这里补一条 ≤4Hz 的 control 读（同一 handleSnapshot 快照记录，不 getState），只在有统计可看时才读。 */
        var snapTheme = snap0 || null;
        if (!snapTheme && h && !h.dead && bridge.handle && h.store) {
          var ctlNow = Date.now();
          if (!(h.__zuThemeCtlAt >= 0) || ctlNow - h.__zuThemeCtlAt >= 250) {
            h.__zuThemeCtlAt = ctlNow;
            try { var snapC = handleSnapshot(h); if (snapC && snapC.sessionId === h.sid) snapTheme = snapC; } catch (eC) { }
          } else if (h.__zuThemeCtl) snapTheme = h.__zuThemeCtl;
          if (snapTheme) h.__zuThemeCtl = snapTheme;
        }
        var themeControl = snapTheme && h && snapTheme.sessionId === h.sid ? snapTheme.control : null;
        if (!themeControl && !h && (instSid || pickedSid) === "draft") themeControl = { phase: "draft" };
        var nextThemeBusy = stats ? !stats.complete && stats.state !== "failed" && stats.phase !== "error" : zuThemeControlBusy(themeControl);
        if (zuThemePaneBusy !== nextThemeBusy) {
          zuThemePaneBusy = nextThemeBusy;
          if (typeof zuThemeSession !== "undefined" && zuThemeSession) {
            try { zuThemeSession.workChanged(); } catch (themeError) { }
          }
        }
        /* SnowFX 4.1：离散场景事件（桥 type "event"，工作包裁决）。成功＝control 的 running→completedSuccess
         * 逐 pane 真边沿（30s 冷却在会话侧）；错误＝stats.state==="failed" 上升沿（10s 冷却）；提交脉冲＝
         * draft→running 边沿。逐 pane 状态记在本 pane 桥接句柄上，换代即弃。输入脉冲与限流横幅两类没有
         * 不新增宿主 DOM 扫描的观测点（裁决禁止），本轮只进协议、Core 不产源（05-theme-session 注释同）。 */
        if (typeof zuThemeSession !== "undefined" && zuThemeSession && typeof zuThemeSession.themeEvent === "function") {
          var tPhase = themeControl && typeof themeControl.phase === "string" ? themeControl.phase : "";
          if (h && tPhase && h.__zuThemePhase !== tPhase) {
            var tPrev = h.__zuThemePhase || "";
            h.__zuThemePhase = tPhase;
            if (tPrev === "running" && tPhase === "completedSuccess") { try { zuThemeSession.themeEvent("success"); } catch (eT1) { } }
            if (tPrev === "draft" && tPhase === "running") { try { zuThemeSession.themeEvent("submitPulse"); } catch (eT2) { } }
          }
          /* 审查 B P1-2：失败上升沿只认「本次订阅亲历过未完成→完成」的轮（observedLive）。刚绑定／切会话重绑时
           * tracker 从快照一步到位重建出的历史失败轮不算——初始化快照不重播事件。 */
          var tFail = !!(stats && stats.state === "failed");
          if (h && tFail !== (h.__zuThemeFail === true)) {
            var tFailLive = tFail && stats.observedLive === true;
            h.__zuThemeFail = tFail;
            if (tFailLive) { try { zuThemeSession.themeEvent("error"); } catch (eT3) { } }
          }
        }
      }
      renderSubAgentRows();   // v176：Agent 行内速率 chip 对账（槽位估算/快照真实值两态）
      /* RaxBox S05：zusage3.evSpeed 非显式 false 时（v754 起缺省开，opt-out），生成中
       * 字符速率改读事件归约器（同源 store 流→最小事件→reducer→真实 chip 状态）；归约器
       * 无此轮实时速率（已关闭/未流式/终态）时 evRate 为 null，stats 逐字节走 legacy
       * tracker 直读路径——legacy 语义零改动，消费切换只发生在未关闭用户的真实格面上。 */
      if (stats && !stats.complete && typeof ZUsageEventReducerWire !== "undefined" && ZUsageEventReducerWire) {
        var evRate = ZUsageEventReducerWire.liveRateFor(bridge.turnId);
        if (evRate != null) {
          stats = Object.assign({}, stats, { characterRate: evRate });
        }
      }
      /* SnowFX 4.1：ai 快照喂拍（每拍合并进会话侧的 4Hz 节流）。速度用事件归约器的本轮实时速率（evRate，
       * 上面刚取过，直接复用；只在轮未完成时有效）；相位提示按 tracker 相位（tool＞速率＞writing＞thinking）；
       * 上下文/额度只喂归一前百分比（会话侧再归一为枚举）：上下文沿用本 pane 的 ctxBandOf 口径（lastBand.pct，
       * DB 最近完成请求口径——updateLive 切片无 document，原 aria-label 读数不可达且禁新增宿主 DOM 扫描），
       * 额度取「明确选中来源」各窗口已用百分比的最大值（多来源只按现有选中语义，不自行平均）。 */
      if (typeof zuThemeSession !== "undefined" && zuThemeSession && typeof zuThemeSession.aiUpdate === "function") {
        try {
          var aiLive = stats && !stats.complete && stats.state !== "failed" && stats.phase !== "error";
          var aiHint = null;
          if (aiLive) {
            if (stats.runningTool || stats.phase === "tool") aiHint = "tool";
            else if (typeof evRate === "number" && isFinite(evRate) && evRate > 0) aiHint = "generating";
            else if (stats.phase === "writing") aiHint = "generating";
            else if (stats.phase === "thinking") aiHint = "thinking";
          }
          var aiQuotaPct = null;
          if (lastQuota && lastQuota.windows && typeof lastQuota.windows === "object") {
            for (var qk in lastQuota.windows) {
              if (!Object.prototype.hasOwnProperty.call(lastQuota.windows, qk)) continue;
              var qw = lastQuota.windows[qk];
              if (qw && typeof qw.percent === "number" && isFinite(qw.percent) && qw.percent >= 0) aiQuotaPct = aiQuotaPct === null ? qw.percent : Math.max(aiQuotaPct, qw.percent);
            }
          }
          zuThemeSession.aiUpdate({
            tps: aiLive && typeof evRate === "number" && isFinite(evRate) ? evRate : null,
            phase: aiHint,
            contextPct: lastBand && isFinite(lastBand.pct) ? lastBand.pct : null,
            quotaPct: aiQuotaPct,
          });
        } catch (eT0) { }
      }
      var wasLive = liveKindCur === "live";
      /* rview=真实视图（tooltip、失鲜标记只读它）；view=展示视图（展示协调器按防抖/节流给出的
       * 快照，只供格面） */
      var rview = stats ? zuBarSpeedView(stats, h && h.charsPerToken, subRate.sum,
        /* 本 pane 会话行（render 缓存），不取 payload 顶层 session——那是全局最近活跃
         * 会话，多窗/分栏下会把别的会话的会话均串进本格（v181 补修）。 */
        (lastView && lastView.session && typeof lastView.session.avg_tps === "number" &&
         isFinite(lastView.session.avg_tps) && lastView.session.avg_tps > 0) ? lastView.session.avg_tps : 0) : null;
      if (typeof zuMascotNotify === "function" && typeof wantedEl !== "undefined" && wantedEl) {
        try {
          /* v554：第三参带会话与轮身份——第三方宠物的成功庆祝按 sid+turnId 去重，
           * 缺 turnId 不庆祝；旧实现不读第三参，行为不变 */
          zuMascotNotify(wantedEl, zuMascotTaskPose(stats), { sid: h ? h.sid : "", turnId: bridge.turnId || "",
            rawPhase: typeof zuMascotRawPhaseOf === "function" ? zuMascotRawPhaseOf(stats) : "" });
        } catch (e) { }
      }
      /* Pet 3.0 额度情绪：只消费本实例闭包刚解析好的额度快照与 chip 主显源
       * （quotaSourceId / effectiveQuotaProvider），零新增轮询、零新增请求；未 start（分片缺席/移动端）或旧构建
       * 时 onFrame 自吞，不改变帧分发与各实例渲染。只挂这一处（00 分片分发处不重复挂，避免同帧双发事件）。 */
      if (typeof zuPetQuota !== "undefined" && zuPetQuota && typeof zuPetQuota.onFrame === "function") {
        try {
          zuPetQuota.onFrame(lastQuotaAll, { sourceId: quotaSourceId, provider: effectiveQuotaProvider() });
        } catch (eQ) { }
      }
      /* Pet 3.0 等待确认上报：同一 sid:turnId 只在出现/解除沿上报一次；
       * 缺 sid/turnId 不上报（无身份不建键）。主进程再过焦点门与类别开关，渲染端 fire-and-forget。 */
      if (typeof zuPetNotify !== "undefined" && zuPetNotify && typeof zuPetNotify.report === "function") {
        try {
          var qRaw = typeof zuMascotRawPhaseOf === "function" ? zuMascotRawPhaseOf(stats) : "";
          var qWaitKey = (qRaw === "pendingApproval" && h && h.sid && bridge.turnId) ? (h.sid + ":" + bridge.turnId) : "";
          if (qWaitKey !== updateLive.__zuPetWaitKey) {
            var prevWaitKey = updateLive.__zuPetWaitKey;
            updateLive.__zuPetWaitKey = qWaitKey;
            if (qWaitKey) zuPetNotify.report(h.sid, bridge.turnId, "open");
            else if (prevWaitKey) { var pp = prevWaitKey.split(":"); zuPetNotify.report(pp[0], pp.slice(1).join(":"), "resolved"); }
          }
        } catch (eR) { }
      }
      /* v800（GitCode #1）：按会话记下本轮的权威起点（turnHeader 或 control.activeWorks），本轮结束即清——
       * 长轮的 header 出窗后，结束时 stats 为 null 而不是完成态，所以「拿不到运行态 stats」同样算结束。
       * 切走再切回后、下一拍心跳重绑前 rotatorStats 交出它，轮播「工作中 X 秒」不从 0 重计。 */
      if (h) {
        if (stats && !stats.complete) {
          if (stats.startedAt) (bridge.turnStarts || (bridge.turnStarts = {}))[h.sid] = stats.startedAt;
        } else if (bridge.turnStarts) {
          delete bridge.turnStarts[h.sid];
        }
      }
      liveStatsCur = stats;
      if (typeof zuHudPrewarmTick === "function") { try { zuHudPrewarmTick(); } catch (ePw) { } }   // V4.5 验收反馈：会话就绪即预热请求级明细（第一次悬停不等常驻冷启动）
      if (typeof zuSuggestTick === "function" && typeof api !== "undefined" && api) {
        /* 心跳只维护建议模块的绑定与清理（速度统计关闭时由建议模块自绑 store），不参与触发判定 */
        try { zuSuggestTick(api); } catch (e) { }
      }
      if (state.theme === "compact") {
        if (!rview && typeof zuSpDispPick === "function") zuSpDispPick(null, Date.now());   // 无实时视图即清展示缓存（精简 chip 的实时态在 tpsChipView 内裁决）
        syncTpsChip();   // v146：精简模式速率走工具行 chip（10Hz 心跳原地跟随，条面不重建）
        if (typeof hudSt !== "undefined" && hudSt && typeof syncTpsChipHud === "function") syncTpsChipHud();   // 性能 HUD：精简 chip 的浮层开着时就地刷新
        if (typeof syncSysmonChip === "function") syncSysmonChip();   // v356：系统状态 chip 同链（短路 return 到不了公共尾部）
        if (typeof sysmonWantRecalc === "function") sysmonWantRecalc();   // v356：chip 挂载即订阅采样
        return;
      }
      var view = typeof zuSpDispPick === "function" ? zuSpDispPick(rview, Date.now()) : rview;
      // 用 view（而非 stats）判定快速路径：stats 非空但 view 为 null（历史存量，见
      // zuBarSpeedView）时结构要切回降级拼法，必须走下面的整条重渲染，不能原地改字。
      var phase = view && view.phase ? view.phase : "";
      if (view && wasLive) {
        liveTextCur = view.text;
        if (!liveEl) { render(state.data || { session: {}, last_turn: {}, today: {}, context_window: 0 }); return; }
        var liveCell = liveEl.closest ? liveEl.closest(".it") : null;
        /* v683：并行子代理个数进签名；v713：图标类型进签名（zuSpeedPhaseSig/zuSpeedIconKind，07 分片；
         * typeof 守卫与 zuSpDispPick 同款——VM 夹具可只桩 zuSpeedFaceHtml、不带 07 渲染助手）——
         * 同相位下个数 2→3/3→2 与普通工具↔单子代理↔多子代理等图标切换都整格重写 */
        var phaseSig = typeof zuSpeedPhaseSig === "function" ? zuSpeedPhaseSig(view) : phase;
        if (phaseSig !== livePhaseCur) {
          /* 相位切换（思考↔工具↔正文↔完成；v683 起同相位的并行子代理个数变化、v713 起运行状态
           * 图标类型变化也算）：只重写本格（图标 + 面同拍换），格元素、焦点、tooltip 锚点与折叠属性
           * 原地保留——此前每次相位切换都整条 render（重建 .zu-main、重启呼吸灯/红点动画并触发窄宽
           * 探针重测）。找不到格元素（VM 字符串回放夹具）时回退整条渲染。 */
          if (!liveCell) { render(state.data || { session: {}, last_turn: {}, today: {}, context_window: 0 }); return; }
          /* v757：整格重写改走树同步——svg 外壳、zu-live、标签 / 数值 / 单位 span 对得上的都原地改属性与文字，
           * 只有图标形状真的变了（脑↔扳手↔机器人↔层叠）才增删 path / g；此前每次切换都 innerHTML 拆掉重插
           * 整格（每轮若干次，每次都让宿主主区域重算样式，见 01 分片）。切片沙箱无 01 分片时退回整写。 */
          var cellHtml = zuSpeedIconHtml(view) +
            '<span class="zu-live ' + view.cls + (view.word ? " zu-shimmer" : "") + (view.kind === "estimate" ? " zu-est" : "") + '">' + zuSpeedFaceHtml(view) + "</span>";
          if (typeof zuHtmlSync === "function") zuHtmlSync(liveCell, cellHtml);
          else liveCell.innerHTML = cellHtml;
          liveEl = liveCell.querySelector(".zu-live");
          livePhaseCur = phaseSig;
          liveEl.__zuSpLabel = null;
        } else {
        /* v326 机制延续：原地更新写「数值 + dim 单位」零空格 item 结构（textContent 会把结构
         * 转义成纯文本）。内容未变不写。
         * v728：写入改走 zuHtmlSync——数值/单位/标签变了也只改文字节点，不换节点（每拍 innerHTML 重建
         * 会让宿主主区域整棵子树重算样式，见 01 分片）；结构不同（单位出现/消失）由它自己回退整写。
         * 切片沙箱无 01 分片时退回原来的直接比较整写。 */
        var faceHtml = zuSpeedFaceHtml(view);
        var faceWrote;
        if (typeof zuHtmlSync === "function") faceWrote = zuHtmlSync(liveEl, faceHtml);
        else { faceWrote = liveEl.innerHTML !== faceHtml; if (faceWrote) liveEl.innerHTML = faceHtml; }
        if (faceWrote) {
          var prevLabel = liveEl.__zuSpLabel;
          if (liveEl.querySelector) {
            var labEl = liveEl.querySelector(".zu-sp-label");
            var labelNow = labEl ? labEl.textContent : "";
            /* 纯内容切换的短透明度过渡：只在标签文字变化时播（数值走字不播），Element.animate 缺位静默跳过 */
            if (labEl && prevLabel != null && labelNow !== prevLabel && typeof labEl.animate === "function")
              labEl.animate([{ opacity: 0.45 }, { opacity: 1 }], 120);
            liveEl.__zuSpLabel = labelNow;
          }
        }
        }
        liveIconCur = typeof zuSpeedIconKind === "function" ? zuSpeedIconKind(view)   // v713：与实际渲染图标同源（值域 think/wrench/bot/bots/layers/code/bolt）
          : phase === "thinking" ? "think" : phase === "tool" ? "wrench" : "bolt";
        zuSpeedCellSync(liveCell, view.text, rview && rview.text);
        var cls = "zu-live " + view.cls + (view.word ? " zu-shimmer" : "") + (view.kind === "estimate" ? " zu-est" : "");
        if (liveEl.className !== cls) liveEl.className = cls;
        /* v97：子代理速率是渲染端实时状态（不在泵快照里），tooltip 里的逐子代理
         * 行随原地改字一起刷新——内容签名没变时 drawTip 幂等只调位置，不闪烁。
         * 性能治理：未悬停本格时不再每拍白建整张 V2 速度卡
         * （心跳 10Hz + store 通知，6000 轮历史时 ~5ms/次）——只记最新 view 并标失鲜，
         * drawTip 打开瞬间经 liveTipRefresh 补建，兜底每 1s 保鲜一次；悬停本格仍每拍构建。
         * tooltip 一律读真实视图 rview（不受格面防抖/节流影响）。 */
        var hoverLive = !!liveCell && typeof tipFor !== "undefined" && tipFor === liveCell;
        var tipAge = Date.now() - liveTipBuiltAt;
        if (liveCell && !hoverLive && tipAge >= 0 && tipAge < 1000) {
          liveCell.__zuTipView = rview;
          liveCell.__zuTipStale = true;
          return;
        }
        liveTipBuiltAt = Date.now();
        var tip1 = buildLiveTip(rview);
        if (liveCell) liveCell.__zuTipStale = false;
        if (liveCell && liveCell.__tip !== tip1) {
          /* v224 修复：__tip 宿主与 drawTip 读取都在 .it 格元素上（render 挂 tips[i]、
           * drawTip 读 tipFor.__tip）——v218 只改了 tipFor 判定，新串仍写到格内
           * .zu-live span：条件每 tick 命中、重画的却始终是整条渲染时挂在格上的旧串，
           * 悬停中「当前读数」冻结在最后一次整条渲染的值（实测 chip 已跳动、tooltip
           * 还停在「思考中…2秒」）。改写回格元素：悬停中每 tick 跟手，未悬停也新鲜。
           * v232：键盘焦点在柱状图柱上时只保鲜 __tip 不重画（innerHTML 换掉聚焦柱会
           * 丢焦点），焦点移出后下一 tick 恢复跟手；ownerDocument 取 activeElement，
           * 不引用全局 document（updateLive 切片沙箱无 document）。 */
          liveCell.__tip = tip1;
          var aeDoc = liveCell.ownerDocument;
          var ae = aeDoc ? aeDoc.activeElement : null;
          /* v254：V2 双 Tab / 维度下拉 / 柱 hover 交互后短冻结 600ms——updateLive 每
           * 100ms 重编整卡会打断下拉展开、Tab 点击与柱间平滑切换（焦点不在 tip 内时
           * 现有守卫不覆盖）。冻结期只保鲜 __tip 不重画，退出后下一 tick 自然跟手。
           * v263：悬停保活（mouseInBar）同样冻结——生成中估算/思考计时走字让 tipSig
           * 每 tick 变化、innerHTML 整卡重建，不仅打断交互（Tab 已提前到 pointerdown
           * 兜底），悬停中整卡每秒重绘也闪烁。指针停在 tooltip 上时数字冻结在进入
           * 时刻，离开后下一 tick 恢复跟手。 */
          var v2Freeze = (typeof speedInteractAt !== "undefined" && speedInteractAt &&
            Date.now() - speedInteractAt < 600) ||
            (typeof mouseInBar !== "undefined" && mouseInBar);
          /* 性能 HUD（RaxBox Performance 2.0）：内容是 HUD 时不整片重建，只就地改数值与折线——指针停在
           * 条面或浮层上、焦点落在 HUD 按钮上时数字照常跟随（2Hz 由采样步长与 zuHudSync 的文本比较兜住），
           * 不受上面的悬停冻结约束。签名照常前移，下一次 drawTip 幂等只调位置。 */
          var hudTip1 = tip1.charCodeAt(0) === 1 && tip1.indexOf("zu-perf-hud") > 0;
          /* v291：热力图格子（.zu-hm-cell）同样 tabindex 可聚焦，键盘焦点落在格内时
           * 与柱体同守卫——innerHTML 重建会销毁聚焦格（焦点跌落 body、Tab 序断裂） */
          if (hudTip1) {
            if (tipFor === liveCell && tip.style.display === "block" && typeof hudSt !== "undefined" && hudSt && hudSt.model && typeof zuHudSync === "function") {
              tipSig = tip1;
              zuHudSync(tip, hudSt.model, hudSt);
              positionTip(liveCell, false);   // 不保顶边：底边钉在速度格上方 8px，高度变化往上长，不盖住速度格
            }
          } else if (tipFor === liveCell && !v2Freeze && !(ae && ae.closest && ae.closest(".zu-sc-col,.zu-hm-cell"))) drawTip(liveCell, true);
        }
        return;
      }
      liveTextCur = view ? view.text : "";
      /* 性能治理：非 live（view 为 null，历史/空闲会话）且数据帧引用
       * 未变时，100ms 心跳不重复整条 render——html() 急切构建全部 tooltip 串 + 五个 enhance* 全文档查询，
       * 单次约 8~20ms，v90「空转无性能顾虑」的前提（只比较不写 DOM）并不成立。数据帧变化、live↔非 live
       * 切换、设置/主题变化（直调 render）仍即时；500ms 兜底与 heavy(600ms) 同量级。 */
      var idleAge = Date.now() - idleRenderAt;
      if (!view && !wasLive && idleRenderData === state.data && idleAge >= 0 && idleAge < 500) return;
      idleRenderData = state.data;
      idleRenderAt = Date.now();
      render(state.data || { session: {}, last_turn: {}, today: {}, context_window: 0 });
    }
    if (typeof zuRcMarked === "function") updateLive = zuRcMarked("updateLive", updateLive);   // v500：资源中心任务插桩（墙钟耗时，非 CPU；观测关闭时原样返回）
    /* ---------- 展示协调器：真实视图 → 展示视图 ----------
     * 无定时器：每次 updateLive / html() 到达时按时间戳裁决，实例闭包状态随实例销毁，按
     * 「会话 sid + 轮 id」隔离。硬边界立即上屏（身份变化、数据源切换、最终态 avg/real 进出）；
     * 运行态之间的切换需候选连续保持 debounce 毫秒，且 thinking/estimate 这类非关键中间态至少
     * 展示 minShow 毫秒——工具类状态不被挽留（工具结束不会 lingering「执行中」超过一个防抖窗）。
     * 颜色稳定：灰（工具/思考/无速率子代理）↔ 档位色互换后至少 color 毫秒不再变色，同色切换不受
     * 约束，硬边界优先。同态下估算/子代理数值与档位色取同一真实快照、≥num 毫秒换一次（num ≥ color，
     * 档位色随数值换时天然满足稳定期）；子代理数量变化即时。计时节流：同态内耗时文本每 time 毫秒
     * 才换一次（首拍即取当前真实耗时；无值→有值立即）——只管同一状态内的文本刷新，状态进出
     * （工具结束、报错、桥断开）不受它约束，且耗时始终取真实时间戳差不重新起算。
     * 态键含同态内的「面」身份（工具名/工具组类别/技能名）：同类工具直接换手也要过防抖。
     * 只影响格面：tooltip、统计与历史一律读真实视图。阈值在 02 分片 ZU_SPEED_DISP_MS。 */
    var spdDisp = null;
    function zuSpDispPick(view, now) {
      if (!view) { spdDisp = null; return null; }
      var T = typeof ZU_SPEED_DISP_MS !== "undefined" ? ZU_SPEED_DISP_MS : { debounce: 0, minShow: 0, num: 0 };
      var bh = typeof bridge !== "undefined" && bridge ? bridge : null;
      var ident = String((bh && bh.handle && bh.handle.sid) || "") + "|" + String((bh && bh.turnId) || "");
      var key = view.kind + "|" + (view.phase || "") + "|" + String(view.toolName || view.groupKind || view.nameText || "");
      var d = spdDisp, shown = d && d.view;
      var final = view.kind === "avg" || view.kind === "real";
      var timed = view.kind === "tool" || view.kind === "toolgroup" || view.kind === "skill" || view.kind === "thinking" ||
        view.kind === "approval" || view.kind === "question";   // v919：等待审批/等待回答也是计时面，同态内计时按 time 节流
      if (shown && key === d.key && ident === d.ident && !final) {
        var throttled = view.kind === "estimate" || view.kind === "subagent";
        d.candKey = key;   // 真实状态回到已展示态：候选作废（A→B→A 抖动时 B 不得累积防抖时长）
        var numAge = now - d.numAt;
        if (throttled && numAge >= 0 && numAge < T.num && !(shown.kind === "subagent" && shown.activeCount !== view.activeCount)) return shown;
        if (throttled) d.numAt = now;
        var timeAge = now - d.timeAt;
        if (timed && typeof shown.elapsedMs === "number" && timeAge >= 0 && timeAge < T.time) return shown;
        if (timed) d.timeAt = now;
        d.view = view;
        return view;
      }
      if (shown && ident === d.ident && !final && shown.kind !== "avg" && shown.kind !== "real") {
        if (d.candKey !== key || now < d.candAt) { d.candKey = key; d.candAt = now; }
        var colorAge = now - d.colorAt;
        if (shown.cls !== view.cls && colorAge >= 0 && colorAge < T.color) return shown;   // 变色且当前颜色不足 color 毫秒：保持
        var candAge = now - d.candAt, showAge = now - d.at;
        if ((candAge >= 0 && candAge < T.debounce) ||
            ((shown.kind === "thinking" || shown.kind === "estimate") && showAge >= 0 && showAge < T.minShow)) return shown;
      }
      /* colorAt=当前颜色开始显示的时刻：与上一展示同色且未发生时钟回拨则沿用，否则从现在起算 */
      spdDisp = { ident: ident, key: key, view: view, at: now, candKey: key, candAt: now, numAt: now, timeAt: now,
        colorAt: shown && shown.cls === view.cls && now >= d.colorAt ? d.colorAt : now };
      return view;
    }
    var liveTipBuiltAt = -Infinity, idleRenderData = null, idleRenderAt = -Infinity;   // 实例级节流状态（updateLive 切片内声明，VM 夹具同源；初值 -Infinity：首拍恒构建/渲染，不依赖时钟绝对值）
    /* F-01（specs/perf-lag-reduction.md 规则 25，取代规则 18d 的「bridgeTick 不降频」）：桥心跳由固定 100ms
     * setInterval 改为自适应 setTimeout 链。距上一次桥状态变化（store 通知 zuBridgeEvent、快照帧 render 换帧、
     * 绑定变化）不足 ZU_HB_IDLE_MS 时 ZU_HB_FAST_MS 一拍，静止满 ZU_HB_IDLE_MS 退避到 ZU_HB_SLOW_MS；tooltip
     * 打开期间（条面或 tip 内悬停与聚焦）视为活动保持快档（规则 1 的悬停跟手不变）。隐藏暂停（规则 21：
     * document.hidden 的拍不执行也不重武装），切回可见由 50ms 槽（03 分片 zuResumeBridgeTick 经实例入口钩子
     * __zuBridgeWake）立即一拍并回快档；退避中来新事件立即唤醒（ZU_HB_FAST_MS 内执行一拍）。心跳体内的桥读取
     * 仍全部经 handleSnapshot（规则 10 至 12），本段不新增任何 getState 直读。在途定时器归本实例闭包
     * （bridge.timer 存 timeout id，startLiveSpeed 的 stop 经 hbStop 清掉），实例销毁或旧代
     * （inactive）后链终止。静止判定走 perfMs()（单调时钟，不受系统时钟回拨影响）。 */
    var ZU_HB_FAST_MS = 100, ZU_HB_SLOW_MS = 1000, ZU_HB_IDLE_MS = 3000;
    var hbEventAt = perfMs(), hbArmed = 0, hbSlow = false, hbDone = false, hbFrame = null, hbTurnKey = "", hbReg = false, hbStopped = false;
    function hbHidden() { try { return typeof document !== "undefined" && document.hidden === true; } catch (e) { return false; } }
    function hbTipOpen() {
      if (typeof tipFor !== "undefined" && tipFor) return true;
      if (typeof tipHoverPend !== "undefined" && tipHoverPend) return true;
      return typeof zuTipAnyOpen === "function" && zuTipAnyOpen();
    }
    function hbArm(delay) {
      if (hbArmed) clearTimeout(hbArmed);
      hbArmed = setTimeout(hbTick, delay);
      bridge.timer = hbArmed;
      if (hbArmed && typeof hbArmed.unref === "function") hbArmed.unref();
    }
    function hbStop() {
      if (hbArmed) clearTimeout(hbArmed);
      hbArmed = 0;
      bridge.timer = 0;
    }
    function zuHbReg() {   // 50ms 槽的实例入口钩子（03 分片 zuResumeBridgeTick / zuBridgeTouchAll 经它找回实例闭包）：首拍即登记、不论是否隐藏（移动端接收页没有心跳可唤，不登记——否则 render 首行的补登记会让 50ms 槽在手机页面上起链）。api 在 12 分片才赋值，spawn 首拍拿不到——mount 首渲染（render 首行）与每个心跳拍都会补登记；隐藏中启动的代际没有可见拍，缺了这一步恢复后 50ms 槽唤不醒
      if (hbReg || hbStopped || inactive() || (typeof mobileMode !== "undefined" && mobileMode) || typeof api === "undefined" || !api) return;
      hbReg = true; api.__zuBridgeWake = zuBridgeWake; api.__zuBridgeTouch = zuBridgeEvent;
    }
    function hbTick() {
      hbArmed = 0;
      if (hbStopped || inactive()) return;   // 已停用、实例已销毁或旧代：链终止，不重武装
      zuHbReg();   // 先登记、后判隐藏：隐藏中的拍也登记入口钩子
      if (hbHidden()) { bridge.timer = 0; return; }   // 隐藏暂停：本拍不执行、不重武装
      var before = bridge.handle, err = null;
      try { bridgeTick(); } catch (e) { err = e; }   // 与 setInterval 时代同款：异常照常上抛，但链不断（先重武装再抛）
      if (!hbStopped && !inactive()) {
        if (before !== bridge.handle) zuBridgeEvent();   // 绑定变化（绑上、脱离、换代）=桥状态变化
        var active = (perfMs() - hbEventAt) < ZU_HB_IDLE_MS || hbTipOpen();
        hbSlow = !active;
        hbArm(active ? ZU_HB_FAST_MS : ZU_HB_SLOW_MS);
      }
      if (err) throw err;
    }
    function zuBridgeEvent() {   // 桥状态变化：记活动时刻；退避中（在途慢拍）立即改回快档
      if (hbStopped || (typeof mobileMode !== "undefined" && mobileMode)) return;   // 停用后与移动端的帧到达、tooltip 打开均不武装心跳
      hbEventAt = perfMs();
      if (hbHidden()) return;   // 暂停中保持暂停（规则 21：隐藏期任务回调为 0），恢复由 50ms 槽负责
      if (!hbArmed) { if (inactive()) return; hbArm(ZU_HB_FAST_MS); return; }   // 暂停后已可见：事件即唤醒
      if (hbSlow) hbArm(ZU_HB_FAST_MS);
    }
    function zuBridgeWake() {   // 50ms 槽：立即执行一拍并回到快档
      if (hbStopped || inactive()) return;
      hbEventAt = perfMs();
      if (hbHidden()) { hbStop(); return; }
      hbStop();   // 先清在途拍：慢档下隐藏不足一拍即恢复时旧慢拍仍在途，直接 hbTick 会分叉出第二条链（拍数翻倍）；任一时刻至多一个在途心跳定时器
      hbTick();
    }
    function zuBridgeTurnDone() {   // 活跃轮翻到完成态的那次通知即「新轮完成」：观察态没有周期扫描兜底，请求一次有界补扫（规则 23）
      var h = bridge.handle, s = h && h.tracker && h.tracker.get && bridge.turnId ? h.tracker.get(bridge.turnId) : null;
      var done = !!(s && s.complete);
      if (done && !hbDone && typeof zuStreamRescanAll === "function") zuStreamRescanAll();
      hbDone = done;
    }
    function zuFrameArrived(d) {   // 新快照帧：桥状态变化（心跳回快档）；last 换行即新轮完成，请求一次有界补扫
      if (d === hbFrame) return;
      hbFrame = d;
      zuBridgeEvent();
      var l = d && d.last, key = l ? [l.provider_id, l.model, l.started, l.ended].join("|") : "";
      if (!key || key === hbTurnKey) return;
      hbTurnKey = key;
      if (typeof zuStreamRescanAll === "function") zuStreamRescanAll();
    }
    /* F-01 规则 23：本实例的消息流观察项随会话绑定同步（03 分片 zuStreamAttach）。会话、会话根或容器任一
     * 变化才重绑，稳态每拍只剩几次引用与 isConnected 比较。容器=composer 所在的 v4 timeline（ZCode 4.0
     * 实测 composer 以 sticky 悬浮其内，timeline 在 data-session-id 会话根内）；找不到（旧宿主、异形布局）
     * 回落周期扫描。惰性造节点的测试桩过不了 data-testid 复核，天然走回退态。 */
    var streamSid = null, streamRoot = null, streamTl = null, streamProbeAt = -1e9;
    function zuStreamContainer(root) {
      var tl = null;
      try { tl = composer && composer.closest ? composer.closest('[data-testid="v4-timeline"]') : null; } catch (e) { tl = null; }
      if (!tl && root && root.querySelector) { try { tl = root.querySelector('[data-testid="v4-timeline"]'); } catch (e) { tl = null; } }
      if (!tl || tl.isConnected === false || typeof tl.querySelectorAll !== "function") return null;
      try { if (String(tl.getAttribute("data-testid") || "") !== "v4-timeline") return null; } catch (e) { return null; }
      if (root && !root.contains(tl)) return null;
      return tl;
    }
    function zuStreamSyncInst() {
      if (inactive() || typeof zuStreamAttach !== "function") return;
      if (typeof mobileMode !== "undefined" && mobileMode) return;
      if (typeof api === "undefined" || !api) return;
      var root = typeof detRootEl !== "undefined" && detRootEl && detRootEl.isConnected ? detRootEl : null;
      var sid = instSid || pickedSid || "";
      /* found: nothing to do until the session, the root or the container changes; not found (old host, odd
       * layout): re-probe at most once per second instead of on every beat and render */
      if (sid === streamSid && root === streamRoot && ((streamTl && streamTl.isConnected) || perfMs() - streamProbeAt < 1000)) return;
      streamProbeAt = perfMs();
      streamSid = sid; streamRoot = root; streamTl = root ? zuStreamContainer(root) : null;
      zuStreamAttach(api, sid, root, streamTl);
    }
    /* 速度入口：桌面由现有心跳按需绑定
     * store/tracker，手机从普通快照显示中继投影的速度，由平台交付空清理函数。 */
    function startLiveSpeed(pane) {
      if (typeof mobileMode !== "undefined" && mobileMode) {
        var platStop = zuPlat && typeof zuPlat.startLiveSpeed === "function" ? zuPlat.startLiveSpeed(pane) : null;
        return typeof platStop === "function" ? platStop : function () { };
      }
      hbTick();
      return function stop() {
        hbStopped = true;
        hbStop();
        bridgeDetach(bridge.handle);
      };
    }
    /* 首拍随出生同步跑（hbTick→bridgeTick→updateLive→render）：此刻实例体只执行到这里，后续分片才初始化的
     * 实例态（如额度面的短标签表）还是 undefined——有额度数据可画时（无 composer 的 auto 兜底实例＋排序卡
     * 开关多源面实证）首拍一抛就把整个 spawn 打断，留下半初始化实例（观察器/心跳已登记），协调器逐拍重生
     * 成新实例再撞同坑 → 状态条重影、格永不亮。hbTick 在重抛前已把下一拍排好，这里接住即可：丢的只是出生
     * 那一拍的即时渲染，ticker 下一拍会补上。 */
    var stopLiveSpeed = null;
    try { stopLiveSpeed = startLiveSpeed({ sid: instSid || "", pid: pid }); }
    catch (eSpawnLive) { try { FATAL.spawnLiveErr = String((eSpawnLive && eSpawnLive.stack) || eSpawnLive); } catch (eF) { } }


    /* ---------- PC4 Beta 陪伴运行时桥接钩子（定点扩展，CONTRACT_LOCK §5/§7；不动本文件其余逻辑）----------
     * phase 快照 / 活动焦点沿 / 提交行就地分类 / runtime 启动 / 睡眠意图转发 / 名册上报（V1 zuPetBhv
     * 宿主信号入口已随 V1 行为分片整体删除，X14——本桥是 V2 唯一宿主信号入口）。经 ZU_PC4_RUNTIME
     * 门面（缺席/未 start 零开销短路）；只有「泵确认的当前会话」的本 pane 才上报
     * （primarySid 只跟当前会话；辅助对话窗格与 sess_subagent_ 只读分栏不认领）。submitted.meta 经 scanSubmitted
     * 就地分类（注入 ZU_PC4_SEMANTICS）：原文只活在闭包内存，出门面只传 {topicId?,memeId?,messageId}
     * （consent=false 连行文本都不读，永不过 IPC/日志）。 */
    var pc4Seq = 0, pc4LastSid = null, pc4LastPhase = "", pc4SenseAt = 0, pc4HiddenSeen = null, pc4ModalSeen = null;
    var pc4WasActive = false;   /* R1-2 激活沿：runtime 激活瞬间强制重喂一次名册 */
    /* R1-2：grant 身份计数（windowKey=实例键；focus/stage 代际在沿上递增，经 runtime 镜像主进程对账）。 */
    var pc4WinKey = "wk-" + pid;
    var pc4FocusGen = 1, pc4StageGen = 1;
    function pc4PaneReports() {   // 泵确认的焦点会话才喂；返回可上报 sid 或空串
      var sid = instSid || pickedSid || "";
      if (!sid || String(pid).indexOf("selection-side-chat:") === 0 || String(sid).indexOf("sess_subagent_") === 0) return "";
      var want = typeof window !== "undefined" && window ? window.__zusageWantSid : undefined;
      return typeof want === "string" && want !== sid ? "" : sid;
    }
    function pc4BridgeFeed(stats) {   // 相位变化才发快照；同拍带焦点/自家弹窗/挂起沿与兜底喂拍（≥1s 一报）
      if (typeof ZU_PC4_RUNTIME === "undefined" || !ZU_PC4_RUNTIME || typeof ZU_PC4_RUNTIME.onBridgeTaskSnapshot !== "function") return;
      var sid = pc4PaneReports();
      if (!sid) return;
      if (pc4LastSid !== null && pc4LastSid !== sid) ZU_PC4_RUNTIME.onBridgeNavigation();   // 原地切会话：清任务投影
      pc4LastSid = sid; var phase = ZU_PC4_RUNTIME.phaseOfStats(stats);
      if (phase !== pc4LastPhase) {
        pc4LastPhase = phase;
        ZU_PC4_RUNTIME.onBridgeTaskSnapshot({ sid: sid, turnId: bridge.turnId || "", phase: phase, seq: ++pc4Seq, subagentCount: stats && Array.isArray(stats.runningSubagents) ? stats.runningSubagents.length : 0, progressSupported: false });   // 渲染端无可信进展标记：卡住判定由主进程侧补
      }
      var now = Date.now(), hidden = false, focused = true;
      if (now - pc4SenseAt < 1000) return;   // 焦点/弹窗/挂起沿 ≥1s 一报
      pc4SenseAt = now;
      /* 激活沿强制重喂名册：runtime 激活前的 roster 喂入被 ready 门丢弃，而桥侧签名已消费——
       * 不重喂则引擎 roster 恒空、pickActor 恒 null（P8 真机定位：自动表现为哑的根因之一）。 */
      var pc4ActiveNow = false;
      try { pc4ActiveNow = ZU_PC4_RUNTIME.engineSnapshot().active === true; } catch (eAn) { }
      if (pc4ActiveNow && !pc4WasActive) pc4RosterSig = "";
      pc4WasActive = pc4ActiveNow;
      pc4RosterFeed();   // 名册签名比对（变化才发 roster.changed；与焦点沿同拍）
      try { hidden = document.hidden === true; focused = typeof document.hasFocus === "function" ? document.hasFocus() : true; } catch (e) { }
      if (hidden !== pc4HiddenSeen) { var was = pc4HiddenSeen; pc4HiddenSeen = hidden; if (was !== null) ZU_PC4_RUNTIME.onBridgeLifecycle(hidden ? "suspend" : "resume"); }
      if (!hidden) {
        if (typeof ZU_PC4_RUNTIME.setFocusIdentity === "function") ZU_PC4_RUNTIME.setFocusIdentity({ windowKey: pc4WinKey, focusGeneration: pc4FocusGen, stageGeneration: pc4StageGen });
        ZU_PC4_RUNTIME.onBridgeFocus({ focused: focused, visible: !hidden });
      }
      var modal = panel.classList.contains("open") || morePanel.classList.contains("open") || (typeof subPopOpen === "function" && subPopOpen());
      if (modal !== pc4ModalSeen) { ZU_PC4_RUNTIME.onBridgeActivity({ kind: modal ? "modal" : "input" }); pc4ModalSeen = modal; }   // 关自家浮层视同一次活动
      ZU_PC4_RUNTIME.pumpTick();   // 兜底喂拍（表现层总拍缺席时生效；pump 已挂时零操作）
    }
    var pc4RecentLines = [];   /* 应用级「最近实际展示」台词 ID 环（stage 推入并截断 ≤20，契约锁 §1） */
    var pc4RosterSig = "";
    /* 名册上报（PC4 P7 接线）：mascot 演员集 → 引擎 roster.changed。角色集或主伙伴在场性变化才发
     * （引擎 pickActor 依赖 roster；主伙伴不在场不猜——按在场首位兜底，全空照发让引擎静默）。 */
    function pc4RosterFeed() {
      if (typeof ZU_PC4_RUNTIME === "undefined" || !ZU_PC4_RUNTIME || typeof ZU_PC4_RUNTIME.onBridgeRoster !== "function" ||
          typeof ZU_MASCOT_PC4_API === "undefined" || !ZU_MASCOT_PC4_API || typeof ZU_MASCOT_PC4_API.listActors !== "function") return;
      var acts = [];
      try { acts = ZU_MASCOT_PC4_API.listActors() || []; } catch (eLA) { return; }
      var keys = [];
      for (var ai = 0; ai < acts.length; ai++) {
        var ak = acts[ai] && acts[ai].petKey;
        if (ak && keys.indexOf(ak) < 0) keys.push(ak);
      }
      var prim = "";
      try {
        var vR = typeof zuPetClient.pc4View === "function" ? zuPetClient.pc4View() : null;
        prim = vR && vR.roster && typeof vR.roster.primaryPetKey === "string" ? vR.roster.primaryPetKey : "";
      } catch (eV) { }
      if (prim && keys.indexOf(prim) < 0) prim = "";
      /* 未显式设置主伙伴（或主伙伴不在场）时传 null，交由引擎轮询在场清醒伙伴——避免永远锁死 keys[0] 导致第三方宠物沉默 */
      var sig = keys.join(",") + "|" + prim;
      if (sig === pc4RosterSig) return;
      pc4RosterSig = sig;
      pc4StageGen += 1;   // R1-2：舞台代际真值（协调器 roster.stageGeneration>0 才放 grant）
      if (typeof ZU_PC4_RUNTIME.setFocusIdentity === "function") ZU_PC4_RUNTIME.setFocusIdentity({ stageGeneration: pc4StageGen });
      ZU_PC4_RUNTIME.onBridgeRoster({ keys: keys, primaryKey: prim || null, stageGeneration: pc4StageGen });
    }
    function pc4RuntimeBoot() {   /* 进程级单例启动（幂等，已有代在跑不换引擎；停用态由后续实例再 start 恢复） */
      if (typeof ZU_PC4_RUNTIME === "undefined" || !ZU_PC4_RUNTIME || typeof ZU_PC4_RUNTIME.autoStart !== "function" || typeof ZU_PC4_CORE === "undefined" || !ZU_PC4_CORE || typeof zuPetClient === "undefined" || !zuPetClient) return;
      if (ZU_PC4_RUNTIME.engineSnapshot().active) return;   // 已有代在跑不换引擎
      var lang = "zh"; try { lang = state.lang === "en" ? "en" : "zh"; } catch (eL) { }
      try {
        /* 表现层组装（PC4 Beta）：stage 工厂 + mascot API + 唯一语料/选择器/语义注册表；任一缺席则
         * 无表现启动（效果按 dropped 结案，runtime 排期照常——A04'' 语义）。 */
        var pres = null;
        if (typeof ZU_PC4_STAGE !== "undefined" && ZU_PC4_STAGE && typeof ZU_PC4_STAGE.create === "function" &&
            typeof ZU_MASCOT_PC4_API !== "undefined" && ZU_MASCOT_PC4_API &&
            typeof ZU_PC4_DIALOGUE !== "undefined" && ZU_PC4_DIALOGUE &&
            typeof ZU_PC4_CORPUS !== "undefined" && ZU_PC4_CORPUS) {
          pres = ZU_PC4_STAGE.create({
            doc: document,
            mascotApi: ZU_MASCOT_PC4_API,
            dialogue: ZU_PC4_DIALOGUE,
            corpus: ZU_PC4_CORPUS,
            semantics: typeof ZU_PC4_SEMANTICS !== "undefined" ? ZU_PC4_SEMANTICS : undefined,
            rng: Math.random,
            lang: lang,
            personaOf: function (petKey) {
              var v = typeof zuPetClient.pc4View === "function" ? zuPetClient.pc4View() : null;
              var e = v && v.pets ? v.pets[petKey] : null;
              return e && typeof e.personaPreset === "string" ? e.personaPreset : "default";
            },
            recentRing: pc4RecentLines,
            now: function () { return perfMs(); }
          });
        }
        if (typeof ZU_PC4_RUNTIME.setFocusIdentity === "function") ZU_PC4_RUNTIME.setFocusIdentity({ windowKey: pc4WinKey, focusGeneration: pc4FocusGen, stageGeneration: pc4StageGen });
        ZU_PC4_RUNTIME.autoStart({ core: ZU_PC4_CORE, client: zuPetClient, lang: lang,
          now: function () { return perfMs(); }, wall: function () { return Date.now(); },
          presentation: pres || undefined,
          /* 泵装配：mascot 总拍同时驱动引擎 tick 与 presentation.pump（气泡结算/TTL/退场摘除靠它）。 */
          pump: (typeof ZU_MASCOT_PC4_API !== "undefined" && ZU_MASCOT_PC4_API && typeof ZU_MASCOT_PC4_API.setPump === "function")
            ? function (fn) {
              return ZU_MASCOT_PC4_API.setPump(function (nowMs) {
                try { fn(nowMs); } catch (eTick) { }
                if (pres && typeof pres.pump === "function") { try { pres.pump(nowMs); } catch (ePres) { } }
              });
            }
            : undefined,
          cfgProvider: function () { return typeof zuPetClient.pc4View === "function" ? zuPetClient.pc4View() : null; } });
        /* 睡眠意图转发（PC4 P7 接线，X06 替代面收口）：mascot requestSleepIntent 的乐观本地投影之后，
         * 意图经本钩子进 runtime → engine sleep.intent（引擎是权威，后续 setSleepPhase 校正）。
         * V1 setSleep 兜底已删，本登记是菜单/键盘 S/拖拽唤醒的唯一转发路径。 */
        if (typeof ZU_MASCOT_PC4_API !== "undefined" && ZU_MASCOT_PC4_API && typeof ZU_MASCOT_PC4_API.setSleepIntentHook === "function") {
          ZU_MASCOT_PC4_API.setSleepIntentHook(function (petKey, intent, on) {
            if (typeof ZU_PC4_RUNTIME !== "undefined" && ZU_PC4_RUNTIME && typeof ZU_PC4_RUNTIME.onBridgeSleepIntent === "function") {
              ZU_PC4_RUNTIME.onBridgeSleepIntent({ petKey: petKey, intent: intent, on: on });
            }
          });
        }
      } catch (eBoot) { }
    }
    pc4RuntimeBoot();
    /* PC4 用户活动上报（keydown 捕获；≥1s 节流与 isComposing 门在门面内；绝不取键值，随实例 dispose 归零） */
    listenGlobal(document, "keydown", function (e) {
      if (inactive() || typeof ZU_PC4_RUNTIME === "undefined" || !ZU_PC4_RUNTIME || !pc4PaneReports()) return;
      ZU_PC4_RUNTIME.onBridgeActivity({ kind: e && e.isComposing ? "composing" : "input" });   // 只报「有输入/IME 组合」事实
    }, true);
    function pc4SubmittedScan(handle, rows) {   /* PC4 submitted.meta 就地分类（consent 门 + v521 只读纪律；记账与白名单收口在 scanSubmitted） */
      if (typeof ZU_PC4_RUNTIME === "undefined" || !ZU_PC4_RUNTIME || typeof ZU_PC4_RUNTIME.scanSubmitted !== "function" || typeof ZU_PC4_SEMANTICS === "undefined" || !ZU_PC4_SEMANTICS) return;
      ZU_PC4_RUNTIME.scanSubmitted(handle, rows, bridge.turnId || "", function (text) {
        var topic = ZU_PC4_SEMANTICS.classifyTopic(text), meme = ZU_PC4_SEMANTICS.matchMeme(text, { enabled: true });
        return { topicId: topic && topic.confidence !== "weak" && topic.topicId !== "general" ? topic.topicId : "", memeId: meme && meme.memeId ? meme.memeId : "" };
      });
    }

    var mobileViewKey = "";
    /* v498 C 阶段：实例选数收敛到平台
     * selectView（每次某个分栏渲染时）。桌面实现在本实例闭包（sessionFor 匹配本分栏 +
     * pickCurrent 启发式 + stub 空态 + 从所属主机选今日量）；手机实现由 loader 交付
     * （mobileContext 复核页面当前聊天与唯一目标行）。返回 {state, scopeKey, session,
     * today, mobile, pickedSid, want}——空态 session/today 为 null，有效统计中的数值 0
     * 原样保留；render 只消费选好的视图，条面 DOM 更新、明细清理与销毁留在原调用点。
     * 手机平台实现缺席（A 阶段 fail-closed）时返回 null，render 保留等待态。 */
    function platSelectView(d) {
      if (typeof mobileMode !== "undefined" && mobileMode) {
        return zuPlat && typeof zuPlat.selectView === "function" ? zuPlat.selectView(d, { sid: instSid, pid: pid }) : null;
      }
      return selectView(d);
    }
    function selectView(d) {
      var p = null, picked, want;
      if (instSid) {
        /* v61.1 分屏多实例：本条显示哪个会话由 composer 祖先链的 data-session-id 决定
         * （客户端每个 pane 自带该标记，比窗口级 mine 更准，绝不串 pane）；
         * 会话不在池里（还没拉取）就显示本会话 0 值 —— 绝不回退到别的会话（v34 原则）。 */
        picked = instSid;
        p = sessionFor(d, instSid, pid);
        if (!p) p = stubFor(instSid);
      } else if (String(pid).indexOf("selection-side-chat:") === 0) {
        /* v174：辅助对话无可信 child sid（宿主缺 data-session-id 标记的窗口期）时，
         * 绝不借窗口焦点（mine）或最近会话（pickCurrent）——身份未知显示空 stub，
         * 等协调器补上会话标记后自然恢复。 */
        picked = "";
        p = stubFor("");
      } else {
        var mine = d.mine;   // 泵按窗口注入：string=本窗口焦点会话（空串=该窗口当前无会话），undefined=泵无该窗口信息
        if (typeof mine === "string") {
          picked = mine;
          want = mine;
          if (mine) {
            p = sessionFor(d, mine, pid);
            if (!p) p = stubFor(mine);
          } else {
            p = stubFor("");
          }
        } else {
          var pc = pickCurrent(d);
          p = pc ? pc.sess : null;
          picked = p ? p.sid : "";
          want = (pc && pc.want) || "";   // 泵读取后让 zusage.py 强制纳入该会话
          if (!p) p = stubFor((pc && pc.want) || "");
        }
      }
      /* v12 多服务器：remote_today/remote_errors 按目标键分组，取本会话所属主机的分片；
       * 旧格式（单目标，顶层对象即 today）兜底兼容。远端会话的「今日合计」用远端机数据，
       * 本地 today 只在显示本地会话时使用（v9）。 */
      var myTarget = p.remote_target || "";
      var remoteToday = null;
      if (p.remote && d.remote_today && typeof d.remote_today === "object") {
        remoteToday = typeof d.remote_today.requests === "number" ? d.remote_today
          : (myTarget && (d.remote_today[myTarget] || remoteTodayCache[myTarget])) || null;
      }
      return { state: "ready",
        scopeKey: picked + ":" + (p.workspace_identity || ""),
        session: p, today: p.remote ? (remoteToday || {}) : d.today,
        mobile: null, pickedSid: picked, want: want };
    }
    /* v757：条面折叠标注（data-zu-folded / data-zu-endlead / data-zu-speed-min）归 12 分片的溢出对账段管，每轮从头
     * 重算。条面内容同步时不把它们收回：收回等于每次内容变化都把折着的格全部展开，等下一趟对账再折回去，窄宽下
     * 流式期每秒闪一次。留在节点上与 foldedKeys 等状态一致；对账段照旧由 foldDirty 置脏重算（见 render）。 */
    function zuBarKeepAttr(n) {
      /* v779：style 仅在行并入形态保留——格上的 style.order（胶囊分界侧别）不能被 morph 对齐掉；
       * 非行形态不保留（否则行时代的 order/合并内联样式泄漏进独立行/悬浮形态，flex order 打乱排布） */
      if (n === "data-zu-folded" || n === "data-zu-endlead" || n === "data-zu-speed-min") return true;
      return n === "style" && typeof csMode !== "undefined" && csMode;
    }
    function render(d) {
      if (typeof zuHbReg === "function") zuHbReg();   // 首渲染补登记隐藏启动时的唤醒钩子（api 此时已赋值）
      /* 规则 19 信号驱动批：置脏挪到下方 didRebuild 分支——条面真正重建（内容签名变化）才触发下一帧
       * 几何段；内容未变的泵帧/心跳不再触发（宽度与溢出只随重建变化）。 */
      /* v262：只有真实快照帧才更新共享数据。空对象兜底渲染（实例 spawn 首渲染/桥空窗的
       * `render(state.data || {session:{},...})`）若覆盖 state.data，会把统一轮表连同整帧
       * 抹掉——下一次 hover 的整条渲染读不到 speed_history，走 fb-html 旧版整卡（v261
       * spdRender 实证 hasH:false，正是「老会话旧卡、新会话正常」的根因）。真帧自有
       * __zusageUpdate 外层写入，这里条件写只防回退，渲染本身仍按入参 d 照常执行。 */
      if (d && d.session && d.session.sid) state.data = d;
      if (d && d.session && d.session.sid && typeof zuFrameArrived === "function") zuFrameArrived(d);   // F-01 rules 23 and 25: new snapshot frame = bridge activity; a changed last turn = bounded rescan
      var sel = platSelectView(d);
      var mobile = sel && sel.mobile ? sel.mobile : null;
      var p;
      if (!sel) {
        /* 手机平台 selectView 缺席（fail-closed）：保留等待态（spec A 阶段），会话行按
         * 既有非 ready 口径给薄对象，字段缺失是常态不是错误。 */
        pickedSid = instSid || "";
        p = { sid: pickedSid };
        mobile = { taskId: pickedSid, binding: "", scopeKind: "", state: "waiting", row: null };
      } else {
        pickedSid = sel.pickedSid || "";
        p = sel.session || { sid: pickedSid };
        if (typeof sel.want === "string") window.__zusageWantSid = sel.want;   // 泵读取后让 zusage.py 强制纳入该会话
      }
      if (typeof zuStreamSyncInst === "function") zuStreamSyncInst();
      if (mobile) {
        /* v377：换聊天/换绑定/状态迁移即清上一目标的明细与缓存（键由手机 selectView 的
         * scopeKey 承载；桌面 scopeKey 仅供未来消费，桌面清理由各组件自侦不在此处）。 */
        var nextMobileKey = sel ? sel.scopeKey : "";
        if (mobileViewKey !== nextMobileKey) {
          mobileViewKey = nextMobileKey;
          liveStatsCur = null;
          speedTipSess = ""; speedChartHover = -1; speedTipRebuild = null;
          speedSel.range = "recent"; speedSel.period = "recent"; speedSel.dim = "time"; speedSel.focus = "";
          projTipKey = ""; projTipPj = null;   /* v674.2：恢复被 v674.1 误删的换绑定清理（该行原为三合一行，projTipList 已退役不再恢复；删除时未核对同行邻居——回归由 overlay-mobile-context「A 切 B 清项目明细归属键」钉住） */

          if (tipStats) hideTip(true, "escape");
          if (subPanel) subPopClose(false, "mobile-binding");
          restoreTpsChip();
        }
      }
      excOn = excActive(p);   // 气泡的显示依据（track 每帧消费）
      lastBand = ctxBandOf(p);   // v92：原生上下文按钮增强的数据源（与状态条上下文格同口径）
      /* 实时 pane 模型优先；没有宿主标记的旧版本才使用最近已完成请求。 */
      readQuotaSelection();
      quotaProvider = quotaSelection ? quotaSelection.providerId : ((p.last && p.last.provider_id) || "");
      quotaModel = quotaSelection ? quotaSelection.modelId : ((p.last && p.last.model) || "");
      quotaFallback = typeof d.provider_fallback === "string" ? d.provider_fallback : "";
      reportQuotaSelections();
      quotaSourceId = "";
      lastQuotaAll = d.quota && typeof d.quota === "object" ? d.quota : null;
      /* Pet 3.0 聊天 follow 模式的会话模型候选（smart-pet-env-chat.md（git 历史） §4；roles/F-integration.md §4）：取本实例
       * 当前会话最近一次请求的 provider/model（同一行，配对一致）。zuPetChat 是文档级单例，多分栏时以最近更新的
       * 分栏为准；主进程聊天服务仍按「可用模型白名单」复核，这里只是提供候选。 */
      if (typeof zuPetChat !== "undefined" && zuPetChat && typeof zuPetChat.setSessionModel === "function") {
        try {
          var sessProv = p && p.last && typeof p.last.provider_id === "string" ? p.last.provider_id : "";
          var sessMdl = p && p.last && typeof p.last.model === "string" ? p.last.model : "";
          zuPetChat.setSessionModel(sessProv && sessMdl ? function () { return { providerId: sessProv, modelId: sessMdl }; } : null);
        } catch (eSm) { }
      }
      lastResets = lastQuotaAll && lastQuotaAll.resets && typeof lastQuotaAll.resets === "object" ? lastQuotaAll.resets : null;   // v135：重置卡独立字段（旧主进程无则 fail-closed 不渲染）
      if (lastQuotaAll && lastQuotaAll.sources) {
        var qprov = effectiveQuotaProvider();
        var qsid = "";
        if (qprov.indexOf("account:") === 0) {
          if (qprov.indexOf("account:bigmodel-start-plan") === 0 || qprov.indexOf("account:zai-start-plan") === 0) qsid = "zcode-start";
          else qsid = qprov.indexOf("bigmodel") >= 0 ? "bigmodel" : (qprov.indexOf("zai") >= 0 ? "zai" : "");
          /* 未知 account 档不退 active（可能显示他窗自定义源）；team 变体由上方静态提示分支承接 */
        } else {
          /* v888：按本 pane 的（供应商，模型）取源——同一供应商被多个 pane 用不同模型选中且额度各不相同时
           * （Magpie 网关多上游），主进程按模型另立了源并经 byProviderModel 映射（键＝provider 加 \x1f 加 model）。
           * 供应商在 modelSplitProviders 名单里（已分源）时只认映射：查不到就不出 chip，不回退 byProvider——
           * 回退会显示别的 pane 的额度；不在名单里（旧主进程、适配器不认模型）仍走 byProvider 的供应商级映射。
           * 自有属性判定，不借原型链键名。 */
          var byModel = lastQuotaAll.byProviderModel, mk = qprov + "\x1f" + quotaModel;
          var spl = lastQuotaAll.modelSplitProviders;
          var split = !!(Array.isArray(spl) && spl.indexOf(qprov) >= 0);
          if (byModel && quotaModel && Object.prototype.hasOwnProperty.call(byModel, mk)) qsid = byModel[mk] || "";
          if (!qsid && !split && lastQuotaAll.byProvider && lastQuotaAll.byProvider[qprov]) {
            qsid = lastQuotaAll.byProvider[qprov];   // 自定义 provider：只认主进程显式映射
          }
        }
        quotaSourceId = qsid;
        lastQuota = qsid ? (lastQuotaAll.sources[qsid] || null) : null;
      } else if (lastQuotaAll) {
        /* 旧主进程平铺协议：数据归属未知。内置 account 档按 family 接受（v96 语义即主进程
         * 只查内置套餐）；自定义 provider 无法证明归属 → fail-closed 不显示。 */
        var fp = effectiveQuotaProvider();
        lastQuota = (fp.indexOf("account:") === 0 && fp.indexOf("team") < 0) ? lastQuotaAll : null;
      } else lastQuota = null;
      if (typeof syncQuotaFloatSettings === "function" &&   // issue 982：不限浮窗位置——状态或额度随数据帧保鲜（内部签名去重）
          panel.classList.contains("open") && activeSettingsSec() === "quota") syncQuotaFloatSettings();
      if (typeof syncQuotaBarToggle === "function" &&   // 供应商列表挂在排序卡（显示分区）的「套餐额度」行下，同样随数据帧保鲜
          panel.classList.contains("open") && activeSettingsSec() === "display") syncQuotaBarToggle();
      /* v12 多服务器：remote_today/remote_errors 按目标键分组，取本会话所属主机的分片；
       * 旧格式（单目标，顶层对象即 today）兜底兼容。 */
      var myTarget = p.remote_target || "";
      var view = {
        session: p, last_turn: p.last_turn || {}, last: p.last || {},
        /* v9/v498：今日量由平台 selectView 选好（桌面：远端会话用所属主机数据，本地
         * today 只在显示本地会话时使用；手机：投影里的今日量，空态为 null——html()
         * 对缺失 today 以空对象兜底，有效统计中的数值 0 原样保留）。 */
        today: sel ? sel.today : null,
        native_ctx: nativeCtxVal,
        context_window: p.context_window, context_auto: p.context_auto,
        code: p.code, ctx_exc: p.ctx_exc, tools: p.tools,
        remote: !!p.remote, remote_host: p.remote_host || "", remote_error: p.remote_error || (d.remote_errors && myTarget && d.remote_errors[myTarget]) || (!d.remote_errors && d.remote_error) || "",
        /* v62（issue #14 / #10）：该会话不在本地库且没命中远端 → 条面给一次配置指引，
         * 把"各项全 0 = 插件坏了"的误判转成可执行的下一步；远端命中的会话由 ☁ 徽标那套说明。 */
        not_local: (d.not_local || []).indexOf(p.sid) >= 0 && !p.remote,
        stats_error: d.stats_error && typeof d.stats_error === "object" ? d.stats_error : null,   // 统计查询失败通告
        remote_enabled: !!d.remote_enabled,
        remote_stale: !!p.remote_stale,
        /* v615（issue #670）：查询未成功过，徽标升「远端未同步」态的依据（整行注释：行尾
         * 注释里的 #670 会被 UI 一致性 checker 当 raw-color 字面量计数） */
        remote_missing: !!p.remote_missing,
        remote_empty: !!(p.remote && !p.requests && !p.remote_missing),
        sub: p.sub || {requests: 0, total: 0, input: 0, output: 0, cache_read: 0, active: false, list: []},
        /* 3.2（Issue #862）：主+子统一用量块随会话行透传（热文件先于冷文件部署时
         * 缺键是常态，消费端按缺块回退旧主统计并显「仅主」） */
        agentUsage: p.agentUsage || null,
      };
      if (mobile) {
        view.mobile = mobile;
        view.speed_history = mobile.row ? d.speed_history : null;
        view.sub = p.sub;
        view.remote_empty = false;
        view.remote_error = "";
        view.remote_missing = false;
        view.not_local = false;
        view.remote_enabled = false;
      }
      lastSub = view.sub;   // 子代理明细面板的数据源（开关面板/数据推送刷新用）
      lastView = view;   // v146：精简模式速率 chip 的 tooltip 摘要数据源
      /* 只切换实际显隐，不改精简主题偏好；applyBarTheme 内重渲染时类名已收敛。 */
      if (mobile && state.theme === "compact" && bar.classList.contains("zu-compact") === (mobile.state !== "ready")) {
        applyBarTheme();
        return;
      }
      publishPaneDemand();
      if (state.theme === "compact" && !(mobile && mobile.state !== "ready") && main.children.length) {
        /* v146 精简模式：不重建条面（条已 display:none），但数据解析（lastBand/quota 选择/
         * reset 字段）照跑——它们是原生按钮增强与额度/重置卡 chip 的数据源；速率 chip 在
         * 此同步（DB 值随推送刷新），子代理明细面板开着时照常跟随。
         * v156：条面空壳（热更占位/清子树后未填过）时不短路，先补一次完整渲染——条隐藏时
         * 渲染不可见，但切回默认时才不会露出空壳细线。 */
        subPopFollowPush(view);
        enhanceCtxButton();
        enhanceQuotaChip();
        enhanceModelPuller();
        enhanceGitChip();
        syncMarketChip();     /* v661：行情芯片对账（载荷随 marketSettings 帧到达，锚点重建后兜回） */
        enhancePromptBtn();   /* v344：增强按钮 compact 数据点 reapply（compact 只藏条面，工具行 chip 照常） */
        syncTpsChip();   /* v177：恢复 v146 短路内调用——2976478 挪到公共尾部后短路 return 到不了，
                          * 泵推送的最坏 600ms 延迟落在速率 chip 上且与 git chip 不对称 */
        if (typeof syncSysmonChip === "function") syncSysmonChip();   /* v356：系统状态 chip compact 短路同点（公共尾部到不了） */
        renderWorkflowCards();   // v332：工作流 run 卡 chip 数据点 reapply（compact 只藏条面，会话流 chip 照常）
        renderRunningSubagentItems();   // v333：状态面板 Agents 行速率 chip 数据点 reapply
        syncCompactionRows();   // v421：压缩分隔线标注数据点 reapply（compact 只藏条面，会话流标注照常）
        syncCompactBtn();   // v487：单位/语言变化时弹层内构成项 Token 数同拍刷新
        return;
      }
      var h = html(view);
      /* 内容没变就不重建 DOM：泵每 1.5s 推送一次，无条件 innerHTML 会重建条面+重启呼吸灯
       * 动画+触发 tooltip 重画 = 悬停时周期性闪烁（v33 修复）。变化时才重建。 */
      var focusedIndex = -1;
      if (document.activeElement && main.contains(document.activeElement)) focusedIndex = Array.prototype.indexOf.call(main.querySelectorAll(".it"), document.activeElement);
      var focusedChip = focusedIndex >= 0 ? main.querySelectorAll(".it")[focusedIndex] : null;   // v757：记下聚焦的那个节点本身，同步后看它是否还在
      var restoreFocusTip = focusedIndex >= 0 && tipFor === document.activeElement;
      var previousTip = tipFor;
      var didRebuild = h.s !== lastHtml;
      if (didRebuild) {
        lastHtml = h.s;
        /* v757：条面内容变化不再整条 innerHTML 重建。重建会把几十个节点拆掉重插，宿主主区域整棵子树随之重算样式
         * （规则 35；流式期约每秒一次）。改走树同步：对得上的节点原地改文字与属性，只有真正新增 / 消失的节点
         * 才插入 / 摘除；同步不了（切片沙箱不解析 HTML、中途抛错）退回整写。节点上的属性一律对齐到新 HTML（格上的
         * 全称 data-zu-full、tooltip 接管用的 aria-describedby 等照旧随内容变化被收回），只有三个折叠标注经
         * zuBarKeepAttr 留下（对账段由 foldDirty 置脏后从头重算）。 */
        var barMorphed = false;
        if (typeof zuDomMorph === "function") { try { barMorphed = zuDomMorph(main, h.s, zuBarKeepAttr); } catch (e) { barMorphed = false; } }
        if (!barMorphed) main.innerHTML = h.s;
        foldDirty = true;
        /* v444（规则 19）：条面重建后要对账溢出（宽度/溢出可能已变）。v728 起内嵌形态下改记溢出欠账：
         * 条随卡片排版，显隐只取决于输入框可见性、与条面内容无关——纯内容变化由届满的轻量帧在浏览器
         * 渲染之后只跑溢出段（零显隐读取，也不在 rAF 回调里把宿主留给本帧的重排强制进来）；非内嵌形态
         * （药丸 / 悬浮）条随内容定宽定位，照旧置脏走逐帧几何段。 */
        barRebuildSeq = (typeof barRebuildSeq === "number" ? barRebuildSeq : 0) + 1;
        if (typeof csMode !== "undefined" && csMode && typeof csSyncWidth === "function") csSyncWidth();   // v779：重建/innerHTML 兜底会甩掉格上 style.order，立即补回（幂等；折叠段自带 250ms 节流）；v784 typeof 守卫（VM 切片沙箱无此跨分片成员，overlay-ui §1）
        if (typeof cardMode !== "undefined" && cardMode) {
          trackOvPending = true;
          /* 条处于隐藏态（被盖 / 模态迟滞收条、让位抑制）时保留全量几何段：复显靠它重判显隐——盖层撤走往往
           * 没有结构或尺寸信号，改动前每次重建都置脏，这条复显心跳不能省（审查发现）。可见态的纯内容变化
           * 才是零几何读取的优化点。 */
          if (typeof curDisplay !== "undefined" && curDisplay === "none") trackDirty = true;
        } else trackDirty = true;
      }
      var els = main.querySelectorAll(".it");
      for (var i = 0; i < els.length; i++) els[i].__tip = h.tips[i] || null;
      for (var iz = 0; iz < els.length; iz++) els[iz].__zuTipStale = false;   // 整条渲染已按当前 view 重建 __tip，懒构建的失鲜标记作废（独立语句：测试 harness 按上一行源码锚点打补丁）
      if (didRebuild && focusedIndex >= 0) {
        /* v757：树同步下聚焦格多半还是同一个节点（焦点从未丢）——这时不走「把焦点搬回同位新节点」的那一套：
         * 对已聚焦的节点再 focus 不派发 focusin，而那一套会先把焦点态 tooltip 的宿主置空、指望 focusin 重开。
         * 节点被整写换掉或被摘除时（parentNode 不再是条面）照旧搬回。 */
        var focusNodeKept = !!(focusedChip && focusedChip.parentNode === main && focusedChip.isConnected !== false);
        if (!focusNodeKept) {
        var nextFocus = els[focusedIndex];
        if (nextFocus && nextFocus.focus) {
          restoringFocus = !restoreFocusTip;
          if (restoreFocusTip) tipFor = null;
          try { nextFocus.focus(); } finally { restoringFocus = false; }
        }
        if (!restoreFocusTip && previousTip) tipFor = previousTip;
        }
      }
      liveEl = main.querySelector(".zu-live");   // v71：条面重建后实时段节点重挂（原地更新用）
      if (didRebuild && typeof rotatorMasterTick === "function") rotatorMasterTick();
      /* 数据刷新时正在悬停：接管同位置的新元素继续显示。只调位置不重画内容——
       * 数字每 1.5s 都在变，重画就是闪烁；旧文本保持到鼠标下次移动为止。 */
      if (tipFor) {
        var nu = tipFor === moreButton ? moreButton : null;
        if (tipFor === main) nu = main;
        else if (tipFor.__n === els.length) nu = els[tipFor.__idx];
        var chartScopeReset = typeof statChartNeedsReset === "function" && statChartNeedsReset();
        var oldTipKey = tipFor && tipFor.getAttribute && tipFor.getAttribute("data-zu-key");
        var newTipKey = nu && nu.getAttribute && nu.getAttribute("data-zu-key");
        if (tip.querySelector(".zu-chart-section") && oldTipKey && newTipKey && oldTipKey !== newTipKey) chartScopeReset = true;
        if (nu && nu.__tip) {
          tipFor = nu;
          if (nu !== main) { nu.__idx = Array.prototype.indexOf.call(els, nu); nu.__n = els.length; }
          if (nu.setAttribute) nu.setAttribute("aria-describedby", tip.id);
          /* v232：速度卡在悬停中随快照跟手（新段完成即重画柱状图；悬停段下标编在串里，
           * 重建不丢高亮）。焦点/选择在 tip 内时跳过防打断——drawTip 自带签名幂等与
           * 选区守卫，内容没变不会真重建。 */
          var focusInTip = tip.contains(document.activeElement);
          /* v308 审查还原：本行曾随模型行 data-tip 批次引入「悬停中冻结快照重绘」
           * （hovFreeze），与已合并的 v224「悬停中 tooltip 随快照跟手刷新」契约冲突
           * （pill-theme 4 例红）；其动机（原生 title 需 ~1s 稳定悬停，生成期重建打断）
           * 已由 02 分片同批的纯 CSS data-tip 气泡消解——重建后 :hover 即时跟随新元素，
           * 无驻留要求，冻结不再有必要，撤销以恢复悬停实时刷新。 */
          var speedFollow = !!(nu.__tip.indexOf && (nu.__tip.indexOf("zu-stat-tip--speed") > 0 ||
            nu.__tip.indexOf("zu-sv3-root") > 0)) && !focusInTip;   /* v384：V3 根类识别 */
          /* v242:pill 主题同样受「焦点在 tip 内跳过重绘」守卫——此前无条件 drawTip,
           * 键盘聚焦柱体时一次快照推送就把焦点打回 body(v224 修的是悬停链,此处补齐焦点链) */
          var hudOpen = !!(typeof hudSt !== "undefined" && hudSt && hudSt.model && nu.__tip && nu.__tip.indexOf && nu.__tip.indexOf("zu-perf-hud") > 0 &&
            tip.style.display === "block" && tip.querySelector && tip.querySelector(".zu-perf-hud"));
          if (hudOpen) {   /* 性能 HUD：数据帧触发的整条渲染不重建浮层，就地同步并保顶边 */
            tipSig = nu.__tip;
            if (typeof zuHudSync === "function") zuHudSync(tip, hudSt.model, hudSt);
            positionTip(nu, false);
          } else if (chartScopeReset) drawTip(nu, true, true);
          else if (!focusInTip && (state.theme === "pill" || document.activeElement === nu || speedFollow)) drawTip(nu, true);
          else positionTip(nu, true);
        } else if (chartScopeReset) hideTip(true, "chart-scope-invalid");
        else if (lastPt.x >= 0 && (function () {
          /* v265：接管失败（条目结构随 phase 切换变化）但指针仍悬停在 tooltip 覆盖
           * 区内——保留旧内容原地显示，指针一动即由 mousemove 重新判定该显示什么；
           * 此前直接收掉，生成中 phase 切换（思考↔工具↔正文每次整条重建条面）会让
           * 悬停中的 tooltip 闪断、点击 Tab 落在消息区。 */
          var tr = tip.getBoundingClientRect();
          return lastPt.x >= tr.left && lastPt.x <= tr.right && lastPt.y >= tr.top && lastPt.y <= tr.bottom;
        })()) { positionTip(tipFor, true); }
        else hideTip(false, "render-orphan");
        /* 接管失败（条目结构变化）也受总闸保护：鼠标仍在条上时保持旧 tooltip，
         * 下一次 mousemove 会重新判定该显示哪一项 */
      }
      /* 统计图随快照对账；焦点留在图表时由图表层暂存回包，不重建控件。 */
      if (typeof statChartMount === "function" && tip.style.display === "block") statChartMount();
      subPopFollowPush(view);   // v217：统一浮层开着时随推送刷新（会话切换即关，入口重建即重绑）
      enhanceCtxButton();   // v92：数据点 reapply（React 数据更新重写 dasharray 后兜回）
      enhanceQuotaChip();   // v96：额度 chip 数据点 reapply
      enhanceModelPuller();   // v132：宿主设置页「拉取模型」按钮 reapply
      enhanceGitChip();     // v96：同点对账 Git chip（开关/会话切换/scope 变化在此收敛）
      syncMarketChip();     // v661：行情芯片数据点对账（同上）
      enhancePromptBtn();   // v344：增强按钮数据点 reapply（开关显隐/锚点变化/相位外观在此收敛）
      syncTpsChip();        // v155：速率 chip 数据点 reapply（compact 短路与空壳直通两路都经此）
      if (typeof syncSysmonChip === "function") syncSysmonChip();     // v356：系统状态 chip 数据点 reapply（typeof 守卫兼容切片沙箱）
      if (typeof sysmonWantRecalc === "function") sysmonWantRecalc();   // v356：条面格可见性在本拍可能变化（开关/主题/scope 切换），签名不变零开销
      renderWorkflowCards();   // v332：工作流 run 卡 chip 数据点 reapply（DOM 对账由 heavy 兜）
      renderRunningSubagentItems();   // v333：状态面板 Agents 行速率 chip 数据点 reapply（DOM 对账由 heavy 兜）
      syncCompactionRows();   // v421：压缩分隔线标注数据点 reapply（新记录/换会话/语言切换在此收敛；DOM 对账由 heavy 兜）
      syncCompactBtn();   // v487：单位/语言变化时弹层内构成项 Token 数同拍刷新
    }


    /* ---------- 自绘 tooltip：向上弹出（原生 title 方向不可控） ---------- */
    var tipFor = null, lastMoveAt = 0, tipSig = "", restoringFocus = false, escRefocusGuard = null;
    var lastPt = { x: -1, y: -1 };   // v265：节流前的最近指针位置（接管失败时判指针是否仍在 tip 覆盖区内）
    var lastTipDownAt = 0;   // v271：最近一次 tip 内按压时刻——按压后 1.2s 硬保活窗

    var mouseInBar = false;   // 鼠标是否悬停在条面/tooltip/面板上（最近一次 mousemove 判定）
    var tipGraceTimer = 0;    // 越顶宽限定时器（v46）
    var tipStats = { mv: 0, shows: 0, hides: 0, last: "", lastHide: "", corridor: 0, grace: 0, hideSeq: [] };   // v275：hideSeq 最近 8 次收起原因（诊断偶发关闭）   // 诊断：随 mount diag 回写
    /* v249 点击激活（zusage3.tipClick，缺省关=即时悬停原语义）：开关开启后悬停不再打开
     * 统计卡/子代理 preview，打开一律走 bar.click；focusTipAt 记录 focusin 刚打开 tooltip
     * 的时刻——点击 .it 会先 focusin 再 click，无此标记首击会被「再点关闭」分支立即抵消。
     * v247 的 1000ms 停留定时器链已整体移除（用户裁定：开关关闭不做停留延迟）。 */
    var focusTipAt = 0;
    /* 隐藏总闸（v33.3）：鼠标还在条面上时，任何路径（数据刷新接管失败/输入框重建/
     * 瞬时不可见判定）都不得隐藏 tooltip——只有鼠标真正离开条面（left-bar，force）
     * 或条面整体隐藏（force）才允许。 */
    function hideTip(force, cause) {
      /* v297.3（开发者常驻开关总闸）：开启后除 Escape、「打开 ⚙ 面板」与点同格
       * 主动关闭（re-click）外，一切自动收起（left-bar/grace/win-leave/
       * focus-leave/render-orphan……）都在此统一拦截——比逐个调用点守卫可靠
       * （第一版漏了 win-leave/focus-leave 两条路径，用户实测「移出仍会关」）。
       * typeof 守卫兼容切片沙箱。 */
      if (state.devKeepTip && cause !== "escape" && cause !== "gear-open" && cause !== "re-click" && cause !== "chart-scope-invalid") {
        tipStats.lastHide = "dev-keep:" + (cause || "?");
        return;
      }
      /* 性能 HUD 固定态（RaxBox Performance 2.0）：固定后只有显式的关闭意图才收——外点、Escape、再点同格、
       * 打开设置、条面隐藏／切精简、子代理浮层、图表范围失效、条目结构变化（切会话）。指针移开、失焦、
       * 窗口失焦一概不收；收起时在下方解除固定并清「经典速度卡」的临时切换。 */
      if (tip.__zuHudPinned && cause !== "escape" && cause !== "outside" && cause !== "re-click" && cause !== "gear-open" &&
          cause !== "bar-hidden" && cause !== "compact-theme" && cause !== "sub-pop" && cause !== "chart-scope-invalid" &&
          cause !== "render-orphan" && cause !== "session-switch") {
        tipStats.lastHide = "hud-pinned:" + (cause || "?");
        return;
      }
      /* v271/v329：tip 内按压后 1.2s 硬保活——点击/按压引发的焦点跌落、宿主重渲染、
       * 命中区边缘误判（left-bar）等任何收起都不得关掉用户正在交互的
       * tooltip（用户实报「点击 tooltips 中的任何位置都会导致关闭」）；win-leave
       * （窗口真失焦）与 Escape、齿轮、同格再次点击、outside（v339 issue #297：点
       * 空白是显式关闭意图，1.2s 内同样放行）与宿主格已消失（bar-hidden/compact-theme/sub-pop）例外。typeof 守卫兼容切片沙箱。 */
      if (cause !== "win-leave" && cause !== "escape" && cause !== "outside" &&
          (cause || "").indexOf("win-leave") !== 0 &&
          cause !== "gear-open" && cause !== "re-click" &&
          cause !== "bar-hidden" && cause !== "compact-theme" && cause !== "sub-pop" && cause !== "chart-scope-invalid" &&
          typeof lastTipDownAt !== "undefined" && lastTipDownAt &&
          Date.now() - lastTipDownAt < 1200) {
        tipStats.lastHide = "blocked:" + (cause || "?");
        return;
      }
      if (!force && mouseInBar) { tipStats.lastHide = "blocked:" + (cause || "?"); return; }
      if (typeof statScopeEsc === "function") statScopeEsc(true);
      if (typeof statChartClose === "function") statChartClose();
      spdHoverPortalHide();   /* v281：Portal 随 tooltip 收起，不留孤儿浮层 */
      spdLegendTipHide();     /* v282：档位说明浮层同链收起 */
      if (tipGraceTimer) { clearTimeout(tipGraceTimer); tipGraceTimer = 0; }
      if (tip.style.display !== "none") {
        var closingChart = tip.querySelector && tip.querySelector(".zu-sc-wrap"), closingRoot = tip.querySelector && tip.querySelector(".zu-sv3-root");
        if (closingChart && closingRoot) tip.__zuChartScroll = { key: closingRoot.getAttribute("data-sv-key") || "", x: closingChart.scrollLeft };
        tip.style.display = "none";
      }
      tip.__zuSpeedSize = null;
      tip.__zuSysExp = false;   // v362：关闭即收起阈值说明，重开默认收起
      if (typeof speedSel !== "undefined" && speedSel && speedSel.mpop) speedSel.mpop.open = false;   // v479：月历弹层随卡收起，重开不残留（spec §28.5）
      if (typeof speedSel !== "undefined" && speedSel && speedSel.pop) speedSel.pop.open = false;   // v489：筛选弹层随卡收起（同 mpop；搜索词保留，主动关闭才清）
      var wasHudPinned = tip.__zuHudPinned, hudCellForPanel = tipFor;   // P3：面板还焦要用收起前的锚（下方 tipFor 置空）
      if (tipFor && tipFor.removeAttribute) tipFor.removeAttribute("aria-describedby");
      tipFor = null;
      tipSig = "";
      tip.__zuHudPinned = false;   // 性能 HUD：收起即解除固定；下一次打开回到 HUD（「经典速度卡」只是当次的临时切换）
      if (typeof zuHudUnplace === "function") zuHudUnplace(tip);   // V4.5：清掉 HUD 的限高与量测值（同一个 .tip 随后装别的内容）
      if (wasHudPinned && typeof zuTracePanelHideForHud === "function") zuTracePanelHideForHud(tip, cause, hudCellForPanel);   // P3：固定任务面板随解除固定一并解除（Esc／外点／切会话都走这条收起链）
      if (typeof hudSt !== "undefined" && hudSt) { hudSt.evictedAt = 0; hudSt.drillId = ""; if (typeof zuHudResetSel === "function") zuHudResetSel(hudSt); }   // 收起：选择与下钻一并清掉，下一次打开回到最新
      hideFxTip();   // 主 tooltip 收起时费用说明小气泡必无依附，同步收
      tipStats.hides++;
      tipStats.lastHide = cause || "?";
      tipStats.hideSeq.push(cause || "?");
      if (tipStats.hideSeq.length > 8) tipStats.hideSeq.shift();   // v275：诊断偶发关闭
      if (typeof sysmonWantRecalc === "function") sysmonWantRecalc();   // v356：格 tooltip 关闭后若无其他兴趣源则停采样（签名不变零开销；typeof 守卫兼容切片沙箱）
    }
    function positionTip(el, keepTop) {
      if (tip.__zuSpeedSize && (tip.__zuSpeedSize.vw !== innerWidth || tip.__zuSpeedSize.vh !== innerHeight)) spdFitTip(tip, true);
      if (tip.__zuModelFitWidth !== innerWidth) { fitModelNames(tip); tip.__zuModelFitWidth = innerWidth; }
      /* v412 统计卡响应式模式：按卡根实测内容宽写 data-zu-mode（full=距理想宽 <32px/
       * compact=已偏离理想宽未降列/narrow≥360/tiny<360
       * §2）。阈值相对每卡 data-zu-w——540 理想宽的本轮卡在宽窗口恒 full，760 的项目卡
       * 684 时是 compact。容差取 32px：卡根外层 .tip 自带 padding 10px 13px + border
       * 1px（box-sizing:border-box）= 28px chrome，原值 24px 使 full 档在真实 DOM 恒
       * 不可达（v416 修正）。positionTip 本就持有测量时机，零新增监听；仅变化才写
       * DOM；量不到宽（隐藏态/夹具桩）保持现值。 */
      if (tip.querySelector && tip.style && tip.style.display === "block") {
        var statRoot = tip.querySelector(".zu-stat-tip[data-zu-w]");   // v412.1：带 data-zu-w 才入响应式范围（V1 速度卡根不带；tools 卡也带 450，同样写 data-zu-mode 但无 CSS 消费，无害）
        if (statRoot && statRoot.getBoundingClientRect && statRoot.getAttribute && statRoot.setAttribute) {
          var mw = statRoot.getBoundingClientRect().width;
          if (mw > 0) {
            var zuIdeal = parseInt(statRoot.getAttribute("data-zu-w"), 10) || 600;
            var zuMode = mw >= zuIdeal - 32 ? "full" : mw >= 440 ? "compact" : mw >= 360 ? "narrow" : "tiny";
            if (statRoot.getAttribute("data-zu-mode") !== zuMode) {
              statRoot.setAttribute("data-zu-mode", zuMode);
              /* 档位变化一律重跑 fit：首帧 fitModelNames 在模式属性还没写时量过宽度，
               * 那时首列吃的是变体 100px 帽，模型名被一路缩到 10px 并写成行内 !important；
               * 之后档位放宽（full 首列 32%）却只有降到 narrow/tiny 才重量，字号就一直小着 */
              if (typeof fitModelNames === "function") fitModelNames(tip);
            }
          }
        }
      }
      var tr = tip.getBoundingClientRect(), ar = el.getBoundingClientRect();
      var left = ar.left + ar.width / 2 - tr.width / 2;
      left = Math.max(8, Math.min(left, Math.max(8, innerWidth - tr.width - 8)));
      /* keepTop=数据刷新等重定位时保持顶边——悬停中只调位置不重建，顶边不动鼠标就
       * 不会因盒形变化被甩出去（外面是 iframe 静默区，甩出去就回不来了）。
       * 只有首次弹出才按条目重新锚定（悬空 8px）。 */
      var top = (keepTop && tip.style.top) ? parseFloat(tip.style.top) : 0;
      /* v665：keepTop 期间卡体明显收缩（切回矮视图/收起扩展区）→ 放弃保持、按锚点
       * 重新贴回——否则矮卡悬在旧 top 处、底边离锚点格一大截（用户实报「从趋势切回
       * 明细时明细悬浮在空中」）。阈值 32px 与响应式模式容差一致，数据刷新的微缩不抖；
       * 增长场景由下方钳底边逻辑兜底。 */
      if (keepTop && top >= 8 && tip.__zuLastH && tr.height < tip.__zuLastH - 32) top = 0;
      if (!isFinite(top) || top < 8) top = Math.max(8, ar.top - tr.height - 8);
      /* v214：展开/数据变化后高度增长时钳底边（keepTop 只保顶边会越出窗口） */
      if (top + tr.height > innerHeight - 8) top = Math.max(8, innerHeight - tr.height - 8);
      /* v285：V2 速度卡左缘对齐锚元素（.it 速度格）左缘——用户规格「基于 .it 的左侧
       * 对齐出现」，替换 v284 的 dock 对齐（宿主类名依赖过重且实测未生效）。
       * __zuAlignLeft 由 drawTip 渲染 V2 内容时置位，非 V2 内容走原居中锚定。 */
      if (tip.__zuAlignLeft) {
        /* v304.1：窄窗口下左对齐会让右缘间隙数倍于左缘（760 卡 in ~764 窗：左 8/
         * 右 ~31，用户实报「最右 padding 与最左不一致」）——窗口富余 <100px 时改
         * 水平居中（两侧等距），宽窗口仍按 v285 贴锚元素左缘。 */
        var slackW = innerWidth - tr.width;
        left = slackW < 100 ? Math.max(4, slackW / 2)
          : Math.max(8, Math.min(ar.left, Math.max(8, innerWidth - tr.width - 8)));
      }
      tip.style.left = Math.round(left) + "px";
      tip.style.top = Math.round(top) + "px";
      tip.__zuLastH = tr.height;   /* v665：记录本帧卡高，供下帧收缩重锚判定 */
      /* V4.5：内容是性能 HUD 时由它自己按锚点上下可用高度选边、限高（整块放得下的一侧优先，否则较大一侧）；
       * 其余格子的 tooltip 照上面的通用定位，原样不动。 */
      if (typeof zuHudPlace === "function" && tip.style.display === "block" && tip.querySelector && tip.querySelector(".zu-perf-hud")) {
        zuHudPlace(tip, el, tip.__zuAlignLeft ? "left" : "center");
      }
    }
    /* 实时速度 chip tooltip 的懒构建补建（updateLive 未悬停时不再每拍构建，见其注释）：
     * drawTip 读取 __tip 之前调用，保证打开/聚焦瞬间内容与此刻的 view 一致。 */
    function liveTipRefresh(el) {
      var v = el.__zuTipView;
      el.__zuTipStale = false;
      if (!v) return;
      try { var s = buildLiveTip(v); if (s) el.__tip = s; } catch (e) {
        if (typeof FATAL !== "undefined" && FATAL) FATAL.liveTipRefreshErr = String((e && e.stack) || e);   // 失败保留旧串，留痕供 diag 排查
      }
    }
    function drawTip(el, keepTop) {
      var force = arguments[2] === true;
      if (el && el.__zuTipStale) liveTipRefresh(el);
      var t = el && el.__tip;
      if (!t) { if (typeof statChartClose === "function") statChartClose(); tip.style.display = "none"; if (typeof zuHudUnplace === "function") zuHudUnplace(tip); tipFor = null; return; }   // V4.7：内容没了也清 HUD 的档位属性（极低档的 display:flex!important 压得过内联 display:none）
      /* 幂等：内容没变就只调位置，不重建 innerHTML（重建=悬停中每 1.5s 闪烁） */
      if (!force && t === tipSig && tip.style.display === "block") {
        if (typeof statChartMount === "function") statChartMount();
        positionTip(el, true);
        return;
      }
      var selectionInTip = false;
      try {
        var selection = window.getSelection && window.getSelection();
        if (selection && !selection.isCollapsed) {
          selectionInTip = !!((selection.anchorNode && tip.contains(selection.anchorNode)) ||
            (selection.focusNode && tip.contains(selection.focusNode)) ||
            (selection.rangeCount && selection.getRangeAt(0).intersectsNode(tip)));
        }
      } catch (e) { }
      if (!force && keepTop && selectionInTip) { positionTip(el, true); return; }
      var oldBody = tip.querySelector ? tip.querySelector(".tbody") : null, oldScroll = keepTop && oldBody ? oldBody.scrollTop : 0;
      var oldTipScroll = keepTop ? tip.scrollTop : 0;
      /* v232：速度图表横滚位置跨重建保留；v280 扩展——重开路径（keepTop=false，用户
       * 实报「全部×全部拉到末尾、关闭再开回到开头」）同样捕获，并带选择键守卫
       * （.zu-sv3-root 的 data-sv-key 同键才回填，切换范围/时间后归零；V1 旧图无键
       * 视为空串键，同内容回填行为与 v232 一致）。 */
      var oldChartL = null, oldChartKey = "";
      if (oldBody) {
        var oc = oldBody.querySelector(".zu-sc-wrap");
        if (oc) {
          var or0 = oldBody.querySelector(".zu-sv3-root");
          oldChartKey = or0 ? (or0.getAttribute("data-sv-key") || "") : "";
          var savedChart = tip.style.display === "none" && tip.__zuChartScroll;
          oldChartL = savedChart && savedChart.key === oldChartKey ? savedChart.x : (tip.style.display === "none" ? null : oc.scrollLeft);   /* 0 也是有效记忆；隐藏态不可直接读取 */
        }
      }
      tipSig = t;
      hideFxTip();   // innerHTML 重建会换掉 ? 图标节点，旧气泡悬挂无依附——先收
      var chartRebuilding = force && typeof statChartState !== "undefined" && statChartState;
      if (chartRebuilding) chartRebuilding.rebuilding = true;
      /* v637：拆卸窗门禁——innerHTML 拆卸移除聚焦节点时其 blur/focusout 同步派发（节点
       * 此刻尚未脱离 tip），消费方（zuSpeedChartPick 的 v637 门禁）据此丢弃拆卸中的重入重建 */
      tip.__zuInnerSwap = true;
      try { tip.innerHTML = '<div class="tbody"></div>'; }
      finally { tip.__zuInnerSwap = false; if (chartRebuilding) chartRebuilding.rebuilding = false; }
      if (t.charCodeAt(0) === 1) tip.firstChild.innerHTML = t.slice(1);   // \x01 前缀 = 结构化 HTML（v67.1）
      else tip.firstChild.textContent = t;
      tip.firstChild.scrollTop = oldScroll;
      /* v362：sysmon 阈值说明展开态跨重建保留（帧刷新签名变重建不收拢展开区） */
      if (tip.__zuSysExp) {
        var sysExpBox = tip.querySelector("[data-zu-sys-thexp]");
        var sysExpBtn = tip.querySelector("[data-zu-sys-th]");
        if (sysExpBox) sysExpBox.hidden = false;
        if (sysExpBtn) sysExpBtn.setAttribute("aria-expanded", "true");
      }
      /* v285：V2 卡左对齐标记（positionTip 消费：left=锚元素左缘）；
       * v299.2（用户规格）：本轮 500×350 卡同款居左（与生成速度 tooltip 对齐语义一致） */
      tip.__zuAlignLeft = !!(tip.querySelector(".zu-sv3-root") || tip.querySelector(".zu-stat-tip--turn") || tip.querySelector(".zu-perf-hud"));
      /* v297：月历网格实测尺寸回写——builder 动态字号的数据源（量测便宜、单元素；
       * 字号变化不改变格尺寸，无测量/布局循环） */
      var nc = tip.querySelector(".zu-sc-wrap");
      if (nc && oldChartL !== null) {
        var nr0 = tip.querySelector(".zu-sv3-root");
        if (nr0 ? (nr0.getAttribute("data-sv-key") || "") === oldChartKey : !oldChartKey) {
          nc.scrollLeft = oldChartL;
        } else if (nc.hasAttribute && nc.hasAttribute("data-sv-end")) {
          /* v291：键变（切 Tab 进入全部历史）= 本图无有效记忆，同样滚到最新区 */
          nc.scrollLeft = nc.scrollWidth;
        }
      } else if (nc && nc.hasAttribute && nc.hasAttribute("data-sv-end")) {
        /* v291 历史热力图首开（无记忆位置）：最新日期在最右，初始定位到最右区域；
         * 用户滚过后 oldChartL 非 null 走上方同键回填（含 0=最左），不再跳回（§12.2） */
        nc.scrollLeft = nc.scrollWidth;
      }
      tip.style.display = "block";
      if (typeof statChartMount === "function") statChartMount();
      spdFitTip(tip, !keepTop);
      fitModelNames(tip);
      if (nc && oldChartL !== null) {
        var fittedRoot = tip.querySelector(".zu-sv3-root");
        if (fittedRoot && (fittedRoot.getAttribute("data-sv-key") || "") === oldChartKey) nc.scrollLeft = oldChartL;
        else if (nc.hasAttribute && nc.hasAttribute("data-sv-end")) nc.scrollLeft = nc.scrollWidth;
      } else if (nc && nc.hasAttribute && nc.hasAttribute("data-sv-end")) nc.scrollLeft = nc.scrollWidth;
      tip.firstChild.scrollTop = oldScroll;
      tip.scrollTop = oldTipScroll;
      positionTip(el, keepTop);
      /* v297：月历网格实测尺寸回写（动态字号数据源）。v298 起挂 display:block 之后——
       * 隐藏态量测全 0 会把下一帧字号压到 6px 下限（首开闪小字，下轮刷新才自愈）。 */
      var mgEl = tip.querySelector(".zu3-hm-grid");
      if (mgEl) {
        var mgr = mgEl.getBoundingClientRect();
        var monRoot = mgEl.closest && mgEl.closest(".zu-sv3-root");
        var monZoom = parseFloat(monRoot && monRoot.style && monRoot.style.zoom) || 1;
        window.__zusageSpdMonRect = { w: mgr.width / monZoom, h: mgr.height / monZoom };
      }
      /* v297.2：分段高度诊断（定位宿主「刻度超出图表卡」——tip→tbody→root→body→chart
       * →plotrow→gutcol/gutter/wrap/plot 全层 rect + 关键 computed style）。
       * 必须挂 display:block 之后：隐藏态 getBoundingClientRect 全 0（v298 首版挂在
       * innerHTML 重建处实测六层全 0 废片）。 */
      try {
        var segR = tip.querySelector(".zu-sv3-root"), segWrap = tip.querySelector(".zu-sc-wrap"),
          segHead = tip.querySelector(".zu-sv-head"), segPlot = tip.querySelector(".zu-sv-plot"),
          segBody = tip.querySelector(".zu-speed-body"), segChart = tip.querySelector(".zu-sv-chart"),
          segRow = tip.querySelector(".zu-sv-plotrow"), segGutcol = tip.querySelector(".zu-sv-gutcol"),
          segGutter = tip.querySelector(".zu-sc-gutter");
        if (segR) {
          var H8 = function (el) { return el ? Math.round(el.getBoundingClientRect().height) : null; };
          var cs8 = getComputedStyle(segR), csT = getComputedStyle(tip);
          var csCh = segChart ? getComputedStyle(segChart) : null,
            csWp = segWrap ? getComputedStyle(segWrap) : null;
          FATAL.segH = { t: Date.now(), tipH: H8(tip), tipW: Math.round(tip.getBoundingClientRect().width),
            tbodyH: H8(tip.firstChild), rootH: H8(segR),
            bodyH: H8(segBody), chartH: H8(segChart), rowH: H8(segRow),
            gutcolH: H8(segGutcol), gutterH: H8(segGutter),
            headH: H8(segHead), wrapH: H8(segWrap), plotH: H8(segPlot),
            chartPad: csCh ? csCh.padding : null, chartDisplay: csCh ? csCh.display : null,
            chartAlignSelf: csCh ? csCh.alignSelf : null, wrapAlignSelf: csWp ? csWp.alignSelf : null,
            rootPad: cs8.padding, rootBox: cs8.boxSizing,
            tipPad: csT.padding, tipBox: csT.boxSizing };
        }
      } catch (_) { }
      /* 性能 HUD：浮层一打开就补一拍装配。关着时装的模型不发请求级明细（enrichWant 为假）；有实时链的会话
       * 下一拍就会补上，没有实时链的会话（翻看旧会话）只有统计帧能触发，不补就要干等到下一次统计帧。 */
      if (typeof zuHudOpenKick === "function") zuHudOpenKick(el);
    }
    /* ---------- 性能 HUD：固定、经典速度卡切换、键盘（实例一级；08 的监听与 10 的点击委托调用） ---------- */
    function zuHudIsOpen() {
      return !!(tip.style.display === "block" && tip.querySelector && tip.querySelector(".zu-perf-hud"));
    }
    /* 切会话：窗格从会话 A 换到会话 B 时，固定着的 HUD 收起（它固定的是 A；悄悄换成 B 的数据会误导）。
     * 草稿会话（无 id 或 draft）拿到真实 id 不算切换——新会话发出第一条消息时固定的 HUD 不该被关掉。 */
    function zuHudSessionSwitched(sid) {
      if (!hudSt) return false;
      var prev = hudSt.shownSid || "";
      hudSt.shownSid = sid || "";
      if (prev === (sid || "") || !prev || prev === "draft" || !sid || sid === "draft") return false;
      if (zuHudIsOpen() && tip.__zuHudPinned) { hideTip(true, "session-switch"); return true; }
      if (typeof tpsTip !== "undefined" && tpsTip && tpsTip.__zuHudPinned && typeof hideTpsTip === "function") { hideTpsTip(); return true; }
      return false;
    }
    /* 打开补拍：只在「还没问过」（enrich 为 none）时装配一次——已回包／在途／已降级的等各自的节奏。 */
    function zuHudOpenKick(cell) {
      if (typeof hudSt === "undefined" || !hudSt || !hudSt.model || hudSt.model.enrich !== "none" || typeof zuHudBuild !== "function") return;
      var v = cell && cell.__zuTipView;
      zuHudBuild(v && v.kind === "live" ? v.sv : null, !!(v && v.kind === "live"), !!tip.__zuHudPinned);
      if (typeof zuHudSync === "function") zuHudSync(tip, hudSt.model, hudSt);
      if (cell) positionTip(cell, false);
    }
    function zuHudSetPinned(on) {
      tip.__zuHudPinned = !!on;
      if (typeof hudSt !== "undefined" && hudSt && hudSt.model && typeof zuHudSync === "function") {
        hudSt.model.pinned = !!on;
        zuHudSync(tip, hudSt.model, hudSt);
        if (tipFor) positionTip(tipFor, false);   // 固定态更宽：位置随宽度重算（底边仍钉在速度格上方）
      }
    }
    /* P3：固定任务面板（trace）的开启装配——sid／轮键／store 都在 08 的实例闭包里（hudSt.shownSid、
     * bridge），05 分片拿不到；键盘进入触发的自动固定不走这里（那不是 click/pin 入口）。
     * 默认还焦对象是图钉（入口控件，取消固定的流程焦点不离开它）；Esc 收起链里换成速度格。 */
    function zuTracePanelOpenForHud(owner) {
      if (typeof ZUsagePerfTracePanel === "undefined" || !ZUsagePerfTracePanel) return;
      var h = bridge.handle;
      ZUsagePerfTracePanel.open({ owner: owner, sid: (hudSt && hudSt.shownSid) || "", turnKey: bridge.turnId || "",
        store: h && !h.dead ? h.store : null,
        focusReturn: owner && owner.querySelector ? owner.querySelector('[data-zu-hud-act="pin"]') : null });
    }
    /* P3：收起链解除固定时收面板。Esc 之后面板会把焦点还给速度格——先挂还焦守卫
     * （与 06 Escape 链同一机制），那次 focusin 不是键盘聚焦，不能把刚收起的浮层又打开。
     * 外点是鼠标驱动的关闭：不还焦（焦点跟着鼠标走），面板在 closeFrom 里按 reason 跳过还焦。 */
    function zuTracePanelHideForHud(owner, cause, cell) {
      try { if (typeof window !== "undefined" && window.__hookDbg) window.__hookDbg.push("cause=" + cause + " cell=" + !!cell + " ownerMatch=" + (owner === tip)); } catch (eD) { }
      if (typeof ZUsagePerfTracePanel === "undefined" || !ZUsagePerfTracePanel) return;
      if (cause === "escape" && cell && cell.focus) {
        escRefocusGuard = { el: cell, until: Date.now() + 400 };
        ZUsagePerfTracePanel.setFocusReturn(cell);
      } else if (cause === "outside") {
        ZUsagePerfTracePanel.setFocusReturn(null);
      }
      ZUsagePerfTracePanel.closeFrom(owner, cause === "outside" ? "tip-hide-mouse" : "tip-hide");
    }
    function zuHudActivate(e) {
      if (inactive() || !zuHudIsOpen() || !e || !e.target || !e.target.closest) return;
      if (e.type === "pointerdown") tip.__zuHudPointerAt = Date.now();   // 记下指针按下：随后落到浮层里的焦点不算「键盘进入」（见 zuHudFocusIn）
      var act = (typeof zuHudActName === "function") ? zuHudActName(e.target) : "";
      if (!act) return;
      if (act === "center") {   // V4.4 §22：洞察图标直达扩展 performance 视图（复用现有 open-ext-view 路由）
        if (e.type !== "click") return;
        e.preventDefault();
        e.stopPropagation();
        if (typeof requestHostAction === "function") requestHostAction("nativeContext", "open-ext-view", { viewId: "performance" });
        return;
      }
      if (act === "pin") {
        if (e.type !== "click") return;
        e.preventDefault();
        e.stopPropagation();
        zuHudSetPinned(!tip.__zuHudPinned);
        /* P3 固定任务面板：入口挂在 pin 语义上（点 pin 进入面板，再点解除）；Esc／外点／切会话走
         * hideTip 的解除固定钩子，面板不另起一套交互状态机 */
        if (tip.__zuHudPinned) zuTracePanelOpenForHud(tip);
        else if (typeof ZUsagePerfTracePanel !== "undefined" && ZUsagePerfTracePanel) ZUsagePerfTracePanel.closeFrom(tip, "unpin");
      } else if (e.type === "click" && typeof zuHudAct === "function" && zuHudAct(hudSt, tip, act, e.target)) {
        e.preventDefault();
        e.stopPropagation();
      }
    }
    function zuHudReturnFocus(anchor) {
      if (!anchor || !anchor.focus) return;
      restoringFocus = true;
      try { anchor.focus(); } finally { restoringFocus = false; }
    }
    function zuHudKeydown(e) {
      if (!zuHudIsOpen() || !e || !e.key) return;
      /* Escape 由 tip 既有的 Escape 链处理（06：分层后关浮层并把焦点还回速度格），这里不重复接管 */
      if (e.key === "Tab") {
        var btns = (typeof zuHudFocusables === "function") ? zuHudFocusables(tip) : [];
        if (!btns.length) return;
        var edge = e.shiftKey ? btns[0] : btns[btns.length - 1];
        if (document.activeElement === edge) { e.preventDefault(); zuHudReturnFocus(tipFor); }   // 走出 HUD 的两端回到速度格，接着按宿主顺序走
      }
    }
    function zuHudEscCapture(e) {
      /* V4.5：分层扩到「窄屏排行覆盖页 → 锁定 → 下钻 → 比较 → 筛选 → 搜索」，任一层在就先由 zuHudClearSel 接住 */
      if (!e || e.key !== "Escape" || inactive() || !zuHudIsOpen() || typeof hudSt === "undefined" || !hudSt || typeof zuHudHasLayers !== "function" || !zuHudHasLayers(hudSt)) return;
      e.preventDefault();
      e.stopPropagation();
      if (typeof zuHudClearSel === "function") zuHudClearSel(hudSt, tip);
    }
    function zuHudFocusIn(e) {
      if (inactive() || !zuHudIsOpen() || !e || !e.target || !e.target.closest) return;
      /* 指针点进浮层带来的焦点不算键盘进入：点数据点、点切换按钮不该把面板固定并撑宽（V4.1 起绘图区可聚焦） */
      if (tip.__zuHudPointerAt && Date.now() - tip.__zuHudPointerAt < 400) return;
      if (e.target.closest(".zu-perf-hud") && !tip.__zuHudPinned) zuHudSetPinned(true);   // 键盘进入浮层即固定：移开鼠标不收
    }
    function showTipFor(el) {
      if (tipFor && tipFor !== el && tipFor.removeAttribute) tipFor.removeAttribute("aria-describedby");
      tipFor = el;
      if (el.setAttribute) el.setAttribute("aria-describedby", tip.id);
      if (typeof zuBridgeEvent === "function") zuBridgeEvent();   // F-01 rule 25: an open tooltip keeps the heartbeat in the fast gear
      var its = main.querySelectorAll(".it");
      el.__idx = el === main ? -1 : Array.prototype.indexOf.call(its, el);
      el.__n = its.length;   // render 接管时校验条目数未变，数量变了 __idx 就不可信
      tipStats.shows++;
      tipStats.last = el === main ? "main" : String(el.textContent || "").slice(0, 12);
      drawTip(el, false);
      if (typeof sysmonWantRecalc === "function") sysmonWantRecalc();   // v356：格 tooltip 开着时保持采样订阅（签名不变零开销；typeof 守卫兼容切片沙箱）
    }
    main.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { e.preventDefault(); hideTip(true, "escape"); return; }
      if (e.key === "Tab" && !e.shiftKey && tipFor && e.target === tipFor && zuHudIsOpen()) {
        /* 性能 HUD：键盘从速度格 Tab 进浮层的第一个控件（浮层挂在 body 末尾，自然 Tab 序到不了它） */
        var hudBtns = (typeof zuHudFocusables === "function") ? zuHudFocusables(tip) : [];
        if (hudBtns.length) { e.preventDefault(); hudBtns[0].focus(); }
        return;
      }
      if (e.key === "Tab" && !e.shiftKey && tipFor && e.target === tipFor && tip.style.display === "block") {
        var scrollRegion = tip.querySelector(".zu-turn-models");
        if (scrollRegion && (scrollRegion.scrollWidth > scrollRegion.clientWidth + 1 || scrollRegion.scrollHeight > scrollRegion.clientHeight + 1)) {
          scrollRegion.setAttribute("tabindex", "-1");
          scrollRegion.setAttribute("role", "region");
          scrollRegion.setAttribute("aria-label", L("明细，可滚动", "Details, scrollable"));
          e.preventDefault();
          scrollRegion.focus();
        }
      }
    });
    main.addEventListener("focusin", function (e) {
      if (inactive() || restoringFocus || panel.classList.contains("open")) return;
      var item = e.target && e.target.closest ? e.target.closest(".it") : null;
      if (!item || !main.contains(item)) return;
      if (typeof escRefocusGuard !== "undefined" && escRefocusGuard && escRefocusGuard.el === item && Date.now() < escRefocusGuard.until) return;   // Escape 还焦后的窗口焦点抖动：不是键盘聚焦（见 06 的 Escape 链）
      /* v232 顺带修 v217 回归：.zu-sub 走统一浮层后 __tip 恒 null，滚入判定若被
       * __tip 早退拦截，药丸窄条下子代理入口键盘聚焦不再滚入可视区（pill 夹具实测
       * scrollLeft 恒 0）。滚入只依赖条目矩形，提到 __tip 早退之前。 */
      if ((state.theme === "pill" || state.theme === "default") && (item.__tip || item.classList.contains("zu-sub"))) {
        var ir = item.getBoundingClientRect(), mr = main.getBoundingClientRect();
        if (ir.left < mr.left) main.scrollLeft -= mr.left - ir.left;
        else if (ir.right > mr.right) main.scrollLeft += ir.right - mr.right;
      }
      if (!item.__tip) return;   // v217：无 tooltip 的入口（.zu-sub）不进通用 tooltip 链
      mouseInBar = true;
      cancelTipGrace();
      if (item !== tipFor) { tipHoverCancel(); showTipFor(item); focusTipAt = Date.now(); }   // v440：键盘优先，撤在途悬停排程（防 fire 复核抢回键盘刚开的格）
    });
    main.addEventListener("focusout", function (e) {
      var next = e.relatedTarget;
      if (next && main.contains(next) && next.closest && next.closest(".it")) return;
      if (next && tip.contains(next)) return;   // v214：焦点进入浮层卡片（项目卡按钮等）不关闭
      /* v263：tip 内控件（V2 Tab）点击会同步重编整卡 innerHTML，被点按钮 detach 使焦点
       * 跌落 body——鼠标仍悬停在条面/tooltip 上时这不是「焦点离开」：保住 mouseInBar
       * 并降级为非 force（总闸拦截），指针真正移开由 mousemove 判定收起。否则点击 Tab
       * 的瞬间 tooltip 被强制关掉，切换生效了用户也看不见（「Tab 点击无效」的第二根因，
       * 旧版 click-only 同样中招）。纯键盘（mouseInBar 已 false）维持原强制关闭。 */
      /* v271：tip 内按压后 1.2s 内的焦点跌落（点击空白聚焦 body）直接不关 */
      if (typeof lastTipDownAt !== "undefined" && lastTipDownAt &&
          Date.now() - lastTipDownAt < 1200) return;
      if (mouseInBar) { hideTip(false, "focus-leave"); return; }
      mouseInBar = false;
      if (tipFor) hideTip(true, "focus-leave");
    });
    /* v117 悬停命中区扩到整栏：条目间空隙/分隔符按 sep 中线就近归入左右条目，尾部空隙归
     * 末位条目（.zu-main 默认 space-between + sep 对称 margin，sep 中线恰为相邻条目命中区的
     * 精确分界；v226 水平对齐改居左/居右后依据不变——hitItemFor 按 sep 实际 rect 中线归属，
     * 任何对齐下都成立）。⚙ 在 .zu-main 之外不受影响；空条面与 __tip 缺失的兜底目标返回 null，
     * 维持 v33.2 的"保持当前 tooltip"。 */
    function hitItemFor(t, x) {
      var el = t.closest(".it");
      if (el || !t.closest(".zu-main")) return el || null;
      var its = main.querySelectorAll(".it"), seps = main.querySelectorAll(".sep");
      /* v352 折叠格 display:none：rect 全 0（midpoint=0 恒不命中）后兜底会把空隙命中
       * 归到末位隐藏格，tooltip 取零矩形钳到屏幕左上角——空隙归属只认可见格。 */
      function visible(cell) { return cell && !(cell.dataset && cell.dataset.zuFolded === "1"); }   // dataset 缺容 VM 桩容错
      for (var i = 0; i < seps.length; i++) {
        if (!visible(its[i])) continue;
        var sr = seps[i].getBoundingClientRect();
        if (x < (sr.left + sr.right) / 2) return its[i] || null;
      }
      var last = null;
      for (var j = its.length - 1; j >= 0; j--) {
        if (visible(its[j])) { last = its[j]; break; }
      }
      return (last && last.__tip) ? last : null;
    }
    /* 事件挂 document 捕获阶段（v32）：React/应用层可能在冒泡路上 stopPropagation，
     * 挂 main 的 mousemove 收不到（v31 实证：原生 title 有 hover、自绘 tip 无事件）。
     * stale() 守卫：热更新后旧实例监听器必须罢工，否则新旧两个 tip 同时工作。 */
    listenGlobal(document, "mousemove", function (e) {
      if (inactive()) return;
      if (typeof lastPt !== "undefined") { lastPt.x = e.clientX; lastPt.y = e.clientY; }   // v265：节流前记录，供接管失败判定（v267 typeof 守卫兼容 mousemove 切片沙箱）
      var mt = e.target;
      /* v227：预估费用说明小气泡（fxTip，body 级单例）悬停保活。气泡挂在主 tip/subPanel
       * 之外（tip 上方或覆盖其上），指针移入即落进下方「条外」分支被按 left-bar 强制收
       * 主 tip（hideTip 同步收气泡，v202 起悬停说明气泡即被拖杀）；子代理面板路径则被
       * preview-leave 倒计时收走面板。视同仍在 tooltip 上：先于 150ms 节流，停在气泡里
       * 不动也持续保活（同 subPop 进出判定放节流前的理由）。 */
      if (mt && mt.closest && fxTip.style.display === "block" &&
          (mt === fxTip || (fxTip.contains && fxTip.contains(mt)))) {
        mouseInBar = true;
        cancelTipGrace();
        subPopCancelHide();
        return;
      }
      /* V4.7 气泡走廊：性能 HUD 的气泡不拦指针，指针在气泡矩形里时目标不是它——按坐标认：视同仍在 tooltip 上（同 fxTip 的保活） */
      if (typeof zuHudIsOpen === "function" && zuHudIsOpen() && typeof zuHudLensAt === "function" && zuHudLensAt(e.clientX, e.clientY)) {
        mouseInBar = true;
        cancelTipGrace();
        return;
      }
      /* v217 统一子代理浮层：进出判定先于 150ms 节流（preview 离开要跟手）；
       * pinned 不受鼠标影响，浮层/入口内移动取消延迟关闭 */
      if (subPopOpen()) {
        if (mt && mt.closest && (mt.closest(".zu-sub-pop") || mt.closest(".zu-sub"))) subPopCancelHide();
        else subPopScheduleHide();
      }
      tipStats.mv++;
      if (Date.now() - lastMoveAt < 150) return;
      lastMoveAt = Date.now();
      var t = e.target;
      if (!t || !t.closest) return;
      if (tip.contains(t)) { mouseInBar = true; cancelTipGrace(); return; }   // 鼠标移入 tooltip：保持
      if (t.closest(".panel")) {
        /* 面板上不保留条面 tooltip（v42）：开设置的路上触发过条目 tooltip 的话，
         * 这分支若不清掉它，鼠标在面板里它就永不消失。 */
        mouseInBar = true;
        tipHoverCancel();   // v439：进面板即放弃在途悬停排程
        if (tipFor && !state.devKeepTip) hideTip(true, "panel-hover");
        return;
      }
      if (!bar.contains(t)) {
        /* 空中走廊（v45）：悬空缝是"条外且 tip 外"的真空带，采样事件落在这里会被误判
         * 成"移开"立即熄灭——鼠标在 tooltip 横向范围、底边下方 ~12px 内时视同仍在条上，
         * 穿行去 tooltip 点 tab 的路上不熄灭。 */
        if (tipFor && inTipCorridor(e.clientX, e.clientY)) {
          tipStats.corridor++;
          mouseInBar = true;
          cancelTipGrace();
          return;
        }
        /* 越顶宽限（v46）：mousemove 有 150ms 节流采样，快速上移时两个采样点之间能跨过
         * 整个 tooltip，采样点落在 tip 上方的死区——此前立即隐藏就把"正要进 tip"错杀成
         * "离开"。改挂 300ms 宽限：下一个采样落回 tip/走廊就取消（tip 仍可点 tab），
         * 确实继续远离才真正收起。横向/向下移出不享受宽限，依旧立即消失。 */
        if (tipFor && inTipColumn(e.clientX, e.clientY)) {
          tipStats.grace++;
          mouseInBar = true;   // 视同在途：总闸拦住 render-orphan 等路径趁机熄灯
          if (!tipGraceTimer) tipGraceTimer = setTimeout(function () {
            tipGraceTimer = 0;
            if (!state.devKeepTip) hideTip(true, "grace-expire");
          }, 300);
          return;
        }
        /* v329：按压硬保活窗（1.2s）内不触发移开收起，保持 mouseInBar */
        if (typeof lastTipDownAt !== "undefined" && lastTipDownAt &&
            Date.now() - lastTipDownAt < 1200) {
          mouseInBar = true;
          return;
        }
        mouseInBar = false;
        tipHoverCancel();   // v439：移开条面即放弃在途悬停排程（到点复核本也会拒绝，这里省一个空转定时器）
        if (tipFor && !state.devKeepTip) hideTip(true, "left-bar");   // v43：移开条面立即消失；v297.3 开发者常驻开关时不自动收
        return;
      }
      mouseInBar = true;
      cancelTipGrace();
      if (panel.classList.contains("open")) return;   // 面板开着：条面不弹 tooltip（弹出也会被面板盖住，只露边角）
      if (morePanel.classList.contains("open")) return;   // v352「···」菜单开着同理：不弹 tooltip 双层浮层
      /* v249 点击激活：开关开启后悬停不再打开/切换统计卡与子代理 preview，打开一律走
       * bar.click；早退放在保活/收起分支之后——点开的 tooltip 仍靠上方分支保持与收起。
       * 开关关闭（缺省）= v246 即时悬停原语义，下方逻辑与 v246 逐行为一致。 */
      if (state.tipClick) return;
      /* v217：悬停子代理入口 → preview 打开统一浮层（显式关闭后的短暂抑制内不开）。
       * .zu-sub 的 __tip 为空不走通用 tooltip，命中判定在此处单独承接。
       * v439：preview 同走悬停门槛（issue #445），延迟与统计卡一致。 */
      if (subPopMode === "closed" && Date.now() >= subPopSuppressAt) {
        var se = t.closest(".zu-sub");
        if (se) { tipHoverSchedule(se, true); return; }
      }
      var el = hitItemFor(t, e.clientX);
      if (el) {
        if (el !== tipFor) tipHoverSchedule(el, false);   // v439：首悬停/换格走门槛排程（0ms 档在排程内即时打开）
        else if (state.theme === "pill" && el.__tip !== tipSig) drawTip(el, true);
      } else if (tipFor) {
        /* 条面内非命中区（⚙ 本体与空条面）：保持当前 tooltip 不动（此处刻意无操作，v33.2）。
         * 条目间空隙/分隔符自 v117 起按 sep 中线就近切换（hitItemFor）；慢速移动的防闪烁
         * 不再依赖"空隙不动"，由 150ms 节流 + tipSig 幂等内容更新承担。 */
      }
    }, true);
    /* 鼠标甩出窗口外/窗口失焦：tooltip 立即收起（v43）。
     * v47 根因修正：ZCode 条面上方的聊天区是独立浏览上下文（iframe/webview，findComposer
     * 穿透同源 iframe 即佐证），光标从条面跨入其上时宿主文档会发 documentElement
     * mouseleave、且后续 mousemove 全部进子文档——diag 实证（mv 上万但 corridor/grace
     * 计数全 0、lastHide=win-leave）这就是"一向上移 tooltip 就消失"的根因：v43 把这种
     * 内部 leave 当成了甩出窗口。故 mouseleave 按退出点分流：
     *   · 退出点贴窗口边缘 = 真离开窗口 → 立即收；
     *   · 内部 leave 且退出点在 tip 横向列内（±30px）= 去 tooltip/回条面的穿行 → 400ms
     *     宽限（子上下文区域事件停摆，靠定时器兜底收回；tip/条面/走廊事件会取消它）；
     *   · 内部 leave 列外 = 横向走掉 → 立即收。 */
    function tipBoundaryHide(src) {
      if (inactive()) return;
      /* v277 修正（最终）：按压硬保活窗（1.2s）延伸到边界事件入口——点击 Tab 后
       * 指针在 tooltip 上，点击引发的合成边界事件（win-leave，hideSeq 铁证：
       * 正常点击被打死）不得关闭进行中的交互；1.2s 外的真离开走原立即关闭
       * （headless pill 测试的启动期 blur 不受影响，全绿实证）。
       * v275 的 pointermove 保活仍作为常规移动路径的兜底。
       * v440（review M-1）：撤销在途待开门排程在 1.2s 守卫之前——dwell 不是按压
       * 交互，守卫内 blur 若不撤，后台窗口会按滞留 lastPt 的几何复核照弹新格。 */
      tipHoverCancel();
      if (typeof lastTipDownAt !== "undefined" && lastTipDownAt &&
          Date.now() - lastTipDownAt < 1200) return;
      mouseInBar = false;
      if (tipFor) hideTip(true, "win-leave:" + (src || "?"));
    }
    listenGlobal(window, "blur", function (e) {
      if (e.target === window) tipBoundaryHide("blur");
    }, true);
    function tipLeaveAt(x, y) {
      if (inactive()) return;
      /* 伪边界过滤（v99）：Chrome 在悬停链收缩/重算时会补发 DOM 内部的 mouseleave
       * （Playwright 实测：滑过格内 .v↔.dim 的 flex 空隙时 documentElement 级必发、
       * tooltip 子元素之间连 tip 本体级都发，坐标在视口内、relatedTarget 是文档内存活
       * 元素）——指针并没有离开本文档。此前每次伪 leave 都按 v47 分流挂 400ms 宽限，
       * 鼠标随即停在格间空白/tooltip 上（无后续事件取消）→ tooltip「弹出后立即关闭」
       * （用户实测悬停「2.85万 1轮 1次」格内 万↔1 空隙必现；tooltip 本体停留同款熄灭）。
       * 事件坐标与 relatedTarget 都不可信（真进 iframe 时 relatedTarget=宿主 body、坐标
       * 也可能落在门外），改问活体：取触发时刻最深 :hover 元素——仍是本档具体元素即伪
       * leave，忽略交给 mousemove 流接管；截断到 body（空档区/已进子文档，v47 宽限语义）、
       * iframe/webview 或空链（甩出窗口）一律按真边界走原分流。
       * v440（review MAJOR）：此过滤提到 !tipFor 早退之前——悬停门槛排程在途时 tipFor 尚
       * 为 null，伪 leave 不得撤排程（否则指针静止停在格上、流式重排补发的伪 leave 会把
       * dwell 永远打断）；过滤后仍到达的才是真边界跃迁。 */
      try {
        var hs = document.querySelectorAll(":hover");
        var hovered = hs.length ? hs[hs.length - 1] : null;
        if (hovered && hovered !== document.body && hovered !== document.documentElement &&
            hovered.tagName !== "IFRAME" && hovered.tagName !== "WEBVIEW") return;
      } catch (e) { }
      /* v440（review MAJOR）：待开门窗口内（tipFor 尚空、tipHoverPend 在途）的真边界跃迁
       * 必须撤排程——指针已甩出窗口/进聊天子文档时无人观看，到点复核用的 lastPt 是窗内
       * 最后坐标、elementFromPoint 仍命中原格，会照弹且无事件路径收起。 */
      tipHoverCancel();
      if (!tipFor) return;
      /* V4.7 气泡走廊：指针是移进了性能 HUD 的气泡（body 级、不拦指针，可能伸出浮层上沿）——视同还在浮层上；真离开气泡再按这里的分流走 */
      if (typeof zuHudLensHold === "function" && zuHudLensHold("tip", function (lx, ly) {
        var el = document.elementFromPoint(lx, ly);
        if (el && tip.contains(el)) return;   // 又回到了浮层里
        tipLeaveAt(lx, ly);
      }, x, y)) return;
      /* v329：按压硬保活窗（1.2s）内不触发任何离开（防止合成 leave / 边缘跳动误关） */
      if (typeof lastTipDownAt !== "undefined" && lastTipDownAt &&
          Date.now() - lastTipDownAt < 1200) return;
      if (x <= 1 || x >= innerWidth - 2 || y <= 1 || y >= innerHeight - 2) {
        tipBoundaryHide("edge");
        return;
      }
      var r = tip.getBoundingClientRect();
      if (x >= r.left - 30 && x <= r.right + 30) {
        tipStats.grace++;
        mouseInBar = true;   // 在途：总闸拦住 render-orphan 等路径趁机熄灯
        cancelTipGrace();
        tipGraceTimer = setTimeout(function () {
          tipGraceTimer = 0;
          hideTip(true, "grace-expire");
        }, 400);
      } else {
        mouseInBar = false;
        if (!state.devKeepTip) hideTip(true, "left-bar");   // v297.3：开发者常驻开关时不自动收
      }
    }
    listenGlobal(document.documentElement, "mouseleave", function (e) {
      tipLeaveAt(e.clientX, e.clientY);
    }, true);
    /* 光标离开 tooltip 本体：上行越顶/下行回条面 → 列内宽限；横向 → 立即收（分流同上） */
    tip.addEventListener("mouseleave", function (e) {
      tipLeaveAt(e.clientX, e.clientY);
    }, true);
    tip.addEventListener("mouseenter", function () {
      if (inactive()) return;
      cancelTipGrace();
    }, true);
    /* 性能 HUD（RaxBox Performance 2.0）的控件与键盘。「固定」是非幂等的开关：只挂 click（pointerdown 触发会
     * 翻回去）；「经典速度卡」是同值幂等动作：pointerdown 即响应（整卡重编会吞掉随后的 click），click 只认键盘
     * （detail===0）。事件只在浮层内容确实是 HUD 且目标落在 HUD 控件上时才被认领。 */
    tip.addEventListener("click", zuHudActivate);
    tip.addEventListener("pointerdown", zuHudActivate);
    tip.addEventListener("keydown", zuHudKeydown);
    tip.addEventListener("focusin", zuHudFocusIn);
    /* V4.7：字体资源到位／换字体（主题热更新）后模型名的适配结果要按新字体重算——监听挂在实例的登记表上，随实例 dispose 解绑 */
    if (typeof document.fonts !== "undefined" && document.fonts && document.fonts.addEventListener && typeof zuHudFontsChanged === "function") {
      listenGlobal(document.fonts, "loadingdone", function () { zuHudFontsChanged(); });
    }
    /* 性能 HUD V4.1：锁定着请求时 Escape 先解除锁定、浮层不收。06 的 tip 键盘监听注册在前、见到 Escape 就收，
     * 所以这里走捕获阶段先接；只在 HUD 开着且有锁定时才拦，其余按键与场景一律放行。 */
    tip.addEventListener("keydown", zuHudEscCapture, true);
    /* 空中走廊判定（v45）：tooltip 矩形横向 ±4px、纵向 tip 顶边到底边下方 12px
     * （覆盖条面顶边到 tooltip 底边的 8px 悬空缝）。只在 tipFor 存在时被调用。 */
    function inTipCorridor(x, y) {
      var r = tip.getBoundingClientRect();
      return x >= r.left - 4 && x <= r.right + 4 && y >= r.top && y <= r.bottom + 12;
    }
    /* 越顶宽限判定（v46）：tip 正上方 ±30px、高 80px 的柱形区——快速上移的采样点
     * 落进这里说明鼠标刚越过 tip 顶边，大概率下一拍就停在 tip 里。 */
    function inTipColumn(x, y) {
      var r = tip.getBoundingClientRect();
      return x >= r.left - 30 && x <= r.right + 30 && y >= r.top - 80 && y < r.top;
    }
    function cancelTipGrace() {
      if (tipGraceTimer) { clearTimeout(tipGraceTimer); tipGraceTimer = 0; }
    }
    /* v440 悬停门槛（issue #445）：条面悬停明细不再「划过即显」——鼠标停留
     * state.tipHoverMs 毫秒（默认 500，v440 改档；⚙ 通用可调，0=恢复 v246 划过即显）才打开。
     * 与 v247 的 1000ms 停留链（已按用户裁定整体移除）无代码关联：只在 mousemove
     * 命中换格时排程一个定时器，到点按 lastPt 坐标 elementFromPoint 重命中复核——
     * 150ms 节流间隙指针可能已离开/换格/进面板，不复核会在「已扫过」后仍弹出；
     * 复核发现目标漂移则改靶重排，指针停在条面任意格最迟在停下后约一个门槛时长内弹出。
     * 键盘 focusin 即时打开（v440 起并撤在途排程，键盘优先）、点击激活模式
     * （tipClick）不排程均不受影响。 */
    var tipHoverTimer = 0, tipHoverPend = null;
    function tipHoverCancel() {
      if (tipHoverTimer) { clearTimeout(tipHoverTimer); tipHoverTimer = 0; }
      tipHoverPend = null;
    }
    function tipHoverOpen(pend) {
      if (pend.sub) {
        if (subPopMode === "closed" && Date.now() >= subPopSuppressAt) subPopShow(pend.el, false);
        return;
      }
      if (pend.el !== tipFor) showTipFor(pend.el);
    }
    function tipHoverSchedule(el, isSub) {
      var d = parseInt(state.tipHoverMs, 10) || 0;
      if (!(d > 0)) { tipHoverCancel(); tipHoverOpen({ el: el, sub: !!isSub }); return; }   // 0=划过即显（v246 原语义）
      if (tipHoverPend && tipHoverPend.el === el) return;   // 同格续期：定时器已在途，不重置已等待时长
      tipHoverCancel();
      tipHoverPend = { el: el, sub: !!isSub };
      tipHoverTimer = setTimeout(tipHoverFire, d);
    }
    function tipHoverFire() {
      tipHoverTimer = 0;
      var pend = tipHoverPend;
      tipHoverPend = null;
      if (!pend || state.tipClick || inactive()) return;   // 等待期间切到点击模式/实例失活：放弃
      var px = lastPt.x, py = lastPt.y;
      if (!(px >= 0)) return;   // 无有效坐标（切片沙箱/未动过）不弹
      var hit = null;
      try { hit = document.elementFromPoint(px, py); } catch (eTH) { hit = null; }
      if (!hit || !hit.closest) return;   // 复核不了不弹：不冒「已扫过仍弹」的险
      if (panel.classList.contains("open") || morePanel.classList.contains("open")) return;
      if (tip.style.display === "block" && tip.contains(hit)) return;   // 指针已在既有 tooltip 上：不换格弹新
      var se = hit.closest(".zu-sub");
      if (pend.sub) {
        if (se === pend.el) tipHoverOpen(pend);
        else if (se) tipHoverSchedule(se, true);   // 漂到别的子代理入口：改靶重排
        return;   // 原排程是子代理入口而指针已不在其上：放弃，交下一轮采样
      }
      if (se) { tipHoverSchedule(se, true); return; }   // 漂移到子代理入口：改靶重排（子代理入口恒走 preview 链）
      var el = hitItemFor(hit, px);
      if (el === pend.el) { if (el !== tipFor) showTipFor(el); return; }
      if (el) tipHoverSchedule(el, false);   // 漂移到别的格：改靶重排（指针已停在该格也能弹出）
    }
    /* v339（issue #297）：点击空白立即收起详情卡。此前唯一关闭途径是鼠标移开
     * （mousemove 采样/leave 分流/chip 的 180ms 延时），详情卡挡住下方消息流时必须
     * 绕开卡片移动鼠标，且 v271/v329 按压硬保活窗会把「点过 Tab 后 1.2s 内点空白」
     * 的收起也吞掉。挂 document 捕获（v32 同因：宿主可能在冒泡路 stopPropagation），
     * target 落在自绘浮层本体/条面/设置面板/各弹框之外即外点：主 tip 收 cause
     * "outside"（进 hideTip 硬保活窗白名单；devKeepTip 总闸不白名单——开发者常驻
     * 模式仍只认 Escape/齿轮/再点同格，契约不变），chip tooltip（额度/速率/重置卡/
     * 子代理行内/git/费用说明/档位说明）一并收。柱体信息卡 Portal 是
     * pointer-events:none，target 不会落在其上，无需排除。 */
    function tipOutsideDown(e) {
      if (inactive()) return;
      var t = e && e.target;
      /* 全关早退：整条链最常见的形态是没有任何浮层打开，不做 closest 探测 */
      if (!tipFor && !quotaTipFor && !rateTipFor && !tpsTipFor && !rstTipFor &&
          !subTipFor && !gitTipFor && !sysTipFor &&
          fxTip.style.display !== "block" && spdLegendTip.style.display !== "block") return;
      if (!t || !t.closest) return;
      /* 各弹框与统一子代理浮层内部不算外点：各自已有 outside/关闭链，点弹框不联动收 */
      if (t.closest(".zu-arc-logdlg,.zu-rot-pk-dlg,.zu-mp-ov,.zu-trace-panel,.zu-compact-dlg,.zu-qd-dlg,.zu-ud-dlg,.zu-sub-pop,.zu-more-panel,.zu-pet-lib-dlg,.zu-pet3-menu,.zu-pet3-dlg,.zu-pet3-chat,.zu-hud-lens,.zu-pico-ov,.zu-settings-backdrop")) return;
      if (t.closest(".zu-theme-cfg")) return; /* zu-theme-wire：主题「自定义配置」弹框内部不算外点 */
      if (panel.classList.contains("open") && panel.contains(t)) return;   // 设置面板内部
      /* 悬停浮层本体内部按压是交互不是关闭（切 Tab/选维度/看图表）；
       * v362：sysmon 浮层（sysTip）同理——点 ⓘ 不联动收其它浮层 */
      if (tip.contains(t) || tpsTip.contains(t) || rstTip.contains(t) || subTip.contains(t) ||
          gitTip.contains(t) || quotaTip.contains(t) || rateTip.contains(t) ||
          (sysTip.style.display === "block" && sysTip.contains(t)) ||
          (fxTip.style.display === "block" && fxTip.contains(t)) ||
          (spdLegendTip.style.display === "block" && spdLegendTip.contains(t))) return;
      if (bar.contains(t)) return;   // 条面内点击（切格/re-click/⚙）由既有链处理
      /* 性能 HUD：点锚 chip 是「固定／解除」（11 分片 chip 的 click 监听），不是外点。经典卡没有这一放行：
       * 精简 chip 不在条面里，点它一直按外点收卡（没焦点时随后的聚焦会再把卡打开，所以看不出差别）。 */
      if (tpsTipFor && tpsTip.querySelector && tpsTip.querySelector(".zu-perf-hud") && tpsTipFor.contains(t)) return;
      if (tipFor) hideTip(true, "outside");
      if (quotaTipFor) hideQuotaTip();
      if (rateTipFor) hideRateTip();
      if (tpsTipFor) hideTpsTip();
      if (rstTipFor) hideRstTip();
      if (subTipFor) hideSubTip();
      if (gitTipFor && !state.devKeepTip) hideGitTip();   // v423 开发者常驻不自动收（Escape 仍关）
      if (fxTip.style.display === "block") hideFxTip();
      if (spdLegendTip.style.display === "block") spdLegendTipHide();
    }
    listenGlobal(document, "mousedown", tipOutsideDown, true);
    /* v339（issue #297）：全局 Escape 兜底。焦点不在条目/tip/浮层内（如点空白后落在
     * body）时既有元素级 Escape 链收不到；冒泡挂载让 tip 内分层 Esc（档位说明→费用
     * →关卡，stopPropagation）与 chip/浮层专属 Esc 先行，本 handler 只收漏网的，且不
     * preventDefault/stopPropagation——不吞宿主对 Escape 的语义。 */
    function tipGlobalEsc(e) {
      if (inactive() || !e || e.key !== "Escape") return;
      if (typeof statScopeEsc === "function" && statScopeEsc()) return;
      if (tipFor) { hideTip(true, "escape"); return; }
      if (spdLegendTip.style.display === "block") { spdLegendTipHide(); return; }
      if (tpsTipFor) {
        tpsTipFor.__zuEscSuppressUntil = Date.now() + 400;   /* 见 11 的 chip 聚焦监听：Escape 默认行为带来的窗口焦点抖动不重开 */
        hideTpsTip(); return;
      }
      if (rstTipFor) { hideRstTip(); return; }
      if (subTipFor) { hideSubTip(); return; }
      if (quotaTipFor) {
        /* Quota Monitor 1.1 R2：多来源组面板的 Esc 逐层（先收就地展开的明细，再关面板并把焦点还给入口——原项已折叠
           则定位 +N，整格折叠则定位 ···）；它处理了就到此为止，单源浮层走下方既有分支（只关不还焦）。 */
        if (typeof quotaEscStep === "function" && quotaEscStep()) return;
        /* issue 982：锚处在多来源组面板（含其子项）时，Esc 关闭并把焦点还给打开它的入口（+N / 组锚）。
           还焦会触发锚的 focus 开门，故设 400ms 抑制窗（同 mu 的 Esc 还焦抑制）；单源浮层行为不变：只关不还焦。 */
        var qGroupAnchor = typeof quotaGroupAnchorOf === "function" ? quotaGroupAnchorOf(quotaTipFor) : null;
        var qEntry = qGroupAnchor && qGroupAnchor.__zuQ && qGroupAnchor.__zuQ.anchor && qGroupAnchor.__zuQ.anchor.isConnected ? qGroupAnchor.__zuQ.anchor : qGroupAnchor;
        hideQuotaTip();
        if (qEntry && qEntry.focus) {
          qEntry.__zuEscGuardUntil = Date.now() + 400;
          try { qEntry.focus(); } catch (eQf) { }
        }
        return;
      }
      if (rateTipFor) { hideRateTip(); return; }
      if (gitTipFor) { hideGitTip(); return; }
      if (fxTip.style.display === "block") hideFxTip();
    }
    listenGlobal(document, "keydown", tipGlobalEsc);

