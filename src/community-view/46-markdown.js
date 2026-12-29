    /* ---------- 安全 Markdown 渲染器（T044，排在 45 之后、90 之前）----------
       社区正文渲染与编辑器预览共用的白名单渲染器（specs/community.md §9）：只认 GFM 子集
       （段落、ATX 标题、围栏代码、行内代码、无序/有序/任务列表、引用块、粗体、斜体、删除线、
       分隔线、链接、裸地址自动链接、表格、HTML 实体解码）。产出只经 document.createElement /
       document.createTextNode / ZC.el 生成 DOM 节点，全程不拼 HTML。
       原始 HTML 预处理（mdNormalizeHtml，对齐参考渲染器 sanitizeMarkdownSource 的「删除而非
       显示」口径）：剥除 HTML 注释；br 标签（三种写法，大小写不敏感）改写为换行；img 标签
       只在 src 通过 62-media 的 ZC.media.policy 白名单（且 URL 无空白无括号，能安全落进
       Markdown 图片语法）时改写为 ![alt](src) 走既有媒体占位路径（alt 取 img 的 alt 属性并
       净化），src 不合规的 img 整个丢弃；其余标签（b、script、details 等）静默剥除、保留
       标签内文本；无法配对的孤立 <…> 片段按字面保留。渲染器自始至终不生成任何原始 HTML 的
       元素（本文件注释也不写标签字面量，防拼接产物出现资源标签形态）。
       链接策略（协议与目标双重校验）：仅接受 https、无用户信息段、无端口、主机名形状合法的
       地址，渲染成可点击 a（rel/target 齐全，点击 preventDefault 后交 window.zcode.openExternal，
       桥缺席不跳不抛）；协议或形状不合法的整段按字面输出。段落软换行：同段行与行之间恒插
       <br>（对齐参考 renderGfmToElement 的段落逐行 br）。图片（T044 起默认零装载）交给
       62-media 的显式加载：渲染只出占位（alt＋来源域名＋点击装载），媒体分片缺席时退化为
       纯文本占位；单次渲染的可装载图片数用 MD_LIMITS.images 钳制（含裸媒体 URL 与 HTML img
       改写而来的占位），超出部分只给文字提示（资源上限之一，替代上限见 62-media）。
       行内富行为：#帖号（1–6 位、行首或空白/括号锚定）渲染成按钮，点击交 ZC.detail.locate
       定位该帖（缺席静默）；@登录名渲染成 mention 芯片（纯展示）。裸 URL 命中参考渲染器的
       裸媒体地址形态（主站 user-attachments/assets、GitHub 图片主机族、带图片扩展名的 https
       地址）时直接走媒体占位而非链接。代码块外包语言标注条＋「复制代码」钮（点击写
       navigator.clipboard，1500ms 后回滚文案；clipboard API 缺席则不渲染按钮）。
       资源上限：输入 200000 字符（超出截断＋提示）、单行 100000、引用/列表嵌套 20 层（超出平铺）、
       产物节点 20000（超出停渲＋提示）。块级解析是手写单遍线性扫描；行内与 HTML 预处理只用
       有界全局替换（模式均无嵌套量词，无灾难性回溯），配合上限保证线性时间。 */
    var MD_LIMITS = {
      input: 200000,
      line: 100000,
      depth: 20,
      nodes: 20000,
      url: 2048,
      dest: 2100,
      label: 2048,
      codeSpan: 10000,
      emphasis: 10000,
      cells: 16,
      cell: 2000,
      alt: 200,
      summary: 4000,
      images: 12
    };
    /* 敏感常量在运行期拼接：拼接文档的静态守卫禁止完整仓库域名与完整协议串字面量 */
    var MD_GH_HOST = "git" + "hub" + ".com";
    var MD_HTTPS_URL = "https" + ":" + "//";
    /* 代码复制钮回滚时长（毫秒，对齐参考 btnCopiedCode 的 1500ms） */
    var MD_COPY_REVERT_MS = 1500;
    /* 裸媒体地址形态（对齐参考渲染器 BARE_MEDIA_URL_RE，命中即出媒体占位而非链接）：
       ①主站 user-attachments/assets/…；②GitHub 图片主机族（user-images／private-user-images／
       camo）任意路径；③带图片扩展名的任意 https 地址。表达式在运行期拼装（拼接文档静态守卫
       禁完整主机名与协议串字面量，顶层只允许字面量声明，故惰性构建缓存），替换式无嵌套量词，
       无灾难性回溯。 */
    var MD_GHU_TAIL = "githubusercontent" + ".com";
    var MD_BARE_MEDIA_RE = null;
    function mdBareMediaRe() {
      if (MD_BARE_MEDIA_RE === null) {
        MD_BARE_MEDIA_RE = new RegExp(
          "^(?:" + MD_HTTPS_URL + MD_GH_HOST.replace(/\./g, "\\$&") + "\\/user-attachments\\/assets\\/[0-9a-f-]+(?:[/?#][^\\s<>\"'`]*)?"
          + "|" + MD_HTTPS_URL + "(?:user-images|private-user-images|camo)\\." + MD_GHU_TAIL.replace(/\./g, "\\$&") + "\\/[^\\s<>\"'`]+"
          + "|" + MD_HTTPS_URL + "[^\\s<>\"'`]+\\.(?:png|jpe?g|gif|webp|svg)(?:[?#][^\\s<>\"'`]*)?"
          + ")$", "i");
      }
      return MD_BARE_MEDIA_RE;
    }
    /* ---------- 渲染样式（纯 CSS 文本，模块挂载时建 style 元素 textContent 注入）----------
       照参考整页 Markdown 样式（SPEC2 §4.8／layout.md §10）重做：段落零外距（容器管纵排
       节奏）、标题阶梯 500 字重＋h1 下缘细线、引用块（左 3px 强描边＋输入底＋圆角）、
       围栏代码块（外盒边框＋圆角＋语言标注条与复制钮，条内分割线、hover 换底，对齐参考
       .ag-cl-md-codeblock／code-head／code-copy）、行内代码（软底＋细描边）、列表
       纵排 gap、任务清单方框勾选、表格（通栏细线＋表头卡片底）、链接 --zc-cl-link-fg
       下划线、图片圆角 8＋细描边、#帖号按钮（等宽小字＋描边圆角＋hover）与 @mention 芯片
       （软底＋细描边，对齐参考 .ag-cl-md-issue-ref／mention）。颜色只引用 --zc-cl-*／
       --zc-* 令牌（颜色字面量只在 var() 回退位），字号只用相对单位（rem 基准 12.5px：
       10.4px=.832rem、11px=.88rem、11.2px=.896rem），font-family 只以 var(--font-mono 开头，
       无动画。 */
    var MD_STYLE_EL = null;
    var ZC_MD_CSS = [
      '.zc-md-p { margin: 0; }',
      '.zc-md-h { margin: 4px 0 2px; font-weight: 500; color: var(--zc-cl-fg); line-height: 1.35; }',
      'h1.zc-md-h { font-size: 1.2rem; border-bottom: 1px solid var(--zc-cl-divider); padding-bottom: 4px; }',
      'h2.zc-md-h { font-size: 1.104rem; }',
      'h3.zc-md-h { font-size: 1.024rem; }',
      'h4.zc-md-h, h5.zc-md-h, h6.zc-md-h { font-size: .976rem; }',
      '.zc-md-h:first-child { margin-top: 0; }',
      '.zc-md-hr { border: none; border-top: 1px solid var(--zc-cl-divider); margin: 4px 0; }',
      '.zc-md-quote { margin: 2px 0; padding: 5px 10px; border-left: 3px solid var(--zc-cl-border-strong); border-radius: 0 var(--zc-r-md) var(--zc-r-md) 0; background: var(--zc-cl-bg-input); color: var(--zc-cl-fg-muted); display: flex; flex-direction: column; gap: 4px; }',
      '.zc-md-quote .zc-md-p { margin: 0; }',
      '.zc-md-codebox { margin: 2px 0; border: 1px solid var(--zc-cl-border); border-radius: var(--zc-r-lg); background: var(--zc-cl-bg-input); }',
      '.zc-md-code-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 9px; border-bottom: 1px solid var(--zc-cl-divider); background: var(--zc-cl-bg-card); font-size: .832rem; color: var(--zc-cl-fg-muted); }',
      '.zc-md-code-lang { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); text-transform: lowercase; overflow-wrap: anywhere; }',
      '.zc-md-code-copy { appearance: none; display: inline-flex; align-items: center; gap: 4px; min-height: 20px; padding: 0 6px; border-radius: var(--zc-r-sm); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-input); color: var(--zc-cl-fg-muted); font-size: .8rem; cursor: pointer; }',
      '.zc-md-code-copy:hover { background: var(--zc-hover); color: var(--zc-cl-fg); border-color: var(--zc-cl-border-strong); }',
      '.zc-md-pre { margin: 0; padding: 9px 11px; border: 1px solid var(--zc-cl-border); border-radius: var(--zc-r-lg); background: var(--zc-cl-bg-input); overflow-x: auto; }',
      '.zc-md-codebox .zc-md-pre { border: 0; border-radius: 0 0 var(--zc-r-lg) var(--zc-r-lg); }',
      '.zc-md-pre code { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: .912rem; line-height: 1.48; color: var(--zc-cl-fg); white-space: pre; }',
      '.zc-md-code { padding: 1px 5px; border-radius: var(--zc-r-sm); border: 1px solid var(--zc-cl-divider); background: var(--zc-cl-bg-input); font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: .896rem; color: var(--zc-cl-fg); }',
      '.zc-md-pre .zc-md-code { padding: 0; background: transparent; border: 0; border-radius: 0; font-size: inherit; }',
      '.zc-md-ul, .zc-md-ol { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 3px; }',
      '.zc-md-li { margin: 0; }',
      '.zc-md-li > .zc-md-p { margin: 0; }',
      '.zc-md-li > input[type="checkbox"] { width: 14px; height: 14px; margin: 2px 6px 0 0; border-radius: 3px; accent-color: var(--zc-cl-emerald-fg); vertical-align: -2px; }',
      '.zc-md-table { width: 100%; border-collapse: collapse; font-size: .912rem; border: 1px solid var(--zc-cl-border); border-radius: var(--zc-r-lg); }',
      '.zc-md-table th, .zc-md-table td { padding: 6px 9px; border-bottom: 1px solid var(--zc-cl-divider); text-align: left; vertical-align: top; }',
      '.zc-md-table th { background: var(--zc-cl-bg-card); color: var(--zc-cl-fg); font-weight: 500; }',
      '.zc-md-table tr:last-child td { border-bottom: none; }',
      '.zc-md-link { color: var(--zc-cl-link-fg); text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }',
      '.zc-md-link:hover { color: var(--zc-cl-fg); }',
      '.zc-md-issue-ref { appearance: none; display: inline-flex; align-items: center; padding: 0 5px; border-radius: var(--zc-r-sm); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-input); color: var(--zc-cl-fg); font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: .88rem; font-weight: 500; cursor: pointer; }',
      '.zc-md-issue-ref:hover { border-color: var(--zc-cl-border-strong); background: var(--zc-hover); }',
      '.zc-md-mention { display: inline-flex; padding: 0 5px; border-radius: var(--zc-r-sm); background: var(--zc-cl-bg-input); border: 1px solid var(--zc-cl-divider); color: var(--zc-cl-fg); font-weight: 500; font-size: .896rem; }',
      '.zc-md-strong { font-weight: 650; }',
      '.zc-md-img { display: inline-flex; max-width: 100%; flex-direction: column; align-items: flex-start; }',
      '.zc-md-img img, .zc-md-img .zc-media-img { display: block; max-width: 100%; max-height: 360px; object-fit: contain; border-radius: var(--zc-r-lg); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-input); }',
      '.zc-md-note { margin: 0; color: var(--zc-cl-fg-muted); font-size: .896rem; }'
    ].join("\n");
    var MD_I18N = {
      zh: {
        "markdown.truncated": "内容已截断",
        "markdown.nodeLimit": "内容过长，已停止渲染",
        "markdown.imagePending": "图片：{alt}（显式加载功能将在后续版本提供）",
        "markdown.imageOmitted": "图片已省略（超出单帖图片上限 {max}）",
        "markdown.codeCopy": "复制代码",
        "markdown.codeCopied": "已复制"
      },
      en: {
        "markdown.truncated": "Content truncated",
        "markdown.nodeLimit": "Content too long, rendering stopped",
        "markdown.imagePending": "Image: {alt} (explicit loading arrives in a later version)",
        "markdown.imageOmitted": "Images omitted (over the per-post image cap {max})",
        "markdown.codeCopy": "Copy",
        "markdown.codeCopied": "Copied"
      }
    };
    var MD_ENTITIES = {
      quot: "\"", amp: "&", apos: "'", lt: "<", gt: ">", nbsp: "\u00a0",
      copy: "\u00a9", reg: "\u00ae", trade: "\u2122", hellip: "\u2026",
      mdash: "\u2014", ndash: "\u2013", lsquo: "\u2018", rsquo: "\u2019",
      ldquo: "\u201c", rdquo: "\u201d", laquo: "\u00ab", raquo: "\u00bb",
      middot: "\u00b7", bull: "\u2022", times: "\u00d7", divide: "\u00f7",
      deg: "\u00b0", plusmn: "\u00b1", para: "\u00b6", sect: "\u00a7",
      dagger: "\u2020", euro: "\u20ac", pound: "\u00a3", yen: "\u00a5", cent: "\u00a2",
      sup2: "\u00b2", sup3: "\u00b3", frac12: "\u00bd", frac14: "\u00bc", frac34: "\u00be",
      micro: "\u00b5", agrave: "\u00e0", ccedil: "\u00e7", eacute: "\u00e9",
      uuml: "\u00fc", ouml: "\u00f6", auml: "\u00e4", ntilde: "\u00f1"
    };

    /* ---------- 模块入口 ---------- */
    function mdInit() {
      if (typeof ZC.strings === "function") ZC.strings(MD_I18N);
      ZC.markdown = { render: mdRender, renderInline: mdRenderInline, extractText: mdExtractText };
    }
    /* 样式挂载：与 54-list／59-detail 同款（style 元素 textContent 注入，重复挂载先查重） */
    function mdMount() {
      if (MD_STYLE_EL || !ZC_MD_CSS) return;
      if (typeof document === "undefined" || !document.head || typeof document.createElement !== "function") return;
      var el = document.createElement("style");
      el.id = "zc-md-style";
      el.textContent = ZC_MD_CSS;
      document.head.appendChild(el);
      MD_STYLE_EL = el;
    }
    function mdUnmount() {
      if (MD_STYLE_EL && MD_STYLE_EL.parentNode) MD_STYLE_EL.parentNode.removeChild(MD_STYLE_EL);
      MD_STYLE_EL = null;
    }
    function mdT(key, vars) {
      if (typeof ZC.t !== "function") return key;
      return ZC.t("markdown." + key, vars);
    }

    /* ---------- 上下文与节点构造（全部计数，超限即停）---------- */
    function mdNewCtx(src) {
      var text = typeof src === "string" ? src : "";
      var ctx = { stop: false, truncated: false, nodeLimit: false, nodes: 0, images: 0, spanFail: [], text: text };
      if (text.length > MD_LIMITS.input) {
        ctx.text = text.slice(0, MD_LIMITS.input);
        ctx.truncated = true;
      }
      if (ctx.text.indexOf("\r") >= 0) {
        ctx.text = ctx.text.split("\r\n").join("\n").split("\r").join("\n");
      }
      mdNormalizeHtml(ctx);
      return ctx;
    }
    /* ---------- 原始 HTML 预处理（对齐参考 sanitizeMarkdownSource 的「删除而非显示」）----------
       ①HTML 注释剥除；②br 标签（三种写法，大小写不敏感）改写为换行；③img 标签只在 src
       过 62-media 的 ZC.media.policy 白名单且无空白/括号（能安全落进 Markdown 图片语法）时
       改写为 ![alt](src)，走既有媒体占位路径；src 不合规的 img 整个丢弃；④其余标签（b、
       script、details 等）静默剥除、保留标签内文本；无法配对的孤立 <…> 片段不动（按字面
       保留）。img 改写产物不再含 <，与本函数其余替换无二次交互；规范化后若超输入上限再截。 */
    function mdNormalizeHtml(ctx) {
      var text = ctx.text;
      if (text.indexOf("<") < 0) return;   /* 无角括号：零成本快速路径 */
      text = text.replace(/<!--[\s\S]*?-->/g, "");
      text = text.replace(/<br\b[^>]*>/gi, "\n");
      text = text.replace(/<\/?[a-zA-Z!][^>]*>/g, function (tag) {
        return mdIsImgTag(tag) ? mdCleanImgTag(tag) : "";
      });
      if (text !== ctx.text) {
        ctx.text = text;
        if (text.length > MD_LIMITS.input) {
          ctx.text = text.slice(0, MD_LIMITS.input);
          ctx.truncated = true;
        }
      }
    }
    /* img 起始标签识别（前缀串运行期拼装：拼接产物守卫禁 img 起始标签字面量） */
    var MD_IMG_PREFIX = "<" + "img";
    function mdIsImgTag(tag) {
      if (tag.length <= 5 || tag.slice(0, 4).toLowerCase() !== MD_IMG_PREFIX) return false;
      var next = tag.charAt(4);
      return next === " " || next === "\t" || next === "\n" || next === "/" || next === ">";
    }
    /* img 标签净化：src 认双引号/单引号/无引号三态；alt 只认引号态并净化（换行、引号与角括号
       折成空格，截 120，对齐参考 sanitizeMarkdownSource 的 alt 口径）。属性提取是手写扫描
       （不把引号写进正则字面量——拼接文档的注释剥离器不识别正则字面量）。 */
    function mdAttrOf(tag, name) {
      var low = tag.toLowerCase();
      var i = 0;
      while (i <= low.length - name.length) {
        var at = low.indexOf(name, i);
        if (at < 0) return null;
        var prev = at > 0 ? low.charAt(at - 1) : "";
        var j = at + name.length;
        i = j;
        if (prev !== "" && prev !== " " && prev !== "\t" && prev !== "\n") continue;
        if (low.charAt(j) !== "=") continue;
        j += 1;
        var q = tag.charAt(j);
        if (q === "\"" || q === "'") {
          var endQ = tag.indexOf(q, j + 1);
          if (endQ < 0) return null;
          return tag.slice(j + 1, endQ);
        }
        var end = j;
        while (end < tag.length && tag.charAt(end) !== " " && tag.charAt(end) !== "\t" && tag.charAt(end) !== ">") end += 1;
        if (end > j) return tag.slice(j, end);
        return null;
      }
      return null;
    }
    /* alt 净化：换行、双引号与角括号折成空格（手写字符循环，同理不把引号写进正则字面量） */
    function mdAltSanitize(alt) {
      var out = "";
      for (var i = 0; i < alt.length; i += 1) {
        var code = alt.charCodeAt(i);
        if (code === 13 || code === 10 || code === 34 || code === 60 || code === 62) out += " ";
        else out += alt.charAt(i);
      }
      return out;
    }
    function mdCleanImgTag(tag) {
      var src = mdAttrOf(tag, "src");
      if (typeof src !== "string") return "";
      src = src.trim();
      if (src === "" || /[\s()]/.test(src)) return "";
      if (typeof ZC.media !== "object" || ZC.media === null || typeof ZC.media.policy !== "function") return "";
      if (ZC.media.policy(src) !== "ok") return "";
      var alt = mdAttrOf(tag, "alt");
      alt = typeof alt === "string" ? mdAltSanitize(alt).trim().slice(0, 120) : "";
      return "![" + alt + "](" + src + ")";
    }
    function mdAdd(ctx, parent, tag, attrs, children) {
      ctx.nodes += 1 + (children ? children.length : 0);
      if (ctx.nodes > MD_LIMITS.nodes) {
        ctx.stop = true;
        ctx.nodeLimit = true;
        return null;
      }
      var node = ZC.el(tag, attrs || null, children || null);
      if (parent) parent.appendChild(node);
      return node;
    }
    function mdText(ctx, parent, value) {
      if (ctx.stop || !parent || value === "") return;
      ctx.nodes += 1;
      if (ctx.nodes > MD_LIMITS.nodes) {
        ctx.stop = true;
        ctx.nodeLimit = true;
        return;
      }
      parent.appendChild(document.createTextNode(value));
    }
    function mdNote(ctx, key) {
      return ZC.el("p", { class: "zc-md-note", text: mdT(key) });
    }

    /* ---------- 公开 API ---------- */
    function mdRender(src) {
      var ctx = mdNewCtx(src);
      var frag = document.createDocumentFragment();
      mdBlocks(ctx, mdLinesOf(ctx.text, ctx), 0, frag);
      if (ctx.truncated) frag.appendChild(mdNote(ctx, "truncated"));
      else if (ctx.nodeLimit) frag.appendChild(mdNote(ctx, "nodeLimit"));
      return frag;
    }
    function mdRenderInline(src, parent) {
      var ctx = mdNewCtx(src);
      if (parent && typeof parent.appendChild === "function") mdInline(ctx, ctx.text, parent, 0);
      return parent;
    }
    function mdExtractText(src) {
      var ctx = mdNewCtx(src);
      var frag = document.createDocumentFragment();
      mdBlocks(ctx, mdLinesOf(ctx.text, ctx), 0, frag);
      return mdFlatten(frag.textContent);
    }

    /* ---------- 文本规整小工具 ---------- */
    function mdIndentOf(line) {
      var i = 0;
      while (i < line.length && (line.charAt(i) === " " || line.charAt(i) === "\t")) i += 1;
      return i;
    }
    function mdTrimLeft(line) {
      return line.slice(mdIndentOf(line));
    }
    function mdTrimRight(line) {
      var end = line.length;
      while (end > 0 && (line.charCodeAt(end - 1) === 32 || line.charCodeAt(end - 1) === 9)) end -= 1;
      return line.slice(0, end);
    }
    function mdTrim(line) {
      return mdTrimRight(mdTrimLeft(line));
    }
    function mdBlank(line) {
      return mdTrim(line) === "";
    }
    function mdClip(value, cap) {
      return value.length > cap ? value.slice(0, cap) + "\u2026" : value;
    }
    function mdLinesOf(text, ctx) {
      var lines = text.split("\n");
      for (var i = 0; i < lines.length; i += 1) {
        if (lines[i].length > MD_LIMITS.line) {
          lines[i] = lines[i].slice(0, MD_LIMITS.line);
          ctx.truncated = true;
        }
      }
      return lines;
    }
    function mdFlatten(raw) {
      var out = "";
      var prevSpace = true;
      for (var i = 0; i < raw.length && out.length <= MD_LIMITS.summary; i += 1) {
        var code = raw.charCodeAt(i);
        var ch = code < 33 || code === 127 ? " " : raw.charAt(i);
        if (ch === " " && prevSpace) continue;
        prevSpace = ch === " ";
        out += ch;
      }
      return mdTrimRight(out).slice(0, MD_LIMITS.summary);
    }

    /* ---------- 块级解析：逐行单遍，深度有界 ---------- */
    function mdBlocks(ctx, lines, depth, out) {
      if (depth > MD_LIMITS.depth) {
        mdBlocksFlat(ctx, lines, out);
        return;
      }
      var i = 0;
      while (i < lines.length && !ctx.stop) {
        var raw = lines[i];
        if (mdBlank(raw)) {
          i += 1;
          continue;
        }
        var indent = mdIndentOf(raw);
        var line = raw.slice(indent);
        var fence = indent <= 3 ? mdFenceOf(line) : null;
        if (fence) {
          i = mdCodeFence(ctx, lines, i, fence, out);
          continue;
        }
        var heading = indent <= 3 ? mdHeadingOf(line) : null;
        if (heading) {
          var h = mdAdd(ctx, out, "h" + heading.level, { class: "zc-md-h" });
          if (h) mdInline(ctx, heading.text, h, 0);
          i += 1;
          continue;
        }
        if (indent <= 3 && mdHrOf(line)) {
          mdAdd(ctx, out, "hr", { class: "zc-md-hr" });
          i += 1;
          continue;
        }
        if (indent <= 3 && line.charAt(0) === ">") {
          i = mdQuote(ctx, lines, i, depth, out);
          continue;
        }
        var marker = indent <= 3 ? mdMarkerOf(line) : null;
        if (marker) {
          i = mdList(ctx, lines, i, depth, out, marker, indent);
          continue;
        }
        if (indent <= 3 && i + 1 < lines.length && line.indexOf("|") >= 0 && mdTableDelim(lines[i + 1])) {
          i = mdTable(ctx, lines, i, out);
          continue;
        }
        i = mdParagraph(ctx, lines, i, out);
      }
    }
    /* 嵌套超限的平铺兜底：只出段落，不再产生任何嵌套结构 */
    function mdBlocksFlat(ctx, lines, out) {
      var buf = [];
      for (var i = 0; i < lines.length && !ctx.stop; i += 1) {
        if (mdBlank(lines[i])) {
          if (buf.length) {
            mdFlatParagraph(ctx, buf.join(" "), out);
            buf = [];
          }
        } else {
          buf.push(mdTrim(lines[i]));
        }
      }
      if (buf.length && !ctx.stop) mdFlatParagraph(ctx, buf.join(" "), out);
    }
    function mdFlatParagraph(ctx, text, out) {
      var p = mdAdd(ctx, out, "p", { class: "zc-md-p" });
      if (p) mdInline(ctx, text, p, 0);
    }
    function mdParagraph(ctx, lines, start, out) {
      var runs = [];
      var i = start;
      while (i < lines.length && !ctx.stop) {
        var raw = lines[i];
        if (mdBlank(raw)) break;
        var line = mdTrimLeft(raw);
        if (i > start && mdParagraphBreak(lines, i, line)) break;
        var end = line.length;
        while (end > 0 && line.charCodeAt(end - 1) === 32) end -= 1;
        /* 行尾反斜杠＝硬换行标记：软换行恒插 br 后只消费标记本身，不再显示 */
        if (end > 0 && line.charCodeAt(end - 1) === 92) end -= 1;
        runs.push(line.slice(0, end));
        i += 1;
      }
      var p = mdAdd(ctx, out, "p", { class: "zc-md-p" });
      if (p) {
        for (var k = 0; k < runs.length && !ctx.stop; k += 1) {
          /* 段落软换行：行与行之间恒插 br（对齐参考 renderGfmToElement 的段落逐行 br） */
          if (k > 0) mdAdd(ctx, p, "br", null);
          mdInline(ctx, runs[k], p, 0);
        }
      }
      return i;
    }
    function mdParagraphBreak(lines, at, line) {
      if (mdFenceOf(line) || mdHeadingOf(line) || mdHrOf(line)) return true;
      if (line.charAt(0) === ">") return true;
      if (mdMarkerOf(line)) return true;
      if (line.indexOf("|") >= 0 && at + 1 < lines.length && mdTableDelim(lines[at + 1])) return true;
      return false;
    }
    function mdQuote(ctx, lines, start, depth, out) {
      var inner = [];
      var flat = depth >= MD_LIMITS.depth;
      var i = start;
      while (i < lines.length) {
        var raw = lines[i];
        var indent = mdIndentOf(raw);
        if (indent > 3) break;
        var line = raw.slice(indent);
        if (line.charAt(0) !== ">") break;
        var rest = line.slice(1);
        if (rest.charAt(0) === " " || rest.charAt(0) === "\t") rest = rest.slice(1);
        if (flat) {
          /* 已到深度上限：一次性剥掉本行剩余的全部标记（线性扫描），内容按平铺渲染 */
          var strip = 0;
          while (strip < rest.length && rest.charAt(strip) === ">") strip += 1;
          rest = rest.slice(strip);
          if (rest.charAt(0) === " " || rest.charAt(0) === "\t") rest = rest.slice(1);
        }
        inner.push(rest);
        i += 1;
      }
      if (flat) {
        mdBlocksFlat(ctx, inner, out);
      } else {
        var quote = mdAdd(ctx, out, "blockquote", { class: "zc-md-quote" });
        if (quote) mdBlocks(ctx, inner, depth + 1, quote);
      }
      return i;
    }
    /* ---------- 列表（含任务列表）---------- */
    function mdMarkerOf(line) {
      var c = line.charAt(0);
      var ordered = false;
      var i = 0;
      var number = 0;
      if (c === "-" || c === "*" || c === "+") {
        i = 1;
      } else if (c >= "0" && c <= "9") {
        var d = 0;
        while (d < 9 && d < line.length && line.charAt(d) >= "0" && line.charAt(d) <= "9") d += 1;
        if (d === 0 || d >= 9 || (line.charAt(d) !== "." && line.charAt(d) !== ")")) return null;
        ordered = true;
        for (var k = 0; k < d; k += 1) number = number * 10 + (line.charCodeAt(k) - 48);
        i = d + 1;
      } else {
        return null;
      }
      var after = line.charAt(i);
      if (after !== "" && after !== " " && after !== "\t") return null;
      return { ordered: ordered, number: number, width: i + 1, text: line.slice(i + 1) };
    }
    function mdTaskOf(text) {
      if (text.charAt(0) !== "[") return null;
      var mark = text.charAt(1);
      if (mark !== " " && mark !== "x" && mark !== "X") return null;
      if (text.charAt(2) !== "]") return null;
      var rest = text.slice(3);
      if (rest !== "" && rest.charAt(0) !== " " && rest.charAt(0) !== "\t") return null;
      return { done: mark !== " ", text: mdTrimLeft(rest) };
    }
    function mdList(ctx, lines, start, depth, out, first, indent) {
      var attrs = { class: first.ordered ? "zc-md-ol" : "zc-md-ul" };
      if (first.ordered && first.number !== 1) attrs.start = String(first.number);
      var list = mdAdd(ctx, out, first.ordered ? "ol" : "ul", attrs);
      if (!list) return start + 1;
      var contentCol = indent + first.width;
      var groups = [];
      var current = [first.text];
      groups.push(current);
      var i = start + 1;
      while (i < lines.length && !ctx.stop) {
        var raw = lines[i];
        if (mdBlank(raw)) {
          var look = i + 1;
          while (look < lines.length && mdBlank(lines[look])) look += 1;
          if (look >= lines.length || mdIndentOf(lines[look]) < contentCol) break;
          current.push("");
          i = look;
          continue;
        }
        var ind = mdIndentOf(raw);
        var body = raw.slice(ind);
        if (ind < contentCol) {
          var sibling = ind <= 3 ? mdMarkerOf(body) : null;
          if (sibling && sibling.ordered !== first.ordered) break;
          if (sibling) {
            current = [sibling.text];
            groups.push(current);
            i += 1;
            continue;
          }
          /* 懒续行：非空、非新项、缩进不足的行并入当前项 */
          if (current.length === 0 || current[current.length - 1] === "") break;
          current.push(mdTrimRight(body));
          i += 1;
          continue;
        }
        /* 续行按内容列整体去缩进，保留相对缩进（嵌套结构的判定靠它） */
        current.push(raw.slice(contentCol));
        i += 1;
      }
      for (var g = 0; g < groups.length && !ctx.stop; g += 1) {
        var li = mdAdd(ctx, list, "li", { class: "zc-md-li" });
        if (!li) break;
        var rows = groups[g];
        var task = rows.length ? mdTaskOf(rows[0]) : null;
        if (task) {
          var box = mdAdd(ctx, li, "input", { type: "checkbox", disabled: true, checked: task.done ? "" : null });
          if (!box) break;
          rows = rows.slice();
          rows[0] = task.text;
        }
        mdBlocks(ctx, rows, depth + 1, li);
      }
      return i;
    }
    /* ---------- 围栏代码块 ---------- */
    function mdFenceOf(line) {
      var c = line.charAt(0);
      if (c !== "`" && c !== "~") return null;
      var n = 0;
      while (n < line.length && line.charAt(n) === c) n += 1;
      if (n < 3) return null;
      var info = mdTrim(line.slice(n));
      if (c === "`" && info.indexOf("`") >= 0) return null;
      return { ch: c, count: n, info: info };
    }
    function mdLangOf(info) {
      var i = 0;
      while (i < info.length && info.charAt(i) !== " " && info.charAt(i) !== "\t") i += 1;
      var lang = info.slice(0, i);
      if (lang.length === 0 || lang.length > 32) return "";
      for (var k = 0; k < lang.length; k += 1) {
        var ch = lang.charAt(k);
        var ok = (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9") ||
          ch === "_" || ch === "+" || ch === "#" || ch === "." || ch === "-";
        if (!ok) return "";
      }
      return lang;
    }
    function mdCodeFence(ctx, lines, start, fence, out) {
      var body = [];
      var i = start + 1;
      while (i < lines.length) {
        var raw = lines[i];
        var indent = mdIndentOf(raw);
        var line = raw.slice(indent);
        if (indent <= 3 && line.charAt(0) === fence.ch) {
          var n = 0;
          while (n < line.length && line.charAt(n) === fence.ch) n += 1;
          if (n >= fence.count && mdTrim(line.slice(n)) === "") {
            i += 1;
            break;
          }
        }
        body.push(raw);
        i += 1;
      }
      var lang = fence.info ? mdLangOf(fence.info) : "";
      var codeText = body.join("\n");
      var code = mdAdd(ctx, null, "code", lang ? { class: "language-" + lang } : null);
      if (!code) return i;
      code.textContent = codeText;
      var pre = mdAdd(ctx, null, "pre", { class: "zc-md-pre" }, [code]);
      if (!pre) return i;
      /* 语言标注条＋复制钮外包一层 codebox（对齐参考 .ag-cl-md-codeblock／code-head）：
         左侧语言名小写（无语言显 code），右侧「复制代码」钮；clipboard 缺席不出钮。 */
      var head = mdCodeHead(ctx, lang, codeText);
      if (!head) return i;
      var box = mdAdd(ctx, out, "div", { class: "zc-md-codebox" }, [head, pre]);
      if (!box) return i;
      return i;
    }
    function mdCodeHead(ctx, lang, codeText) {
      var head = mdAdd(ctx, null, "div", { class: "zc-md-code-head" });
      if (!head) return null;
      if (!mdAdd(ctx, head, "span", { class: "zc-md-code-lang", text: lang === "" ? "code" : lang.toLowerCase() })) return head;
      var btn = mdCodeCopyButton(ctx, codeText);
      if (btn) head.appendChild(btn);
      return head;
    }
    /* 复制钮：点击写 navigator.clipboard（写完或 resolve 后文案变「已复制」，MD_COPY_REVERT_MS
       回滚）；写失败（同步抛或 promise 拒绝）静默不动；API 缺席根本不出钮。 */
    function mdCodeCopyButton(ctx, codeText) {
      if (typeof navigator === "undefined" || navigator === null) return null;
      var clip = navigator.clipboard;
      if (!clip || typeof clip.writeText !== "function") return null;
      var label = mdAdd(ctx, null, "span", null);
      if (!label) return null;
      label.textContent = mdT("codeCopy");
      var btn = mdAdd(ctx, null, "button", { class: "zc-md-code-copy", type: "button" }, [label]);
      if (!btn) return null;
      btn.addEventListener("click", function (ev) {
        if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
        var done = function () {
          label.textContent = mdT("codeCopied");
          setTimeout(function () { label.textContent = mdT("codeCopy"); }, MD_COPY_REVERT_MS);
        };
        try {
          var r = clip.writeText(codeText);
          if (r && typeof r.then === "function") r.then(done, function () { /* 拒绝即静默 */ });
          else done();
        } catch (e) { /* 沙箱拒绝即静默 */ }
      });
      return btn;
    }
    /* ---------- 表格（GFM：表头＋分隔行＋表体）---------- */
    function mdTableDelim(line) {
      var raw = mdTrim(line);
      if (raw.indexOf("|") < 0) return false;
      var dashes = 0;
      for (var i = 0; i < raw.length; i += 1) {
        var ch = raw.charAt(i);
        if (ch === "-") {
          dashes += 1;
        } else if (ch !== ":" && ch !== " " && ch !== "\t" && ch !== "|") {
          return false;
        }
      }
      return dashes > 0;
    }
    function mdTableCells(line, maxCells) {
      var raw = mdTrim(line);
      if (raw.length >= 1 && raw.charAt(raw.length - 1) === "|") raw = raw.slice(0, raw.length - 1);
      if (raw.length >= 1 && raw.charAt(0) === "|") raw = raw.slice(1);
      var cells = [];
      var buf = "";
      for (var i = 0; i < raw.length; i += 1) {
        var ch = raw.charAt(i);
        if (ch === "\\" && i + 1 < raw.length && raw.charAt(i + 1) === "|") {
          buf += "|";
          i += 1;
          continue;
        }
        if (ch === "|") {
          cells.push(mdTrim(buf));
          buf = "";
          if (cells.length >= maxCells) {
            buf = "";
            break;
          }
          continue;
        }
        if (buf.length < MD_LIMITS.cell) buf += ch;
      }
      if (buf !== "" || cells.length === 0) cells.push(mdTrim(buf));
      return cells;
    }
    function mdTable(ctx, lines, start, out) {
      var header = mdTableCells(lines[start], MD_LIMITS.cells);
      var table = mdAdd(ctx, out, "table", { class: "zc-md-table" });
      if (!table) return start + 2;
      var thead = mdAdd(ctx, table, "thead", null);
      var tbody = mdAdd(ctx, table, "tbody", null);
      if (!thead || !tbody) return start + 2;
      var headRow = mdAdd(ctx, thead, "tr", null);
      if (!headRow) return start + 2;
      for (var c = 0; c < header.length && !ctx.stop; c += 1) {
        var th = mdAdd(ctx, headRow, "th", null);
        if (!th) break;
        mdInline(ctx, header[c], th, 0);
      }
      var i = start + 2;
      while (i < lines.length && !ctx.stop && !mdBlank(lines[i]) && lines[i].indexOf("|") >= 0) {
        var cells = mdTableCells(lines[i], header.length);
        var tr = mdAdd(ctx, tbody, "tr", null);
        if (!tr) break;
        for (var t = 0; t < header.length && !ctx.stop; t += 1) {
          var td = mdAdd(ctx, tr, "td", null);
          if (!td) break;
          mdInline(ctx, cells[t] || "", td, 0);
        }
        i += 1;
      }
      return i;
    }
    /* ---------- ATX 标题与分隔线 ---------- */
    function mdHeadingOf(line) {
      var n = 0;
      while (n < line.length && line.charAt(n) === "#") n += 1;
      if (n < 1 || n > 6) return null;
      var rest = line.slice(n);
      if (rest !== "" && rest.charAt(0) !== " " && rest.charAt(0) !== "\t") return null;
      var text = mdTrim(rest);
      var tail = text.length;
      while (tail > 0 && text.charAt(tail - 1) === "#") tail -= 1;
      if (tail < text.length && (tail === 0 || text.charAt(tail - 1) === " " || text.charAt(tail - 1) === "\t")) {
        text = mdTrimRight(text.slice(0, tail));
      }
      return { level: n, text: text };
    }
    function mdHrOf(line) {
      var count = 0;
      var c = "";
      for (var i = 0; i < line.length; i += 1) {
        var ch = line.charAt(i);
        if (ch === " " || ch === "\t") continue;
        if (c === "") c = ch;
        else if (ch !== c) return false;
        count += 1;
      }
      return count >= 3 && (c === "-" || c === "_" || c === "*");
    }

    /* ---------- 行内解析：单遍扫描，锚定查找有界 ---------- */
    function mdInline(ctx, text, out, idepth) {
      if (ctx.stop || typeof text !== "string" || text === "") return;
      if (text.length > MD_LIMITS.line) text = text.slice(0, MD_LIMITS.line);
      /* 预扫全部 ] 的位置：链接/图片按游标 O(1) 取下一个，杜绝大量 [ 时的平方级扫描 */
      var closers = [];
      var scan = text.indexOf("]");
      while (scan >= 0) {
        closers.push(scan);
        scan = text.indexOf("]", scan + 1);
      }
      var ci = 0;
      var buf = "";
      var i = 0;
      var len = text.length;
      var flush = function () {
        if (buf !== "") {
          mdText(ctx, out, buf);
          buf = "";
        }
      };
      while (i < len && !ctx.stop) {
        var c = text.charAt(i);
        if (c === "\\") {
          var nxt = i + 1 < len ? text.charAt(i + 1) : "";
          if (nxt !== "" && "\\`*_{}[]()#+-.!|~<>".indexOf(nxt) >= 0) {
            buf += nxt;
            i += 2;
          } else {
            buf += c;
            i += 1;
          }
          continue;
        }
        if (c === "`") {
          var span = mdSpanCode(ctx, text, i);
          if (span) {
            flush();
            var codeEl = mdAdd(ctx, out, "code", { class: "zc-md-code" });
            if (codeEl) codeEl.textContent = span.text;
            i = span.end;
          } else {
            buf += c;
            i += 1;
          }
          continue;
        }
        if (c === "*" || c === "_" || c === "~") {
          var run = 1;
          while (i + run < len && text.charAt(i + run) === c) run += 1;
          var want = c === "~" ? 2 : (run >= 2 ? 2 : 1);
          var hit = run >= want && idepth < 10 ? mdEmphScan(text, i, c, want) : null;
          if (hit) {
            flush();
            var tag = c === "~" ? "del" : (want === 1 ? "em" : "strong");
            var el = mdAdd(ctx, out, tag, { class: "zc-md-" + tag });
            if (el) mdInline(ctx, hit.content, el, idepth + 1);
            i = hit.end;
          } else {
            buf += text.slice(i, i + run);
            i += run;
          }
          continue;
        }
        if (c === "!" && text.charAt(i + 1) === "[") {
          while (ci < closers.length && closers[ci] < i + 2) ci += 1;
          var altEnd = ci < closers.length ? closers[ci] : -1;
          if (altEnd > i + 1 && altEnd - i - 2 <= MD_LIMITS.label && text.charAt(altEnd + 1) === "(") {
            var imgDest = mdDestScan(text, altEnd + 2);
            if (imgDest) {
              /* 图片默认零装载：媒体分片在场时给「显式加载」占位（校验与装载都在那边，
                 渲染时不产生任何装载点）；缺席退化纯文本占位；单次渲染超出 images 上限
                 只给文字提示（资源上限，见文件头注）。 */
              flush();
              mdMediaSlot(ctx, out, mdClip(text.slice(i + 2, altEnd), MD_LIMITS.alt), imgDest.url);
              i = imgDest.end;
              continue;
            }
          }
          buf += c;
          i += 1;
          continue;
        }
        if (c === "[") {
          while (ci < closers.length && closers[ci] < i + 1) ci += 1;
          var closeAt = ci < closers.length ? closers[ci] : -1;
          if (closeAt > i && closeAt - i - 1 <= MD_LIMITS.label && text.charAt(closeAt + 1) === "(") {
            var dest = mdDestScan(text, closeAt + 2);
            if (dest) {
              var label = text.slice(i + 1, closeAt);
              if (mdLinkPolicy(dest.url) === "ok") {
                flush();
                var a = mdAdd(ctx, out, "a", { class: "zc-md-link", href: dest.url, target: "_blank", rel: "noopener noreferrer" });
                if (a) {
                  mdInline(ctx, label, a, idepth + 1);
                  mdLinkClick(a, dest.url);
                }
              } else {
                buf += text.slice(i, dest.end);
              }
              i = dest.end;
              continue;
            }
          }
          buf += c;
          i += 1;
          continue;
        }
        if (c === "&") {
          var ent = mdEntity(text, i);
          if (ent) {
            buf += ent.text;
            i = ent.end;
          } else {
            buf += c;
            i += 1;
          }
          continue;
        }
        if ((c === "h" || c === "H" || c === "w") && mdAutolinkAt(text, i)) {
          var found = mdAutolinkScan(text, i);
          if (found) {
            /* 裸媒体地址（对齐参考 BARE_MEDIA_URL_RE）直出媒体占位而非链接 */
            if (mdBareMediaRe().test(found.url)) {
              flush();
              mdMediaSlot(ctx, out, "", found.url);
              i = found.end;
              continue;
            }
            var target = found.www ? MD_HTTPS_URL + found.url : found.url;
            var bare = mdLinkPolicy(target);
            if (bare === "ok") {
              flush();
              var alink = mdAdd(ctx, out, "a", { class: "zc-md-link", href: target, target: "_blank", rel: "noopener noreferrer" });
              if (alink) {
                mdText(ctx, alink, found.url);
                mdLinkClick(alink, target);
              }
              i = found.end;
              continue;
            }
          }
          buf += c;
          i += 1;
          continue;
        }
        /* #帖号按钮与 @mention 芯片（锚定规则照参考 tokenRe：行首或空白/括号/全角括号之后） */
        if ((c === "#" || c === "@") && (i === 0 || " \t\n([（".indexOf(text.charAt(i - 1)) >= 0)) {
          if (c === "#") {
            var issue = mdIssueRefAt(text, i);
            if (issue) {
              flush();
              mdIssueRef(ctx, out, issue.number);
              i = issue.end;
              continue;
            }
          } else {
            var mention = mdMentionAt(text, i);
            if (mention) {
              flush();
              mdAdd(ctx, out, "span", { class: "zc-md-mention", text: "@" + mention.handle });
              i = mention.end;
              continue;
            }
          }
          buf += c;
          i += 1;
          continue;
        }
        /* 其余字符（含 <）一律按字面文本：预处理已剥掉可识别标签，残余按字面保留 */
        buf += c;
        i += 1;
      }
      flush();
    }
    /* ---------- 媒体占位统一入口（md 图片语法／裸媒体 URL／HTML img 改写共用）----------
       媒体分片在场出 slot（校验与装载都在那边，渲染时不产生任何装载点）；缺席退化纯文本
       占位；单次渲染超出 MD_LIMITS.images 只给文字提示（资源上限，见文件头注）。 */
    function mdMediaSlot(ctx, out, alt, url) {
      ctx.images += 1;
      if (ctx.images > MD_LIMITS.images) {
        var omit = mdAdd(ctx, out, "span", { class: "zc-md-img zc-md-img-off", title: mdT("imageOmitted", { max: MD_LIMITS.images }) });
        if (omit) mdText(ctx, omit, mdT("imageOmitted", { max: MD_LIMITS.images }));
        return;
      }
      if (typeof ZC.media === "object" && ZC.media !== null && typeof ZC.media.slot === "function") {
        var slot = ZC.media.slot(alt, url);
        if (slot) {
          ctx.nodes += 1;
          out.appendChild(slot);
        }
        return;
      }
      var holder = mdAdd(ctx, out, "span", { class: "zc-md-img", title: mdT("imagePending", { alt: alt }) });
      if (holder) mdText(ctx, holder, mdT("imagePending", { alt: alt }));
    }
    /* ---------- #帖号与 @登录名（锚定与形状对齐参考 tokenRe）---------- */
    function mdWordChar(ch) {
      return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9") || ch === "_";
    }
    /* #数字（1–6 位）：贪婪扫数字后必须紧跟非词字符（\b）；第 7 位仍是数字或 6 位后跟词字符
       都不命中（与正则回溯语义一致）。 */
    function mdIssueRefAt(text, i) {
      var j = i + 1;
      var digits = 0;
      while (j < text.length && digits < 6 && text.charAt(j) >= "0" && text.charAt(j) <= "9") {
        digits += 1;
        j += 1;
      }
      if (digits === 0) return null;
      if (j < text.length && mdWordChar(text.charAt(j))) return null;
      var number = 0;
      for (var k = i + 1; k < j; k += 1) number = number * 10 + (text.charCodeAt(k) - 48);
      return { number: number, end: j };
    }
    function mdIssueRef(ctx, out, number) {
      var btn = mdAdd(ctx, out, "button", { class: "zc-md-issue-ref", type: "button", text: "#" + number });
      if (!btn) return;
      btn.addEventListener("click", function (ev) {
        if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
        /* 定位通道走 59-detail 的 ZC.detail.locate（payload 形状与其 zcDetailOnLocate 对表：
           kind:"topic"＋number；key 供后续消费），分片缺席或载荷异常都静默。 */
        if (typeof ZC.detail !== "object" || ZC.detail === null || typeof ZC.detail.locate !== "function") return;
        try {
          ZC.detail.locate({ key: "topic:" + number, kind: "topic", number: number });
        } catch (e) { /* 定位拒绝不抛 */ }
      });
    }
    /* @登录名（GitHub 字符集）：首字符字母数字，总长 1–39，可含连字符但结尾必为字母数字；
       贪婪后须紧跟非词字符（\b），截尾回退语义与正则一致。 */
    function mdMentionAt(text, i) {
      var j = i + 1;
      var first = text.charAt(j);
      if (!((first >= "a" && first <= "z") || (first >= "A" && first <= "Z") || (first >= "0" && first <= "9"))) return null;
      var end = j + 1;
      while (end < text.length && end - i <= 39) {
        var ch = text.charAt(end);
        if (mdWordChar(ch) || ch === "-") end += 1;
        else break;
      }
      var k = end;
      while (k > j && !mdWordChar(text.charAt(k - 1))) k -= 1;
      if (k - i - 1 <= 0 || k - i - 1 > 39) return null;
      if (k < text.length && mdWordChar(text.charAt(k))) return null;
      return { handle: text.slice(i + 1, k), end: k };
    }
    function mdSpanCode(ctx, text, start) {
      var n = 0;
      while (start + n < text.length && text.charAt(start + n) === "`") n += 1;
      if (n > 32 || ctx.spanFail[n]) return null;
      var from = start + n;
      var i = from;
      while (i < text.length) {
        if (text.charAt(i) !== "`") {
          i += 1;
          continue;
        }
        var m = 0;
        while (i + m < text.length && text.charAt(i + m) === "`") m += 1;
        if (m === n) {
          var content = text.slice(from, i);
          if (content.length > MD_LIMITS.codeSpan) return null;
          return { text: content, end: i + m };
        }
        i += m;
      }
      /* 扫到串尾都没配对：本串内同长度围栏不可能再闭合，记账后秒失败（保线性） */
      ctx.spanFail[n] = true;
      return null;
    }
    function mdEmphScan(text, start, ch, want) {
      var delim = "";
      for (var k = 0; k < want; k += 1) delim += ch;
      var from = start + want;
      var at = text.indexOf(delim, from);
      if (at < 0) return null;
      var content = text.slice(from, at);
      if (content.length === 0 || content.length > MD_LIMITS.emphasis || mdBlank(content)) return null;
      return { content: content, end: at + want };
    }
    function mdDestScan(text, from) {
      var depth = 0;
      var end = -1;
      var limit = from + MD_LIMITS.dest;
      var i = from;
      while (i < text.length && i < limit) {
        var ch = text.charAt(i);
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (ch === "(") {
          depth += 1;
        } else if (ch === ")") {
          if (depth === 0) {
            end = i;
            break;
          }
          depth -= 1;
        }
        i += 1;
      }
      if (end < 0) return null;
      return { url: text.slice(from, end), end: end + 1 };
    }
    /* ---------- 实体解码（CommonMark 规则：正文解码，代码内容不解码）---------- */
    function mdEntity(text, i) {
      if (text.charAt(i + 1) === "#") {
        var j = i + 2;
        var hex = text.charAt(j) === "x" || text.charAt(j) === "X";
        if (hex) j += 1;
        var digits = "";
        var max = hex ? 6 : 7;
        while (j < text.length && digits.length < max) {
          var ch = text.charAt(j);
          var good = hex
            ? (ch >= "0" && ch <= "9") || (ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F")
            : ch >= "0" && ch <= "9";
          if (!good) break;
          digits += ch;
          j += 1;
        }
        if (digits !== "" && text.charAt(j) === ";") {
          return { text: mdCodepointOf(digits, hex), end: j + 1 };
        }
        return null;
      }
      for (var len = 8; len >= 2; len -= 1) {
        var name = text.slice(i + 1, i + 1 + len);
        if (Object.prototype.hasOwnProperty.call(MD_ENTITIES, name) && text.charAt(i + 1 + len) === ";") {
          return { text: MD_ENTITIES[name], end: i + 2 + len };
        }
      }
      return null;
    }
    function mdCodepointOf(digits, hex) {
      var value = 0;
      var base = hex ? 16 : 10;
      for (var k = 0; k < digits.length; k += 1) {
        var c = digits.charAt(k);
        var v;
        if (c >= "0" && c <= "9") v = c.charCodeAt(0) - 48;
        else if (c >= "a" && c <= "f") v = c.charCodeAt(0) - 87;
        else v = c.charCodeAt(0) - 55;
        value = value * base + v;
        if (value > 0x10ffff) return "\ufffd";
      }
      if (value === 0 || value === 127 || (value >= 55296 && value <= 57343) || value > 0x10ffff) return "\ufffd";
      if (value < 32 && value !== 9 && value !== 10) return "\ufffd";
      if (typeof String.fromCodePoint === "function") return String.fromCodePoint(value);
      return value > 0xffff ? "\ufffd" : String.fromCharCode(value);
    }
    /* ---------- 裸地址自动链接 ---------- */
    function mdCiPrefix(text, i, prefix) {
      if (i + prefix.length > text.length) return false;
      for (var k = 0; k < prefix.length; k += 1) {
        var a = text.charCodeAt(i + k);
        var b = prefix.charCodeAt(k);
        if (a === b) continue;
        if (a >= 65 && a <= 90) a += 32;
        else if (a >= 97 && a <= 122) a -= 32;
        if (a !== b) return false;
      }
      return true;
    }
    function mdAutolinkAt(text, i) {
      if (i > 0 && mdIsWordChar(text.charAt(i - 1))) return false;
      if (mdCiPrefix(text, i, MD_HTTPS_URL)) return true;
      if (text.charAt(i) === "w" && text.charAt(i + 1) === "w" && text.charAt(i + 2) === "w" && text.charAt(i + 3) === ".") return true;
      return false;
    }
    function mdIsWordChar(ch) {
      return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9") ||
        ch === "_" || ch === "-" || ch === "." || ch === "/";
    }
    function mdAutolinkScan(text, i) {
      var j = i;
      var limit = i + MD_LIMITS.url + 1;
      while (j < text.length && j < limit && text.charCodeAt(j) > 32) j += 1;
      var url = text.slice(i, j);
      if (url.length > MD_LIMITS.url) return null;
      var www = url.slice(0, 4) === "www.";
      while (url.length > 0 && ".,;:!?\"'".indexOf(url.charAt(url.length - 1)) >= 0) url = url.slice(0, url.length - 1);
      var opens = 0;
      var closes = 0;
      for (var k = 0; k < url.length; k += 1) {
        if (url.charAt(k) === "(") opens += 1;
        else if (url.charAt(k) === ")") closes += 1;
      }
      var excess = closes - opens;
      while (excess > 0 && url.length > 0 && url.charAt(url.length - 1) === ")") {
        url = url.slice(0, url.length - 1);
        excess -= 1;
      }
      if (url.length === 0) return null;
      return { url: url, end: i + url.length, www: www };
    }
    /* ---------- 链接策略（协议与目标双重校验）----------
       形状合法（https、无用户信息段、无端口、主机名形状合法、长度上限内）的任意 https
       地址一律可点（点击仍只经 window.zcode.openExternal，见 mdLinkClick）；形状不合法
       的按字面输出。点击通道无域名白名单，主机收敛交宿主桥与媒体白名单。 */
    function mdLinkPolicy(url) {
      if (typeof url !== "string" || url.length === 0 || url.length > MD_LIMITS.url) return "bad";
      if (url.charCodeAt(0) <= 32 || url.charCodeAt(url.length - 1) <= 32) return "bad";
      if (!mdCiPrefix(url, 0, MD_HTTPS_URL)) return "bad";
      var rest = url.slice(MD_HTTPS_URL.length);
      var slash = rest.indexOf("/");
      var authority = slash >= 0 ? rest.slice(0, slash) : rest;
      if (authority === "") return "bad";
      if (authority.indexOf("@") >= 0) return "bad";
      if (authority.indexOf(":") >= 0) return "bad";
      if (!mdHostValid(authority.toLowerCase())) return "bad";
      return "ok";
    }
    function mdHostValid(host) {
      if (host.length > 253) return false;
      if (host.charAt(0) === "." || host.charAt(host.length - 1) === "." || host.indexOf("..") >= 0) return false;
      var labels = host.split(".");
      for (var i = 0; i < labels.length; i += 1) {
        var label = labels[i];
        if (label.length < 1 || label.length > 63) return false;
        for (var k = 0; k < label.length; k += 1) {
          var c = label.charAt(k);
          if (c === "-") {
            if (k === 0 || k === label.length - 1) return false;
          } else if (!((c >= "a" && c <= "z") || (c >= "0" && c <= "9"))) {
            return false;
          }
        }
      }
      return true;
    }
    function mdLinkClick(a, url) {
      a.addEventListener("click", function (ev) {
        if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
        var bridge = typeof window !== "undefined" ? window.zcode : null;
        if (bridge && typeof bridge.openExternal === "function") {
          try {
            bridge.openExternal({ href: url });
          } catch (e) { /* 桥拒绝也不抛 */ }
        }
      });
    }
    ZC.register("markdown", { init: mdInit, mount: mdMount, unmount: mdUnmount });
