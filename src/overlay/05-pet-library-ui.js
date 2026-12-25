/* src/overlay/05-pet-library-ui.js —— 像素伙伴「我的宠物」卡与「添加宠物」弹窗（宠物库 UI，v554）。
 * 归属 H（设置 UX / 文案 / 无障碍）。数据只来自 zuPetClient（05-pet-client.js，合同 §10.1）；
 * 缩略图经 zuPetCreateSpriteAdapter（05-pet-sprite.js）画 idle 首帧；破坏性确认走既有 zuConfirm。
 * 导出面：zuPetLibOpenModal / Close / SyncPanel / PanelClick / Boot + zuPetLibNotice（卡状态区，
 * §10.4 增补，09 超限提示与 09 预设「全员休息」→ zuPetLibRestAll 均经它）；启用上限口径唯一归
 * G 的 zuMascotCapCheck()，本分片不另造计数。
 * 顶层零副作用：本分片顶层只有 var 与 function 声明，不读 document/window、不起定时器、不注册监听；
 * zuPetLibBoot 由 12 分片 spawnInstance 末尾幂等调用（订阅 zuPetClient 推送 + 暴露 __zusagePetLibUi 门面）。
 * 弹框是文档级单例 .zu-pet-lib-dlg（role=dialog + aria-modal + Tab 焦点陷阱 + Esc 中止在途任务 +
 * opener 焦点归还；打开代际 petLibEpoch 作废迟到回执，过期结果不得重开面板）。样式在 06 分片
 * mascot 样式块之后，由主 Agent 按合同 §10.4 实施九处登记与 CSS 插入。
 * 硬纪律（合同 §11）：全文（含注释）不含字面量定时器开启调用与 createVisibleInterval 字样（statusRotator
 * 切片计数断言）；JS 形参不叫 body；颜色/字号/层级一律 Token（声明见 06 分片 CSS 片段）；文案经 L()、
 * 转义经 zuEsc、图标经 zuIcon；错误码文案按合同 §4 的 PET_ERR 全表（H-strings.md 为文案源）。 */
var petLibModalEl = null;        /* 弹框根 .zu-pet-lib-dlg（打开期间挂 body，关闭即摘除重建） */
var petLibModalCard = null;      /* 弹框卡片 */
var petLibRefs = null;           /* 弹框区域引用：x/inp/status/plan/foot/paneOnline/paneLocal */
var petLibM = null;              /* 弹框运行态；关闭置 null，回执按 epoch 丢弃 */
var petLibEpoch = 0;             /* 打开代际：每次 open 递增；在途回执据 captured epoch 判过期 */
var petLibOpener = null;         /* 打开时的焦点元素，关闭时归还 */
var petLibKeyBound = false;
var petLibPanelRef = null;       /* 最近一次 sync 的设置面板（推送后被动重 sync） */
var petLibListSig = "";          /* 宠物列表签名（lang+libRev+每项 key:format:enabled；门控整列表重绘） */
var petLibProbed = false;        /* 每代只 probe 一次 */
var petLibUnsub = null;
var petLibInFlightAdds = [];     /* 在途启用第三方宠物的登记表（{ key }），纳入 zuMascotCapCheck 防并发超 16；仅在真实发起启用请求前登记、结算回调拉起下一条前释放，排队中的意图不提前登记 */
var petLibCfgInFlight = null;    /* 当前在途的 pet-config-set 条目（同一时刻最多 1 条） */
var petLibCfgPending = null;     /* 在途期间到来的最后一个待发意图（在途结算后按当时最新 st.config 求值并发送） */
var petLibSuspendedNotice = false; /* 设置卡状态区当前是否展示着窗口挂起的中性提示 */
var PET_LIB_DEFAULT_CAPS = { maxVisible: 16, maxPackages: 50, maxTotalBytes: 134217728 };   // v557 起 maxVisible 16（原 8）
var PET_LIB_BUILTIN_KEY = "local-glm-girl";            /* v558 内置素材包（服务端 seedBuiltinPackage 落库；specs/pet-library.md「内置素材包」） */
var PET_LIB_BUILTIN_HINT_LS = "zusage3.petBuiltinHint";   /* 横幅关闭标记：纯展示偏好，存 localStorage */
function petLibLsGet(k, d) { try { return localStorage.getItem(k) ?? d; } catch (e) { return d; } }
function petLibLsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { } }
var PET_LIB_FOCUS_SEL = "button,input,select,textarea,[tabindex]";
/* 画廊落地页（只读外链，走 window.zcode.openExternal；以 A 的画廊取证为准）：
 * v562 起 Petdex 统一指向 /zh/collections（用户指定）；codexpet v561 起指向 /#gallery（用户指定）。 */
var PET_LIB_URL_CODEXPET = "https://codexpet.top/#gallery";   /* v561：用户指定指向画廊合集页 */
var PET_LIB_URL_PETDEX = "https://petdex.dev/zh/collections";
var PET_LIB_URL_CODEXPETS = "https://codex-pets.net/";   /* v572：用户指定第三渠道（npm codex-pets 同源画廊） */

/* ---------- 客户端与基础 ---------- */
function petLibClient() {
  return typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.get === "function" ? zuPetClient : null;
}
function petLibSupported() {
  var c = petLibClient();
  try { return !!(c && c.get() && c.get().supported === true); } catch (e) { return false; }
}
function petLibState() {
  var c = petLibClient();
  try { return c ? c.get() : null; } catch (e) { return null; }
}
function petLibLang() {
  return typeof state === "object" && state && state.lang === "en" ? "en" : "zh";
}
/* zuEsc 基准只转 & 与 <；文本位补 >，属性位再补 "。null/undefined 归一为空串（zuEsc 会 String(null)）。 */
function petLibEsc(v, o) {
  return zuEsc(v == null ? "" : v, o || { gt: true });
}
function petLibMib(bytes) {
  var v = (Number(bytes) || 0) / 1048576;
  return v >= 10 ? String(Math.round(v)) : v.toFixed(1);
}

/* ---------- 文案（合同 §4 PET_ERR 全表 + warnings；H-strings.md 为源） ---------- */
function petLibProviderLabel(provider) {
  if (provider === "awesome-codex-pet") return "Awesome Codex Pet";
  if (provider === "petdex") return "Petdex";
  if (provider === "codex-pet-share") return "Codex Pets";
  if (provider === "local") return L("本地导入", "Local import");
  return L("未知", "Unknown");
}
function petLibFormatText(format) {
  return format === 2 ? L("格式 V2", "Format V2") : L("格式 V1", "Format V1");
}
function petLibPhaseText(phase) {
  if (phase === "download") return L("下载中…", "Downloading…");
  if (phase === "verify") return L("校验中…", "Verifying…");
  if (phase === "save") return L("保存中…", "Saving…");
  return "";
}
function petLibWarningText(code) {
  if (code === "legacy_v2_normalized") return L("缺版本号的历史 V2 素材，将按 V2 导入。", "A legacy V2 asset without a version number; it will be imported as V2.");
  if (code === "no_upstream_checksum") return L("来源未提供校验和，安装时将校验本地文件哈希。", "The source provides no checksum; the local file hash is verified on install.");
  if (code === "id_normalized") return L("宠物 ID 已自动规范化（小写字母、数字、连字符）。", "The pet ID was normalized automatically (lowercase letters, digits, and hyphens).");
  return "";
}
function petLibErrText(code, res) {
  var extra = "";
  if (code === "http_error" && res && typeof res.httpStatus === "number") extra = " (HTTP " + res.httpStatus + ")";
  else if (code === "unknown_manifest_key" && res && res.detail) extra = " (" + String(res.detail).slice(0, 60) + ")";
  else if (code === "manifest_bad_field" && res && res.detail) extra = " (" + String(res.detail).slice(0, 60) + ")";
  var zh = "", en = "";
  if (code === "empty") { zh = "内容为空，先粘贴安装命令、slug 或链接。"; en = "Nothing to parse. Paste an install command, slug, or link."; }
  else if (code === "too_long") { zh = "内容过长。"; en = "The input is too long."; }
  else if (code === "multiline") { zh = "请粘贴单行命令。"; en = "Paste a single-line command."; }
  else if (code === "control_char") { zh = "内容含有控制字符，已拒绝。"; en = "The input contains control characters."; }
  else if (code === "second_command") { zh = "一次只能装一只，请去掉多余的命令。"; en = "One pet at a time. Remove the extra command."; }
  else if (code === "unsupported_input") { zh = "暂不支持这种写法。支持三个画廊的安装命令、详情链接或 slug。"; en = "Not supported. Use a gallery install command, a detail link, or a slug."; }
  else if (code === "bad_id") { zh = "宠物 ID 不合法。"; en = "The pet ID is not valid."; }
  else if (code === "unsupported_flag") { zh = "命令里有不支持的参数。"; en = "The command has an unsupported flag."; }
  else if (code === "duplicate_flag") { zh = "命令里有重复参数。"; en = "The command has a duplicate flag."; }
  else if (code === "bad_raw_base") { zh = "--raw-base 只支持 main 或完整 commit SHA。"; en = "--raw-base accepts only main or a full commit SHA."; }
  else if (code === "mixed_refs") { zh = "不要混用多种引用方式。"; en = "Do not mix different reference styles."; }
  else if (code === "unsafe_url") { zh = "链接不安全，已拒绝。"; en = "The link is unsafe and was rejected."; }
  else if (code === "unsupported_host") { zh = "这个域名不在允许列表。"; en = "This domain is not allowed."; }
  else if (code === "unsupported_provider") { zh = "这个来源暂不支持。支持 Awesome Codex Pet 与 Petdex。"; en = "This provider is not supported. Awesome Codex Pet and Petdex are."; }
  else if (code === "ambiguous_pair") { zh = "来源不明确，请选择画廊。"; en = "The provider is unclear. Pick a gallery."; }
  else if (code === "script_too_large") { zh = "安装脚本过大，已拒绝。"; en = "The install script is too large and was rejected."; }
  else if (code === "network") { zh = "网络请求失败，请重试。"; en = "The network request failed. Please retry."; }
  else if (code === "timeout") { zh = "下载超时，请重试。"; en = "The download timed out. Please retry."; }
  else if (code === "http_error") { zh = "来源返回错误"; en = "The source returned an error"; }
  else if (code === "too_large") { zh = "文件过大，超出限制。"; en = "The file exceeds the size limit."; }
  else if (code === "redirect_rejected") { zh = "下载被重定向到未知地址，已停止。"; en = "The download was redirected to an unknown address and was stopped."; }
  else if (code === "bad_json") { zh = "清单不是有效 JSON。"; en = "The manifest is not valid JSON."; }
  else if (code === "duplicate_json_key") { zh = "清单里有重复字段。"; en = "The manifest has duplicate keys."; }
  else if (code === "proto_key") { zh = "清单包含不安全字段，已拒绝。"; en = "The manifest contains unsafe keys and was rejected."; }
  else if (code === "manifest_not_object") { zh = "清单格式不正确。"; en = "The manifest format is not valid."; }
  else if (code === "manifest_conflict") { zh = "清单字段互相矛盾。"; en = "Manifest fields contradict each other."; }
  else if (code === "manifest_bad_field") { zh = "清单字段不合法。"; en = "A manifest field is not valid."; }
  else if (code === "unknown_manifest_key") { zh = "清单包含未知字段"; en = "The manifest has unknown keys"; }
  else if (code === "unsafe_sheet_path") { zh = "图集路径不安全，已拒绝。"; en = "The spritesheet path is unsafe and was rejected."; }
  else if (code === "bad_sprite_version") { zh = "素材版本声明不合法。"; en = "The sprite version declaration is not valid."; }
  else if (code === "manifest_atlas_mismatch") { zh = "清单与图集不一致。"; en = "The manifest and the spritesheet disagree."; }
  else if (code === "bad_atlas") { zh = "图集文件不合法。"; en = "The spritesheet file is not valid."; }
  else if (code === "id_mismatch") { zh = "素材 ID 与请求不一致。"; en = "The asset ID does not match the request."; }
  else if (code === "hash_mismatch") { zh = "文件校验不符，已丢弃。"; en = "The file failed verification and was discarded."; }
  else if (code === "size_mismatch") { zh = "文件大小与说明不符。"; en = "The file size does not match the manifest."; }
  else if (code === "bad_image") { zh = "图片无法解码或格式不支持。"; en = "The image cannot be decoded or is not supported."; }
  else if (code === "animated_image") { zh = "不支持动画图片。"; en = "Animated images are not supported."; }
  else if (code === "bad_zip") { zh = "ZIP 文件损坏或不符合要求。"; en = "The ZIP file is damaged or not supported."; }
  else if (code === "exists") { zh = "库里已有同 ID 宠物，需确认替换。"; en = "A pet with this ID exists; replacing needs confirmation."; }
  else if (code === "conflict") { zh = "数据已变化，请刷新后重试。"; en = "Data changed. Refresh and retry."; }
  else if (code === "limit") { zh = "已达数量或空间上限。"; en = "A count or storage limit was reached."; }
  else if (code === "not_found") { zh = "宠物不存在或已被移除。"; en = "The pet does not exist or was removed."; }
  else if (code === "corrupt") { zh = "本机库数据损坏，已停止写入。"; en = "Local library data is damaged; writing was stopped."; }
  else if (code === "unsupported_schema") { zh = "数据版本不受支持，请升级插件。"; en = "The data schema is not supported. Update the plugin."; }
  else if (code === "io_error") { zh = "写入本机库失败，请重试。"; en = "Writing to the local library failed. Please retry."; }
  else if (code === "busy") { zh = "任务太多，请稍后再试。"; en = "Too many tasks. Try again later."; }
  else if (code === "cancelled") { zh = "已取消。"; en = "Cancelled."; }
  else if (code === "invalid") { zh = "请求不合法。"; en = "The request is not valid."; }
  else if (code === "token_expired") { zh = "解析结果已过期，请重新解析。"; en = "The parsed result expired. Parse again."; }
  else if (code === "token_invalid") { zh = "解析结果无效，请重新解析。"; en = "The parsed result is not valid. Parse again."; }
  else if (code === "unsupported") { zh = "当前 ZCode 主进程较旧，完全重启 ZCode 后可用。"; en = "The ZCode main process is older; fully restart ZCode to use this."; }
  if (!zh) return L("安装失败", "Install failed") + (res && res.detail ? " · " + String(res.detail).slice(0, 80) : "");
  return L(zh, en) + extra;
}
function petLibCapText(kind, cap) {
  if (kind === "space") return L("已达空间上限（" + petLibMib(cap) + " MiB）。移除一些素材后再安装。", "Storage limit reached (" + petLibMib(cap) + " MiB). Remove some assets first.");
  return L("已达数量上限（" + cap + "）。先停用或移除一只，再启用新的。", "Enabled-pet limit reached (" + cap + "). Disable or remove one first.");
}

/* ---------- 纯 HTML 构建（全部转义；图标一律 zuIcon） ----------
 * 「我的宠物」卡外壳是 06 分片 presets 行与 habitat 行之间的静态骨架（H 交付逐字片段，文案经 L()
 * 随 buildPanel 语言重建）；本分片只负责动态部分：宠物条目列表、计数、控件值态与 aria 回填。 */
function petLibKv(label, valueHtml) {
  return '<div class="zu-pet-lib-kv"><b>' + petLibEsc(label) + '</b><span>' + valueHtml + '</span></div>';
}
function petLibSummaryHtml(plan) {
  if (!plan) return "";
  var h = "";
  h += petLibKv(L("来源站点", "Provider"), petLibEsc(petLibProviderLabel(plan.provider)));
  h += petLibKv("ID", petLibEsc(plan.id));
  h += petLibKv(L("格式", "Format"), petLibEsc(petLibFormatText(plan.format)));
  h += petLibKv(L("作者", "Author"), plan.author ? petLibEsc(plan.author) : L("未知", "Unknown"));
  h += petLibKv(L("许可证", "License"), plan.license ? petLibEsc(plan.license) : L("许可证未知", "License unknown"));
  if (plan.bytes && plan.bytes.atlas) h += petLibKv(L("大小", "Size"), petLibMib(plan.bytes.atlas) + " MiB");
  var ws = plan.warnings || [];
  for (var i = 0; i < ws.length; i++) {
    var w = petLibWarningText(ws[i]);
    if (w) h += '<div class="zu-pet-lib-warn">' + petLibEsc(w) + '</div>';
  }
  if (plan.existing && (plan.existing.displayName || plan.existing.key)) {
    var oldName = plan.existing.displayName || plan.existing.key;
    /* sameContent（主进程按 index 记录 / 本地缓冲的哈希判定）：同键同内容，install 不下载不写盘直接成功，不预告替换 */
    h += plan.sameContent === true
      ? '<div class="zu-pet-lib-warn">' + petLibEsc(L("「", "\"") + oldName + L("」已在库里且内容相同，无需替换。", "\" is already installed with the same content; nothing to replace.")) + '</div>'
      : '<div class="zu-pet-lib-warn">' + petLibEsc(L("将替换现有宠物「", "Will replace existing pet \"") + oldName + L("」", "\"")) + '</div>';
  }
  return h;
}
function petLibPlanHtml(m) {
  if (!m) return "";
  if (m.phase === "provider" && m.plan) {
    return '<div class="zu-pet-lib-sub">' + petLibEsc(L("这个 slug 需要选择来源画廊：", "This slug needs a provider:")) + '</div>' +
      '<div class="zu-pet-lib-provbtns">' +
      '<button type="button" class="zu-pet-lib-btn zu-pet-lib-prov" data-provider="awesome-codex-pet">Awesome Codex Pet</button>' +
      '<button type="button" class="zu-pet-lib-btn zu-pet-lib-prov" data-provider="petdex">Petdex</button></div>';
  }
  if (m.phase === "parsed" && m.plan) return '<div class="zu-pet-lib-planbox">' + petLibSummaryHtml(m.plan) + '</div>';
  if (m.phase === "installing") {
    var total = m.prog ? m.prog.total : null;
    var pct = (m.prog && total != null && total > 0) ? Math.min(100, Math.round((m.prog.received || 0) * 100 / total)) : null;
    /* 阶段文案统一由 .zu-pet-lib-status 承载，此处仅在有总量时补充百分比与 MiB，避免双行重复 */
    var sub = pct !== null ? '<div class="zu-pet-lib-sub">' + petLibEsc(pct + "% · " + petLibMib(m.prog.received) + "/" + petLibMib(total) + " MiB") + '</div>' : "";
    return '<div class="zu-pet-lib-prog"><div class="zu-pet-lib-bar' + (pct === null ? " zu-pet-indet" : "") + '"' + (pct === null ? "" : ' style="width:' + pct + '%"') + '></div></div>' + sub;
  }
  if (m.phase === "done") {
    /* 成功文案由 .zu-pet-lib-status 承载，计划区只留「立即启用」复选框，避免双行重复 */
    return '<label class="zu-pet-lib-enrow"><input type="checkbox" class="zu-pet-lib-ennow"> ' + petLibEsc(L("立即启用", "Enable now")) + '</label>';
  }
  if (m.phase === "error") return '<div class="zu-pet-lib-errbox">' + petLibEsc(petLibErrText(m.error && m.error.error, m.error)) + '</div>';
  return "";
}
function petLibFootHtml(m) {
  if (!m) return "";
  if (m.phase === "parsed") return '<button type="button" class="zu-pet-lib-btn zu-pet-primary zu-pet-lib-install">' + petLibEsc(L("安装", "Install")) + '</button>';
  if (m.phase === "installing") return '<button type="button" class="zu-pet-lib-btn zu-pet-lib-cancel">' + petLibEsc(L("取消", "Cancel")) + '</button>';
  if (m.phase === "error") return '<button type="button" class="zu-pet-lib-btn zu-pet-lib-retry">' + petLibEsc(L("重试", "Retry")) + '</button>';
  if (m.phase === "done") return '<button type="button" class="zu-pet-lib-btn zu-pet-primary zu-pet-lib-done">' + petLibEsc(L("完成", "Done")) + '</button>';
  return "";
}
function petLibWaitFrontText() {
  return L("等待窗口回到前台…", "Waiting for the window to return to the foreground…");
}
function petLibStatusOf(m) {
  if (!m) return { text: "", cls: "" };
  if (m.suspended === true && (m.phase === "parsing" || m.phase === "installing" || m.phase === "done")) {
    return { text: petLibWaitFrontText(), cls: "" };
  }
  if (m.phase === "parsing") return { text: L("解析中…", "Parsing…"), cls: "" };
  if (m.phase === "installing") return { text: petLibPhaseText(m.taskPhase) || petLibPhaseText("download"), cls: "" };
  if (m.phase === "done") return { text: L("安装成功 · 已加入我的宠物", "Installed · Added to My pets"), cls: "zu-pet-ok" };
  if (m.phase === "error") return { text: "", cls: "" };   /* 错误文案仅在 .zu-pet-lib-errbox 展示，避免双行重复 */
  if (m.phase === "cancelled") return { text: L("已取消", "Cancelled"), cls: "" };
  return { text: "", cls: "" };
}
function petLibShellHtml() {
  var petdexUrl = PET_LIB_URL_PETDEX;   /* v556：用户指定统一指向宝可梦合集页，不再按语言分文档页 */
  return '<div class="zu-pet-lib-head"><span class="zu-pet-lib-title" id="zu-pet-lib-title">' + petLibEsc(L("添加宠物", "Add a pet")) + '</span>' +
    '<button type="button" class="zu-pet-lib-x" aria-label="' + petLibEsc(L("关闭", "Close"), { quote: true, gt: true }) + '">' + zuIcon("x", 14) + '</button></div>' +
    '<div class="zu-pet-lib-links">' +
    '<button type="button" class="zu-pet-lib-link" data-url="' + PET_LIB_URL_CODEXPET + '">Awesome Codex Pet ' + zuIcon("external", 12) + '</button>' +
    '<button type="button" class="zu-pet-lib-link" data-url="' + petdexUrl + '">Petdex ' + zuIcon("external", 12) + '</button>' +
    '<button type="button" class="zu-pet-lib-link" data-url="' + PET_LIB_URL_CODEXPETS + '">Codex Pets ' + zuIcon("external", 12) + '</button></div>' +
    '<div class="zu-pet-lib-tabs" role="tablist">' +
    '<button type="button" class="zu-pet-lib-tab" role="tab" data-tab="online" aria-selected="true">' + petLibEsc(L("在线安装", "Online install")) + '</button>' +
    '<button type="button" class="zu-pet-lib-tab" role="tab" data-tab="local" aria-selected="false">' + petLibEsc(L("本地导入", "Local import")) + '</button></div>' +
    '<div class="zu-pet-lib-pane" data-pane="online">' +
    '<div class="zu-pet-lib-inputrow"><input type="text" class="zu-pet-lib-in" spellcheck="false" placeholder="' + petLibEsc(L("粘贴安装命令、slug 或链接", "Paste an install command, slug, or link"), { quote: true, gt: true }) + '" aria-label="' + petLibEsc(L("粘贴安装命令、slug 或链接", "Paste an install command, slug, or link"), { quote: true, gt: true }) + '">' +
    '<button type="button" class="zu-pet-lib-btn zu-pet-lib-resolve">' + petLibEsc(L("解析", "Parse")) + '</button></div></div>' +
    '<div class="zu-pet-lib-pane" data-pane="local" hidden>' +
    '<div class="zu-pet-lib-hint">' + petLibEsc(L("从本机选择宠物 ZIP 包（只读取所需的素材文件）。", "Pick a pet ZIP from this machine (only the needed asset files are read).")) + '</div>' +
    '<button type="button" class="zu-pet-lib-btn zu-pet-lib-localpick">' + zuIcon("folder", 14) + petLibEsc(L("选择 ZIP 文件", "Choose a ZIP file")) + '</button></div>' +
    '<div class="zu-pet-lib-status" role="status" aria-live="polite"></div>' +
    '<div class="zu-pet-lib-plan"></div>' +
    '<div class="zu-pet-lib-foot"></div>' +
    '<div class="zu-pet-lib-note">' + petLibEsc(L("素材只保存在本机，不会上传。", "Assets stay on this machine. Nothing is uploaded.")) + '</div>';
}
function petLibItemHtml(pkg, enabled) {
  var on = enabled.indexOf(pkg.key) >= 0;
  var sub = petLibEsc(petLibProviderLabel(pkg.provider));
  if (pkg.author) sub += " · " + petLibEsc(pkg.author);
  sub += " · " + petLibEsc(petLibFormatText(pkg.format)) + " · " + petLibEsc(pkg.license ? pkg.license : L("许可证未知", "License unknown"));
  return '<div class="zu-pet-item" data-key="' + petLibEsc(pkg.key, { quote: true, gt: true }) + '" data-enabled="' + (on ? "1" : "0") + '">' +
    '<canvas class="zu-pet-thumb" width="72" height="78" aria-hidden="true"></canvas>' +
    '<span class="zu-pet-meta"><span class="zu-pet-name">' + petLibEsc(pkg.displayName || pkg.id) + '</span><span class="zu-pet-sub">' + sub + '</span></span>' +
    '<button type="button" class="zu-pet-act" data-act="toggle" aria-pressed="' + (on ? "true" : "false") + '">' + petLibEsc(on ? L("停用", "Disable") : L("启用", "Enable")) + '</button>' +
    '<button type="button" class="zu-pet-act zu-pet-danger" data-act="remove">' + petLibEsc(L("移除", "Remove")) + '</button></div>';
}
function petLibCountText(st) {
  var caps = (st && st.caps) || PET_LIB_DEFAULT_CAPS;
  var cfg = st && st.config;
  var en = cfg && cfg.enabledCustomIds ? cfg.enabledCustomIds.length : 0;
  var n = st && st.packages ? st.packages.length : 0;
  var zh = "启用 " + en + "/" + (caps.maxVisible || 16) + " · 库 " + n + "/" + (caps.maxPackages || 50) + " · 素材 " + petLibMib(st && st.totalBytes) + "/" + petLibMib(caps.maxTotalBytes) + " MiB";
  var enS = "Enabled " + en + "/" + (caps.maxVisible || 16) + " · Library " + n + "/" + (caps.maxPackages || 50) + " · Assets " + petLibMib(st && st.totalBytes) + "/" + petLibMib(caps.maxTotalBytes) + " MiB";
  return L(zh, enS);
}
function petLibItemsHtml(pkgs, enabled) {
  var items = "";
  for (var i = 0; i < pkgs.length; i++) items += petLibItemHtml(pkgs[i], enabled);
  return items;
}

/* ---------- 设置卡：监听接线 / 点击委托 ---------- */
function petLibWireCard(card) {
  /* 06 静态骨架的控件监听一次性接好（属性位防重；元素随面板重建销毁，监听随之消亡） */
  if (!card || typeof card.getAttribute !== "function") return;
  if (card.getAttribute("data-zu-pet-wired") === "1") return;
  try { card.setAttribute("data-zu-pet-wired", "1"); } catch (e0) { }
  var ranges = card.querySelectorAll(".zu-pet-range");
  for (var i = 0; i < ranges.length; i++) {
    try { ranges[i].addEventListener("input", petLibCtlInput); } catch (e0a) { }
    try { ranges[i].addEventListener("change", petLibCtlChange); } catch (e) { }
  }
  var chks = card.querySelectorAll(".zu-pet-chk");
  for (var j = 0; j < chks.length; j++) { try { chks[j].addEventListener("change", petLibCtlChange); } catch (e2) { } }
}
function petLibCtlInput(e) {
  var t = e && e.target;
  if (!t) return;
  var ctl = t.getAttribute ? t.getAttribute("data-ctl") : null;
  var v = parseInt(t.value, 10);
  if (!isFinite(v)) return;
  var text = ctl === "scale" ? (v >= 50 && v <= 150 ? v + "%" : "") : (ctl === "radius" ? (v >= 100 && v <= 500 ? v + "px" : "") : "");
  if (!text) return;
  var row = typeof t.closest === "function" ? t.closest(".zu-pet-ctl-row") : null;
  var valEl = row && typeof row.querySelector === "function" ? row.querySelector(".zu-pet-val") : null;
  if (!valEl && petLibPanelRef && typeof petLibPanelRef.querySelector === "function") {
    var card = petLibPanelRef.querySelector(".zu-pet-card");
    var vals = card && typeof card.querySelectorAll === "function" ? card.querySelectorAll(".zu-pet-val") : null;
    if (vals && vals.length) valEl = ctl === "scale" ? vals[0] : (vals.length > 1 ? vals[1] : null);
  }
  if (valEl) valEl.textContent = text;
}
function petLibCtlChange(e) {
  var t = e && e.target;
  if (!t) return;
  var ctl = t.getAttribute ? t.getAttribute("data-ctl") : null;
  var v;
  if (ctl === "scale") {
    v = parseInt(t.value, 10);
    if (v >= 50 && v <= 150) { var sv = v; petLibSetConfig(function () { return { scalePercent: sv }; }); }
  } else if (ctl === "radius") {
    v = parseInt(t.value, 10);
    if (v >= 100 && v <= 500) { var rv = v; petLibSetConfig(function () { return { radius: rv }; }); }
  } else if (ctl === "hover") {
    var hv = t.checked === true;
    petLibSetConfig(function () { return { hoverEnabled: hv }; });
  } else if (ctl === "look") {
    var lv = t.checked === true;
    petLibSetConfig(function () { return { lookEnabled: lv }; });
  }
}
/* 卡内状态区（role="status" aria-live="polite"）：合同 §10.4 增补——09 花名册超限（G 的
 * zuMascotCapCheck().msg）与预设「全员休息」（zuPetLibRestAll）都经这里提示；只改 textContent，
 * 不重建节点；卡不在设置面板里时为空操作。 */
function zuPetLibNotice(msg) {
  var panel = petLibPanelRef;
  var card = panel && typeof panel.querySelector === "function" ? panel.querySelector(".zu-pet-card") : null;
  var st = card && typeof card.querySelector === "function" ? card.querySelector(".zu-pet-status") : null;
  if (st) st.textContent = msg == null ? "" : String(msg);
}
function petLibClearSuspendedNotice() {
  if (!petLibSuspendedNotice) return;
  petLibSuspendedNotice = false;
  var panel = petLibPanelRef;
  var card = panel && typeof panel.querySelector === "function" ? panel.querySelector(".zu-pet-card") : null;
  var st = card && typeof card.querySelector === "function" ? card.querySelector(".zu-pet-status") : null;
  if (st && st.textContent === petLibWaitFrontText()) st.textContent = "";
}
function petLibPendingAddCount() {
  if (!petLibInFlightAdds.length) return 0;
  var st = petLibState();
  var cur = st && st.config && Array.isArray(st.config.enabledCustomIds) ? st.config.enabledCustomIds : [];
  var seen = {};
  var n = 0;
  for (var i = 0; i < petLibInFlightAdds.length; i++) {
    var k = petLibInFlightAdds[i] && petLibInFlightAdds[i].key;
    if (!k || seen[k] || cur.indexOf(k) >= 0) continue;   /* config 推送早于回执落地时不重复计 */
    seen[k] = true;
    n++;
  }
  return n;
}
function petLibHasInFlightAdd(key) {
  for (var i = 0; i < petLibInFlightAdds.length; i++) {
    if (petLibInFlightAdds[i] && petLibInFlightAdds[i].key === key) return true;
  }
  return false;
}
function petLibWrapCapCheck() {
  if (typeof zuMascotCapCheck !== "function" || zuMascotCapCheck.__zuPetCapWrapped) return;
  var base = zuMascotCapCheck;
  var wrapped = function (delta) {
    var extra = petLibPendingAddCount();
    if (extra <= 0) return base(delta);
    var d = (typeof delta === "number" && isFinite(delta) && delta > 0) ? delta : 0;
    return base(d + extra);
  };
  wrapped.__zuPetCapWrapped = true;
  zuMascotCapCheck = wrapped;
}
function petLibCapCheck(delta) {
  /* 上限口径唯一归 G 的 zuMascotCapCheck(delta)（第三方启用与原生花名册共用 16 上限，v557 起原 8）；G 未集成时
   * 不另造计数，放行交给主进程 config 校验兜底（invalid → setConfig 失败提示）。 */
  if (typeof zuMascotCapCheck !== "function") return null;
  try { return zuMascotCapCheck(delta || 0); } catch (e) { return null; }
}
function petLibRunCapCheck(onCapFail) {
  petLibWrapCapCheck();
  var cap = petLibCapCheck(1);   /* 启用新宠前带 +1 增量校验，第三方与原生阵容共用 16 上限（含在途待增，v557 起原 8） */
  if (cap && cap.ok === false) {
    var msg = cap.msg || petLibCapText("count", cap.max || 16);
    if (typeof onCapFail === "function") onCapFail(msg);
    else zuPetLibNotice(msg);
    return false;
  }
  return true;
}
function petLibEffectiveHas(key, cur) {
  /* 连点推导目标态：在最新落盘配置之上叠加在途与待发意图，确保 2 连点回退、3 连点奇偶一致。 */
  var has = cur.indexOf(key) >= 0;
  if (petLibCfgInFlight) {
    if (petLibCfgInFlight.isRestAll) has = false;
    else if (petLibCfgInFlight.toggleKey === key) has = petLibCfgInFlight.wantEnable === true;
  }
  if (petLibCfgPending) {
    if (petLibCfgPending.isRestAll) has = false;
    else if (petLibCfgPending.toggleKey === key) has = petLibCfgPending.wantEnable === true;
  }
  return has;
}
function petLibNormalizeCfgEntry(patchOrFn, opts) {
  var build = typeof patchOrFn === "function" ? patchOrFn : function () { return patchOrFn; };
  var o = typeof opts === "function" ? { onSettled: opts } : (opts || {});
  return {
    build: build,
    addKey: o.addKey || null,
    toggleKey: o.toggleKey || null,
    wantEnable: typeof o.wantEnable === "boolean" ? o.wantEnable : null,
    isDisable: o.isDisable === true,
    isRestAll: o.isRestAll === true,
    onCapFail: typeof o.onCapFail === "function" ? o.onCapFail : null,
    onSettled: typeof o.onSettled === "function" ? o.onSettled : null,
    onFailSync: o.onFailSync === true
  };
}
function petLibDrainConfigQueue() {
  if (petLibCfgInFlight || !petLibCfgPending) return;
  if (typeof stale === "function" && stale()) { petLibCfgPending = null; return; }
  var next = petLibCfgPending;
  petLibCfgPending = null;
  petLibSendConfigEntry(next);
}
function petLibSendConfigEntry(entry) {
  if (!entry) return false;
  if (typeof stale === "function" && stale()) return false;
  var c = petLibClient();
  if (!c || typeof c.setConfig !== "function") return false;
  var st = petLibState();
  var cfg = (st && st.config) || null;
  var patch = null;
  try { patch = entry.build(cfg); } catch (e0) { return false; }
  if (!patch || typeof patch !== "object") return false;   /* 目标态已满足（如奇偶抵消或已清空）：跳过发送 */
  var addRec = null;
  if (entry.addKey) {
    /* 发送时按最新配置复核上限（含在途待增）：覆盖在途期间原生增宠或跨窗推送场景；不通过即提示且不发请求。 */
    if (!petLibRunCapCheck(entry.onCapFail)) return false;
    /* petLibInFlightAdds 仅在真正发出启用请求前登记，在结算回调拉起下一条待发意图前释放；
     * 排队中的意图不提前登记，防止原生花名册读取 zuMascotCapCheck() 时看到已覆盖或未发出的虚增计数。 */
    addRec = { key: entry.addKey };
    petLibInFlightAdds.push(addRec);
  }
  var settled = false;
  function releaseAdd() {
    if (!addRec) return;
    var at = petLibInFlightAdds.indexOf(addRec);
    if (at >= 0) petLibInFlightAdds.splice(at, 1);
    addRec = null;
  }
  petLibCfgInFlight = entry;
  try {
    c.setConfig(patch, function (res) {
      if (settled) return;
      settled = true;
      if (petLibCfgInFlight === entry) petLibCfgInFlight = null;
      releaseAdd();
      if (res && res.ok) {
        /* 正常时主进程先推送 config 再送达回执；若因时序差异回执先到且带更高 revision/config，
         * 先写入客户端快照，保证紧接着排队的下一条意图按最新 revision 与 config 求值发送。 */
        var curSt = petLibState();
        if (typeof res.revision === "number" && res.config && curSt &&
            typeof curSt.cfgRevision === "number" && curSt.cfgRevision < res.revision &&
            typeof c.onPush === "function") {
          try { c.onPush({ protocol: 1, kind: "config", revision: res.revision, config: res.config }); } catch (ePush) { }
        }
        petLibClearSuspendedNotice();
      } else {
        petLibSuspendedNotice = false;
        if (res && res.error === "conflict" && typeof c.probe === "function") { try { c.probe(true); } catch (eP) { } }
        zuPetLibNotice(L("保存失败，已刷新，请重试。", "Save failed. Refreshed; please retry."));
        if (entry.onFailSync && petLibPanelRef) { try { zuPetLibSyncPanel(petLibPanelRef); } catch (eS) { } }
      }
      if (entry.onSettled) { try { entry.onSettled(res); } catch (eCb) { } }
      petLibDrainConfigQueue();
    });
    return true;
  } catch (e1) {
    if (!settled) {
      settled = true;
      if (petLibCfgInFlight === entry) petLibCfgInFlight = null;
      releaseAdd();
      petLibDrainConfigQueue();
    }
    return false;
  }
}
function petLibSetConfig(patchOrFn, opts) {
  var c = petLibClient();
  if (!c || typeof c.setConfig !== "function") return false;
  var entry = petLibNormalizeCfgEntry(patchOrFn, opts);
  if (petLibCfgInFlight) {
    /* 同一时刻只允许一条 pet-config-set 在途：在途期间的新写入不立即发送，仅保留最后一条待发意图，
     * 待在途结算后按最新配置求值发送。启用新宠时（且在途非停用释放名额、同键未在途待增）先做点击预检。 */
    if (entry.addKey && !petLibCfgInFlight.isDisable && !petLibHasInFlightAdd(entry.addKey)) {
      if (!petLibRunCapCheck(entry.onCapFail)) return false;
    }
    petLibCfgPending = entry;
    return true;
  }
  return petLibSendConfigEntry(entry);
}
function petLibSetKeyEnabled(key, wantEnable, onCapFail) {
  if (!key) return false;
  var want = wantEnable === true;
  return petLibSetConfig(function (cfg) {
    if (!cfg) return null;
    var cur = Array.isArray(cfg.enabledCustomIds) ? cfg.enabledCustomIds : [];
    var has = cur.indexOf(key) >= 0;
    if (want) {
      if (has) return null;
      return { enabledCustomIds: cur.concat([key]) };
    }
    if (!has) return null;
    return { enabledCustomIds: cur.filter(function (k) { return k !== key; }) };
  }, {
    addKey: want ? key : null,
    toggleKey: key,
    wantEnable: want,
    isDisable: !want,
    onCapFail: onCapFail || null
  });
}
function petLibToggleKey(key) {
  var st = petLibState();
  var cfg = st && st.config;
  if (!cfg) return;
  var cur = Array.isArray(cfg.enabledCustomIds) ? cfg.enabledCustomIds : [];
  petLibSetKeyEnabled(key, !petLibEffectiveHas(key, cur));
}
function petLibDoRemove(key) {
  var c = petLibClient();
  if (!c || typeof c.remove !== "function") return;
  var st = petLibState();
  c.remove(key, st ? st.libRevision : 0, function (res) {
    if (!res || !res.ok) zuPetLibNotice(petLibErrText(res && res.error, res));
  });
}
function petLibRemoveAsk(key) {
  var st = petLibState();
  var pkgs = (st && st.packages) || [];
  var name = key;
  for (var i = 0; i < pkgs.length; i++) if (pkgs[i].key === key && pkgs[i].displayName) { name = pkgs[i].displayName; break; }
  if (typeof zuConfirm === "function") {
    zuConfirm(L("移除宠物", "Remove pet"), L("移除后不可恢复。确定移除「", "This cannot be undone. Remove \"") + name + L("」吗？", "\"?"), L("移除", "Remove"), function () { petLibDoRemove(key); });
  } else {
    petLibDoRemove(key);   /* 沙箱降级（同 05-resmon-settings 先例）：无 zuConfirm 直接执行 */
  }
}
function zuPetLibPanelClick(e, panel) {
  if (!e || !e.target || typeof e.target.closest !== "function" || !panel) return false;
  var t = e.target;
  var hit = t.closest(".zu-pet-add");
  if (hit) { zuPetLibOpenModal(hit); return true; }
  var act = t.closest(".zu-pet-act");
  if (act) {
    var item = act.closest(".zu-pet-item");
    var key = item ? item.getAttribute("data-key") : null;
    var a = act.getAttribute("data-act");
    if (a === "toggle" && key) petLibToggleKey(key);
    else if (a === "remove" && key) petLibRemoveAsk(key);
    return true;
  }
  if (t.closest(".zu-pet-builtin-on")) {
    petLibToggleKey(PET_LIB_BUILTIN_KEY);   // v558：内置宠一键启用（上限校验与在途防护走 petLibToggleKey 同一路径）
    return true;
  }
  if (t.closest(".zu-pet-builtin-x")) {
    petLibLsSet(PET_LIB_BUILTIN_HINT_LS, "1");
    var bn2 = t.closest(".zu-pet-builtin");
    if (bn2) bn2.hidden = true;
    return true;
  }
  var seg = t.closest(".zu-pet-seg-btn");
  if (seg) {
    var pl = seg.getAttribute("data-placement");
    if (pl === "composer" || pl === "free") petLibSetConfig(function () { return { placement: pl }; });
    return true;
  }
  if (t.closest(".zu-pet-reset")) {
    petLibSetConfig(function () { return { freePositions: {} }; });
    if (typeof zuMascotFreeReset === "function") { try { zuMascotFreeReset(); } catch (e) { } }
    return true;
  }
  return false;
}
/* ---------- 设置卡：sync（06 静态骨架回填） / 写回 / 点击 ---------- */
function zuPetLibSyncPanel(panel) {
  if (!panel || typeof panel.querySelector !== "function") return false;
  var card = panel.querySelector(".zu-pet-card");
  if (!card) return false;
  if (petLibPanelRef !== panel) petLibListSig = "";   /* v561：面板重建时强制列表重绘（debea442 在 0e314a38 合并解冲突时被 fork 侧覆盖，此处恢复） */
  petLibPanelRef = panel;
  if (!petLibSupported()) { card.hidden = true; petLibListSig = ""; return false; }   /* 旧冷主进程：入口不渲染不发请求 */
  card.hidden = false;
  var c = petLibClient();
  if (!petLibProbed && c && typeof c.probe === "function") { petLibProbed = true; try { c.probe(true); } catch (e) { } }
  var st = petLibState();
  var cfg = (st && st.config) || {};
  var pkgs = (st && st.packages) || [];
  var enabled = cfg.enabledCustomIds || [];
  var lang = petLibLang();
  var count = card.querySelector(".zu-pet-count");
  if (count) count.textContent = petLibCountText(st);
  var anyV2 = false;
  for (var i = 0; i < pkgs.length; i++) if (pkgs[i].format === 2 && enabled.indexOf(pkgs[i].key) >= 0) anyV2 = true;
  var empty = card.querySelector(".zu-pet-empty");
  if (empty) empty.hidden = pkgs.length > 0;
  var banner = card.querySelector(".zu-pet-builtin");
  if (banner) {
    var bp = null;
    for (var bi = 0; bi < pkgs.length; bi++) {
      if (pkgs[bi].key === PET_LIB_BUILTIN_KEY) { bp = pkgs[bi]; break; }   // v558：store 不落 source，内置 key 专属即判
    }
    var dismissed = petLibLsGet(PET_LIB_BUILTIN_HINT_LS, "0") === "1";
    var benabled = bp && enabled.indexOf(bp.key) >= 0;
    if (bp && !benabled && !dismissed) {
      var bn = banner.querySelector(".zu-pet-builtin-name");
      if (bn) bn.textContent = bp.displayName || bp.id;
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
  }
  var keys = [];
  for (var j = 0; j < pkgs.length; j++) keys.push(pkgs[j].key + ":" + pkgs[j].format + ":" + (enabled.indexOf(pkgs[j].key) >= 0 ? 1 : 0));
  var listSig = lang + "|" + (st && st.libRevision) + "|" + keys.join(",");
  var list = card.querySelector(".zu-pet-list");
  if (list && listSig !== petLibListSig) {   /* 签名门控：push 风暴/重复 sync 不整列表重绘、不重取缩略图 */
    petLibListSig = listSig;
    list.innerHTML = petLibItemsHtml(pkgs, enabled);
    petLibDrawThumbs(card, pkgs);
  }
  var segs = card.querySelectorAll(".zu-pet-seg-btn");
  for (var s = 0; s < segs.length; s++) {
    var pl = segs[s].getAttribute("data-placement");
    segs[s].setAttribute("aria-pressed", pl === (cfg.placement === "free" ? "free" : "composer") ? "true" : "false");
  }
  var scale = cfg.scalePercent;
  if (!(scale >= 50 && scale <= 150)) scale = 100;
  var radius = cfg.radius;
  if (!(radius >= 100 && radius <= 500)) radius = 220;
  var ranges = card.querySelectorAll(".zu-pet-range");
  var vals = card.querySelectorAll(".zu-pet-val");
  var scaleVal = vals.length ? vals[0] : null;
  var radiusVal = vals.length > 1 ? vals[1] : null;
  for (var r = 0; r < ranges.length; r++) {
    var ctl = ranges[r].getAttribute("data-ctl");
    if (ctl === "scale") {
      if (ranges[r].value !== String(scale)) ranges[r].value = String(scale);
      if (scaleVal) scaleVal.textContent = scale + "%";
    } else if (ctl === "radius") {
      if (ranges[r].value !== String(radius)) ranges[r].value = String(radius);
      ranges[r].disabled = !anyV2;   /* V1：环视半径禁用（合同 06-UI） */
      if (radiusVal) radiusVal.textContent = radius + "px";
    }
  }
  var chks = card.querySelectorAll(".zu-pet-chk");
  for (var h = 0; h < chks.length; h++) {
    var ck = chks[h].getAttribute("data-ctl");
    if (ck === "hover") chks[h].checked = cfg.hoverEnabled !== false;
    else if (ck === "look") { chks[h].checked = cfg.lookEnabled !== false; chks[h].disabled = !anyV2; }
  }
  var looknote = card.querySelector(".zu-pet-looknote");
  if (looknote) looknote.hidden = anyV2;
  petLibWireCard(card);
  return true;
}
/* 「全员休息」清第三方启用选择（合同 §10.4 增补）：CAS 写空；
 * 无已启用项直接返回不发请求；失败（conflict/不支持等）提示并按实际配置回填。其它旧预设不清。 */
function zuPetLibRestAll() {
  var c = petLibClient();
  if (!c || typeof c.setConfig !== "function") return false;
  var st = petLibState();
  var cfg = st && st.config;
  var cur = cfg && Array.isArray(cfg.enabledCustomIds) ? cfg.enabledCustomIds : [];
  var hasPendingEnable = (petLibCfgInFlight && petLibCfgInFlight.wantEnable === true) ||
    (petLibCfgPending && petLibCfgPending.wantEnable === true);
  if (!cur.length && !hasPendingEnable) return false;
  return petLibSetConfig(function (latestCfg) {
    var ids = latestCfg && Array.isArray(latestCfg.enabledCustomIds) ? latestCfg.enabledCustomIds : [];
    if (!ids.length) return null;
    return { enabledCustomIds: [] };
  }, { isDisable: true, isRestAll: true, onFailSync: true });
}
/* 缩略图：loadAsset 取 Blob → sprite adapter 画 idle 首帧（F 并行实现；测试桩覆盖）。 */
function petLibDrawThumbs(card, pkgs) {
  if (typeof zuPetCreateSpriteAdapter !== "function") return;
  var c = petLibClient();
  if (!c || typeof c.loadAsset !== "function") return;
  var items = card.querySelectorAll(".zu-pet-item");
  for (var i = 0; i < items.length; i++) {
    (function (item) {
      var key = item.getAttribute("data-key");
      var pkg = null;
      for (var j = 0; j < pkgs.length; j++) if (pkgs[j].key === key) pkg = pkgs[j];
      if (!pkg || !pkg.atlas || !pkg.atlas.sha256) return;
      var cv = typeof item.querySelector === "function" ? item.querySelector(".zu-pet-thumb") : null;
      if (!cv) return;
      var sha = pkg.atlas.sha256;
      if (typeof cv.getAttribute === "function" && cv.getAttribute("data-drawn-sha") === sha) return;   // 同 sha 已画：打字筛选/重刷零重解码
      try {
        c.loadAsset(key, sha, function (res) {
          // 05-pet-client 的回执形状：{ok:true, blob, cached} / {ok:false, error}
          var blob = res && typeof res === "object" && typeof res.ok === "boolean" ? (res.ok ? res.blob : null) : res;
          if (!blob || !cv.isConnected) return;
          var ad = null;
          function release(a) { if (a && typeof a.dispose === "function") { try { a.dispose(); } catch (e0) { } } }
          // 解码是异步的：位图就绪（onReady，命中解码缓存时同步）才画，画完即释放；失败走 onError 释放。
          // 同步就绪时 onReady 在构造返回前触发、ad 尚未赋值——一律用回调带进来的 adapter。
          function drawThumb(adp) {
            adp = adp || ad;
            if (!adp) return;
            if (adp.disposed || !cv.isConnected) { release(adp); return; }
            var g = null;
            try { g = adp.geo ? adp.geo() : null; } catch (e2) { }
            var w = g && g.w ? g.w : 72;
            var hgt = g && g.h ? g.h : 78;
            try { cv.width = w; cv.height = hgt; } catch (e3) { }
            var ctx2d = typeof cv.getContext === "function" ? cv.getContext("2d") : null;
            if (ctx2d) {
              try {
                if (adp.frameAt) adp.frameAt(0);
                if (adp.draw) {
                  adp.draw(ctx2d, 0, 0);
                  if (typeof cv.setAttribute === "function") cv.setAttribute("data-drawn-sha", sha);
                }
              } catch (e4) { }
            }
            release(adp);
          }
          try { ad = zuPetCreateSpriteAdapter({ petKey: key, sha256: sha, asset: blob, version: pkg.format, pixelated: true,
            onReady: drawThumb, onError: function (_c, adp) { release(adp || ad); } }); } catch (e) { return; }
          if (!ad) return;
        });
      } catch (e6) { }
    })(items[i]);
  }
}

/* ---------- 弹框：构建 / 渲染 / 状态机 ---------- */
function petLibModalBuildShell(doc) {
  var root = doc.createElement("div");
  root.className = "zu-pet-lib-dlg";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-labelledby", "zu-pet-lib-title");
  try { root.style.setProperty("-webkit-app-region", "no-drag"); } catch (e) { }
  var card = doc.createElement("div");
  card.className = "zu-pet-lib-card";
  root.appendChild(card);
  card.addEventListener("click", petLibModalClick);
  card.addEventListener("change", petLibModalChange);
  root.addEventListener("mousedown", function (ev) { if (ev.target === root) zuPetLibClose("scrim"); });
  card.innerHTML = petLibShellHtml();
  petLibRefs = {
    x: card.querySelector(".zu-pet-lib-x"),
    inp: card.querySelector(".zu-pet-lib-in"),
    status: card.querySelector(".zu-pet-lib-status"),
    plan: card.querySelector(".zu-pet-lib-plan"),
    foot: card.querySelector(".zu-pet-lib-foot"),
    paneOnline: card.querySelector('[data-pane="online"]'),
    paneLocal: card.querySelector('[data-pane="local"]')
  };
  if (petLibRefs.inp) {
    petLibRefs.inp.addEventListener("keydown", function (ev) { if (ev && ev.key === "Enter") { ev.preventDefault(); petLibStartResolve(null); } });
    petLibRefs.inp.addEventListener("input", function () { if (petLibM && petLibRefs.inp) petLibM.inputValue = petLibRefs.inp.value; });
  }
  petLibModalEl = root;
  petLibModalCard = card;
  doc.body.appendChild(root);
}
function petLibRenderStatus() {
  var s = petLibStatusOf(petLibM);
  if (petLibRefs && petLibRefs.status) {
    petLibRefs.status.textContent = s.text;
    petLibRefs.status.className = "zu-pet-lib-status" + (s.cls ? " " + s.cls : "");
  }
}
function petLibRenderPlan() { if (petLibRefs && petLibRefs.plan) petLibRefs.plan.innerHTML = petLibPlanHtml(petLibM); }
function petLibRenderFoot() { if (petLibRefs && petLibRefs.foot) petLibRefs.foot.innerHTML = petLibFootHtml(petLibM); }
function petLibSyncTabs() {
  if (!petLibM || !petLibModalCard) return;
  if (petLibRefs) {
    if (petLibRefs.paneOnline) petLibRefs.paneOnline.hidden = petLibM.tab !== "online";
    if (petLibRefs.paneLocal) petLibRefs.paneLocal.hidden = petLibM.tab !== "local";
  }
  var tabs = petLibModalCard.querySelectorAll(".zu-pet-lib-tab");
  for (var i = 0; i < tabs.length; i++) {
    var id = tabs[i].getAttribute("data-tab");
    tabs[i].setAttribute("aria-selected", id === petLibM.tab ? "true" : "false");
  }
}
function petLibRenderModal() { petLibRenderStatus(); petLibRenderPlan(); petLibRenderFoot(); petLibSyncTabs(); }
function petLibSwitchTab(tab) {
  if (!petLibM || (tab !== "online" && tab !== "local")) return;
  petLibM.tab = tab;
  petLibSyncTabs();
}
function petLibFocusables(root) {
  if (!root || typeof root.querySelectorAll !== "function") return [];
  var list;
  try { list = root.querySelectorAll(PET_LIB_FOCUS_SEL); } catch (e) { return []; }
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var c = list[i];
    var dis = c.disabled === true;
    var shown = true;
    try { if (c.hidden === true || (typeof c.getClientRects === "function" && !c.getClientRects().length)) shown = false; } catch (er) { }
    var ti = null;
    try { ti = c.getAttribute ? c.getAttribute("tabindex") : null; } catch (er2) { }
    if (!dis && shown && (ti !== null || c.tagName === "BUTTON" || c.tagName === "INPUT" || c.tagName === "SELECT" || c.tagName === "TEXTAREA")) out.push(c);
  }
  return out;
}
function petLibTrap(e) {
  var list = petLibFocusables(petLibModalCard);
  if (!list.length) return;
  var doc = typeof document !== "undefined" ? document : null;
  var ae = null;
  try { ae = doc && doc.activeElement; } catch (er) { }
  var idx = list.indexOf(ae);
  if (idx === -1) { e.preventDefault(); try { list[0].focus(); } catch (er2) { } return; }
  var n = list.length;
  var next = e.shiftKey ? (idx <= 0 ? n - 1 : idx - 1) : (idx >= n - 1 ? 0 : idx + 1);
  e.preventDefault();
  e.stopPropagation();
  try { list[next].focus(); } catch (er3) { }
}
function petLibConfirmOpen(doc) {
  if (!doc) return false;
  try {
    var dlg = typeof doc.querySelector === "function" ? doc.querySelector(".zu-compact-dlg") : null;
    if (dlg && dlg.classList && typeof dlg.classList.contains === "function" && dlg.classList.contains("zu-compact-dlg")) return true;
    if (dlg && typeof dlg.className === "string" && (" " + dlg.className + " ").indexOf(" zu-compact-dlg ") >= 0) return true;
    var ae = doc.activeElement;
    if (ae && typeof ae.className === "string" && (" " + ae.className + " ").indexOf(" zu-compact-") >= 0) return true;
  } catch (e) { }
  return false;
}
function petLibOnKey(e) {
  if (typeof stale === "function" && stale()) { petLibUnbindKey(); return; }   /* 热更旧代不再吞键 */
  if (!petLibM) return;
  var doc = typeof document !== "undefined" ? document : null;
  if (petLibConfirmOpen(doc)) return;   /* 顶层 zuConfirm 激活时放行 Tab / Escape */
  var k = e && e.key;
  if (k === "Escape") { e.preventDefault(); e.stopPropagation(); zuPetLibClose("esc"); return; }
  if (k === "Tab") petLibTrap(e);
}
function petLibBindKey() {
  var doc = typeof document !== "undefined" ? document : null;
  if (!doc || petLibKeyBound) return;
  try { doc.addEventListener("keydown", petLibOnKey, true); petLibKeyBound = true; } catch (e) { }
}
function petLibUnbindKey() {
  var doc = typeof document !== "undefined" ? document : null;
  if (!doc || !petLibKeyBound) return;
  try { doc.removeEventListener("keydown", petLibOnKey, true); } catch (e) { }
  petLibKeyBound = false;
}
function petLibCancelTask() {
  var m = petLibM;
  if (!m) return;
  /* v613：先撤回仍排在渲染端发送队列里的弹框请求（specs/pet-library.md「中止在途任务」）。
   * 失焦窗口的请求泵可能数秒才取一拍；不撤回会出现「Esc 关了弹窗、安装仍装完」（G01 取消验收）。
   * 已被泵取走的请求撤不回，由下方 taskId 的 pet-lib-cancel 兜底；taskId 未知的在途任务
   * 如实放行——在线任务靠分段超时自终止（每次抓取 20s 总限/30s 空闲，解码每轮 15s）；
   * 本地 ZIP ≤16MiB 无总时限定时器，靠字节上界 + 解码 15s 超时 + store 有界同步落盘。 */
  var cw = petLibClient();
  if (cw && typeof cw.withdrawQueued === "function") { try { cw.withdrawQueued(); } catch (e) { } }
  var tid = m.taskId;
  if (!tid && m.phase === "installing" && typeof m.installStartedAt === "number") {
    /* 兜底扫描 05-pet-client 的 st.tasks（映射形状 { [taskId]: { phase, received, total, at } }）：
     * 仅在安装阶段且记录了本次发起时刻时执行，避免 parsing 阶段 since 退化为 0 误取消无关旧任务。 */
    var st = petLibState();
    var tasks = st && st.tasks;
    if (tasks && typeof tasks === "object") {
      var bestAt = -1;
      var since = m.installStartedAt;
      for (var k in tasks) {
        if (!Object.prototype.hasOwnProperty.call(tasks, k)) continue;
        var t = tasks[k];
        if (!t || typeof t !== "object") continue;
        var at = typeof t.at === "number" ? t.at : 0;
        if (at >= since && at >= bestAt) { bestAt = at; tid = k; }
      }
    }
  }
  var c = petLibClient();
  if (tid && c && typeof c.cancel === "function") { try { c.cancel(tid, function () { }); } catch (e) { } }
  m.taskId = null;
}
function petLibStartResolve(provider) {
  var m = petLibM;
  if (!m || m.phase === "parsing" || m.phase === "installing") return;
  var inp = petLibRefs && petLibRefs.inp;
  var text = inp ? String(inp.value == null ? "" : inp.value) : "";
  if (!/\S/.test(text)) {
    m.phase = "idle";
    petLibRenderModal();
    if (petLibRefs && petLibRefs.status) petLibRefs.status.textContent = L("先粘贴安装命令、slug 或链接。", "Paste an install command, slug, or link first.");
    return;
  }
  m.phase = "parsing";
  m.error = null; m.plan = null; m.token = null; m.installStartedAt = null; m.suspended = false;
  m.lastKind = "resolve"; m.lastProvider = provider || null; m.lastText = text;
  petLibRenderModal();
  var c = petLibClient();
  if (!c || typeof c.resolve !== "function") return;
  var ep = m.epoch;
  c.resolve(text, provider || null, function (res) {
    if (!petLibM || petLibM.epoch !== ep) return;   /* 迟到回执：面板已关或已重开，一律丢弃不重开 */
    m.suspended = false;
    if (res && res.ok && res.plan && res.plan.requiresProviderConfirmation === true) { m.phase = "provider"; m.plan = res.plan; petLibRenderModal(); return; }
    if (res && res.ok && res.plan) { m.phase = "parsed"; m.plan = res.plan; m.token = res.plan.token || null; m.warnings = res.plan.warnings || []; petLibRenderModal(); return; }
    m.phase = "error"; m.error = res || { error: "network" };
    petLibRenderModal();
  });
}
function petLibStartLocal() {
  var m = petLibM;
  var c = petLibClient();
  if (!m || !c || typeof c.importLocal !== "function" || m.phase === "parsing" || m.phase === "installing") return;
  m.phase = "parsing";
  m.error = null; m.plan = null; m.token = null; m.installStartedAt = null; m.suspended = false; m.lastKind = "local";
  petLibRenderModal();
  var ep = m.epoch;
  c.importLocal(function (res) {
    if (!petLibM || petLibM.epoch !== ep) return;
    m.suspended = false;
    if (res && res.ok && res.cancelled === true) { m.phase = "idle"; petLibRenderModal(); return; }
    if (res && res.ok && res.plan) { m.phase = "parsed"; m.plan = res.plan; m.token = res.plan.token || null; m.warnings = res.plan.warnings || []; petLibRenderModal(); return; }
    m.phase = "error"; m.error = res || { error: "bad_zip" };
    petLibRenderModal();
  });
}
function petLibStartInstall(approved) {
  var m = petLibM;
  if (!m || !m.token || m.phase === "parsing" || m.phase === "installing") return;
  m.phase = "installing";
  m.taskPhase = "download"; m.prog = null; m.taskId = null; m.suspended = false;
  m.installStartedAt = typeof Date === "function" && typeof Date.now === "function" ? Date.now() : 0;
  m.lastKind = "install"; m.replaceApproved = approved === true;
  petLibRenderModal();
  var c = petLibClient();
  if (!c || typeof c.install !== "function") return;
  var ep = m.epoch;
  c.install(m.token, approved === true, function (res) {
    if (!petLibM || petLibM.epoch !== ep) return;
    m.suspended = false;
    if (res && res.ok) { m.phase = "done"; m.installed = res.package || null; if (res.taskId) m.taskId = res.taskId; petLibRenderModal(); return; }
    if (res && res.error === "exists") {
      var ex = m.plan && m.plan.existing;
      var oldName = ex && (ex.displayName || ex.key) ? (ex.displayName || ex.key) : "";
      m.phase = "parsed";                                  /* 确认期间弹框回到可安装态；取消确认可重按 */
      petLibRenderModal();
      if (typeof zuConfirm === "function") {
        zuConfirm(L("替换宠物", "Replace pet"),
          oldName ? L("已有同 ID 的宠物「", "A pet with this ID already exists (\"") + oldName + L("」。用新素材替换它吗？", "\"). Replace it with the new one?")
            : L("库里已有同 ID 的宠物，确认替换吗？", "A pet with this ID exists. Replace it?"),
          L("替换", "Replace"),
          function () { if (petLibM && petLibM.epoch === ep) petLibStartInstall(true); });
        return;
      }
      petLibStartInstall(true);   /* 沙箱降级（同 05-resmon-settings 先例）：无 zuConfirm 直接替换 */
      return;
    }
    m.phase = "error"; m.error = res || { error: "network" };
    petLibRenderModal();
  });
}
function petLibRetry() {
  var m = petLibM;
  if (!m) return;
  if (m.lastKind === "resolve") petLibStartResolve(m.lastProvider);
  else if (m.lastKind === "local") petLibStartLocal();
  else if (m.lastKind === "install") petLibStartInstall(m.replaceApproved);
}
function petLibModalClick(e) {
  var t = e && e.target;
  if (!t || typeof t.closest !== "function") return;
  var hit;
  if ((hit = t.closest(".zu-pet-lib-x"))) { zuPetLibClose("x"); return; }
  if ((hit = t.closest(".zu-pet-lib-link"))) {
    var u = hit.getAttribute("data-url") || "";
    if (/^https:\/\//.test(u) && u.length <= 200) {        /* 双重校验，与 ⚙ 面板外链同款（01:1692 先例） */
      var zg = typeof window !== "undefined" && window ? window.zcode : null;
      if (zg && typeof zg.openExternal === "function") { try { zg.openExternal(u); } catch (e2) { } }
      else if (typeof window !== "undefined" && typeof window.open === "function") window.open(u, "_blank", "noopener");
    }
    return;
  }
  if ((hit = t.closest(".zu-pet-lib-tab"))) { petLibSwitchTab(hit.getAttribute("data-tab")); return; }
  if ((hit = t.closest(".zu-pet-lib-resolve"))) { petLibStartResolve(null); return; }
  if ((hit = t.closest(".zu-pet-lib-prov"))) { petLibStartResolve(hit.getAttribute("data-provider")); return; }
  if ((hit = t.closest(".zu-pet-lib-install"))) { petLibStartInstall(false); return; }
  if ((hit = t.closest(".zu-pet-lib-cancel"))) { petLibCancelTask(); if (petLibM) { petLibM.phase = "cancelled"; petLibRenderModal(); } return; }
  if ((hit = t.closest(".zu-pet-lib-retry"))) { petLibRetry(); return; }
  if ((hit = t.closest(".zu-pet-lib-done"))) { zuPetLibClose("done"); return; }
  if ((hit = t.closest(".zu-pet-lib-localpick"))) { petLibStartLocal(); return; }
}
function petLibModalChange(e) {
  var t = e && e.target;
  if (!t || typeof t.closest !== "function" || !t.closest(".zu-pet-lib-ennow")) return;
  var m = petLibM;
  if (!m || !m.installed || !m.installed.key) return;
  var key = m.installed.key;
  var ep = m.epoch;
  if (t.checked) {
    petLibSetKeyEnabled(key, true, function (msg) {
      t.checked = false;
      if (petLibM && petLibM.epoch === ep && petLibRefs && petLibRefs.status) petLibRefs.status.textContent = msg;
      else zuPetLibNotice(msg);
    });
  } else {
    petLibSetKeyEnabled(key, false);
  }
}
function zuPetLibOpenModal(triggerEl) {
  if (!petLibSupported()) return false;   /* 旧冷主进程：卡已隐藏，这里兜底不开、不发请求 */
  var doc = typeof document !== "undefined" ? document : null;
  if (!doc || !doc.body) return false;
  if (!petLibModalEl) petLibModalBuildShell(doc);
  petLibM = {
    open: true, epoch: ++petLibEpoch, tab: "online", phase: "idle",
    plan: null, token: null, warnings: [], taskId: null, taskPhase: "download", prog: null,
    error: null, installed: null, inputValue: "", lastKind: "", lastProvider: null, replaceApproved: false,
    installStartedAt: null, suspended: false
  };
  petLibOpener = triggerEl || (doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null);
  petLibRenderModal();
  petLibModalEl.style.display = "flex";
  petLibBindKey();
  try {
    var f = (petLibM.tab === "online" && petLibRefs && petLibRefs.inp) ? petLibRefs.inp : (petLibRefs && petLibRefs.x);
    if (f && f.focus) f.focus();
  } catch (e) { }
  return true;
}
function zuPetLibClose(reason) {
  var hadTask = false;
  if (petLibM && (petLibM.phase === "parsing" || petLibM.phase === "installing")) { petLibCancelTask(); hadTask = true; }
  petLibM = null;
  petLibEpoch++;
  petLibUnbindKey();
  var doc = typeof document !== "undefined" ? document : null;
  var opener = petLibOpener;
  petLibOpener = null;
  if (petLibModalEl) {
    try { if (petLibModalEl.parentElement) petLibModalEl.remove(); } catch (e) { }
    petLibModalEl = null; petLibModalCard = null; petLibRefs = null;
  }
  var target = opener && opener.isConnected ? opener : (doc && typeof doc.querySelector === "function" ? doc.querySelector(".zu-pet-add") : null);
  if (target && target.focus) { try { target.focus(); } catch (e2) { } }
  return hadTask;
}

/* ---------- 推送订阅与启动 ---------- */
function petLibUnsubscribe() {
  if (petLibUnsub) { try { petLibUnsub(); } catch (e) { } petLibUnsub = null; }
}
function petLibOnPush(msg) {
  if (typeof stale === "function" && stale()) { petLibUnsubscribe(); petLibUnbindKey(); return; }
  /* 消费 zuPetClient.subscribe 的内部通知（合同 §10.1：{kind,...}，不含 wire 的 protocol 字段；
   * 主进程推送的 protocol===1 门控已在 zuPetClient.onPush 入口完成）。 */
  if (!msg || typeof msg !== "object") return;
  var k = msg.kind;
  if (k === "progress") {
    var m = petLibM;
    if (m && m.phase === "installing") {
      if (!m.taskId && msg.taskId) m.taskId = msg.taskId;   /* 首个 progress 带回 taskId，此后取消/匹配都认它 */
      if (m.taskId && msg.taskId === m.taskId) {
        m.taskPhase = msg.phase || m.taskPhase;
        m.prog = { received: msg.received, total: msg.total === undefined ? null : msg.total };
        petLibRenderStatus();
        petLibRenderPlan();
      }
    }
    return;
  }
  if (k === "suspend") {
    var on = msg.on === true;
    if (on) {
      petLibSuspendedNotice = true;
      zuPetLibNotice(petLibWaitFrontText());
      if (petLibM) { petLibM.suspended = true; petLibRenderStatus(); }
    } else {
      petLibClearSuspendedNotice();
      if (petLibM && petLibM.suspended) { petLibM.suspended = false; petLibRenderStatus(); }
    }
    return;
  }
  if (k === "view" || k === "config" || k === "ready") {
    if (petLibPanelRef) { try { zuPetLibSyncPanel(petLibPanelRef); } catch (e) { } }
  }
}
function zuPetLibBoot() {
  if (petLibUnsub) return;   /* 本代已启动（幂等） */
  if (typeof stale === "function" && stale()) return;   /* 热更旧代：不订阅、不建门面 */
  if (typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.subscribe === "function") {
    try { petLibUnsub = zuPetClient.subscribe(petLibOnPush); } catch (e) { petLibUnsub = null; }
  }
  if (typeof window !== "undefined") {
    try { window.__zusagePetLibUi = { open: zuPetLibOpenModal, close: zuPetLibClose, sync: zuPetLibSyncPanel }; } catch (e2) { }
  }
}
