    /* ---------- 工具调用封装（界面分册 §9）----------
       页面只经这里调视图工具。回包统一成 {ok: true, data} 或 {ok: false, code, reason}：
       异常、畸形应答、宿主的 isError 一律归一成 unavailable；超时归 timeout；过期（代际或 epoch 变了）归 cancelled。
       在途的调用无法中止（宿主没有中止接口），「取消」= 丢弃回包。这里只计数、不记内容。 */
    var SA_TOOL_LIMITS = { assets_list: 1, assets_snapshot: 1, assets_sessions: 1, assets_detail: 1, assets_references: 1, assets_thumbnail: 3, assets_preview: 1, assets_refresh: 1 };
    /* 动作工具不做这里的上限（页面对同一资源一次只放一个动作，超出由扩展进程回 busy）；
       action_status 不带代际（入参只有 actionRef），回包的 generation 也不查——换绑时页面已把待定动作清零 */
    var SA_GEN_TOOLS = { assets_list: 1, assets_sessions: 1, assets_detail: 1, assets_references: 1, assets_thumbnail: 1, assets_preview: 1, assets_refresh: 1,
      assets_open: 1, assets_reveal: 1, assets_export: 1, assets_copy_path: 1, assets_open_session: 1 };
    var SA_ERROR_CODES = { scope_unbound: 1, scope_mismatch: 1, stale_generation: 1, denied: 1, remote_unsupported: 1, schema_unsupported: 1,
      artifact_missing: 1, local_missing: 1, changed: 1, unsupported_mime: 1, too_large: 1, busy: 1, timeout: 1, cancelled: 1, unavailable: 1,
      navigation_unsupported: 1, ambiguous_instance: 1, binding_unverified: 1, multi_window: 1, expired: 1,
      zero_patch: 1, bridge_probing: 1, bridge_unavailable: 1, actions_unsupported: 1, no_target: 1, no_original_file: 1, executable_file: 1 };
    var saApi = {
      STATE_URI: "ui://zusage/session-assets/state",
      TIMEOUT_MS: 15000,
      epoch: 0,
      live: {},
      stats: { calls: 0, timeouts: 0 },
      /* 让全部在途回包作废（换绑、重置、关闭时调） */
      bump: function () { saApi.epoch += 1; },
      inflight: function (name) { return (saApi.live[name] || []).length; },
      /* 关闭页面：全部在途调用立即按取消结算、计时器清空（宿主没有中止接口，回包到达后自然丢弃） */
      abort: function () {
        saApi.bump();
        Object.keys(saApi.live).forEach(function (name) {
          saApi.live[name].slice().forEach(function (entry) { saApi.settle(entry, { ok: false, code: "cancelled" }); });
        });
      },
      /* 把宿主的调用结果拆成工具层给的对象；拿不到回 null */
      unwrap: function (res) {
        if (!res) return null;
        if (typeof res === "string") {
          try { return JSON.parse(res); } catch (e) { return null; }
        }
        if (typeof res !== "object") return null;
        if (res.isError === true) return null;
        if (res.structuredContent && typeof res.structuredContent === "object") return res.structuredContent;
        if (Array.isArray(res.content)) {
          var text = "";
          res.content.forEach(function (part) { if (part && typeof part.text === "string") text += part.text; });
          if (!text) return null;
          try { return JSON.parse(text); } catch (e) { return null; }
        }
        return res;
      },
      normalize: function (name, res, epoch) {
        if (epoch !== saApi.epoch) return { ok: false, code: "cancelled" };
        var data = saApi.unwrap(res);
        if (!data || typeof data !== "object") return { ok: false, code: "unavailable" };
        if (data.error && typeof data.error === "object") {
          var code = SA_ERROR_CODES[data.error.code] ? data.error.code : "unavailable";
          /* error 原样透传：调用方要能分辨「工具给了失败裁决」（有 error）与「调用本身超时 / 异常」
             （没有 error，动作分册 §9 的状态查询补偿只认后者） */
          return { ok: false, code: code, reason: typeof data.error.reason === "string" ? data.error.reason : undefined, error: data.error };
        }
        if (SA_GEN_TOOLS[name] && typeof data.generation === "number" && saStore.state
          && data.generation !== saStore.state.generation) {
          return { ok: false, code: "stale_generation" };
        }
        return { ok: true, data: data };
      },
      call: function (name, input) {
        var params = input ? JSON.parse(JSON.stringify(input)) : {};
        var epoch = saApi.epoch;
        if (SA_GEN_TOOLS[name] && params.generation === undefined && saStore.state) {
          params.generation = saStore.state.generation;
        }
        var live = saApi.live[name] || (saApi.live[name] = []);
        var limit = SA_TOOL_LIMITS[name] || 0;
        var i;
        if (params.assetId) {
          /* 同一资源、同一方式的重复请求合并成一次 */
          for (i = 0; i < live.length; i += 1) {
            if (live[i].params.assetId === params.assetId && live[i].params.mode === params.mode) return live[i].promise;
          }
        }
        if (limit && live.length >= limit) {
          if (limit > 1) return Promise.resolve({ ok: false, code: "busy" });
          saApi.settle(live[0], { ok: false, code: "cancelled" });   // 上限为 1：后来的顶掉先来的
        }
        var entry = { params: params, settled: false, timer: null, resolve: null, promise: null };
        live.push(entry);   // 先入表再起 Promise：执行体里同步结算时 settle 才能把条目摘掉
        entry.promise = new Promise(function (resolve) {
          entry.resolve = resolve;
          var bridge = typeof window !== "undefined" ? window.zcode : null;
          if (!bridge || typeof bridge.callTool !== "function") {
            saApi.settle(entry, { ok: false, code: "unavailable" });
            return;
          }
          saApi.stats.calls += 1;
          entry.timer = saUtil.arm(function () {
            entry.timer = null;
            saApi.stats.timeouts += 1;
            saApi.settle(entry, { ok: false, code: "timeout" });
          }, saApi.TIMEOUT_MS);
          var pending;
          try {
            pending = Promise.resolve(bridge.callTool(name, params));
          } catch (e) {
            pending = Promise.reject(e);
          }
          pending.then(function (res) {
            saApi.settle(entry, saApi.normalize(name, res, epoch));
          }, function () {
            saApi.settle(entry, { ok: false, code: "unavailable" });
          });
        });
        return entry.promise;
      },
      settle: function (entry, result) {
        if (!entry || entry.settled) return;
        entry.settled = true;
        if (entry.timer != null) { clearTimeout(entry.timer); entry.timer = null; }
        Object.keys(saApi.live).forEach(function (name) {
          var live = saApi.live[name];
          var i = live.indexOf(entry);
          if (i >= 0) live.splice(i, 1);
        });
        entry.resolve(result);
      },
      snapshot: function () { return saApi.call("assets_snapshot", {}); },
      list: function (params) { return saApi.call("assets_list", params || {}); },
      sessions: function (cursor) { return saApi.call("assets_sessions", cursor ? { cursor: cursor, limit: 60 } : { limit: 60 }); },
      targets: function (params) { return saApi.call("assets_targets", params || {}); },
      selectScope: function (token) { return saApi.call("assets_select_scope", { scopeToken: token }); },
      detail: function (assetId) { return saApi.call("assets_detail", { assetId: assetId }); },
      references: function (assetId, cursor) { return saApi.call("assets_references", cursor ? { assetId: assetId, cursor: cursor } : { assetId: assetId }); },
      thumbnail: function (assetId) { return saApi.call("assets_thumbnail", { assetId: assetId }); },
      preview: function (assetId, mode) { return saApi.call("assets_preview", { assetId: assetId, mode: mode }); },
      refresh: function () { return saApi.call("assets_refresh", {}); },
      requestGrant: function () { return saApi.call("assets_request_grant", {}); },
      /* 文件动作（动作分册 §8）：入参只有 assetId、generation（这里补）与 viewCurrent；没有路径、没有别的键。
         viewCurrent 只在用户对「文件已变动」的 inline 确认后为真。应答 {actionRef, action, generation} 只说明
         票据已经写好，动作结果靠 assets_action_status 取 */
      fileAction: function (name, assetId, viewCurrent) {
        var input = { assetId: assetId };
        if (viewCurrent === true) input.viewCurrent = true;
        return saApi.call(name, input);
      },
      actionStatus: function (actionRef) { return saApi.call("assets_action_status", { actionRef: actionRef }); },
      /* 打开引用的来源会话（总纲 §7 工具表；宿主事实 §8）：入参只有 refId，generation 由这里补（代际回显）。
         成功 {ok, generation, sessionId}；宿主没有会话导航入口回 navigation_unsupported */
      openSession: function (refId) { return saApi.call("assets_open_session", { refId: refId }); }
    };
