<!--
  扩展视图页面（会话资源中心 · P2 最小页，specs/session-assets-invoke.md §6）。
  宿主按纯文本读取本文件作为沙箱页面内容（view entry）。文件放在插件顶层、用 .js 后缀，
  是因为在野旧版解包器只放行顶层 .py/.cjs/.js 与 hooks/*.py、commands/*.md、skills/…，
  新建子目录或 .html 会让旧版用户无法自动更新。本文件不是 JavaScript：
  不要对它做语法检查，也不要当作脚本加载。

  P2 只用于验证绑定协议：未绑定遮罩（手动选择范围由 P3 的完整界面提供）、绑定后的
  scope 标签 / generation / 状态 / 计数、订阅通知后重取。全部动态文本经 textContent 写入；
  无 innerHTML 拼接、无外链、不加载外部资源；跟随 hostContext 的主题与语言（zh-CN / en-US）。
  P3 以完整界面替换本页，工具接口与通知不变。
-->
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Session Assets</title>
  <style>
    /* 语义 Token 映射（与 extension-view-market.js 同款写法）：颜色字面量只出现在 var() 回退位；
       字号只引用 --ui-font-size 或相对单位；字族以 var(--font-sans/--font-mono) 开头（UI 棘轮零新增指纹）。 */
    :root {
      color-scheme: light dark;
      --bg: var(--color-background, #ffffff);
      --card: var(--color-card, #f7f8fa);
      --card2: var(--color-card-muted, rgba(128, 128, 128, 0.06));
      --fg: var(--color-foreground, #171717);
      --muted: var(--color-foreground-subtle, #737373);
      --border: var(--color-border, rgba(128, 128, 128, 0.22));
      --accent: var(--color-primary, #3b82f6);
      --ok: var(--color-success, #10b981);
      --warn: var(--color-warning, #f59e0b);
      --err: var(--color-danger, #ef4444);
    }
    html[data-theme="dark"] {
      --bg: var(--color-background, #141417);
      --card: var(--color-card, #1d1e23);
      --card2: var(--color-card-muted, rgba(255, 255, 255, 0.04));
      --fg: var(--color-foreground, #f5f5f5);
      --muted: var(--color-foreground-subtle, #9ca3af);
      --border: var(--color-border, rgba(255, 255, 255, 0.14));
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 14px 16px 24px; background: var(--bg); color: var(--fg);
      font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
      font-size: var(--ui-font-size, 12px); line-height: 1.5;
    }
    .hdr { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 12px; }
    .title { font-size: 1.25em; font-weight: 600; }
    .badge { font-size: 0.92em; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); white-space: nowrap; }
    .badge.warn { color: var(--warn); border-color: var(--warn); }
    .badge.err { color: var(--err); border-color: var(--err); }
    .badge.ok { color: var(--ok); border-color: var(--ok); }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 12px; margin-bottom: 10px; }
    .kv { display: flex; justify-content: space-between; gap: 8px; padding: 4px 0; border-bottom: 1px solid var(--border); font-size: 0.96em; }
    .kv:last-child { border-bottom: none; }
    .k { color: var(--muted); white-space: nowrap; }
    .v { font-variant-numeric: tabular-nums; text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .label { font-size: 1.08em; font-weight: 600; word-break: break-all; }
    .mask { padding: 36px 12px; text-align: center; color: var(--muted); }
    .mask .big { font-size: 1.08em; color: var(--fg); margin-bottom: 8px; }
    .hint { font-size: 0.92em; color: var(--muted); margin-top: 10px; }
    .gen { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 0.92em; color: var(--muted); }
  </style>
</head>
<body>
  <div class="hdr">
    <div class="title" id="tTitle">会话资源中心</div>
    <div class="badge" id="tBadge">…</div>
  </div>
  <div id="content"></div>
  <script>
    (function () {
      "use strict";
      var STATE_URI = "ui://zusage/session-assets/state";
      var lastSnap = null;
      var inflight = false;
      var pending = false;

      function isZh(snap) {
        var v = snap && snap.locale;
        return v !== "en-US";   // 缺省按中文，与浮层一致
      }
      var locale = null;   // 缺省按中文（locale 非 "en-US" 即中文），与浮层一致

      function applyTheme(ctx) {
        if (ctx && ctx.theme) document.documentElement.dataset.theme = ctx.theme === "dark" ? "dark" : "light";
        if (ctx && typeof ctx.locale === "string" && ctx.locale) {
          locale = ctx.locale;
          render();
        }
      }

      function statusBadgeText(status, zh) {
        var table = {
          "unbound": zh ? "未绑定" : "Unbound",
          "loading": zh ? "扫描中" : "Scanning",
          "partial": zh ? "部分可读" : "Partial",
          "ready": zh ? "就绪" : "Ready",
          "empty": zh ? "无资源" : "Empty",
          "permission-denied": zh ? "需要会话读取授权" : "Session access required",
          "unsupported-version": zh ? "不支持此版本" : "Unsupported version",
        };
        return table[status] || status || (zh ? "未知" : "Unknown");
      }

      function badgeClass(status) {
        if (status === "ready") return "badge ok";
        if (status === "permission-denied" || status === "unsupported-version") return "badge err";
        if (status === "partial" || status === "loading") return "badge warn";
        return "badge";
      }

      function el(tag, cls) {
        var n = document.createElement(tag);
        if (cls) n.className = cls;
        return n;
      }

      function kvRow(k, v) {
        var row = el("div", "kv");
        var kEl = el("span", "k");
        kEl.textContent = k;
        var vEl = el("span", "v");
        vEl.textContent = v === null || v === undefined ? "—" : String(v);
        row.appendChild(kEl);
        row.appendChild(vEl);
        return row;
      }

      function renderMask(zh) {
        var box = el("div", "mask");
        var big = el("div", "big");
        big.textContent = zh ? "尚未绑定范围" : "No scope bound";
        var tip = el("div");
        tip.textContent = zh
          ? "从项目或任务的右键菜单打开，即可查看该范围内的资源。"
          : "Open from a project or task context menu to view its assets.";
        box.appendChild(big);
        box.appendChild(tip);
        return box;
      }

      function render() {
        var zh = locale !== "en-US";
        document.getElementById("tTitle").textContent = zh ? "会话资源中心" : "Session Assets";
        var badge = document.getElementById("tBadge");
        var content = document.getElementById("content");
        if (!lastSnap) {
          badge.className = "badge";
          badge.textContent = zh ? "加载中" : "Loading";
          content.textContent = "";
          content.appendChild(renderMask(zh));
          return;
        }
        var status = lastSnap.status || (lastSnap.error ? "error" : "unbound");
        if (lastSnap.error && lastSnap.error.code === "scope_unbound") status = "unbound";
        badge.className = badgeClass(status);
        badge.textContent = statusBadgeText(status, zh);
        content.textContent = "";

        if (status === "unbound") {
          content.appendChild(renderMask(zh));
          return;
        }

        var card = el("div", "card");
        var label = el("div", "label");
        var scope = lastSnap.scope || {};
        var kindText = scope.kind === "project" ? (zh ? "项目" : "Project")
          : scope.kind === "session" ? (zh ? "会话" : "Session") : "";
        var labelText = kindText ? (kindText + (scope.label ? " · " + scope.label : "")) : (scope.label || "—");
        label.textContent = labelText;
        card.appendChild(label);
        var hint = el("div", "hint");
        hint.textContent = status === "permission-denied"
          ? (zh ? "需要会话读取授权后才能查看资源；授权后从菜单重新打开。" : "Grant session access, then reopen from the context menu.")
          : (status === "unsupported-version"
            ? (zh ? "当前宿主版本不支持资源中心。" : "This host version does not support the asset center.")
            : (zh ? "范围由打开它的菜单决定，本页不提供手动选择（完整界面随后续版本提供）。" : "The scope comes from the menu that opened this pane; manual selection arrives with the full UI."));
        card.appendChild(hint);
        content.appendChild(card);

        var meta = el("div", "card");
        meta.appendChild(kvRow(zh ? "状态" : "Status", statusBadgeText(status, zh)));
        meta.appendChild(kvRow("generation", lastSnap.generation));
        var progress = lastSnap.progress || {};
        if (progress.state) {
          meta.appendChild(kvRow(zh ? "扫描" : "Scan",
            (progress.state || "") + (Number.isFinite(progress.doneSessions) && Number.isFinite(progress.totalSessions)
              ? " " + progress.doneSessions + "/" + progress.totalSessions : "")));
        }
        var counts = lastSnap.counts || {};
        if (counts.assets !== undefined) meta.appendChild(kvRow(zh ? "资源" : "Assets", counts.assets));
        if (counts.referenceRows !== undefined) meta.appendChild(kvRow(zh ? "引用" : "References", counts.referenceRows));
        var caps = lastSnap.capabilities || {};
        meta.appendChild(kvRow(zh ? "能力" : "Capabilities",
          [caps.actions ? "actions" : null, caps.preview ? "preview" : null, caps.manualScope ? "manual" : null]
            .filter(Boolean).join(", ") || "—"));
        content.appendChild(meta);
        var gen = el("div", "gen");
        gen.textContent = "generation " + (lastSnap.generation === undefined ? "—" : lastSnap.generation);
        content.appendChild(gen);
      }

      async function refresh() {
        if (inflight) { pending = true; return; }
        inflight = true;
        try {
          var res = await window.zcode.callTool("assets_snapshot", {});
          lastSnap = res && (res.structuredContent || res);
          if (typeof lastSnap === "string") {
            try { lastSnap = JSON.parse(lastSnap); } catch { /* ignore */ }
          }
        } catch {
          lastSnap = null;
        } finally {
          inflight = false;
          render();
          if (pending) { pending = false; void refresh(); }
        }
      }

      window.zcode.ready().then(function () {
        applyTheme(window.zcode.hostContext);
        window.zcode.subscribe(function (ctx) { applyTheme(ctx); });
        window.zcode.onResourceUpdated(function (uri) {
          if (!uri || uri === STATE_URI) void refresh();
        });
        if (window.zcode.subscribeResource) {
          void window.zcode.subscribeResource(STATE_URI);
        }
        void refresh();
      });
    })();
  </script>
</body>
</html>
