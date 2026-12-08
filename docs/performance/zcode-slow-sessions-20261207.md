# ZCode 慢会话只读排查报告（2026-12-07）

> 交接对象：Antigravity（接手继续排查）。本报告全部结论来自只读查询，未改库、未改代码、未动宿主。

## 1. 结论摘要（按耗时占比从大到小）

1. **模型生成时间是大头**：5 天轮次累计 168.0h，模型请求时间去重后占 80.9%（135.9h）；其中生成（首 token 之后）按请求求和 90.07h（≈53.6%），首字等待（TTFT）45.88h（≈27.3%）。
2. **GLM-5.3-Flash 单请求代价最高**：3111 次完成请求耗 TTFT 21.12h + 生成 19.39h ≈ 40.5h（占全部模型请求时间约 30%），但请求量只占 16.7%（3111/18676 个有 TTFT 的完成请求）；它的 TTFT P50 7.1s / P90 66.6s / 最差 606.4s，平均生成速度 83.9 t/s（对照：FlashX 169.8 t/s、deepseek-v4.1-flash 458.3 t/s）。
3. **12-02 傍晚（约 17–21 点）存在服务端慢窗口**：该时段 TTFT 全模型 P90 冲到 118s（其余时段多为 6–47s），并出现 1302 限流报错（12-02 18:43、19:24）；当日 249 轮共 56.81h，是 5 天最重的一天。窗口内 rate_limited 终态错误共 10 次（GLM-5.4×7、FlashX×3）。
4. **子代理会话贡献 41.9%**：369 个子会话 / 406 轮 / 70.39h；另有 43 个「≥100 次模型请求」的超长 goal 轮合计 47.63h（占总量 28.4%），单轮最高 557 次请求、604 次工具调用、3.37h。
5. **工具时间 32.11h（19.1%），几乎全是 Bash（29.68h）**；≥2 分钟的长命令 235 次共 14.74h（其中 200 次 2–3 分钟命令占 10.40h，10 次跑满 10 分钟上限占 1.67h）。**等人/空隙可以排除**：全窗口空隙只有 8.3 分钟（0.1%），`approval_status` 全库只有 `none`，没有任何等审批记录。

另：重试浪费估算约 **4.6h**（590 个带 `retry_count>0` 的完成请求，平均比同类无重试请求多花的时间求和）；最终失败的模型请求共 27 次合计约 41 分钟。**本插件（状态条）无嫌疑**：插件不在请求链路上，且空隙/卡顿类证据为零。

## 2. 数据口径

- **库**：`~/.zcode/cli/db/db.sqlite`（`~/.zcode/cli/config.json` 未设 `storage.sessionDbPath`，用默认主库）。全程 `sqlite3 -readonly` / Python `sqlite3.connect("file:...?mode=ro", uri=True)`，库为 WAL 模式，另有 -shm/-wal 在写，未做任何写操作。
- **时间窗口**：`now - 5d` = 2026-12-02 11:28:08 → 2026-12-07 11:28:08（Asia/Shanghai，+08）。turn 按它的 `started_at` 落窗。
- **排除**：当前会话 `sess_ec0249e0-a379-4c97-b52a-04475802396b`（正在跑）。并行会话 `sess_6c7e1c71-...` 在分析时也活跃（今天 11:10–11:26 的 4 个小轮），按任务要求保留。
- **样本量**：403 个会话（主会话 34 + 子代理会话 369）、1035 轮（主 629 / 子 406）、完成/取消/报错 = 995/29/11；模型请求 23552 行（完成 18676 行有 TTFT）；工具调用 29711 行。
- **已知口径限制**：
  - `turn_usage` 的行在轮结束时才落库（库里没有任何 `status='running'` 或 `completed_at IS NULL` 的行，连当前正在跑的会话也没有），所以「正在运行中的轮」对这类离线分析天然不可见，只能看到已结束的轮。
  - 168.0h 是各轮 `duration_ms` 的简单求和，主会话与其子代理并行执行，**真实墙钟时间小于该值**。
  - 模型/工具时间去重采用「区间并集」：同一轮内多条请求/调用时间区间重叠只算一次。因此模型 135.9h + 工具 32.1h > 轮总和的对应部分（有并行重叠），空隙 = 轮长 − (模型∪工具) 并集，恒 ≥0。
  - `model_usage.input_tokens` **已包含**缓存 token（验证：GLM-5.4 avg_input 263k ≈ avg_cache_read 259k；claude 的 input 4.078M ≈ cache_read 3.817M + cache_creation 0.262M）。缓存命中率 = cache_read/input ≈ 5153M/5339M ≈ **96.5%**，fresh input ≈ 186M token / 5 天。
  - `attempt_index` 全为 0：失败尝试不单独成行，只以完成行上的 `retry_count` 计数；重试浪费只能估算（见 §3b）。
  - P50/P90/P99 为 Python 侧最近秩分位（`sorted[n·q]`），SQLite 无内置分位函数。

## 3. 原因分类表

### 3a. 逐轮主因（互斥，按轮 `duration_ms` 归桶）

| 主因 | 轮数 | 总时长 | 占比 | 判定方法 |
|---|---|---|---|---|
| 模型-生成主导 | 701 | 126.67h | 75.4% | 模型并集时间为最大分量且 Σ生成 ≥ ΣTTFT |
| 模型-首字等待主导 | 253 | 26.75h | 15.9% | 模型并集最大且 ΣTTFT > Σ生成 |
| 工具主导 | 81 | 14.61h | 8.7% | 工具并集时间 > 模型并集时间 |
| 空隙主导（等人/排队/卡顿） | **0** | 0.0s | 0.0% | 空隙 > 模型且 > 工具；全窗口空隙总计仅 8.3 分钟，没有任何轮空隙 >60s |

### 3b. 重试与报错（非互斥的叠加计数）

- 590 个完成请求 `retry_count>0`：Flash 181 个（均 80.8s vs 同模型无重试 39.5s → 多花 ≈2.08h）、FlashX 282 个（32.4s vs 11.8s → ≈1.61h）、5.4 125 个（46.2s vs 19.4s → ≈0.93h），合计 **≈4.6h**。单轮 `model_retry_count` 最高 33 次；带重试/报错标记的轮 262 个（其整轮时长合计 77.58h，此数只表示「这些轮经历过重试」，不代表损失量）。
- 最终失败请求 27 次：`server_error`×10（22.1m+1.6m）、`rate_limited`×10（5.6m+2.1s）、`network_error`×3（≈7.7m）、`model_error`×3（≈3.6m）、`unknown`×1。1302 限流文案样本 6 条：12-02 18:43、12-02 19:24、12-03 17:50、12-03 17:54、12-04 10:24、12-05 03:38。
- 轮级：`error` 11 轮共 ≈74 分钟（全是 `UNKNOWN_ERROR/UNKNOWN_ERROR`，最长 44.2m，见 §6-7）；`cancelled` 29 轮共 9.97h（用户主动停，含 3.19h 的 Market Center 轮）。

### 3c. 上下文

- 单请求上下文（`input_tokens`，含缓存）按模型 P50：GLM-5.4 262k、FlashX 171k、Flash 163k、deepseek 194k；P90 最高 FlashX 454k；最大 ≈846k。整体是「大上下文 + 高缓存命中（96.5%）」形态。
- 窗口内 `context_exceeded=1` 的轮：**0**；发生过压缩（`session.time_compacting` 非空）的会话：**0**。上下文从未触顶，也没有压缩事件。

### 3d. 工具

见 §5 工具对比表。要点：Bash 29.68h（占工具时间 92%）；≥2min 长命令 235 次 14.74h（2–3min：200 次/10.40h；3–10min：25 次/2.67h；≈10min 顶格：10 次/1.67h，全部 `exit=0`、输出仅 138B–32KB）；Bash `exit_code≠0` 529 次；**全窗口零 `truncated=1`**。

### 3e. 等人

不成立。`approval_status` 全库只有 `none`（168150 行）；空隙并集 8.3 分钟/5 天，0 个轮空隙 >60s。

### 3f. 循环

Top1 轮 557 次模型请求 + 604 次 Bash（3.37h，平均 21.8s/请求）；≥100 请求的轮 43 个共 47.63h；≥30 请求的轮 168 个共 91.89h（54.7%）。这是 goal 模式的固有形态，是否含失控循环需要命令序列证据（当前缺，见 §6-6）。

### 3g. 子会话

369 个子会话、406 轮、70.39h、**占 41.9%**。最长子会话 1.46h（Pet 3.0 角色 F 单轮）、1.40h/1.32h/1.20h/1.20h 随后，多为「整任务交给一个子代理跑一整轮」的形态。

## 4. Top 慢 turn / 慢会话

### Top 20 慢轮（模型/工具为区间并集去重，TTFT 为逐请求求和）

| # | 轮长 | 模型 | ΣTTFT | 工具 | 空隙 | 请求数 | 工具数 | 输出tok | 会话(尾12位) | 轮ID(尾12位) | 标题 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 3.37h | 2.61h | 53.7m | 45.7m | 2.5m | 557 | 604 | 481755 | 2308b2bb400b | 28f3d74ec24c | ZCode Pet 3.0 智能伙伴升级实施 |
| 2 | 3.20h | 2.82h | 32.8m | 22.6m | 2.8m | 454 | 566 | 639869 | 1a9c95d91872 | 0d250344ada7 | Fastfetch硬件传感器增强与资源中心开发 |
| 3 | 3.19h | 1.86h | 28.8m | 1.33h | 2.9m | 567 | 661 | 471386 | e8e768ea905f | 4a2a52702321 | 实施 ZCode Market Center V3.0（cancelled） |
| 4 | 2.23h | 1.87h | 34.9m | 21.4m | 2.4m | 501 | 576 | 517456 | 3d8c6bb23cbd | 9a709dc14c40 | zcode-pet 升级包多Agent自动实施（cancelled） |
| 5 | 1.96h | 1.53h | 15.4m | 25.8m | 1.9m | 196 | 356 | 448422 | 87207f12cfef | 86e5fdf80376 | check_all.py 性能优化 Goal |
| 6 | 1.94h | 1.16h | 14.0m | 46.9m | 0.1m | 173 | 245 | 236762 | c7af1f9fa6b4 | 8913bf342821 | 优化全量 Node 套脚本运行时间 |
| 7 | 1.73h | 1.25h | 21.1m | 29.2m | 1.5m | 245 | 307 | 339879 | e8e768ea905f | 42f82ff9c865 | 实施 ZCode Market Center V3.0 |
| 8 | 1.65h | 1.52h | 17.0m | 7.5m | 1.6m | 199 | 296 | 325664 | c7af1f9fa6b4 | 36a8406ecac8 | 优化全量 Node 套脚本运行时间 |
| 9 | 1.52h | 1.18h | 19.2m | 20.1m | 1.3m | 247 | 286 | 268659 | 2308b2bb400b | 19bc98fe3c4d | ZCode Pet 3.0 智能伙伴升级实施 |
| 10 | 1.46h | 1.11h | 9.4m | 20.5m | 0.9m | 207 | 218 | 204088 | 2e32297ba3d4 | fc5fdcf89843 | Pet 3.0 角色 F 子代理 |
| 11 | 1.42h | 0.82h | 10.6m | 36.2m | 1.1m | 170 | 180 | 207556 | 2308b2bb400b | d5304e7bb401 | ZCode Pet 3.0 智能伙伴升级实施 |
| 12 | 1.32h | 0.98h | 20.1m | 20.2m | 0.8m | 222 | 260 | 79512 | 7cc5d30bea82 | f6f8eee967b4 | 性能 harness 工程师（子代理） |
| 13 | 1.26h | 1.02h | 13.9m | 15.2m | -0.7m* | 209 | 236 | 241431 | 2308b2bb400b | 09d95d5f5408 | ZCode Pet 3.0 智能伙伴升级实施 |
| 14 | 1.25h | 1.01h | 9.8m | 14.4m | 1.1m | 180 | 206 | 284819 | 2308b2bb400b | 863a0f040719 | ZCode Pet 3.0 智能伙伴升级实施 |
| 15 | 1.24h | 1.16h | 14.5m | 4.8m | 0.4m | 53 | 99 | 78242 | e281f004a485 | 98ab42d31567 | 状态条设置中心 V2 无人值守优化 |
| 16 | 1.21h | 1.10h | 27.5m | 6.5m | 1.0m | 229 | 257 | 170829 | 1a9c95d91872 | ca5432e25451 | Fastfetch硬件传感器增强 |
| 17 | 1.20h | 1.20h | 39.2m | 0.2m | 0.1m | 24 | 58 | 87794 | 4010f5bb731c | b87a13a4c6a0 | Fastfetch 子代理 A06（TTFT 主导） |
| 18 | 1.13h | 0.17h | 1.2m | 58.0m | -0.02m* | 110 | 121 | 44370 | 5336fb92c54d | ac81369b8052 | Review zcode-token-usage-statusbar（工具主导） |
| 19 | 1.12h | 1.11h | 26.3m | 1.2m | 0.2m | 46 | 108 | 90034 | 8c12d83f189b | 77e02949c1c8 | Fastfetch 子代理 A07（TTFT 主导） |
| 20 | 1.10h | 1.07h | 38.6m | 3.7m | 0.4m | 41 | 157 | 75984 | 30aba8b0f3ad | 1215fce64272 | Fastfetch 子代理 A08（TTFT 主导） |

\* 空隙为负 = 模型区间与工具区间部分重叠（流式输出未结束就起了工具），属正常。

完整 ID 规则：会话 `sess_*`、轮 `turn_*`，表中为尾部 12 位，SQL 见 §7-Q4 可还原全 ID。

### Top 10 慢会话（窗口内轮时长求和）

| 会话 | 总时长 | 轮数 | 子会话 | 标题 |
|---|---|---|---|---|
| sess_40c1aa16-bed7-491f-8e38-e8e768ea905f | 20.03h | 129 | 否 | 实施 ZCode Market Center V3.0 市场行情中心 |
| sess_80bc42c2-e56e-4739-a819-2308b2bb400b | 17.42h | 52 | 否 | ZCode Pet 3.0 智能伙伴升级实施 |
| sess_8892051e-ea4a-4923-82e6-3d8c6bb23cbd | 9.87h | 89 | 否 | zcode-pet 升级包多Agent自动实施 |
| sess_75fb2a9c-ecd2-471f-8007-1a9c95d91872 | 8.92h | 39 | 否 | Fastfetch硬件传感器增强与资源中心开发 |
| sess_b5b0295d-de72-4193-9e7f-20616a0ded03 | 7.18h | 68 | 否 | 分析智谱额度重置卡请求 |
| sess_2aae8265-99a7-42fb-89f3-c7af1f9fa6b4 | 4.08h | 6 | 否 | 优化全量 Node 套脚本运行时间 |
| sess_95cceef7-73ff-4dee-92f5-87207f12cfef | 3.38h | 24 | 否 | check_all.py 性能优化 Goal 模式执行 |
| sess_3939b471-7a9f-4a0a-b5e9-e281f004a485 | 2.59h | 5 | 否 | ByteRax 状态条设置中心 V2 无人值守优化 |
| sess_76409167-e262-4628-ae7a-6fd0836d5347 | 2.57h | 24 | 否 | 同步上游 zcode-lagfix 功能 |
| sess_774acfeb-bb4d-40d2-a081-642c1d8cc77b | 2.46h | 12 | 否 | 按 GOAL.md 执行完整开发交付 |

### 按天趋势（+08，12-02 自 11:28 起、12-07 至 11:28 止均为半天）

| 日期 | 轮数 | 总时长 | 均值 | 会话数 |
|---|---|---|---|---|
| 12-02 | 249 | 56.81h | 13.7m | 114 |
| 12-03 | 307 | 48.36h | 9.5m | 122 |
| 12-04 | 283 | 37.98h | 8.1m | 103 |
| 12-05 | 169 | 18.44h | 6.5m | 62 |
| 12-06 | 17 | 5.34h | 18.8m | 12 |
| 12-07 | 10 | 1.10h | 6.6m | 3 |

按小时看：turn 均值的高峰小时（12-04 11 点 40.9m、12-06 12 点 46.8m 等）都是 goal 长轮效应，同时段 TTFT P90 只有 5–9s，**不是**模型变慢；唯一的模型侧异常小时是 **12-02 18 点**（TTFT all-P90 118s、Flash P50 40s、303 次 Flash 请求）。

## 5. 模型对比表 / 工具对比表

### 模型对比（窗口内 `model_usage`，时长为完成请求）

| provider / model | 请求数 | 时长P50 | P90 | TTFT P50 | P90 | TTFTΣ | 生成Σ | avg_in | 平均 t/s | retry>0 | error |
|---|---|---|---|---|---|---|---|---|---|---|---|
| account:…-plan / GLM-5.4 | 10303 | 12.8s | 39.3s | 3.7s | 8.6s | 14.75h | 35.14h | 263k | 98.5 | 126 | 11 |
| account:…-plan / GLM-5.3-Flash | 4369 | 18.2s | 1.8m | 7.1s | **66.6s** | **21.12h** | 19.39h | 162k | 83.9 | 181 | 11 |
| account:…-plan / GLM-5.3-FlashX | 7357 | 7.5s | 25.8s | 3.0s | 9.5s | 8.91h | 13.69h | 197k | 169.8 | 284 | 4 |
| new-provider / deepseek-v4.1-flash | 1456 | 5.9s | 13.5s | 3.5s | 7.9s | 46.1m | 32.0m | 181k | 458.3 | 0 | 1 |
| 630149e2… / claude-sonnet-5-5 | 38 | 14.7s | 32.1s | 10.8s | 17.2s | 8.4m | 3.9m | 117k | 165.5 | 0 | 0 |
| new-provider / MiniMax-M4 | 29 | 12.8s | 30.8s | 10.5s | 28.4s | 4.8m | 0.8m | 255k | 405.0 | 0 | 0 |

全模型 TTFT 分布：P50 3.7s / P90 14.6s / P99 114.0s / 最差 606.4s。最慢单请求 Top12 里 11 个是 GLM-5.3-Flash（TTFT 122.8s–606.4s 或长生成 6.5–13.4m）。

### 工具对比（窗口内 `tool_usage`）

| 工具 | 次数 | 总时长 | P50 | P90 | 最长 | error | exit≠0 | 输出 |
|---|---|---|---|---|---|---|---|---|
| Bash | 18305 | 29.68h | 0.1s | 8.8s | 10.0m | 33 | 529 | 41.1MB |
| WebFetch | 12 | 3.0m | 3.9s | 12.2s | 1.1m | 0 | 0 | — |
| WebSearch | 10 | 2.2m | 11.1s | 18.3s | 23.0s | 0 | 0 | — |
| Read | 5162 | 1.6m | <0.1s | <0.1s | 1.2s | 42 | 0 | 54.3MB |
| Edit | 3971 | 1.3m | <0.1s | <0.1s | 0.5s | 193 | 0 | 0.8MB |
| Write | 951 | 50.9s | <0.1s | 0.1s | 0.5s | 10 | 0 | 0.2MB |
| Agent(派子代理) | 369 | 39.8s | 0.1s | 0.3s | 1.0s | 0 | 0 | — |

Bash 长尾分桶：2–3min 200 次/10.40h；3–10min 25 次/2.67h；**≈10min 顶格 10 次/1.67h**（全部 `exit=0`、输出 138B–32KB、`truncated=0`）。顶格样本：sess_…3d8c6bb23cbd turn_ec7dc80c…（12-03 01:12，输出 563B）、sess_…1a9c95d91872 turn_63bcabb4…（12-03 07:02，输出 401B）。

## 6. 待排查清单（给 Antigravity）

### 6-1.【高】GLM-5.3-Flash 的 TTFT 长尾与低速
- **怀疑点**：服务端对该模型档位的排队/性能；不是网络（同窗口其他模型正常）。
- **证据**：TTFT P50 7.1s、P90 66.6s、最差 606.4s；平均生成 83.9 t/s（FlashX 169.8）；TTFTΣ+生成Σ≈40.5h，占模型请求总时间约 30%，请求量只占 16.7%（3111/18676 个有 TTFT 的完成请求）。
- **验证 SQL**（§7-Q5、Q6）：分小时看 Flash 与 FlashX 的 TTFT P50/P90 对照——若 Flash 慢而 FlashX 快，锁定服务端该模型档位。
- **归属**：模型服务端。
- **优先级**：高。

### 6-2.【高】12-02 17:00–21:00 慢窗口
- **怀疑点**：服务端限流/降速（晚间高峰），叠加本地多会话并发高负载。
- **证据**：该时段 TTFT all-P90 118s、Flash P50 40s；1302 限流报错 12-02 18:43、19:24；全窗口最慢单请求 TTFT 606.4s/567.9s/421.8s 三条全部始于 12-02 17:45（Fastfetch 子代理 A06/A07/A08，对应 Top20 第 17/19/20 名）。
- **验证 SQL**（§7-Q6）：按小时输出 TTFT P50/P90 与请求数，核对 12-02 17/18/19/20 四个小时；再对照 §7-Q8 的限流报错时间戳。
- **归属**：模型服务端为主；本地 59 轮/小时的并发是放大器。
- **优先级**：高。

### 6-3.【中】200 次「2–3 分钟」Bash 长命令（10.40h）
- **怀疑点**：用户/工具链行为——疑似 `check_all.py` 全量/quick、git 同步、依赖安装、等待循环类命令。**命令文本不在任何数据源里**（见 6-4 的取证限制），无法直接定罪。
- **证据**：§7-Q9 分桶 SQL；200 次集中在 12-02～12-03 的 goal 会话（top 会话均命中）。
- **验证**：对进行中的会话实时抽查 Bash 入参；或在未来版本把命令首行写进 `tool_usage`/日志（宿主能力，需另行立项）。
- **归属**：用户操作模式 + 工具链（与插件无关）。
- **优先级**：中。

### 6-4.【中】10 次「跑满 10 分钟上限」的 Bash（1.67h，exit=0）
- **怀疑点**：等待型命令（轮询/until 循环）跑满 600s；`exit=0` 说明要么命令自带超时归零，要么宿主超时后仍报 0——宿主超时语义值得核对。
- **证据**：10 次 `duration_ms∈[599000,601500]`、`exit_code=0`、输出 138B–32KB，分布在 8 个会话（§7-Q9）。
- **验证 SQL**：§7-Q9 列出全部 10 次的会话/轮/时间；命令文本取证同 6-3（当前不可得）。
- **归属**：用户操作（命令写法）为主；宿主超时 exit 语义待核。
- **优先级**：中。

### 6-5.【中】sess_8892051e（zcode-pet 升级包）缓存反复失效
- **怀疑点**：上下文构造策略（每次重建大上下文）或服务端缓存 TTL/未命中；费用与 TTFT 双杀。
- **证据**：12-03 10:05–14:21 该会话多次发出 700–850k **fresh**（非缓存）token 请求（正常请求 fresh 多 <50k），如 turn_b1e88f28… 在 11:05–11:07 连续 3 次 ≈750k fresh。
- **验证 SQL**：§7-Q10（fresh = input−cache_read−cache_creation >100k 的请求清单）。
- **归属**：ZCode 宿主的上下文组装 / 模型服务端缓存，二选一，需对照请求体（rollout 缺失，同 6-3 取证限制）。
- **优先级**：中。

### 6-6.【中】单轮 500+ 请求的 goal 轮是否失控循环
- **怀疑点**：Top1 轮 557 请求/604 Bash/3.37h，Top3 轮 567 请求；可能是任务规模使然（并行会话记忆里这些 goal 确实巨大），也可能存在重复命令循环。
- **证据**：§7-Q11（≥100 请求的轮 43 个/47.63h）。**命令序列证据缺失**：`~/.zcode/cli/rollout/` 只保留 3 个最新会话（50MB），历史轮无法复盘。
- **验证**：等下一次长 goal 轮运行时实时导出该轮 `tool_usage` 时间线（§7-Q12 可当模板），或提前给 rollout 配置更长保留。
- **归属**：用户流程为主，暂不能排除失控循环。
- **优先级**：中。

### 6-7.【低】11 个 UNKNOWN_ERROR 轮（≈74 分钟）
- **怀疑点**：错误明细未进 `turn_usage`（只有 `unknown_error/UNKNOWN_ERROR`）；真实原因可能在 `model_usage.error_message` 或日志。
- **证据**：最长 sess_76409167 turn_80d0e008…（12-03 14:52，44.2m）；11 轮集中在 12-03～12-05。
- **验证 SQL**：§7-Q13 按 session_id+时间范围查 `model_usage.error_message`；必要时 grep `~/.zcode/cli/log/zcode-2026-12-0{3,4,5}.jsonl`。
- **归属**：待定（模型服务端/宿主）。
- **优先级**：低。

### 6-8.【低】29 个 cancelled 轮共 9.97h
- **证据**：含 3.19h Market Center 轮（12-04 11:29）与 2.23h pet 轮（12-02 18:51）。
- **归属**：用户主动停止，非故障；列出来只是说明这部分时长属于「决策放弃」。
- **优先级**：低（无需行动）。

### 6-9.【信息】本插件与「等人」排除
- 插件不在请求链路：全窗口空隙 8.3 分钟、0 轮空隙>60s、`approval_status` 只有 `none`（无审批等待记录）——插件与宿主卡顿均无证据。
- 当前在跑任务：**库中不存在**未完成轮（`status='running'`/`completed_at IS NULL` 均为 0 行——轮次行在结束时才落库）。分析时刻最新活跃的是本会话与 sess_6c7e1c71（今天 11:10–11:26 的 4 个小轮，均已完成）。若 Antigravity 要抓「正在跑的轮」，只能连 CDP/实时接口，离线库里没有。

## 7. 附录：SQL 原文（sqlite3 -readonly 可直接跑）

窗口统一为 `strftime('%s','now')*1000-5*86400000`；排除当前会话按需替换 `sess_ec0249e0-a379-4c97-b52a-04475802396b`。

```sql
-- Q1 总览：会话/轮/总时长/状态
SELECT COUNT(DISTINCT t.session_id) sessions, COUNT(*) turns,
       SUM(t.duration_ms)/3.6e6 tot_h
FROM turn_usage t
WHERE t.started_at >= strftime('%s','now')*1000 - 5*86400000
  AND t.session_id != 'sess_ec0249e0-a379-4c97-b52a-04475802396b';

-- Q2 状态分布
SELECT status, COUNT(*) FROM turn_usage
WHERE started_at >= strftime('%s','now')*1000 - 5*86400000
  AND session_id != 'sess_ec0249e0-a379-4c97-b52a-04475802396b' GROUP BY status;

-- Q3 分位数（SQLite 无内置分位，取时长后在 Python 里 sorted[int(q*(n-1))]；
--    提取用本查询）
SELECT duration_ms FROM turn_usage
WHERE started_at >= strftime('%s','now')*1000 - 5*86400000
  AND session_id != 'sess_ec0249e0-a379-4c97-b52a-04475802396b'
ORDER BY duration_ms;

-- Q4 Top20 慢轮（并集去重需在 Python 里做区间合并；纯 SQL 版本给原始分量）
SELECT t.session_id, t.turn_id, t.duration_ms,
       (SELECT SUM(m.duration_ms) FROM model_usage m
         WHERE m.session_id=t.session_id AND m.turn_id=t.turn_id) model_ms_sum,
       (SELECT SUM(m.time_to_first_token_ms) FROM model_usage m
         WHERE m.session_id=t.session_id AND m.turn_id=t.turn_id) ttft_sum,
       (SELECT SUM(u.duration_ms) FROM tool_usage u
         WHERE u.session_id=t.session_id AND u.turn_id=t.turn_id) tool_ms_sum,
       t.model_request_count, t.tool_call_count
FROM turn_usage t
WHERE t.started_at >= strftime('%s','now')*1000 - 5*86400000
  AND t.session_id != 'sess_ec0249e0-a379-4c97-b52a-04475802396b'
ORDER BY t.duration_ms DESC LIMIT 20;

-- Q4b Top10 慢会话
SELECT t.session_id, s.title, s.directory, s.parent_id,
       COUNT(*) turns, SUM(t.duration_ms)/3.6e6 tot_h
FROM turn_usage t JOIN session s ON s.id=t.session_id
WHERE t.started_at >= strftime('%s','now')*1000 - 5*86400000
  AND t.session_id != 'sess_ec0249e0-a379-4c97-b52a-04475802396b'
GROUP BY t.session_id ORDER BY tot_h DESC LIMIT 10;

-- Q5 模型分组对比
SELECT provider_id, model_id, COUNT(*) n,
       AVG(duration_ms) avg_dur, AVG(time_to_first_token_ms) avg_ttft,
       AVG(input_tokens) avg_in, AVG(cache_read_input_tokens) avg_cr,
       AVG(output_tokens*1.0/MAX(1,duration_ms-time_to_first_token_ms)*1000) avg_tps,
       SUM(retry_count>0) retry_rows, SUM(status='error') errs
FROM model_usage
WHERE started_at >= strftime('%s','now')*1000 - 5*86400000
  AND session_id != 'sess_ec0249e0-a379-4c97-b52a-04475802396b'
  AND status='completed'
GROUP BY provider_id, model_id ORDER BY n DESC;

-- Q6 按小时 TTFT 趋势（P 值 Python 侧算，这里给原料）
SELECT model_id, started_at, time_to_first_token_ms, duration_ms
FROM model_usage
WHERE started_at >= strftime('%s','now')*1000 - 5*86400000
  AND session_id != 'sess_ec0249e0-a379-4c97-b52a-04475802396b'
  AND status='completed' AND time_to_first_token_ms IS NOT NULL;

-- Q7 重试代价（对照同模型无重试均速）
SELECT model_id, COUNT(*) n, AVG(duration_ms) avg_retry
FROM model_usage
WHERE started_at >= strftime('%s','now')*1000 - 5*86400000
  AND session_id != 'sess_ec0249e0-a379-4c97-b52a-04475802396b'
  AND status='completed' AND retry_count>0 GROUP BY model_id;
-- 对照：同查询去掉 retry_count>0 换 =0

-- Q8 限流/报错明细
SELECT provider_id, model_id, error_type, error_code, error_message, started_at
FROM model_usage
WHERE started_at >= strftime('%s','now')*1000 - 5*86400000
  AND session_id != 'sess_ec0249e0-a379-4c97-b52a-04475802396b'
  AND status='error' ORDER BY started_at;

-- Q9 长Bash分桶 + 10分钟顶格清单
SELECT CASE WHEN duration_ms>=120000 AND duration_ms<300000 THEN '2-3m'
            WHEN duration_ms>=300000 AND duration_ms<590000 THEN '3-10m'
            WHEN duration_ms>=590000 THEN '~10m-cap' END bucket,
       COUNT(*) n, SUM(duration_ms)/3.6e6 tot_h
FROM tool_usage
WHERE started_at >= strftime('%s','now')*1000 - 5*86400000
  AND session_id != 'sess_ec0249e0-a379-4c97-b52a-04475802396b'
  AND tool_name='Bash' AND duration_ms>=120000 GROUP BY bucket;

SELECT session_id, turn_id, started_at, duration_ms, exit_code, output_bytes
FROM tool_usage
WHERE started_at >= strftime('%s','now')*1000 - 5*86400000
  AND session_id != 'sess_ec0249e0-a379-4c97-b52a-04475802396b'
  AND tool_name='Bash' AND duration_ms>=599000 AND duration_ms<=601500;

-- Q10 fresh input 异常（缓存失效嫌疑）
SELECT session_id, turn_id, model_id, started_at,
       input_tokens - cache_read_input_tokens - cache_creation_input_tokens AS fresh
FROM model_usage
WHERE started_at >= strftime('%s','now')*1000 - 5*86400000
  AND session_id != 'sess_ec0249e0-a379-4c97-b52a-04475802396b'
  AND status='completed'
  AND input_tokens - cache_read_input_tokens - cache_creation_input_tokens > 100000
ORDER BY fresh DESC;

-- Q11 高请求轮（循环嫌疑）
SELECT session_id, turn_id, model_request_count, duration_ms
FROM turn_usage
WHERE started_at >= strftime('%s','now')*1000 - 5*86400000
  AND session_id != 'sess_ec0249e0-a379-4c97-b52a-04475802396b'
  AND model_request_count >= 100 ORDER BY duration_ms DESC;

-- Q12 单轮时间线模板（把 :sid/:tid 换成目标轮）
SELECT 'M' src, started_at, completed_at, duration_ms, time_to_first_token_ms,
       provider_id, model_id, status, retry_count, error_type
FROM model_usage WHERE session_id=:sid AND turn_id=:tid
UNION ALL
SELECT 'T', started_at, completed_at, duration_ms, time_to_first_output_ms,
       tool_name, '', status, retry_count, error_type
FROM tool_usage WHERE session_id=:sid AND turn_id=:tid
ORDER BY started_at;

-- Q13 UNKNOWN_ERROR 轮的模型侧报错
SELECT m.session_id, m.turn_id, m.provider_id, m.model_id, m.error_type,
       m.error_code, m.error_message, m.started_at
FROM model_usage m JOIN turn_usage t
  ON t.session_id=m.session_id AND t.turn_id=m.turn_id
WHERE t.started_at >= strftime('%s','now')*1000 - 5*86400000
  AND t.session_id != 'sess_ec0249e0-a379-4c97-b52a-04475802396b'
  AND t.status='error';

-- Q14 未完成轮（当前为 0 行：轮次行只在结束时落库）
SELECT t.session_id, t.turn_id, t.status, t.started_at
FROM turn_usage t
WHERE t.status='running' OR t.completed_at IS NULL;

-- Q15 等审批是否存在（结果：全库只有 none）
SELECT approval_status, COUNT(*) FROM tool_usage GROUP BY approval_status;
```

## 8. 证据不足事项（不猜）

- **长 Bash 的命令文本**：`tool_usage` 不存命令；`~/.zcode/cli/rollout/` 只保留 3 个最新会话（50MB）；`~/.zcode/cli/log/zcode-2026-12-0X.jsonl` 有约 8 万行 tool 相关记录但没有 `command` 字段。§6-3/6-4/6-6 只能到「集群存在、形状可疑」为止。
- **重试浪费 4.6h 是估算值**：失败尝试不单独成行（`attempt_index` 恒 0），只能用「retry_count>0 行的均速 − 同模型无重试均速」× 行数近似，真实等待间隔（重试退避）不在库中。
- **UNKNOWN_ERROR 的真实原因**：`turn_usage` 只有占位错误码，`model_usage.error_message` 未逐条核对（留 §7-Q13 给接手者）。
- **正在运行中的轮**：库中不可见（见 §6-9），本次「在跑长任务」一节只能给出「不存在可见的未完成任务」这一结论。
