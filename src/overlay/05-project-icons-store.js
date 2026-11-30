  /* ---------- issue #549 项目自定义图标 · 文档级 store 单例（specs/project-custom-icons.md §4/§5.1） ----------
   * 主进程是唯一真值：本单例经 pluginRequest 只读探测与动作提交，快照经 __zusageProjectIcons
   * 推送更新（gen=revision 去重，旧代丢弃）。旧主进程对未知动作统一回 ok:false（unknown
   * action），据此进入「主进程不支持」降级：入口隐藏、设置页提示，无重复探测风暴（单飞+缓存，
   * 打开 picker/设置时允许强制重探一次以覆盖「冷文件已重启」的场景）。渲染端绝不写
   * localStorage 第二真值。 */
  var zuPicoStore = (function () {
    var st = {
      probed: false, probing: false, supported: null,   // supported: true/false/null（null=尚未探测）
      state: "ok", enabled: true, revision: 0, entries: {},   // entries: key->{host,id,icon,rev}
      subs: [], gen: 0
    };
    function keyOf(host, id) { return JSON.stringify([host, id]); }
    function entryOf(host, id) {
      var e = st.entries[keyOf(host, id)];
      return e || null;
    }
    function notify() {
      for (var i = 0; i < st.subs.length; i++) {
        try { st.subs[i](); } catch (e) { try { FATAL.picoErr = String((e && e.message) || e); } catch (e2) { } }
      }
    }
    function absorbEntries(arr) {
      var next = {};
      if (Array.isArray(arr)) {
        for (var i = 0; i < arr.length; i++) {
          var e = arr[i];
          if (e && typeof e.host === "string" && typeof e.id === "string" && typeof e.icon === "string") {
            next[keyOf(e.host, e.id)] = { host: e.host, id: e.id, icon: e.icon, rev: e.rev };
          }
        }
      }
      st.entries = next;
    }
    function absorb(data) {
      if (!data || typeof data !== "object") return;
      var rev = typeof data.revision === "number" ? data.revision : -1;
      if (rev >= 0 && rev < st.revision) return;   // 旧快照丢弃（按 revision 单调）
      st.revision = rev >= 0 ? rev : st.revision;
      if (typeof data.enabled === "boolean") st.enabled = data.enabled;
      if (typeof data.state === "string") st.state = data.state;
      absorbEntries(data.entries);
      st.gen++;
    }
    /* 单飞探测：主进程不支持时缓存 false；picker/设置入口打开可 force 重探（覆盖「冷文件
     * 刚重启、能力已就绪」——旧判定不得永久锁死）。 */
    function probe(force) {
      if (st.probing) return;
      if (!force && (st.probed || st.supported !== null)) return;
      st.probing = true;
      pluginRequest("project-icons-read", {}, function (res) {
        st.probing = false;
        st.probed = true;
        if (!res || typeof res !== "object" || res.ok !== true || res.protocol !== 1) {
          st.supported = false;
          notify();
          return;
        }
        st.supported = true;
        st.state = typeof res.state === "string" ? res.state : "ok";
        st.enabled = res.enabled === true;
        st.revision = typeof res.revision === "number" ? res.revision : 0;
        absorbEntries(res.entries);
        st.gen++;
        notify();
      });
    }
    /* 动作封装：8s 超时兜底（回执经 __zusagePluginResult；主进程死亡/窗口销毁时不挂死）。
     * 超时按 {ok:false,error:"timeout"} 回调，不改 supported 判定（下次动作再验）。 */
    function request(action, payload, done) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        done({ ok: false, error: "timeout" });
      }, 8000);
      if (timer && typeof timer.unref === "function") timer.unref();
      try {
        pluginRequest(action, payload, function (res) {
          if (settled) return;
          settled = true;
          if (typeof clearTimeout === "function") clearTimeout(timer);
          done(res || { ok: false, error: "bad-reply" });
        });
      } catch (e) {
        if (settled) return;
        settled = true;
        if (typeof clearTimeout === "function") clearTimeout(timer);
        done({ ok: false, error: "timeout" });
      }
    }
    function applyReply(res, done) {
      if (res && res.ok === true) {
        st.supported = true;
        st.state = "ok";
        if (typeof res.revision === "number") st.revision = res.revision;
        /* 成功提交后不增量改本地快照：等 __zusageProjectIcons 广播统一换代（多窗一致）。
         * 广播丢失（窗口刚销毁等）时下次 probe/动作会带回真值。 */
      } else if (res && typeof res.error === "string" && res.error.indexOf("unknown action") === 0) {
        st.supported = false;   // 旧主进程：回执即能力判定
      }
      done(res);
    }
    return {
      probe: probe,
      get: function () { return st; },
      entryOf: entryOf,
      iconOf: function (host, id) { var e = entryOf(host, id); return e ? e.icon : ""; },
      ready: function () { return st.supported === true && st.state === "ok" && st.enabled === true; },
      surfacesActive: function () { return st.supported === true && st.state === "ok" && st.enabled === true && Object.keys(st.entries).length > 0; },
      hasAny: function () { return st.supported === true && Object.keys(st.entries).length > 0; },
      subscribe: function (fn) {
        if (typeof fn !== "function") return function () { };
        st.subs.push(fn);
        return function () {
          var at = st.subs.indexOf(fn);
          if (at >= 0) st.subs.splice(at, 1);
        };
      },
      set: function (host, id, icon, expectedRev, done) {
        request("project-icon-set", { host: host, id: id, icon: icon, expectedRev: expectedRev == null ? null : expectedRev }, function (res) { applyReply(res, done); });
      },
      reset: function (host, id, expectedRev, done) {
        request("project-icon-reset", { host: host, id: id, expectedRev: expectedRev == null ? null : expectedRev }, function (res) { applyReply(res, done); });
      },
      setEnabled: function (enabled, expectedRevision, done) {
        request("project-icons-enable", { enabled: enabled === true, expectedRevision: expectedRevision }, function (res) { applyReply(res, done); });
      },
      /* 主进程推送入口：写成功后广播到全部可信窗口；gen=revision 单调去重 */
      onPush: function (data) {
        if (stale()) return;
        if (!data || typeof data !== "object") return;
        if (data.state && data.state !== "ok") { st.state = data.state; notify(); return; }
        absorb(data);
        if (st.supported !== true) { st.supported = true; st.probed = true; }
        notify();
      },
      dispose: function () {
        st.subs.length = 0;
      }
    };
  })();
  /* 推送挂载：新代际直接覆盖旧 handler（主进程 executeJavaScript 永远调到最新安装的一份） */
  try { window.__zusageProjectIcons = function (data) { if (typeof zuPicoStore === "object" && zuPicoStore) zuPicoStore.onPush(data); }; } catch (e) { }
