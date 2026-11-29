# 实现代理通用简报（所有渲染端实现代理相同）

## 1. 工作位置与文件所有权

- 唯一允许写文件的位置：`~/Workspace/AI/Python/zcode-token-usage-statusbar/.worktrees/resource-center`（git worktree）。**只允许新建/修改你的任务简报里列出的文件**。其它文件一律不得改——多个并行代理在同一目录各写各的新分片；既有分片 `src/overlay/00`–`12`、`inject-main.cjs`、`turn-stats.js`、构建与同步脚本、既有测试都由集成者维护。禁止改 `~/Workspace/AI/Python/zcode-token-usage-statusbar` 主工作树。
- 不要运行 `scripts/sync_plugin.py`。构建只跑 `python3 scripts/build_overlay.py`（根 `overlay.js` 是唯一允许被重新生成的非你文件；并行代理也在重建它——构建失败若明显源于别人的分片，等 30 秒重试，不要去改别人的文件）。`tests/test_plugin_package.py` 钉了分片计数，集成前会红，由集成者收口，不要改它。

## 2. 必读

1. `specs/resource-center-interfaces.md`（**冻结接口**：你的函数名、签名、字段必须逐字符合；确需改动时在回复里提出理由，不要擅自改名）。
2. `specs/resource-performance-center.md`（总规格：不变量、协议、注册表、兼容矩阵）。
3. `specs/zcode-resource-performance-kit/plans/` 下与你相关的规格、`demo/index.html` 对应函数、`designs/` 对应设计图（逐张用 Read 看图）。
4. 你的任务简报指定的 `specs/zcode-resource-performance-kit/phase0/` 报告。
5. `.zcode/rules/overlay-ui.md`、`.zcode/rules/tests.md`、`tests/README.md`。

## 3. 分片纪律

- 新分片位于 overlay.js 外层 IIFE（`(function () { … })()`）内的**进程级**作用域，与 00–12 分片同一函数作用域，可直接调用既有函数。先 `grep -n` 确认名字与签名再用，常用的有：`L(zh, en)` 双语、`ls()` / `lsSet()`、`LS` 键表、`state`、`stale()`（代际守卫）、`FATAL`（= `window.__zusageDiag`，只追加数值/短字符串字段、原地更新）、`persistSysmonCfg()`、`sysmonWantRecalc(force)`、`normalizeSysmonCfg(raw)`、`sysFrame`、`sysmonProjectFrame(cfg, frame, projectPath)`、`sysVolPick(vols)`、`sysFmtBytes`、`sysMicoSvg`、`zuConfirm(title, desc, okText, onOk)`、`zuChipHoverArm/zuChipHoverDisarm`。
- 拼接序（字典序）：`05-perf-observe` → `05-perf-patch-registry` → `05-perf-patches` → `05-project-open-folder`（既有）→ `05-resmon-registry` → `05-resmon-report` → `05-resmon-settings` → `05-resmon-store` → `05-resmon-tooltip` → `05-resmon-topbar` → `05-resmon-zz-boot` → `05-status-rotator-runtime`（既有）。**顶层只允许 `var` 声明与 `function` 声明**，不得在顶层调用其它模块的函数或读其它模块的顶层变量；跨模块调用一律发生在函数体内（函数声明有提升）。
- 风格沿用既有分片：`var` + `function` 声明、字符串拼接、ES5 风格优先（不用模板字符串与箭头函数也可运行）；所有动态文本转义（`zuRcEsc`）；块注释内不得出现 `*/` 序列（包括 `05-perf-*/05-resmon-*` 这类写法）；周期性工作用 `setTimeout` 自续约，不用 `setInterval`（`05-*` 分片落在轮播「零新增 interval」契约的切片区段内）。
- 文件首行注释：`/* src/overlay/05-xxx.js —— <一句话职责> */`。
- 符号前缀：资源中心 `zuRc` / 类名 `zu-rc-`；观测 `zuPerf`；补丁 `zuPatch`。不与既有符号重名（提交前 `grep -n` 自己的新符号在 `src/overlay/` 全目录只出现在你的分片与接口文件里）。

## 4. 守卫与生命周期

- 每个入口先判 `window.__zusageMobileMode`（为真 = 移动远控页：不挂载、不采集、不起观测器/补丁、不发 pluginRequest）与 `stale()`（为真：异步回调直接返回）。
- 新增的定时器、事件监听、MutationObserver / ResizeObserver / PerformanceObserver、rAF、`<style>`、body 级浮层根，必须登记到本模块的 Dispose 函数，一撤即净；热重载后新代际不得残留旧代际的任何句柄。兜底定时器结算后立即 `clearTimeout`。
- **不新增 window `scroll` / `resize` 监听**；浮层事件走元素自身或既有委托。
- body 级浮层根必须显式 `-webkit-app-region: no-drag`（宿主顶栏是拖拽区，否则点击被窗口拖拽吞掉）；`<style>` 随根元素注入，不挂 `document.head` 独立表。
- 异步交互响应必须同步落地（被遮挡窗口的 rAF 会冻结，不得用 rAF 合并关键交互；需要合并时带 `setTimeout` 兜底）。

## 5. 视觉与无障碍

- 配色走宿主 `--color-*` 语义变量并提供回退（深浅色都成立）；字体 `calc(var(--ui-font-size, 14px) ± Npx)`、`var(--font-sans, …)`、数字 `tabular-nums`。无渐变、发光、毛玻璃、厚重彩色卡、反复动画。
- 颜色不替代文本/图标：危险同时换警告三角图标；`aria-label` / `role` / 键盘可达；数据刷新不得夺走焦点（焦点在浮层内时冻结重建或按标记归位）。
- 设计图是像素与结构契约：对照 `demo/index.html` 的 CSS 与 designs PNG 实现；正式代码不使用样例值、Demo 工具区或重建的宿主外壳。

## 6. 数据真实性与隐私

- 不伪造数据：无数据显示 `—`（采集中）或「不适用」/不可用 + 原因；有效 0 必须保留；估算带 `≈`，部分覆盖带标注。
- 不读不存正文、按键字符、工具参数、URL、Cookie、密钥、完整路径；匿名标识只用短哈希；不新增 CDP 监听与遥测。
- 默认值：实验性补丁、T1、锚点观测、持久日志默认关；只读观测默认开。

## 7. 测试

- 新建你的 `tests/overlay-<name>.test.cjs`（`node:test` + `vm`）：用 `tests/helpers/overlay-extract.cjs` 的 `readOverlayPart('05-xxx.js')` 取你的分片原文，在 `vm` 上下文里注入需要的既有函数桩（`L` / `state` / `stale` / `FATAL` / …）与你依赖的其它新模块的桩（按冻结接口签名写最小桩；若那些分片此刻已存在，可另加一条真实联动用例）。跨 realm 断言用序列化或逐字段比较，不用 `deepEqual` 原型比较。
- 覆盖主要行为与边界：禁用态、不可用/过期态、dispose 后无残留句柄、`stale()` 守卫、移动模式不挂载、输入转义。单文件须能独立运行：`node --test tests/overlay-<name>.test.cjs`。
- 新测试文件须过 `python3 -B -m unittest tests/test_test_file_layout.py`。
- 自测：`python3 scripts/build_overlay.py && node --check overlay.js && node --test --test-reporter=tap tests/overlay-<name>.test.cjs`；另跑与你相关的既有回归（至少 `tests/overlay-sysmon.test.cjs` 与 `tests/overlay-settings.test.cjs`），不得因你的改动变红。
- 耗时类断言不得用夹具里的假 `performance.now`。

## 7b. 测试运行安全（硬约束——2026-11-28 一次违反已把机器打到死机重启）

- **每一条** `node --test` / `python3 -B -m unittest` 命令都必须包在看门狗里跑：
  `python3 -B /tmp/rc-guard/run.py "$PWD" --timeout 240 --guard -- node --test --test-reporter=tap tests/x.test.cjs`。
  Bash 工具的 `timeout` 必须设为 **330000**（要大于 `--timeout 240`）。
- **禁止**任何形式的「超时后杀进程」包装：`spawnSync(..., {timeout})`、`spawn().kill()`、shell `timeout` 命令、靠 Bash 工具超时去终止测试——都只杀得掉 `node --test` 运行器，它为每个测试文件起的子进程会成为孤儿并持续吃内存（实测 4 个孤儿合计 408GiB → 系统死机）。需要限时只能用看门狗的 `--timeout`。
- 看门狗退出码 **3** = 有进程常驻内存超过 2048MB 被整树终止，说明该用例失控：**不要重试**，先判断是断言写法问题（见下条），修掉再跑。
- 断言写法：**不要对 DOM 节点或带 `parent` / `children` / `ownerDocument` 回链的对象用 `assert.equal` / `strictEqual` / `notEqual` / `deepEqual`**——断言一旦失败，Node 会把两侧全深度展开再做差分，内存以 GB/秒增长（`[util.inspect.custom]` 拦不住）。节点身份断言写 `assert.ok(a === b, msg)` / `assert.ok(a !== b, msg)`；DOM 桩的回链字段（`parent`、`ownerDocument`、`children`）用 `Object.defineProperty` 设为不可枚举；对象比较逐字段比。
- 单独复跑一个用例：`python3 -B /tmp/rc-guard/run.py "$PWD" --timeout 120 --guard -- node --test --test-name-pattern="<用例名>" tests/x.test.cjs`。

## 8. 效率与回报

- 工具调用上限 90 次。大文件（`06` 分片 612KB、`09` 分片 214KB、`inject-main.cjs` 170KB）必须 `grep -n` 定位后 `sed -n 'a,bp'` 局部读。
- 最终回复 ≤ 450 字：实现要点、测试结果（通过/失败数，原样数字）、需要集成者在既有分片添加的钩子（精确到 file:line 与一行代码）、与冻结接口的任何偏离及理由、未实现/未验证事项。不贴大段代码。
