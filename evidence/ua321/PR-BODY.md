## 标题

fix(stats): Usage Inspector 3.2.1 · Attribution & Metric Consistency Hardening——归属加固/全链口径统一/性能治理（v747）

## 正文

Usage Inspector 3.2（#870）交付后的系统性加固，F01–F13 逐项处置（矩阵见 evidence/ua321/FINDINGS_MATRIX.md）：

### 归属（P0）
- F04 归属缓存：stamp 追加 turn_id 有界有序内容指纹 + 60s 有界强制重扫——宿主 upsert 原地改写 turn_id 不再无限期逃逸。
- F01 SendMessage 恢复：经宿主源码+真库证实恢复不建第二个 Agent part、持久化无请求级父轮关联——当前确认为 FIX-BLOCKED（诚实降级+接入条件在案），不引入被禁止的时间/轮数启发式。

### 口径（P1）
- F02：ua 统一范围时详情 overview/models/percentiles/chart 派生指标行集=统一 scope 行——纯子代理模型有速度、rateCoverage 同名同分母、与统计卡 combined 同源；legacy 不变。
- F13 coverage：分母=本轮归属域（确认+本轮冲突未确认候选），异轮已确认子不计入；无候选省键。
- F06：meta.uaScope 四态信号——「本轮无子」「归属未确认」「无证据」不再误报「完全重启后重试」，导出 attribution 同步。

### 漂移与协议（P2）
- F03 趋势指纹并入 combined 修订（子代理变化可触发刷新，悬停语义不变）；F05 游标并入确认子集合摘要（分页集合增减 cursor_stale）；F07 每模型 providers=主子集合并集；F12 消费端版本/标量/枚举门；F10 子代理块查询收窄子树（真库 104.2ms→4.7ms，EQP 无全表扫描）。

### 验证
- GATE PASS run-id 见 gate-report.json（node 7913 + python 3861 零失败）。
- 新增/扩展：F04 stamp 敏感性与 FORCE 重扫、F07 并集、G15 协议畸形、F13 分母、UA-R10/R12 对账、UA-R01 形态降级等。
- 真实渲染截图（深浅/窄屏/弹层）与 NOT_RUN 边界见 IMPLEMENTATION_REPORT.md。

### 发版说明素材（用户可见变更）

- 趋势分析会随子代理新增用量刷新；详情「范围」提示按真实状态分流（本轮无子/归属未确认/旧数据），不再一律建议重启
- 同名模型跨供应商的「供应商」计数修正为并集；纯子代理使用的模型在详情中显示平均速度
- 导出 JSON 携带归属口径说明（attribution）
- 修复：归属缓存对宿主原地改写的失效盲区；分页/导出在归属集合变化时明确失效而非混入新成员
