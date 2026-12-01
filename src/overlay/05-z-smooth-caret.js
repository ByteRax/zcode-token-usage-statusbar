  /* ---------- 平滑打字光标（specs/smooth-caret.md） ----------
   * FastDOM 测量与 DOM 变更分离：先批量测量选区与编辑器矩形，再统一写入 translate3d 与高度；
   * 仅作用于 ZCode 会话输入框（[data-testid="v4-composer-input"]，兼容 [data-testid="agent-input-box"] [contenteditable="true"]）。
   * 顶层零副作用：只声明变量与函数，由 12 分片 spawnInstance 末尾幂等调用 zuCaretBoot() 启动，
   * 换代清理在 03 分片 disposeOverlay 中调用 zuCaretDispose()。 */
  var ZU_CARET_ATTR = "data-zusage-smooth-caret";
  var ZU_CARET_HOST_ATTR = "data-zusage-caret-host";
  var ZU_CARET_VIS_ATTR = "data-zusage-caret-visible";
  var ZU_CARET_TYP_ATTR = "data-zusage-caret-typing";
  var ZU_CARET_CLS = "zu-smooth-caret";
  var ZU_CARET_SEL = "." + ZU_CARET_CLS;
  var ZU_CARET_BLOCK_RE = /^(P|DIV|BLOCKQUOTE|UL|OL|LI|PRE|H[1-6]|HR)$/i;
  var ZU_CARET_ZWSP_RE = /^[\u200b\ufeff]*$/;
  var ZU_CARET_STYLE =
    "[" + ZU_CARET_HOST_ATTR + '="1"]{position:relative!important}' +
    '[contenteditable="true"][' + ZU_CARET_ATTR + '="1"]{caret-color:transparent!important}' +
    ZU_CARET_SEL + "{position:absolute;inset:0 auto auto 0;width:2px;height:20px;border-radius:1px;" +
    "background:var(--zu-ui-c-primary,var(--color-primary,#669df6));" +
    "box-shadow:0 0 6px color-mix(in srgb,var(--zu-ui-c-primary,var(--color-primary,#669df6)) 55%,transparent);" +
    "will-change:transform,opacity;pointer-events:none;z-index:12;opacity:0;visibility:hidden;" +
    "transition:transform 75ms cubic-bezier(.22,1,.36,1),opacity 70ms ease}" +
    ZU_CARET_SEL + "[" + ZU_CARET_VIS_ATTR + '="1"]{opacity:1;visibility:visible;animation:zuCaretBlink 1.05s step-end infinite}' +
    ZU_CARET_SEL + "[" + ZU_CARET_VIS_ATTR + '="1"][' + ZU_CARET_TYP_ATTR + '="1"]{animation:none;opacity:1}' +
    "@keyframes zuCaretBlink{0%,100%{opacity:1}50%{opacity:0}}" +
    "@media (prefers-reduced-motion:reduce){" +
    ZU_CARET_SEL + "{transition:none!important}" +
    ZU_CARET_SEL + "[" + ZU_CARET_VIS_ATTR + '="1"]{animation:none!important;opacity:1!important}}';

  var zuCaretStyleEl = null;
  var zuCaretCtl = null;
  var zuCaretListeners = [];

  function zuCaretIsEnabled() {
    if (typeof mobileMode !== "undefined" && mobileMode) return false;
    if (typeof state === "object" && state && state.smoothCaret === 0) return false;
    return true;
  }

  function zuCaretSnapPx(value, dpr) {
    var v = Number(value) || 0;
    var d = Number(dpr);
    var scale = d > 0 && isFinite(d) ? Math.min(4, d) : 1;
    return Number((Math.round(v * scale) / scale).toFixed(3));
  }

  function zuCaretEnsureStyle() {
    if (typeof document === "undefined") return;
    var st = document.querySelector("style.zu-caret-style");
    if (st && st.getAttribute("data-zusage-caret-gen") !== String(MY_GEN)) {
      try { st.remove(); } catch (e) { }
      st = null;
    }
    if (!st) {
      st = document.createElement("style");
      st.className = "zu-caret-style";
      st.setAttribute("data-zusage-caret-gen", String(MY_GEN));
      st.textContent = ZU_CARET_STYLE;
      (document.head || document.documentElement).appendChild(st);
    }
    zuCaretStyleEl = st;
  }

  function zuCaretRemoveStyle() {
    try {
      if (zuCaretStyleEl && zuCaretStyleEl.parentNode) zuCaretStyleEl.parentNode.removeChild(zuCaretStyleEl);
    } catch (e) { }
    zuCaretStyleEl = null;
    if (typeof document !== "undefined") {
      try {
        document.querySelectorAll("style.zu-caret-style").forEach(function (el) {
          if (el.getAttribute("data-zusage-caret-gen") === String(MY_GEN)) el.remove();
        });
      } catch (e) { }
    }
  }

  function zuCaretCreateController() {
    var typTimer = 0, rafId = 0, blinkAt = 0;
    var pTyp = false, pRef = false, pScr = false;
    var mEpoch = 1, sEpoch = 1, edList = [], scanAt = 0;
    var mCache = typeof WeakMap === "function" ? new WeakMap() : null;
    var prevSt = typeof WeakMap === "function" ? new WeakMap() : null;
    var cNode = typeof WeakMap === "function" ? new WeakMap() : null;
    var sigCache = typeof WeakMap === "function" ? new WeakMap() : null;
    var eCache = typeof WeakMap === "function" ? new WeakMap() : null;

    function isDead() { return stale() || !zuCaretIsEnabled(); }
    function cAF() {
      if (rafId && typeof cancelAnimationFrame === "function") {
        try { cancelAnimationFrame(rafId); } catch (e) { }
      }
      rafId = 0;
    }
    function rAF(cb) {
      return typeof requestAnimationFrame === "function" ? requestAnimationFrame(cb) : 0;
    }
    function isEl(n) { return !!(n && n.nodeType === 1); }
    function isTxt(n) { return !!(n && n.nodeType === 3); }
    function isBr(n) { return !!(n && n.nodeName === "BR"); }
    function isBlockEl(n) { return !!(isEl(n) && ZU_CARET_BLOCK_RE.test(n.nodeName || n.tagName || "")); }
    function isDecoEl(n) {
      return !!(isEl(n) && !isBr(n) && (n.getAttribute && n.getAttribute("contenteditable") === "false" || (n.hasAttribute && n.hasAttribute("data-lexical-decorator"))));
    }
    function txtOf(n) { return (n && (n.data !== undefined ? n.data : n.nodeValue)) || ""; }
    function isBlankTxt(n) { return ZU_CARET_ZWSP_RE.test(txtOf(n)); }
    function noEdTxt(ed) { return !(ed.textContent && !ZU_CARET_ZWSP_RE.test(ed.textContent)); }
    function cnLen(n, d) { return n && n.childNodes ? n.childNodes.length : (d === undefined ? -1 : d); }
    function rectOf(n) { return n && typeof n.getBoundingClientRect === "function" ? n.getBoundingClientRect() : null; }
    function rectsOf(n) { return n && typeof n.getClientRects === "function" ? n.getClientRects() : null; }
    function setAttrIfChanged(el, k, v) {
      if (el && el.getAttribute && el.getAttribute(k) !== v) el.setAttribute(k, v);
    }
    function rmAttr(el, k) {
      if (el && el.hasAttribute && el.hasAttribute(k)) el.removeAttribute(k);
    }
    function prevSib(n) {
      if (!n) return null;
      if (n.previousSibling !== undefined) return n.previousSibling;
      var kids = n.parentNode && n.parentNode.childNodes;
      if (!kids) return null;
      for (var i = kids.length - 1; i > 0; i--) {
        if (kids[i] === n) return kids[i - 1];
      }
      return null;
    }
    function isQuickEmpty(ed, fn) {
      var ch = ed.children, cns = ed.childNodes;
      if (!ch && !cns) return noEdTxt(ed);
      if ((ch && ch.length > 1) || (cns && cns.length > 1) || (isTxt(fn) && !isBlankTxt(fn))) return false;
      var cur = (ch && ch[0]) || ed.firstChild || (cns && cns[0]) || null;
      for (var d = 0; d < 3; d++) {
        if (!cur || isBr(cur)) return true;
        if (isTxt(cur)) return isBlankTxt(cur);
        if (isDecoEl(cur)) return false;
        var k = cur.childNodes;
        if (!k || !k.length) return d < 2;
        if (k.length > 1) return false;
        cur = k[0];
      }
      return false;
    }
    function hasContent(ed) {
      if (!ed.childNodes) return !noEdTxt(ed);
      var st = [ed];
      for (var seen = 0; st.length && seen < 64;) {
        var list = st.pop().childNodes;
        for (var i = list ? list.length - 1 : -1; i >= 0; i--) {
          var ch = list[i];
          if (!ch) continue;
          if (++seen >= 64) return true;
          if (isTxt(ch)) { if (!isBlankTxt(ch)) return true; }
          else if (isEl(ch)) {
            if (isDecoEl(ch)) return true;
            if (ch.childNodes && ch.childNodes.length) st.push(ch);
          }
        }
      }
      return false;
    }
    function getMetrics(ed, force) {
      var rec = mCache ? mCache.get(ed) : null;
      if (rec && !force && rec[3] === mEpoch) return rec;
      var cs = typeof getComputedStyle === "function" ? getComputedStyle(ed) : null;
      var pf = function (k, d) { return parseFloat(cs && cs[k]) || d; };
      var fs = pf("fontSize", 14);
      var gh = Math.max(16, Math.min(24, Math.round(fs * 1.28)));
      var dh = Math.max(16, Math.min(28, pf("lineHeight", fs * 1.5)));
      rec = [pf("paddingLeft", 8), gh, pf("paddingTop", 8) + Math.max(0, Math.round((dh - gh) / 2)), mEpoch];
      if (mCache) mCache.set(ed, rec);
      return rec;
    }
    function measureBox(doc, ed, refresh, hasSel, range, isCol) {
      var edR = rectOf(ed);
      if (!edR) return { collapsed: false };
      var met = getMetrics(ed, refresh);
      var padL = met[0], gh = met[1], emptyTop = met[2];
      var NO_BOX = { collapsed: false };
      function mkBox(left, top, height) {
        if ((ed.scrollHeight || 0) > (ed.clientHeight || 0) + 2 && edR.height > 0 && (top < edR.top - 4 || top + height > edR.bottom + 6)) {
          return NO_BOX;
        }
        return { collapsed: true, left: left, top: top, height: height };
      }
      function mkR(r, l) { return mkBox(l !== undefined && l !== null ? l : r.left, r.top, r.height); }
      function saveProbe(r) {
        if (eCache && r && r.height > 0 && r.height < 36 && edR.height > 0) {
          eCache.set(ed, [r.left - edR.left, r.top - edR.top, r.height, mEpoch]);
        }
      }
      function okR(r, rt) {
        return !!(r && r.height > 0 && ((rt ? r.right : r.left) > 0 || r.top > 0));
      }
      function rRect(rg) {
        var rs = rectsOf(rg);
        return rs && rs.length ? rs[rs.length - 1] : rectOf(rg);
      }
      function elRect(el) {
        var ok = function (r) {
          return r && r.height > 0 && r.right > 0 && (typeof r.width === "number" ? r.width > 0 : typeof r.left !== "number" || r.right > r.left);
        };
        var rs = rectsOf(el);
        if (rs) {
          for (var i = rs.length - 1; i >= 0; i--) {
            if (ok(rs[i])) return rs[i];
          }
        }
        var b = rectOf(el);
        return ok(b) ? b : null;
      }
      function boxAfter(pr) {
        var h = Math.min(gh, pr.height || gh);
        return mkBox(pr.right, pr.top + Math.max(0, (pr.height - h) / 2), h);
      }
      function inlineRight(el, blk) {
        if (!isEl(el) || isBr(el) || (!blk && !isDecoEl(el) && isBlockEl(el))) return null;
        var pr = elRect(el);
        return pr ? boxAfter(pr) : null;
      }
      var prevRect = null;
      function findPrev(start, inc) {
        prevRect = null;
        if (!inc && (!start || start === ed || isBlockEl(start))) return null;
        for (var cur = start, chk = inc, s = 0; cur && cur !== ed && s < 24; s++) {
          if (chk) {
            chk = 0;
            if (isTxt(cur)) { if (!isBlankTxt(cur)) return cur; }
            else if (isEl(cur)) {
              var d = isDecoEl(cur);
              if (isBr(cur) || (!d && isBlockEl(cur))) return null;
              if ((prevRect = elRect(cur))) return cur;
              if (d) return null;
            }
          }
          var pv = prevSib(cur);
          if (pv) { cur = pv; chk = 1; continue; }
          var p = cur.parentNode;
          if (!p || p === ed || isBlockEl(p)) return null;
          cur = p;
        }
        return null;
      }
      function prevEnd(start, inc) {
        var n = findPrev(start, inc);
        if (!n) return null;
        if (isEl(n)) return boxAfter(prevRect);
        if (isTxt(n) && typeof doc.createRange === "function") {
          var str = txtOf(n);
          var end = str.length;
          while (end && ZU_CARET_ZWSP_RE.test(str[end - 1])) end--;
          if (!end) return null;
          try {
            var tr = doc.createRange();
            var tryAt = function (st, rt) {
              tr.setStart(n, st);
              tr.setEnd(n, end);
              var r = rRect(tr);
              return okR(r, rt) ? mkR(r, rt ? r.right : r.left) : null;
            };
            return tryAt(end, 0) || tryAt(end - 1, 1);
          } catch (e) { }
        }
        return null;
      }

      if (hasSel) {
        if (!isCol) return NO_BOX;
        if (range && ed.contains && ed.contains(range.startContainer)) {
          var sc = range.startContainer, so = range.startOffset, scIsEl = isEl(sc), scn = scIsEl ? sc.childNodes : null;
          var scParent = scIsEl ? sc : (sc && (sc.parentElement || sc.parentNode));
          var chip = scParent && scParent.closest ? scParent.closest('[contenteditable="false"],[data-lexical-decorator]') : null;
          var prevEl = !chip && scn && so > 0 ? scn[so - 1] : null;
          var box = chip && chip !== ed && ed.contains(chip) ? inlineRight(chip, 1) : (prevEl ? inlineRight(prevEl, 0) : null);
          var r0 = rRect(range);
          if (box && prevEl && isBlockEl(prevEl) && okR(r0) && r0.top >= box.top + box.height - 2) box = null;
          if (box) return box;
          if (okR(r0)) {
            if (!so || (isTxt(sc) && isBlankTxt(sc)) || (scIsEl && so > 0)) {
              var pv = scIsEl && so > 0 ? findPrev(scn[so - 1], 1) : findPrev(sc, 0);
              if (isEl(pv) && prevRect && Math.abs(r0.top - prevRect.top) < Math.max(gh, prevRect.height) && r0.left < prevRect.right - 2) {
                return mkR(r0, prevRect.right + 1);
              }
            }
            return mkR(r0);
          }
          var brBox = function (n, sgl) {
            var r = isBr(n) ? rectOf(n) : null;
            if (!okR(r)) return null;
            if ((!sgl || (scn && scn.length <= 1)) && isQuickEmpty(ed, sc)) saveProbe(r);
            return mkR(r);
          };
          if ((box = brBox(sc, 0) || (scIsEl && brBox(scn && scn[so], 1)))) return box;
          var cp = scIsEl && so > 0 ? (scn && scn[so - 1]) : null;
          var br = isBr(cp) ? rectOf(cp) : null;
          if (okR(br)) {
            var mg = (cp.hasAttribute && cp.hasAttribute("data-lexical-managed-linebreak")) || (scn && scn.length === 1);
            var sr = rectOf(sc);
            var left = sr && sr.left > 0 ? sr.left : br.left;
            var top = mg ? br.top : br.bottom;
            if (mg && scn && scn.length <= 1 && isQuickEmpty(ed, sc)) saveProbe({ left: left, top: top, height: br.height });
            return mkBox(left, top, br.height);
          }
          if ((box = cp ? prevEnd(cp, 1) : ((scIsEl && !so) || (isTxt(sc) && isBlankTxt(sc)) ? prevEnd(sc, 0) : null))) return box;
          if (scIsEl && sc !== ed && !so) {
            var sr2 = rectOf(sc);
            if (sr2 && (sr2.left > 0 || sr2.top > 0)) return mkBox(sr2.left, sr2.top, Math.min(gh, sr2.height || gh));
          }
        }
      }

      if (hasContent(ed)) return NO_BOX;
      var cached = eCache ? eCache.get(ed) : null;
      return cached && cached[3] === mEpoch
        ? mkBox(edR.left + cached[0], edR.top + cached[1], cached[2])
        : mkBox(edR.left + padL, edR.top + emptyTop, gh);
    }

    function resolveEditors(doc, ae, refresh) {
      var now = Date.now();
      if (!refresh && edList.length && now - scanAt < 1200) {
        var allOk = true;
        for (var i = 0; i < edList.length; i++) {
          if (!edList[i] || edList[i].isConnected === false) { allOk = false; break; }
        }
        var aeEditable = ae && (ae.isContentEditable || (ae.getAttribute && ae.getAttribute("contenteditable") === "true"));
        if (allOk && (!aeEditable || edList.indexOf(ae) >= 0)) return edList;
      }
      var list = [];
      try {
        var nodes = doc.querySelectorAll('[data-testid="v4-composer-input"],[data-testid="agent-input-box"] [contenteditable="true"]');
        for (var j = 0; j < nodes.length; j++) {
          var n = nodes[j];
          if (n && (n.isContentEditable || (n.getAttribute && n.getAttribute("contenteditable") === "true"))) {
            if (list.indexOf(n) < 0) list.push(n);
          }
        }
      } catch (e) { }
      edList = list;
      scanAt = now;
      return edList;
    }

    function measureSnapshot(refresh, checkScroll) {
      if (checkScroll === undefined) checkScroll = true;
      var doc = typeof document !== "undefined" ? document : null;
      if (isDead() || !doc || zuDocHidden()) return null;
      var ae = doc.activeElement;
      var editors = resolveEditors(doc, ae, refresh);
      if (!editors.length) return null;
      var sel = typeof doc.getSelection === "function" ? doc.getSelection() : null;
      var list = [];
      for (var i = 0; i < editors.length; i++) {
        var ed = editors[i];
        var host = ed.parentElement;
        if (!host) continue;
        var focused = ae === ed || !!(ae && ed.contains && ed.contains(ae));
        if (!focused) {
          if (sigCache) sigCache.delete(ed);
          var cc0 = cNode ? cNode.get(host) : null;
          var vis = cc0 && cc0.isConnected !== false
            ? (cc0.getAttribute && cc0.getAttribute(ZU_CARET_VIS_ATTR) === "1")
            : !!(host.querySelector && host.querySelector(ZU_CARET_SEL + "[" + ZU_CARET_VIS_ATTR + '="1"]'));
          if (!(host.hasAttribute && host.hasAttribute(ZU_CARET_HOST_ATTR)) || (ed.hasAttribute && ed.hasAttribute(ZU_CARET_ATTR)) || vis) {
            list.push([ed, host, false]);
          }
          continue;
        }
        var scrolledOnly = false;
        var rc = sel ? (sel.rangeCount || 0) : 0;
        var r0 = rc && typeof sel.getRangeAt === "function" ? sel.getRangeAt(0) : null;
        var col = r0 && r0.collapsed !== undefined ? r0.collapsed : (rc ? !!sel.isCollapsed : true);
        var fn = r0 && r0.endContainer !== undefined ? r0.endContainer : (rc ? sel.focusNode : null);
        var fo = r0 && typeof r0.endOffset === "number" ? r0.endOffset : (rc ? sel.focusOffset : -1);
        var cc = ed.children ? ed.children.length : cnLen(ed, 0);
        var fp = fn && fn !== ed ? fn.parentNode : null;
        var gp = fp && fp !== ed ? fp.parentNode : null;
        var lLen = fn && typeof fn.nodeValue === "string" ? fn.nodeValue.length : cnLen(fn, cc);
        var pn = fn && fn !== ed ? (isEl(fn) && fo > 0 ? (fn.childNodes && fn.childNodes[fo - 1]) || null : prevSib(fn) || (fp && !isBlockEl(fp) ? prevSib(fp) : null)) : null;
        var pk = pn && pn !== ed && !isTxt(pn) ? cnLen(pn, 0) : 0;
        var pSig = !pn || pn === ed ? -1 : (isTxt(pn) ? txtOf(pn).length : (pk + ":" + (!isBlockEl(pn) && (isDecoEl(pn) || pk <= 8) && typeof pn.textContent === "string" ? pn.textContent.length : 0)));
        var sigStr = [mEpoch, sEpoch, rc, col ? 1 : 0, fo, cc, lLen, cnLen(fp), cnLen(gp), pSig].join(":");
        var prev = sigCache ? sigCache.get(ed) : null;
        var same = !refresh && !!prev && ((ed.hasAttribute && ed.hasAttribute(ZU_CARET_ATTR)) || prev[4]) && prev[0] === sigStr && prev[1] === fn && prev[2] === pn;
        if (same && !checkScroll) continue;
        var hsl = host.scrollLeft || 0, hst = host.scrollTop || 0;
        var scKey = [ed.scrollLeft || 0, ed.scrollTop || 0, hsl, hst].join(",");
        if (same) {
          if (prev[3] === scKey) continue;
          scrolledOnly = true;
        }
        var measured = measureBox(doc, ed, refresh, rc > 0, r0, col);
        var hostRect = measured && measured.collapsed ? rectOf(host) : null;
        if (sigCache) sigCache.set(ed, [sigStr, fn, pn, scKey, !(measured && measured.collapsed && hostRect)]);
        list.push([ed, host, focused, measured, hostRect, host.clientLeft || 0, host.clientTop || 0, hsl, hst, isQuickEmpty(ed, fn), scrolledOnly]);
      }
      return list;
    }

    function applyMutations(snapList, isTyping) {
      if (isDead()) { teardown(); return; }
      var doc = typeof document !== "undefined" ? document : null;
      if (!snapList || !snapList.length || !doc) return;
      var dpr = (typeof window !== "undefined" && Number(window.devicePixelRatio)) || 1;
      for (var i = 0; i < snapList.length; i++) {
        var item = snapList[i];
        var ed = item[0], host = item[1], focused = item[2];
        var measured = item[3], hostRect = item[4], cl = item[5], ct = item[6], sl = item[7], st = item[8], empty = item[9], scrolledOnly = item[10];
        setAttrIfChanged(host, ZU_CARET_HOST_ATTR, "1");
        var caret = cNode ? cNode.get(host) : null;
        if (!caret || caret.parentElement !== host) caret = host.querySelector ? host.querySelector(ZU_CARET_SEL) : null;
        if (!caret) {
          caret = doc.createElement("div");
          caret.className = ZU_CARET_CLS;
          caret.setAttribute("aria-hidden", "true");
          caret.setAttribute("data-zusage-caret-gen", String(MY_GEN));
          host.appendChild(caret);
        }
        if (cNode) cNode.set(host, caret);
        if (!focused || !measured || !measured.collapsed || !hostRect) {
          rmAttr(caret, ZU_CARET_VIS_ATTR);
          rmAttr(ed, ZU_CARET_ATTR);
          continue;
        }
        var x = zuCaretSnapPx(measured.left - hostRect.left - cl + sl, dpr);
        var y = zuCaretSnapPx(measured.top - hostRect.top - ct + st, dpr);
        var h = Math.max(15, zuCaretSnapPx(measured.height || 18, dpr));
        var prev = prevSt ? prevSt.get(caret) : null;
        var cs = caret.style;
        var tr = "translate3d(" + x + "px, " + y + "px, 0)";
        var hs = h + "px";
        var moved = !prev || prev[0] !== x || prev[1] !== y;

        if (caret.getAttribute(ZU_CARET_VIS_ATTR) !== "1" || (prev && !prev[3] && empty) || scrolledOnly) {
          cs.transition = "none";
          cs.transform = tr;
          cs.height = hs;
          (function (node) {
            if (!rAF(function () { if (node.isConnected) node.style.transition = ""; })) node.style.transition = "";
          })(caret);
        } else {
          if (moved) cs.transform = tr;
          if (!prev || prev[2] !== h) cs.height = hs;
        }
        if (prevSt) prevSt.set(caret, [x, y, h, empty]);
        setAttrIfChanged(caret, ZU_CARET_VIS_ATTR, "1");
        setAttrIfChanged(ed, ZU_CARET_ATTR, "1");
        var now = Date.now();
        var ms = isTyping ? 420 : (prev && moved && now - blinkAt >= 60 ? 220 : 0);
        if (ms) {
          blinkAt = now;
          setAttrIfChanged(caret, ZU_CARET_TYP_ATTR, "1");
          if (typTimer) clearTimeout(typTimer);
          typTimer = setTimeout((function (node) {
            return function () {
              typTimer = 0;
              if (node && node.isConnected) node.removeAttribute(ZU_CARET_TYP_ATTR);
            };
          })(caret), ms);
          if (typTimer && typeof typTimer.unref === "function") typTimer.unref();
        }
      }
    }

    function teardown() {
      if (typTimer) { try { clearTimeout(typTimer); } catch (e) { } typTimer = 0; }
      cAF();
      blinkAt = scanAt = 0;
      pTyp = pRef = pScr = false;
      edList = [];
      if (typeof document === "undefined") return;
      try {
        document.querySelectorAll(ZU_CARET_SEL).forEach(function (n) { n.remove(); });
        document.querySelectorAll("[" + ZU_CARET_ATTR + "]").forEach(function (n) { n.removeAttribute(ZU_CARET_ATTR); });
        document.querySelectorAll("[" + ZU_CARET_HOST_ATTR + "]").forEach(function (n) { n.removeAttribute(ZU_CARET_HOST_ATTR); });
      } catch (e) { }
    }

    function bumpMetricsEpoch() {
      mEpoch += 1;
      scanAt = 0;
      if (typeof WeakMap === "function") eCache = new WeakMap();
    }
    function invalidateSelection() { sEpoch += 1; }
    function sync(isTyping, refresh, checkScroll) {
      if (isDead()) { teardown(); return; }
      applyMutations(measureSnapshot(refresh, checkScroll), isTyping);
    }
    function queue(isTyping, immediate, refresh, isScroll) {
      if (isDead()) return;
      pTyp = pTyp || !!isTyping;
      pRef = pRef || !!refresh;
      pScr = pScr || !!isScroll;
      cAF();
      var run = function () {
        var t = pTyp, r = pRef, s = pScr;
        pTyp = pRef = pScr = false;
        sync(t, r, s);
      };
      if (immediate) run();
      else {
        rafId = rAF(function () { rafId = 0; run(); });
        if (!rafId) run();
      }
    }

    return {
      teardown: teardown,
      bumpMetricsEpoch: bumpMetricsEpoch,
      invalidateSelection: invalidateSelection,
      measureSnapshot: measureSnapshot,
      applyMutations: applyMutations,
      sync: sync,
      queue: queue
    };
  }

  function zuCaretBindEvents() {
    if (zuCaretListeners.length || typeof document === "undefined") return;
    var add = function (target, type, fn, cap) {
      if (!target || typeof target.addEventListener !== "function") return;
      target.addEventListener(type, fn, !!cap);
      zuCaretListeners.push([target, type, fn, !!cap]);
    };
    var isTargetEditor = function (target) {
      if (!target || typeof document === "undefined") return false;
      var ae = document.activeElement;
      if (!ae) return false;
      return target === ae || (ae.contains && ae.contains(target)) || (target.contains && target.contains(ae));
    };
    var onSelection = function () { if (zuCaretCtl) { zuCaretCtl.invalidateSelection(); zuCaretCtl.queue(false, false, false, false); } };
    var onTyping = function () { if (zuCaretCtl) { zuCaretCtl.invalidateSelection(); zuCaretCtl.queue(true, false, false, false); } };
    var onFocus = function () { if (zuCaretCtl) { zuCaretCtl.invalidateSelection(); zuCaretCtl.queue(false, false, true, false); } };
    var onScroll = function (ev) {
      if (!zuCaretCtl) return;
      var st = ev && ev.target;
      if (st && (st === document || st === document.documentElement || st === document.body || !isTargetEditor(st))) return;
      zuCaretCtl.queue(false, false, false, true);
    };
    var onResize = function () { if (zuCaretCtl) { zuCaretCtl.bumpMetricsEpoch(); zuCaretCtl.queue(false, false, true, true); } };
    var onVis = function () { if (!zuDocHidden() && zuCaretCtl) { zuCaretCtl.invalidateSelection(); zuCaretCtl.queue(false, false, true, true); } };

    add(document, "selectionchange", onSelection, false);
    add(document, "input", onTyping, true);
    add(document, "keyup", onTyping, true);
    add(document, "compositionupdate", onTyping, true);
    add(document, "compositionend", onTyping, true);
    add(document, "focusin", onFocus, true);
    add(document, "focusout", onFocus, true);
    add(document, "scroll", onScroll, true);
    add(document, "visibilitychange", onVis, false);
    if (typeof window !== "undefined") {
      add(window, "resize", onResize, false);
      add(window, "blur", onFocus, false);
    }
  }

  function zuCaretUnbindEvents() {
    for (var i = 0; i < zuCaretListeners.length; i++) {
      var rec = zuCaretListeners[i];
      try { rec[0].removeEventListener(rec[1], rec[2], rec[3]); } catch (e) { }
    }
    zuCaretListeners = [];
  }

  function zuCaretBoot() {
    if (!zuCaretIsEnabled() || typeof document === "undefined") return;
    try { zuCaretEnsureStyle(); } catch (e) { }
    if (!zuCaretCtl) zuCaretCtl = zuCaretCreateController();
    zuCaretBindEvents();
    zuCaretCtl.queue(false, true, true, true);
  }

  function zuCaretDispose() {
    zuCaretUnbindEvents();
    if (zuCaretCtl) {
      try { zuCaretCtl.teardown(); } catch (e) { }
      zuCaretCtl = null;
    }
    zuCaretRemoveStyle();
  }

  function zuCaretSyncEnabled() {
    if (zuCaretIsEnabled()) zuCaretBoot();
    else zuCaretDispose();
  }
