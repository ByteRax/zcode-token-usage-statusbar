/* SnowTale settings form (spec §9.2 ui / §9.3). Ported from the overlay theme center's
 * 「自定义设置」pane: 33 settings fields in seven sections, plow style previews, a statistics
 * card fed by the ui message and a diagnostics card fed by the live session status. Draft
 * changes are streamed to Core as edit { settings, valid }; persistence stays Core-side.
 * The form's stylesheet ships with the package (P5 visual review 2026-12-17): the grid / plow cards / form footer
 * are package content, so their CSS is injected into the slot with the form and leaves with it instead of
 * living in the plugin's resident budget. Everything is scoped under .zu-theme-form and the form never
 * reuses the center's hooks ([data-theme-status], .zu-theme-actions) — the center queries those globally. */
function zuThemeSettingsCss() {
  var selBg = 'url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'12\' height=\'12\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'%239aa3b2\' stroke-width=\'2\' stroke-linecap=\'round\' stroke-linejoin=\'round\'%3E%3Cpath d=\'m6 9 6 6 6-6\'/%3E%3C/svg%3E")';
  return '<style>' +
    '.zu-theme-config-ov{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.45);-webkit-app-region:no-drag}' +
    '.zu-theme-config-card{display:flex;flex-direction:column;width:min(760px,calc(100vw - 32px));max-height:82vh;overflow:hidden;border:1px solid var(--theme-line);border-radius:12px;background:var(--zu-ui-c-surface,var(--color-card,#13161e));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));box-sizing:border-box}' +
    '.zu-theme-config-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex:0 0 auto;padding:10px 14px;border-bottom:1px solid var(--theme-line)}.zu-theme-config-title{font-weight:600;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));line-height:1.4}.zu-theme-config-close{flex:0 0 auto;min-width:32px;min-height:32px;padding:4px 9px}' +
    '.zu-theme-config-card .zu-theme-settings{margin:0;padding:12px 16px;border:0;min-height:0;overflow:auto;box-sizing:border-box}.zu-theme-config-card .zu-theme-settings[hidden]{display:none}' +
    '.zu-theme-form{container:zu-form/inline-size;font-size:var(--zu-ui-fs-caption,calc(var(--ui-font-size,14px) - 1px));line-height:1.45;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}' +
    '.zu-theme-form [hidden]{display:none!important}' +
    '.zu-theme-form .zu-theme-section{margin:18px 0 4px;padding:12px 0 0;border-top:1px solid var(--theme-line);font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:600;line-height:1.4;letter-spacing:0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5))}' +
    '.zu-theme-form .zu-theme-section:first-child{margin-top:2px;padding-top:0;border-top:0}' +
    '.zu-theme-form .zu-theme-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,max(170px,26%)),1fr));gap:2px 20px}' +
    '.zu-theme-form .zu-theme-grid.zu-grid-weather,.zu-theme-form .zu-theme-grid.zu-grid-buddies,.zu-theme-form .zu-theme-grid.zu-grid-advanced{grid-template-columns:repeat(2,minmax(0,1fr))}' +
    '.zu-theme-form .zu-theme-grid.zu-grid-advanced{margin-bottom:12px}' +
    '.zu-theme-form .zu-theme-grid>label{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;margin:0;padding:7px 0;border-radius:0;min-width:0;font-size:var(--zu-ui-fs-caption,calc(var(--ui-font-size,14px) - 1px))}' +
    '.zu-theme-form .zu-theme-grid>label>span:first-child{flex:0 0 auto;padding-top:0;font-weight:500;white-space:nowrap}' +
    '.zu-theme-form .zu-theme-grid>label.zu-row-range{grid-column:span 2}' +
    '.zu-theme-form .zu-theme-grid.zu-grid-weather>label.zu-row-range,.zu-theme-form .zu-theme-grid.zu-grid-buddies>label.zu-row-range,.zu-theme-form .zu-theme-grid.zu-grid-advanced>label.zu-row-range{grid-column:auto}' +
    '.zu-theme-form .zu-theme-grid>label>input[type=range]{flex:1 1 0;min-width:0;max-width:none;accent-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));cursor:pointer}' +
    '.zu-theme-form .zu-theme-grid>label>output{flex:0 0 auto;min-width:5ch;white-space:nowrap;text-align:right;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5));font-variant-numeric:tabular-nums}' +
    '.zu-theme-form .zu-theme-grid>label>input[type=checkbox]{margin-left:auto}' +
    '.zu-theme-form .zu-theme-grid>label>select{flex:0 1 auto;min-width:0;max-width:100%;margin-left:auto;box-sizing:border-box;padding:4px 26px 4px 10px;border:1px solid var(--theme-line);border-radius:6px;background:var(--zu-ui-c-input,var(--color-input,transparent)) ' + selBg + ' no-repeat right 9px center;color:var(--zu-ui-c-text,var(--color-foreground,inherit));font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));line-height:1.35;appearance:none;-webkit-appearance:none;cursor:pointer}' +
    '.zu-theme-form .zu-theme-grid>label>select:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c7ff)));outline-offset:1px}' +
    '.zu-theme-form .zu-theme-grid>label>[data-theme-reason]:empty{display:none}' +
    '.zu-theme-form .zu-theme-grid>label>[data-theme-reason]:not(:empty){flex-basis:100%;white-space:normal;margin:0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));line-height:1.4}' +
    '.zu-theme-form .zu-theme-grid>.zu-theme-plows{grid-column:1/-1;width:100%}' +
    '.zu-theme-form .zu-theme-plows{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,84px),1fr));gap:8px;min-width:0;border:0;padding:6px 0;margin:0}' +
    '.zu-theme-form .zu-theme-plows>legend{padding:0;margin:0 0 8px;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:500;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}' +
    '.zu-theme-form .zu-theme-plows>label{display:flex;flex-direction:column;align-items:center;gap:5px;padding:8px 4px;margin:0;overflow-wrap:anywhere;border:1px solid var(--theme-line);border-radius:8px;cursor:pointer;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:500;line-height:1.35;transition:border-color .12s,background-color .12s}' +
    '.zu-theme-form .zu-theme-plows>label:has(:checked){border-color:var(--theme-accent);background:color-mix(in srgb,var(--theme-accent) 10%,transparent)}' +
    '.zu-theme-form .zu-theme-plows>label>canvas{width:40px;height:32px;pointer-events:none}' +
    '.zu-theme-form .zu-theme-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:12px 0 0}' +
    '.zu-theme-form .zu-theme-card{display:flex;flex-direction:column;align-items:flex-start;gap:6px;min-width:0;margin:0;padding:10px 12px;border:1px solid var(--theme-line);border-radius:8px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.025)));font-weight:400}' +
    '.zu-theme-form .zu-theme-card h4{margin:0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:600;line-height:1.4;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}' +
    '.zu-theme-form .zu-theme-card p{margin:0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:400;line-height:1.5;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5));overflow-wrap:anywhere}' +
    '.zu-theme-form button{min-height:28px;padding:4px 10px;border:1px solid var(--theme-line);border-radius:6px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:500;line-height:1.35;cursor:pointer;white-space:nowrap}' +
    '.zu-theme-form button:hover:not(:disabled){border-color:var(--zu-ui-c-border-hover,var(--color-border-hover,rgba(255,255,255,.22)));background:var(--zu-ui-c-surface-active,var(--color-menu-hover,rgba(255,255,255,.1)))}' +
    '.zu-theme-form button:disabled{opacity:.5;cursor:default}' +
    '.zu-theme-form .zu-theme-card button{align-self:flex-start;margin-top:4px}' +
    '.zu-theme-form [data-theme-action="stats-confirm"]{margin-top:8px;border-color:color-mix(in srgb,var(--zu-ui-c-danger,var(--color-destructive,#ff5c5c)) 50%,var(--theme-line));color:var(--zu-ui-c-danger,var(--color-destructive,#ff5c5c))}' +
    '.zu-theme-form .zu-theme-form-foot{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 12px;margin:12px 0 0;padding:10px 0 2px;border-top:1px solid var(--theme-line)}' +
    '.zu-theme-form .zu-theme-form-foot>[data-theme-form-status]{flex:1 1 180px;margin:0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));line-height:1.45;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5))}' +
    '@container zu-form (max-width:519px){.zu-theme-form .zu-theme-grid,.zu-theme-form .zu-theme-grid.zu-grid-weather,.zu-theme-form .zu-theme-grid.zu-grid-buddies,.zu-theme-form .zu-theme-grid.zu-grid-advanced,.zu-theme-form .zu-theme-cards{grid-template-columns:minmax(0,1fr)}.zu-theme-form .zu-theme-grid>label.zu-row-range{grid-column:auto}}' +
    '.zu-theme-form .zu-theme-presets{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:14px 0 0;padding:0;border:0}' +
    '.zu-theme-form .zu-theme-presets>span{flex:0 0 auto;font-weight:600}' +
    '.zu-theme-form .zu-theme-presets>button{appearance:none;font:inherit;font-size:12px;padding:3px 10px;border:1px solid var(--theme-line);border-radius:999px;background:transparent;color:inherit;cursor:pointer}' +
    '.zu-theme-form .zu-theme-presets>button[data-preset-recommended],.zu-theme-form .zu-theme-presets>button[data-preset-active]{border-color:var(--theme-accent);background:color-mix(in srgb,var(--theme-accent) 12%,transparent)}' +
    '.zu-theme-form .zu-theme-grid>label>.zu-pnote{flex:0 0 100%;margin:0;white-space:normal;line-height:1.4;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5))}' +
    '</style>';
}

/* SnowFX 4.1 · F15-b：六种草稿预设。每个预设只写 33 个已有字段的子集（quality 不在其中、bell 一律 false）：
 * 点击＝把给出的键合并进当前草稿、其余字段保留用户现值，走既有 emitEdit() 草稿语义——不持久化预设、
 * 不改 schema、保存／取消／自定义不被覆盖。点中的按钮带 data-preset-active（底色跟随），之后任一字段再改即摘掉。 */
function zuThemeSettingsPresets() {
  return {
    "quiet-night": { label: ["静夜微雪", "Quiet night"], values: {
      density: 90, flakeSize: 0.75, wind: 0, maxPileDepth: 16, cornerSnow: false, blizzard: false,
      sweepIntervalMin: 5, plowSpeed: 0.8, trees: false, sleigh: false, gifts: false, meteors: false, bell: false,
      buddyPuppy: 0, buddyPenguin: 1, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 } },
    "snow-globe": { label: ["漫天飞雪", "Snow globe"], values: {
      density: 700, flakeSize: 1.3, wind: 0.25, maxPileDepth: 32, blizzard: false,
      sweepIntervalMin: 3, plowSpeed: 1.2, trees: false, sleigh: false, gifts: false, meteors: false, bell: false,
      buddyPuppy: 1, buddyPenguin: 1, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 } },
    "christmas-eve": { label: ["圣诞雪夜", "Christmas Eve"], values: {
      density: 460, flakeSize: 1.1, wind: -0.2, maxPileDepth: 28, cornerSnow: true, blizzard: false,
      sweepIntervalMin: 3, plowStyle: "christmas", plowSpeed: 1, trees: true, treePlacement: "both",
      sleigh: true, santa: true, sleighIntervalMin: 5, sleighRelease: true, gifts: true, meteors: true, bell: false,
      buddyPuppy: 1, buddyPenguin: 1, buddyReindeer: 1, buddyGingerbread: 1, buddyPolarBear: 1, buddyElf: 1 } },
    "polar-storm": { label: ["极地暴雪", "Polar storm"], values: {
      density: 950, flakeSize: 1.5, wind: 0.7, maxPileDepth: 44, blizzard: true, autoClear: true,
      sweepIntervalMin: 1, plowStyle: "ice", plowSpeed: 1.8, trees: false, sleigh: false, gifts: false, meteors: false, bell: false,
      buddyPuppy: 0, buddyPenguin: 2, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 2, buddyElf: 0 } },
    "playground": { label: ["摸鱼游乐场", "Playground"], values: {
      density: 340, flakeSize: 1, wind: 0, maxPileDepth: 24, snowballs: true, snowmen: true, autoClear: true,
      sweepIntervalMin: 1, plowStyle: "gingerbread", plowSpeed: 1.4, trees: true, treePlacement: "both",
      sleigh: true, santa: true, sleighIntervalMin: 1, sleighRelease: true, gifts: true, meteors: true, bell: false,
      buddyPuppy: 2, buddyPenguin: 2, buddyReindeer: 2, buddyGingerbread: 2, buddyPolarBear: 2, buddyElf: 2 } },
    "morning-light": { label: ["冬日晨光", "Morning light"], values: {
      density: 170, flakeSize: 0.85, wind: 0.1, maxPileDepth: 20, blizzard: false,
      sweepIntervalMin: 5, plowStyle: "classic", plowSpeed: 1, trees: true, treePlacement: "edges",
      sleigh: false, gifts: true, meteors: false, bell: false,
      buddyPuppy: 1, buddyPenguin: 0, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 1 } }
  };
}
function zuThemeSettingsHtml(L) {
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
    ["sleighRelease", "checkbox", "定时附带圣诞老人", "Release Santa with the sleigh"], ["bell", "checkbox", "场景音效（总开关，默认静音）", "Scene sound (master, muted by default)"],
    ["gifts", "checkbox", "礼物", "Gifts"], ["meteors", "checkbox", "流星", "Meteors"],
    /* 两个新开关（aiWeatherEnabled／pointerWindEnabled）在下方「高级」区手写渲染（带依赖说明），不进本数组——审查 2 MINOR-4：避免死数据。 */
    ["buddyPuppy", "range", "小狗数量", "Puppy count", "0|3|1"], ["buddyPenguin", "range", "企鹅数量", "Penguin count", "0|3|1"],
    ["buddyReindeer", "range", "麋鹿数量", "Reindeer count", "0|3|1"], ["buddyGingerbread", "range", "姜饼人数量", "Gingerbread count", "0|3|1"],
    ["buddyPolarBear", "range", "北极熊数量", "Polar bear count", "0|3|1"], ["buddyElf", "range", "小精灵数量", "Elf count", "0|3|1"]
  ];
  var options = { low: ["低", "Low"], medium: ["中", "Medium"], high: ["高", "High"], classic: ["经典", "Classic"],
    christmas: ["圣诞", "Christmas"], gingerbread: ["姜饼", "Gingerbread"], ice: ["冰晶", "Ice"],
    edges: ["边缘", "Edges"], floor: ["底部", "Floor"], both: ["两者", "Both"] };
  function row(field) {
    var key = field[0], type = field[1], title = L(field[2], field[3]);
    /* 控件里的 void 元素写成自闭合（<input … />）：测试夹具的 HTML 解析器按显式闭合配平。 */
    if (key === "plowStyle") return '<fieldset class="zu-theme-plows"><legend>' + title + '</legend>' + field[4].split("|").map(function (style) {
      return '<label><input type="radio" name="zu-theme-plow" data-theme-field="plowStyle" value="' + style + '" />' +
        '<canvas aria-hidden="true" width="80" height="64" data-theme-plow="' + style + '"></canvas>' + L(options[style][0], options[style][1]) + '</label>';
    }).join("") + '</fieldset>';
    var input = '<input data-theme-field="' + key + '" type="checkbox" />';
    if (type === "select") input = '<select data-theme-field="' + key + '">' + field[4].split("|").map(function (value) {
      var name = options[value]; return '<option value="' + value + '">' + (name ? L(name[0], name[1]) : value) + '</option>';
    }).join("") + '</select>';
    if (type === "range") {
      var range = field[4].split("|");
      input = '<input data-theme-field="' + key + '" type="range" min="' + range[0] + '" max="' + range[1] + '" step="' + range[2] + '" /><output data-theme-value="' + key + '"></output>';
    }
    return '<label class="zu-settings-row zu-row-' + type + '"><span>' + title + '</span>' + input + '<span class="pnote" data-theme-reason="' + key + '"></span></label>';
  }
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
  /* SnowFX 4.1 · F15-b：预设按钮行（「天气」分区上方）。type=button；点击把预设合并进当前草稿，
   * 点中的按钮带 data-preset-active（见 click／sync）。推荐高亮（data-preset-recommended）只是提示——
   * 深色外观推「静夜微雪」（缺省已是暴雪，轻雪场景给个对照入口），浅色外观下推荐「冬日晨光」；有选中预设时让位给它。 */
  var presets = zuThemeSettingsPresets();
  var presetsHtml = '<div class="zu-theme-presets" role="group"><span>' + L("预设", "Presets") + '</span>' +
    Object.keys(presets).map(function (id) {
      return '<button type="button" data-theme-preset="' + id + '">' + L(presets[id].label[0], presets[id].label[1]) + '</button>';
    }).join("") + '</div>';
  /* RaxBox 2.1（IF-v2 §G／§J）：三个新分区——天气情景（八情景卡片＋手动）、伙伴自主（安静/自然/活跃）、
   * 雪面互动（材质分级）。全部走既有草稿语义：只改 draft，取消恢复；应用随面板关闭走 edit。
   * 情景＝「预设＋手动修正」：选择情景只改运行时目标，下方密度／风向滑杆作为手动修正叠加（legacy 完全手动）。 */
  var sceneCards = [["legacy", "手动（现行）", "Manual (current)"], ["first", "初雪", "First snow"], ["light", "小雪", "Light snow"],
    ["heavy", "大雪", "Heavy snow"], ["storm", "暴风雪", "Blizzard"], ["clear", "雪后初晴", "After snow, clear"],
    ["aurora", "极光之夜", "Aurora night"], ["holiday", "圣诞夜", "Holiday"], ["natural", "自然天气", "Natural"]];
  var weatherSection = '<p class="cap zu-theme-section">' + L("天气情景", "Weather scene") + '</p>' +
    '<fieldset class="zu-theme-plows"><legend>' + L("选择一个情景（手动＝现行密度／风／AI 阵风，完全不变）", "Pick a scene (Manual = current density / wind / AI gust, unchanged)") + '</legend>' +
    sceneCards.map(function (card) {
      return '<label><input type="radio" name="zu-theme-scene" data-theme-field="weatherScene" value="' + card[0] + '" />' +
        L(card[1], card[2]) + '</label>';
    }).join("") + '</fieldset>' +
    '<p class="pnote zu-pnote" data-theme-weather-note>' + L("预设＋手动修正：情景只改运行时目标，下方「密度／风向」滑杆作为手动修正在其上叠加；显式关闭的积雪／树／礼物／彩灯保持关闭，预设不开声音、不改宿主深浅色。自然天气会每 60–180 秒在相邻情景间平滑轮换（起于小雪），手选立即 3–8 秒过渡接管。", "Preset plus manual trim: a scene only changes runtime targets; the density / wind sliders below still apply as manual corrections on top. Features you turned off (accumulation, trees, gifts, lights) stay off — scenes never enable sound, change the host theme, or force animations. Natural weather drifts between neighbouring scenes every 60–180 s (starting with light snow); picking a scene takes over with a 3–8 s blend.") + '</p>';
  var buddySection = '<p class="cap zu-theme-section">' + L("伙伴", "Companions") + '</p><div class="zu-theme-grid zu-grid-advanced">' +
    '<label class="zu-settings-row zu-row-select"><span>' + L("自主行为", "Autonomy") + '</span><select data-theme-field="buddyAutonomy">' +
    '<option value="legacy">' + L("关闭（保留旧行为）", "Off (legacy behaviour)") + '</option>' +
    '<option value="quiet">' + L("安静", "Quiet") + '</option>' +
    '<option value="natural">' + L("自然", "Natural") + '</option>' +
    '<option value="active">' + L("活跃", "Active") + '</option></select>' +
    '<span class="pnote zu-pnote">' + L("自主行为让伙伴在漫步之余做物种专属的小动作（滑行、嗅球、触树、堆雪人、取暖、搬礼物）；关闭即保留旧行为，数目为 0 的物种不会出现。", "Autonomy lets companions add species-specific asides (sliding, sniffing balls, touching trees, building snowmen, warming up, carrying gifts). Off keeps the legacy behaviour; species with count 0 never appear.") + '</span></label></div>';
  var detailSection = '<p class="cap zu-theme-section">' + L("雪面互动", "Snow surface") + '</p><div class="zu-theme-grid zu-grid-advanced">' +
    '<label class="zu-settings-row zu-row-select"><span>' + L("材质细节", "Material detail") + '</span><select data-theme-field="snowDetail">' +
    '<option value="legacy">' + L("现行", "Current") + '</option>' +
    '<option value="rich">' + L("丰富", "Rich") + '</option>' +
    '<option value="simple">' + L("简洁", "Simple") + '</option></select>' +
    '<span class="pnote zu-pnote">' + L("雪面材质的细节分级（分层新旧雪、晶闪、接触阴影的取舍）；「现行」＝升级前的材质。", "Detail level for the snow surface material (layered old/new snow, glints, contact shadows). “Current” keeps the pre-upgrade material.") + '</span></label></div>';
  return zuThemeSettingsCss() + '<div class="zu-theme-form">' + presetsHtml + groupRows(fields) +
    weatherSection + buddySection + detailSection +
    '<p class="cap zu-theme-section">' + L("高级", "Advanced") + '</p><div class="zu-theme-grid zu-grid-advanced">' +
    '<label class="zu-settings-row zu-row-select"><span>' + L("作用范围", "Scope") + '</span><select data-theme-field="scope">' +
    '<option value="composer">' + L("输入框周围", "Composer") + '</option><option value="workspace">' + L("工作区", "Workspace") + '</option><option value="window">' + L("本窗口安全区域", "Safe window areas") + '</option></select></label>' +
    '<label class="zu-settings-row zu-row-select"><span>' + L("性能模式", "Performance") + '</span><select data-theme-field="quality">' +
    '<option value="adaptive">' + L("自适应", "Adaptive") + '</option><option value="balanced">' + L("平衡", "Balanced") + '</option><option value="eco">' + L("节能", "Eco") + '</option></select></label>' +
    /* SnowFX 4.1 的两条独立开关（默认开）：第一行＝名称＋开关，第二行（.zu-pnote 独占整行）是说明——静态 pnote
     * （不带 data-theme-reason，sync 不会据此禁用控件）。依赖说明写全：aiWeatherEnabled 只把宿主会话状态
     * （思考/生成/工具与额度、上下文风险）折算成天气目标，不增资源预算、不上传任何文本或数值明细；
     * pointerWindEnabled 只让鼠标扫过输入框扰动风向，同样不加预算。 */
    '<label class="zu-settings-row zu-row-checkbox"><span>' + L("AI 联动天气", "AI weather sync") + '</span>' +
    '<input data-theme-field="aiWeatherEnabled" type="checkbox" />' +
    '<span class="pnote zu-pnote">' + L("开启后随宿主会话状态（思考／生成／工具、额度与上下文风险）调整天气目标；不增加粒子预算，不上传文本或数值。", "When on, weather targets follow host session state (thinking / generating / tools, quota and context risk); no extra particle budget, no text or numbers leave the window.") + '</span></label>' +
    '<label class="zu-settings-row zu-row-checkbox"><span>' + L("鼠标扫风", "Pointer wind") + '</span>' +
    '<input data-theme-field="pointerWindEnabled" type="checkbox" />' +
    '<span class="pnote zu-pnote">' + L("开启后鼠标扫过输入框会短暂扰动风向，只影响天气表现、不影响性能。", "When on, the pointer stirring the composer briefly stirs the wind; visual only, no performance cost.") + '</span></label></div>' +
    '<div class="zu-theme-cards">' +
    '<section class="zu-theme-card"><h4>' + L("兼容性诊断", "Compatibility diagnostics") + '</h4><p data-theme-diagnostics></p><p data-theme-budget></p></section>' +
    '<section class="zu-theme-card"><h4>' + L("今日场景统计", "Scene statistics") + '</h4><p data-theme-stats role="status"></p><button type="button" data-theme-action="stats-clear">' + L("清空统计", "Clear statistics") + '</button></section>' +
    '</div>' +
    '<button type="button" data-theme-action="stats-confirm" hidden>' + L("确认清空今日和累计统计", "Confirm clearing today and all-time counts") + '</button>' +
    '<div class="zu-theme-form-foot"><p class="pnote" data-theme-form-status role="status" aria-live="polite"></p>' +
    '<button type="button" data-theme-action="reset">' + L("恢复默认草稿", "Reset draft") + '</button></div></div>';
}

function zuThemeCreateSettingsUi(opts) {
  var slot = opts.slot, post = opts.post, contract = opts.contract, L = opts.L || function (zh) { return zh; };
  var statusOf = typeof opts.status === "function" ? opts.status : function () { return null; };
  var opened = false, draft = null, quality = "adaptive", stats = null, pendingConfirm = false;
  var activePreset = null;   /* { id, sig }：刚点过的预设与点完那一刻的草稿签名；草稿一变就失效 */
  function syncActivePreset() {
    if (activePreset && JSON.stringify(draft) !== activePreset.sig) activePreset = null;
  }
  var numeric = ["density", "flakeSize", "wind", "maxPileDepth", "plowSpeed", "sweepIntervalMin", "sleighIntervalMin",
    "buddyPuppy", "buddyPenguin", "buddyReindeer", "buddyGingerbread", "buddyPolarBear", "buddyElf"];
  function copy(value) { return JSON.parse(JSON.stringify(value)); }
  function emitEdit() {
    if (typeof post !== "function") return;
    /* runtime.quality 随草稿一起上送（规格 §9.2 勘误：edit 载荷含 runtime），Core 合并持久化。 */
    /* post 与桥端点同型 (type, payload)——信封由 20-scene-host 的 send 统一组。此前这里是旧引擎的单参
     * post({...}) 写法：组出的帧 type 是整个载荷对象，Core 按「未知类型」丢弃，草稿永远到不了会话
     * （2026-12-17 隔离宿主 #15；包内单测的单参 post 桩把它编码成了绿灯）。 */
    post("edit", { settings: copy(draft), runtime: { quality: quality }, valid: contract.validateSettings(draft) === true });
  }
  /* The slider stores the numeric density (40..950); legacy tier names map with the SAME
   * table the runtime uses, so the thumb shows what is actually falling. */
  function densitySliderValue(value) {
    if (typeof value === "number") return value;
    return { low: 40, medium: 170, high: 340 }[value] || 340;
  }
  function valueText(key, value) {
    if (key === "density") return value === "low" ? L("微雪", "Dusting") : value === "medium" ? L("中雪", "Moderate") :
      value === "high" ? L("暴雪", "Blizzard") : value < 140 ? L("微雪", "Dusting") : value < 280 ? L("小雪", "Light") :
      value < 460 ? L("中雪", "Moderate") : value < 700 ? L("大雪", "Heavy") : L("暴雪", "Blizzard");
    if (key === "wind") return Math.abs(value) < 0.08 ? L("无风", "Calm") : (value < 0 ? L("左风", "Left") : L("右风", "Right")) + (Math.abs(value) > 0.55 ? L("强", " strong") : "");
    if (key === "flakeSize") return value < 0.75 ? L("细雪", "Fine") : value < 0.95 ? L("轻盈", "Light") :
      value < 1.18 ? L("适中", "Medium") : value < 1.42 ? L("蓬松", "Fluffy") : L("鹅毛", "Feather");
    if (key === "maxPileDepth") return value + L(" 像素", " pixels");
    if (key === "plowSpeed") return value + "×";
    return String(value);
  }
  function dependencyOf(key, values) {
    if (key === "snowmen" && !values.snowballs) return L("请先开启雪球。", "Enable snowballs first.");
    if ((key === "maxPileDepth" || key === "windowSnow" || key === "dockSnow" || key === "cornerSnow") && !values.accumulation) return L("请先开启积雪。", "Enable accumulation first.");
    if (key === "gifts" && !values.trees && !values.sleigh) return L("请先开启圣诞树或雪橇。", "Enable trees or the sleigh first.");
    if (key === "sweepIntervalMin" && !values.autoClear) return L("自动清扫关闭。", "Automatic clearing is off.");
    if (key === "treePlacement" && !values.trees) return L("请先开启圣诞树。", "Enable trees first.");
    if ((key === "santa" || key === "sleighIntervalMin" || key === "sleighRelease" || key === "bell") && !values.sleigh) return L("请先开启雪橇。", "Enable sleigh first.");
    return "";
  }
  function renderStats() {
    var note = slot.querySelector("[data-theme-stats]");
    if (!note) return;
    function summary(values) {
      /* 缺键按 0：ui 先带空账到（统计往返主进程晚到，由 statsView 回填），不能出 undefined */
      return L("落雪 ", "Landed flakes ") + (values.landedFlakes || 0) + L("，雪人 ", ", snowmen ") + (values.snowmenBuilt || 0) + L("，清扫 ", ", cleanups ") + (values.cleansCompleted || 0);
    }
    if (!stats || !stats.today || !stats.total) { note.textContent = L("统计不可用", "Statistics unavailable"); return; }
    note.textContent = L("今日：", "Today: ") + summary(stats.today) + L("。累计：", ". All time: ") + summary(stats.total);
  }
  function renderDiagnostics() {
    var note = slot.querySelector("[data-theme-diagnostics]"), budget = slot.querySelector("[data-theme-budget]");
    if (!note || !budget) return;
    var info = null;
    try { info = statusOf(); } catch (e) { }
    var unknown = L("未知", "Unknown");
    var external = { none: L("未检测到", "Not detected"), detected: L("检测到配色", "Palette detected"), possible_conflict: L("前景冲突，已让出", "Foreground conflict; yielded") };
    var reasons = { covered: L("界面遮挡，场景暂停", "Paused while covered"), blur: L("窗口失焦", "Window unfocused"),
      hidden: L("窗口隐藏", "Window hidden"), lease_busy: L("前景已占用", "Foreground occupied"), no_surface: L("没有安全区域", "No safe area"),
      budget_long_frame: L("慢帧降级", "Reduced after slow frames"), mount_failed: L("场景加载失败", "Scene failed to load"),
      unsupported_capability: L("宿主能力不足", "Unsupported capability"), unverified_view: L("视图尚未确认", "View not verified"),
      context_lost_timeout: L("GPU 上下文丢失，已回退兼容模式", "GPU context lost; fell back"), resume_refused: L("后端拒绝恢复，已重挂", "Backend refused resume; remounted"),
      update_refused: L("后端拒绝热迁移，已重挂", "Backend refused hot-update; remounted"), interaction_suspend_failed: L("交互挂起失败，已重挂", "Interaction suspend failed; remounted"),
      host_changed: L("宿主视图已切换", "Host view changed"), host_unavailable: L("宿主视图暂不可用", "Host view unavailable"),
      invalid_config: L("配置无效，已回退默认", "Invalid config; defaults restored"), lease_release_failed: L("前景释放失败，已重挂", "Foreground release failed; remounted"),
      revision_conflict: L("配置版本冲突，已重载", "Config revision conflict; reloaded"), superseded: L("被新配置取代", "Superseded by newer config"),
      revoked: L("场景被重置", "Scene reset") };
    note.textContent = !info || !info.requested ? L("运行状态暂不可用", "Runtime status unavailable") :
      L("已选择：", "Selected: ") + (info.requested === "snowtale" ? "SnowTale" : info.requested) + L(" · 当前：", " · Active: ") + (info.effective ? "SnowTale" : L("未运行", "Inactive")) +
      L(" · 减少动效：", " · Reduced motion: ") +
      (info.reduceMotion === true ? L("开（静态画面）", "On (still scene)") : info.reduceMotion === false ? L("关", "Off") : unknown) +
      L(" · 外部主题：", " · External theme: ") + (Object.prototype.hasOwnProperty.call(external, info.external) ? external[info.external] : unknown) +
      (Object.prototype.hasOwnProperty.call(reasons, info.reason) ? " · " + reasons[info.reason] : "");
    if (info && Number.isSafeInteger(info.generation)) note.textContent += L(" · 加载代次：", " · Generation: ") + info.generation;
    if (info && info.capabilities) {
      function support(value) { return value === true ? L("支持", "Supported") : value === false ? L("不可用", "Unavailable") : unknown; }
      note.textContent += L(" · 音频：", " · Audio: ") + support(info.capabilities.audio);
    }
    var last = info && (info.liveBudget || info.lastBudget);
    function count(value) { return Number.isSafeInteger(value) && value >= 0; }
    budget.textContent = last && [last.regions, last.particles, last.pixels].every(count) ? (info.liveBudget ? L("当前场景：", "Current scene: ") : L("上次绘制：", "Last render: ")) + last.regions + L(" 个区域，", " regions, ") + last.particles +
      L(" 个粒子，", " particles, ") + last.pixels + L(" 个画布像素", " backing pixels") : L("暂无场景绘制记录", "No scene rendered yet");
    if (last && count(last.frames) && count(last.objects)) budget.textContent += L(" · 绘制帧数：", " · Frames drawn: ") + last.frames + L(" · 场景对象：", " · Objects: ") + last.objects;
    /* 画面已精简要看得见（H04「允许的降级有标识」）；帧时、上传字节、实际 GL 版本等明细只在调试模式暴露。 */
    if (last && Number.isSafeInteger(last.qualityTier) && last.qualityTier > 0) {
      var simplified = [L("全量", "full"), L("飞屑已关", "debris off"), L("飞屑与近雪已关", "debris and near snow off"), L("已改用简化材质", "simplified material")][last.qualityTier];
      if (simplified) budget.textContent += L(" · 画面已精简：", " · Scene simplified: ") + simplified +
        (last.qualityReason === "policy_balanced" ? L("（平衡模式）", " (balanced mode)") : L("（帧时连续超预算，自动降级）", " (frame budget exceeded, automatic)"));
    }
    /* 雪花绘制路径的回退同样要看得见（H04）：实例化用不了时说明原因（不是 WebGL2、着色器预编译未通过等）。 */
    if (last && last.flakePathFallback) {
      var fallbacks = { "fx-no-instanced-quad": L("FX 不支持实例化", "FX lacks instancing"), "no-gl": L("拿不到图形上下文", "no GL context"), "not-webgl2": L("不是 WebGL2", "not WebGL2") };
      var why = Object.prototype.hasOwnProperty.call(fallbacks, last.flakePathFallback) ? fallbacks[last.flakePathFallback]
        : /^glsl:/.test(String(last.flakePathFallback)) ? L("着色器预编译未通过", "shader pre-compile failed") : String(last.flakePathFallback);
      budget.textContent += L(" · 雪花改用普通绘制（", " · Snowflakes use plain batching (") + why + L("）", ")");
    }
  }
  function sync() {
    if (!opened || !draft) return;
    /* F15-b：推荐高亮只是提示（浅色外观推「冬日晨光」、其余推「静夜微雪」＝默认设置本身），不写草稿；
     * appearance 由调用方经 opts.appearance 传入（未传按深色处理）。有选中的预设时推荐高亮让位（免得两枚同亮）。 */
    var recommended = opts.appearance === "light" ? "morning-light" : "quiet-night";
    syncActivePreset();
    slot.querySelectorAll("[data-theme-preset]").forEach(function (button) {
      var id = button.getAttribute("data-theme-preset");
      if (activePreset) {
        if (id === activePreset.id) button.setAttribute("data-preset-active", ""); else button.removeAttribute("data-preset-active");
        button.removeAttribute("data-preset-recommended");
      } else {
        button.removeAttribute("data-preset-active");
        if (id === recommended) button.setAttribute("data-preset-recommended", "");
        else button.removeAttribute("data-preset-recommended");
      }
    });
    slot.querySelectorAll("[data-theme-field]").forEach(function (input) {
      var key = input.getAttribute("data-theme-field"), value = key === "quality" ? quality : draft[key];
      if (value === undefined) return;
      if (input.getAttribute("type") === "radio") input.checked = value === input.value;
      else if (input.getAttribute("type") === "checkbox") input.checked = value === true;
      else input.value = String(key === "density" ? densitySliderValue(value) : value);
      if (input.getAttribute("type") === "range") input.setAttribute("aria-valuetext", valueText(key, typeof value === "number" ? value : draft[key]));
      var output = slot.querySelector('[data-theme-value="' + key + '"]');
      if (output) output.textContent = input.getAttribute("type") === "range" ? valueText(key, typeof value === "number" ? value : draft[key]) : String(value);
      var reason = slot.querySelector('[data-theme-reason="' + key + '"]');
      var dependency = dependencyOf(key, draft);
      input.disabled = !!dependency;
      if (reason) reason.textContent = dependency;
    });
    /* RaxBox 2.1：手动修正说明只在情景（非 legacy）时显示——legacy＝滑杆完全生效，无需说明。 */
    var wxNote = slot.querySelector("[data-theme-weather-note]");
    if (wxNote) wxNote.hidden = !draft || draft.weatherScene === "legacy";
    renderStats();
    renderDiagnostics();
    var status = slot.querySelector("[data-theme-form-status]");
    if (status) status.textContent = contract.validateSettings(draft) ? L("有未保存的更改会随面板关闭应用到配置。", "Unsaved changes are applied to the config when the panel closes.") :
      L("草稿无效，已暂停应用。", "Invalid draft; applying is paused.");
  }
  function edit(input) {
    if (!draft) return;
    var key = input.getAttribute("data-theme-field"), value = input.getAttribute("type") === "checkbox" ? !!input.checked : input.value;
    if (numeric.indexOf(key) >= 0) value = Number(value);
    if (key === "quality") quality = value;
    else if (Object.prototype.hasOwnProperty.call(draft, key)) draft[key] = value;
    else return;
    emitEdit();
    sync();
  }
  function click(event) {
    /* F15-b：预设按钮——合并进当前草稿（只写预设给出的、草稿里实际存在的键），走既有 emitEdit()；
     * 其余字段保留用户现值，草稿语义不变（不持久化预设、不改 schema）。 */
    var presetButton = event.target && event.target.closest ? event.target.closest("[data-theme-preset]") : null;
    if (presetButton && slot.contains(presetButton) && draft) {
      var preset = zuThemeSettingsPresets()[presetButton.getAttribute("data-theme-preset")];
      if (preset) {
        Object.keys(preset.values).forEach(function (key) {
          if (Object.prototype.hasOwnProperty.call(draft, key)) draft[key] = preset.values[key];
        });
        activePreset = { id: presetButton.getAttribute("data-theme-preset"), sig: JSON.stringify(draft) };
        emitEdit();
        sync();
      }
      return;
    }
    var target = event.target && event.target.closest ? event.target.closest("[data-theme-action]") : null;
    if (!target || !slot.contains(target) || target.disabled) return;
    var action = target.getAttribute("data-theme-action");
    if (action === "stats-clear" || action === "stats-confirm") {
      var confirmButton = slot.querySelector('[data-theme-action="stats-confirm"]');
      if (!confirmButton) return;
      if (action === "stats-clear") { pendingConfirm = !pendingConfirm; confirmButton.hidden = !pendingConfirm; return; }
      if (!confirmButton.hidden) { pendingConfirm = false; confirmButton.hidden = true; if (typeof opts.statsClear === "function") opts.statsClear(); }
      return;
    }
    if (action === "reset") { activePreset = null; draft = contract.defaults(); emitEdit(); sync(); }
  }
  function paintPreviews() {
    var thumbnail = slot.querySelector("[data-theme-snow-thumbnail]");
    if (thumbnail) { try { zuThemePaintSnowThumbnail(thumbnail); } catch (error) { thumbnail.hidden = true; } }
    slot.querySelectorAll("[data-theme-plow]").forEach(function (canvas) {
      try {
        var ctx = canvas.getContext("2d");
        ctx.setTransform(2, 0, 0, 2, 44, 60);
        zuThemePaintPlow(ctx, canvas.getAttribute("data-theme-plow"));
      } catch (error) { /* The labelled radio remains usable without canvas. */ }
    });
  }
  function changeHandler(event) {
    var target = event.target;
    if (!target || target.disabled || !slot.contains(target)) return;
    if (target.getAttribute("type") === "radio" && (!target.checked || event.type === "input")) return;
    if (target.hasAttribute("data-theme-field")) edit(target);
  }
  function inputHandler(event) {
    var target = event.target;
    if (!target || target.disabled || !slot.contains(target)) return;
    if (target.hasAttribute("data-theme-field")) edit(target);
  }
  function bind() {
    slot.addEventListener("click", click);
    slot.addEventListener("change", changeHandler);
    slot.addEventListener("input", inputHandler);
  }
  function unbind() {
    slot.removeEventListener("click", click);
    slot.removeEventListener("change", changeHandler);
    slot.removeEventListener("input", inputHandler);
  }
  /* W3 回归（sfo-06 弹框 slot 会话级失效）：表单子树可能被宿主/Core 在隐藏期清空或整槽换新，而 Core
   * 恢复时不重发 ui——包侧自愈：open 期间观察 slot（childList＋subtree）并挂恢复边沿；隐藏期回调只记
   * dirty（零 DOM 工作、零定时器，IF-R2.0 §5 零自唤醒），恢复可见（或可见期被清）恰触发一次 onFormLost
   * 受控重建。观察器不撤销、恢复即重臂（slotDirty 复位，从干净态继续盯）；不用恢复后轮询。 */
  var slotWatcher = null, slotDirty = false, visibilityBound = null;
  function ownerDoc() {
    try { return slot.ownerDocument || (typeof document !== "undefined" ? document : null); } catch (e) { return null; }
  }
  function formIntact() {
    try { return slot.isConnected === true && !!slot.querySelector(".zu-theme-form"); } catch (e) { return false; }
  }
  function formLost() {
    if (!opened || typeof opts.onFormLost !== "function") return;
    try { opts.onFormLost(); } catch (e) { }
  }
  function onVisibleEdge() {
    if (!opened) return;
    var d = ownerDoc();
    if (!d || d.visibilityState !== "visible") return;
    if (!slotDirty && formIntact()) return;
    slotDirty = false;   /* 重臂：消费掉隐藏期记账，继续盯后续循环 */
    if (!formIntact()) formLost();
  }
  function onSlotMutation() {
    if (!opened) return;
    var d = ownerDoc();
    if (!d || d.visibilityState !== "visible") { slotDirty = true; return; }   /* 隐藏期零 DOM 工作 */
    if (!formIntact()) formLost();
  }
  function bindWatchers() {
    var d = ownerDoc();
    if (d && typeof d.addEventListener === "function" && !visibilityBound) {
      try { d.addEventListener("visibilitychange", onVisibleEdge, false); visibilityBound = d; } catch (e) { }
    }
    if (!slotWatcher && typeof window !== "undefined" && typeof window.MutationObserver === "function") {
      try { slotWatcher = new window.MutationObserver(onSlotMutation); slotWatcher.observe(slot, { childList: true, subtree: true }); } catch (e) { slotWatcher = null; }
    }
    slotDirty = false;
  }
  function unbindWatchers() {
    if (visibilityBound) { var d = visibilityBound; visibilityBound = null; try { d.removeEventListener("visibilitychange", onVisibleEdge, false); } catch (e) { } }
    if (slotWatcher) { try { slotWatcher.disconnect(); } catch (e) { } slotWatcher = null; }
    slotDirty = false;
  }
  /* 受控重绘：子树被清而弹框仍开着时按当前草稿原样重建一次 DOM。不重置 draft／quality／stats／
   * activePreset（那是 open 的载荷语义，会丢用户未保存改动）；确认态随子树一并复位（§8.3 口径）。 */
  function repaint() {
    if (!opened || !draft) return false;
    try { slot.innerHTML = zuThemeSettingsHtml(L); } catch (e) { return false; }
    pendingConfirm = false;
    paintPreviews();
    sync();
    return true;
  }
  function open(payload) {
    draft = payload && payload.settings && contract.validateSettings(payload.settings) ? copy(payload.settings) : contract.defaults();
    quality = payload && payload.runtime && payload.runtime.quality ? payload.runtime.quality : "adaptive";
    stats = payload && payload.stats ? payload.stats : null;
    activePreset = null;
    if (!opened) { opened = true; bind(); bindWatchers(); }
    slot.innerHTML = zuThemeSettingsHtml(L);
    paintPreviews();
    sync();
    return true;
  }
  function close() {
    if (opened) unbind();
    unbindWatchers();
    opened = false; draft = null; stats = null; pendingConfirm = false; activePreset = null;
    try { slot.innerHTML = ""; } catch (e) { }
  }
  return { open: open, close: close, refresh: function (payload) { return open(payload); }, sync: sync, repaint: repaint,
    stats: function (view) { stats = view; renderStats(); } };
}
