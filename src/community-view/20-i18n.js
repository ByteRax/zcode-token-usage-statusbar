    /* ---------- 文案 ----------
       一张字典表：键不带模块前缀也会撞名，后续分片合并词条时自行带前缀；zh 与 en 的键集合必须一致。
       取词走 zcT（挂到 ZC.t）：当前语言 → en → zh → 键名，逐级回退不抛错；语言来自宿主 hostContext
       或 navigator.language，zh 缺省。 */
    var ZC_I18N = {
      zh: {
        "app.title": "社区讨论",
        "state.loading": "正在加载…",
        "state.empty.title": "还没有话题",
        "state.empty.refresh": "刷新",
        "state.error.retry": "重试",
        "state.ready.hint": "列表已就绪",
        "error.unsupported": "当前宿主不支持社区讨论页面",
        "error.host-unavailable": "社区服务暂时不可用，请稍后重试",
        "error.timeout": "请求超时，请重试",
        "error.busy": "请求太频繁，请稍后重试",
        "error.invalid_input": "请求参数无效",
        "error.network": "网络异常，请检查连接后重试",
        "error.unknown": "出了点问题，请重试",
        "error.limited.quota": "GitHub 匿名请求额度已用完（每小时 60 次）",
        "error.limited.retryAt": "{time} 后恢复",
        "error.limited.hint": "连接 GitHub 账号后额度更高",
        "error.limited.connect": "免密连接 GitHub",
        "quick.row.label": "快捷弹幕",
        "quick.placeholder": "发一条弹幕到综合讨论帖…（公开，建议 200 字以内）",
        "quick.send": "发送",
        "quick.sending": "发送中…",
        "quick.reason.disconnected": "未连接 GitHub，已禁用发送",
        "quick.reason.empty": "请输入内容",
        "quick.reason.long": "内容超过 4000 字符",
        "quick.confirm.title": "确认发送弹幕",
        "quick.confirm.scope": "将以当前 GitHub 账号公开发布到 {repo} 综合讨论帖 #{number}",
        "quick.confirm.cancel": "取消",
        "quick.confirm.publish": "发送",
        "quick.unknown.note": "发送结果未知，可能已发出",
        "quick.unknown.check": "先查是否已发出",
        "quick.unknown.checking": "查询中…",
        "quick.unknown.recheck": "稍后再查",
        "quick.unknown.recheckNote": "查询没有完成，可稍后再查",
        "quick.unknown.posted": "已发出",
        "quick.unknown.notPosted": "未发现已发出的弹幕，可修改后再次发送（需再次确认）",
        "quick.unknown.close": "知道了",
        "chrome.fav": "收藏与历史",
        "chrome.fav.title": "查看收藏、最近访问与已读，并可清除本地历史",
        "list.fav": "已收藏",
        "fav.panel.title": "收藏与历史",
        "fav.panel.close": "关闭",
        "fav.panel.refresh": "刷新",
        "fav.loading": "正在读取本地数据…",
        "fav.favorites.title": "收藏（{count}）",
        "fav.recent.title": "最近访问（{count}）",
        "fav.empty.favorites": "还没有收藏。在话题详情点「收藏」即可保存到这里（按账号本地保存）",
        "fav.empty.recent": "还没有最近访问",
        "fav.read.summary": "已读 {count} 帖",
        "fav.read.mark": "已读",
        "fav.unread.mark": "未读",
        "fav.row.open": "打开话题 #{n}",
        "fav.row.remove": "移除收藏",
        "fav.clear.history": "清除历史",
        "fav.clear.all": "清空全部",
        "fav.clear.history.confirm.title": "确认清除历史？",
        "fav.clear.history.confirm.scope": "将清除最近访问与已读标记；收藏保留；帖子草稿保存在另一处，不受影响。",
        "fav.clear.all.confirm.title": "确认清空全部本地数据？",
        "fav.clear.all.confirm.scope": "将清除收藏、最近访问与已读标记，无法恢复；帖子草稿保存在另一处，不受影响。",
        "fav.clear.confirm.yes": "确认清除",
        "fav.clear.confirm.no": "取消",
        "fav.error.load": "本地数据读取失败，可点「刷新」重试",
        "fav.error.act": "操作失败，请重试",
        "fav.detail.add": "收藏",
        "fav.detail.add.title": "收藏这个话题（本地保存，按账号隔离，不打 GitHub）",
        "fav.detail.remove": "取消收藏",
        "fav.detail.remove.title": "取消收藏这个话题（本地操作，不打 GitHub）"
      },
      en: {
        "app.title": "Community Hub",
        "state.loading": "Loading…",
        "state.empty.title": "No topics yet",
        "state.empty.refresh": "Refresh",
        "state.error.retry": "Retry",
        "state.ready.hint": "List is ready",
        "error.unsupported": "This host does not support the community page",
        "error.host-unavailable": "Community service is unavailable, try again later",
        "error.timeout": "Request timed out, try again",
        "error.busy": "Too many requests, try again shortly",
        "error.invalid_input": "Invalid request",
        "error.network": "Network error, check your connection and try again",
        "error.unknown": "Something went wrong, try again",
        "error.limited.quota": "GitHub's anonymous request quota is used up (60 per hour)",
        "error.limited.retryAt": "recovers after {time}",
        "error.limited.hint": "Connect a GitHub account for a higher quota",
        "error.limited.connect": "Connect GitHub",
        "quick.row.label": "Quick ticker",
        "quick.placeholder": "Post a ticker to the megathread… (public, 200 characters or fewer recommended)",
        "quick.send": "Send",
        "quick.sending": "Sending…",
        "quick.reason.disconnected": "GitHub is not connected; sending is disabled",
        "quick.reason.empty": "Enter a message",
        "quick.reason.long": "Message exceeds 4000 characters",
        "quick.confirm.title": "Confirm sending",
        "quick.confirm.scope": "Will be published publicly under the current GitHub account to the {repo} megathread #{number}",
        "quick.confirm.cancel": "Cancel",
        "quick.confirm.publish": "Send",
        "quick.unknown.note": "The outcome is unknown; it may have been posted",
        "quick.unknown.check": "Check whether it was posted",
        "quick.unknown.checking": "Checking…",
        "quick.unknown.recheck": "Check again later",
        "quick.unknown.recheckNote": "The lookup did not finish; you can check again later",
        "quick.unknown.posted": "It was posted",
        "quick.unknown.notPosted": "No posted ticker was found; you can edit and send again (confirmation required)",
        "quick.unknown.close": "Got it",
        "chrome.fav": "Favorites & history",
        "chrome.fav.title": "See favorites, recent visits and read marks; clear local history",
        "list.fav": "Favorited",
        "fav.panel.title": "Favorites & history",
        "fav.panel.close": "Close",
        "fav.panel.refresh": "Refresh",
        "fav.loading": "Reading local data…",
        "fav.favorites.title": "Favorites ({count})",
        "fav.recent.title": "Recent visits ({count})",
        "fav.empty.favorites": "No favorites yet. Use \"Favorite\" on a topic to keep it here (saved locally per account)",
        "fav.empty.recent": "No recent visits yet",
        "fav.read.summary": "{count} topics marked as read",
        "fav.read.mark": "Read",
        "fav.unread.mark": "Unread",
        "fav.row.open": "Open topic #{n}",
        "fav.row.remove": "Remove favorite",
        "fav.clear.history": "Clear history",
        "fav.clear.all": "Clear all",
        "fav.clear.history.confirm.title": "Clear history?",
        "fav.clear.history.confirm.scope": "This clears recent visits and read marks; favorites are kept; post drafts live elsewhere and are not touched.",
        "fav.clear.all.confirm.title": "Clear all local data?",
        "fav.clear.all.confirm.scope": "This clears favorites, recent visits and read marks; it cannot be undone; post drafts live elsewhere and are not touched.",
        "fav.clear.confirm.yes": "Clear now",
        "fav.clear.confirm.no": "Cancel",
        "fav.error.load": "Could not read local data; press Refresh to retry",
        "fav.error.act": "The action failed; try again",
        "fav.detail.add": "Favorite",
        "fav.detail.add.title": "Favorite this topic (saved locally per account, no GitHub call)",
        "fav.detail.remove": "Unfavorite",
        "fav.detail.remove.title": "Remove this topic from favorites (local operation, no GitHub call)"
      }
    };
    function zcLangOf(locale) {
      return String(locale == null ? "" : locale).toLowerCase().indexOf("en") === 0 ? "en" : "zh";
    }
    /* 合并后续分片的词条表：只收 zh/en 两个键行，同名键以后合并者为准；无参返回实时表便于检查 */
    function zcStrings(table) {
      if (!table || typeof table !== "object") return ZC_I18N;
      ["zh", "en"].forEach(function (lang) {
        var source = table[lang];
        if (!source || typeof source !== "object") return;
        Object.keys(source).forEach(function (key) {
          ZC_I18N[lang][key] = source[key];
        });
      });
      return ZC_I18N;
    }
    function zcT(key, vars) {
      var lang = ZC_STATE && ZC_STATE.lang === "en" ? "en" : "zh";
      var row = ZC_I18N[lang];
      var text = row && Object.prototype.hasOwnProperty.call(row, key) ? row[key] : undefined;
      if (text === undefined && lang !== "en") {
        text = Object.prototype.hasOwnProperty.call(ZC_I18N.en, key) ? ZC_I18N.en[key] : undefined;
      }
      if (text === undefined && lang !== "zh") {
        text = Object.prototype.hasOwnProperty.call(ZC_I18N.zh, key) ? ZC_I18N.zh[key] : undefined;
      }
      if (typeof text !== "string") return key;
      if (vars) {
        Object.keys(vars).forEach(function (name) {
          text = text.split("{" + name + "}").join(String(vars[name]));
        });
      }
      return text;
    }
    /* 语言切换：同步根元素 lang 与标题，并经状态订阅触发重画 */
    function zcSetLang(locale) {
      var lang = zcLangOf(locale);
      zcSetState({ lang: lang });
      document.documentElement.setAttribute("lang", lang === "en" ? "en" : "zh-CN");
      document.title = zcT("app.title");
      return lang;
    }
