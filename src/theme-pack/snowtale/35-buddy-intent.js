/* RaxBox 2.1 · W4（04-WORLD「自主伙伴」；IF §7）：伙伴意图层——选择层只提出意图，物理层独占坐标与接触
 * （10-snow-physics 的 intentStep 执行移动／接触与全部特效），渲染层只消费 renderSnapshot()。本分片是
 * 纯逻辑：不碰 DOM／window／存储，不持坐标（意图里的 targetX 只是物理层给出的只读投影），随机只经
 * opts.rand（10-snow-physics 里独立的伙伴种子流）——新增流不改既有三条流（main／visRand／r2Random）的
 * 序列，固定种子回归逐位不变；autonomy=legacy 或本分片未装载时物理层一行守卫跳过，行为与 2.0 相同。
 *
 * 调度：按实例稳定 id 分散到 4Hz（60Hz 物理步里 (step + id) % 15 === 0 才决策；quiet 30 步一拍），
 * 动作／碰撞仍按原物理步推进；目标查找只读「每区域共享可达目标索引」（physics 提供，occupancyDirty 才
 * 重建），决策拍以外不做任何逐帧全局搜索（18 只并发时每步期望 1.2 次决策）。
 *
 * 目标占用：key（"gift:<id>"／"tree:<id>"／"ball:<id>"／"snowman:<id>"／"fire"）→ { owner, epoch, until }；
 * owner＝伙伴稳定 id，epoch 单调（物理层重挂／让位核对用），until＝有效期（到期 sweep 释放，无永久占用）。
 * 拖动立即取消 AI、占用释放一次（physics grabBuddy → dropIntent）。
 *
 * 优先序（04-WORLD，物理层循环里的既有 continue 顺序即实现）：销毁／安全暂停、用户拖动、掉落与降落伞、
 * 铲车避险、攀爬落地、冰场交接（transferLock 停摆门）——全部排在意图块之前；意图只在「漫步／发呆」时
 * 接单（zuBuddyIntentFree 真值表），目标超时／目标消失／风向突变 → 放弃意图回到可达状态，防来回抖动。 */
var ZU_BUDDY_PRIORITY = ["destroyed", "dragged", "falling", "plowDodge", "climbing", "transfer", "action", "stroll"];
/* 意图接单资格真值表（与 zuLinkBuddyTransferable 同型的纯描述符；04-WORLD：目标动作排在冰场交接之后，
 * 只剩漫步／发呆可接单）。 */
function zuBuddyIntentFree(d) {
  return !!d && d.leaving !== true && d.dragging !== true && d.falling !== true && d.parachute !== true &&
    d.plowRisk !== true && d.climbing !== true && d.toLadder !== true && d.wall !== true &&
    d.transferLock !== true && d.cannon !== true && d.carrying !== true && d.cheering !== true &&
    d.hidden !== true && (d.action === "stroll" || d.action === "idle");
}
/* 目标占用表。ttl 秒；同 owner 续占用不换 epoch；被他人占用且未到期 → 0（接单失败）。 */
function zuBuddyClaims() {
  var table = Object.create(null), epochSeq = 0, stats = { made: 0, expired: 0, released: 0 };
  return {
    claim: function (key, owner, t, ttl) {
      if (typeof key !== "string" || !key || !Number.isFinite(t)) return 0;
      var cur = table[key];
      if (cur && cur.owner !== owner && t < cur.until) return 0;
      var epoch = cur && cur.owner === owner ? cur.epoch : ++epochSeq;
      table[key] = { owner: owner, epoch: epoch, until: t + (ttl > 0 ? ttl : 12) };
      stats.made++;
      return epoch;
    },
    releaseOwner: function (owner) {
      var n = 0;
      Object.keys(table).forEach(function (key) { if (table[key].owner === owner) { delete table[key]; n++; } });
      stats.released += n;
      return n;
    },
    held: function (key, owner, t) { var c = table[key]; return !!c && c.owner === owner && t < c.until; },
    ownerOf: function (key) { var c = table[key]; return c ? c.owner : 0; },
    epochOf: function (key) { var c = table[key]; return c ? c.epoch : 0; },
    sweep: function (t) {
      Object.keys(table).forEach(function (key) { if (t >= table[key].until) { delete table[key]; stats.expired++; } });
    },
    size: function () { return Object.keys(table).length; },
    stats: function () { return { made: stats.made, expired: stats.expired, released: stats.released, live: this.size() }; }
  };
}
/* 意图引擎。opts: { rand, autonomy }（autonomy 由 physics 每步经 ctx 传入，这里只存缺省）。
 * 引擎在 b.intent 上写意图对象（物理层消费、清）；记忆（冷却／打盹）按实例 id 存内部表，随 sync 剪枝。 */
function zuBuddyIntentEngine(opts) {
  var rand = opts && typeof opts.rand === "function" ? opts.rand : function () { return 0; };
  var claims = zuBuddyClaims();
  var memory = Object.create(null);   /* id → { cooldown: {action: until}, nap: {since, allowedAt, wakeAt}, glanceAt, lastMoveAt } */
  var stats = { decisions: 0, intents: 0, aborts: 0, expired: 0 };
  function mem(id) { return memory[id] || (memory[id] = { cooldown: Object.create(null), idleSince: -1, glanceAt: -1e9 }); }
  return {
    claims: claims,
    stats: function () { return { decisions: stats.decisions, intents: stats.intents, aborts: stats.aborts, expired: stats.expired, claims: claims.stats() }; },
    /* 每固定步一次（physics 固定步调用）。ctx 由物理层组装：{ t, step, autonomy, buddies, aiPhase, wind,
     * storm, reach(region), describe(b), propose(b, ctx, mem) → 意图|null, resolve(key), forgetIds }。
     * 引擎职责：占用 sweep、空闲记账（每只每步一次 O(1) 比较，非全局搜索）、意图超时／目标消失／占用被夺
     * 的放弃、到期伙伴的决策派发（写 b.intent）。 */
    tick: function (ctx) {
      if (!ctx || !ctx.buddies) return;
      claims.sweep(ctx.t);
      var quiet = ctx.autonomy === "quiet", every = quiet ? 30 : 15;
      for (var i = 0; i < ctx.buddies.length; i++) {
        var b = ctx.buddies[i];
        if (b.transferHidden) continue;
        var moving = Math.abs(b.vx || 0) > 5 || Math.abs(b.vy || 0) > 5;
        var m = mem(b.id);
        /* 打盹记账：空闲＝发呆态且不动的连续时长（每步 O(1) 比较，非全局搜索）；-1＝不空闲（0 是合法时刻）。 */
        if (moving || b.intent) m.idleSince = -1;
        else if (b.action === "idle") { if (m.idleSince < 0) m.idleSince = ctx.t; }
        else m.idleSince = -1;
        var it = b.intent;
        if (it) {
          /* 意图维持：超时／目标消失／占用被夺 → 放弃（回到可达状态，不跨空隙追）。 */
          if (ctx.t > it.expiresAt) { stats.expired++; this.drop(b, "expired"); continue; }
          if (it.targetKey && !ctx.resolve(it.targetKey)) { stats.aborts++; this.drop(b, "gone"); continue; }
          if (it.targetKey && !claims.held(it.targetKey, b.id, ctx.t)) { stats.aborts++; this.drop(b, "lost"); continue; }
          continue;   /* 有意图在身：本步只做维持检查，不新接单 */
        }
        if ((ctx.step + b.id) % every !== 0) continue;   /* 4Hz 分片：非本伙伴的决策拍 */
        var d = ctx.describe(b);
        if (!zuBuddyIntentFree(d)) continue;
        var intent = ctx.propose(b, ctx, m);   /* 36 分片：物种脚本选择（含全体打盹／看向），拿不到＝null */
        if (!intent) continue;
        if (quiet && intent.priority === "game") continue;   /* 安静档只保留环境动作（打盹／取暖／避风／整理／看向） */
        if (intent.targetKey) {
          var epoch = claims.claim(intent.targetKey, b.id, ctx.t, intent.ttl || 12);
          if (!epoch) continue;   /* 被别的伙伴占着：这一拍不抢（下一拍再试） */
          intent.claimEpoch = epoch;
        }
        intent.phase = "approach"; intent.phaseT = 0; intent.startT = ctx.t;
        b.intent = intent;
        stats.decisions++; stats.intents++;
      }
    },
    /* 放弃意图：占用释放一次、状态回漫步（物理层在拖动／铲车避险入口也调它）。
     * opts.onDrop（物理层提供）在每次放弃时回调——物理层用来归还被携带的目标（小精灵掉落礼物等）。 */
    drop: function (b, why) {
      if (!b.intent) { if (opts && typeof opts.onDrop === "function") opts.onDrop(b); return; }
      if (b.intent.targetKey) claims.releaseOwner(b.id);
      b.intent = null;
      if (opts && typeof opts.onDrop === "function") opts.onDrop(b);
    },
    /* 物理 API：拖动／交接／重建时清一只伙伴的意图与占用（占用释放一次）。 */
    dropIntent: function (b) {
      if (b.intent) stats.aborts++;
      this.drop(b, "manual");
    },
    /* 伙伴数组重建（setBuddyCounts／spawnBuddies）后剪记忆，防泄漏；占用表按 ownerId 一并清。 */
    sync: function (buddies) {
      var seen = Object.create(null);
      for (var i = 0; i < buddies.length; i++) seen[buddies[i].id] = true;
      Object.keys(memory).forEach(function (id) { if (!seen[id]) { claims.releaseOwner(+id); delete memory[id]; } });
    },
    /* 打盹（全体：发呆且不动连续 90 秒后允许睡；恢复错峰＝wakeAt 按实例 id 错开＋伙伴流抖动）。
     * 记账在 tick 的每步 O(1) 比较（idleSince），这里只读资格与登记唤醒时刻。 */
    napEligible: function (b, t) {
      var m = memory[b.id];
      return !!m && m.idleSince >= 0 && t - m.idleSince >= 90;
    },
    napBegin: function (b, t) { var m = mem(b.id); m.idleSince = -1; return t + 7 + (b.id % 5) * 1.6 + (rand() || 0) * 2; },
    napWake: function (b, t) { mem(b.id).idleSince = -1; },
    /* 看向思考中的输入框：每只 ≥25s 一次，短暂（物理层 0.8s 姿态）。 */
    glanceEligible: function (b, t, aiPhase) { return aiPhase === "thinking" && t - mem(b.id).glanceAt >= 25; },
    glanceBegin: function (b, t) { mem(b.id).glanceAt = t; },
    cooldownOf: function (b, action) { var m = memory[b.id]; return m && m.cooldown[action] || 0; },
    cooldownSet: function (b, action, t, dur) { mem(b.id).cooldown[action] = t + Math.max(1, dur); }
  };
}
