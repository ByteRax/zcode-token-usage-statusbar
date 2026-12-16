"use strict";
/* Theme configuration domain. The loader supplies the store, contract and
 * broadcast bridge; absent dependencies make this domain fail closed.
 * loadThemeEngine (Theme Engine 2.0) is an optional dep: an older boot layer
 * without it simply answers engine_load with unavailable. */
const { scope, deps: { themeStore, themeContract, deliverPluginRequest, broadcastTheme, loadThemeEngine } } = __zusageBind(module);

module.exports = { id: "theme", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    async function handleRequest(req, wc) {
      let result;
      try {
        if (!req || req.protocol !== 1) result = { ok: false, error: "protocol_mismatch" };
        else if (req.action === "theme-get") result = themeStore.get();
        else if (req.action === "theme-engine-load") {
          /* Renderer asks once when SnowTale activates without the lazy GPU runtime asset.
           * The loader owns every decision (fixed local path, verified host page, config
           * willingness); the renderer supplies no path, URL or script text. */
          result = typeof loadThemeEngine === "function" ? await loadThemeEngine(wc) : { ok: false, error: "unavailable" };
        }
        else if (req.action === "theme-stats-get") result = await themeStore.stats();
        else if (req.action === "theme-stats-add" && req.batch) result = await themeStore.stats(req.batch);
        else if (req.action === "theme-stats-clear" && req.confirmed === true) result = await themeStore.stats(null, true);
        else if (req.action === "theme-apply") {
          result = await themeStore.apply({ protocol: req.protocol, expectedRevision: req.expectedRevision, candidate: req.candidate });
          if (result.ok && result.changed) {
            try { await broadcastTheme(result.doc); } catch (e) { /* persistence remains authoritative */ }
          }
        } else result = { ok: false, error: "invalid_config" };
      } catch (e) { result = { ok: false, error: "io_error" }; }
      return deliverPluginRequest(wc, req && req.requestId, result);
    }
    return {
      activate() {},
      health() {
        try {
          const doc = themeContract.defaults();
          const valid = themeContract.validate(doc);
          doc.schemaVersion = 2;
          return valid && !themeContract.validate(doc) && typeof themeStore.get === "function" &&
            typeof themeStore.apply === "function" && typeof deliverPluginRequest === "function" && typeof broadcastTheme === "function"
            ? { ok: true } : { ok: false, detail: "theme wiring invalid" };
        } catch (e) { return { ok: false, detail: "theme wiring invalid" }; }
      },
      quiesce() { return scope.idle(); },
      api: { handleRequest },
    };
  },
};
