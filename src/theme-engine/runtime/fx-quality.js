/* Quality tiers govern particle/object budgets and post-processing. Degrade and
 * recover with hysteresis so frame noise never toggles the tier back and forth. */
function raxCreateQuality(opts) {
  var levels = ["off", "low", "medium", "high", "ultra"], current = opts.level || "medium";
  var longFrames = 0, goodFrames = 0, degraded = false, tierIndex = levels.indexOf(current);
  var recoverTargetIndex = tierIndex;   /* D0/D1：恢复目标＝降档前的合法起点；稳定窗口逐档爬回，绝不自动冲过 */
  var config = opts.tiers || {};
  function clamp(i) { return Math.max(0, Math.min(levels.length - 1, i)); }
  function set(level, reason) {
    var next = levels.indexOf(level);
    if (next < 0 || next === tierIndex) return false;
    var previous = current;
    tierIndex = next; current = level;
    if (opts.onChange) opts.onChange(level, previous, reason || "set");
    return true;
  }
  return {
    get level() { return current; },
    budget: function (key, fallback) {
      var tier = config[current];
      return tier && Number.isFinite(tier[key]) ? tier[key] : fallback;
    },
    observe: function (frameMs) {
      if (!Number.isFinite(frameMs) || current === "off") return;
      if (frameMs > 50) { longFrames++; goodFrames = 0; } else { goodFrames++; longFrames = Math.max(0, longFrames - 1); }
      /* 逐档下降：每 3 个饱和长帧降一档（地板 low，绝不自动到 off）。 */
      if (longFrames >= 3 && tierIndex > 1) {
        if (!degraded) recoverTargetIndex = tierIndex;   /* 首次降档记录恢复起点 */
        degraded = true; longFrames = 0;
        set(levels[clamp(tierIndex - 1)], "budget_long_frame");
      } else if (longFrames >= 3 && tierIndex === 1) {
        /* 2.1 A04-03：地板档无法再降——长帧计数清零。旧实现积压无界增长（好帧每帧只 −1），
         * 恢复爬档后第一个长帧立即被打回低档（跳档抖动；CP1 实测恢复多耗整段 180 帧窗口）。 */
        longFrames = 0;
      } else if (degraded && goodFrames >= 180) {
        /* 复审 D0/D1：每个稳定窗口（180 好帧）只回升一档，回升后清零本级计数、继续等下一段
         * 稳定窗口，爬到恢复起点即退出恢复态——既不闩死在中间档，也不自动冲 ultra/off。 */
        goodFrames = 0;
        if (tierIndex < recoverTargetIndex) set(levels[clamp(tierIndex + 1)], "recovered");
        if (tierIndex >= recoverTargetIndex) { degraded = false; recoverTargetIndex = tierIndex; }
      }
    },
    set: set,
    reset: function (level) { longFrames = 0; goodFrames = 0; degraded = false; tierIndex = clamp(levels.indexOf(level || current)); current = levels[tierIndex]; recoverTargetIndex = tierIndex; }
  };
}
