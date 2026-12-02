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
     * （span.flex-1）末尾、margin-left:auto，右缘止于内容区与之零重叠。 */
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
    function syncModelPeakBanner(isPeak, firstOkRow, isV3) {
      var existing = null;
      try {
        if (typeof document.querySelector === "function") existing = document.querySelector("[data-zusage-peak-banner]");
      } catch (e) { }
      if (!isPeak) {
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        return;
      }
      var docUrl = isV3 ? ZU_PEAK_V3_DOC_URL : ZU_PEAK_DOC_URL;
      var anchor = zuPeakBannerAnchor(firstOkRow);
      if (!anchor || !anchor.parent || typeof anchor.parent.insertBefore !== "function") return;
      if (existing && existing.isConnected && existing.parentNode === anchor.parent) {
        existing.__zuPeakDocUrl = docUrl;
        return;
      }
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
      var banner = document.createElement("div");
      banner.__zuPeakDocUrl = docUrl;
      banner.setAttribute("data-zusage-peak-banner", "1");
      banner.setAttribute("tabindex", "0");
      banner.className = "zu-peak-banner";
      banner.setAttribute("title", "当前为高峰期 · 高峰时段：周一至五 14:00–18:00（北京时间），其余时段及周末为非高峰");
      var lead = document.createElement("span");
      lead.textContent = "⚡ 当前为高峰期";
      var sub = document.createElement("span");
      sub.className = "zu-peak-banner-sub";
      sub.textContent = "高峰倍率生效中";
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
      banner.appendChild(sub);
      banner.appendChild(pop);
      try { anchor.parent.insertBefore(banner, anchor.before); } catch (e) { }
    }
    function syncModelPeakBadges() {
      if (inactive()) return;
      var seg = null;
      try { seg = state.data && state.data.peak && state.data.peak.glm_plan; } catch (e) { }
      if (!seg || ((!seg.factors || !seg.factors.length) && (!seg.factors_v3 || !seg.factors_v3.length))) return;   // 段缺失先早退，免旧 Python/lean 页面每拍白查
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
      if (firstOkRow) syncModelPeakBanner(!!seg.is_peak, firstOkRow, bannerV3);
      else if (hasV1Skip) syncModelPeakBanner(false, null, false);
    }
