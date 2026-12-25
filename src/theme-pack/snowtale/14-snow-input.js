/* Own small edge handles only; the caller revokes them before releasing its lease. */

/* 宿主控件守卫（SnowFX v2 · I01）：按下／悬停落在这类元素上时一律不触发场景抓取（礼物、伙伴、树、雪人、
 * 滚雪），中文输入法、选区与复制、拖附件、发送／停止、弹窗、滚动条与全部 ARIA 控件都在其中。只做 closest
 * 选择器匹配，不读节点内容；选择器不合法时保守地当作宿主控件（放行给宿主）。
 * SnowFX 5.2 起唯一的例外：压在看得见的雪球球身内仍抓球（用户真机反馈：球停在输入框下沿时拖不动），见 zuSnowCreateInput。 */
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
    disarmClickSwallowSoon();
    if (!ballDrag) return;
    var id = ballDrag.id;
    ballDrag = null;
    if (typeof opts.simulation.releaseBall === "function") {
      try { opts.simulation.releaseBall(id, false); } catch (e) { }
    }
  }
  /* SnowFX 5.2（真机反馈：球停在输入框下沿、球身压在工具栏按钮上时拖不动）：指针落在宿主控件上时，按在看得见的
   * 球身内也抓球（球身之外照旧放行给宿主）。pointerdown 被 preventDefault 后宿主按钮在松手时仍会收到 click——
   * 抓球那一下的 click 用 window 捕获期的一次性监听吞掉；抓取结束（抬起／取消／失焦／失效）后撤销，兜底 2 秒。
   * 只吞 click，不动其它事件；撤销后不留监听。 */
  var swallow = null;
  function onSwallowedClick(event) {
    if (!swallow || !swallow.armed) return;
    swallow.armed = false;
    try { event.stopPropagation(); } catch (e) { }
    if (event.cancelable) event.preventDefault();
    disarmClickSwallowSoon();
  }
  function armClickSwallow() {
    /* 重新装上＝新的一次抓取：续期次数从头数（上一次抓取用掉的不带过来，收口审查第三轮）。 */
    if (swallow) { swallow.armed = true; swallow.drag = ballDrag; swallow.renewals = 0; return; }
    swallow = { armed: true, timer: null, delay: 0, drag: ballDrag, renewals: 0 };
    try { opts.window.addEventListener("click", onSwallowedClick, true); } catch (e) { swallow = null; return; }
    if (res) res.add("listeners", 1);
    disarmClickSwallowSoon(2000);
  }
  function disarmClickSwallowNow() {
    if (!swallow) return;
    if (swallow.timer !== null) { try { opts.window.clearTimeout(swallow.timer); } catch (e) { } }
    swallow = null;
    try { opts.window.removeEventListener("click", onSwallowedClick, true); } catch (e) { }
    if (res) res.add("listeners", -1);
  }
  /* 已排的撤销只会提前、不会推后：抬起后的那一个 click 在同一个任务里就到，下一个宏任务再拆监听。 */
  function disarmClickSwallowSoon(delay) {
    if (!swallow) return;
    var wait = delay === undefined ? 0 : delay;
    if (swallow.timer !== null && swallow.delay <= wait) return;
    if (swallow.timer !== null) { try { opts.window.clearTimeout(swallow.timer); } catch (e) { } }
    try {
      swallow.timer = opts.window.setTimeout(function () {
        if (!swallow) return;
        swallow.timer = null;
        /* 兜底到点时抓取还在进行（按住球不放超过 2 秒）：不拆，续期——松手那一下的 click 仍要吞。
         * 只认同一次抓取、最多续 15 次（30 秒）：抬起事件若被宿主中间层截走，球会跟手不放（既有问题），
         * 续期不能因此无限进行，否则之后任意一处无关 click 都会被吞一次（收口审查第二轮 R3）。 */
        if (ballDrag && ballDrag === swallow.drag && swallow.renewals < 15) { swallow.renewals++; disarmClickSwallowSoon(2000); return; }
        disarmClickSwallowNow();
      }, wait);
      swallow.delay = wait;
    } catch (e) { disarmClickSwallowNow(); }   /* 没有 setTimeout 的夹具：当场拆掉，不留监听 */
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
  function giftSound() {
    if (opts.bell && typeof opts.bell.play === "function") { try { opts.bell.play("gift"); } catch (e) { } }
  }
  /* F12 鼠标局部风（opts.pointerWind === true 才启用；schema 1.1.1 起默认开）：不新增监听，只挂在下面两处既有
   * document 级 pointermove 通道上。无任何拖拽的鼠标移动按 ≥80ms 一拍折算位移速度（钳 ±3000px/s，
   * ×0.25 后交给模拟 pointerPulse）。设置里写的是「扫过输入框」，所以输入框等宿主控件上一律照采（只是风，
   * 不拦截拖拽、选区与点击）；blur／隐藏即清采样，回来重新起测，不把陈旧位移当风速。 */
  var menuKeys = null, ptrState = null;
  /* SnowFX 5.2 R2（31-mouse-snow）：速度改成「最近 80ms 窗内首末采样的位移／时间」（匀速不衰减）＋跳变过滤（单次位移 >400px 或 dt<4ms 不采纳）
   * ＋档位滞回——125Hz 与 1000Hz 鼠标做同一个手势得到接近的速度；旧写法按 ≥80ms 一拍的位移折算，拍与拍之间的短促快扫
   * 整段漏掉、回报率不同结果也不同。分级（升档 250／900／2200 px/s）：慢速只扬粉、中速起沟、快速侵蚀雪脊并可能触发
   * 雪檐断裂与陡坡小雪崩。守卫不变：无拖拽、左键未按、非宿主控件上才侵蚀、不在 hardZones；pointerWind 关着时零行为；
   * 物理动作（挖沟／断裂通知）仍 80ms 一拍——1000Hz 下不逐事件挖雪。 */
  function windSample(event) {
    if (opts.pointerWind !== true || active || buddyDrag || ballDrag || giftDrag || treeDrag || snowDrag ||
        event.pointerType !== "mouse" || event.buttons !== 0 || !allowed() ||
        !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
    if (!ptrState) ptrState = raxSnowPointerCreate();
    var t = Number.isFinite(event.timeStamp) ? event.timeStamp : 0;
    if (ptrState.actX === undefined) { ptrState.actX = event.clientX; ptrState.actT = t; }   /* 起测点：下一拍的线段与 80ms 窗从这里起算 */
    var s = raxSnowPointerSample(ptrState, t, event.clientX, event.clientY);
    if (t - ptrState.actT < 80) return;   /* 风脉冲与物理动作同一个 80ms 拍（F12 限频契约不变：窗内不发） */
    if (!(s.speed > 1)) return;
    ptrState.actT = t;
    if (typeof opts.simulation.pointerPulse === "function") {
      try { opts.simulation.pointerPulse(event.clientX, event.clientY, s.vx * 0.25, s.vy * 0.25); } catch (e) { }
    }
    var ef = raxSnowPointerEffect(s.tier, s.speed);
    /* Living Snow World（goal 8.3 → SnowFX 5.2 第十二节 A）：扫过雪面改变地形——带走的雪一部分堆到下风侧
     * （windScour 按速度分档、质量守恒，带符号的 vx 分清下风侧）。命中判定用统一采样面；只在雪面上空 ≤30px 掠过时生效。
     * 模拟侧 windScour 的 600px/s 门槛不变（中速起沟）。
     * SnowFX 5.2（第二轮审查）：指针落在宿主控件（消息、按钮、输入框）上时不做扫风「侵蚀」——与挖沟路径同一道守卫；
     * 风本身照采（F12 契约）。判定只在真要侵蚀的那一拍才做：closest 要过三十多个选择器，不在每个 pointermove 上扫 DOM。 */
    var wFrom = ptrState.actX, wTo = event.clientX;   /* 这一拍扫过的线段：上一拍起点（或起测点）到当前位置 */
    ptrState.actX = event.clientX;
    if (s.speed <= 600 || (ef.trench <= 0 && ef.ridge <= 0) ||
        typeof opts.simulation.surfaceSample !== "function" || typeof opts.simulation.windScour !== "function" ||
        (typeof zuSnowIsHostControl === "function" && zuSnowIsHostControl(event.target))) return;
    var wHit = false;
    for (var wi = 0; wi < surfaces.length; wi++) {
      var ws = surfaces[wi], wr = ws && ws.rect;
      if (!wr || ws.kind === "capsule" || (ws.allowed && ws.allowed.snow === false)) continue;
      /* 一拍之间鼠标可能跨过一两百像素：沿线段每 16px 补一个采样点（最多 12 个），
       * 快扫留下的沟才是连续的一道，而不是只在终点挖一个坑。 */
      var wStep = wTo >= wFrom ? 16 : -16, wHits = 0;
      for (var sx = wTo; wHits < 12 && (wStep > 0 ? sx >= wFrom : sx <= wFrom); sx -= wStep, wHits++) {
        if (sx < wr.x || sx >= wr.x + wr.width) continue;
        var wSample = null;
        try { wSample = opts.simulation.surfaceSample(wi, sx); } catch (e) { }
        if (!wSample) continue;
        if (event.clientY >= wSample.top - 30 && event.clientY <= wSample.floor) {
          try { opts.simulation.windScour(wi, sx, s.vx, s.speed); wHit = true; } catch (e) { }
          /* SnowFX 5.2 R2：快扫（tier≥2）才可能震裂雪檐、带起陡坡的小雪崩——只入队唤醒，搬不搬质量由 28／29 判断。 */
          if (ef.avalanche > 0 && typeof opts.simulation.avalancheNotify === "function") { try { opts.simulation.avalancheNotify("mouse-fast", wi, sx, ef.avalanche); } catch (e) { } }
          if (ef.cornice > 0.25 && typeof opts.simulation.corniceNotify === "function") { try { opts.simulation.corniceNotify("mouse-fast", wi, sx, ef.cornice); } catch (e) { } }
        }
      }
      /* 多个承载面（输入框檐面＋地面）：这一面确有采样命中才收工，否则接着看下一个面。此前无条件 break，
       * 只有列表里第一个合格的面会被侵蚀——真实宿主里地面与檐面必有一个面扫不动（收口审查第二轮 R3）。 */
      if (wHit) break;
    }
  }
  function windReset() { ptrState = null; }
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
    disarmClickSwallowNow();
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
          /* 抓取还在，同一个指针又按下＝上一次的抬起丢了（球会跟手不放，既有问题）。记下：这次按下之后的抬起不是球的松手，
           * 续期到顶也不装回吞 click 的监听——那一下 click 是给宿主的（收口审查终审）。 */
          if (ballDrag && event.pointerId === ballDrag.pointer) ballDrag.orphan = true;
          if (!allowed() || active || buddyDrag || ballDrag || giftDrag || event.button !== 0 ||
              !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
          var x = event.clientX, y = event.clientY;
          /* SnowFX 5.2（真机反馈：球停在输入框下沿、球身压在工具栏按钮上时拖不动）：指针落在宿主控件上时，只有压在
           * 看得见的球身内（绘制半径，不含 r+8 的光环；控件背后与卡片内部的球不算）才抓球——控件上其余按下照旧放行给
           * 宿主，礼物／篝火／伙伴／树／雪人／挖雪在宿主控件上仍然一律不触发（I01 守卫不变）。 */
          if (isHostControl(event.target)) {
            /* 本层自己的句柄（⋯ 菜单按钮与菜单项也是 <button>）不算宿主控件上的按下：交给它们自己的监听，
             * 球身停在它们后面也不抢（同 Esc 的放行口径）。 */
            if (handles.indexOf(event.target) >= 0) return;
            var overId = typeof opts.simulation.grabBallAt === "function" ? opts.simulation.grabBallAt(x, y, true) : null;
            if (overId === null) return;
            ballDrag = { id: overId, pointer: event.pointerId, samples: [], onControl: true };
            sample(ballDrag, event);
            armClickSwallow();
            if (event.cancelable) event.preventDefault();
            return;
          }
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
          } else if (typeof opts.simulation.openGiftAt === "function" && opts.simulation.openGiftAt(x, y)) { giftSound(); return; }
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
              digDrag = { region: dgi, pointer: event.pointerId, lastX: x, armed: false, x0: x, y0: event.clientY, t0: event.timeStamp || 0 };   /* SnowFX 5.2：记按下时刻与位置——没拖动就松手＝点坑 */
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
            var held = ballDrag;
            /* 控件上起的抓取、续期到顶（按住超过 30 秒）后才松手：监听已被拆，装回这一个 click——上限只管「抬起事件丢了」，
             * 不该让按得久的用户一松手就误触球底下的按钮（收口审查第三轮）。抬起确实丢了（之后同一个指针又按下过）就不装回。
             * 装回后照旧下一个宏任务拆。 */
            if (held.onControl && !held.orphan && (!swallow || !swallow.armed)) armClickSwallow();
            ballDrag = null;
            disarmClickSwallowSoon();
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
                typeof opts.simulation.openGiftAt === "function" && opts.simulation.openGiftAt(event.clientX, event.clientY)) { giftSound(); return; }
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
            /* SnowFX 5.2（第十二节 B）：按住没动、600ms 内松手＝点击松雪出小坑（坑里的雪堆到两侧，质量守恒）；
             * 拖过（挖沟）或按太久才松不算点击。「没动」横竖都算：只看横向时，竖着拖很远再松手也会被当成点击（第二轮审查）。 */
            var poke = digDrag;
            digDrag = null;
            if (!poke.armed && allowed() && typeof opts.simulation.pokeSnow === "function" &&
                (event.timeStamp || 0) - poke.t0 <= 600 && Math.abs(event.clientX - poke.x0) <= 5 && Math.abs(event.clientY - poke.y0) <= 5) {
              try { opts.simulation.pokeSnow(poke.region, poke.x0); } catch (e) { }
            }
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
