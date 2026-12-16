/* Built-in composition under construction; registration is owned by the host integration. */
function zuThemeSnowProvider(opts) {
  return {
    manifest: {
      schemaVersion: 1, version: "1.0.0", engineApi: 1, requiresPet: false, network: false, assets: [],
      id: "builtin.snowtale", name: { zh: "SnowTale · 冬日物语", en: "SnowTale" }, supportedHosts: ["zcode"],
      channels: ["foreground", "interaction"], capabilities: ["particles", "accumulation", "snowballs", "snowmen", "plow", "trees", "sleigh", "gifts", "meteors", "sound"],
      settingsKey: "builtin.snowtale"
    },
    optionalCapabilities: ["sound"],
    validateSettings: function (settings) { return zuThemeConfigContract().validateSettings(settings); },
    create: function () {
      var simulation = null;
      var settings = null, renderer = null, interaction = null, bell = null, previewScene = null;
      /* Physical vs non-physical host revisions (contract 03 §4): a signature over the load-bearing
       * geometry only. Reading zones / hard zones / busy / appearance move through updateHost()
       * without rebuilding piles or resetting plow/sleigh/meteor state; only a real physical
       * change reaches simulation.setGeometry(). */
      var lastPhysicalSig = null, lastBusy = null, currentHost = null, suspended = false, engineRequested = false, busyTimer = null;
      function physicalSignature(host) {
        return JSON.stringify([host.viewport, host.snowViewport || null, (host.surfaces || []).map(function (surface) {
          return [surface.id, surface.epoch, surface.rect, surface.role || null, surface.paneKey || null, surface.raised || null,
            surface.radii || null, surface.occluders || null, surface.supportSpan || null, surface.maxDepth || null];
        })]);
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
      return {
        prepare: function (ctx, candidate, signal) {
          if (signal.aborted || !zuThemeConfigContract().validateSettings(candidate)) throw new Error("invalid settings");
          settings = JSON.parse(JSON.stringify(candidate));
        },
        mount: function (ctx) {
          if (!settings || ctx.signal.aborted || !ctx.host || typeof ctx.revoke !== "function" ||
              typeof opts.isCurrent !== "function" || opts.isCurrent(ctx.generation) !== true) throw new Error("stale host");
          var host = ctx.host;
          var still = host.budgetLimited === true || ctx.runtime.quality === "eco";
          var themeHost = Object.assign({}, host, { reduceMotion: still });
          var surfaces = mapSurfaces(host);
          simulation = ctx.geometryState;
          if (simulation && !simulation.setGeometry(surfaces, host.viewport, host.snowViewport || null)) throw new Error("invalid geometry");
          if (!simulation) simulation = zuSnowCreateSimulation({ width: host.viewport.width, height: host.viewport.height,
            onMetric: !opts.preview && opts.statistics ? opts.statistics.record : null,
            maxDepth: settings.maxPileDepth, scope: settings.scope, ledgeSnow: settings.windowSnow !== false,
            dockSnow: settings.dockSnow !== false, cornerSnow: settings.cornerSnow !== false,
            snowViewport: host.snowViewport || null,
            surfaces: surfaces, rng: opts.rng, preview: opts.preview === true, buddies: opts.preview !== true });
          if (!opts.preview && opts.statistics) ctx.scope.defer(function () { opts.statistics.flush(); });
          if (!simulation.configure({ density: settings.density, flakeSize: settings.flakeSize, wind: settings.wind, busy: host.busy !== false })) throw new Error("simulation unavailable");
          lastPhysicalSig = physicalSignature(host);
          lastBusy = host.busy !== false;
          currentHost = themeHost;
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
          /* Preferred path: Theme FX Runtime (PixiJS v8 / WebGL2). The Canvas2D renderer below stays the
           * fallback for eco/preview and for hosts without WebGL2, so the scene never goes dark. */
          var engineRendererArgs = function () {
            return { document: opts.document, window: opts.window, root: opts.root, scope: ctx.scope,
              quality: ctx.runtime.quality, preview: opts.preview === true, simulation: simulation,
              isCurrent: function () { return !ctx.signal.aborted && opts.isCurrent(ctx.generation) === true; },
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
          if (!pixi && !opts.preview && ctx.runtime.quality !== "eco" && !engineRequested && typeof opts.requestThemeEngine === "function") {
            /* GPU runtime asset is injected lazily (native-cold runs never read or execute it).
             * Ask the main process once, bounded; Canvas2D keeps serving until it lands. */
            engineRequested = true;
            opts.requestThemeEngine(function (result) {
              if (!result || result.ok !== true || ctx.signal.aborted || opts.isCurrent(ctx.generation) !== true) return;
              if (renderer && renderer.kind === "pixi") return;
              armPixi(currentHost || themeHost);
            });
          }
          /* 2.1 R05：引擎热换的受控重建。主进程交付新引擎字节后在页面派发 loaded 事件；活跃 Pixi
           * 后端的 __zuEngineBuild 与事件 build 不同 → revoke 本轮（simulation 存 ctx.geometryState，
           * 积雪/铲车/雪橇状态跨重建保留），重挂经既有 Canvas2D→armPixi 原子接管；候选 mount 失败
           * 自动落 Canvas2D。禁止只重执行 IIFE 就宣称热更新完成（goal §32）——这里补的正是
           * 「活跃场景按明确契约切换」。 */
          if (opts.preview !== true && opts.window && typeof opts.window.addEventListener === "function") {
            /* A09-03＋R1a-03：合成 CustomEvent 可伪造 build 驱动 revoke→重挂循环——节流门必须
             * 跨重挂存活（模块级 ZU_THEME_ENGINE.lastSwapGate；mount 闭包局部量随 run 销毁归零，
             * 循环攻击实测 3-4ms 一拍）。10s 窗口内第二次事件直接忽略：有界滥用 1 次/10s，无永久锁。 */
            var onEngineLoaded = function (event) {
              if (ctx.signal.aborted || opts.isCurrent(ctx.generation) !== true) return;
              var build = event && event.detail && event.detail.build;
              if (typeof build !== "string" || !build) return;
              /* A08-01：直接 ≠ 比较——升级窗（v802→v805 首会话）旧引擎无 __build（空串），
               * 旧真值守卫被短路导致升级当次会话活跃场景不切换；空串 ≠ 新 build 应触发重建。 */
              if (renderer && renderer.kind === "pixi" && renderer.__zuEngineBuild !== build) {
                var nowMs = opts.now ? opts.now() : (typeof Date !== "undefined" ? Date.now() : 0);
                if (ZU_THEME_ENGINE.lastSwapGate && nowMs - ZU_THEME_ENGINE.lastSwapGate < 10000) {
                  /* R2-02：门吞掉的合法交付安排到期补比对（单 pending 定时器，防合成事件风暴
                   * 把补比对也刷成循环；真实双版本连续热换不受 10s 窗口误伤）。 */
                  if (!swapRetryTimer && typeof opts.window.setTimeout === "function") {
                    swapRetryTimer = opts.window.setTimeout(function () {
                      swapRetryTimer = null;
                      if (ctx.signal.aborted || opts.isCurrent(ctx.generation) !== true) return;
                      if (renderer && renderer.kind === "pixi" && renderer.__zuEngineBuild !== build) {
                        ZU_THEME_ENGINE.lastSwapGate = opts.now ? opts.now() : Date.now();
                        ctx.revoke("engine_hot_swap");
                      }
                    }, 10000 - (nowMs - ZU_THEME_ENGINE.lastSwapGate) + 50);
                  }
                  return;
                }
                ZU_THEME_ENGINE.lastSwapGate = nowMs;
                ctx.revoke("engine_hot_swap");
              }
            };
            var swapRetryTimer = null;
            opts.window.addEventListener("zusage-theme-engine-loaded", onEngineLoaded);
            ctx.scope.defer(function () {
              opts.window.removeEventListener("zusage-theme-engine-loaded", onEngineLoaded);
              if (swapRetryTimer !== null && typeof opts.window.clearTimeout === "function") { try { opts.window.clearTimeout(swapRetryTimer); } catch (e) { } swapRetryTimer = null; }
            });
            opts.window.addEventListener("zusage-theme-engine-loaded", onEngineLoaded);
            ctx.scope.defer(function () { opts.window.removeEventListener("zusage-theme-engine-loaded", onEngineLoaded); });
          }
          if (!renderer) {
          renderer = zuThemeCreateRenderer({ document: opts.document, window: opts.window, root: opts.root, scope: ctx.scope,
            simulation: simulation, quality: ctx.runtime.quality, now: opts.now, embedded: opts.preview === true,
            /* The preview surface is a miniature: trees and the sleigh must read at the same
             * relative size they have in the live workspace, not fill the thumbnail. */
            actorScale: opts.preview === true ? 0.5 : 1,
            isCurrent: function () { return !ctx.signal.aborted && opts.isCurrent(ctx.generation) === true; },
            onFault: function (reason) {
              if (reason === "budget_long_frame") ctx.degrade(reason);
              else ctx.revoke(reason);
              try { if (typeof opts.onFault === "function") opts.onFault(reason); } catch (e) { }
            } });
          }
          if (!renderer.mount(themeHost) || ctx.signal.aborted) throw new Error("renderer unavailable");
          if (opts.preview === true) previewScene = { simulation: simulation, width: host.viewport.width, signal: ctx.signal,
            still: still };
          var capabilities = Array.isArray(host.capabilities) ? host.capabilities : [];
          if (opts.enableInteraction === true && opts.preview !== true && !still) {
            if (typeof zuSnowCreateInput !== "function") throw new Error("interaction unavailable");
            ctx.scope.defer(stopInput);
            if (settings.bell && capabilities.indexOf("sound") >= 0 && typeof opts.window.AudioContext === "function") bell = zuSnowCreateBell(opts.window, function () {
              return !ctx.signal.aborted && opts.isCurrent(ctx.generation) === true && opts.document.visibilityState === "visible";
            });
            if (typeof simulation.setBell === "function") simulation.setBell(settings.bell === true, bell ? function () { bell.ring(); } : null,
              bell && typeof bell.ringSanta === "function" ? function () { bell.ringSanta(); } : null);
            interaction = zuSnowCreateInput({ document: opts.document, window: opts.window, root: opts.root,
              sceneLabels: opts.sceneLabels, sleigh: settings.sleigh,
              bell: bell, snowballs: settings.snowballs, snowmen: settings.snowmen, stackLabel: opts.stackLabel,
              simulation: simulation, surfaces: host.surfaces, label: opts.snowballLabel, subscribeInvalidation: opts.subscribeInteractionInvalidation,
              isCurrent: function () { return !ctx.signal.aborted && opts.isCurrent(ctx.generation) === true; } });
            if (!interaction.mount()) throw new Error("interaction unavailable");
          }
        },
        previewAppearance: function (value) {
          return !!previewScene && !previewScene.signal.aborted && renderer.setAppearance(value);
        },
        previewAction: function (action) {
          if (!previewScene || previewScene.signal.aborted || !renderer) return false;
          var scene = previewScene.simulation, accepted = false;
          if (action === "ball") accepted = scene.createBall(0, previewScene.width * (0.25 + scene.snapshot().balls.length / 24)) !== null;
          else if (action === "snowman") accepted = scene.spawnSnowmanNow ? scene.spawnSnowmanNow(0) : false;
          else if (action === "blizzard") accepted = scene.triggerBlizzard ? scene.triggerBlizzard() : false;
          else if (action === "tree-add") accepted = scene.addTree ? scene.addTree() : false;
          else if (action === "tree-clear") accepted = scene.clearTrees ? scene.clearTrees() : false;
          else if (action === "plow" && !previewScene.still) accepted = scene.requestPlow("manual", 0);
          else if (action === "sleigh" && !previewScene.still) accepted = scene.requestSleigh("manual", 0);
          return accepted && renderer.redraw();
        },
        geometryState: function () { return simulation; },
        /* Host-only mutation: split by revision. Reading/hard zones and appearance updates are
         * pure visual pushes; a real physical change (surface rects/ids/epoch, viewport) is the
         * only thing that migrates piles — text-flow updates can no longer reset the plow /
         * sleigh / meteor clocks or the height fields. A failed physical migration returns
         * false so the runtime tears down and remounts (never publishes a half-updated state). */
        updateHost: function (nextHost) {
          if (!nextHost || !simulation || !renderer) return false;
          var sig = physicalSignature(nextHost);
          if (sig !== lastPhysicalSig) {
            if (!simulation.setGeometry(mapSurfaces(nextHost), nextHost.viewport, nextHost.snowViewport || null)) return false;
            lastPhysicalSig = sig;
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
          currentHost = Object.assign({}, nextHost, { reduceMotion: nextHost.budgetLimited === true });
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
          previewScene = null; stopInput();
          if (busyTimer !== null) { try { opts.window.clearTimeout(busyTimer); } catch (e) { } busyTimer = null; }
          if (renderer) {
            var budget = !opts.preview && typeof opts.onBudget === "function" ? renderer.diagnostics() : null;
            renderer.dispose();
            if (budget) opts.onBudget(budget);
          }
          renderer = null; settings = null; simulation = null;
        }
      };
    }
  };
}
