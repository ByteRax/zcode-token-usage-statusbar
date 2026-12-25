/* SnowFX 5.2 R2 · 22-mpm-history — 物理输入历史环形缓冲与精确重放（P1-03）。
 *
 * 为什么：GPU 主求解的接管补步原先用「当前铲刃速度 × 落后步数」估计式回拨——铲车有加减速（PLOW_ACCEL/DECEL）、
 * 重载阻力、抬斗、CFL 自适应子步数与不同步长，落后的每一步真实输入各不相同，估计式还原的状态与 GPU 实际走过的
 * 状态差几十 px，收尾分类（车后／车前分桶、deposit 的 8px bin、toBlade）随之整体错位。这里把每个成功推进的物理步
 * 的真实输入（stepId、帧步长、子步计划、铲刃位置与姿态、方向、材料、边界态与外脉冲槽位）记进固定容量 TypedArray
 * 环形缓冲（缺省 16＝接管上限 8 步＋收尾等待 3 步＋安全余量；预分配、不逐帧建对象、不 JSON 序列化）；接管补步与
 * 最终收尾都经 zuMpmReplaySteps 按「当时的真实输入」逐步重放。缺步（历史溢出）时绝不伪造输入：只重放连续可用的
 * 后缀，缺失步数如实上报（missing＞0、truncated＝true）。
 *
 * 重放只推进求解器（setBlade＋stepPlan，与当时完全相同的计划），不触发特效、事件、质量转移或状态机。
 * 本文件是纯算法模块：不知道雪面、铲斗生命周期与 DOM（分片 17／18 同一工厂作用域，顶层函数跨分片可见）。 */

/* 物理输入历史。capacity 缺省 16；record(stepId, input) 的 input 字段：
 *   dt（必填，帧步长）、substeps／dtSub（子步计划）、bladeX（区域局部）／bladeTop／bladeVx／bladeTan／dir、
 *   materialId、boundaryState、impulseX／impulseY（外脉冲槽位，当前恒 0，留字段）。 */
function zuMpmCreateHistory(capacity) {
  var cap = Number.isSafeInteger(capacity) && capacity >= 1 && capacity <= 4096 ? capacity : 16;
  var hStep = new Float64Array(cap), hDt = new Float64Array(cap), hDtSub = new Float64Array(cap);
  var hSub = new Int32Array(cap), hBladeX = new Float64Array(cap), hBladeTop = new Float64Array(cap);
  var hBladeVx = new Float64Array(cap), hBladeTan = new Float64Array(cap), hDir = new Int32Array(cap);
  var hMat = new Int32Array(cap), hBound = new Int32Array(cap), hImpX = new Float64Array(cap), hImpY = new Float64Array(cap);
  var start = 0, n = 0;   /* 环：最老步在 start；满后挤掉最老的（缺步只发生在旧端） */
  function slotOf(stepId) {
    for (var k = 0; k < n; k++) { var s = (start + k) % cap; if (hStep[s] === stepId) return s; }
    return -1;
  }
  return {
    get capacity() { return cap; },
    /* 记录一个物理步的真实输入。同一步重记录是覆盖（幂等）；非法 stepId／dt 返回 false 不记。 */
    record: function (stepId, input) {
      if (!Number.isSafeInteger(stepId) || stepId < 0 || !input || typeof input !== "object") return false;
      var dt = input.dt;
      if (!Number.isFinite(dt) || dt <= 0 || dt > 0.25) return false;
      var sub = input.substeps | 0;
      if (!(sub >= 1)) sub = 1;
      var dtSub = Number.isFinite(input.dtSub) && input.dtSub > 0 ? input.dtSub : dt / sub;
      var s = slotOf(stepId);
      if (s < 0) {
        if (n >= cap) { start = (start + 1) % cap; n--; }
        s = (start + n) % cap; n++;
      }
      hStep[s] = stepId; hDt[s] = dt; hSub[s] = sub; hDtSub[s] = dtSub;
      hBladeX[s] = Number.isFinite(input.bladeX) ? input.bladeX : Infinity;   /* Infinity＝无铲斗（与 17 setBlade 同义） */
      hBladeTop[s] = Number.isFinite(input.bladeTop) ? input.bladeTop : 0;
      hBladeVx[s] = Number.isFinite(input.bladeVx) ? input.bladeVx : 0;
      hBladeTan[s] = Number.isFinite(input.bladeTan) ? input.bladeTan : 0;
      hDir[s] = input.dir === -1 ? -1 : 1;
      hMat[s] = Number.isFinite(input.materialId) ? (input.materialId | 0) : 0;
      hBound[s] = Number.isFinite(input.boundaryState) ? (input.boundaryState | 0) : 0;
      hImpX[s] = Number.isFinite(input.impulseX) ? input.impulseX : 0;
      hImpY[s] = Number.isFinite(input.impulseY) ? input.impulseY : 0;
      return true;
    },
    has: function (stepId) { return slotOf(stepId) >= 0; },
    /* 取一步的输入拷进调用方复用的 out（热路径零分配）；缺步返回 null。 */
    get: function (stepId, out) {
      var s = slotOf(stepId);
      if (s < 0 || !out || typeof out !== "object") return null;
      out.stepId = stepId; out.dt = hDt[s]; out.substeps = hSub[s]; out.dtSub = hDtSub[s];
      out.bladeX = hBladeX[s]; out.bladeTop = hBladeTop[s]; out.bladeVx = hBladeVx[s]; out.bladeTan = hBladeTan[s];
      out.dir = hDir[s]; out.materialId = hMat[s]; out.boundaryState = hBound[s];
      out.impulseX = hImpX[s]; out.impulseY = hImpY[s];
      return out;
    },
    range: function () {
      if (!n) return { oldest: -1, newest: -1, count: 0 };
      return { oldest: hStep[start], newest: hStep[(start + n - 1) % cap], count: n };
    },
    /* (fromExclusive, toStep] 里从 from+1 起连续可重放的步数与缺失步数——重放必须从已知状态（检查点）的下一步
     * 开始，所以「连续」从 from+1 起算；历史是 id 连续的后缀，一缺即断。 */
    coverage: function (fromStepExclusive, toStep) {
      if (!Number.isSafeInteger(fromStepExclusive) || !Number.isSafeInteger(toStep) || toStep <= fromStepExclusive) return { replayable: 0, missing: 0 };
      var replayable = 0;
      for (var sid = fromStepExclusive + 1; sid <= toStep; sid++) {
        if (slotOf(sid) < 0) break;
        replayable++;
      }
      return { replayable: replayable, missing: (toStep - fromStepExclusive) - replayable };
    },
    reset: function () { start = 0; n = 0; }
  };
}

/* 精确重放：从 fromStepExclusive 之后到 toStep 的每一步，按记录的真实输入 setBlade 再 stepPlan（与当时完全相同的
 * 计划）。缺步（历史溢出）不得伪造输入：只重放连续可用的后缀，缺失步数如实带出（missing＞0、truncated＝true）。
 * 只推进求解器，不触发任何特效／事件／质量转移／状态机。 */
function zuMpmReplaySteps(solver, history, fromStepExclusive, toStep) {
  var out = { replayed: 0, missing: 0, truncated: false };
  if (!solver || typeof solver.stepPlan !== "function" || !history || typeof history.get !== "function") return out;
  if (!Number.isSafeInteger(fromStepExclusive) || !Number.isSafeInteger(toStep) || toStep <= fromStepExclusive) return out;
  var inp = {};   /* 每次调用复用一个读出对象（调用频度＝接管／收尾，不是每帧热路径） */
  for (var sid = fromStepExclusive + 1; sid <= toStep; sid++) {
    if (!history.get(sid, inp)) { out.missing = (toStep - fromStepExclusive) - out.replayed; out.truncated = true; return out; }
    solver.setBlade(inp.bladeX, inp.bladeTop, inp.bladeVx, inp.bladeTan, inp.dir);
    solver.stepPlan(inp.dtSub, inp.substeps);
    out.replayed++;
  }
  return out;
}
