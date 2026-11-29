# 主进程动作验证（2026-11-29T07:24:16.925Z）

环境：`{"platform":"MacIntel","inner":[1200,800],"version":null,"gen":1}`；端口 9335；写入验证：关

| 状态 | ID | 场景 | 回执 / 备注 |
|---|---|---|---|
| PASS | caps | resmon-caps：能力表与日志状态 | 能力表 0 项 {"id":"rc-actions-mx1ijmgi-1","ok":true,"caps":{},"log":{"enabled":false,"bytes":50,"files":1,"dropped":0,"budgetMB":50,"retentionDays":14}} |
| PASS | log-status | resmon-log-status：只读状态 | {"id":"rc-actions-mx1ijn31-2","ok":true,"enabled":false,"bytes":50,"files":1,"dropped":0,"budgetMB":50,"retentionDays":14} |
| PASS | lagfix-scan | resmon-lagfix-scan：外部 lagfix 静态扫描 | {"id":"rc-actions-mx1ijnv9-3","ok":true,"installed":false,"pending":false,"optout":false,"asarMarked":false,"asarCached":true} |
| PASS | migrate-read | resmon-migrate-read：只读迁移镜像 | 无外部 lagfix 设置或读不到，按契约返回错误 {"id":"rc-actions-mx1ijone-4","ok":false,"error":"settings unreadable or too large"} |
| PASS | probe | resmon-probe：窗口响应探针 | {"id":"rc-actions-mx1ijpfj-5","ok":false,"error":"windows-only"} |
| PASS | log-config-bad-budget | resmon-log-config：预算不在档位 → 应被拒 | {"id":"rc-actions-mx1ijq7m-6","ok":false,"error":"invalid resmon log config"} |
| PASS | log-config-bad-type | resmon-log-config：enabled 不是布尔 → 应被拒 | {"id":"rc-actions-mx1ijqzr-7","ok":false,"error":"invalid resmon log config"} |
| PASS | log-config-bad-days | resmon-log-config：保留天数越界 → 应被拒 | {"id":"rc-actions-mx1ijrrw-8","ok":false,"error":"invalid resmon log config"} |
| PASS | log-append-bad | resmon-log-append：lines 不是数组 → 应被拒 | {"id":"rc-actions-mx1ijsk2-9","ok":false,"error":"invalid log lines"} |
| PASS | report-save-bad | resmon-report-save：text 不是字符串 → 应被拒 | {"id":"rc-actions-mx1ijt9c-10","ok":false,"error":"invalid report text"} |
| PASS | report-save-empty | resmon-report-save：空文本 → 应被拒 | {"id":"rc-actions-mx1iju1j-11","ok":false,"error":"invalid report text"} |
| PASS | migrate-read-bad | resmon-migrate-read：非法来源 → 应被拒 | {"id":"rc-actions-mx1ijutn-12","ok":false,"error":"invalid source"} |
| PASS | probe-bad | resmon-probe：超时越界 → 应被拒 | {"id":"rc-actions-mx1ijvls-13","ok":false,"error":"windows-only"} |
| PASS | unknown | 未知动作 → 应被拒 | {"id":"rc-actions-mx1ijwdw-14","ok":false,"error":"unknown resmon action"} |
| PASS | log-append-disabled | resmon-log-append：日志未启用时拒写 → 应被拒 | {"id":"rc-actions-mx1ijx60-15","ok":false,"error":"resmon log disabled"} |
