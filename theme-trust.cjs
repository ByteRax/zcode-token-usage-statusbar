"use strict";
/* 生产信任根（规格 §4.3）：私钥在仓库外，保管与发布顺序见 docs/theme-packages.md §4 */
module.exports = {
 schema: 1,
 channel: "stable",
 keyId: "key-163b8416852f9a2a",
 publicKey: "MCowBQYDK2VwAyEAafgk9fwb2UeS5bPFvZJcDiozxckDPAEqu4o0LI3FKMA=",
 sources: [{ id: "github", redirectHosts: ["release-assets.githubusercontent.com", "objects.githubusercontent.com"],
  catalog: "https://github.com/ByteRax/zcode-token-usage-statusbar/releases/download/themes-catalog/<channel>.json",
  objects: "https://github.com/ByteRax/zcode-token-usage-statusbar/releases/download/themes-objects/<assetName>" }],
 test: false,
};
