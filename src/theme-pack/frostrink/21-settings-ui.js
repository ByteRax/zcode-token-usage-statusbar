/* FrostRink settings UI (spec §9.2 ui / §9.3).
 * Styles are strictly scoped under .zu-theme-form and injected into the Core-provided
 * [data-theme-settings-slot], leaving cleanly on close. Never reuses Core hooks
 * ([data-theme-status], .zu-theme-actions). */
function zuFrostRinkSettingsCss() {
  var selBg = 'url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'12\' height=\'12\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'%239aa3b2\' stroke-width=\'2\' stroke-linecap=\'round\' stroke-linejoin=\'round\'%3E%3Cpath d=\'m6 9 6 6 6-6\'/%3E%3C/svg%3E")';
  return '<style>' +
    '.zu-theme-form{container:zu-form/inline-size;font-size:var(--zu-ui-fs-caption,calc(var(--ui-font-size,14px) - 1px));line-height:1.45;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}' +
    '.zu-theme-form [hidden]{display:none!important}' +
    '.zu-theme-form .zu-theme-section{margin:14px 0 6px;padding:12px 0 0;border-top:1px solid var(--theme-line);font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:600;line-height:1.4;letter-spacing:0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5))}' +
    '.zu-theme-form .zu-theme-section:first-child{margin-top:2px;padding-top:0;border-top:0}' +
    '.zu-theme-form .zu-theme-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 20px}' +
    '.zu-theme-form .zu-theme-grid>label{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;margin:0;padding:7px 0;min-width:0;font-size:var(--zu-ui-fs-caption,calc(var(--ui-font-size,14px) - 1px))}' +
    '.zu-theme-form .zu-theme-grid>label>span:first-child{flex:0 0 auto;padding-top:0;font-weight:500;white-space:nowrap}' +
    '.zu-theme-form .zu-theme-grid>label>input[type=range]{flex:1 1 0;min-width:0;accent-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));cursor:pointer}' +
    '.zu-theme-form .zu-theme-grid>label>output{flex:0 0 auto;min-width:4.5ch;text-align:right;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5));font-variant-numeric:tabular-nums;white-space:nowrap}' +
    '.zu-theme-form .zu-theme-grid>label>input[type=checkbox]{margin-left:auto}' +
    '.zu-theme-form .zu-theme-grid>label>select{flex:0 1 auto;min-width:0;max-width:100%;margin-left:auto;box-sizing:border-box;padding:4px 26px 4px 10px;border:1px solid var(--theme-line);border-radius:6px;background:var(--zu-ui-c-input,var(--color-input,transparent)) ' + selBg + ' no-repeat right 9px center;color:var(--zu-ui-c-text,var(--color-foreground,inherit));font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));line-height:1.35;appearance:none;-webkit-appearance:none;cursor:pointer}' +
    '.zu-theme-form .zu-theme-grid>label>select:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c7ff)));outline-offset:1px}' +
    '.zu-theme-form .zu-fr-scenes{display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));gap:8px;border:0;padding:2px 0 4px;margin:0}' +
    '.zu-theme-form .zu-fr-scenes>legend{padding:0;margin:0 0 8px;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:500;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}' +
    '.zu-theme-form .zu-fr-scenes>label{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:9px 6px;margin:0;border:1px solid var(--theme-line);border-radius:8px;cursor:pointer;text-align:center;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:500;line-height:1.35;transition:border-color .12s,background-color .12s}' +
    '.zu-theme-form .zu-fr-scenes>label>span{flex:0 0 auto;padding-top:0;white-space:nowrap}' +
    '.zu-theme-form .zu-fr-scenes>label:has(:checked){border-color:var(--theme-accent);background:color-mix(in srgb,var(--theme-accent) 10%,transparent)}' +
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
    '@container zu-form (max-width:519px){.zu-theme-form .zu-theme-grid,.zu-theme-form .zu-fr-scenes,.zu-theme-form .zu-theme-cards{grid-template-columns:minmax(0,1fr)}}' +
    '</style>';
}

function zuFrostRinkSettingsHtml(L) {
  return zuFrostRinkSettingsCss() + '<div class="zu-theme-form">' +
    '<p class="cap zu-theme-section">' + L("待机动画场景", "Idle scene") + '</p>' +
    '<fieldset class="zu-fr-scenes"><legend>' + L("选择冰面小动画", "Choose ice animation") + '</legend>' +
    '<label><input type="radio" name="zu-fr-scene" data-theme-field="scene" value="hockey" /><span>' + L("像素冰球赛", "Ice Hockey") + '</span></label>' +
    '<label><input type="radio" name="zu-fr-scene" data-theme-field="scene" value="fishing" /><span>' + L("冰上垂钓", "Ice Fishing") + '</span></label>' +
    '<label><input type="radio" name="zu-fr-scene" data-theme-field="scene" value="kite" /><span>' + L("冬日放风筝", "Winter Kites") + '</span></label>' +
    '<label><input type="radio" name="zu-fr-scene" data-theme-field="scene" value="skating" /><span>' + L("花样滑冰", "Figure Skating") + '</span></label>' +
    '<label><input type="radio" name="zu-fr-scene" data-theme-field="scene" value="curling" /><span>' + L("冰壶对决", "Pond Curling") + '</span></label>' +
    '<label><input type="radio" name="zu-fr-scene" data-theme-field="scene" value="penguins" /><span>' + L("企鹅滑冰", "Penguins") + '</span></label>' +
    '<label><input type="radio" name="zu-fr-scene" data-theme-field="scene" value="random" /><span>' + L("随机轮换", "Random") + '</span></label>' +
    '</fieldset>' +
    '<p class="cap zu-theme-section">' + L("冰霜外观与触发", "Frost look & trigger") + '</p>' +
    '<div class="zu-theme-grid">' +
    '<label class="zu-settings-row zu-row-select"><span>' + L("闲置触发时间", "Idle delay") + '</span><select data-theme-field="idleSeconds">' +
    '<option value="10">' + L("10 秒", "10s") + '</option><option value="30">' + L("30 秒", "30s") + '</option>' +
    '<option value="60">' + L("1 分钟", "1m") + '</option><option value="180">' + L("3 分钟", "3m") + '</option></select></label>' +
    '<label class="zu-settings-row zu-row-checkbox"><span>' + L("仅输入框为空时结霜", "Only when input is empty") + '</span><input type="checkbox" data-theme-field="onlyWhenEmpty" /></label>' +
    '<label class="zu-settings-row zu-row-range"><span>' + L("结霜不透明度", "Frost opacity") + '</span><input type="range" data-theme-field="frostOpacity" min="0.35" max="0.95" step="0.05" /><output data-theme-value="frostOpacity"></output></label>' +
    '<label class="zu-settings-row zu-row-range"><span>' + L("毛玻璃模糊度", "Frost blur") + '</span><input type="range" data-theme-field="blurPx" min="0" max="10" step="1" /><output data-theme-value="blurPx"></output></label>' +
    '<label class="zu-settings-row zu-row-select"><span>' + L("像素颗粒度", "Pixel scale") + '</span><select data-theme-field="pixelScale">' +
    '<option value="2">' + L("复古像素 (2×)", "Retro (2x)") + '</option><option value="1">' + L("细腻像素 (1×)", "Crisp (1x)") + '</option></select></label>' +
    '<label class="zu-settings-row zu-row-checkbox"><span>' + L("边缘霜花与冰裂纹", "Frost crystals & cracks") + '</span><input type="checkbox" data-theme-field="frostCracks" /></label>' +
    '</div>' +
    '<div class="zu-theme-cards">' +
    '<section class="zu-theme-card"><h4>' + L("运行状态", "Runtime status") + '</h4><p data-theme-diagnostics></p></section>' +
    '<section class="zu-theme-card"><h4>' + L("今日待机统计", "Idle statistics") + '</h4><p data-theme-stats role="status"></p><button type="button" data-theme-action="stats-clear">' + L("清空统计", "Clear statistics") + '</button></section>' +
    '</div>' +
    '<button type="button" data-theme-action="stats-confirm" hidden>' + L("确认清空今日和累计统计", "Confirm clearing today and all-time counts") + '</button>' +
    '<div class="zu-theme-form-foot"><p class="pnote" data-theme-form-status role="status" aria-live="polite"></p>' +
    '<button type="button" data-theme-action="reset">' + L("恢复默认草稿", "Reset draft") + '</button></div></div>';
}

function zuFrostRinkCreateSettingsUi(opts) {
  var slot = opts.slot, post = opts.post, contract = opts.contract, L = opts.L || function (zh) { return zh; };
  var statusOf = typeof opts.status === "function" ? opts.status : function () { return null; };
  var opened = false, draft = null, quality = "adaptive", stats = null, pendingConfirm = false;
  var numeric = ["idleSeconds", "frostOpacity", "blurPx", "pixelScale"];

  function copy(v) { return JSON.parse(JSON.stringify(v)); }
  function emitEdit() {
    if (typeof post !== "function") return;
    if (draft.pixelScale !== 1 && draft.pixelScale !== 2) draft.pixelScale = 2;
    post("edit", { settings: copy(draft), runtime: { quality: "adaptive" }, valid: contract.validateSettings(draft) === true });
  }
  function valueText(key, value) {
    if (key === "frostOpacity") return Math.round(Number(value) * 100) + "%";
    if (key === "blurPx") return value + "px";
    return String(value);
  }
  function renderStats() {
    var node = slot.querySelector("[data-theme-stats]");
    if (!node) return;
    function summary(v) {
      return L("结霜 ", "Freezes ") + (v.freezeCount || 0) + L("，进球 ", ", goals ") + (v.goalsScored || 0) + L("，融冰 ", ", thaws ") + (v.thawCount || 0);
    }
    if (!stats || !stats.today || !stats.total) { node.textContent = L("统计不可用", "Statistics unavailable"); return; }
    node.textContent = L("今日：", "Today: ") + summary(stats.today) + L("。累计：", ". All time: ") + summary(stats.total);
  }
  function renderDiagnostics() {
    var node = slot.querySelector("[data-theme-diagnostics]");
    if (!node) return;
    var info = null;
    try { info = statusOf(); } catch (e) { }
    if (!info) { node.textContent = L("运行状态暂不可用", "Runtime status unavailable"); return; }
    var sceneLabel = info.scene === "kite" ? L("冬日放风筝", "Winter Kites")
      : info.scene === "fishing" ? L("冰上垂钓", "Ice Fishing")
      : info.scene === "skating" ? L("花样滑冰", "Figure Skating")
      : info.scene === "curling" ? L("冰壶对决", "Pond Curling")
      : info.scene === "penguins" ? L("企鹅滑冰", "Penguins")
      : L("像素冰球赛", "Pixel Ice Hockey");
    node.textContent = L("场景：", "Scene: ") + sceneLabel +
      L(" · 状态：", " · State: ") + (info.effective ? L("已结霜运行中", "Frozen & playing") : L("待机等待中", "Waiting for idle")) +
      L(" · 绘制帧数：", " · Frames: ") + (info.frames || 0);
  }
  function sync() {
    if (!opened || !draft) return;
    slot.querySelectorAll("[data-theme-field]").forEach(function (input) {
      var key = input.getAttribute("data-theme-field"), value = key === "quality" ? quality : draft[key];
      if (value === undefined) return;
      if (input.getAttribute("type") === "radio") input.checked = String(value) === input.value;
      else if (input.getAttribute("type") === "checkbox") input.checked = value === true;
      else input.value = String(value);
      var out = slot.querySelector('[data-theme-value="' + key + '"]');
      if (out) out.textContent = valueText(key, value);
    });
    renderStats();
    renderDiagnostics();
    var status = slot.querySelector("[data-theme-form-status]");
    if (status) status.textContent = contract.validateSettings(draft)
      ? L("有未保存的更改会随面板关闭应用到配置。", "Unsaved changes are applied when the panel closes.")
      : L("草稿无效，已暂停应用。", "Invalid draft; applying is paused.");
  }
  function edit(input) {
    if (!draft) return;
    var key = input.getAttribute("data-theme-field");
    var value = input.getAttribute("type") === "checkbox" ? !!input.checked : input.value;
    if (numeric.indexOf(key) >= 0) value = Number(value);
    if (key === "quality") quality = value;
    else if (Object.prototype.hasOwnProperty.call(draft, key)) draft[key] = value;
    else return;
    emitEdit();
    sync();
  }
  function click(event) {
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
    if (action === "reset") {
      pendingConfirm = false;
      var cb = slot.querySelector('[data-theme-action="stats-confirm"]');
      if (cb) cb.hidden = true;
      draft = contract.defaults();
      emitEdit();
      sync();
    }
  }
  function changeHandler(event) {
    var target = event.target;
    if (!target || target.disabled || !slot.contains(target)) return;
    if (target.getAttribute("type") === "radio" && (!target.checked || event.type === "input")) return;
    if (target.hasAttribute("data-theme-field")) edit(target);
  }
  function bind() {
    slot.addEventListener("click", click);
    slot.addEventListener("change", changeHandler);
    slot.addEventListener("input", changeHandler);
  }
  function unbind() {
    slot.removeEventListener("click", click);
    slot.removeEventListener("change", changeHandler);
    slot.removeEventListener("input", changeHandler);
  }
  function open(payload) {
    draft = payload && payload.settings && contract.validateSettings(payload.settings) ? copy(payload.settings) : contract.defaults();
    quality = payload && payload.runtime && payload.runtime.quality ? payload.runtime.quality : "adaptive";
    stats = payload && payload.stats ? payload.stats : null;
    pendingConfirm = false;
    if (!opened) { opened = true; bind(); }
    slot.innerHTML = zuFrostRinkSettingsHtml(L);
    sync();
    return true;
  }
  function close() {
    if (opened) unbind();
    opened = false; draft = null; stats = null; pendingConfirm = false;
    try { slot.innerHTML = ""; } catch (e) { }
  }
  return { open: open, close: close, refresh: function (p) { return open(p); }, sync: sync, stats: function (v) { stats = v; renderStats(); } };
}
