# SnowFX 5.2 · ZCode 真机（隔离世界）证据

**层级声明**：以下是 **ZCode 4.2.1（Electron 44.7.0）真实运行实例**里的取证——主题代码运行在宿主的隔离世界里，
机器是 Apple M4 Pro／macOS 27.2，窗口 1902×873 @2x。这是前面两份证据（无头 Chrome 真实 GPU、Chromium 预览）之上的一层。
数据在 `zcode-isolated-world.json`；截图只截窗口底部条带再裁出左右两丘，不含聊天内容。

## 怎么部署的

- 主题包不是热文件，走仓库文档（`docs/theme-packages.md` §8.1）的本地直连：在主题数据根的 `dev-local.json` 里加
  `snowtale → 本工作树`。主进程主题域装载入口包时按它取 `src/overlay/05-theme-external.js`＋`src/theme-pack/snowtale/*.js`，
  并把 `PKG_VERSION` 改写成锁版本（1.5.4）。原文件备份在 `~/.zcode/deploy-backups/dev-local.json.pre-snowfx52-20261222-235518`。
- 触发：主世界调一次 `window.__zusageThemeDevBounce()`（等价于主题域 dev-local 文件监听的去抖广播）。状态条没有重注入
  （`__zusageGen` 10→10），主题实例换成新的，状态 `ready`、无故障。
- **没有部署** `overlay.js` 和 `theme-contract.cjs`：运行目录现役的状态条是并行线（HUD 字体修复）的 v874，本线 `overlay.js`
  的差异只有版本号与目录串，顶上去会把对方的在途修复挤掉；`theme-contract.cjs` 属于整包可信同步面。主题功能不依赖这两处。

## 证据

| 项目 | 结果 | 怎么取的 |
|---|---|---|
| 真机跑的是工作树代码 | 是 | 从已编译脚本的源码里找 5.2 独有标记：最新一代主题脚本 2.0 MB，6/6 命中；上一代已安装的 1.5.4 是 0/6 |
| 主题实例 | `ready`，无 `lastFault`、无 `loadError` | `window.__zusageThemeDiag()` |
| 隔离世界实例 | `phase: running`、`scene: ready`、丢弃消息 0 | `window.__raxThemeDiag()` |
| 渲染后端 | PixiJS WebGL2，ANGLE Metal（Apple M4 Pro），未降级、上下文丢失 0 | `window.__raxDiag` |
| **隔离世界里的 WebGPU** | **VERIFIED**：`gpuState: "ready"`，自检通过 | `__raxSnowDebug` 调试开关短暂打开读 `__raxSceneStats().debug`，随即关闭 |
| 自检统计量 | 与无头 Chrome 逐项相同（位置差 RMS 0.0078 px、铲斗段零穿透） | 同上 |
| 计算模式 | AUTO 选 `cpu-only`（15 个补丁），CPU 步 p95 0.2 ms，GPU dispatch 0 | 同上 |
| 两侧雪丘车道 | 地面面 `innerL 575.7 / innerR 1722.3` | 同上 |

截图：`left-dune-before-after.png`、`right-dune-before-after.png`（每张左＝部署前的已安装 1.5.4 成熟雪面，右＝部署后约 1 分钟的 5.2）。

## 采集时点

数据与截图采集于 2026-12-23 00:05（+08:00），代码是当时的工作树（经本地直连部署）：在变基到 main 34ef1a1d 之前、
三轮收口审查的修复之前。之后到最终提交之间，17／18／19（含 WGSL）与雪球输入层都有改动，**这一层没有在最终提交上重采**——
重采要在运行中的 ZCode 上触发一次主题热更，留到合并后部署时做。这一层证明的是「ZCode 4.2.1 的隔离世界里 WebGPU 可用、
生产自检链路能跑通」；最终 WGSL 的数值一致性以 `../real-gpu/`（同一台机器的真实 GPU）为准。

## 要如实说的两点

- **账本残差**：约 7 分钟长跑后 `massError = 20.36`（相对 2.8e-4）。它来自输入框顶沿落雪的既有记账小数，不是 5.2 引入的：
  同一仿真机布局、不开铲车跑 2 分钟，main 0ec3d35a 误差 −1250（1.09%），5.2 是 −248（0.22%）；只有地面没有输入框时两版
  都是 1e-10 量级。单次完整铲雪循环仍是 1e-16。这条残差没有修。
- **画质档位**：取证中途读到 tier 3（`budget_over_3s`），发生在我开调试器批量取脚本源码的时候；收尾热更后回到 tier 0
  （`policy_adaptive`、`mesh-glsl`）。不能拿它判断主题自己的帧耗。
- 这些是本机这一台机器、这一份设置（密度 170、风 0.1、自动铲雪 5 分钟、指针风关闭）下的结果，不代表别的设备。
