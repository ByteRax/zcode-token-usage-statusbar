    /* ---------- 左侧导航显示开关（T024）----------
       「在左侧导航显示」一个偏好、两处控件：宽容器放工具栏槽位（#zc-toolbar-nav-slot，
       52-chrome 留的空位），窄容器（容器 <760，纯 CSS 切换）收进设置浮层行
       （#zc-settings-nav-slot，52 只留空槽，每次打开浮层由本模块重建）。两处读同一份
       ZC_NAV.prefs，任一处切换后两处一起刷新。
       流程：启动与每次浮层打开都经 community_preferences 重读同步；点击先乐观更新，
       再按 CAS 写 community_settings（expectedRevision + confirmed，契约 §5.2）——成功以
       回包 {revision, sidebarVisible} 为准；conflict 以回包 current 为准同步并 toast（不自动
       再写）；其它失败回滚到切换前的值并 toast 失败原因；在途期间控件 disabled 防重复。
       开关只写偏好、只刷新控件：不触碰视图生命周期，没有卸载自身、清状态、跳转的路径。
       偏好只在扩展侧持久化，页面不碰任何存储 API。
       T030 生命周期补强（specs/community.md §10「关闭实例注销引用并取消无订阅请求」）：
       epoch 挂载代次——mount/unmount 各自增；读与写在途回包按发出时的代次核对，代次已变
       （视图关闭后迟到的回包）整体丢弃：不改状态、不渲染、不 toast、不回滚；在途写的
       超时定时器句柄登记在 ZC_NAV.writeTimer，unmount 兜底清掉，关视图即零挂起定时器。
       T066 同区第二枚开关「未读提醒」（nav.unread.*）：同一槽位（工具栏槽并列、浮层行同格
       并列），缺省关；偏好按账号落扩展侧本地数据（community-local.cjs 的 unreadRemind），
       读写走 community_local 工具（本地文件，零网络零 CAS——本地布尔上次写胜）；点击乐观
       更新→写→成功以回包 unreadRemind 为准并把回包汇入 ZC.unread（67-unread 同步圆点）、
       失败回滚并 toast；在途 disabled 防重复，超时定时器登记 ZC_NAV.unreadTimer，unmount
       兜底清掉。圆点渲染归 67-unread（本模块只建开关与写偏好，可访问名基串 nav.unread.label
       由 67 按未读态补「有未读动态」后缀）。 */
    var ZC_NAV = {
      prefs: { sidebarVisible: false, revision: 0, loaded: false },
      unreadRemind: false,
      pending: false, unreadPending: false,
      barSwitch: null, panelSwitch: null, unreadBar: null, unreadPanel: null,
      toastTimer: null,
      epoch: 0, writeTimer: null, unreadTimer: null
    };
    var ZC_NAV_TOAST_MS = 3200;
    var ZC_NAV_STRINGS = {
      zh: {
        "nav.label": "在左侧导航显示",
        "nav.unread.label": "未读提醒",
        "nav.toast.conflict": "设置已在别处更新，已同步",
        "nav.toast.fail": "导航开关保存失败：{message}",
        "nav.unread.toast.fail": "未读提醒开关保存失败：{message}"
      },
      en: {
        "nav.label": "Show in sidebar",
        "nav.unread.label": "Unread alerts",
        "nav.toast.conflict": "Settings changed elsewhere; now in sync",
        "nav.toast.fail": "Failed to save the sidebar setting: {message}",
        "nav.unread.toast.fail": "Failed to save the unread-alerts setting: {message}"
      }
    };
    function zcNavT(key, vars) {
      return zcT("nav." + key, vars);
    }
    /* T066：开关基名给 67-unread 复用（圆点可访问名＝基名＋未读后缀；经本函数转发，
     * 67 不直接 zcT 跨模块字面量键——文案表守卫只认全局表里的直接引用）。 */
    function zcNavUnreadLabel() {
      return zcNavT("unread.label");
    }
    /* 校验偏好形状：读回包 {preferences:{sidebarVisible,revision}} 与冲突回包 current 共用；
       缺字段／类型不对一律不采纳（契约 §5.1 的容错口径），返回 null 表示维持现值 */
    function zcNavReadShape(obj) {
      if (!obj || typeof obj !== "object") return null;
      var p = obj.preferences && typeof obj.preferences === "object" ? obj.preferences : obj;
      if (typeof p.sidebarVisible !== "boolean") return null;
      if (typeof p.revision !== "number" || !(p.revision >= 0) || p.revision % 1 !== 0) return null;
      return { sidebarVisible: p.sidebarVisible, revision: p.revision };
    }
    function zcNavToast(text) {
      /* 2026-12-29：全局 toast 的显隐时序（is-shown 类＋时长＋截断）统一归 60-composer——
         全局样式里 .zc-toast 基态透明，只靠 hidden=false 的旧直显路径会看不见 */
      try {
        if (typeof ZC.composer === "object" && ZC.composer && typeof ZC.composer.toast === "function") { ZC.composer.toast(text); return; }
      } catch (e) { /* 回退到本模块的直显路径 */ }
      var host = document.getElementById("zc-toast");
      if (!host) return;
      zcClear(host);
      if (host.classList) host.classList.add("is-shown");
      host.appendChild(document.createTextNode(text));
      host.hidden = false;
      if (ZC_NAV.toastTimer != null) clearTimeout(ZC_NAV.toastTimer);
      ZC_NAV.toastTimer = setTimeout(function () {
        ZC_NAV.toastTimer = null;
        host.hidden = true;
        zcClear(host);
      }, ZC_NAV_TOAST_MS);
    }
    /* 两处控件一起刷：只在节点仍在文档里时写（浮层关闭后旧引用自然失联） */
    function zcNavRender() {
      var checked = ZC_NAV.prefs.sidebarVisible ? "true" : "false";
      [ZC_NAV.barSwitch, ZC_NAV.panelSwitch].forEach(function (btn) {
        if (!btn || !btn.isConnected) return;
        btn.setAttribute("aria-checked", checked);
        btn.disabled = ZC_NAV.pending;
      });
    }
    /* T066：未读提醒两处控件一起刷。开关状态的唯一事实源是 ZC.unread（67-unread 的状态资源
     * 投影镜像；本模块只在乐观更新与写回包时经 ingest 驱动它）；67 缺席（分片切片沙箱）时
     * 退回本模块的乐观镜像值。aria-checked/disabled 只刷开关本体；圆点与可访问名后缀归
     * 67-unread 的 render（经它统一刷，不在这里碰圆点节点）。 */
    function zcNavUnreadRender() {
      var remind = (ZC.unread && typeof ZC.unread.state === "function" && ZC.unread.state().remind === true) || ZC_NAV.unreadRemind === true;
      var checked = remind ? "true" : "false";
      [ZC_NAV.unreadBar, ZC_NAV.unreadPanel].forEach(function (btn) {
        if (!btn || !btn.isConnected) return;
        btn.setAttribute("aria-checked", checked);
        btn.disabled = ZC_NAV.unreadPending;
      });
      if (ZC.unread && typeof ZC.unread.render === "function") ZC.unread.render();
    }
    function zcNavToolbarSwitch() {
      var btn = zcEl("button", {
        id: "zc-nav-switch", class: "zc-btn zc-chrome-btn zc-nav-toggle", type: "button",
        role: "switch", "aria-checked": "false", "aria-label": zcNavT("label")
      });
      btn.appendChild(zcEl("span", { class: "zc-chrome-switch", "aria-hidden": "true" }));
      btn.appendChild(zcEl("span", { class: "zc-chrome-text", text: zcNavT("label") }));
      btn.addEventListener("click", zcNavOnToggle);
      return btn;
    }
    function zcNavPanelSwitch() {
      var btn = zcEl("button", {
        id: "zc-chrome-nav-switch", class: "zc-chrome-switch", type: "button",
        role: "switch", "aria-checked": "false", "aria-label": zcNavT("label")
      });
      btn.addEventListener("click", zcNavOnToggle);
      return btn;
    }
    /* T066：「未读提醒」开关两处构造（外观与「在左侧导航显示」同皮：工具栏 pill 按钮、浮层小 pill） */
    function zcNavUnreadToolbarSwitch() {
      var btn = zcEl("button", {
        id: "zc-unread-switch", class: "zc-btn zc-chrome-btn zc-nav-toggle", type: "button",
        role: "switch", "aria-checked": "false", "aria-label": zcNavT("unread.label")
      });
      btn.appendChild(zcEl("span", { class: "zc-chrome-switch", "aria-hidden": "true" }));
      btn.appendChild(zcEl("span", { class: "zc-chrome-text", text: zcNavT("unread.label") }));
      btn.addEventListener("click", zcNavUnreadOnToggle);
      return btn;
    }
    function zcNavUnreadPanelSwitch() {
      var btn = zcEl("button", {
        id: "zc-chrome-unread-switch", class: "zc-chrome-switch", type: "button",
        role: "switch", "aria-checked": "false", "aria-label": zcNavT("unread.label")
      });
      btn.addEventListener("click", zcNavUnreadOnToggle);
      return btn;
    }
    /* 设置浮层打开时由 52-chrome 调用：重建开关行内容并重读偏好（浮层开着时别人可能改过）。
     * 同格并列两枚开关（T066）：侧栏开关在前、未读提醒在后，各自带可见标签。 */
    function zcNavPanelOpened() {
      var slot = document.getElementById("zc-settings-nav-slot");
      if (!slot) return;
      zcClear(slot);
      slot.appendChild(zcEl("span", { class: "zc-chrome-row-label", text: zcNavT("label") }));
      var btn = zcNavPanelSwitch();
      slot.appendChild(btn);
      ZC_NAV.panelSwitch = btn;
      slot.appendChild(zcEl("span", { class: "zc-chrome-row-label", text: zcNavT("unread.label") }));
      var unreadBtn = zcNavUnreadPanelSwitch();
      slot.appendChild(unreadBtn);
      ZC_NAV.unreadPanel = unreadBtn;
      zcNavRender();
      zcNavUnreadRender();
      zcNavSync();
    }
    function zcNavSync() {
      var epoch = ZC_NAV.epoch;   /* T030：卸载换代后迟到的读回包整体丢弃 */
      var reading;
      try { reading = ZC.api.preferences(); } catch (e) { return; }   /* 缺桥：保持缺省，不阻塞界面 */
      reading.then(function (res) {
        if (epoch !== ZC_NAV.epoch) return;   /* 已卸载/重挂：旧代次读回包不回写界面 */
        if (ZC_NAV.pending) return;   /* 在途写优先，迟到或并发的旧读不回写界面 */
        if (!res || !res.ok) return;  /* 读失败保持当前值，不打扰 */
        var shape = zcNavReadShape(res.data);
        if (!shape) return;
        ZC_NAV.prefs.sidebarVisible = shape.sidebarVisible;
        ZC_NAV.prefs.revision = shape.revision;
        ZC_NAV.prefs.loaded = true;
        zcNavRender();
      }, function () { /* 网络层失败同上：静默保持 */ });
    }
    /* ---------- CAS 写：直连 community_settings ----------
       不走 ZC.api.settings：40-api 的 zcApiNormalize 把 {ok:false,error:"conflict"} 归一成
       code="unknown" 并丢掉 current（specs/community-bridge-contract.md §5.2 的冲突负载拿不
       回来）。这里以同一份载荷（expectedRevision／sidebarVisible／confirmed:true）直调
       callTool，用 zcApiUnwrap 解包并保留 error 与 current；超时兜底与 40-api 同参数。 */
    function zcNavWrite(expected, next) {
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.callTool !== "function") {
        return Promise.resolve({ ok: false, code: "unsupported" });
      }
      var timer = null;
      var done = false;
      return new Promise(function (resolve) {
        var settle = function (result) {
          if (done) return;
          done = true;
          /* 正常结算：句柄出清（T057 D1：只清自己的槽位，且必须在本地 timer 置 null 前比对——
             W1 迟到结算时 W2 可能已把新句柄登记进同一名槽，无条件清空会在「W1 在途→关闭→
             重开→toggle 发 W2→W1 迟到结算→再关闭」交错下漏清 W2 的 15s 超时定时器） */
          if (ZC_NAV.writeTimer === timer) ZC_NAV.writeTimer = null;
          if (timer != null) { clearTimeout(timer); timer = null; }
          resolve(result);
        };
        timer = setTimeout(function () {
          if (ZC_NAV.writeTimer === timer) ZC_NAV.writeTimer = null;   /* 超时自清槽位（与 settle 同口径） */
          timer = null;
          settle({ ok: false, code: "timeout" });
        }, ZC_API_TIMEOUT_MS);
        ZC_NAV.writeTimer = timer;   /* T030：句柄交卸载路径兜底（settle/unmount 都会清） */
        if (timer && typeof timer.unref === "function") timer.unref();
        var pending;
        try {
          pending = Promise.resolve(bridge.callTool("community_settings", {
            expectedRevision: expected,
            sidebarVisible: next,
            confirmed: true
          }));
        } catch (e) {
          pending = Promise.reject(e);
        }
        pending.then(function (res) {
          var data = zcApiUnwrap(res);
          if (!data || typeof data !== "object") { settle({ ok: false, code: "network" }); return; }
          if (data.ok === false) {
            settle({
              ok: false,
              code: typeof data.error === "string" ? data.error : "unknown",
              current: data.current
            });
            return;
          }
          settle({ ok: true, data: data });
        }, function () {
          settle({ ok: false, code: "network" });
        });
      });
    }
    function zcNavOnToggle() {
      if (ZC_NAV.pending) return;   /* 在途防重复 */
      var epoch = ZC_NAV.epoch;   /* T030：卸载后迟到的写回包整体丢弃（不回滚不渲染不 toast） */
      var prev = ZC_NAV.prefs.sidebarVisible;
      var expected = ZC_NAV.prefs.revision;
      var next = !prev;
      ZC_NAV.pending = true;
      ZC_NAV.prefs.sidebarVisible = next;   /* 乐观更新，CAS 结果落地前先让界面响应 */
      zcNavRender();
      zcNavWrite(expected, next).then(function (res) {
        if (epoch !== ZC_NAV.epoch) return;   /* 已卸载/重挂：旧代次写回包按丢弃处理 */
        ZC_NAV.pending = false;
        if (res && res.ok) {
          var data = res.data || {};
          if (typeof data.sidebarVisible === "boolean") ZC_NAV.prefs.sidebarVisible = data.sidebarVisible;
          if (typeof data.revision === "number" && data.revision >= 0) ZC_NAV.prefs.revision = data.revision;
          ZC_NAV.prefs.loaded = true;
          zcNavRender();
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        if (code === "conflict") {
          var shape = zcNavReadShape(res && res.current);
          if (shape) {
            ZC_NAV.prefs.sidebarVisible = shape.sidebarVisible;   /* 以 current 为准单次 reconcile */
            ZC_NAV.prefs.revision = shape.revision;
            ZC_NAV.prefs.loaded = true;
            zcNavRender();
            zcNavToast(zcNavT("toast.conflict"));
            return;   /* 不自动再写，用户看得到最新值后再决定 */
          }
          code = "unknown";   /* 冲突回包损坏：按普通失败回滚 */
        }
        ZC_NAV.prefs.sidebarVisible = prev;   /* 回滚到切换前的值 */
        zcNavRender();
        zcNavToast(zcNavT("toast.fail", { message: zcT(ZC_ERROR_CODES[code] ? "error." + code : "error.unknown") }));
      });
    }
    /* ---------- T066「未读提醒」写：community_local 本地布尔（无 CAS，上次写胜） ----------
       与 66-favorites 同一工具、同一回包形状（快照含 unreadRemind；扩展侧附带 unread 计算）。
       超时兜底与侧栏写同参数（ZC_API_TIMEOUT_MS），句柄登记 ZC_NAV.unreadTimer 交卸载兜底。 */
    function zcNavUnreadWrite(next) {
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.callTool !== "function") {
        return Promise.resolve({ ok: false, code: "unsupported" });
      }
      var timer = null;
      var done = false;
      return new Promise(function (resolve) {
        var settle = function (result) {
          if (done) return;
          done = true;
          if (ZC_NAV.unreadTimer === timer) ZC_NAV.unreadTimer = null;
          if (timer != null) { clearTimeout(timer); timer = null; }
          resolve(result);
        };
        timer = setTimeout(function () {
          if (ZC_NAV.unreadTimer === timer) ZC_NAV.unreadTimer = null;
          timer = null;
          settle({ ok: false, code: "timeout" });
        }, ZC_API_TIMEOUT_MS);
        ZC_NAV.unreadTimer = timer;
        if (timer && typeof timer.unref === "function") timer.unref();
        var pending;
        try {
          pending = Promise.resolve(bridge.callTool("community_local", { action: "unreadRemind", enabled: next }));
        } catch (e) {
          pending = Promise.reject(e);
        }
        pending.then(function (res) {
          var data = zcApiUnwrap(res);
          if (!data || typeof data !== "object") { settle({ ok: false, code: "network" }); return; }
          if (data.ok === false) {
            settle({ ok: false, code: typeof data.error === "string" ? data.error : "unknown" });
            return;
          }
          settle({ ok: true, data: data });
        }, function () {
          settle({ ok: false, code: "network" });
        });
      });
    }
    function zcNavUnreadOnToggle() {
      if (ZC_NAV.unreadPending) return;   /* 在途防重复 */
      var epoch = ZC_NAV.epoch;   /* 卸载换代后迟到的写回包整体丢弃 */
      var prev = (ZC.unread && typeof ZC.unread.state === "function") ? ZC.unread.state().remind === true : ZC_NAV.unreadRemind === true;
      var next = !prev;
      ZC_NAV.unreadPending = true;
      ZC_NAV.unreadRemind = next;   /* 乐观镜像（67 缺席时兜底显示） */
      if (ZC.unread && typeof ZC.unread.ingest === "function") ZC.unread.ingest({ remind: next });   /* 乐观更新（has 不动） */
      zcNavUnreadRender();
      zcNavUnreadWrite(next).then(function (res) {
        if (epoch !== ZC_NAV.epoch) return;
        ZC_NAV.unreadPending = false;
        if (res && res.ok) {
          var data = res.data || {};
          if (typeof data.unreadRemind === "boolean") ZC_NAV.unreadRemind = data.unreadRemind;
          zcNavUnreadRender();
          /* 回包汇入 67-unread：圆点与可访问名后缀按 {unreadRemind, unread} 即时刷新
           * （旧扩展回包无 unread 键：has 不动，等资源投影推送补齐） */
          if (ZC.unread && typeof ZC.unread.ingest === "function") {
            var payload = { remind: data.unreadRemind === true };
            if (typeof data.unread === "boolean") payload.has = data.unread;
            ZC.unread.ingest(payload);
          }
          return;
        }
        ZC_NAV.unreadRemind = prev;   /* 回滚到切换前的值 */
        if (ZC.unread && typeof ZC.unread.ingest === "function") ZC.unread.ingest({ remind: prev });
        zcNavUnreadRender();
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        zcNavToast(zcNavT("unread.toast.fail", { message: zcT(ZC_ERROR_CODES[code] ? "error." + code : "error.unknown") }));
      });
    }
    function zcNavInit() {
      zcStrings(ZC_NAV_STRINGS);
    }
    function zcNavMount() {
      ZC_NAV.epoch += 1;   /* T030：新挂载即新代次（旧代在途回包作废） */
      var slot = document.getElementById("zc-toolbar-nav-slot");
      if (!slot) return;
      zcClear(slot);
      var btn = zcNavToolbarSwitch();
      slot.appendChild(btn);
      ZC_NAV.barSwitch = btn;
      var unreadBtn = zcNavUnreadToolbarSwitch();   /* T066：同槽并列第二枚开关 */
      slot.appendChild(unreadBtn);
      ZC_NAV.unreadBar = unreadBtn;
      zcNavRender();
      zcNavUnreadRender();
      zcNavSync();   /* 启动同步一次 */
    }
    function zcNavUnmount() {
      var s = ZC_NAV;
      s.epoch += 1;   /* T030：卸载即换代，此后到达的读/写回包全部按迟到丢弃 */
      if (s.writeTimer != null) { clearTimeout(s.writeTimer); s.writeTimer = null; }   /* 在途写的超时定时器随卸载清零 */
      if (s.unreadTimer != null) { clearTimeout(s.unreadTimer); s.unreadTimer = null; }   /* T066：同上 */
      if (s.barSwitch && s.barSwitch.parentNode) s.barSwitch.parentNode.removeChild(s.barSwitch);
      s.barSwitch = null;
      s.panelSwitch = null;   /* 浮层面板由 chrome 模块摘除，这里只清引用 */
      if (s.unreadBar && s.unreadBar.parentNode) s.unreadBar.parentNode.removeChild(s.unreadBar);
      s.unreadBar = null;
      s.unreadPanel = null;   /* 同上：面板行由 chrome 模块摘除，这里只清引用 */
      s.pending = false;
      s.unreadPending = false;
      if (s.toastTimer != null) { clearTimeout(s.toastTimer); s.toastTimer = null; }
      var toast = document.getElementById("zc-toast");
      if (toast) { toast.hidden = true; zcClear(toast); }
    }
    ZC.register("nav-toggle", { init: zcNavInit, mount: zcNavMount, unmount: zcNavUnmount });
