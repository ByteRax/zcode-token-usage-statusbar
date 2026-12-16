      /* ---------- 次级页：设置 ---------- */
      function settingsVals() {
        var snap = S.snaps.settings;
        return snap && snap.data && snap.data.config ? snap.data.config : {};
      }
      /* 数据源中心的显示顺序：挂载按登记表顺序给（金十数据、同花顺金融数据排在末段），呈现顺序在这里调。
       * 2026-12-13 用户指定：金十数据排在腾讯财经前面；同花顺金融数据紧跟金十数据（原先垫底、在两个未准入源之后，
       * 用户反馈在设置项里找不到）。只挪点名的源，其余保持来料顺序——登记表以后新增源不用改这里。
       * ⚙ 面板的同名列表另有自己的顺序（05-market-settings 分片的 ZU_MKT_SOURCES：金十第一、同花顺第二）。 */
      var SETTINGS_SOURCE_MOVES = [["jin10", "tencent"], ["hithink", "tencent"]];
      function settingsProviders() {
        var snap = S.snaps.settings;
        var out = snap && snap.data && Array.isArray(snap.data.providers) ? snap.data.providers.slice() : [];
        SETTINGS_SOURCE_MOVES.forEach(function (mv) {
          var from = -1, before = -1;
          out.forEach(function (p, i) {
            if (!p) return;
            if (from < 0 && p.id === mv[0]) from = i;
            if (before < 0 && p.id === mv[1]) before = i;
          });
          if (from < 0 || before < 0 || from === before - 1) return;   // 缺任一端、或已紧挨在前面：不动
          var row = out.splice(from, 1)[0];
          before = -1;
          out.forEach(function (p, i) { if (before < 0 && p && p.id === mv[1]) before = i; });
          out.splice(before, 0, row);
        });
        return out;
      }
      function setRow(label, desc, ctl) {
        var r = el("div", "form-row");
        var left = el("div", "grow");
        left.appendChild(el("div", null, label));
        if (desc) left.appendChild(el("div", "small muted", desc));
        r.appendChild(left);
        r.appendChild(ctl);
        return r;
      }
      // run 省略＝只读展示的开关（通道未接通等）：不挂点击处理，配合 disableWithReason 写明原因——不留点了没反应的开关
      function makeSwitch(on, label, run, key) {
        var b = el("button", "switch" + (on ? " on" : ""));
        b.setAttribute("type", "button");
        b.setAttribute("role", "switch");
        b.setAttribute("aria-checked", on ? "true" : "false");
        b.setAttribute("aria-label", label);
        b.setAttribute("data-pkey", key);
        if (run) b.addEventListener("click", run);
        return b;
      }
      function renderSettings(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        var head = el("div", "flex");
        head.appendChild(el("h2", "grow", t("setTitle")));
        var diag = el("button", "outline", t("diagEntry") + " ›");
        diag.setAttribute("type", "button");
        pkey(diag, "set-diag");
        diag.addEventListener("click", function () { gotoSecondary("diagnostics"); });
        head.appendChild(diag);
        page.appendChild(head);
        var sSnap0 = S.snaps.settings;
        if (sSnap0 && sSnap0.data && sSnap0.data.corrupt === true) {
          var corruptNote = el("div", "banner");
          corruptNote.textContent = t("corruptNote");   // 配置损坏已按默认运行，如实提示（I）
          page.appendChild(corruptNote);
        }
        var vals = settingsVals();
        var off = S.module && S.module.enabled === false;
        // 显示与交互
        page.appendChild(el("h3", null, t("grpDisplay")));
        page.appendChild(setRow(t("setEnabled"), t("setEnabledD"),
          makeSwitch(!(off), t("setEnabled"), function () {
            void doAction({ action: "settings.update", values: { market_enabled: !!(off) } });
          }, "set-enabled")));
        // Chip 模式
        var chipModes = (S.snaps.settings && S.snaps.settings.data && S.snaps.settings.data.chipModes) || ["fixed", "compact", "detail", "hidden"];
        // multi（LF-101/LK-12，容量 3、溢出 +N）：挂载清单未带时视图补上，紧随 detail 之后；
        // 旧挂载收到 multi 会按非法枚举归一回 detail（LK-01 过渡行为），不整份重置
        if (chipModes.indexOf("multi") < 0) {
          var mi = chipModes.indexOf("detail");
          chipModes.splice(mi >= 0 ? mi + 1 : chipModes.length, 0, "multi");
        }
        var sel1 = el("select");
        sel1.setAttribute("aria-label", t("setChipMode"));
        pkey(sel1, "set-chip-mode");
        chipModes.forEach(function (m) {
          var o = el("option", null, t("chip_" + m) !== "chip_" + m ? t("chip_" + m) : m);
          o.value = m;
          if (vals.market_chip_mode === m) o.selected = true;
          sel1.appendChild(o);
        });
        sel1.addEventListener("change", function () {
          void doAction({ action: "settings.update", values: { market_chip_mode: sel1.value } });
        });
        page.appendChild(setRow(t("setChipMode"), null, sel1));
        // Chip 启用开关 + 芯片品种（芯片设置四档与品种，I）
        page.appendChild(setRow(t("chipEnable"), null,
          makeSwitch(vals.market_chip_enabled !== false, t("chipEnable"), function () {
            void doAction({ action: "settings.update", values: { market_chip_enabled: !(vals.market_chip_enabled !== false) } });
          }, "set-chip-enabled")));
        var chipSel = el("select");
        chipSel.setAttribute("aria-label", t("setChipAsset"));
        pkey(chipSel, "set-chip-asset");
        var chipIds = [];
        var named = {};
        // 选项与浮层面板同一条来源：挂载在 settings 快照里给好的 chipChoices（自选顺序＋当前品种；name 是双语名、symbol 是代码）。
        // 不从自选页的快照推——设置页不拉自选分节（没进过自选页就没有它），而自选页上次回的还是筛选、排序后的子集：
        // 2026-12-12 真机上这里只剩当前品种一项，浮层面板却列着整个自选。
        var choices0 = sSnap0 && sSnap0.data && Array.isArray(sSnap0.data.chipChoices) ? sSnap0.data.chipChoices : null;
        if (choices0) {
          choices0.forEach(function (c) {
            if (!c || typeof c.id !== "string" || !c.id || named[c.id]) return;
            named[c.id] = { name: c.name, symbol: c.symbol };
            chipIds.push(c.id);
          });
        } else {
          // 旧挂载（settings 快照里还没有 chipChoices）：沿用旧的推导——自选页的行，叫不出名字的到行情列表里找
          var wRows0 = S.snaps.watch && S.snaps.watch.data && Array.isArray(S.snaps.watch.data.items) ? S.snaps.watch.data.items : [];
          var mRows0 = S.snaps.market && S.snaps.market.data && Array.isArray(S.snaps.market.data.items) ? S.snaps.market.data.items : [];
          wRows0.forEach(function (r) { named[r.instrumentId] = r; });
          mRows0.forEach(function (r) { if (!named[r.instrumentId]) named[r.instrumentId] = r; });
          wRows0.forEach(function (r) { chipIds.push(r.instrumentId); });
        }
        if (vals.market_chip_instrument && chipIds.indexOf(vals.market_chip_instrument) < 0) chipIds.unshift(vals.market_chip_instrument);
        // 选项写资产名（＋代码），不写内部 id；叫不出名字（不在任何已加载列表里）才如实显示 id
        chipIds.forEach(function (cid) {
          var nr = named[cid], nl = nr ? rowLabel(nr) : "";
          var o = el("option", null, nl ? nl + (nr.symbol && nr.symbol !== nl ? " " + nr.symbol : "") : cid);
          o.value = cid;
          if (vals.market_chip_instrument === cid) o.selected = true;
          chipSel.appendChild(o);
        });
        chipSel.addEventListener("change", function () {
          void doAction({ action: "settings.update", values: { market_chip_instrument: chipSel.value } });
        });
        page.appendChild(setRow(t("setChipAsset"), null, chipSel));
        // 芯片模板（LF-101）：≤120；白名单外的 {…} 片段保存时删除——输入时即预览将删除的片段（与挂载归一同口径）
        var tplIn = el("input");
        tplIn.setAttribute("type", "text");
        tplIn.setAttribute("maxlength", "120");
        tplIn.setAttribute("placeholder", "{name} {price} {changePercent}");
        tplIn.setAttribute("aria-label", t("setChipTemplate"));
        tplIn.setAttribute("spellcheck", "false");
        pkey(tplIn, "set-chip-template");
        tplIn.style.width = "260px";
        tplIn.value = String(vals.market_chip_template == null ? "" : vals.market_chip_template);
        var tplNote = el("div", "small muted");
        tplNote.hidden = true;
        tplNote.style.flexBasis = "100%";
        tplIn.addEventListener("input", function () {
          var dropped = chipTplDropped(tplIn.value);
          tplNote.hidden = !dropped.length;
          tplNote.textContent = dropped.length ? tf("chipTplDrop", dropped.join(" ")) : "";
        });
        tplIn.addEventListener("change", function () {
          void doAction({ action: "settings.update", values: { market_chip_template: chipTplSanitize(tplIn.value) } });
        });
        var tplRow = setRow(t("setChipTemplate"), t("setChipTemplateD"), tplIn);
        tplRow.appendChild(tplNote);
        page.appendChild(tplRow);
        // 芯片持仓盈亏摘要开关（LF-104）：隐私开时金额本就遮蔽——开关禁用并带原因，不留点了没反应的档
        var pnlOn = vals.market_chip_portfolio_summary === true;
        var pnlSw = makeSwitch(pnlOn, t("setPnlSummary"), function () {
          void doAction({ action: "settings.update", values: { market_chip_portfolio_summary: !pnlOn } });
        }, "set-pnl-summary");
        if (privacyOn()) disableWithReason(pnlSw, t("pnlPrivacyLock"), "set-pnl-summary");
        page.appendChild(setRow(t("setPnlSummary"), null, pnlSw));
        // 涨跌配色（回执驱动：等快照回读才切 UI）；neutral（LF-103）＝涨跌不着色、热力图中性梯度
        var colorCtl = el("span", "flex");
        [["cn", t("colorCn")], ["intl", t("colorIntl")], ["neutral", t("colorNeutral")]].forEach(function (pair) {
          var b = el("button", pair[0] === S.colorMode ? "sel" : "", pair[1]);
          b.setAttribute("type", "button");
          b.setAttribute("aria-pressed", S.colorMode === pair[0] ? "true" : "false");
          pkey(b, "set-color:" + pair[0]);
          b.addEventListener("click", function () {
            void doAction({ action: "settings.update", values: { market_color_mode: pair[0] } });
          });
          colorCtl.appendChild(b);
        });
        page.appendChild(setRow(t("setColor"), null, colorCtl));
        // 刷新间隔
        var num = el("input");
        num.setAttribute("type", "number");
        num.setAttribute("aria-label", t("setRefresh"));
        pkey(num, "set-refresh");
        num.style.width = "90px";
        num.value = String(finite(vals.market_refresh_base_seconds) ? vals.market_refresh_base_seconds : 30);
        num.addEventListener("change", function () {
          var v = Math.max(30, Math.min(120, Math.round(Number(num.value) || 30)));
          void doAction({ action: "settings.update", values: { market_refresh_base_seconds: v } });
        });
        page.appendChild(setRow(t("setRefresh"), t("setRefreshD"), num));
        // 数据源中心
        page.appendChild(el("h3", null, t("grpSources")));
        var provs = settingsProviders();
        if (!provs.length) {
          // 设置分节失败 → 显示原因；没失败才是加载中（不留永远的「加载中…」）
          var sErr = S.snaps.settings;
          page.appendChild(el("div", "empty", sErr && sErr.ok === false && sErr.error ? errText(sErr.error) : t("loading")));
        }
        provs.forEach(function (p) {
          page.appendChild(providerRow(p));
        });
        // 预警
        page.appendChild(el("h3", null, t("grpAlertsSet")));
        var a = S.snaps.alerts && S.snaps.alerts.data && S.snaps.alerts.data.settings
          ? S.snaps.alerts.data.settings : null;
        page.appendChild(setRow(t("setAlertOn"), a && a.enabled ? "" : t("alertOffNote"),   // 开着时不再写「默认关闭」
          makeSwitch(!!(a && a.enabled), t("setAlertOn"), function () {
            void doAction({ action: "alert.settings", enabled: !(a && a.enabled) });
          }, "set-alert-on")));
        var qIn = el("input");
        qIn.setAttribute("aria-label", t("setQuiet"));
        pkey(qIn, "set-quiet");
        qIn.style.width = "90px";
        qIn.value = a ? (a.quietStart || "—") + " – " + (a.quietEnd || "—") : "—";
        qIn.setAttribute("readonly", "");
        page.appendChild(setRow(t("setQuiet"), null, qIn));
        var cdIn = el("input");
        cdIn.setAttribute("type", "number");
        cdIn.setAttribute("aria-label", t("setCooldown"));
        pkey(cdIn, "set-cooldown");
        cdIn.style.width = "80px";
        cdIn.value = a && finite(a.defaultCooldownMin) ? String(a.defaultCooldownMin) : "";
        cdIn.addEventListener("change", function () {
          var v = Math.max(1, Math.min(1440, Math.round(Number(cdIn.value) || 15)));
          void doAction({ action: "alert.settings", defaultCooldownMin: v });
        });
        page.appendChild(setRow(t("setCooldown"), null, cdIn));
        // 维护
        page.appendChild(el("h3", null, t("grpDanger")));
        var resetCtl = el("span", "flex wrap");
        var chk = el("input");
        chk.setAttribute("type", "checkbox");
        chk.checked = S.confirmReset;
        chk.setAttribute("aria-label", t("resetConfirm"));
        pkey(chk, "set-reset-confirm");
        chk.addEventListener("change", function () { S.confirmReset = !!chk.checked; render(); });
        resetCtl.appendChild(chk);
        var lbl = el("label", "small muted", t("resetConfirm"));
        lbl.setAttribute("for", chk.getAttribute("aria-label"));
        resetCtl.appendChild(lbl);
        var resetBtn = el("button", "outline", t("setReset"));
        resetBtn.setAttribute("type", "button");
        pkey(resetBtn, "set-reset");
        if (!S.confirmReset) disableWithReason(resetBtn, t("resetNeed"), "reset");
        else resetBtn.addEventListener("click", function () {
          void doAction({ action: "settings.reset", confirm: true }).then(function (res) {
            if (res && res.ok) showToast(t("saved"));
          });
        });
        resetCtl.appendChild(resetBtn);
        page.appendChild(setRow(t("setReset"), null, resetCtl));
        var cacheCtl = el("span", "flex");
        var cchk = el("input");
        cchk.setAttribute("type", "checkbox");
        cchk.checked = S.confirmCacheKeepGood;
        cchk.setAttribute("aria-label", t("cacheConfirm"));
        pkey(cchk, "set-cache-confirm");
        cchk.addEventListener("change", function () { S.confirmCacheKeepGood = !!cchk.checked; render(); });
        cacheCtl.appendChild(cchk);
        cacheCtl.appendChild(el("label", "small muted", t("cacheConfirm")));
        var cbtn = el("button", "outline", t("setCache"));
        cbtn.setAttribute("type", "button");
        pkey(cbtn, "set-cache");
        cbtn.addEventListener("click", function () {
          void doAction({ action: "cache.clear", confirm: true }).then(function (res) {
            if (res && res.ok) showToast(t("cacheCleared"));
          });
        });
        cacheCtl.appendChild(cbtn);
        page.appendChild(setRow(t("setCache"), null, cacheCtl));
        // 自定义资产列表与移除（I）
        var sData = S.snaps.settings && S.snaps.settings.data;
        var customs = sData && Array.isArray(sData.customInstruments) ? sData.customInstruments : [];
        if (customs.length) {
          page.appendChild(el("h3", null, t("customList") + " · " + customs.length));
          customs.forEach(function (ci) {
            var r = el("div", "form-row");
            r.appendChild(el("span", "grow", nameOf(ci.name, S.locale) || ci.id));
            r.appendChild(el("span", "small muted mono", (ci.providerIds || []).join("/")));
            var rm = el("button", "outline", t("customRemove"));
            rm.setAttribute("type", "button");
            rm.setAttribute("data-tool", "custom-remove");
            rm.setAttribute("data-custom-id", ci.id || "");
            pkey(rm, "custom-remove:" + (ci.id || ""));
            rm.addEventListener("click", function () {
              void doAction({ action: "instrument.custom.remove", id: ci.id });
            });
            r.appendChild(rm);
            page.appendChild(r);
          });
        }
        var legacy = S.snaps.settings && S.snaps.settings.data && S.snaps.settings.data.legacy;
        if (legacy && (legacy.configPresent || legacy.credentialPresent)) {
          page.appendChild(el("div", "small muted", t("legacyNote")));
        }
        content.appendChild(page);
        S.settingsRef = page;
      }
      function rightsText(code) {   // 分类码 → 人话；词典没收录的码照原样显示（新分类上线不至于露出空位）
        var c = code || "unknown", k = "rights_" + c;
        return t(k) !== k ? t(k) : c;
      }
      function capText(code) {   // 能力码 → 人话（同 rightsText：词典没收录的码照原样显示，新能力上线不至于露出空位）
        var k = "cap_" + code;
        return t(k) !== k ? t(k) : String(code);
      }
      /* 凭据形状门：与 ⚙ 面板（05-market-settings 分片）、挂载 credential.set／凭据请求文件、主进程域 market-credential-write
       * 同一口径。2026-12-13 从 256 放宽到 4096：同花顺 API Key 是约 900 字符的 JWE（真机输入框里 930），旧上限让「保存」一直灰着。
       * 同日补字符门：首尾空白去掉后只含可见 ASCII（0x21–0x7E，无空格）——凭据要放进 HTTP 请求头，中文、全角、空格、换行
       * 发不出去；只查长度会把一段中文备注当凭据收下，之后每次请求都报含糊的「网络异常」。 */
      var CRED_TOKEN_MIN = 8, CRED_TOKEN_MAX = 4096;
      var CRED_TOKEN_RE = /^[\x21-\x7e]+$/;
      /* 需凭据的源的「如何设置」官方页：与 ⚙ 面板 05-market-settings 分片的 ZU_MKT_HELP_URLS 同表（两表一致由
       * [V4-CRED-HELP] 锁定），全写死——不读任何来自状态的地址；标题走词典 credHelp_<源>。 */
      var CRED_HELP_URLS = {
        jin10: "https://mcp.jin10.com/app/",   // 金十＝开放平台自助申请页
        hithink: "https://fuyao.aicubes.cn/admin/",   // 同花顺＝API Key 管理页
        tickflow: "https://tickflow.org/dashboard/keys/",   // TickFlow＝控制台的 API Key 管理页
        finnhub: "https://finnhub.io/dashboard",   // Finnhub＝控制台（API Key 在这里）
      };
      function providerRow(p) {
        var left = el("div", "grow");
        left.appendChild(el("div", null, sourceName(p.id)));
        var note = el("div", "small muted");
        var gate = p.gateReason;
        var active = !!p.enabled && p.registered !== false;
        if (gate) note.textContent = tf("provGate", t("gate_" + gate) !== "gate_" + gate ? t("gate_" + gate) : gate);
        else note.textContent = active ? t("provEnabled") : t("provOff");
        note.textContent += " · " + (p.consentRecorded === true ? t("consentOk") : t("consentNo"));   // 同意记录可读说明（I）
        note.textContent += " · " + t("attributionLabel") + " " + (p.attribution || sourceName(p.id)) +
          " · " + t("rightsLabel") + " " + rightsText(p.rights);
        left.appendChild(note);
        // 能力标签
        if (Array.isArray(p.capabilities) && p.capabilities.length) {
          var caps = el("div");
          p.capabilities.slice(0, 6).forEach(function (c) {
            var b = el("span", "badge", capText(c));
            b.title = c;   // 悬停看原始能力码（对照诊断页与契约用）
            caps.appendChild(b);
          });
          left.appendChild(caps);
        }
        var row = el("div", "form-row");
        row.appendChild(left);
        // 准入徽标
        row.appendChild(el("span", "badge " + (p.admission === "APPROVED" ? "badge-ok" : "badge-err"),
          p.admission === "APPROVED" ? t("provAdmission") : t("provBlocked")));
        // 凭据（credentialMode 非 none 才显示；只写不读，Token 不回显，只有 credentialSet 布尔 —— I）
        var credHint = null;   // 草稿不过关的原因直接写在这一行下面（灰色「保存」的原因只有悬停才看得到）
        if (p.credentialMode !== "none") {
          var cred = el("span", "flex");
          cred.appendChild(el("span", "tiny muted", p.credentialSet ? t("credSet") : t("credUnset")));
          var pw = el("input");
          pw.setAttribute("type", "password");
          pw.setAttribute("placeholder", t("credPh"));
          pw.setAttribute("aria-label", tf("credFor", sourceName(p.id)));
          pw.setAttribute("data-pkey", "cred:" + p.id);
          pw.style.width = "150px";
          if (S.credDraft[p.id]) pw.value = S.credDraft[p.id];
          pw.addEventListener("input", function () { S.credDraft[p.id] = pw.value; syncSave(); });
          cred.appendChild(pw);
          // 「如何设置」排在「保存」前面（2026-12-13 用户指定）；只开表里写死的官方页，链接经 openExternal（契约 §7.6）
          if (Object.prototype.hasOwnProperty.call(CRED_HELP_URLS, p.id)) {
            var helpB = el("button", null, t("credHelp"));
            helpB.setAttribute("type", "button");
            helpB.title = t("credHelp_" + p.id);
            pkey(helpB, "cred-help:" + p.id);
            (function (url) {
              helpB.addEventListener("click", function () {
                if (window.zcode && typeof window.zcode.openExternal === "function") window.zcode.openExternal({ href: url });
              });
            })(CRED_HELP_URLS[p.id]);
            cred.appendChild(helpB);
          }
          var saveB = el("button", null, t("credSave"));
          saveB.setAttribute("type", "button");
          pkey(saveB, "cred-save:" + p.id);
          // 长度门与字符门随输入走（V3 不变量：渲染时判一次会让按钮永远停在初始禁用态，必须 input 时重判）；首尾空白先去掉
          credHint = el("div", "small cred-hint");
          credHint.hidden = true;
          var syncSave = function () {
            var tok = (pw.value || "").trim();
            var lenOk = tok.length >= CRED_TOKEN_MIN && tok.length <= CRED_TOKEN_MAX;
            var why = !lenOk ? t("credLen") : CRED_TOKEN_RE.test(tok) ? "" : t("credChars");
            credHint.hidden = !tok || !why;   // 空草稿不写原因（每行刚渲染时输入框都是空的；「保存」照旧禁用）
            credHint.textContent = credHint.hidden ? "" : why;
            if (why) disableWithReason(saveB, why, "cred:" + p.id);
            else enableNoReason(saveB);
          };
          saveB.addEventListener("click", function () {
            // 上限是拒收线不是截断线（按钮平时跟着输入禁用；这里兜住输入框被程序化改值、没经过 input 事件的路径）
            var tok = (pw.value || "").trim();
            if (tok.length < CRED_TOKEN_MIN || tok.length > CRED_TOKEN_MAX) { showToast(t("credLen")); return; }
            if (!CRED_TOKEN_RE.test(tok)) { showToast(t("credChars")); return; }
            S.ui.providerBusy[p.id] = true;
            disableWithReason(saveB, t("credSaving"), "cred:" + p.id);
            void doAction({ action: "credential.set", providerId: p.id, token: tok }).then(function (res) {
              S.ui.providerBusy[p.id] = false;
              if (res && res.ok) { S.credDraft[p.id] = ""; showToast(t("credSaved")); }
              syncSave();
            });
          });
          syncSave();
          cred.appendChild(saveB);
          var clearB = el("button", null, t("credClear"));
          clearB.setAttribute("type", "button");
          pkey(clearB, "cred-clear:" + p.id);
          clearB.addEventListener("click", function () {
            void doAction({ action: "credential.clear", providerId: p.id }).then(function (res) {
              if (res && res.ok) showToast(t("credCleared"));
            });
          });
          cred.appendChild(clearB);
          row.appendChild(cred);
        }
        // 启用开关（BLOCKED 禁用；未生效只说明原因，点了也以回执为准）
        var sw = makeSwitch(!!p.enabled, sourceName(p.id), function () {
          if (p.admission !== "APPROVED") return;
          void doAction({ action: "provider.set", providerId: p.id, enabled: !p.enabled });
        }, "provider-enabled:" + p.id);
        if (p.admission !== "APPROVED") {
          disableWithReason(sw, tf("provGate", t("gate_" + (gate || "admission")) !== "gate_" + (gate || "admission") ? t("gate_" + (gate || "admission")) : t("gate_admission")), "prov:" + p.id);
        }
        row.appendChild(sw);
        if (credHint) row.appendChild(credHint);
        return row;
      }
      function gotoSecondary(page) {
        S.page = page;
        closeOverlays();
        renderNav();
        render();
        refreshVisible();
        sendVisibility();
      }

      /* ---------- 次级页：诊断 ---------- */
      function renderDiagnostics(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        var head = el("div", "flex");
        head.appendChild(el("h2", "grow", t("diagTitle")));
        var back = el("button", "outline", t("backSettings"));
        back.setAttribute("type", "button");
        pkey(back, "diag-back");
        back.addEventListener("click", function () { gotoSecondary("settings"); });
        head.appendChild(back);
        page.appendChild(head);
        var snap = S.snaps.diagnostics;
        if (!snap || !snap.data) {
          page.appendChild(el("div", "empty", snap && snap.error ? errText(snap.error) : t("diagEmpty")));
          content.appendChild(page);
          return;
        }
        var d = snap.data;
        function kv(label, value) {
          var r = el("div", "form-row");
          r.appendChild(el("span", "grow", label));
          r.appendChild(el("span", "small muted num", String(value)));
          return r;
        }
        // 码 → 人话：词典没收录的码原样显示（与来源行的权限分类同一口径，契约 §7 规则 16）
        function codeText(prefix, code) { var k = prefix + String(code || "").replace(/-/g, "_"); return t(k) !== k ? t(k) : String(code || ""); }
        // 挂载诊断计数的键：固定码走词典；配置项的键（market_*）说成「配置项 ×」；其余原样
        function mountCountText(k) { var key = String(k); var word = codeText("dc_", key); return word !== key ? word : (key.indexOf("market_") === 0 ? tf("dcConfigKey", key) : key); }
        // 挂载的说明行：定式（module=／engine=／engine-dir=／triggers=／diag k×v）走词典，其余原样；
        // 与结构化行重复的（模块、引擎、挂载计数）在结构化字段存在时不再显示第二遍
        function noteText(n) {
          var m = /^module=([^ ]*)(?: reason=(.*))?$/.exec(n);
          if (m) return d.module ? "" : tf("noteModule", codeText("mst_", m[1]) + (m[2] ? " · " + codeText("mr_", m[2]) : ""));
          m = /^engine=([A-Za-z-]+)(?:\/([A-Za-z-]+))?(?: reason=(.*))?$/.exec(n);
          if (m) return d.engine ? "" : tf("noteEngine", m[2] ? codeText("role_", m[1]) + "／" + codeText("es_", m[2]) + (m[3] ? " · " + codeText("mr_", m[3]) : "") : codeText("es_", m[1]));
          m = /^engine-dir=(.+)$/.exec(n);
          if (m) return tf("noteEngineDir", codeText("mr_", m[1]));
          if (/^engine-load-failed\b/.test(n)) return t("noteEngineLoadFailed");
          m = /^triggers=(.*)$/.exec(n);
          if (m) return tf("noteTriggers", m[1] ? m[1].split(",").map(function (x) { return codeText("trg_", x); }).join(isZh(S.locale) ? "、" : ", ") : t("trg_none"));
          m = /^diag (\S+)×(\d+)$/.exec(n);
          if (m) return d.counts ? "" : tf("noteDiag", mountCountText(m[1]) + "×" + m[2]);
          return codeText("note_", n);
        }
        var mod = d.module || {};
        page.appendChild(kv(t("diagModule"), codeText("mst_", mod.state || "—") + (mod.reason ? " · " + codeText("mr_", mod.reason) : "")));
        var eng = d.engine || {};
        var engVerdict = eng.role === "none" ? verdictText(eng.reason) : "";   // 环境结论：不写「启动失败 · 代际 0」，那像一次没起成（main 957 移植）
        page.appendChild(kv(t("diagEngine"), codeText("role_", eng.role || "none") + " · " + (engVerdict ||
          codeText("es_", eng.status || "—") +
          (finite(eng.generation) ? " · " + t("gen") + " " + eng.generation : "")) + (eng.reason ? " · " + codeText("mr_", eng.reason) : "")));
        if (d.health) {
          var h = d.health;
          var routes = h.routes || {};
          var routeKeys = Object.keys(routes);
          routeKeys.forEach(function (k) {   // 一个能力一行：能力名与数据源名都走词典
            page.appendChild(kv(t("diagRoutes") + " · " + capText(k), (Array.isArray(routes[k]) ? routes[k] : []).map(sourceName).join(" / ")));
          });
          (Array.isArray(h.providers) ? h.providers : []).forEach(function (p) {
            var c = p.circuit || {}, b = p.budget || {};
            var line = el("div", "form-row");
            var left = el("div", "grow");
            left.appendChild(el("div", null, sourceName(p.id)));
            left.appendChild(el("div", "small muted",
              (p.admission === "APPROVED" ? t("provAdmission") : t("provBlocked")) +
              (p.gateReason ? " · " + gateText(p.gateReason) : "")));
            line.appendChild(left);
            var circuitText = t("circuit") + " " + circuitStateText(c.state);
            if (c.state === "open" && finite(c.openUntil)) circuitText += " " + tf("openUntil", fmtTime(c.openUntil));   // 熔断打开至 …（I）
            circuitText += " · " + t("budget") + " " + (finite(b.used) ? b.used : "—") + "/" + (finite(b.limit) ? b.limit : "—");
            line.appendChild(el("span", "small muted num", circuitText));
            var probe = el("button", "outline", t("probeBtn"));
            probe.setAttribute("type", "button");
            probe.setAttribute("data-probe-btn", "1");
            pkey(probe, "probe:" + p.id);
            if (p.admission !== "APPROVED") {
              probe.disabled = true;
              probe.removeAttribute("data-probe-btn");   // BLOCKED 源不参与冷却倒计时
              probe.title = t("probeBlocked");
            } else {
              var probeRem = probeRemainSec(p.id);   // 冷却中：禁用并直接写倒计时（不等下一秒的 tick）
              if (probeRem > 0) { probe.disabled = true; probe.setAttribute("data-probe-cd", "1"); probe.textContent = tf("probeCool", probeRem); }
              probe.addEventListener("click", function () {
                if (probe.disabled) return;   // 冷却中的按钮不重复发探测
                probe.disabled = true;
                probe.setAttribute("data-probe-cd", "1");
                S.probeUntil[p.id] = Date.now() + PROBE_COOLDOWN_MS;   // 60 秒用户显式冷却，按源记（契约 §4 probe）
                updateProbeLabels();
                void callTool("market_action", { action: "probe", providerId: p.id, capability: "quote.latest" }).then(function (raw) {
                  var res = parseRes(raw);
                  showToast(res && res.ok ? t("probeOk") : (res && res.error ? errText(res.error) : t("probeFail")));
                }).catch(function () {   // 桥被拒：同样给回执提示（冷却照常，由倒计时恢复）
                  showToast(errText({ code: "bridge" }));
                });
              });
            }
            line.appendChild(probe);
            page.appendChild(line);
          });
          var cnt = h.counters || {};
          page.appendChild(kv(t("diagCounters"),
            t("cnt_queries") + " " + (finite(cnt.queries) ? cnt.queries : "—") +
            " · " + t("cnt_upstream") + " " + (finite(cnt.upstreamRequests) ? cnt.upstreamRequests : "—") +
            " · " + t("cnt_cache") + " " + (finite(cnt.cacheHits) ? cnt.cacheHits : "—") +
            " · " + t("cnt_fail") + " " + (finite(cnt.failures) ? cnt.failures : "—")));
          var lat = h.latency || {};
          page.appendChild(kv(t("diagLatency"),
            t("p50") + " " + (lat.p50Ms == null ? t("noSample") : fmtNum(lat.p50Ms, 0) + "ms") +
            " · " + t("p95") + " " + (lat.p95Ms == null ? t("noSample") : fmtNum(lat.p95Ms, 0) + "ms")));
          if (finite(h.uptimeMs)) page.appendChild(kv(t("uptime"), fmtNum(h.uptimeMs / 1000, 0) + "s"));   // 运行时长（I）
        }
        var cfg = d.config || {};
        page.appendChild(kv(t("diagConfig"), t("rev") + " " + (finite(cfg.revision) ? cfg.revision : "—") +
          (cfg.corrupt ? " · " + t("diagCorrupt") : "")));
        var plat = d.platform || {};
        page.appendChild(kv(t("diagPlatform"), codeText("os_", plat.os || "—") + " · " + codeText("ek_", plat.endpointKind || "—")));
        // 挂载诊断计数逐行显示（脱敏，I）
        var counts = d.counts || {};
        Object.keys(counts).forEach(function (k) {
          page.appendChild(kv(t("diagMountCounts") + " · " + mountCountText(k), String(counts[k])));
        });
        (Array.isArray(d.notes) ? d.notes : []).forEach(function (n) {
          var text = noteText(String(n));
          if (text) page.appendChild(el("div", "small muted", text));
        });
        content.appendChild(page);
      }

