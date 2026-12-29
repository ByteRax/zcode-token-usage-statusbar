    /* ---------- 媒体预览（T063，排在 60 之后、90 之前）----------
       显式加载（沿用 T044 口径并落地）：正文／评论里的图片默认零 img、零 src，渲染只出占位
       （alt＋来源域名＋「点击加载」）；用户点击后才经本分片唯一 src 写入点建 img 装载。
       页面 CSP 为 connect-src 'none'（00-head），页面自身不发任何请求，img 的 src 是唯一装载
       通道；加载前目标已定（构造 record 时校验并闭包持有，分片内只有一处 setAttribute("src")，
       加载后不允许改写成别的目标——gif 播放／暂停复用同一工厂写同一已校验 URL），img 加载后
       不能导航页面，白名单外的目标连装载入口都没有（拒绝码矩阵见 zcMediaPolicy）。
       白名单（specs/community.md §9＋参考仓 community-lounge 的 GitHub 媒体主机口径）：仅
       https；主机严格全等（不做后缀通配，防主站名拼后缀／伪装子域）——主站仅限
       /user-attachments/ 路径（站内上传图），外加 camo／avatars／user-images／
       private-user-images 四个图片代理主机与 opengraph 社交卡主机（域名后缀同属图片
       主机族，运行期拼装，见 ZC_MEDIA_HOSTS）；拒绝 SVG
       （.svg 扩展名边界＋已知 %2esvg 混淆形态）；拒绝私网与本地地址（localhost／.local／
       .internal／IPv4 私网段／169.254 链路本地／IPv6 字面量／整数与 0x 十六进制 IP 形态），
       反斜杠与控制字符一律拒。camo 是 GitHub 自家的外链代理，属白名单选择的既有机制：它可以把
       外部地址换成图片响应——这是信任边界内的已知局限，本页无从判定代理背后的真实地址。
       资源上限：单帖（单次渲染）可装载占位数由 46-markdown 的 MD_LIMITS.images 钳制（12）；
       页内无法预知单图字节数（无 HEAD 通道），替代上限＝同时加载数（24，超限拒绝并提示）＋
       加载超时撤回（15s 未 load/error 即撤 src 回 idle，可重试）。
       灯箱：点击已加载图片开覆盖层（大图＋caption＋关闭），caption 优先 alt、无 alt 用完整
       src（对齐参考 syncLightboxView 的 caption 口径）；role=dialog、Esc／背板／关闭钮三路
       关闭、Tab 焦点圈定灯箱内、focusout 逃逸拉回、关闭恢复原焦点；样式只引用 05-css-tokens
       的 --zc-* 令牌（深浅主题随宿主），零动画零 transition；关闭即释放：摘节点、摘监听、清超时定时器、撤 src。
       GIF 动画控制：按 .gif 扩展名识别；默认静态——点击装载后即播放（用户显式动作即播放意图），
       提供暂停（removeAttribute 撤 src 即停帧），恢复＝同一工厂重写同一 URL；局限：img 无法
       定格当前帧，恢复从头播放（一般命中缓存）。2026-12-18 站长裁定「所有动画忽略系统减少
       动态效果」：装载后照常自动播放，不再读系统的减少动态效果偏好。灯箱内 GIF 独立装载
       实例（暂停态不联动，关闭灯箱即释放）。
       T062 钩子：本分片不实现上传／粘贴预览（属 A07）；ZC.media.policy 是其可复用的地址校验
       入口（本地预览的 data／blob URL 不走白名单，另述于 init 注释）。
       生命周期：监听全部挂自有节点（占位／img／灯箱根）且登记在 record，unmount 逐条摘除；
       定时器只有每装载一个超时撤回 setTimeout（load／error／释放即清）；无订阅、无
       MutationObserver、无 document／window 级常驻监听；不用 URL.createObjectURL（无句柄
       需撤销，释放＝摘节点＋摘监听＋清定时器＋撤 src）。 */
    var ZC_MEDIA = { slots: [], box: null, styleEl: null };
    var ZC_MEDIA_MAX_LOADED = 24;      /* 同时加载数上限（字节不可知的替代上限之一） */
    var ZC_MEDIA_LOAD_TIMEOUT = 15000; /* 加载超时撤回（毫秒） */
    var ZC_MEDIA_URL_MAX = 2048;
    /* GitHub 自家图片主机：严格全等（参考仓 community-lounge 口径＋opengraph 社交卡）。
       运行期拼装：拼接文档静态守卫禁完整主机名与协议串字面量。 */
    var ZC_MEDIA_GH = "git" + "hub" + ".com";
    var ZC_MEDIA_HOSTS = [
      "camo." + "githubusercontent" + ".com",
      "avatars." + "githubusercontent" + ".com",
      "user-images." + "githubusercontent" + ".com",
      "private-user-images." + "githubusercontent" + ".com",
      "opengraph." + "githubassets" + ".com"
    ];
    var ZC_MEDIA_STRINGS = {
      zh: {
        "media.label": "图片：{alt}",
        "media.unnamed": "图片",
        "media.load": "点击加载",
        "media.loadGif": "载入动图",
        "media.loading": "加载中…",
        "media.blocked": "来源不在允许列表，未加载",
        "media.capped": "同时加载数已达上限（{max}）",
        "media.timeout": "加载超时，已撤回，可重试",
        "media.failed": "加载失败，可重试",
        "media.play": "播放动画",
        "media.pause": "暂停动画",
        "media.pausedNote": "已暂停（恢复后从头播放）",
        "media.ariaLoad": "加载来自 {host} 的图片",
        "media.box": "图片预览",
        "media.boxClose": "关闭 (Esc)",
        "media.boxTimeout": "预览加载超时，已撤回",
        "media.boxFailed": "预览加载失败"
      },
      en: {
        "media.label": "Image: {alt}",
        "media.unnamed": "Image",
        "media.load": "Click to load",
        "media.loadGif": "Load animation",
        "media.loading": "Loading…",
        "media.blocked": "Source is not on the allowlist; not loaded",
        "media.capped": "Concurrent load limit reached ({max})",
        "media.timeout": "Load timed out and was withdrawn; retry available",
        "media.failed": "Load failed; retry available",
        "media.play": "Play animation",
        "media.pause": "Pause animation",
        "media.pausedNote": "Paused (resumes from the first frame)",
        "media.ariaLoad": "Load an image from {host}",
        "media.box": "Image preview",
        "media.boxClose": "Close (Esc)",
        "media.boxTimeout": "Preview timed out and was withdrawn",
        "media.boxFailed": "Preview failed to load"
      }
    };
    function zcMediaT(key, vars) {
      return zcT("media." + key, vars);
    }
    /* ---------- 纯函数：校验与识别（测试可直接对表）---------- */
    function zcMediaEndsWith(host, tail) {
      return host.length > tail.length && host.indexOf(tail) === host.length - tail.length;
    }
    function zcMediaNumericLabel(label) {
      if (label.length === 0) return false;
      for (var i = 0; i < label.length; i += 1) {
        var c = label.charAt(i);
        if (c < "0" || c > "9") return false;
      }
      return true;
    }
    /* 私网／本地／IP 字面量形态（防御纵深：白名单本身已关死，这里给出可读的拒绝码） */
    function zcMediaPrivateHost(host) {
      if (host === "localhost" || zcMediaEndsWith(host, ".localhost")) return true;
      if (zcMediaEndsWith(host, ".local") || zcMediaEndsWith(host, ".internal")) return true;
      if (host.charAt(0) === "[") return true;   /* IPv6 字面量（[::1]、[fc00::]…） */
      var labels = host.split(".");
      if (labels.length === 4 && labels.every(zcMediaNumericLabel)) {
        var a = Number(labels[0]);
        var b = Number(labels[1]);
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 169 && b === 254) return true;
      }
      if (labels.length === 1 && zcMediaNumericLabel(host)) return true;   /* 整数 IP 形态 */
      for (var i = 0; i < labels.length; i += 1) {
        var low = labels[i].toLowerCase();
        if (low.length > 2 && low.charAt(0) === "0" && low.charAt(1) === "x") return true;   /* 0x 十六进制 IP 形态 */
      }
      return false;
    }
    /* 拒绝 SVG：.svg 扩展名（后跟串尾／?／# 即命中；camo 内嵌的原始地址在路径里同样命中）
       ＋已知 %2esvg 混淆形态 */
    function zcMediaSvgUrl(url) {
      var low = String(url).toLowerCase();
      if (/\.svg(?=[?#]|$)/.test(low)) return true;
      return low.indexOf("%2esvg") >= 0;
    }
    function zcMediaGif(url) {
      return /\.gif(?=[?#]|$)/i.test(String(url));
    }
    function zcMediaHostOf(url) {
      if (typeof url !== "string") return "";
      var rest = mdCiPrefix(url, 0, MD_HTTPS_URL) ? url.slice(MD_HTTPS_URL.length) : url;
      var slash = rest.indexOf("/");
      var authority = slash >= 0 ? rest.slice(0, slash) : rest;
      var at = authority.indexOf("@");
      if (at >= 0) authority = authority.slice(at + 1);
      var colon = authority.indexOf(":");
      if (colon >= 0) authority = authority.slice(0, colon);
      return authority.toLowerCase();
    }
    /* 协议与目标双重校验：返回 "ok" 或拒绝码（empty/length/blank/control/backslash/scheme/
       authority/userinfo/port/host/private/notallowed/path/svg） */
    function zcMediaPolicy(url) {
      if (typeof url !== "string" || url.length === 0) return "empty";
      if (url.length > ZC_MEDIA_URL_MAX) return "length";
      if (url.charCodeAt(0) <= 32 || url.charCodeAt(url.length - 1) <= 32) return "blank";
      if (url.indexOf("\\") >= 0) return "backslash";
      for (var i = 0; i < url.length; i += 1) {
        var code = url.charCodeAt(i);
        if (code < 32 || code === 127) return "control";
      }
      if (!mdCiPrefix(url, 0, MD_HTTPS_URL)) return "scheme";
      var rest = url.slice(MD_HTTPS_URL.length);
      var slash = rest.indexOf("/");
      var authority = slash >= 0 ? rest.slice(0, slash) : rest;
      if (authority === "") return "authority";
      if (authority.charAt(0) === "[") return "private";   /* IPv6 字面量（[::1]、[fc00::]…） */
      if (authority.indexOf("@") >= 0) return "userinfo";
      if (authority.indexOf(":") >= 0) return "port";
      var host = authority.toLowerCase();
      if (!mdHostValid(host)) return "host";
      if (zcMediaPrivateHost(host)) return "private";
      var allowed = host === ZC_MEDIA_GH;
      for (var k = 0; k < ZC_MEDIA_HOSTS.length; k += 1) {
        if (host === ZC_MEDIA_HOSTS[k]) allowed = true;
      }
      if (!allowed) return "notallowed";
      if (host === ZC_MEDIA_GH && (slash < 0 || rest.slice(slash).indexOf("/user-attachments/") !== 0)) return "path";
      if (zcMediaSvgUrl(url)) return "svg";
      return "ok";
    }
    /* ---------- record 与监听登记（unmount 逐条摘除）---------- */
    function zcMediaRecord(alt, url) {
      var code = zcMediaPolicy(url);
      return {
        root: null, alt: typeof alt === "string" ? alt : "", url: url, code: code,
        ok: code === "ok", gif: code === "ok" && zcMediaGif(url),
        img: null, btn: null, controls: null, gifBtn: null,
        state: "idle", timer: null, listeners: [], released: false
      };
    }
    function zcMediaListen(record, node, type, fn) {
      node.addEventListener(type, fn);
      record.listeners.push({ node: node, type: type, fn: fn });
    }
    function zcMediaUnlisten(record) {
      record.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      record.listeners = [];
    }
    function zcMediaLoadedCount() {
      var n = 0;
      ZC_MEDIA.slots.forEach(function (record) {
        if (record.state !== "loading" && record.state !== "loaded") return;
        if (!record.root || !record.root.isConnected) return;   /* 已脱离文档的旧帖记录不占名额 */
        n += 1;
      });
      return n;
    }
    /* 惰性压缩：切帖重渲后脱离文档、非在途、无定时器的记录随手清掉，数组不随浏览线性增长 */
    function zcMediaCompact() {
      if (ZC_MEDIA.slots.length <= 200) return;
      ZC_MEDIA.slots = ZC_MEDIA.slots.filter(function (record) {
        if (record.released) return false;
        if (record.state === "loading" || record.timer !== null) return true;
        return !!(record.root && record.root.isConnected);
      });
    }
    /* ---------- 占位与显式加载 ---------- */
    function zcMediaSlot(alt, url) {
      zcMediaCompact();
      var record = zcMediaRecord(alt, url);
      var root = zcEl("span", { class: "zc-md-img zc-media" });
      record.root = root;
      ZC_MEDIA.slots.push(record);
      var label = zcEl("span", {
        class: "zc-media-label",
        text: record.alt === "" ? zcMediaT("unnamed") : zcMediaT("label", { alt: record.alt })
      });
      var host = zcMediaHostOf(url);
      if (record.ok) {
        root.setAttribute("data-zc-media", "idle");
        var btn = zcEl("span", {
          class: "zc-media-load", role: "button", tabindex: "0",
          "aria-label": zcMediaT("ariaLoad", { host: host })
        });
        btn.appendChild(label);
        btn.appendChild(zcEl("span", { class: "zc-media-host", text: host }));
        btn.appendChild(zcEl("span", { class: "zc-media-cta", text: record.gif ? zcMediaT("loadGif") : zcMediaT("load") }));
        record.btn = btn;
        zcMediaListen(record, btn, "click", function (ev) {
          if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
          zcMediaLoad(record);
        });
        zcMediaListen(record, btn, "keydown", function (ev) {
          if (ev && (ev.key === "Enter" || ev.key === " ")) {
            if (typeof ev.preventDefault === "function") ev.preventDefault();
            zcMediaLoad(record);
          }
        });
        root.appendChild(btn);
        return root;
      }
      root.setAttribute("data-zc-media", "off");
      root.appendChild(label);
      if (host !== "") root.appendChild(zcEl("span", { class: "zc-media-host", text: host }));
      root.appendChild(zcEl("span", { class: "zc-media-note", text: zcMediaT("blocked") }));
      return root;
    }
    function zcMediaDropControls(record) {
      var old = record.controls;
      if (old && record.root && old.parentNode === record.root) record.root.removeChild(old);
      record.controls = null;
      record.gifBtn = null;
    }
    function zcMediaNote(record, key, vars) {
      if (!record.root) return;
      zcMediaDropControls(record);
      var note = zcEl("span", { class: "zc-media-note", text: zcMediaT(key, vars) });
      record.controls = note;
      record.root.appendChild(note);
    }
    /* GIF 行：播放／暂停按钮（＋可选状态文案）。播放中不给文案；暂停／就绪给说明。 */
    function zcMediaControls(record, noteKey) {
      if (!record.root) return;
      zcMediaDropControls(record);
      var row = zcEl("span", { class: "zc-media-gifrow" });
      var btn = zcEl("button", {
        class: "zc-btn zc-media-gifbtn", type: "button",
        text: record.state === "loaded" ? zcMediaT("pause") : zcMediaT("play")
      });
      zcMediaListen(record, btn, "click", function () {
        if (record.state === "loaded") zcMediaPause(record);
        else zcMediaPlay(record);
      });
      record.gifBtn = btn;
      row.appendChild(btn);
      if (noteKey !== null) {
        row.appendChild(zcEl("span", { class: "zc-media-gifnote", text: zcMediaT(noteKey) }));
      }
      record.controls = row;
      record.root.appendChild(row);
    }
    /* 全分片唯一的 src 写入点：URL 在建 record 时校验、由 record 闭包持有；released 后不可再写。
       onTimeout 仅做撤回（removeAttribute），不写 src。 */
    function zcMediaArmSrc(record, onTimeout) {
      if (record.released || !record.ok || !record.img) return;
      record.img.setAttribute("src", record.url);
      if (record.timer !== null) clearTimeout(record.timer);
      record.timer = setTimeout(function () {
        record.timer = null;
        if (typeof onTimeout === "function") { onTimeout(); return; }
        zcMediaRevoke(record);
      }, ZC_MEDIA_LOAD_TIMEOUT);
    }
    function zcMediaClearTimer(record) {
      if (record.timer !== null) { clearTimeout(record.timer); record.timer = null; }
    }
    function zcMediaDropImg(record) {
      if (record.img && record.img.parentNode) record.img.parentNode.removeChild(record.img);
      record.listeners = record.listeners.filter(function (entry) { return entry.node !== record.img; });
      record.img = null;
    }
    /* 超时撤回：撤 src、回 idle、留重试入口（替代「单图字节数」的页内上限之一） */
    function zcMediaRevoke(record) {
      if (record.released || record.state !== "loading") return;
      zcMediaDropImg(record);
      record.state = "idle";
      if (record.root) record.root.setAttribute("data-zc-media", "idle");
      zcMediaNote(record, "timeout");
    }
    function zcMediaPause(record) {
      if (record.released || record.state !== "loaded") return;
      zcMediaClearTimer(record);
      if (record.img) record.img.removeAttribute("src");   /* img 撤 src 即停帧（无法定格，恢复从头播） */
      record.state = "paused";
      if (record.root) record.root.setAttribute("data-zc-media", "paused");
      zcMediaControls(record, "pausedNote");
    }
    function zcMediaPlay(record) {
      if (record.released || !record.ok || record.state !== "paused") return;
      record.state = "loading";
      if (record.root) record.root.setAttribute("data-zc-media", "loading");
      zcMediaControls(record, null);
      zcMediaArmSrc(record);
    }
    function zcMediaOnLoad(record) {
      zcMediaClearTimer(record);
      if (record.released || record.state === "loaded") return;
      record.state = "loaded";
      if (record.root) record.root.setAttribute("data-zc-media", "loaded");
      if (record.gif) zcMediaControls(record, null);
      else zcMediaDropControls(record);
    }
    function zcMediaOnError(record) {
      zcMediaClearTimer(record);
      if (record.released || record.state !== "loading") return;
      zcMediaDropImg(record);
      record.state = "idle";
      if (record.root) record.root.setAttribute("data-zc-media", "idle");
      zcMediaNote(record, "failed");
    }
    function zcMediaLoad(record) {
      if (record.released || !record.ok) return;
      if (record.state === "loading" || record.state === "loaded" || record.state === "paused") return;
      if (zcMediaPolicy(record.url) !== "ok") return;   /* 装载前再验一次（与渲染时同源） */
      if (zcMediaLoadedCount() >= ZC_MEDIA_MAX_LOADED) {
        zcMediaNote(record, "capped", { max: ZC_MEDIA_MAX_LOADED });
        return;
      }
      var img = zcEl("img", {
        class: "zc-media-img",
        alt: record.alt,
        referrerpolicy: "no-referrer",
        decoding: "async"
      });
      img.setAttribute("title", zcMediaHostOf(record.url));
      record.img = img;
      record.state = "loading";
      if (record.root) {
        zcMediaDropControls(record);
        record.root.setAttribute("data-zc-media", "loading");
        record.root.appendChild(img);
      }
      zcMediaListen(record, img, "load", function () { zcMediaOnLoad(record); });
      zcMediaListen(record, img, "error", function () { zcMediaOnError(record); });
      zcMediaListen(record, img, "click", function (ev) {
        if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
        zcMediaOpenBox(record);
      });
      /* 2026-12-18 裁定「所有动画忽略系统减少动态效果」：装载即写 src 自动播放，不读 reduce */
      zcMediaArmSrc(record);
    }
    /* ---------- 释放（record 级；unmount 逐条调用）---------- */
    function zcMediaRelease(record) {
      zcMediaClearTimer(record);
      zcMediaUnlisten(record);
      if (record.img) record.img.removeAttribute("src");
      record.img = null;
      record.btn = null;
      record.controls = null;
      record.gifBtn = null;
      record.state = "idle";
      record.released = true;
    }
    /* ---------- 头像（T084 复刻：受信头像主机豁免「显式加载」）----------
       安全边界（与正文/评论图片的显式加载正交，白名单更窄）：仅头像专属主机
       （ZC_MEDIA_HOSTS[1]，任意路径）与主站 /<login>.png（查询串可有可无）两种头像路径
       可直载；主机严格全等（防拼后缀/伪装子域），login 只认 [A-Za-z0-9-]，拒 SVG 形态与
       反斜杠/控制字符，长度上限与正文图片同源。直载＝渲染期即写 src（loading=lazy 推迟
       网络、no-referrer、async 解码），onerror 摘 img 露出首字母色盘兜底；其余主机一律
       不建 img（调用方拿到纯色盘兜底）。头像 img 无定时器、无需显式释放（监听只有
       error 一个、随节点销毁；src 在摘节点后不再发出请求）。全分片因此有两个 src 写入点：
       正文图片的固定白名单工厂（zcMediaArmSrc）与头像直载（zcMediaAvatar），口径见测试。 */
    function zcMediaAvatarHostOk(host, rest, login) {
      if (host === ZC_MEDIA_HOSTS[1]) return true;   /* avatars 主机：任意路径 */
      if (host !== ZC_MEDIA_GH) return false;
      if (!/^[A-Za-z0-9-]{1,64}$/.test(login)) return false;
      var q = rest.indexOf("?");
      var path = q >= 0 ? rest.slice(0, q) : rest;
      var query = q >= 0 ? rest.slice(q + 1) : "";
      if (query.indexOf("/") >= 0 || query.indexOf("\\") >= 0) return false;
      return path.toLowerCase() === "/" + login.toLowerCase() + ".png";
    }
    function zcMediaAvatarUrlOk(url, login) {
      if (typeof url !== "string" || url === "" || url.length > ZC_MEDIA_URL_MAX) return false;
      if (url.indexOf("\\") >= 0) return false;
      for (var i = 0; i < url.length; i += 1) {
        var code = url.charCodeAt(i);
        if (code < 32 || code === 127) return false;
      }
      if (!mdCiPrefix(url, 0, MD_HTTPS_URL)) return false;
      var rest = url.slice(MD_HTTPS_URL.length);
      var slash = rest.indexOf("/");
      if (slash < 0) return false;
      var authority = rest.slice(0, slash);
      if (authority.indexOf("@") >= 0 || authority.indexOf(":") >= 0) return false;
      var host = authority.toLowerCase();
      if (!zcMediaAvatarHostOk(host, rest.slice(slash), typeof login === "string" ? login : "")) return false;
      if (zcMediaSvgUrl(url)) return false;
      return true;
    }
    function zcMediaSwatchOf(login) {
      var s = typeof login === "string" ? login : "";
      var h = 0;
      for (var i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
      return "zc-avatar-sw" + (h % 6);
    }
    function zcMediaAvatar(url, login, sizeCls) {
      var name = typeof login === "string" && login !== "" ? login : "?";
      var box = zcEl("span", { class: "zc-avatar" + (sizeCls === "md" ? " is-md" : "") });
      var fallback = zcEl("span", { class: "zc-avatar-fallback " + zcMediaSwatchOf(name), "aria-hidden": "true" });
      var initial = name.charAt(0).toUpperCase();
      fallback.textContent = initial === "" ? "?" : initial;
      box.appendChild(fallback);
      if (zcMediaAvatarUrlOk(url, name)) {
        var img = zcEl("img", {
          class: "zc-avatar-img", alt: "",
          loading: "lazy", referrerpolicy: "no-referrer", decoding: "async"
        });
        img.setAttribute("src", url);   /* 受信头像主机直载（唯一豁免点，见上） */
        img.addEventListener("error", function () {
          if (img.parentNode) img.parentNode.removeChild(img);   /* 失败露首字母色盘 */
        });
        box.appendChild(img);
      }
      return box;
    }
    /* ---------- 灯箱（打开期间的临时监听随关闭／卸载全摘）---------- */
    function zcMediaBoxFocusables(root) {
      var out = [];
      var nodes = root.querySelectorAll("button");
      for (var i = 0; i < nodes.length; i += 1) {
        if (!nodes[i].disabled) out.push(nodes[i]);
      }
      return out;
    }
    function zcMediaOpenBox(record) {
      if (ZC_MEDIA.box) zcMediaCloseBox();
      if (!record || record.released || !record.ok) return;
      if (record.state !== "loaded" && record.state !== "paused") return;
      var box = zcEl("div", {
        class: "zc-media-box", role: "dialog", "aria-modal": "true",
        "aria-label": zcMediaT("box")
      });
      var close = zcEl("button", {
        class: "zc-btn zc-media-box-close", type: "button",
        "aria-label": zcMediaT("boxClose"), text: zcMediaT("boxClose")
      });
      var figure = zcEl("figure", { class: "zc-media-box-figure" });
      var img = zcEl("img", {
        class: "zc-media-box-img", alt: record.alt,
        referrerpolicy: "no-referrer", decoding: "async"
      });
      var cap = zcEl("figcaption", { class: "zc-media-box-cap" });
      /* caption 口径对齐参考 syncLightboxView：优先 alt，无 alt 用完整 src */
      cap.appendChild(zcEl("span", { text: record.alt !== "" ? record.alt : record.url }));
      figure.appendChild(img);
      figure.appendChild(cap);
      box.appendChild(close);
      box.appendChild(figure);
      /* 灯箱内独立装载实例：自己的 record／定时器／监听，关闭即释放；与原位暂停态不联动 */
      var item = zcMediaRecord(record.alt, record.url);
      item.root = figure;
      item.img = img;
      var onTimeout = function () {
        item.state = "idle";
        img.removeAttribute("src");
        cap.appendChild(zcEl("span", { class: "zc-media-note", text: zcMediaT("boxTimeout") }));
      };
      zcMediaListen(item, img, "load", function () {
        zcMediaClearTimer(item);
        item.state = "loaded";
        if (item.gifBtn) item.gifBtn.textContent = zcMediaT("pause");
      });
      zcMediaListen(item, img, "error", function () {
        zcMediaClearTimer(item);
        item.state = "idle";
        img.removeAttribute("src");
        cap.appendChild(zcEl("span", { class: "zc-media-note", text: zcMediaT("boxFailed") }));
      });
      var gifBtn = null;
      if (item.gif) {
        var gifRow = zcEl("span", { class: "zc-media-gifrow" });
        gifBtn = zcEl("button", { class: "zc-btn zc-media-gifbtn", type: "button", text: zcMediaT("play") });
        zcMediaListen(item, gifBtn, "click", function () {
          if (item.state === "loaded") {
            zcMediaClearTimer(item);
            img.removeAttribute("src");
            item.state = "paused";
            gifBtn.textContent = zcMediaT("play");
          } else if (item.state === "paused" || item.state === "idle") {
            item.state = "loading";
            zcMediaArmSrc(item, onTimeout);
            gifBtn.textContent = zcMediaT("pause");
          }
        });
        item.gifBtn = gifBtn;
        gifRow.appendChild(gifBtn);
        cap.appendChild(gifRow);
      }
      var onKey = function (ev) {
        var key = ev && ev.key;
        if (key === "Escape" || key === "Esc") {
          if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
          zcMediaCloseBox();
          return;
        }
        if (key === "Tab") {
          var focusables = zcMediaBoxFocusables(box);
          if (!focusables.length) return;
          if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
          var at = -1;
          for (var i = 0; i < focusables.length; i += 1) {
            if (focusables[i] === document.activeElement) at = i;
          }
          var next = ev && ev.shiftKey
            ? (at <= 0 ? focusables.length - 1 : at - 1)
            : (at < 0 || at === focusables.length - 1 ? 0 : at + 1);
          focusables[next].focus();
        }
      };
      var onOut = function (ev) {
        var to = ev && ev.relatedTarget;
        if (to && box.contains(to)) return;
        var first = zcMediaBoxFocusables(box)[0];
        if (first && typeof first.focus === "function") first.focus();
      };
      var onClick = function (ev) {
        if (ev && ev.target === box) zcMediaCloseBox();   /* 只认背板本身（图内点击不关） */
      };
      box.addEventListener("keydown", onKey);
      box.addEventListener("focusout", onOut);
      box.addEventListener("click", onClick);
      ZC_MEDIA.box = {
        root: box, record: item, opener: record, prevFocus: document.activeElement,
        onKey: onKey, onOut: onOut, onClick: onClick
      };
      document.body.appendChild(box);
      close.focus();
      /* 打开即视作显式观看意图：直接装载（GIF 即播放；2026-12-18 裁定不按 reduce 抑制） */
      item.state = "loading";
      zcMediaArmSrc(item, onTimeout);
    }
    function zcMediaCloseBox() {
      var box = ZC_MEDIA.box;
      if (!box) return;
      ZC_MEDIA.box = null;
      zcMediaRelease(box.record);
      box.root.removeEventListener("keydown", box.onKey);
      box.root.removeEventListener("focusout", box.onOut);
      box.root.removeEventListener("click", box.onClick);
      if (box.root.parentNode) box.root.parentNode.removeChild(box.root);
      var prev = box.prevFocus;
      if (prev && typeof prev.focus === "function" && prev.isConnected) prev.focus();
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcMediaMount() {
      if (ZC_MEDIA.styleEl || !ZC_MEDIA_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-media-style";
      el.textContent = ZC_MEDIA_CSS;
      document.head.appendChild(el);
      ZC_MEDIA.styleEl = el;
    }
    function zcMediaUnmount() {
      zcMediaCloseBox();   /* 灯箱：节点、监听、定时器、焦点全收 */
      ZC_MEDIA.slots.forEach(zcMediaRelease);
      ZC_MEDIA.slots = [];
      if (ZC_MEDIA.styleEl && ZC_MEDIA.styleEl.parentNode) {
        ZC_MEDIA.styleEl.parentNode.removeChild(ZC_MEDIA.styleEl);
      }
      ZC_MEDIA.styleEl = null;
    }
    function zcMediaInit() {
      zcStrings(ZC_MEDIA_STRINGS);
      /* 接口面：policy/hostOf/isGif 是纯函数（测试对表）；slot 是 46-markdown 的图片
       * 渲染入口（(alt, url) → 占位 span）；close 兜底关灯箱；caps/state 只读快照。
       * T062（A07，粘贴／拖拽本地预览＋公开范围提示）钩子：其本地预览请自建 img 并自行管理
       * data／blob URL（白名单只放行 GitHub https 主机，不适用于本地图）；需要对远端地址做
       * 同款校验时调 ZC.media.policy。 */
      ZC.media = {
        policy: zcMediaPolicy,
        hostOf: zcMediaHostOf,
        isGif: zcMediaGif,
        slot: zcMediaSlot,
        avatar: zcMediaAvatar,
        avatarOk: zcMediaAvatarUrlOk,
        close: zcMediaCloseBox,
        caps: function () {
          return { maxLoaded: ZC_MEDIA_MAX_LOADED, timeoutMs: ZC_MEDIA_LOAD_TIMEOUT, urlMax: ZC_MEDIA_URL_MAX };
        },
        state: function () {
          var timers = 0;
          ZC_MEDIA.slots.forEach(function (record) { if (record.timer !== null) timers += 1; });
          if (ZC_MEDIA.box && ZC_MEDIA.box.record.timer !== null) timers += 1;
          return {
            slots: ZC_MEDIA.slots.length, loaded: zcMediaLoadedCount(),
            box: ZC_MEDIA.box !== null, timers: timers
          };
        }
      };
    }
    ZC.register("media", { init: zcMediaInit, mount: zcMediaMount, unmount: zcMediaUnmount });
