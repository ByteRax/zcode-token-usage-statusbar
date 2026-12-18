/* Decoration layout allocator (SnowFX v2, DESIGN「布局和画面」).
 * Decides where auto-generated ornaments may rest. Per surface: the left 30% is the anchor side
 * that carries standing decorations (trees, snowmen), the middle 40% keeps the snow ridge
 * continuous and the right 30% is left to moving actors. Within a pane every item owns an
 * x-interval; auto items keep ≥8px from each other and from actors, stay off text / hot zones
 * (blocked) and inside supportSpan. All auto items of a pane together stay within 35% of the pane's
 * available width (gifts + standing decorations, the total projection DESIGN asks for); the first item
 * of a kind always fits, so every effect the user enabled still gets to show on narrow panes. Capsules only take sparse dots (one per 56px
 * of flat top, ≥24px apart). User-placed items always win and never count against the auto budget.
 * Pure data: the simulation feeds surface facts and actor boxes, nothing here touches the DOM. */
var ZU_SNOW_DECOR = { gap: 8, capsuleGap: 24, widthShare: 0.35, anchorShare: 0.3, capsulePer: 56, margin: 8 };

function zuSnowCreateDecorLayout() {
  var surfaces = Object.create(null), panes = Object.create(null), items = Object.create(null);
  function descriptor(region) { return surfaces[region] || null; }
  function isCapsule(s) { return s.kind === "capsule"; }
  function bucketOf(kind) { return kind === "gift" ? "gift" : "standing"; }
  function standing(kind) { return kind === "tree" || kind === "snowman"; }
  function measurePane(key) {
    var pane = panes[key] = { available: 0, auto: { gift: 0, standing: 0 }, actors: [] };
    Object.keys(surfaces).forEach(function (r) {
      var s = surfaces[r];
      if (s.paneKey !== key || isCapsule(s)) return;
      var span = Math.max(0, s.spanR - s.spanL), blocked = 0;
      s.blocked.forEach(function (b) { blocked += Math.max(0, Math.min(s.spanR, b.x + b.width) - Math.max(s.spanL, b.x)); });
      pane.available += Math.max(0, span - blocked);
    });
  }
  function recount() {
    Object.keys(panes).forEach(function (key) { panes[key].auto = { gift: 0, standing: 0 }; });
    Object.keys(items).forEach(function (id) {
      var it = items[id];
      if (!it.user && panes[it.paneKey]) panes[it.paneKey].auto[bucketOf(it.kind)] += it.half * 2;
    });
  }
  function autoCount(region) {
    var n = 0;
    Object.keys(items).forEach(function (id) { var it = items[id]; if (!it.user && it.region === region) n++; });
    return n;
  }
  function blockedAt(s, x0, x1) {
    for (var i = 0; i < s.blocked.length; i++) {
      var b = s.blocked[i];
      if (x1 > b.x - ZU_SNOW_DECOR.margin && x0 < b.x + b.width + ZU_SNOW_DECOR.margin) return true;
    }
    return false;
  }
  function conflicts(pane, x0, x1, gap, self) {
    var ids = Object.keys(items);
    for (var i = 0; i < ids.length; i++) {
      var it = items[ids[i]];
      if (it === self || it.paneKey !== pane) continue;
      var g = Math.max(gap, isCapsule(surfaces[it.region]) ? ZU_SNOW_DECOR.capsuleGap : ZU_SNOW_DECOR.gap);
      /* 1e-7 slack: an interval that starts exactly where the neighbour's gap ends does not conflict. */
      if (x0 < it.x + it.half + g - 1e-7 && it.x - it.half - g + 1e-7 < x1) return true;
    }
    var actors = panes[pane] ? panes[pane].actors : [];
    for (var a = 0; a < actors.length; a++) {
      if (x0 < actors[a].x + actors[a].half + ZU_SNOW_DECOR.gap - 1e-7 && actors[a].x - actors[a].half - ZU_SNOW_DECOR.gap + 1e-7 < x1) return true;
    }
    return false;
  }
  function register(req, x, user) {
    var s = surfaces[req.region], it = items[req.id];
    if (!it) { it = items[req.id] = { id: req.id, kind: req.kind, region: req.region, paneKey: s.paneKey, x: x, half: req.half, user: user, seed: req.seed || 0 }; }
    else { it.x = x; it.half = req.half; it.region = req.region; it.paneKey = s.paneKey; it.kind = req.kind; it.user = user; }
    recount();
    return it;
  }
  var api = {
    /* place(): the single entry the simulation calls. user:true → put(); otherwise reserve(). */
    place: function (req) { return req && req.user === true ? api.put(req) : api.reserve(req); },
    setSurfaces: function (list) {
      var next = Object.create(null), keys = Object.create(null);
      (list || []).forEach(function (entry) {
        if (!entry || !Number.isInteger(entry.region) || !(entry.spanR > entry.spanL)) return;
        next[entry.region] = { region: entry.region, role: entry.role || null, kind: entry.kind || "floor", paneKey: String(entry.paneKey === undefined || entry.paneKey === null ? "pane" : entry.paneKey),
          x0: entry.x0, x1: entry.x1, spanL: entry.spanL, spanR: entry.spanR, blocked: (entry.blocked || []).map(function (b) { return { x: b.x, width: b.width }; }) };
        keys[next[entry.region].paneKey] = true;
      });
      surfaces = next;
      var oldPanes = panes; panes = Object.create(null);
      Object.keys(keys).forEach(function (key) { measurePane(key); panes[key].actors = oldPanes[key] ? oldPanes[key].actors : []; });
      /* Keep every placed item where it is while its surface still exists. A user item whose surface
       * vanished moves to the first surface of the SAME pane (x clamped into its span) — never across
       * panes; with no surface left in its pane it is released, like every entity of a vanished surface. */
      Object.keys(items).forEach(function (id) {
        var it = items[id];
        if (surfaces[it.region]) { it.paneKey = surfaces[it.region].paneKey; return; }
        if (it.user) {
          var same = Object.keys(surfaces).map(Number).filter(function (r) { return surfaces[r].paneKey === it.paneKey; });
          if (same.length) { it.region = same[0]; var sf = surfaces[it.region]; it.x = Math.max(sf.spanL + it.half, Math.min(sf.spanR - it.half, it.x)); return; }
        }
        delete items[id];
      });
      recount();
    },
    setActors: function (paneKey, list) {
      var key = String(paneKey === undefined || paneKey === null ? "pane" : paneKey);
      if (!panes[key]) panes[key] = { available: 0, auto: { gift: 0, standing: 0 }, actors: [] };
      panes[key].actors = (list || []).filter(function (a) { return a && Number.isFinite(a.x) && Number.isFinite(a.half); }).map(function (a) { return { x: a.x, half: a.half }; });
    },
    /* Auto placement: rules apply. Returns { ok: true, x, zone } or { ok: false, reason }. */
    reserve: function (req) {
      var s = req && descriptor(req.region);
      if (!s || !Number.isFinite(req.x) || !(req.half > 0)) return { ok: false, reason: "support" };
      if (items[req.id]) return { ok: false, reason: "duplicate" };   /* reserve() only places new items; moving one goes through move()/put() */
      var pane = panes[s.paneKey], half = req.half, capsule = isCapsule(s), span = s.spanR - s.spanL;
      if (span < half * 2) return { ok: false, reason: "support" };
      if (capsule && autoCount(req.region) >= Math.max(0, Math.floor(span / ZU_SNOW_DECOR.capsulePer))) return { ok: false, reason: "budget" };
      /* Total width budget of the pane (gifts + standing together); the first item of a kind always
       * fits so an enabled effect always shows. */
      var bucket = bucketOf(req.kind);
      if (pane.auto[bucket] > 0 && pane.auto.gift + pane.auto.standing + half * 2 > pane.available * ZU_SNOW_DECOR.widthShare + 1e-9) return { ok: false, reason: "budget" };
      var gap = capsule ? ZU_SNOW_DECOR.capsuleGap : ZU_SNOW_DECOR.gap;
      var lo = s.spanL + half, hi = s.spanR - half, candidates = [];
      if (standing(req.kind) && !capsule) {
        var anchorHi = s.spanL + span * ZU_SNOW_DECOR.anchorShare - half;
        if (anchorHi >= lo) {
          candidates.push(Math.max(lo, Math.min(anchorHi, req.x)), s.spanL + half * 1.2, anchorHi, (lo + anchorHi) * 0.5);
          hi = anchorHi;
        } else {
          /* 锚区（左 30%）放不下整棵树：落点仍贴锚侧（离左缘不超过 1.2 个树宽），不退到整条面随便选。 */
          hi = Math.max(lo, Math.min(hi, s.spanL + half * 2.4));
          candidates.push(hi, Math.max(lo, Math.min(hi, req.x)));
        }
      } else candidates.push(Math.max(lo, Math.min(hi, req.x)));
      /* Stable-seed jitter: the same request always probes the same offsets in the same order. */
      var seed = (req.seed || 0) >>> 0;
      function next() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }
      for (var k = 1; k <= 8; k++) {
        var step = (half * 2 + gap) * k * (0.7 + 0.6 * next()) * (next() < 0.5 ? -1 : 1);
        candidates.push(Math.max(lo, Math.min(hi, req.x + step)));
      }
      /* Deterministic fallback sweep (item width + gap): whenever a slot exists on the span the
       * request succeeds instead of being delayed on a jitter miss. Jitter first keeps the spacing
       * uneven (有疏密); the grid only catches what the jitter missed. */
      for (var g = 1; g * (half * 2 + gap) <= span + half * 2 + gap && candidates.length < 96; g++) {
        candidates.push(Math.max(lo, Math.min(hi, req.x + g * (half * 2 + gap))));
        candidates.push(Math.max(lo, Math.min(hi, req.x - g * (half * 2 + gap))));
      }
      for (var c = 0; c < candidates.length; c++) {
        var x = candidates[c];
        if (x < lo - 1e-9 || x > hi + 1e-9) continue;
        if (blockedAt(s, x - half, x + half)) continue;
        if (conflicts(s.paneKey, x - half, x + half, gap, null)) continue;
        register(req, x, false);
        return { ok: true, x: x, region: req.region, zone: x - s.spanL < span * ZU_SNOW_DECOR.anchorShare ? "anchor" : (s.spanR - x < span * ZU_SNOW_DECOR.anchorShare ? "move" : "mid") };
      }
      return { ok: false, reason: "spacing" };
    },
    /* User placement (drag-drop, panel actions, entities the simulation already created): wins over
     * every rule, only clamped into supportSpan; never counted against the auto budget. */
    put: function (req) {
      var s = req && descriptor(req.region);
      if (!s || !Number.isFinite(req.x) || !(req.half > 0)) return { ok: false, reason: "support" };
      var x = Math.max(s.spanL + req.half, Math.min(s.spanR - req.half, req.x));
      register(req, x, req.auto !== true);
      return { ok: true, x: x, region: req.region };
    },
    /* Re-anchor an existing item (drag, growth, landing) without re-running the rules. */
    move: function (id, x, half) {
      var it = items[id];
      if (!it || !Number.isFinite(x)) return false;
      it.x = x; if (half > 0) it.half = half;
      recount();
      return true;
    },
    remove: function (id) { if (!items[id]) return false; delete items[id]; recount(); return true; },
    get: function (id) { return items[id] ? { x: items[id].x, half: items[id].half, region: items[id].region, user: items[id].user } : null; },
    /* Drop everything absent from `list`, adopt unknown entries as user items, refresh positions. */
    reconcile: function (list) {
      var seen = Object.create(null);
      (list || []).forEach(function (entry) {
        seen[entry.id] = true;
        if (items[entry.id]) this.move(entry.id, entry.x, entry.half);
        else this.put({ id: entry.id, kind: entry.kind, region: entry.region, x: entry.x, half: entry.half, auto: entry.auto === true });
      }, this);
      Object.keys(items).forEach(function (id) { if (!seen[id]) delete items[id]; });
      recount();
    },
    stats: function () {
      var out = { auto: { ratio: 0, width: 0, available: 0 }, user: { count: 0 }, items: 0, panes: {} };
      Object.keys(panes).forEach(function (key) {
        var width = panes[key].auto.gift + panes[key].auto.standing;
        out.panes[key] = { available: panes[key].available, gift: panes[key].auto.gift, standing: panes[key].auto.standing,
          ratio: panes[key].available > 0 ? width / panes[key].available : 0 };   /* 口径＝礼物＋立件合计（与预算检查同式） */
        out.auto.available += panes[key].available;
      });
      Object.keys(items).forEach(function (id) { out.items++; if (items[id].user) out.user.count++; });
      var widths = Object.keys(panes).map(function (key) { return [panes[key].auto.gift, panes[key].auto.standing]; });
      out.auto.gift = widths.reduce(function (sum, w) { return sum + w[0]; }, 0);
      out.auto.standing = widths.reduce(function (sum, w) { return sum + w[1]; }, 0);
      out.auto.width = out.auto.gift + out.auto.standing;
      out.auto.ratio = out.auto.available > 0 ? out.auto.width / out.auto.available : 0;
      return out;
    }
  };
  return api;
}
