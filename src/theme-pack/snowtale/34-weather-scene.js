/* RaxBox 2.1 · W4（IF-v2 §G／§I；04-WORLD「天气控制」）：天气情景控制器——纯逻辑分片。
 * 不碰 DOM／window／存储，不消耗物理主随机流：随机经 opts.rand（10-snow-physics 里独立的天气种子流）
 * 注入，同种子可复现。时钟只由 tick(dt) 推进——fixedStep 不跑（隐藏／暂停／试用取消）时钟自然冻结，
 * 不存在「天气 tick 写存储」的路径（本分片无任何 IO）。
 *
 * catalog 八项（04-WORLD「数值为首次调校目标」）：first 60／0.05、light 220／0.18、heavy 650／0.42、
 * storm 950／0.9、clear 0／0.04、aurora 150／−0.16、holiday 310／0.22；natural flakes/wind＝auto（轮换）。
 * 情景只改运行时目标（flakes／wind），手动值留在 10-snow-physics 的 automatic 里可随时恢复（legacy）。
 *
 * natural 调度：起于小雪；每段 60–180s；相邻转移表 first↔light↔heavy↔storm、heavy→light→clear→first、
 * light→aurora|holiday→light；暴风雪最多连续一段、随后至少两段冷却（stormBlock 计数）。
 * 手选立即接管：从当前混合值起 3–8s smoothstep 过渡（时长也抽天气流，种子内可复现）；
 * 粒子自然出场不清屏（下降靠停发＋存量落地，上升靠补发，都不过渡期清场）。
 *
 * weatherSummary（IF-v2 §I）：zuWeatherSummaryGate 只在变化时放行（场景／light 变化或风迟滞 ≥0.08）、
 * 硬上限 2Hz（0.5s 间隔）；wind 是 −1..1 的有限数（physics 归一后传入），light 按情景查表。 */
var ZU_WEATHER_SCENE_IDS = ["legacy", "first", "light", "heavy", "storm", "clear", "aurora", "holiday", "natural"];
var ZU_WEATHER_SUMMARY_SCENES = ["first", "light", "heavy", "storm", "clear", "aurora", "holiday"];
/* catalog 八项目标（flakes／wind）＋本地视觉标记：light 供 weatherSummary；aurora/holiday/melt/bursts
 * 供物理与渲染层读取（渲染接线点：renderSnapshot().weather）。aurora/holiday 只是视觉意图——
 * 不开声音、不改宿主深浅色、不开启用户显式关闭的动画（sleigh/gifts/trees 等开关照常裁决）。 */
var ZU_WEATHER_CATALOG = {
  first: { flakes: 60, wind: 0.05, light: "neutral" },
  light: { flakes: 220, wind: 0.18, light: "neutral" },
  heavy: { flakes: 650, wind: 0.42, light: "neutral" },
  storm: { flakes: 950, wind: 0.9, light: "cool", bursts: true },
  clear: { flakes: 0, wind: 0.04, light: "warm", melt: true },
  aurora: { flakes: 150, wind: -0.16, light: "aurora", aurora: true },
  holiday: { flakes: 310, wind: 0.22, light: "holiday", holiday: true }
};
/* natural 相邻态转移表（04-WORLD：常规相邻 first↔light↔heavy↔storm、heavy→light→clear→first；小雪可进极光或圣诞再回小雪）。 */
var ZU_WEATHER_NEXT = {
  first: ["light"],
  light: ["first", "heavy", "clear", "aurora", "holiday"],
  heavy: ["light", "storm"],
  storm: ["heavy"],
  clear: ["first"],
  aurora: ["light"],
  holiday: ["light"]
};
function zuWeatherSmoothstep(u) { var t = Math.max(0, Math.min(1, u)); return t * t * (3 - 2 * t); }
/* natural 下一段的合法选择：过滤暴风雪冷却（stormBlock>0 时 storm 不可选），随机流只在这一处消耗。 */
function zuWeatherNextScene(from, rand, stormBlock) {
  var table = ZU_WEATHER_NEXT[from] || ["light"];
  var candidates = [];
  for (var i = 0; i < table.length; i++) {
    if (table[i] === "storm" && stormBlock > 0) continue;
    candidates.push(table[i]);
  }
  if (!candidates.length) candidates = ["heavy"];
  var v = rand();
  return candidates[v === null || v === undefined ? 0 : Math.floor(v * candidates.length) % candidates.length];
}
/* weatherSummary 迟滞门：只有「相对上次已发送值」变化才放行，且任意两次发送间隔 ≥0.5s（≤2Hz）。
 * last 只在真正发送时更新——风漂移向阈值的进度不被中间采样打断。 */
function zuWeatherSummaryGate() {
  var last = null, lastAt = -1e9;
  return {
    feed: function (sample, t) {
      if (!sample || typeof t !== "number" || !Number.isFinite(t) || ZU_WEATHER_SUMMARY_SCENES.indexOf(sample.scene) < 0 ||
          !Number.isFinite(sample.wind) || sample.wind < -1 || sample.wind > 1) { last = null; return null; }
      var wind = Math.round(sample.wind * 100) / 100;
      if (last && last.scene === sample.scene && last.light === sample.light && Math.abs(wind - last.wind) < 0.08) return null;
      if (t - lastAt < 0.5) return null;   /* 变化在 2Hz 窗口内：下拍再发（scene 变化不会被吞掉，下一拍仍算变化） */
      last = { scene: sample.scene, wind: wind, light: sample.light };
      lastAt = t;
      return { scene: last.scene, wind: last.wind, light: last.light };
    },
    reset: function () { last = null; lastAt = -1e9; },
    peek: function () { return last ? { scene: last.scene, wind: last.wind, light: last.light } : null; }
  };
}
/* 天气情景控制器。opts: { rand }（独立天气随机流；缺省用可复现的确定性退化——恒取第一候选）。 */
function zuWeatherSceneController(opts) {
  var rand = opts && typeof opts.rand === "function" ? opts.rand : function () { return 0; };
  var SEG_MIN = 60, SEG_SPAN = 120;        /* natural 每段 60–180s */
  var MAN_MIN = 3, MAN_SPAN = 5;           /* 手选过渡 3–8s（04-WORLD） */
  var mode = "legacy", scene = "legacy";
  var clock = 0;                            /* 天气活动时钟：只被 tick 推进（隐藏／暂停＝冻结） */
  var segStart = 0, segDur = SEG_MIN;       /* 当前段起点与时长（natural） */
  var stormBlock = 0;                       /* 暴风雪后还需冷却的段数 */
  var fromFlakes = 0, fromWind = 0;         /* 过渡起点＝切换那一刻的混合值（C0 连续） */
  var blendAt = 0, blendDur = 1, settled = true;
  function beginBlend(toScene, dur) {
    var cur = mixed();
    fromFlakes = cur.flakes; fromWind = cur.wind;
    scene = toScene;
    blendAt = clock; blendDur = Math.max(0.05, dur);
    settled = false;
  }
  function targetOf(id) { return ZU_WEATHER_CATALOG[id] || { flakes: 0, wind: 0, light: "neutral" }; }
  function mixed() {
    var to = targetOf(scene), u = settled ? 1 : zuWeatherSmoothstep((clock - blendAt) / blendDur);
    if (scene === "legacy") return { flakes: 0, wind: 0, u: 1, settled: true };
    return { flakes: fromFlakes + (to.flakes - fromFlakes) * u, wind: fromWind + (to.wind - fromWind) * u, u: u, settled: u >= 1 };
  }
  function startSegment(id) {
    beginBlend(id, MAN_MIN + (rand() || 0) * MAN_SPAN);
    segStart = clock;
    segDur = SEG_MIN + (rand() || 0) * SEG_SPAN;
  }
  return {
    /* 设置键 → 控制器：weatherScene 直接映射；"legacy"＝完全回到手动（目标全零、active=false）。 */
    setScene: function (next) {
      if (ZU_WEATHER_SCENE_IDS.indexOf(next) < 0) return false;
      if (next === mode) return true;
      mode = next;
      if (next === "legacy") { beginBlend("legacy", 0.05); settled = true; return true; }
      if (next === "natural") { stormBlock = 0; startSegment("light"); return true; }   /* 自然模式起于小雪 */
      startSegment(next);   /* 手选立即接管：从当前混合值 3–8s smoothstep */
      return true;
    },
    /* 每固定步一次：dt＝步长秒。natural 段到期换段；混合值按 smoothstep 前进。 */
    tick: function (dt) {
      if (mode === "legacy" || !(dt > 0)) return;
      clock += dt;
      if (mode === "natural" && clock - segStart >= segDur) {
        if (scene === "storm") stormBlock = 2;   /* 暴风雪最多连续一段，随后至少两段冷却 */
        else if (stormBlock > 0) stormBlock--;
        startSegment(zuWeatherNextScene(scene, rand, stormBlock));
      }
      if (!settled && clock - blendAt >= blendDur) settled = true;
    },
    /* 当前运行时目标（physics 每步读取）：flakes／wind 是混合值；flags 是当前目标情景的本地视觉/融雪标记；
     * fx＝过渡进度（渲染层按它淡入极光／圣诞灯串，白天浅色可读性由渲染层保证）。 */
    targets: function () {
      var m = mixed(), to = targetOf(scene);
      return {
        active: mode !== "legacy" && scene !== "legacy",
        mode: mode, scene: scene, settled: m.settled, fx: m.u,
        flakes: mode === "legacy" ? 0 : Math.max(0, m.flakes),
        wind: mode === "legacy" ? 0 : m.wind,
        aurora: to.aurora === true, holiday: to.holiday === true,
        melt: to.melt === true && m.settled,          /* 雪后初晴：存量落完（过渡结束）才缓慢融化 */
        bursts: to.bursts === true                     /* 暴风雪情景允许既有 blizzard 自动节拍；clear 明确禁止 */
      };
    },
    /* weatherSummary 采样（physics 归一 wind 后喂迟滞门）：scene 是当前目标情景（natural 上报段内情景）。 */
    summarySample: function () {
      if (mode === "legacy" || scene === "legacy") return null;
      return { scene: scene, wind: Math.max(-1, Math.min(1, mixed().wind)), light: targetOf(scene).light };
    },
    state: function () {
      return { mode: mode, scene: scene, clock: clock, segClock: clock - segStart, segDur: segDur,
        stormBlock: stormBlock, settled: settled, blendDur: blendDur, fromFlakes: fromFlakes, fromWind: fromWind };
    }
  };
}
