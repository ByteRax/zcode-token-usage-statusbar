# 真机验收结果（2026-11-29T12:59:13.526Z）

环境：`{"inner":[1481,1139],"dpr":1,"vis":"visible","focus":true,"nodes":1669,"gen":1,"version":"v498","v2":true}`

控制台新增错误：0

| 状态 | ID | 场景 | 耗时 | 备注 | 截图 |
|---|---|---|---|---|---|
| PASS | S00-baseline | 基线：资源中心关闭时的宿主顶栏 | 0.6s | 顶栏应不存在；宿主 header 48px，原生按钮 workspace-share,workspace-more | 00-baseline-no-topbar--group.png<br>00-baseline-no-topbar--bar.png |
| NOT_RUN | S13-loading | 13 首次采集中 | 2.8s | 挂载瞬间 cpu 视图 {"id":"cpu","scope":"system","state":"ok","text":"10%","full":"10%","sub":"14 核","cls":"green","sev":"normal","pct":10.010132264230398,"est":false,"partial":fal（已有真实样本时本项不适用） | 13-loading-first-mount--group.png<br>13-loading-first-mount--bar.png |
| PASS | S01-default | 01 C · 默认系统范围 | 2.8s | C·系统 h=28 w=405.6 density=zu-rc-density-full ovf=- 标题簇 724.4px（标题 —px；左侧区域 232px，原生按钮 56px）；cpu=CPU9% memory=内存65% storage=存储57% network=网络↓8.6K/s | 01-C-default-system--group.png<br>01-C-default-system--bar.png |
| PASS | S02-A | 02 A · 双层融合 | 0.8s | A·双层 h=30 w=373.6 density=zu-rc-density-full ovf=- 标题簇 756.4px（标题 —px；左侧区域 232px，原生按钮 56px） 图例行 1（应为 1 个 .zu-rc-legend） | 02-A-dual--group.png<br>02-A-dual--bar.png |
| PASS | S03-B | 03 B · 单行双数值 | 0.8s | B·单行 h=28 w=524.1 density=zu-rc-density-full ovf=- 标题簇 605.9px（标题 —px；左侧区域 232px，原生按钮 56px） 行内图例 1（应为 1 个 .zu-rc-legend-inline） | 03-B-inline--group.png<br>03-B-inline--bar.png |
| PASS | S04-electron | 04 C · Electron 范围 | 0.8s | C·应用 h=28 w=372.9 density=zu-rc-density-full ovf=- 标题簇 757.1px（标题 —px；左侧区域 232px，原生按钮 56px） scope 文本=应用 | 04-C-electron--group.png<br>04-C-electron--bar.png |
| PASS | S05-plugin | 05 C · 插件范围 | 0.9s | C·插件 h=28 w=384.7 density=zu-rc-density-full ovf=- 标题簇 745.3px（标题 —px；左侧区域 232px，原生按钮 56px） scope 文本=插件 | 05-C-plugin--group.png<br>05-C-plugin--bar.png |
| PASS | S06-menu | 06 范围切换菜单 | 0.8s | open=true items=system,electron,plugin role=menuitemradio checked=1 escClosed=true | 06-scope-menu--group.png<br>06-scope-menu--menu.png<br>06-scope-menu--bar.png |
| PASS | S07-all | 07 全部 11 项 · 自动折叠 | 0.9s | 全 11 项 h=28 w=593.4 density=zu-rc-density-minimal ovf=+1 标题簇 536.6px（标题 —px；左侧区域 232px，原生按钮 56px） 可见 10 + 折叠 1（ovf 文本 +1）：cpu=CPU10% memory=内存60% storage=存储56% network=网络↓8K/s diskIo=磁盘 I/O读 0B/s gpu=GPU21% temperature=温 | 07-all-metrics-auto-collapse--group.png<br>07-all-metrics-auto-collapse--tip.png<br>07-all-metrics-auto-collapse--bar.png |
| PASS | S08-overflow | 08 更多指标 +N 菜单 | 0.8s | 按钮 +1，菜单 1 行 role=menuitem 含「查看全部资源」=true | 08-overflow-menu--group.png<br>08-overflow-menu--tip.png<br>08-overflow-menu--menu.png<br>08-overflow-menu--bar.png |
| PASS | S09-1024 | 09-1024 窄屏 | 3.1s | 09-1024 h=28 w=465.9 density=zu-rc-density-minimal ovf=+4 标题簇 207.1px（标题 —px；左侧区域 232px，原生按钮 56px） | 09-1024--group.png<br>09-1024--bar.png |
| PASS | S10-800 | 10-800 窄屏 | 3.1s | 10-800 h=28 w=180.4 density=zu-rc-density-minimal ovf=+9 标题簇 268.6px（标题 —px；左侧区域 232px，原生按钮 56px） | 10-800--group.png<br>10-800--bar.png |
| BLOCKED | S11-icon | 11 360px 极窄 · 图标入口 | 3.1s | 行宽 345px − 标题簇左侧区域 232px − 原生按钮 56px（workspace-share,workspace-more）− 边距 28px = 29px，连图标入口（约 40px）都放不下；designs/11 的 360px 图标入口在当前宿主标题栏布局上物理不可达 | 11-icon-only--group.png<br>11-icon-only--bar.png |
| PASS | S11-hide | 11 360px · 连图标都放不下 → 整体隐藏（fail-closed） | 3.1s | 无顶栏根；FATAL.rcTopHidden=1；原生按钮未被遮挡 | 11-icon-only--group.png<br>11-icon-only--bar.png |
| PASS | S11-restore | 窄屏后恢复原视口 | 3.1s | innerWidth 1481（基线 1481） |  |
| PASS | S16-overview | 16 总览 · 真实指针悬停 | 8s | 锚点下方=true 宽=450 head/foot=true/true Tab 数=6 | 16-overview-context--group.png<br>16-overview-context--tip.png<br>16-overview-context--bar.png |
| PASS | S17-overview | 17 overview Tab | 8s | aria-selected=true chars=11945 横向溢出=false | 17-overview--group.png<br>17-overview--tip.png<br>17-overview--bar.png |
| PASS | S18-system | 18 system Tab | 8s | aria-selected=true chars=11638 横向溢出=false | 18-system--group.png<br>18-system--tip.png<br>18-system--bar.png |
| PASS | S19-electron | 19 electron Tab | 8s | aria-selected=true chars=11647 横向溢出=false | 19-electron--group.png<br>19-electron--tip.png<br>19-electron--bar.png |
| PASS | S20-plugin | 20 plugin Tab | 8s | aria-selected=true chars=11331 横向溢出=false | 20-plugin--group.png<br>20-plugin--tip.png<br>20-plugin--bar.png |
| PASS | S21-performance | 21 performance Tab | 8s | aria-selected=true chars=20182 横向溢出=false | 21-performance--group.png<br>21-performance--tip.png<br>21-performance--bar.png |
| PASS | S22-diagnostics | 22 diagnostics Tab | 8s | aria-selected=true chars=11221 横向溢出=false | 22-diagnostics--group.png<br>22-diagnostics--tip.png<br>22-diagnostics--bar.png |
| PASS | T-esc | Escape 关闭 Tooltip | 8s | 无头夹具里走真实 Escape 键 |  |
| PASS | S23-browser | 23 浏览器 guest 归因边界 | 0.8s | Electron Tab 边界注记存在=true；真实 guest 归因需打开内置浏览器面板人工复核 | 23-browser-attribution--group.png<br>23-browser-attribution--tip.png<br>23-browser-attribution--bar.png |
| PASS | S25-tip | 25 极窄 Tooltip | 5.4s | 锚点=旧位置 chip（390px 下顶栏挂不上）；宽 374/视口 390 x=8 横向溢出=false 统计卡 3 | 25-narrow-tooltip--group.png<br>25-narrow-tooltip--tip.png<br>25-narrow-tooltip--bar.png |
| PASS | S26-display | 26 设置 · 显示与皮肤 | 2.5s | aria-selected=true 皮肤卡 3/3 主开关=true 位置行=true | 26-settings-display--group.png<br>26-settings-display--panel.png<br>26-settings-display--bar.png |
| PASS | S27-order | 27 设置 · 11 项指标拖拽 / 优先级 | 4.2s | 行 11/11 上下移按钮 22/22 键排选择器=true 优先级选择器 11/11；真实点击下移后首两位 cpu→memory，上移还原=true | 27-settings-order--group.png<br>27-settings-order--panel.png<br>27-settings-order--bar.png |
| PASS | S28-resources | 28 设置 · 采集与阈值 | 1.9s | 间隔输入 8/8 阈值输入 7/7 错误框=true 能力行 5；netIntervalMs 2000→10000→2000（应为 2000→10000→2000） | 28-resources--group.png<br>28-resources--panel.png<br>28-resources--bar.png |
| PASS | S29-observe | 29 设置 · 性能观测 | 3s | 观测开关 15/15 主开关=true 实验标记 2/2；开关 frame true→false→true | 29-observe--group.png<br>29-observe--panel.png<br>29-observe--bar.png |
| PASS | S30-optimize | 30 设置 · 性能优化 | 5.4s | 预设 3/3 补丁开关 13/13 均衡预设禁用=true；经「自定义」预设进入可配置态；mask 配置 false→true→false；开启时状态 unverified(host-unverified)，关回后 off（602ms 后稳定；600ms 时读到 off） | 30-optimize--group.png<br>30-optimize--panel.png<br>30-optimize--bar.png |
| PASS | S31-experimental | 31 设置 · 四项实验性优化及恢复 | 3.6s | 实验开关 {"pace":true,"cv":true,"quiet":true,"backfill":true}（滚动=true）；pace 配置 false→true→false；开启时状态 unverified(store-not-found)，关回后 off（602ms 后稳定；600ms 时读到 off） | 31-experimental--group.png<br>31-experimental--panel.png<br>31-experimental--bar.png |
| PASS | S32-maintenance | 32 设置 · 维护诊断 | 1.2s | {"report":true,"ab":true,"probe":true,"migrate":true,"restore":true,"resetall":true,"dlog":true} | 32-maintenance--group.png<br>32-maintenance--panel.png<br>32-maintenance--bar.png |
| PASS | S26-nav | 设置导航出现「资源与性能中心」分区 | 1.2s | resmon 导航项与分区已验证（26–32 各步）；本轮维护页断言=true |  |
| PASS | S34-report | 34 本地诊断报告 | 4s | 子页=true 文本断言=true 返回钮=true；报告预 <pre data-zu-rc-report> 呈现；复制/下载按钮不实际触发（避免剪贴板与下载副作用） | 34-report--group.png<br>34-report--panel.png<br>34-report--bar.png |
| PASS | S35-benchmark | 35 A/B 验收模板 | 4s | 子页=true 文本断言=true 返回钮=true；模板须自称「不是测量结果」 | 35-benchmark--group.png<br>35-benchmark--panel.png<br>35-benchmark--bar.png |
| PASS | S36-migrate | 36 旧 lagfix 配置迁移预览 | 4s | 子页=true 文本断言=true 返回钮=true；无外部 lagfix 时显「未检测到」，导入语义文本仍在 | 36-migrate--group.png<br>36-migrate--panel.png<br>36-migrate--bar.png |
| PASS | S37-probe | 37 Windows 外部响应探针入口 | 4s | 子页=true 文本断言=true 返回钮=true；非 Windows 平台显「不适用」 | 37-probe--group.png<br>37-probe--panel.png<br>37-probe--bar.png |
| PASS | S38-narrow-set | 38 窄屏设置适配 | 3.5s | 主内容横向溢出=false 分区横向溢出=false | 38-narrow-settings--group.png<br>38-narrow-settings--panel.png<br>38-narrow-settings--bar.png |
| PASS | S39-light-set | 39 浅色设置 | 3.6s | body 背景 rgb(22, 22, 22) → rgb(248, 248, 248)；设置分区在浅色下渲染（配色观感另见截图） | 39-light-settings--group.png<br>39-light-settings--panel.png<br>39-light-settings--bar.png |
| PASS | S33-conflict | 33 独立 lagfix 冲突暂停 | 2.8s | 外部 lagfix 检测 null，冲突横幅=false（null+无横幅=通过；检测到信号时需人工核对冲突详情子页） | 30b-optimize-no-conflict--group.png<br>30b-optimize-no-conflict--panel.png<br>30b-optimize-no-conflict--bar.png |
| NOT_RUN | S40-remote | 40 远端会话 · 本机指标不冒充远端 | 0s | 本机当前无远端分栏，无法复现 |  |
| PASS | S41-disabled | 41 关闭资源监控 · 原状态栏保留 | 1.6s | 顶栏根已撤=true，原状态栏 .it 格 5 个仍在；观测器 910ms 内停止（期间帧序号 17→17，没有新帧） | 41-disabled--group.png<br>41-disabled--bar.png |
| PASS | S42-legacy | 42 旧状态栏兼容位置 | 1.5s | 顶栏未挂=true 旧位置格/chip（.it[data-zu-key=sysmon] ／ .zu-sysm）存在=true | 42-legacy--group.png<br>42-legacy--bar.png |
| PASS | S12-critical | 12 严重负载与帧卡顿（真实采样 + 临时阈值） | 4.3s | 红值段 4（≥3），警告图标 4（≥1）；cpu=CPU10% memory=内存61% storage=存储57% network=网络↓8.7K/s diskIo=磁盘 I/O读 0B/s gpu=GPU23% temperature=温度— battery=电池100% processes=进程974 performance=帧 P9524.9ms | 12-critical-REAL--group.png<br>12-critical-REAL--bar.png |
| NOT_RUN | S14-stale | 14 数据过期（真实停采 26s 后重订） | 31.8s | 头部状态=部分可用；重订后未出现过期态（采样器立即刷新了样本）；样本年龄 cpu:electron:2s:ok memory:electron:2s:ok cpu:plugin:2s:ok memory:plugin:2s:ok network:plugin:2s:ok cpu:system:2s:ok memory:system:2s:ok performance:system:2s:ok storage:system:2s:ok n | 14-stale--group.png<br>14-stale--tip.png<br>14-stale--bar.png |
| NOT_RUN | S15-unavailable | 15 平台受限 / 共享资源不可用 | 2.9s | 能力表为空（需完全重启加载新采样器收到 V2 帧），本项不适用 | 15-unavailable--group.png<br>15-unavailable--tip.png<br>15-unavailable--bar.png |
| PASS | S24-light | 24 浅色主题 | 3.2s | body 背景 rgb(22, 22, 22) → rgb(248, 248, 248)，资源中心浅色标记=true | 24-light--group.png<br>24-light--tip.png<br>24-light--bar.png |
| PASS | P-observe | 只读观测：真实 rAF 帧窗 / 长任务 / LoAF（12s） | 13.9s | started=true 帧 n=1465 p50=16.7 p95=17.5 max=20 长任务=0 LoAF=1/0 heap=10MB（窗口被遮挡时 rAF 冻结，帧样本可能为 0） |  |
| PASS | P-report | 本地诊断报告文本（脱敏） | 13.9s | 长度 3595 字；含路径/URL=false |  |
| PASS | P-patches | 宿主补丁逐项安装与还原（开发旁路，当前宿主未登记验证） | 14s | throttle=deferred(store-not-found) adaptive=deferred(needs-throttle) switchGuard=deferred(needs-throttle) hidden=deferred(needs-throttle) bigSession=unverified(store-not-found) mask=unverified(selector-missing) paneSwitc |  |
| PASS | RESTORE | 恢复用户原配置 |  | zusage3.show/sysmonCfg/sec/resTab 逐字节一致 |  |
