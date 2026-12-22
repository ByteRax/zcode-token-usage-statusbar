/* Decoration layout allocator (SnowFX v2, DESIGN「布局和画面」).
 * Decides where auto-generated ornaments may rest. Per surface: the left 30% is the anchor side
 * that carries standing decorations (trees, snowmen), the middle 40% keeps the snow ridge
 * continuous and the right 30% is left to moving actors. Within a pane every item owns an
 * x-interval; auto items keep ≥8px from each other and from actors, stay off text / hot zones
 * (blocked) and inside supportSpan. All auto items of a pane together stay within 35% of the pane's
 * available width (gifts + standing decorations, the total projection DESIGN asks for). The budget is
 * strict (SnowFX v2.1 R2 · D): no kind is exempt, so a 120px pane takes one 40.32px tree and must delay the
 * next 18px gift; an auto tree reserves its mature width (or at most treeGrowthShare of the room the pane still
 * has) so growing never pushes the pane over. Capsules only take sparse dots (one per 56px
 * of flat top, ≥24px apart). User-placed items always win and never count against the auto budget.
 * Pure data: the simulation feeds surface facts and actor boxes, nothing here touches the DOM. */
/* treeGrowthShare: how much of a pane's remaining auto budget the growth reservation of auto trees may take in
 * total (split evenly between the trees destined for one surface); the rest stays available for gifts and dots. */
var ZU_SNOW_DECOR = { gap: 8, capsuleGap: 24, widthShare: 0.35, anchorShare: 0.3, capsulePer: 56, margin: 8, treeGrowthShare: 0.6, giftShare: 0.5 };

function zuSnowCreateDecorLayout() {
  var surfaces = Object.create(null), panes = Object.create(null), items = Object.create(null), nextSeq = 0;
  var anchorSides = Object.create(null);
  /* 锚侧判定（1.3.2 后段）：立件（树、雪人）锚在「请求点所在的那一侧」——请求点落在面的左 30% 锚左、
   * 右 30% 锚右；落在中段（老调用方给的比例点）按 paneKey＋面宽的确定性哈希二选一（以前恒左，用户的
   * 树和雪人全堆一侧）。返回 −1＝左、+1＝右。不取随机数：布局器是纯数据模块，模拟的「固定种子逐位复现」
   * 契约（W1）不能被打破。 */
  function anchorSide(s, reqX) {
    var span = s.spanR - s.spanL, share = ZU_SNOW_DECOR.anchorShare;
    if (!(span > 0)) return -1;
    var rel = (reqX - s.spanL) / span;
    if (rel < share) return -1;
    if (rel > 1 - share) return 1;
    var key = (s.paneKey === undefined || s.paneKey === null ? "" : String(s.paneKey)) + "|" + Math.round(span) + "|" + Math.round(s.spanL), h = 2166136261;
    for (var i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    if (anchorSides[key] === undefined) anchorSides[key] = ((h >>> 7) & 1) === 1 ? 1 : -1;
    return anchorSides[key];
  }
  function descriptor(region) { return surfaces[region] || null; }
  function isCapsule(s) { return s.kind === "capsule"; }
  function bucketOf(kind) { return kind === "gift" ? "gift" : "standing"; }
  function standing(kind) { return kind === "tree" || kind === "snowman"; }
  /* SnowFX 4.1 · F15-a：路灯（lamp）与篝火（campfire）计入「立件」预算桶（bucketOf 的 else 分支，
   * 不进 standing() 的锚侧落位——路灯沿地面铺开、篝火在中段，走通用落位候选）——与树、自动礼物
   * 共用 35% 严格总预算与 pane 间隔规则，不豁免首件；窄 pane 按「树 > 路灯 > 自动礼物」靠落位顺序
   * 隐藏（树在 configureTrees 先落位；超预算回收时 overBudget 礼物最先让位、树永不列）。 */
  /* Union length of the blocked intervals clipped to the support span. Overlapping, nested and
   * touching intervals merge first, so a region covered by two controls is subtracted once
   * (width 200 blocked by [20,80] and [40,100] leaves 120, not 80). */
  function blockedUnion(s) {
    var cuts = [], i, b, l, r;
    for (i = 0; i < s.blocked.length; i++) {
      b = s.blocked[i]; l = Math.max(s.spanL, b.x); r = Math.min(s.spanR, b.x + b.width);
      if (r > l) cuts.push([l, r]);
    }
    if (!cuts.length) return 0;
    cuts.sort(function (a, b) { return a[0] - b[0]; });
    var total = 0, start = cuts[0][0], end = cuts[0][1];
    for (i = 1; i < cuts.length; i++) {
      if (cuts[i][0] <= end) { if (cuts[i][1] > end) end = cuts[i][1]; }
      else { total += end - start; start = cuts[i][0]; end = cuts[i][1]; }
    }
    return total + end - start;
  }
  function measurePane(key) {
    var pane = panes[key] = { available: 0, auto: { gift: 0, standing: 0 }, actors: [] };
    Object.keys(surfaces).forEach(function (r) {
      var s = surfaces[r];
      if (s.paneKey !== key || isCapsule(s)) return;
      pane.available += Math.max(0, Math.max(0, s.spanR - s.spanL) - blockedUnion(s));
    });
  }
  /* Budgeted width of an item: what it reserved at placement (an auto tree reserves its mature
   * width), never less than what it visibly occupies right now. */
  function budgetHalfOf(it) { return it.budgetHalf > it.half ? it.budgetHalf : it.half; }
  function recount() {
    Object.keys(panes).forEach(function (key) { panes[key].auto = { gift: 0, standing: 0 }; });
    Object.keys(items).forEach(function (id) {
      var it = items[id];
      if (!it.user && panes[it.paneKey]) panes[it.paneKey].auto[bucketOf(it.kind)] += budgetHalfOf(it) * 2;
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
    /* The same clamp reserve() applied: never charge more than the pane can spare beyond the visible width. */
    var pane = panes[s.paneKey], share = req.reserveShare > 0 ? req.reserveShare : 1;
    var budgetHalf = req.reserveHalf > req.half ? Math.min(req.reserveHalf, Math.max(req.half, (pane.available * ZU_SNOW_DECOR.widthShare - pane.auto.gift - pane.auto.standing) * ZU_SNOW_DECOR.treeGrowthShare / (2 * share))) : req.half;
    if (!it) { it = items[req.id] = { id: req.id, kind: req.kind, region: req.region, paneKey: s.paneKey, x: x, half: req.half, budgetHalf: budgetHalf, user: user, seed: req.seed || 0, seq: ++nextSeq }; }
    else { it.x = x; it.half = req.half; it.budgetHalf = budgetHalf; it.region = req.region; it.paneKey = s.paneKey; it.kind = req.kind; it.user = user; }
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
        if (surfaces[it.region]) {
          var live = surfaces[it.region];
          it.paneKey = live.paneKey;
          /* The surface is still there but narrower: an item pushed past the support span is clamped
           * back inside (its position is otherwise kept). */
          if (it.x - it.half < live.spanL - 1e-9 || it.x + it.half > live.spanR + 1e-9) it.x = Math.max(live.spanL + it.half, Math.min(live.spanR - it.half, it.x));
          return;
        }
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
    /* Replace the soft blocks of every pane at once (SnowFX v2.1 R2 · P): a pane whose last
     * actor left is released here, so no stale footprint outlives its actor. */
    setActorMap: function (map) {
      Object.keys(panes).forEach(function (key) { panes[key].actors = []; });
      Object.keys(map || {}).forEach(function (key) { api.setActors(key, map[key]); });
    },
    /* Auto placement: rules apply. Returns { ok: true, x, zone } or { ok: false, reason }. */
    reserve: function (req) {
      var s = req && descriptor(req.region);
      if (!s || !Number.isFinite(req.x) || !(req.half > 0)) return { ok: false, reason: "support" };
      if (items[req.id]) return { ok: false, reason: "duplicate" };   /* reserve() only places new items; moving one goes through move()/put() */
      var pane = panes[s.paneKey], half = req.half, capsule = isCapsule(s), span = s.spanR - s.spanL;
      if (span < half * 2) return { ok: false, reason: "support" };
      if (capsule && autoCount(req.region) >= Math.max(0, Math.floor(span / ZU_SNOW_DECOR.capsulePer))) return { ok: false, reason: "budget" };
      /* Strict total width budget of the pane (gifts + standing together, nothing exempt): the
       * item is charged what it reserved — an auto tree its mature width, never more than
       * treeGrowthShare of the room the pane still has (split between the trees of one surface) and
       * never less than its visible width. So a 120px pane takes one 40.32px tree (charged the whole
       * 42px budget) and must delay the next 18px gift; on a 400px pane the tree reserves 84px for
       * growth and gifts keep 56px; a pane with no available width takes no new auto item at all. */
      var share = req.reserveShare > 0 ? req.reserveShare : 1;   /* siblings still to come on this surface share the room equally */
      var budgetHalf = req.reserveHalf > half ? Math.min(req.reserveHalf, Math.max(half, (pane.available * ZU_SNOW_DECOR.widthShare - pane.auto.gift - pane.auto.standing) * ZU_SNOW_DECOR.treeGrowthShare / (2 * share))) : half;
      if (pane.auto.gift + pane.auto.standing + budgetHalf * 2 > pane.available * ZU_SNOW_DECOR.widthShare + 1e-9) return { ok: false, reason: "budget" };
      /* Gifts are the "environmental dots" and give way first: on top of the total budget their own projection is capped at
       * giftShare of it, so a wide pane keeps breathing room in the middle instead of lining the whole top with presents. */
      if (req.kind === "gift" && pane.auto.gift + half * 2 > pane.available * ZU_SNOW_DECOR.widthShare * ZU_SNOW_DECOR.giftShare + 1e-9) return { ok: false, reason: "budget" };
      var gap = capsule ? ZU_SNOW_DECOR.capsuleGap : ZU_SNOW_DECOR.gap;
      var lo = s.spanL + half, hi = s.spanR - half, candidates = [];
      if (standing(req.kind) && !capsule) {
        /* 立件落两侧空地（1.3.2 后段，用户：雪人只在左侧雪堆上活动，请随机两侧都活动）——以前锚侧恒为左 30%，
         * 树和自动雪人全堆在左。现在按「请求点所在的那一侧」锚：请求点在左 30% 就锚左、在右 30% 就锚右，
         * 落位仍贴锚侧缘、不压遮挡、彼此留 gap；请求点落在中段（老调用方）按 pane 哈希二选一。 */
        var side = anchorSide(s, req.x);
        var anchorLo = side < 0 ? lo : s.spanR - span * ZU_SNOW_DECOR.anchorShare + half, anchorHi = side < 0 ? s.spanL + span * ZU_SNOW_DECOR.anchorShare - half : hi;
        if (anchorHi >= anchorLo) {
          candidates.push(Math.max(anchorLo, Math.min(anchorHi, req.x)), side < 0 ? s.spanL + half * 1.2 : s.spanR - half * 1.2, side < 0 ? anchorHi : anchorLo, (anchorLo + anchorHi) * 0.5);
          if (side < 0) hi = anchorHi; else lo = anchorLo;
        } else {
          /* 锚区（30%）放不下整棵树：落点仍贴锚侧（离锚侧缘不超过 1.2 个树宽），不退到整条面随便选。 */
          if (side < 0) hi = Math.max(lo, Math.min(hi, s.spanL + half * 2.4)); else lo = Math.min(hi, Math.max(lo, s.spanR - half * 2.4));
          candidates.push(side < 0 ? hi : lo, Math.max(lo, Math.min(hi, req.x)));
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
        var inLeftAnchor = x - s.spanL < span * ZU_SNOW_DECOR.anchorShare, inRightAnchor = s.spanR - x < span * ZU_SNOW_DECOR.anchorShare;
        return { ok: true, x: x, region: req.region, zone: inLeftAnchor || inRightAnchor ? "anchor" : "mid" };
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
    get: function (id) { return items[id] ? { x: items[id].x, half: items[id].half, region: items[id].region, paneKey: items[id].paneKey, kind: items[id].kind, user: items[id].user, budgetHalf: budgetHalfOf(items[id]) } : null; },
    /* Drop everything absent from `list`, adopt unknown entries as user items, refresh positions. */
    reconcile: function (list) {
      var seen = Object.create(null);
      (list || []).forEach(function (entry) {
        if (!entry) return;
        seen[entry.id] = true;
        var it = items[entry.id];
        if (!it) { this.put({ id: entry.id, kind: entry.kind, region: entry.region, x: entry.x, half: entry.half, auto: entry.auto === true }); return; }
        /* Known id: follow its entity — position and size, but also ownership (surface, pane, kind,
         * user flag). A stale region would keep colliding against the old pane and charging the
         * old pane's budget after the entity moved (SnowFX v2.1 R2 · P). */
        var user = entry.auto === true ? false : true;
        if (it.region !== entry.region || it.user !== user || (entry.kind && it.kind !== entry.kind)) {
          var s = descriptor(entry.region);
          if (!s || !Number.isFinite(entry.x)) return;
          it.region = entry.region; it.paneKey = s.paneKey; it.user = user;
          if (entry.kind) it.kind = entry.kind;
        }
        if (Number.isFinite(entry.x)) it.x = entry.x;
        if (entry.half > 0) it.half = entry.half;
      }, this);
      Object.keys(items).forEach(function (id) { if (!seen[id]) delete items[id]; });
      recount();
    },
    /* Panes whose auto items exceed the budget, with the auto items to delay in order: gifts first
     * (newest first), then auto snowmen — enough of them to get back inside the budget. Auto trees
     * are never listed: their growth is capped by maxHalfFor() and a re-layout re-places them. */
    overBudget: function () {
      var out = [];
      Object.keys(panes).forEach(function (key) {
        var pane = panes[key], width = pane.auto.gift + pane.auto.standing, budget = pane.available * ZU_SNOW_DECOR.widthShare;
        if (width <= budget + 1e-9) return;
        var order = [];
        Object.keys(items).forEach(function (id) { var it = items[id]; if (!it.user && it.paneKey === key && it.kind !== "tree") order.push(it); });
        order.sort(function (a, b) { return bucketOf(a.kind) === bucketOf(b.kind) ? b.seq - a.seq : (bucketOf(a.kind) === "gift" ? -1 : 1); });
        var evict = [], freed = 0;
        for (var i = 0; i < order.length && width - freed > budget + 1e-9; i++) { evict.push(order[i].id); freed += budgetHalfOf(order[i]) * 2; }
        if (evict.length) out.push({ paneKey: key, excess: width - budget, evict: evict });
      });
      return out;
    },
    /* Largest half an item may grow to without pushing its pane over the budget (Infinity for user
     * items). An auto tree gets what it reserved at placement. */
    maxHalfFor: function (id) {
      var it = items[id];
      if (!it || it.user) return Infinity;
      var pane = panes[it.paneKey];
      if (!pane) return it.half;
      return Math.max(it.half, Math.min(budgetHalfOf(it), (pane.available * ZU_SNOW_DECOR.widthShare - (pane.auto.gift + pane.auto.standing - budgetHalfOf(it) * 2)) / 2));
    },
    stats: function () {
      var out = { auto: { ratio: 0, width: 0, available: 0, maxPaneRatio: 0 }, user: { count: 0 }, items: 0, panes: {} };
      Object.keys(panes).forEach(function (key) {
        var width = panes[key].auto.gift + panes[key].auto.standing;
        out.panes[key] = { available: panes[key].available, gift: panes[key].auto.gift, standing: panes[key].auto.standing,
          ratio: panes[key].available > 0 ? width / panes[key].available : 0, actors: panes[key].actors.length };   /* 口径＝礼物＋立件合计（与预算检查同式） */
        if (width > 0) out.auto.maxPaneRatio = Math.max(out.auto.maxPaneRatio, out.panes[key].ratio);   /* 按 pane 取最大值，不用全局均值掩盖 */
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
