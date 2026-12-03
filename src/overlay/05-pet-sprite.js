  // ---------- 宠物精灵 adapter（specs/pet-library.md；合同 §10.2，v554） ----------
  // 帧表与 16 向环视公式迁移自 kimi-code-monitor src/pet/sprites.js（MIT, Copyright (c) 2026 十叶）。
  // 职责：图集帧调度（Animator）、几何换算、解码缓存（引用计数）、共享 document 级环视指针追踪。
  // 边界：只绘制与给帧，不自开 rAF 或周期定时器，帧推进由 05-pixel-mascot 的 zuMascotTick 拍驱动；
  // 顶层零副作用：只声明变量与函数，跨分片名字（stale/perfMs 等）只在函数体内经 typeof 守卫访问。
  var ZU_PET_CELL_W = 192;
  var ZU_PET_CELL_H = 208;
  var ZU_PET_COLS = 8;
  var ZU_PET_ATLAS_W = 1536;
  var ZU_PET_ATLAS_H_V1 = 1872;
  var ZU_PET_ATLAS_H_V2 = 2288;
  var ZU_PET_ANCHOR_X = 100;
  var ZU_PET_ANCHOR_Y = 182;
  var ZU_PET_STATIC_BOUNDS = { x0: 26, y0: 22, x1: 172, y1: 182 };
  var ZU_PET_ALPHA_THRESHOLD = 8;
  var ZU_PET_LOOK_THROTTLE_MS = 80;
  var ZU_PET_GAZE_DEFAULT_RADIUS = 220;
  var ZU_PET_SUCCESS_TURNS_MAX = 256;
  // 标准九行帧表（V1/V2 前 9 行逐像素一致；时长与画廊官方一致，idle 为官方低干扰降速）
  var ZU_PET_ROWS = {
    idle: { row: 0, durations: [1680, 660, 660, 840, 840, 1920] },
    "running-right": { row: 1, durations: [120, 120, 120, 120, 120, 120, 120, 220] },
    "running-left": { row: 2, durations: [120, 120, 120, 120, 120, 120, 120, 220] },
    waving: { row: 3, durations: [140, 140, 140, 280] },
    jumping: { row: 4, durations: [140, 140, 140, 140, 280] },
    failed: { row: 5, durations: [140, 140, 140, 140, 140, 140, 140, 240] },
    waiting: { row: 6, durations: [150, 150, 150, 150, 150, 260] },
    running: { row: 7, durations: [120, 120, 120, 120, 120, 220] },
    review: { row: 8, durations: [150, 150, 150, 150, 150, 280] }
  };
  // 诊断探针（合同 §10.2，J 消费）：对象只此一份，字段原地更新、永不替换引用
  var zuPetDiagState = {
    listeners: 0, timers: 0, raf: 0, ticks: 0, draws: 0,
    sprites: 0, actorCount: 0, lookActive: 0, decodeCacheBytes: 0, lastTickAt: 0
  };

  function zuPetDiag() {
    zuPetDiagEnsure();
    return zuPetDiagState;
  }

  function zuPetDiagEnsure() {
    try {
      if (typeof window !== "undefined" && window && window.__zusageDiag && window.__zusageDiag.pet !== zuPetDiagState) {
        window.__zusageDiag.pet = zuPetDiagState;
      }
    } catch (e) { }
    return zuPetDiagState;
  }

  function zuPetDiagSync() {
    var bytes = 0, live = 0, gazing = 0;
    if (zuPetDecodeCache) {
      zuPetDecodeCache.forEach(function (slot) {
        bytes += slot.bytes || 0;
        if (slot.state === "ready") live++;
      });
    }
    if (zuPetLookSubs) {
      zuPetLookSubs.forEach(function (rect, adapter) {
        if (adapter && !adapter.disposed && adapter.animator && adapter.animator.gaze) gazing++;
      });
    }
    zuPetDiagState.decodeCacheBytes = bytes;
    zuPetDiagState.sprites = live;
    zuPetDiagState.lookActive = gazing > 0 ? 1 : 0;
  }

  function zuPetWinFocused() {
    try {
      return !(typeof document !== "undefined" && document && typeof document.hasFocus === "function" && !document.hasFocus());
    } catch (e) { return true; }
  }

  function zuPetNow() {
    if (typeof perfMs === "function") {
      try { return perfMs(); } catch (e) { }
    }
    if (typeof Date === "function" && typeof Date.now === "function") return Date.now();
    return 0;
  }

  // 合同 §10.2 收敛版映射：waiting/pendingApproval→waiting；failed/error/ratelimit→failed；
  // 五个工作相位→running；success/abort/completedInterrupted 的特判在 zuPetAnimator.updatePhase；
  // 其它一切（含缺数据）→idle，绝不推断离线或失败。
  function zuPetPhasePose(phase) {
    if (phase === "waiting" || phase === "pendingApproval") return "waiting";
    if (phase === "failed" || phase === "error" || phase === "ratelimit") return "failed";
    if (phase === "thinking" || phase === "typing" || phase === "building" || phase === "compacting" || phase === "subagent") return "running";
    return "idle";
  }

  // v2 环视帧：0 度 = 正上，顺时针每 22.5 度一帧；row9 覆盖 0-157.5 度，row10 覆盖 180-337.5 度
  function zuPetLookFrame(dx, dy) {
    if (typeof dx !== "number" || typeof dy !== "number" || !isFinite(dx) || !isFinite(dy)) return null;
    if (!dx && !dy) return null;
    var n = Math.round(((Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360) / 22.5) % 16;
    return { row: 9 + Math.floor(n / 8), col: n % 8 };
  }

  function zuPetAnimator(opts) {
    opts = opts || {};
    var version = opts.version === 1 ? 1 : 2;
    this.version = version;
    this.reduced = !!opts.reduced;
    var radius = Number(opts.radius);
    this.radius = Math.min(500, Math.max(100, isFinite(radius) && radius > 0 ? radius : ZU_PET_GAZE_DEFAULT_RADIUS));
    this.phase = "idle";
    this.base = "idle";
    this.name = "idle";
    this.idx = 0;
    this.next = 0;
    this.once = false;
    this.pending = null;
    this.drag = false;
    this.gaze = null;
    this.entered = null;
    this.cooldown = 0;
    this.lastMove = 0;
    this.ax = 0;
    this.ay = 0;
    this.turn = null;
    this.hidden = false;
    this.successKeys = [];
    this.successMap = { };
    // 受信扩展动作（specs/smart-pet-animations.md §8）：extActions 由 adapter.attachExt 注入；
    // ext 非空表示正在播扩展帧（frameAt 返回 {row,col,ext:true}，adapter 从扩展位图取格）
    this.extActions = null;
    this.ext = null;
  }

  zuPetAnimator.prototype.turnValid = function (turn) {
    return turn != null && turn !== "";
  };

  zuPetAnimator.prototype.turnSeen = function (turn) {
    return !!this.successMap[turn];
  };

  zuPetAnimator.prototype.turnRemember = function (turn) {
    if (this.successMap[turn]) return;
    this.successMap[turn] = 1;
    this.successKeys.push(turn);
    if (this.successKeys.length > ZU_PET_SUCCESS_TURNS_MAX) {
      var oldest = this.successKeys.shift();
      delete this.successMap[oldest];
    }
  };

  zuPetAnimator.prototype.enter = function (name, now, once) {
    this.name = name;
    this.idx = 0;
    this.once = !!once;
    this.next = now + ZU_PET_ROWS[name].durations[0];
    this.gaze = null;
    this.ext = null;   // 标准九行进入即打断扩展动作（状态机优先；扩展循环由调用方重新 enterExt）
  };

  // 扩展动作注入与播放（帧 = 源自扩展图集格 [row,col,ms]；loop 用于睡眠三段）
  zuPetAnimator.prototype.attachExtActions = function (actions) {
    this.extActions = actions && typeof actions === "object" ? actions : null;
    if (!this.extActions) this.ext = null;
  };

  zuPetAnimator.prototype.enterExt = function (name, now, loop) {
    var frames = this.extActions ? this.extActions[name] : null;
    if (!frames || !frames.length) return false;
    this.name = name;
    this.idx = 0;
    this.once = !loop;
    this.next = now + frames[0][2];
    this.gaze = null;
    this.ext = { loop: !!loop };
    return true;
  };

  // turn 是主 Agent 冻结的 sid:turnId 规范键，由 G 经 adapter.setStatus 传入；缺键的成功一律不庆祝。
  zuPetAnimator.prototype.updatePhase = function (phase, turn, now) {
    var changed = phase !== this.phase || turn !== this.turn;
    var previousTurn = this.turn, previousBase = this.base;
    this.phase = phase;
    this.turn = turn;
    this.base = zuPetPhasePose(phase);
    if (!changed) return;
    var sameTurn = turn === previousTurn;
    var aborted = phase === "abort" || phase === "completedInterrupted";
    var success = phase === "success" && this.turnValid(turn) && !this.turnSeen(turn);
    // abort/completedInterrupted 一并消费该 turn：中断后乱序到达的同 turn success 不再庆祝（fail-closed）
    if (success || (aborted && this.turnValid(turn))) this.turnRemember(turn);
    if (!sameTurn || this.base !== previousBase || success || aborted) this.entered = null;
    // 隐藏或减少动态：吞掉 pending 庆祝，恢复时不补放陈旧庆祝
    if (this.hidden || this.reduced) {
      this.pending = null;
      this.enter(this.base, now);
      return;
    }
    if (this.drag) {
      if (success) this.pending = { turn: turn, pose: "review" };
      else if (!sameTurn || this.base !== "idle" || aborted) this.pending = null;
      return;
    }
    if (success) {
      this.enter("review", now, true);
      return;
    }
    // 同回合 success→idle 记账不该打断刚放过的 review
    if (this.name === "review" && this.once && sameTurn && this.base === "idle" && !aborted) return;
    if (!sameTurn || this.base !== previousBase || aborted || (this.name !== this.base && !this.once)) {
      this.enter(this.base, now);
    }
  };

  zuPetAnimator.prototype.hover = function (inside, now) {
    if (!inside) {
      this.entered = null;
      return;
    }
    if (!this.hidden && !this.reduced && !this.drag && !this.once &&
        (this.base === "idle" || this.base === "running") && now >= this.cooldown && this.entered === null) {
      this.entered = now;
    }
  };

  zuPetAnimator.prototype.pointerGaze = function (dx, dy, now) {
    var dist = Math.sqrt(dx * dx + dy * dy);
    if (!isFinite(dist) || this.version !== 2 || this.reduced || this.hidden || this.drag ||
        this.once || this.name !== "idle" || this.base !== "idle" || dist < 8) {
      this.clearGaze(now);
      return;
    }
    if (dist <= (this.gaze ? this.radius + 50 : this.radius)) {
      this.gaze = zuPetLookFrame(dx, dy);
    } else {
      this.clearGaze(now);
    }
  };

  zuPetAnimator.prototype.clearGaze = function (now) {
    if (this.gaze) {
      this.gaze = null;
      if (this.name === "idle") this.enter("idle", now);
    }
  };

  zuPetAnimator.prototype.dragStart = function (now) {
    if (this.hidden || this.drag) return;
    this.drag = true;
    this.pending = null;
    this.entered = null;
    this.gaze = null;
    this.ax = 0;
    this.ay = 0;
    this.lastMove = now;
    this.enter("idle", now);
  };

  // 拖拽方向磁滞：12px 累积阈值，横竖比大小定方向；斜拖不乱跳
  zuPetAnimator.prototype.dragMove = function (dx, dy, now) {
    if (!this.drag || this.hidden || typeof dx !== "number" || typeof dy !== "number" ||
        !isFinite(dx) || !isFinite(dy)) return;
    this.lastMove = now;
    if (this.reduced) return;
    this.ax += dx;
    this.ay += dy;
    if (Math.max(Math.abs(this.ax), Math.abs(this.ay)) < 12) return;
    var name = Math.abs(this.ax) >= Math.abs(this.ay)
      ? (this.ax > 0 ? "running-right" : "running-left")
      : (this.ay < 0 ? "waving" : "jumping");
    this.ax = 0;
    this.ay = 0;
    if (this.name !== name) this.enter(name, now);
  };

  zuPetAnimator.prototype.dragEnd = function (now, opts) {
    if (!this.drag) return;
    this.drag = false;
    var cancelled = !!(opts && opts.cancel);
    var pending = this.pending;
    this.pending = null;
    var review = !cancelled && !this.hidden && !this.reduced && pending && pending.turn === this.turn && this.base === "idle";
    this.enter(review ? "review" : this.base, now, !!review);
  };

  zuPetAnimator.prototype.setReduced = function (v, now) {
    if (this.reduced === !!v) return;
    this.reduced = !!v;
    this.entered = null;
    this.pending = null;
    this.enter(this.drag ? "idle" : this.base, now);
  };

  zuPetAnimator.prototype.setHidden = function (v, now) {
    if (this.hidden === !!v) return;
    this.hidden = !!v;
    this.entered = null;
    this.pending = null;
    if (v) this.dragEnd(now, { cancel: true });
    this.enter(this.base, now);
  };

  // 单调帧截止：落后按整循环快进、不逐帧追赶；一次性动作播完回基底；hidden 冻结待机首帧，reduced 展示当前基底静态首帧
  zuPetAnimator.prototype.tick = function (now) {
    // 扩展动作分支：hidden/reduced 冻结扩展首帧；一次性播完回基底；loop 由调用方结束
    if (this.ext && this.extActions) {
      var eframes = this.extActions[this.name];
      if (!eframes || !eframes.length) {
        this.ext = null;
      } else {
        if (this.hidden || this.reduced) {
          return { row: eframes[0][0], col: eframes[0][1], ext: true };
        }
        if (this.drag && now - this.lastMove >= 250) {
          this.enter("idle", now);   // 拖拽停顿打断扩展动作（进入标准 idle）
        } else {
          if (!this.next) this.next = now + eframes[0][2];
          if (now >= this.next) {
            var esteps = 0;
            while (now >= this.next && esteps++ <= eframes.length) {
              if (this.idx + 1 >= eframes.length) {
                if (!this.ext.loop) {
                  this.ext = null;
                  this.enter(this.base, now);
                  return { row: ZU_PET_ROWS[this.base].row, col: 0 };
                }
                this.idx = 0;
              } else {
                this.idx++;
              }
              this.next += eframes[this.idx][2];
            }
          }
          var ef = eframes[Math.min(this.idx, eframes.length - 1)];
          return { row: ef[0], col: ef[1], ext: true };
        }
      }
    }
    if (this.hidden) return { row: 0, col: 0 };
    if (this.reduced) return { row: ZU_PET_ROWS[this.base].row, col: 0 };
    if (!this.drag && this.entered !== null && now - this.entered >= 300 && now >= this.cooldown &&
        !this.once && (this.base === "idle" || this.base === "running")) {
      this.entered = null;
      this.cooldown = now + 4000;
      this.enter("waving", now, true);
    }
    if (this.drag && now - this.lastMove >= 250 && this.name !== "idle") this.enter("idle", now);
    if (this.gaze) return this.gaze;
    if (!this.next) this.next = now + ZU_PET_ROWS[this.name].durations[0];
    if (now >= this.next) {
      var durations = ZU_PET_ROWS[this.name].durations;
      if (!this.once) {
        var period = 0, i;
        for (i = 0; i < durations.length; i++) period += durations[i];
        if (now - this.next >= period) this.next += Math.floor((now - this.next) / period) * period;
      }
      var steps = 0;
      while (now >= this.next && steps++ <= durations.length) {
        if (this.idx + 1 >= durations.length) {
          if (this.once) {
            this.enter(this.base, now);
            break;
          }
          this.idx = 0;
        } else {
          this.idx++;
        }
        this.next += ZU_PET_ROWS[this.name].durations[this.idx];
      }
    }
    return { row: ZU_PET_ROWS[this.name].row, col: this.idx };
  };

  // 几何：k = clamp(round(scalePercent*6/100), 3, 9)；drawScale = k/16；画布 12k x 13k；
  // 脚底锚点源坐标 (100,182) 四舍五入到显示像素；地面碰撞用不透明包围盒换算，绝不用整格。
  function zuPetSpriteGeometry(version, scalePercent, opaqueBounds) {
    var pct = Number(scalePercent);
    if (!isFinite(pct) || pct <= 0) pct = 100;
    var k = Math.round(pct * 6 / 100);
    if (k < 3) k = 3;
    if (k > 9) k = 9;
    var b = (opaqueBounds && isFinite(opaqueBounds.x0) && isFinite(opaqueBounds.y0) &&
      isFinite(opaqueBounds.x1) && isFinite(opaqueBounds.y1) && opaqueBounds.x1 > opaqueBounds.x0 && opaqueBounds.y1 > opaqueBounds.y0)
      ? opaqueBounds
      : ZU_PET_STATIC_BOUNDS;
    var scale = k / 16;
    return {
      version: version === 1 ? 1 : 2,
      k: k,
      drawScale: scale,
      w: 12 * k,
      h: 13 * k,
      feetAnchorX: Math.round(ZU_PET_ANCHOR_X * scale),
      feetAnchorY: Math.round(ZU_PET_ANCHOR_Y * scale),
      bounds: { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 },
      collisionW: Math.ceil((b.x1 - b.x0) * scale),
      collisionH: Math.ceil((b.y1 - b.y0) * scale),
      collisionOffsetX: Math.floor(b.x0 * scale),
      collisionOffsetY: Math.floor(b.y0 * scale)
    };
  }

  // 对解码位图的 idle 首帧（左上 192x208）做 alpha 扫描；任何环境缺失或异常都返回 null（调用方回退静态包围盒）
  function zuPetScanOpaqueBounds(bitmap) {
    try {
      if (typeof document === "undefined" || !document || typeof document.createElement !== "function") return null;
      var cv = document.createElement("canvas");
      if (!cv || !cv.getContext) return null;
      var ctx = cv.getContext("2d");
      if (!ctx || typeof ctx.drawImage !== "function" || typeof ctx.getImageData !== "function") return null;
      cv.width = ZU_PET_CELL_W;
      cv.height = ZU_PET_CELL_H;
      ctx.drawImage(bitmap, 0, 0, ZU_PET_CELL_W, ZU_PET_CELL_H, 0, 0, ZU_PET_CELL_W, ZU_PET_CELL_H);
      var img = ctx.getImageData(0, 0, ZU_PET_CELL_W, ZU_PET_CELL_H);
      var d = img && img.data;
      if (!d || typeof d.length !== "number") return null;
      var x0 = -1, y0 = -1, x1 = -1, y1 = -1, x, y, a;
      for (y = 0; y < ZU_PET_CELL_H; y++) {
        for (x = 0; x < ZU_PET_CELL_W; x++) {
          a = d[(y * ZU_PET_CELL_W + x) * 4 + 3];
          if (a > ZU_PET_ALPHA_THRESHOLD) {
            if (x0 < 0 || x < x0) x0 = x;
            if (x1 < x) x1 = x;
            if (y0 < 0) y0 = y;
            y1 = y;
          }
        }
      }
      if (x0 < 0) return null;
      return { x0: x0, y0: y0, x1: x1 + 1, y1: y1 + 1 };
    } catch (e) {
      return null;
    }
  }

  // 解码缓存：key = petKey + ":" + sha256；同键共享一个位图，引用计数归零才释放；in-flight 在全部放弃后丢弃
  var zuPetDecodeCache = typeof Map === "function" ? new Map() : null;

  function zuPetCacheKeyOf(petKey, sha256) {
    return String(petKey) + ":" + String(sha256);
  }

  function zuPetDecodeRelease(slot) {
    if (!slot) return;
    slot.refs--;
    if (slot.refs > 0) return;
    if (zuPetDecodeCache && zuPetDecodeCache.get(slot.key) === slot) zuPetDecodeCache.delete(slot.key);
    if (slot.state === "pending") {
      slot.discarded = true;
    } else if (slot.state === "ready" && slot.bitmap && typeof slot.bitmap.close === "function") {
      try { slot.bitmap.close(); } catch (e) { }
      slot.bitmap = null;
    }
    slot.state = slot.state === "pending" ? "pending" : "discarded";
    zuPetDiagSync();
  }

  function zuPetDecodeSettle(slot, bitmap) {
    if (slot.discarded || slot.refs <= 0) {
      // 全部引用方都已放弃：解码结果直接丢弃，不入缓存
      if (bitmap && typeof bitmap.close === "function") {
        try { bitmap.close(); } catch (e) { }
      }
      if (zuPetDecodeCache && zuPetDecodeCache.get(slot.key) === slot) zuPetDecodeCache.delete(slot.key);
      slot.state = "discarded";
      zuPetDiagSync();
      return;
    }
    var w = bitmap && typeof bitmap.width === "number" ? bitmap.width : 0;
    var h = bitmap && typeof bitmap.height === "number" ? bitmap.height : 0;
    if ((w === ZU_PET_ATLAS_W && h === ZU_PET_ATLAS_H_V1) || (w === ZU_PET_ATLAS_W && h === ZU_PET_ATLAS_H_V2)) {
      slot.state = "ready";
      slot.bitmap = bitmap;
      slot.w = w;
      slot.h = h;
      slot.bytes = w * h * 4;
      slot.bounds = zuPetScanOpaqueBounds(bitmap);
    } else {
      if (bitmap && typeof bitmap.close === "function") {
        try { bitmap.close(); } catch (e) { }
      }
      slot.state = "failed";
      slot.error = "bad_atlas";
      if (zuPetDecodeCache && zuPetDecodeCache.get(slot.key) === slot) zuPetDecodeCache.delete(slot.key);
    }
    var waiters = slot.waiters;
    slot.waiters = [];
    for (var i = 0; i < waiters.length; i++) {
      try { waiters[i](); } catch (e) { }
    }
    zuPetDiagSync();
  }

  function zuPetDecodeStart(slot, asset) {
    var done = function (bitmap, err) {
      if (err) {
        slot.state = "failed";
        slot.error = err;
        if (zuPetDecodeCache && zuPetDecodeCache.get(slot.key) === slot) zuPetDecodeCache.delete(slot.key);
        var failWaiters = slot.waiters;
        slot.waiters = [];
        for (var i = 0; i < failWaiters.length; i++) {
          try { failWaiters[i](); } catch (e2) { }
        }
        zuPetDiagSync();
        return;
      }
      zuPetDecodeSettle(slot, bitmap);
    };
    try {
      if (asset && typeof asset.width === "number" && typeof asset.height === "number") {
        // 已解码位图直通（仍过尺寸校验）
        done(asset);
        return;
      }
      if (typeof createImageBitmap === "function") {
        var p = createImageBitmap(asset);
        if (p && typeof p.then === "function") {
          p.then(function (bitmap) { done(bitmap); }, function () { done(null, "bad_image"); });
          return;
        }
      }
      done(null, "bad_image");
    } catch (e) {
      done(null, "bad_image");
    }
  }

  function zuPetCreateSpriteAdapter(opts) {
    opts = opts || {};
    var petKey = String(opts.petKey || "");
    var sha = String(opts.sha256 || "");
    var version = opts.version === 1 ? 1 : 2;
    var pixelated = opts.pixelated !== false;
    var scalePercent = Number(opts.scalePercent);
    if (!isFinite(scalePercent) || scalePercent <= 0) scalePercent = 100;
    var animator = new zuPetAnimator({ version: version, reduced: !!opts.reducedMotion, radius: opts.radius });
    var key = zuPetCacheKeyOf(petKey, sha);
    var slot;
    var lastFrame = null;
    if (zuPetDecodeCache && zuPetDecodeCache.has(key)) {
      slot = zuPetDecodeCache.get(key);
      slot.refs++;
    } else {
      slot = {
        key: key, state: "pending", bitmap: null, w: 0, h: 0, bounds: null,
        bytes: 0, refs: 1, error: "", waiters: [], discarded: false
      };
      if (zuPetDecodeCache) zuPetDecodeCache.set(key, slot);
      zuPetDecodeStart(slot, opts.asset);
    }
    var self = {
      petKey: petKey,
      sha256: sha,
      version: version,
      animator: animator,
      slot: slot,
      el: opts.el || null,
      visible: true,
      disposed: false,
      scalePercent: scalePercent,
      pixelated: pixelated,
      // 受信扩展位图（specs/smart-pet-animations.md §8）：位图归 zuPetAnimExtRuntime 引用计数所有，
      // dispose 只经 extHandle.release 归零释放；帧格几何与标准图集同款（192×208，锚点 (100,182)）
      extBitmap: null,
      extW: 0,
      extH: 0,
      extSleepSets: null,
      extHandle: null,
      attachExt: function (bitmap, actions, sleepSets) {
        if (self.disposed || !bitmap || !bitmap.width || !bitmap.height) return false;
        self.extBitmap = bitmap;
        self.extW = bitmap.width;
        self.extH = bitmap.height;
        self.extSleepSets = sleepSets || null;
        animator.attachExtActions(actions || null);
        return true;
      },
      setEl: function (el) {
        self.el = el;
        zuPetLookInvalidateRect(self);
      },
      setVisible: function (v) {
        self.visible = !!v;
      },
      lookEligible: function () {
        return !self.disposed && self.visible !== false && !!self.el && zuPetWinFocused() &&
          animator.version === 2 && !animator.reduced && !animator.hidden &&
          !animator.drag && !animator.once && animator.name === "idle" && animator.base === "idle";
      },
      frameAt: function (now) {
        zuPetDiagEnsure();
        if (self.disposed) return lastFrame || { row: 0, col: 0 };
        var at = typeof now === "number" && isFinite(now) ? now : zuPetNow();
        lastFrame = animator.tick(at);
        zuPetDiagState.ticks++;
        zuPetDiagState.lastTickAt = at;
        return lastFrame;
      },
      draw: function (ctx, x, y) {
        if (self.disposed || !ctx || slot.state !== "ready" || !slot.bitmap) return false;
        var f = lastFrame || { row: 0, col: 0 };
        var srcBitmap = slot.bitmap;
        var bw = slot.w, bh = slot.h;
        var sx = f.col * ZU_PET_CELL_W;
        var sy = f.row * ZU_PET_CELL_H;
        if (f.ext && self.extBitmap) {
          srcBitmap = self.extBitmap;
          bw = self.extW;
          bh = self.extH;
        }
        if (sx < 0 || sy < 0 || sx + ZU_PET_CELL_W > bw || sy + ZU_PET_CELL_H > bh) {
          sx = 0;
          sy = 0;
        }
        var g = zuPetSpriteGeometry(version, scalePercent, slot.bounds);
        try {
          ctx.imageSmoothingEnabled = !pixelated;
          ctx.drawImage(srcBitmap, sx, sy,
            ZU_PET_CELL_W, ZU_PET_CELL_H, x, y, g.w, g.h);
        } catch (e) {
          return false;
        }
        zuPetDiagState.draws++;
        zuPetDiagState.lastTickAt = zuPetNow();
        return true;
      },
      setStatus: function (phase, turnKey, now) {
        if (self.disposed) return;
        var turn = turnKey == null || turnKey === "" ? null : turnKey;
        animator.updatePhase(phase, turn, typeof now === "number" ? now : zuPetNow());
      },
      setPointer: function (dx, dy, now) {
        if (self.disposed) return;
        animator.pointerGaze(dx, dy, typeof now === "number" ? now : zuPetNow());
        zuPetDiagSync();
      },
      hover: function (inside, now) {
        animator.hover(!!inside, typeof now === "number" ? now : zuPetNow());
      },
      dragStart: function (now) {
        animator.dragStart(typeof now === "number" ? now : zuPetNow());
      },
      dragMove: function (dx, dy, now) {
        animator.dragMove(dx, dy, typeof now === "number" ? now : zuPetNow());
      },
      dragEnd: function (now, optsCancel) {
        animator.dragEnd(typeof now === "number" ? now : zuPetNow(), optsCancel);
      },
      setHidden: function (v, now) {
        animator.setHidden(!!v, typeof now === "number" ? now : zuPetNow());
        self.visible = !v;   // 恢复可见时交还 visible 控制权；G 若另有 setVisible(false) 场景应在其后重设
        zuPetDiagSync();
      },
      setReduced: function (v, now) {
        animator.setReduced(!!v, typeof now === "number" ? now : zuPetNow());
      },
      geo: function () {
        return zuPetSpriteGeometry(version, scalePercent, slot && slot.bounds);
      },
      dispose: function () {
        if (self.disposed) return;
        self.disposed = true;
        zuPetLookUnsubscribe(self);
        // 扩展位图引用交还运行时（refs 归零 close）；位图本体不在这里 close
        if (self.extHandle && typeof zuPetAnimExtRuntimeRelease === "function") {
          try { zuPetAnimExtRuntimeRelease(self.extHandle); } catch (e) { }
        }
        self.extHandle = null;
        self.extBitmap = null;
        self.extSleepSets = null;
        animator.attachExtActions(null);
        zuPetDecodeRelease(slot);
        zuPetDiagSync();
      }
    };
    // 解码落定时按实际图集高度钳制 version（V1 位图不会启用 V2 环视、绝不访问 row 9/10）
    function syncSlotVersion() {
      if (slot.state !== "ready" || !slot.h) return;
      var actual = slot.h === ZU_PET_ATLAS_H_V2 ? 2 : 1;
      if (actual < version) {
        version = actual;
        self.version = actual;
        animator.version = actual;
        if (actual === 1) animator.clearGaze(zuPetNow());
      }
    }
    // onReady / onError：统一走 slot.waiters + settled 一次性守卫，确保每 adapter 最多回调一次、
    // 已 dispose 不回调，并把 adapter 自身传给回调（支持同步失败时由调用方即时 dispose）。
    var settled = false;
    function fireReady() {
      if (settled || self.disposed) return;
      settled = true;
      syncSlotVersion();
      if (typeof opts.onReady === "function") { try { opts.onReady(self); } catch (e) { } }
    }
    function fireError(code) {
      if (settled || self.disposed) return;
      settled = true;
      if (typeof opts.onError === "function") { try { opts.onError(code || "bad_atlas", self); } catch (e) { } }
    }
    if (slot.state === "pending") {
      slot.waiters.push(function () {
        if (self.disposed) return;
        if (slot.state === "failed") fireError(slot.error);
        else if (slot.state === "ready") fireReady();
      });
    } else if (slot.state === "failed") {
      fireError(slot.error);
    } else if (slot.state === "ready") {
      fireReady();
    }
    return self;
  }

  // ---------- 共享环视指针追踪：document 级至多一个 pointermove，80ms 节流 + 尾帧补偿，rect 缓存 ----------
  var zuPetLookSubs = typeof Map === "function" ? new Map() : null;   // adapter -> rect 缓存（null = 需重测）
  var zuPetLookListener = null;
  var zuPetLookResizeListener = null;
  var zuPetLookThrottleAt = 0;
  var zuPetLookTrailTimer = 0;
  var zuPetLookLastEvent = null;

  function zuPetLookMeasure(adapter) {
    try {
      var el = adapter && adapter.el;
      if (el && typeof el.getBoundingClientRect === "function") return el.getBoundingClientRect();
    } catch (e) { }
    return null;
  }

  function zuPetLookProcess(ev) {
    if (!zuPetLookSubs || !zuPetLookSubs.size) return;
    if (!zuPetWinFocused()) {
      zuPetDiagState.lookActive = 0;
      return;
    }
    var now = zuPetNow();
    var gazing = 0;
    zuPetLookSubs.forEach(function (rect, adapter) {
      if (!adapter || adapter.disposed || !adapter.lookEligible || !adapter.lookEligible()) return;
      var r = rect || zuPetLookMeasure(adapter);
      if (r) zuPetLookSubs.set(adapter, r);
      else return;
      var dx = ev.clientX - (r.left + r.width / 2);
      var dy = ev.clientY - (r.top + r.height / 2);
      adapter.setPointer(dx, dy, now);
      if (adapter.animator && adapter.animator.gaze) gazing++;
    });
    zuPetDiagState.lookActive = gazing > 0 ? 1 : 0;
    zuPetDiagState.lastTickAt = now;
  }

  function zuPetLookHandleEvent(ev) {
    if (!ev || typeof ev.clientX !== "number") return;
    zuPetLookLastEvent = ev;
    var now = zuPetNow();
    var wait = ZU_PET_LOOK_THROTTLE_MS - (now - zuPetLookThrottleAt);
    if (wait > 0) {
      if (!zuPetLookTrailTimer && typeof setTimeout === "function") {
        var timer = setTimeout(function () {
          zuPetLookTrailTimer = 0;
          zuPetDiagState.timers = 0;
          zuPetLookThrottleAt = zuPetNow();
          var pendingEv = zuPetLookLastEvent;
          zuPetLookLastEvent = null;
          if (pendingEv) zuPetLookProcess(pendingEv);
        }, wait);
        if (timer && typeof timer.unref === "function") timer.unref();
        zuPetLookTrailTimer = timer;
        zuPetDiagState.timers = 1;
      }
      return;
    }
    zuPetLookThrottleAt = now;
    var pendingEv = zuPetLookLastEvent;
    zuPetLookLastEvent = null;
    zuPetLookProcess(pendingEv);
  }

  function zuPetLookDetach() {
    if (zuPetLookListener && typeof document !== "undefined" && document) {
      try { document.removeEventListener("pointermove", zuPetLookListener, true); } catch (e) { }
      zuPetLookListener = null;
    }
    if (zuPetLookResizeListener && typeof window !== "undefined" && window) {
      try { window.removeEventListener("resize", zuPetLookResizeListener, false); } catch (e) { }
      zuPetLookResizeListener = null;
    }
    if (zuPetLookTrailTimer) {
      if (typeof clearTimeout === "function") {
        try { clearTimeout(zuPetLookTrailTimer); } catch (e) { }
      }
      zuPetLookTrailTimer = 0;
    }
    zuPetLookLastEvent = null;
    zuPetDiagState.listeners = 0;
    zuPetDiagState.timers = 0;
    zuPetDiagState.lookActive = 0;
  }

  function zuPetLookEnsureArm() {
    var need = false;
    if (zuPetLookSubs) {
      zuPetLookSubs.forEach(function (rect, adapter) {
        if (!need && adapter && !adapter.disposed && typeof adapter.lookEligible === "function" && adapter.lookEligible()) need = true;
      });
    }
    if (!need) {
      if (zuPetLookListener) zuPetLookDetach();
      return;
    }
    if (zuPetLookListener) return;
    if (typeof document === "undefined" || !document || typeof document.addEventListener !== "function") return;
    zuPetLookListener = function (ev) { zuPetLookHandleEvent(ev); };
    document.addEventListener("pointermove", zuPetLookListener, true);
    if (typeof window !== "undefined" && window && typeof window.addEventListener === "function") {
      zuPetLookResizeListener = function () {
        if (zuPetLookSubs) zuPetLookSubs.forEach(function (rect, adapter) {
          zuPetLookSubs.set(adapter, null);   // 事件失效：下次拍重测
        });
      };
      window.addEventListener("resize", zuPetLookResizeListener, false);
    }
    zuPetDiagState.listeners = zuPetLookResizeListener ? 2 : 1;
  }

  function zuPetLookSubscribe(adapter) {
    if (!adapter || adapter.disposed || !zuPetLookSubs) return;
    if (!zuPetLookSubs.has(adapter)) zuPetLookSubs.set(adapter, null);
    zuPetLookEnsureArm();
    zuPetDiagSync();
  }

  function zuPetLookUnsubscribe(adapter) {
    if (!zuPetLookSubs) return;
    if (adapter) zuPetLookSubs.delete(adapter);
    zuPetLookEnsureArm();
    zuPetDiagSync();
  }

  function zuPetLookInvalidateRect(adapter) {
    if (!zuPetLookSubs || !adapter) return;
    if (zuPetLookSubs.has(adapter)) zuPetLookSubs.set(adapter, null);
  }

  // 每拍对账（G 在 zuMascotTick 里调用一次）：合格 pet 消失即摘监听，重新合格即挂回
  function zuPetLookSyncArm() {
    zuPetLookEnsureArm();
    zuPetDiagSync();
  }
