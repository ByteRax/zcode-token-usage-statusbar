/* 05-theme-center.js —— 主题中心（§9.4）。总开关＋卡片（原生第一张「默认」＋静态目录）、
 * 状态行（☁ 应用／检查中／下载中 N%／校验中／正在应用／已下载 · 应用／使用中／可更新）、
 * ⋯菜单（检查更新／更新并应用／校验并修复／删除）、五类错误区、「自定义配置」弹框（活动主题的包渲染设置表单，
 * 2026-12-20 起不再平铺在卡片下面：以后主题多了页面放不下）、
 * 重开面板按 operationId 恢复进度。数据源：client 快照＋theme-list＋progress 事件。
 * 删除当前主题先切回默认并确认成功；未提交成功前不显示「使用中」（T04）。 */
 function zuThemeCenterHtml(L, slot) { var id = ' data-theme-size="', A = '<button'; function card(e) { var native = e.id === "builtin.native"; return '<section class="zu-theme-card" data-theme-card="' + e.id + '">' +
 (native ? '<span class="zu-theme-thumb zu-thumb-native" aria-hidden="true"></span>' : '<img class="zu-theme-thumb" src="' + ((typeof ZU_THEME_THUMBNAILS === "object" && ZU_THEME_THUMBNAILS && ZU_THEME_THUMBNAILS[e.id]) || ZU_THEME_THUMBNAIL_SNOWTALE) + '" alt="" loading="lazy">') + '<h4>' + L(e.name.zh, e.name.en) + '</h4><p class="pnote">' + L(e.blurb.zh, e.blurb.en) + '</p>' + '<p class="zu-theme-size pnote"' + id + e.id + '"></p><p class="zu-theme-stat"><span class="zu-theme-ico" data-theme-ico="' + e.id + '" aria-hidden="true" hidden></span><span class="zu-theme-state" data-theme-state="' + e.id + '" role="status"></span></p><p class="zu-theme-run" data-theme-run="' + e.id + '" role="status" hidden></p>' + '<p class="zu-theme-error" data-theme-error="' + e.id + '" role="status" hidden><span data-theme-error-text></span> ' + A + ' data-theme-error-retry></button></p>' + '<div class="zu-theme-row">' + A + ' class="zu-theme-apply" data-theme-apply="' + e.id + '"></button>' + (native ? "" : A + ' class="zu-theme-config" data-theme-config="' + e.id + '" aria-haspopup="dialog" hidden>' + L("自定义配置", "Customize") + '</button>' + A + ' class="zu-theme-config zu-theme-cancel" data-theme-cancel="' + e.id + '" hidden>' + L("取消", "Cancel") + '</button>' + A + ' class="zu-theme-menu-btn" data-theme-menu="' + e.id + '" aria-haspopup="true" aria-expanded="false" aria-label="' + L("更多操作", "More actions") + '">⋯</button>' + '<span class="zu-theme-menu" data-theme-menu-list="' + e.id + '" hidden role="menu" aria-label="' + L("主题操作", "Theme actions") + '">' +
 [["check", "检查更新", "Check for updates"], ["update", "更新并应用", "Update and apply", 1], ["redownload", "校验并修复", "Verify and repair"], ["remove", "删除", "Remove"]].map((m) => A + ' role="menuitem" data-theme-menu-item="' + m[0] + '"' + (m[3] ? " hidden" : "") + ">" + L(m[1], m[2]) + "</button>").join("") + "</span>") + "</div></section>"; } var native = { id: "builtin.native", name: { zh: "原生外观", en: "Native" }, blurb: { zh: "ZCode 原生样式，零网络、零场景资源。", en: "The native ZCode look; no network, no scene assets." } }; return '<div class="zu-theme-header"><div><div class="cap">' + L("主题", "Theme") + '</div><div class="pnote">' + L("工作空间外观与交互场景", "Workspace appearance and interactive scenes") + '</div></div>' + '<div class="zu-theme-master-wrap"><label class="zu-theme-master"><input type="checkbox" data-theme-auto-update> ' + L("自动更新", "Auto-update") + '</label><label class="zu-theme-master"><input type="checkbox" data-theme-master aria-busy="false"> ' + L("启用主题", "Enable theme") + '</label><button type="button" class="zu-theme-native-btn" data-theme-action="native" aria-label="' + L("恢复原生外观（保留每包设置与锁）", "Restore native look (keeps per-theme settings and locks)") + '">' + L("恢复原生", "Restore native") + '</button><label class="zu-theme-master zu-theme-policy-wrap"><span>' + L("全局档", "Global tier") + '</span><select data-theme-policy aria-label="' + L("全局性能档（自动／画质／节能／专注／静态）", "Global performance tier (auto/quality/eco/focus/static)") + '"><option value="auto">' + L("自动", "Auto") + '</option><option value="quality">' + L("画质", "Quality") + '</option><option value="eco">' + L("节能", "Eco") + '</option><option value="focus">' + L("专注", "Focus") + '</option><option value="static">' + L("静态", "Static") + '</option></select></label><label class="zu-theme-master"><input type="checkbox" data-theme-link aria-label="' + L("冬日联动（SnowTale 天气驱动 FrostRink 冰面）", "Winter link (SnowTale weather drives the FrostRink ice)") + '"> ' + L("联动", "Link") + '</label></div></div>' + '<div class="zu-settings-card zu-theme-editor"><div class="zu-theme-cards" data-theme-cards>' + card(native) + ZU_THEME_CATALOG.map(card).join("") + '</div>' + '<div class="zu-theme-combos" data-theme-combos><div class="cap">' + L("预设与组合", "Presets & combos") + '</div>' + '<div class="zu-theme-combo-presets" role="group" aria-label="' + L("预设", "Presets") + '"><button type="button" data-theme-preset="native">' + L("原生", "Native") + '</button><button type="button" data-theme-preset="winter">' + L("冬日", "Winter") + '</button><button type="button" data-theme-preset="focus">' + L("专注", "Focus") + '</button></div>' + '<div class="zu-theme-combo-presets" role="group" aria-label="' + L("扩展组合", "Extended combos") + '"><button type="button" data-theme-preset="natural" aria-label="' + L("应用扩展组合：自然冬日", "Apply extended combo: Natural Winter") + '">' + L("自然冬日", "Natural Winter") + '</button><button type="button" data-theme-preset="aurora" aria-label="' + L("应用扩展组合：极光露营", "Apply extended combo: Aurora Camp") + '">' + L("极光露营", "Aurora Camp") + '</button><button type="button" data-theme-preset="holiday" aria-label="' + L("应用扩展组合：圣诞快递", "Apply extended combo: Holiday Express") + '">' + L("圣诞快递", "Holiday Express") + '</button><button type="button" data-theme-preset="racing" aria-label="' + L("应用扩展组合：竞速之夜", "Apply extended combo: Racing Night") + '">' + L("竞速之夜", "Racing Night") + '</button><button type="button" data-theme-preset="quiet" aria-label="' + L("应用扩展组合：安静阅读", "Apply extended combo: Quiet Reading") + '">' + L("安静阅读", "Quiet Reading") + '</button></div>' + '<div class="zu-theme-combo-list" data-theme-combo-list role="list" aria-label="' + L("自定义组合", "Custom combos") + '"></div>' + '<div class="zu-theme-combo-ops"><label class="zu-theme-master">' + L("名称", "Name") + '<input type="text" data-theme-combo-name maxlength="40" aria-label="' + L("组合名称", "Combo name") + '"></label><button type="button" data-theme-action="combo-save">' + L("存为组合", "Save as combo") + '</button><button type="button" data-theme-action="combo-import">' + L("导入…", "Import…") + '</button></div>' + '<div class="zu-theme-combo-preview" data-theme-combo-preview hidden><p class="pnote" data-theme-combo-diff role="status" aria-live="polite"></p><div class="zu-theme-combo-btns"><button type="button" data-theme-combo-confirm>' + L("确认应用", "Apply") + '</button><button type="button" data-theme-combo-cancel>' + L("取消", "Cancel") + '</button></div></div>' + '<p class="pnote" data-theme-combo-note role="status" aria-live="polite"></p></div>' + '<div class="zu-theme-actions"><p class="pnote" data-theme-status role="status" aria-live="polite"></p>' + A + ' data-theme-action="rebase" hidden>' + L("将我的修改合入最新草稿", "Merge my edits into the latest draft") + '</button></div></div>'; }/* 「自定义配置」弹框的内容（挂在 body 的 .zu-theme-cfg 里）：标题栏＋可滚动的设置槽（包渲染的表单写进
 * [data-theme-settings-slot]）＋底部的保存状态与冲突合并按钮。卡片带 .zu-settings：表单控件（开关、标签、焦点环）的样式
 * 都挂在 .zu-settings 作用域下，弹框里的表单要和面板里长得一样就复用这个作用域；不带 .panel，面板自身的定位与尺寸规则不会命中。
 * name 是静态目录里的主题名（与卡片 <h4> 同源）。 */
function zuThemeConfigHtml(L, name) { return '<div class="zu-theme-cfg-card zu-settings"><div class="zu-theme-cfg-head"><span class="zu-theme-cfg-title">' + name + '</span><button type="button" class="zu-theme-cfg-close" data-theme-config-close aria-label="' + L("关闭", "Close") + '">\u2715</button><span class="zu-theme-cfg-actions">' + '<button type="button" data-theme-config-restore aria-label="' + L("还原为打开弹框时的设置", "Restore the settings from when this dialog was opened") + '">' + L("还原", "Restore") + '</button>' + '<button type="button" data-theme-config-cancel aria-label="' + L("丢弃未保存的修改并关闭", "Discard unsaved changes and close") + '">' + L("取消", "Cancel") + '</button>' + '<button type="button" data-theme-config-apply aria-label="' + L("保存修改（校验最新配置后提交）", "Save changes (committed against the latest configuration)") + '">' + L("应用", "Apply") + '</button>' + '<button type="button" data-theme-config-preview aria-pressed="false" aria-label="' + L("临时预览当前表单效果（不保存）", "Preview the current form temporarily (not saved)") + '">' + L("临时预览", "Preview") + '</button>' + '</span></div>' + '<div class="zu-theme-cfg-body"><div class="zu-theme-settings" data-theme-settings-slot></div></div>' + '<div class="zu-theme-cfg-foot"><p class="pnote" data-theme-config-status role="status" aria-live="polite"></p><p class="pnote" data-theme-config-note role="status" aria-live="polite"></p><button type="button" data-theme-config-rebase hidden>' + L("将我的修改合入最新草稿", "Merge my edits into the latest draft") + '</button></div></div>'; }
/* 「检查更新」的结果按客户端记住（页面存活期内每个客户端一份）：面板关了再开，不必等 theme-list 回来（失焦窗口最长 5 s 一拍）才重新标
 * 「可更新」（2026-12-19 隔离实例：重开面板后标记要再点一次检查才回来）。只在已装版本比它低时才拿来标（updatable），装好新版自然失效。 */
 var zuThemeCheckMemo = new WeakMap();
 function zuThemeCheckMemoFor(client) { if (!client || typeof client !== "object") return {}; var memo = zuThemeCheckMemo.get(client); if (!memo) { memo = {}; zuThemeCheckMemo.set(client, memo); } return memo; }
 /* 已采纳进错误区的失败记录（按 operationId，只采纳一次）：按客户端记——主进程把失败记录留 60 秒，关面板再开也不能让同一条记录复活；
  * 有界：超过 256 条时丢掉最早的一半（失败很少见，丢掉的只是早已过期的旧记录）。 */
 var zuThemeAdopted = new WeakMap();
 function zuThemeAdoptedFor(client) { if (!client || typeof client !== "object") return new Map(); var set = zuThemeAdopted.get(client); if (!set) { set = new Map(); zuThemeAdopted.set(client, set); } return set; }
 function zuThemeAdopt(set, operationId) { if (!operationId || set.has(operationId)) return; if (set.size >= 256) { var n = 128; set.forEach(function (v, k) { if (n-- > 0) set.delete(k); }); } set.set(operationId, 1); }
 /* ===== W2 A08（IF-v1.1 §C／E）：全局档五档、预设表、自定义组合存取与导入校验 =====
  * 组合存 localStorage（zusage3.themeCombos，≤20 条，每条过白名单校验）。导入按字节（≤64 KiB）、深度（≤4）、
  * 键（白名单＋拒绝 __proto__／constructor／prototype／locks／digest／rawSha256）、五档枚举逐项校验；
  * W4（IF-v2 §G／J）：theme-list 回执带 settingsSchemas（A01，已装主题的纯数据 schema）后，带 settings 的
  * 导入改为「逐包按 schema 严格校验，通过才接受；任一包取不到 schema 仍整份拒绝（fail-closed）」；
  * 组合保存与应用走同一校验（应用＝与权威文档逐包合并后整体校验，未过的包跳过并明示，绝不半改）。
  * 五档策略／联动写 00 分片偏好层（zusage3.themePolicy／themeLink），不写主题文档 runtime（IF §C）。 */
 var ZU_THEME_POLICY_MODES = ["auto", "quality", "eco", "focus", "static"];
 var ZU_THEME_COMBO_LS = "zusage3.themeCombos", ZU_THEME_COMBO_MAX = 20, ZU_THEME_COMBO_BYTES = 65536;
 /* 字面量 { __proto__: 1 } 会触发原型 setter、不建自有键——必须 null 原型对象逐键赋值。 */
 var ZU_THEME_FORBID_KEYS = Object.create(null);
 ZU_THEME_FORBID_KEYS["__proto__"] = 1; ZU_THEME_FORBID_KEYS.constructor = 1; ZU_THEME_FORBID_KEYS.prototype = 1; ZU_THEME_FORBID_KEYS.locks = 1; ZU_THEME_FORBID_KEYS.digest = 1; ZU_THEME_FORBID_KEYS.rawSha256 = 1;
 var ZU_THEME_PRESETS = [
  { id: "native", ids: [], policy: null, link: null },
  { id: "winter", ids: ["snowtale", "frostrink"], policy: null, link: true },
  { id: "focus", ids: ["obsidian"], policy: "focus", link: null }];
 /* W4 五扩展组合（06-ART「设置流程」第 2 条；键名与取值＝IF-v2 §G）：settings 是与权威文档逐包合并的增量
  *（未列出的键保持用户现值；切换前预览逐键列出差异）。quiet 不启用冰场（frostrink 不在 ids 里）。 */
 function zuThemePlSlots(first) { var o = {}, i; for (i = 0; i < 14; i++) o["pl" + (i < 10 ? "0" : "") + i + "Scene"] = i === 0 ? first : -1; return o; }
 var ZU_THEME_PRESETS_EXT = [
  { id: "natural", ids: ["snowtale", "frostrink", "obsidian"], policy: "auto", link: null, settings: { snowtale: { weatherScene: "natural", buddyAutonomy: "natural" }, frostrink: Object.assign({ playlistMode: "order" }, zuThemePlSlots(5)), obsidian: { palette2: "arctic" } } },
  { id: "aurora", ids: ["snowtale", "frostrink", "obsidian"], policy: null, link: null, settings: { snowtale: { weatherScene: "aurora" }, frostrink: { pl00Scene: 12 }, obsidian: { palette2: "aurora" } } },
  { id: "holiday", ids: ["snowtale", "frostrink", "obsidian"], policy: null, link: null, settings: { snowtale: { weatherScene: "holiday" }, frostrink: { pl00Scene: 6 }, obsidian: { palette2: "sunset" } } },
  { id: "racing", ids: ["snowtale", "frostrink", "obsidian"], policy: "quality", link: null, settings: { snowtale: { weatherScene: "light" }, frostrink: { pl00Scene: 7 }, obsidian: { palette2: "midnight", lightFx: "rainbow" } } },
  { id: "quiet", ids: ["snowtale", "obsidian"], policy: "static", link: null, settings: { snowtale: { weatherScene: "clear", snowDetail: "simple" }, obsidian: { palette2: "paper", lightFx: "halo" } } }];
 function zuThemePolicyPrefOk(mode) { return typeof mode === "string" && ZU_THEME_POLICY_MODES.indexOf(mode) >= 0; }
 function zuThemeCatalogEntryOf(id) { for (var i = 0; i < ZU_THEME_CATALOG.length; i++) if (ZU_THEME_CATALOG[i].id === id) return ZU_THEME_CATALOG[i]; return null; }
 function zuThemeSlotClash(a, b) { if (a === b) return false; var ma = zuThemeCatalogEntryOf(a), mb = zuThemeCatalogEntryOf(b); if (!ma || !mb) return false; if (ma.mode === "exclusive" || mb.mode === "exclusive") return true; return !!(ma.slot && mb.slot && ma.slot === mb.slot); }
 /* 偏好写入：mode／link 传 null 表示不动该键；确有变化才 persist（00 分片，多窗口广播）＋ policyChanged（A02 的会话提供才调）。 */
 function zuThemePolicyApply(mode, link) {
  var st = typeof state === "undefined" ? null : state, changed = false;
  if (st) {
   if (zuThemePolicyPrefOk(mode) && mode !== st.themePolicy) { st.themePolicy = mode; changed = true; }
   if ((link === true || link === false) && !!st.themeLink !== link) { st.themeLink = link ? 1 : 0; changed = true; }
  }
  if (!changed) return false;
  try { if (typeof persist === "function") persist(); } catch (e) { }
  try { if (typeof zuThemeSession !== "undefined" && zuThemeSession && typeof zuThemeSession.policyChanged === "function") zuThemeSession.policyChanged(); } catch (e) { }
  return true; }
 /* 组合设置值只收标量（schema 类型本就只有 boolean／enum／number／integer）；字符串值拒绝脚本／URL scheme／路径形态。 */
 function zuThemeComboScalarOk(v) {
  if (v === null || typeof v === "boolean") return true;
  if (typeof v === "number") return isFinite(v);
  if (typeof v === "string") return v.length <= 256 && !/[\u0000-\u001f]/.test(v) && !/<\/?script/i.test(v) && !/^(javascript|data|file):/i.test(v) && v.indexOf("..") < 0 && !/^[/\\]/.test(v) && !/^[a-zA-Z]:[/\\]/.test(v);
  return false; }
 function zuThemeComboSettingsOk(settings) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return false;
  var keys = Object.keys(settings), i, j, pack, pk;
  for (i = 0; i < keys.length; i++) {
   if (Object.prototype.hasOwnProperty.call(ZU_THEME_FORBID_KEYS, keys[i]) || !zuThemeCatalogEntryOf(keys[i])) return false;
   pack = settings[keys[i]]; if (!pack || typeof pack !== "object" || Array.isArray(pack)) return false;
   pk = Object.keys(pack);
   for (j = 0; j < pk.length; j++) { if (Object.prototype.hasOwnProperty.call(ZU_THEME_FORBID_KEYS, pk[j]) || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(pk[j]) || !zuThemeComboScalarOk(pack[pk[j]])) return false; }
  }
  return true; }
 /* 组合校验的两个递归都必须有界（R6）：深度门是 5，扫到 6 层直接提前返回（不再下潜）；禁键同理带层上限。
  * V8 的 JSON.parse 是迭代式，64KiB 深嵌套文本解析得出来，无界递归会 RangeError 且调用点（dlgImport）无 try/catch。 */
 function zuThemeComboDepth(v, lv) { if (lv === undefined) lv = 0; if (!v || typeof v !== "object") return 0; if (lv >= 6) return lv + 1; var d = 1, i, ks = Object.keys(v); for (i = 0; i < ks.length; i++) { var sub = zuThemeComboDepth(v[ks[i]], lv + 1); if (sub > 6) return sub; d = Math.max(d, 1 + sub); } return d; }
 function zuThemeComboBadKey(v, lv) { if (lv === undefined) lv = 0; if (!v || typeof v !== "object" || lv > 6) return false; var ks = Object.keys(v), i; for (i = 0; i < ks.length; i++) { if (Object.prototype.hasOwnProperty.call(ZU_THEME_FORBID_KEYS, ks[i])) return true; if (zuThemeComboBadKey(v[ks[i]], lv + 1)) return true; } return false; }
 /* ===== W4 A08（IF-v2 §G／J）：渲染端 settings schema 严格校验 =====
  * schema 来源＝theme-list 回执的 settingsSchemas（A01：已装主题的纯数据 schema，渲染端按值校验）。
  * 口径与主进程 validateSettings 一致：键集恰等（总数＝schema.fields），逐键 boolean／enum（字符串或安全整数、
  * 值必须在 values 里）／number（有限、min..max，legacy 字符串白名单）／integer（整数、min..max）。
  * schema 本身只做最小形状检查（fields 纯对象）——它是主进程受控回执，不是导入面。 */
 function zuThemeSchemasOf(listing) { var s = listing && listing.settingsSchemas; return s && typeof s === "object" && !Array.isArray(s) ? s : null; }
 function zuThemeRuleValOk(r, v) {
  if (!r || typeof r !== "object" || Array.isArray(r)) return false;
  if (r.type === "boolean") return typeof v === "boolean";
  if (r.type === "enum") { if (!Array.isArray(r.values) || r.values.length < 1 || (typeof v !== "string" && !Number.isSafeInteger(v))) return false; return r.values.indexOf(v) >= 0; }
  if (r.type === "number") return typeof v === "number" && isFinite(v) && v >= r.min && v <= r.max || Array.isArray(r.legacy) && typeof v === "string" && r.legacy.indexOf(v) >= 0;
  if (r.type === "integer") return Number.isInteger(v) && v >= r.min && v <= r.max;
  return false; }
 function zuThemeSettingsSchemaOk(schema, values) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema) || !schema.fields || typeof schema.fields !== "object" || Array.isArray(schema.fields)) return false;
  if (!values || typeof values !== "object" || Array.isArray(values)) return false;
  var vk = Object.keys(values), i;
  if (vk.length !== Object.keys(schema.fields).length) return false;
  for (i = 0; i < vk.length; i++) { if (!Object.prototype.hasOwnProperty.call(schema.fields, vk[i]) || !zuThemeRuleValOk(schema.fields[vk[i]], values[vk[i]])) return false; }
  return true; }
 /* 单条组合校验：strict＝导入口径——带 settings 时逐包要有 schema 且值过校验，任一包取不到 schema 整份拒
  * （fail-closed）；非 strict＝本地存取口径（形状校验，schema 在应用侧兜底）。返回 null＝合法，否则为原因码。 */
 function zuThemeComboValid(c, strict, schemas) {
  if (!c || typeof c !== "object" || Array.isArray(c)) return "shape";
  var keys = Object.keys(c), i, a, b, allow = { name: 1, activeThemeIds: 1, policy: 1, link: 1, settings: 1 };
  for (i = 0; i < keys.length; i++) if (!allow[keys[i]]) return "key:" + keys[i];
  if (typeof c.name !== "string" || c.name.length < 1 || c.name.length > 40 || !c.name.trim() || /[\u0000-\u001f]/.test(c.name)) return "name";
  if (!Array.isArray(c.activeThemeIds) || c.activeThemeIds.length > 9) return "ids";
  var seen = {}; for (i = 0; i < c.activeThemeIds.length; i++) { var id = c.activeThemeIds[i]; if (typeof id !== "string" || seen[id] || !zuThemeCatalogEntryOf(id)) return "id:" + String(id); seen[id] = 1; }
  for (a = 0; a < c.activeThemeIds.length; a++) for (b = a + 1; b < c.activeThemeIds.length; b++) if (zuThemeSlotClash(c.activeThemeIds[a], c.activeThemeIds[b])) return "clash";
  if (c.policy !== undefined && c.policy !== null && !zuThemePolicyPrefOk(c.policy)) return "policy";
  if (c.link !== undefined && c.link !== null && typeof c.link !== "boolean") return "link";
  if (c.settings !== undefined && c.settings !== null) {
   if (!zuThemeComboSettingsOk(c.settings)) return "settings";
   if (strict) { var sk = Object.keys(c.settings), si, sc; for (si = 0; si < sk.length; si++) { sc = schemas && typeof schemas === "object" && !Array.isArray(schemas) ? schemas[sk[si]] : null; if (!sc || !zuThemeSettingsSchemaOk(sc, c.settings[sk[si]])) return "schema"; } }
  }
  return null; }
 function zuThemeCombosLoad() {
  try {
   if (typeof localStorage === "undefined") return [];
   var raw = localStorage.getItem(ZU_THEME_COMBO_LS); if (!raw) return [];
   var data = JSON.parse(raw); if (!Array.isArray(data)) return [];
   var out = [], i; for (i = 0; i < data.length && out.length < ZU_THEME_COMBO_MAX; i++) if (zuThemeComboValid(data[i], false) === null) out.push(data[i]);
   return out;
  } catch (e) { return []; } }
 function zuThemeCombosStore(list) { try { if (typeof localStorage === "undefined") return false; localStorage.setItem(ZU_THEME_COMBO_LS, JSON.stringify(list.slice(0, ZU_THEME_COMBO_MAX))); return true; } catch (e) { return false; } }
 /* 导入：整份拒绝（返回 { error } 原因码）或整份接受（返回 { combo }，白名单字段＋通过 schema 校验的 settings）。
  * schemas＝当前 listing 的 settingsSchemas（缺省＝拿不到任何包 schema，带 settings 的导入整份拒）。 */
 function zuThemeComboFromText(text, schemas) {
  if (typeof text !== "string" || !text.trim()) return { error: "empty" };
  var bytes = text.length; try { if (typeof TextEncoder === "function") bytes = new TextEncoder().encode(text).length; } catch (e) { }
  if (bytes > ZU_THEME_COMBO_BYTES) return { error: "too_large" };
  var data; try { data = JSON.parse(text); } catch (e) { return { error: "invalid_json" }; }
  if (zuThemeComboDepth(data) > 4) return { error: "too_deep" };
  if (zuThemeComboBadKey(data)) return { error: "bad_key" };
  var why = zuThemeComboValid(data, true, schemas); if (why) return { error: why };
  return { combo: { name: data.name, activeThemeIds: data.activeThemeIds.slice(), policy: data.policy === undefined ? null : data.policy, link: typeof data.link === "boolean" ? data.link : null, settings: data.settings ? JSON.parse(JSON.stringify(data.settings)) : null } }; }
 function zuThemeComboDlgHtml(L, mode) {
  return '<div class="zu-theme-cfg-card zu-settings"><div class="zu-theme-cfg-head"><span class="zu-theme-cfg-title">' + (mode === "import" ? L("导入组合", "Import combo") : L("导出组合", "Export combo")) + '</span><button type="button" class="zu-theme-cfg-close" data-theme-dlg-close aria-label="' + L("关闭", "Close") + '">\u2715</button></div>'
   + '<div class="zu-theme-cfg-body"><textarea class="zu-theme-dlg-text" data-theme-dlg-text rows="10" spellcheck="false"' + (mode === "import" ? "" : " readonly") + ' aria-label="' + (mode === "import" ? L("粘贴组合 JSON", "Paste combo JSON") : L("组合 JSON（复制留存）", "Combo JSON (copy to keep)")) + '"></textarea></div>'
   + '<div class="zu-theme-cfg-foot"><p class="pnote" data-theme-dlg-status role="status" aria-live="polite"></p>'
   + (mode === "import" ? '<button type="button" data-theme-dlg-import>' + L("导入", "Import") + '</button>' : "")
   + '</div></div>'; }
 function zuThemeCreateCenter(opts) { var root = opts.root, client = opts.client, L = opts.L; var session = opts.session || null, navigate = typeof opts.navigate === "function" ? opts.navigate : null; var draft = null, waiting = null, opened = false, unsubs = []; var listing = null, checks = zuThemeCheckMemoFor(client), progress = new Map(), errors = new Map(), inflight = {}, cancels = new Set(), armed = null, cfg = null, cfgFocus = null, cfgThemeId = null, cfgPreview = false, slotOn = false, note = null, poll = null, listGen = 0, listFloor = 0, listFails = 0, evtSeq = 0, opSeq = new Map(), adopted = zuThemeAdoptedFor(client), pendingCombo = null, comboFocus = null, comboSig = null, nativeRemember = null, sessCache = null, dlg = null, dlgFocus = null, dlgMode = null, lastCols = 0, onColsMq = null, colsTimer = 0, comboDone = new Map();   /* adopted＝已采纳进错误区的失败记录（按 operationId，只采纳一次；按客户端存）；onColsMq＝断点 change 兜底监听组（成对增减），colsTimer＝在途列数合并定时器；comboDone＝回执未到先到的启用链终态（按 operationId，FIFO 有界） */ function q(sel) { return root.querySelector(sel); } function f(a, i) { return '[data-theme-' + a + '="' + i + '"]'; } function ga(el, a) { return el.getAttribute("data-theme-" + a); }
 function activeList(doc) { return typeof zuThemeActiveIds === "function" ? zuThemeActiveIds(doc) : []; }
 function activeOf(doc, id) { return typeof zuThemeLockOf === "function" ? !!zuThemeLockOf(doc, id) : false; }
 function lockOfDoc(doc, id) { return typeof zuThemeLockOf === "function" ? zuThemeLockOf(doc, id) : null; }
 function prevLockOfDoc(doc, id) { return typeof zuThemePrevLockOf === "function" ? zuThemePrevLockOf(doc, id) : null; }
 function catEntry(id) { for (var i = 0; i < ZU_THEME_CATALOG.length; i++) if (ZU_THEME_CATALOG[i].id === id) return ZU_THEME_CATALOG[i]; return null; }
 function themeConflicts(a, b) { if (a === b) return false; var ma = catEntry(a), mb = catEntry(b); if (!ma || !mb) return false; if (ma.mode === "exclusive" || mb.mode === "exclusive") return true; return !!(ma.slot && mb.slot && ma.slot === mb.slot); }
 function displacedById(doc, id) { return activeList(doc).filter(function (x) { return themeConflicts(x, id); }); }
 function sd() { return draft && draft.state(); } function loadErr() { try { return client.loadError && client.loadError(); } catch (e) { return null; } } function fatal(code) { return code === "unsupported_schema" || code === "corrupt_config" || code === "io_error"; }   /* 载入错误统一显示在默认卡片的错误区 */ function snap() { try { return client.snapshot(); } catch (e) { return null; } } function verified() { var s = sd(); return s && s.open ? s.verified : null; } function usable() { var s = sd(); return !!(s && s.open); } function blocked() { var s = sd(); return !usable() || !!(s && s.open && (s.pending || s.conflict)); }
 /* 宿主预检（沿用现网「外部主题冲突时不可选」）：只读外部冲突探测；视图是否就绪交给包内网关——
  * 试用实例在遮挡下也出首帧（07-document readGate），Core 不再持有宿主几何网关。 */
 function hostBlocked() { if (typeof zuThemeExternalState !== "function" || typeof document === "undefined") return false; try { var ext = zuThemeExternalState(document, window); return ext !== "none" && ext !== "detected"; } catch (e) { return true; } }
 /* 场景运行出错（包上报 fault 或实载失败，实例已拆）：按错误码给入口（Theme Engine 3.1 R2）——
  * integrity_failed＝资源损坏→「校验并修复」；瞬态码（busy／不可用／回执超时／文件系统）→「重试载入」；其余：有上一个锁给「回滚」，否则「回到默认」（§9.4、T18）。 */
 function sessionFault(id) { if (!session || typeof session.status !== "function") return null; try { var st = session.status(); if (st && st.lastFaults && st.lastFaults[id]) return String(st.lastFaults[id].code || "unknown"); return st && st.state === "failed" && st.lastFault && st.lastFault.themeId === id ? String(st.lastFault.code || "unknown") : null; } catch (e) { return null; } }
 /* rollback === false（主题列表说上一个锁已不在盘上／不自洽）＝没有可执行的回滚，只给「回到默认」 */
 function faultView(doc, id, code) {
 if (code === "integrity_failed") return { text: "场景资源损坏，可校验并修复。", textEn: "The scene files are damaged; verify and repair.", label: "校验并修复", labelEn: "Verify and repair", action: "prepare", intent: "redownload" };
 if (/^(busy|unavailable|receipt_timeout|timeout|io_error|file_in_use|window_busy)$/.test(code)) return { text: "场景暂时没能载入，可以重试。", textEn: "The scene could not load just now; try again.", label: "重试载入", labelEn: "Retry loading", action: "reload" };
 return doc && prevLockOfDoc(doc, id) && info(id).rollback !== false ? { text: "场景运行出错，可以回到上一个版本。", textEn: "The scene stopped after an error; you can go back to the previous version.", label: "回滚", labelEn: "Roll back", action: "rollback" } : { text: "场景运行出错。", textEn: "The scene stopped after an error.", label: "停用", labelEn: "Disable", action: "native" };
 }
 function faultOf(id, doc) { var code = sessionFault(id); return code ? faultView(doc, id, code) : null; }
 /* 资源损坏（Theme Engine 3.1 R2）：主进程 theme-list 的 damaged＝这个主题里归属经可信来源确认的坏锁数。说明并给「校验并修复」。 */
 function damagedView(id) { var meta = info(id); return meta.damaged && !runningOp(id) ? { text: "部分资源损坏，可校验并修复。", textEn: "Some files are damaged; verify and repair.", label: "校验并修复", labelEn: "Verify and repair", action: "prepare", intent: "redownload" } : null; } function ids() { return ZU_THEME_CATALOG.map((e) => e.id); } function info(id) { var themes = listing && Array.isArray(listing.themes) ? listing.themes : [], i; for (i = 0; i < themes.length; i++) if (themes[i] && themes[i].id === id) return themes[i]; var doc = verified(), lk = lockOfDoc(doc, id); if (lk) return { id: id, state: "active", installedVersion: lk.version || null, latest: null, bytes: null }; return { id: id, state: "available", installedVersion: null, latest: null, bytes: null }; } function installed(id) { var s = info(id).state; return s === "installed" || s === "update" || s === "active"; } /* latest 是版本对象 { version, sequence }（域的 theme-list／theme-check 同形）。旧写法拿对象和版本串比，恒为真：
    * 点过一次「检查更新」卡片就永远标「可更新」，更新完也不摘（2026-12-17 隔离宿主 #16）。版本按数值逐段比（与主进程 newer() 同口径，只认
    * x.y.z）：再早的写法拿字符串不等判断，目录里的版本比已装的低时也标「可更新」，点「更新并应用」却被主进程按「已是最新」原地保持（2026-12-19 隔离实例）。 */
 function zuThemeVersionNewer(a, b) { var p = function (v) { return typeof v === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v) ? v.split(".").map(Number) : null; }, x = p(a), y = p(b); return !!(x && y) && (x[0] !== y[0] ? x[0] > y[0] : x[1] !== y[1] ? x[1] > y[1] : x[2] > y[2]); }
 function updatable(id) { var i = info(id), c = checks[id], have = i.installedVersion || (listing && c && c.current) || null, latest = c && c.latest ? c.latest.version : i.latest && i.latest.version; return !!(have && latest && zuThemeVersionNewer(latest, have)); } function rank(stage) { return stage === "done" || stage === "failed" || stage === "cancelled" ? 2 : 1; } function opFor(id) {
 /* 同主题多操作记录时以最新写入为准（每窗口每主题同时只有一个进行中操作）。 */
 var found = null; progress.forEach(function (op) { if (op.themeId === id) found = op; }); return found; } /* 只认本窗口的在途操作：别的窗口的进度经 theme-list 回来时 cancellable 为 false（提交段短暂不可取消的仍是本窗的） */
 function runningOp(id) { var op = opFor(id); return op && rank(op.stage) === 1 && (op.cancellable !== false || (op.stage === "commit" && (op.own === true || opSeq.has(op.operationId)))) ? op : null; }   /* 提交段短暂不可取消：只认本窗口收到过实时进度的操作（opSeq 有它），他窗的提交段记录不算本窗在途 */ function busyTheme(id) { return !!inflight[id] || !!runningOp(id); } /* busy 只算本窗口的在途操作：他窗的进度经 theme-list 回来时 cancellable 为 false（域的 busy 口径本来就是「同窗口单在途」），此前不分窗口一律锁面板 */
 function anyBusy() { var busy = Object.keys(inflight).length > 0; progress.forEach(function (op) { if (rank(op.stage) === 1 && op.cancellable !== false) busy = true; }); return busy; }
 /* 错误分类（§10）：错误码 → 文案行号；每行动作固定（ERROR_ACTION）：retry=prepare／
   * update=转插件更新分区／reset=重置配置／refresh=重读草稿；未分类错误走第 9 行兜底。 */
  /* Theme Engine 3.1：busy／no_previous／not_installed 不再以「操作失败（busy）」露出内部错误码；动作 none＝只说明、不重试 */
  var ERROR_ROW = { offline: 0, not_found: 0, timeout: 0, no_space: 1, integrity_failed: 2, catalog_invalid: 2, version_conflict: 2, too_large: 2, unsafe_redirect: 2,
   unsupported_host_api: 3, unsupported_format: 3, expired_catalog: 10, replayed_catalog: 11, init_failed: 4, revision_conflict: 5, channel_unconfigured: 6,
   unsupported_schema: 7, corrupt_config: 7, io_error: 8, file_in_use: 8, busy: 12, not_installed: 13, no_previous: 14, window_busy: 15,
   /* Theme Engine 3.1 R2（对抗审查 R3）：「校验并修复」能修到的只有用户回滚过的版本——主进程不替用户重选（rolled_back）；说明即可，要用它就走「更新并应用」 */
   rolled_back: 16 };
  var ERROR_ACTION = ["prepare", "prepare", ["prepare", "redownload"], "update", "prepare", "refresh", "update", "reset", "prepare", "prepare", "update", "update", "none", "prepare", "none", "prepare", "none"];
  var ERROR_ROWS = [
  ["离线，无法连接主题源。", "Offline; the theme source is unreachable.", "重试", "Retry"],
  ["存储空间不足。", "Not enough storage space.", "重试", "Retry"],
  ["下载内容校验失败。", "The download failed verification.", "校验并修复", "Verify and repair"],
  ["当前插件版本不支持此主题。", "This ZCode build cannot use this theme.", "检查插件更新", "Check for plugin updates"],
  ["场景初始化失败。", "The scene failed to initialize.", "重试", "Retry"],
  ["配置已被其他窗口修改。", "Another window changed the configuration.", "刷新", "Refresh"],
  ["主题下载通道未配置，请升级插件。", "The theme channel is not configured; upgrade the plugin.", "检查插件更新", "Check for plugin updates"],
  ["主题配置不可用，原文件已保留。", "The theme configuration is unusable; the original file is kept.", "重置主题配置", "Reset theme configuration"],
  ["文件系统错误。", "A filesystem error occurred.", "重试", "Retry"],
  ["操作失败。", "The operation failed.", "重试", "Retry"],
  /* 目录过期与目录回放原先和「版本不支持」共用一行（规格 §10 旧表）：目录过期时面板说「当前插件版本不支持此主题」，与事实不符（2026-12-19 隔离实例） */
  ["主题目录已过期，请检查插件更新。", "The theme catalog has expired; check for plugin updates.", "检查插件更新", "Check for plugin updates"],
  ["主题目录比已接受过的旧或内容不同，已忽略。", "The theme catalog is older than or differs from an accepted one; it was ignored.", "检查插件更新", "Check for plugin updates"],
  /* busy／no_previous：说明即可，没有可执行的动作（此前落兜底行，显示「操作失败（busy）。重试」） */
  ["另一个操作正在进行，请等它结束。", "Another operation is still running; wait for it to finish.", "", ""],
  ["主题尚未安装。", "The theme is not installed yet.", "重试", "Retry"],
  ["没有可回滚的版本。", "There is no previous version to roll back to.", "", ""],
  /* Theme Engine 3.1 R2：冷层在窗口里执行引导脚本超时＝窗口一时没空（不是这个版本跑不起来）：不记版本失败，给重试 */
  ["窗口正忙，场景没能启动。请稍后重试。", "The window was busy and the scene could not start; try again shortly.", "重试", "Retry"],
  /* rolled_back：修复没有替你切回回滚过的版本；文案行不带按钮 */
  ["能修复到的只有你回滚过的版本，没有替你切换。要用它，请手动更新或应用。", "The only version available is one you rolled back from, so nothing was switched. To use it, update or apply it yourself.", "", ""]];
 /* ver＝该主题仍在正常运行的版本：新候选试用失败（init_failed）时文案说明「继续使用 x」（旧版照常，不被失败候选的版本号顶替），动作照表。 */
 /* 失败来源：本次错误区记的，或主进程持久的失败记录（theme-list 的 failed——重启／重开面板后仍说明并给重试） */
 function failureOf(id) { var f = errors.get(id); if (f) return f; var meta = info(id); return meta.failed ? { error: meta.failed.error, intent: "update" } : null; }
 function errorView(error, ver, idle) {
 /* ver＝在用版本（「继续使用 x」）；idle＝不在用时盘上另一个可用的版本（「已安装的 x 仍可应用」）；两者都没有才是「场景初始化失败」 */
 var known = Object.prototype.hasOwnProperty.call(ERROR_ROW, error), row = known ? ERROR_ROW[error] : 9, base = error === "init_failed" && ver ? ["更新失败，继续使用 " + ver + "。", "The update failed; still using " + ver + ".", "重试", "Retry"] : error === "init_failed" && idle ? ["更新失败，已安装的 " + idle + " 仍可应用。", "The update failed; the installed " + idle + " can still be applied.", "重试", "Retry"] : ERROR_ROWS[row], act = ERROR_ACTION[row];   /* 动作 none：文案行不带按钮 */
 /* 未收录的错误码原样随文案露出（否则只能看到一句「操作失败」，排查没有抓手）；文案表内照旧。 */
 return { text: known || typeof error !== "string" || !error ? base[0] : base[0].replace(/。$/, "（" + error + "）。"), textEn: known || typeof error !== "string" || !error ? base[1] : base[1].replace(/\.$/, " (" + error + ")."), label: base[2], labelEn: base[3], action: Array.isArray(act) ? act[0] : act, intent: Array.isArray(act) ? act[1] || null : null };
 } function bad(id, r) { if (!r || !r.ok) { errors.set(id, { error: r && r.error || "unavailable" }); return true; } return false; } function request(action, payload, done) { try { return client.request(action, payload, function (result) { if (result && result.snapshot !== undefined) sync(); if (done) done(result); }); } catch (e) { if (done) done(UNAVAIL); return null; } } function prepare(id, intent) { var doc = verified(); inflight[id] = true; errors.delete(id); note = null; sync(); request("theme-prepare", { protocol: 1, themeId: id, intent: intent, expectedRevision: doc ? doc.revision : 0, lang: client.lang(), tokens: client.tokens() }, function (result) { delete inflight[id]; bad(id, result); sync(); relist(); }); } /* 直发路径：候选 ⊆ 当前活动集（合同允许的「保留子集」变更）——draft.update→apply（CAS）收口，错误映射沿用原实现。
 * wantRev 透传给 draft.apply（组合链的补偿用它钉修订；直发路径不传＝按草稿基线，既有语义不变）。 */
 function applyNow(arr, done, settingsEdit, wantRev) { var s = sd(); if (!s || !s.open || s.pending || s.conflict) { sync(); return false; } arr = Array.isArray(arr) ? arr : []; s.draft.activeThemeIds = arr; if (settingsEdit && typeof settingsEdit === "object") s.draft.settingsEdit = settingsEdit; if (!draft.update(s.draft)) { sync(); return false; } return draft.apply(function (result) { if (result && !result.ok && result.error !== "revision_conflict") { if (armed && armed.stage === "switching" && arr.indexOf(armed.id) < 0) { errors.set(armed.id, { error: result.error }); armed = null; } else if (arr.length) errors.set(arr[0], { error: result.error }); else errors.set("builtin.native", { error: result.error }); } sync(); if (done) done(result); }, wantRev) !== false; }
 /* ===== 组合启用链（2026-12-31 真机回修）：候选含当前未激活主题时直接 theme-apply 必回 invalid_config（合同：apply 只能保留
  * 当前活动集的子集，不能无锁新增主题——启用必须走 theme-prepare(intent "apply")→trial→theme-ready→commit 落锁，卡片「启用」
  * 同链、真机可用）。改法：候选分成「已激活」与「需启用」，需启用的逐个串行走启用链（同窗口单在途：上一项操作终态 done 且
  * 快照落锁 activeOf 为真才发下一项），全部落锁后再发一次 theme-apply（此时候选 ⊆ locks：停用要停的、写设置增量）。
  * 某个启用失败即停，不再继续后面的启用与 apply；本次已启用的主题以 CAS 钉在「本次启用后修订」发一次停用补偿——revision
  * 仍属本次才落盘；已被别人推进则必回 revision_conflict 进既有冲突态（rebase 可用，他人修改保留）。预览阶段照旧零写入。 */
 var comboChain = null, COMBO_DONE_MAX = 8;   /* comboDone（zuThemeCreateCenter 局部变量）＝终态比受理回执先到的窄乱序缓存（A10 r4 终审 P3）：真域同步受理、异步推终态，progress done 可能抢在回执前到——直接丢弃会让链等不到终态、卡到面板关闭 */
 function comboBufferAdd(opId, evt) {
  if (!opId) return;
  if (comboDone.has(opId)) comboDone.delete(opId);
  comboDone.set(opId, { stage: evt.stage, error: evt.error || null });
  while (comboDone.size > COMBO_DONE_MAX) comboDone.delete(comboDone.keys().next().value);   /* FIFO 有界：只兜几毫秒的乱序窗口，最老先出 */
 }
 function comboBufferTake(opId) { var hit = comboDone.get(opId) || null; if (hit) comboDone.delete(opId); return hit; }
 function comboUnwatch(c) { while (c.subs.length) { var u = c.subs.pop(); try { u(); } catch (e) { } } }
 function comboCheck(c) {
  if (comboChain !== c || c.finished) return;
  var id = c.need[c.idx]; if (!id) return;
  if (c.terminal && c.terminal !== "done") { comboFail(c, id, { ok: false, error: c.terminalError || (c.terminal === "cancelled" ? "cancelled" : "unavailable") }); return; }
  if ((c.terminal === "done" || !c.opId) && activeOf(verified(), id)) { c.enabled.push(id); c.idx++; var d2 = verified(); if (d2) c.lastRev = d2.revision; c.opId = null; c.terminal = null; comboStep(c); }
 }
 function comboStep(c) {
  if (comboChain !== c || c.finished) return;
  var doc = verified();
  while (c.idx < c.need.length && doc && activeOf(doc, c.need[c.idx])) { c.enabled.push(c.need[c.idx]); c.idx++; var d3 = verified(); if (d3) c.lastRev = d3.revision; }   /* 链上被别的窗口抢先启用：直接计入 */
  if (c.idx >= c.need.length) { comboFinishApply(c); return; }
  var id = c.need[c.idx];
  c.opId = null; c.terminal = null; c.terminalError = null;
  inflight[id] = true; errors.delete(id); sync();
  request("theme-prepare", { protocol: 1, themeId: id, intent: "apply", expectedRevision: doc ? doc.revision : 0, lang: client.lang(), tokens: client.tokens() }, function (result) {
   delete inflight[id];
   if (comboChain !== c || c.finished) { sync(); relist(); return; }
   if (!result || !result.ok) { bad(id, result); comboFail(c, id, result); sync(); relist(); return; }
   c.opId = typeof result.operationId === "string" && result.operationId ? result.operationId : null;
   if (!c.opId && !activeOf(verified(), id)) { comboFail(c, id, { ok: false, error: "unavailable" }); sync(); relist(); return; }   /* 回执缺 operationId 没法跟终态：不空等 */
   var early = c.opId ? comboBufferTake(c.opId) : null;   /* 受理回执前推来的终态：补登记后 comboCheck 立即结算（快照已落锁→推进；未落锁→等 subscribe 兜底） */
   if (early) { c.terminal = early.stage; c.terminalError = early.error; }
   sync(); relist(); comboCheck(c);
  });
 }
 function comboFail(c, id, result) {
  if (c.finished) return; c.finished = true; comboUnwatch(c);
  var doc = verified();
  var rest = doc ? activeList(doc).filter(function (x) { return c.enabled.indexOf(x) < 0; }) : [];
  var reported = false, finish = function () { if (reported) return; reported = true; if (comboChain === c) comboChain = null; note = null; sync(); if (c.done) c.done(result || { ok: false, error: "unavailable" }); };
  /* 补偿＝把本次已启用的主题停用回去：CAS 钉在本次启用后的修订（draft.base 已被新快照推走，不能按 base 发）；
   * revision 仍属本次→落盘还原；别人已推进→revision_conflict→既有冲突态，不动他人修改。 */
  if (c.enabled.length && doc && c.lastRev !== null) { if (applyNow(rest, finish, null, c.lastRev) === false) finish(); }
  else finish();
 }
 function comboFinishApply(c) {
  c.applying = true;
  /* 设置增量按当前权威重新逐包合并再提交：启用 commit 会给新包落种子设置，按确认时的旧文档合并会漏键（主进程 schema 恰等校验必拒） */
  var doc = verified(), se = null, k;
  if (c.settingsEdit && doc) { se = {}; for (k in c.settingsEdit) if (Object.prototype.hasOwnProperty.call(c.settingsEdit, k)) { var b = doc.settings && doc.settings[k] && typeof doc.settings[k] === "object" && !Array.isArray(doc.settings[k]) ? doc.settings[k] : {}; se[k] = Object.assign({}, b, c.settingsEdit[k]); } }
  var ok = applyNow(c.ids, function (result) { if (comboChain === c) { c.finished = true; comboUnwatch(c); comboChain = null; } sync(); if (c.done) c.done(result); }, se);
  if (!ok) { c.finished = true; comboUnwatch(c); if (comboChain === c) comboChain = null; sync(); if (c.done) c.done({ ok: false, error: "unavailable" }); }
 }
 function applyCandidate(nextIds, done, settingsEdit) {
  var s = sd(); if (!s || !s.open || s.pending || s.conflict || comboChain) { sync(); return false; }
  var arr = nextIds === "builtin.native" ? [] : (Array.isArray(nextIds) ? nextIds.slice() : []);
  var doc = verified();
  var need = doc ? arr.filter(function (id) { return !activeOf(doc, id); }) : [];
  if (!need.length || !doc) return applyNow(arr, done, settingsEdit);
  var c = { ids: arr, need: need, idx: 0, enabled: [], settingsEdit: settingsEdit && typeof settingsEdit === "object" ? settingsEdit : null, done: done || null, opId: null, terminal: null, terminalError: null, lastRev: doc.revision, finished: false, subs: [] };
  comboChain = c;
  c.subs.push(client.onEvent(function (evt) {
   if (comboChain !== c || c.finished || !evt || evt.type !== "progress") return;
   if (evt.stage !== "done" && evt.stage !== "failed" && evt.stage !== "cancelled") return;
   if (!c.opId) {   /* 本步还没拿到受理回执：当前待启用主题的终态先入有界缓存，回执一到即结算；别的操作／别的主题不占位 */
    if (evt.operationId && c.idx < c.need.length && evt.themeId === c.need[c.idx]) comboBufferAdd(evt.operationId, evt);
    return;
   }
   if (evt.operationId !== c.opId) return;
   c.terminal = evt.stage; c.terminalError = evt.error || null; comboCheck(c);
  }));
  c.subs.push(client.subscribe(function () { if (comboChain === c && !c.finished) comboCheck(c); }));
  comboStep(c); sync();
  return true;
 }
 function disableOne(id, done) { var doc = verified(); if (!doc) return false; return applyCandidate(activeList(doc).filter(function (x) { return x !== id; }), done); } /* 检查更新：请求在途给文字反馈并防重入；失败进错误区（「重试」仍是检查）；已是最新在状态行说明（规格 §9.4.3、§10）。 */
 function check(id) { if (inflight[id]) return; inflight[id] = "check"; note = null; errors.delete(id); sync(); request("theme-check", { themeId: id }, function (result) { delete inflight[id]; const failed = bad(id, result); if (failed) errors.get(id).intent = "check"; else { checks[id] = result; if (installed(id) && !updatable(id)) note = [id, L("已是最新版本。", "You are up to date.")]; } sync(); if (!failed) relist(); }); }   /* 检查更新后重列：状态行的「可更新至 x」跟着新目录走 */ function armedList(a) { relist(function (r) { if (armed === a) { if (r && r.ok && installed(a.id)) a.stage = "ready"; else armed = null; } sync(); }); }   /* 清单回来了主题却已不在（别的窗口抢先删了）：没什么可确认的，退出确认态——否则状态行一直停在「确认删除」而菜单项已收起 *//* 列表请求的新旧判定（#994 复审）：每笔记代际，成功落地后抬「已应用下界」——比它旧的请求迟到的回执（乱序、关闭前
  * 发出的）一律不碰目录、进度和轮询；close 再抬一次下界，同实例重开也接不住关闭前的回执。只有 ok 且带 operations 数组的
  * 回执才是权威操作表（域的 theme-list 恒带；空表＝操作都已结束）：失败、unavailable、缺字段的回执不伪造完成，仍有活动
  * 操作就沿用既有 2 s 节拍有界重试，连续取不到就停表（终态事件、重开面板等下一次触发照常重列）。请求发出之后才到的实时
  * 进度对该回执免疫（它的快照可能更早），不因此被清掉。done 每笔照常结算——确认删除的流程靠它收尾。 */
 var LIST_FAIL_LIMIT = 3;
 function listRunning() { var hit = false; progress.forEach(function (op) { if (rank(op.stage) === 1 && !inflight[op.themeId]) hit = true; }); return hit; }
 function applyList(result, sentAt) {
 var okList = !!(result && result.ok), ops = okList && Array.isArray(result.operations) ? result.operations : null;
 if (okList) listing = result;
 if (!ops) listFails++; else { listFails = 0;
 progress.forEach(function (op, key) { if (rank(op.stage) === 1 && !(opSeq.get(key) > sentAt) && !ops.some(function (o) { return o && o.operationId === key; })) { progress.delete(key); opSeq.delete(key); } });
 ops.forEach(function (op) { if (op && op.operationId && !(opSeq.get(op.operationId) > sentAt) && (!progress.has(op.operationId) || (rank(op.stage) === 2 && rank(progress.get(op.operationId).stage) === 1))) progress.set(op.operationId, op);
   /* 面板关着时本窗口失败的操作（离线、超时…）：记录还在的 60 s 内重开面板仍看到原因与重试，而不是一张空卡。
     * 只采纳 own === true 的记录（别的窗口的失败不串台；字段缺席＝旧域，不采纳），且每条只采纳一次（重试成功后不再复活） */
   if (op && op.stage === "failed" && op.error && op.themeId && op.own === true && op.operationId && !inflight[op.themeId] && !errors.has(op.themeId) && !adopted.has(op.operationId)) { zuThemeAdopt(adopted, op.operationId); errors.set(op.themeId, { error: op.error, intent: op.intent }); } }); }
 if (opened && poll === null && listRunning() && (ops || listFails < LIST_FAIL_LIMIT)) poll = setTimeout(function () { poll = null; relist(); }, 2000);
 sync(); }
 function relist(done) { if (!opened) return; var gen = ++listGen, sentAt = evtSeq; request("theme-list", {}, function (result) { var live = opened && gen > listFloor; if (live) { if (result && result.ok) listFloor = gen; applyList(result, sentAt); } if (done) done(result); }); } function sizeText(bytes) { bytes = Number(bytes) || 0; return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(bytes / 1024)) + " KB"; }
 /* 删除确认（CONTRACT「显示实际可释放大小，区分共享依赖」）：可释放字节与共用标记来自 theme-list，且必须是为删除现取的：先前目录是主题还在用时取的，会把 1.4 MB 报成 1 KB（2026-12-17 隔离宿主 #20）。 */
 function stateLine(id) { if (armed && armed.id === id) { var meta = info(id); return armed.stage === "switching" ? (armed.was && !armed.req ? L("正在切回默认…", "Switching to native…") : L("正在准备删除…", "Preparing removal…")) : L("确认删除：可释放约 ", "Confirm removal: frees about ") + sizeText(meta.reclaimable) + (meta.shared ? L("，与其他主题共用的依赖会保留", "; dependencies shared with other themes are kept") : ""); } var applying = L("正在应用", "Applying"); if (inflight[id]) return inflight[id] === "check" ? L("检查中", "Checking") : inflight[id] === "remove" ? L("正在卸载…", "Removing…") : inflight[id] === "rollback" ? L("正在回滚…", "Rolling back…") : applying;   /* 请求在途（主进程 1s 节拍取件，失焦窗口最长 5s）：点下去先给文字反馈，不能只灰按钮 */ var op = runningOp(id); if (op) { if (cancels.has(op.operationId)) return L("正在取消…", "Cancelling…"); if (op.stage === "resolve") return L("检查中", "Checking"); if (op.stage === "download") { var total = Number(op.total) || 0; return L("下载中 ", "Downloading ") + (total > 0 ? Math.min(100, Math.max(0, Math.round((Number(op.received) || 0) / total * 100))) : 0) + "%"; } if (op.stage === "verify") return L("校验中", "Verifying"); return applying;   /* install | trial | commit */
 } /* 可更新时写明「当前版本 → 可更新到的版本」（预取了新版本时两者不同，不能混为一个版本号）。
  * Theme Engine 3.1 R2：主进程按选锁口径给出候选状态——held（最新候选是被用户主动回滚的版本）、prefetched（已下载、未试运行）、
  * damaged（归属可确认的坏锁数）。状态行照实说：回滚后的在用版本不被「可更新」盖掉；预下载候选说明「已下载，可应用」；
  * 只剩坏锁的主题说明「资源损坏，可校验并修复」。installedVersion 恒等于普通应用真正会用到的版本（与主进程选锁同一口径）。 */
 var doc = verified(), active = activeOf(doc, id), meta = info(id), to = updatable(id) ? (meta.latest && meta.latest.version) || (checks[id] && checks[id].latest && checks[id].latest.version) : null;
 if (active) {
 if (meta.held) return L("已回滚至 " + meta.installedVersion + (to ? " · 可手动重试 " + to : ""), "Rolled back to " + meta.installedVersion + (to ? " · retry " + to + " manually" : ""));
 if (meta.prefetched) return L("使用中 · " + meta.prefetched.version + " 已下载，可应用", "In use · " + meta.prefetched.version + " downloaded, ready to apply");
 return to ? L("使用中 · 可更新至 " + to, "In use · update to " + to) : updatable(id) ? L("使用中 · 可更新", "In use · update available") : L("使用中", "In use");
 }
 var disp = id !== "builtin.native" ? displacedById(doc, id) : [];
 var dispNote = disp.length ? L(" · 将替换 ", " · replaces ") + disp.map(function (x) { var e = catEntry(x); return e ? L(e.name.zh, e.name.en) : x; }).join("、") : "";
 if (installed(id)) {
 if (meta.damaged && !meta.installedVersion) return L("资源损坏，可校验并修复", "Damaged; verify and repair");
 if (meta.held) return L("已跳过 " + meta.held.version + "，可手动重试", "Skipped " + meta.held.version + "; retry manually");
 return (to || updatable(id) ? L("已下载 · 可更新" + (to ? "至 " + to : ""), "Downloaded · update" + (to ? " to " + to : " available")) : L("已下载", "Downloaded")) + dispNote;
 }
 return disp.length ? dispNote.slice(3) : ""; } function syncCard(id) { var doc = verified(), s = draft && draft.state(), active = id === "builtin.native" ? activeList(doc).length === 0 : activeOf(doc, id); var node = q(f('card', id)), meta = info(id); if (node) node.setAttribute("data-theme-active", active ? "1" : "0"); node = q(f('state', id)); if (node) node.textContent = stateLine(id);
 node = q(f('size', id)); if (node) { var chk = checks[id], bytes = meta.bytes, sum = bytes && (bytes.compressed || bytes.raw) || 0, l1 = chk && chk.latest, l2 = meta.latest, latest = l1 && l2 ? ((Number(l2.sequence) || 0) >= (Number(l1.sequence) || 0) ? l2 : l1) : l1 || l2, ver = meta.installedVersion || (latest && latest.version) || null; node.textContent = ver ? ver + (sum ? " \u00b7 " + L("约 ", "About ") + sizeText(sum) : "") : sum ? L("约 ", "About ") + sizeText(sum) : ""; } node = q(f('apply', id)); if (node) { node.disabled = blocked() || busyTheme(id) || (id === "builtin.native" ? active : (!active && anyBusy())); node.textContent = id === "builtin.native" ? L("全部停用", "Disable all") : active ? L("停用", "Disable") : installed(id) ? L("启用", "Enable") : L("☁ 启用", "☁ Enable");
   node.disabled = node.disabled || (id !== "builtin.native" && !active && hostBlocked()); } node = q(f('config', id)); if (node) { node.hidden = !active; node.disabled = !usable() || blocked(); } node = q(f('error', id)); if (node) { var loadError = loadErr(), failure = failureOf(id) || (fatal(loadError) && id === "builtin.native" ? { error: loadError } : null); var idle = meta && meta.installedVersion && !(meta.failed && meta.failed.version === meta.installedVersion) ? meta.installedVersion : null, lk = lockOfDoc(doc, id);
 var view = failure && !runningOp(id) ? errorView(failure.error, active && lk ? lk.version : null, active ? null : idle) : active && faultOf(id, doc) || damagedView(id) || null; node.hidden = !view; if (view) { var text = node.querySelector("[data-theme-error-text]"), retry = node.querySelector("[data-theme-error-retry]"); if (text) text.textContent = L(view.text, view.textEn); if (retry) { retry.hidden = view.action === "none" || !!inflight[id];   /* 回滚等在途：按钮收起，等回执 */ retry.textContent = L(view.label, view.labelEn); retry.setAttribute("data-theme-error-action", view.action); if (view.intent) retry.setAttribute("data-theme-error-intent", view.intent); else retry.removeAttribute("data-theme-error-intent"); } } } node = q(f('menu', id)); if (node) { node.disabled = !usable() || anyBusy(); var list = q(f('menu-list', id)); node.setAttribute("aria-expanded", list && !list.hidden ? "true" : "false"); var updateItem = list.querySelector('[data-theme-menu-item="update"]'); if (updateItem) updateItem.hidden = !updatable(id); var removeItem = list.querySelector('[data-theme-menu-item="remove"]'), repairItem = list.querySelector('[data-theme-menu-item="redownload"]'), has = installed(id);   /* 未安装的主题没有可修复／可删除的东西 */
 if (removeItem) { removeItem.hidden = !has; removeItem.textContent = armed && armed.id === id && armed.stage === "ready" ? L("确认删除", "Confirm removal") : L("删除", "Remove"); }
 if (repairItem) repairItem.hidden = !has; }
 node = q(f('cancel', id)); if (node) { var ro = runningOp(id); node.hidden = !(ro && ro.cancellable !== false && ro.stage !== "commit" && !cancels.has(ro.operationId)); }
 node = q(f('ico', id)); if (node) { var glyph = icoFor(id); node.textContent = glyph; node.hidden = !glyph; }   /* 状态文字＋图标并用（02-S4）：图标纯装饰（aria-hidden），语义在状态行文字里 */
 node = q(f('run', id)); if (node) { var rt = runText(id); node.textContent = rt; node.hidden = !rt; } } /* 槽位撤下（关面板／切分区／换主题）＝落盘设置草稿：表单在包里，草稿经 edit 流到会话；此前没有任何调用方，
    * 真机上拖了滑块关面板，配置原样不动（2026-12-17 隔离宿主 #14）。保存失败亮卡片错误行；草稿留在会话里下次关闭再试。 */
 function dropSlot() { if (!slotOn) return; slotOn = false; var id = cfgThemeId || (activeList(verified())[0] || null); try { session.applySettingsEdit(function (result) { if (id && bad(id, result) && opened) sync(); }); } catch (e) { } try { session.closeSettings(); } catch (e) { } }
/* 「自定义配置」弹框（2026-12-20）：挂在 body 上的文档级节点（面板有 transform，挂在面板里 position:fixed 会被面板框住）。
 * 打开＝把设置槽交给会话（包渲染表单）；关闭（✕／Escape／点遮罩／换主题／关面板）＝落盘设置草稿并撤表单，焦点回到按钮上。 */
 function cfgDoc() { return opts.document || (root && root.ownerDocument) || (typeof document !== "undefined" ? document : null); }
 function cfgOpen(id) {
 if (cfg || !session || typeof session.openSettings !== "function") return; var doc = cfgDoc(); if (!doc || !doc.body || typeof doc.createElement !== "function") return;
 var entry = null; ZU_THEME_CATALOG.forEach(function (e) { if (e.id === id) entry = e; }); if (!entry) return; var name = L(entry.name.zh, entry.name.en);
 var el = doc.createElement("div");
 el.setAttribute("class", "zu-theme-cfg"); el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true"); el.setAttribute("aria-label", name + " \u00b7 " + L("自定义配置", "Customize"));
 el.innerHTML = zuThemeConfigHtml(L, name);
 el.addEventListener("click", cfgClick); el.addEventListener("keydown", cfgKey); el.addEventListener("focusout", cfgFocusOut);
 doc.body.appendChild(el); cfg = el; cfgThemeId = id; cfgPreview = false;
 slotOn = true; try { session.openSettings(el.querySelector("[data-theme-settings-slot]"), id); } catch (e) { }
 sync(); var close = el.querySelector("[data-theme-config-close]"); if (close) close.focus();
 }
 /* W4（IF-v2 §J）四件套：还原＝让会话按权威快照重发表单（表单回到打开时的值）；应用＝CAS（唯一落盘口）；
  * 取消＝丢弃草稿关闭（不提交、焦点回发起按钮）；临时预览＝只改包侧 draft 的明示开关（不发任何持久化消息）。
  * ✕／Escape／遮罩／换主题／关面板沿用「先提交再撤表单」的既有路（#14 口径，共享测试钉住）。 */
 function cfgNote(text) { var n = cfg && cfg.querySelector("[data-theme-config-note]"); if (n) n.textContent = text; }
 function cfgPreviewSet(on) {
  cfgPreview = on === true;
  var pb = cfg && cfg.querySelector("[data-theme-config-preview]"); if (pb) pb.setAttribute("aria-pressed", cfgPreview ? "true" : "false");
  return !!pb; }
 function cfgRestore() {
  if (!cfg || !session || typeof session.openSettings !== "function") return;
  /* 还原前先作废会话侧的在途草稿：openSettings 对同主题重开有意保留草稿（会话层既有口径），而包侧只在用户
   * 输入时发 edit 帧、重发 ui 不会把草稿刷回权威值——不丢的话此后点 ✕（dropSlot → applySettingsEdit）会把
   * 还原前的改动落盘，与下面「未保存的改动已丢弃」的说明相反。旧会话没有 discardEdit 时照旧只重发表单。 */
  try { if (typeof session.discardEdit === "function") session.discardEdit(cfgThemeId); } catch (e) { }
  try { session.openSettings(cfg.querySelector("[data-theme-settings-slot]"), cfgThemeId); } catch (e) { }
  cfgPreviewSet(false);
  cfgNote(L("已还原为打开弹框时的设置；未保存的改动已丢弃。", "Restored to the settings from when this dialog was opened; unsaved changes were discarded."));
  sync(); }
 function cfgApply() {
  if (!cfg) return; var id = cfgThemeId, ok = false;
  cfgNote(L("正在保存…", "Saving…"));
  try { ok = session.applySettingsEdit(function (result) {
   if (result && result.ok) cfgNote(L("已保存。", "Saved."));
   else { if (id && bad(id, result) && opened) sync(); cfgNote(L("保存失败，请重试。", "Save failed; try again.")); }
   sync(); }); } catch (e) { ok = false; }
  if (!ok) cfgNote(L("没有可应用的修改。", "Nothing to apply."));
  sync(); }
 function cfgPreviewToggle() {
  if (!cfg) return; cfgPreviewSet(!cfgPreview);
  cfgNote(cfgPreview ? L("正在临时预览：改动只作用于当前画面，未保存；点「应用」才会保存。", "Previewing temporarily: changes affect the live look only and stay unsaved until you apply.") : L("已退出临时预览。", "Preview off."));
  sync(); }
 /* 取消：丢弃草稿——不调 applySettingsEdit，只撤表单并关弹框，焦点回发起按钮（IF-v2 §J「取消清理并恢复原焦点」）。 */
 function cfgCancel() {
  if (!cfg) return; var el = cfg, back = cfgFocus; cfg = null; cfgFocus = null;
  if (slotOn) { slotOn = false; try { session.closeSettings(); } catch (e) { } }
  cfgThemeId = null; cfgPreview = false;
  try { if (el.parentNode) el.parentNode.removeChild(el); else if (el.remove) el.remove(); } catch (e) { }
  if (back && back.focus) back.focus();
 }
 function cfgClose() {
 if (!cfg) return; var el = cfg, back = cfgFocus; cfg = null; cfgFocus = null;
 if (slotOn) dropSlot();
 cfgThemeId = null; cfgPreview = false;
 try { if (el.parentNode) el.parentNode.removeChild(el); else if (el.remove) el.remove(); } catch (e) { }
 if (back && back.focus) back.focus();
 }
 function cfgClick(event) {
 var t = event && event.target; if (!cfg || !t) return;
 if (t.closest && t.closest("[data-theme-config-close]")) { cfgClose(); return; }
 if (t === cfg) { cfgClose(); return; }   /* 点在遮罩上 */
 if (t.closest && t.closest("[data-theme-config-restore]")) { cfgRestore(); return; }
 if (t.closest && t.closest("[data-theme-config-cancel]")) { cfgCancel(); return; }
 if (t.closest && t.closest("[data-theme-config-apply]")) { cfgApply(); return; }
 if (t.closest && t.closest("[data-theme-config-preview]")) { cfgPreviewToggle(); return; }
 if (t.closest && t.closest("[data-theme-config-rebase]")) { if (draft) draft.rebase(); sync(); }
 }
 /* 弹框在 zuSettingsCoord 的子弹窗名单里：开着时设置窗的 Escape 与焦点圈让位，Escape 关弹框要在这里接住，Tab 留在弹框里。 */
 function cfgFocusables() { return Array.prototype.filter.call(cfg.querySelectorAll("button,input,select,textarea,a[href]"), function (n) { return !n.disabled && !n.hidden; }); }
 function cfgKey(event) {
 if (!cfg || !event) return;
 if (event.key === "Escape") { if (event.preventDefault) event.preventDefault(); if (event.stopPropagation) event.stopPropagation(); cfgClose(); return; }
 if (event.key !== "Tab") return;
 var all = cfgFocusables();
 if (!all.length) { if (event.preventDefault) event.preventDefault(); return; }
 var first = all[0], last = all[all.length - 1], active = (cfg.ownerDocument && cfg.ownerDocument.activeElement) || null, inside = !!(active && cfg.contains && cfg.contains(active));
 if ((event.shiftKey && (active === first || !inside)) || (!event.shiftKey && (active === last || !inside))) { if (event.preventDefault) event.preventDefault(); (event.shiftKey ? last : first).focus(); }
 }
 /* 焦点圈兜底：浏览器自己的 Tab 顺序和上面的清单不完全一致（带 tabindex 的节点、被样式藏起来的控件），焦点万一离开弹框就拉回来；
  * 表单被包重画、焦点控件被换掉时同理（relatedTarget 为空）。弹框关闭时 cfg 已先清空，这里不拦焦点回到按钮上。 */
 function cfgFocusOut(event) {
 if (!cfg || !event) return; var to = event.relatedTarget; if (to && cfg.contains(to)) return;
 var all = cfgFocusables(); ((event.shiftKey ? all[all.length - 1] : all[0]) || cfg).focus();
 }
 /* ===== W2 A08：全局档／联动、卡片运行摘要、预设与组合（预览→确认→CAS 应用） ===== */
 function policyLabel(m) { return m === "quality" ? L("画质", "Quality") : m === "eco" ? L("节能", "Eco") : m === "focus" ? L("专注", "Focus") : m === "static" ? L("静态", "Static") : L("自动", "Auto"); }
 function reasonLabel(r) { return r === "hidden" ? L("窗口被遮挡", "Hidden") : r === "focus" ? L("专注", "Focus") : r === "reducedMotion" ? L("减少动态", "Reduced motion") : r === "busy" ? L("繁忙", "Busy") : r === "pressure" ? L("资源压力", "Pressure") : r === "battery" ? L("电池", "Battery") : L("手动", "User"); }
 function themeLabel(id) { var e = id === "builtin.native" ? null : zuThemeCatalogEntryOf(id); return e ? L(e.name.zh, e.name.en) : id; }
 function namesOf(ids) { return ids.map(themeLabel).join("、"); }
 function incompatFor(id) { var list = listing && listing.diagnostics && Array.isArray(listing.diagnostics.incompatible) ? listing.diagnostics.incompatible : null; if (!list) return null; for (var i = 0; i < list.length; i++) { var it = list[i]; if (it && it.themeId === id) { var ks = Array.isArray(it.keys) ? it.keys.slice(0, 4) : []; return L("设置与该版本不兼容", "Settings incompatible with this version") + (ks.length ? L("：", ": ") + ks.join("、") : ""); } } return null; }
 /* 当前场景摘要（W4）：读包诊断行的 scene／sceneReason（A02 的 resmon「主题」页签按实例采样，行在
  * zuRcThemeView().s.rows[instance].last——新包是扁平字段，旧单入口在 d.theme 里）。页签没开＝没有样本＝不显示，
  * 不为此新增任何请求。字符串 ≤64 字符（IF §3.1），照常转义由 textContent 承担。 */
 function sceneInfoOf(id) {
  if (typeof zuRcThemeView !== "function") return null;
  var v = null; try { v = zuRcThemeView(); } catch (e) { return null; }
  var rows = v && v.s && v.s.rows; if (!rows || typeof rows !== "object") return null;
  for (var k in rows) {
   var row = rows[k]; if (!row || row.themeId !== id || !row.last) continue;
   var d = row.last, th = d && typeof d.theme === "object" && d.theme !== null && !Array.isArray(d.theme) ? d.theme : null;
   var sc = th && typeof th.scene === "string" ? th.scene : d && typeof d.scene === "string" ? d.scene : null;
   var rs = th && typeof th.sceneReason === "string" ? th.sceneReason : d && typeof d.sceneReason === "string" ? d.sceneReason : null;
   if (sc !== null) return { scene: sc.slice(0, 64), reason: rs ? rs.slice(0, 64) : null };
  }
  return null; }
 function sceneLabel(s) {
  var zh = { hockey: "冰球", fishing: "冰钓", kite: "风筝", skating: "滑冰", curling: "冰壶", penguins: "企鹅", delivery: "圣诞快递", racing: "竞速", camp: "露营", natural: "自然", clear: "无雪", first: "初雪", light: "小雪", heavy: "大雪", storm: "风雪", aurora: "极光", holiday: "圣诞" };
  var en = { hockey: "Hockey", fishing: "Ice fishing", kite: "Kite", skating: "Skating", curling: "Curling", penguins: "Penguins", delivery: "Holiday delivery", racing: "Racing", camp: "Camp", natural: "Natural", clear: "Clear", first: "First snow", light: "Light snow", heavy: "Heavy snow", storm: "Storm", aurora: "Aurora", holiday: "Holiday" };
  return Object.prototype.hasOwnProperty.call(zh, s) ? L(zh[s], en[s] || s) : s; }
 /* 运行摘要（IF-v1.1 §C：instances[].state／caps＋status().policy；policy 缺省显示「—」）＋ 当前场景摘要（W4）＋ incompatible 诊断。 */
 function runText(id) {
  if (id === "builtin.native") return "";
  var doc0 = verified(); if (!doc0) return "";
  var act = activeOf(doc0, id), inst = installed(id);
  if (!act && !inst) return "";
  var parts = [], r = null, i;
  if (sessCache && Array.isArray(sessCache.instances)) for (i = 0; i < sessCache.instances.length; i++) if (sessCache.instances[i] && sessCache.instances[i].themeId === id) r = sessCache.instances[i];
  if (r) {
   parts.push(r.state === "suspended" ? L("已暂停", "Paused") : r.state === "degraded" ? L("降级运行", "Degraded") : r.state === "loading" ? L("载入中…", "Loading…") : L("运行中", "Running"));
   if (sessCache.policy && typeof sessCache.policy === "object") {
    var lv = Number(sessCache.policy.level) || 0, rs = typeof sessCache.policy.reason === "string" ? sessCache.policy.reason : null, pm = typeof sessCache.policy.mode === "string" ? sessCache.policy.mode : null;
    if (lv >= 1 || (rs && rs !== "user")) { if (r.caps && r.caps.policy === false) parts.push(L("不支持档位·保持原样", "Tier not supported · unchanged")); else parts.push(L("已降级", "Reduced") + "（" + reasonLabel(rs) + "）"); }
    else parts.push(L("档位 ", "Tier ") + (pm ? policyLabel(pm) : "—"));
   } else parts.push(L("档位 —", "Tier —"));
   /* 「联动生效」三条件门（r13／P3-1）：本实例 caps.link＋面板联动偏好开（与 [data-theme-link] 同读 zuThemePolicyPref，缺席按开）＋
    * sessCache.instances 里另有 mode==="live" 且 caps.link 的对端实例；只看能力不看偏好／对端时文案失真。 */
   if (r.caps && r.caps.link) {
    var pref13 = typeof zuThemePolicyPref === "function" ? zuThemePolicyPref() : null, peer13 = false, o13;
    if (sessCache && Array.isArray(sessCache.instances)) for (i = 0; i < sessCache.instances.length; i++) { o13 = sessCache.instances[i]; if (o13 && o13 !== r && o13.mode === "live" && o13.caps && o13.caps.link) { peer13 = true; break; } }
    if ((!pref13 || pref13.link !== false) && peer13) parts.push(L("联动生效", "Linked"));
   }
  } else if (act) parts.push(L("已启用 · 场景待启动", "Enabled · scene starting"));
  else parts.push(L("未运行", "Not running"));
  if (act) { var si = sceneInfoOf(id); if (si) parts.push(L("场景 ", "Scene ") + sceneLabel(si.scene) + (si.reason ? L("（", " (") + si.reason + L("）", ")") : "")); }
  var inc = incompatFor(id);
  if (inc) parts.push("⚠ " + inc);
  return parts.join(L(" · ", " · "));
 }
 function icoFor(id) { if (id === "builtin.native") return ""; if (busyTheme(id)) return "⋯"; var doc0 = verified(); if (activeOf(doc0, id)) return "●"; if (updatable(id)) return "↑"; return installed(id) ? "○" : ""; }
 /* 栅格列数按容器实测宽度切类名（面板在侧栏里，视口媒体查询照不到容器）：≥760 三列、≥480 两列、更窄单列；量不到（测试桩／隐藏）按三列。 */
 function syncCols() {
  var grid = q("[data-theme-cards]"); if (!grid) return;
  var w = 0; try { w = Number(grid.clientWidth) || Number(root.clientWidth) || 0; } catch (e) { w = 0; }
  var cols = w <= 0 ? 3 : w >= 760 ? 3 : w >= 480 ? 2 : 1;
  if (cols === lastCols) return; lastCols = cols;
  try { grid.setAttribute("class", "zu-theme-cards zu-cols-" + cols); } catch (e) { }
 }
 /* 面板开着时视口变宽变窄也要重量（2026-12-31 真机：视口 1200↔520 拖动，列数停在打开那一刻、卡片被压到 111px／拉宽到 801px）：
  * 触发源＝窗口 matchMedia 断点（r10：CV-04 棘轮——浮层 resize 监听全仓已满 6 处只许减少，不得再新增）。r11 起为 4 条带迟滞
  * 的查询：面板是固定宽度模态（宽 1104px、窄视口内缩），栅格宽随视口非线性（真机量到 视口→容器：520→365、840→503、900→561、
  * 1100→753、1140→791、1200→801，批次间 ±11px 漂移），容器 760／480 阈值对应视口 ≈1107／≈787；旧版两条断点（876／1156）
  * 与这两个落点错位——回程由宽拖窄在 1107→876 整段无触发、停在 3 列被压到 170–176px，正向在 787 以下停在 1 列。故每个阈值
  * 一对查询：低的是回程落点（拖窄跌破该视口宽时容器已过阈值，770→容器≈473<480、1080→≈734<760），高的是去程落点（拖宽
  * 涨破时容器已达阈值，830→≈499≥480、1140→≈791≥760）；映射漂 ±15px 时四个方向仍各自成立。断点只是触发器，列数仍按容器
  * 实测宽度定（syncCols），任一断点变化都重量，迟滞死区内保持旧列数、最多晚一拍且不会定错列。栅格因别的原因变宽变窄（如
  * 宿主字体缩放）由既有 open/sync 里的 syncCols() 兜底（规格 §0 不变量 7：Core 分片不读宿主几何、不挂观察器）。触发风暴沿用
  * setTimeout 一次合并节流，setTimeout 不可用（测试桩、旧环境）时退化为每次触发直接重量；关面板／rebind 换根时成对移除监听、
  * 清定时器（M28 资源回基线），部分断点挂不上＝整组不挂不留半挂；matchMedia 不可用（测试桩、旧环境）时只靠 open/sync 兜底。 */
 var COLS_MQ = ["(min-width: 830px)", "(min-width: 770px)", "(min-width: 1140px)", "(min-width: 1080px)"];
 function colsSchedule() {
  if (colsTimer) return;
  if (typeof setTimeout === "function") { try { colsTimer = setTimeout(function () { colsTimer = 0; if (opened) syncCols(); }, 120); return; } catch (e) { } }
  syncCols();
 }
 function colsArm() {
  var grid = q("[data-theme-cards]"); if (!grid) return;
  if (onColsMq) return;
  if (typeof window === "undefined" || !window || typeof window.matchMedia !== "function") return;
  var armed = [], i, mql;
  for (i = 0; i < COLS_MQ.length; i++) {
   mql = null;
   try { mql = window.matchMedia(COLS_MQ[i]); } catch (e) { mql = null; }
   if (!mql || typeof mql.addEventListener !== "function") break;
   try { mql.addEventListener("change", colsSchedule); armed.push({ mql: mql, fn: colsSchedule }); } catch (e) { break; }
  }
  if (armed.length === COLS_MQ.length) { onColsMq = armed; return; }
  while (armed.length) { var u = armed.pop(); try { u.mql.removeEventListener("change", u.fn); } catch (e) { } }   /* 部分挂上＝整组回滚（成对增减，不留半挂） */
 }
 function colsDisarm() {
  if (colsTimer) { try { clearTimeout(colsTimer); } catch (e) { } }
  colsTimer = 0;
  if (onColsMq && typeof window !== "undefined" && window) {
   for (var i = 0; i < onColsMq.length; i++) { try { onColsMq[i].mql.removeEventListener("change", onColsMq[i].fn); } catch (e) { } }
  }
  onColsMq = null;
 }
 /* 组合列表（DOM 造节点：与「自定义配置」弹框同一 cfgDoc 来源；没有 document 时退化为纯文字清单）。 */
 function comboDocNode(tag) { var d = cfgDoc(); if (!d || typeof d.createElement !== "function") return null; var n = d.createElement(tag); return n && typeof n.appendChild === "function" ? n : null; }
 function renderCombos() {
  var box = q("[data-theme-combo-list]"); if (!box) return;
  var items = comboItems();
  var sig = items.map(function (c) { return c.name + "\u0001" + c.activeThemeIds.join(","); }).join("\u0002");
  if (sig === comboSig) return; comboSig = sig;
  while (box.children && box.children.length) box.removeChild(box.children[box.children.length - 1]);
  for (var i = 0; i < items.length; i++) {
   var row = comboDocNode("div"); if (!row) { box.textContent = items.map(function (c) { return c.name; }).join("、"); return; }
   row.setAttribute("class", "zu-theme-combo-item"); row.setAttribute("data-theme-combo-item", String(i)); row.setAttribute("role", "listitem");
   var nm = comboDocNode("span"); nm.setAttribute("class", "zu-theme-combo-name"); nm.textContent = items[i].name; row.appendChild(nm);
   var use = comboDocNode("button"); use.setAttribute("type", "button"); use.setAttribute("data-theme-combo-apply", String(i)); use.setAttribute("aria-label", L("应用组合 ", "Apply combo ") + items[i].name); use.textContent = L("应用", "Apply"); row.appendChild(use);
   var exp = comboDocNode("button"); exp.setAttribute("type", "button"); exp.setAttribute("data-theme-combo-export", String(i)); exp.setAttribute("aria-label", L("导出组合 ", "Export combo ") + items[i].name); exp.textContent = L("导出", "Export"); row.appendChild(exp);
   var del = comboDocNode("button"); del.setAttribute("type", "button"); del.setAttribute("data-theme-combo-del", String(i)); del.setAttribute("aria-label", L("删除组合 ", "Remove combo ") + items[i].name); del.textContent = L("删除", "Remove"); row.appendChild(del);
   box.appendChild(row);
  }
 }
 function comboNote(text) { var n = q("[data-theme-combo-note]"); if (n) n.textContent = text; }
 function comboItems() { return zuThemeCombosLoad(); }
 function comboByIds(ids, policy, link, settings) { return { ids: (Array.isArray(ids) ? ids : []).slice(), policy: zuThemePolicyPrefOk(policy) ? policy : null, link: link === true || link === false ? link : null, settings: settings && typeof settings === "object" ? JSON.parse(JSON.stringify(settings)) : null }; }
 function presetStart(pid, origin) { var all = ZU_THEME_PRESETS.concat(ZU_THEME_PRESETS_EXT), i; for (i = 0; i < all.length; i++) if (all[i].id === pid) { var p = all[i]; showComboPreview(comboByIds(p.ids, p.policy, p.link, p.settings || null), origin); return; } }
 function comboStart(i, origin) { var items = comboItems(); if (!(i >= 0) || i >= items.length) return; var c = items[i]; showComboPreview(comboByIds(c.activeThemeIds, c.policy || null, typeof c.link === "boolean" ? c.link : null, c.settings || null), origin); }
 /* 预览不写草稿：差异只算在内存里；确认才走 applyCandidate（需启用的包先串行走启用链，全部落锁后 CAS 收口），取消／关面板无残留、焦点回发起按钮。 */
 function showComboPreview(p, origin) { pendingCombo = p; comboFocus = origin || null; sync(); var btn = q("[data-theme-combo-confirm]"); if (btn && btn.focus) btn.focus(); }
 function clearComboPreview(refocus) { pendingCombo = null; var back = comboFocus; comboFocus = null; sync(); if (refocus && back && back.focus) back.focus(); }
 function settingsKeysDiff(a, b) { var ka = a && typeof a === "object" ? Object.keys(a) : [], kb = b && typeof b === "object" ? Object.keys(b) : [], seen = {}, i; for (i = 0; i < ka.length; i++) seen[ka[i]] = 1; for (i = 0; i < kb.length; i++) seen[kb[i]] = 1; return Object.keys(seen).filter(function (k) { return JSON.stringify(a ? a[k] : undefined) !== JSON.stringify(b ? b[k] : undefined); }); }
 function zuThemeValStr(v) { var t; try { t = v === undefined ? "\u2014" : JSON.stringify(v); } catch (e) { t = String(v); } if (typeof t !== "string") t = String(v); return t.length > 24 ? t.slice(0, 23) + "\u2026" : t; }
 function comboDiffText(p) {
  var doc0 = verified(); var cur = doc0 ? activeList(doc0) : [];
  var lines = [], enable = [], disable = [], missing = [], i;
  for (i = 0; i < p.ids.length; i++) { var id = p.ids[i]; if (cur.indexOf(id) < 0) { if (installed(id)) enable.push(id); else missing.push(id); } }
  for (i = 0; i < cur.length; i++) if (p.ids.indexOf(cur[i]) < 0) disable.push(cur[i]);
  if (enable.length) lines.push(L("将启用：", "Will enable: ") + namesOf(enable));
  if (missing.length) lines.push(L("待安装（本次不下载）：", "Pending install (not downloaded now): ") + namesOf(missing));
  if (disable.length) lines.push(L("将停用：", "Will disable: ") + namesOf(disable));
  var idsInstalled = p.ids.filter(function (x) { return installed(x); });
  for (i = 0; i < disable.length && !lines.some(function (l) { return l.indexOf("⚠") === 0; }); i++) {
   for (var j = 0; j < idsInstalled.length; j++) if (zuThemeSlotClash(idsInstalled[j], disable[i])) { lines.push("⚠ " + L("功能冲突（同槽位）：", "Slot conflict: ") + themeLabel(disable[i]) + L(" 将由 ", " will be replaced by ") + themeLabel(idsInstalled[j]) + L(" 替换", "")); break; }
  }
  if (p.settings && doc0) { var ks = Object.keys(p.settings);
   for (i = 0; i < ks.length; i++) {
    if (idsInstalled.indexOf(ks[i]) < 0) continue;
    /* 预设／组合的 settings 是「与权威文档合并的增量」，未列出的键保持现值不动：逐键对比合并后的值与现值，只列真正会变的键。
     * 此前拿权威全量对增量求并集，增量没有的键全被列成「键：现值 → —」，像要被清空（2026-12-31 真机缺陷 2）。 */
    var curPack = doc0.settings && doc0.settings[ks[i]] && typeof doc0.settings[ks[i]] === "object" && !Array.isArray(doc0.settings[ks[i]]) ? doc0.settings[ks[i]] : {};
    var ch = settingsKeysDiff(curPack, Object.assign({}, curPack, p.settings[ks[i]]));
    if (!ch.length) continue;
    var parts = [], ci;
    for (ci = 0; ci < ch.length; ci++) { var k2 = ch[ci], ov = curPack[k2]; parts.push(k2 + L("：", ": ") + zuThemeValStr(ov) + L(" → ", " → ") + zuThemeValStr(p.settings[ks[i]][k2])); }
    lines.push(themeLabel(ks[i]) + L(" 设置将改：", " settings will change: ") + parts.join(L("；", "; ")));
   } }
  var pref = typeof zuThemePolicyPref === "function" ? zuThemePolicyPref() : null;
  if (p.policy && (!pref || pref.mode !== p.policy)) lines.push(L("全局档将切换为「", "Global tier will change to ") + policyLabel(p.policy) + L("」", ""));
  if ((p.link === true || p.link === false) && (!pref || pref.link !== p.link)) lines.push(p.link ? L("将开启冬日联动。", "Winter link will be enabled.") : L("将关闭联动。", "Link will be disabled."));
  if (!lines.length) lines.push(L("与当前配置一致。", "Same as the current configuration."));
  return lines.join("\n");
 }
 /* 确认应用：只应用已安装主题（缺包绝不触发下载）；需启用的包先逐个走启用链（applyCandidate 内，落锁后候选 ⊆ locks），
  * 设置＝与权威文档逐包合并的增量，随收口 CAS 提交；
  * schema 在（listing 带 settingsSchemas）时合并结果逐包过严格校验，未过的包跳过设置并明示（不拦主题切换）；
  * policy／link 只在整体成功回执后写偏好。 */
 function applyPending() {
  var p = pendingCombo; if (!p) return;
  var s = sd();
  if (!s || !s.open || s.pending || s.conflict) { comboNote(L("配置未就绪或有未合并的冲突，暂不能应用。", "Configuration is not ready or has a conflict; cannot apply yet.")); sync(); return; }
  var doc0 = verified(); var ids = p.ids.filter(function (id) { return installed(id); });
  var missing = p.ids.filter(function (id) { return !installed(id); });
  var schemas = zuThemeSchemasOf(listing), se = null, k, skipped = [];
  if (p.settings) { se = {};
   for (k in p.settings) if (Object.prototype.hasOwnProperty.call(p.settings, k) && ids.indexOf(k) >= 0) {
    var cur = doc0 && doc0.settings && doc0.settings[k] && typeof doc0.settings[k] === "object" && !Array.isArray(doc0.settings[k]) ? doc0.settings[k] : {};
    var merged = Object.assign({}, cur, p.settings[k]);
    if (schemas && (!schemas[k] || !zuThemeSettingsSchemaOk(schemas[k], merged))) { skipped.push(k); continue; }
    se[k] = merged; } }
  pendingCombo = null;
  /* 结果备注只在整体收口时给：成功＝「组合已应用。」（含缺包／跳过说明），失败＝失败口径——此前 apply 发出去就把
   * 「组合已应用。」写上，启用链失败时与状态行「保存失败」／卡片错误区自相矛盾（2026-12-31 真机缺陷 1 的文案面）。
   * 整体成功时同时清掉状态行旧备注（2026-12-31 真机缺陷 2）：恢复原生留下的「已恢复原生…」只被赋值不清，
   * 后续预设／组合应用成功也换不掉，状态行一直停在旧口径——清空让 sync 回到「配置已同步。」；
   * 失败／冲突维持既有口径（comboFail 收口已清，CAS 失败走状态行 s.error 的「保存失败」），不在这里改写。 */
  var onDone = function (result) {
   if (result && result.ok) { note = null; zuThemePolicyApply(p.policy, p.link); var notes = []; if (missing.length) notes.push(L("缺包未下载：", "missing packs not downloaded: ") + namesOf(missing)); if (skipped.length) notes.push(L("以下包的设置未通过 schema 校验，已跳过：", "settings skipped after failing schema validation: ") + namesOf(skipped)); comboNote(notes.length ? L("已应用；", "Applied; ") + notes.join(L("；", "; ")) : L("组合已应用。", "Combo applied.")); }
   else comboNote(L("组合应用失败，请重试。", "Applying the combo failed; try again."));
   sync(); };
  var ok;
  if (!ids.length) { nativeRemember = doc0 ? activeList(doc0).slice() : nativeRemember; ok = applyNative(onDone); }
  else ok = applyCandidate(ids, onDone, se);
  if (!ok) { pendingCombo = p; comboNote(L("无法开始应用（可能有操作进行中）。", "Could not start applying (an operation may be running).")); sync(); return; }
  var back = comboFocus; comboFocus = null; sync(); if (back && back.focus) back.focus();
 }
 function comboSaveCurrent() {
  var doc0 = verified(); if (!doc0) { comboNote(L("配置不可用，不能保存。", "Configuration unavailable; cannot save.")); return; }
  var nameEl = q("[data-theme-combo-name]"); var name = nameEl && typeof nameEl.value === "string" ? nameEl.value.trim() : "";
  if (!name) { comboNote(L("请先填写组合名称。", "Enter a combo name first.")); if (nameEl && nameEl.focus) nameEl.focus(); return; }
  var ids = activeList(doc0), settings = {}, i;
  for (i = 0; i < ids.length; i++) if (doc0.settings && Object.prototype.hasOwnProperty.call(doc0.settings, ids[i])) settings[ids[i]] = JSON.parse(JSON.stringify(doc0.settings[ids[i]]));
  var pref = typeof zuThemePolicyPref === "function" ? zuThemePolicyPref() : { mode: null, link: null };
  var combo = { name: name, activeThemeIds: ids.slice(), policy: pref.mode || null, link: typeof pref.link === "boolean" ? pref.link : null, settings: Object.keys(settings).length ? settings : null };
  var why = zuThemeComboValid(combo, false);
  if (why) { comboNote(L("无法保存：", "Cannot save: ") + why); return; }
  /* W4：schema 在（listing 已带 settingsSchemas）时同一校验兜底——值来自权威文档，正常必过；不过＝文档与 schema 漂移，拒绝保存并明示。 */
  var schemas = zuThemeSchemasOf(listing), pk;
  if (schemas && combo.settings) { for (pk in combo.settings) if (Object.prototype.hasOwnProperty.call(combo.settings, pk) && (!schemas[pk] || !zuThemeSettingsSchemaOk(schemas[pk], combo.settings[pk]))) { comboNote(L("无法保存：", "Cannot save: ") + themeLabel(pk) + L(" 的设置未通过 schema 校验。", " settings failed schema validation.")); return; } }
  var items = comboItems(), j;
  for (j = 0; j < items.length; j++) if (items[j].name === name) { comboNote(L("已有同名组合，未覆盖；请换个名称。", "A combo with this name already exists; pick another name.")); return; }
  if (items.length >= ZU_THEME_COMBO_MAX) { comboNote(L("组合已满（20 条），请先删除不需要的。", "Combo list is full (20); remove one first.")); return; }
  items.push(combo);
  if (zuThemeCombosStore(items)) { if (nameEl) nameEl.value = ""; comboSig = null; comboNote(L("已保存组合。", "Combo saved.")); sync(); }
  else comboNote(L("保存失败（本地存储不可用）。", "Save failed (local storage unavailable)."));
 }
 function comboDelete(i) { var items = comboItems(); if (!(i >= 0) || i >= items.length) return; items.splice(i, 1); if (zuThemeCombosStore(items)) { comboSig = null; comboNote(L("已删除组合。", "Combo removed.")); sync(); } }
 /* 导入／导出弹框（与「自定义配置」同款 .zu-theme-cfg 遮罩卡片：Escape 关、Tab 圈住、焦点回发起按钮）。 */
 function dlgOpen(mode, payload, origin) {
  if (dlg) return; var d = cfgDoc(); if (!d || !d.body || typeof d.createElement !== "function") return;
  var el = d.createElement("div");
  el.setAttribute("class", "zu-theme-cfg"); el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true"); el.setAttribute("aria-label", mode === "import" ? L("导入组合", "Import combo") : L("导出组合", "Export combo"));
  el.innerHTML = zuThemeComboDlgHtml(L, mode);
  el.addEventListener("click", dlgClick); el.addEventListener("keydown", dlgKey); el.addEventListener("focusout", dlgFocusOut);
  d.body.appendChild(el); dlg = el; dlgMode = mode; dlgFocus = origin || null;
  var ta = el.querySelector("[data-theme-dlg-text]");
  if (ta) { if (mode === "export" && payload !== undefined && payload !== null) ta.value = String(payload); try { ta.focus(); } catch (e) { } if (typeof ta.select === "function") ta.select(); }
 }
 function dlgClose() { if (!dlg) return; var el = dlg, back = dlgFocus; dlg = null; dlgMode = null;
  try { if (el.parentNode) el.parentNode.removeChild(el); else if (el.remove) el.remove(); } catch (e) { }
  if (back && back.focus) back.focus(); }
 function dlgFocusables() { return Array.prototype.filter.call(dlg.querySelectorAll("button,input,select,textarea,a[href]"), function (n) { return !n.disabled && !n.hidden; }); }
 function dlgClick(event) { var t = event && event.target; if (!dlg || !t) return;
  if (t.closest && t.closest("[data-theme-dlg-close]")) { dlgClose(); return; }
  if (t === dlg) { dlgClose(); return; }
  if (t.closest && t.closest("[data-theme-dlg-import]")) dlgImport(); }
 function dlgKey(event) {
  if (!dlg || !event) return;
  if (event.key === "Escape") { if (event.preventDefault) event.preventDefault(); if (event.stopPropagation) event.stopPropagation(); dlgClose(); return; }
  if (event.key !== "Tab") return;
  var all = dlgFocusables();
  if (!all.length) { if (event.preventDefault) event.preventDefault(); return; }
  var first = all[0], last = all[all.length - 1], active = (dlg.ownerDocument && dlg.ownerDocument.activeElement) || null, inside = !!(active && dlg.contains && dlg.contains(active));
  if ((event.shiftKey && (active === first || !inside)) || (!event.shiftKey && (active === last || !inside))) { if (event.preventDefault) event.preventDefault(); (event.shiftKey ? last : first).focus(); }
 }
 function dlgFocusOut(event) { if (!dlg || !event) return; var to = event.relatedTarget; if (to && dlg.contains(to)) return; var all = dlgFocusables(); ((event.shiftKey ? all[all.length - 1] : all[0]) || dlg).focus(); }
 function comboErrLabel(code) {
  if (code === "invalid_json") return L("不是有效的 JSON。", "Not valid JSON.");
  if (code === "too_large") return L("内容超过 64 KiB，已整份拒绝。", "Content exceeds 64 KiB; the whole import was rejected.");
  if (code === "too_deep") return L("嵌套超过 4 层，已整份拒绝。", "Nesting deeper than 4 levels; the whole import was rejected.");
  if (code === "bad_key" || /^key:/.test(code || "")) return L("包含白名单之外的键（含锁数据／原型键），已整份拒绝。", "Contains keys outside the whitelist (lock data or prototype keys); the whole import was rejected.");
  if (code === "schema" || /^schema:/.test(code || "")) return L("包含设置，但拿不到对应包的 schema 或值未通过校验，已整份拒绝；原配置未变。", "Contains settings whose pack schema is unavailable or fails validation; the whole import was rejected. Your configuration is unchanged.");
  if (code === "policy") return L("全局档不是五档之一。", "The tier is not one of the five modes.");
  if (code === "link") return L("联动开关不是布尔值。", "The link switch is not a boolean.");
  if (code === "name") return L("名称缺失、过长或含控制字符。", "Name missing, too long, or contains control characters.");
  if (code === "ids" || /^id:/.test(code || "")) return L("主题列表为空、超限或含目录外主题。", "Theme list empty, over the limit, or contains unknown themes.");
  if (code === "clash") return L("组合内存在同槽位冲突的主题。", "The combo contains themes that share a slot.");
  if (code === "settings") return L("设置结构不合法。", "Settings shape is invalid.");
  if (code === "empty") return L("内容为空。", "Content is empty.");
  return L("导入被拒绝，原配置未变。", "Import rejected; your configuration is unchanged."); }
 function dlgImport() {
  if (!dlg) return; var ta = dlg.querySelector("[data-theme-dlg-text]"), st = dlg.querySelector("[data-theme-dlg-status]");
  var text = ta && typeof ta.value === "string" ? ta.value : "";
  var res = zuThemeComboFromText(text, zuThemeSchemasOf(listing));
  if (res.error) { if (st) st.textContent = comboErrLabel(res.error); return; }
  var items = comboItems(), i;
  for (i = 0; i < items.length; i++) if (items[i].name === res.combo.name) { if (st) st.textContent = L("已有同名组合，未覆盖；请换个名称再导入。", "A combo with this name already exists; rename and import again."); return; }
  if (items.length >= ZU_THEME_COMBO_MAX) { if (st) st.textContent = L("组合已满（20 条）。", "Combo list is full (20)."); return; }
  items.push(res.combo);
  if (!zuThemeCombosStore(items)) { if (st) st.textContent = L("保存失败（本地存储不可用）。", "Save failed (local storage unavailable)."); return; }
  comboSig = null; comboNote(L("已导入组合。", "Combo imported.")); dlgClose(); sync(); }
function sync() { if (!opened) return;   /* #24：关面板前发出的请求迟到回执会把共用分区重绘成「配置不可用」并禁用全部控件（2026-12-17 隔离宿主） */ var s = sd();
 /* 删除当前主题的两段式确认：快照确认已切回默认后，「确认删除」置为可执行。
     * 放在 sync 里：草稿经订阅在中心之后吸收快照，其 onChange 触发的这轮 sync 才看到新权威。 */
 var doc = verified(); if (armed && armed.stage === "switching" && doc && !activeOf(doc, armed.id) && !armed.req) { armed.req = true; armedList(armed); } var autoEl = q("[data-theme-auto-update]"); if (autoEl && typeof zuThemeAutoUpdateEnabled === "function") autoEl.checked = zuThemeAutoUpdateEnabled(); var master = q("[data-theme-master]"); if (master) { var busy = anyBusy(); master.checked = !!(s && s.open && activeList(doc).length > 0); master.disabled = blocked() || busy || (!master.checked && hostBlocked()); master.setAttribute("aria-busy", busy ? "true" : "false"); }
 sessCache = null; try { sessCache = session && typeof session.status === "function" ? session.status() : null; } catch (e) { sessCache = null; }
 var pref = typeof zuThemePolicyPref === "function" ? zuThemePolicyPref() : null; var pol = q("[data-theme-policy]"); if (pol && pref) { try { pol.value = pref.mode; } catch (e) { } } var linkEl = q("[data-theme-link]"); if (linkEl && pref) { try { linkEl.checked = pref.link === true; } catch (e) { } }
 var nat = q('[data-theme-action="native"]'); if (nat) nat.disabled = blocked() || anyBusy() || !doc || activeList(doc).length === 0;
 ids().forEach(syncCard); syncCard("builtin.native"); syncCols(); renderCombos();
 var pv = q("[data-theme-combo-preview]"); if (pv) { pv.hidden = !pendingCombo; if (pendingCombo) { var df = q("[data-theme-combo-diff]"); if (df) df.textContent = comboDiffText(pendingCombo); var cf = q("[data-theme-combo-confirm]"); if (cf) cf.disabled = blocked() || anyBusy(); } } var rebase = q('[data-theme-action="rebase"]'); if (rebase) rebase.hidden = !(s && s.open && s.conflict); var status = q("[data-theme-status]"), statusText = ""; if (status || cfg) { var loadError = !usable() && loadErr(); statusText = !usable() ? (fatal(loadError) ? "" : L("主题配置不可用或仍在加载。", "Theme configuration is unavailable or loading.")) : s.pending ? L("正在保存…", "Saving…") : s.conflict ? L("其他窗口已更改配置。合并时同一项以你的修改为准，确认后再应用；取消可读取最新配置。", "Another window changed settings. Your edits win on overlapping fields. Review before applying, or cancel to reload.") : s.error ? L("保存失败，请重试。", "Save failed; try again.") : s.dirty ? L("有未保存的更改。", "Unsaved changes.") : note ? note[1] : L("配置已同步。", "Configuration is synchronized.");
 if (status) status.textContent = statusText; }
 var want = !!(opened && session && doc && cfgThemeId && activeOf(doc, cfgThemeId)); if (cfg && !want) cfgClose(); if (cfg) { var cs = cfg.querySelector("[data-theme-config-status]"), cr = cfg.querySelector("[data-theme-config-rebase]"); if (cs) cs.textContent = statusText; if (cr) cr.hidden = !(s && s.open && s.conflict); } } function menuItems(list) { return Array.prototype.filter.call(list.querySelectorAll("[data-theme-menu-item]"), function (it) { return !it.hidden; }); } function closeMenus() { var was = false; root.querySelectorAll("[data-theme-menu-list]").forEach(function (list) { if (!list.hidden) was = true; list.hidden = true; }); root.querySelectorAll("[data-theme-menu]").forEach(function (button) { button.setAttribute("aria-expanded", "false"); }); return was; } function applyNative(done) { var doc = verified();
 var victims = []; progress.forEach(function (op) { if (rank(op.stage) === 1 && op.cancellable !== false) victims.push(op.operationId); }); victims.forEach(function (operationId) { request("theme-cancel", { operationId: operationId }, function () { }); });
 activeList(doc).forEach(function (aid) { if (inflight[aid] === true) request("theme-cancel", { themeId: aid }, function () { }); });
 armed = null; applyCandidate([], done); }
 /* 总开关（02-S4「总开关恢复语义和原选择」）：关＝恢复原生（先记住原选择），开＝一键恢复记住的选择（走 theme-prepare(apply)，
  * 已装主题重新启用；theme-apply 的候选只能保持当前值或切到原生，见下注）——没有记住的选择时回落旧逻辑（第一个已装主题）。 */
 function masterChange(checked) {
  if (!checked) { var d0 = verified(); nativeRemember = d0 ? activeList(d0).slice() : nativeRemember; applyNative(); note = ["", nativeRemember && nativeRemember.length ? L("已恢复原生；再开「启用主题」将恢复原选择。", "Native look restored; re-enable themes to restore your selection.") : L("已恢复原生。", "Native look restored.")]; sync(); return; }
  if (hostBlocked() || !listing) { sync(); return; }   /* 目录没回来前不知道哪个主题已装：不凭静态目录的第一项去下载并切换 */
  var restore = nativeRemember && nativeRemember.length ? nativeRemember.filter(function (id) { return installed(id); }) : [];
  if (nativeRemember && nativeRemember.length && restore.length === nativeRemember.length) { note = ["", L("正在恢复原选择…", "Restoring your previous selection…")]; applyCandidate(restore, function (result) { note = ["", result && result.ok ? L("已恢复原选择。", "Previous selection restored.") : L("恢复原选择失败，请重试。", "Restoring your previous selection failed; try again.")]; sync(); }); sync(); return; }   /* 恢复走组合启用链串行启用：此前并行 prepare 会被域「同窗口单在途」busy 拒，第二个起必失败（2026-12-31 真机） */
  var target = null, list = ids(), i; for (i = 0; i < list.length; i++) if (installed(list[i])) { target = list[i]; break; } if (!target && list.length) target = list[0]; if (!target) return;   /* 已下载未启用同样走 theme-prepare(apply)：theme-apply 的候选只能保持当前值或切到原生（§6.3），
 * 对已下载主题发它必回 invalid_config「操作失败」——关了总开关再开就回不到主题（2026-12-17 隔离宿主 #27） */ prepare(target, "apply"); } function menuItem(id, action) {
 if (action === "check") { check(id); return; } if (action === "update") { prepare(id, "update"); return; } if (action === "redownload") { prepare(id, "redownload"); return; } if (action !== "remove" || !armRemove(id)) return; if (armed.stage === "switching") return;// 切回默认未确认成功前不删除
 armed = null; inflight[id] = "remove"; sync(); request("theme-remove", { protocol: 1, themeId: id, expectedRevision: verified().revision }, function (result) { delete inflight[id]; if (bad(id, result)) errors.get(id).intent = "remove"; sync(); relist(); }); }   /* 卸载在途：卡片显示「正在卸载…」、按钮禁用，不重复发；失败记下意图——「重试」回到删除确认，不当成应用 */
 /* 卸载的两段式确认：第一次点＝进入「确认删除」（在用主题先切回默认；不走 applyNative：保留两段式确认状态），目录回来后进入确认态，再点才真删。
  * 回 false＝这次点击只进入了确认态（或说不清配置、卸载／回滚在途），不往下走。卸载失败后的「重试」也从这里回到确认 */
 function armRemove(id) { if (inflight[id] === "remove" || inflight[id] === "rollback") return false; var doc = verified(); if (!doc) return false; if (!armed || armed.id !== id) { armed = { id: id, stage: "switching", was: activeOf(doc, id) }; if (armed.was && disableOne(id) === false) armed = null; sync(); return false; } sync(); return true; }
 var rollbackDone = function (id) { return function (result) { delete inflight[id]; if (bad(id, result)) errors.get(id).intent = "rollback"; sync(); }; };
 function errorRetry(id) { var doc = verified(), failure = failureOf(id), loadError = loadErr(), view = failure ? errorView(failure.error) : faultOf(id, doc) || damagedView(id); if (!view && fatal(loadError)) view = errorView(loadError); if (!view || view.action === "none") return; if (view.action === "update") { if (navigate) navigate("update"); return; }
 if (view.action === "rollback" || view.action === "native") { if (view.action === "native" || !doc) { if (doc) disableOne(id); return; } if (inflight[id]) return; inflight[id] = "rollback"; sync(); request("theme-rollback", { protocol: 1, expectedRevision: doc.revision, themeId: id }, rollbackDone(id)); return; } if (view.action === "reload") { try { session.retry(id); } catch (e) { } sync(); return; } if (view.action === "reset") { request("theme-reset-config", { confirmed: true }, function (result) { if (result && result.ok) errors.delete(id); sync(); relist(); }); return; } if (view.action === "refresh") { if (draft) { draft.close(); draft.begin(); } errors.delete(id); relist(); sync(); return; } var intent = view.intent || (failure && failure.intent) || "apply"; if (!doc) { errors.delete(id); client.start(); sync(); return; } if (intent === "remove") { errors.delete(id); if (installed(id)) armRemove(id); else sync(); return; }
 if (intent === "rollback") { if (inflight[id]) return; errors.delete(id); inflight[id] = "rollback"; sync(); request("theme-rollback", { protocol: 1, expectedRevision: doc.revision, themeId: id }, rollbackDone(id)); return; } if (intent === "check") check(id); else prepare(id, intent); } function click(event) {   /* 错误类别自带的意图（校验失败＝重新下载）优先，其次失败那次的意图 */ var target = event.target && event.target.closest ? event.target.closest("[data-theme-apply],[data-theme-config],[data-theme-cancel],[data-theme-menu],[data-theme-menu-item],[data-theme-error-retry],[data-theme-action],[data-theme-preset],[data-theme-combo-apply],[data-theme-combo-del],[data-theme-combo-export],[data-theme-combo-confirm],[data-theme-combo-cancel]") : null; if (!target || !root.contains(target) || target.disabled) return; closeMenus();
 if (target.hasAttribute("data-theme-preset")) { presetStart(ga(target, "preset"), target); return; }
 if (ga(target, "combo-apply") !== null) { comboStart(Number(ga(target, "combo-apply")), target); return; }
 if (ga(target, "combo-del") !== null) { comboDelete(Number(ga(target, "combo-del"))); return; }
 if (ga(target, "combo-export") !== null) { var cx = comboItems()[Number(ga(target, "combo-export"))]; if (cx) { var ex = { name: cx.name, activeThemeIds: cx.activeThemeIds }; if (cx.policy) ex.policy = cx.policy; if (typeof cx.link === "boolean") ex.link = cx.link; dlgOpen("export", JSON.stringify(ex, null, 2), target); } return; }
 if (target.hasAttribute("data-theme-combo-confirm")) { applyPending(); return; }
 if (target.hasAttribute("data-theme-combo-cancel")) { clearComboPreview(true); return; }
 var cancelId = ga(target, "cancel"); if (cancelId) { var co = runningOp(cancelId); if (co && co.cancellable !== false && co.operationId && !cancels.has(co.operationId)) { cancels.add(co.operationId); sync(); request("theme-cancel", { operationId: co.operationId }, function (r) { if (!r || !r.ok) { cancels.delete(co.operationId); sync(); } }); } return; }   /* 点了立即反馈（「正在取消…」、按钮收起），终态前不重复发；主进程拒收（只回 unknown_operation：操作不存在、已结束、是别的窗口的、或已进提交段）或回执超时就撤掉标记——操作还在跑，终态前还能再点 */ var applyId = ga(target, "apply"); if (applyId) { if (applyId === "builtin.native") { applyNative(); return; } var doc = verified(); if (activeOf(doc, applyId)) { disableOne(applyId); return; } if (hostBlocked()) return; prepare(applyId, "apply"); return; } var configId = ga(target, "config"); if (configId) { cfgFocus = target; cfgOpen(configId); return; } var menuId = ga(target, "menu"); if (menuId) { var list = q(f('menu-list', menuId)); if (list) { var expand = list.hidden, first = menuItems(list)[0]; closeMenus(); list.hidden = !expand; target.setAttribute("aria-expanded", expand ? "true" : "false"); if (expand && first) first.focus(); } return; } var item = ga(target, "menu-item"); if (item) { var cardOf = target.closest("[data-theme-card]"), menuBtnOf = cardOf && cardOf.querySelector("[data-theme-menu]"); if (menuBtnOf && menuBtnOf.focus) menuBtnOf.focus();   /* 先聚焦再执行：动作一开始 ⋯ 就被禁用，禁用的按钮聚焦无效 */ menuItem(ga(cardOf, "card"), item); return; } if (target.hasAttribute("data-theme-error-retry")) { var card = target.closest("[data-theme-card]"); errorRetry(card ? ga(card, "card") : (ids()[0] || "builtin.native")); return; } var act = ga(target, "action");
 if (act === "native") { var d0 = verified(); nativeRemember = d0 ? activeList(d0).slice() : nativeRemember; applyNative(); note = ["", nativeRemember && nativeRemember.length ? L("已恢复原生；再开「启用主题」将恢复原选择。", "Native look restored; re-enable themes to restore your selection.") : L("已恢复原生。", "Native look restored.")]; sync(); return; }   /* 恢复原生＝activeThemeIds→[]：全部停用但保留每包设置与锁（候选只改 ids，settings 原样随行）；原选择记住，总开关一键恢复；不动偏好（IF §C：偏好不写 runtime） */
 if (act === "combo-save") { comboSaveCurrent(); return; }
 if (act === "combo-import") { dlgOpen("import", null, target); return; }
 if (act === "rebase") { if (draft) draft.rebase(); sync(); } } function change(event) { var target = event.target; if (!target || target.disabled || !root.contains(target)) return; if (target.hasAttribute && target.hasAttribute("data-theme-auto-update")) { if (typeof zuThemeSetAutoUpdate === "function") zuThemeSetAutoUpdate(target.checked === true); note = ["", target.checked ? L("已开启主题自动更新。", "Theme auto-update enabled.") : L("已关闭自动更新（仍可手动检查更新）。", "Auto-update disabled (manual checks still available).")]; sync(); return; } if (target.hasAttribute && target.hasAttribute("data-theme-master")) masterChange(target.checked === true);
 if (target.hasAttribute && target.hasAttribute("data-theme-policy")) { zuThemePolicyApply(typeof target.value === "string" ? target.value : null, null); note = ["", L("全局档已更新。", "Global tier updated.")]; sync(); return; }   /* 五档只写 Core 偏好层（state＋persist），不写主题文档 runtime（IF §C）；policyChanged 由 A02 的会话提供才调 */
 if (target.hasAttribute && target.hasAttribute("data-theme-link")) { zuThemePolicyApply(null, target.checked === true); note = ["", target.checked ? L("已开启冬日联动。", "Winter link enabled.") : L("已关闭联动（各包恢复原配色）。", "Link disabled (themes restore their own colors).")]; sync(); return; } } function keydown(event) { var target = event.target, card = target && target.closest ? target.closest("[data-theme-card]") : null, btn = card && card.querySelector("[data-theme-menu]"); if (event.key === "Escape") {
   /* 菜单在 zuSettingsCoord 的子弹窗名单里（.zu-theme-menu）：开着时设置窗的 Escape 与焦点圈让位，由这里全权处理——
    * Escape 只关菜单并截住（不截会冒泡到设置面板，把整个面板一起关掉）；Tab 把焦点交回 ⋯ 按钮再放行，焦点圈不留豁口（2026-12-17 隔离宿主 #21）。
    * 焦点原在菜单里（菜单项或 ⋯ 按钮）时，Escape 后落到 ⋯ 按钮上——菜单项随菜单隐藏后焦点会掉到 body，
    * 下一下 Tab 从页面头上重新开始（P5 键盘复审 2026-12-17）；焦点在别处只关菜单、不抢。 */
   if (closeMenus() && event.stopPropagation) { if (btn && target.closest("[data-theme-menu],[data-theme-menu-list]")) btn.focus(); if (event.preventDefault) event.preventDefault(); event.stopPropagation(); } return; }
   if (event.key === "Tab") { if (btn && btn.getAttribute("aria-expanded") === "true") { closeMenus(); btn.focus(); if (event.preventDefault && !ga(target, "menu-item")) event.preventDefault(); } return; }
   if (!target || !target.getAttribute || !ga(target, "menu-item")) return; var list = target.closest("[data-theme-menu-list]"); if (!list || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return; var items = menuItems(list), index = items.indexOf(target); if (index < 0) return; event.preventDefault(); var next = items[(index + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]; if (next && next.focus) next.focus(); } function bind() { root.addEventListener("click", click); root.addEventListener("change", change); root.addEventListener("keydown", keydown); } function unbind() { root.removeEventListener("click", click); root.removeEventListener("change", change); root.removeEventListener("keydown", keydown); } function open() { if (opened) return false; opened = true; bind(); colsArm(); if (session && session.watch) session.watch(sync); draft = zuThemeCreateDraft({ client: client, onChange: function () { sync(); } }); unsubs.push(client.subscribe(function () { sync(); })); if (typeof client.onRefresh === "function") unsubs.push(client.onRefresh(function () { if (opened) relist(); }));   /* 别的窗口删了主题：重列（同 revision 的再广播） */ unsubs.push(client.onEvent(function (evt) { if (evt.type !== "progress") return; progress.set(evt.operationId, evt); opSeq.set(evt.operationId, ++evtSeq); if (evt.stage === "failed" && evt.themeId) { errors.set(evt.themeId, { error: evt.error || "unavailable", intent: evt.intent }); zuThemeAdopt(adopted, evt.operationId); }   /* 经实时事件到达的失败同样登记：否则重试后的重列会把同一条记录再采纳一次 */   /* 记下失败的意图：更新失败后「重试」仍重试更新，不是重放当前版本（2026-12-17 隔离宿主 #17） */ if (evt.stage === "done" || evt.stage === "cancelled") { cancels.delete(evt.operationId); if (evt.themeId) { errors.delete(evt.themeId); if (inflight[evt.themeId] === true || inflight[evt.themeId] === "check") delete inflight[evt.themeId]; }   /* 同主题操作的终态只清本窗口的申请与检查；卸载、回滚在途的标记留到它自己的回执（否则回滚请求在途的几毫秒里「正在回滚」提前消失、回滚按钮提前回来） */
   /* 域判「目录不比已装新」的更新以 done 收尾并带 detail.same（比如检查过一次之后源站撤回了发布）：记住的检查结果已过期，摘掉「可更新」并说明，
    * 不让它点了没反应（勘误 #35①） */
   /* 「校验并修复」的结果要照实说：修了几个、还是没发现损坏 */
   if (evt.stage === "done" && evt.intent === "redownload" && evt.themeId) note = [evt.themeId, evt.detail && evt.detail.repaired ? L("已修复 " + evt.detail.repaired + " 项资源。", "Repaired " + evt.detail.repaired + " item(s).") : L("未发现损坏。", "No damage found.")];
   else if (evt.stage === "done" && evt.detail && evt.detail.same && evt.themeId) { if (checks[evt.themeId]) checks[evt.themeId].latest = null; note = [evt.themeId, L("已是最新版本。", "You are up to date.")]; }
   relist(); } sync(); })); if (!draft.begin()) { try { waiting = client.subscribe(function () { if (opened && draft && !draft.state().open && snap() && draft.begin() && waiting) { var stop = waiting; waiting = null; stop(); } sync(); }); unsubs.push(waiting); } catch (e) { } if (!(snap() && draft.begin())) { setTimeout(function () { if (opened && draft && !draft.state().open) { try { draft.begin(); } catch (e) { } sync(); } }, 3000); } } relist(); sync(); return true; } function close() { if (!opened) return; cfgClose(); dlgClose(); pendingCombo = null; comboFocus = null; comboSig = null; nativeRemember = null; sessCache = null; lastCols = 0; opened = false; if (session && session.watch) session.watch(null); if (slotOn && session) dropSlot(); unsubs.forEach(function (u) { try { u(); } catch (e) { } }); unsubs = []; if (waiting) { try { waiting(); } catch (e) { } waiting = null; } if (comboChain) { comboUnwatch(comboChain); comboChain = null; } if (draft) draft.close(); draft = null; progress = new Map(); errors = new Map(); inflight = {}; cancels = new Set(); armed = null; note = null; if (poll !== null) clearTimeout(poll); poll = null; listFloor = listGen; listFails = 0; opSeq = new Map(); comboDone = new Map(); unbind(); colsDisarm(); } function rebind(nextRoot) { if (!opened || !nextRoot || typeof nextRoot.addEventListener !== "function") return false; unbind(); root = nextRoot; bind(); colsArm(); sync(); return true; } return { open: open, close: close, rebind: rebind, sync: sync, refresh: sync }; }
