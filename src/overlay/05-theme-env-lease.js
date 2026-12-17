/* src/overlay/05-theme-env-lease.js —— PC4 前景槽位的 Core 侧持有（裁剪版，规格 §3.4）。
 * 主题场景与 PC4 宠物环境层共用同一个前景槽位：主题活动期间由 Core 代实例持有
 * （包内代码拿不到插件主世界全局，槽位只能经会话层取得），宠物侧 zuMascotEnvSceneSync
 * 读 zuThemeEnvOwnsSlot() 让位。旧租赁代理（zuThemeLeaseBroker/zuThemeProductionBroker）、
 * 冬季伙伴图纸（zuThemeWinterRows/zuThemeWinterShapes）与 zuThemeEnvSetCovered 随包迁移，
 * 不再属于 Core——covered 暂停改由包内网关自查（.zu-settings.open 等遮挡面）。 */
 var ZU_THEME_ENV_GUARD = { lease: null, revoke: null, covered: false }, G = ZU_THEME_ENV_GUARD;
function zuThemeEnvOwnsSlot() { return !!G.lease || G.covered; }
function zuThemeEnvAcquire(owner, generation, revoke) {
  var no = function (x) { return { ok: false, reason: x }; };
  if (typeof owner !== "string" || !owner || typeof MY_GEN !== "number" || generation !== MY_GEN || (typeof stale === "function" && stale())) return no("stale_generation");
  if (typeof revoke !== "function") return no("invalid_request");
  if (G.covered) return no("covered");
  if (G.lease) return no("lease_busy");
  if (typeof PC4_ENV_FX_SLOT === "undefined" || !PC4_ENV_FX_SLOT) return no("unavailable");
  var slot = PC4_ENV_FX_SLOT, holder = slot.holder;
  if (holder) {
    try { if (typeof zuMascotEnvFx === "undefined" || !zuMascotEnvFx || typeof zuMascotEnvFx.ownsSlot !== "function" || !zuMascotEnvFx.ownsSlot() || typeof zuMascotEnvFxDispose !== "function") return no("lease_busy"); } catch (e) { return no("lease_busy"); }
    try { zuMascotEnvFxDispose(); } catch (e) { return no("lease_busy"); }
    if (slot.holder) return no("lease_busy");
  }
  var token = Object.freeze({ owner: owner, generation: generation });
  slot.holder = token; G.lease = token; G.revoke = revoke;
  return { ok: true, token: token };
}
function zuThemeEnvRelease(token) {
  if (!token || G.lease !== token) return false;
  G.lease = null; G.revoke = null;
  if (typeof PC4_ENV_FX_SLOT !== "undefined" && PC4_ENV_FX_SLOT && PC4_ENV_FX_SLOT.holder === token) PC4_ENV_FX_SLOT.holder = null;
  return true;
}
function zuThemeEnvDispose() {
  var revoke = G.revoke;   // 守卫自己收回令牌再通知会话（会话不重复归还守卫收回的那枚）
  zuThemeEnvRelease(G.lease); G.covered = false;
  if (revoke) { try { revoke("dispose"); } catch (e) { } }
  return true;
}
