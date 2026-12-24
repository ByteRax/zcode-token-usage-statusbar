  /* ---------- 确定性历史行（v71）：完成的 turn 在消息流末尾插统计行 ----------
   * 数据来自 tracker（renderer store 投影），不再要求模型自跑统计脚本（hook 已去指令）。
   * 虚拟列表回收重挂后由扫描重建；旧消息（tracker 无记录）不补造；
   * 同容器已有模型历史统计行（isRateLine）则跳过，避免双行。 */
  var ZU_DET_FONT_SIZE = "0.8125rem";   // v78：宿主正文号偏大，用户要求缩小（13px）
  var detTimer = 0;
  function zuDetFeatureEnabled() {
    return !(typeof supportsFeature === "function" && !supportsFeature("turnStatsLine")) &&
      !(typeof zuFeatureHiddenState === "function" && zuFeatureHiddenState("turnStatsLine"));
  }
  /* v79：统计行在 turn 容器内的落点——hover 工具条之前、data-state="closed" 弹出层
   * 之后（工具条类名 opacity-0 … group-hover/assistant-turn:opacity-100，Tailwind
   * 类名含 : / [ ] 特殊字符，querySelector 转义易碎 → 按子节点 className 子串匹配）。
   * v82：新开会话的 turn 容器里工具条不在直接子层，嵌在 group/assistant-turn
   * flex w-full flex-col gap-5 → flex flex-col gap-5 内容列末尾——直接子层找不到时
   * 深度找工具条，insertBefore 落到锚点的父容器（即内容列内、工具条之上）。
   * 都找不到（宿主改版）回退 appendChild（旧行为，容器末尾）。 */
  function zuDetAnchor(box) {
    try {
      var kids = box.children, i, cls;
      for (i = kids.length - 1; i >= 0; i--) {
        cls = String(kids[i].className || "");
        if (cls.indexOf("group-hover/assistant-turn") >= 0 && cls.indexOf("opacity-0") >= 0)
          return kids[i];
      }
      var deep = box.querySelectorAll("div");
      for (var j = 0; j < deep.length; j++) {
        cls = String(deep[j].className || "");
        if (cls.indexOf("group-hover/assistant-turn") >= 0 && cls.indexOf("opacity-0") >= 0)
          return deep[j];
      }
      for (i = kids.length - 1; i >= 0; i--) {
        if (kids[i].getAttribute && kids[i].getAttribute("data-state") === "closed")
          return kids[i].nextSibling;   // null = 已到末尾，insertBefore(node, null) 即 append
      }
    } catch (e) { }
    return null;
  }
  function zuDetPlace(box, node) {
    try {
      var anchor = zuDetAnchor(box);
      if (anchor && anchor === node.nextSibling) return;   // 已在位（React 重排兜底快速路径）
      if (anchor) { anchor.parentElement.insertBefore(node, anchor); return; }   // v82：深度锚点挂锚的父容器
      if (node.parentElement !== box) box.appendChild(node);
    } catch (e) { FATAL.detErr = String((e && e.stack) || e); }
  }
  function zuDetBuildLine(ownerToken, tid, text) {
    /* 样式基本交还宿主默认（模型时代贴的 Markdown 引用块就是这套渲染：彩色 ⚡、
     * 正文亮度、引用线）；唯一例外字号（v78）：用户反馈宿主正文号太大，内联缩到
     * 0.8125rem（13px）。必须内联——本节点长在宿主消息流 prose 容器内，bar 内部
     * 样式表够不着，挂 head 的外来样式又会被 React 清掉（历史根因）。 */
    var quote = document.createElement("blockquote");
    quote.__zuDetOwner = ownerToken;
    quote.__zuDetTid = tid;   // v345：宽限只给仍属同一 tid 的行
    quote.dataset.zusageDeterministic = "1";
    var p = document.createElement("p");
    p.dataset.zusageDeterministic = "1";
    p.style.fontSize = ZU_DET_FONT_SIZE;
    p.textContent = text;
    quote.appendChild(p);
    return quote;
  }
  /* v258：桥缺席（表外客户端版本）时的辅助对话识别兜底：沿 React fiber 找宿主
   * SessionPane 组件帧的 tabId props（JSX 属性名不被压缩）。只读、限深 24 层、撞更外层
   * 会话/分栏根止步；返回宿主 tabId 或 ""（失败/歧义一律空串，fail-closed）。sidechat
   * 切片测试（richTextCache→zuDiagStats）覆盖本函数；coordinator 里的同文副本因
   * port-patches 切片与本区间不相交而无法共享，两处须同步改。 */
  function fiberSideIdOf(el) {
    try {
      var keys = Object.keys(el), fk = "";
      for (var i = 0; i < keys.length; i++) {
        if (keys[i].indexOf("__reactFiber$") === 0 || keys[i].indexOf("__reactInternalInstance$") === 0) { fk = keys[i]; break; }
      }
      if (!fk) return "";
      var fiber = el[fk], hit = "", depth = 0;
      while (fiber && depth++ < 24) {
        var node = fiber.stateNode;
        if (node && node !== el && node.getAttribute &&
            (node.hasAttribute("data-session-id") || node.hasAttribute("data-pane-id"))) break;
        var p = fiber.memoizedProps || fiber.pendingProps;
        if (p && typeof p.tabId === "string" && p.tabId.indexOf("selection-side-chat:") === 0) {
          if (hit && hit !== p.tabId) return "";
          hit = p.tabId;
        }
        fiber = fiber.return;
      }
      return hit;
    } catch (e) { return ""; }
  }
  /* 只接受唯一且最内层的会话根；根缺失或同根歧义时不借其他实例的数据。 */
  function detOwnerOf(box) {
    var owner = null, best = null;
    for (var i = 0; i < instances.length; i++) {
      var root = instances[i].detRoot && instances[i].detRoot();
      if (!root || !root.contains || !root.contains(box)) continue;
      if (!best || (best !== root && best.contains(root))) { owner = instances[i]; best = root; }
      else if (root === best || !root.contains(best)) return null;
    }
    /* 主根可能包住尚未挂载实例的侧聊；识别到侧聊边界时只能由对应侧聊实例认领。 */
    for (var p = box; p && p !== document.body; p = p.parentElement) {
      if (!p.getAttribute) continue;
      var testid = String(p.getAttribute("data-testid") || "");
      var side = testid.indexOf("v4-session-pane-selection-side-chat:") === 0 ? testid.slice("v4-session-pane-".length) : "";
      var bridgePid = String(p.getAttribute("data-zusage-pane-id") || "");
      if (!side && bridgePid.indexOf("selection-side-chat:") === 0 && p.getAttribute("data-zusage-scope-version") === "1") side = bridgePid;
      if (!side && p.getAttribute("data-zusage-scope-version") !== "1" &&
          p.hasAttribute && p.hasAttribute("data-session-id")) side = fiberSideIdOf(p);   // v258：宿主 testid 也缺失的表外版本兜底
      if (side) return owner && owner.pid === side && best === p ? owner : null;
    }
    /* v458 子代理窗格：无实例认领的 box 回退观察器
     * （发现即建、按 sid 幂等；窗格根=最近 sess_subagent_ 会话根，与实例 root 天然不嵌套）。 */
    if (!owner) {
      var sub = zuSubDetEnsure(box);
      if (sub) {
        var subRoot = sub.detRoot();
        if (subRoot && subRoot.contains(box)) { owner = sub; best = subRoot; }
      }
    }
    return owner;
  }
  function detSeenKey(box, tid) {   // v174：同 owner 内按 tid 去重（嵌套容器），跨 owner 各自独立
    var owner = detOwnerOf(box);
    return owner ? owner.pid + "|" + tid : null;
  }
  function detStatsFor(box, tid) {
    var owner = detOwnerOf(box);
    return owner ? owner.statsFor(tid) : null;
  }
  /* ===== v458 子代理窗格统计行：伪 owner 观察器 =====
   * 子代理窗格（sess_subagent_* 只读分栏）没有 overlay 实例，det 链的实例归属/请求门/
   * 投递门三处都进不去。观察器以 sid 为键实现 owner 接口（getSid/getScope/detRoot/
   * statsFor/isCurrentTurn/bridgeInfo），detOwnerOf 与实例同规则认领——扫描、占位行、
   * 富文本回推整套既有机制复用（诊断只加一个 sub 段）。身份取窗格自身（zuSubDetPaneScope）：远端或
   * 带身份的窗格一律不认领，不借本地实例的身份去查本地库（issue #40 的 fail-closed 同款）。
   * store 走子代理速率槽位同款双路径（注册表按本地键精确直绑 → 桥 v2 acquire 租约，
   * refcount、dispose 时 off 释放）。发现搭 detOwnerOf 的无归属回退便车（零新增文档级
   * 查询），生命周期清理搭 sharedTick 便车（零新增定时器）；活跃轮号在订阅回调里推送
   * 缓存（isCurrentTurn 不读 store——issue #309 纪律：v2 桥 getState 是 O(window) 深拷贝，
   * 禁入周期调用路径）。富文本请求带页面轮号（02 分片 turnRef → 主桥 --turn-ref）：只认
   * 窗格里这一轮、且该轮已结束才出数——别的轮、进行中的轮、库还没追上的轮都取不到，
   * 不会挂错轮，也不会把半截统计缓存成定稿。 */
  var zuSubDetPanes = {};
  function zuSubDetPaneList() {
    var list = [];
    for (var sid in zuSubDetPanes) list.push(zuSubDetPanes[sid]);
    return list;
  }
  function zuSubDetHasOwner(owner) {   // 02 分片 noInst/stale 门放行观察器 owner（切片测试无 03 分片时调用方 typeof 守卫）
    if (!owner) return false;
    for (var sid in zuSubDetPanes) if (zuSubDetPanes[sid] === owner) return true;
    return false;
  }
  /* v493（用户实报）：观察器 owner 的「亲历完成但轮头缺 outputTokens」轮。宿主投影只给主会话轮
   * （query_source='main_turn'）的轮头累计 outputTokens（product-projection onModelComplete 的
   * isMainTurn 门），子代理会话的轮头从不带该字段——tracker 读数恒 complete / observedLive 为真、
   * outputTokens=null（缺字段 ≠ 零输出）。scanDeterministicLines 据此把这类轮按纯富文本轮处理，
   * 不走 v74「零输出即本轮统计不可用」。outputTokens === 0（宿主恢复的历史轮 / 宿主明确报零）与
   * 非亲历轮不在内，维持原规则（v74 / v467）。 */
  function zuSubDetHeaderNoOutput(owner, stats) {
    return !!stats && stats.complete && stats.observedLive && stats.outputTokens === null && zuSubDetHasOwner(owner);
  }
  function zuSubDetDiag() {   // panes=窗格数，bound=已绑定 store 数，retrying=未绑定（拿不到 store 或绑定失败，等 2s 重试）
    var bound = 0, n = 0;
    for (var sid in zuSubDetPanes) { n++; if (zuSubDetPanes[sid].store) bound++; }
    return { panes: n, bound: bound, retrying: n - bound };
  }
  function zuSubDetPaneScope(root) {   // 窗格自身的本地 scope；远端 / 带身份 / 无法确认本地 → null（不认领）
    if (root.getAttribute("data-zusage-scope-version") === "1") {
      /* 桥写在会话根上的 scope 属性（与 readPaneScope 同一来源；比它少核对一项 paneId）。paneId 不核对：
       * 观察器没有宿主 pane 身份，根节点本身就是窗格，这些属性与 data-session-id 同节点同写。 */
      var path = root.getAttribute("data-zusage-workspace-path"), identity = root.getAttribute("data-zusage-workspace-identity"), remote = root.getAttribute("data-zusage-remote-session-id");
      if (typeof path !== "string" || !path.trim() || typeof identity !== "string" || typeof remote !== "string" ||
          /[\x00-\x1f\x7f]/.test(path + identity + remote) || identity.trim() || remote) return null;
      return { workspacePath: path };
    }
    /* 桥缺席（表外宿主 / 补装失败）时的退路：仅当本窗口每一个实例的 scope 都是已验证的本地
     * scope 才认领——实例里有远端分栏，或任何一个实例的 scope 不明，就不认领；实例分布在
     * 多个本地工作区时分不清窗格属于哪一个，同样不认领。只看得见 overlay 实例：没有实例的
     * 远端分栏识别不了（规格已知限制）。 */
    if (!instances.length) return null;
    var local = null;
    for (var i = 0; i < instances.length; i++) {
      var inst = instances[i], sc = inst.getScope ? inst.getScope() : null;
      var path = sc ? sc.workspacePath : null;
      if (!sc || sc.identity || sc.remoteSessionId ||
          typeof path !== "string" || !path.trim() || /[\x00-\x1f\x7f]/.test(path)) return null;
      if (local === null) local = path; else if (local !== path) return null;
    }
    return { workspacePath: local };
  }
  function zuSubDetBind(w) {   // 注册表按本地键精确直绑 → 桥 v2 acquire 租约；失败 2s 重试（同 subSlotReset 纪律）
    /* 永不抛：它跑在扫描（detOwnerOf 的无归属回退）与 sharedTick 两条周期路径上，抛了会打断主会话的
     * 扫描。任何一步失败——拿不到 store、订阅时抛异常、拿不到退订函数、订阅的同步首跑身份不符——都把
     * 已经拿到的订阅、租约与 tracker 当场放掉再重试，不挂在观察器上（租约泄漏；真实 subscribeStore
     * 的退订函数自己会 dispose tracker，拿不到退订函数时由这里兜底）。 */
    var store = null, tracker = null, off = null, fail = false;
    try {
      store = zuTryBindStore(w.getSid(), w.scope) || zuAcquireSubStore(w.getSid(), w.scope);
      if (!store) { w.retryAt = Date.now() + 2000; return; }
      tracker = TURN_STATS.createTracker();
      off = TURN_STATS.subscribeStore(store, tracker, function (st) {
        if (w.dead) return;
        var snap = st && st.snapshot;
        if (!snap || snap.sessionId !== w.getSid()) {
          if (!w.store) { fail = true; return; }   // 订阅的同步首跑就身份不符（观察器尚未入册）：按绑定失败处理，不带着别的会话的 store 入册
          zuSubDetPaneDispose(w.getSid());          // 绑定之后收到别的会话的快照：关闭/换代，整观察器撤除待重发现
          return;
        }
        w.activeTid = zuActiveTurnId(snap);
      });
      /* subscribeStore 会同步先跑一次回调：首跑身份不符时回调已把 fail 置位。 */
      if (!off || w.dead) fail = true;
    } catch (e) { fail = true; }
    if (fail) {
      try { if (off) off(); } catch (e) { }
      try { if (store && store.off) store.off(); } catch (e) { }
      try { if (tracker) tracker.dispose(); } catch (e) { }
      w.retryAt = Date.now() + 2000;
      return;
    }
    w.store = store; w.tracker = tracker; w.off = off;
  }
  function zuSubDetPaneDispose(sid) {
    var w = zuSubDetPanes[sid];
    if (!w) return;
    w.dead = true;
    try { if (w.off) w.off(); } catch (e) { }
    try { if (w.store && w.store.off) w.store.off(); } catch (e) { }
    try { if (w.tracker) w.tracker.dispose(); } catch (e) { }
    delete zuSubDetPanes[sid];
  }
  function zuSubDetDisposeAll() {   // cleanupDeterministic/主开关关闭链：租约全释放（发现门随之停开）
    for (var sid in zuSubDetPanes) {
      var w = zuSubDetPanes[sid];
      w.dead = true;
      try { if (w.off) w.off(); } catch (e) { }
      try { if (w.store && w.store.off) w.store.off(); } catch (e) { }
      try { if (w.tracker) w.tracker.dispose(); } catch (e) { }
    }
    zuSubDetPanes = {};
  }
  function zuSubDetPaneTick() {   // sharedTick 便车：只巡注册表（零文档级查询）；发现走 detOwnerOf 无归属回退
    if (stale() || !zuDetFeatureEnabled()) return;
    for (var sid in zuSubDetPanes) {
      var w = zuSubDetPanes[sid];
      if (w.dead || !w.root.isConnected) { zuSubDetPaneDispose(sid); continue; }
      if (!w.store && Date.now() >= (w.retryAt || 0)) zuSubDetBind(w);
    }
  }
  function zuSubDetEnsure(box) {   // detOwnerOf 无归属回退：最近会话根=sess_subagent_ 时建观察器（按 sid 幂等）
    if (!zuDetFeatureEnabled()) return null;
    var p = box;
    while (p && p !== document.body) {
      if (p.hasAttribute && p.hasAttribute("data-session-id")) {
        var sid = p.getAttribute("data-session-id") || "";
        if (/^sess_subagent_[A-Za-z0-9_-]{1,72}$/.test(sid)) {
          if (!zuSubDetPanes[sid]) {
            var scope = zuSubDetPaneScope(p);
            if (scope) zuSubDetPanes[sid] = zuSubDetPaneCreate(sid, p, scope);
          }
          return zuSubDetPanes[sid] || null;
        }
        return null;   // 最近会话根不是子代理窗格：不越级认领
      }
      p = p.parentElement;
    }
    return null;
  }
  function zuSubDetPaneCreate(sid, root, scope) {
    var w = {
      pid: "subagent-pane:" + sid, root: root, scope: scope, store: null, tracker: null, off: null,
      activeTid: "", retryAt: 0, dead: false,
      getSid: function () { return sid; },
      getScope: function () { return { sid: sid, identity: "", workspacePath: scope.workspacePath, remoteSessionId: "" }; },
      detRoot: function () { return root.isConnected ? root : null; },
      statsFor: function (tid) { try { return w.tracker ? w.tracker.get(tid) : null; } catch (e) { return null; } },
      isCurrentTurn: function (tid) { return !!tid && tid === w.activeTid; },   // 活跃轮号由订阅回调推送缓存（不读 store）
      bridgeInfo: function () { return { subPane: sid.slice(-8), bound: !!w.store }; }
    };
    zuSubDetBind(w);
    return w;
  }
  function zuSubDetIsLastTurnBox(w, box) {   // 窗格最后一轮判定（纯 DOM 判据，不依赖桥快照）：存量轮（tracker 无记录）只给窗格最后一轮发查询——没有 tracker 完成态可依的轮，其余与主会话一致不出行；查询本身按页面轮号精确定位这一轮。快照里没有该窗格 turnHeader 时（冷窗格）activeTid 恒空，isCurrentTurn 门不可用，故用 DOM 判据
    var root = w.detRoot();
    if (!root || !box.getAttribute) return false;
    var tid = box.getAttribute("data-turn-id");
    if (!tid) return false;
    var list = root.querySelectorAll("[data-turn-id]");
    for (var i = list.length - 1; i >= 0; i--) {
      var el = list[i], t = el.getAttribute && el.getAttribute("data-turn-id");
      if (!t) continue;
      return t === tid && (el === box || el.contains(box) || box.contains(el));   // 嵌套容器（v4 单元包 section）同 tid 均算最后一轮
    }
    return false;
  }
  /* 节点只保存不透明令牌，不暴露 SID、工作区或远端身份。tracker 换代不改变令牌。 */
  var detOwnerTokens = new WeakMap();
  function detOwnerToken(owner) {
    if (!owner || !owner.getSid || !owner.getScope) return null;
    var sid = owner.getSid(), scope = owner.getScope();
    if (!sid || (scope && scope.sid !== sid)) return null;
    var side = String(owner.pid).indexOf("selection-side-chat:") === 0;
    if (side && (!scope || scope.identity !== "" || scope.remoteSessionId !== "")) return null;
    var identity = scope ? JSON.stringify([sid, scope.identity, scope.workspacePath, scope.remoteSessionId]) : JSON.stringify([sid, "no-pane-scope"]);
    var entry = detOwnerTokens.get(owner);
    if (!entry || entry.identity !== identity) {
      entry = { identity: identity, token: {} };
      detOwnerTokens.set(owner, entry);
    }
    return entry.token;
  }
  var ZU_DET_NULL_GRACE = 3, ZU_DET_NULL_MS = 1000;   // v345 issue #327：令牌连续取不到的拍数且墙钟都达标才撤行（扫描 0.5s/拍）
  var zuDetScanSeq = 0;   // 扫描序号：同一次扫描内同一行被多个 box 命中时只计一次
  function zuDetNullOwner(owner, count) {   // 带行的 box 令牌为空时归因并（count 时）计数：owner=无归属实例（含侧聊边界/同根歧义），sid=实例无会话，scope=scope 与 sid 不符/侧聊远端；返回原因
    var n = scanDeterministicLines.nulls, why = !owner || !owner.getSid ? "owner" : (!owner.getSid() ? "sid" : "scope");
    if (count) n[why]++;
    return why;
  }
  function scanDeterministicLines() {
    if (stale() || !zuDetFeatureEnabled()) return;
    zuDetScanSeq++;
    if (typeof zuScanModeSync === "function") zuScanModeSync();   // F-01 规则 23：开关/容器模式变迁在此收敛（关闭态撤行与周期扫描、回退态保周期扫描、观察态保观察器）
    try {
      if (!state.rateLine || !TURN_STATS) {   // 开关关闭：撤下自己插的行（模型历史行不动）
        document.querySelectorAll("[data-zusage-deterministic]").forEach(function (el) { el.remove(); });
        zuSubDetDisposeAll();   // v458：子代理窗格观察器的租约与订阅一并释放（扫描停了没人再收它们；开关重开时 detOwnerOf 重新发现）
        return;
      }
      /* 两种选择器可能同时命中同一个 turn（外层 [data-v4-turn-unit] 包着内层
       * section，二者带同一个 data-turn-id）：按 owner+tid 去重（v174：辅助对话与
       * 主分栏并存时不同会话可能同名 tid，纯 tid 去重会吞掉第二个视图的行），
       * section 更具体，优先用它当容器，避免同一轮被当成两个独立容器各插一条。 */
      var boxes = [], seen = {};
      /* F-01 规则 23：观察态只扫限界集合（调度器给定的 addedNodes 派生 box，或各容器末 5 轮），
       * null=全文档（回退态/旧宿主/无实例，行为与此前一致）。下方两条全文档查询的整行不改。 */
      var scopedBoxes = typeof zuDetScopedBoxes === "function" ? zuDetScopedBoxes() : null;
      if (scopedBoxes) boxes = scopedBoxes;
      else {
      document.querySelectorAll("section[data-turn-id]").forEach(function (el) {
        var t = el.getAttribute("data-turn-id");
        var key = t && detSeenKey(el, t);
        if (t && (!key || !seen[key])) { if (key) seen[key] = 1; boxes.push(el); }
      });
      document.querySelectorAll("[data-v4-turn-unit][data-turn-id]").forEach(function (el) {
        var t = el.getAttribute("data-turn-id");
        var key = t && detSeenKey(el, t);
        if (t && (!key || !seen[key])) { if (key) seen[key] = 1; boxes.push(el); }
      });
      }
      /* v86 诊断（≥10s 一次写 __zusageDiag.det，主进程泵取回写 diag-<n>.json）：每轮容器的行类型
       * （rich/ph/na/keep/model/none）与 tracker 视图、各 pane 的桥接快照窗口——排"历史轮不可用"类问题用 */
      var wantDiag = Date.now() - (scanDeterministicLines.diagAt || 0) > 10000, diagTurns = wantDiag ? [] : null;
      for (var i = 0; i < boxes.length; i++) {
        var box = boxes[i];
        var tid = box.getAttribute && box.getAttribute("data-turn-id");
        if (!tid) continue;
        var owner = detOwnerOf(box), ownerToken = detOwnerToken(owner);
        var mine = null;
        try { mine = box.querySelector("[data-zusage-deterministic]"); } catch (e) { }
        /* v345 issue #327：令牌瞬时取不到（getSid 空串、实例重绑、同根歧义）的单拍里，已验证归属的行
         * 宽限再撤——此前当拍整块 remove 且 continue 不重建，逐拍抖动即约 0.5s 一档的消失/重现
         * （块高归零、下方内容跳动）。宽限只给「证据缺席」型空令牌（reason=owner 无归属实例 / sid
         * 实例暂无会话）且行仍属同一 tid（__zuDetTid，防虚拟列表复用节点滞留旧轮文本）：连续
         * ZU_DET_NULL_GRACE 拍且跨过 ZU_DET_NULL_MS 才撤（扫描另有富文本回执/设置开关同步调用，
         * 纯拍数可能被爆发耗尽；纯墙钟又会被后台节流拉长，故两者并取）。scope 与 sid 不符/侧聊
         * 远端是「属于别的会话」的反证，归属换成另一个有效令牌（SID/scope 切换）、无 __zuDetOwner
         * 或 __zuDetTid 的遗留行无法证明归属，均仍即时撤——fail-closed 对这些情形不松动。 */
        if (mine && !ownerToken) {
          /* fresh：同一次扫描里外层 [data-v4-turn-unit] 与内层 section 可命中同一行（owner 为空时 detSeenKey
           * 不去重），按扫描序号只推进一次计数/计时/诊断，否则拍数门与 nullOwner 数字翻倍。 */
          var nullFresh = mine.__zuDetNullSeq !== zuDetScanSeq, nullWhy = zuDetNullOwner(owner, nullFresh);
          if (nullWhy !== "scope" && mine.__zuDetOwner && mine.__zuDetTid === tid) {
            if (nullFresh) {
              mine.__zuDetNullSeq = zuDetScanSeq;
              if (!mine.__zuDetNull) { mine.__zuDetNull = 0; mine.__zuDetNullAt = Date.now(); }
              mine.__zuDetNull++;
            }
            var nullDt = Date.now() - mine.__zuDetNullAt;   // 负值=系统时钟回拨：视为到期，免得行无限滞留
            if (mine.__zuDetNull < ZU_DET_NULL_GRACE || (nullDt >= 0 && nullDt < ZU_DET_NULL_MS)) {
              if (nullFresh) scanDeterministicLines.nulls.grace++;
              continue;
            }
          }
        }
        if (mine && (!ownerToken || mine.__zuDetOwner !== ownerToken)) {
          scanDeterministicLines.nulls[ownerToken ? "swap" : "removed"]++;   // swap=非空令牌换代撤旧（同拍重建），removed=空令牌撤行
          mine.remove(); mine = null;
        }
        if (!ownerToken) continue;
        if (mine) mine.__zuDetNull = 0;
        var richKey = zuRichKey(owner, tid);
        var rec = diagTurns ? { tid: tid.slice(-8) } : null;
        if (rec) diagTurns.push(rec);
          if (mine) {
            /* 已插过：重挂/数据演进后从 tracker 重建文本；观测过但记录已清（换代）、
             * 或完成但确实零输出（无意义数字，如"耗时 939.0s"配"输出 0 token"）则明示不可用 */
            var again = detStatsFor(box, tid);   // v174：按实例归属取数，不跨实例首命中
          var againOk = !!again && again.complete && zuHasMeaningfulOutput(again);
          if (!againOk && again && again.isCompact) {
            /* v230 压缩轮（轮内带 compact 类 timelineMarker）：无正文的辅助轮，消耗已计入
             * 今日/会话累计，宿主「上下文已压缩」提示已承载语义——旧版误插的「本轮统计不可用」
             * 撤下，不再误导（marker 未来带输出数字时 againOk 成立，仍照常显示）。
             * tracker 无记录时走下方 v86 保留分支。 */
            mine.remove();
            if (rec) { rec.line = "compact"; rec.st = zuDiagStats(again); }
            continue;
          }
          /* v493：子代理窗格亲历完成轮缺轮头输出数（zuSubDetHeaderNoOutput）同样按本分支保留——它的行
           * 只可能是富文本（纯富文本轮不插占位），缓存条目被淘汰后原文保留，不翻成「不可用」 */
          var againNoOut = !againOk && typeof zuSubDetHeaderNoOutput === "function" && zuSubDetHeaderNoOutput(owner, again);
          if (!againOk && !(again && again.observedLive && !againNoOut)) {
            /* v86：tracker 无记录（快照窗口滑出/store 换代/热更新换 tracker）或重绑后一步到位捞到的
             * 历史存量轮缺 outputTokens（缺字段 ≠ 零输出）——都不据此改判"不可用"：已完成轮的数字不会
             * 过时，保留已有占位/富文本；此前误插的"不可用"行直接撤下。仅亲历过的真实零输出轮仍明示 */
            var keptLine = mine.querySelector("p") || mine;
            if (richTextCache[richKey]) {
              if ((keptLine.textContent || "") !== richTextCache[richKey]) keptLine.textContent = richTextCache[richKey];
              if (!keptLine.style.fontSize) keptLine.style.fontSize = ZU_DET_FONT_SIZE;
              zuDetPlace(box, mine);
            } else if (zuIsUnavailableText(keptLine.textContent)) mine.remove();
            else zuDetPlace(box, mine);
            if (rec) { rec.line = richTextCache[richKey] ? "rich" : "keep"; rec.st = zuDiagStats(again); }
            continue;
          }
          var againText = againOk ? zuFinalText(again) : zuUnavailableText();
          if (againOk) zuRequestTurnText(owner, tid, again);   // 仍缺富文本就补发（限流见函数内）
          var text = richTextCache[richKey] || againText;
          var line = mine.querySelector("p") || mine;
          if ((line.textContent || "") !== text) line.textContent = text;
          if (!line.style.fontSize) line.style.fontSize = ZU_DET_FONT_SIZE;   // 旧代节点补样式（热更间隙）
          zuDetPlace(box, mine);   // React 重排后兜住用户指定位置（工具条之前）
          if (rec) { rec.line = richTextCache[richKey] ? "rich" : (againOk ? "ph" : "na"); rec.st = zuDiagStats(again); }
          continue;
        }
        var hasModel = false;
        try {
          box.querySelectorAll("blockquote p, blockquote, p").forEach(function (el) {
            if (!hasModel && isRateLine(el)) hasModel = true;
          });
        } catch (e) { }
        if (hasModel) { if (rec) rec.line = "model"; continue; }   // 模型历史统计行在位：不叠双行
        var stats = detStatsFor(box, tid);   // v174：按实例归属取数，不跨实例首命中
        if (rec) { rec.line = "none"; rec.st = zuDiagStats(stats); }
        /* v458：观察器 owner 的窗格存量轮（观察器绑定前已完成，tracker 无记录）——tracker 门放行
         * 为「纯富文本轮」：缓存命中直接插行；未命中且是窗格最后一轮才发查询、**不插占位**
         * （deliver 空回执不写缓存 → 该轮没结束、库还没追上或旧主桥降级时永不插行，与「未观测
         * 轮不插行」现状一致，绝不显示误导性的「本轮统计不可用」）。请求带页面轮号（02 分片
         * turnRef → 主桥 --turn-ref），取回的就是这一轮自己的富文本，不是「最新一轮」：别的轮
         * 取不到，进行中的轮要等它结束才有。富文本到达后重扫经本分支插行，再往后的拍次由
         * 上方 v86 keep 分支自维持。主会话实例（zuSubDetHasOwner 判否）不受影响，走下方既有
         * tracker 门。 */
        if (!stats && typeof zuSubDetHasOwner === "function" && zuSubDetHasOwner(owner)) {
          if (richTextCache[richKey]) {
            zuDetPlace(box, zuDetBuildLine(ownerToken, tid, richTextCache[richKey]));
            if (rec) rec.line = "rich";
          } else if (zuSubDetIsLastTurnBox(owner, box)) {
            zuRequestTurnText(owner, tid, { sessionId: owner.getSid() });   // 最小替身：zuRequestTurnText 只读 sessionId（noSid 门）
          }
          if (rec && !rec.line) rec.line = "subwait";
          continue;
        }
        if (!stats || !stats.complete) continue;   // 未完成 / 旧消息（tracker 无记录）不插
        var statsOk = zuHasMeaningfulOutput(stats);
        if (!statsOk && !stats.observedLive && !richTextCache[richKey]) {
          /* v467：切回补捞的完成轮（重绑新建 tracker 后非亲历）在窗口头部行缺真实输出数
           * 时的静默跳过，会让「离开期间完成的回答」永远没有统计行（真机 diag 实证缺失轮
           * 清一色 live:0/out:0/line:none——宿主快照只有最近完成轮带 outputTokens）。改为
           * 仍是实例活跃轮（无更新轮顶替，--current 语义正确定位这一轮）且非压缩轮时按
           * 既有 --current 通道要富文本（最小替身只带 sessionId），到达后下一拍经下方
           * 缓存穿越插入；不插占位——空回执不写缓存即永不插行（v458 存量轮同契约），
           * 用户新提问后 promptTs 前移、旧轮回执为空自然放弃。被顶替/压缩轮维持 v86/v230
           * 静默（flush notCur 门兜底；rec.line 停在 none）。 */
          if (!stats.isCompact && owner.isCurrentTurn && owner.isCurrentTurn(tid)) {
            if (zuRequestTurnText(owner, tid, { sessionId: owner.getSid() }) && rec) rec.line = "backwait";   // noSid 门只读 sessionId；未入队（尝试耗尽/身份拒绝）不标等回执
          }
          continue;
        }
        /* v493（用户实报）：子代理窗格里开着窗格看它跑完的轮，轮头从不带 outputTokens
         * （zuSubDetHeaderNoOutput）——此前被当成 v74「真实零输出」：插「本轮统计不可用」且不发请求，
         * 而库里这一轮数据齐全。改为纯富文本轮：缓存命中直接插富文本；未命中且非压缩轮就发带页面
         * 轮号的请求（有 tracker 完成记录即可，不限窗格最后一轮——请求按轮号精确定位这一轮）；
         * 不插占位、不插「不可用」。空回执不写缓存：轮没结束、库没追上或旧主桥在位时不插行。
         * 富文本到达后重扫经本分支插行，再往后的拍次由上方 v86 keep 分支自维持。 */
        if (!statsOk && typeof zuSubDetHeaderNoOutput === "function" && zuSubDetHeaderNoOutput(owner, stats)) {
          if (richTextCache[richKey] && !stats.isCompact) {   // 审查收口：压缩 marker 晚渲染时缓存命中也不插（与请求侧同门），否则插出一拍即被上方 v230 撤下
            zuDetPlace(box, zuDetBuildLine(ownerToken, tid, richTextCache[richKey]));
            if (rec) rec.line = "rich";
          } else if (!richTextCache[richKey] && !stats.isCompact && zuRequestTurnText(owner, tid, { sessionId: owner.getSid() }) && rec) rec.line = "subwait";   // noSid 门只读 sessionId；未入队（尝试耗尽）不标等回执
          continue;
        }
        if (!statsOk && stats.isCompact && !richTextCache[richKey]) continue;   // v230：压缩轮零输出不插「不可用」行（宿主压缩提示已承载语义；rec.line 已在上面记 none）
        if (statsOk) zuRequestTurnText(owner, tid, stats);   // 先占位，向主进程要这轮的数据库富文本
        zuDetPlace(box, zuDetBuildLine(ownerToken, tid, richTextCache[richKey] || (statsOk ? zuFinalText(stats) : zuUnavailableText())));
        if (rec) rec.line = richTextCache[richKey] ? "rich" : (statsOk ? "ph" : "na");
      }
      zuFlushRichTextWants();   // v174：收集完毕统一发起（同 SID 只追最新未缓存轮）
      if (wantDiag) {
        scanDeterministicLines.diagAt = Date.now();
        FATAL.det = {
          time: new Date().toISOString(), boxes: boxes.length, rich: Object.keys(richTextCache).length,
          rt: { sent: richTextDiag.sent, ok: richTextDiag.ok, empty: richTextDiag.empty,
            miss: richTextDiag.miss, stale: richTextDiag.stale,
            spawn: richTextDiag.spawn, timeout: richTextDiag.timeout, pyerr: richTextDiag.pyerr,
            noKey: richTextDiag.noKey, noSid: richTextDiag.noSid,
            notCur: richTextDiag.notCur, noInst: richTextDiag.noInst },   // v343/v360 issue #321：回推失败与静默拒绝可观测（spawn/timeout/pyerr 需主进程同版；四类门控拒绝按轮键计一次，sent=0 而占位常驻时先看这里）
          bridge: instances.map(function (inst) { return inst.bridgeInfo ? inst.bridgeInfo() : null; }),
          nullOwner: scanDeterministicLines.nulls,   // v345 issue #327：带行 box 令牌取不到的累计拍数与原因、宽限命中数、撤行/换代数
          sub: zuSubDetDiag(),   // v458：子代理窗格观察器（窗格数/已绑定数/等重试数）
          turns: diagTurns.slice(0, 40),
        };
      }
    } catch (e) { FATAL.detErr = String((e && e.stack) || e); }
  }
  scanDeterministicLines.nulls = { owner: 0, sid: 0, scope: 0, grace: 0, removed: 0, swap: 0, since: new Date().toISOString() };   // 仅统计「带统计行的 box」令牌为空的拍数；grace=宽限放行拍数，removed=因空令牌撤行次数，swap=非空令牌换代撤旧次数；since=本代起算（热更新换代归零）
  function zuDiagStats(s) {
    return s ? { c: s.complete ? 1 : 0, live: s.observedLive ? 1 : 0, out: s.outputTokens, st: s.state,
      sa: s.startedAt, ea: s.endedAt, mm: s.modelMs, dm: s.durationMs,
      ic: s.isCompact ? 1 : undefined,   // v230：压缩轮标记（timelineMarker type=compact）
      ks: s.kinds ? s.kinds.join(",") : undefined,   // v230：轮内行 kind 集合（排"压缩轮为何不可用"类问题）
      tmr: s.tmr && s.tmr.length ? s.tmr : undefined } : null;   // v230：timelineMarker 内容（区分压缩/模型切换）
  }
  function cleanupDeterministic() {
    clearInterval(detTimer);
    if (typeof zuStreamDisposeAll === "function") { zuStreamDisposeAll(); zuDetTimerKind = ""; detTimer = 0; }   // F-01 规则 23：消息流观察器与在途节流定时器随代际断开
    zuSubDetDisposeAll();   // v458：观察器租约随代际全释放（行节点在窗格 DOM 内随窗格生死）
    zuResetRichText();
    try {
      document.querySelectorAll("[data-zusage-deterministic],[data-zusage-loading-status]").forEach(function (el) { el.remove(); });
    } catch (e) { }
  }
  /* ---------- 工具动词表（v76 引入，v78 起仅悬浮条合并 chip 使用）：zuBarSpeedView
   * 在工具执行期显示"正在读取 · 1.2s"同款状态词，数据源为桥接 tracker 的 runningTool
   * （本轮最后一个活动行=进行中的工具调用，宿主从 tool_input_start 起算"进行中"）。
   * v76 的消息流 loading 插槽插入（[data-zusage-loading-status]）已删，见 zuToolVerb 下方注。 */
  var ZU_TOOL_VERBS = {
    Read: ["读取中", "Reading"],
    Write: ["写入中", "Writing"], Edit: ["编辑中", "Editing"], ApplyPatch: ["编辑中", "Editing"],
    Bash: ["执行中", "Executing"],
    Grep: ["搜索中", "Searching"], Glob: ["搜索中", "Searching"],
    WebSearch: ["搜索中", "Searching"], web_search: ["搜索中", "Searching"],
    WebFetch: ["获取网页中", "Fetching page"],
    TodoWrite: ["更新待办中", "Updating todos"], TodoRead: ["读取待办中", "Reading todos"],
    Skill: ["运行技能中", "Running skill"],
    ReadSessionContext: ["读取上下文中", "Reading context"],
    Agent: ["子代理运行中", "Running agent"], Task: ["子代理运行中", "Running agent"],
    SendMessage: ["发送消息中", "Sending message"],
    TaskOutput: ["获取任务输出中", "Fetching task output"],
    TaskStop: ["停止任务中", "Stopping task"],
    CreateWorkflow: ["编写工作流中", "Writing workflow"],
  };
  function zuToolVerb(name) {
    if (name && ZU_TOOL_VERBS[name]) { var pair = ZU_TOOL_VERBS[name]; return L(pair[0], pair[1]); }
    if (name && name.indexOf("mcp__computer-use__") === 0) return L("正在操作电脑", "Operating computer");
    if (name && name.indexOf("mcp__") === 0)
      return L("正在调用 " + name.slice(5).replace(/__/g, " · "), "Calling " + name.slice(5).replace(/__/g, " · "));
    if (name && name.indexOf("js") === 0) return L("正在执行代码", "Executing code");
    return name ? L("执行中 " + name, "Executing " + name) : L("执行中", "Executing");
  }
  /* v158：Skill 工具从输入串提取技能显示名（宿主 inputText 是 JSON，name 字段为技能
   * 请求名）——状态词显示「技能名·执行中」；解析失败/超限返回空回退「运行技能中」。
   * 名字来自宿主数据，渲染前经 ttEsc（chip innerHTML 与 aria 双 sink）。 */
  function zuSkillBaseName(inputText) {
    if (!inputText) return "";
    var name = "";
    try { var parsed = JSON.parse(inputText); if (parsed && typeof parsed.name === "string") name = parsed.name; } catch (e) { }
    if (!name) { var m = /"name"\s*:\s*"([^"]{1,80})"/.exec(inputText); if (m) name = m[1]; }
    name = String(name).trim();
    if (!name || /[\x00-\x1f]/.test(name)) return "";
    return name;
  }
  function zuSkillName(inputText) {
    var name = zuSkillBaseName(inputText);
    if (!name) return "";
    if (name.length > 24) name = name.slice(0, 24) + "…";
    return name;
  }
  /* v78：消息流 loading 状态词（v76 的 [data-zusage-loading-status] 插槽插入）已删——
   * 悬浮条合并 chip 在工具执行期仍显示同款动词+耗时（zuBarSpeedView），消息流内不再插节点。
   * 清理选择器保留（根清理 + dispose）：热更/重载后把旧版本可能残留的 span 清干净。 */
  function sharedTick() {
    if (stale() || !zuDetFeatureEnabled()) return;
    zuSubDetPaneTick();   // v458：观察器生命周期巡检搭 500ms 便车（零新增定时器/查询）
    scanDeterministicLines();
  }
  if (zuDetFeatureEnabled()) {
    detTimer = setInterval(sharedTick, 500);   // v88：2s→0.5s，与速率行扫描/心跳同节奏
    sharedTick();
  } else {
    zuSubDetDisposeAll();
    try { document.querySelectorAll("[data-zusage-deterministic]").forEach(function (el) { el.remove(); }); } catch (e) { }
  }

  /* ===== F-01（specs/perf-lag-reduction.md 规则 22、23）：两个 500ms 全文档扫描改消息流观察 =====
   * zuScanModeSync() 三态：
   *   off      answer_rate_line 关闭：不建观察器、不保留周期扫描（原每拍一次的轻量全文档查询一并去掉）；
   *            同步调用（开关切换、主进程状态推送、引导）与四个有界补扫触发点仍可为插件提醒着色。
   *   fallback 找不到消息流容器的旧宿主、异形布局、无实例：500ms 周期扫描照旧（经 createVisibleInterval
   *            门控），行为与此前一致。
   *   observer 每个在册实例会话都找得到容器：撤下周期扫描，对容器挂 MutationObserver（childList 与 subtree）。
   * 观察项 {inst 或 pane, sid, root, tl, obs} 登记在 zuStreamWatches：实例项由 08 分片 zuStreamSyncInst 随会话
   * 绑定同步（首挂、切会话、容器换节点），子代理窗格项由 zuSubDetDiscover 定向发现（v458 窗格没有实例，
   * 旧链靠全文档扫描才撞见）。扫描入口 zuStreamRun：节流合并（ZU_STREAM_SCAN_MS）后只处理 addedNodes 派生的
   * box 与各容器末 ZU_STREAM_TAIL_TURNS 轮；det 段复用 scanDeterministicLines 的逐 box 逻辑（zuDetScope 给定
   * 限界集合），速率行与插件提醒走 01 分片 zuRateScanIn。容器元素新建或更换时整容器补扫一次（一次性，
   * 接替旧全文档扫描对存量速率行的绑定，以及切回会话时早于末 5 轮的已缓存统计行）。
   * 隐藏期（document.hidden）不排队不扫描，恢复可见由 150ms 槽（zuResumeStreamRescan）补扫末 5 轮。 */
  var ZU_STREAM_SCAN_MS = 250, ZU_STREAM_TAIL_TURNS = 5, ZU_STREAM_PEND_MAX = 600;
  var zuStreamReady = false;   // 03 分片模块级赋值完成前（01 引导行的同步调用）一律不介入
  var zuScanModeCur = "", zuScanGated = false, zuDetTimerKind = "";
  var zuStreamWatches = [], zuStreamPend = [], zuStreamTimer = 0, zuStreamDue = 0;
  var zuStreamSeen = typeof WeakSet === "function" ? new WeakSet() : null;   // 已处理节点防重
  var zuDetScope = null;   // scanDeterministicLines 的限界 box 集合；null=不限界
  function zuHiddenNow() {
    try { return typeof document !== "undefined" && document.hidden === true; } catch (e) { return false; }
  }
  function zuVisInterval(fn, ms) {
    return typeof createVisibleInterval === "function" ? createVisibleInterval(fn, ms) : setInterval(fn, ms);
  }
  function zuUnref(t) { try { if (t && typeof t.unref === "function") t.unref(); } catch (e) { } return t; }
  function zuStreamSeenHas(n) { if (!zuStreamSeen) return false; try { return zuStreamSeen.has(n); } catch (e) { return false; } }
  function zuStreamSeenAdd(n) { if (!zuStreamSeen) return; try { zuStreamSeen.add(n); } catch (e) { } }
  function zuStreamTimerClear() {
    if (zuStreamTimer) { clearTimeout(zuStreamTimer); zuStreamTimer = 0; }
    zuStreamDue = 0;
  }
  /* detTimer 的两种差事：scan=回退态 500ms 全文档扫描；patrol=观察态只巡子代理窗格注册表（注册表空即停）。
   * 回退态的巡检照旧搭 sharedTick 便车（零新增定时器）。 */
  function zuDetTimerSet(kind) {
    /* 停用（kind 为空）必须清掉在跑的 detTimer：有 createVisibleInterval 时引导期建的裸定时器不登记
     * kind（下方初始化为空串），按「同 kind 且在跑」早退会让它在关闭态泄漏一个 500ms 周期扫描。 */
    if (kind && zuDetTimerKind === kind && detTimer) return;
    if (detTimer) clearInterval(detTimer);
    detTimer = 0; zuDetTimerKind = "";
    if (!kind) return;
    detTimer = zuUnref(zuVisInterval(kind === "scan" ? sharedTick : zuSubDetPatrol, 500));
    zuDetTimerKind = kind;
  }
  function zuSubDetPatrolSync() {
    if (zuScanModeCur !== "observer") return;
    var any = false;
    for (var sid in zuSubDetPanes) { any = true; break; }
    zuDetTimerSet(any ? "patrol" : "");
  }
  function zuSubDetPatrol() {
    if (stale()) return;
    zuSubDetPaneTick();
    zuSubDetPatrolSync();
  }
  function zuScanFallbackStart() {
    var hasRate = typeof rateScanTimer !== "undefined";
    if (!zuScanGated) {   // 引导行按旧式建的周期扫描换成 zuVisInterval 版本（规则 21；无 createVisibleInterval 时等价重建）
      if (hasRate && rateScanTimer) clearInterval(rateScanTimer);
      if (hasRate) rateScanTimer = 0;
      zuScanGated = true;
    }
    if (hasRate && !rateScanTimer) rateScanTimer = zuVisInterval(scanRateLines, 500);
    zuDetTimerSet("scan");
  }
  function zuScanFallbackStop() {
    if (typeof rateScanTimer !== "undefined" && rateScanTimer) { clearInterval(rateScanTimer); rateScanTimer = 0; }
    zuDetTimerSet("");
  }
  function zuStreamWatchOf(owner) {
    for (var i = 0; i < zuStreamWatches.length; i++) if (zuStreamWatches[i].inst === owner || zuStreamWatches[i].pane === owner) return zuStreamWatches[i];
    return null;
  }
  function zuStreamLive(w) {   // 观察项仍有效：容器在文档里，且实例仍在册（窗格：未撤销）
    if (!w.tl || w.tl.isConnected === false) return false;
    if (w.pane) return !w.pane.dead;
    return !!w.inst && instances.indexOf(w.inst) >= 0;
  }
  function zuStreamUnobserve(w) { if (w.obs) { try { w.obs.disconnect(); } catch (e) { } w.obs = null; } }
  function zuStreamObserve(w) {
    if (w.obs || !zuStreamLive(w)) return;
    try {
      w.obs = new MutationObserver(function (muts) { zuStreamOnAdd(w, muts); });
      w.obs.observe(w.tl, { childList: true, subtree: true });
    } catch (e) { w.obs = null; FATAL.streamObsErr = String((e && e.stack) || e); }
  }
  function zuScanModeSync() {
    if (!zuStreamReady) return "";
    if (stale()) return zuScanModeCur;
    var prev = zuScanModeCur, mode = "fallback", i, w;
    if (!state.rateLine || (typeof zuDetFeatureEnabled === "function" && !zuDetFeatureEnabled())) mode = "off";
    else if (instances.length && typeof MutationObserver === "function") {
      mode = "observer";
      for (i = 0; i < instances.length; i++) {
        w = zuStreamWatchOf(instances[i]);
        if (!w || !w.tl) { mode = "fallback"; break; }
      }
    }
    if (mode === prev) return mode;
    zuScanModeCur = mode;
    FATAL.streamMode = mode;
    for (i = 0; i < zuStreamWatches.length; i++) zuStreamUnobserve(zuStreamWatches[i]);
    zuStreamPend = [];
    zuStreamTimerClear();
    if (mode === "observer") {
      zuScanFallbackStop();
      for (i = 0; i < zuStreamWatches.length; i++) zuStreamObserve(zuStreamWatches[i]);
      zuSubDetDiscover();
    } else {
      if (mode === "off" && prev && prev !== "off") {   // 开到关：撤下自插行并释放窗格租约（一次性，等同旧 off 分支）
        zuSubDetDisposeAll();
        try { document.querySelectorAll("[data-zusage-deterministic]").forEach(function (el) { el.remove(); }); } catch (e) { }
      }
      if (mode === "fallback") zuScanFallbackStart(); else zuScanFallbackStop();
    }
    zuSubDetPatrolSync();
    return mode;
  }
  /* 观察态的定向发现：一次属性前缀查询（真机实测约 0.04ms）。触发点：切到观察态、新轮完成、切回可见，以及
   * 协调器每一拍（05 分片 tick，600ms）——只读分栏没有输入框，协调器本身看不见它；页面可见且空闲时新开的
   * 窗格等不到前三个触发点，基线靠 500ms 全文档扫描 1s 内出统计行。不另起定时器，随协调器的可见性门控。
   * 只有新窗格或容器换节点才立即补扫一次；已发现窗格的重复发现不触发扫描（否则等于恢复周期扫描）。 */
  function zuSubDetDiscover() {
    if (zuScanModeCur !== "observer" || !state.rateLine || !TURN_STATS) return;
    var roots, fresh = false;
    try { roots = document.querySelectorAll('[data-session-id^="sess_subagent_"]'); } catch (e) { return; }
    for (var i = 0; i < roots.length; i++) {
      var r = roots[i];
      if (!r || r.isConnected === false) continue;
      var sid = String(r.getAttribute("data-session-id") || "");
      if (!/^sess_subagent_[A-Za-z0-9_-]{1,72}$/.test(sid)) continue;
      var pane = zuSubDetPanes[sid];
      if (!pane) { var scope = zuSubDetPaneScope(r); if (!scope) continue; pane = zuSubDetPanes[sid] = zuSubDetPaneCreate(sid, r, scope); }
      if (zuStreamAttachPane(pane, r)) fresh = true;
    }
    zuSubDetPatrolSync();
    if (fresh) zuStreamSchedule(true);
  }
  function zuStreamAttachPane(pane, root) {   // 窗格容器：有 timeline 取 timeline，没有就观察窗格根（只读小面板）；返回是否新建或换了容器
    var w = zuStreamWatchOf(pane), tl = null, fresh = false;
    try { tl = root.querySelector('[data-testid="v4-timeline"]'); } catch (e) { tl = null; }
    if (!tl || tl.isConnected === false || String(tl.getAttribute && tl.getAttribute("data-testid") || "") !== "v4-timeline") tl = root;
    if (!w) {
      w = { inst: null, pane: pane, sid: pane.getSid(), root: root, tl: tl, obs: null, rescan: false, full: false };
      zuStreamWatches.push(w);
      fresh = true;
    } else if (w.tl !== tl) {
      zuStreamUnobserve(w);
      w.tl = tl; w.root = root; w.full = true;
      fresh = true;
    }
    /* rescan 只在新建 / 换容器时置位：协调器每拍都会重新发现已知窗格，无条件置位等于每 600ms 重新上膛一次，
     * 别的容器的新增节点一触发扫描，就会顺带重扫所有空闲窗格的末 5 轮（周期扫描换了个样子回来） */
    if (fresh) w.rescan = true;
    if (zuScanModeCur === "observer") zuStreamObserve(w);
    return fresh;
  }
  /* 实例项入口（08 分片 zuStreamSyncInst）：会话、会话根或容器任一变化即重绑；容器换节点记一次整容器补扫。 */
  function zuStreamAttach(inst, sid, root, tl) {
    if (stale() || !inst) return;
    var w = zuStreamWatchOf(inst);
    if (!w) {
      w = { inst: inst, pane: null, sid: null, root: null, tl: null, obs: null, rescan: false, full: false };
      zuStreamWatches.push(w);
    }
    if (w.sid === sid && w.root === root && w.tl === tl) return;
    if (w.tl !== tl) zuStreamUnobserve(w);
    /* 容器换节点或切会话（同容器换内容）记一次整容器补扫：切会话时宿主一次性挂出全部轮，addedNodes
     * 队列有上限（ZU_STREAM_PEND_MAX），早于末 5 轮的已缓存统计行与存量速率行靠这一次补齐。 */
    if (tl && (w.tl !== tl || w.sid !== sid)) w.full = !!(tl.isConnected !== false);
    w.sid = sid; w.root = root; w.tl = tl;
    w.rescan = true;
    zuScanModeSync();
    if (zuScanModeCur === "observer") zuStreamObserve(w);
    zuStreamSchedule(true);
  }
  function zuStreamSyncAll() {   // refreshWants（协调器对账后）与补扫入口：清掉已销毁实例、已撤销窗格的观察项
    if (stale() || !zuStreamReady) return;
    var changed = false;
    for (var i = zuStreamWatches.length - 1; i >= 0; i--) {
      var w = zuStreamWatches[i];
      var alive = w.pane ? (!w.pane.dead && w.root.isConnected !== false) : instances.indexOf(w.inst) >= 0;
      if (alive) continue;
      zuStreamUnobserve(w);
      zuStreamWatches.splice(i, 1);
      changed = true;
    }
    if (changed) zuScanModeSync();
  }
  function zuStreamSchedule(urgent) {   // urgent=有界补扫触发点（下一宏任务）；否则观察器节流窗 ZU_STREAM_SCAN_MS
    if (stale() || zuScanModeCur === "fallback") return;
    if (zuStreamTimer) { if (!urgent || !zuStreamDue) return; zuStreamTimerClear(); }
    if (zuHiddenNow()) { zuStreamHiddenDrop(); return; }
    zuStreamDue = urgent ? 0 : ZU_STREAM_SCAN_MS;
    zuStreamTimer = zuUnref(setTimeout(zuStreamRun, zuStreamDue));
  }
  function zuStreamHiddenDrop() {   // 隐藏期丢掉在途节流与队列，各容器记一次末 5 轮补扫（恢复后的 150ms 槽兑现）
    zuStreamTimerClear();
    zuStreamPend = [];
    for (var i = 0; i < zuStreamWatches.length; i++) zuStreamWatches[i].rescan = true;
  }
  function zuStreamOnAdd(w, muts) {   // 只处理 addedNodes；已处理节点经 WeakSet 防重
    if (stale() || zuScanModeCur !== "observer") return;
    if (zuHiddenNow()) { zuStreamHiddenDrop(); return; }
    var queued = false;   // only arm the throttle window when this batch actually queued something
    for (var i = 0; i < muts.length; i++) {
      var add = muts[i] && muts[i].addedNodes;
      for (var j = 0; add && j < add.length; j++) {
        var n = add[j];
        if (!n || (typeof n.nodeType === "number" && n.nodeType !== 1)) continue;   // 只看元素节点
        if (zuStreamSeenHas(n)) continue;
        zuStreamSeenAdd(n);
        if (n.hasAttribute && n.hasAttribute("data-zusage-deterministic")) continue;   // 自己插的统计行不触发
        zuStreamPend.push({ n: n, w: w });
        queued = true;
      }
    }
    if (zuStreamPend.length > ZU_STREAM_PEND_MAX) {   // 爆发上限：丢旧的，相关容器记一次末 5 轮补扫
      var keep = zuStreamPend.slice(-ZU_STREAM_PEND_MAX);
      for (i = 0; i < zuStreamPend.length - ZU_STREAM_PEND_MAX; i++) zuStreamPend[i].w.rescan = true;
      zuStreamPend = keep;
    }
    if (queued) zuStreamSchedule(false);
  }
  function zuDetIsSec(el) { return !!el && el.tagName === "SECTION" && !!el.hasAttribute && el.hasAttribute("data-turn-id"); }
  function zuDetIsUnit(el) { return !!el && !!el.hasAttribute && el.hasAttribute("data-v4-turn-unit") && el.hasAttribute("data-turn-id"); }
  function zuDetPushBox(el, boxes, seen) {   // 与 scanDeterministicLines 全文档分支同款去重（owner 加 tid）
    var t = el.getAttribute && el.getAttribute("data-turn-id");
    var key = t && detSeenKey(el, t);
    if (t && (!key || !seen[key])) { if (key) seen[key] = 1; boxes.push(el); }
  }
  function zuDetCollectAll(w, boxes, seen) {   // 整容器（容器新建或更换时一次）
    var list = w.tl.querySelectorAll("section[data-turn-id]"), i;
    for (i = 0; i < list.length; i++) zuDetPushBox(list[i], boxes, seen);
    list = w.tl.querySelectorAll("[data-v4-turn-unit][data-turn-id]");
    for (i = 0; i < list.length; i++) zuDetPushBox(list[i], boxes, seen);
  }
  function zuDetCollectTail(w, boxes, seen, roots) {   // 末 ZU_STREAM_TAIL_TURNS 轮（按容器内轮号出现顺序）；roots 收每轮最外层单元供速率行与插件提醒限界
    var list = w.tl.querySelectorAll("[data-turn-id]"), tids = [], first = Object.create(null), keep = Object.create(null), i, el, t;
    for (i = 0; i < list.length; i++) {
      el = list[i]; t = el.getAttribute && el.getAttribute("data-turn-id");
      if (!t) continue;
      if (!(t in first)) { tids.push(t); first[t] = el; }
    }
    for (i = Math.max(0, tids.length - ZU_STREAM_TAIL_TURNS); i < tids.length; i++) keep[tids[i]] = 1;
    list = w.tl.querySelectorAll("section[data-turn-id]");
    for (i = 0; i < list.length; i++) if (keep[list[i].getAttribute("data-turn-id")]) zuDetPushBox(list[i], boxes, seen);
    list = w.tl.querySelectorAll("[data-v4-turn-unit][data-turn-id]");
    for (i = 0; i < list.length; i++) if (keep[list[i].getAttribute("data-turn-id")]) zuDetPushBox(list[i], boxes, seen);
    if (roots) for (i = 0; i < tids.length; i++) if (keep[tids[i]]) roots.push(first[tids[i]]);
  }
  function zuDetCollectNode(n, w, boxes, seen) {   // 新增节点自身、祖先与后代里的 turn 容器（section 先于外层单元，同全文档分支）
    var secs = [], units = [], p, i, list;
    for (p = n; p && p !== w.tl; p = p.parentElement) {
      if (zuDetIsSec(p)) secs.push(p);
      else if (zuDetIsUnit(p)) units.push(p);
    }
    if (n.querySelectorAll) {
      list = n.querySelectorAll("section[data-turn-id]");
      for (i = 0; i < list.length; i++) if (secs.indexOf(list[i]) < 0) secs.push(list[i]);
      list = n.querySelectorAll("[data-v4-turn-unit][data-turn-id]");
      for (i = 0; i < list.length; i++) if (units.indexOf(list[i]) < 0) units.push(list[i]);
    }
    for (i = 0; i < secs.length; i++) zuDetPushBox(secs[i], boxes, seen);
    for (i = 0; i < units.length; i++) zuDetPushBox(units[i], boxes, seen);
  }
  function zuDetScopedBoxes() {   // scanDeterministicLines 的限界集合：调度器给定，或各容器末 5 轮；非观察态一律 null（全文档）
    if (zuScanModeCur !== "observer") return null;
    if (zuDetScope) return zuDetScope;
    var boxes = [], seen = {};
    for (var i = 0; i < zuStreamWatches.length; i++) {
      var w = zuStreamWatches[i];
      if (zuStreamLive(w)) zuDetCollectTail(w, boxes, seen, null);
    }
    return boxes;
  }
  /* 富文本到位的那一轮并入限界集合再扫（02 分片 __zusageDeliverTurnText）：观察态只扫各容器末 5 轮，到位的轮
   * 若更早，不并入就停在桥接占位文本——而 zuFlushRichTextWants 每个 SID 只追最新一条未缓存轮，之后不会再有
   * 针对它的请求来触发扫描。非观察态、或该轮的容器已不在时返回 false，由调用方走原全文档扫描。 */
  function zuScanDetTurn(owner, tid) {
    if (zuScanModeCur !== "observer" || !tid || !owner || zuDetScope) return false;
    var root = null;
    try { root = typeof owner.detRoot === "function" ? owner.detRoot() : null; } catch (e) { root = null; }
    if (!root || root.isConnected === false || typeof root.querySelectorAll !== "function") return false;
    var boxes = [], seen = {}, list, i, el;
    list = root.querySelectorAll("section[data-turn-id]");   // section 先于外层单元：同一轮以更具体的 section 为容器
    for (i = 0; i < list.length; i++) if (list[i].getAttribute("data-turn-id") === tid) zuDetPushBox(list[i], boxes, seen);
    list = root.querySelectorAll("[data-v4-turn-unit][data-turn-id]");
    for (i = 0; i < list.length; i++) if (list[i].getAttribute("data-turn-id") === tid) zuDetPushBox(list[i], boxes, seen);
    if (!boxes.length) return false;
    zuDetScope = boxes;
    try { scanDeterministicLines(); } finally { zuDetScope = null; }
    return true;
  }
  function zuStreamRescanAll() {   // 有界补扫触发点：切回可见（150ms 槽）、新轮完成（快照帧换 last）
    if (stale() || !zuStreamReady) return;
    var mode = zuScanModeSync(), any = false;
    for (var i = 0; i < zuStreamWatches.length; i++) {
      var w = zuStreamWatches[i];
      if (zuStreamLive(w)) { w.rescan = true; any = true; }
    }
    if (mode === "observer") zuSubDetDiscover();
    if (mode === "fallback" || any) { if (any) zuStreamSchedule(true); return; }
    if (typeof scanRateLines === "function") scanRateLines();   // 关闭态且无容器：一次性全文档（只为插件提醒着色与浮层健康检查）
  }
  function zuStreamRun() {
    zuStreamTimer = 0; zuStreamDue = 0;
    if (stale()) return;
    if (zuHiddenNow()) { zuStreamHiddenDrop(); return; }
    var mode = zuScanModeSync();
    if (mode === "fallback") { zuStreamPend = []; return; }
    FATAL.streamScans = (FATAL.streamScans | 0) + 1;
    var pend = zuStreamPend; zuStreamPend = [];
    var boxes = [], seen = {}, roots = [], fulls = [], i, w;
    for (i = 0; i < zuStreamWatches.length; i++) {
      w = zuStreamWatches[i];
      if (!zuStreamLive(w)) continue;
      if (w.full) { w.full = false; w.rescan = false; fulls.push(w.tl); zuDetCollectAll(w, boxes, seen); }
      else if (w.rescan) { w.rescan = false; zuDetCollectTail(w, boxes, seen, roots); }
    }
    for (i = 0; i < pend.length; i++) {
      w = pend[i].w;
      var n = pend[i].n;
      if (!zuStreamLive(w) || n.isConnected === false) continue;
      zuDetCollectNode(n, w, boxes, seen);
      roots.push(n);
    }
    if (typeof zuRateScanIn === "function") {
      if ((fulls.length || roots.length) && state.rateLine && typeof zuRatePrune === "function") zuRatePrune();   // 失效绑定每次扫描只剪一次（原先在 01 分片 zuRateScanIn 内逐 root 执行）
      for (i = 0; i < fulls.length; i++) zuRateScanIn(fulls[i]);
      for (i = 0; i < roots.length; i++) zuRateScanIn(roots[i]);
    }
    if (boxes.length && state.rateLine && TURN_STATS) {
      zuDetScope = boxes;
      try { scanDeterministicLines(); } finally { zuDetScope = null; }   // 扫描抛错也释放限界集合：留着的会让之后的默认有界扫描只认这批旧节点
    }
  }
  function zuResumeBridgeTick() {   // 规则 22 的 50ms 槽：各实例桥心跳立即一拍并回快档（遍历在册实例的入口钩子，多实例共享单槽）
    if (stale()) return;
    for (var i = 0; i < instances.length; i++) {
      var inst = instances[i];
      if (inst && typeof inst.__zuBridgeWake === "function") {
        try { inst.__zuBridgeWake(); } catch (e) { FATAL.bridgeWakeErr = String((e && e.stack) || e); }
      }
    }
  }
  function zuBridgeTouchAll() {   // tooltip 打开（01 分片 zuTipHealthArm）：各实例心跳回到快档（不立即执行拍）
    if (stale()) return;
    for (var i = 0; i < instances.length; i++) {
      var inst = instances[i];
      if (inst && typeof inst.__zuBridgeTouch === "function") {
        try { inst.__zuBridgeTouch(); } catch (e) { FATAL.bridgeWakeErr = String((e && e.stack) || e); }
      }
    }
  }
  /* 隐藏期不重武装的浮层 detach 健康检查链（01 分片 zuTipHealthTick，规则 21）在这里接回：不依赖容器里是否有轮
   * （空容器的补扫没有 root，走不到 zuRateScanIn 的 zuTipHealthArm）也不依赖扫描形态；zuTipHealthArm 自带
   * 「无浮层打开即 no-op」，没有 tooltip 时零开销。 */
  function zuResumeStreamRescan() { if (typeof zuTipHealthArm === "function") zuTipHealthArm(); zuStreamRescanAll(); }   // 规则 22 的 150ms 槽：有界补扫
  function zuStreamDisposeAll() {
    for (var i = 0; i < zuStreamWatches.length; i++) zuStreamUnobserve(zuStreamWatches[i]);
    zuStreamWatches = [];
    zuStreamTimerClear();
    zuStreamPend = [];
  }
  if (typeof onVisibilityResume === "function") {   // 00 分片模块级单槽（跨分片契约）；缺位（切片沙箱）为 no-op
    onVisibilityResume(zuResumeBridgeTick, 50);
    onVisibilityResume(zuResumeStreamRescan, 150);
  }
  /* 无门控工具（切片沙箱、未合流）时引导行建的周期扫描即最终形态，零重建；合流后由 zuScanModeSync 换成门控版本。 */
  zuScanGated = typeof createVisibleInterval !== "function";
  zuDetTimerKind = zuScanGated ? "scan" : "";
  zuStreamReady = true;
  zuScanModeSync();

  var mpModalDispose = null;   // v128 模型拉取弹窗清理回调（openMpModal 注册，disposeOverlay 调用）
  var mpModalThemeSync = null;   // v132 弹窗浅色主题同步回调（openMpShell 注册，applyTheme 调用）
  function disposeOverlay() {
    if (disposed) return;
    disposed = true;
    if (state.enhancePending) clearTimeout(state.enhancePending.timer);
    state.enhancePending = null;
    pluginRequestCallbacks = {};
    clearTimeout(bootTimer);
    clearInterval(coordinatorTimer);
    if (typeof instHbTimer !== "undefined") clearInterval(instHbTimer);   // v750：世界存活心跳续期拍随代际清理（00 分片变量；03 分片单独切片求值时缺席则跳过）
    try { if (typeof instHbKey !== "undefined" && instHbKey) localStorage.removeItem(instHbKey); } catch (eHbX) { }   // v750：自键同删——正常 dispose 的代不留活计数
    instances.forEach(function (inst) { inst.dispose(); });
    instances = [];
    if (typeof zuAhDispose === "function") zuAhDispose();
    quotaSelectionsSig = "";
    pluginRequest("quota-providers", { panes: {} });
    zuChipHoverDisarm();   // v440：chip 悬停门槛在途排程随代际销毁（fire 的 isConnected 守卫是第二道）
    if (typeof zuVisibilityCleanup === "function") zuVisibilityCleanup();   // F-01 规则 21：切回可见补拍登记表、未触发定时器与 visibilitychange 监听随代际清理（00 分片契约）
    cleanupRateTip();
    cleanupGitTip();
    if (typeof cleanupSysTip === "function") cleanupSysTip();   // v356：系统状态 chip 浮层同链清理
    if (typeof zuSettingsCoord === "object" && zuSettingsCoord && typeof zuSettingsCoord.disposeAll === "function") zuSettingsCoord.disposeAll();   // v566：设置中心单例遮罩与键盘/尺寸监听随代际释放
    closeEnhanceHistoryFull();   // v350：摘除查看全部历史面板的 document keydown / window resize 监听与 debounce（幂等）
    document.removeEventListener("mouseover", subTipDocOver, true);   // v176：委托悬停随 dispose 摘除
    document.removeEventListener("mouseout", subTipDocOut, true);
    hideSubTip();
    try { if (subTip.parentElement) subTip.remove(); } catch (e) { }
    if (mpModalDispose) mpModalDispose();
    cleanupDeterministic();
    if (typeof zuRotatorDisposeAll === "function") zuRotatorDisposeAll();
    if (typeof zuUdDisposeAll === "function") zuUdDisposeAll();   // v535：统计详情弹框随代际释放（document keydown、pane 观察、去抖与兜底定时器、DOM）
    if (typeof zuOpfDispose === "function") zuOpfDispose();   // v486：项目菜单「打开文件夹」观察器随代际摘除
    if (typeof zuMktNavDispose === "function") zuMktNavDispose();   // 左栏「市场行情」入口：观察器、对账拍与本代节点随代际摘除
    if (typeof zuSessionAssetsDispose === "function") zuSessionAssetsDispose();   // 会话资源中心入口：捕获记录、在途回执、监听与观察器随代际释放（specs/session-assets-invoke.md §3）
    if (typeof zuPicoDispose === "function") zuPicoDispose();   // issue 549：项目图标观察器/入口/picker 随代际摘除（注释不写 #N——UI 棘轮把 #xyz 计为色字面量）
    if (typeof zuTbrDispose === "function") zuTbrDispose();   // v512：任务侧栏「后台运行中」标识的周期拍、标识节点与样式表随代际清理
    if (typeof zuProjRunDispose === "function") zuProjRunDispose();   // v578：项目行「运行中」转圈的对账拍、标识节点与样式表随代际清理
    if (typeof zuArchDispose === "function") zuArchDispose();   // v563：侧栏「归档管理」快捷按钮的对账拍与按钮节点随代际摘除
    if (typeof zuCaretDispose === "function") zuCaretDispose();   // 平滑打字光标：事件监听、定时器、光标节点与样式表随代际清理
    if (typeof zuSuggestDispose === "function") zuSuggestDispose();   // 建议下一条提示词：取消在途、事件监听与幽灵覆层随代际清理
    if (typeof zuMascotDispose === "function") zuMascotDispose();   // 像素伙伴：定时节拍、舞台 DOM、事件监听与样式表随代际清理
    if (typeof zuPetLibClose === "function") zuPetLibClose(true);   // 宠物库弹框随代际关闭
    /* Pet 3.0（smart-pet-env-chat.md（git 历史） / smart-pet-center-ui.md）：右键菜单、聊天浮窗、天气设置面板、伙伴中心
     * 随代际清理（DOM、cfg 订阅、观察器、样式表）；分片缺席（旧构建）时跳过 */
    if (typeof zuPetMenu !== "undefined" && zuPetMenu && typeof zuPetMenu.close === "function") { try { zuPetMenu.close(); } catch (eP3a) { } }
    if (typeof zuPetChat !== "undefined" && zuPetChat && typeof zuPetChat.dispose === "function") { try { zuPetChat.dispose(); } catch (eP3b) { } }
    if (typeof zuPetEnv !== "undefined" && zuPetEnv && typeof zuPetEnv.dispose === "function") { try { zuPetEnv.dispose(); } catch (eP3c) { } }
    if (typeof zuPetCenter !== "undefined" && zuPetCenter && typeof zuPetCenter.dispose === "function") { try { zuPetCenter.dispose(); } catch (eP3d) { } }
    if (typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.dispose === "function") zuPetClient.dispose();   // 宠物库客户端：取消在途请求与分块定时器
    if (typeof zuThemeStop === "function") { try { zuThemeStop(); } catch (eThemeStop) { } }
    if (typeof zuThemeEnvDispose === "function") { try { zuThemeEnvDispose(); } catch (eThemeEnv) { } }
    if (typeof window !== "undefined" && window.__zusagePetLib && window.__zusagePetLib._zuGen === MY_GEN) {
      delete window.__zusagePetLib;   // 仅删本代入口：旧代 dispose 晚于新代 boot 时绝不误删新代
    }
    /* 3.0：只摘本代挂的状态迁移入口（新代会挂自己的；别代的不动）。与上面同一层、不看「链顶是否是自己」：
     * 资源中心环与观测环包住本函数时（默认路径）下方那个整块都会被跳过，放进去等于生产中从不执行。 */
    if (typeof window !== "undefined" && window) {
      if (window.__zusageExportState && window.__zusageExportState._zuGen === MY_GEN) delete window.__zusageExportState;
      if (window.__zusageUiBusy && window.__zusageUiBusy._zuGen === MY_GEN) delete window.__zusageUiBusy;
      if (window.__zusageBootedAt && window.__zusageBootedAt._zuGen === MY_GEN) delete window.__zusageBootedAt;
      if (window.__zusageLocalUpdate && window.__zusageLocalUpdate._zuGen === MY_GEN) delete window.__zusageLocalUpdate;
    }
    if (typeof zuUiStateDispose === "function") { try { zuUiStateDispose(); } catch (eUiState) { } }   // 3.0：本代的输入法组合监听随代际摘除
    /* 3.0：两份「每 document 一份」的样式表随代际摘除——Token 样式表与「隐藏原生胶囊」规则（节点上记着代际，只摘本代的）。
       此前卸载后它们留在文档里：后者是一条没人管的 display:none，插件停用／卸载后宿主原生胶囊会一直被藏着 */
    try {
      var zuOwnedStyles = document.querySelectorAll("style.zu-native-caps-hide, style.zu-ui-style"), zuOs;
      for (zuOs = 0; zuOs < zuOwnedStyles.length; zuOs++) {
        if (zuOwnedStyles[zuOs].getAttribute("data-zusage-caps-gen") === String(MY_GEN)
            || zuOwnedStyles[zuOs].getAttribute("data-zusage-ui-gen") === String(MY_GEN)) zuOwnedStyles[zuOs].remove();
      }
    } catch (e) { }
    window.__zusageWantSids = [];
    window.__zusageWantSid = "";
    window.__zusageGitPaths = [];   // v96：主进程下轮 tick 读到空集即停查
    delete window.__zusageSpdMonRect;   // v297 动态字号量测缓存随代际清理，防旧格尺寸误读新布局（review 修复）
    if (window.__zusageDispose === disposeOverlay) {
      delete window.__zusageDispose;
      delete window.__zusageUpdate;
      delete window.__zusagePluginUpdate;
      delete window.__zusagePluginResult;
      delete window.__zusageGitState;
      delete window.__zusageDeliverTurnText;   // 旧代闭包经 stale() 自卫，但清理应完整（O8）
      delete window.__zusageSidWs;
      delete window.__zusagePaneScopes;
      window.__zusageOverlay = false;
    }
  }
  window.__zusageDispose = disposeOverlay;
  bootTimer = setTimeout(function () {
    if (stale()) return;
    try { coordinator(); } catch (e) {
      FATAL.fatal = String((e && e.stack) || e);
      var b = document.getElementById("zusage-bar");
      if (b) b.style.cssText = "position:fixed;right:16px;bottom:16px;font:12px monospace;color:#ff7a59;" +
        "background:#1a0f0d;border:1px solid #ff7a59;border-radius:6px;padding:4px 10px;z-index:2147483647";
    }
  }, 0);










