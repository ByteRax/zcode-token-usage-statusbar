/* src/overlay/05-perf-patch-registry.js —— 宿主补丁注册表：身份校验、单层保证、写回复核与只还原自有引用的还原纪律。
 * 冻结接口 resource-center-interfaces.md（git 历史） §B.6；安装/还原/共存骨架按分域规格
 * perf-patches.md（git 历史）
 * （上游参考 ck-ys/zcode-lagfix @ 520b224＝v0.4.5 与 v0.4.6＝16d1254b，MIT，© 2026 ck-ys；仅移植纪律与算法，不复制实现）。
 * 核心不变量：
 *   ① 身份校验不过 → unverified，绝不写目标；写回后读回复核，失败即回滚（绝不半包装）。
 *   ② 每目标每方法至多一层：本注册表已登记的 wrapped 复用；外来/未知包装 → conflict fail-closed。
 *   ③ 还原只认 target[method] === 自己的包装；宿主已换引用 → hostReplaced，保留宿主新实现。
 *   ④ 旧闭包按**本层**代际直通：本层被还原/换代后旧包装入口一律放行到原方法，不再叠加行为；
 *      别的补丁被还原不连坐（按层代际见 zuPatchLayerGenOf）。
 *   ⑤ 期望（配置 requestedEnabled）与实际（appliedState）分离；外部 lagfix 冲突 fail-closed。
 * 进程级单例锚 window.__zuPatchRegistry：热重载重注入时探测旧代并 restoreAll 后接管，避免新旧两层并存。 */

/* 宿主（ZCode）版本 → 已通过真机验收的补丁 id 列表。键只有宿主版本一种（由主进程随插件状态
 * 下发，见 zuPatchHostVersion）：不在表内的宿主版本上补丁默认 unverified 不安装；宿主升级后
 * 新版本不在表内即自动回到 unverified。把验收通过的 id 填进对应版本（或验收期经
 * zuPatchHostsVerify 登记，两条路等效）。bigSession 永不进均衡，但可登记为「已验证」供
 * 自定义模式放行；四项实验与 T1 只走逐项显式开启 + 本表放行。各版本登记了什么、依据哪次
 * 验收，见 perf-patches.md（git 历史） §D。mask 已于 2027-01-01 退役（4.0.0～4.2.4 各版本的真实会话
 * 消息层都没有 mask-image，补丁是空操作；下文各版本注释里的「mask 不登记」是退役前的记录）。 */
var ZU_PATCH_VERIFIED_HOSTS = {
  /* 2026-11-30 真机验收通过（ZCode 4.0.0 / Electron 44.7.0，macOS，Apple Silicon）。七项常规优化在主窗口
   * 真实会话上逐项验过：装得上、行为与规格一致、关得净、热重载单层接管；开与关的帧指标持平。
   * mask 不登记：这个版本的时间线没有 mask-image，补丁是空操作。 */
  "4.0.0": ["throttle", "adaptive", "switchGuard", "hidden", "paneSwitch", "paneHold", "refocus"],
  /* 2026-12-03 真机验收通过（ZCode 4.1.2 / Electron 44.7.0 / Chromium 152.0.7977.130，macOS，Apple
   * Silicon，隔离第二实例主窗口）。同七项：逐项装上（依赖项与 throttle 同开）全 applied、卸下后无
   * 残留 applied、配置逐字节恢复、热重载新代单层接管仍生效；空闲 A/B 交替 3×20s 帧 P95 持平
   * （关 21.9–22.3ms / 开 21.9–22.8ms，长任务均 0）。mask 不登记：真实会话消息层 computed
   * mask-image 为 none（v0.4.6 自检同判，补丁自动停用）。细粒度时序地板未逐项重测，与 4.0.0
   * 同代码路径、单元测试钉住。 */
  "4.1.2": ["throttle", "adaptive", "switchGuard", "hidden", "paneSwitch", "paneHold", "refocus"],
  /* 2026-12-08 真机验收通过（ZCode 4.2.0 / Windows 10.0.26300 x64，用户主窗口活体验收，维护者当场授权）。
   * 同七项：P-patches 旁路逐项装/卸链 PASS（装得上：单项开 9 applied、依赖项正确 deferred(needs-throttle)、
   * 卸得净：基线与收尾全 off、无残留 applied、配置逐字节恢复、零控制台错误，accept-live-r2）；空闲 A/B
   * 交替 3×20s 帧 P95 开侧逐轮不劣于关侧（off 49.9/49.9/33.4 vs on 49.9/33.4/33.4）、P50 恒 16.7ms、
   * 长任务数同量级（ab-420.json，每轮「开」侧七项全 applied）。mask 不登记：真实会话消息层 computed
   * mask-image 为 none（4.1.2 同判，v0.4.6 自检同口径，补丁自动停用）。验收脚本两处断言圈定到本场景
   * 14 键（timer=T1 由观测开关驱动，不经补丁开关）为本次活窗实证补的 QA 修复。 */
  "4.2.0": ["throttle", "adaptive", "switchGuard", "hidden", "paneSwitch", "paneHold", "refocus"],
  /* 2026-12-14 真机验收通过（ZCode 4.2.1 / Electron 44.7.0 / Windows 10.0.26300 x64，用户主窗口活体验收，维护者当场授权）。
   * 同七项：P-observe PASS（12s 帧 n=1642、P50 16.7ms、P95 40.4ms、长任务 1）；P-patches 旁路逐项装/卸链 PASS
   * （装得上：单项开 9 applied、依赖项正确 deferred(needs-throttle)、卸得净：基线与收尾全 off、无残留 applied、
   * 配置逐字节恢复、零控制台错误，accept-live-r1）；A/B 交替 3×20s（无会话流式输出）帧 P95 开侧逐轮不劣于关侧
   * （off 33.5/16.8/16.8 vs on 33.4/16.8/16.8）、P50 恒 16.7ms、长任务数同量级（ab-421.json，每轮「开」侧七项全
   * applied）。mask 不登记：
   * 真实会话消息层 computed mask-image 为 none（4.1.2/4.2.0 同判，v0.4.6 自检同口径，补丁自动停用）。
   * 2026-12-24 第二轮（ZCode 4.2.1 / Windows 10.0.26300 x64，用户主窗口活体验收，维护者授权；
   * 在 overlay v882 构建上验，补丁分片与本次合入的字节相同）：加登 bigSession、pace、quiet、
   * backfill、stormGuard 与 T1（timer）。装/卸链：旁路放行后 13 项（含当时尚未退役的 mask）加 T1 全 applied、连同步三次引用不变（单层）、
   * 验收门卸下时六项（含 mask）加 T1 层卸净而七项常规仍 applied、无冲突、零控制台错误、配置逐字节恢复。
   * bigSession：totalCount 不低于 800 且部分已载时经已装层拦成 not-enough-queries——真实 1511 行会话上实测，返回该会话
   * 真实的 logEpoch 与 directoryRevision、已载行数不变、宿主自己的补拉照常补全；分享弹层在场、分享点击后 15s 意图位、
   * 小会话、已全载放行，window 不可读按 0 行拦；验收门卸层与关开关两条补偿路径都按 2s 防抖加 600ms 乘 n 退避补拉被拦的
   * store（2008 / 2621 / 3836 / 5641 / 8050 / 11051 / 14666ms，至多 6 次后放弃）。
   * backfill：切换后 30s 内无参补页以 120 行调原方法——真实会话上宿主自己的补拉逐页 120 行（11 页加末页 71 行，
   * 经层打到宿主 12 次）；显式参数直通、超过 3000 行不改页；与 pace 共用一层，pace 跳过不消耗页。
   * pace：滚动触发、超过 3000 行、600ms 间隔才跳过，跳过的调用返回已结算 promise 且不碰原方法——经真实已装层配受控
   * this 验过；真实超过 3000 行的会话未复核（本机侧栏可见的最大会话 2032 行，宿主打开即全量）。
   * quiet：面板常开期下限 400ms、单开 paneHold 300ms、面板关闭当拍回落 120ms（面板开合用侧栏 aria-hidden 置位模拟）。
   * stormGuard：6 个 130ms 真实长帧进入风暴期，合并窗口 312.7ms，每阵通知尾部必达，退出后回落 131.9ms。
   * T1：参数、this、返回 id、clear、字符串直通、异常传播不变；60ms 定时器误差开着 5.6 与 8.2ms（原生对照 28.1ms）；
   * 关观测开关回原生引用。
   * 不变慢：13 项加 T1 全开 vs 七项，交替 3 轮每轮 20s，帧 P50 16.7ms、P95 16.8ms 持平，长任务 0，不低于 100ms 的
   * LoAF 0 帧；空闲负载，没有测出收益，按持平记录。
   * 同轮修掉两处登记后才会暴露的缺陷：包装层改按层代际（关 bigSession 或 pace 加 backfill 曾让合并通知层对既有与新
   * 订阅全部直通而状态仍是 applied）；会话切换后 store 晚到的有界重试（此前切换触发的那一拍找不到就永远停在
   * store-not-found）。mask 仍不登记（同上，空操作）。 */
  "4.2.1": ["throttle", "adaptive", "switchGuard", "hidden", "paneSwitch", "paneHold", "refocus", "bigSession", "pace", "quiet", "backfill", "stormGuard", "timer"],
  /* 2026-12-29 真机验收通过（ZCode 4.2.3.14219 / Electron 44.7.0 / macOS arm64，隔离第二实例主窗口活体验收；
   * 证据 ~/.zcode/goal-runs/adapt423-perf-accept-20261229T1430Z/：out1/out2 为 resmon_live_accept 落盘、
   * iso/session-console-evidence.md 为同开链与 A/B 分组的会话控制台留痕）。
   * 同七项：P-observe PASS（12s 帧 n=1122、P50 16.7ms、P95 17.6ms、长任务 0）；P-patches 旁路逐项装/卸链
   * PASS（有会话 store：throttle/bigSession/pace/backfill/paneSwitch/paneHold/refocus 单项 applied、
   * mask=unverified(selector-missing)；七项同开 6/7 applied——adaptive 因隔离实例帧观测无喂给
   * deferred(frame-obs-unavailable)，闸门按设计 fail-closed；卸得净：基线与收尾全 off、无残留 applied、
   * 零控制台错误、配置恢复）；A/B 交替 3×20s（空会话空闲态）帧 P95 开侧逐轮不劣于关侧
   * （on 17.60/17.60/17.50 vs off 17.60/17.60/17.60）、P50 恒 16.7ms、长任务数同量级。
   * mask 不登记：4.1.2/4.2.0/4.2.1 同判（v0.4.6 自检同口径，补丁自动停用）。 */
  "4.2.3": ["throttle", "adaptive", "switchGuard", "hidden", "paneSwitch", "paneHold", "refocus"],
  /* 2026-12-31 真机验收通过（ZCode 4.2.4.14551 / Electron 44.7.0 / Chrome 152.0.7977.130，macOS arm64，用户主窗口活体验收，
   * 维护者当场授权；证据 ~/.zcode/goal-runs/adapt424-perf-accept-20261231T0547Z/：out1 为 resmon_live_accept 落盘、
   * ab-424.json 为 A/B 交替分组）。同七项：P-observe PASS（12s 帧 n=1630、P50 16.7ms、P95 22.5ms、长任务 0）；P-patches 旁路
   * 逐项装/卸链 PASS（有会话 store：throttle/bigSession/paneSwitch/paneHold/refocus/pace/backfill 单项 applied，
   * adaptive/switchGuard/hidden/quiet/stormGuard 依赖项正确 deferred(needs-throttle)；卸得净：基线与收尾全 off、无残留 applied、
   * 零控制台错误、配置逐字节恢复）；A/B 交替 3×20s（会话空闲态）帧 P95 开侧与关侧持平（on 17.6/17.2/17.3 vs
   * off 17.5/17.4/17.4）、P50 恒 16.7ms、长任务数同量级（每轮「开」侧七项全 applied）。
   * mask 不登记：4.2.4 同判（探针 mask-image-none，补丁自动停用）。
   * 2027-01-01 第二轮（ZCode 4.2.4.14551 / Electron 44.7.0 / Chrome 152.0.7977.130，Windows 10.0.26300 x64，用户主窗口活体验收，
   * 维护者当场授权；在 overlay v919 构建上验，补丁分片与本次合入的字节相同）：加登 bigSession、pace、quiet、backfill、stormGuard 与 T1（timer）。
   * 装/卸链：旁路放行后 12 项加 T1 全 applied、连同步三次引用不变（单层）、验收门卸下时五项加 T1 层卸净而七项常规仍 applied、
   * 无冲突、零控制台错误（唯一一条异常是 T1 用例自己抛的 zuAccBoom）、四键 localStorage 与内存配置逐字节恢复（独立快照前后一致）。
   * bigSession：totalCount 不低于 800 且部分已载时经已装层拦成 not-enough-queries（不碰原方法），分享弹层在场、分享点击后 15s 意图位、
   * 小会话、已全载放行，window 不可读按 0 行拦；验收门卸层（2001 / 2615 / 3850ms）与关开关（2017 / 2629 / 3842 / 5648 / 8095 / 11138 /
   * 14779ms，至多 6 次后放弃）两条补偿路径都按 2s 防抖加 600ms 乘 n 退避补拉被拦的 store。真实 1511 行会话上两次经已装层真实拦截，
   * 返回该会话真实的 logEpoch 与 directoryRevision、已载行数不变、宿主自己的补拉照常补全。
   * backfill：切换后 30s 内无参补页以 120 行调原方法——真实 1511 行会话上逐页 120 行（11 页加末页 71 行，经层打到宿主 12 次）；
   * 显式参数直通、超过 3000 行不改页；与 pace 共用一层，pace 跳过不消耗页。另一次运行里新 store 晚到约 6s（有界重试第 27 次挂上），
   * 挂层时宿主已自行补全历史、经层 0 次：层晚到只是不参与，不误伤。
   * pace：滚动触发、超过 3000 行、600ms 间隔才跳过，跳过的调用返回已结算 promise 且不碰原方法——经真实已装层配受控 this 验过；
   * 真实超过 3000 行的会话未复核（侧栏最大会话 2302 行）。
   * quiet：面板常开期下限 402ms、单开 paneHold 302.5ms、面板关闭当拍回落 122.8ms。
   * stormGuard：6 个 130ms 真实长帧进入风暴期，合并窗口 304.1ms（基础 121.9、退出后 126.8），每阵通知尾部必达。
   * T1：参数、this、返回 id、clear、字符串直通、异常传播不变，≥50ms 归因恰好记 1 条；开销实测调度多 2.6µs/次（长定时抓栈）、
   * 回调多 2～4µs/次。60ms 定时器精度的四相对照（原生 39.3 / 只开 T1 15.6 / 只开五项 18.6 / 全开 14.7ms）表明这项量测取决于那组
   * 定时器是否撞上周期性长帧，与 T1 无关。
   * 不变慢：12 项加 T1 全开 vs 七项，交替 9 轮每轮 20s（非空闲窗口：浮层每秒量测在大会话上触发约 50ms 的强制布局，每秒约 1 个
   * 长任务）——帧 P50 恒 16.7ms；P95 关侧 9/9 轮 33.4ms、开侧 7/9 轮 33.4ms（另 2 轮 49.9ms）；合并慢帧（>34ms）占比 4.05% 对
   * 4.37%、长任务 1.06/s 对 1.16/s，逐对差值都在噪声内，按持平记录（没有测出收益，也没有测出劣化）。 */
  "4.2.4": ["throttle", "adaptive", "switchGuard", "hidden", "paneSwitch", "paneHold", "refocus", "bigSession", "pace", "quiet", "backfill", "stormGuard", "timer"],
};

var ZU_PATCH_MARKER_KEY = "__zuPatch_";          // 目标上的标记前缀：__zuPatch_<patchId>
var ZU_PATCH_REGULAR_IDS = ["throttle", "adaptive", "switchGuard", "hidden", "bigSession", "paneSwitch", "paneHold", "refocus"];
var ZU_PATCH_EXPERIMENT_IDS = ["pace", "quiet", "backfill", "stormGuard"];

var ZU_PATCH_ORDER = [];            // 状态表输出顺序（首次登记顺序）
var ZU_PATCH_STATUS = {};           // patchId → {patchId, requestedEnabled, appliedState, reason, appliedAt}
var ZU_PATCH_REG = {};              // patchId → 安装记录 {patchId, owner, target, method, kind, orig, wrapped, hadOwn, gen, dependencies, appliedAt}
var ZU_PATCH_EXTERNAL = null;       // null | { since, signals: [] }——外部 lagfix 冲突态
var ZU_PATCH_GEN = 1;               // 进程级代际：任一还原/换代 +1（门面 gen() 的只读出口；层存活判定不用它）
var ZU_PATCH_LAYER_GEN = {};        // patchId → 本层代际：只有本层被安装/还原/换代才推进
var ZU_PATCH_FACADE = null;         // window.__zuPatchRegistry 锚（惰性创建）
var ZU_PATCH_BOOTED = false;

/* 按层代际：包装层是否仍是在位的那一代。此前三个包装工厂与 zuPatchInstall 的外层包装读全局 ZU_PATCH_GEN，
 * 而任一层被还原都推进它——关掉 bigSession（或同时关 pace+backfill）之后，throttle 对既有订阅与之后的新订阅
 * 全部直通、状态行却仍是 applied；反过来 throttle 换代也会让 loadOlder / loadAllOlder 守卫直通到真实方法
 * （2026-12-24 六项补丁活窗验收前的离线复现）。代际按 patchId 各记各的：没装过的层读到 0。 */
function zuPatchLayerGenOf(patchId) {
  var g = ZU_PATCH_LAYER_GEN[patchId];
  return typeof g === "number" ? g : 0;
}
function zuPatchLayerGenNext(patchId) {
  ZU_PATCH_LAYER_GEN[patchId] = zuPatchLayerGenOf(patchId) + 1;
  return ZU_PATCH_LAYER_GEN[patchId];
}

/* 本插件创建过的全部包装（store 方法包装与 T1 定时器包装）在创建时登记：restore 之后仍可
 * 识别（WeakSet 不随注册表/清理失效）。R2-A：30 秒检测拍的首见快照可能落在自有包装在位期
 * （快照被自有包装污染）——漂移判定据此区分「本插件在位 / 本插件正常退场 / 真外部替换」，
 * 不再把自家 restore 误判成外部包装造成冲突态锁死。ZU_PATCH_WRAP_SRC 记包装被创建时包住的
 * 引用，作为「已还原成原引用」的比对基准。 */
var ZU_PATCH_OWN_WRAPS = new WeakSet();
var ZU_PATCH_WRAP_SRC = new WeakMap();

function zuPatchOwnWrap(fn) {
  try { return !!fn && ZU_PATCH_OWN_WRAPS.has(fn); } catch (e) { return false; }
}
function zuPatchWrapSrcOf(fn) {
  try { return ZU_PATCH_WRAP_SRC.get(fn); } catch (e) { return undefined; }
}

function zuPatchNow() {
  try {
    if (typeof performance === "object" && performance && typeof performance.now === "function") return performance.now();
  } catch (e) { }
  return Date.now();
}

function zuPatchFault(where) {
  try {
    var f = FATAL.patchErr || (FATAL.patchErr = { n: 0 });
    f.n++;
    f.last = String(where || "").slice(0, 120);
  } catch (e) { }
}

/* ---- 宿主版本与验证门 ----------------------------------------------------
 * 宿主版本读 window.__zusagePluginState.hostVersion（主进程 inject-main 的 pushPluginState 随
 * 插件状态推送 app.getVersion()）。拿不到 → ""（未登记）：不再回退到插件运行版本——验收表的
 * 键只有宿主版本一种，旧主进程（不推送该字段）上按未登记处理，补丁一律 unverified。 */
function zuPatchHostVersion() {
  try {
    var st = window.__zusagePluginState;
    if (st && typeof st === "object" && typeof st.hostVersion === "string" && st.hostVersion) return st.hostVersion;
  } catch (e) { }
  return "";
}

/* 验证门：当前宿主版本不在已验收表内的补丁拒绝安装（unverified），除非开发验收专用旁路
 * window.__zuPatchDevBypass === true（仅供真机验证安装链，不出现在任何 UI）。 */
function zuPatchHostVerified(patchId) {
  try { if (window.__zuPatchDevBypass === true) return true; } catch (e) { }
  var list = ZU_PATCH_VERIFIED_HOSTS[zuPatchHostVersion()];
  return !!list && list.indexOf(patchId) >= 0;
}

/* 集成/测试接缝：真机验收通过后登记某宿主版本的已验证补丁（与文件内字面量等效，幂等）。
 * 只有 window.__zuPatchDevBypass === true 时放行——与安装验证门同一旁路，不把第二验证门
 * 公开成页面任意脚本可调的登记入口；无旁路时静默不生效（返回 false，不写表）。
 * 仅供集成者在验收收口时调用或测试注入，运行路径不会自动调用。 */
function zuPatchHostsVerify(version, patchIds) {
  try { if (window.__zuPatchDevBypass !== true) return false; } catch (eNoBypass) { return false; }
  if (typeof version !== "string" || !version || !Array.isArray(patchIds)) return false;
  var list = ZU_PATCH_VERIFIED_HOSTS[version] || (ZU_PATCH_VERIFIED_HOSTS[version] = []);
  for (var i = 0; i < patchIds.length; i++) {
    var id = patchIds[i];
    if (typeof id === "string" && list.indexOf(id) < 0) list.push(id);
  }
  return true;
}

/* 均衡预设集合（冻结补充接口）：返回 { patchId: bool }，只含 9 个常规 id，表示「当前宿主
 * 已通过真机验收的常规项」。每次调用现读宿主版本（只读 window.__zusagePluginState，不做
 * 宿主访问、无副作用）——不经过任何缓存，主进程推送到达前后、页面刚注入时读到的都是当下
 * 真值（此前依赖验证门刷新的版本缓存，没有补丁走过验证门时缓存为空，均衡集合恒为空集）。
 * 未验收宿主 → 全 false；bigSession 永不为 true（改变目录语义，须显式选择）。配置注册表
 * （zuRcSetCfg）在 protectionMode 切 balanced 时用它决定 patches.* 的取值，本模块不回写配置。 */
function zuPatchBalancedSet() {
  var out = {};
  for (var i = 0; i < ZU_PATCH_REGULAR_IDS.length; i++) out[ZU_PATCH_REGULAR_IDS[i]] = false;
  var list = ZU_PATCH_VERIFIED_HOSTS[zuPatchHostVersion()];
  if (list && typeof list.length === "number") {
    for (var j = 0; j < list.length; j++) {
      var id = list[j];
      if (id === "bigSession") continue;
      if (Object.prototype.hasOwnProperty.call(out, id)) out[id] = true;
    }
  }
  return out;
}

/* 均衡预设在当前宿主是否可选：至少一项常规项（bigSession 除外）在当前宿主版本登记为已验收。
 * 设置页据此决定「均衡」卡片可用还是禁用并说明原因；ZCode 升级到未登记版本时自动回到禁用。 */
function zuPatchBalancedAvailable() {
  var set = zuPatchBalancedSet();
  for (var id in set) if (Object.prototype.hasOwnProperty.call(set, id) && set[id] === true) return true;
  return false;
}

/* ---- 状态表：期望（requestedEnabled，配置侧写入）与实际（appliedState，本注册表写入）分离 ---- */
function zuPatchStatusEntry(patchId, requestedEnabled) {
  var e = ZU_PATCH_STATUS[patchId];
  if (!e) {
    e = ZU_PATCH_STATUS[patchId] = { patchId: patchId, requestedEnabled: false, appliedState: "off", reason: "", appliedAt: 0 };
    ZU_PATCH_ORDER.push(patchId);
  }
  if (requestedEnabled === true || requestedEnabled === false) e.requestedEnabled = requestedEnabled;
  return e;
}

function zuPatchStatusState(patchId, appliedState, reason) {
  var e = zuPatchStatusEntry(patchId);
  e.appliedState = appliedState;
  e.reason = reason || "";
  if (appliedState === "applied") e.appliedAt = Date.now();
  return e;
}

/* ---- 未验收原因分类码（hint）：设置页与诊断用它把「同一句未验收」拆开说清 ----
 * 稳定枚举（不是本地化文案，文案在消费方）：self-disabled
 * （连续异常运行态自禁用）/ host-version-missing（旧主进程没推送 hostVersion）/
 * host-unregistered（当前 ZCode 版本整张表没登记）/ experimental（实验项，逐项显式开启）/
 * patch-unverified（版本已登记但这一项没登记）；门开着（已验收，含 dev bypass 验收会话）为空串。
 * 只回答「为什么不是已验收」，不替代 reason（安装路径的细粒度原因）。判定只读既有状态，
 * 不做任何 DOM/宿主访问、不改变验证门语义。 */
function zuPatchStatusHint(patchId) {
  try {
    var e = ZU_PATCH_STATUS[patchId];
    if (e && e.appliedState === "selfDisabled") return "self-disabled";
    if (zuPatchHostVerified(patchId)) return "";
    var v = zuPatchHostVersion();
    if (!v) return "host-version-missing";
    var list = ZU_PATCH_VERIFIED_HOSTS[v];
    if (!list) return "host-unregistered";
    if (ZU_PATCH_EXPERIMENT_IDS.indexOf(patchId) >= 0 || patchId === "timer") return "experimental";
    return "patch-unverified";
  } catch (eHint) { }
  return "";
}

function zuPatchStatusSnapshot(patchId) {
  var e = zuPatchStatusEntry(patchId);
  return { patchId: e.patchId, requestedEnabled: e.requestedEnabled, appliedState: e.appliedState, reason: e.reason, appliedAt: e.appliedAt, hint: zuPatchStatusHint(patchId) };
}

function zuPatchAppliedState(patchId) {
  var e = ZU_PATCH_STATUS[patchId];
  return e ? e.appliedState : "off";
}

/* ---- 外部包装指纹硬门（perf-patches.md（git 历史） §A 第 2 步 / §E fail-closed）----
 * 上游 lagfix 的包装带固定自有属性标记：store subscribe→__lagfixThrottle、loadAllOlder→
 * __lagfixLoadAll、loadOlder→__lagfixLoadOlder（子标记 __lagfixLoadAllGuard / __lagfixPace /
 * __lagfixSwitchPage），统一 /__lagfix/ 前缀；window 定时器被非原生且非本插件 T1 的函数替换同理。
 * 本组辅助自足于注册表分片（不依赖补丁分片装载），在每次包装目标方法之前自检。 */
function zuPatchLagfixMarkerHits(o) {
  var hits = [];
  try {
    if (!o || (typeof o !== "object" && typeof o !== "function")) return hits;
    var names = Object.getOwnPropertyNames(o);
    for (var i = 0; i < names.length; i++) {
      if (typeof names[i] === "string" && names[i].indexOf("__lagfix") === 0) hits.push(names[i]);
    }
  } catch (e) { return null; }   // 探测异常按 fail-closed 报告
  return hits;
}

function zuPatchTimerLooksNative(fn) {
  try {
    if (typeof fn !== "function") return false;
    return /^\s*function\s+\w*\(\)\s*\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(fn));
  } catch (e) { return false; }
}

/* 安装前自检：命中返回冲突原因串（external-wrap:<属性名> / external-wrap-timer:<方法名>），
 * 未命中返回 ""。对象标记、当前函数值标记、window 定时器原生性三路全查。 */
function zuPatchInstallWrapGate(target, method) {
  try {
    var tHits = zuPatchLagfixMarkerHits(target);
    if (tHits === null) return "external-wrap:probe-error";
    if (tHits.length) return "external-wrap:" + tHits[0];
    var cur = null;
    try { cur = target[method]; } catch (eCur) { return "external-wrap:probe-error"; }
    var cHits = zuPatchLagfixMarkerHits(cur);
    if (cHits === null) return "external-wrap:probe-error";
    if (cHits.length) return "external-wrap:" + cHits[0];
    try {
      if (target === window && (method === "setTimeout" || method === "setInterval") && typeof cur === "function" && !zuPatchTimerLooksNative(cur)) {
        var own = false;
        var probe = (typeof ZU_PATCH_TIMER_PROBE === "object") ? ZU_PATCH_TIMER_PROBE : null;
        if (probe && (cur === probe.wrappedTimeout || cur === probe.wrappedInterval)) own = true;
        if (!own && zuPatchOwnWrap(cur)) own = true;   // 本插件历史包装（含已还原的旧 probe）不算外部
        if (!own) return "external-wrap-timer:" + method;
      }
    } catch (eT) { return "external-wrap-timer:probe-error"; }
  } catch (e) {
    return "external-wrap:probe-error";
  }
  return "";
}

/* ---- 安装 ----------------------------------------------------------------
 * spec = { patchId, owner, target, method, wrapperFactory, identityCheck, dependencies, kind }
 * 顺序（phase0/06 §3）：冲突态拒装 → 复用/单层判定 → identityCheck → 宿主验证门 → 写回 →
 * 读回复核 → marker 写入并复核；任何一步不过一律回滚，绝不半包装。 */
function zuPatchInstall(spec) {
  zuPatchBoot();
  var id = spec && spec.patchId;
  if (typeof id !== "string" || !id) return { patchId: "", appliedState: "unverified", reason: "bad-spec", requestedEnabled: false, appliedAt: 0 };
  var entry = zuPatchStatusEntry(id);
  if (ZU_PATCH_EXTERNAL) {
    zuPatchStatusState(id, "deferred", "external-conflict");
    return zuPatchStatusSnapshot(id);
  }
  var target = spec.target;
  var method = spec.method;
  if (!target || typeof method !== "string" || !method || typeof spec.wrapperFactory !== "function") {
    zuPatchStatusState(id, "unverified", "bad-spec");
    return zuPatchStatusSnapshot(id);
  }
  var prev = ZU_PATCH_REG[id] || null;
  var markerKey = ZU_PATCH_MARKER_KEY + id;
  var marker = null;
  try {
    var mkRaw = target[markerKey] || null;
    // marker 按 (target, method) 绑定：本补丁换方法/换目标后旧 marker 不参与本次判定
    if (mkRaw && mkRaw.method === method && mkRaw.target === target) marker = mkRaw;
  } catch (e) { marker = null; }

  /* ① 复用：目标方法仍指向本注册表的 wrapped 且 marker 一致（同 LO 复用三条件）。
     v505：已在位的层每次同步同样过宿主验收门——此前复用分支先于第 ⑤ 步返回，经开发旁路装上的
     补丁在旁路撤除后仍是 applied、包装不卸（2026-11-30 真机验收实证：验收脚本异常收尾后
     throttle 留在位）。门不过即还原自己的包装并标 unverified，与首装拒绝同一口径。 */
  if (prev && prev.wrapped && prev.target === target && prev.method === method && target[method] === prev.wrapped
    && marker && marker.wrapped === prev.wrapped) {
    if (!zuPatchHostVerified(id)) {
      zuPatchRestore(id);
      zuPatchStatusState(id, "unverified", "host-unverified");
      return zuPatchStatusSnapshot(id);
    }
    prev.owner = spec.owner || prev.owner;
    if (spec.dependencies) prev.dependencies = spec.dependencies;
    zuPatchStatusState(id, "applied", "");
    return zuPatchStatusSnapshot(id);
  }

  /* ② 单层保证：同目标同方法已被本注册表其它补丁占用 → conflict；本补丁旧层还挂在别的方法/目标
   * 上时先静默还原（宿主换实例/换方法的常规换代路径）。 */
  var layerOwner = null, k;
  for (k in ZU_PATCH_REG) {
    var r = ZU_PATCH_REG[k];
    if (r && r.wrapped && r.target === target && r.method === method && k !== id) { layerOwner = k; break; }
  }
  if (layerOwner) {
    zuPatchStatusState(id, "conflict", "layer-owned:" + layerOwner);
    return zuPatchStatusSnapshot(id);
  }

  /* ③ 外来/未知包装 fail-closed：本补丁曾在该目标上装过（marker/旧记录在），但当前方法既不是
   * 我们的 wrapped 也不是记录的 orig —— 说明有第三方在旧层之上/之下插了包装，来源不可验证，
   * 绝不在未知层上再包一层。首次安装（无 marker 无旧记录）由 ③b 的包装指纹硬门兜住。 */
  if ((marker || (prev && prev.target === target && prev.method === method)) && typeof target[method] !== "undefined") {
    var knownOrig = (marker && marker.orig) || (prev && prev.target === target && prev.method === method ? prev.orig : null);
    var knownWrapped = (marker && marker.wrapped) || (prev && prev.target === target && prev.method === method ? prev.wrapped : null);
    if (target[method] !== knownOrig && target[method] !== knownWrapped) {
      zuPatchStatusState(id, "conflict", "external-wrapper");
      return zuPatchStatusSnapshot(id);
    }
  }

  /* ③b 包装指纹硬门（每次包装目标方法之前自检，首装/换代一视同仁，不依赖 30 秒检测先行）：
   * 目标对象与当前函数值带上游 lagfix 标记、或 window 定时器目标已被非原生且非本插件 T1 的
   * 函数替换 → conflict 不包装，并把信号喂给 zuPatchExternal 让设置页/诊断显示冲突态。 */
  var gateHit = zuPatchInstallWrapGate(target, method);
  if (gateHit) {
    zuPatchStatusState(id, "conflict", gateHit);
    try { zuPatchExternal({ "external-wrap": true }); } catch (eGate) { zuPatchFault(id + ":gate"); }
    zuPatchStatusState(id, "conflict", gateHit);   // 全局冲突态标 deferred 之外，本补丁行保持 conflict
    return zuPatchStatusSnapshot(id);
  }

  /* ④ 身份校验：不过 → unverified，不写任何东西。 */
  if (typeof spec.identityCheck === "function") {
    var ok = false;
    try { ok = spec.identityCheck(target) === true; } catch (e) { ok = false; }
    if (!ok) {
      zuPatchStatusState(id, "unverified", "identity");
      return zuPatchStatusSnapshot(id);
    }
  }

  /* ⑤ 宿主验证门：未登记宿主上的补丁即使配置开启也只到 unverified（测试可用 dev bypass 放行）。 */
  if (!zuPatchHostVerified(id)) {
    zuPatchStatusState(id, "unverified", "host-unverified");
    return zuPatchStatusSnapshot(id);
  }

  /* ⑥ 旧目标换代：本补丁上一层的 target/method 与本次不同 → 先还原旧层再装新目标。 */
  if (prev && prev.wrapped && (prev.target !== target || prev.method !== method)) {
    zuPatchRestore(id);
    prev = ZU_PATCH_REG[id] || null;
  }
  if (marker && marker.wrapped && target[method] === marker.wrapped) {
    // 与 ① 的差异：marker 在但记录丢了（跨代接管）——重建记录，不重复包装。
    prev = null;
  }

  var cur = target[method];
  if (typeof cur !== "function") {
    zuPatchStatusState(id, "unverified", "missing-method");
    return zuPatchStatusSnapshot(id);
  }
  /* 按层代际：本次安装即新一代；本层被还原/换代后，旧引用入口直通到原方法（旧闭包永不叠加行为）。
     代际先于工厂调用推进并传给工厂（第二个实参），工厂内部按订阅/按调用持有的闭包据此自判是否仍在位。 */
  var instGen = zuPatchLayerGenNext(id);
  var wrappedInner = null;
  try { wrappedInner = spec.wrapperFactory(cur, instGen); } catch (e) { wrappedInner = null; zuPatchFault(id + ":factory"); }
  if (typeof wrappedInner !== "function") {
    zuPatchStatusState(id, "unverified", "factory");
    return zuPatchStatusSnapshot(id);
  }
  var wrapped = function (_cb) {
    // 声明一个形参：包装后 subscribe.length 保持 1，findRawStore 的身份契约不被自己破坏
    if (instGen !== zuPatchLayerGenOf(id)) return cur.apply(this, arguments);
    return wrappedInner.apply(this, arguments);
  };
  // R2-A：创建即登记自有包装 + 被包引用，restore 后漂移判定仍可识别自家包装与「正常退场」
  try { ZU_PATCH_OWN_WRAPS.add(wrapped); ZU_PATCH_WRAP_SRC.set(wrapped, cur); } catch (eOwn) { }
  var hadOwn = false;
  try { hadOwn = Object.prototype.hasOwnProperty.call(target, method); } catch (e) { hadOwn = true; }
  var wrote = false;
  try { target[method] = wrapped; wrote = target[method] === wrapped; } catch (e) { wrote = false; }
  if (!wrote) {
    // frozen/只读：赋值抛错或静默失败。可能已有一半换上，逐一回滚。
    try { if (target[method] === wrapped) { if (hadOwn) target[method] = cur; else delete target[method]; } } catch (e2) { }
    zuPatchStatusState(id, "unverified", "writeback");
    return zuPatchStatusSnapshot(id);
  }
  var mk = { orig: cur, wrapped: wrapped, hadOwn: hadOwn, gen: instGen, patchId: id, target: target, method: method };
  var mkOk = false;
  try { target[markerKey] = mk; mkOk = target[markerKey] === mk && target[markerKey].wrapped === wrapped; } catch (e) { mkOk = false; }
  if (!mkOk) {
    // marker 写不进去（不可扩展）：回滚方法，避免下次再包一层后既无法识别也无法还原。
    try { if (target[method] === wrapped) { if (hadOwn) target[method] = cur; else delete target[method]; } } catch (e2) { }
    zuPatchStatusState(id, "unverified", "marker");
    return zuPatchStatusSnapshot(id);
  }
  ZU_PATCH_REG[id] = {
    patchId: id, owner: spec.owner || null, target: target, method: method,
    kind: spec.kind || "storeMethod", orig: cur, wrapped: wrapped, hadOwn: hadOwn,
    gen: instGen, dependencies: spec.dependencies || [], appliedAt: Date.now(),
  };
  zuPatchStatusState(id, "applied", "");
  return zuPatchStatusSnapshot(id);
}

/* ---- 还原 ----------------------------------------------------------------
 * 仅 target[method] === 自己的包装时还原（hadOwn ? =orig : delete 恢复原型查找）；宿主已换
 * 引用 → hostReplaced，保留宿主新实现（同 LO restoreTarget 注释纪律），并清掉自己的 marker。 */
function zuPatchRestore(patchId) {
  zuPatchBoot();
  var rec = ZU_PATCH_REG[patchId];
  if (!rec || !rec.wrapped) return zuPatchStatusSnapshot(patchId);
  var target = rec.target, method = rec.method;
  var restored = false, hostReplaced = false;
  try {
    if (target[method] === rec.wrapped) {
      if (rec.hadOwn) target[method] = rec.orig;
      else delete target[method];
      restored = target[method] !== rec.wrapped;
      if (!restored) {
        // delete 在原型同名词上不可用等异常形态：至少写回 orig，绝不能留下自己的包装。
        try { target[method] = rec.orig; restored = target[method] !== rec.wrapped; } catch (e2) { }
      }
    } else {
      hostReplaced = true;
    }
    var mkKey = ZU_PATCH_MARKER_KEY + patchId;
    var mk = target[mkKey];
    if (mk && mk.wrapped === rec.wrapped) delete target[mkKey];
  } catch (e) {
    zuPatchFault(patchId + ":restore");
  }
  /* R3-B：还原路径不再无条件刷新首见快照——hostReplaced 时当前引用可能是未知外部包装，
   * 写进快照等于把它洗白进基线（冲突一拍即清、补丁叠装在未知层上）。「自有退场」由漂移
   * 判定的 ZU_PATCH_WRAP_SRC 比对分支识别（补丁分片），无需这里提前刷新。 */
  delete ZU_PATCH_REG[patchId];
  // 单点还原推进本层代际：在途旧包装（订阅 listener / loadOlder 闭包）入口立即直通；进程级计数照旧 +1
  ZU_PATCH_LAYER_GEN[patchId] = zuPatchLayerGenOf(patchId) + 1;
  ZU_PATCH_GEN++;
  if (!restored && hostReplaced) zuPatchStatusState(patchId, "hostReplaced", "host-swapped");
  else if (restored) zuPatchStatusState(patchId, "off", "");
  else zuPatchStatusState(patchId, "hostReplaced", "restore-failed");
  return zuPatchStatusSnapshot(patchId);
}

/* 全量还原：dispose / 热重载换代 / 关总开关三路径共用。还原后代际 +1，旧闭包入口即直通；
 * reason 给出时统一写进被还原项的状态行（供设置面板区分还原原因）。 */
function zuPatchRestoreAll(reason) {
  zuPatchBoot();
  var ids = [];
  for (var id in ZU_PATCH_REG) if (Object.prototype.hasOwnProperty.call(ZU_PATCH_REG, id)) ids.push(id);
  for (var i = 0; i < ids.length; i++) zuPatchRestore(ids[i]);
  ZU_PATCH_GEN++;
  if (reason !== undefined) {
    for (var j = 0; j < ids.length; j++) {
      var e = ZU_PATCH_STATUS[ids[j]];
      if (e && e.appliedState !== "hostReplaced") zuPatchStatusState(ids[j], "off", String(reason));
    }
  }
}

/* ---- 状态与外部冲突 ------------------------------------------------------ */
function zuPatchStatus() {
  var out = [];
  for (var i = 0; i < ZU_PATCH_ORDER.length; i++) out.push(zuPatchStatusSnapshot(ZU_PATCH_ORDER[i]));
  return out;
}

function zuPatchConflict() {
  return ZU_PATCH_EXTERNAL ? { since: ZU_PATCH_EXTERNAL.since, signals: ZU_PATCH_EXTERNAL.signals.slice() } : null;
}

/* 外部 lagfix 检测结果 → 冲突态（fail-closed）：两种入参形状——
 * ① { since, signals: [{ kind, detail }] }（zuRcLagfixDetect 现行返回）：取 kind 列表；
 * ② 「键值真值图」（旧形状）：任一键为真 = 外部在场/未知。
 * 列表非空 → 全部宿主补丁 deferred（external-conflict）并还原已装补丁；资源监控与只读观测
 * 不受影响。signals 为 null/undefined 视为「检测确认无外部」；非对象形状按 fail-closed 处理
 * （invalid-shape）。本接口不调用外部插件的任何 off、不删其配置/日志。 */
function zuPatchExternal(signals) {
  zuPatchBoot();
  var list = [];
  if (signals !== null && signals !== undefined) {
    if (!signals || typeof signals !== "object") {
      list = ["invalid-shape"];
    } else if (signals.signals && typeof signals.signals.length === "number") {
      for (var s = 0; s < signals.signals.length; s++) {
        var sg = signals.signals[s];
        var kd = sg && typeof sg === "object" ? sg.kind : sg;
        if (typeof kd === "string" && kd && list.indexOf(kd) < 0) list.push(kd);
      }
    } else {
      for (var key in signals) {
        if (Object.prototype.hasOwnProperty.call(signals, key) && signals[key]) list.push(key);
      }
    }
  }
  if (!list.length) {
    ZU_PATCH_EXTERNAL = null;
    return { paused: false, reason: "" };
  }
  ZU_PATCH_EXTERNAL = { since: Date.now(), signals: list };
  zuPatchRestoreAll("external-conflict");
  for (var i = 0; i < ZU_PATCH_ORDER.length; i++) {
    zuPatchStatusState(ZU_PATCH_ORDER[i], "deferred", "external-conflict");
  }
  return { paused: true, reason: "external-conflict" };
}

/* ---- 进程级单例与生命周期 --------------------------------------------------
 * 热重载重注入：新模块首次入口探测 window.__zuPatchRegistry，存在即对旧代执行 restoreAll
 * （旧代包装全部还原、旧闭包 gen 直通），再挂自己的门面，避免新旧两层并存。 */
function zuPatchBoot() {
  if (ZU_PATCH_BOOTED) return;
  ZU_PATCH_BOOTED = true;
  try {
    var prev = window.__zuPatchRegistry;
    if (prev && typeof prev.restoreAll === "function") {
      try { prev.restoreAll("hot-reload"); } catch (e) { zuPatchFault("boot:prev-restore"); }
    }
    /* MINOR 1/2：接管不止还原 store 层——旧代 T1 包装与被拦补偿一并收尾（幂等入口，旧代缺席跳过）。 */
    try { if (prev && typeof prev.timerOff === "function") prev.timerOff(); } catch (eT1) { zuPatchFault("boot:prev-timer"); }
    try { if (prev && typeof prev.resumeBlocked === "function") prev.resumeBlocked(); } catch (eRes) { zuPatchFault("boot:prev-resume"); }
  } catch (e) { }
  if (!ZU_PATCH_FACADE) {
    ZU_PATCH_FACADE = {
      install: zuPatchInstall, restore: zuPatchRestore, restoreAll: zuPatchRestoreAll,
      status: zuPatchStatus, sync: function () { try { return zuPatchSync(); } catch (e) { zuPatchFault("facade:sync"); return null; } },
      external: zuPatchExternal, conflict: zuPatchConflict, dispose: zuPatchDispose,
      /* 只读适用性探测（实现在补丁分片，探测与安装共用同一批判定；注册表单独装载时补丁分片
       * 缺席 → null）：probe 单查、probes 全量。绝不安装、不包装、不写属性、不改配置。 */
      probe: function (id) { try { return typeof zuPatchProbe === "function" ? zuPatchProbe(id) : null; } catch (eP) { return null; } },
      probes: function () { try { return typeof zuPatchProbesAll === "function" ? zuPatchProbesAll() : null; } catch (ePs) { return null; } },
      balancedSet: zuPatchBalancedSet, balancedAvailable: zuPatchBalancedAvailable, hostVersion: zuPatchHostVersion,
      wrapSignals: function () { try { return zuPatchWrapSignals(); } catch (e) { return [{ kind: "probe-error" }]; } },
      timerProbeState: function () { try { return zuPatchTimerProbeState(); } catch (e) { return { installed: false, lost: true }; } },
      hostsVerify: zuPatchHostsVerify, hostVerified: zuPatchHostVerified,
      /* MINOR 1/2：下一代 boot 接管时对旧代调用的两个幂等入口——还原旧代留在 window 定时器上的
       * T1 包装（否则新代检测拍把它判成 external-wrap-timer）、补跑旧代被拦的 bigSession 一次性
       * 补偿（dispose 未跑的异常路径里这是最后一次补齐机会）。旧代门面缺入口（更旧版本）时跳过。 */
      timerOff: function () { try { return zuPatchTimerProbeSet(false); } catch (e) { return false; } },
      resumeBlocked: function () { try { if (typeof zuPatchResumeTakeover === "function") zuPatchResumeTakeover(); } catch (e) { } },
      /* R3-A 残余路径的显式出口（§F 第 4 步「复检」）：实现定义在补丁分片（快照与脏标记在那里），
       * 注册表单独装载时守卫跳过；设置页「冲突暂停」子页也可直接 typeof 守卫调用闭包函数。 */
      rebaseline: function () { try { return typeof zuPatchRebaseline === "function" ? zuPatchRebaseline() : false; } catch (eRb) { return false; } },
      bgFlusherCount: function () { try { return ZU_PATCH_BGFLUSHERS && typeof ZU_PATCH_BGFLUSHERS.length === "number" ? ZU_PATCH_BGFLUSHERS.length : 0; } catch (eC) { return 0; } },   /* 只读：合并订阅登记的回前台刷新项个数（泄漏观测） */
      budgetFloor: function (ms) { try { return zuPatchBudgetFloor(ms); } catch (e) { return 0; } },
      findRawStore: function (n) { try { return zuPatchFindRawStore(n); } catch (e) { return null; } },
      storeRetryCount: function () { try { return ZU_PATCH_STORE_RETRIES; } catch (eRc) { return 0; } },   /* 只读：store 晚到的重试计数（补丁分片缺席时 0） */
      gen: function () { return ZU_PATCH_GEN; },
    };
  }
  try { window.__zuPatchRegistry = ZU_PATCH_FACADE; } catch (e) { zuPatchFault("boot:anchor"); }
}

/* 装载即 boot：本分片闭包内自举（非跨模块调用），挂门面并接管旧代。生产形态里外层 IIFE
 * 每次注入都是新闭包，装载时机即热重载换代时机（phase0/06 §3）。 */
var ZU_PATCH_BOOTED_AT = (zuPatchBoot(), 1);

function zuPatchDispose() {
  // 补丁侧清理（监听/observer/CSS/定时器/内部状态）先行；仅注册表单独装载时跳过
  try { if (typeof zuPatchTeardownDispose === "function") zuPatchTeardownDispose(); } catch (e0) { zuPatchFault("dispose:teardown"); }
  try { zuPatchRestoreAll("dispose"); } catch (e) { zuPatchFault("dispose:restore"); }
  ZU_PATCH_REG = {};
  ZU_PATCH_STATUS = {};
  ZU_PATCH_ORDER = [];
  ZU_PATCH_EXTERNAL = null;
  ZU_PATCH_LAYER_GEN = {};   // 清空后各层读回 0：此前捕获的代际（从 1 起）全部判为不在位
  ZU_PATCH_GEN++;
  try { if (window.__zuPatchRegistry === ZU_PATCH_FACADE) delete window.__zuPatchRegistry; } catch (e) { }
  ZU_PATCH_BOOTED = false;
}
