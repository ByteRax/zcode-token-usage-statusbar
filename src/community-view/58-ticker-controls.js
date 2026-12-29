    /* ---------- 弹幕控制条（T055）＋快捷弹幕（T056）----------
       四档速度（0.5／1／1.5／2）控制条，挂在 #zc-ticker 宿主内、带
       data-zc-ticker-persist="1"（57-ticker 重建轨道时保留该节点，不新造顶层挂载点）。
       2026-12-29 B3 撤除裁定：控制条上纯多出来的可见控件只留速度档——「折叠」钮与「暂停」
       图标钮不再创建（引擎 setFolded／setPaused API 保留，只是控制条不再经钮调用；程序化
       暂停入口 zcTcSetPaused 留给筛选条「暂停双轨」钮走同一条状态与持久化链）。能力全留：
       悬停暂停、速度档、点气泡切帖、发射弹幕、偏好持久化都不动。
       状态机（与 57-ticker 的跑马灯引擎协作，2026-12-28 起照参考引擎对齐）：
       · 悬停暂停（C09）：轨道容器（.zc-ticker-track）的 mouseenter → freeze()（is-frozen
         软暂停，原地驻停不跳帧）、mouseleave → resume()（从原位置继续）——监听只挂两条轨道
         的共同容器（参考挂在每条 lane，L9990–9997），不挂宿主也不挂 document／window；
         57 每次建轨经 ZC.ticker.onTrack 通知，旧监听随重建摘除、新轨道重挂；控制条／说明行
         上悬停不再冻住弹幕；
       · 全局暂停（引擎 setPaused(true)：硬停并保持，优先于悬停离开）只经程序化入口
         zcTcSetPaused 触达（筛选条「暂停双轨」钮），控制条自身无暂停钮；
       · 四档速度 setSpeed：即时生效；57 引擎按 Web Animations playbackRate 变速（时长保持
         基准，WAAPI 不可用时回退时长折算），本条只写偏好与渲染（动画忽略系统减少动态效果，
         裁定同款）；
       偏好持久化：页面禁用浏览器存储接口，速度／弹幕草稿（ticker.draft，≤240 字符，
       03-P1-8；程序化暂停仍写 paused）经工具 community_ticker_prefs 保存——**首次武装
       （首次 ingest）时** {action:"get"} 读一次恢复（挂在 armSubs 上：不在 mount 时读，
       避免给首屏增加工具调用；失败用缺省且不重试）；用户每次操作合并进待写补丁，去抖
       300ms 后一次 {action:"set", ticker:{…}}（部分补丁，合并语义在扩展侧）；缺桥／写失败
       保持内存态不变，不打断用户操作。**已存 folded／paused 偏好读回时一律忽略**（两钮已
       撤、无 UI 恢复，不能让用户卡在折叠／暂停态；悬停暂停是引擎内存态无偏好），读回形状
       带这两键向后兼容不报错。unmount 冲刷未落盘补丁并释放全部监听／定时器／DOM。
       ---------- 快捷弹幕（T056，本分片下半）----------
       规格顺序「双轨动态 → 快捷输入」：弹幕行挂在 #zc-quick（composer 每次重建该区块后经
       ZC.quick.render() 钩子接回，见 60-composer）——不放进 #zc-ticker：<520 收弹幕的
       display:none 只作用于弹幕区，快捷发送必须保持可用。弹幕目标＝写死的「综合讨论厅」帖号
       ZC_QK_HALL_ISSUE（参考项目的常量留言板帖同款；2026-12-28 用户指示照参考实现，绑定 UI
       与 community_quick_issue 页面调用撤除，服务端工具与偏好保留）。发送闸只剩正文空／
       超 4000、在途（C08：未连接不再禁发——游客点发送照走首次确认，然后经
       ZC.composer.connect({kind:"comment", issue, body, onDone}) 发起免密连接，授权成功
       自动补发后 onDone 恰一次回调：清输入、按 shot 入池、弹发送成功 toast；connect 缺席
       时回退直发链，行内报错照旧）。发送前先查敏感串（A3：ZC.composer.sensitive，缺席时用
       同款正则兜底），命中保留输入、行内报错、零工具调用。首次公开发送前弹显式确认
       （#zc-dialog 自有确认层，Enter 一律不提交、Escape 取消，取消＝零工具调用）；确认后本
       实例内 Enter 直发（IME 合成中的 Enter 不发送）。写入只走 40-api ZC.api.comment（复用
       回复链，confirmed 统一补），在途闸单笔；失败保留输入；unknown_outcome／timeout 走
       commentVerify「先查再重试」，查到已发出按回包 id 入活动池、查到未发出则重置确认（重发
       须再确认）。成功把回包评论按 comment:<id> 推进 ZC.ticker 的活动池（56-activity 同键
       去重：刷新带回同 id 不再产生第二份），并带 meta.shot 标记（C12）——进池首置顶、
       is-fresh＋is-danmaku-shot 高亮、对称插入第一道不闪跳（参考
       insertSymmetricDanmakuIntoTrack 同款）；发送成功另经 ZC.composer.toast 出「已上屏」
       toast（C07），回包带 html_url 时动作钮「查看楼层」外跳该楼层。弹幕文本与绑定标题一律
       textContent。快捷输入的文本不再只存实例内存（03-P1-8）：挂载读一次 ticker.draft 回填、
       输入变化去抖 300ms 写回、发送成功清空、unmount 冲刷——**不写** composer 草稿槽
       （issue:<n> 槽属于回复草稿，写入会互相覆盖，见 60-composer 草稿键）；unmount 解绑
       监听、作废在途回包（gen）、清确认层与在途闸。
       本模块零定时器（偏好／草稿共用一条 300ms 去抖）、零 document/window 高频监听。 */
    var ZC_TICKER_CONTROLS = {
      bar: null, speedButtons: [],
      hintEl: null, pillEl: null, hovering: false, trackNode: null, onTrack: null,
      styleEl: null, listeners: [], saveTimer: null, pendingPatch: null, onArm: null,
      loaded: false, restoring: false
    };
    var ZC_TICKER_CONTROLS_DEBOUNCE_MS = 300;
    var ZC_TICKER_CONTROLS_SPEEDS = [0.5, 1, 1.5, 2];
    var ZC_TICKER_CONTROLS_STRINGS = {
      zh: {
        "tickerctl.bar": "弹幕控制",
        "tickerctl.speeds": "弹幕滚动速度",
        "tickerctl.speeds.title": "播放速度，切换即时生效",
        "tickerctl.meta.hint": "全仓库实时动态 · {count} 条最新跟帖与开帖 · 点击弹幕直达该帖",
        "tickerctl.meta.guide": "如何上弹幕: 在此直接发射弹幕, 或在下方任意 Issue / PR 开帖与跟帖, 都会实时滚入全站弹幕",
        "tickerctl.pill.default": "悬停驻停 · 点击切帖",
        "tickerctl.pill.hover": "悬停已驻停 · 点击切入对应讨论串",
        "tickerctl.pill.paused": "双轨已暂停"
      },
      en: {
        "tickerctl.bar": "Ticker controls",
        "tickerctl.speeds": "Danmaku scroll speed",
        "tickerctl.speeds.title": "Playback speed, applies immediately",
        "tickerctl.meta.hint": "Live repo stream · {count} active updates · Click any pill to jump",
        "tickerctl.meta.guide": "How to appear in ticker: send a danmaku right here, or open/reply to any Issue or PR below.",
        "tickerctl.pill.default": "Hover to pause · Click to switch thread",
        "tickerctl.pill.hover": "Paused on hover · Click to open thread",
        "tickerctl.pill.paused": "Ticker paused"
      }
    };
    function zcTcT(key, vars) {
      return zcT("tickerctl." + key, vars);
    }
    function zcTcTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_TICKER_CONTROLS.listeners.push({ node: node, type: type, fn: fn });
    }
    function zcTcValidSpeed(value) {
      for (var i = 0; i < ZC_TICKER_CONTROLS_SPEEDS.length; i += 1) {
        if (ZC_TICKER_CONTROLS_SPEEDS[i] === value) return true;
      }
      return false;
    }
    function zcTcStats() {
      return ZC.ticker && typeof ZC.ticker.stats === "function" ? ZC.ticker.stats() : null;
    }

    /* ---------- 偏好：community_ticker_prefs（get 恢复／set 去抖 300ms 合并） ---------- */
    function zcTcApplyPrefs(ticker) {
      if (!ticker || typeof ticker !== "object") return;
      if (typeof ticker.speed === "number" && zcTcValidSpeed(ticker.speed)) ZC.ticker.setSpeed(ticker.speed);
      /* 已存 folded／paused 一律忽略（2026-12-29 B3：折叠／暂停钮已撤、无 UI 可恢复，不能让
         用户卡在折叠／暂停态；引擎缺省＝展开＋播放。读回形状带这两键保持向后兼容不报错，
         只是不再应用；悬停暂停是引擎内存态无偏好，不受影响。） */
      if (typeof ticker.draft === "string") {
        /* 弹幕草稿恢复（03-P1-8）：服务端已钳 ≤240，本地再钳一道防旧数据；输入行若已挂载
           直接回填，未挂载时先记 s.text（zcQtRender 会回填 input.value） */
        var draft = ticker.draft.slice(0, 240);
        ZC_QUICK.text = draft;
        if (ZC_QUICK.input) ZC_QUICK.input.value = draft;
        zcQtGate();
      }
      zcTcRender();
      /* 恢复完成后放行被「偏好读取中」拦下的首播（Arm 在 restoring 期间不起播） */
      ZC.ticker.visibility();
    }
    function zcTcPrefsGet() {
      /* 首次武装时读一次（armSubs 触发）；restoring 期间引擎不起播，读完（成功或失败）放行；
         已读过（loaded）则直接返回、restoring 不置位；失败用缺省且不重试 */
      if (ZC_TICKER_CONTROLS.loaded) return;
      ZC_TICKER_CONTROLS.loaded = true;
      ZC_TICKER_CONTROLS.restoring = true;
      var pending;
      try {
        pending = ZC.api.call("community_ticker_prefs", { action: "get" });
      } catch (e) {
        ZC_TICKER_CONTROLS.restoring = false;   /* 缺桥：用缺省且不重试 */
        zcTcRender();
        ZC.ticker.visibility();   /* 放行首播 */
        return;
      }
      pending.then(function (res) {
        ZC_TICKER_CONTROLS.restoring = false;
        if (!res || res.ok !== true || !res.data || res.data.ok !== true || !res.data.ticker || typeof res.data.ticker !== "object") {
          zcTcRender();   /* 读失败：缺省且不重试 */
          ZC.ticker.visibility();   /* 放行首播 */
          return;
        }
        zcTcApplyPrefs(res.data.ticker);
      }, function () {
        ZC_TICKER_CONTROLS.restoring = false;
        zcTcRender();   /* 读失败：缺省且不重试 */
        ZC.ticker.visibility();   /* 放行首播 */
      });
    }
    function zcTcSaveFlush() {
      ZC_TICKER_CONTROLS.saveTimer = null;
      var patch = ZC_TICKER_CONTROLS.pendingPatch;
      ZC_TICKER_CONTROLS.pendingPatch = null;
      if (!patch) return;
      try {
        ZC.api.call("community_ticker_prefs", { action: "set", ticker: patch }).then(function () {}, function () {});
      } catch (e) { /* 缺桥：保持内存态，不打断用户操作 */ }
    }
    function zcTcQueuePatch(patch) {
      ZC_TICKER_CONTROLS.pendingPatch = Object.assign({}, ZC_TICKER_CONTROLS.pendingPatch || {}, patch);
      if (ZC_TICKER_CONTROLS.saveTimer == null) {
        ZC_TICKER_CONTROLS.saveTimer = setTimeout(zcTcSaveFlush, ZC_TICKER_CONTROLS_DEBOUNCE_MS);
      }
    }

    /* ---------- 渲染与操作（说明行：左＝计数 hint＋上弹幕指引；右＝速度四档＋提示 pill）---------- */
    function zcTcRender() {
      var s = zcTcStats();
      var paused = s ? s.paused === true : false;
      var speed = s && typeof s.speed === "number" ? s.speed : 1;
      for (var i = 0; i < ZC_TICKER_CONTROLS.speedButtons.length; i += 1) {
        var btn = ZC_TICKER_CONTROLS.speedButtons[i];
        var value = Number(btn.getAttribute("data-speed"));
        btn.setAttribute("aria-pressed", value === speed ? "true" : "false");
        btn.removeAttribute("disabled");
      }
      if (ZC_TICKER_CONTROLS.hintEl) {
        ZC_TICKER_CONTROLS.hintEl.textContent = zcTcT("meta.hint", { count: s && typeof s.pool === "number" ? s.pool : 0 });
      }
      if (ZC_TICKER_CONTROLS.pillEl) {
        /* 提示 pill 三态（参考 §5.4）：手动暂停 > 悬停驻停 > 缺省 */
        var pillText = paused ? zcTcT("pill.paused") : (ZC_TICKER_CONTROLS.hovering ? zcTcT("pill.hover") : zcTcT("pill.default"));
        ZC_TICKER_CONTROLS.pillEl.textContent = pillText;
        ZC_TICKER_CONTROLS.pillEl.setAttribute("class", "zc-tc-pause-pill" + (paused ? " is-paused" : "") + (ZC_TICKER_CONTROLS.hovering && !paused ? " is-hover" : ""));
      }
    }
    /* 程序化暂停开合（W2）：控制条暂停图标钮已撤（2026-12-29 B3），筛选条的「暂停双轨」钮
       经这里走同一条状态与持久化链——全局暂停现存的唯一触发入口 */
    function zcTcSetPaused(target) {
      var s = zcTcStats();
      var value = target === true;
      if (!ZC.ticker || (s && s.paused === value)) return;
      ZC.ticker.setPaused(value);
      zcTcRender();
      zcTcQueuePatch({ paused: value });
    }
    function zcTcOnSpeed(value) {
      if (!zcTcValidSpeed(value)) return;
      ZC.ticker.setSpeed(value);
      zcTcRender();
      zcTcQueuePatch({ speed: value });
    }
    function zcTcOnEnter() {
      ZC_TICKER_CONTROLS.hovering = true;
      ZC.ticker.freeze();
      zcTcRender();
    }
    function zcTcOnLeave() {
      ZC_TICKER_CONTROLS.hovering = false;
      ZC.ticker.resume();
      zcTcRender();
    }
    /* 悬停监听随轨道重挂（C09，参考挂在 lane 上 L9990–9997）：新轨道挂上、旧轨道摘除；
       传空节点＝只摘（unmount 用）。控制条／说明行不在监听面——悬停其上不再驻停弹幕。 */
    function zcTcAttachTrack(track) {
      var st = ZC_TICKER_CONTROLS;
      if (st.trackNode) {
        st.trackNode.removeEventListener("mouseenter", zcTcOnEnter);
        st.trackNode.removeEventListener("mouseleave", zcTcOnLeave);
      }
      st.trackNode = track || null;
      if (st.trackNode) {
        st.trackNode.addEventListener("mouseenter", zcTcOnEnter);
        st.trackNode.addEventListener("mouseleave", zcTcOnLeave);
      }
    }

    /* ---------- 挂载与卸载 ---------- */
    function zcTcMountStyle() {
      if (ZC_TICKER_CONTROLS.styleEl || !ZC_TICKER_CONTROLS_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-tc-style";
      el.textContent = ZC_TICKER_CONTROLS_CSS;
      document.head.appendChild(el);
      ZC_TICKER_CONTROLS.styleEl = el;
    }
    function zcTcMount() {
      var host = document.getElementById("zc-ticker");
      if (!host) return;
      zcTcMountStyle();
      if (ZC_TICKER_CONTROLS.bar && ZC_TICKER_CONTROLS.bar.parentNode) ZC_TICKER_CONTROLS.bar.parentNode.removeChild(ZC_TICKER_CONTROLS.bar);
      /* 说明行（视觉并入弹幕区顶部，参考 b-meta）：左＝计数 hint＋上弹幕指引；右＝速度四档
         （选中黑白反转）＋暂停提示 pill（三态文案）——折叠／暂停图标钮已撤（2026-12-29 B3） */
      var bar = zcEl("div", { class: "zc-tcbar", role: "toolbar", "aria-label": zcTcT("bar"), "data-zc-ticker-persist": "1" });
      var metaLeft = zcEl("div", { class: "zc-tc-meta-left" });
      var hint = zcEl("span", { class: "zc-tc-hint" });
      hint.appendChild(zcIcon("layers", "zc-tc-ico", "≡"));
      var hintText = zcEl("span", { class: "zc-tc-hint-text" });
      hint.appendChild(hintText);
      ZC_TICKER_CONTROLS.hintEl = hintText;
      metaLeft.appendChild(hint);
      metaLeft.appendChild(zcEl("span", { class: "zc-tc-guide", text: zcTcT("meta.guide") }));
      bar.appendChild(metaLeft);
      var metaRight = zcEl("div", { class: "zc-tc-meta-right" });
      var speeds = zcEl("div", { class: "zc-tc-speeds", role: "group", "aria-label": zcTcT("speeds") });
      ZC_TICKER_CONTROLS.speedButtons = [];
      for (var i = 0; i < ZC_TICKER_CONTROLS_SPEEDS.length; i += 1) {
        (function (value) {
          var btn = zcEl("button", {
            class: "zc-btn zc-tc-btn zc-tc-speed", type: "button",
            text: value.toFixed(1) + "x", "data-speed": String(value),
            "aria-label": zcTcT("speeds") + " " + value.toFixed(1) + "x", "aria-pressed": "false",
            title: zcTcT("speeds.title")
          });
          zcTcTrack(btn, "click", function () { zcTcOnSpeed(value); });
          ZC_TICKER_CONTROLS.speedButtons.push(btn);
          speeds.appendChild(btn);
        })(ZC_TICKER_CONTROLS_SPEEDS[i]);
      }
      metaRight.appendChild(speeds);
      var pill = zcEl("span", { class: "zc-tc-pause-pill", text: zcTcT("pill.default") });
      ZC_TICKER_CONTROLS.pillEl = pill;
      metaRight.appendChild(pill);
      bar.appendChild(metaRight);
      ZC_TICKER_CONTROLS.bar = bar;
      if (host.firstChild) host.insertBefore(bar, host.firstChild);
      else host.appendChild(bar);
      /* 悬停暂停（C09）：监听只挂轨道容器（57 建轨／重建时经 onTrack 通知重挂），不挂宿主
         （控制条上悬停不驻停弹幕）也不挂 document／window；订阅时轨道已在场会立即回调一次 */
      ZC_TICKER_CONTROLS.onTrack = ZC.ticker.onTrack(zcTcAttachTrack);
      ZC_TICKER_CONTROLS.onArm = ZC.ticker.onArm(function () {
        zcTcRender();
        zcTcPrefsGet();
      });
      ZC_TICKER_CONTROLS.onPauseSub = ZC.ticker.onPause(function () { zcTcRender(); });
      zcTcRender();
      /* 全仓最新评论武装（2026-12-28 参考对齐）：开页恰一次读取喂弹幕池（参考 recentComments
         同款——弹幕道播「跟帖正文＋所属帖号徽标」，不只常量综合讨论厅）。失败静默：等用户
         打开帖子的评论回包自然喂池；不重试、不轮询。 */
      try {
        ZC.api.activity(30).then(function (res) {
          if (!res || res.ok !== true || !Array.isArray(res.data && res.data.items)) return;
          if (!ZC || !ZC.ticker || typeof ZC.ticker.ingest !== "function") return;
          ZC.ticker.ingest("comments", { ok: true, items: res.data.items }, {});
        }, function () { /* 静默 */ });
      } catch (e) { /* 静默 */ }
      if (ZC_TICKER.armed) {
        /* 重挂：数据还在（引擎 armed），重新读偏好并按可见性起播 */
        zcTcPrefsGet();
        zcTickerVisibility();
      }
    }
    function zcTcUnmount() {
      if (ZC_TICKER_CONTROLS.saveTimer != null) {
        clearTimeout(ZC_TICKER_CONTROLS.saveTimer);
        ZC_TICKER_CONTROLS.saveTimer = null;
        zcTcSaveFlush();   /* 冲刷未落盘的偏好补丁（异步尽力而为） */
      }
      if (ZC_TICKER_CONTROLS.onArm) {
        ZC_TICKER_CONTROLS.onArm();
        ZC_TICKER_CONTROLS.onArm = null;
      }
      if (ZC_TICKER_CONTROLS.onTrack) {
        ZC_TICKER_CONTROLS.onTrack();
        ZC_TICKER_CONTROLS.onTrack = null;
      }
      zcTcAttachTrack(null);   /* 悬停监听从轨道容器摘除（C09 全释放） */
      if (ZC_TICKER_CONTROLS.onPauseSub) {
        ZC_TICKER_CONTROLS.onPauseSub();
        ZC_TICKER_CONTROLS.onPauseSub = null;
      }
      ZC_TICKER_CONTROLS.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      ZC_TICKER_CONTROLS.listeners = [];
      if (ZC_TICKER_CONTROLS.bar && ZC_TICKER_CONTROLS.bar.parentNode) ZC_TICKER_CONTROLS.bar.parentNode.removeChild(ZC_TICKER_CONTROLS.bar);
      ZC_TICKER_CONTROLS.bar = null;
      ZC_TICKER_CONTROLS.speedButtons = [];
      ZC_TICKER_CONTROLS.hintEl = null;
      ZC_TICKER_CONTROLS.pillEl = null;
      ZC_TICKER_CONTROLS.hovering = false;
      if (ZC_TICKER_CONTROLS.styleEl && ZC_TICKER_CONTROLS.styleEl.parentNode) ZC_TICKER_CONTROLS.styleEl.parentNode.removeChild(ZC_TICKER_CONTROLS.styleEl);
      ZC_TICKER_CONTROLS.styleEl = null;
      ZC_TICKER_CONTROLS.loaded = false;   /* 重挂后重新读偏好 */
      ZC_TICKER_CONTROLS.restoring = false;
      ZC_TICKER_CONTROLS.pendingPatch = null;
    }
    function zcTcInit() {
      zcStrings(ZC_TICKER_CONTROLS_STRINGS);
      /* 接口面（测试与后续任务消费）：state() 只读快照；setPaused(paused) 是筛选条「暂停双轨」
         钮的程序化入口——控制条暂停图标钮已撤后全局暂停的唯一入口（同一条状态＋持久化链：
         引擎 setPaused → 渲染 → 偏好去抖写） */
      ZC.tickerControls = {
        setPaused: zcTcSetPaused,
        state: function () {
          var s = zcTcStats();
          return {
            loaded: ZC_TICKER_CONTROLS.loaded,
            folded: s ? s.folded === true : false,
            paused: s ? s.paused === true : false,
            frozen: s ? s.frozen === true : false,
            speed: s && typeof s.speed === "number" ? s.speed : 1,
            pendingPatch: ZC_TICKER_CONTROLS.pendingPatch !== null
          };
        }
      };
    }
    ZC.register("ticker-controls", { init: zcTcInit, mount: zcTcMount, unmount: zcTcUnmount });

    /* ---------- 快捷弹幕（T056）：状态（目标＝ZC_QK_HALL_ISSUE 常量，2026-12-28 参考对齐）---------- */
    var ZC_QUICK = {
      row: null, input: null, sendBtn: null, reasonEl: null, errorEl: null, panel: null,
      text: "", composing: false,
      confirmedOnce: false, sending: false,
      pending: null, unknown: null, dialogState: null,
      seenIdentity: "", seenLang: "", listeners: [], unsub: null
    };
    var ZC_QUICK_BODY_MAX = 4000;      /* 参考 MAX_BODY_LEN=4000 同款（服务端 COMMENT_BODY_MAX
                                          8000、输入 maxlength 240 使此闸基本不可达；取参考口径） */
    var ZC_QUICK_ISSUE_MAX = 2147483647;   /* 与扩展侧 issue 上界同规格 */
    /* 弹幕目标＝仓库「留言板」帖（参考项目的常量留言板帖同款，用户零配置）。建帖后若实际帖号
     * 与此不符，只改这一个常量再重新部署即可。 */
    var ZC_QK_HALL_ISSUE = 1102;
    /* 本分片自有词条（zh／en 成对，20-i18n 基表不动）：发弹幕行照参考 danmaku-bar 重做文案——
       占位区分已绑定（带「(同步至 #N 综合讨论厅)」）与未绑定（去括号段），发送钮＝发射弹幕。 */
    var ZC_QUICK_STRINGS = {
      zh: {
        "quick.placeholder.bound": "直接发一条弹幕上屏 (同步至 #{number} 综合讨论厅)...",
        "quick.send.danmaku": "发射弹幕",
        "quick.err.sensitive": "检测到本机敏感路径或密钥片段，已自动拦截。",
        "quick.sent.toast": "弹幕已上屏并同步至 #{number}",
        "quick.sent.view": "查看楼层"
      },
      en: {
        "quick.placeholder.bound": "Send a live danmaku directly (syncs to #{number} general hall)...",
        "quick.send.danmaku": "Send Danmaku",
        "quick.err.sensitive": "Blocked potential local private path or secret token.",
        "quick.sent.toast": "Danmaku launched and syncing to #{number}",
        "quick.sent.view": "View floor"
      }
    };
    function zcQtT(key, vars) {
      return zcT("quick." + key, vars);
    }
    function zcQtPlaceholderText() {
      return zcQtT("placeholder.bound", { number: ZC_QK_HALL_ISSUE });
    }
    function zcQtSyncPlaceholder() {
      var s = ZC_QUICK;
      if (s.input) {
        s.input.setAttribute("placeholder", zcQtPlaceholderText());
        s.input.setAttribute("aria-label", zcQtT("row.label"));
      }
      if (s.sendBtn) {
        s.sendBtn.setAttribute("aria-label", zcQtT("send.danmaku"));
      }
    }
    function zcQtTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_QUICK.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 清掉引用已脱离文档节点的监听记录（行与绑定控件按次重建，防数组无界增长） */
    function zcQtSweep() {
      ZC_QUICK.listeners = ZC_QUICK.listeners.filter(function (entry) {
        if (entry.node.isConnected) return true;
        entry.node.removeEventListener(entry.type, entry.fn);
        return false;
      });
    }
    /* 连接态与回复编辑器同一数据源：ZC.state.communityIdentity（community_status／登录／断开更新） */
    function zcQtConnected() {
      return zcComposerIdentityKey() !== "guest";
    }
    /* 发送闸（loaded 态下）：返回 "" 表示可发送，否则返回原因词条键（不含 quick. 前缀）。
       C08：未连接不再禁发——游客照常进发送链，由 connect／直发回包决定结果。 */
    function zcQtBlock() {
      var s = ZC_QUICK;
      var trimmed = s.text.trim();
      if (!trimmed) return "reason.empty";
      if (trimmed.length > ZC_QUICK_BODY_MAX) return "reason.long";
      return "";
    }
    /* 敏感串（A3，参考 postMessage 对一切发布先过 SENSITIVE_RE 同款）：优先用 composer 的
       判定（IMP-E 暴露）；缺席时用同款正则兜底（函数体内求值，顶层声明面不带正则字面量）。 */
    function zcQtSensitive(text) {
      var composer = (typeof ZC.composer === "object" && ZC.composer !== null) ? ZC.composer : null;
      if (composer && typeof composer.sensitive === "function") return composer.sensitive(text) === true;
      if (typeof text !== "string") return false;
      var re = /(?:[A-Za-z]:\\Users\\|\/(?:Users|home)\/[^\s/]+\/|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|Bearer\s+[A-Za-z0-9._-]{12,}|sk-[A-Za-z0-9]{16,}|eyJ[A-Za-z0-9_-]{12,})/i;
      return re.test(text);
    }
    /* 弹幕草稿写回（03-P1-8）：与折叠／暂停／速度同一条去抖合并链，写 ticker.draft */
    function zcQtQueueDraft(value) {
      zcTcQueuePatch({ draft: String(value).slice(0, 240) });
    }
    function zcQtGate() {
      var s = ZC_QUICK;
      var disabled = s.sending;
      var reason = s.sending ? "sending" : "";
      if (!disabled) {
        reason = zcQtBlock();
        disabled = reason !== "";
      }
      if (s.sendBtn) {
        s.sendBtn.disabled = disabled;
        s.sendBtn.setAttribute("title", disabled && reason ? zcQtT(reason) : zcQtT("send"));
      }
      if (s.reasonEl) {
        zcClear(s.reasonEl);
        if (disabled && reason) s.reasonEl.appendChild(document.createTextNode(zcQtT(reason)));
      }
    }
    function zcQtShowError(text) {
      var el = ZC_QUICK.errorEl;
      if (!el) return;
      zcClear(el);
      el.appendChild(document.createTextNode(text));
      el.hidden = false;
    }
    function zcQtHideError() {
      var el = ZC_QUICK.errorEl;
      if (el && !el.hidden) { el.hidden = true; zcClear(el); }
    }
    /* 写入链失败码 → 既有 composer.error.* 词条（unknown_outcome 走先查再重试，不入此表） */
    function zcQtErrText(code) {
      return ZC_COMPOSER_ERRCODES[code] ? zcT("composer.error." + code) : zcT("error.unknown");
    }

    /* ---------- 快捷弹幕：渲染 ---------- */
    function zcQtRender() {
      var host = document.getElementById("zc-quick");
      if (!host) return;
      var s = ZC_QUICK;
      if (s.row && s.row.parentNode) s.row.parentNode.removeChild(s.row);
      var row = zcEl("div", { id: "zc-qk-row", class: "zc-qk", role: "group", "aria-label": zcQtT("row.label") });
      var input = zcEl("input", {
        id: "zc-qk-input", class: "zc-qk-input", type: "text",
        "aria-label": zcQtT("row.label"), placeholder: zcQtPlaceholderText(), maxlength: "240"
      });
      input.value = s.text;
      zcQtTrack(input, "input", function () {
        s.text = input.value;
        zcQtGate();
        zcQtHideError();
        zcQtQueueDraft(s.text);   /* 草稿去抖写回（03-P1-8） */
      });
      zcQtTrack(input, "keydown", zcQtInputKeydown);
      zcQtTrack(input, "compositionstart", function () { s.composing = true; });
      zcQtTrack(input, "compositionend", function () { s.composing = false; });
      var send = zcEl("button", { id: "zc-qk-send", class: "zc-btn zc-qk-send", type: "button", "aria-label": zcQtT("send.danmaku") });
      send.appendChild(zcIcon("send", "zc-qk-send-ico", "⤴"));
      send.appendChild(zcEl("span", { class: "zc-qk-send-text", text: zcQtT("send.danmaku") }));
      zcQtTrack(send, "click", zcQtTrySend);
      var reason = zcEl("span", { id: "zc-qk-reason", class: "zc-qk-reason" });
      var error = zcEl("span", { id: "zc-qk-error", class: "zc-comp-error", role: "alert", hidden: true });
      row.appendChild(input);
      row.appendChild(send);
      row.appendChild(reason);
      row.appendChild(error);
      host.appendChild(row);
      s.row = row;
      s.input = input;
      s.sendBtn = send;
      s.reasonEl = reason;
      s.errorEl = error;
      zcQtSyncPlaceholder();
      zcQtGate();
      zcQtSweep();
    }
    function zcQtInputKeydown(ev) {
      var e = ev || {};
      e.stopPropagation();   /* 页面内按键不出输入框（不触发宿主聊天快捷键） */
      if (e.key !== "Enter") return;
      if (ZC_QUICK.composing || e.isComposing === true) return;   /* 合成中的 Enter＝选词，交还输入法 */
      if (e.preventDefault) e.preventDefault();
      zcQtTrySend();
    }
    /* ---------- 快捷弹幕：发送（敏感闸 → 首次确认 → 复用回复链写入口／游客连接） ---------- */
    function zcQtTrySend() {
      var s = ZC_QUICK;
      if (s.sending) return;
      if (zcQtBlock() !== "") return;   /* 禁用态与原因由 zcQtGate 呈现 */
      var body = s.input ? String(s.input.value) : s.text;
      if (body.indexOf("\u0000") >= 0) { zcQtShowError(zcQtErrText("invalid_input")); return; }
      /* A3：确认框之前查敏感串——命中保留输入、行内报错、零工具调用 */
      if (zcQtSensitive(body)) { zcQtShowError(zcQtT("err.sensitive")); return; }
      if (!s.confirmedOnce) {
        zcQtOpenConfirm(body);   /* 本实例首次公开发送：显式确认，Enter 不提交 */
        return;
      }
      zcQtSubmit(body);
    }
    function zcQtSubmit(body, target) {
      var s = ZC_QUICK;
      /* target＝确认框捕获时的目标快照（确认路径必传）；直发路径（Enter）不带 target，
         用常量综合讨论厅（ZC_QK_HALL_ISSUE） */
      var issue = typeof target === "number" ? target : ZC_QK_HALL_ISSUE;
      if (s.sending) return;
      /* C08 未连接可发起：游客经 composer.connect 走免密连接，授权成功自动补发后 onDone
         恰一次回调；connect 缺席（分片缺席或旧拼装）回退直发链，行内报错照旧。 */
      var composer = (typeof ZC.composer === "object" && ZC.composer !== null) ? ZC.composer : null;
      if (!zcQtConnected() && composer && typeof composer.connect === "function") {
        composer.connect({
          kind: "comment",
          issue: issue,
          body: body,
          onDone: function (res) {
            zcQtConnectDone({ issue: issue, body: body, since: new Date().toISOString() }, res);
          }
        });
        return;
      }
      s.sending = true;   /* 本地在途闸先于请求置位：连点／重复 Enter 只发一次 */
      var snapshot = { issue: issue, body: body, since: new Date().toISOString() };
      zcQtGate();
      var pending;
      try {
        pending = ZC.api.comment(snapshot.issue, snapshot.body);   /* 复用回复链（confirmed 统一补） */
      } catch (e) {
        zcQtSettle(snapshot, { ok: false, code: "unsupported" });
        return;
      }
      pending.then(function (res) {
        zcQtSettle(snapshot, res || { ok: false, code: "network" });
      }, function () {
        zcQtSettle(snapshot, { ok: false, code: "network" });
      });
    }
    function zcQtIngestOwn(snapshot, data) {
      /* 成功回包评论按 comment:<id> 推进活动池（56-activity 同键去重）：刷新带回同 id 只留一份；
         meta.shot（C12）＝发射弹幕：置顶、is-fresh＋is-danmaku-shot、对称插入不闪跳 */
      var id = data && typeof data.id === "number" && isFinite(data.id) && data.id > 0 && data.id % 1 === 0 ? data.id : null;
      if (id === null || !ZC.ticker || typeof ZC.ticker.ingest !== "function") return;
      var identity = zcComposerIdentityKey();
      var item = {
        id: id,
        type: "issue",
        author: identity.indexOf("user:") === 0 ? identity.slice(5) : null,
        authorAvatar: null,
        body: typeof data.body === "string" ? data.body : snapshot.body,
        bodyTruncated: false,
        createdAt: snapshot.since,
        updatedAt: snapshot.since,
        htmlUrl: typeof data.html_url === "string" ? data.html_url : null,
        review: null
      };
      ZC.ticker.ingest("comments", { ok: true, items: [item] }, { issue: snapshot.issue, shot: true });
    }
    /* 发送成功 toast（C07，参考 danmakuSentToast＋toastViewFloor，L7715–7718）：经
       ZC.composer.toast；回包带 html_url 时挂「查看楼层」动作钮（宿主 openExternal 外跳）。 */
    function zcQtToastSent(data) {
      var composer = (typeof ZC.composer === "object" && ZC.composer !== null) ? ZC.composer : null;
      if (!composer || typeof composer.toast !== "function") return;
      var href = data && typeof data.html_url === "string" && data.html_url ? data.html_url : null;
      if (href && typeof window !== "undefined" && window.zcode && typeof window.zcode.openExternal === "function") {
        composer.toast(zcQtT("sent.toast", { number: ZC_QK_HALL_ISSUE }), {
          label: zcQtT("sent.view"),
          fn: function () { window.zcode.openExternal({ href: href }); }
        });
        return;
      }
      composer.toast(zcQtT("sent.toast", { number: ZC_QK_HALL_ISSUE }));
    }
    /* 发送成功收尾（直发回包／游客 connect onDone／unknown 查证三路共用）：入池、清输入、
       清草稿、出 toast。DOM 副作用只在行挂载时做；toast 只依赖 composer 在场。 */
    function zcQtFinishOwn(snapshot, data) {
      var s = ZC_QUICK;
      if (!data || typeof data.id !== "number") return;
      var mounted = !!(s.row && s.row.isConnected);
      if (mounted) {
        zcQtIngestOwn(snapshot, data);
        s.text = "";
        if (s.input) s.input.value = "";
        zcQtHideError();
        zcQtGate();
        zcQtQueueDraft("");   /* 发送成功清弹幕草稿（03-P1-8） */
      }
      zcQtToastSent(data);
    }
    /* 游客 connect 补发回执（C08）：res＝{ok:true,id,number,body,html_url}（IMP-E 契约） */
    function zcQtConnectDone(snapshot, res) {
      if (!res || res.ok !== true || typeof res.id !== "number") return;
      zcQtFinishOwn(snapshot, {
        id: res.id,
        body: typeof res.body === "string" ? res.body : snapshot.body,
        html_url: typeof res.html_url === "string" ? res.html_url : null
      });
    }
    function zcQtSettle(snapshot, res) {
      var s = ZC_QUICK;
      s.sending = false;
      var mounted = !!(s.row && s.row.isConnected);
      if (res && res.ok) {
        s.unknown = null;
        if (mounted) zcQtFinishOwn(snapshot, res.data);
        return;
      }
      var code = res && typeof res.code === "string" ? res.code : "unknown";
      if ((code === "unknown_outcome" || code === "timeout") && mounted) {
        s.unknown = { snapshot: snapshot, checking: false };
        zcQtRenderDialog("unknown");   /* 先查再重试，绝不盲目重发 */
        return;
      }
      if (mounted) {
        zcQtGate();
        zcQtShowError(zcQtErrText(code));
      }
    }

    /* ---------- 快捷弹幕：确认／未知结果浮层（#zc-dialog 自有确认层） ---------- */
    function zcQtOpenConfirm(body) {
      var s = ZC_QUICK;
      if (ZC_COMPOSER.dialogState) zcComposerCloseDialog();   /* 与 composer 浮层互斥（共用宿主） */
      if (ZC_CHROME.open) zcChromeCloseSettings(false);
      s.pending = { issue: ZC_QK_HALL_ISSUE, body: body };
      zcQtRenderDialog("confirm");
    }
    function zcQtCloseDialogHost() {
      var s = ZC_QUICK;
      var host = document.getElementById("zc-dialog");
      if (host && s.panel && s.panel.parentNode === host) {
        host.hidden = true;
        zcClear(host);
      }
      s.panel = null;
    }
    function zcQtCancelDialog() {
      var s = ZC_QUICK;
      if (s.sending) return;
      if (s.unknown) s.confirmedOnce = false;   /* unknown 未查证就关闭：首笔可能已发出，重发必须再次过确认框 */
      s.pending = null;
      s.unknown = null;
      s.dialogState = null;
      zcQtCloseDialogHost();
    }
    function zcQtDialogKeydown(ev) {
      var e = ev || {};
      if (!ZC_QUICK.dialogState) return;   /* 浮层不是 quick 的：不处理 */
      if (!ZC_QUICK.panel || !ZC_QUICK.panel.isConnected) {
        /* 残态自愈：本模块面板已被他方清掉（设置面板打开只 zcClear 宿主，不回调本模块）——
           就地清零，不再拦宿主内按键（否则设置面板的 Enter 被 preventDefault 吞掉） */
        ZC_QUICK.dialogState = null;
        ZC_QUICK.pending = null;
        return;
      }
      if (ZC_QUICK.sending) return;
      if (e.key === "Enter") {
        /* 确认框内 Enter 永不提交：公开发布只经确认按钮的显式点击（preventDefault 同时
           挡掉真实浏览器里焦点落在按钮上时 Enter 的原生 click 激活） */
        if (e.preventDefault) e.preventDefault();
        return;
      }
      if (e.key === "Escape") zcQtCancelDialog();
    }
    function zcQtConfirmSend() {
      var s = ZC_QUICK;
      if (!s.pending || s.sending || s.dialogState !== "confirm") return;
      var body = s.pending.body;
      var target = s.pending.issue;   /* 发送目标＝确认框捕获的快照 */
      s.confirmedOnce = true;   /* 本实例已明确确认过公开发布，后续可 Enter 直发 */
      s.pending = null;
      s.dialogState = null;
      zcQtCloseDialogHost();
      zcQtSubmit(body, target);
    }
    function zcQtVerify() {
      var s = ZC_QUICK;
      var u = s.unknown;
      if (!u || u.checking || s.sending) return;
      var snap = u.snapshot;
      u.checking = true;
      zcQtRenderDialog("unknown");
      var pending;
      try {
        pending = ZC.api.commentVerify({ issue: snap.issue, body: snap.body, since: snap.since });
      } catch (e) {
        u.checking = false;
        zcQtRenderDialog("recheck");
        return;
      }
      pending.then(function (res) {
        u.checking = false;
        var data = res && res.ok ? res.data : null;
        if (data && data.posted === true) {
          var comment = data.comment && typeof data.comment === "object" ? data.comment : {};
          s.unknown = null;
          s.dialogState = null;
          zcQtCloseDialogHost();
          zcQtFinishOwn(snap, comment);   /* 查到已发出：按核对回包的 id 入池＋清输入＋toast */
          return;
        }
        if (data && data.posted === false) {
          s.unknown = null;
          s.dialogState = null;
          zcQtCloseDialogHost();
          s.confirmedOnce = false;   /* 未发出：输入保留，重发必须再次经过确认框（新手势） */
          zcQtGate();
          zcQtShowError(zcQtT("unknown.notPosted"));
          return;
        }
        zcQtRenderDialog("recheck");   /* 读取失败：只给「稍后再查」 */
      }, function () {
        u.checking = false;
        zcQtRenderDialog("recheck");
      });
    }
    function zcQtRenderDialog(state) {
      var s = ZC_QUICK;
      var host = document.getElementById("zc-dialog");
      if (!host) return;
      zcClear(host);
      s.dialogState = state;
      var panel = zcEl("div", {
        id: "zc-qk-dialog", class: "zc-comp-dialog", role: "dialog",
        "aria-label": zcQtT(state === "confirm" ? "confirm.title" : "unknown.note")
      });
      if (state === "confirm" && s.pending) {
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcQtT("confirm.scope", { repo: ZC_GH_REPO_SLUG, number: s.pending.issue }) }));
        var bodyBox = zcEl("div", { id: "zc-qk-confirm-body", class: "zc-comp-confirm-body" });
        bodyBox.appendChild(document.createTextNode(s.pending.body));   /* 不可信输入只经 textContent */
        panel.appendChild(bodyBox);
        var row = zcEl("div", { class: "zc-comp-dialog-actions" });
        var cancel = zcEl("button", { id: "zc-qk-confirm-cancel", class: "zc-btn", type: "button", text: zcQtT("confirm.cancel") });
        zcQtTrack(cancel, "click", zcQtCancelDialog);
        var publish = zcEl("button", { id: "zc-qk-confirm-send", class: "zc-btn zc-btn-primary", type: "button", text: zcQtT("confirm.publish") });
        zcQtTrack(publish, "click", zcQtConfirmSend);
        row.appendChild(cancel);
        row.appendChild(publish);
        panel.appendChild(row);
      } else if (state === "unknown" && s.unknown) {
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcQtT("unknown.note") }));
        var row2 = zcEl("div", { class: "zc-comp-dialog-actions" });
        var check = zcEl("button", {
          id: "zc-qk-unknown-check", class: "zc-btn zc-btn-primary", type: "button",
          text: zcQtT(s.unknown.checking ? "unknown.checking" : "unknown.check")
        });
        check.disabled = s.unknown.checking;
        zcQtTrack(check, "click", zcQtVerify);
        var close = zcEl("button", { id: "zc-qk-unknown-close", class: "zc-btn", type: "button", text: zcQtT("unknown.close") });
        zcQtTrack(close, "click", zcQtCancelDialog);
        row2.appendChild(check);
        row2.appendChild(close);
        panel.appendChild(row2);
      } else if (state === "recheck" && s.unknown) {
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcQtT("unknown.note") }));
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-note", text: zcQtT("unknown.recheckNote") }));
        var row3 = zcEl("div", { class: "zc-comp-dialog-actions" });
        var recheck = zcEl("button", { id: "zc-qk-unknown-recheck", class: "zc-btn zc-btn-primary", type: "button", text: zcQtT("unknown.recheck") });
        zcQtTrack(recheck, "click", zcQtVerify);
        var close2 = zcEl("button", { id: "zc-qk-unknown-close", class: "zc-btn", type: "button", text: zcQtT("unknown.close") });
        zcQtTrack(close2, "click", zcQtCancelDialog);
        row3.appendChild(recheck);
        row3.appendChild(close2);
        panel.appendChild(row3);
      } else {
        return;   /* 状态与数据不匹配：不动浮层 */
      }
      host.appendChild(panel);
      s.panel = panel;
      host.hidden = false;
      var first = panel.querySelector("button");
      if (first && first.focus) first.focus();
      zcQtSweep();
    }

    /* ---------- 快捷弹幕：生命周期 ---------- */
    function zcQtInit() {
      zcStrings(ZC_QUICK_STRINGS);   /* 本分片新增词条（基表不动） */
      /* 接口面（60-composer 钩子与测试消费）：render 接回弹幕行；closeDialog 浮层互斥；
       * state() 只读快照 */
      ZC.quick = {
        render: zcQtRender,
        closeDialog: function () {
          if (ZC_QUICK.dialogState) zcQtCancelDialog();
        },
        state: function () {
          var s = ZC_QUICK;
          return {
            issue: ZC_QK_HALL_ISSUE,
            confirmedOnce: s.confirmedOnce,
            sending: s.sending,
            dialog: s.dialogState || null,
            sendDisabled: s.sendBtn ? s.sendBtn.disabled === true : null,
            reason: s.reasonEl ? s.reasonEl.textContent : "",
            mounted: !!(s.row && s.row.isConnected)
          };
        }
      };
    }
    function zcQtMount() {
      var s = ZC_QUICK;
      var host = document.getElementById("zc-quick");
      if (!host) return;
      zcQtRender();
      var dlg = document.getElementById("zc-dialog");
      if (dlg) zcQtTrack(dlg, "keydown", zcQtDialogKeydown);
      s.seenIdentity = zcComposerIdentityKey();
      s.seenLang = ZC_STATE.lang;
      s.unsub = zcOnState(function () {
        /* 身份（连接态）与语言变化才重画；普通取数通知不重建行（不打断输入焦点） */
        var identity = zcComposerIdentityKey();
        if (identity === s.seenIdentity && ZC_STATE.lang === s.seenLang) return;
        s.seenIdentity = identity;
        s.seenLang = ZC_STATE.lang;
        zcQtRender();
      });
    }
    function zcQtUnmount() {
      var s = ZC_QUICK;
      if (s.unsub) { s.unsub(); s.unsub = null; }
      s.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      s.listeners = [];
      if (s.row && s.row.parentNode) s.row.parentNode.removeChild(s.row);
      zcQtCloseDialogHost();
      /* 弹幕草稿冲刷（03-P1-8）：有未落盘的补丁（含待写的 draft）先发再清，与控制条同一条
         去抖链（本模块先于 ticker-controls 卸载，冲刷后对方卸载时为空操作） */
      if (ZC_TICKER_CONTROLS.saveTimer != null) zcTcSaveFlush();
      s.row = null;
      s.input = null;
      s.sendBtn = null;
      s.reasonEl = null;
      s.errorEl = null;
      s.text = "";
      s.composing = false;
      s.confirmedOnce = false;   /* 重挂后首次公开发送仍需确认 */
      s.sending = false;         /* 清在途闸（迟到回包由 mounted 守卫拦下 DOM 副作用） */
      s.pending = null;
      s.unknown = null;
      s.dialogState = null;
      s.seenIdentity = "";
      s.seenLang = "";
    }
    ZC.register("quick", { init: zcQtInit, mount: zcQtMount, unmount: zcQtUnmount });
