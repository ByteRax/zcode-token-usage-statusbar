    /* ---------- 模块登记表与页面唯一全局命名空间 ----------
       后续分片只做两件事，不改启动：① 顶层 ZC.register("名字", {init, mount, unmount}) 登记模块；
       ② 在自己模块的 init 里 ZC.strings({zh:{…}, en:{…}}) 合并词条。
       boot（90 分片）按登记顺序逐个 init，之后统一 mount，卸载按逆序 unmount。 */
    var ZC_MODULES = [];
    /* at（T067）：可选登记位。缺省仍按分片求值序追加（append）；给出合法下标则插入该位置——
       65-visibility 用它把登记序插在 layout（最早登记）之后、composer 之前，既不破坏
       tests/community-security-regression 的卸载序钉住（逆序卸载 order[1]==="composer"、
       末位==="layout"），也不改变「逆序卸载」的其余约定。 */
    function zcRegister(name, module, at) {
      if (typeof name !== "string" || !name || !module || typeof module !== "object") return;
      for (var i = 0; i < ZC_MODULES.length; i += 1) {
        if (ZC_MODULES[i].name === name) {
          ZC_MODULES[i].module = module;
          return;
        }
      }
      if (typeof at === "number" && isFinite(at) && at >= 0 && at <= ZC_MODULES.length) {
        ZC_MODULES.splice(at, 0, { name: name, module: module });
        return;
      }
      ZC_MODULES.push({ name: name, module: module });
    }
    var ZC = {
      state: ZC_STATE,
      el: zcEl,
      clear: zcClear,
      t: zcT,
      strings: zcStrings,
      setLang: zcSetLang,
      register: zcRegister,
      modules: ZC_MODULES,
      api: zcApi
    };
    window.ZC = ZC;

    /* ---------- 响应式布局（T045，照参考页单一阈值重做）----------
       参考社区页是固定双列（左列 minmax(340px,382px) ｜ 右列 1fr，无可拖分隔条、无折叠窗格），
       断点只有一个：>880 双列 split，≤880 单列堆叠 single——与 10-css-shell 的容器查询
       （max-width: 880px）同界（<520 收弹幕的 519 规则仍是纯 CSS，不算布局档）。ZC.layout.mode(width) 保留纯函数，
       只返回 single|split。随参考一并移除的旧机制：分隔条（挂载／拖拽／键盘）、community_ui_prefs
       的 splitWidth 读写与「折叠窗格 data-zc-pane」——挂载与布局刷新因此零偏好调用、零定时器。
       showList/showDetail/cardActivated 是折叠窗格时代的钩子：新栅格里不存在窗格切换，保留为
       no-op（51-deep-link／54-list／59-detail 的防御式调用零改动、不抛错）。
       纯度：ResizeObserver 只观察根容器（unmount 断开；缺席时退化为 refresh() 手动重判），
       无周期定时器、无存储接口、零样式写入（栅格全在 10-css-shell）。 */
    var ZC_LAYOUT = { mode: "single", hub: null, ro: null };
    var ZC_LAYOUT_DUAL = 880;   /* >880 双列；≤880 单列堆叠（参考 @media (max-width: 880px) 同界） */
    var ZC_LAYOUT_TICKER = 520; /* 历史断点常量（<520 收弹幕规则已于 2026-12-29 B3 撤除，窄屏弹幕照常显示）；
                                   只作 widths.ticker 兼容口径保留，不再有 CSS 消费方 */
    /* ---- 纯函数（测试与逻辑共用；断点与 10-css-shell 的容器查询一致）---- */
    function zcLayoutMode(width) {
      var w = typeof width === "number" && isFinite(width) ? width : 0;
      return w > ZC_LAYOUT_DUAL ? "split" : "single";
    }
    function zcLayoutApply() {
      if (!ZC_LAYOUT.hub) return;
      ZC_LAYOUT.mode = zcLayoutMode(document.body.clientWidth);
    }
    function zcLayoutMount() {
      ZC_LAYOUT.hub = document.getElementById("zc-hub");
      if (!ZC_LAYOUT.hub) return;
      var RO = typeof window !== "undefined" ? window.ResizeObserver : null;
      if (typeof RO === "function") {
        try {
          ZC_LAYOUT.ro = new RO(function () { zcLayoutApply(); });
          ZC_LAYOUT.ro.observe(document.body);
        } catch (e) {
          ZC_LAYOUT.ro = null;   /* 观察器建不出来：退化为手动/事件时机测量 */
        }
      }
      zcLayoutApply();
    }
    function zcLayoutUnmount() {
      if (ZC_LAYOUT.ro) {
        try { ZC_LAYOUT.ro.disconnect(); } catch (e) { /* 断开失败不阻断卸载 */ }
        ZC_LAYOUT.ro = null;
      }
      ZC_LAYOUT.hub = null;
      ZC_LAYOUT.mode = "single";
    }
    function zcLayoutInit() {
      /* 接口面：mode 是纯函数（single|split 二档）；refresh 重测容器宽并重判（无 ResizeObserver
       * 环境的手动口径）；showList/showDetail/cardActivated 为兼容保留的 no-op 钩子；state() 只读快照。 */
      ZC.layout = {
        mode: zcLayoutMode,
        refresh: zcLayoutApply,
        showList: function () { return ZC_LAYOUT.mode; },
        showDetail: function () { return ZC_LAYOUT.mode; },
        cardActivated: function () { return ZC_LAYOUT.mode; },
        widths: { dual: ZC_LAYOUT_DUAL, ticker: ZC_LAYOUT_TICKER },
        state: function () {
          return { mode: ZC_LAYOUT.mode, observed: ZC_LAYOUT.ro !== null };
        }
      };
    }
    ZC.register("layout", { init: zcLayoutInit, mount: zcLayoutMount, unmount: zcLayoutUnmount });
