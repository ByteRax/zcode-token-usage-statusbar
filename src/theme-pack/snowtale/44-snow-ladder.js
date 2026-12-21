/* 自适应质量阶梯（SnowFX v2 · CP3；DESIGN「PixiJS v8 / WebGL2」§4、§5「新质量策略默认自动，复用已有入口」）。
 * 以 1 秒为一块统计帧间隔与本帧耗时：连续 3 秒超预算 → 降一档，顺序「飞屑 → 近雪 → 材质」；连续 15 秒低于
 * 预算 75% → 升一档。adaptive（默认）＝阶梯生效；balanced＝固定在「飞屑关」不自动升降；eco 由 Canvas2D
 * 静态路径承担，不进本模块。入口就是既有的 runtime.quality，不新增设置键。
 * 超预算分原因（2026-12-20 放宽降档门槛）：严重掉帧（本块 >20% 的帧错过垂直同步）不问原因照旧降档；轻度掉帧（>5%）
 * 只有场景自身也重（耗时 p95 > 刷新周期的 25%）才算超预算。场景很轻时的轻度掉帧不是场景造成的——流式输出期间宿主
 * 自己在重排，真机 54–56fps 而场景只占 0.2–0.4ms，按旧规则（>5% 就降）会一路降到最低档，降档救不了宿主、只是白白掉画质。
 * 预算＝目标刷新周期，缺省 60Hz（16.7ms，BENCH「默认目标 60Hz」；低端按目标帧率由调用方传 budgetMs）。不按观测到的
 * 帧间隔去学更短的预算：自适应刷新屏（ProMotion 60/120 切换）或窗口在两块屏之间移动时，学到的短预算会一直生效，
 * 把正常的 60Hz 帧全部记成丢帧并一路降满且无法恢复（P5 复审 R5）。120Hz 屏上的 8.3ms 帧本就远低于预算。
 * 纯状态机：不读时钟、不订阅事件、稳态零分配（直方图与计数器复用），便于固定种子回归。 */
var RAX_SNOW_LADDER_TIERS = ["full", "no-debris", "no-near-snow", "simple-material"];
/* 降档门槛：DROP＝严重掉帧（不问原因）；DROP_LIGHT＝轻度掉帧的起点，只在场景自身耗时 p95 超过刷新周期的 HEAVY 倍时才算数。 */
var RAX_SNOW_LADDER_DROP = 0.2, RAX_SNOW_LADDER_DROP_LIGHT = 0.05, RAX_SNOW_LADDER_HEAVY = 0.25;
function raxCreateSnowLadder(opts) {
  var budgetMs = opts && Number.isFinite(opts.budgetMs) && opts.budgetMs > 0 ? opts.budgetMs : 1000 / 60;
  var policy = opts && opts.policy === "balanced" ? "balanced" : "adaptive";
  var blockMs = opts && Number.isFinite(opts.blockMs) && opts.blockMs > 0 ? opts.blockMs : 1000;
  var degradeBlocks = opts && Number.isFinite(opts.degradeBlocks) ? opts.degradeBlocks : 3;
  var recoverBlocks = opts && Number.isFinite(opts.recoverBlocks) ? opts.recoverBlocks : 15;
  var level = policy === "balanced" ? 1 : 0, changes = 0;
  var reason = policy === "balanced" ? "policy_balanced" : "policy_adaptive";
  var hist = new Uint32Array(129), frames = 0, dropped = 0, blockStart = null, overBlocks = 0, underBlocks = 0;
  var lastBlock = { frames: 0, droppedRatio: 0, costP95: 0, over: false, under: false };
  /* 直方图每格 0.5ms（64 格）＋溢出格：格 i 记 [0.5i, 0.5i+0.5) 的耗时，p95 取格中点（偏差 ≤0.25ms）。
   * 不能取格上界：75% 预算的恢复门限只有约 0.7ms 的余量，取上界会把真实 p95 在预算 70%–75% 的场景永远判不到「低于 75%」。 */
  function costP95() {
    var total = 0, i;
    for (i = 0; i < hist.length; i++) total += hist[i];
    if (!total) return 0;
    var need = Math.ceil(total * 0.95), cum = 0;
    for (i = 0; i < hist.length; i++) { cum += hist[i]; if (cum >= need) return i >= 128 ? 64 : (i + 0.5) * 0.5; }
    return 64;
  }
  function closeBlock() {
    var p95 = 0;
    if (frames) {
      var ratio = dropped / frames;
      p95 = costP95();
      lastBlock.frames = frames; lastBlock.droppedRatio = ratio; lastBlock.costP95 = p95;
      /* 超预算：本块严重掉帧（>20% 的帧错过一次垂直同步，间隔 >1.5×刷新周期），或耗时 p95 超过刷新周期，
       * 或轻度掉帧（>5%）且场景自身耗时 p95 超过刷新周期的 25%（场景占得了一帧的四分之一，才有可能是它拖的）。
       * 场景很轻时的轻度掉帧不算：那是宿主自己的事，降档救不了。
       * 低于预算 75%：几乎没有丢帧且耗时 p95 < 0.75×刷新周期。 */
      lastBlock.over = ratio > RAX_SNOW_LADDER_DROP || p95 > budgetMs || (ratio > RAX_SNOW_LADDER_DROP_LIGHT && p95 > budgetMs * RAX_SNOW_LADDER_HEAVY);
      lastBlock.under = ratio <= 0.01 && p95 < budgetMs * 0.75;
    } else {
      /* 空块（整秒没有一个有效帧：后台恢复、冻结态稀疏补帧、上下文丢失暂停）＝没有证据：不升不降，
       * 也不沿用上一块的结论——否则一次静默会给「连续超预算」白加一秒。 */
      lastBlock.over = false; lastBlock.under = false;
    }
    hist.fill(0); frames = 0; dropped = 0;
    if (policy !== "adaptive") { overBlocks = 0; underBlocks = 0; return false; }
    var changed = false;
    if (lastBlock.over) {
      overBlocks++; underBlocks = 0;
      if (overBlocks >= degradeBlocks && level < RAX_SNOW_LADDER_TIERS.length - 1) {
        level++; overBlocks = 0; reason = "budget_over_3s"; changes++; changed = true;
      }
    } else {
      overBlocks = 0;
      if (lastBlock.under) {
        underBlocks++;
        if (underBlocks >= recoverBlocks && level > 0) { level--; underBlocks = 0; reason = "budget_under_15s"; changes++; changed = true; }
      } else underBlocks = 0;
    }
    return changed;
  }
  return {
    /* 每帧一次：nowMs 单调毫秒，frameMs＝与上一帧的间隔，costMs＝本帧场景耗时。间隔 >250ms（后台恢复、
     * 切页、断点）的帧不计入——恢复后不拿被截断的 dt 当超预算证据。返回当前档位。 */
    observe: function (nowMs, frameMs, costMs) {
      if (policy !== "adaptive") return level;
      if (!Number.isFinite(nowMs)) return level;
      if (blockStart === null) blockStart = nowMs;
      if (Number.isFinite(frameMs) && frameMs > 0 && frameMs <= 250) {
        frames++;
        if (frameMs > budgetMs * 1.5) dropped++;
        hist[!(costMs > 0) ? 0 : costMs >= 64 ? 128 : Math.min(127, Math.floor(costMs * 2))]++;
      }
      if (nowMs - blockStart >= blockMs) { closeBlock(); blockStart = nowMs; }
      return level;
    },
    get level() { return level; },
    get tier() { return RAX_SNOW_LADDER_TIERS[level]; },
    get reason() { return reason; },
    get changes() { return changes; },
    get budgetMs() { return budgetMs; },
    get policy() { return policy; },
    /* 切换策略（设置里的性能模式）或切换主题：统计清零，档位回到该策略的起点。 */
    reset: function (nextPolicy) {
      if (nextPolicy === "balanced" || nextPolicy === "adaptive") policy = nextPolicy;
      level = policy === "balanced" ? 1 : 0; reason = policy === "balanced" ? "policy_balanced" : "policy_adaptive";
      overBlocks = 0; underBlocks = 0; blockStart = null; frames = 0; dropped = 0; hist.fill(0);
      lastBlock = { frames: 0, droppedRatio: 0, costP95: 0, over: false, under: false };
    },
    block: function () { return { frames: lastBlock.frames, droppedRatio: lastBlock.droppedRatio, costP95: lastBlock.costP95, overBlocks: overBlocks, underBlocks: underBlocks }; }
  };
}
