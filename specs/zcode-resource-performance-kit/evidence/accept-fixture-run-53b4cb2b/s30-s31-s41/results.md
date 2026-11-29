# 真机验收结果（2026-11-29T12:50:32.592Z）

环境：`{"inner":[1481,1139],"dpr":1,"vis":"visible","focus":true,"nodes":1466,"gen":1,"version":"v498","v2":true}`

控制台新增错误：0

| 状态 | ID | 场景 | 耗时 | 备注 | 截图 |
|---|---|---|---|---|---|
| NOT_RUN | S00-baseline | S00-baseline |  | 未选中 |  |
| NOT_RUN | S13-loading | 13 首次采集中 | 2.6s | 挂载瞬间 cpu 视图 {"id":"cpu","scope":"system","state":"ok","text":"10%","full":"10%","sub":"14 核","cls":"green","sev":"normal","pct":10.204874808597506,"est":false,"partial":fal（已有真实样本时本项不适用） | 13-loading-first-mount--group.png<br>13-loading-first-mount--bar.png |
| PASS | S01-default | 01 C · 默认系统范围 | 2.6s | C·系统 h=28 w=412.9 density=zu-rc-density-full ovf=- 标题簇 717.1px（标题 —px；左侧区域 232px，原生按钮 56px）；cpu=CPU10% memory=内存64% storage=存储56% network=网络↓7.8K/s | 01-C-default-system--group.png<br>01-C-default-system--bar.png |
| NOT_RUN | S02-skin-A | S02-skin-A |  | 未选中 |  |
| NOT_RUN | S03-skin-B | S03-skin-B |  | 未选中 |  |
| NOT_RUN | S04-scope-electron | S04-scope-electron |  | 未选中 |  |
| NOT_RUN | S05-scope-plugin | S05-scope-plugin |  | 未选中 |  |
| NOT_RUN | S06-scope-menu | S06-scope-menu |  | 未选中 |  |
| NOT_RUN | S07-all-metrics | S07-all-metrics |  | 未选中 |  |
| NOT_RUN | S08-overflow | S08-overflow |  | 未选中 |  |
| NOT_RUN | S09-1024 | S09-1024 |  | 未选中 |  |
| NOT_RUN | S10-800 | S10-800 |  | 未选中 |  |
| NOT_RUN | S11-icon | S11-icon |  | 未选中 |  |
| NOT_RUN | S16-overview | S16-overview |  | 未选中 |  |
| NOT_RUN | S17-overview | S17-overview |  | 未选中 |  |
| NOT_RUN | S18-system | S18-system |  | 未选中 |  |
| NOT_RUN | S19-electron | S19-electron |  | 未选中 |  |
| NOT_RUN | S20-plugin | S20-plugin |  | 未选中 |  |
| NOT_RUN | S21-performance | S21-performance |  | 未选中 |  |
| NOT_RUN | S22-diagnostics | S22-diagnostics |  | 未选中 |  |
| NOT_RUN | S23-browser | S23-browser |  | 未选中 |  |
| NOT_RUN | S25-narrow-tip | S25-narrow-tip |  | 未选中 |  |
| PASS | S26-display | 26 设置 · 显示与皮肤 | 2.6s | aria-selected=true 皮肤卡 3/3 主开关=true 位置行=true | 26-settings-display--group.png<br>26-settings-display--panel.png<br>26-settings-display--bar.png |
| NOT_RUN | S27-order | S27-order |  | 未选中 |  |
| NOT_RUN | S28-resources | S28-resources |  | 未选中 |  |
| NOT_RUN | S29-observe | S29-observe |  | 未选中 |  |
| PASS | S30-optimize | 30 设置 · 性能优化 | 5.4s | 预设 3/3 补丁开关 13/13 均衡预设禁用=true；经「自定义」预设进入可配置态；mask 配置 false→true→false；开启时状态 unverified(host-unverified)，关回后 off（602ms 后稳定；600ms 时读到 off） | 30-optimize--group.png<br>30-optimize--panel.png<br>30-optimize--bar.png |
| PASS | S31-experimental | 31 设置 · 四项实验性优化及恢复 | 3.6s | 实验开关 {"pace":true,"cv":true,"quiet":true,"backfill":true}（滚动=true）；pace 配置 false→true→false；开启时状态 unverified(store-not-found)，关回后 off（602ms 后稳定；600ms 时读到 off） | 31-experimental--group.png<br>31-experimental--panel.png<br>31-experimental--bar.png |
| NOT_RUN | S32-maintenance | S32-maintenance |  | 未选中 |  |
| NOT_RUN | S34-report | S34-report |  | 未选中 |  |
| NOT_RUN | S35-benchmark | S35-benchmark |  | 未选中 |  |
| NOT_RUN | S36-migrate | S36-migrate |  | 未选中 |  |
| NOT_RUN | S37-probe | S37-probe |  | 未选中 |  |
| NOT_RUN | S38-narrow-settings | S38-narrow-settings |  | 未选中 |  |
| NOT_RUN | S39-light-settings | S39-light-settings |  | 未选中 |  |
| NOT_RUN | S33-conflict | S33-conflict |  | 未选中 |  |
| NOT_RUN | S40-remote | S40-remote |  | 未选中 |  |
| PASS | S41-disabled | 41 关闭资源监控 · 原状态栏保留 | 1.7s | 顶栏根已撤=true，原状态栏 .it 格 5 个仍在；观测器 910ms 内停止（期间帧序号 4→4，没有新帧） | 41-disabled--group.png<br>41-disabled--panel.png<br>41-disabled--bar.png |
| NOT_RUN | S42-legacy | S42-legacy |  | 未选中 |  |
| NOT_RUN | S12-critical | S12-critical |  | 未选中 |  |
| NOT_RUN | S14-stale | S14-stale |  | 未选中 |  |
| NOT_RUN | S15-unavailable | S15-unavailable |  | 未选中 |  |
| NOT_RUN | S24-light | S24-light |  | 未选中 |  |
| NOT_RUN | P-observe | P-observe |  | 未选中 |  |
| NOT_RUN | P-patches | P-patches |  | 未选中 |  |
| PASS | RESTORE | 恢复用户原配置 |  | zusage3.show/sysmonCfg/sec/resTab 逐字节一致 |  |
