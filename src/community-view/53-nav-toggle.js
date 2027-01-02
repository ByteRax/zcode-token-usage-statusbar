    /* ---------- 左侧导航显示开关（T024）----------
       「在左侧导航显示」一个偏好、两处控件：宽容器放工具栏槽位（#zc-toolbar-nav-slot，
       52-chrome 留的空位），窄容器（容器 <760，纯 CSS 切换）收进设置浮层行
       （#zc-settings-nav-slot，52 只留空槽，每次打开浮层由本模块重建）。两处读同一份
       共享偏好 Store（30-state 的 ZC_PREFS，FIX-002：与列表折叠共用 revision/sidebarVisible
       账本），任一处切换后两处一起刷新。
       流程：启动与每次浮层打开都经 community_preferences 重读同步（回包走共享 reducer）；
       点击先乐观更新，再按 CAS 写 community_settings（expectedRevision + confirmed，契约
       §5.2）——成功与 conflict 的 current 都走 zcPrefsApply 全字段校准（本模块只声明自己的
       写意图，不拿旧快照回写）；其它失败只回滚自己翻过的字段（期间被任何回包校准过就跳过
       回滚），并 toast 失败原因；在途期间控件 disabled 防重复。
       开关只写偏好、只刷新控件：不触碰视图生命周期，没有卸载自身、清状态、跳转的路径。
       偏好只在扩展侧持久化，页面不碰任何存储 API。
       T030 生命周期补强（specs/community.md §10「关闭实例注销引用并取消无订阅请求」）：
       epoch 挂载代次——mount/unmount 各自增；读与写在途回包按发出时的代次核对，代次已变
       （视图关闭后迟到的回包）整体丢弃：不改状态、不渲染、不 toast、不回滚；Store 订阅随
       unmount 退订；在途写的超时定时器句柄登记在 ZC_NAV.writeTimer，unmount 兜底清掉，
       关视图即零挂起定时器。
       T066 同区第二枚开关「未读提醒」（nav.unread.*）：同一槽位（工具栏槽并列、浮层行同格
       并列），缺省关；偏好按账号落扩展侧本地数据（community-local.cjs 的 unreadRemind），
       读写走 community_local 工具（本地文件，零网络零 CAS——本地布尔上次写胜）；点击乐观
       更新→写→成功以回包 unreadRemind 为准并把回包汇入 ZC.unread（67-unread 同步圆点）、
       失败回滚并 toast；在途 disabled 防重复，超时定时器登记 ZC_NAV.unreadTimer，unmount
       兜底清掉。圆点渲染归 67-unread（本模块只建开关与写偏好，可访问名基串 nav.unread.label
       由 67 按未读态补「有未读动态」后缀）。 */
    var ZC_NAV = {
      unreadRemind: false,
      pending: false, unreadPending: false,
      barSwitch: null, panelSwitch: null, unreadBar: null, unreadPanel: null,
      toastTimer: null,
      epoch: 0, writeTimer: null, unreadTimer: null, unsubPrefs: null,
      /* FIX-012：最近一次用户点击声明的开关目标值（超时重发承它——旧写超时不复活与最新
       * 意图相悖的旧载荷；冲突重放与超时重发都只重申同一 next，无需额外维护） */
      intentValue: undefined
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
    /* 偏好形状校验与回包进账统一走 30-state 的 zcPrefsShape／zcPrefsApply（FIX-002：
       与列表折叠同一个 reducer；读回包 {preferences:{…}}、成功回包与冲突 current 都兼容）。 */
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
    /* 两处控件一起刷：只在节点仍在文档里时写（浮层关闭后旧引用自然失联）；
       状态读共享 Store（FIX-002），本模块不再持自有偏好快照 */
    function zcNavRender() {
      var checked = (ZC_PREFS.sidebarVisible === true) ? "true" : "false";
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
        var shape = zcPrefsShape(res.data);
        if (shape) zcPrefsApply(shape);   /* 进共享 reducer，两处控件经订阅一起刷新 */
      }, function () { /* 网络层失败同上：静默保持 */ });
    }
    /* ---------- CAS 写：直连 community_settings（FIX-004 字段级 patch）----------
       载荷走契约 §5.2 的 patch 形态：{expectedRevision, confirmed:true, patch:{sidebarVisible}}
       ——只声明自己的字段，不再整对象回写（与列表写者互不覆盖，CR-01/06/11）。仍直调
       callTool 而非 ZC.api.settingsPatch：本模块自持超时句柄槽位（T057 D1／T030）与在途
       语义，zcApiUnwrap 解包保留 error 与冲突 current；超时兜底与 40-api 同参数。 */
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
            confirmed: true,
            patch: { sidebarVisible: next === true }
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
    /* ---------- FIX-004 写结算：冲突按最新快照重放仍有效的意图最多一次 ----------
       成功／冲突都先清自己的在途意图再 apply（自己的回包才校准自己的字段）；冲突在 current
       全字段校准后重放仍有效的意图恰一次——同字段已有更新意图（代次被接管）→ 旧意图丢弃、
       校准后已是目标值 → 视为已同步、重放再冲突 → 不再重放。写未让自己的字段落位时
       （失败／成功回包被拒）可靠收敛：在途期间被意图挡下的服务端事实（held）优先作目标
       （不把服务端值拖回切换前），否则回切换前值；意图代次被新意图接管或乐观值已不在场
       则不动（风险②：无关字段变化不再连累回滚滞留）。 */
    function zcNavToggleConverge(prev, next, intentGen) {
      var held = zcPrefsHeldTake("sidebarVisible");
      zcPrefsIntentClear("sidebarVisible", intentGen);
      var target = held === undefined ? prev : held;
      var snap = zcPrefsSnapshot();
      if (zcPrefsIntentOf("sidebarVisible") === null && snap.sidebarVisible === next && target !== next) {
        zcPrefsPatch({ sidebarVisible: target });
      }
      zcNavRender();
    }
    function zcNavToggleSettled(epoch, prev, next, intentGen, res, replayed) {
      if (epoch !== ZC_NAV.epoch) return;   /* 已卸载/重挂：unmount 已清在途意图，旧代次回包整体丢弃 */
      ZC_NAV.pending = false;
      if (res && res.ok) {
        var shape = zcPrefsShape(res.data || {});
        zcPrefsIntentClear("sidebarVisible", intentGen);   /* 本笔已结算：先清意图，自己的回包才校准自己的字段 */
        if (shape && zcPrefsApply(shape)) {   /* 成功回包同一 reducer（revision 单调，乱序旧回包被拒） */
          zcNavRender();
          return;
        }
        zcNavToggleConverge(prev, next, intentGen);   /* 回包被拒（乱序旧成功）：零提示，落暂存事实收敛 */
        return;
      }
      var code = res && typeof res.code === "string" ? res.code : "unknown";
      if (code === "timeout") {
        /* FIX-012 超时幂等：超时＝结果未知，不按失败盲回滚盲重写——先出清自己的意图，再重读
           权威快照（community_preferences 进共享 Store 校准）：权威已是目标值（写入其实已生
           效）→ 静默收敛零重发零提示；确认未落位且用户最新意图仍是本笔 → 重发恰一次（承最
           新意图，同字段新意图优先——槽位被接管就丢弃）；重读失败（结果仍未知）→ 保持失败
           口径本地收敛＋提示，但不发任何写——禁止未经确认反复写。写回包迟到由 zcNavWrite 的
           done 单次结算拦截（timeout 先到即终局），不会走到这里。 */
        zcPrefsIntentClear("sidebarVisible", intentGen);
        zcNavRender();
        var recheck;
        try { recheck = ZC.api.preferences(); } catch (e) { recheck = null; }   /* 桥缺席：按读失败口径 */
        if (!(recheck && typeof recheck.then === "function")) {
          zcNavToggleConverge(prev, next, intentGen);
          zcNavToast(zcNavT("toast.fail", { message: zcT("error.timeout") }));
          return;
        }
        recheck.then(function (rd) {
          if (epoch !== ZC_NAV.epoch) return;   /* 已卸载/重挂：迟到的重读回包整体丢弃 */
          var shape = rd && rd.ok ? zcPrefsShape(rd.data) : null;
          if (!shape) {   /* 重读失败：结果仍未知——本地收敛＋提示，零写 */
            zcNavToggleConverge(prev, next, intentGen);
            zcNavToast(zcNavT("toast.fail", { message: zcT("error.timeout") }));
            return;
          }
          zcPrefsApply(shape);   /* 权威校准共享 Store（意图已清，本字段校准得动；控件随订阅刷新） */
          zcNavRender();
          var live = zcPrefsIntentOf("sidebarVisible");
          var after = zcPrefsSnapshot();
          if (!replayed && ZC_NAV.intentValue === next && live === null && after.sidebarVisible !== next) {
            ZC_NAV.pending = true;   /* 重读确认未落位才重发，至多一次（重申乐观值，结算前界面先响应） */
            var replayGen = zcPrefsIntentSet("sidebarVisible", next);
            zcPrefsPatch({ sidebarVisible: next });
            zcNavRender();
            zcNavWrite(after.revision, next).then(function (res2) {
              zcNavToggleSettled(epoch, prev, next, replayGen, res2, true);
            });
            return;
          }
          if (live === null && after.sidebarVisible !== next) {
            /* 重发不可为（至多一次）且无更新意图接管、仍未落位：终局失败——本地收敛＋提示（零写） */
            zcNavToggleConverge(prev, next, intentGen);
            zcNavToast(zcNavT("toast.fail", { message: zcT("error.timeout") }));
            return;
          }
          /* 权威已是目标值（写入其实已生效）或意图已被更新意图接管（它自己会结算）：静默收敛 */
        }, function () {
          if (epoch !== ZC_NAV.epoch) return;
          zcNavToggleConverge(prev, next, intentGen);
          zcNavToast(zcNavT("toast.fail", { message: zcT("error.timeout") }));
        });
        return;
      }
      if (code === "conflict") {
        var current = res && res.current ? zcPrefsShape(res.current) : null;
        if (current) {
          zcPrefsIntentClear("sidebarVisible", intentGen);
          zcPrefsApply(current);   /* 以 current 为准 reconcile：全字段校准共享 Store */
          zcNavRender();
          var live = zcPrefsIntentOf("sidebarVisible");
          var after = zcPrefsSnapshot();
          if (!replayed && live === null && after.sidebarVisible !== next) {
            ZC_NAV.pending = true;   /* 重放仍有效的意图恰一次（重申乐观值，结算前界面先响应） */
            var replayGen = zcPrefsIntentSet("sidebarVisible", next);
            zcPrefsPatch({ sidebarVisible: next });
            zcNavRender();
            zcNavWrite(after.revision, next).then(function (res2) {
              zcNavToggleSettled(epoch, prev, next, replayGen, res2, true);
            });
            return;
          }
          zcNavToast(zcNavT("toast.conflict"));
          return;
        }
        code = "unknown";   /* 冲突回包损坏：按普通失败回滚 */
      }
      zcNavToggleConverge(prev, next, intentGen);
      zcNavToast(zcNavT("toast.fail", { message: zcT(ZC_ERROR_CODES[code] ? "error." + code : "error.unknown") }));
    }
    function zcNavOnToggle() {
      if (ZC_NAV.pending) return;   /* 在途防重复 */
      var epoch = ZC_NAV.epoch;   /* T030：卸载后迟到的写回包整体丢弃（不回滚不渲染不 toast） */
      var snap = zcPrefsSnapshot();
      var prev = snap.sidebarVisible === null ? false : snap.sidebarVisible;   /* 首读未落地按缺省隐藏（原口径） */
      var expected = snap.revision === null ? 0 : snap.revision;   /* 首读未落地猜 0（原口径），其余用共享基准 */
      var next = !prev;
      ZC_NAV.intentValue = next;   /* FIX-012：记最新用户意图（超时重发承它） */
      ZC_NAV.pending = true;
      var intentGen = zcPrefsIntentSet("sidebarVisible", next);   /* FIX-004：声明在途意图（apply 闸＋回滚归属判定） */
      zcPrefsPatch({ sidebarVisible: next });   /* 乐观更新，CAS 结果落地前先让界面响应 */
      zcNavRender();
      zcNavWrite(expected, next).then(function (res) {
        zcNavToggleSettled(epoch, prev, next, intentGen, res, false);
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
      ZC_NAV.unsubPrefs = zcPrefsSubscribe(zcNavRender);   /* FIX-002：Store 变更即刷两处控件 */
      zcNavSync();   /* 启动同步一次 */
    }
    function zcNavUnmount() {
      var s = ZC_NAV;
      s.epoch += 1;   /* T030：卸载即换代，此后到达的读/写回包全部按迟到丢弃 */
      if (s.unsubPrefs) { s.unsubPrefs(); s.unsubPrefs = null; }   /* FIX-002：Store 订阅随卸载退订（迟到通知不达） */
      zcPrefsIntentClear("sidebarVisible");   /* FIX-004：在途写意图随卸载清槽（迟到的失败结算不再归此视图） */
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
