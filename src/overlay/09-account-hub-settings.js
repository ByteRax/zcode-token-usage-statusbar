/* src/overlay/09-account-hub-settings.js —— ⚙ 设置面板「数据与统计 → 账号管家」分区（实例级闭包）。
 *
 * 账号管理主入口（只做设置类操作）：启用开关、账号列表（切换/删除/重命名/补 apiKey）、添加账号、
 * 刷全部额度、回滚、额度自动刷新间隔。账号详情与「查询凭据」页在顶栏胶囊面板内展开
 * （05-account-hub-capsule 分片）；账号卡版式/徽标/额度条经 window.__zuAhHelpers 复用同一实现。
 * 视觉：对齐「资源与性能中心」分区的行式语言（cap 分组标题 + 行列表底分隔线 + 左标题右控件 +
 * 透明底 hover 按钮 + 状态色），颜色/字号全部走设计 token 消费形式（基线棘轮，详见 00-ui-a）。
 * 主进程动作白名单见 inject-main.cjs 的 account-hub 段；状态帧经 window.__zuAhStore 推送。
 * 拼接顺序：本文件按字典序排在 09-instance-settings-and-notes.js 之前，全部 function 声明
 * （闭包内提升，buildPanel/委托/activateSettingsSec 均可安全引用），顶层无副作用初始化。
 * 平台：纯 DOM 与请求转发；远控页面（mobileMode）在 06 分片隐藏导航入口，此处返回空串不留死 DOM。 */
function zuAccountHubSectionHtml(open) {
  if (typeof mobileMode !== "undefined" && mobileMode) return "";
  var secStyle = [
    /* 分区专属布局；账号卡/徽标/额度条/按钮/状态色/展开区样式由 05-account-hub-capsule 分片全局注入（同类共用） */
    ".zu-ah .zu-ah-cap{font-weight:600;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font-size:calc(var(--ui-font-size,14px) - 1px);margin:12px 0 4px}",
    ".zu-ah .zu-ah-cap:first-child{margin-top:2px}",
    ".zu-ah .zu-ah-note{padding:6px 2px;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.55;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}",
    ".zu-ah .zu-ah-card{margin:0 0 10px;padding:0 12px 6px}",
    ".zu-ah .zu-ah-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:6px 0 2px}",
    ".zu-ah .zu-ah-actions .zu-ah-sp{flex:1}",
    ".zu-ah .zu-ah-select{height:28px;padding:0 6px;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.16)));border-radius:6px;background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.2)));color:var(--zu-ui-c-text,var(--color-foreground,#fff));color-scheme:inherit;font-family:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);max-width:200px}",
    ".zu-ah .zu-ah-select option{background:var(--zu-ui-c-surface,var(--color-card,#1d1d1d));color:var(--zu-ui-c-text,var(--color-foreground,#fff))}",
    ".zu-ah .zu-ah-add{margin:4px 0 10px;padding:10px 12px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:8px;display:grid;gap:8px}",
    ".zu-ah .zu-ah-add .zu-ah-step{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.6}",
    ".zu-ah .zu-ah-add .zu-ah-step b{color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}",
    ".zu-ah .zu-ah-addrow{display:flex;gap:8px;align-items:center;min-width:0}",
    ".zu-ah .zu-ah-addrow input{flex:1;min-width:0;min-height:30px;padding:4px 9px;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.16)));border-radius:6px;background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.2)));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);outline:none}",
    ".zu-ah .zu-ah-addrow input:focus{border-color:var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c7ff)))}",
    ".zu-ah .zu-ah-switching{color:var(--zu-ui-c-warning,var(--color-warning,#e5b94e));font-weight:600;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.6;padding:8px 0}",
    /* ---- v2 行式语言（对齐资源与性能中心：分组标题 + 两列行 + 预设卡组）---- */
    ".zu-ah .zu-ah-cap2{margin:14px 2px 6px;font-size:calc(var(--ui-font-size,14px) - 2px);font-weight:600;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));display:flex;align-items:center;gap:6px}",
    ".zu-ah .zu-ah-cap2 .zu-ah-capsub{font-weight:400;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size,14px) - 3px)}",
    ".zu-ah .zu-ah-row{display:flex;gap:12px;align-items:flex-start;padding:8px 0}",
    ".zu-ah .zu-ah-row + .zu-ah-row{border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)))}",
    ".zu-ah .zu-ah-rowmain{flex:1;min-width:0}",
    ".zu-ah .zu-ah-rowhead{display:flex;align-items:center;gap:6px;flex-wrap:wrap}",
    ".zu-ah .zu-ah-rowname{font-weight:600;font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}",
    ".zu-ah .zu-ah-rowstate{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-success,var(--color-success,#40bd83))}",
    ".zu-ah .zu-ah-rowstate.warn{color:var(--zu-ui-c-warning,var(--color-warning,#e5b94e))}",
    ".zu-ah .zu-ah-rowdesc{margin-top:2px;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.55;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}",
    ".zu-ah .zu-ah-rowctl{flex:none;display:flex;align-items:center;gap:6px;min-height:24px}",
    ".zu-ah .zu-ah-rowctl input[type=checkbox]{width:15px;height:15px;margin:0;cursor:pointer;accent-color:var(--zu-ui-c-chart-1,var(--color-usage-chart-1,#4099ff))}",
    ".zu-ah .zu-ah-rowctl select{min-width:150px}",
    ".zu-ah .zu-ah-presets{display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:8px;padding:2px 0 8px}",
    ".zu-ah .zu-ah-preset{display:flex;flex-direction:column;gap:3px;text-align:left;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));border-radius:10px;padding:9px 10px;background:transparent;color:var(--zu-ui-c-text,var(--color-foreground,#fff));min-width:0;cursor:pointer;font-family:inherit}",
    ".zu-ah .zu-ah-preset:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)))}",
    ".zu-ah .zu-ah-preset.zu-ah-on{border-color:var(--zu-ui-c-chart-1,var(--color-usage-chart-1,#4099ff))}",
    ".zu-ah .zu-ah-preset:disabled{opacity:.5;cursor:default}",
    ".zu-ah .zu-ah-preset-head{display:flex;align-items:center;justify-content:space-between;gap:6px}",
    ".zu-ah .zu-ah-preset-head b{font-size:calc(var(--ui-font-size,14px) - 1px);font-weight:600}",
    ".zu-ah .zu-ah-preset-head .zu-ah-onmark{color:var(--zu-ui-c-chart-1,var(--color-usage-chart-1,#4099ff));font-weight:600}",
    ".zu-ah .zu-ah-preset-desc{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));line-height:1.45}",
    ".zu-ah .zu-ah-remotestate-ok{color:var(--zu-ui-c-success,var(--color-success,#40bd83))}",
    ".zu-ah .zu-ah-remotestate-warn{color:var(--zu-ui-c-warning,var(--color-warning,#e5b94e))}",
  ].join("");
  return '<section class="zu-settings-section" data-sec="accountHub"' + (open ? "" : " hidden") + '><style>' + secStyle + "</style>" +
    '<div class="cap">' + L("账号管家", "Account hub") + "</div>" +
    '<div class="zu-ah">' +
    '<div class="zu-settings-card zu-ah-card">' +
    zuAhRow({
      name: L("启用账号管家", "Enable account hub"),
      desc: L("在窗口顶栏显示账号胶囊（当前账号与额度条），并解锁本分区的多账号管理：把每个登录过的 ZCode 账号存成本地快照，一键切换免重新登录，各账号额度一屏对比。默认关闭。", "Shows the account capsule in the window title bar (current account and quota bars) and unlocks multi-account management here: save each ZCode sign-in as a local snapshot, switch with one click without re-login, and compare plan quota across accounts. Off by default."),
      ctrl: '<input type="checkbox" class="zu-ah-vis">',
    }) +
    '<div class="zu-ah-note zu-ah-status" role="status" aria-live="polite"></div>' +
    "</div>" +
    '<div class="zu-settings-card zu-ah-card zu-ah-main" hidden>' +
    '<div class="zu-ah-body"></div>' +
    "</div>" +
    zuAhCap(L("额度刷新方案", "Quota refresh scheme"), L("后台自动查询各账号套餐额度的节奏", "how often plan quotas are polled in the background"), "zu-ah-g-refresh") +
    '<div class="zu-settings-card zu-ah-card zu-ah-refresh-card">' +
    '<div class="zu-ah-presets">' + zuAhRefreshPresetsHtml() + "</div>" +
    zuAhRow({
      name: L("刷新间隔", "Refresh interval"),
      desc: L("按该间隔逐个查询所有已保存账号与当前账号的套餐额度（联网）。结果本机缓存 10 分钟；「刷新全部额度」可立即重查。选上面任一方案会自动填好间隔；也可以在这里直接挑一个，方案高亮会跟着变为「自定义」。", "All saved accounts plus the current sign-in are polled one by one at this interval (online). Results are cached for 10 minutes; Refresh all quotas forces a re-query. Picking a scheme above fills the interval; choosing an interval here highlights the Custom scheme."),
      ctrl: '<select class="zu-ah-select zu-ah-mins" aria-label="' + L("刷新间隔", "Refresh interval") + '"><option value="1">' + L("1 分钟", "1 min") + '</option><option value="3">' + L("3 分钟", "3 min") + '</option><option value="5">' + L("5 分钟", "5 min") + '</option><option value="10">' + L("10 分钟", "10 min") + '</option><option value="15">' + L("15 分钟", "15 min") + '</option><option value="20">' + L("20 分钟", "20 min") + '</option><option value="30">' + L("30 分钟", "30 min") + "</option></select>",
    }) +
    '<div class="zu-ah-note">' + L("账号快照与额度缓存只存本机 ~/.zcode/zusage-accounts/（凭据仅在查询时内存使用，不进日志与诊断，不上传）。额度按每个账号自己的登录通道（BigModel / Z.ai 国内 / Z.ai 国际）查官方接口，绝不拿别的账号的凭据去查。切换账号会关闭并重启 ZCode（确认退出后才落盘登录态，取消退出不做改动）。", "Snapshots and quota caches stay in ~/.zcode/zusage-accounts/ (credentials are used in memory only, never logged or uploaded). Each account is queried on its own sign-in channel (BigModel / Z.ai China / Z.ai global) against official endpoints — never with another account's credentials. Switching quits and restarts ZCode (the sign-in files are swapped at the final quit stage; a cancelled quit changes nothing).") + "</div>" +
    "</div>" +
    zuAhCap(L("胶囊显示方案", "Capsule display scheme"), L("顶栏账号胶囊显示哪些信息", "what the title-bar account capsule shows"), "zu-ah-g-capsule") +
    '<div class="zu-settings-card zu-ah-card zu-ah-capsule-card">' +
    '<div class="zu-ah-presets">' + zuAhCapsulePresetsHtml() + "</div>" +
    zuAhRow({
      name: L("状态点", "Status dot"),
      desc: L("胶囊最左侧的小圆点：绿=额度充足，黄=用量偏高，红=接近用尽。", "The little dot on the left: green = plenty left, yellow = running up, red = nearly exhausted."),
      ctrl: '<input type="checkbox" class="zu-ah-capsule-item" data-item="dot">',
    }) +
    zuAhRow({
      name: L("账号名", "Account name"),
      desc: L("当前登录账号的备注名（或昵称）。", "The current account's label (or nickname)."),
      ctrl: '<input type="checkbox" class="zu-ah-capsule-item" data-item="name">',
    }) +
    zuAhRow({
      name: L("套餐徽标", "Plan badge"),
      desc: L("账号名右侧的套餐等级文字（如 GLM Coding Max → Max）。", "The plan-tier text next to the name (e.g. GLM Coding Max → Max)."),
      ctrl: '<input type="checkbox" class="zu-ah-capsule-item" data-item="tier">',
    }) +
    zuAhRow({
      name: L("额度条", "Quota bars"),
      desc: L("按百分比显示 5H / 周 / MCP 用量条，最多三条；设为 0 可全部隐藏，只留名称。", "5H / weekly / MCP usage bars by percentage, at most three; set 0 to hide them all and keep the name only."),
      ctrl: '<select class="zu-ah-select zu-ah-capsule-item" data-item="bars" aria-label="' + L("额度条条数", "Quota bar count") + '"><option value="0">' + L("不显示", "Hidden") + '</option><option value="1">' + L("最多 1 条", "Up to 1") + '</option><option value="2">' + L("最多 2 条", "Up to 2") + '</option><option value="3">' + L("最多 3 条（默认）", "Up to 3 (default)") + "</option></select>",
    }) +
    "</div>" +
    zuAhCap(L("移动端远程控制", "Mobile remote control"), L("用手机登录另一个账号来远程控制这台电脑", "control this machine from a phone signed in to another account"), "zu-ah-g-remote") +
    '<div class="zu-settings-card zu-ah-card zu-ah-remote-card">' +
    zuAhRow({
      name: L("允许移动端远程控制", "Allow mobile remote control"),
      desc: L("开启后需在下方选择「手机登录账号」：手机登录哪个账号，就用哪个账号在手机上远程控制这台电脑；电脑无需切换登录，任务的模型调用仍走电脑当前登录账号的额度。默认关闭。", "When on, pick the mobile sign-in account below: whichever account you sign in to on the phone is the account that controls this machine from afar; the desktop keeps its current sign-in and tasks still run on the desktop account's quota. Off by default."),
      ctrl: '<input type="checkbox" class="zu-ah-remote-vis">',
    }) +
    '<div class="zu-ah-remote-body" hidden>' +
    zuAhRow({
      name: L("手机登录账号", "Mobile sign-in account"),
      desc: L("这里选的哪个账号，手机就登录哪个账号来控制这台电脑：选「当前账号」= 手机必须登录电脑当前的账号（官方要求两端同账号）；选其他快照账号 = 手机登录那个账号即可，电脑保持当前登录不变。", "The account you pick here is the one to sign in to on the phone: 「Current account」 means the phone must use the desktop's current account (official rule: both ends share one account); any other snapshot account means the phone signs in to that one while the desktop stays as is."),
      ctrl: '<select class="zu-ah-select zu-ah-remote-sel" aria-label="' + L("手机登录账号", "Mobile sign-in account") + '"></select>',
    }) +
    '<div class="zu-ah-note zu-ah-remote-state" role="status" aria-live="polite"></div>' +
    "</div>" +
    '<div class="zu-ah-note">' + L("手机端三步：① 电脑端打开「Web 远程控制」取得二维码链接；② 手机浏览器打开该链接，用上面选择的账号登录；③ 设备列表里点这台电脑开始控制。账号凭据只用于官方中继（zcode.z.ai）的设备配对，不进日志与诊断；快照登录凭据过期后切到该账号一次即可续期；改动后重新开关一次电脑端「Web 远程控制」即生效。", "Three steps on the phone: ① open Web remote control on the desktop to get the QR link; ② open it in a phone browser and sign in with the account chosen above; ③ tap this computer in the device list to start controlling. Credentials are used only for device pairing with the official relay (zcode.z.ai), never logged or uploaded. If a snapshot's sign-in token expires, switch to that account once to renew. After changing settings, toggle the desktop Web remote control off and on to apply.") + "</div>" +
    "</div></div></section>";
}

/* ---- v2 行式语言 helper（样式对齐资源与性能中心；全部纯字符串拼装，无副作用） ---- */
function zuAhCap(title, sub, extraClass) {
  return '<div class="zu-ah-cap2' + (extraClass ? " " + extraClass : "") + '" hidden>' + title + (sub ? '<span class="zu-ah-capsub"> · ' + sub + "</span>" : "") + "</div>";
}
function zuAhRow(opt) {
  /* opt: {name, desc, ctrl, state, stateWarn} */
  return '<div class="zu-ah-row"><div class="zu-ah-rowmain"><div class="zu-ah-rowhead">' +
    '<span class="zu-ah-rowname">' + opt.name + "</span>" +
    (opt.state ? '<span class="zu-ah-rowstate' + (opt.stateWarn ? " warn" : "") + '">' + opt.state + "</span>" : "") +
    "</div>" +
    (opt.desc ? '<div class="zu-ah-rowdesc">' + opt.desc + "</div>" : "") +
    '</div><div class="zu-ah-rowctl">' + opt.ctrl + "</div></div>";
}
function zuAhPresetBtn(scheme, headZh, headEn, descZh, descEn, on, disabled) {
  return '<button type="button" class="zu-ah-preset' + (on ? " zu-ah-on" : "") + '" data-scheme="' + scheme + '"' +
    (disabled ? " disabled" : "") + ' aria-pressed="' + (on ? "true" : "false") + '">' +
    '<span class="zu-ah-preset-head"><b>' + L(headZh, headEn) + "</b>" + (on ? '<span class="zu-ah-onmark">✓</span>' : "") + "</span>" +
    '<span class="zu-ah-preset-desc">' + L(descZh, descEn) + "</span></button>";
}
/* 额度刷新方案：saver=10min / balanced=3min(默认) / realtime=1min；其余间隔 → custom（高亮跟随当前值） */
function zuAhRefreshPresetsHtml() {
  return zuAhPresetBtn("saver", "省流", "Saver", "10 分钟一查", "every 10 min", false, false) +
    zuAhPresetBtn("balanced", "均衡", "Balanced", "3 分钟一查（默认）", "every 3 min (default)", false, false) +
    zuAhPresetBtn("realtime", "实时", "Realtime", "1 分钟一查", "every 1 min", false, false) +
    zuAhPresetBtn("custom", "自定义", "Custom", "用下方间隔", "use the interval below", false, false);
}
/* 胶囊显示方案：minimal=点+名 / standard=全部（默认）；单项改动后落在本卡片高亮的「自定义」 */
function zuAhCapsulePresetsHtml() {
  return zuAhPresetBtn("minimal", "简约", "Minimal", "状态点 + 账号名", "dot + name", false, false) +
    zuAhPresetBtn("standard", "标准", "Standard", "全部显示（默认）", "everything (default)", false, false) +
    zuAhPresetBtn("custom", "自定义", "Custom", "按下方逐项", "per item below", false, false);
}

/* ---------- 分区运行态 ---------- */
var zuAh = {
  sec: false, unsub: null, timers: [], renderPending: false,
  addOpen: false, extOpenId: "",
  notice: "", noticeAt: 0, noticeOk: true,
  confirmUseId: "", confirmUseAt: 0, confirmDelId: "", confirmDelAt: 0, confirmRollAt: 0,
};

function zuAhEsc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}
function zuAhFrame() {
  return (typeof window !== "undefined" && window.__zuAhStore && window.__zuAhStore.frame) || null;
}
function zuAhApplyFrame(frame) {
  if (typeof window === "undefined") return;
  /* 回执里的帧统一经 window.__zuAhFrame 入库：胶囊与设置页看到同一帧（订阅回调会触发本页重绘），乱序的旧帧由它按 at 丢弃 */
  if (frame && typeof window.__zuAhFrame === "function") { window.__zuAhFrame(frame); return; }
  if (!window.__zuAhStore) return;
  window.__zuAhStore.frame = frame || null;
  if (zuAh.sec) { try { zuAhRender(true); } catch (e) { } }
}

/** 进分区：拉一次状态 + 订阅帧；离分区退订（activateSettingsSec 调用） */
function zuAccountHubSecActive() {
  if (zuAh.sec || !panel.classList.contains("open") || mobileMode) return;
  zuAh.sec = true;
  panel.addEventListener("focusout", zuAhInputFocusOut);
  if (!zuAh.unsub && typeof window !== "undefined" && typeof window.__zuAhSubscribe === "function") {
    zuAh.unsub = window.__zuAhSubscribe(function (frame) { if (zuAh.sec) { try { zuAhRender(true); } catch (e) { } } });
  }
  pluginRequest("account-hub-state", {}, function (result) {
    if (result && result.ok !== false && typeof zuAhApplyFrame === "function") zuAhApplyFrame(result.frame !== undefined ? result.frame : result);
    if (zuAh.sec) { try { zuAhRender(true); } catch (e) { } }
  });
}
function zuAccountHubSecStop() {
  if (zuAh.sec) panel.removeEventListener("focusout", zuAhInputFocusOut);
  zuAh.sec = false;
  zuAh.renderPending = false;
  zuAh.timers.forEach(clearTimeout);
  zuAh.timers.length = 0;
  zuAh.confirmRollAt = zuAh.confirmUseAt = zuAh.confirmDelAt = 0;
  var keyInput = panel.querySelector(".zu-ah-key-input");
  if (keyInput) keyInput.value = "";
  if (zuAh.unsub) { try { zuAh.unsub(); } catch (e) { } zuAh.unsub = null; }
}

function zuAhInputFocusOut(event) {
  if (!zuAh.renderPending) return;
  // 不在鼠标移到表单按钮时换掉按钮，否则同一次点击可能丢失。
  if (event.relatedTarget && event.relatedTarget.closest(".zu-ah-body button")) return;
  zuAhDelay(function () { if (zuAh.renderPending) zuAhRender(true); }, 0);
}
function zuAhDelay(fn, delay) {
  var timer = setTimeout(function () {
    var index = zuAh.timers.indexOf(timer);
    if (index >= 0) zuAh.timers.splice(index, 1);
    if (zuAh.sec) fn();
  }, delay);
  zuAh.timers.push(timer);
}
/* ---------- 主渲染（签名幂等；帧到达与操作回执都走这里） ---------- */
function zuAhRender(preserveInputs) {
  var f = zuAhFrame();
  var vis = panel.querySelector(".zu-ah-vis");
  var main = panel.querySelector(".zu-ah-main");
  var status = panel.querySelector(".zu-ah-status");
  if (!vis || !main) return;
  var enabled = !!(f && f.enabled);
  if (document.activeElement !== vis) vis.checked = enabled;
  vis.disabled = !f;   // 状态未回来前禁用，防误判关闭态
  main.hidden = !enabled;
  // v2 分组标题与卡片只在账号管家开启时展示（初始 hidden，渲染时按开关状态放行）
  Array.prototype.forEach.call(panel.querySelectorAll(".zu-ah-cap2, .zu-ah-refresh-card, .zu-ah-capsule-card"), function (el) { el.hidden = !enabled; });
  var rcard = panel.querySelector(".zu-ah-remote-card");
  if (rcard) rcard.hidden = !enabled;   // 远控身份桥只在账号管家开启时展示
  if (status) {
    if (!f) status.textContent = L("正在读取账号管家状态…", "Loading account hub state…");
    else if (f.storageError) status.textContent = f.storageError;
    else if (!enabled) status.textContent = L("开启后账号快照存本机 ~/.zcode/zusage-accounts/。", "When on, snapshots are stored in ~/.zcode/zusage-accounts/.");
    else {
      var bits = [];
      bits.push(L("数据目录：", "Data directory: ") + (f.dataDir || "~/.zcode/zusage-accounts"));
      if (f.lastRefreshAt) bits.push(L("上次刷新：", "Last refresh: ") + new Date(f.lastRefreshAt).toLocaleTimeString());
      if (f.lastSwitch && f.lastSwitch.at) {
        bits.push(L("上次切换：", "Last switch: ") + new Date(f.lastSwitch.at).toLocaleString() + (f.lastSwitch.label ? " · " + f.lastSwitch.label : "") + (f.lastSwitch.ok === false ? L("（切换失败）", " (switch failed)") : ""));
      }
      status.textContent = bits.join(" · ");
    }
  }
  var body = panel.querySelector(".zu-ah-body");
  if (!body) return;
  if (!enabled || f.storageError) { body.innerHTML = ""; zuAh.renderPending = false; return; }

  var inputSelector = ".zu-ah-addname, .zu-ah-ren-input, .zu-ah-key-input";
  if (preserveInputs && body.contains(document.activeElement) && document.activeElement.matches(inputSelector)) {
    zuAh.renderPending = true;
    if (status && zuAh.notice && Date.now() - zuAh.noticeAt < 8000) status.textContent += " · " + zuAh.notice;
    return;
  }
  zuAh.renderPending = false;

  var listHtml = "";
  // ---- 操作行：刷新全部额度 / 回滚上次切换 / ＋ 添加账号 ----
  var rollConfirm = !!(zuAh.confirmRollAt && Date.now() - zuAh.confirmRollAt < 3000);
  listHtml += '<div class="zu-ah-actions">' +
    '<button type="button" class="zu-ah-btn zu-ah-accent zu-ah-refresh">↻ ' + L("刷新全部额度", "Refresh all quotas") + "</button>" +
    (f && f.hasLast ? '<button type="button" class="zu-ah-btn zu-ah-rollback' + (rollConfirm ? " zu-ah-danger" : "") + '">' + (rollConfirm ? L("确认回滚?（会重启 ZCode）", "Confirm rollback? (restarts ZCode)") : L("回滚上次切换", "Roll back last switch")) + "</button>" : "") +
    '<span class="zu-ah-sp"></span>' +
    '<button type="button" class="zu-ah-btn zu-ah-addtoggle">' + (zuAh.addOpen ? "× " : "+ ") + L("添加账号", "Add account") + "</button></div>";
  if (zuAh.addOpen) {
    listHtml += '<div class="zu-ah-add">' +
      '<div class="zu-ah-step"><b>' + L("第 1 步", "Step 1") + L("：</b>", ":</b>") + L("在 ZCode 里登录要添加的账号（支持 BigModel / Z.ai 国内 / Z.ai 国际三种登录类型，额度端点自动适配）。", "Sign in to the account you want to add (BigModel / Z.ai China / Z.ai global are all supported; quota endpoints adapt automatically).") + "</div>" +
      '<div class="zu-ah-step"><b>' + L("第 2 步", "Step 2") + L("：</b>", ":</b>") + L("保存当前登录。已有快照会更新登录态并保留备注和查询 Key。", "Save the current sign-in. An existing snapshot keeps its label and query key.") + "</div>" +
      '<div class="zu-ah-addrow"><input class="zu-ah-addname" type="text" maxlength="24" placeholder="' + L("账号备注名（如：小号A）", "Account label (e.g. Alt A)") + '">' +
      '<button type="button" class="zu-ah-btn zu-ah-accent zu-ah-addsave">' + L("保存当前登录为快照", "Save current sign-in as snapshot") + "</button></div></div>";
  }
  // ---- 账号列表（原账号管家卡片版式：名称+代际+🔑+切换+▼ / 通道+重置卡·免费额度徽标 / 四列额度条） ----
  var H = (typeof window !== "undefined" && window.__zuAhHelpers) || null;
  var accounts = (f && f.accounts) || [];
  var cur = f && f.current;
  if (f.switching) {
    listHtml += '<div class="zu-ah-switching">' + L("正在切换账号… ZCode 将自动关闭并重启，重启后即为目标账号。", "Switching accounts… ZCode will quit and restart; the target account is active after the restart.") + "</div>";
  } else if (!accounts.length) {
    listHtml += '<div class="zu-ah-note">' + L("还没有已保存的账号：在 ZCode 里登录一个账号，然后在下方「添加账号」保存为快照。", "No saved accounts yet: sign in to an account in ZCode, then save it under Add an account below.") + "</div>";
  } else if (H) {
    listHtml += accounts.map(function (a) {
      var isCur = !!(cur && a.accountKey && a.accountKey === cur.accountKey);
      var plan = H.planText(a);
      var useConfirm = zuAh.confirmUseId === a.id && Date.now() - zuAh.confirmUseAt < 3000;
      var delConfirm = zuAh.confirmDelId === a.id && Date.now() - zuAh.confirmDelAt < 3000;
      var extOpen = zuAh.extOpenId === a.id;
      var ext = "";
      if (extOpen) {
        ext = '<div class="zu-ah-ext">' +
          '<label><span>' + L("备注名", "Name") + '</span><input class="zu-ah-ren-input" data-account="' + H.esc(a.id) + '" type="text" maxlength="24" value="' + H.esc(a.label || "") + '"><button type="button" class="zu-ah-btn zu-ah-ren-save" data-id="' + H.esc(a.id) + '">' + L("保存", "Save") + "</button></label>" +
          '<label><span>apiKey</span><input class="zu-ah-key-input" data-account="' + H.esc(a.id) + '" type="password" autocomplete="off" placeholder="' +
          (a.hasApiKey ? L("已设置手填 key（输入新 key 可替换）", "Manual key set (type a new one to replace)") : L("粘贴该账号的 Coding Plan apiKey（可选）", "Paste this account's Coding Plan apiKey (optional)")) +
          '"><button type="button" class="zu-ah-btn zu-ah-accent zu-ah-key-save" data-id="' + H.esc(a.id) + '">' + L("保存并验证", "Save & verify") + "</button>" +
          ((a.hasApiKey || a.needsKeyVerification) ? '<button type="button" class="zu-ah-btn zu-ah-key-clear" data-id="' + H.esc(a.id) + '">' + L("清除", "Clear") + "</button>" : "") + "</label>" +
          '<div class="zu-ah-note" style="padding:0">' + L("可选：补上它自己的长效 apiKey（bigmodel.cn / z.ai 控制台复制，形如 xxxxxxxx.xxxxxxxxxxxxxxxx）后，账号切到后台也能查额度。归属和查询验证均通过后才保存。验证失败会保留原有 Key。", "Optional: add this account's own long-lived apiKey (from the bigmodel.cn / z.ai console) so its quota still resolves while it is in the background. It is saved after ownership and quota queries are verified. A failed check keeps the previous key.") + "</div>" +
          '<label><span>' + L("删除快照", "Delete") + '</span><span style="flex:1"></span><button type="button" class="zu-ah-btn zu-ah-del' + (delConfirm ? " zu-ah-danger" : "") + '" data-id="' + H.esc(a.id) + '">' +
          (delConfirm ? L("确认删除?", "Delete?") : L("删除（不影响当前登录）", "Delete (keeps sign-in)")) + "</button></label>" +
        "</div>";
      }
      var btn = isCur
        ? '<button type="button" class="info" disabled>' + L("当前", "Current") + "</button>"
        : '<button type="button" class="zu-ah-use' + (useConfirm ? " zu-ah-confirm" : "") + '" data-id="' + H.esc(a.id) + '">' + (useConfirm ? L("确认重启?", "Restart?") : L("切换", "Switch")) + "</button>";
      return '<div class="zu-ah-acc' + (isCur ? " cur" : "") + '">' +
        '<div class="zu-ah-atop"><span class="zu-ah-aname" title="' + H.esc(a.label || a.email || a.id) + '">' + H.esc(a.label || a.email || a.id) + "</span>" +
        (plan ? '<span class="zu-ah-aver">' + H.esc(plan) + "</span>" : "") +
        '<span class="zu-ah-sp"></span>' + H.keyBadge(a) + btn +
        '<button type="button" class="info zu-ah-ext-btn" data-id="' + H.esc(a.id) + '" title="' + L("重命名 / 凭据 / 删除", "Rename / credentials / delete") + '">' + (extOpen ? "▲" : "▼") + "</button></div>" +
        '<div class="zu-ah-ameta">' + H.metaBadges(a) + "</div>" +
        '<div class="zu-ah-abars">' + H.listBars(a.quota) + "</div>" + ext + "</div>";
    }).join("");
  } else {
    listHtml += '<div class="zu-ah-note">' + L("账号管家未就绪（顶栏胶囊未加载），重开设置面板重试。", "Account hub is not ready (title-bar capsule not loaded). Reopen the settings panel to retry.") + "</div>";
  }

  if (zuAh.notice && Date.now() - zuAh.noticeAt < 8000) {
    listHtml += '<div class="zu-ah-note zu-ah-notice' + (zuAh.noticeOk ? "" : " zu-ah-red") + '" role="status">' + zuAhEsc(zuAh.notice) + "</div>";
  } else if (f && f.message) listHtml += '<div class="zu-ah-note">' + zuAhEsc(f.message) + "</div>";
  var drafts = preserveInputs ? Array.from(body.querySelectorAll(inputSelector)).map(function (input) {
    return { kind: input.className, account: input.getAttribute("data-account"), changed: input.value !== input.defaultValue,
      value: input.value, focused: document.activeElement === input, start: input.selectionStart, end: input.selectionEnd };
  }) : [];
  body.innerHTML = listHtml;
  if (drafts.length) body.querySelectorAll(inputSelector).forEach(function (input) {
    var draft = drafts.find(function (item) { return item.kind === input.className && item.account === input.getAttribute("data-account"); });
    if (!draft) return;
    if (draft.changed) input.value = draft.value;
    if (draft.focused) { input.focus({ preventScroll: true }); input.setSelectionRange(draft.start, draft.end); }
  });

  var mv = f && f.settings && Number(f.settings.refreshMinutes) || 3;   // 刷新方案高亮也要用：先算好
  var mins = panel.querySelector(".zu-ah-mins");
  if (mins && document.activeElement !== mins) {
    if (Array.prototype.some.call(mins.options, function (o) { return Number(o.value) === mv; })) mins.value = String(mv);
  }

  /* ---- 额度刷新方案：预设高亮跟随当前间隔（1=实时 / 3=均衡 / 10=省流 / 其余=自定义） ---- */
  var rpresets = panel.querySelectorAll(".zu-ah-refresh-card .zu-ah-preset");
  var rmode = mv === 1 ? "realtime" : mv === 3 ? "balanced" : mv === 10 ? "saver" : "custom";
  Array.prototype.forEach.call(rpresets, function (btn) {
    var on = btn.getAttribute("data-scheme") === rmode;
    btn.classList.toggle("zu-ah-on", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    var mark = btn.querySelector(".zu-ah-onmark");
    if (mark && !on) mark.parentNode.removeChild(mark);
    else if (!mark && on) btn.querySelector(".zu-ah-preset-head").insertAdjacentHTML("beforeend", '<span class="zu-ah-onmark">✓</span>');
  });

  /* ---- 胶囊显示方案：预设高亮 + 单项控件同步 ---- */
  var cap = f && f.settings && f.settings.capsule;
  var cd = cap ? cap.dot !== false : true, cn = cap ? cap.name !== false : true, ct = cap ? cap.tier !== false : true;
  var cb = cap && typeof cap.bars === "number" ? Math.max(0, Math.min(3, cap.bars | 0)) : 3;
  var cmode = cd && cn && ct && cb === 3 ? "standard" : cd && cn && !ct && cb === 0 ? "minimal" : "custom";
  var cpresets = panel.querySelectorAll(".zu-ah-capsule-card .zu-ah-preset");
  Array.prototype.forEach.call(cpresets, function (btn) {
    var on = btn.getAttribute("data-scheme") === cmode;
    btn.classList.toggle("zu-ah-on", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    var mark = btn.querySelector(".zu-ah-onmark");
    if (mark && !on) mark.parentNode.removeChild(mark);
    else if (!mark && on) btn.querySelector(".zu-ah-preset-head").insertAdjacentHTML("beforeend", '<span class="zu-ah-onmark">✓</span>');
  });
  Array.prototype.forEach.call(panel.querySelectorAll(".zu-ah-capsule-item"), function (el) {
    var item = el.getAttribute("data-item");
    if (document.activeElement === el) return;
    if (item === "bars") el.value = String(cb);
    else el.checked = item === "dot" ? cd : item === "name" ? cn : ct;
  });

  /* ---- 远控身份桥（mobile remote control）：开关/身份账号/桥接状态 ---- */
  var remote = f && f.remote;
  var rvis = panel.querySelector(".zu-ah-remote-vis");
  if (rvis && document.activeElement !== rvis) rvis.checked = !!(remote && remote.enabled);
  var rbody = panel.querySelector(".zu-ah-remote-body");
  if (rbody) rbody.hidden = !(remote && remote.enabled);
  var rsel = panel.querySelector(".zu-ah-remote-sel");
  if (rsel && document.activeElement !== rsel) {
    var Hesc = H && H.esc ? H.esc : zuAhEsc;
    var opts = [{ value: "current", text: L("当前账号（官方行为）", "Current account (official)") }];
    ((f && f.accounts) || []).forEach(function (a) {
      opts.push({ value: a.id, text: a.label || a.email || a.id });
    });
    var sig = opts.map(function (o) { return o.value + ":" + o.text; }).join("|");
    if (rsel.__zuAhRemoteSig !== sig) {
      rsel.innerHTML = opts.map(function (o) {
        return '<option value="' + Hesc(o.value) + '">' + Hesc(o.text) + "</option>";
      }).join("");
      rsel.__zuAhRemoteSig = sig;
    }
    var rid = (remote && remote.accountId) || "current";
    if (Array.prototype.some.call(rsel.options, function (o) { return o.value === rid; })) rsel.value = rid;
  }
  var rstate = panel.querySelector(".zu-ah-remote-state");
  if (rstate) {
    rstate.className = "zu-ah-note zu-ah-remote-state";
    if (!remote || !remote.enabled) { rstate.textContent = ""; }
    else {
      var st = remote.state, rb = [];
      if (!st) rb.push(L("尚未生效：桌面端开启「Web 远程控制」后该身份才会注册到中继。", "Not active yet: the identity registers once desktop Web remote control starts."));
      else if (st.ok) {
        rstate.className += " zu-ah-remotestate-ok";
        rb.push(L("身份可用", "Identity ready") + (st.expiresAt
          ? " · " + L("凭据有效至 ", "token valid until ") + new Date(st.expiresAt).toLocaleString()
          : st.issuedAt ? " · " + L("凭据签发于 ", "token issued ") + new Date(st.issuedAt).toLocaleDateString() : ""));
      } else {
        rstate.className += " zu-ah-remotestate-warn";
        if (st.reason === "jwt_expired") rb.push(L("该账号的登录凭据已过期：在电脑上切到该账号一次即可续期。", "This account's sign-in token expired: switch to it once on desktop to renew."));
        else if (st.reason === "account_missing") rb.push(L("所选账号快照已不存在，请重新选择。", "The selected snapshot no longer exists; pick another account."));
        else rb.push(L("该账号缺少登录凭据，请重新保存其快照。", "This account has no sign-in credentials; re-save its snapshot."));
      }
      rstate.textContent = rb.join("");
    }
  }
}

/* 操作结果提示（apiKey 保存/清除等）：只摘过期节点，不整体重绘（保住正在输入的备注名） */
function zuAhNotice(text, okFlag) {
  zuAh.notice = text || ""; zuAh.noticeAt = Date.now(); zuAh.noticeOk = okFlag !== false;
  if (zuAh.sec) {
    try { zuAhRender(true); } catch (e) { }
    zuAhDelay(zuAhNoticeTick, 8100);
  }
}
function zuAhNoticeTick() {
  if (zuAh.notice && Date.now() - zuAh.noticeAt < 8000) return;
  var n = panel.querySelector(".zu-ah-notice");
  if (n && n.parentNode) n.parentNode.removeChild(n);
}
/** change 委托：返回 true 表示已消费（09-instance 的 change 处理器首行调用） */
function zuAccountHubChange(el) {
  if (!el.classList) return false;
  if (el.classList.contains("zu-ah-vis")) {
    pluginRequest("account-hub-set", { key: "enabled", value: el.checked === true }, function (result) {
      if (result && result.frame) zuAhApplyFrame(result.frame);
      if (zuAh.sec) { try { zuAhRender(true); } catch (e) { } }
    });
    return true;
  }
  if (el.classList.contains("zu-ah-mins")) {
    pluginRequest("account-hub-set", { key: "refreshMinutes", value: Number(el.value) || 3 }, function (result) {
      if (result && result.frame) zuAhApplyFrame(result.frame);
    });
    return true;
  }
  if (el.classList.contains("zu-ah-remote-vis")) {
    pluginRequest("account-hub-set", { key: "remoteControl", value: el.checked === true }, function (result) {
      if (result && result.frame) zuAhApplyFrame(result.frame);
    });
    return true;
  }
  if (el.classList.contains("zu-ah-remote-sel")) {
    pluginRequest("account-hub-set", { key: "remoteAccount", value: el.value }, function (result) {
      if (result && result.frame) zuAhApplyFrame(result.frame);
    });
    return true;
  }
  if (el.classList.contains("zu-ah-capsule-item")) {
    var item = el.getAttribute("data-item");
    var value = item === "bars" ? Number(el.value) || 0 : el.checked === true;
    pluginRequest("account-hub-set", { key: "capsule" + item.charAt(0).toUpperCase() + item.slice(1), value: value }, function (result) {
      if (result && result.frame) zuAhApplyFrame(result.frame);
    });
    return true;
  }
  return false;
}

function zuAhRequestSwitch(action, payload) {
  pluginRequest(action, payload, function (result) {
    if (!result || !result.ok) zuAhNotice((result && result.error) || L("账号切换失败", "Account switch failed"), false);
  });
}
/** click 委托：返回 true 表示已消费（09-instance 的 click 处理器首行调用） */
function zuAccountHubClick(e) {
  var target = e.target;
  if (!target || !target.closest || !target.closest(".zu-ah")) return false;
  var preset = target.closest(".zu-ah-preset");
  if (preset) {
    var scheme = preset.getAttribute("data-scheme"), card = preset.closest(".zu-ah-card");
    // 幂等设置器：不 disable（回包帧驱动高亮；重复点击只是重复写同值）
    var apply = function (patch) {
      pluginRequest("account-hub-set", patch, function (result) {
        if (result && result.frame) zuAhApplyFrame(result.frame);
        if (zuAh.sec) { try { zuAhRender(true); } catch (eR) { } }
      });
    };
    if (card && card.classList.contains("zu-ah-refresh-card")) {
      // custom 只是高亮（间隔以 select 为准），其余直接落间隔
      if (scheme === "realtime") apply({ key: "refreshMinutes", value: 1 });
      else if (scheme === "balanced") apply({ key: "refreshMinutes", value: 3 });
      else if (scheme === "saver") apply({ key: "refreshMinutes", value: 10 });
      return true;
    }
    if (card && card.classList.contains("zu-ah-capsule-card")) {
      // minimal=点+名 / standard=全开；custom 只是高亮（以逐项控件为准）
      if (scheme === "minimal") apply({ key: "capsuleScheme", value: "minimal" });
      else if (scheme === "standard") apply({ key: "capsuleScheme", value: "standard" });
      return true;
    }
  }
  var btn = target.closest("button");
  if (!btn) return true;   // 点击落在分区内但不是按钮：不再下放

  if (btn.classList.contains("zu-ah-key")) {
    // 🔑：展开该账号的 ▼ 区并直接聚焦 apiKey 输入（胶囊面板里同一个按钮打开的是「查询凭据」页）
    zuAh.extOpenId = btn.getAttribute("data-id") || "";
    zuAhRender();
    zuAhDelay(function () { var ki = panel.querySelector(".zu-ah-key-input"); if (ki) { ki.focus(); ki.scrollIntoView({ block: "nearest" }); } }, 30);
    return true;
  }
  if (btn.classList.contains("zu-ah-refresh")) {
    btn.disabled = true;
    pluginRequest("account-hub-refresh", { force: true, retry: true }, function () {
      if (zuAh.sec) { try { zuAhRender(true); } catch (eR) { } }
    });
    return true;
  }
  if (btn.classList.contains("zu-ah-rollback")) {
    var nowR = Date.now();
    if (zuAh.confirmRollAt && nowR - zuAh.confirmRollAt < 3000) {
      zuAh.confirmRollAt = 0;
      zuAhRequestSwitch("account-hub-rollback", {});
    } else {
      zuAh.confirmRollAt = nowR;
      zuAhRender();
      zuAhDelay(function () { if (zuAh.sec) { try { zuAhRender(true); } catch (eR2) { } } }, 3100);
    }
    return true;
  }
  if (btn.classList.contains("zu-ah-use")) {
    var useId = btn.getAttribute("data-id");
    var nowU = Date.now();
    if (zuAh.confirmUseId === useId && nowU - zuAh.confirmUseAt < 3000) {
      zuAh.confirmUseId = "";
      zuAhRequestSwitch("account-hub-use", { id: useId });
    } else {
      zuAh.confirmUseId = useId; zuAh.confirmUseAt = nowU;
      zuAhRender();
      zuAhDelay(function () { if (zuAh.sec) { try { zuAhRender(true); } catch (eU) { } } }, 3100);
    }
    return true;
  }
  if (btn.classList.contains("zu-ah-del")) {
    var delId = btn.getAttribute("data-id");
    var nowD = Date.now();
    if (zuAh.confirmDelId === delId && nowD - zuAh.confirmDelAt < 3000) {
      zuAh.confirmDelId = "";
      pluginRequest("account-hub-delete", { id: delId }, function (result) {
        if (result && result.frame) zuAhApplyFrame(result.frame);
        if (zuAh.sec) { try { zuAhRender(true); } catch (eDl) { } }
      });
    } else {
      zuAh.confirmDelId = delId; zuAh.confirmDelAt = nowD;
      zuAhRender();
      zuAhDelay(function () { if (zuAh.sec) { try { zuAhRender(true); } catch (eD) { } } }, 3100);
    }
    return true;
  }
  if (btn.classList.contains("zu-ah-ext-btn")) {
    var extId = btn.getAttribute("data-id");
    zuAh.extOpenId = zuAh.extOpenId === extId ? "" : extId;
    zuAhRender();
    return true;
  }
  if (btn.classList.contains("zu-ah-ren-save")) {
    var renId = btn.getAttribute("data-id") || zuAh.extOpenId;
    var renInput = panel.querySelector(".zu-ah-ren-input");
    if (renId && renInput) {
      pluginRequest("account-hub-rename", { id: renId, label: renInput.value }, function (result) {
        zuAhNotice(result && result.ok ? L("备注名已保存", "Name saved") : ((result && result.error) || L("保存失败", "Save failed")), !!(result && result.ok));
        if (result && result.frame) zuAhApplyFrame(result.frame);
        if (zuAh.sec) { try { zuAhRender(true); } catch (eRn) { } }
      });
    }
    return true;
  }
  if (btn.classList.contains("zu-ah-key-save")) {
    var keyId = btn.getAttribute("data-id") || zuAh.extOpenId;
    var keyInput = panel.querySelector(".zu-ah-key-input");
    var keyVal = keyInput ? String(keyInput.value || "").trim() : "";
    if (!keyVal) { zuAhNotice(L("请先粘贴 apiKey", "Paste the apiKey first"), false); return true; }
    if (keyInput) keyInput.value = "";   // 读到即清空：验证失败时明文不留在输入框里（与胶囊面板同款）
    btn.disabled = true;
    pluginRequest("account-hub-apikey", { id: keyId, key: keyVal }, function (result) {
      btn.disabled = false;
      zuAhNotice(result && result.ok ? (result.message || L("apiKey 已保存", "apiKey saved")) : ((result && result.error) || L("保存失败", "Save failed")), !!(result && result.ok));
      if (result && result.frame) zuAhApplyFrame(result.frame);
      if (zuAh.sec) { try { zuAhRender(true); } catch (eK) { } }
    });
    return true;
  }
  if (btn.classList.contains("zu-ah-key-clear")) {
    pluginRequest("account-hub-apikey", { id: btn.getAttribute("data-id") || zuAh.extOpenId, clear: true }, function (result) {
      zuAhNotice(result && result.ok ? (result.message || L("apiKey 已清除", "apiKey cleared")) : ((result && result.error) || L("清除失败", "Clear failed")), !!(result && result.ok));
      if (result && result.frame) zuAhApplyFrame(result.frame);
      if (zuAh.sec) { try { zuAhRender(true); } catch (eKc) { } }
    });
    return true;
  }
  if (btn.classList.contains("zu-ah-addtoggle")) {
    zuAh.addOpen = !zuAh.addOpen;
    zuAhRender();
    if (zuAh.addOpen) {
      var nameInput = panel.querySelector(".zu-ah-addname");
      if (nameInput) zuAhDelay(function () { try { nameInput.focus(); } catch (eF) { } }, 30);
    }
    return true;
  }
  if (btn.classList.contains("zu-ah-addsave")) {
    var nameInput2 = panel.querySelector(".zu-ah-addname");
    var name = nameInput2 ? String(nameInput2.value || "").trim() : "";
    btn.disabled = true;
    pluginRequest("account-hub-capture", { name: name }, function (result) {
      btn.disabled = false;
      var currentInput = panel.querySelector(".zu-ah-addname");
      if (result && result.ok && currentInput && currentInput.value.trim() === name) currentInput.value = "";
      zuAhNotice((result && (result.message || result.error)) || L("保存失败", "Save failed"), !!(result && result.ok));
      if (result && result.frame) zuAhApplyFrame(result.frame);
      if (zuAh.sec) { try { zuAhRender(true); } catch (eA) { } }
    });
    return true;
  }
  return true;
}

/** 胶囊轻面板「在设置中管理」入口：打开设置面板并落到本分区 */
function zuAhOpenCurrentSettings() {
  if (instanceDisposed) return;
    try {
      if (typeof openSettings === "function") {
        openSettings({ section: "accountHub", focusOrigin: document.activeElement });
        return;
      }
      if (!panel.classList.contains("open")) {
        previousPanelFocus = document.activeElement;
        if (!panel.parentNode && !panel.parentElement) document.body.appendChild(panel);   /* 关闭态面板不在文档：回退打开分支同样先挂回（specs/settings-center-v2.md §4） */
        panel.classList.add("open");
        if (typeof sysmonWantRecalc === "function") sysmonWantRecalc();
        try { syncPanel(); } catch (eOpen) { panel.classList.remove("open"); return; }
        panel.setAttribute("aria-modal", "true");
        if (typeof syncSettingsViewport === "function") syncSettingsViewport();
      }
      activateSettingsSec("accountHub");
    } catch (e) { }
}
function zuAhSettingsDispose() {
  zuAccountHubSecStop();
  if (typeof zuAhSettingsEntrypoints === "undefined") return;
  var index = zuAhSettingsEntrypoints.indexOf(zuAhOpenCurrentSettings);
  if (index >= 0) zuAhSettingsEntrypoints.splice(index, 1);
}
if (!mobileMode && typeof zuAhSettingsEntrypoints !== "undefined") zuAhSettingsEntrypoints.push(zuAhOpenCurrentSettings);
