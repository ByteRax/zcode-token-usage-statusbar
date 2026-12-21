/* src/overlay/05-theme-catalog.js —— 静态主题目录（规格 §8.5）。
 * Core 与主进程（theme-contract.cjs 的 catalog()）各持一份，tests/theme-catalog.test.cjs 深相等对账。
 * bytes 由 theme_pkg.py 在主题构建后回填（只用于面板「约 N MB」提示）；首提拔冬物语（SnowTale），
 * builtin.native 是常驻默认主题，不在目录内。 */
 var ZU_THEME_CATALOG = [ { id: "snowtale", name: { zh: "SnowTale · 冬日物语", en: "SnowTale" }, blurb: { zh: "输入框与工作区飘雪、积雪、雪人与铲雪车", en: "Snow, drifts, snowmen and plows on your workspace" }, hostApi: 1, version: "1.3.2", packages: ["pixi@8.23.0", "fx@1.1.0", "snowtale@1.3.2", "snowtale.schema@1.1.1"], bytes: { raw: 1687677, compressed: 364099 } }, { id: "frostrink", name: { zh: "FrostRink · 冰霜待机", en: "FrostRink" }, blurb: { zh: "输入框闲置结霜毛玻璃与像素冰球、放风筝小动画", en: "Frosted composer idle overlay with pixel ice hockey and kite scenes" }, hostApi: 1, version: "1.1.0", packages: ["frostrink@1.1.0", "frostrink.schema@1.0.1"], bytes: { raw: 295508, compressed: 68474 } } ];
