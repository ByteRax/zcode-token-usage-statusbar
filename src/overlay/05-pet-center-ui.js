/* src/overlay/05-pet-center-ui.js —— 像素伙伴「四区 hub」zuPetCenter（PC4 Beta，D5 §1：伙伴/陪伴/
 * 环境/实验室，默认伙伴页；Tab 与滚动位置存 UI session，关闭重开不重复挂载）。
 * 本分片是容器 + 伙伴区：Tab 状态机与滚动会话、hub 骨架重建（替换 06 静态三 Tab 骨架——旧
 * 「动画预览」「互动设置」页入口随之移除，X12）、V2 配置 hub（05-pet-config-core 的草稿/CAS
 * 管道是唯一写路径）、伙伴区（当前上场/主伙伴/下场/搜索筛选添加=素材库卡沿 library-ui 既有
 * 安全链嵌入、卡片进详情=六人格+自由 AI 人设≤2000 码点+睡姿、手动聊天配置与 T125/T126）、
 * 陪伴/环境/实验室三区分别委托 05-pet-ui-companion / 05-pet-env-ui / 05-pet-lab-ui。
 * 冻结接缝：配置经 zuPetClient.pc4Get/pc4Patch/pc4State（P1 包装器；回执
 * {ok:true,doc} / {ok:false,error:"revision_conflict",doc} / {ok:false,error:"invalid",path} /
 * {ok:false,error:"protocol_mismatch",restartRequired:true}），模型白名单经 pc4ChatModels。
 * 顶层零副作用：只 var/function；跨分片引用调用时解析 + typeof 守卫（VM 切片沙箱缺兄弟分片不报错）。
 * 宿主颜色一律语义 Token 包装；文案经 L()；转义经 petLibEsc；本分片不触碰 05-pixel-mascot.js。 */
var zuPetCenterTab = "roster";     /* UI session：关闭重开保留（D5；09 不再强制回管理页） */
var ZU_PET_CENTER_TABS = [
  ["roster", "伙伴", "Companions"],
  ["companion", "陪伴", "Companionship"],
  ["environment", "环境", "Environment"],
  ["lab", "实验室", "Lab"],
];
var ZU_PET_CENTER_TAB_ALIASES = { manage: "roster" };   /* 12 分片 openMascotSettings 直达别名 */
var zuPetCenterScrolls = {};       /* tab -> 滚动容器 scrollTop（UI session） */
var zuPetCenterSec = null;         /* 最近一次 sync 的 mascot 分区元素 */
var zuPetCenterUnsub = null;       /* zuPetClient 订阅退订 */
var zuPetCenterScrollEl = null;    /* 滚动容器（.zu-settings-body）与 scroll 监听归属 */
var zuPetCenterOnScroll = null;
var zuPetCenterPanel = null;       /* 最近一次的 .zu-settings 祖先（开→关→开沿检测用） */
var zuPetCenterPanelOpen = false;
var petCenterDlgEl = null;         /* body 级轻量对话框单例 */
/* V2 配置 hub（单一真值：权威 doc + 意图草稿 + 修订；全部经 05-pet-config-core） */
var pc4HubDraft = null;
var pc4HubReady = false;
var pc4HubFetched = false;
var pc4HubBusy = false;
var pc4HubStateBusy = false;
var pc4HubStateAt = 0;
var pc4HubStateSig = "";
var pc4HubNote = "";               /* 协议不匹配 / 能力缺失的横幅文案（""=无） */
var pc4HubState = null;            /* pc4State 回执（{protocol,appSessionId,configRevision,roster,primaryKey,…}） */
var pc4HubKnownRev = -1;
/* 「固定模型」下拉的可用模型白名单缓存（V1 zuPetCenterModels 同款生命周期：TTL 5min、失败退避 30s、
 * 单飞 + dispose 代际作废；能力缺席 → unavailable=true，本地入口恒可用（T126）） */
var zuPetCenterModels = { list: null, at: 0, loading: false, serial: 0, failed: false, unavailable: false, nextAt: 0 };
var ZU_PET_CENTER_MODELS_TTL_MS = 5 * 60 * 1000;
var ZU_PET_CENTER_MODELS_RETRY_MS = 30 * 1000;
var ZU_PET_CENTER_PER_PAGE = 6;
var ZU_PET_CENTER_PERSONA_PRESETS = [["default", "默认", "Default"], ["worker", "干活", "Worker"], ["tech", "技术", "Tech"], ["gentle", "温柔", "Gentle"], ["playful", "欢脱", "Playful"], ["calm", "冷静", "Calm"]];
/* 原生身份键的显示名（经典伙伴卡同款；仅显示层，不代表阵容归属） */
var ZU_PET_CENTER_NATIVE_NAMES = {
  "native:g": ["GLM 小智", "GLM Xiaozhi"], "native:c": ["Claude 蟹", "Claude Crab"], "native:k": ["Gemini 猫", "Gemini Cat"],
  "native:d": ["GPT 白龙", "GPT White Dragon"], "native:w": ["DeepSeek 蓝鲸", "DeepSeek Whale"], "native:m": ["迷你小蟹角", "Mini Crabs"],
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
function petCenterPaneOf(root, tab) {
  if (!root || typeof root.querySelector !== "function") return null;
  try { return root.querySelector('.zu-pet3-pane[data-pane="' + tab + '"]'); } catch (e) { return null; }
}
function petCenterLibState() {
  if (typeof petLibState !== "function") return null;
  try { return petLibState(); } catch (e) { return null; }
}
function petCenterClearChildren(el) {
  if (!el) return;
  // el.children 是 HTMLCollection（有 length/下标，没有数组方法）：先转成静态数组再遍历
  var cs = el.children ? Array.prototype.slice.call(el.children) : [];
  for (var i = 0; i < cs.length; i++) { try { if (cs[i] && cs[i].remove) cs[i].remove(); } catch (e) { } }
  try { el.textContent = ""; } catch (e2) { }
}
function petCenterPkgName(st, key) {
  var pkgs = (st && st.packages) || [];
  for (var i = 0; i < pkgs.length; i++) {
    if (pkgs[i] && pkgs[i].key === key) return pkgs[i].displayName || pkgs[i].id || key;
  }
  if (key && Object.prototype.hasOwnProperty.call(ZU_PET_CENTER_NATIVE_NAMES, key)) return L(ZU_PET_CENTER_NATIVE_NAMES[key][0], ZU_PET_CENTER_NATIVE_NAMES[key][1]);
  return key;
}
function petCenterEscHtml(v) { return typeof petLibEsc === "function" ? petLibEsc(v, { gt: true }) : String(v == null ? "" : v); }
function petCenterEscAttr(v) { return typeof petLibEsc === "function" ? petLibEsc(v, { gt: true, quote: true }) : String(v == null ? "" : v); }
function petCenterFacadeMissing() {
  return L("该能力需更新主进程后可用", "This capability needs a newer ZCode main process.");
}
function petCenterCfgWait() {
  return L("等待陪伴配置加载…", "Waiting for the companion config…");
}
function petCenterCodePoints(s) {
  var v = String(s == null ? "" : s);
  return typeof Array.from === "function" ? Array.from(v).length : v.length;
}

/* ---------- V2 配置 hub（唯一写路径：config-core 的 CAS 管道） ---------- */
function pc4CenterApi() {
  return typeof pc4CfgDefaultApi === "function" ? pc4CfgDefaultApi() : null;
}
var zuPetCenterHub = {
  ready: function () { return pc4HubReady && !!pc4HubDraft && !!pc4HubDraft.doc; },
  doc: function () { return pc4HubDraft ? pc4HubDraft.doc : null; },
  draft: function () { return pc4HubDraft; },
  value: function (path) { return pc4HubDraft ? pc4CfgDraftValue(pc4HubDraft, path) : undefined; },
  apply: function (path, value) {
    if (!pc4HubDraft) return false;
    return pc4CfgDraftApply(pc4HubDraft, path, value);
  },
  dirty: function () { return pc4HubDraft ? pc4CfgDraftDirty(pc4HubDraft) : 0; },
  note: function () { return pc4HubNote; },
  state: function () { return pc4HubState; },
  /* CAS 提交（busy 串行；冲突自动重试一次在 config-core 内）：结算后全 pane 回填 */
  submit: function (done) {
    if (!pc4HubDraft || pc4HubBusy) { done && done({ ok: false, error: "busy", doc: pc4HubDraft ? pc4HubDraft.doc : null }); return; }
    var api = pc4CenterApi();
    if (!api) { done && done({ ok: false, error: "unavailable", restartRequired: false, doc: pc4HubDraft.doc }); return; }
    pc4HubBusy = true;
    pc4CfgSubmit(pc4HubDraft, api, function (out) {
      pc4HubBusy = false;
      if (out && out.ok === true && out.doc) { pc4HubNote = ""; petCenterResync(); }
      else if (out && out.restartRequired) pc4HubNote = petCenterFacadeMissing();
      else if (out && out.error === "revision_conflict") pc4HubNote = L("配置刚被其他窗口修改，已回填最新值，请重试。", "The config changed in another window; latest values restored — please retry.");
      else if (out && out.error === "invalid") pc4HubNote = L("有字段未通过校验，已还原为可用值。", "Some fields failed validation and were restored.");
      else if (out && out.error !== "busy") pc4HubNote = L("保存失败，已回显当前生效值。", "Save failed; current effective values restored.");
      petCenterResync();
      done && done(out);
    });
  },
  /* 拉权威文档（保留意图草稿；push 场景只更新非编辑字段） */
  refresh: function (done) {
    var api = pc4CenterApi();
    if (!api) { pc4HubNote = petCenterFacadeMissing(); petCenterResync(); done && done({ ok: false, error: "unavailable" }); return; }
    pc4CfgFetch(api, function (res) {
      if (res && res.ok === true && res.doc && typeof res.doc === "object") {
        if (!pc4HubDraft) pc4HubDraft = pc4CfgDraftCreate(res.doc);
        else pc4CfgDraftAdopt(pc4HubDraft, res.doc);
        pc4HubReady = true;
        pc4HubFetched = true;
        pc4HubNote = "";
        pc4HubKnownRev = typeof res.doc.revision === "number" ? res.doc.revision : pc4HubKnownRev;
      } else if (res && res.error === "protocol_mismatch") {
        pc4HubNote = petCenterFacadeMissing();
        pc4HubFetched = true;
      } else if (!pc4HubFetched) {
        pc4HubNote = petCenterFacadeMissing();
      }
      petCenterResync();
      done && done(res || { ok: false, error: "unavailable" });
    });
  },
  /* 运行态（上场阵容/主伙伴）——pc4State 为回调异步接口（单飞 + 15s 丢回执放行 + 2s 节流 + 签名防 ping-pong） */
  refreshState: function () {
    if (typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.pc4State === "function") {
      var nowT = Date.now();
      if (pc4HubStateBusy && pc4HubStateAt && nowT - pc4HubStateAt > 15000) pc4HubStateBusy = false;
      if (!pc4HubStateBusy && (!pc4HubStateAt || nowT - pc4HubStateAt >= 2000)) {
        pc4HubStateBusy = true;
        pc4HubStateAt = nowT;
        try {
          zuPetClient.pc4State(null, function (res) {
            pc4HubStateBusy = false;
            if (res && res.ok === true) {
              var rKeys = Array.isArray(res.roster) ? res.roster : (res.roster && Array.isArray(res.roster.keys) ? res.roster.keys : []);
              var primKey = res.primary || (res.roster && !Array.isArray(res.roster) && res.roster.primaryKey) || res.primaryKey || "";
              var sig = (res.appSessionId || "") + "|" + (res.configRevision || 0) + "|" + primKey + "|" + rKeys.join(",");
              pc4HubState = res;
              if (sig !== pc4HubStateSig) {
                pc4HubStateSig = sig;
                petCenterResync();
              }
            }
          });
        } catch (e) { pc4HubStateBusy = false; }
      }
    } else pc4HubState = null;
    return pc4HubState;
  },
  syncAll: function () { petCenterResync(); },
};
function petCenterHubEnsure() {
  if (!pc4HubFetched) zuPetCenterHub.refresh();
  zuPetCenterHub.refreshState();
}

/* ---------- hub 骨架（重建 06 静态三 Tab；锚点类名保持 09/library-ui 契约不变） ---------- */
function petCenterPetCardHtml() {
  /* 「我的宠物」卡：锚点类名与 06 静态骨架逐字一致（05-pet-library-ui 回填契约），宿主为伙伴区 pane */
  return '<div class="zu-settings-card zu-pet-card zu-pet3-petcard" hidden>' +
    '<div class="zu-pet-head"><span class="zu-pet-title">' + L("我的宠物", "My pets") + '</span>' +
    '<span class="zu-pet-count"></span>' +
    '<button type="button" class="zu-pet-add">' + (typeof zuIcon === "function" ? zuIcon("plus", 14) : "") + L("添加宠物", "Add a pet") + '</button></div>' +
    '<div class="zu-pet-status" role="status" aria-live="polite"></div>' +
    '<div class="zu-pet-builtin" hidden><span class="zu-pet-builtin-text">' +
    L("内置宠物「", "Built-in pet \u201c") + '<span class="zu-pet-builtin-name"></span>' +
    L("」已就绪，一键启用。", "\u201d is ready \u2014 enable it with one click.") + '</span>' +
    '<button type="button" class="zu-pet-builtin-on">' + L("一键启用", "Enable") + '</button>' +
    '<button type="button" class="zu-pet-builtin-x" aria-label="' + L("知道了", "Dismiss") + '">' +
    (typeof zuIcon === "function" ? zuIcon("x", 12) : "") + '</button></div>' +
    '<div class="zu-pet3-toolbar">' +
    '<input type="text" class="zu-pet3-search" spellcheck="false" placeholder="' + L("搜索宠物名或 ID", "Search pets by name or ID") + '" aria-label="' + L("搜索宠物名或 ID", "Search pets by name or ID") + '">' +
    '<select class="zu-pet3-filter" aria-label="' + L("筛选宠物", "Filter pets") + '">' +
    '<option value="all">' + L("全部", "All") + '</option>' +
    '<option value="active">' + L("上场", "Active") + '</option>' +
    '<option value="rest">' + L("休息", "Resting") + '</option>' +
    '<option value="v1">V1</option><option value="v2">V2</option></select></div>' +
    '<div class="zu-pet-list"></div>' +
    '<div class="zu-pet3-filtered-empty" hidden>' + L("没有匹配的宠物。", "No pets match the filter.") + '</div>' +
    '<div class="zu-pet3-pager" hidden>' +
    '<button type="button" class="zu-pet3-pg-prev" aria-label="' + L("上一页", "Previous page") + '">‹</button>' +
    '<span class="zu-pet3-pageinfo"></span>' +
    '<button type="button" class="zu-pet3-pg-next" aria-label="' + L("下一页", "Next page") + '">›</button></div>' +
    '<div class="zu-pet-empty" hidden>' + L("还没有宠物。粘贴安装命令在线安装，或导入本地 ZIP。", "No pets yet. Install online with an install command, or import a local ZIP.") + '</div>' +
    '<div class="zu-pet-note">' + L("素材只保存在本机，不会上传。", "Assets stay on this machine. Nothing is uploaded.") + '</div></div>';
}
function petCenterClassicHtml() {
  /* 经典伙伴卡：09 的 .zu-mascot-card / .zu-mascot-preset-btn 委托契约原样保留 */
  var cards = [
    ["g", L("GLM 小智", "GLM Xiaozhi")], ["c", "Claude 蟹"], ["k", L("Gemini 猫", "Gemini Cat")],
    ["d", L("GPT 白龙", "GPT White Dragon")], ["w", L("DeepSeek 蓝鲸", "DeepSeek Whale")], ["m", L("迷你小蟹角", "Mini Crabs")],
  ];
  var h = '<div class="zu-settings-card zu-pet3-classic-card">' +
    '<div class="zu-pet3-classic-head"><strong>' + L("经典伙伴", "Classic pets") + '</strong><span class="zu-pet3-actor-total"></span></div>' +
    '<div class="zu-mascot-roster-grid zu-pet3-classic-grid">';
  for (var i = 0; i < cards.length; i++) {
    h += '<button type="button" class="zu-mascot-card zu-pet3-classic" data-roster="' + cards[i][0] + '" aria-pressed="false">' +
      '<span class="zu-mascot-card-title"><span class="zu-mascot-dot" data-dot="' + cards[i][0] + '"></span><span class="zu-pet3-cname">' + petCenterEscHtml(cards[i][1]) + '</span></span>' +
      '<span class="zu-mascot-pill">' + L("休息中", "Resting") + '</span></button>';
  }
  h += '</div><div class="zu-mascot-presets">' +
    '<button type="button" class="zu-mascot-preset-btn" data-mpreset="duo" aria-pressed="false">' + L("双宠经典", "Duo") + '</button>' +
    '<button type="button" class="zu-mascot-preset-btn" data-mpreset="quad" aria-pressed="false">' + L("四宠同台", "4 Pets") + '</button>' +
    '<button type="button" class="zu-mascot-preset-btn" data-mpreset="quad_crabs" aria-pressed="false">' + L("四宠+三蟹", "4 Pets + 3 Crabs") + '</button>' +
    '<button type="button" class="zu-mascot-preset-btn" data-mpreset="five_crabs" aria-pressed="false">' + L("五宠+三蟹", "5 Pets + 3 Crabs") + '</button>' +
    '<button type="button" class="zu-mascot-preset-btn" data-mpreset="off" aria-pressed="true">' + L("全员休息", "All Off") + '</button>' +
    '</div></div>';
  return h;
}
function petCenterChatCardHtml() {
  return '<div class="zu-settings-card zu-pet3-scard zu-hub-chat"><div class="zu-pet3-sec"><strong>' + L("手动聊天配置", "Manual chat setup") + '</strong><em class="zu-pet3-secnote">' +
    petCenterEscHtml(L("聊天不后台自动进行；只在你明确发送消息时使用。", "Chat never runs by itself; it only runs when you send a message.")) + '</em></div><div class="zu-pet3-rows">' +
    '<label class="zu-pet3-row"><span>' + petCenterEscHtml(L("模型来源", "Model source")) + "</span>" +
    '<select class="zu-pet3-sel zu-hub-chatmode" data-chat="chat.mode" aria-label="' + petCenterEscAttr(L("模型来源", "Model source")) + '">' +
    '<option value="local">' + petCenterEscHtml(L("本地（不用模型/不联网）", "Local (no model, offline)")) + "</option>" +
    '<option value="follow">' + petCenterEscHtml(L("跟随当前模型", "Follow current model")) + "</option>" +
    '<option value="fixed">' + petCenterEscHtml(L("固定模型", "Fixed model")) + "</option></select></label>" +
    '<label class="zu-pet3-row zu-hub-modelrow"><span>' + petCenterEscHtml(L("固定模型", "Fixed model")) + "</span>" +
    '<select class="zu-pet3-sel zu-hub-modelsel" aria-label="' + petCenterEscAttr(L("固定模型", "Fixed model")) + '"></select></label>' +
    '<div class="zu-pet3-hint zu-hub-modelnote" role="status"></div>' +
    '<div class="zu-pet3-row"><button type="button" class="zu-pet3-env-btn zu-hub-uselocal" hidden>' + petCenterEscHtml(L("改用本地模式", "Switch to local mode")) + "</button></div>" +
    '<label class="zu-pet3-row"><input type="range" class="zu-pet3-range" data-chat="chat.dailyLimit" min="0" max="500" step="1" aria-label="' + petCenterEscAttr(L("AI 每日预算（次）", "AI daily budget")) + '"><span class="zu-pet3-t"><b class="zu-pet3-val"></b>' + petCenterEscHtml(L("AI 每日预算（次，0–500）", "AI daily budget (0–500)")) + "</span></label>" +
    '<label class="zu-pet3-row"><input type="range" class="zu-pet3-range" data-chat="chat.historyRounds" min="0" max="20" step="1" aria-label="' + petCenterEscAttr(L("携带历史轮数", "History rounds")) + '"><span class="zu-pet3-t"><b class="zu-pet3-val"></b>' + petCenterEscHtml(L("携带历史轮数（0–20）", "History rounds (0–20)")) + "</span></label>" +
    '<label class="zu-pet3-row"><input type="range" class="zu-pet3-range" data-chat="chat.outputLimit" min="64" max="1024" step="1" aria-label="' + petCenterEscAttr(L("输出限长", "Output limit")) + '"><span class="zu-pet3-t"><b class="zu-pet3-val"></b>' + petCenterEscHtml(L("输出限长（64–1024 token）", "Output limit (64–1024 tokens)")) + "</span></label>" +
    '</div></div>';
}
function zuPetCenterHubHtml() {
  var tabs = '<div class="zu-pet3-tabs" role="tablist">';
  for (var i = 0; i < ZU_PET_CENTER_TABS.length; i++) {
    var tb = ZU_PET_CENTER_TABS[i];
    tabs += '<button type="button" class="zu-pet3-tab" data-pane="' + tb[0] + '" aria-selected="' + (tb[0] === zuPetCenterTab ? "true" : "false") +
      '" aria-controls="zu-pet4-pane-' + tb[0] + '" tabindex="' + (tb[0] === zuPetCenterTab ? "0" : "-1") + '">' + L(tb[1], tb[2]) + "</button>";
  }
  tabs += "</div>";
  var roster = '<div class="zu-pet3-pane" data-pane="roster" id="zu-pet4-pane-roster">' +
    '<div class="zu-settings-card zu-pet3-scard zu-hub-status"><div class="zu-pet3-sec"><strong>' + L("当前上场", "On stage") + '</strong><span class="zu-hub-stagecount" role="status"></span>' +
    '<span class="zu-hub-primary" role="status"></span></div><div class="zu-pet3-hint zu-hub-note" role="status" hidden></div></div>' +
    petCenterPetCardHtml() + petCenterClassicHtml() + petCenterChatCardHtml() + "</div>";
  var companion = '<div class="zu-pet3-pane" data-pane="companion" id="zu-pet4-pane-companion" hidden>' +
    (typeof zuPetCompanion !== "undefined" && zuPetCompanion && typeof zuPetCompanion.markup === "function" ? zuPetCompanion.markup() : "") + "</div>";
  var env = '<div class="zu-pet3-pane" data-pane="environment" id="zu-pet4-pane-environment" hidden><div class="zu-pe4-host"></div></div>';
  var lab = '<div class="zu-pet3-pane" data-pane="lab" id="zu-pet4-pane-lab" hidden><div class="zu-lab-host"></div></div>';
  return '<div class="zu-pet4-hub">' + tabs + roster + companion + env + lab + "</div>";
}
/* ---------- hub 样式（四区新增类名的最小样式面；宿主颜色一律语义 Token 包装。
 * 06 分片不归本代理改：这里按「菜单 JS 侧先带内联 no-drag 兜底」的既有先例，在挂载时注入一次
 * <style>，dispose（旧代收尾）摘除；复用 .zu-settings-card/.zu-pet3-* 既有规则，只补布局与选择态。） ---------- */
var zuPetCenterStyleEl = null;
/* 颜色一律既有注册形态（specs/ui-design-system.md §7 快照 GOLD_FORMS；不新增内层写法） */
var ZU_PET_CENTER_HUB_CSS =
  ".zu-pet4-hub{display:block}" +
  ".zu-settings .zu-hub-status .zu-pet3-sec{display:flex;gap:12px;align-items:baseline;flex-wrap:wrap}" +
  ".zu-settings .zu-hub-stagecount,.zu-settings .zu-hub-primary{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px))}" +
  ".zu-settings .zu-pc3-presets{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}" +
  "@media (max-width:560px){.zu-settings .zu-pc3-presets{grid-template-columns:1fr}}" +
  ".zu-settings .zu-pc3-preset{display:flex;flex-direction:column;align-items:flex-start;gap:2px;min-height:44px;padding:10px 12px;border-radius:12px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.08)));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));text-align:left;cursor:pointer}" +
  ".zu-settings .zu-pc3-preset:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.1)))}" +
  ".zu-settings .zu-pc3-preset:focus-visible{outline:1px solid var(--zu-ui-c-focus,var(--color-input-border-focused,#57c8ff));outline-offset:1px}" +
  ".zu-settings .zu-pc3-preset .zu-pc3-pmark{visibility:hidden;margin-right:6px;color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}" +
  ".zu-settings .zu-pc3-preset[aria-pressed=\"true\"]{border:2px solid var(--zu-ui-c-accent,var(--color-brand,#57c7ff));padding:9px 11px;font-weight:600}" +
  ".zu-settings .zu-pc3-preset[aria-pressed=\"true\"] .zu-pc3-pmark{visibility:visible}" +
  ".zu-settings .zu-pc3-pnote{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
  ".zu-settings .zu-pc3-sub{display:flex;flex-direction:column;gap:4px;margin-top:8px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px))}" +
  ".zu-settings .zu-pc3-custom{color:var(--zu-ui-c-warning,var(--color-warning,#d97706))}" +
  ".zu-settings .zu-pc3-busy{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
  /* 伙伴中心布局（v760）。06 分片的通用行规则 .zu-pet3-row（0,2,0）与 .zu-pet3-row span{flex:1 1 auto;display:grid}
     （0,2,1）晚于本样式表生效：同优先级后者赢、带 span 的更高，早期 .zu-pe4-* 规则（0,2,0）因此被整片压掉——
     充当控件容器的 span 被改成 grid 并与标签平分行宽（输入框/搜索/取消各占一行、地点名与清空按钮上下叠、
     预览名称与模式小字分两行、状态行按钮不垂直居中）。凡要盖过行规则的选择器一律抬到 (0,3,1)，不依赖样式表先后。 */
  /* 没有点击行为的行不显示手型（06 给所有 .zu-pet3-row 设了 pointer，那本是给 label 行的） */
  ".zu-settings .zu-pet4-hub div.zu-pet3-row{cursor:default}" +
  /* 环境区·天气：行内范式与卡片其余行一致——左标签（占满）、右控件组（按内容宽、贴右缘、放不下才换行） */
  ".zu-settings .zu-pet3-row.zu-pe4-cityrow,.zu-settings .zu-pet3-row.zu-pe4-pickedrow{flex-wrap:wrap;justify-content:flex-end}" +
  ".zu-settings .zu-pet3-row.zu-pe4-cityrow>span:first-child,.zu-settings .zu-pet3-row.zu-pe4-pickedrow>span:first-child{min-width:max-content}" +
  ".zu-settings .zu-pet3-row span.zu-pe4-citypair{display:flex;gap:8px;align-items:center;flex:0 1 auto;min-width:0;flex-wrap:wrap;justify-content:flex-end}" +
  ".zu-settings .zu-pet3-row input.zu-pe4-city{flex:0 1 220px;width:220px;max-width:100%;min-width:0;box-sizing:border-box}" +
  ".zu-settings .zu-pet3-row span.zu-pe4-picked{display:flex;gap:8px;align-items:center;flex:0 1 auto;min-width:0;flex-wrap:wrap;justify-content:flex-end}" +
  ".zu-settings .zu-pet3-row span.zu-pe4-picked-label{overflow-wrap:anywhere}" +
  ".zu-settings .zu-pet3-row.zu-pe4-statusrow{align-items:center}" +
  /* 天气实况：标题独占一行，四项指标横排（放不下才换行）——竖排四行右侧全空、与行内范式不搭 */
  ".zu-settings .zu-pe4-weather .zu-pe4-view{flex-direction:row;flex-wrap:wrap;gap:2px 14px}" +
  ".zu-settings .zu-pe4-weather .zu-pet3-env-view-title{flex:0 0 100%}" +
  /* 陪伴区·免打扰「起止」：两个时间下拉原被无样式的 span 包着，同样被压成 grid（各占一行、拉到半行宽）且套不上
     .zu-pet3-row>select 的外观；包装已去掉，它们回到行内直接子位（外观与不伸缩由既有规则接管），这里只补行的
     垂直居中与连字符不伸长（通用 span 规则会给它 flex:1 1 auto）。 */
  ".zu-settings .zu-pet3-row.zu-pc3-dndrow{align-items:center}" +
  ".zu-settings .zu-pet3-row span.zu-pc3-dndsep{flex:0 0 auto}" +
  /* 行右侧控件统一宽度下限：各页签下拉框与「固定来源键」原按内容宽（38–174px 参差，右缘齐、左缘乱），统一到
     140px 下限（内容更长时自然伸展；极窄行随行宽收缩）。时间对、搜索框旁筛选与城市输入框不在此列。 */
  ".zu-settings .zu-pet4-hub .zu-pet3-row>select,.zu-settings .zu-pet4-hub .zu-pet3-row>input.zu-pet3-text{min-width:min(140px,60%)}" +
  ".zu-settings .zu-pet4-hub .zu-pet3-row.zu-pc3-dndrow>select{min-width:0}" +
  ".zu-settings .zu-pe4-attrlink{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
  ".zu-settings .zu-pe4-attrlink:focus-visible{outline:1px solid var(--zu-ui-c-focus,var(--color-input-border-focused,#57c8ff));outline-offset:1px}" +
  /* v764：天气卡头部改「标题兼开关」——标题左、checkbox 靠右并垂直居中（配套 HTML 在 05-pet-env-ui hubHtml） */
  ".zu-settings .zu-pe4-weather .zu-pet3-sec{display:flex;gap:12px;align-items:center;justify-content:space-between}" +
  ".zu-settings .zu-pet3-row.zu-pe4-prevrow{display:block}" +
  ".zu-settings .zu-pet3-row span.zu-pe4-prevwrap{display:block;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--zu-ui-r-md,var(--radius-md,.375rem));padding:6px 8px;position:relative;overflow:hidden}" +
  ".zu-settings .zu-pe4-prev-canvas{display:block;width:100%;height:56px}" +
  ".zu-settings .zu-pet3-row span.zu-pe4-prev-name{display:inline-block;margin-top:4px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-caption,var(--text-ui-caption,calc(var(--ui-font-size,14px) - 1px)))}" +
  ".zu-settings .zu-pet3-row span.zu-pe4-prev-mode{display:block;float:right;margin-top:4px;color:var(--zu-ui-c-text-faint,var(--color-foreground-subtlest,#6b7484));font-size:var(--zu-ui-fs-caption,var(--text-ui-caption,calc(var(--ui-font-size,14px) - 1px)))}" +
  /* chips 间距写 8px（v762 归一）：原 6px 与 06 行规则同特异性而恒被压掉，是死声明；8px=实际生效值，样式表先后不再影响结果 */
  ".zu-settings .zu-pe4-prev-chips{display:flex;gap:8px;flex-wrap:wrap}" +
  ".zu-settings .zu-pe4-prev-chip{padding:2px 10px;border-radius:999px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:transparent;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-caption,var(--text-ui-caption,calc(var(--ui-font-size,14px) - 1px)));cursor:pointer}" +
  ".zu-settings .zu-pe4-prev-chip:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.1)));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5))}" +
  ".zu-settings .zu-pe4-prev-chip:focus-visible{outline:1px solid var(--zu-ui-c-focus,var(--color-input-border-focused,#57c8ff));outline-offset:1px}" +
  ".zu-settings .zu-pe4-prev-chip[aria-pressed=\"true\"]{border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}" +
  ".zu-settings .zu-lab-head{margin:0 0 8px}" +
  ".zu-settings .zu-lab-badge{display:inline-flex;gap:8px;align-items:center;padding:2px 10px;border-radius:999px;border:1px solid var(--zu-ui-c-warning,var(--color-warning,#d97706));color:var(--zu-ui-c-warning,var(--color-warning,#d97706));font-weight:600;letter-spacing:.08em}" +
  ".zu-settings .zu-lab-badge-note{font-weight:400;letter-spacing:0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
  ".zu-settings .zu-lab-row{display:flex;gap:8px;align-items:flex-start;flex-wrap:wrap;margin:8px 0}" +
  ".zu-settings .zu-lab-lab{min-width:64px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
  ".zu-settings .zu-lab-scenes,.zu-settings .zu-lab-ff,.zu-settings .zu-lab-pres{display:flex;gap:8px;flex-wrap:wrap;align-items:center}" +
  ".zu-settings .zu-lab-scene,.zu-settings .zu-lab-ffbtn,.zu-settings .zu-lab-wx,.zu-settings .zu-lab-fb,.zu-settings .zu-lab-reset,.zu-settings .zu-lab-replay{min-height:32px;padding:4px 10px;border-radius:10px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.08)));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));cursor:pointer}" +
  ".zu-settings .zu-lab-scene[aria-pressed=\"true\"]{border:2px solid var(--zu-ui-c-accent,var(--color-brand,#57c7ff));font-weight:600}" +
  ".zu-settings .zu-lab-scene:focus-visible,.zu-settings .zu-lab-ffbtn:focus-visible,.zu-settings .zu-lab-reset:focus-visible,.zu-settings .zu-lab-replay:focus-visible{outline:1px solid var(--zu-ui-c-focus,var(--color-input-border-focused,#57c8ff));outline-offset:1px}" +
  ".zu-settings .zu-lab-stagebox{margin:8px 0}" +
  ".zu-settings .zu-lab-stage{position:relative;min-height:64px;padding:24px 12px 12px;border-radius:12px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.04)))}" +
  ".zu-settings .zu-lab-stage[data-night=\"1\"]{background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.2)))}" +
  ".zu-settings .zu-lab-stage.zu-lab-still *{animation:none!important;transition:none!important}" +
  ".zu-settings .zu-lab-bubble{position:absolute;top:6px;left:12px;right:12px;margin:0;padding:4px 8px;border-radius:10px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#1a1d24));color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#e9edf4));font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px))}" +
  ".zu-settings .zu-lab-status{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
  ".zu-settings .zu-lab-card{margin-top:8px;padding:8px 10px;border-radius:10px;border:1px dashed var(--zu-ui-c-border,var(--color-border,#ffffff1a));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
  ".zu-settings .zu-lab-loghead{margin:8px 0 4px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
  ".zu-settings .zu-lab-log{max-height:180px;overflow:auto;margin:0;padding-left:20px;font-family:var(--font-mono,ui-monospace,monospace);font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px))}" +
  ".zu-settings .zu-lab-entry{margin:2px 0}" +
  ".zu-settings .zu-hub-tacount{margin:4px 0}" +
  ".zu-settings .zu-hub-taerr{color:var(--zu-ui-c-danger,var(--color-destructive,#ef4444))}";
function petCenterEnsureStyles() {
  var doc = typeof document !== "undefined" ? document : null;
  if (!doc || !doc.createElement || !doc.head) return;
  if (zuPetCenterStyleEl && zuPetCenterStyleEl.isConnected) return;
  var el = doc.createElement("style");
  el.id = "zu-pet4-hub-css";
  try { el.textContent = ZU_PET_CENTER_HUB_CSS; } catch (e) { }
  doc.head.appendChild(el);
  zuPetCenterStyleEl = el;
}
function petCenterRemoveStyles() {
  var el = zuPetCenterStyleEl;
  zuPetCenterStyleEl = null;
  if (el) { try { if (el.parentElement) el.remove(); } catch (e) { } }
}
function petCenterHubBuild(root, sec) {
  petCenterEnsureStyles();
  root.innerHTML = zuPetCenterHubHtml();
  root.setAttribute("data-zu-hub", "1");
  /* 库卡刚被 09 的 zuPetLibSyncPanel 填过、又随骨架重建被换掉：立即按最新库快照重填（签名门控会放行） */
  petCenterListSigBump();
  petCenterWire(root);
  if (typeof zuPetLibSyncPanel === "function") { try { zuPetLibSyncPanel(sec); } catch (eLib) { } }
  var envHost = root.querySelector(".zu-pe4-host");
  if (envHost && typeof zuPetEnv !== "undefined" && zuPetEnv && typeof zuPetEnv.mountHub === "function") {
    try { zuPetEnv.mountHub(envHost, zuPetCenterHub); } catch (eEnv) { }
  }
  var labHost = root.querySelector(".zu-lab-host");
  if (labHost && typeof zuPetLab !== "undefined" && zuPetLab && typeof zuPetLab.mount === "function") {
    try { zuPetLab.mount(labHost); } catch (eLab) { }
  }
  var compPane = petCenterPaneOf(root, "companion");
  if (compPane && typeof zuPetCompanion !== "undefined" && zuPetCompanion && typeof zuPetCompanion.wire === "function") {
    try { zuPetCompanion.wire(compPane, zuPetCenterHub); } catch (eComp) { }
  }
}
function petCenterListSigBump() {
  /* 05-pet-library-ui 的列表签名门控：骨架重建后的新列表节点必须重绘一次。
   * 拼接产物里 petLibListSig 与本分片同闭包（直接赋值生效）；VM 切片沙箱里读不到就跳过。 */
  try {
    if (typeof petLibListSig === "string") petLibListSig = "";
  } catch (e) { }
}

/* ---------- Tab 状态机与滚动会话 ---------- */
function petCenterTabValid(t) {
  if (t && ZU_PET_CENTER_TAB_ALIASES[t]) return ZU_PET_CENTER_TAB_ALIASES[t];
  for (var i = 0; i < ZU_PET_CENTER_TABS.length; i++) if (ZU_PET_CENTER_TABS[i][0] === t) return t;
  return null;
}
function petCenterScrollElOf(root) {
  if (!root || typeof root.closest !== "function") return null;
  var el = null;
  try { el = root.closest(".zu-settings-body"); } catch (e) { el = null; }
  return el && typeof el.scrollTop === "number" ? el : null;
}
function petCenterSaveScroll() {
  if (zuPetCenterScrollEl) zuPetCenterScrolls[zuPetCenterTab] = zuPetCenterScrollEl.scrollTop;
}
function petCenterRestoreScroll(tab) {
  var el = zuPetCenterScrollEl;
  if (!el) return;
  var want = zuPetCenterScrolls[tab] || 0;
  if (el.scrollTop !== want) el.scrollTop = want;
}
/* D+1 F09：预览可见门（边沿时计算，不轮询）= 有效分区(可见且在文档) AND 面板开 AND 环境 Tab。
 * 预览节点/尺寸/renderer/document.hidden 三条件由 env-ui 侧 setPreviewVisible 终审。 */
function petCenterPreviewVisible() {
  var sec = zuPetCenterSec;
  if (!sec || sec.hidden === true || sec.isConnected === false) return false;
  if (zuPetCenterTab !== "environment") return false;
  if (zuPetCenterPanel && !zuPetCenterPanelOpen) return false;
  return true;
}
function petCenterPreviewApply() {
  if (typeof zuPetEnv !== "undefined" && zuPetEnv && typeof zuPetEnv.setPreviewVisible === "function") {
    try { zuPetEnv.setPreviewVisible(petCenterPreviewVisible()); } catch (ePv) { }
  }
}
function petCenterApplyTab() {
  var root = petCenterRootOf(zuPetCenterSec);
  if (!root) return;
  var panes = root.querySelectorAll(".zu-pet3-pane");
  for (var i = 0; i < panes.length; i++) {
    panes[i].hidden = panes[i].getAttribute("data-pane") !== zuPetCenterTab;
  }
  /* D+ REPRO-04 / D+1 F09：预览可见性走完整门（分区+面板+Tab）——切走立即停车、切回按真实可见性恢复 */
  petCenterPreviewApply();
  var tabs = root.querySelectorAll(".zu-pet3-tab");
  for (var t = 0; t < tabs.length; t++) {
    var on = tabs[t].getAttribute("data-pane") === zuPetCenterTab;
    tabs[t].setAttribute("aria-selected", on ? "true" : "false");
    if (tabs[t].setAttribute) tabs[t].setAttribute("tabindex", on ? "0" : "-1");
  }
}
function petCenterWatchPanel(root) {
  var panel = null;
  try { panel = root.closest(".zu-settings"); } catch (e) { panel = null; }
  if (panel !== zuPetCenterPanel) {
    zuPetCenterPanel = panel;
    zuPetCenterPanelOpen = !!(panel && panel.classList && panel.classList.contains("open"));
    petCenterPreviewApply();   /* 新面板：首开沿（openSettings 先置 .open 再 syncPanel） */
    return;
  }
  var open = !!(panel && panel.classList && panel.classList.contains("open"));
  if (open && !zuPetCenterPanelOpen) {
    petCenterRestoreScroll(zuPetCenterTab);   /* 关闭再开：恢复会话滚动位置（Tab 本就保留） */
  }
  zuPetCenterPanelOpen = open;
  petCenterPreviewApply();   /* 每次既有 sync 拍跟随面板开/关与分区可见性（无轮询，骑既有拍） */
}

/* ---------- 伙伴区：上场状态 / 行装饰 / 行菜单 ---------- */
function petCenterStageSummary() {
  var hubState = pc4HubState;
  var roster = hubState && Array.isArray(hubState.roster) ? hubState.roster : (hubState && hubState.roster && Array.isArray(hubState.roster.keys) ? hubState.roster.keys : null);
  var st = petCenterLibState();
  var cfg = st && st.config;
  var enabled = (cfg && cfg.enabledCustomIds) || [];
  var classic = (typeof state === "object" && state && state.mascotRoster) || {};
  var n = 0;
  var keys = ["g", "c", "k", "d", "w"];
  for (var i = 0; i < keys.length; i++) if (classic[keys[i]]) n++;
  if (classic.m) n += 3;
  n += enabled.length;
  if (roster) n = roster.length;   /* V2 运行态在场阵容优先（含 classic 键） */
  if (typeof petLibPendingAddCount === "function") {
    try { n += petLibPendingAddCount(); } catch (eP) { }
  }
  if (n > 16) n = 16;
  return n;
}
function petCenterSyncRoster(sec) {
  var root = petCenterRootOf(sec);
  if (!root) return;
  var state = zuPetCenterHub.refreshState();
  var count = root.querySelector(".zu-hub-stagecount");
  if (count) count.textContent = L("全阵容 " + petCenterStageSummary() + "/16 只上场", petCenterStageSummary() + "/16 actors on stage");
  var primary = root.querySelector(".zu-hub-primary");
  if (primary) {
    var pk = zuPetCenterHub.ready() ? zuPetCenterHub.value("roster.primaryPetKey") : null;
    if (!pk && state && typeof state.primaryKey === "string" && state.primaryKey) pk = state.primaryKey;   /* doc 未设时回落运行态主伙伴 */
    primary.textContent = pk ? L("主伙伴：", "Primary: ") + petCenterPkgName(petCenterLibState(), pk) : L("主伙伴：未设置", "Primary: not set");
  }
  var note = root.querySelector(".zu-hub-note");
  if (note) {
    var text = pc4HubNote || (!pc4CenterApi() ? petCenterFacadeMissing() : (zuPetCenterHub.ready() ? "" : petCenterCfgWait()));
    if (note.textContent !== text) note.textContent = text;
    note.hidden = !text;
  }
  petCenterApplyList(sec);
  petCenterSyncChatCard(root);
  petCenterModelsEnsure();
}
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
  if (name && typeof name.setAttribute === "function") name.setAttribute("title", disp);
  var primary = zuPetCenterHub.ready() ? zuPetCenterHub.value("roster.primaryPetKey") : null;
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
  if (zuPetCenterPage > maxPage) zuPetCenterPage = maxPage;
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
    try { petLibDrawThumbs(card, st.packages || []); } catch (eT) { }
  }
}
function petCenterRowSubtitle(key) {
  var st = petCenterLibState();
  var cfg = st && st.config;
  var enabled = (cfg && cfg.enabledCustomIds) || [];
  var state = enabled.indexOf(key) >= 0 ? L("上场中", "Active") : L("休息中", "Resting");
  var stateInfo = pc4HubState;
  var rKeys = stateInfo && Array.isArray(stateInfo.roster) ? stateInfo.roster : (stateInfo && stateInfo.roster && Array.isArray(stateInfo.roster.keys) ? stateInfo.roster.keys : null);
  if (rKeys && rKeys.indexOf(key) >= 0) state = L("上场中", "Active");
  var primary = zuPetCenterHub.ready() ? zuPetCenterHub.value("roster.primaryPetKey") : null;
  if (primary === key) state = L("主伙伴 · ", "Primary · ") + state;
  return state;
}
function petCenterRowMenu(key, anchorEl) {
  if (typeof zuPetMenu === "undefined" || !zuPetMenu || typeof zuPetMenu.open !== "function") return;
  var st = petCenterLibState();
  var primary = zuPetCenterHub.ready() ? zuPetCenterHub.value("roster.primaryPetKey") : null;
  var isPrimary = primary === key;
  var rect = null;
  if (anchorEl && typeof anchorEl.getBoundingClientRect === "function") {
    try { rect = anchorEl.getBoundingClientRect(); } catch (eR) { rect = null; }
  }
  zuPetMenu.open({
    anchorRect: rect || { left: 8, top: 8, width: 0, height: 0 },
    title: petCenterPkgName(st, key),
    subtitle: petCenterRowSubtitle(key),
    items: [
      { id: "primary", label: L("设为主伙伴", "Set as primary pet"), disabled: isPrimary || !zuPetCenterHub.ready(), reason: isPrimary ? L("已经是主伙伴", "Already the primary pet") : petCenterFacadeMissing() },
      { id: "persona", label: L("人格与睡姿…", "Persona & sleep pose…"), disabled: !zuPetCenterHub.ready(), reason: petCenterFacadeMissing() },
      { id: "detail", label: L("详情", "Details") },
      { id: "offstage", label: L("下场", "Send off stage"), disabled: !zuPetCenterHub.ready(), reason: petCenterFacadeMissing() },
      { sep: true },
      { id: "remove", label: L("移除素材", "Remove asset"), danger: true }
    ],
    onSelect: function (id) { petCenterRowAction(id, key, anchorEl); },
    opener: anchorEl || null
  });
}
function petCenterRowAction(id, key, anchorEl) {
  if (!zuPetCenterHub.ready()) return;
  if (id === "primary") {
    zuPetCenterHub.apply("roster.primaryPetKey", key);
    zuPetCenterHub.submit();
  } else if (id === "persona") {
    petCenterPersonaDlg(key, anchorEl);
  } else if (id === "detail") {
    petCenterDetailDlg(key, anchorEl);
  } else if (id === "offstage") {
    var cur = zuPetCenterHub.value("roster.enabledKeys");
    var keys = Array.isArray(cur) ? cur.slice() : [];
    var at = keys.indexOf(key);
    if (at >= 0) keys.splice(at, 1);
    zuPetCenterHub.apply("roster.enabledKeys", keys);
    zuPetCenterHub.submit();
  } else if (id === "remove" && typeof petLibRemoveAsk === "function") {
    petLibRemoveAsk(key);   /* 破坏操作复用既有 zuConfirm 通道（素材安装链） */
  }
}

/* ---------- 轻量对话框（详情 / 人格与睡姿）：body 级单例，关闭即摘 ---------- */
function petCenterCloseDlg() {
  var el = petCenterDlgEl;
  petCenterDlgEl = null;
  if (el) { try { if (el.parentElement) el.remove(); } catch (e) { } }
}
function petCenterOpenDlg(build) {
  var doc = typeof document !== "undefined" ? document : null;
  if (!doc || !doc.body) return;
  petCenterCloseDlg();
  var root = doc.createElement("div");
  root.className = "zu-pet3-dlg";
  try { root.style.setProperty("-webkit-app-region", "no-drag"); } catch (eNd) { }
  var card = doc.createElement("div");
  card.className = "zu-pet3-dlgcard";
  root.appendChild(card);
  root.addEventListener("mousedown", function (ev) { if (ev.target === root) petCenterCloseDlg(); });
  build(card, petCenterCloseDlg);
  doc.body.appendChild(root);
  petCenterDlgEl = root;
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
    if (anchorEl && typeof anchorEl.focus === "function") { try { x.focus(); } catch (eF) { } }
  });
}
/* 人格编辑（D5 伙伴行「选中卡片进入人格编辑」）：六人格 preset + 自由 AI 人设（≤2000 码点）+
 * 睡姿；一次 patch 提交 pets.<key> 三叶。 */
function petCenterPersonaDlg(key, anchorEl) {
  if (!zuPetCenterHub.ready()) return;
  petCenterOpenDlg(function (card, close) {
    var doc = typeof document !== "undefined" ? document : null;
    var st = petCenterLibState();
    var head = doc.createElement("div");
    head.className = "zu-pet3-dlghead";
    var t = doc.createElement("strong");
    t.textContent = L("人格与睡姿 · ", "Persona & sleep pose · ") + petCenterPkgName(st, key);
    head.appendChild(t);
    card.appendChild(head);
    var note = doc.createElement("div");
    note.className = "zu-pet3-dlgnote";
    note.textContent = L("人设只随聊天请求发送（≤2000 字），不上传、不进日志。", "Sent only with chat requests (≤2000 chars); never uploaded or logged.");
    card.appendChild(note);
    var presetSel = doc.createElement("select");
    presetSel.className = "zu-pet3-sel";
    presetSel.setAttribute("aria-label", L("人格预设", "Persona preset"));
    var curPreset = zuPetCenterHub.value("pets." + key + ".personaPreset") || "default";
    for (var i = 0; i < ZU_PET_CENTER_PERSONA_PRESETS.length; i++) {
      var o = doc.createElement("option");
      o.value = ZU_PET_CENTER_PERSONA_PRESETS[i][0];
      o.textContent = L(ZU_PET_CENTER_PERSONA_PRESETS[i][1], ZU_PET_CENTER_PERSONA_PRESETS[i][2]);
      if (curPreset === o.value) o.selected = true;
      presetSel.appendChild(o);
    }
    card.appendChild(presetSel);
    var ta = doc.createElement("textarea");
    ta.className = "zu-pet3-dlgta";
    ta.setAttribute("aria-label", L("自由 AI 人设", "Free-form persona"));
    var curText = zuPetCenterHub.value("pets." + key + ".personaText");
    ta.value = typeof curText === "string" ? curText : "";
    card.appendChild(ta);
    var counter = doc.createElement("div");
    counter.className = "zu-pet3-dlgnote zu-hub-tacount";
    card.appendChild(counter);
    var poseSel = doc.createElement("select");
    poseSel.className = "zu-pet3-sel";
    poseSel.setAttribute("aria-label", L("睡姿", "Sleep pose"));
    var poses = [["inherit", "跟随全局默认", "Follow global default"], ["crouch", "蹲睡", "Crouch"], ["prone", "趴睡", "Prone"]];
    var curPose = zuPetCenterHub.value("pets." + key + ".sleepPose") || "inherit";
    for (var p = 0; p < poses.length; p++) {
      var op = doc.createElement("option");
      op.value = poses[p][0];
      op.textContent = L(poses[p][1], poses[p][2]);
      if (curPose === op.value) op.selected = true;
      poseSel.appendChild(op);
    }
    card.appendChild(poseSel);
    var err = doc.createElement("div");
    err.className = "zu-pet3-dlgnote zu-hub-taerr";
    card.appendChild(err);
    var foot = doc.createElement("div");
    foot.className = "zu-pet3-dlgfoot";
    var clear = doc.createElement("button");
    clear.type = "button";
    clear.className = "zu-pet3-dlgbtn";
    clear.textContent = L("清除人设", "Clear persona");
    var save = doc.createElement("button");
    save.type = "button";
    save.className = "zu-pet3-dlgbtn zu-pet3-primary";
    save.textContent = L("保存", "Save");
    foot.appendChild(clear);
    foot.appendChild(save);
    card.appendChild(foot);
    function syncCount() {
      var n = petCenterCodePoints(ta.value);
      counter.textContent = L("码点数：" + n + " / 2000", "Code points: " + n + " / 2000");
      var tooLong = n > 2000;
      save.disabled = tooLong;
      err.textContent = tooLong ? L("人设超过 2000 码点，请精简后再保存。", "The persona exceeds 2000 code points; shorten it before saving.") : "";
      return !tooLong;
    }
    syncCount();
    ta.addEventListener("input", syncCount);
    function applyPersona(preset, text, pose) {
      zuPetCenterHub.apply("pets." + key + ".personaPreset", preset);
      zuPetCenterHub.apply("pets." + key + ".personaText", text);
      zuPetCenterHub.apply("pets." + key + ".sleepPose", pose);
      zuPetCenterHub.submit(function (out) {
        if (out && out.ok !== true) petCenterOpenPersonaError(out);
        else petCenterResync();
      });
    }
    save.addEventListener("click", function () {
      if (!syncCount()) return;
      applyPersona(String(presetSel.value), String(ta.value == null ? "" : ta.value), String(poseSel.value));
      close();
    });
    clear.addEventListener("click", function () {
      ta.value = "";
      applyPersona("default", "", String(poseSel.value));
      close();
    });
    try { ta.focus(); } catch (eF) { }
  });
}
function petCenterOpenPersonaError(out) {
  var msg = out && out.error === "invalid"
    ? L("有字段未通过校验（" + petCenterEscHtml(String(out.path || "")) + "），已还原为可用值。", "Some fields failed validation (" + petCenterEscHtml(String(out.path || "")) + "); values restored.")
    : L("保存失败，请重试。", "Save failed; please retry.");
  petCenterOpenDlg(function (card, close) {
    var doc = typeof document !== "undefined" ? document : null;
    var head = doc.createElement("div");
    head.className = "zu-pet3-dlghead";
    var t = doc.createElement("strong");
    t.textContent = L("保存人设失败", "Could not save the persona");
    var x = doc.createElement("button");
    x.type = "button";
    x.className = "zu-pet3-dlgx";
    x.setAttribute("aria-label", L("关闭", "Close"));
    x.textContent = "✕";
    x.addEventListener("click", close);
    head.appendChild(t);
    head.appendChild(x);
    card.appendChild(head);
    var note = doc.createElement("div");
    note.className = "zu-pet3-dlgnote";
    note.textContent = msg;
    card.appendChild(note);
  });
}

/* ---------- 手动聊天配置（伙伴区；T125/T126） ---------- */
function petCenterModelKey(pid, mid) { return JSON.stringify([String(pid), String(mid)]); }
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
function petCenterModelFind(groups, pid, mid) {
  var want = String(mid).toLowerCase();
  for (var i = 0; i < groups.length; i++) {
    if (groups[i].providerId !== pid) continue;
    for (var j = 0; j < groups[i].models.length; j++) if (groups[i].models[j].toLowerCase() === want) return groups[i].models[j];
  }
  return null;
}
function petCenterModelSelRender(el, groups, savedPair) {
  var doc = typeof document !== "undefined" ? document : null;
  if (!doc || !doc.createElement) return;
  var sig = JSON.stringify([groups, savedPair, L("zh", "en")]);
  if (el.__zuSig === sig) return;
  el.__zuSig = sig;
  petCenterClearChildren(el);
  for (var i = 0; i < groups.length; i++) {
    var g = groups[i], grp = doc.createElement("optgroup"), label = g.name || g.providerId;
    grp.setAttribute("label", label);
    for (var j = 0; j < g.models.length; j++) {
      var o = doc.createElement("option");
      o.value = petCenterModelKey(g.providerId, g.models[j]);
      o.textContent = groups.length > 1 ? g.models[j] + " · " + label : g.models[j];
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
function petCenterSyncChatCard(root) {
  var modeSel = root.querySelector(".zu-hub-chatmode");
  if (!modeSel) return;
  var note = root.querySelector(".zu-hub-modelnote");
  var useLocal = root.querySelector(".zu-hub-uselocal");
  var modelRow = root.querySelector(".zu-hub-modelrow");
  var ready = zuPetCenterHub.ready();
  modeSel.disabled = !ready;
  var mode = ready ? zuPetCenterHub.value("chat.mode") : "follow";
  if (ready && modeSel.value !== String(mode)) modeSel.value = String(mode);
  var fixed = mode === "fixed";
  if (modelRow) modelRow.hidden = !fixed;
  var savedPair = null;
  var canon = null;
  var groups = petCenterModelGroups(zuPetCenterModels.list || []);
  if (fixed && ready) {
    var pid = zuPetCenterHub.value("chat.providerId");
    var mid = zuPetCenterHub.value("chat.modelId");
    if (typeof pid === "string" && pid && typeof mid === "string" && mid) {
      savedPair = [pid, mid];
      canon = petCenterModelFind(groups, pid, mid);
    }
  }
  var sel = root.querySelector(".zu-hub-modelsel");
  if (sel) {
    sel.disabled = !ready || !fixed;
    petCenterModelSelRender(sel, groups, fixed && !canon ? savedPair : null);
    var want = fixed ? (canon ? petCenterModelKey(savedPair[0], canon) : (savedPair ? petCenterModelKey(savedPair[0], savedPair[1]) : "")) : "";
    if (want && sel.value !== want) sel.value = want;
  }
  var text = "";
  var savedUnavailable = false;
  if (!ready) text = petCenterCfgWait();
  else if (zuPetCenterModels.unavailable && !zuPetCenterModels.list) text = L("可用模型列表需更新主进程后可用；本地入口始终可用。", "The model list needs an updated main process; the local entry is always available.");
  else if (!fixed) text = mode === "local"
    ? L("本地模式：固定句式回复，不依赖 AI 能力或预算。", "Local mode: canned replies; no AI capability or budget needed.")
    : L("跟随当前会话的模型，或从可用模型里固定一个；本地入口始终可用。", "Follow the session model or pin one; the local entry is always available.");
  else if (zuPetCenterModels.failed && !zuPetCenterModels.list) text = L("可用模型列表读取失败，稍后自动重试。", "Could not read the model list; retrying later.");
  else if (!zuPetCenterModels.list) text = L("正在读取可用模型…", "Loading available models…");
  else if (savedPair && !canon) { savedUnavailable = true; text = L("已保存模型不可用：不在当前候选列表里，聊天会报模型不可用；请重新选择或改用本地。", "Saved model unavailable: not in the current candidates, chat will report it unavailable. Pick another or switch to local."); }
  else if (!groups.length) text = L("没有可选的模型：需要带 API Key 的自定义供应商，或凭据可用的套餐；本地入口始终可用。", "No selectable models: add a custom provider with an API key, or sign in to a plan; the local entry is always available.");
  else text = L("已保存的固定模型在候选列表中。", "The saved fixed model is in the candidate list.");
  if (note && note.textContent !== text) note.textContent = text;
  if (useLocal) {
    useLocal.hidden = !(fixed && (savedUnavailable || zuPetCenterModels.unavailable));
    useLocal.disabled = !ready;
  }
  /* data-chat 控件回填（保存失败/CAS 回执后按权威文档回显；保存失败不静默保留越界值） */
  var els = root.querySelectorAll("[data-chat]");
  for (var i = 0; i < els.length; i++) {
    (function (el) {
      var path = el.getAttribute("data-chat");
      if (!path || !ready) { el.disabled = el.disabled || !ready; return; }
      var v = zuPetCenterHub.value(path);
      if (el.tagName === "SELECT") { if (v != null && el.value !== String(v)) el.value = String(v); }
      else if (el.tagName === "INPUT" && el.type === "range") {
        if (typeof v === "number" && isFinite(v) && el.value !== String(v)) el.value = String(v);
        if (el.parentNode && typeof el.parentNode.querySelector === "function") {
          var val = el.parentNode.querySelector(".zu-pet3-val");
          if (val) val.textContent = String(el.value);
        }
      }
    })(els[i]);
  }
}
function petCenterModelsEnsure() {
  var st = zuPetCenterModels;
  if (st.loading) return;
  var now = Date.now();
  if (now < st.nextAt) return;
  if (st.list && now - st.at < ZU_PET_CENTER_MODELS_TTL_MS) return;
  if (typeof zuPetClient === "undefined" || !zuPetClient) { st.unavailable = true; return; }
  if (typeof zuPetClient.pc4ChatModels !== "function") { st.unavailable = true; return; }   /* T126：能力缺失显真实原因 */
  st.loading = true;
  var serial = ++st.serial;
  zuPetClient.pc4ChatModels(function (res) {
    if (serial !== st.serial) return;
    st.loading = false;
    if (res && res.ok === true && Array.isArray(res.models)) {
      st.list = res.models;
      st.at = Date.now();
      st.failed = false;
      st.unavailable = false;
    } else {
      st.failed = true;
      st.nextAt = Date.now() + ZU_PET_CENTER_MODELS_RETRY_MS;
      st.unavailable = !!(res && (res.error === "model_unavailable" || res.error === "unsupported"));
    }
    petCenterResync();
  });
}
function petCenterChatCardChange(e) {
  var el = e && e.target;
  if (!el || !el.getAttribute) return;
  var path = el.getAttribute("data-chat");
  if (!path || !zuPetCenterHub.ready()) return;
  var value;
  if (el.tagName === "SELECT") value = String(el.value == null ? "" : el.value);
  else if (el.tagName === "INPUT" && el.type === "range") { value = parseInt(el.value, 10); if (!isFinite(value)) return; }
  else value = String(el.value == null ? "" : el.value);
  if (path === "chat.mode" && value === "fixed" && !petCenterFixedPickable()) { petCenterResync(); return; }
  zuPetCenterHub.apply(path, value);
  if (path === "chat.mode" && value !== "fixed") {
    /* 切离 fixed：身份键清空（fixed 模式要求非空身份，主进程校验跨字段） */
    zuPetCenterHub.apply("chat.providerId", null);
    zuPetCenterHub.apply("chat.modelId", null);
  }
  zuPetCenterHub.submit();
}
function petCenterFixedPickable() {
  return !!(zuPetCenterModels.list && petCenterModelGroups(zuPetCenterModels.list).length);
}
function petCenterModelSelChange(e) {
  var el = e && e.target;
  if (!el || !el.classList || !el.classList.contains("zu-hub-modelsel") || !zuPetCenterHub.ready()) return;
  var pair = null;
  try {
    var p = JSON.parse(String(el.value));
    if (Array.isArray(p) && p.length === 2 && typeof p[0] === "string" && p[0] && typeof p[1] === "string" && p[1]) pair = p;
  } catch (eJ) { pair = null; }
  if (!pair) { petCenterResync(); return; }
  zuPetCenterHub.apply("chat.mode", "fixed");
  zuPetCenterHub.apply("chat.providerId", pair[0]);
  zuPetCenterHub.apply("chat.modelId", pair[1]);
  zuPetCenterHub.submit();
}
function petCenterUseLocalClick() {
  if (!zuPetCenterHub.ready()) return;
  zuPetCenterHub.apply("chat.mode", "local");
  zuPetCenterHub.apply("chat.providerId", null);
  zuPetCenterHub.apply("chat.modelId", null);
  zuPetCenterHub.submit();
}

/* ---------- 接线（root 每次重建后一次） ---------- */
var zuPetCenterQuery = "";         /* 搜索词（名称/ID 子串，不区分大小写） */
var zuPetCenterPage = 0;           /* 列表当前页（0 起） */
var zuPetCenterFilter = "all";     /* all|active|rest|v1|v2 */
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
    zuPetCenterPage = 0;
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
  var chatCard = root.querySelector(".zu-hub-chat");
  if (chatCard) {
    chatCard.addEventListener("change", petCenterChatCardChange);
    var modelSel = chatCard.querySelector(".zu-hub-modelsel");
    if (modelSel) modelSel.addEventListener("change", petCenterModelSelChange);
    var useLocal = chatCard.querySelector(".zu-hub-uselocal");
    if (useLocal) useLocal.addEventListener("click", petCenterUseLocalClick);
    var ranges = chatCard.querySelectorAll(".zu-pet3-range");
    for (var r = 0; r < ranges.length; r++) {
      (function (rg) {
        rg.addEventListener("input", function () {
          if (!rg.parentNode || typeof rg.parentNode.querySelector !== "function") return;
          var v = rg.parentNode.querySelector(".zu-pet3-val");
          if (v) v.textContent = String(rg.value);
        });
      })(ranges[r]);
    }
  }
  /* 滚动会话：监听挂滚动容器（面板级，dispose 摘除） */
  var scrollEl = petCenterScrollElOf(root);
  if (scrollEl && scrollEl !== zuPetCenterScrollEl) {
    petCenterDetachScroll();
    zuPetCenterScrollEl = scrollEl;
    zuPetCenterOnScroll = function () { petCenterSaveScroll(); };
    if (typeof scrollEl.addEventListener === "function") scrollEl.addEventListener("scroll", zuPetCenterOnScroll, { passive: true });
  } else if (!scrollEl) {
    petCenterDetachScroll();
  }
}
function petCenterDetachScroll() {
  if (zuPetCenterScrollEl && zuPetCenterOnScroll && typeof zuPetCenterScrollEl.removeEventListener === "function") {
    try { zuPetCenterScrollEl.removeEventListener("scroll", zuPetCenterOnScroll); } catch (e) { }
  }
  zuPetCenterScrollEl = null;
  zuPetCenterOnScroll = null;
}
function petCenterResync() {
  var sec = zuPetCenterSec;
  if (sec && sec.isConnected !== false && typeof zuPetCenter.sync === "function") {
    try { zuPetCenter.sync(sec); } catch (e) { }
  }
}

/* ---------- 门面 ---------- */
var zuPetCenter = {
  mount: function (sectionEl) { return this.sync(sectionEl); },
  sync: function (el) {
    var sec = petCenterSecOf(el);
    if (!sec) return false;
    var root = petCenterRootOf(sec);
    if (!root) return false;
    zuPetCenterSec = sec;
    var fresh = root.getAttribute("data-zu-hub") !== "1";
    if (fresh) {
      petCenterDetachScroll();   /* 语言重建/开面板的新 DOM：旧滚动容器已随 innerHTML 重建脱离 */
      petCenterWrapDrawThumbs();
      petCenterHubBuild(root, sec);
    }
    petCenterWatchPanel(root);
    petCenterApplyTab();
    if (fresh) petCenterRestoreScroll(zuPetCenterTab);
    petCenterHubEnsure();
    petCenterSyncRoster(sec);
    var compPane = petCenterPaneOf(root, "companion");
    if (compPane && typeof zuPetCompanion !== "undefined" && zuPetCompanion && typeof zuPetCompanion.sync === "function") {
      try { zuPetCompanion.sync(compPane, zuPetCenterHub); } catch (eC) { }
    }
    if (typeof zuPetEnv !== "undefined" && zuPetEnv && typeof zuPetEnv.syncHub === "function") {
      try { zuPetEnv.syncHub(); } catch (eE) { }
    }
    if (typeof zuPetLab !== "undefined" && zuPetLab && typeof zuPetLab.sync === "function") {
      try { zuPetLab.sync(); } catch (eL) { }
    }
    return true;
  },
  setTab: function (t) {
    var tab = petCenterTabValid(t);
    if (!tab) return;   /* 非法值忽略：保留当前 Tab（UI session） */
    if (tab === zuPetCenterTab) return;
    petCenterSaveScroll();   /* 离开前保存滚动位置 */
    zuPetCenterTab = tab;
    petCenterApplyTab();
    petCenterRestoreScroll(tab);
  },
  getTab: function () { return zuPetCenterTab; },
  endPeek: function () {
    /* D+1 F09：closeSettings 的唯一真实触点——面板关闭即完整停预览（撤句柄+撤登记），
     * 重开由 openSettings→syncPanel→watchPanel/applyTab 门沿恢复。 */
    if (typeof zuPetEnv !== "undefined" && zuPetEnv && typeof zuPetEnv.setPreviewVisible === "function") {
      try { zuPetEnv.setPreviewVisible(false); } catch (ePeek) { }
    }
  },
  dispose: function () {
    if (zuPetCenterUnsub) { try { zuPetCenterUnsub(); } catch (e0) { } zuPetCenterUnsub = null; }
    petCenterDetachScroll();
    petCenterRemoveStyles();
    petCenterCloseDlg();
    if (typeof zuPetCompanion !== "undefined" && zuPetCompanion && typeof zuPetCompanion.dispose === "function") { try { zuPetCompanion.dispose(); } catch (e1) { } }
    if (typeof zuPetEnv !== "undefined" && zuPetEnv && typeof zuPetEnv.unmountHub === "function") { try { zuPetEnv.unmountHub(); } catch (e2) { } }
    if (typeof zuPetLab !== "undefined" && zuPetLab && typeof zuPetLab.unmount === "function") { try { zuPetLab.unmount(); } catch (e3) { } }
    zuPetCenterModels.serial++;
    zuPetCenterModels.loading = false;
    pc4HubBusy = false;
    pc4HubStateBusy = false;
    pc4HubStateAt = 0;
    pc4HubStateSig = "";
    zuPetCenterSec = null;
    zuPetCenterPanel = null;
    zuPetCenterPanelOpen = false;
  }
};

/* ---------- boot（12 分片随首个实例幂等启动）：订阅推送，库变化与配置 push 都即时回填 ---------- */
function petCenterOnPush(msg) {
  if (typeof stale === "function" && stale()) { zuPetCenter.dispose(); return; }
  if (!msg || typeof msg !== "object") return;
  var k = msg.kind;
  if (k === "view" || k === "config" || k === "ready") petCenterResync();   /* 库/旧配置帧：列表与卡回填 */
  /* V2 配置 push：仅在 pc4-config（视图已吸收）或非 pc4-evt 的 revision 变更时拉一次，避免双 fetch */
  if (k === "pc4-config") {
    if (typeof msg.revision === "number") pc4HubKnownRev = msg.revision;
    zuPetCenterHub.refresh();
  } else if (k !== "pc4-evt" && typeof msg.configRevision === "number" && msg.configRevision !== pc4HubKnownRev) {
    pc4HubKnownRev = msg.configRevision;
    zuPetCenterHub.refresh();
  }
}
function zuPetCenterBoot() {
  if (zuPetCenterUnsub) return;
  if (typeof stale === "function" && stale()) return;
  petCenterWrapDrawThumbs();
  if (typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.subscribe === "function") {
    try { zuPetCenterUnsub = zuPetClient.subscribe(petCenterOnPush); } catch (e) { zuPetCenterUnsub = null; }
  }
}
