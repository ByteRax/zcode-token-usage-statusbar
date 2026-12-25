/* SnowFX 5.2 R2 · 23-patch-finalize — 补丁统一收尾的纯逻辑（P1-02）。不依赖 DOM／Pixi。
 *
 * 为什么：drain 原先用「最新已完成检查点」的位置配「当前」铲刃做 behindFace 分桶与 deposit——physicsStepId=100 而
 * checkpointStep=97 时材料点来自第 97 步、铲刃是现在的，车后／车前分桶、8px bin 回写与 toBlade 全部错位（雪浪突变、
 * 卸雪位置错、提前转交铲斗）。收尾统一成一条流水线（宿主在 18-mpm-patches 的 drain／DRAINING）：
 *   finalizePatch → stopNewSubmission → captureTargetStep → selectLatestValidCheckpoint → replayMissingSteps
 *   → validateState → classifyMaterial → transferMassOnce → releaseResources
 * 本文件提供其中两块纯逻辑：
 *   zuMpmFinalizePlan   算「目标步／从哪步重放／重放几步／缺几步／是否精确」——目标步只取已提交／已推进的步，
 *                       绝不补算尚未发生的物理步；
 *   zuMpmCreateFinalizer step() 路径专用的有界异步等待小状态机：GPU 回读迟到时最多等 maxWaitSteps 个物理步或
 *                       maxWaitMs 墙钟（先到为准），不无限等。forceDrain／discard／setGpu／设备丢失不走它，
 *                       必须同步立即收尾。 */

/* 收尾计划。info＝{ stepSeq, checkpointStep, latestCheckpointStep, historyCoverage }，
 * historyCoverage 是 history.coverage(checkpointStep, stepSeq) 的 { replayable, missing }。
 * 返回 { targetStep, fromStep, replaySteps, gapSteps, exact, freshCheckpointAvailable }。 */
function zuMpmFinalizePlan(info) {
  if (!info || typeof info !== "object") info = {};
  var stepSeq = Number.isSafeInteger(info.stepSeq) && info.stepSeq >= 0 ? info.stepSeq : 0;
  var cpStep = Number.isSafeInteger(info.checkpointStep) && info.checkpointStep >= 0 ? info.checkpointStep : 0;
  var latest = Number.isSafeInteger(info.latestCheckpointStep) ? info.latestCheckpointStep : -1;
  var cov = info.historyCoverage && typeof info.historyCoverage === "object" ? info.historyCoverage : {};
  var targetStep = stepSeq;                        /* 目标步＝实际完成的最后物理步；不补算未来 */
  if (cpStep > targetStep) cpStep = targetStep;    /* 防御：检查点步号来自未来时按目标步收 */
  var need = targetStep - cpStep;
  var covReplayable = Number.isFinite(cov.replayable) && cov.replayable > 0 ? cov.replayable : 0;
  if (covReplayable > need) covReplayable = need;
  var gapSteps = need - covReplayable;
  return {
    targetStep: targetStep,
    fromStep: cpStep,
    replaySteps: covReplayable,
    gapSteps: gapSteps,
    exact: gapSteps === 0,
    freshCheckpointAvailable: latest > cpStep   /* 有比当前检查点更新的完成回读可等／可导 */
  };
}

/* 有界异步收尾的等待状态机。
 * 状态：idle → waiting → done（调用方拿到目标步状态后判 done）｜ timeout（任一界先到）；
 * released（调用方释放后终态，begin 不再进入等待——幂等，无副作用）。
 * tick 在等待态每调用计一个物理步；maxWaitSteps 与 maxWaitMs 任一先到即 timeout。 */
function zuMpmCreateFinalizer(opts) {
  var o = opts && typeof opts === "object" ? opts : {};
  var maxSteps = Number.isSafeInteger(o.maxWaitSteps) && o.maxWaitSteps >= 1 ? o.maxWaitSteps : 3;
  var maxMs = Number.isFinite(o.maxWaitMs) && o.maxWaitMs >= 0 ? o.maxWaitMs : 80;
  var st = "idle", reason = null, beginMs = -1, waited = 0, waitedMs = 0;
  return {
    begin: function (r) {
      if (st === "released" || st === "waiting") return st;   /* 幂等：等待中重复 begin 不重置已等待的量 */
      st = "waiting"; reason = typeof r === "string" ? r : ""; beginMs = -1; waited = 0; waitedMs = 0;
      return st;
    },
    tick: function (nowMs) {
      if (st !== "waiting") return st;
      var t = Number.isFinite(nowMs) ? nowMs : 0;
      if (beginMs < 0) beginMs = t;
      waited++; waitedMs = t - beginMs;
      if (waited >= maxSteps || (waitedMs >= maxMs)) { st = "timeout"; return "timeout"; }
      return "waiting";
    },
    /* 调用方在等待中拿到了目标步状态（回读落地并导入）后调用；此后 tick 稳定返回 done。 */
    finish: function () { if (st === "waiting" || st === "timeout") st = "done"; return st; },
    /* 释放（宿主 drain／dispose 之后）：终态，begin 不再进入等待。 */
    release: function () { st = "released"; return st; },
    state: function () { return st; },
    info: function () { return { state: st, reason: reason, waitedSteps: waited, waitedMs: waitedMs, maxWaitSteps: maxSteps, maxWaitMs: maxMs }; }
  };
}
