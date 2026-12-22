/* Own small edge handles only; the caller revokes them before releasing its lease. */

/* 宿主控件守卫（SnowFX v2 · I01）：按下／悬停落在这类元素上时一律不触发场景抓取（礼物、伙伴、树、雪人、
 * 滚雪），中文输入法、选区与复制、拖附件、发送／停止、弹窗、滚动条与全部 ARIA 控件都在其中。只做 closest
 * 选择器匹配，不读节点内容；选择器不合法时保守地当作宿主控件（放行给宿主）。 */
var ZU_SNOW_HOST_CONTROLS = [
  "button", "input", "textarea", "select", "label", "summary", "option", "dialog", "img", "video", "audio", "iframe",
  "a[href]", "[contenteditable]:not([contenteditable=false])", "[tabindex]:not([tabindex=\"-1\"])", "[draggable=true]",
  "[role=button]", "[role=tab]", "[role=tablist]", "[role=option]", "[role=switch]", "[role=checkbox]", "[role=radio]",
  "[role=menu]", "[role=menuitem]", "[role=menuitemcheckbox]", "[role=menuitemradio]", "[role=combobox]", "[role=listbox]",
  "[role=textbox]", "[role=slider]", "[role=link]", "[role=dialog]", "[role=alertdialog]", "[role=treeitem]", "[role=gridcell]",
  "[aria-modal=true]", "[role=scrollbar]", "[data-radix-popper-content-wrapper]", ".zu-mascot-stage"
].join(",");
function zuSnowIsHostControl(target) {
  if (!target || typeof target.closest !== "function") return false;
  try { return !!target.closest(ZU_SNOW_HOST_CONTROLS); } catch (e) { return true; }
}

function zuSnowCreateInput(opts) {
  var res = opts.res || null;
  var handles = [], bindings = [], active = null, buddyDrag = null, treeDrag = null, snowDrag = null, ballDrag = null, giftDrag = null, digDrag = null, disposed = false, mounted = false, unwatch = null;
  var suspended = false, surfaces = opts.surfaces;
  /* 按在雪球上直接拖（雪景 1.2.5，用户要求）：ballDrag 记手里那个球与指针采样；松手时手速够快就甩出去。 */
  var BALL_THROW_SPEED = 250;
  function endTreeDrag() {
    if (!treeDrag) return;
    treeDrag = null;
    if (typeof opts.simulation.releaseTree === "function") {
      try { opts.simulation.releaseTree(); } catch (e) { }
    }
  }
  function endGiftDrag() {
    if (!giftDrag) return;
    giftDrag = null;
    if (typeof opts.simulation.releaseGift === "function") {
      try { opts.simulation.releaseGift(); } catch (e) { }
    }
  }
  function endBallDrag() {
    if (!ballDrag) return;
    var id = ballDrag.id;
    ballDrag = null;
    if (typeof opts.simulation.releaseBall === "function") {
      try { opts.simulation.releaseBall(id, false); } catch (e) { }
    }
  }
  function endSnowDrag() {
    if (!snowDrag) return;
    snowDrag = null;
    if (typeof opts.simulation.releaseSnowman === "function") {
      try { opts.simulation.releaseSnowman(); } catch (e) { }
    }
  }
  function endBuddyDrag() {
    if (!buddyDrag) return;
    buddyDrag = null;
    if (typeof opts.simulation.releaseBuddy === "function") {
      try { opts.simulation.releaseBuddy(); } catch (e) { }
    }
  }
  function allowed() {
    try { return !disposed && !suspended && opts.isCurrent() === true && opts.document.visibilityState === "visible"; }
    catch (e) { return false; }
  }
  function listen(target, name, fn) { target.addEventListener(name, fn); bindings.push([target, name, fn]); if (res) res.add("listeners", 1); }
  /* F14：雪球手柄创建／堆雪人成功走总线 snowball 声部；旧 bell（还没有 play）回退摇铃。 */
  function ballSound() {
    if (!opts.bell) return;
    if (typeof opts.bell.play === "function") { try { opts.bell.play("snowball"); } catch (e) { } }
    else { try { opts.bell.ring(); } catch (e) { } }
  }
  /* F12 鼠标局部风（opts.pointerWind === true 才启用；schema 1.1.1 起默认开）：不新增监听，只挂在下面两处既有
   * document 级 pointermove 通道上。无任何拖拽的鼠标移动按 ≥80ms 一拍折算位移速度（钳 ±3000px/s，
   * ×0.25 后交给模拟 pointerPulse）。设置里写的是「扫过输入框」，所以输入框等宿主控件上一律照采（只是风，
   * 不拦截拖拽、选区与点击）；blur／隐藏即清采样，回来重新起测，不把陈旧位移当风速。 */
  var wind = null, menuKeys = null;
  function windSample(event) {
    if (opts.pointerWind !== true || active || buddyDrag || ballDrag || giftDrag || treeDrag || snowDrag ||
        event.pointerType !== "mouse" || event.buttons !== 0 || !allowed() ||
        !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
    var t = Number.isFinite(event.timeStamp) ? event.timeStamp : 0;
    if (!wind || !(t > wind.t)) { wind = { x: event.clientX, y: event.clientY, t: t }; return; }
    if (t - wind.t < 80) return;
    var dt = (t - wind.t) / 1000;
    var vx = Math.max(-3000, Math.min(3000, (event.clientX - wind.x) / dt));
    var vy = Math.max(-3000, Math.min(3000, (event.clientY - wind.y) / dt));
    wind = { x: event.clientX, y: event.clientY, t: t };
    if (typeof opts.simulation.pointerPulse === "function") {
      try { opts.simulation.pointerPulse(event.clientX, event.clientY, vx * 0.25, vy * 0.25); } catch (e) { }
    }
    /* Living Snow World（goal 8.3）：高速扫过雪面时的受控侵蚀——表层薄薄一层被风带走（模拟侧
     * 走 retired 记账，纯视觉粒子不回填质量）。命中判定用统一采样面；只在雪面上空 ≤30px 掠过时生效。 */
    if (Math.abs(vx) > 1800 && typeof opts.simulation.surfaceSample === "function" && typeof opts.simulation.erodeSnow === "function") {
      for (var wi = 0; wi < surfaces.length; wi++) {
        var ws = surfaces[wi], wr = ws && ws.rect;
        if (!wr || ws.kind === "capsule" || (ws.allowed && ws.allowed.snow === false)) continue;
        if (event.clientX < wr.x || event.clientX >= wr.x + wr.width) continue;
        var wSample = null;
        try { wSample = opts.simulation.surfaceSample(wi, event.clientX); } catch (e) { }
        if (!wSample) continue;
        if (event.clientY >= wSample.top - 30 && event.clientY <= wSample.floor) {
          try { opts.simulation.erodeSnow(wi, event.clientX, Math.min(20, 6 + Math.abs(vx) / 300)); } catch (e) { }
          break;
        }
      }
    }
  }
  function windReset() { wind = null; }
  /* F3：Esc 只在菜单展开期间临时挂在 document 上（收起即拆，不常驻 keydown）。 */
  function disarmMenuKeys() {
    if (!menuKeys) return;
    var fn = menuKeys, out = menuOutside; menuKeys = null; menuOutside = null;
    try { opts.document.removeEventListener("keydown", fn); } catch (e) { }
    try { opts.document.removeEventListener("pointerdown", out); } catch (e) { }
    if (res) res.add("listeners", -2);
  }
  var menuOutside = null;
  function armMenuKeys(button, collapse) {
    disarmMenuKeys();
    menuKeys = function (event) {
      /* 真机复验：菜单展开时焦点就在 ⋯／菜单按钮上——它们是本层自己的 <button>，会被宿主控件守卫一并拦下。
       * 只放行本层自己句柄上的 Esc（handles 里登记过的节点），宿主控件上的照旧交给宿主。 */
      if (!event || event.key !== "Escape" || event.isComposing) return;
      if (zuSnowIsHostControl(event.target) && !(event.target && handles.indexOf(event.target) >= 0)) return;
      disarmMenuKeys();
      collapse();
      try { button.focus(); } catch (e) { }
    };
    opts.document.addEventListener("keydown", menuKeys);
    /* 收尾补做：点菜单与 ⋯ 之外也收起（同样是展开期间才挂的临时监听，收起即拆；只看不拦，不 preventDefault）。 */
    menuOutside = function (event) {
      var t = event && event.target;
      if (t === button || handles.indexOf(t) >= 0) return;
      disarmMenuKeys(); collapse();
    };
    opts.document.addEventListener("pointerdown", menuOutside);
    if (res) res.add("listeners", 2);
  }
  function end(throwIt) {
    var drag = active; active = null;
    if (!drag) return;
    try { if (drag.node.hasPointerCapture(drag.pointer)) drag.node.releasePointerCapture(drag.pointer); } catch (e) { }
    var release = throwIt && allowed();
    opts.simulation.releaseBall(drag.ball, !release);
    var velocity = release && releaseVelocity(drag.samples);
    if (!velocity) return;
    var scale = Math.min(1, 600 / Math.max(1e-6, Math.abs(velocity.vx)), 400 / Math.max(1e-6, Math.abs(velocity.vy)));
    opts.simulation.throwBall(drag.ball, velocity.vx * scale, velocity.vy * scale);
  }
  /* SnowTale stepDrag/drop (SnowScene.swift:797-810): release velocity = dragVel*0.5, measured over the
   * freshest window (<=120ms, <=6 samples) rather than the whole drag. 按整个窗口算，不按最后两个采样：
   * 抬起事件的位置永远和最后一次移动相同，取最后两个算出来的速度恒为 0（雪景 1.2.5 隔离实例真鼠标实测——
   * 手柄那条老路因此从来没有真正甩出去过）。停顿超过窗口再松手，窗口里只剩抬起这一个采样 → 没有速度。 */
  function releaseVelocity(samples) {
    if (!samples || samples.length < 2) return null;
    var last = samples[samples.length - 1], first = samples[0];
    var elapsed = (last.t - first.t) / 1000;
    if (!(elapsed > 0)) return null;
    var vx = (last.x - first.x) / elapsed * 0.5;
    var vy = (last.y - first.y) / elapsed * 0.5;
    return Number.isFinite(Math.hypot(vx, vy)) ? { vx: vx, vy: vy } : null;
  }
  function sample(drag, event) {
    if (!drag || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY) || !Number.isFinite(event.timeStamp) || event.timeStamp < 0) return false;
    var samples = drag.samples;
    if (samples.length && event.timeStamp <= samples[samples.length - 1].t) return false;
    samples.push({ x: event.clientX, y: event.clientY, t: event.timeStamp });
    while (samples.length > 6 || (samples.length > 1 && event.timeStamp - samples[0].t > 120)) samples.shift();
    return true;
  }
  /* 挂载态、失效订阅与挂起态都不动——updateSurfaces 靠它原地重建。 */
  function teardown() {
    end(false); endBuddyDrag(); endTreeDrag(); endSnowDrag(); endBallDrag(); endGiftDrag(); digDrag = null; disarmMenuKeys();
    while (bindings.length) { var item = bindings.pop(); try { item[0].removeEventListener(item[1], item[2]); } catch (e) { } if (res) res.add("listeners", -1); }
    while (handles.length) { try { handles.pop().remove(); } catch (e) { } }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    teardown();
    if (opts.bell) opts.bell.dispose();
    if (unwatch) { try { unwatch(); } catch (e) { } unwatch = null; }
  }
  function mount() {
    if (mounted || !allowed() || !opts.root || typeof opts.root.appendChild !== "function" || !Array.isArray(surfaces) || surfaces.length > 16 ||
        typeof opts.subscribeInvalidation !== "function") return false;
    try {
      unwatch = opts.subscribeInvalidation(dispose);
      if (typeof unwatch !== "function" || !allowed()) {
        if (typeof unwatch === "function") unwatch();
        unwatch = null;
        throw new Error("invalidation unavailable");
      }
      mounted = true;
      arm();
      return true;
    } catch (e) { dispose(); return false; }
  }
  function arm() {
    {
      /* Autoplay policy: the AudioContext can only be created from a trusted gesture, and the
       * dedicated sound button is gone. The first trusted pointer press unlocks the bell
       * (enable() rings once on its own); after that the simulation's ring()/ringSanta() calls
       * are audible. Without a caller of enable() the "bell" setting would be a silent no-op. */
      if (opts.bell) listen(opts.window, "pointerdown", function (event) {
        try { var arming = opts.bell.enable(event); if (arming && typeof arming.catch === "function") arming.catch(function () { }); } catch (e) { }
      });
      var sceneButton = null;
      var hasLedge = surfaces.some(function (surface) { return surface.kind === "ledge"; });
      /* Direct buddy drag/tap, gift click, and tree tap without blocking host controls. */
      var isHostControl = zuSnowIsHostControl;
      if (typeof opts.simulation.grabBuddy === "function") {
        listen(opts.document, "pointerdown", function (event) {
          if (!allowed() || active || buddyDrag || ballDrag || giftDrag || event.button !== 0 || isHostControl(event.target) ||
              !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
          var x = event.clientX, y = event.clientY;
          /* 雪球最先判（雪景 1.2.5）：命中是贴着球身的一圈，最窄——球画在树／礼物／伙伴后面，按到露出来的球身就抓球。 */
          if (typeof opts.simulation.grabBallAt === "function") {
            var ballId = opts.simulation.grabBallAt(x, y);
            if (ballId !== null) {
              ballDrag = { id: ballId, pointer: event.pointerId, samples: [] };
              sample(ballDrag, event);
              if (event.cancelable) event.preventDefault();
              return;
            }
          }
          /* 礼物（雪景 1.2.5）：按住即抓起——拖着走，按住没动就松手＝打开；没有拖放接口的旧模拟照旧按下即开。 */
          if (typeof opts.simulation.grabGiftAt === "function") {
            var gid = opts.simulation.grabGiftAt(x, y);
            if (gid !== null) {
              giftDrag = { id: gid, pointer: event.pointerId, x0: x, y0: y, t0: event.timeStamp || 0, moved: false };
              if (event.cancelable) event.preventDefault();
              return;
            }
          } else if (typeof opts.simulation.openGiftAt === "function" && opts.simulation.openGiftAt(x, y)) return;
          /* SnowFX 4.1 · F15-a 可点灭的篝火（收尾轮真机：点燃后伙伴会坐到火边，排在伙伴抓取之后时第二次点击被当成抓伙伴、熄不灭——
           * 命中半径只有 22px，提到伙伴抓取之前）：命中（半径 ≤22px，模拟侧 campfireAt 判定并切换点燃／熄灭）
           * 排在「点树」之前；宿主控件守卫照旧在按下链最前。除 preventDefault 外不做任何事（Esc 不涉及）。 */
          if (typeof opts.simulation.campfireAt === "function" && opts.simulation.campfireAt(x, y)) {
            if (event.cancelable) event.preventDefault();
            return;
          }
          var bid = opts.simulation.grabBuddy(x, y);
          if (bid !== null) {
            buddyDrag = { id: bid, pointer: event.pointerId, lastT: event.timeStamp || 0 };
            if (event.cancelable) event.preventDefault();
            return;
          }
          /* 树拖拽（用户要求）：按住树即拖动；几乎没动的按下-抬起回放为 tap（摇树/掉礼物）。 */
          if (typeof opts.simulation.grabTreeAt === "function") {
            var tid = opts.simulation.grabTreeAt(x, y);
            if (tid !== null) {
              treeDrag = { id: tid, pointer: event.pointerId, x0: x, y0: y, t0: event.timeStamp || 0, moved: false };
              if (event.cancelable) event.preventDefault();
              return;
            }
          }
          /* 雪人拖拽：树之后、tap 之前抓取；无原位点按语义，松手即落 */
          if (typeof opts.simulation.grabSnowmanAt === "function") {
            var sid = opts.simulation.grabSnowmanAt(x, y);
            if (sid !== null) {
              snowDrag = { id: sid, pointer: event.pointerId, x0: x, y0: y };
              if (event.cancelable) event.preventDefault();
              return;
            }
          }
          if (typeof opts.simulation.tapTree === "function") opts.simulation.tapTree(x, y);
          /* Living Snow World（goal 8.5）：以上都没抓到、按在合法雪面上＝挖雪／推雪——拖动成沟、
           * 雪向前方与两侧成垄（物理在模拟侧按质量守恒转移）。宿主控件守卫在按下链最前，雪面
           * 互动不抢任何宿主事件；preventDefault 只为避免页面选字。 */
          if (typeof opts.simulation.surfaceSample === "function" && typeof opts.simulation.digSnow === "function" &&
              !isHostControl(event.target)) {
            for (var dgi = 0; dgi < surfaces.length; dgi++) {
              var dgS = surfaces[dgi], dgR = dgS && dgS.rect;
              if (!dgR || dgS.kind === "capsule" || (dgS.allowed && (dgS.allowed.snow === false || dgS.allowed.snowball === false))) continue;
              if (x < dgR.x || x >= dgR.x + dgR.width) continue;
              var dgSample = null;
              try { dgSample = opts.simulation.surfaceSample(dgi, x); } catch (e) { }
              if (!dgSample || y < dgSample.top - 14 || y >= dgSample.floor) continue;
              digDrag = { region: dgi, pointer: event.pointerId, lastX: x, armed: false };
              if (event.cancelable) event.preventDefault();
              return;
            }
          }
        });
        listen(opts.document, "pointermove", function (event) {
          if (opts.pointerWind === true) windSample(event);
          if (ballDrag) {
            if (event.pointerId !== ballDrag.pointer || !allowed() ||
                !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
            if (typeof opts.simulation.dragBall === "function") opts.simulation.dragBall(ballDrag.id, event.clientX, event.clientY);
            sample(ballDrag, event);
            return;
          }
          if (giftDrag) {
            if (event.pointerId !== giftDrag.pointer || !allowed() ||
                !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
            if (Math.abs(event.clientX - giftDrag.x0) > 5 || Math.abs(event.clientY - giftDrag.y0) > 5) giftDrag.moved = true;
            if (typeof opts.simulation.dragGift === "function") opts.simulation.dragGift(giftDrag.id, event.clientX, event.clientY);
            return;
          }
          if (treeDrag) {
            if (event.pointerId !== treeDrag.pointer || !allowed() ||
                !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
            if (Math.abs(event.clientX - treeDrag.x0) > 5 || Math.abs(event.clientY - treeDrag.y0) > 5) treeDrag.moved = true;
            if (typeof opts.simulation.dragTree === "function") opts.simulation.dragTree(treeDrag.id, event.clientX, event.clientY);
            return;
          }
          if (snowDrag) {
            if (event.pointerId !== snowDrag.pointer || !allowed() ||
                !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
            if (typeof opts.simulation.dragSnowman === "function") opts.simulation.dragSnowman(snowDrag.id, event.clientX, event.clientY);
            return;
          }
          if (digDrag) {
            if (event.pointerId !== digDrag.pointer || !allowed() || !Number.isFinite(event.clientX)) return;
            var ddx = event.clientX - digDrag.lastX;
            if (!digDrag.armed && Math.abs(ddx) > 6) digDrag.armed = true;
            if (digDrag.armed && Math.abs(ddx) >= 4) {
              try { opts.simulation.digSnow(digDrag.region, digDrag.lastX, event.clientX); } catch (e) { }
              digDrag.lastX = event.clientX;
            }
            return;
          }
          if (!buddyDrag || event.pointerId !== buddyDrag.pointer || !allowed() ||
              !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
          var t = event.timeStamp || 0, dt = buddyDrag.lastT ? Math.max(0.008, (t - buddyDrag.lastT) / 1000) : 1 / 60;
          buddyDrag.lastT = t;
          opts.simulation.dragBuddy(event.clientX, event.clientY, dt);
        });
        listen(opts.document, "pointerup", function (event) {
          if (ballDrag) {
            if (event.pointerId !== ballDrag.pointer) return;
            var held = ballDrag; ballDrag = null;
            sample(held, event);
            if (typeof opts.simulation.releaseBall === "function") opts.simulation.releaseBall(held.id, false);
            if (!allowed() || typeof opts.simulation.throwBall !== "function") return;
            /* 松手时手速够快才算「扔」：球带着指针速度飞出去，落到雪面砸散；慢慢松手只是挪位，球原地落下停住。 */
            var velocity = releaseVelocity(held.samples);
            if (velocity && Math.hypot(velocity.vx, velocity.vy) >= BALL_THROW_SPEED) opts.simulation.throwBall(held.id, velocity.vx, velocity.vy, true);
            return;
          }
          if (giftDrag) {
            if (event.pointerId !== giftDrag.pointer) return;
            var gdrag = giftDrag; giftDrag = null;
            /* 按住没动就松开＝点击：回放 openGiftAt（打开礼物）；拖过就按落点规则放下。 */
            if (!gdrag.moved && (!event.timeStamp || event.timeStamp - gdrag.t0 < 600) &&
                typeof opts.simulation.openGiftAt === "function" && opts.simulation.openGiftAt(event.clientX, event.clientY)) return;
            if (typeof opts.simulation.releaseGift === "function") opts.simulation.releaseGift();
            return;
          }
          if (snowDrag) {
            if (event.pointerId !== snowDrag.pointer) return;
            snowDrag = null;
            if (typeof opts.simulation.releaseSnowman === "function") opts.simulation.releaseSnowman();
            return;
          }
          if (treeDrag) {
            if (event.pointerId !== treeDrag.pointer) return;
            var drag = treeDrag; treeDrag = null;
            if (typeof opts.simulation.releaseTree === "function") opts.simulation.releaseTree();
            /* 原位按下-抬起=点击：回放 tapTree（摇树；连三次掉礼物）。 */
            if (!drag.moved && (!event.timeStamp || event.timeStamp - drag.t0 < 600) &&
                typeof opts.simulation.tapTree === "function") opts.simulation.tapTree(event.clientX, event.clientY);
            return;
          }
          if (digDrag) {
            if (event.pointerId !== digDrag.pointer) return;
            digDrag = null;
            return;
          }
          if (!buddyDrag || event.pointerId !== buddyDrag.pointer) return;
          buddyDrag = null;
          opts.simulation.releaseBuddy(event.clientX, event.clientY);
        });
        listen(opts.document, "pointercancel", function (event) {
          if (digDrag) {
            if (event.pointerId !== digDrag.pointer) return;
            digDrag = null;   /* 取消＝收手，沟保持现状（不回填） */
            return;
          }
          if (ballDrag) {
            if (event.pointerId !== ballDrag.pointer) return;
            endBallDrag();   /* 取消不算扔：球从手里落下停住，不砸散 */
            return;
          }
          if (giftDrag) {
            if (event.pointerId !== giftDrag.pointer) return;
            endGiftDrag();   /* 取消：礼物从手里放下 */
            return;
          }
          if (snowDrag) {
            if (event.pointerId !== snowDrag.pointer) return;
            snowDrag = null;
            if (typeof opts.simulation.releaseSnowman === "function") opts.simulation.releaseSnowman();
            return;
          }
          if (treeDrag) {
            if (event.pointerId !== treeDrag.pointer) return;
            treeDrag = null;
            if (typeof opts.simulation.releaseTree === "function") opts.simulation.releaseTree();
            return;
          }
          if (!buddyDrag || event.pointerId !== buddyDrag.pointer) return;
          buddyDrag = null;
          opts.simulation.releaseBuddy();
        });
      }
      surfaces.forEach(function (surface, region) {
        var rect = surface && surface.rect;
        if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width < 56 || rect.height < 56) return;
        if (surface.kind === "capsule" || (surface.allowed && surface.allowed.snowball === false)) return;
        if (opts.snowballs !== false && (surface.kind === "ledge" || surface.kind === "floor")) {
          var hover = null;
          function finishRoll() {
            var last = hover; hover = null;
            if (last && last.id && opts.snowmen && allowed()) opts.simulation.requestSnowman(region, last.id);
          }
          listen(opts.document, "pointermove", function (event) {
            if (opts.pointerWind === true) windSample(event);
            if (active || buddyDrag || event.pointerType !== "mouse" || event.buttons !== 0 || !allowed() ||
                !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY) || !Number.isFinite(event.timeStamp)) { hover = null; return; }
            var x = event.clientX, y = event.clientY;
            /* Living Snow World（goal 8.1）：命中窗跟随动态雪面（统一采样面，含雪丘顶）——基准从
             * 静态承载面换成动态雪面顶，52px 顶部余量不变（平面夹具逐位同旧行为；雪丘上命中窗
             * 随丘顶上移，丘顶与丘身从此可滚）。旧模拟没有 surfaceSample 时退回静态带（兼容）。 */
            var sample = null;
            if (typeof opts.simulation.surfaceSample === "function") {
              try { sample = opts.simulation.surfaceSample(region, x); } catch (e) { }
            }
            var floor = sample ? sample.floor : (surface.raised && x >= surface.raised.left && x < surface.raised.right ? surface.raised.y : rect.y + rect.height);
            var topBand = (sample ? sample.top : floor) - 52;
            if (x < rect.x || x >= rect.x + rect.width || y < topBand || y >= floor ||
                isHostControl(event.target)) {
              finishRoll(); return;
            }
            if (hover && (event.timeStamp - hover.time > 200 || Math.abs(x - hover.x) > 80)) finishRoll();
            if (!hover) { hover = { x: x, time: event.timeStamp, id: null }; return; }
            if (Math.abs(x - hover.x) < 3) return;
            var id = opts.simulation.rollSnow(region, hover.x, x, y, hover.id);
            if (!id) finishRoll();
            hover = { x: x, time: event.timeStamp, id: id };
          });
        }
        if (hasLedge && surface.kind !== "ledge") return;
        /* Scene menu needs horizontal room; vertical room can be as compact as the real composer
         * ledge (>= 64px) so the entry never disappears after unified-geometry surface changes. */
        if (!sceneButton && opts.sceneLabels && rect.width >= 152 && rect.height >= 64) {
          var actionNodes = [], right = rect.x + rect.width, bottom = rect.y + rect.height;
          sceneButton = opts.document.createElement("button");
          sceneButton.type = "button"; sceneButton.textContent = "⋯";
          sceneButton.setAttribute("aria-label", opts.sceneLabels.toggle);
          sceneButton.setAttribute("aria-expanded", "false");
          sceneButton.style.cssText = "position:fixed;z-index:3;left:" + (right - 28) + "px;top:" + (bottom - 28) + "px;width:28px;height:28px;pointer-events:auto;-webkit-app-region:no-drag";
          handles.push(sceneButton); opts.root.appendChild(sceneButton);
          /* F3 新三项的前端冷却（ms）；模拟提供 sceneActionLimits() 时以其为准，否则用本地值。 */
          var MENU_COOLDOWNS = { meteor: 8000, snowball: 1500, cannon: 3000 }, menuFired = {};
          function menuCooldown(action) {
            var fallback = MENU_COOLDOWNS[action];
            if (!Number.isFinite(fallback)) return null;
            if (typeof opts.simulation.sceneActionLimits === "function") {
              try {
                var value = opts.simulation.sceneActionLimits()[action];
                /* 审查 A P2-6：模拟给的是秒（0＝可用、Infinity＝不可用），这里统一成 ms。 */
                if (typeof value === "number") return value === Infinity ? Infinity : (Number.isFinite(value) ? Math.max(0, value * 1000) : fallback);
                if (value && Number.isFinite(value.cooldown)) return Math.max(0, value.cooldown);
              } catch (e) { }
            }
            return fallback;
          }
          function expand(open) {
            sceneButton.setAttribute("aria-expanded", String(open));
            actionNodes.forEach(function (button) {
              button.hidden = !open;
              if (open) {
                var action = button.getAttribute("data-zu-theme-scene-action"), cd = menuCooldown(action);
                if (Number.isFinite(cd)) button.disabled = Date.now() - (menuFired[action] || -1e12) < cd;
              }
            });
            if (open) armMenuKeys(sceneButton, function () { expand(false); });
            else disarmMenuKeys();
          }
          listen(sceneButton, "click", function () {
            if (allowed() && !active) expand(sceneButton.getAttribute("aria-expanded") !== "true");
          });
          ["snowman", "blizzard", "tree-add", "tree-clear", "plow", "sleigh", "reset", "meteor", "snowball", "cannon"].forEach(function (action) {
            if (action === "sleigh" && !opts.sleigh) return;
            if ((action === "snowman" || action === "blizzard" || action === "tree-add" || action === "tree-clear") &&
                typeof opts.simulation[({ snowman: "spawnSnowmanNow", blizzard: "triggerBlizzard", "tree-add": "addTree", "tree-clear": "clearTrees" })[action]] !== "function") return;
            /* F3：流星／雪球／炮要有模拟方法且给了场景标签才出现（旧 opts 不新增菜单项）。 */
            if ((action === "meteor" || action === "snowball" || action === "cannon") &&
                (typeof opts.simulation[({ meteor: "requestMeteor", snowball: "launchSnowball", cannon: "cannonFire" })[action]] !== "function" ||
                 typeof opts.sceneLabels[action] !== "string")) return;
            var button = opts.document.createElement("button");
            button.type = "button"; button.textContent = opts.sceneLabels[action]; button.hidden = true;
            button.setAttribute("data-zu-theme-scene-action", action);
            button.style.cssText = "position:fixed;z-index:3;left:" + (right - 132) + "px;top:" + (bottom - 60 - actionNodes.length * 32) + "px;width:132px;height:28px;pointer-events:auto;-webkit-app-region:no-drag;background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));border-radius:6px";
            listen(button, "click", function () {
              if (!allowed() || active || button.hidden || button.disabled) return;
              var cd = menuCooldown(action);
              if (Number.isFinite(cd) && Date.now() - (menuFired[action] || -1e12) < cd) return;
              var fired = true;
              if (action === "plow") opts.simulation.requestPlow("manual", region);
              else if (action === "sleigh") opts.simulation.requestSleigh("manual", region);
              else if (action === "snowman") opts.simulation.spawnSnowmanNow(region);
              else if (action === "blizzard") opts.simulation.triggerBlizzard();
              else if (action === "tree-add") opts.simulation.addTree();
              else if (action === "tree-clear") opts.simulation.clearTrees();
              /* F3：发射点取表面中点、feet 取表面底边；炮瞄向同一表面右侧 16px 内沿。 */
              else if (action === "meteor") fired = opts.simulation.requestMeteor(region) !== false;
              else if (action === "snowball") fired = opts.simulation.launchSnowball(rect.x + rect.width / 2, rect.y + rect.height, 240) !== false;
              else if (action === "cannon") fired = opts.simulation.cannonFire(rect.x + rect.width / 2, rect.y + rect.height,
                { x: rect.x + rect.width - 16, y: rect.y + rect.height }) !== false;
              else opts.simulation.resetScene();
              if (Number.isFinite(cd) && fired) { menuFired[action] = Date.now(); button.disabled = true; }
              expand(false); sceneButton.focus();
            });
            actionNodes.push(button); handles.push(button); opts.root.appendChild(button);
          });
        }
        if (opts.snowballs === false) return;
        var node = opts.document.createElement("button");
        node.type = "button"; node.className = "zu-theme-snow-handle";
        node.setAttribute("data-zu-theme-snow-handle", "");
        node.setAttribute("aria-label", typeof opts.label === "string" ? opts.label : "Create and roll a snowball");
        node.textContent = "❄";
        var keyboardBall = null, keyboardX = rect.x + 28;
        node.setAttribute("aria-keyshortcuts", opts.snowmen ? "ArrowLeft ArrowRight Shift+Enter" : "ArrowLeft ArrowRight");
        listen(node, "keydown", function (event) {
          if (event.isComposing || active || !allowed() || event.altKey || event.ctrlKey || event.metaKey) return;
          if (opts.snowmen && event.key === "Enter" && event.shiftKey) {
            event.preventDefault();
            if (!event.repeat && opts.simulation.requestSnowman(region)) ballSound();
            return;
          }
          if (keyboardBall === null || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
          var next = Math.max(rect.x + 28, Math.min(rect.x + rect.width - 28, keyboardX + (event.key === "ArrowLeft" ? -12 : 12)));
          if (opts.simulation.moveBall(keyboardBall, next)) { keyboardX = next; event.preventDefault(); }
        });
        if (opts.snowmen) {
          node.title = opts.stackLabel;
          node.setAttribute("aria-description", opts.stackLabel);
        }
        node.style.cssText = "position:fixed;z-index:2;left:" + rect.x + "px;top:" + (rect.y + rect.height - 28) + "px;width:28px;height:28px;pointer-events:auto;touch-action:none;app-region:no-drag;-webkit-app-region:no-drag";
        handles.push(node);
        listen(node, "pointerdown", function (event) {
          if (!allowed() || active || event.button !== 0 || !Number.isSafeInteger(event.pointerId) || !Number.isFinite(event.clientX) ||
              !Number.isFinite(event.clientY) || !Number.isFinite(event.timeStamp) || event.timeStamp < 0) return;
          try { node.setPointerCapture(event.pointerId); } catch (e) { return; }
          var x = Math.max(rect.x + 28, Math.min(rect.x + rect.width - 28, event.clientX));
          /* SnowTale mouseDown -> ballAt (SnowScene.swift:622-688): pressing on an existing ball
           * grabs it instead of creating a new one. The drag offset is anchored at the ball's own
           * position so the first pointermove does not teleport it. */
          var id = typeof opts.simulation.ballAt === "function" ? opts.simulation.ballAt(event.clientX, event.clientY) : null;
          var grabbed = id !== null && typeof opts.simulation.ballX === "function" ? opts.simulation.ballX(id) : null;
          if (id === null) id = opts.simulation.createBall(region, x);
          if (id === null) { try { node.releasePointerCapture(event.pointerId); } catch (e) { } return; }
          ballSound();
          active = { node: node, pointer: event.pointerId, ball: id, startX: Number.isFinite(grabbed) ? grabbed : x, pointerX: event.clientX, pointerY: event.clientY, samples: [] };
          sample(active, event); if (event.cancelable) event.preventDefault();
        });
        listen(node, "pointermove", function (event) {
          if (!active || active.node !== node || active.pointer !== event.pointerId) return;
          if (!allowed()) { end(false); return; }
          if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY) || !Number.isFinite(event.timeStamp)) return;
          var x = Math.max(rect.x + 28, Math.min(rect.x + rect.width - 28, active.startX + event.clientX - active.pointerX));
          if (opts.simulation.moveBall(active.ball, x, active.pointerY - event.clientY)) sample(active, event);
        });
        listen(node, "pointerup", function (event) {
          if (!active || active.node !== node || active.pointer !== event.pointerId) return;
          sample(active, event); end(true);
        });
        listen(node, "pointercancel", function (event) { if (active && active.node === node && active.pointer === event.pointerId) end(false); });
        listen(node, "lostpointercapture", function (event) { if (active && active.node === node && active.pointer === event.pointerId) end(false); });
        listen(node, "click", function (event) {
          if (event.detail !== 0 || !allowed() || active) return;
          var created = opts.simulation.createBall(region, rect.x + 28);
          if (created === null) return;
          keyboardBall = created; keyboardX = rect.x + 28;
          ballSound();
        });
        opts.root.appendChild(node);
      });
      listen(opts.window, "blur", function () { end(false); endBuddyDrag(); endTreeDrag(); endSnowDrag(); endBallDrag(); endGiftDrag(); digDrag = null; windReset(); });
      listen(opts.document, "visibilitychange", function () { if (!allowed()) { end(false); endBuddyDrag(); endTreeDrag(); endSnowDrag(); endBallDrag(); endGiftDrag(); digDrag = null; windReset(); } });
    }
  }
  /* 手柄消费的表面字段签名（2.1 A03-01）：kind/rect/raised/allowed.snowball——内容恒等的表面
   * （纯文本/外观热迁移每次给新数组）不再全拆全建，拖拽中的雪球、展开的菜单、焦点不被打断。 */
  function surfaceSignature(list) {
    return (list || []).map(function (surface) {
      var rect = surface && surface.rect, raised = surface && surface.raised;
      return [surface && surface.kind, rect && rect.x, rect && rect.y, rect && rect.width, rect && rect.height,
        raised && raised.left, raised && raised.right, raised && raised.y,
        surface && surface.allowed && surface.allowed.snowball].join(",");
    }).join("|");
  }
  var surfacesSignature = surfaceSignature(surfaces);
  /* 宿主几何热迁移（provider.updateHost）：按新表面矩形原地重建手柄与监听——不丢失效订阅、不丢挂起态。
   * 以前没有这个方法，provider.updateHost 里的调用是空操作（每日巡检 2026-12-16 WDA-273）。
   * 2.1 A03-01：内容恒等的表面直接跳过重建。 */
  function updateSurfaces(next) {
    if (disposed || !mounted || !Array.isArray(next) || next.length > 16) return false;
    var signature = surfaceSignature(next);
    if (signature === surfacesSignature) { surfaces = next; return true; }
    surfacesSignature = signature;
    teardown();
    surfaces = next;
    try { arm(); } catch (e) { dispose(); return false; }
    if (suspended) suspend();   // 新手柄按各自初始隐显记账后再藏，resume 时逐个还原
    return true;
  }
  function suspend() {
    suspended = true;
    end(false); endBuddyDrag(); endTreeDrag(); endSnowDrag(); endBallDrag(); endGiftDrag();
    /* Remember each handle's own hidden state: scene action buttons are created hidden and must
     * stay hidden after resume; only the always-visible snow/sound/menu handles come back. */
    handles.forEach(function (node) { node.__zuHiddenBeforeSuspend = node.hidden; node.hidden = true; });
  }
  function resume() {
    suspended = false;
    handles.forEach(function (node) { node.hidden = node.__zuHiddenBeforeSuspend === true; });
  }
  return { mount: mount, dispose: dispose, suspend: suspend, resume: resume, updateSurfaces: updateSurfaces, armedHandles: function () {
    return handles.filter(function (node) { return !node.hidden && !node.disabled && node.isConnected !== false; }).length;
  } };
}
