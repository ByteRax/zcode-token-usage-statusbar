/* src/overlay/05-pet-menu-ui.js —— 宠物右键菜单组件 zuPetMenu（Pet 3.0 角色 B，specs/smart-pet-center-ui.md §7；
 * PC4 Beta 追加 D5 菜单清单 zuPetMenuD5Items 与快捷键门 zuPetMenuKeyGate，见下方专属小节）。
 * 文档级单例：open({anchorRect,title,subtitle,items,onSelect,opener}) → {close()}；close(restoreFocus)；isOpen()。
 * items：{id,label,disabled,reason,danger,sep,children:[{id,label,disabled,reason}]}；disabled 条目
 * aria-disabled + title=reason，选中忽略；children 为二级子菜单（播放动画分类）。
 * 定位按 anchorRect（指针坐标或元素 rect）先右下、底部溢出上翻、右侧溢出左翻、四周 8px 钳制；
 * 键盘：↑/↓/Home/End 在当前层可启用条目间循环、→ 开子菜单、← 收回、Enter/Space 选择、
 * Esc 逐级关闭、Tab 关闭，焦点归还 opener；外点 pointerdown / window resize 关闭。
 * 滚动条只在滚动时显示（v590）：空闲时滑块透明，滚动区收到 scroll 即加 .zu-pet3-scrolling，最后一次滚动
 * 800ms 后撤销；指针按在菜单内（拖滑块/按轨道）期间不隐藏。
 * 根 .zu-pet3-menu 挂 body：ZU_UI_ROOTS/no-drag/启动自清/OWN_LAYER_SEL 等九处登记归主 Agent
 * （roles/B-integration.md）；JS 侧先带内联 no-drag 兜底（同 .zu-pet-lib-dlg 先例）。
 * 顶层零副作用：本分片顶层只有 var/function 声明；不读 document/window、不起定时器、不注册监听。
 * 注意：宠物 actor 的右键事件接线是角色 C 第二轮的工作（05-pixel-mascot.js 不归 B 改），本组件
 * 只提供「被打开」的能力；anchorRect 可来自键盘打开（opener 元素 rect）。 */
var zuPetMenuEl = null;      /* 菜单根 .zu-pet3-menu（打开期间挂 body，关闭即摘除重建） */
var zuPetMenuList = null;    /* 一级条目滚动容器 */
var zuPetMenuSub = null;     /* 当前展开的二级容器（无展开为 null） */
var zuPetMenuParentBtn = null; /* 展开子菜单的父条目 */
var zuPetMenuState = null;   /* { items, onSelect, opener, onClose } */
var petMenuOpener = null;    /* 打开时的焦点元素，关闭时归还 */
var zuPetMenuScrollTimer = 0;    /* 滚动条空闲计时器句柄（0 = 无），见 petMenuScrollArm */
var zuPetMenuScrollHeld = false; /* 指针按在菜单内（拖滑块/按轨道）期间滚动条不因无 scroll 而隐藏 */
function petMenuDoc() { return typeof document !== "undefined" ? document : null; }
function petMenuWin() { return typeof window !== "undefined" ? window : null; }
function petMenuStale() { return typeof stale === "function" && stale(); }

/* ---------- 渲染 ---------- */
function petMenuItemEl(it) {
  var doc = petMenuDoc();
  var b = doc.createElement("button");
  b.type = "button";
  b.className = "zu-pet3-menu-item" + (it.danger ? " zu-pet3-danger" : "");
  b.setAttribute("role", "menuitem");
  b.setAttribute("tabindex", "-1");
  b.setAttribute("data-id", String(it.id));
  b.textContent = it.label == null ? "" : String(it.label);
  if (it.disabled) {
    b.setAttribute("aria-disabled", "true");
    if (it.reason) b.setAttribute("title", String(it.reason));
  }
  if (it.children && it.children.length) {
    b.setAttribute("aria-haspopup", "true");
    b.setAttribute("aria-expanded", "false");
    b.classList.add("zu-pet3-haschild");
  }
  return b;
}
function petMenuRenderItems(container, items) {
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    if (it && it.sep) {
      var sp = petMenuDoc().createElement("div");
      sp.className = "zu-pet3-menu-sep";
      sp.setAttribute("role", "separator");
      container.appendChild(sp);
      continue;
    }
    container.appendChild(petMenuItemEl(it || {}));
  }
}
function petMenuRender() {
  if (!zuPetMenuEl || !zuPetMenuState) return;
  var st = zuPetMenuState;
  var sub = zuPetMenuSub, parent = zuPetMenuParentBtn;
  if (sub && parent) {   /* 只重绘子菜单层（父条目 children 不变） */
    var it = null;
    var list = st.items || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && parent.getAttribute("data-id") === String(list[i].id)) { it = list[i]; break; }
    }
    sub.innerHTML = "";
    petMenuRenderItems(sub, (it && it.children) || []);
  }
}
/* 当前导航层（子菜单展开时为其条目，否则一级条目）中可启用的条目 */
function petMenuNavItems() {
  var root = zuPetMenuEl;
  if (!root) return [];
  var scope = zuPetMenuSub || zuPetMenuList;
  var all = scope ? scope.querySelectorAll(".zu-pet3-menu-item") : [];
  var out = [];
  for (var i = 0; i < all.length; i++) {
    if (all[i].getAttribute("aria-disabled") !== "true") out.push(all[i]);
  }
  return out;
}
function petMenuFocusItem(el) { try { if (el && el.focus) el.focus(); } catch (e) { } }

/* ---------- 激活 ---------- */
function petMenuOpenSub(parentBtn) {
  if (!zuPetMenuEl || !parentBtn || parentBtn.getAttribute("aria-haspopup") !== "true") return;
  petMenuCloseSub();
  var doc = petMenuDoc();
  var sub = doc.createElement("div");
  sub.className = "zu-pet3-sub";
  sub.setAttribute("role", "menu");
  sub.setAttribute("tabindex", "-1");
  sub.addEventListener("scroll", petMenuOnScroll, { passive: true });   /* 子菜单随根一起摘除，监听随之释放 */
  zuPetMenuEl.appendChild(sub);
  zuPetMenuSub = sub;
  zuPetMenuParentBtn = parentBtn;
  parentBtn.setAttribute("aria-expanded", "true");
  petMenuRender();
  petMenuPositionSub(parentBtn, sub);
  var nav = petMenuNavItems();
  petMenuFocusItem(nav[0]);
}
function petMenuCloseSub() {
  if (zuPetMenuParentBtn) { try { zuPetMenuParentBtn.setAttribute("aria-expanded", "false"); } catch (e) { } }
  if (zuPetMenuSub) { try { if (zuPetMenuSub.parentElement) zuPetMenuSub.remove(); } catch (e2) { } }
  zuPetMenuSub = null;
  zuPetMenuParentBtn = null;
}
function petMenuPositionSub(parentBtn, sub) {
  var win = petMenuWin();
  if (!win || typeof parentBtn.getBoundingClientRect !== "function") return;
  var r = null;
  try { r = parentBtn.getBoundingClientRect(); } catch (e) { return; }
  if (!r) return;
  var vw = win.innerWidth || 1024, vh = win.innerHeight || 768;
  var w = sub.offsetWidth || 140, h = sub.offsetHeight || 80;
  var left = r.right != null ? r.right : (r.left || 0) + (r.width || 0);
  if (left + w > vw - 8) left = (r.left || 0) - w;   /* 右侧放不下 → 左翻 */
  var top = r.top || 0;
  if (top + h > vh - 8) top = Math.max(8, vh - h - 8);
  left = Math.max(8, Math.min(left, vw - w - 8));
  top = Math.max(8, Math.min(top, vh - h - 8));
  sub.style.left = left + "px";
  sub.style.top = top + "px";
}
function petMenuActivate(el) {
  if (!el || !zuPetMenuState) return;
  if (el.getAttribute("aria-disabled") === "true") return;   /* disabled+reason：忽略选择 */
  if (el.getAttribute("aria-haspopup") === "true") { petMenuOpenSub(el); return; }
  var id = el.getAttribute("data-id");
  var cb = zuPetMenuState.onSelect;
  zuPetMenuClose(true);
  if (typeof cb === "function") { try { cb(id); } catch (e) { } }
}

/* ---------- 定位 ---------- */
function petMenuPosition(ar) {
  var root = zuPetMenuEl, win = petMenuWin();
  if (!root || !win) return;
  var vw = win.innerWidth || 1024, vh = win.innerHeight || 768;
  var w = root.offsetWidth || 180, h = root.offsetHeight || 220;
  var a = ar && typeof ar === "object" ? ar : {};
  var left = typeof a.left === "number" ? a.left : 0;
  var top = typeof a.top === "number" ? a.top : 0;
  if (typeof a.bottom === "number" && (a.height || 0) > 0) top = a.bottom;   /* 元素锚点：贴下缘 */
  if (left + w > vw - 8) left = left - w;   /* 右侧溢出 → 左翻 */
  if (top + h > vh - 8) top = top - h;      /* 底部溢出 → 上翻 */
  left = Math.max(8, Math.min(left, vw - w - 8));
  top = Math.max(8, Math.min(top, vh - h - 8));
  root.style.left = left + "px";
  root.style.top = top + "px";
}

/* ---------- 打开 / 关闭 ---------- */
function zuPetMenuOpen(opts) {
  var doc = petMenuDoc();
  if (!doc || !doc.body) return { close: function () { } };
  var o = opts && typeof opts === "object" ? opts : {};
  zuPetMenuClose(false);   /* 单例：先关旧的（不归还焦点，焦点即将转新菜单） */
  var root = doc.createElement("div");
  root.className = "zu-pet3-menu";
  root.setAttribute("role", "menu");
  root.setAttribute("tabindex", "-1");
  try { root.style.setProperty("-webkit-app-region", "no-drag"); } catch (eNd) { }
  var label = o.title == null ? "" : String(o.title);
  if (o.subtitle != null) label += "，" + String(o.subtitle);
  if (label) root.setAttribute("aria-label", label);
  var head = doc.createElement("div");
  head.className = "zu-pet3-menu-head";
  var t = doc.createElement("span");
  t.className = "zu-pet3-menu-title";
  t.textContent = o.title == null ? "" : String(o.title);
  head.appendChild(t);
  if (o.subtitle != null && o.subtitle !== "") {
    var sub = doc.createElement("span");
    sub.className = "zu-pet3-menu-sub";
    sub.textContent = String(o.subtitle);
    head.appendChild(sub);
  }
  root.appendChild(head);
  zuPetMenuList = doc.createElement("div");
  zuPetMenuList.className = "zu-pet3-menu-list";
  petMenuRenderItems(zuPetMenuList, o.items || []);
  root.appendChild(zuPetMenuList);
  zuPetMenuList.addEventListener("scroll", petMenuOnScroll, { passive: true });
  root.addEventListener("pointerdown", function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    zuPetMenuScrollHeld = true;   /* 拖滑块/按轨道期间滚动条保持可见，松手见 petMenuOnPointerUp */
  });
  root.addEventListener("click", function (e) {
    var target = e && e.target;
    var item = null;
    var n = target;
    while (n) { if (n.classList && n.classList.contains("zu-pet3-menu-item")) { item = n; break; } if (n === root) break; n = n.parentNode || (n._parent || null); }
    if (!item) return;
    if (e && e.preventDefault) e.preventDefault();
    if (e && e.stopPropagation) e.stopPropagation();
    petMenuActivate(item);
  });
  doc.body.appendChild(root);
  zuPetMenuEl = root;
  /* onClose：菜单任何路径关闭（handle.close / Esc / 外点 / Tab / resize / 选中 / 单例替换 / 旧代收尾）都同步通知一次，
   * 调用方不必再靠轮询 isOpen() 对账；抛错不影响关闭 */
  zuPetMenuState = { items: o.items || [], onSelect: o.onSelect, opener: o.opener || null, onClose: typeof o.onClose === "function" ? o.onClose : null };
  petMenuOpener = o.opener || (doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null);
  petMenuPosition(o.anchorRect);
  try { root.focus(); } catch (eF) { }
  doc.addEventListener("keydown", petMenuOnKey, true);
  doc.addEventListener("pointerdown", petMenuOutside, true);
  var win = petMenuWin();
  if (win && typeof win.addEventListener === "function") {
    win.addEventListener("resize", petMenuOnResize);
    win.addEventListener("pointerup", petMenuOnPointerUp, true);
    win.addEventListener("pointercancel", petMenuOnPointerUp, true);
    win.addEventListener("blur", petMenuOnPointerUp);
  }
  return { close: function (restoreFocus) { return zuPetMenuClose(restoreFocus); } };
}
function zuPetMenuClose(restoreFocus) {
  var doc = petMenuDoc();
  var win = petMenuWin();
  if (doc) {
    doc.removeEventListener("keydown", petMenuOnKey, true);
    doc.removeEventListener("pointerdown", petMenuOutside, true);
  }
  if (win && typeof win.removeEventListener === "function") {
    win.removeEventListener("resize", petMenuOnResize);
    win.removeEventListener("pointerup", petMenuOnPointerUp, true);
    win.removeEventListener("pointercancel", petMenuOnPointerUp, true);
    win.removeEventListener("blur", petMenuOnPointerUp);
  }
  petMenuCloseSub();
  petMenuScrollClear();
  zuPetMenuScrollHeld = false;
  var root = zuPetMenuEl;
  zuPetMenuEl = null; zuPetMenuList = null;
  var st = zuPetMenuState;
  zuPetMenuState = null;
  var opener = petMenuOpener;
  petMenuOpener = null;
  if (root) { try { if (root.parentElement) root.remove(); } catch (e) { } }
  if (restoreFocus !== false && opener && typeof opener.focus === "function") {
    try { opener.focus(); } catch (e2) { }
  }
  if (st && typeof st.onClose === "function") { try { st.onClose(); } catch (eC) { } }
  return !!(root || st);
}
/* ---------- 滚动条显隐（v590）：滚动时显示滑块，停手 800ms 隐藏 ---------- */
function petMenuScrollClear() {
  var win = petMenuWin();
  if (zuPetMenuScrollTimer && win) { try { win.clearTimeout(zuPetMenuScrollTimer); } catch (e) { } }
  zuPetMenuScrollTimer = 0;
}
function petMenuScrollHide() {
  var root = zuPetMenuEl;
  if (!root || typeof root.querySelectorAll !== "function") return;
  var marked = root.querySelectorAll(".zu-pet3-scrolling");
  for (var i = 0; i < marked.length; i++) marked[i].classList.remove("zu-pet3-scrolling");
}
function petMenuScrollArm() {
  petMenuScrollClear();
  var win = petMenuWin();
  if (!win || typeof win.setTimeout !== "function") return;
  zuPetMenuScrollTimer = win.setTimeout(function () {
    zuPetMenuScrollTimer = 0;
    if (!zuPetMenuState) return;
    if (petMenuStale()) { zuPetMenuClose(false); return; }   /* 热更旧代：自己收尾，不再碰 DOM */
    if (zuPetMenuScrollHeld) { petMenuScrollArm(); return; }   /* 还按着：等松手 */
    petMenuScrollHide();
  }, 800);
}
function petMenuOnScroll(e) {
  if (petMenuStale() || !zuPetMenuState) return;
  var t = e && e.target;
  if (t && t.classList && !t.classList.contains("zu-pet3-scrolling")) t.classList.add("zu-pet3-scrolling");
  petMenuScrollArm();
}
function petMenuOnPointerUp() {
  if (!zuPetMenuState || !zuPetMenuScrollHeld) return;
  zuPetMenuScrollHeld = false;
  if (!zuPetMenuScrollTimer) return;
  petMenuScrollClear();   /* 松手后位置不再变：不必再等空闲计时 */
  petMenuScrollHide();
}
function petMenuOnKey(e) {
  if (petMenuStale()) { zuPetMenuClose(false); return; }   /* 热更旧代不再吞键 */
  if (!zuPetMenuState) return;
  var k = e && e.key;
  if (k === "Escape") {
    if (e.preventDefault) e.preventDefault();
    if (e.stopPropagation) e.stopPropagation();
    if (zuPetMenuSub) petMenuCloseSub();   /* 先收子菜单，再关菜单 */
    else zuPetMenuClose(true);
    return;
  }
  if (k === "Tab") {
    if (e.preventDefault) e.preventDefault();
    if (e.stopPropagation) e.stopPropagation();
    zuPetMenuClose(true);
    return;
  }
  var nav = petMenuNavItems();
  if (!nav.length) return;
  var cur = null;
  var doc = petMenuDoc();
  try { cur = doc ? doc.activeElement : null; } catch (eA) { }
  var idx = nav.indexOf(cur);
  function moveAt(i) {
    if (e.preventDefault) e.preventDefault();
    if (e.stopPropagation) e.stopPropagation();
    petMenuFocusItem(nav[((i % nav.length) + nav.length) % nav.length]);
  }
  if (k === "ArrowDown") { moveAt(idx < 0 ? 0 : idx + 1); return; }
  if (k === "ArrowUp") { moveAt(idx < 0 ? nav.length - 1 : idx - 1); return; }
  if (k === "Home") { moveAt(0); return; }
  if (k === "End") { moveAt(nav.length - 1); return; }
  if (k === "ArrowRight") {
    if (cur && cur.getAttribute && cur.getAttribute("aria-haspopup") === "true") {
      if (e.preventDefault) e.preventDefault();
      petMenuOpenSub(cur);
    }
    return;
  }
  if (k === "ArrowLeft") {
    if (zuPetMenuSub) {
      if (e.preventDefault) e.preventDefault();
      var pb = zuPetMenuParentBtn;
      petMenuCloseSub();
      petMenuFocusItem(pb);
    }
    return;
  }
  if (k === "Enter" || k === " ") {
    var target = (cur && cur.classList && cur.classList.contains("zu-pet3-menu-item")) ? cur : nav[0];
    if (e.preventDefault) e.preventDefault();
    if (e.stopPropagation) e.stopPropagation();
    petMenuActivate(target);
  }
}
function petMenuOutside(e) {
  if (petMenuStale()) { zuPetMenuClose(false); return; }
  if (!zuPetMenuState) return;
  var t = e && e.target;
  var root = zuPetMenuEl;
  if (!root || !t) return;
  var inside = false;
  try { inside = root.contains(t); } catch (eC) { inside = false; }
  if (!inside) zuPetMenuClose(true);
}
function petMenuOnResize() {
  if (!zuPetMenuState) return;
  zuPetMenuClose(true);
}

/* ---------- D5 右键菜单清单（PC4 Beta，specs/05-ui-ux.md §交互细节） ----------
 * zuPetMenuD5Items(opts)：D5 逐项清单——聊天(T)、说句话、播放动画（二级：日常/工作/梗/睡眠等）、
 * 额度、查询天气、睡觉/醒来(S)、暂停/恢复陪伴、设置、设为主伙伴、下场；删除 IP 定位、独立梗
 * 一级菜单、碎碎念入口（「说句话」取代 V1 的「碎碎念」）。睡眠时禁用非唤醒/管理项并解释；
 * 暂停是临时运行态；下场不等同睡觉（不禁用，但保持可用）。
 * opts：{ asleep, paused, isPrimary, langEn, sleepingText, canChat, animChildren, pauseSupported }
 * ——全可缺省（缺省按清醒/未暂停/非主伙伴处理）；animChildren 由调用方（mascot 接线）按
 * zuPetAnim.categories 组装（id 形如 "anim:<动作>"，与 V1 契约一致）。 */
var ZU_PET_MENU_D5_IDS = ["chat", "say", "anim", "quota", "weather", "sleep", "pause", "settings", "primary", "exit"];
function zuPetMenuD5Items(opts) {
  var o = opts && typeof opts === "object" ? opts : {};
  var en = o.langEn === true;
  var asleep = o.asleep === true;
  var sleepTxt = o.sleepingText != null ? String(o.sleepingText) : (en ? "I'm sleeping" : "我在睡觉");
  var dis = function () { return { disabled: true, reason: sleepTxt }; };
  var items = [
    { id: "chat", label: en ? "Chat with me (T)" : "和我聊天(T)", disabled: asleep || o.canChat === false, reason: asleep ? sleepTxt : (o.canChat === false ? (en ? "Chat needs a newer main process" : "聊天需更新主进程后可用") : "") },
    { id: "say", label: en ? "Say a line" : "说句话", disabled: asleep, reason: asleep ? sleepTxt : "" },
    {
      id: "anim", label: en ? "Play animation ▸" : "播放动画 ▸",
      disabled: asleep || !o.animChildren, reason: asleep ? sleepTxt : (o.animChildren ? "" : (en ? "No playable animations" : "暂无可播放的动画")),
      children: o.animChildren || undefined
    },
    { id: "quota", label: en ? "Quota details" : "查看额度", disabled: asleep, reason: asleep ? sleepTxt : "" },
    { id: "weather", label: en ? "Check weather" : "查询天气", disabled: asleep, reason: asleep ? sleepTxt : "" },
    { id: "sleep", label: asleep ? (en ? "Wake up (S)" : "醒来(S)") : (en ? "Sleep (S)" : "睡觉(S)") },
    { id: "pause", label: (o.paused === true) ? (en ? "Resume companion" : "恢复陪伴") : (en ? "Pause companion" : "暂停陪伴"), disabled: o.pauseSupported === false, reason: o.pauseSupported === false ? (en ? "Pause needs a newer main process" : "暂停需更新主进程后可用") : "" },
    { sep: true },
    { id: "settings", label: en ? "Pet settings" : "设置" },
    { id: "primary", label: en ? "Set as primary" : "设为主伙伴", disabled: asleep || o.isPrimary === true, reason: asleep ? sleepTxt : (o.isPrimary === true ? (en ? "Already the primary pet" : "已经是主伙伴") : "") },
    { id: "exit", label: en ? "Send off" : "下场" },
  ];
  return items;
}
/* 快捷键门（T/S / 右键键开菜单共用；D5：只在合法焦点/悬停且无输入/IME/模态时触发，绝不吞宿主按键）。
 * 与 V1 判定模式一致（05-pixel-mascot 的 T/S 门同款）：非文本输入目标、无修饰键、非 IME 组合中、
 * 无模态（调用方经 opts.modalOpen 注入判定；本组件自己的菜单开着也算模态）。
 * 返回 true = 本组件要消费这个按键（调用方再 preventDefault/stopPropagation；本门自己不动事件），
 * false = 放行给宿主。hoverOk：宠物悬停态由调用方判定传入（组件不知道舞台）。 */
function zuPetMenuKeyGate(ev, opts) {
  if (!ev || typeof ev !== "object") return false;
  var o = opts && typeof opts === "object" ? opts : {};
  if (ev.ctrlKey || ev.altKey || ev.metaKey) return false;
  if (o.allowShift !== true && ev.shiftKey) return false;
  if (ev.isComposing === true) return false;
  var target = ev.target;
  if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.isContentEditable)) return false;
  if (typeof o.modalOpen === "function" && o.modalOpen()) return false;
  if (zuPetMenu.isOpen()) return false;   /* 菜单开着：按键归菜单导航，不作快捷键 */
  if (o.hoverOk === false) return false;  /* 未悬停宠物：不消费 */
  return true;
}

/* ---------- 门面（冻结接口 §5） ---------- */
var zuPetMenu = {
  open: function (opts) { return zuPetMenuOpen(opts); },
  close: function (restoreFocus) { return zuPetMenuClose(restoreFocus); },
  isOpen: function () { return !!zuPetMenuState; }
};
