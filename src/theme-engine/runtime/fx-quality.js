/* Quality tiers govern particle/object budgets and post-processing. Degrade and
 * recover with hysteresis so frame noise never toggles the tier back and forth. */
function raxCreateQuality(opts) {
  var levels = ["off", "low", "medium", "high", "ultra"], current = opts.level || "medium";
  var longFrames = 0, goodFrames = 0, degraded = false, tierIndex = levels.indexOf(current);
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
      /* Degrade stepwise: every saturated 3-long-frame window drops one tier (floor "low"; never
       * auto to "off" so hysteresis recovery stays reachable). The latch no longer blocks further
       * drops — sustained overload must keep stepping down instead of parking one tier too high. */
      if (longFrames >= 3 && tierIndex > 1) { degraded = true; longFrames = 0; set(levels[clamp(tierIndex - 1)], "budget_long_frame"); }
      else if (degraded && goodFrames >= 180 && tierIndex < levels.length - 1) { degraded = false; set(levels[clamp(tierIndex + 1)], "recovered"); }
    },
    set: set,
    reset: function (level) { longFrames = 0; goodFrames = 0; degraded = false; tierIndex = clamp(levels.indexOf(level || current)); current = levels[tierIndex]; }
  };
}
