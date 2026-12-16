    (function () {
      "use strict";
      var STATE_URI = "ui://market/state";
      var RENEW_MS = 30 * 1000;          // 可见性续报周期（契约 §6）
      var MERGE_MS = 1000;               // onResourceUpdated 合并重拉节流
      var CACHE_MAX_BYTES = 128 * 1024;  // 视图内存 LRU 上限（契约 §7.2，R04）
      var SPARK_MAX = 16;                // 迷你趋势单批上限（契约 §3.4）
      var VIS_ROWS_MAX = 64;             // view.visibility rows 上限（契约 §4）
      var DAY_MS = 24 * 3600 * 1000;     // 日历窗口换算（契约 §1：跨度 ≤62 天）
      var CAL_PULL_MS = 30 * 60 * 1000;  // 临近事件（≤30 分钟）提前重拉阈值（R11）
      var NEWS_IMPORTANT_MIN = 3;       // 资讯「重要」页签的门槛：源给的评级 ≥ 3 星（源没评级的不进，不猜）
      var PROBE_COOLDOWN_MS = 60 * 1000; // 诊断探测用户显式冷却（契约 §4 probe）
      // 乱序防线（契约 §7.1：同 key 只接受更大的 seq）的记录表条数上限。查询键带入参（搜索词、续页游标、指标与对比…），长会话里只增不减；
      // 超限后淘汰最久没用的查询——只影响早就不再使用的查询的乱序防线，在途请求的键都是最近用过的。
      var APPLIED_MAX = 256;

      /* ---------- 小工具 ---------- */
      function $(id) { return document.getElementById(id); }
      function el(tag, cls, text) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined && text !== null) e.textContent = String(text);
        return e;
      }
      var SVG_NS = "http://www.w3.org/2000/svg";
      // 图标只用注册的 path 片段（createElementNS 建 SVG 元素，不写内联标签，UI 棘轮）
      var ICON_PATHS = {
        search: ["M16.2 16.2 20 20", "M13.5 8a5.5 5.5 0 1 1-7.8 7.8A5.5 5.5 0 0 1 13.5 8"],
        locate: ["M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0", "M12 3v3", "M12 18v3", "M3 12h3", "M18 12h3"],
        refresh: ["M20 11a8 8 0 1 0-2 6", "M20 4v7h-7"],
        theme: ["M12 3a9 9 0 1 0 9 9", "M12 3a9 9 0 0 1 0 18"],
        settings: ["M4 7h16", "M4 12h16", "M4 17h16", "M9 5v4", "M15 10v4", "M10 15v4"],
        sun: ["M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8", "M12 2v2", "M12 20v2", "M2 12h2", "M20 12h2", "M5 5l1.5 1.5", "M17.5 17.5 19 19", "M19 5l-1.5 1.5", "M6.5 17.5 5 19"],
        star: ["m12 3 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z"],
        bell: ["M5 17h14l-2-4V9a5 5 0 0 0-10 0v4z", "M10 20h4"],
        more: ["M12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2", "M5 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2", "M19 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2"],
        back: ["m14 5-7 7 7 7", "M7 12h13"],
        plus: ["M12 5v14", "M5 12h14"],
        close: ["m6 6 12 12", "M18 6 6 18"],
        bookmark: ["M6 4h12v16l-6-4-6 4z"],
        expand: ["M4 9V4h5", "M15 4h5v5", "M20 15v5h-5", "M9 20H4v-5"],
        check: ["m5 12 4 4L19 6"],
        list: ["M4 6h16", "M4 12h16", "M4 18h16"],
        grid: ["M4 4h6v6H4z", "M14 4h6v6h-6z", "M4 14h6v6H4z", "M14 14h6v6h-6z"],
        trash: ["M4 7h16", "M9 7V4h6v3", "M6 7l1 13h10l1-13"],
        drag: ["M9 6h.01", "M9 12h.01", "M9 18h.01", "M15 6h.01", "M15 12h.01", "M15 18h.01"],
        up: ["m6 14 6-6 6 6"],
        down: ["m6 10 6 6 6-6"],
        chevron: ["m9 6 6 6-6 6"],
        brand: ["M3 20V4", "M3 20h18", "M6 15l4-5 4 3 6-8"]
      };
      function svgIcon(name, label) {
        var svg = document.createElementNS(SVG_NS, "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("aria-hidden", "true");
        svg.setAttribute("focusable", "false");
        svg.setAttribute("fill", "none");
        svg.setAttribute("stroke", "currentColor");
        svg.setAttribute("stroke-width", "1.65");
        svg.setAttribute("stroke-linecap", "round");
        svg.setAttribute("stroke-linejoin", "round");
        var paths = ICON_PATHS[name] || ICON_PATHS.more;
        paths.forEach(function (d) {
          var p = document.createElementNS(SVG_NS, "path");
          p.setAttribute("d", d);
          svg.appendChild(p);
        });
        return svg;
      }
      // 焦点键（R10）：每个可聚焦控件一个页面内唯一的稳定键，整页重渲后 restoreUI 按它把焦点/光标/值放回原控件。
      // 行内控件（条目收藏、规则开关…）必须以条目 id 作键：行序会变、条目会增删，按动作名或位置都会串到别的行。
      function pkey(node, key) { node.setAttribute("data-pkey", key); return node; }
      function iconBtn(name, label, act, key) {
        var b = el("button", "icon");
        b.setAttribute("type", "button");
        b.setAttribute("aria-label", label);
        b.setAttribute("title", label);
        b.setAttribute("data-tool", act);
        b.setAttribute("data-pkey", key || "tool:" + act);   // 重渲后焦点回到同一控件（R10）
        b.appendChild(svgIcon(name));
        return b;
      }
      // 禁用控件必须带原因：title 给鼠标悬停，aria-describedby 给读屏（锚点在 #mktNotes）。
      // 锚点 id 由控件 key 确定：同一控件每次重渲复用同一条说明；不再被引用的说明由 pruneNotes 在渲染尾清掉，不无界增长。
      function disableWithReason(btn, reason, key) {
        btn.disabled = true;
        btn.title = reason || "";
        var notes = $("mktNotes");
        if (notes && key) {
          var id = "mkt-note-" + String(key).replace(/[^A-Za-z0-9_-]/g, "_");   // 资产 id 带冒号等字符：锚点 id 只留安全字符
          var n = notes.querySelector("#" + id);
          if (!n) { n = el("span", "mkt-note"); n.id = id; notes.appendChild(n); }
          n.textContent = btn.title;
          btn.setAttribute("aria-describedby", id);
        }
        return btn;
      }
      // 控件在两次渲染之间转为可用（如预览通过、输入达到长度）：撤掉它的说明。清理推到当前同步任务之后——
      // 渲染中途建到一半的控件还没挂上来，立刻 prune 会把它们的说明误清。
      function enableNoReason(btn) {
        btn.disabled = false;
        btn.title = "";
        btn.removeAttribute("aria-describedby");
        try { Promise.resolve().then(pruneNotes); } catch (e) { /* 无 Promise（极简沙箱）：留到下次渲染清 */ }
      }
      function pruneNotes() {
        var notes = $("mktNotes");
        if (!notes) return;
        Array.prototype.slice.call(notes.children).forEach(function (k) {
          var sel = '[aria-describedby="' + k.id + '"]';
          if (!$("mktContent").querySelector(sel) && !$("mktOverlay").querySelector(sel)) notes.removeChild(k);
        });
      }
      function clear(node) { if (node) while (node.firstChild) node.removeChild(node.firstChild); }
      function isZh(loc) { return !loc || String(loc).toLowerCase().indexOf("zh") === 0; }
      function nameOf(n, loc) {
        if (n === null || n === undefined) return "";
        if (typeof n === "string") return n;
        if (isZh(loc)) return n.zh || n.en || "";
        return n.en || n.zh || "";
      }
      function parseRes(res) {
        var d = res && (res.structuredContent !== undefined ? res.structuredContent : res);
        if (typeof d === "string") { try { d = JSON.parse(d); } catch (e) { d = null; } }
        return d;
      }
      // 画布取色走语义变量（getComputedStyle 读 --mkt-*）；读不到返回 null，画布不落色（UI 棘轮）
      function cssVar(name) {
        try {
          var v = getComputedStyle(document.documentElement).getPropertyValue(name);
          v = v && String(v).trim();
          return v || null;
        } catch (e) { return null; }
      }
      function finite(v) { return typeof v === "number" && isFinite(v); }
      function isPlainObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }

