    /* ---------- v92 原生上下文按钮增强（v93 起档位口径唯一承载处）：环填充与右侧百分比 ----------
     * 按钮（chat-context-usage-trigger）与本条同 pane 同会话：数据优先镜像原生 aria-label
     * （宿主 taskUsage store，压缩后立即更新，issue #172），解析不出时回退本实例 lastBand
     * （DB 最近完成请求口径，ctxOv/nativeCtxVal 的 cw 优先级只作用于此兜底路径）。
     * 稳定性依据：React 不清理非 props 的手动 data-* 属性，也不动 wrapper 末尾追加的
     * 节点（其 React children 只有 button）；dasharray/dashoffset 属 React 管理，宿主
     * 数据更新瞬间会重写，由 render + heavy 双 reapply 兜回（≤600ms）。
     * 两源都无数据时还原原生形态（按钮仍承载 Coding Plan/Start Plan 面板，不动其存在性）。 */
    var ZU_CTX_TRIGGER = '[data-testid="chat-context-usage-trigger"]';
    var ZU_CTX_CIRC = 62.83185307179586;   // 原生环 r=10 的周长（还原原生 dashoffset 用）
    function enhanceCtxButton() {
      if (inactive()) return;
      var btn = null;
      try { btn = cardCache ? cardCache.querySelector(ZU_CTX_TRIGGER) : null; } catch (e) { }
      /* v156 增强开关关闭：还原原生环/百分比（restoreCtxButton 顺带清徽标，随后重挂），
       * 重置卡徽标仅借按钮做定位锚点，独立于增强继续维护 */
      if (!state.ctxEnh) {
        if (ctxBtnCache) { restoreCtxButton(ctxBtnCache); ctxBtnCache = null; }
        if (btn && btn.parentElement) syncResetBadge(btn);
        return;
      }
      var nat = null;
      try { nat = parseNativeCtxLabel(btn && btn.getAttribute("aria-label")); } catch (e) { }
      if (!btn || !btn.parentElement || (!nat && (!lastBand || !lastBand.cw))) {
        if (ctxBtnCache) { restoreCtxButton(ctxBtnCache); ctxBtnCache = null; }
        return;
      }
      /* 原生可解析时以原生占比显示（分档同表重算，exc 过程态仍优先）；lastBand 继续按 DB
       * 口径供给 acWarningText 等消费方，不在此改写。 */
      var band = lastBand;
      if (nat) band = {
        cw: nat.total, pct: nat.pct,
        exc: !!(lastBand && lastBand.exc),
        cls: lastBand && lastBand.exc ? "exc" : bandOf(CTX_BANDS, nat.pct),
      };
      ctxBtnCache = btn;
      if (btn.getAttribute("data-zusage-armed") !== "1") btn.setAttribute("data-zusage-armed", "1");
      if (btn.getAttribute("data-zusage-band") !== band.cls) btn.setAttribute("data-zusage-band", band.cls);
      var lite = bar.classList.contains("zu-light");
      syncCtxLite(btn, lite);
      var svg = null;   // 排除 .animate-spin：额度重置中 spinner 保留原生转圈，期间环回原生样式
      for (var i = 0; i < btn.children.length; i++) {
        var k = btn.children[i];
        if (String(k.tagName || "").toLowerCase() === "svg" && !(k.classList && k.classList.contains("animate-spin"))) { svg = k; break; }
      }
      if (svg) {
        var cs = svg.querySelectorAll("circle");
        var v = cs.length >= 2 ? cs[1] : null;
        if (v) {
          var da = Math.max(0, Math.min(100, band.pct)).toFixed(1) + " 100";
          if (v.getAttribute("pathLength") !== "100") v.setAttribute("pathLength", "100");
          if (v.getAttribute("stroke-dasharray") !== da) v.setAttribute("stroke-dasharray", da);
          if (v.getAttribute("stroke-dashoffset") !== "0") v.setAttribute("stroke-dashoffset", "0");
          if (v.getAttribute("stroke-linecap") !== "round") v.setAttribute("stroke-linecap", "round");
        }
      }
      var pctEl = null;
      for (var j = 0; j < btn.children.length; j++) {
        if (btn.children[j].classList && btn.children[j].classList.contains("zu-ctxpct")) { pctEl = btn.children[j]; break; }
      }
      if (!pctEl) {
        pctEl = document.createElement("span");
        pctEl.className = "zu-ctxpct";
        btn.appendChild(pctEl);   // 挂在 trigger 按钮内：悬停数值=悬停按钮，原生 hover 效果与「上下文容量」面板自动生效
      } else if (pctEl !== btn.children[btn.children.length - 1]) {
        btn.appendChild(pctEl);   // React 提交（如额度重置 loading 切换的 appendChild）可能把手动节点挤离末尾，挪回环右侧
      }
      var txt = band.pct.toFixed(1) + "%";
      var pcls = "zu-ctxpct pct " + band.cls;
      if (pctEl.textContent !== txt) { if (typeof zuTextSet === "function") zuTextSet(pctEl, txt); else pctEl.textContent = txt; }   // v757：原地改文字节点（见 01 分片 zuTextSet）
      if (pctEl.className !== pcls) pctEl.className = pcls;
      syncResetBadge(btn);
    }
    /* ---------- v135 重置卡徽标（.zu-ctxrst，工具行内额度组左侧） ----------
     * 数据：快照 quota.resets（独立 reset 链，账号族级，与额度 chip 开关无关）。
     * 内容：单族「重置 · N」，多族各账号张数 + 连接（重置 · 2+3）；两族未到期卡逐张相同即同一账号
     * 的镜像族，只计一次、只展示一组（issue #658）；剩余 < 阈值
     * （state.resetCdh 小时，默认 24）追加倒计时（取全局最早到期卡）。三档色按剩余时间：
     * >3h 绿 / 3h–30min 黄 / <30min 红+呼吸。挂载点随用户规格两次迁移：按钮内 → wrapper 内
     * 按钮右侧 → 工具行内、wrapper（额度 chip+上下文按钮组）左侧（2026-10-28 定稿）。
     * 工具行插入与 Git chip 同属 React 兄弟区（外来节点不复用不清理），位置由双 reapply 兜回；
     * 卡到期但数据未刷新（expireAt<=now）按无卡处理，绝不显示过期倒计时。 */
    function resetBadgeView() {
      if (!state.resetBadge || !lastResets) return null;
      /* 只信本 pane 的实时编码套餐选择；旧宿主无 marker 时不借历史请求或全局回退，
       * apiKey 与 Start Plan 不能证明重置卡的归属。个人选择=个人卡；团队选择（团队套餐）
       * 时家族重置状态就是 targetType=TEAM 列表，只认所选家族的卡。 */
      var provider = quotaSelection && quotaSelection.providerId;
      /* overlay 自包含 bundle：quota-client 的 teamFamilyOf 不可用，团队规范形在此内联 */
      var teamFam = provider === "account:bigmodel-team-coding-plan" ? "bigmodel"
        : provider === "account:zai-team-coding-plan" ? "zai" : null;
      var personal = provider === "account:bigmodel-individual-coding-plan" ||
                     provider === "account:zai-individual-coding-plan";
      if (!personal && !teamFam) return null;
      var now = Date.now(), earliest = 0, total = 0, fams = [], counts = [];
      ["bigmodel", "zai"].forEach(function (name) {
        if (teamFam && name !== teamFam) return;   // 团队模式：另一家族没有 TEAM 卡
        var e = lastResets[name], count = 0, live = [];
        if (!e || typeof e !== "object") return;
        [e.fiveHour, e.week].forEach(function (cards, bucket) {
          if (!Array.isArray(cards)) return;
          cards.forEach(function (card) {
            var t = card && card.expireAt;
            if (typeof t !== "number" || !isFinite(t) || t <= now) return;
            count++;
            live.push((bucket ? "w" : "h") + t);
            if (!earliest || t < earliest) earliest = t;
          });
        });
        if (!count) return;
        /* 镜像族（issue #658）：未到期卡逐张相同（多重集合，含桶）即同一账号在两族登录态下的同一份卡，
         * 并入已有组不重复计数。只有完全相同才合并——不同账号可共有同一时刻发放的活动卡，有交集不合并。 */
        live.sort();
        var key = live.join("|"), host = null;
        for (var fi = 0; fi < fams.length; fi++) if (fams[fi].key === key) { host = fams[fi]; break; }
        if (host) {
          host.names.push(name);
          host.entry = rstMirrorEntry(host.entry, e);
          return;
        }
        total += count; counts.push(String(count));
        fams.push({ fam: name, names: [name], key: key, entry: e });
      });
      if (!total) return null;
      var rem = earliest - now;
      var band = "zu-rst-calm";
      for (var bi = 0; bi < RST_BANDS.length; bi++) {
        if (rem <= RST_BANDS[bi].max) { band = RST_BANDS[bi].cls; break; }
      }
      var countdown = "";
      var cdh = state.resetCdh >= 1 ? state.resetCdh : 24;
      if (rem < cdh * 3600 * 1000) countdown = " · " + rstSpanText(rem);
      return { fams: fams, text: counts.join("+"), countdown: countdown,
        band: band, earliest: earliest, total: total };
    }
    function rstSpanText(rem) {   // 时分秒全档恒显（用户规格 2026-10-28：精确到秒、实时逐秒跳动）；中文紧邻、英文数字单位紧邻+时段间空格
      var segGap = L("", " ");
      var uh = L("时", "h"), um = L("分", "m"), us = L("秒", "s");
      var total = Math.max(0, Math.floor(rem / 1000));
      var hours = Math.floor(total / 3600), mins = Math.floor(total / 60) % 60, secs = total % 60;
      var pad = function (n) { return (n < 10 ? "0" : "") + n; };
      if (state.lang === "en") {
        return [hours + uh, pad(mins) + um, pad(secs) + us].join(segGap);
      }
      return hours + uh + pad(mins) + um + pad(secs) + us;
    }
    function syncResetBadge(btn) {
      var wrap = btn.parentElement;
      if (!wrap || !wrap.parentElement) return;
      var host = wrap.parentElement;   // 工具行（group/toolbar）：与 Git chip 同级的 React 兄弟插入区
      var el = null;
      for (var i = 0; i < host.children.length; i++) {
        if (host.children[i].classList && host.children[i].classList.contains("zu-ctxrst")) { el = host.children[i]; break; }
      }
      var v = resetBadgeView();
      if (!v) {
        if (el) { if (rstTipFor === el) hideRstTip(); el.remove(); }
        return;
      }
      if (!el) {
        el = document.createElement("span");
        el.className = "zu-ctxrst";
        el.tabIndex = 0;
        el.addEventListener("keydown", function (e) { if (e.key === "Escape") hideRstTip(); });   // v118 键盘可达契约
        el.addEventListener("mouseenter", function () { cancelRstHide(); var elT = this; zuChipHoverArm(elT, function () { showRstTip(elT); }); });   // v440：悬停门槛（路过不弹）
        el.addEventListener("mouseleave", function () { zuChipHoverDisarm(el); scheduleRstHide(); });   // 延迟收起：给指针移入 tooltip 点「如何重置」留窗口
        el.addEventListener("focus", function () { showRstTip(this); });
        el.addEventListener("blur", hideRstTip);
        host.appendChild(el);
      }
      if (el.nextSibling !== wrap) host.insertBefore(el, wrap);   // 位置兜回：额度组（wrapper）左侧
      var txt = v.text + v.countdown;
      /* lucide refresh-cw：双箭头环形 = 通用「重置」视觉语言；此前卡内嵌箭头的复合图标
       * 在 14px 下墨迹过密显糊（用户反馈 2026-10-28） */
      var html = '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"></path><path d="M21 3v5h-5"></path><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"></path><path d="M8 16H3v5"></path></svg>' + txt;   // 图标↔数字间距走 .zu-ctxrst>svg margin（字面空格在 flex 里渲染不稳定）
      if (el.__zuSig !== html) {
        /* v757：走树同步——倒计时逐秒变时只改末尾那个文字节点，图标不拆不重建。此前每秒 innerHTML 整段重建：
         * 徽标在宿主工具行里（主区域容器内），每拆建一次整棵主区域重算样式（真机 trace：可见期 40 秒 148 次排期）。 */
        if (typeof zuHtmlSync === "function") zuHtmlSync(el, html);
        else el.innerHTML = html;
        el.__zuSig = html;
      }
      el.setAttribute("aria-label", L("额度重置卡 ", "Quota reset cards ") + txt);
      var cls = "zu-ctxrst " + v.band + (v.countdown ? " zu-rst-cd" : "");
      if (el.className !== cls) el.className = cls;
      syncCtxLite(el, bar.classList.contains("zu-light"));   // v517：徽标自带浅色标记（迁出按钮后祖先标记够不着，浅色规则另认自带标记）
      el.__zuR = v;
      if (rstTipFor === el) showRstTip(el);   // 悬停时随数据及到期状态刷新；内容签名不变不重建
    }
    function syncCtxLite(el, lite) {
      var has = el.getAttribute && el.getAttribute("data-zusage-light");
      if (lite && !has) el.setAttribute("data-zusage-light", "1");
      else if (!lite && has) el.removeAttribute("data-zusage-light");
    }
    /* ---------- v661 行情芯片（.zu-mkt-chip）：浮层自绘，不再走宿主 composer.status 插槽 ----------
     * 载荷=market-v4-status.json 的 chip 字段（挂载 buildChipText 产物；Market V4 契约 B 的 chip 形状：
     * {text,tooltip,mode,enabled,at,takeover}），随 marketSettings 帧到达（state.marketSettings.status.chip）。
     * 宿主插槽 tooltip 被 Radix 的全局滚动关闭秒杀（流式输出期间时间线 ~120ms 连续滚动，真机 CDP 实证），故芯片本体与
     * 悬停详情卡（01 分片 showMktTip）都由浮层自管生命周期。点击=宿主 open-market 命令同效
     * （requestHostAction open-ext-view viewId=market，主桥与扩展宿主白名单已放行）。
     * 挂载面=工具行 trailing 容器（重置卡/增强按钮同区），位置=额度重置卡之前（用户规格
     * 2026-12-07；重置卡缺席回落模型选择触发按钮之前）；跨实例单飞：容器里已有节点一律认领、
     * 多余枚删除（双浮层实例曾各插一枚致重复）；开关关闭 / enabled:false / hidden 模式 / 无载荷 /
     * 无锚点 → 摘除。takeover:true（预警临时接管文案）照显：文案与三角规则不变；新字段一律判空
     * （热文件可能先于冷文件部署，enabled 缺席视为启用）。 */
    var ZU_MKT_ANCHOR_FALLBACK = '[data-testid="chat-model-select-trigger"]';
    var mktChipEl = null;
    var ZU_MKT_ICON = typeof zuIcon === "function" ? zuIcon("activity", 14) : "";   // lucide activity（图标工厂统一供货，与清单 composer.status 条目 icon 同源）
    function mktChipPayload() {
      var st = state.marketSettings && state.marketSettings.status;
      var chip = st && typeof st === "object" && st.chip && typeof st.chip === "object" ? st.chip : null;
      if (!chip || typeof chip.text !== "string" || !chip.text) return null;
      if (chip.enabled === false) return null;   // 契约 B：enabled:false → 不显示；缺席（旧状态文件）视为启用
      if (typeof chip.tooltip !== "string") chip = { text: chip.text, tooltip: chip.text, mode: chip.mode };
      return chip;
    }
    function syncMarketChip() {
      if (inactive()) { restoreMarketChip(); return; }
      var chip = mktChipPayload();
      var host = null, anchor = null;
      try {
        var rst = document.querySelector(".zu-ctxrst");
        if (rst && rst.parentElement) { host = rst.parentElement; anchor = rst; }
      } catch (e) { }
      if (!host) {
        try {
          var ms = document.querySelector(ZU_MKT_ANCHOR_FALLBACK);
          if (ms && ms.parentElement) { host = ms.parentElement; anchor = ms; }
        } catch (e2) { }
      }
      if (!chip || !host) { restoreMarketChip(); return; }
      var nodes = null;
      try { nodes = host.querySelectorAll(":scope > .zu-mkt-chip"); } catch (e3) { }
      if (nodes && nodes.length) {
        for (var d = nodes.length - 1; d >= 1; d--) { if (mktTipFor === nodes[d]) hideMktTip(); nodes[d].remove(); }   // 多余枚删除
        mktChipEl = nodes[0];   // 认领既有节点（跨实例单飞）
      } else if (!mktChipEl || !mktChipEl.isConnected) {
        mktChipEl = document.createElement("span");
        mktChipEl.className = "zu-mkt-chip";
        mktChipEl.tabIndex = 0;
        host.insertBefore(mktChipEl, anchor);
      }
      /* 监听按引导代际挂：热重注入后幸存/认领的节点带着旧代监听（旧代 stale() 早返＝死监听），
       * 代际不一致就补挂当代监听（旧死监听无害留存）；新建节点标记未设，同样走这里挂首轮。 */
      if (mktChipEl.__zuMktBootSeq !== window.__zusageMktTipBootSeq) {
        mktChipEl.__zuMktBootSeq = window.__zusageMktTipBootSeq;
        mktChipEl.addEventListener("keydown", function (e) { if (e.key === "Escape") hideMktTip(); });   // 键盘可达契约（同重置卡）
        mktChipEl.addEventListener("mouseenter", function () { cancelMktHide(); var elT = this; zuChipHoverArm(elT, function () { showMktTip(elT); }); });   // 悬停门槛：路过不弹
        mktChipEl.addEventListener("mouseleave", function () { zuChipHoverDisarm(mktChipEl); scheduleMktHide(); });   // 延迟收起：给指针移入详情卡留窗口
        mktChipEl.addEventListener("focus", function () { cancelMktHide(); showMktTip(this); });
        mktChipEl.addEventListener("blur", function () { try { if (mktTip && mktTip.matches && mktTip.matches(":hover")) return; } catch (eH) { } hideMktTip(); });
        mktChipEl.addEventListener("click", function () {
          if (typeof stale === "function" && stale()) return;   // 旧代死监听自卫：热重注入叠代后点一次入队 N+1 个 open-ext-view
          hideMktTip();
          /* v682 直开优先（05 分片左栏入口同款）：fiber 上溯宿主 onOpenTab 毫秒级出容器，
           * 文件链固定成本约 2s；找不到宿主入口才回退行情芯片原通道（文件链兜底）。 */
          if (typeof zuMktNavOpenDirect === "function" && zuMktNavOpenDirect()) return;
          requestHostAction("nativeContext", "open-ext-view", { viewId: "market" });
        });
      }
      if (anchor && mktChipEl.nextSibling !== anchor) host.insertBefore(mktChipEl, anchor);   // 位置兜回（React 兄弟区重建后）
      var sig = chip.text;
      if (mktChipEl.__zuSig !== sig) {
        /* v671 涨跌幅前加实心三角 ▲/▼ 表达方向并取代正负号（参考 jin10-market 芯片样式，用户规格
         * 2026-12-07；同批曾做涨跌着色，真机验收后应用户要求移除——方向只靠三角，不靠颜色）：
         * 首个带符号百分比段=formatPct 产物（±x.xx%；价格与高低段无 %，不会误命中），
         * 无符号 0.00% 不加三角原样；compact/错误形态无百分比段整段纯文本直写 */
        var pm = chip.text.match(/[+\-]?\d[\d,]*(?:\.\d+)?%/);
        var mktText = chip.text;
        if (pm && pm.index > 0) {
          var pctPrefix = pm[0].charAt(0) === "-" ? "▼" : pm[0].charAt(0) === "+" ? "▲" : "";
          var shown = pctPrefix ? pctPrefix + pm[0].slice(1) : pm[0];
          mktText = chip.text.slice(0, pm.index) + shown + chip.text.slice(pm.index + pm[0].length);
        }
        /* v757：外壳（图标 + 文字 span）连同新文案一起走树同步——行情文案跳变时只改文字 span 里的那个文字节点，图标与
         * span 都不拆不重建（工具行在宿主主区域容器内，每插一个节点整棵主区域重算样式）。文案是扩展给的外部文本：
         * 先转义再拼进串，解析出来仍只是一个文字节点，不会被当成标记。切片沙箱没有 01 分片时退回整写 + 纯文本直写。 */
        if (typeof zuHtmlSync === "function") zuHtmlSync(mktChipEl, ZU_MKT_ICON + '<span class="zu-mkt-chip-t">' + ttEsc(mktText) + "</span>");
        else {
          mktChipEl.innerHTML = ZU_MKT_ICON + '<span class="zu-mkt-chip-t"></span>';
          var tEl = mktChipEl.querySelector(".zu-mkt-chip-t");
          if (pm && pm.index > 0) tEl.appendChild(document.createTextNode(mktText));   // 扩展文案纯文本直写
          else tEl.textContent = chip.text;   // 扩展文案纯文本直写
        }
        mktChipEl.__zuSig = sig;
      }
      mktChipEl.setAttribute("aria-label", L("行情：", "Market: ") + chip.text);
      syncCtxLite(mktChipEl, bar.classList.contains("zu-light"));
      mktChipEl.__zuM = chip;
      if (mktTipFor === mktChipEl) showMktTip(mktChipEl);   // 悬停中随数据刷新；签名不变不重建
    }
    function restoreMarketChip() {
      if (mktChipEl) {
        if (mktTipFor === mktChipEl) hideMktTip();
        mktChipEl.remove();
        mktChipEl = null;
      }
    }
    function restoreCtxButton(btn) {
      if (!btn || !btn.isConnected) return;
      btn.removeAttribute("data-zusage-armed");
      btn.removeAttribute("data-zusage-band");
      btn.removeAttribute("data-zusage-light");
      for (var i = 0; i < btn.children.length; i++) {
        if (btn.children[i].classList && btn.children[i].classList.contains("zu-ctxpct")) { btn.children[i].remove(); break; }
      }
      /* 重置徽标可能随历史版本留在 wrapper 内或工具行（挂载点迁移过），两处都清 */
      for (var scope = 0; scope < 2; scope++) {
        var rstHost = scope === 0 ? btn.parentElement : btn.parentElement && btn.parentElement.parentElement;
        for (var r = 0; rstHost && r < rstHost.children.length; r++) {
          if (rstHost.children[r].classList && rstHost.children[r].classList.contains("zu-ctxrst")) {
            if (rstTipFor === rstHost.children[r]) hideRstTip();
            rstHost.children[r].remove();
            break;
          }
        }
      }
      var cs = btn.querySelectorAll("circle");
      var v = cs.length >= 2 ? cs[1] : null;
      if (v) {
        v.removeAttribute("pathLength");
        v.removeAttribute("stroke-linecap");
        /* 还原原生 dash 语义：aria-label「上下文已用 X / 总量 Y」推回 offset；拿不到就退
         * 空环（offset=周长），React 数据更新时会写回准确值。 */
        var ratio = 0, nat = parseNativeCtxLabel(btn.getAttribute("aria-label"));
        if (nat) ratio = nat.pct / 100;
        v.setAttribute("stroke-dasharray", ZU_CTX_CIRC + " " + ZU_CTX_CIRC);
        v.setAttribute("stroke-dashoffset", String(ZU_CTX_CIRC * (1 - ratio)));
      }
    }

    /* ---------- v146 精简模式速率 chip（.zu-tsb）：工具行、重置卡左侧 ----------
     * 仅精简主题挂载（其余主题 restoreTpsChip 摘除）。挂载面与重置卡同源：工具行的
     * React 兄弟插入区，位置兜回 = 额度组 wrapper（或重置卡）左侧；双 reapply
     * （render/updateLive 数据点 + heavy 对账点）+ __zuSig 签名幂等。内容与条面
     * 速度 chip 同源（zuBarSpeedView 桥两态 / tpsBand DB 回退），无有效样本不渲染
     * （与条面口径一致：用户拍板「无数据隐藏」，代价是新会话首次请求前无设置入口）。 */
    function tpsChipView() {
      var cAvg = (lastView && lastView.session && typeof lastView.session.avg_tps === "number" &&
                  isFinite(lastView.session.avg_tps) && lastView.session.avg_tps > 0) ? lastView.session.avg_tps : 0;
      var sv = liveStatsCur ? zuBarSpeedView(liveStatsCur, bridge.handle && bridge.handle.charsPerToken, subRate.sum, cAvg) : null;
      if (sv) {
        /* 格面用展示视图（展示协调器防抖/节流后的快照，与条面同款）；tooltip 仍读真实视图 sv */
        var dsv = typeof zuSpDispPick === "function" ? zuSpDispPick(sv, Date.now()) : sv;
        if (dsv) {
          liveKindCur = "live";
          /* v713：签名值域随 zuSpeedPhaseSig（图标类型#个数）同源，compact→full 切换不再因旧相位值域必然失配 */
          livePhaseCur = typeof zuSpeedPhaseSig === "function" ? zuSpeedPhaseSig(dsv) : (dsv && dsv.phase) || "";
          return { kind: "live", sv: sv, face: dsv };
        }
      } else if (typeof zuSpDispPick === "function") zuSpDispPick(null, Date.now());   // 无实时视图即清展示缓存
      var dbTps = lastView && lastView.last ? lastView.last.tps : 0;
      if ((cAvg || dbTps) && isFinite(cAvg || dbTps) && (cAvg || dbTps) > 0) {
        liveKindCur = "fallback";
        livePhaseCur = "";
        return { kind: "fallback", dbTps: dbTps, sessAvg: cAvg, band: tpsBand(cAvg || dbTps) };
      }
      liveKindCur = "none";
      livePhaseCur = "";
      return null;
    }
    function tpsRowHtml(k, v) {
      return '<div class="tps-row"><span class="tps-k">' + k + '</span><span class="tps-v">' + ttEsc(v) + "</span></div>";
    }
    /* 性能 HUD（RaxBox Performance 2.0）：zuHudWant／zuHudBuild 与运行态 hudSt 都声明在 07 分片（实例闭包）。
     * 06–12 恒同装，现网不会缺；VM 切片沙箱可以只装本分片，所以一律先探再调（与 08／09／10 的写法一致）。 */
    function zuHudStChip() { return typeof hudSt !== "undefined" ? hudSt : null; }
    function zuHudOnChip() {
      return typeof zuHudWant === "function" && typeof zuHudBuild === "function" && !!zuHudStChip();
    }
    function tpsChipTipHTML(t) {
      /* 性能 HUD：HUD 模式下精简 chip 的浮层内容是性能 HUD（与状态条速度格同一
       * 套核心投影）；显示「经典速度卡」时或 HUD 判不了时落回下面的经典卡。 */
      if (zuHudOnChip() && zuHudWant()) {
        var hudChipHtml = zuHudBuild(t.v && t.v.kind === "live" ? t.v.sv : null, !!(t.v && t.v.kind === "live"),
          !!(typeof tpsTip !== "undefined" && tpsTip && tpsTip.__zuHudPinned));
        if (hudChipHtml) return hudChipHtml;
      }
      var v = t.v, view = t.view || {};
      var sess = view.session || {}, lt = view.last_turn || {}, today = view.today || {}, last = view.last || {};
      var tls = view.tools || { total: 0, errors: 0 };
      /* 作用域样式挂在内容串里（同 rstTipHTML）：浮层是 body 级共享元素，样式随内容走 */
      var out = "<style>" +
        ".zusage-tps-tip .tps-h{font-weight:600;margin:0 0 7px}" +
        ".zusage-tps-tip .tps-sec{font-weight:600;margin:9px 0 2px}" +
        ".zusage-tps-tip .tps-row{display:flex;gap:10px;margin:4px 0;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));overflow-wrap:anywhere}" +
        ".zusage-tps-tip .tps-k{flex:0 0 auto;min-width:76px;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
        ".zusage-tps-tip .tps-v{flex:1;min-width:0}" +
        ".zusage-tps-tip .tps-subrow{cursor:pointer}" +
        ".zusage-tps-tip .tps-subrow:hover .tps-v{color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));text-decoration:underline}" +
        ".zusage-tps-tip .tps-note{display:flex;align-items:center;gap:10px;margin-top:8px;padding-top:7px;border-top:1px solid var(--color-popover-border,var(--color-border,transparent));color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
        ".zusage-tps-tip .tps-note-t{flex:1 1 auto;min-width:0;overflow-wrap:anywhere}" +
        ".zusage-tps-tip .tps-cfg{flex:0 0 auto;margin-left:auto;background:none;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:999px;color:inherit;font:inherit;font-size:.85em;line-height:1.5;padding:0 9px;cursor:pointer}" +
        ".zusage-tps-tip .tps-cfg:hover{color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));border-color:var(--zu-ui-c-border-hover,var(--color-border-hover,rgba(255,255,255,.24)))}" +
        "</style>";
      var speedMain, speedMainCls = "", speedScope, speedSubLabel = "", speedSub = "", speedBandTag = "";
      if (v.kind === "live") {
        speedScope = v.sv.phase ? L("生成中估算", "Running estimate") : L("本轮完成 · 真实值", "Turn completed · actual");
        speedMain = v.sv.text;
        speedMainCls = (v.sv && v.sv.cls) || "";
        if (v.sv && typeof v.sv.latest === "number") { speedSubLabel = L("最近一轮", "Latest turn"); speedSub = v.sv.latest.toFixed(1); }
        speedBandTag = (v.sv && v.sv.band) ? tpsBandText(v.sv.band) : "";
      } else {
        var mainTpsC = v.sessAvg || v.dbTps;
        var bandC = tpsBand(typeof mainTpsC === "number" && isFinite(mainTpsC) ? mainTpsC : -1);   // 非数值（布尔旗标等）不入档
        speedScope = v.sessAvg ? L("会话平均", "Session average") : L("最近一段", "Latest segment");
        speedMain = (mainTpsC % 1 ? mainTpsC.toFixed(1) : String(mainTpsC));
        speedMainCls = bandC.cls;
        speedSubLabel = (v.sessAvg && v.dbTps > 0) ? L("最近一段", "Latest segment") : "";
        speedSub = (v.sessAvg && v.dbTps > 0) ? String(v.dbTps) : "";
        speedBandTag = tpsBandText(v.band);
      }
      /* v222：时间范围行——会话均/桥态取会话累计口径，「最近一段」回退态取段范围
       * （与会话累计 tooltip 同款式）。 */
      var chipSpan = (v.kind === "live" || v.sessAvg)
        ? speedSpan(sess.started, sess.last_at)
        : speedSpan(last.startedAt, last.endedAt);
      /* V4.4 §23：经典速度卡（V3 整卡）退役——chip 浮层在 HUD 判不了时走 V2 摘要卡回退。 */
      try { FATAL.spdTip = { t: Date.now(), src: "fb-chip",
        turns: t && t.speedHistory && t.speedHistory.turns ? t.speedHistory.turns.length : -1 }; } catch (_) { }
      out += speedCardHTML({
        scope: speedScope,
        main: speedMain,
        mainCls: speedMainCls,
        noUnit: v.kind === "live" && v.sv && v.sv.phase,
        subLabel: speedSubLabel,
        sub: speedSub,
        bandTag: speedBandTag,
        curCls: speedMainCls,
        timeStart: chipSpan ? chipSpan.start : "",
        timeEnd: chipSpan ? chipSpan.end : "",
        basisTitle: L("统计口径", "Basis"),
        basisText: v.kind === "live"
          ? [L("按文本增量算出的字符/s，除以「每 token 字符数」估算 tok/s；比例取自本会话最近完成的真实轮次。", "chars/s from text deltas divided by a chars-per-token ratio calibrated from this session's latest completed turn.")]
          : (v.sessAvg
            ? [L("Σ输出（含思考）÷ 生成耗时", "Σoutput (thinking incl.) ÷ generation time")]
            : [L("输出 tokens（含思考）÷ 生成耗时", "output tokens (thinking incl.) ÷ generation time")])
      });
      /* 状态条摘要（用户拍板：隐藏格数据收进速率 tooltip）：逐格开关继续生效——
       * 关掉的格不出摘要行；子代理行可点击开明细面板（条面 .zu-sub 格的替身入口）。 */
      out += '<div class="tps-sec">' + L("状态条摘要", "Bar summary") + "</div>";
      if (state.show.turn) {
        out += tpsRowHtml(L("本轮", "Latest turn"), fmt(lt.total) + L(" token · ", " token · ") + countFmt(lt.requests || 0) + L("次", " req") + (lt.avg_duration_ms ? " · " + sec(lt.avg_duration_ms) : "") + costSuffix(lt.cost_usd));   /* v211 摘要时长随格面口径改平均值 */
      }
      if (state.show.win) {
        out += tpsRowHtml(L("会话累计", "Session"), fmt(sess.total) + L(" token · ", " token · ") + countFmt(sess.requests || 0) + L("次", " req") + costSuffix(sess.cost_usd));
      }
      if (state.show.today) {   // v213 摘要行序随格序对齐（用户规格 2026-11-02）
        out += tpsRowHtml(L("今日合计", "Today"), fmt(today.total) + L(" token · ", " token · ") + countFmt(today.requests || 0) + L("次", " req") + costSuffix(today.cost_usd));
      }
      if (state.show.proj && sess.project) {   // v159：项目累计摘要行（与会话累计同款口径）
        var pj2 = sess.project;
        out += tpsRowHtml(L("项目累计", "Project"), fmt(pj2.total) + L(" token · ", " token · ") + countFmt(pj2.sessions || 0) + L("会话 · ", " sessions · ") + countFmt(pj2.requests || 0) + L("次", " req") + costSuffix(pj2.cost_usd));
      }
      if (state.show.tools) {
        out += tpsRowHtml(L("工具调用", "Tool calls"), countFmt(tls.total || 0) + (tls.errors ? L("（错误 ", " (errors ") + countFmt(tls.errors) + "）" : ""));
      }
      if (state.show.sub) {
        var subA = view.sub || { total: 0, active: false };
        out += '<div class="tps-row tps-subrow" data-zusage-sub="1"><span class="tps-k">' + L("子代理", "Sub-agents") + '</span><span class="tps-v">' +
          ttEsc(fmt(subA.total || 0) + L(" token", " token") + (subA.active ? L(" · 运行中", " · running") : "") + L(" · 点击查看", " · click to view")) + "</span></div>";
      }
      out += modelsBlock(sess.models);   // v202：模型统计明细（含费用与 ? 图标，与统计格同构）
      out += tpsBandLegend(speedMainCls);
      out += '<div class="tps-note"><span class="tps-note-t">' + L("精简模式：状态条已收进工具行，各图标悬停看明细。", "Compact mode: the status bar lives in the toolbar — hover the chips for details.") +
        '</span><button type="button" class="tps-cfg">' + L("打开设置", "Open settings") + "</button></div>";
      return out;
    }
    function wireTpsChip(chip) {
      chip.__zuWired = true;
      /* 「打开设置」镜像齿轮开启分支（previousPanelFocus 落在 chip 上，关闭时焦点归还）；
       * 子代理行复用统一浮层开关（positionSubPop 在精简下贴 chip 定位）。 */
      chip.__zuOpen = function () {
        if (panel.classList.contains("open")) return;
        if (typeof srcOrderReset === "function") srcOrderReset();   /* 套餐额度行序：开面板按当下状态重排（与齿轮点击分支同款，见 syncQuotaSources） */
        openSettings({ focusOrigin: chip });
      };
      /* v217：精简入口同样开统一浮层（chip 自身已有速率 tooltip，只走 pinned 不做预览） */
      chip.__zuOpenSub = function () {
        if (subPopMode === "pinned") subPopClose(false, "chip");
        else subPopShow(chip, true);
      };
      chip.addEventListener("mouseenter", function () { cancelTpsHide(); zuChipHoverArm(chip, function () { showTpsTip(chip); }); });   // v440：悬停门槛（路过不弹）
      chip.addEventListener("mouseleave", function () { zuChipHoverDisarm(chip); scheduleTpsHide(); });   // 延迟收起：给指针移入 tooltip 留窗口（同重置卡桥）
      chip.addEventListener("focus", function () {
        /* Escape 刚收起浮层后的一小段时间内，聚焦不开浮层：Chromium 在 Escape 的默认行为之后会把窗口焦点抖一下
         * （失焦再复焦，焦点元素重发 focusin），那不是键盘聚焦；否则刚收起的浮层会被立刻重新打开 */
        if (chip.__zuEscSuppressUntil && Date.now() < chip.__zuEscSuppressUntil) return;
        showTpsTip(chip);
      });
      /* 性能 HUD（RaxBox Performance 2.0）：chip 上的实例钩子——01 分片 tpsTip 的监听经它回到本实例。
       * 固定态记在 tpsTip.__zuHudPinned（body 级共享元素，同一时刻只开一个）；chip 的点击＝固定／解除。 */
      chip.__zuHud = {
        togglePin: function () {
          if (typeof tpsTip === "undefined" || !tpsTip) return;
          var hs = zuHudStChip();
          tpsTip.__zuHudPinned = !tpsTip.__zuHudPinned;
          if (hs && hs.model && typeof zuHudSync === "function") {
            hs.reposition = function () { if (typeof zuHudPlaceTps === "function") zuHudPlaceTps(tpsTip, chip); };   /* V4.1：悬停联动后浮层高度可能变，贴回 chip */
            hs.model.pinned = !!tpsTip.__zuHudPinned;
            zuHudSync(tpsTip, hs.model, hs);
            if (typeof zuHudPlaceTps === "function") zuHudPlaceTps(tpsTip, chip);
          }
          /* P3 固定任务面板：chip 的固定/解除与主浮层同权（入口同语义；sid／轮键／store 在本实例闭包）。
           * store 只取引用交给投影 wire（不读桥状态，无须 handleSnapshot），经局部变量拿、与 08 的
           * zuTracePanelOpenForHud 同款，不在表达式里直读 .handle.store。 */
          if (typeof ZUsagePerfTracePanel !== "undefined" && ZUsagePerfTracePanel) {
            var hudChipHandle = bridge.handle;
            if (tpsTip.__zuHudPinned) ZUsagePerfTracePanel.open({ owner: tpsTip, sid: (hs && hs.shownSid) || "",
              turnKey: bridge.turnId || "", store: hudChipHandle && !hudChipHandle.dead ? hudChipHandle.store : null, focusReturn: chip });
            else ZUsagePerfTracePanel.closeFrom(tpsTip, "unpin");
          }
        },
        pinOn: function () { if (!tpsTip.__zuHudPinned) chip.__zuHud.togglePin(); },
        reset: function () {   /* 收起：选择一并清掉；重定位钩子只对当前这个 chip 有效，一并撤掉（chip 可能已被重挂替换） */
          var hs = zuHudStChip();
          if (hs) { hs.reposition = null; hs.evictedAt = 0; if (typeof zuHudResetSel === "function") zuHudResetSel(hs); }
        },
        act: function (name) {   /* 性能 HUD V4.4：时间尺度与返回在 zuHudAct（与主浮层同一套实现）；洞察图标直达扩展 performance 视图 */
          var hs = zuHudStChip();
          if (name === "center") {
            if (typeof requestHostAction !== "function") return false;
            if (typeof hideTpsTip === "function") hideTpsTip();   /* 开扩展视图：浮层先收，不留一块悬着的面板 */
            requestHostAction("nativeContext", "open-ext-view", { viewId: "performance" });
            return true;
          }
          if (hs && typeof zuHudAct === "function") return zuHudAct(hs, tpsTip, name);
        },
        esc: function () {   /* 性能 HUD V4.1：锁定着请求时 Escape 先解除锁定（返回 true＝已处理，浮层不收） */
          var hs = zuHudStChip();
          return !!(hs && hs.lockId && typeof zuHudClearSel === "function" && zuHudClearSel(hs, tpsTip));
        },
        kick: function () {   /* 浮层一打开补一拍：关着时装的模型不发请求级明细（同 08 的 zuHudOpenKick） */
          var hs = zuHudStChip();
          if (!zuHudOnChip() || !hs || !hs.model || hs.model.enrich !== "none") return;
          var t = chip.__zuT;
          zuHudBuild(t && t.v && t.v.kind === "live" ? t.v.sv : null, !!(t && t.v && t.v.kind === "live"), !!tpsTip.__zuHudPinned);
          hs.reposition = function () { if (typeof zuHudPlaceTps === "function") zuHudPlaceTps(tpsTip, chip); };   /* 装模型之后设：贴的是这个 chip */
          if (typeof zuHudSync === "function") zuHudSync(tpsTip, hs.model, hs);
          if (typeof zuHudPlaceTps === "function") zuHudPlaceTps(tpsTip, chip);
        }
      };
      chip.addEventListener("click", function () {
        /* 性能 HUD：点 chip＝固定，已固定再点＝收起（与速度格同款）。浮层没开着、或显示的不是 HUD（正在显示
         * 「经典速度卡」）时不接管；已排了延迟收起（指针已离开）就不当「再点收起」。 */
        if (!zuHudOnChip() || !zuHudWant() || typeof tpsTip === "undefined" || !tpsTip || tpsTip.style.display !== "block" ||
            !tpsTip.querySelector || !tpsTip.querySelector(".zu-perf-hud")) return;
        if (!tpsTip.__zuHudPinned) { chip.__zuHud.togglePin(); return; }
        if (typeof tpsHideTimer !== "undefined" && tpsHideTimer) return;
        hideTpsTip();
      });
      chip.addEventListener("keydown", function (e) {
        /* 性能 HUD：键盘从 chip Tab 进浮层的第一个控件（浮层挂在 body 末尾，自然 Tab 序到不了它） */
        if (e.key === "Tab" && !e.shiftKey && zuHudOnChip() && zuHudWant() && typeof zuHudFocusables === "function" && typeof tpsTip !== "undefined" &&
            tpsTip && tpsTip.style.display === "block" && tpsTip.querySelector && tpsTip.querySelector(".zu-perf-hud")) {
          var hudBtns = zuHudFocusables(tpsTip);
          if (hudBtns.length) { e.preventDefault(); hudBtns[0].focus(); }
        }
      });
      /* v469（issue #474 跟进，用户实报「点齿轮只关了速度卡」）：失焦收卡只服务键盘路径。用户先点了 chip
       * （焦点落在 chip 上）再去点卡里的齿轮——mousedown 把焦点移到齿轮，blur 先把卡收走，其后的 click
       * 落到页面内容上，设置面板打不开。指针还停在卡上时失焦不收（移开由 tip 的 mouseleave 延迟收起接管）。 */
      chip.addEventListener("blur", function (e) {
        try { if (typeof tpsTip !== "undefined" && tpsTip && typeof tpsTip.matches === "function" && tpsTip.matches(":hover")) return; } catch (eHover) { }
        if (typeof tpsTip !== "undefined" && tpsTip && tpsTip.__zuHudPinned) return;   /* 性能 HUD 固定态：失焦不收 */
        /* 性能 HUD：键盘从 chip Tab 进浮层的按钮——焦点进入浮层不是「离开」（blur 先于那边的 focusin，同 08 主链 v214） */
        try { if (e && e.relatedTarget && typeof tpsTip !== "undefined" && tpsTip && tpsTip.contains && tpsTip.contains(e.relatedTarget)) return; } catch (eRel) { }
        hideTpsTip(e);
      });
      chip.addEventListener("keydown", function (e) { if (e.key === "Escape") { chip.__zuEscSuppressUntil = Date.now() + 400; hideTpsTip(); } });
      /* 右键直开设置（用户规格 2026-11-09）：精简下 chip 是唯一常驻入口，悬停 tooltip
       * 里点「打开设置」要两步；右键镜像 .tps-cfg 路径——先收 tooltip 再开面板，
       * 并压掉宿主原生右键菜单。 */
      chip.addEventListener("contextmenu", function (e) {
        if (e && e.preventDefault) e.preventDefault();
        hideTpsTip();
        if (chip.__zuOpen) chip.__zuOpen();
      });
    }
    /* 性能 HUD：精简 chip 的浮层（tpsTip）开着且内容是 HUD 时，每拍重建模型并就地刷新——tpsTip 的既有逻辑
     * 是「显示中冻结内容」（防止整片重建吞掉点击），HUD 改走就地同步所以不冻结；位置随高度变化重算。
     * 由 08 的 updateLive 精简分支经 typeof 守卫调用。 */
    function syncTpsChipHud() {
      var chip = tpsChipCache, hs = zuHudStChip();
      if (!zuHudOnChip() || !zuHudWant() || !chip || typeof tpsTip === "undefined" || !tpsTip || tpsTipFor !== chip) return;
      if (tpsTip.style.display !== "block" || !tpsTip.querySelector || !tpsTip.querySelector(".zu-perf-hud")) return;
      var t = chip.__zuT;
      zuHudBuild(t && t.v && t.v.kind === "live" ? t.v.sv : null, !!(t && t.v && t.v.kind === "live"), !!tpsTip.__zuHudPinned);
      if (typeof zuHudSync === "function") zuHudSync(tpsTip, hs.model, hs);
      /* 悬停联动后的重定位始终贴当前这个 chip（tpsChipCache）：工具行重挂换了 chip 后，旧 chip 的闭包不能再用 */
      hs.reposition = function () { if (typeof zuHudPlaceTps === "function") zuHudPlaceTps(tpsTip, chip); };
      if (typeof zuHudPlaceTps === "function") zuHudPlaceTps(tpsTip, chip);
    }
    /* 精简速率 chip 的布局档位：三档是宽度上限，外宽随内容变、不超过当前档位（v469 起不再固定宽）；档位只由宿主
     * 工具行的真实空间决定，与本 chip 自身宽度无关——空位 = 前导区可用宽度（宿主 flex:1 的
     * [data-composer-leading-actions]）− 同区其它内容（宿主按钮 + 本插件其它 chip）。宿主放不下时会逐级压缩
     * 它自己的按钮（useComposerToolbarFit），所以本 chip 先让位：放不下就在同一次判定里降到装得下的那一档
     * （空位与自身宽度无关，同拍算到底安全；挂载当拍即到位），宿主已在压缩则再让一档、一次只让一档；升档只在
     * 距上一次降档或见到宿主压缩 ≥2s、且空位 ≥ 上一档宽度 + FOLD_HYS 时发生。因宿主压缩而降档后，宿主若因此展开，空位必然
     * 小于刚让出的那一档，升档条件不成立——两侧不会互相拉锯。同区的 Git/系统状态 chip 按对称公式各自升降
     * （gitMeasureAvail），同一拍双双升档撑破一行时，本 chip 的 2s 静默期保证下一轮只有一边先升、另一边
     * 发现空间不够而停住。挂载当拍即量（chip 插入后、宿主 ResizeObserver 之前），空间不够时 chip 已先降档，
     * 宿主不必压缩。找不到宿主前导区（其它宿主/旧布局）或前导区尚无尺寸（窗口最小化、后台分栏）时不分档、
     * 不改动。zuTsbTierNext 是纯函数（回归在 tests/overlay-speed-slot.test.cjs）；测量与写类名在 zuTsbTierSync，
     * 至多每 250ms 量一次（窗口拖窄时两档让位在半秒内完成，宿主按钮的压缩只闪一下；心跳 10Hz 进来只做时间戳比较）。 */
    var ZU_TSB_TIERS = [12.4, 9.7, 6.6];   // em：宽裕（标签+数值+单位）/ 中等（去单位）/ 紧张（仅数值），与 06 分片样式同源
    var ZU_TSB_TIER_MS = { measure: 250, dwell: 2000 };   // 测量至多 4Hz（条内窄宽状态机是逐帧 60Hz）；降档后 2s 静默期
    var tsbTier = 0, tsbTierAt = 0, tsbTightAt = 0;
    function zuTsbTierNext(cur, tight, room, emPx, hys, mayRise) {
      while (cur < ZU_TSB_TIERS.length - 1 && room < ZU_TSB_TIERS[cur] * emPx) cur++;   // 放不下：同一次判定直接降到装得下的那一档（空位与自身宽度无关，所以算到底是安全的；挂载当拍就到位，宿主不必先压缩）
      if (cur < ZU_TSB_TIERS.length - 1 && tight) return cur + 1;                       // 宿主已在压缩：让一档，一次只让一档（防拉锯证明依赖这一点）
      if (cur > 0 && mayRise && room >= ZU_TSB_TIERS[cur - 1] * emPx + hys) return cur - 1;   // 升档：一次一档，带迟滞与静默期
      return cur;
    }
    function zuTsbTierSync(chip) {
      var lead = chip.closest("[data-composer-leading-actions]"), content = chip.closest("[data-composer-leading-content]");
      var now = Date.now();
      if (!lead || !content || !lead.parentElement) {   // 无宿主前导区：不分档
        if (tsbTier) { tsbTier = 0; chip.classList.remove("zu-speed-mid", "zu-speed-tight"); }
        return;
      }
      if (now - tsbTierAt < ZU_TSB_TIER_MS.measure) return;
      var leadW = lead.getBoundingClientRect().width;
      if (!(leadW > 0)) return;   // 尚无尺寸：不判定（否则空位算成 0 会误降到最窄档）
      tsbTierAt = now;
      var root = lead.parentElement;
      var room = leadW - (content.getBoundingClientRect().width - chip.getBoundingClientRect().width);
      var tight = !!(root.querySelector("[data-composer-compact]") || root.dataset.composerProviderCompact || root.dataset.composerModelIcon);
      if (tight) tsbTightAt = now;
      var next = zuTsbTierNext(tsbTier, tight, room, parseFloat(getComputedStyle(chip).fontSize) || 13, FOLD_HYS,
        now - tsbTightAt >= ZU_TSB_TIER_MS.dwell);
      if (next === tsbTier) return;
      if (next > tsbTier) tsbTightAt = now;   // 刚让过位：静默期内不回升
      tsbTier = next;
      chip.classList.toggle("zu-speed-mid", next === 1);
      chip.classList.toggle("zu-speed-tight", next === 2);
    }
    function syncTpsChip() {
      if (state.theme !== "compact") { restoreTpsChip(); return; }   // v146：速率 chip 是精简模式专属载体
      if (inactive()) { restoreTpsChip(); return; }
      var v = tpsChipView();
      if (!v) { restoreTpsChip(); return; }
      /* v147 挂载面（用户规格）：前导区、git chip 左侧——git 在时插它前面；git 不在时占其
       * 锚位（cua-entry 后方/前导区末尾），git 出现后两侧兜回收敛为 [锚][速率][git]
       * （git 的兜回容忍速率占相邻位，见 enhanceGitChip，否则逐拍互相拉锯）。
       * 前导区发现失败（异形布局）回落尾随区：重置卡/额度组 wrapper 左侧（v146 原挂载面）。 */
      var host = null, insBefore = null, afterNode = null;   // insBefore=插其前；afterNode=挂其后（锚位语义，与 git chip 同款）
      var mount = null;
      try { mount = gitMount(); } catch (e) { }
      if (mount) {
        host = mount.wrap;
        var g = null;
        for (var gi = 0; gi < host.children.length; gi++) {
          if (host.children[gi].classList && host.children[gi].classList.contains("zu-git")) { g = host.children[gi]; break; }
        }
        if (g) insBefore = g;            // git 在：速率紧贴其左
        else afterNode = mount.after;    // git 不在：占其锚位（cua-entry 后方；after=null=前导区末尾）
      } else {
        var btn = null;
        try { btn = (ctxBtnCache && ctxBtnCache.isConnected) ? ctxBtnCache : (cardCache ? cardCache.querySelector(ZU_CTX_TRIGGER) : null); } catch (e) { }
        if (!btn || !btn.parentElement || !btn.parentElement.parentElement) { restoreTpsChip(); return; }
        var wrap = btn.parentElement;
        host = wrap.parentElement;   // 工具行（group/toolbar）：与重置卡/额度组同一 React 兄弟插入区
        insBefore = wrap;
        for (var r = 0; r < host.children.length; r++) {
          if (host.children[r].classList && host.children[r].classList.contains("zu-ctxrst")) { insBefore = host.children[r]; break; }
        }
      }
      var chip = tpsChipCache;
      if (!chip || !chip.isConnected || chip.parentElement !== host) {
        /* 性能 HUD V4.1：被换掉的 chip 若正锚着浮层，浮层一并收起——之后联动重定位会按这个已脱离 DOM 的
         * 旧 chip（矩形全 0）算到视口角落；收起同时撤掉它的重定位钩子与请求选择（hideTpsTip → reset） */
        if (chip && chip.isConnected) {
          if (typeof tpsTipFor !== "undefined" && tpsTipFor === chip && typeof hideTpsTip === "function") hideTpsTip();
          chip.remove();
        }
        chip = null;
        for (var i = 0; i < host.children.length; i++) {   // 复用遗留节点防双 chip（同额度 chip）
          if (host.children[i].classList && host.children[i].classList.contains("zu-tsb")) { chip = host.children[i]; break; }
        }
        if (!chip) {
          chip = document.createElement("span");
          chip.className = "zu-tsb";
          chip.tabIndex = 0;
          host.appendChild(chip);
        }
        /* v155：新建与跨代采纳统一走挂装（__zuWired 防重）；遗留节点上的旧代监听随
         * __zuOpen 缺失一并补齐，否则热更采纳的 chip 悬停/键盘/设置入口全部失效。 */
        if (!chip.__zuWired) wireTpsChip(chip);
        tpsChipCache = chip;
        tsbTier = 0; tsbTierAt = 0;   // 新挂或换宿主：档位从头量（本拍末尾即量，见 zuTsbTierSync）
        chip.classList.remove("zu-speed-mid", "zu-speed-tight");
      }
      var misplaced;
      /* 用 nextElementSibling 判位（nextSibling 会被文本节点打乱，造成每拍重插） */
      if (insBefore) misplaced = chip.nextElementSibling !== insBefore;
      else misplaced = (afterNode ? afterNode.nextElementSibling !== chip : host.lastElementChild !== chip);   // 锚位语义同 git 兜回（下一元素已是自己=就位，不得自插）
      if (misplaced) host.insertBefore(chip, insBefore ? insBefore : (afterNode ? afterNode.nextElementSibling : null));
      /* v298（用户拍板）：chip=最后一轮真实速度（去「均」前缀与会话均）。格面走展示模型
       * （标签+数值+单位）：实时态的数值与档位色取同一展示快照；
       * 回退态档位色按面上数字（最后一轮）分档——v.band 是会话均的档，只供 tooltip 左卡。
       * v476（用户裁定）：有会话均而没有最近一段速度时不再留空（chip 无图标，留空即空壳）——面=「均 X t/s」，
       * 标签「均」与最后一轮真实速度区分，档位色按会话均；有最近一段速度时仍是 v298 的面。 */
      var avgFace = v.kind !== "live" && !(v.dbTps > 0) && v.sessAvg > 0;
      var fv = v.kind === "live" ? (v.face || v.sv) : { kind: "real", db: true, speedValue: avgFace ? v.sessAvg : (v.dbTps > 0 ? v.dbTps : null), avgFace: avgFace };
      var txt = v.kind === "live" ? v.sv.text : (v.dbTps > 0 ? v.dbTps + " t/s" : avgFace ? L("会话均 ", "session average ") + v.sessAvg + " t/s" : "");
      var fbBand = avgFace ? tpsBand(v.sessAvg) : (v.dbTps > 0 ? tpsBand(v.dbTps) : null);
      var cls = "zu-live " + (v.kind === "live" ? fv.cls + (fv.word ? " zu-shimmer" : "") + (fv.kind === "estimate" ? " zu-est" : "") : (fbBand ? fbBand.cls : "dim"));
      /* v464：chip 按内容定宽，长计时面（≥1h）保留状态词（固定宽的速度格才不出；autoWidth=true） */
      var face = zuSpeedFaceHtml(fv, true);
      var sig = v.kind + "|" + cls + "|" + face;
      if (chip.__zuSig !== sig) {   // 幂等：内容没变不重建，悬停/焦点态不被打断
        chip.__zuSig = sig;
        /* 标签/数值/单位三 item 与条内速度格同构（间距由 gap 提供，v326 机制延续）
         * v757：走树同步——数值与档位色变化只改文字节点与 class，三个 span 不拆不重建 */
        if (typeof zuHtmlSync === "function") zuHtmlSync(chip, '<span class="' + cls + '">' + face + "</span>");
        else chip.innerHTML = '<span class="' + cls + '">' + face + "</span>";
        chip.setAttribute("aria-label", L("生成速度 ", "Generation speed ") + txt);
      }
      var prevT = chip.__zuT;
      chip.__zuT = { v: v, view: lastView, buildTip: tpsChipTipHTML,
        /* v255：轮表与筛选/悬停状态随 chip 包走，10Hz 心跳不重置用户选择；v384 加 speedDays */
        speedHistory: (state.data && state.data.speed_history) || (prevT && prevT.speedHistory) ||
          (typeof lastSpeedHistory !== "undefined" && lastSpeedHistory) || null,
        speedDays: (state.data && state.data.speed_days) || (prevT && prevT.speedDays) ||
          (typeof lastSpeedDays !== "undefined" && lastSpeedDays) || null,
        sessId: (lastView && lastView.session && lastView.session.sid) || "",
        speedHover: prevT && typeof prevT.speedHover === "number" ? prevT.speedHover : -1,
        speedLive: v.kind === "live" ? v.sv : null };
      var lite = bar.classList.contains("zu-light");
      syncCtxLite(chip, lite);
      chip.classList.toggle("zu-light", lite);   // 速率档色的浅色组按 .zu-light 祖先匹配（条隐藏后祖先缺失，类挂 chip 自身补链）
      if (tpsTipFor === chip) showTpsTip(chip);   // 悬停中随心跳/推送刷新：签名不变不重建
      zuTsbTierSync(chip);
    }
    function restoreTpsChip() {
      if (!tpsChipCache) return;
      if (tpsTipFor === tpsChipCache) hideTpsTip();
      try { tpsChipCache.remove(); } catch (e) { }
      tpsChipCache = null;
    }

    /* ---------- v96 套餐额度 chip：原生上下文按钮左侧 ----------
     * 挂载面与按钮增强同源：wrapper（tooltip-trigger span）的 React children 只有 button，
     * 前插的手动节点不受 reconcile 清理；双 reapply（render 数据点 + heavy 对账点）兜回位置
     * 与内容；dispose / 关闭开关 / 无数据一律摘除。显示门控：开关开 + 本 pane 会话已有完成的
     * main_turn（provider_id 已知）+ provider 为内置套餐档；自定义 provider 隐藏，团队档给
     * 不支持提示。数据账号级（快照 quota 字段），同套餐换模型只换 tooltip 高亮不重查。 */
    function quotaBandOf(pct) { return bandOf(QUOTA_BANDS, pct); }
    /* OpenCode Go 不按模型换算（v447 撤回 v385，issue #453）：/console/api/go/status 的 meters
     * 是账号共享额度池本身（额度口径金额，请求按各模型月度额度折算计入同一池），窗口的
     * total、used、percent 一律原样展示。官方各模型「月度额度」只是整月单用该模型时的标价
     * 用量覆盖，不是独立池；按它放大总额会把官方已用比例改坏（issue #453：月窗已用 40.33%
     * 曾被显示成 24.2%）。规格 opencode-model-allowance.md（git 历史）。 */
    /* chip 分段：每个窗口一段（5时/7天/月；2026-11-17 用户规格：5小时→5时、本月→月，
     * 全档统一短标签，tooltip 保留「5小时窗口/本月窗口」全称），各自按已用 % 上档位色；余额类型一段（阶段 3 数据源接入即用） */
    function quotaSegs(q) {
      var w = q && q.windows, out = [];
      if (!w) return out;
      var defs = [["daily", "今日", "1d"], ["fiveHour", "5时", "5h"], ["weekly", "7天", "7d"], ["monthly", "月", "1mo"], ["plan", "套餐", "plan"]];
      for (var i = 0; i < defs.length; i++) {
        var e = w[defs[i][0]];
        /* isFinite 门：NaN/±Infinity 不进分段，绝不落成正常色（v127） */
        if (e && typeof e.percent === "number" && isFinite(e.percent)) out.push({ label: L(defs[i][1], defs[i][2]), key: defs[i][0], pct: e.percent });
      }
      return out;
    }

    /* ---------- v382 套餐额度 chip 工具栏四级响应式----------
     * 以下纯函数只读数据、不触 DOM，供 VM 单测；模块级 seam 暴露给测试夹具。
     * 显示形态（L0 完整 / L1 紧凑 / L2 摘要 / L3 最小）不是固定屏幕宽度，由真实工具栏
     * 可用宽度选。档位色、quotaRemain 口径、Tooltip 数据一律沿用旧链，不在本层重算。 */
    var QUOTA_SHORT = {
      daily: ["今日", "1d"], fiveHour: ["5时", "5h"], weekly: ["7天", "7d"], monthly: ["月", "1mo"], plan: ["套餐", "plan"]
    };
    function quotaShortLabel(seg, lang) {
      if (!seg) return "";
      var pair = QUOTA_SHORT[seg.key];
      if (!pair) return seg.label;
      return lang === "en" ? pair[1] : pair[0];
    }
    /* 主展示窗口：告警（原始已用≥90=crit/exc）优先，exc>crit；同级按既有顺序稳定取首个；
     * 无告警时取第一个有明确短周期的窗口（daily/fiveHour/weekly），否则取第一个有效窗口。
     * 一律用原始已用 pct，quotaRemain 不影响选择与严重度。 */
    function pickQuotaPrimary(segs) {
      if (!segs || !segs.length) return null;
      var sev = function (pct) { return pct >= 100 ? 3 : pct >= 90 ? 2 : 0; };
      var best = null, bestSev = 0;
      for (var i = 0; i < segs.length; i++) {
        var s = sev(segs[i].pct);
        if (s > bestSev) { bestSev = s; best = segs[i]; }
      }
      if (best) return best;
      for (var j = 0; j < segs.length; j++) {
        if (segs[j].key === "daily" || segs[j].key === "fiveHour" || segs[j].key === "weekly") return segs[j];
      }
      return segs[0];
    }
    /* 候选显示串：L0/L1 全窗口，L2 主窗口+N，L3 图标+主窗口(可退化纯图标)。
     * 每项 {html, aria}；aria 恒用完整 segs（所有窗口真实信息），不因收缩裁剪。 */
    function quotaCandidates(mode, lang, remain, bands, bandOfFn) {
      var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
        return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
      }); };
      var full = [];
      try { full = (mode && mode.segs) || []; } catch (e) { }
      /* 非窗口形态（余额/Key剩余/info/team/error/quotaSummary）保持既有单段 html/aria 原样，
       * 不进多窗口候选构造（原有语义逐字不动）；外层只决定是否收窄占位。 */
      if (!mode || mode.kind !== "value" || !full.length) {
        var unchanged = { html: (mode && mode.html) || "", aria: (mode && mode.aria) || "" };
        /* 最小档退为额度图标（保留完整 aria + Tooltip 数据），避免窄屏直接隐藏单段形态。 */
        var qico = '<svg class="zu-qico zu-qb-calm" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" ' +
          'stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<path d="M12 3 3 8l9 5 9-5-9-5Z"/><path d="m3 13 9 5 9-5"/><path d="m3 17 9 5 9-5"/></svg>';
        return { L0: unchanged, L1: unchanged, L2: unchanged, L3: unchanged, L3I: { html: qico, aria: unchanged.aria } };
      }
      var primary = pickQuotaPrimary(full);
      var shownPct = function (pct) { return Math.round(remain ? quotaRemainPct(pct) : pct); };
      var segHtml = function (seg, short) {
        var label = short ? quotaShortLabel(seg, lang) : seg.label;
        return zuQuotaSegHtml(esc(label), shownPct(seg.pct), bandOfFn(bands, seg.pct));
      };
      var fullSegs = function (short, sep) {
        return full.map(function (s) { return segHtml(s, short); }).join('<span class="zu-qsep">' + sep + "</span>");
      };
      var warn = mode.warn ? mode.warn : "";
      var fullAria = (remain ? L("套餐剩余 ", "Plan remaining ") : L("套餐已用 ", "Plan used ")) +
        full.map(function (s) { return s.label + " " + shownPct(s.pct) + "%"; }).join(L("，", ", "));
      var extra = full.length > 1 ? '<span class="zu-qextra">+' + (full.length - 1) + "</span>" : "";
      var icon = function (cls) {
        return '<svg class="zu-qico ' + (cls || "") + '" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" ' +
          'stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<path d="M12 3 3 8l9 5 9-5-9-5Z"/><path d="m3 13 9 5 9-5"/><path d="m3 17 9 5 9-5"/></svg>';
      };
      var pcls = primary ? bandOfFn(bands, primary.pct) : "zu-qb-calm";
      var pshort = primary ? quotaShortLabel(primary, lang) : "";
      var pval = primary ? shownPct(primary.pct) : 0;
      var warnOnly = mode && mode.kind !== "value" ? mode.html : "";
      var l0 = full.length ? fullSegs(false, "|") + warn : warnOnly;
      var l1 = full.length ? fullSegs(true, "·") + warn : warnOnly;
      var l2 = primary ? segHtml(primary, true) + extra + warn : warnOnly;
      var l3full = primary ? icon(pcls) + '<span class="zu-qseg ' + pcls + '">' + esc(pshort) + " " + pval + "%</span>" + warn : warnOnly;
      var l3icon = icon(pcls) + warn;   // 极窄档也保留 ⚠：错误/过期态比宽度更重要（收口 review）
      return {
        L0: { html: l0, aria: fullAria || (mode && mode.aria) || "" },
        L1: { html: l1, aria: fullAria || (mode && mode.aria) || "" },
        L2: { html: l2, aria: fullAria || (mode && mode.aria) || "" },
        L3: { html: l3full, aria: fullAria || (mode && mode.aria) || "" },
        L3I: { html: l3icon, aria: fullAria || (mode && mode.aria) || "" }
      };
    }
    /* 选级：candidates 顺序从最完整到最简，avail 为额度 chip 可用宽度（<0 视为无法容纳）；
     * measure 为候选自然宽测量函数（返回 px）。展开迟滞只在"当前等级更简、新等级更完整"时
     * 要求 avail >= need + hyst；收缩无迟滞，立即降级。返回选中等级 key。
     * hidden=极限降级（连最简都放不下）；rank.hidden 置为最紧凑侧，使从 hidden 回展也按同一迟滞门控，防临界抖动反复建销节点。 */
    function pickQuotaDisplayLevel(order, avail, measure, current, hyst) {
      var h = hyst || 0;
      var rank = {};
      for (var i = 0; i < order.length; i++) rank[order[i]] = i;
      rank.hidden = order.length;   // hidden 是最紧凑侧（rank 最大）：从 hidden 回展需 +hyst，防临界抖动反复建销节点
      for (var j = 0; j < order.length; j++) {
        var key = order[j], need = measure(key);
        if (avail < need) continue;
        if (current && rank[key] < rank[current] && avail < need + h) continue;
        return key;
      }
      return "hidden";   // 连最简都放不下：极限降级（隐藏 chip）
    }
    /* 以下 DOM 适配常量/变量必须先声明再暴露测试缝（var 只提升声明不提升赋值，
     * 曾因缝对象先赋值引用 QUOTA_ORDER 得到 undefined 埋隐患）。 */
    var QUOTA_ORDER = ["L0", "L1", "L2", "L3", "L3I"];
    var QUOTA_HYST = 20;   // 展开迟滞 16–24px；收缩无迟滞
    var QUOTA_SAFE_GAP = 8;   // 与 leading 内容保持的最小安全间距
    var quotaMeasureOverride = null;   // 测试注入点（VM 无真实布局）；生产恒 null
    var quotaAvailSig = "", quotaAvailVal = 0;   // avail 测量签名缓存：render+heavy 双调用点同几何零强制 layout
    /* 结果级签名缓存（specs/quota-chip-responsive.md「quotaApplyLevel 结果级签名缓存」）：
     * 内容签名（形态 kind + 面串 html + chip 在显）与 chip 节点身份不变、且上次 avail 为有效
     * 数值时，quotaApplyLevel 直接复用上次选级，全程零布局读取（每帧重复测量曾占渲染进程
     * 主线程 2.26%）；容器尺寸变化由实测锚上的 ResizeObserver（quotaWatchTargets）失效并即时
     * 重选级。avail=null（行未标定/leading 锚缺失）不缓存，保持逐拍重测的 fail-safe 行为。 */
    var quotaLevelSig = "", quotaLevelChip = null, quotaLevelVal = "", quotaLevelCand;
    var quotaAvailRow = null, quotaAvailLead = null;   // 最近一次成功实测的行/leading 锚（供尺寸观察订阅）
    var quotaRowObs = null, quotaWatchRow = null, quotaWatchLead = null, quotaMeasureBusy = false;
    var quotaLeadFound = null;   // quotaLeadingRight 最近命中的 leading 锚节点（随每次解析重置）
    if (typeof window !== "undefined") {
      var quotaSeamInst = {};   // 实例级令牌：缝按实例创建覆盖赋值，dispose 据此只删本实例（最后创建者）的缝
      window.__zusageQuotaFns = {
        quotaShortLabel: quotaShortLabel, pickQuotaPrimary: pickQuotaPrimary,
        quotaCandidates: quotaCandidates, pickQuotaDisplayLevel: pickQuotaDisplayLevel,
        quotaMeasureAvail: quotaMeasureAvail, quotaLeadingRight: quotaLeadingRight,
        QUOTA_BANDS: QUOTA_BANDS, QUOTA_ORDER: QUOTA_ORDER, QUOTA_HYST: QUOTA_HYST,
        /* issue 982：多来源解析器与折叠候选（00 分片纯函数层；延迟求值的 all() 一并带出） */
        zuQuotaResolveIds: zuQuotaResolveIds, zuQuotaPinnedSubset: zuQuotaPinnedSubset,
        zuQuotaSubSignature: zuQuotaSubSignature, zuQuotaLegacyFixedId: zuQuotaLegacyFixedId,
        zuQuotaFoldOrder: zuQuotaFoldOrder, zuQuotaFoldParse: zuQuotaFoldParse,
        /* Quota Monitor 1.1 R2：可区分简称 / 展示名 / 固定表写入规范化 / 组内预算（00 分片纯函数层） */
        zuQuotaAliasOf: zuQuotaAliasOf, zuQuotaAliasTable: zuQuotaAliasTable, zuQuotaIdCompare: zuQuotaIdCompare, zuQuotaDisplayName: zuQuotaDisplayName,
        zuQuotaPinListCommit: zuQuotaPinListCommit, zuQuotaGroupRoom: zuQuotaGroupRoom, ZU_QUOTA_SOURCE_MAX: ZU_QUOTA_SOURCE_MAX,
        quotaLeafNatural: quotaLeafNatural,   // R2（复审）：可收缩宿主项的自然宽——真实几何下单测（后代多于 24 个、绝对定位裁剪盒）
        __zuInst: quotaSeamInst,
        all: function () { return {
          quotaShortLabel: quotaShortLabel, pickQuotaPrimary: pickQuotaPrimary, quotaCandidates: quotaCandidates,
          pickQuotaDisplayLevel: pickQuotaDisplayLevel, quotaMeasureAvail: quotaMeasureAvail,
          quotaLeadingRight: quotaLeadingRight,
          QUOTA_BANDS: QUOTA_BANDS, QUOTA_ORDER: QUOTA_ORDER, QUOTA_HYST: QUOTA_HYST,
          zuQuotaResolveIds: zuQuotaResolveIds, zuQuotaPinnedSubset: zuQuotaPinnedSubset,
          zuQuotaSubSignature: zuQuotaSubSignature, zuQuotaLegacyFixedId: zuQuotaLegacyFixedId,
          zuQuotaFoldOrder: zuQuotaFoldOrder, zuQuotaFoldParse: zuQuotaFoldParse,
          zuQuotaAliasOf: zuQuotaAliasOf, zuQuotaAliasTable: zuQuotaAliasTable, zuQuotaIdCompare: zuQuotaIdCompare, zuQuotaDisplayName: zuQuotaDisplayName,
          zuQuotaPinListCommit: zuQuotaPinListCommit, zuQuotaGroupRoom: zuQuotaGroupRoom, ZU_QUOTA_SOURCE_MAX: ZU_QUOTA_SOURCE_MAX,
          quotaLeafNatural: quotaLeafNatural
        }; },
        setMeasureOverride: function (fn) { quotaMeasureOverride = fn; quotaInvalidateMeasure(); },
        /* issue 982：状态栏额度格的余量 / 当前档位（测试与诊断缝；只读）。R2 增补：面串写入次数、片段构造次数、缓存条目数——
         * 同形同值快照重复拍时这三项都不应增长。 */
        quotaBarDebug: function () {
          var cell = quotaBarCell();
          if (!cell) return null;
          var geo = quotaBarGeo(cell);
          return { level: quotaBarLevel, geoSig: quotaBarGeoSig, baseSig: quotaBarBaseSig, measureCalls: quotaBarMeasureCalls,
            writes: quotaBarWrites, fragBuilds: quotaFragBuilds, cacheItems: quotaMeas ? quotaMeas.items.size : 0,
            width: cell.getBoundingClientRect().width, mount: geo ? geo.mount : null, sig: geo ? geo.sig : "", avail: quotaBarAvailDebug, raw: quotaBarGeoDbg };
        },
        /* issue 982 复审 4：浮窗拖拽态只读诊断缝——销毁浮窗必须清掉拖拽态，否则重挂后
         * positionQuotaFloat 早退、浮窗不可见直到下一次拖拽完成（回归靠它锁定）。 */
        quotaFloatDebug: function () { return { drag: quotaFloatDrag ? { id: quotaFloatDrag.id } : null, cache: !!quotaFloatCache }; },
        /* Quota Monitor 1.1 R2：工具栏多来源组的选级诊断缝（只读）——余量与各候选的估算宽（纯算术，不触 DOM）。 */
        quotaGrpDebug: function () {
          if (!quotaGrpDebugVal) return null;
          var needs = {};
          for (var i = 0; i < quotaGrpDebugVal.order.length; i++) { var k = quotaGrpDebugVal.order[i]; needs[k] = quotaGrpDebugVal.need(k); }
          return { avail: quotaGrpDebugVal.avail, level: quotaGrpLevel, needs: needs, fragBuilds: quotaGrpDebugVal.fragBuilds, cacheItems: quotaMeas ? quotaMeas.items.size : 0 };
        }
      };
    }
    function quotaMeasureProbe() {
      if (quotaRespProbe && quotaRespProbe.isConnected) return quotaRespProbe;
      var probe = document.createElement("span");
      probe.className = "zu-qmeasure";   // 独立类名（不复用 .zu-quota），避免全局 querySelector/DOM 自清误命中离屏节点
      probe.style.cssText = "position:absolute;left:-10000px;top:0;visibility:hidden;pointer-events:none;width:max-content";
      probe.setAttribute("aria-hidden", "true");
      (document.body || document.documentElement).appendChild(probe);
      quotaRespProbe = probe;
      return probe;
    }
    function quotaMeasureWidth(html, levelKey) {
      var probe = quotaMeasureProbe();
      /* 档位属性与候选串同源更新：探针按该档盒模型测宽（L1 gap 收紧、+N 缩小字号——
       * CSS 镜像规则见 06 分片 .zu-qmeasure[data-zusage-qlevel]）。 */
      if (levelKey) probe.setAttribute("data-zusage-qlevel", levelKey);
      else probe.removeAttribute("data-zusage-qlevel");
      if (probe.__zuHtml !== html) {   // 候选串没变不重写/不重排（render+heavy 双调用点高频）
        probe.innerHTML = html;
        probe.__zuHtml = html;
        try { probe.__zuW = probe.getBoundingClientRect().width || 0; } catch (e) { probe.__zuW = 0; }
      }
      return probe.__zuW;
    }
    /* leading 内容右缘：优先宿主 [data-composer-leading-content]（shrink-0 内容定宽，不随
     * trailing 增宽移动），回退本插件 Git chip 右缘；找不到返回 null → fail-safe 保持 L0。 */
    function quotaLeadingRight(btn) {
      quotaLeadFound = null;
      var node = btn;
      for (var depth = 0; node && depth < 8; depth++, node = node.parentElement) {
        var lead = null;
        try { lead = node.querySelector ? node.querySelector("[data-composer-leading-content]") : null; } catch (e) { }
        if (lead && typeof lead.getBoundingClientRect === "function") {
          var r = lead.getBoundingClientRect();
          if (r && r.width > 0 && isFinite(r.right)) { quotaLeadFound = lead; return r.right; }
        }
      }
      try {
        var git = gitChipCache && gitChipCache.isConnected ? gitChipCache : null;
        if (git) {
          var g = git.getBoundingClientRect();
          if (g && g.width > 0 && isFinite(g.right)) { quotaLeadFound = git; return g.right; }
        }
      } catch (e) { }
      return null;
    }
    /* 返回额度 chip 的真实可用宽度；null=无法可靠测量（VM stub / 宿主结构未标定）→ 保持 L0。
     * 不变式（真实 CDP 取证 2026-11-17）：trailing 组右对齐（ml-auto），chip 增宽 Δ 时 chip
     * 左缘左移 Δ、压缩与 leading 内容的空隙，与 leading 右缘的间距 G 满足 chipW+G ≡ 常量——
     * 故 avail = refW + (ref.left − leadingRight) − SAFETY 与 chip 当前宽度无关（自指相消），
     * 收缩/隐藏都不会把它坍缩成 0（hidden 黑洞）。chip 已摘除时 ref=btn、refW=0（此时
     * btn.left − leadingRight 就是纯空隙，加 btnW 反而虚高）。
     * 反面教材：不能用 chip 所在 trailing 行自身 clientWidth 作分母——该行右对齐贴内容，
     * 行宽≈内容宽，相减恒得 ≈0（v382 首版缺陷，chip 摘除后永久隐藏）。 */
    function quotaMeasureAvail(btn, chip, leadingRight) {
      var wrap = btn && btn.parentElement;
      var row = wrap && wrap.parentElement;
      if (!row || typeof row.getBoundingClientRect !== "function") return null;
      /* clientWidth 缺席（VM stub / 脱离布局的临时节点）时无法可靠测量，fail-safe 保持完整档，绝不猜测收窄。 */
      if (typeof row.clientWidth !== "number") return null;
      /* 只在本项目实测过的宿主 trailing 行（overflow:hidden + min-w-0）上启用收缩；
       * 其它宿主版本/测试夹具的行结构未标定，fail-safe 保持 L0，绝不在未知容器上误判隐藏 chip。 */
      if (!row.classList || !row.classList.contains("overflow-hidden") || !row.classList.contains("min-w-0")) return null;
      var L = (typeof leadingRight === "number") ? leadingRight : quotaLeadingRight(btn);
      if (L == null) return null;
      var hasChip = !!(chip && chip.isConnected);
      var ref = hasChip ? chip : btn;
      var rr = null;
      try { rr = ref.getBoundingClientRect(); } catch (e) { }
      if (!rr || !isFinite(rr.left)) return null;
      /* 几何签名：走到这里 ref rect 与 leading 右缘都已读过（每次调用现读），签名只省掉后面的减法、钳位与
       * 锚点记录——render+heavy 高频路径的「零布局读取」来自上层结果级缓存命中，不在这一层。 */
      var sig = Math.round(rr.left) + "|" + Math.round(rr.width) + "|" + Math.round(L) + "|" + (hasChip ? 1 : 0);
      if (sig === quotaAvailSig) return quotaAvailVal;
      var avail = (hasChip ? rr.width : 0) + (rr.left - L) - QUOTA_SAFE_GAP;
      quotaAvailSig = sig;
      quotaAvailVal = isFinite(avail) ? Math.max(0, Math.round(avail)) : 0;
      quotaAvailRow = row; quotaAvailLead = quotaLeadFound;   // 记录本次实测锚，供尺寸观察订阅（quotaWatchTargets）
      return quotaAvailVal;
    }
    /* 尺寸观察（挂实测锚）：行/leading 锚尺寸变化即失效两级缓存并即时重选级——不新增全局
     * resize 监听。实例级归属：restoreInlineQuotaChip/dispose 断开；换锚（React 重建工具行）
     * 幂等重挂；环境无 ResizeObserver（VM 桩缺失等）时退化为逐拍重测的旧行为。 */
    /* 结果级缓存四字段的整体复位：命中要求 chip/sig 相等且 cand 有值，复位后不可能命中。
     * 迟滞的持久等级是 quotaRespLevel——quotaLevelVal 只在缓存命中路径可达，复位时一并清空。 */
    function quotaLevelCacheReset() {
      quotaLevelSig = ""; quotaLevelChip = null; quotaLevelVal = ""; quotaLevelCand = undefined;
      quotaGroupLevelReset();   // issue 982：容器尺寸变化同样使多来源组的选级缓存失效
    }
    function quotaInvalidateMeasure() {
      quotaAvailSig = "";
      quotaLevelCacheReset();
    }
    function quotaWatchTargets(row, lead) {
      if (typeof ResizeObserver !== "function") return;
      if (!quotaRowObs) {
        quotaRowObs = new ResizeObserver(function () {
          if (quotaMeasureBusy) return;   // 测量过程内的尺寸回波不重入
          quotaInvalidateMeasure();
          try { enhanceQuotaChip(); } catch (e) { }   // 尺寸变化即时重选级（对齐旧逐拍重测的响应面）
        });
      }
      if (quotaWatchRow === row && quotaWatchLead === (lead || null)) return;
      try { quotaRowObs.disconnect(); } catch (e) { }
      try { quotaRowObs.observe(row); } catch (e) { }
      if (lead) { try { quotaRowObs.observe(lead); } catch (e) { } }
      quotaWatchRow = row; quotaWatchLead = lead || null;
    }
    function quotaUnwatchTargets() {
      if (quotaRowObs) { try { quotaRowObs.disconnect(); } catch (e) { } }
      quotaWatchRow = null; quotaWatchLead = null;
      quotaInvalidateMeasure();
    }
    function quotaApplyLevel(chip, mode, btn) {
      if (quotaMeasureOverride) {
        var r = quotaMeasureOverride(mode, state.lang, state.quotaRemain === 1, QUOTA_BANDS, bandOf, quotaRespLevel);
        chip.__zuQLevel = r.level; quotaRespLevel = r.level;
        chip.setAttribute("data-zusage-qlevel", r.level);
        return r.candidates[r.level];
      }
      /* 结果级签名缓存命中：额度文案/档位/显隐与 chip 节点都没变 → 直接复用上次选级，零布局读取。
       * 缓存只在「本拍拿到有效实测（avail!==null）且环境有 ResizeObserver」时写入（见下）：
       * 容器尺寸变化由实测锚上的 ResizeObserver 失效（quotaInvalidateMeasure），restore/重挂/
       * setMeasureOverride 显式失效；节点身份变化（首次挂载/摘除重建）必未命中，当拍仍立即量。 */
      var sig = mode.kind + "|" + (mode.html || "") + "|" + (chip.isConnected ? 1 : 0);
      if (quotaLevelChip === chip && quotaLevelSig === sig && quotaLevelCand !== undefined) {
        chip.__zuQLevel = quotaLevelVal; quotaRespLevel = quotaLevelVal;
        chip.setAttribute("data-zusage-qlevel", quotaLevelVal);
        return quotaLevelCand;
      }
      var cands = quotaCandidates(mode, state.lang, state.quotaRemain === 1, QUOTA_BANDS, bandOf);
      /* 非窗口形态（余额/info/team/error/quota）保持单行原样，只走 L0/L3I 两态，不做多窗口压缩。 */
      var order = mode.kind === "value" ? QUOTA_ORDER : ["L0", "L3I"];
      quotaMeasureBusy = true;   // 测量过程内 RO 回波不重入（enhanceQuotaChip 不得重入本函数）
      try {
        var avail = quotaMeasureAvail(btn, chip);
        var level = "L0";
        /* 结果缓存的前置条件：本拍是有效实测，且有 ResizeObserver 给实测锚兜底失效。
         * 未标定行的 null 结果（fail-safe L0）不入缓存——行随后被标定、leading 锚稍后出现时下一拍
         * 即重测；无 ResizeObserver（VM 桩缺失等）时 quotaWatchTargets 挂不上观察、缓存没有失效
         * 源，退化为逐拍重测的旧行为。 */
        var cacheable = avail !== null && typeof ResizeObserver === "function";
        if (avail !== null) {
          var measure = function (key) { return quotaMeasureWidth(cands[key].html, key); };
          /* current 取实例级持久等级：极限降级摘除节点后重建也不丢迟滞态，防 hidden↔L0 震荡。 */
          var chosen = pickQuotaDisplayLevel(order, avail, measure, quotaRespLevel, QUOTA_HYST);
          /* pick 返回 "hidden"=连纯图标都放不下：极限降级隐藏 chip（不遮挡原生控件），
           * 恢复宽度后 pick 按 hidden 的 rank 迟滞回展；避免临界抖动反复建销节点。
           * hidden 不写结果缓存：摘除态每拍重建 chip 节点（身份必变）本就逐拍重测。 */
          if (chosen === "hidden") { chip.__zuQLevel = "hidden"; quotaRespLevel = "hidden"; chip.setAttribute("data-zusage-qlevel", "hidden"); return null; }
          level = chosen;
          if (quotaAvailRow) quotaWatchTargets(quotaAvailRow, quotaAvailLead);   // 实测锚就位后挂尺寸观察
        }
        if (cacheable) {
          quotaLevelChip = chip; quotaLevelSig = sig; quotaLevelVal = level; quotaLevelCand = cands[level];
        } else quotaLevelCacheReset();   // 不留「三清一留」的半失效态
        chip.__zuQLevel = level;
        quotaRespLevel = level;
        chip.setAttribute("data-zusage-qlevel", level);
        return cands[level];
      } finally { quotaMeasureBusy = false; }
    }
    function quotaChipMode() {
      if (!state.quotaEnabled) return null;
      /* 会话有请求历史 → 跟随本会话最近完成的请求；无历史（新会话/刚切模型）→ 跟随快照
       * 顶层 provider_fallback（账号最近套餐档），消除切模型到首请求完成的 chip 空窗。 */
      var prov = effectiveQuotaProvider();
      if (!prov) return null;
      /* Quota Monitor 1.1 R2 身份：当前来源按完整 id 解析条目（quotaCurrentEntry），真实支持状态依适配器条目判断——
       * 团队条目有效就显示团队自己的数据；团队条目缺失或不可展示才给静态提示。绝不回退到个人条目（08 分片把团队档的
       * provider 映射到个人族 id，lastQuota 在团队会话里是个人数据）。 */
      var team = /^account:(bigmodel|zai)-team-coding-plan$/.test(prov);
      var entry = quotaCurrentEntry(), mode = entry ? quotaModeForEntry(entry) : null;
      if (mode && !(team && mode.kind === "info")) return mode;   // 团队条目「未配置 / 不支持」仍走下面的团队说明
      if (team) return { kind: "team", html: '<span class="zu-qwarn">⊘</span>', aria: L("团队套餐额度暂不支持", "Team plan quota not supported yet") };   // 静态提示不依赖数据
      return null;
      /* 按 provider 选源：内置 account:* → family 源；自定义 → byProvider 映射（主进程
       * noteProvider 时记录），未映射的自定义不出 chip。多窗异 provider 各取各的源。 */
    }
    function quotaModeForEntry(q) {
      if (!q) return null;
      var st = q.status;
      if (st === "disabled") return null;   // 源被 ⚙ 显式关闭：尊重显式关闭，不展示
      if (st === "not_configured" || st === "unsupported") {   // v111 不再静默隐藏：中性灰提示引导去 ⚙ 配置
        var dimTxt = st === "not_configured" ? L("额度 未配置", "Quota unset") : L("额度 暂不支持", "Quota unsupported");
        return { kind: "info", html: '<span class="zu-qseg dim">' + dimTxt + "</span>", aria: dimTxt };
      }
      var warn = (st !== "ok" && st !== "idle") ? '<span class="zu-qwarn">⚠</span>' : "";
      var bal = q.balance;
      if (bal && typeof bal.amount === "number" && isFinite(bal.amount)) {
        var amt = quotaBalanceText(bal);
        return { kind: "balance", stale: !!q.stale, busy: !!q.busy,
          html: '<span class="zu-qseg zu-qb-calm">' + (state.lang === "en" ? "" : "余额 ") + amt + "</span>" + warn,
          aria: L("余额 ", "Balance ") + quotaBalanceText(bal, true) };
      }
      var segs = quotaSegs(q);
      if (segs.length) {
        var rem = state.quotaRemain === 1;   // v251 显示口径：缺省已用%，开启后剩余%（数字取 100−已用的补数）
        var shownOf = function (pct) { return Math.round(rem ? quotaRemainPct(pct) : pct); };
        var html = segs.map(function (s) {
        /* v127：周期标签拆 zu-qlabel 子节点（静态 L() 文案，安全）——标签与数值同档色同字重成组。
         * textContent 与原有完全一致，aria/tooltip 不受影响。档位色恒按已用原始值判定，不随口径反转。 */
          return '<span class="zu-qseg ' + quotaBandOf(s.pct) + '"><span class="zu-qlabel">' + s.label + '</span> ' + shownOf(s.pct) + "%</span>";
        }).join('<span class="zu-qsep">|</span>');
        return { kind: "value", stale: !!q.stale, busy: !!q.busy, segs: segs, rem: rem, warn: warn,
          html: html + warn,
          aria: (rem ? L("套餐剩余 ", "Plan remaining ") : L("套餐已用 ", "Plan used ")) + segs.map(function (s) { return s.label + " " + shownOf(s.pct) + "%"; }).join(L("，", ", ")) };
      }
      var summary = q.quotaSummary;
      if (summary && typeof summary.remaining === "number" && isFinite(summary.remaining)) {
        var left = quotaBalanceText({ amount: summary.remaining, currency: summary.currency });
        return { kind: "quota", stale: !!q.stale, busy: !!q.busy, html: '<span class="zu-qseg zu-qb-calm">' + L("额度 ", "Quota ") + left + "</span>" + warn,
          aria: L("Key 剩余额度 ", "Key quota remaining ") + quotaBalanceText({ amount: summary.remaining, currency: summary.currency }, true) };
      }
      if (st === "ok" || st === "idle") return null;   // 还没有可显示的窗口（首查在途/接口回空）
      return { kind: "error", html: '<span class="zu-qwarn">⚠</span>', aria: quotaStatusText(st) || st };
    }
    /* ---------- issue 982 多来源额度组（仅固定 / 当前＋固定）----------
     * 跟随当前（以及混合模式下只有当前一项）仍走下方 enhanceQuotaChip 的单源路径，行为逐字不变。来源模式含
     * 固定时走本段：展示列表由 zuQuotaResolveIds 解析；每个来源一个子项——data-zusage-src＝完整来源 id、
     * data-zu-key＝稳定键，zuHtmlSync 据此按 id 复用节点（数据没变不重建）；点击 / 悬停 / 键盘命中精确来源；
     * 直显数量与名称样式按真实工具栏可用宽度选级，与单源 chip 共用 pickQuotaDisplayLevel 的迟滞。 */
    var quotaGroupOpen = "";
    var quotaGrpSig = "", quotaGrpChip = null, quotaGrpLevel = "", quotaGrpCands = null, quotaGrpDebugVal = null;
    function quotaGroupLevelReset() { quotaGrpSig = ""; quotaGrpChip = null; quotaGrpLevel = ""; quotaGrpCands = null; }
    function quotaPinnedArraySupported() {   // 运行中的引导层是否已认 fixedSourceIds 数组（旧引导层只认单值 fixedSourceId）
      var pu = state.pluginUpdate;
      if (!pu || typeof pu !== "object") return true;   // 尚未收到主进程状态：先按支持处理，避免启动瞬间误报「待重启」
      return pu.quotaPinnedArray === true;
    }
    /* 固定来源只按完整 id 在 lastQuotaAll.sources 里做自有属性精确查（防原型链键名）；查不到就是查不到——
     * 不回退别的账号，也不回退当前源。家族被 ⚙ 显式停用时按停用处理。 */
    function quotaEntryOf(id) {
      var sources = lastQuotaAll && lastQuotaAll.sources;
      if (typeof id !== "string" || !id || !sources || typeof sources !== "object" ||
          !Object.prototype.hasOwnProperty.call(sources, id)) return null;
      var entry = sources[id];
      if (!entry || typeof entry !== "object") return null;
      if ((state.quotaSources || []).some(function (s) { return s.id === quotaFamilyPart(id) && s.status === "disabled"; })) return { status: "disabled" };
      return entry;
    }
    function quotaFamilyPart(id) { id = String(id || ""); var c = id.indexOf(":"); return c < 0 ? id : id.slice(0, c); }
    /* 当前来源 id：个人 / 自定义走分屏映射 quotaSourceId（account:* 内置套餐 → family 源，自定义 provider →
     * 主进程 byProvider 显式映射）；团队套餐走 family-team 源。空值 / 重复 marker / 会话切换期间 quotaSourceId
     * 为空，当前项即缺席——绝不借别的 pane 的当前来源。 */
    function quotaCurrentId() {
      var team = /^account:(bigmodel|zai)-team-coding-plan$/.exec(effectiveQuotaProvider() || "");
      return team ? team[1] + "-team" : (quotaSourceId || "");
    }
    function quotaPinnedMode(entry) {   // 固定项按 id 精确解析：查不到 / 停用 / 暂无数据给不可用占位（文案同浮窗）
      if (!entry) return { kind: "unavailable", aria: L("所选额度源暂不可用", "Selected source unavailable") };
      if (entry.status === "disabled") return { kind: "unavailable", aria: L("额度源已停用", "Quota source disabled") };
      return quotaModeForEntry(entry) || { kind: "unavailable", aria: entry.busy || entry.status === "idle" ? L("正在查询额度…", "Checking quota…") : L("暂无额度数据", "No quota data yet") };
    }
    function quotaUnavailableMode(entry) {   // 多来源组里的当前来源数据未到（刚切账号 / 首查未回）：占位，不回退别的账号
      return quotaPinnedMode(entry || { status: "idle", busy: false });
    }
    /* 身份代际（Quota Monitor 1.1 R2）：主进程按账号范围随条目下发的代际串（modelUsage.generation，切号 / 凭据轮换后变化；
     * 没有该字段的来源为空串）。视图带上渲染时的代际，动作时与当下条目比对——跨代的旧面板、旧按钮不得再发请求。 */
    function quotaEntryGen(entry) {
      return !!(entry && entry.modelUsage && entry.modelUsage.generation != null) ? String(entry.modelUsage.generation) : "";
    }
    /* 当前来源条目：按 quotaCurrentId() 的完整 id 在 sources 表里精确取。表协议下不回退 lastQuota——团队套餐的当前 id 是
     * bigmodel-team，而 08 分片按 provider 子串把团队档映射到个人族 id，lastQuota 取到的是个人条目；兼容回退只保留给
     * 旧主进程的平铺协议（无 sources 表、无 id：08 分片已按「account 档且非 team」过滤，整帧就是当前来源）。 */
    function quotaCurrentEntry() {
      if (lastQuotaAll && lastQuotaAll.sources) {
        var curId = quotaCurrentId();
        return curId ? quotaEntryOf(curId) : null;
      }
      return lastQuota && typeof lastQuota === "object" ? lastQuota : null;
    }
    /* 展示列表（折叠前）：{id, key, current, entry, restart, dup, mode, name, short, badge, numbered, view}。
     * restart＝运行中的是只认单值的旧引导层：排序后首个成员照常，其余标「待重启」——不把 sources 里的缓存
     * 当作订阅成功（禁止虚假成功）。dup＝同族多实例。
     * R2：先对整份逻辑列表分配可区分简称与徽章（zuQuotaAliasTable：同名按稳定 id 编号），再折叠；展示名长名先保留区分后缀。
     * 工具栏组、状态栏格（含跟随当前的单项快速路径）、浮窗、清单面板都从这一个函数取列表——当前项的条目只按完整 id 解析。 */
    function quotaDisplayList() {
      var mode = state.quotaSourceMode, curId = quotaCurrentId();
      var ids = zuQuotaResolveIds(mode, curId, state.quotaPinnedSources);
      var stable = zuQuotaPinnedSubset(mode, state.quotaPinnedSources).slice().sort();
      var legacy = !quotaPinnedArraySupported(), table = !!(lastQuotaAll && lastQuotaAll.sources), famCount = {}, items = [], i, f;
      var curEntry = mode !== "pinned" ? quotaCurrentEntry() : null;
      for (i = 0; i < ids.length; i++) { f = quotaFamilyPart(ids[i]); famCount[f] = (famCount[f] || 0) + 1; }
      for (i = 0; i < ids.length; i++) {
        var id = ids[i], isCur = mode !== "pinned" && !!curId && id === curId;
        var entry = isCur ? curEntry : quotaEntryOf(id);
        var item = { id: id, key: "q:" + id, current: isCur, entry: entry, restart: false, dup: famCount[quotaFamilyPart(id)] > 1, mode: null, view: null };
        item.restart = !isCur && legacy && stable.indexOf(id) > 0;
        items.push(item);
      }
      var names = {};
      for (i = 0; i < items.length; i++) names[items[i].id] = quotaItemName(items[i]);
      var alias = zuQuotaAliasTable(ids, names);
      for (i = 0; i < items.length; i++) {
        var it = items[i];
        it.name = names[it.id]; it.short = alias.short[it.id]; it.badge = alias.badge[it.id];
        it.numbered = it.short !== zuQuotaShortBase(it.name);   // 同名编号过（如 GL1）：清单里带上同一个简称，清单与面一一对应
        it.mode = it.current ? (quotaChipMode() || quotaUnavailableMode(it.entry)) : quotaPinnedMode(it.entry);
        if (it.mode.kind === "unavailable" && !it.mode.html) it.mode = Object.assign({}, it.mode, { html: '<span class="zu-qseg dim">' + escAttr(it.mode.aria) + "</span>" });
        it.view = quotaItemView(it, false);
      }
      return items;
    }
    function quotaItemName(item) {   // 脱敏来源名：查询结果 / 适配器的显示名，复合源带实例后段；不含任何凭据。长名先保留区分后缀
      if (item && item.name != null) return item.name;
      var entry = item && item.entry && item.entry.status !== "disabled" ? item.entry : null;
      return zuQuotaDisplayName(quotaFloatSourceLabel(item.id, entry) || item.id);
    }
    /* 单来源的面值：复用 quotaCandidates——完整＝全窗口、简称＝紧凑短标签、图标＝主窗口＋+N；百分比的颜色、
     * 周期选择与舍入规则不变。余额 / Key 剩余 / 信息 / 错误保持单段原样（金额保留币种，不做百分比）。 */
    function quotaItemValueHtml(m, style) {
      if (m.kind === "value") {
        var c = quotaCandidates(m, state.lang, state.quotaRemain === 1, QUOTA_BANDS, bandOf);
        /* 图标档＝徽章＋主窗口数值；去掉该项内部的窗口 +N，组级的 +N（.zu-qmore）是唯一的加号，含义只有「还有几个来源」 */
        return style === "name" ? c.L0.html : style === "short" ? c.L1.html : c.L2.html.replace(/<span class="zu-qextra">[^<]*<\/span>/, "");
      }
      if (m.kind === "unavailable" && style === "icon") return '<span class="zu-qseg dim">' + L("不可用", "N/A") + "</span>";
      return m.html || "";
    }
    /* 面上的状态标记（R2 显示契约 3）：查询中 / 过期用文字符号标出并写进 aria——不只靠颜色；真实零值、不可用、
     * 查询中、过期、停用、待重启各有不同文案。原生的 title 不再挂：悬停卡片已经是完整说明，两个一起弹会重叠。 */
    function quotaItemMarks(item) {
      var m = item.mode, entry = item.entry, data = m.kind === "value" || m.kind === "balance" || m.kind === "quota";
      if (item.restart || !entry || !data) return { html: "", aria: "", busy: false };
      if (entry.busy) return { html: '<span class="zu-qmark" aria-hidden="true">⟳</span>', aria: L("（查询中）", " (querying)"), busy: true };
      if (entry.stale) return { html: '<span class="zu-qmark">' + L("过期", "stale") + "</span>",
        aria: state.lang === "en" ? " (stale, updated " + (entry.fetchedAt ? qTime(entry.fetchedAt) : "—") + ")"
                                   : "（数据过期，更新于 " + (entry.fetchedAt ? qTime(entry.fetchedAt) : "—") + "）", busy: false };
      return { html: "", aria: "", busy: false };
    }
    function quotaItemHtml(item, style) {
      var marks = quotaItemMarks(item);
      var value = item.restart ? '<span class="zu-qseg dim">' + L("待重启", "Restart needed") + "</span>" : quotaItemValueHtml(item.mode, style);
      var aria = item.name + " · " + (item.restart ? L("待完全重启 ZCode 后生效", "Takes effect after a full ZCode restart") : (item.mode.aria || "")) + marks.aria;
      return '<span class="zu-qitem' + (item.current ? " zu-qitem-cur" : "") + (item.restart ? " zu-qitem-restart" : "") +
        '" data-zu-key="' + escAttr(item.key) + '" data-zusage-src="' + escAttr(item.id) + '"' + (item.current ? ' data-zusage-cur="1"' : "") +
        (marks.busy ? ' aria-busy="true"' : "") +
        ' role="button" tabindex="-1" aria-label="' + escAttr(aria) + '">' +
        (style === "icon" ? '<span class="zu-qbadge" aria-hidden="true">' + escAttr(item.badge) + "</span>" : '<span class="zu-qname">' + escAttr(style === "name" ? item.name : item.short) + "</span>") +
        '<span class="zu-qval">' + value + "</span>" + marks.html + "</span>";
    }
    /* +N 紧凑入口（工具栏没有状态条的「···」溢出菜单，它就是全部折叠后仍保留的入口）：键盘可达，
     * Enter / Space 打开来源清单，Esc 关闭并恢复焦点。N 恒等于被折叠的来源数（外层「···」按格计数，两者不相加）。
     * 键取 "q:#more"：来源 id 不可能是 "#more"（主段只许小写字母数字与连字符），不会与某个来源子项的 "q:<id>" 撞键。 */
    function quotaMoreHtml(n) {
      var label = L("还有 " + n + " 个额度源，打开来源清单", n + " more quota sources; open the source list");
      return '<span class="zu-qmore" data-zu-key="q:#more" role="button" tabindex="-1" aria-haspopup="dialog" aria-expanded="false" aria-label="' +
        escAttr(label) + '">+' + n + "</span>";
    }
    function quotaGroupHtml(items, plan) {   // plan=null 即「more」候选：全部折叠，只留 +N
      var parts = [], visible = plan ? Math.min(plan.visible, items.length) : 0, style = plan ? plan.style : "icon";
      for (var i = 0; i < visible; i++) parts.push(quotaItemHtml(items[i], style));
      var hidden = items.length - visible;
      if (hidden > 0) parts.push(quotaMoreHtml(hidden));
      return parts.join("");
    }
    /* 单来源的数据视图：显式带入 entry、sourceId、pane 归属与显示偏好，供 quotaTipHTML / 联动布局按既有契约读取。
     * provider / model 只在该来源就是本 pane 当前来源时给出（其余置空：联动布局按既有保守逻辑降级、不发请求）。
     * item＝来自多来源展示列表的条目（面板不再附「其他源」摘要行：清单已一一对应，团队条目也不混入个人来源）；
     * gen＝渲染时的账号代际（动作时比对）。 */
    function quotaItemView(item, floating) {
      var id = item.id, sources = lastQuotaAll && lastQuotaAll.sources, labels = {};
      (state.quotaSources || []).forEach(function (src) { if (src && typeof src.id === "string") labels[src.id] = src.label; });
      var cur = id === quotaSourceId;
      return { q: item.entry, all: sources ? Object.assign({}, lastQuotaAll, { active: id }) : lastQuotaAll, srcLabels: labels,
        provider: cur ? quotaProvider : "", model: cur ? quotaModel : "", mode: item.mode, sourceId: id, floating: !!floating,
        title: quotaItemName(item), short: item.short, badge: item.badge, numbered: !!item.numbered, item: true,
        gen: quotaEntryGen(item.entry), restart: !!item.restart,
        sid: ((typeof lastView !== "undefined" && lastView && lastView.session && lastView.session.sid) ||
              (typeof instSid !== "undefined" ? instSid : "") || (typeof pickedSid !== "undefined" ? pickedSid : "")) || "",
        remote: !!(typeof lastView !== "undefined" && lastView && lastView.remote) };
    }
    /* 组面板视图（模块级渲染读不到实例闭包，名称、摘要、可刷新性在这里预算）。plan＝当前折叠档：据此标出首个隐藏项
     * （清单默认定位它）与「共 X 项，已折叠 N 项」。 */
    function quotaGroupView(items, anchor, plan) {
      var vis = plan ? Math.min(plan.visible, items.length) : items.length;
      return { group: items.map(function (item, i) {
        return { id: item.id, name: quotaItemName(item), short: item.short, numbered: !!item.numbered, view: item.view, current: !!item.current,
          refreshable: quotaRefreshRule(item, null) === "", busy: !!(item.entry && item.entry.busy), hidden: i >= vis,
          summary: item.restart ? L("待重启", "Restart needed") : quotaItemValueHtml(item.mode, "short") };
      }), total: items.length, hidden: Math.max(0, items.length - vis), open: quotaGroupOpen, mode: { kind: "group" }, q: null,
        sourceId: items.length === 1 ? items[0].id : "", floating: false, anchor: anchor || null,
        sid: ((typeof lastView !== "undefined" && lastView && lastView.session && lastView.session.sid) || (typeof instSid !== "undefined" ? instSid : "") || (typeof pickedSid !== "undefined" ? pickedSid : "")) || "",
        remote: !!(typeof lastView !== "undefined" && lastView && lastView.remote) };
    }
    function quotaSubOf(e, root) {   // 事件命中的来源子项 / +N（不在 root 内或没有 closest 能力时为 null）
      var t = e && e.target, sub = null;
      if (!t || typeof t.closest !== "function" || !root) return null;
      try { sub = t.closest("[data-zusage-src], .zu-qmore"); } catch (err) { sub = null; }
      return sub && sub !== root && (root.contains ? root.contains(sub) : true) ? sub : null;
    }
    /* 开门统一走 01 分片的 onQuotaEnter（悬停门槛到点 / 聚焦）：它按锚上的 __zuHoverSub 对准来源子项，并带 Esc 还焦抑制窗 */
    /* 可刷新判定（Quota Monitor 1.1 R2 动作守卫；清单视图与各处动作共用一条规则）：返回 ""＝可发，否则为拒绝原因。
     * invalid＝id 非法；disabled＝总开关关或来源 / 族被 ⚙ 显式停用；restart＝旧引导层待重启项（不把缓存当订阅成功去刷）；
     * notarget＝无条目 / 未配置 / 不支持（主进程不会发请求，不给虚假成功）；stale＝视图的账号代际与当下条目不一致；
     * busy＝在途（不重复发）。可重试的错误态（网络 / 限流 / 认证失效 / 无套餐）照常可发。 */
    function quotaRefreshRule(item, view) {
      if (!item || !zuQuotaSourceIdValid(item.id)) return "invalid";
      if (!state.quotaEnabled) return "disabled";
      if (item.restart) return "restart";
      var entry = item.entry;
      if (!entry) return "notarget";
      if (entry.status === "disabled") return "disabled";
      var g = view && typeof view.gen === "string" ? view.gen : "";
      if (g && g !== quotaEntryGen(entry)) return "stale";
      if (entry.busy) return "busy";
      if (entry.status === "not_configured" || entry.status === "unsupported") return "notarget";
      return "";
    }
    /* 动作时按目标 id 在「当下」的展示列表里重查来源、身份代际与能力；返回拒绝原因（""＝可发）。 */
    function quotaRefreshWhy(id, view) {
      if (typeof id !== "string" || !zuQuotaSourceIdValid(id)) return "invalid";
      var list = quotaDisplayList(), item = null;
      for (var i = 0; i < list.length; i++) if (list[i].id === id) { item = list[i]; break; }
      return item ? quotaRefreshRule(item, view) : "removed";
    }
    /* 精确刷新只发目标 sourceId 与 exact:true；任何拒绝原因都不发请求——尤其不省略参数（缺 sourceId 会被主进程当成全量刷新）。 */
    function quotaRefreshSend(id, view) {
      if (quotaRefreshWhy(id, view) !== "") return false;
      pluginRequest("quota-refresh", { sourceId: id, exact: true });
      return true;
    }
    function quotaActivate(el, chip) {   // 子项 / +N 的确认动作：来源子项按属性取 id（不依赖 __zuQ 是否还在）；+N＝打开来源清单（不刷新），并记下入口供 Esc 还焦
      var id = el && el.getAttribute && el.getAttribute("data-zusage-src");
      if (typeof id === "string" && id) {
        if (state.tipClick) {   // 「点击打开」偏好：点子项＝看这一个来源的明细，不刷新；刷新走面板里该行的 ↻（一次操作只做一件事）
          showQuotaTip(el.__zuQ && el.__zuQ.mode ? el : chip);
          return;
        }
        quotaRefreshSend(id, el.__zuQ);   // 悬停偏好：沿用原点击刷新——动作时重查，被拒则什么都不发
        return;
      }
      if (chip && chip.__zuQ && chip.__zuQ.mode && chip.__zuQ.mode.kind === "group") chip.__zuQ.anchor = el && el !== chip ? el : chip;
      if (chip && chip.__zuQ) {
        showQuotaTip(chip);
        if (chip.__zuQ.mode && chip.__zuQ.mode.kind === "group" && el && el !== chip && el.classList && el.classList.contains("zu-qmore")) quotaTipFocusFirstHidden();   // 从 +N 打开清单：默认定位首个隐藏项
      }
    }
    function quotaFocusSibling(chip, from, dir) {
      var list;
      try { list = chip.querySelectorAll(".zu-qitem, .zu-qmore"); } catch (e) { return; }
      for (var i = 0; i < list.length; i++) if (list[i] === from) {
        var next = list[i + dir];
        if (next && next.focus) next.focus();
        else if (chip.focus) chip.focus();
        return;
      }
    }
    /* 多来源交互委托：注册在既有监听之后（既有「Enter / Space 刷新」链保持第 0 位），keydown 以捕获阶段挂在组上——
     * 子项上的 Enter / Space / 方向键由它先行拦截；组本身上的 Enter / Space 仍走既有「刷新当前源」链。
     * Esc 不在这里拦截：关闭与还焦统一走既有全局 Esc 兜底（08 分片 tipGlobalEsc 的额度分支）。 */
    function quotaChipInitMulti(chip) {
      chip.addEventListener("mousemove", function (e) {
        if (!chip.__zuMulti) return;
        var sub = quotaSubOf(e, chip);
        if (sub === chip.__zuHoverSub) return;
        chip.__zuHoverSub = sub;
        zuChipHoverDisarm(chip);
        zuChipHoverArm(chip, function () { onQuotaEnter.call(chip); });   // 悬停目标换了来源：重新过门槛（路过不弹）
      });
      chip.addEventListener("mouseleave", function () {   // 离开即清（独立的第二个 mouseleave：上面那行既有接线原文不动）
        chip.__zuHoverSub = null;
        if (quotaTipFor && quotaTipFor !== chip && chip.contains(quotaTipFor)) hideQuotaTip();   // 锚是 chip 内的来源子项：离开 chip 即关（既有链只认锚本身）
      });
      chip.addEventListener("focusin", function (e) {   // 键盘进入某个来源子项：显示该来源明细
        if (!chip.__zuMulti) return;
        var sub = quotaSubOf(e, chip);
        if (sub && sub.__zuQ) quotaFocusEnter(sub);   // Esc 关闭后的还焦不算键盘进入（抑制窗内不重开）
      });
      chip.addEventListener("keydown", function (e) {
        if (!chip.__zuMulti || !e || inactive()) return;
        var t = e.target, inSub = !!(t && t !== chip && typeof t.closest === "function");
        if (inSub) inSub = !!quotaSubOf(e, chip);
        if (e.key === "Tab" && !e.shiftKey && quotaTipOwned(quotaTipFor) && (quotaTipFor === chip || (chip.contains && chip.contains(quotaTipFor)))) {
          var tabTo = quotaTipFirstControl();   // 从组 / 子项 Tab 进面板第一个控件（面板挂 body 末尾，自然 Tab 序到不了）
          if (tabTo) { e.preventDefault(); e.stopImmediatePropagation(); tabTo.focus(); return; }
        }
        if (!inSub) {
          if (e.key === "ArrowDown" || e.key === "ArrowRight") {   // 组上：方向键进入第一个来源（键盘访问被 +N 折叠项的入口）
            var list;
            try { list = chip.querySelectorAll(".zu-qitem, .zu-qmore"); } catch (eL) { list = []; }
            if (list.length && list[0].focus) { e.preventDefault(); e.stopImmediatePropagation(); list[0].focus(); }
          }
          return;
        }
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopImmediatePropagation(); quotaActivate(t, chip); return; }
        if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowUp") {
          e.preventDefault(); e.stopImmediatePropagation();
          quotaFocusSibling(chip, t, e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1);
        }
      }, true);
      /* R2：子项上的 Enter / Space 只触发一次——上方捕获已在 keydown 激活；组自身的 keyup→click() 链（onRefreshKeyup）
      会在 Space 抬起时再开一次清单，这里在捕获阶段截住子项上的 keyup。 */
      chip.addEventListener("keyup", function (e) {
        if (!chip.__zuMulti || !e || (e.key !== " " && e.key !== "Enter")) return;
        var t = e.target;
        if (t && t !== chip && quotaSubOf(e, chip)) { e.preventDefault(); e.stopImmediatePropagation(); }
      }, true);
    }
    /* 取本 wrapper 内的额度 chip：缓存命中 → 复用热更 / 宿主重建遗留的同类节点（避免双 chip）→ 新建 */
    function quotaChipNode(wrap) {
      var chip = quotaChipCache;
      if (chip && chip.isConnected && chip.parentElement === wrap) return chip;
      if (chip && chip.isConnected) chip.remove();
      chip = null;
      for (var i = 0; i < wrap.children.length; i++) {   // 复用热更/重建遗留的同类节点，避免双 chip
        if (wrap.children[i].classList && wrap.children[i].classList.contains("zu-quota")) { chip = wrap.children[i]; break; }
      }
      if (!chip) {
        chip = document.createElement("span");
        chip.className = "zu-quota";
        chip.setAttribute("role", "button");
        chip.setAttribute("aria-keyshortcuts", "Enter Space");
        chip.tabIndex = 0;
        chip.addEventListener("mouseenter", function () { var qT = this; if (typeof zuMuEnter === "function") zuMuEnter(qT); zuChipHoverArm(qT, function () { onQuotaEnter.call(qT); }); });   // v440：悬停门槛（路过不弹；focus 走 onQuotaEnter 原样即时）；v792：真进入才取消待定的离开隐藏
        chip.addEventListener("mouseleave", function () { zuChipHoverDisarm(chip); if (typeof zuMuLeave !== "function" || !zuMuLeave(chip)) hideQuotaTip(); });   // v756：mu 可交互浮层延迟 260ms 关，其余立即关（锚跨间隙进浮层不关）
        chip.addEventListener("focus", function () { if (typeof zuMuEnter === "function") zuMuEnter(chip); onQuotaEnter.call(chip); });   // v792：焦点回到锚点同样取消待定的离开隐藏
        chip.addEventListener("blur", function () { if ((typeof zuMuBlurKeepsTip === "function" && zuMuBlurKeepsTip(chip)) || quotaTipHoldsFocus(chip)) return; hideQuotaTip(); });   // v756：焦点进了浮层就不关，否则照旧立即关；issue 982：焦点进了组面板同样不关
        chip.addEventListener("keydown", onRefreshKeydown);
        if (typeof zuMuAnchorKeyDown === "function") chip.addEventListener("keydown", zuMuAnchorKeyDown);   // v756：ArrowUp/Down 把焦点移入选中 Tab（Enter/Space 刷新链不动）
        chip.addEventListener("keyup", onRefreshKeyup);
        chip.addEventListener("click", onQuotaClick);
        quotaChipInitMulti(chip);   // issue 982 多来源交互委托：注册在既有监听之后（既有链保持第 0 位），keydown 走捕获阶段先于它们执行
      }
      quotaChipCache = chip;
      return chip;
    }
    function quotaBindItems(chip, items, view) {   // 子项挂各自的数据视图：悬停 / 键盘命中即显示该来源的明细
      var kids;
      try { kids = chip.querySelectorAll("[data-zusage-src], .zu-qmore"); } catch (e) { return; }
      for (var i = 0; i < kids.length; i++) {
        var el = kids[i];
        if (el.classList && el.classList.contains("zu-qmore")) { el.__zuQ = view; continue; }
        var id = el.getAttribute ? el.getAttribute("data-zusage-src") : null;
        for (var j = 0; j < items.length; j++) if (items[j].id === id) { el.__zuQ = items[j].view; break; }
      }
    }
    /* 组选级：候选顺序来自 zuQuotaFoldOrder，宽度预算与迟滞复用单源 chip 的 quotaMeasureAvail /
     * pickQuotaDisplayLevel。候选宽由片段测量缓存估算（quotaGroupNeed：每项每样式一次测量，前缀和＋间距＋+N），
     * 不再逐个候选拼接整组串去量（17 项自动档曾是 52 个候选、459 次片段构造）。
     * 容器未标定 / 无法测量时保持最完整候选（fail-safe，不在未知容器上误折叠）。 */
    function quotaGroupLevel(chip, btn, items, baseSig) {
      var order = zuQuotaFoldOrder(items.length, state.quotaMaxVisible, state.quotaLabelStyle);
      if (quotaGrpChip === chip && quotaGrpSig === baseSig && quotaGrpCands) { chip.setAttribute("data-zusage-qlevel", "multi"); return quotaGrpLevel; }
      quotaMeasureBusy = true;
      try {
        var avail = quotaMeasureAvail(btn, chip), level = order[0];
        if (avail !== null) {
          var need = quotaGroupNeed(quotaMeasContext(chip), items);
          level = pickQuotaDisplayLevel(order, avail, need, quotaGrpLevel, QUOTA_HYST);
          if (level === "hidden") return "hidden";
          if (quotaAvailRow) quotaWatchTargets(quotaAvailRow, quotaAvailLead);
        }
        if (avail !== null && typeof ResizeObserver === "function") {
          quotaGrpChip = chip; quotaGrpSig = baseSig; quotaGrpLevel = level; quotaGrpCands = need;
        } else quotaGroupLevelReset();
        quotaGrpDebugVal = { avail: avail, order: order, need: need, fragBuilds: quotaFragBuilds };
        return level;
      } finally { quotaMeasureBusy = false; }
    }
    function enhanceQuotaGroup(items) {
      if (!state.quotaEnabled) { restoreQuotaChip(); return; }   // 总开关关闭：与单源 quotaChipMode 的门对齐，摘除且不留旧数据
      var btn = null;
      try { btn = (ctxBtnCache && ctxBtnCache.isConnected) ? ctxBtnCache : (cardCache ? cardCache.querySelector(ZU_CTX_TRIGGER) : null); } catch (e) { }
      if (!btn || !btn.parentElement) { restoreQuotaChip(); return; }
      var wrap = btn.parentElement, chip = quotaChipNode(wrap);
      if (chip.nextElementSibling !== btn) wrap.insertBefore(chip, btn);   // 位置兜回：始终紧贴按钮左侧
      if (!items.length) {   // 仅固定且空列表：提示去选来源，绝不自动切回当前
        var emptyTip = L("额度 未选来源", "Quota no source"), emptyAria = L("仅固定模式下还没有选择来源，点击打开设置", "No sources pinned yet; click to open settings");
        chip.className = "zu-quota";
        chip.setAttribute("role", "button"); chip.tabIndex = 0;
        chip.__zuMulti = false; chip.__zuQEmpty = true; chip.__zuHoverSub = null;
        chip.setAttribute("aria-label", emptyAria); chip.title = emptyAria;
        if (chip.__zuSig !== "empty") { chip.__zuSig = "empty"; if (typeof zuHtmlSync === "function") zuHtmlSync(chip, '<span class="zu-qseg dim">' + emptyTip + "</span>"); else chip.innerHTML = '<span class="zu-qseg dim">' + emptyTip + "</span>"; }
        chip.__zuQ = { mode: { kind: "unavailable", aria: emptyAria }, title: L("套餐额度", "Plan quota"), floating: false };
        return;
      }
      if (chip.__zuQEmpty) { chip.__zuQEmpty = false; chip.__zuSig = ""; }
      /* Quota Monitor 1.1 R2：按组内各来源自己的条目判在途——团队会话里 lastQuota 是个人条目（08 分片的 provider 子串映射），
         aria 活跃区不得替团队格播个人来源的在途态（独立审查 F1） */
      var liveState = items.some(function (it) { return !!(it.entry && it.entry.busy); }) ? L("套餐额度查询中", "Plan quota query in progress") : "";
      if (ariaLiveState.__zuQuotaLive !== liveState) {
        ariaLiveState.__zuQuotaLive = liveState;
        ariaLiveState.textContent = ariaLiveState.__zuQuotaLive || ariaLiveState.__zuGitLive || "";
      }
      syncCtxLite(chip, bar.classList.contains("zu-light"));
      var idsSig = JSON.stringify(items.map(function (it) { return it.id; }));
      if (chip.__zuMultiIds !== idsSig) { chip.__zuMultiIds = idsSig; quotaGroupOpen = ""; }   // 来源集合变了：收起就地展开的旧来源
      var baseSig = JSON.stringify([idsSig, state.quotaLabelStyle, state.quotaMaxVisible, state.lang, state.quotaRemain,
        items.map(function (it) { return [it.current ? 1 : 0, it.restart ? 1 : 0, it.mode.html || "", it.mode.aria || "", quotaItemName(it), it.short, it.badge,
          !!(it.entry && it.entry.busy), !!(it.entry && it.entry.stale)]; })]);
      var level = quotaGroupLevel(chip, btn, items, baseSig);
      if (level === "hidden") {   // 极限降级：连 +N 都放不下→摘除（同单源 chip），恢复宽度即重现
        if (quotaTipFor === chip || (quotaTipFor && chip.contains && chip.contains(quotaTipFor))) hideQuotaTip();
        try { chip.remove(); } catch (e) { }
        quotaChipCache = null;
        quotaGroupOpen = "";
        ariaLiveState.__zuQuotaLive = "";
        ariaLiveState.textContent = ariaLiveState.__zuGitLive || "";
        return;
      }
      chip.__zuMulti = true;
      var view = quotaGroupView(items, chip, zuQuotaFoldParse(level));   // 视图在选级之后预算：带「共 X 项，已折叠 N 项」与首个隐藏项
      /* 锚的视图：只有一项时就是该项本身（完整详情与「↻ 刷新这一项」语义与旧单源一致）；两项及以上才是组面板 */
      chip.__zuQ = items.length === 1 ? items[0].view : view;
      var html = quotaGroupHtml(items, zuQuotaFoldParse(level));
      chip.className = "zu-quota zu-quota-multi" + ((items.some(function (it) { return it.mode.stale; })) ? " zu-qstale" : "") +
        (items.some(function (it) { return it.entry && it.entry.busy; }) ? " zu-qbusy" : "");
      chip.setAttribute("role", "group");
      chip.tabIndex = 0;
      chip.setAttribute("data-zusage-qlevel", "multi");
      chip.setAttribute("aria-label", L("套餐额度，" + items.length + " 个来源；上下方向键在来源间移动，Enter 刷新", "Plan quota, " + items.length + " sources; arrow keys move between sources, Enter refreshes"));
      chip.title = "";
      var qbusy = items.some(function (it) { return it.entry && it.entry.busy; });
      if (chip.__zuSig !== html) {   // 幂等：内容没变不重写；按 id 复用子项节点
        chip.__zuSig = html;
        if (typeof zuHtmlSync === "function") zuHtmlSync(chip, html);
        else chip.innerHTML = html;
        quotaBindItems(chip, items, view);
      } else quotaBindItems(chip, items, view);
      chip.classList.toggle("zu-qbusy", qbusy);
      chip.setAttribute("aria-busy", String(qbusy));
      if (quotaTipFor === chip || (quotaTipFor && chip.contains && chip.contains(quotaTipFor))) showQuotaTip(quotaTipFor);   // 悬停中数据刷新：内容跟随
      quotaSyncMoreAria();
    }
    function quotaTipOwned(anchor) {   // 当前浮层的锚是否属于本实例的额度组（工具栏 chip / 状态栏格 / 浮窗 / ··· 菜单入口及其子项）
      if (!anchor) return false;
      var owners = [quotaChipCache, quotaFloatCache, quotaBarCell(), moreButton];
      for (var i = 0; i < owners.length; i++) {
        var o = owners[i];
        if (o && (o === anchor || (o.contains && o.contains(anchor)))) return true;
      }
      return false;
    }
    function quotaTipHoldsFocus(anchor) {   // 焦点从锚移进了额度浮层（面板内的 ↻ / 名称按钮）：不是「离开」，不关
      try {
        var ae = typeof document !== "undefined" ? document.activeElement : null;
        return !!(anchor && quotaTipOwned(quotaTipFor) && ae && ae !== anchor && typeof quotaTip.contains === "function" && quotaTip.contains(ae));
      } catch (e) { return false; }
    }
    function quotaTipFirstControl() {   // 面板内第一个可用的控件（键盘从锚 Tab 进面板；面板挂 body 末尾，自然 Tab 序到不了）
      var list;
      try { list = quotaTip.querySelectorAll("[data-zusage-refresh], [data-zusage-detail]"); } catch (e) { return null; }
      for (var i = 0; i < list.length; i++) if (!list[i].disabled && list[i].focus) return list[i];
      return null;
    }
    /* 状态栏额度格（显示位置＝状态栏）：格节点由 07 分片 render 产出（整组一个格，键 quota），面串与工具栏多来源
     * chip 同一套子项规则。格不挂状态条的统计卡 tooltip（__tip 为空），自己复用额度 quotaTip：悬停（受「点击打开」
     * 偏好）或聚焦弹组面板；点来源子项＝只刷新这一个来源，点格的其余区域＝开面板——一次操作只做一件事。 */
    /* 状态栏格的选级状态：级别 / 几何签名 / 内容签名——几何或内容没变不重测不重写。 */
    var quotaBarLevel = "", quotaBarGeoSig = "", quotaBarBaseSig = "";
    var quotaBarMeasureCalls = 0;   // 状态栏格实测选级次数（诊断/回归：几何与内容不变时重复拍应为 0）
    function quotaBarFaceHtml() {
      var items = quotaBarItems();
      if (!items.length) {   // 跟随当前而无当前来源 / 数据未到：不出格（与旧单源路径一致）；仅固定空列表：提示去选来源
        quotaBarLevel = "";
        if (state.quotaSourceMode === "current") return null;
        return { empty: true, html: '<span class="zu-qseg dim">' + L("额度 未选来源", "Quota no source") + "</span>",
          aria: L("仅固定模式下还没有选择来源，点击打开设置", "No sources pinned yet; click to open settings") };
      }
      /* 名称：隐藏＝徽章；显示 / 自动＝完整名起步（auto 的候选序最完整档即完整名，放不下再由 quotaBarSync 降为简称 / 徽章）。
       * 直显数量与样式最终由 quotaBarSync 按条面余量选级（迟滞同工具栏）。render 按上次选定的级别产出；尚未选级
       * （首拍）时按数量上限的最完整档起步——同一同步调用栈内 quotaBarSync 就会收敛到放得下的档位；量不到余量的
       * 环境（未知宽度）同样按这一档起步，quotaBarSync 拿到有效尺寸后再选级（未知宽度不当无限预算）。 */
      var cap = state.quotaMaxVisible === "1" || state.quotaMaxVisible === "2" || state.quotaMaxVisible === "3" ? parseInt(state.quotaMaxVisible, 10) : items.length;
      var style = state.quotaLabelStyle === "hidden" ? "icon" : "name";
      var plan = quotaBarLevel ? quotaBarPlanOf(quotaBarLevel) : { visible: Math.min(items.length, cap), style: style };
      return { empty: false, html: quotaGroupHtml(items, plan),
        aria: L("套餐额度，" + items.length + " 个来源；点来源只刷新该来源，方向键在来源间移动", "Plan quota, " + items.length + " sources; click a source to refresh it; arrow keys move between sources") };
    }
    function quotaBarBox(cell) {   // 格自身的盒模型开销：左右内边距 / 边框 / 外边距之和（量不到按 0）
      var box = 0;
      try {
        var cs = getComputedStyle(cell);
        ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth", "marginLeft", "marginRight"].forEach(function (k) {
          var v = parseFloat(cs[k]); if (isFinite(v)) box += v;
        });
      } catch (eBox) { box = 0; }
      return box;
    }
    function quotaBarPlanOf(key) {   // 状态栏格的候选／最终档：与工具栏同一套选级键（auto 先试完整名，放不下再简称 / 图标）
      return zuQuotaFoldParse(key);
    }
    /* 组内预算的原始几何（Quota Monitor 1.1 R2 两层布局协调；规则与取舍全文见 specs/quota-multi-source.md）：各挂载形态分别量——
     * 并入原生行走 quotaRowGeo；独立药丸 / 工具行 / 卡内条走 quotaBoxGeo。都返回「总额、其它可见项宽（每项已各带一个所在行的真实间距）、格盒模型、
     * ··· 是否已显示及其出现时间距」，预算本身由纯函数 zuQuotaGroupRoom 算。量不到有效尺寸（未连接 / 宽为 0）返回 null：
     * 延迟到有效尺寸，未知宽度不当无限。 */
    /* 可收缩邻居的自然宽（未收缩时该有的宽）：额度组不许靠压宿主胶囊换来空间——行里 goal / todo 胶囊 flex-shrink:1、
     * 标签 min-w-0 overflow:hidden（2026-12-19 活体只读取证），被压掉多少从它自己与内部裁剪盒的 scrollWidth−clientWidth 量回。
     * 按当前矩形量的话，额度组每收一档胶囊就涨回一截、预算再变小、再收一档，逐拍级联到最紧凑档，行面在停着的指针底下
     * 连着挪（隔离浏览器 full@1100 实录：+N 从指针下挪走，浏览器补发 mouseleave，刚点开的清单自己关上）。
     * 不可收缩的项（插件格 flex:0 0 auto）原样返回。 */
    function quotaLeafNatural(el, cs, w) {
      var shrink = parseFloat(cs.flexShrink);
      if (!(shrink > 0)) return w;
      var deficit = 0, list, i, n, ncs, d;
      var mx = /^([\d.]+)px$/.exec(String(cs.maxWidth || "")), mxv = mx && parseFloat(mx[1]) > 0 ? parseFloat(mx[1]) : 0;   // 自然宽不超过它自己的 px 上限
      try { d = el.scrollWidth - el.clientWidth; if (d > 0) deficit += d; } catch (e) { return w; }
      try { list = el.querySelectorAll("*"); } catch (e2) { list = []; }
      for (i = 0; i < list.length; i++) {   // 全量遍历（R2 复审：原先只扫前 24 个后代，裁剪盒排在后面就漏量、预算偏大晚折）；已到自身的 px 上限就不必再量
        if (mxv > 0 && w + deficit >= mxv) break;
        n = list[i];
        try {
          ncs = getComputedStyle(n);
          if (!/^(hidden|clip|auto|scroll)$/.test(String(ncs.overflowX))) continue;
          /* 绝对定位的裁剪盒不是被压出来的：读屏专用文本（sr-only：1px 宽、overflow hidden、clip）的 scrollWidth 天生大于
             clientWidth——真机工具栏的按钮里就有（活体只读取证：前导内容 69px、发送按钮 27px 的假缺口），计进去会把没被压的
             宿主项当成被压 */
          if (ncs.position === "absolute" || ncs.position === "fixed") continue;
          d = n.scrollWidth - n.clientWidth;
          if (d > 0) deficit += d;
        } catch (e3) { }
      }
      if (!(deficit > 0)) return w;
      var out = w + deficit;
      return mxv > 0 && out > mxv ? mxv : out;
    }
    /* 把一行里真正生成盒子、占着行宽的 flex 项摊平（预算取数）：rowEl 的子元素里，display:none、已折叠（data-zu-folded）、
     * 脱离流的（absolute / fixed，如 .zu-sr-only）不占宽；display:contents 的层、以及装着额度格的容器（药丸 / 工具行里的 zu-main
     * 是嵌在条里的又一层 flex 行）只下钻，自身记为「框开销」（内距＋边框）——否则把装着额度格的整只盒子当成邻居扣掉，
     * 预算恒为 0。叶子项＝「外宽（含左右外边距）＋所在行的一个列间距」：额度格与每个邻居之间恰有一个间距，嵌套容器与
     * 它的兄弟 likewise，按每项自带一个间距摊进去，不多扣不少扣。 */
    function quotaRowLeaves(rowEl, cell, out, acc) {
      var kids;
      try { kids = rowEl.children; } catch (e) { return; }
      var gap = quotaGapOf(rowEl), i, el, cs, disp, pos, w;
      for (i = 0; i < kids.length; i++) {
        el = kids[i];
        if (el === cell) continue;
        cs = null;
        try { cs = getComputedStyle(el); } catch (e) { cs = null; }
        disp = cs ? String(cs.display) : "";
        pos = cs ? String(cs.position) : "";
        if (pos === "absolute" || pos === "fixed") continue;
        var folded = el.getAttribute("data-zu-folded") === "1";
        /* 被整格折叠的邻居按它折叠前的脚印计（「先组内、后全局」）：别的格是因为放不下才折的，额度组不得事后涨进
           它让出来的空间——否则同一宽度经不同路径得到两种稳态（工具行 800px 实录：先到过 360px 再回来是「工具格折叠 +
           额度显示一项」，直接缩到 800px 是「工具格在 + 额度只留 +N」）。没量过脚印的折叠格不计。 */
        if (folded) { if (typeof el.__zuQFoot === "number") out.push(el.__zuQFoot + gap); continue; }
        if (disp === "none") continue;
        if (disp === "contents" || (typeof el.contains === "function" && el.contains(cell))) {
          if (cs) acc.frame += (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0) + (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
          quotaRowLeaves(el, cell, out, acc);
          continue;
        }
        w = el.getBoundingClientRect().width;
        if (w > 0) {
          var foot = quotaLeafNatural(el, cs, w + (cs ? (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0) : 0));
          el.__zuQFoot = foot;
          out.push(foot + gap);
        }
      }
    }
    function quotaBarGeo(cell) {
      try {
        var tb = typeof csMode !== "undefined" && csMode && typeof csBox !== "undefined" && !!csBox && csBox.getAttribute("data-zu-kind") === "toolbar";
        if (typeof csMode !== "undefined" && csMode && !tb) return quotaRowGeo(cell);   // 并入原生行（行态 csBox / 条 / zu-main 均 display:contents，格是行的 flex 项）
        return quotaBoxGeo(cell);
      } catch (e) { return null; }
    }
    /* 非原生行的三种挂载（药丸 / 工具行盒 / 卡内条）：others 从根盒逐层摊平。药丸与工具行盒里的条按内容定宽——
       main.clientWidth 恒等于「当前内容宽」，拿它当预算是自指测量（永远只放得下现在已经放着的；隔离浏览器 pill@800 实录：
       预算多算了 ⚙ 的 28px，额度格探出 zu-main 压在 ⚙ 下面，+N 点不到）。上限是宽帽（药丸＝卡片宽；工具行＝zuCsRoom 的 px 帽，
       帽不是 px 就没有可信上限），从帽盒逐层摊平到额度格所在行，途中容器的内距 / 边框计入框开销。
       卡内条的宽度由卡片定，main 内容盒即真实余量。 */
    function quotaBoxGeo(cell) {
      try {
        var pill = !!(bar.classList && bar.classList.contains("zu-pill")), root = null, cap = 0, mount = "bar", m;
        if (pill) {
          m = parseFloat(getComputedStyle(bar).maxWidth);
          if (isFinite(m) && m > 0) { root = bar; cap = m; mount = "pill"; }
        } else {
          var tb = typeof csMode !== "undefined" && csMode && typeof csBox !== "undefined" && !!csBox && csBox.getAttribute("data-zu-kind") === "toolbar";
          if (tb) {
            m = /^([\d.]+)px$/.exec(String(getComputedStyle(csBox).maxWidth || ""));
            if (m && parseFloat(m[1]) > 0) { root = csBox; cap = parseFloat(m[1]); mount = "cs-toolbar"; }
          }
        }
        var acc = { frame: 0 }, leaves = [], total;
        if (root) { quotaRowLeaves(root, cell, leaves, acc); total = cap - acc.frame; }
        else { quotaRowLeaves(main, cell, leaves, acc); total = main.clientWidth - acc.frame; }
        if (typeof total !== "number" || !isFinite(total) || total <= 0) return null;
        return { mount: mount, total: total, others: leaves, box: quotaBarBox(cell), moreShown: moreButton.getAttribute("data-zu-visible") === "1",
          moreGap: moreButton.parentElement ? quotaGapOf(moreButton.parentElement) : 0,
          cellMax: quotaCellMaxWidth(cell),
          sigParts: [mount + Math.round(total), leafSig(leaves), Math.round(acc.frame), Math.round(quotaBarBox(cell)), 0, itemsSig()] };
      } catch (e) { return null; }
      function itemsSig() { try { return (state.barOrder || []).join(",") + "|" + ((state.show && Object.keys(state.show).map(function (k) { return k + (state.show[k] ? 1 : 0); }).join(",")) || ""); } catch (e2) { return ""; } }
    }
    function quotaGapOf(el) {   // 容器的真实列间距（px）；量不到按 0
      var gap = 0;
      try { gap = parseFloat(getComputedStyle(el).columnGap); } catch (e) { gap = 0; }
      return isFinite(gap) && gap > 0 ? gap : 0;
    }
    function leafSig(leaves) { var s = []; for (var i = 0; i < leaves.length; i++) s.push(Math.round(leaves[i])); return s.join(","); }
    /* 原生行：总额＝行内容盒（clientWidth 扣内距），其它项＝行的 flex 项——宿主可见胶囊（按自然宽）＋插件其它格 / ··· / ⚙。
       csBox、条、zu-main 是 display:contents（不占宽），逐层下钻到真正生成盒子的子项再量。行未连接 / 宽为 0（行隐藏、
       额度格被折进 ··· 期间量不到）返回 null。 */
    function quotaRowGeo(cell) {
      if (typeof csRow === "undefined" || !csRow || csRow.isConnected === false) return null;
      var rcs = null;
      try { rcs = getComputedStyle(csRow); } catch (e) { rcs = null; }
      var pad = rcs ? (parseFloat(rcs.paddingLeft) || 0) + (parseFloat(rcs.paddingRight) || 0) : 0;
      var total = csRow.clientWidth - pad;
      if (typeof total !== "number" || !isFinite(total) || total <= 0) return null;
      var acc = { frame: 0 }, leaves = [];
      quotaRowLeaves(csRow, cell, leaves, acc);
      return { mount: "row", total: total, others: leaves, box: quotaBarBox(cell),
        moreShown: moreButton.getAttribute("data-zu-visible") === "1",
        moreGap: quotaGapOf(csRow), cellMax: quotaCellMaxWidth(cell),
        sigParts: ["r" + Math.round(total), leafSig(leaves), Math.round(quotaBarBox(cell)), 0, itemsSigRow()] };
      function itemsSigRow() { try { return (state.barOrder || []).join(",") + "|" + ((state.show && Object.keys(state.show).map(function (k) { return k + (state.show[k] ? 1 : 0); }).join(",")) || ""); } catch (e2) { return ""; } }
    }
    function quotaCellMaxWidth(cell) {   // 格自身的 px 上限（computed max-width 为 px 时）；无上限 / 百分比 / 量不到返回 0
      try { var m = /^([\d.]+)px$/.exec(String(getComputedStyle(cell).maxWidth || "")); return m ? parseFloat(m[1]) : 0; } catch (e) { return 0; }
    }
    function quotaMoreWidth() {   // ··· 按钮的真实宽度：显示时实测并记住；未显示过按 34 保守估
      var w = 0;
      try { w = moreButton.getBoundingClientRect().width; } catch (e) { w = 0; }
      if (w > 0) quotaMoreW = w;
      return quotaMoreW || 34;
    }
    function quotaBarItems() {   // 事件发生时现算展示列表（列表可能已被新数据改写）；跟随当前的单项快速路径与其它模式同一解析
      if (state.quotaSourceMode !== "current") return quotaDisplayList();
      return quotaChipMode() ? quotaDisplayList() : [];
    }
    function quotaBarBind(cell) {   // 格级事件委托：每个格节点只挂一次（条面 morph 按 data-zu-key 复用节点，节点被换掉即重挂）
      cell.__zuQBar = true;
      cell.addEventListener("mouseenter", function () { var c = this; zuChipHoverArm(c, function () { if (!state.tipClick) onQuotaEnter.call(c); }); });   // 点击打开模式：悬停不弹，点格才开
      cell.addEventListener("mouseleave", function () {
        zuChipHoverDisarm(cell); cell.__zuHoverSub = null;
        if (!(quotaTipFor === cell || (cell.contains && cell.contains(quotaTipFor)))) return;
        /* Quota Monitor 1.1 R2：清单面板是可交互浮层（↻ / 名称按钮）——锚点离开延迟 260ms 关，指针得以跨间隙进面板
           （工具栏 chip / 浮窗自 issue 982 起走 zuMuLeave 如此；状态栏格漏接，离开即关，鼠标够不着面板里的 ↻——
           隔离浏览器实录：指针从 +N 移向 ↻ 的途中面板已收）。单源明细（不可交互）仍立即关。 */
        if (typeof zuMuScheduleHideIfInteractive === "function" && zuMuScheduleHideIfInteractive(quotaTipFor)) return;
        hideQuotaTip();
      });
      cell.addEventListener("focus", function () { onQuotaEnter.call(cell); });
      cell.addEventListener("blur", function () { if (quotaTipHoldsFocus(cell)) return; if (quotaTipFor === cell || (cell.contains && cell.contains(quotaTipFor))) hideQuotaTip(); });
      cell.addEventListener("mousemove", function (e) {
        var sub = quotaSubOf(e, cell);
        if (sub === cell.__zuHoverSub) return;
        cell.__zuHoverSub = sub;
        if (state.tipClick) return;
        zuChipHoverDisarm(cell);
        zuChipHoverArm(cell, function () { onQuotaEnter.call(cell); });
      });
      cell.addEventListener("focusin", function (e) { var sub = quotaSubOf(e, cell); if (sub && sub.__zuQ) quotaFocusEnter(sub); });
      cell.addEventListener("click", function (e) {
        var sub = quotaSubOf(e, cell);
        e.preventDefault(); e.stopPropagation();   // 不冒泡到条面的开卡 / 切格链
        if (cell.__zuQEmpty) { openSettings({ section: "quota", focusOrigin: cell }); return; }
        if (sub) { quotaActivate(sub, cell); return; }   // 来源子项＝只刷新这一个（动作时重查；点击打开偏好下＝看明细）；+N＝开清单
        showQuotaTip(cell);
      });
      cell.addEventListener("keydown", function (e) {
        if (!e || inactive() || !cell.__zuQ) return;
        var t = e.target, sub = t && t !== cell ? quotaSubOf(e, cell) : null;
        if (e.key === "Tab" && !e.shiftKey && quotaTipOwned(quotaTipFor) && (quotaTipFor === cell || (cell.contains && cell.contains(quotaTipFor)))) {
          var first = quotaTipFirstControl();   // 从格 / 子项 Tab 进面板第一个控件
          if (first) { e.preventDefault(); e.stopImmediatePropagation(); first.focus(); return; }
        }
        if (sub) {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopImmediatePropagation(); quotaActivate(sub, cell); return; }
          if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowUp") {
            e.preventDefault(); e.stopImmediatePropagation();
            quotaFocusSibling(cell, sub, e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1);
          }
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowRight") {
          var list;
          try { list = cell.querySelectorAll(".zu-qitem, .zu-qmore"); } catch (eL) { list = []; }
          if (list.length && list[0].focus) { e.preventDefault(); e.stopImmediatePropagation(); list[0].focus(); }
        }
      });
    }
    /* 片段测量缓存（R2 性能）：每个来源每种样式只量一次——探针一次写入全部待量片段（各包一层 .zu-qfrag），再一次布局读全部
     * 宽度，写读不交错；整组候选宽＝前缀各项宽之和＋间距×间隔数＋（有折叠）+N 实际宽度。只拼接获选的那一档。
     * 探针字体 / 字距镜像目标（条面格与 .zu-quota 的字号字重不同，旧实现靠「写入后量真实格宽再逐档降级」纠偏）；
     * 缓存键含字号 / 字族 / 字重 / 字距 / 语言 / 主题 / 明暗，任一变化即整体失效。缓存在实例闭包里（不随 token 帧重建），
     * 关闭与销毁时释放（quotaBarLevelReset / restoreInlineQuotaChip）。 */
    var quotaMeas = null, quotaMoreW = 0, quotaBarWrites = 0, quotaFragBuilds = 0, quotaBarAvailDebug = null, quotaBarGeoDbg = null;
    function quotaMeasContext(target) {
      var font = "";
      try { var cs = getComputedStyle(target); font = [cs.fontSize, cs.fontFamily, cs.fontWeight, cs.letterSpacing, cs.fontVariantNumeric].join("/"); } catch (e) { }
      font += "|" + state.lang + "|" + state.theme + "|" + (bar.classList.contains("zu-light") ? 1 : 0);
      var gap = quotaGapOf(target) || 7;
      if (!quotaMeas || quotaMeas.font !== font) quotaMeas = { font: font, gap: gap, items: new Map(), more: new Map() };
      quotaMeas.gap = gap;
      var probe = quotaMeasureProbe();
      if (probe.__zuFont !== font) {
        probe.setAttribute("data-zusage-qlevel", "multi");
        try {
          var cs2 = getComputedStyle(target);
          if (cs2.fontSize) probe.style.fontSize = cs2.fontSize;
          if (cs2.fontFamily) probe.style.fontFamily = cs2.fontFamily;
          if (cs2.fontWeight) probe.style.fontWeight = cs2.fontWeight;
          if (cs2.letterSpacing) probe.style.letterSpacing = cs2.letterSpacing;
          if (cs2.fontVariantNumeric) probe.style.fontVariantNumeric = cs2.fontVariantNumeric;
        } catch (eF) { }
        probe.__zuFont = font;
      }
      return quotaMeas;
    }
    function quotaItemKey(it, style) {   // 影响宽度的内容键（aria 不进键：仅无障碍文本变化不触发重测）
      return JSON.stringify([style, it.id, it.restart ? 1 : 0, it.name, it.short, it.badge, it.mode.html || "",
        !!(it.entry && it.entry.busy), !!(it.entry && it.entry.stale)]);
    }
    function quotaFragWidths(ctx, wanted) {   // wanted=[{key, html}]：只量未缓存的；一次写入、一次布局读
      var out = {}, todo = [], i;
      for (i = 0; i < wanted.length; i++) {
        var w = ctx.items.get(wanted[i].key);
        if (typeof w === "number" && isFinite(w)) out[wanted[i].key] = w; else todo.push(wanted[i]);
      }
      if (!todo.length) return out;
      quotaFragBuilds += todo.length;
      var probe = quotaMeasureProbe();
      probe.innerHTML = todo.map(function (f, n) { return '<span class="zu-qfrag" data-zu-fi="' + n + '">' + f.html + "</span>"; }).join("");
      var list;
      try { list = probe.querySelectorAll(".zu-qfrag"); } catch (e) { list = []; }
      if (list.length === todo.length) {   // 真实 DOM：一次布局读全部宽度
        for (i = 0; i < list.length; i++) { w = list[i].getBoundingClientRect().width; ctx.items.set(todo[i].key, w); out[todo[i].key] = w; }
        return out;
      }
      /* 下伸兜底：探针枚举不到片段子节点（不解析 HTML 的 VM 桩）——退回逐片段写读（真实宿主不会走到这里） */
      for (i = 0; i < todo.length; i++) {
        probe.innerHTML = todo[i].html;
        w = probe.getBoundingClientRect().width;
        ctx.items.set(todo[i].key, w); out[todo[i].key] = w;
      }
      return out;
    }
    function quotaMoreFrag(ctx, n) {   // +N 实际宽度：按位数缓存（等宽数字下同位数同宽；+9 → +10 变宽由位数变化自然覆盖）
      var key = "more|" + String(Math.max(1, n | 0)).length, w = ctx.more.get(key);
      if (typeof w !== "number") {
        w = quotaFragWidths(ctx, [{ key: key, html: quotaMoreHtml(n) }])[key];
        if (typeof w !== "number") w = 1e9;   // 量不到（无布局环境）：按放不下处理
        ctx.more.set(key, w);
      }
      return w;
    }
    function quotaGroupNeed(ctx, items) {   // 返回 need(候选键)＝px：每项每样式一次测量，前缀和估算整组
      var styles = ["name", "short", "icon"], keys = {}, seen = {}, wanted = [], i, s, key, cw;
      for (s = 0; s < styles.length; s++) {
        keys[styles[s]] = [];
        for (i = 0; i < items.length; i++) {
          key = quotaItemKey(items[i], styles[s]);
          keys[styles[s]].push(key);
          cw = ctx.items.get(key);
          if (!(typeof cw === "number" && isFinite(cw)) && !seen[key]) { seen[key] = true; wanted.push({ key: key, item: items[i], style: styles[s] }); }   // 同键只建一次
        }
      }
      quotaFragWidths(ctx, wanted.map(function (f) { return { key: f.key, html: quotaItemHtml(f.item, f.style) }; }));   // 只为把未缓存的量出来；宽度一律回读缓存
      var pre = {};
      for (s = 0; s < styles.length; s++) {
        pre[styles[s]] = [0];
        for (i = 0; i < items.length; i++) {
          cw = ctx.items.get(keys[styles[s]][i]);   // 热缓存（几何变了、内容没变）时 wanted 为空：必须从缓存取，不能依赖批量调用的返回值
          pre[styles[s]].push(pre[styles[s]][i] + (typeof cw === "number" && isFinite(cw) ? cw : 1e9));
        }
      }
      /* 死键逐出（独立审查 F6）：键里含数值文本（百分比 / 余额），值每变一次留一条旧键——只留当前各档用得上的键与 +N 的键，
         缓存不随长会话慢增长（选级时才跑，空闲快照不进这里） */
      if (ctx.items.size > items.length * styles.length + 4) {
        var live = {};
        for (s = 0; s < styles.length; s++) for (i = 0; i < items.length; i++) live[keys[styles[s]][i]] = true;
        ctx.items.forEach(function (v, k) { if (!live[k] && String(k).indexOf("more|") !== 0) ctx.items.delete(k); });
      }
      return function (cand) {
        if (cand === "more") return quotaMoreFrag(ctx, items.length);
        var p = zuQuotaFoldParse(cand), w = pre[p.style][p.visible] + ctx.gap * Math.max(0, p.visible - 1);
        if (p.visible < items.length) w += ctx.gap + quotaMoreFrag(ctx, items.length - p.visible);
        return w;
      };
    }
    function quotaBarSync() {   // render 写入条面后对账：按余量选级写入；格 / 子项挂上各自的数据视图（悬停中数据刷新内容跟随）
      var cell = quotaBarCell();
      if (!cell) return;
      if (!cell.__zuQBar) quotaBarBind(cell);
      /* 预算标记先于几何落定：带标记的额度格才解除皮肤的单格帽（工具行 160px / 胶囊 256px），所以新挂标记的那一拍要重读格上限；
       * 量不到余量时摘掉标记，退回单格帽兜底。签名里带格上限：标记变化 → 上限变化 → 重选级。 */
      var geo = quotaBarGeo(cell);   // 整拍只量一次（独立审查 F5）：标记落定只改格自身的上限，不必重量整行
      if (geo && cell.getAttribute("data-zusage-budget") !== "1") {
        cell.setAttribute("data-zusage-budget", "1");
        geo.cellMax = quotaCellMaxWidth(cell); geo.sigParts[4] = geo.cellMax;
      } else if (!geo && cell.getAttribute("data-zusage-budget")) cell.removeAttribute("data-zusage-budget");
      var items = quotaBarItems(), view = quotaGroupView(items, cell, zuQuotaFoldParse(quotaBarLevel));
      cell.__zuQEmpty = !items.length;
      cell.__zuQ = items.length === 1 ? items[0].view : view;
      cell.__zuQMulti = items.length > 1;
      if (items.length) {   // 空列表提示由 render 产出，不选级
        var order = zuQuotaFoldOrder(items.length, state.quotaMaxVisible, state.quotaLabelStyle);
        var baseSig = JSON.stringify([items.map(function (it) { return it.id; }), state.quotaLabelStyle, state.quotaMaxVisible, state.lang, state.quotaRemain,
          items.map(function (it) { return [it.current ? 1 : 0, it.restart ? 1 : 0, it.mode.html || "", it.mode.aria || "", it.name, it.short, it.badge,
            !!(it.entry && it.entry.busy), !!(it.entry && it.entry.stale)]; })]);
        var geoSig = "";
        if (geo) geoSig = geo.sig = geo.sigParts.join("|");
        if (!(quotaBarLevel && quotaBarGeoSig === geoSig && quotaBarBaseSig === baseSig)) {
          var level = quotaBarLevel || "more", need = null, avail = null;
          if (geo) {
            var ctx = quotaMeasContext(cell);
            need = quotaGroupNeed(ctx, items);
            /* 预算：先扣其它可见项 / 真实间距 / 格盒模型；连最紧凑档（仅 +N）都放不下时整行必然进入折叠态、··· 会首次出现——
             * 预留它的真实宽度，本拍选出的档位才不会在按钮出现后立刻溢出一档。 */
            /* 预算里其它项的间距：quotaRowLeaves 已把每个邻居「所在行的一个真实间距」摊进它自己的宽度（嵌套容器的兄弟同理），
               所以这里 gap=0；··· 首次出现的预留补上它与邻居的间距。ctx.gap 是组内子项的间距，只用于估算候选宽 */
            avail = zuQuotaGroupRoom({ total: geo.total, others: geo.others, gap: 0, box: geo.box, safe: 4, minNeed: need("more"),
              moreShown: geo.moreShown, moreW: quotaMoreWidth() + (geo.moreGap || 0) });
            var cellMax = geo.cellMax || 0;   // 皮肤若给格本身设了 px 上限（未带预算标记时的单格帽），内容不得超出它
            if (avail !== null && cellMax > 0 && avail > cellMax) avail = cellMax;
            quotaBarGeoDbg = { mount: geo.mount, total: geo.total, others: geo.others.slice(), moreGap: geo.moreGap, box: geo.box, moreShown: geo.moreShown, minNeed: need("more"), cellMax: cellMax, level: quotaBarLevel };
            quotaBarMeasureCalls += 1;
            quotaBarAvailDebug = avail;
          }
          quotaMeasureBusy = true;
          try {
            if (avail !== null) level = pickQuotaDisplayLevel(order, avail, need, quotaBarLevel, QUOTA_HYST);
            else { level = quotaBarLevel || "more"; quotaBarAvailDebug = null; }   // 量不到余量（隐藏 / 未连接）：延迟到有效尺寸——保持当前档、首次按最紧凑档起步；未知宽度不等于无限（几何签名留空，下一拍有效即重选）
            if (level === "hidden") level = "more";   // 连 +N 都放不下：保留入口，整格折叠交给状态条既有链
          } finally { quotaMeasureBusy = false; }
          quotaBarLevel = level; quotaBarGeoSig = geoSig; quotaBarBaseSig = baseSig;
          var focusKeep = null;   // 重写前焦点所在的来源子项 / +N：重写后它被折叠出文档就把焦点交给 +N（见 quotaFocusAfterFold）
          try { var ae0 = typeof document !== "undefined" ? document.activeElement : null; if (ae0 && ae0 !== cell && cell.contains(ae0)) focusKeep = ae0; } catch (eF) { }
          var write = function (lv) {
            var html = quotaGroupHtml(items, quotaBarPlanOf(lv));
            if (cell.__zuSig !== html) { cell.__zuSig = html; quotaBarWrites += 1; if (typeof zuHtmlSync === "function") zuHtmlSync(cell, html); else cell.innerHTML = html; }
          };
          write(level);
          /* 实测纠偏（有上限：至多再降 order.length 档）：探针已镜像格字体，正常无需再动；真实格宽仍超出余量才逐档降。 */
          if (avail !== null) {
            var idx = order.indexOf(level), real = cell.getBoundingClientRect().width - geo.box, guard = 0;
            while (idx >= 0 && idx < order.length - 1 && real > avail + 1 && guard++ < order.length) {
              idx += 1; level = order[idx]; quotaBarLevel = level;
              write(level);
              real = cell.getBoundingClientRect().width - geo.box;
            }
          }
          if (focusKeep) quotaFocusAfterFold(cell, focusKeep);
          view = quotaGroupView(items, cell, zuQuotaFoldParse(level));
          cell.__zuQ = items.length === 1 ? items[0].view : view;
        }
      }
      var kids;
      try { kids = cell.querySelectorAll("[data-zusage-src], .zu-qmore"); } catch (e) { kids = []; }
      for (var k = 0; k < kids.length; k++) {
        if (kids[k].classList && kids[k].classList.contains("zu-qmore")) { kids[k].__zuQ = view; continue; }
        var id = kids[k].getAttribute ? kids[k].getAttribute("data-zusage-src") : null;
        for (var j = 0; j < items.length; j++) if (items[j].id === id) { kids[k].__zuQ = items[j].view; break; }
      }
      /* 格被折进「···」菜单、清单面板锚在 ··· 按钮上：视图与内容随数据 / 代际跟随（否则面板停留在打开那一刻的旧视图） */
      if (quotaTipFor === moreButton && cell.getAttribute("data-zu-folded") === "1") {
        moreButton.__zuQ = cell.__zuQ;
        showQuotaTip(moreButton);
      }
      if (quotaTipFor === cell || (cell.contains && cell.contains(quotaTipFor))) showQuotaTip(quotaTipFor);
      quotaSyncMoreAria();
    }
    function quotaSyncMoreAria() {   // +N 的 aria-expanded 跟随清单面板开合（面板锚在本组的 +N / 组锚 / 其子项上即展开）
      var owners = [quotaChipCache, quotaBarCell()], list, k, open;
      for (var i = 0; i < owners.length; i++) {
        if (!owners[i]) continue;
        try { list = owners[i].querySelectorAll(".zu-qmore"); } catch (e) { list = []; }
        for (k = 0; k < list.length; k++) {
          open = !!(quotaTipFor && owners[i].contains(quotaTipFor) && quotaTipFor.__zuQ && quotaTipFor.__zuQ.mode && quotaTipFor.__zuQ.mode.kind === "group");
          if (list[k].getAttribute("aria-expanded") !== (open ? "true" : "false")) list[k].setAttribute("aria-expanded", open ? "true" : "false");
        }
      }
    }
    function quotaBarOpen() {   // 额度格被状态条折叠、收进「···」菜单后：以 ··· 按钮为锚打开来源面板
      var items = quotaBarItems();
      if (!items.length) return;
      moreButton.__zuQ = items.length === 1 ? items[0].view : quotaGroupView(items, moreButton, zuQuotaFoldParse(quotaBarLevel));
      showQuotaTip(moreButton);
      quotaTipFocusFirstHidden();
    }
    /* 清单默认定位首个隐藏项（面板从 +N 打开时：被折叠的第一项就是用户要找的那个）；没有隐藏项则不动焦点 */
    function quotaTipFocusFirstHidden() {
      var first;
      try { first = quotaTip.querySelector("[data-zusage-first-hidden] [data-zusage-detail], [data-zusage-detail][data-zusage-first-hidden]"); } catch (e) { first = null; }
      if (first && first.focus) first.focus();
      else if (quotaTipFor && !quotaTip.contains(document.activeElement)) quotaTipFirstControlFocus();
    }
    function quotaTipFirstControlFocus() { var c = quotaTipFirstControl(); if (c) c.focus(); }
    function quotaBarCell() {   // 状态栏里的额度格（display=statusbar 时由 render 产出）
      try {
        var list = main.querySelectorAll(".it");
        for (var i = 0; i < list.length; i++) if (list[i].getAttribute && list[i].getAttribute("data-zu-key") === "quota") return list[i];
      } catch (e) { }
      return null;
    }
    function quotaTipFocusDetail(id) {   // 面板重画后焦点回到同名按钮（innerHTML 重写会丢焦点）
      var btns;
      try { btns = quotaTip.querySelectorAll("[data-zusage-detail]"); } catch (e) { return; }
      for (var i = 0; i < btns.length; i++) if (btns[i].getAttribute("data-zusage-detail") === id && btns[i].focus) { btns[i].focus(); return; }
    }
    /* 组面板的点击 / Esc（实例级监听，经 listenGlobal 挂模块级 quotaTip、随实例销毁摘除）：
     * ↻ 只刷新这一个来源（固定项走 quota-refresh {sourceId, exact:true}，无合法目标不退化成全量刷新）；
     * 名称就地展开 / 收起完整明细；Esc 关闭并把焦点还给锚。点击打开模式下这些按钮就是明确的刷新入口，
     * 一次操作只做一件事（刷新不展开、展开不刷新）。 */
    function onQuotaTipClick(e) {
      if (inactive() || !quotaTipFor || !quotaTipOwned(quotaTipFor)) return;
      var t = e && e.target;
      if (!t || typeof t.closest !== "function") return;
      var ref = null, det = null;
      try { ref = t.closest("[data-zusage-refresh]"); det = ref ? null : t.closest("[data-zusage-detail]"); } catch (err) { return; }
      if (!ref && !det) return;
      e.preventDefault(); e.stopPropagation();
      if (ref) {
        var rid = ref.getAttribute("data-zusage-refresh"), group = quotaTipFor.__zuQ && quotaTipFor.__zuQ.group, gi, gview = null;
        for (gi = 0; group && gi < group.length; gi++) if (group[gi].id === rid) { gview = group[gi].view; break; }   // 只认当前清单里的来源（纵深防御）
        if (gview) {
          if (quotaRefreshWhy(rid, gview) === "stale") {   // 面板的账号代际已旧：不发请求，按当下数据重画，让用户看到现状
            var staleAnchor = quotaGroupAnchorOf(quotaTipFor) || quotaTipFor;
            staleAnchor.__zuQ = quotaGroupView(quotaDisplayList(), staleAnchor, quotaAnchorPlan(staleAnchor));   // 带上当前折叠档：重画后仍是「共 X 项，已折叠 N 项」（独立审查 F4）
            showQuotaTip(staleAnchor);
          } else quotaRefreshSend(rid, gview);   // 动作时重查来源 / 能力：禁用、待重启、已移除、在途都不发
        }
        return;
      }
      var id = det.getAttribute("data-zusage-detail");
      quotaGroupOpen = quotaGroupOpen === id ? "" : id;
      var anchor = quotaTipFor, groupAnchor = quotaGroupAnchorOf(anchor) || anchor;
      /* 组视图是渲染时的快照：展开状态回写进去再重画（锚不动，detach 健康检查不受影响） */
      if (groupAnchor && groupAnchor.__zuQ && groupAnchor.__zuQ.group) groupAnchor.__zuQ.open = quotaGroupOpen;
      showQuotaTip(anchor);
      quotaTipFocusDetail(id);
    }
    listenGlobal(quotaTip, "click", onQuotaTipClick);
    function quotaAnchorPlan(anchor) {   // 锚所在组的当前折叠档：状态栏格 / ··· 取格的选级，工具栏 chip 取 chip 的选级
      var cell = typeof quotaBarCell === "function" ? quotaBarCell() : null;
      if (anchor === moreButton || (cell && (anchor === cell || (cell.contains && cell.contains(anchor))))) return zuQuotaFoldParse(quotaBarLevel);
      return zuQuotaFoldParse(quotaGrpLevel);
    }
    function quotaFocusEnter(sub) {   // 焦点进入来源子项 / +N：不在 Esc 抑制窗内才开门
      if (sub.__zuEscGuardUntil && Date.now() < sub.__zuEscGuardUntil) return;
      showQuotaTip(sub);
    }
    function quotaGroupAnchorOf(el) {   // el 是否处在多来源组面板里（锚本身或其子项）：是则返回组锚，否则 null
      try {
        for (var n = el; n; n = n.parentElement) {
          if (n.__zuQ && n.__zuQ.mode && n.__zuQ.mode.kind === "group") return n;
          if (n.__zuQ) return null;   // 先碰到单源锚：不是组面板
        }
      } catch (e) { }
      return null;
    }
    function onQuotaClick(e) {
      e.preventDefault();
      e.stopPropagation();
      var chip = this;
      if (chip && chip.__zuQEmpty) { openSettings({ section: "quota", focusOrigin: chip }); return; }   // 仅固定空列表：去设置选来源
      var sub = chip && chip.__zuMulti ? quotaSubOf(e, chip) : null;
      if (sub) { quotaActivate(sub, chip); return; }   // 来源子项＝只刷新这一个来源；+N＝打开来源清单
      if (chip && chip.__zuMulti) { if (chip.__zuQ) showQuotaTip(chip); return; }   // 组的空白区＝打开来源清单（卡内有每来源的 ↻）；无合法目标不退化成全量刷新
      /* 单源（跟随当前）：沿用「点 chip 刷新当前源」。R2 动作守卫——表协议下按当前完整 id 重查后只发这一个来源
       * （团队档不再刷到个人族 id；无有效目标不发）；旧主进程平铺协议没有来源 id，保持原样的整刷。 */
      if (!(lastQuotaAll && lastQuotaAll.sources)) { pluginRequest("quota-refresh", quotaSourceId ? { sourceId: quotaSourceId } : undefined); return; }
      quotaRefreshSend(quotaCurrentId(), chip.__zuQ);
    }
    /* Esc 逐层（Quota Monitor 1.1 R2）：清单面板里有就地展开的明细 → 先收起明细（面板留着）；否则关闭并把焦点还给入口：
    * 入口还在文档里就回入口；入口是被折叠的来源子项 → 定位 +N；整格被折进「···」或锚已离场 → 定位 ··· 按钮。
    * 关闭即释放待定的悬停回调。只处理多来源组面板；单源浮层返回 false，交既有全局 Esc 分支（只关不还焦）。 */
    function quotaEscStep() {
      var anchor = quotaTipFor;
      if (!anchor) return false;
      var groupAnchor = typeof quotaGroupAnchorOf === "function" ? quotaGroupAnchorOf(anchor) : null;
      if (!groupAnchor) return false;
      var entry = groupAnchor.__zuQ && groupAnchor.__zuQ.anchor ? groupAnchor.__zuQ.anchor : groupAnchor;
      if (entry === groupAnchor && anchor !== groupAnchor) entry = anchor;   // 从某个来源子项 / +N 进入：入口是它
      if (quotaGroupOpen) {   // 第一层：收起就地展开的明细
        quotaGroupOpen = "";
        if (groupAnchor.__zuQ) groupAnchor.__zuQ.open = "";
        showQuotaTip(anchor);
        quotaTipFirstControlFocus();
        return true;
      }
      zuChipHoverDisarm();
      hideQuotaTip();
      var target = entry && entry.isConnected !== false ? entry : null, more = null;
      try { more = groupAnchor.querySelector ? groupAnchor.querySelector(".zu-qmore") : null; } catch (e) { more = null; }
      if (!target) target = more && more.isConnected !== false ? more : null;   // 原项已折叠：定位 +N
      if (groupAnchor.getAttribute("data-zu-folded") === "1" || groupAnchor.isConnected === false) {
        target = typeof moreButton !== "undefined" && moreButton.isConnected !== false ? moreButton : null;   // 整格折叠：定位 ···
      }
      if (target && target.focus) {
        target.__zuEscGuardUntil = Date.now() + 400;   // 还焦会触发 focus 开门，设 400ms 抑制窗（同 mu）
        try { target.focus(); } catch (eQf) { }
      }
      quotaSyncMoreAria();
      return true;
    }
    function enhanceQuotaChip() {
      if (inactive()) { restoreQuotaChip(); return; }
      if (state.quotaDisplay === "floating") {
        restoreInlineQuotaChip(false);
        if (typeof quotaBarLevelReset === "function") quotaBarLevelReset();
        syncQuotaFloat();
        return;
      }
      if (quotaFloatCache) restoreQuotaFloat();
      /* issue 982 分流（两条新路径的函数定义在本分片后段；本函数会被测试单独切片进隔离 VM——typeof 守卫，
       * 沙箱里没有它们时按旧行为继续：跟随当前、输入框工具栏）。
       * 位置选「状态栏」时由条面额度格承接（07 分片 render，整组只占一个格，随状态条的默认 / 药丸 / 原生行布局走）；
       * 精简主题条永久隐藏、信息走工具行 chip，此时仍走本工具栏路径。 */
      /* issue 982：状态栏格的选级状态（quotaBarLevel / 签名）必须在每拍重对账之间保留——迟滞靠它当 prev，
       * 且本函数每帧都会被调用，不能整块复位（否则退化成逐拍重测、临界宽度来回跳）。只有离开状态栏位置 /
       * 关闭开关 / 销毁实例（restoreQuotaChip）时才清空；这里只摘除工具栏 chip，不动状态栏缓存。 */
      if (state.quotaDisplay === "statusbar" && state.theme !== "compact") {
        if (typeof restoreInlineQuotaChip === "function") restoreInlineQuotaChip(true);
        if (!state.quotaEnabled) { if (typeof quotaBarLevelReset === "function") quotaBarLevelReset(); return; }
        if (typeof quotaBarSync === "function") quotaBarSync();
        return;
      }
      if (typeof quotaBarLevelReset === "function") quotaBarLevelReset();   // 离开状态栏位置：清掉格选级缓存（沙箱没有该函数时跳过）
      if (typeof quotaDisplayList === "function" && typeof enhanceQuotaGroup === "function") {
        /* 来源模式含固定（仅固定 / 当前＋固定）走多来源组；跟随当前，或混合模式下只有当前一项，与旧单源路径
         * 完全等价，仍走下方原路径（行为逐字不变）。 */
        if (state.quotaSourceMode !== "current" && state.quotaEnabled) {
          var group = quotaDisplayList();
          if (!(group.length === 1 && group[0].current)) { enhanceQuotaGroup(group); return; }
        }
      }
      var mode = quotaChipMode();
      if (!mode) { restoreQuotaChip(); return; }
      var btn = null;
      try { btn = (ctxBtnCache && ctxBtnCache.isConnected) ? ctxBtnCache : (cardCache ? cardCache.querySelector(ZU_CTX_TRIGGER) : null); } catch (e) { }
      if (!btn || !btn.parentElement) { restoreQuotaChip(); return; }
      var wrap = btn.parentElement;
      var chip = quotaChipCache;
      if (!chip || !chip.isConnected || chip.parentElement !== wrap) {
        if (chip && chip.isConnected) chip.remove();
        chip = null;
        for (var i = 0; i < wrap.children.length; i++) {   // 复用热更/重建遗留的同类节点，避免双 chip
          if (wrap.children[i].classList && wrap.children[i].classList.contains("zu-quota")) { chip = wrap.children[i]; break; }
        }
        if (!chip) {
          chip = document.createElement("span");
          chip.className = "zu-quota";
          chip.setAttribute("role", "button");
          chip.setAttribute("aria-keyshortcuts", "Enter Space");
          chip.tabIndex = 0;
          chip.addEventListener("mouseenter", function () { var qT = this; if (typeof zuMuEnter === "function") zuMuEnter(qT); zuChipHoverArm(qT, function () { onQuotaEnter.call(qT); }); });   // v440：悬停门槛（路过不弹；focus 走 onQuotaEnter 原样即时）；v792：真进入才取消待定的离开隐藏
          chip.addEventListener("mouseleave", function () { zuChipHoverDisarm(chip); if (typeof zuMuLeave !== "function" || !zuMuLeave(chip)) hideQuotaTip(); });   // v756：mu 可交互浮层延迟 260ms 关，其余立即关（锚跨间隙进浮层不关）
          chip.addEventListener("focus", function () { if (typeof zuMuEnter === "function") zuMuEnter(chip); onQuotaEnter.call(chip); });   // v792：焦点回到锚点同样取消待定的离开隐藏
          chip.addEventListener("blur", function () { if (!(typeof zuMuBlurKeepsTip === "function" && zuMuBlurKeepsTip(chip))) hideQuotaTip(); });   // v756：焦点进了浮层就不关，否则照旧立即关
          chip.addEventListener("keydown", onRefreshKeydown);
          if (typeof zuMuAnchorKeyDown === "function") chip.addEventListener("keydown", zuMuAnchorKeyDown);   // v756：ArrowUp/Down 把焦点移入选中 Tab（Enter/Space 刷新链不动）
          chip.addEventListener("keyup", onRefreshKeyup);
          chip.addEventListener("click", onQuotaClick);
          if (typeof quotaChipInitMulti === "function") quotaChipInitMulti(chip);   // issue 982 多来源交互委托：注册在既有监听之后（keydown 走捕获阶段先于它们执行）；切片沙箱无此函数时跳过
        }
        quotaChipCache = chip;
      }
      if (chip.nextElementSibling !== btn) wrap.insertBefore(chip, btn);   // 位置兜回：始终紧贴按钮左侧
      if (chip.__zuMulti || chip.__zuQEmpty) {   // issue 982：从多来源组 / 空列表提示切回单源——复原按钮语义（内容签名不同，下方必重写）
        chip.__zuMulti = false; chip.__zuQEmpty = false; chip.__zuMultiIds = ""; chip.__zuHoverSub = null;
        chip.setAttribute("role", "button"); chip.title = "";
      }
      /* Quota Monitor 1.1 R2 身份：单源 chip 的数据视图按当前完整 id 解析（quotaCurrentEntry）——团队档下 lastQuota 是
       * 个人条目（08 分片的 provider 子串映射），不得带进 chip 的视图、刷新目标与 busy 态。 */
      var curEntry = typeof quotaCurrentEntry === "function" ? quotaCurrentEntry() : lastQuota, curId = typeof quotaCurrentId === "function" ? quotaCurrentId() : quotaSourceId;
      var liveState = curEntry && curEntry.busy ? L("套餐额度查询中", "Plan quota query in progress") : mode.aria;
      if (ariaLiveState.__zuQuotaLive !== liveState) {
        ariaLiveState.__zuQuotaLive = liveState;
        ariaLiveState.textContent = ariaLiveState.__zuQuotaLive || ariaLiveState.__zuGitLive || "";
      }
      syncCtxLite(chip, bar.classList.contains("zu-light"));
      var srcLabels = {};
      for (var si = 0; si < (state.quotaSources || []).length; si++) srcLabels[state.quotaSources[si].id] = state.quotaSources[si].label;
      var all = lastQuotaAll && lastQuotaAll.sources ? Object.assign({}, lastQuotaAll, { active: curId || quotaSourceId }) : lastQuotaAll;
      /* v756：mu 联动接线（协议 §5.1）——sid=当前 pane 会话 id、remote=该会话是否远端、sourceId=本 pane 额度源 */
      chip.__zuQ = { q: curEntry, all: all, srcLabels: srcLabels,
        provider: curId === quotaSourceId ? quotaProvider : "", model: curId === quotaSourceId ? quotaModel : "", mode: mode,
        /* typeof 守卫兼容切片沙箱缺 lastView/instSid/pickedSid（10 分片同款；真机闭包里三者恒在） */
        sid: ((typeof lastView !== "undefined" && lastView && lastView.session && lastView.session.sid) ||
              (typeof instSid !== "undefined" ? instSid : "") || (typeof pickedSid !== "undefined" ? pickedSid : "")) || "",
        remote: !!(typeof lastView !== "undefined" && lastView && lastView.remote), sourceId: curId || quotaSourceId };
      var shown = quotaApplyLevel(chip, mode, btn);   // v382：按真实工具栏可用宽度选显示等级
      if (!shown) {   // 极限降级：连图标都放不下→摘除 chip（保留 __zuQ 数据，恢复宽度即重现），不遮挡原生控件
        if (quotaTipFor === chip) hideQuotaTip();
        try { chip.remove(); } catch (e) { }
        quotaChipCache = null;
        ariaLiveState.__zuQuotaLive = "";
        ariaLiveState.textContent = ariaLiveState.__zuGitLive || "";
        return;
      }
      var sig = mode.kind + "|" + (mode.stale ? 1 : 0) + "|" + chip.__zuQLevel + "|" + shown.html;
      var qbusy = !!(curEntry && curEntry.busy);
      if (chip.__zuSig !== sig) {   // 幂等：内容/等级没变不重建，悬停/焦点态不被打断
        chip.__zuSig = sig;
        chip.className = "zu-quota" + (mode.stale ? " zu-qstale" : "") + (qbusy ? " zu-qbusy" : "");
        chip.setAttribute("aria-label", shown.aria);
        /* v757：走树同步——额度数值变化只改文字节点与档位类，段结构不拆不重建 */
        if (typeof zuHtmlSync === "function") zuHtmlSync(chip, shown.html);
        else chip.innerHTML = shown.html;
      }
      chip.classList.toggle("zu-qbusy", qbusy);
      chip.setAttribute("aria-busy", String(qbusy));
      if (quotaTipFor === chip) showQuotaTip(chip);   // 悬停中数据刷新：内容跟随
    }
    function quotaBarLevelReset() { quotaBarLevel = ""; quotaBarGeoSig = ""; quotaBarBaseSig = ""; quotaMeas = null; }   // R2：选级缓存与片段测量缓存一起释放（关开关 / 离开状态栏位置 / 销毁）——实例局部 Map 不跨生命周期
    /* 焦点跟随折叠：焦点原在某个来源子项 / +N 上，格面按新档位重写后那个节点已不在文档里（被折叠）→ 定位到 +N；
     * 连 +N 都没有（整格被状态条折进 ···）→ 交给 ··· 按钮。布局变化不是用户动作：静默聚焦（400ms 抑制窗内 focus 不开门）。 */
    function quotaFocusQuiet(el) {
      if (!el || typeof el.focus !== "function") return;
      el.__zuEscGuardUntil = Date.now() + 400;
      try { el.focus(); } catch (e) { }
    }
    function quotaFocusRendered(el) {   // 此刻画得出来、没被禁用（零宽的聚焦不上：按钮的显示标记先于布局，或整格已折）
      try { return !!el && el.isConnected !== false && !el.disabled && el.getBoundingClientRect().width > 0; } catch (e) { return false; }
    }
    function quotaFocusAfterFold(cell, was) {
      if (!was || was.isConnected !== false || !cell) return;
      var open = cell.getAttribute("data-zu-folded") !== "1", m = null, it = null;
      try { m = cell.querySelector(".zu-qmore"); it = cell.querySelector(".zu-qitem:not([disabled])"); } catch (e) { }
      if (open && quotaFocusRendered(m)) { quotaFocusQuiet(m); return; }
      /* R2（复审）：原先聚焦的节点被重写替换、+N 没了（单来源从 +N 档回展成直显）——交给格面里现在的来源项；
         再没有画得出来的 +N／来源项（整格被折）才交给 ···。只认此刻画得出来的：··· 的显示标记可能先于布局 */
      if (open && quotaFocusRendered(it)) { quotaFocusQuiet(it); return; }
      if (moreButton && moreButton.getAttribute("data-zu-visible") === "1" && quotaFocusRendered(moreButton)) { quotaFocusQuiet(moreButton); }
    }
    /* 行溢出时先收紧额度组（12 分片 csFoldRow 在按优先级折整格之前调用）：force 且组内还能收（未到最紧凑档）就跳过
     * 几何签名门立即重选——pickQuotaDisplayLevel 收缩无迟滞；几何与内容都没变时 quotaBarSync 直接返回（幂等，不增测量）。 */
    function quotaRowFit(force) {
      var cell = typeof quotaBarCell === "function" ? quotaBarCell() : null;
      if (!cell || !state.quotaEnabled) return;
      if (force && quotaBarLevel !== "more") quotaBarGeoSig = "";
      quotaBarSync();
    }
    function hideQuotaTipFromBar() {   // 只收锚在状态栏格 / ··· 菜单上的额度浮层（工具栏 chip / 浮窗各有自己的收口）
      var a = quotaTipFor, cell = typeof quotaBarCell === "function" ? quotaBarCell() : null;
      if (!a) return;
      if (a === cell || a === moreButton || (cell && cell.contains && cell.contains(a)) || (moreButton && moreButton.contains && moreButton.contains(a))) hideQuotaTip();
    }
    function restoreQuotaChip() {
      restoreInlineQuotaChip();
      quotaBarLevelReset();
      quotaMeas = null;   // R2：片段测量缓存在关闭 / 无数据 / 销毁时释放（实例局部，不跨生命周期）
      if (quotaFloatCache) restoreQuotaFloat();
    }
    function restoreInlineQuotaChip(keepBarPanel) {
      quotaUnwatchTargets();   // 尺寸观察与结果缓存随 chip 摘除一并失效/断开（无数据/关开关/dispose 全覆盖，不留残留 observer）
      quotaGroupLevelReset();   // issue 982：多来源组的选级结果缓存同步失效
      if (quotaChipCache) quotaChipCache.__zuHoverSub = null;
      /* issue 982 复审 3：逐拍状态栏对账（keepBarPanel=true）不清组面板的就地展开态——
       * 用户点开的来源明细不能在下一拍被收起（与「不关用户开着的面板」同一意图）。
       * 清理只在真正离开 / 重建时做（工具栏各退出路径经 restoreQuotaChip、切浮窗、dispose）；
       * 状态栏逐拍对账（含状态栏模式下的关开关）保留展开态：重开面板恢复上次展开项，与
       * Esc 关闭不清展开态的既有语义一致。来源集合变化由 enhanceQuotaGroup 的 idsSig 自行清。 */
      if (!keepBarPanel) quotaGroupOpen = "";
      /* issue 982 复审：状态栏多来源面板可能锚在 moreButton / 状态栏格（格节点由 render 重建，旧节点会脱离文档）；
       * 离开状态栏 / 切浮窗 / 关开关 / dispose 时若浮层仍锚在本实例的状态栏格或 ··· 按钮上，同样收起，
       * 不留孤儿面板。逐拍状态栏对账传 keepBarPanel=true：格仍然在，不关掉用户正开着的面板。 */
      if (!keepBarPanel && quotaTipOwned(quotaTipFor) && !quotaFloatCache) hideQuotaTipFromBar();
      if (!quotaChipCache) return;
      if (quotaTipFor === quotaChipCache) hideQuotaTip();
      try { quotaChipCache.remove(); } catch (e) { }
      quotaChipCache = null;
      ariaLiveState.__zuQuotaLive = "";
      ariaLiveState.textContent = ariaLiveState.__zuGitLive || "";
    }

    var quotaFloatCache = null, quotaFloatDrag = null;
    function quotaFloatAnchorElement() {
      return cardCache && cardCache.isConnected ? cardCache : composer;
    }
    function quotaFloatAnchor(rect, width, height, vh) {
      var x = rect.right - width;
      var y = rect.top - height - 8;
      if (y < 8 && rect.bottom + height + 16 <= vh) y = rect.bottom + 8;
      return { x: x, y: y };
    }
    function clampQuotaFloat(x, y, width, height, vw, vh) {
      return {
        x: Math.round(Math.max(8, Math.min(vw - width - 8, x))),
        y: Math.round(Math.max(8, Math.min(vh - height - 8, y)))
      };
    }
    function setQuotaFloatPosition(el, pos) {
      var x = pos.x + "px", y = pos.y + "px";
      if (el.style.left !== x) el.style.left = x;
      if (el.style.top !== y) el.style.top = y;
    }
    function positionQuotaFloat(rect) {
      var el = quotaFloatCache;
      if (!el || quotaFloatDrag) return;
      var width = el.offsetWidth, height = el.offsetHeight;
      var base = quotaFloatAnchor(rect, width, height, innerHeight);
      var offset = state.quotaFloatOffset || { x: 0, y: 0 };
      setQuotaFloatPosition(el, clampQuotaFloat(base.x + offset.x, base.y + offset.y, width, height, innerWidth, innerHeight));
      if (el.style.visibility !== "visible") el.style.visibility = "visible";
    }
    var compactQuotaFloatAt = 0;
    function trackCompactQuotaFloat() {
      var now = Date.now();
      if (!trackDirty && now >= compactQuotaFloatAt && now - compactQuotaFloatAt < TRACK_IDLE_MS) return;
      compactQuotaFloatAt = now;
      trackDirty = false;
      var rect = quotaFloatAnchorElement().getBoundingClientRect();
      if (rect.width < 60 || rect.height < 14 || rect.bottom <= 0 || rect.top >= innerHeight ||
          ghostOf(composer) || inSettingsView(composer) || modalOpenCached() ||
          !(reallyVisible(composer, true) || coverOK(composer))) hideQuotaFloat();
      else positionQuotaFloat(rect);
    }
    function hideQuotaFloat() {
      var el = quotaFloatCache;
      if (!el) return;
      if (el.style.visibility !== "hidden") el.style.visibility = "hidden";
      if (quotaTipFor === el) hideQuotaTip();
    }
    function restoreQuotaFloat() {
      hideQuotaFloat();
      zuChipHoverDisarm(quotaFloatCache);
      if (quotaFloatCache && typeof quotaFloatCache.__zuFloatUnbind === "function") { try { quotaFloatCache.__zuFloatUnbind(); } catch (eUb) { } }
      quotaFloatCache.remove();
      quotaFloatCache = null;
      quotaFloatDrag = null;
    }
    function quotaFloatMarkup(mode) {
      if (mode.kind !== "value") {
        return mode.kind === "balance" || mode.kind === "quota" ? mode.html : '<span class="zu-qseg dim">' + escAttr(mode.aria) + "</span>";
      }
      return mode.segs.map(function (seg) {
        var remaining = Math.round(quotaRemainPct(seg.pct) * 10) / 10;
        return '<div class="zu-qfloat-row zu-qseg ' + quotaBandOf(seg.pct) + '"><span>' + seg.label + '</span>' +
          '<span class="zu-qfloat-meter" role="meter" aria-label="' + seg.label + ' ' + L("剩余", "remaining") +
          '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + remaining + '"><span class="zu-qfloat-track">' +
          '<span class="zu-qfloat-fill" style="width:' + remaining + '%"></span></span></span>' +
          '<span class="zu-qfloat-pct" aria-hidden="true">' + remaining + '%</span></div>';
      }).join("") + (mode.warn || "");
    }
    function createQuotaFloat() {
      var el = document.createElement("div");
      el.className = "zu-quota zu-quota-float";
      el.style.visibility = "hidden";
      var head = document.createElement("div");
      head.className = "zu-qfloat-head";
      var title = document.createElement("span");
      title.className = "zu-qfloat-title";
      head.appendChild(title);
      var refresh = document.createElement("button");
      refresh.className = "zu-qfloat-refresh";
      refresh.type = "button";
      refresh.textContent = "↻";
      head.appendChild(refresh);
      var contents = document.createElement("div");
      contents.className = "zu-qfloat-content";
      el.appendChild(head);
      el.appendChild(contents);
      el.__zuFloat = { title: title, refresh: refresh, contents: contents };
      /* issue 982 复审：浮窗销毁时显式解绑全部监听并释放拖拽中的指针捕获（不只靠节点移除后的 GC）。
       * 听众多，统一经 on() 登记到 binds，restoreQuotaFloat 调 __zuFloatUnbind 一次摘净。 */
      var binds = [];
      function on(target, type, fn) { target.addEventListener(type, fn); binds.push([target, type, fn]); }
      el.__zuFloatUnbind = function () {
        if (quotaFloatDrag && head.releasePointerCapture) { try { head.releasePointerCapture(quotaFloatDrag.id); } catch (ePC) { } }
        for (var bi = 0; bi < binds.length; bi++) { try { binds[bi][0].removeEventListener(binds[bi][1], binds[bi][2]); } catch (eRm) { } }
        binds.length = 0;
      };
      on(el, "mouseenter", function () {
        if (typeof zuMuEnter === "function") zuMuEnter(el);   // v792：真进入才取消待定的离开隐藏（刷新重画不取消）
        zuChipHoverArm(el, function () { if (!quotaFloatDrag) onQuotaEnter.call(el); });   // issue 982：多来源时对准指针所在的来源块
      });
      on(el, "mouseleave", function () { zuChipHoverDisarm(el); if (typeof zuMuLeave === "function" && zuMuLeave(el)) return; if (quotaTipFor === el) hideQuotaTip(); });   // v756：mu 可交互延迟 260ms 关，其余立即关
      on(el, "mouseleave", function () { el.__zuHoverSub = null; if (quotaTipFor !== el && el.contains && el.contains(quotaTipFor)) hideQuotaTip(); });   // issue 982：锚是浮窗内的来源块时同样收（独立的第二个 mouseleave）
      /* issue 982 多来源浮窗：悬停某一块＝该来源的明细（悬停门槛同 chip），点块 / 块内 ↻＝只刷新这一个来源 */
      on(el, "mousemove", function (e) {
        if (!(el.__zuQ && el.__zuQ.group)) return;
        var sub = quotaSubOf(e, el);
        if (sub === el.__zuHoverSub) return;
        el.__zuHoverSub = sub;
        zuChipHoverDisarm(el);
        zuChipHoverArm(el, function () { onQuotaEnter.call(el); });
      });
      on(el, "click", function (e) {
        var sub = quotaSubOf(e, el);
        if (!sub) return;
        e.preventDefault(); e.stopPropagation();
        quotaActivate(sub, el);
      });
      on(refresh, "focus", function () { if (typeof zuMuEnter === "function") zuMuEnter(el); showQuotaTip(el); });   // v792：焦点回到锚点同样取消待定的离开隐藏
      on(refresh, "blur", function () { if ((typeof zuMuBlurKeepsTip === "function" && zuMuBlurKeepsTip(el)) || quotaTipHoldsFocus(el)) return; if (quotaTipFor === el || (el.contains && el.contains(quotaTipFor))) hideQuotaTip(); });   // v756：焦点进浮层不关；issue 982：进了组面板 / 来源块同样不关
      on(refresh, "click", function () {
        var sourceId = el.__zuQ.sourceId;
        /* R2 动作守卫：表协议下只发当前这一个来源（动作时重查）；旧主进程平铺协议没有来源 id，保持原样 */
        if (sourceId && lastQuotaAll && lastQuotaAll.sources) { quotaRefreshSend(sourceId, el.__zuQ); return; }
        pluginRequest("quota-refresh", sourceId ? { sourceId: sourceId, exact: true } : undefined);
      });
      on(head, "pointerdown", function (e) {
        if (e.button !== 0 || e.target === refresh || quotaFloatDrag) return;
        e.preventDefault();
        var anchor = quotaFloatAnchorElement();
        if (!anchor || !anchor.isConnected) return;
        var rect = el.getBoundingClientRect();
        var anchorRect = anchor.getBoundingClientRect();
        quotaFloatDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: rect.left, top: rect.top,
          width: rect.width, height: rect.height, anchor: anchorRect };
        head.setPointerCapture(e.pointerId);
        zuChipHoverDisarm(el);
        if (quotaTipFor === el) hideQuotaTip();
        head.classList.add("dragging");
      });
      on(head, "pointermove", function (e) {
        var d = quotaFloatDrag;
        if (!d || d.id !== e.pointerId) return;
        var dx = e.clientX - d.x, dy = e.clientY - d.y;
        if (!d.pos && Math.abs(dx) + Math.abs(dy) < 3) return;
        var base = quotaFloatAnchor(d.anchor, d.width, d.height, innerHeight);
        d.pos = clampQuotaFloat(d.left + dx, d.top + dy, d.width, d.height, innerWidth, innerHeight);
        d.offset = { x: d.pos.x - base.x, y: d.pos.y - base.y };
        setQuotaFloatPosition(el, d.pos);
      });
      function finishDrag(e) {
        var d = quotaFloatDrag;
        if (!d || d.id !== e.pointerId) return;
        quotaFloatDrag = null;
        head.classList.remove("dragging");
        if (e.type === "pointerup" && d.offset) {
          state.quotaFloatOffset = d.offset;
          persistQuotaFloatOffset();
        }
        trackDirty = true;
      }
      on(head, "pointerup", finishDrag);
      on(head, "pointercancel", finishDrag);
      on(head, "lostpointercapture", finishDrag);
      document.body.appendChild(el);
      return el;
    }
    function syncQuotaFloat() {
      if (!state.quotaEnabled || !composer || !composer.isConnected) {
        if (quotaFloatCache) restoreQuotaFloat();
        return;
      }
      /* issue 982：浮窗位置同样按来源模式解析展示列表；跟随当前（或混合只有当前一项）走下方单源路径不变。
       * 多来源时每个来源一块——电池 / 横条 / 分段样式各自保留，多项限高滚动、位置与拖拽不变，每块自带 ↻。 */
      if (state.quotaSourceMode !== "current") {
        var groupItems = quotaDisplayList();
        if (!(groupItems.length === 1 && groupItems[0].current)) { syncQuotaFloatGroup(groupItems); return; }
      }
      var fixed = "";   // issue 982：单源浮窗只承接跟随当前（固定来源哪怕只有一项也由 syncQuotaFloatGroup 出块）；旧单选键不再参与显示
      var provider = effectiveQuotaProvider();
      var team = !fixed && /^account:(bigmodel|zai)-team-coding-plan$/.exec(provider);
      var exactSourceId = fixed || (team ? team[1] + "-team" : "");
      var sources = lastQuotaAll && lastQuotaAll.sources;
      var q = exactSourceId ? (sources && Object.prototype.hasOwnProperty.call(sources, exactSourceId) ? sources[exactSourceId] : null) : lastQuota;
      var family = exactSourceId ? exactSourceId.split(":")[0] : "";
      if (family && (state.quotaSources || []).some(function (s) { return s.id === family && s.status === "disabled"; })) {
        q = { status: "disabled" };
      }
      var sourceId = exactSourceId || quotaSourceId;
      var mode = exactSourceId ? quotaModeForEntry(q) : quotaChipMode();
      if (!mode) {
        /* Quota Monitor 1.1 R2：团队档没有条目时给团队自己的提示（与工具栏 chip 同一句），不落成泛泛的「暂无额度数据」 */
        var status = q && q.status === "disabled" ? L("额度源已停用", "Quota source disabled")
          : (!q && team) ? L("团队套餐额度暂不支持", "Team plan quota not supported yet")
          : fixed && !q ? L("所选额度源暂不可用", "Selected source unavailable")
          : q && (q.busy || q.status === "idle") ? L("正在查询额度…", "Checking quota…") : L("暂无额度数据", "No quota data yet");
        mode = { kind: (!q && team) ? "team" : "unavailable", aria: status };
      }
      var el = quotaFloatCache;
      if (!el || !el.isConnected) {
        if (el) restoreQuotaFloat();
        el = quotaFloatCache = createQuotaFloat();
        trackDirty = true;
      }
      var ui = el.__zuFloat;
      var title = fixed ? quotaFloatSourceLabel(fixed, q)
        : (q && ((q.plan && q.plan.productName) || q.label)) || (team ? L("团队套餐", "Team plan") : L("当前套餐", "Current plan"));
      if (ui.title.textContent !== title) { ui.title.textContent = title; ui.title.title = title; }
      var refreshLabel = L("查看额度详情，点击刷新", "View quota details, click to refresh");
      ui.refresh.setAttribute("aria-label", refreshLabel);
      ui.refresh.title = refreshLabel;
      ui.refresh.disabled = !q || q.status === "disabled" || (!fixed && !provider);
      el.setAttribute("aria-busy", String(!!(q && q.busy)));
      el.classList.toggle("zu-qstale", !!mode.stale);
      syncCtxLite(el, bar.classList.contains("zu-light"));
      el.setAttribute("data-zusage-qstyle", state.quotaFloatStyle);
      /* issue 982：从多来源浮窗切回单源——复原头部 ↻ 的隐藏态与多项标记 */
      if (el.getAttribute("data-zusage-qmulti")) el.removeAttribute("data-zusage-qmulti");
      if (ui.refresh.hidden) ui.refresh.hidden = false;
      var markup = quotaFloatMarkup(mode);
      /* issue 982：进度条画的是「剩余比例」，有进度条时显式标注（与多来源浮窗同一句） */
      if (mode.kind === "value") markup = quotaFloatLegend() + markup;
      if (ui.contents.__zuSig !== markup) {
        ui.contents.__zuSig = markup;
        ui.contents.innerHTML = markup;
        trackDirty = true;
      }
      var labels = Object.create(null);
      (state.quotaSources || []).forEach(function (src) { labels[src.id] = src.label; });
      var all = sources ? Object.assign({}, lastQuotaAll, { active: sourceId }) : lastQuotaAll;
      /* v756：mu 联动接线（协议 §5.1）——固定源就是本 pane 的源（exactSourceId===quotaSourceId）时
       * 请求照发且 providerId 用 pane 的 provider；不一致时 provider 保持 ""（mu 渲染端保守降级不发请求）。
       * sid/remote 同 inline 链取当前 pane 会话。 */
      el.__zuQ = { q: q, all: all, srcLabels: labels,
        provider: fixed ? (exactSourceId && exactSourceId === quotaSourceId ? quotaProvider : "") : quotaProvider,
        model: fixed ? "" : quotaModel, mode: mode, sourceId: sourceId, floating: true, title: title,
        sid: (lastView && lastView.session && lastView.session.sid) || instSid || pickedSid || "",
        remote: !!(lastView && lastView.remote) };
      if (quotaTipFor === el) showQuotaTip(el);
    }
    /* issue 982 多来源浮窗：进度条画的是「剩余比例」——与单项浮窗同一句标注，免得把条长读成已用。 */
    function quotaFloatLegend() {
      return '<div class="zu-qfloat-legend">' + L("各条为剩余比例", "Bars show remaining quota") + "</div>";
    }
    function quotaFloatItemHtml(item) {   // 每个来源一块：来源名行（名称＋本块 ↻）＋ 该来源的电池 / 横条 / 分段
      var name = quotaItemName(item), why = quotaRefreshRule(item, null), ok = why === "", busy = why === "busy";
      /* R2：↻ 按「当下可刷新」置 disabled（停用 / 待重启 / 未配置 / 不支持都不可刷；在途只标 aria-busy，焦点不丢）。
       * 名称与 ↻ 不挂原生 title——悬停卡片已是完整说明，两个一起弹会重叠。 */
      return '<div class="zu-qfloat-item' + (item.current ? " zu-qfloat-cur" : "") + (item.restart ? " zu-qfloat-restart" : "") +
        '" data-zu-key="qf:' + escAttr(item.id) + '" data-zusage-src="' + escAttr(item.id) + '"' + (busy ? ' aria-busy="true"' : "") + '>' +
        '<div class="zu-qfloat-ihead"><span class="zu-qfloat-iname">' + escAttr(name) +
        (item.current ? ' <span class="zu-qfloat-icur">' + L("（当前）", " (current)") + "</span>" : "") +
        (item.numbered ? ' <span class="zu-qfloat-ishort">' + escAttr(item.short) + "</span>" : "") + '</span>' +
        '<button type="button" class="zu-qfloat-refresh zu-qfloat-irefresh" data-zusage-refresh="' + escAttr(item.id) +
        '" aria-label="' + escAttr(L("刷新 ", "Refresh ") + name) + '"' + (ok ? "" : " disabled") + '>↻</button></div>' +
        '<div class="zu-qfloat-ibody">' + (item.restart ? '<span class="zu-qseg dim">' + L("待重启", "Restart needed") + "</span>" : quotaFloatMarkup(item.mode)) + "</div></div>";
    }
    function quotaFloatBind(el, items) {   // 每块挂该来源的数据视图（浮窗口径：floating=true，明细按剩余口径）
      var kids;
      try { kids = el.querySelectorAll(".zu-qfloat-item"); } catch (e) { return; }
      for (var i = 0; i < kids.length; i++) {
        var id = kids[i].getAttribute ? kids[i].getAttribute("data-zusage-src") : null;
        for (var j = 0; j < items.length; j++) if (items[j].id === id) { kids[i].__zuQ = Object.assign({}, items[j].view, { floating: true }); break; }
      }
    }
    function syncQuotaFloatGroup(items) {
      var el = quotaFloatCache;
      if (!el || !el.isConnected) {
        if (el) restoreQuotaFloat();
        el = quotaFloatCache = createQuotaFloat();
        trackDirty = true;
      }
      var ui = el.__zuFloat, single = items.length === 1;
      var view = quotaGroupView(items, el);
      /* 锚的视图：单项即该项本身（完整详情与「↻ 刷新这一项」与旧单源浮窗一致），两项及以上才是组面板 */
      el.__zuQ = single ? Object.assign({}, items[0].view, { floating: true }) : view;
      var multi = items.length > 1;
      if (el.getAttribute("data-zusage-qmulti") !== (multi ? "1" : "0")) el.setAttribute("data-zusage-qmulti", multi ? "1" : "0");
      var title = single ? quotaItemName(items[0]) : items.length ? L("套餐额度 · " + items.length + " 个来源", "Plan quota · " + items.length + " sources")
        : L("套餐额度 · 未选来源", "Plan quota · no source");
      if (ui.title.textContent !== title) { ui.title.textContent = title; ui.title.title = title; }
      var refreshLabel = L("查看额度详情，点击刷新", "View quota details, click to refresh");
      ui.refresh.setAttribute("aria-label", refreshLabel);
      ui.refresh.title = refreshLabel;
      /* 头部 ↻：单项时刷新该来源（现状语义；按当下可刷新判定）；多项 / 空列表时隐藏——每块自带 ↻，不提供「一次刷全部」 */
      var headRefresh = single && quotaRefreshRule(items[0], null) === "";
      ui.refresh.disabled = !headRefresh;
      if (ui.refresh.hidden !== !headRefresh) ui.refresh.hidden = !headRefresh;
      var qbusy = items.some(function (it) { return it.entry && it.entry.busy; });
      el.setAttribute("aria-busy", String(qbusy));
      el.classList.toggle("zu-qstale", items.some(function (it) { return it.mode.stale; }));
      syncCtxLite(el, bar.classList.contains("zu-light"));
      el.setAttribute("data-zusage-qstyle", state.quotaFloatStyle);
      var markup = !items.length ? '<div class="zu-qfloat-empty">' + escAttr(L("仅固定模式下还没有选择来源；在 ⚙「套餐额度」里勾选要显示的来源", "No sources pinned yet; pick sources under ⚙ Plan quota")) + "</div>"
        : (items.some(function (it) { return it.mode && it.mode.kind === "value"; }) ? quotaFloatLegend() : "") +   // 有进度条才标注「剩余」
          items.map(function (item) { return quotaFloatItemHtml(item); }).join("");
      if (ui.contents.__zuSig !== markup) {
        ui.contents.__zuSig = markup;
        ui.contents.innerHTML = markup;
        trackDirty = true;
      }
      quotaFloatBind(el, items);
      if (quotaTipFor === el || (el.contains && el.contains(quotaTipFor))) showQuotaTip(quotaTipFor);   // 悬停中数据刷新：内容跟随
    }

    /* ---------- v344 增强提示词按钮：模型 chip 左侧 ----------
     * 锚点：模型选择触发按钮（chat-model-select-trigger；空配置「管理模型」分支同名 testid
     * 一并覆盖）优先，缺位回退用量圆环（与额度 chip 同源锚缓存）；两者都缺不挂。
     * 点击读当前 composer 草稿（__zcodeLexicalInputE2E——Lexical 直写 DOM 不进 EditorState，
     * 该 E2E 桥是唯一官方写通道），经 pluginRequest("prompt-enhance") 由主进程按会话模型
     * 凭据一次性改写后回填；回填前重读草稿比对，用户已编辑则不覆盖。相位 idle→enhancing
     * 警示态 4s 自愈（v350.1 撤销相位已删除）。开关 enhance_enabled（推送面 enhanceEnabled）关
     * 闭或实例停用一律 restore；双 reapply（render 数据点 + heavy 对账点）兜回位置与相位，
     * __zuPhase 签名幂等，busy 旋转走 aria-busy CSS 不打断。 */
    var enhanceBtnCache = null;
    var enhancePhase = "idle";   // idle | enhancing
    var enhanceTimer = 0;        // 写入确认延时器（v350.1 起非撤销窗）
    var enhanceWaitTimer = 0;    // 渲染端等待兜底（主进程 60s 超时 + 轮询量级余量）
    var enhanceWarnText = "";    // 非空 = 警示态（4s 自愈）
    var enhanceWarnTimer = 0;
    var enhanceSettled = true;   // v344.1：true=本次请求已被消费/取消，迟到回包一律丢弃
    var enhanceInFlightId = "";  // v344.1：在途请求的 requestId（取消动作的定位键）
    var enhanceStartedAt = 0;    // 历史记录：本次增强发起时间（durationMs 用）
    var enhanceOriginal = "";    // 增强前草稿（历史记录 originalText 用）
    var enhanceSid = "";         // v344.3：发起时的会话身份（instSid/pickedSid）——回填前校验，防止结果写进切走后的新会话
    var enhanceCurSid = function () { return instSid || pickedSid || ""; };
    var enhanceScopeKey = "", enhanceOriginalState = "";
    /* v521 会话上下文（prompt-enhance.md（git 历史）「会话上下文」，issue #553）：能力视图 ready 且开启时，
     * 点击先异步查目标容量，再同步采集近期会话并立即发送（中间零 await）；enabled 即全部增强路由授权。
     * enhanceStep 是 enhancing 的子态（collecting|sending）；enhanceNoteText 是结算后的中性提示
     * （4s 自愈，星形图标，aria-label 跟随）；enhanceCtxGen 是上下文流程代际——取消/新点击/代际变化
     * 即失效在途回调，迟到的 targets 回包不触发请求。 */
    var enhanceCtxGen = 0;
    var enhanceCtx = null;        // 在途上下文流程 {rev, sent, draftNote}；sent=发送的 context 期望值（null=旧形状草稿请求），draftNote=草稿路径的结算 note 键
    var enhanceScopeObj = null;   // 点击时 readPaneScope 对象（zuEcCollect 的 scope 入参，与 enhanceScopeKey 同源同拍）
    var enhanceStep = "";         // collecting | sending（""=旧路径或已结算）
    var enhanceNoteText = "";     // 非空 = 中性提示态（4s 自愈）
    var enhanceNoteTimer = 0;
    function enhanceStateOf(api) {
      try { return api && typeof api.getEditorState === "function" ? JSON.stringify(api.getEditorState()) : ""; } catch (e) { return ""; }
    }
    function enhanceCurrentScope() {
      var sid = enhanceCurSid(), scope = readPaneScope(wantedEl, sid, pid, true);   // v354：增强链显式放行 draft（新会话未发首条消息）；其余消费面不传该参维持拒绝
      enhanceScopeObj = scope;   // v521：顺手留下采集用对象（与返回键同拍同源；epTestSignature 等旁路调用不消费）
      return scope ? JSON.stringify([scope.sid, scope.identity, scope.workspacePath, scope.remoteSessionId]) : "";
    }
    var ENHANCE_ANCHOR_SEL = '[data-testid="chat-model-select-trigger"]';
    var ENHANCE_INPUT_SEL = '[data-testid="v4-composer-input"]';
    var ENHANCE_WAIT_MS = 75000, ENHANCE_WARN_MS = 4000;
    var ENH_SVG_STAR = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" style="flex:0 0 auto"><path transform="matrix(1 0 0 1 0.524459 0.757238)" d="M6.1838 2.2198C6.6022 1.3093 7.8641 1.2266 8.1057 2.0939L8.84 4.7335C8.992 5.2783 9.3896 5.6893 9.9289 5.8595L12.5431 6.6827C13.4014 6.9536 13.2757 8.2113 12.3517 8.5987L9.9972 9.5861L9.8361 9.6583C9.0366 10.0399 8.3731 10.7089 8.0031 11.5138L6.9377 13.8341L6.8488 13.9943C6.3971 14.7003 5.39 14.7669 5.0734 14.1115L5.0158 13.9601L4.2815 11.3205C4.1485 10.8435 3.8277 10.4679 3.3879 10.2677L3.1916 10.1935L0.5783 9.3712C-0.2801 9.1005 -0.155 7.8418 0.7688 7.4542L3.1242 6.4679C3.9412 6.1253 4.632 5.4846 5.0402 4.6983L5.1184 4.5392L6.1838 2.2198ZM6.2004 4.88C5.652 6.0736 4.6394 7.0538 3.4279 7.5616L1.5295 8.3565L3.719 9.046C4.5745 9.3157 5.2059 9.9689 5.4465 10.8331L6.0608 13.0431L6.9201 11.174C7.4685 9.9802 8.4821 9.0001 9.6935 8.4923L11.591 7.6964L9.4025 7.0069C8.547 6.7373 7.9156 6.085 7.675 5.2208L7.0598 3.0099L6.2004 4.88ZM12.7072 0.214C12.8295 -0.052 13.198 -0.0764 13.2687 0.1769L13.6193 1.4396C13.6415 1.5192 13.7005 1.5797 13.7795 1.6046L15.0285 1.9982C15.2795 2.0772 15.243 2.4445 14.9728 2.5577L13.6281 3.1212C13.5431 3.1568 13.4722 3.226 13.4338 3.3097L12.8254 4.6349C12.703 4.9009 12.3344 4.9245 12.2638 4.671L11.9123 3.4093C11.8901 3.3296 11.8319 3.2691 11.7531 3.2442L10.5031 2.8507C10.2522 2.7715 10.2888 2.4045 10.5588 2.2911L11.9035 1.7267C11.9884 1.6911 12.0593 1.6228 12.0978 1.5392L12.7072 0.214Z"/></svg>';
    var ENH_SVG_BUSY = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-loader-circle size-4 text-foreground-subtle" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>';
    var ENH_SVG_WARN = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 auto"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';
    /* v472 本卡内选框（issue #477）：旧实现只取卡内第一个输入节点——假设的现场（仅夹具构造过）是布局
     * 切换后残留的隐藏旧编辑器排在前面，读到的是空草稿。选取只在**本卡内**进行，不外扩到页面：按几何
     * 就近取页面内输入框会选中相邻分栏的那一个，把别栏草稿发给模型再写回去（首轮审查夹具实证）。次序：
     * ①实例自己绑定的输入框（协调器按本 pane 选定的 composer）可见即用它 → ②卡内首个可见节点（矩形
     * 宽高均 >0；不看 visibility/opacity，口径窄于协调器 candidateVisible，只在绑定输入框不在卡内的
     * 短窗口走到）→ ③卡内没有可见节点时回到绑定的输入框（编辑器被按设计折叠时草稿仍在）→ ④卡内首个
     * 隐藏节点。绑定输入框刚被折叠、新输入框已可见的切换窗口里走②，不再读旧框的空草稿。卡内没有
     * 候选就是没有，调用方如实提示。 */
    function enhanceInputVisible(el) {
      try { var r = el.getBoundingClientRect(); return !!(r && r.width > 0 && r.height > 0); } catch (e) { return false; }
    }
    function enhanceInputNode() {
      var list = [], input = null, own = false, i;
      try { list = cardCache && cardCache.isConnected ? cardCache.querySelectorAll(ENHANCE_INPUT_SEL) : []; } catch (e) { }
      for (i = 0; i < list.length; i++) if (list[i] === composer) {   // ①可见即用；不可见先记下，③再回到它
        if (enhanceInputVisible(list[i])) return composer;
        own = true;
      }
      for (i = 0; i < list.length && !input; i++) if (enhanceInputVisible(list[i])) input = list[i];   // ②
      if (!input && own) return composer;   // ③
      if (!input && list.length) input = list[0];   // ④
      return input || null;
    }
    /* v480 输入桥记忆与归属凭证（issue #501：输入框有字却提示「输入框暂不可读」——节点在、桥没了）。宿主
     * E2ELexicalInputBridgePlugin（4.0.0 渲染包 W9t）的卸载清理会误伤别的编辑器：Lexical registerRootListener
     * 注销时以 (null, 当前根) 回调一次，卸载中的编辑器先 detach 自己的根，再 resolveInput(null)——退回
     * document.querySelector 取页面首个同 testid 节点，把自己的桥覆盖上去；effect 收尾的 detachBridge(attachedInput)
     * 又把桥对象与 ready 标记一并删掉。被波及的输入框编辑器还活着、草稿还在，桥却没了；宿主补挂轮询找到节点
     * 后即停，只有编辑器重新挂载或重启才重挂（包内代码静态核实，夹具确定性复现；未在真机制造现场）。
     * 宿主没有重挂入口，插件按归属凭证找回：见过「就绪且确属本节点编辑器」的桥就记进页面级 WeakMap（按节点
     * 索引，热更换代与多实例共享），桥丢了再按同一凭证核对后取回。凭证=沿输入节点的 React fiber 上溯找
     * LexicalComposer 的 context Provider（memoizedProps.value=[editor, config]，真机 4.0.0 实测距输入节点 5 层），
     * 要求 editor.getRootElement() 就是该节点，且桥的 getEditorState() 与 editor.getEditorState() 是同一对象——
     * 桥只闭包自己的编辑器，错绑到本节点的别栏桥过不了这一关。三种判定：凭证成立→照用并记住；判明是别栏的
     * 桥→不用它，改取记住的本节点的桥，没有则提示与桥未就绪相同（不把别栏草稿发给模型或写回别栏）；无从判定
     * （无 fiber、找不到 Provider、编辑器根不是该节点、桥没有 getEditorState）→沿用 v472 口径，节点上就绪的照用，
     * 不记住、不找回。取回时重新核对（节点被别的编辑器复用即不成立）；从不改写宿主节点上的桥属性。 */
    var enhanceBridgeMemo = window.__zusageEnhanceBridges || (window.__zusageEnhanceBridges = new WeakMap());   // 输入节点 → 见过就绪且确属它的桥
    function enhanceInputEditor(input) {   // 输入节点所属的 Lexical 编辑器；找不到回 null
      try {
        var ks = Object.keys(input), fk = "", i, f, n, v;
        for (i = 0; i < ks.length; i++) {
          if (ks[i].indexOf("__reactFiber$") === 0 || ks[i].indexOf("__reactInternalInstance$") === 0) { fk = ks[i]; break; }
        }
        if (!fk) return null;
        f = input[fk];
        for (n = 0; f && n < 24; n++, f = f.return) {
          v = f.memoizedProps && typeof f.memoizedProps === "object" ? f.memoizedProps.value : null;
          if (v && typeof v[0] === "object" && v[0] && typeof v[0].getRootElement === "function" && typeof v[0].getEditorState === "function" && v[1] && typeof v[1].getTheme === "function") return v[0];
        }
      } catch (e) { }
      return null;
    }
    /* "own"=桥确属该节点的编辑器；"foreign"=编辑器以该节点为根、桥却是别的编辑器的；null=无从判定 */
    function enhanceBridgeOwner(input, api) {
      if (!api || typeof api.getEditorState !== "function") return null;
      var editor = enhanceInputEditor(input);
      if (!editor) return null;
      try {
        if (editor.getRootElement() !== input) return null;
        return api.getEditorState() === editor.getEditorState() ? "own" : "foreign";
      } catch (e) { return null; }
    }
    function enhanceBridgeLive(input) {   // 节点上就绪的桥（未就绪或判明是别栏的回 null）；确属本节点时顺手记住
      var api = null;
      if (!input || input.getAttribute("data-e2e-lexical-bridge") !== "ready") return null;
      try { api = input.__zcodeLexicalInputE2E || null; } catch (e) { api = null; }
      if (!api) return null;
      var owner = enhanceBridgeOwner(input, api);
      if (owner === "foreign") return null;
      if (owner === "own" && enhanceBridgeMemo.get(input) !== api) enhanceBridgeMemo.set(input, api);
      return api;
    }
    function enhanceBridgeRecall(input) {   // 桥丢了：按凭证取回记住的桥，凭证不成立回 null
      var api = input ? enhanceBridgeMemo.get(input) : null;
      return api && enhanceBridgeOwner(input, api) === "own" ? api : null;
    }
    /* → { input, api }：api=节点上就绪的桥，不在时按凭证取回记住的桥，都没有则 null。调用方按 input/api
     * 的有无分别提示，不再并成「先输入内容」（v472）。 */
    function enhanceInputResolve() {
      var input = enhanceInputNode(), api = enhanceBridgeLive(input);
      if (!api) api = enhanceBridgeRecall(input);
      return { input: input, api: api };
    }
    function enhanceInputApi() { return enhanceInputResolve().api; }
    function enhanceSetPhase(p) {
      enhancePhase = p;
      var b = enhanceBtnCache;
      if (b) b.__zuPhase = "";   // 强制下一拍外观同步
      enhancePromptBtn();
    }
    function enhanceWarn(text) {
      enhanceWarnText = String(text || "");
      if (enhanceWarnTimer) { clearTimeout(enhanceWarnTimer); enhanceWarnTimer = 0; }
      if (enhanceWarnText) {
        enhanceWarnTimer = setTimeout(function () {
          enhanceWarnTimer = 0;
          if (inactive()) return;
          enhanceWarnText = "";
          enhanceSetPhase(enhancePhase);
        }, ENHANCE_WARN_MS);
      }
      enhanceSetPhase(enhancePhase);
    }
    /* v499 含引用草稿的安全增强（prompt-enhance.md（git 历史）「含引用草稿」条）。宿主 setText 即 replaceEditorText：
     * 清空根节点后按 \n\n 重建纯 TextNode、不解析引用语法（4.0.0 安装包与 3.18.2 源码镜像核对），整体文本回填会把
     * prompt-mention chip 降级成普通文字——此前含引用一律拒绝。现改走占位符通道：快照里的引用节点按文档序换成
     * 占位符 ⟦n:显示文字⟧ 发给模型（路径、URI、插件身份、data 不外发），回包校验通过后用原序列化对象逐字节回填，
     * 经宿主自带 setEditorStateJson 结构化写回（宿主草稿恢复同款通道；4.0.0 包内静态核实：parseEditorState 只导入
     * root、不处理光标，setEditorState 把根标脏故宿主正文监听照常发布、提交读编辑器实时快照）。
     * 只认 paragraph 块与 text/linebreak/tab/prompt-mention 行内节点；其余形态与自带 ⟦⟧ 的草稿一律判不支持，
     * 调用方维持原拒绝文案（fail-closed）。无引用草稿仍走 getText→setText 原路径，零改动。 */
    var ENH_REF_OPEN = "\u27e6", ENH_REF_CLOSE = "\u27e7";   // ⟦ ⟧：数学白方括号，草稿里几乎不出现；校验不过即不写回
    var ENH_REF_TOKEN = /\u27e6(\d+)(?::[^\u27e6\u27e7\n]*)?\u27e7/g;   // 占位符整体；只用于 match/replace/split（带 g，勿用 test）
    var ENH_REF_STRAY = /[\u27e6\u27e7]/;                            // 游离括号（无 g，test 无状态）
    var ENH_REF_ID = /^\u27e6(\d+)/;
    /* 快照 JSON → { text, mentions, labels, leadingId, state, blocks }；无引用或形态不受支持回 null。text 与
     * 宿主 $getPromptMarkdown 同构（文本原样、linebreak=\n、tab=\t、块间 \n\n），只是引用换成占位符。 */
    function enhanceMentionPlan(stateJson) {
      var state, blocks, out = [], mentions = [], labels = [], leadingId = 0, b, kids, i, node, text, label, isRef, isCmd;
      try { state = JSON.parse(stateJson); } catch (e) { return null; }
      blocks = state && state.root && state.root.children;
      if (!Array.isArray(blocks) || !blocks.length) return null;
      for (b = 0; b < blocks.length; b++) {
        kids = blocks[b] && blocks[b].children;
        if (!blocks[b] || blocks[b].type !== "paragraph" || !Array.isArray(kids)) return null;
        for (i = 0; i < kids.length; i++) {
          node = kids[i], isRef = false, isCmd = false;
          if (!node || typeof node !== "object") return null;
          if (node.type === "text") text = typeof node.text === "string" ? node.text : "";
          else if (node.type === "linebreak") text = "\n";
          else if (node.type === "tab") text = "\t";
          else if (node.type === "prompt-mention") {
            isRef = true;
            /* /命令类引用的位置有功能语义（宿主按文本前缀识别斜杠命令）：占位符用其 markdown（形如 /review）
             * 让模型认得出是命令，并要求结果仍以它开头；其它类别只锁「不丢」，允许模型调整语序
             * （真机保真度探针实证：模型会在句首的文件引用前加词，一律锁句首会造成无谓拒绝）。 */
            isCmd = node.category === "commands" && typeof node.markdown === "string" && !ENH_REF_STRAY.test(node.markdown) && node.markdown.indexOf("\n") < 0;
            label = String(isCmd ? node.markdown : node.text == null ? "" : node.text);
            if (typeof node.markdown !== "string" || ENH_REF_STRAY.test(label) || label.indexOf("\n") >= 0) return null;   // 显示文字自带括号/换行：占位符无法无歧义识别
            mentions.push(node);
            labels.push(label);
            text = ENH_REF_OPEN + mentions.length + ":" + label + ENH_REF_CLOSE;
          } else return null;
          if (!isRef && ENH_REF_STRAY.test(text)) return null;   // 正文自带括号：同上（占位符自身的括号不算）
          if (leadingId === 0 && text.trim()) leadingId = isCmd ? mentions.length : -1;   // 第一个非空白内容是 /命令引用→记其编号（>0），否则 -1
          out.push(text);
        }
        if (b < blocks.length - 1) out.push("\n\n");
      }
      return mentions.length ? { text: out.join(""), mentions: mentions, labels: labels, leadingId: leadingId > 0 ? leadingId : 0, state: state, blocks: blocks } : null;
    }
    /* 回包 → { json, markdown }；校验不过回 ""（调用方提示「引用未被完整保留」）。markdown=回包文本里的占位符
     * 换回各自 markdown（重复出现的降为显示文字），供读回比对与历史记录。 */
    function enhanceMentionBuild(plan, reply) {
      var text = String(reply || "").replace(/\r\n/g, "\n"), tokens = text.match(ENH_REF_TOKEN) || [], seen = {}, used = {}, mdUsed = {}, i, k, id, lines, parts, kids, para, tmpl, buf;
      if (ENH_REF_STRAY.test(text.replace(ENH_REF_TOKEN, ""))) return "";
      for (i = 0; i < tokens.length; i++) {   // 编号只认 1..N：不改号、不编造
        k = ENH_REF_ID.exec(tokens[i]);
        k = k ? parseInt(k[1], 10) : NaN;
        if (!(k >= 1 && k <= plan.mentions.length)) return "";
        seen[k] = true;
      }
      for (k = 1; k <= plan.mentions.length; k++) if (!seen[k]) return "";   // 不丢：每个引用至少出现一次
      if (plan.leadingId) {   // 句首的 /命令引用仍在句首（宿主按文本前缀识别斜杠命令，位置有功能语义）
        k = /^\s*\u27e6(\d+)/.exec(text);
        if (!k || parseInt(k[1], 10) !== plan.leadingId) return "";
      }
      lines = text.split("\n\n");
      for (i = 0; i < lines.length; i++) {
        parts = lines[i].split(ENH_REF_TOKEN), kids = [], buf = "", tmpl = plan.blocks[Math.min(i, plan.blocks.length - 1)];
        for (k = 0; k < parts.length; k++) {
          if (!(k % 2)) buf += parts[k];   // 偶数位=文本；相邻文本并入同一节点
          else {
            id = parseInt(parts[k], 10);
            /* 同一引用重复出现（真机保真度探针实证：模型会在正文里再次提到同一文件）：文档序首个仍是引用节点，
             * 其后降为显示文字的纯文本——不复制 chip、不带路径。 */
            if (used[id]) buf += plan.labels[id - 1];
            else {
              used[id] = true;
              if (buf) kids.push({ detail: 0, format: 0, mode: "normal", style: "", text: buf, type: "text", version: 1 });
              buf = "";
              kids.push(plan.mentions[id - 1]);   // 原序列化引用对象逐字节复用
            }
          }
        }
        if (buf) kids.push({ detail: 0, format: 0, mode: "normal", style: "", text: buf, type: "text", version: 1 });
        para = i < plan.blocks.length ? tmpl : JSON.parse(JSON.stringify(tmpl));   // 原段落对象就地复用（字段逐字节保留）；多出的段落克隆末段
        para.children = kids;
        lines[i] = para;
      }
      plan.state.root.children = lines;   // 快照是本请求 JSON.parse 所得、独有，就地改写（不用 for…in 拷贝：会丢 __proto__ 同名自有键）
      return { json: JSON.stringify(plan.state), markdown: text.replace(ENH_REF_TOKEN, function (m, id) { var n = parseInt(id, 10); if (mdUsed[n]) return plan.labels[n - 1]; mdUsed[n] = true; return String(plan.mentions[n - 1].markdown); }) };
    }
    /* ---------- v521 会话上下文：能力判定、文案与目标查询（prompt-enhance.md（git 历史）「会话上下文」） ---------- */
    function enhanceCtxView() { var u = state.pluginUpdate; return u && u.enhanceContext; }
    function enhanceCtxReady() {   // 桥缺失不算「不支持」：zuEcBridgePresent 为 false 按点击时 unavailable 处理（合同 §6）
      var ctx = enhanceCtxView();
      return !!(ctx && ctx.capability === 1 && ctx.readable);
    }
    function enhanceCtxOn() { var ctx = enhanceCtxView(); return !!(enhanceCtxReady() && ctx.enabled === true); }
    function enhanceIdleLabel() {   // 点击前 tooltip/aria 文案：旧主进程无视图完全现状；有视图只 off/configured/unsupported 三态
      var ctx = enhanceCtxView();
      if (!ctx) return L("增强提示词", "Enhance prompt");
      if (ctx.capability !== 1) return L("上下文增强需更新或重启后可用", "Context enhancement requires an update or restart");
      if (!ctx.readable || ctx.enabled !== true) return L("仅当前草稿", "Draft only");
      return L("上下文感知 · 最近 ", "Context-aware · last ") + ((ctx.turns > 0 && ctx.turns) || 3) + L(" 轮", " turns");
    }
    function enhanceCtxStepLabel() {   // enhancing 子态文案；旧路径（无子态）保持「增强中…」
      if (enhanceStep === "collecting") return L("正在读取当前会话…", "Reading current conversation…");
      if (enhanceStep === "sending") return L("正在增强…", "Enhancing…");
      return L("增强中…", "Enhancing…");
    }
    /* 结算后的中性提示文案（合同 §6 文案表；used 且截断未取满请求轮数 → budget 档） */
    function enhanceCtxNote(key, sentOverride) {
      var sent = sentOverride !== undefined ? sentOverride : (enhanceCtx && enhanceCtx.sent);
      switch (key) {
        case "used":
          if (sent && sent.truncated && sent.requestedTurns > 0 && sent.actualTurns < sent.requestedTurns) return L("上下文超出预算，已减少历史", "History reduced to fit the budget");
          return L("已结合 ", "Used ") + (sent ? sent.actualTurns : 0) + L(" 轮上下文", " context turns");
        case "limited": return L("已结合 ", "Used ") + (sent ? sent.actualTurns : 0) + L(" 轮（部分历史不可用）", " turns (limited history)");
        case "empty": return L("无可用历史，本次仅增强草稿", "No eligible history; draft only");
        case "unavailable": return L("无法确认近期上下文，本次未发送历史", "Recent context unavailable; no history sent");
        case "fallback": return L("本次仅增强草稿，未使用历史", "Draft only; history not used");
        case "budget_none": return L("上下文超出预算，本次仅增强草稿", "History over budget; draft only");
        case "changed": return L("会话或草稿已变化，本次结果未应用", "Session or draft changed; result not applied");
        case "revoked": return L("上下文功能已关闭，本次结果未应用", "Conversation context turned off; result not applied");
        case "meta_missing": return L("增强回执缺少上下文确认，本次结果未应用", "Context receipt missing; result not applied");
      }
      return "";
    }
    function enhanceNoteShow(text) {   // 中性提示（4s 自愈，星形图标）：与警示位（enhanceWarn）互不占用
      enhanceNoteText = String(text || "");
      if (enhanceNoteTimer) { clearTimeout(enhanceNoteTimer); enhanceNoteTimer = 0; }
      if (enhanceNoteText) {
        enhanceNoteTimer = setTimeout(function () {
          enhanceNoteTimer = 0;
          if (inactive()) return;
          enhanceNoteText = "";
          enhanceSetPhase(enhancePhase);
        }, ENHANCE_WARN_MS);
      }
      enhanceSetPhase(enhancePhase);
    }
    function enhanceCtxTargetsReq(pid, mid) {   // 纯 IPC：默认模式只用点击时将写进请求的供应商/模型；custom 由主进程按已保存配置解析。
      var req = {};
      var ep = state.pluginUpdate && state.pluginUpdate.enhanceProvider;
      if (!(ep && ep.mode === "custom")) {
        var p = pid || "", m = mid || "";
        if (p) req.providerId = p;
        if (m) req.modelId = m;
        if (nativeCtxVal > 0) req.capacityTokens = nativeCtxVal;
      }
      return req;
    }
    function enhanceCtxTargetsQuery(done, pid, mid) {   // 每次点击全新查询目标与容量；enabled 已由主进程视为全部路由授权
      pluginRequest("enhance-context-targets", enhanceCtxTargetsReq(pid, mid), function (res) {
        if (inactive()) return;
        var ok = !!(res && res.ok && Array.isArray(res.targets) && res.targets.length);
        done(ok ? res : null);
      });
    }
    /* 在途带上下文的请求遇到策略代际变化（合同 §6 第 9 条）：取消并提示 revoked（总开关/策略关闭、视图不可读）
     * 或 changed（其余变化，如轮数/授权记录变动）。由 09 分片 syncUpdate 调用（跨分片 typeof 守卫先例）。 */
    function enhanceCtxTick() {
      if (!enhanceCtx || enhanceSettled) return;
      var ctx = enhanceCtxView();
      if (ctx && ctx.revision === enhanceCtx.rev) return;
      if (enhanceInFlightId) pluginRequest("prompt-enhance-cancel", { requestId: enhanceInFlightId });
      forgetPluginRequest(enhanceInFlightId);
      enhanceCtxGen++;
      if (enhanceWaitTimer) { clearTimeout(enhanceWaitTimer); enhanceWaitTimer = 0; }
      if (enhanceNoteTimer) { clearTimeout(enhanceNoteTimer); enhanceNoteTimer = 0; }
      enhanceInFlightId = "";
      var noteKey = (!ctx || ctx.enabled !== true || !ctx.readable) ? "revoked" : "changed";
      enhanceCtx = null; enhanceStep = ""; enhanceSettled = true;
      enhanceOriginal = ""; enhanceSid = "";
      enhanceNoteShow(enhanceCtxNote(noteKey));
      enhanceSetPhase("idle");
    }
    /* v521 上下文开启时的点击流程（合同 §6 第 1–9 条）。现有同步校验与快照已在上游完成；
     * 目标查询是异步的，发送前同步复验（身份/草稿/快照/代际），采集与发送之间零 await。
     * 回包处理链与旧路径同构（守卫全保留），带上下文的请求额外做 contextMeta 全等校验，
     * 历史记录追加 context 字段，成功后出中性提示。 */
    function enhanceCtxRun(api, draft, plan, useCustom, providerId, modelId, ep, ctxAtClick) {
      var myGen = ++enhanceCtxGen;
      enhanceCtx = { rev: ctxAtClick && ctxAtClick.revision, sent: null, draftNote: "" };
      enhanceStep = "collecting";
      if (enhanceTimer) { clearTimeout(enhanceTimer); enhanceTimer = 0; }
      if (enhanceWarnTimer) { clearTimeout(enhanceWarnTimer); enhanceWarnTimer = 0; }
      if (enhanceNoteTimer) { clearTimeout(enhanceNoteTimer); enhanceNoteTimer = 0; }
      enhanceWarnText = ""; enhanceNoteText = "";
      enhanceSetPhase("enhancing");
      enhanceSettled = false;
      enhanceStartedAt = Date.now();   // 历史记录 durationMs 起点（含目标查询与采集）
      enhanceInFlightId = "";
      var myId = "";
      var finish = function (fn) {   // 与旧路径同款回执身份门：只消费当前在途那笔
        if (enhanceSettled || inactive()) return;
        if (!myId || enhanceInFlightId !== myId) return;
        enhanceSettled = true;
        enhanceInFlightId = "";
        if (enhanceWaitTimer) { clearTimeout(enhanceWaitTimer); enhanceWaitTimer = 0; }
        fn();
      };
      var settleIdle = function (noteKey) {   // 未发送即收口：清兜底定时器，noteKey 可空
        enhanceSettled = true;
        if (enhanceWaitTimer) { clearTimeout(enhanceWaitTimer); enhanceWaitTimer = 0; }
        enhanceCtx = null; enhanceStep = "";
        /* 相位必须一并回 idle：提示（note）只是 idle 上的叠加文案，4s 自愈后会按 enhancePhase 重绘——
         * 残留 "enhancing" 会让按钮重新进入忙态、且点击被上方的 settled 门忽略，只能刷新恢复
         * （隔离实例真机验收缺陷 #2：unavailable/changed 提示过后卡在「增强中…」） */
        enhancePhase = "idle";
        if (noteKey) enhanceNoteShow(enhanceCtxNote(noteKey));
        else enhanceSetPhase("idle");
      };
      enhanceWaitTimer = setTimeout(function () {   // 75s 兜底：目标查询/采集/发送整体窗口（旧路径同量级）
        enhanceWaitTimer = 0;
        if (enhanceCtxGen !== myGen) return;   // 已被取消/新点击接管：不动现状
        enhanceSettled = true;   // 超时即结算：迟到的目标回执被 settled 位拦下，不得再发送（第三轮审查 MINOR）
        if (enhanceInFlightId) pluginRequest("prompt-enhance-cancel", { requestId: enhanceInFlightId });
        forgetPluginRequest(enhanceInFlightId);
        enhanceInFlightId = "";
        enhanceCtx = null; enhanceStep = "";
        enhanceWarn(L("增强超时，请稍后重试", "Enhance timed out"));
        enhanceSetPhase("idle");
      }, ENHANCE_WAIT_MS);
      /* 发送前同步复验（合同 §6 第 4 条）：会话/范围/草稿/快照/代际任一不成立 → note changed 零发送 */
      function revalidated() {
        if (enhanceCtxGen !== myGen || enhanceSettled || inactive()) return false;
        if (enhanceCurSid() !== enhanceSid || !enhanceScopeKey || enhanceCurrentScope() !== enhanceScopeKey) return false;
        var nowDraft = null;
        try { nowDraft = String(api.getText() || ""); } catch (e) { nowDraft = null; }
        if (nowDraft !== enhanceOriginal) return false;
        if (enhanceOriginalState) {
          var nowState = "";
          try { nowState = typeof api.getEditorState === "function" ? JSON.stringify(api.getEditorState()) : ""; } catch (e) { nowState = ""; }
          if (nowState !== enhanceOriginalState) return false;
        }
        return true;
      }
      function basePayload() {
        var sendText = plan ? plan.text : draft;
        var payload = useCustom ? { revision: ep.revision, text: sendText } : { providerId: providerId, modelId: modelId, text: sendText };
        payload.source = "chat";
        payload.contextRevision = ctxAtClick ? ctxAtClick.revision : undefined;
        return payload;
      }
      function send(payload, noteKey) {   // 发送并接管回包；noteKey=草稿路径的结算 note 键（""=带上下文）
        enhanceCtx.draftNote = noteKey || "";
        enhanceStep = "sending";
        enhanceSetPhase("enhancing");
        myId = pluginRequest(useCustom ? "prompt-enhance-v2" : "prompt-enhance", payload, function (res) { enhanceCtxReply(res); });
        enhanceInFlightId = myId;
      }
      function sendDraft(noteKey, targetsRes) {   // 旧形状请求（仍带 source/contextRevision，无 context）
        if (!revalidated()) { settleIdle("changed"); return; }
        var payload = basePayload();
        if (!useCustom) {
          var cap = targetsRes && targetsRes.capacityTokens > 0 ? targetsRes.capacityTokens : (nativeCtxVal > 0 ? nativeCtxVal : 0);
          if (cap > 0) payload.capacityTokens = cap;
        }
        send(payload, noteKey);
      }
      function sendContext(targetsRes) {
        if (!revalidated()) { settleIdle("changed"); return; }
        var ctxNow = enhanceCtxView();
        if (!ctxNow || ctxNow.revision !== targetsRes.revision) { settleIdle("changed"); return; }   // 等待期间策略已变化：不在旧代际上发送
        /* 同步采集并立即发送（合同 §6 第 5 条）：此函数到 pluginRequest 之间不得插入 await */
        var snap = null;
        try {
          snap = zuEcCollect(enhanceScopeObj, enhanceSid, {
            requestedTurns: ctxNow.turns,
            maxChars: Math.min(ctxNow.maxChars || 12000, targetsRes.maxChars || ctxNow.maxChars || 12000),
            capacityTokens: targetsRes.capacityTokens,
            fixedTokens: targetsRes.fixedTokens,
            draftText: plan ? plan.text : draft,
            draftSession: enhanceSid === "draft"
          });
        } catch (e) { snap = null; }
        var payload = basePayload();
        if (!useCustom && targetsRes.capacityTokens > 0) payload.capacityTokens = targetsRes.capacityTokens;
        if (snap && (snap.state === "used" || snap.state === "partial")) {
          var ctxPayload = { version: 1, requestedTurns: snap.requestedTurns, state: snap.state, actualTurns: snap.actualTurns, truncated: !!snap.truncated, messages: (snap.messages || []).map(function (m) { return { role: m.role, content: m.content }; }) };
          if (snap.reason) ctxPayload.reason = snap.reason;   // used+预算裁剪=budget、partial=window_truncated（合同 §11：主进程/puller 校验要求 used 且 truncated 时必须带 budget）
          payload.context = ctxPayload;
          enhanceCtx.sent = { state: snap.state, requestedTurns: snap.requestedTurns, actualTurns: snap.actualTurns, messageCount: ctxPayload.messages.length, contextChars: snap.contextChars || 0, truncated: !!snap.truncated };
          send(payload, "");
          return;
        }
        if (snap && snap.state === "empty") { sendDraft("empty", targetsRes); return; }
        if (snap && snap.state === "budget_exhausted") { sendDraft("budget_none", targetsRes); return; }
        /* unavailable / 采集抛错：默认零请求回 idle；显式允许降级才走草稿（note fallback） */
        if (ctxAtClick && ctxAtClick.allowFallback === true) { sendDraft("fallback", targetsRes); return; }
        settleIdle("unavailable");
      }
      function enhanceCtxReply(res) {
        finish(function () {
          if (state.enhanceEnabled === false) { restoreEnhanceBtn(true); return; }
          var sentSnapshot = enhanceCtx ? enhanceCtx.sent : null, draftNote = enhanceCtx ? enhanceCtx.draftNote : "";
          if (res && res.ok && typeof res.text === "string" && res.text) {
            if (sentSnapshot) {   // 带上下文的请求：contextMeta 全等校验（合同 §6 第 7 条）——缺/不等不写回不记历史
              var m = res.contextMeta;
              if (!m || m.state !== sentSnapshot.state || m.requestedTurns !== sentSnapshot.requestedTurns || m.actualTurns !== sentSnapshot.actualTurns || m.messageCount !== sentSnapshot.messageCount || m.contextChars !== sentSnapshot.contextChars || m.truncated !== sentSnapshot.truncated) {
                enhanceCtx = null; enhanceStep = "";
                enhanceNoteShow(enhanceCtxNote("meta_missing"));
                enhanceSetPhase("idle");
                return;
              }
            }
            var apiNow = enhanceInputApi();
            if (enhanceSid !== "" && (enhanceCurSid() !== enhanceSid || !enhanceScopeKey || enhanceCurrentScope() !== enhanceScopeKey)) {   // v344.3 会话闸（与旧路径同款）
              enhanceWarn(L("会话已切换，本次结果未应用", "Session changed; the result was not applied"));
              enhanceCtx = null; enhanceStep = "";
              enhanceSetPhase("idle");
              return;
            }
            var current = "", currentState = "", readOk = true;
            try {
              current = apiNow ? String(apiNow.getText() || "") : "";
              if (enhanceOriginalState && apiNow && typeof apiNow.getEditorState === "function") currentState = JSON.stringify(apiNow.getEditorState());
            } catch (e) { readOk = false; }
            if (!apiNow || !readOk) {
              enhanceWarn(L("输入框暂不可读，本次结果未应用", "Input box not readable; the result was not applied"));
              enhanceCtx = null; enhanceStep = "";
              enhanceSetPhase("idle");
              return;
            }
            if (current !== draft || (enhanceOriginalState && currentState !== enhanceOriginalState)) {
              enhanceWarn(L("草稿已变化，未覆盖你的最新内容", "Draft changed; your latest edits were kept"));
              enhanceCtx = null; enhanceStep = "";
              enhanceSetPhase("idle");
              return;
            }
            var built = plan ? enhanceMentionBuild(plan, res.text) : null;
            if (plan && !built) {
              enhanceWarn(L("引用未被完整保留，本次结果未应用", "References were not preserved; the result was not applied"));
              enhanceCtx = null; enhanceStep = "";
              enhanceSetPhase("idle");
              return;
            }
            if (built && typeof apiNow.setEditorStateJson !== "function") {
              enhanceWarn(L("输入框暂不可读，本次结果未应用", "Input box not readable; the result was not applied"));
              enhanceCtx = null; enhanceStep = "";
              enhanceSetPhase("idle");
              return;
            }
            try {
              if (built) apiNow.setEditorStateJson(built.json); else apiNow.setText(res.text);
            } catch (e) {
              enhanceWarn(L("写回输入框失败", "Failed to write back"));
              enhanceCtx = null; enhanceStep = "";
              enhanceSetPhase("idle");
              return;
            }
              /* Lexical editor.update 异步提交；下一任务读取已提交状态，不能同步判失败。 */
              enhanceTimer = setTimeout(function () {
                enhanceTimer = 0;
                if (inactive() || state.enhanceEnabled === false) return;
                if (enhanceCurSid() !== enhanceSid || !enhanceScopeKey || enhanceCurrentScope() !== enhanceScopeKey) {
                  enhanceOriginal = ""; enhanceSid = "";
                  enhanceCtx = null; enhanceStep = "";
                  enhanceSetPhase("idle");
                  return;
                }
                var committed = "";
                try { committed = String(apiNow.getText() || ""); } catch (e) { }
                if (enhanceInputApi() !== apiNow || committed.replace(/\r\n/g, "\n") !== (built ? built.markdown : res.text).replace(/\r\n/g, "\n")) {
                  enhanceWarn(L("写回输入框失败或草稿已变化", "Write failed or draft changed"));
                  enhanceCtx = null; enhanceStep = "";
                  enhanceSetPhase("idle");
                  return;
                }
                /* v350.1 撤销相位已删除：应用成功即记录历史并回初始态。v521：记录带 context 字段
                 * （used/partial 取发送值；草稿路径按 empty/budget_exhausted/fallback；上下文关闭为 disabled），
                 * 成功后出中性提示（used 且截断未取满 → budget 档，partial → limited）。 */
                enhanceSetPhase("idle");
                var histCtx;
                if (sentSnapshot) histCtx = { mode: "context", state: sentSnapshot.state, requestedTurns: sentSnapshot.requestedTurns, actualTurns: sentSnapshot.actualTurns, messageCount: sentSnapshot.messageCount, contextChars: sentSnapshot.contextChars, truncated: sentSnapshot.truncated };
                else if (draftNote === "disabled" || !ctxAtClick) histCtx = { mode: "draft", state: "disabled", requestedTurns: 0, actualTurns: 0, messageCount: 0, contextChars: 0, truncated: false };
                else histCtx = { mode: "draft", state: draftNote === "budget_none" ? "budget_exhausted" : draftNote, requestedTurns: (ctxAtClick && ctxAtClick.turns) || 0, actualTurns: 0, messageCount: 0, contextChars: 0, truncated: false };
                if (typeof enhanceHistoryAdd === "function") enhanceHistoryAdd({ requestId: myId, source: "chat", providerName: useCustom ? (ep.providerId || "custom") : providerId, modelId: useCustom ? ep.model : modelId, originalText: enhanceOriginal, enhancedText: built ? built.markdown : res.text, usage: res.usage || null, createdAt: new Date().toISOString(), durationMs: Date.now() - (enhanceStartedAt || Date.now()), context: histCtx });
                var noteKey2 = sentSnapshot ? (sentSnapshot.state === "partial" ? "limited" : "used") : draftNote;
                enhanceCtx = null; enhanceStep = "";
                enhanceNoteShow(enhanceCtxNote(noteKey2, sentSnapshot));   // note 先取值再清在途（sent 需要轮数）
              }, 0);
          } else {
            /* 失败：与旧路径同构（kind→kindMap 本地化，error 短语兜底），扩展上下文专属 kind；带上下文的
             * 失败回执不带 detail（主进程已剥），此处不再展示上游正文。 */
            if (res && res.kind === "cancelled") { enhanceCtx = null; enhanceStep = ""; enhanceSetPhase("idle"); return; }
            var kindMap = {
              server: L("模型服务返回错误", "Model server error"),
              http: L("模型服务返回错误", "Model server error"),
              bad_request: L("请求被模型服务拒绝", "Rejected by model service"),
              path: L("服务端点不存在", "Endpoint not found"),
              rate: L("请求过于频繁，稍后再试", "Rate limited; try later"),
              balance: L("套餐额度或资源包不足，无法增强", "Insufficient plan quota or resource pack"),
              plan_auth: L("当前套餐暂不支持增强（无可用的对话凭据）", "This plan has no usable credential; enhancement unavailable"),
              auth: L("凭据无效或已过期", "Credential invalid or expired"),
              timeout: L("增强请求超时", "Enhance timed out"),
              network: L("网络请求失败", "Network request failed"),
              parse: L("响应解析失败", "Bad response"),
              empty: L("模型返回为空", "Empty completion"),
              unsupported: L("该供应商协议不受支持", "Unsupported provider protocol"),
              provider: L("供应商配置不可用", "Provider config unavailable"),
              unavailable: L("主进程模块未就绪，请完全重启 ZCode", "Main-process module not ready; fully restart ZCode"),
              disabled: L("增强功能已关闭", "Prompt enhance is off"),
              invalid_input: L("草稿长度超出范围", "Draft length out of range"),
              invalid_model: L("当前模型不可用", "Current model unavailable"),
              /* v521 上下文白名单拒绝（零网络，无 detail） */
              context_unsupported: L("上下文增强需更新或重启后可用", "Context enhancement requires an update or restart"),
              context_changed: L("上下文配置已变化，请重试", "Context settings changed; try again"),
              context_invalid: L("上下文载荷被拒绝，本次未发送历史", "Context payload rejected; no history sent"),
              /* 新浮层 + 旧主进程混载兜底：旧域仍会返回 context_consent，按能力不足提示。 */
              context_consent: L("上下文增强需更新或重启后可用", "Context enhancement requires an update or restart"),
              context_unauthorized: L("增强目的地未通过安全校验，请重试", "Enhancement destination failed route validation; try again")
            };
            var errPhrase = res && res.error ? String(res.error) : "";
            var reason = (errPhrase === "invalid provider" ? L("供应商身份无效，请重试", "Invalid provider identity") : "")
              || (res && res.kind === "team_auth" ? enhanceTeamAuthText(res) : "")
              || (res && res.kind === "plan_auth" ? enhancePlanAuthText(res) : "")   // v828（issue 998）：环节码不在本地表内时回空，回落下方 kindMap 通用文案
              || (res && res.kind && kindMap[res.kind]) || errPhrase || (res && res.kind) || "enhance failed";
            enhanceWarn(L("增强失败：", "Enhance failed: ") + reason);
            enhanceCtx = null; enhanceStep = "";
            enhanceSetPhase("idle");
          }
        });
      }
      /* 第 1 步：按点击时将写入请求的供应商/模型异步查目标与容量。回调过代际门。 */
      enhanceCtxTargetsQuery(function (res) {
        if (enhanceCtxGen !== myGen || enhanceSettled || inactive()) return;
        if (!res || !res.targets || !res.targets.length || !res.revision) {
          if (ctxAtClick && ctxAtClick.allowFallback === true) { sendDraft("fallback", null); return; }
          settleIdle("unavailable");
          return;
        }
        sendContext(res);
      }, providerId, modelId);
    }
    function onEnhanceClick() {
      if (inactive()) return;
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance")) { restoreEnhanceBtn(true); return; }
      if (enhancePhase === "enhancing") {
        if (enhanceSettled) return;   // 写入已提交，等待编辑器状态确认，不再接受取消
        /* v344.1 增强中再点 = 取消：置 settled 丢弃迟到回包（不再应用结果），通知主进程
         * abort 在途请求（prompt-enhance-cancel，fire-and-forget），静默恢复初始可点击态。 */
        enhanceSettled = true;
        enhanceCtxGen++;   // v521：失效采集/目标查询在途回调（迟到的 targets 回包不触发请求）
        enhanceCtx = null; enhanceStep = "";
        if (enhanceNoteTimer) { clearTimeout(enhanceNoteTimer); enhanceNoteTimer = 0; }
        enhanceNoteText = "";
        if (enhanceWaitTimer) { clearTimeout(enhanceWaitTimer); enhanceWaitTimer = 0; }
        if (enhanceInFlightId) pluginRequest("prompt-enhance-cancel", { requestId: enhanceInFlightId });
        forgetPluginRequest(enhanceInFlightId);
      enhanceInFlightId = "";   // 清身份键：R1 的迟到回包被 finish 身份门丢弃，不误入后续请求槽位
        enhanceOriginal = "";
        enhanceSid = "";
        enhanceSetPhase("idle");
        return;
      }
      if (enhancePhase === "undo") {   // v350.1 撤销相位已删除（用户拍板去掉该状态展示）：理论不可达，兜底回初始态
        if (enhanceTimer) { clearTimeout(enhanceTimer); enhanceTimer = 0; }
        enhanceSetPhase("idle");
        return;
      }
      /* v472 读取失败分流（issue #477）：找不到节点 / 桥未就绪 / 读取抛错 / 桥读空 / 真空草稿各给真实
       * 提示，旧实现五种状态并成同一句「先输入内容再增强」——输入框里有字却被告知没输入。 */
      var pick = enhanceInputResolve();
      if (!pick.input) { enhanceWarn(L("未找到当前输入框，暂不能增强", "Input box not found; cannot enhance yet")); return; }
      if (!pick.api) { enhanceWarn(L("输入框暂不可读，请重试；仍不行时完全重启 ZCode", "Input box not readable; retry, or fully restart ZCode if it persists")); return; }
      var api = pick.api;
      var draft = "";
      try { draft = String(api.getText() || ""); } catch (e) { enhanceWarn(L("读取草稿失败，请重试", "Failed to read the draft; try again")); return; }
      if (!draft.trim()) {
        /* 桥读回为空而节点自身 DOM 有字：桥错绑到别的（空）编辑器，或输入法组合尚未提交的瞬态，
         * 不是用户没输入。只比是否为空，不解析、不外发节点文本。 */
        var shown = "";
        try { shown = String(pick.input.textContent || ""); } catch (e) { }
        enhanceWarn(shown.trim() ? L("未能读取输入框里的草稿，请重试；仍不行时完全重启 ZCode", "Could not read the draft; retry, or fully restart ZCode if it persists")
          : L("先输入内容再增强", "Type a prompt to enhance first"));
        return;
      }
      if (draft.length > 20000) { enhanceWarn(L("草稿过长（上限 20000 字符）", "Draft exceeds the 20000-character limit")); return; }   // 主进程同值预检
      var providerId = (quotaSelection && quotaSelection.providerId) ? quotaSelection.providerId : (quotaProvider || "");
      var modelId = (quotaSelection && quotaSelection.modelId) ? quotaSelection.modelId : (quotaModel || "");
      var ep = state.pluginUpdate && state.pluginUpdate.enhanceProvider;
      if (!ep || ep.capability !== 1) { enhanceWarn(L("请完全重启 ZCode 以加载增强配置支持", "Fully restart ZCode to load enhancement settings support")); return; }
      if (ep.mode === "custom" && ep.available !== true) {
        /* issue #440：win32 平台门（v357）下 available 恒 false——「完全重启」文案方向误导
         * （重启不会解除平台限制），按 platformLimited 如实提示，与设置页 EP 分区同口径。 */
        enhanceWarn(ep.platformLimited
          ? L("当前平台暂不支持自定义增强供应商", "Custom enhancement providers are not supported on this platform")
          : L("请完全重启 ZCode 以加载增强配置支持", "Fully restart ZCode to load enhancement settings support"));
        return;
      }
      if (ep.unreadable) { enhanceWarn(L("增强配置文件不可读，请检查权限", "Enhancement settings unreadable; check permissions")); return; }
      var useCustom = ep.mode === "custom";
      if (!useCustom && (!providerId || !modelId)) { enhanceWarn(L("未识别当前模型，暂不能增强", "Current model not identified")); return; }
      if (useCustom && (!ep.model || !ep.baseUrl)) { enhanceWarn(L("请先配置增强供应商和模型", "Configure the enhancement provider and model first")); return; }
      enhanceSid = enhanceCurSid();
      enhanceScopeKey = enhanceCurrentScope();
      if (!enhanceSid || !enhanceScopeKey) { enhanceWarn(L("未识别当前会话，暂不能增强", "Current session not identified")); return; }
      enhanceOriginalState = "";
      try {
        if (typeof api.getEditorState === "function" && typeof api.setEditorStateJson === "function") enhanceOriginalState = JSON.stringify(api.getEditorState());
      } catch (e) { enhanceWarn(L("无法保存草稿状态", "Cannot preserve draft state")); return; }
      /* v499：含引用草稿分三路——桥有序列化能力且快照形态受支持→占位符通道（plan）；桥缺序列化能力且草稿文本
       * 带可识别引用、或快照形态不受支持→维持原拒绝（fail-closed）；其余→原路径。 */
      var plan = null;
      if (enhanceOriginalState && /"type"\s*:\s*"prompt-mention"/.test(enhanceOriginalState)) {
        plan = enhanceMentionPlan(enhanceOriginalState);
        if (!plan) { enhanceOriginalState = ""; enhanceWarn(L("草稿含引用，暂不能安全增强", "Cannot safely enhance a draft with mentions")); return; }
        if (plan.text.length > 20000) {   // 长度上限按实际发送的占位文本预检：上方那道量的是 getText 草稿，两串不保证同长
          enhanceOriginalState = ""; enhanceWarn(L("草稿过长（上限 20000 字符）", "Draft exceeds the 20000-character limit")); return;
        }
      } else if (!enhanceOriginalState && /\]\((?:file|plugin|skill|agent):\/\//.test(draft)) {
        enhanceOriginalState = "";
        enhanceWarn(L("草稿含引用，暂不能安全增强", "Cannot safely enhance a draft with mentions")); return;
      }
      enhanceOriginal = draft;
      /* v521：能力 ready 且开启 → 上下文流程（异步查目标→同步采集→发送）；否则旧路径
       * 逐字节等价，仅请求多 source:"chat"/contextRevision/capacityTokens 三个字段（见下方载荷）。 */
      if (enhanceCtxOn()) { enhanceCtxRun(api, draft, plan, useCustom, providerId, modelId, ep, enhanceCtxView()); return; }
      if (enhanceTimer) { clearTimeout(enhanceTimer); enhanceTimer = 0; }
      if (enhanceWarnTimer) { clearTimeout(enhanceWarnTimer); enhanceWarnTimer = 0; }
      enhanceWarnText = "";
      enhanceSetPhase("enhancing");
      enhanceSettled = false;
      /* v344.1 回执身份门：只有「当前在途那笔」的回包才允许消费——取消/还原后的迟到
       * 回包、被新请求覆盖的旧回包（相邻生成的竞态）一律在此丢弃，不再误入新请求的槽位。 */
      var myId = "";
      var finish = function (fn) {
        if (enhanceSettled || inactive()) return;
        if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance")) {
          enhanceSettled = true; enhanceInFlightId = "";
          if (enhanceWaitTimer) { clearTimeout(enhanceWaitTimer); enhanceWaitTimer = 0; }
          return;
        }
        /* 身份不匹配（R1 迟到回包落在 R2 在途之后）只丢弃本回包——enhanceSettled 闩的属主
         * 已是 R2，误置会把 R2 的回包与 75s 兜底一起闩死（第二轮复审探针实证的回归）。 */
        if (!myId || enhanceInFlightId !== myId) return;
        enhanceSettled = true;
        enhanceInFlightId = "";
        if (enhanceWaitTimer) { clearTimeout(enhanceWaitTimer); enhanceWaitTimer = 0; }
        fn();
      };
      enhanceWaitTimer = setTimeout(function () {
        enhanceWaitTimer = 0;
        if (enhanceInFlightId) pluginRequest("prompt-enhance-cancel", { requestId: enhanceInFlightId });
        forgetPluginRequest(enhanceInFlightId);
        finish(function () {
          enhanceWarn(L("增强超时，请稍后重试", "Enhance timed out"));
          enhanceSetPhase("idle");
        });
      }, ENHANCE_WAIT_MS);
      enhanceStartedAt = Date.now();   // 历史记录 durationMs 起点（含网络等待与重试）
      enhanceInFlightId = "";
      /* v521：聊天增强恒带来源标记与策略代际（主进程上下文白名单的必要条件；旧主进程忽略未知字段），
       * 默认模式另带原生上下文容量（自定义模式不传 capacityTokens）。 */
      var enhancePayload = useCustom ? { revision: ep.revision, text: plan ? plan.text : draft } : { providerId: providerId, modelId: modelId, text: plan ? plan.text : draft };
      enhancePayload.source = "chat";
      var enhanceCtxAtSend = enhanceCtxView();
      if (enhanceCtxAtSend) enhancePayload.contextRevision = enhanceCtxAtSend.revision;
      if (!useCustom && nativeCtxVal > 0) enhancePayload.capacityTokens = nativeCtxVal;
      myId = pluginRequest(useCustom ? "prompt-enhance-v2" : "prompt-enhance", enhancePayload, function (res) {
        finish(function () {
          if (state.enhanceEnabled === false) { restoreEnhanceBtn(true); return; }
          if (res && res.ok && typeof res.text === "string" && res.text) {
            var apiNow = enhanceInputApi();
            if (enhanceSid !== "" && (enhanceCurSid() !== enhanceSid || !enhanceScopeKey || enhanceCurrentScope() !== enhanceScopeKey)) {   // v344.3：会话已切换（内容比对无法区分的场景）——绝不写进新会话
              enhanceWarn(L("会话已切换，本次结果未应用", "Session changed; the result was not applied"));
              enhanceSetPhase("idle");
              return;
            }
            var current = "", currentState = "", readOk = true;
            try {
              current = apiNow ? String(apiNow.getText() || "") : "";
              if (enhanceOriginalState && apiNow && typeof apiNow.getEditorState === "function") currentState = JSON.stringify(apiNow.getEditorState());
            } catch (e) { readOk = false; }
            if (!apiNow || !readOk) {   // 回包时输入框已不在本卡、桥不可用或读取抛错：不是草稿变了，如实提示且不写入
              enhanceWarn(L("输入框暂不可读，本次结果未应用", "Input box not readable; the result was not applied"));
              enhanceSetPhase("idle");
              return;
            }
            if (current !== draft || (enhanceOriginalState && currentState !== enhanceOriginalState)) {   // 回填前快照比对：用户已编辑不覆盖
              enhanceWarn(L("草稿已变化，未覆盖你的最新内容", "Draft changed; your latest edits were kept"));
              enhanceSetPhase("idle");
              return;
            }
            var built = plan ? enhanceMentionBuild(plan, res.text) : null;
            if (plan && !built) {   // v499：引用占位符未完整保留——不写回
              enhanceWarn(L("引用未被完整保留，本次结果未应用", "References were not preserved; the result was not applied"));
              enhanceSetPhase("idle");
              return;
            }
            if (built && typeof apiNow.setEditorStateJson !== "function") {   // 在途期间桥被换成不支持序列化的
              enhanceWarn(L("输入框暂不可读，本次结果未应用", "Input box not readable; the result was not applied"));
              enhanceSetPhase("idle");
              return;
            }
            try {
              if (built) apiNow.setEditorStateJson(built.json); else apiNow.setText(res.text);   // v499：含引用草稿经结构化通道写回，引用节点逐字节保留
            } catch (e) {
              enhanceWarn(L("写回输入框失败", "Failed to write back"));
              enhanceSetPhase("idle");
              return;
            }
              /* Lexical editor.update 异步提交；下一任务读取已提交状态，不能同步判失败。 */
              enhanceTimer = setTimeout(function () {
                enhanceTimer = 0;
                if (inactive() || state.enhanceEnabled === false || (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance"))) return;
                if (enhanceCurSid() !== enhanceSid || !enhanceScopeKey || enhanceCurrentScope() !== enhanceScopeKey) {
                  enhanceOriginal = ""; enhanceSid = "";
                  enhanceSetPhase("idle");
                  return;
                }
                var committed = "";
                try { committed = String(apiNow.getText() || ""); } catch (e) { }
                /* 换行归一后再比对：模型回包可能含 CRLF，宿主 E2E 桥读回时规范化为 LF，
                 * 逐字比对会恒不等→误报「写回失败或草稿已变化」（文本实际已替换）。v499：含引用草稿的期望值
                 * 是「回包文本的占位符换回各自 markdown」。 */
                if (enhanceInputApi() !== apiNow || committed.replace(/\r\n/g, "\n") !== (built ? built.markdown : res.text).replace(/\r\n/g, "\n")) {
                  enhanceWarn(L("写回输入框失败或草稿已变化", "Write failed or draft changed"));
                  enhanceSetPhase("idle");
                  return;
                }
                /* v350.1 撤销相位已删除：应用成功即记录历史并回初始态（不再展示 20s 撤销窗）。
                 * v521：聊天记录恒带 context 字段（上下文关闭/无视图 = disabled 草稿档；
                 * 主进程按 source==="chat" 接受并校验，不符自动省略）。 */
                enhanceSetPhase("idle");
                if (typeof enhanceHistoryAdd === "function") enhanceHistoryAdd({ requestId: myId, source: "chat", providerName: useCustom ? (ep.providerId || "custom") : providerId, modelId: useCustom ? ep.model : modelId, originalText: enhanceOriginal, enhancedText: built ? built.markdown : res.text, usage: res.usage || null, createdAt: new Date().toISOString(), durationMs: Date.now() - (enhanceStartedAt || Date.now()), context: { mode: "draft", state: "disabled", requestedTurns: 0, actualTurns: 0, messageCount: 0, contextChars: 0, truncated: false } });
              }, 0);
          } else {
            /* kind 转可读文案；主进程不回传上游错误正文（仅 status/ kind），error 字段只承载
             * 插件自身的原因短语。kind 优先走 kindMap（i18n 层），error 兜底承载插件/主进程
             * 短语——issue #429 起 plan_auth/balance 不带 error 短语，靠 kindMap 本地化；
             * 旧渲染端读新 kind 落 error 原文或 kind 串，热重载后即本地化。v473（issue #481）：
             * team_auth 走环节文案（团队凭据换发失败 + 第几步），不再并进「套餐不支持」。 */
            if (res && res.kind === "cancelled") { enhanceSetPhase("idle"); return; }   // 取消回包静默收口（正常路径已被身份门丢弃，此处兜 restore 摘除路径）
            var kindMap = {
              server: L("模型服务返回错误", "Model server error"),
              http: L("模型服务返回错误", "Model server error"),
              bad_request: L("请求被模型服务拒绝", "Rejected by model service"),
              path: L("服务端点不存在", "Endpoint not found"),
              rate: L("请求过于频繁，稍后再试", "Rate limited; try later"),
              balance: L("套餐额度或资源包不足，无法增强", "Insufficient plan quota or resource pack"),
              plan_auth: L("当前套餐暂不支持增强（无可用的对话凭据）", "This plan has no usable credential; enhancement unavailable"),
              auth: L("凭据无效或已过期", "Credential invalid or expired"),
              timeout: L("增强请求超时", "Enhance timed out"),
              network: L("网络请求失败", "Network request failed"),
              parse: L("响应解析失败", "Bad response"),
              empty: L("模型返回为空", "Empty completion"),
              unsupported: L("该供应商协议不受支持", "Unsupported provider protocol"),
              provider: L("供应商配置不可用", "Provider config unavailable"),
              unavailable: L("主进程模块未就绪，请完全重启 ZCode", "Main-process module not ready; fully restart ZCode"),
              disabled: L("增强功能已关闭", "Prompt enhance is off"),
              invalid_input: L("草稿长度超出范围", "Draft length out of range"),
              invalid_model: L("当前模型不可用", "Current model unavailable"),
            };
            /* 主进程个别 error 短语与 kind 归并后的 kindMap 语义不同（第一轮 review）：providerId
             * 形状校验失败的 kind invalid_input 会误显「草稿长度超出范围」——按短语先行特判 */
            var errPhrase = res && res.error ? String(res.error) : "";
            var reason = (errPhrase === "invalid provider" ? L("供应商身份无效，请重试", "Invalid provider identity") : "")
              || (res && res.kind === "team_auth" ? enhanceTeamAuthText(res) : "")   // v473：环节码不在本地表内时回空，由下方 error 短语兜底
              || (res && res.kind === "plan_auth" ? enhancePlanAuthText(res) : "")   // v828（issue 998）：环节码不在本地表内时回空，回落 kindMap 的「套餐不支持」
              || (res && res.kind && kindMap[res.kind]) || errPhrase || (res && res.kind) || "enhance failed";
            enhanceWarn(L("增强失败：", "Enhance failed: ") + reason);
            enhanceSetPhase("idle");
          }
        });
      });
      enhanceInFlightId = myId;

    }
    /* v417：增强历史两处「设置」入口（悬停面板 footer / 全量面板 header）的实例侧执行体——
     * panel/gear/activateSettingsSec 是本闭包私有，01 分片的文档级壳层不可直接引用（曾
     * ReferenceError 被事件分发吞掉静默失效）。挂到入口按钮 __zuOpenEnhSettings 供壳层分发
     * （chip.__zuOpenSub 先例），增强按钮右键菜单同路径复用本函数。 */
    function openEnhSettings() {
      if (inactive() || (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance"))) return;
      hideEnhanceTip();
      closeEnhanceHistoryFull();
      if (typeof openSettings === "function") {
        openSettings({ section: "enhance-provider", focusOrigin: document.activeElement });
        return;
      }
      if (!panel.classList.contains("open")) gear.click();
      activateSettingsSec("enhance-provider");
      var nav = panel.querySelector('.zu-navitem[data-sec="enhance-provider"]');
      if (nav) nav.focus();
    }
    function enhancePromptBtn() {
      if (inactive() || state.enhanceEnabled === false || (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance"))) { restoreEnhanceBtn(true); return; }
      enhanceBridgeLive(composer);   // v480：对账点顺手记下绑定输入框就绪的桥（被宿主清理误摘后凭它找回，见 enhanceInputResolve）
      var btn = null;
      try { btn = (cardCache && cardCache.isConnected) ? cardCache.querySelector(ENHANCE_ANCHOR_SEL) : null; } catch (e) { }
      if (!btn || !btn.parentElement) {   // 模型 chip 缺位（罕见分支）：回退用量圆环
        try { btn = (ctxBtnCache && ctxBtnCache.isConnected) ? ctxBtnCache : (cardCache ? cardCache.querySelector(ZU_CTX_TRIGGER) : null); } catch (e) { }
      }
      if (!btn || !btn.parentElement) { restoreEnhanceBtn(); return; }
      var wrap = btn.parentElement;
      var b = enhanceBtnCache;
      if (!b || !b.isConnected || b.parentElement !== wrap) {
        if (b && b.isConnected) b.remove();
        b = null;
        for (var i = 0; i < wrap.children.length; i++) {   // 复用热更/重建遗留同类节点，避免双按钮
          if (wrap.children[i].classList && wrap.children[i].classList.contains("zu-enhance")) { b = wrap.children[i]; break; }
        }
        if (!b) {
          b = document.createElement("button");
          b.type = "button";
          b.className = "zu-enhance";
          b.addEventListener("click", onEnhanceClick);
          b.addEventListener("contextmenu", function (e) {
            e.preventDefault(); e.stopPropagation();
            openEnhSettings();
          });
          /* v344 悬停 tooltip（rstTip 同款）：Esc 键盘可达契约 + focus/blur 对齐 */
          b.addEventListener("mouseenter", function () { var bT = this; zuChipHoverArm(bT, function () { showEnhanceTip(bT); }); });   // v440：悬停门槛（路过不弹）
          /* v762：enhanceTip 是文档级单例——只对自己入口的面板排收起，别的实例的按钮移出不得关本面板 */
          b.addEventListener("mouseleave", function () { zuChipHoverDisarm(b); if (enhanceTipFor === b) scheduleEnhHide(); });   // 延迟收起：给移入历史面板留时间
          b.addEventListener("focus", function () { showEnhanceTip(this); });
          /* v468（issue #476）：失焦收面板只服务键盘路径。点过按钮后焦点留在按钮上，再去点面板里的「设置」等
           * 按钮——mousedown 把焦点移走，blur 抢在 click 之前把面板收走，click 落到下方页面（issue #474 速度 chip 齿轮同款）。
           * 指针还停在面板上时失焦不收（移开由面板 mouseleave 延迟收起接管）。
           * v762：守卫从单一 :hover 升级为 relatedTarget / 指针 / 按压三归属（ehKeepOnBlur），并加入口归属判定
           * ——别的实例的按钮失焦不得关本实例入口的面板。 */
          b.addEventListener("blur", function (e) {
            if (enhanceTipFor !== b) return;
            if (state.devKeepTip) return;   // v762：常驻模式只豁免被动关闭——失焦同属被动（git chip 11:2801 同款），X/Escape/外点仍有效
            if (ehKeepOnBlur(e)) return;
            hideEnhanceTip();
          });
          b.addEventListener("keydown", function (e) {
            if (e.key !== "Escape" || enhanceTipFor !== b) return;
            if (e.isComposing || e.keyCode === 229) return;   // IME 组合中不吞（与全局契约一致）
            ehClose("escape");
          });
        }
        enhanceBtnCache = b;
      }
      /* v417：钩子每次对账都刷新（复用的旧节点可能带旧代闭包，壳层分发前以 inactive() 自卫） */
      b.__zuOpenEnhSettings = openEnhSettings;
      /* 位置兜回：紧贴锚点左侧；回退锚（用量圆环）场景额度 chip（.zu-quota）恒贴圆环，
       * 按钮落在 chip 更左侧（跳过连续 quota 段找插入点），两节点同锚互不挤位振荡。
       * 真实 DOM 的 children 是 HTMLCollection（无 indexOf），只能 length+下标遍历。 */
      var ref = btn;
      for (var ri = wrap.children.length - 1; ri >= 0; ri--) {
        if (wrap.children[ri] !== btn) continue;
        for (var rj = ri - 1; rj >= 0; rj--) {
          var pc = wrap.children[rj];
          if (pc.classList && pc.classList.contains("zu-quota")) ref = pc;
          else break;
        }
        break;
      }
      if (b.nextElementSibling !== ref) wrap.insertBefore(b, ref);
      if (enhanceTipFor && !enhanceTipFor.isConnected) hideEnhanceTip();   // 按钮被宿主重建 detach 的兜底收起（v135 徽标同款）
      /* v521：警示 > 中性提示 > 相位；签名含文案（策略视图变化只改文案不改相位，也要同步） */
      var phase = enhanceWarnText ? "warn" : enhanceNoteText ? "note" : enhancePhase;
      var label = phase === "warn" ? enhanceWarnText
        : phase === "note" ? enhanceNoteText
        : phase === "enhancing" ? enhanceCtxStepLabel()
        : enhanceIdleLabel();
      var phaseSig = phase + "\u0001" + label;
      if (b.__zuPhase !== phaseSig) {   // 签名幂等：相位与文案都没变不重写，busy 旋转/悬停不被打断
        b.__zuPhase = phaseSig;
        b.innerHTML = phase === "enhancing" ? ENH_SVG_BUSY : (phase === "warn" ? ENH_SVG_WARN : ENH_SVG_STAR);
        b.classList.toggle("zu-ewarn", phase === "warn");
        b.classList.toggle("zu-enote", phase === "note");
        b.setAttribute("aria-label", label);
        b.setAttribute("aria-busy", phase === "enhancing" ? "true" : "false");
        b.__zuEnhTip = label;   // tooltip 文案包（showEnhanceTip 读，实例闭包算好双语/相位）
        if (enhanceTipFor === b) ehRefresh();   // v762：悬停中相位变化只刷新内容，不再经 showEnhanceTip 重开面板
      }
    }
    function restoreEnhanceBtn(alsoCancel) {
      /* 关闭功能或销毁实例时取消在途请求并丢弃迟到回包。暂时没有锚点时只摘 DOM，
       * 仍由 finish 的会话与草稿校验决定是否回填。 */
      if (alsoCancel && enhanceInFlightId && !enhanceSettled) {
        pluginRequest("prompt-enhance-cancel", { requestId: enhanceInFlightId });
      }
      if (alsoCancel) { forgetPluginRequest(enhanceInFlightId); enhanceSettled = true; }
      if (alsoCancel) {
        if (enhanceTimer) { clearTimeout(enhanceTimer); enhanceTimer = 0; }
        if (enhanceWaitTimer) { clearTimeout(enhanceWaitTimer); enhanceWaitTimer = 0; }
        if (enhanceWarnTimer) { clearTimeout(enhanceWarnTimer); enhanceWarnTimer = 0; }
        if (enhanceNoteTimer) { clearTimeout(enhanceNoteTimer); enhanceNoteTimer = 0; }
        enhanceCtxGen++;   // v521：失效采集/目标查询在途回调
        enhanceCtx = null; enhanceStep = ""; enhanceNoteText = "";
        enhancePhase = "idle"; enhanceWarnText = "";
        enhanceOriginal = ""; enhanceSid = ""; enhanceScopeKey = ""; enhanceOriginalState = ""; enhanceSettled = true; enhanceInFlightId = "";
      }
      /* 临时摘除保留 original/sid：迟到成功回包经身份门+守卫回填后，历史采集与会话守卫仍完整。 */
      if (enhanceTipFor === enhanceBtnCache) hideEnhanceTip();   // 在显 tooltip 随按钮一起收（v135 徽标同款）
      if (enhanceBtnCache && enhanceBtnCache.isConnected) enhanceBtnCache.remove();
      enhanceBtnCache = null;
    }

    /* ---------- v124 Git 状态 chip：始终挂在工具行左侧操作区 ----------
     * 样式移植 cc-pretty-statusline 的 git 段：⎇ 分支 ↑N ↓N (+插入行 -删除行 ?未跟踪文件)。
     * 数据：模块级 gitViewFor(scope.workspacePath)（主进程旁路查询推送）；本 pane 的 scope 为远端
     * （identity 非空）/ 未知 / 非仓库 / 无 git 时不挂载。稳定性同 v92：自有节点插在 React children
     * 之间（React 既不复用也不清理外来节点），位置由 render/heavy 双 reapply 兜回；内容签名幂等。 */
    function gitMount() {
      if (!cardCache) return null;
      function live(el) {
        /* v308：幽灵判定改走 ghostOf（120ms TTL WeakMap 缓存）——裸 inGhostSubtree 逐祖先
         * getComputedStyle 强制样式重算，而 enhanceGitChip 在每次 render/heavy 都跑 gitMount，
         * 任务切换的 React 重挂风暴里样式树最脏，实测每次切换聚集 ~48ms 主线程阻塞
         * （CDP CPU 采样归因：inGhostSubtree 436ms/9.4s 几乎全部经 gitMount；ghostOf 缓存路径仅 2ms）。
         * 缓存语义与 track 每帧的 ghostOf(composer) 同款（v115 契约），设置页幽灵壳收敛延迟 ≤120ms。 */
        if (!el.isConnected || !el.parentElement || ghostOf(el)) return false;
        var r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }
      var leading = cardCache.querySelectorAll('[data-composer-leading-content]');
      for (var i = 0; i < leading.length; i++) {
        var wrap = leading[i];
        if (!live(wrap)) continue;
        var buttons = wrap.querySelectorAll('[data-testid="v4-composer-cua-entry"]');
        for (var j = 0; j < buttons.length; j++) {
          if (live(buttons[j]) && buttons[j].parentElement === wrap) return { wrap: wrap, btn: buttons[j], after: buttons[j] };
        }
        var modes = wrap.querySelectorAll('[data-testid="chat-mode-select-trigger"]');
        for (var m = 0; m < modes.length; m++) {
          if (live(modes[m])) return { wrap: wrap, btn: modes[m], after: null };
        }
        return { wrap: wrap, btn: wrap, after: null };
      }
      var selectors = ['[data-testid="v4-composer-cua-entry"]', '[data-testid="chat-mode-select-trigger"]'];
      for (var k = 0; k < selectors.length; k++) {
        var candidates = cardCache.querySelectorAll(selectors[k]);
        for (var n = 0; n < candidates.length; n++) {
          var btn = candidates[n];
          if (!live(btn)) continue;
          var anchor = btn;
          while (anchor.parentElement && anchor.parentElement !== cardCache &&
                 !(anchor.parentElement.classList && anchor.parentElement.classList.contains("group/toolbar"))) anchor = anchor.parentElement;
          var parent = anchor.parentElement;
          if (parent && parent !== cardCache && parent.classList && parent.classList.contains("group/toolbar"))
            return { wrap: parent, btn: btn, after: anchor };
        }
      }
      return null;
    }
    var ZU_GIT_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<line x1="6" x2="6" y1="3" y2="15"></line><circle cx="18" cy="6" r="3"></circle><circle cx="6" cy="18" r="3"></circle><path d="M18 9a9 9 0 0 1-9 9"></path></svg>';
    /* v96 multi：多仓库聚合态图标 = lucide folder-git 官方 path 数据（描边宽对齐 ZU_GIT_ICON 的 1.5） */
    var ZU_GIT_MULTI_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<circle cx="12" cy="13" r="2"></circle>' +
      '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"></path>' +
      '<path d="M14 13h3"></path><path d="M7 13h3"></path></svg>';
    function gitChipView() {   // null = 本 pane 当前不该显示 chip
      if (!state.show.git) return null;
      var scope = readPaneScope(wantedEl, pickedSid, pid);
      if (!scope || scope.identity || !scope.workspacePath) return null;
      var wt = worktreeFor(scope.sid);   // worktree-branch.md（git 历史）：受管 worktree 会话按 cwd 查询/显示（workspacePath 是项目主目录）
      var gp = wt ? wt.cwd : scope.workspacePath;
      var v = gitViewFor(gp);
      return v ? { path: gp, st: v.st, stale: v.stale, wt: wt } : null;
    }
    /* v409：游离检出分支令牌单源（chip L0 与响应式 L2 共用，防两处手抄漂移；aria 用更细文案不走此函数） */
    function gitBranchToken(st, view) {
      return st.detached ? (view.wt ? "worktree" : "HEAD") : st.noCommits ? L("初始", "init") : String(st.branch || "HEAD");
    }
    function gitChipHtml(view) {   // view={path, st, stale}：stale 是工作区级过期标志（勿与闭包 stale() 函数混淆）
      var st = view.st, stale = view.stale;
      if (st.kind === "multi") {   // v96 multi：仓库数 + ·分隔语义段（已知/上次前缀、!冲突、失败、过期）；文件条目汇总在 tooltip 不上 chip
        var agg = gitMultiAgg(st), parts = ['<span class="zu-git-name">' + agg.total + L("仓", " repos") + "</span>"];
        var prefix = agg.failed > 0 ? L("已知", "") : (agg.staleAny || stale) ? L("上次", "last ") : "";
        if (agg.changed > 0) parts.push('<span class="zu-git-dirty">' + prefix + agg.changed + L("改", " changed") + "</span>");   // 有改动仓库数；任一确认冲突时整段红（.zu-conflict）
        if (agg.conflict > 0) parts.push('<span class="zu-git-conflict">!' + agg.conflict + L("冲突", " conflicted") + "</span>");   // 确认冲突的仓库数
        if (agg.failed > 0) parts.push('<span class="zu-git-warn">' + agg.failed + L("失败", " failed") + "</span>");
        if (stale) parts.push('<span class="zu-git-warn">' + L("过期", "stale") + "</span>");   // 过期用文字提示，不降透明度
        return ZU_GIT_MULTI_ICON + parts.join('<span class="zu-git-sep">·</span>');
      }
      var name = gitBranchToken(st, view);   // v409：worktree 游离检出显 worktree（v410 改小写；worktree-branch.md（git 历史））
      var shown = name.length > 18 ? name.slice(0, 16) + "…" : name;   // 全名进 tooltip
      var h = ZU_GIT_ICON + '<span class="zu-git-name">' + gitEsc(shown) + "</span>";
      var ab = (st.ahead > 0 ? "↑" + gitNum(st.ahead) : "") + (st.behind > 0 ? (st.ahead > 0 ? " " : "") + "↓" + gitNum(st.behind) : "");
      if (ab) h += '<span class="zu-git-ab">' + ab + "</span>";
      var nums = [];
      if (st.ins > 0) nums.push('<span class="zu-git-ins">+' + gitNum(st.ins) + "</span>");
      if (st.del > 0) nums.push('<span class="zu-git-del">-' + gitNum(st.del) + "</span>");
      var d = nums.join(" ") + (nums.length && st.untracked > 0 ? '<span class="zu-git-sep">·</span>' : "") + (st.untracked > 0 ? '<span class="zu-git-unt">?' + gitNum(st.untracked) + "</span>" : "");
      if (d) h += '<span class="zu-git-d">(' + d + ")</span>";   // 无任何改动时整段不出现
      if ((st.conflicts | 0) > 0) h += ' <span class="zu-git-conflict">!' + gitNum(st.conflicts) + L("冲突", " conflicted") + "</span>";
      if (st.op) h += ' <span class="zu-git-op">' + gitEsc(gitOpLabel(st.op)) + "</span>";
      if (stale) h += ' <span class="zu-git-warn">' + L("过期", "stale") + "</span>";
      return h;
    }
    function gitChipAria(st, stale, wt) {
      if (st.kind === "multi") {
        var a = gitMultiAgg(st);
        var ms = L("Git " + a.total + " 个仓库", "Git " + a.total + " repos");
        if (a.changed > 0 || a.failed > 0) ms += L("，" + (a.failed > 0 ? "已知 " : "") + a.changed + " 个有改动", ", " + a.changed + " with changes");
        if (a.conflict > 0) ms += L("，" + a.conflict + " 个仓库冲突", ", " + a.conflict + " repos conflicted");
        if (a.op > 0) ms += L("，" + a.op + " 个操作中", ", " + a.op + " mid-operation");
        if (a.failed > 0) ms += L("，" + a.failed + " 个查询失败", ", " + a.failed + " failed");
        if (stale) ms += L("，数据已过期", ", data stale");
        return ms;
      }
      var s = L("Git 分支 ", "Git branch ") + (st.detached ? (wt ? L("worktree（游离检出）", "worktree (detached)") : "HEAD") : st.noCommits ? L("初始（尚无首次提交）", "init (no initial commit yet)") : st.branch);
      if (st.ahead > 0) s += L("，领先 ", ", ahead ") + st.ahead;
      if (st.behind > 0) s += L("，落后 ", ", behind ") + st.behind;
      if (st.ins > 0 || st.del > 0) s += L("，改动 +", ", changes +") + (st.ins | 0) + " -" + (st.del | 0);
      if (st.untracked > 0) s += L("，未跟踪 ", ", untracked ") + st.untracked;
      if ((st.conflicts | 0) > 0) s += L("，! " + st.conflicts + " 个冲突文件", ", ! " + st.conflicts + " conflicted files");
      if (st.op) s += L("，进行中操作：", ", git operation: ") + gitOpLabel(st.op);
      if (stale) s += L("，数据已过期", ", data stale");
      return s;
    }
    /* ---------- v383 Git chip 工具栏四级响应式----------
     * 候选/测量/选级只读数据与几何，不重查 Git、不动 Tooltip；L0/L1 复用 gitChipHtml 同串
     * （L1 靠既有 zu-compact CSS 收起分支名与 ↑↓）。绝不拼接 ins/del 之类假汇总数字；
     * 风险（冲突/操作中/过期）在摘要以下以短标与状态点保留，aria 恒全量。 */
    function gitDotCls(st, stale) {
      if ((st.conflicts | 0) > 0) return "zu-git-dot-r";
      if (stale) return "zu-git-dot-n";   // 未知优先于变更：过期数据不能冒充最新状态
      /* 操作中（rebase/merge 等）与有变更同为黄：L3/L3I 丢弃操作词后点色是唯一视觉语义，
       * 绿点会伪造干净态（v383 review M1） */
      if (st.op || (st.ins | 0) > 0 || (st.del | 0) > 0 || (st.untracked | 0) > 0) return "zu-git-dot-y";
      return "zu-git-dot-g";
    }
    function gitCandidates(view) {
      var st = view.st, stale = view.stale;
      var full = gitChipHtml(view);
      if (st.kind === "multi") {   // v96 multi 独立摘要：仓库数+确认冲突+失败仓+过期保留，「M改」折叠进 ⋯
        var agg = gitMultiAgg(st);
        var mdot = (agg.conflict > 0 || agg.failed > 0) ? "zu-git-dot-r" : (agg.staleAny || stale) ? "zu-git-dot-n" : (agg.op > 0 || agg.changed > 0) ? "zu-git-dot-y" : "zu-git-dot-g";
        var mdotEl = '<span class="zu-git-dot ' + mdot + '"></span>';
        var mrisk = "";
        if (agg.conflict > 0) mrisk += '<span class="zu-git-conflict">!' + agg.conflict + "</span>";   // 仓库个数不缩写（与 L0/aria 同口径）
        if (agg.failed > 0) mrisk += '<span class="zu-git-warn">' + agg.failed + L("失败", " failed") + "</span>";   // 失败仓保留文字（裸数字无语义），摘要不得显得全部查询成功
        if (stale) mrisk += '<span class="zu-git-warn">' + L("过期", "stale") + "</span>";
        var l2m = ZU_GIT_MULTI_ICON + '<span class="zu-git-name">' + agg.total + L("仓", " repos") + "</span>" + mrisk +
          (agg.changed > 0 ? '<span class="zu-git-more">⋯</span>' : "");
        return { L0: full, L1: full, L2: l2m, L3: ZU_GIT_MULTI_ICON + mdotEl + mrisk, L3I: ZU_GIT_MULTI_ICON + mdotEl };
      }
      var name = gitBranchToken(st, view);   // v409：单源令牌，与 gitChipHtml 恒一致
      var shown = name.length > 18 ? name.slice(0, 16) + "…" : name;   // 截断与转义同 L0，全名进 Tooltip
      var nums = [];
      if (st.ins > 0) nums.push('<span class="zu-git-ins">+' + gitNum(st.ins) + "</span>");
      if (st.del > 0) nums.push('<span class="zu-git-del">-' + gitNum(st.del) + "</span>");
      var work = "";
      if (nums.length) work = nums.join(" ");
      else if (st.untracked > 0) work = '<span class="zu-git-unt">?' + gitNum(st.untracked) + "</span>";
      else work = '<span class="zu-git-name">' + gitEsc(shown) + "</span>";   // 无任何改动时显示分支名（分支名收纳不触发 ⋯，见 hidden 注释）
      /* 段序对齐 spec 示例（⎇ !2 +764 -164 变基中 过期 ⋯）：冲突 → 工作段 → 操作 → 过期 → ⋯ */
      var hidden = (nums.length && st.untracked > 0) || (st.ahead > 0 || st.behind > 0);   // ⋯=有工作区/同步信息被折叠（?N 被行数段并入、↑↓ 收起）；分支名收纳是 L2 预期行为不触发（任务书 `⎇ ?4` 示例）
      var l2 = ZU_GIT_ICON +
        (((st.conflicts | 0) > 0) ? '<span class="zu-git-conflict">!' + gitNum(st.conflicts) + "</span>" : "") +
        work +
        (st.op ? '<span class="zu-git-op">' + gitEsc(gitOpLabel(st.op)) + "</span>" : "") +   // rebase/merge 中是风险态，摘要保留
        (stale ? '<span class="zu-git-warn">' + L("过期", "stale") + "</span>" : "") +
        (hidden ? '<span class="zu-git-more">⋯</span>' : "");
      var dotEl = '<span class="zu-git-dot ' + gitDotCls(st, stale) + '"></span>';
      var l3r = (((st.conflicts | 0) > 0) ? '<span class="zu-git-conflict">!' + gitNum(st.conflicts) + "</span>" : "") +
        (stale ? '<span class="zu-git-warn">' + L("过期", "stale") + "</span>" : "");
      var l3s = ZU_GIT_ICON + dotEl + l3r;   // L3 不再带操作词（点色与 Tooltip 承载）
      return { L0: full, L1: full, L2: l2, L3: l3s, L3I: ZU_GIT_ICON + dotEl };
    }
    var GIT_ORDER = ["L0", "L1", "L2", "L3", "L3I"];
    var GIT_HYST = 20;   // 展开迟滞（与 QUOTA_HYST 同带）；收缩即时
    if (typeof window !== "undefined") {
      var gitSeamInst = {};   // 实例级令牌：缝按实例创建覆盖赋值，dispose 据此只删本实例（最后创建者）的缝
      window.__zusageGitFns = {
        gitCandidates: gitCandidates, gitDotCls: gitDotCls, gitMeasureAvail: function (mount, chip) { return gitMeasureAvail(mount, chip); },
        pickQuotaDisplayLevel: pickQuotaDisplayLevel,
        GIT_ORDER: GIT_ORDER, GIT_HYST: GIT_HYST,
        __zuInst: gitSeamInst,
        all: function () {
          return {
            gitCandidates: gitCandidates, gitDotCls: gitDotCls, gitMeasureAvail: gitMeasureAvail,
            pickQuotaDisplayLevel: pickQuotaDisplayLevel, GIT_ORDER: GIT_ORDER, GIT_HYST: GIT_HYST
          };
        }
      };
    }
    /* 候选自然宽：克隆 chip 离屏实测（沿用旧探测模式），按 等级|html|语言|字号 缓存——
     * 数据/语言/字号不变时不重复克隆（render+heavy 双对账点高频）；缓存超界整体重置防长会话无界增长。 */
    function gitMeasureWidth(html, levelKey, multi, chip) {
      var fs = "";
      try { fs = (chip && chip.isConnected && typeof getComputedStyle === "function") ? (getComputedStyle(chip).fontSize || "") : ""; } catch (e) { }
      var key = levelKey + "|" + html + "|" + state.lang + "|" + fs;
      if (gitWidthCache && Object.prototype.hasOwnProperty.call(gitWidthCache, key)) return gitWidthCache[key];
      if (gitWidthCache === null) gitWidthCache = {};
      var n = 0;
      for (var k in gitWidthCache) { n++; if (n > 64) { gitWidthCache = {}; break; } }
      var probe = null;
      try {
        probe = chip.cloneNode(true);
        probe.className = "zu-git" + (multi ? " zu-git-multi" : "") +
          (levelKey === "L1" ? " zu-compact" : "") + (levelKey === "L2" ? " zu-l2" : "") +
          (levelKey === "L3" ? " zu-l3" : "") + (levelKey === "L3I" ? " zu-l3i" : "");
        probe.setAttribute("aria-hidden", "true");
        probe.inert = true;
        probe.style.position = "fixed";
        probe.style.visibility = "hidden";
        probe.style.pointerEvents = "none";
        probe.style.width = "max-content";
        probe.style.maxWidth = "none";
        probe.innerHTML = html;
        document.body.appendChild(probe);
        var w = probe.getBoundingClientRect().width || 0;
        if (w > 0) gitWidthCache[key] = w;   // 0=探针瞬态失败（clone 异常/脱离布局）：不缓存，下一拍重试
        return w;
      } catch (e) { return 0; }
      finally { if (probe) probe.remove(); }
    }
    /* Git chip 可用宽度；null=无法可靠测量（VM stub/未标定结构/内容自撑行）→ fail-safe 保持 L0/L1。
     * 标定结构（真实 CDP 取证 2026-11-17）：leadA 是 flex-1 min-w-0（宽度=row−trailing−gap，窗口驱动），
     * leadC 是 shrink-0；avail = min(leadA.w, row.w−trail.w−gap) − (leadC.w − chipW_in_leadC)。
     * chip 变级/摘除时 chipW 自消，avail 与 chip 当前形态无关（反自指，无额度 chip v382 首版黑洞）。
     * 未标定结构（无 leading-actions/content 对、内容自撑行、rect 异常）一律返回 null，
     * 上层 fail-safe 走 gitChipCompactLegacy 旧两态（宿主 compact 强制 + 32px 迟滞），绝不猜测收窄。 */
    function gitMeasureAvail(mount, chip) {
      if (!cardCache || !mount) return null;
      var row = toolbarRowOf(cardCache);
      if (!row || !(row.clientWidth > 0) || typeof row.getBoundingClientRect !== "function") return null;
      var hasAttr = function (el, a) { return !!(el && el.hasAttribute && el.hasAttribute(a)); };
      var content = hasAttr(mount.wrap, "data-composer-leading-content") ? mount.wrap : row.querySelector("[data-composer-leading-content]");
      var available = content && content.parentElement && hasAttr(content.parentElement, "data-composer-leading-actions") ? content.parentElement : row.querySelector("[data-composer-leading-actions]");
      var trailing = row.querySelector("[data-composer-trailing-actions]");
      var gap = 0;
      try { gap = parseFloat(getComputedStyle(row).columnGap) || 0; } catch (e) { }
      var chipW = 0, chipLive = !!(chip && chip.isConnected);
      if (chipLive) { try { chipW = chip.getBoundingClientRect().width || 0; } catch (e) { chipW = 0; } }
      if (hasAttr(content, "data-composer-leading-content") && hasAttr(available, "data-composer-leading-actions")) {
        var aR = null, cR = null, rR = null, tR = null;
        try {
          aR = available.getBoundingClientRect();
          cR = content.getBoundingClientRect();
          rR = row.getBoundingClientRect();
          if (trailing && hasAttr(trailing, "data-composer-trailing-actions")) tR = trailing.getBoundingClientRect();
        } catch (e) { return null; }
        if (!aR || !isFinite(aR.width) || !(aR.width > 1)) return null;   // 内容自撑行（inline 单行输入等）：未标定 fail-safe
        if (!cR || !isFinite(cR.width) || !rR || !isFinite(rR.width)) return null;
        var room = aR.width;
        if (tR && isFinite(tR.width)) room = Math.min(room, rR.width - (tR.width + gap));
        var used = cR.width - ((chipLive && chip.parentElement === content) ? chipW : 0);
        var avail = room - used;
        /* 几何签名：同几何零重复计算（rect 读取仍在——签名输入即读数，此处省的是算术）；hasChip 入签防摘除态读数污染 */
        var sig = Math.round(room) + "|" + Math.round(used) + "|" + (chipLive ? 1 : 0);
        if (sig === gitAvailSig) return gitAvailVal;
        gitAvailSig = sig;
        gitAvailVal = isFinite(avail) ? avail : 0;
        return gitAvailVal;
      }
      /* 未标定结构（无 leading-actions+content 对）一律返回 null：行内子元素可伸缩，
       * 「行宽 − 子元素求和」会得到 ≈0 的伪读数（pill 夹具实测），多级收缩会误判 hidden；
       * 上层 fail-safe 走 gitChipCompactLegacy 旧两态，绝不猜测收窄或隐藏。 */
      return null;
    }
    function onGitEnter() { showGitTip(this); }
    /* v420：点击优先唤起宿主原生 Git 胶囊弹层。胶囊只在同 pane
     * 的 composer 里找：wantedEl 可能是编辑器等 pane 内节点（真实宿主实测 wantedEl.querySelector
     * 查不到 composer 状态区），沿 readPaneScope 同款上溯到 data-session-id 的 pane 根、校验 sid
     * 后再查——干净仓库宿主不渲染胶囊、旧宿主无该结构、胶囊不可见时一律回退原有立即刷新链；
     * 命中则派发 pointer 全序列合成点击交宿主 Radix 开面板（与原生胶囊点击行为一致：只开面板
     * 不刷新），坐标取胶囊中心，全程 try 包裹不外抛。 */
    function findNativeGitCapsule() {
      try {
        var root = wantedEl, guard = 0;
        while (root && !(root.hasAttribute && root.hasAttribute("data-session-id")) && guard++ < 24) root = root.parentElement;
        if (!root || !root.isConnected || !root.querySelector) return null;
        if (root.getAttribute("data-session-id") !== pickedSid) return null;   // 不跨 pane 借胶囊
        var el = root.querySelector('[data-status-capsule="git"]');
        if (!el || !el.getClientRects || !el.getClientRects().length) return null;
        return el;
      } catch (e) { return null; }
    }
    function openNativeGitCapsule(el) {
      try {
        hideGitTip();
        var r = el.getBoundingClientRect();
        var o = { bubbles: true, cancelable: true, view: window, button: 0,
          clientX: Math.round((r.left || 0) + (r.width || 0) / 2), clientY: Math.round((r.top || 0) + (r.height || 0) / 2) };
        var PE = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
        el.dispatchEvent(new PE("pointerdown", o));
        el.dispatchEvent(new MouseEvent("mousedown", o));
        el.dispatchEvent(new PE("pointerup", o));
        el.dispatchEvent(new MouseEvent("mouseup", o));
        el.dispatchEvent(new MouseEvent("click", o));
        scheduleCapsuleReanchor();   // v422：等 Radix 挂载后把弹层迁到 chip 正上方
      } catch (e) { }
    }
    /* v422 弹层定位迁移：Radix 把弹层锚在原生胶囊、位置写
     * wrapper 内联 transform（强改会被其定位引擎覆盖回）；改用独立 translate 属性——与
     * transform 叠乘、Radix 从不写它、无拉锯——水平居中于 chip、底缘距 chip 顶 8px、视口
     * 钳边 8px。Radix 挂载是异步 React 渲染，0 起步五档重试；令牌去重防连点竞争；胶囊
     * 自身点击（非 chip 路径）不经此链，定位保持原生。 */
    var capsuleReanchorToken = 0;
    function findCapsulePopperWrapper() {
      try {
        var content = document.querySelector('[data-status-capsule-content="git"]');
        if (!content) return null;
        var wrap = content.closest ? content.closest("[data-radix-popper-content-wrapper]") : null;
        if (wrap) return wrap;
        var p = content.parentElement;
        return p && p.hasAttribute && p.hasAttribute("data-radix-popper-content-wrapper") ? p : null;
      } catch (e) { return null; }
    }
    function applyCapsuleReanchor(chip, wrap) {
      try {
        var cr = chip.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
        if (!cr || !wr || !(cr.width > 0) || !(wr.width > 0)) return;
        var left = Math.min(Math.max(8, cr.left + cr.width / 2 - wr.width / 2), Math.max(8, window.innerWidth - wr.width - 8));
        var top = Math.max(8, cr.top - 8 - wr.height);
        wrap.style.translate = Math.round(left - wr.left) + "px " + Math.round(top - wr.top) + "px";
      } catch (e) { }
    }
    function scheduleCapsuleReanchor() {
      var chip = gitChipCache;
      if (!chip || !chip.isConnected) return;
      var token = ++capsuleReanchorToken, delays = [60, 120, 240, 480, 800], i = 0;
      var step = function () {
        if (token !== capsuleReanchorToken) return;   // 连点：新一次点击接管
        var wrap = findCapsulePopperWrapper();
        if (wrap) { applyCapsuleReanchor(chip, wrap); return; }
        if (i < delays.length) setTimeout(step, delays[i++]);
      };
      step();
    }
    function onGitClick(e) {
      e.preventDefault();
      e.stopPropagation();
      if (typeof supportsFeature === "function" && !supportsFeature("gitStatus")) return;
      var capsule = findNativeGitCapsule();
      if (capsule) { openNativeGitCapsule(capsule); return; }
      if (gitRefreshRequestId) return;
      var scope = readPaneScope(wantedEl, pickedSid, pid);
      var wt = scope ? worktreeFor(scope.sid) : null;   // worktree-branch.md（git 历史）：刷新请求同样按覆写路径
      var targetPath = scope ? (wt ? wt.cwd : scope.workspacePath) : "";
      if (!targetPath) return;
      this.classList.add("zu-gbusy");
      this.setAttribute("aria-busy", "true");
      gitRefreshPath = targetPath;
      announceGitRefresh();
      var requestId = "";
      var refreshScopeStamp = JSON.stringify({ sid: pickedSid || "", identity: scope.identity, workspacePath: scope.workspacePath });
      var requested = askGitRefresh(true, function (result) {
        if (inactive() || gitRefreshRequestId !== requestId) return;
        var currentScope = readPaneScope(wantedEl, pickedSid, pid);
        var currentScopeStamp = JSON.stringify(currentScope && {
          sid: currentScope.sid, identity: currentScope.identity, workspacePath: currentScope.workspacePath,
        });
        if (currentScopeStamp !== refreshScopeStamp) { cancelGitRefresh(); return; }
        gitRefreshRequestId = "";
        gitRefreshPath = "";
        if (gitChipCache) { gitChipCache.classList.remove("zu-gbusy"); gitChipCache.setAttribute("aria-busy", "false"); }
        enhanceGitChip();
        var view = gitChipView();
        var summary = view ? gitChipAria(view.st, view.stale, view.wt) : L("当前目录没有 Git 状态", "No Git status for this directory");
        var text = result && result.ok
          ? L("Git 状态已更新：", "Git status updated: ") + summary
          : L("Git 状态查询失败：", "Git status query failed: ") + summary;
        ariaLiveState.__zuGitLive = text;
        ariaLiveState.textContent = text;
      });
      if (!requested) {
        gitRefreshRequestId = "";
        gitRefreshPath = "";
        if (gitChipCache) { gitChipCache.classList.remove("zu-gbusy"); gitChipCache.setAttribute("aria-busy", "false"); }
        var currentView = gitChipView();
        var currentStatus = currentView ? gitChipAria(currentView.st, currentView.stale, currentView.wt) : "";
        ariaLiveState.__zuGitLive = currentStatus;
        ariaLiveState.textContent = currentStatus || ariaLiveState.__zuQuotaLive || "";
        enhanceGitChip();
      } else {
        requestId = (window.__zusagePluginRequests[window.__zusagePluginRequests.length - 1] || {}).requestId || "";
        gitRefreshRequestId = requestId;
        if (!requestId) {
          gitRefreshPath = "";
          if (gitChipCache) { gitChipCache.classList.remove("zu-gbusy"); gitChipCache.setAttribute("aria-busy", "false"); }
        }
      }
    }
    function announceGitRefresh() {
      if (!ariaLiveState || !gitRefreshPath) return;
      var busyText = L("Git 状态查询中", "Checking Git status");
      if (ariaLiveState.__zuGitLive !== busyText) {
        ariaLiveState.__zuGitLive = busyText;
        ariaLiveState.textContent = busyText;
      }
    }
    function cancelGitRefresh() {
      if (!gitRefreshRequestId) return;
      gitRefreshRequestId = "";
      gitRefreshPath = "";
      if (gitChipCache) {
        gitChipCache.classList.remove("zu-gbusy");
        gitChipCache.setAttribute("aria-busy", "false");
      }
      ariaLiveState.__zuGitLive = "";
      ariaLiveState.textContent = ariaLiveState.__zuQuotaLive || "";
    }
    /* v383：旧两态探测保留为「未标定结构」回退（v146 夹具实证：无 leading-actions 的宿主行
     * 子元素可伸缩，行内求和口径会把 avail 压到 ≈0，多级收缩会把 chip 误判成 hidden）——
     * 多级响应只在已标定结构（leading-actions+leading-content 对，真实宿主 CDP 取证）启用；
     * 未标定结构维持 v124 以来的行为：宿主 compact 强制紧凑 + 32px 恢复迟滞探测，绝不隐藏。 */
    function gitChipCompactLegacy(btn, chip, html, mount) {
      if (btn.getAttribute("data-composer-compact") === "true") return true;
      if (!chip.classList.contains("zu-compact")) return false;
      var row = cardCache ? toolbarRowOf(cardCache) : null, probe = null;
      try {
        if (!row || !(row.clientWidth > 0)) return false;
        var content = mount && mount.wrap.hasAttribute("data-composer-leading-content") ? mount.wrap : row.querySelector("[data-composer-leading-content]");
        var available = content && content.parentElement && content.parentElement.hasAttribute("data-composer-leading-actions") ? content.parentElement : row.querySelector("[data-composer-leading-actions]");
        var trailing = row.querySelector("[data-composer-trailing-actions]");
        var hasLeading = content && available && content.hasAttribute("data-composer-leading-content") && available.hasAttribute("data-composer-leading-actions");
        var gap = parseFloat(getComputedStyle(row).columnGap) || 0;
        var used = 0, room = row.clientWidth;
        if (hasLeading) {
          used = content.getBoundingClientRect().width;
          room = Math.min(available.getBoundingClientRect().width, row.getBoundingClientRect().width - (trailing && trailing.hasAttribute("data-composer-trailing-actions") ? trailing.getBoundingClientRect().width + gap : 0));
        } else {
          for (var i = 0; i < row.children.length; i++) used += row.children[i].getBoundingClientRect().width;
          used += Math.max(0, row.children.length - 1) * gap;
        }
        // 宿主的测量副本保留 zu-compact；只看当前余量会把收起的分支名误当作永久空闲。
        probe = chip.cloneNode(true);
        probe.innerHTML = html;
        probe.classList.remove("zu-compact");
        probe.setAttribute("aria-hidden", "true");
        probe.inert = true;
        probe.style.position = "fixed";
        probe.style.visibility = "hidden";
        probe.style.pointerEvents = "none";
        probe.style.width = "max-content";
        probe.style.maxWidth = "none";
        document.body.appendChild(probe);
        var fullWidth = probe.getBoundingClientRect().width;
        var currentWidth = chip.getBoundingClientRect().width;
        if (!(fullWidth > 0) || !(currentWidth > 0) || !(room > 0) || !(used > 0)) return false;
        return used + Math.max(0, fullWidth - currentWidth) + 32 > room;
      } catch (e) { return false; }
      finally { if (probe) probe.remove(); }
    }
    function enhanceGitChip() {
      if (inactive()) { restoreGitChip(); return; }
      var scope = readPaneScope(wantedEl, pickedSid, pid);
      var view = gitChipView();
      if (!view) { restoreGitChip(); return; }
      var mount = null;
      try { mount = gitMount(); } catch (e) { }
      if (!mount) { restoreGitChip(); return; }
      var btn = mount.btn, wrap = mount.wrap;
      var chip = gitChipCache;
      if (!chip || !chip.isConnected) {
        if (gitTipFor === chip && !state.devKeepTip) hideGitTip();   // v424 开发者常驻：React 重建 chip 不收（弹层滞留待重悬停刷新）
        chip = null;
        for (var i = 0; i < wrap.children.length; i++) {   // 复用热更/重建遗留的同类节点，避免双 chip
          if (wrap.children[i].classList && wrap.children[i].classList.contains("zu-git")) { chip = wrap.children[i]; break; }
        }
        if (!chip) {
          chip = document.createElement("span");
          chip.className = "zu-git";
          chip.setAttribute("role", "button");
          chip.setAttribute("aria-keyshortcuts", "Enter Space");
          chip.tabIndex = 0;
          chip.addEventListener("mouseenter", function () { var gT = this; zuChipHoverArm(gT, function () { onGitEnter.call(gT); }); });   // v440：悬停门槛（路过不弹；focus 走 onGitEnter 原样即时）
          chip.addEventListener("mouseleave", function () { zuChipHoverDisarm(chip); hideGitTipSoon(); });
          chip.addEventListener("focus", onGitEnter);
          chip.addEventListener("blur", function () { if (!state.devKeepTip) hideGitTip(); });   // v423 开发者常驻不自动收
          chip.addEventListener("keydown", onRefreshKeydown);
          chip.addEventListener("keyup", onRefreshKeyup);
          chip.addEventListener("click", onGitClick);
        }
        gitChipCache = chip;
      }
      /* 位置兜回：电脑操作后方，或左侧操作区末尾。容忍速率 chip 紧贴锚位（v147：精简模式
       * 速率在 git 左侧 = [锚][速率][git]，速率让位后 git 自然回贴锚位），否则两 chip 逐拍互相拉锯 */
      var slotNode = mount.after ? mount.after.nextSibling : null;
      var mis;
      if (!chip.isConnected) mis = true;   // 首挂必须插入：速率 chip 占锚位时先落其后再由速率兜回收敛 [锚][速率][git]（容忍规则只用于已挂载的位置保持，否则精简下 git chip 永不出现）
      else if (mount.after) mis = slotNode !== chip && !(tpsChipCache && slotNode === tpsChipCache);
      else mis = wrap.lastElementChild !== chip && !(sysmonChipCache && wrap.lastElementChild === sysmonChipCache);   // v356：容忍系统状态 chip 收尾（[锚][速率][git][sysmon] 收敛，防两 chip 逐拍拉锯）
      if (mis) wrap.insertBefore(chip, slotNode);
      var gitLiveText = gitChipAria(view.st, view.stale, view.wt);
      if (ariaLiveState.__zuGitLive !== gitLiveText) {
        ariaLiveState.__zuGitLive = gitLiveText;
        ariaLiveState.textContent = ariaLiveState.__zuGitLive || ariaLiveState.__zuQuotaLive || "";
      }
      syncCtxLite(chip, bar.classList.contains("zu-light"));
      chip.__zuGit = view;
      /* v383 四级响应式：按前导区真实可用宽度选级；hidden=极限降级摘除节点（__zuGit 数据保留，
       * 恢复宽度经持久等级迟滞回展），不遮挡原生控件。宿主 compact 时候选序封顶 L1（不再展开全名）。 */
      var multi = view.st.kind === "multi";
      var cands = gitCandidates(view);
      var hostCompact = btn.getAttribute("data-composer-compact") === "true";
      var avail = null;
      try { avail = gitMeasureAvail(mount, chip); } catch (e) { avail = null; }
      var level;
      if (avail === null) level = (hostCompact || gitChipCompactLegacy(btn, chip, cands.L0, mount)) ? "L1" : "L0";   // 未标定 fail-safe：完整保留旧两态行为（绝不猜测收窄或隐藏）
      else {
        level = pickQuotaDisplayLevel(   // 泛型选级与额度 chip 同款：从最完整到最简、展开迟滞、hidden 兜底
          hostCompact ? ["L1", "L2", "L3", "L3I"] : GIT_ORDER,
          avail,
          function (key) { return gitMeasureWidth(cands[key], key, multi, chip); },
          gitLevel, GIT_HYST);
      }
      gitLevel = level;
      if (level === "hidden") {
        if (gitTipFor === chip && !state.devKeepTip) hideGitTip();   // v424 开发者常驻：极窄摘 chip 不收弹层
        try { chip.remove(); } catch (e) { }
        gitChipCache = null;
        ariaLiveState.__zuGitLive = "";
        ariaLiveState.textContent = ariaLiveState.__zuQuotaLive || "";
        return;
      }
      var html = cands[level];
      var mAgg = multi ? gitMultiAgg(view.st) : null;
      var cls = "zu-git" + (level === "L1" ? " zu-compact" : "") +
        (level === "L2" ? " zu-l2" : "") + (level === "L3" ? " zu-l3" : "") + (level === "L3I" ? " zu-l3i" : "") +
        (multi ? " zu-git-multi" : "") + (mAgg && mAgg.conflict > 0 ? " zu-conflict" : "");   // 形态类（L1 既有 CSS 收起分支名/L2+ 换摘要串）+ 确认冲突 → 冲突段转红；过期走文字徽章不降透明度
      var sig = cls + "|" + html + "|" + state.lang;
      var busy = chip.classList.contains("zu-gbusy");
      if (chip.__zuSig !== sig) {   // 幂等：内容不变时不重建 chip
        chip.__zuSig = sig;
        chip.className = cls + (busy ? " zu-gbusy" : "");
        chip.setAttribute("aria-label", gitChipAria(view.st, view.stale, view.wt));
        if (typeof zuHtmlSync === "function") zuHtmlSync(chip, html);   // v757：走树同步，分支/数值变化不拆图标重建
        else chip.innerHTML = html;
      }
      chip.setAttribute("data-zusage-glevel", level);   // React 不动 data-*；诊断/测试读级
      chip.classList.toggle("zu-gbusy", busy);
      chip.setAttribute("aria-busy", String(busy));
      if (gitTipFor === chip) showGitTip(chip);   // 悬停中数据刷新：内容跟随
    }
    function restoreGitChip() {
      gitRefreshPath = "";
      if (!gitChipCache) {
        ariaLiveState.__zuGitLive = "";
        ariaLiveState.textContent = ariaLiveState.__zuQuotaLive || "";
        return;
      }
      if (gitTipFor === gitChipCache) hideGitTip();
      try { gitChipCache.remove(); } catch (e) { }
      gitChipCache = null;
      ariaLiveState.__zuGitLive = "";
      ariaLiveState.textContent = ariaLiveState.__zuQuotaLive || "";
    }

    /* ---------- v356 系统状态 chip（精简模式工具行，issue #338）：git chip 同款模板。
     * 仅 compact 主题挂载（default 条面已有格、pill 面条内格仍走条面）；收敛位
     * [锚][速率][git][sysmon]：git 在=紧跟其后，git 缺位=落 git 锚位（容忍速率相邻）。
     * 面串与条面格共用 sysmonFaceHtml（format:"auto" 在此解析为 compact 档——工具行
     * 空间比条面紧，不量宽，显式档用户自担）。点击=立即刷新+弹完整 Tooltip。 */
    var sysmonChipCache = null;
    function sysmonChipMounted() { return !!(sysmonChipCache && sysmonChipCache.isConnected); }
    function sysmonChipAria() {
      var parts = [], f = sysmonInstanceFrame();
      if (state.sysmonCfg.metrics.cpu && f && f.cpu && f.cpu.state === "ok") parts.push("CPU " + Math.round(f.cpu.pct) + "%");
      if (state.sysmonCfg.metrics.mem && f && f.mem && f.mem.state === "ok") parts.push(L("内存", "Memory") + " " + Math.round(f.mem.pct) + "%");
      if (state.sysmonCfg.metrics.disk && f && f.disk && f.disk.state === "ok") {
        var v = sysVolPick(f.disk.vols);
        if (v && typeof v.avail === "number") parts.push(L("磁盘可用", "disk free") + " " + sysFmtBytes(v.avail, true));
      }
      return L("系统状态", "System status") + (parts.length ? "：" + parts.join("，") : "");
    }
    function onSysChipEnter() { if (this && this.isConnected) showSysTip(this); }
    function onSysChipKey(e) {
      if (e && e.key === "Enter") { e.preventDefault(); if (this) this.click(); }
      else if (e && e.key === " ") e.preventDefault();
    }
    function onSysChipKeyup(e) { if (e && e.key === " ") { e.preventDefault(); if (this) this.click(); } }   // v356 review：Space 激活对齐 git chip 的 keydown+keyup 对（aria-keyshortcuts 已声明）
    function onSysChipClick() {
      if (typeof supportsFeature === "function" && !supportsFeature("systemStatus")) return;
      try { pluginRequest("sysmon-refresh", {}); } catch (e) { }
      if (this && this.isConnected) showSysTip(this);
    }
    function syncSysmonChip() {
      if (typeof supportsFeature === "function" && !supportsFeature("systemStatus")) { restoreSysmonChip(); return; }
      if (inactive()) { restoreSysmonChip(); return; }
      if (state.theme !== "compact" || !state.show.sysmon ||
        !(state.sysmonCfg.metrics.cpu || state.sysmonCfg.metrics.mem || state.sysmonCfg.metrics.disk)) {
        restoreSysmonChip(); return;
      }
      /* 本地性判定与条面格同源（lastView.remote/not_local 由帧级证据驱动，fail-closed）：
       * readPaneScope 依赖渲染桥——无桥环境（QA harness/桥降级）恒 null 会让 chip 永不挂载，
       * 而条面格在同环境正常渲染，两 gate 必须同源。 */
      var vLocal = lastView && !lastView.remote && !lastView.not_local;
      if (!vLocal) { restoreSysmonChip(); return; }   // 远端/不在本地库：不显示本机指标
      var mount = null;
      try { mount = gitMount(); } catch (e) { }
      if (!mount) { restoreSysmonChip(); return; }
      var wrap = mount.wrap;
      var chip = sysmonChipCache;
      if (!chip || !chip.isConnected) {
        if (sysTipFor === chip) hideSysTip();
        chip = null;
        for (var i = 0; i < wrap.children.length; i++) {   // 复用热更/重建遗留节点，避免双 chip
          if (wrap.children[i].classList && wrap.children[i].classList.contains("zu-sysm")) { chip = wrap.children[i]; break; }
        }
        if (!chip) {
          chip = document.createElement("span");
          chip.className = "zu-sysm";
          chip.setAttribute("role", "button");
          chip.setAttribute("aria-keyshortcuts", "Enter Space");
          chip.tabIndex = 0;
        }
        if (!chip.__zuWired) {   // v356 review：新建与遗留采纳统一接线（遗留节点可能来自旧代际未挂监听）
          chip.__zuWired = true;
          chip.addEventListener("mouseenter", function () { var sT = this; zuChipHoverArm(sT, function () { onSysChipEnter.call(sT); }); });   // v440：悬停门槛（路过不弹；focus 走 onSysChipEnter 原样即时）
          chip.addEventListener("mouseleave", function () { zuChipHoverDisarm(chip); hideSysTipSoon(); });
          chip.addEventListener("focus", onSysChipEnter);
          /* v362：焦点移入浮层内部（点/Tab 到 ⓘ）不算离开——blur 先于 click 把浮层关掉，
           * ⓘ 的 click 永远收不到（Windows 上 button mousedown 即移焦，macOS 恰好幸存） */
          chip.addEventListener("blur", function (e) {
            if (e.relatedTarget && sysTip.contains(e.relatedTarget)) return;
            hideSysTip();
          });
          chip.addEventListener("keydown", onSysChipKey);
          chip.addEventListener("keyup", onSysChipKeyup);
          chip.addEventListener("click", onSysChipClick);
        }
        sysmonChipCache = chip;
      }
      chip.__zuSysmonFrame = sysmonInstanceFrame;
      var face = sysmonFaceHtml(state.sysmonCfg, sysmonInstanceFrame(), state.sysmonCfg.format === "auto" ? "compact" : state.sysmonCfg.format);
      if (!face) { restoreSysmonChip(); return; }   // 监控全关（运行中被关）兜底
      var gitIn = !!(gitChipCache && gitChipCache.isConnected);
      var slotNode = mount.after ? mount.after.nextElementSibling : null;
      var mis;
      if (!chip.isConnected) mis = true;   // 首挂必须插入（同 git 首挂契约）
      else if (gitIn) mis = chip.previousElementSibling !== gitChipCache;   // git 在：紧跟其后（判位与插入方向一致，防逐拍空转）
      else mis = slotNode !== chip && !(tpsChipCache && slotNode === tpsChipCache);   // git 缺位：占锚后位，容忍速率 chip 相邻（git chip 同款约定，review M1：旧谓词与插入方向互斥永不收敛）
      if (mis) {
        if (gitIn) wrap.insertBefore(chip, gitChipCache.nextElementSibling);
        else wrap.insertBefore(chip, slotNode);
      }
      syncCtxLite(chip, bar.classList.contains("zu-light"));
      var sig = "zu-sysm|" + face + "|" + state.lang;
      if (chip.__zuSig !== sig) {
        chip.__zuSig = sig;
        chip.className = "zu-sysm";
        chip.setAttribute("aria-label", sysmonChipAria());
        /* v757：走树同步（与条面系统状态格 sysmonApplyFace 同款）——每拍数值变化只改文字节点与预警色 */
        if (typeof zuHtmlSync === "function") zuHtmlSync(chip, face);
        else chip.innerHTML = face;
      }
      if (sysTipFor === chip) showSysTip(chip);   // 悬停中帧刷新：内容跟随
      sysmonWantRecalc();
    }
    function restoreSysmonChip() {
      if (!sysmonChipCache) return;
      if (sysTipFor === sysmonChipCache) hideSysTip();
      try { sysmonChipCache.remove(); } catch (e) { }
      sysmonChipCache = null;
      sysmonWantRecalc();
    }

    /* ---------- v421 压缩分隔线统计标注（宿主「上下文已压缩」分隔线下方多行标注块） ----------
     * 宿主 v4 协议的 compact marker 载荷本就带 tokensBefore/tokensAfter 与行级 createdAt
     * （zcode-protocol-v4/rows.ts），但分隔线只渲染文案、数字与时间不进 DOM。数据源改走
     * 插件本地库：zusage.py 把 query_source='compact' 行（成功一次=时间线一条 success
     * 分隔线，按 started_at 序与 DOM 第 k 条一一对应）及压缩前后 main_turn 输入、压缩后
     * 首请求缓存三列推入快照顶层 compactions（{sid:[{ts,b,a,cr,cw}]}，粘性回填见 00 分片；
     * 数字为插件 ctx 口径，a 含 system+工具模式，不冒充宿主 marker 载荷值）。
     * DOM 锚=[data-row-kind="timelineMarker"][data-marker-type="compact"][data-status="success"]，
     * 标注块独立成行：宿主中央 pill 是 inline-flex 行向（icon+label 一行），行尾平拼会让
     * min-w-0 收缩把 label 和数字任意折断——只给 pill 补 flex-wrap:wrap（React 无 style
     * 属性不回收该内联样式，摘除时还原），标注 span flex-basis:100% 独占一行换到 label
     * 下方居中多行（v437 三行：日期+序数与间隔／变化水位%+减少／压缩消耗+耗时+
     * 执行模型，<br> 分行，缺样本整行省略，整块 nowrap 防窄窗折断句中）；
     * 带 data-zusage-cmp 标记 + __zuSig 签名幂等；
     * render 数据点 + heavy 对账点 + body MutationObserver（与弹层压缩按钮同款 rAF 去抖）
     * 三路兜回。作用域=本实例 pane（composer 祖先链 v4-session-pane-*，分栏各标各的，
     * 找不到 pane 退化全文档查、按 pane 过滤兜底）；记录缺条目的分隔线不标并摘除多余
     * 标注（诚实降级）。数字格式按用户规格固定千分位逗号（不走 fmt 的万/亿·K/M 档），
     * 日期随 zusage3.lang。 */
    function cmpNum(n) {
      return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    }
    /* 宿主同款时长格式（与 05 分片 formatWorkDuration 同算法同约定，该函数在轮播闭包
     * 不可跨用；conversationWorkDuration.ts：totalSeconds=max(1,round(ms/1000))，非零
     * 单位入列、至多两段，中文值与单位间插空格）。压缩耗时秒级、距上次间隔时/天级共用。 */
    function cmpDur(ms) {
      var totalSeconds = Math.max(1, Math.round((Number(ms) || 0) / 1000));
      var d = Math.floor(totalSeconds / 86400);
      var h = Math.floor((totalSeconds % 86400) / 3600);
      var m = Math.floor((totalSeconds % 3600) / 60);
      var s = totalSeconds % 60;
      var en = state.lang === "en";
      var units = [[d, "天", "d"], [h, "时", "h"], [m, "分", "m"], [s, "秒", "s"]];
      var parts = [];
      for (var i = 0; i < units.length; i++) {
        if (units[i][0] > 0 || (i === 3 && !parts.length)) {
          parts.push(en ? units[i][0] + units[i][2] : units[i][0] + " " + units[i][1]);
        }
      }
      return parts.slice(0, 2).join(" ");
    }
    function cmpDate(ts) {
      var d = new Date(Number(ts) || 0);
      if (!d.getTime()) return "";
      var p2 = function (x) { return (x < 10 ? "0" : "") + x; };
      var hm = p2(d.getHours()) + ":" + p2(d.getMinutes()) + ":" + p2(d.getSeconds());
      if (state.lang === "en") {
        var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        return MON[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear() + " " + hm;
      }
      return d.getFullYear() + " 年 " + (d.getMonth() + 1) + " 月 " + d.getDate() + " 日 " + hm;
    }
    function compSuffixHtml(r, idx, list) {
      /* v437 三行版式（v428 曾四行，缓存四项行经爸爸点名去除）：日期+序数与间隔／
       * 变化(水位%)+减少／压缩消耗+耗时+执行模型，缺样本的段整体省行（诚实降级）；
       * 整块 nowrap 防窄窗折断句中。水位窗口与上下文按钮同优先级（ctxOv 手动覆盖 >
       * nativeCtxVal 原生 aria 总量 > 快照 context_window），窗口未知退回纯数字。 */
      var lines = [];
      var meta = [];
      var date = cmpDate(r.ts);
      if (date) meta.push(date);
      if (list && idx >= 0) {
        meta.push(L("第 " + (idx + 1) + " 次", "#" + (idx + 1)));
        var prev = idx > 0 && list[idx - 1];
        if (prev && prev.ts && r.ts > prev.ts) {
          meta.push(L("距上次 " + cmpDur(r.ts - prev.ts), cmpDur(r.ts - prev.ts) + " since last"));
        }
      }
      if (meta.length) lines.push(meta.join(" · "));
      if (r.b > 0 && r.a > 0) {
        var drop = Math.max(0, r.b - r.a);
        var pct = (drop / r.b * 100).toFixed(2);
        var win = parseInt(state.ctxOv, 10) || nativeCtxVal || (state.data && state.data.context_window) || 0;
        var chg = win > 0
          ? Math.round(r.b / win * 100) + "%(" + cmpNum(r.b) + ")→" + Math.round(r.a / win * 100) + "%(" + cmpNum(r.a) + ")"
          : cmpNum(r.b) + "→" + cmpNum(r.a);
        var chgEn = win > 0
          ? Math.round(r.b / win * 100) + "% (" + cmpNum(r.b) + ")→" + Math.round(r.a / win * 100) + "% (" + cmpNum(r.a) + ")"
          : cmpNum(r.b) + "→" + cmpNum(r.a);
        /* v448：去「上下文变化：/Context: 」开头（用户规格）——宿主分隔线本身已表达压缩语义，
         * 数值行直接以水位变化起句；减少/压缩消耗/耗时措辞不变。 */
        lines.push(L(chg + " · 减少：" + cmpNum(drop) + " Token（" + pct + "%）",
          chgEn + " · Reduced: " + cmpNum(drop) + " tokens (" + pct + "%)"));
      }
      /* v437：缓存四项行（未缓存输入/读取/创建/命中率）整行去除——快照 cr/cw 字段保留
       * （zusage 侧不删，未来费用/首答估算仍需未缓存口径），仅前端不渲染。 */
      var op = [];
      if (r.out > 0) op.push(L("压缩消耗 " + cmpNum(r.out) + " Token", "Compaction cost " + cmpNum(r.out) + " tokens"));   // v434：措辞（用户规格）——out 是压缩请求自身的消耗，旧词「摘要」易误读为摘要正文长度
      if (r.dur > 0) op.push(L("耗时 " + cmpDur(r.dur), "Took " + cmpDur(r.dur)));
      if (r.alt) op.push(L("由 " + gitEsc(r.alt) + " 执行", "by " + gitEsc(r.alt)));   // v433：model_id 来自 DB（自定义名可含 HTML），与其余转义链同规；走外层 IIFE 的 gitEsc——本工厂作用域没有 esc（v445：此前裸引 esc 抛 ReferenceError，自带 alt 的记录起标注全缺）
      if (op.length) lines.push(op.join(" · "));
      return lines.join("<br>");
    }
    function syncCompactionRows() {
      if (inactive()) return;
      if (typeof mobileMode !== "undefined" && mobileMode) return;
      try {
        var recs = null;
        var sid = pickedSid || instSid || "";
        if (lastCompactions && typeof lastCompactions === "object") recs = lastCompactions[sid];
        var rows = document.querySelectorAll('[data-row-kind="timelineMarker"][data-marker-type="compact"][data-status="success"]');
        /* pane 作用域：与 readQuotaSelection 同款祖先链爬升；锚缺失（composer 未绑定）
         * 时退化为全文档查询（单会话窗口无歧义），多分栏下各实例按各自 pane 过滤。 */
        var pane = null;
        var anchor = wantedEl && wantedEl.isConnected ? wantedEl : composer;
        for (var anc = anchor; anc && anc !== document.body; anc = anc.parentElement) {
          var tid = anc.getAttribute && anc.getAttribute("data-testid");
          if (tid && tid.indexOf("v4-session-pane-") === 0) { pane = anc; break; }
        }
        var k = 0;   // 只累计 pane 内分隔线，分栏并存时序号不串
        for (var i = 0; i < rows.length; i++) {
          if (pane && !pane.contains(rows[i])) continue;
          /* v421 开关门控：state.cmpAnn 关=rec 恒空 → 走下方摘除分支（标注撤下即时生效） */
          var row = rows[i], rec = (state.cmpAnn ? recs : null) && recs[k++];
          var old = row.querySelector("span[data-zusage-cmp]");
          if (!rec || !rec.ts) {
            if (old && old.parentNode) {
              old.parentNode.style.flexWrap = "";   // 还原宿主 pill 单行布局
              old.parentNode.removeChild(old);
            }
            continue;
          }
          var html = compSuffixHtml(rec, k - 1, recs);
          if (old && old.__zuSig === html) continue;
          if (old && old.parentNode) old.parentNode.removeChild(old);
          /* 中央 pill=行内唯一 <span> 直接子级（两侧是装饰细线 div），label 之后追加 */
          var pill = null;
          for (var c = 0; c < row.children.length; c++) {
            if (row.children[c].tagName === "SPAN") { pill = row.children[c]; break; }
          }
          if (!pill) continue;
          var span = document.createElement("span");
          span.setAttribute("data-zusage-cmp", "1");
          span.__zuSig = html;
          span.innerHTML = html;   // 日期/数值由格式化函数拼出；唯一的 DB 文本是执行模型名 alt，已在 compSuffixHtml 过 gitEsc
          span.style.cssText = "flex:0 0 100%;font-size:12px;opacity:.78;text-align:center;line-height:1.5;white-space:nowrap;";
          pill.style.flexWrap = "wrap";   // 行向 pill 放行换行：标注块落到 label 下（先设再挂避免闪帧）
          pill.appendChild(span);
        }
      } catch (e) { FATAL.cmpErr = String((e && e.stack) || e); }
    }

    /* ---------- v105 压缩上下文：「上下文容量」弹层内、命中率行下方的胶囊按钮 ----------
     * 弹层（hover-card-content）关即卸载（Radix 无 forceMount），每次打开全新挂载——注入
     * 节点随之销毁，靠 body MutationObserver（即时）+ heavy 对账点（600ms 兜底）双触发重注
     * 入；以 DOM 存在性幂等，多实例并发安全。打开期间 React 只原地 patch，不会删除外来
     * 兄弟节点，最多相对移位（新 border-t 段出现时），同步时位置兜回（同 quota chip 3765 套路）。
     * 面板判别双指纹：!w-80（contextPanelWidthClass，全仓库唯一 important 宽）+ 内含 ui
     * Progress；插入锚=ContextContentBody（div.space-y-3）内「剩余额度」border-t 段之前
     * （命中率行在 <78% 时条件隐藏，锚定 border-t 段不受影响），缺则容器尾（仍是命中率行下）。
     * 确认后发送 /compact：优先 fiber 上原生残留的 onSendCompressionCommand（SessionPane
     * 压缩入口，最终 dispatchCommand("compact")，与手敲 /compact 同链、不动草稿、自带 toast）；
     * 缺失回落官方 E2E 输入桥（生产客户端无条件挂载）__zcodeLexicalInputE2E.setText +
     * 发送键。Lexical 的 contenteditable 直写不进 EditorState，该路径禁用；兜底通道会清写
     * 输入框，草稿非空一律拒绝。pane 归属：按几何就近的可见触发按钮（分栏各拿各的 fiber）。 */
    var ZU_HC_SEL = '[data-slot="hover-card-content"]';
    var compactDlg = null, compactDlgKey = null, compactAnchor = null, compactFn = null;
    var acFlashTimer = 0;   // v189：「调整」链接高亮阈值行的 3 秒计时器（dispose 清理）
    function nearestByRect(anchor, sel) {   // 可见元素中矩形中心离 anchor 最近者；隐藏 pane 不参与
      var list = [], r0 = null;
      try {
        list = document.querySelectorAll(sel);
        r0 = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
      } catch (e) { return null; }
      var best = null, bd = Infinity;
      var cx = r0 ? r0.left + r0.width / 2 : 0, cy = r0 ? r0.top + r0.height / 2 : 0;
      for (var i = 0; i < list.length; i++) {
        var r = null;
        try { r = list[i].getBoundingClientRect(); } catch (e) { }
        if (!r || r.width <= 0 || r.height <= 0) continue;
        var dx = r.left + r.width / 2 - cx, dy = r.top + r.height / 2 - cy;
        var d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = list[i]; }
      }
      return best;
    }
    function fiberPropFrom(el, prop) {   // 沿 __reactFiber$ 向上找 memoizedProps（限深 60 层）
      try {
        var ks = Object.keys(el), fk = "";
        for (var i = 0; i < ks.length; i++) {
          if (ks[i].indexOf("__reactFiber$") === 0) { fk = ks[i]; break; }
        }
        if (!fk) return null;
        var f = el[fk], n = 0;
        while (f && n++ < 60) {
          if (f.memoizedProps && typeof f.memoizedProps[prop] === "function") return f.memoizedProps[prop];
          f = f.return;
        }
      } catch (e) { }
      return null;
    }
    /* v179 阈值行文案：仅引擎补丁生效时返回文本（空串=不渲染）。阈值百分比 v194 起
       为总窗口口径（引擎 hook 以 eff+21K 近似还原标称窗口并钳在有效窗口内），设置值、
       本行百分比与原生按钮三者同口径；解析不到总量时只给 token 绝对值；token 数
       v191 起走 fmt()（万/亿/K·M·B 与状态条、tooltip 同一转换链，含强制 KMB 开关）。 */
    function acInfoText(body) {
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("nativeContext")) return "";
      var ep = state.enginePatch;
      if (!ep || ep.state !== "applied") return "";
      var mc = acModeOf(ep.config);
      var cw = 0;
      try {
        var trig = nearestByRect(body, ZU_CTX_TRIGGER);
        var label = trig ? String(trig.getAttribute("aria-label") || "") : "";
        var m = label.match(/([\d,，]+)\s*\/\s*总量\s*([\d,，]+)/) || label.match(/([\d,]+)\s+of\s+([\d,]+)/i);
        if (m) cw = parseInt((m[2] || "").replace(/[,,]/g, ""), 10);
      } catch (e) { }
      if (mc.mode === "default") {
        /* 引擎默认阈值 = 窗口 − 21K 预留 − 13K 缓冲（policy.ts 常量）：窗口已知按现算，未知不写死比例 */
        if (cw > 34000) return L("自动压缩：跟随引擎默认 ~" + Math.round((cw - 34000) / cw * 100) + "%", "Auto-compact: engine default, ~" + Math.round((cw - 34000) / cw * 100) + "%");
        return L("自动压缩：跟随引擎默认", "Auto-compact: engine default");
      }
      if (mc.mode === "disabled") return L("自动压缩：已禁用（超窗兜底仍在）", "Auto-compact: disabled (overflow fallback intact)");
      var th = acTargetTokens(mc, cw || 0);
      if (th == null) return L("自动压缩：自定义阈值", "Auto-compact: custom threshold");
      if (th <= 0) return L("自动压缩：自定义阈值（当前窗口未知，无法换算百分比）", "Auto-compact: custom threshold (window size unknown; no percentage)");
      var v = Math.round(th);
      if (cw > 0) return L("自动压缩 ~" + Math.round(v / cw * 100) + "%（" + fmt(v) + " token）", "Auto-compact at ~" + Math.round(v / cw * 100) + "% (" + fmt(v) + " tokens)");
      return L("自动压缩阈值 " + fmt(v) + " token", "Auto-compact threshold " + fmt(v) + " tokens");
    }
    /* v487 上下文容量弹层分项构成增强：
     * 从就近上下文触发器 aria-label 读已用总量 used，按每项百分比折算估算 Token 数
     * （fmt(round(used*pct/100)) + " · "）插在百分比节点前；给各分项行打 data-zusage-bkd
     * 并在 body 容器委托 mouseover/mouseout 弹出大白话说明气泡。开关关闭即还原。 */
    function bkdTargetRow(el, stopEl) {
      while (el && el !== stopEl) {
        if (el.getAttribute && (el.getAttribute("data-zusage-bkd") || el.getAttribute("data-zusage-bkd-cache"))) return el;
        el = el.parentElement;
      }
      return null;
    }
    function fiberContextOf(el) {
      var out = { taskUsage: null, workspacePath: "", snapshot: null };
      try {
        var ks = Object.keys(el), fk = "";
        for (var i = 0; i < ks.length; i++) {
          if (ks[i].indexOf("__reactFiber$") === 0) { fk = ks[i]; break; }
        }
        if (!fk) return out;
        var f = el[fk], n = 0;
        while (f && n++ < 65) {
          var p = f.memoizedProps;
          if (p && typeof p === "object") {
            if (!out.taskUsage && p.taskUsage && typeof p.taskUsage === "object") out.taskUsage = p.taskUsage;
            if (!out.workspacePath && typeof p.workspacePath === "string" && p.workspacePath) out.workspacePath = p.workspacePath;
            if (!out.snapshot && p.snapshot && typeof p.snapshot === "object") out.snapshot = p.snapshot;
          }
          if (out.taskUsage && out.workspacePath && out.snapshot) break;
          f = f.return;
        }
      } catch (e) { }
      return out;
    }
    function bkdHomeFromPath(p) {
      var m = String(p || "").match(/^(\/Users\/[^\/]+|\/home\/[^\/]+|[A-Za-z]:\\Users\\[^\\]+)/);
      return m ? m[1] : "";
    }
    function bkdAppResourcesDir() {
      try {
        var href = String((typeof location !== "undefined" && location && location.href) || "");
        var m = href.match(/^file:\/\/(\/[A-Za-z]:)?(\/.*?)\/app\.asar(?:\/|$)/i);
        if (!m) return "";
        var p = decodeURIComponent((m[1] ? m[1].slice(1) : "") + m[2]);
        if (m[1]) p = p.replace(/\//g, "\\");   // Windows 渲染页地址是 file:///D:/… 正斜杠形态：展示成原生反斜杠路径
        return p.replace(/[\\/]+$/, "") + (p.indexOf("\\") >= 0 ? "\\glm" : "/glm");
      } catch (e) { return ""; }
    }
    function bkdUsedSkills(snap) {
      var win = snap && snap.rows && Array.isArray(snap.rows.window) ? snap.rows.window : null;
      if (!win || !win.length) return [];
      var seen = {}, list = [];
      for (var i = 0; i < win.length; i++) {
        var r = win[i];
        if (!r || r.toolName !== "Skill") continue;
        var name = "";
        if (r.input && typeof r.input.skill === "string") name = r.input.skill;
        else if (typeof r.inputText === "string") {
          try { var parsed = JSON.parse(r.inputText); if (parsed && typeof parsed.skill === "string") name = parsed.skill; } catch (e) { }
        }
        name = String(name || "").trim();
        if (!name) continue;
        var dir = "";
        var outTxt = r.output && typeof r.output.text === "string" ? r.output.text : "";
        if (outTxt) {
          var dm = outTxt.match(/Base directory for this skill:\s*([^\r\n]+)/);
          if (dm && dm[1]) dir = dm[1].trim();
        }
        if (seen[name]) {
          if (dir && !seen[name].dir) seen[name].dir = dir;
        } else {
          var entry = { name: name, dir: dir };
          seen[name] = entry;
          list.push(entry);
        }
      }
      return list;
    }
    function syncCtxBreakdown(body) {
      if (!body || !body.children) return;
      var grid = null, cacheRow = null;
      for (var i = 0; i < body.children.length; i++) {
        var sec = body.children[i];
        var al = sec && sec.getAttribute ? (sec.getAttribute("aria-label") || "") : "";
        if (!grid && (al === "上下文来源" || al === "Context sources")) {
          grid = sec.children && sec.children[0] ? sec.children[0] : null;
        } else if (!grid && sec && sec.classList && sec.classList.contains("space-y-1.5") && sec.children && sec.children.length === 1) {
          var g0 = sec.children[0];
          if (g0 && g0.classList && g0.classList.contains("grid")) grid = g0;
        }
        if (!cacheRow && sec && sec.children && sec.children.length >= 2) {
          var c0Txt = String((sec.children[0] && sec.children[0].textContent) || "").trim();
          if (c0Txt === "平均缓存命中率" || c0Txt === "Average cache hit rate") cacheRow = sec;
        }
      }
      if (!state.ctxBkd) {
        if (grid && grid.children) {
          for (var r0 = 0; r0 < grid.children.length; r0++) {
            var row0 = grid.children[r0];
            if (!row0) continue;
            if (row0.removeAttribute) row0.removeAttribute("data-zusage-bkd");
            row0.__zuBkdTok = "";
            row0.__zuBkdPct = "";
            row0.__zuBkdData = null;
            if (row0.children) {
              for (var c0 = row0.children.length - 1; c0 >= 0; c0--) {
                var ch0 = row0.children[c0];
                if (ch0 && ch0.classList && ch0.classList.contains("zu-ctx-bkd-tok")) ch0.remove();
              }
            }
          }
        }
        if (cacheRow) {
          if (cacheRow.removeAttribute) cacheRow.removeAttribute("data-zusage-bkd-cache");
          cacheRow.__zuBkdCache = null;
        }
        if (typeof hideCtxBkdTip === "function") hideCtxBkdTip();
        return;
      }
      var used = 0, totalSize = 0, tu = null, fctx = { taskUsage: null, workspacePath: "", snapshot: null };
      try {
        var trig = nearestByRect(body, ZU_CTX_TRIGGER);
        var nat = trig ? parseNativeCtxLabel(trig.getAttribute("aria-label")) : null;
        if (nat) {
          if (nat.used > 0) used = nat.used;
          if (nat.total > 0) totalSize = nat.total;
        }
        fctx = trig ? fiberContextOf(trig) : fctx;
        tu = fctx.taskUsage;
        if (tu) {
          if (!(used > 0) && typeof tu.used === "number" && tu.used > 0) used = tu.used;
          if (!(totalSize > 0) && typeof tu.size === "number" && tu.size > 0) totalSize = tu.size;
        }
      } catch (e) { }
      var wsPath = fctx.workspacePath || "";
      if (!wsPath) {
        try {
          var sc0 = api && api.getScope ? api.getScope() : null;
          if (sc0 && sc0.workspacePath) wsPath = sc0.workspacePath;
        } catch (e) { }
      }
      var homeDir = bkdHomeFromPath(wsPath);
      var appResourcesDir = bkdAppResourcesDir();
      var usedSkills = bkdUsedSkills(fctx.snapshot);
      if (!usedSkills.length && typeof bridge !== "undefined" && bridge && bridge.handle && bridge.handle.snap) {
        usedSkills = bkdUsedSkills(bridge.handle.snap);
      }
      var bkdCtx = {
        workspacePath: wsPath,
        homeDir: homeDir,
        appResourcesDir: appResourcesDir,
        usedSkills: usedSkills
      };
      var charsBySource = {}, totalChars = 0;
      if (tu && Array.isArray(tu.breakdown)) {
        for (var bi = 0; bi < tu.breakdown.length; bi++) {
          var bitem = tu.breakdown[bi];
          if (bitem && bitem.source && typeof bitem.chars === "number" && isFinite(bitem.chars) && bitem.chars > 0) {
            charsBySource[bitem.source] = (charsBySource[bitem.source] || 0) + bitem.chars;
            totalChars += bitem.chars;
          }
        }
      }
      /* 标记带代际：热重载后同一个弹层 body 还在，旧代的委托遇到代际失效只会隐藏，
       * 新代必须再挂一份，否则气泡失效到弹层重开（切片测试里没有 MY_GEN 时退化为 0） */
      var bkdGen = (typeof MY_GEN !== "undefined" ? MY_GEN : 0);
      if (body.__zuBkdDelegated !== bkdGen) {
        body.__zuBkdDelegated = bkdGen;
        body.addEventListener("mouseover", function (e) {
          if (!state.ctxBkd || typeof showCtxBkdTip !== "function") return;
          var r = bkdTargetRow(e && e.target, body);
          if (r) showCtxBkdTip(r);
        });
        body.addEventListener("mouseout", function (e) {
          if (typeof hideCtxBkdTip !== "function") return;
          var r = bkdTargetRow(e && e.target, body);
          if (!r) return;
          var to = bkdTargetRow(e && e.relatedTarget, body);
          if (to === r) return;
          if (to && state.ctxBkd && typeof showCtxBkdTip === "function") showCtxBkdTip(to);
          else if (typeof scheduleCtxBkdHide === "function") scheduleCtxBkdHide();
          else hideCtxBkdTip();
        });
      }
      if (cacheRow) {
        if (tu && tu.cache && typeof tu.cache === "object") {
          if (cacheRow.getAttribute("data-zusage-bkd-cache") !== "1") cacheRow.setAttribute("data-zusage-bkd-cache", "1");
          cacheRow.__zuBkdCache = { cache: tu.cache, fmtTok: fmt };
        } else {
          if (cacheRow.removeAttribute) cacheRow.removeAttribute("data-zusage-bkd-cache");
          cacheRow.__zuBkdCache = null;
        }
      }
      if (grid && grid.children) {
        for (var r = 0; r < grid.children.length; r++) {
          var row = grid.children[r];
          if (!row || !row.children || row.children.length < 3) continue;
          var labelEl = null, pctEl = null, tokEl = null;
          for (var c = 0; c < row.children.length; c++) {
            var ch = row.children[c];
            if (!ch || !ch.classList) continue;
            if (ch.classList.contains("zu-ctx-bkd-tok")) tokEl = ch;
            else if (ch.classList.contains("truncate")) labelEl = ch;
            else if (ch.classList.contains("ml-auto") || ch.classList.contains("tabular-nums")) pctEl = ch;
          }
          if (!labelEl) labelEl = row.children[1];
          if (!pctEl) pctEl = row.children[row.children.length - 1];
          var labelTxt = String((labelEl && labelEl.textContent) || "").trim();
          var key = (typeof ZU_CTX_BKD_MAP === "object" && ZU_CTX_BKD_MAP[labelTxt]) || "";
          if (key) {
            if (row.getAttribute("data-zusage-bkd") !== key) row.setAttribute("data-zusage-bkd", key);
          } else if (row.getAttribute && row.getAttribute("data-zusage-bkd")) {
            row.removeAttribute("data-zusage-bkd");
          }
          var pctRaw = String((pctEl && pctEl.textContent) || "").trim();
          /* 小数逗号的 locale（如俄文「74,7 %」）按数值解析，否则会被截成 7%；展示串照抄宿主原文 */
          var pm = pctRaw.match(/(\d+(?:[.,]\d+)?)\s*%/);
          var pctVal = pm ? parseFloat(pm[1].replace(",", ".")) : NaN;
          row.__zuBkdPct = pm ? pm[0] : "";
          var tokens = (used > 0 && isFinite(pctVal) && pctVal >= 0) ? Math.round(used * pctVal / 100) : null;
          if (tokens !== null && pctEl && pctEl !== tokEl) {
            var tokStr = fmt(tokens);
            var disp = tokStr + " · ";
            row.__zuBkdTok = tokStr;
            if (!tokEl) {
              tokEl = document.createElement("span");
              tokEl.className = "zu-ctx-bkd-tok";
              row.insertBefore(tokEl, pctEl);
            } else if (tokEl.nextElementSibling !== pctEl) {
              row.insertBefore(tokEl, pctEl);
            }
            if (tokEl.textContent !== disp) tokEl.textContent = disp;
          } else {
            row.__zuBkdTok = "";
            if (tokEl) tokEl.remove();
          }
          row.__zuBkdData = key ? {
            key: key,
            pctOfUsed: isFinite(pctVal) ? pctVal : null,
            pctStr: row.__zuBkdPct,
            used: used,
            size: totalSize,
            tokens: tokens,
            tokFmt: row.__zuBkdTok,
            pctOfWindow: (tokens !== null && totalSize > 0) ? (tokens / totalSize * 100) : null,
            chars: charsBySource[key] || 0,
            totalChars: totalChars,
            ctx: bkdCtx,
            fmtTok: fmt
          } : null;
        }
      }
      if (typeof ctxBkdTipFor !== "undefined" && ctxBkdTipFor && body.contains && body.contains(ctxBkdTipFor) && typeof showCtxBkdTip === "function") {
        showCtxBkdTip(ctxBkdTipFor);
      }
    }
    /* ---------- 套餐额度消耗明细：实例 → 弹框的桥接对象 ----------
     * 惰性建一次（入口对账与设置共用）。身份闸与逐问富文本同源（zuRichIdentity）：只认已验证的本地
     * scope，远端 / 带工作区身份 / 侧聊无 scope / 移动端一律不挂入口、不出本机明细。 */
    var zuQdIoObj = null;
    function zuQdCanUse() {
      try {
        if (inactive()) return false;
        if (typeof mobileMode !== "undefined" && mobileMode) return false;
        return !!(typeof zuRichIdentity === "function" && api && zuRichIdentity(api));
      } catch (e) { return false; }
    }
    function zuQdDownload(name, text, mime) {
      try {
        if (typeof Blob === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) return false;
        var url = URL.createObjectURL(new Blob([text], { type: mime || "text/plain;charset=utf-8" }));
        var a = document.createElement("a");
        a.href = url;
        a.download = name;
        (document.body || document.documentElement).appendChild(a);
        a.click();
        if (a.parentElement && a.parentElement.removeChild) a.parentElement.removeChild(a);
        var t = setTimeout(function () { try { URL.revokeObjectURL(url); } catch (eR) { } clearTimeout(t); }, 4000);
        if (t && typeof t.unref === "function") t.unref();
        return true;
      } catch (e) { return false; }
    }
    function zuQdIo() {
      if (zuQdIoObj) return zuQdIoObj;
      zuQdIoObj = {
        canUse: zuQdCanUse,
        prefs: function () {
          var p = state.quotaDetail;
          return p && typeof p === "object" && p.supported === true ? p : { supported: false };
        },
        request: function (action, extra) {
          return new Promise(function (resolve, reject) {
            if (typeof pluginRequest !== "function") { reject(new Error("bridge unavailable")); return; }
            try {
              pluginRequest(action, extra || {}, function (r) {
                if (r && r.ok === false && typeof r.error === "string") reject(new Error(r.error));   // 旧主进程：unknown action
                else resolve(r || {});
              });
            } catch (e) { reject(e); }
          });
        },
        quota: function () { return (typeof quotaCurrentEntry === "function" ? quotaCurrentEntry() : lastQuota) || null; },   // R2：按当前完整 id 取条目（详情弹框副标题的套餐名不得在团队会话里落到个人套餐）
        confirm: function (title, desc, okText) {   // zuConfirm 只在确认时回调：取消靠观察弹框节点被移除
          return new Promise(function (resolve) {
            var settled = false, mo = null;
            function done(v) { if (settled) return; settled = true; if (mo) { try { mo.disconnect(); } catch (e) { } } resolve(v); }
            try {
              if (typeof MutationObserver === "function" && document && document.body) {
                mo = new MutationObserver(function () {
                  var open = null;
                  try { open = document.querySelectorAll(".zu-compact-dlg"); } catch (e) { open = null; }
                  if (open && open.length === 0) done(false);
                });
                mo.observe(document.body, { childList: true });
              }
            } catch (e) { }
            if (typeof zuConfirm !== "function") { done(false); return; }
            zuConfirm(title, desc, okText, function () { done(true); });
          });
        },
        copy: function (text) {
          return new Promise(function (resolve) {
            var nav = typeof navigator !== "undefined" ? navigator : null;
            if (nav && nav.clipboard && typeof nav.clipboard.writeText === "function") {
              try { nav.clipboard.writeText(String(text)).then(function () { resolve(true); }, function () { resolve(false); }); return; } catch (e) { }
            }
            resolve(false);
          });
        },
        saveText: function (name, text, mime) { return Promise.resolve(zuQdDownload(name, text, mime)); },
        openSettings: function () {
          if (instanceDisposed) return;
          try {
            if (typeof openSettings === "function") {
              openSettings({ section: "quotaDetail", focusOrigin: document.activeElement });
              return;
            }
            if (!panel.classList.contains("open")) gear.click();
            if (activeSettingsSec() !== "quotaDetail") {
              activateSettingsSec("quotaDetail");
              try { syncPanel(); } catch (e) { }
            }
          } catch (e) { }
        },
        rangeDefault: function () {
          var v = "30d";
          try { v = localStorage.getItem("zusage3.qdRange") || "30d"; } catch (e) { }
          return v === "today" || v === "7d" ? v : "30d";
        },
      };
      return zuQdIoObj;
    }
    function syncCompactBtn() {
      if (inactive()) return;
      var canCompact = !!state.ctxCpt && (typeof zuFeatureEnabled !== "function" || zuFeatureEnabled("compactAction"));
      if (!canCompact && compactDlg) closeCompactDlg();
      var hcs = [];
      try { hcs = document.querySelectorAll(ZU_HC_SEL); } catch (e) { return; }
      for (var i = 0; i < hcs.length; i++) {
        var body = null, anchor = null;
        try {
          if (!hcs[i].classList.contains("!w-80")) continue;
          if (!hcs[i].querySelector('[data-slot="progress"]')) continue;
          body = hcs[i].querySelector("div.space-y-3");
        } catch (e) { continue; }
        if (!body) continue;
        try { syncCtxBreakdown(body); } catch (eBkd) { }
        try {
          for (var j = 0; j < body.children.length; j++) {
            /* 「剩余额度」段=border-t+pt-2（CodingPlanContextUsage/StartPlanContextBalance 的
             * separated 分支）；命中率行在 breakdown 存在时也带 border-t 但是 pt-3，须双类名
             * 判别，否则按钮会插到命中率行上方。 */
            var cls2 = body.children[j].classList;
            if (cls2 && cls2.contains("border-t") && cls2.contains("pt-2")) { anchor = body.children[j]; break; }
          }
        } catch (e) { }
        /* 套餐额度消耗明细：「剩余额度」段内两格的「详情」入口（幂等；两格识别不出或能力不足就不挂） */
        try { if (anchor && typeof ZuQuotaDetail !== "undefined" && ZuQuotaDetail) ZuQuotaDetail.syncEntries(anchor, zuQdIo()); } catch (eQd) { }
        var exist = null, extBtn = null, acInfo = null, acHint = null;
        for (var k = 0; k < body.children.length; k++) {
          var cls3 = body.children[k].classList;
          if (!cls3) continue;
          if (cls3.contains("zu-compact-btn")) exist = body.children[k];
          else if (cls3.contains("zu-ext-ctx-btn")) extBtn = body.children[k];
          else if (cls3.contains("zu-ac-info")) acInfo = body.children[k];
          else if (cls3.contains("zu-ac-hint")) acHint = body.children[k];
        }
        if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("nativeContext")) {
          if (extBtn) extBtn.remove();
          extBtn = null;
        } else if (!extBtn) {
          extBtn = document.createElement("button");
          extBtn.type = "button";
          extBtn.className = "zu-ext-ctx-btn";
          extBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M21.21 15.89A10 10 0 1 1 8 2.83"/><path d="M22 12A10 10 0 0 0 12 2v10z"/></svg>';
          extBtn.appendChild(document.createTextNode(L("上下文明细", "Context details")));
          var lastExtOpenAt = 0;
          var onExtCtxOpen = function (e) {
            if (inactive() || (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("nativeContext"))) return;
            e.stopPropagation();
            e.preventDefault();
            var now = Date.now();
            if (now - lastExtOpenAt < 300) return;
            lastExtOpenAt = now;
            var trig = nearestByRect(body, ZU_CTX_TRIGGER);
            var openedDirect = false;
            try {
              var navItem = document.querySelector('[data-extension-item$="/insights"]');
              var itemAttr = navItem ? String(navItem.getAttribute("data-extension-item") || "") : "";
              var plugId = itemAttr.length > 9 ? itemAttr.slice(0, -9) : "zcode-token-usage-statusbar@zusage-marketplace";
              var startEl = trig || navItem || body;
              if (startEl) {
                var ks = Object.keys(startEl), fk = "";
                for (var fi = 0; fi < ks.length; fi++) {
                  if (ks[fi].indexOf("__reactFiber$") === 0) { fk = ks[fi]; break; }
                }
                var f = fk ? startEl[fk] : null, depth = 0;
                while (f && depth++ < 220) {
                  var mp = f.memoizedProps;
                  if (mp && typeof mp === "object" && typeof mp.onOpenTab === "function") {
                    var fullViewId = plugId + "/context";
                    mp.onOpenTab({
                      id: "extension-view:" + fullViewId,
                      type: "extension-view",
                      viewId: fullViewId,
                      title: { "zh-CN": "上下文组成", "en-US": "Context" },
                      icon: "pie-chart"
                    });
                    openedDirect = true;
                    break;
                  }
                  f = f.return;
                }
              }
            } catch (eOpen) { }
            if (!openedDirect) {
              var fc = trig ? fiberContextOf(trig) : null;
              var rawSid = (fc && fc.snapshot && fc.snapshot.sessionId) || window.__zusageWantSid || "";
              var sid = String(rawSid).indexOf("sess_") === 0 ? String(rawSid) : "";
              requestHostAction("nativeContext", "open-ext-view", { viewId: "context", sessionId: sid });
            }
          };
          extBtn.addEventListener("pointerdown", onExtCtxOpen);
          extBtn.addEventListener("click", onExtCtxOpen);
          body.insertBefore(extBtn, exist || anchor);
        } else {
          var extRef = exist || anchor;
          if (extRef ? extBtn.nextElementSibling !== extRef : body.children[body.children.length - 1] !== extBtn) {
            body.insertBefore(extBtn, extRef);
          }
        }
        /* v200 压缩按钮开关（issue #174）：关闭=摘除已注入按钮（弹层还原原生形态，阈值
         * 行顶到按钮原位）；开启=幂等重挂 + 位置兜回（紧贴「剩余额度」段上方，无则容器尾） */
        if (!canCompact) {
          if (exist) exist.remove();
          exist = null;
        } else if (exist) {   // 幂等 + 位置兜回：紧贴「剩余额度」段上方（无则容器尾），且紧跟在 extBtn 之后
          var misplaced = anchor ? exist.nextElementSibling !== anchor : body.children[body.children.length - 1] !== exist;
          if (misplaced) body.insertBefore(exist, anchor);
          if (extBtn && extBtn.nextElementSibling !== exist) body.insertBefore(extBtn, exist);
        } else {
          var b = document.createElement("button");
          b.type = "button";
          b.className = "zu-compact-btn";
          /* v316 视格重做：18px 收缩双箭头 SVG + 文案 textNode，flex+gap 8px 图文整体
           * 居中（匿名文本项同样参与 gap 对齐）；SVG 用 currentColor 随主题换装。
           * 图标走常量串 innerHTML 无注入面；文案经 L() 后以文本节点写入，不用
           * innerHTML 整体拼（VM 桩不解析 HTML，tests 读 children.textContent 断言）。 */
          b.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
            '<path d="M5 11h14"/><path d="M5 13h14"/><path d="M12 2v6"/><path d="m9 5 3 3 3-3"/>' +
            '<path d="M12 22v-6"/><path d="m9 19 3-3 3 3"/></svg>';
          b.appendChild(document.createTextNode(L("压缩上下文", "Compact context")));
          b.addEventListener("click", onCompactClick);
          body.insertBefore(b, anchor);
          if (extBtn && extBtn.nextElementSibling !== b) body.insertBefore(extBtn, b);
          exist = b;   // 首挂即回填：阈值行的位置钉靠它，不依赖 querySelector 兜底
        }
        var acRef = extBtn || exist || anchor;   // 阈值行钉在按钮行（extBtn 在左，exist 在右）上方
        /* v179 阈值行 → v189 移到压缩按钮上方：文本 + 下划线「调整」链接（点击打开
         * ⚙ 并高亮阈值数值行 3 秒）；v195 下方小字说明行（口径+后果，同生命周期）。
         * 配置变化原地改字（幂等），补丁未生效即摘除。
         * 文本/链接各用 span 按 class 定位更新——整行 textContent 覆盖会抹掉链接。 */
        var infoText = acInfoText(body);
        if (!infoText) { if (acInfo) acInfo.remove(); if (acHint) acHint.remove(); }
        else {
          if (!acInfo) {
            acInfo = document.createElement("div");
            acInfo.className = "zu-ac-info";
            var acText = document.createElement("span");
            acText.className = "zu-ac-text";
            var acLink = document.createElement("span");
            acLink.className = "zu-ac-link";
            acLink.textContent = L("调整", "Adjust");
            /* v198：宿主疑似在 mousedown 即关 hover 卡（click 到来时链接已被摘/穿透，
             * v196/197 实机诊断 acOpen 恒空），改 pointerdown 抢在关闭前响应；
             * click 兜底保留（合成事件与异常路径），面板打开幂等不惧双触发。 */
            acLink.addEventListener("pointerdown", function (e) {
              e.stopPropagation();
              e.preventDefault();
              openAcThresholdSettings();
            });
            acLink.addEventListener("click", function (e) {
              e.stopPropagation();
              e.preventDefault();
              openAcThresholdSettings();
            });
            acInfo.appendChild(acText);
            acInfo.appendChild(acLink);
          }
          var acTextEl = null;
          for (var k2 = 0; k2 < acInfo.children.length; k2++) {
            if (acInfo.children[k2].classList && acInfo.children[k2].classList.contains("zu-ac-text")) { acTextEl = acInfo.children[k2]; break; }
          }
          if (acTextEl && acTextEl.textContent !== infoText) acTextEl.textContent = infoText;
          if (acInfo.nextElementSibling !== acRef) body.insertBefore(acInfo, acRef);   // 钉在压缩按钮上方（按钮关闭时顶到其原位）
          if (!acInfo.__zuRowDelegated) {
            acInfo.__zuRowDelegated = true;
            acInfo.addEventListener("click", function (e) {
              var t = e.target;
              if (t && t.classList && t.classList.contains("zu-ac-link")) openAcThresholdSettings();
            });
          }
          /* v195 新手说明：口径（按窗口总量、与顶部百分比同口径）与后果（自动压缩腾空间），
           * 小字弱化，随阈值行同生命周期；钉在其下、按钮之上。 */
          var hintText = L("按窗口总量计算（与顶部百分比同口径）；走到该比例时，客户端会自动压缩较早的对话内容以腾出空间。", "Measured against the full window (same basis as the percentage above); when reached, earlier conversation is compacted automatically to free up space.");
          if (!acHint) {
            acHint = document.createElement("div");
            acHint.className = "zu-ac-hint";
          }
          if (acHint.textContent !== hintText) acHint.textContent = hintText;
          if (acHint.previousElementSibling !== acInfo || acHint.nextElementSibling !== acRef) body.insertBefore(acHint, acRef);
        }
      }
    }
    /* v189：hover 面板「调整」链接 → 打开 ⚙ 面板并高亮「压缩上下文阈值数值」行 3 秒。
     * 打开复用 gear 点击的完整官方路径（焦点/互斥/高度重测）；分区切换复用导航点击
     * 的关键步骤；高亮计时器实例级归属（dispose 清理）。 */
    function openAcThresholdSettings() {
      if (instanceDisposed) return;
      if (typeof openSettings === "function") {
        openSettings({ section: "general", focusOrigin: document.activeElement });
      } else {
        if (!panel.classList.contains("open")) gear.click();
        if (activeSettingsSec() !== "general") activateSettingsSec("general");
      }
      var row = panel.querySelector(".zu-ac-value");
      row = row && row.closest ? row.closest("label") : null;
      if (!row) return;
      try { row.scrollIntoView({ block: "nearest" }); } catch (e) { }
      row.classList.add("zu-ac-flash");
      clearTimeout(acFlashTimer);
      acFlashTimer = setTimeout(function () {
        acFlashTimer = 0;
        try { row.classList.remove("zu-ac-flash"); } catch (e) { }
      }, 3000);
    }
    function closeCompactDlg() {
      if (compactDlgKey) {
        try { document.removeEventListener("keydown", compactDlgKey, true); } catch (e) { }
        compactDlgKey = null;
      }
      if (compactDlg) { try { compactDlg.remove(); } catch (e) { } compactDlg = null; }
      compactAnchor = null; compactFn = null;
    }
    function openCompactDlg(anchorBtn) {
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("compactAction")) { closeCompactDlg(); return; }
      closeCompactDlg();
      compactAnchor = anchorBtn || null;
      /* fiber 提交函数只在打开瞬间解析（此刻弹层必存活、锚点几何可信）；确认时弹层可能
       * 已被 Radix 卸载（指针移入弹框），届时重解析会退化为「离视口左上角最近」，
       * 多分栏窗口会把 /compact 发进错误 pane 的会话（v110 修复）。 */
      var trig = null, label = "", fn = null;
      try {
        trig = nearestByRect(compactAnchor, ZU_CTX_TRIGGER);
        label = trig ? String(trig.getAttribute("aria-label") || "") : "";
        fn = trig ? fiberPropFrom(trig, "onSendCompressionCommand") : null;
      } catch (e) { }
      compactFn = fn || null;
      var m = label.match(/([\d,，]+)\s*\/\s*总量\s*([\d,，]+)/) || label.match(/([\d,]+)\s+of\s+([\d,]+)/i);
      var dlg = document.createElement("div");
      dlg.className = "zu-compact-dlg";
      var card = document.createElement("div");
      card.className = "zu-compact-card";
      var title = document.createElement("div");
      title.className = "zu-compact-title";
      title.textContent = L("压缩上下文", "Compact context");
      var desc = document.createElement("div");
      desc.className = "zu-compact-desc";
      if (m) {
        var b1 = document.createElement("b");
        b1.textContent = L("当前已用 " + m[1] + " / 总量 " + m[2], "Used " + m[1] + " of " + m[2]);
        desc.appendChild(b1);
        desc.appendChild(document.createTextNode(L("。将把会话历史总结压缩以释放上下文窗口，压缩后上下文占比会回落。", ". The conversation history will be summarized to free context window space; usage drops afterwards.")));
      } else {
        desc.textContent = L("将把会话历史总结压缩以释放上下文窗口，压缩后上下文占比会回落。", "The conversation history will be summarized to free context window space; usage drops afterwards.");
      }
      var hint = document.createElement("div");
      hint.className = "zu-compact-hint";
      hint.textContent = L("压缩通常需要 2-4 分钟且没有进度反馈，期间请勿发送新消息或点停止——那会取消压缩。", "Compaction usually takes 2–4 minutes with no progress indicator. Don't send new messages or stop during it — that cancels it.");
      var err = document.createElement("div");
      err.className = "zu-compact-err";
      var foot = document.createElement("div");
      foot.className = "zu-compact-foot";
      var cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "zu-compact-cancel";
      cancel.textContent = L("取消", "Cancel");
      var ok = document.createElement("button");
      ok.type = "button";
      ok.className = "zu-compact-ok";
      ok.textContent = L("压缩", "Compact");
      cancel.addEventListener("click", closeCompactDlg);
      dlg.addEventListener("mousedown", function (e) {
        if (e.target === dlg) closeCompactDlg();   // 点遮罩关闭（卡片内点击不关）
      });
      ok.addEventListener("click", function () {
        if (ok.disabled) return;
        ok.disabled = true;
        var fail = compactSend(compactAnchor || ok);
        if (fail) {   // 失败：弹框保留并显示中性错误文案，不静默不关闭
          ok.disabled = false;
          err.textContent = fail;
          err.classList.add("on");
          return;
        }
        closeCompactDlg();
      });
      compactDlgKey = function (e) {
        if (!compactDlg) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          closeCompactDlg();
        } else if (e.key === "Enter" && !ok.disabled) {
          var f = null;
          try { f = document.activeElement; } catch (e2) { }
          if (f && dlg.contains && !dlg.contains(f)) return;   // 焦点已逸出弹框（无焦点陷阱）：不劫持宿主 Enter
          e.preventDefault();
          e.stopPropagation();
          ok.click();
        }
      };
      document.addEventListener("keydown", compactDlgKey, true);   // 捕获先行，拦下宿主对 Esc/Enter 的处理
      foot.appendChild(cancel);
      foot.appendChild(ok);
      card.appendChild(title);
      card.appendChild(desc);
      card.appendChild(hint);
      card.appendChild(err);
      card.appendChild(foot);
      dlg.appendChild(card);
      document.body.appendChild(dlg);
      compactDlg = dlg;
      try { ok.focus(); } catch (e) { }
    }
    function compactSend(anchorEl) {   // 返回 "" = 已提交；否则错误文案
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("compactAction")) { closeCompactDlg(); return L("当前平台暂不支持压缩操作", "Compaction is not supported on this platform"); }
      /* 主通道（v109 用户指定「直接调发送会话的接口」；v110 改在打开瞬间解析缓存）：
       * fiber 上原生残留的 onSendCompressionCommand——SessionPane 自己的程序化压缩入口，
       * 直接 dispatchCommand("compact") 命令信封，不碰输入框/发送键，流式中也交给引擎
       * 排队。摘要请求非流式（DB 历史 72s-9.6min、典型 2-4 分钟），hint 据此措辞。
       * 兜底：字面 "/compact" 输入提交（E2E 桥 setText+发送键）——流式/发送键/草稿
       * 三重门控全部前置到 setText 之前（拒绝不留残迹），仅当 fiber 通道缺失时使用。 */
      if (compactFn) {
        try { compactFn("/compact"); return ""; } catch (e) { FATAL.cptErr = String((e && e.stack) || e); }
      }
      var input = nearestByRect(anchorEl, '[data-testid="v4-composer-input"]');
      var api = null;
      try { api = input ? input.__zcodeLexicalInputE2E : null; } catch (e) { }
      if (input && api && input.getAttribute("data-e2e-lexical-bridge") === "ready") {
        try {
          if (nearestByRect(anchorEl, '[data-testid="v4-stop"]')) return L("正在生成回复，请等待完成后再压缩", "A reply is being generated; wait for it to finish before compacting");
          var send = nearestByRect(anchorEl, '[data-testid="v4-composer-send"]');
          if (!send || send.disabled) return L("发送键当前不可用（可能正在生成回复）", "Send button is unavailable right now (a reply may be running)");
          var draft = "";
          try { draft = String(api.getText() || ""); } catch (e) { }
          if (draft.replace(/\s+/g, "")) return L("输入框有未发送草稿，请先发送或清空后再压缩", "The composer has an unsent draft; send or clear it before compacting");
          api.setText("/compact");
          send.click();
          return "";
        } catch (e) { FATAL.cptErr = String((e && e.stack) || e); return L("发送失败，请重试", "Send failed; please try again"); }
      }
      return L("未找到可用的提交通道（需 ZCode 桌面端）", "No available submit channel (ZCode desktop required)");
    }
    function onCompactClick(e) {
      if (inactive()) return;   // 停用实例的残留按钮（新代际清扫前的窗口期）无声失效
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("compactAction")) { closeCompactDlg(); return; }
      e.preventDefault();
      e.stopPropagation();   // 弹层内点击不外泄（Radix/宿主不响应这次 click）
      openCompactDlg(e.currentTarget);
    }
    /* ---------- v361 重置卡事件触发软强刷：窗口恢复可见（最小化/遮挡切回）即拉新 ----------
     * 悬停徽标的查看即拉新在 01 分片 showRstTip 入口，同一 quota-poke action；主进程
     * pokeReset 自带 30s 防抖、inFlight 与 auth 冻结守卫，多窗口各自上报只在主进程收敛。
     * 徽标关闭（reset_badge_enabled=false）时不发——独立链已停，无需唤醒。 */
    listenGlobal(document, "visibilitychange", function () {
      if (inactive() || !state.resetBadge) return;
      if (document.visibilityState === "visible") pluginRequest("quota-poke");
    });

