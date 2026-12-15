/* Native is a built-in provider with no DOM, channel, or scheduler resources. */
function zuThemeNativeProvider() {
  return {
    manifest: {
      schemaVersion: 1, version: "1.0.0", engineApi: 1, requiresPet: false, network: false,
      assets: [], id: "builtin.native", name: { zh: "原生外观", en: "Native" },
      supportedHosts: ["native-any"], channels: [], capabilities: [], settingsKey: null
    },
    validateSettings: function (settings) {
      return !!settings && typeof settings === "object" && !Array.isArray(settings) && Object.keys(settings).length === 0;
    },
    create: function () {
      return { prepare: function () {}, mount: function () {}, dispose: function () {} };
    }
  };
}
