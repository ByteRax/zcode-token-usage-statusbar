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
  var handles = [], bindings = [], active = null, buddyDrag = null, treeDrag = null, snowDrag = null, ballDrag = null, giftDrag = null, disposed = false, mounted = false, unwatch = null;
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
    end(false); endBuddyDrag(); endTreeDrag(); endSnowDrag(); endBallDrag(); endGiftDrag();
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
        });
        listen(opts.document, "pointermove", function (event) {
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
          if (!buddyDrag || event.pointerId !== buddyDrag.pointer) return;
          buddyDrag = null;
          opts.simulation.releaseBuddy(event.clientX, event.clientY);
        });
        listen(opts.document, "pointercancel", function (event) {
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
            if (active || buddyDrag || event.pointerType !== "mouse" || event.buttons !== 0 || !allowed() ||
                !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY) || !Number.isFinite(event.timeStamp)) { hover = null; return; }
            var x = event.clientX, y = event.clientY, floor = surface.raised && x >= surface.raised.left && x < surface.raised.right ? surface.raised.y : rect.y + rect.height;
            if (x < rect.x || x >= rect.x + rect.width || y < floor - 52 || y >= floor ||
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
          function expand(open) {
            sceneButton.setAttribute("aria-expanded", String(open));
            actionNodes.forEach(function (button) { button.hidden = !open; });
          }
          listen(sceneButton, "click", function () {
            if (allowed() && !active) expand(sceneButton.getAttribute("aria-expanded") !== "true");
          });
          ["snowman", "blizzard", "tree-add", "tree-clear", "plow", "sleigh", "reset"].forEach(function (action) {
            if (action === "sleigh" && !opts.sleigh) return;
            if ((action === "snowman" || action === "blizzard" || action === "tree-add" || action === "tree-clear") &&
                typeof opts.simulation[({ snowman: "spawnSnowmanNow", blizzard: "triggerBlizzard", "tree-add": "addTree", "tree-clear": "clearTrees" })[action]] !== "function") return;
            var button = opts.document.createElement("button");
            button.type = "button"; button.textContent = opts.sceneLabels[action]; button.hidden = true;
            button.setAttribute("data-zu-theme-scene-action", action);
            button.style.cssText = "position:fixed;z-index:3;left:" + (right - 132) + "px;top:" + (bottom - 60 - actionNodes.length * 32) + "px;width:132px;height:28px;pointer-events:auto;-webkit-app-region:no-drag;background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));border-radius:6px";
            listen(button, "click", function () {
              if (!allowed() || active || button.hidden) return;
              if (action === "plow") opts.simulation.requestPlow("manual", region);
              else if (action === "sleigh") opts.simulation.requestSleigh("manual", region);
              else if (action === "snowman") opts.simulation.spawnSnowmanNow(region);
              else if (action === "blizzard") opts.simulation.triggerBlizzard();
              else if (action === "tree-add") opts.simulation.addTree();
              else if (action === "tree-clear") opts.simulation.clearTrees();
              else opts.simulation.resetScene();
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
            if (!event.repeat && opts.simulation.requestSnowman(region) && opts.bell) opts.bell.ring();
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
          if (opts.bell) opts.bell.ring();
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
          if (opts.bell) opts.bell.ring();
        });
        opts.root.appendChild(node);
      });
      listen(opts.window, "blur", function () { end(false); endBuddyDrag(); endTreeDrag(); endSnowDrag(); endBallDrag(); endGiftDrag(); });
      listen(opts.document, "visibilitychange", function () { if (!allowed()) { end(false); endBuddyDrag(); endTreeDrag(); endSnowDrag(); endBallDrag(); endGiftDrag(); } });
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
