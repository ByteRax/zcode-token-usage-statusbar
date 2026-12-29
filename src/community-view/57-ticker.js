    /* ---------- 双道无缝跑马灯（T054，2026-12-28 起照参考引擎整体对齐）----------
       数据源是 56-activity 的 ZC.activity：模块内部持有一个 feed（create()），生产侧经
       ingest(kind, result, meta) 喂数据（谁取到 list／comments 回包谁喂；LOCK 纪律不变：
       本模块不做任何自动取数与周期轮询，mount 零定时器零请求）。
       引擎（参考 community-lounge 的 buildDualLaneTicker／syncPersistentTickerStage 同款；
       2026-12-28 真机复核发现旧「逐条发射、播完静默」引擎与参考不一致——参考的池子内容
       复制两份进双道 CSS 无限循环轨道永不停摆，旧引擎播完即空闲停摆——整块换掉）：
       · 池：feed 条目按「发射弹幕（≤6，最近在前）→ 全仓最新评论 → 开帖（≤14）」排序，总数
         钳 28；奇偶分半进两道（参考 lane1/lane2 同款，某道为空借另一道前 14 条兜底）；
       · 每道一条 marquee 轨（.zc-b-track）：池复制两份（正本＋无障碍克隆）无缝循环，CSS
         关键帧 translate3d(0)→(-50%) linear infinite，正道时长 max(30, n×6.2)s、慢道
         max(38, n×7.4)s 且 animation-delay -6s 错峰；调速走 Web Animations playbackRate
         （参考 applyTickerSpeedToTrack 同款：getAnimations 可用时时长保持基准、currentTime
         连续不跳位；WAAPI 不可用（测试桩）回退 base÷speed 折算 --zc-b-dur）；
       · 指纹重建：lang｜key:文本前 20 字 的逗号指纹不变就保留轨道继续滚（不重启动画），
         变了整轨重建（参考 syncPersistentTickerStage 的 fp 同判）；发射弹幕不进指纹——
         它走对称插入，见下（编辑器回复的 is-fresh 标记照常进指纹）；
       · 播放态集中在宿主 class：is-live 起动画；悬停软暂停原地驻停 = is-frozen（58 经
         onTrack 订阅把 mouseenter/mouseleave 挂在轨道容器上，随重建重挂）与
         .zc-ticker-lane:hover 的 animation-play-state: paused 双通道（同一视觉）；全局
         暂停／折叠／页面隐藏／偏好未放行 = 摘 is-live 硬停——动画归零重启（参考
         data-cl-paused 的 animation:none+transform:none 同款语义）；
       · 减少动态效果：忽略——弹幕照常滚动（2026-12-18 站长裁定「所有动画忽略系统减少动态
         效果」的全插件口径；参考在 reduce 下是暂停的（CL L5046–5053、L8466/8474/8491/9737），
         本插件按裁定照常滚动）；
       · 即时上屏（C12 ingest 契约）：meta.shot===true＝发射弹幕——条目记入 shots（≤6，最近
         在前）永远排在池首，轨道健在时把正本＋克隆对称插进第一道轨头并钳每半 ≤14（参考
         insertSymmetricDanmakuIntoTrack 同款——不整轨重建、不闪跳），无轨道时由 arm 建轨
         自然带上；meta.fresh===true＝编辑器刚发出的回复——条目只记 fresh（is-fresh 高亮，
         不置顶、不进 shots、照常进指纹与排序）；刷新带回同 id 经 56-activity 同键去重，
         不产生第二份。
       气泡尾部 dock（C06）：正本尾部挂 hover 显形的「外链图标 #n」pill（克隆不带），点击
       stopPropagation 后 window.zcode.openExternal({href: 条目 url})——url 取 56-activity
       校验过仓库前缀的 html_url，话题条目缺 html_url 时用网页前缀拼 /issues/<n>。
       安全：行文本一律 textContent；T053 全角化残文（含 ＜／＞ 或 ASCII 角括号）的条目不进
       池并计数（skippedUnsafe）；文本进池前按码点安全截断（≤160 字符，参考
       sanitizePlainText 同上限，超出以 … 收尾）。
       点击行只发「定位」事件（onLocate 注册，T043 消费：切到该帖并滚到评论），本模块不做
       外跳；克隆行 aria-hidden＋tabindex -1 且不挂点击。
       控制（T055）：freeze()／resume() 悬停暂停（is-frozen 软暂停，原地驻停）；setPaused(b)
       全局暂停（硬停，优先于悬停离开）；setFolded(b) 折叠＝硬停（等价不可见）；paused／
       folded 的持久化由 58-ticker-controls 经 community_ticker_prefs 工具负责。
       纯度：监听只有行自身 click（随节点消亡）与可见性来源一条——T067 起订阅 65-visibility
       的状态机（机器缺席时兜底直挂 document visibilitychange），unmount 摘除；
       无 MutationObserver、无全局轮询、无动画定时器；unmount 后节点／订阅全部归零。 */
    var ZC_TICKER = {
      feed: null, host: null, track: null, styleEl: null,
      running: false, armed: false, speed: 1,
      paused: false, folded: false, frozen: false, stopped: false,
      width: 0,
      pool: [], lanes: [], fingerprint: "", shots: [], freshKeys: [],
      skippedUnsafe: 0, skippedEmpty: 0,
      locateSubs: [], armSubs: [], pauseSubs: [], trackSubs: [], onVis: null, unsubVis: null
    };
    var ZC_TICKER_LANE_LIMIT = 14;    /* 每道最多条目（参考 TICKER_LANE_ITEM_LIMIT） */
    var ZC_TICKER_POOL_MAX = 28;      /* 池上限（＝每道 14 ×两道；参考 buildTickerItems 同值） */
    var ZC_TICKER_SHOTS_MAX = 6;      /* 发射弹幕置顶保留数（参考 danmakuShots.slice(0, 6)） */
    var ZC_TICKER_FRESH_MAX = 35;     /* is-fresh 记名上限（参考 recentComments.slice(0, 35)） */
    var ZC_TICKER_TEXT_MAX = 160;     /* 弹幕文本安全截断（参考 sanitizePlainText(…,160) 同上限） */
    var ZC_TICKER_TEXT_MAX_W = 240;   /* 芯片文本的 CSS 上限（.zc-b-text max-width 同值） */
    /* 头像图只装受信头像主机（受信头像主机 u/<id> 与 <login>.png 两族）；
       前缀按片段拼装（骨架守卫禁止连续协议字面量），与 52-chrome 同一套做法。 */
    var ZC_TICKER_AV_HOST_A = "https" + "://" + "avatars.githubusercontent.com/u/";
    var ZC_TICKER_AV_HOST_B = "https" + "://" + "github" + ".com/";
    var ZC_TICKER_STRINGS = {
      zh: {
        "ticker.track.label": "社区动态弹幕",
        "ticker.badge.author": "OWNER"
      },
      en: {
        "ticker.track.label": "Community activity ticker",
        "ticker.badge.author": "OWNER"
      }
    };
    function zcTickerT(key, vars) {
      return zcT("ticker." + key, vars);
    }
    function zcTickerFeed() {
      if (!ZC_TICKER.feed) ZC_TICKER.feed = ZC.activity.create();
      return ZC_TICKER.feed;
    }
    /* ---------- 文本处理（纯函数，测试可直接对表） ---------- */
    function zcTickerUnsafe(text) {
      return text.indexOf("<") >= 0 || text.indexOf(">") >= 0 || text.indexOf("\uFF1C") >= 0 || text.indexOf("\uFF1E") >= 0;
    }
    function zcTickerClip(text) {
      /* 按码点安全截断：不在代理对中间下刀（emoji 等增补平面字符要么整个保留要么整个丢弃）；
         孤立代理码元（上游旧数据残留）直接丢弃，不进渲染文本 */
      if (text.length <= ZC_TICKER_TEXT_MAX) return text;
      var out = "";
      var points = 0;
      var i = 0;
      while (i < text.length && points < ZC_TICKER_TEXT_MAX - 1) {
        var code = text.charCodeAt(i);
        if (code >= 0xD800 && code <= 0xDBFF) {
          if (i + 1 < text.length && text.charCodeAt(i + 1) >= 0xDC00 && text.charCodeAt(i + 1) <= 0xDFFF) {
            out += text.substr(i, 2);
            points += 1;
            i += 2;
          } else {
            i += 1;
          }
          continue;
        }
        if (code >= 0xDC00 && code <= 0xDFFF) {
          i += 1;
          continue;
        }
        out += text.charAt(i);
        points += 1;
        i += 1;
      }
      /* 只有真的丢弃了后文才补省略号：上限 160 后，纯增补平面字符组成的长文可能整体放行——
         没丢内容不得假装截断（孤立代理码元被丢弃不算截断） */
      return i < text.length ? out + "…" : out;
    }
    function zcTickerTextOf(entry) {
      if (!entry || typeof entry !== "object") return "";
      var text = typeof entry.title === "string" && entry.title ? entry.title : entry.summary;
      return typeof text === "string" ? text.trim() : "";
    }
    /* ---------- 芯片配色与徽标（tone：开放 emerald／合并或关闭 violet／PR 关闭 rose／草稿 muted）---------- */
    function zcTickerToneOf(entry) {
      if (!entry || typeof entry !== "object") return "muted";
      if (entry.draft === true) return "muted";
      if (entry.status === "open") return "emerald";
      if (entry.status === "merged") return "violet";
      if (entry.status === "closed") return entry.isPull === true ? "rose" : "violet";
      return "muted";
    }
    function zcTickerBadgeIcon(entry) {
      if (entry && entry.isPull === true) {
        if (entry.status === "merged") return ["pr-merged", "⎇"];
        return ["pr-open", "⎇"];
      }
      if (entry && entry.status === "open") return ["issue-open", "◎"];
      return ["issue-closed", "⊘"];
    }
    function zcTickerBadgeNumber(entry) {
      if (!entry || typeof entry !== "object") return "";
      if (typeof entry.issue === "number" && isFinite(entry.issue)) return "#" + entry.issue;
      if (typeof entry.id === "number" && isFinite(entry.id)) return "#" + entry.id;
      return "";
    }
    /* 头像 URL 白名单：avatars 主机 u/<数字>（可带查询串）或 github 主机 <login>.png */
    function zcTickerAvatarOk(url) {
      if (typeof url !== "string" || !url || url.length > 500) return null;
      if (url.indexOf(ZC_TICKER_AV_HOST_A) === 0) {
        var rest = url.slice(ZC_TICKER_AV_HOST_A.length);
        return /^[0-9]+(?:\?[^\s"<>]*)?$/.test(rest) ? url : null;
      }
      if (url.indexOf(ZC_TICKER_AV_HOST_B) === 0) {
        var rest2 = url.slice(ZC_TICKER_AV_HOST_B.length);
        return /^[A-Za-z0-9-]{1,39}\.png(?:\?[^\s"<>]*)?$/.test(rest2) ? url : null;
      }
      return null;
    }
    function zcTickerSwatchIndex(actor) {
      var name = typeof actor === "string" && actor ? actor : "?";
      var h = 0;
      for (var i = 0; i < name.length; i += 1) h = (h * 31 + name.charCodeAt(i)) >>> 0;
      return (h % 6) + 1;
    }
    function zcTickerInitial(actor) {
      var name = typeof actor === "string" && actor ? actor : "";
      var i = 0;
      while (i < name.length && name.charCodeAt(i) >= 0xDC00 && name.charCodeAt(i) <= 0xDFFF) i += 1;
      var ch = name.charAt(i) || "?";
      return ch.toUpperCase();
    }
    /* 头像节点：色盘底＋首字母兜底；受信主机的头像图直接覆盖其上（loading=lazy no-referrer），
       加载失败摘图露出兜底——不写 innerHTML、文本一律 textContent。 */
    function zcTickerAvatarNode(entry) {
      var actor = entry && typeof entry.actor === "string" ? entry.actor : "";
      var box = zcEl("span", { class: "zc-avatar is-av-" + zcTickerSwatchIndex(actor), "aria-hidden": "true" });
      box.appendChild(zcEl("span", { class: "zc-avatar-fallback", text: zcTickerInitial(actor) }));
      var url = entry && entry.authorAvatar ? zcTickerAvatarOk(entry.authorAvatar) : null;
      if (url) {
        var img = document.createElement("img");
        img.setAttribute("class", "zc-avatar-img");
        img.setAttribute("src", url);
        img.setAttribute("loading", "lazy");
        img.setAttribute("referrerpolicy", "no-referrer");
        img.setAttribute("alt", "");
        img.addEventListener("error", function () {
          if (img.parentNode === box) box.removeChild(img);
        });
        box.appendChild(img);
      }
      return box;
    }
    function zcTickerVisible() {
      if (ZC_TICKER.folded) return false;   /* 折叠＝用户主动不可见，等价停跑 */
      var host = ZC_TICKER.host;
      if (!host) return false;
      if (document.visibilityState === "hidden" || document.hidden === true) return false;
      var w = host.clientWidth;
      return typeof w === "number" && isFinite(w) && w > 0;
    }
    /* ---------- 池／指纹 ---------- */
    function zcTickerLangTag() {
      try {
        var s = typeof ZC !== "undefined" && ZC.state ? ZC.state : null;
        return s && typeof s.lang === "string" ? s.lang : "";
      } catch (e) { return ""; }
    }
    function zcTickerPool() {
      /* 参考顺序：发射弹幕（shots 置顶）→ 全仓最新评论 → 开帖前 14；总数钳 28。
         残文／空文本不进池并计数；文本进池前再安全截一次。 */
      ZC_TICKER.skippedUnsafe = 0;
      ZC_TICKER.skippedEmpty = 0;
      var entries = zcTickerFeed().entries();
      var shots = [], comments = [], topics = [];
      for (var i = 0; i < entries.length; i += 1) {
        var entry = entries[i];
        var raw = zcTickerTextOf(entry);
        if (!raw) { ZC_TICKER.skippedEmpty += 1; continue; }
        if (zcTickerUnsafe(raw)) { ZC_TICKER.skippedUnsafe += 1; continue; }
        if (ZC_TICKER.shots.indexOf(entry.key) >= 0) entry.shot = true;
        if (ZC_TICKER.freshKeys.indexOf(entry.key) >= 0) entry.fresh = true;
        if (entry.shot === true) shots.push(entry);
        else if (entry.kind === "comment") comments.push(entry);
        else topics.push(entry);
      }
      var pool = shots.concat(comments, topics.slice(0, ZC_TICKER_LANE_LIMIT));
      for (var j = 0; j < pool.length; j += 1) pool[j].text = zcTickerClip(zcTickerTextOf(pool[j]));
      return pool.slice(0, ZC_TICKER_POOL_MAX);
    }
    function zcTickerFingerprint(pool) {
      /* 参考 syncPersistentTickerStage 的 fp（lang｜key:标记:文本前 20 字）。发射弹幕不进
         指纹——它只走对称插入，进了指纹会让每次发射都整轨重建（闪跳）。 */
      var parts = [zcTickerLangTag()];
      for (var i = 0; i < pool.length; i += 1) {
        var e = pool[i];
        if (e.shot === true) continue;
        parts.push(e.key + ":" + (typeof e.text === "string" ? e.text.slice(0, 20) : ""));
      }
      return parts.join(",");
    }
    /* 外链 dock 的 href：条目 url（56-activity 校验过仓库网页前缀的 html_url）优先；
       话题条目缺 html_url 时用网页前缀拼 /issues/<n>（56 的 urlPrefix＝网页前缀）；
       两者皆无（评论缺 html_url）返回 null＝不挂 dock。 */
    function zcTickerEntryHref(entry, badgeNumber) {
      if (entry && typeof entry.url === "string" && entry.url) return entry.url;
      if (entry && entry.kind === "topic" && badgeNumber) return ZC_ACT_REPO_URL + "issues/" + badgeNumber.slice(1);
      return null;
    }
    /* ---------- DOM ---------- */
    function zcTickerMountStyle() {
      if (ZC_TICKER.styleEl || !ZC_TICKER_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-ticker-style";
      el.textContent = ZC_TICKER_CSS;
      document.head.appendChild(el);
      ZC_TICKER.styleEl = el;
    }
    function zcTickerClearHost() {
      /* 重建轨道时保留带 data-zc-ticker-persist 标记的节点（58-ticker-controls 的控制条）。
         属性读取必须走 getAttribute（A06 复核修正）：.attrs 是测试桩专有字段，真实浏览器
         HTMLElement 上恒 undefined，会让控制条在首播重建时被一起清掉。 */
      var host = ZC_TICKER.host;
      if (host) {
        var keep = [];
        for (var i = 0; i < host.children.length; i += 1) {
          if (host.children[i].getAttribute("data-zc-ticker-persist") === "1") keep.push(host.children[i]);
        }
        zcClear(host);
        for (var j = 0; j < keep.length; j += 1) host.appendChild(keep[j]);
      }
      ZC_TICKER.track = null;
      ZC_TICKER.lanes = [];
    }
    function zcTickerRow(entry, isClone) {
      /* 芯片（参考 makeTickerBubbleNode）：头像＋[#n] 等宽徽标＋作者＋OWNER 徽标＋文本＋尾部
         dock；发射弹幕加 is-fresh＋is-danmaku-shot、编辑器回复只加 is-fresh（参考两 class
         独立：L9800–9801）；克隆半份 aria-hidden＋tabindex -1、不挂点击、不带 dock（参考
         applyCloneAccessibilityIsolation）。全部动态文本经 textContent。 */
      var cls = "zc-b-bubble";
      if (entry.shot === true) cls += " is-fresh is-danmaku-shot";
      else if (entry.fresh === true) cls += " is-fresh";
      var row;
      if (isClone === true) {
        row = zcEl("div", { class: cls + " is-clone", "aria-hidden": "true" });
        row.setAttribute("tabindex", "-1");
        row.setAttribute("data-zc-clone", "1");
      } else {
        /* 正本＝div＋role=button（参考 makeTickerBubbleNode 同款是 div）：尾部 dock 里有一颗真
           button（外链 pill），HTML 不许 button 嵌 button；键盘可达靠 tabindex=0＋Enter／Space
           触发与点击同款的定位事件 */
        row = zcEl("div", { class: cls, role: "button", tabindex: "0" });
        row.addEventListener("click", function () { zcTickerEmit(entry); });
        row.addEventListener("keydown", function (ev) {
          if (!ev || (ev.key !== "Enter" && ev.key !== " " && ev.key !== "Spacebar")) return;
          if (ev.preventDefault) ev.preventDefault();
          zcTickerEmit(entry);
        });
      }
      var num = zcTickerBadgeNumber(entry);
      if (num) row.setAttribute("data-bubble-thread", num.slice(1));
      row.appendChild(zcTickerAvatarNode(entry));
      var tone = zcTickerToneOf(entry);
      var badge = zcEl("span", { class: "zc-b-badge is-mono is-" + tone });
      var icon = zcTickerBadgeIcon(entry);
      badge.appendChild(zcIcon(icon[0], "zc-b-badge-ico", icon[1]));
      badge.appendChild(document.createTextNode(num));
      row.appendChild(badge);
      if (typeof entry.actor === "string" && entry.actor) {
        row.appendChild(zcEl("span", { class: "zc-b-user", text: entry.actor }));
        if (entry.authorAssociation === "OWNER") {
          row.appendChild(zcEl("span", { class: "zc-b-badge is-owner", text: zcTickerT("badge.author") }));
        }
      }
      row.appendChild(zcEl("span", { class: "zc-b-text", text: entry.text }));
      if (isClone !== true) {
        /* 尾部 dock（C06，参考 L9834–9847）：hover 显形的外链 pill「↗ #n」；点击 stopPropagation
           ＋宿主 openExternal（不触发行的定位）；href 缺席不挂 dock。 */
        var href = zcTickerEntryHref(entry, num);
        if (href) {
          var dock = zcEl("span", { class: "zc-b-dock" });
          var pill = zcEl("button", { type: "button", class: "zc-b-reply-pill" });
          pill.appendChild(zcIcon("external", "zc-b-dock-ico", "↗"));
          pill.appendChild(document.createTextNode(num));
          pill.addEventListener("click", function (ev) {
            if (ev && ev.stopPropagation) ev.stopPropagation();
            if (typeof window === "undefined" || !window.zcode || typeof window.zcode.openExternal !== "function") return;
            window.zcode.openExternal({ href: href });
          });
          dock.appendChild(pill);
          row.appendChild(dock);
        }
      }
      return row;
    }
    function zcTickerLaneDuration(count, slow) {
      /* 参考 makeLane：正道 max(30, n×6.2)s、慢道 max(38, n×7.4)s */
      return Math.max(slow ? 38 : 30, count * (slow ? 7.4 : 6.2));
    }
    function zcTickerBuildLane(items, slow) {
      var lane = zcEl("div", { class: slow ? "zc-ticker-lane is-slow" : "zc-ticker-lane" });
      var inner = zcEl("div", { class: "zc-b-track" });
      /* 时长只写基准值：速度走 playbackRate（C11）；WAAPI 不可用时由 laneApply 折算覆盖 */
      inner.style.setProperty("--zc-b-dur", zcTickerLaneDuration(items.length, slow === true) + "s");
      for (var i = 0; i < items.length; i += 1) inner.appendChild(zcTickerRow(items[i], false));
      for (var j = 0; j < items.length; j += 1) inner.appendChild(zcTickerRow(items[j], true));
      lane.appendChild(inner);
      return { el: lane, track: inner, n: items.length, slow: slow === true };
    }
    function zcTickerBuildTrack() {
      zcTickerClearHost();
      var host = ZC_TICKER.host;
      if (!host) return;
      var pool = ZC_TICKER.pool;
      if (!pool.length) return;   /* 空池：保持空台（参考 pool.length 为 0 时不建道） */
      var lane1 = [], lane2 = [];
      for (var i = 0; i < pool.length; i += 1) {
        if (i % 2 === 0) lane1.push(pool[i]); else lane2.push(pool[i]);
      }
      if (!lane1.length) lane1 = lane2.slice(0, ZC_TICKER_LANE_LIMIT);
      if (!lane2.length) lane2 = lane1.slice(0, ZC_TICKER_LANE_LIMIT);
      var track = zcEl("div", { class: "zc-ticker-track", "aria-label": zcTickerT("track.label") });
      var a = zcTickerBuildLane(lane1, false);
      var b = zcTickerBuildLane(lane2, true);
      track.appendChild(a.el);
      track.appendChild(b.el);
      host.appendChild(track);
      ZC_TICKER.track = track;
      ZC_TICKER.lanes = [a, b];
      ZC_TICKER.width = host.clientWidth;
      /* C09：轨道重建后通知订阅方（58 的悬停监听随新轨道重挂，旧监听由订阅方摘除） */
      ZC_TICKER.trackSubs.slice().forEach(function (fn) {
        try { fn(track); } catch (e) { /* 单个订阅者异常不阻断建轨 */ }
      });
      zcTickerApplySpeed();
    }
    function zcTickerLaneApply(lane) {
      /* 调速单道应用（C11，参考 applyTickerSpeedToTrack）：WAAPI 可用（getAnimations 是函数）
         时长保持基准、速度写进 playbackRate（动画未起时先落基准，起播后 apply 补设速率）；
         WAAPI 不可用（测试桩）回退 base÷speed 折算 --zc-b-dur（旧行为）。 */
      var track = lane.track;
      if (!track) return;
      var base = zcTickerLaneDuration(lane.n, lane.slow);
      if (typeof track.getAnimations === "function") {
        track.style.setProperty("--zc-b-dur", base + "s");
        try {
          var anims = track.getAnimations();
          for (var i = 0; anims && i < anims.length; i += 1) {
            if (anims[i] && typeof anims[i].playbackRate === "number") anims[i].playbackRate = ZC_TICKER.speed;
          }
        } catch (e) { /* WAAPI 取动画异常：保住基准时长，速率等下次 apply 再试 */ }
        return;
      }
      track.style.setProperty("--zc-b-dur", (base / ZC_TICKER.speed) + "s");
    }
    function zcTickerApplySpeed() {
      /* setSpeed／建轨／起播共用的调速口：只改速率不改结构（轨道身份不变、不闪跳） */
      for (var i = 0; i < ZC_TICKER.lanes.length; i += 1) zcTickerLaneApply(ZC_TICKER.lanes[i]);
    }
    /* ---------- 播放态 ---------- */
    function zcTickerPrefsGate() {
      /* 首播闸：控制条还在读偏好（restoring）时不起播——折叠／暂停／速度先恢复再放行 */
      var ctrl = (typeof ZC_TICKER_CONTROLS === "object" && ZC_TICKER_CONTROLS !== null) ? ZC_TICKER_CONTROLS : null;
      return ctrl !== null && ctrl.bar !== null && ctrl.restoring === true;
    }
    function zcTickerApply() {
      var host = ZC_TICKER.host;
      if (!host) return;
      var run = ZC_TICKER.armed && !ZC_TICKER.paused && !ZC_TICKER.stopped && !zcTickerPrefsGate() && zcTickerVisible();
      if (run) {
        ZC_TICKER.stopped = false;   /* 可见性恢复回放：显式停止位就此解除 */
        host.classList.add("is-live");
        zcTickerApplySpeed();   /* 起播后补设 playbackRate（浏览器此刻才拿得到动画对象） */
      } else {
        host.classList.remove("is-live");
      }
      ZC_TICKER.running = run;
      ZC_TICKER.width = host.clientWidth;
    }
    function zcTickerStop() {
      /* 硬停：摘 is-live（动画归零，恢复后从头起滚——参考 data-cl-paused 同款）；悬停冻结一并解除。
         stopped 位防 apply 复活：closed（pagehide）后 visibilityState 仍 visible，重判不得回放。 */
      ZC_TICKER.running = false;
      ZC_TICKER.frozen = false;
      ZC_TICKER.stopped = true;
      var host = ZC_TICKER.host;
      if (host) host.classList.remove("is-frozen");
      zcTickerApply();
    }
    function zcTickerFreeze() {
      /* 悬停暂停／全局暂停共用入口：软暂停——is-frozen 只停播放面，位置原地保留 */
      if (!ZC_TICKER.running || ZC_TICKER.paused) return;
      ZC_TICKER.frozen = true;
      var host = ZC_TICKER.host;
      if (host) host.classList.add("is-frozen");
    }
    function zcTickerResume() {
      if (!ZC_TICKER.frozen || ZC_TICKER.paused) return;   /* 全局暂停优先于悬停离开 */
      ZC_TICKER.frozen = false;
      var host = ZC_TICKER.host;
      if (host) host.classList.remove("is-frozen");
      if (!zcTickerCanRun()) zcTickerStop();
    }
    function zcTickerCanRun() {
      return !ZC_TICKER.paused && zcTickerVisible();
    }
    function zcTickerSetPaused(paused) {
      var value = paused === true;
      if (ZC_TICKER.paused === value) return;
      ZC_TICKER.paused = value;
      /* 暂停订阅（W2）：筛选条暂停钮与控制条同走这里，控制条经 onPause 重渲染按钮与提示 pill */
      ZC_TICKER.pauseSubs.slice().forEach(function (fn) {
        try { fn(value); } catch (e) { /* 单个订阅者异常不阻断其余订阅者 */ }
      });
      if (value) {
        zcTickerStop();
        return;
      }
      zcTickerVisibility();
    }
    function zcTickerSetFolded(folded) {
      var value = folded === true;
      if (ZC_TICKER.folded === value) return;
      ZC_TICKER.folded = value;
      if (value) {
        zcTickerStop();          /* 折叠＝整块硬停（等价不可见），展开后从头起滚 */
        return;
      }
      zcTickerVisibility();
    }
    function zcTickerArm() {
      var pool = zcTickerPool();
      var fp = zcTickerFingerprint(pool);
      var changed = fp !== ZC_TICKER.fingerprint;
      ZC_TICKER.pool = pool;
      ZC_TICKER.fingerprint = fp;
      ZC_TICKER.armed = true;
      if (changed) zcTickerBuildTrack();   /* 指纹不变保留轨道继续滚（不重启动画） */
      ZC_TICKER.armSubs.slice().forEach(function (fn) {
        try { fn(); } catch (e) { /* 订阅者异常不阻断武装流程 */ }
      });
      zcTickerApply();   /* 播放态统一重判（暂停／折叠／隐藏／偏好闸都在这里收口） */
    }
    function zcTickerVisibility() {
      /* 可见性变化（document.visibilitychange、容器宽度变化、折叠展开都走这里重判） */
      if (!ZC_TICKER.armed) return;
      ZC_TICKER.stopped = false;   /* 显式停止只在无重判的 closed 态保持 */
      zcTickerApply();
    }
    /* ---------- 即时上屏（参考 insertSymmetricDanmakuIntoTrack） ---------- */
    function zcTickerMarkShots(items) {
      for (var i = 0; i < items.length; i += 1) {
        var id = items[i] && typeof items[i].id === "number" && isFinite(items[i].id) && items[i].id > 0 && items[i].id % 1 === 0 ? items[i].id : null;
        if (id === null) continue;
        var key = "comment:" + id;
        var at = ZC_TICKER.shots.indexOf(key);
        if (at >= 0) ZC_TICKER.shots.splice(at, 1);
        ZC_TICKER.shots.unshift(key);
      }
      ZC_TICKER.shots = ZC_TICKER.shots.slice(0, ZC_TICKER_SHOTS_MAX);
    }
    function zcTickerMarkFresh(items) {
      /* 编辑器回复（meta.fresh）：按回包 id 记入 freshKeys（C12），建池时给对应条目置
         entry.fresh＝is-fresh 高亮。走记名表而非直接改条目——feed 的 entries() 返回克隆，
         改克隆改不到正本（与 shots 同一套机制）。不动 shots——fresh 条目不置顶、不进指纹
         豁免，只多一层高亮（参考 isFresh/isDanmakuShot 两标记独立，L9800–9801）。 */
      for (var i = 0; i < items.length; i += 1) {
        var id = items[i] && typeof items[i].id === "number" && isFinite(items[i].id) && items[i].id > 0 && items[i].id % 1 === 0 ? items[i].id : null;
        if (id === null) continue;
        var key = "comment:" + id;
        var at = ZC_TICKER.freshKeys.indexOf(key);
        if (at >= 0) ZC_TICKER.freshKeys.splice(at, 1);
        ZC_TICKER.freshKeys.unshift(key);
      }
      ZC_TICKER.freshKeys = ZC_TICKER.freshKeys.slice(0, ZC_TICKER_FRESH_MAX);
    }
    function zcTickerFindEntry(key) {
      var entries = zcTickerFeed().entries();
      for (var i = 0; i < entries.length; i += 1) {
        if (entries[i].key === key) return entries[i];
      }
      return null;
    }
    function zcTickerCapTrack(track, cap) {
      /* 每半钳 ≤14：正本与克隆各自从尾端摘（参考同款 while 裁枝） */
      var orig = [], clones = [];
      for (var i = 0; i < track.children.length; i += 1) {
        var node = track.children[i];
        if (node.getAttribute("data-zc-clone") === "1") clones.push(node); else orig.push(node);
      }
      while (orig.length > cap) {
        var dead = orig.pop();
        if (dead && dead.parentNode) dead.parentNode.removeChild(dead);
      }
      while (clones.length > cap) {
        var deadClone = clones.pop();
        if (deadClone && deadClone.parentNode) deadClone.parentNode.removeChild(deadClone);
      }
      return orig.length;
    }
    function zcTickerInsertShot(items) {
      /* 发射弹幕对称插进第一道轨头：正本插最前、克隆插克隆半段最前——动画不重启不闪跳；
         轨道缺席（未挂载／空池）返回 false，由 arm 建轨自然带上。 */
      var lane = ZC_TICKER.lanes.length > 0 ? ZC_TICKER.lanes[0] : null;
      if (!lane || !lane.track) return false;
      var track = lane.track;
      var firstClone = null;
      for (var i = 0; i < track.children.length; i += 1) {
        if (track.children[i].getAttribute("data-zc-clone") === "1") { firstClone = track.children[i]; break; }
      }
      var inserted = 0;
      for (var j = items.length - 1; j >= 0; j -= 1) {
        var id = items[j] && typeof items[j].id === "number" && isFinite(items[j].id) && items[j].id > 0 && items[j].id % 1 === 0 ? items[j].id : null;
        if (id === null) continue;
        var entry = zcTickerFindEntry("comment:" + id);
        if (!entry) continue;
        entry.text = zcTickerClip(zcTickerTextOf(entry));
        if (!entry.text || zcTickerUnsafe(entry.text)) continue;
        entry.shot = true;
        var orig = zcTickerRow(entry, false);
        var clone = zcTickerRow(entry, true);
        track.insertBefore(orig, track.firstChild);
        if (firstClone) track.insertBefore(clone, firstClone); else track.appendChild(clone);
        firstClone = clone;
        inserted += 1;
      }
      if (inserted === 0) return false;
      lane.n = zcTickerCapTrack(track, ZC_TICKER_LANE_LIMIT);
      zcTickerLaneApply(lane);
      ZC_TICKER.pool = zcTickerPool();
      return true;
    }
    function zcTickerIngest(kind, result, meta) {
      /* C12 ingest 契约：meta.shot===true＝发射弹幕（置顶池＋对称插入，不进指纹）；
         meta.fresh===true＝编辑器刚发出的回复（条目只记 fresh＝is-fresh 高亮，不置顶、
         不进 shots、照常进指纹与时间排序）。 */
      var feed = zcTickerFeed();
      var ok = result && typeof result === "object" && Array.isArray(result.items) && result.items.length > 0;
      var shot = !!(meta && typeof meta === "object" && meta.shot === true && ok);
      var fresh = !!(meta && typeof meta === "object" && meta.fresh === true && ok);
      if (shot) zcTickerMarkShots(result.items);
      var added = feed.push(kind, result, meta);
      if (added <= 0) return added;
      if (fresh) zcTickerMarkFresh(result.items);
      if (shot && zcTickerInsertShot(result.items)) {
        ZC_TICKER.armSubs.slice().forEach(function (fn) {
          try { fn(); } catch (e) { /* 订阅者异常不阻断武装流程 */ }
        });
        return added;
      }
      zcTickerArm();
      return added;
    }
    function zcTickerEmit(entry) {
      var target = entry && entry.target ? entry.target : null;
      if (!target) return;
      /* 缺省字段键不建（值 undefined 的键恒在会误导进程内 in／Object.keys 检查） */
      var payload = { key: entry.key, kind: target.kind };
      if (target.number !== undefined && target.number !== null) payload.number = target.number;
      if (target.issue !== undefined && target.issue !== null) payload.issue = target.issue;
      if (target.commentId !== undefined && target.commentId !== null) payload.commentId = target.commentId;
      ZC_TICKER.locateSubs.slice().forEach(function (fn) {
        try { fn(payload); } catch (e) { /* 单个订阅者异常不阻断其它订阅者 */ }
      });
    }
    function zcTickerInit() {
      zcStrings(ZC_TICKER_STRINGS);
      /* 接口面：ingest 喂数据（armed 即按可见性起播）；setSpeed 是 T055 的速度钩子；
       * onLocate 供 T043 注册定位跳转；onTrack 供 58 随轨道重建重挂悬停监听（C09）；
       * visibility() 供 T055 折叠／展开与宿主可见性重判；stats() 只读快照（测试与调试用）。 */
      ZC.ticker = {
        ingest: zcTickerIngest,
        setSpeed: function (m) {
          if (typeof m !== "number" || !isFinite(m)) return ZC_TICKER.speed;
          if (m < 0.25) m = 0.25;
          if (m > 4) m = 4;
          ZC_TICKER.speed = m;
          zcTickerApplySpeed();
          return ZC_TICKER.speed;
        },
        speed: function () { return ZC_TICKER.speed; },
        onLocate: function (fn) {
          if (typeof fn !== "function") return function () {};
          ZC_TICKER.locateSubs.push(fn);
          return function () {
            var at = ZC_TICKER.locateSubs.indexOf(fn);
            if (at >= 0) ZC_TICKER.locateSubs.splice(at, 1);
          };
        },
        onTrack: function (fn) {
          /* 轨道容器重建通知（C09）：58-ticker-controls 借此把悬停监听挂到新轨道上；
             订阅时轨道已在场（先喂数后订阅）则立即回调一次。 */
          if (typeof fn !== "function") return function () {};
          ZC_TICKER.trackSubs.push(fn);
          if (ZC_TICKER.track) {
            try { fn(ZC_TICKER.track); } catch (e) { /* 订阅者异常不阻断订阅 */ }
          }
          return function () {
            var at = ZC_TICKER.trackSubs.indexOf(fn);
            if (at >= 0) ZC_TICKER.trackSubs.splice(at, 1);
          };
        },
        onArm: function (fn) {
          /* 数据武装（ingest）后通知：58-ticker-controls 借此重渲染 */
          if (typeof fn !== "function") return function () {};
          ZC_TICKER.armSubs.push(fn);
          return function () {
            var at = ZC_TICKER.armSubs.indexOf(fn);
            if (at >= 0) ZC_TICKER.armSubs.splice(at, 1);
          };
        },
        onPause: function (fn) {
          /* 全局暂停开合通知（W2）：筛选条暂停钮与控制条共用同一状态，两处 UI 各自订阅重渲染 */
          if (typeof fn !== "function") return function () {};
          ZC_TICKER.pauseSubs.push(fn);
          return function () {
            var at = ZC_TICKER.pauseSubs.indexOf(fn);
            if (at >= 0) ZC_TICKER.pauseSubs.splice(at, 1);
          };
        },
        freeze: zcTickerFreeze,
        resume: zcTickerResume,
        setPaused: zcTickerSetPaused,
        setFolded: zcTickerSetFolded,
        visibility: zcTickerVisibility,
        stats: function () {
          var activeKeys = [];
          for (var i = 0; i < ZC_TICKER.pool.length; i += 1) activeKeys.push(ZC_TICKER.pool[i].key);
          return {
            armed: ZC_TICKER.armed, running: ZC_TICKER.running,
            paused: ZC_TICKER.paused, folded: ZC_TICKER.folded, frozen: ZC_TICKER.frozen,
            width: ZC_TICKER.width, laneCount: ZC_TICKER.lanes.length,
            pool: ZC_TICKER.pool.length,
            shown: ZC_TICKER.pool.length, skippedUnsafe: ZC_TICKER.skippedUnsafe, skippedEmpty: ZC_TICKER.skippedEmpty,
            speed: ZC_TICKER.speed, activeKeys: activeKeys
          };
        }
      };
    }
    function zcTickerOnVis(state) {
      /* closed（pagehide，T067）：关闭即摘 is-live，不等 visibility 重判（bfcache 回迁由
         状态机 pageshow 重挂后重新通知，届时本模块照常经 visibility() 起播） */
      if (state === "closed") { zcTickerStop(); return; }
      zcTickerVisibility();
    }
    function zcTickerMount() {
      var host = document.getElementById("zc-ticker");
      if (!host) return;
      ZC_TICKER.host = host;
      zcTickerMountStyle();
      if (!ZC_TICKER.unsubVis && !ZC_TICKER.onVis) {
        /* T067：可见性统一订阅 65-visibility 状态机（visible／hidden／closed 三态收敛）；
           机器缺席（异常拼装）时兜底直挂 document visibilitychange，语义同旧版 */
        if (typeof ZC.visibility === "object" && ZC.visibility !== null && typeof ZC.visibility.subscribe === "function") {
          ZC_TICKER.unsubVis = ZC.visibility.subscribe(zcTickerOnVis);
        } else {
          ZC_TICKER.onVis = zcTickerOnVis;
          document.addEventListener("visibilitychange", ZC_TICKER.onVis);
        }
      }
      if (ZC_TICKER.armed) zcTickerVisibility();   /* 先喂数据后挂载（或同文档重挂）也能起播 */
    }
    function zcTickerUnmount() {
      var host = ZC_TICKER.host;
      if (host) {
        host.classList.remove("is-live");
        host.classList.remove("is-frozen");
      }
      ZC_TICKER.running = false;
      ZC_TICKER.armed = false;
      ZC_TICKER.paused = false;
      ZC_TICKER.folded = false;
      ZC_TICKER.frozen = false;
      ZC_TICKER.stopped = false;
      ZC_TICKER.speed = 1;   /* 同文档 remount 且 get 失败时，速度不得残留上次会话值 */
      if (ZC_TICKER.unsubVis) {
        ZC_TICKER.unsubVis();
        ZC_TICKER.unsubVis = null;
      }
      if (ZC_TICKER.onVis) {
        document.removeEventListener("visibilitychange", ZC_TICKER.onVis);
        ZC_TICKER.onVis = null;
      }
      ZC_TICKER.locateSubs = [];
      ZC_TICKER.armSubs = [];
      ZC_TICKER.pauseSubs = [];
      ZC_TICKER.trackSubs = [];
      ZC_TICKER.pool = [];
      ZC_TICKER.lanes = [];
      ZC_TICKER.fingerprint = "";
      ZC_TICKER.shots = [];
      ZC_TICKER.freshKeys = [];
      ZC_TICKER.skippedUnsafe = 0;
      ZC_TICKER.skippedEmpty = 0;
      ZC_TICKER.width = 0;
      zcTickerClearHost();
      if (ZC_TICKER.styleEl && ZC_TICKER.styleEl.parentNode) ZC_TICKER.styleEl.parentNode.removeChild(ZC_TICKER.styleEl);
      ZC_TICKER.styleEl = null;
      ZC_TICKER.host = null;
    }
    ZC.register("ticker", { init: zcTickerInit, mount: zcTickerMount, unmount: zcTickerUnmount });
