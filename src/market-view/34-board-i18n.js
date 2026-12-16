      /* ---------- 板块域＋净值曲线词条（LK-07/12，V4；中英键集对齐） ----------
         码先过词典再上屏（底契约 §7.19）：词典没有的码照原样显示，不吞、不猜、不出空位。
         本分片只做「向既有词典并入新键」，不改 15-i18n 的任何既有词条（共享文件零改动）。 */
      mergeDict(L.zh, {
        nav_sectors: "板块", boardTitle: "板块",
        boardSearchPh: "搜索板块名称", boardSortLabel: "排序",
        sortBoard_default: "默认排序", sortBoard_change_desc: "涨跌幅在前",
        boardWatched: "我的关注", boardWatchEmpty: "暂无关注板块（列表行上「加关注」即可添加）",
        boardWatch: "加关注", boardUnwatch: "取消关注",
        boardEmpty: "暂无板块数据", boardNoSrc: "板块数据源未开启：到 设置 → 数据源 开启「新浪板块」后可用",
        boardGoSettings: "去设置", boardFilterNone: "没有匹配的板块",
        boardLeader: "领涨股", boardMembers: "成分股", boardAsOf: "截至 @1",
        boardColName: "名称", boardColCode: "代码", boardColPrice: "现价", boardColChange: "涨跌幅",
        boardColTurnover: "换手", boardColWeight: "权重",
        boardLoadedRows: "已加载 @1 行", boardMembersEmpty: "暂无成分股数据", boardMembersNoSrc: "成分数据源未开启",
        boardDetailMissing: "板块详情不存在或已下架，请返回列表重试",
        boardOpenDetail: "查看个股详情", boardAddWatchRow: "加自选", boardAlertRow: "预警",
        fdChart: "净值走势", fdChartGap: "缺口 @1 处", fdChartFromTo: "@1 ~ @2",
        fdRange3m: "近3月", fdRange1y: "近1年", fdRange3y: "近3年",
        fdHistTable: "历史表", fdHistShow: "展开历史表", fdHistHide: "收起历史表",
      });
      mergeDict(L.en, {
        nav_sectors: "Boards", boardTitle: "Boards",
        boardSearchPh: "Search boards", boardSortLabel: "Sort",
        sortBoard_default: "Default order", sortBoard_change_desc: "Top gainers first",
        boardWatched: "My watchlist", boardWatchEmpty: "No boards watched yet (use Follow on a row)",
        boardWatch: "Follow", boardUnwatch: "Unfollow",
        boardEmpty: "No sector data yet", boardNoSrc: "Sector data source is off: enable Sina Boards in Settings → Data sources",
        boardGoSettings: "Open settings", boardFilterNone: "No matching boards",
        boardLeader: "Top gainer", boardMembers: "Members", boardAsOf: "As of @1",
        boardColName: "Name", boardColCode: "Code", boardColPrice: "Price", boardColChange: "Change",
        boardColTurnover: "Turnover", boardColWeight: "Weight",
        boardLoadedRows: "@1 rows loaded", boardMembersEmpty: "No member data yet", boardMembersNoSrc: "Member data source is off",
        boardDetailMissing: "This board is gone; go back and retry",
        boardOpenDetail: "Open instrument detail", boardAddWatchRow: "Watch", boardAlertRow: "Alert",
        fdChart: "NAV trend", fdChartGap: "@1 gap(s)", fdChartFromTo: "@1 ~ @2",
        fdRange3m: "3M", fdRange1y: "1Y", fdRange3y: "3Y",
        fdHistTable: "Table", fdHistShow: "Show table", fdHistHide: "Hide table",
      });
