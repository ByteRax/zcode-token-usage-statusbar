    /* ---------- 最小状态 ----------
       phase: loading | ready | empty | error；generation 是在途代次：每次取数自增，
       回包携带的代次不等于当前值就是迟到结果，直接丢弃不覆盖新状态。
       lang 跟语言走（zcSetLang 写），lastError 存最近一次错误码（空串表示无错），
       lastErrorKind 存该错误的 kind（T040 读链错误文案按 kind 映射，空串表示未知），
       lastErrorRetryAt 存失败回包的恢复时刻（epoch 毫秒，限流错误视图与韧性条倒计时算 MM:SS
       用；null 表示无，成功与重新取数时清空），currentIssue 存当前选中话题号（T042 ZC.select
       写、null 表示未选；T043 详情消费）。
       degraded／listSource 是降级回源口径的动态键（跨路契约：48-filters 在回包结算时写入——
       degraded 真值＝本次展示的是降级缓存，listSource＝"cache"｜"network"；50-shell 的韧性条
       据此显隐「缓存于」徽标，读取侧对布尔与降级负载两种形态都守卫）。 */
    var ZC_STATE = { phase: "loading", lang: "zh", lastError: "", lastErrorKind: "", lastErrorRetryAt: null, currentIssue: null, generation: 0 };
    var ZC_STATE_SUBS = [];
    function zcSetState(patch) {
      Object.keys(patch).forEach(function (key) {
        ZC_STATE[key] = patch[key];
      });
      ZC_STATE_SUBS.slice().forEach(function (notify) { notify(); });
    }
    function zcOnState(notify) {
      ZC_STATE_SUBS.push(notify);
      return function () {
        var at = ZC_STATE_SUBS.indexOf(notify);
        if (at >= 0) ZC_STATE_SUBS.splice(at, 1);
      };
    }
    /* ---------- 偏好快照 Store（FIX-002 统一快照）----------
       页面侧唯一偏好事实源：revision、sidebarVisible、leftCollapsed 一个账本，导航开关
       （53）与列表折叠（54）不再各持快照——任意一方的回包都经 zcPrefsApply 进同一 reducer，
       对方经订阅感知，修掉「旧快照带回新版本写」的整对象覆盖（CR-01/06/11）。
       回包入口只有三个规则：
       · 形状不符整体拒绝（revision 非非负整数），一个字段都不动；
       · revision 低于当前一律拒绝（乱序回包、迟到的旧成功回包不降版本、不回退字段）；
       · 其余按字段校准（boolean 才采纳、缺省保持原值；兼容 {preferences:{…}} 包裹与平铺），
         变更才通知订阅者（订阅者各自小渲染，互不知晓对方存在）。
       乐观更新走 zcPrefsPatch（不动 revision、不设版本闸）。FIX-004 起写者每字段声明在途
       意图（zcPrefsIntentSet，代次单调）：apply 对带在途意图的字段跳过校准（他方成功／冲突
       回包不再瞬时回正在途乐观值——被挡下的服务端值暂存 held，写者失败结算时优先落它，不
       把服务端事实拖回切换前值；自己的回包先清意图再 apply，照常校准）；失败回滚由写者比对
       「在途意图代次是否仍是自己那笔」且乐观值在场——无关字段变化不再连累回滚被跳过。
       订阅在挂载时建立、卸载时退订（迟到通知不达）；Store 数据跨挂载存续（服务端事实），
       重挂载先用现值回放、再由读回包校准。 */
    var ZC_PREFS = { revision: null, sidebarVisible: null, leftCollapsed: false, loaded: false, tick: 0 };
    var ZC_PREFS_SUBS = [];
    /* FIX-004 在途写意图（每字段单槽）：写者发出前声明、结算先清；gen 单调，写者凭
       「gen 仍是自己那笔」判定意图未被更新意图接管（同字段新意图优先，旧意图丢弃）。 */
    var ZC_PREFS_INTENT = { sidebarVisible: null, leftCollapsed: null };
    var ZC_PREFS_HELD = { sidebarVisible: undefined, leftCollapsed: undefined };   /* 意图在途期间被暂缓的服务端校准值 */
    function zcPrefsIntentSet(field, value) {
      if (field !== "sidebarVisible" && field !== "leftCollapsed") return -1;
      var prev = ZC_PREFS_INTENT[field];
      var gen = prev === null ? 1 : prev.gen + 1;
      ZC_PREFS_INTENT[field] = { value: value === true, gen: gen };
      ZC_PREFS_HELD[field] = undefined;   /* 新意图作废旧暂存（上一笔的窗口已结束） */
      return gen;
    }
    /* gen 传入时只清自己那笔（被更新意图接管后不得误清新意图的槽位）；缺省整槽清（卸载兜底） */
    function zcPrefsIntentClear(field, gen) {
      var cur = field === "sidebarVisible" || field === "leftCollapsed" ? ZC_PREFS_INTENT[field] : null;
      if (cur !== null && (gen === undefined || cur.gen === gen)) ZC_PREFS_INTENT[field] = null;
    }
    function zcPrefsIntentOf(field) {
      return field === "sidebarVisible" || field === "leftCollapsed" ? ZC_PREFS_INTENT[field] : null;
    }
    /* 取走被暂缓的服务端校准值（读后即清，只结算方消费一次） */
    function zcPrefsHeldTake(field) {
      var held = field === "sidebarVisible" || field === "leftCollapsed" ? ZC_PREFS_HELD[field] : undefined;
      if (field === "sidebarVisible" || field === "leftCollapsed") ZC_PREFS_HELD[field] = undefined;
      return held;
    }
    function zcPrefsShape(data) {
      if (!data || typeof data !== "object") return null;
      var p = data.preferences && typeof data.preferences === "object" ? data.preferences : data;
      if (typeof p.revision !== "number" || !(p.revision >= 0) || p.revision % 1 !== 0) return null;
      return {
        revision: p.revision,
        sidebarVisible: typeof p.sidebarVisible === "boolean" ? p.sidebarVisible : null,
        leftCollapsed: typeof p.leftCollapsed === "boolean" ? p.leftCollapsed : undefined
      };
    }
    function zcPrefsNotify() {
      ZC_PREFS_SUBS.slice().forEach(function (notify) { notify(); });
    }
    function zcPrefsApply(shape) {
      if (!shape || typeof shape !== "object") return false;
      if (ZC_PREFS.revision !== null && shape.revision < ZC_PREFS.revision) return false;   /* 旧版本回包一律拒绝 */
      var side = typeof shape.sidebarVisible === "boolean";
      var left = typeof shape.leftCollapsed === "boolean";
      /* FIX-004 风险③：字段有在途写意图时跳过校准（写者自己的回包会先清意图再进来），
         被挡下的服务端值暂存 held，交写者失败结算时消费 */
      var sideHeld = side && zcPrefsIntentOf("sidebarVisible") !== null;
      var leftHeld = left && zcPrefsIntentOf("leftCollapsed") !== null;
      if (sideHeld) ZC_PREFS_HELD.sidebarVisible = shape.sidebarVisible;
      if (leftHeld) ZC_PREFS_HELD.leftCollapsed = shape.leftCollapsed;
      var changed = ZC_PREFS.revision !== shape.revision || ZC_PREFS.loaded !== true;
      if (side && !sideHeld && ZC_PREFS.sidebarVisible !== shape.sidebarVisible) changed = true;
      if (left && !leftHeld && ZC_PREFS.leftCollapsed !== shape.leftCollapsed) changed = true;
      ZC_PREFS.revision = shape.revision;
      if (side && !sideHeld) ZC_PREFS.sidebarVisible = shape.sidebarVisible;
      if (left && !leftHeld) ZC_PREFS.leftCollapsed = shape.leftCollapsed;
      ZC_PREFS.loaded = true;
      if (changed) { ZC_PREFS.tick += 1; zcPrefsNotify(); }
      return true;
    }
    function zcPrefsPatch(patch) {
      if (!patch || typeof patch !== "object") return;
      var changed = false;
      if (patch.sidebarVisible === true || patch.sidebarVisible === false) {
        if (ZC_PREFS.sidebarVisible !== patch.sidebarVisible) changed = true;
        ZC_PREFS.sidebarVisible = patch.sidebarVisible;
      }
      if (patch.leftCollapsed === true || patch.leftCollapsed === false) {
        if (ZC_PREFS.leftCollapsed !== patch.leftCollapsed) changed = true;
        ZC_PREFS.leftCollapsed = patch.leftCollapsed;
      }
      if (changed) { ZC_PREFS.tick += 1; zcPrefsNotify(); }
    }
    function zcPrefsSnapshot() {
      return { revision: ZC_PREFS.revision, sidebarVisible: ZC_PREFS.sidebarVisible, leftCollapsed: ZC_PREFS.leftCollapsed, loaded: ZC_PREFS.loaded, tick: ZC_PREFS.tick };
    }
    function zcPrefsSubscribe(notify) {
      if (typeof notify !== "function") return function () {};
      ZC_PREFS_SUBS.push(notify);
      return function () {
        var at = ZC_PREFS_SUBS.indexOf(notify);
        if (at >= 0) ZC_PREFS_SUBS.splice(at, 1);
      };
    }
