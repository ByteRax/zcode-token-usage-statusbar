/* FrostRink settings UI (spec §9.2 ui / §9.3; W4 IF-v2 §G/§J).
 * Three sections: 冰霜（frost look & trigger）／场景库（14-scene library: check / select-all /
 * favorites-only / one-click add-8 / per-scene preview）／播放队列（playlistMode, per-slot
 * weight & duration, drag + ↑/↓ reorder, normalized next probabilities, 立即下一场）.
 * Styles are strictly scoped under .zu-theme-form and injected into the Core-provided
 * [data-theme-settings-slot], leaving cleanly on close. Never reuses Core hooks
 * ([data-theme-status], .zu-theme-actions). Only the draft is mutated; empty playlist
 * rejects the save (valid:false) with a friendly hint. Preview mounts one scene on demand
 * (zuFrostRinkCreatePreview): exit destroys, never records official goals/activity, and the
 * action button drives scene.requestAction(name) with debounce + cancel, no sound. */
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
    '.zu-theme-form .zu-theme-grid>label>select,.zu-theme-form .zu-fr-qrow>select{flex:0 1 auto;min-width:0;max-width:100%;margin-left:auto;box-sizing:border-box;padding:4px 26px 4px 10px;border:1px solid var(--theme-line);border-radius:6px;background:var(--zu-ui-c-input,var(--color-input,transparent)) ' + selBg + ' no-repeat right 9px center;color:var(--zu-ui-c-text,var(--color-foreground,inherit));font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));line-height:1.35;appearance:none;-webkit-appearance:none;cursor:pointer}' +
    '.zu-theme-form .zu-theme-grid>label>select:focus-visible,.zu-theme-form .zu-fr-qrow>select:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c7ff)));outline-offset:1px}' +
    '.zu-theme-form .zu-fr-scenes{display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));gap:8px;border:0;padding:2px 0 4px;margin:0}' +
    '.zu-theme-form .zu-fr-scenes>legend{padding:0;margin:0 0 8px;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:500;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}' +
    '.zu-theme-form .zu-fr-scenes>label{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:9px 6px;margin:0;border:1px solid var(--theme-line);border-radius:8px;cursor:pointer;text-align:center;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:500;line-height:1.35;transition:border-color .12s,background-color .12s}' +
    '.zu-theme-form .zu-fr-scenes>label>span{flex:0 0 auto;padding-top:0;white-space:nowrap}' +
    '.zu-theme-form .zu-fr-scenes>label:has(:checked){border-color:var(--theme-accent);background:color-mix(in srgb,var(--theme-accent) 10%,transparent)}' +
    '.zu-theme-form .zu-fr-tools{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;margin:8px 0 2px}' +
    '.zu-theme-form .zu-fr-preview{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin:0 0 10px;padding:8px;border:1px solid var(--theme-line);border-radius:8px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.025)))}' +
    '.zu-theme-form .zu-fr-preview>canvas{width:240px;height:60px;border-radius:6px;background:rgba(8,16,26,.55);image-rendering:pixelated;flex:0 0 auto}' +
    '.zu-theme-form .zu-fr-preview>div{min-width:0;flex:1 1 120px}' +
    '.zu-theme-form .zu-fr-preview p{margin:2px 0 0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5));overflow-wrap:anywhere}' +
    '.zu-theme-form .zu-fr-qrows{display:flex;flex-direction:column;gap:4px;margin:6px 0 0}' +
    '.zu-theme-form .zu-fr-qrow{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;padding:5px 8px;border:1px solid var(--theme-line);border-radius:7px;margin:0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px))}' +
    '.zu-theme-form .zu-fr-qrow[draggable=true]{cursor:grab}' +
    '.zu-theme-form .zu-fr-qrow>span:first-child{flex:1 1 84px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.zu-theme-form .zu-fr-qrow>select{margin-left:0}' +
    '.zu-theme-form .zu-fr-qrow>output{flex:0 0 auto;min-width:4ch;text-align:right;font-variant-numeric:tabular-nums;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5))}' +
    '.zu-theme-form .zu-theme-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:12px 0 0}' +
    '.zu-theme-form .zu-theme-card{display:flex;flex-direction:column;align-items:flex-start;gap:6px;min-width:0;margin:0;padding:10px 12px;border:1px solid var(--theme-line);border-radius:8px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.025)));font-weight:400}' +
    '.zu-theme-form .zu-theme-card h4{margin:0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:600;line-height:1.4;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}' +
    '.zu-theme-form .zu-theme-card p{margin:0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:400;line-height:1.5;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5));overflow-wrap:anywhere}' +
    '.zu-theme-form button{min-height:28px;padding:4px 10px;border:1px solid var(--theme-line);border-radius:6px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:500;line-height:1.35;cursor:pointer;white-space:nowrap}' +
    '.zu-theme-form button:hover:not(:disabled){border-color:var(--zu-ui-c-border-hover,var(--color-border-hover,rgba(255,255,255,.22)));background:var(--zu-ui-c-surface-active,var(--color-menu-hover,rgba(255,255,255,.1)))}' +
    '.zu-theme-form button:disabled{opacity:.5;cursor:default}' +
    '.zu-theme-form button:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c7ff)));outline-offset:1px}' +
    '.zu-theme-form .zu-theme-card button{align-self:flex-start;margin-top:4px}' +
    '.zu-theme-form [data-theme-action="stats-confirm"]{margin-top:8px;border-color:color-mix(in srgb,var(--zu-ui-c-danger,var(--color-destructive,#ff5c5c)) 50%,var(--theme-line));color:var(--zu-ui-c-danger,var(--color-destructive,#ff5c5c))}' +
    '.zu-theme-form .zu-theme-form-foot{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 12px;margin:12px 0 0;padding:10px 0 2px;border-top:1px solid var(--theme-line)}' +
    '.zu-theme-form .zu-theme-form-foot>[data-theme-form-status]{flex:1 1 180px;margin:0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));line-height:1.45;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5))}' +
    '@container zu-form (max-width:519px){.zu-theme-form .zu-theme-grid,.zu-theme-form .zu-fr-scenes,.zu-theme-form .zu-theme-cards{grid-template-columns:minmax(0,1fr)}}' +
    '</style>';
}

/* ---- 播放列表草稿纯操作（只动 draft，不动存储；键集严格＝01-config 的 50 键）---- */
function zuFrCountEnabledSlots(d) {
  var n = 0;
  for (var s = 0; s < 14; s++) if (d["pl" + zuFrSlotKey(s) + "Scene"] !== -1) n++;
  return n;
}
function zuFrDraftSceneAt(d, sceneIdx) {
  for (var s = 0; s < 14; s++) if (d["pl" + zuFrSlotKey(s) + "Scene"] === sceneIdx) return s;
  return -1;
}
/* 勾选：启用→占一个空槽（优先自身下标槽）；取消→该场所在槽清空（W/D 标量保留无害） */
function zuFrToggleDraftScene(d, sceneIdx, on) {
  var at = zuFrDraftSceneAt(d, sceneIdx);
  if (at >= 0) { if (!on) d["pl" + zuFrSlotKey(at) + "Scene"] = -1; return true; }
  if (!on) return false;
  var key = "pl" + zuFrSlotKey(sceneIdx) + "Scene";
  if (d[key] === -1) { d[key] = sceneIdx; return true; }
  for (var s = 0; s < 14; s++) {
    if (d["pl" + zuFrSlotKey(s) + "Scene"] === -1) { d["pl" + zuFrSlotKey(s) + "Scene"] = sceneIdx; return true; }
  }
  return false;
}
/* 上下移键／拖动排序：整组交换两槽三标量（场景跟权重/时长一起走，用户按场配的参数不丢） */
function zuFrSwapDraftSlots(d, a, b) {
  var keys = ["Scene", "W", "D"];
  for (var i = 0; i < keys.length; i++) {
    var ka = "pl" + zuFrSlotKey(a) + keys[i], kb = "pl" + zuFrSlotKey(b) + keys[i];
    var t = d[ka]; d[ka] = d[kb]; d[kb] = t;
  }
}
function zuFrMoveDraftSlot(d, slot, delta) {
  if (delta !== -1 && delta !== 1) return false;
  if (d["pl" + zuFrSlotKey(slot) + "Scene"] === -1) return false;
  var other = slot + delta;
  if (other < 0 || other > 13) return false;
  zuFrSwapDraftSlots(d, slot, other);
  return true;
}
/* 一键加入八新场景（05-RINK 旧随机升级）：八个新场（注册表下标 6..13）逐个写入空槽
 * （优先各自下标槽，被占则找首个空槽）；已在队列的新场跳过；返回新加入的下标数组 */
function zuFrAddNewScenesToSlots(d) {
  var added = [];
  for (var i = 6; i < 14; i++) {
    if (zuFrDraftSceneAt(d, i) >= 0) continue;
    var target = d["pl" + zuFrSlotKey(i) + "Scene"] === -1 ? i : -1;
    if (target === -1) {
      for (var s = 0; s < 14; s++) { if (d["pl" + zuFrSlotKey(s) + "Scene"] === -1) { target = s; break; } }
    }
    if (target === -1) break;
    d["pl" + zuFrSlotKey(target) + "Scene"] = i;
    added.push(i);
  }
  return added;
}
/* 空选拒绝保存：playlistMode ≠ legacy 时启用槽为 0 → 业务无效（emitEdit 发 valid:false） */
function zuFrPlaylistDraftValid(d) {
  if (d.playlistMode === "legacy") return true;
  return zuFrCountEnabledSlots(d) > 0;
}

/* ---- 预览（IF-v2 §J）：按需挂载一个场景，退出即销毁；不记正式进球/活动（onGoal/onEvent
 * 只进控制器本地计数，绝不发桥消息）；一个去抖可取消的 requestAction，不引入声音。
 * 工厂经 zuFrFactoryOf 分发（与宿主同一单一分发点）；600ms 去抖＝动作排到下一个有效时点，
 * 期间再按重排、cancelAction／unmount 即取消。 ---- */
function zuFrostRinkCreatePreview(opts) {
  var doc = opts && opts.document ? opts.document : document;
  var L = opts && opts.L ? opts.L : function (zh) { return zh; };
  var width = 240, height = 60, dpr = 1;
  try { dpr = Math.min(2, Math.max(1, Number((opts && opts.window ? opts.window : window).devicePixelRatio) || 1)); } catch (e) { dpr = 1; }
  var canvas = null, ctx = null, scene = null, sceneId = null;
  var rafId = null, lastTs = 0, steps = 0, frames = 0;
  var mounts = 0, unmounts = 0, goals = 0, events = 0, draws = 0;
  var pendingTimer = null, pendingName = null;
  var actionsFired = [], actionsCancelled = 0;
  var ACTION_DEBOUNCE_MS = 600;

  function nowOf() { try { return performance.now(); } catch (e) { return Date.now(); } }
  function raf(fn) { try { return requestAnimationFrame(fn); } catch (e) { return null; } }
  function cancelRaf(id) { try { if (id !== null && id !== undefined) cancelAnimationFrame(id); } catch (e) { } }

  function loop(ts) {
    if (!scene) { rafId = null; return; }
    var dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;
    try { scene.step(dt); steps++; } catch (e) { }
    if (ctx) {
      try {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.imageSmoothingEnabled = false;
        ctx.clearRect(0, 0, width, height);
        scene.render(ctx, true, dpr, { borderRadius: 8, cornerExp: 2, hH: 0, pixelScale: 2, thawP: 0, thawOrigin: null });
        frames++;
      } catch (e) { }
    }
    rafId = raf(loop);
  }

  function cancelAction() {
    if (pendingTimer === null) return false;
    try { clearTimeout(pendingTimer); } catch (e) { }
    pendingTimer = null; pendingName = null; actionsCancelled++;
    return true;
  }
  function unmount() {
    cancelAction();
    if (rafId !== null) { cancelRaf(rafId); rafId = null; }
    if (scene) { try { scene.dispose(); } catch (e) { } unmounts++; }
    /* 预览画布随卸载释放（08 硬门「销毁后残留活动资源为零」）：remove 幂等，再置空引用 */
    if (canvas) { try { if (typeof canvas.remove === "function") canvas.remove(); } catch (e) { } }
    scene = null; sceneId = null; canvas = null; ctx = null;
  }
  function mount(id) {
    unmount();
    var def = zuFrSceneDef(id);
    var factory = typeof zuFrFactoryOf === "function" ? zuFrFactoryOf(id) : null;
    if (!def || !factory) return false;
    var cv = doc.createElement("canvas");
    cv.width = Math.round(width * dpr); cv.height = Math.round(height * dpr);
    var c2 = null;
    try { c2 = cv.getContext("2d"); } catch (e) { c2 = null; }
    var inst = null;
    try {
      inst = factory({
        seed: 20261230, isNight: false, round: 0,
        onEvent: function () { events++; },  /* 预览事件只计数（不进诊断/统计） */
        onGoal: function () { goals++; },    /* 预览不记正式进球：本地计数，零桥消息 */
        getTotalGoals: function () { return goals; }
      });
    } catch (e) { inst = null; }
    if (!inst) return false;
    try { inst.setup(width, height, 8); } catch (e) { return false; }
    canvas = cv; ctx = c2; scene = inst; sceneId = id;
    mounts++;
    lastTs = nowOf();
    rafId = raf(loop);
    return true;
  }
  function requestAction() {
    if (!scene || !sceneId) return false;
    var def = zuFrSceneDef(sceneId);
    var name = def ? def.action : null;
    if (!name || typeof scene.requestAction !== "function") return false;
    cancelAction();  /* 去抖：期间再按＝重排到新的时点 */
    pendingName = name;
    pendingTimer = setTimeout(function () {
      pendingTimer = null;
      var n = pendingName; pendingName = null;
      if (!scene || !n) return;
      try { scene.requestAction(n); actionsFired.push(n); } catch (e) { }
    }, ACTION_DEBOUNCE_MS);
    return true;
  }
  return {
    mount: mount, unmount: unmount, requestAction: requestAction, cancelAction: cancelAction,
    canvas: function () { return canvas; }, sceneId: function () { return sceneId; },
    actionLabel: function () {
      var def = sceneId ? zuFrSceneDef(sceneId) : null;
      return def ? L(def.actionZh, def.actionEn) : "";
    },
    stats: function () {
      return {
        mounts: mounts, unmounts: unmounts, steps: steps, frames: frames, goals: goals,
        events: events, actions: actionsFired.slice(), cancelled: actionsCancelled,
        pending: pendingTimer !== null, sceneId: sceneId
      };
    }
  };
}

function zuFrostRinkSettingsHtml(L) {
  var defs = ZU_FR_SCENE_DEFS;
  var libCards = "";
  for (var i = 0; i < defs.length; i++) {
    var d = defs[i];
    libCards += '<label class="zu-fr-lib" data-lib-scene="' + d.id + '">' +
      '<input type="checkbox" data-scene-toggle="' + i + '" />' +
      '<span>' + L(d.nameZh, d.nameEn) + '</span>' +
      '<button type="button" data-theme-action="preview" data-preview-scene="' + d.id + '">' + L("预览", "Preview") + '</button>' +
      '<button type="button" data-theme-action="star" data-star="' + i + '" data-star-id="' + d.id + '" aria-pressed="false">' + L("收藏", "Star") + '</button>' +
      '</label>';
  }
  var queueHead = '<p class="cap zu-theme-section">' + L("播放队列", "Playback queue") + '</p>' +
    '<div class="zu-theme-grid">' +
    '<label class="zu-settings-row zu-row-select"><span>' + L("轮换方式", "Rotation mode") + '</span><select data-theme-field="playlistMode">' +
    '<option value="legacy">' + L("旧版单选/随机", "Legacy single/random") + '</option>' +
    '<option value="order">' + L("顺序播放", "In order") + '</option>' +
    '<option value="weighted">' + L("加权随机", "Weighted random") + '</option>' +
    '<option value="shuffle">' + L("洗牌循环", "Shuffle loop") + '</option></select></label>' +
    '</div>';
  var legacyFieldset = '<fieldset class="zu-fr-scenes" data-legacy-scenes hidden><legend>' + L("选择冰面小动画", "Choose ice animation") + '</legend>' +
    '<label><input type="radio" name="zu-fr-scene" data-theme-field="scene" value="hockey" /><span>' + L("像素冰球赛", "Ice Hockey") + '</span></label>' +
    '<label><input type="radio" name="zu-fr-scene" data-theme-field="scene" value="fishing" /><span>' + L("冰上垂钓", "Ice Fishing") + '</span></label>' +
    '<label><input type="radio" name="zu-fr-scene" data-theme-field="scene" value="kite" /><span>' + L("冬日放风筝", "Winter Kites") + '</span></label>' +
    '<label><input type="radio" name="zu-fr-scene" data-theme-field="scene" value="skating" /><span>' + L("花样滑冰", "Figure Skating") + '</span></label>' +
    '<label><input type="radio" name="zu-fr-scene" data-theme-field="scene" value="curling" /><span>' + L("冰壶对决", "Pond Curling") + '</span></label>' +
    '<label><input type="radio" name="zu-fr-scene" data-theme-field="scene" value="penguins" /><span>' + L("企鹅滑冰", "Penguins") + '</span></label>' +
    '<label><input type="radio" name="zu-fr-scene" data-theme-field="scene" value="random" /><span>' + L("随机轮换", "Random") + '</span></label>' +
    '</fieldset>';
  return zuFrostRinkSettingsCss() + '<div class="zu-theme-form">' +
    '<p class="cap zu-theme-section">' + L("冰霜", "Frost") + '</p>' +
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
    '<p class="cap zu-theme-section">' + L("场景库", "Scene library") + '</p>' +
    '<div class="zu-fr-preview" data-theme-preview hidden>' +
    '<canvas data-theme-preview-canvas width="240" height="60" aria-hidden="true"></canvas>' +
    '<div>' +
    '<button type="button" data-theme-action="preview-action" hidden></button>' +
    '<button type="button" data-theme-action="preview-stop">' + L("关闭预览", "Close preview") + '</button>' +
    '<p data-theme-preview-status role="status"></p>' +
    '</div></div>' +
    '<div class="zu-fr-tools">' +
    '<button type="button" data-theme-action="scenes-all">' + L("全选", "Select all") + '</button>' +
    '<button type="button" data-theme-action="scenes-fav">' + L("只选收藏", "Favorites only") + '</button>' +
    '<button type="button" data-theme-action="scenes-add8">' + L("一键加入八新场景", "Add the 8 new scenes") + '</button>' +
    '</div>' +
    '<fieldset class="zu-fr-scenes"><legend>' + L("勾选进入播放队列", "Check scenes to queue") + '</legend>' + libCards + '</fieldset>' +
    queueHead + legacyFieldset +
    '<div data-theme-queue class="zu-fr-qrows"></div>' +
    '<p class="pnote" data-theme-queue-note role="status"></p>' +
    '<button type="button" data-theme-action="next-scene">' + L("立即下一场", "Play next now") + '</button>' +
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
  var onNextScene = typeof opts.onNextScene === "function" ? opts.onNextScene : function () { return false; };
  var opened = false, draft = null, quality = "adaptive", stats = null, pendingConfirm = false;
  var favorites = [];  /* 收藏：仅草稿会话内（IF-v2 §G 键集冻结，不持久化） */
  var preview = null, previewSceneId = null, dragSlot = -1;
  var numeric = ["idleSeconds", "frostOpacity", "blurPx", "pixelScale"];
  var D_VALUES = ["0.75", "1", "1.5", "2"];  /* 时长倍率字符串枚举（schema 序列化同形） */

  function copy(v) { return JSON.parse(JSON.stringify(v)); }
  function emitEdit() {
    if (typeof post !== "function") return;
    if (draft.pixelScale !== 1 && draft.pixelScale !== 2) draft.pixelScale = 2;
    var valid = contract.validateSettings(draft) === true && zuFrPlaylistDraftValid(draft) === true;
    post("edit", { settings: copy(draft), runtime: { quality: "adaptive" }, valid: valid });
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
    try { info = statusOf(); } catch (e) { info = null; }
    if (!info) { node.textContent = L("运行状态暂不可用", "Runtime status unavailable"); return; }
    var def = info.scene ? zuFrSceneDef(info.scene) : null;
    var sceneLabel = def ? L(def.nameZh, def.nameEn)
      : info.scene === "kite" ? L("冬日放风筝", "Winter Kites")
      : info.scene === "fishing" ? L("冰上垂钓", "Ice Fishing")
      : info.scene === "skating" ? L("花样滑冰", "Figure Skating")
      : info.scene === "curling" ? L("冰壶对决", "Pond Curling")
      : info.scene === "penguins" ? L("企鹅滑冰", "Penguins")
      : L("像素冰球赛", "Pixel Ice Hockey");
    node.textContent = L("场景：", "Scene: ") + sceneLabel +
      L(" · 状态：", " · State: ") + (info.effective ? L("已结霜运行中", "Frozen & playing") : L("待机等待中", "Waiting for idle")) +
      L(" · 绘制帧数：", " · Frames: ") + (info.frames || 0);
  }
  /* 播放队列行：启用槽按槽序渲染；加权模式显示归一化下一场概率（排除当前场） */
  function queueRowsHtml() {
    var entries = zuFrPlaylistEntries(draft, null);
    var cur = null;
    try { var info = statusOf(); if (info && info.scene) cur = info.scene; } catch (e) { cur = null; }
    var probs = draft.playlistMode === "weighted" ? zuFrPlaylistProbabilities(entries, cur) : null;
    var probById = Object.create(null);
    if (probs) for (var p = 0; p < probs.length; p++) probById[probs[p].id] = probs[p].p;
    var html = "";
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i], def = ZU_FR_SCENE_DEFS[e.index];
      var prob = probs ? Math.round((probById[e.id] || 0) * 1000) / 10 + "%" : "—";
      var wOpts = "";
      for (var w = 1; w <= 5; w++) wOpts += '<option value="' + w + '"' + (e.weight === w ? " selected" : "") + '>×' + w + '</option>';
      var dOpts = "";
      for (var d2 = 0; d2 < D_VALUES.length; d2++) {
        var dv = D_VALUES[d2];
        dOpts += '<option value="' + dv + '"' + (String(e.mult) === dv ? " selected" : "") + '>×' + dv + '</option>';
      }
      html += '<div class="zu-fr-qrow" draggable="true" data-slot="' + e.slot + '">' +
        '<span>' + L(def.nameZh, def.nameEn) + '</span>' +
        '<select data-slot-field="W" data-slot="' + e.slot + '" aria-label="' + L("权重", "Weight") + '">' + wOpts + '</select>' +
        '<select data-slot-field="D" data-slot="' + e.slot + '" aria-label="' + L("时长倍率", "Duration") + '">' + dOpts + '</select>' +
        '<output data-slot-prob="' + e.slot + '">' + prob + '</output>' +
        '<button type="button" data-theme-action="slot-up" data-slot="' + e.slot + '" aria-label="' + L("上移", "Move up") + '">↑</button>' +
        '<button type="button" data-theme-action="slot-down" data-slot="' + e.slot + '" aria-label="' + L("下移", "Move down") + '">↓</button>' +
        '</div>';
    }
    return html;
  }
  function renderQueue() {
    var wrap = slot.querySelector("[data-theme-queue]");
    if (!wrap || !draft) return;
    var queueVisible = draft.playlistMode !== "legacy";
    wrap.hidden = !queueVisible;
    if (!queueVisible) { wrap.innerHTML = ""; return; }
    wrap.innerHTML = queueRowsHtml();
    var entries = zuFrPlaylistEntries(draft, null);
    var note = slot.querySelector("[data-theme-queue-note]");
    if (note) {
      if (!entries.length) {
        note.textContent = L("播放队列为空：不会保存，也不会起播。请至少勾选一个场景。", "The queue is empty: saving is rejected and nothing plays. Check at least one scene.");
      } else if (draft.playlistMode === "weighted") {
        note.textContent = L("百分比为下一场归一化概率（已排除当前场；仅一项时固定重复）。", "Percentages are normalized next-scene probabilities (current excluded; a single item repeats).");
      } else if (draft.playlistMode === "shuffle") {
        note.textContent = L("洗牌循环：权重只影响出场顺序，一轮每项一次，跨轮首尾避同。", "Shuffle loop: weights only shape the order; each item plays once per round, rounds avoid same first/last.");
      } else {
        note.textContent = L("顺序播放：按队列顺序循环。", "In order: loops through the queue in order.");
      }
    }
  }
  function renderPreview() {
    var strip = slot.querySelector("[data-theme-preview]");
    if (!strip) return;
    var active = !!previewSceneId;
    strip.hidden = !active;
    var status = slot.querySelector("[data-theme-preview-status]");
    var actionBtn = slot.querySelector('[data-theme-action="preview-action"]');
    if (active) {
      var def = zuFrSceneDef(previewSceneId);
      if (status) status.textContent = L("正在预览：", "Previewing: ") + (def ? L(def.nameZh, def.nameEn) : previewSceneId) + L("（预览不计入统计）", " (preview never counts into statistics)");
      if (actionBtn) {
        actionBtn.hidden = false;
        actionBtn.textContent = def ? L(def.actionZh, def.actionEn) : L("动作", "Action");
      }
    } else {
      if (status) status.textContent = "";
      if (actionBtn) actionBtn.hidden = true;
    }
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
    slot.querySelectorAll("[data-scene-toggle]").forEach(function (input) {
      var idx = Number(input.getAttribute("data-scene-toggle"));
      input.checked = zuFrDraftSceneAt(draft, idx) >= 0;
    });
    var legacyFs = slot.querySelector("[data-legacy-scenes]");
    if (legacyFs) legacyFs.hidden = draft.playlistMode !== "legacy";
    renderQueue();
    renderPreview();
    renderStats();
    renderDiagnostics();
    var status = slot.querySelector("[data-theme-form-status]");
    if (status) {
      if (contract.validateSettings(draft) !== true) status.textContent = L("草稿无效，已暂停应用。", "Invalid draft; applying is paused.");
      else if (!zuFrPlaylistDraftValid(draft)) status.textContent = L("播放队列为空：已拒绝保存，请至少勾选一个场景。", "The playlist is empty: save rejected — check at least one scene.");
      else status.textContent = L("有未保存的更改会随面板关闭应用到配置。", "Unsaved changes are applied when the panel closes.");
    }
  }
  function setStar(idx, on) {
    var id = ZU_FR_SCENE_DEFS[idx] ? ZU_FR_SCENE_DEFS[idx].id : null;
    if (!id) return;
    var at = favorites.indexOf(id);
    if (on && at < 0) favorites.push(id);
    if (!on && at >= 0) favorites.splice(at, 1);
  }
  function previewMount(id) {
    if (!preview) preview = zuFrostRinkCreatePreview({ document: document, window: window, L: L });
    if (!preview.mount(id)) return false;
    previewSceneId = id;
    renderPreview();
    return true;
  }
  function previewStop() {
    if (preview) preview.unmount();
    previewSceneId = null;
    renderPreview();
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
  function editSlot(input) {
    if (!draft) return;
    var field = input.getAttribute("data-slot-field"), s = Number(input.getAttribute("data-slot"));
    if ((field !== "W" && field !== "D") || !(s >= 0 && s <= 13)) return;
    var v = String(input.value);
    if (field === "W") draft["pl" + zuFrSlotKey(s) + "W"] = Math.min(5, Math.max(1, Math.round(Number(v))));
    else draft["pl" + zuFrSlotKey(s) + "D"] = D_VALUES.indexOf(v) >= 0 ? v : "1";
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
      return;
    }
    if (action === "preview") {
      previewMount(target.getAttribute("data-preview-scene"));
      return;
    }
    if (action === "preview-stop") { previewStop(); return; }
    if (action === "preview-action") {
      if (preview) preview.requestAction();
      renderPreview();
      return;
    }
    if (action === "star") {
      var idx = Number(target.getAttribute("data-star"));
      var on = target.getAttribute("aria-pressed") !== "true";
      target.setAttribute("aria-pressed", on ? "true" : "false");
      setStar(idx, on);
      return;
    }
    if (action === "scenes-all") {
      for (var i = 0; i < 14; i++) zuFrToggleDraftScene(draft, i, true);
      emitEdit(); sync();
      return;
    }
    if (action === "scenes-fav") {
      if (!favorites.length) {
        var st = slot.querySelector("[data-theme-form-status]");
        if (st) st.textContent = L("还没有收藏的场景：先点场景卡片上的「收藏」。", "No favorites yet — star a scene first.");
        return;
      }
      for (var s0 = 0; s0 < 14; s0++) { if (draft["pl" + zuFrSlotKey(s0) + "Scene"] !== -1) draft["pl" + zuFrSlotKey(s0) + "Scene"] = -1; }
      for (var f = 0; f < favorites.length; f++) {
        var def = zuFrSceneDef(favorites[f]);
        if (def) zuFrToggleDraftScene(draft, ZU_FR_SCENE_DEFS.indexOf(def), true);
      }
      emitEdit(); sync();
      return;
    }
    if (action === "scenes-add8") {
      var added = zuFrAddNewScenesToSlots(draft);
      var st2 = slot.querySelector("[data-theme-form-status]");
      if (st2) st2.textContent = added.length
        ? L("已把八新场景写入播放队列空槽（" + added.length + " 个）；选「加权随机」等模式后生效。", "Added the 8 new scenes into empty queue slots (" + added.length + "); pick a playlist mode to play them.")
        : L("八新场景已在队列中，或没有空槽可写。", "The 8 new scenes are already queued, or no empty slot is left.");
      emitEdit(); sync();
      return;
    }
    if (action === "slot-up" || action === "slot-down") {
      var s1 = Number(target.getAttribute("data-slot"));
      zuFrMoveDraftSlot(draft, s1, action === "slot-up" ? -1 : 1);
      emitEdit(); sync();
      return;
    }
    if (action === "next-scene") {
      var ok = onNextScene();
      var st3 = slot.querySelector("[data-theme-form-status]");
      if (st3) st3.textContent = ok ? L("已请求下一场（当前会话内生效）。", "Next scene requested (this session only).")
        : L("当前没有在播放的场景，下一场不可用。", "Nothing is playing right now; next scene is unavailable.");
      return;
    }
  }
  function changeHandler(event) {
    var target = event.target;
    if (!target || target.disabled || !slot.contains(target)) return;
    if (target.hasAttribute && target.hasAttribute("data-scene-toggle")) {
      var idx = Number(target.getAttribute("data-scene-toggle"));
      zuFrToggleDraftScene(draft, idx, !!target.checked);
      emitEdit(); sync();
      return;
    }
    if (target.hasAttribute && target.hasAttribute("data-slot-field")) { editSlot(target); return; }
    if (target.getAttribute("type") === "radio" && (!target.checked || event.type === "input")) return;
    if (target.hasAttribute("data-theme-field")) edit(target);
  }
  function dragHandler(event) {
    var row = event.target && event.target.closest ? event.target.closest("[data-slot]") : null;
    if (!row || !slot.contains(row)) return;
    var s = Number(row.getAttribute("data-slot"));
    if (event.type === "dragstart") { dragSlot = s; try { if (event.dataTransfer) event.dataTransfer.setData("text/plain", String(s)); } catch (e) { } }
    else if (event.type === "dragover") { try { event.preventDefault(); } catch (e) { } }
    else if (event.type === "drop") {
      try { if (event.preventDefault) event.preventDefault(); } catch (e) { }
      if (dragSlot >= 0 && dragSlot !== s) { zuFrSwapDraftSlots(draft, dragSlot, s); dragSlot = -1; emitEdit(); sync(); }
    } else if (event.type === "dragend") { dragSlot = -1; }
  }
  function bind() {
    slot.addEventListener("click", click);
    slot.addEventListener("change", changeHandler);
    slot.addEventListener("input", changeHandler);
    slot.addEventListener("dragstart", dragHandler);
    slot.addEventListener("dragover", dragHandler);
    slot.addEventListener("drop", dragHandler);
    slot.addEventListener("dragend", dragHandler);
  }
  function unbind() {
    slot.removeEventListener("click", click);
    slot.removeEventListener("change", changeHandler);
    slot.removeEventListener("input", changeHandler);
    slot.removeEventListener("dragstart", dragHandler);
    slot.removeEventListener("dragover", dragHandler);
    slot.removeEventListener("drop", dragHandler);
    slot.removeEventListener("dragend", dragHandler);
  }
  function open(payload) {
    draft = payload && payload.settings && contract.validateSettings(payload.settings) ? copy(payload.settings) : contract.defaults();
    quality = payload && payload.runtime && payload.runtime.quality ? payload.runtime.quality : "adaptive";
    stats = payload && payload.stats ? payload.stats : null;
    pendingConfirm = false;
    favorites = [];
    if (!opened) { opened = true; bind(); }
    slot.innerHTML = zuFrostRinkSettingsHtml(L);
    sync();
    return true;
  }
  function close() {
    if (opened) unbind();
    previewStop();  /* 退出即销毁预览（IF-v2 §J） */
    if (preview) { preview = null; }
    opened = false; draft = null; stats = null; pendingConfirm = false; favorites = [];
    try { slot.innerHTML = ""; } catch (e) { }
  }
  return {
    open: open, close: close, refresh: function (p) { return open(p); }, sync: sync,
    stats: function (v) { stats = v; renderStats(); },
    /* 测试/无障碍通道：返回当前预览控制器（可能为 null） */
    preview: function () { return preview; }
  };
}
