    /* ---------- 启动（界面分册 §3、§6、§9）：全部副作用只在这个分片里 ----------
       顺序：应用宿主主题与语言 → 建骨架 → 各模块 init（各挂各的监听、各订阅各的状态）→ 接宿主通知 → 就绪后取数。
       宿主没有给出视图工具接口（宿主过旧、或不是在宿主里打开）：按「不支持」显示，不猜任何数据。 */
    var saBoot = {
      done: false,
      unsubs: [],
      /* 宿主桥上现读上下文。真机里 window.zcode.hostContext 是活的取值器，订阅回调不带参数
         （宿主事实分册 §11）：上下文只能从桥上读，回调的入参一律不采信 */
      contextNow: function (bridge) {
        var b = bridge || (typeof window !== "undefined" ? window.zcode : null);
        var ctx = b ? b.hostContext : null;
        return ctx && typeof ctx === "object" ? ctx : null;
      },
      /* 宿主下发的标准样式变量写到根元素上（至多 200 个 -- 开头的短字符串键），主题与语言跟着 hostContext 走。
         没拿到上下文时主题与语言保持现状（缺省深色、中文），不猜 */
      applyHostContext: function (ctx) {
        var theme = "";
        var locale = "";
        if (ctx && typeof ctx === "object") {
          theme = ctx.theme === "dark" ? "dark" : "light";
          locale = typeof ctx.locale === "string" ? ctx.locale : "";
          var styles = ctx.styles;
          var variables = styles ? styles.variables : null;
          if (variables && typeof variables === "object") {
            var count = 0;
            Object.keys(variables).forEach(function (name) {
              if (count >= 200 || name.indexOf("--") !== 0 || typeof variables[name] !== "string" || variables[name].length > 1024) return;
              document.documentElement.style.setProperty(name, variables[name]);
              count += 1;
            });
          }
        }
        saI18n.setLang(locale);
        if (theme) document.documentElement.setAttribute("data-theme", theme);
        document.documentElement.setAttribute("lang", locale === "en-US" ? "en" : "zh-CN");
        document.title = saI18n.t("core.title");
        if (saStore.state) saStore.set({ theme: theme || saStore.state.theme, locale: saI18n.lang });
      },
      start: function () {
        if (saBoot.done) return;
        saBoot.done = true;
        var bridge = typeof window !== "undefined" ? window.zcode : null;
        saStore.init();
        saBoot.applyHostContext(saBoot.contextNow(bridge));
        saSkeleton.build(document);
        saActions.init();
        saItems.init();
        saDetail.init();
        saThumbs.init();
        saLightbox.init();
        saShell.init();
        if (!bridge || typeof bridge.callTool !== "function") {
          saStore.set({ snapshotStatus: "unsupported-version", phase: "unsupported-version", listLoaded: true });
          return;
        }
        if (typeof bridge.subscribe === "function") {
          var off = bridge.subscribe(function () { saBoot.applyHostContext(saBoot.contextNow(bridge)); });
          if (typeof off === "function") saBoot.unsubs.push(off);
        }
        if (typeof bridge.onResourceUpdated === "function") {
          saBoot.unsubs.push(bridge.onResourceUpdated(function (uri) { saActions.onNotify(uri); }));
        }
        if (typeof bridge.subscribeResource === "function") {
          try {
            var pending = bridge.subscribeResource(saApi.STATE_URI);
            if (pending && typeof pending.catch === "function") pending.catch(function () { /* 订阅不成：页面只是收不到通知，不影响打开时取数 */ });
          } catch (e) { /* ignore */ }
        }
        var begin = function () {
          saBoot.applyHostContext(saBoot.contextNow(bridge));   // 就绪后再对一次：初值可能晚于脚本执行到达
          saActions.start();
        };
        if (typeof bridge.ready === "function") Promise.resolve(bridge.ready()).then(begin, begin);
        else begin();
      },
      /* 关闭页面时调用：在途回包作废、对象地址回收、监听与观察器全部解绑 */
      dispose: function () {
        saBoot.unsubs.splice(0).forEach(function (off) { off(); });
        saActions.dispose();
        saItems.dispose();
        saDetail.dispose();
        saThumbs.dispose();
        saLightbox.dispose();
        saShell.dispose();
        saApi.abort();
        saSkeleton.dispose();
        saStore.dispose();
        saBoot.done = false;
      }
    };
    saBoot.start();
  })();
</script>
</body>
</html>
