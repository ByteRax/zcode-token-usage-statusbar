/* A per-editor draft; the main-process snapshot remains the sole authority. */
function zuThemeCreateDraft(opts) {
  var client = opts.client, contract = opts.contract, open = false, epoch = 0, unsubscribe = null;
  var verified = null, baseRevision = -1, draft = null, conflict = false, pending = false, error = null, tab = "library", editVersion = 0;
  function clone(value) { return JSON.parse(JSON.stringify(value)); }
  function candidate(doc) { return { activeThemeId: doc.activeThemeId, runtime: clone(doc.runtime), packSettings: clone(doc.packSettings) }; }
  function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") {
      var result = Object.create(null);
      Object.keys(value).sort().forEach(function (key) { result[key] = canonical(value[key]); });
      return result;
    }
    return value;
  }
  function same(a, b) { return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b)); }
  var base = null;
  function rememberBase() { base = candidate(verified); baseRevision = verified.revision; }
  function mergeEdits(original, local, latest) {
    if (local && typeof local === "object" && !Array.isArray(local)) {
      Object.keys(local).forEach(function (key) { latest[key] = mergeEdits(original[key], local[key], latest[key]); });
      return latest;
    }
    return same(original, local) ? latest : local;
  }
  function preview(name, value) { try { if (typeof opts[name] === "function") opts[name](value); } catch (e) { } }
  function state() {
    if (!open) return { open: false };
    return { open: true, tab: tab, baseRevision: baseRevision, verified: clone(verified), draft: clone(draft),
      dirty: !same(draft, candidate(verified)), conflict: conflict, pending: pending, error: error };
  }
  var previewed = null;
  function notify() {
    if (open && tab === "custom" && !conflict) {
      if (!same(previewed, draft)) {
        previewed = clone(draft);
        preview("onPreviewDraft", clone(draft));
      }
    } else if (previewed) {
      previewed = null;
      if (open) preview("onPreviewPark");
    }
    try { if (typeof opts.onChange === "function") opts.onChange(state()); } catch (e) { }
  }
  function receive(doc) {
    if (!open || !contract.validate(doc) || (verified && doc.revision <= verified.revision)) return;
    var wasClean = !pending && !conflict && same(draft, candidate(verified));
    verified = clone(doc);
    if (!pending && wasClean) { rememberBase(); draft = candidate(verified); }
    else if (!pending) conflict = true;
    notify();
  }
  function begin() {
    if (open) return false;
    try {
      var initial = client.snapshot();
      if (!initial || !contract.validate(initial)) return false;
      verified = clone(initial); draft = candidate(verified); rememberBase();
      conflict = false; pending = false; error = null; tab = "library"; editVersion = 0; open = true; epoch++;
      unsubscribe = client.subscribe(receive);
      if (typeof unsubscribe !== "function") throw new Error("invalid subscription");
      var latest = client.snapshot();
      if (!latest || !contract.validate(latest)) throw new Error("snapshot unavailable");
      receive(latest);
      notify(); return true;
    } catch (e) { close(); return false; }
  }
  function update(value) {
    if (!open) return false;
    try {
      var request = { protocol: 1, expectedRevision: baseRevision, candidate: value };
      if (!contract.validateApply(request)) return false;
      draft = clone(value); editVersion++; error = null;
      notify(); return true;
    } catch (e) { return false; }
  }
  function setTab(value) {
    if (!open || ["library", "custom", "advanced"].indexOf(value) < 0) return false;
    tab = value;
    notify(); return true;
  }
  function rebase() {
    if (!open || pending || !conflict) return false;
    var merged = mergeEdits(base, draft, candidate(verified));
    if (!contract.validateApply({ protocol: 1, expectedRevision: verified.revision, candidate: merged })) return false;
    draft = merged; rememberBase(); conflict = false; error = null; notify(); return true;
  }
  function apply(done) {
    if (!open || pending || conflict) return false;
    var session = epoch, version = editVersion, submitted = clone(draft), expected = baseRevision;
    pending = true; error = null; notify();
    if (!open || session !== epoch) return false;
    try {
      client.apply(expected, submitted, function (result) {
        if (!open || session !== epoch) return;
        pending = false;
        try {
          var latest = client.snapshot();
          if (!latest || !contract.validate(latest)) throw new Error("snapshot unavailable");
          if (latest.revision >= verified.revision) verified = clone(latest);
          if (result && result.ok && (!result.doc || !contract.validate(result.doc))) {
            result = { ok: false, error: "invalid_config" };
          }
          if (result && result.ok && same(submitted, candidate(result.doc)) && same(submitted, candidate(verified))) {
            rememberBase(); conflict = false; error = null;
            if (version === editVersion) draft = candidate(verified);
          } else if (result && (result.error === "revision_conflict" || result.ok)) {
            conflict = true; error = "revision_conflict";
          } else {
            error = result && result.error || "unavailable";
            if (verified.revision > baseRevision) conflict = true;
          }
        } catch (e) {
          result = { ok: false, error: "unavailable" }; error = "unavailable";
          if (verified.revision > baseRevision) conflict = true;
        }
        notify();
        try { if (typeof done === "function") done(result); } catch (e) { }
      });
      return true;
    } catch (e) { pending = false; error = "unavailable"; notify(); return false; }
  }
  function close() {
    if (!open) return;
    open = false; epoch++;
    if (unsubscribe) { try { unsubscribe(); } catch (e) { } }
    unsubscribe = null; verified = null; base = null; draft = null; pending = false; conflict = false;
    preview("onPreviewDispose"); notify();
  }
  return { begin: begin, update: update, setTab: setTab, rebase: rebase, apply: apply, close: close, state: state };
}
