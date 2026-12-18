# MiniMax Code Desktop 用量状态栏

首验目标是 Desktop 3.1.26 主窗口的本地会话。公开运行时参照 `MiniMax-AI/minimax-code@787f87af`，扩展接口以目标机 `extension` 工具生成的类型和实际返回值为准。数据宿主 `minimax`（别名 `mcode`）在实机完整对账前是 `experimental`。模型名和既有额度供应商均不能用作宿主判据。

## 原生扩展

`plugins/minimax-token-usage/` 是基础包正本。两个版本使用同一个 pluginId 和 manifest name `minimax-token-usage`，预览或安装时二选一。`.minimax-plugin/plugin.json` 采用 schemaVersion 1，`hooks` 为 `["hooks/hooks.json"]`，唯一入口 `./register.tsx`。不改宿主、配置、调试授权或安装链。渲染层只依赖 SDK 和包内模块。

| 视图或事件 | 数据来源和作用域 | 缺测与刷新 |
| --- | --- | --- |
| `above-prompt` | 一行显示上下文、本轮主代理输入与输出、主会话缓存读取率和详情按钮。窄窗优先保留上下文和按钮 | 只占本插件一行，兼容 `next()`，不注册列表级钩子。点详情才打开 `minimax-token-usage-detail` |
| `pane` | 最近主轮、主会话累计、上下文构成、子代理及设置。`ctx.session.model` 仅表示下一轮模型 | 保留 `await next()` 结果。显示项、顺序和单位写入跨会话 `ctx.store`，临时轮次和查询放会话 `ctx.state` |
| `ctx.session.usage()` | 两处每次绘制重新读取。`context.window` 仅是容量，`tokens`、`percent`、`breakdown` 取最近测量值。`totals?` 是已记账主会话累计，排除子会话与 `ctx.model.complete` | 逐字段探测。零值有效，缺测显示待测或隐藏，失败可重绘恢复。压缩后允许下降。`session.measure` 仅 `invalidate()`，合并通知不累加。绘制只读，不轮询 |
| `turn.start`、`turn.complete` | 按会话、轮次、主代理标志或子代理 ID 组成键，幂等更新，限制条数。最近主轮按已知启动顺序取，子代理单列 | 区分运行中、完成、中止、错误、缺少 usage。缺失 duration 留空，无开始事件的 0 ms 无效。重载后只显示可证事件。禁止保存正文、工具参数或回答 |

原生四项为 `inputTokens`、`outputTokens`、`cacheReadTokens`、`cacheWriteTokens`。主会话缓存读取率为 `read / (input + read + write)`，先分别合计再相除。成分缺失或分母为零时隐藏，宿主可能将供应商缺失字段归零。`totals` 每次覆盖快照，不能叠加事件或数据库行。`rateLimits` 为空时不显示额度。不得用上下文变化、整轮耗时或时间戳推算实时速度、首字延迟、生成窗口或套餐消耗。

## 本地数据与宿主路由

- Python 3.8+ 标准库 `minimax_usage.py` 支持显式路径。默认候选 `~/.minimax/v2/sqlite/runtime-state.sqlite`，按实际 profile 核实，避免和 `.mavis` 旧别名双计，不按修改时间选库。只读 file URI `mode=ro`、`query_only=ON`、短忙锁超时、参数化查询、及时关闭并尊重活动 WAL。缺库、空表、权限、忙锁、损坏、结构不支持分别报告。禁止写入回退、建库、读取 raw、会话内容或认证材料。
- 对 `local_runtime_token_usage` 先查 `PRAGMA table_info`。必需列 `id, session_id, agent_name, ts, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens`。可选 `model, turn_id, reasoning_tokens, cost_usd`，缺值可空，容忍增列。每个 `id` 一条记账记录，同轮多条都保留。列表按 `(ts,id)` 稳定分页，汇总以完整 SQL `SUM` 或 `GROUP BY` 计算。当前会话按 `ctx.session.id` 精确匹配，缺身份不猜。今日为本地全部会话，按本地自然日 `[午夜, 次日午夜)`，兼容夏令时。
- UsageRecord v1 显式映射 `id` / `rowid` 和缓存列，记录键 `minimax:<id>`。保留 `source_input_tokens`。兼容 `input_total` 为原始输入加缓存读，标 `derived`，不用于原始缓存率。`output_total` 沿用输出，思考、缓存读写各自单列。`ttft_ms`、`generation_window_ms`、`output_tps` 为 `quality=unavailable, value=null`，`rate_sample.eligible=false`。
- `zusage.py` 显式路由宿主、别名、能力、库路径、来源和诊断，普通与严格 reader 均走 `_open_ro_strict`。检查 `ReadSession`、`usage-v1`、快照、常驻查询及报表。未支持操作返回 `unsupported`，不能进入另外两个宿主的分支。独立识别启动 agent，禁用旧浮层。保留原 `token_usage(scope, host)`、两个既有宿主默认行为和缺少可选模块时的兼容性。

## 可选增强包协议

基础包 `mcpServers` 为空，`hooks/enhanced.ts` 无查询按钮或 MCP 调用。`scripts/sync_minimax_plugin.py` 按白名单生成，支持临时目录和 `--check`。增强包把 `src/minimax/enhanced.ts` 放到 `hooks/enhanced.ts`，manifest 指向 `["usage.mcp.json"]`。Windows stdio 运行 `python -B ./minimax_mcp.py`，共享查询模块，不执行 `usage_mcp.py` 的启动逻辑。两包不携带密钥、数据库、`.minimax-plugin/types`、`node_modules` 或既有宿主安装链。

增强版使用 `ctx.mcp.call('minimax-usage', 'usage_summary', {scope, session_id}, {signal})`。`session_id` 固定取当前会话 ID。仅 `hover` 接收额外的 `metrics`，限定为原生统计字段。拒绝任意 SQL、路径、命令或额外参数。`content[0].text` 为 JSON 对象 `{version:1, ok:boolean, scope, session_id, observed_at_ms:number, data?:object, error?:string}`。检查 `isError`、内容类型、版本、身份、范围、时效与请求序号。去重、取消、超时，同一会话和查询范围才可复用。授权失败、缺少 Python 或 MCP 等异常只影响增强区域。重绘和鼠标悬停不发起调用，Git 与额度仅限手动查询。

| scope | data | 范围 |
| --- | --- | --- |
| `session` | `{rows,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,reasoning_tokens,cost_usd}` | 当前会话数据库汇总，保留原始计数口径 |
| `today` | 同 `session` | 本地全部会话今日 |
| `models` | `{models:[{model,...同上}]}` | 当前会话按历史模型分组 |
| `git` | `{branch,changed,staged,unstaged,untracked,conflicts}` | 仅在后端可确认当前工作区根目录时使用，无法限定则隐藏 |
| `speed` | `{speed_tps,sample_id,sample_at_ms,performance,hover_id?}` | 当前会话最近实测解码样本，速度可见时激活和主轮完成后取数 |
| `dashboard` | `{turn,session,today,project,resources,...速度字段,metric_hover_id?}` | 手动刷新，四个范围含原始构成、记录数、轮次、会话数和首末记账时间 |
| `hover` | `{hover_id?}` | 只接收会话事件合并后的原生计数、上下文和模型名称，随 MCP 进程退出丢弃 |
| `quota` | `{five_hour?:{used_percent,status,reset_ms},weekly?:{used_percent,status,reset_ms}}` | M Plan，默认关闭，启用后仍需单击查询 |

M Plan 只接收后端单独配置的对应地区订阅 Key，禁止进入 UI、参数、仓库或日志。只读 GET `https://api.minimax.cn/backend/account/token_plan/remains_percent` 或同路径 `api.minimax.io`，不跨区重试、不跟随外域跳转、不读取桌面登录令牌。解析 `base_resp.status_code` 和 `model_remains` 的 `general` 行。`current_interval_used_percent`、`current_weekly_used_percent` 直接作为已用百分比，`end_time`、`weekly_end_time` 为毫秒。两窗口独立处理，状态 1 正常、2 用尽、3 无此限制。保持既有 `src/quota/03-adapters-plan.cjs` 语义。

## 验收

1. 用 SDK `mount`、`find`、`press` 和模拟 MCP 覆盖两处 UI、设置、无后台、缺测、零值、取数失败、拒绝和串会话。纯函数验证主子交错、重复、乱序、重载和切换，不虚构 `emit`。固定输入 100、输出 40、读 60、写 40 时，缓存读取率 30%，v1 输入 160、输出 40。重复快照和对应完成事件不改变累计。
2. 隔离 SQLite 验证同轮多行、同毫秒多 ID、超过 1000 行、两会话、跨日及夏令时、缺列、增列、空表、WAL、忙锁、缺库、无写权限和损坏。覆盖显式宿主切换、旧包缺可选模块、stdio 纯 JSON、无附带进程或网络。模拟额度覆盖仅周、1016、1003、超时、过期缓存。执行定向测试、生成校验及 `python -B scripts/check_all.py --quick`，码 5 不计通过。
3. 实机须在主窗口本地会话通过内置 `extension` 工具执行 `init`、`test`、`preview`、`inspect`、`withdraw`，使用独立初始化目录与预览包绝对 `sourcePath`。记录版本、`calls`、`diagnostics`、`stale`、`keptReload` 和可见结果。核对主轮、子代理、双会话切换、仅窗口或累计变化、压缩、切模型、重载、窄窗、与其他扩展共存及撤回无残留。实机证据单列，离线通过不能替代实测。未获授权不发起付费请求或访问真实额度。
