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
    ".zu-theme-form details.zu-obs-advanced{margin:6px 0 0;border:1px solid var(--theme-line);border-radius:8px;padding:0 10px}" +
    ".zu-theme-form details.zu-obs-advanced>summary{cursor:pointer;padding:7px 0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:500;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5));list-style:revert}" +
    ".zu-theme-form details.zu-obs-advanced[open]>summary{border-bottom:1px solid var(--theme-line);margin-bottom:2px}" +
    ".zu-theme-form .zu-obs-preview-row{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 0}" +
    ".zu-theme-form .zu-obs-preview-row>button{flex:0 0 auto}" +
    ".zu-theme-form .zu-obs-preview-row>button[data-preview-active=\"1\"]{border-color:var(--theme-accent);background:color-mix(in srgb,var(--theme-accent) 14%,transparent)}" +
    "</style>";
}

function zuObsidianSettingsHtml(L) {
  /* W4（IF-v2 §J）：数据驱动渲染 2.1 十款预设（缩略图只用本地纯色渐变静帧，不挂预览实例） */
  var bases = typeof ZU_OBSIDIAN_PALETTE_BASES === "object" && ZU_OBSIDIAN_PALETTE_BASES ? ZU_OBSIDIAN_PALETTE_BASES : {};
  var palette2Html = '<label><input type="radio" name="zu-obs-palette2" data-theme-field="palette2" value="legacy" /><span class="zu-obs-swatch" style="background:linear-gradient(120deg,#171922 40%,#669df6 100%)"></span><span>' + L("经典四套", "Classic") + "</span></label>";
  Object.keys(bases).forEach(function (id) {
    var b = bases[id];
    palette2Html += '<label><input type="radio" name="zu-obs-palette2" data-theme-field="palette2" value="' + id + '" /><span class="zu-obs-swatch" style="background:linear-gradient(120deg,' + b.base + ' 45%,' + b.accent + ' 100%)"></span><span>' + L(b.name, id) + "</span></label>";
  });
  var fxPresets = [
    ["legacy", L("经典棱镜（旧光边）", "Classic prism (legacy)")],
    ["rainbow", L("彩虹流光", "Rainbow flow")],
    ["aurora", L("极光渐变", "Aurora gradient")],
    ["breath", L("单色呼吸", "Monochrome breath")],
    ["duet", L("双向追光", "Duet beams")],
    ["pointer", L("鼠标跟随", "Pointer follow")],
    ["spark", L("边缘粒子", "Edge sparks")],
    ["glass", L("液态玻璃折射", "Liquid glass")],
    ["progress", L("能量进度环", "Energy progress")],
    ["halo", L("柔和静态光晕", "Soft static halo")],
    ["solid", L("静态纯色边框", "Static solid edge")]
  ];
  var fxOptions = "";
  fxPresets.forEach(function (p) { fxOptions += '<option value="' + p[0] + '">' + p[1] + "</option>"; });
  var previewStates = [
    ["idle", L("空闲", "Idle")],
    ["thinking", L("思考", "Thinking")],
    ["generating", L("生成", "Generating")],
    ["tool", L("工具", "Tool")],
    ["success", L("成功", "Success")],
    ["error", L("失败", "Error")],
    ["awaiting", L("待确认", "Awaiting")]
  ];
  var previewHtml = "";
  previewStates.forEach(function (p) {
    previewHtml += '<button type="button" data-preview-state="' + p[0] + '" title="' + L("预览（模拟，不写真实遥测）", "Preview (simulated, not real telemetry)") + '">' + L("预览·", "Preview: ") + p[1] + "</button>";
  });
  return zuObsidianSettingsCss() + '<div class="zu-theme-form">' +
    /* —— 配色：先预设（经典四套 + 2.1 十款），高级参数收进 details —— */
    '<p class="cap zu-theme-section">' + L("配色", "Palette") + "</p>" +
    '<fieldset class="zu-obs-palettes"><legend>' + L("选择主题色板", "Choose palette") + "</legend>" +
    '<label><input type="radio" name="zu-obs-palette" data-theme-field="palette" value="obsidian" /><span class="zu-obs-swatch zu-obs-swatch-obsidian"></span><span>' + L("深空黑曜", "Obsidian") + "</span></label>" +
    '<label><input type="radio" name="zu-obs-palette" data-theme-field="palette" value="warm" /><span class="zu-obs-swatch zu-obs-swatch-warm"></span><span>' + L("暖炭玄岩", "Warm") + "</span></label>" +
    '<label><input type="radio" name="zu-obs-palette" data-theme-field="palette" value="crystal" /><span class="zu-obs-swatch zu-obs-swatch-crystal"></span><span>' + L("白昼冷晶", "Crystal") + "</span></label>" +
    '<label><input type="radio" name="zu-obs-palette" data-theme-field="palette" value="alabaster" /><span class="zu-obs-swatch zu-obs-swatch-alabaster"></span><span>' + L("暖白画册", "Alabaster") + "</span></label>" +
    "</fieldset>" +
    '<fieldset class="zu-obs-palettes"><legend>' + L("2.1 十款配色（深浅随宿主自动选变体）", "2.1 palettes (dark/light variant follows host)") + "</legend>" +
    palette2Html + "</fieldset>" +
    '<details class="zu-obs-advanced"><summary>' + L("高级外观参数", "Advanced appearance") + "</summary>" +
    '<div class="zu-theme-grid">' +
    '<label><span>' + L("Classic Obsidian 配色", "Classic Obsidian palette") + '</span><input type="checkbox" data-theme-field="enablePalette" /></label>' +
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
    "</div></details>" +
    /* —— 光效：先预设（lightFx），高级五参数与模块开关收进 details —— */
    '<p class="cap zu-theme-section">' + L("光效", "Light effect") + "</p>" +
    '<div class="zu-theme-grid">' +
    '<label><span>' + L("光效预设", "Light preset") + '</span><select data-theme-field="lightFx">' + fxOptions + "</select></label>" +
    '<p class="pnote" style="grid-column:1/-1;margin:0 0 4px">' + L("「经典棱镜」沿用旧彩虹光边；其余预设替换输入框光边渲染，不改变布局与命中。", "“Classic prism” keeps the legacy rim; other presets replace the composer edge light without changing layout or hit-testing.") + "</p>" +
    "</div>" +
    '<details class="zu-obs-advanced"><summary>' + L("高级光效参数与模块开关", "Advanced light params & effect toggles") + "</summary>" +
    '<div class="zu-theme-grid">' +
    '<label><span>' + L("光效强度", "Light intensity") + '</span><input type="range" data-theme-field="lightIntensity" min="0" max="100" step="1" /><output data-theme-value="lightIntensity"></output></label>' +
    '<label><span>' + L("光边宽度（px）", "Edge width (px)") + '</span><input type="range" data-theme-field="lightWidth" min="1" max="4" step="0.1" /><output data-theme-value="lightWidth"></output></label>' +
    '<label><span>' + L("流速倍率", "Flow speed") + '</span><input type="range" data-theme-field="lightSpeed" min="0.25" max="2" step="0.05" /><output data-theme-value="lightSpeed"></output></label>' +
    '<label><span>' + L("光晕扩散（px）", "Glow spread (px)") + '</span><input type="range" data-theme-field="lightSpread" min="0" max="24" step="1" /><output data-theme-value="lightSpread"></output></label>' +
    '<label><span>' + L("饱和度", "Saturation") + '</span><input type="range" data-theme-field="lightSaturation" min="0" max="150" step="5" /><output data-theme-value="lightSaturation"></output></label>' +
    '<label><span>' + L("光效浓度", "Ambient intensity") + '</span><input type="range" data-theme-field="ambientIntensity" min="0" max="1" step="0.05" /><output data-theme-value="ambientIntensity"></output></label>' +
    '<label><span>' + L("波纹密度", "Ripple density") + '</span><select data-theme-field="rippleDensity">' +
    '<option value="subtle">' + L("细腻", "Subtle") + '</option><option value="medium">' + L("适中", "Medium") + "</option>" +
    '<option value="full">' + L("浓郁", "Full") + "</option></select></label>" +
    '<label><span>' + L("输入框悬停彩虹光边", "Input hover rainbow rim") + '</span><input type="checkbox" data-theme-field="enableRim" /></label>' +
    '<label><span>' + L("首页边缘流光", "Home edge horizon glow") + '</span><input type="checkbox" data-theme-field="enableHorizon" /></label>' +
    '<label><span>' + L("对话区波纹", "Chat wave ripple") + '</span><input type="checkbox" data-theme-field="enableRipple" /></label>' +
    '<label><span>' + L("打字共振水波", "Typing key ripples") + '</span><input type="checkbox" data-theme-field="enableTypingRipple" /></label>' +
    '<label><span>' + L("底光同频冲击", "Horizon ripple pulse") + '</span><input type="checkbox" data-theme-field="enableHorizonPulse" /></label>' +
    '<label><span>' + L("提交回弹", "Submit kick") + '</span><input type="checkbox" data-theme-field="enableSubmitKick" /></label>' +
    "</div></details>" +
    /* —— 任务反馈：手动预览（模拟状态，不冒充真实遥测） —— */
    '<p class="cap zu-theme-section">' + L("任务反馈", "Task feedback") + "</p>" +
    '<p class="pnote" style="margin:0 0 2px">' + L("手动预览为模拟状态：只走渲染通路并标记 preview:true，约 4 秒自动回落；真实任务遥测到达时立即让位。", "Manual preview simulates states (diag preview:true), auto-reverts in ~4s; real telemetry always takes precedence.") + "</p>" +
    '<div class="zu-obs-preview-row">' + previewHtml +
    '<button type="button" data-preview-state="">' + L("停止预览", "Stop preview") + "</button></div>" +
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
  var onPreviewState = typeof opts.onPreviewState === "function" ? opts.onPreviewState : null;
  var opened = false, draft = null, runtime = { quality: "adaptive" }, stats = null;
  var prevFocus = null, previewButton = null;
  var NUMERIC_FIELDS = ["ambientIntensity", "lightIntensity", "lightWidth", "lightSpeed", "lightSpread", "lightSaturation"];

  function copy(v) { return JSON.parse(JSON.stringify(v)); }
  function emitEdit() {
    if (onPreview && draft && contract.validateSettings(draft)) {
      try { onPreview(copy(draft), copy(runtime)); } catch (e) { }
    }
    if (typeof post !== "function" || !draft) return;
    post("edit", { settings: copy(draft), runtime: copy(runtime), valid: contract.validateSettings(draft) === true });
  }
  function formatValue(key, val) {
    var n = Number(val);
    if (key === "ambientIntensity" || key === "lightIntensity") return Math.round(n * (key === "ambientIntensity" ? 100 : 1)) + "%";
    if (key === "lightWidth" || key === "lightSpread") return n + "px";
    if (key === "lightSpeed") return n + "×";
    if (key === "lightSaturation") return n + "%";
    return String(val);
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
  function renderPreviewActive() {
    var info = null;
    try { info = statusOf(); } catch (e) { }
    var activeState = info && info.preview ? info.previewState || true : null;
    slot.querySelectorAll("[data-preview-state]").forEach(function (btn) {
      var st = btn.getAttribute("data-preview-state");
      var on = activeState !== null && activeState !== false && (st === activeState || (st === "" && false));
      btn.setAttribute("data-preview-active", on ? "1" : "0");
    });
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
      if (out) out.textContent = formatValue(key, val);
    });
    renderDiagnostics();
    renderStats();
    renderPreviewActive();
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
    if (NUMERIC_FIELDS.indexOf(key) >= 0) val = Number(val);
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
    if (!opened) return;
    var target = event.target && event.target.closest ? event.target : null;
    var previewBtn = target && target.closest ? target.closest("[data-preview-state]") : null;
    if (previewBtn && slot.contains(previewBtn) && onPreviewState) {
      /* 预览只改演示状态，不改 draft 设置（06：模拟状态不得冒充真实遥测） */
      var st = previewBtn.getAttribute("data-preview-state");
      onPreviewState(st === "" ? null : st);
      previewButton = st === "" ? null : previewBtn;
      renderPreviewActive();
      return;
    }
    var action = event.target && event.target.closest ? event.target.closest("[data-theme-action]") : null;
    if (!action || !slot.contains(action)) return;
    if (action.getAttribute("data-theme-action") === "reset") {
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
      try { prevFocus = typeof document !== "undefined" && document.activeElement; } catch (e) { prevFocus = null; }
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
    /* 取消／关闭清理：清预览（回调宿主 clear）并恢复打开前的焦点（06 §设置流程） */
    if (onPreviewState) {
      try { onPreviewState(null); } catch (e) { }
    }
    slot.removeEventListener("input", onInput);
    slot.removeEventListener("change", onInput);
    slot.removeEventListener("click", onClick);
    slot.innerHTML = "";
    previewButton = null;
    if (prevFocus && typeof prevFocus.focus === "function") {
      try { prevFocus.focus(); } catch (e) { }
    }
    prevFocus = null;
  }
  return { open: open, refresh: refresh, setStats: setStats, close: close };
}
