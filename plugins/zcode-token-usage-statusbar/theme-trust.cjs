"use strict";
/* 信任根占位（规格 §4.3）：placeholder／test 为 true＝通道未配置，已装主题离线可用；发布时 theme_pkg.py 换成真实文件 */
module.exports = {
 placeholder: true,
 schema: 1,
 channel: "stable",
 keyId: "",
 publicKey: "",
 sources: [{ id: "github", redirectHosts: ["objects.githubusercontent.com"],
  catalog: "https://github.com/example/raxbox-themes/releases/download/themes-catalog/<channel>.json",
  objects: "https://github.com/example/raxbox-themes/releases/download/themes-objects/<assetName>" }],
 test: false,
};
