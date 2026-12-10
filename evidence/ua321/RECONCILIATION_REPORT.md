# 各入口逐字段对账（定向测试为证）

| 入口对 | 对账项 | 结果 |
|---|---|---|
| 统计卡 combined.avg_tps ↔ 详情 overview.rateTps | 同 ua 行集 Σ÷Σ | PASS（test_ua_r10_r12，428.6 对账） |
| models.avgTps ↔ overview.rateTps | 每模型/全体同公式 | PASS（同测试） |
| overview.rateCoverage ↔ percentiles.rateCoverage | 同名同分母 | PASS（同测试 places=6） |
| 统计卡工具/重试/错误 ↔ combined 三键 | 主+子合计 | PASS（A11/A12） |
| 增量子桶 ↔ 全量 SQL 回退（scope 16 槽+组行+耗时槽） | 逐项相等 | PASS（scope 套件 12 例含非零耗时/工具） |
| 增量 ↔ 全量（issue816 全字段快照） | _incr_get→None 参照 | PASS（44 例） |
| today/project/all_projects 总量 | 守恒不变 | PASS（scope 守恒例） |
| 游标：集合增减 → cursor_stale | F05 | PASS（digest 入指纹后既有隔离例全绿） |
| 导出 attribution ↔ scope 行信号 | uaScope 分流 | PASS（dialog 双页签例） |
| 纯子代理模型速度（UA-R12） | models.avgTps | PASS（428.6） |

NOT_RUN：真机 detail 中心截图（复刻页无桥）；Windows/Linux/arm64。
