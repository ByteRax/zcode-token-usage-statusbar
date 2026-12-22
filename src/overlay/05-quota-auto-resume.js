  /* ---------- v603 套餐限额恢复自动续跑 ----------
   * 会话因 5 小时套餐限额中断（宿主横幅 data-testid="v4-session-quota-banner"）时记录该
   * 会话与横幅里的重置时间；到点（resetAt+90s）确认额度恢复后，在同一会话输入框填入固定
   * 续跑文案并点击发送键，只发一次。默认关（localStorage zusage3.autoResume 仅显式 "1"
   * 开），关闭时零足迹：不挂观察器、不挂定时器、不发请求。
   * 纯 DOM + 进程级 state.data.quota，不进实例闭包：region=从横幅上溯找到的含
   * v4-composer-input 的节点，sid 读宿主自有 data-session-id（与渲染桥 scope 属性同节点，
   * 不依赖桥补装）。发送复用 v108 压缩兜底通道的官方 E2E 输入桥（Lexical 直写 DOM 不进
   * EditorState，唯一官方写通道）+ v4-composer-send click；写前门控全部前置到 setText 之前
   * （拒绝不留残迹，同 v110 纪律），唯独发送键可用性在写入之后判定（v627 两阶段发送，见
   * zuQarSend：宿主 v4 发送键在空草稿时恒 disabled）。恢复确认读 state.data.quota.sources 派生视图的
   * fiveHour 窗口（01-normalizers 归一化产物，与额度 chip tooltip 同源），刷新经既有
   * quota-refresh action（绕 TTL 与软冻结）；拿不到窗口按宿主横幅时间放行（重置时间是
   * 宿主自己的执行时刻，quota 确认只是防早发的冗余校验）。
   * 本分片顶层零副作用（与 05-task-background-running 同纪律）：由 spawnInstance 末尾
   * 幂等启动；周期工作一律 setTimeout 自续约（结算即清句柄并 unref），不新增任何
   * interval 类定时器（statusRotator 具名切片区段对周期定时器形状有全源计数契约）；
   * 换代（stale）后旧链下一拍自停并断开观察器。
   * 无 body 级浮层、无样式表，不涉 no-drag 四处登记。inject-main 与主进程零改动。
 * v627 跨会话识别 / 到点即办 / 自动切会话：中断会话不必在前台——
 * zusage.py 在桌面快照顶层给出「被 5 小时上限中断、其后无活动」的主会话清单 quota_interrupted，对账拍据此
 * 武装带 db 标记的条目；到点而没有会话区时，等用户空闲（30 秒无输入）点侧栏会话项切过去，发完切回
 * （多窗口经 localStorage 认领互斥）；扫描见到已到点的在场条目即挂一次性唤醒，不等 30 秒拍。
 * 切回等宿主接纳（草稿被清空）而不是固定延时，发送成功后一律切回（可抢视图）；放弃后 10 分钟同一中断
 * 再来一轮（维护者决定，2026-12-05）。
 * v637 已发送标记落盘（每日巡检 WDA-107）：lastFire 另存 localStorage zusage3.autoResumeFire，zuQarBoot 读回——
 * 冷却与 tooltip「已发送」行跨热重载 / 重注入 / 客户端重启成立。重注入是每次部署浮层都会发生的常规动作：
 * 只在进程内记的话，同一张已到点的横幅（或库里仍列出的中断）会在新代以 attempts=0 立即重新武装，额度数据
 * 缺席 / 全 stale 时按宿主横幅时刻放行，每次重载多发一条「继续」，§4「同一重置时刻至多每 30 分钟一条」被打破。
 * v657 重置卡核销后的早发（窗口见证）：核销后额度源的 fiveHour 窗口不再带记录的重置时刻——刚核销
 * {percent:0, resetsAt:null}，恢复使用后换成约 5 小时后的新窗——按重置时刻匹配窗口的早发确认恒「无匹配」，
 * 中断会话干等到原始重置时刻（2026-12-06 真机：核销成功、四个中断会话无一续跑）。开关开着时每拍把各源
 * 当前的窗口记进见证表 zuQarSeen（落 localStorage，重注入后读回），早发确认对「见证过同窗窗口」的源认
 * 「窗口被撤 / 整窗前移且已用 ≤90%」；没见证过的源照旧不计。
 * v700 ZCode 4.2 限额横幅改版适配 + 早发豁免空闲门：4.2 把前台限额横幅从 data-testid="v4-session-quota-banner"
 * 换成 conversation-credits 系列（真机 2026-12-08 实证：横幅本体无 testid，只有「立即购买/已购记录」按钮带
 * conversation-credits-buy / -history），文案也不再带「限额将在 … 重置」时刻——旧选择器扫不到，前台武装路径
 * 整条失活，只剩 db 对账路径，而它自动切会话前的「用户空闲 30 秒」门与「用户盯着横幅等续跑」的主场景互斥
 * （同日真机：15:43 撞限、15:47 手动重置 5 小时额度，早发一直 wait，16:03 用户自己点宿主「续期」后
 * 会话脱离 quota_interrupted 清单、挂起条目被对账撤下——功能从头到尾没发过一条「继续」）。修复：
 * 横幅锚点扩为「旧 testid 或 conversation-credits-buy 按钮」（region 上溯与 sid 校验不变——按钮若出现在
 * 非会话区，自然找不到 composer 而不武装）；锚文本解析不出重置时刻时按额度源 fiveHour 窗口兜底（撞限
 * 时刻窗口的 resetsAt 恰为限额重置时刻，与错误正文同一句时刻；额度数据缺席/无 ok 且未 stale 的源仍不
 * 武装，fail-closed 口径不变）。早发路径豁免空闲门（维护者拍板 2026-12-08）：重置已发生+开关已开=
 * 明确授权尽快续跑，发完照旧切回原会话；到点路径照旧等用户空闲。
 * v811 早发唯一源归属（12-17 真机：续期先于武装，旧窗没赶上见证，早发干等到点 19:06）：清单里带
 * fiveHour 窗的源（总数不看新鲜度/状态）只有一个时，唯一性即归属——它必是本次中断的套餐，fresh、
 * ok、旧窗不在带内（被撤或换新）且已用 ≤90% 即认恢复，不等见证表；多源清单维持 v657 fail-closed
 * （没见证过仍不计，别家账号的空窗不顶替）。到点路径与 AND 方向原样。 */
  var ZU_QR_BANNER_SEL = '[data-testid="v4-session-quota-banner"], [data-testid="conversation-credits-buy"]';
  var ZU_QR_INPUT_SEL = '[data-testid="v4-composer-input"]';
  var ZU_QR_STOP_SEL = '[data-testid="v4-stop"]';
  var ZU_QR_SEND_SEL = '[data-testid="v4-composer-send"]';
  var ZU_QR_POLL_MS = 30000;          // 到期轮询节奏（隐藏窗口被节流到约 1 分钟粒度属预期）
  var ZU_QR_DEBOUNCE_MS = 400;        // 横幅出现/消失的观察去抖
  var ZU_QR_FIRE_BUFFER_MS = 90000;   // 宿主重置边界缓冲
  var ZU_QR_RETRY_MS = 120000;        // 未恢复/通道暂不可用的重试间隔
  var ZU_QR_MAX_ATTEMPTS = 3;         // 到点后最多尝试次数（含首次）
  var ZU_QR_COOLDOWN_MS = 1800000;    // 自动续跑后同会话冷却（防循环）
  var ZU_QR_EARLY_MS = 300000;        // 提前续跑的最短挂起时长（额度数据管道至少一轮刷新后才有可信读数）
  var ZU_QR_WIN_MATCH_MS = 900000;    // fiveHour 窗口与记录重置时刻的匹配带宽
  var ZU_QR_WIN_AHEAD_MS = 300000;    // 窗口重置时刻前移超过该值也算恢复
  var ZU_QR_STALE_PEND_MS = 600000;   // 读回持久化条目时 resetAt 已过期超过该值即丢弃
  var ZU_QR_KEEP_MS = 1800000;        // 已终结条目（已发送/已放弃）在 tooltip 上的保留时长
  var ZU_QR_SEND_WAIT_MS = 3000;      // 写入续跑文案后等宿主启用发送键的上限（隐藏窗口里兜底定时器可被节流到约 1 分钟后才收尾）
  var ZU_QR_SETTLE_MS = 200;          // 到点即办的唤醒间隔：横幅刚出现 / 刚切会话后等会话区与输入桥挂好；切换在途期间按它续拍（v627）
  var ZU_QR_IDLE_MS = 30000;          // 自动切会话前的最短无输入时长（用户在场敲键盘时不抢视图）
  var ZU_QR_NAV_WAIT_MS = 10000;      // 点击侧栏项后等目标会话区出现（及桥就绪）的上限
  var ZU_QR_MAX_NAV = 3;              // 同一条目自动切会话的次数上限（等待与切换不计尝试，用尽才计）
  var ZU_QR_RESTORE_MS = 1500;        // 发送成功后切回原会话的兜底上限：正常是草稿一被宿主清空就切回（zuQarBackWatch）
  var ZU_QR_REROUND_MS = 600000;      // 放弃后同一中断再来一轮的间隔
  var ZU_QR_REARM_MS = 120000;        // 挂起条目被静默丢弃后，同一 (sid, resetAt) 的再武装间隔
  var ZU_QR_CLAIM_MS = 90000;         // 多窗口自动切会话的认领有效期
  var ZU_QR_MAIN_PANE_TESTID = "v4-session-pane-workspace-main";   // 宿主主窗格（与 data-session-id 同节点）
  var ZU_QR_INPUT_EVENTS = ["keydown", "pointerdown", "wheel", "input"];
  var ZU_QR_LS_PREF = "zusage3.autoResume";
  var ZU_QR_LS_PEND = "zusage3.autoResumePend";
  var ZU_QR_LS_CLAIM = "zusage3.autoResumeClaim";
  var ZU_QR_LS_FIRE = "zusage3.autoResumeFire";   // 已发送标记 {sid: 发送时刻}（v637，跨热重载 / 重启）
  var ZU_QR_LS_SEEN = "zusage3.autoResumeSeen";   // 见证表：各额度源见过的 fiveHour 窗口（v657）
  var ZU_QR_SEEN_MS = 21600000;      // 见证保留时长：窗口最长 5 小时 + 匹配带 + 到点后的重试余量
  var zuQarTimer = 0, zuQarDeb = 0, zuQarObs = null;
  var zuQarWakeT = 0, zuQarBackT = 0, zuQarBackObs = null;   // 到点即办唤醒 / 切回兜底定时器 / 切回接纳观察器（各一）
  var zuQarBackFrom = "", zuQarBackAt = 0;   // 切回点击已发出、主窗格还没换离被切回的会话：其间不切下一条
  var zuQarLastInput = 0, zuQarInputOn = false;   // 最近一次用户输入的时刻（开关开启时挂监听）
  var zuQarDropped = {};              // "sid|resetAt" → 挂起条目被静默丢弃的时刻（REARM_MS 内不再武装）
  var zuQarSeen = {};                 // "src:<源id>" → [{r, at}]（旧→新）该源见过的 fiveHour 窗口重置时刻与首见时刻（v657：核销后窗口对不上重置时刻，早发只认见证过的源）
  var zuQarMirror = [];               // 读回时因会话不在场未被采纳的镜像条目：留给对账武装 db 条目时读回预算（一次性）
  var zuQarWho = String(Math.random());   // 本页面标识：认领互斥据此区分窗口
  var zuQarEntries = [];              // {sid, resetAt, recordedAt, attempts, nextTryAt, st, region, earlyAttempts, earlyNext, earlyDone}（early 三字段进程内，不落镜像；v627 另有 db 与 nav* 进程内字段）
  var zuQarLastFire = {};             // sid → 发送时刻（冷却与 tooltip「已发送」共用；发送时落 localStorage，zuQarBoot 读回）
  var zuQarBannerCount = 0;           // 上次扫描见到的限额横幅数：为 0 且无挂起条目＝完全空闲，观察器记录才允许预过滤

  function zuQarEnabled() {
    try {
      return typeof localStorage === "object" && localStorage && localStorage.getItem(ZU_QR_LS_PREF) === "1";
    } catch (e) { return false; }
  }
  /* ⚙ 行入口：写偏好并即时武装/停火。关闭不清 localStorage 挂起镜像——重开按 §6 读回。 */
  function zuQarSetPref(on) {
    try { localStorage.setItem(ZU_QR_LS_PREF, on ? "1" : "0"); } catch (e) { }
    if (on) zuQarBoot(); else zuQarStop();
  }
  function zuQarFail() {
    FATAL.qrErr = (FATAL.qrErr || 0) + 1;   // 计数与最近异常串分离（qrErrLast），消费方按数字判读
  }
  /* 横幅文案 → 重置时刻毫秒（本地时区）。只认宿主 v4 文案「限额将在 YYYY-MM-DD HH:MM:SS 重置」，
   * 宿主改版解析失败即不记录（fail-closed）。 */
  function zuQarParseReset(text) {
    var m = /\u9650\u989d\u5c06\u5728\s*(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(text || ""));
    if (!m) return 0;
    var t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
    return isFinite(t.getTime()) ? t.getTime() : 0;
  }
  /* v700：4.2 横幅不带重置时刻——按额度源 fiveHour 窗口兜底。撞限时刻窗口的 resetsAt 就是限额
   * 重置时刻（与宿主错误正文同一句时刻）。多源口径 fail-closed：全部 ok 且未 stale 的 fiveHour
   * 窗口必须收敛在同一匹配带内才采信（别家账号先恢复不代表本会话套餐已恢复，同 zuQarQuotaRecovered
   * 的 AND 信任方向）；分歧或没有可用源一律返回 0（不武装）。 */
  function zuQarQuotaWinResetAt() {
    try {
      var sources = state && state.data && state.data.quota ? state.data.quota.sources : null;
      if (!sources || typeof sources !== "object") return 0;
      var chosen = 0;
      for (var id in sources) {
        if (!Object.prototype.hasOwnProperty.call(sources, id)) continue;
        var sv = sources[id];
        if (!sv || (sv.status && sv.status !== "ok") || sv.stale) continue;
        var rAt = zuQarWinAt(sv.windows && sv.windows.fiveHour);
        if (!rAt) continue;
        if (chosen && Math.abs(rAt - chosen) > ZU_QR_WIN_MATCH_MS) return 0;   // 多源分歧：不采信
        if (!chosen) chosen = rAt;
      }
      return chosen;
    } catch (e) { }
    return 0;
  }
  /* 横幅 → 会话区：向上爬（≤8 层）找第一个包含 composer 输入框的祖先；找不到返回 null。
   * 每层只 querySelector 一次，region 即该层——横幅与输入卡同区的浅层包装，不外扩到整个窗格。 */
  function zuQarRegionOf(banner) {
    try {
      var lvl = banner.parentElement;
      for (var i = 0; lvl && i < 8; i++, lvl = lvl.parentElement) {
        if (typeof lvl.querySelector !== "function") break;
        if (lvl.querySelector(ZU_QR_INPUT_SEL)) return lvl;
      }
    } catch (e) { zuQarFail(); }
    return null;
  }
  function zuQarSidOf(region) {
    try {
      var pane = region.closest ? region.closest("[data-session-id]") : null;
      var sid = pane ? pane.getAttribute("data-session-id") : "";
      return sid ? String(sid) : "";
    } catch (e) { return ""; }
  }
  /* 几何可见：宿主可能以 display:none 残留 v4-stop 节点（仅 isConnected 会把可发送误判成生成中）；
   * 读矩形失败按可见处理——把「不在生成」误判成「在生成」只会少发，方向安全。 */
  function zuQarShown(el) {
    try {
      var r = el.getBoundingClientRect();
      return !!(r && r.width > 0 && r.height > 0);
    } catch (e) { return true; }
  }
  /* 依据持久化摘要找当前文档里的会话区：要求限额横幅在场且解析出的重置时刻一致、sid 匹配。 */
  function zuQarRefind(sid, resetAt) {
    try {
      var banners = document.querySelectorAll(ZU_QR_BANNER_SEL);
      for (var i = 0; i < banners.length; i++) {
        var r = zuQarRegionOf(banners[i]);
        if (!r) continue;
        if (zuQarParseReset(banners[i].textContent) !== resetAt) continue;
        if (zuQarSidOf(r) !== sid) continue;
        return r;
      }
    } catch (e) { zuQarFail(); }
    return null;
  }
  /* ---------- v627 跨会话识别 / 到点即办 / 自动切会话 ---------- */
  function zuQarValidSid(sid) { return /^[A-Za-z0-9_-]+$/.test(sid); }
  /* 按 sid 找在场的会话窗格（含 composer 输入框的 [data-session-id] 节点）：db 条目在横幅被用户点掉时也认。 */
  function zuQarPaneOf(sid) {
    if (!zuQarValidSid(sid)) return null;
    try {
      var panes = document.querySelectorAll("[data-session-id]"), i;
      for (i = 0; i < panes.length; i++) {
        if (panes[i].getAttribute("data-session-id") !== sid) continue;
        if (panes[i].querySelector(ZU_QR_INPUT_SEL)) return panes[i];
      }
    } catch (e) { zuQarFail(); }
    return null;
  }
  /* 条目当前的会话区：在场的旧引用 → 按横幅重查 → db 条目再按窗格找。 */
  function zuQarRegionFor(entry) {
    var region = entry.region && entry.region.isConnected ? entry.region : null;
    if (!region) region = zuQarRefind(entry.sid, entry.resetAt);
    if (!region && entry.db) region = zuQarPaneOf(entry.sid);
    return region;
  }
  /* 会话区里就绪的输入桥（节点 + __zcodeLexicalInputE2E + data-e2e-lexical-bridge="ready"），没有返回 null。 */
  function zuQarBridgeOf(region) {
    if (!region || !region.isConnected) return null;
    var input = null, api = null;
    try { input = region.querySelector(ZU_QR_INPUT_SEL); } catch (e) { return null; }
    try { api = input ? input.__zcodeLexicalInputE2E : null; } catch (e) { }
    var ready = false;
    try { ready = !!(input && api && input.getAttribute("data-e2e-lexical-bridge") === "ready"); } catch (e) { }
    return ready ? api : null;
  }
  /* 刚切过去时「可以立刻发」的条件：输入桥就绪且发送键在场（§4 写前门控的两项设备检查）。 */
  function zuQarReady(region) {
    if (!zuQarBridgeOf(region)) return false;
    try { return !!region.querySelector(ZU_QR_SEND_SEL); } catch (e) { return false; }
  }
  /* 侧栏会话项 LI[data-testid="task-item-<sid>"]（宿主行 onClick 即选中会话；合成 click 的 detail 为 0，
   * 不被「双击第二击」分支吞掉）。sid 过白名单后才拼进属性选择器（白名单内无引号/方括号），
   * 文档序首个匹配；找不到返回 null。 */
  function zuQarItem(sid) {
    if (!zuQarValidSid(sid)) return null;
    try { return document.querySelector('[data-testid="task-item-' + sid + '"]') || null; }
    catch (e) { zuQarFail(); }
    return null;
  }
  /* 宿主主窗格（ZU_QR_MAIN_PANE_TESTID 与 data-session-id 同节点）当前会话 sid：
   * 精确命中的首个节点上读；窗格缺席或无该属性返回空串。 */
  function zuQarMainSid() {
    try {
      var pane = document.querySelector('[data-testid="' + ZU_QR_MAIN_PANE_TESTID + '"]');
      if (!pane) return "";
      var sid = pane.getAttribute("data-session-id");
      return sid ? String(sid) : "";
    } catch (e) { zuQarFail(); }
    return "";
  }
  /* 再武装间隔：挂起条目被静默丢弃后的 REARM_MS 内，同一 (sid, resetAt) 不再被同一张横幅或对账武装。 */
  function zuQarMayArm(sid, resetAt, now) {
    var dropped = zuQarDropped[sid + "|" + resetAt];
    return !(dropped && now - dropped < ZU_QR_REARM_MS);
  }
  /* 一次性唤醒：到点即办。扫描见到已到点且过了重试间隔的在场条目（或切会话在途）时挂，结算即清句柄。 */
  function zuQarSettle() {
    if (zuQarWakeT || typeof setTimeout !== "function") return;
    zuQarWakeT = setTimeout(function () {
      zuQarWakeT = 0;
      if (stale() || !zuQarEnabled()) return;
      try { zuQarProcess(Date.now()); } catch (e) { zuQarFail(); }
    }, ZU_QR_SETTLE_MS);
    if (zuQarWakeT && typeof zuQarWakeT.unref === "function") zuQarWakeT.unref();
  }
  /* v804 额度窗口变化事件唤醒（00 分片 __zusageUpdate 每帧调用）：各源 fiveHour 窗口签名（重置时刻/
   * 占用比/状态/陈旧位）有变化且存在早发未决的挂起条目时，清零其早发档位并挂 200ms 唤醒——恢复确认从
   * 「等下一个 30 秒拍 / 2 分钟档」提前到「数据一变就查」（12-16 真机：早发档位比恢复确认早了十几秒到期，
   * 白等一个整档，用户体感「额度恢复了却没动静」）。签名不变不唤醒：确认失败链本就发 quota-refresh，
   * 数据原样回流若也唤醒会自激成请求回路。早发预算耗尽（earlyDone）或正发（sending）的条目不复活——
   * 预算是防早发红线，到点路径照常兜底。无挂起条目时不读 localStorage、不建签名（绝大多数帧的快路径）。 */
  var zuQarFrameSig = null;
  function zuQarFrameWake() {
    if (stale() || !zuQarEntries.length || !zuQarEnabled()) return;
    var sources = null, sig = "";
    try { sources = state && state.data && state.data.quota ? state.data.quota.sources : null; } catch (e) { return; }
    if (sources && typeof sources === "object") {
      var ids = Object.keys(sources).sort(), i, id, sv, win;
      for (i = 0; i < ids.length; i++) {
        id = ids[i]; sv = sources[id];
        win = sv && sv.windows && sv.windows.fiveHour;
        sig += id + ":" + (sv && sv.status ? sv.status : "") + ":" + (sv && sv.stale ? 1 : 0) + ":" +
          zuQarWinAt(win) + ":" + (win && typeof win.percent === "number" && isFinite(win.percent) ? win.percent : "") + ";";
      }
    }
    if (sig === zuQarFrameSig) return;
    zuQarFrameSig = sig;
    var now = Date.now(), wake = false, entry;
    for (i = 0; i < zuQarEntries.length; i++) {
      entry = zuQarEntries[i];
      if (entry.st !== "armed" || entry.sending || entry.earlyDone) continue;
      if (now - entry.recordedAt < ZU_QR_EARLY_MS) continue;   // 未满最短挂起时长：本就不查，不动档位
      entry.earlyNext = 0;
      wake = true;
    }
    if (wake) zuQarSettle();
  }
  /* 镜像读回（一次性）：读回阶段因会话不在场没被采纳的条目，对账武装时把尝试数与未来的重试时刻接上。 */
  function zuQarAdopt(entry) {
    for (var i = 0; i < zuQarMirror.length; i++) {
      var m = zuQarMirror[i];
      if (!m || m.sid !== entry.sid || m.resetAt !== entry.resetAt) continue;
      if (typeof m.attempts === "number" && m.attempts >= 0 && m.attempts < ZU_QR_MAX_ATTEMPTS) entry.attempts = m.attempts;
      if (typeof m.nextTryAt === "number" && isFinite(m.nextTryAt) && m.nextTryAt > entry.nextTryAt) entry.nextTryAt = m.nextTryAt;
      if (typeof m.recordedAt === "number" && isFinite(m.recordedAt)) entry.recordedAt = m.recordedAt;
      zuQarMirror.splice(i, 1);
      break;
    }
  }
  /* 跨会话识别对账（每次 zuQarProcess 开头）：读快照顶层 quota_interrupted——zusage.py 从会话库识别出的
   * 「被 5 小时上限中断、其后无活动」的主会话 [{sid, reset_at, at}]。字段不是数组（旧 zusage.py / WorkBuddy /
   * 降级）时不动任何条目，横幅路径照常。db 条目的去留只由这里决定（zuQarScan 不再因横幅不在场丢弃它们）。 */
  function zuQarSyncDb(now) {
    var list = null;
    try {
      var d = typeof state !== "undefined" && state ? state.data : null;
      list = d ? d.quota_interrupted : null;
    } catch (e) { list = null; }
    if (!Array.isArray(list)) return;
    var i, j, it, entry, hit, listed = [];
    for (i = 0; i < list.length; i++) {
      it = list[i];
      if (!it || typeof it.sid !== "string" || !zuQarValidSid(it.sid) || typeof it.reset_at !== "number" || !isFinite(it.reset_at) || !it.reset_at) continue;
      hit = null;
      for (j = 0; j < zuQarEntries.length && !hit; j++) if (zuQarEntries[j].sid === it.sid) hit = zuQarEntries[j];
      var last = zuQarLastFire[it.sid] || 0;
      if (last && now - last < ZU_QR_COOLDOWN_MS) {   // 冷却先判：库滞后（续跑消息还没落库）不等于再次中断，已终结条目照留到保留期
        if (hit) listed.push(hit);
        continue;
      }
      if (hit && hit.sending) continue;
      if (hit) {
        if (hit.st !== "armed") {   // 已终结：同一中断（重置时刻相同）不再武装——放弃满一轮间隔除外；新中断顶替
          if (hit.resetAt === it.reset_at) {
            if (hit.st !== "gaveup" || now - (hit.doneAt || 0) < ZU_QR_REROUND_MS) continue;
            zuQarRearm(hit, now);
          } else {
            zuQarEntries.splice(zuQarEntries.indexOf(hit), 1);
            hit = null;
          }
        }
        if (hit) {
          /* 宿主改口：以新值为准，已计划的尝试顺延重排。横幅在场时横幅为准——两者解析自同一句错误正文，只在库
           * 滞后的一瞬不一致；让库值覆盖会把重置时刻改回更早的一窗而提前到点 */
          if (hit.resetAt !== it.reset_at && !zuQarRefind(hit.sid, hit.resetAt)) {
            hit.resetAt = it.reset_at; hit.nextTryAt = it.reset_at + ZU_QR_FIRE_BUFFER_MS; hit.attempts = 0; hit.earlyAttempts = 0; hit.earlyDone = false; hit.earlyNext = 0;
          }
          hit.db = true;
          listed.push(hit);
          continue;
        }
      }
      if (!zuQarMayArm(it.sid, it.reset_at, now)) continue;
      var fresh = { sid: it.sid, resetAt: it.reset_at, recordedAt: now, attempts: 0, nextTryAt: it.reset_at + ZU_QR_FIRE_BUFFER_MS, st: "armed", db: true };
      zuQarAdopt(fresh);
      zuQarEntries.push(fresh);
      listed.push(fresh);
    }
    for (i = zuQarEntries.length - 1; i >= 0; i--) {   // 撤下：库里已不列为中断（用户已手动续跑）且会话不在场
      entry = zuQarEntries[i];
      if (entry.st !== "armed" || !entry.db || entry.sending || listed.indexOf(entry) >= 0) continue;
      if (entry.region && entry.region.isConnected) { entry.db = false; continue; }   // 横幅/会话区仍在场：退回纯横幅条目
      zuQarEntries.splice(i, 1);
    }
    zuQarPersist();
  }
  /* 放弃态重新武装（v627）：同一中断满 REROUND_MS 后再来一轮——尝试、早发与切换次数预算一并归零，立即到期。 */
  function zuQarRearm(entry, now) {
    entry.st = "armed"; entry.doneAt = 0; entry.attempts = 0; entry.nextTryAt = now;
    entry.navN = 0; entry.navAt = 0;
    entry.earlyAttempts = 0; entry.earlyDone = false; entry.earlyNext = 0;
  }
  /* 多窗口认领：点击前写 {sid, at, who}；另一窗口 CLAIM_MS 内认领过同一会话则本窗口让位。 */
  function zuQarClaim(sid, now) {
    try {
      var raw = localStorage.getItem(ZU_QR_LS_CLAIM);
      var c = raw ? JSON.parse(raw) : null;
      if (c && c.sid === sid && c.who !== zuQarWho && now - c.at < ZU_QR_CLAIM_MS) return false;
      localStorage.setItem(ZU_QR_LS_CLAIM, JSON.stringify({ sid: sid, at: now, who: zuQarWho }));
    } catch (e) { zuQarFail(); }
    return true;
  }
  /* 自动切会话：点侧栏会话项把中断会话换到前台，会话区挂出后走同一条发送链。返回 started（已点，等下一次
   * 对账）/ wait（用户在场或另一窗口在处理，暂不切）/ no（够不着：侧栏无此项、点击抛错、次数用尽）。 */
  function zuQarNavigate(entry, now, forEarly) {
    if (entry.navAt) {
      if (now - entry.navAt < ZU_QR_NAV_WAIT_MS) { zuQarSettle(); return "started"; }   // 在途：按唤醒间隔续拍等会话区挂出，不重复点击
      entry.navAt = 0;
    }
    var i, other;
    if (zuQarBackFrom) {   // 上一次切回点击已发出：等主窗格换离被切回的会话再切下一条（其间的前台会话不是谁的「原会话」）
      if (zuQarMainSid() !== zuQarBackFrom || now - zuQarBackAt >= ZU_QR_NAV_WAIT_MS) zuQarBackFrom = "";
      else { zuQarSettle(); return "wait"; }
    }
    if (zuQarBackT) return "wait";   // 上一条的切回还没执行：等视图归位再切（切回目标按当时的前台会话记）
    for (i = 0; i < zuQarEntries.length; i++) {   // 同一时刻只切一条：别的条目在途或正等发送键
      other = zuQarEntries[i];
      if (other !== entry && (other.sending || (other.navAt && now - other.navAt < ZU_QR_NAV_WAIT_MS))) return "wait";
    }
    var item = zuQarItem(entry.sid);
    if (!item) return "no";
    if (!forEarly && now - zuQarLastInput < ZU_QR_IDLE_MS) return "wait";   // 用户在场：不抢视图（v627）；早发豁免（v700 维护者拍板：重置后尽快续跑，发完照旧切回）
    if ((entry.navN || 0) >= ZU_QR_MAX_NAV) return "no";
    if (!zuQarClaim(entry.sid, now)) return "wait";
    entry.navN = (entry.navN || 0) + 1;
    entry.navAt = now;
    entry.navPrev = zuQarMainSid();
    try { item.click(); } catch (e) {
      FATAL.qrErr = (FATAL.qrErr || 0) + 1;
      FATAL.qrErrLast = String((e && e.stack) || e);
      entry.navAt = 0;
      return "no";
    }
    zuQarSettle();
    return "started";
  }
  /* 可达性（到点 / 早发前）：有会话区即可办；db 条目没有则尝试自动切会话——已切或暂不能切返回 false
   * （本次不动作、不计尝试），够不着按一次尝试排程后同样返回 false。 */
  function zuQarReach(entry, now, forEarly) {
    var region = zuQarRegionFor(entry);
    if (region || !entry.db) {
      /* 刚切过去（切换在途窗口内）：会话区已挂出但输入桥 / 发送键还没就绪——续挂唤醒等下一拍，不计尝试 */
      if (region && entry.navAt && now - entry.navAt < ZU_QR_NAV_WAIT_MS && !zuQarReady(region)) { zuQarSettle(); return false; }
      return true;   // 纯横幅条目查不到会话区：交给 zuQarAttempt 按「丢弃」处理
    }
    if (zuQarNavigate(entry, now, forEarly) !== "no") return false;
    if (forEarly) {
      entry.earlyAttempts = (entry.earlyAttempts || 0) + 1;
      zuQarDefer(entry, now, entry.earlyAttempts < ZU_QR_MAX_ATTEMPTS, true);
    } else {
      entry.attempts++;
      zuQarDefer(entry, now, entry.attempts < ZU_QR_MAX_ATTEMPTS, false);
    }
    return false;
  }
  /* 发完切回：因本条目才切过去的，收尾后切回原会话。delay>0（发送成功）：兜底定时器 + 接纳观察器，草稿一被
   * 宿主清空就切回；delay=0（没发成）：立即切回。 */
  function zuQarBack(entry, delay) {
    var prev = entry.navPrev;
    entry.navPrev = ""; entry.navAt = 0;
    if (!prev || prev === entry.sid) return;   // 没切过 / 原会话就是它自己
    if (delay <= 0) { zuQarBackTo(prev, entry.sid, false); return; }
    if (zuQarBackT || typeof setTimeout !== "function") return;
    zuQarBackT = setTimeout(function () { zuQarBackTo(prev, entry.sid, true); }, delay);
    if (zuQarBackT && typeof zuQarBackT.unref === "function") zuQarBackT.unref();
    zuQarBackWatch(entry, prev, entry.sid);
  }
  /* 切回接纳观察器（v627）：宿主的提交是异步的——命令被接纳后才清空输入框与草稿（渲染包 4.1.2 的 submit 收尾：
   * applied 且会话未变才 clear 并通知草稿库）；在那之前把视图切走，这条「继续」会以草稿形式留在中断会话里，
   * 下一次续跑被「草稿非空」挡住。点击前已复核草稿恰为续跑文案，所以「草稿被清空」只可能是宿主接纳（或用户
   * 亲手删掉）。观察会话区子树的 DOM 变更——回调微任务送达，不受隐藏窗口定时器节流。 */
  function zuQarBackWatch(entry, prev, sid) {
    var region = entry.region, obs = null;
    if (!zuQarBridgeOf(region) || typeof MutationObserver !== "function") return;
    function check() {
      if (!obs || zuQarBackObs !== obs) return;   // 已收尾（兜底定时器先到 / zuQarStop）
      var api = zuQarBridgeOf(region);   // 每次重新取桥：等待期间宿主换掉输入节点时不拿旧桥判空
      if (!api) return;
      var cur = "";
      try { cur = api.getText(); } catch (e) { return; }   // 读不到草稿：不当作已清空，交给兜底定时器
      if (String(cur || "").replace(/\s+/g, "")) return;   // 仍是续跑文案：宿主还没接纳
      zuQarBackTo(prev, sid, true);
    }
    try {
      obs = new MutationObserver(check);
      obs.observe(region, { attributes: true, attributeFilter: ["disabled"], childList: true, subtree: true });
      zuQarBackObs = obs;
    } catch (e) { obs = null; zuQarFail(); }
  }
  function zuQarBackStop() {
    if (zuQarBackT) { try { clearTimeout(zuQarBackT); } catch (e) { } }
    zuQarBackT = 0;
    if (zuQarBackObs) { try { zuQarBackObs.disconnect(); } catch (e) { } }
    zuQarBackObs = null;
  }
  /* 切回执行。force（发送成功）：一律切回原会话——不管期间用户有没有输入、切到哪儿（维护者决定：可以抢视图）；
   * 非 force（没发成）：只在视图仍停在目标会话时切回，没切成功或用户已自行切走时不抢。 */
  function zuQarBackTo(prev, sid, force) {
    zuQarBackStop();
    if (stale() || !zuQarEnabled()) return;   // 换代 / 已关闭：不切回（视图停在中断会话）
    var cur = zuQarMainSid();
    if (cur === prev || (!force && cur !== sid)) return;   // 已在原会话 / 没发成且用户已自行切走
    var item = zuQarItem(prev);
    if (!item) return;   // 原会话项已不在侧栏
    try { item.click(); } catch (e) { zuQarFail(); return; }
    zuQarBackFrom = cur; zuQarBackAt = Date.now();
    zuQarSettle();   // 视图归位：等切回的下一条接着办
  }
  function zuQarNoteInput() { zuQarLastInput = Date.now(); }
  function zuQarInputAttach(on) {
    if (typeof document === "undefined" || !document || typeof document.addEventListener !== "function") return;
    for (var i = 0; i < ZU_QR_INPUT_EVENTS.length; i++) {
      try {
        if (on) document.addEventListener(ZU_QR_INPUT_EVENTS[i], zuQarNoteInput, { passive: true, capture: true });
        else document.removeEventListener(ZU_QR_INPUT_EVENTS[i], zuQarNoteInput, true);
      } catch (e) { zuQarFail(); }
    }
    zuQarInputOn = on;
  }
  function zuQarPersist() {
    try {
      if (typeof localStorage !== "object" || !localStorage) return;
      var out = [], i;
      for (i = 0; i < zuQarEntries.length && out.length < 8; i++) {
        if (zuQarEntries[i].st !== "armed") continue;   // 镜像只存挂起条目；终结态靠 lastFire 与 tooltip 保留期
        out.push({ sid: zuQarEntries[i].sid, resetAt: zuQarEntries[i].resetAt, recordedAt: zuQarEntries[i].recordedAt, attempts: zuQarEntries[i].attempts, nextTryAt: zuQarEntries[i].nextTryAt });
      }
      localStorage.setItem(ZU_QR_LS_PEND, JSON.stringify(out));
    } catch (e) { }
  }
  /* 已发送标记落盘（v637）：只存仍在冷却期内的会话、最近的 ≤16 条——冷却期 30 分钟 = tooltip「已发送」的
   * 保留期，更早的条目两边都用不到。 */
  function zuQarPersistFire() {
    try {
      if (typeof localStorage !== "object" || !localStorage) return;
      var now = Date.now(), sids = Object.keys(zuQarLastFire), out = {}, n = 0, i, sid;
      sids.sort(function (a, b) { return zuQarLastFire[b] - zuQarLastFire[a]; });
      for (i = 0; i < sids.length && n < 16; i++) {
        sid = sids[i];
        if (sid === "__proto__" || now - zuQarLastFire[sid] >= ZU_QR_COOLDOWN_MS) continue;
        out[sid] = zuQarLastFire[sid];
        n++;
      }
      localStorage.setItem(ZU_QR_LS_FIRE, JSON.stringify(out));
    } catch (e) { }
  }
  /* 读回已发送标记（zuQarBoot，换代后一次性）：只认合法 sid 与有限数值、仍在冷却期内的条目；形状不对整份丢弃。
   * 超出当前时刻的（落盘后时钟回拨）按当前时刻计——冷却从现在起算，宁可少发。 */
  function zuQarRestoreFire() {
    var sid;
    for (sid in zuQarLastFire) if (Object.prototype.hasOwnProperty.call(zuQarLastFire, sid)) delete zuQarLastFire[sid];
    if (typeof localStorage !== "object" || !localStorage) return;
    var raw = null, obj = null, now = Date.now();
    try { raw = localStorage.getItem(ZU_QR_LS_FIRE); } catch (e) { return; }
    if (!raw) return;
    try { obj = JSON.parse(raw); } catch (e) { obj = null; }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) { try { localStorage.removeItem(ZU_QR_LS_FIRE); } catch (e2) { } return; }
    for (sid in obj) {
      if (!Object.prototype.hasOwnProperty.call(obj, sid) || sid === "__proto__" || !zuQarValidSid(sid)) continue;
      if (typeof obj[sid] !== "number" || !isFinite(obj[sid]) || now - obj[sid] >= ZU_QR_COOLDOWN_MS) continue;
      zuQarLastFire[sid] = Math.min(obj[sid], now);
    }
  }
  /* 额度确认是否可用：planQuota 特性门关闭时 quota-refresh 是静默无操作（主进程 quotaEnabled/渲染端
   * 特性双重门），确认链拿不到新数据只会空转到 gaveup——此时跳过确认，按宿主横幅时刻放行。 */
  function zuQarConfirmActive() {
    try { return typeof zuFeatureEnabled !== "function" || zuFeatureEnabled("planQuota") !== false; } catch (e) { return true; }
  }
  /* fiveHour 窗口的重置时刻（毫秒；秒/毫秒自适应，同 05-quota-detail-core）；不是有效数字返回 0。 */
  function zuQarWinAt(win) {
    var r = win && typeof win.resetsAt === "number" && isFinite(win.resetsAt) ? (win.resetsAt < 1e12 ? win.resetsAt * 1000 : win.resetsAt) : 0;
    return r > 0 ? r : 0;
  }
  /* ---------- v657 窗口见证 ---------- */
  function zuQarSeenHas(list, r) {
    for (var i = 0; i < list.length; i++) if (list[i].r === r) return true;
    return false;
  }
  /* 见证表并入（读回与落盘前共用）：raw 是 localStorage 里的 JSON，逐项校验，只并入内存里没有的窗口；
   * 异形项、过期项一律丢弃。多窗口共用同一份 localStorage，整表覆盖会抹掉别的窗口刚记下的窗口，所以写前先并回。
   * 读-并-写不是原子操作：别窗的写恰好落在本窗的读与写之间时仍会被覆盖，那份见证要到别窗下次落盘才回来，
   * 期间别窗若重注入则早发退化到点兜底（方向安全，不加锁）。 */
  function zuQarSeenUnion(raw, now) {
    var obj = null, k, i, it, list, n = 0;
    try { obj = raw ? JSON.parse(raw) : null; } catch (e) { obj = null; }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return;
    for (k in obj) {
      if (!Object.prototype.hasOwnProperty.call(obj, k) || k.indexOf("src:") !== 0 || !Array.isArray(obj[k]) || ++n > 32) continue;
      for (i = 0; i < obj[k].length && i < 8; i++) {
        it = obj[k][i];
        if (!it || typeof it.r !== "number" || !isFinite(it.r) || it.r <= 0 || typeof it.at !== "number" || !isFinite(it.at) || now - it.at > ZU_QR_SEEN_MS) continue;
        list = zuQarSeen[k] || (zuQarSeen[k] = []);
        if (!zuQarSeenHas(list, it.r)) list.push({ r: it.r, at: it.at });
      }
      list = zuQarSeen[k];
      if (!list) continue;
      list.sort(function (a, b) { return a.at - b.at; });
      if (list.length > 4) list.splice(0, list.length - 4);   // 每个源只留最近 4 个不同窗口
    }
  }
  function zuQarSeenSave(now) {
    try {
      if (typeof localStorage !== "object" || !localStorage) return;
      zuQarSeenUnion(localStorage.getItem(ZU_QR_LS_SEEN), now);
      localStorage.setItem(ZU_QR_LS_SEEN, JSON.stringify(zuQarSeen));
    } catch (e) { }
  }
  /* 每拍记下各额度源当前的 fiveHour 窗口（同一窗口只记一次；不看源新鲜度——这是「这个源有过这个窗口」的
   * 身份证据，不是恢复证据，恢复与否仍由 zuQarQuotaRecovered 按 fresh 且 ok 判）。开关开着就持续记、不等
   * 中断会话武装：自动核销可能在会话撞限额后十几秒内用掉重置卡，等条目武装再记就赶不上旧窗口。
   * 陈旧读数里的同带窗口同样入表：它日后若转 fresh 且未恢复，会作为 AND 里的一票压住早发（方向保守，不另过滤）。
   * 见证表有增删才落盘。 */
  function zuQarSee(now) {
    var sources = null, id, k, i, list, changed = false;
    try { sources = state && state.data && state.data.quota ? state.data.quota.sources : null; } catch (e) { return; }
    if (!sources || typeof sources !== "object") return;
    for (id in sources) {
      if (!Object.prototype.hasOwnProperty.call(sources, id)) continue;
      var rAt = zuQarWinAt(sources[id] && sources[id].windows ? sources[id].windows.fiveHour : null);
      if (!rAt) continue;
      list = zuQarSeen["src:" + id] || (zuQarSeen["src:" + id] = []);
      if (!zuQarSeenHas(list, rAt)) { list.push({ r: rAt, at: now }); changed = true; }
    }
    for (k in zuQarSeen) {
      if (!Object.prototype.hasOwnProperty.call(zuQarSeen, k)) continue;
      list = zuQarSeen[k];
      for (i = list.length - 1; i >= 0; i--) if (now - list[i].at > ZU_QR_SEEN_MS) { list.splice(i, 1); changed = true; }
      if (!list.length) { delete zuQarSeen[k]; changed = true; }
    }
    if (changed) zuQarSeenSave(now);
  }
  /* 源绑定查询（v657）：见证过与该重置时刻同窗（±匹配带）的窗口的源 → { "src:<源id>": 1 }，没有返回 null。 */
  function zuQarBoundFor(resetAt) {
    var out = null, k, i, list;
    for (k in zuQarSeen) {
      if (!Object.prototype.hasOwnProperty.call(zuQarSeen, k)) continue;
      list = zuQarSeen[k];
      for (i = 0; i < list.length; i++) {
        if (Math.abs(list[i].r - resetAt) > ZU_QR_WIN_MATCH_MS) continue;
        (out || (out = {}))[k] = 1;
        break;
      }
    }
    return out;
  }
  /* 恢复确认：true=可发送。扫描 fiveHour 窗口与记录重置时刻匹配的源；forEarly=false（到点路径）
   * 无任何匹配（未配置/不支持/数据缺席/全 stale）→ true（宿主横幅时刻为权威，放行）；
   * forEarly=true（提前路径）要求「明确显示已恢复」：matched>0 且全部恢复——无匹配不构成提前依据，
   * 否则 stale 数据会变成假阳性早发。v657：早发路径另认见证过同窗窗口的源（bound，zuQarBoundFor）——窗口
   * 已不在匹配带内（重置卡核销后被撤或换成新窗）时，已用 ≤90% 同样算恢复；到点路径与没见证过的源照旧不计。
   * 带外分支只看窗口形状、不核对被限原因：会话若被别种限额打断而其重置时刻恰与某源见证过的窗口同带，
   * 可能提前发一条注定失败的「继续」（到点路径照常兜底）。
   * v811 唯一源归属：带外且没见证过的源，若它是清单里唯一带 fiveHour 窗的源（winTotal 不看新鲜度/状态），
   * 唯一性即归属——它必是本次中断的套餐；fresh、ok、已用 ≤90% 时投一票恢复。多源清单维持 v657
   * fail-closed（没见证过仍不计）；忙源（>90%）不投也不挡；到点路径照旧不认带外源。 */
  function zuQarQuotaRecovered(resetAt, forEarly, bound) {
    try {
      /* 数据整体缺席（quota_enabled 关 / 无任何源）：到点路径按宿主时刻放行；早发路径 fail-closed——
       * 「零证据」不构成「明确显示已恢复」（第 4 轮审查 MAJOR-1 实证复现）。 */
      if (typeof state !== "object" || !state || !state.data) return forEarly ? false : true;
      var quota = state.data.quota;
      if (!quota || typeof quota !== "object" || !quota.sources || typeof quota.sources !== "object") return forEarly ? false : true;
      var winTotal = 0, id;
      for (id in quota.sources) {
        if (!Object.prototype.hasOwnProperty.call(quota.sources, id)) continue;
        var sv0 = quota.sources[id];
        if (sv0 && sv0.windows && sv0.windows.fiveHour) winTotal++;
      }
      var matched = 0, recovered = 0, sid, spare;
      for (sid in quota.sources) {
        if (!Object.prototype.hasOwnProperty.call(quota.sources, sid)) continue;
        var sv = quota.sources[sid];
        /* stale/非 ok 源的窗口是「最近一次成功」的陈旧值：既不确认也不否决（与门关分支同一信任方向），
         * 全部 stale 时自然落入「无匹配 → 按宿主横幅时间放行」，不会被并行端点的 401 拖成 gaveup */
        if (sv && sv.status && sv.status !== "ok") continue;
        if (sv && sv.stale) continue;
        var win = sv && sv.windows && sv.windows.fiveHour;
        if (!win) continue;
        var rAt = zuQarWinAt(win);
        spare = typeof win.percent === "number" && isFinite(win.percent) && win.percent <= 90;
        if (Math.abs(rAt - resetAt) > ZU_QR_WIN_MATCH_MS) {
          if (forEarly && bound && bound["src:" + sid]) {   // v657：早发认见证过的源，窗口被撤/前移时 ≤90% 算恢复；忙窗照旧挡早发（到点路径不认带外源）
            matched++;
            if (spare) recovered++;
            continue;
          }
          if (forEarly && spare && winTotal === 1) { matched++; recovered++; }   // v811：唯一源即归属
          continue;
        }
        matched++;
        if (rAt > resetAt + ZU_QR_WIN_AHEAD_MS) recovered++;   // 窗口重置时刻前移超过该值也算恢复
        else if (spare) recovered++;
      }
      return forEarly ? (matched > 0 && recovered === matched) : (!matched || recovered === matched);   // AND：别家账号先恢复不代表本会话套餐已恢复
    } catch (e) { return true; }
  }
  /* 单条目的一次尝试。返回后条目要么已终结（移除/标记），要么带新 nextTryAt 等待重试，要么处于
   * sending（文案已写入、等宿主启用发送键，由 zuQarSend 异步收尾）。 */
  function zuQarAttempt(entry, now, forEarly) {
    if (forEarly) {
      entry.earlyAttempts = (entry.earlyAttempts || 0) + 1;   // 早发预算独立（进程内），不烧到点预算
    } else {
      entry.attempts++;
    }
    var canRetry = (forEarly ? entry.earlyAttempts : entry.attempts) < ZU_QR_MAX_ATTEMPTS;
    var region = zuQarRegionFor(entry);   // 在场旧引用 → 按横幅重查 → db 条目按窗格找（v627）
    if (!region) { zuQarFinish(entry, ""); return; }
    entry.region = region;
    if (entry.sid && zuQarSidOf(region) !== entry.sid) { zuQarFinish(entry, ""); return; }   // 会话已切换：不跨会话发送
    var api = zuQarBridgeOf(region);   // 实例桥未就绪（节点 / E2E API / ready 标记任一缺失）
    if (!api) { zuQarDefer(entry, now, canRetry, forEarly); return; }
    var stop = null;
    try { stop = region.querySelector(ZU_QR_STOP_SEL); } catch (e) { }
    if (stop && stop.isConnected && zuQarShown(stop)) { zuQarFinish(entry, ""); return; }   // 正在生成（可见）：用户已手动续跑，不打断不排队
    var send = null;
    try { send = region.querySelector(ZU_QR_SEND_SEL); } catch (e) { }
    if (!send) { zuQarDefer(entry, now, canRetry, forEarly); return; }   // 发送键节点缺席（生成中由 v4-stop 顶替、远端不可发送等）
    /* 发送键 disabled 不在写前判定（v627）：宿主 v4 的发送键 disabled = !canSend，而 canSend 的必要条件是
     * 草稿非空——下一条门控又要求草稿为空，此刻发送键必然 disabled。写前判定让每次尝试都走「+2min 重试」
     * 直到放弃（2026-12-05 真机事故：三次尝试全被它挡住）。可用性改在写入文案之后判定，见 zuQarSend。 */
    var draft = "";
    try { draft = String(api.getText() || ""); } catch (e) { zuQarDefer(entry, now, canRetry, forEarly); return; }
    if (draft.replace(/\s+/g, "")) { zuQarFinish(entry, ""); return; }   // 草稿非空：绝不覆盖
    if (zuQarConfirmActive() && !zuQarQuotaRecovered(entry.resetAt, forEarly, zuQarBoundFor(entry.resetAt))) {
      try { if (typeof pluginRequest === "function") pluginRequest("quota-refresh"); } catch (e) { zuQarFail(); }
      zuQarDefer(entry, now, canRetry, forEarly);
      return;
    }
    zuQarSend(entry, region, api, canRetry, forEarly);
  }
  /* 两阶段发送（v627）：写文案 → 等宿主把发送键翻为可用 → 点击前复核 → click。
   * 宿主把文案写进 Lexical 后要经 React 提交才移除发送键的 disabled 属性（真机核实：React 以属性增删
   * 反映 disabled），所以写入后先立即查一次，仍未可用就挂 MutationObserver 等 region 子树里的 disabled
   * 属性变更与子节点变更——回调微任务送达，不受隐藏窗口定时器节流影响（本功能恰要在无人值守时触发）；
   * deadline 定时器只做超时收尾（隐藏窗口里它可被节流到约 1 分钟后才触发，失败路径上文案最长滞留约
   * 1 分钟）。结算后断观察器、清定时器；除「已点击」外一律把文案清回空（仅当草稿仍是本次写入，用户
   * 已改动则原样保留），不留残迹、不误发。 */
  function zuQarSameDraft(cur, text) {
    return String(cur || "").replace(/\s+/g, "") === text.replace(/\s+/g, "");
  }
  function zuQarSend(entry, region, api, canRetry, forEarly) {
    var text = L("继续刚才因套餐额度用尽而中断的任务。", "Continue the task that was interrupted by the plan usage limit.");
    var fin = false, obs = null, timer = 0, justWrote = false;
    function end(st) {   // st：fired=已点击；retry=计一次尝试重试/放弃；""=丢弃
      if (fin) return;
      fin = true;
      if (obs) { try { obs.disconnect(); } catch (e) { } }
      if (timer) { try { clearTimeout(timer); } catch (e) { } }
      obs = null; timer = 0;
      entry.sending = false; entry.abort = null;
      if (st === "fired") { zuQarLastFire[entry.sid] = Date.now(); zuQarPersistFire(); zuQarFinish(entry, "fired"); return; }
      var b = zuQarBridgeOf(region) || api;   // 清理走现场桥：等待期间宿主换掉输入节点时清的是在场节点；会话区已断连时退回原桥（清自己写入的文案）
      var cur = "";
      try { cur = b.getText(); } catch (e) { zuQarFail(); }
      /* justWrote：宿主的 Lexical 写入延迟生效（真机实测 setText 返回时 getText 仍是旧值），紧跟写入的同步收尾
       * 里读到的空草稿是「写入尚未生效」而非「用户已清空」——写前门控已证草稿为空，按本次写入放行清空 */
      if (zuQarSameDraft(cur, text) || (justWrote && !String(cur || "").replace(/\s+/g, ""))) { try { b.setText(""); } catch (e) { zuQarFail(); } }
      if (st === "retry") zuQarDefer(entry, Date.now(), canRetry, forEarly); else zuQarFinish(entry, "");
    }
    function check() {
      if (fin) return;
      var send = null;
      try { send = region.isConnected ? region.querySelector(ZU_QR_SEND_SEL) : null; } catch (e) { zuQarFail(); }
      if (stale() || !zuQarEnabled()) { end(""); return; }   // 换代/已关闭：本代不发（新代是否续上由其读回镜像自行决定）
      if (!send) { end(""); return; }   // 发送键被 v4-stop 顶替（用户已手动发送）或会话区已销毁
      if (send.disabled) return;        // 宿主尚未启用：继续等
      var b = zuQarBridgeOf(region);
      if (!b) { end(""); return; }   // 输入桥随节点更换离场：无法复核，按丢弃
      var cur = "";
      try { cur = b.getText(); } catch (e) { end(""); return; }
      if (!region.isConnected || (entry.sid && zuQarSidOf(region) !== entry.sid) || !zuQarSameDraft(cur, text)) { end(""); return; }   // 点击前复核
      try { send.click(); end("fired"); } catch (e) {
        FATAL.qrErr = (FATAL.qrErr || 0) + 1;
        FATAL.qrErrLast = String((e && e.stack) || e);
        end("retry");
      }
    }
    entry.sending = true;
    entry.abort = function () { end(""); };
    justWrote = true;
    try { api.setText(text); } catch (e) {
      justWrote = false;
      FATAL.qrErr = (FATAL.qrErr || 0) + 1;
      FATAL.qrErrLast = String((e && e.stack) || e);
      entry.sending = false; entry.abort = null;
      zuQarDefer(entry, Date.now(), canRetry, forEarly);
      return;
    }
    check();   // 宿主已同步翻为可用时立即发送（真机上 React 异步提交，这一查通常仍见 disabled）
    justWrote = false;
    if (fin) return;
    try {
      obs = new MutationObserver(check);
      obs.observe(region, { attributes: true, attributeFilter: ["disabled"], childList: true, subtree: true });
    } catch (e) { obs = null; zuQarFail(); }
    timer = setTimeout(function () { timer = 0; end("retry"); }, ZU_QR_SEND_WAIT_MS);
    if (timer && typeof timer.unref === "function") timer.unref();
  }
  /* 重试排程：attempts 未到顶则 +2min，否则标记放弃（保留供 tooltip 显示，到 KEEP_MS 由对账清）。 */
  function zuQarDefer(entry, now, canRetry, forEarly) {
    if (entry.navPrev) zuQarBack(entry, 0);   // 因本条目切过去的会话，没发成：立即切回（v627）
    if (!canRetry) {
      if (forEarly) entry.earlyDone = true;   // 早发预算耗尽：只停早发，到点路径照常武装
      else { entry.st = "gaveup"; entry.doneAt = now; }   // doneAt 在此落定：zuQarSend 的异步收尾不再经 zuQarProcess 补写，tooltip 保留期照常
      zuQarPersist();
      return;
    }
    if (forEarly) {
      entry.earlyNext = now + ZU_QR_RETRY_MS;   // 早发节奏在进程内（earlyNext/earlyAttempts 不落镜像，热重载后重新起算）
      return;
    }
    entry.nextTryAt = now + ZU_QR_RETRY_MS;
    zuQarPersist();   // attempts/nextTry 随排程落盘：到点 3 次预算跨热重载/重注入成立
  }
  /* 条目终结：从挂起列表移除（镜像同步）；st="fired" 已记 lastFire，"" 即静默丢弃。
   * 静默丢弃按 (sid, resetAt) 记时刻（REARM_MS 内不再武装）；因本条目切过会话的在此切回。 */
  function zuQarFinish(entry, st) {
    var i = zuQarEntries.indexOf(entry);
    if (i >= 0) zuQarEntries.splice(i, 1);
    if (st === "fired") {
      entry.st = "fired";
      zuQarBack(entry, ZU_QR_RESTORE_MS);
    } else if (entry.st === "armed") {
      zuQarDropped[entry.sid + "|" + entry.resetAt] = Date.now();
      zuQarBack(entry, 0);
    }
    zuQarPersist();
  }
  /* 到期处理：先做跨会话识别对账，再只碰 due 条目；已终结条目按保留期清理。 */
  function zuQarProcess(now) {
    var i, entry, dk;
    try { zuQarSyncDb(now); } catch (e) { zuQarFail(); }
    try { if (zuQarEnabled()) zuQarSee(now); } catch (e) { zuQarFail(); }   // 记窗口见证：每拍都记，不依赖中断会话是否已武装（v657）
    for (dk in zuQarDropped) if (now - zuQarDropped[dk] > 3600000) delete zuQarDropped[dk];
    for (i = zuQarEntries.length - 1; i >= 0; i--) {
      entry = zuQarEntries[i];
      if (entry.st !== "armed") {
        if (now - (entry.doneAt || 0) > ZU_QR_KEEP_MS) zuQarEntries.splice(i, 1);
        continue;
      }
      if (entry.sending) continue;   // 文案已写入、正等宿主启用发送键（zuQarSend）：对账拍不重复尝试
      var due = now >= entry.resetAt + ZU_QR_FIRE_BUFFER_MS;
      if (due) {
        if (now < entry.nextTryAt) continue;   // 到点重试节奏（+2min/次，attempts 预算）
        if (!zuQarReach(entry, now, false)) continue;   // 不在前台：等空闲切会话 / 够不着已排程（v627）
        zuQarAttempt(entry, now, false);
      } else if (!entry.earlyDone && now >= (entry.earlyNext || 0) && now - entry.recordedAt >= ZU_QR_EARLY_MS) {
        /* 提前恢复检测（重置卡/提前解锁，v607 引入、v609 修正）：依托额度链既有低频轮询（源 TTL
         * 5 分钟 + 主进程泵兜底），恢复后约 ≤6 分钟内数据转 fresh；「有匹配 fresh 源且全部恢复」
         * 才早发。数据整体缺席/无匹配/全 stale 都不早发（fail-closed，与到点路径「无匹配按宿主
         * 时刻放行」有意不同——v600 的 quota-poke 实不触达适配器源，已撤）。早发预算独立（3 次，
         * 进程内）：耗尽只停早发，到点路径预算重新计。 */
        if (zuQarConfirmActive() && zuQarQuotaRecovered(entry.resetAt, true, zuQarBoundFor(entry.resetAt))) {
          if (zuQarReach(entry, now, true)) zuQarAttempt(entry, now, true);   // 不在前台的中断会话同样先切过去（v627）
        }
      }
      if (entry.st === "gaveup") entry.doneAt = now;
    }
  }
  /* 扫描：横幅在场且能解析出 region+sid+resetAt 的会话记为挂起（去重/改口覆盖/冷却拦截），
   * 同时清理由（region 断连且重查不到的条目）。 */
  function zuQarScan() {
    if (!zuQarEnabled()) return;   // 关闭态自守卫：观察器缺席时本函数也不会被调度，直调亦零足迹
    var now = Date.now(), seen = [], i, j, entry;
    var banners = null;
    try { banners = document.querySelectorAll(ZU_QR_BANNER_SEL); } catch (e) { }
    var list = banners ? banners : [];
    if (banners) zuQarBannerCount = list.length;
    for (i = 0; i < list.length; i++) {
      var region = zuQarRegionOf(list[i]);
      if (!region) continue;
      var sid = zuQarSidOf(region);
      if (!sid) continue;   // fail-closed：无法核对会话身份不武装
      var resetAt = zuQarParseReset(list[i].textContent);
      if (!resetAt) resetAt = zuQarQuotaWinResetAt();   // v700：4.2 横幅无重置时刻，按额度源窗口兜底
      if (!resetAt) continue;
      seen.push(sid);
      var hit = null;
      for (j = 0; j < zuQarEntries.length && !hit; j++) if (zuQarEntries[j].sid === sid && zuQarEntries[j].st === "armed") hit = zuQarEntries[j];
      if (hit) {   // 同会话改口：宿主更新重置时刻则以新值覆盖，已计划的尝试顺延重排
        if (hit.resetAt !== resetAt) { hit.resetAt = resetAt; hit.nextTryAt = resetAt + ZU_QR_FIRE_BUFFER_MS; hit.attempts = 0; hit.earlyAttempts = 0; hit.earlyDone = false; hit.earlyNext = 0; zuQarPersist(); }   // 改口即新窗：早发预算一并归零
        hit.region = region;
        continue;
      }
      var last = zuQarLastFire[sid] || 0;
      if (last && now - last < ZU_QR_COOLDOWN_MS) continue;   // 冷却：只记录不武装（见 zuQarLastFire 驱动的 tooltip 已发送行）
      if (!zuQarMayArm(sid, resetAt, now)) continue;   // 静默丢弃后的再武装间隔（v627）
      var dup = null;
      for (j = 0; j < zuQarEntries.length && !dup; j++) if (zuQarEntries[j].sid === sid && zuQarEntries[j].st !== "armed") dup = zuQarEntries[j];
      if (dup) {
        if (dup.resetAt === resetAt) {
          if (dup.st !== "gaveup" || now - (dup.doneAt || 0) < ZU_QR_REROUND_MS) continue;   // 同一中断已终结：同一张横幅不再把它换回挂起（v627）
          zuQarRearm(dup, now);   // 放弃满一轮间隔：同一中断再来一轮
          dup.region = region;
          zuQarPersist();
          continue;
        }
        zuQarEntries.splice(zuQarEntries.indexOf(dup), 1);   // 新中断（重置时刻变了）顶替终结态条目
      }
      var fresh = { sid: sid, resetAt: resetAt, recordedAt: now, attempts: 0, nextTryAt: resetAt + ZU_QR_FIRE_BUFFER_MS, st: "armed", region: region };
      zuQarAdopt(fresh);   // 重载时横幅不在场而留下的镜像预算，横幅重新出现时接上（与 db 武装同款，§6）
      zuQarEntries.push(fresh);
      zuQarPersist();
    }
    var wake = false;
    for (i = zuQarEntries.length - 1; i >= 0; i--) {
      entry = zuQarEntries[i];
      if (entry.st !== "armed") {
        if (now - (entry.doneAt || 0) > ZU_QR_KEEP_MS) zuQarEntries.splice(i, 1);
        continue;
      }
      if (seen.indexOf(entry.sid) < 0 && !entry.db) {   // db 条目的去留只由对账决定（v627）
        if (entry.region && entry.region.isConnected) continue;   // 横幅被用户关掉但会话区还在：挂起保留（关闭提醒不等于放弃任务）
        if (now - entry.resetAt < ZU_QR_STALE_PEND_MS && zuQarRefind(entry.sid, entry.resetAt)) continue;   // 宿主重渲染瞬间：按 sid 重查一次
        zuQarEntries.splice(i, 1);
        zuQarPersist();
        continue;
      }
      if (entry.sending) continue;
      if (!entry.region || !entry.region.isConnected) {
        var live = entry.db ? zuQarPaneOf(entry.sid) : null;   // 用户自己点开了中断会话（横幅被点掉也认）
        if (live) entry.region = live;
      }
      /* 到点即办（v627）：已到点且过了重试间隔的在场条目，或切会话在途——挂唤醒，不等 30 秒拍 */
      if (now >= entry.resetAt + ZU_QR_FIRE_BUFFER_MS && now >= entry.nextTryAt &&
          ((entry.region && entry.region.isConnected) || (entry.navAt && now - entry.navAt < ZU_QR_NAV_WAIT_MS))) wake = true;
    }
    if (wake) zuQarSettle();
  }
  /* 额度 chip tooltip 状态行（01 分片 quotaTipHTML 第二参调用）：纯文本，无 HTML。 */
  function zuQarTipStatus(el) {
    try {
      if (!el || typeof el.getBoundingClientRect !== "function") return "";
      var now = Date.now(), i, entry, hh;
      for (i = 0; i < zuQarEntries.length; i++) {
        entry = zuQarEntries[i];
        if (entry.region && entry.region.contains(el)) {
          if (entry.st === "armed") {
            var d = new Date(entry.resetAt + ZU_QR_FIRE_BUFFER_MS);
            hh = ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
            return L("将于 ", "Resumes at ") + hh + L(" 自动发送「继续」。", " — sends a continue message automatically.");
          }
          if (entry.st === "gaveup") {
            if (now - (entry.doneAt || 0) >= ZU_QR_REROUND_MS) return L("未确认额度恢复，已停止自动续跑。", "Quota recovery unconfirmed; auto-resume stopped.");   // 过了下一轮时刻仍是放弃态：不会再有下一轮
            var gd = new Date((entry.doneAt || now) + ZU_QR_REROUND_MS);
            hh = ("0" + gd.getHours()).slice(-2) + ":" + ("0" + gd.getMinutes()).slice(-2);
            return L("未确认额度恢复，", "Quota recovery unconfirmed; retries at ") + hh + L(" 再试。", ".");
          }
        }
      }
      /* 其它会话待续跑（v627）：chip 所属会话没有条目，而有不在场的 db 挂起条目——只报数量与最早到点时刻，
       * 纯常量拼接（不带会话标题等上游文本） */
      var others = 0, first = 0;
      for (i = 0; i < zuQarEntries.length; i++) {
        entry = zuQarEntries[i];
        if (entry.st !== "armed" || !entry.db || (entry.region && entry.region.isConnected)) continue;
        others++;
        if (!first || entry.resetAt < first) first = entry.resetAt;
      }
      if (others) {
        var od = new Date(first + ZU_QR_FIRE_BUFFER_MS);
        var ohh = ("0" + od.getHours()).slice(-2) + ":" + ("0" + od.getMinutes()).slice(-2);
        if (others === 1) return L("另有 1 个中断会话将于 ", "1 interrupted session auto-resumes at ") + ohh + L(" 自动续跑。", ".");
        return L("另有 ", "") + others + L(" 个中断会话待自动续跑，最早 ", " interrupted sessions pending auto-resume, earliest at ") + ohh + L("。", ".");
      }
      var firedAt = 0, r = el.closest ? el.closest("[data-session-id]") : null;
      var cur = r ? r.getAttribute("data-session-id") : "";
      if (cur && zuQarLastFire[cur] && now - zuQarLastFire[cur] < ZU_QR_KEEP_MS) firedAt = zuQarLastFire[cur];
      if (firedAt) {
        var fd = new Date(firedAt);
        hh = ("0" + fd.getHours()).slice(-2) + ":" + ("0" + fd.getMinutes()).slice(-2);
        return L("已自动发送继续 ", "Auto-sent a continue message at ") + hh + "。";
      }
    } catch (e) { zuQarFail(); }
    return "";
  }
  function zuQarStop() {
    if (zuQarTimer) { try { clearTimeout(zuQarTimer); } catch (e) { } }
    if (zuQarDeb) { try { clearTimeout(zuQarDeb); } catch (e) { } }
    if (zuQarWakeT) { try { clearTimeout(zuQarWakeT); } catch (e) { } }
    zuQarBackStop();   // 切回兜底定时器与接纳观察器
    zuQarBackFrom = "";
    zuQarTimer = 0; zuQarDeb = 0; zuQarWakeT = 0;
    if (zuQarObs) { try { zuQarObs.disconnect(); } catch (e) { } }
    zuQarObs = null;
    if (zuQarInputOn) zuQarInputAttach(false);   // 关闭 / 换代：摘输入监听
    for (var i = zuQarEntries.length - 1; i >= 0; i--) {   // 在途的发送等待立即中止：清回空文案、断观察器、清 deadline
      zuQarEntries[i].navPrev = "";   // 停火时不切回（视图停在中断会话）
      if (zuQarEntries[i].sending && typeof zuQarEntries[i].abort === "function") { try { zuQarEntries[i].abort(); } catch (e) { zuQarFail(); } }
    }
    zuQarEntries = [];
  }
  /* 观察器记录预过滤：只在完全空闲（无挂起条目、上次扫描没见到横幅）时丢弃可以证明无关的记录——此时
     zuQarScan 本就什么都不做，跳过不改结果；流式输出的文字/行节点增删不再每批排去抖、全页扫横幅。
     横幅在场或有挂起条目时任何记录都相关（条目清理、用户点开中断会话、宿主重渲染瞬间的重查全靠扫描，
     且本功能没有周期重扫兜底）。相关＝增删的节点是或含横幅（整棵包装树/窗格替换也算）、或记录目标在横幅
     内（宿主改口换文字节点）；形状不全或空的记录按相关处理（沿原路径对账）。 */
  function zuQarNodeHasBanner(n) {
    if (!n || n.nodeType !== 1) return false;
    return n.matches(ZU_QR_BANNER_SEL) || !!n.querySelector(ZU_QR_BANNER_SEL);
  }
  function zuQarBatchRelevant(records) {
    var i, r, k, nodes;
    if (zuQarEntries.length || zuQarBannerCount || !records.length) return true;
    try {
      for (i = 0; i < records.length; i++) {
        r = records[i];
        if (r.target && r.target.closest && r.target.closest(ZU_QR_BANNER_SEL)) return true;
        nodes = r.addedNodes;
        if (!nodes || !r.removedNodes) return true;
        for (k = 0; k < nodes.length; k++) if (zuQarNodeHasBanner(nodes[k])) return true;
        nodes = r.removedNodes;
        for (k = 0; k < nodes.length; k++) if (zuQarNodeHasBanner(nodes[k])) return true;
      }
    } catch (e) { return true; }
    return false;
  }
  function zuQarScanDebounced(records) {
    if (records && !zuQarBatchRelevant(records)) return;
    if (zuQarDeb || typeof setTimeout !== "function") return;
    zuQarDeb = setTimeout(function () {
      zuQarDeb = 0;
      if (stale() || !zuQarEnabled()) return;
      try { zuQarScan(); } catch (e) { zuQarFail(); }
    }, ZU_QR_DEBOUNCE_MS);
    if (zuQarDeb && typeof zuQarDeb.unref === "function") zuQarDeb.unref();
  }
  function zuQarTick() {
    zuQarTimer = 0;
    if (stale() || !zuQarEnabled()) { zuQarStop(); return; }
    try { zuQarProcess(Date.now()); } catch (e) { zuQarFail(); }
    zuQarArm();
  }
  function zuQarArm() {
    if (zuQarTimer || typeof setTimeout !== "function") return;
    zuQarTimer = setTimeout(zuQarTick, ZU_QR_POLL_MS);
    if (zuQarTimer && typeof zuQarTimer.unref === "function") zuQarTimer.unref();
  }
  /* 启动（spawnInstance 末尾调用，幂等）：关→零足迹直接退；开→挂观察器、读回镜像、首扫、武装。 */
  function zuQarBoot() {
    if (typeof mobileMode !== "undefined" && mobileMode) return;
    if (!zuQarEnabled()) return;
    if (zuQarObs) { try { zuQarScan(); } catch (e) { zuQarFail(); } return; }
    if (typeof MutationObserver !== "function") return;
    zuQarLastInput = Date.now();   // 启动 / 重注入时刻视作刚有输入：先等满 IDLE_MS 才允许自动切会话（v627）
    if (!zuQarInputOn) zuQarInputAttach(true);
    try {
      zuQarObs = new MutationObserver(zuQarScanDebounced);
      zuQarObs.observe(document.body, { childList: true, subtree: true });
    } catch (e) { zuQarObs = null; zuQarFail(); return; }
    try { zuQarRestoreFire(); } catch (e) { zuQarFail(); }   // 先于首扫与对账：冷却判定读的是它（v637）
    try { zuQarSeenUnion(localStorage.getItem(ZU_QR_LS_SEEN), Date.now()); } catch (e) { zuQarFail(); }   // 读回窗口见证（v657）
    try { zuQarRestore(); } catch (e) { zuQarFail(); }
    try { zuQarScan(); } catch (e) { zuQarFail(); }
    zuQarArm();
  }
  /* 热重载/重注入后读回持久化条目：只采纳当前文档能看到对应限额横幅且 sid+重置时刻匹配的条目
   * （fail-closed：横幅已消失或会话不在场一律不恢复）；resetAt 已过期超过 STALE_PEND 丢弃。 */
  function zuQarRestore() {
    if (typeof localStorage !== "object" || !localStorage) return;
    var raw = null;
    try { raw = localStorage.getItem(ZU_QR_LS_PEND); } catch (e) { return; }
    if (!raw) return;
    var arr = null;
    try { arr = JSON.parse(raw); } catch (e) { try { localStorage.removeItem(ZU_QR_LS_PEND); } catch (e2) { } return; }
    if (!Array.isArray(arr)) return;
    zuQarMirror = arr.slice();   // v627：没被这里采纳的条目留给对账武装 db 条目时读回预算
    var now = Date.now(), i;
    for (i = 0; i < arr.length && zuQarEntries.length < 8; i++) {
      var it = arr[i];
      if (!it || typeof it.sid !== "string" || !it.sid || typeof it.resetAt !== "number" || !isFinite(it.resetAt)) continue;
      if (it.resetAt + ZU_QR_STALE_PEND_MS < now) continue;
      var region = zuQarRefind(it.sid, it.resetAt);
      if (!region) continue;
      zuQarEntries.push({
        sid: it.sid, resetAt: it.resetAt, recordedAt: typeof it.recordedAt === "number" ? it.recordedAt : now,
        attempts: typeof it.attempts === "number" && it.attempts >= 0 && it.attempts < ZU_QR_MAX_ATTEMPTS ? it.attempts : 0,
        nextTryAt: typeof it.nextTryAt === "number" && isFinite(it.nextTryAt) ? it.nextTryAt : it.resetAt + ZU_QR_FIRE_BUFFER_MS,
        st: "armed", region: region
      });
    }
    zuQarMirror = zuQarMirror.filter(function (m) {   // 已采纳的移出待读回清单
      if (!m) return false;
      for (var k = 0; k < zuQarEntries.length; k++) if (zuQarEntries[k].sid === m.sid && zuQarEntries[k].resetAt === m.resetAt) return false;
      return true;
    });
    zuQarPersist();
  }
