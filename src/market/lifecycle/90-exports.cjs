// ===== lifecycle/90-exports.cjs · 引擎对外导出（总纲 §4.1b，最后一片） =====
// 挂载模块与命令行只用这一层；加载期零副作用（上面所有分片只声明，不监听、不定时、不联网）。
// PROVIDER_ADMISSION 是准入登记表的只读快照（数组形状，与 providers 层的登记表一致）：
// 挂载层在模块关闭（不启动引擎）时也要能读准入状态给设置页显示；数组和每一项都冻结。

var VERSION = "3.0.0-a.1";

function mktFreezeAdmissionSnapshot(src) {
  var list = Array.isArray(src) ? src
    : (src && typeof src === "object" && Array.isArray(src.providers) ? src.providers : []);
  return Object.freeze(list.map(function (rec) {
    return Object.freeze(Object.assign({}, rec));
  }));
}

var PROVIDER_ADMISSION = mktFreezeAdmissionSnapshot(MARKET_PROVIDER_ADMISSION);

module.exports = Object.freeze({
  VERSION: VERSION,
  PROTOCOL_VERSION: MKT_PROTOCOL_VERSION,
  PROVIDER_ADMISSION: PROVIDER_ADMISSION,
  createMarketLifecycle: mktCreateLifecycle,
  connectGateway: connectGateway,
});
