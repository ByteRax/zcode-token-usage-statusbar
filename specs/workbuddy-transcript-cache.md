# WorkBuddy 会话正文读盘缓存与目录清单契约

适用：`wb_usage.py`（解析缓存、目录清单）、`wb-overlay.cjs` 每拍经 `zusage.py serve`
拉起的 `wb_snapshot` 聚合链（`aggregate_since` / `aggregate_cwd` / `transcript_paths` /
`parse_transcript`）。ZCode 宿主不经过这条链。

## 1. 产品规则

- WorkBuddy 的逐请求用量来自会话正文 `projects/<slug>/<sid>.jsonl`。一帧快照（今日聚合 +
  项目聚合 + 当前会话正文）会对同一批文件重复访问：**同一帧内同一文件最多读盘一次**；
  文件未变的后续帧**零次正文打开**。
- 读盘收益不得转化为无界内存：解析缓存同时受**条目数上限**与**粗粒度体积上限**约束，
  超限按 LRU 从最旧端淘汰。禁止「超限整表清空」——600 文件的真机项目条目数必然超过
  旧的 512 上限，整清会让每个热帧全量重解析（改前实测 1,201 次正文打开/帧）。
- 缓存只是加速，不是事实源：任何一帧的聚合结果都必须等价于「当帧全量重扫」。判定文件
  是否需要重解析一律以**当帧新鲜 `stat`** 为准，绝不用缓存的 mtime/size 判断内容新旧。

## 2. 状态归属与接口

| 状态 | 归属 | 契约 |
|---|---|---|
| `_CACHE`（OrderedDict，值 `(weight, result)`） | `wb_usage` | 键 `(path, mtime_ns, size, ino, dev)`；`_CACHE_MAX=2048` 条 + `_CACHE_WEIGHT_MAX=200_000` 体积单位（请求/事件/轮起点/工具条数之和）；LRU 淘汰；`cache_clear()` 是唯一同时重置条目与计数的入口。上限依据：完整解析只需覆盖「今日窗口内改过的 ∪ 当前 cwd 的」文件（真机 600 文件项目全命中也够，×3 余量）；超出的由 `_SUMMARY` 先筛，最坏退化为「窗口内文件重解析」而非全量 |
| `_SUMMARY`（OrderedDict，值=归一化 cwd 串） | `wb_usage` | **轻量摘要缓存**，与完整缓存分离；键同款文件身份键；`_SUMMARY_MAX=10_000` 条 LRU（每条约 0.3KB，≈3MB 封顶）。值约定：`""`=解析过但没有 cwd 或读失败，`None`（get 缺席）=查无摘要需解析。`parse_transcript` 成功与失败都写（命中完整缓存而摘要被淘汰时顺手补回） |
| `_LISTING`（projects 根 → 清单） | `wb_usage` | 哨兵 = root 下各项目子目录的 `(ino, dev, mtime_ns, size)` 集合；文件增删/改名必然改动所在目录 mtime，哨兵失配即全量重建；`_LISTING_MAX_AGE_MS=5000` 兜底重建。**重建顺序：先取哨兵 → glob → 复核哨兵**，不一致重扫一次、仍不一致只本帧用现扫结果不落缓存（防「glob 期间新建文件」被旧清单+新哨兵掩盖到兜底超时） |
| 逐文件 `stat` | 当帧现取 | 排序「新到旧」、`aggregate_since` 的今日窗口过滤、`parse_transcript` 的缓存键，全部用当帧新鲜 stat；`parse_transcript(path, st=None)` 允许调用方复用同帧已取的 stat |

排序与累加顺序必须与旧实现逐字节一致：`_transcripts_sorted` 用与旧 `transcript_paths`
相同的 mtime 降序稳定排序（并列保持 glob 顺序），聚合按该顺序累加。

## 3. 轻量摘要缓存与完整缓存的关系

`aggregate_cwd` 每帧先查 `_SUMMARY`：**cwd 不匹配的文件直接跳过——不碰完整缓存、不读盘**；
摘要缺失才 `parse_transcript`（同时填充两份缓存）；cwd 匹配的才取完整解析结果。这层把
「文件数 > `_CACHE_MAX` 时逐帧顺序扫描打爆 LRU」的最坏访问模式隔开：完整缓存只服务
今日窗口内与 cwd 匹配的文件，摘要缓存负责其余文件的零读盘排除。读失败记 `""` 摘要后
同一文件身份不再逐帧重试读盘（文件变更即换键、自然重读）。

## 4. 边界行为（全部有行为级测试锁定）

| 场景 | 期望 |
|---|---|
| 新增文件 | 下一帧哨兵失配 → 清单重建；只重读新增文件（旧文件命中缓存） |
| 删除文件 | 清单重建后不再访问；缓存里的残留条目等 LRU 自然淘汰，绝不返回 |
| 截断（同 mtime、size 变） | 解析键失配 → 只重读该文件 |
| 同 size 不同内容替换（mtime 变） | 解析键失配 → 只重读该文件 |
| 同 size 同 mtime_ns 替换（原子改名带回原 mtime） | **只有 inode 可辨**：键含 `ino`/`dev` → 重读该文件（旧键（path, mtime, size）会把旧正文当新鲜缓存） |
| 跨日 | `aggregate_since(since_ms)` 只聚合窗口内请求；窗口边界由调用方传毫秒（今日窗口由 `zusage._day_start` 决定），wb_usage 不读墙钟判定「今天」 |
| 切换 cwd（文件内 cwd 改写） | mtime 变化使缓存失配；旧 cwd 聚合不再计入、新 cwd 计入 |
| 坏 JSONL 行 / 合法 JSON 非对象行 | 单行跳过不炸整帧；文件修复后（mtime 变）下一帧读到修复结果 |
| 同一 (request, step) 重复 | 去重口径不变；缓存命中路径返回的对象与冷解析逐字段一致 |
| 文件数 > `_CACHE_MAX`（压到 4 条、20 文件 3 cwd 实测） | 第二帧 `aggregate_cwd` 正文打开 **0**（摘要直通；无摘要层时顺序扫描必重读） |
| 读失败（open 抛 OSError） | 记 `""` 摘要，同一身份不逐帧重试；文件变更换键后照常重读 |

## 5. 验收基准（复现命令）

```bash
python3 -I -B /tmp/zusage_perf_bench/wp4/bench_wb_cache.py \
  --tree <仓库根> --out <out.json> --snap-out <snaps.json>
# 夹具：/tmp/zusage_perf_bench/fixtures/F4_wb（600 个 JSONL）及 4 个场景目录
```

| 指标（F4 600 文件） | 改前 | 要求 |
|---|---|---|
| 连续 3 帧正文打开 | 1,201 / 1,201 / 1,201 | 冷帧 ≤601（每文件一次），未变热帧 **0** |
| 追加 1 个文件后的刷新 | 1,204（全量） | **1**（只读新增文件） |
| 截断 / 同 size 替换 / 同 size 同 mtime 换 inode 替换 | 全量重读 | 各 **1** |
| 删除 1 个文件后的刷新 | 全量重读 | **0** |
| 热帧耗时 P50/P95（7 帧） | 95.5 / 102.3 ms | 显著下降（参考实测 12.9 / 13.5 ms） |
| 缓存条目数 / 峰值内存（tracemalloc，3 帧） | 条目反复震荡 12~405，峰值 6.7 MB | 条目稳定 ≤ 上限，峰值同量级（参考实测 604 条 / 7.6 MB，含 tracemalloc 自身开销） |

等价性：对 F4 全场景（追加/删除/截断/标准替换）的今日/项目/最近会话快照逐字段全等
（基准脚本 `--snap-out` 两树对比）。同 size 同 mtime 换 inode 场景是**有意的行为修复**：
旧实现返回陈旧解析，新实现读到新内容，两树快照允许且应当不同。

## 6. wb-overlay.cjs 每拍注入契约

- 每拍先发**轻量探针**（一次 `Runtime.evaluate`，约 150 字节：`__zusageWB_version` 一致 +
  `__zusageWB_update` 是函数 + 状态条根节点在文档中）：探针为真直接复用页面实例，
  **不再传输整份 PAGE_SCRIPT**。
- 探针为假或抛错（导航中执行上下文销毁）→ 全量注入自愈；PAGE_SCRIPT 的版本守卫
  （`PAGE_VERSION`）保持不变——改 PAGE_SCRIPT 必须升 `PAGE_VERSION`，升级后探针失配
  即自动重建。
- 每拍 CDP 调用数：稳定态 = 探针 + 数据推送共 2 次（与旧行为持平，不再每拍传整份脚本）；
  自愈拍多 1 次全量注入。状态条不闪烁（复用路径不销毁节点）、监听器不重复挂载
  （全量注入路径沿用页面脚本自身的 destroy-then-rebuild）。
- `ensureInjected` 返回值与旧 `inject` 同词同形：稳定拍 `'exists'`（与旧页面复用守卫的
  返回值同词），自愈拍 `'injected'`；tick 内 `injected` 仅进 `--once` 日志字符串，
  无真值/类型分支。
