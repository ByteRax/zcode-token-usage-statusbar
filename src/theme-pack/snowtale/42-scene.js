/* Complete PixiJS v8 WebGL2 GPU SnowTale scene.
 * Renders all 5 SnowTale feature groups on GPU using cached 2x Retina textures,
 * pooled sprites, dirty-checked Graphics, and a surface clip mask matching ZCode. */
function raxCreateSnowTaleScene(opts) {
  var Pixi = opts.Pixi, doc = opts.document, simulation = opts.simulation;
  var host = opts.host, assets = null, root = null, actorRoot = null, disposed = false;
  var appearance = (host && host.appearance) || "dark";
  var layers = null, animTime = 0, lastPileSig = "";
  var renderDpr = 1;
  /* Reusable GPU sprite pools (zero per-frame allocations) */
  var pools = { softFlakes: [], crystalFlakes: [], glints: [], clumps: [], sparkles: [], bursts: [], gifts: [], prizes: [], balls: [], parachutes: [] };
  var treeNodes = Object.create(null), buddyNodes = Object.create(null);
  var pileMesh = null, snowmanLayer = null, snowmanGfx = null, cannonGfx = null, meteorGfx = null, auroraGfx = null, sleighGfx = null;
  var sleighAura = null, plowBox = null, plowSprite = null, plowWaveGfx = null, plowWheels = [], plowBeacon = null;
  var groundPlowBox = null, groundPlowSprite = null, groundPlowWaveGfx = null, groundPlowWheels = [];
  var gridAcc = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  var stats = { visibleFlakes: 0, crystalCount: 0, flocCount: 0, softCount: 0, totalFlakes: 0, frames: 0,
    pileMode: "none", pileUploads: 0, pileVertices: 0, pileTriangles: 0, grid: gridAcc };

  var ORNAMENTS = [
    [-12, 20, 0xff3b30], [6, 23, 0xffd63d], [16, 17, 0xff9e33],
    [-8, 37, 0xffd63d], [9, 41, 0xff3b30], [0, 56, 0xffeba8]
  ];
  var HANG_SLOTS = [[-14, 20], [13, 23], [0, 28], [-11, 36], [11, 40], [-6, 48], [7, 52], [-3, 58], [4, 63]];

  function getSprite(pool, parent, tex, anchorX, anchorY, blend) {
    if (!parent) throw new Error("snow-scene: sprite pool parent missing for texture " + (tex && tex.label));
    var sp = pool._used < pool.length ? pool[pool._used] : null;
    if (!sp) {
      sp = new Pixi.Sprite(tex);
      parent.addChild(sp);
      pool.push(sp);
    } else if (sp.texture !== tex) {
      sp.texture = tex;
    }
    sp.anchor.set(anchorX === undefined ? 0.5 : anchorX, anchorY === undefined ? 0.5 : anchorY);
    sp.blendMode = blend || "normal";
    sp.tint = 0xffffff;
    sp.alpha = 1;
    sp.rotation = 0;
    sp.scale.set(1, 1);
    pool._used++;
    sp.visible = true;
    return sp;
  }
  function beginPools() {
    Object.keys(pools).forEach(function (k) { pools[k]._used = 0; });
  }
  function hideUnusedPools() {
    Object.keys(pools).forEach(function (k) {
      var arr = pools[k];
      for (var i = arr._used; i < arr.length; i++) arr[i].visible = false;
    });
  }
  function syncPiles(snapshot) {
    if (snapshot && snapshot.appearance) appearance = snapshot.appearance;
    if (!pileMesh) return;
    var sig = "";
    sig += appearance + "@" + renderDpr + "|";
    for (var p = 0; p < snapshot.piles.length; p++) {
      var pl = snapshot.piles[p], h = pl.heights;
      var sum = 0, mx = 0, weighted = 0;
      for (var i = 0; i < h.length; i++) { sum += h[i]; weighted += h[i] * (i + 1); if (h[i] > mx) mx = h[i]; }
      var rs = pl.raised ? (Math.round(pl.raised.left) + "," + Math.round(pl.raised.right) + "," + Math.round(pl.raised.y)) : "-";
      var bp = "";
      if (pl.baseProfile) { for (var bpi = 0; bpi < pl.baseProfile.length; bpi += Math.max(1, Math.floor(pl.baseProfile.length / 16))) bp += Math.round(pl.baseProfile[bpi] * 10) + ","; }
      sig += Math.round(pl.x0) + "," + Math.round(pl.x1) + "," + Math.round(pl.baseY) + "," + rs + "," + bp + ":" + sum.toFixed(2) + ":" + mx.toFixed(2) + ":" + weighted.toFixed(1) + "|";
    }
    if (sig === lastPileSig) return;
    lastPileSig = sig;
    pileMesh.update(snapshot.piles, appearance, renderDpr, 48);
    var ms = pileMesh.stats();
    stats.pileMode = ms.mode; stats.pileUploads = ms.uploads; stats.pileVertices = ms.vertices; stats.pileTriangles = ms.triangles;
  }
  function syncFlakes(snapshot) {
    var vw = (snapshot.viewport && snapshot.viewport.width) || (host.viewport && host.viewport.width) || 1280;
    var vh = (snapshot.viewport && snapshot.viewport.height) || (host.viewport && host.viewport.height) || 745;
    /* SnowTale textures already carry the warm-white core + warm-gold halo, so the sprite tint is
     * neutral white (light theme keeps a cooler tint for readability on a pale background). */
    var tintFar = appearance === "light" ? 0x8aa3be : 0xffffff;
    var tintMid = appearance === "light" ? 0x7692b2 : 0xffffff;
    var tintNear = appearance === "light" ? 0x6785a8 : 0xffffff;
    var lightAlphaMul = appearance === "light" ? 1.18 : 1.0;
    var visibleFlakes = 0, crystalCount = 0, flocCount = 0, softCount = 0;
    var surfs = host.surfaces || [];
    var sv = host.snowViewport || null;
    var hardZones = host.hardZones || [];
    var readingZones = host.readingZones || [];
    function smoothstep(e0, e1, x) {
      if (e1 <= e0) return x >= e1 ? 1 : 0;
      var t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    }
    function signedDist(fx, fy, ext, q) {
      var dx = Math.max(q.x - (fx + ext), (fx - ext) - (q.x + q.width));
      var dy = Math.max(q.y - (fy + ext), (fy - ext) - (q.y + q.height));
      return dx > 0 && dy > 0 ? Math.hypot(dx, dy) : Math.max(dx, dy);
    }
    function insideAnySurface(x, y) {
      for (var r = 0; r < surfs.length; r++) {
        var s = surfs[r], q = s.rect;
        if (x < q.x || x > q.x + q.width) continue;
        if (s.raised && x >= s.raised.left && x <= s.raised.right) {
          var rTop = Math.min(q.y, s.raised.y - 48);
          if (y >= rTop && y <= s.raised.y) return true;
          continue;
        }
        if (y >= q.y && y <= q.y + q.height) return true;
      }
      return false;
    }
    for (var gi = 0; gi < 9; gi++) gridAcc[gi] = 0;
    var dpr = Math.max(1, Math.min(2, renderDpr || 1));
    for (var i = 0; i < snapshot.flakes.length; i++) {
      var f = snapshot.flakes[i];
      if (sv) {
        if (f.x < sv.x || f.x > sv.x + sv.width || f.y < sv.y || f.y > sv.y + sv.height) continue;
      } else {
        if (!insideAnySurface(f.x, f.y)) continue;
      }
      var diam = Number.isFinite(f.diameter) && f.diameter > 0 ? f.diameter : (f.layer === 0 ? 1.2 : f.layer === 1 ? 2.6 : 4.8);
      var renderedPx = diam * dpr;
      var kind = f.vKind || (f.sparkle ? "crys" : f.layer === 0 ? "soft" : "floc");
      if (kind === "crys" && renderedPx < 11.5) kind = "floc";
      if (kind !== "soft" && renderedPx < 3.8) kind = "soft";
      var vCount = kind === "floc" ? 6 : 4;
      var vIdx = (Number.isInteger(f.variant) ? Math.abs(f.variant) : 0) % vCount;
      var key = "flake." + kind + "." + vIdx;
      var meta = assets.flakeMeta ? assets.flakeMeta(key) : { tex: assets.get(key) || assets.get("flake.soft"), cell: 64, coreFrac: 0.55 };
      var tex = meta.tex || assets.get("flake.soft");
      /* The atlas cell is much larger than the painted puff (soft r=19..21 inside a 64px cell),
       * and the radial gradient fades to ~25% intensity at half radius, so dividing by
       * cell*coreFrac rendered each flake far smaller than its physics diameter -- that is why
       * the live scene looked like pinpricks next to the settings preview. Scale by the real
       * bright core (about 60% of the painted radius) instead. */
      /* 2.6 over-amplified the warm-gold halo and made flakes read beige on dark UI. 1.9 keeps
       * the warm-white core solid while the halo stays a faint candle glow (SnowTale reference). */
      var baseScale = diam / Math.max(1, meta.cell * meta.coreFrac) * 1.9;
      var ext = Math.max(diam * 0.62, 1.5);
      var visWeight = 1;
      if (hardZones.length) {
        var minHard = Infinity;
        for (var h = 0; h < hardZones.length; h++) {
          var hd = signedDist(f.x, f.y, ext, hardZones[h]);
          if (hd < minHard) minHard = hd;
          if (minHard <= 0) break;
        }
        if (minHard <= 0) continue;
        visWeight *= smoothstep(0, 8, minHard);
      }
      if (readingZones.length) {
        var minRead = Infinity;
        for (var r2 = 0; r2 < readingZones.length; r2++) {
          var rd = signedDist(f.x, f.y, ext, readingZones[r2]);
          if (rd < minRead) minRead = rd;
        }
        var feather = f.layer === 0 ? 8 : f.layer === 1 ? 13 : 16;
        var rf = smoothstep(0, feather, minRead);
        visWeight *= f.layer === 0 ? (0.08 + 0.92 * rf) : rf;
      }
      if (visWeight <= 0.015) continue;
      var scaleX = baseScale, scaleY = baseScale, tumbleLight = 1;
      if (f.layer > 0) {
        var ph = f.tumblePhase || 0;
        var q = Number.isFinite(f.tumbleQ) ? f.tumbleQ : 0.56;
        var cosP = Math.cos(ph), sinP = Math.sin(ph);
        var proj = Math.sqrt(cosP * cosP + q * q * sinP * sinP);
        scaleX = baseScale * proj;
        scaleY = baseScale * (1 + 0.04 * sinP);
        tumbleLight = 0.88 + 0.12 * Math.abs(cosP);
      }
      var baseA = Number.isFinite(f.alphaBase) ? f.alphaBase : (f.layer === 0 ? 0.36 : f.layer === 1 ? 0.65 : 0.56);
      /* SnowTale applyVerticalFade (SnowScene.swift:1748-1757): hNorm = 1 - y/H (Swift y is
       * bottom-up), fade = 0.45 + 0.55*min(1, hNorm/0.75); size and alpha both scale by it, and
       * crystals twinkle tw = 0.62+0.38*sin(4.2t+3*phase). The 18px top entry fade is kept only
       * as a spawn softness so flakes never pop in at the viewport edge. */
      var svTop = sv ? sv.y : 0, svHeight = sv ? Math.max(1, sv.height) : Math.max(1, vh);
      var hNorm = Math.max(0, Math.min(1, 1 - (f.y - svTop) / svHeight));
      var fade = 0.45 + 0.55 * Math.min(1, hNorm / 0.75);
      var twinkle = kind === "crys" ? 0.62 + 0.38 * Math.sin(animTime * 4.2 + (f.phase || 0) * 3) : 1;
      var topFade = sv ? smoothstep(sv.y - 2, sv.y + 18, f.y) : 1;
      scaleX *= fade; scaleY *= fade;
      var alpha = Math.max(0, Math.min(1.0, baseA * lightAlphaMul * tumbleLight * twinkle * fade * visWeight * topFade));
      if (alpha <= 0.012) continue;
      var isNear = f.layer === 2;
      var sp = getSprite(isNear ? pools.crystalFlakes : pools.softFlakes, isNear ? layers.snowNear : layers.snowFar, tex);
      sp.position.set(f.x, f.y);
      sp.scale.set(scaleX, scaleY);
      sp.rotation = f.layer === 0 ? 0 : (f.rotation || 0);
      sp.tint = f.layer === 0 ? tintFar : f.layer === 1 ? tintMid : tintNear;
      sp.alpha = alpha;
      visibleFlakes++;
      if (kind === "crys") crystalCount++;
      else if (kind === "floc") flocCount++;
      else softCount++;
      var gx = Math.min(2, Math.max(0, Math.floor((f.x / Math.max(1, vw)) * 3)));
      var gy = Math.min(2, Math.max(0, Math.floor((f.y / Math.max(1, vh)) * 3)));
      gridAcc[gy * 3 + gx] += visWeight;
    }
    stats.visibleFlakes = visibleFlakes; stats.crystalCount = crystalCount; stats.flocCount = flocCount; stats.softCount = softCount;
    stats.totalFlakes = snapshot.flakes.length;
  }
  function syncTrees(snapshot) {
    var seen = Object.create(null);
    var baseTex = assets.get("tree.base"), starTex = assets.get("tree.star"), bulbTex = assets.get("bulb.glow");
    (snapshot.trees || []).forEach(function (tree) {
      var surface = host.surfaces[tree.region];
      if (!surface || surface.rect.width < 18) return;
      seen[tree.id] = true;
      var node = treeNodes[tree.id];
      if (!node) {
        var box = new Pixi.Container();
        var base = new Pixi.Sprite(baseTex); base.anchor.set(0.5, 86 / 88); box.addChild(base);
        var orns = ORNAMENTS.map(function (o) {
          var glow = new Pixi.Sprite(bulbTex); glow.anchor.set(0.5); glow.position.set(o[0], -o[1]); glow.tint = o[2]; glow.blendMode = "add"; glow.width = 11; glow.height = 11;
          var dot = new Pixi.Graphics(); dot.circle(o[0], -o[1], 2.3).fill({ color: o[2], alpha: 1 });
          box.addChild(glow); box.addChild(dot);
          return { glow: glow, dot: dot };
        });
        var hung = [];
        for (var hi = 0; hi < 9; hi++) {
          var hs = new Pixi.Sprite(assets.get("gift." + (hi % 4)));
          hs.anchor.set(0.5); hs.position.set(HANG_SLOTS[hi][0], -HANG_SLOTS[hi][1]); hs.visible = false;
          box.addChild(hs); hung.push(hs);
        }
        var star = new Pixi.Sprite(starTex); star.anchor.set(0.5); star.position.set(0, -76); box.addChild(star);
        layers.trees.addChild(box);
        node = treeNodes[tree.id] = { box: box, orns: orns, hung: hung, star: star };
      }
      var wantScale = tree.scale || (0.84 * (1 + (tree.growth || 0) * 0.14));
      var sc = Math.min(wantScale, Math.max(0.28, (surface.rect.height - 6) / 86), Math.max(0.28, (surface.rect.width - 4) / 58));
      var sway = snapshot.treeDrop && snapshot.treeDrop.id === tree.id ? Math.sin(snapshot.treeDrop.elapsed * 8) * 0.08 :
        tree.shakeT > 0 ? Math.sin(tree.shakeT * 38) * 0.11 * (tree.shakeT / 0.36) : 0;
      var tx = Math.max(surface.rect.x + 28 * sc, Math.min(surface.rect.x + surface.rect.width - 28 * sc, tree.x));
      /* SnowTale clearTreesOneByOne: 0.24s scale->0.05 + rotate 0.55 + fade, 0.18s stagger. */
      var removeK = tree.removingT !== null && tree.removingT !== undefined && tree.removingT > 0
        ? Math.min(1, tree.removingT / 0.24) : 0;
      node.box.position.set(tx, tree.baseY);
      node.box.scale.set(sc * (1 - 0.95 * removeK), sc * (1 - 0.95 * removeK));
      node.box.rotation = sway + 0.55 * removeK;
      node.box.alpha = 1 - removeK;
      for (var oi = 0; oi < node.orns.length; oi++) {
        var period = 1.1 + (oi % 3) * 0.36;
        var oa = 0.25 + 0.70 * (0.5 + 0.5 * Math.sin(animTime * Math.PI * 2 / period + (tree.phase || 0) + oi * 0.9));
        node.orns[oi].glow.alpha = oa; node.orns[oi].dot.alpha = Math.min(1, 0.5 + oa * 0.5);
      }
      var ss = 1.04 + 0.10 * Math.sin(animTime * Math.PI / 0.9 + (tree.phase || 0));
      node.star.scale.set(ss, ss);
      var list = tree.hungGifts || [];
      for (var h = 0; h < 9; h++) {
        var hsp = node.hung[h];
        if (h < list.length) {
          var item = list[h], pop = item.popT > 0 ? 1 + (item.popT / 0.24) * 0.33 : 1;
          hsp.texture = assets.get("gift." + (item.style % 4));
          hsp.scale.set(0.54 * pop, 0.54 * pop); hsp.visible = true;
        } else hsp.visible = false;
      }
    });
    Object.keys(treeNodes).forEach(function (id) {
      if (!seen[id]) { treeNodes[id].box.destroy({ children: true }); delete treeNodes[id]; }
    });
  }
  function syncBallsAndSnowmen(snapshot) {
    var bodyTex = assets.get("snowball.body"), speckTex = assets.get("snowball.specks");
    function draw3DBall(x, y, r, rot) {
      var b = getSprite(pools.balls, snowmanLayer, bodyTex);
      b.position.set(x, y); b.width = r * 2; b.height = r * 2; b.rotation = 0; b.alpha = 1;
      var s = getSprite(pools.balls, snowmanLayer, speckTex);
      s.position.set(x, y); s.width = r * 2; s.height = r * 2; s.rotation = rot || 0; s.alpha = 0.95;
    }
    (snapshot.balls || []).forEach(function (ball) { draw3DBall(ball.x, ball.y, ball.radius, ball.rotation); });
    snowmanGfx.clear();
    (snapshot.snowmen || []).forEach(function (man) {
      var radii = man.masses.map(function (m) { return Math.sqrt(m / (Math.PI * 0.7)); });
      var ys = [], y = man.bottomY, prev = 0;
      var bounce = man.wobbleT > 0 ? Math.abs(Math.sin(man.wobbleT * 24)) * 4 * (man.wobbleT / 0.45) : 0;
      radii.forEach(function (r, idx) { if (idx) y -= prev + r * 0.82; ys.push(y - bounce); prev = r; });
      radii.forEach(function (r, idx) { draw3DBall(man.x, ys[idx], r, idx * 1.1); });
      if (radii.length >= 2) {
        var B = radii[1], by = ys[1];
        [-1, 1].forEach(function (sx) {
          snowmanGfx.moveTo(man.x + sx * B * 0.85, by - B * 0.15).lineTo(man.x + sx * B * 1.75, by - B * 0.65);
          snowmanGfx.moveTo(man.x + sx * B * 1.4, by - B * 0.45).lineTo(man.x + sx * B * 1.55, by - B * 0.85);
        });
        snowmanGfx.stroke({ width: Math.max(1.2, B * 0.09), color: 0x6b4729, cap: "round" });
        for (var btn = 0; btn < 3; btn++) snowmanGfx.circle(man.x, by - B * (0.35 - 0.33 * btn), Math.max(0.8, B * 0.07)).fill({ color: 0x141414 });
      }
      var R = radii[radii.length - 1], hy = ys[ys.length - 1];
      /* Red scarf + fluttering tail */
      snowmanGfx.roundRect(man.x - R * 0.85, hy + R * 0.68, R * 1.7, Math.max(1.5, R * 0.3), R * 0.12).fill({ color: 0xd1292e });
      var flutter = Math.sin(animTime * 3.5 + man.id) * 1.2;
      snowmanGfx.moveTo(man.x + R * 0.3, hy + R * 0.92).lineTo(man.x + R * 0.58, hy + R * 0.92)
        .lineTo(man.x + R * 0.68 + flutter, hy + R * 1.62).lineTo(man.x + R * 0.40 + flutter, hy + R * 1.62).closePath().fill({ color: 0xd1292e });
      /* Eyes + 5-dot coal smile */
      snowmanGfx.circle(man.x - R * 0.3, hy - R * 0.22, Math.max(1, R * 0.09)).fill({ color: 0x141414 });
      snowmanGfx.circle(man.x + R * 0.3, hy - R * 0.22, Math.max(1, R * 0.09)).fill({ color: 0x141414 });
      for (var sm = 0; sm < 5; sm++) {
        var sa = Math.PI * (0.2 + 0.15 * sm);
        snowmanGfx.circle(man.x + Math.cos(sa) * R * 0.42, hy + Math.sin(sa) * R * 0.42 + R * 0.05, Math.max(0.7, R * 0.05)).fill({ color: 0x1a1a1a });
      }
      /* Carrot nose */
      snowmanGfx.moveTo(man.x + R * 0.02, hy - R * 0.06).lineTo(man.x + R * 0.78, hy + R * 0.04).lineTo(man.x + R * 0.02, hy + R * 0.12).closePath().fill({ color: 0xf58521 });
      /* Top hat + red ribbon band */
      var brimH = Math.max(2.2, R * 0.22), crownH = R * 0.85, bandH = Math.max(1.6, R * 0.18);
      snowmanGfx.roundRect(man.x - R * 0.775, hy - R * 0.88 - brimH / 2, R * 1.55, brimH, R * 0.08).fill({ color: 0x242424 });
      snowmanGfx.roundRect(man.x - R * 0.5, hy - R * 1.32 - crownH / 2, R * 1.0, crownH, R * 0.1).fill({ color: 0x242424 });
      snowmanGfx.rect(man.x - R * 0.51, hy - R * 1.03 - bandH / 2, R * 1.02, bandH).fill({ color: 0xd1292e });
    });
  }
  function syncLadders() {
    /* Ladders are gone: buddies leap off an edge instead of unfurling a long decorated
     * ladder across the Composer (it covered the input box). Hook kept as a no-op. */
  }
  function syncBuddies(snapshot) {
    var seen = Object.create(null);
    (snapshot.buddies || []).forEach(function (b) {
      var def = assets.buddyDefs[b.kind];
      if (!def) return;
      seen[b.id] = true;
      var node = buddyNodes[b.id];
      if (!node) {
        var rootBox = new Pixi.Container();
        var para = new Pixi.Sprite(assets.get("parachute")); para.anchor.set(0.5, 54 / 56); para.position.set(0, -18); para.visible = false;
        rootBox.addChild(para);
        var scaler = new Pixi.Container(); scaler.scale.set(1.24, 1.24); rootBox.addChild(scaler);
        var bodyBox = new Pixi.Container(); scaler.addChild(bodyBox);
        var tail = null;
        if (def.tailAt) {
          tail = new Pixi.Sprite(assets.get("buddy." + b.kind + ".tail"));
          tail.anchor.set(0.5); tail.position.set(def.tailAt[0], -def.tailAt[1]); bodyBox.addChild(tail);
        }
        var bodySp = new Pixi.Sprite(assets.get("buddy." + b.kind + ".body"));
        bodySp.anchor.set(22 / 44, 54 / 56); bodyBox.addChild(bodySp);
        var pawSp = new Pixi.Sprite(assets.get("buddy." + b.kind + ".paw"));
        pawSp.anchor.set(0.5); pawSp.position.set(def.pawAt[0], -def.pawAt[1]); bodyBox.addChild(pawSp);
        var giftSp = new Pixi.Sprite(assets.get("gift.0")); giftSp.anchor.set(0.5); giftSp.position.set(0, -44); giftSp.scale.set(0.75, 0.75); giftSp.visible = false;
        bodyBox.addChild(giftSp);
        layers.buddies.addChild(rootBox);
        node = buddyNodes[b.id] = { root: rootBox, body: bodyBox, paw: pawSp, tail: tail, para: para, gift: giftSp };
      }
      node.root.position.set(b.x, b.y);
      node.body.position.set(0, -(b.hopY || 0));
      if (b.wallSide !== 0) {
        node.body.rotation = b.wallSide < 0 ? Math.PI / 2 : -Math.PI / 2;
      } else {
        var spinAngle = b.spinT > 0 && b.spinDur > 0 ? (1 - b.spinT / b.spinDur) * Math.PI * 2 : 0;
        node.body.rotation = (b.tilt || 0) + spinAngle;
      }
      var buddyScale = Number.isFinite(b.scale) && b.scale > 0 ? b.scale : 1;
      node.root.scale.set(buddyScale, buddyScale);
      node.body.scale.set((b.dir < 0 ? -1 : 1) * (b.scaleX || 1), b.scaleY || 1);
      var pawAngle = -(b.pawSwing || 0);
      if (b.kind === "penguin" && !b.pawSwing) pawAngle = -(0.04 + 0.18 * Math.sin(animTime * Math.PI / 0.28 + b.idx));
      node.paw.rotation = pawAngle;
      if (node.tail) node.tail.rotation = -(0.03 + 0.25 * Math.sin(animTime * Math.PI / 0.18));
      node.para.visible = !!b.hasParachute;
      if (b.hasParachute) node.para.rotation = (b.parachuteSway || 0) * 0.55;
      if (b.carriedGift !== null && b.carriedGift !== undefined) {
        node.gift.texture = assets.get("gift." + (b.carriedGift % 4)); node.gift.visible = true;
      } else node.gift.visible = false;
    });
    Object.keys(buddyNodes).forEach(function (id) {
      if (!seen[id]) { buddyNodes[id].root.destroy({ children: true }); delete buddyNodes[id]; }
    });
    /* Detached floating parachutes */
    var pTex = assets.get("parachute");
    (snapshot.parachutes || []).forEach(function (pa) {
      var t = pa.age / pa.life, sp = getSprite(pools.parachutes, layers.buddies, pTex, 0.5, 54 / 56);
      sp.position.set(pa.x, pa.y); sp.scale.set(1 - 0.35 * t, 1 - 0.35 * t); sp.alpha = Math.max(0, 1 - t);
    });
  }
  function syncCannons(snapshot) {
    cannonGfx.clear();
    (snapshot.cannons || []).forEach(function (cn) {
      var pop = cn.age < 0.14 ? 0.1 + (cn.age / 0.14) * 1.02 : cn.age < 0.24 ? 1.12 - ((cn.age - 0.14) / 0.1) * 0.12 :
        cn.age > cn.life - 0.24 ? Math.max(0.1, (cn.life - cn.age) / 0.24) : 1;
      var alpha = cn.age > cn.life - 0.24 ? Math.max(0, (cn.life - cn.age) / 0.24) : 1;
      var ox = cn.x - cn.dir * cn.recoil, oy = cn.y, dir = cn.dir;
      var cos = Math.cos(cn.aim), sin = Math.sin(cn.aim);
      function pt(lx, ly) { return [ox + dir * (lx * cos - ly * sin) * pop, oy - 11 * pop - (lx * sin + ly * cos) * pop]; }
      /* Cascabel + red barrel tube + gold muzzle */
      var c0 = pt(-6.5, 0); cannonGfx.circle(c0[0], c0[1], 3.4 * pop).fill({ color: 0xfacc47, alpha: alpha });
      var p1 = pt(-5, -5.5), p2 = pt(19, -5.5), p3 = pt(19, 5.5), p4 = pt(-5, 5.5);
      cannonGfx.moveTo(p1[0], p1[1]).lineTo(p2[0], p2[1]).lineTo(p3[0], p3[1]).lineTo(p4[0], p4[1]).closePath()
        .fill({ color: 0xd6242e, alpha: alpha }).stroke({ width: 1.4, color: 0xfacc47, alpha: alpha });
      var m1 = pt(17, -7), m2 = pt(22, -7), m3 = pt(22, 7), m4 = pt(17, 7);
      cannonGfx.moveTo(m1[0], m1[1]).lineTo(m2[0], m2[1]).lineTo(m3[0], m3[1]).lineTo(m4[0], m4[1]).closePath().fill({ color: 0xfacc47, alpha: alpha });
      if (!cn.fired) {
        var fu = pt(-3, 7); cannonGfx.circle(fu[0], fu[1], (2.4 + Math.sin(cn.age * 35) * 0.6) * pop).fill({ color: 0xffeb6b, alpha: alpha });
      }
      /* Wooden carriage wheel */
      cannonGfx.circle(ox - dir * pop, oy - 7.5 * pop, 7.5 * pop).fill({ color: 0x70401f, alpha: alpha }).stroke({ width: 1.8, color: 0xfacc47, alpha: alpha });
      cannonGfx.circle(ox - dir * pop, oy - 7.5 * pop, 2.5 * pop).fill({ color: 0xfacc47, alpha: alpha });
      if (cn.fired) {
        [0.5, 1.05, 1.7].forEach(function (st) {
          var sa = cn.age - st;
          if (sa > 0 && sa < 0.75) {
            var t = sa / 0.75;
            cannonGfx.circle(ox + dir * (cos * 22 + t * 14) * pop, oy - (11 + sin * 22 + t * 26) * pop, 3.5 + t * 6).fill({ color: 0xf5f5f5, alpha: alpha * 0.55 * (1 - t) });
          }
        });
      }
    });
  }
  function syncGiftsAndPrizes(snapshot) {
    (snapshot.gifts || []).forEach(function (g) {
      var sp = getSprite(pools.gifts, layers.gifts, assets.get("gift." + ((g.style || 0) % 4)));
      sp.position.set(g.x, g.y - 5); sp.rotation = g.rot || 0; sp.scale.set(1, 1); sp.alpha = 1 - (g.fading || 0);
    });
    (snapshot.flyingGifts || []).forEach(function (fg) {
      var u = Math.min(1, fg.age / fg.dur), omt = 1 - u;
      var gx = omt * omt * fg.x0 + 2 * omt * u * fg.cx + u * u * fg.x1;
      var gy = omt * omt * fg.y0 + 2 * omt * u * fg.cy + u * u * fg.y1;
      var sc = 1 - (1 - (fg.endScale || 0.55)) * u;
      var sp = getSprite(pools.gifts, layers.gifts, assets.get("gift." + ((fg.style || 0) % 4)));
      sp.position.set(gx, gy); sp.rotation = u * 4.5; sp.scale.set(sc, sc); sp.alpha = 1;
    });
    (snapshot.prizes || []).forEach(function (pr) {
      var rise = Math.min(1, pr.age / 0.55);
      var y = pr.startY - 38 * (1 - (1 - rise) * (1 - rise));
      var a = pr.age > 1.45 ? Math.max(0, 1 - (pr.age - 1.45) / 0.35) : 1;
      var sc = pr.age < 0.25 ? 0.2 + (pr.age / 0.25) * 0.95 : 1.15;
      var sp = getSprite(pools.prizes, layers.gifts, assets.get("prize." + (pr.kind % 4)));
      sp.position.set(pr.x, y); sp.rotation = Math.sin(pr.age * 17.5) * 0.16; sp.scale.set(sc, sc); sp.alpha = a;
    });
  }
  function syncSleigh(snapshot) {
    sleighGfx.clear();
    if (!snapshot.sleigh || !host.surfaces[snapshot.sleigh.region]) { sleighAura.visible = false; return; }
    var sl = snapshot.sleigh, lane = host.surfaces[sl.region].rect, withSanta = sl.santa === true;
    var dir = sl.dir === -1 ? -1 : 1, unit = withSanta ? 0.76 : 0.62;
    var skyFlight = sl.y < lane.y;
    var vw = (host.viewport && host.viewport.width) || (lane.x + lane.width);
    var size = skyFlight ? Math.min(1, vw / (320 * unit)) : Math.min(1, lane.width / (320 * unit), lane.height / (64 * unit));
    var sc = size * unit;
    var leftPad = (dir > 0 ? 134 : 178) * sc, rightPad = (dir > 0 ? 178 : 134) * sc;
    var boundL = skyFlight ? 0 : lane.x, boundR = skyFlight ? vw : (lane.x + lane.width);
    var cx = leftPad + rightPad <= (boundR - boundL) ? Math.max(boundL + leftPad, Math.min(boundR - rightPad, sl.x)) : (boundL + boundR) * 0.5;
    var step = host.surfaces[sl.region].raised;
    var maxCy = step && Number.isFinite(step.y) ? step.y - 44 * sc : lane.y + lane.height - 26 * sc;
    var minCy = skyFlight ? Math.min(48 * sc, maxCy) : Math.min(lane.y + 30 * sc, maxCy);
    var cy = Math.max(minCy, Math.min(maxCy, sl.y));
    var bob = Math.sin(animTime * Math.PI / 0.45) * 5;
    cy = Math.max(44 * sc, Math.min(maxCy, cy - bob * sc));
    sleighAura.visible = withSanta;
    if (withSanta) { sleighAura.position.set(cx - dir * 10 * sc, cy - 8 * sc); sleighAura.width = 240 * sc; sleighAura.height = 92 * sc; }
    function X(v) { return cx + dir * v * sc; }
    function Y(v) { return cy - v * sc; }
    var rig = withSanta ? [[12, -2, 0.82, 0x5c361a, false, 0.10], [34, 9, 0.78, 0x7a4822, false, 0.04],
      [84, 4, 0.76, 0x5c361a, false, 0.12], [128, 15, 0.74, 0x945729, true, 0.00]] :
      [[15, 0, 0.82, 0x5c361a, false, 0.08], [78, 13, 0.72, 0x945729, true, 0]];
    /* Golden reins */
    rig.forEach(function (d) {
      sleighGfx.moveTo(X(-46), Y(12)).quadraticCurveTo(X((d[0] - 46) * 0.5), Y(d[1] - 6), X(d[0] + 28 * d[2]), Y(d[1] + 8 * d[2]));
    });
    sleighGfx.stroke({ width: 1.6 * sc, color: 0xfad652, alpha: 0.92, cap: "round" });
    /* Reindeer */
    rig.forEach(function (d) {
      var ds = d[2];
      var dx = function (v) { return X(d[0] + v * ds); }, dy = function (v) { return Y(d[1] + v * ds); };
      [-24, -9, 9, 24].forEach(function (lx, li) {
        var phase = ((animTime - d[5] - li * 0.025) % 0.34 + 0.34) % 0.34;
        var swing = (li % 2 ? -1 : 1) * (phase < 0.17 ? phase / 0.17 : (0.34 - phase) / 0.17) * 10;
        sleighGfx.moveTo(dx(lx), dy(-8)).lineTo(dx(lx + swing), dy(-28)).stroke({ width: 4.5 * sc * ds, color: d[3], cap: "round" });
      });
      sleighGfx.ellipse(dx(-2), dy(0), 33.5 * sc * ds, 17 * sc * ds).fill({ color: d[3] });
      sleighGfx.ellipse(dx(1), dy(-6), 21.5 * sc * ds, 7 * sc * ds).fill({ color: 0xedd1ad });
      sleighGfx.ellipse(dx(35), dy(11), 13.5 * sc * ds, 15.5 * sc * ds).fill({ color: d[3] });
      sleighGfx.moveTo(dx(32), dy(24)).lineTo(dx(38), dy(42)).moveTo(dx(35), dy(33)).lineTo(dx(45), dy(37))
        .stroke({ width: 2.6 * sc * ds, color: 0xebc76b, cap: "round" });
      sleighGfx.ellipse(dx(50), dy(5), 12.5 * sc * ds, 7 * sc * ds).fill({ color: 0xedd1ad });
      if (d[4]) { sleighGfx.circle(dx(63), dy(6), 7.5 * sc * ds).fill({ color: 0xff2b38, alpha: 0.3 }); sleighGfx.circle(dx(63), dy(6), 4.4 * sc * ds).fill({ color: 0xff2b38 }); }
      else sleighGfx.circle(dx(62), dy(6), 2.8 * sc * ds).fill({ color: 0x3b2210 });
      sleighGfx.circle(dx(42), dy(15), 2.1 * sc * ds).fill({ color: 0x1a1a1a });
    });
    /* Runners + sleigh body + Santa */
    sleighGfx.moveTo(X(-132), Y(-31)).quadraticCurveTo(X(-87), Y(-38), X(-42), Y(-31)).quadraticCurveTo(X(-22), Y(-32), X(-24), Y(-14))
      .stroke({ width: 4.5 * sc, color: 0xfad652, cap: "round" });
    [-108, -52].forEach(function (rx) { sleighGfx.rect(X(rx) - 2 * sc, Y(-14), 4 * sc, 18 * sc).fill({ color: 0xfad652 }); });
    if (withSanta) sleighGfx.ellipse(X(-102), Y(18), 17 * sc, 17 * sc).fill({ color: 0x9e6336 });
    sleighGfx.moveTo(X(-130), Y(12)).quadraticCurveTo(X(-88), Y(4), X(-44), Y(10))
      .quadraticCurveTo(X(-36), Y(-8), X(-34), Y(-19)).lineTo(X(-116), Y(-19)).quadraticCurveTo(X(-129), Y(-4), X(-130), Y(12))
      .closePath().fill({ color: 0xd92129 });
    sleighGfx.roundRect(Math.min(X(-129), X(-43)), Y(11.5), 86 * sc, 5.5 * sc, 2.5 * sc).fill({ color: 0xfad652 });
    if (withSanta) {
      var sx = function (v) { return X(-66 + v); }, sy = function (v) { return Y(20 + v); };
      sleighGfx.ellipse(sx(-1), sy(-2), 16 * sc, 15 * sc).fill({ color: 0xd92129 });
      sleighGfx.circle(sx(1), sy(16), 10.5 * sc).fill({ color: 0xffd9bd });
      sleighGfx.ellipse(sx(3), sy(7), 11 * sc, 9 * sc).fill({ color: 0xffffff });
      sleighGfx.circle(sx(2.8), sy(18.5), 1.4 * sc).fill({ color: 0x1a1a1a });
      sleighGfx.circle(sx(7.5), sy(18.5), 1.4 * sc).fill({ color: 0x1a1a1a });
      sleighGfx.circle(sx(7.8), sy(15.2), 2.4 * sc).fill({ color: 0xe63946 });
      sleighGfx.moveTo(sx(-9), sy(21)).lineTo(sx(11), sy(21)).quadraticCurveTo(sx(-2), sy(38), sx(-16), sy(31)).closePath().fill({ color: 0xd92129 });
      sleighGfx.circle(sx(-16), sy(31), 4 * sc).fill({ color: 0xffffff });
      var wave = Math.sin(animTime * Math.PI / 0.42) * 5;
      sleighGfx.moveTo(sx(-4), sy(8)).lineTo(sx(-15), sy(15 + wave)).stroke({ width: 5.5 * sc, color: 0xd92129, cap: "round" });
      sleighGfx.circle(sx(-15), sy(15 + wave), 3.4 * sc).fill({ color: 0xffffff });
    }
  }
  function syncPlow(snapshot) {
    if (!snapshot.plow || !host.surfaces[snapshot.plow.region]) {
      plowBox.visible = false;
      if (groundPlowBox) groundPlowBox.visible = false;
      syncPlowExit(snapshot);
      return;
    }
    syncPlowExit(snapshot);
    var plow = snapshot.plow, rect = host.surfaces[plow.region].rect;
    /* Ground plow renders below the snow piles so the native Composer (above the canvas) occludes it
     * while the physics route stays continuous; Composer/Capsule plows use the foreground box. */
    var isGroundRoute = plow.routeClass === "ground";
    var box = isGroundRoute ? groundPlowBox : plowBox;
    var sprite = isGroundRoute ? groundPlowSprite : plowSprite;
    var wheels = isGroundRoute ? groundPlowWheels : plowWheels;
    var waveGfx = isGroundRoute ? groundPlowWaveGfx : plowWaveGfx;
    plowBox.visible = !isGroundRoute;
    if (groundPlowBox) groundPlowBox.visible = isGroundRoute;
    /* Unified with physics: the simulation owns scale, direction and the real support line, so
     * both tyres (local wheelA/wheelB) sit on the actual base profile with <=1 CSS px error and the
     * visual shovel edge coincides with the physics sweep front. */
    var size = Number.isFinite(plow.scale) && plow.scale > 0 ? plow.scale : Math.min(1, rect.width / 80, rect.height / 42);
    var model = plow.model || { wheelA: -14, wheelB: 20, blade: -39, bodyHalf: 44 };
    var dir = plow.dir === -1 ? -1 : 1;
    var center = plow.x;
    var pile = (snapshot.piles && snapshot.piles[plow.region]) || null;
    function surfaceYAt(x) {
      if (!pile || !pile.binEdges) return rect.y + rect.height;
      /* R2-P1B/P2G: wheel samples stay inside the stable support span so rounded ends never
       * masquerade as flat support through binary-search clamping. */
      if (pile.supportSpan) x = Math.max(pile.supportSpan.left, Math.min(pile.supportSpan.right, x));
      var lo = 0, hi = pile.binEdges.length - 1;
      while (lo < hi) { var mid = (lo + hi) >>> 1; if (x >= pile.binEdges[mid][1]) lo = mid + 1; else hi = mid; }
      var base = pile.baseProfile ? pile.baseProfile[lo] : pile.baseY;
      return base - (pile.heights ? pile.heights[lo] : 0);
    }
    /* Two-wheel contact: average both wheel sample heights and tilt the body by their slope. */
    var ax = center + dir * model.wheelA * size, bx = center + dir * model.wheelB * size;
    var ay = surfaceYAt(ax), by = surfaceYAt(bx);
    var floor = (ay + by) * 0.5;
    var tilt = Math.atan2(by - ay, bx - ax);
    if (!Number.isFinite(floor)) floor = rect.y + rect.height;
    box.visible = true;
    box.position.set(center, floor);
    box.alpha = 1;
    /* Texture shovel faces LEFT natively, so dir=+1 (travel right) needs a horizontal mirror. */
    box.scale.set(-dir * size, size);
    box.rotation = Math.max(-0.35, Math.min(0.35, tilt));
    var tex = assets.get("plow." + (plow.style || "classic")) || assets.get("plow.classic");
    if (sprite.texture !== tex) sprite.texture = tex;
    var isIce = plow.style === "ice";
    var spin = (animTime * Math.PI * 2) / (0.45 / Math.max(0.5, plow.speed || 1));
    wheels[0].visible = !isIce; wheels[1].visible = !isIce;
    if (!isIce) { wheels[0].rotation = -spin; wheels[1].rotation = -spin; }
    var phase = (animTime % 0.52) / 0.52;
    plowBeacon.alpha = 0.16 + 0.79 * (phase < 0.5 ? phase * 2 : 2 - phase * 2);
    plowBeacon.tint = plow.style === "ice" ? 0xadfbff : plow.style === "gingerbread" ? 0xff759e : plow.style === "christmas" ? 0xffdb47 : 0xff7314;
    plowBeacon.visible = !isGroundRoute;
    waveGfx.clear();
    var wm = Number.isFinite(plow.waveMass) ? plow.waveMass : 0;
    if (wm > 0.6) {
      var ww = 18 + wm * 1.5, wh = 5 + wm * 0.72;
      waveGfx.moveTo(-37, 0).quadraticCurveTo(-(37 + 0.15 * ww), -0.9 * wh, -(37 + 0.45 * ww), -wh)
        .quadraticCurveTo(-(37 + 0.78 * ww), -0.65 * wh, -(37 + ww), 0).closePath()
        .fill({ color: 0xfcfcfc, alpha: 0.97 }).stroke({ width: 0.6, color: 0xc7d9f5, alpha: 0.7 });
    }
  }
  /* SnowTale Festive:1113-1141 edge-exit dive: 0.72s quadratic arc (rotate 0.96, scale 0.55) with a
   * 0.32s-delayed 0.40s fade on window/dock surfaces; Ground fades in 0.3s. */
  function syncPlowExit(snapshot) {
    var exit = snapshot.plowExit;
    if (!exit) return;
    var t = Math.max(0, Math.min(1, exit.age / exit.life));
    var isGround = exit.routeClass === "ground";
    var box = isGround && groundPlowBox ? groundPlowBox : plowBox;
    var sprite = isGround && groundPlowSprite ? groundPlowSprite : plowSprite;
    if (isGround) { plowBox.visible = false; if (groundPlowBox) groundPlowBox.visible = true; }
    else { if (groundPlowBox) groundPlowBox.visible = false; plowBox.visible = true; }
    var dir = exit.dir === -1 ? -1 : 1, size = exit.scale;
    var tex = assets.get("plow." + (exit.style || "classic")) || assets.get("plow.classic");
    if (sprite.texture !== tex) sprite.texture = tex;
    var arcT = isGround ? 0 : t;
    box.position.set(exit.x + dir * 26 * size * arcT, exit.y + (isGround ? 0 : 78 * size * arcT * arcT));
    box.scale.set(-dir * size * (isGround ? 1 : 1 - 0.45 * t), size * (isGround ? 1 : 1 - 0.45 * t));
    box.rotation = isGround ? 0 : dir * 0.96 * t;
    box.alpha = isGround ? Math.max(0, 1 - t) : (t < 0.44 ? 1 : Math.max(0, 1 - (t - 0.44) / 0.56));
    if (plowBeacon) plowBeacon.visible = false;
  }
  function syncFx(snapshot) {
    var bulbTex = assets.get("bulb.glow"), dotTex = assets.get("fx.dot"), heartTex = assets.get("fx.heart");
    (snapshot.glints || []).forEach(function (gl) {
      var t = gl.age / gl.life, sc = t < 0.26 ? 0.35 + (t / 0.26) * 0.8 : 1.15 - ((t - 0.26) / 0.74) * 0.55;
      var sp = getSprite(pools.glints, layers.fx, bulbTex, 0.5, 0.5, "add");
      sp.position.set(gl.x, gl.y); sp.width = 14 * sc; sp.height = 14 * sc; sp.tint = 0xffcc6b;
      sp.alpha = t < 0.26 ? 0.9 : Math.max(0, 0.75 * (1 - (t - 0.26) / 0.74));
    });
    (snapshot.clumps || []).forEach(function (cl) {
      var sp = getSprite(pools.clumps, layers.fx, dotTex);
      sp.position.set(cl.x, cl.y); sp.width = cl.r * 2.2; sp.height = cl.r * 2.2; sp.tint = 0xf5f9ff;
      sp.alpha = Math.max(0, 0.95 * (1 - cl.age / cl.life));
    });
    (snapshot.sparkles || []).forEach(function (sk) {
      var g = sk.age / sk.life, sp = getSprite(pools.sparkles, layers.fx, bulbTex, 0.5, 0.5, "add");
      sp.position.set(sk.x, sk.y); var r = sk.r * 3 * (1 - 0.8 * g); sp.width = r; sp.height = r;
      sp.tint = sk.gold ? 0xffdb57 : 0xd1f0ff; sp.alpha = Math.max(0, 0.92 * (1 - g));
    });
    (snapshot.bursts || []).forEach(function (bu) {
      var a = Math.max(0, 1 - bu.age / bu.life);
      var sp = getSprite(pools.bursts, layers.fx, bu.heart ? heartTex : dotTex);
      sp.position.set(bu.x, bu.y); var sz = (bu.heart ? 10 : 6) * (0.4 + 0.6 * a);
      sp.width = sz; sp.height = sz; sp.tint = bu.heart ? 0xffffff : bu.gold ? 0xffd657 : 0xffffff; sp.alpha = a;
    });
    auroraGfx.clear();
    (snapshot.auroras || []).forEach(function (au) {
      var t = au.age / au.life;
      auroraGfx.circle(au.x, au.y, 16 * (1 + 4.5 * t)).stroke({ width: 3, color: 0x5cf5c7, alpha: Math.max(0, 0.88 * (1 - t)) });
    });
    meteorGfx.clear();
    (snapshot.meteors || []).forEach(function (m) {
      var fade = m.age < 0.45 ? 1 : Math.max(0, 1 - (m.age - 0.45) / 0.6);
      var vx = m.vx || 360, vy = m.vy || -140;
      meteorGfx.moveTo(m.x - vx * 0.36, m.y - vy * 0.36).lineTo(m.x, m.y).stroke({ width: 4.6, color: 0x94e0ff, alpha: 0.72 * fade, cap: "round" });
      meteorGfx.moveTo(m.x - vx * 0.36, m.y - vy * 0.36).lineTo(m.x, m.y).stroke({ width: 2.0, color: 0xfffadb, alpha: 0.92 * fade, cap: "round" });
      meteorGfx.circle(m.x, m.y, 4.2).fill({ color: 0xfff5b8, alpha: fade });
    });
  }
  return {
    mount: function (pixiRenderer) {
      assets = raxCreateSnowTaleAssets(Pixi, doc, opts.res || null);
      renderDpr = (pixiRenderer && pixiRenderer.app && pixiRenderer.app.renderer && pixiRenderer.app.renderer.resolution) ||
        (typeof window !== "undefined" && window.devicePixelRatio ? Math.min(2, window.devicePixelRatio) : 1);
      /* 两根容器：snowRoot 带表面遮罩（积雪/雪花严格贴着 ZCode 表面），actorRoot 不带遮罩
       * （雪人礼帽、驯鹿鹿角、圣诞树尖、雪橇可以完整伸出表面，不再被一刀切平）。 */
      root = new Pixi.Container(); root.label = "snowtale-snow";
      actorRoot = new Pixi.Container(); actorRoot.label = "snowtale-actors";
      /* No Pixi mask: every snow/actor draw call clamps to its own surface rect instead.
       * PixiJS v8 Graphics masks are unreliable across context restore and hide the whole
       * subtree when made invisible, so clipping is done per-draw in syncPiles/syncFlakes. */
      pixiRenderer.stage.addChild(root);
      pixiRenderer.stage.addChild(actorRoot);
      layers = {
        snowFar: new Pixi.Container(), piles: new Pixi.Container(),
        trees: new Pixi.Container(), snowmen: new Pixi.Container(), snowNear: new Pixi.Container(),
        buddies: new Pixi.Container(), gifts: new Pixi.Container(), festive: new Pixi.Container(), fx: new Pixi.Container()
      };
      [layers.snowFar, layers.piles, layers.snowNear].forEach(function (l) { root.addChild(l); });
      [layers.trees, layers.snowmen, layers.buddies, layers.gifts, layers.festive, layers.fx].forEach(function (l) { actorRoot.addChild(l); });
      /* Ground plow sits beneath pileMesh inside layers.piles (no addChildAt needed). */
      groundPlowBox = new Pixi.Container(); groundPlowBox.visible = false;
      groundPlowSprite = new Pixi.Sprite(assets.get("plow.classic")); groundPlowSprite.anchor.set(44 / 88, 42 / 44); groundPlowBox.addChild(groundPlowSprite);
      groundPlowWheels = [-14, 20].map(function (wx) {
        var w = new Pixi.Sprite(assets.get("plow.wheel")); w.anchor.set(0.5); w.position.set(wx, -5.5); groundPlowBox.addChild(w); return w;
      });
      groundPlowWaveGfx = new Pixi.Graphics(); groundPlowBox.addChild(groundPlowWaveGfx);
      layers.piles.addChild(groundPlowBox);
      pileMesh = typeof raxCreateSnowPileMesh === "function" ? raxCreateSnowPileMesh(Pixi, layers.piles, appearance) : null;
      snowmanLayer = new Pixi.Container(); layers.snowmen.addChild(snowmanLayer);
      snowmanGfx = new Pixi.Graphics(); layers.snowmen.addChild(snowmanGfx);
      cannonGfx = new Pixi.Graphics(); layers.buddies.addChild(cannonGfx);
      meteorGfx = new Pixi.Graphics(); layers.festive.addChild(meteorGfx);
      sleighAura = new Pixi.Sprite(assets.get("bulb.glow")); sleighAura.anchor.set(0.5); sleighAura.tint = 0xffd661; sleighAura.alpha = 0.22; sleighAura.blendMode = "add"; sleighAura.visible = false;
      layers.festive.addChild(sleighAura);
      sleighGfx = new Pixi.Graphics(); layers.festive.addChild(sleighGfx);
      plowBox = new Pixi.Container(); plowBox.visible = false;
      plowSprite = new Pixi.Sprite(assets.get("plow.classic")); plowSprite.anchor.set(44 / 88, 42 / 44); plowBox.addChild(plowSprite);
      plowWheels = [-14, 20].map(function (wx) {
        var w = new Pixi.Sprite(assets.get("plow.wheel")); w.anchor.set(0.5); w.position.set(wx, -5.5); plowBox.addChild(w); return w;
      });
      plowBeacon = new Pixi.Sprite(assets.get("bulb.glow")); plowBeacon.anchor.set(0.5); plowBeacon.position.set(-12, -33.5); plowBeacon.width = 16; plowBeacon.height = 16; plowBeacon.blendMode = "add"; plowBox.addChild(plowBeacon);
      plowWaveGfx = new Pixi.Graphics(); plowBox.addChild(plowWaveGfx);
      layers.festive.addChild(plowBox);
      auroraGfx = new Pixi.Graphics(); layers.fx.addChild(auroraGfx);
    },
    step: function (dt) {
      if (disposed || !simulation) return;
      simulation.advance(dt);
      animTime += dt;
    },
    render: function () {
      if (disposed || !root || !simulation) return;
      stats.frames++;
      var snap = simulation.drawSnapshot ? simulation.drawSnapshot() : simulation.snapshot();
      beginPools();
      syncPiles(snap);
      syncFlakes(snap);
      syncLadders(snap);
      syncTrees(snap);
      syncBallsAndSnowmen(snap);
      syncBuddies(snap);
      syncCannons(snap);
      syncGiftsAndPrizes(snap);
      syncSleigh(snap);
      syncPlow(snap);
      syncFx(snap);
      hideUnusedPools();
      if (stats.frames === 1 && typeof opts.onFirstFrame === "function") { try { opts.onFirstFrame(); } catch (e) { } }
    },
    getStats: function () { return Object.assign({}, stats, { grid: gridAcc.slice() }); },
    /* Phase 7 · Geometry Inspector: read-only structured export. Off by default = zero steady cost
     * (only an on-demand getter + an optional DOM overlay toggled by window.__raxGeometryInspector). */
    getGeometry: function () {
      if (disposed || !root || !simulation) return null;
      var snap = simulation.drawSnapshot ? simulation.drawSnapshot() : simulation.snapshot();
      var surfaces = (host.surfaces || []).map(function (s, i) {
        var pile = snap.piles[i] || null;
        var h = pile ? pile.heights : null;
        var cap = pile ? pile.capProfile : null;
        var base = pile ? pile.baseProfile : null;
        return {
          index: i, id: s.id, sourceId: s.sourceId, role: s.role || null, subtype: s.subtype || null, paneKey: s.paneKey || null,
          kind: s.kind, layerKey: s.layerKey || null, radii: s.radii || null,
          rect: Object.assign({}, s.rect), supportSpan: s.supportSpan ? Object.assign({}, s.supportSpan) : null,
          allowed: s.allowed ? Object.assign({}, s.allowed) : null, degradeReason: s.degradeReason || null,
          occluders: (s.occluders || []).map(function (o) { return Object.assign({}, o); }),
          baseProfile: base ? Array.from(base) : null, capProfile: cap ? Array.from(cap) : null,
          heights: h ? Array.from(h) : null,
          maxHeight: h ? h.reduce(function (m, v) { return Math.max(m, v); }, 0) : 0
        };
      });
      return {
        viewport: Object.assign({}, host.viewport), appearance: appearance, dpr: renderDpr,
        snowViewport: host.snowViewport ? Object.assign({}, host.snowViewport) : null,
        hardZones: (host.hardZones || []).map(function (z) { return Object.assign({}, z); }),
        readingZones: (host.readingZones || []).map(function (z) { return Object.assign({}, z); }),
        surfaces: surfaces,
        plow: snap.plow ? Object.assign({}, snap.plow, { model: snap.plow.model }) : null,
        buddies: (snap.buddies || []).map(function (b) {
          return { id: b.id, kind: b.kind, region: b.region, x: b.x, y: b.y, dir: b.dir, scale: b.scale || 1, surfaceRole: b.surfaceRole || null,
            wallSide: b.wallSide || 0, falling: b.falling === true };
        }),
        snowViewportSourceCount: (snap.flakes || []).filter(function (f) { return f.groundGap === true; }).length,
        /* Gift distribution is observable so the sleigh drop spread can be verified in the
         * real host (both edges + middle) instead of inferred from a screenshot. */
        gifts: (snap.gifts || []).map(function (g) { return { id: g.id, region: g.region, x: g.x, y: g.y, resting: g.resting === true }; }),
        pileMesh: pileMesh ? pileMesh.stats() : null
      };
    },
    setInspector: function (on) {
      var w = typeof window !== "undefined" ? window : null;
      if (!w) return false;
      /* Only flip the own flag; the window getter/setter (installed by the bridge) stays in charge. */
      var api = this;
      api._inspectorOn = on === true;
      return api._inspectorOn;
    },
    getTree: function () {
      if (!root || !actorRoot) return null;
      function count(node) { var n = 1; for (var i = 0; i < node.children.length; i++) n += count(node.children[i]); return n; }
      return { snowRoot: count(root), actorRoot: count(actorRoot), actorVisible: actorRoot.visible, actorRenderable: actorRoot.renderable,
        actorAlpha: actorRoot.alpha, layers: Object.keys(layers).map(function (k) { return k + ":" + layers[k].children.length; }) };
    },
    updateHost: function (nextHost) {
      /* Only a viewport/appearance change invalidates the pile mesh: syncPiles' own content
       * signature already skips uploads when the physical surface data is unchanged, and the
       * runtime now routes reading-zone-only updates through here ~every 150ms during
       * streaming — rebuilding the GPU mesh for those was pure waste (review R2). */
      var prevAppearance = appearance, prevViewport = host ? host.viewport : null;
      if (nextHost) { host = nextHost; appearance = nextHost.appearance || appearance; }
      var nextViewport = host ? host.viewport : null;
      var viewportChanged = JSON.stringify(prevViewport) !== JSON.stringify(nextViewport);
      if (viewportChanged || prevAppearance !== appearance) lastPileSig = "";
    },
    resize: function (size) {
      if (size && Number.isFinite(size.dpr) && size.dpr > 0) renderDpr = Math.min(2, size.dpr);
      lastPileSig = "";
    },
    onContextRestored: function () { lastPileSig = ""; },
    dispose: function () {
      if (disposed) return;
      disposed = true;
      treeNodes = Object.create(null); buddyNodes = Object.create(null);
      Object.keys(pools).forEach(function (k) { pools[k] = []; });
      if (pileMesh) { try { pileMesh.destroy(); } catch (e) { } pileMesh = null; }
      if (root) { try { root.destroy({ children: true }); } catch (e) { } root = null; }
      if (actorRoot) { try { actorRoot.destroy({ children: true }); } catch (e) { } actorRoot = null; }
      if (assets) { assets.destroy(); assets = null; }
      layers = null; snowmanLayer = null; snowmanGfx = null;
      cannonGfx = null; meteorGfx = null; auroraGfx = null; sleighGfx = null;
      groundPlowBox = null; groundPlowSprite = null; groundPlowWaveGfx = null; groundPlowWheels = [];
      plowBox = null; plowSprite = null; plowWaveGfx = null; plowWheels = []; plowBeacon = null;
    }
  };
}
