    /* ---------- 启动：全部副作用只在这个分片 ----------
       顺序：应用宿主上下文（主题/语言/宿主样式变量）→ 建壳 → 模块按登记顺序 init → 统一 mount →
       首屏落在 loading → 通知就绪（尽力而为）→ 按当前筛选取列表定四态。
       取数入口在 48-filters（T040）：筛选/分页参数与代次丢弃都在那边统一。A1 口径——首屏
       「先缓存后同步」：不带 refresh 取一次（缓存秒开），回包 source==="cache" 时紧接着静默
       补发一次 reload({refresh:true})（壳据 silentLoad 标记保持已展示列表，不闪骨架）；此后
       的重试／手动同步一律 zcRetry＝reload({refresh:true}) 强制共享刷新。
       宿主桥缺席直接落 unsupported 错误态，不猜任何数据；重试＝重新走一遍取数，代次自增，
       旧代次的迟到回包按取消结算（不落地不渲染，Promise 必然有限结算）。 */
    var ZC_BOOT = { done: false };
    function zcApplyContext(bridge) {
      var ctx = bridge && typeof bridge.hostContext === "object" ? bridge.hostContext : null;
      var theme = ctx && (ctx.theme === "dark" || ctx.theme === "light") ? ctx.theme : "dark";
      var locale = ctx && typeof ctx.locale === "string" ? ctx.locale : "";
      if (!locale && typeof navigator !== "undefined" && typeof navigator.language === "string") locale = navigator.language;
      var variables = ctx && ctx.styles && typeof ctx.styles === "object" ? ctx.styles.variables : null;
      if (variables && typeof variables === "object") {
        var count = 0;
        Object.keys(variables).forEach(function (name) {
          /* 宿主下发的标准变量写到根元素上：至多 200 个、-- 开头、短字符串键 */
          if (count >= 200 || name.indexOf("--") !== 0 || typeof variables[name] !== "string" || variables[name].length > 1024) return;
          document.documentElement.style.setProperty(name, variables[name]);
          count += 1;
        });
      }
      document.documentElement.setAttribute("data-theme", theme);
      zcSetLang(locale);
    }
    function zcNotifyReady() {
      try {
        zcApi.ready().then(function (res) {
          /* 就绪回执顺带带回插件版本（community_ready 的 version，照参考 deps.version 的来路）：
             新话题的环境签名与环境预览标签用；拿不到（旧宿主／桥缺席）保持缺省，签名里记 unknown */
          var v = res && res.ok && res.data && typeof res.data.version === "string" ? res.data.version : "";
          if (v !== "") ZC_STATE.pluginVersion = v.slice(0, 64);
        }, function () {});
      } catch (e) { /* 桥缺席或调用被拒：ready 只是尽力通知，不阻塞取数，也不产生错误态 */ }
    }
    /* ---------- 取数入口（A1）----------
       zcRetry＝手动同步／重试的统一转发：reload({refresh:true}) 强制共享刷新（工具层走条件
       请求链，If-None-Match 锚；304 便宜地续新鲜窗、unchanged 不覆盖数据）。返回结果 Promise
       （{ok,source,unchanged,items,degraded,…}；迟到代次按取消结算 {ok:false,code:"cancelled"}，
       必然有限结算——FIX-006），调用方可忽略。
       首屏不走这里：zcBoot 先不带 refresh 取一次（缓存秒开），回包 source==="cache" 才静默
       补发一次本函数（契约「首开缓存后同步」的第二步）。 */
    function zcRetry() {
      if (!ZC.filters || typeof ZC.filters.reload !== "function") return null;
      return ZC.filters.reload({ refresh: true });   /* 48-filters（T040）：唯一取数入口——代次法丢弃迟到回包 */
    }
    /* 首屏缓存命中后的静默补发：置静默标记让壳在补发的 loading 相位里保持已展示的缓存列表
       （不打断、不闪骨架），回包结算（成功／失败／取消）即摘标记。 */
    function zcBootSilentRefresh() {
      ZC_SHELL.silentLoad = true;
      var done = function () { ZC_SHELL.silentLoad = false; };
      var pending = zcRetry();
      if (pending && typeof pending.then === "function") pending.then(done, done);
      else ZC_SHELL.silentLoad = false;
    }
    function zcBootFirstLoad() {
      var first = ZC.filters && typeof ZC.filters.reload === "function" ? ZC.filters.reload() : null;
      if (!(first && typeof first.then === "function")) return;
      /* B-C 自动同步：首屏结算（成功或失败）后启动 30 秒节拍链（68-fg-sync 的 start）。
         unsupported／取数入口缺席走不到这里，自然不启动；重复 start 幂等。 */
      var zcBootArmAuto = function () {
        if (ZC.fgSync && typeof ZC.fgSync.start === "function") ZC.fgSync.start();
      };
      first.then(function (res) {
        zcBootArmAuto();
        /* 带 source 的结算口径不变，这里只读不写：缓存命中（含新鲜与降级）→ 补一次强制刷新 */
        if (res && res.ok === true && res.source === "cache") zcBootSilentRefresh();
      }, function () {
        zcBootArmAuto();   /* 首屏失败已由唯一取数入口落错误态，这里无补发；失败也照常启动自动链 */
      });
    }
    function zcBoot() {
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", zcBoot);
        return;
      }
      if (ZC_BOOT.done) return;
      ZC_BOOT.done = true;
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      zcApplyContext(bridge);
      zcShellBuild();
      zcOnState(zcShellRender);
      ZC.modules.forEach(function (entry) {
        if (entry.module && typeof entry.module.init === "function") entry.module.init({ zc: ZC });
      });
      ZC.modules.forEach(function (entry) {
        if (entry.module && typeof entry.module.mount === "function") entry.module.mount();
      });
      zcShellRender();
      if (!bridge || typeof bridge.callTool !== "function") {
        zcSetState({ phase: "error", lastError: "unsupported" });
        return;
      }
      zcNotifyReady();
      zcBootFirstLoad();
    }
    /* T058（A10 非阻断项③a 落地）：壳模块在全部业务模块之后登记——逆序卸载时最先卸载，
       spec §10「壳先于业务模块放弃全部在途工具调用」由此成立（登记序即卸载序的逆）。 */
    ZC.register("shell", zcShellModule());
    zcBoot();
