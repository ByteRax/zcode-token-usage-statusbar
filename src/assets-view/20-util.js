    /* ---------- 工具（界面分册 §11、§13、§15）---------- */
    var SA_SVG_NS = "http://www.w3.org/2000/svg";
    /* 图标形状表：24 × 24 网格的描边图标，由 icon() 用 createElementNS 程序生成（文件里不出现内联 SVG 文本） */
    var SA_ICONS = {
      images: [["rect", { x: 3, y: 3, width: 15, height: 15, rx: 2 }], ["path", { d: "M7 21h12a2 2 0 0 0 2-2V7M3 14l5-5 4 4 3-3 3 3" }], ["circle", { cx: 13, cy: 7, r: 1 }]],
      image: [["rect", { x: 3, y: 3, width: 18, height: 18, rx: 3 }], ["circle", { cx: 9, cy: 9, r: 2 }], ["path", { d: "m3 17 5-5 4 4 4-6 5 7" }]],
      file: [["path", { d: "M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6" }]],
      sheet: [["path", { d: "M5 3h10l4 4v14H5zM15 3v5h4M5 11h14M5 15h14M11 11v10" }]],
      archive: [["rect", { x: 4, y: 3, width: 16, height: 5, rx: 1 }], ["path", { d: "M5 8v13h14V8M10 12h4" }]],
      code: [["path", { d: "M8 3h8l4 4v14H4V3h4M9 11l-3 3 3 3M15 11l3 3-3 3M13 10l-2 8" }]],
      video: [["rect", { x: 3, y: 5, width: 18, height: 14, rx: 2 }], ["path", { d: "m10 9 5 3-5 3z" }]],
      globe: [["circle", { cx: 12, cy: 12, r: 9 }], ["path", { d: "M3 12h18M12 3c-5 5-5 13 0 18M12 3c5 5 5 13 0 18" }]],
      presentation: [["path", { d: "M3 4h18v13H3zM12 17v4M7 21h10M7 13l4-5 3 3 3-4" }]],
      folder: [["path", { d: "M3 5h6l2 3h10v11H3z" }]],
      message: [["path", { d: "M4 4h16v13H9l-5 4z" }]],
      search: [["circle", { cx: 10, cy: 10, r: 6 }], ["path", { d: "m15 15 5 5" }]],
      refresh: [["path", { d: "M20 11a8 8 0 1 0-2 6M20 4v7h-7" }]],
      grid: [["rect", { x: 3, y: 3, width: 7, height: 7, rx: 1 }], ["rect", { x: 14, y: 3, width: 7, height: 7, rx: 1 }], ["rect", { x: 3, y: 14, width: 7, height: 7, rx: 1 }], ["rect", { x: 14, y: 14, width: 7, height: 7, rx: 1 }]],
      list: [["path", { d: "M8 5h13M8 12h13M8 19h13M3 5h1M3 12h1M3 19h1" }]],
      timeline: [["path", { d: "M5 3v18M10 5h11M10 12h11M10 19h11" }], ["circle", { cx: 5, cy: 5, r: 1 }], ["circle", { cx: 5, cy: 12, r: 1 }], ["circle", { cx: 5, cy: 19, r: 1 }]],
      x: [["path", { d: "m6 6 12 12M18 6 6 18" }]],
      copy: [["rect", { x: 8, y: 8, width: 12, height: 12, rx: 2 }], ["path", { d: "M16 8V4H4v12h4" }]],
      left: [["path", { d: "m15 5-7 7 7 7" }]],
      right: [["path", { d: "m9 5 7 7-7 7" }]],
      down: [["path", { d: "m6 9 6 6 6-6" }]],
      alert: [["path", { d: "m12 3 10 18H2zM12 9v5M12 17v1" }]],
      eye: [["path", { d: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z" }], ["circle", { cx: 12, cy: 12, r: 3 }]],
      plus: [["path", { d: "M12 4v16M4 12h16" }]],
      minus: [["path", { d: "M5 12h14" }]],
      check: [["path", { d: "m5 12 5 5 9-10" }]],
      filter: [["path", { d: "M3 5h18l-7 8v6l-4-2v-4z" }]],
      help: [["circle", { cx: 12, cy: 12, r: 9 }], ["path", { d: "M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.8.4-1 1-1 1.7M12 17v.01" }]],
      lock: [["rect", { x: 5, y: 11, width: 14, height: 10, rx: 2 }], ["path", { d: "M8 11V7a4 4 0 0 1 8 0v4" }]],
      switch: [["path", { d: "M4 7h13M14 4l3 3-3 3M20 17H7M10 14l-3 3 3 3" }]],
      fit: [["path", { d: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" }]],
      open: [["path", { d: "M14 4h6v6M20 4l-8 8" }], ["path", { d: "M19 13v6H5V5h6" }]],
      save: [["path", { d: "M12 4v10M8 10l4 4 4-4" }], ["path", { d: "M5 19h14" }]],
      info: [["circle", { cx: 12, cy: 12, r: 9 }], ["path", { d: "M12 11v5M12 8v.01" }]]
    };
    var SA_TYPES = ["image", "document", "spreadsheet", "archive", "code", "media", "web", "presentation", "other"];
    var SA_TYPE_ICON = { image: "image", document: "file", spreadsheet: "sheet", archive: "archive", code: "code", media: "video", web: "globe", presentation: "presentation", other: "file" };
    var SA_IMAGE_MIMES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
    var SA_IMAGE_EXTS = ["PNG", "JPG", "JPEG", "GIF", "WEBP"];
    var SA_MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

    function saPad2(n) { return (n < 10 ? "0" : "") + n; }

    var saUtil = {
      icon: function (name, cls) {
        var svg = document.createElementNS(SA_SVG_NS, "svg");
        svg.setAttribute("class", cls ? "sa-icon " + cls : "sa-icon");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("aria-hidden", "true");
        svg.setAttribute("focusable", "false");
        var shapes = SA_ICONS[name] || SA_ICONS.file;
        for (var i = 0; i < shapes.length; i += 1) {
          var node = document.createElementNS(SA_SVG_NS, shapes[i][0]);
          var attrs = shapes[i][1] || {};
          Object.keys(attrs).forEach(function (key) { node.setAttribute(key, String(attrs[key])); });
          svg.appendChild(node);
        }
        return svg;
      },
      /* 建元素：cls 进 class；opts = { id, text, title, attrs: {名: 值}, props: {属性名: 值} }。文本只经 textContent */
      el: function (tag, cls, opts) {
        var node = document.createElement(tag);
        if (cls) node.className = cls;
        if (opts) {
          if (opts.id) node.id = opts.id;
          if (opts.text != null) node.textContent = String(opts.text);
          if (opts.title != null) node.setAttribute("title", String(opts.title));
          if (opts.attrs) {
            Object.keys(opts.attrs).forEach(function (key) { node.setAttribute(key, String(opts.attrs[key])); });
          }
          if (opts.props) {
            Object.keys(opts.props).forEach(function (key) { node[key] = opts.props[key]; });
          }
        }
        return node;
      },
      add: function (parent) {
        for (var i = 1; i < arguments.length; i += 1) {
          if (arguments[i] != null) parent.appendChild(arguments[i]);
        }
        return parent;
      },
      clear: function (node) {
        while (node && node.firstChild) node.removeChild(node.firstChild);
        return node;
      },
      /* 动作按钮：动作名进 data-sa-action，图标名与文案由调用方给；label 为空时是纯图标按钮 */
      btn: function (action, icon, label, opts) {
        var o = opts || {};
        var node = saUtil.el("button", o.cls || "sa-btn", {
          id: o.id,
          attrs: Object.assign({ type: "button", "data-sa-action": action }, o.attrs || {}),
          props: { disabled: o.disabled === true, hidden: o.hidden === true }
        });
        if (icon) node.appendChild(saUtil.icon(icon));
        if (label) node.appendChild(saUtil.el("span", o.labelCls || "", { text: label }));
        if (o.title) node.setAttribute("title", o.title);
        if (o.aria) node.setAttribute("aria-label", o.aria);
        return node;
      },
      on: function (node, type, handler, opts) {
        if (!node || typeof node.addEventListener !== "function") return function () {};
        node.addEventListener(type, handler, opts);
        return function () { node.removeEventListener(type, handler, opts); };
      },
      clamp: function (value, lo, hi) { return value < lo ? lo : value > hi ? hi : value; },
      /* 起一个到点必清的计时器（结算时 clearTimeout，不留悬挂定时器） */
      arm: function (fn, ms) {
        var id = setTimeout(fn, ms);
        if (id && typeof id.unref === "function") id.unref();
        return id;
      },
      /* 防抖：返回 { call, cancel }，call 每次重新计时 */
      debounce: function (fn, ms) {
        var timer = null;
        return {
          call: function () {
            var args = arguments;
            if (timer != null) clearTimeout(timer);
            timer = setTimeout(function () { timer = null; fn.apply(null, args); }, ms);
            return timer;
          },
          cancel: function () {
            if (timer != null) { clearTimeout(timer); timer = null; }
          }
        };
      },
      fmtSize: function (bytes) {
        if (typeof bytes !== "number" || !isFinite(bytes) || bytes < 0) return "—";
        if (bytes < 1024) return bytes + " B";
        var units = ["KB", "MB", "GB", "TB"];
        var value = bytes / 1024;
        var unit = 0;
        while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
        return (value < 10 ? value.toFixed(1) : Math.round(value)) + " " + units[unit];
      },
      fmtInt: function (n) {
        if (typeof n !== "number" || !isFinite(n)) return "—";
        return String(n);
      },
      fmtTime: function (ms) {
        if (!saUtil.validTime(ms)) return "—";
        var d = new Date(ms);
        return saPad2(d.getHours()) + ":" + saPad2(d.getMinutes());
      },
      validTime: function (ms) { return typeof ms === "number" && isFinite(ms) && ms > 0; },
      /* 日期时间：中文「MM-DD HH:mm」（当年省略年份，今天只给时刻）；英文「Dec 5, 22:36」 */
      fmtDate: function (ms, lang, now) {
        if (!saUtil.validTime(ms)) return "—";
        var d = new Date(ms);
        var ref = new Date(typeof now === "number" ? now : Date.now());
        var sameDay = d.getFullYear() === ref.getFullYear() && d.getMonth() === ref.getMonth() && d.getDate() === ref.getDate();
        var hm = saPad2(d.getHours()) + ":" + saPad2(d.getMinutes());
        if (sameDay) return hm;
        if (lang === "en") {
          var day = SA_MONTHS_EN[d.getMonth()] + " " + d.getDate();
          return d.getFullYear() === ref.getFullYear() ? day + ", " + hm : day + ", " + d.getFullYear() + ", " + hm;
        }
        var md = saPad2(d.getMonth() + 1) + "-" + saPad2(d.getDate());
        return d.getFullYear() === ref.getFullYear() ? md + " " + hm : d.getFullYear() + "-" + md + " " + hm;
      },
      /* 文件扩展名（大写，至多五个字符）；没有扩展名或名字以点开头时为空串 */
      extOf: function (name) {
        var base = typeof name === "string" ? name : "";
        var cut = base.lastIndexOf(".");
        if (cut <= 0 || cut === base.length - 1) return "";
        return base.slice(cut + 1).toUpperCase().slice(0, 5);
      },
      fileArt: function (asset) {
        var type = SA_TYPES.indexOf(asset && asset.type) >= 0 ? asset.type : "other";
        return { icon: SA_TYPE_ICON[type], tone: "sa-tone-" + type, ext: saUtil.extOf(asset && asset.name) };
      },
      /* 预览方式：能打开的回 image / text / metadata，不能打开（原文件不可用）回空串 */
      previewMode: function (asset) {
        if (!asset || asset.availability !== "available" || !asset.hasContent) return "";
        var mime = typeof asset.mime === "string" ? asset.mime.toLowerCase() : "";
        if (asset.type === "image") {
          var byMime = mime ? SA_IMAGE_MIMES.indexOf(mime) >= 0 : true;
          return byMime ? "image" : "metadata";
        }
        if (mime === "text/html" || mime === "image/svg+xml") return "metadata";
        return /^text\//.test(mime) || mime === "application/json" ? "text" : "metadata";
      },
      /* 解不出回 null、不抛：调用方在 Promise 回调里同步调它，抛出去就是一条没人接的拒绝。worker 发的 base64 由
       * 标准库生成，正常走不到这里 */
      b64ToBytes: function (b64) {
        var text = String(b64 || "");
        var out = new Uint8Array(Math.floor(text.length * 3 / 4));
        var at = 0;
        try {
          for (var i = 0; i < text.length; i += 8192) {
            var chunk = atob(text.slice(i, i + 8192));
            for (var j = 0; j < chunk.length; j += 1) {
              out[at] = chunk.charCodeAt(j);
              at += 1;
            }
          }
        } catch (err) {
          return null;
        }
        return out.subarray(0, at);
      },
      bytesToBlob: function (bytes, mime) {
        return new Blob([bytes], { type: typeof mime === "string" && mime ? mime : "application/octet-stream" });
      },
      /* 复制到剪贴板：navigator.clipboard 失败时退回临时 textarea + execCommand；都失败回 false，不假装成功 */
      copyText: function (text) {
        return new Promise(function (resolve) {
          var done = false;
          function finish(ok) { if (!done) { done = true; resolve(ok === true); } }
          function fallback() {
            try {
              var ta = document.createElement("textarea");
              ta.value = text;
              ta.setAttribute("readonly", "");
              ta.style.setProperty("position", "fixed");
              ta.style.setProperty("opacity", "0");
              document.body.appendChild(ta);
              ta.select();
              var ok = false;
              try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
              ta.remove();
              finish(ok);
            } catch (e) {
              finish(false);
            }
          }
          try {
            var clipboard = typeof navigator !== "undefined" ? navigator.clipboard : null;
            if (!clipboard || typeof clipboard.writeText !== "function") { fallback(); return; }
            clipboard.writeText(text).then(function () { finish(true); }, fallback);
          } catch (e) {
            fallback();
          }
        });
      }
    };
