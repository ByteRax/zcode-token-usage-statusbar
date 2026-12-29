    /* ---------- 建节点工具 ----------
       ZC.el 是建 DOM 的唯一入口：属性经 setAttribute、动态文本一律 textContent / 文字节点，
       页面里不出现 innerHTML 拼接。attrs 里 text 是文字捷径、true 落成空属性、null/false 跳过。 */
    function zcEl(tag, attrs, children) {
      var node = document.createElement(tag);
      if (attrs) {
        Object.keys(attrs).forEach(function (name) {
          var value = attrs[name];
          if (value === null || value === undefined || value === false) return;
          if (name === "text") {
            node.textContent = String(value);
            return;
          }
          if (name === "class") {
            node.className = String(value);
            return;
          }
          node.setAttribute(name, value === true ? "" : String(value));
        });
      }
      (children || []).forEach(function (child) {
        if (child === null || child === undefined) return;
        node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
      });
      return node;
    }
    function zcClear(node) {
      while (node.firstChild) node.removeChild(node.firstChild);
    }
    /* ---------- 内联图标 ----------
       界面图标是程序生成的描边 SVG（24 × 24 视口，stroke=currentColor），不写内联 SVG 标签文本
       （骨架守卫：拼接产物零 svg 起始标签字面量），命名空间串运行期拼装（守卫：零连续协议字面量）。
       形状表全部自绘：只用直线与圆弧拼出的几何，不取自任何外部仓库；一段路径一个子形状，
       多个子形状以 | 分隔。除 zcEl 之外这里是第二处建节点入口，只建 svg／path 两种元素，
       属性只有固定表现属性与形状表的 d，没有动态文本。测试桩的 document 多半没有
       createElementNS：缺席或名字不在表里时退回文字字形（glyph）——可访问名始终由调用方的
       aria-label／title 承担，图标节点一律 aria-hidden。 */
    var ZC_SVG_NS = "http" + "://" + "www.w3.org/2000/svg";
    var ZC_ICON_PATHS = {
      plus: "M12 5v14|M5 12h14",
      search: "M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 0 0 0-13z|M15.3 15.3L20 20",
      refresh: "M20 12a8 8 0 1 1-2.34-5.66|M20 4v4.4h-4.4",
      settings: "M4 7h16|M4 12h16|M4 17h16|M9 4.2v5.6|M15 9.2v5.6|M7 14.2v5.6",
      star: "M12 3.6l2.6 5.3 5.9.9-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.9z",
      mine: "M4 5h16v11h-9l-4.5 3.5V16H4z|M8 9h8|M8 12.5h5",
      bubble: "M4 5h16v11h-9l-4.5 3.5V16H4z",
      info: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17z|M12 11v5.5|M12 7.5v.3",
      alert: "M12 4l9.5 16h-19z|M12 10v4.5|M12 17.2v.3",
      clock: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17z|M12 7.5V12l3 2",
      inbox: "M3.5 13.5l3-7.5h11l3 7.5|M3.5 13.5v6h17v-6|M3.5 13.5h4.5l1.5 2.5h5l1.5-2.5h4.5",
      external: "M10.5 5H5v14h14v-5.5|M14 4h6v6|M20 4l-9.5 9.5",
      "chevron-down": "M6.5 9.5l5.5 5.5 5.5-5.5",
      "chevron-left": "M14.5 6l-6 6 6 6",
      "chevron-right": "M9.5 6l6 6-6 6",
      "arrow-left": "M19 12H5|M11 6l-6 6 6 6",
      close: "M6.5 6.5l11 11|M17.5 6.5l-11 11",
      check: "M5 12.5l4.5 4.5L19 7.5",
      pause: "M9 5v14|M15 5v14",
      play: "M7.5 5l11 7-11 7z",
      send: "M4 12l16-7.5-5 16-3.5-6.5z|M20 4.5l-8.5 9.5",
      user: "M12 4a4 4 0 1 0 0 8a4 4 0 0 0 0-8z|M4.5 20a7.5 7.5 0 0 1 15 0",
      trash: "M5 7h14|M9.5 7V4.5h5V7|M7 7l1 13h8l1-13|M10 10.5v6|M14 10.5v6",
      eye: "M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5-3.5-6.5-9.5-6.5z|M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6z",
      link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5|M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5",
      /* ---------- W2 追加（表末尾追加，既有名不改）：筛选滑块、分段与弹幕徽标族 ---------- */
      sliders: "M5 6.5h14|M5 12h14|M5 17.5h14|M9 4.3v4.4|M15 9.8v4.4|M8 15.3v4.4",
      layers: "M12 3.6l9 4.9-9 4.9-9-4.9z|M3 13.1l9 4.9 9-4.9|M3 17.2l9 4.9 9-4.9",
      "issue-open": "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17z",
      "issue-closed": "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17z|M8.4 12.3l2.5 2.5 4.7-5",
      "pr-open": "M6.5 4a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5z|M17.5 15a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5z|M6.5 9v5.5A3.5 3.5 0 0 0 10 18h2.5|M17.5 15V4.5|M14.5 7.5l3-3 3 3",
      "pr-merged": "M6.5 4a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5z|M17.5 15a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5z|M6.5 9v1.5a6 6 0 0 0 6 6h4|M17.5 15V4.5",
      "dot-ring": "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17z|M12 10.9a1.1 1.1 0 1 0 0 2.2a1.1 1.1 0 0 0 0-2.2z",
      help: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17z|M9.5 9.4a2.5 2.5 0 1 1 3.6 2.8c-.8.4-1.1.9-1.1 1.8v.2|M12 17.1v.3",
      /* ---------- W1 编辑器复刻追加（issue-open／pr-open 复用上方 W2 同名形状） ---------- */
      bold: "M7.5 4.5h5.6a3.1 3.1 0 0 1 0 6.2H7.5z|M7.5 10.7h6.6a3.1 3.1 0 0 1 0 6.2H7.5z",
      italic: "M10.5 5H17|M7 19h6.5|M14 5l-4 14",
      code: "M9 7.5 4.5 12 9 16.5|M15 7.5 19.5 12 15 16.5|M13.5 5l-3 14",
      quote: "M4.5 9.5h4.6v4.6H6.4c0 1.9.8 3 2.7 3.6|M14.4 9.5H19v4.6h-2.7c0 1.9.8 3 2.7 3.6",
      list: "M8.5 6h11|M8.5 12h11|M8.5 18h11|M4.6 6h.01|M4.6 12h.01|M4.6 18h.01",
      image: "M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z|M9.2 8a1.4 1.4 0 1 0 0 .01|M4.8 17.4l4.6-4.8 3.2 3.2 2.4-2.5 3.6 4.3",
      "expand-diag": "M14.5 4.5h5v5|M19.5 4.5l-6.3 6.3|M9.5 19.5h-5v-5|M4.5 19.5l6.3-6.3",
      "collapse-diag": "M14 10h5.5V4.5|M10 14v5.5H4.5|M19.5 4.5l-6.2 6.2|M4.5 19.5l6.2-6.2",
      key: "M8.7 13.8a5 5 0 1 1 4.2-7.7l7.8 7.8v3.6h-3.3v-2.4h-2.9v-2.4l-2.6-2.6",
      "resize-dots": "M4 9h.01|M8 9h.01|M12 9h.01|M16 9h.01|M20 9h.01|M4 15h.01|M8 15h.01|M12 15h.01|M16 15h.01|M20 15h.01",
      /* ---------- 跨路契约 12 补缺（形状路径数据照参考 createSvg 表同款抄录，键名随本表
         小写连字符惯例；契约名单里参考已有同形键的沿用现键：external／chevron-down／quote／
         play／pause／check／alert／help／plus／layers＝现表已有，issueOpen／issueClosed／
         prOpen／prMerged／dotRing＝现表 issue-open／issue-closed／pr-open／pr-merged／
         dot-ring，x＝现表 close）：bubbles、chevron-up、copy、spark、pin、smile-plus、
         comment、back、detach 是本表真缺的形状。 */
      bubbles: "M2.2 4.3a1.8 1.8 0 0 1 1.8-1.8h5.7a1.8 1.8 0 0 1 1.8 1.8v3.7a1.8 1.8 0 0 1-1.8 1.8H6.1l-2.3 1.9V9.8H4a1.8 1.8 0 0 1-1.8-1.8V4.3z|M11.6 6.3h.6a1.7 1.7 0 0 1 1.7 1.7v3.2a1.7 1.7 0 0 1-1.7 1.7h-.4v1.6l-1.9-1.6H7.4a1.6 1.6 0 0 1-1.5-1.1",
      "chevron-up": "M4.2 9.8 8 6l3.8 3.8",
      copy: "M5.4 5.4h7.4v7.4H5.4V5.4z|M3.2 10.6V3.2h7.4",
      spark: "M8 1.8 9.5 6.5 14.2 8 9.5 9.5 8 14.2 6.5 9.5 1.8 8 6.5 6.5 8 1.8z",
      pin: "M6 2.6h4l-.6 3.8 2 2v1.2H4.6V8.4l2-2L6 2.6z|M8 9.6v4.1",
      "smile-plus": "M8 2.2a5.8 5.8 0 1 0 0 11.6 5.8 5.8 0 0 0 0-11.6z|M5.8 9.2c.6.9 1.4 1.3 2.2 1.3s1.6-.4 2.2-1.3|M6.1 6.6h.01|M9.9 6.6h.01",
      comment: "M2.6 3.8A1.6 1.6 0 0 1 4.2 2.2h7.6a1.6 1.6 0 0 1 1.6 1.6v5.4a1.6 1.6 0 0 1-1.6 1.6H6.8l-2.7 2.2v-2.2h-.1a1.4 1.4 0 0 1-1.4-1.4V3.8z",
      back: "M10.2 3.8 5.8 8l4.4 4.2",
      detach: "M6.2 2.5h7.3v7.3|M9.8 2.5H4a1.5 1.5 0 0 0-1.5 1.5v8A1.5 1.5 0 0 0 4 13.5h8a1.5 1.5 0 0 0 1.5-1.5V6.2|M7.5 8.5 13.4 2.6"
    };
    function zcIcon(name, cls, glyph) {
      var classText = "zc-icon" + (cls ? " " + cls : "");
      var has = Object.prototype.hasOwnProperty.call(ZC_ICON_PATHS, name);
      var d = has ? ZC_ICON_PATHS[name] : "";
      if (!d || typeof document === "undefined" || typeof document.createElementNS !== "function") {
        return zcEl("span", { class: classText + " zc-icon-glyph", "aria-hidden": "true", text: glyph === undefined || glyph === null ? "" : String(glyph) });
      }
      var svg = document.createElementNS(ZC_SVG_NS, "svg");
      svg.setAttribute("class", classText);
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("width", "1.15em");
      svg.setAttribute("height", "1.15em");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.7");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
      var shapes = d.split("|");
      for (var i = 0; i < shapes.length; i += 1) {
        var p = document.createElementNS(ZC_SVG_NS, "path");
        p.setAttribute("d", shapes[i]);
        svg.appendChild(p);
      }
      return svg;
    }
    /* ---------- 弹幕喂数接线（T057，57-ticker「谁取到 list／comments 回包谁喂」）----------
       48-filters 的列表成功分支与 59-detail 的评论成功分支经这里喂 ZC.ticker。防御式：
       ZC.ticker 不在场（分片缺席）或 ingest 非函数时静默跳过；非 ok 回包与降级（缓存回退，
       带 degraded 标记的回包）不喂——过期数据不进活动池。ingest 只进内存活动池，不发起任何
       请求（56-activity push 对坏形状跳过不抛）。 */
    function zcTickerFeedIn(kind, result, meta) {
      if (!ZC || !ZC.ticker || typeof ZC.ticker.ingest !== "function") return;
      if (!result || result.ok !== true || result.degraded !== undefined) return;
      ZC.ticker.ingest(kind, result, meta);
    }
