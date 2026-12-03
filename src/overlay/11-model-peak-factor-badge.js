    /* ---------- v480 模型选择器峰谷倍率徽标（specs/model-peak-factor-badge.md）----------
     * BigModel/GLM Coding Plan 套餐的模型行右缘显示当前时段额度消耗倍率（单值，title 带
     * 双档）。口径单一来源=桌面快照 peak.glm_plan 段（token_pricing 现算，specs/
     * peak-valley-time.md），本段零时段规则；段缺失（旧 Python/非桌面链/中继 lean/远端）
     * 整体静默。弹层每次打开全新挂载、行由 React 管理且会复用（title 整套换）——DOM 存在
     * 性幂等 + 每趟原位更新文本/title，复用 body hcObserver（即时）与 heavy（600ms 兜底）
     * 双触发，不新增监听器；弹层关闭徽标随宿主 DOM 销毁，dispose 零新增。
     * 非对称多实例语义：行级门控不过的实例对该行整体 no-op（绝不摘除）——多分栏多实例
     * 并发扫描同一弹层，非 GLM 实例不得扯掉 GLM 实例刚挂的徽标；摘除只由门控通过者按
     * 数据失配驱动（行级门控取自行上属性时各实例判定一致，pane 回退路径才需要本规则）。
     * 引擎锚点（ZCode 4.0.0 app.asar 静态取证，引擎改版则静默失效）：模型行 testid=
     * chat-model-select-item-<providerId>/<模型名>（providerMenu 为原生 button、普通下拉
     * 为 Radix div，故不用元素限定）；分组容器带 data-model-provider-key=
     * "registry-provider:<providerId>"（编码套餐账号的 providerId 即 quota 链 account: id）；
     * 选中 ✓ 为 absolute right-2（pr-8 padding 区），徽标以文档流追加在行内徽标容器
     * （span.flex-1）末尾、margin-left:auto，右缘止于内容区与之零重叠。
     * v575 闲时任务弹窗静默：宿主 offPeak 建/编任务弹窗（[data-testid="offpeak-edit-view"]，
     * 4.1.2 app.asar 取证）的模型选择器复用同批行 testid，但任务在闲时才运行、建/编时刻的
     * 高峰横幅与当期倍率不成立——行级新门 zuPeakOffPeakSuppressed 经弹层 aria-labelledby
     * 回查触发器判定；回查失败按原行为注入（引擎改版静默失效原则不变）。 */
    var ZU_PEAK_ROW_SEL = '[data-testid^="chat-model-select-item-"]';
    var ZU_PEAK_DOC_URL = "https://docs.bigmodel.cn/cn/coding-plan/notice/usage-revision#%E4%B8%89%E3%80%81%E5%8E%86%E5%8F%B2%E5%A5%97%E9%A4%90%E7%94%A8%E9%87%8F%E8%AF%B4%E6%98%8E%E5%A4%87%E6%9F%A5";
    var ZU_PEAK_V3_DOC_URL = "https://docs.bigmodel.cn/cn/coding-plan/overview#%E7%A7%AF%E5%88%86%E6%8A%B5%E6%89%A3%E8%AE%A1%E7%AE%97%E6%96%B9%E5%BC%8F";
    function zuPeakOpenDoc(url) {
      var target = url || ZU_PEAK_DOC_URL;
      try {
        var zc = typeof window !== "undefined" && window.zcode;
        if (zc && typeof zc.openExternal === "function") zc.openExternal(target);
        else if (typeof window !== "undefined" && typeof window.open === "function") window.open(target, "_blank", "noopener");
      } catch (e) { }
    }
    function zuPeakPlanVersion(pid) {
      /* 区分套餐版本（V1/V2/V3/team）：team 从 providerId 判定；个人套餐读 quota 订阅元数据 */
      var p = String(pid || "").toLowerCase();
      if (p.indexOf("team") !== -1) return "team";
      var q = null;
      try {
        var qa = state.data && state.data.quota;
        if (qa && qa.sources) {
          var sid = p.indexOf("bigmodel") !== -1 ? "bigmodel" : (p.indexOf("zai") !== -1 ? "zai" : "");
          if (sid && qa.sources[sid]) q = qa.sources[sid];
        } else if (qa) {
          q = qa;
        }
      } catch (e) { }
      var ver = q && q.plan && typeof q.plan.version === "string" ? q.plan.version.trim().toUpperCase() : "";
      return (ver === "V1" || ver === "V2" || ver === "V3") ? ver : "";
    }
    function zuPeakResolveFactors(seg, ver) {
      /* v545：配置钉代际（pricing.peak_plan_version → 快照 version_override）优先于订阅
       * 元数据；team 判定来自 providerId 结构，不被钉值覆盖。 */
      var ov = seg && typeof seg.version_override === "string" ? seg.version_override.trim().toUpperCase() : "";
      if ((ov === "V2" || ov === "V3") && ver !== "team") ver = ov;
      if (ver === "V1" || ver === "V2" || ver === "team") {
        return { skip: false, factors: seg.factors, isV3: false,
          label: ver === "team" ? "团队套餐倍率" : ver + " 套餐倍率" };
      }
      if (ver === "V3") {
        return (seg.factors_v3 && seg.factors_v3.length)
          ? { skip: false, factors: seg.factors_v3, isV3: true, label: "V3 积分倍率" }
          : { skip: true, factors: null, isV3: true, label: "" };
      }
      /* v545：版本未知默认按 V2 历史套餐口径——显示 1× 实际烧 3× 会误导用卡，宁可高估；
       * 标签保持中性「额度消耗倍率」；旧 Python 段内无 factors 才回退 factors_v3。 */
      if (seg.factors && seg.factors.length) {
        return { skip: false, factors: seg.factors, isV3: false, label: "额度消耗倍率" };
      }
      return { skip: false, factors: seg.factors_v3, isV3: true, label: "V3 积分倍率" };
    }
    function zuPeakProviderOf(row) {
      /* 行级供应商 id：祖先分组键（剥 registry-provider: 前缀）→ testid value 首段 → null */
      try {
        var g = row.closest ? row.closest("[data-model-provider-key]") : null;
        if (g) {
          var k = String(g.getAttribute("data-model-provider-key") || "");
          if (k.indexOf("registry-provider:") === 0) k = k.slice(18);
          if (k) return k;
        }
      } catch (e) { }
      try {
        var tid = String(row.getAttribute("data-testid") || "");
        if (tid.indexOf("chat-model-select-item-") === 0) {
          var v = tid.slice(23), slash = v.indexOf("/");   // 前缀恰 23 字符，勿差一
          if (slash > 0) return v.slice(0, slash);
          var lastColon = v.lastIndexOf(":");   // ZCode 4.0: custom:account%3A<id>:<model>
          if (lastColon > 0) {
            var rawPid = v.slice(0, lastColon);
            if (rawPid.indexOf("custom:") === 0) rawPid = rawPid.slice(7);
            try { return decodeURIComponent(rawPid); } catch (e2) { return rawPid; }
          }
        }
      } catch (e) { }
      return null;
    }
    function zuPeakFamilyOk(pid) {
      /* GLM 编码计划族：quota 链 account: id + bigmodel/zai 族 + coding-plan（start-plan 无官方系数，排除） */
      if (!pid) return false;
      pid = String(pid).toLowerCase();
      return pid.indexOf("account:") === 0 && pid.indexOf("-coding-plan") !== -1 &&
             (pid.indexOf("bigmodel") !== -1 || pid.indexOf("zai") !== -1);
    }
    function zuPeakOffPeakSuppressed(row) {
      /* v575 闲时任务弹窗静默（specs/model-peak-factor-badge.md「闲时任务弹窗静默」）：
       * offPeak 建/编弹窗的模型选择器复用同一批行 testid，但任务在闲时才运行，建/编时刻的
       * 高峰横幅与当期倍率不成立——行所在弹层（role=menu）经 Radix aria-labelledby 回查
       * 触发器节点，触发器落在弹窗根 [data-testid="offpeak-edit-view"] 内则整行跳过（不挂
       * 徽标、不入 firstOkRow 横条锚选）。弹层本体被 portal 到 body、不在弹窗子树内，触发器
       * 回查是唯一区分链；任一环失败（引擎改版/非 Radix 菜单/无 aria-labelledby）按原行为
       * 注入，与引擎锚点同一「改版则静默失效」原则。 */
      try {
        if (!row || typeof row.closest !== "function") return false;
        var menu = row.closest('[role="menu"]');
        if (!menu || typeof menu.getAttribute !== "function") return false;
        var labelId = menu.getAttribute("aria-labelledby");
        if (!labelId || typeof document.getElementById !== "function") return false;
        /* ARIA 允许 aria-labelledby 空格分隔多个 id（Radix 只写一个，这里按规范全查）；
         * 任一枚触发器落在弹窗根内即抑制 */
        var ids = String(labelId).split(/\s+/);
        for (var i = 0; i < ids.length; i++) {
          if (!ids[i]) continue;
          var trig = document.getElementById(ids[i]);
          if (!trig || typeof trig.closest !== "function") continue;
          if (trig.closest('[data-testid="offpeak-edit-view"]')) return true;
        }
        return false;
      } catch (e) { return false; }
    }
    function zuPeakModelName(row) {
      /* 模型名：testid value 首个 / 后段（结构化，registry 模型 name=modelId）→ 首 span
       * title → 首个非徽标 span 的文本。不回退整行 textContent——徽标自身的「N.NN×」
       * 会混入名字造成「挂上→匹配失败摘除→再挂上」振荡。畸形输入安全退化为不命中 */
      try {
        var tid = String(row.getAttribute("data-testid") || "");
        if (tid.indexOf("chat-model-select-item-") === 0) {
          var slash = tid.indexOf("/", 23);   // 前缀恰 23 字符，勿差一
          if (slash > 0) return tid.slice(slash + 1);
          var lastColon = tid.lastIndexOf(":");   // ZCode 4.0: custom:account%3A<id>:<model>
          if (lastColon > 23) return tid.slice(lastColon + 1);
        }
      } catch (e) { }
      try {
        var spans = row.querySelectorAll("span");
        var leafTxt = "";
        for (var i = 0; i < spans.length; i++) {
          var sp = spans[i];
          if (sp.getAttribute("data-zusage-peak") || sp.getAttribute("data-model-input-capability")) continue;
          var t = sp.getAttribute("title");
          if (t) return t;
          if (!leafTxt && (!sp.children || !sp.children.length)) {
            var txt = sp.textContent;
            if (txt) leafTxt = String(txt);
          }
        }
        if (leafTxt) return leafTxt;
      } catch (e) { }
      return "";
    }
    function zuPeakMatchFactor(name, factors) {
      /* 精确等值匹配（小写），与 token_pricing.glm_plan_peak_factor 同语义——不用子串，
       * 防 GLM-5.3-FlashX 误命中 GLM-5.3-Flash（未收录模型必须不显示） */
      var n = String(name || "").toLowerCase();
      for (var i = 0; i < factors.length; i++) {
        if (String(factors[i] && factors[i][0] || "").toLowerCase() === n) return factors[i];
      }
      return null;
    }
    function zuPeakFormat(n) {
      /* 恒两位小数（2.00×/0.67×/1.00×）+ tabular-nums：各行数值成列对齐（维护者参考图样式），
       * 尾零裁剪会让左缘参差（2×/3×/1.2x 宽窄不一，真机反馈「丑陋」） */
      var v = Number(n);
      return (isFinite(v) ? v.toFixed(2) : "") + "×";
    }
    function zuPeakBannerAnchor(firstOkRow) {
      var list = null;
      try {
        if (typeof document.querySelector === "function") list = document.querySelector("[data-composer-model-list]");
      } catch (e) { }
      if (list && list.parentNode) return { parent: list.parentNode, before: list };
      if (firstOkRow && firstOkRow.parentNode && firstOkRow.parentNode !== firstOkRow) {
        return { parent: firstOkRow.parentNode, before: firstOkRow };
      }
      return null;
    }
    var ZU_PEAK_TITLE = "当前为高峰期 · 高峰时段：周一至五 14:00–18:00（北京时间），其余时段及周末为非高峰";
    var ZU_PEAK_TITLE_EXPIRED = "当前为高峰期 · 倒计时已到点，正在等待新快照更新";
    var ZU_PEAK_TITLE_NO_TIME = "当前为高峰期 · 倒计时时间暂不可用（高峰时段：周一至五 14:00–18:00 北京时间）";
    var zuPeakBannerShown = false;   // 本实例建过/接手过横条：缺段降级路径只在 true 时查 DOM（旧页零查询）
    function zuPeakCountdown(nextChangeAtSec, nowMs) {
      /* 横条倒计时投影（specs/model-peak-factor-badge.md「横条倒计时状态机」）：只消费快照
       * next_change_at（epoch 秒）与调用方墙钟，按绝对目标时刻重算、不做 remaining-- 递减。
       * 非法 / 数量级异常（如误传毫秒）一律 unavailable——宁可隐藏数字，也不伪造「已进入
       * 非高峰」或渲染 NaN / 负值。返回值只喂展示层，不改 is_peak、不改倍率。
       *   countdown = 未到点（ceil 秒，上限 99:59:59）/ expired = 已到点等新帧 / unavailable */
      if (typeof nextChangeAtSec !== "number" || !isFinite(nextChangeAtSec) ||
          Math.floor(nextChangeAtSec) !== nextChangeAtSec || nextChangeAtSec <= 0 ||
          typeof nowMs !== "number" || !isFinite(nowMs)) return { kind: "unavailable", text: "" };
      var delta = nextChangeAtSec * 1000 - nowMs;
      if (!isFinite(delta)) return { kind: "unavailable", text: "" };
      if (delta <= 0) return { kind: "expired", text: "" };
      var n = Math.ceil(delta / 1000);
      if (!isFinite(n) || n > 359999) return { kind: "unavailable", text: "" };   // UI 上限 99:59:59
      var pad = function (x) { return (x < 10 ? "0" : "") + x; };
      return { kind: "countdown", text: pad(Math.floor(n / 3600)) + ":" + pad(Math.floor(n / 60) % 60) + ":" + pad(n % 60) };
    }
    function zuPeakBannerBuild(banner, docUrl) {
      /* 建横条（只在这里建节点）：子序固定 [左段, 右段容器, .zu-peak-pop]，气泡恒为末子 */
      banner.__zuPeakDocUrl = docUrl;
      banner.setAttribute("data-zusage-peak-banner", "1");
      banner.setAttribute("tabindex", "0");
      banner.className = "zu-peak-banner";
      banner.setAttribute("title", ZU_PEAK_TITLE);
      var lead = document.createElement("span");
      lead.className = "zu-peak-banner-lead";
      lead.textContent = "⚡ 当前为高峰期";
      var right = document.createElement("span");
      right.className = "zu-peak-banner-right";
      var count = document.createElement("span");
      count.className = "zu-peak-count";
      var tail = document.createElement("span");
      tail.className = "zu-peak-banner-sub";
      tail.textContent = "后进入错峰折扣";
      var tailShort = document.createElement("span");
      tailShort.className = "zu-peak-banner-sub2";
      tailShort.textContent = "后错峰";
      var wait = document.createElement("span");
      wait.className = "zu-peak-wait";
      wait.textContent = "等待更新";
      wait.hidden = true;
      right.appendChild(count);
      right.appendChild(tail);
      right.appendChild(tailShort);
      right.appendChild(wait);
      var pop = document.createElement("div");
      pop.className = "zu-peak-pop";
      var popT = document.createElement("div");
      popT.className = "zu-peak-pop-t";
      popT.textContent = "当前处于高峰期";
      var popM = document.createElement("div");
      popM.textContent = "高峰时段：周一至周五 14:00–18:00（北京时间）";
      var popS = document.createElement("div");
      popS.className = "zu-peak-pop-s";
      popS.textContent = "其余时段及周末全天为非高峰，按低档倍率消耗额度。";
      var popLink = document.createElement("span");
      popLink.className = "zu-peak-pop-link";
      popLink.setAttribute("role", "link");
      popLink.setAttribute("tabindex", "0");
      popLink.setAttribute("data-zusage-peak-doc", "1");
      popLink.textContent = "来源：BigModel 官方套餐用量说明 ↗";
      if (typeof popLink.addEventListener === "function") {
        var stopEvt = function (e) {
          if (e && e.stopPropagation) e.stopPropagation();
          if (e && e.preventDefault) e.preventDefault();
        };
        popLink.addEventListener("pointerdown", stopEvt);
        popLink.addEventListener("mousedown", stopEvt);
        popLink.addEventListener("click", function (e) { stopEvt(e); zuPeakOpenDoc(banner.__zuPeakDocUrl); });
        popLink.addEventListener("keydown", function (e) {
          if (e && (e.key === "Enter" || e.key === " ")) { stopEvt(e); zuPeakOpenDoc(banner.__zuPeakDocUrl); }
        });
      }
      pop.appendChild(popT);
      pop.appendChild(popM);
      pop.appendChild(popS);
      pop.appendChild(popLink);
      banner.appendChild(lead);
      banner.appendChild(right);
      banner.appendChild(pop);
      banner.__zuPeakLead = lead;
      banner.__zuPeakRight = right;
      banner.__zuPeakCount = count;
      banner.__zuPeakTail = tail;
      banner.__zuPeakTailShort = tailShort;
      banner.__zuPeakWait = wait;
      return banner;
    }
    function zuPeakBannerRender(banner, nextChangeAt, nowMs) {
      /* 每拍只改变化项：同秒同态零 DOM 写；数字只在秒变化时写同一节点（不重建） */
      var st = zuPeakCountdown(nextChangeAt, nowMs);
      var show = st.kind === "countdown";
      var expired = st.kind === "expired";
      var leadTxt = expired ? "⚡ 时段更新中" : "⚡ 当前为高峰期";
      var countTxt = show ? st.text : "";
      if (banner.__zuPeakLead.textContent !== leadTxt) banner.__zuPeakLead.textContent = leadTxt;
      if (banner.__zuPeakCount.textContent !== countTxt) banner.__zuPeakCount.textContent = countTxt;
      /* hidden 用 CSS !important 兜住（右段容器自带 display:inline-flex，UA 的 [hidden] 会被压掉） */
      if (banner.__zuPeakCount.hidden !== !show) banner.__zuPeakCount.hidden = !show;
      if (banner.__zuPeakTail.hidden !== !show) banner.__zuPeakTail.hidden = !show;
      if (banner.__zuPeakTailShort.hidden !== !show) banner.__zuPeakTailShort.hidden = !show;
      if (banner.__zuPeakWait.hidden !== !expired) banner.__zuPeakWait.hidden = !expired;
      if (banner.__zuPeakRight.hidden !== (st.kind === "unavailable")) banner.__zuPeakRight.hidden = st.kind === "unavailable";
      var title = expired ? ZU_PEAK_TITLE_EXPIRED : (st.kind === "unavailable" ? ZU_PEAK_TITLE_NO_TIME : ZU_PEAK_TITLE);
      if (banner.getAttribute("title") !== title) banner.setAttribute("title", title);
    }
    function syncModelPeakBanner(isPeak, firstOkRow, isV3, nextChangeAt) {
      var existing = null;
      try {
        if (typeof document.querySelector === "function") existing = document.querySelector("[data-zusage-peak-banner]");
      } catch (e) { }
      if (!isPeak) {
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        zuPeakBannerShown = false;
        return;
      }
      var docUrl = isV3 ? ZU_PEAK_V3_DOC_URL : ZU_PEAK_DOC_URL;
      var anchor = zuPeakBannerAnchor(firstOkRow);
      if (!anchor || !anchor.parent || typeof anchor.parent.insertBefore !== "function") return;
      /* 复用分支也必须走统一渲染——否则倒计时停在建条那一刻（v546 前这里只更新 docUrl 就 return） */
      var banner = (existing && existing.isConnected && existing.parentNode === anchor.parent &&
                    existing.__zuPeakCount && existing.__zuPeakRight) ? existing : null;
      if (banner) banner.__zuPeakDocUrl = docUrl;
      if (existing && existing !== banner && existing.parentNode) existing.parentNode.removeChild(existing);
      if (!banner) banner = zuPeakBannerBuild(document.createElement("div"), docUrl);
      zuPeakBannerRender(banner, nextChangeAt, Date.now());
      if (banner.parentNode !== anchor.parent) {
        try { anchor.parent.insertBefore(banner, anchor.before); } catch (e) { }
      }
      zuPeakBannerShown = true;
    }
    function syncModelPeakBadges() {
      if (inactive()) return;
      var seg = null;
      try { seg = state.data && state.data.peak && state.data.peak.glm_plan; } catch (e) { }
      if (!seg) {
        /* 快照整体失去 peak 段（旧 Python / 段构造异常）：已挂横条就地降级为 S3「时间暂不可用」，
         * 不让倒计时冻结在旧读数上误导用户。降级只改展示：不动 __zuPeakDocUrl（V3 用户的来源
         * 链接仍指现行文档）、不换节点；本实例从没建过横条时零查询直接退出。 */
        if (!zuPeakBannerShown) return;
        var staleBanner = null;
        try { staleBanner = document.querySelector("[data-zusage-peak-banner]"); } catch (e) { }
        if (!staleBanner) { zuPeakBannerShown = false; return; }   // 已被宿主/别处摘除
        if (staleBanner.__zuPeakLead && staleBanner.__zuPeakRight) {
          zuPeakBannerRender(staleBanner, null, Date.now());
        } else {
          /* 旧代节点缺子引用：走一次完整重建（anchor 用首条模型行兜底，不依赖列表容器）；
           * 兜底行同样过闲时弹窗门，避免把横条重锚到被抑制的 offPeak 行 */
          var fallbackRow = null;
          try {
            var rr = document.querySelectorAll(ZU_PEAK_ROW_SEL);
            for (var ri = 0; rr && ri < rr.length; ri++) {
              if (!zuPeakOffPeakSuppressed(rr[ri])) { fallbackRow = rr[ri]; break; }
            }
          } catch (e) { }
          syncModelPeakBanner(true, fallbackRow, false, null);
        }
        return;
      }
      if ((!seg.factors || !seg.factors.length) && (!seg.factors_v3 || !seg.factors_v3.length)) return;   // 段内系数缺失：不猜版本、不动横条
      var rows = null;
      try { rows = document.querySelectorAll(ZU_PEAK_ROW_SEL); } catch (e) { return; }
      if (!rows || !rows.length) return;   // 弹层未开：一次查询早退
      var paneOk = null;   // 惰性：行级判定不出供应商时才询本 pane 身份
      var panePid = "";
      var firstOkRow = null;
      var bannerV3 = false;
      var hasV1Skip = false;
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (zuPeakOffPeakSuppressed(row)) {
          /* 闲时任务弹窗：当期高峰信息不成立（v575）。本行/本弹层里若有上一代（热重载发生在
           * 弹窗打开中）残留的徽标与横条，就地摘除——被抑制的行归全体实例一致判定，摘除不违背
           * 「非对称多实例」规则（那条只约束门控不过的实例不去动别人的行） */
          try {
            var staleBadge = row.querySelector("[data-zusage-peak]");
            if (staleBadge && staleBadge.parentNode) staleBadge.parentNode.removeChild(staleBadge);
          } catch (e) { }
          try {
            var staleMenu = row.closest('[role="menu"]');
            var staleBar = (staleMenu && typeof staleMenu.querySelector === "function")
              ? staleMenu.querySelector("[data-zusage-peak-banner]") : null;
            if (staleBar && staleBar.parentNode) staleBar.parentNode.removeChild(staleBar);
          } catch (e) { }
          continue;
        }
        var pid = zuPeakProviderOf(row);
        var ok = zuPeakFamilyOk(pid);
        if (!ok && pid == null) {
          if (paneOk === null) {
            try { panePid = effectiveQuotaProvider() || ""; } catch (e) { }
            paneOk = zuPeakFamilyOk(panePid);
          }
          ok = paneOk;
          if (ok) pid = panePid;
        }
        if (!ok) continue;   // 非对称 no-op：绝不摘除（防多实例互踩）
        var resolved = zuPeakResolveFactors(seg, zuPeakPlanVersion(pid));
        var badge = null;
        try { badge = row.querySelector("[data-zusage-peak]"); } catch (e) { }
        if (resolved.skip || !resolved.factors || !resolved.factors.length) {
          if (badge && badge.parentNode) badge.parentNode.removeChild(badge);
          hasV1Skip = true;
          continue;
        }
        if (!firstOkRow) { firstOkRow = row; bannerV3 = resolved.isV3; }
        var pair = null;
        var name = "";
        try { name = String(zuPeakModelName(row) || "").toLowerCase(); } catch (e) { }
        if (name) pair = zuPeakMatchFactor(name, resolved.factors);
        if (!pair) {
          if (badge && badge.parentNode) badge.parentNode.removeChild(badge);
          continue;
        }
        var val = seg.is_peak ? pair[2] : pair[1];
        var txt = zuPeakFormat(val);
        var promoNote = (seg.flash_promo && name === "glm-5.3-flash") ? "，含 11.24–12.24 限时 5 折" : "";
        var tip = "高峰 " + zuPeakFormat(pair[2]) + " · 非高峰 " + zuPeakFormat(pair[1]) +
                  "（" + resolved.label + promoNote + "，高峰：周一至五 14:00–18:00）";
        /* 挂点=行内徽标容器（span.flex-1，视觉徽标所在）；无则退化整行末尾 */
        var cont = row;
        try {
          for (var j = 0; j < row.children.length; j++) {
            var c = row.children[j];
            if (c.tagName === "SPAN" && (" " + c.className + " ").indexOf(" flex-1 ") !== -1) { cont = c; break; }
          }
        } catch (e) { }
        if (!badge || !badge.isConnected || badge.parentNode !== cont) {
          if (badge && badge.parentNode) badge.parentNode.removeChild(badge);
          badge = document.createElement("span");
          badge.setAttribute("data-zusage-peak", "1");
          /* 弱化小字贴行右缘；不加 pointer-events-none——title 悬停要生效 */
          badge.style.cssText = "margin-left:auto;flex:0 0 auto;padding-right:6px;" +
            "font-variant-numeric:tabular-nums;" +   /* 同字号随行（不再 -2px 缩小）、等宽数字成列，弱化灰 */
            "color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));white-space:nowrap;";
          try { cont.appendChild(badge); } catch (e) { continue; }
        }
        var peakColor = seg.is_peak ? "var(--zu-ui-c-warning,var(--color-warning,#d97706))" : "var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))";
        var peakWeight = seg.is_peak ? "500" : "400";
        if (badge.style.color !== peakColor) badge.style.color = peakColor;
        if (badge.style.fontWeight !== peakWeight) badge.style.fontWeight = peakWeight;
        if (badge.textContent !== txt) badge.textContent = txt;
        if (badge.getAttribute("title") !== tip) badge.setAttribute("title", tip);
      }
      if (firstOkRow) syncModelPeakBanner(!!seg.is_peak, firstOkRow, bannerV3, seg.next_change_at);
      else if (hasV1Skip) syncModelPeakBanner(false, null, false, null);
    }
