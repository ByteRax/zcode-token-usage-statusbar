/* Obsidian theme customize dialog UI (clean-room MIT).
 * Strictly scoped under .zu-theme-form inside [data-theme-settings-slot]. */
function zuObsidianSettingsCss() {
  var selBg = 'url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'12\' height=\'12\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'%239aa3b2\' stroke-width=\'2\' stroke-linecap=\'round\' stroke-linejoin=\'round\'%3E%3Cpath d=\'m6 9 6 6 6-6\'/%3E%3C/svg%3E")';
  return "<style>" +
    ".zu-theme-form{container:zu-form/inline-size;font-size:var(--zu-ui-fs-caption,calc(var(--ui-font-size,14px) - 1px));line-height:1.45;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
    ".zu-theme-form [hidden]{display:none!important}" +
    ".zu-theme-form .zu-theme-section{margin:14px 0 6px;padding:12px 0 0;border-top:1px solid var(--theme-line);font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:600;line-height:1.4;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5))}" +
    ".zu-theme-form .zu-theme-section:first-child{margin-top:2px;padding-top:0;border-top:0}" +
    ".zu-theme-form .zu-obs-palettes{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;border:0;padding:2px 0 4px;margin:0}" +
    ".zu-theme-form .zu-obs-palettes>legend{padding:0;margin:0 0 8px;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:500;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
    ".zu-theme-form .zu-obs-palettes>label{display:flex;flex-direction:column;align-items:center;gap:6px;padding:8px 6px;margin:0;border:1px solid var(--theme-line);border-radius:8px;cursor:pointer;text-align:center;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:500}" +
    ".zu-theme-form .zu-obs-palettes>label:has(:checked){border-color:var(--theme-accent);background:color-mix(in srgb,var(--theme-accent) 12%,transparent)}" +
    ".zu-theme-form .zu-obs-swatch{width:100%;height:18px;border-radius:5px;border:1px solid rgba(128,128,128,.28)}" +
    ".zu-theme-form .zu-obs-swatch-obsidian{background:linear-gradient(120deg,#090a0d 45%,#669df6 100%)}" +
    ".zu-theme-form .zu-obs-swatch-warm{background:linear-gradient(120deg,#151412 45%,#e08a58 100%)}" +
    ".zu-theme-form .zu-obs-swatch-crystal{background:linear-gradient(120deg,#f4f7fc 45%,#2563eb 100%)}" +
    ".zu-theme-form .zu-obs-swatch-alabaster{background:linear-gradient(120deg,#f7f4ee 45%,#c25934 100%)}" +
    ".zu-theme-form .zu-theme-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 20px}" +
    ".zu-theme-form .zu-theme-grid>label{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;margin:0;padding:7px 0;min-width:0;font-size:var(--zu-ui-fs-caption,calc(var(--ui-font-size,14px) - 1px))}" +
    ".zu-theme-form .zu-theme-grid>label>span:first-child{flex:0 0 auto;font-weight:500;white-space:nowrap}" +
    ".zu-theme-form .zu-theme-grid>label>input[type=range]{flex:1 1 0;min-width:0;accent-color:var(--zu-ui-c-accent,var(--color-brand,#669df6));cursor:pointer}" +
    ".zu-theme-form .zu-theme-grid>label>output{flex:0 0 auto;min-width:4.5ch;text-align:right;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5));font-variant-numeric:tabular-nums}" +
    ".zu-theme-form .zu-theme-grid>label>input[type=checkbox]{margin-left:auto}" +
    ".zu-theme-form .zu-theme-grid>label>select{flex:0 1 auto;min-width:0;max-width:100%;margin-left:auto;box-sizing:border-box;padding:4px 26px 4px 10px;border:1px solid var(--theme-line);border-radius:6px;background:var(--zu-ui-c-input,var(--color-input,transparent)) " + selBg + " no-repeat right 9px center;color:var(--zu-ui-c-text,var(--color-foreground,inherit));font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));appearance:none;-webkit-appearance:none;cursor:pointer}" +
    ".zu-theme-form .zu-theme-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:12px 0 0}" +
    ".zu-theme-form .zu-theme-card{display:flex;flex-direction:column;align-items:flex-start;gap:6px;min-width:0;margin:0;padding:10px 12px;border:1px solid var(--theme-line);border-radius:8px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.025)));font-weight:400}" +
    ".zu-theme-form .zu-theme-card h4{margin:0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:600;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
    ".zu-theme-form .zu-theme-card p{margin:0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));line-height:1.5;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5))}" +
    ".zu-theme-form button{min-height:28px;padding:4px 10px;border:1px solid var(--theme-line);border-radius:6px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:500;cursor:pointer;white-space:nowrap}" +
    ".zu-theme-form .zu-theme-form-foot{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 12px;margin:12px 0 0;padding:10px 0 2px;border-top:1px solid var(--theme-line)}" +
    ".zu-theme-form .zu-theme-form-foot>[data-theme-form-status]{flex:1 1 180px;margin:0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5))}" +
    "@container zu-form (max-width:519px){.zu-theme-form .zu-theme-grid,.zu-theme-form .zu-obs-palettes,.zu-theme-form .zu-theme-cards{grid-template-columns:minmax(0,1fr)}}" +
    "</style>";
}

function zuObsidianSettingsHtml(L) {
  return zuObsidianSettingsCss() + '<div class="zu-theme-form">' +
    '<p class="cap zu-theme-section">' + L("经典四套配色", "Classic palettes") + "</p>" +
    '<fieldset class="zu-obs-palettes"><legend>' + L("选择主题色板", "Choose palette") + "</legend>" +
    '<label><input type="radio" name="zu-obs-palette" data-theme-field="palette" value="obsidian" /><span class="zu-obs-swatch zu-obs-swatch-obsidian"></span><span>' + L("深空黑曜", "Obsidian") + "</span></label>" +
    '<label><input type="radio" name="zu-obs-palette" data-theme-field="palette" value="warm" /><span class="zu-obs-swatch zu-obs-swatch-warm"></span><span>' + L("暖炭玄岩", "Warm") + "</span></label>" +
    '<label><input type="radio" name="zu-obs-palette" data-theme-field="palette" value="crystal" /><span class="zu-obs-swatch zu-obs-swatch-crystal"></span><span>' + L("白昼冷晶", "Crystal") + "</span></label>" +
    '<label><input type="radio" name="zu-obs-palette" data-theme-field="palette" value="alabaster" /><span class="zu-obs-swatch zu-obs-swatch-alabaster"></span><span>' + L("暖白画册", "Alabaster") + "</span></label>" +
    "</fieldset>" +
    '<p class="cap zu-theme-section">' + L("模块开关", "Effect toggles") + "</p>" +
    '<div class="zu-theme-grid">' +
    '<label><span>' + L("Classic Obsidian 配色", "Classic Obsidian palette") + '</span><input type="checkbox" data-theme-field="enablePalette" /></label>' +
    '<label><span>' + L("输入框悬停彩虹光边", "Input hover rainbow rim") + '</span><input type="checkbox" data-theme-field="enableRim" /></label>' +
    '<label><span>' + L("首页边缘流光", "Home edge horizon glow") + '</span><input type="checkbox" data-theme-field="enableHorizon" /></label>' +
    '<label><span>' + L("对话区波纹", "Chat wave ripple") + '</span><input type="checkbox" data-theme-field="enableRipple" /></label>' +
    '<label><span>' + L("打字共振水波", "Typing key ripples") + '</span><input type="checkbox" data-theme-field="enableTypingRipple" /></label>' +
    '<label><span>' + L("底光同频冲击", "Horizon ripple pulse") + '</span><input type="checkbox" data-theme-field="enableHorizonPulse" /></label>' +
    '<label><span>' + L("提交回弹", "Submit kick") + '</span><input type="checkbox" data-theme-field="enableSubmitKick" /></label>' +
    "</div>" +
    '<p class="cap zu-theme-section">' + L("外观微调", "Appearance tuning") + "</p>" +
    '<div class="zu-theme-grid">' +
    '<label><span>' + L("跟随宿主明暗", "Follow host light/dark") + '</span><input type="checkbox" data-theme-field="followHostAppearance" /></label>' +
    '<p class="pnote" style="grid-column:1/-1;margin:0 0 4px">' + L("开启时深浅色板会随宿主明暗自动切换；想固定使用白昼冷晶或暖白画册，请先取消勾选。", "When enabled, dark/light palettes follow the host appearance automatically. Uncheck to lock Crystal or Alabaster.") + "</p>" +
    '<label><span>' + L("强调色", "Accent tone") + '</span><select data-theme-field="accent">' +
    '<option value="follow">' + L("跟随色板", "Follow palette") + '</option><option value="cobalt">' + L("钴蓝", "Cobalt") + "</option>" +
    '<option value="iris">' + L("鸢尾紫", "Iris") + '</option><option value="amber">' + L("琥珀金", "Amber") + "</option>" +
    '<option value="mono">' + L("纯银单色", "Mono") + "</option></select></label>" +
    '<label><span>' + L("材质背景", "Surface mode") + '</span><select data-theme-field="surfaceMode">' +
    '<option value="translucent">' + L("半透毛玻璃", "Translucent") + '</option><option value="solid">' + L("实色黑曜", "Solid") + "</option></select></label>" +
    '<label><span>' + L("圆角风格", "Corners") + '</span><select data-theme-field="corners">' +
    '<option value="native">' + L("跟随宿主", "Native") + '</option><option value="sharp">' + L("利落", "Sharp") + "</option>" +
    '<option value="balanced">' + L("均衡", "Balanced") + '</option><option value="soft">' + L("柔和", "Soft") + "</option></select></label>" +
    '<label><span>' + L("光效浓度", "Ambient intensity") + '</span><input type="range" data-theme-field="ambientIntensity" min="0" max="1" step="0.05" /><output data-theme-value="ambientIntensity"></output></label>' +
    '<label><span>' + L("波纹密度", "Ripple density") + '</span><select data-theme-field="rippleDensity">' +
    '<option value="subtle">' + L("细腻", "Subtle") + '</option><option value="medium">' + L("适中", "Medium") + "</option>" +
    '<option value="full">' + L("浓郁", "Full") + "</option></select></label>" +
    "</div>" +
    '<div class="zu-theme-cards">' +
    '<section class="zu-theme-card"><h4>' + L("运行状态", "Runtime status") + '</h4><p data-theme-diagnostics></p></section>' +
    '<section class="zu-theme-card"><h4>' + L("交互统计", "Interaction stats") + '</h4><p data-theme-stats role="status"></p></section>' +
    "</div>" +
    '<div class="zu-theme-form-foot"><p class="pnote" data-theme-form-status role="status" aria-live="polite"></p>' +
    '<button type="button" data-theme-action="reset">' + L("恢复默认草稿", "Reset draft") + "</button></div></div>";
}

function zuObsidianCreateSettingsUi(opts) {
  var slot = opts.slot, post = opts.post, contract = opts.contract, L = opts.L || function (zh) { return zh; };
  var statusOf = typeof opts.status === "function" ? opts.status : function () { return null; };
  var onPreview = typeof opts.onPreview === "function" ? opts.onPreview : null;
  var opened = false, draft = null, runtime = { quality: "adaptive" }, stats = null;

  function copy(v) { return JSON.parse(JSON.stringify(v)); }
  function emitEdit() {
    if (onPreview && draft && contract.validateSettings(draft)) {
      try { onPreview(copy(draft), copy(runtime)); } catch (e) { }
    }
    if (typeof post !== "function" || !draft) return;
    post("edit", { settings: copy(draft), runtime: copy(runtime), valid: contract.validateSettings(draft) === true });
  }
  function renderDiagnostics() {
    var node = slot.querySelector("[data-theme-diagnostics]");
    if (!node) return;
    var info = null;
    try { info = statusOf(); } catch (e) { }
    if (!info) { node.textContent = L("运行状态暂不可用", "Runtime status unavailable"); return; }
    var hMode = info.horizon ? info.horizon.mode : "none";
    node.textContent = L("色板：", "Palette: ") + info.palette +
      L(" · 渲染：", " · Renderer: ") + hMode +
      L(" · 帧数：", " · Frames: ") + (info.frames || 0);
  }
  function renderStats() {
    var node = slot.querySelector("[data-theme-stats]");
    if (!node) return;
    if (!stats || !stats.today || !stats.total) { node.textContent = L("统计不可用", "Statistics unavailable"); return; }
    var t = stats.today;
    node.textContent = L("今日：波纹 ", "Today: ripples ") + (t.rippleCount || 0) +
      L("，光边 ", ", rims ") + (t.rimHovers || 0) +
      L("，切换 ", ", switches ") + (t.paletteSwitches || 0);
  }
  function sync() {
    if (!opened || !draft) return;
    slot.querySelectorAll("[data-theme-field]").forEach(function (input) {
      var key = input.getAttribute("data-theme-field"), val = draft[key];
      if (val === undefined) return;
      if (input.type === "radio") input.checked = String(val) === input.value;
      else if (input.type === "checkbox") input.checked = val === true;
      else input.value = String(val);
      var out = slot.querySelector('[data-theme-value="' + key + '"]');
      if (out) out.textContent = key === "ambientIntensity" ? Math.round(Number(val) * 100) + "%" : String(val);
    });
    renderDiagnostics();
    renderStats();
    var status = slot.querySelector("[data-theme-form-status]");
    if (status) {
      status.textContent = contract.validateSettings(draft)
        ? L("改动将随关闭弹框自动保存。", "Changes are saved when the dialog closes.")
        : L("草稿无效，已暂停应用。", "Invalid draft; applying paused.");
    }
  }
  function onInput(event) {
    var target = event.target;
    if (!opened || !draft || !target || !target.getAttribute) return;
    var key = target.getAttribute("data-theme-field");
    if (!key || !Object.prototype.hasOwnProperty.call(draft, key)) return;
    var val = target.type === "checkbox" ? !!target.checked : target.value;
    if (key === "ambientIntensity") val = Number(val);
    draft[key] = val;
    if (key === "palette" && draft.followHostAppearance) {
      var info = null;
      try { info = statusOf(); } catch (e) { }
      var isLightChoice = val === "crystal" || val === "alabaster";
      var hostDark = !info || info.appearance !== "light";
      if ((hostDark && isLightChoice) || (!hostDark && !isLightChoice)) {
        draft.followHostAppearance = false;
      }
    }
    emitEdit();
    sync();
  }
  function onClick(event) {
    var target = event.target && event.target.closest ? event.target.closest("[data-theme-action]") : null;
    if (!opened || !target || !slot.contains(target)) return;
    if (target.getAttribute("data-theme-action") === "reset") {
      draft = contract.defaults();
      emitEdit();
      sync();
    }
  }
  function open(payload) {
    draft = (payload && payload.settings ? contract.repair(payload.settings) : null) || contract.defaults();
    runtime = payload && payload.runtime ? copy(payload.runtime) : { quality: "adaptive" };
    stats = payload && payload.stats ? payload.stats : null;
    if (!opened) {
      opened = true;
      slot.innerHTML = zuObsidianSettingsHtml(L);
      slot.addEventListener("input", onInput);
      slot.addEventListener("change", onInput);
      slot.addEventListener("click", onClick);
    }
    sync();
  }
  function refresh(payload) {
    var repaired = payload && payload.settings ? contract.repair(payload.settings) : null;
    if (repaired) draft = repaired;
    if (payload && payload.runtime) runtime = copy(payload.runtime);
    sync();
  }
  function setStats(nextStats) {
    stats = nextStats || null;
    renderStats();
  }
  function close() {
    if (!opened) return;
    opened = false;
    slot.removeEventListener("input", onInput);
    slot.removeEventListener("change", onInput);
    slot.removeEventListener("click", onClick);
    slot.innerHTML = "";
  }
  return { open: open, refresh: refresh, setStats: setStats, close: close };
}
