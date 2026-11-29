# 主进程动作验证（2026-11-29T08:54:36.597Z）

环境：`{"platform":"MacIntel","inner":[1200,800],"version":null,"gen":1}`；端口 9335；写入验证：开

| 状态 | ID | 场景 | 回执 / 备注 |
|---|---|---|---|
| PASS | caps | resmon-caps：能力表与日志状态 | 能力表 0 项 {"id":"rc-actions-mx1lro1i-1","ok":true,"caps":{},"log":{"enabled":false,"bytes":0,"files":0,"dropped":0,"budgetMB":50,"retentionDays":14}} |
| PASS | log-status | resmon-log-status：只读状态 | {"id":"rc-actions-mx1lroct-2","ok":true,"enabled":false,"bytes":0,"files":0,"dropped":0,"budgetMB":50,"retentionDays":14} |
| PASS | lagfix-scan | resmon-lagfix-scan：外部 lagfix 静态扫描 | {"id":"rc-actions-mx1lrp4v-3","ok":true,"installed":false,"pending":false,"optout":false,"asarMarked":false,"asarCached":true} |
| PASS | migrate-read | resmon-migrate-read：只读迁移镜像 | 无外部 lagfix 设置或读不到，按契约返回错误 {"id":"rc-actions-mx1lrpwz-4","ok":false,"error":"settings unreadable or too large"} |
| PASS | probe | resmon-probe：窗口响应探针 | {"id":"rc-actions-mx1lrqp5-5","ok":false,"error":"windows-only"} |
| PASS | log-config-bad-budget | resmon-log-config：预算不在档位 → 应被拒 | {"id":"rc-actions-mx1lrrh9-6","ok":false,"error":"invalid resmon log config"} |
| PASS | log-config-bad-type | resmon-log-config：enabled 不是布尔 → 应被拒 | {"id":"rc-actions-mx1lrs9l-7","ok":false,"error":"invalid resmon log config"} |
| PASS | log-config-bad-days | resmon-log-config：保留天数越界 → 应被拒 | {"id":"rc-actions-mx1lrszh-8","ok":false,"error":"invalid resmon log config"} |
| PASS | log-append-bad | resmon-log-append：lines 不是数组 → 应被拒 | {"id":"rc-actions-mx1lrtrk-9","ok":false,"error":"invalid log lines"} |
| PASS | report-save-bad | resmon-report-save：text 不是字符串 → 应被拒 | {"id":"rc-actions-mx1lrujp-10","ok":false,"error":"invalid report text"} |
| PASS | report-save-empty | resmon-report-save：空文本 → 应被拒 | {"id":"rc-actions-mx1lrvbr-11","ok":false,"error":"invalid report text"} |
| PASS | migrate-read-bad | resmon-migrate-read：非法来源 → 应被拒 | {"id":"rc-actions-mx1lrw3y-12","ok":false,"error":"invalid source"} |
| PASS | probe-bad | resmon-probe：超时越界 → 应被拒 | {"id":"rc-actions-mx1lrww5-13","ok":false,"error":"windows-only"} |
| PASS | unknown | 未知动作 → 应被拒 | {"id":"rc-actions-mx1lrxof-14","ok":false,"error":"unknown resmon action"} |
| PASS | log-append-disabled | resmon-log-append：日志未启用时拒写 → 应被拒 | {"id":"rc-actions-mx1lrydw-15","ok":false,"error":"resmon log disabled"} |
| PASS | probe-cancel-none | resmon-probe-cancel：没有在途探针 → no probe in flight（入参一律不看） | {"id":"rc-actions-mx1lrz5z-16","ok":false,"error":"no probe in flight"} |
| PASS | log-config-on | resmon-log-config：开日志 | {"id":"rc-actions-mx1lrzy1-17","ok":true,"log":{"enabled":true,"bytes":0,"files":0,"dropped":0,"budgetMB":50,"retentionDays":14}} |
| PASS | log-append | resmon-log-append：两行里含 URL 的一行被丢弃 | {"id":"rc-actions-mx1ls0q8-18","ok":true,"written":1,"dropped":1} |
| PASS | log-status-on | resmon-log-status：开日志后字节数 > 0 | {"id":"rc-actions-mx1ls1id-19","ok":true,"enabled":true,"bytes":50,"files":1,"dropped":1,"budgetMB":50,"retentionDays":14} |
| PASS | report-save | resmon-report-save：落盘并返回路径 | {"id":"rc-actions-mx1ls2aj-20","ok":true,"path":"/private/tmp/rc-abc/.zcode/zcode-token-usage-statusbar/resmon-reports/resource-report-20261129-165435.txt"} |
| PASS | report-file | 报告文件确实存在 | {} |
| PASS | log-config-off | resmon-log-config：恢复成跑前（关） | {"id":"rc-actions-mx1ls336-21","ok":true,"log":{"enabled":false,"bytes":50,"files":1,"dropped":1,"budgetMB":50,"retentionDays":14}} |
