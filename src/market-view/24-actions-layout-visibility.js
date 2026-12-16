      /* ---------- 动作（回执驱动：成功才让快照刷 UI，失败保留原值并提示） ---------- */
      var SETTINGS_ACTIONS = {
        "settings.update": true, "settings.reset": true, "provider.set": true,
        "credential.set": true, "credential.clear": true, "alert.settings": true,
        "watch.setChip": true, "instrument.custom.add": true, "instrument.custom.remove": true,
      };
      async function doAction(input) {
        var res;
        try { res = parseRes(await callTool("market_action", input)); }
        catch (e) { res = null; }
        if (!res) { showToast(errText({ code: "network" })); return null; }
        if (res.ok === false) {
          showToast(errText(res.error || {}));
          if (res.error && res.error.code === "conflict") void refreshVisible(); // 冲突：提示重读，不自动覆盖
          return res;
        }
        // 改配置的动作：无论当前在哪个页都要拉一次 settings（涨跌配色/Chip 等全局态从 settings 分节回读）
        void refreshVisible();
        if (SETTINGS_ACTIONS[input.action]) void fetchSection("settings", {});
        return res;
      }

      /* ---------- 主题适配（契约 §9） ---------- */
      function applyVariables(vars) {
        if (!vars || typeof vars !== "object") return;
        var rootStyle = document.documentElement.style;
        Object.keys(vars).forEach(function (k) {
          try { rootStyle.setProperty(k, String(vars[k])); } catch (e2) { /* 忽略非法项 */ }
        });
        var md = vars["--font-text-md-size"];
        if (md) rootStyle.setProperty("--ui-font-size", String(md));
      }
      // 页面语言：词典与文案随 S.locale 换，<html lang> 也要一起换——读屏按它选语音
      // fromContext＝语言来自宿主上下文：记下来，之后以它为准（挂载还没跟上时帧里的旧语言不把页面翻回去）
      function applyLocale(loc, fromContext) {
        S.locale = loc;
        if (fromContext) S.ctxLocale = loc;
        if (document.documentElement) document.documentElement.lang = loc;
      }
      function applyTheme(ctx) {
        if (ctx && ctx.theme) document.documentElement.dataset.theme = ctx.theme === "dark" ? "dark" : "light";
        // 宿主界面语言运行时可切（宿主文档 §16.11）：上下文带来新语言就立刻整页换（词典、<html lang>），不等重拉的帧
        if (ctx && ctx.locale && ctx.locale !== S.locale) applyLocale(ctx.locale, true);
        if (ctx && ctx.styles && ctx.styles.variables) applyVariables(ctx.styles.variables);
      }

      /* ---------- 布局（按视图内容宽度，ResizeObserver 量根节点） ---------- */
      var ro = null;
      function layoutOf(width) {
        if (width >= 1360) return "wide";
        if (width >= 720) return "mid";
        return "narrow";
      }
      function observeLayout() {
        if (typeof ResizeObserver === "function") {
          ro = new ResizeObserver(function (entries) {
            var w = entries && entries[0] && entries[0].contentRect ? entries[0].contentRect.width : document.body.clientWidth;
            applyLayout(w);
            refitCanvases();   // 同一布局档内盒子照样在变（拖侧栏、拖窗口高度）：档没换不重渲，已画的画布在这里按新尺寸重画
          });
          ro.observe(document.body);
        }
        // 换屏幕／页面缩放改的是像素比，盒子可能不变（ResizeObserver 不报）：按当前像素比挂一条分辨率媒体查询盯着
        watchPixelRatio();
        applyLayout(document.body.clientWidth);
      }
      function applyLayout(width) {
        var lay = layoutOf(width);
        if (lay === S.layout) { document.documentElement.dataset.layout = lay; return; }
        var wasWide = S.layout === "wide";
        S.layout = lay;
        document.documentElement.dataset.layout = lay;
        narrowMarks();
        // 布局档变化改变可见分节（wide 才有 rail）；进出 wide 时补拉/停拉
        if (S.booted && (lay === "wide" || wasWide)) void fetchSection("rail", {});
        patchOrRender(true);
        sendVisibility();
      }
      // <380 的列宽档（照冻结目标 HTML 的 max-width:380 断点，挂 data-narrow 属性由 CSS 生效）
      // 芯片行横向可滚：类目多、栏窄时放不下，选中的那枚要完整露出来（否则切到靠后的类目时它正被切在边上）。
      // 只滚芯片行自己，不动列表的纵向滚动；没有布局尺寸（夹具）时不滚。
      function revealSelectedChip() {
        var chips = $("mktContent") ? $("mktContent").querySelector(".chips") : null;
        var sel = chips && chips.querySelector(".sel");
        if (!sel) return;
        var cr = chips.getBoundingClientRect(), sr = sel.getBoundingClientRect();
        if (!cr.width || !sr.width) return;
        // 芯片行每次整渲都是新建的（从最左开始），只会出现「选中项在右边被切」这一种情况
        var over = sr.right - cr.right;
        if (over > 0.5) chips.scrollLeft = over;
      }
      function narrowMarks() {
        var narrow = S.layout === "narrow" && document.body.clientWidth <= 380;
        ["table-head", "asset-row", "pane-head", "statusbar", "breadth"].forEach(function (cls) {
          var nodes = document.querySelectorAll("." + cls);
          for (var i = 0; i < nodes.length; i++) {
            nodes[i].classList.toggle(cls + "-narrow", narrow && cls !== "breadth");
            if (cls === "breadth") nodes[i].classList.toggle("breadth-narrow", narrow);
          }
        });
      }

      /* ---------- 可见性（契约 §6：visibilityState + IntersectionObserver + ResizeObserver → view.visibility） ---------- */
      var io = null;
      function computeVisible() {
        return document.visibilityState === "visible" && S.intersecting;
      }
      function sendVisibility() {
        if (!S.booted) return;
        var vis = computeVisible();
        S.visible = vis;
        var input = { action: "view.visibility", visible: vis, page: S.page };
        if (vis) {
          S.lastVisAt = Date.now();
          if (S.detail.instrumentId) input.detail = { instrumentId: S.detail.instrumentId, period: S.detail.period };
          var rows = visibleRowIds();
          if (rows.length) input.rows = rows.slice(0, VIS_ROWS_MAX);
          if (S.page === "calendar" && finite(S.cal.fromMs) && finite(S.cal.toMs)) {
            input.calendar = { fromMs: S.cal.fromMs, toMs: S.cal.toMs };   // 日历窗口进入采集需求（契约 §4/§6）
          }
          if (S.page === "news") input.news = true;   // 资讯页登记 news.feed 需求（契约 §6）
          if (S.page === "funds") input.funds = true;   // 基金估值/净值采集需求（契约增补 §7 LK-11）
          if (S.page === "sectors") input.sectors = true;   // 板块列表采集需求（契约增补 §7 LK-11，V4）
          if (S.page === "dataCenter" && S.dc) input.dc = { list: S.dc.list };   // 数据中心当前列表的采集需求（契约增补 §7 LK-11）
        }
        void callTool("market_action", input).then(function () { /* 恒 ok，无需处理 */ }).catch(function () {});
      }
      function visibleRowIds() {
        var pane = $("mktContent").querySelector(".rows");
        var out = [];
        if (pane) {
          var kids = pane.children;
          for (var i = 0; i < kids.length && out.length < VIS_ROWS_MAX; i++) {
            var id = kids[i].getAttribute("data-instrument-id");
            if (id) out.push(id);
          }
        }
        return out;
      }
      function observeVisibility() {
        document.addEventListener("visibilitychange", function () { onVisChanged(); });
        if (typeof IntersectionObserver === "function") {
          io = new IntersectionObserver(function (entries) {
            var e0 = entries && entries[0];
            S.intersecting = !!(e0 && e0.isIntersecting);
            onVisChanged();
          }, { threshold: 0.01 });
          io.observe(document.body);
        }
      }
      function onVisChanged() {
        var vis = computeVisible();
        if (vis === S.visible) return;
        sendVisibility(); // 隐藏必报 visible:false；可见即续约
        if (vis) void refreshVisible();
      }
      // 30 秒tick：可见期续报 + peer 角色自拉（引擎无推送）
      setInterval(function () {
        if (!S.booted) return;
        var now = Date.now();
        if (S.visible && now - S.lastVisAt >= RENEW_MS - 500) sendVisibility();
        if (S.visible && S.engine && S.engine.role === "peer" && now - S.peerLastPull >= RENEW_MS - 500) {
          S.peerLastPull = now;
          refreshVisible();
        }
      }, 1000);

