// ===== lifecycle/90-exports.cjs · 引擎对外导出（总纲 §4.1b，最后一片） =====
// 挂载模块与命令行只用这一层；加载期零副作用（上面所有分片只声明，不监听、不定时、不联网）。
// PROVIDER_ADMISSION 是准入登记表的只读快照：挂载层在模块关闭（不启动引擎）时也要能读
// 准入状态给设置页显示；数组和每一项都冻结。

var VERSION = "3.0.0-a.1";

function mktFreezeAdmissionSnapshot(src) {
  var providers = [];
  var list = src && typeof src === "object" && Array.isArray(src.providers) ? src.providers : [];
  for (var i = 0; i < list.length; i++) {
    providers.push(Object.freeze(Object.assign({}, list[i])));
  }
  return Object.freeze({
    version: src && typeof src === "object" && typeof src.version === "number" ? src.version : 1,
    providers: Object.freeze(providers),
  });
}

var PROVIDER_ADMISSION = mktFreezeAdmissionSnapshot(MARKET_PROVIDER_ADMISSION);

module.exports = Object.freeze({
  VERSION: VERSION,
  PROTOCOL_VERSION: MKT_PROTOCOL_VERSION,
  PROVIDER_ADMISSION: PROVIDER_ADMISSION,
  createMarketLifecycle: mktCreateLifecycle,
  connectGateway: connectGateway,
});
