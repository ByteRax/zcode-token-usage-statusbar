  /* ---------- 套餐额度消耗明细 · DOM 门面（specs/quota-usage-details.md §6、§8–§11） ----------
   * 文档级单例弹框 .zu-qd-dlg 挂 body（不在宿主 hover-card 子树里，父浮层关闭不影响）；
   * 入口按钮 .zu-qd-entry 由 syncEntries 挂在「剩余额度」段末尾的独立一行 .zu-qd-entries
   * （两格进度条下方；每格仅 88–93px，塞进标签行会挤窄宿主标签）。两格的识别是挂载闸：
   * MCP 格认 data-context-mcp-usage + ⓘ 佐证，工具调用格认同网格内 5 语言标签 + 进度条结构，
   * 认不出对应格就不出对应入口。全部动态字符串经 textContent/setAttribute 写入，不拼 HTML；
   * 字体/配色只引用宿主令牌，数字 tabular-nums。跨分片访问全部 typeof 守卫；
   * 无 setInterval（statusRotator 切片契约）；顶层只有 var/function 声明，无副作用。
   * 监听预算：仅文档级 keydown 一枚（open 挂 / close 摘，只在弹框打开时动作），
   * 无 scroll/resize 监听（窄宽切换走 CSS 容器查询）；热重载旧代经 stale() 自卫。 */

  /* ---------- 模块级状态（zuQd 前缀防碰撞） ---------- */
  var zuQdStyleEl = null;
  var zuQdRoot = null, zuQdCard = null, zuQdRefs = null;
  var zuQdOpen = false, zuQdKind = "tool", zuQdIo = null, zuQdOpener = null;
  var zuQdSeq = 0;             /* 会话令牌：open/切 kind/切 tab/改筛选/close 都递增，旧回包按令牌丢弃 */
  var zuQdEpoch = null;        /* 已采纳账号 epoch；回包 epoch 不一致 → 丢弃、清账号数据、重取 */
  var zuQdTab = "overview";
  var zuQdData = null;
  var zuQdRec = null, zuQdSess = null, zuQdOv = null, zuQdHeat = null, zuQdDrill = null;
  var zuQdDrawerOn = false, zuQdDrawerRow = null;
  var zuQdLocateCaps = { locate: false, reason: "no_verified_navigation", grantSupported: false, sessionsGranted: null };
  var zuQdGrantBusy = false;
  var zuQdDebounce = 0, zuQdKeyBound = false;

  var ZU_QD_TOOL_LABELS = ["工具调用", "Tool calls", "ツール呼び出し", "Вызовы инструментов", "도구 호출"];
  var ZU_QD_TOOL_EXCLUDE = ["5 小时", "5 hours", "5 時間", "5 часов", "5시간", "每周", "Weekly", "週間", "Неделя", "주간"];


  /* ---------- 小助手（document/L/FATAL 全部守卫，切片沙箱可安全求值） ---------- */
  function zuQdL(zh, en) { return typeof L === "function" ? L(zh, en) : zh; }
  function zuQdDoc() { return typeof document !== "undefined" ? document : null; }
  function zuQdFail(where, e) {
    try { if (typeof FATAL !== "undefined" && FATAL) FATAL.quotaDetailErr = where + ": " + String((e && e.message) || e); } catch (e2) { }
  }
  function zuQdEl(tag, cls, text) {
    var el = zuQdDoc().createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = text;
    return el;
  }
  function zuQdIcon(name, size) {
    var wrap = zuQdEl("span");
    /* 统一图标工厂（specs/ui-design-system.md §5，全部线性图标的唯一出口）；尺寸取阶梯 12 / 14 / 16。
     * 切片沙箱里工厂缺席时留空占位（真机与拼接产物里工厂恒在） */
    wrap.innerHTML = typeof zuIcon === "function" ? zuIcon(name, size) : "";
    return wrap.firstChild || wrap;
  }
  function zuQdPrefsOf(io) {
    try {
      var p = io && typeof io.prefs === "function" ? io.prefs() : null;
      return p && typeof p === "object" ? p : null;
    } catch (e) { return null; }
  }
  function zuQdCall(io, name) {
    try { return io && typeof io[name] === "function" ? io[name] : null; } catch (e) { return null; }
  }
  function zuQdNum(v) { return ZuQuotaDetailCore.isNum(v) ? ZuQuotaDetailCore.fmtInt(v) : "—"; }
  function zuQdDash(s) { return s ? s : "—"; }
  function zuQdStatusBadge(status, reason) {
    var st = ZuQuotaDetailCore.statusText(status, "source");   /* 数据源状态：error = 获取失败（记录行的 error 是「失败」，同词不同义，core 拆表） */
    var rs = ZuQuotaDetailCore.reasonText(reason);
    var b = zuQdEl("span", "zu-qd-badge" + (status === "ready" ? "" : " zu-qd-badge-warn"), st.zh);
    if (rs.zh) { b.title = rs.zh; }
    return b;
  }
  function zuQdClearTimer() {
    if (zuQdDebounce) { try { clearTimeout(zuQdDebounce); } catch (e) { } zuQdDebounce = 0; }
  }

  /* ---------- 样式表（宿主 --color-* 语义变量 + 亮色回退；一次注入） ---------- */
  var ZU_QD_CSS =
    ".zu-qd-dlg{position:fixed;inset:0;z-index:var(--zu-ui-z-modal,2147483647);display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.45);-webkit-app-region:no-drag}" +
    ".zu-qd-card{position:relative;display:flex;flex-direction:column;width:min(820px,calc(100vw - 32px));max-height:min(85vh,calc(100dvh - 24px));background:var(--zu-ui-c-surface,var(--color-card,#1d1d1d));color:var(--zu-ui-c-text,var(--color-foreground,#fff));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:12px;box-shadow:var(--zu-ui-sh-popover,0 12px 36px rgba(0,0,0,.4));overflow:hidden;font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:var(--ui-font-size,14px);line-height:1.45}" +
    ".zu-qd-head{display:flex;align-items:center;gap:10px;padding:12px 14px 10px 16px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));flex:none}" +
    ".zu-qd-ico{width:30px;height:30px;border-radius:9px;display:flex;align-items:center;justify-content:center;flex:none;background:var(--color-surface-hover,rgba(255,255,255,.07));background:color-mix(in srgb,var(--zu-qd-accent,#8964e7) 20%,transparent);color:var(--zu-qd-accent,#8964e7)}" +
    ".zu-qd-ttw{min-width:0;flex:1 1 auto}" +
    ".zu-qd-tt{font-weight:600;font-size:calc(var(--ui-font-size,14px) + 1px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
    ".zu-qd-sub{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
    ".zu-qd-hbtn{appearance:none;border:none;background:none;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));min-width:28px;height:28px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0 4px;flex:none;font-size:calc(var(--ui-font-size,14px) - 2px);font-family:inherit}" +
    ".zu-qd-hbtn:hover{color:var(--zu-ui-c-text,var(--color-foreground,#fff));background:var(--color-surface-hover,rgba(255,255,255,.08))}" +
    ".zu-qd-hbtn[aria-busy=true]{opacity:.6;pointer-events:none}" +
    ".zu-qd-tabs{display:flex;gap:2px;padding:0 10px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));flex:none;flex-wrap:wrap}" +
    ".zu-qd-tab{appearance:none;border:none;background:none;padding:8px 10px 7px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));font-size:calc(var(--ui-font-size,14px) - 1px);font-family:inherit;cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-1px;white-space:nowrap}" +
    ".zu-qd-tab:hover{color:var(--zu-ui-c-text,var(--color-foreground,#fff))}" +
    ".zu-qd-tab[aria-selected=true]{color:var(--zu-ui-c-text,var(--color-foreground,#fff));font-weight:600;border-bottom-color:var(--zu-qd-accent,#8964e7)}" +
    ".zu-qd-body{flex:1 1 auto;min-height:0;overflow:auto;padding:14px 16px;container-type:inline-size;position:relative;scrollbar-width:thin}" +
    ".zu-qd-foot{flex:none;padding:7px 16px 9px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));font-size:calc(var(--ui-font-size,14px) - 3px)}" +
    ".zu-qd-card button{font-family:inherit}" +
    ".zu-qd-kpis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}" +
    ".zu-qd-kpi{min-width:0;background:var(--color-surface,rgba(255,255,255,.04));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:10px;padding:10px 12px}" +
    ".zu-qd-kpi-l{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));margin-bottom:3px}" +
    ".zu-qd-kpi-v{font-size:calc(var(--ui-font-size,14px) + 12px);font-weight:700;font-variant-numeric:tabular-nums;line-height:1.15;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
    ".zu-qd-kpi-s{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));margin-top:3px;font-variant-numeric:tabular-nums}" +
    ".zu-qd-bar{height:7px;border-radius:999px;background:var(--color-surface-hover,rgba(255,255,255,.08));overflow:hidden;margin-top:9px}" +
    ".zu-qd-bar i{display:block;height:100%;border-radius:999px;background:var(--zu-qd-accent,#8964e7)}" +
    ".zu-qd-bar.zu-qd-over i{background:var(--zu-ui-c-danger,var(--color-destructive,#ef4444))}" +
    ".zu-qd-meta{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:9px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));font-size:calc(var(--ui-font-size,14px) - 2px);font-variant-numeric:tabular-nums}" +
    ".zu-qd-badge{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:calc(var(--ui-font-size,14px) - 3px);border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af))}" +
    ".zu-qd-badge-warn{color:var(--zu-ui-c-danger,var(--color-destructive,#ef4444));border-color:var(--zu-ui-c-danger,var(--color-destructive,#ef4444))}" +
    ".zu-qd-sec{margin-top:14px}" +
    ".zu-qd-sec-t{font-weight:600;font-size:calc(var(--ui-font-size,14px) + 0px);margin-bottom:8px;display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}" +
    ".zu-qd-sec-n{font-weight:400;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af))}" +
    ".zu-qd-tb{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}" +
    ".zu-qd-in,.zu-qd-sel{appearance:none;background:var(--color-surface,rgba(255,255,255,.04));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:8px;color:var(--zu-ui-c-text,var(--color-foreground,#fff));font-size:calc(var(--ui-font-size,14px) - 2px);font-family:inherit;padding:5px 8px;min-width:0}" +
    ".zu-qd-in{flex:1 1 150px;max-width:260px}" +
    ".zu-qd-sel{max-width:150px}" +
    ".zu-qd-in:focus,.zu-qd-sel:focus,.zu-qd-btn:focus-visible{outline:1px solid var(--zu-qd-accent,#8964e7);outline-offset:1px}" +
    ".zu-qd-btn{appearance:none;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.16)));background:var(--color-surface,rgba(255,255,255,.04));color:var(--zu-ui-c-text,var(--color-foreground,#fff));border-radius:8px;padding:5px 10px;font-size:calc(var(--ui-font-size,14px) - 2px);cursor:pointer;display:inline-flex;align-items:center;gap:5px;min-height:26px;white-space:nowrap}" +
    ".zu-qd-btn:hover{background:var(--color-surface-hover,rgba(255,255,255,.09))}" +
    ".zu-qd-btn:disabled{opacity:.45;cursor:default;pointer-events:none}" +
    ".zu-qd-grid2{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:12px}" +
    ".zu-qd-panel{border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:10px;padding:10px 12px;min-width:0;background:var(--color-surface,rgba(255,255,255,.03))}" +
    ".zu-qd-chart{display:flex;align-items:flex-end;gap:2px;height:130px;padding-top:6px}" +
    ".zu-qd-col{flex:1 1 0;min-width:2px;height:100%;display:flex;align-items:flex-end;gap:1px}" +
    ".zu-qd-cbar{flex:1 1 0;min-width:1px;border-radius:2px 2px 0 0;background:var(--zu-qd-accent,#8964e7)}" +
    ".zu-qd-cbar.zu-qd-miss{background:none;border-bottom:2px dashed var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.25)));border-radius:0}" +
    ".zu-qd-xlab{display:flex;justify-content:space-between;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));font-size:calc(var(--ui-font-size,14px) - 3px);margin-top:5px;font-variant-numeric:tabular-nums}" +
    ".zu-qd-note{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));font-size:calc(var(--ui-font-size,14px) - 3px);margin-top:6px}" +
    ".zu-qd-cat{display:grid;grid-template-columns:minmax(60px,9em) minmax(0,1fr) auto;align-items:center;gap:8px;padding:4px 0;font-size:calc(var(--ui-font-size,14px) - 1px)}" +
    ".zu-qd-cat-t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}" +
    ".zu-qd-cat-bar{height:6px;border-radius:999px;background:var(--color-surface-hover,rgba(255,255,255,.08));overflow:hidden}" +
    ".zu-qd-cat-bar i{display:block;height:100%;border-radius:999px}" +
    ".zu-qd-cat-v{font-variant-numeric:tabular-nums;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));font-size:calc(var(--ui-font-size,14px) - 2px);min-width:34px;text-align:right}" +
    ".zu-qd-table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:calc(var(--ui-font-size,14px) - 1px)}" +
    /* 记录表列宽 = 内容宽度（em，随 --ui-font-size 缩放）+ 单元格左右内边距 16px；显式 border-box，不依赖宿主全局盒模型。
       真机实测（宿主字体 + tabular-nums，表字号 13px）：「11-30 13:35」78px ≈ 6em，定宽像素会截成「11-30 1…」 */
    ".zu-qd-table th,.zu-qd-table td{box-sizing:border-box}" +
    ".zu-qd-rtable th:nth-child(1){width:calc(6.3em + 16px)}.zu-qd-rtable th:nth-child(2){width:calc(6em + 16px)}.zu-qd-rtable th:nth-child(4){width:calc(2.1em + 16px)}.zu-qd-rtable th:nth-child(5){width:calc(3.1em + 16px)}.zu-qd-rtable th:nth-child(6){width:calc(9em + 16px)}.zu-qd-rtable th:nth-child(7){width:calc(3.7em + 16px)}.zu-qd-rtable th:nth-child(8){width:calc(2em + 42px)}" +
    ".zu-qd-dlg[data-zusage-qd-lang=\"en\"] .zu-qd-rtable th:nth-child(2){width:calc(6.5em + 16px)}.zu-qd-dlg[data-zusage-qd-lang=\"en\"] .zu-qd-rtable th:nth-child(4){width:calc(2.3em + 16px)}.zu-qd-dlg[data-zusage-qd-lang=\"en\"] .zu-qd-rtable th:nth-child(5){width:calc(5.2em + 16px)}.zu-qd-dlg[data-zusage-qd-lang=\"en\"] .zu-qd-rtable th:nth-child(7){width:calc(4.2em + 16px)}" +
    ".zu-qd-ctable th:nth-child(2),.zu-qd-ctable th:nth-child(3){width:calc(6em + 16px)}.zu-qd-ctable th:nth-child(4){width:calc(4.6em + 16px)}" +
    ".zu-qd-table th{position:sticky;top:-14px;background:var(--zu-ui-c-surface,var(--color-card,#1d1d1d));z-index:1;text-align:left;font-weight:500;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));padding:6px 8px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));white-space:nowrap}" +
    ".zu-qd-table td{padding:7px 8px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.07)));vertical-align:middle}" +
    ".zu-qd-table .zu-qd-nw,.zu-qd-table td.num{white-space:nowrap}.zu-qd-table td{overflow:hidden;text-overflow:ellipsis}" +
    ".zu-qd-table .zu-qd-ta{text-align:right}" +
    ".zu-qd-table .num,.zu-qd-rrow .num{font-variant-numeric:tabular-nums}" +
    ".zu-qd-rrow{cursor:pointer}" +
    ".zu-qd-rrow:hover td{background:var(--color-surface-hover,rgba(255,255,255,.05))}" +
    ".zu-qd-cell{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
    ".zu-qd-pgn{display:flex;align-items:center;gap:8px;margin-top:10px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));font-size:calc(var(--ui-font-size,14px) - 2px);flex-wrap:wrap;font-variant-numeric:tabular-nums}" +
    ".zu-qd-rank{display:grid;grid-template-columns:26px minmax(0,1fr) 150px auto;align-items:center;gap:10px;padding:7px 2px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.07)));cursor:pointer;font-size:calc(var(--ui-font-size,14px) - 1px)}" +
    ".zu-qd-rank:hover{background:var(--color-surface-hover,rgba(255,255,255,.05))}" +
    ".zu-qd-rank-i{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));font-variant-numeric:tabular-nums}" +
    ".zu-qd-rank-t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}" +
    ".zu-qd-rank-bar{height:6px;border-radius:999px;background:var(--color-surface-hover,rgba(255,255,255,.08));overflow:hidden}" +
    ".zu-qd-rank-bar i{display:block;height:100%;border-radius:999px;background:var(--zu-qd-accent,#8964e7)}" +
    ".zu-qd-rank-v{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));font-variant-numeric:tabular-nums;white-space:nowrap}" +
    ".zu-qd-drawer{position:absolute;top:0;right:0;bottom:0;width:min(340px,100%);background:var(--zu-ui-c-surface-alt,var(--color-popover,#20242e));border-left:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));box-shadow:var(--zu-ui-sh-popover,-8px 0 24px rgba(0,0,0,.3));z-index:6;overflow:auto;padding:14px 16px}" +
    ".zu-qd-drawer h3{margin:0 0 10px;font-size:calc(var(--ui-font-size,14px) + 0px);display:flex;align-items:center;justify-content:space-between;gap:8px}" +
    ".zu-qd-kv{display:grid;grid-template-columns:84px minmax(0,1fr);gap:4px 10px;font-size:calc(var(--ui-font-size,14px) - 2px);margin-bottom:12px}" +
    ".zu-qd-kv .k{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af))}" +
    ".zu-qd-kv .v{min-width:0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}" +
    ".zu-qd-heat-w{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px}" +
    ".zu-qd-hd{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));font-size:calc(var(--ui-font-size,14px) - 3px);text-align:center;padding-bottom:2px}" +
    ".zu-qd-hc{min-height:46px;border-radius:7px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));padding:3px 5px;font-size:calc(var(--ui-font-size,14px) - 3px);position:relative;display:flex;flex-direction:column;justify-content:space-between;font-variant-numeric:tabular-nums}" +
    ".zu-qd-hc .d{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af))}" +
    ".zu-qd-hc .v{font-weight:600;font-size:calc(var(--ui-font-size,14px) - 1px)}" +
    ".zu-qd-hc.zu-qd-hmiss{border-style:dashed;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af))}" +
    ".zu-qd-hc.zu-qd-hanom{border-color:var(--zu-ui-c-danger,var(--color-destructive,#ef4444));border-width:1.5px}" +
    ".zu-qd-hc.zu-qd-hpart::after{content:'';position:absolute;top:0;right:0;border-style:solid;border-width:0 7px 7px 0;border-color:transparent var(--zu-qd-accent,#8964e7) transparent transparent;border-radius:0 6px 0 0}" +
    ".zu-qd-empty{padding:28px 12px;text-align:center;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));font-size:calc(var(--ui-font-size,14px) - 1px)}" +
    ".zu-qd-empty .zu-qd-btn{margin-top:10px}" +
    ".zu-qd-skel{height:12px;border-radius:6px;background:var(--color-surface-hover,rgba(255,255,255,.08));animation:zu-qd-pulse 1.4s ease-in-out infinite}" +
    "@keyframes zu-qd-pulse{0%,100%{opacity:.55}50%{opacity:1}}" +
    ".zu-qd-entries{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}" +
    ".zu-qd-entry{appearance:none;border:1px solid transparent;background:none;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));display:inline-flex;align-items:center;gap:4px;min-height:24px;padding:2px 8px;border-radius:7px;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.2;cursor:pointer;white-space:nowrap;font-variant-numeric:tabular-nums}" +
    ".zu-qd-entry:hover{color:var(--zu-ui-c-text,var(--color-foreground,#fff));background:var(--color-surface-hover,rgba(255,255,255,.08))}" +
    ".zu-qd-entry:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,#57c8ff));outline-offset:1px;color:var(--zu-ui-c-text,var(--color-foreground,#fff))}" +
    ".zu-qd-entry .zu-qd-entry-t{white-space:nowrap}" +
    ".zu-qd-crumb{display:flex;align-items:center;gap:8px;margin-bottom:8px;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));flex-wrap:wrap}" +
    /* 范围控件（§9）：下拉 + 自定义起止日期；原因提示独占一行 */
    ".zu-qd-rangectl{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;max-width:100%}" +
    ".zu-qd-date{padding:5px 6px;max-width:10em}" +
    ".zu-qd-date[hidden],.zu-qd-date-sep[hidden],.zu-qd-range-hint[hidden]{display:none}" +
    ".zu-qd-date::-webkit-calendar-picker-indicator{display:inline-block;cursor:pointer;opacity:.75}" +   /* 基础输入框的 appearance:none 会把日历图标藏掉，这里显式放回 */
    ".zu-qd-date-sep{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af))}" +
    ".zu-qd-range-hint{flex-basis:100%;color:var(--zu-ui-c-danger,var(--color-destructive,#ef4444));font-size:calc(var(--ui-font-size,14px) - 2px)}" +
    ".zu-qd-days{display:flex;flex-direction:column;gap:2px;max-height:280px;overflow:auto}" +
    ".zu-qd-day-h{display:grid;grid-template-columns:minmax(0,1fr) 84px 84px;gap:10px;padding:2px 8px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));font-size:calc(var(--ui-font-size,14px) - 2px)}" +
    ".zu-qd-day-h span:nth-child(n+2){text-align:right}" +
    ".zu-qd-day{display:grid;grid-template-columns:minmax(0,1fr) 84px 84px;align-items:center;gap:10px;width:100%;appearance:none;border:none;background:none;color:inherit;font:inherit;text-align:left;padding:6px 8px;border-radius:8px;cursor:pointer}" +
    ".zu-qd-day:hover{background:var(--color-surface-hover,rgba(255,255,255,.08))}" +
    ".zu-qd-day-open{background:var(--color-surface,rgba(255,255,255,.04))}" +
    ".zu-qd-day>.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}" +
    ".zu-qd-day-d{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}" +
    ".zu-qd-day-x{padding:2px 8px 8px 20px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.07)))}" +
    ".zu-qd-day-c{display:grid;grid-template-columns:minmax(0,1fr) 84px 84px;gap:10px;padding:3px 8px;font-size:calc(var(--ui-font-size,14px) - 2px)}" +
    ".zu-qd-day-c .num{text-align:right;font-variant-numeric:tabular-nums}" +
    ".zu-qd-tag{display:inline-block;margin-left:6px;padding:0 5px;border-radius:999px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.16)));font-size:calc(var(--ui-font-size,14px) - 4px);line-height:1.5}" +
    ".zu-qd-src{margin-top:10px;font-size:calc(var(--ui-font-size,14px) - 2px)}" +
    ".zu-qd-src summary{cursor:pointer;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af))}" +
    ".zu-qd-src .zu-qd-kv{margin-top:8px}" +
    "@container (max-width:759px){.zu-qd-grid2{grid-template-columns:minmax(0,1fr)}.zu-qd-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}.zu-qd-hide-m{display:none}.zu-qd-rank{grid-template-columns:22px minmax(0,1fr) 90px auto}}" +
    "@container (max-width:519px){.zu-qd-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.zu-qd-tabs{overflow-x:auto;flex-wrap:nowrap;scrollbar-width:thin}.zu-qd-hide-s{display:none}.zu-qd-rrow-s,.zu-qd-rrow-d{display:block}.zu-qd-drawer{width:100%;border-left:none}.zu-qd-heat-w{gap:2px}.zu-qd-hc{min-height:38px;padding:2px 3px}}" +
    /* 记录表的列表化阈值同样用 em（容器查询的 em 按查询容器字号解析，真机实测成立）：正文区放不下会话列就转列表 */
    "@container (max-width:35.5em){.zu-qd-rtable thead{display:none}.zu-qd-rtable tbody{display:block}" +
    ".zu-qd-rtable tr{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:'time act' 'tool act' 'sess sess';column-gap:10px;row-gap:3px;padding:9px 0;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.07)))}" +
    ".zu-qd-rtable tr>td{display:block;border:0;padding:0;white-space:normal;overflow:hidden;text-overflow:ellipsis;min-width:0}" +
    ".zu-qd-rtable tr>td:nth-child(1){grid-area:time;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));font-size:calc(var(--ui-font-size,14px) - 2px)}" +
    ".zu-qd-rtable tr>td:nth-child(2){grid-area:tool}.zu-qd-rtable tr>td:nth-child(3){grid-area:sess}.zu-qd-rtable tr>td:last-child{grid-area:act;align-self:center;text-align:right}" +
    ".zu-qd-rtable tr>td:nth-child(n+4):not(:last-child){display:none}" +
    ".zu-qd-ctable th:nth-child(2),.zu-qd-ctable th:nth-child(3),.zu-qd-ctable th:nth-child(4){width:auto}.zu-qd-ctable .zu-qd-cell{white-space:normal}}" +
    "@media (prefers-reduced-motion:reduce){.zu-qd-skel{animation:none}.zu-qd-dlg,.zu-qd-card,.zu-qd-drawer{transition:none}}";

  function zuQdEnsureStyle() {
    var doc = zuQdDoc();
    if (!doc) return;
    /* 设计 Token 样式表（.zu-ui-style，每 document 一份，幂等）：弹框里的层级 / 阴影 Token 依赖它，
     * 正常由实例创建时注入，这里兜底保证先于弹框存在 */
    try { if (typeof zuUiEnsureStyle === "function") zuUiEnsureStyle(doc); } catch (e) { }
    if (zuQdStyleEl && zuQdStyleEl.isConnected) return;
    try {
      var prev = typeof doc.getElementById === "function" ? doc.getElementById("zu-qd-style") : null;
      if (prev) { zuQdStyleEl = prev; return; }
      var st = doc.createElement("style");
      st.id = "zu-qd-style";
      st.textContent = ZU_QD_CSS;
      (doc.head || doc.body).appendChild(st);
      zuQdStyleEl = st;
    } catch (e) { zuQdFail("style", e); }
  }

  /* ==================== 入口按钮（§9 挂载） ==================== */

  function zuQdContains(root, el) { try { return !!(root && root.contains && root.contains(el)); } catch (e) { return false; } }
  function zuQdByClass(nodes, cls) {
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var cl = nodes[i].classList;
      if (cl && cl.contains && cl.contains(cls)) out.push(nodes[i]);
    }
    return out;
  }
  function zuQdLabelRow(block, span) {
    var p = span.parentElement;
    while (p && p !== block) {
      var cl = p.classList;
      if (cl && cl.contains && cl.contains("flex")) return p;
      p = p.parentElement;
    }
    return null;
  }
  function zuQdHasTrack(block) {
    var divs;
    try { divs = block.querySelectorAll("div"); } catch (e) { return false; }
    for (var i = 0; i < divs.length; i++) {
      var cl = divs[i].classList;
      if (cl && cl.contains && cl.contains("rounded-full") && cl.contains("overflow-hidden")) return true;
    }
    return false;
  }
  function zuQdFindMcpMeter(sectionEl) {
    var m = null;
    try { m = sectionEl.querySelector("[data-context-mcp-usage]"); } catch (e) { return null; }
    if (!m || !sectionEl.contains(m)) return null;
    var info = null;
    try { info = m.querySelector("[data-context-mcp-info]"); } catch (e) { }
    if (!info) return null;   /* ⓘ 佐证缺失：fail-closed 不挂 */
    var row = info.parentElement;
    while (row && row !== m) {
      var cl = row.classList;
      if (cl && cl.contains && cl.contains("flex")) break;
      row = row.parentElement;
    }
    return { meter: m, row: row && row !== m ? row : m };
  }
  function zuQdFindToolMeter(sectionEl, mcpFound) {
    var blocks;
    try { blocks = sectionEl.querySelectorAll("div"); } catch (e) { return null; }
    /* 真机 4.0.0：MCP 格父节点就是 meter 网格；有 MCP 锚时工具格必须是同一网格的子节点 */
    var grid = mcpFound && mcpFound.meter && mcpFound.meter.parentElement ? mcpFound.meter.parentElement : null;
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i], cl = b.classList;
      if (!cl || !cl.contains || !cl.contains("space-y-1.5") || !cl.contains("min-w-0")) continue;
      if (mcpFound && (b === mcpFound.meter || zuQdContains(mcpFound.meter, b) || zuQdContains(b, mcpFound.meter))) continue;
      if (grid && b.parentElement !== grid) continue;
      var spans;
      try { spans = b.querySelectorAll("span"); } catch (e) { continue; }
      var label = null;
      for (var j = 0; j < spans.length; j++) {
        var scl = spans[j].classList;
        if (!scl || !scl.contains || !scl.contains("text-foreground-subtle")) continue;
        var t = String(spans[j].textContent || "").replace(/^\s+|\s+$/g, "");
        if (ZU_QD_TOOL_EXCLUDE.indexOf(t) >= 0) continue;      /* 5 小时 / 每周 等显式排除 */
        if (ZU_QD_TOOL_LABELS.indexOf(t) >= 0) { label = spans[j]; break; }
      }
      if (!label) continue;
      if (!zuQdHasTrack(b)) continue;                          /* 进度条结构佐证 */
      var row = zuQdLabelRow(b, label);
      if (!row) continue;
      return { meter: b, row: row };
    }
    return null;
  }
  /* 入口位置（v514 真机定案）：挂在「剩余额度」段末尾的独立一行，两个文字按钮，排在两格进度条下方。
   * 实测每格只有 88–93px：MCP 格的标签加 ⓘ 已占满 87px，图标塞进标签行会把宿主标签挤成「ZCode M…」；
   * 加宽宿主浮层又要改原生排版。段内独立一行不动任何原生节点，任何浮层宽度下都稳定。
   * 两格的识别仍是挂载闸：认不出对应格就不出对应入口；两格都认不出整行不挂。 */
  function zuQdEntriesRow(sectionEl, io, need) {
    var row = null;
    try {
      var rows = sectionEl.querySelectorAll('[data-zusage-qd="entries"]');
      for (var i = 0; i < rows.length; i++) if (rows[i].__zuQdIo === io) { row = rows[i]; break; }
    } catch (e) { }
    if (!need) {
      if (row && row.parentElement) { try { row.parentElement.removeChild(row); } catch (e2) { } }
      return null;
    }
    if (row && row.parentElement === sectionEl) return row; /* 幂等：已挂不重建 */
    if (row && row.parentElement) { try { row.parentElement.removeChild(row); } catch (e3) { } }
    row = zuQdEl("div", "zu-qd-entries");
    row.setAttribute("data-zusage-qd", "entries");
    row.__zuQdIo = io;
    sectionEl.appendChild(row);
    return row;
  }
  function zuQdMountEntry(row, kind, io) {
    var exist = null;
    try { exist = row.querySelector('button[data-zusage-qd="' + kind + '"]'); } catch (e) { }
    if (exist) {
      try { exist.__zuQdIo = io; } catch (e) { }
      return;                                                  /* 幂等：已挂不重建 */
    }
    var btn = zuQdEl("button", "zu-qd-entry");
    btn.type = "button";
    btn.setAttribute("data-zusage-qd", kind);
    var lab = kind === "mcp" ? zuQdL("查看 ZCode MCP 消耗明细", "ZCode MCP usage details") : zuQdL("查看工具调用消耗明细", "Tool call usage details");
    btn.setAttribute("aria-label", lab);
    btn.setAttribute("title", lab);
    btn.__zuQdIo = io;
    btn.__zuQdKind = kind;
    btn.appendChild(zuQdIcon("list", 12));
    btn.appendChild(zuQdEl("span", "zu-qd-entry-t", kind === "mcp" ? zuQdL("MCP 明细", "MCP details") : zuQdL("工具调用明细", "Tool call details")));
    btn.addEventListener("click", function (ev) {
      try { ev.stopPropagation(); } catch (e) { }
      try { ev.preventDefault(); } catch (e) { }
      var f = null;
      try { f = (typeof window !== "undefined" && window.__zusageQuotaDetail) ? window.__zusageQuotaDetail.open : null; } catch (e) { }
      if (typeof f === "function") f(btn.__zuQdKind, btn.__zuQdIo);
    });
    row.appendChild(btn);
  }
  function zuQdRemoveEntry(row, kind, io) {
    var btns = [];
    try { btns = row.querySelectorAll('button[data-zusage-qd="' + kind + '"]'); } catch (e) { }
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (io && b.__zuQdIo && b.__zuQdIo !== io) continue;     /* 只动本实例的按钮 */
      try { if (b.parentElement) b.parentElement.removeChild(b); } catch (e) { }
    }
    if (zuQdOpen && zuQdKind === kind && (!io || zuQdIo === io)) zuQdClose();   /* 该 kind 的入口已关：弹框一并关 */
  }
  function zuQdSyncEntries(sectionEl, io) {
    var doc = zuQdDoc();
    if (!doc || !doc.body) return;
    if (typeof stale === "function" && stale()) return;        /* 热更旧代：不再对账 */
    try { if (typeof window !== "undefined") window.__zusageQuotaDetail = ZuQuotaDetail; } catch (e) { }
    if (!sectionEl || typeof sectionEl.querySelectorAll !== "function") return;
    zuQdEnsureStyle();                                        /* 入口样式与弹框共用一个样式节点：弹框从未打开过时也必须先注入（真机实证：缺样式时按钮无样式） */
    var prefs = zuQdPrefsOf(io);
    var usable = !!(io && typeof io.canUse === "function" && io.canUse() && prefs && prefs.supported);
    var mcpMeter = usable ? zuQdFindMcpMeter(sectionEl) : null;          /* MCP 格在不在（识别闸与 pref 分开：闸不过不出入口） */
    var toolMeter = usable ? zuQdFindToolMeter(sectionEl, mcpMeter) : null;
    var mcp = mcpMeter && prefs.mcp !== false;
    var tool = toolMeter && prefs.tool !== false;
    var row = zuQdEntriesRow(sectionEl, io, !!(mcp || tool));
    if (!row) {
      if (zuQdOpen && zuQdIo === io) zuQdClose();              /* 两个入口都没了（能力撤回 / 两格都认不出）：弹框一并关 */
      return;
    }
    if (tool) zuQdMountEntry(row, "tool", io); else zuQdRemoveEntry(row, "tool", io);
    if (mcp) zuQdMountEntry(row, "mcp", io); else zuQdRemoveEntry(row, "mcp", io);
    if (!row.children.length) { try { if (row.parentElement) row.parentElement.removeChild(row); } catch (e) { } }
  }

  /* ==================== 弹框骨架与渲染 ==================== */

  function zuQdBuildShell() {
    var doc = zuQdDoc();
    zuQdRoot = zuQdEl("div", "zu-qd-dlg");
    zuQdRoot.setAttribute("role", "dialog");
    zuQdRoot.setAttribute("aria-modal", "true");
    zuQdRoot.setAttribute("aria-labelledby", "zu-qd-title");
    zuQdRoot.setAttribute("data-zusage-qd-lang", zuQdL("zh", "en"));   /* 英文词更长：记录表按语言加宽三列 */
    try { zuQdRoot.style.setProperty("-webkit-app-region", "no-drag"); } catch (e) { }
    zuQdRoot.addEventListener("mousedown", function (e) {
      if (e.target === zuQdRoot) zuQdClose();                  /* 遮罩点击关闭 */
    });
    zuQdCard = zuQdEl("div", "zu-qd-card");
    zuQdRoot.appendChild(zuQdCard);
    doc.body.appendChild(zuQdRoot);
  }
  function zuQdTabDefs() {
    var prefs = zuQdPrefsOf(zuQdIo) || {};
    var defs = [
      { id: "overview", zh: "额度概览", en: "Overview" },
      { id: "records", zh: "调用记录", en: "Records" },
      { id: "sessions", zh: "会话分析", en: "Sessions" }
    ];
    if (zuQdKind === "tool") {
      if (prefs.compare !== false) defs.push({ id: "compare", zh: "数据对照", en: "Compare" });
    } else {
      defs.push({ id: "history", zh: "额度历史", en: "Quota history" });
    }
    return defs;
  }
  function zuQdRender() {
    var doc = zuQdDoc();
    if (!doc || !zuQdCard) return;
    var accentC = ZuQuotaDetailCore.accent(zuQdKind);
    try { zuQdCard.style.setProperty("--zu-qd-accent", accentC); } catch (e) { }
    while (zuQdCard.firstChild) zuQdCard.removeChild(zuQdCard.firstChild);
    var refs = { tabBtns: [] };

    /* header */
    var head = zuQdEl("div", "zu-qd-head");
    var ico = zuQdEl("div", "zu-qd-ico");
    ico.appendChild(zuQdIcon(zuQdKind === "mcp" ? "blocks" : "wrench", 16));
    head.appendChild(ico);
    var ttw = zuQdEl("div", "zu-qd-ttw");
    var tt = zuQdEl("div", "zu-qd-tt", zuQdKind === "mcp" ? zuQdL("ZCode MCP 消耗明细", "ZCode MCP usage") : zuQdL("工具调用消耗明细", "Tool call usage"));
    tt.id = "zu-qd-title";
    ttw.appendChild(tt);
    var subTxt = "";
    try {
      var qv = zuQdCall(zuQdIo, "quota") ? zuQdIo.quota() : null;
      var plan = qv && qv.toolDetail && qv.toolDetail.plan && qv.toolDetail.plan.productName ? String(qv.toolDetail.plan.productName) : "";
      subTxt = zuQdKind === "mcp" ? zuQdL("ZCode 官方插件 · 账号", "ZCode official plugins · account") : (plan ? plan + " · " + zuQdL("账号", "account") : zuQdL("账号套餐 · 次数", "Plan quota · calls"));
    } catch (e) { }
    ttw.appendChild(zuQdEl("div", "zu-qd-sub", subTxt));
    refs.sub = ttw.lastChild;
    head.appendChild(ttw);
    var rf = zuQdEl("button", "zu-qd-hbtn");
    rf.type = "button";
    rf.setAttribute("aria-label", zuQdL("刷新", "Refresh"));
    rf.setAttribute("title", zuQdL("刷新", "Refresh"));
    rf.appendChild(zuQdIcon("refresh", 14));
    rf.addEventListener("click", function () {
      rf.setAttribute("aria-busy", "true");
      zuQdLoadTab(true);
    });
    refs.refresh = rf;
    head.appendChild(rf);
    var xb = zuQdEl("button", "zu-qd-hbtn");
    xb.type = "button";
    xb.setAttribute("aria-label", zuQdL("关闭", "Close"));
    xb.setAttribute("title", zuQdL("关闭", "Close"));
    xb.appendChild(zuQdIcon("x", 14));
    xb.addEventListener("click", function () { zuQdClose(); });
    refs.close = xb;
    head.appendChild(xb);
    zuQdCard.appendChild(head);

    /* tabs */
    var defs = zuQdTabDefs();
    var tabs = zuQdEl("div", "zu-qd-tabs");
    tabs.setAttribute("role", "tablist");
    for (var i = 0; i < defs.length; i++) {
      (function (d) {
        var tb = zuQdEl("button", "zu-qd-tab", zuQdL(d.zh, d.en));
        tb.type = "button";
        tb.setAttribute("role", "tab");
        tb.setAttribute("data-zusage-qd-tab", d.id);
        tb.setAttribute("aria-selected", zuQdTab === d.id ? "true" : "false");
        if (zuQdTab !== d.id) tb.setAttribute("tabindex", "-1");
        tb.addEventListener("click", function () { zuQdSwitchTab(d.id); });
        tabs.appendChild(tb);
        refs.tabBtns.push(tb);
      })(defs[i]);
    }
    refs.tabs = tabs;
    zuQdCard.appendChild(tabs);

    /* 正文区 + foot */
    var host = zuQdEl("div", "zu-qd-body");
    host.setAttribute("role", "tabpanel");
    refs.body = host;
    zuQdCard.appendChild(host);
    zuQdCard.appendChild(zuQdEl("div", "zu-qd-foot", zuQdKind === "mcp"
      ? zuQdL("服务端：官方 MCP 当日额度 · 本机：当前设备调用记录 · 本机分类不是实际扣减", "Server: official MCP daily quota · Local: this device's calls · Local categories are not actual deductions")
      : zuQdL("服务端：账号套餐额度 · 本机：当前设备调用记录 · 两端账号关联未验证，仅并排参考", "Server: account plan quota · Local: this device's calls · Linkage unverified, side-by-side only")));
    zuQdRefs = refs;
    zuQdDrawerOn = false;
    zuQdDrawerRow = null;
    zuQdRenderTab(host);
  }
  function zuQdRepaint() {
    if (!zuQdOpen || !zuQdRefs || !zuQdRefs.body) return;
    var host = zuQdRefs.body;
    var st = 0;
    try { st = host.scrollTop; } catch (e) { }
    /* 焦点保持（如搜索框输入中被回包重绘）：记录焦点标记与光标位，重建后归还 */
    var focusTag = null, caret = 0;
    try {
      var ae = zuQdDoc().activeElement;
      if (ae && host.contains(ae) && ae.getAttribute) {
        focusTag = ae.getAttribute("data-zusage-qd-focus");
        if (typeof ae.selectionStart === "number") caret = ae.selectionStart;
      }
    } catch (e) { }
    while (host.firstChild) host.removeChild(host.firstChild);
    zuQdRenderTab(host);
    try { host.scrollTop = st; } catch (e) { }
    try { if (zuQdRefs && zuQdRefs.refresh) zuQdRefs.refresh.removeAttribute("aria-busy"); } catch (e) { }
    if (focusTag) {
      var target = null;
      (function walk(n) {
        if (target || !n || !n.children) return;
        for (var i = 0; i < n.children.length; i++) {
          var c = n.children[i];
          if (c.getAttribute && c.getAttribute("data-zusage-qd-focus") === focusTag) { target = c; return; }
          walk(c);
        }
      })(host);
      if (target) {
        try { target.focus(); if (typeof target.setSelectionRange === "function") target.setSelectionRange(caret, caret); } catch (e) { }
      }
    }
  }
  function zuQdSwitchTab(id) {
    if (!zuQdOpen || id === zuQdTab) {
      if (zuQdRefs && zuQdRefs.tabBtns) {                      /* 同 Tab：仅回填选中态 */
        for (var i = 0; i < zuQdRefs.tabBtns.length; i++) {
          var b = zuQdRefs.tabBtns[i];
          var on = b.getAttribute && b.getAttribute("data-zusage-qd-tab") === id;
          b.setAttribute("aria-selected", on ? "true" : "false");
        }
      }
      return;
    }
    zuQdTab = id;
    zuQdSeq++;                                                 /* 切 Tab 作废在途回包 */
    zuQdDrawerClose();
    zuQdRender();
    zuQdLoadTab(false);
  }
  function zuQdSkel(host, lines) {
    var w = zuQdEl("div", "zu-qd-sec");
    for (var i = 0; i < (lines || 3); i++) {
      var s = zuQdEl("div", "zu-qd-skel");
      s.style.marginBottom = "8px";
      try { s.style.width = (88 - i * 17) + "%"; } catch (e) { }
      w.appendChild(s);
    }
    host.appendChild(w);
  }
  function zuQdNoteLine(host, text) {
    host.appendChild(zuQdEl("div", "zu-qd-sec", "")).appendChild(zuQdEl("div", "zu-qd-note", text));
  }
  function zuQdRenderTab(host) {
    if (zuQdTab === "records") return zuQdRenderRecords(host);
    if (zuQdTab === "sessions") return zuQdRenderSessions(host);
    if (zuQdTab === "compare") return zuQdRenderCompare(host);
    if (zuQdTab === "history") return zuQdRenderHistory(host);
    return zuQdRenderOverview(host);
  }

  /* ---------- 通用小组件 ---------- */
  function zuQdKpis(items) {
    var g = zuQdEl("div", "zu-qd-kpis");
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var k = zuQdEl("div", "zu-qd-kpi");
      k.appendChild(zuQdEl("div", "zu-qd-kpi-l", it.label));
      k.appendChild(zuQdEl("div", "zu-qd-kpi-v", it.value == null ? "—" : String(it.value)));
      if (it.sub) k.appendChild(zuQdEl("div", "zu-qd-kpi-s", it.sub));
      g.appendChild(k);
    }
    return g;
  }
  function zuQdRangeSel(value, onChange) {
    var s = zuQdEl("select", "zu-qd-sel");
    var opts = [
      ["today", zuQdL("今日", "Today")],
      ["7d", zuQdL("近 7 天", "Last 7 days")],
      ["30d", zuQdL("近 30 天", "Last 30 days")]
    ];
    for (var i = 0; i < opts.length; i++) {
      var o = zuQdEl("option", "", opts[i][1]);
      o.value = opts[i][0];
      s.appendChild(o);
    }
    try { s.value = value; } catch (e) { }
    s.addEventListener("change", function () { onChange(s.value); });
    return s;
  }
  function zuQdWin(st) { return ZuQuotaDetailCore.rangeWindow(st.range, Date.now(), st.custom); }   /* 三个页签各记自己的范围 + 自定义起止 */
  /* 趋势图标题随范围走（原先写死「近 30 天汇总」，选今日 / 近 7 天 / 自定义时都错） */
  function zuQdRangeLabel(st) {
    if (st.range === "today") return zuQdL("今日按小时汇总", "Today, hourly");
    if (st.range === "7d") return zuQdL("近 7 天汇总", "Last 7 days");
    if (st.range === "custom" && st.custom) return ZuQuotaDetailCore.dateInputValue(st.custom.fromMs) + " " + zuQdL("至", "to") + " " + ZuQuotaDetailCore.dateInputValue(st.custom.toMs - 1) + zuQdL(" 汇总", "");
    return zuQdL("近 30 天汇总", "Last 30 days");
  }
  function zuQdHistPayload(st, force) {
    var win = zuQdWin(st);
    var p = { range: win.key, force: force === true };
    if (win.key === "custom") { p.fromMs = win.fromMs; p.toMs = win.toMs; }   /* 自定义：带本机日界，主进程重新对齐（§4） */
    return p;
  }
  /* 范围控件（§9）：下拉 + 选中「自定义」后的起止日期。st.range / st.custom / st.dateErr 是唯一真值；改动一律经 onChange
     触发重取与重绘。日期为空 / 结束早于开始 / 超过 30 天时不重取，把原因和原样输入记进 st.dateErr，只在控件旁给原因，旧数据保留。
     未改好的输入必须活过重绘：重绘会按状态重建控件，上一轮请求的迟到回包随时可能触发重绘。 */
  function zuQdRangeHintText(code) {
    return code === "order" ? zuQdL("结束日期不能早于开始日期", "End date is before start date")
      : code === "too_long" ? zuQdL("最多 30 天，请缩小范围", "Up to 30 days; narrow the range")
      : zuQdL("请选择开始和结束日期", "Pick a start and end date");
  }
  function zuQdRangeCtl(st, onChange) {
    var wrap = zuQdEl("span", "zu-qd-rangectl");
    var sel = zuQdRangeSel(st.range, function (v) {
      st.dateErr = null;
      if (v === "custom") {
        if (!st.custom) {   /* 默认沿用切换前那个范围（「全部」没有起点，按近 30 天） */
          var w = ZuQuotaDetailCore.rangeWindow(st.range === "all" ? "30d" : st.range, Date.now());
          st.custom = { fromMs: w.fromMs, toMs: w.toMs };
        }
      } else st.custom = null;
      onChange(v);
      zuQdRepaint();                                        /* 立刻重绘出加载态与新范围；否则要等第一条回包，期间图表还是旧范围 */
    });
    sel.setAttribute("data-zusage-qd-focus", "qd-range");   /* 重绘后焦点留在原控件，键盘连续操作不丢焦点 */
    var opt = zuQdEl("option", "", zuQdL("自定义…", "Custom…")); opt.value = "custom"; sel.appendChild(opt);
    try { sel.value = st.range; } catch (e) { }
    var fromIn = zuQdEl("input", "zu-qd-in zu-qd-date"), toIn = zuQdEl("input", "zu-qd-in zu-qd-date");
    fromIn.type = "date"; toIn.type = "date";
    fromIn.setAttribute("aria-label", zuQdL("开始日期", "Start date"));
    toIn.setAttribute("aria-label", zuQdL("结束日期", "End date"));
    fromIn.setAttribute("data-zusage-qd-focus", "qd-date-from");
    toIn.setAttribute("data-zusage-qd-focus", "qd-date-to");
    var hint = zuQdEl("span", "zu-qd-range-hint");
    hint.setAttribute("role", "status");
    hint.hidden = true;
    var paint = function () {
      var on = st.range === "custom", c = st.custom, err = on ? st.dateErr : null;
      fromIn.hidden = !on; toIn.hidden = !on; sepEl.hidden = !on;   /* 分隔符跟日期框一起显隐：否则预设范围旁会孤零零留一个「–」 */
      if (err) {                                             /* 重绘后把没改好的输入和原因原样放回 */
        fromIn.value = err.from; toIn.value = err.to;
        hint.textContent = zuQdRangeHintText(err.error);
        hint.hidden = false;
        return;
      }
      hint.hidden = true;
      if (on && c) { fromIn.value = ZuQuotaDetailCore.dateInputValue(c.fromMs); toIn.value = ZuQuotaDetailCore.dateInputValue(c.toMs - 1); }
    };
    var apply = function () {
      if (st.range !== "custom") return;                  /* 日期框只在「自定义」下生效：没选中时它们是隐藏的，任何 change 都不该切范围 */
      var r = ZuQuotaDetailCore.customFromInputs(fromIn.value, toIn.value);
      if (r.error) {
        st.dateErr = { error: r.error, from: fromIn.value, to: toIn.value };
        paint();
        return;
      }
      st.dateErr = null;
      st.custom = { fromMs: r.win.fromMs, toMs: r.win.toMs };
      onChange("custom");
      zuQdRepaint();
    };
    fromIn.addEventListener("change", apply);
    toIn.addEventListener("change", apply);
    wrap.appendChild(sel);
    var sepEl = zuQdEl("span", "zu-qd-date-sep", "–");
    wrap.appendChild(fromIn);
    wrap.appendChild(sepEl);
    wrap.appendChild(toIn);
    wrap.appendChild(hint);
    paint();
    wrap.select = sel;
    return wrap;
  }
  function zuQdCatRow(meta, count, max, unitZh, unitEn) {
    var row = zuQdEl("div", "zu-qd-cat");
    row.appendChild(zuQdEl("div", "zu-qd-cat-t", zuQdL(meta.zh, meta.en)));
    var bar = zuQdEl("div", "zu-qd-cat-bar");
    var i = zuQdEl("i");
    if (ZuQuotaDetailCore.isNum(count) && max > 0) {
      i.style.width = Math.max(2, Math.round(count / max * 100)) + "%";
      i.style.background = meta.color;
    }
    bar.appendChild(i);
    row.appendChild(bar);
    row.appendChild(zuQdEl("div", "zu-qd-cat-v", (ZuQuotaDetailCore.isNum(count) ? ZuQuotaDetailCore.fmtInt(count) : "—") + " " + zuQdL(unitZh || "次", unitEn || " calls")));
    return row;
  }
  function zuQdBarTitle(xLabel, xMs, seriesName, v, srcLabel, unit) {
    var when = xMs ? ZuQuotaDetailCore.fmtDT(xMs) : (xLabel || "");
    var val = v === null || v === undefined ? zuQdL("缺失", "Missing") : ZuQuotaDetailCore.fmtInt(v) + " " + zuQdL("次", "calls");
    return (when ? when + " · " : "") + (seriesName || "") + " " + val + (srcLabel ? " · " + srcLabel : "") + (unit && unit !== "calls" ? " (" + unit + ")" : "");
  }
  /* 竖向趋势柱状图：series = [{name, color, values, src}]；null → 虚线缺柱 */
  function zuQdTrendChart(xTime, xStartMs, series) {
    var wrap = zuQdEl("div", "zu-qd-panel");
    var n = Array.isArray(xTime) ? xTime.length : 0;
    var max = 0, any = false;
    for (var s = 0; s < series.length; s++) {
      var vals = series[s].values || [];
      for (var i = 0; i < vals.length; i++) if (ZuQuotaDetailCore.isNum(vals[i])) { max = Math.max(max, vals[i]); any = true; }
    }
    var chart = zuQdEl("div", "zu-qd-chart");
    if (!n || !any) {
      chart.appendChild(zuQdEl("div", "zu-qd-empty", zuQdL("该范围暂无观测数据", "No observations in this range")));
      wrap.appendChild(chart);
      return wrap;
    }
    for (var x = 0; x < n; x++) {
      var col = zuQdEl("div", "zu-qd-col");
      for (var s2 = 0; s2 < series.length; s2++) {
        var v = series[s2].values ? series[s2].values[x] : null;
        var bar = zuQdEl("div", "zu-qd-cbar" + (ZuQuotaDetailCore.isNum(v) ? "" : " zu-qd-miss"));
        if (ZuQuotaDetailCore.isNum(v)) {
          bar.style.background = series[s2].color;
          bar.style.height = Math.max(2, Math.round(v / max * 100)) + "%";
        } else {
          bar.style.height = "6px";
        }
        bar.title = zuQdBarTitle(xTime[x], xStartMs ? xStartMs[x] : null, series[s2].name, ZuQuotaDetailCore.isNum(v) ? v : null, series[s2].src, series[s2].unit);
        col.appendChild(bar);
      }
      chart.appendChild(col);
    }
    wrap.appendChild(chart);
    var xl = zuQdEl("div", "zu-qd-xlab");
    xl.appendChild(zuQdEl("span", "", String(xTime[0] || "")));
    xl.appendChild(zuQdEl("span", "", String(xTime[n - 1] || "")));
    wrap.appendChild(xl);
    return wrap;
  }

  /* ==================== 额度概览 ==================== */
  function zuQdRangeDefault() {
    var f = zuQdCall(zuQdIo, "rangeDefault");
    var v = null;
    try { v = typeof f === "function" ? f() : null; } catch (e) { }
    return v === "today" || v === "7d" ? v : "30d";
  }
  function zuQdRenderOverview(host) {
    var prefs = zuQdPrefsOf(zuQdIo) || {};
    var d = zuQdData;
    var sec = zuQdEl("div", "zu-qd-sec");
    var sumNorm = d.summary ? ZuQuotaDetailCore.normSummary(d.summary.summary) : null;
    if (!d.summary && d.sumLoading !== false) {
      zuQdSkel(sec, 2);
    } else if (!d.summary) {
      sec.appendChild(zuQdEl("div", "zu-qd-empty", d.sumErr || zuQdL("暂无数据", "No data")));
    } else {
      var kpis = zuQdKpis([
        { label: zuQdL("剩余额度", "Remaining"), value: zuQdNum(sumNorm && sumNorm.remaining), sub: sumNorm && sumNorm.remainPct != null ? zuQdL("剩余 ", "Remaining ") + Math.round(sumNorm.remainPct) + "%" : "" },
        { label: zuQdKind === "mcp" ? zuQdL("今日账号已用", "Used today") : zuQdL("当前周期已用", "Used this period"), value: zuQdNum(sumNorm && sumNorm.used), sub: zuQdL("次 · 服务端", " calls · server") },
        { label: zuQdKind === "mcp" ? zuQdL("周期总额度", "Period quota") : zuQdL("周期总额度", "Period quota"), value: zuQdNum(sumNorm && sumNorm.limit), sub: zuQdKind === "mcp" ? zuQdL("次 / 日", "calls / day") : zuQdL("次 / 月", "calls / month") }
      ]);
      sec.appendChild(kpis);
      var bar = zuQdEl("div", "zu-qd-bar" + (sumNorm && sumNorm.over ? " zu-qd-over" : ""));
      var bi = zuQdEl("i");
      var pct = ZuQuotaDetailCore.clampPct(sumNorm && sumNorm.usedPct);
      bi.style.width = (pct == null ? 0 : pct) + "%";
      bar.appendChild(bi);
      sec.appendChild(bar);
      var meta = zuQdEl("div", "zu-qd-meta");
      meta.appendChild(zuQdEl("span", "", sumNorm && sumNorm.resetAtMs ? zuQdL("重置时间 ", "Resets ") + ZuQuotaDetailCore.fmtDT(sumNorm.resetAtMs) : zuQdL("重置时间未知", "Reset time unknown")));
      var fetchedAt = (d.summary.meta && d.summary.meta.fetchedAt) || d.summary.fetchedAt;
      var fetchedMs = typeof fetchedAt === "string" ? Date.parse(fetchedAt) : fetchedAt;
      if (ZuQuotaDetailCore.isNum(fetchedMs) && fetchedMs > 0) meta.appendChild(zuQdEl("span", "", zuQdL("获取于 ", "Fetched ") + ZuQuotaDetailCore.fmtDT(fetchedMs)));
      meta.appendChild(zuQdEl("span", "", zuQdL("来源 服务端", "Source server")));
      if (d.summary.status && d.summary.status !== "ready") meta.appendChild(zuQdStatusBadge(d.summary.status, d.summary.reason));
      if (d.summary.stale === true) meta.appendChild(zuQdStatusBadge("stale", null));
      sec.appendChild(meta);
    }
    host.appendChild(sec);

    if (zuQdKind === "tool") {
      /* 历史工具栏 + 左图右分类 */
      var secH = zuQdEl("div", "zu-qd-sec");
      var tb = zuQdEl("div", "zu-qd-tb");
      tb.appendChild(zuQdRangeCtl(zuQdOv, function (v) {
        zuQdOv.range = v;
        zuQdData.hist = null; zuQdData.localSum = null; zuQdData.localTrend = null;
        zuQdLoadOverview(false, ++zuQdSeq);
      }));
      var srcSel = zuQdEl("select", "zu-qd-sel");
      [["both", zuQdL("账号 / 本机并排", "Account / local")], ["server", zuQdL("账号", "Account")], ["local", zuQdL("本机", "Local")]].forEach(function (o) {
        var op = zuQdEl("option", "", o[1]); op.value = o[0]; srcSel.appendChild(op);
      });
      try { srcSel.value = zuQdOv.source; } catch (e) { }
      srcSel.addEventListener("change", function () { zuQdOv.source = srcSel.value; zuQdRepaint(); });
      tb.appendChild(srcSel);
      var chSel = zuQdEl("select", "zu-qd-sel");
      [["trend", zuQdL("趋势", "Trend")], ["cats", zuQdL("分类", "Categories")]].forEach(function (o) {
        var op = zuQdEl("option", "", o[1]); op.value = o[0]; chSel.appendChild(op);
      });
      try { chSel.value = zuQdOv.chart; } catch (e) { }
      chSel.addEventListener("change", function () { zuQdOv.chart = chSel.value; zuQdRepaint(); });
      tb.appendChild(chSel);
      secH.appendChild(tb);
      var grid = zuQdEl("div", "zu-qd-grid2");
      var left = zuQdEl("div");
      var right = zuQdEl("div");
      zuQdOverviewCharts(left, right);
      grid.appendChild(left);
      grid.appendChild(right);
      secH.appendChild(grid);
      host.appendChild(secH);
    } else if (prefs.local !== false) {
      /* MCP：服务端只有聚合，下方明确本机 */
      var secL = zuQdEl("div", "zu-qd-sec");
      secL.appendChild(zuQdEl("div", "zu-qd-sec-t", zuQdL("本机 MCP 调用统计", "Local MCP usage")));
      var grid2 = zuQdEl("div", "zu-qd-grid2");
      var left2 = zuQdEl("div"), right2 = zuQdEl("div");
      zuQdOverviewCharts(left2, right2);
      grid2.appendChild(left2);
      grid2.appendChild(right2);
      secL.appendChild(grid2);
      host.appendChild(secL);
    }
  }
  function zuQdOverviewCharts(left, right) {
    var prefs = zuQdPrefsOf(zuQdIo) || {};
    var d = zuQdData;
    var win = zuQdWin(zuQdOv);
    var showServer = zuQdKind === "tool" && zuQdOv.source !== "local";
    var showLocal = prefs.local !== false && (zuQdKind === "mcp" || zuQdOv.source !== "server");

    /* 左：趋势 / 分类图 */
    var lt = zuQdEl("div", "zu-qd-sec-t", zuQdOv.chart === "cats" ? zuQdL("分类分布", "Categories") : zuQdL("调用趋势", "Trend"));
    lt.appendChild(zuQdEl("span", "zu-qd-sec-n", zuQdRangeLabel(zuQdOv)));
    left.appendChild(lt);
    if (zuQdOv.chart === "cats") {
      var panel = zuQdEl("div", "zu-qd-panel");
      var anyRow = false;
      if (showServer && d.hist) {
        panel.appendChild(zuQdEl("div", "zu-qd-sec-n", zuQdL("账号 · 服务端", "Account · server")));
        var tot = {};
        d.hist.series.forEach(function (s) { tot[s.id] = ZuQuotaDetailCore.sumSeries(s.values); });
        var maxS = 0;
        Object.keys(tot).forEach(function (k) { if (ZuQuotaDetailCore.isNum(tot[k])) maxS = Math.max(maxS, tot[k]); });
        Object.keys(tot).forEach(function (k) {
          var m = ZuQuotaDetailCore.catMeta(k);
          panel.appendChild(zuQdCatRow(m, tot[k], maxS, "次", " calls"));
          anyRow = true;
        });
      }
      if (showLocal && d.localSum && d.localSum.data) {
        panel.appendChild(zuQdEl("div", "zu-qd-sec-n", zuQdL("本机 · 设备范围", "Local · this device")));
        var bc = Array.isArray(d.localSum.data.byCategory) ? d.localSum.data.byCategory : [];
        var maxL = 0;
        bc.forEach(function (c) { if (ZuQuotaDetailCore.isNum(c.calls)) maxL = Math.max(maxL, c.calls); });
        bc.forEach(function (c) {
          panel.appendChild(zuQdCatRow(ZuQuotaDetailCore.catMeta(c.id), c.calls, maxL, "次", " calls"));
          anyRow = true;
        });
      }
      if (!anyRow) panel.appendChild(zuQdEl("div", "zu-qd-note", zuQdL("暂无分类数据", "No category data")));
      left.appendChild(panel);
    } else {
      var series = [];
      if (showServer && d.hist) {
        var accentC = ZuQuotaDetailCore.accent("tool");
        var palette = ["search-prime", "web-reader", "zread"].map(function (id) { return ZuQuotaDetailCore.CATS[id].color; });   /* 未知分类的回退色取注册表前三项 */
        d.hist.series.slice(0, 3).forEach(function (s, si) {
          series.push({ name: zuQdCatName(s), color: s.id && ZuQuotaDetailCore.CATS[s.id] ? ZuQuotaDetailCore.CATS[s.id].color : palette[si % 3], values: s.values, src: zuQdL("账号", "server"), unit: "calls" });
        });
        if (!series.length) series.push({ name: zuQdL("账号", "server"), color: accentC, values: d.hist.xTime.map(function () { return null; }), src: zuQdL("账号", "server"), unit: "calls" });
      }
      if (showLocal && d.localTrend && d.localTrend.data) {
        var pts = Array.isArray(d.localTrend.data.points) ? d.localTrend.data.points : [];
        var vals = pts.map(function (p) { return p.state === "missing" ? null : (ZuQuotaDetailCore.isNum(p.total) ? p.total : null); });   /* 缺失桶留空，不画成 0 */
        var labels = pts.map(function (p) { return ZuQuotaDetailCore.isNum(p.startMs) ? ZuQuotaDetailCore.fmtDate(p.startMs) : null; });
        var starts = pts.map(function (p) { return ZuQuotaDetailCore.isNum(p.startMs) ? p.startMs : null; });
        series.push({ name: zuQdL("本机", "local"), color: ZuQuotaDetailCore.accent(zuQdKind), values: vals, src: zuQdL("本机", "local"), unit: "calls", xTime: labels, xStartMs: starts });
      }
      if (!series.length) {
        var pn = zuQdEl("div", "zu-qd-panel");
        pn.appendChild(zuQdEl("div", "zu-qd-empty", d.histLoading || d.trendLoading ? "…" : zuQdL("暂无数据", "No data")));
        left.appendChild(pn);
      } else {
        /* 本机趋势与账号历史的桶数/起点可能不同：各自按自己的 x 轴独立成图（并排两行） */
        var serverSeries = [];
        for (var se = 0; se < series.length; se++) if (!series[se].xTime) serverSeries.push(series[se]);
        var localCharts = [];
        for (var le = 0; le < series.length; le++) if (series[le].xTime) localCharts.push(series[le]);
        if (serverSeries.length && d.hist) {
          left.appendChild(zuQdTrendChart(d.hist.xTime, d.hist.xStartMs, serverSeries));
        }
        for (var lc = 0; lc < localCharts.length; lc++) {
          var ls = localCharts[lc];
          left.appendChild(zuQdTrendChart(ls.xTime, ls.xStartMs, [{ name: ls.name, color: ls.color, values: ls.values, src: ls.src, unit: ls.unit }]));
        }
      }
    }

    /* 右：分类明细（服务端分类 + 本机分类，明确分段） */
    var rt = zuQdEl("div", "zu-qd-sec-t", zuQdL("分类明细", "By category"));
    right.appendChild(rt);
    var rp = zuQdEl("div", "zu-qd-panel");
    var anyR = false;
    if (showServer && d.hist) {
      rp.appendChild(zuQdEl("div", "zu-qd-sec-n", zuQdL("账号 · 服务端", "Account · server")));
      var tot2 = {};
      d.hist.series.forEach(function (s) { tot2[s.id] = ZuQuotaDetailCore.sumSeries(s.values); });
      var max2 = 0;
      Object.keys(tot2).forEach(function (k) { if (ZuQuotaDetailCore.isNum(tot2[k])) max2 = Math.max(max2, tot2[k]); });
      Object.keys(tot2).forEach(function (k) {
        rp.appendChild(zuQdCatRow(ZuQuotaDetailCore.catMeta(k), tot2[k], max2, "次", " calls"));
        anyR = true;
      });
    }
    if (showLocal && d.localSum && d.localSum.data && Array.isArray(d.localSum.data.byCategory)) {
      rp.appendChild(zuQdEl("div", "zu-qd-sec-n", zuQdL("本机 · 设备范围", "Local · this device")));
      var bc2 = d.localSum.data.byCategory;
      var maxL2 = 0;
      bc2.forEach(function (c) { if (ZuQuotaDetailCore.isNum(c.calls)) maxL2 = Math.max(maxL2, c.calls); });
      bc2.forEach(function (c) {
        rp.appendChild(zuQdCatRow(ZuQuotaDetailCore.catMeta(c.id), c.calls, maxL2, "次", " calls"));
        anyR = true;
      });
    }
    if (!anyR) rp.appendChild(zuQdEl("div", "zu-qd-note", zuQdL("暂无分类数据", "No category data")));
    right.appendChild(rp);
  }
  function zuQdCatName(s) {
    var m = ZuQuotaDetailCore.catMeta(s.id);
    return zuQdL(s.zh || m.zh, s.en || m.en);
  }

  /* ==================== 调用记录 ==================== */
  function zuQdStatusOptions() {
    return [
      ["", zuQdL("全部状态", "All statuses")],
      ["completed", zuQdL("完成", "Completed")],
      ["error", zuQdL("失败", "Failed")],
      ["cancelled", zuQdL("已取消", "Cancelled")],
      ["running", zuQdL("进行中", "Running")]
    ];
  }
  function zuQdAgentOptions() {
    return [
      ["", zuQdL("全部代理", "All agents")],
      ["main", zuQdL("主会话", "Main")],
      ["subagent", zuQdL("子代理", "Subagent")],
      ["workflow", zuQdL("工作流", "Workflow")]
    ];
  }
  function zuQdFillSel(sel, opts, value) {
    for (var i = 0; i < opts.length; i++) {
      var o = zuQdEl("option", "", opts[i][1]);
      o.value = opts[i][0];
      sel.appendChild(o);
    }
    try { sel.value = value; } catch (e) { }
    /* 当前值不在选项里（例如状态被别处改写）时回到首项，不让下拉框空白 */
    try { if (typeof sel.selectedIndex === "number" && sel.selectedIndex < 0 && opts.length) sel.selectedIndex = 0; } catch (e) { }
  }
  function zuQdRecPayload() {
    var r = zuQdRec;
    var win = zuQdWin(r);
    var p = { kind: zuQdKind, view: "records", fromMs: win.fromMs, toMs: win.toMs, limit: r.limit };
    if (r.q) p.q = r.q;
    if (r.category) p.category = r.category;
    if (r.status) p.status = r.status;
    if (r.agent) p.agent = r.agent;
    if (r.session) p.session = r.session;
    if (r.project) p.project = r.project;
    if (r.cursor) p.cursor = r.cursor;
    return p;
  }
  /* 记录页「会话 / 项目」下拉的选项（§9）：取当前范围排行的前 100 项，按范围窗口缓存；失败只是没有选项，不影响记录本身 */
  function zuQdLoadRecFilters(tok) {
    var r = zuQdRec, win = zuQdWin(r), key = String(win.fromMs) + "-" + String(win.toMs);
    if (r.optKey === key && r.sessOpts && r.projOpts) return;
    r.optKey = key;
    r.sessOpts = []; r.projOpts = [];                       /* 先占位：回包前再次进入不重复取（记录页打开时常连发两次记录查询） */
    [["session", "sessOpts"], ["project", "projOpts"]].forEach(function (pair) {
      zuQdReq("quota-detail-local", { kind: zuQdKind, view: "ranking", dim: pair[0], merge: "self", rankLimit: 100, fromMs: win.fromMs, toMs: win.toMs }, tok, function (reply) {
        var env = ZuQuotaDetailCore.localEnvelope(reply);
        if (r.optKey !== key) return;                        /* 范围已换：迟到的选项丢弃 */
        r[pair[1]] = env.ok && env.data && Array.isArray(env.data.rows) ? env.data.rows : [];
        zuQdRepaint();
      });
    });
  }
  function zuQdRecFilterSel(optKey, field, allLabel, r) {
    var sel = zuQdEl("select", "zu-qd-sel zu-qd-fsel");
    var opts = [["", allLabel]].concat((r[optKey] || []).map(function (row) {
      return [String(row.key), String(row.label || row.key) + " (" + (ZuQuotaDetailCore.isNum(row.calls) ? ZuQuotaDetailCore.fmtInt(row.calls) : "—") + ")"];
    }));
    if (r[field] && !opts.some(function (o) { return o[0] === String(r[field]); })) opts.push([String(r[field]), String(r.drillLabel || r[field]) + " *"]);   /* 下钻带进来的键不在前 100 里：补一项，下拉不空白 */
    zuQdFillSel(sel, opts, r[field]);
    sel.addEventListener("change", function () {
      zuQdRec[field] = sel.value; zuQdRec.drill = null; zuQdDrill = null; zuQdRec.cursor = null; zuQdRec.stack = [];   /* 手动改筛选即脱离下钻 */
      zuQdLoadRecords(++zuQdSeq);
    });
    return sel;
  }
  function zuQdLoadRecords(tok) {
    var r = zuQdRec;
    var payload = zuQdRecPayload(), sig = JSON.stringify(payload);
    if (r.inflight && r.inflight.tok === tok && r.inflight.sig === sig) return;   /* render 与 LoadTab 连发同一载荷：只发一次（不同令牌照常发，旧回包会被丢弃） */
    r.inflight = { tok: tok, sig: sig };
    r.loading = true;
    r.err = null;
    if (r.rows == null) zuQdRepaint();
    zuQdReq("quota-detail-local", payload, tok, function (reply) {
      r.inflight = null;
      r.loading = false;
      var env = ZuQuotaDetailCore.localEnvelope(reply);
      if (!env.ok) { r.err = ZuQuotaDetailCore.reasonText(env.reason).zh || env.reason; zuQdRepaint(); return; }
      if (env.disabled) { r.disabled = true; r.err = null; zuQdRepaint(); return; }
      r.disabled = false;
      if (env.status === "unavailable") {
        r.err = ZuQuotaDetailCore.reasonText(env.reason).zh || env.reason || ZuQuotaDetailCore.statusText("unavailable").zh;
        zuQdRepaint();
        return;
      }
      if (!r.disabled) zuQdLoadRecFilters(tok);
      r.envStatus = env.status;   /* 信封状态只用于空态判定；筛选值仍是 r.status（此前被覆盖成 ready，筛选框空白且下一次请求带非法 status） */
      r.reason = env.reason;
      if (env.data) {
        r.rows = Array.isArray(env.data.rows) ? env.data.rows : [];
        r.total = ZuQuotaDetailCore.isNum(env.data.total) ? env.data.total : null;
        r.next = env.data.nextCursor || null;
      } else { r.rows = []; r.total = null; r.next = null; }
      if (env.categories && env.categories.length) r.cats = env.categories;
      zuQdRepaint();
    });
  }
  function zuQdRenderRecords(host) {
    var r = zuQdRec;
    var prefs = zuQdPrefsOf(zuQdIo) || {};
    if (prefs.local === false) {
      host.appendChild(zuQdEl("div", "zu-qd-empty", zuQdL("本机统计已停用（⚙ → 套餐额度详情）", "Local stats are disabled (⚙ → Quota details)")));
      return;
    }
    if (zuQdDrill) {
      var cr = zuQdEl("div", "zu-qd-crumb");
      var bk = zuQdEl("button", "zu-qd-btn");
      bk.type = "button";
      bk.appendChild(zuQdIcon("left", 12));
      bk.appendChild(zuQdEl("span", "", zuQdL("返回", "Back")));
      bk.addEventListener("click", function () {
        var prev = zuQdDrill;
        zuQdDrill = null;
        if (prev && prev.prev) {
          zuQdRec = prev.prev;                                     /* 恢复下钻前筛选与列表 */
          zuQdTab = "records";
          zuQdSeq++;
          zuQdRender();
        }
      });
      cr.appendChild(bk);
      cr.appendChild(zuQdEl("span", "", zuQdL("筛选自会话分析：", "Filtered from Sessions: ") + (zuQdRec.drillLabel || "")));
      host.appendChild(cr);
    }
    var tb = zuQdEl("div", "zu-qd-tb");
    var inWrap = zuQdEl("div", "");
    inWrap.style.cssText = "position:relative;flex:1 1 150px;max-width:260px;min-width:0";
    var sin = zuQdEl("input", "zu-qd-in");
    sin.type = "text";
    sin.setAttribute("data-zusage-qd-focus", "rec-q");
    sin.setAttribute("placeholder", zuQdL("搜索工具、会话、项目", "Search tool, session, project"));
    sin.value = r.q;
    sin.style.cssText = "width:100%;box-sizing:border-box";
    sin.addEventListener("input", function () {
      zuQdClearTimer();
      zuQdDebounce = setTimeout(function () {
        zuQdDebounce = 0;
        if (!zuQdOpen) return;
        zuQdRec.q = sin.value;
        zuQdRec.cursor = null;
        zuQdRec.stack = [];
        zuQdLoadRecords(++zuQdSeq);
      }, 250);
    });
    inWrap.appendChild(sin);
    tb.appendChild(inWrap);
    var rangeCtl = zuQdRangeCtl(r, function (v) {
      zuQdRec.range = v; zuQdRec.cursor = null; zuQdRec.stack = [];
      zuQdRec.session = ""; zuQdRec.project = ""; zuQdRec.drill = null;   /* 会话 / 项目键属于上一个范围 */
      zuQdLoadRecords(++zuQdSeq);
    });                                                      /* 挂整个控件（下拉 + 自定义日期），不能只挂下拉 */
    var rangeSel = rangeCtl.select;
    if (r.range === "all") {
      var oa = zuQdEl("option", "", zuQdL("全部", "All time")); oa.value = "all";
      rangeSel.appendChild(oa);
      try { rangeSel.value = "all"; } catch (e) { }
    }
    tb.appendChild(rangeCtl);
    var catSel = zuQdEl("select", "zu-qd-sel");
    zuQdFillSel(catSel, [["", zuQdL("全部分类", "All categories")]].concat((r.cats || []).map(function (c) {
      return [c.id, zuQdL(c.zh || c.id, c.en || c.id)];
    })), r.category);
    catSel.addEventListener("change", function () {
      zuQdRec.category = catSel.value; zuQdRec.cursor = null; zuQdRec.stack = [];
      zuQdLoadRecords(++zuQdSeq);
    });
    tb.appendChild(catSel);
    var stSel = zuQdEl("select", "zu-qd-sel");
    zuQdFillSel(stSel, zuQdStatusOptions(), r.status);
    stSel.addEventListener("change", function () {
      zuQdRec.status = stSel.value; zuQdRec.cursor = null; zuQdRec.stack = [];
      zuQdLoadRecords(++zuQdSeq);
    });
    tb.appendChild(stSel);
    var agSel = zuQdEl("select", "zu-qd-sel");
    zuQdFillSel(agSel, zuQdAgentOptions(), r.agent);
    agSel.addEventListener("change", function () {
      zuQdRec.agent = agSel.value; zuQdRec.cursor = null; zuQdRec.stack = [];
      zuQdLoadRecords(++zuQdSeq);
    });
    tb.appendChild(agSel);
    tb.appendChild(zuQdRecFilterSel("sessOpts", "session", zuQdL("全部会话", "All sessions"), r));
    tb.appendChild(zuQdRecFilterSel("projOpts", "project", zuQdL("全部项目", "All projects"), r));
    var szSel = zuQdEl("select", "zu-qd-sel");
    zuQdFillSel(szSel, [["20", "20"], ["50", "50"], ["100", "100"]], String(r.limit));
    szSel.addEventListener("change", function () {
      zuQdRec.limit = parseInt(szSel.value, 10) || 20; zuQdRec.cursor = null; zuQdRec.stack = [];
      zuQdLoadRecords(++zuQdSeq);
    });
    tb.appendChild(szSel);
    host.appendChild(tb);

    if (r.disabled) {
      host.appendChild(zuQdEl("div", "zu-qd-empty", zuQdL("本机统计已停用", "Local stats are disabled")));
      return;
    }
    if (r.err) {
      host.appendChild(zuQdEl("div", "zu-qd-empty", r.err));
      return;
    }
    if (r.rows == null && r.loading) { zuQdSkel(host, 5); return; }
    if (r.rows == null) { zuQdSkel(host, 5); zuQdLoadRecords(zuQdSeq); return; }
    if (!r.rows.length) {
      host.appendChild(zuQdEl("div", "zu-qd-empty", r.envStatus === "empty" || !r.total ? zuQdL("该范围内暂无调用记录", "No calls in this range") : zuQdL("暂无记录", "No records")));
      return;
    }
    var scroll = zuQdEl("div");
    var table = zuQdEl("table", "zu-qd-table zu-qd-rtable");
    var thead = zuQdEl("thead");
    var htr = zuQdEl("tr");
    [["t", zuQdL("时间", "Time")], ["tool", zuQdL("工具", "Tool")], ["sess", zuQdL("会话", "Session")], ["turn", zuQdL("轮次", "Turn")], ["st", zuQdL("状态", "Status")], ["proj zu-qd-hide-m", zuQdL("项目", "Project")], ["dur zu-qd-hide-m", zuQdL("耗时", "Duration")], ["act", zuQdL("操作", "Actions")]].forEach(function (h) {
      var th = zuQdEl("th", h[0], h[1]);
      htr.appendChild(th);
    });
    thead.appendChild(htr);
    table.appendChild(thead);
    var tbody = zuQdEl("tbody");
    for (var i = 0; i < r.rows.length; i++) {
      (function (row) {
        var tr = zuQdEl("tr", "zu-qd-rrow");
        tr.setAttribute("data-zusage-qd-row", row && row.id != null ? String(row.id) : "");
        var tdT = zuQdEl("td", "num zu-qd-nw", ZuQuotaDetailCore.fmtDTShort(row && row.timestampMs) || "—");
        tdT.title = ZuQuotaDetailCore.fmtDT(row && row.timestampMs);   /* 跨年记录带年份会截断：悬停看完整时间 */
        tr.appendChild(tdT);
        var cat = ZuQuotaDetailCore.catMeta(row && row.categoryId);
        var tdTool = zuQdEl("td");
        var toolIn = zuQdEl("div", "zu-qd-cell");
        var dot = zuQdEl("span");
        dot.style.cssText = "display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:5px;vertical-align:middle;background:" + cat.color;
        toolIn.appendChild(dot);
        toolIn.appendChild(zuQdEl("span", "", zuQdL(cat.zh, cat.en)));
        toolIn.title = String((row && row.rawToolName) || "");
        tdTool.appendChild(toolIn);
        tr.appendChild(tdTool);
        var tdS = zuQdEl("td");
        var sessIn = zuQdEl("div", "zu-qd-cell", (row && row.sessionTitle) || zuQdL("未关联会话", "Unlinked"));
        sessIn.title = String((row && row.sessionTitle) || "");
        tdS.appendChild(sessIn);
        tr.appendChild(tdS);
        tr.appendChild(zuQdEl("td", "num", ZuQuotaDetailCore.isNum(row && row.turnNumber) ? String(row.turnNumber) : "—"));
        var stTxt = ZuQuotaDetailCore.statusText(row && row.status);
        tr.appendChild(zuQdEl("td", "", zuQdL(stTxt.zh, stTxt.en)));
        var tdP = zuQdEl("td", "zu-qd-hide-m");
        tdP.appendChild(zuQdEl("div", "zu-qd-cell", (row && row.projectTitle) || "—"));
        tr.appendChild(tdP);
        tr.appendChild(zuQdEl("td", "num zu-qd-hide-m", ZuQuotaDetailCore.fmtDur(row && row.durationMs) || "—"));
        var tdA = zuQdEl("td", "zu-qd-nw zu-qd-ta");
        var viewB = zuQdEl("button", "zu-qd-btn");
        viewB.type = "button";
        viewB.appendChild(zuQdEl("span", "", zuQdL("查看", "View")));
        viewB.addEventListener("click", function (ev) {
          try { ev.stopPropagation(); } catch (e) { }
          zuQdDrawerOpenRow(row);
        });
        tdA.appendChild(viewB);
        tr.appendChild(tdA);
        tr.addEventListener("click", function () { zuQdDrawerOpenRow(row); });
        tbody.appendChild(tr);
      })(r.rows[i]);
    }
    table.appendChild(tbody);
    scroll.appendChild(table);
    host.appendChild(scroll);
    var pg = zuQdEl("div", "zu-qd-pgn");
    var prev = zuQdEl("button", "zu-qd-btn");
    prev.type = "button";
    prev.appendChild(zuQdEl("span", "", zuQdL("上一页", "Prev")));
    prev.disabled = !r.stack.length;
    prev.addEventListener("click", function () {
      if (!zuQdRec.stack.length) return;
      zuQdRec.cursor = zuQdRec.stack.pop();
      zuQdLoadRecords(++zuQdSeq);
    });
    pg.appendChild(prev);
    var next = zuQdEl("button", "zu-qd-btn");
    next.type = "button";
    next.appendChild(zuQdEl("span", "", zuQdL("下一页", "Next")));
    next.disabled = !r.next;
    next.addEventListener("click", function () {
      if (!zuQdRec.next) return;
      zuQdRec.stack.push(zuQdRec.cursor);
      zuQdRec.cursor = zuQdRec.next;
      zuQdLoadRecords(++zuQdSeq);
    });
    pg.appendChild(next);
    pg.appendChild(zuQdEl("span", "", r.total != null ? zuQdL("共 ", "Total ") + ZuQuotaDetailCore.fmtInt(r.total) + zuQdL(" 条", "") : ""));
    var exCsv = zuQdEl("button", "zu-qd-btn");
    exCsv.type = "button";
    exCsv.appendChild(zuQdIcon("download", 12));
    exCsv.appendChild(zuQdEl("span", "", zuQdL("导出 CSV", "Export CSV")));
    exCsv.addEventListener("click", function () { zuQdExportRecords("csv", exCsv); });
    pg.appendChild(exCsv);
    var exJson = zuQdEl("button", "zu-qd-btn");
    exJson.type = "button";
    exJson.appendChild(zuQdIcon("download", 12));
    exJson.appendChild(zuQdEl("span", "", zuQdL("导出 JSON", "Export JSON")));
    exJson.addEventListener("click", function () { zuQdExportRecords("json", exJson); });
    pg.appendChild(exJson);
    host.appendChild(pg);
  }
  function zuQdRecordsJson(rows) {
    return {
      v: 1, kind: zuQdKind, view: "records",
      exportedAt: new Date().toISOString(),
      count: rows.length,
      rows: rows.map(function (r0) {
        r0 = r0 || {};
        return {
          timestampMs: ZuQuotaDetailCore.isNum(r0.timestampMs) ? r0.timestampMs : null,
          rawToolName: typeof r0.rawToolName === "string" ? r0.rawToolName : "",
          categoryId: typeof r0.categoryId === "string" ? r0.categoryId : "",
          sessionTitle: ZuQuotaDetailCore.trunc(r0.sessionTitle, ZuQuotaDetailCore.CSV_TITLE_MAX),
          sessionId: ZuQuotaDetailCore.trunc(r0.sessionId, 48),
          turnNumber: ZuQuotaDetailCore.isNum(r0.turnNumber) ? r0.turnNumber : null,
          status: typeof r0.status === "string" ? r0.status : "",
          agentKind: typeof r0.agentKind === "string" ? r0.agentKind : null,
          durationMs: ZuQuotaDetailCore.isNum(r0.durationMs) ? r0.durationMs : null,
          billing: "unverified"
        };
      })
    };
  }
  function zuQdExportRecords(fmt, btn) {
    var tok = ++zuQdSeq;
    btn.setAttribute("aria-busy", "true");
    var out = [], cursor = null, guard = 0, truncated = false;
    function step() {
      if (!zuQdOpen || tok !== zuQdSeq) return;                  /* 关闭/换页作废导出 */
      var p = zuQdRecPayload();
      p.limit = 100;
      if (cursor) p.cursor = cursor; else delete p.cursor;       /* 导出恒从头开始：不带当前分页游标，否则翻页后导出会丢掉前面的页 */
      zuQdReq("quota-detail-local", p, tok, function (reply) {
        if (!zuQdOpen || tok !== zuQdSeq) return;
        var env = ZuQuotaDetailCore.localEnvelope(reply);
        if (env.ok && env.data && Array.isArray(env.data.rows)) {
          out = out.concat(env.data.rows);
          cursor = env.data.nextCursor || null;
        } else { cursor = null; truncated = out.length > 0; }    /* 中途取不到：已得的部分照常导出，但标明不完整 */
        if (cursor && out.length < 5000 && ++guard < 60) { step(); return; }
        if (cursor) truncated = true;                            /* 到行数或轮数上限 */
        btn.removeAttribute("aria-busy");
        if (!out.length) { btn.title = zuQdL("无可导出记录", "Nothing to export"); return; }
        var save = zuQdCall(zuQdIo, "saveText");
        if (typeof save !== "function") return;
        var day = ZuQuotaDetailCore.fmtDate(Date.now()) || "export";
        if (fmt === "csv") {
          save("zusage-quota-" + zuQdKind + "-records-" + day + ".csv",
            ZuQuotaDetailCore.csvDoc(
              [zuQdL("时间", "Time"), zuQdL("工具", "Tool"), zuQdL("分类", "Category"), zuQdL("会话", "Session"), zuQdL("会话 ID", "Session ID"), zuQdL("轮次", "Turn"), zuQdL("状态", "Status"), zuQdL("来源代理", "Agent"), zuQdL("耗时", "Duration"), zuQdL("计费", "Billing")],
              ZuQuotaDetailCore.recordsCsvRows(out)),
            "text/csv");
        } else {
          save("zusage-quota-" + zuQdKind + "-records-" + day + ".json", JSON.stringify(truncated ? Object.assign(zuQdRecordsJson(out), { truncated: true }) : zuQdRecordsJson(out), null, 2), "application/json");
        }
        if (truncated) btn.title = zuQdL("记录较多，已导出前 " + out.length + " 行（不完整）；缩小范围后再导出", "Only the first " + out.length + " rows were exported; narrow the range to export the rest");
      });
    }
    step();
  }

  /* ---------- 右侧抽屉（仅元数据；跳转恒禁用 §1） ---------- */
  function zuQdDrawerOpenRow(row) {
    if (!zuQdOpen || !zuQdRefs || !zuQdRefs.body) return;
    zuQdDrawerOn = true;
    zuQdDrawerRow = row;
    var card = zuQdCard;
    if (zuQdRefs.drawer && zuQdRefs.drawer.parentElement === card) zuQdRefs.drawer.remove();
    var dr = zuQdEl("div", "zu-qd-drawer");
    dr.setAttribute("role", "dialog");
    dr.setAttribute("aria-label", zuQdL("调用详情", "Call details"));
    var h = zuQdEl("h3");
    h.appendChild(zuQdEl("span", "", zuQdL("调用详情", "Call details")));
    var xb = zuQdEl("button", "zu-qd-hbtn");
    xb.type = "button";
    xb.setAttribute("aria-label", zuQdL("关闭详情", "Close details"));
    xb.appendChild(zuQdIcon("x", 14));
    xb.addEventListener("click", function () { zuQdDrawerClose(); });
    h.appendChild(xb);
    dr.appendChild(h);
    var kv = zuQdEl("div", "zu-qd-kv");
    function kvAdd(k, v) {
      kv.appendChild(zuQdEl("span", "k", k));
      kv.appendChild(zuQdEl("span", "v", v == null || v === "" ? "—" : String(v)));
    }
    row = row || {};
    kvAdd(zuQdL("工具原名", "Raw tool"), row.rawToolName);
    kvAdd(zuQdL("时间", "Time"), ZuQuotaDetailCore.fmtDT(row.timestampMs));
    kvAdd(zuQdL("会话", "Session"), row.sessionTitle || zuQdL("未关联会话", "Unlinked"));
    kvAdd(zuQdL("会话 ID", "Session ID"), ZuQuotaDetailCore.trunc(row.sessionId, 48));
    kvAdd(zuQdL("轮次", "Turn"), ZuQuotaDetailCore.isNum(row.turnNumber) ? String(row.turnNumber) : null);
    kvAdd(zuQdL("状态", "Status"), ZuQuotaDetailCore.statusText(row.status).zh);
    kvAdd(zuQdL("耗时", "Duration"), ZuQuotaDetailCore.fmtDur(row.durationMs));
    var ag = row.agentKind === "main" ? zuQdL("主会话", "Main") : row.agentKind === "workflow" ? zuQdL("工作流", "Workflow") : row.agentKind === "subagent" ? zuQdL("子代理", "Subagent") : null;
    kvAdd(zuQdL("来源代理", "Agent"), ag);
    kvAdd(zuQdL("传输方式", "Transport"), row.transport ? String(row.transport) : null);
    kvAdd(zuQdL("计费状态", "Billing"), zuQdL("未验证", "Unverified"));
    dr.appendChild(kv);
    var rowB = zuQdEl("div", "");
    rowB.style.cssText = "display:flex;gap:8px;flex-wrap:wrap";
    if (typeof row.sessionId === "string" && row.sessionId) {
      var cp = zuQdEl("button", "zu-qd-btn");
      cp.type = "button";
      cp.appendChild(zuQdEl("span", "", zuQdL("复制会话 ID", "Copy session ID")));
      cp.addEventListener("click", function () {
        var cf = zuQdCall(zuQdIo, "copy");
        if (typeof cf !== "function") return;
        Promise.resolve(cf(row.sessionId)).then(function (ok) {
          cp.replaceChild(zuQdEl("span", "", ok ? zuQdL("已复制", "Copied") : zuQdL("复制失败", "Copy failed")), cp.firstChild);
          setTimeout(function () { try { if (cp.parentElement) cp.replaceChild(zuQdEl("span", "", zuQdL("复制会话 ID", "Copy session ID")), cp.firstChild); } catch (e) { } }, 1600);
        });
      });
      rowB.appendChild(cp);
    }
    var targetSid = typeof row.locateSessionId === "string" && row.locateSessionId ? row.locateSessionId : row.sessionId;
    var hostLocate = !!(zuQdLocateCaps && zuQdLocateCaps.locate === true);
    var rowLocate = row.canLocate === true && typeof targetSid === "string" && !!targetSid;
    var canLoc = hostLocate && rowLocate;
    var locReason = !hostLocate
      ? (zuQdLocateCaps && zuQdLocateCaps.reason ? zuQdLocateCaps.reason : "no_verified_navigation")
      : (!rowLocate ? (row.locateReason || (row.sessionDeleted ? "session_deleted" : "invalid_session_id")) : null);
    var locReasonPair = locReason ? ZuQuotaDetailCore.reasonText(locReason) : { zh: "", en: "" };
    var locReasonMsg = zuQdL(locReasonPair.zh || locReason, locReasonPair.en || locReason);
    var isParentTarget = canLoc && typeof row.sessionId === "string" && targetSid !== row.sessionId;

    var loc = zuQdEl("button", "zu-qd-btn");
    loc.type = "button";
    var locIcon = zuQdIcon(canLoc ? "external" : "info", 12);
    var locLbl = zuQdEl("span", "", zuQdL("在 ZCode 中打开", "Open in ZCode"));
    loc.appendChild(locIcon);
    loc.appendChild(locLbl);
    var noteText = canLoc
      ? (isParentTarget
        ? zuQdL("子会话将打开所属主会话（暂不支持直达单条轮次）", "Subagent calls open the parent main session (turn-level jump not supported)")
        : zuQdL("仅支持跳转到会话级别，暂不支持直达单条轮次", "Opens at session level only; turn-level jump is not supported"))
      : (zuQdL("定位不可用：", "Locate unavailable: ") + locReasonMsg);
    var noteEl = zuQdEl("div", "zu-qd-note", noteText);

    if (!canLoc) {
      loc.disabled = true;
      loc.setAttribute("aria-disabled", "true");
      loc.title = locReasonMsg;
      rowB.appendChild(loc);
    } else {
      var grantBtn = zuQdEl("button", "zu-qd-btn");
      grantBtn.type = "button";
      grantBtn.appendChild(zuQdEl("span", "", zuQdL("授权会话跳转", "Authorize session jump")));
      grantBtn.title = zuQdL("弹出 ZCode 官方授权确认框，授予「会话写入」权限", "Open ZCode's official consent dialog to grant session write access");
      var ensureGrantBtn = function () {
        if (zuQdLocateCaps && zuQdLocateCaps.grantSupported === true && zuQdLocateCaps.sessionsGranted !== true) {
          if (!grantBtn.parentElement) rowB.appendChild(grantBtn);
        } else if (grantBtn.parentElement) {
          grantBtn.remove();
        }
      };
      grantBtn.addEventListener("click", function () {
        if (grantBtn.disabled || zuQdGrantBusy) return;
        zuQdGrantBusy = true;
        grantBtn.disabled = true;
        grantBtn.firstChild.textContent = zuQdL("请在弹窗中确认…", "Confirm in dialog…");
        try { if (zuQdRoot) zuQdRoot.style.display = "none"; } catch (eDisp) { }   /* 让出 z-index，避免遮挡宿主授权弹窗 */
        zuQdReq("quota-detail-grant", {}, zuQdSeq, function (reply) {
          zuQdGrantBusy = false;
          try { if (zuQdOpen && zuQdRoot) zuQdRoot.style.display = "flex"; } catch (eDisp2) { }
          grantBtn.disabled = false;
          grantBtn.firstChild.textContent = zuQdL("授权会话跳转", "Authorize session jump");
          if (reply && reply.ok === true) {
            if (zuQdLocateCaps) zuQdLocateCaps.sessionsGranted = !!reply.granted;
            ensureGrantBtn();
            noteEl.textContent = reply.granted
              ? zuQdL("已授予会话权限，现在可点击「在 ZCode 中打开」", "Session permission granted; you can now click Open in ZCode")
              : zuQdL("未授予权限（已取消）", "Permission not granted (cancelled)");
          } else {
            var gCode = reply && reply.reason ? reply.reason : "grant_failed";
            var gPair = ZuQuotaDetailCore.reasonText(gCode);
            noteEl.textContent = zuQdL("授权失败：", "Grant failed: ") + zuQdL(gPair.zh || gCode, gPair.en || gCode);
          }
        });
      });

      loc.title = isParentTarget
        ? zuQdL("打开所属主会话（仅会话级）", "Open parent main session (session-level only)")
        : zuQdL("在 ZCode 中打开该会话（仅会话级）", "Open this session in ZCode (session-level only)");
      loc.addEventListener("click", function () {
        if (loc.disabled) return;
        loc.disabled = true;
        locLbl.textContent = zuQdL("正在打开…", "Opening…");
        zuQdReq("quota-detail-locate", { sessionId: targetSid }, zuQdSeq, function (reply) {
          if (reply && reply.ok) {
            /* 跳转成功不代表已授权：可能靠旧授权或宿主内部白名单放行。授信状态只认 caps 快照与 grant 回执，
             * 不从跳转结果推断，避免抽屉内存态把未授权显示成已授权（与扩展侧同一纪律）。 */
            ensureGrantBtn();
            locLbl.textContent = reply.pending ? zuQdL("已发送请求", "Request sent") : zuQdL("已打开", "Opened");
            noteEl.textContent = reply.pending
              ? zuQdL("已发送会话跳转请求到扩展进程", "Sent session navigation request to extension")
              : zuQdL("已在 ZCode 中切换到该会话", "Switched to this session in ZCode");
            setTimeout(function () {
              try {
                if (loc.parentElement) {
                  loc.disabled = false;
                  locLbl.textContent = zuQdL("在 ZCode 中打开", "Open in ZCode");
                }
              } catch (e) { }
            }, 1600);
          } else {
            var failCode = reply && reply.reason ? reply.reason : "open_failed";
            if (failCode === "not-granted" && zuQdLocateCaps) {
              zuQdLocateCaps.sessionsGranted = false;
              ensureGrantBtn();
            }
            var failPair = ZuQuotaDetailCore.reasonText(failCode);
            var failMsg = zuQdL(failPair.zh || failCode, failPair.en || failCode);
            loc.disabled = false;
            locLbl.textContent = zuQdL("在 ZCode 中打开", "Open in ZCode");
            noteEl.textContent = zuQdL("打开失败：", "Open failed: ") + failMsg;
          }
        });
      });
      rowB.appendChild(loc);
      ensureGrantBtn();
    }
    dr.appendChild(rowB);
    dr.appendChild(noteEl);
    zuQdCard.appendChild(dr);
    zuQdRefs.drawer = dr;
    /* v514 真机实证：抽屉贴卡片顶边会盖住标题栏与页签（弹框自己的 ✕ / 刷新点不到）。从正文区顶边起算，
       只覆盖正文；标题栏与页签始终可点。 */
    try {
      var bodyTop = zuQdRefs.body && typeof zuQdRefs.body.offsetTop === "number" ? zuQdRefs.body.offsetTop : 0;
      dr.style.setProperty("top", Math.max(0, Math.round(bodyTop)) + "px");
    } catch (eTop) { }
    try { xb.focus(); } catch (e) { }
  }
  function zuQdDrawerClose() {
    zuQdDrawerOn = false;
    zuQdDrawerRow = null;
    try { if (zuQdRefs && zuQdRefs.drawer && zuQdRefs.drawer.parentElement) zuQdRefs.drawer.remove(); } catch (e) { }
    if (zuQdRefs) zuQdRefs.drawer = null;
  }

  /* ==================== 会话分析 ==================== */
  function zuQdLoadSessions(tok) {
    var s = zuQdSess;
    var prefs = zuQdPrefsOf(zuQdIo) || {};
    if (prefs.local === false) { zuQdRepaint(); return; }
    var win = zuQdWin(s);
    s.loading = true;
    zuQdReq("quota-detail-local", { kind: zuQdKind, view: "summary", fromMs: win.fromMs, toMs: win.toMs }, tok, function (reply) {
      s.sum = null;
      var env = ZuQuotaDetailCore.localEnvelope(reply);
      if (env.ok && !env.disabled) s.sum = env.data;
      s.sumErr = env.ok ? (env.disabled ? "local_disabled" : env.reason) : (env.reason || "bad_output");
      s.loading = false;
      zuQdRepaint();
    });
    var p2 = { kind: zuQdKind, view: "ranking", fromMs: win.fromMs, toMs: win.toMs, dim: s.dim, merge: s.merge, offset: s.offset, rankLimit: 20 };
    zuQdReq("quota-detail-local", p2, tok, function (reply) {
      var env = ZuQuotaDetailCore.localEnvelope(reply);
      s.rankErr = env.ok && !env.disabled ? env.reason : "local_disabled";
      var data = env.ok && env.data ? env.data : null;
      if (s.offset > 0 && data && Array.isArray(data.rows)) {
        s.rows = (s.rows || []).concat(data.rows);
      } else {
        s.rows = data && Array.isArray(data.rows) ? data.rows : null;
      }
      s.unlinked = data && data.unlinked ? data.unlinked : null;
      s.nextOffset = data && ZuQuotaDetailCore.isNum(data.nextOffset) ? data.nextOffset : null;
      s.loading = false;
      zuQdRepaint();
    });
  }
  function zuQdRenderSessions(host) {
    var s = zuQdSess;
    var prefs = zuQdPrefsOf(zuQdIo) || {};
    if (prefs.local === false) {
      host.appendChild(zuQdEl("div", "zu-qd-empty", zuQdL("本机统计已停用（⚙ → 套餐额度详情）", "Local stats are disabled (⚙ → Quota details)")));
      return;
    }
    var sec = zuQdEl("div", "zu-qd-sec");
    var head = zuQdEl("div", "zu-qd-sec-t", zuQdL("本机调用排行", "Local usage ranking"));
    head.appendChild(zuQdEl("span", "zu-qd-sec-n", zuQdL("仅本机调用次数，不是账号扣减额度", "Local calls only, not account deductions")));
    sec.appendChild(head);
    var tb = zuQdEl("div", "zu-qd-tb");
    tb.appendChild(zuQdRangeCtl(s, function (v) { zuQdSess.range = v; zuQdSess.offset = 0; zuQdSess.rows = null; zuQdLoadSessions(++zuQdSeq); }));
    var dimSel = zuQdEl("select", "zu-qd-sel");
    zuQdFillSel(dimSel, [["session", zuQdL("按会话", "By session")], ["project", zuQdL("按项目", "By project")], ["tool", zuQdL("按工具", "By tool")], ["agent", zuQdL("按代理", "By agent")]], s.dim);
    dimSel.addEventListener("change", function () {
      zuQdSess.dim = dimSel.value; zuQdSess.offset = 0; zuQdSess.rows = null;
      zuQdLoadSessions(++zuQdSeq);
    });
    tb.appendChild(dimSel);
    if (s.dim === "session") {
      var mgSel = zuQdEl("select", "zu-qd-sel");
      zuQdFillSel(mgSel, [["self", zuQdL("独立子会话", "Keep sub-sessions")], ["parent", zuQdL("归入父会话", "Merge into parent")]], s.merge);
      mgSel.addEventListener("change", function () {
        zuQdSess.merge = mgSel.value; zuQdSess.offset = 0; zuQdSess.rows = null;
        zuQdLoadSessions(++zuQdSeq);
      });
      tb.appendChild(mgSel);
    }
    sec.appendChild(tb);
    var sum = s.sum;
    var rankRows = s.rows || [];
    var top = rankRows.length && ZuQuotaDetailCore.isNum(rankRows[0].calls) ? rankRows[0].calls : null;
    sec.appendChild(zuQdKpis([
      { label: zuQdL("工具调用", "Calls"), value: zuQdNum(sum && sum.calls), sub: zuQdL("次 · 本机", " calls · local") },
      { label: zuQdL("关联会话", "Sessions"), value: zuQdNum(sum && sum.sessions), sub: zuQdL("个", "") },
      { label: zuQdL("最高单项", "Top single"), value: zuQdNum(top), sub: zuQdL("次", " calls") }
    ]));
    if (!rankRows.length && s.loading) { zuQdSkel(sec, 4); host.appendChild(sec); return; }
    if (!rankRows.length) {
      sec.appendChild(zuQdEl("div", "zu-qd-empty", s.rankErr ? ZuQuotaDetailCore.reasonText(s.rankErr).zh || s.rankErr : zuQdL("该范围内暂无记录", "No records in this range")));
      host.appendChild(sec);
      return;
    }
    var max = 0;
    rankRows.forEach(function (r0) { if (ZuQuotaDetailCore.isNum(r0.calls)) max = Math.max(max, r0.calls); });
    var list = zuQdEl("div");
    for (var i = 0; i < rankRows.length; i++) {
      (function (r0, idx) {
        var row = zuQdEl("div", "zu-qd-rank");
        row.appendChild(zuQdEl("span", "zu-qd-rank-i", String(idx + 1).length < 2 ? "0" + (idx + 1) : String(idx + 1)));
        var tt = zuQdEl("span", "zu-qd-rank-t", r0.label || String(r0.key || "—"));
        tt.title = String(r0.label || r0.key || "");
        row.appendChild(tt);
        var bar = zuQdEl("div", "zu-qd-rank-bar");
        var bi = zuQdEl("i");
        if (ZuQuotaDetailCore.isNum(r0.calls) && max > 0) bi.style.width = Math.max(2, Math.round(r0.calls / max * 100)) + "%";
        bar.appendChild(bi);
        row.appendChild(bar);
        row.appendChild(zuQdEl("span", "zu-qd-rank-v", ZuQuotaDetailCore.fmtInt(r0.calls) + " " + zuQdL("次 ›", " calls ›")));
        row.addEventListener("click", function () { zuQdDrillDown(r0); });
        list.appendChild(row);
      })(rankRows[i], i);
    }
    sec.appendChild(list);
    if (s.unlinked && (ZuQuotaDetailCore.isNum(s.unlinked.calls) || ZuQuotaDetailCore.isNum(s.unlinked.sessions))) {
      var ul = zuQdEl("div", "zu-qd-note");
      ul.textContent = zuQdL("未关联会话：", "Unlinked: ") + zuQdNum(s.unlinked.calls) + zuQdL(" 次 · ", " calls · ") + zuQdNum(s.unlinked.sessions) + zuQdL(" 个会话（会话行缺失，单独计数）", " sessions (missing session rows, counted separately)");
      sec.appendChild(ul);
    }
    if (s.nextOffset != null) {
      var more = zuQdEl("button", "zu-qd-btn");
      more.type = "button";
      more.style.cssText = "display:block;margin:10px auto 0";
      var totalN = s.dim === "session" && sum && ZuQuotaDetailCore.isNum(sum.sessions) ? ZuQuotaDetailCore.fmtInt(sum.sessions) + zuQdL(" 个", "") : "";
      more.appendChild(zuQdEl("span", "", zuQdL("查看全部", "Show all") + (totalN ? " " + totalN : "")));
      more.addEventListener("click", function () {
        zuQdSess.offset = zuQdSess.nextOffset;
        zuQdLoadSessions(++zuQdSeq);
      });
      sec.appendChild(more);
    }
    host.appendChild(sec);
  }
  function zuQdDrillDown(r0) {
    /* 下钻到调用记录：预置筛选并保留范围；返回时恢复下钻前的筛选与列表 */
    var prevCopy = JSON.parse(JSON.stringify(zuQdRec));
    var recSnap = JSON.parse(JSON.stringify({
      q: zuQdRec.q, range: zuQdSess.range, custom: zuQdSess.custom ? { fromMs: zuQdSess.custom.fromMs, toMs: zuQdSess.custom.toMs } : null,   /* 下钻带走会话分析的范围 */
      session: "", project: "", sessOpts: null, projOpts: null, optKey: "",
      category: zuQdRec.category, status: zuQdRec.status,
      agent: zuQdRec.agent, limit: zuQdRec.limit, cursor: null, stack: [], rows: null, total: null,
      next: null, cats: zuQdRec.cats, loading: false, err: null, disabled: false,
      drill: null, drillLabel: ""
    }));
    var drill = {}, label = String(r0.label || r0.key || "");
    if (zuQdSess.dim === "session") drill.session = recSnap.session = String(r0.key || "");
    else if (zuQdSess.dim === "project") drill.project = recSnap.project = String(r0.key || "");
    else if (zuQdSess.dim === "agent") recSnap.agent = String(r0.key || "");
    else recSnap.q = String(r0.key || "");                       /* 按工具：走搜索文本 */
    recSnap.drill = drill;
    recSnap.drillLabel = label;
    zuQdDrill = { tab: "sessions", prev: prevCopy, label: label };
    zuQdRec = recSnap;
    zuQdTab = "records";
    zuQdSeq++;
    zuQdRender();
    zuQdLoadRecords(++zuQdSeq);
  }

  /* ==================== 数据对照（仅 tool；§10 差值恒不计算） ==================== */
  function zuQdLoadCompare(force, tok) {
    var d = zuQdData;
    var prefs = zuQdPrefsOf(zuQdIo) || {};
    if (d.hist == null || force === true) {
      d.histLoading = true;
      zuQdReq("quota-detail-history", zuQdHistPayload(zuQdOv, force), tok, function (reply) {
        d.histLoading = false;
        d.hist = ZuQuotaDetailCore.normalizeHistory(reply);
        d.histFail = d.hist ? null : { status: reply && reply.status, reason: reply && reply.reason };   /* 来源说明里写清为什么没有 */
        zuQdRepaint();
      });
    }
    if (prefs.local !== false && (d.localSum == null || force === true)) {
      var win = zuQdWin(zuQdOv);
      zuQdReq("quota-detail-local", { kind: zuQdKind, view: "summary", fromMs: win.fromMs, toMs: win.toMs }, tok, function (reply) {
        d.localSum = ZuQuotaDetailCore.localEnvelope(reply);
        zuQdRepaint();
      });
      if (d.localTrend == null || force === true) {
        d.trendLoading = true;                            /* 按日对照要本机逐日逐分类（§10） */
        zuQdReq("quota-detail-local", { kind: zuQdKind, view: "trend", fromMs: win.fromMs, toMs: win.toMs }, tok, function (reply) {
          d.trendLoading = false;
          d.localTrend = ZuQuotaDetailCore.localEnvelope(reply);
          zuQdRepaint();
        });
      }
    }
  }
  function zuQdRenderCompare(host) {
    var d = zuQdData;
    var sec = zuQdEl("div", "zu-qd-sec");
    var head = zuQdEl("div", "zu-qd-sec-t", zuQdL("账号与本机数据对照", "Account vs local"));
    var tb = zuQdEl("div", "zu-qd-tb");
    tb.style.cssText = "margin-left:auto";
    tb.appendChild(zuQdRangeCtl(zuQdOv, function (v) {
      zuQdOv.range = v;
      zuQdData.hist = null; zuQdData.localSum = null; zuQdData.localTrend = null;
      zuQdLoadCompare(true, ++zuQdSeq);
    }));
    head.appendChild(tb);
    sec.appendChild(head);
    sec.appendChild(zuQdEl("div", "zu-qd-sec-n", zuQdL("账号范围 vs 本设备范围 · 单位：次", "Account scope vs this device · unit: calls")));
    var serverMap = {}, haveServer = false;
    if (d.hist) {
      d.hist.series.forEach(function (s) {
        var t = ZuQuotaDetailCore.sumSeries(s.values);
        if (t != null) { serverMap[s.id] = t; haveServer = true; } else serverMap[s.id] = null;
      });
    }
    var localMap = {};
    var haveLocal = false;
    if (d.localSum && d.localSum.data && Array.isArray(d.localSum.data.byCategory)) {
      d.localSum.data.byCategory.forEach(function (c) { localMap[c.id] = c.calls; haveLocal = true; });
    }
    var allRows = ZuQuotaDetailCore.compareRows(serverMap, localMap);
    var rows = haveServer ? allRows.filter(function (r0) { return Object.prototype.hasOwnProperty.call(serverMap, r0.id); }) : allRows;
    var sTot = null, lTot = null, anyS = false, anyL = false;
    rows.forEach(function (r0) {
      if (r0.server != null) { sTot = (sTot || 0) + r0.server; anyS = true; }
      if (r0.local != null) { lTot = (lTot || 0) + r0.local; anyL = true; }
    });
    var kpis = zuQdKpis([
      { label: zuQdL("服务端", "Server"), value: anyS ? ZuQuotaDetailCore.fmtInt(sTot) : "—", sub: zuQdL("账号范围", "account scope") },
      { label: zuQdL("本机记录", "Local"), value: anyL ? ZuQuotaDetailCore.fmtInt(lTot) : "—", sub: zuQdL("设备范围", "device scope") },
      { label: zuQdL("差值", "Delta"), value: "—", sub: zuQdL("归属未确认，不计算差值", "Attribution unverified; delta not computed") }
    ]);
    sec.appendChild(kpis);
    var table = zuQdEl("table", "zu-qd-table zu-qd-ctable");
    var thead = zuQdEl("thead");
    var htr = zuQdEl("tr");
    [zuQdL("工具分类", "Category"), zuQdL("服务端", "Server"), zuQdL("本机", "Local"), zuQdL("差值", "Delta")].forEach(function (h) {
      htr.appendChild(zuQdEl("th", "", h));
    });
    thead.appendChild(htr);
    table.appendChild(thead);
    var tbody = zuQdEl("tbody");
    rows.forEach(function (r0) {
      var m = ZuQuotaDetailCore.catMeta(r0.id);
      var tr = zuQdEl("tr");
      var td0 = zuQdEl("td");
      var wrap = zuQdEl("div", "zu-qd-cell");
      var dot = zuQdEl("span");
      dot.style.cssText = "display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:5px;vertical-align:middle;background:" + m.color;
      wrap.appendChild(dot);
      wrap.appendChild(zuQdEl("span", "", zuQdL(m.zh, m.en)));
      td0.appendChild(wrap);
      tr.appendChild(td0);
      tr.appendChild(zuQdEl("td", "num", r0.server != null ? ZuQuotaDetailCore.fmtInt(r0.server) : "—"));
      tr.appendChild(zuQdEl("td", "num", r0.local != null ? ZuQuotaDetailCore.fmtInt(r0.local) : "—"));
      tr.appendChild(zuQdEl("td", "num", "—"));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    sec.appendChild(table);
    /* 按日对照（§10）：最近的日子在前；点一天展开当天分类，同一时间只展开一天；缺失显 —，永不算差值 */
    var dayRows = ZuQuotaDetailCore.compareDays(d.hist, d.localTrend);
    if (dayRows.length) {
      var dTitle = zuQdEl("div", "zu-qd-sec-t", zuQdL("按日对照", "By day"));
      dTitle.appendChild(zuQdEl("span", "zu-qd-sec-n", zuQdL("点一天展开分类 · 本机按自然日 · 服务端按账期日", "click a day to expand · local by calendar day · server by billing day")));
      dTitle.style.cssText = "margin-top:14px";
      sec.appendChild(dTitle);
      var list = zuQdEl("div", "zu-qd-days");
      var dHead = zuQdEl("div", "zu-qd-day-h");
      [zuQdL("日期", "Date"), zuQdL("服务端", "Server"), zuQdL("本机", "Local")].forEach(function (h) { dHead.appendChild(zuQdEl("span", "", h)); });
      list.appendChild(dHead);
      var todayKey = ZuQuotaDetailCore.dayKeyOf(Date.now());
      dayRows.slice().reverse().forEach(function (day) {
        var isOpen = zuQdOv.dayKey === day.key;
        var row = zuQdEl("button", "zu-qd-day" + (isOpen ? " zu-qd-day-open" : ""));
        row.type = "button";
        row.setAttribute("aria-expanded", isOpen ? "true" : "false");
        row.appendChild(zuQdEl("span", "zu-qd-day-d", ZuQuotaDetailCore.dayLabel(day.key, day.dayMs, Date.now())));
        row.appendChild(zuQdEl("span", "num", day.server != null ? ZuQuotaDetailCore.fmtInt(day.server) : "—"));
        var lv = zuQdEl("span", "num", day.local != null ? ZuQuotaDetailCore.fmtInt(day.local) : "—");
        if (day.localState === "partial") lv.appendChild(zuQdEl("span", "zu-qd-tag", zuQdL("部分", "partial")));
        else if (day.localState === "missing" && day.key <= todayKey && d.localTrend && d.localTrend.ok) lv.appendChild(zuQdEl("span", "zu-qd-tag", zuQdL("未观测", "no data")));
        row.appendChild(lv);
        row.addEventListener("click", (function (k, wasOpen) { return function () { zuQdOv.dayKey = wasOpen ? "" : k; zuQdRepaint(); }; })(day.key, isOpen));
        list.appendChild(row);
        if (isOpen) {
          var box = zuQdEl("div", "zu-qd-day-x");
          var cats = ZuQuotaDetailCore.compareRows(day.serverBy, day.localBy);
          if (!cats.length) box.appendChild(zuQdEl("div", "zu-qd-note", zuQdL("这一天两端都没有分类数据。", "No category data on either side for this day.")));
          cats.forEach(function (c) {
            var m = ZuQuotaDetailCore.catMeta(c.id);
            var line = zuQdEl("div", "zu-qd-day-c");
            line.appendChild(zuQdEl("span", "zu-qd-day-cd", zuQdL(m.zh, m.en)));
            line.appendChild(zuQdEl("span", "num", c.server != null ? ZuQuotaDetailCore.fmtInt(c.server) : "—"));
            line.appendChild(zuQdEl("span", "num", c.local != null ? ZuQuotaDetailCore.fmtInt(c.local) : "—"));
            box.appendChild(line);
          });
          var notes = [];
          if (day.server == null) notes.push(zuQdL("服务端这一天没有数据：是缺失，不是 0。", "No server data for this day: missing, not zero."));
          if (day.local == null) notes.push(zuQdL("本机这一天没有观测：是缺失，不是 0。", "No local observation for this day: missing, not zero."));
          if (day.localState === "partial") notes.push(zuQdL("本机当天还没过完，数字会继续增长。", "The local day is still in progress; numbers will keep growing."));
          if (d.hist && d.hist.granularity === "hour") notes.push(zuQdL("「今日」范围按小时取，这里合并成一行。", "The Today range is hourly; it is merged into one row here."));
          notes.forEach(function (t) { box.appendChild(zuQdEl("div", "zu-qd-note", t)); });
          list.appendChild(box);
        }
      });
      sec.appendChild(list);
    }
    /* 数据来源与范围（§10）：可展开；哪一侧没取到就写哪一侧的原因 */
    var det = zuQdEl("details", "zu-qd-src");
    det.open = zuQdOv.srcOpen === true;                    /* 展开状态进状态：迟到回包的重绘会重建这个节点 */
    det.addEventListener("toggle", function () { zuQdOv.srcOpen = det.open === true; });
    det.appendChild(zuQdEl("summary", "", zuQdL("数据来源与范围", "Data sources and coverage")));
    var kv = zuQdEl("div", "zu-qd-kv");
    var kvAdd2 = function (k, v) { kv.appendChild(zuQdEl("span", "k", k)); kv.appendChild(zuQdEl("span", "v", v)); };
    var why = function (status, reason) {   /* 原因码有文案用文案；没有就把它当状态词查（如 not_configured）；再不行用状态；不裸显枚举串 */
      var t = ZuQuotaDetailCore.reasonText(reason), u = ZuQuotaDetailCore.statusText(reason, "source");
      if (t.zh && t.zh !== reason) return t.zh;
      if (reason && u.zh !== reason) return u.zh;
      return ZuQuotaDetailCore.statusText(status, "source").zh;
    };
    var sLine;
    if (d.hist) {
      var cov = d.hist.coverage;
      sLine = zuQdL("账号套餐历史 · ", "Plan history · ") + (d.hist.granularity === "hour" ? zuQdL("按小时", "hourly") : zuQdL("按日", "by day"));   /* 英文用 by day：那个表示「每日」的常用词恰好是轮播已下线词包的 id，带引号出现在分片里会被 overlay-status-rotator 的守护测试拦下 */
      if (cov && ZuQuotaDetailCore.isNum(cov.fromMs) && ZuQuotaDetailCore.isNum(cov.toMsExclusive)) sLine += " · " + ZuQuotaDetailCore.fmtDTShort(cov.fromMs, Date.now()) + " – " + ZuQuotaDetailCore.fmtDTShort(cov.toMsExclusive - 1, Date.now());
      if (ZuQuotaDetailCore.isNum(d.hist.fetchedAtMs)) sLine += " · " + zuQdL("获取于 ", "fetched ") + ZuQuotaDetailCore.fmtDT(d.hist.fetchedAtMs);
      if (d.hist.stale) sLine += " · " + ZuQuotaDetailCore.statusText("stale", "source").zh;
    } else if (d.histFail) sLine = zuQdL("没取到：", "Not available: ") + why(d.histFail.status, d.histFail.reason);
    else sLine = d.histLoading ? "…" : zuQdL("没有取到数据", "No data fetched");
    kvAdd2(zuQdL("服务端", "Server"), sLine);
    var lt = d.localTrend, lLine;
    if (lt && lt.disabled) lLine = ZuQuotaDetailCore.reasonText("local_disabled").zh;
    else if (lt && lt.ok && lt.status !== "unavailable") {
      lLine = zuQdL("当前设备的调用记录 · 按自然日", "This device's call records · by calendar day");
      if (lt.coverage && ZuQuotaDetailCore.isNum(lt.coverage.firstMs) && lt.coverage.firstMs > 1e12) lLine += " · " + zuQdL("最早记录 ", "earliest ") + ZuQuotaDetailCore.fmtDate(lt.coverage.firstMs);
      if (lt.status === "partial") lLine += " · " + ZuQuotaDetailCore.statusText("partial").zh;
      if (lt.reason && lt.reason !== "missing") lLine += " · " + ZuQuotaDetailCore.reasonText(lt.reason).zh;
    } else if (lt) lLine = zuQdL("没取到：", "Not available: ") + why(lt.status, lt.reason);
    else lLine = d.trendLoading ? "…" : zuQdL("没有取到数据", "No data fetched");
    kvAdd2(zuQdL("本机", "Local"), lLine);
    kvAdd2(zuQdL("口径", "Scope"), zuQdL("账号范围与本设备范围不同，两端账号关联未验证，所以不计算差值；缺失显示 —，不是 0。", "Account scope differs from this device's scope and the linkage is unverified, so no delta is computed; missing shows —, not zero."));
    det.appendChild(kv);
    sec.appendChild(det);
    var foot = zuQdEl("div", "zu-qd-note");
    foot.textContent = zuQdL("两端账号关联及统计边界未验证，仅并排参考；不代表漏记或其他设备。", "Account linkage and stat boundaries are unverified; side-by-side reference only. Not evidence of missing records or other devices.");
    sec.appendChild(foot);
    if (!haveServer && !haveLocal && !d.hist) {
      while (host.firstChild) host.removeChild(host.firstChild);
      host.appendChild(zuQdEl("div", "zu-qd-empty", d.histLoading ? "…" : zuQdL("暂无对照数据", "No compare data")));
      return;
    }
    host.appendChild(sec);
  }

  /* ==================== 额度历史（仅 mcp；§7 快照） ==================== */
  function zuQdLoadSnaps(tok) {
    var prefs = zuQdPrefsOf(zuQdIo) || {};
    if (prefs.snapshot !== true) { zuQdData.snaps = null; return; }
    zuQdData.snapsErr = false;
    zuQdReq("quota-detail-snapshots", { op: "list" }, tok, function (reply) {
      zuQdData.snaps = ZuQuotaDetailCore.normalizeSnapshots(reply);
      zuQdData.snapsErr = !zuQdData.snaps;   /* 回包不可读：记下来给界面显示原因；成功一次就清掉 */
      zuQdRepaint();
    });
  }
  function zuQdRenderHistory(host) {
    var prefs = zuQdPrefsOf(zuQdIo) || {};
    var sec = zuQdEl("div", "zu-qd-sec");
    if (prefs.snapshot !== true) {
      var em = zuQdEl("div", "zu-qd-empty");
      em.appendChild(zuQdEl("div", "", zuQdL("未开启「MCP 历史额度快照」", "Snapshot recording is off")));
      em.appendChild(zuQdEl("div", "zu-qd-note", zuQdL("在 ⚙ 设置 → 套餐额度详情 中开启后，随套餐额度刷新记录每日观测值。", "Enable it in ⚙ Settings → Quota details; daily observations are recorded with quota refreshes.")));
      var go = zuQdEl("button", "zu-qd-btn");
      go.type = "button";
      go.appendChild(zuQdEl("span", "", zuQdL("打开设置", "Open settings")));
      go.addEventListener("click", function () {
        var f = zuQdCall(zuQdIo, "openSettings");
        if (typeof f === "function") f();
      });
      em.appendChild(go);
      host.appendChild(em);
      return;
    }
    var snaps = zuQdData.snaps;
    if (!snaps) {
      if (zuQdData.snapsErr) sec.appendChild(zuQdEl("div", "zu-qd-empty", zuQdL("额度快照读取失败，点右上角「刷新」重试。", "Could not read the quota snapshots. Use Refresh to try again.")));
      else zuQdSkel(sec, 4);
      host.appendChild(sec);
      if (!zuQdData.snapsErr) zuQdLoadSnaps(zuQdSeq);
      return;
    }
    var head = zuQdEl("div", "zu-qd-sec-t", zuQdL("官方 MCP 额度观测历史", "Official MCP quota history"));
    var modeSel = zuQdEl("select", "zu-qd-sel");
    zuQdFillSel(modeSel, [["calls", zuQdL("最后观测次数", "Last observed calls")], ["pct", zuQdL("使用率", "Usage ratio")]], zuQdHeat.mode);
    modeSel.addEventListener("change", function () { zuQdHeat.mode = modeSel.value; zuQdRepaint(); });
    head.appendChild(modeSel);
    head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap";
    sec.appendChild(head);
    if (!snaps.recording) {
      sec.appendChild(zuQdEl("div", "zu-qd-note", zuQdL("快照采集未在记录（开关已开但尚未有成功结算），开启后随套餐源刷新写入。", "Recording flag off or no successful settlement yet; snapshots are written with quota refreshes.")));
    }
    if (!zuQdHeat.month) zuQdHeat.month = ZuQuotaDetailCore.startOfDay(Date.now());
    var mv = new Date(zuQdHeat.month);
    var y = mv.getFullYear(), mi = mv.getMonth();
    var all = ZuQuotaDetailCore.heatDays(snaps.days, Date.now());
    var byKey = {};
    all.forEach(function (c) { byKey[c.key] = c; });
    var weeks = ZuQuotaDetailCore.monthGrid(y, mi);
    var mPrefix = y + "-" + ZuQuotaDetailCore.pad2(mi + 1) + "-";
    var obsDays = 0, missDays = 0;
    var today = ZuQuotaDetailCore.dayKeyOf(Date.now());
    var dim = new Date(y, mi + 1, 0).getDate();
    for (var dnum = 1; dnum <= dim; dnum++) {
      var k = mPrefix + ZuQuotaDetailCore.pad2(dnum);
      if (byKey[k]) obsDays++;
      else if (k > today) continue;
      else missDays++;
    }
    var lastFetched = 0;
    snaps.days.forEach(function (dd) {
      var kk = ZuQuotaDetailCore.dayKeyOf(dd && dd.periodKey);
      var fms = dd && dd.fetchedAtMs;
      if (ZuQuotaDetailCore.isNum(fms) && (!lastFetched || fms > lastFetched)) lastFetched = fms;
    });
    var kpis = zuQdKpis([
      { label: zuQdL("覆盖周期", "Observed days"), value: String(obsDays), sub: zuQdL("有观测 · 示例月", "with observations · this month") },
      { label: zuQdL("最新观测", "Latest sample"), value: lastFetched ? ZuQuotaDetailCore.fmtDTShort(lastFetched) : "—", sub: zuQdL("非实时结算", "settled, not live") },   /* 短格式：整串日期在 KPI 大字号里会被截成「15:…」 */
      { label: zuQdL("缺失周期", "Missing days"), value: String(missDays), sub: zuQdL("未观测，不等于 0", "no observation, not zero") }
    ]);
    sec.appendChild(kpis);
    /* 今日累计观测（§7 / §9）：今天这一周期的日内观测点，一次刷新记一点；累计快照的连线，不是每小时扣费，各点不可相加 */
    var tObs = ZuQuotaDetailCore.todayObs(snaps.days, Date.now());
    var secT = zuQdEl("div", "zu-qd-sec-t", zuQdL("今日累计观测", "Today, cumulative"));
    secT.appendChild(zuQdEl("span", "zu-qd-sec-n", zuQdL("每次刷新记一点 · 不是每小时扣费", "one point per refresh · not hourly deductions")));
    secT.style.cssText = "margin-top:12px";
    sec.appendChild(secT);
    if (tObs.length) {
      var tColor = ZuQuotaDetailCore.accent("mcp");
      sec.appendChild(zuQdTrendChart(tObs.map(function (p) { return ZuQuotaDetailCore.fmtClock(p.t); }), tObs.map(function (p) { return p.t; }),
        [{ name: zuQdL("累计已用", "Cumulative used"), color: tColor, values: tObs.map(function (p) { return p.used; }), src: zuQdL("账号", "server"), unit: "calls" }]));
    } else {
      sec.appendChild(zuQdEl("div", "zu-qd-note", zuQdL("今天还没有观测：打开本详情或刷新额度时会记一点。", "No observation yet today; one is recorded when this dialog opens or quota refreshes.")));
    }
    var nav = zuQdEl("div", "zu-qd-tb");
    nav.style.cssText = "margin-top:12px;margin-bottom:6px;justify-content:space-between";

    var pv = zuQdEl("button", "zu-qd-btn");
    pv.type = "button";
    pv.setAttribute("aria-label", zuQdL("上一月", "Previous month"));
    pv.appendChild(zuQdEl("span", "", "‹"));
    pv.addEventListener("click", function () {
      var d2 = new Date(zuQdHeat.month); zuQdHeat.month = new Date(d2.getFullYear(), d2.getMonth() - 1, 1).getTime(); zuQdRepaint();
    });
    nav.appendChild(pv);
    nav.appendChild(zuQdEl("span", "zu-qd-sec-n", y + "-" + ZuQuotaDetailCore.pad2(mi + 1)));
    var nx = zuQdEl("button", "zu-qd-btn");
    nx.type = "button";
    nx.setAttribute("aria-label", zuQdL("下一月", "Next month"));
    nx.appendChild(zuQdEl("span", "", "›"));
    nx.addEventListener("click", function () {
      var d3 = new Date(zuQdHeat.month); zuQdHeat.month = new Date(d3.getFullYear(), d3.getMonth() + 1, 1).getTime(); zuQdRepaint();
    });
    nav.appendChild(nx);
    sec.appendChild(nav);
    var grid = zuQdEl("div", "zu-qd-heat-w");
    var wd = zuQdL(["一", "二", "三", "四", "五", "六", "日"], ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]);
    for (var w = 0; w < 7; w++) grid.appendChild(zuQdEl("div", "zu-qd-hd", wd[w]));
    var accentC = ZuQuotaDetailCore.accent("mcp");
    weeks.forEach(function (week) {
      week.forEach(function (dayMs) {
        if (dayMs == null) { grid.appendChild(zuQdEl("div", "")); return; }
        var k2 = y + "-" + ZuQuotaDetailCore.pad2(mi + 1) + "-" + ZuQuotaDetailCore.pad2(new Date(dayMs).getDate());
        var c = byKey[k2];
        var cell = zuQdEl("div", "zu-qd-hc");
        cell.appendChild(zuQdEl("span", "d", String(new Date(dayMs).getDate())));
        if (!c || c.state === "missing") {
          cell.classList.add("zu-qd-hmiss");
          cell.appendChild(zuQdEl("span", "v", "—"));
          cell.title = zuQdL("无观测", "No observation");
        } else {
          if (c.state === "zero") cell.appendChild(zuQdEl("span", "v", "0"));
          else if (zuQdHeat.mode === "pct") cell.appendChild(zuQdEl("span", "v", c.pct != null ? Math.round(c.pct) + "%" : "—"));
          else cell.appendChild(zuQdEl("span", "v", ZuQuotaDetailCore.fmtInt(c.used)));
          var alpha = c.pct != null ? Math.min(62, 10 + Math.round(c.pct * 0.52)) : 24;
          try { cell.style.background = "color-mix(in srgb," + accentC + " " + alpha + "%,transparent)"; } catch (e) { }
          cell.title = (zuQdL("已用 ", "Used ") + ZuQuotaDetailCore.fmtInt(c.used) + " / " + (c.limit != null ? ZuQuotaDetailCore.fmtInt(c.limit) : "—") + zuQdL(" 次 · ", " calls · ") + ZuQuotaDetailCore.fmtDT(c.dayMs));
          if (c.partial) cell.classList.add("zu-qd-hpart");
          if (c.anomaly) cell.classList.add("zu-qd-hanom");
        }
        grid.appendChild(cell);
      });
    });
    sec.appendChild(grid);
    sec.appendChild(zuQdEl("div", "zu-qd-note", zuQdL("— 无观测　0 已观测为零　角标：部分观测", "— no observation　0 observed zero　corner: partial day")));
    var foot2 = zuQdEl("div", "zu-qd-note");
    foot2.textContent = zuQdL("每周期仅展示最后成功观测值；累计快照不可相加。", "Each period shows the last successful observation only; cumulative snapshots must not be summed.");
    sec.appendChild(foot2);
    var btns = zuQdEl("div", "zu-qd-tb");
    btns.style.cssText = "margin-top:10px";
    var exJ = zuQdEl("button", "zu-qd-btn");
    exJ.type = "button";
    exJ.appendChild(zuQdIcon("download", 12));
    exJ.appendChild(zuQdEl("span", "", zuQdL("导出 JSON", "Export JSON")));
    exJ.addEventListener("click", function () {
      var save = zuQdCall(zuQdIo, "saveText");
      if (typeof save !== "function") return;
      var tok = zuQdSeq;
      zuQdReq("quota-detail-snapshots", { op: "export" }, tok, function (reply) {
        if (!zuQdOpen || tok !== zuQdSeq) return;
        if (reply && typeof reply.text === "string") save(reply.name || ("zusage-mcp-snapshots-" + ZuQuotaDetailCore.fmtDate(Date.now()) + ".json"), reply.text, "application/json");
      });
    });
    btns.appendChild(exJ);
    var clr = zuQdEl("button", "zu-qd-btn");
    clr.type = "button";
    clr.appendChild(zuQdEl("span", "", zuQdL("清理本账号快照", "Clear snapshots for this account")));
    clr.addEventListener("click", function () {
      var cf = zuQdCall(zuQdIo, "confirm");
      if (typeof cf !== "function") return;
      Promise.resolve(cf(
        zuQdL("清理 MCP 额度快照", "Clear MCP quota snapshots"),
        zuQdL("将删除本账号的全部每日快照观测（仅插件自己的快照文件，不影响额度与用量）。", "This deletes all daily observations for this account (plugin snapshot file only; quota and usage are unaffected)."),
        zuQdL("清理", "Clear")
      )).then(function (ok) {
        if (!ok) return;
        var tok2 = ++zuQdSeq;
        zuQdReq("quota-detail-snapshots", { op: "clear" }, tok2, function (reply) {
          if (!zuQdOpen || tok2 !== zuQdSeq) return;
          zuQdLoadSnaps(++zuQdSeq);
          zuQdRepaint();
        });
      });
    });
    btns.appendChild(clr);
    sec.appendChild(btns);
    host.appendChild(sec);
  }

  /* ==================== 数据装载（令牌 + epoch 准入） ==================== */
  function zuQdReq(action, extra, tok, done) {
    var io = zuQdIo;
    if (!io || typeof io.request !== "function") { done({ _err: zuQdL("插件桥不可用", "Plugin bridge unavailable") }); return; }
    var pr;
    try { pr = io.request(action, extra); } catch (e) { done({ _err: String((e && e.message) || e) }); return; }
    Promise.resolve(pr).then(function (reply) {
      if (!zuQdOpen || tok !== zuQdSeq) return;                  /* 关闭/切 Tab/改筛选后的旧回包丢弃 */
      if (reply && reply.epoch !== undefined && reply.epoch !== null) {
        if (zuQdEpoch === null) zuQdEpoch = reply.epoch;         /* 首回包采纳账号 epoch */
        else if (reply.epoch !== zuQdEpoch) {                    /* 账号已切换：丢弃并清账号数据重取 */
          zuQdEpoch = reply.epoch;
          zuQdClearAccountData();
          zuQdLoadTab(true);
          return;
        }
      }
      if (reply && reply.ok === false) {
        /* 带枚举原因的失败（主桥超时/被锁、Python 信封）：本机查询原样交给记录页的信封解析出具体文案
           （此前一律压成「查询失败」，再被 localEnvelope 记成 bad_output，真实原因全链路丢失）；其余动作用原因文案 */
        if (action === "quota-detail-local" && typeof reply.reason === "string" && reply.reason) { done(reply); return; }
        var rtxt = typeof reply.reason === "string" && reply.reason ? ZuQuotaDetailCore.reasonText(reply.reason).zh : "";
        done({ _err: rtxt || (typeof reply.error === "string" && reply.error) || zuQdL("查询失败", "Query failed") });
        return;
      }
      done(reply);
    }, function (err) {
      if (!zuQdOpen || tok !== zuQdSeq) return;
      done({ _err: String((err && err.message) || err || zuQdL("查询失败", "Query failed")) });
    });
  }
  function zuQdClearAccountData() {
    if (!zuQdData) return;
    zuQdData.summary = null; zuQdData.hist = null; zuQdData.snaps = null;
    zuQdData.localSum = null; zuQdData.localTrend = null;
    if (zuQdRec) { zuQdRec.rows = null; zuQdRec.cursor = null; zuQdRec.stack = []; }
    if (zuQdSess) { zuQdSess.sum = null; zuQdSess.rows = null; zuQdSess.offset = 0; }
  }
  function zuQdLoadOverview(force, tok) {
    var d = zuQdData;
    var prefs = zuQdPrefsOf(zuQdIo) || {};
    d.sumLoading = true;
    var sumAction = zuQdKind === "mcp" && force === true ? "quota-detail-mcp-usage" : "quota-detail-summary";
    var sumExtra = zuQdKind === "mcp" && force === true ? { force: true } : { kind: zuQdKind };
    zuQdReq(sumAction, sumExtra, tok, function (reply) {
      d.sumLoading = false;
      var src = reply && reply.mcpUsage ? reply.mcpUsage : reply;
      if (src && src._err) { d.sumErr = src._err; }
      else {
        d.sumErr = null;
        d.summary = src;
        var plan = src && src.meta && src.meta.plan && src.meta.plan.productName ? String(src.meta.plan.productName) : null;
        if (plan && zuQdRefs && zuQdRefs.sub) zuQdRefs.sub.textContent = plan + " · " + zuQdL("账号", "account");
      }
      zuQdRepaint();
    });
    if (zuQdKind === "tool" && (d.hist == null || force === true)) {
      d.histLoading = true;
      zuQdReq("quota-detail-history", zuQdHistPayload(zuQdOv, force), tok, function (reply) {
        d.histLoading = false;
        d.hist = ZuQuotaDetailCore.normalizeHistory(reply);
        d.histFail = d.hist ? null : { status: reply && reply.status, reason: reply && reply.reason };
        zuQdRepaint();
      });
    }
    if (prefs.local !== false) {
      var win = zuQdWin(zuQdOv);
      if (d.localSum == null || force === true) {
        zuQdReq("quota-detail-local", { kind: zuQdKind, view: "summary", fromMs: win.fromMs, toMs: win.toMs }, tok, function (reply) {
          d.localSum = ZuQuotaDetailCore.localEnvelope(reply);
          zuQdRepaint();
        });
      }
      if (d.localTrend == null || force === true) {
        d.trendLoading = true;
        zuQdReq("quota-detail-local", { kind: zuQdKind, view: "trend", fromMs: win.fromMs, toMs: win.toMs }, tok, function (reply) {
          d.trendLoading = false;
          d.localTrend = ZuQuotaDetailCore.localEnvelope(reply);
          zuQdRepaint();
        });
      }
    }
  }
  function zuQdLoadTab(force) {
    if (!zuQdOpen) return;
    var tok = zuQdSeq;
    if (zuQdTab === "overview") zuQdLoadOverview(force === true, tok);
    else if (zuQdTab === "records") zuQdLoadRecords(tok);
    else if (zuQdTab === "sessions") zuQdLoadSessions(tok);
    else if (zuQdTab === "compare") zuQdLoadCompare(force === true, tok);
    else if (zuQdTab === "history") zuQdLoadSnaps(tok);
  }

  /* ==================== 键盘（open 挂 / close 摘；仅打开时动作） ==================== */
  function zuQdFocusables() {
    var out = [];
    (function walk(n) {
      if (!n || !n.children) return;
      for (var i = 0; i < n.children.length; i++) {
        var c = n.children[i];
        var tag = (c.tagName || "").toLowerCase();
        var dis = c.disabled === true;
        var ti = null;
        try { ti = c.getAttribute ? c.getAttribute("tabindex") : null; } catch (e) { }
        var shown = true;
        try { if (c.hidden === true || (typeof c.getClientRects === "function" && !c.getClientRects().length)) shown = false; } catch (er) { }
        /* 隐藏元素不进集合：范围不是「自定义」时两个日期框是 hidden，焦点落上去无效，
         * 而 Tab 的默认移动已被 preventDefault 吞掉——不排除就会卡在原地再也走不下去 */
        if (!dis && shown && (tag === "button" || tag === "input" || tag === "select" || tag === "textarea" || (ti !== null && ti !== "-1"))) out.push(c);
        walk(c);
      }
    })(zuQdCard);
    return out;
  }
  function zuQdTrap(e) {
    var list = zuQdFocusables();
    if (!list.length) return;
    var ae = null;
    try { ae = zuQdDoc().activeElement; } catch (er) { }
    var idx = list.indexOf(ae);
    if (idx === -1) { e.preventDefault(); try { list[0].focus(); } catch (er) { } return; }
    var n = list.length;
    var next = e.shiftKey ? (idx <= 0 ? n - 1 : idx - 1) : (idx >= n - 1 ? 0 : idx + 1);
    e.preventDefault();
    e.stopPropagation();
    try { list[next].focus(); } catch (er) { }
  }
  function zuQdTabMove(k) {
    var defs = zuQdTabDefs();
    var i = 0;
    for (var j = 0; j < defs.length; j++) if (defs[j].id === zuQdTab) i = j;
    if (k === "Home") i = 0;
    else if (k === "End") i = defs.length - 1;
    else if (k === "ArrowLeft") i = (i - 1 + defs.length) % defs.length;
    else if (k === "ArrowRight") i = (i + 1) % defs.length;
    zuQdSwitchTab(defs[i].id);
    try { if (zuQdRefs && zuQdRefs.tabBtns[i]) zuQdRefs.tabBtns[i].focus(); } catch (e) { }
  }
  function zuQdOnKey(e) {
    if (typeof stale === "function" && stale()) {              /* 热更后旧代不再吞键 */
      zuQdUnbindKey();
      try { if (zuQdRoot && zuQdRoot.parentElement) zuQdRoot.remove(); } catch (er) { }
      zuQdRoot = null; zuQdCard = null; zuQdRefs = null; zuQdOpen = false;
      return;
    }
    if (!zuQdOpen || zuQdGrantBusy) return;
    var k = e && e.key;
    if (k === "Escape") {
      e.preventDefault();
      e.stopPropagation();                                     /* 打开期间 Escape 归弹框：先抽屉后弹框 */
      if (zuQdDrawerOn) zuQdDrawerClose();
      else zuQdClose();
      return;
    }
    if (k === "Tab") { zuQdTrap(e); return; }
    if (k === "ArrowLeft" || k === "ArrowRight" || k === "Home" || k === "End") {
      var tabs = zuQdRefs && zuQdRefs.tabs ? zuQdRefs.tabs : null;
      var ae = null;
      try { ae = zuQdDoc().activeElement; } catch (er) { }
      if (tabs && ae && tabs.contains && tabs.contains(ae)) { e.preventDefault(); zuQdTabMove(k); }
    }
  }
  function zuQdBindKey() {
    var doc = zuQdDoc();
    if (!doc || zuQdKeyBound) return;
    try { doc.addEventListener("keydown", zuQdOnKey, true); zuQdKeyBound = true; } catch (e) { zuQdFail("key", e); }
  }
  function zuQdUnbindKey() {
    var doc = zuQdDoc();
    if (!doc || !zuQdKeyBound) return;
    try { doc.removeEventListener("keydown", zuQdOnKey, true); } catch (e) { }
    zuQdKeyBound = false;
  }

  /* ==================== 打开 / 关闭 / 释放 ==================== */
  /* 旧主进程（无 quotaDetail 能力标记 §11）：弹框只显示需重启，不发起任何明细查询 */
  function zuQdOpenRestartShell(doc, wasOpen) {
    if (!zuQdRoot || !zuQdRoot.parentElement) zuQdBuildShell();
    zuQdOpen = true;
    if (!wasOpen) {
      try { zuQdOpener = doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null; } catch (e) { zuQdOpener = null; }
    }
    try { zuQdCard.style.setProperty("--zu-qd-accent", ZuQuotaDetailCore.accent(zuQdKind)); } catch (e) { }
    while (zuQdCard.firstChild) zuQdCard.removeChild(zuQdCard.firstChild);
    var head = zuQdEl("div", "zu-qd-head");
    var ico = zuQdEl("div", "zu-qd-ico");
    ico.appendChild(zuQdIcon(zuQdKind === "mcp" ? "blocks" : "wrench", 16));
    head.appendChild(ico);
    var ttw = zuQdEl("div", "zu-qd-ttw");
    var tt = zuQdEl("div", "zu-qd-tt", zuQdKind === "mcp" ? zuQdL("ZCode MCP 消耗明细", "ZCode MCP usage") : zuQdL("工具调用消耗明细", "Tool call usage"));
    tt.id = "zu-qd-title";
    ttw.appendChild(tt);
    ttw.appendChild(zuQdEl("div", "zu-qd-sub", zuQdL("需要完全重启 ZCode 后可用", "Requires a full restart of ZCode")));
    head.appendChild(ttw);
    var xb = zuQdEl("button", "zu-qd-hbtn");
    xb.type = "button";
    xb.setAttribute("aria-label", zuQdL("关闭", "Close"));
    xb.appendChild(zuQdIcon("x", 14));
    xb.addEventListener("click", function () { zuQdClose(); });
    head.appendChild(xb);
    zuQdCard.appendChild(head);
    var bd = zuQdEl("div", "zu-qd-body");
    bd.appendChild(zuQdEl("div", "zu-qd-empty", zuQdL("当前主进程版本较旧，完全重启 ZCode 后即可查看消耗明细。", "The main process is older; fully restart ZCode to view usage details.")));
    zuQdCard.appendChild(bd);
    if (!wasOpen) zuQdBindKey();
    try { zuQdRoot.style.display = "flex"; } catch (e) { }
    try { xb.focus(); } catch (e) { }
  }
  function zuQdOpenDialog(kind, io) {
    var doc = zuQdDoc();
    if (!doc || !doc.body) return;
    if (kind !== "tool" && kind !== "mcp") return;
    zuQdEnsureStyle();
    try { if (typeof window !== "undefined") window.__zusageQuotaDetail = ZuQuotaDetail; } catch (e) { }
    var wasOpen = zuQdOpen;
    var prefs0 = zuQdPrefsOf(io);
    zuQdKind = kind;
    zuQdIo = io || null;
    if (!prefs0 || prefs0.supported !== true) {
      zuQdOpenRestartShell(doc, wasOpen);
      return;
    }
    if (!zuQdRoot || !zuQdRoot.parentElement) zuQdBuildShell();
    zuQdOpen = true;
    if (!wasOpen) {
      try { zuQdOpener = doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null; } catch (e) { zuQdOpener = null; }
    }
    zuQdEpoch = null;                                          /* 每次打开重新采纳（账号可能已变） */
    zuQdSeq++;
    zuQdLocateCaps = {
      locate: prefs0.locate === true,
      reason: prefs0.locate === true ? null : (prefs0.locateReason || "no_verified_navigation"),
      grantSupported: prefs0.grantSupported === true,
      sessionsGranted: typeof prefs0.sessionsGranted === "boolean" ? prefs0.sessionsGranted : null
    };
    zuQdReq("quota-detail-caps", {}, zuQdSeq, function (reply) {
      if (reply && reply.ok && reply.caps) {
        zuQdLocateCaps = {
          locate: reply.caps.locate === true,
          reason: reply.caps.locate === true ? null : (reply.caps.locateReason || "no_verified_navigation"),
          grantSupported: reply.caps.grantSupported === true,
          sessionsGranted: typeof reply.caps.sessionsGranted === "boolean" ? reply.caps.sessionsGranted : null
        };
        if (zuQdOpen && zuQdDrawerOn && zuQdDrawerRow) zuQdDrawerShow(zuQdDrawerRow);
      }
    });
    zuQdData = { summary: null, hist: null, localSum: null, localTrend: null, snaps: null, snapsErr: false, sumLoading: true, histLoading: false, trendLoading: false, sumErr: null };
    zuQdTab = "overview";
    var rd = zuQdRangeDefault();
    zuQdOv = { range: rd, custom: null, dateErr: null, dayKey: "", srcOpen: false, source: "both", chart: "trend" };
    zuQdRec = { q: "", range: rd, custom: null, dateErr: null, category: "", status: "", agent: "", session: "", project: "", sessOpts: null, projOpts: null, optKey: "", limit: 20, cursor: null, stack: [], rows: null, total: null, next: null, cats: [], loading: false, err: null, disabled: false, drill: null, drillLabel: "" };
    zuQdSess = { range: rd, custom: null, dateErr: null, dim: "session", merge: "self", offset: 0, sum: null, rows: null, unlinked: null, nextOffset: null, loading: false, rankErr: null, sumErr: null };
    zuQdHeat = { month: null, mode: "calls" };
    zuQdDrill = null;
    try { zuQdRoot.style.display = "flex"; } catch (e) { }
    zuQdRender();
    if (!wasOpen) zuQdBindKey();
    zuQdLoadTab(true);
    try { if (zuQdRefs && zuQdRefs.close) zuQdRefs.close.focus(); } catch (e) { }
  }
  function zuQdClose() {
    zuQdSeq++;                                                 /* 在途回包全部作废 */
    zuQdOpen = false;
    zuQdGrantBusy = false;
    zuQdUnbindKey();
    zuQdClearTimer();
    var doc = zuQdDoc();
    var opener = zuQdOpener;
    zuQdOpener = null;
    try { if (zuQdRoot && zuQdRoot.parentElement) zuQdRoot.remove(); } catch (e) { }
    zuQdRoot = null; zuQdCard = null; zuQdRefs = null;
    zuQdDrawerOn = false; zuQdDrawerRow = null;
    var target = opener && opener.isConnected ? opener : null;
    if (!target) {   /* 入口已不在页面（宿主重渲染摘掉，或父浮层已随鼠标移开卸载）：退到同类入口，再退到任一入口，
     * 最后退到宿主的「上下文容量」按钮（入口就挂在它的浮层里）；都没有时只能留在原地 */
      try {
        target = doc.querySelector('.zu-qd-entry[data-zusage-qd="' + zuQdKind + '"]') || doc.querySelector(".zu-qd-entry")
          || doc.querySelector('[data-testid="chat-context-usage-trigger"]') || null;
      } catch (e) { }
    }
    if (target) { try { target.focus(); } catch (e) { } }
  }
  function zuQdRelease(io) {
    var doc = zuQdDoc();
    if (doc) {
      var btns = [];
      try { btns = doc.querySelectorAll("[data-zusage-qd]"); } catch (e) { }
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (b.__zuQdIo === io) { try { if (b.parentElement) b.parentElement.removeChild(b); } catch (e) { } }
      }
    }
    if (zuQdIo === io) zuQdClose();
  }
  function zuQdDisposeAll() {
    zuQdSeq++;
    zuQdOpen = false;
    zuQdUnbindKey();
    zuQdClearTimer();
    var doc = zuQdDoc();
    if (doc) {
      try { if (zuQdRoot && zuQdRoot.parentElement) zuQdRoot.remove(); } catch (e) { }
      try { if (zuQdStyleEl && zuQdStyleEl.parentElement) zuQdStyleEl.parentElement.removeChild(zuQdStyleEl); } catch (e) { }
      var btns = [];
      try { btns = doc.querySelectorAll("[data-zusage-qd]"); } catch (e) { }
      for (var i = 0; i < btns.length; i++) { try { if (btns[i].parentElement) btns[i].parentElement.removeChild(btns[i]); } catch (e) { } }
    }
    zuQdRoot = null; zuQdCard = null; zuQdRefs = null;
    zuQdStyleEl = null;
    zuQdIo = null; zuQdOpener = null; zuQdDrawerOn = false; zuQdDrawerRow = null;
  }

  /* ---------- 门面（名字冻结，orchestrator 接线点） ---------- */
  var ZuQuotaDetail = {
    v: 1,
    syncEntries: function (sectionEl, io) { return zuQdSyncEntries(sectionEl, io); },
    release: function (io) { return zuQdRelease(io); },
    open: function (kind, io) { return zuQdOpenDialog(kind, io); },
    close: function () { return zuQdClose(); },
    isOpen: function () { return zuQdOpen === true && !!(zuQdRoot && zuQdRoot.parentElement); },
    disposeAll: function () { return zuQdDisposeAll(); }
  };

