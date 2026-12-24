/* Theme foundation primitives. Factories have no effects until called. */
function zuThemeResourceScope() {
  var closed = false;
  var disposers = [];
  function dispose(fn) { try { fn(); } catch (e) { /* continue releasing owned resources */ } }
  function defer(fn) {
    if (typeof fn !== "function") throw new TypeError("disposer must be a function");
    if (closed) dispose(fn);
    else disposers.push(fn);
  }
  function close() {
    if (closed) return;
    closed = true;
    while (disposers.length) dispose(disposers.pop());
  }
  function child() {
    var scope = zuThemeResourceScope();
    defer(scope.close);
    return scope;
  }
  return { defer: defer, child: child, close: close };
}

function zuThemeLeaseBroker() {
  var owners = Object.create(null);
  function acquire(channel, owner, generation) {
    if (typeof channel !== "string" || !channel || typeof owner !== "string" || !owner ||
        !Number.isSafeInteger(generation) || generation < 0) return { ok: false, reason: "invalid_request" };
    if (owners[channel]) return { ok: false, reason: "lease_busy" };
    var token = Object.freeze({ channel: channel, owner: owner, generation: generation });
    owners[channel] = token;
    return { ok: true, token: token };
  }
  function release(token) {
    if (!token || owners[token.channel] !== token) return false;
    delete owners[token.channel];
    return true;
  }
  return { acquire: acquire, release: release };
}

/* Per-instance resource accounting for window.__raxThemeDiag (T24 leak sampling). Every
 * acquire/release site inside the pack reports through one counter; dispose must return
 * every bucket to zero. Optional everywhere: fixtures without a counter keep working. */
function zuThemeResCounter() {
  var buckets = Object.create(null);
  function add(key, n) { buckets[key] = (buckets[key] || 0) + n; if (buckets[key] < 0) buckets[key] = 0; }
  function set(key, n) { buckets[key] = n < 0 ? 0 : n; }
  function get(key) { return buckets[key] || 0; }
  function all() {
    var out = {};
    Object.keys(buckets).forEach(function (key) { out[key] = buckets[key]; });
    return out;
  }
  return { add: add, set: set, get: get, all: all };
}

/* Manifests are data, never executable extension packages. */
function zuThemeRegistry() {
  var entries = Object.create(null), frozen = false;
  var keys = ["schemaVersion", "id", "version", "engineApi", "name", "supportedHosts", "channels", "capabilities", "requiresPet", "network", "settingsKey", "assets"];
  var hosts = ["zcode", "native-any", "fixture"];
  var channels = ["foreground", "interaction", "palette", "wallpaper", "material", "component", "motion"];
  function exact(o, names) {
    return o && typeof o === "object" && !Array.isArray(o) &&
      Object.keys(o).length === names.length && names.every(function (k) { return Object.prototype.hasOwnProperty.call(o, k); });
  }
  function uniqueStrings(a, max, check) {
    return Array.isArray(a) && a.length <= max && a.every(check) && new Set(a).size === a.length;
  }
  function id(s) { return typeof s === "string" && /^[a-z][a-z0-9.-]{1,63}$/.test(s); }
  function valid(m) {
    if (!exact(m, keys) || m.schemaVersion !== 1 || m.engineApi !== 1 || !id(m.id) ||
        typeof m.version !== "string" || !/^\d+\.\d+\.\d+$/.test(m.version) ||
        m.requiresPet !== false || m.network !== false ||
        !(m.settingsKey === null || typeof m.settingsKey === "string")) return false;
    if (!exact(m.name, ["zh", "en"]) || typeof m.name.zh !== "string" || !m.name.zh.length || m.name.zh.length > 40 ||
        typeof m.name.en !== "string" || !m.name.en.length || m.name.en.length > 64) return false;
    if (!uniqueStrings(m.supportedHosts, hosts.length, function (v) { return hosts.indexOf(v) >= 0; }) || !m.supportedHosts.length ||
        !uniqueStrings(m.channels, channels.length, function (v) { return channels.indexOf(v) >= 0; }) ||
        !uniqueStrings(m.capabilities, 16, function (v) { return typeof v === "string" && /^[a-z][a-z0-9-]{0,39}$/.test(v); })) return false;
    return Array.isArray(m.assets) && m.assets.length <= 32 && m.assets.every(function (a) {
      return exact(a, ["id", "relativePath", "sha256"]) && typeof a.id === "string" && /^[a-z][a-z0-9.-]{0,63}$/.test(a.id) &&
        typeof a.relativePath === "string" && a.relativePath.length <= 160 &&
        /^[A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+)*$/.test(a.relativePath) &&
        typeof a.sha256 === "string" && /^[0-9a-f]{64}$/.test(a.sha256);
    });
  }
  function deepFreeze(o) {
    if (o && typeof o === "object") { Object.keys(o).forEach(function (k) { deepFreeze(o[k]); }); Object.freeze(o); }
    return o;
  }
  function register(provider) {
    if (frozen) return { ok: false, reason: "registry_frozen" };
    if (!provider || typeof provider.validateSettings !== "function" || typeof provider.create !== "function") return { ok: false, reason: "invalid_provider" };
    var m, optional;
    try {
      if (!valid(provider.manifest)) return { ok: false, reason: "invalid_manifest" };
      m = JSON.parse(JSON.stringify(provider.manifest));
      optional = provider.optionalCapabilities === undefined ? [] : provider.optionalCapabilities;
      if (!uniqueStrings(optional, 16, function (name) { return m.capabilities.indexOf(name) >= 0; })) return { ok: false, reason: "invalid_provider" };
      optional = optional.slice();
    } catch (e) { return { ok: false, reason: "invalid_manifest" }; }
    if (!valid(m)) return { ok: false, reason: "invalid_manifest" };
    if (entries[m.id]) return { ok: false, reason: "duplicate_id" };
    /* rebuildKeys（3.0）：改了这些设置键时场景状态不能原位套用（它们只在构造时生效），运行时改为从零重建；其余设置变化照常迁移。 */
    if (provider.rebuildKeys !== undefined && !uniqueStrings(provider.rebuildKeys, 32, function (name) { return typeof name === "string"; })) return { ok: false, reason: "invalid_provider" };
    entries[m.id] = Object.freeze({ manifest: deepFreeze(m), optionalCapabilities: Object.freeze(optional), validateSettings: provider.validateSettings, create: provider.create,
      rebuildKeys: Object.freeze(provider.rebuildKeys === undefined ? [] : provider.rebuildKeys.slice()) });
    return { ok: true };
  }
  function resolve(id, host) {
    var entry = typeof id === "string" ? entries[id] : null;
    if (!entry) return { ok: false, reason: "unknown_theme" };
    if (!host || typeof host.hostId !== "string" || !host.hostId ||
        (entry.manifest.supportedHosts.indexOf(host.hostId) < 0 && entry.manifest.supportedHosts.indexOf("native-any") < 0)) return { ok: false, reason: "unsupported_host" };
    if (!Array.isArray(host.capabilities) || !entry.manifest.capabilities.every(function (cap) {
      return host.capabilities.indexOf(cap) >= 0 || entry.optionalCapabilities.indexOf(cap) >= 0;
    })) return { ok: false, reason: "unsupported_capability" };
    if (!Array.isArray(host.channels) || !entry.manifest.channels.every(function (channel) { return host.channels.indexOf(channel) >= 0; })) return { ok: false, reason: "unsupported_channel" };
    return { ok: true, provider: entry };
  }
  return { register: register, resolve: resolve, freeze: function () { frozen = true; } };
}
