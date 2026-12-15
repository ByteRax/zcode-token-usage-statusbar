/* Production and live editor previews share the same PC4 foreground slot. */
var ZU_THEME_ENV_GUARD = { lease: null, revoke: null, covered: false, editorVisible: false };
// SnowTale buddy recipes (SnowScene+Buddies.swift) in source units: origin at the feet, y up.
// Part forms: e ellipse(x,y,w,h,ink,rot), c circle(x,y,r,ink), r rounded rect(x,y,w,h,radius,ink,rot),
// p filled path(ink,segments), s stroked path(ink,lineWidth,segments); segments: m move, l line, q quadratic(cx,cy,x,y).
var zuThemeWinterRows = { glm: "puppy", cat: "penguin", dragon: "reindeer", clawd: "gingerbread", whale: "polarBear", minicrab: "elf" };
var zuThemeWinterShapes = {
  puppy: { back: [["e", -13, 17, 9, 12, "S", 0.45]], feet: [["e", -6, 3, 8, 5, "S"], ["e", 6, 3, 8, 5, "F"]],
    body: [["e", -1, 10, 22, 17, "F"]], front: [["r", 2, 17, 17, 5, 2.5, "R"], ["r", -4, 13, 4.5, 9, 2, "G", 0.22]],
    paw: { at: [7, 11], parts: [["e", 3, -2, 8, 5.5, "F"]] },
    head: { at: [3, 24], parts: [["e", -10.5, 0, 7.5, 11, "W", 0.24], ["e", 10.5, 0, 7.5, 11, "W", -0.24], ["e", 0, 0, 22, 19, "F"],
      ["c", -3.5, -2.2, 2.4, "C"], ["c", 8.5, -2.2, 2.4, "C"], ["c", 0.2, 1.5, 1.5, "K"], ["c", 6.8, 1.5, 1.5, "K"], ["e", 4, -0.6, 3.4, 2.4, "K"],
      ["p", "R", ["m", -7, 8], ["q", -3, 19, -9, 20], ["q", 3, 16, 7, 8]], ["r", 0, 8, 17, 4.5, 2.2, "F"], ["c", -9.5, 20, 3.2, "F"]] } },
  penguin: { back: [], feet: [["e", -4, 2, 8, 4, "O"], ["e", 6, 2, 8, 4, "O"]],
    body: [["e", 0, 15, 24, 26, "N"], ["e", 2, 13, 16, 18, "F"]], front: [["r", 1, 22, 19, 4.5, 2.2, "R"], ["r", -4, 17, 4.5, 8, 1.8, "Y"]],
    paw: { at: [5, 15], parts: [["e", 5, -2, 7, 13, "N", -0.35]] },
    head: { at: [1, 29], parts: [["e", 0, 0, 20, 18, "N"], ["e", 2.5, -1.5, 15, 12, "F"], ["c", -1.5, -2.5, 2.1, "C"], ["c", 7.5, -2.5, 2.1, "C"],
      ["c", 0.5, 1, 1.4, "K"], ["c", 6.5, 1, 1.4, "K"], ["p", "O", ["m", 5, -0.8], ["l", 11.5, -2.2], ["l", 5, -3.8]], ["c", -9, 1, 4.2, "R"]] } },
  reindeer: { back: [["c", -11, 13, 4.2, "W"]], feet: [["e", -6, 3, 6, 6.5, "K"], ["e", 6, 3, 6, 6.5, "K"]],
    body: [["e", -1, 11, 23, 17, "B"], ["e", 1, 9, 13, 9, "W"]], front: [["r", 2, 18, 15, 4, 2, "G"], ["c", 7, 15.5, 3, "Y"]],
    paw: { at: [7, 10], parts: [["e", 3, -2, 6.5, 5.5, "B"]] },
    head: { at: [3, 25], parts: [["r", -5, 12, 2.8, 12, 1.4, "Y", 0.25], ["r", -7.5, 14, 2.2, 6, 1.1, "Y", 0.8], ["r", 5, 12, 2.8, 12, 1.4, "Y", -0.25], ["r", 7.5, 14, 2.2, 6, 1.1, "Y", -0.8],
      ["e", 0, 0, 20, 18, "B"], ["e", 5, -3, 12, 9, "W"], ["c", 0.5, 2, 1.5, "K"], ["c", 6.8, 2, 1.5, "K"], ["c", 9.5, -1.2, 3, "R"]] } },
  gingerbread: { back: [], feet: [["e", -5, 4, 8, 7, "B"], ["e", 5, 4, 8, 7, "B"]],
    body: [["e", 0, 12, 21, 19, "B"]], front: [["c", 2, 14, 2.2, "R"], ["c", 2, 8.5, 2.2, "G"], ["e", 2, 19, 10, 5, "G"], ["c", 2, 19, 2, "R"]],
    paw: { at: [8, 13], parts: [["e", 3, 0, 8, 5.5, "B"], ["r", 4.5, 0, 2.2, 5, 1, "F"]] },
    head: { at: [1, 27], parts: [["e", 0, 0, 20, 18, "B"], ["e", 0, 7.5, 14, 5, "F"], ["c", -2.5, -2, 2.1, "C"], ["c", 7.5, -2, 2.1, "C"],
      ["c", 0, 1.5, 1.5, "F"], ["c", 6, 1.5, 1.5, "F"], ["c", 0.4, 1.5, 0.8, "K"], ["c", 6.4, 1.5, 0.8, "K"],
      ["s", "F", 1.6, ["m", 0, -3.2], ["q", 3.2, -6.2, 6.5, -3.2]]] } },
  polarBear: { back: [["c", -11, 12, 4.5, "S"]], feet: [["e", -6, 3.5, 9, 6.5, "S"], ["e", 6, 3.5, 9, 6.5, "F"]],
    body: [["e", 0, 11, 24, 19, "F"]], front: [["r", 1, 19, 19, 5, 2.5, "R"], ["r", -4, 14, 4.5, 9, 2, "R", 0.18]],
    paw: { at: [8, 12], parts: [["e", 3, -1, 8, 6, "F"]] },
    head: { at: [2, 26], parts: [["c", -8.5, 7.5, 4.2, "F"], ["c", -8.5, 7.5, 2.2, "S"], ["c", 8.5, 7.5, 4.2, "F"], ["c", 8.5, 7.5, 2.2, "S"], ["e", 0, 0, 22, 19, "F"],
      ["e", 3.5, -2.2, 11, 8, "S"], ["c", -3.2, -2, 2.3, "C"], ["c", 8.5, -2, 2.3, "C"], ["c", 0.2, 1.6, 1.5, "K"], ["c", 6.8, 1.6, 1.5, "K"], ["e", 4.2, -0.8, 3.8, 2.8, "K"],
      ["p", "G", ["m", -7, 7], ["q", 0, 19, 7, 7]], ["r", 0, 7.2, 15, 3.8, 1.8, "Y"], ["c", 0, 15.5, 3.2, "F"]] } },
  elf: { back: [], feet: [["e", -4.5, 2.5, 8, 4.5, "B"], ["e", 5.5, 2.5, 8.5, 4.5, "B"]],
    body: [["p", "G", ["m", -10, 5], ["l", -7, 20], ["l", 7, 20], ["l", 10, 5]], ["r", 0, 11, 17, 3.2, 1, "K"], ["r", 1.5, 11, 4.5, 4.2, 0.8, "Y"]], front: [["e", 0, 19, 18, 6, "R"]],
    paw: { at: [7, 15], parts: [["e", 2, -1, 7.5, 4.5, "G"], ["c", 5.5, -1, 2.6, "R"]] },
    head: { at: [0.5, 27], parts: [["p", "W", ["m", -7, -1], ["l", -13.5, 3], ["l", -7, 3.5]], ["p", "W", ["m", 7, -1], ["l", 13.5, 3], ["l", 7, 3.5]], ["e", 0, 0, 18, 16.5, "W"],
      ["c", -2.8, -2, 2, "C"], ["c", 6.6, -2, 2, "C"], ["c", -0.6, 1.2, 1.4, "K"], ["c", 5, 1.2, 1.4, "K"], ["s", "K", 1.3, ["m", 0, -2.8], ["q", 2.5, -5.2, 5, -2.8]],
      ["p", "G", ["m", -8, 6], ["q", -2, 18, -10, 19], ["q", 4, 15, 8, 6]], ["r", 0, 6.5, 17, 4, 2, "R"], ["c", -10.5, 19, 2.7, "Y"]] } }
};
function zuThemeEnvOwnsSlot() { return !!ZU_THEME_ENV_GUARD.lease || ZU_THEME_ENV_GUARD.covered; }
function zuThemeEnvAcquire(owner, generation, revoke) {
  if (typeof owner !== "string" || !owner || typeof MY_GEN !== "number" || generation !== MY_GEN ||
      (typeof stale === "function" && stale())) return { ok: false, reason: "stale_generation" };
  if (typeof revoke !== "function") return { ok: false, reason: "invalid_request" };
  if (ZU_THEME_ENV_GUARD.covered && !(owner === "theme.preview" && ZU_THEME_ENV_GUARD.editorVisible)) return { ok: false, reason: "covered" };
  if (ZU_THEME_ENV_GUARD.lease) return { ok: false, reason: "lease_busy" };
  if (typeof PC4_ENV_FX_SLOT === "undefined" || !PC4_ENV_FX_SLOT) return { ok: false, reason: "unavailable" };
  var holder = PC4_ENV_FX_SLOT.holder;
  if (holder) {
    if (owner === "theme.preview") return { ok: false, reason: "lease_busy" };
    try {
      if (typeof zuMascotEnvFx === "undefined" || !zuMascotEnvFx || typeof zuMascotEnvFx.ownsSlot !== "function" ||
          !zuMascotEnvFx.ownsSlot() || typeof zuMascotEnvFxDispose !== "function") return { ok: false, reason: "lease_busy" };
    } catch (e) { return { ok: false, reason: "lease_busy" }; }
    try { zuMascotEnvFxDispose(); } catch (e) { return { ok: false, reason: "lease_busy" }; }
    if (PC4_ENV_FX_SLOT.holder) return { ok: false, reason: "lease_busy" };
  }
  var token = Object.freeze({ owner: owner, generation: generation });
  PC4_ENV_FX_SLOT.holder = token;
  ZU_THEME_ENV_GUARD.lease = token;
  ZU_THEME_ENV_GUARD.revoke = revoke;
  return { ok: true, token: token };
}
function zuThemeEnvRelease(token) {
  if (!token || ZU_THEME_ENV_GUARD.lease !== token) return false;
  ZU_THEME_ENV_GUARD.lease = null;
  ZU_THEME_ENV_GUARD.revoke = null;
  if (typeof PC4_ENV_FX_SLOT !== "undefined" && PC4_ENV_FX_SLOT && PC4_ENV_FX_SLOT.holder === token) PC4_ENV_FX_SLOT.holder = null;
  return true;
}
function zuThemeEnvSetCovered(generation, covered, editorVisible) {
  if (typeof MY_GEN !== "number" || generation !== MY_GEN || (typeof stale === "function" && stale()) || typeof covered !== "boolean") return false;
  ZU_THEME_ENV_GUARD.covered = covered;
  ZU_THEME_ENV_GUARD.editorVisible = covered && editorVisible === true;
  /* Covered (Popover/dialog/tooltip) only hides the scene: the theme keeps its lease and GPU
   * resources so uncovering resumes with no blink. Revoking here tore the Pixi app down on
   * every dialog open/close. The scene itself is suspended by the runtime's provider.suspend(). */
  try {
    if (covered && typeof PC4_ENV_FX_SLOT !== "undefined" && PC4_ENV_FX_SLOT && PC4_ENV_FX_SLOT.holder &&
        typeof zuMascotEnvFx !== "undefined" && zuMascotEnvFx && typeof zuMascotEnvFx.ownsSlot === "function" && zuMascotEnvFx.ownsSlot()) {
      zuMascotEnvFxDispose();
      if (PC4_ENV_FX_SLOT.holder) return false;
    }
  } catch (e) { return false; }
  return true;
}
function zuThemeEnvDispose() {
  if (ZU_THEME_ENV_GUARD.lease) {
    try { ZU_THEME_ENV_GUARD.revoke("dispose"); } catch (e) { }
    if (ZU_THEME_ENV_GUARD.lease) return false;
  }
  ZU_THEME_ENV_GUARD.covered = false;
  ZU_THEME_ENV_GUARD.editorVisible = false;
  return true;
}
function zuThemeProductionBroker() {
  var other = zuThemeLeaseBroker();
  return {
    acquire: function (channel, owner, generation, revoke) {
      return channel === "foreground" ? zuThemeEnvAcquire(owner, generation, revoke) : other.acquire(channel, owner, generation);
    },
    release: function (token) {
      return ZU_THEME_ENV_GUARD.lease === token ? zuThemeEnvRelease(token) : other.release(token);
    }
  };
}
