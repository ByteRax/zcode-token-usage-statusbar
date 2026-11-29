# 新界面夹具验证（2026-11-29T13:00:11.575Z）

| 状态 | ID | 实测 |
|---|---|---|
| PASS | topnote-mounted | {"why":"mounted","text":"顶部入口：已挂载","cls":"zu-rc-note","ff":"12px","color":"oklab(0.869938 0.0000396967 0.0000174046 / 0.6)"} |
| PASS | topnote-narrow | {"why":"narrow","text":"顶部入口：窗口太窄，暂时隐藏；拉宽窗口后自动恢复","cls":"zu-rc-note","ff":"12px","color":"oklab(0.869938 0.0000396967 0.0000174046 / 0.6)"} |
| PASS | topnote-live-refresh | {"why":"mounted","text":"顶部入口：已挂载","cls":"zu-rc-note","ff":"12px","color":"oklab(0.869938 0.0000396967 0.0000174046 / 0.6)"} |
| PASS | topnote-remount | {"why":"mounted","text":"顶部入口：已挂载","cls":"zu-rc-note","ff":"12px","color":"oklab(0.869938 0.0000396967 0.0000174046 / 0.6)"} |
| PASS | topnote-empty | {"why":"empty","text":"顶部入口：全部指标已关闭，入口隐藏","cls":"zu-rc-note","ff":"12px","color":"oklab(0.869938 0.0000396967 0.0000174046 / 0.6)"} |
| PASS | topnote-legacy | {"why":"legacy","text":"顶部入口：未使用（位置选的是原状态栏）","cls":"zu-rc-note","ff":"12px","color":"oklab(0.869938 0.0000396967 0.0000174046 / 0.6)"} |
| PASS | topnote-back-to-header | {"why":"mounted","text":"顶部入口：已挂载","cls":"zu-rc-note","ff":"12px","color":"oklab(0.869938 0.0000396967 0.0000174046 / 0.6)"} |
| PASS | topnote-off | {"why":"off","text":"顶部入口：总开关已关闭","cls":"zu-rc-note","ff":"12px","color":"oklab(0.869938 0.0000396967 0.0000174046 / 0.6)"} |
| PASS | probe-idle | {"text":"仅 Windows 可用","runDisabled":false,"cancelVisible":false,"runVisible":true} |
| PASS | probe-busy | {"text":"探测中…","runDisabled":true,"cancelVisible":true,"runVisible":true} |
| PASS | probe-busy-no-duplicate | {"probeReqs":1} |
| PASS | probe-busy-survives-rerender | {"text":"探测中…","runDisabled":true,"cancelVisible":true,"runVisible":true} |
| PASS | probe-cancel | {"text":"已取消","runDisabled":false,"cancelVisible":false,"runVisible":true} |
| PASS | probe-late-result-dropped | {"text":"已取消"} |
| PASS | probe-cancel-by-probe-reply | {"text":"已取消","runDisabled":false,"cancelVisible":false,"runVisible":true} |
| PASS | probe-normal-result | {"text":"21:00 · P50 12ms · 最大 180ms · 样本 3 · 疑似停顿"} |
| PASS | probe-main-timeout | {"text":"探测超时"} |
| PASS | probe-cancel-no-inflight | {"text":"已取消"} |
