/* src/overlay/05-pet-center-ui.js —— 像素伙伴「三 Tab 紧凑设置中心」zuPetCenter（Pet 3.0 角色 B，specs/smart-pet-center-ui.md）。
 * 门面（冻结接口 §5）：mount(sectionEl) / sync(sectionEl) / setTab("manage"|"preview"|"settings") / getTab() /
 * stopPreview() / dispose()。分区静态骨架在 06 分片（Tab 条、管理 pane 的「我的宠物」卡与经典伙伴卡、
 * 预览 pane 的舞台与姿态按钮）；本分片提供互动设置 pane 的 HTML（zuPetCenterSettingsHtml，06 经 typeof
 * 守卫调用）与全部行为：Tab 状态机（渲染端内存态，不写 localStorage）、列表搜索/筛选/分页（缩略图只挂
 * 当前页——petLibDrawThumbs 经 __zuPet3Paged 包装按页过滤 pkgs）、行尾「更多」菜单（zuPetMenu）、
 * 单宠预览（阵容内隐藏其余 actor；未上场素材静态首帧 + 标注）、互动设置的展示控件回填（控件搬出
 * .zu-pet-card 后 zuPetLibSyncPanel 不再覆盖，这里按同款逻辑回填并复用 petLibCtlInput/Change）与
 * 行为配置行（zuPetBhv cfg/setCfg/onCfg，flat 点路径；门面缺失一律禁用 + 「该能力需更新主进程后可用」）。
 * 顶层零副作用：只 var/function；跨分片引用调用时解析 + typeof 守卫（VM 切片沙箱缺兄弟分片不报错）。
 * boot（zuPetCenterBoot，12 分片随首个实例幂等启动）订阅 zuPetClient 推送重 sync；stale 代自清。
 * 宿主颜色一律语义 Token 包装；文案经 L()；转义经 petLibEsc；本分片不触碰 05-pixel-mascot.js（右键
 * 事件接菜单是角色 C 第二轮的工作）。 */
var zuPetCenterTab = "manage";     /* 渲染端内存态（裁决 B1）：默认 manage；进入分区/全新打开重置（09） */
var zuPetCenterPage = 0;           /* 列表当前页（0 起） */
var zuPetCenterQuery = "";         /* 搜索词（名称/ID 子串，不区分大小写） */
var zuPetCenterFilter = "all";     /* all|active|rest|v1|v2 */
var zuPetCenterSolo = "";          /* 预览 solo：""=当前阵容；"native:g…" 或库包键 */
var zuPetCenterSec = null;         /* 最近一次 sync 的 mascot 分区元素 */
var zuPetCenterUnsub = null;       /* zuPetClient 订阅退订 */
var zuPetCenterObs = null;         /* solo 期间预览舞台 childList 观察器（阵容重建后重应用过滤） */
var zuPetCenterObsStage = null;
var zuPetCenterCfgUn = null;       /* zuPetBhv.onCfg 退订 */
var zuPetCenterStaticAd = null;    /* 未上场素材静态预览 adapter（离开即 dispose） */
var zuPetCenterPeekTimer = 0;      /* 「发送测试通知」让位计时（0=没在让位） */
var zuPetCenterPeekPanel = null;   /* 让位期间被临时隐藏的设置面板 / 遮罩 */
var zuPetCenterPeekBackdrop = null;
/* 「聊天模型」下拉的可用模型白名单缓存（v593）：list=最近一次成功列表；at=取到时刻；loading=在途；
 * serial=代际（dispose 递增，迟到回执丢弃）；failed=最近一次失败；unavailable=主进程没有这个能力；nextAt=失败后的退避时刻；
 * chatOk=聊天能力就绪（caps.chat.supported，每拍现读） */
var zuPetCenterModels = { list: null, at: 0, loading: false, serial: 0, failed: false, unavailable: false, nextAt: 0, chatOk: false };
var ZU_PET_CENTER_MODELS_TTL_MS = 5 * 60 * 1000;
var ZU_PET_CENTER_MODELS_RETRY_MS = 30 * 1000;
var ZU_PET_CENTER_PER_PAGE = 6;
/* 依赖关闭即禁用子控件（值保留，specs/smart-pet-center-ui.md §5）：子路径 → 依赖父路径 */
var ZU_PET_CENTER_DEPS = {
  "work.bubble": "work.enabled", "work.showTaskDetails": "work.enabled",
  "balance.lowThreshold": "balance.enabled", "balance.cooldownMin": "balance.enabled",
  "balance.sourceMode": "balance.enabled", "balance.fixedSourceKey": "balance.enabled",
  "notification.whenFocused": "notification.enabled", "notification.completion": "notification.enabled",
  "notification.goal": "notification.enabled", "notification.waiting": "notification.enabled",
  "notification.error": "notification.enabled", "notification.exhausted": "notification.enabled",
  "physics.preset": "physics.enabled", "physics.slingshot": "physics.enabled",
  "physics.collide": "physics.enabled", "physics.freeThrow": "physics.enabled", "physics.freeGravity": "physics.enabled",
  "sleep.dreamMin": "sleep.dreamEnabled", "sleep.dreamMax": "sleep.dreamEnabled", "sleep.poseSet": "sleep.dreamEnabled"
};
var ZU_PET_CENTER_POSE_ROWS = {
  idle: "idle", "idle-look": "idle", "idle-wave": "waving", "idle-laptop": "running",
  walk: "running-right", thinking: "running", typing: "running", building: "running", compacting: "running",
  music: "waving", conducting: "waving", happy: "review", peek: "waiting", notification: "waiting",
  error: "failed", sleeping: "idle", waking: "idle",
  "poke-left": "idle", "poke-right": "idle", tickle: "waving", angry: "failed",
  "drag": "waiting", squash: "idle", chaseDot: "running",
  glmCode: "running", chroma: "waving", dragonFlame: "failed",
  slashPlan: "running", slashLearnBulb: "waving", slashTeam: "waving"
};

/* ---------- 基础与守卫 ---------- */
function petCenterSecOf(el) {
  if (!el) return null;
  if (el.getAttribute && el.getAttribute("data-sec") === "mascot") return el;
  if (typeof el.querySelector === "function") { try { return el.querySelector(".zu-pet3-root") ? el : null; } catch (e) { return null; } }
  return null;
}
function petCenterRootOf(sec) {
  if (!sec || typeof sec.querySelector !== "function") return null;
  try { return sec.querySelector(".zu-pet3-root"); } catch (e) { return null; }
}
function petCenterBhv() { return typeof zuPetBhv !== "undefined" && zuPetBhv ? zuPetBhv : null; }
function petCenterFacadeMissing() {
  return L("该能力需更新主进程后可用", "This capability needs a newer ZCode main process.");
}
function petCenterCfgWait() {
  return L("等待行为配置加载…", "Waiting for the behavior config…");
}
function petCenterLibState() {
  if (typeof petLibState !== "function") return null;
  try { return petLibState(); } catch (e) { return null; }
}
function petCenterClearChildren(el) {
  if (!el) return;
  // el.children 是 HTMLCollection（有 length/下标，没有数组方法）：先转成静态数组再遍历。直接 .slice()
  // 在真实 DOM 里抛 TypeError；迷你 DOM 夹具把 children 做成数组，测不出（v590 真机：「预览对象」下拉恒空）
  var cs = el.children ? Array.prototype.slice.call(el.children) : [];
  for (var i = 0; i < cs.length; i++) { try { if (cs[i] && cs[i].remove) cs[i].remove(); } catch (e) { } }
  try { el.textContent = ""; } catch (e2) { }
}
function petCenterPkgName(st, key) {
  var pkgs = (st && st.packages) || [];
  for (var i = 0; i < pkgs.length; i++) {
    if (pkgs[i] && pkgs[i].key === key) return pkgs[i].displayName || pkgs[i].id || key;
  }
  return key;
}
function petCenterPathGet(docObj, path) {
  var cur = docObj;
  if (!cur || !path) return undefined;
  var parts = String(path).split(".");
  for (var i = 0; i < parts.length; i++) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[parts[i]];
  }
  return cur;
}

/* ---------- 互动设置 pane 的 HTML（06 分片 buildPanel 经 typeof 守卫调用；文案随语言重建） ---------- */
function zuPetCenterSettingsHtml() {
  var h = "";
  /* 显示与位置：控件类名保持旧锚点（.zu-pet-seg-btn/.zu-pet-range/.zu-pet-val/.zu-pet-chk/.zu-pet-reset/
   * .zu-mascot-habitat-enable），petLibPanelClick 的面板级委托与 petLibCtlInput/Change 原样生效 */
  h += '<div class="zu-settings-card zu-pet3-scard">' +
    '<div class="zu-pet3-sec"><strong>' + L("显示与位置", "Display & placement") + '</strong></div><div class="zu-pet-ctl">' +
    '<div class="zu-pet-ctl-row"><span>' + L("停放位置", "Placement") + '</span><span class="zu-pet-seg">' +
    '<button type="button" class="zu-pet-seg-btn" data-placement="composer" aria-pressed="true">' + L("输入框舞台", "Composer stage") + '</button>' +
    '<button type="button" class="zu-pet-seg-btn" data-placement="free" aria-pressed="false">' + L("窗口内自由停放", "Free roaming in window") + '</button></span></div>' +
    '<label class="zu-pet-ctl-row"><span>' + L("尺寸", "Size") + '</span><input type="range" class="zu-pet-range" data-ctl="scale" min="50" max="150" step="5" value="100" aria-label="' + L("尺寸", "Size") + '"><span class="zu-pet-val">100%</span></label>' +
    '<label class="zu-pet-ctl-row"><span>' + L("显示昼夜像素摆件", "Day/night habitat prop") + '</span><input type="checkbox" class="zu-mascot-habitat-enable" checked></label>' +
    '<div class="zu-pet-ctl-row"><button type="button" class="zu-pet-reset">' + L("重置位置", "Reset placement") + '</button></div>' +
    '</div><div class="zu-pet3-hint" hidden></div></div>';
  /* 交互与提醒 */
  h += '<div class="zu-settings-card zu-pet3-scard">' +
    '<div class="zu-pet3-sec"><strong>' + L("交互与提醒", "Interaction & reminders") + '</strong></div><div class="zu-pet-ctl zu-pet3-rows">' +
    '<label class="zu-pet-ctl-row"><span>' + L("打招呼", "Greeting wave") + '</span><input type="checkbox" class="zu-pet-chk" data-ctl="hover" checked></label>' +
    '<label class="zu-pet-ctl-row"><span>' + L("环视", "Look around") + '</span><input type="checkbox" class="zu-pet-chk" data-ctl="look" checked><input type="range" class="zu-pet-range" data-ctl="radius" min="100" max="500" step="10" value="220" aria-label="' + L("环视半径", "Look radius") + '"><span class="zu-pet-val">220px</span></label>' +
    '<div class="zu-pet-looknote" hidden>' + L("环视仅 V2 图集可用。", "Look around needs a V2 spritesheet.") + '</div>' +
    petCenterBhvRow("work.enabled", "chk", L("工作状态与气泡", "Work status & bubbles"), L("跟随当前任务在伙伴头顶显示状态气泡。", "Show a status bubble above the pet during tasks."), true) +
    petCenterBhvRow("work.bubble", "chk", L("任务细节进气泡", "Task details in bubble"), L("气泡内附带当前任务的简短细节。", "Include brief task details in the bubble."), true) +
    petCenterBhvRow("balance.enabled", "chk", L("余额变化提醒", "Balance change alerts"), L("额度跨档时由伙伴提醒（不改额度来源）。", "Pets alert on quota tier changes (source unchanged)."), true) +
    petCenterBhvRow("balance.lowThreshold", "range", L("低余额阈值", "Low-balance threshold"), L("低于该百分比（1–95）按低余额处理。", "Percent (1–95) treated as low balance."), 20) +
    petCenterBhvRow("notification.enabled", "chk", L("系统通知", "System notifications"), L("任务完成/等待/异常时发系统通知，默认关。", "OS notifications for tasks; off by default."), false) +
    petCenterBhvRow("notification.goal", "chk", L("通知：Goal 状态", "Notify: goal updates"), "", true) +
    petCenterBhvRow("notification.waiting", "chk", L("通知：等待确认", "Notify: waiting"), "", true) +
    petCenterBhvRow("notification.error", "chk", L("通知：出错", "Notify: errors"), "", true) +
    petCenterBhvRow("notification.exhausted", "chk", L("通知：额度耗尽", "Notify: quota exhausted"), "", true) +
    '<div class="zu-pet3-inline"><span class="zu-pet3-notify-status" role="status"></span>' +
    '<select class="zu-pet3-notify-cat" aria-label="' + L("测试通知类别", "Test notification category") + '">' +
    '<option value="goal">' + L("Goal 状态", "Goal") + '</option><option value="waiting">' + L("等待确认", "Waiting") + '</option>' +
    '<option value="error">' + L("出错", "Error") + '</option><option value="exhausted">' + L("额度耗尽", "Exhausted") + '</option></select>' +
    '<button type="button" class="zu-pet3-notify-test">' + L("发送测试通知", "Send test notification") + '</button>' +
    '<span class="zu-pet3-notify-status zu-pet3-notify-result" role="status" aria-live="polite"></span></div>' +
    petCenterBhvRow("whisper.mode", "sel", L("本地碎碎念", "Local whispers"), L("安静/普通/活泼/自定义；不上网。", "Quiet/normal/lively/custom; offline."), "normal") +
    petCenterBhvRow("whisper.autoAI", "chk", L("AI 自动碎碎念", "AI auto whispers"), L("用模型生成碎碎念，默认关。", "Model-generated whispers; off by default."), false) +
    petCenterBhvRow("whisper.dailyMax", "range", L("AI 碎碎念日上限", "Daily AI whisper cap"), L("每天至多次数（0–500），开启「AI 自动碎碎念」后生效。", "Max per day (0–500); applies once AI auto whispers is on."), 20) +
    '</div><div class="zu-pet3-hint" hidden></div></div>';
  /* 高级配置：低频子项折叠（details） */
  h += '<div class="zu-settings-card zu-pet3-scard">' +
    '<div class="zu-pet3-sec"><strong>' + L("高级配置", "Advanced") + '</strong></div>' +
    '<details class="zu-pet3-det"><summary>' + L("物理手感与碰撞", "Physics feel & collisions") + '</summary><div class="zu-pet3-detbody">' +
    petCenterBhvRow("physics.enabled", "chk", L("物理互动效果", "Physics effects"), L("弹簧拖拽、碰撞与挤压（弹幕/弹弓）。", "Springy drag, collisions and squash."), true) +
    petCenterBhvRow("physics.preset", "sel", L("物理预设", "Physics preset"), L("稳重 / Q弹 / 欢乐。", "Steady / bouncy / playful."), "bouncy") +
    petCenterBhvRow("physics.slingshot", "chk", L("弹弓甩出", "Slingshot flick"), "", true) +
    petCenterBhvRow("physics.collide", "chk", L("伙伴间碰撞", "Pet collisions"), "", true) +
    petCenterBhvRow("physics.freeThrow", "chk", L("自由停放甩抛", "Free-mode throw"), L("默认关：自由停放默认不甩抛。", "Off by default: free placement does not throw."), false) +
    petCenterBhvRow("physics.freeGravity", "chk", L("自由停放重力", "Free-mode gravity"), L("默认关。", "Off by default."), false) +
    '</div></details>' +
    '<details class="zu-pet3-det"><summary>' + L("聊天与人设", "Chat & persona") + '</summary><div class="zu-pet3-detbody">' +
    '<div class="zu-pet3-chat-status" role="status"></div>' +
    petCenterModelRow() +
    petCenterBhvRow("chat.historyRounds", "range", L("携带历史轮数", "History rounds"), L("0–20 轮。", "0–20 rounds."), 6) +
    petCenterBhvRow("chat.outputLimit", "range", L("输出预算", "Output budget"), L("64–1024 token。", "64–1024 tokens."), 512) +
    '</div></details>' +
    '<details class="zu-pet3-det"><summary>' + L("天气与隐私", "Weather & privacy") + '</summary><div class="zu-pet3-detbody">' +
    /* F 的 zuPetEnv.mountSettings 挂载点（集成裁决）：分片在场即挂完整天气隐私面板——城市输入、同名候选消歧、
       Open-Meteo 署名（CC BY 4.0 要求）、撤销同意。下方回退行只在 F 缺席的旧构建/夹具里显示：同一组键不出两套控件 */
    '<div class="zu-pet3-env-host"></div>' +
    petCenterBhvRow("weather.chatContextConsent", "chk", L("聊天背景附带天气", "Weather as chat context"), L("仅在已查询且未过期时附带城市级天气；需先开启天气查询授权。", "Fresh city-level weather only; enable weather query consent first."), false) +
    '<div class="zu-pet3-env-fallback">' +
    petCenterBhvRow("weather.mode", "sel", L("定位方式", "Location mode"), L("手动城市或 IP 粗定位（IP 默认关）。", "Manual city or coarse IP (IP off by default)."), "manual") +
    '<div class="zu-pet3-inline"><span class="zu-pet3-env-status" role="status"></span>' +
    '<button type="button" class="zu-pet3-env-query">' + L("查询天气", "Query weather") + '</button></div>' +
    petCenterBhvRow("weather.lookupConsent", "chk", L("天气查询授权", "Weather query consent"), L("撤销即清缓存并取消在途查询。", "Revoking clears cache and cancels in-flight queries."), false) +
    petCenterBhvRow("weather.ipConsent", "chk", L("IP 粗定位授权", "Coarse IP consent"), "", false) +
    '</div></div></details>' +
    '<details class="zu-pet3-det"><summary>' + L("睡眠与梦话", "Sleep & dreams") + '</summary><div class="zu-pet3-detbody">' +
    petCenterBhvRow("sleep.dreamEnabled", "chk", L("梦话", "Dream talk"), L("主动睡眠时的安静气泡，默认开。", "Quiet bubbles while sleeping; on by default."), true) +
    petCenterBhvRow("sleep.dreamMin", "range", L("梦话最短间隔", "Dream min interval"), L("分钟（5–120）。", "Minutes (5–120)."), 15) +
    petCenterBhvRow("sleep.dreamMax", "range", L("梦话最长间隔", "Dream max interval"), L("分钟（10–180）。", "Minutes (10–180)."), 30) +
    petCenterBhvRow("sleep.poseSet", "sel", L("睡姿组", "Sleep pose set"), L("随机 / 蹲睡 / 趴睡。", "Random / crouch / prone."), "random") +
    '</div></details>' +
    '<div class="zu-pet3-hint" hidden></div></div>';
  return h;
}
function petCenterBhvRow(path, kind, title, note, dft) {
  var attr = ' data-bcfg="' + petCenterEscAttr(path) + '"';
  var ctl;
  if (kind === "chk") ctl = '<input type="checkbox" class="zu-pet3-chk"' + attr + (dft === true ? " checked" : "") + ' aria-label="' + petCenterEscAttr(title) + '">';
  else if (kind === "sel") ctl = '<select class="zu-pet3-sel"' + attr + ' aria-label="' + petCenterEscAttr(title) + '"></select>';
  else ctl = '<input type="range" class="zu-pet3-range"' + attr + ' aria-label="' + petCenterEscAttr(title) + '">';
  var n = note ? '<em>' + petCenterEscHtml(note) + '</em>' : "";
  /* 数值滑块行带实时读数（拖动时就看得到现在是多少） */
  var ttl = kind === "range" ? '<span class="zu-pet3-t"><b class="zu-pet3-val"></b>' + petCenterEscHtml(title) + '</span>' : petCenterEscHtml(title);
  return '<label class="zu-pet3-row">' + ctl + '<span>' + ttl + n + '</span></label>';
}
/* 「聊天模型」一个下拉（v593，specs/smart-pet-center-ui.md §5）：第一项跟随当前模型，其后按供应商分组列出主进程
 * 白名单里的全部可用模型。不带 data-bcfg——选项异步到达，回填与写回都是 chat.mode / providerId / modelId
 * 三键联动，不走通用 sel 的单路径回填。提示行 .zu-pet3-modelsel-note 随状态换文案（petCenterSyncModelSel）。 */
function petCenterModelRow() {
  var title = L("聊天模型", "Chat model");
  return '<label class="zu-pet3-row"><select class="zu-pet3-modelsel" aria-label="' + petCenterEscAttr(title) + '"></select><span>' + petCenterEscHtml(title) +
    '<em class="zu-pet3-modelsel-note"></em></span></label>';
}
/* 转义小 helper：petLibEsc 走 gt/quote；这里统一 gt+quote（属性位），纯文本位 gt 也无害 */
function petCenterEscHtml(v) { return typeof petLibEsc === "function" ? petLibEsc(v, { gt: true }) : String(v == null ? "" : v); }
function petCenterEscAttr(v) { return typeof petLibEsc === "function" ? petLibEsc(v, { gt: true, quote: true }) : String(v == null ? "" : v); }

/* ---------- Tab 状态机 ---------- */
function petCenterApplyTab() {
  var sec = zuPetCenterSec;
  var root = petCenterRootOf(sec);
  if (!root) return;
  var panes = root.querySelectorAll(".zu-pet3-pane");
  for (var i = 0; i < panes.length; i++) {
    panes[i].hidden = panes[i].getAttribute("data-pane") !== zuPetCenterTab;
  }
  var tabs = root.querySelectorAll(".zu-pet3-tab");
  for (var t = 0; t < tabs.length; t++) {
    tabs[t].setAttribute("aria-selected", tabs[t].getAttribute("data-pane") === zuPetCenterTab ? "true" : "false");
  }
}
function petCenterStartPreview() {
  var sec = zuPetCenterSec;
  var stage = sec && typeof sec.querySelector === "function" ? sec.querySelector(".zu-mascot-preview-stage") : null;
  if (stage && typeof zuMascotMountPreview === "function") {
    try { zuMascotMountPreview(stage); } catch (e) { }
  }
  petCenterSoloApply();
}
/* 离开预览/关闭设置/隐藏/语言重建/销毁的统一释放点：真实预览 + solo 观察器 + 静态 adapter + fixture 复位 */
function zuPetCenterStopPreview() {
  if (zuPetCenterObs) { try { zuPetCenterObs.disconnect(); } catch (e0) { } zuPetCenterObs = null; zuPetCenterObsStage = null; }
  if (zuPetCenterStaticAd) { try { if (zuPetCenterStaticAd.dispose) zuPetCenterStaticAd.dispose(); } catch (e1) { } zuPetCenterStaticAd = null; }
  if (typeof zuMascotStopPreview === "function") { try { zuMascotStopPreview(); } catch (e2) { } }
  if (typeof zuPetQuota !== "undefined" && zuPetQuota && typeof zuPetQuota.previewSet === "function") {
    try { zuPetQuota.previewSet(null); } catch (e3) { }
  }
  var bhv = petCenterBhv();
  if (bhv && typeof bhv.previewSet === "function") {
    try { bhv.previewSet({ sleepPhase: null, bubbleKind: null, bubbleText: null }); } catch (e4) { }
  }
  zuPetCenterPeekEnd(false);
}

/* ---------- 发送测试通知：结果反馈 + 伙伴演出 + 设置弹框临时让位（specs/smart-pet-center-ui.md §5，v591） ---------- */
/* 测试通知是主进程直发的系统通知（屏幕右上角）；设置页这侧要让用户「看得见、知道结果」。 */
var ZU_PET_CENTER_NOTIFY_SAMPLE = {   // 类别 → 与真实事件同款的气泡种类 / 文案 / 语义动作
  goal: { kind: "success", zh: "搞定！", en: "Done!", anim: "success", animKind: "success", ttlMs: 10000 },
  waiting: { kind: "waiting", zh: "在等你确认…", en: "Waiting for your approval…", anim: "waiting", animKind: "waiting", ttlMs: 8000 },
  error: { kind: "error", zh: "这轮出错了", en: "This turn failed", anim: "error", animKind: "error", ttlMs: 10000 },
  exhausted: { kind: "lowQuota", zh: "额度耗尽了", en: "Quota exhausted", anim: "balance-empty", animKind: "lowQuota", ttlMs: 8000 }
};
function petCenterNotifySample(cat) {
  return Object.prototype.hasOwnProperty.call(ZU_PET_CENTER_NOTIFY_SAMPLE, cat) ? ZU_PET_CENTER_NOTIFY_SAMPLE[cat] : ZU_PET_CENTER_NOTIFY_SAMPLE.goal;
}
function petCenterNotifyResult(root, text) {
  var el = root ? root.querySelector(".zu-pet3-notify-result") : null;
  if (el) el.textContent = text || "";
}
/* 主舞台的伙伴演出同款气泡与动作；气泡一律带显式 TTL（waiting 种类缺省不过期）与独立合并键，不与真实事件的气泡合并 */
function petCenterNotifyPerform(cat) {
  var bhv = petCenterBhv();
  var rec = null;
  try { if (typeof zuPetQuotaStageOf === "function") rec = zuPetQuotaStageOf(); } catch (e) { }
  if (!bhv || !rec || typeof bhv.say !== "function") return false;
  var smp = petCenterNotifySample(cat);
  var handle = null;
  try { handle = bhv.say(rec, null, smp.kind, L(smp.zh, smp.en), { ttlMs: smp.ttlMs, mergeKey: "notify-test:" + cat }); } catch (eS) { }
  if (handle && typeof bhv.requestAnim === "function") {
    try { bhv.requestAnim(rec, null, smp.anim, 4000, { kind: smp.animKind }); } catch (eA) { }
  }
  return !!handle;
}
/* 结束让位：清计时、摘类；focusBack=到点收场时把焦点还给测试按钮（visibility:hidden 期间浏览器会把焦点丢给 body） */
function zuPetCenterPeekEnd(focusBack) {
  if (zuPetCenterPeekTimer) { try { clearTimeout(zuPetCenterPeekTimer); } catch (e) { } zuPetCenterPeekTimer = 0; }
  var panel = zuPetCenterPeekPanel, bd = zuPetCenterPeekBackdrop;
  zuPetCenterPeekPanel = null;
  zuPetCenterPeekBackdrop = null;
  if (!panel && !bd) return;
  if (typeof stale === "function" && stale()) return;
  if (panel) { try { panel.classList.remove("zu-pet3-peek"); } catch (e2) { } }
  if (bd) { try { bd.classList.remove("zu-pet3-peek"); } catch (e3) { } }
  if (focusBack && panel && panel.classList.contains("open")) {
    var btn = panel.querySelector(".zu-pet3-notify-test");
    if (btn && !btn.disabled) { try { btn.focus(); } catch (e4) { } }
  }
}
/* 面板保持打开态、只加 visibility:hidden 的 .zu-pet3-peek：分区 / Tab / 滚动位置都不动，摘类即原样回来 */
function petCenterPeekStart(panel) {
  zuPetCenterPeekEnd(false);
  var bd = null;
  try {
    var bds = document.querySelectorAll(".zu-settings-backdrop");   // 遮罩是每 document 一个的懒建单例（zuSettingsCoord）
    for (var i = 0; i < bds.length; i++) if (bds[i].classList && bds[i].classList.contains("open")) { bd = bds[i]; break; }
  } catch (e) { }
  zuPetCenterPeekPanel = panel;
  zuPetCenterPeekBackdrop = bd;
  try { panel.classList.add("zu-pet3-peek"); if (bd) bd.classList.add("zu-pet3-peek"); } catch (e2) { }
  zuPetCenterPeekTimer = setTimeout(function () { zuPetCenterPeekTimer = 0; zuPetCenterPeekEnd(true); }, 4000);
}
/* 回执 → 文案。只按回执形状说话：ok:true 且 shown:true 才算发出去了；shown:false 是系统没显示（通知样式 / 专注模式） */
function petCenterNotifyReplyText(res) {
  if (res && typeof res === "object" && res.ok === true) {
    if (res.shown === true) return L("已发送 · 请看屏幕右上角的系统通知", "Sent · check the system notification at the top-right of your screen");
    return L("系统没有显示这条通知：请到「系统设置 › 通知」检查 ZCode 的通知样式，并确认没有开专注模式。", "The system did not display it: check ZCode under System Settings › Notifications, and make sure Focus is off.");
  }
  if (res && res.error === "unsupported") return L("当前环境不支持系统通知。", "System notifications are not supported here.");
  if (res && res.error === "unavailable") return petCenterFacadeMissing();
  return L("没有收到回执，请重试。", "No reply came back; please try again.");
}

/* ---------- 列表：搜索/筛选/分页（缩略图只挂当前页） ---------- */
function petCenterPkgsFiltered(st) {
  var pkgs = (st && st.packages) || [];
  var cfg = st && st.config;
  var enabled = (cfg && cfg.enabledCustomIds) || [];
  var q = zuPetCenterQuery.toLowerCase();
  var out = [];
  for (var i = 0; i < pkgs.length; i++) {
    var p = pkgs[i];
    if (!p || !p.key) continue;
    var on = enabled.indexOf(p.key) >= 0;
    if (zuPetCenterFilter === "active" && !on) continue;
    if (zuPetCenterFilter === "rest" && on) continue;
    if (zuPetCenterFilter === "v1" && p.format !== 1) continue;
    if (zuPetCenterFilter === "v2" && p.format !== 2) continue;
    if (q) {
      var name = String(p.displayName || p.id || "").toLowerCase();
      var key = String(p.key || "").toLowerCase();
      if (name.indexOf(q) < 0 && key.indexOf(q) < 0) continue;
    }
    out.push(p);
  }
  return out;
}
function petCenterPagePkgs(pkgs) {
  var filtered = petCenterPkgsFiltered(petCenterLibState());
  var start = zuPetCenterPage * ZU_PET_CENTER_PER_PAGE;
  var keys = {};
  for (var i = start; i < filtered.length && i < start + ZU_PET_CENTER_PER_PAGE; i++) keys[filtered[i].key] = true;
  var out = [];
  var src = pkgs || [];
  for (var j = 0; j < src.length; j++) {
    if (src[j] && keys[src[j].key]) out.push(src[j]);
  }
  return out;
}
/* 包装 petLibDrawThumbs（05-pet-library-ui，未在本分片可改区）：pkgs 先按当前页过滤再转调原实现，
 * 让「50 包也只挂当前页缩略图」成立；本分片缺席（旧代/切片沙箱）时原函数行为不变。 */
function petCenterWrapDrawThumbs() {
  if (typeof petLibDrawThumbs !== "function" || petLibDrawThumbs.__zuPet3Paged) return;
  var base = petLibDrawThumbs;
  var wrapped = function (card, pkgs) { return base(card, petCenterPagePkgs(pkgs)); };
  wrapped.__zuPet3Paged = true;
  petLibDrawThumbs = wrapped;
}
function petCenterRowDecorate(it, st) {
  var key = it.getAttribute("data-key");
  var acts = it.querySelectorAll(".zu-pet-act");
  for (var i = 0; i < acts.length; i++) {
    if (acts[i].getAttribute("data-act") === "remove") acts[i].hidden = true;   /* 移除收进「更多」菜单 */
  }
  var meta = it.querySelector(".zu-pet-meta");
  if (!meta) return;
  var name = meta.querySelector(".zu-pet-name");
  var disp = petCenterPkgName(st, key);
  if (name && typeof name.setAttribute === "function") name.setAttribute("title", disp);   /* 截断也保留完整可访问名 */
  var bhv = petCenterBhv();
  var primary = bhv && typeof bhv.cfg === "function" ? bhv.cfg() : null;
  primary = primary ? primary.primaryPetKey : null;
  var star = meta.querySelector(".zu-pet3-star");
  if (!star) {
    var doc = typeof document !== "undefined" ? document : null;
    if (!doc || !doc.createElement) return;
    star = doc.createElement("span");
    star.className = "zu-pet3-star";
    star.textContent = "★";
    star.setAttribute("aria-label", L("当前主伙伴", "Current primary pet"));
    meta.appendChild(star);
  }
  star.hidden = primary !== key;
  var more = it.querySelector(".zu-pet3-more");
  if (!more) {
    var doc2 = typeof document !== "undefined" ? document : null;
    if (!doc2 || !doc2.createElement) return;
    more = doc2.createElement("button");
    more.type = "button";
    more.className = "zu-pet3-more";
    more.textContent = "⋯";
    more.setAttribute("aria-label", L("更多操作", "More actions"));
    more.setAttribute("aria-haspopup", "true");
    it.appendChild(more);
    more.addEventListener("click", function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      petCenterRowMenu(key, more);
    });
  }
}
function petCenterApplyList(sec) {
  var card = sec && typeof sec.querySelector === "function" ? sec.querySelector(".zu-pet-card") : null;
  if (!card) return;
  var st = petCenterLibState();
  var list = card.querySelector(".zu-pet-list");
  if (!list || !st) return;
  list.classList.add("zu-pet3-listmode");
  var filtered = petCenterPkgsFiltered(st);
  var total = filtered.length;
  var maxPage = Math.max(0, Math.ceil(total / ZU_PET_CENTER_PER_PAGE) - 1);
  if (zuPetCenterPage > maxPage) zuPetCenterPage = maxPage;   /* 删除/过滤后钳页 */
  if (zuPetCenterPage < 0) zuPetCenterPage = 0;
  var start = zuPetCenterPage * ZU_PET_CENTER_PER_PAGE;
  var pageKeys = {};
  for (var i = start; i < total && i < start + ZU_PET_CENTER_PER_PAGE; i++) pageKeys[filtered[i].key] = true;
  var items = list.querySelectorAll(".zu-pet-item");
  for (var v = 0; v < items.length; v++) {
    var it = items[v];
    var vis = !!pageKeys[it.getAttribute("data-key")];
    it.hidden = !vis;
    if (vis) petCenterRowDecorate(it, st);
  }
  var fe = card.querySelector(".zu-pet3-filtered-empty");
  if (fe) fe.hidden = !(((st.packages || []).length > 0) && total === 0);
  var pager = card.querySelector(".zu-pet3-pager");
  if (pager) {
    var pages = maxPage + 1;
    pager.hidden = pages <= 1;
    var info = pager.querySelector(".zu-pet3-pageinfo");
    if (info) info.textContent = L("第 " + (zuPetCenterPage + 1) + " / " + pages + " 页 · 共 " + total + " 只", "Page " + (zuPetCenterPage + 1) + " / " + pages + " · " + total + " pets");
    var prev = pager.querySelector(".zu-pet3-pg-prev");
    var next = pager.querySelector(".zu-pet3-pg-next");
    if (prev) prev.disabled = zuPetCenterPage <= 0;
    if (next) next.disabled = zuPetCenterPage >= maxPage;
  }
  if (typeof petLibDrawThumbs === "function") {
    try { petLibDrawThumbs(card, st.packages || []); } catch (eT) { }   /* 包装内按当前页过滤：只为可见页取素材 */
  }
}

/* ---------- 行「更多」菜单（zuPetMenu） ---------- */
function petCenterRowSubtitle(key) {
  var bhv = petCenterBhv();
  var st = petCenterLibState();
  var on = false;
  var cfg = st && st.config;
  var enabled = (cfg && cfg.enabledCustomIds) || [];
  on = enabled.indexOf(key) >= 0;
  var state = on ? L("上场中", "Active") : L("休息中", "Resting");
  if (bhv && typeof bhv.sleepState === "function") {
    try { if (bhv.sleepState(key) !== "awake") state = L("睡觉中", "Sleeping"); } catch (e) { }
  }
  var primary = bhv && typeof bhv.cfg === "function" ? bhv.cfg() : null;
  if (primary && primary.primaryPetKey === key) state = L("主伙伴 · ", "Primary · ") + state;
  return state;
}
function petCenterRowMenu(key, anchorEl) {
  if (typeof zuPetMenu === "undefined" || !zuPetMenu || typeof zuPetMenu.open !== "function") return;
  var st = petCenterLibState();
  var bhv = petCenterBhv();
  var missing = petCenterFacadeMissing();
  var rect = null;
  if (anchorEl && typeof anchorEl.getBoundingClientRect === "function") {
    try { rect = anchorEl.getBoundingClientRect(); } catch (eR) { rect = null; }
  }
  zuPetMenu.open({
    anchorRect: rect || { left: 8, top: 8, width: 0, height: 0 },
    title: petCenterPkgName(st, key),
    subtitle: petCenterRowSubtitle(key),
    items: [
      { id: "primary", label: L("设为主伙伴", "Set as primary pet"), disabled: !bhv, reason: missing },
      { id: "preview", label: L("单宠预览", "Preview this pet") },
      { id: "persona", label: L("角色人设", "Persona…"), disabled: !bhv, reason: missing },
      { id: "sleepset", label: L("睡姿配置", "Sleep pose…"), disabled: !bhv, reason: missing },
      { sep: true },
      { id: "detail", label: L("详情", "Details") },
      { id: "remove", label: L("移除", "Remove"), danger: true }
    ],
    onSelect: function (id) { petCenterRowAction(id, key, anchorEl); },
    opener: anchorEl || null
  });
}
function petCenterRowAction(id, key, anchorEl) {
  var bhv = petCenterBhv();
  if (id === "primary" && bhv && typeof bhv.setCfg === "function") {
    bhv.setCfg({ "primaryPetKey": key }, function () { petCenterResync(); });
  } else if (id === "preview") {
    zuPetCenterSolo = key;
    zuPetCenter.setTab("preview");
  } else if (id === "persona" && bhv) {
    petCenterPersonaDlg(key, anchorEl);
  } else if (id === "sleepset" && bhv) {
    petCenterSleepDlg(key, anchorEl);
  } else if (id === "detail") {
    petCenterDetailDlg(key, anchorEl);
  } else if (id === "remove" && typeof petLibRemoveAsk === "function") {
    petLibRemoveAsk(key);   /* 破坏操作复用既有 zuConfirm 通道 */
  }
}

/* ---------- 轻量对话框（详情 / 人设 / 睡姿）：body 级单例，关闭即摘 ----------
 * v626（每日巡检 WDA-100 / WDA-101）：
 * - Esc：根登记在 ZU_SET_CHILD_MODAL_SEL，设置面板自己的 Escape 处理因此整体让位——对话框在场期间挂 document
 *   捕获监听（IME 组字态不抢键；.zu-compact-dlg 确认框在上层时让位），关闭 / dispose / 旧代自清三处摘除。
 * - 初始焦点在根挂到文档之后才落（挂载前调 focus 不生效）；关闭时把焦点还给 opener。
 * - 用户发起的关闭（Esc / 点遮罩）先过 guard：人设草稿改过就先 zuConfirm；保存 / 清除 / 选项是显式动作，直接关。 */
var petCenterDlgEl = null;
var petCenterDlgOpener = null;    /* 打开它的元素（行尾「更多」按钮）：关闭时把焦点还回去 */
var petCenterDlgGuard = null;     /* 用户发起关闭前的守卫：返回 false = 先不关（已弹确认） */
var petCenterDlgEscFn = null;     /* document 捕获 keydown 句柄，仅对话框在场时存在 */
function petCenterDlgOffKey() {
  var fn = petCenterDlgEscFn;
  petCenterDlgEscFn = null;   /* 先清引用：替身环境里 removeEventListener 不生效时，残留监听也只空转 */
  if (!fn) return;
  try { document.removeEventListener("keydown", fn, true); } catch (e) { }
}
function petCenterCloseDlg(restoreFocus) {
  var el = petCenterDlgEl;
  var opener = petCenterDlgOpener;
  petCenterDlgEl = null;
  petCenterDlgOpener = null;
  petCenterDlgGuard = null;
  petCenterDlgOffKey();
  if (el) { try { if (el.parentElement) el.remove(); } catch (e) { } }
  /* 被直接当事件监听用时 restoreFocus 是事件对象（恒真）；只有单例重开显式传 false */
  if (restoreFocus === false || !opener) return;
  try { if (opener.isConnected === false) return; } catch (eC) { }   /* opener 已被重绘摘掉：不往脱离文档的元素上还焦点 */
  if (typeof opener.focus === "function") { try { opener.focus(); } catch (eF) { } }
}
function petCenterDlgDismiss() {
  var guard = petCenterDlgGuard;
  if (typeof guard === "function" && guard() === false) return;
  petCenterCloseDlg();
}
function petCenterDlgOnKey(e) {
  if (!e || (e.isComposing || e.keyCode === 229)) return;   /* 输入法组字中的 Esc 归输入法 */
  if (e.key !== "Escape" && e.keyCode !== 27) return;
  if (typeof stale === "function" && stale()) { petCenterCloseDlg(false); return; }   /* 热更旧代自清 */
  if (typeof petLibConfirmOpen === "function" && petLibConfirmOpen(document)) return;   /* 确认框在上层：Esc 归它 */
  if (e.preventDefault) e.preventDefault();
  if (e.stopPropagation) e.stopPropagation();
  petCenterDlgDismiss();
}
function petCenterOpenDlg(build, opener, guard) {
  var doc = typeof document !== "undefined" ? document : null;
  if (!doc || !doc.body) return;
  petCenterCloseDlg(false);   /* 单例：先关旧的（不回流焦点，焦点马上转进新对话框） */
  var root = doc.createElement("div");
  root.className = "zu-pet3-dlg";
  try { root.style.setProperty("-webkit-app-region", "no-drag"); } catch (eNd) { }
  var card = doc.createElement("div");
  card.className = "zu-pet3-dlgcard";
  root.appendChild(card);
  root.addEventListener("mousedown", function (ev) { if (ev.target === root) petCenterDlgDismiss(); });
  build(card, petCenterCloseDlg);
  petCenterDlgGuard = typeof guard === "function" ? guard : null;
  doc.body.appendChild(root);
  petCenterDlgEl = root;
  petCenterDlgOpener = opener || null;
  /* 初始焦点：挂到文档之后才落——详情 = ✕、人设 = textarea、睡姿 = 第一个选项 */
  var first = card.querySelector(".zu-pet3-dlgx") || card.querySelector(".zu-pet3-dlgta") || card.querySelector(".zu-pet3-dlgbtn");
  if (first && typeof first.focus === "function") { try { first.focus(); } catch (eF) { } }
  if (typeof doc.addEventListener === "function") {
    petCenterDlgEscFn = petCenterDlgOnKey;
    try { doc.addEventListener("keydown", petCenterDlgEscFn, true); } catch (eK) { petCenterDlgEscFn = null; }
  }
}
function petCenterKvRow(label, value) {
  var doc = typeof document !== "undefined" ? document : null;
  var kv = doc.createElement("div");
  kv.className = "zu-pet-lib-kv";
  var b = doc.createElement("b");
  b.textContent = label;
  var s = doc.createElement("span");
  s.textContent = value == null ? "" : String(value);
  kv.appendChild(b);
  kv.appendChild(s);
  return kv;
}
function petCenterDetailDlg(key, anchorEl) {
  petCenterOpenDlg(function (card, close) {
    var doc = typeof document !== "undefined" ? document : null;
    var st = petCenterLibState();
    var pkg = null;
    var pkgs = (st && st.packages) || [];
    for (var i = 0; i < pkgs.length; i++) if (pkgs[i] && pkgs[i].key === key) pkg = pkgs[i];
    var head = doc.createElement("div");
    head.className = "zu-pet3-dlghead";
    var t = doc.createElement("strong");
    t.textContent = L("宠物详情", "Pet details");
    var x = doc.createElement("button");
    x.type = "button";
    x.className = "zu-pet3-dlgx";
    x.setAttribute("aria-label", L("关闭", "Close"));
    x.textContent = "✕";
    x.addEventListener("click", close);
    head.appendChild(t);
    head.appendChild(x);
    card.appendChild(head);
    card.appendChild(petCenterKvRow("ID", key));
    if (pkg) {
      if (typeof petLibProviderLabel === "function") card.appendChild(petCenterKvRow(L("来源站点", "Provider"), petLibProviderLabel(pkg.provider)));
      card.appendChild(petCenterKvRow(L("名称", "Name"), pkg.displayName || pkg.id));
      if (pkg.author) card.appendChild(petCenterKvRow(L("作者", "Author"), pkg.author));
      if (typeof petLibFormatText === "function") card.appendChild(petCenterKvRow(L("格式", "Format"), petLibFormatText(pkg.format)));
      card.appendChild(petCenterKvRow(L("许可证", "License"), pkg.license || L("许可证未知", "License unknown")));
      if (pkg.atlas && pkg.atlas.bytes) card.appendChild(petCenterKvRow(L("大小", "Size"), (typeof petLibMib === "function" ? petLibMib(pkg.atlas.bytes) : "?") + " MiB"));
    }
  }, anchorEl);
}
function petCenterPersonaDlg(key, anchorEl) {
  var bhv = petCenterBhv();
  if (!bhv || typeof bhv.cfg !== "function" || typeof bhv.setCfg !== "function") return;
  var init = "";   /* 打开时已存的人设：草稿与它不同才算「改过」 */
  try { init = String(petCenterPathGet(bhv.cfg(), "pets." + key + ".persona") || ""); } catch (eV) { }
  var ta = null;
  petCenterOpenDlg(function (card, close) {
    var doc = typeof document !== "undefined" ? document : null;
    var st = petCenterLibState();
    var head = doc.createElement("div");
    head.className = "zu-pet3-dlghead";
    var t = doc.createElement("strong");
    t.textContent = L("角色人设 · ", "Persona · ") + petCenterPkgName(st, key);
    head.appendChild(t);
    card.appendChild(head);
    var note = doc.createElement("div");
    note.className = "zu-pet3-dlgnote";
    note.textContent = L("人设只随聊天请求发送（≤2000 字），不上传、不进日志。", "Sent only with chat requests (≤2000 chars); never uploaded or logged.");
    card.appendChild(note);
    ta = doc.createElement("textarea");
    ta.className = "zu-pet3-dlgta";
    ta.maxLength = 2000;
    ta.setAttribute("aria-label", L("角色人设", "Persona"));
    ta.value = init;
    card.appendChild(ta);
    var foot = doc.createElement("div");
    foot.className = "zu-pet3-dlgfoot";
    var clear = doc.createElement("button");
    clear.type = "button";
    clear.className = "zu-pet3-dlgbtn";
    clear.textContent = L("清除", "Clear");
    var save = doc.createElement("button");
    save.type = "button";
    save.className = "zu-pet3-dlgbtn zu-pet3-primary";
    save.textContent = L("保存", "Save");
    foot.appendChild(clear);
    foot.appendChild(save);
    card.appendChild(foot);
    save.addEventListener("click", function () {
      var patch = {};
      patch["pets." + key + ".persona"] = String(ta.value || "");
      bhv.setCfg(patch, function () { petCenterResync(); });
      close();
    });
    clear.addEventListener("click", function () {
      var patch0 = {};
      patch0["pets." + key + ".persona"] = "";
      bhv.setCfg(patch0, function () { petCenterResync(); });
      close();
    });
  }, anchorEl, function () {
    /* Esc / 点遮罩：草稿改过就先确认，不静默丢掉最多 2000 字的输入 */
    var dirty = !!ta && String(ta.value || "") !== init;
    if (!dirty) return true;
    if (typeof zuConfirm !== "function") return true;   /* 确认通道缺席：不困住用户 */
    zuConfirm(L("放弃未保存的人设？", "Discard unsaved persona?"),
      L("关闭后这次修改不会保留。", "Your edits will be lost if you close now."),
      L("放弃", "Discard"), function () { petCenterCloseDlg(); });
    return false;
  });
}
function petCenterSleepDlg(key, anchorEl) {
  var bhv = petCenterBhv();
  if (!bhv || typeof bhv.cfg !== "function" || typeof bhv.setCfg !== "function") return;
  petCenterOpenDlg(function (card, close) {
    var doc = typeof document !== "undefined" ? document : null;
    var st = petCenterLibState();
    var head = doc.createElement("div");
    head.className = "zu-pet3-dlghead";
    var t = doc.createElement("strong");
    t.textContent = L("睡姿配置 · ", "Sleep pose · ") + petCenterPkgName(st, key);
    head.appendChild(t);
    card.appendChild(head);
    var opts = [["default", L("默认", "Default")], ["crouch", L("蹲睡", "Crouch")], ["prone", L("趴睡", "Prone")]];
    for (var i = 0; i < opts.length; i++) {
      (function (o) {
        var b = doc.createElement("button");
        b.type = "button";
        b.className = "zu-pet3-dlgbtn";
        b.textContent = o[1];
        b.setAttribute("aria-pressed", String(petCenterPathGet(bhv.cfg(), "pets." + key + ".sleepSetId") || "default") === o[0] ? "true" : "false");
        b.addEventListener("click", function () {
          var patch = {};
          patch["pets." + key + ".sleepSetId"] = o[0];
          bhv.setCfg(patch, function () { petCenterResync(); });
          close();
        });
        card.appendChild(b);
      })(opts[i]);
    }
  }, anchorEl);
}

/* ---------- 预览 pane：solo 应用与 fixture ---------- */
/* 舞台 actor 的 data-species：原生 = 种类名（glm/cat/cowboy…），第三方 = 库包键；下拉的值是身份键
 * （native:g|c|k|d|w|m 或库包键）。两边不是同一套名字——拿阵容键直接比种类名，原生永远匹配不上
 * （v590 真机缺陷）。种类名 ↔ 键只用 05-pixel-mascot.js 的唯一映射表，本分片不另抄一份。 */
function petCenterNativeTable() {
  return typeof ZU_MASCOT_PETKEY_NATIVE !== "undefined" ? ZU_MASCOT_PETKEY_NATIVE : null;
}
function petCenterSpeciesHit(sp, want) {
  if (sp === want) return true;   // 第三方：data-species 就是库包键
  var tbl = petCenterNativeTable();
  var key = tbl && Object.prototype.hasOwnProperty.call(tbl, String(sp || "")) ? tbl[sp] : "";
  return !!key && (key === want || (want === "m" && /^m[0-2]?$/.test(key)));
}
/* 下拉里的原生键换成代表种类名（静态帧用它画；mini 组取表里排最前的一只）。 */
function petCenterNativeSpecies(want) {
  var tbl = petCenterNativeTable();
  if (!tbl) return want;
  for (var sp in tbl) if (Object.prototype.hasOwnProperty.call(tbl, sp) && petCenterSpeciesHit(sp, want)) return sp;
  return want;
}
function petCenterClearStatic(stage) {
  var notes = stage.querySelectorAll(".zu-pet3-solo-note");
  for (var i = 0; i < notes.length; i++) { try { notes[i].remove(); } catch (e) { } }
  var boxes = stage.querySelectorAll(".zu-pet3-solostatic");
  for (var j = 0; j < boxes.length; j++) { try { boxes[j].remove(); } catch (e2) { } }
  if (zuPetCenterStaticAd) { try { if (zuPetCenterStaticAd.dispose) zuPetCenterStaticAd.dispose(); } catch (e3) { } zuPetCenterStaticAd = null; }
}
function petCenterObserveStage(stage) {
  if (zuPetCenterObsStage === stage && zuPetCenterObs) return;
  if (zuPetCenterObs) { try { zuPetCenterObs.disconnect(); } catch (e0) { } zuPetCenterObs = null; }
  if (typeof MutationObserver !== "function") return;
  zuPetCenterObsStage = stage;
  try {
    zuPetCenterObs = new MutationObserver(function () {
      var st = zuPetCenterObsStage;
      if (!st || st.isConnected === false) { if (zuPetCenterObs) { try { zuPetCenterObs.disconnect(); } catch (e1) { } zuPetCenterObs = null; } return; }
      // 回调只走幂等的 petCenterSoloSync：不能清框再重建——那会改舞台子节点、再次触发本观察器，
      // 页面陷入死循环（v590 真机：选中未上场素材后渲染进程 100%+ CPU 卡死）
      petCenterSoloSync(st);
    });
    zuPetCenterObs.observe(stage, { childList: true });
  } catch (e2) { zuPetCenterObs = null; }
}
function petCenterStaticPreview(stage, solo, sec) {
  var doc = typeof document !== "undefined" ? document : null;
  if (!doc || !doc.createElement) return;
  var box = doc.createElement("div");
  box.className = "zu-pet3-solostatic";
  var note = doc.createElement("div");
  note.className = "zu-pet3-solo-note";
  note.textContent = L("静态帧预览 · 未上场素材", "Static-frame preview · not on stage");
  box.appendChild(note);
  stage.appendChild(box);   // 先挂上再取素材：loadAsset 命中缓存时同步回执，画布此刻必须已经在舞台里，否则回执里按「画布已不在」直接放弃
  var pose = petCenterCurrentPose(sec);
  if (solo.indexOf("native:") === 0 && typeof zuMascotDraw === "function") {
    var cv = doc.createElement("canvas");
    cv.width = 72;
    cv.height = 56;
    cv.className = "zu-pet3-solocv";
    box.appendChild(cv);
    try {
      var g = cv.getContext ? cv.getContext("2d") : null;
      if (g) zuMascotDraw(g, petCenterNativeSpecies(solo.slice(7)), pose === "sleeping" ? "sleeping" : "idle", 0, {});
    } catch (eD) { }
  } else if (typeof zuPetCreateSpriteAdapter === "function") {
    var st = petCenterLibState();
    var pkgs = (st && st.packages) || [];
    var pkg = null;
    for (var i = 0; i < pkgs.length; i++) if (pkgs[i] && pkgs[i].key === solo) pkg = pkgs[i];
    var client = typeof petLibClient === "function" ? petLibClient() : null;
    if (pkg && pkg.atlas && pkg.atlas.sha256 && client && typeof client.loadAsset === "function") {
      var cv2 = doc.createElement("canvas");
      cv2.width = 72;
      cv2.height = 78;
      cv2.className = "zu-pet3-solocv";
      box.appendChild(cv2);
      try {
        client.loadAsset(solo, pkg.atlas.sha256, function (res) {
          var blob = res && typeof res === "object" && typeof res.ok === "boolean" ? (res.ok ? res.blob : null) : res;
          if (!blob || !cv2.isConnected) return;
          try {
            var ad = zuPetCreateSpriteAdapter({ petKey: solo, sha256: pkg.atlas.sha256, asset: blob, version: pkg.format === 1 ? 1 : 2, pixelated: true,
              onReady: function (adp) {
                adp = adp || zuPetCenterStaticAd;
                if (!adp) return;
                if (zuPetCenterStaticAd !== adp && !zuPetCenterStaticAd) zuPetCenterStaticAd = adp;
                if (!cv2.isConnected || adp.disposed) { try { if (adp.dispose) adp.dispose(); } catch (eR) { } return; }
                var row = ZU_PET_CENTER_POSE_ROWS[pose] || "idle";
                try { if (adp.animator && adp.animator.enter) adp.animator.enter(row, 0, true); if (adp.frameAt) adp.frameAt(0); } catch (eF) { }
                var g2 = cv2.getContext ? cv2.getContext("2d") : null;
                try { if (g2 && adp.draw) adp.draw(g2, 0, 0); } catch (eDr) { }
              },
              onError: function (_c, adp2) { try { if (adp2 && adp2.dispose) adp2.dispose(); } catch (eE) { } if (zuPetCenterStaticAd === adp2) zuPetCenterStaticAd = null; } });
            if (ad) zuPetCenterStaticAd = ad;
          } catch (eA) { }
        });
      } catch (eL) { }
    }
  }
}
function petCenterCurrentPose(sec) {
  var root = petCenterRootOf(sec || zuPetCenterSec);
  if (!root) return "idle";
  var btns = root.querySelectorAll(".zu-mascot-pose-btn");
  for (var i = 0; i < btns.length; i++) {
    if (btns[i].getAttribute("aria-pressed") === "true") return btns[i].getAttribute("data-pose") || "idle";
  }
  return "idle";
}
/* solo 状态落到舞台：显隐过滤；目标不在阵容且还没有静态框时补建，目标已上场而静态框还在时撤掉。
 * 观察器回调也走这里：只在上述两种「状态与结构不一致」时才改舞台子节点，改完下一轮回调就不再动结构，不会自激。 */
function petCenterSoloSync(stage) {
  var sec = zuPetCenterSec;
  var want = zuPetCenterSolo ? (zuPetCenterSolo.indexOf("native:") === 0 ? zuPetCenterSolo.slice(7) : zuPetCenterSolo) : null;
  var actors = stage.querySelectorAll(".zu-mascot-actor");
  var found = false;
  for (var i = 0; i < actors.length; i++) {
    var hit = want != null && petCenterSpeciesHit(actors[i].getAttribute("data-species"), want);
    actors[i].hidden = want != null && !hit;
    if (hit) found = true;
  }
  if (want == null) return false;
  var hasBox = !!stage.querySelector(".zu-pet3-solostatic");
  if (!found && !hasBox) petCenterStaticPreview(stage, zuPetCenterSolo, sec);
  else if (found && hasBox) petCenterClearStatic(stage);
  return true;
}
function petCenterSoloApply() {
  var sec = zuPetCenterSec;
  var stage = sec && typeof sec.querySelector === "function" ? sec.querySelector(".zu-mascot-preview-stage") : null;
  if (!stage) return;
  petCenterClearStatic(stage);   // 选择变了（或进入预览 / 面板重 sync）：先清旧静态框，再按当前目标落一遍
  if (petCenterSoloSync(stage)) petCenterObserveStage(stage);
  else if (zuPetCenterObs) { try { zuPetCenterObs.disconnect(); } catch (e) { } zuPetCenterObs = null; zuPetCenterObsStage = null; }
}
function petCenterSyncPreview(sec) {
  var root = petCenterRootOf(sec);
  var sel = root ? root.querySelector(".zu-pet3-solo-sel") : null;
  if (sel) {
    petCenterClearChildren(sel);
    var doc = typeof document !== "undefined" ? document : null;
    if (doc && doc.createElement) {
      var mk = function (value, label) {
        var o = doc.createElement("option");
        o.value = value;
        o.textContent = label;
        return o;
      };
      sel.appendChild(mk("", L("当前阵容", "Current lineup")));
      var natives = [["native:g", L("GLM 小智", "GLM Xiaozhi")], ["native:c", L("Claude 蟹", "Claude Crab")], ["native:k", L("Gemini 猫", "Gemini Cat")], ["native:d", L("GPT 白龙", "GPT White Dragon")], ["native:w", L("DeepSeek 蓝鲸", "DeepSeek Whale")], ["native:m", L("迷你小蟹角", "Mini Crabs")]];
      for (var ni = 0; ni < natives.length; ni++) sel.appendChild(mk(natives[ni][0], natives[ni][1]));
      var st = petCenterLibState();
      var pkgs = (st && st.packages) || [];
      for (var pi = 0; pi < pkgs.length; pi++) {
        if (pkgs[pi] && pkgs[pi].key) sel.appendChild(mk(pkgs[pi].key, pkgs[pi].displayName || pkgs[pi].id));
      }
    }
    try { sel.value = zuPetCenterSolo; } catch (eV) { }
  }
  var bhv = petCenterBhv();
  var quotaOk = typeof zuPetQuota !== "undefined" && zuPetQuota;
  var fixtures = root ? root.querySelectorAll(".zu-pet3-sleep-btn") : [];
  for (var s = 0; s < fixtures.length; s++) fixtures[s].disabled = !bhv;
  var qRange = root ? root.querySelector(".zu-pet3-quota-range") : null;
  var qClear = root ? root.querySelector(".zu-pet3-quota-clear") : null;
  if (qRange) qRange.disabled = !quotaOk;
  if (qClear) qClear.disabled = !quotaOk;
  var bPlay = root ? root.querySelector(".zu-pet3-bubble-play") : null;
  var bSel = root ? root.querySelector(".zu-pet3-bubble-sel") : null;
  if (bPlay) bPlay.disabled = !bhv;
  if (bSel) bSel.disabled = !bhv;
  if (zuPetCenterTab === "preview") petCenterSoloApply();
}

/* ---------- 互动设置 pane：展示控件回填 + 行为配置 ---------- */
function petCenterSyncDisplay(sec) {
  var root = petCenterRootOf(sec);
  if (!root) return;
  var st = petCenterLibState();
  var cfg = (st && st.config) || {};
  var pkgs = (st && st.packages) || [];
  var enabled = cfg.enabledCustomIds || [];
  var anyV2 = false;
  for (var i = 0; i < pkgs.length; i++) if (pkgs[i] && pkgs[i].format === 2 && enabled.indexOf(pkgs[i].key) >= 0) anyV2 = true;
  var segs = root.querySelectorAll(".zu-pet-seg-btn");
  var curPl = cfg.placement === "free" ? "free" : "composer";
  for (var s = 0; s < segs.length; s++) {
    segs[s].setAttribute("aria-pressed", segs[s].getAttribute("data-placement") === curPl ? "true" : "false");
  }
  var scale = cfg.scalePercent;
  if (!(scale >= 50 && scale <= 150)) scale = 100;
  var radius = cfg.radius;
  if (!(radius >= 100 && radius <= 500)) radius = 220;
  var ranges = root.querySelectorAll(".zu-pet-range");
  var vals = root.querySelectorAll(".zu-pet-val");
  var scaleVal = vals.length ? vals[0] : null;
  var radiusVal = vals.length > 1 ? vals[1] : null;
  for (var r = 0; r < ranges.length; r++) {
    var ctl = ranges[r].getAttribute("data-ctl");
    if (ctl === "scale") {
      if (ranges[r].value !== String(scale)) ranges[r].value = String(scale);
      if (scaleVal) scaleVal.textContent = scale + "%";
    } else if (ctl === "radius") {
      if (ranges[r].value !== String(radius)) ranges[r].value = String(radius);
      ranges[r].disabled = !anyV2;
      if (radiusVal) radiusVal.textContent = radius + "px";
    }
  }
  var chks = root.querySelectorAll(".zu-pet-chk");
  for (var h = 0; h < chks.length; h++) {
    var ck = chks[h].getAttribute("data-ctl");
    if (ck === "hover") chks[h].checked = cfg.hoverEnabled !== false;
    else if (ck === "look") { chks[h].checked = cfg.lookEnabled !== false; chks[h].disabled = !anyV2; }
  }
  var looknote = root.querySelector(".zu-pet-looknote");
  if (looknote) looknote.hidden = anyV2;
  var hab = root.querySelector(".zu-mascot-habitat-enable");
  if (hab) hab.checked = (typeof state === "object" && state && state.mascotHabitat !== 0);
}
function petCenterPathOn(docObj, path) {
  var v = petCenterPathGet(docObj, path);
  return v === true;
}
function petCenterSyncBhv(sec) {
  var root = petCenterRootOf(sec);
  if (!root) return;
  var bhv = petCenterBhv();
  var docObj = null;
  if (bhv && typeof bhv.cfg === "function") { try { docObj = bhv.cfg(); } catch (eC) { docObj = null; } }
  var chks = root.querySelectorAll(".zu-pet3-chk");
  var sels = root.querySelectorAll(".zu-pet3-sel");
  var ranges = root.querySelectorAll(".zu-pet3-range");
  var i;
  for (i = 0; i < chks.length; i++) petCenterSyncBhvCtl(chks[i], docObj, "chk");
  for (i = 0; i < sels.length; i++) petCenterSyncBhvCtl(sels[i], docObj, "sel");
  for (i = 0; i < ranges.length; i++) petCenterSyncBhvCtl(ranges[i], docObj, "range");
  petCenterModelsEnsure(bhv);
  petCenterSyncModelSel(root, bhv, docObj);
  /* 门面缺失/等待加载的中性提示（每卡一条；夹具种子缺节点时就地补） */
  var pane = root.querySelector(".zu-pet3-paneset") || root;
  var missing = !bhv || docObj == null;
  var hints = pane.querySelectorAll(".zu-pet3-hint");
  if (!hints.length && typeof document !== "undefined" && document && document.createElement) {
    var hint = document.createElement("div");
    hint.className = "zu-pet3-hint";
    pane.appendChild(hint);
    hints = pane.querySelectorAll(".zu-pet3-hint");
  }
  for (var h = 0; h < hints.length; h++) {
    hints[h].textContent = !bhv ? petCenterFacadeMissing() : (missing ? petCenterCfgWait() : "");
    hints[h].hidden = !missing;
  }
  petCenterSyncNotify(root, bhv);
  petCenterSyncEnv(root, bhv);
  petCenterSyncChat(root, bhv);
  /* onCfg 订阅（每代一条）：主进程 bhv 帧到达后重回填 */
  if (bhv && typeof bhv.onCfg === "function" && !zuPetCenterCfgUn) {
    try {
      zuPetCenterCfgUn = bhv.onCfg(function () { petCenterResync(); });
    } catch (eO) { zuPetCenterCfgUn = null; }
  } else if (!bhv && zuPetCenterCfgUn) {
    try { zuPetCenterCfgUn(); } catch (eU) { }
    zuPetCenterCfgUn = null;
  }
}
/* 数值滑块的 min/max 跟渲染端 schema（05-pet-config-core 的 ZU_PET_CFG_UI），不手抄：<input type=range> 缺省 0–100，
 * 「输出预算 64–1024」「AI 碎碎念日上限 0–500」这类滑块不设上下界就够不到合法值。schema 缺席时按浏览器缺省 0–100。 */
function petCenterRangeBounds(el, path) {
  var sc = typeof ZU_PET_CFG_UI !== "undefined" && ZU_PET_CFG_UI ? ZU_PET_CFG_UI[path] : null;
  var lo = sc && typeof sc.min === "number" && isFinite(sc.min) ? sc.min : 0;
  var hi = sc && typeof sc.max === "number" && isFinite(sc.max) ? sc.max : 100;
  if (String(el.min) !== String(lo)) el.min = String(lo);
  if (String(el.max) !== String(hi)) el.max = String(hi);
}
function petCenterRangeVal(el) {
  if (!el || !el.parentNode || typeof el.parentNode.querySelector !== "function") return;
  var v = el.parentNode.querySelector(".zu-pet3-val");
  if (v) v.textContent = String(el.value);
}
function petCenterBhvInput(ev) {
  var el = ev && ev.target ? ev.target : null;
  if (el) petCenterRangeVal(el);
}
function petCenterSyncBhvCtl(el, docObj, kind) {
  if (!el) return;
  var path = el.getAttribute("data-bcfg");
  if (!path) return;
  var bhv = petCenterBhv();
  var dep = ZU_PET_CENTER_DEPS[path];
  var depOff = dep ? !petCenterPathOn(docObj, dep) : false;
  var unavailable = !bhv || docObj == null;
  el.disabled = unavailable || depOff;   /* 关闭依赖：禁用子控件，值保留 */
  if (docObj == null) return;
  var v = petCenterPathGet(docObj, path);
  if (kind === "chk") {
    el.checked = v === true;
  } else if (kind === "sel") {
    if (v != null && el.value !== String(v)) {
      /* 选项未渲染（静态 HTML 留空）时按需补 option */
      if (!el.children.length && typeof document !== "undefined" && document && document.createElement) {
        petCenterFillSel(el, path);
      }
      el.value = String(v);
    }
  } else {
    petCenterRangeBounds(el, path);   // 先界后值：value 超出 max 会被浏览器钳到旧上界
    if (typeof v === "number" && isFinite(v)) el.value = String(v);
    petCenterRangeVal(el);
  }
}
var ZU_PET_CENTER_SEL_OPTS = {
  "whisper.mode": [["quiet", "安静", "Quiet"], ["normal", "普通", "Normal"], ["lively", "活泼", "Lively"], ["custom", "自定义", "Custom"]],
  "physics.preset": [["steady", "稳重", "Steady"], ["bouncy", "Q弹", "Bouncy"], ["playful", "欢乐", "Playful"]],
  "weather.mode": [["manual", "手动城市", "Manual city"], ["ip", "IP 粗定位", "Coarse IP"]],
  "sleep.poseSet": [["random", "随机", "Random"], ["crouch", "蹲睡", "Crouch"], ["prone", "趴睡", "Prone"]]
};
function petCenterFillSel(el, path) {
  var opts = ZU_PET_CENTER_SEL_OPTS[path];
  if (!opts) return;
  var doc = typeof document !== "undefined" ? document : null;
  if (!doc || !doc.createElement) return;
  for (var i = 0; i < opts.length; i++) {
    var o = doc.createElement("option");
    o.value = opts[i][0];
    o.textContent = L(opts[i][1], opts[i][2]);
    el.appendChild(o);
  }
}
/* ---------- 「聊天模型」一个下拉：选项值 follow＝跟随当前模型，其余为 JSON [providerId, modelId] ---------- */
var ZU_PET_CENTER_MODEL_FOLLOW = "follow";
function petCenterModelKey(pid, mid) { return JSON.stringify([String(pid), String(mid)]); }
/* 列表 → 按供应商分组（首次出现的顺序）；组内只差大小写的重复写法只留先出现的（套餐模型的规范写法在前）。
 * 供应商名是用户配置里的上游数据，只进 textContent / label 属性，不拼 HTML。 */
function petCenterModelGroups(list) {
  var groups = [], byPid = Object.create(null);
  for (var i = 0; list && i < list.length; i++) {
    var m = list[i];
    if (!m || typeof m.providerId !== "string" || !m.providerId || typeof m.modelId !== "string" || !m.modelId) continue;
    var g = byPid[m.providerId];
    if (!g) {
      g = { providerId: m.providerId, name: typeof m.providerName === "string" ? m.providerName : "", models: [], seen: Object.create(null) };
      byPid[m.providerId] = g;
      groups.push(g);
    }
    var low = m.modelId.toLowerCase();
    if (g.seen[low]) continue;
    g.seen[low] = true;
    g.models.push(m.modelId);
  }
  return groups;
}
/* 已存的一对在分组里的规范写法（大小写不敏感）；不在返回 null */
function petCenterModelFind(groups, pid, mid) {
  var want = String(mid).toLowerCase();
  for (var i = 0; i < groups.length; i++) {
    if (groups[i].providerId !== pid) continue;
    for (var j = 0; j < groups[i].models.length; j++) if (groups[i].models[j].toLowerCase() === want) return groups[i].models[j];
  }
  return null;
}
/* 重建选项。签名（分组 + 已存但不在列表的一对 + 语言）不变就不碰 DOM——每次回填都重建会把用户正打开的原生菜单
 * 关掉。多于一个供应商时选项文字带供应商名（收起状态下也看得出是哪家的模型）；savedPair 是 mode=fixed 而不在
 * 列表里的那一对，原样留一组给它显示，不悄悄改写用户已存的配置。 */
function petCenterModelSelRender(el, groups, savedPair) {
  var doc = typeof document !== "undefined" ? document : null;
  if (!doc || !doc.createElement) return;
  var sig = JSON.stringify([groups, savedPair, L("zh", "en")]);
  if (el.__zuSig === sig) return;
  el.__zuSig = sig;
  petCenterClearChildren(el);
  var follow = doc.createElement("option");
  follow.value = ZU_PET_CENTER_MODEL_FOLLOW;
  follow.textContent = L("跟随当前模型", "Follow current model");
  el.appendChild(follow);
  var multi = groups.length > 1;
  for (var i = 0; i < groups.length; i++) {
    var g = groups[i], grp = doc.createElement("optgroup"), label = g.name || g.providerId;
    grp.setAttribute("label", label);
    for (var j = 0; j < g.models.length; j++) {
      var o = doc.createElement("option");
      o.value = petCenterModelKey(g.providerId, g.models[j]);
      o.textContent = multi ? g.models[j] + " · " + label : g.models[j];
      grp.appendChild(o);
    }
    el.appendChild(grp);
  }
  if (savedPair) {
    var sg = doc.createElement("optgroup");
    sg.setAttribute("label", L("已保存（不在可用列表）", "Saved (not in the available list)"));
    var so = doc.createElement("option");
    so.value = petCenterModelKey(savedPair[0], savedPair[1]);
    so.textContent = (savedPair[1] || "—") + (savedPair[0] ? " · " + savedPair[0] : "");
    sg.appendChild(so);
    el.appendChild(sg);
  }
}
function petCenterSyncModelSel(root, bhv, docObj) {
  var el = root.querySelector(".zu-pet3-modelsel");
  if (!el) return;
  var note = el.parentNode && typeof el.parentNode.querySelector === "function" ? el.parentNode.querySelector(".zu-pet3-modelsel-note") : null;
  el.disabled = !bhv || docObj == null;
  var chat = docObj && docObj.chat && typeof docObj.chat === "object" && !Array.isArray(docObj.chat) ? docObj.chat : {};
  var fixed = chat.mode === "fixed";
  var savedPair = fixed ? [typeof chat.providerId === "string" ? chat.providerId : "", typeof chat.modelId === "string" ? chat.modelId : ""] : null;
  var st = zuPetCenterModels;
  var groups = petCenterModelGroups(st.list || []);
  var canon = savedPair && savedPair[1] ? petCenterModelFind(groups, savedPair[0], savedPair[1]) : null;
  petCenterModelSelRender(el, groups, fixed && !canon ? savedPair : null);
  var want = fixed ? petCenterModelKey(savedPair[0], canon || savedPair[1]) : ZU_PET_CENTER_MODEL_FOLLOW;
  if (el.value !== want) el.value = want;
  var text;
  if (!bhv) text = petCenterFacadeMissing();
  else if (docObj == null) text = petCenterCfgWait();
  else if (!st.chatOk) text = petCenterFacadeMissing();
  else if (st.unavailable) text = L("可用模型列表需更新主进程后可用。", "The model list needs an updated main process.");
  else if (fixed && !canon && st.list) text = L("已保存的固定模型不在可用列表里，聊天会报模型不可用；请重新选择或改为跟随。", "The saved fixed model is not in the available list, so chat will report it unavailable. Pick another or follow the session.");
  else if (st.failed) text = L("可用模型列表读取失败，稍后自动重试。", "Could not read the model list; retrying later.");
  else if (!st.list) text = L("正在读取可用模型…", "Loading available models…");
  else if (!groups.length) text = L("没有可选的模型：需要带 API Key 的自定义供应商，或凭据可用的套餐；仍可跟随当前模型。", "No selectable models: add a custom provider with an API key, or use a plan you are signed in to. You can still follow the current model.");
  else text = L("跟随当前会话的模型，或从可用模型里固定一个。", "Follow the session's model, or pin one from the list.");
  if (note && note.textContent !== text) note.textContent = text;
}
/* 聊天能力是否就绪（caps.chat.supported）：旧主进程没有 deps.chatComplete/chatModels 时为 false */
function petCenterChatOk(bhv) {
  if (!bhv || typeof bhv.caps !== "function") return false;
  try { var caps = bhv.caps(); return !!(caps && caps.chat && caps.chat.supported === true); } catch (e) { return false; }
}
/* 拉取可用模型白名单（只读，主进程同步零联网）：缓存 5 分钟；失败退避 30 秒；同一时刻至多一条在途。
 * 聊天能力缺席（旧主进程）时不发——发了也只会回 model_unavailable，提示行照旧说明原因。 */
function petCenterModelsEnsure(bhv) {
  var st = zuPetCenterModels;
  st.chatOk = petCenterChatOk(bhv);   /* 每拍现读（便宜）：提示行据此说话 */
  if (st.loading) return;
  var now = Date.now();
  if (now < st.nextAt) return;   /* 失败后的退避对「有旧列表」同样生效 */
  if (st.list && now - st.at < ZU_PET_CENTER_MODELS_TTL_MS) return;
  if (!st.chatOk || typeof zuPetClient === "undefined" || !zuPetClient || typeof zuPetClient.request !== "function") return;
  st.loading = true;
  var serial = ++st.serial;
  zuPetClient.request("pet-lib-chat-models", {}, function (res) {
    if (serial !== st.serial) return;   /* dispose 之后的迟到回执：不再回填 */
    st.loading = false;
    if (res && res.ok === true && Array.isArray(res.models)) {
      st.list = res.models;
      st.at = Date.now();
      st.failed = false;
      st.unavailable = false;
    } else {
      st.failed = true;
      st.nextAt = Date.now() + ZU_PET_CENTER_MODELS_RETRY_MS;
      st.unavailable = !!(res && (res.error === "model_unavailable" || res.error === "unsupported" || res.kind === "unsupported"));
    }
    petCenterResync();
  });
}
/* 选「跟随」只写 chat.mode（已存的供应商 / 模型原样保留，切回固定不用重选）；选某个模型一次写三键，恒配套 */
function petCenterModelSelChange(e) {
  var t = e && e.target;
  if (!t || !t.classList || !t.classList.contains("zu-pet3-modelsel")) return;
  var bhv = petCenterBhv();
  if (!bhv || typeof bhv.setCfg !== "function") return;
  var patch = null;
  if (t.value === ZU_PET_CENTER_MODEL_FOLLOW) {
    patch = { "chat.mode": "follow" };
  } else {
    var pair = null;
    try {
      var p = JSON.parse(String(t.value));
      if (Array.isArray(p) && p.length === 2 && typeof p[0] === "string" && p[0] && typeof p[1] === "string" && p[1]) pair = p;
    } catch (eJ) { pair = null; }
    if (!pair) { petCenterResync(); return; }   /* 没有选中项：按权威文档回填 */
    patch = { "chat.mode": "fixed", "chat.providerId": pair[0], "chat.modelId": pair[1] };
  }
  bhv.setCfg(patch, function (res) {
    if (res && res.ok === false) petCenterResync();
  });
}
function petCenterNotifyReply(res, root) { petCenterNotifyResult(root, petCenterNotifyReplyText(res)); }
function petCenterSyncNotify(root, bhv) {
  var statusEl = root.querySelector(".zu-pet3-notify-status");
  var testBtn = root.querySelector(".zu-pet3-notify-test");
  var catSel = root.querySelector(".zu-pet3-notify-cat");
  var notifyOk = typeof zuPetNotify !== "undefined" && zuPetNotify && typeof zuPetNotify.status === "function";
  if (testBtn) testBtn.disabled = !notifyOk;
  if (catSel) catSel.disabled = !notifyOk;
  if (statusEl) {
    if (!notifyOk) statusEl.textContent = petCenterFacadeMissing();
    else {
      try {
        var s = zuPetNotify.status();
        statusEl.textContent = s && s.supported ? (s.permission === "granted" ? L("通知许可：已授权", "Permission: granted") : L("通知许可：未授权", "Permission: not granted")) : L("此环境不支持系统通知", "System notifications are not supported here");
      } catch (eS) { statusEl.textContent = ""; }
    }
  }
}
function petCenterSyncEnv(root, bhv) {
  /* 只管本中心回退容器里的元素：F 的面板（.zu-pet3-env-host 内）有自己的 .zu-pet3-env-status，不能被这里覆写 */
  var statusEl = root.querySelector(".zu-pet3-env-fallback .zu-pet3-env-status");
  var queryBtn = root.querySelector(".zu-pet3-env-fallback .zu-pet3-env-query");
  var envOk = typeof zuPetEnv !== "undefined" && zuPetEnv && typeof zuPetEnv.status === "function";
  if (queryBtn) queryBtn.disabled = !envOk;
  if (statusEl) {
    if (!envOk) statusEl.textContent = petCenterFacadeMissing();
    else {
      try {
        var s = zuPetEnv.status();
        statusEl.textContent = s && s.view && s.view.text ? s.view.text : L("尚未查询天气", "Weather not queried yet");
      } catch (eS) { statusEl.textContent = ""; }
    }
  }
}
/* 摘要行说已存的聊天模型（行为配置 chat 段）：固定 → 模型名，跟随 → 跟随当前会话。聊天浮窗底部的快捷切换
 * （含不落盘的「本地」）只管浮窗自己，不在这行重复。此前读 zuPetChat.status().model——该字段从不存在，
 * 摘要恒显「跟随当前会话」（v593 随「聊天模型」下拉一并修）。 */
function petCenterSyncChat(root, bhv) {
  var el = root.querySelector(".zu-pet3-chat-status");
  if (!el) return;
  var chatOk = typeof zuPetChat !== "undefined" && zuPetChat && typeof zuPetChat.status === "function";
  if (!chatOk || !bhv) { el.textContent = petCenterFacadeMissing(); return; }
  var cfg = null;
  if (typeof bhv.cfg === "function") { try { cfg = bhv.cfg(); } catch (eC) { cfg = null; } }
  if (!cfg) { el.textContent = petCenterCfgWait(); return; }
  var chat = cfg.chat && typeof cfg.chat === "object" ? cfg.chat : {};
  el.textContent = chat.mode === "fixed"
    ? L("聊天模型：", "Chat model: ") + (typeof chat.modelId === "string" && chat.modelId ? chat.modelId : "—")
    : L("聊天模型：跟随当前会话", "Chat model: follow the session");
}
function petCenterBhvChange(e) {
  var t = e && e.target;
  if (!t || !t.getAttribute) return;
  var path = t.getAttribute("data-bcfg");
  if (!path) return;
  var bhv = petCenterBhv();
  if (!bhv || typeof bhv.setCfg !== "function") return;
  var kind = t.classList && t.classList.contains("zu-pet3-chk") ? "chk" : t.classList && t.classList.contains("zu-pet3-sel") ? "sel" : "range";
  var patch = {};
  if (kind === "chk") patch[path] = t.checked === true;
  else if (kind === "sel") patch[path] = String(t.value == null ? "" : t.value);
  else {
    var n = parseInt(t.value, 10);
    if (!isFinite(n)) return;
    patch[path] = n;
  }
  bhv.setCfg(patch, function (res) {
    if (res && res.ok === false) petCenterResync();   /* 校验失败按权威文档回填（不静默保留越界值） */
  });
}

/* ---------- 经典伙伴合计 ---------- */
function petCenterSyncClassic(sec) {
  var root = petCenterRootOf(sec);
  var el = root ? root.querySelector(".zu-pet3-actor-total") : null;
  if (!el) return;
  var roster = (typeof state === "object" && state && state.mascotRoster) || {};
  var n = 0;
  var keys = ["g", "c", "k", "d", "w"];
  for (var i = 0; i < keys.length; i++) if (roster[keys[i]]) n++;
  if (roster.m) n += 3;   /* mini 组按 3 只 actor 计（上限口径，非 3 卡） */
  var st = petCenterLibState();
  var cfg = st && st.config;
  var enabled = (cfg && cfg.enabledCustomIds) || [];
  n += enabled.length;
  if (typeof petLibPendingAddCount === "function") {
    try { n += petLibPendingAddCount(); } catch (eP) { }
  }
  if (n > 16) n = 16;
  el.textContent = L("全阵容 " + n + "/16 只上场", n + "/16 actors on stage");
}

/* ---------- 接线（root 每次重建后一次） ---------- */
function petCenterWire(root) {
  var tabs = root.querySelectorAll(".zu-pet3-tab");
  for (var i = 0; i < tabs.length; i++) {
    (function (btn) {
      btn.addEventListener("click", function (ev) {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        zuPetCenter.setTab(btn.getAttribute("data-pane"));
      });
    })(tabs[i]);
  }
  var search = root.querySelector(".zu-pet3-search");
  if (search) search.addEventListener("input", function () {
    zuPetCenterQuery = String(search.value == null ? "" : search.value);
    zuPetCenterPage = 0;   /* 过滤后重置页码 */
    if (zuPetCenterSec) petCenterApplyList(zuPetCenterSec);
  });
  var filter = root.querySelector(".zu-pet3-filter");
  if (filter) filter.addEventListener("change", function () {
    zuPetCenterFilter = String(filter.value || "all");
    zuPetCenterPage = 0;
    if (zuPetCenterSec) petCenterApplyList(zuPetCenterSec);
  });
  var prev = root.querySelector(".zu-pet3-pg-prev");
  if (prev) prev.addEventListener("click", function () { zuPetCenterPage--; if (zuPetCenterSec) petCenterApplyList(zuPetCenterSec); });
  var next = root.querySelector(".zu-pet3-pg-next");
  if (next) next.addEventListener("click", function () { zuPetCenterPage++; if (zuPetCenterSec) petCenterApplyList(zuPetCenterSec); });
  var solo = root.querySelector(".zu-pet3-solo-sel");
  if (solo) solo.addEventListener("change", function () {
    zuPetCenterSolo = String(solo.value || "");
    petCenterSoloApply();
  });
  var sleeps = root.querySelectorAll(".zu-pet3-sleep-btn");
  for (var s = 0; s < sleeps.length; s++) {
    (function (btn) {
      btn.addEventListener("click", function () {
        var bhv = petCenterBhv();
        if (bhv && typeof bhv.previewSet === "function") {
          try { bhv.previewSet({ sleepPhase: btn.getAttribute("data-sleep") || "enter" }); } catch (e) { }
        }
      });
    })(sleeps[s]);
  }
  var qRange = root.querySelector(".zu-pet3-quota-range");
  if (qRange) qRange.addEventListener("input", function () {
    if (typeof zuPetQuota === "undefined" || !zuPetQuota || typeof zuPetQuota.previewSet !== "function") return;
    var v = parseInt(qRange.value, 10);
    if (isFinite(v)) { try { zuPetQuota.previewSet(v); } catch (e) { } }
  });
  var qClear = root.querySelector(".zu-pet3-quota-clear");
  if (qClear) qClear.addEventListener("click", function () {
    if (typeof zuPetQuota !== "undefined" && zuPetQuota && typeof zuPetQuota.previewSet === "function") {
      try { zuPetQuota.previewSet(null); } catch (e) { }
    }
  });
  var bPlay = root.querySelector(".zu-pet3-bubble-play");
  if (bPlay) bPlay.addEventListener("click", function () {
    var bhv = petCenterBhv();
    var bSel = root.querySelector(".zu-pet3-bubble-sel");
    if (bhv && typeof bhv.previewSet === "function") {
      try {
        bhv.previewSet({ bubbleKind: bSel ? String(bSel.value || "manual") : "manual", bubbleText: L("（模拟）气泡样例", "(simulated) sample bubble") });
      } catch (e) { }
    }
  });
  var nTest = root.querySelector(".zu-pet3-notify-test");
  if (nTest) nTest.addEventListener("click", function () {
    if (typeof zuPetNotify === "undefined" || !zuPetNotify || typeof zuPetNotify.test !== "function") return;
    var catSel = root.querySelector(".zu-pet3-notify-cat");
    var cat = catSel ? String(catSel.value || "goal") : "goal";
    petCenterNotifyResult(root, L("正在发送…", "Sending…"));
    /* 伙伴演出确实排上才让设置弹框临时让位；没有舞台 / 门面缺席时只给结果反馈（不让用户看 4 秒空白） */
    var panel = root.closest(".zu-settings");
    if (panel && petCenterNotifyPerform(cat)) petCenterPeekStart(panel);
    try {
      zuPetNotify.test(cat, function (res) {
        if (!zuPetCenterSec) return;
        petCenterNotifyReply(res, petCenterRootOf(zuPetCenterSec));
        petCenterSyncSettings(zuPetCenterSec);
      });
    } catch (e) { }
  });
  /* F 在场：挂完整天气隐私面板并收起回退行（面板重建时先摘旧盒与旧 cfg 订阅） */
  var envHost = root.querySelector(".zu-pet3-env-host");
  if (envHost && typeof zuPetEnv !== "undefined" && zuPetEnv && typeof zuPetEnv.mountSettings === "function") {
    try {
      zuPetEnv.unmountSettings();
      petCenterClearChildren(envHost);
      zuPetEnv.mountSettings(envHost);
      var envFb = root.querySelector(".zu-pet3-env-fallback");
      if (envFb) envFb.hidden = true;
    } catch (eEnvMount) { }
  }
  var envBtn = root.querySelector(".zu-pet3-env-fallback .zu-pet3-env-query");
  if (envBtn) envBtn.addEventListener("click", function () {
    if (typeof zuPetEnv === "undefined" || !zuPetEnv || typeof zuPetEnv.query !== "function") return;
    try {
      zuPetEnv.query("manual", "", function () { if (zuPetCenterSec) petCenterSyncSettings(zuPetCenterSec); });
    } catch (e) { }
  });
  /* 展示控件（搬入互动设置 pane 的旧锚点类）复用 petLib 的 input/change 处理 */
  var ranges = root.querySelectorAll(".zu-pet-range");
  for (var r = 0; r < ranges.length; r++) {
    if (typeof petLibCtlInput === "function") { try { ranges[r].addEventListener("input", petLibCtlInput); } catch (eR) { } }
    if (typeof petLibCtlChange === "function") { try { ranges[r].addEventListener("change", petLibCtlChange); } catch (eR2) { } }
  }
  var chks = root.querySelectorAll(".zu-pet-chk");
  for (var c = 0; c < chks.length; c++) {
    if (typeof petLibCtlChange === "function") { try { chks[c].addEventListener("change", petLibCtlChange); } catch (eC) { } }
  }
  var bhChk = root.querySelectorAll(".zu-pet3-chk");
  var bhSel = root.querySelectorAll(".zu-pet3-sel");
  var bhRange = root.querySelectorAll(".zu-pet3-range");
  var allBhv = [];
  var gi;
  for (gi = 0; gi < bhChk.length; gi++) allBhv.push(bhChk[gi]);
  for (gi = 0; gi < bhSel.length; gi++) allBhv.push(bhSel[gi]);
  for (gi = 0; gi < bhRange.length; gi++) allBhv.push(bhRange[gi]);
  for (var b = 0; b < allBhv.length; b++) {
    try { allBhv[b].addEventListener("change", petCenterBhvChange); } catch (eB) { }
  }
  for (var br = 0; br < bhRange.length; br++) {   // 滑块拖动过程中实时读数（落盘仍在 change）
    try { bhRange[br].addEventListener("input", petCenterBhvInput); } catch (eI) { }
  }
  var modelSel = root.querySelector(".zu-pet3-modelsel");
  if (modelSel) modelSel.addEventListener("change", petCenterModelSelChange);
}
function petCenterSyncSettings(sec) {
  petCenterSyncDisplay(sec);
  petCenterSyncBhv(sec);
}
function petCenterResync() {
  var sec = zuPetCenterSec;
  if (sec && sec.isConnected !== false && typeof zuPetCenter.sync === "function") {
    try { zuPetCenter.sync(sec); } catch (e) { }
  }
}

/* ---------- 门面（冻结接口 §5） ---------- */
var zuPetCenter = {
  mount: function (sectionEl) { return this.sync(sectionEl); },
  sync: function (el) {
    var sec = petCenterSecOf(el);
    if (!sec) return false;
    var root = petCenterRootOf(sec);
    if (!root) return false;
    zuPetCenterSec = sec;
    var fresh = root.getAttribute("data-zu-pet3-wired") !== "1";
    if (fresh) {
      /* 语言重建/开面板的新 DOM：旧预览舞台已随 innerHTML 重建脱离，立即释放（tick 对账兜底） */
      if (zuPetCenterTab === "preview") zuPetCenterStopPreview();
      zuPetCenterPeekEnd(false);
      petCenterWrapDrawThumbs();
      petCenterWire(root);
      try { root.setAttribute("data-zu-pet3-wired", "1"); } catch (eW) { }
    }
    petCenterApplyTab();
    petCenterApplyList(sec);
    petCenterSyncClassic(sec);
    petCenterSyncPreview(sec);
    petCenterSyncSettings(sec);
    return true;
  },
  setTab: function (t) {
    if (t !== "manage" && t !== "preview" && t !== "settings") return;
    var prev = zuPetCenterTab;
    zuPetCenterTab = t;
    if (prev === "preview" && t !== "preview") zuPetCenterStopPreview();   /* 离开预览立即停止 */
    if (t === "preview" && prev !== "preview") petCenterStartPreview();
    petCenterApplyTab();
  },
  getTab: function () { return zuPetCenterTab; },
  stopPreview: function () { zuPetCenterStopPreview(); },
  endPeek: function () { zuPetCenterPeekEnd(false); },   /* closeSettings 调：关设置即结束「发送测试通知」的临时让位 */
  dispose: function () {
    if (zuPetCenterUnsub) { try { zuPetCenterUnsub(); } catch (e0) { } zuPetCenterUnsub = null; }
    if (zuPetCenterCfgUn) { try { zuPetCenterCfgUn(); } catch (e1) { } zuPetCenterCfgUn = null; }
    zuPetCenterStopPreview();
    petCenterCloseDlg();
    zuPetCenterModels.serial++;   /* 在途的模型列表回执作废（缓存本身留给下一次打开设置） */
    zuPetCenterModels.loading = false;
    zuPetCenterSec = null;
  }
};

/* ---------- boot（12 分片随首个实例幂等启动）：订阅推送重 sync，让分页/过滤跟住库变化 ---------- */
function petCenterOnPush(msg) {
  if (typeof stale === "function" && stale()) { zuPetCenter.dispose(); return; }   /* 热更旧代自清 */
  if (!msg || typeof msg !== "object") return;
  var k = msg.kind;
  if (k === "view" || k === "config" || k === "ready") petCenterResync();
}
function zuPetCenterBoot() {
  if (zuPetCenterUnsub) return;   /* 本代已启动（幂等） */
  if (typeof stale === "function" && stale()) return;
  petCenterWrapDrawThumbs();
  if (typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.subscribe === "function") {
    try { zuPetCenterUnsub = zuPetClient.subscribe(petCenterOnPush); } catch (e) { zuPetCenterUnsub = null; }
  }
}

