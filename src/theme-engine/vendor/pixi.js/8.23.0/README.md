# PixiJS 8.23.0（vendored）

- 来源：`https://registry.npmjs.org/pixi.js/-/pixi.js-8.23.0.tgz`
- 许可证：MIT（见同目录 `LICENSE`）
- 校验：`SHA256SUMS`（两个产物的 SHA-256，`shasum -a 256 -c SHA256SUMS`）；`SHA512SUMS` 仅保留上游 tarball 的导入时 SHA-512 溯源
- 文件：
  - `pixi.min.mjs`：npm 包内 `dist/pixi.min.mjs` 原文（未改动）
  - `rax-pixi.iife.js`：由 `scripts/build_theme_engine.py` 用 esbuild 0.28.2 把
    `export * from "./pixi.min.mjs"` 打成 `--format=iife --global-name=RaxPixi --minify --legal-comments=none`；
    上游 MIT 许可文本以 vendored `LICENSE` 为单一事实来源，由构建器逐字内嵌进分发产物 `theme-engine.js` 头部
    （并在 `THIRD_PARTY_NOTICES.md` 留完整溯源）。
- 运行期不联网、不使用 CDN。默认构建与 `--check` 只消费已 vendored 的 IIFE，缺失/被篡改即显式失败
  （SHA256SUMS 强校验）；重建 IIFE 是显式授权流程：
  `python3 scripts/build_theme_engine.py --rebuild-pixi-iife`（构建到临时文件、与 SHA256SUMS 钉值一致才原子落位）。
