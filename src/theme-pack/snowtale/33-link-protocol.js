/* RaxBox 2.1 · W2（IF-v1.1 §A／§B／§C）：冬日联动协议的包内侧——纯校验表、策略门控表与桥端点↔模拟层的
 * 包内总线。本文件是纯逻辑分片：不碰 DOM、不碰 window、不耗随机数；装载阶段零副作用（构建器把全部分片
 * 拼进同一个工厂作用域，函数声明提升，10-snow-physics 在运行期经 zuSnowLinkBus() 取用，20-scene-host
 * 在桥消息入口做信封校验后写入）。未装载本分片的旧夹具（10-snow-physics 单测）按 typeof 守卫保持原行为。
 *
 * 渲染快照规范（IF §7，A03 发布）：意图层（伙伴决策／天气目标）只写运行时目标；物理层独占坐标与接触；
 * 渲染层只消费只读快照（10-snow-physics 的 renderSnapshot()）。本文件不持任何坐标。
 *
 * 键集口径（勘误 v1.0.2 同款）：信封 4 键（__raxTheme／dir／instance／type）＋载荷键，整帧精确相等；
 * 多余键整帧丢弃计 shape。 */
var ZU_LINK_PHASES = ["waiting", "freezing", "frozen", "thawing"];
var ZU_LINK_ABORT_REASONS = ["dragging", "scene_changed", "disabled", "no_buddy", "unsafe"];
var ZU_POLICY_MODES = ["auto", "quality", "eco", "focus", "static"];
var ZU_POLICY_REASONS = ["user", "hidden", "focus", "reducedMotion", "busy", "pressure", "battery"];
/* link 载荷按 kind 的精确键数（信封 4 键＋载荷）与逐字段校验；source 在 W2 唯一为 "frostrink"（IF §B）。 */
var ZU_LINK_FRAMES = {
  rinkPhase: { keys: 10, check: function (f) { return f.source === "frostrink" && ZU_LINK_PHASES.indexOf(f.phase) >= 0; } },
  transferOffer: { keys: 11, check: function (f) { return f.source === "frostrink" && typeof f.token === "string" && f.token.length > 0 && f.token.length <= 64 && typeof f.scene === "string" && f.scene.length > 0 && f.scene.length <= 32; } },
  transferHide: { keys: 10, check: function (f) { return f.source === "frostrink" && typeof f.token === "string" && f.token.length > 0 && f.token.length <= 64; } },
  transferDone: { keys: 10, check: function (f) { return f.source === "frostrink" && typeof f.token === "string" && f.token.length > 0 && f.token.length <= 64; } },
  transferAbort: { keys: 11, check: function (f) { return f.source === "frostrink" && typeof f.token === "string" && f.token.length > 0 && f.token.length <= 64 && ZU_LINK_ABORT_REASONS.indexOf(f.reason) >= 0; } }
};
/* 五档策略的包内门控表（IF §C：先减环境装饰，再减闲置负载，一次只改一级）。level 0＝全额，3＝最低；
 * static 模式在对应 level 之外再叠加「零自主动画」。表是纯函数：同一输入恒同输出，供单调性测试直接断言。 */
function zuLinkPolicyGates(level, staticMode) {
  var l = Math.max(0, Math.min(3, Math.floor(Number(level) || 0)));
  var still = staticMode === true;
  return {
    autoBurst: l < 1 && !still,      /* 暴雪自动爆发／AI 开场爆发（环境装饰） */
    autoMeteors: l < 1 && !still,    /* 流星自动到访（环境装饰） */
    autoVisitors: l < 1 && !still,   /* fox／rabbit 访客（环境装饰） */
    autoSleigh: l < 1 && !still,     /* 雪橇自动放飞（环境装饰） */
    aiBurst: l < 1 && !still,        /* 不因天气强制开启动画：策略受限时 AI 不再点火暴雪 */
    autoPlow: l < 2 && !still,       /* 自动铲车排班（闲置负载；在途一趟自然跑完） */
    aiWind: l < 2 && !still,         /* AI 风力目标（闲置负载；受限档不再额外加风） */
    buddyGames: l < 2 && !still,     /* 伙伴空闲玩法（掷球／堆雪人／雪球炮） */
    buddyMotion: !still,             /* 漫步位移——只有 static（只按失效重绘）才停 */
    emissionScale: l >= 3 || still ? 0 : l >= 2 ? 0.5 : 1   /* 补雪发射配额 */
  };
}
/* buddyTransfer 的接单资格（IF §B.2 步骤 3；04-WORLD 优先序：销毁/安全暂停、用户拖动、掉落与降落伞、
 * 铲车避险、攀爬落地都排在冰场交接之前——处于这些状态的伙伴一律不接单）。d 是物理层给出的纯描述符
 * （见 10-snow-physics 的 transferOffer），不持对象引用。 */
function zuLinkBuddyTransferable(d) {
  return !!d && d.species === "penguin" && d.leaving !== true && d.falling !== true && d.parachute !== true &&
    d.climbing !== true && d.toLadder !== true && d.wall !== true && d.dragging !== true &&
    d.cannon !== true && d.carrying !== true && d.cheering !== true && d.hidden !== true &&
    (d.action === "stroll" || d.action === "idle");
}
/* 包内总线（模块态：同一次包装载的全部实例共享，同 ZU_THEME_INSTANCE_DIAGS 的先例；不是 window 全局，
 * 不占 IF 冻结名单）。20-scene-host（桥端点）写 rinkPhase／policy、挂 linkReport 发送器；10-snow-physics
 * （模拟）在固定步轮询 simState()、经 command() 收交接指令、经 report() 回 linkReport。
 * 单槽语义：live 实例是唯一合法收发方（trial/ui 不收不发），后挂者覆盖先挂者；dispose 只清自己的挂载。
 * W4（IF-v2 §G）：设置页的三个新选择键经同一条总线进模拟（20-scene-host 在 mount／settings 校验后
 * setWeather，模拟 linkTick 轮询取用）——15-snow-pack 的白名单不改，新键不进 sim.configure。
 * 缺省 legacy＝旧行为：总线缺省、桥未转发（旧夹具直载模拟）时保持手动密度／风／AI 阵风。 */
var ZU_AUTONOMY_MODES = ["legacy", "quiet", "natural", "active"];
var ZU_SNOW_DETAIL_LEVELS = ["legacy", "rich", "simple"];
var ZU_SNOW_LINK = (function () {
  var state = { phase: "waiting", phaseSource: "none", attrFrozen: false, policy: null, userLevel: 0,
    wx: null,   /* 未收到宿主转发的设置前＝null（模拟保持 legacy 手动；直载夹具 setWeatherScene 不被覆盖） */
    sim: null, attached: null, outSeq: 0, simInfo: { policyLevel: 0, transfer: "idle" } };
  function enumOr(value, ids, fallback) {
    var table = typeof ids === "object" && ids ? ids : null;
    return table && table.indexOf(value) >= 0 ? value : fallback;
  }
  function effectivePhase() {
    return state.phaseSource === "link" ? state.phase : (state.attrFrozen ? "frozen" : "waiting");
  }
  return {
    /* Core→包 语义状态（20-scene-host 校验后写入）。 */
    setRinkPhase: function (phase) { state.phase = ZU_LINK_PHASES.indexOf(phase) >= 0 ? phase : "waiting"; state.phaseSource = "link"; },
    setAttrFrozen: function (on) { state.attrFrozen = on === true; },   /* 旧 data-zu-frostrink-frozen 属性回退（无 link 帧时生效） */
    setPolicy: function (p) { state.policy = p && typeof p === "object" ? { mode: p.mode, level: p.level, reason: p.reason } : null; },
    setUserLevel: function (level) { state.userLevel = Math.max(0, Math.min(3, Math.floor(Number(level) || 0))); },   /* 用户上限（runtime.quality 折算） */
    /* W4（IF-v2 §G）：三个新设置键（mount／settings 载荷已过 validateSettings，这里再钳枚举）。
     * 枚举表在 34-weather-scene（天气域所有物）；34 未装载的旧夹具回退到内联表，恒收 legacy 形以外的合法值。 */
    setWeather: function (w) {
      if (!w || typeof w !== "object") return;
      var scenes = typeof ZU_WEATHER_SCENE_IDS === "object" && ZU_WEATHER_SCENE_IDS ? ZU_WEATHER_SCENE_IDS : null;
      state.wx = { scene: enumOr(w.scene, scenes, "legacy"),
        autonomy: enumOr(w.autonomy, ZU_AUTONOMY_MODES, "legacy"),
        detail: enumOr(w.detail, ZU_SNOW_DETAIL_LEVELS, "legacy") };
    },
    weather: function () { return state.wx; },
    /* 模拟层绑定：bind 于 zuSnowCreateSimulation，command 路由交接指令；后绑定覆盖先绑定（live 后挂）。 */
    bindSim: function (handlers) { state.sim = typeof handlers === "object" && handlers ? handlers : null; },
    command: function (frame) { if (!state.sim) return false; try { state.sim.command(frame); } catch (e) { } return true; },
    abortLocal: function () { this.command({ kind: "transferAbortLocal" }); },   /* dispose／fault／suspend：本地按 abort 处理，不发消息 */
    /* 包→Core linkReport：generation 取挂载时快照，seq 本侧单调递增；未挂发送器（trial/ui/未 mount）＝零操作。 */
    attach: function (instanceId, generation, send) { state.attached = typeof send === "function" ? { instanceId: instanceId, generation: generation, send: send } : null; state.outSeq = 0; },
    detach: function (instanceId) { if (state.attached && state.attached.instanceId === instanceId) state.attached = null; },
    report: function (kind, extra) {
      if (!state.attached) return false;
      var payload = { version: 1, generation: state.attached.generation, seq: ++state.outSeq, kind: kind };
      if (extra && typeof extra === "object") Object.keys(extra).forEach(function (key) { payload[key] = extra[key]; });
      try { state.attached.send("linkReport", payload); return true; } catch (e) { return false; }
    },
    /* 模拟层每固定步轮询一次；有 link 帧时 link 相位优先，否则退回旧属性读取（保留兼容）。
     * wx＝W4 天气三键（缺省 legacy，见 setWeather 注）。 */
    simState: function () {
      return { phase: effectivePhase(), policy: state.policy, userLevel: state.userLevel, wx: state.wx };
    },
    setSimInfo: function (info) { if (info && typeof info === "object") state.simInfo = info; },
    diag: function () {
      return { rinkPhase: effectivePhase(), policyLevel: state.simInfo.policyLevel,
        policyReason: state.policy ? state.policy.reason : null, transfer: state.simInfo.transfer || "idle",
        weatherScene: state.wx ? state.wx.scene : "legacy",
        buddyAutonomy: state.wx ? state.wx.autonomy : "legacy", snowDetail: state.wx ? state.wx.detail : "legacy" };
    }
  };
})();
function zuSnowLinkBus() { return ZU_SNOW_LINK; }
