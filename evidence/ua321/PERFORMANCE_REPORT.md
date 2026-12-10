# 性能对比（同机同库；pre=A6 实测 143f603d 基线，post=ua321 修复后）

| 项 | pre | post | 说明 |
|---|---|---|---|
| sub_rows 子代理块查询（最大子会话父，真库） | 104.2ms（te 全库扫 +50，外层 query_source 索引 51） | **4.7ms**（EQP：parent_idx SEARCH ×3，te 仅子树错误行） | F10+F10b |
| 大统一页延迟（10 万行库，p100） | requests_ua 48.7 / overview_ua 65.7 / models_ua 64.4 / chart_ua 79.9 | 49.0 / 59.3 / 58.9 / 80.3 | 量级持平（F02 行集扩展在噪声内） |
| 逐请求费用物化 | 100 子代理 ~3MB 瞬时 | 不变（量级可接受） | F11 记 PARTIAL-deferred：_scope_models_cost 去重留待规模证据 |
| 归属缓存 | stamp 五分量（turn_id UPDATE 盲） | turn_id 有界 concat 指纹 + 60s FORCE（单会话有界聚合） | F04；无全库高频哈希 |
