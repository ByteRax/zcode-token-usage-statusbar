# Zero-Patch 纯原生模式

插件在**不向宿主 `app.asar` 注入任何代码**的情况下，仍以原生链路独立可用：上下文洞察/`context` 扩展、`token_usage` MCP 工具、`/usage`、`/context`、`/zusage-doctor`。本文只界定这条降级形态的可用性不变量、唤起轮询的节奏与一次性提示；注入链本身（[asar-install.md](asar-install.md)）、体检的只读纪律（[zusage-doctor.md](zusage-doctor.md)）与扩展的既有契约（[context-insights-extension.md](context-insights-extension.md)）不变。

## 1. 定义

进入 Zero-Patch 的两种方式，对用户等价：

- **用户豁免**：运行目录存在 `.plugin-overlay-optout`（卸载浮层或用户手动放置），自动安装不再尝试注入。豁免标记存在但注入仍在位时不算本模式（hook 与体检都按「注入在位」处理）。
- **无法注入**：宿主 `app.asar` 所在目录不可写（只读、权限不足），且没有待替换的安装包——pending 仍会在完全退出后完成注入，不属于本模式。判据只有目标可写性一项：`patch_install.py` 没有签名检测，签名受限造成的失败表现为通用安装失败，拿不到中性说明。

并且运行目录里没有 `inject-main.cjs`、没有 `config.json`、没有 `ext-open-request.json`（从未安装注入链，或用户清空过运行目录）。四个入口都不读这三者也能工作。

## 2. 可用性不变量

1. **`extension-main.cjs`**：激活、视图与工具注册、焦点会话追踪不依赖运行目录的任何文件。`python_path` 缺席时按解释器候选链回退（与主桥 `readCfg()` 同源）；`ext-open-request.json` 缺席时唤起文件桥只监听、不报错、不额外占周期工作。运行目录不存在时允许为监听而创建目录（既有行为），不得因此写入其它文件。
2. **`usage_mcp.py` / `token_usage`**：从插件目录独立启动，读宿主只读库；stdio 帧契约不变。
3. **`/usage`、`/context`、`/zusage-doctor`**：命令文件的取数指引在无运行目录配置时同样成立（解释器回退链 `zcode-python → python3 → python → py -3`，与 hooks 同款）。
4. 以上任一入口的失败都不得波及其余入口。

## 3. 唤起请求轮询降频

`extension-main.cjs` 的 `pollOpenRequest` 是 `fs.watch` 的兜底（Windows 上 `fs.watch` 可能漏事件）。

- 周期由 3000ms 降为 **10000ms**（常量，激活时读一次）；激活即取一次种子的行为不变。
- `fs.watch` 报 `error` 后**立即补一次轮询**（不等下一个周期），之后仍按 10000ms；不引入快轮询档。同一周期内只补一次：重建后又立刻报错的 watcher 否则会形成 error → 补轮询 → 重建 → error 的忙循环；过了周期再报 `error` 仍立即补。监听重建逻辑（轮询时发现 watcher 不在场则重建）不变。
- 激活时已在的请求文件不当成新请求（`seedOpenRequest` 去重）不变；定时器仍 `unref()`，`dispose()` 清理不变。

## 4. SessionStart 一次性提示（有界）

SessionStart hook（判定与提示逻辑在 `overlay_install.run_hook`，`hooks/session-start.py` 只转调并把结果经 `additionalContext` 输出）在处于 Zero-Patch **且原生链路就绪**时输出一次中性提示，说明当前是纯原生模式、原生扩展 / CLI / MCP 照常可用。用既有 nudge marker（`.plugin-overlay-nudge`）记账：**同一插件版本至多提示一次**。

- **触发**：`.plugin-overlay-optout` 存在，或 `run_hook()` 的结果表明本轮因目标只读或权限不足无法注入（非 pending）。远端会话、其它宿主（agent 判定非 ZCode）照旧静默。
- **原生就绪**：以 §5 体检「原生链路」三项检查全部通过为准（`overlay_install.native_chain()`：上下文扩展——manifest 声明、入口与两个视图文件在位；MCP——`.mcp.json` 声明了启动 `usage_mcp.py` 的服务、脚本在位且文本里声明 `token_usage`；命令——三份命令文件在位）。任一缺失则不提示（不谎称就绪）。
- **记账**：marker 内容为已提示过的插件版本；版本相同不再提示，版本不同（升级后）再提示一次并改写 marker。**先把版本写进 marker 再发提示**——marker 写不进去就不发，否则只读运行目录下每个会话都会提示一遍。安装成功后 `clear_markers` 仍清除它——之后再次进入 Zero-Patch 会再提示一次。只剩 Claude manifest 的副本读不到插件版本，无从记账，同样不提示。
- **「无法注入」分支的呈现**：目标不可写时既有的「自动安装未完成」故障提醒照旧发出，中性说明随同一条提示**附上一次**；中性说明文本自身不含安装指引。豁免分支只发中性说明。
- **诊断**：提示发出时在 `plugin-session-start.json` 的 `host` 里记 `zeroPatch: true`。
- **与 optout 静默出口的关系**：这是 optout 下唯一允许的会话提示；其它故障提示在 optout 下仍只走 stderr。提示文字不含安装指引、不劝用户重新开启注入。
- 提示失败（marker 写不进去、构造异常）一律静默，绝不让 hook 抛错或非零退出。

## 5. 体检的原生链路段

`overlay_install.py doctor`（`/zusage-doctor` 背后）新增「原生链路」一组检查，全部只读：

| 检查 | OK | WARN |
|---|---|---|
| 上下文扩展 | manifest 声明扩展且入口与视图文件在位 | 声明缺失或文件缺失 |
| MCP | `.mcp.json` 声明的启动脚本在位，且 `usage_mcp.py` 文本里声明了 `token_usage`（`.mcp.json` 只声明服务，不出现工具名） | 任一缺失 |
| 命令 | `/usage`、`/context`、`/zusage-doctor` 三份命令文件在位 | 任一缺失 |

- **运行模式结论行**：注入不可用（optout 存在，或未注入且目标不可写、无待替换包）**且**原生链路三项全 OK 时，输出中性信息行 `[INFO] 运行模式：Zero-Patch 纯原生模式（原生扩展 / CLI / MCP 就绪）`。注入在位时不输出（状态条模式）；原生链路未就绪时不输出。
- `[INFO]` 是新增的中性级别：不计入 OK/WARN/FAIL 的统计字典与汇总行，不进建议动作。本段的三条检查本身按结果计入 OK/WARN——健康安装的汇总行因此比此前多 3 个 OK。原生链路的 WARN 带既有的「重新安装」建议动作（去重）。
- 体检把带着一次性中性说明的会话启动记录记为 OK，不判成「故障提示」。
- doctor 的只读纪律不变（落盘仅 `target_writable` 的建后即删探针与监控去重锁的试取，不读凭据）。

## 6. 验收场景

| 场景 | 期望与验证 |
|---|---|
| 扩展独立激活 | 隔离 HOME + 空运行目录（无 `config.json`/`ext-open-request.json`/`inject-main.cjs`）下 `activate()` 成功，视图与工具注册齐全，无未捕获异常 |
| 轮询降频 | 激活后周期定时器间隔为 10000ms；watcher `error` 后立即补一次轮询；`dispose()` 后无残留定时器 |
| 一次性提示 | 临时运行目录 + optout + 原生文件在位：首次 SessionStart 输出一条 `additionalContext`；同版本第二次起不再输出；改 marker 版本后再输出一次；原生文件缺失时不输出 |
| 非刷屏 | 连续 10 次 hook 调用只有 1 次带提示；optout 下其它故障提示仍只走 stderr |
| 体检 | Zero-Patch + 原生就绪 → 含 `[INFO] 运行模式：Zero-Patch 纯原生模式（原生扩展 / CLI / MCP 就绪）`；注入在位时不含该行；`[INFO]` 不改变既有 OK/WARN/FAIL 计数 |
| MCP / 命令 | 无运行目录配置时 `usage_mcp.py` 的 `token_usage` 可调（stdio 帧契约用例复验）；三份命令文件的存在性有守护 |

自动化入口：`tests/extension-zero-patch.test.cjs`、`tests/test_zero_patch_mode.py`。扩展进程的真实激活与视图唤起需桌面验收。
