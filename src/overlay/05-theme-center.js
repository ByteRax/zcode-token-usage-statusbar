/* Theme Center uses the existing settings shell and the authoritative client. */
function zuThemeCenterHtml(L, scope) {
  var idBase = "zu-theme-" + String(scope == null ? "standalone" : scope).replace(/[^a-zA-Z0-9_-]/g, "_");
  var fields = [
    ["density", "range", "下雪强度", "Snow density", "40|950|115"],
    ["flakeSize", "range", "雪花大小", "Flake size", "0.55|1.65|0.05"],
    ["wind", "range", "风向", "Wind", "-1|1|0.05"],
    ["maxPileDepth", "range", "积雪厚度", "Maximum snow depth", "10|48|1"],
    ["accumulation", "checkbox", "积雪", "Accumulation"], ["windowSnow", "checkbox", "窗口积雪", "Window snow"],
    ["dockSnow", "checkbox", "Dock 积雪", "Dock snow"], ["cornerSnow", "checkbox", "角落积雪", "Corner snow"],
    ["blizzard", "checkbox", "暴雪爆发", "Blizzard burst"],
    ["snowballs", "checkbox", "雪球", "Snowballs"], ["snowmen", "checkbox", "雪人", "Snowmen"],
    ["autoClear", "checkbox", "自动清扫", "Automatic clearing"],
    ["sweepIntervalMin", "select", "清扫间隔（分钟）", "Sweep interval (minutes)", "1|3|5|10"],
    ["plowStyle", "select", "铲车样式", "Plow style", "classic|christmas|gingerbread|ice"],
    ["plowSpeed", "range", "铲车速度", "Plow speed", "0.5|2.2|0.1"],
    ["trees", "checkbox", "圣诞树", "Trees"], ["treePlacement", "select", "树的位置", "Tree placement", "edges|floor|both"],
    ["sleigh", "checkbox", "雪橇", "Sleigh"], ["santa", "checkbox", "圣诞老人", "Santa"],
    ["sleighIntervalMin", "select", "雪橇间隔（分钟）", "Sleigh interval (minutes)", "1|5|10|30"],
    ["sleighRelease", "checkbox", "定时附带圣诞老人", "Release Santa with the sleigh"], ["bell", "checkbox", "铃铛", "Bell"],
    ["gifts", "checkbox", "礼物", "Gifts"], ["meteors", "checkbox", "流星", "Meteors"],
    ["buddyPuppy", "range", "小狗数量", "Puppy count", "0|3|1"], ["buddyPenguin", "range", "企鹅数量", "Penguin count", "0|3|1"],
    ["buddyReindeer", "range", "麋鹿数量", "Reindeer count", "0|3|1"], ["buddyGingerbread", "range", "姜饼人数量", "Gingerbread count", "0|3|1"],
    ["buddyPolarBear", "range", "北极熊数量", "Polar bear count", "0|3|1"], ["buddyElf", "range", "小精灵数量", "Elf count", "0|3|1"]
  ];
  var options = { low: ["低", "Low"], medium: ["中", "Medium"], high: ["高", "High"], classic: ["经典", "Classic"],
    christmas: ["圣诞", "Christmas"], gingerbread: ["姜饼", "Gingerbread"], ice: ["冰晶", "Ice"], warm: ["暖光", "Warm"],
    candy: ["糖果", "Candy"], edges: ["边缘", "Edges"], floor: ["底部", "Floor"], both: ["两者", "Both"] };
  function thumbnail(snow) {
    return '<span class="zu-theme-thumbnail" aria-hidden="true"><span></span>' +
      (snow ? '<canvas width="480" height="192" data-theme-snow-thumbnail></canvas>' : '') + '</span>';
  }
  function row(field) {
    var key = field[0], type = field[1], title = L(field[2], field[3]);
    if (key === "plowStyle") return '<fieldset class="zu-theme-plows"><legend>' + title + '</legend>' + field[4].split("|").map(function (style) {
      return '<label><input type="radio" name="' + idBase + '-plow" data-theme-field="plowStyle" value="' + style + '">' +
        '<canvas aria-hidden="true" width="80" height="64" data-theme-plow="' + style + '"></canvas>' + L(options[style][0], options[style][1]) + '</label>';
    }).join("") + '</fieldset>';
    var input = '<input data-theme-field="' + key + '" type="checkbox">';
    if (type === "select") input = '<select data-theme-field="' + key + '">' + field[4].split("|").map(function (value) {
      var name = options[value]; return '<option value="' + value + '">' + (name ? L(name[0], name[1]) : value) + '</option>';
    }).join("") + '</select>';
    if (type === "range") {
      var range = field[4].split("|");
      /* Tier hints used to render as a column between the slider and its value; the user asked
       * for it to go so the slider can run to the right edge. The current tier is still spoken
       * via aria-valuetext and shown in the value output. */
      input = '<input data-theme-field="' + key + '" type="range" min="' + range[0] + '" max="' + range[1] + '" step="' + range[2] + '"><output data-theme-value="' + key + '"></output>';
    }
    input = input.replace(/^(<input|<select)/, '$1 aria-describedby="' + idBase + '-reason-' + key + '"');
    return '<label class="zu-settings-row zu-row-' + type + '"><span>' + title + '</span>' + input + '<span class="pnote" id="' + idBase + '-reason-' + key + '" data-theme-reason="' + key + '"></span></label>';
  }
  /* Controls are laid out on a fixed three-column grid inside semantic sections, so every
   * row has the same column edges and row rhythm instead of wrapping by leftover width.
   * The plow-style fieldset spans the full row (four illustrated choices side by side). */
  var sections = [
    { title: ["天气", "Weather"], keys: ["density", "flakeSize", "wind", "maxPileDepth"] },
    { title: ["积雪", "Snow"], keys: ["accumulation", "windowSnow", "dockSnow", "cornerSnow", "blizzard", "snowballs", "snowmen"] },
    { title: ["清扫", "Clearing"], keys: ["autoClear", "sweepIntervalMin", "plowStyle", "plowSpeed"] },
    { title: ["圣诞", "Christmas"], keys: ["trees", "treePlacement", "gifts", "meteors"] },
    { title: ["雪橇", "Sleigh"], keys: ["sleigh", "santa", "sleighIntervalMin", "sleighRelease", "bell"] },
    { title: ["伙伴数量", "Companion counts"], keys: ["buddyPuppy", "buddyPenguin", "buddyReindeer", "buddyGingerbread", "buddyPolarBear", "buddyElf"] }
  ];
  function groupRows(list) {
    var byKey = {}; list.forEach(function (field) { byKey[field[0]] = field; });
    return sections.map(function (section) {
      var body = section.keys.map(function (key) { return byKey[key]; }).filter(Boolean).map(row).join("");
      return '<p class="cap zu-theme-section">' + L(section.title[0], section.title[1]) + '</p><div class="zu-theme-grid' +
        (section.keys[0] === "buddyPuppy" ? ' zu-grid-buddies' : section.keys[0] === "density" ? ' zu-grid-weather' : '') + '">' + body + '</div>';
    }).join("");
  }
  return '<div class="zu-theme-header"><div><div class="cap">' + L("主题", "Theme") + '</div><div class="pnote">' + L("工作空间外观与交互场景", "Workspace appearance and interactive scenes") + '</div></div>' +
    '<label class="zu-theme-master"><input type="checkbox" data-theme-master> ' + L("启用主题", "Enable theme") + '</label></div>' +
    '<div class="zu-settings-card zu-theme-editor">' +
    '<div role="tablist" aria-label="' + L("主题设置", "Theme settings") + '">' +
    '<button type="button" role="tab" id="' + idBase + '-tab-library" aria-controls="' + idBase + '-pane-library" data-theme-tab="library">' + L("主题库", "Library") + '</button></div>' +
    '<div role="tabpanel" id="' + idBase + '-pane-library" aria-labelledby="' + idBase + '-tab-library" data-theme-pane="library"><p data-theme-card="builtin.native">' + thumbnail(false) + L("原生外观", "Native") + ' <span data-theme-current="builtin.native"></span> <button type="button" data-theme-action="native">' + L("应用原生", "Apply native") + '</button></p>' +
    /* "自定义设置" sits directly to the right of the SnowTale "应用主题" button (user request);
     * it is still a real tab so keyboard/ARIA behaviour and pane switching stay intact. */
    '<p data-theme-card="builtin.snowtale">' + thumbnail(true) + 'SnowTale · ' + L("冬日物语", "Winter story") + ' <span data-theme-current="builtin.snowtale"></span> <span data-theme-card-actions><button type="button" data-theme-action="snow">' + L("应用主题", "Apply theme") + '</button>' +
    '<button type="button" role="tab" id="' + idBase + '-tab-custom" aria-controls="' + idBase + '-pane-custom" data-theme-tab="custom">' + L("自定义设置", "Customize") + '</button></span></p>' +
    '<p class="pnote" data-theme-availability></p></div>' +
    '<div role="tabpanel" id="' + idBase + '-pane-custom" aria-labelledby="' + idBase + '-tab-custom" data-theme-pane="custom" hidden><p><button type="button" role="tab" data-theme-tab="library">' + L("← 返回主题库", "← Back to library") + '</button></p><p class="cap">' + L("场景预览", "Scene preview") + '</p><div class="zu-theme-preview" data-theme-preview aria-label="' + L("场景静态预览", "Static scene preview") + '" role="img"></div><p class="pnote" data-theme-preview-status>' + L("静态预览；修改仅保存在草稿中。", "Static preview; changes remain in the draft.") + '</p>' +
    '<div role="group" aria-label="' + L("场景预设", "Scene presets") + '"><button type="button" data-theme-preset="winter">' + L("冬日", "Winter") + '</button> <button type="button" data-theme-preset="christmas">' + L("圣诞", "Christmas") + '</button></div>' +
    '<div role="group" aria-label="' + L("预览操作", "Preview actions") + '">' +
    '<button type="button" data-theme-action="ball">' + L("生成雪球", "Create snowball") + '</button>' +
    '<button type="button" data-theme-action="snowman">' + L("堆个雪人", "Build a snowman") + '</button>' +
    '<button type="button" data-theme-action="blizzard">' + L("暴雪爆发", "Blizzard burst") + '</button>' +
    '<button type="button" data-theme-action="plow">' + L("立即铲雪", "Clear snow now") + '</button>' +
    '<button type="button" data-theme-action="tree-add">' + L("加树", "Add tree") + '</button>' +
    '<button type="button" data-theme-action="tree-clear">' + L("清除树", "Clear trees") + '</button>' +
    '<button type="button" data-theme-action="sleigh">' + L("放飞雪橇", "Release sleigh") + '</button>' +
    '<button type="button" data-theme-action="scene-reset">' + L("重置场景", "Reset scene") + '</button></div>' +
    groupRows(fields) +
    /* Merged: the former "Advanced" pane now lives inside the single "自定义设置" tab.
     * Same section rhythm as the controls above: one section title, a two-column grid for the
     * two selects, then three information cards side by side. */
    '<p class="cap zu-theme-section">' + L("高级", "Advanced") + '</p><div class="zu-theme-grid zu-grid-advanced">' +
    '<label class="zu-settings-row zu-row-select"><span>' + L("作用范围", "Scope") + '</span><select data-theme-field="scope">' +
    '<option value="composer">' + L("输入框周围", "Composer") + '</option><option value="workspace">' + L("工作区", "Workspace") + '</option><option value="window">' + L("本窗口安全区域", "Safe window areas") + '</option></select></label>' +
    '<label class="zu-settings-row zu-row-select"><span>' + L("性能模式", "Performance") + '</span><select data-theme-field="quality">' +
    '<option value="adaptive">' + L("自适应", "Adaptive") + '</option><option value="balanced">' + L("平衡", "Balanced") + '</option><option value="eco">' + L("节能", "Eco") + '</option></select></label></div>' +
    '<div class="zu-theme-cards">' +
    '<section class="zu-theme-card"><h4>' + L("兼容性诊断", "Compatibility diagnostics") + '</h4><p data-theme-diagnostics></p><p data-theme-budget></p></section>' +
    '<section class="zu-theme-card"><h4>' + L("今日场景统计", "Scene statistics") + '</h4><p data-theme-stats role="status"></p><button type="button" data-theme-action="stats-clear">' + L("清空统计", "Clear statistics") + '</button></section>' +
    '<section class="zu-theme-card"><h4>' + L("恢复原生外观", "Restore native appearance") + '</h4><p class="pnote">' + L("停用 SnowTale，回到 ZCode 原生样式。", "Turn SnowTale off and return to the native ZCode look.") + '</p><button type="button" data-theme-action="native">' + L("恢复原生外观", "Restore native appearance") + '</button></section>' +
    '</div>' +
    '<button type="button" data-theme-action="stats-confirm" hidden>' + L("确认清空今日和累计统计", "Confirm clearing today and all-time counts") + '</button></div>' +
    '<div class="zu-theme-actions"><p class="pnote" data-theme-status role="status" aria-live="polite"></p>' +
    '<button type="button" data-theme-action="rebase" hidden>' + L("将我的修改合入最新草稿", "Merge my edits into the latest draft") + '</button> ' +
    '<button type="button" data-theme-action="reset">' + L("恢复默认草稿", "Reset draft") + '</button> ' +
    '<button type="button" data-theme-action="cancel">' + L("取消", "Cancel") + '</button> ' +
    '<button type="button" data-theme-action="apply">' + L("应用设置", "Apply settings") + '</button></div></div>';
}

function zuThemeCreateCenter(opts) {
  var root = opts.root, client = opts.client, contract = opts.contract, L = opts.L, draft = null, waiting = null, opened = false;
  var statsTicket = 0, showingStats = false;
  function loadStats(clear) {
    var note = root.querySelector("[data-theme-stats]"), ticket = ++statsTicket;
    if (!note) return;
    note.textContent = L("正在读取统计…", "Loading statistics…");
    function show(result) {
      if (!opened || ticket !== statsTicket) return;
      if (!result || !result.ok || !result.today || !result.total) {
        note.textContent = result && result.error === "unsaved" ? L("统计未保存", "Statistics not saved") : L("统计不可用", "Statistics unavailable"); return;
      }
      function summary(values) { return L("落雪 ", "Landed flakes ") + values.landedFlakes + L("，雪人 ", ", snowmen ") + values.snowmenBuilt + L("，清扫 ", ", cleanups ") + values.cleansCompleted; }
      note.textContent = L("今日：", "Today: ") + summary(result.today) + L("。累计：", ". All time: ") + summary(result.total);
    }
    try { if (opts.statistics) opts.statistics.query(clear, show); else show(null); } catch (error) { show(null); }
  }
  var tabs = ["library", "custom"], numeric = ["density", "flakeSize", "wind", "maxPileDepth", "plowSpeed", "sweepIntervalMin", "sleighIntervalMin",
    "buddyPuppy", "buddyPenguin", "buddyReindeer", "buddyGingerbread", "buddyPolarBear", "buddyElf"];
  var presets = { winter: { accumulation: true, windowSnow: true, dockSnow: true, cornerSnow: true, blizzard: false, snowballs: true, snowmen: true, trees: false, sleigh: false, gifts: false },
    christmas: { accumulation: true, windowSnow: true, dockSnow: true, cornerSnow: true, blizzard: false, snowballs: true, snowmen: true, trees: true, sleigh: true, gifts: true } };
  function ready() { try { return typeof opts.isSnowReady === "function" && opts.isSnowReady() === true; } catch (e) { return false; } }
  function safeSnapshot() { try { return client.snapshot(); } catch (e) { return null; } }
  function diagnostics() {
    var note = root.querySelector("[data-theme-diagnostics]"), budget = root.querySelector("[data-theme-budget]"), info;
    if (!note || !budget) return;
    try { info = opts.diagnostics && opts.diagnostics(); } catch (error) { info = null; }
    var unknown = L("未知", "Unknown");
    function name(id) { return id === "builtin.native" ? L("原生", "Native") : id === "builtin.snowtale" ? "SnowTale" : unknown; }
    var owners = { none: L("空闲", "Idle"), theme: "SnowTale", preview: L("预览", "Preview"), pc4: "PC4", other: L("其他应用层", "Other layer") };
    var external = { none: L("未检测到", "Not detected"), detected: L("检测到配色", "Palette detected"), possible_conflict: L("前景冲突，已让出", "Foreground conflict; yielded") };
    var reasons = { covered: L("界面遮挡，场景暂停", "Paused while covered"), blur: L("窗口失焦", "Window unfocused"),
      hidden: L("窗口隐藏", "Window hidden"), lease_busy: L("前景已占用", "Foreground occupied"), no_surface: L("没有安全区域", "No safe area"),
      budget_long_frame: L("慢帧降级", "Reduced after slow frames"), mount_failed: L("场景加载失败", "Scene failed to load"),
      unsupported_capability: L("宿主能力不足", "Unsupported capability"), unverified_view: L("视图尚未确认", "View not verified"),
      /* 2.1 R16/R3-04：reason 全集对齐 runtime 实际产生者（此前新增原因落 unknown、既有原因无文案） */
      engine_hot_swap: L("引擎已热更新，重建场景", "Engine hot-swapped; rebuilding"),
      context_lost_timeout: L("GPU 上下文丢失，已回退兼容模式", "GPU context lost; fell back"), resume_refused: L("后端拒绝恢复，已重挂", "Backend refused resume; remounted"),
      update_refused: L("后端拒绝热迁移，已重挂", "Backend refused hot-update; remounted"), interaction_suspend_failed: L("交互挂起失败，已重挂", "Interaction suspend failed; remounted"),
      host_changed: L("宿主视图已切换", "Host view changed"), host_unavailable: L("宿主视图暂不可用", "Host view unavailable"),
      invalid_config: L("配置无效，已回退默认", "Invalid config; defaults restored"), lease_release_failed: L("前景释放失败，已重挂", "Foreground release failed; remounted"),
      revision_conflict: L("配置版本冲突，已重载", "Config revision conflict; reloaded"), superseded: L("被新配置取代", "Superseded by newer config"),
      revoked: L("场景被重置", "Scene reset") };
    note.textContent = !info || !info.requested ? L("运行状态暂不可用", "Runtime status unavailable") :
      L("已选择：", "Selected: ") + name(info.requested) + L(" · 当前：", " · Active: ") + (info.effective ? name(info.effective) : L("未运行", "Inactive")) +
      L(" · 前景：", " · Foreground: ") + (Object.hasOwn(owners, info.owner) ? owners[info.owner] : unknown) + L(" · 减少动效：", " · Reduced motion: ") +
      (info.reduceMotion === true ? L("开（SnowTale 忽略）", "On (SnowTale ignores it)") : info.reduceMotion === false ? L("关", "Off") : unknown) +
      L(" · 外部主题：", " · External theme: ") + (Object.hasOwn(external, info.external) ? external[info.external] : unknown) +
      (Object.hasOwn(reasons, info.reason) ? " · " + reasons[info.reason] : "");
    function count(value) { return Number.isSafeInteger(value) && value >= 0; }
    if (info && count(info.revision) && count(info.buildGen)) note.textContent += L(" · 配置版本：", " · Revision: ") + info.revision + L(" · 加载代次：", " · Generation: ") + info.buildGen;
    if (info && info.capabilities) {
      function support(value) { return value === true ? L("支持", "Supported") : value === false ? L("不可用", "Unavailable") : unknown; }
      note.textContent += L(" · 音频：", " · Audio: ") + support(info.capabilities.sound);
    }
    var last = info && (info.liveBudget || info.lastBudget);
    budget.textContent = last && [last.regions, last.particles, last.pixels].every(count) ? (info.liveBudget ? L("当前场景：", "Current scene: ") : L("上次绘制：", "Last render: ")) + last.regions + L(" 个区域，", " regions, ") + last.particles +
      L(" 个粒子，", " particles, ") + last.pixels + L(" 个画布像素", " backing pixels") : L("暂无场景绘制记录", "No scene rendered yet");
    if (last && count(last.frames) && count(last.objects)) budget.textContent += L(" · 绘制帧数：", " · Frames drawn: ") + last.frames + L(" · 场景对象：", " · Objects: ") + last.objects;
    if (info && info.liveBudget && count(last.armedHandles)) budget.textContent += L(" · 交互控件：", " · Active controls: ") + last.armedHandles;
    if (last && Array.isArray(last.failedModules) && last.failedModules.length) {
      budget.textContent += L(" · 绘制失败的模块数：", " · Failed render modules: ") + last.failedModules.length;
    }
  }
  function sync() {
    var s = draft && draft.state(), usable = !!(s && s.open), values = usable ? s.draft.packSettings["builtin.snowtale"] : null;
    if (usable && s.tab === "custom") {
      diagnostics();
      if (!showingStats) { showingStats = true; loadStats(false); }
    } else if (showingStats) {
      showingStats = false; statsTicket++;
      var confirmation = root.querySelector('[data-theme-action="stats-confirm"]'); if (confirmation) confirmation.hidden = true;
    }
    root.querySelectorAll("[data-theme-tab]").forEach(function (button) {
      var selected = usable && button.getAttribute("data-theme-tab") === s.tab;
      button.setAttribute("aria-selected", selected ? "true" : "false"); button.tabIndex = selected ? 0 : -1; button.disabled = !usable;
    });
    root.querySelectorAll("[data-theme-pane]").forEach(function (pane) { pane.hidden = !usable || pane.getAttribute("data-theme-pane") !== s.tab; });
    root.querySelectorAll("[data-theme-preset]").forEach(function (button) {
      var preset = presets[button.getAttribute("data-theme-preset")];
      button.disabled = !usable || s.pending || !preset;
      button.setAttribute("aria-pressed", usable && preset && Object.keys(preset).every(function (key) { return values[key] === preset[key]; }) ? "true" : "false");
    });
    root.querySelectorAll("[data-theme-field]").forEach(function (input) {
      var key = input.getAttribute("data-theme-field"), value = usable ? (key === "quality" ? s.draft.runtime.quality : values[key]) : null;
      if (usable) {
        if (input.type === "radio") input.checked = value === input.value;
        else if (input.type === "checkbox") input.checked = value === true;
        else input.value = String(key === "density" ? densitySliderValue(value) : value);
        if (input.type === "range") {
          var valueText = key === "density" ? (value === "low" ? L("微雪", "Dusting") : value === "medium" ? L("中雪", "Moderate") :
              value === "high" ? L("暴雪", "Blizzard") : value < 140 ? L("微雪", "Dusting") : value < 280 ? L("小雪", "Light") :
              value < 460 ? L("中雪", "Moderate") : value < 700 ? L("大雪", "Heavy") : L("暴雪", "Blizzard")) :
            key === "wind" ? (Math.abs(value) < 0.08 ? L("无风", "Calm") : (value < 0 ? L("左风", "Left") : L("右风", "Right")) + (Math.abs(value) > 0.55 ? L("强", " strong") : "")) :
            key === "flakeSize" ? (value < 0.75 ? L("细雪", "Fine") : value < 0.95 ? L("轻盈", "Light") :
              value < 1.18 ? L("适中", "Medium") : value < 1.42 ? L("蓬松", "Fluffy") : L("鹅毛", "Feather")) :
            key === "maxPileDepth" ? value + L(" 像素", " pixels") : key === "twinkle" ? Math.round(value * 100) + "%" :
            key === "plowSpeed" ? value + "×" : String(value);
          input.setAttribute("aria-valuetext", valueText);
        }
        var output = root.querySelector('[data-theme-value="' + key + '"]'); if (output) output.textContent = input.type === "range" ? valueText : String(value);
      }
      var reason = root.querySelector('[data-theme-reason="' + key + '"]');
      var dependency = !usable ? "" : key === "snowmen" && !values.snowballs ? L("请先开启雪球。", "Enable snowballs first.") :
        (key === "maxPileDepth" || key === "windowSnow" || key === "dockSnow" || key === "cornerSnow") && !values.accumulation ? L("请先开启积雪。", "Enable accumulation first.") :
        key === "gifts" && !values.trees && !values.sleigh ? L("请先开启圣诞树或雪橇。", "Enable trees or the sleigh first.") :
        key === "sweepIntervalMin" && !values.autoClear ? L("自动清扫关闭。", "Automatic clearing is off.") :
        key === "treePlacement" && !values.trees ? L("请先开启圣诞树。", "Enable trees first.") :
        (key === "santa" || key === "sleighIntervalMin" || key === "sleighRelease" || key === "bell") && !values.sleigh ? L("请先开启雪橇。", "Enable sleigh first.") : "";
      input.disabled = !usable || s.pending || !!dependency;
      if (reason) reason.textContent = dependency;
    });
    ["builtin.native", "builtin.snowtale"].forEach(function (id) {
      var card = root.querySelector('[data-theme-card="' + id + '"]'), current = root.querySelector('[data-theme-current="' + id + '"]');
      var selected = usable && s.verified.activeThemeId === id;
      if (card) { if (selected) card.setAttribute("aria-current", "true"); else card.removeAttribute("aria-current"); }
      if (current) current.textContent = selected ? L("已选择，效果待确认", "Selected; effect not yet verified") : "";
    });
    var master = root.querySelector("[data-theme-master]"), selectable = usable && s.tab === "library" && ready();
    if (master) { master.checked = usable && s.verified.activeThemeId !== "builtin.native"; master.disabled = !usable || s.pending || s.conflict || s.dirty || (!master.checked && !selectable); }
    ["native", "snow", "apply", "reset", "cancel", "rebase"].forEach(function (name) {
      var button = root.querySelector('[data-theme-action="' + name + '"]'); if (!button) return;
      button.disabled = !usable || s.pending || (name === "snow" && !selectable) ||
        ((name === "native" || name === "snow") && (s.conflict || s.dirty)) || (name === "apply" && s.conflict);
      if (name === "rebase") button.hidden = !usable || !s.conflict;
    });
    var availability = root.querySelector("[data-theme-availability]");
    if (availability) availability.textContent = selectable ? L("关闭设置后，将在可用的工作区显示场景。", "Close settings to show the scene in an available workspace.") : L("SnowTale 场景尚未就绪，暂不可应用。", "SnowTale is not ready to apply.");
    var status = root.querySelector("[data-theme-status]");
    var loadError = !usable && typeof client.loadError === "function" && client.loadError();
    if (status) status.textContent = loadError === "unsupported_schema" ? L("不支持此主题配置版本。已停用场景，原文件保留。", "Unsupported theme configuration version. Scene disabled; original file preserved.") :
      loadError === "invalid_config" ? L("主题配置损坏。已停用场景，原文件保留。", "Invalid theme configuration. Scene disabled; original file preserved.") :
      !usable ? L("主题配置不可用或仍在加载。", "Theme configuration is unavailable or loading.") :
      s.pending ? L("正在保存…", "Saving…") : s.conflict ? L("其他窗口已更改配置。合并时同一项以你的修改为准，确认后再应用；取消可读取最新配置。", "Another window changed settings. Your edits win on overlapping fields. Review before applying, or cancel to reload.") :
      s.error ? L("保存失败，请重试。", "Save failed; try again.") : s.dirty ? L("有未保存的更改。", "Unsaved changes.") :
      L("配置已同步；实际场景状态需单独确认。", "Configuration is synchronized; scene status must be verified separately.");
  }
  function edit(input) {
    var s = draft && draft.state(); if (!s || !s.open) return;
    var key = input.getAttribute("data-theme-field"), value = input.type === "checkbox" ? !!input.checked : input.value;
    if (numeric.indexOf(key) >= 0) value = Number(value);
    if (key === "quality") s.draft.runtime.quality = value;
    else if (Object.prototype.hasOwnProperty.call(s.draft.packSettings["builtin.snowtale"], key)) s.draft.packSettings["builtin.snowtale"][key] = value;
    else return;
    if (!draft.update(s.draft)) sync();
  }
  function activateTheme(id) {
    var s = draft && draft.state();
    if (!s || !s.open || s.pending || s.conflict || s.dirty || (id === "builtin.snowtale" && !ready())) { sync(); return; }
    s.draft.activeThemeId = id;
    if (draft.update(s.draft)) draft.apply();
  }
  function click(event) {
    var target = event.target && event.target.closest ? event.target.closest("[data-theme-tab],[data-theme-action],[data-theme-preset]") : null;
    if (!target || !root.contains(target) || target.disabled) return;
    var tab = target.getAttribute("data-theme-tab"), action = target.getAttribute("data-theme-action"), preset = presets[target.getAttribute("data-theme-preset")];
    if (tab) { draft.setTab(tab); return; }
    if (action === "stats-clear" || action === "stats-confirm") {
      var confirmButton = root.querySelector('[data-theme-action="stats-confirm"]');
      if (!showingStats || !confirmButton) return;
      if (action === "stats-clear") { confirmButton.hidden = !confirmButton.hidden; return; }
      if (!confirmButton.hidden) { confirmButton.hidden = true; loadStats(true); }
      return;
    }
    if (preset) {
      var s = draft.state();
      if (s.open && !s.pending) { Object.keys(preset).forEach(function (key) { s.draft.packSettings["builtin.snowtale"][key] = preset[key]; }); draft.update(s.draft); }
      return;
    }
    if (["ball", "snowman", "blizzard", "plow", "tree-add", "tree-clear", "sleigh", "scene-reset"].indexOf(action) >= 0) {
      var editor = draft.state();
      if (!editor.open || editor.conflict || editor.tab !== "custom") return;
      if (action === "scene-reset") { if (opts.onPreviewDraft) opts.onPreviewDraft(editor.draft); }
      else if (opts.onPreviewAction) opts.onPreviewAction(action);
    }
    else if (action === "native") activateTheme("builtin.native");
    else if (action === "snow") activateTheme("builtin.snowtale");
    else if (action === "apply") draft.apply();
    else if (action === "rebase") draft.rebase();
    else if (action === "cancel") { draft.close(); draft.begin(); }
    else if (action === "reset") {
      var defaults = contract.defaults();
      draft.update({ activeThemeId: defaults.activeThemeId, runtime: defaults.runtime, packSettings: defaults.packSettings });
    }
  }
  function change(event) {
    var target = event.target;
    if (!target || target.disabled || !root.contains(target)) return;
    if (target.type === "radio" && (!target.checked || event.type === "input")) return;
    if (target.hasAttribute("data-theme-master")) { activateTheme(target.checked ? "builtin.snowtale" : "builtin.native"); return; }
    if (target.hasAttribute("data-theme-field")) edit(target);
  }
  /* The slider stores the numeric density (40..950). Documents written by older builds may
   * still carry a legacy tier name; map it with the SAME table the runtime and theme-store use
   * (theme-store.cjs legacyDensity / 05-theme-snow-physics.js legacyDensity), so the thumb shows
   * what is actually falling and pressing Apply does not silently change the density. */
  function densitySliderValue(value) {
    if (typeof value === "number") return value;
    return { low: 40, medium: 170, high: 340 }[value] || 340;
  }
  function keydown(event) {
    var target = event.target, tab = target && target.getAttribute && target.getAttribute("data-theme-tab");
    var index = tabs.indexOf(tab), next = index;
    if (index < 0 || target.disabled || !draft || !draft.state().open) return;
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else return;
    event.preventDefault(); draft.setTab(tabs[next]);
    var button = root.querySelector('[data-theme-tab="' + tabs[next] + '"]'); if (button && button.focus) button.focus();
  }
  function bind() {
    var thumbnail = root.querySelector("[data-theme-snow-thumbnail]");
    if (thumbnail) {
      try { zuThemePaintSnowThumbnail(thumbnail); } catch (error) { thumbnail.hidden = true; }
    }
    root.querySelectorAll("[data-theme-plow]").forEach(function (canvas) {
      try {
        var ctx = canvas.getContext("2d");
        ctx.setTransform(2, 0, 0, 2, 44, 60);
        zuThemePaintPlow(ctx, canvas.getAttribute("data-theme-plow"));
      } catch (error) { /* The labelled radio remains usable without canvas. */ }
    });
    root.addEventListener("click", click); root.addEventListener("change", change); root.addEventListener("input", change); root.addEventListener("keydown", keydown);
  }
  function unbind() { root.removeEventListener("click", click); root.removeEventListener("change", change); root.removeEventListener("input", change); root.removeEventListener("keydown", keydown); }
  function open() {
    if (opened) return false;
    opened = true;
    draft = zuThemeCreateDraft({ client: client, contract: contract, onChange: sync,
      onPreviewDraft: opts.onPreviewDraft, onPreviewPark: opts.onPreviewPark, onPreviewDispose: opts.onPreviewDispose });
    bind();
    if (!draft.begin()) {
      try { waiting = client.subscribe(function () {
        if (opened && draft && !draft.state().open && safeSnapshot() && draft.begin() && waiting) { var stop = waiting; waiting = null; stop(); }
        sync();
      }); } catch (e) { }
      var retried = safeSnapshot() && draft.begin();
      if (!retried) {
        /* The doc may not have arrived yet (boot-time theme-get is async). Wait for it. */
        setTimeout(function () {
          if (opened && draft && !draft.state().open) { try { draft.begin(); } catch (e) { } sync(); }
        }, 3000);
      }
    }
    sync(); return true;
  }
  function close() {
    if (!opened) return;
    opened = false;
    if (waiting) { try { waiting(); } catch (e) { } waiting = null; }
    if (draft) draft.close(); draft = null;
    unbind();
  }
  function rebind(nextRoot) {
    if (!opened || !nextRoot || typeof nextRoot.addEventListener !== "function") return false;
    if (typeof opts.onPreviewPark === "function") opts.onPreviewPark();
    unbind(); root = nextRoot; showingStats = false; statsTicket++; bind(); sync();
    var current = draft && draft.state();
    if (current && current.open && !current.conflict && current.tab === "custom" && typeof opts.onPreviewDraft === "function") opts.onPreviewDraft(current.draft);
    return true;
  }
  /* v802: refresh 与 sync 同体——就绪跃迁(首份配置落地)时由 capabilityChanged 调用的轻量重同步,不动草稿。 */
  return { open: open, close: close, rebind: rebind, sync: sync, refresh: sync };
}
