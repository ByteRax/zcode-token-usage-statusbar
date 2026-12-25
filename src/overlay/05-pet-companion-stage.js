  // ---------- PC4 Beta 表现层舞台（A07：presentation 五钩子 + 语料填充 + 舞台租约；HANDOFF §2.3 冻结接口） ----------
  // 职责：把 ZU_PC4_RUNTIME 的表现裁决落到 mascot 舞台——单舞台单气泡（每 actorKey 一个租约槽）、
  // 两行结构（真实状态标签 + 装饰短句）、semanticId→语料选择、一次性动画降级链、cancel 撤下。
  // 注入契约 create(opts)：{doc(宿主 document 引用), mascotApi(ZU_MASCOT_PC4_API), dialogue(ZU_PC4_DIALOGUE),
  //   corpus(ZU_PC4_CORPUS), semantics(ZU_PC4_SEMANTICS，可选：MEMES 校验 meme id), rng([0,1)),
  //   lang("zh"|"en"), personaOf(petKey)→personaId, recentRing(应用级 recent 20 实际展示 ID 环，runtime 持有的数组引用),
  //   now(单调毫秒)}。缺 doc/mascotApi/dialogue 直接返回 null（fail-closed，不造半可用实例）。
  // 纯度纪律：零定时器（无 setTimeout/setInterval/rAF）、零网络、零配置写、顶层零副作用；
  // 时间经注入 now()，随机经注入 rng()；TTL 到期/结论结算/重定位全部由调用方泵 presentation.pump(nowMs)
  // 驱动（宿主 100ms 总拍内，见 05-pixel-mascot 的 zuMascotPc4Pump 注入点）。
  // 气泡机制（05-ui-ux（PC4 Beta 工作包文档，未入库）「气泡与舞台」）：锚定角色可见头顶上方 6px、max-width 260px、两行截断、
  // 视口放不下下翻到角色下方、舞台宽度内夹紧；textContent 赋值（语料/标签永不进 HTML 解析）；
  // flavor 行 aria-hidden、label 行 role="status"（屏幕阅读器只读真实状态，普通台词不进 live region）；
  // pointer-events:none（不遮输入/审批框，也不拦截点击）。撤下走 160ms 内联透明度过渡，由 pump 摘除——零 setTimeout。
  // 结论结算语义：showBubble 同步挂载，Promise 在「下一次 pump 观察到租约仍活着」时结算 "displayed"
  // （此刻推入 recentRing——ack 即实际展示，与核心「冷却从实际展示起算」一致）；挂载失败/无语料/被更高
  // 优先级顶替/取消/TTL 首个 pump 前到期 → 结算 "dropped" 且不推 ring。已结算 displayed 的泡之后被顶替/
  // 清除只撤 DOM，不改写已结算结论（结论一经结算不可逆，避免把已展示误报成 dropped 触发保守锁）。
  var ZU_PC4_STAGE = (function () {
    var HEAD_GAP = 6;          // 气泡底边停在头顶上方 6px
    var MAX_WIDTH = 260;       // 气泡最大宽度
    var RETIRE_MS = 160;       // 退场过渡时长（pump 摘除窗口；非 setTimeout）
    var TERMINAL_LABEL_TTL_MS = 10000; // 终态事实标签（已完成/已出错/已取消）短驻退场：宿主终态后不再有相位沿，常驻即永不收口
    var RECENT_MAX = 20;       // recentRing 上限（契约锁 recentDialogueIds）
    var ANIM_LRU_MAX = 8;      // requestId 去重 LRU（maxima.animationQueue 同量级）
    var EDGE_PAD = 4;          // 舞台内夹紧边距

    // semanticId → 语料 query 映射（逐行依据注释；未知 semanticId 一律 dropped——宁可不说）。
    var SEMANTIC_MAP = {
      // work:<phase> → work/<phase>：语料 work.thinking/typing/tool/subagent/compacting 各 17-18 条（D2 §2 Work flavor）。
      "work:thinking": { category: "work", subtype: "thinking" },
      "work:typing": { category: "work", subtype: "typing" },
      "work:tool": { category: "work", subtype: "tool" },
      "work:subagent": { category: "work", subtype: "subagent" },
      "work:compacting": { category: "work", subtype: "compacting" },
      // 裁决：terminal:<success|error> → work/success|error——work.success/work.error 各 17 条即终态台词
      //（verified terminal 才有 grant 展示租约，未验证终态只走 status 事实标签）。
      "terminal:success": { category: "work", subtype: "success" },
      "terminal:error": { category: "work", subtype: "error" },
      // idle → daily/idle：语料把 idle 台词放在 daily.idle（8 条），没有独立 idle 主类——按真实语料落位。
      "idle": { category: "daily", subtype: "idle" },
      // greeting/dream → 同名 category，不钉 subtype（boot/day/afternoon/night 与 castle/ocean 等
      // 由加权抽样自由选；greeting 35 条、dream 40 条满足配额）。
      "greeting": { category: "greeting" },
      "dream": { category: "dream" },
      // care:<kind> → care/<kind>（四类各 10-12 条）。注意语料 subtype 是全小写 "latenight"，
      // 核心事件词是 camelCase "lateNight"——映射表负责这层大小差。
      "care:sedentary": { category: "care", subtype: "sedentary" },
      "care:stalled": { category: "care", subtype: "stalled" },
      "care:return": { category: "care", subtype: "return" },
      "care:lateNight": { category: "care", subtype: "latenight" },
      // meme:<id> → meme/<id>（13 梗各 5 条；id 先经注入的 semantics.MEMES 校验，未注册梗不说）。
      "meme:kyun": { category: "meme", subtype: "kyun" },
      "meme:omg": { category: "meme", subtype: "omg" },
      "meme:doge": { category: "meme", subtype: "doge" },
      "meme:sike": { category: "meme", subtype: "sike" },
      "meme:worship": { category: "meme", subtype: "worship" },
      "meme:peace": { category: "meme", subtype: "peace" },
      "meme:doubt": { category: "meme", subtype: "doubt" },
      "meme:wakuwaku": { category: "meme", subtype: "wakuwaku" },
      "meme:smilepain": { category: "meme", subtype: "smilepain" },
      "meme:ojisan": { category: "meme", subtype: "ojisan" },
      "meme:deploy": { category: "meme", subtype: "deploy" },
      "meme:meeting": { category: "meme", subtype: "meeting" },
      "meme:review": { category: "meme", subtype: "review" }
    };

    // 语义动画降级链第二级：mascotApi.playAnim(animId) 未命中素材映射时的原生姿态名兜底
    //（值都是 zuPetAnim 语义 id，mascot 侧 resolve 可直接出原生姿态；""= 不再降级、保持无动画——不空帧）。
    // 依据：核心效果词（ZU_PC4_PHASE_ANIM/cheer/error/sleep-enter/sleep-exit/meme-prop）→ ZU_PET_ANIM_IDS。
    // 注：semantic-registry MEMES 表的逐梗 fallbackPose 需要 memeId 才能选，playAnim 只有 animId
    //（"meme-prop"），故 meme 一律降级到 ""（D2 §2：梗动画只头顶附加道具、不抢姿态）。
    var FALLBACK_POSE = {
      "think": "thinking",
      "type": "typing",
      "tool": "building",
      "subagent": "subagent",
      "compact": "compacting",
      "wait": "waiting",
      "cheer": "happy",
      "error": "error",
      "sleep-enter": "sleeping",
      "sleep-exit": "waking",
      "meme-prop": ""
    };

    // 事实标签表（applyStatus 专用）：只说中性真实状态，绝不用语料装饰句（D2 §3 两通道分离）。
    // unknown/idle/空 → 隐藏标签。
    var STATUS_LABELS = {
      zh: {
        thinking: "思考中", typing: "生成中", tool: "运行工具", subagent: "子代理运行中",
        compacting: "整理上下文", waiting: "等待确认",
        success: "已完成", error: "已出错", cancelled: "已取消"
      },
      en: {
        thinking: "Thinking", typing: "Generating", tool: "Running tool", subagent: "Subagents running",
        compacting: "Compacting", waiting: "Waiting for you",
        success: "Done", error: "Failed", cancelled: "Cancelled"
      }
    };

    // 气泡容器与两行的内联样式：颜色/圆角/字号沿用 V1 气泡同款 Token 包装（不新增快照条目），
    // z-index 40 与 V1 同档（<1000，高层级规则不涉）。pointer-events:none：装饰不拦点击。
    var BUBBLE_CSS = "position:absolute;z-index:40;max-width:" + MAX_WIDTH + "px;padding:5px 9px;" +
      "border-radius:var(--zu-ui-r-md,var(--radius-md,.375rem));" +
      "background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#1a1d24));" +
      "color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));" +
      "border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));" +
      "box-shadow:var(--zu-ui-sh-popover);" +
      "font-size:var(--zu-ui-fs-caption,var(--text-ui-caption,calc(var(--ui-font-size,14px) - 1px)));" +
      "line-height:1.45;word-break:break-word;overflow-wrap:anywhere;" +
      "pointer-events:none;display:flex;flex-direction:column;gap:1px";
    var LABEL_CSS = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;display:none";
    var FLAVOR_CSS = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:0.85";

    function create(opts) {
      var o = opts || {};
      var doc = o.doc && typeof o.doc.createElement === "function" ? o.doc : null;
      var mascot = o.mascotApi && typeof o.mascotApi.getStageAnchor === "function" &&
        typeof o.mascotApi.playAnim === "function" ? o.mascotApi : null;
      var dialogue = o.dialogue && typeof o.dialogue.pick === "function" ? o.dialogue : null;
      if (!doc || !mascot || !dialogue) return null;   // fail-closed：缺注入不可展示
      var corpus = o.corpus || null;
      var semantics = o.semantics || null;
      var rng = typeof o.rng === "function" ? o.rng : null;
      var lang = o.lang === "en" ? "en" : "zh";
      var personaOf = typeof o.personaOf === "function" ? o.personaOf : function () { return "default"; };
      var ring = Array.isArray(o.recentRing) ? o.recentRing : [];   // runtime 持有；缺席时实例内自持
      var nowF = typeof o.now === "function" ? o.now : function () { return Date.now(); };

      var leases = { };          // actorKey → lease（单舞台单气泡）
      var leaseByReq = { };      // requestId → lease（cancel "grant:<rid>"）
      var reqByCandidate = { };  // candidateId → requestId（cancel "candidate:<id>"；spec.candidateId 登记）
      var exiting = [];          // [{el, at, actorKey}] 退场过渡中的气泡 DOM（pump 摘除；同槽新泡挂载前即时移除）
      var animKeys = [];         // 动画 requestId LRU（≤8）
      var animSeen = { };

      // ---- 基础 ----
      function nowMs(v) { return typeof v === "number" && isFinite(v) ? v : nowF(); }
      function resolveOnce(l, result) {
        if (!l || l.done) return;
        l.done = true;
        var r = l.resolve;
        l.resolve = null;
        if (typeof r === "function") r(result);
      }
      function pushRing(id) {
        if (typeof id !== "string" || !id) return;
        var at = ring.indexOf(id);
        if (at >= 0) ring.splice(at, 1);
        ring.push(id);
        while (ring.length > RECENT_MAX) ring.shift();
      }
      function animSeenAdd(reqId) {
        var at = animKeys.indexOf(reqId);
        if (at >= 0) animKeys.splice(at, 1);
        animKeys.push(reqId);
        animSeen[reqId] = 1;
        while (animKeys.length > ANIM_LRU_MAX) { var old = animKeys.shift(); delete animSeen[old]; }
      }

      // ---- 几何：锚定头顶 6px、舞台内夹紧、视口放不下下翻（复用 mascot 既有锚点几何口径） ----
      function placeBubble(anchor, el, lease) {
        if (!anchor || !el || !anchor.stage || !anchor.element) return false;
        var st = anchor.stage;
        var sr = typeof st.getBoundingClientRect === "function" ? st.getBoundingClientRect() : null;
        if (!sr) return false;
        var txtKey = lease ? ((lease.labelEl ? lease.labelEl.textContent : "") + "\u0000" + (lease.flavorEl ? lease.flavorEl.textContent : "")) : "";
        var sig = Math.round(sr.left) + "," + Math.round(sr.top) + "," + Math.round(sr.width) + "|" +
          Math.round(anchor.x) + "," + Math.round(anchor.y) + "," + Math.round(anchor.bottomY || 0) + "|" + txtKey;
        if (lease && lease.hadSize && lease.placeSig === sig) return true;
        var realW = el.offsetWidth || 0, realH = el.offsetHeight || 0;
        var bw = realW || 160, bh = realH || 36;
        var vy = sr.top + anchor.y - bh - HEAD_GAP;      // 视口 y：头顶尖 − 气泡高 − 6
        var top;
        if (vy < 8) top = anchor.bottomY + HEAD_GAP;     // 视口上沿放不下 → 下翻到角色下方 6px
        else top = anchor.y - bh - HEAD_GAP;             // 舞台坐标：气泡底贴头顶上方 6px
        var left = anchor.x - bw / 2;
        if (left < EDGE_PAD) left = EDGE_PAD;
        if (left + bw > sr.width - EDGE_PAD) left = Math.max(EDGE_PAD, sr.width - bw - EDGE_PAD);
        var ls = Math.round(left) + "px", ts = Math.round(top) + "px";
        if (el.style.left !== ls) el.style.left = ls;
        if (el.style.top !== ts) el.style.top = ts;
        if (lease) { lease.placeSig = sig; lease.hadSize = (realW > 0 && realH > 0); }
        return true;
      }

      // ---- 撤下 ----
      function unregister(l) {
        if (leases[l.actorKey] === l) delete leases[l.actorKey];
        if (l.requestId && leaseByReq[l.requestId] === l) delete leaseByReq[l.requestId];
        if (l.candidateId && reqByCandidate[l.candidateId] === l.requestId) delete reqByCandidate[l.candidateId];
      }
      function retireQuiet(l, t) {
        if (!l || l.retired) return;
        l.retired = true;
        unregister(l);
        if (l.el && l.el.parentNode) {
          try {
            l.el.style.transition = "opacity " + RETIRE_MS + "ms ease";
            l.el.style.opacity = "0";
          } catch (e) { }
          exiting.push({ el: l.el, at: t, actorKey: l.actorKey });
        }
        l.el = null;
      }
      // 同槽硬约束（每舞台≤1 气泡）：同 actorKey 的新泡挂载前，把退场过渡里的旧节点即时移除——
      // CSS 退场动画只在「无替换」的撤销/TTL 路径播放，绝不与新泡同屏。
      function forceRemoveSlot(actorKey) {
        for (var i = exiting.length - 1; i >= 0; i--) {
          if (exiting[i].actorKey !== actorKey) continue;
          try { if (exiting[i].el && exiting[i].el.parentNode) exiting[i].el.parentNode.removeChild(exiting[i].el); } catch (e) { }
          exiting.splice(i, 1);
        }
      }

      // ---- presentation 钩子 ----
      // showBubble(spec)：spec={actorKey, semanticId, ttlMs?, priority?, requestId?, candidateId?, meta?{topicId}}。
      function showBubble(spec) {
        return new Promise(function (resolve) {
          var s = spec && typeof spec === "object" ? spec : {};
          var actorKey = typeof s.actorKey === "string" ? s.actorKey : "";
          var semanticId = typeof s.semanticId === "string" ? s.semanticId : "";
          var lease = {
            actorKey: actorKey, semanticId: semanticId,
            requestId: typeof s.requestId === "string" ? s.requestId : "",
            candidateId: typeof s.candidateId === "string" ? s.candidateId : "",
            priority: typeof s.priority === "number" && isFinite(s.priority) ? s.priority : 9,
            resolve: resolve, done: false, retired: false,
            el: null, labelEl: null, flavorEl: null, anchor: null,
            entryId: "", hasFlavor: false, hasLabel: false, expiresAt: null
          };
          function fail() { resolveOnce(lease, "dropped"); }

          var q = SEMANTIC_MAP[semanticId];
          if (!q || !actorKey) { fail(); return; }
          if (q.category === "meme" && semantics && Object.prototype.toString.call(semantics.MEMES) === "[object Array]") {
            var known = false;
            for (var mi = 0; mi < semantics.MEMES.length; mi++) {
              if (semantics.MEMES[mi] && semantics.MEMES[mi].id === q.subtype) { known = true; break; }
            }
            if (!known) { fail(); return; }   // 未注册梗：宁可不说
          }
          var anchor = mascot.getStageAnchor(actorKey);
          if (!anchor || !anchor.stage || !anchor.element) { fail(); return; }

          // 语料选择（ZU_PC4_DIALOGUE.pick：persona/lang 硬过滤 + recent 排除 + 通用池扩大；无 rng 由 pick 自行 fail-closed）
          var meta = s.meta && typeof s.meta === "object" ? s.meta : { };
          var query = { category: q.category, persona: personaOf(actorKey) || "default", lang: lang, excludeRecent: ring };
          if (q.subtype) query.subtype = q.subtype;
          if (typeof meta.topicId === "string" && meta.topicId) query.topic = meta.topicId;
          var entries = corpus && Object.prototype.toString.call(corpus.entries) === "[object Array]" ? corpus.entries : [];
          var res = dialogue.pick(entries, query, { rng: rng, recentMax: RECENT_MAX, relax: true });
          var entry = res && res.entry ? res.entry : null;
          if (!entry) { fail(); return; }   // 无合适语料：宁可不说，不推 ring

          // 同槽租约：更高/同优先级顶替（数字越小越优先；旧结论若未结算按 dropped 结算；更低优先级的新请求不说）
          var old = leases[actorKey];
          if (old) {
            if (lease.priority > old.priority) { fail(); return; }
            resolveOnce(old, "dropped");
            retireQuiet(old, nowF());
          }

          // 挂载 DOM（textContent 赋值，语料永不进 HTML 解析）；挂载前即时清同槽退场节点（单泡硬约束）
          forceRemoveSlot(actorKey);
          var text = (lang === "en" ? (entry.en || entry.zh) : (entry.zh || entry.en)) || "";
          var el = null, labelEl = null, flavorEl = null;
          try {
            el = doc.createElement("div");
            el.className = "zu-pc4-bubble";
            el.style.cssText = BUBBLE_CSS;
            labelEl = doc.createElement("div");
            labelEl.className = "zu-pc4-bubble-label";
            labelEl.style.cssText = LABEL_CSS;
            labelEl.setAttribute("role", "status");   // 只有真实状态进 live region
            flavorEl = doc.createElement("div");
            flavorEl.className = "zu-pc4-bubble-flavor";
            flavorEl.style.cssText = FLAVOR_CSS;
            flavorEl.setAttribute("aria-hidden", "true");   // 装饰台词不进屏幕阅读器
            flavorEl.textContent = text;
            el.title = text;   // 视觉单行截断时悬停可读全文
            el.appendChild(labelEl);
            el.appendChild(flavorEl);
            anchor.stage.appendChild(el);
          } catch (e) { fail(); return; }
          lease.el = el;
          lease.labelEl = labelEl;
          lease.flavorEl = flavorEl;
          lease.anchor = anchor;
          lease.entryId = typeof entry.id === "string" ? entry.id : "";
          lease.hasFlavor = !!text;
          if (typeof s.ttlMs === "number" && isFinite(s.ttlMs) && s.ttlMs > 0) lease.expiresAt = nowF() + s.ttlMs;
          if (lease.requestId) leaseByReq[lease.requestId] = lease;
          if (lease.candidateId && lease.requestId) reqByCandidate[lease.candidateId] = lease.requestId;
          leases[actorKey] = lease;
          placeBubble(anchor, el, lease);
          // 结论不在此结算：由下一次 pump 观察租约仍活着时结算 "displayed" 并推 recentRing
        });
      }

      // clearBubble(actorKey, lines?)：lines.flavor 只清装饰短句保留状态标签；缺 lines 清整泡。
      function clearBubble(actorKey, lines) {
        var l = typeof actorKey === "string" ? leases[actorKey] : null;
        if (!l) return;
        if (lines && lines.flavor) {
          if (l.flavorEl) l.flavorEl.textContent = "";
          l.hasFlavor = false;
          if (!l.hasLabel) retireQuiet(l, nowF());   // 标签也没有：泡无内容，整颗撤下
          return;
        }
        resolveOnce(l, "dropped");   // 整泡清除=取消展示（若尚未结算）
        retireQuiet(l, nowF());
      }

      // applyStatus(actorKey, phase)：真实标签通道（事实表，非语料）；unknown/空/未知值 → 隐藏标签。
      function applyStatus(actorKey, phase) {
        if (typeof actorKey !== "string" || !actorKey) return;
        var table = STATUS_LABELS[lang] || STATUS_LABELS.zh;
        var label = Object.prototype.hasOwnProperty.call(table, phase) ? table[phase] : "";
        var l = leases[actorKey];
        if (!label) {
          if (l) {
            l.hasLabel = false;
            if (l.labelEl) { l.labelEl.textContent = ""; l.labelEl.style.display = "none"; }
            if (!l.hasFlavor) retireQuiet(l, nowF());   // 标签清空且无装饰句：整泡撤下
          }
          return;
        }
        if (!l) {
          // 只有事实、没有装饰：开一颗常驻标签泡（TTL=null，下一相位变化由本函数收口）
          var anchor = mascot.getStageAnchor(actorKey);
          if (!anchor || !anchor.stage || !anchor.element) return;
          var el = null, labelEl = null, flavorEl = null;
          try {
            el = doc.createElement("div");
            el.className = "zu-pc4-bubble";
            el.style.cssText = BUBBLE_CSS;
            labelEl = doc.createElement("div");
            labelEl.className = "zu-pc4-bubble-label";
            labelEl.style.cssText = LABEL_CSS;
            labelEl.setAttribute("role", "status");
            flavorEl = doc.createElement("div");
            flavorEl.className = "zu-pc4-bubble-flavor";
            flavorEl.style.cssText = FLAVOR_CSS;
            flavorEl.setAttribute("aria-hidden", "true");
            el.appendChild(labelEl);
            el.appendChild(flavorEl);
            anchor.stage.appendChild(el);
          } catch (e) { return; }
          l = {
            actorKey: actorKey, semanticId: "", requestId: "", candidateId: "",
            priority: 0, resolve: null, done: true, retired: false,   // 事实泡无 grant 结论
            el: el, labelEl: labelEl, flavorEl: flavorEl, anchor: anchor,
            entryId: "", hasFlavor: false, hasLabel: false, expiresAt: null
          };
          leases[actorKey] = l;
          placeBubble(anchor, el, l);
        }
        l.hasLabel = true;
        l.labelEl.textContent = label;
        l.labelEl.style.display = "";
        // 终态事实（success/error/cancelled）自带 TTL 短驻退场——宿主终态后 stats.complete 停留完成态、
        // 引擎 terminal 又先置 idle 吞掉后续快照沿，常驻标签泡永无收口；运行中标签保持常驻（下一相位收口），
        // 纯标签泡切新相位时回常驻。守卫只保护「有界」flavor 泡（到期归 flavor 自己的 TTL，不覆盖）；
        // 常驻 work 台词泡（expiresAt=null，chatty 档终态时标签正落在它上，随后 flavor 行被清）也进终态
        // TTL，否则残留标签沿旧泡永驻——正是本修复要消灭的形态。
        var terminal = phase === "success" || phase === "error" || phase === "cancelled";
        if (!l.hasFlavor || l.expiresAt === null) l.expiresAt = terminal ? nowF() + TERMINAL_LABEL_TTL_MS : null;
      }

      // playAnim(actorKey, reqId, animId) → boolean：语义动画优先 mascot 实际素材映射，缺失退
      // FALLBACK_POSE，再退无动画（不空帧）。requestId 去重 LRU ≤8：重复请求视为已处理（true，不再重放）。
      function playAnim(actorKey, reqId, animId) {
        if (typeof actorKey !== "string" || !actorKey || typeof animId !== "string" || !animId) return false;
        if (typeof reqId === "string" && reqId) {
          if (animSeen[reqId] === 1) return true;
          animSeenAdd(reqId);
        }
        try { if (mascot.playAnim(actorKey, reqId, animId)) return true; } catch (e) { }
        var fb = Object.prototype.hasOwnProperty.call(FALLBACK_POSE, animId) ? FALLBACK_POSE[animId] : "";
        if (fb) {
          try { if (mascot.playAnim(actorKey, reqId, fb)) return true; } catch (e2) { }
        }
        return false;   // 无动画：不空帧
      }

      // cancel(scope)："candidate:<id>" / "grant:<requestId>" → 对应泡撤下（未结算按 dropped 结算）。
      function cancel(scope) {
        if (typeof scope !== "string" || !scope) return;
        /* H-1："all" 全撤下（runtime 停用/stop 收口用），逐租约 dropped 结算并退场。 */
        if (scope === "all") {
          var all = Object.keys(leaseByReq);
          for (var ai = all.length - 1; ai >= 0; ai--) {
            var la = leaseByReq[all[ai]];
            if (la) { resolveOnce(la, "dropped"); retireQuiet(la, nowF()); }
          }
          return;
        }
        var rid = null;
        if (scope.indexOf("grant:") === 0) rid = scope.slice(6);
        else if (scope.indexOf("candidate:") === 0) {
          var cid = scope.slice(10);
          rid = reqByCandidate[cid] || null;
        } else return;
        var l = rid ? leaseByReq[rid] : null;
        if (!l) return;
        resolveOnce(l, "dropped");
        retireQuiet(l, nowF());
      }

      // pump(nowMs?)：调用方泵（宿主 100ms 总拍）——TTL 到期撤泡、结论结算、锚点重定位、退场 DOM 摘除。
      function pump(nowArg) {
        var t = nowMs(nowArg);
        var keys = Object.keys(leases);
        for (var i = 0; i < keys.length; i++) {
          var l = leases[keys[i]];
          if (!l) continue;
          var expired = l.expiresAt !== null && t >= l.expiresAt;
          if (expired && !l.done) { resolveOnce(l, "dropped"); retireQuiet(l, t); continue; }   // 首个 pump 前已过期=没展示成
          if (!l.done) { resolveOnce(l, "displayed"); pushRing(l.entryId); }                    // 可见后结算 + 记历史
          if (expired) { retireQuiet(l, t); continue; }                                        // TTL 到期自动撤
          var anchor = mascot.getStageAnchor(l.actorKey);
          if (!anchor || !anchor.stage || !anchor.element) { retireQuiet(l, t); continue; }     // 角色下场：泡随撤
          l.anchor = anchor;
          if (l.el && l.el.parentNode) placeBubble(anchor, l.el, l);                              // 舞台位移跟随
        }
        for (var j = exiting.length - 1; j >= 0; j--) {
          if (t - exiting[j].at < RETIRE_MS) continue;
          try { if (exiting[j].el && exiting[j].el.parentNode) exiting[j].el.parentNode.removeChild(exiting[j].el); } catch (e) { }
          exiting.splice(j, 1);
        }
      }

      // dispose()：撤全部泡与退场 DOM、清动画 LRU（runtime 停用/代际更替用）。
      function dispose() {
        var keys = Object.keys(leases);
        for (var i = 0; i < keys.length; i++) {
          var l = leases[keys[i]];
          resolveOnce(l, l.done ? undefined : "dropped");
          l.retired = false;
          retireQuiet(l, nowF());
          if (l.el && l.el.parentNode) {
            try { l.el.parentNode.removeChild(l.el); } catch (e) { }
            l.el = null;
          }
        }
        for (var j = 0; j < exiting.length; j++) {
          try { if (exiting[j].el && exiting[j].el.parentNode) exiting[j].el.parentNode.removeChild(exiting[j].el); } catch (e2) { }
        }
        exiting = [];
        leases = { };
        leaseByReq = { };
        reqByCandidate = { };
        animKeys = [];
        animSeen = { };
      }

      return {
        showBubble: showBubble,     // (spec) → Promise<"displayed"|"dropped">
        clearBubble: clearBubble,   // (actorKey, lines?)
        applyStatus: applyStatus,   // (actorKey, phase)
        playAnim: playAnim,         // (actorKey, reqId, animId) → boolean
        cancel: cancel,             // (scope)
        pump: pump,                 // (nowMs?) 调用方泵：TTL/结算/重定位/退场摘除（冻结五钩子之外的驱动入口）
        dispose: dispose            // () 全量撤下
      };
    }

    return { create: create };
  })();