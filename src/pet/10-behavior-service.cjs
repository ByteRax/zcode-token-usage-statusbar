/* ---------------------------------------------------------------------------
 * 10-behavior-service.cjs（G）——行为服务与扩展分发器（smart-pet-config.md（git 历史） §4–§6，
 * 冻结接口 §2/§3/§11.2 + 主 Agent addendum）：
 * - 行为服务 petBhvServiceCreate(ctx)：pet-lib-bhv-get/-set、pet-lib-sleep-set、pet-lib-anim-list。
 *   睡眠权威表内存态（重启全醒、epoch 防迟到、不持久）；bhv 帧经 ctx.broadcast 广播全部可信窗口，
 *   缺则退化只推发起窗；primarySpeaker 主进程只按「偏好键是否醒着」判定（不做花名册推断，
 *   同舞台稳定顺序兜底归渲染端 zuPetBhv.primarySpeaker）。
 * - 扩展分发器：PET_EXT_REQ_KEYS 惰性合并各角色自声明的键表（E/F/H 分片在本分片之后拼接，
 *   顶层即时 typeof 会踩 const TDZ，必须延到调用期）；petExtHandle/petExtDisposeAll/petExtOnDbEvent
 *   由 06-service 的最小挂钩调用（deps.extHandle/extDispose 绑定 per-instance ctx）。
 * - onDbEvent：inject-main fireDbEvent（watchDb 去抖回调）→ petLibrary.onDbEvent → 通知服务转发；
 *   服务缺席 no-op、dispose 后 no-op。
 * 顶层只声明，零副作用；回执错误一律 petLibEnvelope 风格，不泄内部细节。
 * ------------------------------------------------------------------------- */

const PET_BHV_REQ_KEYS = {
  "pet-lib-bhv-get": ["action", "requestId"],
  "pet-lib-bhv-set": ["action", "requestId", "expectedRevision", "patch"],
  "pet-lib-sleep-set": ["action", "requestId", "petKey", "state", "epoch"],
  "pet-lib-anim-list": ["action", "requestId"],
};

/* 扩展键表惰性合并：E/F/H 分片声明各自的 PET_*_REQ_KEYS（const，且拼接序在本分片之后），
 * 只有在本函数被调用时（请求期，模块求值早已结束）typeof 探测才是安全的。 */
let PET_EXT_REQ_KEYS = null;
function petBhvExtReqKeys() {
  if (PET_EXT_REQ_KEYS === null) {
    PET_EXT_REQ_KEYS = Object.assign({},
      PET_BHV_REQ_KEYS,
      typeof PET_NOTIFY_REQ_KEYS !== "undefined" ? PET_NOTIFY_REQ_KEYS : {},
      typeof PET_ENV_REQ_KEYS !== "undefined" ? PET_ENV_REQ_KEYS : {},
      typeof PET_CHAT_REQ_KEYS !== "undefined" ? PET_CHAT_REQ_KEYS : {},
      typeof PET_ANIM_REQ_KEYS !== "undefined" ? PET_ANIM_REQ_KEYS : {});
  }
  return PET_EXT_REQ_KEYS;
}

function petBhvExtHasAction(action) {
  return typeof action === "string" && Object.prototype.hasOwnProperty.call(petBhvExtReqKeys(), action);
}

function petBhvDeliver(ctx, wc, requestId, result) {
  const d = ctx && ctx.deliver ? ctx.deliver : function () { return Promise.resolve(false); };
  return Promise.resolve().then(function () { return d(wc, requestId, result); }).catch(function () { });
}

function petBhvUnsupported(ctx, wc, requestId) {
  return petBhvDeliver(ctx, wc, requestId, { ok: false, kind: "unsupported", error: "unsupported" });
}

/* 惰性子服务（缓存进 ctx.services；工厂缺席返回 null → 调用方回 unsupported）。 */
function petBhvExtEnsure(ctx, key, create) {
  if (!ctx || ctx.disposed) return null;
  if (!ctx.services[key]) {
    const svc = create();
    if (!svc) return null;
    ctx.services[key] = svc;
  }
  return ctx.services[key];
}

/* 子服务调用约定（集成裁决）：E/F 分片的 handle(action, req, wc, reply) 需要回执函数，reply(result) 单参、
 * 回执一律经本 ctx.deliver 送达发起窗（同一可信窗口门与失败吞没）；它们以 ctx.bhvStore.get() 读行为配置——
 * 惰性 store（首次需要即建）以只读视图暴露给子服务，两边不各存一份缓存。 */
function petBhvExtStore(ctx) {
  if (!ctx.store) ctx.store = petBhvStoreCreate({ root: ctx.root, log: ctx.log, now: ctx.now });
  return ctx.store;
}

function petBhvExtSubCall(ctx, svc, action, req, wc) {
  petBhvExtStore(ctx);
  ctx.bhvStore = petBhvExtStoreView(ctx);
  const requestId = req ? req.requestId : undefined;
  return svc.handle(action, req, wc, function (result) { return petBhvDeliver(ctx, wc, requestId, result); });
}

/* 子服务看到的行为存储是**只读视图**（peek：缺文件回默认值、不凭空建 sidecar）；写只经 bhv-set。 */
function petBhvExtStoreView(ctx) {
  if (!ctx.storeView || ctx.storeViewOf !== ctx.store) {
    const store = ctx.store;
    ctx.storeView = { get: function () { return store.peek(); } };
    ctx.storeViewOf = store;
  }
  return ctx.storeView;
}

/* F 子服务 ctx 契约（roles/F-integration.md §2）：环境/聊天服务以 cfg() 读 sidecar 文档（缺文件 = 默认值 =
 * 全部未授权）、以 deps.chatComplete/chatModels 取聊天通道、聊天经 envSnapshot() 拿天气行。G 的 ctx 没有这些
 * 字段——不适配的话两个服务永远读到 null，用户在设置里给出的同意、人设与模型选择从不生效（集成期实证）。 */
function petBhvExtSubCtx(ctx, key) {
  return {
    cfg: function () {
      try { const snap = petBhvExtStore(ctx).peek(); return snap && snap.doc ? snap.doc : null; }
      catch (e) { return null; }   // 损坏/未知 schema：按未授权/默认处理（fail-closed），不外发
    },
    root: ctx.root, log: ctx.log, now: ctx.now, deps: ctx.deps,
    /* 零联网测试注入位（v594）：生产 deps 不设 petEnvFetchJson，环境服务恒走真实 petFetchBounded；
     * 回路测试（tests/pet3-loop.test.cjs）靠它经真实分发器跑通候选点选，不触碰网络 */
    fetchJson: key === "env" && ctx.deps && typeof ctx.deps.petEnvFetchJson === "function" ? ctx.deps.petEnvFetchJson : null,
    envSnapshot: key === "chat" ? function () {
      const env = ctx.services.env;
      try { return env && typeof env.chatContextSnapshot === "function" ? env.chatContextSnapshot() : null; } catch (e) { return null; }
    } : null,
  };
}

/* sidecar 写入成功后让 F 服务重读同意/配置：撤销同意立即清缓存并中止在途（epoch），模型/人设变更中止在途聊天
 * （roles/F-integration.md §3.3——不触发的话撤销要到下一次请求入口才生效）。未创建的服务无缓存无在途，跳过。 */
function petBhvExtSync(ctx) {
  const keys = ["env", "chat"];
  for (let i = 0; i < keys.length; i++) {
    const svc = ctx.services[keys[i]];
    if (svc && typeof svc.sync === "function") {
      try { svc.sync(); } catch (e) { if (typeof ctx.log === "function") ctx.log("pet ext sync failed:", e && e.message); }
    }
  }
}

/* 窗口销毁 / 主帧导航（06 的 cancelByWc 链转发）：中止该窗在途聊天。 */
function petExtCancelByWc(ctx, wcId) {
  if (!ctx || ctx.disposed) return;
  const svc = ctx.services.chat;
  if (svc && typeof svc.cancelByWc === "function") { try { svc.cancelByWc(wcId); } catch (e) { } }
}

/* ---------- 行为服务 ---------- */

function petBhvServiceCreate(ctx) {
  const store = ctx.store;
  const push = ctx.push || function () { return Promise.resolve(false); };
  const broadcast = ctx.broadcast || null;
  const now = ctx.now || Date.now;
  const deps = ctx.deps || {};
  /* caps 装配期算一次：依赖只来自装配方注入（接口 §2），旧 loader 缺依赖 → restart-required。 */
  const caps = petBhvCaps({
    notifySupported: typeof deps.windowActivity === "function" && !!deps.Notification && typeof deps.notificationPermission === "function",
    chatSupported: typeof deps.chatComplete === "function",
    chatModels: typeof deps.chatModels === "function",
    extensions: typeof petAnimList === "function",
    eventSource: typeof deps.dbFile === "function" ? "db-observer" : "none",
  });
  const sleep = new Map();   // petKey → {state:"awake"|"asleep", epoch, at}；内存权威，重启全醒
  let cached = null;         // 最近一次 store 读/写的 {revision, doc}（sleep-set 不触发磁盘读）

  function sleepFrame() {
    const out = {};
    sleep.forEach(function (v, k) { out[k] = { state: v.state, epoch: v.epoch, at: v.at }; });
    return out;
  }

  /* 主进程口径（addendum 裁决）：偏好键醒着（不在表 = awake）→ 偏好；否则 null。 */
  function primarySpeakerOf(sl) {
    const doc = cached ? cached.doc : null;
    const pref = doc ? doc.primaryPetKey : null;
    if (!petBhvPetKeyValid(pref)) return null;
    const e = sl[pref];
    return !e || e.state === "awake" ? pref : null;
  }

  function sendFrame(wc) {
    const frame = { protocol: 1, kind: "bhv", bhvRevision: cached ? cached.revision : 0, sleep: sleepFrame(), primarySpeaker: primarySpeakerOf(sleepFrame()) };
    if (typeof broadcast === "function") {
      return Promise.resolve().then(function () { return broadcast(frame); }).catch(function () { });
    }
    return wc ? Promise.resolve().then(function () { return push(wc, frame); }).catch(function () { }) : Promise.resolve();
  }

  function ensureDoc() {
    if (!cached) cached = store.get();   // 损坏/未知 schema 抛 petErr → 上层映射
    return cached;
  }
  function ensureDocSoft() {
    try { return ensureDoc(); } catch (e) { return null; }   // sidecar 损坏不阻塞睡眠运行态
  }

  function handleBhvGet(req, wc) {
    let c;
    try { c = ensureDoc(); } catch (e) { return petBhvDeliver(ctx, wc, req.requestId, petLibEnvelope(e)); }
    return petBhvDeliver(ctx, wc, req.requestId, { ok: true, protocol: 1, revision: c.revision, doc: c.doc, caps: caps });
  }

  function handleBhvSet(req, wc) {
    const er = req.expectedRevision;
    if (typeof er !== "number" || !Number.isInteger(er) || er < 0) return petBhvDeliver(ctx, wc, req.requestId, { ok: false, error: "invalid" });
    if (!req.patch || typeof req.patch !== "object" || Array.isArray(req.patch)) return petBhvDeliver(ctx, wc, req.requestId, { ok: false, error: "invalid" });
    return store.set(er, req.patch).then(function (out) {
      if (!out.ok) return petBhvDeliver(ctx, wc, req.requestId, out);   // conflict(+revision,doc)/invalid(+invalidKeys)/corrupt/…
      cached = { revision: out.revision, doc: out.doc };
      if (typeof ctx.onBhvSet === "function") { try { ctx.onBhvSet(); } catch (e) { } }   // F：同意撤销/配置变更即时生效
      return sendFrame(wc).then(function () {
        return petBhvDeliver(ctx, wc, req.requestId, { ok: true, protocol: 1, revision: out.revision, doc: out.doc });
      });
    }, function (e) {
      return petBhvDeliver(ctx, wc, req.requestId, petLibEnvelope(e));
    });
  }

  function handleSleepSet(req, wc) {
    const pk = req.petKey;
    const state = req.state;
    const epoch = req.epoch;
    if (!petBhvPetKeyValid(pk) || (state !== "awake" && state !== "asleep") ||
        typeof epoch !== "number" || !Number.isInteger(epoch) || epoch < 0) {
      return petBhvDeliver(ctx, wc, req.requestId, { ok: false, error: "invalid" });
    }
    const cur = sleep.get(pk);
    const curEpoch = cur ? cur.epoch : 0;
    if (epoch < curEpoch) {
      ensureDocSoft();   // 尽力刷新 revision 供重基，失败不阻塞
      return petBhvDeliver(ctx, wc, req.requestId, { ok: false, error: "stale_epoch", revision: cached ? cached.revision : 0, sleep: sleepFrame() });
    }
    sleep.set(pk, { state: state, epoch: epoch, at: now() });   // epoch >= 已存：接受并覆盖（同 epoch 后到者赢，帧收敛各窗）
    ensureDocSoft();
    const sl = sleepFrame();
    const speaker = primarySpeakerOf(sl);
    return sendFrame(wc).then(function () {
      return petBhvDeliver(ctx, wc, req.requestId, { ok: true, protocol: 1, revision: cached ? cached.revision : 0, sleep: sl, primarySpeaker: speaker });
    });
  }

  function handleAnimList(req, wc) {
    const out = typeof petAnimList === "function" ? petAnimList() : { extensions: [], caps: { supported: false } };
    return petBhvDeliver(ctx, wc, req.requestId, { ok: true, protocol: 1, extensions: out.extensions || [], caps: out.caps || { supported: false } });
  }

  function dispatch(action, req, wc) {
    const allowed = Object.prototype.hasOwnProperty.call(PET_BHV_REQ_KEYS, action) ? PET_BHV_REQ_KEYS[action] : null;
    if (!allowed) return petBhvDeliver(ctx, wc, req && req.requestId, { ok: false, kind: "unsupported", error: "unsupported" });
    const keys = Object.keys(req);
    for (let i = 0; i < keys.length; i++) {
      if (allowed.indexOf(keys[i]) < 0) return petBhvDeliver(ctx, wc, req.requestId, { ok: false, error: "invalid" });
    }
    if (action === "pet-lib-bhv-get") return handleBhvGet(req, wc);
    if (action === "pet-lib-bhv-set") return handleBhvSet(req, wc);
    if (action === "pet-lib-sleep-set") return handleSleepSet(req, wc);
    return handleAnimList(req, wc);
  }

  return {
    handle: dispatch,
    dispose: function () { sleep.clear(); },   // 权威表清空 = 重启全醒语义
  };
}

/* ---------- 扩展分发器（06-service 最小挂钩的落点） ---------- */

function petExtHandle(ctx, action, req, wc) {
  try {
    if (!ctx || ctx.disposed || !req || typeof req !== "object") return petBhvUnsupported(ctx, wc, req && req.requestId);
    if (!petBhvExtHasAction(action)) return petBhvUnsupported(ctx, wc, req.requestId);
    const allowed = petBhvExtReqKeys()[action];
    const keys = Object.keys(req);
    for (let i = 0; i < keys.length; i++) {
      if (allowed.indexOf(keys[i]) < 0) return petBhvDeliver(ctx, wc, req.requestId, { ok: false, error: "invalid" });
    }
    if (action === "pet-lib-bhv-get" || action === "pet-lib-bhv-set" || action === "pet-lib-sleep-set" || action === "pet-lib-anim-list") {
      petBhvExtStore(ctx);
      const svc = petBhvExtEnsure(ctx, "bhv", function () { return petBhvServiceCreate(ctx); });
      return svc ? svc.handle(action, req, wc) : petBhvUnsupported(ctx, wc, req.requestId);
    }
    if (action.indexOf("pet-lib-notify-") === 0) {
      const svc = petBhvExtEnsure(ctx, "notify", function () { return typeof petNotifyCreate === "function" ? petNotifyCreate(ctx) : null; });
      return svc && typeof svc.handle === "function" ? petBhvExtSubCall(ctx, svc, action, req, wc) : petBhvUnsupported(ctx, wc, req.requestId);
    }
    if (action.indexOf("pet-lib-env-") === 0) {
      const svc = petBhvExtEnsure(ctx, "env", function () { return typeof petEnvCreate === "function" ? petEnvCreate(petBhvExtSubCtx(ctx, "env")) : null; });
      return svc && typeof svc.handle === "function" ? petBhvExtSubCall(ctx, svc, action, req, wc) : petBhvUnsupported(ctx, wc, req.requestId);
    }
    if (action.indexOf("pet-lib-chat-") === 0) {
      const svc = petBhvExtEnsure(ctx, "chat", function () { return typeof petChatCreate === "function" ? petChatCreate(petBhvExtSubCtx(ctx, "chat")) : null; });
      return svc && typeof svc.handle === "function" ? petBhvExtSubCall(ctx, svc, action, req, wc) : petBhvUnsupported(ctx, wc, req.requestId);
    }
    return petBhvUnsupported(ctx, wc, req.requestId);
  } catch (e) {
    if (ctx && typeof ctx.log === "function") ctx.log("pet ext handle failed:", e && e.message);
    return petBhvDeliver(ctx, wc, req && req.requestId, petLibEnvelope(e));
  }
}

function petExtDisposeAll(ctx) {
  if (!ctx || ctx.disposed) return;
  ctx.disposed = true;
  const keys = Object.keys(ctx.services);
  for (let i = keys.length - 1; i >= 0; i--) {
    const svc = ctx.services[keys[i]];
    try {
      if (svc && typeof svc.dispose === "function") svc.dispose();
    } catch (e) {
      if (typeof ctx.log === "function") ctx.log("pet ext dispose failed:", e && e.message);
    }
  }
  ctx.services = {};
}

/* inject-main fireDbEvent → petLibrary.onDbEvent 的转发管道：惰性创建通知服务（E 分片缺席
 * no-op）、dispose 后 no-op、转发与惰性创建的异常都吞掉只记日志（事件不得拖垮 watchDb）。 */
function petExtOnDbEvent(ctx, ev) {
  if (!ctx || ctx.disposed) return;
  let svc = null;
  try {
    svc = petBhvExtEnsure(ctx, "notify", function () { return typeof petNotifyCreate === "function" ? petNotifyCreate(ctx) : null; });
  } catch (e) {
    if (typeof ctx.log === "function") ctx.log("pet notify lazy create failed:", e && e.message);
    return;
  }
  if (!svc || typeof svc.onDbEvent !== "function") return;
  try {
    petBhvExtStore(ctx);
    ctx.bhvStore = petBhvExtStoreView(ctx);   // 通知服务据此读 notification 开关：只读视图 + store 的 mtime 读缓存（关闭时每事件仅一次 statSync）
  } catch (e) { }
  try { svc.onDbEvent(ev); } catch (e) {
    if (typeof ctx.log === "function") ctx.log("pet notify onDbEvent failed:", e && e.message);
  }
}

/* createPetLibraryDefault 装配入口：ctx 显式返回（测试可预置 ctx.services 模拟 E 服务）。 */
function petBhvExtAssemble(opts) {
  const o = opts || {};
  const ctx = {
    root: o.root,
    store: o.store || null,          // 行为 sidecar 存储（惰性建，区别于 06 的素材库 store）
    config: o.config || null,        // 旧 config.json 门面（供 E/F 子服务按需消费，本分片不读）
    push: o.push,
    deliver: o.deliver,
    broadcast: o.broadcast || null,
    log: o.log || function () { },
    now: o.now,
    electron: o.electron || null,
    deps: o.deps || {},              // inject-main 注入（windowActivity/Notification/…全部可选）
    services: {},
    disposed: false,
    onBhvSet: function () { petBhvExtSync(ctx); },
  };
  return {
    ctx: ctx,
    handle: function (action, req, wc) { return petExtHandle(ctx, action, req, wc); },
    cancelByWc: function (wcId) { petExtCancelByWc(ctx, wcId); },
    dispose: function () { petExtDisposeAll(ctx); },
    onDbEvent: function (ev) { return petExtOnDbEvent(ctx, ev); },
  };
}
