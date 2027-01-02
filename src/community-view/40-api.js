/* ---------- 工具调用封装（契约 §6 视图工具白名单）----------
   页面只经 window.zcode.callTool 取数，缺桥抛统一错误（code=unsupported），由调用方落错误态。
   在途调用宿主侧没有中止接口：超时用定时器实现，settle 是唯一出口，三条路径
   （回包、异常、超时）都经它清理定时器（等价 finally），浏览器里没有 unref 就跳过；
   T057 增补 zcApi.abortAll()：视图关闭（50-shell 的 unmount 兜底）时放弃等待全部在途调用，
   按 cancelled 结算并清掉各自的超时兜底定时器（宿主侧调用本身照旧完成或失败，无强杀语义）。
   回包统一成 {ok: true, data} 或 {ok: false, code}，code 只取白名单错误码，未知归 unknown。
       本地节流自动续等：扩展侧读预算（每分钟 30 次、突发 10）在打开话题的扇出里（详情＋评论＋PR 入口
       ＋表情）会把晚到的几笔「零请求退回」——code=busy、kind=limited、带 retryAt（恢复时刻通常不到
       两秒）。这不是 GitHub 限流，页面不该亮「请求受限」：retryAt 离现在不超过 ZC_API_LOCAL_WAIT_MAX_MS
       就等到点再发同一笔（至多 ZC_API_LOCAL_RETRY_MAX 次），其余情况按原样结算。只认 busy＋retryAt：
       服务端真限流（rate_limited）、断网退避（network）与无 retryAt 的 busy 都不在续等范围。 */
    var ZC_API_TIMEOUT_MS = 15000;
    var ZC_API_LOCAL_RETRY_MAX = 2;
    var ZC_API_LOCAL_WAIT_MAX_MS = 8000;
    var ZC_API_INDEX_TIMEOUT_MS = 60000;   /* community_index load 的超时兜底（首建索引逐页取数） */
    var ZC_ERROR_CODES = { unsupported: 1, "host-unavailable": 1, timeout: 1, busy: 1, invalid_input: 1, network: 1, unknown: 1 };
    /* 写入／核对链错误码（契约 §6 增补面，T047/T048）：页面自带 composer.error.* 文案表，不经骨架
       error.* 词条，故独立成表——进这里就能透传，不会连累骨架「错误码必须存在 error.* 词条」的守卫；
       T061 增补 OAuth 设备码链六码（denied／expired 等由 composer 专门的 oauth.* 文案承接） */
    var ZC_API_ERROR_CODES = { not_connected: 1, not_logged_in: 1, gh_not_installed: 1, rate_limited: 1, locked: 1, write_failed: 1, unknown_outcome: 1, output_too_large: 1, bad_json: 1, read_failed: 1, forbidden: 1, auth_expired: 1, not_found: 1, server_error: 1, response_too_large: 1, redirect_rejected: 1, cancelled: 1, denied: 1, expired: 1, network_error: 1, no_session: 1, protocol: 1, identity_failed: 1 };
    /* 读链错误码（T040，并入上一行同表）：forbidden／not_found／server_error／response_too_large／
       redirect_rejected／cancelled。同样不进骨架 error.* 词条——文案不逐码区分，按回包 kind
       （offline|limited|permission|server|client|not_found|bad_json）映射，见 48-filters；
       cancelled ＝ 切筛选后代次过期或实例关闭，调用方静默忽略不翻错误态 */
    function zcApiUnwrap(res) {
      if (!res) return null;
      if (typeof res === "string") {
        try { return JSON.parse(res); } catch (e) { return null; }
      }
      if (typeof res !== "object") return null;
      if (res.isError === true) return null;
      if (res.structuredContent && typeof res.structuredContent === "object") return res.structuredContent;
      if (Array.isArray(res.content)) {
        var text = "";
        res.content.forEach(function (part) {
          if (part && typeof part.text === "string") text += part.text;
        });
        if (!text) return null;
        try { return JSON.parse(text); } catch (e) { return null; }
      }
      return res;
    }
    function zcApiNormalize(res) {
      var data = zcApiUnwrap(res);
      if (!data || typeof data !== "object") return { ok: false, code: "network" };
      var code = "";
      if (typeof data.error === "string") code = data.error;
      else if (data.error && typeof data.error === "object" && typeof data.error.code === "string") code = data.error.code;
      if (code) {
        /* conflict（契约 §5.2 偏好 CAS 冲突）不进 ZC_ERROR_CODES——那张表只收骨架 error.* 词条码，
           加进去会连累骨架的「错误码键必须存在词条」守卫。这里单独放行并透传 current；
           其余失败也带回原始负载（写入链的 draft 等失败附件由调用方自取）。 */
        if (code === "conflict") return { ok: false, code: "conflict", current: data.current, data: data };
        return { ok: false, code: (ZC_ERROR_CODES[code] || ZC_API_ERROR_CODES[code]) ? code : "unknown", data: data };
      }
      if (data.ok === false) return { ok: false, code: "unknown", data: data };
      return { ok: true, data: data };
    }
    var ZC_API_INFLIGHT = [];   /* 在途调用结算器登记（T057：视图关闭时兜底取消，见 zcApi.abortAll） */
    /* 本地节流续等判定：返回要等的毫秒数（≥0），不续等返回 null。已用完次数、非 busy、无 retryAt、
       retryAt 解析不出或超过时限都按原样结算。 */
    function zcApiLocalWait(normalized, attempts) {
      if (!normalized || normalized.ok !== false || normalized.code !== "busy") return null;
      if (attempts >= ZC_API_LOCAL_RETRY_MAX) return null;
      var data = normalized.data;
      var retryAt = data && typeof data.retryAt === "string" ? Date.parse(data.retryAt) : NaN;
      if (!Number.isFinite(retryAt)) return null;
      var wait = retryAt - Date.now() + 50;
      if (wait < 0) wait = 0;
      if (wait > ZC_API_LOCAL_WAIT_MAX_MS) return null;
      return wait;
    }
    function zcApiCall(name, input, opts) {
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.callTool !== "function") {
        var missing = new Error("zcode bridge is unavailable");
        missing.code = "unsupported";
        throw missing;
      }
      var timeoutTimer = null;   /* 整笔调用的超时兜底（含续等时间在内的 15 秒总预算；index 首建 60 秒） */
      var budgetMs = ZC_API_TIMEOUT_MS;
      if (opts && typeof opts === "object" && typeof opts.timeoutMs === "number" && opts.timeoutMs > 0) budgetMs = opts.timeoutMs;
      var retryTimer = null;     /* 本地节流续等的等待钟 */
      var attempts = 0;
      var done = false;
      return new Promise(function (resolve) {
        var settle = function (result) {
          if (done) return;
          done = true;
          var at = ZC_API_INFLIGHT.indexOf(cancel);
          if (at >= 0) ZC_API_INFLIGHT.splice(at, 1);
          if (timeoutTimer != null) { clearTimeout(timeoutTimer); timeoutTimer = null; }
          if (retryTimer != null) { clearTimeout(retryTimer); retryTimer = null; }
          resolve(result);
        };
        var cancel = function () { settle({ ok: false, code: "cancelled" }); };
        ZC_API_INFLIGHT.push(cancel);
        timeoutTimer = setTimeout(function () {
          timeoutTimer = null;
          settle({ ok: false, code: "timeout" });
        }, budgetMs);
        if (timeoutTimer && typeof timeoutTimer.unref === "function") timeoutTimer.unref();
        var issue = function () {
          var pending;
          try {
            pending = Promise.resolve(bridge.callTool(name, input || {}));
          } catch (e) {
            pending = Promise.reject(e);
          }
          pending.then(function (res) {
            var normalized = zcApiNormalize(res);
            /* 主控身份接线（69-identity）：调用方 .then 之前并入身份——composer 连接成功回到确认框、
               55 的 zcMineConnect 成功后续取，两处零改动即可读到新身份；typeof 守卫兼容只装载部分
               分片的切片沙箱；absorb 内部自吞异常，不改超时／取消／错误码语义。 */
            if (typeof zcIdentityAbsorb === "function") zcIdentityAbsorb(name, normalized);
            /* 本地节流（busy＋近期 retryAt）：等到点再发同一笔；已结算（取消／超时）后迟到的回包直接丢弃 */
            var wait = done ? null : zcApiLocalWait(normalized, attempts);
            if (wait !== null) {
              attempts += 1;
              retryTimer = setTimeout(function () { retryTimer = null; issue(); }, wait);
              if (retryTimer && typeof retryTimer.unref === "function") retryTimer.unref();
              return;
            }
            settle(normalized);
          }, function () {
            settle({ ok: false, code: "network" });
          });
        };
        issue();
      });
    }
    var zcApi = {
      TIMEOUT_MS: ZC_API_TIMEOUT_MS,
      call: zcApiCall,
      /* T057：取消全部在途调用——每次调用的一次性超时兜底定时器即清，结算按 cancelled 由调用方
         既有的代次/epoch 守卫静默丢弃（无重试无渲染副作用）。已结算的调用不在登记表里，重复调用安全。 */
      abortAll: function () {
        var list = ZC_API_INFLIGHT.splice(0, ZC_API_INFLIGHT.length);
        for (var i = 0; i < list.length; i += 1) list[i]();
      },
      list: function (params) { return zcApiCall("community_list", params || {}); },
      /* 全仓索引（B1，契约 §6.2 增补 community_index）：action 只取 load／sync。
         · load：带页码（1 起，缺省 1）；force===true 时扩展侧先逐页条件请求（If-None-Match）再回切片，
           页面据此做「手动同步／首屏缓存后的强制刷新」；
         · sync：增量同步（since 游标），只供自动同步与聚焦同步使用。
         load 的超时兜底放宽到 ZC_API_INDEX_TIMEOUT_MS（60 秒）：无缓存时首次建索引要逐页取
         issues＋pulls，并受扩展侧读预算节流，15 秒总预算不够；其余调用一律仍用 15 秒。 */
      index: function (input) {
        var src = input && typeof input === "object" ? input : {};
        var payload = { action: src.action === "sync" ? "sync" : "load" };
        if (payload.action === "load") {
          payload.page = typeof src.page === "number" && src.page >= 1 ? Math.floor(src.page) : 1;
          if (src.force === true) payload.force = true;
        }
        var opts = payload.action === "load" ? { timeoutMs: ZC_API_INDEX_TIMEOUT_MS } : null;
        return zcApiCall("community_index", payload, opts);
      },
      /* 全仓搜索（T041，契约 §6.2 community_search）：q 原样透传——页面 49-search 已做 repo:
         本地预检，扩展侧 searchIssues 严格校验兜底（编码也在扩展侧完成）；state/page/perPage
         只在有值时携带（缺省 all/1/50），refresh 供缓存通道使用。 */
      search: function (q, params) {
        var input = { q: q };
        var p = params && typeof params === "object" ? params : {};
        if (typeof p.state === "string" && p.state !== "all") input.state = p.state;
        if (typeof p.page === "number" && p.page > 1) input.page = p.page;
        if (typeof p.perPage === "number") input.perPage = p.perPage;
        if (p.refresh === true) input.refresh = true;
        return zcApiCall("community_search", input);
      },
      /* opts.refresh===true（A1「手动同步／刷新本帖」）→ input.refresh=true：扩展侧缓存通道
       * 收到 refresh 直达网络并回写缓存，页面侧「先缓存后刷新」的第二次读由此绕开过期命中。
       * 不带 opts 的既有调用行为不变。 */
      detail: function (issue, opts) {
        var input = { issue: issue };
        if (opts && typeof opts === "object" && opts.refresh === true) input.refresh = true;
        return zcApiCall("community_detail", input);
      },
      comments: function (issue, page, opts) {
        var input = { issue: issue };
        if (page) input.page = page;
        /* T043：includeReview（PR 评审行评论，工具层只在已知 pull 时生效）与 perPage 可选；
         * 既有两参调用（issue, page）行为不变；refresh 同 detail（A1 刷新本帖两车道都带）。 */
        var o = opts && typeof opts === "object" ? opts : {};
        if (o.perPage) input.perPage = o.perPage;
        if (o.includeReview === true) input.includeReview = true;
        if (o.refresh === true) input.refresh = true;
        return zcApiCall("community_comments", input);
      },
      activity: function (limit) {
        return zcApiCall("community_activity", limit ? { limit: limit } : {});
      },
      preferences: function () { return zcApiCall("community_preferences", {}); },
      ready: function () { return zcApiCall("community_ready", { ready: true }); },
      /* 写工具（契约 §6）：confirmed 由这里统一补上，调用方只给业务参数 */
      settings: function (input) {
        return zcApiCall("community_settings", {
          expectedRevision: input && input.expectedRevision,
          sidebarVisible: !!(input && input.sidebarVisible),
          confirmed: true
        });
      },
      /* FIX-003 字段级补丁写（契约 §5.2 增补面，给页面各写者声明自己的字段）：fields 只收白名单
         boolean（sidebarVisible／leftCollapsed），非布尔值不携带（空补丁由服务端 invalid_input
         零写兜底）；服务端只合并传入字段、其余字段与未知字段原样保留，CAS（expectedRevision）
         与 confirmed 闸同 settings。冲突回 {ok:false, code:"conflict", current:全字段}——调用方
         以 current 校准后可按最新快照重放。 */
      settingsPatch: function (fields, expectedRevision) {
        var src = fields && typeof fields === "object" && !Array.isArray(fields) ? fields : {};
        var patch = {};
        if (src.sidebarVisible === true || src.sidebarVisible === false) patch.sidebarVisible = src.sidebarVisible;
        if (src.leftCollapsed === true || src.leftCollapsed === false) patch.leftCollapsed = src.leftCollapsed;
        return zcApiCall("community_settings", {
          expectedRevision: expectedRevision,
          confirmed: true,
          patch: patch
        });
      },
      login: function (action) { return zcApiCall("community_login", { action: action, confirmed: true }); },
      /* OAuth 设备码授权（T061，契约 §6.2 增补）：start／disconnect 携带 confirmed（工具层硬闸），
         poll／cancel／status 不需要；sessionId 由扩展侧工具层自持，页面只按动作语义轮询。 */
      oauth: function (action) {
        var input = { action: action };
        if (action === "start" || action === "disconnect") input.confirmed = true;
        return zcApiCall("community_oauth", input);
      },
      comment: function (issue, body) { return zcApiCall("community_comment", { issue: issue, body: body, confirmed: true }); },
      /* 提交 PR（B2，契约 §6.2 增补 community_pr）：head／base／title／body 由「提交 PR」抽屉校验后
         给入；checklistConfirmed===true 时扩展侧在正文末尾追加默认检查单；confirmed 由这里统一补上。 */
      pr: function (input) {
        var src = input && typeof input === "object" ? input : {};
        return zcApiCall("community_pr", {
          head: src.head, base: src.base, title: src.title, body: src.body,
          checklistConfirmed: src.checklistConfirmed === true, confirmed: true
        });
      },
      /* 写工具（契约 §6 增补，工具名由主控契约增补）：community_topic＝创建话题（T047 createTopic 契约：
         标题去空白 1..256、正文可缺省 ≤65536；confirmed 由这里统一补）。category（跨路契约 #10：
         feedback|feature|bug|discussion 枚举字符串）存在即透传——扩展侧据它做 formatIssueTitle
         分类前缀，页面 60 分片只发字符串，枚举校验在服务端。 */
      topic: function (input) {
        var payload = { title: input && input.title, confirmed: true };
        if (input && typeof input.body === "string") payload.body = input.body;
        if (input && typeof input.category === "string" && input.category !== "") payload.category = input.category;
        return zcApiCall("community_topic", payload);
      },
      /* 只读核对（T048 verifyCommentPosted 契约）：unknown_outcome 后「先查再重试」用。
         读链不占写闸、不需要 confirmed；since 取发送时刻的 ISO 串（24h 回看窗）。 */
      commentVerify: function (input) {
        return zcApiCall("community_comment_verify", {
          issue: input && input.issue,
          body: input && input.body,
          since: input && input.since
        });
      },
      /* 只读核对（R2-A verifyTopicPosted 契约）：话题链 unknown_outcome 后「先查再重试」用——
         按标题＋时间窗在最近 issues 里核对草稿是否已发出；读链不占写闸、不需要 confirmed。 */
      topicVerify: function (input) {
        return zcApiCall("community_topic_verify", {
          title: input && input.title,
          since: input && input.since
        });
      },
      reaction: function (input) {
        var payload = {};
        Object.keys(input || {}).forEach(function (key) {
          if (key !== "confirmed") payload[key] = input[key];
        });
        payload.confirmed = true;
        return zcApiCall("community_reaction", payload);
      },
      /* 本人评论管理（T072）：编辑／删除当前账号自己的评论；unknown_outcome 后先查的单条核对（读）。
         confirmed 由这里统一补；expectedBody／expectedUpdatedAt 是打开编辑器时的快照（服务端
         前置核对用，不一致回 conflict 且零提交——不覆盖别人的改动）。 */
      commentEdit: function (input) {
        var i = input && typeof input === "object" ? input : {};
        return zcApiCall("community_comment_edit", {
          commentId: i.commentId,
          body: i.body,
          expectedBody: i.expectedBody,
          expectedUpdatedAt: i.expectedUpdatedAt,
          confirmed: true
        });
      },
      commentDelete: function (commentId) {
        return zcApiCall("community_comment_delete", { commentId: commentId, confirmed: true });
      },
      commentLookup: function (commentId) {
        return zcApiCall("community_comment_lookup", { commentId: commentId });
      },
      /* 分段计数（W2 复刻参考页的筛选页签内联计数，契约 §6 工具白名单增补）：
         community_counts → {ok:true, counts:{all,issues,prs,open,closed}, fetchedAt, source}；
         页面侧在首个列表成功回包后恰调一次（挂载零调用、失败不重试风暴），拿不到就隐藏计数。 */
      counts: function () { return zcApiCall("community_counts", {}); }
    };
