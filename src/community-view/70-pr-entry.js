    /* ---------- PR 入口（T071，排在 68-fg-sync 之后、71-reading 之前）----------
       展示面（SPEC2 §4.6：PR 入口块并入 OP 卡状态行）：PR 话题详情 OP 卡状态行左侧的
       紧凑数据块——变更规模（+增 −删 · N files · M commits，等宽小字）＋「查看变更」与
       同仓「比较页」两个小入口。基线/源分支不在此重复（OP 卡状态行的分支芯片已给
       head -> base），评审摘要保持数据面形状、展示面从简。
       数据面只有一条只读车道：community_pull_entry（契约 §6.2 增补；扩展侧 readThrough 缓存
       通道，按身份隔离缓存＋topic 车道，每次打开 PR 详情至多两笔请求：PR 详情＋reviews 一页
       per_page=100）——取数只由 ZC.detail.onRender 的渲染完成通知驱动（打开 PR 详情＝手势；
       issue 详情／详情关闭一律零调用），失败整块降级为状态行内的小字文案、绝不自动重试。
       链接固定目标：「查看变更」恒为常量＋正整数拼装的 …/pull/<n>/files，渲染前先复验逐字
       等于常量拼装结果；「比较页」仅当回包声明同仓（sameRepo）且两个 ref 通过本分片同款
       白名单复验、URL 逐字等于常量拼装结果时渲染——点击前再经 zcPrSafeUrl（与 59-detail 的
       zcDetailSafeUrl 同款前缀双重校验）才 openExternal，恰一次；跨仓 PR 只给「查看变更」。
       绝不使用 API 回包里的任何 URL 字段；分支名等服务端文本只经 textContent 渲染，零
       innerHTML。本分片零定时器、零观察器、零轮询、零存储接口；每次整版渲染先摘旧块再按
       最新状态重建（不在途时不发任何调用）；unmount 退订＋摘块＋摘样式，在途回包按代次丢弃。 */
    var ZC_PR_ENTRY = {
      gen: 0, issue: null, loading: false, entry: null, links: null, errKind: "", degraded: false,
      node: null, unsubRender: null, styleEl: null
    };
    var ZC_PR_ENTRY_REPO_SLUG = "ByteRax/zcode-token-usage-statusbar";
    /* 本仓库网页前缀：与 52-chrome／59-detail 同款拆串写法，源码不出现连续外链字面量 */
    var ZC_PR_ENTRY_WEB_PREFIX = "https:" + "//" + "github" + ".com/" + ZC_PR_ENTRY_REPO_SLUG + "/";
    var ZC_PR_ENTRY_STRINGS = {
      zh: {
        "pr.loading": "正在加载 PR 信息…",
        "pr.failed": "PR 信息加载失败",
        "pr.degraded": "网络异常，已展示缓存内容",
        "pr.changedFiles": "{count} files",
        "pr.commits": "{count} commits",
        "pr.files": "查看变更",
        "pr.files.title": "在本仓库网页查看该 PR 的文件变更",
        "pr.compare": "比较页",
        "pr.compare.title": "在本仓库网页比较基线分支与源分支"
      },
      en: {
        "pr.loading": "Loading PR details…",
        "pr.failed": "Failed to load PR details",
        "pr.degraded": "Network error; showing cached content",
        "pr.changedFiles": "{count} files",
        "pr.commits": "{count} commits",
        "pr.files": "View changes",
        "pr.files.title": "View this pull request's file changes on the repository site",
        "pr.compare": "Compare",
        "pr.compare.title": "Compare the base and head branches on the repository site"
      }
    };
    function zcPrT(key, vars) {
      return zcT("pr." + key, vars);
    }
    /* 错误文案按 kind（与 59-detail 同款铁律：不按 error 码区分断网与限流），复用 filters.kind.* 词族 */
    function zcPrKindText(kind) {
      return zcT(kind === "offline" || kind === "limited" || kind === "permission" ||
        kind === "server" || kind === "not_found" || kind === "bad_json" ? "filters.kind." + kind : "filters.kind.client");
    }
    /* 网页 URL 双重校验（与 59-detail 的 zcDetailSafeUrl 同款）：前缀必须由常量拼出的本仓库
     * 网页地址，另拒反斜杠、空白与控制字符；非串/空/超长一律 false。 */
    function zcPrSafeUrl(url) {
      if (typeof url !== "string" || url === "" || url.length > 2048) return false;
      if (url.indexOf(ZC_PR_ENTRY_WEB_PREFIX) !== 0) return false;
      if (url.indexOf("\\") >= 0) return false;
      if (/[\s\u0000-\u001f\u007f]/.test(url)) return false;
      return true;
    }
    function zcPrOpenExternal(url) {
      if (!zcPrSafeUrl(url)) return false;
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.openExternal !== "function") return false;
      bridge.openExternal({ href: url });
      return true;
    }
    /* ref 复验（与扩展侧 compareRefOk 同款）：白名单字符集 [A-Za-z0-9._/-] 1..255＋拒 ".."＋
     * 拒以 "-"／"." 开头（骨架守卫禁顶层正则字面量，内联在函数体里） */
    function zcPrRefOk(ref) {
      if (typeof ref !== "string" || !/^[A-Za-z0-9._\/-]{1,255}$/.test(ref)) return false;
      if (ref.indexOf("..") >= 0) return false;
      return ref.charAt(0) !== "-" && ref.charAt(0) !== ".";
    }
    /* 链接固定目标复验：「查看变更」逐字等于常量＋当前帖号拼装结果；「比较页」逐字等于
     * 常量＋过白名单的 base...head 拼装结果且回包声明同仓。任何一项不符即禁用／不渲染。 */
    function zcPrFilesOk(url) {
      if (ZC_PR_ENTRY.issue === null) return false;
      return url === ZC_PR_ENTRY_WEB_PREFIX + "pull/" + ZC_PR_ENTRY.issue + "/files";
    }
    function zcPrCompareOk(entry, url) {
      if (!entry || typeof entry !== "object" || entry.sameRepo !== true) return false;
      if (!zcPrRefOk(entry.baseRef) || !zcPrRefOk(entry.headRef)) return false;
      return url === ZC_PR_ENTRY_WEB_PREFIX + "compare/" + entry.baseRef + "..." + entry.headRef;
    }
    /* ---------- 块构建（零 innerHTML：动态文本一律 textNode／textContent）----------
       OP 卡状态行内的紧凑块：变更规模等宽小字＋两个小入口；loading/失败只占一行小字。 */
    function zcPrEntryNode() {
      var node = zcEl("span", { class: "zc-pr-entry" });
      if (ZC_PR_ENTRY.loading) {
        node.appendChild(zcEl("span", { class: "zc-pr-entry-note", role: "status", text: zcPrT("loading") }));
        return node;
      }
      if (ZC_PR_ENTRY.errKind !== "") {
        node.appendChild(zcEl("span", { class: "zc-pr-entry-err", text: zcPrT("failed") + "：" + zcPrKindText(ZC_PR_ENTRY.errKind) }));
        return node;
      }
      var entry = ZC_PR_ENTRY.entry;
      if (!entry || typeof entry !== "object") return node;   /* 无数据：空壳块（正常链路不会到达） */
      var diff = [];
      if (typeof entry.additions === "number" && typeof entry.deletions === "number") {
        var adds = zcEl("span", { class: "zc-pr-diff-add", text: "+" + entry.additions });
        var dels = zcEl("span", { class: "zc-pr-diff-del", text: "−" + entry.deletions });
        node.appendChild(adds);
        node.appendChild(dels);
      }
      if (typeof entry.changedFiles === "number") diff[diff.length] = zcPrT("changedFiles", { count: entry.changedFiles });
      if (typeof entry.commits === "number") diff[diff.length] = zcPrT("commits", { count: entry.commits });
      if (diff.length > 0) {
        node.appendChild(zcEl("span", { class: "zc-pr-diff-files", text: diff.join(" · ") }));
      }
      var actions = zcEl("span", { class: "zc-pr-entry-actions" });
      var links = ZC_PR_ENTRY.links !== null && typeof ZC_PR_ENTRY.links === "object" ? ZC_PR_ENTRY.links : null;
      var filesUrl = links !== null && typeof links.files === "string" ? links.files : null;
      var filesBtn = zcEl("button", {
        id: "zc-pr-files", class: "zc-btn zc-pr-entry-link", type: "button",
        "aria-label": zcPrT("files.title"), title: zcPrT("files.title")
      });
      filesBtn.appendChild(document.createTextNode(zcPrT("files")));
      if (filesUrl === null || !zcPrSafeUrl(filesUrl) || !zcPrFilesOk(filesUrl)) filesBtn.disabled = true;   /* 前缀不符或目标漂移：禁用零调用 */
      filesBtn.addEventListener("click", function () {
        /* 点击时再验一次前缀与固定目标（被篡改的回包 URL 即使渲染也出不去） */
        if (filesUrl !== null && zcPrSafeUrl(filesUrl) && zcPrFilesOk(filesUrl)) zcPrOpenExternal(filesUrl);
      });
      actions.appendChild(filesBtn);
      var compareUrl = links !== null && typeof links.compare === "string" ? links.compare : null;
      /* 比较页：仅同仓＋双 ref 过白名单＋URL 逐字等于常量拼装结果才渲染；跨仓 PR 只有「查看变更」 */
      if (compareUrl !== null && zcPrCompareOk(entry, compareUrl) && zcPrSafeUrl(compareUrl)) {
        var compareBtn = zcEl("button", {
          id: "zc-pr-compare", class: "zc-btn zc-pr-entry-link", type: "button",
          "aria-label": zcPrT("compare.title"), title: zcPrT("compare.title")
        });
        compareBtn.appendChild(document.createTextNode(zcPrT("compare")));
        compareBtn.addEventListener("click", function () {
          if (compareUrl !== null && zcPrCompareOk(entry, compareUrl) && zcPrSafeUrl(compareUrl)) zcPrOpenExternal(compareUrl);
        });
        actions.appendChild(compareBtn);
      }
      node.appendChild(actions);
      if (ZC_PR_ENTRY.degraded) node.appendChild(zcEl("span", { class: "zc-pr-entry-note", text: zcPrT("degraded") }));
      return node;
    }
    /* ---------- 挂载／摘除与重画（每次整版渲染先摘旧块，绝不在文档里留两份）---------- */
    function zcPrDetach() {
      var node = ZC_PR_ENTRY.node;
      ZC_PR_ENTRY.node = null;
      if (node && node.parentNode) node.parentNode.removeChild(node);
    }
    function zcPrAttach(container) {
      var slot = container.querySelector(".zc-pr-slot");
      if (slot === null || typeof slot.appendChild !== "function") return;
      var node = zcPrEntryNode();
      slot.appendChild(node);   /* OP 卡状态行左侧的 PR 数据块（59 分片留的挂点） */
      ZC_PR_ENTRY.node = node;
    }
    function zcPrPaint() {
      var container = document.getElementById("zc-detail");
      if (!container) return;
      zcPrDetach();
      zcPrAttach(container);
    }
    /* ---------- 渲染完成通知（ZC.detail.onRender；只有 PR 话题驱动取数）---------- */
    function zcPrOnRender(payload) {
      var p = payload && typeof payload === "object" ? payload : {};
      var container = p.container;
      var topic = p.topic && typeof p.topic === "object" ? p.topic : null;
      zcPrDetach();
      if (topic === null || topic.kind !== "pull") {
        if (topic === null) {   /* 详情关闭／加载中／出错：复位并作废在途回包（不翻错误） */
          ZC_PR_ENTRY.gen += 1;
          ZC_PR_ENTRY.issue = null;
          ZC_PR_ENTRY.loading = false;
          ZC_PR_ENTRY.entry = null;
          ZC_PR_ENTRY.links = null;
          ZC_PR_ENTRY.errKind = "";
          ZC_PR_ENTRY.degraded = false;
        }
        return;
      }
      var issue = typeof topic.number === "number" && topic.number > 0 ? topic.number : null;
      if (issue === null || !container) return;
      if (ZC_PR_ENTRY.issue !== issue) {   /* 切到新 PR：打开详情＝手势，只有这里发起取数 */
        ZC_PR_ENTRY.gen += 1;
        ZC_PR_ENTRY.issue = issue;
        ZC_PR_ENTRY.loading = true;
        ZC_PR_ENTRY.entry = null;
        ZC_PR_ENTRY.links = null;
        ZC_PR_ENTRY.errKind = "";
        ZC_PR_ENTRY.degraded = false;
        zcPrLoad(issue);
      }
      zcPrAttach(container);
    }
    /* ---------- 取数（单车道单在途；迟到旧帖回包按代次丢弃；cancelled 静默）---------- */
    function zcPrLoad(issue) {
      var gen = ZC_PR_ENTRY.gen;
      var pending;
      try {
        pending = ZC.api.call("community_pull_entry", { issue: issue });
      } catch (e) {
        ZC_PR_ENTRY.loading = false;
        ZC_PR_ENTRY.errKind = e && typeof e.code === "string" && e.code === "unsupported" ? "client" : "offline";
        zcPrPaint();
        return;
      }
      pending.then(function (res) {
        if (gen !== ZC_PR_ENTRY.gen || ZC_PR_ENTRY.issue !== issue) return;   /* 迟到旧帖回包：丢弃 */
        if (res && res.ok) {
          var data = res.data && typeof res.data === "object" ? res.data : {};
          ZC_PR_ENTRY.entry = data.entry !== null && data.entry !== undefined && typeof data.entry === "object" ? data.entry : null;
          ZC_PR_ENTRY.links = data.links !== null && data.links !== undefined && typeof data.links === "object" ? data.links : null;
          ZC_PR_ENTRY.loading = false;
          ZC_PR_ENTRY.errKind = "";
          ZC_PR_ENTRY.degraded = data.degraded !== undefined && data.degraded !== null;
          if (ZC_PR_ENTRY.entry === null) ZC_PR_ENTRY.errKind = "bad_json";   /* 缺 entry 的畸形回包按失败收口 */
          zcPrPaint();
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        if (code === "cancelled") return;   /* 静默：保持在途前的状态，不提示 */
        ZC_PR_ENTRY.loading = false;
        ZC_PR_ENTRY.errKind = res && res.data && typeof res.data.kind === "string" ? res.data.kind : "client";
        zcPrPaint();
      }, function () {
        if (gen !== ZC_PR_ENTRY.gen || ZC_PR_ENTRY.issue !== issue) return;
        ZC_PR_ENTRY.loading = false;
        ZC_PR_ENTRY.errKind = "offline";
        zcPrPaint();
      });
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcPrEntryMountStyle() {
      if (ZC_PR_ENTRY.styleEl || !ZC_PR_ENTRY_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-pr-entry-style";
      el.textContent = ZC_PR_ENTRY_CSS;
      document.head.appendChild(el);
      ZC_PR_ENTRY.styleEl = el;
    }
    function zcPrEntryMount() {
      zcPrEntryMountStyle();
      if (ZC.detail && typeof ZC.detail.onRender === "function") {
        ZC_PR_ENTRY.unsubRender = ZC.detail.onRender(zcPrOnRender);
      }
      /* 订阅前的既有渲染拿不到通知：按当前详情快照补一次同步（详情未开则零动作零调用） */
      var snapshot = ZC.detail && typeof ZC.detail.state === "function" ? ZC.detail.state() : null;
      if (snapshot !== null && snapshot.topic !== null && snapshot.topic !== undefined) {
        zcPrOnRender({ container: document.getElementById("zc-detail"), topic: snapshot.topic });
      }
    }
    function zcPrEntryUnmount() {
      if (ZC_PR_ENTRY.unsubRender) { ZC_PR_ENTRY.unsubRender(); ZC_PR_ENTRY.unsubRender = null; }
      zcPrDetach();
      ZC_PR_ENTRY.gen += 1;   /* 在途回包作废 */
      ZC_PR_ENTRY.issue = null;
      ZC_PR_ENTRY.loading = false;
      ZC_PR_ENTRY.entry = null;
      ZC_PR_ENTRY.links = null;
      ZC_PR_ENTRY.errKind = "";
      ZC_PR_ENTRY.degraded = false;
      if (ZC_PR_ENTRY.styleEl && ZC_PR_ENTRY.styleEl.parentNode) ZC_PR_ENTRY.styleEl.parentNode.removeChild(ZC_PR_ENTRY.styleEl);
      ZC_PR_ENTRY.styleEl = null;
    }
    function zcPrEntryInit() {
      zcStrings(ZC_PR_ENTRY_STRINGS);
      /* 接口面：state() 只读快照（issue／loading／errKind／entry／links／degraded／subscribed），
       * 供测试与后续消费；不提供任何写入口——取数只由详情渲染完成通知驱动。 */
      ZC.pullEntry = {
        state: function () {
          return {
            issue: ZC_PR_ENTRY.issue, loading: ZC_PR_ENTRY.loading, errKind: ZC_PR_ENTRY.errKind,
            entry: ZC_PR_ENTRY.entry, links: ZC_PR_ENTRY.links, degraded: ZC_PR_ENTRY.degraded,
            subscribed: ZC_PR_ENTRY.unsubRender !== null
          };
        }
      };
    }
    ZC.register("pullEntry", { init: zcPrEntryInit, mount: zcPrEntryMount, unmount: zcPrEntryUnmount });
