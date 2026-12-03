# 快照按修订下发（serve since 增量协议）与常驻空闲阈值

性能优化并行线 E（2026-12-04）。两个独立优化：①桌面快照帧里已带修订键（规则 27 的
`speed_history_rev` / `speed_days_rev` / `all_projects_rev`）却仍每帧全量序列化、传输、解析；
②常驻 Python 30 秒空闲即停，之后每个新事件都重付一次冷启动。

证据（D:\tmp\zresmon-20261203\snapshot_shape.log，用量库 ~500MB）：一次桌面快照 149KB，
其中 speed_history 92.7KB（turns 659 条）+ recent 33KB + speed_days 9.6KB（550 日）+
all_projects 2.4KB；三个带 rev 的块合计 ~105KB（70%），它们的值只在自身缓存重算时才变。
常驻冷启动实测：解释器 26ms + `import zusage` 552ms + 一次性 `zusage.py json` 首帧
1.49–1.61s，合计 ~2.1s——30s 空闲阈值意味着用户「读完一条回答再回来看」的间隙
常常落在阈值之外，下一帧重付全部冷启动。

## 1. 修订增量协议（serve 请求可选 `since`）

### 1.1 规则

1. **请求形状**：serve 的 JSON 请求行可带可选 `since` 对象，键只认三个已知 rev 字段
   （`speed_history` / `speed_days` / `all_projects`），值是不透明 rev 串：
   `{"sids":[],"scopes":[],"since":{"speed_history":"<rev>","all_projects":"<rev>"}}`。
   形状不符（非对象、值非非空字符串、未知键）一律当「无 since」处理，不报错。
2. **Python 端省略**（只进 `serve()`；一次性 `json` 子命令不解析 `since`，走硬边界）：
   `_with_rev(field, val, since_rev)` 在 rev 与 `since_rev` 相等时只返回
   `{field_rev: rev}`（省略块体）；rev 是对象身份绑定的不透明串（规则 27 既有机制，
   `_SPEED_CACHE` / `_DAYS_CACHE` / `_PROJ_CACHE` 命中返回同一对象即同一 rev），**判定
   修订的成本 = 取值本身的成本**：省略只发生在缓存命中路径（取值即查表，无额外扫描）；
   缓存未命中必然真算、真算必换代（新 rev ≠ 任何 since），本来就省不掉。请求的会话
   集合 / 范围变化不需要 Python 侧仲裁：三个块都是全库统一数据（`_speed_history_cached`
   的缓存键明示不含 sid），rev 已按库身份（dbkey）区分，跨请求集合复用同一 rev 时
   块内容仍然正确；主进程侧另有 reqKey 门（1.3 规则 1）双保险。
3. **降级语义不变**：查询失败 / 缺列 / 无连接时 `_with_rev` 仍返回空映射（块体与
   `_rev` 一并省略）。带 since 的帧里「块体与 `_rev` 都缺」= 降级，不是「未变」——
   主进程据此区分（1.3 规则 3）。省略（未变）时 `_rev` 必在、块体必缺，语义无歧义。
4. **硬边界（逐字节）**：不带 `since` 的 serve 响应与不带 since 的一次性 `json` 输出
   与改前逐字节一致——`_with_rev` 在 `since_rev=None` 时走的分支与旧实现返回完全相同
   的映射；`snapshot()` 新参数只追加在签名末尾且默认 None。CLI 报表 / MCP / 远端子查询
   / 手机中继 lean 请求不带 rev 字段的既有契约不变；mobile-relay 的 lean 请求不解析、
   不发送 since，无需适配。
5. **渲染端零改动**：主进程在回填之后才存 `lastGoodPayload` 与推送（`handlePayload` /
   `pushOnce`），渲染端收到的每一帧仍是语义完整的全量帧；规则 27 的按窗口
   `{_ref:"unchanged"}` 去重照常工作（它读的是回填后帧的 rev）。**不需要能力握手**：
   新主进程 + 旧 overlay 收到的帧与旧主进程 + 旧 overlay 完全同形。

### 1.2 状态归属

| 状态 | 所有者 | 生命周期 |
|---|---|---|
| rev 与块体的绑定 | zusage.py `_REV_MEM`（规则 27 既有） | 常驻进程内，`_REV_MEM_MAX`=4 条/字段 |
| 请求集合 → 上一帧块缓存 | inject-main.cjs `revCache`（新增，单条） | 主进程内，不落盘；下一帧成功响应即整条替换 |
| 按窗口已发 rev | inject-main.cjs `sentRevByWc`（规则 27 既有） | 窗口销毁 / 导航 / 重注入删除 |

### 1.3 主进程泵规则（inject-main.cjs）

1. **reqKey 门**：`revCache` 记录产出它的请求键（`JSON.stringify([sids, scopes])`，
   maybeSpawn 已对两者排序，同集合同键）。只有新请求键与缓存键**完全相等**才附
   `since`；集合 / 范围变了就整体不用（也从不部分拼接不同请求的缓存）。
2. **只在常驻路径附 since**：resident 请求行在 since 存在时变为
   `{...request, since}`；legacySpawn 一次性 `zusage.py json` 的请求行保持原样
   （新进程 rev 必不重复，since 在一次性路径永远落空，白占字节）。legacySpawn 的
   成功响应仍会刷新 revCache（无害：resident 重启后首批 since 必不匹配，Python 回
   全量自愈），但不作依赖。
3. **回填判定**（响应处理，先于 `lastGoodPayload` 赋值与任何推送）：对每个 rev 字段——
   - 本次发了 `since[field]` 且响应只有 `field_rev`（块体缺）→ rev 与缓存一致时回填
     块体；rev 对不上（理论上不可能，防御性）按降级处理不回填；
   - 块体与 `_rev` 都缺 → 降级，不回填，且该字段本轮不进缓存（等效作废，下一帧
     不再对它发 since，Python 重发全量）；
   - 块体与 `_rev` 都在（新值）→ 原样上帧，进缓存。
4. **自愈**：常驻重启（新 nonce）、Python 回全量、渲染端 `need-full-snapshot` 回推
   `lastGoodPayload`（恒为回填后的完整帧）三条路径都不需要额外状态清理。

### 1.4 兼容矩阵

| 组合 | 行为 |
|---|---|
| 新主进程 + 新 Python | since 命中帧省略三块（~105KB 序列化 / 管道 / JSON.parse 省略），主进程回填后推送，渲染端无感 |
| 新主进程 + 旧 Python | 旧 Python 忽略未知键 `since` 恒回全量；新主进程照常解析、缓存刷新，零缺字段 |
| 旧主进程 + 新 Python | 旧主进程不发 since；Python 无 since 路径逐字节同旧，零行为变化 |
| 旧主进程 + 旧 Python | 现状 |

## 2. 常驻空闲阈值 30s → 120s

- `armResidentIdle()` 的 `setTimeout(..., 30000)` 提为具名常量
  `RESIDENT_IDLE_MS = 120000`，注释记录依据（本规格开头实测数字）：
  - **代价对比**：冷启动 ~2.1s（26ms 解释器 + 552ms 编译导入 + ~1.5s 首帧大库）vs
    常驻空闲成本（空闲时零 CPU；serve 侧 `_SERVE_IDLE_S=60s` 先行重建连接，不持读锁）。
  - **依据**：30s 短于一次「读回答 + 思考」的典型间隙，几乎每个新轮次都在付冷启动；
    120s 覆盖绝大多数人读/思考间隙，同时把常驻生命周期上界钉在 2 分钟，空闲内存
    占用有界（不新增配置键，`resident:false` 显式关闭契约不变）。
- serve 侧 `_SERVE_IDLE_S = 60.0`（连接空闲重建阈值）不动：120s 空闲内连接会先按
  60s 阈值重建一次，行为与现在一致。
- 查询超时哨兵（`max(15000, lastQueryMs*2)`）与规则 16 占空比冷却不涉及本改动；
  `tests/inject-remote-recovery.test.cjs` 的 drivePump 占空比用例必须原样通过。

## 3. import 552ms 的结论（只报告，不改）

`python -X importtime -c "import zusage"`（冷/热各一次）+ compile/exec 拆分实测：

- 冷（无 `__pycache__`）：zusage 自身 427ms（其中模块体编译 ~430ms、顶层执行仅
  ~83ms）+ token_pricing 累计 64ms（其中 urllib.request 39ms）+ wb_usage 13ms。
- 热（有 `__pycache__`）：zusage 累计仅 ~97ms。
- 即 **552ms 的大头（~78%）是 CPython 对 10k 行 zusage.py 的字节码编译**——常驻以
  `python zusage.py serve` 脚本模式（`__main__`）拉起，CPython 对 `__main__` 脚本
  永不读写 `__pycache__`，这份编译费每个冷启动必付，与 import 哪些重模块无关。
- 可选修法只有改 spawn 形状（如 `python -c "import sys; sys.path.insert(0,<dir>);
  import zusage"` 让模块导入路径吃到 pyc 缓存，热后 552→~100ms），但它改 resident
  的进程 argv 契约、引入 `-c` 内嵌路径跨平台引号风险，且失败模式从「spawn 成功」
  退化为「spawn 失败走重探」——不属于「干净、低风险」，本线不改，仅留数字。
  其余延迟导入候选（token_pricing/urllib ~64ms）使用点散布 `_pricing is not None`
  契约各处，改动面大收益小，同样不动。

## 4. 验收场景（测试映射）

| 场景 | 测试 |
|---|---|
| a) 无 since 输出逐字节同改前 | 开发期以 fork/main 基线 zusage.py 对固定夹具库跑同请求对照（一次性，报告中给结论）；常驻回归锁结构不变式：`test_serve_stdio.py` 无 since 帧三块体与 rev 全在、且与 since 落空帧深度相等 |
| b) since 命中省略 / 修订不同全量 / 形状非法当无 since | `test_serve_stdio.py::test_serve_since_omits_unchanged_blocks`（真子进程） |
| c) 省略块经主进程回填后推送帧 = 全量帧；请求带 since 的行形状 | `tests/inject-main-lifecycle.test.cjs` 新增切片用例（vm 夹具真跑 runQuery → pushOnce） |
| d) 四种新旧组合 | b) 锁 Python 端（新 P：since 命中省略、无 since 全量、未知键容忍）；c) 锁主进程端（新主 × 新/旧 Python 双用例：响应带全量 rev 时缓存自刷新）；旧主进程不发 since 由「Python 无 since 逐字节不变」（b 的无 since 用例）覆盖 |
| e) 120s 空闲生命周期 | `tests/inject-main-lifecycle.test.cjs` 既有 idle 用例改按常量断言 |
| f) CLI / MCP / hook stdout 契约 | `test_cli_stdio_utf8.py`、`test_usage_mcp_stdio.py`、`test_statusbar_rate.py`、`test_usage_watermark_cache.py` 全过；`inject-remote-recovery.test.cjs` 占空比用例不变 |
