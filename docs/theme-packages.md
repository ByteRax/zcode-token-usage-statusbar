# 主题包按需分发：构建与发布工具（`scripts/theme_pkg.py`）

依据 `specs/theme-on-demand.md`（§3 包模型、§4 清单与信任根、§13 构建工具、§14 resident 口径）。
本工具替代已删除的 `scripts/build_theme_engine.py`：主题代码不再拼进主包 `theme-engine.js`，
而是作为独立包按需下载（2026-12-18 起无签名层：清单以原始字节分发，靠 §4.4 结构校验与内容寻址摘要把关）。
纯 Python 3.8+ 标准库；压缩/解压与 vm 校验经子进程调 node。

## 1. 首批包（PACKAGES 声明在脚本内）

| 包 | 版本 | deps | 源 | 导出面 |
|---|---|---|---|---|
| `pixi` | 8.23.0 | 无 | `src/theme-engine/vendor/pixi.js/8.23.0/rax-pixi.iife.js` 原样＋顶部 MIT 许可注释＋11 名导出 | Application, Container, Sprite, Graphics, Texture, CanvasSource, Shader, RendererType, Rectangle, Mesh, Geometry |
| `fx` | 1.1.0 | pixi | `src/theme-engine/` 的 runtime→motion→integration→renderers（→shaders 若存在）层＋index.js（层序沿用原 LAYER_ORDER） | raxCreateThemeFxRuntime, raxCreateShaderLayer, raxCreateSurfaceRegistry, raxCreateInstancedQuadBatch |
| `snowtale` | 1.5.17 | pixi, fx@1.1.0, snowtale.schema | `src/overlay/05-theme-external.js`（与 Core 共享的外部冲突探测）去注释前置＋`src/theme-pack/snowtale/*.js` 按文件名序（含宿主几何网关 `05a-host-gate.js`，只属于包） | pkg（§3.3） |
| `snowtale.schema` | 1.1.1 | 无 | node vm 执行 `src/theme-pack/snowtale/01-config.js` 取 `zuSnowSettingsSpec()`，键排序紧凑 JSON | schema |
| `frostrink` | 1.1.2 | frostrink.schema | `src/overlay/05-theme-external.js`（与 Core 共享的外部冲突探测）去注释前置＋`src/theme-pack/frostrink/*.js` 按文件名序（含宿主网关 `05a-host-gate.js`） | pkg（§3.3） |
| `frostrink.schema` | 1.0.2 | 无 | node vm 执行 `src/theme-pack/frostrink/01-config.js` 取 `zuFrostRinkSettingsSpec()`，键排序紧凑 JSON | schema |
| `fixture.rain`（仅测试） | 1.0.1 | pixi, fx@1.1.0 | `tests/fixtures/theme-pkg/fixture-rain/*.js` | pkg |

表内版本是首批发布时的值；现行版本以 `scripts/theme_pkg.py` 的 PACKAGES 与两份静态目录（`src/overlay/05-theme-catalog.js`、`src/theme-contract.cjs`）为准。

包工厂格式（§3.1）：单文件 `(function (__raxRequire, __raxExports) { "use strict"; … })` 表达式，
头部 `/* raxbox-theme-pkg <id>@<version> */`；依赖只经 `__raxRequire("<id>@<version>")` 取冻结导出。
源码缺失的包记入 `build-map.json` 的 `skipped` 并打印 `SKIP`，不阻塞其余包。
`fixture.*` 包/主题默认不进发布清单（`catalog --include-fixtures` 显式打开）。

`build --version <pkgId>=<主.次.修>` 可对单个包做版本前移（主题版本跟随入口包），
用于 T17/T27「只改雪场景、Pixi 不重下」的演练与真实发版。主题入口包的版本只在
`90-entry.js` 的一行 `var PKG_VERSION = "x.y.z";` 里声明（`pkg.version` 与 `activate` 的
`boot.version` 校验共用它）；构建时这一行被改写为本次构建版本，所以前移版本不必手改源码。
声明缺失或多于一处时构建失败（`entry_version_mismatch`），不产出会自拒的包。

`--no-backfill` 让 `build` 只读：跳过对 `src/overlay/05-theme-catalog.js` 与 `src/theme-contract.cjs`
里 `bytes` 的回填。对着真实仓库做只读构建（测试、发布演练）时一律带上它——工作树是否与构建结果
同步由 `tests/test_theme_pkg.py` 显式断言，不再由测试悄悄改写工作树。正常构建链不带它。
## 2. 子命令速查

```
python3 -B scripts/theme_pkg.py build --root . --out dist/theme [--compression br|gzip] [--version id=v]... [--no-backfill]
python3 -B scripts/theme_pkg.py catalog --root . --build-dir dist/theme --sequence N [--channel stable] --out catalog.json [--now <iso>]
python3 -B scripts/theme_pkg.py dry-run --release-dir <dir> --trust theme-trust.cjs [--state <dir>] [--now <iso>] [--catalog stable.json] [--live]
python3 -B scripts/theme_pkg.py resident --root . --out dist/theme/resident.json
python3 -B scripts/theme_pkg.py check --root . [--build-dir dist/theme]
python3 -B scripts/theme_pkg.py release-inputs --root .          # release_tool.py preflight 调用
python3 -B scripts/theme_pkg.py dev-trust --out <仓库外路径> --catalog-url <url> --objects-url <url>
python3 -B scripts/theme_pkg.py rebuild-pixi-iife                # 授权环境显式重建 vendor（esbuild 0.28.2）
```

退出码：`0` 通过；`1` 校验拒绝（catalog_invalid／version_conflict／expired_catalog／replayed_catalog／
integrity_failed／too_large…）；`2` 用法或 IO 错误。
`catalog` 只消费 `build` 产物（build-map＋objects），产出即发布资产 `stable.json` 本身；`dry-run` 接受清单后把
`<sequence>.json` 原子落盘 `--state` 目录（模拟客户端接受状态），同序号同字节为幂等「已是最新」。

`check` 四节＋overlay 映射（开发期与 `check_all.py --quick` 只调它。仓库内信任文件自 2026-12-17 起是生产值，
`release-inputs` 在真仓库上必须绿；它红说明信任根或发布输入出了问题）：

- `vendor:` SHA256SUMS 钉值核对（本树无 vendor 时 SKIP，pixi 由工具 checkout 回退）；
- `deterministic:` 两次完整构建 build-map 与对象摘要逐字节相同；
- `build-map:` `dist/theme/build-map.json` 与重新构建一致；
- `main-package:` 无 `theme-engine.js`（根与 plugins 副本）；`overlay.js`／`inject-main.cjs`／
  `domain-theme.cjs`／`theme-store.cjs`／`theme-contract.cjs`／`theme-json.cjs`／`theme-trust.cjs`
  不含 `RaxPixi=(()=>`、`raxCreateSnowTaleScene`、`zuSnowCreateSimulation`、`raxCreateThemeFxRuntime`；
- `overlay-map:` `src/theme-engine/**`、`src/theme-pack/**` 无任何文件以名字或字节进入 overlay 分片集合。

`release-inputs` ＝ `check` ＋信任根严格性：根目录与 `plugins/zcode-token-usage-statusbar/` 两份
`theme-trust.cjs` 内容必须一致；不得 `placeholder: true`／`test: true`；所有源 URL 必须 https 且主机名非占位词
（`<…>`、`YOUR_`、`*.invalid`；URL 路径里的 `<assetName>`／`<channel>` 占位符按设计保留）。另扫描两份
`plugin.json` 的 `packageLayout.files`：列出 `theme-engine.js`、文件内容含引擎标记子串即拒绝。

## 3. 样板命令序列（build → catalog → dev-trust → dry-run）

```sh
WORK=$(mktemp -d) && cd "$WORK"
T=/path/to/repo/scripts/theme_pkg.py

# 1) 构建对象（dist/theme/ 不进主包、不进 ZIP，默认被 .gitignore 忽略）
python3 -B "$T" build --root /path/to/repo --out "$WORK/dist"

# 2) 清单原始字节（只用 build 产物；sequence 单调递增）——它就是发布资产 stable.json
python3 -B "$T" catalog --root /path/to/repo --build-dir "$WORK/dist" \
  --sequence 7 --out "$WORK/stable.json"

# 3) 开发信任文件（隔离实例实测：https://127.0.0.1:8443/<assetName> 原样保留占位符）
python3 -B "$T" dev-trust --out "$WORK/dev-trust.cjs" \
  --catalog-url "https://127.0.0.1:8443/stable.json" \
  --objects-url "https://127.0.0.1:8443/<assetName>"

# 4) 发布演练（模拟客户端：清单校验＋逐对象核对＋打印 gh 命令清单，但不执行；清单落盘 state）
mkdir -p "$WORK/release/objects" && cp "$WORK/stable.json" "$WORK/release/" \
  && cp "$WORK/dist/objects/"* "$WORK/release/objects/"
python3 -B "$T" dry-run --release-dir "$WORK/release" --trust "$WORK/dev-trust.cjs" --state "$WORK/state"
```

## 4. 发布标签策略

滚动发布两个标签，均不匹配插件更新器的 `vX.Y.Z` 模式（T32）：

- `themes-objects`：资产名＝`<rawSha256>.<br|gz>`，内容寻址不可变；先发布、逐源回读校验；
- `themes-catalog`：资产 `stable.json`（清单原始字节）；对象回读校验通过后再发布。

真实发布用 `release_tool.py preflight`（内部调 `release-inputs`）把关：占位／测试信任根、
非 https 源、主包引擎残留任一存在即拒绝。仓库内信任根自 2026-12-17 起是生产值（§4.1），真仓库上这一步必须绿。

### 4.1 生产信任根

- 信任根 `theme-trust.cjs`：根目录正本，`python3 -B sync_plugin.py` 同步到 `plugins/zcode-token-usage-statusbar/`，
  两份字节必须一致。`sources` 指向本仓库 GitHub Release 的两个滚动标签；`redirectHosts` 是 Release 资产 302 的落点
  `release-assets.githubusercontent.com`（2026-12-17 对已发的 Release 资产实测；与 `plugin-release.cjs` 的
  `downloadHosts` 是同一组主机），`objects.githubusercontent.com` 一并放行以兼容旧式跳转。
  GitCode 镜像未启用（资产直链格式未核实）。
- 2026-12-18 起信任根不再携带 `keyId`／`publicKey`（Ed25519 签名层整体退役，规格 §4.2）；目录信任改由
  「https 下载＋逐跳主机白名单＋§4.4 结构校验＋对象内容寻址摘要」承担。
- 改信任根要过四桶预算：`theme-trust.cjs` 整个文件计 assets 桶（§5）。

### 4.2 发布顺序

1. `build --root .` → `catalog --sequence <N>`（N 必须高于客户端已接受的最高序号：先拉线上 `stable.json` 读现值再定，产出即 `stable.json`）；
2. 先发 `themes-objects`：上传全部 `<rawSha256>.<br|gz>`，逐个回读核对摘要（资产名内容寻址，重复上传无害）；
3. `dry-run --release-dir <dir> --trust theme-trust.cjs --state <dir> --live` 在本地按客户端口径过一遍：`--live` 把线上现役清单拉回并入模拟接受状态，新清单序号不高于线上现值（或同序号字节不同）即 `replayed_catalog` 拒绝、拉取失败一律 fail closed（exit 1）；它打印的 `gh release …` 命令就是发布清单；
4. 对象回读校验通过后再发 `themes-catalog`：`stable.json` 是同名覆盖（`--clobber`）；
5. 最后才发主插件。顺序反了会出现「插件已到、清单 404」的窗口：面板拉清单得到 `not_found`（网络类错误，可重试），已安装主题不受影响。

> 2026-12-25 事故：`stable.json` 被同名覆盖为低于客户端已接受高水位（1173）的序号 517，所有已接受客户端按回放拒收，
> 未安装主题全部无法启用；已安装主题凭验证锁离线运行不受影响。`--live` 门即为此加：跳过它时 dry-run 会在发布清单
> 尾部常驻提醒。

## 5. resident 体积口径（§14）

`resident --root . --out resident.json` 产出精确四键 `{"assets","overlay","store","ui"}`，预算 137000 B；
旁写 `resident.json.log` 记录交叉验证与注记：

- overlay：`src/overlay/05-theme-*.js`（缩略图除外）逐分片去注释后 UTF-8 字节求和；用
  `build_overlay.assemble_bytes` 带／不带 `exclude_prefixes=("05-theme",)` 的字节差交叉验证，误差入日志；
- store：`theme-store.cjs`、`theme-contract.cjs`、`theme-json.cjs`、`theme-store-worker.py` 文件字节（运行目录副本；`domain-theme.cjs` 同为由 `src/domain-theme.cjs` 去注释生成的运行副本，计 assets 桶）；
- assets：`domain-theme.cjs`、`theme-trust.cjs` 文件字节；
- ui：`05-theme-thumbnail.js` 去注释字节＋`06-instance-dom-and-styles.js` 中
  `/* zu-theme-css-begin */ … /* zu-theme-css-end */` 之间字节＋跨分片接线行（非主题分片里以
  `/* zu-theme-wire */` 收尾的行，去注释后字节）；主进程接线只在日志里留痕（相对基线净减，不另计）。

## 6. 与其他模块的集成点

- `src/overlay/05-theme-catalog.js`：`build` 把主题闭包的 raw/compressed 总和回填进 `bytes: { raw, compressed }`
  （文件不存在时跳过并提示；主进程 `theme-contract.cjs` 导出的 `catalog()` 须与之深相等）。
- `theme-trust.cjs`：本工具只读（dry-run/release-inputs）；生成用 `dev-trust`（仅仓库外）。
- `sync_plugin.py` 构建器清单需把 `build_theme_engine.py` 换成 `theme_pkg.py check`（§13.2，登记代理）。
- 包内源码来自 `src/theme-engine/`（fx）与 `src/theme-pack/snowtale/`＋`src/overlay/05-theme-external.js`
  （snowtale）；这些目录由主题域代理维护，本工具不改动它们。

## 7. 测试与已知边界

定向测试：`python3 -B -m unittest tests.test_theme_pkg`（§4.4 全部校验规则、T27 两版本演练、
resident 四桶、release-inputs/dev-trust 拒绝项、真实 pixi 体积记录）。

边界：build 期的 vm 校验是「求值＝工厂函数＋沙箱零泄漏」，不执行包体（Pixi 初始化需要浏览器
全局，真实包体执行级校验由夹具包在测试里完成，见 `tests/fixtures/theme-pkg/`）。
真实 pixi 包体积（IIFE 904,217 B）：Brotli 202,142 B、gzip 255,360 B——Brotli 显著更优，
故 pixi 及默认压缩取 `br`（记录见 `dist/theme/sizes.json`，不入库）。

## 8. 本地开发热更新与验证修复闭环（FrostRink 实战沉淀）

### 8.1 开发期直连热更新（免反复发版主题源）

1. 在仓库外用户数据目录放 `dev-local.json`（如 macOS `~/Library/Application Support/ZCode/raxbox-theme/dev-local.json`），内容为 JSON 映射：`{"frostrink": "<仓库绝对路径>"}`。**严禁**把本机绝对路径写进仓库源码。
2. `src/domain-theme.cjs` 装载入口包时，若命中 `dev-local.json`，会读取 `src/overlay/05-theme-external.js` + `src/theme-pack/<themeId>/*.js` 并把 `PKG_VERSION` 改写为当前锁版本。
   - **schema 同样取源码（2026-01-03）**：包内挂载校验用的是源码自带的 spec，此前主进程却按锁里的旧 schema 备设置，源码 schema 比锁新（如 2.1 的 36 键 vs 锁的 33 键）就在 mount 处 `init_failed`。现在请求入口把工作树 `01-config.js` 交给窗口隔离世界求值 `zu*SettingsSpec()`（主进程不执行源码），主进程对该主题设置的读路径、live 挂载、试用挂载与写侧校验一律按这份源码 schema：缺键按契约迁移表哨兵补齐并照常落盘，引导脚本登记的 `<themeId>.schema` 包也是它，新键可写。
   - 采用条件：运行中的 Core 能把现用设置迁到源码 schema（迁移表覆盖缺键）。迁不动（源码新增了未登记迁移的键，或 `theme-contract.cjs` 冷文件还没重启生效）就回退锁里的 schema，行为同此前（包在挂载处 `init_failed`），存量设置不会被判 `corrupt_config`。
   - 源码改了下一拍请求重新取（按 `01-config.js` 的 mtime:size 签名缓存）；隔离世界 250 ms 没回来，这一次照常用锁里的 schema，迟到的结果进缓存。取不到的那一拍（保存了坏态、隔离世界没回）读路径按锁里的 schema 走：等于哨兵值的新键会被降级投影临时剥掉，运行中的源码实例可能重挂一次；源码修好下一拍恢复，值不丢（哨兵＝升级前行为，改过的值在降级快照里、重升时恢复）。
3. 文件监听一律走 `scope.watch`（禁裸 `fs.watch`），去抖后广播 `{ __devBounce: 1, themeId }` → `05-theme-client.js` 路由到 `05-theme-session.js` 的 `window.__zusageThemeDevBounce()`，实现保存即重载当前活动主题实例（约 0.35s）。
4. **注意生效范围**：未写入 `dev-local.json` 的主题（例如只配了 `frostrink` 时的 `snowtale`）在客户端里仍运行已安装的打包版本，改完源码须重发布或临时加入 `dev-local.json` 才能在客户端直连看到。

### 8.2 修改 → 测试 → 验证 → 修复标准闭环

1. **定向单测（秒级）**：
   `node --test tests/theme-pack-frostrink.test.cjs tests/theme-pack-settings-ui.test.cjs tests/overlay-theme-center.test.cjs tests/theme-domain.test.cjs`
   - fake DOM 夹具通常不含 `ctx.rect`、`ctx.transform` 或真实 `corner-shape`；绘制路径保留 `fillRect` 等安全回退，避免单测误挂。
2. **真浏览器 2× DPR 离屏目检**：
   用无头 Chrome `--headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 --allow-file-access-from-files --screenshot=<out.png> file://<preview.html>` 渲染关键帧（圆角 2.8× 放大、渐冻/融冰阶段、多场景、深浅色、自定义配置弹框）。
   - **隔离样式**：不要把两个主题包的表单 `<style>` 放进同一个预览 HTML，否则 `.zu-theme-form` 规则会互相污染，造成假缺陷误判。
   - **对齐圆角**：在预览底色放高对比色并打印 `getComputedStyle(el)` 实际序列化值（例如 Chromium 会把 `corner-shape: squircle` 序列化为 `superellipse(2)`）。
3. **构建与预检链**：
   ```sh
   python3 -B scripts/theme_pkg.py build --root . --out dist/theme && \
   python3 -B scripts/build_theme.py && \
   python3 -B scripts/build_overlay.py && \
   python3 -B sync_plugin.py && \
   python3 -B scripts/ui_lab_build.py && \
   python3 -B scripts/check_all.py --quick
   ```
   - 只要改动了 `src/overlay/**` 且准备提交/合并，`check_overlay_version.py` 会要求递增 `src/overlay/06-instance-dom-and-styles.js` 的 `VERSION` 并补台账。
4. **热部署与四态交付**：
   - `src/theme-pack/<id>/*.js`：已在 `dev-local.json` 覆盖下保存自动热更。
   - `overlay.js`：`python3 -B scripts/deploy_hot.py --reason <原因> --files overlay.js`，取同页面 `__zusageGen` 递增证据。
   - 交付逐文件区分「仓库／插件副本已同步」「运行目录已部署」「热重载已验证」「冷文件待重启（如 `theme-contract.cjs` / `domain-theme.cjs`）」。
5. **多会话并行合并纪律**：
   - 推送前先 `git fetch fork` 检查远端新 PR；冲突只手工解源码文件（如 `05-theme-session.js`、`21-settings-ui.js`），`05-theme-catalog.js`、`overlay.js`、`theme-contract.cjs`、`ui-lab.html` 与 `plugins/*` 副本一律先取一侧再重跑构建链生成。

### 8.3 高频踩坑清单

- **超椭圆圆角（`corner-shape: squircle`）**：Chromium 计算值为 `superellipse(2)`（指数 `n = 4`），按圆弧（`n = 2`）绘制会让四角露出深色尖角。需同时读 `style.cornerShape` 与 `style.getPropertyValue("corner-shape")`，并在 `box`、`refractLayer`、SDF、裁剪路径、斜角边框同步应用；`borderRadius` 用 `r.tl !== undefined && r.tl !== null` 判断（禁止 `r.tl || 24`，避免 `0px` 直角被误改成 `24px`）；`geomSig` 必须包含 `dpr`（防跨屏 1× ↔ 2× 变糊）。
- **前后台切换与焦点恢复误融冰**：切后台 `doc.visibilityState !== "visible"` 不得调用 `thaw("gate")` 销毁冰面，应标记 `hidden: true` 只停 `rAF`；回前台后无论 `elapsed` 是否满 `idleMs`，只要处于 `thawing` 或 `frozen` 都须立即恢复 `startLoop()`；监听 `window` `blur` 记下当时聚焦在输入框内的元素，回前台时忽略 `relatedTarget == null` 且目标相同的重聚 `focusin`。
- **渐冻/融冰状态机与性能**：
  - `setFrozen(true)` 不要强改 `curFreezeP = 1`，并在调用前先同步 `renderFrame(freezeProgress, 0, null)`，防止渐冻第 0 帧闪满强度毛玻璃。
  - 推进动画进度用夹紧后的 `animMs = Math.min(100, Math.max(0, elapsed))`，防 GC 停顿或短时节流让动画一帧跳完。
  - **不按系统「减少动态效果」降级**（站长 2026-12-18 裁定，守卫＝`tests/ignore-reduced-motion.test.cjs`）：门里的 `reduceMotion` 恒为 `false`，`src/` 里不得出现 `prefers-reduced-motion` 的判定或样式表媒体查询（注释里也别写这个媒体查询文本）；FrostRink 1.2.2／Obsidian 1.0.6 起各自的降级分支已删除（融冰照常走完、提交回弹照常触发）。
  - 静态纹理不用 `blur` 时，不要把 `blur` 放进重建离屏画布的 `frostSig`（只改 `blur` 走 `applyVisualState()`）。
  - 鼠标悬停让人物透明时跳过 `step` / `render`，且未结霜未融冰时跳过 `renderFrame`。
- **JS 假值与体素坐标**：层级表 `{ ground: 0, actor: 1, sky: 2 }` 查表严禁写 `WIE[k] || 1`（会把 `ground: 0` 升成 `1`），应写 `!== undefined`；局部 `+y` 为正面的等距体素朝向统一使用 `TU(dx, dy) = atan2(-dx, dy)` 与 `UU(a) = {-sin(a), cos(a)}`；`drawIceHole` 的纵向偏移随 `hH` 参数走，禁止写死 `56`；`dispose()` 调用 `clearScratch()` 释放模块级工作缓冲。
- **AI 忙碌态（`env.busy`）**：`FrostRink` 与 Google AI Studio 保持一致，不因 `env.busy === true` 阻断闲置结霜或强制融冰；用户点击输入框或打字仍立即 0.8s 融开。
- **主题自定义配置弹框样式与交互**：`.zu-theme-cfg-card` 不在 `.zu-theme-editor` 内，按钮样式必须随包写在 `.zu-theme-form` 下；显式覆盖外层 `.zu-settings .cap`（`15px` 白）与 `.zu-settings .zu-theme-card`（`10px` 粗体），`<select>` 对齐 `.zu-ac-mode`；隐藏空的 `[data-theme-reason]:empty` 避免挤偏下拉框；`open()` / `refresh()` 与 `reset` 须同步清 `pendingConfirm = false` 并隐藏确认按钮；`onUi` 检测 `slot` 节点变化防止绑定旧节点。
- **跨场景模型与缓存**：多场景共享 `parsedMap` / `atlasMap` 时，同 ID 体素模型必须保持完全一致（或抽公共定义），防止先渲染的场景污染缓存；单场景 `setup()` 缩放时尽量夹紧坐标保留对局，避免变 1px 就整场重置。
- **回归测试最小集**：每次大改主题包至少覆盖全部场景、完整 `freezing → frozen` 与 `thawing → waiting` 阶段、融冰中途切后台再回前台恢复、渐冻中改设置不跳满、系统减少动态效果被忽略（门恒报 `reduceMotion:false`、动画照常）、`ground` 层级排序、`0px` 直角与 `dpr` 变更、模糊度变更零重建离屏画布、以及表单 `refresh()` / `reset` 确认态同步。
