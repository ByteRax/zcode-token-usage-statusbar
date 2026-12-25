# 第 3 轮（性能＋热更新）· 范围简报

先读 `<临时目录>/review/common-brief.md`（现场、硬规矩、闭环要求、报告格式），这里是这一轮的专属内容。你的代号 `RV-PERF`，
临时目录 `<临时目录>/rv-perf/`（自己建）。

## 审什么（对抗视角：去找每帧分配、泄漏、竞态和叠加）

**性能预算**（R2 相对基线 ac7c5c1a 的增量）：CPU 常驻 TypedArray ≤ 2 MiB、GPU 常驻缓冲 ≤ 4 MiB；帧间隔回归 ≤5%（常规场景）／
≤10%（重载场景）。主控的实测（Chromium 无头＋真实 PixiJS WebGL，AUTO 落到 cpu-only）：十场景帧间隔 p50/p95/p99 与基线持平、
0 帧 >34ms、0 长任务；场景帧耗时 p50 0.3–0.4 → 0.4–0.5ms、p95 0.4–0.5 → 0.6–0.7ms；上传 +0.5 MB/s（丘层 23.9KB×21–33/s、
雪浪纹理 15KB/帧）。表在 `<临时目录>/perf/perf-table.md` 与 `<临时目录>/perf-heavy/perf-table.md`，采样 JSON 在同目录。
你要做的是**读代码找出预算被击穿的路径**（不是重测）：

- 逐帧分配：稳态每帧是否新建对象／数组／闭包／TypedArray（GC 压力在真机上看不见、在 60fps 下是抖动来源）。重点：
  `42-scene.js` 的 render／drawSnapshot 路径、`48-render-report.js` 的回报对象、`30-plow-dynamics.js`、`31-mouse-snow.js`、
  `19-gpu-mpm.js` 的每步提交、`24-mpm-auto-mode.js` 的决策步、`27-dune-layers.js` 的节流（只读，问题写报告）。
- 常驻缓冲：统计 R2 新增的 TypedArray／GPUBuffer 的字节（按最大视口 2560×1440、DPR 2 估上界），对照 ≤2 MiB／≤4 MiB。
- 降级路径：`budget_long_frame`、简化模式（`setSimple`）、reduceMotion／节能、`runtime.quality` 各档下 R2 的新功能是否真的停下
  （丘层、雪浪、雪檐、雪崩、AUTO 探测），恢复时是否正确重启。

**P1-01／P1-02／P1-04 的契约**（19／48／24）：

- P1-01：空几何（没有可见雪粒的补丁帧）不得记成「GPU 已消费」——回报契约 `Finish`（几何级）与 `Verdict`（代际级）的区分；
  Pixi 两阶段提交（`scene.render()` 只记几何、`onRender` 回调到了才算渲染器已提交）下，回报是否只在**真实提交后**发出；
  12 个局面在 `tests/theme-snowfx-52r2-gpu-visible.test.cjs`——去构造第 13、14 个：主题切换后迟到的回报、旧代际的 `Finish`、
  同一帧两次 render、裁剪矩形完全在外、DPR 变化当帧。
- P1-02：最终排水态滞后——`finalizeExact/Replayed/GapSteps/Waits/Timeouts`、`replayTakeovers` 是否自洽；`23-patch-finalize.js`
  只读，问题写报告。
- P1-04：AUTO 后端——模式切换的迟滞、探测次数有界、不新增用户设置、`autoProbes` 有上限、探测失败后不会在每帧重试。

**热更新与多工作树安全**（`13-engine-bridge.js`、`15-snow-pack.js`、`42-scene.js`、`43-decor-layout.js`）：

- 50 次卸载／重挂、A→B→A（切到别的主题再切回来）、以及在这些时刻热更新：回读进行中、卸载中、雪崩滑动中、雪檐断裂中、
  初始化中、尺寸变化中。每次之后：定时器／rAF／监听器／ResizeObserver／GPUBuffer／GPU 回调／ Pixi 纹理与几何
  **数量回到挂载前**，画面不叠加（两个场景同时画）、没有旧实例的迟到回调改新实例的状态（代际号／epoch 校验）。
- 并行工作树：同一窗口里两个不同来源的包（主检出与 worktree 的 dev-local）先后挂载，全局名（`window.__rax*`、
  `__zuThemeSnow*`、共享的 `raxSnowSimWind` 之类）是否会被旧实例覆盖或被新实例读到旧值；隔离世界的边界不得被破坏。
- **不得回退**主线 #1066 的修复：「打开模型列表雪堆立马清空」——reader 的祖先 `aria-hidden` 检查与网关同口径豁免
  （用例在 `tests/overlay-theme-gate.test.cjs` 与 `tests/overlay-theme-foundation.test.cjs` 里带 aria-hidden 的那几条；
  相关源码 `src/theme-pack/snowtale/05a-host-gate.js`、`14-snow-input.js`——都只读）。
  你的改动若碰了可见性判定，必须跑这些用例并贴结果。
- `__raxSnowGpuMode` 调试开关（13）：与 `__raxSnowDebug` 同款——只在主题的隔离世界里可达、不占设置键、不持久化。
  取值校验在 `10-snow-physics.js` 的 `setGpuMode`（只读）——审它被反复 set、set 非法值、补丁进行中 set、AUTO 探测进行中 set 时的行为
  （非法值必须拒收并保持原值；改模式后旧会话的迟到结果必须被丢弃）。

## 可写／只读

- **可写**：`src/theme-pack/snowtale/13-engine-bridge.js`、`15-snow-pack.js`、`19-gpu-mpm.js`、`24-mpm-auto-mode.js`、
  `30-plow-dynamics.js`、`31-mouse-snow.js`、`42-scene.js`、`43-decor-layout.js`、`48-render-report.js`；
  `specs/snowtale-scene-v2.md`、`specs/theme-on-demand.md` 对应小节（口径变了才改）；
  测试：`tests/theme-snowfx-52r2-{hot-reload,gpu-visible,render-report,auto-mode,mouse,plow-unload}.test.cjs`、
  `tests/theme-snowfx-52-{gpu-mode,gpu-layout,gpu-real,lifecycle,performance,glsl-compile}.test.cjs`、`tests/helpers/snowfx-gpu-fake.cjs`、
  `tests/helpers/snowfx-scene-fixture.cjs` 以及你新建的 `tests/theme-snowfx-52r2-perf-*.test.cjs`。
- **只读**（发现问题写报告，附建议补丁）：其余全部文件，尤其 `10-snow-physics.js`、`17`、`18`、`22`、`23`、`25`–`29`、
  `39`、`41`、`46`、`47`、`11`、`14`，以及 `src/overlay/**`。

## 要跑的测试（交付前）

```
node --test --test-timeout=120000 tests/theme-snowfx-52r2-*.test.cjs tests/theme-snowfx-52-*.test.cjs \
  tests/overlay-theme-engine-hotswap.test.cjs tests/overlay-theme-foundation.test.cjs tests/overlay-theme-gate.test.cjs \
  tests/theme-engine-runtime.test.cjs tests/theme-engine-hotswap.test.cjs tests/theme-pack-build.test.cjs
```
贴最终计数。已知可接受：`tests/overlay-theme-engine-hotswap.test.cjs:71`「实例替换…」是基线红（基线检出上同样红）；
除此之外必须全绿。**不要跑**几何真机套件（common-brief 第 4 条）。
