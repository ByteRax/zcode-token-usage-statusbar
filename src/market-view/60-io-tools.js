      /* ---------- 自选导入 / 导出（预览 token 5 分钟；token-expired 提示重新预览 —— G/R22） ---------- */
      function openImportDialog() {
        var body = el("div");
        var ta = el("textarea");
        ta.setAttribute("placeholder", t("importPh"));
        ta.setAttribute("aria-label", t("importTitle"));
        ta.setAttribute("data-pkey", "import-json");
        ta.value = S.importDraft.json || "";
        body.appendChild(ta);
        var summary = el("div", "small muted");
        summary.style.margin = "8px 0";
        body.appendChild(summary);
        var actions = el("div", "flex");
        actions.appendChild(el("div", "grow"));
        var preview = el("button", "outline", t("importPreview"));
        preview.setAttribute("type", "button");
        pkey(preview, "import-preview");
        var confirm = el("button", "primary", t("importConfirm"));
        confirm.setAttribute("type", "button");
        pkey(confirm, "import-confirm");
        disableWithReason(confirm, t("importNeedPreview"), "import-confirm");   // 预览通过前不可确认，原因可被读屏读到
        preview.addEventListener("click", function () {
          var json = ta.value || "";
          void callTool("market_action", { action: "watch.import.preview", json: json.slice(0, 64 * 1024) }).then(function (raw) {
            var res = parseRes(raw);
            if (!res || res.ok === false) {
              summary.textContent = res && res.error ? errText(res.error) : t("importBad");
              S.importDraft = { json: json, token: null, summary: null };
              disableWithReason(confirm, t("importNeedPreview"), "import-confirm");
              return;
            }
            var s = res.data && res.data.summary ? res.data.summary : {};
            var counts = {
              unknown: Array.isArray(s.unknownIds) ? s.unknownIds.length : (s.unknownIds || 0),   // 挂载回数组；夹具可能给数字
              rejected: Array.isArray(s.rejected) ? s.rejected.length : (s.rejected || 0),
            };
            summary.textContent = tf("importSummary", s.items || 0, s.highFreq || 0, s.groups || 0, counts.unknown, counts.rejected);
            if (Array.isArray(s.unknownIds) && s.unknownIds.length) {
              summary.appendChild(el("div", "tiny warn", t("importUnknown") + ": " + s.unknownIds.join(", ")));
            }
            if (Array.isArray(s.rejected) && s.rejected.length) {
              summary.appendChild(el("div", "tiny warn", t("importRejected") + ": " + s.rejected.join(", ")));
            }
            S.importDraft = { json: json, token: res.data ? res.data.token : null, summary: s };
            if (S.importDraft.token) enableNoReason(confirm);
            else disableWithReason(confirm, t("importNeedPreview"), "import-confirm");
          }).catch(function () {   // 桥被拒：与回执失败同一条降级——没有令牌就不能确认，摘要如实报通信失败
            summary.textContent = errText({ code: "bridge" });
            S.importDraft = { json: json, token: null, summary: null };
            disableWithReason(confirm, t("importNeedPreview"), "import-confirm");
          });
        });
        confirm.addEventListener("click", function () {
          var snap = S.snaps.watch;
          var rev = snap && snap.data ? snap.data.revision : 0;
          void doAction({
            action: "watch.import.confirm",
            token: S.importDraft.token,
            expectedRevision: finite(rev) ? rev : 0
          }).then(function (res) {
            if (res && res.ok) {
              S.importDraft = { json: "", token: null, summary: null };
              closeOverlays();
              showToast(t("importDone"));
            } else if (res && res.error && res.error.code === "invalid-input" && res.error.detail === "token-expired") {
              showToast(t("importTokenExpired"));
              S.importDraft = { json: ta.value || "", token: null, summary: null };
              disableWithReason(confirm, t("importTokenExpired"), "import-confirm");   // 令牌 5 分钟过期：提示重新预览
            }
          });
        });
        actions.appendChild(preview);
        actions.appendChild(confirm);
        body.appendChild(actions);
        openDialog(t("importTitle"), body);
      }
      function exportWatch() {
        void callTool("market_action", { action: "watch.export" }).then(function (raw) {
          var res = parseRes(raw);
          if (!res || res.ok === false || !res.data || !res.data.json) {
            showToast(t("exportEmpty"));
            return;
          }
          // 结果以文本框展示可复制（G）；downloadFile 作为既有便捷出口保留
          var body = el("div");
          var ta = el("textarea");
          ta.setAttribute("aria-label", t("exportTitle"));
          ta.setAttribute("data-pkey", "export-json");
          ta.value = res.data.json;
          body.appendChild(ta);
          var acts = el("div", "flex");
          acts.appendChild(el("span", "small muted", "rev " + (finite(res.data.revision) ? res.data.revision : "—")));
          acts.appendChild(el("div", "grow"));
          var copy = el("button", "outline", t("copyBtn"));
          copy.setAttribute("type", "button");
          pkey(copy, "export-copy");
          copy.addEventListener("click", function () {
            ta.focus();
            if (ta.setSelectionRange) ta.setSelectionRange(0, ta.value.length);
            var done = false;
            try { done = document.execCommand && document.execCommand("copy"); } catch (e) { done = false; }
            showToast(done ? t("copied") : t("exportDone"));
          });
          acts.appendChild(copy);
          body.appendChild(acts);
          openDialog(t("exportTitle"), body);
          if (window.zcode && typeof window.zcode.downloadFile === "function") {
            window.zcode.downloadFile({ name: "raxbox-market-watch.json", content: res.data.json, mediaType: "application/json" });
          }
        }).catch(function () {   // 桥被拒：如实提示，不静默无反应
          showToast(errText({ code: "bridge" }));
        });
      }

      /* ---------- 自选管理工具条（进入「管理」才出现；默认浏览态无常驻管理控件） ---------- */
      function manageTools() {
        var box = el("span", "row-manage");
        var done = el("button", null, t("manageDone"));
        done.setAttribute("type", "button");
        pkey(done, "manage-done");
        done.addEventListener("click", function () { S.watch.manage = false; S.watch.selected = {}; render(); });
        box.appendChild(done);
        // 批量编辑入口（PRODUCT §A「批量编辑」／R22 多选）：勾选行或「全选」→「批量操作」菜单
        var pickedIds = selectedIds();
        var pickable = currentRows() || [];
        var allOn = pickable.length > 0 && pickable.every(function (r) { return !!S.watch.selected[r.instrumentId]; });
        var selAll = el("button", null, allOn ? t("selectNone") : t("selectAll"));
        selAll.setAttribute("type", "button");
        selAll.setAttribute("data-tool", "select-all");
        selAll.setAttribute("data-pkey", "select-all");
        if (!pickable.length) disableWithReason(selAll, t("watchEmpty"), "select-all");
        else selAll.addEventListener("click", function () {
          S.watch.selected = {};
          if (!allOn) pickable.forEach(function (r) { S.watch.selected[r.instrumentId] = true; });
          render();
        });
        box.appendChild(selAll);
        var batch = el("button", null, pickedIds.length ? tf("batchMenuN", pickedIds.length) : t("batchSelect"));
        batch.setAttribute("type", "button");
        batch.setAttribute("data-tool", "batch");
        batch.setAttribute("data-pkey", "batch");
        batch.setAttribute("aria-haspopup", "menu");
        if (!pickedIds.length) disableWithReason(batch, t("batchNone"), "batch");
        else batch.addEventListener("click", function () { openBatchMenu(batch, pickedIds); });
        box.appendChild(batch);
        var ng = el("button", null, t("newGroup"));
        ng.setAttribute("type", "button");
        pkey(ng, "group-new");
        ng.addEventListener("click", openNewGroupDialog);
        box.appendChild(ng);
        // 当前分组的改名/删除（系统组 all 不可删；删除需确认 —— G）
        var gmeta = watchGroups().filter(function (g) { return g.id === S.watch.group; })[0] || null;
        if (gmeta && gmeta.id !== "all") {
          var rn = el("button", null, t("renameGroup"));
          rn.setAttribute("type", "button");
          pkey(rn, "group-rename");
          rn.addEventListener("click", function () { openRenameGroupDialog(gmeta); });
          box.appendChild(rn);
          var dg = el("button", null, t("deleteGroup"));
          dg.setAttribute("type", "button");
          pkey(dg, "group-delete");
          dg.addEventListener("click", function () { openDeleteGroupDialog(gmeta); });
          box.appendChild(dg);
        }
        var imp = el("button", null, t("importJson"));
        imp.setAttribute("type", "button");
        pkey(imp, "import-json");
        imp.addEventListener("click", openImportDialog);
        box.appendChild(imp);
        var exp = el("button", null, t("exportJson"));
        exp.setAttribute("type", "button");
        pkey(exp, "export-json");
        exp.addEventListener("click", exportWatch);
        box.appendChild(exp);
        return box;
      }
      // 已勾选且仍在当前列表里的资产（按列表顺序）；被别处移走的 id 自然失效
      function selectedIds() {
        var rows = currentRows() || [];
        return rows.map(function (r) { return r.instrumentId; }).filter(function (id) { return !!S.watch.selected[id]; });
      }
      // 批量操作菜单：不适用的项禁用并写明原因；可用项各自走挂载的原子批量动作 watch.batch（一次写入、revision 只 +1）
      function openBatchMenu(anchor, ids) {
        var byId = {};
        (currentRows() || []).forEach(function (r) { byId[r.instrumentId] = r; });
        var rows = ids.map(function (id) { return byId[id]; }).filter(Boolean);
        var hfMax = watchLimits().highFreqMax;
        var unpinned = rows.filter(function (r) { return !r.highFreq; }).length;
        var hfFull = !finite(hfMax) || watchHfCount() + unpinned > hfMax;
        var items = [
          { label: tf("removeSelectedN", ids.length), run: function () { confirmBatchRemove(ids); } }
        ];
        var groups = watchGroups().filter(function (g) { return g.id !== "all"; });
        items.push(groups.length
          ? { label: t("batchToGroup"), run: function () { openBatchGroupPicker(ids); } }
          : { label: t("batchToGroup"), disabled: true, reason: t("noGroups") });
        var grouped = rows.some(function (r) { return Array.isArray(r.groups) && r.groups.length > 0; });
        items.push({
          label: t("batchLeaveGroups"), disabled: !grouped, reason: t("batchNotInGroup"),
          run: function () { void runBatch({ op: "group.assign", groupId: null }, ids); }
        });
        items.push({
          label: t("batchHfOn"), disabled: unpinned === 0 || hfFull, reason: unpinned === 0 ? t("batchAllHf") : tf("hfMax", hfMax),
          run: function () { void runBatch({ op: "setHighFreq", pinned: true }, ids); }
        });
        var pinned = rows.some(function (r) { return r.highFreq; });
        items.push({
          label: t("batchHfOff"), disabled: !pinned, reason: t("batchNoneHf"),
          run: function () { void runBatch({ op: "setHighFreq", pinned: false }, ids); }
        });
        openMenu(anchor, items);
      }
      async function runBatch(op, ids) {
        var res = await doAction(Object.assign({ action: "watch.batch", instrumentIds: ids }, op));   // 失败提示由 doAction 统一出
        if (!res || res.ok === false) return;
        S.watch.selected = {};
        render();
        showToast(tf("batchDone", res.data && finite(res.data.affected) ? res.data.affected : ids.length));
      }
      // 批量移除要确认（一次动多项，误触代价高）；初始焦点放在「取消」上
      function confirmBatchRemove(ids) {
        var body = el("div");
        body.appendChild(el("div", "form-row", tf(ids.length === 1 ? "batchRemoveAskOne" : "batchRemoveAsk", ids.length)));
        var r = el("div", "form-row");
        r.appendChild(el("div", "grow"));
        var cancel = el("button", "outline", t("close"));
        cancel.setAttribute("type", "button");
        pkey(cancel, "confirm-cancel");
        cancel.addEventListener("click", closeOverlays);
        r.appendChild(cancel);
        var ok = el("button", "primary", t("confirmDelete"));
        ok.setAttribute("type", "button");
        pkey(ok, "confirm-ok");
        ok.addEventListener("click", function () { closeOverlays(); void runBatch({ op: "remove" }, ids); });
        r.appendChild(ok);
        body.appendChild(r);
        openDialog(t("removeSelected"), body);
        cancel.focus();
      }
      function openBatchGroupPicker(ids) {
        var body = el("div", "results");
        watchGroups().filter(function (g) { return g.id !== "all"; }).forEach(function (g) {
          var line = el("div", "form-row");
          var b = el("button", "grow", g.name != null ? nameOf(g.name, S.locale) : g.id);
          b.setAttribute("type", "button");
          pkey(b, "group-pick:" + g.id);
          b.style.textAlign = "left";
          b.addEventListener("click", function () { closeOverlays(); void runBatch({ op: "group.assign", groupId: g.id }, ids); });
          line.appendChild(b);
          body.appendChild(line);
        });
        openDialog(tf("pickGroupTitle", ids.length), body);
      }
      function openRenameGroupDialog(g) {
        var body = el("div");
        var r = el("div", "form-row");
        r.appendChild(el("span", "grow", t("groupName")));
        var input = el("input");
        input.setAttribute("data-pkey", "group-name");
        input.value = g.name != null ? nameOf(g.name, S.locale) : "";
        r.appendChild(input);
        var ok = el("button", "primary", t("groupRenamed"));
        ok.setAttribute("type", "button");
        pkey(ok, "group-ok");
        ok.addEventListener("click", function () {
          var name = (input.value || "").trim().slice(0, 18);
          if (!name) return;
          void doAction({ action: "watch.group.rename", groupId: g.id, name: name }).then(function (res) {
            if (res && res.ok) { closeOverlays(); showToast(t("groupRenamed")); }
          });
        });
        r.appendChild(ok);
        body.appendChild(r);
        openDialog(t("renameGroup"), body);
        input.focus();
      }
      function openDeleteGroupDialog(g) {
        var body = el("div");
        body.appendChild(el("div", "form-row", tf("groupDeleteAsk", g.name != null ? nameOf(g.name, S.locale) : g.id)));
        var r = el("div", "form-row");
        r.appendChild(el("div", "grow"));
        var cancel = el("button", "outline", t("close"));
        cancel.setAttribute("type", "button");
        pkey(cancel, "confirm-cancel");
        cancel.addEventListener("click", closeOverlays);
        r.appendChild(cancel);
        var ok = el("button", "primary", t("confirmDelete"));
        ok.setAttribute("type", "button");
        pkey(ok, "confirm-ok");
        ok.addEventListener("click", function () {
          void doAction({ action: "watch.group.delete", groupId: g.id }).then(function (res) {
            if (res && res.ok) { closeOverlays(); showToast(t("groupDeleted")); S.watch.group = "all"; render(); }
          });
        });
        r.appendChild(ok);
        body.appendChild(r);
        openDialog(t("deleteGroup"), body);
      }
      function openNewGroupDialog() {
        var body = el("div");
        var r = el("div", "form-row");
        r.appendChild(el("span", "grow", t("groupName")));
        var input = el("input");
        input.setAttribute("data-pkey", "group-name");
        r.appendChild(input);
        var ok = el("button", "primary", t("groupCreate"));
        ok.setAttribute("type", "button");
        pkey(ok, "group-ok");
        ok.addEventListener("click", function () {
          var name = (input.value || "").trim().slice(0, 18);
          if (!name) return;
          void doAction({ action: "watch.group.create", name: name }).then(function (res) {
            if (res && res.ok) { closeOverlays(); showToast(t("groupCreate")); }
          });
        });
        r.appendChild(ok);
        body.appendChild(r);
        openDialog(t("newGroup"), body);
        input.focus();
      }

