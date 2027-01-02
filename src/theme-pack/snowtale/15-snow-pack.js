/* The SnowTale theme provider. Registration and the runtime are owned by the pack session
 * (07-document); settings validation derives from the pack schema (01-config). */
function zuThemeSnowProvider(opts) {
  return {
    manifest: {
      schemaVersion: 1, version: "1.3.2", engineApi: 1, requiresPet: false, network: false, assets: [],
      id: "snowtale", name: { zh: "SnowTale · 冬日物语", en: "SnowTale" }, supportedHosts: ["zcode"],
      channels: ["foreground", "interaction"], capabilities: ["particles", "accumulation", "snowballs", "snowmen", "plow", "trees", "sleigh", "gifts", "meteors", "audio"],
      settingsKey: "snowtale"
    },
    optionalCapabilities: ["audio"],
    validateSettings: function (settings) { return zuSnowSettingsContract().validateSettings(settings); },
    /* 积雪厚度上限只在建模拟时定下（每个承载面的雪量上限随之而定）：改它时场景状态不迁移，从零重建；其余
       设置（雪量、风力、开关、车辆、树、雪橇……）都在挂载时原位套用到迁移过来的模拟上。 */
    rebuildKeys: ["maxPileDepth"],
    create: function () {
      var simulation = null;
      var settings = null, renderer = null, interaction = null, bell = null, firstFrameSent = false;
      /* Physical vs non-physical host revisions (contract 03 §4): a signature over the load-bearing
       * geometry only. Reading zones / hard zones / busy / appearance move through updateHost()
       * without rebuilding piles or resetting plow/sleigh/meteor state; only a real physical
       * change reaches simulation.setGeometry(). */
      var lastPhysicalFields = null, lastCapSig = null, lastBusy = null, currentHost = null, suspended = false, busyTimer = null;
      /* SnowFX v2（I03）：系统「减少动态效果」下 GPU 场景出首帧后冻结（同一套画面、不再动）；
       * eco 与预算受限仍走 Canvas2D 静态一帧（既有路径）。 */
      var frozenMotion = false;
      /* W2·A04（02-S2「禁止因几何抖动清空雪堆」）：物理变化的判定带 2px 迟滞。宿主几何重读（06-host-watch 的
       * 滚动／缩放／结构重读）带来的亚像素或 <2px 抖动（DPR 舍入、滚动条回弹、流式重排的亚像素布局）不构成
       * 物理变化：不走 setGeometry 迁移、不重排雪丘、不清铲车与积雪；基线也不移动——±1.5px 的往复抖动永远
       * 吸收，单侧缓移累计到 ≥2px 才照常换代并以新几何为基线。身份／角色字段（id／epoch／role／paneKey）
       * 仍然精确比对；capabilitySignature（allowed 等）不受迟滞影响。真正传给 setGeometry 的仍是宿主原值。 */
      function physicalFields(host) {
        return [host.viewport.width, host.viewport.height,
          host.snowViewport ? [host.snowViewport.x, host.snowViewport.y, host.snowViewport.width, host.snowViewport.height] : null,
          (host.surfaces || []).map(function (surface) {
            return [surface.id, surface.epoch, surface.role || null, surface.paneKey || null, surface.maxDepth || null,
              surface.rect.x, surface.rect.y, surface.rect.width, surface.rect.height,
              surface.raised ? surface.raised.left : null, surface.raised ? surface.raised.right : null, surface.raised ? surface.raised.y : null,
              surface.supportSpan ? surface.supportSpan.left : null, surface.supportSpan ? surface.supportSpan.right : null,
              surface.radii ? surface.radii.tl : null, surface.radii ? surface.radii.tr : null, surface.radii ? surface.radii.br : null, surface.radii ? surface.radii.bl : null,
              (surface.occluders || []).map(function (o) { return [typeof o.role === "string" ? o.role : "solid", o.x, o.y, o.width, o.height]; })];
          })];
      }
      function fieldsWithinTolerance(a, b) {
        if (a === b) return true;
        if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 2;
        if (Array.isArray(a) && Array.isArray(b)) {
          if (a.length !== b.length) return false;
          for (var i = 0; i < a.length; i++) if (!fieldsWithinTolerance(a[i], b[i])) return false;
          return true;
        }
        return false;   /* null↔数字、字符串↔数字等类型变化一律视为物理变化 */
      }
      /* Capability signature (SnowFX v2.1 R2 · V08): the physical signature above deliberately leaves out what the
       * simulation also consumes — `allowed` plus kind / sourceId / subtype / layerKey. A snapshot whose rects are
       * unchanged but whose capability changed used to read as "no change", leaving the simulation on stale
       * permissions. Compared field by field from stable values (never from object key order); busy, reading zones and
       * hard zones stay out of it — those are pure visual pushes that rebuild nothing. */
      function capabilitySignature(host) {
        return JSON.stringify((host.surfaces || []).map(function (surface) {
          var a = surface.allowed;
          return [surface.kind, surface.sourceId || null, surface.subtype || null, surface.layerKey || null, a ? [a.snow !== false, a.pet !== false, a.vehicle !== false,
            a.snowball !== false, a.snowman !== false, Number.isInteger(a.maxConcurrentActors) ? a.maxConcurrentActors : 6] : null];
        }));
      }
      function mapSurfaces(host) {
        return host.surfaces.map(function (surface) {
          var r = surface.rect;
          var single = surface.sourceId && host.surfaces.filter(function (other) { return other.sourceId === surface.sourceId; }).length === 1;
          return {
            id: single ? surface.sourceId : surface.id, epoch: surface.epoch,
            paneKey: surface.paneKey || null, kind: surface.kind,
            role: surface.role || (surface.kind === "capsule" ? "capsule" : (surface.kind === "ledge" ? "composer" : "ground")),
            subtype: surface.subtype || null, layerKey: surface.layerKey || surface.role || "ground",
            raised: surface.raised || null, radii: surface.radii || null,
            occluders: surface.occluders || null, supportSpan: surface.supportSpan || null,
            allowed: surface.allowed || null, maxDepth: surface.maxDepth || null,
            degradeReason: surface.degradeReason || null,
            x0: r.x, x1: r.x + r.width, top: r.y, baseY: r.y + r.height, legal: true
          };
        });
      }
      function stopInput() {
        if (bell) bell.dispose(); bell = null;
        if (interaction) interaction.dispose(); interaction = null;
        return true;
      }
      /* SnowFX v2（S2b）：输入框／控件（硬区）与阅读区上方的降雪密度下调——只传区间数据，区域本身
       * 仍由包内宿主读取器给出；模拟侧按内容去重，重复推送不重建采样表。 */
      function pushQuietZones(hostSnapshot) {
        if (!simulation || typeof simulation.setQuietZones !== "function") return;
        var zones = [], zi, zone;
        for (zi = 0; zi < (hostSnapshot.hardZones || []).length; zi++) { zone = hostSnapshot.hardZones[zi]; zones.push({ x: zone.x, width: zone.width, kind: "hard" }); }
        for (zi = 0; zi < (hostSnapshot.readingZones || []).length; zi++) { zone = hostSnapshot.readingZones[zi]; zones.push({ x: zone.x, width: zone.width, kind: "reading" }); }
        simulation.setQuietZones(zones);
      }
      /* Spec §9.2: firstFrame must follow a real rendered frame. The Canvas2D backend draws (or
       * schedules) first and the GPU takeover only replaces it afterwards, so one guard here
       * keeps the signal single-shot regardless of which backend produced the frame. */
      function signalFirstFrame() {
        if (firstFrameSent) return;
        firstFrameSent = true;
        try { if (typeof opts.onFirstFrame === "function") opts.onFirstFrame(); } catch (e) { }
      }
      /* SnowFX 5.1（goal 12.1/13.2，P0-08）：GPU 生命周期——挂载后异步 probe→selfTest（绝不阻塞
       * mount／首帧／theme-ready，goal 13.2 启动顺序）；实例引用先于自检交给模拟（patch 激活时读
       * 当下状态）。失败沉默回退 CPU，不占任何设置键；重试按 provider 生命周期有界（见下）。
       * SnowFX 5.2（生命周期审计）：实例归本 provider 所有，dispose 必须释放（此前整条链路没有调过
       * gpuMpm.dispose——每次主题切换都留下一个独占 GPU 设备）；卸载后不再建、probe 迟到也不进自检。 */
      var gpuMpm = null, gpuDisposed = false;
      function ensureGpuMpm() {
        if (gpuDisposed) return null;
        if (typeof zuGpuMpmCreate !== "function") return gpuMpm;
        if (!gpuMpm) {
          gpuMpm = zuGpuMpmCreate({ onState: function () { } });
          /* SnowFX 5.2（第三轮审查）：有界重试在生产里靠 provider 的生命周期达成——每次整组重挂都是新 provider、
           * 新管理器、新的一次探测；探测失败（回到 idle）后同一 provider 内不再自动重试，等下一次重挂。 */
          var mine = gpuMpm;
          mine.probe().then(function (state) {
            if (state !== "probed" || gpuDisposed || mine !== gpuMpm) return null;
            return mine.selfTest(function (o) { return zuMpmCreateSolver(o); });
          }).catch(function () { /* 有界失败已由工厂记账；运行时回退 CPU */ });
        }
        return gpuMpm;
      }
      return {
        prepare: function (ctx, candidate, signal) {
          if (signal.aborted || !zuSnowSettingsContract().validateSettings(candidate)) throw new Error("invalid settings");
          settings = JSON.parse(JSON.stringify(candidate));
        },
        mount: function (ctx) {
          if (!settings || ctx.signal.aborted || !ctx.host || typeof ctx.revoke !== "function" ||
              typeof opts.isCurrent !== "function" || opts.isCurrent(ctx.generation) !== true) throw new Error("stale host");
          var host = ctx.host;
          /* 静态画面：预算受限（慢帧降级后的冷却重挂）、节能模式，或系统「减少动态效果」（SnowFX v2 · I03，
           * V1 曾忽略）——不再有自主运动、不占交互通道。减少动态效果下 GPU 场景保留首帧（冻结），
           * 其余两种走 Canvas2D 静态一帧（既有路径）。 */
          var still = host.budgetLimited === true || ctx.runtime.quality === "eco" || host.reduceMotion === true;
          frozenMotion = host.reduceMotion === true && ctx.runtime.quality !== "eco";
          /* W4·A04（IF-v2 §G）：snowDetail 渲染档随挂载下发（A03 加键；缺键＝legacy＝现行表现）。
           * 渲染档只影响表现层；设置变更本就整组重挂，无需热切换通道。 */
          var snowDetail = settings && (settings.snowDetail === "rich" || settings.snowDetail === "simple") ? settings.snowDetail : "legacy";
          var themeHost = Object.assign({}, host, { reduceMotion: still });
          var surfaces = mapSurfaces(host);
          /* 3.0：迁移过来的模拟只认它认得的状态版本；不认得（未来布局）就当没有、从零建，绝不拿错版状态硬套。 */
          simulation = ctx.geometryState && ctx.geometryState.stateVersion === 2 ? ctx.geometryState : null;   /* SnowFX 5.2 R2：模拟布局 v2（旧 v1 不迁移、从零建） */
          /* SnowFX 5.2（第三轮审查追查）：几何被保留的重挂（失焦／缩放／滚动／宿主结构变化）里模拟对象跨 provider 存活，
           * 但 GPU 管理器归 provider 所有——旧 provider 卸载时已把它连同设备释放，保留的模拟还攥着那个死管理器，
           * 此后整个会话静默退回 CPU。这里把本 provider 的新管理器交给保留下来的模拟（新模拟在下面建时自带）。 */
          if (simulation && typeof simulation.setGpu === "function") simulation.setGpu(ensureGpuMpm());
          /* SnowFX 5.2 R4.2（P1-02 · 8.3「尽量保留符合契约的几何与积雪状态」）：主题重挂（慢帧降级的静态重挂与恢复、pagehide、GPU
             受控回退、改设置）都带着同一份几何进来——保留的模拟已经在这份几何上就不再走 setGeometry 的迁移（同几何迁移不是空操作：
             在途雪花、雪檐、铲斗内实持质量会被结算离场，重排后的容量还会削掉几列，实测一次重挂损失约 1% 质量、单列最多 7.8px），
             在途的雪、雪檐、铲车、伙伴、车辙原样保留；几何真的变了（以及没有 hasGeometry 的旧模拟）照常迁移。 */
          if (simulation && !(typeof simulation.hasGeometry === "function" && simulation.hasGeometry(surfaces, host.viewport, host.snowViewport || null)) &&
              !simulation.setGeometry(surfaces, host.viewport, host.snowViewport || null)) throw new Error("invalid geometry");
          if (simulation && !simulation.setSnowToggles({ ledgeSnow: settings.dockSnow !== false, dockSnow: settings.windowSnow !== false, cornerSnow: settings.cornerSnow !== false })) throw new Error("snow toggles unavailable");
          if (!simulation) {
            simulation = zuSnowCreateSimulation({ width: host.viewport.width, height: host.viewport.height,
              onMetric: opts.statistics ? opts.statistics.record : null,
              /* SnowFX v2（I03「先核实窗口与 Dock 在插件中的语义」）：模拟里的 ledge＝ZCode 的 Dock（输入卡片顶沿），
               * 非 ledge 的地面面＝本窗口安全区域。所以设置面板的「Dock 积雪」管输入卡片顶沿、「窗口积雪」
               * 管窗口地面——V1 把两项接反了（关「Dock 积雪」停的是窗口地面）。 */
              maxDepth: settings.maxPileDepth, scope: settings.scope, ledgeSnow: settings.dockSnow !== false,
              dockSnow: settings.windowSnow !== false, cornerSnow: settings.cornerSnow !== false,
              snowViewport: host.snowViewport || null,
              surfaces: surfaces, rng: opts.rng, buddies: true,
              gpu: ensureGpuMpm(),
              /* SnowFX 4.1 · F11：雪体按质量-密度建模（压实不丢雪、脚印、风蚀再沉积）。物理与渲染解耦——画质档位不影响同一模拟输入下的积雪速率。 */
              snowBody: true });
            /* SnowFX 5.2（首次挂载不规划雪丘）：两侧雪丘的空间规划与赠种只在 setGeometry 里做，而新建模拟走的是
             * 「构造＋首份快照」这条路、从不调它——丘要等到第一次几何变化（窗口尺寸／布局）才出现，布局稳定时永远没有。
             * 新建后立即按同一份几何走一遍 setGeometry（空搬运），丘与首帧同时落地。
             * SnowFX 5.2 R4.2：这一句只属于新建模拟——旧写法没有花括号、缩进骗人，保留的模拟每次重挂也会再走一遍这里
             * （连同上面的那次，一次重挂迁移两遍，在途质量被结算两次）。 */
            if (!simulation.setGeometry(surfaces, host.viewport, host.snowViewport || null)) throw new Error("invalid geometry");
          }
          if (opts.statistics) ctx.scope.defer(function () { opts.statistics.flush(); });
          if (!simulation.configure({ density: settings.density, flakeSize: settings.flakeSize, wind: settings.wind, busy: host.busy !== false })) throw new Error("simulation unavailable");
          lastPhysicalFields = physicalFields(host);
          lastCapSig = capabilitySignature(host);
          lastBusy = host.busy !== false;
          currentHost = themeHost;
          pushQuietZones(host);
          if (!simulation.setAccumulationEnabled(settings.accumulation)) throw new Error("accumulation unavailable");
          simulation.setSnowballsEnabled(settings.snowballs);
          simulation.setSnowmenEnabled(settings.snowmen);
          /* SnowTale panel: per-buddy counts (0-3 each), blizzard burst, sleigh bell. */
          if (typeof simulation.setBuddyCounts === "function") simulation.setBuddyCounts(settings);
          if (typeof simulation.setBlizzard === "function") simulation.setBlizzard(settings.blizzard === true);
          if (!simulation.configurePlow({ autoClear: settings.autoClear, intervalMin: settings.sweepIntervalMin,
            speed: settings.plowSpeed, style: settings.plowStyle })) throw new Error("plow unavailable");
          if (!simulation.configureTrees({ enabled: settings.trees, placement: settings.treePlacement, gifts: settings.gifts })) throw new Error("trees unavailable");
          if (!simulation.configureSleigh({ enabled: settings.sleigh, autoRelease: settings.sleighRelease !== false, intervalMin: settings.sleighIntervalMin, santa: settings.santa })) throw new Error("sleigh unavailable");
          if (!simulation.configureMeteors(settings.meteors)) throw new Error("meteors unavailable");
          if (!ctx.geometryState) simulation.seedStatic();
          /* 静态画面先预滚 60 秒降雪（不记账），首帧即成型雪景；几何被保留的重挂不重复预滚。 */
          if (still && !ctx.geometryState && typeof simulation.preRoll === "function") simulation.preRoll(60);
          /* Preferred path: the FX package (PixiJS v8 / WebGL2), loaded as a content-addressed dependency.
           * The Canvas2D renderer below stays the fallback for eco and for hosts without WebGL2,
           * so the scene never goes dark; there is no lazy engine fetch any more. */
          var engineRendererArgs = function () {
            return { document: opts.document, window: opts.window, root: opts.root, scope: ctx.scope,
              quality: ctx.runtime.quality, simulation: simulation, res: opts.res || null,
              snowDetail: snowDetail, wakes: opts.wakes || null, wakesBackends: opts.wakesBackends || null,
              onFirstFrame: signalFirstFrame,
              isCurrent: function () { return !ctx.signal.aborted && opts.isCurrent(ctx.generation) === true; },
              /* SnowFX 4.1 · 审查 A P1-3：风声接线——GPU 场景每帧回的归一风强驱动 AudioBus 的循环风声（bell 关＝无总线＝不接）。 */
              onWind: bell && typeof bell.setWind === "function" ? function (level) { bell.setWind(level); } : null,
              onPlow: function () { if (bell && typeof bell.play === "function") { try { bell.play("plow"); } catch (e) { } } },
              onFault: function (reason) {
                if (reason === "budget_long_frame") ctx.degrade(reason);
                else ctx.revoke(reason);
                try { if (typeof opts.onFault === "function") opts.onFault(reason); } catch (e) { }
              } };
          };
          /* Async takeover, atomic at commit: the candidate always mounts the FRESHEST verified
           * host (R06 — the mount-time snapshot can be stale by the time Application.init
           * resolves), and only swaps in while this run still owns the document generation.
           * If the run was suspended (modal covered) in the meantime, the new owner inherits
           * the parked visual state instead of animating under the dialog. The interim
           * Canvas2D keeps serving until the exact microtask frame of the swap. */
          function armPixi(candidateHost) {
            if (typeof zuThemeCreateEngineRenderer !== "function") return null;
            var pendingPixi = zuThemeCreateEngineRenderer(engineRendererArgs());
            if (!pendingPixi) return null;
            pendingPixi.__zuMountedHost = candidateHost;   /* 记录候选实际挂载的快照（C1） */
            Promise.resolve().then(function () { return pendingPixi.mount(candidateHost); }).then(function (ok) {
              if (!ok || ctx.signal.aborted || opts.isCurrent(ctx.generation) !== true || !renderer || renderer.kind === "pixi") { pendingPixi.dispose(); return; }
              var old = renderer;
              renderer = pendingPixi;
              try { old.dispose(); } catch (e) { }
              if (suspended) { try { pendingPixi.suspend(); } catch (e) { } }
              /* C1：挂载期间宿主可能已热迁移（硬区/视口/外观）——提交时把最新 verified 快照同步进场景，
               * 不让接管携带发起时的旧 revision。 */
              if (currentHost && currentHost !== pendingPixi.__zuMountedHost && typeof pendingPixi.updateHost === "function") {
                try { pendingPixi.updateHost(currentHost); } catch (e) { }
              }
              /* 减少动态效果：GPU 场景接管后立刻冻结（停在它自己的第一帧上，不出现一段动画）。 */
              if (frozenMotion && typeof pendingPixi.freeze === "function") { try { pendingPixi.freeze(); } catch (e) { } }
              /* The interim Canvas2D canvas can outlive a remount race; never leave two
               * stacked theme canvases. Keep exactly one live canvas per owned layer. */
              try {
                var live = pendingPixi.canvas;
                Array.prototype.slice.call(opts.root.querySelectorAll("canvas[data-zu-theme-canvas]")).forEach(function (node) {
                  if (node !== live && node.parentNode) node.parentNode.removeChild(node);
                });
              } catch (e) { }
            }).catch(function () { pendingPixi.dispose(); });
            return pendingPixi;
          }
          var pixi = armPixi(themeHost);
          if (!renderer) {
          renderer = zuThemeCreateRenderer({ document: opts.document, window: opts.window, root: opts.root, scope: ctx.scope,
            simulation: simulation, quality: ctx.runtime.quality, now: opts.now, res: opts.res || null,
            snowDetail: snowDetail, wakes: opts.wakes || null, wakesBackends: opts.wakesBackends || null,
            onFirstFrame: signalFirstFrame,
            isCurrent: function () { return !ctx.signal.aborted && opts.isCurrent(ctx.generation) === true; },
            onFault: function (reason) {
              if (reason === "budget_long_frame") ctx.degrade(reason);
              else ctx.revoke(reason);
              try { if (typeof opts.onFault === "function") opts.onFault(reason); } catch (e) { }
            } });
          }
          if (!renderer.mount(themeHost) || ctx.signal.aborted) throw new Error("renderer unavailable");
          var capabilities = Array.isArray(host.capabilities) ? host.capabilities : [];
          if (opts.enableInteraction === true && !still) {
            if (typeof zuSnowCreateInput !== "function") throw new Error("interaction unavailable");
            ctx.scope.defer(stopInput);
            if (settings.bell && capabilities.indexOf("audio") >= 0 && typeof opts.window.AudioContext === "function") {
              bell = zuSnowCreateBell(opts.window, function () {
                return !ctx.signal.aborted && opts.isCurrent(ctx.generation) === true && opts.document.visibilityState === "visible";
              }, opts.res || null, opts.wakes || null);
              /* R2 零自唤醒（03-ZERO-WAKE §1）：隐藏即停音频——常驻风声循环源在 hidden 后必须停，
               * 不靠下一帧 onWind（帧已经停了，没有下一帧）。pause 保留上下文：恢复不要求新手势；
               * 风声只在恢复后下一帧风强 >0.02 时重建（不续期）。监听随 scope.defer 统一拆除。 */
              if (typeof opts.document.addEventListener === "function") {
                var onAudioVisibility = function () {
                  if (bell && opts.document.visibilityState !== "visible") { try { bell.pause(); } catch (e) { } }
                };
                opts.document.addEventListener("visibilitychange", onAudioVisibility);
                if (ctx.scope && typeof ctx.scope.defer === "function") {
                  ctx.scope.defer(function () {
                    try { opts.document.removeEventListener("visibilitychange", onAudioVisibility); } catch (e) { }
                  });
                }
              }
            }
            /* SnowFX 4.1 · F14：堆雪人那一声走 AudioBus 的雪球音（没有 play 的旧桩回退 ring）。 */
            if (typeof simulation.setBell === "function") simulation.setBell(settings.bell === true, bell ? function () { if (!(typeof bell.play === "function" && bell.play("snowball"))) bell.ring(); } : null,
              bell && typeof bell.ringSanta === "function" ? function () { bell.ringSanta(); } : null);
            interaction = zuSnowCreateInput({ document: opts.document, window: opts.window, root: opts.root,
              sceneLabels: opts.sceneLabels, sleigh: settings.sleigh, res: opts.res || null,
              bell: bell, snowballs: settings.snowballs, snowmen: settings.snowmen, stackLabel: opts.stackLabel,
              /* SnowFX 4.1 · F12：鼠标扫风是独立开关（schema 1.1.1 起默认开）；输入框上也照采。 */
              pointerWind: settings.pointerWindEnabled === true,
              simulation: simulation, surfaces: host.surfaces, label: opts.snowballLabel, subscribeInvalidation: opts.subscribeInteractionInvalidation,
              isCurrent: function () { return !ctx.signal.aborted && opts.isCurrent(ctx.generation) === true; } });
            if (!interaction.mount()) throw new Error("interaction unavailable");
          }
          /* SnowFX 4.1 · F7–F10：AI 联动是独立开关（schema 1.1.1 起默认开）。开＝把 Core 归一后的 ai 快照与离散事件转给模拟：
           * 速度只改天气目标（阵风强度、近层扰动），不动粒子预算；成功→一次克制庆祝（30s 冷却），失败→轻反馈（10s），
           * 发送→一小撮有界雪屑；未知／过期速度回中性。关＝一个字节都不转发。 */
          if (settings.aiWeatherEnabled === true && typeof simulation.setAiEnabled === "function") {
            simulation.setAiEnabled(true);
            if (typeof opts.subscribeAi === "function") {
              var unsubscribeAi = opts.subscribeAi(function (ai, kind) {
                if (!simulation) return;
                /* ai === null（Core 撤回）也要转给模拟：setAiState(null) 把阶段与速度目标复位到中性。 */
                try { if (kind) simulation.onSceneEvent(kind); else if (ai !== undefined && ai !== false) simulation.setAiState(ai); } catch (e) { }
              });
              ctx.scope.defer(unsubscribeAi);
            }
          }
        },
        geometryState: function () { return simulation; },
        /* Host-only mutation: split by revision. Reading/hard zones and appearance updates are
         * pure visual pushes; a real physical change (surface rects/ids/epoch, viewport) is the
         * only thing that migrates piles — text-flow updates can no longer reset the plow /
         * sleigh / meteor clocks or the height fields. A failed physical migration returns
         * false so the runtime tears down and remounts (never publishes a half-updated state). */
        updateHost: function (nextHost) {
          if (!nextHost || !simulation || !renderer) return false;
          var cap = capabilitySignature(nextHost);
          /* W2·A04：物理变化判定带 2px 迟滞（physicalFields／fieldsWithinTolerance，见上）——
             抖动吸收时基线保持不动；真实换代才把新几何记为基线。 */
          var fields = physicalFields(nextHost);
          if (!(lastPhysicalFields !== null && fieldsWithinTolerance(fields, lastPhysicalFields))) {
            if (!simulation.setGeometry(mapSurfaces(nextHost), nextHost.viewport, nextHost.snowViewport || null)) return false;
            lastPhysicalFields = fields; lastCapSig = cap;
          } else if (cap !== lastCapSig) {
            /* Same rects, new capability: refresh the permissions in place (no pile rebuild, plow / sleigh untouched).
             * Anything the in-place path cannot express falls through to a real geometry migration. */
            if (!(typeof simulation.setSurfaceAllowed === "function" && simulation.setSurfaceAllowed(mapSurfaces(nextHost))) &&
                !simulation.setGeometry(mapSurfaces(nextHost), nextHost.viewport, nextHost.snowViewport || null)) return false;
            lastCapSig = cap;
          }
          var busy = nextHost.busy !== false;
          if (busy !== lastBusy) {
            lastBusy = busy;
            /* R07: a busy flip must reach the physics budgets (÷3 particle ceiling, auto
             * sleigh/meteor pause). Debounced 250ms so turn-boundary flapping does not yank
             * the density back and forth; the last state wins and configure() is idempotent.
             * configure() validates the full quartet, so density/flakeSize/wind ride along. */
            if (busyTimer !== null) { try { opts.window.clearTimeout(busyTimer); } catch (e) { } }
            busyTimer = opts.window.setTimeout(function () {
              busyTimer = null;
              if (simulation && settings) {
                try { simulation.configure({ density: settings.density, flakeSize: settings.flakeSize, wind: settings.wind, busy: busy }); }
                catch (e) { /* a configure failure resurfaces on the next host update */ }
              }
            }, 250);
          }
          /* reduceMotion／budgetLimited 的翻转走运行时整组重配（见 03-runtime hostOnlyChange），热迁移时原样透传。 */
          currentHost = Object.assign({}, nextHost);
          pushQuietZones(nextHost);
          /* C4：后端拒绝（返回 false）时不得谎报成功——受控降级路径由调用方接手。 */
          var visualOk = true;
          if (typeof renderer.updateHost === "function") visualOk = renderer.updateHost(currentHost) !== false;
          else if (typeof renderer.setAppearance === "function") visualOk = renderer.setAppearance(nextHost.appearance) !== false;
          if (interaction && typeof interaction.updateSurfaces === "function") interaction.updateSurfaces(nextHost.surfaces);
          return visualOk;
        },
        diagnostics: function () {
          if (!renderer) return null;
          var budget = renderer.diagnostics();
          budget.armedHandles = interaction ? interaction.armedHandles() : 0;
          budget.protectedTruncated = currentHost ? currentHost.protectedTruncated === true : null;
          return budget;
        },
        suspendInteraction: stopInput,
        /* Covered (Popover/Tooltip/dialog): hide without disposing. Keeps height fields, flakes,
         * buddies and the Pixi application alive so uncovering resumes with no blink. */
        suspend: function () {
          suspended = true;
          if (interaction && typeof interaction.suspend === "function") interaction.suspend();
          if (renderer && typeof renderer.suspend === "function") return renderer.suspend() !== false;
          if (renderer && typeof renderer.park === "function") { renderer.park("covered"); return true; }
          return false;
        },
        resume: function () {
          suspended = false;
          /* C4：后端拒绝恢复时如实返回 false（调用方进入受控降级），不谎报已恢复。 */
          var resumed = true;
          if (renderer && typeof renderer.resume === "function") resumed = renderer.resume() !== false;
          else if (renderer && typeof renderer.redraw === "function") resumed = renderer.redraw() !== false;
          if (interaction && typeof interaction.resume === "function") interaction.resume();
          return resumed;
        },
        dispose: function () {
          /* 释放顺序（SnowFX 5.2）：停输入 → 标记卸载（禁止新的 GPU 请求）→ 停动画并释放渲染资源 →
           * GPU 管理器整体释放（会话代际作废、在途回调失效、在册 runner 与缓冲、独占设备）→ 清引用。幂等。 */
          stopInput();
          gpuDisposed = true;
          if (busyTimer !== null) { try { opts.window.clearTimeout(busyTimer); } catch (e) { } busyTimer = null; }
          if (renderer) {
            var budget = typeof opts.onBudget === "function" ? renderer.diagnostics() : null;
            renderer.dispose();
            if (budget) opts.onBudget(budget);
          }
          if (gpuMpm) { try { gpuMpm.dispose(); } catch (e) { } gpuMpm = null; }
          renderer = null; settings = null; simulation = null;
        }
      };
    }
  };
}
