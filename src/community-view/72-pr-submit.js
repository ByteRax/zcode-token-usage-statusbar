    /* ---------- 提交 PR 抽屉（B2，照参考 buildNewPrDrawer／openWebComparePr／submitNewPr 复刻）----------
       入口：52-chrome 工具条「＋ 新话题」旁的「＋ 提交 PR」切换钮（再点关闭＝toggle，参考
       rightMode==='new-pr' ? 'thread' : 'new-pr' 同款）；面板打开时在 #zc-app 置
       data-zc-mode="new-pr"（10-css-shell 据此把右列三选一切到抽屉：详情与回复编辑器让位），
       关闭（返回钮／右缘 ×／Escape／成功收口）移除属性并摘面板。打开时若话题抽屉开着先关它
       （composer.openNewTopic 再点即关）；52-chrome 的新话题钮也会先经 zcPrSubmitClose 关本抽屉
       （同一 IIFE 作用域，声明提升可用）——两个抽屉互斥不叠影。
       字段＝源分支（owner:branch，打开时按身份键 ZC.state.communityIdentity 的 user:<login> 自动
       填 login: 前缀）／基线分支（缺省 main）／PR 标题（3–200）／正文（3–15000）／检查单勾选
       （缺省勾，载荷 checklistConfirmed 透传，清单块由服务端追加）／环境签名勾选（缺省勾，复用
       ZC.composer.templates 的 envAppend×envParts 拼装，正文编辑器永不被改写）。
       提交＝ZC.api.pr({head, base, title, body, checklistConfirmed})（confirmed 由封装补）。前端
       校验次序照参考 submitNewPr 抽屉端：敏感串（title／body／head 经 ZC.composer.sensitive）→
       标题（3–200）→ 源分支（SAFE_PR_HEAD_RE 同款＋拒 "-" 开头与 ".."）→ 基线（SAFE_PR_BASE_RE
       同款＋拒 "-" 开头与 ".."）→ 正文（3–15000）；失败写错误行（中英成对文案），零调用。
       成功 → toast「已创建 PR #n」＋写后联动（ZC.list.markFresh＋ZC.filters.reload({refresh:true})
       静默重拉）＋ZC.select(n) 就地打开该 PR 话题＋关抽屉复位表单（参考成功复位 prForm 同款）。
       not_connected／not_logged_in → 冻结快照＋抽屉内联授权条（连接走唯一入口
       ZC.composer.connect(null)，重入返回在途 Promise）；结算 ok 且身份已并入时自动重放恰一次
       （composer 的重放分派不含 pr 形态，重放由本分片接手——connect 的调用契约与授权条业务
       全程沿用）。reason:"exists" → amber 行「已有 PR」；existingNumber 正整数时链接目标逐字
       等于常量拼装的 …/pull/<n>，只有 existingUrl 时过前缀双重校验，任何一项不符不渲染链接。
       其余失败 → 错误行按 code 映射文案；「在浏览器打开 Compare」恒在场兜底：head 过
       SAFE_PR_HEAD_RE、base 过 SAFE_PR_BASE_RE（REF openWebComparePr 同款白名单）才给常量拼装的
       …/compare/{base}...{head}?expand=1（encodeURIComponent 照参考，白名单字符集下逐字相等），
       否则退参考同款常量兜底页；点击前再经前缀双重校验才 window.zcode.openExternal({href})，
       恰一次。外链地址在本分片自拼拆串（与 52-chrome／70-pr-entry 同款），源码不出现连续外链
       字面量。本分片零定时器、零观察器、零存储接口、零取数（只消费 ZC.api.pr 一条写车道）；
       unmount 摘面板／样式／模式属性与全部监听、在途回包按代次作废、状态清零可重挂。 */
    var ZC_PR_SUBMIT = {
      gen: 0, open: false, sending: false,
      form: null,          /* { head, base, title, body, checklist, env }——会话内保留（参考 prForm 同款） */
      frozen: null,        /* not_connected 冻结的载荷；授权成功自动重放恰一次 */
      replayed: false,
      panel: null, styleEl: null, listeners: [],
      el: null             /* { head, base, title, body, checklist, env, envNote, error, exists, existsLink, auth, connect, submit, submitText } */
    };
    var ZC_PR_SUBMIT_REPO_SLUG = "ByteRax/zcode-token-usage-statusbar";
    /* 本仓库网页前缀与兜底页：与 52-chrome／70-pr-entry 同款拆串写法（源码零连续外链字面量）。
       兜底页照参考 openWebComparePr 的 PR_URL 常量语义（ref 不合法时的外跳目标）。 */
    var ZC_PR_SUBMIT_WEB_PREFIX = "https:" + "//" + "github" + ".com/" + ZC_PR_SUBMIT_REPO_SLUG + "/";
    var ZC_PR_SUBMIT_FALLBACK_URL = "https:" + "//" + "github" + ".com/" + ZC_PR_SUBMIT_REPO_SLUG
      + "/blob/main/CONTRIBUTING.md";
    var ZC_PR_SUBMIT_TITLE_MAX = 200;
    var ZC_PR_SUBMIT_BODY_MAX = 15000;
    var ZC_PR_SUBMIT_STRINGS = {
      zh: {
        "prs.title": "提交 Pull Request",
        "prs.back": "返回讨论串",
        "prs.sub": "直接从 Fork 分支发起真实 PR，创建后立即同步到广场集中跟进评审。",
        "prs.head": "Fork 源分支 (owner:branch)",
        "prs.headPh": "yourname:feat/my-change",
        "prs.base": "目标分支",
        "prs.fieldTitle": "PR 标题",
        "prs.titlePh": "feat(...): 简明概括本次代码改动",
        "prs.fieldBody": "变更与验证说明",
        "prs.bodyPh": "说明改动要点与测试结果...",
        "prs.checklist": "自动附带仓库规范 - [x] 验收清单",
        "prs.env": "附加环境信息",
        "prs.envNote": "发布时在正文末尾追加系统及系统版本、ZCode 版本、插件版本；编辑器里的正文不会被改写",
        "prs.submit": "立即创建 PR 并同步",
        "prs.submitting": "发布中...",
        "prs.compare": "在浏览器打开 Compare",
        "prs.compareTitle": "在本仓库网页比较基线分支与源分支",
        "prs.close": "关闭",
        "prs.needAuth": "需要免密连接 GitHub 账号才能在插件内直接创建 PR",
        "prs.connect": "浏览器免密连接 GitHub",
        "prs.connecting": "授权中...",
        "prs.exists": "该源分支已有开启中的 Pull Request。",
        "prs.existsView": "查看已有 PR",
        "prs.toast.created": "已创建 PR #{number} 并同步到广场。",
        "prs.toast.sensitive": "检测到本机敏感路径或密钥片段，已自动拦截。",
        "prs.toast.title": "话题标题需为 3 到 200 个字符。",
        "prs.toast.head": "源分支格式需为 owner:branch（例如 yourname:feat/demo）。",
        "prs.toast.base": "目标分支名称不合法。",
        "prs.toast.body": "话题正文至少输入 3 个字符。",
        "prs.toast.failed": "提交 PR 失败：{msg}",
        "prs.error.invalid": "内容不符合要求",
        "prs.error.notConnected": "尚未连接 GitHub，无法发布",
        "prs.error.notLoggedIn": "gh 未登录，请重新连接",
        "prs.error.limited": "发布过于频繁，请稍后再试",
        "prs.error.busy": "上一笔还在提交中，请稍候",
        "prs.error.network": "网络异常，请稍后重试",
        "prs.error.unknown": "结果未知：PR 可能已创建，请先刷新列表确认，不要盲目重发",
        "prs.error.write": "发布失败，请稍后重试"
      },
      en: {
        "prs.title": "Submit a Pull Request",
        "prs.back": "Back to Thread",
        "prs.sub": "Open a real GitHub PR from your fork branch and track it right here.",
        "prs.head": "Source Branch (owner:branch)",
        "prs.headPh": "yourname:feat/my-change",
        "prs.base": "Base Branch",
        "prs.fieldTitle": "PR Title",
        "prs.titlePh": "feat(...): clear summary of this pull request",
        "prs.fieldBody": "Change Summary",
        "prs.bodyPh": "Explain what changed and how it was verified...",
        "prs.checklist": "Auto-append standard - [x] verification checklist",
        "prs.env": "Attach environment info",
        "prs.envNote": "Appends the OS and version, ZCode version and plugin version to the posted body; the editor text is never modified",
        "prs.submit": "Create PR & Sync",
        "prs.submitting": "Submitting...",
        "prs.compare": "Open Compare in Browser",
        "prs.compareTitle": "Compare the base and head branches on the repository site",
        "prs.close": "Close",
        "prs.needAuth": "Connect GitHub to create this PR directly",
        "prs.connect": "Passwordless GitHub Auth",
        "prs.connecting": "Authorizing...",
        "prs.exists": "A pull request already exists for this source branch.",
        "prs.existsView": "View existing PR",
        "prs.toast.created": "Created PR #{number} and synced to hub.",
        "prs.toast.sensitive": "Blocked potential local private path or secret token.",
        "prs.toast.title": "Topic title must be between 3 and 200 characters.",
        "prs.toast.head": "Source branch must follow owner:branch format (e.g. yourname:feat/demo).",
        "prs.toast.base": "Invalid base branch name.",
        "prs.toast.body": "Topic details must be at least 3 characters.",
        "prs.toast.failed": "Failed to create PR: {msg}",
        "prs.error.invalid": "Content does not meet the requirements",
        "prs.error.notConnected": "GitHub is not connected; publishing is unavailable",
        "prs.error.notLoggedIn": "gh is not logged in; connect again",
        "prs.error.limited": "Publishing too frequently; try again later",
        "prs.error.busy": "Previous submission is still in progress; please wait",
        "prs.error.network": "Network error; try again later",
        "prs.error.unknown": "Outcome unknown: the PR may have been created. Check the list first; do not retry blindly",
        "prs.error.write": "Publishing failed; try again later"
      }
    };
    function zcPrsT(key, vars) {
      return zcT("prs." + key, vars);
    }
    function zcPrsDefaultForm() {
      return { head: "", base: "main", title: "", body: "", checklist: true, env: true };
    }
    function zcPrsTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_PR_SUBMIT.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 身份键 → 登录名（composer 的 zcComposerLoginOf 同款白名单；guest／形状不符返回空串） */
    function zcPrsLogin() {
      var key = ZC_STATE.communityIdentity;
      if (typeof key !== "string" || key.indexOf("user:") !== 0) return "";
      var login = key.slice(5);
      if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) return "";
      return login;
    }
    /* 敏感串探测复用 ZC.composer.sensitive（导出面，外部写入链同款）；缺席视为不敏感（防御） */
    function zcPrsSensitive(text) {
      if (ZC.composer && typeof ZC.composer.sensitive === "function") {
        try { return ZC.composer.sensitive(text) === true; } catch (e) { return false; }
      }
      return false;
    }
    /* ref 白名单（参考 SAFE_PR_HEAD_RE／SAFE_PR_BASE_RE 同款＋submitNewPr 的 "-"／".." 复检；
       骨架守卫禁顶层正则字面量，内联在函数体里） */
    function zcPrsHeadOk(head) {
      if (typeof head !== "string") return false;
      if (!/^[A-Za-z0-9_.-]+:[A-Za-z0-9_./-]+$/.test(head)) return false;
      if (head.charAt(0) === "-" || head.indexOf("..") >= 0) return false;
      var at = head.indexOf(":");
      var owner = head.slice(0, at);
      var branch = head.slice(at + 1);
      if (owner === "" || branch === "") return false;
      if (owner.charAt(0) === "-" || owner.charAt(owner.length - 1) === "-") return false;
      if (branch.charAt(0) === "-" || branch.charAt(0) === "/" || branch.charAt(branch.length - 1) === "/") return false;
      if (branch.indexOf("//") >= 0) return false;
      return true;
    }
    function zcPrsBaseOk(base) {
      if (typeof base !== "string") return false;
      if (!/^[A-Za-z0-9_.-][A-Za-z0-9_./-]*$/.test(base)) return false;
      if (base.charAt(0) === "-" || base.indexOf("..") >= 0 || base.indexOf("//") >= 0) return false;
      if (base.charAt(base.length - 1) === "/") return false;
      return true;
    }
    /* 网页 URL 双重校验（与 70-pr-entry 的 zcPrSafeUrl 同款）：前缀必须由常量拼出的本仓库网页
     * 地址，另拒反斜杠、空白与控制字符；非串／空／超长一律 false。 */
    function zcPrsSafeUrl(url) {
      if (typeof url !== "string" || url === "" || url.length > 2048) return false;
      if (url.indexOf(ZC_PR_SUBMIT_WEB_PREFIX) !== 0) return false;
      if (url.indexOf("\\") >= 0) return false;
      if (/[\s\u0000-\u001f\u007f]/.test(url)) return false;
      return true;
    }
    function zcPrsOpenExternal(url) {
      if (!zcPrsSafeUrl(url)) return false;
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.openExternal !== "function") return false;
      bridge.openExternal({ href: url });
      return true;
    }
    /* Compare 目标（参考 openWebComparePr 逐字）：head 过 SAFE_PR_HEAD_RE、base 过 SAFE_PR_BASE_RE
     * 才给常量拼装的 compare/{base}...{head}?expand=1（encodeURIComponent 照参考；白名单字符集
     * 下编码逐字相等）；否则退参考同款常量兜底页。 */
    function zcPrsCompareUrl(head, base) {
      var b = String(base === undefined || base === null ? "" : base).trim() || "main";
      if (zcPrsHeadOk(head) && zcPrsBaseOk(b)) {
        return ZC_PR_SUBMIT_WEB_PREFIX + "compare/" + encodeURIComponent(b) + "..." + encodeURIComponent(head) + "?expand=1";
      }
      return ZC_PR_SUBMIT_FALLBACK_URL;
    }
    /* 已有 PR 链接目标：existingNumber 正整数时只认常量拼装的 …/pull/<n>；只有 existingUrl 时
     * 过前缀双重校验。任何一项不符返回 null（不渲染链接）。 */
    function zcPrsExistingUrl(data) {
      var d = data && typeof data === "object" ? data : {};
      var n = typeof d.existingNumber === "number" && isFinite(d.existingNumber) && d.existingNumber > 0 && d.existingNumber % 1 === 0
        ? d.existingNumber : null;
      if (n !== null) {
        var built = ZC_PR_SUBMIT_WEB_PREFIX + "pull/" + n;
        return zcPrsSafeUrl(built) ? built : null;
      }
      var raw = typeof d.existingUrl === "string" ? d.existingUrl : "";
      return zcPrsSafeUrl(raw) ? raw : null;
    }
    /* 前端校验（次序照参考抽屉端：敏感串 → 标题 → 源分支 → 基线 → 正文）；返回错误词条键或空串 */
    function zcPrsValidate(form) {
      var title = typeof form.title === "string" ? form.title.trim() : "";
      var body = typeof form.body === "string" ? form.body.trim() : "";
      var head = typeof form.head === "string" ? form.head.trim() : "";
      var base = (typeof form.base === "string" ? form.base.trim() : "") || "main";
      if (zcPrsSensitive(title) || zcPrsSensitive(body) || zcPrsSensitive(head)) return "toast.sensitive";
      if (title.length < 3 || title.length > ZC_PR_SUBMIT_TITLE_MAX) return "toast.title";
      if (!zcPrsHeadOk(head)) return "toast.head";
      if (!zcPrsBaseOk(base)) return "toast.base";
      if (body.length < 3 || body.length > ZC_PR_SUBMIT_BODY_MAX || body.indexOf("\u0000") >= 0) return "toast.body";
      return "";
    }
    /* 环境签名（复用 ZC.composer.templates 的拼装；勾选才追加，正文编辑器永不被改写） */
    function zcPrsPayloadBody(rawBody) {
      var body = typeof rawBody === "string" ? rawBody : "";
      if (ZC_PR_SUBMIT.form.env === false) return body.trim();
      var tpl = ZC.composer && ZC.composer.templates ? ZC.composer.templates : null;
      if (!tpl || typeof tpl.envAppend !== "function" || typeof tpl.envParts !== "function") return body.trim();
      try { return tpl.envAppend(body, tpl.envParts()); } catch (e) { return body.trim(); }
    }
    function zcPrsPayload() {
      var form = ZC_PR_SUBMIT.form;
      return {
        head: form.head.trim(),
        base: (form.base.trim() || "main"),
        title: form.title.replace(/[\r\n]+/g, " ").trim(),
        body: zcPrsPayloadBody(form.body),
        checklistConfirmed: form.checklist !== false
      };
    }
    /* ---------- 错误行／提示行就地更新 ---------- */
    function zcPrsShowError(key, vars) {
      var el = ZC_PR_SUBMIT.el;
      if (!el || !el.error) return;
      el.error.hidden = key === "";
      el.error.textContent = key === "" ? "" : zcPrsT(key, vars || null);
    }
    function zcPrsShowExists(data) {
      var el = ZC_PR_SUBMIT.el;
      if (!el || !el.exists) return;
      var url = zcPrsExistingUrl(data);
      el.exists.hidden = false;
      zcClear(el.exists);
      el.exists.appendChild(document.createTextNode(zcPrsT("exists")));
      if (url !== null) {
        var link = zcEl("button", {
          id: "zc-prs-exists-link", class: "zc-btn", type: "button",
          "aria-label": zcPrsT("existsView"), title: zcPrsT("existsView")
        });
        link.appendChild(zcIcon("external", "zc-btn-ico", "↗"));
        link.appendChild(document.createTextNode(zcPrsT("existsView")));
        zcPrsTrack(link, "click", function () {
          if (zcPrsSafeUrl(url)) zcPrsOpenExternal(url);
        });
        el.exists.appendChild(link);
      }
    }
    function zcPrsHideExists() {
      var el = ZC_PR_SUBMIT.el;
      if (el && el.exists) { el.exists.hidden = true; zcClear(el.exists); }
    }
    /* ---------- 内联授权条（not_connected／not_logged_in 冻结快照后出现；复用 .zc-auth-bar 皮） ---------- */
    function zcPrsShowAuth() {
      var el = ZC_PR_SUBMIT.el;
      if (!el || !el.auth) return;
      var s = ZC_PR_SUBMIT;
      el.auth.hidden = false;
      zcClear(el.auth);
      var text = zcEl("span", { class: "zc-auth-text" });
      text.appendChild(document.createTextNode(zcPrsT("needAuth")));
      el.auth.appendChild(text);
      var connect = zcEl("button", { id: "zc-prs-connect", class: "zc-cbtn is-sm is-primary", type: "button", "data-action": "start-github-auth" });
      connect.appendChild(document.createTextNode(zcPrsT("connect")));
      zcPrsTrack(connect, "click", function () {
        if (s.sending) return;
        connect.disabled = true;
        connect.textContent = zcPrsT("connecting");
        zcPrsConnectThenReplay();
      });
      el.auth.appendChild(connect);
      el.connect = connect;
    }
    function zcPrsHideAuth() {
      var el = ZC_PR_SUBMIT.el;
      if (el && el.auth) { el.auth.hidden = true; zcClear(el.auth); el.connect = null; }
    }
    /* 连接（唯一入口 ZC.composer.connect(null)；重入返回在途 Promise）：结算 ok 且身份已并入
     * 时自动重放冻结快照恰一次；身份未并入（罕见竞态）不自动重放，保留冻结与授权条由用户手点 */
    function zcPrsConnectThenReplay() {
      var s = ZC_PR_SUBMIT;
      if (!ZC.composer || typeof ZC.composer.connect !== "function") return;
      var pending;
      try { pending = ZC.composer.connect(null); } catch (e) { return; }
      if (!pending || typeof pending.then !== "function") return;
      pending.then(function (res) {
        if (!s.open) return;   /* 抽屉已关（unmount 复位）：不重放不画界面 */
        if (res && res.ok === true && zcPrsLogin() !== "") {
          s.frozen = null;
          zcPrsHideAuth();
          zcPrsSubmitFrozen();
        } else if (res && res.ok === true) {
          zcPrsShowAuth();   /* 重画授权条：按钮从「授权中...」恢复可点 */
        }
        /* 取消／失败：composer 侧已自行反馈，本抽屉保持授权条在场（可再点） */
      }, function () { /* 同上：保持在场 */ });
    }
    /* ---------- 提交（单在途；迟到回包按代次丢弃）---------- */
    function zcPrsApplySending() {
      var s = ZC_PR_SUBMIT;
      var el = s.el;
      if (!el || !el.submit) return;
      el.submit.disabled = s.sending;
      if (el.submitText) el.submitText.textContent = zcPrsT(s.sending ? "submitting" : "submit");
    }
    function zcPrsSettle(res, payload) {
      var s = ZC_PR_SUBMIT;
      s.sending = false;
      zcPrsApplySending();
      var data = res && res.data && typeof res.data === "object" ? res.data : {};
      if (res && res.ok && res.data && res.data.ok !== false) {
        var number = typeof data.number === "number" && data.number > 0 ? data.number : null;
        zcPrsShowError("");
        zcPrsHideExists();
        zcPrsHideAuth();
        s.frozen = null;
        s.replayed = false;
        s.form = zcPrsDefaultForm();   /* 成功才复位（参考 prForm 复位同款） */
        zcPrsClose();
        zcPrsToast(zcPrsT("toast.created", { number: number === null ? "?" : number }));
        if (number !== null) {
          if (ZC.list && typeof ZC.list.markFresh === "function") {
            try { ZC.list.markFresh(number); } catch (e) { /* 联动缺席不阻断 */ }
          }
          if (ZC.filters && typeof ZC.filters.reload === "function") {
            try { zcFgPriorityWrap(ZC.filters.reload({ refresh: true })); } catch (e) { /* 同上；FIX-007 写后优先在途（自动拍让位） */ }
          }
          if (typeof ZC.select === "function") ZC.select(number);
        }
        return;
      }
      var code = res && typeof res.code === "string" ? res.code : "unknown";
      if (code === "cancelled") return;   /* 代次取消：静默（unmount 兜底结算） */
      if (code === "not_connected" || code === "not_logged_in") {
        /* 冻结快照＋内联授权条：授权成功自动重放恰一次（参考 pendingAction = {type:'pr'} 同款） */
        s.frozen = payload && typeof payload === "object" ? payload : zcPrsPayload();
        s.replayed = false;
        zcPrsShowError("needAuth");
        zcPrsShowAuth();
        return;
      }
      if (code === "write_failed" && data.reason === "exists") {
        zcPrsShowError("");
        zcPrsShowExists(data);
        return;
      }
      var errKey = "error.write";
      if (code === "invalid_input") errKey = "error.invalid";
      else if (code === "rate_limited") errKey = "error.limited";
      else if (code === "busy") errKey = "error.busy";
      else if (code === "unknown_outcome") errKey = "error.unknown";   /* R2-A：结果未知不诱导重发（PR 重发另有 422 exists 兜底，但文案先拦） */
      else if (code === "network" || code === "timeout") errKey = "error.network";
      else if (code === "not_logged_in") errKey = "error.notLoggedIn";
      else if (code === "not_connected") errKey = "error.notConnected";
      /* 失败行 {msg} 用本分片错误词条的本地化短语（toast.failed 带 {msg} 占位） */
      zcPrsShowError("toast.failed", { msg: zcPrsT(errKey) });
    }
    function zcPrsToast(text) {
      if (ZC.composer && typeof ZC.composer.toast === "function") {
        try { ZC.composer.toast(text); } catch (e) { /* toast 通道缺席不阻断提交流 */ }
      }
    }
    function zcPrsSend() {
      var s = ZC_PR_SUBMIT;
      if (s.sending || !s.open) return;
      /* 输入就地取值（input 事件已同步，这里兜底再同步一次） */
      var el = s.el;
      if (el && el.head) s.form.head = el.head.value;
      if (el && el.base) s.form.base = el.base.value;
      if (el && el.title) s.form.title = el.title.value;
      if (el && el.body) s.form.body = el.body.value;
      zcPrsHideExists();
      var bad = zcPrsValidate(s.form);
      if (bad !== "") {
        zcPrsShowError(bad);
        return;
      }
      zcPrsShowError("");
      var payload = zcPrsPayload();
      s.sending = true;
      zcPrsApplySending();
      var gen = s.gen;
      var pending;
      try {
        pending = ZC.api.pr(payload);
      } catch (e) {
        s.sending = false;
        zcPrsApplySending();
        zcPrsSettle({ ok: false, code: e && typeof e.code === "string" ? e.code : "unknown", data: {} });
        return;
      }
      pending.then(function (res) {
        if (gen !== s.gen) return;   /* 迟到回包（unmount 后）：丢弃 */
        zcPrsSettle(res || { ok: false, code: "network", data: {} }, payload);
      }, function () {
        if (gen !== s.gen) return;
        zcPrsSettle({ ok: false, code: "network", data: {} }, payload);
      });
    }
    /* 授权成功后的自动重放（恰一次）：校验放行（快照冻结时已过校验）直接发送 */
    function zcPrsSubmitFrozen() {
      var s = ZC_PR_SUBMIT;
      if (s.sending || !s.open) return;
      var payload = s.frozen && typeof s.frozen === "object" ? s.frozen : zcPrsPayload();
      s.replayed = true;
      s.sending = true;
      zcPrsApplySending();
      var gen = s.gen;
      var pending;
      try {
        pending = ZC.api.pr(payload);
      } catch (e) {
        s.sending = false;
        zcPrsApplySending();
        zcPrsSettle({ ok: false, code: e && typeof e.code === "string" ? e.code : "unknown", data: {} }, payload);
        return;
      }
      pending.then(function (res) {
        if (gen !== s.gen) return;
        zcPrsSettle(res || { ok: false, code: "network", data: {} }, payload);
      }, function () {
        if (gen !== s.gen) return;
        zcPrsSettle({ ok: false, code: "network", data: {} }, payload);
      });
    }
    /* ---------- 面板构建（零 innerHTML：动态文本一律 textNode／textContent）---------- */
    function zcPrsBuildPanel() {
      var s = ZC_PR_SUBMIT;
      var panel = zcEl("div", { id: "zc-pr-drawer", class: "zc-prs", "data-zc-new-pr-form": "true" });
      /* 头：标题＋返回钮（参考 pane-head 的 cancel-drawer 同位） */
      var head = zcEl("div", { class: "zc-prs-head" });
      var title = zcEl("span", { class: "zc-prs-title" });
      title.appendChild(zcIcon("pr-open", "zc-tone-emerald", "§"));
      title.appendChild(document.createTextNode(zcPrsT("title")));
      head.appendChild(title);
      var back = zcEl("button", { id: "zc-prs-close", class: "zc-btn zc-btn-ghost", type: "button", "data-action": "cancel-drawer" });
      back.appendChild(zcIcon("back", "zc-btn-ico", "‹"));
      back.appendChild(document.createTextNode(zcPrsT("back")));
      zcPrsTrack(back, "click", zcPrsClose);
      head.appendChild(back);
      panel.appendChild(head);
      panel.appendChild(zcEl("p", { class: "zc-prs-sub", text: zcPrsT("sub") }));
      /* 分支两列：源分支（owner:branch）＋基线（缺省 main） */
      var grid = zcEl("div", { class: "zc-prs-grid" });
      var headField = zcEl("div", { class: "zc-prs-field" });
      headField.appendChild(zcEl("label", { class: "zc-prs-label", "for": "zc-prs-head", text: zcPrsT("head") }));
      var headInput = zcEl("input", { id: "zc-prs-head", class: "zc-prs-input", type: "text", "data-field": "pr-head", placeholder: zcPrsT("headPh"), "aria-label": zcPrsT("head") });
      headInput.value = s.form.head;
      zcPrsTrack(headInput, "input", function () { s.form.head = headInput.value; });
      headField.appendChild(headInput);
      grid.appendChild(headField);
      var baseField = zcEl("div", { class: "zc-prs-field" });
      baseField.appendChild(zcEl("label", { class: "zc-prs-label", "for": "zc-prs-base", text: zcPrsT("base") }));
      var baseInput = zcEl("input", { id: "zc-prs-base", class: "zc-prs-input", type: "text", "data-field": "pr-base", "aria-label": zcPrsT("base") });
      baseInput.value = s.form.base || "main";
      zcPrsTrack(baseInput, "input", function () { s.form.base = baseInput.value; });
      baseField.appendChild(baseInput);
      grid.appendChild(baseField);
      panel.appendChild(grid);
      /* 标题 */
      var titleField = zcEl("div", { class: "zc-prs-field" });
      titleField.appendChild(zcEl("label", { class: "zc-prs-label", "for": "zc-prs-title", text: zcPrsT("fieldTitle") }));
      var titleInput = zcEl("input", { id: "zc-prs-title", class: "zc-prs-input", type: "text", maxlength: String(ZC_PR_SUBMIT_TITLE_MAX), "data-field": "pr-title", placeholder: zcPrsT("titlePh"), "aria-label": zcPrsT("fieldTitle") });
      titleInput.value = s.form.title;
      zcPrsTrack(titleInput, "input", function () { s.form.title = titleInput.value; });
      titleField.appendChild(titleInput);
      panel.appendChild(titleField);
      /* 正文 */
      var bodyField = zcEl("div", { class: "zc-prs-field" });
      bodyField.appendChild(zcEl("label", { class: "zc-prs-label", "for": "zc-prs-body", text: zcPrsT("fieldBody") }));
      var bodyArea = zcEl("textarea", { id: "zc-prs-body", class: "zc-prs-input", maxlength: String(ZC_PR_SUBMIT_BODY_MAX), "data-field": "pr-body", placeholder: zcPrsT("bodyPh"), "aria-label": zcPrsT("fieldBody") });
      bodyArea.value = s.form.body;
      zcPrsTrack(bodyArea, "input", function () { s.form.body = bodyArea.value; });
      bodyField.appendChild(bodyArea);
      panel.appendChild(bodyField);
      /* 检查单勾选（缺省勾）＋环境签名勾选（缺省勾，注记为环境预览标签） */
      var checkRow = zcEl("div", { class: "zc-prs-check-row" });
      var ckLabel = zcEl("label", { class: "zc-prs-check", "for": "zc-prs-checklist" });
      var ck = zcEl("input", { id: "zc-prs-checklist", type: "checkbox" });
      ck.checked = s.form.checklist !== false;
      zcPrsTrack(ck, "change", function () { s.form.checklist = ck.checked; });
      ckLabel.appendChild(ck);
      ckLabel.appendChild(document.createTextNode(zcPrsT("checklist")));
      checkRow.appendChild(ckLabel);
      var envLabel = zcEl("label", { class: "zc-prs-check", "for": "zc-prs-env" });
      var env = zcEl("input", { id: "zc-prs-env", type: "checkbox" });
      env.checked = s.form.env !== false;
      zcPrsTrack(env, "change", function () { s.form.env = env.checked; });
      envLabel.appendChild(env);
      envLabel.appendChild(document.createTextNode(zcPrsT("env")));
      checkRow.appendChild(envLabel);
      checkRow.appendChild(zcEl("span", { class: "zc-prs-note", id: "zc-prs-env-note", text: zcPrsT("envNote") }));
      panel.appendChild(checkRow);
      /* 提示行：错误（rose）与已有 PR（amber），缺省隐藏 */
      var errorLine = zcEl("p", { id: "zc-prs-error", class: "zc-prs-error", hidden: true, role: "alert" });
      panel.appendChild(errorLine);
      var existsLine = zcEl("p", { id: "zc-prs-exists", class: "zc-prs-exists", hidden: true });
      panel.appendChild(existsLine);
      /* 授权条槽（not_connected 时内联出现；形态复用 composer 的 .zc-auth-bar） */
      var authBar = zcEl("div", { id: "zc-prs-auth", class: "zc-auth-bar zc-prs-auth", hidden: true, "data-zc-auth-bar": "true" });
      panel.appendChild(authBar);
      /* 底栏：提交（主）＋在浏览器打开 Compare＋右缘关闭 */
      var footer = zcEl("div", { class: "zc-prs-footer" });
      var ops = zcEl("div", { class: "zc-prs-footer-ops" });
      var submit = zcEl("button", { id: "zc-prs-submit", class: "zc-btn zc-btn-primary", type: "button", "data-action": "submit-new-pr" });
      var submitText = zcEl("span", { class: "zc-prs-submit-text", text: zcPrsT("submit") });
      submit.appendChild(zcIcon("send", "zc-btn-ico", "⤴"));
      submit.appendChild(submitText);
      zcPrsTrack(submit, "click", zcPrsSend);
      ops.appendChild(submit);
      var compare = zcEl("button", { id: "zc-prs-compare", class: "zc-btn", type: "button", "data-action": "open-new-pr-web", "aria-label": zcPrsT("compareTitle"), title: zcPrsT("compareTitle") });
      compare.appendChild(zcIcon("external", "zc-btn-ico", "⧉"));
      compare.appendChild(document.createTextNode(zcPrsT("compare")));
      zcPrsTrack(compare, "click", function () {
        var url = zcPrsCompareUrl(s.form.head, s.form.base);
        zcPrsOpenExternal(url);
      });
      ops.appendChild(compare);
      footer.appendChild(ops);
      var dismiss = zcEl("button", { id: "zc-prs-dismiss", class: "zc-btn zc-btn-ghost zc-btn-icon zc-prs-close", type: "button", "aria-label": zcPrsT("close"), title: zcPrsT("close") });
      dismiss.appendChild(zcIcon("close", "zc-btn-ico", "×"));
      zcPrsTrack(dismiss, "click", zcPrsClose);
      footer.appendChild(dismiss);
      panel.appendChild(footer);
      /* Escape 关闭（参考右侧抽屉同级行为）；焦点落源分支首字段 */
      zcPrsTrack(panel, "keydown", function (ev) {
        if (ev && ev.key === "Escape") { zcPrsClose(); return; }
      });
      s.el = {
        head: headInput, base: baseInput, title: titleInput, body: bodyArea,
        checklist: ck, env: env, error: errorLine, exists: existsLine,
        auth: authBar, connect: null, submit: submit, submitText: submitText
      };
      return panel;
    }
    /* ---------- 打开／关闭／切换（data-zc-mode="new-pr" 与话题抽屉互斥）---------- */
    function zcPrsSetAppMode(on) {
      var app = document.getElementById("zc-app");
      if (!app) return;
      if (on) app.setAttribute("data-zc-mode", "new-pr");
      else if (app.getAttribute("data-zc-mode") === "new-pr") app.removeAttribute("data-zc-mode");
    }
    function zcPrsOpen() {
      var s = ZC_PR_SUBMIT;
      if (s.open) return true;
      /* 与话题抽屉互斥（参考 rightMode 三选一）：开着先关（openNewTopic 再点即关） */
      if (ZC.composer && typeof ZC.composer.mode === "function" && ZC.composer.mode() === "topic" &&
        typeof ZC.composer.openNewTopic === "function") {
        ZC.composer.openNewTopic();
      }
      if (!s.form) s.form = zcPrsDefaultForm();
      /* 当前登录时自动填 login: 前缀（只填一次：已有内容不动） */
      if (s.form.head === "") {
        var login = zcPrsLogin();
        if (login !== "") s.form.head = login + ":";
      }
      var app = document.getElementById("zc-app");
      if (!app) return false;
      var panel = zcPrsBuildPanel();
      var anchor = document.getElementById("zc-toast");
      if (anchor && anchor.parentNode === app) app.insertBefore(panel, anchor);
      else app.appendChild(panel);
      s.panel = panel;
      s.open = true;
      s.gen += 1;
      zcPrsSetAppMode(true);
      if (s.el && s.el.head && s.el.head.focus) s.el.head.focus();
      return true;
    }
    function zcPrsClose() {
      var s = ZC_PR_SUBMIT;
      if (!s.open) return;
      s.open = false;
      zcPrsSetAppMode(false);
      if (s.panel && s.panel.parentNode) s.panel.parentNode.removeChild(s.panel);
      s.panel = null;
      s.el = null;
      s.gen += 1;   /* 在途回包作废（迟到 settle 按 gen 丢弃） */
    }
    function zcPrsToggle() {
      if (ZC_PR_SUBMIT.open) zcPrsClose();
      else zcPrsOpen();
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcPrsMountStyle() {
      if (ZC_PR_SUBMIT.styleEl || !ZC_PR_SUBMIT_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-prs-style";
      el.textContent = ZC_PR_SUBMIT_CSS;
      document.head.appendChild(el);
      ZC_PR_SUBMIT.styleEl = el;
    }
    function zcPrsInit() {
      zcStrings(ZC_PR_SUBMIT_STRINGS);
      /* 接口面：open／close／toggle（52-chrome 的入口钮消费）＋isOpen／state（测试与诊断只读）。
         不提供任何绕过校验的写入口——提交只由面板按钮与授权重放驱动。 */
      ZC.prSubmit = {
        open: zcPrsOpen,
        close: zcPrsClose,
        toggle: zcPrsToggle,
        isOpen: function () { return ZC_PR_SUBMIT.open; },
        state: function () {
          var s = ZC_PR_SUBMIT;
          return {
            open: s.open, sending: s.sending,
            frozen: s.frozen !== null, replayed: s.replayed,
            form: s.form ? {
              head: s.form.head, base: s.form.base, title: s.form.title,
              body: s.form.body, checklist: s.form.checklist, env: s.form.env
            } : null
          };
        }
      };
    }
    function zcPrsMount() {
      zcPrsMountStyle();
    }
    function zcPrsUnmount() {
      var s = ZC_PR_SUBMIT;
      s.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      s.listeners = [];
      s.open = false;
      s.sending = false;
      s.frozen = null;
      s.replayed = false;
      s.form = null;
      s.el = null;
      s.gen += 1;
      zcPrsSetAppMode(false);
      if (s.panel && s.panel.parentNode) s.panel.parentNode.removeChild(s.panel);
      s.panel = null;
      if (s.styleEl && s.styleEl.parentNode) s.styleEl.parentNode.removeChild(s.styleEl);
      s.styleEl = null;
    }
    ZC.register("prSubmit", { init: zcPrsInit, mount: zcPrsMount, unmount: zcPrsUnmount });
