# 差量复审 · M1–M3 修复（5b9b3b07 → 29237990）

- M1 精准中止：代码成立（abortSuggestRequests 定义与两处调用、isSuggest 标记、增强通道不受牵连）；I06c 对「改回全量中止」变异不设防，另记台账 SUG-R6-P2-01（OPEN，主 agent 三次插桩未能在时限内归因）。
- M2 VERSION 链注释：成立。
- M3 context_invalid 重映射：成立（设置页两语言均有标签）。
- 副本同步、遍历边界、用例独立性：未发现问题。
