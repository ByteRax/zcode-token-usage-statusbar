  /* ---------- v521 增强会话上下文采集（prompt-enhance.md（git 历史）「会话上下文」） ----------
   * ✦ 增强点击时的同步一次有界读取：经渲染桥 v3 的只读会话 store（__zusageGetExistingConversationStore，
   * 桥零改动）取本 pane 会话的 snapshot.rows.window，交给 zuEcBuild（05-enhance-context-core.js，
   * 同一 IIFE 内的函数声明，点击时已在位）做轮次归一与预算。归属证明链按合同 §3 固定顺序判定，
   * 任一环不满足即返回 unavailable、messages 恒空、零 store 读取：
   *   scope（readPaneScope 的对象）→ draft 直接 empty → 远端会话 / 子代理窗格不支持 → 桥在位 →
   *   __zusageConversationDiagnostics() 按「topic = conversation/<sid> 且 registry key 与本 pane
   *   身份精确相等」唯一匹配（同 sid 跨本地/远端、多 workspace 并存时不猜归属：0 个与 ≥2 个同归
   *   owner_ambiguous）→ getExistingConversationStore（只读包装，入参不合法会 throw）→
   *   至多一次 getState()（每次 = 整窗深拷贝 + freeze，禁循环读、禁在通知回调叠加读取）→
   *   finally 幂等 off()（不保留订阅）。
   * 只读 snapshot 行原文；绝不触碰 state.editPresentation（编辑重发过渡显示行，非权威快照）、
   * handleSnapshot 统计缓存、__zusageAcquireConversationStore（子代理 acquire）与 DOM。
   * proof 只含数字/布尔/epoch 字符串：(logEpoch, seq) 是点击时快照的本地新鲜度凭证，可随请求
   * owner 记账；所有桥调用都在 try/catch 内，异常一律转固定 reason 码，异常文本绝不进返回值。 */
  function zuEcBridgePresent() {
    try {
      return typeof window.__zusageGetExistingConversationStore === "function" &&
        typeof window.__zusageConversationDiagnostics === "function";
    } catch (e) { return false; }
  }
  /* 失败/空结果统一形状：与 zuEcBuild 返回同形（messages 恒空、scannedRows 0），冻结；
   * readCount 是已发生的 getState() 次数（含抛错的那次），早期退出恒 0。 */
  function zuEcCollectFail(state, reason, opts, readCount) {
    return Object.freeze({
      state: state,
      requestedTurns: opts && typeof opts.requestedTurns === "number" ? opts.requestedTurns : 0,
      actualTurns: 0,
      messages: [],
      turnKeys: [],
      truncated: false,
      reason: reason,
      contextChars: 0,
      contextBytes: 0,
      scannedRows: 0,
      proof: Object.freeze({ seq: 0, logEpoch: "", rowCount: 0, hasOlderRows: false, readCount: readCount || 0 })
    });
  }
  function zuEcCollect(scope, sid, opts) {
    if (!scope) return zuEcCollectFail("unavailable", "scope_unknown", opts, 0);
    if (sid === "draft") return zuEcCollectFail("empty", "draft_session", opts, 0);
    if (scope.remoteSessionId !== "") return zuEcCollectFail("unavailable", "remote_unsupported", opts, 0);
    if (typeof sid === "string" && sid.indexOf("sess_subagent_") === 0) {
      return zuEcCollectFail("unavailable", "subagent_unsupported", opts, 0);
    }
    if (!zuEcBridgePresent()) return zuEcCollectFail("unavailable", "bridge_missing", opts, 0);
    /* registry key = `<remoteSessionId ?? "__base__"> <workspaceIdentity?.trim() || workspacePath>`
     * （renderer_bridge.py 同款）；本地会话恒 __base__ 前缀，远端已在上面拦下。 */
    var identity = typeof scope.identity === "string" ? scope.identity.trim() : "";
    var expectedKey = "__base__ " + (identity || scope.workspacePath);
    var matches = 0;
    try {
      var diag = window.__zusageConversationDiagnostics();
      var sessions = diag && Array.isArray(diag.sessions) ? diag.sessions : [];
      var topic = "conversation/" + sid;
      for (var i = 0; i < sessions.length; i++) {
        if (sessions[i] && sessions[i].topic === topic && sessions[i].key === expectedKey) matches++;
      }
    } catch (e) {
      return zuEcCollectFail("unavailable", "store_missing", opts, 0);
    }
    if (matches !== 1) return zuEcCollectFail("unavailable", "owner_ambiguous", opts, 0);
    var store = null;
    try {
      var req = { sessionId: sid, workspacePath: scope.workspacePath };
      if (scope.identity) req.workspaceIdentity = scope.identity;
      store = window.__zusageGetExistingConversationStore(req);
    } catch (e) {
      return zuEcCollectFail("unavailable", "store_missing", opts, 0);
    }
    if (!store) return zuEcCollectFail("unavailable", "store_missing", opts, 0);
    var readCount = 0;
    try {
      readCount = 1;
      var st = store.getState();
      var snap = st && st.snapshot;
      if (!st || !snap || snap.sessionId !== sid) {
        return zuEcCollectFail("unavailable", "session_mismatch", opts, readCount);
      }
      var rows = snap.rows;
      var win = rows && Array.isArray(rows.window) ? rows.window : [];
      /* 窗口顶不是全序首行 ⇒ 桥外还有更早行（rowsRange 通道不暴露给插件）→ zuEcBuild 里据此判 partial */
      var hasOlder = !!(rows && rows.firstRowId && win.length && win[0].rowId !== rows.firstRowId);
      /* zuEcBuild 要求 opts.sid（会话身份复验，缺即 bad_snapshot）：sid 是本函数入参，在这里注入——
       * 调用方只给预算参数，不自报身份（A09 整链审查 B-01：此前原样透传导致真实链恒 unavailable） */
      var buildOpts = {}, k;
      for (k in opts) if (Object.prototype.hasOwnProperty.call(opts, k)) buildOpts[k] = opts[k];
      buildOpts.sid = sid;
      var built = zuEcBuild(snap, buildOpts);
      var out = {};
      for (k in built) {
        if (Object.prototype.hasOwnProperty.call(built, k)) out[k] = built[k];
      }
      out.proof = Object.freeze({
        seq: typeof snap.seq === "number" ? snap.seq : 0,
        logEpoch: typeof snap.logEpoch === "string" ? snap.logEpoch : "",
        rowCount: win.length,
        hasOlderRows: hasOlder,
        readCount: readCount
      });
      return Object.freeze(out);
    } catch (e) {
      return zuEcCollectFail("unavailable", "read_failed", opts, readCount);
    } finally {
      try { if (store && typeof store.off === "function") store.off(); } catch (e) { }
    }
  }
