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
          var pixi = null;
          if (typeof zuThemeCreateEngineRenderer === "function") {
            pixi = zuThemeCreateEngineRenderer({ document: opts.document, window: opts.window, root: opts.root, scope: ctx.scope,
              quality: ctx.runtime.quality, preview: opts.preview === true, simulation: simulation,
              isCurrent: function () { return !ctx.signal.aborted && opts.isCurrent(ctx.generation) === true; },
              onFault: function (reason) {
                if (reason === "budget_long_frame") ctx.degrade(reason);
                else ctx.revoke(reason);
                try { if (typeof opts.onFault === "function") opts.onFault(reason); } catch (e) { }
              } });
            if (pixi) {
              /* Pixi init is async (Application.init). Keep the Canvas2D renderer as the interim owner and
               * swap ownership once Pixi reports ready; on any failure the Canvas2D scene stays untouched. */
              var pendingPixi = pixi;
              pixi = null;
              Promise.resolve().then(function () { return pendingPixi.mount(themeHost); }).then(function (ok) {
                if (!ok || ctx.signal.aborted || opts.isCurrent(ctx.generation) !== true || !renderer || renderer.kind === "pixi") { pendingPixi.dispose(); return; }
                var old = renderer;
                renderer = pendingPixi;
                try { old.dispose(); } catch (e) { }
                /* The interim Canvas2D canvas can outlive a remount race; never leave two
                 * stacked theme canvases. Keep exactly one live canvas per owned layer. */
                try {
                  var live = pendingPixi.canvas;
                  Array.prototype.slice.call(opts.root.querySelectorAll("canvas[data-zu-theme-canvas]")).forEach(function (node) {
                    if (node !== live && node.parentNode) node.parentNode.removeChild(node);
                  });
                } catch (e) { }
              }).catch(function () { pendingPixi.dispose(); });
            }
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
        /* Host-only mutation (dialog/protected zone, surface rect): migrate geometry in place and
         * push the new host to the live scene. Never tears down the renderer, so snow survives. */
        updateHost: function (nextHost) {
          if (!nextHost || !simulation || !renderer) return false;
          if (!simulation.setGeometry(mapSurfaces(nextHost), nextHost.viewport, nextHost.snowViewport || null)) return false;
          var still = nextHost.budgetLimited === true;
          var themeHost = Object.assign({}, nextHost, { reduceMotion: still });
          if (typeof renderer.updateHost === "function") renderer.updateHost(themeHost);
          else if (typeof renderer.setAppearance === "function") renderer.setAppearance(nextHost.appearance);
          if (interaction && typeof interaction.updateSurfaces === "function") interaction.updateSurfaces(nextHost.surfaces);
          return true;
        },
        diagnostics: function () {
          if (!renderer) return null;
          var budget = renderer.diagnostics();
          budget.armedHandles = interaction ? interaction.armedHandles() : 0;
          return budget;
        },
        suspendInteraction: stopInput,
        /* Covered (Popover/Tooltip/dialog): hide without disposing. Keeps height fields, flakes,
         * buddies and the Pixi application alive so uncovering resumes with no blink. */
        suspend: function () {
          if (interaction && typeof interaction.suspend === "function") interaction.suspend();
          if (renderer && typeof renderer.suspend === "function") return renderer.suspend() !== false;
          if (renderer && typeof renderer.park === "function") { renderer.park("covered"); return true; }
          return false;
        },
        resume: function () {
          if (renderer && typeof renderer.resume === "function") renderer.resume();
          else if (renderer && typeof renderer.redraw === "function") renderer.redraw();
          if (interaction && typeof interaction.resume === "function") interaction.resume();
          return true;
        },
        dispose: function () {
          previewScene = null; stopInput();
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
