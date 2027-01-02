  /* ---------- 实例工厂（v61.1）：一个 pane 一套 条/面板/气泡/tooltip/定位循环。
   * slot 0 保留 #zusage-bar/#zusage-tip 兼容 id（泵热更新按它清理），其余实例仅类名。 */
  function spawnInstance(pid, slot) {
    var visInterval = typeof createVisibleInterval === "function" ? createVisibleInterval : setInterval;   // F-01 规则 21：实例内定时器经可见性门控（切片测试无 00 分片工具时回退原生 setInterval）
    var VERSION = "v927";   // v926 old → v927 new（子代理统一浮层不再钉到屏幕左上角：状态条行并入形态下条自身零矩形，「查看 N 个子会话」经被折叠的子代理格打开时回退锚量到全零、被钳到 (12,12)；回退改量条面目视范围（可见格与 ···／⚙ 并集），入口可见时的定位与交互不变）
    // 上一版（主线）：v925 old → v926 new（Theme Engine 2.1 R2 稳定性专项：主题会话文档隐藏后 Core 零自主唤醒——隐藏边沿原子暂停＋换代令牌，撤销 AI TTL／env 去抖／槽位重试／交接超时／统计去抖定时器，隐藏期 aiUpdate／事件／联动／策略只进缓存不投装饰帧，恢复按到期时间一次回中性、在途企鹅交接隐藏即中止；资源监控主题行隐藏即停心跳；status() 新增 wakes 与 paused 诊断；三包隐藏期硬停随主题包升级；状态条布局与交互不变。v925 由 PR 1137 卡顿自适应节流占用）
    // 上一版：v924 old → v925 new（卡顿自适应节流的状态行随帧样本新鲜度自愈：显示器休眠期间装上的层在醒来后自己对账回已生效，窗口转后台后回落到等待依赖，此前要等下一次改配置或切会话才重评；稳定时每拍只多读一次帧样本；节流下限本身一直是按通知现算的，行为不变；状态条布局与交互不变）
    // 上一版（主线）：v923 old → v924 new（⚙ 主题「自定义配置」保存失败不再复活已作废的草稿：点「应用」后回执还在途时还原／关弹框／换主题，或已改出新值、又点了一次「应用」——失败的回执不再把旧草稿放回来，此后点 ✕ 不会落盘已丢弃的改动，也不会把旧主题的草稿写进新主题的弹框；上下文没变时照旧保留草稿供「应用」重试；状态条布局与交互不变）
    // 上一版（主线）：v922 old → v923 new（补丁注册表改按层代际：此前任一包装类补丁被还原都会推进全局代际，关掉大历史会话保护或翻页降频加大页补页后，合并通知层对既有与新订阅全部直通而状态仍报已生效；会话切换后宿主 store 晚到改为有界重试，此前切换触发的那一拍找不到就永远停在 store-not-found；退役滚动遮罩优化：4.0.0 起宿主消息层没有渐隐遮罩，开关开着也是空操作，设置页不再出现这一行，旧配置里的值归一化时丢弃；ZCode 4.2.1 与 4.2.4 加登大历史会话保护、大会话翻页降频、面板进一步合并、切换后大页补页、连续卡顿放慢刷新与定时器归因；状态条布局与交互不变）
    // 上一版：v921 old → v922 new（四卡方案 B：本轮/会话/今日/项目(含全部项目) 统计卡主子拆分改为三列无边框摘要（合计|主会话|子会话，Token+占比+估价）、4px Token 轨道与紧凑拆分明细浮层（四列表格 18px 行高 + 5px 双构成轨）；主子对账与缺失/真零/未完成严格区分，换目标关旧浮层；Chip 不变）
    // 上一版：v920 old → v921 new（资源中心「主题」页签的回退路径修复：会话状态不可用时（会话分片缺席或 status() 抛错）旧单入口样本照常渲染——此前裸读实例记录抛 TypeError，页签停在「正在读取主题诊断…」；实例对不上时主题取 activeIds 首项、不打试用标、不读画布；多实例并存时画布背板像素仍按样本所属实例读；⚙ 主题「自定义配置」点「还原」后作废在途草稿——此后点 ✕ 不再把还原前的改动落盘；状态条布局与交互不变）
    // 上一版：v919 old → v920 new（RaxBox Theme Engine 2.0＋2.1：主题包三线——SnowTale 自然天气/伙伴自治/雪面细节/静态门，FrostRink 新 9 场景+加权播放列表+冬日联动交接，Obsidian obsidian21 十配色+十光效+语义状态光；渲染端 Core 能力协商六键/五档策略仲裁(低电量·隐藏·失焦)/热重载 dispose；⚙ 主题面板八预设+组合导入导出(深嵌套早停校验)+列数迟滞+实际降级文案；主题设置与面板交互不变，旧配置无损迁移）
    // 上一版：v918 old → v919 new（速度格三态：工具在等用户确认时显示「待批 Xs」（琥珀色锁图标）、AskUserQuestion 在等回答时显示「提问 Xs」（问号图标），不再并进「执行中」；亲历的失败轮显示「出错」（红色警示图标）直到下一轮开始，不再回退成更早一段的速度；状态条布局与交互不变）
    // 上一版（主线）：v917 old → v918 new（周额度配速线：套餐额度浮层的周条按窗口时间等分 7 段刻度，竖线标当前时间位置，填充边越过线＝比匀速快，悬停给段位与快慢说明；仅 confirmed 固定周窗绘制、近似周窗照旧一长条，显示剩余口径下线标匀速应有的剩余；5 小时条不变；状态条布局与交互不变）
    // 上一版（主线）：v916 old → v917 new（ZCode 4.2.4 适配：性能补丁登记表新增 4.2.4 行——用户主窗口活体验收（P-observe／P-patches 逐项装卸链／A/B 交替 3×20s）同七项，升级后停用的节流／自适应等优化恢复可用；同批的引擎补丁 4.2.4 登记（阈值锚点同 4.2.3，独立压缩模型取消谓词 Rg→Pg）与渲染桥 4.2.4 pinned 条目在主进程／安装链文件里，不随浮层；状态条布局与交互不变）
    // 上一版：v915 old → v916 new（ZCode 4.2.4 适配：宿主把状态胶囊行装进了折叠容器，只有行里存在未 inert 的原生胶囊才展开——新会话没有原生胶囊时「并入状态胶囊行」的插件胶囊整行被裁掉（元素在、肉眼不见）；行里有可见的插件行态盒时由插件规则把容器撑到宿主同款高度，条收起或盒摘走即回落；状态条布局与交互不变）
    // 上一版（主线）：v914 old → v915 new（套餐额度「显示位置」新增「不显示」档（issue 1112）：输入框工具栏与浮窗都不出额度，状态条额度格仍归排序卡「套餐额度」开关——选「不显示」并打开开关即只在状态条显示、保持输入框简洁；旧「状态栏」档的迁移落点随之改为「不显示」；精简样式下该档不回退工具栏；状态条布局与交互不变）
    // 上一版（主线）：v913 old → v914 new（独立压缩模型与思考强度：通用设置「自动压缩阈值」「独立压缩模型」分卡配置，手动、自动与超上下文压缩可用指定模型与思考强度，模型不可用或摘要生成失败回退会话模型；修复压缩分隔线统计在滚动长会话错位、桌面压缩成功后漏显统计；状态条布局与交互不变）
    // 上一版（主线）：v912 old → v913 new（支持者名单滚动上限 3 行→6 行、行高 78→96px：金额展示让卡片月份行折两行后，2 行名单不再出现滚动条，超过 6 行才滚；状态条布局与交互不变）
    // 上一版（主线）：v911 old → v912 new（支持者名单金额展示：快照行新增可选 amount 键（域/CLI 白名单同步），卡片月份行显示「2026.12.29 · ¥20.00」，无金额行与匿名行不变；状态条布局与交互不变）
    // 上一版（主线）：v910 old → v911 new（ZCode 4.2.3 适配：性能补丁登记表新增 4.2.3 行——macOS 隔离第二实例真机验收（P-observe／P-patches 装卸链／A-B 帧 3×20s）同七项；状态条布局与交互不变）
    // 上一版（主线）：v909 old → v910 new（社区讨论入口：⚙ 设置面板「反馈问题」右侧新增「社区讨论」按钮、可在面板里打开的左侧导航入口、经 domain-market-settings 的专有收件箱桥打开社区视图；社区页本体是扩展视图 extension-view-community.js；状态条布局与交互不变）
    // 上一版（主线）：v908 old → v909 new（Obsidian 1.0.7「提交回弹」开关与 schema 1.0.1：主题设置模块开关区新增独立开关，可关闭回车时输入框的缩放动效；旧设置档缺键按缺省补齐；静态目录随包表前移；状态条布局与交互不变）
    // 上一版（主线）：v907 old → v908 new（SnowTale 1.5.17 生命周期稳定性与确定性验证：慢帧降级后的恢复不再一次 latch、GPU 受控回退与同一份几何的重挂不再把雪从头再来；静态目录随包表前移；状态条布局与交互不变）
    // 上一版（主线）：v906 old → v907 new（SnowTale 1.5.16 渲染可靠性与收尾：GLSL 真实验证失败不再被当「环境缺失」跳过；Canvas2D 坡面明暗按分区保底＋预算分配、不再挤掉左右两侧；卡片顶的雪不再是平台、铲后回盖不再是一排小雪块；铲车前的卷浪是起伏的自然峰；状态条布局与交互不变）
    // 上一版（主线）：v905 old → v906 new（SnowTale 1.5.15 自然雪感：Canvas2D 深度色带与坡向明暗按 GLSL 同一条曲线画、卡片底下的长条随厚度自适应起伏并在两端收成坡脚、卡片下角不再立尖角、卸雪贴卡片那面收成坡面、雪浪着色去横纹；无头浏览器探针真实可执行才跑真机用例；状态条布局与交互不变）
    // 上一版（主线）：v904 old → v905 new（SnowTale 1.5.14 纯净新雪：材质去灰斑与竖纹、地形消针柱与平顶、输入卡顶的雪按积雪厚度封顶并在状态胶囊两端渐变过渡、窄塔柱摊成雪裙；状态条布局与交互不变）
    // 上一版（主线）：v903 old → v904 new（FrostRink／Obsidian 不再按系统「减少动态效果」降级：两包的门恒不降级、各自的降级分支删除，frostrink 1.2.2、obsidian 1.0.6；状态条布局与交互不变）
    // 上一版（主线）：v902 old → v903 new（大窗会话不再卡死：事件归约、性能投影与提示词自绑订阅接入成本预算合并，不再逐条通知整窗深拷贝；合并帧按行内开始时间补回短工具跨度）
    // 上一版（主线）：v901 old → v902 new（修复 Obsidian 自定义配置点击色板即时预览与自动解锁跟随明暗，obsidian 1.0.5）
    // 上一版（主线）：v900 old → v901 new（宠物趣味彩蛋与主进程异步化：3 层以上高塔塔顶戴像素王冠、逗笑传染身边伙伴、第三方精灵轻拍挥手，逗笑与拍打会摇塔；未指定主伙伴时任务按轮点名、闲聊关怀轮流发言；配置写入与陪伴档案读写改异步，不再阻塞主进程事件循环；语料新增工作、日常、久坐与深夜台词）
    // 上一版（主线）：v899 old → v900 new（SnowTale 主线程每帧预算：雪花触面快判（最高雪沿缓存）、逐片常量外提、显示轮廓游标查找与顶点取值直取——物理／账本／显示逐位不变，snowtale 1.5.13）
    // 上一版（主线）：v898 old → v899 new（主题设置头部微调（2026-12-25 用户要求）：总开关「自动更新／启用主题」改并排一行（wrap 弹性横排、窄屏自动换行）；删头部 8px 顶距，标题起点与其他分区一致）
    // 上一版（主线）：v897 old → v898 new（收窄 Obsidian 边缘流光高度并压低粒子基础亮度，匹配 Antigravity 纯黑高对比，obsidian 1.0.4）
    // 上一版（主线）：v896 old → v897 new（修复主题卡片下载/更新中 4 按钮挤压换行与溢出卡片右边界，.zu-theme-row 允许折行且主按钮不折字）
    // 上一版（主线）：v895 old → v896 new（强化 Obsidian 提交回弹与边框光脉冲、5 点起飞粒子冲击波，obsidian 1.0.3）
    // 上一版（主线）：v894 old → v895 new（修复 Obsidian 回车提交捕获监听 capture:true，obsidian 1.0.2 同步目录版本与字节）
    // 上一版（主线）：v893 old → v894 new（修复昼夜像素摆件升层锚点计算与拖拽钳制、天气总开关自动联动效果范围与状态提示、恢复双层地面并纳入插件胶囊与 ⚙ 按钮、修复 csMascotLift 双重抬升舞台）
    // 上一版（主线）：v892 old → v893 new（修复 Obsidian 自定义配置槽位属性 data-zu-theme-slot，obsidian 1.0.1 同步目录版本与字节）
    // 上一版（主线）：v891 old → v892 new（SnowTale 1.5.12 发版同步目录版本与字节）
    // 上一版（主线）：v889 old → v890 new（主题架构升级 schemaVersion 3：支持 Obsidian＋SnowTale＋FrostRink 原生多主题并存；静态目录新增 mode/slot 冲突规则与 v2→v3 无损自动迁移；诊断钩子按 themeId 命名空间化；结霜时彩虹光边自动让位）
    // 上一版（主线）：v888 old → v889 new（新增按需主题包 obsidian@1.0.0：MIT 净室重写 Classic Obsidian 四套配色、超椭圆彩虹光边、WebGL2 地平线流光与对话区波纹；主题页头新增自动更新开关与 6 小时前台周期复查；静态目录与缩略图随动）
    // 上一版（主线）：v887 old → v888 new（额度按本 pane 模型取源：同一供应商被多个 pane 用不同模型选中且额度各不相同时（Magpie 网关多上游），主进程按模型另立额度源并随视图推 byProviderModel 映射（供应商加模型为键），渲染端取源时先查这张表，各 pane 各看各的额度，不再都显示先上报的那个 pane 的套餐；未分源的供应商（旧主进程、适配器不认模型）仍走 byProvider 的供应商级映射，已分源的供应商查不到映射时不出 chip（回退会显示别的 pane 的额度）；额度消耗明细请求在本 pane 的模型命中分源映射时带上模型 id，由主进程按映射定源，明细跟着各自的源走；其他源一行里没有读数的空卡不再显示成有额度；外部贡献 PR 1065 审查修复）
    // 上一版（主线）：v886 old → v887 new（GLM-5.3-Flash 限时 5 折活动窗官方延期至 2027-01-31——峰谷倍率徽标 Flash 行活动备注文案 11.24–12.24 → 11.24–1.31；token_pricing 倍率表终点与测试锚点同批顺延）
    // 上一版（主线）：v885 old → v886 new（审查收口：撤回 v884 的芯片行就位量测——所引诊断并不指向它改的状态，稳态每帧读一次几何，落穿后每两拍重挂一次同一条隐藏行；主题锚定弹层豁免收窄并统一成一条判据——只豁免带 hideOthers 标记 data-aria-hidden 的 aria-hidden 祖先且须有 Radix 弹层壳在文档里，inert 与不带标记的 aria-hidden 照旧，SnowTale 网关与 reader、FrostRink 网关与输入壳读取四处同步；目录版本数据随 snowtale 1.5.10、frostrink 1.1.5 更新）
    // 上一版（主线）：v884 old → v885 new（修复：打开模型列表雪堆立马清空——主题 reader 的 visible() 对祖先 aria-hidden 的检查与网关同口径豁免（Radix 锚定弹层壳在场时；inert 不豁免），输入壳与芯片不再被判不可见，雪檐、芯片帽、地面不再整块退化成 dock 边条（真机 reader 读数 4 面→10 面）；目录版本数据随 snowtale 1.5.9 更新）
    // 上一版（主线）：v883 old → v884 new（修复：芯片行「就位早退」补可见性量测——选视觉模型等重切换把原生状态行留在隐藏子树（isConnected 在、盒子 0×0）时不再永远就位，连续两拍 0×0 落穿重挂，芯片行连雪帽不再整行消失（真机 csMountFail rowInRoot:false 实证）；并带主题包 1.5.8/1.1.4 目录版本数据；此条的芯片行量测已在 v886 撤回）
    // 上一版（主线）：v882 old → v883 new（性能优化：状态条轮播空闲时跳过 restoreAllChatLoadingRows 全量扫描并放宽空闲探测至 250ms（活跃态仍保持 65ms）；SnowTale 失焦可见时切 30fps rAF 门控并暂停阶梯观测，减少渲染与 GPU 开销）
    // 上一版（主线）：v881 old → v882 new（RaxBox 全面热更新 3.0 渲染端：热更新整条重注入前导出上一代 UI 快照（设置面板开合、分区、滚动、焦点与选区、未保存草稿），新代首个实例按 owner 认领并恢复；输入法组合中经 __zusageUiBusy 让主桥延后这一窗的重注入；主题包 snowtale 由 1.5.6 升 1.5.7、frostrink 由 1.1.2 升 1.1.3（场景状态迁移与参数原位更改），目录版本随动）
    // 上一版（主线）：v880 old → v881 new（heavy 对账拍的降频退避在墙钟停走时改按单调钟计窗：测试夹具把 Date.now 冻结成常量时，首个不低于 16ms 的拍之后退避窗永不到期、对账永久跳拍，协调器派发的 composer 与会话同步不进实例（额度格永不挂出、重推帧不自愈）；墙钟在走时行为逐字不变）
    // 上一版（主线）：v879 old → v880 new（RaxBox Theme Engine 3.1 R2 渲染端：主题中心状态行照实区分「已回滚至 x · 可手动重试 y」「使用中 · y 已下载，可应用」「已跳过 y，可手动重试」「资源损坏，可校验并修复」；主进程 theme-list 的候选状态（held／prefetched／damaged）与选锁同一口径，installedVersion 恒为普通应用真正会用到的版本；资源损坏的主题在错误区给「校验并修复」入口；三轮审查后的修复：「校验并修复」能修到的只有用户回滚过的版本时主进程不替用户重选——面板说明「能修复到的只有你回滚过的版本，没有替你切换。要用它，请手动更新或应用」，自动同步链的预取带 auto、网络类失败同样进退避；收口审查后的修复：卸载失败后的「重试」回到删除确认、不当成应用，同主题别的操作的终态不提前清掉回滚在途）
    // 上一版（主线）：v878 old → v879 new（issue 1049 会话重块按修订下发：完整会话行的 sub / agentUsage 按会话族变更戳缓存、未变不重传，渲染端把 heavy_ref 行还原成与全量帧逐字相同的完整行；状态条布局与交互不变）
    // 上一版（主线）：v876 old → v878 new（读库忙锁文案收口：状态条「用量查询失败」徽标与用量／工具明细弹窗不再出 "database is locked" 原话——徽标原因显示「用量库正忙（宿主正在写入）」并照旧说明会自动重试，明细弹窗的 db_locked 改为「用量库正忙，请稍后重试」；Python 侧已对忙锁短退避静默重试，这里是仍忙时的兜底文案；v877 已被在途的 1051 号 PR 占用，让号，上一跳 v876 是 SnowFX 5.2）
    // 上一版（主线）：v875 old → v876 new（SnowFX 5.2 Living Snow & Verified GPU Physics：两侧雪丘＋铲雪车状态机＋连续雪浪＋倾斜铲斗扫掠碰撞＋MLS-MPM 四种材料＋GPU 材料点布局与回读代际；主题包 snowtale 由 1.5.5 升 1.5.6，目录版本随动；状态条布局与交互不变）
    // 上一版（v875）：RaxBox Theme Engine 3.1 渲染端：主题中心「重新下载」统一为「校验并修复」并照实反馈结果、在途操作给「取消」、未安装主题不显示修复／删除、busy／no_previous 不再露内部码、可更新写明目标版本、主进程持久的失败记录重开面板仍说明「更新失败，继续使用 x」、同 revision 再广播触发重列；会话 theme-load 在途去重（不再挂出两个 live 实例）、回默认清 lastFault、done 账随试用实例清、转正后旧草稿不回流、dispose 冲刷统计；客户端自动同步链终态先于回执不再白等 120 秒；静态目录 snowtale 1.5.5、frostrink 1.1.2（WebGPU 设备随 run 释放、首帧只认真画的一帧）
    // 上一版（主线）：v873 old → v874 new（生成性能浮层 Compact 1.1.1：模型名量尺的字体状态一致性——共享 canvas 的每套量尺在量之前都回读核对自己的字体与字距是否在 context 上（canvas 被外部重置也不脱节），换了字体才重新赋 ctx.font 与 letterSpacing、赋值后回读核对、切不过去不记成成功；字体签名改取元素的真实字重（图例 chip 继承宿主字重，不再与榜单共用 500）；字体纪元推进时激活签名一并作废，旧纪元的量尺再被用到时数字步进按新字体资源重量；取不到 context 不再一次性挡住后面的测量；名称适配的可用宽度按 0.5px 向下取整，相近宽度共用一份缓存时窄的那份不超出自己；榜单重建后缓存的行节点已脱离文档时不再只看签名跳过——点行后重建榜单会同步派发 focusout 重入一次同步，外层换出的新节点此前拿不到适配文本、全名被尾部省略号硬裁；榜单序号列宽改取 14px 与两位数字宽的较大者，大字号下两位数不再把那一行撑宽、各行名字格同宽；量尺切不过去的那一次不把结果写进名称缓存；图例行换节点后作废适配签名，点图例 chip 后新 chip 不再显示全名被硬裁）
    // 上一版（主线）：v872 old → v873 new（issue 1042 药丸样式优化：状态条额度格字重 600、条目间距 12px、竖线两侧 5px 由胶囊主题推广到默认等全部主题；量宽探针缓存键同步去 pill 限定，折叠档按新盒模型量宽；选择器以 .zusage-root 限界，工具栏 chip 与浮窗不受影响）
    // 上一版（v872）：生成性能浮层紧凑化二轮：定位与样式共用同一对档位属性、三级高度策略都不盖锚点、低高度态自然高按布局环境签名失效；极低高度档改为只占锚点一侧并内部滚动（盖住速度格会让浮层反复开关直到卡死）；窄屏分档改按 HUD 内容宽 650／540／440，请求数与模型数并成一格、占比排序入口保留；字号可读性下限与统计行高随字号；模型名适配缓存键带字体签名、榜单级消歧、字素安全截断、行按钮补完整 aria-label、读取改两级缓存；气泡走廊——指针移进伸出浮层的气泡不再丢悬停；二轮审查修复随本 PR 进 main：极低高度档收得起、气泡走廊不跨子文档、外框缓存与名字适配随布局环境失效、图例 chip 消歧与整表查重（撞号说明：该线二轮原选 v854，第一次合并主线时顺延的 v866 又被主线占用，再顺延到 v872）
    // 上一版（主线）：v870 old → v871 new（SnowTale 卡顿双修（2026-12-21 深夜取证批）：R1 宿主读链——祖先布局趟内解析一次（layoutOf 缓存）＋屏外文本块按几何早剔除，重读不再逐层重复 getComputedStyle；R2 雪景背板——canvas 像素预算 8M→4.5M 且挂载/跨屏按 limitSnowPixels 再钳制；主题包 Core 热换只标记 data-zu-theme-released 不发 dispose 时，实例自查标记兜底拆会话与监听（防隐藏窗口旧读链滞留）；目录 snowtale 1.5.3→1.5.4 登记）
    // 上一版（v870 预览层 ✕ 字形）：v869 old → v870 new（联系与支持预览层右上钮字形改 ✕：外观用关闭形、行为仍是返回总览（aria 与悬停提示仍报「返回」），纯字形替换零协议改动）
    // 上一版（v869 重上批）：v868 old → v869 new（联系与支持预览层按用户反馈改版：去掉左上「返回」钮与标题行，右上 ✕ 改为唯一「返回」——只关预览回总览、不再关整个弹窗（关弹窗仍走 Escape 分层/遮罩/壳关闭钮）；焦点、Tab 循环与 Escape 接管协议零改动；本号为重部署顺延——上一轮 v867 构建热修上线后未及提交，即被 1036/1038 两 PR 的 main 构建覆盖，功能在此号完整重上）
    // 上一版（主线，resmon 采样收编）：v867 old → v868 new（撞号顺延：v867 被 1036 号 PR 的 DOM 性能批与本 PR（resmon 采样收编）同轮占用——本号记 resmon 收编：
    //   ① 资源中心「主题」页签采样修复——文档隐藏即复位采样会话（visibilitychange 作废在途回执与差分基线）、主题切换/换代按身份指纹拒绝旧回执、回执实例与会话实例表比对防陈旧样本、两拍差分加 3s 间隙上限；
    //   ② 主题卡使用中亮白边（data-theme-active 配套））
    // 上一版（主线，DOM 性能批）：v866 old → v867 new（DOM 性能批：状态条与浮层的重复读写减负——额度续跑精确查任务条与主面板、报错重试与额度横幅的观察器只在空闲时预过滤，
    //   悬停浮层内容不变不再整段重写、模型名缩字号按轮读写（强制布局随轮数不随节点数）、额度项触顶后不再扫后代、增强历史面板外壳走树同步（搜索框与下拉不再重建），
    //   宠物拖拽监听按下才绑、问询卡同一拍只查一次；行为与界面不变）
    // 上一版（主线）：v865 old → v866 new（SnowFX 5.1「Living Snow World」：主题目录 snowtale 1.3.2→1.5.3——两侧自然雪丘改真实质量域（heights，edgeBank/bankTick 地形线退役）、
    //   整丘鼠标交互（动态命中带/挖雪/风蚀/丘区滚坡）、CPU MPM 材料点进双后端渲染（mpmVisible）、WebGPU 生产 runner（CPU 质量权威＋GPU 回读视图）、新调色板与受光调制；
    //   主题包内容全在包分片（10/11/14/15/17/18/19/39/41/42），Core 静态目录只随版本与体积登记，主题独立热更）
    //   上一版（v865）：1031 号 PR 与 main 的 1034 号 PR 并档收口：VERSION 台账双链合并——1034 号 PR 的红包卡条目为 v864 正典、雪堤线 v852–v863 转为历史链保留；
    //   本号只为并档占位，无独立功能变更； SnowFX 5.0 审查修复（patch 事务返回形状、GPU WGSL 死链、渲染两后端对齐、贴地摩擦方向）随本 PR 进 main）
    // 上一版（主线）：v852 old → v864 new（撞号顺延：v853 已被在途 1030 号 PR 认领，在途 1031 号 PR 的分支台账已依次占到 v863；联系与支持弹窗三卡化——
    //   新增「领红包」卡（支付宝扫码领红包，二维码资产由 scripts/build_contact_qr.py 从活动原始数据本地生成、Apple Vision 离线解码验收），
    //   联系我/打赏我/领红包三卡等宽等高、绿金红三色强调走宿主 success/warning/danger Token；设置底栏入口改名「联系与支持 · 领红包」；
    //   三个二维码均可点击放大——弹窗内预览层展示白底黑白标准码，Escape 分层（先关预览再关弹窗）并把焦点还回原二维码；
    //   列数按弹窗内容宽容器查询降档（三栏→两栏→单栏），短屏内滚；零新增网络请求、零追踪）
    // 上一版（雪堤线，1031 号 PR 链，与本地 main 的 18879c9d 同内容）：v862 old → v863 new（雪堤坡脚方角真因（读真机 __raxGeometrySnapshot 定案）：方角是**积雪**堆的——坡脚列基线落地了但容量仍按主 smoothstep 收（落地 taper 没进容量），deposit 的雪丘生长又把它抬回满厚度，坡脚积雪 20px 堆成垂直边；容量改为 ×taper 收到 0.6px 并给坡脚／内侧收口带的列打 gapCapped（雪丘不得抬回）（2026-12-22）；静态目录字节随之更新，常驻体积不变）
    // 上一版（雪堤线）：v861 old → v862 new（雪堤坡脚方角：v861 的落地坡在 lift≈1.7px 处被分段谓词垂直截止（落地列无雪不算地形列）、底顶点 padBot 又让坡脚 alpha≈0.7 不淡出——39 段尾吞紧邻的坡脚列画到 0（occluders 投影下的卡下列不吞）、41 坡脚列按 lift 收窄 padBot 让 thick→0 被着色器丢弃、堤体名义基线放大只给坡身（2026-12-22 真机复量）；静态目录字节随之更新，常驻体积不变）
    // 上一版（雪堤线）：v860 old → v861 new（雪堤外端坡脚落地：v860 的「外推到雪视口缘＋封口裙」在真机无效——雪视口右缘同样内缩 16px，外推量恒 0、右缘仍有 20px 背景缝；改为堤峰内收 FOOT＝max(pile 边缘内缩量, 0.35×峰高)、外端 16px 内加落地 smoothstep，坡脚在 pile 边缘落到 ≈0，雪堆以自然坡脚收尾不再直壁贴背景（封口裙代码撤回）（2026-12-22 用户续做）；静态目录字节随之更新，常驻体积不变）
    // 上一版（雪堤线）：v859 old → v860 new（雪景两修：①除雪后右侧黑色竖条＝地面 pile 右端比窗格内缩 16px，堤峰落在 pile 边缘、推平回长后 pile→窗缘成直壁黑缝——堤峰外推到雪视口缘（bankExtendL/R）＋39 封口裙节点填满空隙；②树／雪人只在左侧＝分配器锚侧恒左 30%＋树请求点 0.3×0.55＋雪人 0.16 硬编码——改为按请求点定锚侧、地面左右空地各种一棵树、自动雪人按伙伴序号左右轮换（2026-12-22 用户）；静态目录字节随之更新，常驻体积不变）
    // 上一版（雪堤线）：v858 old → v859 new（雪景两连修：①黑色竖纹＝踩实把列高压穿成地形列、填充体在着色器退化成贴地暗色——地形列填充体名义厚度放大（v 钳 0.65 中调雪体）＋踩实保底 0.4px 不再踩穿；②铲车推平改整条清到 0（原 15% 残根＋75s 回长太快，用户看着没清）＋回长放慢 tau 150s（2026-12-21 用户：黑色依旧＋除雪车没清空两侧高雪堆）；静态目录字节随之更新，常驻体积不变）
    // 上一版（雪堤线）：v857 old → v858 new（雪景脚印去黑：伙伴站立不再原地盖章（与上次盖印位移 ≥5px 才落印）＋印迹 alpha 0.55→0.24＋寿命 30s→12s——原地同位印叠成黑团、来回散步叠成黑带（2026-12-21 用户：雪堆上黑色的东西太丑）；静态目录字节随之更新，常驻体积不变）
    // 上一版（雪堤线）：v855 old → v856 new（雪景铲车推平两侧雪堤：刀口过境把堤高削到残根（≥2px 或 15%）并喷雪屑，之后按 tau 75s 慢回长设计堤形——两侧雪堆从永久地形改为「清扫↔积累」循环（2026-12-21 用户：除雪时两侧的雪堆雪丘没有清理掉）；堤不在账本、推平回长不动守恒；静态目录字节随之更新，常驻体积不变）
    // 上一版（雪堤线）：v854 old → v855 new（雪景窄窗防遮框：靠墙雪堤跳过被控件压住的列——地面 pile 横贯全窗时堤跨 316px 会伸进输入框正下方，堤体（fb 填到底）整段画在卡片上（2026-12-21 用户：窗口缩小后两侧积雪遮盖输入框）；堤只留在卡片两侧空地、空地坡形照旧；静态目录字节随之更新，常驻体积不变）
    // 上一版（雪堤线）：v853 old → v854 new（雪景脚印跟脚走：步印记录加 dx/dy 左右脚交替与 rx/ry 印面尺寸——按物种脚宽表 BUDDY_FOOT_W×scale 折算、渲染按元数据落印，不再全是同一个 4.2×1.7 中心点（2026-12-21 用户：印子和雪人的脚对不上）；无元数据的盖印退回固定小印；静态目录字节随之更新，常驻体积不变）
    // 上一版（雪堤线）：v852 old → v853 new（雪景 AI 联动可感化：相位基线 0.4/0.3→0.55/0.45、平均风 +130px/s·level、慢摆 ±150px/s·12.6s、落速 ×(1+0.45·level)、安静态入场暴雪一阵（12s 冷却）——用户默认暴雪强风下原幅度淹没在基线天气里（2026-12-21 用户反馈感知不到）；开场一阵借既有暴雪配额语义；静态目录字节随之更新，常驻体积不变）
    // 上一版（HUD 线，1030 号 PR 一轮；该号只在本线分支内用过、未单独发布，二轮顺延为 v872）：v852 old → v853 new（生成性能浮层紧凑化：默认 760×400 CSS px（原 960×530，面积约减 40%），按视口四档 800×420／760×400／720×380／680×360；字号在 HUD 根上收一档（正文 12、说明 11、图表标签 10.5、主值 24、统计数字 16），统计行定高、各状态与档位间外层尺寸一致；左栏行高 35→24、760 宽下完整显示 6 行；模型名与图例 chip 放不下时换「家族…后缀」智能省略；柱状图数值标签单排放不下时按顶边对齐叠一排、顶部留白按真实高度换算；柱宽上限 24→20、节点与柱顶圆角同步收小；窄屏渐进收起阈值随新宽度改为 680／540）
    // 上一版（主线）：v851 old → v852 new（资源与性能监控加「主题」页签：动态主题包跑在隔离世界、它自带的只读诊断钩子主世界读不到——主进程主题域新增只读动作 theme-diag
    //   经既有原语读一次 __raxThemeDiag／__raxSceneStats／__raxDiag；渲染端新分片 05-resmon-theme 只在页签打开期间搭 Tooltip 心跳采样，派生帧率／场景耗时／积雪上传速率，
    //   画三卡＋渲染／负载／资源／状态；原生主题、会话失败、文档隐藏、离开页签零请求，不翻 __raxSnowDebug、不改主题包与协议；主进程主题域是热换域，零重启生效）
    // 上一版（主线）：v850 old → v851 new（主题包版本顺延：snowtale 1.3.1→1.3.2、snowtale.schema 1.1.0→1.1.1——冰棱每帧写回宽高不再回弹闪烁、
    //   AI 联动加相位基线与推风、鼠标扫风扩到输入框与中层、两个联动开关默认开；静态目录与契约随之更新，常驻体积不变）
    // 上一版（主线）：v849 old → v850 new（像素伙伴画到雪景前面：停靠态舞台原是 composer 输入面的子节点，困在外壳 z-10/z-20 的层叠上下文里，
    //   永远低于主题图层 .zu-theme-layer（z-index:30），状态行上沿的雪檐盖住伙伴下半截；现在舞台挂到 body、固定定位、z-index 31，每拍按宿主客户矩形镜像几何，
    //   宿主断连/inert/零矩形/礼貌隐藏即整台隐藏；通知链的重建判据不再看父节点）
    // 上一版（主线）：v848 old → v849 new（主题包版本再顺延：frostrink.schema 的字节与线上 503/504 已接受的 1.0.1 不同却同号，清单 505 因此被客户端整份判 version_conflict、雪景升不上去，schema 顺延到 1.0.2；frostrink 因入口写死 schema 版本随之升到 1.1.1；静态目录与契约随之更新，常驻体积不变）
    // 上一版（主线）：v847 old → v848 new（撞号顺延：本线原号 v846 已被在途 1018 号 PR 主题包续批认领、v847 已被 1019 号宠物单层地面占用；Issue 1009：速度格悬浮弹窗子代理明细不再锁工具态，主会话生成/思考期有新鲜槽位同样列各子代理速度与合计行）
    // 上一版（主线）：v845 old → v847 new（撞号顺延：v846 已被在途 1018 号 PR 主题包续批认领防撞；宠物单层地面：状态行在时宠物全程贴状态行上沿，走出胶囊区间不再降到输入卡顶——空闲态药丸行常只剩一颗窄胶囊，宠物大半时间站在药丸行下面（用户实报「宠物掉到状态栏药丸下面」）；排队高盒阶段 lift−queueLift 侧地面算成负值、把宠物悬到药丸上方的问题一并消灭；AdjustStage 对账拍补站立宠物落位吸附）
    // 上一版（主线）：v844 old → v845 new（主题包版本顺延：snowtale 从 1.3.0 升到 1.3.1（线上 1.3.0 是不含用户雪人修复的那份字节，同号不能两种内容）、frostrink 从 1.0.1 升到 1.1.0（完整复刻后体积从 6 万涨到 29 万字节，同样与线上同号不同内容）；静态目录与契约随之更新，常驻体积不变）
    // 上一版（主线）：v843 old → v844 new（撞号顺延：主线 snowtale 1.3.0 用户雪人修复已占用 v843；本线内容不变＝修「经典伙伴下场不下场」：第三方宠物在场时 zuMascotMode() 坍缩为 custom，原生阵容变化不进舞台重建指纹——zuMascotStageKey/预览 modeKey 显式并入 zuMascotNativeList()，GLM 小智等经典伙伴在第三方在场时下场/启用即时生效）
    // 上一版（主线）：v842 old → v843 new（雪景：站在胶囊上的用户雪人遇胶囊消失、哪儿都站不下时不再被收走，只往下落、和用户树一样落到同一个窗格的面上，窗格里再没有面才归还雪量；伙伴雪球炮在途时面序变化不再每帧抛错——都在按需下载的场景包 snowtale 1.3.0 里，常驻体积不变）
    // 上一版（主线）：v841 old → v842 new（FrostRink 完整复刻 AI Studio 冰霜场景与体素引擎、squircle 圆角、5.5s 渐冻/0.8s 径向融冰、后台保状态、busy 可结霜、开发热更 dev-local 钩子与主题设置弹框样式统一；并入 SnowFX 4.1 主线 v841）
    // 上一版（主线）：v840 old → v841 new（SnowFX 4.1：主题 Core 给场景包送 AI 快照与离散事件（生成速度/成败终态/重试，经既有 env 通道与新 event 类型）、主题设置 31→33 键的迁移与校验、静态目录登记 snowtale 1.3.0——照片级降雪、雪体材质、AI 联动、场景玩法、鼠标扫风、音频总线、装饰与六预设都在按需下载的场景包里，常驻体积只多约 5 KB）
    // 上一版（主线）：v839 old → v840 new（雪景：排队盒子并入输入卡片、伙伴不再盖住状态胶囊；摆件松手后一律竖直下落，落点依次找胶囊顶、正下方空位、顺行最近的空位、卡片旁地面，整排胶囊排满檐口也不再弹回原处——都在按需下载的场景包 snowtale 1.2.7 里，常驻体积不变；v836 至 v839 已被主线占用，顺延防撞）
    // 上一版（主线）：v838 old → v839 new（第三次撞号顺延：主线 FrostRink 1.0.1 已占用 v838（默认待机场景随机轮换）；本线内容不变＝pinned-only 面显＋已配置候选＋官方套餐映射）
    // 上一版（主线）：v837 old → v838 new（FrostRink 1.0.1——默认待机场景改随机轮换（用户要求），schema 随 defaults 内容寻址同步升版，目录/打包链/文档/测试字面量全套跟上）
    // 上一版（主线）：v836 old → v837 new（主题卡未收录错误码随文案露出——「操作失败」兜底行附原始码（invalid_config 等排查不再抓瞎），守护测试断言跟上）
    // 上一版（本线）：v836 old → v837 new（排序卡名单改用提示词增强「ZCode 已有供应商」同款逻辑：官方套餐 Key 映射原生行（BigModel Coding Plan／BigModel Start Plan）、中转行按完整 id 取名（BX-GPT 而非 custom xxx））
    // 上一版（本线）：v835 old → v836 new（口径收紧：「已配置」＝真查到过数据或有 Key 的宿主中转——⚙ 开关开着但没配 Key 的源不再列）
    // 上一版（本线）：v834 old → v835 new（用户口径四度校准：排序卡候选只列已配置——⚙ 已启用源＋宿主已有中转＋查询发现过的；「未启用」标注退役）
    // 并行线（主线）：v834 old → v835 new（速度 Tooltip 左右分栏线与无首字评分线合并落库升号）／v835 old → v836 new（HUD 统计行数值字号 14→18px 随字号档联动）
    // 上一版（主线）：v832 old → v833 new（FrostRink 桥面修复：导出面退役测试后门回 handle/dispose 两键、闲置结霜测试改走真实定时链，观察器与轮询计入诊断资源桶、frostOpacity 默认对齐滑杆网格；目录字节随包源码回填，顺带修正合流时 snowtale@1.2.6 的陈旧回填）
    // 上一版（主线）：v831 old → v832 new（FrostRink 冰霜待机主题上架：frostrink@1.0.0 进目录与打包链，主题卡缩略图改 ZU_THEME_THUMBNAILS 查表；snowtale 同步 1.2.6——12-18 设置表单微调随包内容按不可变纪律顺延）
    // 上一版（本线，已并入上文归一）：v830 old → v831 new（按用户反馈：状态条额度格只显数值（名称在悬停与清单里），供应商候选列出全部已注册数据源（未启用的标「未启用」）；v826–v828 已被并行线占用）
    // 上一版：v828 old → v831 new（主题包自动同步：浮层首份快照落地后 zuThemeAutoSync 一拍——活动主题走 update 全链、非激活主题 theme-prefetch 落新锁即止；v829、v830 被并行线运行目录构建占用，跳号防撞）
    // 再上一版：v827 old → v828 new（issue 998 第二根因：换发被判令牌失效即改读新式登录态键重试，plan_auth 回执带失败环节并在浮层展示；v826、v827 已随 PR 1000/1001 占用）
    // 再上一版：v826 old → v827 new（主题目录行同步 snowtale 1.2.5 版本与字节——雪球直接拖拽与甩出砸散、伙伴下地面搭梯子回檐口、摆件拖出输入框、材质档雪堆修复、质量阶梯降档门槛放宽、雪球摞着不限两个可拖可打倒在按需下载的场景包里，常驻体积不变）
    /* issue #55：这三个 var 必须先于下方 buildPanel() 的调用完成赋值——var 只提升声明不提升
     * 赋值，而 buildPanel → syncUpdate 首轮执行就会读它们（赋值语句曾排在调用点之后，
     * v1.5.2 首轮读到 undefined 抛 TypeError 拖垮实例创建）。配套函数是声明有提升，留在原位。 */
    var instanceDisposed = false, heavyTimer = 0, frame = 0, themeObserver = null;
    var detRootEl = null;   // v174：本实例会话根（最近 data-session-id 祖先），随 setComposer 更新
    var globalListeners = [];
    function listenGlobal(target, type, fn, capture) {
      target.addEventListener(type, fn, capture);
      globalListeners.push([target, type, fn, capture]);
    }
    function inactive() { return instanceDisposed || stale(); }
    /* ---------- 状态（实例级） ---------- */
    var excOn = false,    // 本 pane 会话处于"上下文超限被拒"状态（render 时按 picked 会话计算）
      excGone = false,    // 用户点 ✕ 关闭了本次气泡；超限解除后自动复位
      nativeCtxVal = 0,   // 本 pane 输入框卡片上读到的原生上下文总量
      lastSub = null,     // 子代理明细面板数据源
      instSid = "",       // 本 pane 当前会话（composer 祖先链 data-session-id）
      pendingSid = "", wantedEl = null, scopeStamp = "",   // 协调器派发的最新 composer/会话
      shrink = 0,         // 默认条：0 完整、1 紧凑、2 隐藏次要计数
      narrowCheckAt = 0, narrowFontKey = "", narrowWidths = null,
      narrowMeasureAt = 0, narrowRebuildSeq = -1, barRebuildSeq = 0, narrowSig = "\u0000",   // v728 窄宽探针按需重测：上次测量时刻 / 上次测量时的条面重建序号 / 条面重建序号 / v755 上次测量时的条面内容签名
      bridge = { handle: null, turnId: "", timer: 0 },   // v71 本 pane 的 renderer store 订阅
      lastBand = null,    // v92：本 pane 上下文分档（ctxBandOf 结果，原生按钮增强的数据源）
      ctxBtnCache = null,   // v92：本实例上次增强的原生按钮（还原/对账引用，不依赖 cardCache 存活）
      lastQuota = null, lastQuotaAll = null, lastResets = null, quotaProvider = "", quotaModel = "", quotaFallback = "", quotaChipCache = null,
      quotaSourceId = "", quotaSelection = null, quotaPaneRoot = null, quotaSelectionObserver = null, quotaMarkerSeen = false,   // 当前 pane 模型选择与额度来源
      quotaRespLevel = "", quotaRespProbe = null,   // v382 工具栏四级响应：当前等级/离屏测量节点（实例级，dispose 清理）
      gitChipCache = null, gitRefreshPath = "", gitRefreshRequestId = "",   // Git chip 节点与刷新状态
      gitLevel = "", gitAvailSig = "", gitAvailVal = 0, gitWidthCache = null,   // v383 Git chip 工具栏四级响应：持久等级（摘除重建不丢迟滞态）/avail 几何签名缓存/候选宽缓存
      liveTextCur = "", liveStatsCur = null, liveKindCur = "fallback", liveEl = null,   // v72：合并「生成速度」用
      livePhaseCur = "", liveIconCur = "bolt",   // v77：当前 chip 阶段与图标；v713 值域=zuSpeedIconKind（think/wrench/bot/bots/layers/code/bolt）——图标或相位切换需整格重渲染
      tpsChipCache = null, lastView = null,   // v146：精简模式工具行速率 chip 与最近一次 render 会话视图（chip tooltip 摘要数据源）
      speedChartHover = -1, speedTipSess = "", speedTipRebuild = null,   // v232 速度柱状图：悬停段下标（-1=最新段）/归属会话守卫/tip 重建闭包
      speedSel = { range: "recent", period: "recent", dim: "time" },   // v254 双 Tab + 维度（实例级，会话切换重置；V4.4 §23 起 V3 筛选/月历状态随分片退役）
      speedInteractAt = 0,   // v254 最近一次 Tab/维度/柱 hover 交互时刻（updateLive 短冻结防打断）
      compactHid = false;   // v156：display:none 是否由精简模式设置（区分初载 none，避免切档前提前露条）

    /* ---------- DOM ---------- */
    /* 样式表挂在 bar 内部而非 head：React 可能清理 head 里的外来 style，
     * CSS 一旦失效条就退化成 static 占位元素（"输入框下方空白"的历史根因）。 */
    var style = document.createElement("style");
    style.textContent =
      /* 胶囊条：半透明底 + 微边框（v80 起仅 below-card 兜底形态用；in-card 形态由
       * .zusage-root.zu-in 全部抹平）。配色全量跟随客户端主题（v58）：颜色一律
       * var(--color-*, 旧值兜底) 引用客户端语义变量（<html> 的 .dark 类翻转整套值，
       * zai-light/zai-dark 特殊主题同样自动适配）；color-mix 处加同值前置声明，
       * 不支持 color-mix 的旧引擎落到实色行不至于透明。 */
      /* v315 chip 字体定稿（Windows 混排失衡的最终方案）：宿主 --font-mono 首选 ui-monospace，
       * Windows 落到 Consolas（13px 数字墨迹约 8px）而中文回退 Microsoft YaHei UI（11~12px），
       * mono 混排中文比数字显大 ~40%；原生 UI 无此问题靠的是 sans 配对（Segoe 数字 10px +
       * 雅黑 11~12px，配比 1.1）。中间迭代全部撤销：size-adjust 缩放面三轮实机回退
       * （ZuNumFit 数字面 110% 光栅化发虚→撤；CJK 面 90/82/76% 越调整条越小且 82% 实测
       * 配比仍 1.2 嫌数字小），最终定稿=借用宿主原生配对：条/chip/tooltip 字族
       * var(--font-sans,…)+tabular-nums——零缩放零模糊零调参，跨平台天然协调（mac
       * SF Pro+苹方即用户实测无失衡的组合）。tabular-nums 是宽度稳定的关键：Segoe tnum
       * 实测生效（13px 同 7 位任意数字恒 56.12px），每秒刷新的速度数字不抖宽；Linux
       * system-ui 的 tnum 未实机验收。⚙ mono 域（06 的 .zu-src-field、.zu-mp-*、.zu-notes-* 与 05 的 rotator 编辑器
       * .zu-rot-textarea/.zu-rot-cp-chip/.zu-rot-cp-phitem code）仍走 mono 令牌。 */
      ".zusage-root{position:fixed;box-sizing:border-box;" +
      "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);" +
      "font-size:var(--ui-font-size,14px);line-height:1.3;" +
      "font-variant-numeric:tabular-nums;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));" +
      "background:rgba(15,18,25,.86);background:color-mix(in srgb,var(--zu-ui-c-bg,var(--color-background,#0f1219)) 86%,transparent);" +
      "backdrop-filter:blur(14px) saturate(1.3);-webkit-backdrop-filter:blur(14px) saturate(1.3);" +
      "border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.07)));border-radius:9px;padding:2px 6px;user-select:none;" +
      "box-shadow:inset 0 1px 0 rgba(255,255,255,.05),0 4px 14px rgba(0,0,0,.38),0 1px 3px rgba(0,0,0,.28);" +
      "display:flex;align-items:center;gap:2px;white-space:nowrap;" +
      /* 条不用 overflow:hidden：超宽截断由 #zu-main 自己负责（渐隐 .zu-clip）。 */
      "z-index:50}" +
      /* in-card 形态（v80）：条挂在输入卡片内部 group/toolbar 工具行之后自占一行，
       * 与对话框融为一体——背景/边框/阴影/毛玻璃全抹掉（用户指定），宽度交由卡片
       * flex-col 的 stretch 撑满内宽（min/max-width 不再写死）。 */
      ".zusage-root.zu-in{position:static;background:none;border:0;border-radius:0;padding:1px 0 0;" +
      "box-shadow:none;backdrop-filter:none;-webkit-backdrop-filter:none;min-width:0;max-width:none;z-index:auto}" +
      ".zusage-root.zu-pill{width:max-content;min-width:0;max-width:calc(100vw - 16px);padding:2px 6px;" +
      "background:var(--zu-pill-bg,var(--zu-ui-c-input,var(--color-input,var(--color-background,#13161e))));" +
      "border-width:var(--zu-pill-border-width,1px);border-style:var(--zu-pill-border-style,solid);" +
      "border-color:var(--zu-pill-border-color,var(--zu-ui-c-input-border,var(--color-input-border,var(--color-border,transparent))));" +
      "border-radius:var(--zu-pill-radius,12px);backdrop-filter:none;-webkit-backdrop-filter:none}" +
      ".zusage-root.zu-pill .zu-main{flex:0 1 auto;justify-content:flex-start;overflow-x:auto}" +
      ".zusage-root.zu-pill .ico{color:var(--zu-ui-c-accent,var(--color-brand,#3b82f6))}" +
      /* v779（issue 903）并入 Composer 原生工具栏形态（.zu-cs）：条作为 [data-raxbox-pill-group] 的内容
       * 进入 [data-composer-trailing-actions] 的正常 flex 流——无背景/边框/阴影/毛玻璃、static 定位
       * （不用 fixed/absolute，审计 §9.1）；格面变 28px 药丸（对齐原生控件高度），条内分隔线隐藏
       * （间距由容器 gap 提供），水平对齐三态不生效（插件簇恒左紧排，压掉 zu-just-end 的 auto margin）。
       * width:max-content + max-width:100%：宽处自然宽，窄处被 cs 层 maxWidth 帽收窄后 zu-main 横滚渐隐。 */
      ".zusage-root.zu-cs{position:static;display:flex;width:max-content;max-width:100%;min-width:0;" +
      "background:none;border:0;border-radius:0;padding:0;box-shadow:none;backdrop-filter:none;-webkit-backdrop-filter:none;z-index:auto;gap:2px}" +
      ".zusage-root.zu-cs .zu-main{justify-content:flex-start;flex:1 1 auto;overflow-x:auto;gap:2px}" +
      ".zusage-root.zu-cs .zu-main>:first-child{margin-left:0}" +
      ".zusage-root.zu-cs .sep{display:none!important}" +
      ".zusage-root.zu-cs .it{display:inline-flex;align-items:center;min-width:0;max-width:160px;height:28px;padding:0 8px;border-radius:8px;background:transparent;transition:background .12s}" +
      ".zusage-root.zu-cs .it:hover,.zusage-root.zu-cs .it:focus-visible{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)))}" +
      /* Quota Monitor 1.1 R2：多来源额度格在工具行形态下不受单格 160px 帽——它的宽度由组内预算约束（上限＝csBox 宽帽，
         即 zuCsRoom 的余量，见 11 分片 quotaBarSync）；量不到余量时不带该标记，仍受 160px 帽兜底。 */
      ".zusage-root.zu-cs .it.zu-qbar[data-zusage-budget=\"1\"]{max-width:none}" +
      ".zusage-root.zu-cs .it .v{overflow:hidden;text-overflow:ellipsis}" +
      /* 显示模式=仅图标：藏值/附加说明/速度标签，格留图标（恒 28px 圆角方块） */
      ".zusage-root.zu-cs-icon .it{padding:0 7px;min-width:28px;justify-content:center}" +
      ".zusage-root.zu-cs-icon .it .v,.zusage-root.zu-cs-icon .it .dim,.zusage-root.zu-cs-icon .it .zu-secondary,.zusage-root.zu-cs-icon .zu-sp-label{display:none}" +
      ".zusage-root.zu-cs .zu-more{height:28px;min-width:26px}" +
      ".zusage-root.zu-cs .zu-gear{height:28px}" +
      /* 容器与分界线（goal 规格的 data 属性钩子）。容器 flex:0 99 auto=高收缩权重：空间不足时插件簇
       * 先让位（trailing 是 shrink-0，原生控件不动）；极窄时由 cs 层 JS 收整组 display:none。
       * 分界线弱化：1px、宿主边框色 70% 透明度，data-zu-on 由 cs 层按设置切换。 */
      "[data-raxbox-composer-status]{display:inline-flex;align-items:center;min-width:0;max-width:100%;flex:0 99 auto;gap:4px}" +
      "[data-raxbox-composer-status][data-zu-off='1']{display:none}" +
      /* Quota Monitor 1.1 R2：工具行只放得下 ··· 的极窄档——各格已折进 ···，⚙ 暂隐让出宽度（额度入口经 ··· 菜单仍可达） */
      "[data-raxbox-composer-status][data-zu-min='1'] .zu-gear{display:none}" +
      "[data-raxbox-pill-group]{display:inline-flex;align-items:center;min-width:0;max-width:100%;overflow:hidden;gap:4px}" +
      "[data-raxbox-composer-divider]{display:none;width:1px;height:16px;margin:0 2px;flex:0 0 auto;background:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));opacity:.7}" +
      "[data-raxbox-composer-divider][data-zu-on='1']{display:block}" +
      /* v805 自建同位行：宿主行缺席（干净会话/错误横幅/初始化失败）时插件自有行，插在输入 surface
       * 之前同槽位；居中＋px-3/pb-4/gap-2 对齐原生行活体基准（行高=胶囊32+留白16）。contents 化的
       * 格直接成为它的 flex 子项，与并入原生行同观感 */
      "[data-raxbox-composer-row-synth]{display:flex;align-items:center;justify-content:center;gap:8px;min-width:0;max-width:100%;width:100%;padding:0 12px 16px}" +
      /* 行并入（kind=row，2026-12-13 用户提供宿主真实 DOM 定案）：容器与组均 display:contents——
       * bar 与分界线直接成为原生胶囊行 [data-testid=composer-status-row] 的 flex 子项，与系统
       * 胶囊（todo/git 等）肩并肩、共享行 gap。源序注意：同特异性下后源的 contents（下方）
       * 会压过上方 data-zu-off 隐藏规则——极窄隐藏靠组尾的 [data-zu-off='1']{display:none!important}
       * 压回去，删 !important 会让极窄整组重新露出（勿删） */
      "[data-raxbox-composer-status][data-zu-kind='row'],[data-raxbox-composer-status][data-zu-kind='row']>[data-raxbox-pill-group]{display:contents}" +
      /* 行态胶囊分界（2026-12-13 设计图定案）：bar 与 zu-main 也 contents 化——每格成为原生行的
       * flex 子项，靠 flex order 分到系统胶囊两侧（「ZCode 原生胶囊」锚=分界，上方格 order:-1、
       * 下方格 order:1）；格免收缩（flex:0 0 auto）让「先折插件后动原生」的梯子成立；
       * ✂ 分界线（.zu-caps-div）同为行子项；旧包裹层分界线在行态由系统胶囊天然取代，隐藏 */
      "[data-raxbox-composer-status][data-zu-kind='row'] .zusage-root," +
      "[data-raxbox-composer-status][data-zu-kind='row'] .zusage-root .zu-main{display:contents}" +
      "[data-raxbox-composer-status][data-zu-kind='row'] .zu-main>.it," +
      "[data-raxbox-composer-status][data-zu-kind='row'] .zu-more," +
      "[data-raxbox-composer-status][data-zu-kind='row'] .zu-gear{flex:0 0 auto}" +
      "[data-raxbox-composer-status][data-zu-kind='row']>[data-raxbox-composer-divider]{display:none!important}" +
      ".zu-caps-div{display:none;width:1px;height:16px;margin:0 2px;flex:0 0 auto;background:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));opacity:.7}" +
      ".zu-caps-div[data-zu-on='1']{display:block}" +
      "[data-raxbox-composer-status][data-zu-off='1']{display:none!important}" +
      /* v916 ZCode 4.2.4 适配：宿主把 composer-status-row 装进了折叠容器（@container h-0 min-w-0 max-w-full overflow-y-clip px-3，
         仅 has-[[data-status-capsule]:not([inert])]:h-12 才展开到 calc(var(--spacing)*12)＝48px）。新会话没有原生胶囊＝容器高 0
         且裁切，挂进该行的插件胶囊整行被裁（元素在 DOM、getBoundingClientRect 有值、elementFromPoint 打到下方输入框）。
         宿主这条规则在 @layer utilities，本样式表未分层——未分层规则压过 h-0，不需要 !important。行的直接父层即容器：容器里
         有「可见的插件行态盒」就交还内容自然高（32px 胶囊＋pb-4 留白＝48px，与原生展开的 h-12 同高）；三种收起态随之回落
         宿主自己的 0／48px 逻辑——盒被摘（切形态／精简档）、极窄整组 data-zu-off、条被内联 display:none 收起（模态弹窗／让位／
         迟滞隐藏；行态隐藏只有这一个写点形态，[style*] 判的是 Chromium 序列化的内联串）。写 auto 而不是 h-12 的定值：4.2.3 及
         更早宿主的这个容器本就是自适应高、状态行还带「保留标签即换行」变体，定值会让换行后的第二行压到输入卡上；auto 在旧宿主
         等于没写（代价仅是「仅插件」态不触发宿主的 220ms 高度过渡）。锚在 v4-composer 根下（与 zuCsFindRowAnchor 的搜索根同款），
         不写无主语的 :has()。回归：tests/overlay-composer-row-collapse-browser */
      "[data-testid='v4-composer'] :has(> [data-testid='composer-status-row'] [data-raxbox-composer-status][data-zu-kind='row']:not([data-zu-off='1']) .zusage-root:not([style*='display: none'])){height:auto}" +
      ".zu-main{overflow-x:auto;overflow-y:hidden;scrollbar-width:none;min-width:0;flex:1 1 auto;display:flex;align-items:center;gap:1px;justify-content:space-between}" +
      ".zusage-root .zu-main::-webkit-scrollbar{display:none}" +
      ".zusage-root.zu-tight .zu-main>.it{font-size:min(var(--ui-font-size,14px),max(11px,calc(var(--ui-font-size,14px) - 2px)));padding-left:4px;padding-right:4px;gap:3px}" +
      ".zusage-root.zu-tight .zu-main>.it>.ico{width:1em;height:1em}" +
      ".zusage-root.zu-narrow .it>.zu-secondary{position:absolute;left:0;visibility:hidden;pointer-events:none}" +
      /* Issue 862：主/子归属徽标（3.2）。低强调小胶囊；incl 用归属子色，
       * partial/main 用既有警示色；窄宽由 .zu-narrow 次级槽隐藏规则整体收起 */
      ".zu-main>.it[data-zu-folded='1'],.zu-main>.sep[data-zu-folded='1']{display:none!important}" +
      ".zu-more{display:none;align-items:center;gap:3px;flex:0 0 auto;justify-content:center;height:26px;min-width:30px;padding:0 6px;border:0;border-radius:7px;background:transparent;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font:inherit;cursor:pointer}" +
      ".zu-more[data-zu-visible='1']{display:inline-flex}.zu-more:hover,.zu-more[aria-expanded='true']{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)));color:var(--zu-ui-c-text,var(--color-foreground,#fff))}" +
      ".zu-more:focus-visible,.zu-more-option:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c8ff)));outline-offset:2px}" +
      ".zu-more svg{width:15px;height:15px}.zu-more-count{font-size:calc(var(--ui-font-size,14px) - 2px);font-variant-numeric:tabular-nums}" +
      ".zu-more-panel{position:fixed;display:none;box-sizing:border-box;z-index:2147483646;width:min(300px,calc(100vw - 16px));max-height:min(60vh,380px);overflow:auto;padding:7px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:11px;background:var(--zu-ui-c-surface,var(--color-card,#1d1d1d));color:var(--zu-ui-c-text,var(--color-foreground,#fff));box-shadow:0 10px 30px rgba(0,0,0,.35);font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:var(--ui-font-size,14px);-webkit-app-region:no-drag}" +
      ".zu-more-panel.open{display:block}.zu-more-title{font-size:calc(var(--ui-font-size,14px) - 2px);padding:5px 7px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}" +
      ".zu-more-option{display:flex;align-items:center;gap:9px;width:100%;padding:8px;border:0;border-radius:7px;background:transparent;color:inherit;cursor:pointer;font:inherit;text-align:left}" +
      ".zu-more-option:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)))}.zu-more-option svg{width:16px;height:16px;flex:0 0 16px}" +
      ".zu-more-name{flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".zu-more-value{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-variant-numeric:tabular-nums}" +
      /* 设置页排序卡：单根 .zu-layout-card（独立嵌套卡），refreshLayoutEditor 整卡替换。
       * v359 布局系统重做：全部规则 .zu-settings 前缀升特异性——通用 .zu-settings label
       * (0,1,1，后置声明)/label>span(0,1,2)/.panel label 曾以同分或更高特异性把
       * .zu-layout-ico 拉成 129-167px（图标-名称大空白根因，CDP computed 实证）、把
       * prio label 撑成 padding:12px 14px 的 48px 高大格。行布局改 Grid 五列
       * （手柄|信息|显示|优先级|排序），全部子项显式坐标，免疫通用 order:2 重排；
       * 卡片为容器查询锚点（container-name:zu-layout），≤440px 切两行降级。 */
      ".zu-settings .zu-layout-card{margin:10px 12px;border:1px solid var(--color-card-border,var(--color-border,rgba(255,255,255,.1)));border-radius:10px;container-type:inline-size;container-name:zu-layout}" +
      ".zu-settings .zu-layout-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 12px 4px}.zu-settings .zu-layout-head strong{font-size:var(--ui-font-size,14px)}" +
      ".zu-settings .zu-layout-note{padding:0 12px 10px;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}" +
      ".zu-settings .zu-layout-list{padding:0 10px 10px;display:flex;flex-direction:column;gap:5px}" +
      ".zu-settings .zu-layout-row{display:grid;grid-template-columns:10px minmax(0,1fr) auto auto auto;column-gap:10px;align-items:center;min-height:52px;padding:7px 8px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:8px;min-width:0}" +
      ".zu-settings .zu-layout-row[draggable='true']{cursor:grab}.zu-settings .zu-layout-row[draggable='true']:active{cursor:grabbing}" +
      /* v779 胶囊分界伪行（原生胶囊锚 / ✂ 分界）：虚线框、三列（手柄|信息|动作），不可拖拽 */
      ".zu-settings .zu-layout-head-actions{display:inline-flex;align-items:center;gap:6px}" +
      ".zu-settings .zu-layout-row.zu-layout-mark{border-style:dashed;min-height:44px;padding:5px 8px;grid-template-columns:10px minmax(0,1fr) auto}" +
      ".zu-settings .zu-layout-mark .zu-layout-info{grid-column:2;cursor:default}" +
      ".zu-settings .zu-layout-mark .zu-layout-name b{font-size:calc(var(--ui-font-size,14px) - 1px)}" +
      /* v779 原生胶囊显隐 chips：on=正常描边、off=半透明删除线 */
      ".zu-settings .zu-caps-vis-row{display:flex;gap:4px;flex-wrap:wrap;margin-top:4px}" +
      ".zu-settings .zu-caps-vis{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));background:transparent;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font:inherit;font-size:calc(var(--ui-font-size,14px) - 3px);cursor:pointer}" +
      ".zu-settings .zu-caps-vis:hover{border-color:var(--zu-ui-c-border-hover,var(--color-border-hover,#ffffff26));color:var(--zu-ui-c-text,var(--color-foreground,#fff))}" +
      ".zu-settings .zu-caps-vis-off{opacity:.45;text-decoration:line-through}" +
      /* v779 输入框药丸布局块门控：仅药丸样式可选 */
      ".zu-settings .zu-cs-block[data-off='1']{opacity:.45;pointer-events:none}" +
      ".zu-settings .zu-layout-row:hover .zu-layout-grip{color:var(--zu-ui-c-text,var(--color-foreground,#ccc))}" +
      ".zu-settings .zu-layout-row.zu-drag-over{border-color:var(--zu-ui-c-accent,var(--color-brand,#57c8ff));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)))}" +
      ".zu-settings .zu-layout-grip{grid-column:1;grid-row:1;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#888));flex:0 0 10px;user-select:none}.zu-settings .zu-layout-grip svg{display:block;width:10px;height:16px}" +
      /* 信息组（ico+名称+说明一个整体）：显式逐属性压制通用 label/label>span 规则 */
      ".zu-settings .zu-layout-info{grid-column:2;grid-row:1;display:flex;align-items:center;gap:8px;min-width:0;min-height:0;padding:0;margin:0;border-radius:0;cursor:pointer}" +
      ".zu-settings .zu-layout-info:hover{background:transparent}" +
      ".zu-settings .zu-layout-info .zu-layout-ico{flex:0 0 16px;min-width:16px;padding:0;font-weight:400;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}" +
      ".zu-settings .zu-layout-ico svg{display:block;width:16px;height:16px}" +
      ".zu-settings .zu-layout-info .zu-layout-name{flex:1 1 auto;min-width:0;padding:0;display:flex;flex-direction:column;gap:2px}" +
      ".zu-settings .zu-layout-name b{font-weight:500;font-size:calc(var(--ui-font-size,14px) - 1px);line-height:1.3;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-settings .zu-layout-name small{font-weight:400;font-size:calc(var(--ui-font-size,14px) - 3px);line-height:1.35;margin-top:0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}" +
      /* 显示开关列（speed 行由固定徽标同占此列）；order 对 grid 无效（免疫靠显式坐标），
       * 选择器 (0,2,2) 压通用开关 order:2 使未来覆写尺寸/外观不静默失效 */
      ".zu-settings .zu-layout-row input.zu-layout-vis{grid-column:3;grid-row:1;order:0;margin:0;justify-self:center;cursor:pointer}" +
      ".zu-settings .zu-layout-fixed{grid-column:3;grid-row:1;justify-self:end;flex:0 0 auto;display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border:1px solid color-mix(in srgb,var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12))) 70%,transparent);border-radius:999px;background:color-mix(in srgb,var(--zu-ui-c-text,var(--color-foreground,#fff)) 3%,transparent);font-size:calc(var(--ui-font-size,14px) - 3px);line-height:1.4;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));white-space:nowrap}" +
      ".zu-settings .zu-layout-fixed svg{display:block;width:11px;height:11px;flex:0 0 auto}" +
      /* 三段优先级：native radio 保方向键导航；分段等宽等高（min-height 防大字号裁切），
       * 选中=10% 主题 tint 无描边、hover 轻提亮、选中交界隐分隔线 */
      ".zu-settings .zu-layout-prio{grid-column:4;grid-row:1;flex:0 0 auto;display:inline-flex;border:1px solid color-mix(in srgb,var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14))) 75%,transparent);border-radius:7px;overflow:hidden;background:color-mix(in srgb,var(--zu-ui-c-text,var(--color-foreground,#fff)) 4%,transparent)}" +
      ".zu-settings .zu-layout-prio label{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:1 1 0;min-width:36px;min-height:24px;height:auto;box-sizing:border-box;padding:3px 6px;gap:0;margin:0;border-radius:0;font-size:calc(var(--ui-font-size,14px) - 3px);font-weight:400;cursor:pointer;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));border-left:1px solid color-mix(in srgb,var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14))) 60%,transparent)}" +
      ".zu-settings .zu-layout-prio label:first-child{border-left:0}.zu-settings .zu-layout-prio label:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)))}" +
      ".zu-settings .zu-layout-prio label>span{flex:0 0 auto;padding:0;font-weight:400}" +
      ".zu-settings .zu-layout-prio input{position:absolute;opacity:0;width:1px;height:1px;margin:0;pointer-events:none}" +
      ".zu-settings .zu-layout-prio label:has(input:checked){background:color-mix(in srgb,var(--zu-ui-c-accent,var(--color-brand,#57c8ff)) 10%,transparent);color:var(--zu-ui-c-text,var(--color-foreground,#fff));border-left-color:transparent}" +
      ".zu-settings .zu-layout-prio label:has(input:checked)+label{border-left-color:transparent}" +
      ".zu-settings .zu-layout-prio label:has(input:checked):hover{background:color-mix(in srgb,var(--zu-ui-c-accent,var(--color-brand,#57c8ff)) 14%,transparent)}" +
      ".zu-settings .zu-layout-prio input:focus-visible+span{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c8ff)));outline-offset:-2px;border-radius:4px}" +
      ".zu-settings .zu-layout-prio label:has(input:disabled){cursor:default;opacity:.7}.zu-settings .zu-layout-prio label:has(input:disabled):hover{background:transparent}" +
      /* 排序按钮列与重置：SVG 箭头（规避 ↑↓ 字符 Windows 字形偏差）、26px、低对比边框 */
      ".zu-settings .zu-layout-actions{grid-column:5;grid-row:1;display:inline-flex;align-items:center;gap:4px}" +
      ".zu-settings .zu-layout-action{display:inline-flex;align-items:center;justify-content:center;border:1px solid color-mix(in srgb,var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12))) 80%,transparent);background:transparent;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#aaa));width:26px;height:26px;flex:0 0 26px;border-radius:6px;cursor:pointer;padding:0;line-height:1}" +
      ".zu-settings .zu-layout-action svg{display:block;width:12px;height:12px;flex:0 0 auto}" +
      ".zu-settings .zu-layout-action:hover:not(:disabled){background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)));color:var(--zu-ui-c-text,var(--color-foreground,#fff))}" +
      ".zu-settings .zu-layout-action:disabled{opacity:.35;cursor:default}" +
      ".zu-settings .zu-layout-action:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c8ff)));outline-offset:2px}" +
      ".zu-settings .zu-layout-reset,.zu-settings .zu-csdiv-add{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 10px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:7px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.05)));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);cursor:pointer}" +
      ".zu-settings .zu-layout-reset:hover,.zu-settings .zu-csdiv-add:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.09)));color:var(--zu-ui-c-text,var(--color-foreground,#fff))}.zu-settings .zu-layout-reset svg,.zu-settings .zu-csdiv-add svg{display:block;width:14px;height:14px}" +
      /* 窄卡降级（容器查询，非窗口宽度）：≤440px 时 prio 左下、↑↓ 右下两行排布 */
      "@container zu-layout (max-width:440px){" +
      ".zu-settings .zu-layout-row{grid-template-rows:auto auto;row-gap:6px;min-height:0;padding:8px}" +
      ".zu-settings .zu-layout-grip{grid-row:1/3}" +
      ".zu-settings .zu-layout-info{grid-row:1}" +
      ".zu-settings .zu-layout-vis,.zu-settings .zu-layout-fixed{grid-row:1}" +
      ".zu-settings .zu-layout-prio{grid-column:2;grid-row:2;justify-self:start}" +
      ".zu-settings .zu-layout-actions{grid-column:3/6;grid-row:2;justify-self:end}" +
      "}" +
      /* v226 水平对齐（仅默认档挂类）：居左直接改 justify；居右不用字面 flex-end——LTR 下 start 侧
       * 溢出不可滚动也不计入 scrollWidth，收缩检测会失效、左格无声硬裁、.zu-clip 渐隐错边；改用首格
       * margin-left:auto 吸收自由空间等效右聚拢，溢出时 auto 归零、内容右向溢出，收缩/渐隐兜底不变 */
      ".zusage-root.zu-just-start .zu-main{justify-content:flex-start}" +
      ".zusage-root.zu-just-end .zu-main > :first-child{margin-left:auto}" +
      /* 居右 + 折叠：首格被折叠后上面的 ：first-child auto margin 落在隐藏格上失效，
       * 剩余格会被 space-between 摊满整条——折叠重算把 data-zu-endlead 挪到第一个可见格接管 */
      ".zusage-root.zu-just-end .zu-main > .it[data-zu-endlead='1']{margin-left:auto}" +
      /* 收缩兜底（v66）：分级收缩后仍装不下时右缘 26px 渐隐，替代生硬的截断 */
      ".zu-main.zu-clip{-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 26px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 26px),transparent)}" +
      ".zu-main.zu-clip-left{-webkit-mask-image:linear-gradient(90deg,transparent,#000 26px);mask-image:linear-gradient(90deg,transparent,#000 26px)}" +
      ".zu-main.zu-clip-left.zu-clip{-webkit-mask-image:linear-gradient(90deg,transparent,#000 26px,#000 calc(100% - 26px),transparent);mask-image:linear-gradient(90deg,transparent,#000 26px,#000 calc(100% - 26px),transparent)}" +
      /* zu-main 不得带 .it class：querySelectorAll('.it') 收集 tooltip 时会把它算进第 0 位，
       * tips 全部错位一位且末项为 null —— v31"悬停只有空胶囊/内容错位"的根因 */
      ".it{display:flex;align-items:center;gap:5px;padding:2px 7px;border:0;border-radius:7px;" +
      "background:transparent;color:inherit;font:inherit;line-height:inherit;text-align:left;white-space:nowrap;" +
      "transition:background-color .12s ease-out,color .12s ease-out}" +
      ".zusage-root .zu-main>.it{flex:0 0 auto}" +
      ".it:hover,.it:focus-visible{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)))}" +
      ".it:focus-visible,.zu-gear:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c8ff)))!important;outline-offset:2px}" +
      ".zu-gear{flex:0 0 auto;position:relative;display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;" +
      "border:0;background:transparent;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font:inherit;line-height:1;cursor:pointer}" +
      ".zu-gear>svg{width:var(--ui-font-size,14px);height:var(--ui-font-size,14px);display:block;transform:translateY(-.5px)}" +
      /* v172 待办红点：待重启/有新版时亮（syncUpdate 按 restartRequired/phase 控制），crit 色呼吸 */
      ".zu-gear-dot{position:absolute;top:1px;right:1px;width:7px;height:7px;border-radius:50%;background:#ff6b57;display:none;animation:zupulse 1.6s ease-in-out infinite}" +
      ".zu-gear:hover{color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)))}" +
      ".it.zu-sub{appearance:none;-webkit-appearance:none;cursor:pointer}" +
      ".it.zu-sub:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c8ff)))!important;outline-offset:2px}" +
      ".sep{width:1px;height:15px;background:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)));flex:0 0 auto;margin:0 3px}" +
      ".k{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}.v{color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font-weight:600}" +
      /* v319：数字与 t/s 同文本节点（"158.9 t/s"），切 sans 后 Segoe 空格（~3.7px）比
       * Consolas（7.15px）窄一半，视觉贴字——word-spacing 加距（用户实机逐档对比后定稿 4px），不改字符串
       * （text 经 ttEsc 转义、aria/tooltip 同串不受 DOM 改动影响） */
      /* v326：数字与 t/s 间距唯一机制=inline-flex+gap（word-spacing 已除——完成态无空格字符、动态态单文本调值无视觉效果，用户实测）；baseline 对齐防 flex 拉伸错位 */
      ".zu-live{color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font-weight:600;display:inline-flex;gap:5px;align-items:baseline}" +
      /* v176 子代理行内速率 chip：挂宿主 v4 Agent 行 .tool-summary-content 之后，颜色走
       * TPS 十档类（与条面同源），数字 tabular 不抖宽；cursor:help 提示可悬停看口径。 */
      ".zu-subrate{flex:0 0 auto;white-space:nowrap;cursor:help;font-size:12px;line-height:1.4;font-weight:600;font-variant-numeric:tabular-nums}" +
      /* v332 工作流 run 卡 chip：挂宿主动态工作流卡 workflow-card-status 之后，
       * 外观同 subrate 一族（tabular 不抖宽、cursor:help）；颜色走 TPS 十档类与条面同源。 */
      ".zu-wfrun{flex:0 0 auto;white-space:nowrap;cursor:help;font-size:12px;line-height:1.4;font-weight:600;font-variant-numeric:tabular-nums;margin-left:8px}" +
      /* v333 状态面板 Agents 行速率 chip：append 到宿主行末，
       * margin-left:auto 靠右不挤宿主 elapsed 计时；其余同 subrate 一族。 */
      ".zu-substat{flex:0 0 auto;white-space:nowrap;cursor:help;font-size:12px;line-height:1.4;font-weight:600;font-variant-numeric:tabular-nums;margin-left:auto;padding-left:10px}" +
      /* v159 状态词流光（用户规格）：复刻宿主 .zcode-loading-label 同款参数——subtle→foreground→subtle
       * 横向渐变 background-clip:text 扫光 1.4s；类名/关键帧自有命名，不依赖宿主全局类防其改版。 */
      "@keyframes zu-loading-shimmer{0%{background-position:200% 0}to{background-position:-200% 0}}" +
      ".zu-live.zu-shimmer{background-image:linear-gradient(90deg,var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3)) 35%,var(--zu-ui-c-text,var(--color-foreground,#e9edf4)) 50%,var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3)) 65%);color:#0000;-webkit-text-fill-color:transparent;background-position:200% 0;background-size:200% 100%;-webkit-background-clip:text;background-clip:text;font-weight:500;animation:1.4s linear infinite zu-loading-shimmer;display:inline-block}" +
      /* v540 估算态零占宽视觉信号：不复用 .zu-shimmer（会抹掉十档色阶与 .zu-ultra 渐变），
       * 改用轻微透明度呼吸区分生成中字符估算（用户实报去掉下划线）。 */
      "@keyframes zu-est-pulse{0%,100%{opacity:1}50%{opacity:.72}}" +
      ".zu-live.zu-est{animation:1.8s ease-in-out infinite zu-est-pulse}" +
      ".dim{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-weight:400}" +
      /* 三档状态色刻意不走客户端变量（v58.1）：terminal-bright-* 是语法高亮色板，
       * 绿档在条面小字号/细进度条上发白（用户实测）；改用高对比自调档，
       * 浅色加深版在 .zu-light 组。 */
      ".ok{color:#3ecf8e}.warm{color:#f5b944}.hot{color:#ff6b57}" +
      /* v919 速度格等待/出错态着色：等待（待批/提问）走 warning、出错走 danger 语义 Token（与 .warm/.hot 同值的回退只兜宿主变量缺席） */
      ".zu-live.zu-wait{color:var(--zu-ui-c-warning,var(--color-warning,#f5b944))}.zu-live.zu-err{color:var(--zu-ui-c-danger,var(--color-destructive,#ff6b57))}" +
      /* v127 速度十档新增蓝紫系（阈值唯一事实源 = JS TPS_BANDS，CSS 只按类给色）。
       * ≥2000 Ultra：静态蓝紫渐变（background-clip:text 染字），@supports 外回退
       * 中间站纯紫；✦ 星点用 content:"✦"/"" 生成——替代文本为空，屏幕阅读器读不到、
       * 不占 textContent（原地改字路径零改动），静态无动画不发光。 */
      ".zu-teal{color:#2dd4bf}.zu-sky{color:#38bdf8}.zu-azure{color:#6d9fff}" +
      ".zu-violet{color:#9b8cff}.zu-purple{color:#bb86fc}.zu-magenta{color:#d88cff}" +
      ".zu-ultra{color:#a78bfa}.zu-ultra::before{content:\"✦\"/\"\";margin-right:2px}" +
      "@supports(-webkit-background-clip:text){" +
      ".zu-ultra{background:linear-gradient(100deg,#60a5fa 0%,#a78bfa 50%,#c084fc 100%);" +
      "-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent}" +
      ".zu-ultra::before{background:linear-gradient(100deg,#60a5fa 0%,#a78bfa 50%,#c084fc 100%);" +
      "-webkit-background-clip:text;background-clip:text}}" +
      /* 超限=亮红呼吸闪烁（v38 定性"亮红闪烁优先于一切档位"，v54 落成动画） */
      "@keyframes zuexc{0%,100%{opacity:1}50%{opacity:.4}}" +
      ".exc{color:var(--zu-ui-c-danger,var(--color-destructive,#ff2d55));text-shadow:0 0 8px rgba(255,45,85,.5);animation:zuexc 1.1s ease-in-out infinite}" +
      ".btn{cursor:pointer;padding:2px 6px;border-radius:6px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#7e8899));" +
      "transition:background-color .12s ease-out,color .12s ease-out}" +
      ".btn:hover{color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)))}" +
      ".btn:active{transform:scale(.96)}" +
      /* 图标盒 = 宿主字号（.zu-gear>svg 同值）：24 格线性图标墨迹只占盒的 75%–83%，等字号盒下墨迹介于数字字高与中文字面之间；
       * 不加 +Npx 常量——加法会让比例随字号漂移（14px 时 1.29×、20px 时 1.2×）。数字字面略高于行盒中心，轮廓上移半像素作光学校正。 */
      ".zusage-root .ico{display:block;width:var(--ui-font-size,14px);height:var(--ui-font-size,14px);" +
      "flex:0 0 auto;align-self:center;overflow:visible;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));opacity:1;transform:translateY(-.5px)}" +
      /* v321：速度格 .zu-live 豁免 flex——inline-flex 容器会把文本 item 的尾随空格剥离，
       * 数字态（"128.6 "+<span.dim>t/s）两 item 结构下空格根本不渲染、word-spacing 完全无效
       *（CDP 实测 spaceW=0、墨迹间隙 0，即用户「动态对、停止贴」的真根因；状态词态是单文本
       * item 不受影响）。豁免后内部回块级流，空格恢复渲染，v319 的 word-spacing:4px 真正生效，
       * 间隔=动态态的 ~7.7px。.zu-live 作为 .it 的 flex item 会被块化，外部布局零变化。 */
      ".zusage-root .it{line-height:1.3}.zusage-root .it>span:not(.eb):not(.zu-live){display:inline-flex;align-items:center;min-height:1.3em}" +
      /* 速度格稳定占位：外宽只随布局档位变、不随状态文字变。
       * 档位=既有窄宽类与折叠段属性（零新增测量）。【以下档位宽是 v446 的原始值，v455 起已废，现行宽度见本段末「占位=全部格面固定宽」】
       * 宽裕 12.6em（14px 基准 176px）；zu-tight 10.9em（12px
       * 基准 131px）；zu-narrow 7.2em
       *（图标+数值：带状态词的面去标签与单位——按最长无标签面「图标+23:59:59」标定：格字号 12px 时速度格 86.4px、
       * 内容自然宽 78.3px；旧值 6.4em 对该面越界 1.5px，被 scrollWidth 取整掩盖）；data-zu-speed-min
       * （折叠段内轮到速度格）仅图标。em 随格字号缩放，界面字号 11/14/20px 宿主实测余量 6~21px（2026-11-23）。
       * 面结构=标签（只在装不下时收缩、省略；空标签不占位）+数值（不收缩）+单位；数字与单位仍是零空格两 item、
       * 间距由 gap 提供（v326 机制）。v449：图标与文字紧凑成组、从格左缘起排，剩余空间留在格尾——格没有底色与
       * 边框，留白不可见；v446 的「标签吃剩余空间、数值靠右」让图标贴最左、数字贴最右（宿主实测宽裕档图标到数字
       * 空 56~124px），用户实报「图标和文字分开了」。overflow:hidden 兜底裁切，任何情况下不推邻格。流光沿用包装层
       * .zu-live.zu-shimmer 既有规则（flex 子项与标签 overflow 下宿主实测可正常渲染）。精简 chip
       * .zu-tsb 按内容定宽、不超过档位上限（v469）：它挂在宿主工具行、没有窄宽状态机，三档由 11 分片 zuTsbTierSync
       * 按宿主工具行的真实空位选（规则与标定见 .zu-tsb 规则处的注释）。
       * 占位=全部格面固定宽（v459，用户第六轮实报四张截图「上述状态变化时，宽度不一致，还是有抖动」，并指示
       * 「去除右侧的 padding」「右侧空隙再增加 10px」）：v455/v456 让宽度随内容在 [6.6em, calc(38px + 4.8em)] 里
       * 伸缩，宿主实测（14px 格字号）60.5 t/s=92.4、101.4 t/s=94.95、执行 0.0s=105.2——思考/工具面钉在上限、
       * 速度面落在下限附近，状态每切一次其余格跳约 13px。改为 width:6.6em（即速度态宽：14px 格字号 92.4px、
       * 12px 79.2px），任何格面同宽。右内边距 0（v459）：腾出的 7px 给内容，带状态词的面放不下时标签照样收缩省略
       * （思…/执…），不必靠变宽容纳。左内边距 0（v462，用户指示「左侧的 padding 也去掉」）：图标贴格左缘（即状态条
       * 左缘），.zu-live 可用宽 66.4px 变 73.4px（14px 格字号）；只作用于默认条，药丸保留原左内边距；极窄档（仅图标）
       * 不在选择器内，两侧内边距与宽度都不变（图标从左内边距之后起排，不居中——实机克隆条实测右留白 17px）。
       * 格与右侧分隔线的间隙 +10px：写在分隔线的盒宽里（10px 透明左内边距 + background-clip:content-box，
       * 线仍是 1px）而不用 margin——折叠判据 zuBarContentWidth() 按可见子项盒子宽求和、不计外边距。
       * 必须同时写 box-sizing:content-box：.sep 是 border-box，只加内边距会把 1px 的线压成 0 宽（实机实验抓到）。
       * 数值本体（.zu-sp-val，flex:0 0 auto）常规面完整；>1h 长计时（1:05:00/23:59:59）在固定宽里放不下时数值尾
       * 被裁（14px 系统字体 ≤2px，11px 界面字号 + 宽字体最多约 11px，已知名单），9999.9/子代理长数值的 unit「t/s」
       * 尾部允许裁几像素（dim 辅助色），overflow:hidden 兜底不推邻格。roomy 只管窄档下带状态词面的显示/隐藏，不改宽度。
       * 状态词与数值之间不画间隔点（v460，用户三选一裁定「宽度不变，去掉间隔点」）：v446 起宽裕档用「 · 」隔开状态词
       * 与数值（连内边距占 16px，标签自然宽 44px），固定宽里带数值的两字状态词一律被省略成「思…」「执…」；实测要让
       * 「思考 · 4:28」完整得放宽到约 107px（速度态右空白 +15px）。去掉后两字状态词加不超过 4 字符的计时都完整
       * （执行 0.0s 余 3.2px、思考 4:28 余 1.7px、执行 59s 余 7.7px，14px 格字号），更长的才省略（12:34、1:05:00、
       * 代理 28.8 t/s、英文 Think）；无计时（宿主未写 startedAt）时只剩状态词，不再有悬空的间隔点。中等/紧张档与
       * 精简 chip 本来就不画，现在全部档位一致。 */
      /* v746（用户实报「数值后面还有空间，为什么 t/s 隐藏了」）：格内只有标签槽可收缩（.zu-sp-label），数值与单位
       * 不收缩——放不下时先被省略的是 xN 计数。真机实测（默认条 zu-tight 档、12px、页面真实字体）：格宽 79.2px，
       * 图标 12px + 间距 3px，.zu-live 可用 64.2px；「x2(13.85)+间距 5+五字符数值(35.54)+间距 5+t/s(14.3)−贴紧 2」
       * =71.7px，11px 格字号下同一面 67.0px。默认条非窄档（宽裕与 zu-tight）固定宽 6.6em→7.6em（14px 106.4px、
       * 12px 91.2px；7.4em 在 11px 下只有 66.4px 可用，差 0.6px 又会挤掉计数），配合 07 分片
       * 「计数标签+数值 ≤7 字符才出单位」的预算。窄档（zu-narrow）与药丸（zu-pill）维持 6.6em：放宽只会多折邻格
       * （窄档 420px 实测折叠数随格面变，破「邻格不随格面动」合同）/撑宽药丸，数量面的单位在这两档由下方规则隐藏。
       * 极窄档（仅图标）不变。 */
      ".zusage-root .zu-main>.it.zu-speed{box-sizing:border-box;width:7.6em;overflow:hidden}" +
      ".zusage-root.zu-narrow .zu-main>.it.zu-speed{width:6.6em}" +
      ".zusage-root .zu-main>.it.zu-speed:not([data-zu-speed-min='1']){padding-right:0}" +
      /* v462 左内边距 0：选择器排除药丸（:not(.zu-pill)，与下方分隔线规则同构）——药丸有底色与 12px 圆角，图标靠这
       * 7px/4px 左内边距离边缘；也不能改成「左外边距」：药丸中等/紧张档自带 4px 左内边距，外边距抵消不了。 */
      ".zusage-root:not(.zu-pill) .zu-main>.it.zu-speed:not([data-zu-speed-min='1']){padding-left:0}" +
      ".zusage-root:not(.zu-pill) .zu-main>.it.zu-speed:not([data-zu-speed-min='1'])+.sep{box-sizing:content-box;padding-left:10px;background-clip:content-box}" +
      /* 药丸无窄宽状态机：速度格档位类由 track 按卡片可用宽度升降（zuPillSpeedTierSync）；
       * 中等/紧张档自带缩字号公式与内边距（药丸条上没有 zu-tight 类）。药丸里速度格后面没有分隔线语义：
       * v459 去掉的右内边距改成右外边距（宽裕 7px、中等/紧张 4px），条内格间距不变。 */
      ".zusage-root.zu-pill .zu-main>.it.zu-speed{width:6.6em;margin-right:7px}" +
      ".zusage-root.zu-pill.zu-speed-mid .zu-main>.it.zu-speed{padding-left:4px;padding-right:0;margin-right:4px;gap:3px;font-size:min(var(--ui-font-size,14px),max(11px,calc(var(--ui-font-size,14px) - 2px)))}" +
      ".zusage-root.zu-pill.zu-speed-tight .zu-main>.it.zu-speed{padding-left:4px;padding-right:0;margin-right:4px;gap:3px;font-size:min(var(--ui-font-size,14px),max(11px,calc(var(--ui-font-size,14px) - 2px)))}" +
      ".zusage-root.zu-pill.zu-speed-tight .it.zu-speed>.zu-live:has(>.zu-sp-val:not(:empty))>.zu-sp-label,.zusage-root.zu-pill.zu-speed-tight .it.zu-speed>.zu-live>.zu-sp-unit{display:none}" +
      ".zusage-root .zu-main>.it.zu-speed[data-zu-speed-min='1']{width:2.75em}" +
      /* 完成态（面没有状态词）：任何档位都保留单位 */
      ":is(.zusage-root .it.zu-speed,.zu-tsb)>.zu-live{display:flex;flex:1 1 auto;min-width:0;align-items:baseline}" +
      ":is(.zusage-root .it.zu-speed,.zu-tsb)>.zu-live>.zu-sp-label{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left}" +
      ":is(.zusage-root .it.zu-speed,.zu-tsb)>.zu-live>.zu-sp-label:empty{display:none}" +
      /* v477 固定宽速度格的空数值位不再占位（.zu-live 的 gap 按子项计，空 span 也吃一个 5px）。无计时面
       * （v463 四字说法、后台子代理合成的「正在派发」）只有标签，标签右侧却悬着 5px 空白。zh-CN Windows 上
       * system-ui 解析为微软雅黑 UI（拉丁字母与数字也走雅黑，不是 Segoe），英文动名词自然宽超过 v463 标定的
       * ≤ 约 55px@14px（Running 59.5px、Reading/Sending 57.5px、Loading/Starting 56.6px）：11px 界面字号 +
       * 药丸宽裕档标签可用 44.59px，「Running」「Sending」「Reading」被省略成「Runni…」「Sendi…」，真实浏览器
       * 契约「untimed four-character labels are never clipped」在 Windows 上恒红。去掉悬空间隔后可用 49.59px。
       * 只动固定宽速度格：精简 chip（.zu-tsb）按内容定宽，空位不挤标签；带数值的面没有空数值位，间距、格宽、
       * 字体与档位判定都不变。带数值面的标签在雅黑下仍按 v459「放不下时收缩省略」（11px 界面字号下
       * 「思考 4:28」差约 0.9px），见规格 Windows 标定。 */
      ".zusage-root .it.zu-speed>.zu-live>.zu-sp-val:empty{display:none}" +
      ":is(.zusage-root .it.zu-speed,.zu-tsb)>.zu-live>.zu-sp-val{flex:0 0 auto;white-space:nowrap;text-align:left}" +
      ":is(.zusage-root .it.zu-speed,.zu-tsb)>.zu-live>.zu-sp-unit{flex:0 0 auto}" +
      /* v713 运行状态语义化图标与数量基线排列（用户规格「图标语义准确、数量与速度分离」）：
       * 图标由 07 zuSpeedIconKind 从结构化字段派生（单/叠层机器人、扳手、层叠、代码、脑、闪电），
       * 并行数量不再是图标角标（v683 的 .zu-siw/.zu-si-cnt 绝对定位拆除）也不做上标（v683 的
       * .zu-sp-sup 拆除），改走标签槽 .zu-sp-cnt——正常基线、等宽数字、低强调（dim 由 07 分片
       * 挂类），与速度不粘连；图标↔数量 3px（-2px 抵 5px gap；药丸中等/紧张档与默认条紧张档
       * gap 本就 3px，归零外边距）、数量↔速度 5px（gap）。数量进标签槽后自然继承既有响应式合同：窄档/药丸紧张档「有数值去
       * 标签」=先去单位再去数量（§5 空间顺序），极窄档仅剩数值；全称 ×N 仍在 aria/data-zu-full。
       * v696 的角标削顶随出盒定位拆除一并消失。 */
      ".zusage-root .it.zu-speed>.zu-live>.zu-sp-cnt{font-variant-numeric:tabular-nums;margin-left:-2px}" +
      ".zusage-root.zu-pill.zu-speed-mid .it.zu-speed>.zu-live>.zu-sp-cnt,.zusage-root.zu-pill.zu-speed-tight .it.zu-speed>.zu-live>.zu-sp-cnt,.zusage-root.zu-tight .it.zu-speed>.zu-live>.zu-sp-cnt{margin-left:0}" +
      /* v461 子代理面「子·X」标签与数值贴紧——v713 起仅精简 chip 的单子代理面使用（条面已去标签）；
       * 负外边距抵消 .zu-live 的 gap:5px（.zu-live 的 gap 只此一处定义、各档位都是 5px；改 gap 时这里一起动） */
      ".zusage-root .it.zu-speed>.zu-live>.zu-sp-label.zu-sp-glue,.zu-tsb>.zu-live>.zu-sp-label.zu-sp-glue{margin-right:-5px}" +
      /* v485 子代理面单位贴紧（用户规格「展示得下的时候不要隐藏 t/s」）；v713（用户规格「数值与单位留
       * 3px 间距」）：抵消量 5px→2px、留 3px 间距——条面无数量面腾出旧标签位
       * （≤6 字符带单位）、带数量面按「计数标签+数值 ≤7 字符」预算带单位（v746，仅格宽 7.6em 的默认条非窄档
       * 显示，窄档有余量另有规则隐藏）；药丸左内边距（宽裕 7px、中等/紧张 4px）吃掉余量——药丸上仍隐藏单位。 */
      ".zusage-root .it.zu-speed>.zu-live>.zu-sp-unit.zu-sp-unit-glue,.zu-tsb>.zu-live>.zu-sp-unit.zu-sp-unit-glue{margin-left:-2px}" +
      ".zusage-root.zu-pill .it.zu-speed>.zu-live>.zu-sp-unit.zu-sp-unit-glue{display:none}" +
      /* v478：窄档只在数值非空时去标签（v475 精简 chip 同款语义搬到条面）——只有状态词、没有数值的面
       * （后台智能体合成的「正在派发」、工具未开跑的「正在执行」等）无条件去标签会剩图标+全空
       * （格面没有任何承载状态的内容），用户实报截图；数值在时仍去标签留数值（原窄档语义不变）。 */
      ".zusage-root.zu-narrow .it.zu-speed>.zu-live:has(>.zu-sp-val:not(:empty))>.zu-sp-label,.zusage-root.zu-narrow .it.zu-speed>.zu-live>.zu-sp-unit{display:none}" +
      /* 完成态在窄档、药丸紧张档也保留单位（空标签本就不占位） */
      ".zusage-root.zu-narrow .it.zu-speed:has(>.zu-live>.zu-sp-label:empty)>.zu-live>.zu-sp-unit{display:block}" +
      ".zusage-root.zu-pill.zu-speed-tight .it.zu-speed:has(>.zu-live>.zu-sp-label:empty)>.zu-live>.zu-sp-unit{display:block}" +
      /* 窄档真实空位：整条因别的格放不下才进窄档，压缩后常余大量空间——空位装得下中等占位时（12 分片按「容器宽 − 其它格
       * 未折叠时的窄面宽」判定，带 FOLD_HYS 迟滞），带状态词的面按中等占位显示状态词与单位；完成态不受影响 */
      ".zusage-root.zu-narrow.zu-sp-roomy .it.zu-speed>.zu-live>.zu-sp-label:not(:empty),.zusage-root.zu-narrow.zu-sp-roomy .it.zu-speed>.zu-live>.zu-sp-unit{display:block}" +
      /* v746：窄档有余量（zu-sp-roomy）把标签与单位放回来显示，但窄档格宽仍是 6.6em——数量面按 07 分片预算生成的单位
       * 在这里放不下时，可收缩的标签槽会把 xN 计数省略掉。数量面在窄档有余量时不出单位：计数与数值完整，
       * 单位只在格宽 7.6em 的默认条非窄档显示。 */
      ".zusage-root.zu-narrow.zu-sp-roomy .it.zu-speed>.zu-live:has(>.zu-sp-cnt)>.zu-sp-unit{display:none}" +
      ".zusage-root .zu-main>.it.zu-speed[data-zu-speed-min='1']>.zu-live{display:none}" +
      ".zusage-root .eb .ico{width:12px;height:12px;transform:none}" +
      ".zusage-root .zu-think{color:var(--zu-ui-c-accent,var(--color-brand,#8171e8));opacity:1}" +
      /* 工具错误数徽标 */
      ".eb{background:rgba(255,107,87,.14);background:color-mix(in srgb,var(--zu-ui-c-danger,var(--color-destructive,#ff6b57)) 14%,transparent);" +
      "color:var(--zu-ui-c-danger,var(--color-destructive,#ff8a73));border-radius:999px;padding:0 6px;line-height:16px;font-weight:600;display:inline-flex;align-items:center;gap:2px}" +
      ".eb .ico{color:inherit}" +
      /* v92 原生上下文按钮增强（原状态条「上下文容量」格 v93 删除，档位口径由本处承载）：四档色由 data-zusage-band 驱动 —— React
       * 不清理非 props 的手动属性；!important 压原生 text-success/text-warning/
       * text-foreground-subtle 变调；静态几何（r/描边/圆帽/透明度）用 CSS 覆盖
       * presentation attribute（永远生效），动态 pathLength/dasharray 由
       * enhanceCtxButton 写入。exc 复用 zuexc 呼吸闪烁。数值挂按钮内（环右侧）：
       * 悬停自动享受原生 hover:bg-hover 与「上下文容量」面板，width 由固定方形放开。 */
      "[data-testid=chat-context-usage-trigger][data-zusage-armed]{color:#3ecf8e!important;" +
      "width:auto!important;min-width:1.75rem;padding:0 3px;gap:4px}" +
      "[data-testid=chat-context-usage-trigger][data-zusage-armed][data-zusage-band=norm]{color:#3ecf8e!important}" +
      "[data-testid=chat-context-usage-trigger][data-zusage-armed][data-zusage-band=mid],[data-testid=chat-context-usage-trigger][data-zusage-armed][data-zusage-band=high]{color:#f5b944!important}" +
      "[data-testid=chat-context-usage-trigger][data-zusage-armed][data-zusage-band=crit]{color:#ff6b57!important}" +
      "[data-testid=chat-context-usage-trigger][data-zusage-armed][data-zusage-band=exc]{color:var(--zu-ui-c-danger,var(--color-destructive,#ff2d55))!important;" +
      "text-shadow:0 0 8px rgba(255,45,85,.5);animation:zuexc 1.1s ease-in-out infinite}" +
      "[data-testid=chat-context-usage-trigger][data-zusage-armed]>svg:not(.animate-spin) circle{opacity:1;stroke-width:3;r:9px}" +
      "[data-testid=chat-context-usage-trigger][data-zusage-armed]>svg:not(.animate-spin) circle:first-of-type{stroke:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.1)))}" +
      "[data-testid=chat-context-usage-trigger][data-zusage-armed]>svg:not(.animate-spin) circle:last-of-type{stroke:currentColor;stroke-linecap:round}" +
      /* v133：与额度 chip 同字体（14px 加粗，v315 起字族 sans+tabular-nums；显式声明不依赖按钮的 text-ui-base 链） */
      ".zu-ctxpct{display:inline-flex;align-items:center;flex:0 0 auto;" +
      "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:calc(var(--text-ui-base,var(--ui-font-size,14px)) - 1px);font-weight:700;font-variant-numeric:tabular-nums}" +
      /* 浅色档（与 .zu-light 组同源深化值）：标记由 enhanceCtxButton 随 bar 主题同步到
       * button（pct span 与环都在按钮内，同为 data-zusage-light 后代）。 */
      /* 浅色档必须带 [data-zusage-armed] 补足特异性（0,3,0）：否则暗色三属性档位规则
       * (0,3,0) 恒胜浅色两属性规则 (0,2,0)，浅色主题下 norm~crit 全部显示暗色档色 */
      "[data-zusage-light][data-zusage-armed][data-zusage-band=calm],[data-zusage-light][data-zusage-armed][data-zusage-band=norm]{color:#0f9d6c!important}" +
      "[data-zusage-light][data-zusage-armed][data-zusage-band=mid],[data-zusage-light][data-zusage-armed][data-zusage-band=high]{color:#b6791a!important}" +
      "[data-zusage-light][data-zusage-armed][data-zusage-band=crit]{color:#d8482f!important}" +
      "[data-zusage-light][data-zusage-armed][data-zusage-band=exc]{text-shadow:none}" +
      /* v131 pct span 与环一律继承按钮 currentColor（band 色唯一来源=上方 data-zusage-band
       * 规则），图标与文字天然同色；v127 的 .zu-ctxpct.ok/warm/hot 独立色随五档规格废止 */
      "[data-zusage-light] .zu-ctxpct.exc{text-shadow:none}" +
      /* v135 重置卡徽标（.zu-ctxrst，pct 右侧）：字体与 .zu-ctxpct 同链（14px 加粗，v315 起 sans
       * tabular-nums）；三档色沿用额度三色（用户规格 2026-10-28），crit 加 zupulse 呼吸
       * （与 .zu-quota.zu-qbusy 同动画）；浅色档两条路并认——徽标自带 data-zusage-light（v517：
       * syncResetBadge 随 bar 主题打标记，同额度 / Git / 系统状态 chip），或祖先带标记（按钮内挂载的
       * 旧位）。徽标 2026-10-28 迁出按钮后只有祖先一条路，真机上永不命中、浅色下一直是深色三色。 */
      ".zu-ctxrst{display:inline-flex;align-items:center;flex:0 0 auto;white-space:nowrap;" +
      "height:1.75rem;padding:0 3px;border-radius:.5rem;cursor:default;" +   /* 左右 3px（用户规格 2026-11-02，原 6px） */
      "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:calc(var(--text-ui-base,var(--ui-font-size,14px)) - 1px);font-weight:700;font-variant-numeric:tabular-nums}" +
      ".zu-ctxrst:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)))}" +   // 与额度/Git chip 同款 hover 视格（用户反馈 2026-10-28）
      ".zu-ctxrst>svg{margin-right:3px}" +   // 图标↔数字间距（用户规格 2026-10-28 调优）
      ".zu-ctxrst.zu-rst-calm{color:#3ecf8e}" +
      ".zu-ctxrst.zu-rst-mid{color:#f5b944}" +
      ".zu-ctxrst.zu-rst-crit{color:#ff6b57;animation:zupulse 1s ease-in-out infinite}" +
      "[data-zusage-light] .zu-ctxrst.zu-rst-calm,.zu-ctxrst[data-zusage-light].zu-rst-calm{color:#0f9d6c}" +
      "[data-zusage-light] .zu-ctxrst.zu-rst-mid,.zu-ctxrst[data-zusage-light].zu-rst-mid{color:#b6791a}" +
      "[data-zusage-light] .zu-ctxrst.zu-rst-crit,.zu-ctxrst[data-zusage-light].zu-rst-crit{color:#d8482f}" +
      /* v661 行情芯片（.zu-mkt-chip，浮层自绘）：视格逐项对齐宿主插槽按钮实测值（2026-12-07
       * CDP 实测 chat-model-select-trigger：h28 / br8 / fs14 / foreground 色 / pad 0 6px / nowrap；
       * 字体走 inherit 取工具行宿主字体链）；文本 256px 截断（对齐插槽 chip 的 max-w-40）；
       * 浅色标记走 syncCtxLite 自带 data-zusage-light（v517 同款）。 */
      ".zu-mkt-chip{display:inline-flex;align-items:center;flex:0 0 auto;white-space:nowrap;height:28px;padding:0 6px;gap:4px;border-radius:8px;cursor:pointer;color:var(--zu-ui-c-text,var(--color-foreground,#fafafa));" +
      "font-family:inherit;font-size:14px;font-variant-numeric:tabular-nums}" +
      ".zu-mkt-chip:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)))}" +
      ".zu-mkt-chip>svg{flex:0 0 auto}" +
      ".zu-mkt-chip .zu-mkt-chip-t{max-width:256px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      "[data-zusage-light] .zu-mkt-chip,.zu-mkt-chip[data-zusage-light]{color:var(--zu-ui-c-text,var(--color-foreground,#eaeaea))}" +
      /* v209 模型选择触发按钮（chat-model-select-trigger）左内边距减半（用户规格 2026-11-02）：
       * 文本态 pl-2 8px→4px；图标态（composer-model-icon）px-1.5 6px→3px。宿主 group 变体
       * 选择子特异性可达 (0,3,0)，用 !important 压制；图标态由第二条（同为 important、特异性
       * 更高）覆盖第一条取 3px。纯 CSS 不动宿主 DOM，随 <style> 生命周期生效/消失。 */
      "[data-testid=chat-model-select-trigger]{padding-left:4px!important}" +
      "[data-composer-model-icon=true] [data-testid=chat-model-select-trigger]{padding-left:3px!important}" +
      /* v136 编辑项目弹窗源文件夹完整路径（⚙ 通用区开关，纯 CSS 伪元素，零 DOM 注入）：
       * 宿主行的 span 恒挂完整路径 title、正文只显示末段（getPathLeaf）；::after 取
       * attr(title) 在名称下方补一行完整路径——不插任何节点，React 调和/增删文件夹/
       * 重开弹窗都无感，无需观察器与对账。.truncate 正向限定本地行（fixedFolder 远端行
       * 用 break-all 直接显示全路径，排除防重复）；多文件夹每行各取各的 title。宿主
       * truncate 的 nowrap 继承进伪元素，须显式 white-space:normal 恢复换行（用户规格
       * 2026-10-28：长路径自动换行、不做省略号）；break-all 与宿主 fixedFolder 行同款。
       * 规则由 <html> 的 data-zusage-pp 门控（applyProjPath），关闭即整体失效。 */
      '[data-zusage-pp="1"] [data-testid=virtual-project-root-name].truncate::after{content:attr(title);' +
      "display:block;white-space:normal;word-break:break-all;" +
      "font-size:var(--text-ui-sm,calc(var(--ui-font-size,14px) - 2px));line-height:1.45;" +
      "color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      "[data-zusage-pp=\"1\"] [data-testid=virtual-project-root-name].truncate{cursor:pointer}" +   // v137：整行可点开文件管理器
      /* v146 宿主命令中心（⌘K 搜索弹框）加宽加高（⚙ 通用区开关）：宽度上限是宿主共享常量
       * quickPickDialogClassName 的 max-w-lg=512px（ZCode packages/ui quickpick/quickPickStyles.ts），
       * 弹框基础类自带 w-full + left-1/2 -translate-x-1/2（窄窗本就满宽），故只放宽 max-width：
       * max(32rem,80vw) 小窗保持原样、大窗放宽到窗口 80%。高度同规格：实际高度由 cmdk 列表
       * 驱动，其原生 max-h-[min(440px,calc(100dvh-15rem))] 的 440px 硬顶（CommandCenterDialog
       * commandCenterListClassName）才是"矮"的主因，放宽为 max(440px,calc(90dvh-15rem))
       * （15rem 沿用宿主非列表段余量结构），小窗 90dvh-15rem<440px 时保持原样；弹框根上限
       * 取 max(90dvh,calc(100dvh-6rem))——不低于原生 sm:max-h-[calc(100dvh-6rem)]，任何窗口
       * 不缩矮，根 90dvh 顶住时列表 overflow-y-auto 收缩滚动。:has 限定 cmdk 弹框（命令中心/
       * 任务搜索/快捷指令三弹框共用该样式常量，一并放宽），设置页等普通 Dialog 不含
       * cmdk-root 不受影响。属性值必须带引号：未加引号的数字值会让 Chrome 丢弃整条规则
       * （v136 实测）。规则由 <html> 的 data-zusage-cmdk 门控（applyCmdkW），关闭即整体失效。 */
      "[data-zusage-cmdk=\"1\"] div[data-slot=dialog-content]:has(>[data-slot=command][cmdk-root])" +
      "{max-width:max(32rem,80vw)!important;max-height:max(90dvh,calc(100dvh - 6rem))!important}" +
      "[data-zusage-cmdk=\"1\"] [data-slot=dialog-content] [cmdk-list]" +
      "{max-height:max(440px,calc(90dvh - 15rem))!important}" +
      /* v96 Git 状态 chip（工具行「电脑操作」按钮右侧）：外形对齐原生 ghost 按钮（h-7/rounded-lg/
       * px-1.5/gap-1）；配色移植 cc-pretty-statusline 的 git 段——图标+分支名暗灰，+插入绿 /
       * -删除红 / ?未跟踪黄，括号与 ↑↓ 随暗灰；浅色档（Catppuccin Latte 同源值）由 syncCtxLite
       * 写在 chip 自身的 data-zusage-light 切换。 */
      ".zu-git{display:inline-flex;align-items:center;gap:4px;height:1.75rem;padding:0 .375rem;border-radius:.5rem;" +
      "flex:0 0 auto;box-sizing:border-box;cursor:pointer;user-select:none;white-space:nowrap;outline:none;" +
      "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);" +
      "font-size:var(--ui-font-size,14px);line-height:1;font-variant-numeric:tabular-nums;color:#afafb2;transition:background-color .15s}" +
      ".zu-git:hover,.zu-git:focus-visible{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)))}" +
      ".zu-git:focus-visible,.zu-quota:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c8ff)))!important;outline-offset:2px}" +
      ".zu-git>svg{width:16px;height:16px;flex:0 0 auto}" +
      ".zu-git .zu-git-ins{color:#aae6aa}" +
      ".zu-git .zu-git-del{color:#f09696}" +
      ".zu-git .zu-git-unt{color:#f0e6a0}" +
      ".zu-git-conflict{color:#f09696}" +
      ".zu-git-warn{color:#f0e6a0}" +
      ".zu-git-op{color:#afafb2}" +
      ".zu-git-sep{opacity:.6;padding:0 2px}" +   /* v212 间距收紧（用户规格 2026-11-02）：原靠字面空格「 · 」，视觉偏宽；改纯点+2px 内边距 */
      ".zu-git.zu-compact .zu-git-name,.zu-git.zu-compact .zu-git-ab{display:none}" +
      ".zu-git.zu-compact.zu-git-multi .zu-git-d{display:none}" +   // v96 multi 紧凑：聚合计数段一并收起（单仓紧凑保留行数段）
      "@keyframes zugitspin{to{transform:rotate(360deg)}}" +
      ".zu-git.zu-gbusy>svg{animation:zugitspin .8s linear infinite}" +
      ".zu-git[data-zusage-light]{color:#6c6f85}" +
      ".zu-git[data-zusage-light] .zu-git-ins{color:#2da587}" +
      ".zu-git[data-zusage-light] .zu-git-del{color:#d20f39}" +
      ".zu-git[data-zusage-light] .zu-git-unt{color:#df8e1d}" +
      ".zu-git[data-zusage-light] .zu-git-conflict{color:#d20f39}" +
      ".zu-git[data-zusage-light] .zu-git-warn{color:#946200}" +
      ".zu-git[data-zusage-light] .zu-git-op{color:#626579}" +
      /* v96 multi：脏仓段黄（有冲突时 .zu-conflict 整段红）+ 聚合改动计数 M 黄；浅色档同源深化/加浓值 */
      ".zu-git .zu-git-dirty{color:#f0e6a0}" +
      ".zu-git.zu-conflict .zu-git-dirty{color:#f09696}" +
      ".zu-git .zu-git-m{color:#f0e6a0}" +
      ".zu-git[data-zusage-light] .zu-git-dirty{color:#df8e1d}" +
      ".zu-git[data-zusage-light].zu-conflict .zu-git-dirty{color:#d20f39}" +
      ".zu-git[data-zusage-light] .zu-git-m{color:#df8e1d}" +
      /* v383 Git chip 四级响应：L2 摘要的「⋯」收起提示（非交互文本）
       * 与 L3/L3I 的微型状态点——点色沿用 chip 既有语义色板（红=冲突/失败、黄=有变更、绿=干净、
       * 中性=未知/过期，未知优先于变更；浅色档同源深化值）。 */
      ".zu-git .zu-git-more{opacity:.55;margin:0 1px}" +
      ".zu-git .zu-git-dot{width:6px;height:6px;border-radius:50%;flex:0 0 auto;margin:0 1px}" +
      ".zu-git .zu-git-dot-r{background:#f09696}" +
      ".zu-git .zu-git-dot-y{background:#f0e6a0}" +
      ".zu-git .zu-git-dot-g{background:#aae6aa}" +
      ".zu-git .zu-git-dot-n{background:#8b8e96}" +
      ".zu-git[data-zusage-light] .zu-git-dot-r{background:#d20f39}" +
      ".zu-git[data-zusage-light] .zu-git-dot-y{background:#df8e1d}" +
      ".zu-git[data-zusage-light] .zu-git-dot-g{background:#2da587}" +
      ".zu-git[data-zusage-light] .zu-git-dot-n{background:#9ca0ad}" +
      /* v96 套餐额度 chip（原生上下文按钮左侧，wrapper 内前插）：多窗分段样式——每个窗口
       * 一段（v382 起全档短标签：中文 今日/5时/7天/月/套餐，英文 1d/5h/7d/1mo/plan）各自按
       * QUOTA_BANDS 上档位色；余额类型单段（阶段 3 数据源接入即显示）；容器不着色，颜色只落在分段上。 */
      /* v133 字体显式声明（用户规格 2026-10-28 定稿；v315 起字族 sans）：14px（--ui-font-size）+ 加粗 + tabular-nums +
       * tabular-nums，额度与上下文百分比两处恒等——不再靠继承（工具栏容器字号偏小、
       * 与带 text-ui-base 的按钮不等高，实测两段字号不一致）。 */
      ".zu-quota{display:inline-flex;align-items:center;gap:5px;height:1.75rem;padding:0 3px;border-radius:.5rem;cursor:pointer;user-select:none;flex:0 0 auto;" +   /* 左右 3px（用户规格 2026-11-02，原 6px；.zu-tsb 不随动） */
      "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:calc(var(--text-ui-base,var(--ui-font-size,14px)) - 1px);font-weight:700;font-variant-numeric:tabular-nums}" +
      ".zu-quota:hover,.zu-quota:focus-visible{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)));outline:none}" +
      ".zu-quota.zu-quota-float{position:fixed;z-index:2147483000;-webkit-app-region:no-drag;display:flex;flex-direction:column;align-items:stretch;" +
      "box-sizing:border-box;gap:5px;width:min(204px,calc(100vw - 16px));height:auto;max-height:calc(100vh - 16px);overflow:auto;" +
      "padding:7px 10px 8px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.16)));border-radius:10px;" +
      "background:var(--zu-ui-c-surface-alt,var(--color-popover,var(--color-tooltip,#29282b)));color:var(--color-popover-foreground,var(--color-foreground,#f4f4f5));" +
      "box-shadow:0 4px 16px rgba(0,0,0,.22);font-size:12px;line-height:1.25;cursor:default}" +
      ".zu-quota-float .zu-qfloat-head{display:flex;align-items:center;gap:6px;cursor:grab;touch-action:none}" +
      ".zu-quota-float .zu-qfloat-head.dragging{cursor:grabbing}" +
      ".zu-quota-float .zu-qfloat-head:before{content:'';width:7px;height:10px;flex:none;opacity:.45;" +
      "background:radial-gradient(circle,currentColor .65px,transparent 1.25px) left top/3.5px 3.3px}" +
      ".zu-quota-float .zu-qfloat-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}" +
      ".zu-quota-float .zu-qfloat-refresh{flex:none;width:20px;height:20px;margin:-2px -3px -2px 0;padding:0;border:0;border-radius:4px;" +
      "background:none;color:inherit;font:inherit;font-size:16px;line-height:1;cursor:pointer}" +
      ".zu-quota-float .zu-qfloat-refresh:hover:enabled,.zu-quota-float .zu-qfloat-refresh:focus-visible{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.2)))}" +
      ".zu-quota-float .zu-qfloat-refresh:disabled{opacity:.4;cursor:default}.zu-quota-float .zu-qfloat-content{display:grid;gap:4px}" +
      ".zu-quota-float .zu-qfloat-content>.zu-qseg{white-space:normal;overflow-wrap:anywhere}" +
      ".zu-quota-float .zu-qfloat-row{display:grid;grid-template-columns:30px minmax(0,1fr) 45px;align-items:center;gap:7px;font-weight:600}" +
      ".zu-quota-float .zu-qfloat-pct{text-align:right}.zu-quota-float .zu-qfloat-meter{display:block;position:relative;min-width:0}" +
      ".zu-quota-float .zu-qfloat-track{display:block;height:7px;border-radius:3px;background:rgba(128,128,128,.24);overflow:hidden}" +
      ".zu-quota-float .zu-qfloat-fill{display:block;height:100%;background:currentColor}" +
      ".zu-quota-float[data-zusage-qstyle=battery] .zu-qfloat-meter{margin-right:3px;padding:2px;border:1px solid currentColor;border-radius:3px}" +
      ".zu-quota-float[data-zusage-qstyle=battery] .zu-qfloat-meter:after{content:'';position:absolute;width:2px;height:5px;right:-4px;top:50%;" +
      "transform:translateY(-50%);border-radius:0 1px 1px 0;background:currentColor}" +
      ".zu-quota-float[data-zusage-qstyle=battery] .zu-qfloat-track{height:6px;border-radius:1px}" +
      ".zu-quota-float[data-zusage-qstyle=segments] .zu-qfloat-track{height:9px;border-radius:0;" +
      "mask:repeating-linear-gradient(90deg,#000 0 calc(20% - 2px),transparent calc(20% - 2px) 20%)}" +
      /* v382 离屏测量探针：盒模型与 .zu-quota 同款（padding/gap/height/字体），不复用类名以避全局选择器污染 */
      ".zu-qmeasure{display:inline-flex;align-items:center;gap:5px;height:1.75rem;padding:0 3px;border-radius:.5rem;white-space:nowrap;box-sizing:border-box;" +
      "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:calc(var(--text-ui-base,var(--ui-font-size,14px)) - 1px);font-weight:700;font-variant-numeric:tabular-nums}" +
      /* 额度 chip 三档视觉（用户规格 2026-10-28）：绿/黄/红映射 QUOTA_BANDS 五档阈值——
       * calm+norm(<50) 绿、mid+high(50–89) 黄、crit(90–99) 红，阈值表不动仅色值收敛；
       * exc(≥100) 独立异常态仍走 destructive+光晕+呼吸（视觉归红）。dim=无数据中性态保留。 */
      ".zu-qseg{white-space:nowrap}" +
      ".zu-qseg.zu-qb-calm,.zu-qseg.zu-qb-norm{color:#3ecf8e}" +
      ".zu-qseg.zu-qb-mid,.zu-qseg.zu-qb-high{color:#f5b944}" +
      ".zu-qseg.zu-qb-crit{color:#ff6b57}" +
      ".zu-qseg.zu-qb-exc{color:var(--zu-ui-c-danger,var(--color-destructive,#ff2d55));text-shadow:0 0 8px rgba(255,45,85,.5);animation:zuexc 1.1s ease-in-out infinite}" +   /* ≥100% 满档：呼吸闪烁保留（用户规格） */
      ".zu-qseg.dim{color:#9a9a9a}" +   /* v111 中性提示段（额度 未配置/暂不支持） */
      ".zu-qsep{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,rgba(255,255,255,.28)));font-weight:400;font-size:.8em;line-height:1;transform:translateY(-1px)}" +
      ".zu-quota.zu-qstale{opacity:.6}" +
      ".zu-quota.zu-qbusy{animation:zupulse 1s ease-in-out infinite}" +
      ".zu-quota .zu-qwarn,.zu-qmeasure .zu-qwarn{font-size:.85em;line-height:1}" +
      ".zu-quota[data-zusage-light] .zu-qseg.zu-qb-calm,.zu-quota[data-zusage-light] .zu-qseg.zu-qb-norm{color:#0f9d6c}" +
      ".zu-quota[data-zusage-light] .zu-qseg.zu-qb-mid,.zu-quota[data-zusage-light] .zu-qseg.zu-qb-high{color:#b6791a}" +
      ".zu-quota[data-zusage-light] .zu-qseg.zu-qb-crit{color:#d8482f}" +
      ".zu-quota[data-zusage-light] .zu-qseg.zu-qb-exc{text-shadow:none}" +
      ".zu-quota[data-zusage-light] .zu-qseg.dim{color:#8a8a8a}" +
      /* v382 工具栏四级响应：紧凑档 gap 收紧、摘要 +N 与最小档图标（SVG currentColor 随主窗口档位色）；
       * .zu-qmeasure 两条镜像规则让离屏探针按同档盒模型测宽（否则探针恒按 L0 的 gap/全字号测，
       * 测得偏宽只会提前降级——方向保守，收口 review 修正为精确）。 */
      ".zu-quota[data-zusage-qlevel=L1]{gap:3px}" +
      ".zu-qmeasure[data-zusage-qlevel=L1]{gap:3px}" +
      ".zu-quota .zu-qextra,.zu-qmeasure .zu-qextra{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,rgba(255,255,255,.5)));font-weight:400;font-size:.9em;white-space:nowrap}" +
      ".zu-quota .zu-qico{width:14px;height:14px;flex:0 0 auto;color:currentColor}" +
      ".zu-quota .zu-qico.zu-qb-calm,.zu-quota .zu-qico.zu-qb-norm{color:#3ecf8e}" +
      ".zu-quota .zu-qico.zu-qb-mid,.zu-quota .zu-qico.zu-qb-high{color:#f5b944}" +
      ".zu-quota .zu-qico.zu-qb-crit{color:#ff6b57}" +
      ".zu-quota .zu-qico.zu-qb-exc{color:var(--zu-ui-c-danger,var(--color-destructive,#ff2d55))}" +
      ".zu-quota[data-zusage-light] .zu-qico.zu-qb-calm,.zu-quota[data-zusage-light] .zu-qico.zu-qb-norm{color:#0f9d6c}" +
      ".zu-quota[data-zusage-light] .zu-qico.zu-qb-mid,.zu-quota[data-zusage-light] .zu-qico.zu-qb-high{color:#b6791a}" +
      ".zu-quota[data-zusage-light] .zu-qico.zu-qb-crit{color:#d8482f}" +
      ".zu-quota[data-zusage-light] .zu-qico.zu-qb-exc{color:#d8482f}" +
      ".zu-quota[data-zusage-light] .zu-qextra{color:#8a8a8a}" +
      /* issue 982 多来源额度组：工具栏 chip（.zu-quota-multi）、状态栏额度格（.it.zu-qbar）与离屏探针共用一套子项
       * 规则——每个来源一个 .zu-qitem（名称或徽章＋面值），+N 紧凑入口 .zu-qmore。颜色只落在分段（沿用
       * QUOTA_BANDS 档位类），容器与名称不着新色；Token 包装沿用上方已登记的内层回退形态，不新增颜色字面量。
       * .zu-qmeasure 镜像规则让探针按同一盒模型量整组宽度（+N 与间隙天然计入）。 */
      ".zu-quota.zu-quota-multi,.zu-qmeasure[data-zusage-qlevel=multi],.zu-qbar{gap:7px}" +
      ".zu-quota .zu-qitem,.zu-qmeasure .zu-qitem,.zu-qbar .zu-qitem{display:inline-flex;align-items:center;gap:4px;min-width:0;white-space:nowrap;border-radius:.3rem}" +
      ".zu-quota .zu-qitem:focus-visible,.zu-quota .zu-qmore:focus-visible,.zu-qbar .zu-qitem:focus-visible,.zu-qbar .zu-qmore:focus-visible{" +
      "outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c8ff)));outline-offset:1px}" +
      ".zu-quota .zu-qitem:hover,.zu-qbar .zu-qitem:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)))}" +
      /* Quota Monitor 1.1 R2：名称不再按 9em 省略——长名的区分后缀在末尾（「· 实例」），省略号会把它截掉、让两个长名实例
         看起来一样；展示名本身已在 00 分片 zuQuotaDisplayName 截到 ≤48 字且保住后缀，放不放得下交给组内预算
         （放不下就降到带序号的简称 / 徽章）。 */
      ".zu-quota .zu-qname,.zu-qmeasure .zu-qname,.zu-qbar .zu-qname{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,rgba(255,255,255,.5)));font-weight:600}" +
      ".zu-quota .zu-qbadge,.zu-qmeasure .zu-qbadge,.zu-qbar .zu-qbadge{display:inline-flex;align-items:center;justify-content:center;min-width:1.5em;height:1.5em;padding:0 .3em;border-radius:.35em;" +
      "background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,rgba(255,255,255,.5)));font-size:.8em;font-weight:700;line-height:1}" +
      ".zu-quota .zu-qitem-cur .zu-qname,.zu-qmeasure .zu-qitem-cur .zu-qname,.zu-qbar .zu-qitem-cur .zu-qname{color:var(--zu-ui-c-text,var(--color-foreground,#fff));text-decoration:underline dotted;text-underline-offset:3px}" +
      ".zu-quota .zu-qitem-cur .zu-qbadge,.zu-qmeasure .zu-qitem-cur .zu-qbadge,.zu-qbar .zu-qitem-cur .zu-qbadge{" +
      "background:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,rgba(255,255,255,.5)));color:var(--zu-ui-c-surface-alt,var(--color-popover,var(--color-tooltip,#29282b)))}" +
      ".zu-quota .zu-qmore,.zu-qmeasure .zu-qmore,.zu-qbar .zu-qmore{display:inline-flex;align-items:center;height:1.45em;padding:0 .45em;border-radius:1em;" +
      "background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,rgba(255,255,255,.5)));" +
      "font-weight:700;font-size:.9em;line-height:1;cursor:pointer}" +
      ".zu-quota .zu-qmore:hover,.zu-quota .zu-qmore:focus-visible,.zu-qbar .zu-qmore:hover,.zu-qbar .zu-qmore:focus-visible{color:var(--zu-ui-c-text,var(--color-foreground,#fff))}" +
      ".zu-quota .zu-qitem-restart .zu-qseg.dim,.zu-qbar .zu-qitem-restart .zu-qseg.dim{text-decoration:underline dotted;text-underline-offset:3px}" +
      ".zusage-root .zu-main>.it.zu-qbar{font-weight:600;gap:12px}" +   /* issue 1042 药丸样式优化；12-22 维护者定：默认等全部主题照搬同款（字重 600、条目间距 12px、竖线两侧 5px） */
      ".zusage-root .zu-qbar .zu-qval,.zu-qmeasure[data-zu-pill-quota] .zu-qval{display:inline-flex;align-items:center;gap:5px}" +
      ".zu-qbar{display:inline-flex;align-items:center;cursor:pointer}" +
      /* Quota Monitor 1.1 R2：面上的状态标记（查询中 ⟳ / 过期），文字符号＋aria，不只靠颜色；探针里的片段包装层
       * （每片段一个 flex 项，宽即该来源子项的固有宽）。不新增颜色字面量。 */
      ".zu-quota .zu-qmark,.zu-qmeasure .zu-qmark,.zu-qbar .zu-qmark{font-size:.75em;font-weight:400;line-height:1;white-space:nowrap;opacity:.8}" +
      ".zu-qmeasure .zu-qfrag{display:inline-flex;flex:0 0 auto}" +
      /* 浮窗里「各条为剩余比例」标注行（画进度条的样式下出现）；单项浮窗的盒模型不变。 */
      ".zu-quota-float .zu-qfloat-legend{font-weight:400;opacity:.7}" +
            ".zu-enhance{display:inline-flex;align-items:center;justify-content:center;height:1.75rem;width:1.75rem;padding:0;border-radius:.5rem;border:none;background:transparent;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,rgba(255,255,255,.55)));cursor:pointer;user-select:none;flex:0 0 auto;outline:none}" +
      ".zu-enhance:hover,.zu-enhance:focus-visible{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)));color:var(--zu-ui-c-text,var(--color-foreground,#fff))}" +
      ".zu-enhance:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c8ff)))!important;outline-offset:2px}" +
      ".zu-enhance[aria-busy=true] svg{animation:zumpspin .9s linear infinite}" +
      ".zu-enhance.zu-ewarn{color:var(--zu-ui-c-danger,var(--color-destructive,#ff2d55))}" +
      /* v146 精简模式速率 chip（.zu-tsb）：挂工具行、重置卡左侧；字体显式规格与 .zu-quota
       * 同源（--text-ui-base-1px + 700 + tabular-nums，用户规格 2026-10-28 对齐；v315 起字族 sans）。
       * 速率色档复用全局 .ok/.warm/.hot 与 TPS 十档类（含 Ultra 渐变 ✦）；浅色组靠 chip
       * 自身的 .zu-light 类补链（条隐藏后 .zu-light 祖先缺失）。 */
      ".zu-tsb{display:inline-flex;align-items:center;gap:5px;height:1.75rem;padding:0 6px;border-radius:.5rem;cursor:pointer;user-select:none;flex:0 0 auto;" +
      /* 稳定占位：三档是宽度上限，chip 外宽随内容变、不超过当前档位（v469 起不再固定宽），标签+数值+单位随状态换时右侧 git chip 跟随。
       * 三档类名与药丸档位同名，规则只作用于 .zu-tsb；档位由 11 分片 zuTsbTierSync 按宿主工具行的真实空位选
       * （chip 先让位，不拿宿主自己的按钮换宽度）。宽裕 12.4em=标签+数值+单位，按最宽的无省略面
       * 「代理×12 1286.5 t/s」标定（13px 粗体，六种字体栈下自然宽最大 157.8px；旧单一宽 10.5em 对它越界 7.3px）；
       * 中等 9.7em=去单位（「Think 23:59:59」123.5px）；紧张 6.6em=有数值时仅数值（「23:59:59」82.9px），
       * 没有数值的面保留状态词（v475）。
       * 面内排布与条面同规则（v448）：标签+数值+单位紧凑成组靠左（v469 起按内容定宽，内容之后不再留空位）。
       * chip 无图标，故没有「仅图标」的最窄档——也正因如此，紧张档不能无条件去标签（去掉就是空壳）。
       * v469（用户截图裁定「现在的太宽了」）：三档宽度由固定宽改为上限（max-width）——chip 按内容定宽、
       * 不超过当前档位；完成态（无状态词）不再给状态词留空位。超上限时 .zu-live 收缩、标签照旧省略。
       * v475（用户实报截图「空间不够时速度 chip 被隐藏」）：紧张档只在数值非空时去标签。只有状态词、没有数值的
       * 面（后台智能体合成的「正在派发」、工具未开始计时的「正在执行」等）去了标签只剩内边距，而 chip 没有图标承载状态。
       * v476（用户裁定）：会话均兜底面「均 X t/s」的「均」字在紧张档保留（标签类 zu-sp-avg 不在去标签之列）——
       * 窄窗下显示「均X」，会话均不冒充最后一轮真实速度；单位照旧隐藏。 */
      "box-sizing:border-box;max-width:12.4em;" +
      "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:calc(var(--text-ui-base,var(--ui-font-size,14px)) - 1px);font-weight:700;font-variant-numeric:tabular-nums}" +
      ".zu-tsb.zu-speed-mid{max-width:9.7em}" +
      ".zu-tsb.zu-speed-mid>.zu-live>.zu-sp-unit{display:none}" +
      ".zu-tsb.zu-speed-tight{max-width:6.6em}" +
      ".zu-tsb.zu-speed-tight>.zu-live>.zu-sp-unit{display:none}" +
      ".zu-tsb.zu-speed-tight>.zu-live:has(>.zu-sp-val:not(:empty))>.zu-sp-label:not(.zu-sp-avg){display:none}" +
      ".zu-tsb:hover,.zu-tsb:focus-visible{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)));outline:none}" +
      /* v356 系统状态（issue #338）：格面值/标签继承 .it .v/.dim 基础样式，zu-sys-* 只承载
       * 结构布局与预警色（柔和黄/红只染数值与图标，浅色档双套同源深化）；stale 整段降
       * 透明度不换色。精简 chip .zu-sysm 与 .zu-git/.zu-tsb 同构。 */
      ".zu-sys-seg{display:inline-flex;align-items:baseline;gap:3px;white-space:nowrap}" +
      ".zu-sys-seg.zu-sys-stale{opacity:.55}" +
      ".zu-sys-sep{opacity:.55;padding:0 2px;font-weight:400}" +
      ".zu-sys-v.zu-sys-warn{color:#d29922}" +
      ".zu-sys-v.zu-sys-crit{color:#f85149}" +
      ".zu-sys-ico.zu-sys-warn{color:#d29922}" +
      ".zu-sys-ico.zu-sys-crit{color:#f85149}" +
      ".zusage-root.zu-light .zu-sys-v.zu-sys-warn,.zusage-root.zu-light .zu-sys-ico.zu-sys-warn{color:#946200}" +
      ".zusage-root.zu-light .zu-sys-v.zu-sys-crit,.zusage-root.zu-light .zu-sys-ico.zu-sys-crit{color:#d20f39}" +
      ".zu-sysm{display:inline-flex;align-items:center;gap:4px;height:1.75rem;padding:0 .375rem;border-radius:.5rem;flex:0 0 auto;box-sizing:border-box;cursor:pointer;user-select:none;white-space:nowrap;outline:none;" +
      "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:calc(var(--text-ui-base,var(--ui-font-size,14px)) - 1px);font-weight:700;line-height:1;font-variant-numeric:tabular-nums;color:#afafb2;transition:background-color .15s}" +
      ".zu-sysm:hover,.zu-sysm:focus-visible{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)))}" +
      ".zu-sysm:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c8ff)))!important;outline-offset:2px}" +
      ".zu-sysm>svg{width:15px;height:15px;flex:0 0 auto}" +
      ".zu-sysm[data-zusage-light]{color:#6c6f85}" +
      ".zu-sysm[data-zusage-light] .zu-sys-v.zu-sys-warn,.zu-sysm[data-zusage-light] .zu-sys-ico.zu-sys-warn{color:#946200}" +
      ".zu-sysm[data-zusage-light] .zu-sys-v.zu-sys-crit,.zu-sysm[data-zusage-light] .zu-sys-ico.zu-sys-crit{color:#d20f39}" +
      /* ⚙ 系统状态配置卡（v362 Grid 重构）：分组小节标题 + 阈值三列表替代不受控 Flex 混排；
       * checkbox 显式 order:0 抵消 .zu-settings input[type=checkbox]{order:2}（否则开关被
       * 排到文字后面，v356 基线实测 computed order:"2"）；数字输入框显式边框/背景/高度
       * （通用 label 规则不管 type=number，基线实测 border:0px+透明背景；
       * PR #349 教训：通用 label 规则压过局部布局）。 */
      /* v369 补 .zu-settings 前缀：v359 级联锁（overlay-statusbar-layout bareLayoutRules）
       * 要求含 .zu-layout- 的规则头逐段带前缀；前缀后特异性 (0,3,0) 高于通用 head/note
       * (0,2,0)，覆盖不再依赖源顺序，计算样式不变 */
      ".zu-settings .zu-syscfg.zu-layout-card{padding:0 12px 12px}" +
      ".zu-settings .zu-syscfg .zu-layout-head{padding:12px 0 4px}.zu-settings .zu-syscfg .zu-layout-note{padding:0 0 10px}" +
      ".zu-syscfg .zu-syscfg-sub{margin-left:auto;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-weight:400;font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      ".zu-syscfg-cap{flex:0 0 100%;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font-weight:600;font-size:calc(var(--ui-font-size,14px) - 1px);margin:10px 0 2px}" +
      ".zu-syscfg-caprow{display:flex;align-items:center;gap:10px;margin:12px 0 2px}" +
      ".zu-syscfg-caprow .zu-syscfg-cap{flex:0 0 auto;margin:0}" +
      ".zu-syscfg-caprow .zu-syscfg-item{margin-left:auto}" +
      ".zu-syscfg-row{display:flex;align-items:center;gap:8px 14px;flex-wrap:wrap;padding:4px 0}" +
      ".zu-syscfg-k{flex:0 0 76px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size,14px) - 1px)}" +
      ".zu-syscfg-v{display:flex;align-items:center;gap:6px 14px;flex-wrap:wrap;flex:1 1 auto;min-width:0}" +
      ".zu-syscfg .zu-syscfg-item{display:inline-flex;align-items:center;gap:5px;cursor:pointer;flex:0 0 auto}" +
      ".zu-syscfg .zu-syscfg-item>span{flex:0 0 auto}" +
      ".zu-syscfg .zu-syscfg-item>input[type=checkbox]{order:0;margin-top:0}" +
      ".zu-syscfg-pair{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}" +
      ".zu-syscfg-num{width:56px;height:28px;padding:0 7px;box-sizing:border-box;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.16)));border-radius:6px;background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.2)));color:var(--zu-ui-c-text,var(--color-foreground,#fff));font-family:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);font-variant-numeric:tabular-nums;text-align:right}" +
      ".zu-syscfg-num:focus{border-color:var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c8ff)));outline:none}" +
      ".zu-syscfg-num::-webkit-inner-spin-button,.zu-syscfg-num::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}" +   // v362 review A3：固定单位后缀设计不依赖步进按钮（hover 弹出会裁三位数）
      ".zu-syscfg-num.zu-syscfg-bad{border-color:#f85149}" +
      ".zu-syscfg-thc{display:inline-flex;align-items:center;gap:4px}" +
      ".zu-syscfg-unit{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      ".zu-syscfg-fmt,.zu-qd-selcfg{max-width:100%;height:28px;box-sizing:border-box;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.16)));border-radius:6px;background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.2)));color:var(--zu-ui-c-text,var(--color-foreground,#fff));padding:0 6px}" +
      /* 套餐额度详情的「授权会话跳转」行：嵌在卡片里、不是 .pnote 直接子元素，须自行补 12px 缩进与同卡说明对齐；
       * 内部 .zu-update-actions 的 5px 外边距在这里多余，清掉让按钮与说明成一列。 */
      ".zu-settings .zu-qd-grant-row{padding:2px 12px 4px;min-width:0}.zu-settings .zu-qd-grant-row .zu-update-actions{margin:0}" +
      ".zu-settings .zu-qd-grant-row .zu-qd-grant{border:0;background:none;color:inherit;padding:2px 0;font-size:calc(var(--ui-font-size,14px) - 2px);text-decoration:underline;text-underline-offset:2px;text-decoration-color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));cursor:pointer}" +
      ".zu-settings .zu-qd-grant-row .zu-qd-grant:hover{color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}.zu-settings .zu-qd-grant-row .zu-qd-grant:disabled{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));text-decoration:none;cursor:default;opacity:1}" +
      ".zu-syscfg-lbl{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size,14px) - 2px);white-space:nowrap}" +
      ".zu-syscfg-note{flex-basis:100%;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size,14px) - 2px);padding:2px 0}" +
      ".zu-syscfg-prev{margin:8px 0 2px;padding:8px 10px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)));border-radius:8px;background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.15)));display:flex;align-items:center;gap:6px;font-size:calc(var(--ui-font-size,14px) - 1px);flex-wrap:wrap;font-variant-numeric:tabular-nums}" +
      ".zu-syscfg-prev svg.ico{width:15px;height:15px}" +
      ".zu-syscfg-div{border:0;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)));margin:12px 0 0;width:100%}" +
      /* 阈值三列表：指标名 | 预警 | 危险（grid 对齐；非法关系由 09 分片 JS 填 .zu-syscfg-therr 与红边） */
      ".zu-syscfg-ths{display:grid;grid-template-columns:minmax(0,1.2fr) 96px 96px;column-gap:12px;row-gap:6px;align-items:center;padding:6px 0 0}" +
      ".zu-syscfg-thh{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      ".zu-syscfg-thh:not(:first-child),.zu-syscfg-ths>.zu-syscfg-thc{text-align:center;justify-content:center}" +
      ".zu-syscfg-thl{color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font-size:calc(var(--ui-font-size,14px) - 1px);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".zu-syscfg-therr{grid-column:1/-1;color:#f85149;font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      ".zu-sys-dim{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}" +
      /* 阶段 3 ⚙ 源列表（v103 布局）：每源一张圆角小卡片（dsh QuotaCard 同款），卡片间距与
       * 内边距呼吸开；凭据框限宽不拉满；说明段落（card 直子 pnote）补水平边距 */
      ".zu-src-list{display:flex;flex-direction:column;gap:8px;padding:4px 12px 12px}" +
      /* issue 982 供应商多选列表（挂在排序卡「套餐额度」行下，开关关着时整块隐藏）：行＝拖动把手｜勾选｜来源名（含实例
       * 区分）｜状态或额度｜上下移动（键盘可达）。已勾选的行按显示顺序排在前面并可拖动 / 上下移；未勾选的候选排在
       * 后面，只可勾选。外框左缘对齐上一行的信息组一列、虚线描边，标明它从属于那一行。百分比沿用 .zu-qseg 的档位色
       * 规则。颜色只经既有 Token 包装，不新增颜色字面量。 */
      ".zu-settings .zu-quota-pinned-wrap{margin:-2px 0 3px 29px;padding:8px 10px;border:1px dashed var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:8px;min-width:0}" +
      ".zu-settings .zu-quota-pinned-wrap[hidden]{display:none}" +
      ".zu-settings .zu-quota-pinned-cap{font-weight:600;margin:0 0 6px}" +
      ".zu-settings .zu-quota-pinned-list{display:flex;flex-direction:column;gap:6px}" +
      /* Quota Monitor 1.1 R2：到限提示（常驻列表下方）；名称文本节点（实例小字与它并列，各自 textContent 更新）；
       * 过期标记；浮窗位置下不生效的「来源名称 / 最多直接显示」整组隐藏（偏好原值保留）。 */
      ".zu-settings .zu-pin-limit{margin-top:6px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size,14px) - 1px)}" +
      ".zu-settings .zu-pin-limit[hidden],.zu-settings .zu-quota-inline-only[hidden],.zu-settings .zu-quota-compact-note[hidden]{display:none}" +
      ".zu-settings .zu-pin-nm{font-weight:600}" +
      ".zu-settings .zu-pin-stale{font-weight:400;opacity:.75}" +
      ".zu-settings .zu-pin-row{display:flex;align-items:center;gap:8px;padding:6px 10px;user-select:none;" +
      "border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)));border-radius:8px}" +
      ".zu-settings .zu-pin-row.zu-drag-over{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c8ff)));outline-offset:1px}" +
      ".zu-settings .zu-pin-grip{flex:0 0 10px;height:16px;cursor:grab;touch-action:none;opacity:.55;" +
      "background:radial-gradient(circle,currentColor .9px,transparent 1.6px) left top/5px 5.3px}" +
      ".zu-settings .zu-pin-row.zu-pin-off .zu-pin-grip{visibility:hidden}" +
      ".zu-settings .zu-pin-main{flex:1;min-width:0;display:flex;align-items:center;gap:8px}" +
      ".zu-settings .zu-pin-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}" +
      ".zu-settings .zu-pin-inst{font-weight:400;opacity:.75}" +
      ".zu-settings .zu-pin-state{flex:0 1 auto;min-width:0;white-space:nowrap;text-align:right}" +
      ".zu-settings .zu-pin-state .zu-qseg{font-variant-numeric:tabular-nums}" +
      ".zu-settings .zu-pin-actions{display:flex;gap:2px}" +
      ".zu-settings .zu-pin-actions button{background:none;border:0;padding:2px 4px;color:inherit;cursor:pointer;line-height:1}" +
      ".zu-settings .zu-pin-actions button:disabled{opacity:.35;cursor:default}" +
      ".zu-settings .zu-pin-empty{padding:8px 10px;border:1px dashed var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)));border-radius:8px;opacity:.85}" +
      ".zu-src-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;padding:10px 12px 11px;" +
      "border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)));border-radius:10px}" +
      ".zu-src-name{display:flex;align-items:center;gap:8px;flex:0 0 auto;font-weight:600}" +
      ".zu-src-status{flex:1 1 auto;min-width:0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size,14px) - 1px)}" +
      ".zu-src-feedback:empty{display:none}.zu-src-feedback{flex-basis:100%;min-height:1.35em;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size,14px) - 2px);overflow-wrap:anywhere}" +
      ".zu-feedback-error{color:var(--zu-ui-c-danger,var(--color-destructive,#d8482f))}" +
      ".zu-src-refresh{background:none;border:none;color:inherit;cursor:pointer;font-size:var(--ui-font-size,14px);line-height:1;padding:2px 4px}" +
      ".zu-src-refresh:disabled{opacity:.4;cursor:default}" +
      ".zu-src-refresh[aria-busy=true]{animation:zupulse 1s ease-in-out infinite;cursor:progress}" +
      ".zu-src-refresh:hover{color:var(--zu-ui-c-text,var(--color-foreground,#fafafa))}" +
      ".zu-src-fields{flex-basis:100%;display:flex;gap:8px;flex-wrap:wrap}" +
      ".zu-src-field{flex:1 1 220px;max-width:420px;min-width:0;background:var(--zu-ui-c-input,var(--color-input,rgba(0,0,0,.25)));border:1px solid var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));border-radius:6px;color:inherit;padding:4px 9px;font-family:var(--font-mono,monospace);font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      /* v102 预设模板：官方域变体一键填充 chip + 控制台取 Key 链接 */
      ".zu-src-presets{flex-basis:100%;display:flex;gap:6px;flex-wrap:wrap;align-items:center}" +
      ".zu-src-preset{background:none;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:999px;" +
      "color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.4;padding:1px 9px;cursor:pointer}" +
      ".zu-src-preset:hover{color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));border-color:var(--zu-ui-c-border-hover,var(--color-border-hover,rgba(255,255,255,.22)))}" +
      ".zu-src-preset.on{color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}" +
      ".zu-src-keyurl{background:none;border:0;color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.4;padding:2px 4px;cursor:pointer;white-space:nowrap}" +
      ".zu-src-keyurl:hover{text-decoration:underline}" +
      ".zu-src-signin{background:none;border:0;color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.4;padding:2px 4px;cursor:pointer;white-space:nowrap}" +
      ".zu-src-signin:hover{text-decoration:underline}" +
      /* v128 模型拉取：供应商行卡片 + body 级选择弹窗（.panel 同族变量配色，浅深主题随变量） */
      ".zu-mp-list{display:flex;flex-direction:column;gap:8px;padding:4px 0 0}" +
      ".zu-mp-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;padding:10px 12px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)));border-radius:10px}" +
      ".zu-mp-pick{width:100%;text-align:left;font:inherit;color:inherit;cursor:pointer}" +
      ".zu-mp-pick:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)))}" +
      ".zu-mp-sub{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      ".zu-mp-note{line-height:1.6;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));overflow-wrap:anywhere}" +
      /* v132 弹窗视格对齐宿主设置页（用户指令）：宿主令牌映射——容器=bg-input+border-input-border
       * rounded-lg、行=px-3 py-2+border-b 分隔、控件高 h-8、徽标=bg-surface+text-ui-xs/sm、
       * 正文=ui 字体（模型 id 才 mono），字号/间距全部跟随 --ui-font-size */
      ".zu-mp-ov{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:2147483647;display:flex;align-items:center;justify-content:center}" +
      ".zu-mp-modal{position:relative;display:flex;flex-direction:column;gap:10px;width:min(520px,calc(100vw - 48px));max-height:76vh;" +
      "background:rgba(19,22,30,.97);background:color-mix(in srgb,var(--zu-ui-c-surface,var(--color-card,#13161e)) 97%,transparent);" +
      "backdrop-filter:blur(18px) saturate(1.3);-webkit-backdrop-filter:blur(18px) saturate(1.3);" +
      "border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)));border-radius:12px;padding:16px;" +
      "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);" +
      "font-size:var(--ui-font-size,14px);line-height:1.55;color:var(--zu-ui-c-text,var(--color-foreground,#c6cdd9));" +
      "box-shadow:0 12px 32px rgba(0,0,0,.5)}" +
      ".zu-mp-head{display:flex;align-items:flex-start;gap:8px}" +
      ".zu-mp-title{flex:1;font-weight:600;color:var(--zu-ui-c-text,var(--color-foreground,#eef2f8));font-size:calc(var(--ui-font-size,14px) + 1px);overflow-wrap:anywhere}" +
      ".zu-mp-head2{display:flex;align-items:center;gap:8px;padding-right:28px}" +
      ".zu-mp-close{position:absolute;top:12px;right:12px;background:none;border:none;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:14px;line-height:1.4;cursor:pointer;padding:2px 6px}" +
      ".zu-mp-close:hover{color:var(--zu-ui-c-text,var(--color-foreground,#fafafa))}" +
      ".zu-mp-tools{display:flex;flex-wrap:wrap;gap:8px;align-items:center}" +
      ".zu-mp-search{flex:1 1 160px;min-width:0;height:32px;background:var(--zu-ui-c-input,var(--color-input,rgba(0,0,0,.3)));border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.14)));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));border-radius:8px;padding:0 12px;font:inherit;outline:none;transition:border-color .15s}" +
      ".zu-mp-search::placeholder{color:var(--zu-ui-c-text-faint,var(--color-foreground-subtlest,#6b7484))}" +
      ".zu-mp-search:focus{border-color:var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c7ff)))}" +
      ".zu-mp-quick{display:flex;gap:6px}" +
      ".zu-mp-quick button{font:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--color-secondary,rgba(255,255,255,.08));border:1px solid transparent;border-radius:8px;padding:0 10px;height:28px;cursor:pointer;white-space:nowrap;transition:background-color .15s}" +
      ".zu-mp-quick button:hover{background:var(--color-secondary-hover,rgba(255,255,255,.14))}" +
      ".zu-mp-items{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;background:var(--zu-ui-c-input,var(--color-input,rgba(0,0,0,.25)));border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.12)));border-radius:8px;scrollbar-width:thin}" +
      ".zu-mp-item{display:flex;align-items:center;gap:8px;padding:8px 12px;margin:0;cursor:pointer}" +
      ".zu-mp-item:not(:last-child){border-bottom:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.08)))}" +
      ".zu-mp-item:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.05)))}" +
      ".zu-mp-item input[type=checkbox]{accent-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));margin-top:0}" +
      ".zu-mp-id{flex:1;min-width:0;font-family:var(--font-mono,Consolas,Menlo,monospace);font-size:var(--ui-font-size,14px);color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));overflow-wrap:anywhere}" +
      ".zu-mp-meta{flex:0 0 auto;display:inline-flex;align-items:center;height:20px;padding:0 6px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:6px;background:var(--color-surface,rgba(255,255,255,.04));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-family:var(--font-mono,Consolas,Menlo,monospace);font-size:calc(var(--ui-font-size,14px) - 2px);white-space:nowrap}" +
      ".zu-mp-badge{flex:0 0 auto;display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:6px;font-size:calc(var(--ui-font-size,14px) - 3px);line-height:1;white-space:nowrap}" +
      ".zu-mp-badge.zu-mp-old{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));background:var(--color-surface,rgba(255,255,255,.03))}" +
      ".zu-mp-badge.zu-mp-new{color:#34D399;border:1px solid rgba(52,211,153,.45);background:rgba(52,211,153,.08)}" +   /* v132 新模型=emerald（HHQ 同源），浅色组换 700 档 */
      ".zu-mp-tst{flex:0 0 auto;position:relative;display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:6px;font-size:calc(var(--ui-font-size,14px) - 3px);line-height:1;white-space:nowrap}" +   /* v309 探测状态 chip（徽标前惰性插入，data-tip 承载原因） */
      ".zu-mp-tst.zu-mp-tst-run{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));border:1px dashed var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.25)));background:transparent}" +
      ".zu-mp-tst.zu-mp-tst-ok{color:#34D399;border:1px solid rgba(52,211,153,.45);background:rgba(52,211,153,.08)}" +
      ".zu-mp-tst.zu-mp-tst-fail{color:#f87171;border:1px solid rgba(248,113,113,.5);background:rgba(248,113,113,.1);cursor:help}" +
      /* v310 原因气泡：宿主内原生 title 不弹（v307 实证），data-tip 伪元素从 chip 左侧
       * 水平弹出、行内垂直居中——列表容器 overflow:auto 只在上下方向裁剪，左弹不越界 */
      ".zu-mp-tst[data-tip]:hover::after{content:attr(data-tip);position:absolute;top:50%;right:calc(100% + 8px);transform:translateY(-50%);z-index:80;max-width:340px;width:max-content;padding:7px 10px;border:1px solid var(--color-popover-border,var(--color-border,rgba(255,255,255,.14)));border-radius:8px;background:var(--zu-ui-c-surface-alt,var(--color-popover,#20242e));color:var(--color-popover-foreground,var(--color-foreground,#e9edf4));font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5;white-space:pre-line;overflow-wrap:anywhere;text-align:left;box-shadow:0 6px 18px rgba(0,0,0,.28);pointer-events:none}" +   /* v371：tip 含 URL/错误原文，pre-line 不断无空格长串，补 anywhere 防溢出气泡盒 */
      ".zu-mp-fix:empty{display:none}.zu-mp-fix{color:#34D399;overflow-wrap:anywhere;font-size:calc(var(--ui-font-size,14px) - 1px)}" +   /* v310 自动修复披露（绿=已写入，与 .zu-mp-err 红区并排） */
      ".zu-mp-warn:empty{display:none}.zu-mp-warn{color:#f5b944;overflow-wrap:anywhere;font-size:calc(var(--ui-font-size,14px) - 1px)}" +   /* v313 通道缺陷警告（琥珀=可用但有关键限制，档位色同额度黄） */
      ".zu-mp-bolt{width:18px;height:18px;flex:0 0 auto;color:#3B82F6}" +   /* 标题 ⚡（HHQ 同款蓝），浅色组换 600 档 */
      ".zu-mp-close-abs{position:absolute;top:12px;right:12px}" +
      ".zu-mp-host[aria-busy=true]{cursor:progress;opacity:.7}" +
      "@keyframes zumpspin{to{transform:rotate(360deg)}}" +
      ".zu-mp-host[aria-busy=true] svg{animation:zumpspin .9s linear infinite}" +
      ".zu-mp-err:empty{display:none}.zu-mp-err{color:var(--zu-ui-c-danger,var(--color-destructive,#d8482f));min-height:1.2em;overflow-wrap:anywhere;font-size:calc(var(--ui-font-size,14px) - 1px)}" +
      ".zu-mp-foot{display:flex;align-items:center;gap:10px;padding-top:2px}" +
      ".zu-mp-count{flex:1;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 1px)}" +
      ".zu-mp-actions{display:flex;gap:8px}" +
      ".zu-mp-actions button{font:inherit;font-size:var(--ui-font-size,14px);color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--color-secondary,rgba(255,255,255,.08));border:1px solid transparent;border-radius:8px;height:32px;padding:0 10px;cursor:pointer;transition:background-color .15s}" +
      ".zu-mp-actions button:hover{background:var(--color-secondary-hover,rgba(255,255,255,.14))}" +
      /* 确认钮=宿主原生 default variant 令牌（bg-primary/text-primary-foreground/hover:/80，h-8 px-2.5） */
      ".zu-mp-actions .zu-mp-ok{color:var(--zu-ui-c-on-primary,var(--color-primary-foreground,#fff));background:var(--zu-ui-c-primary,var(--color-primary,#3B82F6));padding:0 10px}" +
      ".zu-mp-actions .zu-mp-ok:hover{background:color-mix(in srgb,var(--zu-ui-c-primary,var(--color-primary,#3B82F6)) 80%,transparent)}" +
      ".zu-mp-actions button:disabled{opacity:.5;cursor:default}" +
      /* v132 浅色主题组：弹窗自带 .zu-light（openMpShell 按宿主 <html>.dark 同步，applyTheme 实时换装）——
       * 变量令牌随宿主翻转，此处只覆盖变量缺失的固定色 */
      ".zu-mp-ov.zu-light .zu-mp-modal{color:#1e293b;box-shadow:0 12px 32px rgba(0,0,0,.18)}" +
      ".zu-mp-ov.zu-light .zu-mp-title{color:#0f172a}" +
      ".zu-mp-ov.zu-light .zu-mp-sub,.zu-mp-ov.zu-light .zu-mp-count,.zu-mp-ov.zu-light .zu-mp-note{color:#64748b}" +
      ".zu-mp-ov.zu-light .zu-mp-search{background:#fff;border-color:#cbd5e1;color:#0f172a}" +
      ".zu-mp-ov.zu-light .zu-mp-search::placeholder{color:#94a3b8}" +
      ".zu-mp-ov.zu-light .zu-mp-quick button{color:#0f172a;background:#f1f5f9}" +
      ".zu-mp-ov.zu-light .zu-mp-quick button:hover{background:#e2e8f0}" +
      ".zu-mp-ov.zu-light .zu-mp-items{background:#fff;border-color:#e2e8f0}" +
      ".zu-mp-ov.zu-light .zu-mp-item:not(:last-child){border-bottom-color:#f1f5f9}" +
      ".zu-mp-ov.zu-light .zu-mp-item:hover{background:#f8fafc}" +
      ".zu-mp-ov.zu-light .zu-mp-id{color:#0f172a}" +
      ".zu-mp-ov.zu-light .zu-mp-meta{background:#f8fafc;border-color:#e2e8f0;color:#64748b}" +
      ".zu-mp-ov.zu-light .zu-mp-close{color:#64748b}.zu-mp-ov.zu-light .zu-mp-close:hover{color:#0f172a}" +
      ".zu-mp-ov.zu-light .zu-mp-badge.zu-mp-old{color:#94a3b8;border-color:#e2e8f0;background:#f1f5f9}" +
      ".zu-mp-ov.zu-light .zu-mp-badge.zu-mp-new{color:#059669;border-color:#6ee7b7;background:#ecfdf5}" +
      ".zu-mp-ov.zu-light .zu-mp-tst.zu-mp-tst-run{color:#64748b;border-color:#cbd5e1}" +
      ".zu-mp-ov.zu-light .zu-mp-tst.zu-mp-tst-ok{color:#059669;border-color:#6ee7b7;background:#ecfdf5}" +
      ".zu-mp-ov.zu-light .zu-mp-tst.zu-mp-tst-fail{color:#dc2626;border-color:#fca5a5;background:#fef2f2}" +
      ".zu-mp-ov.zu-light .zu-mp-tst[data-tip]:hover::after{background:#fff;color:#0f172a;border-color:#e2e8f0;box-shadow:0 6px 18px rgba(15,23,42,.12)}" +
      ".zu-mp-ov.zu-light .zu-mp-fix{color:#059669}" +
      ".zu-mp-ov.zu-light .zu-mp-warn{color:#b45309}" +
      ".zu-mp-ov.zu-light .zu-mp-actions button{color:#0f172a;background:#f1f5f9}" +
      ".zu-mp-ov.zu-light .zu-mp-actions button:hover{background:#e2e8f0}" +
      ".zu-mp-ov.zu-light .zu-mp-bolt{color:#2563EB}" +
      /* 子代理运行中呼吸灯 */
      "@keyframes zupulse{0%,100%{opacity:1}50%{opacity:.2}}" +
      ".dot{animation:zupulse 1.6s ease-in-out infinite;font-size:var(--ui-font-size,14px);line-height:1}" +
      /* 面板（v80 起 fixed 挂 body）：原 absolute 挂 bar、bottom:calc(100%+10px) 向上展开，
       * 但 in-card 形态下条长在输入卡片（overflow-hidden）内部，面板会被卡片裁掉——
       * 照 .tip/.zusage-exc 的 body+fixed 模式迁移，left/top 由 position*Panel 每帧按条矩形写。 */
      ".panel{position:fixed;background:rgba(19,22,30,.97);" +
      "background:color-mix(in srgb,var(--zu-ui-c-surface,var(--color-card,#13161e)) 96%,transparent);" +
      "backdrop-filter:blur(18px) saturate(1.3);-webkit-backdrop-filter:blur(18px) saturate(1.3);" +
      "border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)));border-radius:12px;padding:12px 14px;display:none;" +
      "flex-direction:column;gap:4px;" +
      "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);" +
      "font-size:calc(var(--ui-font-size,14px) - 1px);line-height:1.6;color:var(--zu-ui-c-text,var(--color-foreground,#c6cdd9));" +
      "box-shadow:inset 0 1px 0 rgba(255,255,255,.05),0 12px 32px rgba(0,0,0,.5),0 2px 8px rgba(0,0,0,.35);" +
      "min-width:280px;max-width:480px;max-height:72vh;overflow:auto;white-space:normal;z-index:2147483647;" +
      "scrollbar-width:thin;scrollbar-color:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14))) transparent}" +
      ".panel.open{display:flex}" +
      /* v259：宿主多视图顶部有 48px [app-region:drag] 标题栏拖拽条（app.asar 实证，新建任务页无条件）；
       * Electron 拖拽区按几何命中、穿透上层未显式标注 no-drag 的元素——面板 top:8px 时头部（✕ 关闭钮）
       * 正落在条内，真实点击被窗口拖拽吞掉（「点击关闭无效」）。与宿主自家浮层同款修法：
       * 浮层根显式 no-drag 把自身矩形从拖拽区减掉（面板/子代理浮层、tooltip、mp 与压缩全屏遮罩）。 */
      ".zusage-panel,.zu-more-panel,.tip,.zu-mp-ov,.zu-compact-dlg,.zu-rot-pk-dlg,.zu-pico-ov,.zu-qd-dlg,.zu-ud-dlg{-webkit-app-region:no-drag}" +
      /* v554：宠物库「添加宠物」弹窗（文档级单例 .zu-pet-lib-dlg）同款 no-drag，另起一条规则 */
      ".zu-pet-lib-dlg{-webkit-app-region:no-drag}" +
      /* P3（RaxBox Performance）：固定任务面板（执行追踪 .zu-trace-panel）同为文档级单例，no-drag 另起一条规则
       * （不并入上方联合规则锁；面板自身的布局样式随 05-perf-trace-panel-ui 分片走） */
      ".zu-trace-panel{-webkit-app-region:no-drag}" +
      /* v761：HUD 悬停镜头气泡（.zu-hud-lens）同款 no-drag 另起一条规则（不并入上方联合规则锁；
       * 气泡自身的布局样式随 05-perf-hud-ui 分片走——V4.5 起它不拦指针） */
      ".zu-hud-lens{-webkit-app-region:no-drag}" +
      /* v566：设置中心 V2 单例模态遮罩独立 no-drag，不扰动上方既有联合规则锁；无 backdrop-filter blur */
      ".zu-settings-backdrop{-webkit-app-region:no-drag;position:fixed;inset:0;display:none;z-index:var(--zu-ui-z-popover,2147483646);background:color-mix(in srgb,black 28%,transparent)}" +
      ".zu-settings-backdrop.zu-light{background:color-mix(in srgb,black 16%,transparent)}" +
      ".zu-settings-backdrop.open{display:block;animation:zuSetFadeIn var(--zu-ui-dur-fast,120ms) var(--zu-ui-ease,cubic-bezier(.2,0,0,1))}" +
      "@keyframes zuSetFadeIn{from{opacity:0}to{opacity:1}}" +
      "@keyframes zuSetPopIn{from{opacity:0;transform:translate(-50%,-50%) scale(.985)}to{opacity:1;transform:translate(-50%,-50%) scale(1)}}" +
      ".zu-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}" +
      ".panel::-webkit-scrollbar{width:8px}" +
      ".panel::-webkit-scrollbar-thumb{background:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:999px}" +
      ".panel label{display:flex;align-items:flex-start;gap:8px;cursor:pointer;padding:5px 8px;margin:0 -8px;" +
      "border-radius:8px;transition:background-color .12s ease-out}" +
      ".panel input[type=text]{width:110px;background:var(--zu-ui-c-input,var(--color-input,rgba(0,0,0,.3)));border:1px solid var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));" +
      "color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));border-radius:6px;padding:2px 7px;font:inherit;outline:none}" +
      ".panel input[type=text]:focus{border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));box-shadow:0 0 0 2px rgba(87,199,255,.15)}" +
      ".panel .hr{border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)));margin:5px 0}" +
      ".panel .cap{color:var(--zu-ui-c-text-faint,var(--color-foreground-subtlest,#6b7484));margin:4px 0 2px;font-size:calc(var(--ui-font-size,14px) - 2px);letter-spacing:.08em}" +
      ".panel .phead{font-weight:600;color:var(--zu-ui-c-text,var(--color-foreground,#eef2f8));font-size:calc(var(--ui-font-size,14px) + 2px);margin-bottom:7px;display:flex;align-items:center;gap:8px}" +
      ".panel .pver{color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));font-weight:400;font-size:calc(var(--ui-font-size,14px) - 2px);background:rgba(87,199,255,.12);background:color-mix(in srgb,var(--zu-ui-c-accent,var(--color-brand,#57c7ff)) 12%,transparent);border-radius:999px;padding:1px 8px}" +
      ".panel label em{font-style:normal;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#6f7989));display:block}" +
      ".panel input[type=checkbox]{accent-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));margin-top:3px}" +
      ".panel .pnote{line-height:1.6;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#6f7989));margin-top:3px}" +
      ".panel .zu-update-actions{display:flex;gap:8px;margin:5px 0}" +
      ".panel .zu-update-actions button{font:inherit;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px;padding:3px 10px;cursor:pointer}" +
      ".panel .zu-update-actions button:disabled{opacity:.5;cursor:default}" +
      /* v172 重启按钮：待重启时高亮；二次确认待命中强调色 */
      ".panel .zu-update-actions button[data-update=relaunch].zu-rr-armed{border-color:#ff6b57;color:#ff6b57}" +
      /* v208 已更新待重启提示条：与红点/armed 按钮同色系淡底强调 */
      ".panel .zu-upd-banner{margin:2px 0 5px;padding:5px 9px;border:1px solid rgba(255,107,87,.45);border-radius:6px;background:rgba(255,107,87,.12);color:#ff6b57;font-weight:600}" +
      ".panel .zu-upd-banner[hidden]{display:none}" +
      ".panel .zu-update-status{overflow-wrap:anywhere;white-space:pre-line}" +
      /* 更新进度（v89）：下载条按字节，安装条按校验/安装/同步三段推进；宿主安装器没有
       * 字节进度，用扫光动画表示仍在活动。主进程未推送 progress（旧版 updater）时整块隐藏。 */
      ".panel .zu-update-progress{display:flex;flex-direction:column;gap:6px;margin:6px 0 2px}" +
      ".panel .zu-update-progress[hidden]{display:none}" +
      ".panel .zu-progress-row{display:flex;align-items:center;gap:8px;font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#6f7989))}" +
      ".panel .zu-progress-label{flex:0 0 2.5em}" +
      ".panel .zu-progress-track{flex:1;height:6px;border-radius:999px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)));overflow:hidden}" +
      ".panel .zu-progress-fill{height:100%;width:0;border-radius:999px;background:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));transition:width .2s ease}" +
      ".panel .zu-progress-fill.active{background-image:linear-gradient(90deg,transparent 0,rgba(255,255,255,.4) 50%,transparent 100%);background-size:48px 100%;background-repeat:no-repeat;animation:zuProgressSweep 1.1s linear infinite}" +
      ".panel .zu-progress-value{flex:0 0 auto;min-width:3em;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}" +
      "@keyframes zuProgressSweep{from{background-position:-48px 0}to{background-position:calc(100% + 48px) 0}}" +
      /* v202 更新日志卡片：与更新卡片同款圆角边框；正文随设置内容区滚动，卡内不再开滚动条 */
      ".zu-settings .zu-notes-card{margin-top:12px;padding:12px 14px}" +
      ".zu-settings .zu-notes-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}" +
      ".zu-settings .zu-notes-title{font-weight:600;color:var(--zu-ui-c-text,var(--color-foreground,#eef2f8));font-size:calc(var(--ui-font-size,14px) + 1px)}" +
      ".zu-settings .zu-notes-badge{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));background:color-mix(in srgb,var(--zu-ui-c-accent,var(--color-brand,#57c7ff)) 12%,transparent);border-radius:999px;padding:1px 8px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".zu-settings .zu-notes-badge.zu-notes-warn{color:#d97706;background:color-mix(in srgb,#d97706 12%,transparent)}" +
      ".zu-settings .zu-notes-history-btn{margin-left:auto;font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px;padding:2px 10px;cursor:pointer}" +
      ".zu-settings .zu-notes-meta{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#6f7989));font-size:calc(var(--ui-font-size,14px) - 2px);margin-top:3px;overflow-wrap:anywhere}" +
      ".zu-settings .zu-notes-body{margin-top:8px;font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ui-c-text,var(--color-foreground,#c6cdd9));line-height:1.65;overflow-wrap:anywhere;min-width:0}" +
      ".zu-settings .zu-notes-body p{margin:4px 0}" +
      /* list-style 显式声明：宿主 Tailwind preflight 重置 ul/ol 为 none，命中注入元素致圆点消失（真机实报） */
      ".zu-settings .zu-notes-body ul{list-style:disc outside}.zu-settings .zu-notes-body ol{list-style:decimal outside}" +
      ".zu-settings .zu-notes-body ul,.zu-settings .zu-notes-body ol{margin:4px 0;padding-left:1.5em}" +
      ".zu-settings .zu-notes-body blockquote{margin:4px 0;padding:2px 10px;border-left:3px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5))}" +
      ".zu-settings .zu-notes-body pre{background:var(--zu-ui-c-input,var(--color-input,rgba(0,0,0,.25)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:8px;padding:8px 10px;overflow-x:auto;font-family:var(--font-mono,Consolas,Menlo,'Microsoft YaHei UI',monospace);font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      ".zu-settings .zu-notes-body code{font-family:var(--font-mono,Consolas,Menlo,'Microsoft YaHei UI',monospace);font-size:calc(var(--ui-font-size,14px) - 2px);background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)));border-radius:4px;padding:0 4px}" +
      ".zu-settings .zu-notes-body pre code{background:none;padding:0}" +
      ".zu-settings .zu-notes-body hr{border:0;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));margin:8px 0}" +
      ".zu-settings .zu-notes-h{font-weight:600;color:var(--zu-ui-c-text,var(--color-foreground,#eef2f8));margin:10px 0 4px;line-height:1.4}" +
      ".zu-settings .zu-notes-h1{font-size:calc(var(--ui-font-size,14px) + 2px)}" +
      ".zu-settings .zu-notes-h2{font-size:calc(var(--ui-font-size,14px) + 1px)}" +
      ".zu-settings .zu-notes-h3{font-size:var(--ui-font-size,14px)}" +
      ".zu-settings .zu-notes-lnk{background:none;border:0;padding:0;font:inherit;color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));text-decoration:underline;cursor:pointer;overflow-wrap:anywhere;text-align:left}" +
      ".zu-settings .zu-notes-attn{border:1px solid color-mix(in srgb,#d97706 45%,transparent);background:color-mix(in srgb,#d97706 8%,transparent);border-radius:8px;padding:6px 10px;margin:6px 0}" +
      ".zu-settings .zu-notes-more{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#6f7989));font-size:calc(var(--ui-font-size,14px) - 2px);margin-top:4px}" +
      ".zu-settings .zu-notes-foot{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:8px}" +
      ".zu-settings .zu-notes-foot button{font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px;padding:3px 10px;cursor:pointer}" +
      ".zu-settings .zu-notes-foot button:disabled{opacity:.5;cursor:default}" +
      ".zu-settings .zu-notes-link{border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));background:none}" +
      ".zu-settings .zu-notes-history{margin-top:8px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)));padding-top:6px;display:flex;flex-direction:column;gap:2px}" +
      ".zu-settings .zu-notes-hist-item{display:flex;align-items:baseline;gap:8px;width:100%;text-align:left;font:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ui-c-text,var(--color-foreground,#c6cdd9));background:none;border:0;border-radius:6px;padding:4px 6px;cursor:pointer}" +
      ".zu-settings .zu-notes-hist-item:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)))}" +
      ".zu-settings .zu-notes-hist-ver{flex:0 0 auto;font-family:var(--font-mono,Consolas,Menlo,'Microsoft YaHei UI',monospace);font-variant-numeric:tabular-nums}" +
      ".zu-settings .zu-notes-hist-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8d95a5))}" +
      ".zu-settings .zu-notes-hist-note{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#6f7989));font-size:calc(var(--ui-font-size,14px) - 2px);padding:2px 6px}" +
      /* v419 Markdown 升级：删除线/嵌套列表/任务清单/表格（面板作用域）。任务 checkbox
       * 显式恢复原生形态——对抗 .zu-settings input[type=checkbox] 全局开关自绘（28px 胶囊
       * +::before 圆点+disabled 半透明），正文清单语义是复选框不是设置开关 */
      ".zu-settings .zu-notes-body del{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#6f7989))}" +
      ".zu-settings .zu-notes-body ul ul,.zu-settings .zu-notes-body ol ol,.zu-settings .zu-notes-body ul ol,.zu-settings .zu-notes-body ol ul{margin:2px 0}" +
      ".zu-settings .zu-notes-body li input[type=checkbox]{appearance:auto;-webkit-appearance:auto;order:0;position:static;flex:0 0 auto;width:auto;height:auto;margin:0 5px 0 -1px;border:0;border-radius:0;background:none;opacity:1;vertical-align:-1px;accent-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}" +
      ".zu-settings .zu-notes-body li input[type=checkbox]::before{content:none}" +
      ".zu-settings .zu-notes-body table{border-collapse:collapse;margin:6px 0;max-width:100%;display:block;overflow-x:auto}" +
      ".zu-settings .zu-notes-body th,.zu-settings .zu-notes-body td{border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));padding:3px 8px}" +
      ".zu-settings .zu-notes-body th{font-weight:600;color:var(--zu-ui-c-text,var(--color-foreground,#eef2f8));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.05)))}" +
      /* v413 齿轮悬停更新日志卡：宿主 UpdateReleaseNotesTooltip 同款形态（384px、标题+日期行、正文内滚）。
       * .zu-notes-* 子元素规则是 .zu-settings 作用域的 tip 副本（不动既有行，避免扰动面板断言）；
       * 色值走 --color-tooltip-* 族变量随亮暗自适应，无需成套 .zu-light 字面覆盖。 */
      ".zusage-upd-note-tip .zu-un-head{flex:0 0 auto;padding:10px 14px 8px;border-bottom:1px solid var(--color-popover-border,var(--color-border,rgba(255,255,255,.14)))}" +
      ".zusage-upd-note-tip .zu-un-title{font-weight:600;font-size:calc(var(--ui-font-size,14px) + 1px);color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa))}" +
      ".zusage-upd-note-tip .zu-un-sub{margin-top:3px;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,rgba(250,250,250,.55)));overflow-wrap:anywhere}" +
      ".zusage-upd-note-tip .zu-un-body{flex:1 1 auto;min-height:0;overflow-y:auto;padding:10px 14px;font-size:calc(var(--ui-font-size,14px) - 1px);line-height:1.65;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));overflow-wrap:anywhere;scrollbar-width:thin}" +
      ".zusage-upd-note-tip .zu-un-note{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,rgba(250,250,250,.55)))}" +
      ".zusage-upd-note-tip .zu-un-body p{margin:4px 0}" +
      ".zusage-upd-note-tip .zu-un-body ul{list-style:disc outside}.zusage-upd-note-tip .zu-un-body ol{list-style:decimal outside}" +
      ".zusage-upd-note-tip .zu-un-body ul,.zusage-upd-note-tip .zu-un-body ol{margin:4px 0;padding-left:1.5em}" +
      ".zusage-upd-note-tip .zu-un-body blockquote{margin:4px 0;padding:2px 10px;border-left:3px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,rgba(250,250,250,.55)))}" +
      ".zusage-upd-note-tip .zu-un-body pre{background:var(--zu-ui-c-input,var(--color-input,rgba(0,0,0,.25)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:8px;padding:8px 10px;overflow-x:auto;font-family:var(--font-mono,Consolas,Menlo,'Microsoft YaHei UI',monospace);font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      ".zusage-upd-note-tip .zu-un-body code{font-family:var(--font-mono,Consolas,Menlo,'Microsoft YaHei UI',monospace);font-size:calc(var(--ui-font-size,14px) - 2px);background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)));border-radius:4px;padding:0 4px}" +
      ".zusage-upd-note-tip .zu-un-body pre code{background:none;padding:0}" +
      ".zusage-upd-note-tip .zu-un-body hr{border:0;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));margin:8px 0}" +
      ".zusage-upd-note-tip .zu-notes-h{font-weight:600;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));margin:10px 0 4px;line-height:1.4}" +
      ".zusage-upd-note-tip .zu-notes-h1{font-size:calc(var(--ui-font-size,14px) + 2px)}" +
      ".zusage-upd-note-tip .zu-notes-h2{font-size:calc(var(--ui-font-size,14px) + 1px)}" +
      ".zusage-upd-note-tip .zu-notes-h3{font-size:var(--ui-font-size,14px)}" +
      ".zusage-upd-note-tip .zu-notes-lnk{background:none;border:0;padding:0;font:inherit;color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));text-decoration:underline;cursor:pointer;overflow-wrap:anywhere;text-align:left}" +
      ".zusage-upd-note-tip .zu-notes-attn{border:1px solid color-mix(in srgb,#d97706 45%,transparent);background:color-mix(in srgb,#d97706 8%,transparent);border-radius:8px;padding:6px 10px;margin:6px 0}" +
      /* v419 Markdown 升级：删除线/嵌套列表/任务清单/表格（tip 作用域副本，色值走 --color-tooltip-* 族） */
      ".zusage-upd-note-tip .zu-un-body del{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,rgba(250,250,250,.55)))}" +
      ".zusage-upd-note-tip .zu-un-body ul ul,.zusage-upd-note-tip .zu-un-body ol ol,.zusage-upd-note-tip .zu-un-body ul ol,.zusage-upd-note-tip .zu-un-body ol ul{margin:2px 0}" +
      ".zusage-upd-note-tip .zu-un-body li input[type=checkbox]{margin:0 5px 0 -1px;vertical-align:-1px;accent-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}" +
      ".zusage-upd-note-tip .zu-un-body table{border-collapse:collapse;margin:6px 0;max-width:100%;display:block;overflow-x:auto}" +
      ".zusage-upd-note-tip .zu-un-body th,.zusage-upd-note-tip .zu-un-body td{border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));padding:3px 8px}" +
      ".zusage-upd-note-tip .zu-un-body th{font-weight:600;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.05)))}" +
      /* v566 状态条设置中心 V2：应用视口内独立居中响应式窗口（原 920×720；12-05 用户要求放大——
       * 现 1104×1036：宽 +20%，高 1036；specs/settings-center-v2.md §2.1 同步），
       * 显式关闭 backdrop-filter 并使用 z-popover（低于所有 z-modal 子弹窗），不修改通用 .panel 类。 */
      ".panel.zu-settings{--zu-set-px:24px;--zu-set-pt:40px;--zu-set-pb:40px;--zu-set-titlebar:0px;" +
      "--zu-set-top-safe:max(var(--zu-set-pt,40px),var(--zu-set-titlebar,0px));--zu-set-bottom-safe:var(--zu-set-pb,40px);" +
      "box-sizing:border-box;left:50%;top:calc(var(--zu-set-top-safe) + (100vh - var(--zu-set-top-safe) - var(--zu-set-bottom-safe)) / 2);" +
      "top:calc(var(--zu-set-top-safe) + (100dvh - var(--zu-set-top-safe) - var(--zu-set-bottom-safe)) / 2);" +
      "transform:translate(-50%,-50%);" +
      "width:min(1104px,max(0px,calc(100vw - var(--zu-set-px) * 2)));" +
      "height:min(1036px,max(0px,calc(100vh - var(--zu-set-top-safe) - var(--zu-set-bottom-safe))));" +
      "height:min(1036px,max(0px,calc(100dvh - var(--zu-set-top-safe) - var(--zu-set-bottom-safe))));" +
      "min-width:0;min-height:0;max-width:calc(100vw - var(--zu-set-px) * 2);" +
      "max-height:calc(100vh - var(--zu-set-top-safe) - var(--zu-set-bottom-safe));" +
      "max-height:calc(100dvh - var(--zu-set-top-safe) - var(--zu-set-bottom-safe));" +
      "z-index:var(--zu-ui-z-popover,2147483646);backdrop-filter:none;-webkit-backdrop-filter:none;" +
      "background:var(--zu-ui-c-surface,var(--color-card,#13161e));border-radius:12px;padding:0;gap:0;overflow:hidden;line-height:1.5}" +
      ".panel.zu-settings.open{animation:zuSetPopIn var(--zu-ui-dur-fast,120ms) var(--zu-ui-ease,cubic-bezier(.2,0,0,1))}" +
      "@media (max-width:719px){.panel.zu-settings{--zu-set-px:12px}}" +
      "@media (max-height:599px){.panel.zu-settings{--zu-set-pt:32px;--zu-set-pb:32px}}" +
      "@media (max-height:359px){.panel.zu-settings{--zu-set-pt:12px;--zu-set-pb:12px;--zu-set-top-safe:12px}.zu-settings .zu-settings-head,.zu-settings .zu-settings-foot{min-height:40px;padding-top:4px;padding-bottom:4px}}" +
      ".zu-settings .zu-settings-head{flex:0 0 auto;min-height:48px;box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:12px;" +
      "padding:8px 12px 8px 16px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)))}" +
      ".zu-settings .phead{margin:0;font-size:var(--ui-font-size,14px);font-weight:600;min-width:0;flex-wrap:wrap}" +
      ".zu-settings .zu-settings-close{position:relative;flex:0 0 auto;min-width:36px;min-height:36px;display:inline-flex;align-items:center;justify-content:center;background:none;border:0;font:inherit;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));" +
      "padding:0;border-radius:8px;cursor:pointer}" +
      /* v223→v566：36×36 基础命中区并保留 ::after 扩展，保证标题栏拖拽区边缘点击稳定命中 */
      ".zu-settings .zu-settings-close::after{content:\"\";position:absolute;inset:-4px;border-radius:10px}" +
      ".zu-settings .zu-settings-close:hover::after{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)))}" +
      ".zu-settings .zu-settings-close:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)))}" +
      /* 分区布局（v100→v566）：左栏三档响应式分组导航（208 / 180 / 52px）+ 右侧唯一常用滚动区 */
      ".zu-settings .zu-settings-layout{flex:1;min-height:0;min-width:0;display:flex}" +
      ".zu-settings .zu-settings-nav{box-sizing:border-box;flex:0 0 auto;width:208px;min-height:0;overflow-y:auto;padding:8px 8px 12px;scrollbar-width:thin;" +
      "scrollbar-color:var(--zu-ui-c-text-faint,var(--color-foreground-subtlest,#6b7484)) transparent;border-right:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)))}" +
      ".zu-settings .zu-settings-nav::-webkit-scrollbar{width:8px}" +
      ".zu-settings .zu-settings-nav::-webkit-scrollbar-thumb{background:var(--zu-ui-c-text-faint,var(--color-foreground-subtlest,#6b7484));border:2px solid transparent;background-clip:padding-box;border-radius:999px}" +
      ".zu-settings .zu-settings-navgroup+.zu-settings-navgroup{margin-top:16px}" +
      ".zu-settings .zu-navcap{padding:0 10px 5px;font-size:calc(var(--ui-font-size,14px) - 2px);font-weight:500;letter-spacing:0;" +
      "color:var(--color-remote-foreground-muted,#8d95a5)}" +
      /* 导航项：ZCode 侧栏同款 32px 行 + 12px 圆角 + surface-hover 激活底；图标恒为前景色 */
      ".zu-settings .zu-navitem{display:flex;align-items:center;gap:8px;width:100%;height:32px;padding:0 10px;border:0;border-radius:12px;" +
      "background:none;font:inherit;font-size:var(--ui-font-size,14px);line-height:1.4;text-align:left;cursor:pointer;position:relative;" +
      "color:var(--color-remote-foreground-muted,#8d95a5);transition:background-color .12s ease-out,color .12s ease-out}" +
      /* v172 「插件更新」导航红点：与齿轮红点同待办、同 ack */
      ".zu-settings .zu-nav-dot{position:absolute;top:5px;right:7px;width:6px;height:6px;border-radius:50%;background:#ff6b57;display:none}" +
      ".zu-settings .zu-navitem:hover,.zu-settings .zu-navitem[aria-current]{background:var(--color-surface-hover,rgba(255,255,255,.08));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
      ".zu-settings .zu-navitem[aria-current]{box-shadow:none;font-weight:500}" +
      ".zu-settings .zu-navitem:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c8ff)))!important;outline-offset:2px}" +
      ".zu-settings .zu-nav-ic{flex:0 0 16px;display:inline-flex;align-items:center;justify-content:center;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
      ".zu-settings .zu-nav-ic svg{width:16px;height:16px;display:block}" +
      ".zu-settings .zu-nav-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      /* 三档导航断点（v566）：>=760px 为 208px，540..759px 为 180px 紧凑，<540px 为 52px 图标轨道 */
      ".zu-settings.zu-nav-compact .zu-settings-nav{width:180px}" +
      ".zu-settings.zu-nav-icons .zu-settings-nav{width:52px;padding:8px 6px 12px}" +
      ".zu-settings.zu-nav-icons .zu-navitem{justify-content:center;padding:0}" +
      ".zu-settings.zu-nav-icons .zu-nav-label,.zu-settings.zu-nav-icons .zu-navcap{" +
      "position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}" +
      ".zu-settings .zu-settings-body{flex:1;min-width:0;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;scrollbar-gutter:stable;" +
      "padding:16px clamp(16px,2vw,24px) 20px;scrollbar-width:thin;scrollbar-color:var(--zu-ui-c-text-faint,var(--color-foreground-subtlest,#6b7484)) transparent}" +
      ".zu-settings .zu-settings-section{width:min(100%,960px);margin:0 auto}" +
      ".zu-settings .zu-settings-card{width:100%}" +
      ".zu-settings .zu-settings-section[data-sec=enhance-provider]{width:min(100%,880px)}.zu-settings .zu-ep{--ep-gap:16px;width:100%;display:grid;gap:var(--ep-gap);min-width:0;font-family:var(--font-sans,system-ui,sans-serif)}.zu-settings .zu-ep,.zu-settings .zu-ep *{box-sizing:border-box}.zu-settings .zu-ep [hidden]{display:none!important}" +
      ".zu-settings .zu-ep-note,.zu-settings .zu-ep small{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));line-height:1.5;margin:0;font-size:calc(var(--ui-font-size,14px) - 2px)}.zu-settings .zu-ep-note{margin-bottom:8px}" +
      ".zu-settings .zu-ep-custom,.zu-settings .zu-ep-host-panel,.zu-settings .zu-ep-manual-panel{display:grid;gap:12px;min-width:0}.zu-settings .zu-ep-field{display:flex;flex-direction:column;align-items:stretch;gap:8px;padding:0;margin:0;font-weight:500;min-width:0}" +
      ".zu-settings .zu-ep-field input,.zu-settings .zu-ep-field select,.zu-settings .zu-ep-search{width:100%;min-width:0;min-height:36px;margin:0;padding:7px 12px;border:1px solid var(--zu-ui-c-border,var(--color-border,#666));border-radius:7px;background-color:var(--zu-ui-c-input,var(--color-input,transparent));color:var(--zu-ui-c-text,var(--color-foreground,inherit));font:inherit;font-size:calc(var(--ui-font-size,14px) - 1px)}" +
      ".zu-settings .zu-ep-field input:hover,.zu-settings .zu-ep-field input:focus,.zu-settings .zu-ep-field select:hover,.zu-settings .zu-ep-field select:focus,.zu-settings .zu-ep-search:hover,.zu-settings .zu-ep-search:focus,.zu-settings .zu-ep-field input:-webkit-autofill,.zu-settings .zu-ep-field input:-webkit-autofill:hover,.zu-settings .zu-ep-field input:-webkit-autofill:focus{-webkit-text-fill-color:var(--zu-ui-c-text,var(--color-foreground,inherit));background-color:var(--zu-ui-c-input,var(--color-input,transparent))!important;box-shadow:inset 0 0 0 1000px var(--zu-ui-c-input,var(--color-input,transparent))}" +
      ".zu-settings .zu-ep-field select{appearance:none;-webkit-appearance:none;padding-right:40px;background-image:linear-gradient(45deg,transparent 50%,var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#999)) 50%),linear-gradient(135deg,var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#999)) 50%,transparent 50%);background-size:5px 5px,5px 5px;background-position:calc(100% - 23px) 50%,calc(100% - 18px) 50%;background-repeat:no-repeat}" +
      ".zu-settings .zu-ep-box,.zu-settings .zu-ep-host-panel,.zu-settings .zu-ep-manual-panel{padding:14px;border:1px solid var(--zu-ui-c-border,var(--color-border,#666));border-radius:9px;background:var(--zu-ui-c-surface,var(--color-card,transparent))}" +
      ".zu-settings .zu-ep-row,.zu-settings .zu-ep-footer{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.zu-settings .zu-ep-footer{position:sticky;bottom:-20px;z-index:2;border-top:1px solid var(--zu-ui-c-border,var(--color-border,#666));padding:12px clamp(16px,2vw,28px) 14px;margin:8px calc(clamp(16px,2vw,28px) * -1) -20px;background:var(--zu-ui-c-surface,var(--color-card,#13161e));box-shadow:0 -10px 14px -12px rgba(0,0,0,.45)}.zu-settings .zu-ep-footer .zu-ep-status{flex:1;min-width:120px;overflow-wrap:anywhere}" +
      ".zu-settings .zu-ac-card,.zu-settings .zu-cm-wrap{margin:12px 0;container:zu-compact-settings / inline-size;overflow-wrap:anywhere}" +
      ".zu-settings .zu-cm-head{padding:12px 14px 0}.zu-settings .zu-cm-wrap>.pnote{padding:2px 14px 8px;font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      ".zu-settings .zu-cm-wrap .zu-cm-fetch{margin-left:auto;max-width:100%;white-space:normal;overflow-wrap:anywhere}.zu-settings .zu-cm-fetch:disabled{opacity:.5;cursor:default}" +
      ".zu-settings .zu-cm-wrap>label{align-items:center}.zu-settings .zu-cm-wrap>label>select{order:2;width:56%;max-width:420px}" +
      "@container zu-compact-settings (max-width:460px){.zu-settings .zu-cm-wrap>label,.zu-settings .zu-ac-card>label:has(>.zu-ac-pair){flex-direction:column;align-items:stretch;gap:6px}.zu-settings .zu-cm-wrap>label>select,.zu-settings .zu-ac-card .zu-ac-pair{width:100%;max-width:none}.zu-settings .zu-ac-pair .zu-ac-value{flex:1}}" +
      ".zu-settings .zu-ep button,.zu-settings .zu-cm-fetch{font:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);cursor:pointer;border-radius:7px;min-height:36px;padding:6px 12px;white-space:nowrap}.zu-settings .zu-ep-secondary{border:1px solid var(--zu-ui-c-border,var(--color-border,#666));background:transparent;color:inherit}.zu-settings .zu-ep-primary{border:1px solid var(--zu-ui-c-primary,var(--color-primary,var(--color-brand,#888)));background:var(--zu-ui-c-primary,var(--color-primary,var(--color-brand,#888)));color:var(--zu-ui-c-on-primary,var(--color-primary-foreground,#111))}" +
      ".zu-settings .zu-ep button:hover:not(:disabled){filter:brightness(1.08)}.zu-settings .zu-ep button:disabled{opacity:.5;cursor:default}.zu-settings .zu-ep-host-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:8px;max-height:260px;overflow:auto}.zu-settings .zu-ep-host-grid button{text-align:left;min-width:0;border:1px solid var(--zu-ui-c-border,var(--color-border,#666));background:transparent;color:inherit;white-space:normal;overflow-wrap:anywhere;padding:10px 12px;display:grid;gap:4px}.zu-settings .zu-ep-host-grid button[aria-pressed=true]{border-color:var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-border,#888)));background:var(--color-secondary,var(--color-card,transparent))}" +
      ".zu-settings .zu-ep-model-row{position:relative;display:flex;align-items:stretch;gap:8px;min-width:0}.zu-settings .zu-ep-model-inputwrap{position:relative;flex:1;min-width:0}.zu-settings .zu-ep-model-inputwrap input{display:block;width:100%;min-width:0}.zu-settings .zu-ep-model-row button{flex:0 0 auto}.zu-settings .zu-ep-host-status:empty,.zu-settings .zu-ep-model-status:empty{display:none}.zu-settings .zu-ep-model-status{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));overflow-wrap:anywhere}.zu-settings .zu-ep-test-status.zu-ep-test-err{color:var(--color-error,#e5534b)}.zu-settings .zu-ep-model-list{position:absolute;top:calc(100% + 4px);left:0;right:0;z-index:3;display:flex;flex-direction:column;gap:2px;max-height:246px;overflow-y:auto;overscroll-behavior:contain;padding:4px;border:1px solid var(--zu-ui-c-border,var(--color-border,#666));border-radius:8px;background:var(--zu-ui-c-surface,var(--color-card,#1d1d1d));box-shadow:var(--zu-ui-sh-panel,0 10px 30px rgba(0,0,0,.35));scrollbar-width:thin}.zu-settings .zu-ep-model-list[hidden]{display:none}.zu-settings .zu-ep-model-list::-webkit-scrollbar{width:8px}.zu-settings .zu-ep-model-list::-webkit-scrollbar-thumb{background:var(--zu-ui-c-text-faint,var(--color-foreground-subtlest,#6b7484));border-radius:999px}.zu-settings .zu-ep-model-row .zu-ep-model-item{display:block;width:100%;min-height:0;flex:0 0 auto;margin:0;padding:6px 9px;border:0;border-radius:6px;background:none;color:var(--zu-ui-c-text,var(--color-foreground,#fff));font:inherit;font-size:var(--ui-font-size,14px);text-align:left;white-space:normal;overflow-wrap:anywhere;cursor:pointer;filter:none}.zu-settings .zu-ep-model-row .zu-ep-model-item[hidden]{display:none}.zu-settings .zu-ep-model-row .zu-ep-model-item:hover,.zu-settings .zu-ep-model-row .zu-ep-model-item.zu-ep-model-cur{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)))}" +
      /* v724 贴底翻转形态：与基础规则同特异性，靠后置生效（规则顺序即优先级，勿前移） */
      ".zu-settings .zu-ep-model-list--up{top:auto;bottom:calc(100% + 4px)}" +
      ".zu-settings .zu-ep-allow{display:flex;align-items:flex-start;gap:10px;padding:0;margin:0}.zu-settings .zu-ep-allow>input{order:0;flex:0 0 28px;margin:2px 0 0}.zu-settings .zu-ep-allow span{flex:1;min-width:0;display:grid;gap:4px}.zu-settings .zu-ep-allow em{font-style:normal;font-weight:400;max-width:none;width:100%;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));line-height:1.5;font-size:calc(var(--ui-font-size,14px) - 2px)}.zu-settings .zu-ep-warning{padding:8px 10px;border:1px solid var(--zu-ui-c-warning,var(--color-warning,#b99445));border-radius:6px;color:var(--zu-ui-c-warning,var(--color-warning,#d3a84c));font-size:calc(var(--ui-font-size,14px) - 2px)}.zu-settings .zu-ep-remove{border:0;background:transparent;color:inherit}.zu-settings .zu-ep-hosts{min-height:32px;padding:4px 10px}.zu-settings .zu-ep select:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#888)));outline-offset:2px}" +
      /* v521 会话上下文卡（prompt-enhance.md（git 历史）「会话上下文」）：子控件网格随流换行，
       * 长供应商名/协议/域名 overflow-wrap 不横向溢出；对话框直挂 body，类不落 .zu-settings 作用域。 */
      ".zu-settings .zu-ec-body{display:grid;gap:14px;min-width:0;margin-top:2px;padding:12px 14px}" +
      ".zu-settings .zu-ec-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:12px;min-width:0}" +
      ".zu-settings .zu-mascot-heading{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:0 0 8px}.zu-settings .zu-mascot-heading .cap{margin:0}.zu-settings .zu-mascot-heading .zu-mascot-guide{margin-left:auto;max-width:100%}" +
      ".zu-settings .zu-mascot-roster-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(108px,1fr));gap:8px;margin-bottom:10px}" +
      ".zu-settings .zu-mascot-card{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:10px 8px;border-radius:var(--zu-ui-r-lg,var(--radius-lg,0.5rem));border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));cursor:pointer;font:inherit}" +
      ".zu-settings .zu-mascot-card[aria-pressed=\"true\"]{border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636))}" +
      ".zu-settings .zu-mascot-card-title{display:flex;align-items:center;gap:6px;font-weight:600;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));white-space:nowrap}" +
      ".zu-settings .zu-mascot-dot{width:8px;height:8px;border-radius:3px;flex:0 0 auto}" +
      ".zu-settings .zu-mascot-pill{padding:2px 10px;border-radius:999px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zu-settings .zu-mascot-card[aria-pressed=\"true\"] .zu-mascot-pill{border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));background:var(--zu-ui-c-surface-alt,var(--color-popover,#2b2b2b))}" +
      ".zu-settings .zu-mascot-presets{display:grid;grid-template-columns:repeat(auto-fit,minmax(108px,1fr));gap:8px}" +
      ".zu-settings .zu-mascot-preset-btn{padding:6px 8px;border-radius:999px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));cursor:pointer;white-space:nowrap}" +
      ".zu-settings .zu-mascot-preset-btn[aria-pressed=\"true\"]{border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636));font-weight:600}" +
      ".zu-settings .zu-mascot-preview-stage{position:relative;height:96px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--zu-ui-r-lg,var(--radius-lg,0.5rem));background:var(--zu-ui-c-surface-alt,var(--color-popover,#2b2b2b));overflow:hidden;margin:0 12px 10px}" +
      ".zu-settings .zu-mascot-pose-grid{display:flex;flex-wrap:wrap;gap:8px;padding:0 12px 12px}" +
      ".zu-settings .zu-mascot-pose-btn{padding:6px 12px;border-radius:var(--zu-ui-r-md,var(--radius-md,0.375rem));border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));cursor:pointer}" +
      ".zu-settings .zu-mascot-pose-btn[aria-pressed=\"true\"]{border-color:var(--zu-ui-c-primary,var(--color-primary,#fff));background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636))}" +
      /* v554 宠物库（05-pet-library-ui）：「我的宠物」卡（06 静态骨架回填）+「添加宠物」文档级单例弹框。
       * 全部颜色/字号/层级/阴影走 Token；遮罩复用 .zu-ud-dlg 同款 color-mix + --zu-ui-c-bg 语义 Token。 */
      ".zu-settings .zu-pet-card{margin:0 0 12px;padding:12px;display:flex;flex-direction:column;gap:10px}.zu-settings .zu-pet-builtin{display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--zu-ui-c-accent,var(--color-brand,#57c8ff));border-radius:8px}.zu-settings .zu-pet-builtin[hidden]{display:none}.zu-settings .zu-pet-builtin-text{flex:1 1 auto;min-width:0}.zu-settings .zu-pet-builtin-name{font-weight:600}.zu-settings .zu-pet-builtin-x{flex:0 0 auto}" +
      ".zu-settings .zu-pet-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}" +
      ".zu-settings .zu-pet-title{font-weight:600;font-size:var(--zu-ui-fs-base,calc(var(--ui-font-size,14px) + 0px))}" +
      ".zu-settings .zu-pet-count{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));overflow-wrap:anywhere}" +
      ".zu-settings .zu-pet-status{color:var(--zu-ui-c-warning,var(--color-warning,#ff8a30));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));min-height:1em;overflow-wrap:anywhere}" +
      ".zu-settings .zu-pet-add{margin-left:auto;display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:999px;border:1px solid transparent;background:var(--zu-ui-c-primary,var(--color-primary,#fff));color:var(--zu-ui-c-on-primary,var(--color-primary-foreground,#111));font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));cursor:pointer;white-space:nowrap}" +
      ".zu-settings .zu-pet-list{display:flex;flex-direction:column;gap:8px}" +
      ".zu-settings .zu-pet-item{display:flex;align-items:center;gap:10px;padding:8px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--zu-ui-r-lg,var(--radius-lg,0.5rem));background:var(--zu-ui-c-surface-alt,var(--color-popover,#2b2b2b))}" +
      ".zu-settings .zu-pet-item[data-enabled=\"1\"]{border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636))}" +
      ".zu-settings .zu-pet-thumb{width:36px;height:39px;flex:0 0 auto;image-rendering:pixelated}" +
      ".zu-settings .zu-pet-meta{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}" +
      ".zu-settings .zu-pet-name{font-weight:600;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));overflow-wrap:anywhere}" +
      ".zu-settings .zu-pet-sub{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));overflow-wrap:anywhere}" +
      ".zu-settings .zu-pet-act,.zu-settings .zu-pet-seg-btn,.zu-settings .zu-pet-reset{padding:4px 10px;border-radius:999px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit;font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));cursor:pointer;white-space:nowrap}" +
      ".zu-settings .zu-pet-act[aria-pressed=\"true\"]{border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636));font-weight:600}" +
      ".zu-settings .zu-pet-act.zu-pet-danger{color:var(--zu-ui-c-danger,var(--color-destructive,#ff5c77));border-color:var(--zu-ui-c-danger,var(--color-destructive,#ff5c77))}" +
      ".zu-settings .zu-pet-seg{display:inline-flex;gap:6px;flex-wrap:wrap}" +
      ".zu-settings .zu-pet-seg-btn[aria-pressed=\"true\"]{border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636));font-weight:600}" +
      ".zu-settings .zu-pet-ctl{display:flex;flex-direction:column;gap:8px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));padding-top:10px}" +
      ".zu-settings .zu-pet-ctl-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px))}" +
      ".zu-settings .zu-pet-ctl-row>span:first-child{flex:0 0 auto;min-width:60px}" +
      ".zu-settings .zu-pet-range{flex:1 1 110px;min-width:0;accent-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}" +
      ".zu-settings .zu-pet-val{flex:0 0 auto;min-width:52px;text-align:right;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px))}" +
      ".zu-settings .zu-pet-reset{align-self:flex-start}" +
      ".zu-settings .zu-pet-empty,.zu-settings .zu-pet-note{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));overflow-wrap:anywhere}" +
      ".zu-pet-lib-dlg{position:fixed;inset:0;z-index:var(--zu-ui-z-modal,2147483647);display:none;align-items:center;justify-content:center;padding:16px;background:color-mix(in srgb,var(--zu-ui-c-bg,var(--color-background,#111)) 45%,transparent);font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:var(--ui-font-size,14px);color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));-webkit-app-region:no-drag}" +
      ".zu-pet-lib-card{width:min(420px,calc(100vw - 24px));max-height:min(560px,calc(100vh - 32px));display:flex;flex-direction:column;gap:10px;box-sizing:border-box;padding:14px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--zu-ui-r-xl,var(--radius-xl,0.75rem));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));box-shadow:var(--zu-ui-sh-panel,inset 0 1px 0 rgba(255,255,255,.05),0 4px 14px rgba(0,0,0,.38))}" +
      ".zu-pet-lib-head{display:flex;align-items:center;gap:8px}" +
      ".zu-pet-lib-title{font-weight:600;font-size:var(--zu-ui-fs-lg,calc(var(--ui-font-size,14px) + 2px))}" +
      ".zu-pet-lib-x{margin-left:auto;width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--zu-ui-r-md,var(--radius-md,0.375rem));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));cursor:pointer}" +
      ".zu-pet-lib-links{display:flex;gap:8px;flex-wrap:wrap}" +
      ".zu-pet-lib-link,.zu-pet-lib-btn{display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:var(--zu-ui-r-md,var(--radius-md,0.375rem));border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));cursor:pointer;white-space:nowrap}" +
      ".zu-pet-lib-btn:disabled{opacity:.5;cursor:default}" +
      ".zu-pet-lib-btn:focus-visible,.zu-pet-lib-link:focus-visible,.zu-pet-lib-x:focus-visible,.zu-pet-lib-tab:focus-visible{outline:1px solid var(--zu-ui-c-focus,var(--color-input-border-focused,#57c8ff));outline-offset:1px}" +
      ".zu-pet-lib-btn.zu-pet-primary{background:var(--zu-ui-c-primary,var(--color-primary,#fff));color:var(--zu-ui-c-on-primary,var(--color-primary-foreground,#111));border-color:transparent}" +
      ".zu-pet-lib-tabs{display:flex;gap:6px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a))}" +
      ".zu-pet-lib-tab{padding:6px 12px;border:none;border-bottom:2px solid transparent;background:none;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));cursor:pointer}" +
      ".zu-pet-lib-tab[aria-selected=\"true\"]{color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));border-bottom-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));font-weight:600}" +
      ".zu-pet-lib-pane{display:flex;flex-direction:column;gap:10px}" +
      ".zu-pet-lib-inputrow{display:flex;gap:8px;align-items:center}" +
      ".zu-pet-lib-in{flex:1 1 auto;min-width:0;padding:7px 10px;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.14)));border-radius:var(--zu-ui-r-md,var(--radius-md,0.375rem));background:var(--zu-ui-c-input,var(--color-input,rgba(255,255,255,.12)));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit}" +
      ".zu-pet-lib-in:focus{outline:1px solid var(--zu-ui-c-focus,var(--color-input-border-focused,#57c8ff));outline-offset:1px}" +
      ".zu-pet-lib-status,.zu-pet-lib-hint,.zu-pet-lib-note,.zu-pet-lib-sub{min-height:1em;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));overflow-wrap:anywhere}" +
      ".zu-pet-lib-status.zu-pet-ok{color:var(--zu-ui-c-success,var(--color-success,#40bd83))}" +
      ".zu-pet-lib-status.zu-pet-err{color:var(--zu-ui-c-danger,var(--color-destructive,#ff5c77))}" +
      ".zu-pet-lib-plan{display:flex;flex-direction:column;gap:8px;min-height:0;overflow:auto}" +
      ".zu-pet-lib-kv{display:flex;gap:10px;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px))}" +
      ".zu-pet-lib-kv b{flex:0 0 64px;font-weight:500;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zu-pet-lib-kv span{min-width:0;overflow-wrap:anywhere}" +
      ".zu-pet-lib-warn{color:var(--zu-ui-c-warning,var(--color-warning,#ff8a30));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));overflow-wrap:anywhere}" +
      ".zu-pet-lib-errbox{color:var(--zu-ui-c-danger,var(--color-destructive,#ff5c77));font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));overflow-wrap:anywhere}" +
      ".zu-pet-lib-okbox{color:var(--zu-ui-c-success,var(--color-success,#40bd83));font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px))}" +
      ".zu-pet-lib-enrow{display:inline-flex;align-items:center;gap:6px;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));cursor:pointer}" +
      ".zu-pet-lib-provbtns{display:flex;gap:8px;flex-wrap:wrap}" +
      ".zu-pet-lib-prog{height:6px;border-radius:999px;background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636));overflow:hidden}" +
      ".zu-pet-lib-bar{height:100%;width:0;background:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));transition:width var(--zu-ui-dur-base,180ms) linear}" +
      ".zu-pet-lib-bar.zu-pet-indet{width:40%;animation:zuPetIndet 1.2s ease-in-out infinite}" +
      "@keyframes zuPetIndet{from{margin-left:-40%}to{margin-left:100%}}" +
      ".zu-pet-lib-foot{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}" +
      "@media (max-width:480px){.zu-pet-lib-card{padding:10px;gap:8px}.zu-pet-lib-foot .zu-pet-lib-btn{flex:1 1 auto}}" +
      /* v574 Pet 3.0 三 Tab 设置中心：Tab 条/搜索筛选分页/紧凑经典卡
       * （容器查询列数）/单宠预览行/互动设置行；右键菜单与轻对话框是 body 级根（.zu-pet3-menu/
       * .zu-pet3-dlg），九处登记（ZU_UI_ROOTS/启动自清/isOwnOverlay/OWN_LAYER_SEL/tip 外点豁免/
       * inModal 豁免/性能观测/规格浮层表）由主 Agent 按 roles/B-integration.md 执行，JS 侧已带内联
       * no-drag 兜底。颜色/字号/字族/层级一律 Token 包装；颜色字面量只在 var 回退位（棘轮豁免位）。 */
      ".zu-settings .zu-pet3-tabs{display:flex;gap:6px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));margin:0 0 10px}" +
      ".zu-settings .zu-pet3-tab{padding:6px 12px;border:none;border-bottom:2px solid transparent;background:none;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));cursor:pointer}" +
      ".zu-settings .zu-pet3-tab[aria-selected=\"true\"]{color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));border-bottom-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));font-weight:600}" +
      ".zu-settings .zu-pet3-tab:focus-visible{outline:1px solid var(--zu-ui-c-focus,var(--color-input-border-focused,#57c8ff));outline-offset:1px}" +
      ".zu-settings .zu-pet3-pane{min-width:0}.zu-settings .zu-pet3-pane[hidden]{display:none}" +
      ".zu-settings .zu-pet3-petcard{container-type:inline-size;container-name:zu-pet3card}" +
      /* v613 窄卡（容器查询 zu-pet3card ≤520px，G01-A08）：头部改两行网格——标题与「添加宠物」同行、
       * 计数独占第二行；内置横幅 order 移到列表之后、过滤空态/分页/空态/本机说明之前。
       * 修前 en+125%+342px 内容宽+横幅在场时头部换行三次（+63px）加横幅三行（+102px），
       * 首个素材行 bottom 640 超出正文底 572。宽卡布局与锚点类名不变；只动布局，无新颜色/字号。 */
      "@container zu-pet3card (max-width:520px){" +
      ".zu-settings .zu-pet-head{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:\"title add\" \"count count\";align-items:center;column-gap:8px;row-gap:2px}" +
      ".zu-settings .zu-pet-title{grid-area:title}.zu-settings .zu-pet-count{grid-area:count;min-width:0}.zu-settings .zu-pet-add{grid-area:add}" +
      ".zu-settings .zu-pet-builtin{order:1}" +
      ".zu-settings .zu-pet3-filtered-empty,.zu-settings .zu-pet3-pager,.zu-settings .zu-pet-empty,.zu-settings .zu-pet-note{order:2}}" +
      ".zu-settings .zu-pet3-toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px}" +
      ".zu-settings .zu-pet3-search{flex:1 1 160px;min-width:0;padding:6px 10px;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.14)));border-radius:var(--zu-ui-r-md,var(--radius-md,0.375rem));background:var(--zu-ui-c-input,var(--color-input,rgba(255,255,255,.12)));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit}" +
      ".zu-settings .zu-pet3-search:focus{outline:1px solid var(--zu-ui-c-focus,var(--color-input-border-focused,#57c8ff));outline-offset:1px}" +
      ".zu-settings .zu-pet3-filter{flex:0 0 auto;max-width:180px;padding:5px 8px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--zu-ui-r-md,var(--radius-md,0.375rem));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit}" +
      ".zu-settings .zu-pet3-listmode{container-type:inline-size}.zu-settings .zu-pet3-listmode .zu-pet-item{min-height:46px;padding:5px 8px;gap:8px}" +
      ".zu-settings .zu-pet3-listmode .zu-pet-thumb{width:32px;height:35px}" +
      ".zu-settings .zu-pet3-listmode .zu-pet-name,.zu-settings .zu-pet3-listmode .zu-pet-sub{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-settings .zu-pet3-listmode .zu-pet-danger{display:none}" +
      ".zu-settings .zu-pet3-more{flex:0 0 auto;min-width:30px;min-height:30px;padding:2px 8px;border-radius:999px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit;cursor:pointer}" +
      ".zu-settings .zu-pet3-star{flex:0 0 auto;color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px))}.zu-settings .zu-pet3-star[hidden]{display:none}" +
      ".zu-settings .zu-pet3-filtered-empty{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px))}" +
      ".zu-settings .zu-pet3-pager{display:flex;align-items:center;gap:8px;justify-content:center}.zu-settings .zu-pet3-pager[hidden]{display:none}" +
      ".zu-settings .zu-pet3-pg-prev,.zu-settings .zu-pet3-pg-next{min-width:30px;min-height:30px;padding:2px 10px;border-radius:999px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit;cursor:pointer}" +
      ".zu-settings .zu-pet3-pg-prev:disabled,.zu-settings .zu-pet3-pg-next:disabled{opacity:.5;cursor:default}" +
      ".zu-settings .zu-pet3-pageinfo{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px))}" +
      /* 管理列表 ≥680px 两列、<680px 一列（范围查询） */
      "@container (min-width:680px){.zu-settings .zu-pet3-listmode{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}}" +
      ".zu-settings .zu-pet3-classic-head{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;margin-bottom:8px}" +
      ".zu-settings .zu-pet3-actor-total{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px))}" +
      ".zu-settings .zu-pet3-classic-card{container-type:inline-size;container-name:zu-pet3classic;margin:0 0 12px;padding:12px}" +
      ".zu-settings .zu-pet3-classic-grid{grid-template-columns:1fr;gap:6px;margin-bottom:10px;padding:0}" +
      ".zu-settings .zu-pet3-classic{flex-direction:row;justify-content:flex-start;gap:8px;padding:5px 10px;min-height:36px;text-align:left}" +
      ".zu-settings .zu-pet3-classic .zu-mascot-card-title{flex:1 1 auto;min-width:0}" +
      ".zu-settings .zu-pet3-classic .zu-pet3-cname{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".zu-settings .zu-pet3-classic .zu-mascot-pill{flex:0 0 auto}" +
      /* 经典伙伴列数：≥900px 6 列 / 540–899 3 列 / 320–539 2 列 / <320 1 列（无 5+1） */
      "@container (min-width:320px){.zu-settings .zu-pet3-classic-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}" +
      "@container (min-width:540px){.zu-settings .zu-pet3-classic-grid{grid-template-columns:repeat(3,minmax(0,1fr))}}" +
      "@container (min-width:900px){.zu-settings .zu-pet3-classic-grid{grid-template-columns:repeat(6,minmax(0,1fr))}}" +
      /* 预览 pane：舞台基础高 128–160（覆盖上方 96px 旧值，同特异性源序后者胜）；solo 静态框与 fixture 行 */
      ".zu-settings .zu-mascot-preview-stage{height:140px}" +
      ".zu-settings .zu-pet3-prevrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 12px 8px}" +
      ".zu-settings .zu-pet3-prevlab,.zu-settings .zu-pet3-fixlab{display:inline-flex;align-items:center;gap:6px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));white-space:nowrap}" +
      ".zu-settings .zu-pet3-solo-sel,.zu-settings .zu-pet3-bubble-sel{max-width:260px;padding:5px 8px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--zu-ui-r-md,var(--radius-md,0.375rem));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit}" +
      ".zu-settings .zu-pet3-simnote{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));overflow-wrap:anywhere}" +
      ".zu-settings .zu-pet3-quota-range{flex:1 1 140px;min-width:0;accent-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}" +
      ".zu-settings .zu-pet3-sleep-btn,.zu-settings .zu-pet3-bubble-play,.zu-settings .zu-pet3-quota-clear{padding:4px 10px;border-radius:999px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit;font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));cursor:pointer;white-space:nowrap}" +
      ".zu-settings .zu-pet3-sleep-btn:disabled,.zu-settings .zu-pet3-bubble-play:disabled,.zu-settings .zu-pet3-quota-clear:disabled,.zu-settings .zu-pet3-quota-range:disabled,.zu-settings .zu-pet3-bubble-sel:disabled,.zu-settings .zu-pet3-notify-test:disabled,.zu-settings .zu-pet3-env-query:disabled{opacity:.5;cursor:default}" +
      ".zu-settings .zu-pet3-solostatic{position:absolute;left:12px;bottom:8px;display:flex;align-items:flex-end;gap:8px;pointer-events:none}" +
      ".zu-settings .zu-pet3-solocv{image-rendering:pixelated}" +
      ".zu-settings .zu-pet3-solo-note{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px))}" +
      ".zu-settings .zu-pet3-cat{display:flex;flex-wrap:wrap;gap:6px;align-items:center;flex:1 1 100%;padding:2px 0}" +
      ".zu-settings .zu-pet3-catname{flex:0 0 52px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px))}" +
      /* 互动设置 pane：宽区（容器 ≥680px）双列、窄区单列；低频子项 details 折叠 */
      ".zu-settings .zu-pet3-paneset{container-type:inline-size;container-name:zu-pet3set}" +
      ".zu-settings .zu-pet3-scard{margin:0 0 12px;padding:12px;display:flex;flex-direction:column;gap:10px}" +
      ".zu-settings .zu-pet3-sec{display:flex;align-items:baseline;gap:8px}" +
      ".zu-settings .zu-pet3-rows{border-top:0;padding-top:0}" +
      "@container (min-width:680px){.zu-settings .zu-pet3-rows{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 16px;align-items:start}}" +
      ".zu-settings .zu-pet3-row{display:flex;align-items:flex-start;gap:8px;padding:4px 0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));cursor:pointer}" +
      ".zu-settings .zu-pet3-row>input[type=checkbox],.zu-settings .zu-pet3-row>select,.zu-settings .zu-pet3-row>input[type=range]{flex:0 0 auto}" +
      ".zu-settings .zu-pet3-row>select{max-width:200px;padding:4px 8px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--zu-ui-r-md,var(--radius-md,0.375rem));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit}" +
      ".zu-settings .zu-pet3-row>select.zu-pet3-modelsel{max-width:min(100%,280px)}" +
      ".zu-settings .zu-pet3-row>input[type=range]{flex:1 1 90px;min-width:0;accent-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}" +
      ".zu-settings .zu-pet3-row span{flex:1 1 auto;min-width:0;display:grid;gap:2px}" +
      ".zu-settings .zu-pet3-row em{font-style:normal;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));overflow-wrap:anywhere}" +
      /* v592 行为配置数值滑块的实时读数（标题行内，tabular 数字） */
      ".zu-settings .zu-pet3-row span.zu-pet3-t{display:block;min-width:0}" +
      ".zu-settings .zu-pet3-val{font-weight:600;font-variant-numeric:tabular-nums;color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));margin-right:4px}" +
      ".zu-settings .zu-pet3-det{border-top:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));padding-top:8px}" +
      ".zu-settings .zu-pet3-det summary{cursor:pointer;padding:4px 0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px))}" +
      ".zu-settings .zu-pet3-detbody{display:flex;flex-direction:column;gap:2px;padding:4px 0 8px;min-width:0}" +
      ".zu-settings .zu-pet3-inline{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:4px 0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));min-width:0}" +
      ".zu-settings .zu-pet3-inline select{max-width:180px;padding:4px 8px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--zu-ui-r-md,var(--radius-md,0.375rem));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit}" +
      ".zu-settings .zu-pet3-notify-test,.zu-settings .zu-pet3-env-query{padding:4px 10px;border-radius:999px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit;font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));cursor:pointer;white-space:nowrap}" +
      ".zu-settings .zu-pet3-hint,.zu-settings .zu-pet3-notify-status,.zu-settings .zu-pet3-env-status,.zu-settings .zu-pet3-chat-status{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));overflow-wrap:anywhere}.zu-settings .zu-pet3-hint[hidden]{display:none}" +
      /* v594 天气隐私面板（05-pet-env-ui 挂在 .zu-pet3-env-host 里的 .zu-pet3-env）：此前只有回退行有样式，完整面板按浏览器
         缺省渲染——「查询」「取消」粘成一串小字、候选地点挤在一行、查完看不到天气。行式布局 + 药丸按钮，Token 包装写法同上。 */
      ".zu-settings .zu-pet3-env{display:flex;flex-direction:column;gap:2px;min-width:0;padding:6px 0 2px}" +
      ".zu-settings .zu-pet3-env-head{font-weight:600;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5))}" +
      ".zu-settings .zu-pet3-env-note{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));line-height:1.5;overflow-wrap:anywhere}" +
      ".zu-settings .zu-pet3-env-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;padding:4px 0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px))}" +
      ".zu-settings label.zu-pet3-env-row{cursor:pointer}" +
      ".zu-settings .zu-pet3-env-row>input{flex:0 0 auto;margin:0}" +
      ".zu-settings .zu-pet3-env-cityrow>input[type=text]{flex:1 1 160px;min-width:0;min-height:30px;margin:0;padding:5px 10px;border:1px solid var(--zu-ui-c-border,var(--color-border,#666));border-radius:var(--zu-ui-r-md,var(--radius-md,0.375rem));background-color:var(--zu-ui-c-input,var(--color-input,transparent));color:var(--zu-ui-c-text,var(--color-foreground,inherit));font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px))}" +
      ".zu-settings .zu-pet3-env-btn{padding:4px 12px;border-radius:999px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit;font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));cursor:pointer;white-space:nowrap}" +
      ".zu-settings .zu-pet3-env-btn:disabled{opacity:.5;cursor:default}" +
      ".zu-settings .zu-pet3-env>.zu-pet3-env-btn{align-self:flex-start}" +
      ".zu-settings .zu-pet3-env-cands{display:flex;flex-wrap:wrap;gap:6px;padding:4px 0}" +
      ".zu-settings .zu-pet3-env-cands:empty{display:none}" +
      ".zu-settings .zu-pet3-env-cands-title{flex:1 1 100%;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px))}" +
      ".zu-settings .zu-pet3-env-cand{padding:4px 10px;border-radius:999px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:transparent;color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit;font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));cursor:pointer;white-space:nowrap}" +
      ".zu-settings .zu-pet3-env-view{display:flex;flex-direction:column;gap:2px;padding:6px 0 2px}" +
      ".zu-settings .zu-pet3-env-view:empty{display:none}" +
      ".zu-settings .zu-pet3-env-view-title{font-weight:600;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));overflow-wrap:anywhere}" +
      ".zu-settings .zu-pet3-env-view-line{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));overflow-wrap:anywhere}" +
      ".zu-settings .zu-pet3-env-attr{padding-top:4px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px))}" +
      ".zu-settings .zu-pet3-env .zu-pet3-env-status{padding:2px 0}" +
      /* v591「发送测试通知」临时让位：面板与遮罩只隐藏不可见，保持打开态（分区/Tab/滚动不动），摘类即原样回来 */
      ".zu-settings.zu-pet3-peek,.zu-settings-backdrop.zu-pet3-peek{visibility:hidden}" +
      /* 右键菜单（body 级单例根 .zu-pet3-menu）：标题+副标题、单一滚动区、disabled+reason、子菜单 flyout */
      ".zu-pet3-menu{position:fixed;z-index:var(--zu-ui-z-modal,2147483647);display:flex;flex-direction:column;min-width:180px;max-width:320px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--zu-ui-r-lg,var(--radius-lg,0.5rem));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));box-shadow:var(--zu-ui-sh-panel,inset 0 1px 0 rgba(255,255,255,.05),0 4px 14px rgba(0,0,0,.38));font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:var(--ui-font-size,14px);-webkit-app-region:no-drag}" +
      ".zu-pet3-menu-head{display:flex;flex-direction:column;gap:2px;padding:8px 12px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a))}" +
      ".zu-pet3-menu-title{font-weight:600;overflow-wrap:anywhere}" +
      ".zu-pet3-menu-sub{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));overflow-wrap:anywhere}" +
      /* 滚动条只在滚动时显示（v590）：空闲滑块/轨道透明，.zu-pet3-scrolling
       * 由 05-pet-menu-ui 在 scroll 时加在滚动区上；只写标准属性，不写 ::-webkit-scrollbar（会把 macOS 悬浮滚动条变成常驻占位条） */
      ".zu-pet3-menu-list{display:flex;flex-direction:column;gap:1px;padding:4px;max-height:min(320px,calc(100vh - 64px));overflow:auto;scrollbar-width:thin;scrollbar-color:transparent transparent}" +
      ".zu-pet3-scrolling{scrollbar-color:var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.45))) transparent}" +
      ".zu-pet3-menu-item{display:flex;align-items:center;gap:8px;padding:6px 10px;border:none;border-radius:var(--zu-ui-r-md,var(--radius-md,0.375rem));background:transparent;color:inherit;font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));text-align:left;cursor:pointer;white-space:nowrap}" +
      ".zu-pet3-menu-item:hover,.zu-pet3-menu-item:focus-visible{background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636));outline:none}" +
      ".zu-pet3-menu-item[aria-disabled=\"true\"]{opacity:.45;cursor:default}.zu-pet3-menu-item[aria-disabled=\"true\"]:hover{background:transparent}" +
      ".zu-pet3-menu-item.zu-pet3-danger{color:var(--zu-ui-c-danger,var(--color-destructive,#ff5c77))}" +
      ".zu-pet3-menu-item.zu-pet3-haschild::after{content:\"›\";margin-left:auto;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zu-pet3-menu-sep{height:1px;margin:4px 8px;background:var(--zu-ui-c-border,var(--color-border,#ffffff1a))}" +
      ".zu-pet3-sub{position:fixed;z-index:var(--zu-ui-z-modal,2147483647);display:flex;flex-direction:column;gap:1px;padding:4px;min-width:150px;max-width:280px;max-height:min(280px,calc(100vh - 64px));overflow:auto;scrollbar-width:thin;scrollbar-color:transparent transparent;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--zu-ui-r-lg,var(--radius-lg,0.5rem));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));box-shadow:var(--zu-ui-sh-panel,inset 0 1px 0 rgba(255,255,255,.05),0 4px 14px rgba(0,0,0,.38));font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:var(--ui-font-size,14px);-webkit-app-region:no-drag}" +
      /* 轻对话框（详情/人设/睡姿，body 级单例根 .zu-pet3-dlg） */
      ".zu-pet3-dlg{position:fixed;inset:0;z-index:var(--zu-ui-z-modal,2147483647);display:flex;align-items:center;justify-content:center;padding:16px;background:color-mix(in srgb,var(--zu-ui-c-bg,var(--color-background,#111)) 45%,transparent);font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:var(--ui-font-size,14px);color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));-webkit-app-region:no-drag}" +
      ".zu-pet3-dlgcard{width:min(380px,calc(100vw - 24px));max-height:min(520px,calc(100vh - 32px));display:flex;flex-direction:column;gap:10px;box-sizing:border-box;padding:14px;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--zu-ui-r-xl,var(--radius-xl,0.75rem));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));box-shadow:var(--zu-ui-sh-panel,inset 0 1px 0 rgba(255,255,255,.05),0 4px 14px rgba(0,0,0,.38));overflow:auto}" +
      ".zu-pet3-dlghead{display:flex;align-items:center;gap:8px}" +
      ".zu-pet3-dlgx{margin-left:auto;width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--zu-ui-r-md,var(--radius-md,0.375rem));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));cursor:pointer}" +
      ".zu-pet3-dlgnote{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));overflow-wrap:anywhere}" +
      ".zu-pet3-dlgta{min-height:90px;resize:vertical;padding:8px 10px;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.14)));border-radius:var(--zu-ui-r-md,var(--radius-md,0.375rem));background:var(--zu-ui-c-input,var(--color-input,rgba(255,255,255,.12)));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit}" +
      ".zu-pet3-dlgfoot{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}" +
      ".zu-pet3-dlgbtn{padding:6px 12px;border-radius:var(--zu-ui-r-md,var(--radius-md,0.375rem));border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));font:inherit;cursor:pointer}" +
      ".zu-pet3-dlgbtn.zu-pet3-primary{background:var(--zu-ui-c-primary,var(--color-primary,#fff));color:var(--zu-ui-c-on-primary,var(--color-primary-foreground,#111));border-color:transparent}" +
      /* 宠物聊天浮窗（body 级单例根 .zu-pet3-chat）：与 body 级浮层组同权的 no-drag（分片自带内联兜底，这里是登记面的对称） */
      ".zu-pet3-chat,.zu-pet3-chat *{-webkit-app-region:no-drag}" +
      ".zu-enhance.zu-enote{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,rgba(255,255,255,.55)))}" +
      ".zusage-enhance-tip .zu-eh-head{padding:14px 18px 6px;display:flex;flex-direction:column;gap:3px}" +
      ".zusage-enhance-tip .zu-eh-head-row{display:flex;align-items:center;gap:8px}.zusage-enhance-tip .zu-eh-head-row .zu-eh-total{margin-left:auto}" +
      ".zusage-enhance-tip .zu-eh-title{display:inline-flex;align-items:center;gap:8px;font-weight:700;font-size:calc(var(--ui-font-size,14px) + 4px);min-width:0}.zusage-enhance-tip .zu-eh-title svg{flex:0 0 auto}" +
      /* v371：相位文案可含上游错误原文（长 URL/服务端消息），nowrap 无裁切曾撑破头部——补收缩+省略号 */
      ".zusage-enhance-tip .zu-eh-phase{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 1px);font-weight:400;margin-left:8px;white-space:nowrap;min-width:0;overflow:hidden;text-overflow:ellipsis}.zusage-enhance-tip .zu-eh-total{flex:0 0 auto;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 2px);margin-left:auto;font-variant-numeric:tabular-nums;white-space:nowrap}" +
      ".zusage-enhance-tip .zu-eh-scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;padding:6px 18px;display:grid;gap:12px}" +
      ".zusage-enhance-tip .zu-eh-card{min-width:0;border:1px solid var(--zu-ui-c-border,var(--color-border,#555));border-radius:10px;padding:12px 14px;display:grid;gap:8px;background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.03)))}" +
      ".zusage-enhance-tip .zu-eh-pm{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:nowrap}" +
      ".zusage-enhance-tip .zu-eh-ico{display:inline-flex;flex:0 0 auto}.zusage-enhance-tip .zu-eh-ico svg{display:block}" +
      ".zusage-enhance-tip .zu-eh-lab-k{display:inline-flex;align-items:center;gap:4px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 1px);white-space:nowrap;flex:0 0 auto}" +
      ".zusage-enhance-tip .zu-eh-lab-k svg{flex:0 0 auto}" +
      ".zusage-enhance-tip .zu-eh-pm-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;font-size:calc(var(--ui-font-size,14px))}" +
      ".zusage-enhance-tip .zu-eh-sep{flex:0 0 auto;width:1px;height:16px;background:var(--zu-ui-c-border,var(--color-border,#555));margin:0 4px}" +
      ".zusage-enhance-tip .zu-eh-text{display:flex;align-items:flex-start;gap:0;min-width:0;font-size:calc(var(--ui-font-size,14px) - 1px);line-height:1.55}.zusage-enhance-tip .zu-eh-text>.zu-eh-lab-k{flex:0 0 auto}.zusage-enhance-tip .zu-eh-text>.zu-eh-body{flex:1;min-width:0}" +
      ".zusage-enhance-tip .zu-eh-body{min-width:0;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:anywhere;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
      ".zusage-enhance-tip .zu-eh-text-enh .zu-eh-body{background:rgba(255,180,60,.08);border-radius:4px;padding:2px 6px}" +
      ".zusage-enhance-tip .zu-eh-lab-enh{color:var(--zu-ui-c-warning,var(--color-warning,#d3a84c))}" +
      ".zusage-enhance-tip .zu-eh-stats{display:flex;align-items:center;flex-wrap:wrap;gap:6px 0;font-variant-numeric:tabular-nums;font-size:calc(var(--ui-font-size,14px) - 2px);min-width:0}" +
      ".zusage-enhance-tip .zu-eh-stat{display:inline-flex;align-items:center;gap:4px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));white-space:nowrap}.zusage-enhance-tip .zu-eh-stat+.zu-eh-stat{margin-left:12px;padding-left:12px;border-left:1px solid var(--zu-ui-c-border,var(--color-border,#555))}" +
      ".zusage-enhance-tip .zu-eh-footer{border-top:1px solid var(--zu-ui-c-border,var(--color-border,#555));padding:10px 18px;display:flex;align-items:center;gap:8px}.zusage-enhance-tip .zu-eh-footer .zu-eh-clear{margin-left:auto}" +
      ".zusage-enhance-tip .zu-eh-act{display:inline-flex;align-items:center;gap:6px;background:transparent;border:0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font:inherit;font-size:calc(var(--ui-font-size,14px));padding:4px 6px;cursor:pointer}.zusage-enhance-tip .zu-eh-act:hover{color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
      ".zusage-enhance-tip .zu-eh-act svg{flex:0 0 auto}" +
      ".zusage-enhance-tip .zu-eh-clear:hover{color:var(--color-error,#e5534b)}" +
      ".zusage-enhance-tip .zu-eh-empty{padding:30px 18px;display:flex;flex-direction:column;align-items:center;gap:10px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));text-align:center}.zusage-enhance-tip .zu-eh-empty svg{opacity:.6}" +
      ".zusage-enhance-tip .zu-eh-arrow{width:0;height:0;border-left:10px solid transparent;border-right:10px solid transparent;border-top:8px solid var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#1a1d24));margin:0 auto;margin-bottom:-1px}" +
      ".zusage-enhance-tip.zu-eh-flip .zu-eh-arrow{order:-1;border-top-width:0;border-bottom:8px solid var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#1a1d24));margin:-1px auto 0}" +
      ".zusage-enhance-tip .zu-eh-retry{margin-top:4px}" +
      ".zusage-enhance-tip .zu-eh-savehint{padding:6px 18px;color:var(--zu-ui-c-warning,var(--color-warning,#d3a84c));font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      /* v762（issue #879）：关闭钮 + 稳定壳层。头/尾/关闭钮是稳定节点，只有内容区随数据局部更新；
       * 关闭钮恒在（加载/空/错误/增强中/警告各态都可用），长相位文案靠标题可收缩省略，不挤关闭钮。 */
      ".zusage-enhance-tip .zu-eh-head-row .zu-eh-title{flex:1 1 auto;min-width:0}" +
      ".zusage-enhance-tip .zu-eh-phase:empty,.zusage-enhance-tip .zu-eh-total:empty,.zusage-enhance-tip .zu-eh-keep:empty{display:none}" +
      ".zusage-enhance-tip .zu-eh-x{flex:0 0 auto;width:28px;height:28px;margin:-4px -8px -4px 0;padding:0;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:6px;background:transparent;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));cursor:pointer}" +
      ".zusage-enhance-tip .zu-eh-x:hover{background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.08)));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
      ".zusage-enhance-tip .zu-eh-x:focus-visible{outline:2px solid var(--zu-ui-c-primary,var(--color-primary,var(--color-brand,#888)));outline-offset:2px}" +
      ".zusage-enhance-tip .zu-eh-x svg{flex:0 0 auto;display:block}" +
      /* 壳层内容区：类名不能叫 .zu-eh-body——那是卡片正文的两行截断类（display:-webkit-box），同名会同特异性覆盖 */
      ".zusage-enhance-tip .zu-eh-main{flex:1 1 auto;min-height:0;min-width:0;display:flex;flex-direction:column}" +
      ".zusage-enhance-tip .zu-eh-keep{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.4}" +
      /* 查看全部历史浮层：高度随内容自适应（数据少时紧凑、多时表区独立滚动），容器查询按面板实际宽度响应 */
      ".zusage-enhance-full{position:fixed;width:min(1200px,calc(100vw - 32px));height:auto;min-height:60vh;max-height:min(85vh,760px);max-height:min(85dvh,760px);flex-direction:column;overflow:hidden;padding:0;z-index:2147483647;container-type:inline-size}" +
      ".zusage-enhance-full .zu-eh-full-head{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 12px 12px 16px;min-height:56px;box-sizing:border-box;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,#666))}" +
      ".zusage-enhance-full .zu-eh-head-l,.zusage-enhance-full .zu-eh-head-r{display:flex;align-items:center;gap:10px;min-width:0}" +
      ".zusage-enhance-full .zu-eh-title{display:inline-flex;align-items:center;gap:8px;font-weight:600;font-size:calc(var(--ui-font-size,14px) + 3px);white-space:nowrap}" +
      ".zusage-enhance-full .zu-eh-total{flex:0 0 auto;padding:2px 10px;border-radius:999px;background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.06)));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 2px);font-variant-numeric:tabular-nums;white-space:nowrap}" +
      ".zusage-enhance-full .zu-eh-clear,.zusage-enhance-full .zu-eh-cfg{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border:1px solid var(--zu-ui-c-border,var(--color-border,#555));border-radius:6px;background:transparent;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);cursor:pointer;white-space:nowrap}.zusage-enhance-full .zu-eh-clear:hover{color:var(--color-error,#e5534b);border-color:var(--color-error,#e5534b)}.zusage-enhance-full .zu-eh-cfg:hover{color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));border-color:var(--zu-ui-c-border,var(--color-border,#666))}" +
      ".zusage-enhance-full .zu-eh-close{width:32px;height:32px;margin-right:-8px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:6px;background:transparent;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));cursor:pointer}.zusage-enhance-full .zu-eh-close:hover{background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.08)));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
      ".zusage-enhance-full .zu-eh-full-filter{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:10px 16px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,#555))}" +
      ".zusage-enhance-full .zu-eh-searchbox{flex:1 1 240px;min-width:200px;display:flex;align-items:center;gap:8px;height:34px;padding:0 10px;background:var(--zu-ui-c-input,var(--color-input,transparent));border:1px solid var(--zu-ui-c-border,var(--color-border,#666));border-radius:6px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}.zusage-enhance-full .zu-eh-searchbox:focus-within{border-color:var(--zu-ui-c-primary,var(--color-primary,var(--color-brand,#888)))}.zusage-enhance-full .zu-eh-searchbox svg{flex:0 0 auto}" +
      ".zusage-enhance-full .zu-eh-search{flex:1 1 auto;min-width:0;height:100%;padding:0;border:0;outline:none;background:transparent;color:var(--zu-ui-c-text,var(--color-foreground,inherit));font:inherit;font-size:calc(var(--ui-font-size,14px) - 1px)}" +
      /* 自绘下拉箭头：原生 select 箭头贴右缘且各端不一致，appearance:none + 固定位背景统一（右距 10px 与文字左距 8px 视觉对称） */
      ".zusage-enhance-full .zu-eh-filter{margin-left:0;min-width:0;height:34px;padding:0 30px 0 10px;background:var(--zu-ui-c-input,var(--color-input,transparent)) url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%239aa3b2' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\") no-repeat right 10px center;border:1px solid var(--zu-ui-c-border,var(--color-border,#666));border-radius:6px;color:var(--zu-ui-c-text,var(--color-foreground,inherit));font:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);cursor:pointer;appearance:none;-webkit-appearance:none}.zusage-enhance-full .zu-eh-filter:focus{outline:none;border-color:var(--zu-ui-c-primary,var(--color-primary,var(--color-brand,#888)))}" +
      ".zusage-enhance-full .zu-eh-f-src{width:112px}.zusage-enhance-full .zu-eh-f-prov{width:150px}.zusage-enhance-full .zu-eh-f-model{width:140px}.zusage-enhance-full .zu-eh-f-time{width:118px}" +
      ".zusage-enhance-full .zu-eh-table-wrap{flex:0 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden}" +
      ".zusage-enhance-full .zu-eh-table{width:100%;table-layout:fixed;border-collapse:collapse}" +
      ".zusage-enhance-full .zu-eh-tr-head{background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.04)))}" +
      ".zusage-enhance-full .zu-eh-tr-head th{position:sticky;top:0;z-index:1;background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#171717));box-shadow:0 1px 0 var(--zu-ui-c-border,var(--color-border,#555))}" +
      ".zusage-enhance-full .zu-eh-th{text-align:left;padding:7px 8px;font-weight:600;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));white-space:nowrap;user-select:none;overflow:hidden;text-overflow:ellipsis}" +
      ".zusage-enhance-full .zu-eh-th[data-sort]{cursor:pointer}.zusage-enhance-full .zu-eh-th[data-sort]:hover{color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
      ".zusage-enhance-full .zu-eh-th svg{vertical-align:-1px;display:inline-block}" +
      ".zusage-enhance-full .zu-eh-row{cursor:pointer}.zusage-enhance-full .zu-eh-row:hover{background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.06)))}" +
      ".zusage-enhance-full .zu-eh-row.zu-eh-open{background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.04)))}" +
      ".zusage-enhance-full .zu-eh-td{padding:8px;font-size:calc(var(--ui-font-size,14px) - 2px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:middle;line-height:28px}" +
      ".zusage-enhance-full .zu-eh-td-num{text-align:right;font-variant-numeric:tabular-nums}" +
      ".zusage-enhance-full .zu-eh-td-chev{padding-left:10px;padding-right:0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zusage-enhance-full .zu-eh-td-ops{text-align:right;padding-right:10px;white-space:nowrap}" +
      ".zusage-enhance-full .zu-eh-prov-sep{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zusage-enhance-full .zu-eh-row-copy,.zusage-enhance-full .zu-eh-row-del{background:transparent;border:0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));cursor:pointer;padding:3px;margin-left:2px;border-radius:4px}.zusage-enhance-full .zu-eh-row-copy:hover,.zusage-enhance-full .zu-eh-row-del:hover{color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}.zusage-enhance-full .zu-eh-row-del:hover{color:var(--color-error,#e5534b)}" +
      ".zusage-enhance-full .zu-eh-detail-row>td{padding:2px 16px 12px}" +
      ".zusage-enhance-full .zu-eh-detail{display:grid;grid-template-columns:minmax(0,.85fr) minmax(0,1.5fr) minmax(0,1.5fr);gap:16px;min-width:0;background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.03)));border:1px solid var(--zu-ui-c-border,var(--color-border,#555));border-radius:8px;padding:12px 14px}" +
      ".zusage-enhance-full .zu-eh-d-meta{display:grid;grid-template-columns:auto minmax(0,1fr);gap:7px 10px;font-size:calc(var(--ui-font-size,14px) - 2px);align-content:start;min-width:0}.zusage-enhance-full .zu-eh-d-meta>.zu-eh-d-pair{display:contents}.zusage-enhance-full .zu-eh-d-inline{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:4px 24px;align-items:baseline;min-width:0;margin-top:2px;padding-top:10px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,#555))}.zusage-enhance-full .zu-eh-d-inline .zu-eh-d-pair{display:inline-flex;align-items:baseline;gap:6px;min-width:0}.zusage-enhance-full .zu-eh-d-k{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-weight:500;font-size:calc(var(--ui-font-size,14px) - 3px);line-height:20px;white-space:nowrap}.zusage-enhance-full .zu-eh-d-wrap{overflow-wrap:anywhere}" +
      ".zusage-enhance-full .zu-eh-d-text{display:flex;flex-direction:column;gap:6px;min-width:0}.zusage-enhance-full .zu-eh-d-h{display:inline-flex;align-items:center;gap:6px;font-weight:600;font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}.zusage-enhance-full .zu-eh-d-h button{margin-left:auto}" +
      ".zusage-enhance-full .zu-eh-d-body{font-size:calc(var(--ui-font-size,14px) - 1px);line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere;max-height:240px;overflow-y:auto;min-height:0;user-select:text}.zusage-enhance-full .zu-eh-d-enh .zu-eh-d-body{background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.04)));border:1px solid var(--zu-ui-c-border,var(--color-border,#555));border-radius:4px;padding:8px}" +
      ".zusage-enhance-full .zu-eh-pagination{border-top:1px solid var(--zu-ui-c-border,var(--color-border,#555));padding:8px 16px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-variant-numeric:tabular-nums}" +
      ".zusage-enhance-full .zu-eh-pgsize{width:auto;height:auto;padding:2px 22px 2px 8px;background-position:right 6px center;font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      ".zusage-enhance-full .zu-eh-pg-btn{background:transparent;border:1px solid transparent;border-radius:6px;color:inherit;font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);min-width:28px;height:28px;padding:0 6px;cursor:pointer;margin:0 1px}.zusage-enhance-full .zu-eh-pg-btn:hover:not(:disabled){background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.06)))}.zusage-enhance-full .zu-eh-pg-btn:disabled{opacity:.4;cursor:default}.zusage-enhance-full .zu-eh-pg-cur{background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.1)));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font-weight:600}" +
      ".zusage-enhance-full .zu-eh-pg-ellipsis{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));margin:0 2px}" +
      ".zusage-enhance-full .zu-eh-cell-text{display:block;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}" +
      ".zusage-enhance-full td.zu-eh-empty{padding:36px 16px;text-align:center;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));line-height:1.6;white-space:normal}.zusage-enhance-full td.zu-eh-empty svg{opacity:.5}.zusage-enhance-full td.zu-eh-empty small{display:block;margin-top:6px}" +
      '@container (max-width:900px){.zusage-enhance-full .zu-eh-detail{grid-template-columns:1fr 1fr}.zusage-enhance-full .zu-eh-d-meta{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:4px 18px}.zusage-enhance-full .zu-eh-d-pair{display:inline-flex;align-items:baseline;gap:6px;min-width:0}.zusage-enhance-full .zu-eh-f-model{width:120px}}' +
      '@container (max-width:640px){.zusage-enhance-full .zu-eh-detail{grid-template-columns:1fr}.zusage-enhance-full .zu-eh-f-prov,.zusage-enhance-full .zu-eh-f-model{width:130px}}' +
      "@media(max-width:480px){.zu-settings .zu-ep-model-row{flex-wrap:wrap}.zu-settings .zu-ep-model-inputwrap{flex-basis:160px}.zu-settings .zu-ep-footer .zu-ep-status{flex-basis:100%}}" +
      ".zu-settings .zu-ep-test{container-type:inline-size;border:1px solid var(--zu-ui-c-border,var(--color-border,#666));border-radius:9px;padding:14px;min-width:0}.zu-settings .zu-ep-test p{margin:5px 0 12px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      ".zu-settings .zu-ep-test-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px}.zu-settings .zu-ep-test-input,.zu-settings .zu-ep-test-output{display:flex;flex-direction:column;gap:8px;min-width:0;padding:0;margin:0}.zu-settings .zu-ep-test-draft,.zu-settings .zu-ep-test-result{width:100%;height:170px;min-width:0;margin:0;padding:10px;border:1px solid var(--zu-ui-c-border,var(--color-border,#666));border-radius:7px;background:var(--zu-ui-c-input,var(--color-input,transparent));color:var(--zu-ui-c-text,var(--color-foreground,inherit));font:inherit;line-height:1.5;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;resize:none}.zu-settings .zu-ep-test-output{position:relative}.zu-settings .zu-ep-test-empty{position:absolute;top:40px;left:11px;pointer-events:none}.zu-settings .zu-ep-test-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:12px}.zu-settings .zu-ep-test-status{flex:1;min-width:100px;overflow-wrap:anywhere}.zu-settings .zu-ep-test-run{margin-left:auto}@container (max-width:520px){.zu-settings .zu-ep-test-grid{grid-template-columns:minmax(0,1fr)}}" +
      ".zu-settings-body::-webkit-scrollbar{width:8px}" +
      ".zu-settings-body::-webkit-scrollbar-thumb{background:var(--zu-ui-c-text-faint,var(--color-foreground-subtlest,#6b7484));border:2px solid var(--zu-ui-c-surface,var(--color-card,#13161e));border-radius:999px}" +
      ".zu-settings.zu-settings-more .zu-settings-body{-webkit-mask-image:linear-gradient(black calc(100% - 20px),transparent);mask-image:linear-gradient(black calc(100% - 20px),transparent)}" +
      /* 分区标题（v100）：单分区视图下 cap 即该页标题，提级为前景色 + 略大字号 */
      ".zu-settings .cap{margin:0 0 8px;letter-spacing:0;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font-weight:600;" +
      "font-size:calc(var(--ui-font-size,14px) + 1px)}" +
      ".zu-settings .zu-settings-card{border:1px solid var(--color-card-border,var(--color-border,rgba(255,255,255,.09)));border-radius:12px;" +
      "background:var(--zu-ui-c-surface,var(--color-card,var(--color-surface,rgba(255,255,255,.04))));overflow:hidden}" +
      ".zu-settings label{align-items:flex-start;gap:14px;margin:0;padding:12px 14px;border-radius:0}" +
      ".zu-settings label>span{padding-top:1px}" +
      ".zu-settings label>input{flex:0 0 auto;margin-top:4px}" +
      /* 主题分区样式：构建工具按 zu-theme-css 标记测 ui 桶体积（规格 §14）——标记之间连注释带空白都按原文字节计，
       * 所以里面只放字面量；说明都写在这里。其他分区共用的 .zu-theme-title/.zu-theme-langs 在标记外。
       * 基础规则整块嵌套在 .zu-settings 下（CSS 嵌套，Chromium 120+）：语义与特异性同 .zu-settings .zu-theme-* 逐条一致，只是不逐条重写前缀。
       * 贴底条（P5 视觉复审 2026-12-17）：吸底偏移按滚动容器的内容盒边算，bottom:-1px 只贴到内容盒、20px 的 padding-bottom 里继续露出滚动内容；
       * 这里同 .zu-ep-footer 的手法——编辑卡片底部留 20px、条用 -20px 的 bottom 与下外边距，吸底时正好盖到滚动容器底边。
       * 条的下内边距留 20px：面板还有更多内容时滚动容器带一道 20px 的底部渐隐遮罩（zu-settings-more），
       * 文字底边必须落在遮罩之上，否则吸底时状态文字下半截发虚（P5 视觉复验 2026-12-17）。
       * 包的设置表单（栅格／伙伴卡／表单底条）样式不在这里：随包分发、打开时注入槽位（规格 §9.2 勘误 #26），不占 ui 桶。
       * 末尾 @media (max-width:480px)（§9.4.9 窄屏）：卡片纵向单列、操作行换行、菜单拉满整行。
       * 头部行（2026-12-25 用户要求）：删 8px 顶距让标题起点与其他分区一致；两个总开关改横排一行（wrap 弹性横排，窄屏自动换行）。 */
      /* zu-theme-css-begin */
      ".zu-settings{& .zu-theme-header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:0 4px}& .zu-theme-header .zu-theme-master-wrap{display:flex;flex-wrap:wrap;align-items:center;gap:4px 16px}& .zu-theme-header .zu-theme-master{display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:600}" +
      "& .zu-settings-card.zu-theme-editor{--theme-line:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)));--theme-accent:var(--zu-ui-c-primary,var(--color-primary,var(--color-brand,#888)));--fs-xs:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));margin-top:16px;overflow:visible;padding:0 16px 20px;box-sizing:border-box}" +
      "& .zu-theme-editor [hidden]{display:none!important}& .zu-theme-editor button{min-height:32px;padding:5px 12px;border:1px solid var(--theme-line);border-radius:8px;cursor:pointer;color:inherit;font:inherit;line-height:1.4}" +
      "& .zu-theme-editor button:disabled{opacity:.55;cursor:default}& .zu-theme-editor button:focus-visible{outline:2px solid var(--theme-accent);outline-offset:2px}" +
      /* 焦点可辨（M33「状态可辨、焦点可恢复」／02-FOUNDATION:15，2026-12-31 真机回修 r8）：面板全局两条拦路的规则——
       * .zu-settings button:focus-visible 的焦点环（!important）与宿主 :focus/:focus-visible 的 box-shadow:none!important——
       * 真机实测：焦点变量 --zu-ui-c-focus＝15% 白，与常驻 1px 描边（10% 白）同档无从分辨，且 halo 无 !important 被全局压掉。
       * 这里按更高特异性 + !important 双重申：outline 与 halo 都改取前景色链（color-mix 65%，深色 UI 下即亮白、浅色主题下自动变深），
       * 不再依赖宿主焦点变量，任何宿主配色下焦点环都与常驻描边可辨；只作用于 :focus-visible，不改常驻描边外观。 */
      "& .zu-settings-card.zu-theme-editor button:focus-visible,& .zu-settings-card.zu-theme-editor select:focus-visible,& .zu-settings-card.zu-theme-editor input:focus-visible,& .zu-theme-header .zu-theme-master input:focus-visible,& .zu-theme-header .zu-theme-master select:focus-visible,& .zu-theme-header .zu-theme-native-btn:focus-visible{outline:2px solid color-mix(in srgb,var(--zu-ui-c-text,var(--color-foreground,#fff)) 65%,transparent)!important;outline-offset:2px;box-shadow:0 0 0 2px color-mix(in srgb,var(--zu-ui-c-text,var(--color-foreground,#fff)) 65%,transparent)!important}" +
      "& .zu-theme-card{position:relative;display:flex;flex-direction:column;align-items:flex-start;gap:10px;min-width:0;margin:0;padding:14px 16px;border:1px solid var(--theme-line);border-radius:10px;font-weight:600}" +
      "& .zu-theme-card[data-theme-card=builtin.native]{border-color:color-mix(in srgb,var(--theme-accent) 35%,var(--theme-line))}" +
      /* 使用中的主题卡亮白边（2026-12-21 用户要求）：边框取前景色——深色 UI 下即白，浅色主题下自动换成深色不至于隐身；规则放在原生特例之后，原生使用中时同样亮白 */
      "& .zu-theme-card[data-theme-active=\"1\"]{border-color:var(--zu-ui-c-text,var(--color-foreground,#fff))}& .zu-theme-card h4{margin:0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));font-weight:600;line-height:1.4}" +
      "& .zu-theme-card p{margin:0;font-size:var(--fs-xs);line-height:1.6;overflow-wrap:anywhere}& .zu-theme-card button{align-self:flex-start;margin-top:auto}" +
      "& .zu-theme-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:16px;margin:4px 0 8px}" +
      /* W2 A08（02-S4 三包宽屏等宽＋窄屏 2/1 列）：列数由 center 按容器实测宽度切 zu-cols-N 类名（侧栏容器宽度照不进视口媒体查询）；
       * 原生卡整行铺底，三包在下排等宽。 */
      "& .zu-theme-cards.zu-cols-3{grid-template-columns:repeat(3,minmax(0,1fr))}& .zu-theme-cards.zu-cols-2{grid-template-columns:repeat(2,minmax(0,1fr))}& .zu-theme-cards.zu-cols-1{grid-template-columns:minmax(0,1fr)}& .zu-theme-cards .zu-theme-card[data-theme-card=builtin.native]{grid-column:1/-1}" +
      /* W2 A08（02-S4 状态文字＋图标并用；06-ART 运行/暂停/降级摘要行）：图标纯装饰，语义在状态行文字。 */
      "& .zu-theme-stat{display:flex;align-items:baseline;gap:6px;width:100%}& .zu-theme-stat .zu-theme-ico{flex:0 0 auto}& .zu-theme-run{font-weight:400;opacity:.85}" +
      "& .zu-theme-thumb,.zu-thumb-native{width:100%;aspect-ratio:5/2;border-radius:6px;border:1px solid var(--theme-line)}& .zu-theme-thumb{object-fit:cover;pointer-events:none}& .zu-thumb-native{display:block;border-style:dashed;background:linear-gradient(var(--theme-line),var(--theme-line)) 50% 50%/76% 12px no-repeat}" +
      "& .zu-theme-size:empty,& .zu-theme-state:empty{display:none}& .zu-theme-state{font-weight:600;white-space:normal}" +
      "& .zu-theme-error{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;padding:8px 10px;border:1px solid color-mix(in srgb,var(--zu-ui-c-danger,var(--color-destructive,#ff5c77)) 45%,var(--theme-line));border-radius:8px;color:var(--zu-ui-c-danger,var(--color-destructive,#ff5c77));font-weight:400}" +
      "& .zu-theme-row{position:relative;display:flex;flex-wrap:wrap;align-items:center;gap:8px;width:100%;margin-top:auto}& .zu-theme-row .zu-theme-apply{flex:1 1 auto;white-space:nowrap}& .zu-theme-menu-btn{flex:0 0 auto;min-width:34px}& .zu-theme-config{flex:0 0 auto;white-space:nowrap}" +
      "& .zu-theme-menu{position:absolute;top:calc(100% + 4px);right:0;display:flex;flex-direction:column;align-items:stretch;gap:2px;min-width:9em;padding:4px;border:1px solid var(--theme-line);border-radius:8px;background:var(--zu-ui-c-surface-alt,var(--color-popover,#2b2b2b));box-shadow:var(--zu-ui-sh-popover,0 6px 20px rgba(0,0,0,.35));z-index:5}" +
      "& .zu-theme-menu button{border:0;background:none;text-align:left;white-space:nowrap}& .zu-theme-settings{margin:12px 0 4px;padding:12px;border:1px dashed var(--theme-line);border-radius:8px;min-height:56px}" +
      "& .zu-theme-actions{position:sticky;bottom:-20px;z-index:1;display:flex;align-items:center;flex-wrap:wrap;gap:8px 10px;margin:16px -16px -20px;padding:12px 16px 20px;border-top:1px solid var(--theme-line);background:inherit}" +
      "& .zu-theme-actions>button{margin-left:auto}& .zu-theme-actions [data-theme-status]{flex:1 1 180px;margin:0}&:has(.zu-theme-editor) .zu-settings-body{scroll-padding-bottom:72px}}" +
      /* 「自定义配置」弹框（05-theme-center，2026-12-20）：body 直挂全屏遮罩＋卡片，与 .zu-rot-pk-dlg 同一层。卡片带 .zu-settings 只为吃到面板作用域下的
       * 表单控件样式（开关、标签、焦点环）；--theme-line／--theme-accent／--fs-xs 原先声明在 .zu-theme-editor 上，这里照抄一份给表单用。 */
      ".zu-theme-cfg{position:fixed;inset:0;z-index:var(--zu-ui-z-modal,2147483647);display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:24px;background:color-mix(in srgb,var(--zu-ui-c-bg,var(--color-background,#111)) 55%,transparent);font-family:inherit;-webkit-app-region:no-drag}" +
      ".zu-theme-cfg-card{--theme-line:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)));--theme-accent:var(--zu-ui-c-primary,var(--color-primary,var(--color-brand,#888)));--fs-xs:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));box-sizing:border-box;display:flex;flex-direction:column;width:min(760px,100%);max-height:100%;border:1px solid var(--theme-line);border-radius:14px;background:var(--zu-ui-c-surface,var(--color-card,#13161e));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));box-shadow:var(--zu-ui-sh-panel);overflow:hidden}" +
      ".zu-theme-cfg-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;border-bottom:1px solid var(--theme-line)}" +
      ".zu-theme-cfg-title{min-width:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".zu-theme-cfg [hidden]{display:none!important}& .zu-theme-cfg-close,.zu-theme-cfg [data-theme-config-rebase],.zu-theme-cfg [data-theme-config-restore],.zu-theme-cfg [data-theme-config-cancel],.zu-theme-cfg [data-theme-config-apply],.zu-theme-cfg [data-theme-config-preview]{flex:0 0 auto;min-height:32px;padding:5px 12px;border:1px solid var(--theme-line);border-radius:8px;background:none;color:inherit;font:inherit;cursor:pointer}& .zu-theme-cfg-close{min-width:34px;padding:5px 10px}" +
      /* W4 A08（配置页四件套：DOM 上排在关闭按钮之后（焦点圈首＝关闭、末＝合并按钮，共享测试口径），
       * 视觉用 flex order 拉回「标题 … 四件套 ✕」；按钮排可换行——125%/200% 缩放与窄屏不溢出）。 */
      ".zu-theme-cfg-actions{order:1;display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:6px;min-width:0}& .zu-theme-cfg-head .zu-theme-cfg-close{order:2}& .zu-theme-cfg [data-theme-config-preview][aria-pressed=\"true\"]{border-color:var(--theme-accent);color:var(--theme-accent)}" +
      /* 弹框（「自定义配置」／导入导出）同款焦点环：卡片自带 .zu-settings 类会吃到面板全局焦点环，同样可能与常驻描边同值——
       * .zu-theme-cfg 前缀抬高特异性（(0,3,1) > 全局的 (0,2,1)）后重申，outline／halo 同取前景色链并都带 !important
       * （压过宿主 :focus box-shadow:none!important），口径与面板主题区一致（r8，2026-12-31 真机回修）。 */
      ".zu-theme-cfg .zu-theme-cfg-card button:focus-visible,.zu-theme-cfg .zu-theme-cfg-card select:focus-visible,.zu-theme-cfg .zu-theme-cfg-card input:focus-visible,.zu-theme-cfg .zu-theme-cfg-card textarea:focus-visible{outline:2px solid color-mix(in srgb,var(--zu-ui-c-text,var(--color-foreground,#fff)) 65%,transparent)!important;outline-offset:2px;box-shadow:0 0 0 2px color-mix(in srgb,var(--zu-ui-c-text,var(--color-foreground,#fff)) 65%,transparent)!important}" +
      ".zu-theme-cfg-body{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:8px 16px 12px}& .zu-theme-cfg-body .zu-theme-settings{margin:0;padding:0;border:0;min-height:0}" +
      ".zu-theme-cfg-foot{display:flex;align-items:center;flex-wrap:wrap;gap:8px 10px;padding:10px 16px;border-top:1px solid var(--theme-line);font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}& .zu-theme-cfg-foot [data-theme-config-status],.zu-theme-cfg-foot [data-theme-config-note]{flex:1 1 180px;margin:0}& .zu-theme-cfg-foot [data-theme-config-note]:empty{display:none}& .zu-theme-cfg-foot [data-theme-config-rebase]{margin-left:auto}" +
      "@media (max-width:480px){.zu-theme-cfg{padding:12px}}" +
      /* W2 A08（预设与组合区：顶栏一排、窄屏换行；预览差异块；导入/导出弹框文本域）。 */
      "& .zu-theme-combos{margin:4px 0 8px;padding-top:10px;border-top:1px solid var(--theme-line)}& .zu-theme-combos .cap{margin-bottom:6px}& .zu-theme-combo-presets,& .zu-theme-combo-ops{display:flex;flex-wrap:wrap;align-items:center;gap:8px}" +
      "& .zu-theme-combo-list{display:flex;flex-direction:column;gap:4px;margin:6px 0}& .zu-theme-combo-item{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-weight:400}& .zu-theme-combo-item .zu-theme-combo-name{min-width:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}& .zu-theme-combo-item>button{min-height:26px;padding:2px 10px}" +
      "& .zu-theme-combo-preview{margin:8px 0;padding:10px;border:1px dashed var(--theme-line);border-radius:8px}& .zu-theme-combo-preview [data-theme-combo-diff]{white-space:pre-line}& .zu-theme-combo-btns{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}& .zu-theme-combo-ops input{min-height:28px;padding:4px 8px;border:1px solid var(--theme-line);border-radius:6px;background:none;color:inherit;font:inherit}" +
      ".zu-theme-cfg .zu-theme-dlg-text{width:100%;min-height:180px;box-sizing:border-box;padding:8px;border:1px solid var(--theme-line);border-radius:8px;background:none;color:inherit;font:inherit;resize:vertical;white-space:pre;overflow-wrap:normal;overflow-x:auto}" +
      "@media (max-width:480px){.zu-settings .zu-theme-cards{grid-template-columns:minmax(0,1fr)}.zu-settings .zu-theme-row{flex-wrap:wrap}.zu-settings .zu-theme-menu{left:8px;right:8px;min-width:0}.zu-settings .zu-theme-menu button{width:100%}}" +
/* zu-theme-css-end */
      /* 说明帽 72ch → 100%——面板放大后右侧留白过大（12-05 用户要求）；em 在 span(flex:1) 内，随行宽自动换行 */
      ".zu-settings label em{max-width:100%}" +
      /* v613 自动使用 5 小时重置卡：参数卡与状态行。
         选择器一律 .zu-settings 前缀升特异性——面板 .zu-settings label 的 14px 间隙 + 12/14
         内边距会压过单类名规则（2026-12-05 用户实拍布局散乱定因）。三列网格对齐，按钮独立行。 */
      /* 参数卡左右贴齐标题行（原左缩进 46px 太宽；12-05 用户要求）；曾自带 border-bottom 补分割线，分割线
         选择器放宽为 label~label（容忍中间隔元素）后撤掉，避免与行分割线叠成双线 */
      ".zu-settings .zu-auto-reset-params{padding:2px 14px 12px;display:flex;flex-direction:column;gap:8px}" +
      ".zu-settings .zu-auto-reset-params.zu-arc-off{opacity:.45;pointer-events:none}" +
      ".zu-settings .zu-arc-grid{display:flex;flex-wrap:wrap;gap:8px 10px;align-items:center}" +
      ".zu-settings label.zu-arc-cell{display:flex;align-items:center;gap:6px;margin:0;padding:0;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) * .857));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));white-space:nowrap}" +
      ".zu-settings .zu-arc-thc{display:inline-flex;align-items:center;gap:4px}" +
      ".zu-settings .zu-arc-num{width:48px;padding:2px 6px;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) * .857));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-surface,var(--color-card,#13161e));border:1px solid var(--zu-ui-c-border,var(--color-border,#555));border-radius:6px}" +
      /* 隐藏 number 输入的原生上下箭头（spinner，12-05 用户要求）；值靠键盘输入与步进，箭头空间留给数字 */
      ".zu-settings .zu-arc-num{appearance:textfield;-moz-appearance:textfield}" +
      ".zu-settings .zu-arc-num::-webkit-inner-spin-button,.zu-settings .zu-arc-num::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}" +
      ".zu-settings .zu-arc-unit{font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) * .786));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zu-settings .zu-arc-op{padding:2px 6px;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) * .857));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-surface,var(--color-card,#13161e));border:1px solid var(--zu-ui-c-border,var(--color-border,#555));border-radius:6px;cursor:pointer}" +
      /* v621：按钮行是网格末位 flex 子项——margin-left:auto 贴行尾，随第二行输入并排省一行高度 */
      ".zu-settings .zu-arc-actions{display:flex;gap:8px;align-items:center;margin-left:auto}" +
      ".zu-settings .zu-arc-save,.zu-settings .zu-arc-logbtn{padding:3px 10px;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) * .857));border-radius:6px;border:1px solid var(--zu-ui-c-border,var(--color-border,#555));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-surface,var(--color-card,#13161e))}" +
      ".zu-settings .zu-arc-save:hover,.zu-settings .zu-arc-logbtn:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)))}" +
      ".zu-settings .zu-arc-status-head,.zu-settings .zu-arc-feedback{font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) * .786));font-weight:400}" +
      ".zu-settings .zu-arc-status-head{margin-left:8px}" +
      /* v626：反馈位的弱化色那条带 :not(.zu-feedback-error)——通用错误色规则 .zu-feedback-error 只有一个类，优先级压不过这里的两个类
         （真机实测：不带 :not 时失败态挂上了错误类却仍是灰的，颜色要让位给红色规则）。反馈位不带 margin-left：
         它的文案自带「 · 」前缀，与状态头内部的分隔同宽（真机截图：带 8px 间距时比「待命中 · 判定」宽一截，不齐） */
      ".zu-settings .zu-arc-status-head,.zu-settings .zu-arc-feedback:not(.zu-feedback-error){color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      /* v618 记录弹框重做为统计详情同款模态卡：背板 fixed 居中、图标+标题头、粘性表头表格、口径脚注。
         节点由 09 挂 body——设置面板容器带 transform（fixed 的 containing block）且 overflow:hidden，
         留在面板内会被困在面板盒并被裁掉（2026-12-05 用户实拍左半被导航遮住）；故容器规则双前缀、
         后代规则单类（body 下无面板规则竞争，悬置态在面板内时亦无 label/checkbox 类规则命中）。
         颜色 Token 不在节点上手写声明（v623）：根 .zu-arc-logdlg 登记 ZU_UI_ROOTS，走宿主变量透传——
         主题类切在 html 上，body 作用域继承得到深色值（真机实测），与统计详情弹框同款。 */
      ".zu-settings .zu-arc-logdlg,body>.zu-arc-logdlg{display:none;position:fixed;inset:0;z-index:var(--zu-ui-z-modal,2147483647);align-items:center;justify-content:center;padding:16px;background:color-mix(in srgb,black 45%,transparent);-webkit-app-region:no-drag;color-scheme:light}" +
      "html.dark .zu-arc-logdlg{color-scheme:dark}" +
      ".zu-arc-logdlg:not([hidden]){display:flex}" +
      ".zu-arc-logcard{display:flex;flex-direction:column;width:min(720px,94vw);max-height:74vh;background:var(--zu-ui-c-surface,var(--color-card,#1d1d1d));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:14px;box-shadow:0 8px 24px color-mix(in srgb,black 28%,transparent);overflow:hidden;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) * .857))}" +   /* 记录弹框 600→720（12-05 用户要求 +20%） */
      ".zu-arc-loghead{display:flex;align-items:center;gap:10px;padding:13px 16px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)))}" +
      ".zu-arc-logico{display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:28px;height:28px;border-radius:8px;background:color-mix(in srgb,var(--zu-ui-c-accent,var(--color-brand,#57c7ff)) 14%,transparent);color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}" +
      ".zu-arc-logico svg{width:15px;height:15px;display:block}" +
      ".zu-arc-logttl{font-weight:600;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
      ".zu-arc-logsub{margin-left:auto;font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) * .786));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zu-arc-logdlg .zu-arc-logdlg-close{flex:0 0 auto;width:26px;height:26px;margin-left:2px;padding:0;border:0;border-radius:7px;background:transparent;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) * .857));line-height:1;cursor:pointer}" +
      ".zu-arc-logdlg .zu-arc-logdlg-close:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
      ".zu-arc-logscroll{flex:1;min-height:0;overflow:auto}" +
      ".zu-arc-logtbl{width:100%;border-collapse:collapse}" +
      ".zu-arc-logtbl th{position:sticky;top:0;z-index:1;background:var(--zu-ui-c-surface,var(--color-card,#1d1d1d));text-align:left;padding:8px 16px;font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) * .786));font-weight:500;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)))}" +
      ".zu-arc-logtbl td{padding:9px 16px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));vertical-align:top}" +
      ".zu-arc-logtbl td:first-child,.zu-arc-logtbl th:first-child{white-space:nowrap}" +
      ".zu-arc-logtbl tbody tr:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.05)))}" +
      ".zu-arc-logempty{padding:34px 16px;text-align:center;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zu-arc-logfoot{padding:10px 16px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) * .786));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zu-settings label.zu-arc-cell .zu-arc-lbl{flex:0 0 auto}" +   /* 去掉 5em 定宽（冷却两字也占五字宽），一行排布更省 */
      /* v528：摆件说明放开到整行宽（用户要求）——72ch 帽让约 75 字的枚举文案折行过多 */
      ".zu-settings label:has(> .zu-mascot-habitat-enable) em{max-width:100%}" +
      ".zu-settings .zu-settings-detail{max-width:100%}" +   /* 88ch 帽同说明一起放开（排序卡详情随卡宽） */
      /* 分割线从 label+label 放宽到 label~label——中间插任意元素（参数卡/记录弹框/pico 状态行）不再断线，
         首个 label 仍无线；配合撤掉 v638 参数卡私有 border-bottom（否则双线） */
      ".zu-settings .zu-settings-card>label~label{border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)))}" +
      ".zu-settings label>span{flex:1;min-width:0;font-weight:500}" +
      ".zu-settings label em{font-weight:400;margin-top:2px;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5}" +
      ".zu-settings input[type=checkbox]{appearance:none;-webkit-appearance:none;order:2;position:relative;flex:0 0 28px;" +
      "width:28px;height:16px;margin:0;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.18)));border-radius:999px;" +
      "background:var(--zu-ui-c-input,var(--color-input,rgba(255,255,255,.12)));border-color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));cursor:pointer}" +
      ".zu-settings input[type=checkbox]::before{content:'';position:absolute;left:2px;top:2px;width:10px;height:10px;" +
      "border-radius:50%;background:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zu-settings input[type=checkbox]:checked{background:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}" +
      ".zu-settings input[type=checkbox]:checked::before{left:14px;background:var(--zu-ui-c-bg,var(--color-background,#13161e))}" +
      ".zu-settings input:focus-visible,.zu-settings button:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c7ff)))!important;outline-offset:2px}" +
      ".zu-settings input:disabled{opacity:.4;cursor:default}" +
      ".zu-settings .zu-ctxov{order:2;box-sizing:border-box;width:120px;min-width:0;padding:5px 7px}" +
      /* 悬停延迟下拉/倒计时阈值输入框同样靠右：全局 order:2 只覆盖 checkbox，非 checkbox 控件须各自声明；
         下拉样式对齐 .zu-ac-mode（appearance:none + 自绘箭头），不依赖宿主原生 select 外观 */
      ".zu-settings .zu-tip-hover-ms{order:2;flex:0 0 auto;margin-top:4px;box-sizing:border-box;padding:4px 26px 4px 10px;background:var(--zu-ui-c-input,var(--color-input,transparent)) url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%239aa3b2' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\") no-repeat right 10px center;border:1px solid var(--zu-ui-c-border,var(--color-border,#666));border-radius:6px;color:var(--zu-ui-c-text,var(--color-foreground,inherit));font:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);cursor:pointer;appearance:none;-webkit-appearance:none}.zu-settings .zu-tip-hover-ms:focus{outline:none;border-color:var(--zu-ui-c-primary,var(--color-primary,var(--color-brand,#888)))}" +
      ".zu-settings .zu-rst-cdh{order:2;box-sizing:border-box;width:120px;min-width:0;padding:5px 7px}" +
      ".zu-settings .zu-quota-select{order:2;flex:0 1 auto;max-width:55%;min-width:0;box-sizing:border-box;margin-top:4px;padding:4px 6px;" +
      "border:1px solid var(--zu-ui-c-border,var(--color-border,#666));border-radius:6px;background:var(--zu-ui-c-surface-alt,var(--color-popover,var(--color-input,transparent)));" +
      "color:var(--zu-ui-c-text,var(--color-foreground,inherit));font:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);text-overflow:ellipsis}" +
      ".zu-settings .zu-quota-select:disabled{opacity:.55}.zu-settings .zu-quota-select:focus-visible{outline:1px solid var(--zu-ui-c-primary,var(--color-primary,var(--color-brand,#888)))}" +
      /* v436：pair 贴行右缘——对抗 label>span{flex:1}（pair 是 span 会被拉伸占满整行，控件组停在中部） */
      ".zu-settings .zu-ac-pair{order:2;display:flex;align-items:center;gap:6px;min-width:0;flex:0 0 auto;margin-left:auto}" +
      /* v628：聊天报错自动重试行同款 pair——下拉在左（DOM 序）、开关在右（全局 checkbox order:2 在 pair 内仍生效），
         整组贴行右缘，与其它开关行同构 */
      ".zu-settings .zu-err-pair{order:2;display:flex;align-items:center;gap:6px;min-width:0;flex:0 0 auto;margin-left:auto}" +
      /* 开关与标题首行对齐（其它开关行 offsetTop≈12px；pair 内 center 会把矮开关沉到 ≈21px） */
      ".zu-settings .zu-err-pair>input[type=checkbox]{align-self:flex-start}" +
      ".zu-settings .zu-ac-mode,.zu-settings .zu-err-mins,.zu-settings .zu-cm-model,.zu-settings .zu-cm-level{box-sizing:border-box;flex:0 0 auto;padding:4px 26px 4px 10px;background:var(--zu-ui-c-input,var(--color-input,transparent)) url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%239aa3b2' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\") no-repeat right 10px center;border:1px solid var(--zu-ui-c-border,var(--color-border,#666));border-radius:6px;color:var(--zu-ui-c-text,var(--color-foreground,inherit));font:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);cursor:pointer;appearance:none;-webkit-appearance:none;min-width:0;max-width:min(56%,250px);overflow:hidden;text-overflow:ellipsis}.zu-settings .zu-ac-mode:focus,.zu-settings .zu-err-mins:focus,.zu-settings .zu-cm-model:focus-visible,.zu-settings .zu-cm-level:focus-visible{outline:none;border-color:var(--zu-ui-c-primary,var(--color-primary,var(--color-brand,#888)))}" +
      ".zu-settings label[hidden]:has(> .zu-ac-pair){display:none}" +
      ".zu-settings .zu-ac-value{box-sizing:border-box;width:120px;min-width:0;padding:5px 7px}" +
      ".zu-settings .zu-ac-status{font-size:12px;line-height:1.5;opacity:.75;white-space:pre-wrap;word-break:break-word;padding:2px 14px 8px}" +
      ".zu-settings .zu-ac-status.zu-ac-warn{opacity:1;color:#d97706}" +
      ".zu-settings .zu-settings-langs,.zu-settings .zu-theme-options{display:flex;gap:8px;padding:10px 12px}" +
      ".zu-settings .zu-settings-langs label,.zu-settings .zu-theme-options label{flex:1;display:flex;align-items:center;gap:6px;padding:5px 8px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px}" +
      ".zu-settings .zu-theme-title{padding:12px 14px 0;font-weight:500}" +
      ".zu-settings input[type=radio]{accent-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));margin:0}" +
      ".zu-settings .zu-settings-detail{padding:0 12px 10px}" +
      ".zu-settings .zu-settings-card>.pnote{padding:2px 12px 4px}" +
      ".zu-settings .zu-just-block .pnote{padding:2px 12px 4px}" +   // v368：包在 .zu-just-block 里的对齐说明吃不到上面的直接子选择器，曾贴左缘
      ".zu-settings .zu-settings-detail .pnote{font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      /* v523 致谢卡片（借鉴 obsidian-prism 的信息架构，独立实现）：两列自适应网格、卡片两行、右上 ↗；
       * 颜色一律经语义 Token，避免 UI 一致性棘轮新增违规。 */
      ".zu-settings .zu-credits-title{padding:10px 12px 4px;font-size:calc(var(--ui-font-size,14px) - 1px);font-weight:600;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zu-settings .zu-credits-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:7px;padding:2px 12px 8px}" +
      ".zu-settings .zu-credit-card{box-sizing:border-box;display:flex;flex-direction:column;gap:2px;min-width:0;padding:7px 10px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));border-radius:8px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.035)));color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.45;text-decoration:none}" +
      ".zu-settings .zu-credit-card:hover{border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}" +
      ".zu-settings .zu-credit-top{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0}" +
      ".zu-settings .zu-credit-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}" +
      ".zu-settings .zu-credit-ext{flex:0 0 auto;opacity:.68;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zu-settings .zu-credit-meta{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".zu-settings .zu-credits-license{margin:0 12px 8px;padding-top:8px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)))}" +
      ".zu-settings .zu-credits-license summary{cursor:pointer;font-size:calc(var(--ui-font-size,14px) - 1px);font-weight:500;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
      ".zu-settings .zu-credits-license pre{white-space:pre-wrap;word-break:break-word;font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zu-settings .zu-settings-foot{flex:0 0 auto;min-height:48px;box-sizing:border-box;display:flex;align-items:center;flex-wrap:wrap;gap:8px 10px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)));padding:8px 16px}" +
      ".zu-settings .zu-settings-foot-spacer{flex:1 1 auto;min-width:0}" +
      /* 反馈按钮（v70）：常驻底栏右缘，点击经 window.open 交由系统默认浏览器打开 issues */
      ".zu-settings .zu-settings-feedback-status{flex:0 1 auto;min-width:0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size,14px) - 2px);overflow-wrap:anywhere}" +
      ".zu-settings .zu-settings-feedback,.zu-settings .zu-settings-contact,.zu-settings .zu-settings-relaunch,.zu-settings .zu-settings-supporters,.zu-settings .zu-settings-community{flex:0 0 auto;font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);" +
      "color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)));" +
      "border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px;padding:3px 10px;cursor:pointer}" +
      /* v685 鸣谢与支持底栏入口：心形暖金点缀（warning 同族强调色），文字色随上组共享规则 */
      /* 底栏重启按钮的二次确认/发送中与更新区同款强调（.zu-rr-armed 由 syncUpdate 按 restartRequired 挂） */
      ".zu-settings .zu-settings-relaunch.zu-rr-armed{border-color:#ff6b57;color:#ff6b57}" +
      ".zu-settings .zu-settings-relaunch:disabled{opacity:.5;cursor:default}" +
      /* v864 底栏「联系与支持 · 领红包」入口内构：主体色不变，分隔符次要文字色，红包段（图标＋文字）danger 同族强调色；
       * 图标与文字间距 4px、分隔符两侧 8px；≤380px 隐藏装饰性红包图标、间距收到 6px，文字永不换行 */
      ".zu-settings .zu-settings-contact{display:inline-flex;align-items:center;white-space:nowrap}" +
      ".zu-settings .zu-settings-contact-sep{margin-left:8px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zu-settings .zu-settings-contact-rp{display:inline-flex;align-items:center;gap:4px;margin-left:8px;color:var(--zu-ui-c-danger,var(--color-destructive,#ff8c83))}" +
      ".zu-settings .zu-settings-contact-ico{display:inline-flex;align-items:center}" +
      ".zu-settings .zu-settings-contact-ico svg{display:block}" +
      "@media (max-width:380px){.zu-settings .zu-settings-contact-ico{display:none}.zu-settings .zu-settings-contact-rp{margin-left:6px}.zu-settings .zu-settings-contact-sep{margin-left:6px}}" +
      /* 入口的 data-tip 纯 CSS 气泡（.zu-mp-tst 同款通道）；替代文本写法（/''）让生成内容不进无障碍名称 */
      ".zu-settings .zu-settings-contact[data-tip]{position:relative}" +
      ".zu-settings .zu-settings-contact[data-tip]:hover::after,.zu-settings .zu-settings-contact[data-tip]:focus-visible::after{content:attr(data-tip)/'';position:absolute;left:50%;bottom:calc(100% + 8px);transform:translateX(-50%);z-index:5;width:max-content;max-width:min(340px,80vw);padding:6px 10px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:8px;background:var(--zu-ui-c-surface-alt,var(--color-popover,#20242e));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font-size:calc(var(--ui-font-size,14px) - 2px);font-weight:400;line-height:1.5;white-space:normal;text-align:center;box-shadow:var(--zu-ui-sh-popover,0 6px 20px rgba(0,0,0,.35));pointer-events:none}" +
      /* v559 硬件传感器增强（Fastfetch 可选组件）卡片与 Tooltip 逐设备样式（全走设计 Token，窄屏自动折行无横向滚动） */
      ".zu-rc .zu-rc-ff-card{position:relative;padding:10px 12px}" +
      ".zu-rc .zu-rc-ff-head{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;min-width:0}" +
      ".zu-rc .zu-rc-ff-title{display:inline-flex;align-items:center;gap:6px;min-width:0}" +
      ".zu-rc .zu-rc-ff-ico{display:inline-flex;align-items:center;width:14px;height:14px;flex:0 0 auto;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}" +
      ".zu-rc .zu-rc-ff-ico svg{width:14px;height:14px}" +
      ".zu-rc .zu-rc-ff-name{font-weight:600;font-size:var(--ui-font-size,14px);color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));min-width:0;overflow-wrap:anywhere}" +
      ".zu-rc .zu-rc-ff-badge{flex:0 0 auto;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:999px;padding:1px 8px;font-size:calc(var(--ui-font-size,14px) - 3px);line-height:1.5;white-space:nowrap}" +
      ".zu-rc .zu-rc-ff-b-subtle{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}" +
      ".zu-rc .zu-rc-ff-b-info{color:var(--zu-ui-c-chart-1,var(--color-usage-chart-1,#4099ff));border-color:var(--zu-ui-c-chart-1,var(--color-usage-chart-1,#4099ff))}" +
      ".zu-rc .zu-rc-ff-b-ok{color:var(--zu-ui-c-success,var(--color-success,#40bd83));border-color:var(--zu-ui-c-success,var(--color-success,#40bd83))}" +
      ".zu-rc .zu-rc-ff-b-warn{color:var(--zu-ui-c-warning,var(--color-warning,#ff8a30));border-color:var(--zu-ui-c-warning,var(--color-warning,#ff8a30))}" +
      ".zu-rc .zu-rc-ff-b-danger{color:var(--zu-ui-c-danger,var(--color-destructive,#ef4444));border-color:var(--zu-ui-c-danger,var(--color-destructive,#ef4444))}" +
      ".zu-rc .zu-rc-ff-body{display:flex;flex-direction:column;gap:5px;margin-top:8px;min-width:0}" +
      ".zu-rc .zu-rc-ff-line{font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));min-width:0;overflow-wrap:anywhere}" +
      ".zu-rc .zu-rc-ff-meta{font-size:calc(var(--ui-font-size,14px) - 3px);line-height:1.45;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));min-width:0;overflow-wrap:anywhere}" +
      ".zu-rc .zu-rc-ff-reading{font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.45;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font-variant-numeric:tabular-nums;min-width:0;overflow-wrap:anywhere}" +
      ".zu-rc .zu-rc-ff-notice{font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.45;padding:5px 8px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));min-width:0;overflow-wrap:anywhere}" +
      ".zu-rc .zu-rc-ff-notice-warn{color:var(--zu-ui-c-warning,var(--color-warning,#ff8a30));border-color:var(--zu-ui-c-warning,var(--color-warning,#ff8a30))}" +
      ".zu-rc .zu-rc-ff-cand{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:5px 8px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));border-radius:7px;min-width:0}" +
      ".zu-rc .zu-rc-ff-prog{position:relative;height:6px;border-radius:999px;overflow:hidden;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)))}" +
      ".zu-rc .zu-rc-ff-prog i{display:block;height:100%;border-radius:999px;background:var(--zu-ui-c-chart-1,var(--color-usage-chart-1,#4099ff));transition:width .2s ease}" +
      ".zu-rc .zu-rc-ff-prog-ind i{width:38%;animation:zuRcFfSlide 1.3s ease-in-out infinite}" +
      "@keyframes zuRcFfSlide{0%{transform:translateX(-100%)}100%{transform:translateX(270%)}}" +
      ".zu-rc .zu-rc-ff-btns{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:9px;min-width:0}" +
      ".zu-rc .zu-rc-ff-btn{max-width:100%;white-space:normal;text-align:center;overflow-wrap:anywhere}" +
      ".zu-rc .zu-rc-ff-live{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}" +
      ".zu-rc-tip .zu-rc-ff-srow{padding-left:10px;font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));min-width:0;overflow-wrap:anywhere}" +
      /* v652 联系与支持弹窗：复用 .zu-mp-ov/.zu-mp-modal 外壳（specs/contact-support.md）——v864 起三卡等宽等高
       * （196px 艺术码）、绿/金/红三色强调（--zu-cs-accent 逐卡取宿主 success/warning/danger Token，随主题与
       * 自定义主题翻转）、二维码点击放大预览；短屏靠壳 max-height 内滚（v697：高度帽按视口留边，内滚容器是
       * .zu-cs-overview）；列数按弹窗内容宽降档（容器查询命中滚动容器 .zu-cs-overview：三栏→两栏→单栏，旧宿主按视口近似）；
       * 颜色全走语义 Token（c-success/c-warning/c-danger 三条强调色形态已在 GOLD_FORMS 登记）。 */
      /* v697：壳的 76vh 只约束内容盒（content-box），内容高过它时先溢进下内边距、再画出圆角框外（隔离 Chromium 实测
       * 800×400：卡片说明与导航行落在壳外 72px）——壳显式钉 border-box，帽=视口−48（上下各留 24px，含内边距与边框），
       * 内容装得下时与原先一样不滚 */
      ".zu-cs-ov .zu-mp-modal{box-sizing:border-box;width:min(880px,calc(100vw - 48px));padding:24px 26px;gap:0;border-radius:16px;max-height:calc(100vh - 48px);max-height:calc(100dvh - 48px);animation:zuCsOpen var(--zu-ui-dur-base,180ms) var(--zu-ui-ease,cubic-bezier(.2,0,0,1))}" +
      ".zu-cs-ov{animation:zuSetFadeIn var(--zu-ui-dur-base,180ms) var(--zu-ui-ease,cubic-bezier(.2,0,0,1))}" +
      "@keyframes zuCsOpen{from{opacity:0;transform:translateY(6px) scale(.985)}to{opacity:1;transform:none}}" +   /* 入场结束不留 transform，二维码回到像素对齐 */
      ".zu-cs-ov .zu-mp-title{font-size:calc(var(--ui-font-size,14px) + 4px);line-height:1.4}" +
      ".zu-cs-ov .zu-mp-close{top:22px;right:22px;width:28px;height:28px;display:grid;place-items:center;padding:0;border-radius:8px;font-size:var(--ui-font-size,14px)}" +
      ".zu-cs-ov .zu-mp-close:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)))}" +
      /* 短屏内滚落在这里：纵向 flex 子项缺省 min-height:auto 不收缩，要能缩、能滚（.zu-sup-body 同款做法） */
      ".zu-cs-overview{min-height:0;overflow-y:auto}" +
      ".zu-cs-ov .zu-cs-overview{container-type:inline-size}" +   /* 降列断点的容器＝滚动容器自己；经典滚动条宽度由阈值预留（见下方断点注释） */
      ".zu-cs-overview[hidden]{display:none}" +   /* 作者显隐压过 UA（.zu-update-progress 同款先例） */
      ".zu-cs-sub{margin:8px 0 20px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 1px);line-height:1.5}" +
      ".zu-cs-cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}" +
      /* 卡片底＝不透明表面层（表面色＋悬停色叠层，观感同旧版半透明卡），二维码区复用同一底色——二维码
       * 不再透出壳的毛玻璃底与页面内容，背景始终稳定 */
      ".zu-cs-card{--zu-cs-accent:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));position:relative;min-width:0;padding:18px 16px 20px;text-align:center;" +
      "background-color:var(--zu-ui-c-surface,var(--color-card,#13161e));background-image:linear-gradient(var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06))),var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06))));" +
      "border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)));border-radius:12px;transition:transform var(--zu-ui-dur-base,180ms) ease-out,border-color var(--zu-ui-dur-base,180ms) ease-out,box-shadow var(--zu-ui-dur-base,180ms) ease-out}" +
      ".zu-cs-card-contact{--zu-cs-accent:var(--zu-ui-c-success,var(--color-success,#3ccf9a))}" +
      ".zu-cs-card-support{--zu-cs-accent:var(--zu-ui-c-warning,var(--color-warning,#e0ae76))}" +
      ".zu-cs-card-redpacket{--zu-cs-accent:var(--zu-ui-c-danger,var(--color-destructive,#ff8c83))}" +
      /* 悬停（仅支持 hover 的设备）：上浮 2px＋边框转强调色＋由边缘向内衰减的极淡强调色光晕＋标题图标微亮；
       * 不平铺整卡淡底——那样会在二维码稳定底四周留出一圈色差方块；光晕到二维码区已衰减为 0，二维码尺寸/颜色/背景不变 */
      "@media (hover:hover){.zu-cs-card:hover{transform:translateY(-2px);border-color:color-mix(in srgb,var(--zu-cs-accent) 55%,transparent);box-shadow:inset 0 0 22px color-mix(in srgb,var(--zu-cs-accent) 14%,transparent)}.zu-cs-card:hover .zu-cs-ico{filter:brightness(1.12)}}" +
      ".zu-cs-card-title{display:flex;align-items:center;justify-content:center;gap:8px;margin:0 0 16px;font-weight:600;font-size:calc(var(--ui-font-size,14px) + 2px);line-height:1.4;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
      ".zu-cs-ico{display:inline-flex;flex:0 0 auto;color:var(--zu-cs-accent);transition:filter var(--zu-ui-dur-base,180ms) ease-out}" +
      ".zu-cs-ico svg{display:block}" +
      ".zu-cs-qrbox{width:min(196px,100%);aspect-ratio:1;margin:0 auto;min-width:0;" +
      "background-color:var(--zu-ui-c-surface,var(--color-card,#13161e));background-image:linear-gradient(var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06))),var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06))))}" +
      /* 二维码放大按钮：整码可点（提示走 data-tip 气泡），自身透明、不画底 */
      ".zu-cs-qrbtn{display:block;width:100%;height:100%;padding:0;margin:0;border:0;border-radius:8px;background:transparent;cursor:zoom-in;font:inherit;color:inherit;-webkit-appearance:none;appearance:none}" +
      ".zu-cs-img{display:block;width:100%;height:100%;object-fit:contain}" +
      ".zu-cs-hint{margin:14px 0 0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 1px);line-height:1.5}" +
      ".zu-cs-qr-fail{width:100%;height:100%;display:grid;place-content:center;gap:8px;border:1px dashed var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px;cursor:default}" +
      ".zu-cs-failtext{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      ".zu-cs-btn{display:inline-flex;align-items:center;gap:6px;padding:4px 12px;font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px;cursor:pointer}" +
      ".zu-cs-btn:hover{background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636))}" +
      ".zu-cs-sr{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}" +
      ".zu-cs-ov button:focus-visible,.zu-sup-ov button:focus-visible,.zu-sup-ov input:focus-visible,.zu-sup-ov select:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,#57c8ff));outline-offset:2px}" +
      ".zu-cs-qrbtn:focus-visible{outline-offset:-2px}" +   /* 二维码按钮外缘贴卡片内边距，焦点环画在内侧不出卡片 */
      /* v864 data-tip 纯 CSS 气泡（.zu-mp-tst 同款通道：宿主内原生 title 不弹，v307 实证）——二维码放大按钮用；
       * content 的替代文本写法（/''）让生成内容不进无障碍名称 */
      ".zu-cs-qrbtn[data-tip]{position:relative}" +
      ".zu-cs-qrbtn[data-tip]:hover::after,.zu-cs-qrbtn[data-tip]:focus-visible::after{content:attr(data-tip)/'';position:absolute;left:50%;bottom:calc(100% + 6px);transform:translateX(-50%);z-index:5;width:max-content;max-width:min(320px,80vw);padding:6px 10px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:8px;background:var(--zu-ui-c-surface-alt,var(--color-popover,#20242e));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font-size:calc(var(--ui-font-size,14px) - 2px);font-weight:400;line-height:1.5;white-space:normal;text-align:center;box-shadow:var(--zu-ui-sh-popover,0 6px 20px rgba(0,0,0,.35));pointer-events:none}" +
      /* v864 放大预览层：盖在弹窗内容区之上（绝对定位铺满壳），白底黑白标准码取最高扫码兼容；
       * 正文可纵滚，码的边长随视口高收缩（100dvh 不支持时回落 vh） */
      ".zu-cs-preview{position:absolute;inset:0;display:flex;flex-direction:column;border-radius:inherit;overflow:hidden;background:var(--zu-ui-c-surface,var(--color-card,#13161e))}" +
      ".zu-cs-preview[hidden]{display:none}" +   /* 显隐压过 UA（v687 同款教训：display:flex 类会盖掉 [hidden]） */
      ".zu-cs-preview-back{position:absolute;top:22px;right:22px;width:28px;height:28px;display:grid;place-items:center;padding:0;font:inherit;font-size:var(--ui-font-size,14px);line-height:1;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));background:none;border:0;border-radius:8px;cursor:pointer}" +
      ".zu-cs-preview-back:hover{color:var(--zu-ui-c-text,var(--color-foreground,#fafafa));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)))}" +
      ".zu-cs-preview-back[data-tip]:hover::after,.zu-cs-preview-back[data-tip]:focus-visible::after{content:attr(data-tip)/'';position:absolute;top:calc(100% + 6px);right:0;z-index:5;width:max-content;max-width:min(320px,80vw);padding:6px 10px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:8px;background:var(--zu-ui-c-surface-alt,var(--color-popover,#20242e));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font-size:calc(var(--ui-font-size,14px) - 2px);font-weight:400;line-height:1.5;white-space:normal;text-align:right;box-shadow:var(--zu-ui-sh-popover,0 6px 20px rgba(0,0,0,.35));pointer-events:none}" +
      ".zu-cs-preview-body{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;align-items:center;text-align:center;padding:56px 0 6px}" +   /* 顶部 56px 让位右上浮动「返回」钮（22+28），窄幅下码不与钮重叠 */
      ".zu-cs-preview-qrbox{width:min(320px,100%,calc(100vh - 236px));width:min(320px,100%,calc(100dvh - 236px));aspect-ratio:1;flex:0 0 auto;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:12px;overflow:hidden}" +
      ".zu-cs-preview-img{display:block;width:100%;height:100%;object-fit:contain}" +
      ".zu-cs-preview-img[hidden]{display:none}" +
      ".zu-cs-preview-hint{margin:16px 0 0;font-size:var(--ui-font-size,14px);line-height:1.5;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
      ".zu-cs-preview-note{margin:6px 0 0;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zu-cs-preview-note[hidden]{display:none}" +
      /* 列数按 .zu-cs-overview 的宽度降档（每档都保证码 ≥160px）：≥623 三栏标准；591–622 三栏紧凑（间距/内边距
       * 收窄、码 176px）；415–590 两栏（第三卡落在第二行、占中间两轨，与前两卡同宽且居中）；<415 单栏。阈值比
       * 「码恰为 160」的名义宽（608/576/396，两栏档沿用紧凑档的 12px 间距）各多留 15–19px：容器查询按滚动容器的内容盒宽（含经典滚动条）判定，
       * 短屏出现纵向滚动条时可用宽会少一截。旧宿主无 @container 时按视口近似（弹窗=100vw−48、内容=弹窗−54）。 */
      "@media (max-width:724px){.zu-cs-cards{gap:12px}.zu-cs-card{padding:14px 12px 16px}.zu-cs-qrbox{width:min(176px,100%)}}" +
      "@media (max-width:692px){.zu-cs-cards{grid-template-columns:repeat(4,minmax(0,1fr))}.zu-cs-card{grid-column:span 2;padding:16px}.zu-cs-card-redpacket{grid-column:2/4}.zu-cs-qrbox{width:min(196px,100%)}}" +
      "@media (max-width:516px){.zu-cs-cards{grid-template-columns:1fr}.zu-cs-card,.zu-cs-card-redpacket{grid-column:auto}.zu-cs-ov .zu-mp-modal{padding:20px 16px}}" +
      "@container (max-width:622px){.zu-cs-cards{gap:12px}.zu-cs-card{padding:14px 12px 16px}.zu-cs-qrbox{width:min(176px,100%)}}" +
      "@container (max-width:590px){.zu-cs-cards{grid-template-columns:repeat(4,minmax(0,1fr))}.zu-cs-card{grid-column:span 2;padding:16px}.zu-cs-card-redpacket{grid-column:2/4}.zu-cs-qrbox{width:min(196px,100%)}}" +
      "@container (max-width:414px){.zu-cs-cards{grid-template-columns:1fr}.zu-cs-card,.zu-cs-card-redpacket{grid-column:auto}}" +
      /* v685 鸣谢与支持名单弹窗：复用 .zu-mp-ov/.zu-mp-modal 外壳（specs/supporters.md）——
       * 颜色全走语义 Token、头像四色低饱和双主题对（--zu-sup-av-bg/fg 内联变量由 09 分片提供）。
       * v701 方案 A+ 紧凑改版（2026-12-08 设计定稿）：名单即主体——头部压缩为标题行+一行感谢文案，
       * 五列网格固定行高、最多完整六行（v913 用户指定），超出仅名单区独立滚动；body 整体不再纵滚，头/工具栏/底栏常驻。
       * 壳基座 520px 宽/弹性列布局是 .zu-mp-modal 默认值，不重写。 */
      ".zu-sup-ov .zu-mp-modal{box-sizing:border-box;width:min(520px,calc(100vw - 32px));padding:16px 20px 12px;gap:0;max-height:calc(100vh - 32px);max-height:calc(100dvh - 32px);container-type:inline-size}" +
      /* box-sizing 钉 border-box：宽「520 含边框」（specs §1）与高度帽在两种宿主 reset 口径下行为
       * 归一——帽=视口-32 即含内边距/边框的可见总高（上下各留 16px），不随宿主 box-sizing 漂移
       * （v697 在真机测得壳受 content-box 约束，本弹窗显式钉死不再依赖该假设；100dvh 不支持时
       * 回落上一行 100vh）。
       * 标题行 16px/600+18px 心形（行高 1.4 收头部总高）；标题心形（09 注入的 span）atomic inline
       * （v688：宿主 svg:block reset 会拆行，间距/基线/暖金色收拢到本规则）。 */
      ".zu-sup-ov .zu-mp-title{font-size:calc(var(--ui-font-size,14px) + 2px);line-height:1.4}" +
      ".zu-sup-ov .zu-mp-head{flex:0 0 auto}" +
      ".zu-sup-ov .zu-mp-title>span{display:inline-flex;align-items:center;vertical-align:-2px;margin-right:6px;color:var(--zu-ui-c-warning,var(--color-warning,#e0ae76))}" +
      /* 显隐压过 UA：.zu-sup-grid 的 display:grid 类规则会盖掉 [hidden] 的 UA display:none
       * （.zu-cs-overview[hidden] 同款先例；v687 真机渲染验收抓到，vm 测试看不到计算样式） */
      ".zu-sup-ov [hidden]{display:none!important}" +
      /* v701：高度压力全在名单滚动区——body 其余子项固定不缩，滚动区可缩（低视口先缩名单） */
      ".zu-sup-body{min-height:0;display:flex;flex-direction:column}" +
      ".zu-sup-sub,.zu-sup-rule,.zu-sup-listhead,.zu-sup-status,.zu-sup-statebox,.zu-sup-foot{flex:0 0 auto}" +
      ".zu-sup-sub{margin:8px 0 12px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5}" +
      ".zu-sup-rule{border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)))}" +
      ".zu-sup-listhead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-height:28px;padding:10px 0 6px}" +
      ".zu-sup-listhead strong{font-size:calc(var(--ui-font-size,14px) - 1px)}" +
      ".zu-sup-metarow{display:flex;align-items:center;gap:8px;font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zu-sup-refresh{width:28px;height:28px;display:grid;place-items:center;border-radius:6px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));cursor:pointer;border:1px solid transparent;background:none;flex:0 0 auto}" +
      ".zu-sup-refresh:hover{background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636))}" +
      ".zu-sup-refresh:disabled{opacity:.5;cursor:default}" +
      ".zu-sup-refresh svg{width:14px;height:14px}" +
      ".zu-sup-refresh.zu-sup-spin svg{animation:zuSupSpin .8s linear infinite}" +   /* v701：刷新中轻量旋转；reduced-motion 下方整体关闭 */
      "@keyframes zuSupSpin{to{transform:rotate(360deg)}}" +
      ".zu-sup-status{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));margin:0 0 8px;line-height:1.5}" +
      ".zu-sup-status-warn{color:var(--zu-ui-c-warning,var(--color-warning,#e0ae76))}" +
      /* v701 核心：@container 断点即设计表 §8（≥468→5 列 / 372–467→4 / 276–371→3 / 180–275→2 /
        * <180→1，取上沿写 max-width），命中的容器=壳 .zu-sup-ov .zu-mp-modal（inline-size 容器，
        * 其内容盒宽=名单可用宽；容器查询不命中自身，滚动容器上的 container-type 是死声明故不写）；
        * 名单滚动条 8px 占内容宽（478-8=470≥468 仍 5 列）。滚动区 max-height=六行整高
        * （6×96+5×14，v913 用户指定：金额行让卡片长高后 2 行名单不得再滚），不足六行时随内容收缩、
        * 弹窗高度自适应；overscroll-behavior:contain 防滚动传递到后方设置页。 */
      ".zu-sup-scroll{--sup-cols:5;--sup-row:96px;--sup-rowgap:14px;min-height:0;flex:0 1 auto;max-height:calc(var(--sup-row)*6 + var(--sup-rowgap)*5);overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;margin:0}" +
      ".zu-sup-scroll::-webkit-scrollbar{width:8px}" +
      ".zu-sup-scroll::-webkit-scrollbar-thumb{background:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:999px}" +
      ".zu-sup-grid{display:grid;grid-template-columns:repeat(var(--sup-cols),minmax(0,1fr));grid-auto-rows:var(--sup-row);column-gap:12px;row-gap:var(--sup-rowgap);min-width:0}" +
      /* 单元=无边框轻量网格：40 头像 +6 名 16 +2 日期·金额（v912 起可折两行 28）= 92，行高取 96px；最后一行不居中 */
      ".zu-sup-person{display:flex;flex-direction:column;align-items:center;min-width:0;text-align:center}" +
      ".zu-sup-avatar{position:relative;width:40px;height:40px;border-radius:50%;display:grid;place-items:center;flex:0 0 auto;font-size:calc(var(--ui-font-size,14px) + 4px);font-weight:600;background:var(--zu-sup-av-bg);color:var(--zu-sup-av-fg);transition:transform .15s}" +
      ".zu-sup-person:hover .zu-sup-avatar{transform:scale(1.05)}" +   /* 悬停轻放大：纯 transform 不重排；单元不可点击，不加 pointer 光标 */
      ".zu-sup-avatar svg{width:20px;height:20px}" +
      ".zu-sup-avatar-img{position:absolute;inset:0;width:100%;height:100%;border-radius:50%;object-fit:cover}" +
      ".zu-sup-text{min-width:0;max-width:100%}" +
      ".zu-sup-name{display:block;margin-top:6px;font-size:calc(var(--ui-font-size,14px) - 2px);font-weight:500;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}" +
      ".zu-sup-month{display:block;margin-top:2px;font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));line-height:1.25;font-variant-numeric:tabular-nums}" +
      ".zu-sup-statebox{text-align:center;padding:16px 10px 18px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));line-height:1.65;font-size:calc(var(--ui-font-size,14px) - 1px)}" +
      ".zu-sup-statebox svg{display:block;margin:0 auto;width:22px;height:22px;color:var(--zu-ui-c-warning,var(--color-warning,#e0ae76))}" +
      ".zu-sup-statebox strong{display:block;margin:5px 0;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
      ".zu-sup-retry{margin-top:10px;display:inline-flex;align-items:center;gap:6px;padding:4px 12px;font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px;cursor:pointer}" +
      ".zu-sup-retry:hover{background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636))}" +
      /* v701 底栏单行：左声明（可自然换行，不隐藏）+ 右支持按钮（低饱和强调底、7px 小圆角，非胶囊）；
       * v702 用户实拍反馈：分割线离内容太贴——脚线上下各留 12px 呼吸（对齐标题区 16px 的节奏） */
      ".zu-sup-foot{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;padding:12px 0 2px;margin-top:12px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)))}" +
      ".zu-sup-foot .zu-sup-foot-note{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 3px);line-height:1.6;min-width:0}" +
      ".zu-sup-cta{display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:0 0 auto;background:color-mix(in srgb,var(--zu-ui-c-warning,var(--color-warning,#e0ae76)) 12%,transparent);color:var(--zu-ui-c-warning,var(--color-warning,#e0ae76));border:1px solid transparent;border-radius:7px;padding:4px 12px;min-height:30px;font-weight:550;font-size:calc(var(--ui-font-size,14px) - 2px);cursor:pointer}" +
      ".zu-sup-cta:hover{background:color-mix(in srgb,var(--zu-ui-c-warning,var(--color-warning,#e0ae76)) 20%,transparent)}" +
      /* 二维码弹窗底部的名单互切入口行（v685）：单层互切（名单弹窗内另有对应回入口） */
      ".zu-cs-supnav{border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)));margin-top:20px;padding-top:12px;display:flex;justify-content:center}" +
      ".zu-cs-supnav-btn{display:inline-flex;align-items:center;gap:4px;min-height:29px;padding:3px 8px;font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-warning,var(--color-warning,#e0ae76));background:none;border:1px solid transparent;border-radius:6px;cursor:pointer}" +
      /* v864：悬停微亮＋右侧箭头右移 2px（150ms；浅色系 #946200 文字改为微暗），不抢三张卡的视觉焦点 */
      ".zu-cs-supnav-btn:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)));filter:brightness(1.1)}" +
      ".zu-mp-ov.zu-light .zu-cs-supnav-btn:hover{filter:brightness(.9)}" +
      ".zu-cs-supnav-arrow{display:inline-block;transition:transform 150ms ease-out}" +
      ".zu-cs-supnav-btn:hover .zu-cs-supnav-arrow{transform:translateX(2px)}" +
      /* v701 响应式：旧宿主（无 @container）按视口近似降列（弹窗=100vw-32、内容=弹窗-42 再扣滚动条），
       * 现代宿主由下方 @container 同名变量按名单实际宽度精确覆盖（后置规则胜出）。 */
      "@media (max-width:541px){.zu-sup-scroll{--sup-cols:4}}" +
      "@media (max-width:445px){.zu-sup-scroll{--sup-cols:3}}" +
      "@media (max-width:349px){.zu-sup-scroll{--sup-cols:2}}" +
      "@media (max-width:254px){.zu-sup-scroll{--sup-cols:1}}" +
      "@container (max-width:467px){.zu-sup-scroll{--sup-cols:4}}" +
      "@container (max-width:371px){.zu-sup-scroll{--sup-cols:3}}" +
      "@container (max-width:275px){.zu-sup-scroll{--sup-cols:2}}" +
      "@container (max-width:179px){.zu-sup-scroll{--sup-cols:1}}" +
      "@media (max-width:460px){.zu-sup-ov .zu-mp-modal{padding:16px 14px 12px}.zu-sup-cta{flex-basis:100%}}" +   /* 极窄：按钮独立成行，声明完整保留 */
      /* 浅色宿主 --color-warning(#ca8a04)/回退 #e0ae76 在近白底上对比 1.8–2.9:1 不达 AA：
       * 浅色系 warn 强调统一加深为 #946200（白底 ≈5.5:1，v411 浅色加深先例同款）。 */
      ".zu-mp-ov.zu-light .zu-sup-status-warn,.zu-mp-ov.zu-light .zu-sup-cta,.zu-mp-ov.zu-light .zu-sup-statebox svg,.zu-mp-ov.zu-light .zu-cs-supnav-btn,.zu-sup-ov.zu-light .zu-mp-title>span{color:#946200}" +
      /* 子代理明细面板（v49）：点击条目弹出的固定面板（与设置面板同机制，互斥打开）；
       * 面板不随鼠标消失，绕开悬停+tab 的全部几何问题。 */
      ".zu-sub{cursor:pointer}" +
      ".zu-sub:hover .v{color:var(--zu-ui-c-text,var(--color-foreground,#fff))}" +
      /* v217 子代理统一浮层（.zu-sub-pop）：悬停预览/点击固定共用同一双栏组件。
       * 外壳=标题栏 54px / 左导航 28% / 右内容 / 底部说明 42px；面板 .panel 基础
       * 之上覆写：清 padding/gap、限宽高、字体走 UI sans（数值列单独 mono）。 */
      ".panel.zu-sub-pop{width:680px;max-width:calc(100vw - 24px);height:auto;min-height:0;max-height:calc(100vh - 24px);padding:0;gap:0;border-radius:14px;overflow:hidden;font-family:var(--font-sans,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:var(--ui-font-size,14px);line-height:1.55}" +
      ".zu-sph{flex:0 0 auto;display:flex;align-items:center;gap:10px;height:44px;padding:0 14px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)))}" +
      ".zu-sph-t{font-size:calc(var(--ui-font-size,14px) + 4px);font-weight:700;color:var(--zu-ui-c-text,var(--color-foreground,#f1f2f3))}" +
      ".zu-sph-scope{margin-left:auto;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a8aaae));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.16)));border-radius:999px;padding:2px 11px;white-space:nowrap}" +
      ".zu-sph-x{display:flex;align-items:center;justify-content:center;background:none;border:0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a8aaae));cursor:pointer;padding:5px;border-radius:7px}" +
      ".zu-sph-x:hover{color:var(--zu-ui-c-text,var(--color-foreground,#f1f2f3));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)))}" +
      ".zu-spb{flex:1 1 auto;min-height:0;display:flex}" +
      ".zu-spnav{flex:0 0 160px;min-width:0;display:flex;flex-direction:column;background:rgba(0,0,0,.16);border-right:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)));padding:10px 0 6px}" +
      ".zu-light .zu-spnav{background:rgba(0,0,0,.035)}" +
      ".zu-spnav-item{display:block;width:calc(100% - 14px);margin:1px 7px;padding:5px 8px 5px 9px;text-align:left;background:none;border:0;border-left:2px solid transparent;border-radius:0 8px 8px 0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a8aaae));font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.45;cursor:pointer}" +
      ".zu-spnav-item:hover{color:var(--zu-ui-c-text,var(--color-foreground,#f1f2f3));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)))}" +
      ".zu-spnav-item.on{color:#b6a1f2;background:rgba(182,161,242,.14);border-left-color:#b6a1f2;font-weight:600}" +
      ".zu-light .zu-spnav-item.on{color:#6f54c8;background:rgba(111,84,200,.10);border-left-color:#6f54c8}" +
      ".zu-spnav-item:focus-visible{outline:2px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff));outline-offset:-2px}" +
      ".zu-spnav-label{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere;word-break:break-word}" +
      ".zu-spnav-live{display:block;font-size:calc(var(--ui-font-size,14px) - 2px);font-weight:400;color:#3ecf8e;margin-top:1px}" +
      ".zu-light .zu-spnav-live{color:#0c8a63}" +
      ".zu-spnav-dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:#3ecf8e;margin-right:5px;vertical-align:middle}" +
      ".zu-light .zu-spnav-dot{background:#0c8a63}" +
      ".zu-spnav-h{padding:8px 16px 2px;font-size:calc(var(--ui-font-size,14px) - 2px);letter-spacing:.06em;color:var(--zu-ui-c-text-faint,var(--color-foreground-subtlest,#6b7484))}" +
      ".zu-spnav-list{flex:1 1 auto;min-height:0;overflow-y:auto;padding-bottom:4px}" +
      ".zu-spbody{flex:1 1 auto;min-width:0;overflow-y:auto;max-height:calc(100vh - 100px);padding:12px 14px}" +
      ".zu-spnav-list::-webkit-scrollbar,.zu-spbody::-webkit-scrollbar{width:8px}" +
      ".zu-spnav-list::-webkit-scrollbar-thumb,.zu-spbody::-webkit-scrollbar-thumb{background:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:999px}" +
      ".zu-spview-head{display:flex;align-items:baseline;gap:10px;margin-bottom:10px}" +
      ".zu-spview-head h3{margin:0;font-size:calc(var(--ui-font-size,14px) + 2px);font-weight:700;color:var(--zu-ui-c-text,var(--color-foreground,#f1f2f3));min-width:0;overflow-wrap:anywhere}" +
      /* v371：agent 名数据可控，不可收缩 nowrap 曾把任务名 h3 挤到逐字折行（v370 同构）——
       * 改可收缩+省略号+上限，title 全名由渲染端携带 */
      ".zu-spsub{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a8aaae));font-size:calc(var(--ui-font-size,14px) - 2px);white-space:nowrap;flex:0 1 auto;min-width:0;max-width:45%;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-spstate{margin-left:auto;display:flex;align-items:center;gap:7px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a8aaae));font-size:calc(var(--ui-font-size,14px) - 2px);white-space:nowrap;flex:0 0 auto}" +
      ".zu-spstate .dot{width:7px;height:7px;border-radius:50%;background:var(--zu-ui-c-text-faint,var(--color-foreground-subtlest,#6b7484))}" +
      ".zu-spstate.run .dot{background:#3ecf8e}" +
      ".zu-light .zu-spstate.run .dot{background:#0c8a63}" +
      ".zu-sp-kpis3{display:grid;grid-template-columns:1fr 1fr 1fr;background:var(--color-surface,rgba(255,255,255,.035));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.07)));border-radius:8px;padding:8px 0;margin-bottom:8px}" +
      ".zu-sp-kpi{min-width:0;padding:2px 12px}" +
      ".zu-sp-kpi + .zu-sp-kpi{border-left:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)))}" +
      ".zu-sp-kpi .k{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a8aaae));margin-bottom:2px;display:flex;align-items:center;gap:4px;min-width:0;white-space:nowrap}" +".zu-sp-kpi .k svg{flex:none;opacity:.85}" +".zu-sp-kpi .k .hit{color:#4ade80;font-weight:600;font-size:calc(var(--ui-font-size,14px) - 3px);white-space:nowrap}" +
      ".zu-sp-kpi .v{font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums;font-size:calc(var(--ui-font-size,14px) + 8px);font-weight:700;color:var(--zu-ui-c-text,var(--color-foreground,#f1f2f3));line-height:1.3}" +
      ".zu-sp-kpi .v small{font-size:calc(var(--ui-font-size,14px) - 2px);font-weight:600;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a8aaae));margin-left:4px}" +".zu-sp-kpis3--mid .zu-sp-kpi .v{font-size:calc(var(--ui-font-size,14px) + 6px)}" +".zu-sp-kpis3--duo{grid-template-columns:1fr 1fr}" +".zu-sp-kpis3--duo .zu-sp-kpi:only-child{grid-column:1/-1;border-left:0}" +
      ".zu-sp-kpi .u{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-faint,var(--color-foreground-subtlest,#6b7484));margin-top:2px}" +
      ".zu-sp-kpi .u .hit{color:#4ade80;font-weight:600}" +
      ".zu-sp-models{margin-top:10px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)));padding-top:10px}" +
      ".zu-sp-models h4{margin:0 0 7px;font-size:var(--ui-font-size,14px);font-weight:700;color:var(--zu-ui-c-text,var(--color-foreground,#f1f2f3))}" +
      ".zu-sp-models table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}" +
      ".zu-sp-models thead th{background:none;text-align:right;font-weight:500;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a8aaae));font-size:calc(var(--ui-font-size,14px) - 3px);padding:0 6px 5px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));white-space:nowrap}" +
      ".zu-sp-models thead th:first-child{text-align:left;padding-left:2px}" +
      ".zu-sp-models td{padding:4px 6px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)));text-align:right;color:var(--zu-ui-c-text,var(--color-foreground,#e6e9ef));font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:calc(var(--ui-font-size,14px) - 1px);white-space:nowrap}" +
      ".zu-sp-models tr:first-child td{border-top:0}" +
      ".zu-sp-models td:first-child{text-align:left;padding-left:2px;font-family:inherit;color:var(--zu-ui-c-text,var(--color-foreground,#f1f2f3));white-space:normal;overflow-wrap:anywhere;max-width:300px}" +
      ".zu-sp-meta{display:flex;flex-wrap:wrap;gap:4px 16px;align-items:baseline;margin-top:10px;padding-top:10px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a8aaae));font-size:calc(var(--ui-font-size,14px) - 3px)}" +
      ".zu-sp-meta b{font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums;font-weight:600;color:var(--zu-ui-c-text,var(--color-foreground,#e6e9ef))}" +
      ".zu-spf{flex:0 0 auto;display:flex;align-items:center;gap:8px;min-height:34px;padding:8px 14px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a8aaae));font-size:calc(var(--ui-font-size,14px) - 1px)}" +
      /* Issue 862（3.2）：footer 状态文案 + 「查看会话累计」入口（归属子色，浅色深化） */
      ".zu-spf .zu-spf-t{flex:1 1 auto;min-width:0}" +
      ".zu-spf .zu-ua-sessopen{flex:0 0 auto;appearance:none;border:0;background:none;padding:2px 0;margin-left:4px;font:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ua-child-d,#a99bf0);cursor:pointer;white-space:nowrap}" +
      ".zu-spf .zu-ua-sessopen:hover{text-decoration:underline}" +
      ".zu-spf .zu-ua-sessopen:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c8ff)));outline-offset:2px;border-radius:3px}" +
      ".zu-sub-pop.zu-light .zu-ua-sessopen{color:var(--zu-ua-child-l,#7864c4)}" +
      "@media (max-width:700px){.zu-spb{flex-direction:column}.zu-spnav{flex:0 0 auto;max-height:150px;border-right:0;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)))}.zu-spnav-list{overflow-y:auto}.zu-spbody{flex:1 1 auto}}" +
      /* 自绘 tooltip（v31）：向上弹出（原生 title 方向不可控且会被窗口下缘遮挡），
       * 支持多 tab；white-space:pre-line 保留数据里的 \n 换行。
       * v32：fixed 挂 body —— 原 absolute 挂 bar，被页面消息流的层叠上下文盖住
       * （diag 实证 disp=block 但不可见），挂 body 用视口坐标独立定位。
       * v81：底色/边框/文字改宿主 Radix Tooltip 同款（bg-tooltip + border-border +
       * text-tooltip-foreground，反色底：暗色主题白底黑字、浅色主题黑底白字），
       * 内部次级文字用宿主 tooltip-tag 系变量；毛玻璃在实色底下无意义，删。 */
      ".tip{position:fixed;background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#171717));" +
      "border:1px solid var(--color-popover-border,var(--color-border,transparent));border-radius:10px;padding:10px 13px;" +
      "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);" +
      "font-variant-numeric:tabular-nums;" +
      "font-size:calc(var(--ui-font-size,14px) - 1px);line-height:1.55;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));" +
      "box-shadow:0 10px 28px rgba(0,0,0,.5),0 2px 6px rgba(0,0,0,.3);" +
      "white-space:pre-line;z-index:2147483646;width:max-content;max-width:min(560px,calc(100vw - 24px));max-height:calc(100vh - 24px);overflow:auto;display:none;scrollbar-width:thin}" +
      /* 结构化 tooltip：标签次于标题，数值回到高对比前景；长说明自然折行。 */
      ".tip .rt-h{font-weight:600;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));margin:0 0 8px}" +
      ".tip .rt-row{display:flex;gap:12px;margin:4px 0;align-items:flex-start}" +
      ".tip .rt-row b{flex:0 0 auto;min-width:86px;white-space:nowrap;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-weight:500}" +
      /* v164 模型名等长键不换行（键列随内容加宽）；rt-pin 吸底行遮住滚过的内容并分隔 */
      ".tip .rt-pin{position:sticky;bottom:0;z-index:1;background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#171717));margin-top:6px;padding-top:7px;border-top:1px solid var(--color-popover-border,var(--color-border,transparent))}" +
      /* v165 模型明细表格化：整块共享最宽键列，token/次数列纵向对齐 */
      ".tip .rt-models{display:table;margin:5px 0 2px}" +
      ".tip .rt-models .rt-row{display:table-row;margin:0}" +
      /* v371：模型名键列加宽度帽——table-cell 上 ellipsis 须有 max-width 才成立（auto 布局下
       * cell 随内容长宽，zu-model-fit 的省略号与 fitModelNames 收缩兜底此前双双失效），
       * 超长模型名不再把精简摘要卡撑出横向滚动；口径同项目表首列 300px 帽 */
      ".tip .rt-models .rt-row b{display:table-cell;padding:2.5px 14px 2.5px 0;white-space:nowrap;max-width:300px}" +
      ".tip .rt-models .rt-row span{display:table-cell;white-space:nowrap}" +
      ".tip .rt-tool{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:16px;margin:5px 0;align-items:baseline}.tip .rt-tool-name{overflow-wrap:anywhere}.tip .rt-tool>.rt-atom{text-align:right}" +
      ".tip .rt-atom{display:inline-block;white-space:nowrap}" +
      ".tip .rt-row span{min-width:0;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));overflow-wrap:normal}" +
      ".tip .rt-note{margin-top:8px;padding-top:7px;border-top:1px solid var(--color-popover-border,var(--color-border,transparent));color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));overflow-wrap:anywhere}" +
      /* v127 颜色对照图例：档位类（.zu-teal 等）与条面同源，tip 内直接生效、随 .zu-light 切浅色 */
      ".tip .rt-legend{display:flex;flex-wrap:wrap;gap:3px 10px;margin-top:8px;padding-top:7px;" +
      "border-top:1px solid var(--color-popover-border,var(--color-border,transparent));font-weight:600}" +
      ".tip .rt-legend b{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-weight:500;margin-right:2px}" +
      ".tip .rt-lsep{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-weight:400}" +
      ".ttabs{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:7px}" +
      ".ttab{font:inherit;border:0;text-align:left;cursor:pointer;padding:2px 10px;border-radius:999px;background:var(--color-tooltip-tag,#262626);" +
      "color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));white-space:nowrap;font-size:calc(var(--ui-font-size,14px) - 1px);" +
      "transition:background-color .12s ease-out,color .12s ease-out}" +
      ".ttab:hover{color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));background:color-mix(in srgb,var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa)) 12%,transparent)}" +
      ".ttab.on{background:color-mix(in srgb,var(--zu-ui-c-accent,var(--color-brand,#5ac8ff)) 16%,transparent);color:var(--zu-ui-c-accent,var(--color-brand,#5ac8ff))}" +
      ".tbody{max-height:60vh;overflow:auto;scrollbar-width:thin;scrollbar-gutter:stable}" +
      /* v214 项目累计统计卡（作用域 .zu-project-tip；:has 定位本条，不动共享 .tip/.rt-* 规则）。
       * 字体分层：标题/标签/说明用宿主 sans 令牌，数值用 mono + tabular-nums（局部例外，
       * 其余 tooltip 仍统一 mono）。颜色全部沿用 tooltip 语义变量，浅色经 .zu-light 成套切换。 */
      ".zusage-tip-root:has(.zu-project-tip){max-width:min(840px,calc(100vw - 24px))}" +
      ".zusage-tip-root:has(.zu-project-tip) .tbody{padding:12px 15px}" +
      ".zu-project-tip{font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:calc(var(--ui-font-size,14px) + 1px);line-height:1.5;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa))}" +
      ".zu-pj-head{display:flex;align-items:center;justify-content:space-between;gap:14px;margin-bottom:8px}" +   // v372：同 stat-head 改 center（标题+项目名+Tab 垂直居中）
      ".zu-pj-title{font-size:calc(var(--ui-font-size,14px) + 4px);font-weight:700;letter-spacing:.5px}" +
      ".zu-pj-sub{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-pj-sub::before{content:'· ';opacity:.6}" +
      ".zu-pj-kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:0 9px;background:rgba(255,255,255,.045);border-radius:8px;padding:7px 9px}" +
      ".zu-light .zu-pj-kpis{background:rgba(0,0,0,.045)}" +
      ".zu-pj-kpi{min-width:0}" +
      ".zu-pj-kpi + .zu-pj-kpi{border-left:1px solid var(--color-popover-border,rgba(255,255,255,.12));padding-left:9px}" +
      ".zu-light .zu-pj-kpi + .zu-pj-kpi{border-left-color:rgba(0,0,0,.12)}" +
      ".zu-pj-k{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));display:flex;align-items:center;gap:5px}" +
      ".zu-pj-v{font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums;font-size:calc(var(--ui-font-size,14px) + 15px);font-weight:700;margin-top:4px;white-space:nowrap}" +
      ".zu-pj-details{display:grid;grid-template-columns:repeat(3,1fr);gap:0 18px;margin-top:16px}" +
      ".zu-pj-detail .zu-pj-k{margin-bottom:2px}" +
      ".zu-pj-dv{font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums;font-size:calc(var(--ui-font-size,14px) + 7px);font-weight:600;white-space:nowrap}" +
      ".zu-pj-dsub{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));margin-top:2px}" +
      ".zu-pj-hit{color:#4ade80;font-weight:600}" +
      ".zu-pj-scale{margin-top:14px;font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));display:flex;flex-wrap:wrap;column-gap:8px}" +
      /* v229：标题旁项目名，字号/颜色同规模行（.zu-pj-scale）；父级 .zu-pj-title 的 700/.5px 须显式还原。
         v230.1 垂直居中：标题容器带名称时切 flex（.zu-tt-name），名称为 flex 子项中心对齐——
         行内 baseline/bottom 对齐会被 18px 大字的 descent 拖得视觉偏低（用户实机指认） */
      /* v370：min-width:0 解除 flex 子项 auto 最小尺寸（=min-content），长名称才能收缩进省略号 */
      ".zu-tt-name{display:flex;align-items:center;min-width:0}" +
      ".zu-pj-pname{font-size:calc(var(--ui-font-size,14px) - 1px);font-weight:400;letter-spacing:normal;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));margin-left:8px}" +
      ".zu-pj-mhead{display:flex;align-items:baseline;justify-content:space-between;margin:9px 0 4px}" +
      ".zu-pj-mtitle{font-size:calc(var(--ui-font-size,14px) + 2px);font-weight:700}" +
      ".zu-pj-morder{display:none}" +
      ".zu-pj-table{width:100%;border-collapse:collapse;font-size:var(--ui-font-size,14px)}" +
      ".zu-pj-table th{font-weight:500;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));text-align:right;padding:0 10px 7px;border-bottom:1px solid var(--color-popover-border,rgba(255,255,255,.14));white-space:nowrap}" +
      ".zu-light .zu-pj-table th{border-bottom-color:rgba(0,0,0,.14)}" +
      ".zu-pj-table th:first-child{text-align:left;padding-left:2px}" +
      ".zu-pj-table td{padding:7px 10px;border-top:1px solid var(--color-popover-border,rgba(255,255,255,.08));height:32px;box-sizing:border-box;text-align:right;font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums;white-space:nowrap}" +
      ".zu-light .zu-pj-table td{border-top-color:rgba(0,0,0,.08)}" +
      ".zu-pj-table tr:first-child td{border-top:0}" +
      ".zu-pj-table td:first-child{text-align:left;font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);padding-left:2px;max-width:300px;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-pj-more{display:block;margin:10px auto 0;background:none;border:0;color:var(--zu-ui-c-accent,var(--color-brand,#a3cfff));font:inherit;font-size:var(--ui-font-size,14px);cursor:pointer;padding:4px 12px;border-radius:8px}" +
      ".zu-pj-more:hover{text-decoration:underline}" +
      /* v331：note-only 表头行（分区名并入首列 th 后，工具/截断注记单独靠右） */
      ".zu-pj-mnote{margin-left:auto}" +
      /* v331 双范围 Tab（当前项目/全部项目）：对齐 v282 速度 Tab 低对比选中（去高饱和
       * 色块），字重恒 600 防选中加宽跳动；卡片头部空间紧，padding 比速度 Tab 收一档 */
      ".zu-pj-tabs{display:inline-flex;flex:0 0 auto;gap:2px;padding:2px;border-radius:8px;background:rgba(255,255,255,.045);border:1px solid var(--color-popover-border,rgba(255,255,255,.1))}" +
      ".zu-light .zu-pj-tabs{background:rgba(0,0,0,.04)}" +
      ".zu-pj-tab{appearance:none;border:0;background:transparent;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-family:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.4;font-weight:600;padding:3px 10px;border-radius:6px;cursor:pointer;white-space:nowrap}" +
      ".zu-pj-tab:hover{color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:rgba(255,255,255,.06)}" +
      ".zu-light .zu-pj-tab:hover{background:rgba(0,0,0,.05)}" +
      ".zu-pj-tab.on{background:rgba(255,255,255,.07);color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));box-shadow:inset 0 0 0 1px rgba(255,255,255,.08)}" +
      ".zu-light .zu-pj-tab.on{background:rgba(0,0,0,.06);color:var(--zu-ui-c-text,var(--color-foreground,#1c212b));box-shadow:inset 0 0 0 1px rgba(15,23,42,.08)}" +
      ".zu-pj-tab.on:hover{background:rgba(255,255,255,.09)}" +
      ".zu-light .zu-pj-tab.on:hover{background:rgba(0,0,0,.07)}" +
      ".zu-pj-tab:focus-visible{outline:2px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff));outline-offset:1px}" +
      /* v331：全部项目模式下项目明细与模型明细之间的分隔线 */
      ".zu-pj-div{border-top:1px solid var(--color-popover-border,rgba(255,255,255,.12));margin-top:10px}" +
      ".zu-light .zu-pj-div{border-top-color:rgba(0,0,0,.12)}" +
      ".zu-pj-time{display:flex;flex-wrap:wrap;gap:2px 10px;margin-top:7px;padding-top:6px;border-top:1px solid var(--color-popover-border,rgba(255,255,255,.12));font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-light .zu-pj-time{border-top-color:rgba(0,0,0,.12)}" +
      ".zu-pj-time b{font-weight:500}" +
      ".zu-pj-time span{font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums}" +
      /* v215 六统计卡（生成速度/本轮/会话累计/工具调用/今日合计/子代理）：作用域
       * .zu-stat-tip + 类型修饰；:has 定位本条，不动共享 .tip/.rt-* 规则；字体分层同项目卡。 */
      ".zusage-tip-root:has(.zu-stat-tip){max-width:min(840px,calc(100vw - 24px))}" +
      ".zusage-tip-root:has(.zu-stat-tip) .tbody{padding:12px 15px}" +
      ".zu-stat-tip{font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:calc(var(--ui-font-size,14px) + 1px);line-height:1.5;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa))}" +
      /* v372：head 改 center——baseline 对齐把范围胶囊中心拖低 ~2.5px（实机量测 cy 490.3
       * vs 标题 487.8），用户指认不居中；标题容器内部 .zu-tt-name 本就 center，外层随同 */
      ".zu-stat-head{display:flex;align-items:center;justify-content:space-between;gap:14px;margin-bottom:8px}" +
      /* v370：标题文字恒单行（nowrap 继承给匿名 flex item）；标题列自身保持可收缩
         （flex:0 1 auto 缺省+min-width:0），收缩额度全部让给名称——曾误加 flex:0 0 auto
         致标题列不收缩、把范围胶囊顶出卡外（实机量测抓回） */
      ".zu-stat-title{font-size:calc(var(--ui-font-size,14px) + 4px);font-weight:700;letter-spacing:.5px;white-space:nowrap;min-width:0}" +
      ".zu-stat-scope{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));opacity:.72;border:1px solid var(--color-popover-border,rgba(255,255,255,.16));border-radius:999px;padding:2px 10px;white-space:nowrap;flex:0 0 auto}" +
      ".zu-light .zu-stat-scope{border-color:rgba(0,0,0,.2)}" +
      ".zu-stat-kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:0 9px;background:rgba(255,255,255,.045);border-radius:8px;padding:7px 9px}" +
      ".zu-light .zu-stat-kpis{background:rgba(0,0,0,.045)}" +
      ".zu-stat-kpis.cols2{grid-template-columns:repeat(2,1fr)}" +
      ".zu-stat-kpis.zu-stat-kpis--sub{background:rgba(255,255,255,.025);padding:6px 9px;margin-top:16px}" +
      ".zu-light .zu-stat-kpis.zu-stat-kpis--sub{background:rgba(0,0,0,.025)}" +
      ".zu-stat-kpis.zu-stat-kpis--sub .zu-stat-v{font-size:calc(var(--ui-font-size,14px) + 7px);font-weight:600}" +
      ".zu-stat-kpis.zu-stat-kpis4{grid-template-columns:repeat(4,1fr);gap:0 8px}" +
      ".zu-stat-kpis.zu-stat-kpis4 .zu-stat-kpi + .zu-stat-kpi{padding-left:8px}" +
      ".zu-stat-kpis.zu-stat-kpis4 .zu-stat-v{font-size:calc(var(--ui-font-size,14px) + 4px);white-space:normal;overflow-wrap:break-word}" +
      ".zu-stat-kpis.zu-stat-kpis4 .zu-stat-v small{display:block;font-size:calc(var(--ui-font-size,14px) - 2px);margin-top:1px}" +
      ".zu-stat-kpi{min-width:0}" +
      ".zu-stat-kpi + .zu-stat-kpi{border-left:1px solid var(--color-popover-border,rgba(255,255,255,.12));padding-left:9px}" +
      ".zu-light .zu-stat-kpi + .zu-stat-kpi{border-left-color:rgba(0,0,0,.12)}" +
      ".zu-stat-k{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));display:flex;align-items:center;gap:5px}" +
      ".zu-stat-v{font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums;font-size:calc(var(--ui-font-size,14px) + 15px);font-weight:700;margin-top:4px;white-space:nowrap}" +
      ".zu-stat-v small{font-size:calc(var(--ui-font-size,14px) + 2px);font-weight:600;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-stat-v.err,.zu-stat-kpi.err .zu-stat-v{color:#ff6b57}" +
      ".zu-light .zu-stat-v.err,.zu-light .zu-stat-kpi.err .zu-stat-v{color:#d8482f}" +
      ".zu-stat-grid2{display:grid;grid-template-columns:repeat(2,1fr);gap:0 9px;margin-top:8px}" +
      ".zu-stat-grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:0 18px;margin-top:12px}" +
      ".zu-stat-dv{font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums;font-size:calc(var(--ui-font-size,14px) + 7px);font-weight:600;white-space:nowrap;margin-top:2px}" +
      ".zu-stat-dsub{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));margin-top:2px}" +
      ".zu-stat-dsub .hit{color:#4ade80;font-weight:600}" +
      ".zu-stat-scale{margin-top:7px;font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));display:flex;flex-wrap:wrap;column-gap:8px}" +
      /* v230：会话累计标题旁会话名，字号/颜色同规模行（.zu-stat-scale）；v230.1 垂直居中走
         .zu-tt-name 容器 flex；ellipsis 仍需块级盒（flex 子项自动块化，省略号成立） */
      /* v370：flex:0 1 auto+min-width:0——名称在标题行剩余宽度内收缩截断（360px 仍为上限），
         不再撑破 450px 紧凑卡；正常长度名称不收缩、排版不变 */
      ".zu-st-name{font-size:calc(var(--ui-font-size,14px) - 1px);font-weight:400;letter-spacing:normal;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));margin-left:8px;max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:0 1 auto;min-width:0}" +
      ".zu-stat-note{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));margin-top:6px}" +
      ".zu-stat-time .zu-stat-note{flex:0 0 100%;margin-top:4px}" +
      ".zu-stat-time{display:flex;flex-wrap:wrap;gap:4px 10px;margin-top:14px;padding-top:12px;border-top:1px solid var(--color-popover-border,rgba(255,255,255,.12));font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-light .zu-stat-time{border-top-color:rgba(0,0,0,.12)}" +
      ".zu-stat-time b{font-weight:500}" +
      ".zu-stat-time span{font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums}" +
      ".zu-stat-table{width:100%;border-collapse:collapse;font-size:var(--ui-font-size,14px)}" +
      ".zu-stat-table th{font-weight:500;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));text-align:right;padding:0 10px 7px;border-bottom:1px solid var(--color-popover-border,rgba(255,255,255,.14));white-space:nowrap}" +
      ".zu-light .zu-stat-table th{border-bottom-color:rgba(0,0,0,.14)}" +
      ".zu-stat-table th:first-child{text-align:left;padding-left:2px}" +
      ".zu-stat-table td{padding:7px 10px;border-top:1px solid var(--color-popover-border,rgba(255,255,255,.08));height:32px;box-sizing:border-box;text-align:right;font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums;white-space:nowrap}" +
      ".zu-light .zu-stat-table td{border-top-color:rgba(0,0,0,.08)}" +
      ".zu-stat-table tr:first-child td{border-top:0}" +
      ".zu-stat-table td:first-child{text-align:left;font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);padding-left:2px;max-width:300px;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-stat-table td.err{color:#ff6b57;font-weight:600}" +
      ".zu-light .zu-stat-table td.err{color:#d8482f}" +
      ".zu-stat-table td.dim0{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));opacity:.7}" +
      ".zu-stat-more{display:block;margin:10px auto 0;background:none;border:0;color:var(--zu-ui-c-accent,var(--color-brand,#a3cfff));font:inherit;font-size:var(--ui-font-size,14px);cursor:pointer;padding:4px 12px;border-radius:8px}" +
      ".zu-stat-more:hover{text-decoration:underline}" +
      ".zu-speed-hero:has(.zu-sl-body){grid-template-columns:1fr}" +
      ".zu-speed-hero{display:grid;grid-template-columns:1fr 1fr;gap:0 9px;background:rgba(255,255,255,.045);border-radius:8px;padding:8px 9px}" +
      ".zu-light .zu-speed-hero{background:rgba(0,0,0,.045)}" +
      ".zu-speed-hero .zu-stat-kpi + .zu-stat-kpi{border-left:1px solid var(--color-popover-border,rgba(255,255,255,.12));padding-left:9px}" +
      ".zu-light .zu-speed-hero .zu-stat-kpi + .zu-stat-kpi{border-left-color:rgba(0,0,0,.12)}" +
      ".zu-speed-main{font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums;font-size:calc(var(--ui-font-size,14px) + 22px);font-weight:700;line-height:1.15;margin-top:4px;white-space:nowrap}" +
      ".zu-speed-main small{font-size:calc(var(--ui-font-size,14px) + 4px);font-weight:600;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-speed-sub{font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums;font-size:calc(var(--ui-font-size,14px) + 11px);font-weight:700;margin-top:4px;white-space:nowrap}" +
      ".zu-speed-sub small{font-size:calc(var(--ui-font-size,14px) - 1px);font-weight:600;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-speed-bandtag{display:inline-block;margin-top:8px;font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:calc(var(--ui-font-size,14px) - 1px);border:1px solid var(--color-popover-border,rgba(255,255,255,.16));border-radius:999px;padding:2px 10px}" +
      ".zu-legend-head{display:flex;align-items:baseline;justify-content:space-between;margin:18px 0 8px}" +
      ".zu-legend-title{font-size:calc(var(--ui-font-size,14px) + 2px);font-weight:700}" +
      ".zu-legend-unit{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-legend-grid{display:grid;grid-template-columns:repeat(5,1fr);gap:8px 10px}" +
      "@media (max-width:760px){.zusage-tip-root:has(.zu-stat-tip) .zu-legend-grid{grid-template-columns:repeat(3,1fr)}}" +
      ".zu-legend-item{display:flex;align-items:center;gap:7px;min-width:0;padding:3px 6px;border-radius:8px;border:1px solid transparent}" +
      ".zu-legend-item.cur{border-color:var(--color-popover-border,rgba(255,255,255,.35));background:rgba(255,255,255,.05)}" +
      ".zu-light .zu-legend-item.cur{background:rgba(0,0,0,.05)}" +
      ".zu-legend-dot{flex:0 0 auto;width:9px;height:9px;border-radius:50%}" +
      ".zu-legend-item b{font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums;font-weight:600;font-size:calc(var(--ui-font-size,14px) - 1px);white-space:nowrap}" +
      ".zu-legend-item .dot-c{background:currentColor}" +
      ".zu-legend-dot.zu-ultra{display:none;background:linear-gradient(100deg,#60a5fa 0%,#a78bfa 50%,#c084fc 100%)}" +
      ".zu-legend-dot.zu-ultra::before{content:none}" +
      /* v246 用户规格：图例 Ultra 档只留文字，色点整体隐藏；渐变/clip 规则保留供恢复。
       * 档位说明弹层例外（2026-11-07 用户规格）：色点 visibility:hidden 占位，
       * 「≥2000」与其他项文字同一起点（display:none 会左移 12px 破坏列对齐）。 */
      ".zu-sv-li .zu-legend-dot.zu-ultra{display:inline-block;visibility:hidden}" +
      /* Ultra 星点是 .zu-ultra::before 伪元素（v127 档位体系），弹层内一并去除
       * （2026-11-07 用户规格：≥2000 前不带 logo）；文字起点仍由上方占位规则对齐。 */
      ".zu-sv-li b.zu-ultra::before{content:none}" +
      /* ---------- v254 速度 Tooltip 重构样式（仅 .zu-sv-root 作用域，不碰旧图） ---------- */
      ".zu-sv-root{display:flex;flex-direction:column;gap:0}" +
      /* v278：单行 Header——标题居左、双 Tab 组整体靠右（filter margin-left:auto）；
       * 窄窗 wrap 后 Tab 组整体换行仍右对齐。统计时间轻量化（去胶囊底/边框），
       * 图表标题栏右端 + title 完整区间。 */
      ".zu-sv-head{display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px;margin-bottom:10px}" +
      ".zu-sv-title{font-weight:700;font-size:calc(var(--ui-font-size,14px) + 6px);letter-spacing:.2px}" +
      ".zu-sv-range{display:inline-flex;align-items:center;gap:5px;flex:0 0 auto;max-width:60%;margin-left:auto;" +
        "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums;" +
        "font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));white-space:nowrap}" +
      ".zu-sv-range svg{width:13px;height:13px;flex:0 0 auto;opacity:.75}" +
      ".zu-sv-range span{overflow:hidden;text-overflow:ellipsis}" +
      ".zu-sv-filter{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-left:auto;justify-content:flex-end}" +
      ".zu-sv-flabel{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));flex:0 0 auto}" +
      ".zu-sv-time{display:flex;align-items:center;gap:6px;margin-left:14px}" +
      ".zu-sv-tabs{display:flex;flex:0 1 auto;flex-wrap:wrap;gap:2px;padding:2px;border-radius:9px;" +
        "background:rgba(255,255,255,.045);border:1px solid var(--color-popover-border,rgba(255,255,255,.1))}" +
      ".zu-light .zu-sv-tabs{background:rgba(0,0,0,.04)}" +
      ".zu-sv-tab{appearance:none;border:0;background:transparent;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));" +
        "font-family:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.4;font-weight:600;padding:6px 10px;border-radius:7px;cursor:pointer;white-space:nowrap}" +
      ".zu-sv-tab:hover{color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:rgba(255,255,255,.06)}" +
      ".zu-light .zu-sv-tab:hover{background:rgba(0,0,0,.05)}" +
      /* v263：选中态改柔和强调（宿主 --color-brand 在当前主题解析为近白，直接当底色
       * 会出大面积纯白块——固定强调色深浅主题都可预期）；字重恒 600 防选中加粗跳动。 */
      /* v282：选中态对齐 Hover 低对比背景（去高饱和蓝块）：同 hover 底色系 + 略亮 +
       * 发丝内描边区分「暂时 hover/持续选中」；字重恒 600（v263 防选中加宽跳动纪律）。 */
      ".zu-sv-tab.on{background:rgba(255,255,255,.07);color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));box-shadow:inset 0 0 0 1px rgba(255,255,255,.08)}" +
      ".zu-light .zu-sv-tab.on{background:rgba(0,0,0,.06);color:var(--zu-ui-c-text,var(--color-foreground,#1c212b));box-shadow:inset 0 0 0 1px rgba(15,23,42,.08)}" +
      ".zu-sv-tab.on:hover{background:rgba(255,255,255,.09)}" +
      ".zu-light .zu-sv-tab.on:hover{background:rgba(0,0,0,.07)}" +
      ".zu-sv-tab:focus-visible{outline:2px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff));outline-offset:1px}" +
      ".zu-sv-notice{flex:0 0 100%;font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));margin-top:2px}" +
      /* v274：左卡按内容自然高，不再强制撑满图表高度（§11.2） */
      /* v281 P1：右图表列弹性占满剩余宽度且 min-width:0——列宽只由 tip 定宽决定，
       * 不再被 plot max-content/图表头文案反向撑缩（宽随 Tab 跳动的根因） */
      /* 左卡撑满 body 高度（2026-11-07 用户规格，收回 v274「自然高」）：
       * zu-sl-body flex:1 吸收富余高，主数字居中、峰值/最低/最新钉底 */
      ".zu-sv-root .zu-speed-body{gap:12px;align-items:stretch;flex:1;min-height:180px}" +
      /* v292：整卡定高 315 后图表列纵向布局——head 自然高、图表区吃剩余 */
      ".zu-sv-chart{display:flex;flex-direction:column;min-height:0;" +
        "border:1px solid var(--color-popover-border,rgba(255,255,255,.14));" +
        "border-radius:12px;padding:10px 12px;box-sizing:border-box}" +
      ".zu-light .zu-sv-chart{border-color:rgba(15,23,42,.14)}" +
      ".zu-sv-chart .zu-sc-wrap{flex:1;min-height:0;padding:5px 0;box-sizing:border-box}" +
      ".zu-sv-root .zu-speed-chart{flex:1 1 0;min-width:0;max-width:100%}" +
      ".zu-sv-root .zu-sv-left{flex:0 0 var(--zu-sv-left-width,210px);min-height:max-content;gap:0}" +
      ".zu-sv-root .zu-sv-left .zu-sl-body{min-height:max-content}" +
      ".zu-sv-root .zu-sl-model{height:auto;min-height:26px}" +
      /* v295.1（定高 300）：左卡内容紧凑化——主数字 +22px 会让 stats 行溢出卡底
       * 被 tip 裁切，降至 +12px 并收紧间距 */
      ".zu-sv-root .zu-sv-left .zu-sl-main{font-size:calc(var(--ui-font-size,14px) + 12px)}" +
      ".zu-sv-root .zu-sv-left .zu-sl-body{gap:6px}" +
      ".zu-sv-root .zu-sv-left .zu-sl-main{font-size:calc(var(--ui-font-size,14px) + 22px)}" +
      /* v278：左卡标题升为「平均速度」（.zu-sl-title 是旧卡八态共用类，只在本卡
       * 作用域覆写），「历史统计」降为小号标识；实时状态仍为行尾轻量标识 */
      ".zu-sv-root .zu-sl-title{font-weight:600;font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
      /* v327：状态词恒不收缩不折行——大字号（--ui-font-size≥17）下标题行溢出时
       * 收缩由标题独享（ellipsis 降级），状态词不出现竖排破版（他机实报） */
      ".zu-sv-root .zu-sl-sub{margin-left:6px;flex:0 0 auto;white-space:nowrap;font-weight:400;font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));opacity:.85}" +
      ".zu-sv-root .zu-sv-left .zu-sl-body{justify-content:center}" +
      /* 标题栏贴图表左缘（Y 轴刻度同侧，不再缩进 30px）；基类 baseline 改 center，
       * 标题/单位徽章/档位按钮/时间文字垂直居中（基类为旧图保留不动）。 */
      ".zu-sv-chart .zu-sc-head{margin-left:0;align-items:center;flex-wrap:wrap;row-gap:2px}" +
            /* v286：标题 600/+2（不过重）；单位「t/s」轻量徽章（弱化前景+微亮底，
       * 视觉优先级 标题＞单位＞档位入口）；问号换 Speed Bands SVG，命中区 26px。 */
      ".zu-sv-chart .zu-sc-title{font-weight:600;font-size:calc(var(--ui-font-size,14px) + 2px);line-height:1.3}" +
      ".zu-sv-chart .zu-sc-unit{margin-left:9px;background:rgba(255,255,255,.05);border-radius:5px;padding:2px 7px;" +
        "font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-light .zu-sv-chart .zu-sc-unit{background:rgba(0,0,0,.05)}" +
      /* min-width 取 max(300px, 100%-30px)：宽窗拉满图表列（2026-11-07 用户规格，
       * 少柱不再缩在左侧 300px 死区——原 calc 与后方 300px 兜底同特异性分层，
       * 后者按序胜出把拉宽压死，现合并单点声明）；窄窗回 300px 横滚兜底 */
      ".zu-sv-plotrow{display:flex;align-items:stretch;flex:1;min-height:0;min-width:0}" +
      /* v295.18（用户规格）：Y 轴刻度列固定（移出滚动容器，宽 30px），同「全部」
       * 热力图左侧星期列模式；plot 不再留 30px 缩进 */
      ".zu-sv-gutcol{flex:0 0 30px;position:relative;padding:5px 0;box-sizing:border-box}" +
      ".zu-sv-gutcol .zu-sc-gutter{position:absolute;left:0;top:5px;bottom:33px;width:30px}" +
      /* v303.3：-30px 右缩进移除——v295.18 刻度列已外移出滚动容器（兄弟节点），
       * 该缩进残留使柱区永远差 30px 不到右缘（用户实报红框） */
      ".zu-sv-plot{position:relative;height:100%;margin-left:0;min-width:max(300px,100%);width:max-content;max-width:none;box-sizing:content-box}" +
      ".zu-sv-spacer{display:block;height:0}" +
      /* 覆盖提示 .zu-sc-cov 与聚焦切换 .zu-sv-focus 样式随 2026-11-07 文案批一并删除 */
      ".zu-sv-plot .zu-sc-grid{height:calc(100% - 28px)}" +
      ".zu-sv-plot .zu-sc-gutter{height:calc(100% - 28px)}" +
      /* 柱组左对齐（2026-11-08 用户规格，收回 v273 少柱居中；2026-11-09 用户规格
       * 落地为 flex-start：space-between 在少柱时把首末柱推到 plot 两缘，用户实报
       * 改居左、贴 Y 轴起排，多桶横滚态密度不变）。
       * padding 0 5px：柱顶 nowrap 数值（5 字符 ~27px > 24px 列宽）越缘 ~1.5px
       * 会在 .zu-sc-wrap 撑出 ~2px 可滚区（用户实报「最近 3 轮」横向可滚一点点）
       * ——两侧各留 5px 呼吸边距（容 6 字符粗体值），溢出归零即无横滚 */
      ".zu-sv-bars{position:absolute;inset:0;display:flex;align-items:flex-end;justify-content:flex-start;gap:0;padding:0 5px}" +
      ".zu-sv-bars--spread{justify-content:space-between}" +
      /* 细柱定宽：少量柱不拉伸、数据多时横滚，柱组居中 */
      ".zu-sv-bars .zu-sc-col{flex:0 0 24px;height:100%}" +
      ".zu-sv-bars .zu-sc-vz{flex:1 1 auto;height:auto}" +
      ".zu-sv-bars .zu-sc-bar{width:14px;max-width:14px}" +
      ".zu-sv-bars .zu-sc-x{height:16px;flex:0 0 16px;width:24px;max-width:24px;" +
        "overflow:visible;justify-content:flex-start;align-items:flex-end;font-size:7px}" +
      ".zu-sv-bars .zu-sc-x b{display:block;width:100%;overflow:hidden;text-overflow:clip;text-align:center;line-height:14px}" +
      ".zu-sv-bars .zu-sc-col.empty .zu-sc-bar{background:transparent;box-shadow:none}" +
      ".zu-sv-bars .zu-sc-col.cur .zu-sc-val{font-weight:700}" +
      ".zu-sv-chart .zu-sc-wrap{overflow-x:auto;overflow-y:hidden;width:100%;min-width:0;max-width:100%}" +
      /* v290 隐藏横向滚动条（2026-11-08 用户规格）：V2 作用域 only（旧图共享类不动），
       * 滚轮横滚（同批 wheel 委托）不受隐藏影响；条带 8px 视觉错位随之消失 */
      ".zu-sv-chart .zu-sc-wrap::-webkit-scrollbar{display:none}" +
      /* v281 P0：hover 五字段信息卡改宿主于 body 级 Portal（.zu-sv-portal，
       * pointer-events:none 纯展示不拦鼠标；表面样式由 .zu-sv-card 自带，
       * 定位由 spdHoverPortalPlace 按柱体 rect 避让视口边界）。
       * 旧 .zu-sv-card-anchor（plot 内绝对定位，被 .zu-sc-wrap overflow 裁剪）删除。 */
      ".zu-sv-card{width:252px;box-sizing:border-box;" +
        "background:var(--zu-ui-c-surface-alt,var(--color-popover,#1c212b));border:1px solid var(--color-popover-border,rgba(255,255,255,.18));" +
        "border-radius:9px;padding:7px 10px;box-shadow:0 8px 22px rgba(0,0,0,.42);display:flex;flex-direction:column;gap:3px}" +
      ".zu-light .zu-sv-card{box-shadow:0 8px 22px rgba(15,23,42,.18)}" +
      ".zu-sv-crow{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:10px;line-height:1.35}" +
      ".zu-sv-crow>span{flex:0 0 auto;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-sv-crow>b{min-width:0;text-align:right;font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums;" +
        "font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
      ".zu-sv-crow>b small{display:block;font-size:9px;font-weight:400;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-sv-crow>b.zu-sv-twrap{white-space:normal;word-break:break-all;line-height:1.35;text-align:right}" +
      /* v273 ⑥ 的单柱 zu-sl-solo 弱化（opacity:.55）已按 2026-11-09 用户规格删除——
       * 近 7 天/本月/全部聚合后常只有一根柱，峰值/最低/最新档位色不再随柱数弱化 */
      ".zu-sv-cval{font-size:12px!important;font-weight:700!important}" +
      ".zu-sv-off{opacity:.75}" +
      ".zu-sv-partial{font-style:normal;font-weight:400;opacity:.75;margin-left:3px}" +
      ".zu-sv-empty{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:4px 8px;height:100%;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));" +
        "font-size:calc(var(--ui-font-size,14px) - 1px)}" +
      ".zu-sv-empty-hint{font-size:calc(var(--ui-font-size,14px) - 3px);opacity:.8}" +
      ".zu-sv-bars .zu-sc-col.latest .zu-sc-bar{box-shadow:0 0 0 1.5px var(--color-popover-border,rgba(255,255,255,.28))}" +
      ".zu-light .zu-sv-bars .zu-sc-col.latest .zu-sc-bar{box-shadow:0 0 0 1.5px rgba(15,23,42,.22)}" +
      /* v282：底部常驻档位说明移除——.zu-sv-legend 包装/分割线/占位全删；
       * .zu-sv-li / .zu-legend-dot（含 .cur 轻微强调与 Ultra 星标）保留，由
       * 档位说明浮层（.zu-sv-legend-tip）复用，TPS_BANDS 单一事实源不变。 */
      /* v286：命中区 26px（图标 18px 居中、align-self:center 免在 baseline 行内撑高标题） */
      ".zu-sv-legend-btn{appearance:none;border:0;background:transparent;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));" +
        "width:26px;height:26px;padding:0;margin-left:4px;display:inline-flex;align-items:center;justify-content:center;align-self:center;cursor:help;border-radius:5px}" +
      ".zu-sv-legend-btn svg{width:18px;height:18px}" +
      ".zu-sv-legend-btn:hover,.zu-sv-legend-btn:focus-visible{color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:rgba(255,255,255,.06)}" +
      ".zu-light .zu-sv-legend-btn:hover,.zu-light .zu-sv-legend-btn:focus-visible{background:rgba(0,0,0,.05)}" +
      ".zu-sv-legend-btn:focus-visible{outline:2px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff));outline-offset:1px}" +
      /* 2026-11-07 用户规格：宽度自适应内容（.tip 基类 max-content 生效），
       * 仅留窄窗安全钳；替代此前的定宽 430 与更早的 max-width 800 */
      ".zu-sv-legend-tip{max-width:calc(100vw - 24px);white-space:normal;z-index:2147483646}" +
      ".zu-sv-lg-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:8px}" +
      ".zu-sv-lg-title{font-weight:600;font-size:calc(var(--ui-font-size,14px) - 1px)}" +
      ".zu-sv-lg-sub{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-sv-lg-items{display:grid;grid-template-columns:repeat(3,auto);gap:8px 12px;justify-content:start;align-items:center}" +
      ".zu-sv-li{display:flex;align-items:center;gap:3px;padding:1px 4px;border-radius:7px;border:1px solid transparent}" +
      ".zu-sv-li.cur{border-color:var(--color-popover-border,rgba(255,255,255,.35));background:rgba(255,255,255,.05)}" +
      ".zu-light .zu-sv-li.cur{background:rgba(0,0,0,.05)}" +
      ".zu-sv-li b{font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums;" +
        "font-weight:600;font-size:calc(var(--ui-font-size,14px) - 3px);white-space:nowrap}" +
      "@media (max-width:780px){.zu-sv-root .zu-sv-left{flex:0 0 var(--zu-sv-left-width,190px)}}" +
      /* ---------- v291 热力图（本月月历 / 全部历史 GitHub 风格） ----------
       * 颜色=档位类 currentColor（与柱体/图例唯一事实源 TPS_BANDS 同源）：历史格
       * 实底（GitHub 风格）；月历格 v294 起低饱和混色+左色条（见下方 v294 注释块）。
       * 无记录=中性灰（不等于零速）、未来=弱日期号无速度、当日=柔和描边。
       * 历史网格 --zu-hm-w 列（列=周）撑出横滚，月历恒 7 列 1fr 平分 4~6 行。 */
      ".zu-hm-sub{margin-left:8px;font-size:calc(var(--ui-font-size,14px) - 3px);font-weight:400;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      /* v294 月历格专项（用户 Goal）：①低饱和档位底=档位色 22% 混入卡片色（不再纯色
       * 填满），档位强调改左侧 3px 色条；②文字统一吃 tooltip 前景（高对比），绝不吃
       * currentColor（亮底浅字对比不足的根因）；③上下 space-between 布局（日期左上/
       * 速度左下），line-height 1.1~1.15 + min-height:0——越界根因是 flex 子项默认
       * min-height:auto 不可低于内容高 + 默认行高过大，矮行时内容溢出格底；④容器查询
       * 三档字号（阈值按 7 列+6×8px gap 折算格宽 90/56px），container-type 只锁 inline
       * 轴，1fr 行高 flex 链不受影响。 */
      ".zu-hm-cal{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0;" +
        "container-type:inline-size;container-name:hmcal}" +
      ".zu-hm-month .zu-sc-wrap{display:flex;flex-direction:column}" +
      ".zu-hm-week{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:8px;margin-bottom:5px;" +
        "font-size:calc(var(--ui-font-size,14px) - 5px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));text-align:center}" +
      ".zu-hm-grid{display:grid;gap:6px}" +
      ".zu-hm-grid--mon{gap:8px}" +
      /* 行高 1fr 自适应（v292 定高 315）：行数由 builder 经 --zu-hm-rows 携带 */
      ".zu-hm-grid--mon{min-height:0;grid-template-columns:repeat(7,minmax(0,1fr));" +
        "gap:8px}" +
      /* v295（用户规格）：6 列 × 行 1fr 均分铺满全卡（不留空隙、不再要求正方）；
       * 容器查询阈值随 7 列折算（格宽 90/56 → 容器 678/440），300 小卡常态=紧凑
       * 以下（格 ~41px），格内数字隐藏、hover 兜底完整值 */
      ".zu-hm-grid--mon{flex:1;min-height:0;grid-template-rows:repeat(var(--zu-hm-rows,5),minmax(0,1fr))}" +
      ".zu-hm-pad{display:block;min-height:1px}" +
      /* 格基础：上下两端对齐、min-width:0、border-box；基础不声明 color（档位类让位
       * 教训 v291）；无记录=中性弱底、未来=更低对比度底（虚线框按规格移除降噪） */
      ".zu-hm-cell{position:relative;display:flex;flex-direction:column;justify-content:space-between;" +
        "min-width:0;min-height:0;box-sizing:border-box;border-radius:8px;" +
        "padding:var(--hm-pady,4px) var(--hm-padx,6px);" +
        "background:rgba(255,255,255,.045)}" +
      ".zu-light .zu-hm-cell{background:rgba(0,0,0,.04)}" +
      ".zu-hm-cell.void{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-hm-cell.fut{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));background:rgba(255,255,255,.02)}" +
      ".zu-light .zu-hm-cell.fut{background:rgba(0,0,0,.02)}" +
      /* 日期（辅助信息）：11px 级/500/1.15，无记录与未来格靠 color 弱化 */
      ".zu-hm-cell .zu-hm-d{flex:0 0 auto;font-size:var(--hm-df,10px);font-weight:500;line-height:1;" +
        "white-space:nowrap;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      /* 速度：16px 级/600/1.1/tabular-nums，高对比前景、左对齐、底部留 padding */
      ".zu-hm-cell .zu-hm-v{flex:0 0 auto;min-height:0;font-weight:600;line-height:1;" +
        "font-variant-numeric:tabular-nums;text-align:left;white-space:nowrap;" +
        "font-size:var(--hm-f4,14px);color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fff))}" +
      ".zu-hm-cell.len5 .zu-hm-v{font-size:var(--hm-f5,13px)}" +
      ".zu-hm-cell.len6 .zu-hm-v{font-size:var(--hm-f6,12px)}" +
      /* 数据格：档位色 22% 混卡片底（v294.1 用户拍板：左色条移除，靠底色色相辨档） */
      ".zu-hm-grid--mon .zu-hm-cell.data{background:color-mix(in srgb,currentColor 22%,var(--zu-ui-c-surface-alt,var(--color-popover,#1c212b)))}" +
      ".zu-hm-grid--mon .zu-hm-cell.data .zu-hm-d{color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#e9edf4));opacity:.75}" +
      /* 当日：1px 柔和半透明主题蓝内描边（不用纯白粗框）；hover：轻提亮；
       * cur（委托契约类）内描边克制，today+cur 组合不叠出发光 */
      /* v297.1（用户拍板）：今日格不加描边——背景在自身基础上加深 10%
       * （数据格 22%→32% 档位混色；无数据格中性灰加深） */
      ".zu-hm-cell.data.zu-hm-today{background:color-mix(in srgb,currentColor 32%,var(--zu-ui-c-surface-alt,var(--color-popover,#1c212b)))}" +
      ".zu-hm-cell.void.zu-hm-today{background:color-mix(in srgb,var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6)) 14%,var(--zu-ui-c-surface-alt,var(--color-popover,#1c212b)))}" +
      ".zu-hm-cell:hover{filter:brightness(1.07)}" +
      /* v294.1（用户拍板）：hover 不加边框强调——委托契约类 .cur 保留（JS 状态机），
       * 仅 today 自身的柔和内描边在悬停时保持 */
      ".zu-hm-cell:focus-visible{outline:2px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff));outline-offset:1px}" +
      /* Ultra 档抑制（QA review）：全局 .zu-ultra 的 -webkit-text-fill-color:transparent
       * 是继承属性，会把格内文字染透明；全局 ✦ 伪元素会进历史 20px 小格。月历格
       * 左色条 ::before 已被 (0,4,0) 规则覆写不受影响 */
      ".zu-hm-cell{-webkit-text-fill-color:initial}" +
      ".zu-hm-cell::before{content:none}" +
      /* v297：旧「容器查询三档 + tight 隐藏数字」整体移除——离散档位无法满足
       * 「最大可容纳字号」要求，改由 builder 按实测格尺寸逐长度桶计算字号
       * （6~14px、0.5px 步进），极矮行压日期字号与 padding、不隐藏数字 */      ".zu-hm-note{flex:0 0 auto;margin-top:8px;font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-hm-outer{display:flex;gap:6px;min-width:0;flex:1;min-height:0;container-type:inline-size;container-name:hmhist}" +
      /* v296：方格大小/间距随容器宽自适应（窄容器缩格缩距，超长部分横向滚动） */
      "@container hmhist (max-width:560px){.zu-hm-grid--hist{gap:2px}.zu-hm-grid--hist .zu-hm-cell{max-width:16px;border-radius:2px}}" +
      ".zu-hm-wds{display:grid;grid-template-rows:repeat(7,1fr);gap:3px;padding-top:34px;flex:0 0 auto;" +
        "font-size:calc(var(--ui-font-size,14px) - 6px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-hm-wds span{display:flex;align-items:center}" +
      ".zu-hm-hist .zu-sc-wrap{width:100%;min-width:0;display:flex;flex-direction:column}" +
      ".zu-hm-scroll{min-width:100%;flex:1;display:flex;flex-direction:column;min-height:0}" +
      ".zu-hm-months{display:grid;grid-template-columns:repeat(var(--zu-hm-w,1),minmax(12px,1fr));" +
        "grid-template-rows:14px;gap:3px;width:100%;min-width:calc(var(--zu-hm-w,1)*15px);" +
        "margin-bottom:5px;align-items:end}" +
      ".zu-hm-ml{grid-row:1;white-space:nowrap;font-size:calc(var(--ui-font-size,14px) - 5px);line-height:14px;" +
        "color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      /* 列头日期数字行（v293）：每列周首日号，与格子列中心对齐 */
      ".zu-hm-days{display:grid;grid-template-columns:repeat(var(--zu-hm-w,1),minmax(12px,1fr));" +
        "grid-template-rows:12px;gap:3px;width:100%;min-width:calc(var(--zu-hm-w,1)*15px);" +
        "height:12px;margin-bottom:3px}" +
      ".zu-hm-dn{grid-row:1;text-align:center;font-variant-numeric:tabular-nums;" +
        "font-size:calc(var(--ui-font-size,14px) - 6px);line-height:12px;" +
        "color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      /* v292 复验抓出的致命布局错（v291 起即错）：历史网格是「一列=一周、7 行=星期」，
 * 必须 column-major——此前用 template-columns:repeat(周数) 的 row-major 实际把
 * 每行排成 N 个连续日期（62 周时形似 GitHub 网格骗过目检，5 周短历史才暴露）。 */
      "/* 7 行 1fr 平分图表卡剩余高度（v293 用户规格：铺满、不超高） */" +
      ".zu-hm-grid--hist{grid-auto-flow:column;flex:1;min-height:0;" +
        "grid-template-rows:repeat(7,minmax(0,1fr));" +
        "grid-auto-columns:minmax(12px,1fr);gap:3px;" +
        "width:100%;min-width:calc(var(--zu-hm-w,1)*15px)}" +
      ".zu-hm-grid--hist .zu-hm-cell{border-radius:4px;padding:0;max-width:20px;width:100%;justify-self:center}" +
      ".zu-hm-grid--hist .zu-hm-cell.data{background:currentColor}" +
      ".zu-hm-grid--hist .zu-hm-cell.void{background:#484848}" +
      ".zu-hm-grid--hist .zu-hm-cell.zu-hm-today{box-shadow:inset 0 0 0 1.5px var(--color-popover-border,rgba(255,255,255,.4))}" +
      /* Ultra 档历史格显式渐变底（background-clip:text 全局规则不适用于色块盒子）；
       * 月历格 v294 起改低饱和混色+左色条（::before 渐变覆写在上方月历段） */
      ".zu-hm-grid--hist .zu-hm-cell.data.zu-ultra{" +
        "background:linear-gradient(100deg,#60a5fa 0%,#a78bfa 50%,#c084fc 100%)}" +
      ".zu-light .zu-hm-grid--hist .zu-hm-cell.data.zu-ultra{" +
        "background:linear-gradient(100deg,#3156cb 0%,#6746d2 50%,#9139bf 100%)}" +
      /* v232 速度柱状图：左读数卡 + 右「最近 10 段」图表。柱体颜色走档位类 currentColor
       * （与图例色点同套路），其余配色全走语义令牌（浅色自动适配）；plot min-width +
       * 横滚保证窄窗口下柱顶读数永不挤压重叠。 */
      ".zu-speed-body{display:flex;gap:10px;align-items:stretch}" +
      /* v242:合并 v232 基座与 v239 边框规则;border-box 下 250px=外观盒(内容 220),padding 12 让左卡总高贴近图表列 ~217px */
      ".zu-speed-left{flex:0 0 250px;min-width:0;box-sizing:border-box;display:flex;flex-direction:column;justify-content:flex-start;background:rgba(255,255,255,.045);border:1px solid var(--color-popover-border,rgba(255,255,255,.12));border-radius:12px;padding:12px;overflow:hidden}" +
      ".zu-light .zu-speed-left{background:rgba(0,0,0,.045)}" +
      /* v233 主读数估宽分级：fit2 中长状态词缩号并允许换行；fit3 更长再缩 + break-word。
       * v371 起左卡与 legacy hero 双作用域（hero 的长工具动词此前分级永不命中会溢出）。 */
      /* v371：fit 分级作用域扩到 .zu-speed-hero——legacy hero（精简 chip 旧快照回退卡）
       * 的 o.main 可含 MCP 长工具动词，此前分级类只挂 .zu-speed-left 永不命中，
       * 36px nowrap 大字无裁切直接溢出 KPI 卡；短读数不带 fit 类、排版不变 */
      ".zu-speed-left .zu-speed-fit2,.zu-speed-hero .zu-speed-fit2{font-size:calc(var(--ui-font-size,14px) + 10px);white-space:normal;line-height:1.25}" +
      /* v235 结构化左卡分层节点：状态标题/名称/主数值/单位/辅助说明各自独立，
       * 数值型走档位色（st.band），工具/Skill/思考/子代理保持中性 dim 语义 */
      ".zu-sl-status{display:flex;align-items:center;gap:6px;font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));min-width:0}" +
      ".zu-sl-status .ico{width:20px;height:20px;flex:0 0 auto}" +
      ".zu-sl-count{flex:0 0 auto;font-size:calc(var(--ui-font-size,14px) - 4px);font-weight:700;line-height:1.5;border:1px solid currentColor;border-radius:999px;padding:0 6px}" +
      ".zu-sl-main{margin-top:8px;font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums;font-size:calc(var(--ui-font-size,14px) + 22px);font-weight:700;line-height:1.1;white-space:nowrap}" +
      ".zu-sl-unit{font-size:calc(var(--ui-font-size,14px) + 4px);font-weight:600;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));margin-left:4px}" +
      ".zu-sl-val.dim,.zu-sl-estdim{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-sl-note{margin-top:8px;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-speed-left .zu-speed-fit3,.zu-speed-hero .zu-speed-fit3{font-size:calc(var(--ui-font-size,14px) - 1px);white-space:normal;line-height:1.3;word-break:break-word}" +   // v371：同 fit2 扩 hero 作用域
      ".zu-speed-note{margin-top:8px;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-speed-left .zu-speed-bandtag{font-size:calc(var(--ui-font-size,14px) - 3px);padding:2px 8px;white-space:nowrap}" +
      /* v298.4：档位徽标下方模型名行（V2 左卡）——小字、超长省略 + title 全名 */
      /* v304.2：模型名胶囊化（26px 高/13px 圆角/立方体 SVG 14px/名称省略 title 全文；
       * 主题随卡内既有 .zu-light 显式覆写口径，与 .zu-sc-unit 徽章同语言） */
      ".zu-sl-model{display:inline-flex;align-items:center;gap:6px;max-width:100%;min-width:0;height:26px;box-sizing:border-box;padding:0 10px;margin-top:8px;" +
        "border:1px solid var(--color-popover-border,rgba(255,255,255,.14));border-radius:13px;background:rgba(255,255,255,.05);" +
        "color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:calc(var(--ui-font-size,14px) - 3px);white-space:nowrap}" +
      ".zu-light .zu-sl-model{border-color:rgba(15,23,42,.14);background:rgba(0,0,0,.05)}" +
      ".zu-sl-model svg{flex:none;opacity:.85}" +
      ".zu-sl-model span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".zu-model-fit{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      /* 2026-11-09 用户实报：宿主内原生 title 气泡不弹（同轮播设置分区先例，v268）——
       * 模型行全名列表改纯 CSS data-tip 伪元素气泡（zu-rot-tipt 同款）。
       * .zu-sv-left 放开卡片 overflow:hidden（V2 作用域，V1 老卡单 .zu-speed-left
       * 不受影响）——否则气泡被卡片裁掉；卡内内容本就自带省略/换行自裁剪。 */
      ".zu-sv-left{overflow:visible}" +
      ".zu-sv-left .zu-sl-model{position:relative}" +
      ".zu-sv-left .zu-sl-model[data-tip]:hover::after{content:attr(data-tip);position:absolute;bottom:calc(100% + 6px);left:0;z-index:60;max-width:280px;width:max-content;padding:6px 10px;border:1px solid var(--color-popover-border,var(--color-border,rgba(255,255,255,.14)));border-radius:8px;background:var(--zu-ui-c-surface-alt,var(--color-popover,#20242e));color:var(--color-popover-foreground,var(--color-foreground,#e9edf4));font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5;white-space:normal;overflow-wrap:anywhere;text-align:left;box-shadow:0 6px 18px rgba(0,0,0,.28);pointer-events:none}" +   /* v371：单个超长无空格模型 id 补 anywhere 断行 */
      ".zu-speed-chart{flex:1 1 auto;min-width:0;position:relative}" +
      /* v239（设计图复刻）：左卡深色玻璃卡 + 状态图标/当前读数标签；信息卡虚线引线；图例/口径行布局 */
      ".zu-sl-stats{padding-top:10px;display:flex;gap:6px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)))}" +
      ".zu-sl-stat{flex:1 1 0;min-width:0;display:flex;flex-direction:column;gap:2px}" +
      ".zu-sl-stat i{font-style:normal;font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-sl-stat b{font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums;font-size:calc(var(--ui-font-size,14px) + 1px);font-weight:700}" +
      ".zu-sl-status span{min-width:0}" +
      /* v241：标题 15px 加粗；Skill 长名两行省略；主体区在剩余高度内垂直居中（填空旷），前缀「估/均」小号灰字 */
      /* v242:标题色不设 color——无档态继承 .zu-sl-status 中性灰,数值态由档位类直接着色(ultra 走渐变字) */
      ".zu-sl-title{font-weight:600;font-size:calc(var(--ui-font-size,14px) + 1px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-sl-status--wrap .zu-sl-title{font-size:calc(var(--ui-font-size,14px) - 1px);line-height:1.3;overflow-wrap:anywhere;white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}" +
      ".zu-sl-body{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;justify-content:center;align-items:flex-start}" +
      ".zu-sl-body .zu-sl-main{margin-top:0}" +
      ".zu-sl-pre{font-size:calc(var(--ui-font-size,14px) + 4px);font-weight:600;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));margin-right:6px}" +
            ".zu-sl-k{margin-top:4px;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-sc-lead{position:absolute;width:0;border-left:1px dashed currentColor;opacity:.7;pointer-events:none;transform:translateX(-.5px)}" +
      ".zu-legend-row{display:flex;align-items:center;gap:12px;margin:14px 0 4px;padding-top:10px;border-top:1px solid var(--color-popover-border,rgba(255,255,255,.12))}" +
      ".zu-legend-row .zu-legend-title{flex:0 0 auto}" +
      ".zu-legend-grid.zu-legend-inline{display:flex;flex-wrap:wrap;flex:1 1 auto;justify-content:flex-start;gap:4px 4px}" +
      ".zu-legend-inline .zu-legend-item{gap:4px;padding:2px 4px}" +
      ".zu-legend-inline .zu-legend-item b{font-size:calc(var(--ui-font-size,14px) - 2px);letter-spacing:-.25px}" +
      ".zu-basis{display:flex;align-items:flex-start;gap:16px;margin-top:8px;padding-top:10px;border-top:1px solid var(--color-popover-border,rgba(255,255,255,.12))}" +
      ".zu-basis .zu-legend-title{flex:0 0 auto}" +
      ".zu-basis-v{flex:1 1 auto;min-width:0;display:flex;flex-wrap:wrap;gap:4px 0;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      ".zu-basis-v>span+span{margin-left:12px;padding-left:12px;border-left:1px solid var(--color-popover-border,rgba(255,255,255,.16))}" +
      ".zu-basis-v .zu-pj-time{flex:0 0 100%;margin-top:4px;padding-top:0;border-top:0}" +
      ".zu-sc-head{display:flex;align-items:baseline;gap:8px;margin:0 0 6px 30px}" +
      ".zu-sc-title{font-weight:700;font-size:calc(var(--ui-font-size,14px) + 1px);white-space:nowrap}" +
      ".zu-sc-sub{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:calc(var(--ui-font-size,14px) - 3px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-sc-unit{margin-left:auto;flex:0 0 auto;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:calc(var(--ui-font-size,14px) - 3px)}" +
      ".zu-sc-wrap{overflow-x:auto;overflow-y:hidden}" +
      ".zu-sc-wrap::-webkit-scrollbar{height:8px}" +
      ".zu-sc-wrap::-webkit-scrollbar-thumb{background:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:999px}" +
      /* v236：非 wide 图表不设 min-width——随容器压缩、靠稀疏时间标签兜底，任何窗口
       * 宽度都不出横向滚动条（用户规格）；wide（≥1000 t/s 读数 6 字符）保留横滚 */
      /* plot 高 = 160 柱区 + 29 X 轴（v237：border-box 下 X 行须 29px 才装得下两行时间，
       * 否则第二行被 wrap 的 overflow-y:hidden 裁半）；柱区/网格/沟槽顶锚 160px——列内容
       * 恰好填满 189，任何 flex-shrink 都会把柱区压短、柱体悬空离基线（实测教训），vz 显式 shrink:0 */
      /* v240/v242：帽 860（chart≈560）满宽无横滚；plot min-width 340 仅窄窗兜底——pitch<44
       * 阈值时公式会隔列显标签;wide(≥1000 t/s)加宽 420 横滚,读数 6 字符不挤压 */
      ".zu-sc-plot{position:relative;height:189px;margin-left:30px;min-width:340px}" +
      /* v242:wide(≥1000 t/s 读数 6 字符)横滚兜底加宽——340 下 pitch 34 时相邻读数间隙仅 1-3px */
      ".zu-sc-wrap.wide .zu-sc-plot{min-width:420px}" +
      ".zu-sc-grid{position:absolute;top:0;left:0;right:0;height:160px}" +
      ".zu-sc-grid i{position:absolute;left:0;right:0;border-top:1px dashed var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)))}" +
      ".zu-sc-grid i[data-base]{border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.16)))}" +
      ".zu-sc-gutter{position:absolute;left:-30px;top:0;height:160px;width:26px}" +
      ".zu-sc-gutter i{position:absolute;right:5px;transform:translateY(50%);font-style:normal;font-variant-numeric:tabular-nums;font-size:10px;line-height:1;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));white-space:nowrap}" +
      ".zu-sc-gutter i.top{transform:none}" +
      /* bars 容器占满 plot 189（列内容 vz160+x29 恰好填满、零压缩），
       * grid/gutter 才是顶锚 160 的柱区——两者高度角色不能对调 */
      ".zu-sc-bars{position:absolute;inset:0;display:flex;align-items:stretch}" +
      /* 列内盒全部 border-box + 固定 flex-basis：160+24 恰好 184、零 flex-shrink——
       * content-box 下溢出的分数压缩会在各列产生 ±2px 取整差（柱底不齐，实测） */
      ".zu-sc-col,.zu-sc-col *{box-sizing:border-box}" +
      ".zu-sc-col{flex:1 1 0;min-width:0;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;outline:none}" +
      ".zu-sc-vz{display:flex;flex-direction:column;justify-content:flex-end;align-items:center;width:100%;height:160px;flex:0 0 160px}" +
      ".zu-sc-val{font-variant-numeric:tabular-nums;font-size:10px;line-height:1.2;letter-spacing:-.1px;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));margin-bottom:4px;white-space:nowrap}" +
      ".zu-sc-val.latest{font-weight:700}" +
      /* v250（用户规格）：柱间距收紧 20%——列宽 pitch 的柱白 = pitch−柱宽，柱宽改
       * calc(20% + 12px) 后白 = 0.8×pitch−12 = 旧白（pitch−15）×0.8，任意宽度恒精确 −20% */
      ".zu-sc-bar{display:block;width:100%;max-width:calc(20% + 12px);min-height:2px;border-radius:2.5px 2.5px 0 0;background:currentColor}" +
      ".zu-sc-bar.zu-ultra{background:linear-gradient(100deg,#60a5fa 0%,#a78bfa 50%,#c084fc 100%)}" +
      ".zu-sc-bar.zu-ultra::before{content:none}" +
      ".zu-sc-col.latest .zu-sc-bar{box-shadow:0 0 0 1px currentColor}" +
      ".zu-sc-col.cur .zu-sc-bar{box-shadow:0 0 0 1.3px currentColor,0 0 9px -2px currentColor}" +
      ".zu-sc-col:focus-visible .zu-sc-bar{box-shadow:0 0 0 1.5px var(--zu-ui-c-accent,var(--color-brand,#a3cfff)),0 0 9px -2px var(--zu-ui-c-accent,var(--color-brand,#a3cfff))}" +
      ".zu-sc-x{height:29px;padding-top:4px;flex:0 0 29px;display:flex;flex-direction:column;align-items:center;gap:1px;font-variant-numeric:tabular-nums;font-size:10px;line-height:1.25;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));white-space:nowrap}" +
      /* 信息卡挂 plot 内（top:0 相对柱区顶）：横滚时随内容滚动，盖住的列永远受
       * span capIn 约束（挂图表视口右缘会盖住滚动窗内的无约束高柱，review 实测） */
      ".zu-sc-card{position:absolute;top:0;right:0;z-index:2;pointer-events:none;background:var(--zu-ui-c-surface-alt,var(--color-popover,#1c212b));border:1px solid var(--color-popover-border,rgba(255,255,255,.16));border-radius:8px;padding:3px 8px;box-shadow:0 4px 14px rgba(0,0,0,.35);max-width:210px}" +
      ".zu-light .zu-sc-card{box-shadow:0 4px 14px rgba(15,23,42,.16)}" +
      /* 卡片字号固定 px：几何是 Y 轴约束的输入（CARD_H=36，v242 校准实高 35.6px），不随宿主字号漂移 */
      ".zu-sc-card-k{font-size:10px;line-height:1.2;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));white-space:nowrap}" +
      ".zu-sc-card-v{font-variant-numeric:tabular-nums;font-size:13px;font-weight:700;line-height:1.2;white-space:nowrap}" +
      ".zu-sc-card-v i{font-style:normal;font-size:10px;font-weight:600;margin-left:5px;opacity:.9}" +
      /* v250 轮明细行（模型/Token/请求·费用）：行高 12+行距 2=14px 是 CARD_H 的输入；
       * 模型名等超长 ellipsis（全文在 title），数字等宽 */
      ".zu-sc-card-m{font-size:10px;line-height:1.2;margin-top:2px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      ".tbody::-webkit-scrollbar{width:8px}" +
      ".tbody::-webkit-scrollbar-thumb{background:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:999px}" +
      /* 超限告警气泡（v39）：挂 body 的独立浮层（与 .tip 同套路，免受条面重建影响），
       * 红边警示 + 建议步骤 + 可点击复制的会话 ID；user-select:text 允许手动选中兜底。
       * 底色 = 客户端 destructive 掺背景色：深色下深红黑、浅色下淡粉，自动适配。 */
      ".zusage-exc{position:fixed;max-width:470px;" +
      "background:linear-gradient(180deg,rgba(41,18,22,.98),rgba(27,14,16,.98));" +
      "background:linear-gradient(180deg,color-mix(in srgb,var(--zu-ui-c-danger,var(--color-destructive,#ff2d55)) 10%,var(--zu-ui-c-bg,var(--color-background,#1b0e10))),color-mix(in srgb,var(--zu-ui-c-danger,var(--color-destructive,#ff2d55)) 5%,var(--zu-ui-c-bg,var(--color-background,#1b0e10))));" +
      "border:1px solid rgba(255,45,85,.4);border-color:color-mix(in srgb,var(--zu-ui-c-danger,var(--color-destructive,#ff2d55)) 40%,transparent);" +
      "border-radius:12px;padding:12px 15px;" +
      "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);" +
      "font-size:calc(var(--ui-font-size,14px) - 1px);line-height:1.7;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));" +
      "box-shadow:0 12px 32px rgba(0,0,0,.5),0 4px 18px rgba(255,45,85,.12);white-space:normal;z-index:2147483647;" +
      "user-select:text;display:none}" +
      ".zusage-exc .xb-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}" +
      ".zusage-exc .xb-title{font-weight:700;color:var(--zu-ui-c-danger,var(--color-destructive,#ff5c77))}" +
      ".zusage-exc .xb-step{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#c6cdd9))}" +
      ".zusage-exc .xb-close{cursor:pointer;color:var(--zu-ui-c-text-faint,var(--color-foreground-subtlest,#8791a5));padding:2px 5px;border-radius:6px;font-size:calc(var(--ui-font-size,14px) + 2px);line-height:1}" +
      ".zusage-exc .xb-close:hover{color:var(--zu-ui-c-text,var(--color-foreground,#fff));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)))}" +
      ".zusage-exc .xb-sid{color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));cursor:pointer;text-decoration:underline dotted}" +
      ".zusage-exc .xb-sid:hover{text-decoration-style:solid}" +
      ".zusage-exc .xb-copied{color:#3ecf8e;margin-left:6px;display:none}" +
      /* 白色主题程度性覆盖（v58.1）：颜色已全量走客户端变量随 .dark 自动翻转，
       * 这里只兜两类 —— 程度差（浅色下阴影/内高光减重、红字光晕收掉）与
       * 三档状态色加深版（高对比自调档，见 .ok 注释）。 */
      /* :not(.zu-in) 保特异性：in-card 形态（v80）自身声明 box-shadow:none 且定义在前，
       * 同特异性的浅色阴影会反超——透明无框条上浮出一圈浅影（review 抓获） */
      ".zusage-root.zu-light:not(.zu-in){box-shadow:inset 0 1px 0 rgba(255,255,255,.85),0 4px 14px rgba(15,23,42,.12),0 1px 3px rgba(15,23,42,.08)}" +
      ".zusage-root.zu-pill,.zusage-root.zu-pill.zu-light{box-shadow:none}" +
      ".tip.zu-pill-skin{background:var(--zu-ui-c-surface-alt,var(--color-popover,var(--color-card,var(--color-background,#171717))));" +
      "border-color:var(--color-popover-border,var(--color-border,transparent));color:var(--zu-ui-c-text,var(--color-foreground,#fafafa))}" +
      ".tip.zu-pill-skin .rt-h,.tip.zu-pill-skin .rt-row span{color:var(--zu-ui-c-text,var(--color-foreground,#fafafa))}" +
      ".tip.zu-pill-skin .rt-row b,.tip.zu-pill-skin .rt-note,.tip.zu-pill-skin .rt-legend b,.tip.zu-pill-skin .rt-lsep{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}" +
      ".tip.zu-pill-skin .ttab{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}" +
      ".tip.zu-pill-skin .ttab:hover{color:var(--zu-ui-c-text,var(--color-foreground,#fafafa))}" +
      ".tip.zu-pill-skin .ttab.on{color:var(--zu-ui-c-accent,var(--color-brand,#3b82f6))}" +
      ".panel.zu-light{box-shadow:inset 0 1px 0 rgba(255,255,255,.9),0 12px 32px rgba(15,23,42,.14),0 2px 8px rgba(15,23,42,.08)}" +
      /* v81：反色底后 tip 的 inset 白高光在浅色主题（黑底 tip）上违和，浅色只调淡外阴影 */
      ".tip.zu-light{box-shadow:0 10px 28px rgba(15,23,42,.16),0 2px 6px rgba(15,23,42,.08)}" +
      ".zusage-exc.zu-light{box-shadow:0 12px 32px rgba(15,23,42,.14),0 4px 18px rgba(220,38,38,.1)}" +
      ".zu-light .exc{text-shadow:none}" +
      ".zu-light .ok{color:#0f9d6c}.zu-light .warm{color:#b6791a}.zu-light .hot{color:#d8482f}" +
      /* v127 速度新七档浅色深化值（规格初稿；150 以下沿用上面既有三档实测值不动）。
       * Ultra 浅色渐变同名覆盖（特异性更高），@supports 外回退纯紫 #6746d2。 */
      ".zu-light .zu-teal{color:#087d74}.zu-light .zu-sky{color:#0875a8}.zu-light .zu-azure{color:#405fd0}" +
      ".zu-light .zu-violet{color:#6249c6}.zu-light .zu-purple{color:#8042bd}.zu-light .zu-magenta{color:#9638a8}" +
      ".zu-light .zu-ultra{color:#6746d2}" +
      /* v232 柱体 Ultra 浅色渐变：特异性 (0,3,0) 压过上面 (0,2,0) 的 clip:text 组——
       * 柱体是无文字的盒子，被 text 裁剪会整根隐形（图例圆点同款教训）。 */
      ".zu-light .zu-sc-bar.zu-ultra{background:linear-gradient(100deg,#3156cb 0%,#6746d2 50%,#9139bf 100%);-webkit-background-clip:border-box;background-clip:border-box}" +
      /* v242:图例 ultra 圆点同款修正——下方 @supports 的 .zu-light .zu-ultra (0,2,0) 靠后,
       * 会把 (0,2,0) 圆点渐变裁到 text 上(9px 空盒=隐形),须 (0,3,0) 压回 border-box */
      ".zu-light .zu-legend-dot.zu-ultra{background:linear-gradient(100deg,#3156cb 0%,#6746d2 50%,#9139bf 100%);-webkit-background-clip:border-box;background-clip:border-box}" +
      /* background 简写会把 background-clip 重置回 border-box，浅色规则特异性更高——
       * 这里必须连带重申 clip，否则渐变整块糊在字底（截图验收抓获）。 */
      "@supports(-webkit-background-clip:text){" +
      ".zu-light .zu-ultra{background:linear-gradient(100deg,#3156cb 0%,#6746d2 50%,#9139bf 100%);" +
      "-webkit-background-clip:text;background-clip:text}" +
      ".zu-light .zu-ultra::before{background:linear-gradient(100deg,#3156cb 0%,#6746d2 50%,#9139bf 100%);" +
      "-webkit-background-clip:text;background-clip:text}}" +
      ".zu-light .xb-copied{color:#0c8a63}" +
      /* v105 压缩上下文：弹层内胶囊按钮 + 确认弹框。v316 按钮视格重做（用户规格）：
       * 全宽 40px 胶囊、无边框、中性深灰半透明底——暗色=白色叠加（hover 提亮/active 再亮一档），
       * 浅色=黑色叠加（hover/active 对应加深），html.dark 分组自动跟随明暗与 zai 主题；
       * 字号走 --ui-font-size 令牌（默认档恰 13px，随宿主界面字号设置缩放，overlay-ui §2）；
       * 文字色仍走 --color-foreground 正常前景；仅键盘聚焦给 focus-visible 焦点环
       * （宿主无 --color-focus-ring 变量，fallback 落实色）。弹框配色仍全量引用客户端语义变量。 */
      ".zu-compact-btn{display:flex;align-items:center;justify-content:center;gap:8px;box-sizing:border-box;" +
      "width:100%;min-width:0;height:40px;padding:0 12px;border:0;border-radius:9999px;" +
      "background:rgba(255,255,255,.065);color:var(--zu-ui-c-text,var(--color-foreground,#fafafa));" +
      "font-family:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);font-weight:600;line-height:1;white-space:nowrap;cursor:pointer;" +
      "transition:background-color .15s ease}" +
      ".zu-compact-btn:hover{background:rgba(255,255,255,.10)}" +
      ".zu-compact-btn:active{background:rgba(255,255,255,.14)}" +
      ".zu-compact-btn:focus-visible{outline:2px solid var(--color-focus-ring,#78aaff);outline-offset:2px}" +
      ".zu-compact-btn:disabled{opacity:.5;cursor:not-allowed}" +
      ".zu-compact-btn svg{width:18px;height:18px;flex:0 0 18px}" +
      ".zu-ext-ctx-btn{display:flex;align-items:center;justify-content:center;gap:5px;box-sizing:border-box;" +
      "width:100%;min-width:0;height:30px;padding:0 10px;border:1px solid rgba(255,255,255,.075);border-radius:8px;" +
      "background:rgba(255,255,255,.055);color:var(--zu-ui-c-text,var(--color-foreground,#fafafa));" +
      "font-family:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;" +
      "transition:background-color .15s ease,border-color .15s ease}" +
      ".zu-ext-ctx-btn:hover{background:rgba(255,255,255,.10);border-color:rgba(255,255,255,.14)}" +
      ".zu-ext-ctx-btn:active{background:rgba(255,255,255,.14)}" +
      ".zu-ext-ctx-btn:focus-visible{outline:2px solid var(--color-focus-ring,#78aaff);outline-offset:2px}" +
      ".zu-ext-ctx-btn svg{width:14px;height:14px;flex:0 0 14px;opacity:.82}" +
      ".zu-ext-ctx-btn:has(+ .zu-compact-btn){display:inline-flex;width:calc(50% - 3px);margin-right:6px;vertical-align:top}" +
      ".zu-ext-ctx-btn + .zu-compact-btn{display:inline-flex;width:calc(50% - 3px);height:30px;gap:5px;padding:0 10px;" +
      "border:1px solid rgba(255,255,255,.075);border-radius:8px;background:rgba(255,255,255,.055);" +
      "font-size:calc(var(--ui-font-size,14px) - 2px);font-weight:500;vertical-align:top;margin-top:0;" +
      "transition:background-color .15s ease,border-color .15s ease}" +
      ".zu-ext-ctx-btn + .zu-compact-btn:hover{background:rgba(255,255,255,.10);border-color:rgba(255,255,255,.14)}" +
      ".zu-ext-ctx-btn + .zu-compact-btn:active{background:rgba(255,255,255,.14)}" +
      ".zu-ext-ctx-btn + .zu-compact-btn svg{width:14px;height:14px;flex:0 0 14px;opacity:.82}" +
      "html:not(.dark) .zu-ext-ctx-btn,html:not(.dark) .zu-ext-ctx-btn + .zu-compact-btn{color:var(--zu-ui-c-text,var(--color-foreground,#171717));background:rgba(0,0,0,.04);border-color:rgba(0,0,0,.08)}" +
      "html:not(.dark) .zu-ext-ctx-btn:hover,html:not(.dark) .zu-ext-ctx-btn + .zu-compact-btn:hover{background:rgba(0,0,0,.075);border-color:rgba(0,0,0,.13)}" +
      "html:not(.dark) .zu-ext-ctx-btn:active,html:not(.dark) .zu-ext-ctx-btn + .zu-compact-btn:active{background:rgba(0,0,0,.11)}" +
      "html:not(.dark) .zu-compact-btn{background:rgba(0,0,0,.05)}" +
      "html:not(.dark) .zu-compact-btn:hover{background:rgba(0,0,0,.08)}" +
      "html:not(.dark) .zu-compact-btn:active{background:rgba(0,0,0,.12)}" +
      /* v193 布局：行上不得写任何 margin——宿主 body 的 space-y-3 是 Tailwind v4
       * :where() 零权重规则（margin-bottom 打在非末尾子元素上），自写 margin 会按
       * 类名权重压掉它（v190 的 6px 显挤、v192 的 margin:0 贴紧按钮都是这个坑）；
       * 不声明即回落容器原生 12px 节奏，与「平均缓存命中率」行距分割线同源。
       * 行内 flex 两端对齐，「调整」链接贴右缘。 */
      ".zu-ac-info{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:12px;line-height:1.4;opacity:.7}" +
      ".zu-ac-link{text-decoration:underline;cursor:pointer;opacity:.9;flex:none}" +
      ".zu-ac-link:hover{opacity:1;color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}" +
      /* v195 说明行：space-y v4 只写 margin-bottom，margin-top 无冲突可安全收紧间距 */
      ".zu-ac-hint{margin-top:-8px;font-size:11px;line-height:1.45;opacity:.6}" +
      /* v487 上下文构成明细增强：分项行悬停反馈 + 估算 Token 数（接管右侧百分比的 ml-auto） */
      "[data-zusage-bkd],[data-zusage-bkd-cache]{cursor:help;border-radius:4px;transition:background-color .12s ease}" +
      "[data-zusage-bkd]:hover,[data-zusage-bkd-cache]:hover{background:rgba(255,255,255,.05)}" +
      "html:not(.dark) [data-zusage-bkd]:hover,html:not(.dark) [data-zusage-bkd-cache]:hover{background:rgba(0,0,0,.04)}" +
      ".zu-ctx-bkd-tok{margin-left:auto;flex-shrink:0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-variant-numeric:tabular-nums;white-space:pre}" +
      ".zu-ctx-bkd-tok+span{margin-left:0!important;min-width:0!important}" +
      /* 模型选择器高峰期横条与悬停时段说明浮层
       * v546：右侧改倒计时胶囊（绝对时刻重算，见 11 分片 zuPeakCountdown）；
       * 容器查询只切后缀长短与隐藏，不做 JS 测量、不加高横条。 */
      ".zu-peak-banner{position:relative;display:flex;align-items:center;justify-content:space-between;gap:6px;margin:2px 4px 4px;padding:4px 8px;border-radius:6px;" +
      "color:var(--zu-ui-c-warning,var(--color-warning,#d97706));background:color-mix(in srgb,var(--zu-ui-c-warning,var(--color-warning,#d97706)) 13%,transparent);" +
      "border:1px solid color-mix(in srgb,var(--zu-ui-c-warning,var(--color-warning,#d97706)) 32%,transparent);" +
      "font-size:calc(var(--ui-font-size,14px) - 2px);font-weight:500;line-height:1.35;cursor:help;outline:none;" +
      "container-type:inline-size;container-name:zupeak}" +
      ".zu-peak-banner:focus-visible{box-shadow:0 0 0 2px color-mix(in srgb,var(--zu-ui-c-warning,var(--color-warning,#d97706)) 45%,transparent)}" +
      /* 右段容器自带 inline-flex，UA 的 [hidden]{display:none} 会被压掉，这里提权 */
      ".zu-peak-banner [hidden]{display:none!important}" +
      ".zu-peak-banner-lead{flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-peak-banner-right{display:inline-flex;align-items:center;gap:2px;flex:0 0 auto;white-space:nowrap}" +
      ".zu-peak-count{font-variant-numeric:tabular-nums;font-weight:600;line-height:inherit;padding:0 6px;border-radius:999px;" +
      "color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));" +
      "background:color-mix(in srgb,var(--zu-ui-c-warning,var(--color-warning,#d97706)) 30%,transparent)}" +
      ".zu-peak-banner-sub{font-weight:400;opacity:.9;white-space:nowrap}" +
      ".zu-peak-banner-sub2{display:none;font-weight:400;opacity:.9;white-space:nowrap}" +
      ".zu-peak-wait{font-weight:400;opacity:.9;white-space:nowrap}" +
      /* 窄宽降级（em 随 --ui-font-size 缩放）：先换短后缀，再只留状态 + 时间 */
      // 阈值按真实固有宽度实测（12px 字号）：长后缀整行需 249px 内容宽≈20.75em，短后缀「后错峰」需 201px≈16.75em；
      // 留 ~1px 余量并上取整 em，故 21em 换短后缀、17em 只留状态+时间（真实默认弹层 288px 宽→内容 238px，走短后缀档）。
      "@container zupeak (max-width:21em){.zu-peak-banner-sub{display:none}.zu-peak-banner-sub2{display:inline}}" +
      "@container zupeak (max-width:17em){.zu-peak-banner-sub2{display:none}}" +
      ".zu-peak-pop{display:none;position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:20;cursor:default;" +
      "padding:8px 10px;border-radius:8px;background:var(--zu-ui-c-surface-alt,var(--color-popover,var(--color-menu,#1e2028)));" +
      "color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));" +
      "box-shadow:0 8px 24px rgba(0,0,0,.28);font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);" +
      "font-size:calc(var(--ui-font-size,14px) - 2px);font-weight:400;line-height:1.5;white-space:normal}" +
      ".zu-peak-pop::before{content:'';position:absolute;left:0;right:0;top:-6px;height:6px}" +
      ".zu-peak-banner:hover .zu-peak-pop,.zu-peak-banner:focus-within .zu-peak-pop{display:block}" +
      ".zu-peak-pop-t{font-weight:600;color:var(--zu-ui-c-warning,var(--color-warning,#d97706));margin-bottom:2px}" +
      ".zu-peak-pop-s{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));margin-top:2px;font-size:calc(var(--ui-font-size,14px) - 3px)}" +
      ".zu-peak-pop-link{display:inline-block;margin-top:5px;color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));text-decoration:underline;cursor:pointer;font-size:calc(var(--ui-font-size,14px) - 3px);outline:none}" +
      ".zu-peak-pop-link:hover{opacity:.85}" +
      ".zu-peak-pop-link:focus-visible{outline:2px solid var(--zu-ui-c-accent,var(--color-brand,#57c7ff));outline-offset:2px;border-radius:3px}" +
      /* v190：高亮改琥珀左条+淡底（--color-brand 在宿主主题可能是白色系，描边观感像输入框焦点） */
      ".zu-settings label.zu-ac-flash{background:rgba(245,185,68,.10);box-shadow:inset 3px 0 0 #f5b944;" +
      "border-radius:6px;transition:background .3s,box-shadow .3s}" +
      ".zu-compact-dlg{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;" +
      "background:rgba(0,0,0,.6);animation:zuCptFade .1s ease-out}" +
      ".zu-compact-card{box-sizing:border-box;width:min(92vw,384px);padding:20px;border-radius:16px;" +
      "background:var(--zu-ui-c-surface-alt,var(--color-popover,#fff));color:var(--zu-ui-c-text,var(--color-foreground,#0a0a0a));" +
      "border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(0,0,0,.1)));box-shadow:0 25px 50px -12px rgba(0,0,0,.45);" +
      "font-family:inherit;font-size:14px;line-height:1.5;animation:zuCptZoom .1s ease-out}" +
      ".zu-compact-title{font-size:16px;font-weight:600}" +
      ".zu-compact-desc{padding-top:8px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zu-compact-desc b{color:var(--zu-ui-c-text,var(--color-foreground,#0a0a0a));font-weight:500;font-variant-numeric:tabular-nums}" +
      ".zu-compact-hint{margin-top:8px;font-size:12.5px;line-height:1.45;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));opacity:.85}" +
      ".zu-compact-err{display:none;margin-top:10px;padding:8px 10px;border-radius:8px;background:rgba(220,38,38,.1);color:#dc2626;font-size:13px}" +
      ".zu-compact-err.on{display:block}" +
      ".zu-compact-foot{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}" +
      ".zu-compact-foot button{height:36px;padding:0 16px;border-radius:8px;font-family:inherit;font-size:14px;cursor:pointer;" +
      "transition:background .15s,opacity .15s}" +
      ".zu-compact-cancel{background:transparent;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(0,0,0,.1)));color:var(--zu-ui-c-text,var(--color-foreground,#0a0a0a))}" +
      ".zu-compact-cancel:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,#e5e5e5))}" +
      ".zu-compact-ok{border:0;background:var(--zu-ui-c-primary,var(--color-primary,#0a0a0a));color:var(--zu-ui-c-on-primary,var(--color-primary-foreground,#fff))}" +
      ".zu-compact-ok:hover{opacity:.8}" +
      ".zu-compact-ok:disabled{opacity:.5;cursor:default}" +
      "@keyframes zuCptFade{from{opacity:0}to{opacity:1}}" +
      "@keyframes zuCptZoom{from{opacity:0;transform:scale(.95)}to{opacity:1;transform:scale(1)}}" +
      /* v779 胶囊皮（.zu-caps，行并入形态）——逐项对齐宿主原生胶囊 computed style（2026-12-13 活体基准：
       * h32 / pl8 pr10 / border 0.5px input-border / bg-input / blur(12px) 无 saturate / gap 6px / 14px foreground /
       * min-width:min-content / max-width 256px / 图标 16 / 次要 12px subtle tabular / hover=bg-input 50%+border-hover）。
       * 必须排在窄档收缩规则之后：胶囊皮恒按原生形态渲染（同特异性源序取胜），空间让位靠折叠而非字号收缩；
       * 也要排在 [data-zu-kind='row'] contents 规则之后（无关具体性，保持整组聚拢可读）。 */
      ".zusage-root.zu-caps{position:static;display:flex;width:max-content;max-width:100%;min-width:0;background:none;border:0;border-radius:0;padding:0;box-shadow:none;backdrop-filter:none;-webkit-backdrop-filter:none;z-index:auto;gap:8px}" +
      ".zusage-root.zu-caps .zu-main{justify-content:flex-start;flex:0 1 auto;overflow-x:auto;gap:8px}" +
      ".zusage-root.zu-caps .zu-main>:first-child{margin-left:0}" +
      ".zusage-root.zu-caps .sep{display:none!important}" +
      ".zusage-root.zu-caps .zu-main>.it{display:inline-flex;align-items:center;min-width:min-content;max-width:256px;height:32px;padding:0 10px 0 8px;border-radius:9999px;border:0.5px solid var(--zu-ui-c-input-border,var(--color-input-border,var(--color-border,transparent)));background:var(--zu-ui-c-input,var(--color-input,var(--color-background,#13161e)));background-clip:border-box;box-shadow:var(--shadow-composer-soft,none);gap:6px;font-size:var(--ui-font-size,14px);color:var(--zu-ui-c-text,var(--color-foreground,#fff))}" +
      /* Quota Monitor 1.1 R2：多来源额度格带预算标记时不受单枚胶囊 256px 帽——宽度由组内预算约束（原生行余量，见 11 分片 quotaBarSync）；
         量不到余量时不带标记，仍受 256px 帽兜底。 */
      ".zusage-root.zu-caps .zu-main>.it.zu-qbar[data-zusage-budget=\"1\"]{max-width:none}" +
      ".zusage-root.zu-caps .zu-main>.it:hover,.zusage-root.zu-caps .zu-main>.it:focus-visible,.zusage-root.zu-caps .zu-main>.it[aria-expanded='true']{background:color-mix(in srgb,var(--zu-ui-c-input,var(--color-input,var(--color-background,#13161e))) 50%,transparent);border-color:var(--zu-ui-c-border-hover,var(--color-border-hover,#ffffff26))}" +
      ".zusage-root.zu-caps .zu-main>.it .v{overflow:hidden;text-overflow:ellipsis}" +
      ".zusage-root.zu-caps .zu-main>.it .dim{font-size:calc(var(--ui-font-size,14px) - 2px);font-variant-numeric:tabular-nums;flex:0 0 auto}" +
      ".zusage-root.zu-caps .zu-main>.it .ico{width:16px;height:16px}" +
      /* 速度格固定占位宽（防流式抖动）在胶囊形态下内容左聚、右侧留白——居中展示。
       * 内距需压过速度槽规则（:not(.zu-pill)+:not([data-zu-speed-min]) 特异性 (0,6,0) 的 padding 0/0），
       * 同构加 caps 类反超，且排在其后（源序保险） */
      ".zusage-root.zu-caps .zu-main>.it.zu-speed{justify-content:center}" +
      ".zusage-root.zu-caps .zu-main>.it.zu-speed:not([data-zu-speed-min='1']){padding-left:8px;padding-right:10px}" +
      ".zusage-root.zu-caps .zu-more,.zusage-root.zu-caps .zu-gear{height:32px;min-width:32px;padding:0 10px 0 8px;border-radius:9999px;border:0.5px solid var(--zu-ui-c-input-border,var(--color-input-border,var(--color-border,transparent)));background:var(--zu-ui-c-input,var(--color-input,var(--color-background,#13161e)));box-shadow:var(--shadow-composer-soft,none);gap:6px;font-size:var(--ui-font-size,14px);color:var(--zu-ui-c-text,var(--color-foreground,#fff))}" +
      ".zusage-root.zu-caps .zu-more:hover,.zusage-root.zu-caps .zu-more[aria-expanded='true'],.zusage-root.zu-caps .zu-gear:hover{background:color-mix(in srgb,var(--zu-ui-c-input,var(--color-input,var(--color-background,#13161e))) 50%,transparent);border-color:var(--zu-ui-c-border-hover,var(--color-border-hover,#ffffff26))}" +
      /* ⚙ 纯图标钮不吃共享的不对称内距：胶囊皮 8/10 是给「图标+尾文」的格与 ⋯（右侧多出的留白给文字），
       * ⚙ 只有 14px 图标，8/10 会让墨迹偏左 2px（2026-12-14 真机实测 leftGap 8.5 / rightGap 10.5）。
       * 9/9 恰好 32px 盒居中；须排在共享皮规则之后（同特异性源序取胜） */
      ".zusage-root.zu-caps .zu-gear{padding:0 9px}";

    /* 结构：条撑满卡片宽后 .zu-main 占满剩余宽、条目+分隔线默认 space-between 均匀分布
     * （v226 可经 ⚙「水平对齐」改居左/居右，均分仍为缺省），⚙ 落在最右缘（内容超宽时分级收缩、
     * 极限右缘渐隐 .zu-clip）；面板 fixed 挂 body，由 position*Panel 按条矩形定位在条上方（v80 迁移，见挂载处注） */
    var bar = document.createElement("div");
    bar.className = "zusage-root";
    bar.setAttribute("data-zusage-slot", String(slot));   // v169：多实例去重判据（Windows 最小化/还原双条 dedup 用）
    if (slot === 0) bar.id = "zusage-bar";
    bar.style.display = "none";   // 定位成功前不显示（避免占位）
    bar.innerHTML = '<span class="zu-main">…</span>' +
      '<button type="button" class="zu-more" aria-label="' + L("查看更多状态", "More status items") + '" aria-expanded="false" aria-haspopup="menu" aria-controls="zu-more-panel-' + slot + '">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg><span class="zu-more-count" aria-hidden="true"></span></button>' +
      '<button type="button" class="btn zu-gear" aria-label="' + L("打开状态条设置", "Open status bar settings") + '" aria-expanded="false" aria-haspopup="dialog">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M9.5 2h5l.6 2.5 1.7 1 2.5-.7 2.5 4.4-1.9 1.8v2l1.9 1.8-2.5 4.4-2.5-.7-1.7 1-.6 2.5h-5l-.6-2.5-1.7-1-2.5.7-2.5-4.4L4.1 13v-2L2.2 9.2l2.5-4.4 2.5.7 1.7-1z"/><circle cx="12" cy="12" r="3.5"/></svg>' +
      '<span class="zu-gear-dot" aria-hidden="true"></span></button>';
    var morePanel = document.createElement("div");
    morePanel.className = "zu-more-panel";
    morePanel.id = "zu-more-panel-" + slot;
    morePanel.setAttribute("role", "menu");
    document.body.appendChild(morePanel);
    /* v757：窄宽探针的常驻容器（消费在 12 分片 trackOverflowPass）。探针是条面的克隆，要进文档才量得出宽。原实现挂在
     * bar.parentElement（宿主主区域容器内）：每插一次整棵主区域重算样式；直接挂 body 也不行——移除后 body 的全部
     * 子树在下一帧重算（真机 A/B：原挂法每次约 48ms；直挂 body 读取只要 7ms、但移除后的刷新 28～39ms；挂进常驻容器
     * 全程 5～10ms；三种挂法量出的宽度逐格相等）。所以挂进这个随实例创建一次的空容器：测量只在它内部增删节点，
     * 不触发任何祖先的样式失效。零尺寸、不可见、不接收事件；随实例 dispose 摘除。 */
    var probeHost = document.createElement("div");
    probeHost.className = "zu-probe-host";
    probeHost.setAttribute("aria-hidden", "true");
    probeHost.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none";
    document.body.appendChild(probeHost);
    var ariaLiveState = document.createElement("span");
    ariaLiveState.className = "zu-sr-only";
    ariaLiveState.setAttribute("role", "status");
    ariaLiveState.setAttribute("aria-live", "polite");
    ariaLiveState.setAttribute("aria-atomic", "true");
    bar.appendChild(ariaLiveState);
    var panel = document.createElement("div");
    panel.className = "panel zu-settings";
    /* issue #55：这三个 var 必须先于下方 buildPanel() 的调用完成赋值——var 只提升声明不提升
     * 赋值，而 buildPanel → syncUpdate 首轮执行就会读它们（赋值语句曾排在调用点之后，
     * v1.5.2 首轮读到 undefined 抛 TypeError 拖垮实例创建）。配套函数是声明有提升，留在原位。 */
    var srcListSig = "", sourceFeedback = {};
    var SRC_FIELD_LABELS = {
      apiKey: L("API Key", "API Key"), cookie: L("控制台 Cookie", "Console Cookie"), token: L("Token", "Token"),
      accessKeyId: L("AccessKeyId", "AccessKeyId"), secretAccessKey: L("SecretAccessKey", "SecretAccessKey"),
      planCredits: L("套餐 Credits 总量", "Plan credits"), planStart: L("计费锚日 YYYY-MM-DD", "Billing anchor day"),
    };
    var PROGRESS_STAGES = ["download", "verify", "install", "sync"];
    function settingRow(input, title, note) {
      return '<label>' + input + '<span>' + title + '<em>' + note + '</em></span></label>';
    }
    /* v202 更新日志卡片骨架（随语言由 buildPanel 重建；内容由 syncNotes 按状态幂等填充） */
    function notesCardHtml() {
      return '<div class="zu-settings-card zu-notes-card">' +
      '<div class="zu-notes-head"><span class="zu-notes-title">' + L("更新日志", "Release notes") + '</span>' +
      '<span class="zu-notes-badge"></span>' +
      '<button type="button" class="zu-notes-back" hidden></button>' +
      '<button type="button" class="zu-notes-history-btn" hidden>' + L("历史版本", "Version history") + '</button></div>' +
      '<div class="zu-notes-meta" role="status" aria-live="polite"></div>' +
      '<div class="zu-notes-body" aria-busy="false"></div>' +
      '<div class="zu-notes-foot">' +
      '<button type="button" class="zu-notes-toggle" hidden></button>' +
      '<button type="button" class="zu-notes-link" hidden></button>' +
      '<button type="button" class="zu-notes-retry" hidden>' + L("重试", "Retry") + '</button></div>' +
      '<div class="zu-notes-history" hidden></div></div>';
    }
    /* 更新日志卡片运行态（必须在下方早期 buildPanel() 调用前赋值——var 不提升初始值，issue #55 同款时序） */
    var notesSel = { version: "", explicit: false };   // 用户粘性选择：explicit 时轮询不切回默认
    var notesReqSeq = 0, notesListSeq = 0;
    var notesLoadedVersion = "", notesAutoTriedVersion = "", notesRequestedAt = 0;
    var NOTES_LOADING_TIMEOUT_MS = 120000;   // 回执丢失（切页/销毁静默丢弃）时由轮询驱动的 syncNotes 降级为可重试
    var notesResult = null, notesError = null;   // 与 notesLoadedVersion 配对的最近一次拉取结果
    var notesExpanded = false, notesBodySig = "";
    var notesHistory = null, notesHistoryError = null, notesHistoryState = "", notesHistorySig = "";
    /* ---------- 分区导航（v100，ZCode 设置侧栏同款交互）：左栏三组、内容区单分区显隐 ---------- */
    var ZU_NAV_GROUPS = [
      { id: "basics", zh: "基础", en: "Basics" },
      { id: "data", zh: "数据与统计", en: "Data & stats" },
      { id: "maint", zh: "维护", en: "Maintenance" },
    ];
    var ZU_SECTIONS = [
      { id: "display", group: "basics", zh: "状态条显示", en: "Display items",
        icon: '<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>' },
      { id: "general", group: "basics", zh: "通用", en: "General",
        icon: '<path d="M4 7h4m5 0h7M4 17h9m5 0h2"/><circle cx="10.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>' },
      { id: "theme", group: "basics", zh: "主题", en: "Theme",
        icon: '<circle cx="12" cy="12" r="8"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>' },
      { id: "rotator", group: "basics", zh: "状态轮播", en: "Status rotator",
        icon: '<path d="M12 2v4m0 12v4M4.93 4.93l2.83 2.83m8.48 8.48l2.83 2.83M2 12h4m12 0h4M4.93 19.07l2.83-2.83m8.48-8.48l2.83-2.83"/>' },
      { id: "mascot", group: "basics", zh: "像素伙伴", en: "Pixel mascot",
        icon: '<rect x="5" y="6" width="14" height="10" rx="2"/><circle cx="9.5" cy="11" r="1"/><circle cx="14.5" cy="11" r="1"/><path d="M8 16v3m8-3v3M3 10h2m14 0h2"/>' },
      { id: "enhance-provider", group: "basics", zh: "提示词增强", en: "Prompt enhancement",
        icon: '<path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z"/>' },
      { id: "zcode-enhance", group: "basics", zh: "ZCode 增强", en: "ZCode enhancements",
        icon: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>' },
      { id: "stats", group: "data", zh: "回答统计", en: "Reply statistics",
        icon: '<path d="M4 4v16h16M8 16v-4m5 4V7m5 9v-6"/>' },
      { id: "quota", group: "data", zh: "套餐额度", en: "Plan quota",
        icon: '<path d="M4.2 18a9 9 0 1 1 15.6 0M12 13l4-4M6 18h12"/><circle cx="12" cy="13" r="1"/>' },
      { id: "quotaDetail", group: "data", zh: "套餐额度详情", en: "Quota details",
        icon: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>' },
      { id: "resmon", group: "data", zh: "资源与性能中心", en: "Resources & performance",
        icon: '<path d="M2 12h5l3-7 4 14 3-7h5"/>' },
      { id: "market", group: "data", zh: "市场行情", en: "Market quotes",
        icon: '<path d="M3 17l5-5 4 4 8-8"/>' },
      { id: "accountHub", group: "data", zh: "账号管家", en: "Account hub",
        icon: '<circle cx="9" cy="7" r="4"/><path d="M2 21v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2"/><path d="M16 3.5a4 4 0 0 1 0 7"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/>' },
      { id: "update", group: "maint", zh: "插件更新", en: "Plugin updates",
        icon: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 21H3v-5"/>' },
      { id: "mobile", group: "maint", zh: "移动端远程控制", en: "Mobile remote control",
        icon: '<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M11 18h2"/>' },
      { id: "about", group: "maint", zh: "关于数据", en: "About the data",
        icon: '<circle cx="12" cy="12" r="9"/><path d="M11 11h1v6m-1 0h3m-2-10v.1"/>' },
    ];
    /* v497 功能显示配置：本端 supportsFeature
     * 由 00 分片适配接线提供；切片沙箱缺该函数时按桌面语义视为支持（行为与旧夹具一致）。 */
    function zuFeatOn(id) {
      return typeof supportsFeature === "function" ? supportsFeature(id) === true : true;
    }
    /* v497 分区可见性（statusbar-cross-platform-architecture.md（git 历史） B 阶段）：分区按本端
     * supportsFeature 收缩，全部子项隐藏的分区不进导航；记住的选中分区被隐藏时回退首个
     * 可见分区。mobile 分区的脚本链接是独立功能项（两端都支持），推送管理隐藏后仍有内容。
     * resmon / accountHub / mascot / market 没有独立功能 ID：资源中心与账号管家依赖桌面主进程，像素伙伴
     * 依赖桌面输入卡，行情分区依赖运行目录 market-config.json 主进程动作——四者同以 mobileMode 收缩（与各分片自身的移动端早退同一口径）。
     * zcode-enhance 同此口径（v582）：功能依赖桌面
     * 宿主的 v4 队列面板与渲染端 fiber，远控页没有这些宿主结构。 */
    function zuSectionMobileOnly(id) {
      return (id === "resmon" || id === "accountHub" || id === "mascot" || id === "zcode-enhance" || id === "market") && typeof mobileMode !== "undefined" && mobileMode;
    }
    function zuSectionVisible(id) {
      if (zuSectionMobileOnly(id)) return false;
      if (id === "mobile") return zuFeatOn("manageRelayPush") || zuFeatOn("mobileScriptLink");
      if (id === "quota" || id === "quotaDetail") return zuFeatOn("planQuota");
      if (id === "update") return zuFeatOn("pluginUpdates");
      if (id === "enhance-provider") return zuFeatOn("promptEnhance");
      /* 主题中心只在主进程广告了 theme 能力、client 在用时才有入口：更新后完全重启前（新浮层配旧引导层）
       * 或主题域没起来时，入口不出现——否则分区里是一排能点却没接线的开关与按钮。能力到来或消失时
       * themeCapabilityChanged 按 zuThemeNavAtBuild 的变化重建面板补上或撤下入口。 */
      if (id === "theme") return typeof zuThemeClient !== "undefined" && !!zuThemeClient;
      return true;
    }
    /* 隐藏分区的 opening tag 属性：不可见时恒 hidden（不被 secOpen 的「当前页」判定翻回可见），
     * 且不与 secOpen 叠加成 `hidden hidden`。 */
    function secHiddenAttr(id) {
      return zuSectionVisible(id) ? secOpen(id) : " hidden";
    }
    function activeSettingsSec() {
      for (var i = 0; i < ZU_SECTIONS.length; i++) {
        if (ZU_SECTIONS[i].id === state.settingsSec && zuSectionVisible(state.settingsSec)) return state.settingsSec;
      }
      /* 已选分区被隐藏时回退首个可见分区；全部隐藏的极端夹具返回空串，导航与分区正文一致全隐藏。 */
      for (var j = 0; j < ZU_SECTIONS.length; j++) if (zuSectionVisible(ZU_SECTIONS[j].id)) return ZU_SECTIONS[j].id;
      return "";
    }
    function secOpen(id) { return activeSettingsSec() === id ? "" : " hidden"; }
    var zuThemeNavAtBuild = false, zuThemePaneBusy = true;
    function navHtml() {
      var active = activeSettingsSec();
      var html = '<nav class="zu-settings-nav" aria-label="' + L("设置分区", "Settings sections") + '">';
      for (var g = 0; g < ZU_NAV_GROUPS.length; g++) {
        var grp = ZU_NAV_GROUPS[g], gid = "zu-navgroup-" + grp.id;
        html += '<div class="zu-settings-navgroup" role="group" aria-labelledby="' + gid + '">' +
          '<div class="zu-navcap" id="' + gid + '">' + L(grp.zh, grp.en) + '</div>';
        for (var s = 0; s < ZU_SECTIONS.length; s++) {
          var it = ZU_SECTIONS[s];
          if (it.group !== grp.id || !zuSectionVisible(it.id)) continue;
          html += '<button type="button" class="zu-navitem" data-sec="' + it.id + '"' + (it.id === active ? ' aria-current="page"' : '') +
            ' title="' + L(it.zh, it.en) + '" aria-label="' + L(it.zh, it.en) + '"><span class="zu-nav-ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">' + it.icon + '</svg></span>' +
            '<span class="zu-nav-label">' + L(it.zh, it.en) + '</span>' +
            (it.id === "update" ? '<span class="zu-nav-dot" aria-hidden="true"></span>' : '') + '</button>';
        }
        html += '</div>';
      }
      return html + '</nav>';
    }
    /* 增强厂商预设（地址/协议参考 cc-switch opencodeProviderPresets 的「模型厂商」分组，仅预填地址与协议，不含 Key 与模型） */
    var ZU_EP_PRESETS = [
      { group: "Baidu Qianfan Token Plan", items: [["qianfan", "Baidu Qianfan Token Plan", "https://qianfan.baidubce.com/v2/tokenplan/personal", "openai-chat-completions"]] },
      { group: "BaiLing", items: [["bailing", "BaiLing", "https://api.ant-ling.com/v1", "openai-chat-completions"]] },
      { group: "BytePlus", items: [["byteplus", "BytePlus", "https://ark.ap-southeast.bytepluses.com/api/coding/v3", "openai-chat-completions"]] },
      { group: "DeepSeek", items: [["deepseek", "DeepSeek", "https://api.deepseek.com/v1", "openai-chat-completions"]] },
      { group: L("火山引擎", "Volcengine"), items: [
        ["volc-agent", L("火山 Agent Plan", "Volcengine Agent Plan"), "https://ark.cn-beijing.volces.com/api/plan/v3", "openai-chat-completions"],
        ["volc-coding", L("火山 Coding Plan", "Volcengine Coding Plan"), "https://ark.cn-beijing.volces.com/api/coding/v3", "openai-chat-completions"],
        ["volc-doubao", "Doubao", "https://ark.cn-beijing.volces.com/api/v3", "openai-chat-completions"]] },
      { group: "Kimi", items: [
        ["kimi-cn", "Kimi（月之暗面）", "https://api.moonshot.cn/v1", "openai-chat-completions"],
        ["kimi-intl", "Kimi Global", "https://api.moonshot.ai/v1", "openai-chat-completions"],
        ["kimi-coding", "Kimi For Coding", "https://api.kimi.com/coding/v1", "anthropic-messages"],
        ["kimi-coding-intl", "Kimi For Coding Global", "https://api.kimi.ai/coding/v1", "anthropic-messages"]] },
      { group: "Longcat", items: [["longcat", "Longcat", "https://api.longcat.chat/openai/v1", "openai-chat-completions"]] },
      { group: "MiniMax", items: [
        ["minimax-cn", "MiniMax", "https://api.minimax.cn/v1", "openai-chat-completions"],
        ["minimax-intl", "MiniMax Global", "https://api.minimax.io/v1", "openai-chat-completions"]] },
      { group: L("千问AI平台", "Qianwen"), items: [
        ["qianwen-payg", L("千问AI平台", "Qianwen"), "https://maas.qianwenaiapi.com/compatible-mode/v1", "openai-chat-completions"],
        ["qianwen-token", L("千问AI平台 Token Plan", "Qianwen Token Plan"), "https://token-plan.maas.qianwenaiapi.com/apps/anthropic/v1", "anthropic-messages"]] },
      { group: "QwenCloud", items: [
        ["qwen-payg", "QwenCloud", "https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1", "openai-chat-completions"],
        ["qwen-coding", "QwenCloud For Coding", "https://coding-intl.dashscope.aliyuncs.com/apps/anthropic/v1", "anthropic-messages"],
        ["qwen-token", "QwenCloud Token Plan", "https://token-plan.maas.qwencloudapi.com/apps/anthropic/v1", "anthropic-messages"]] },
      { group: "StepFun", items: [["stepfun-cn", "StepFun", "https://api.stepfun.com/step_plan/v1", "openai-chat-completions"]] },
      { group: "StepFun Step Plan", items: [["stepfun-plan", "StepFun Step Plan", "https://api.stepfun.com/step_plan/v1", "openai-chat-completions"]] },
      { group: "StreamLake", items: [
        ["streamlake-cn", "StreamLake", "https://wanqing.streamlakeapi.com/api/gateway/v1/endpoints", "openai-chat-completions"],
        ["streamlake-intl", "StreamLake Global", "https://vanchin.streamlake.ai/api/gateway/v1/endpoints", "openai-chat-completions"]] },
      { group: L("腾讯云", "Tencent Cloud"), items: [
        ["tencent-plan", "Tencent Token Plan", "https://api.lkeap.cloud.tencent.com/plan/v3", "openai-chat-completions"],
        ["tencent-pro", "Tencent Token Plan Enterprise Pro", "https://tokenhub.tencentmaas.com/plan/v3", "openai-chat-completions"],
        ["tencent-intl", "Tencent Token Plan (Intl)", "https://tokenhub-intl.tencentcloudmaas.com/plan/v3", "openai-chat-completions"]] },
      { group: "Xiaomi MiMo", items: [
        ["mimo-payg", "Xiaomi MiMo", "https://api.xiaomimimo.com/v1", "openai-chat-completions"],
        ["mimo-token", "Xiaomi MiMo Token Plan", "https://token-plan-cn.xiaomimimo.com/v1", "openai-chat-completions"]] },
      { group: "Zhipu GLM", items: [
        ["zhipu-cn", "Zhipu GLM", "https://open.bigmodel.cn/api/coding/paas/v4", "openai-chat-completions"],
        ["zhipu-intl", "Z.ai (GLM)", "https://api.z.ai/api/coding/paas/v4", "openai-chat-completions"]] }
    ];

    function barOrderSettingsHtml() {
      var ico = typeof zuIcon === "function" ? zuIcon : function () { return ""; };   // v784：VM 切片沙箱无 00-ui-a 成员（overlay-ui §1），排序卡图标统一走此别名
      /* 行说明沿用旧六条 settingRow 文案（v352 迁移，不丢失）；图标与条面各格同 path
       * （07 分片 it(ico(...)) 处，两处需同步改）。格名走 00 分片 ZU_BAR_TITLES 共享表。 */
      var descs = {
        speed: ["实时生成速度（tok/s），完成后为会话平均", "Live tok/s while generating; session average once settled"],
        turn: ["当轮回复的 tokens、缓存命中率与请求次数", "Tokens, cache hit rate and requests of this reply"],
        win: ["当前会话的 tokens、轮数与请求次数", "Tokens, turns and requests in this session"],
        today: ["今天所有会话的消耗", "Usage across all sessions today"],
        proj: ["本项目所有会话的消耗（含子代理），按目录归属", "Usage across all sessions in this project (sub-agents incl.), grouped by directory"],
          tools: ["悬停查看各工具明细与错误", "Hover for per-tool details and errors"],
          sub: ["悬停或点击状态条上的子代理查看统计", "Hover or click the bar item for sub-agent stats"],
          sysmon: ["实时监控本机 CPU、内存和磁盘资源", "Live local CPU, memory and disk monitoring"],
          quota: ["开启后在状态条显示额度格（与「显示位置」互不影响，可并存）；只显示勾选的供应商（不勾则只显示当前套餐）", "When on, a quota item shows on the status bar (independent of Placement, they coexist); check extra providers to show (only the current plan when none are checked)"]
        };
        var icons = {
          speed: '<path d="M13.5 2 3.5 13.5H11L10 22l10.5-12H13l.5-8z"/>',
          turn: '<path d="M5 3.5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-6.5 4V5.5a2 2 0 0 1 1.5-2z"/><path d="M7.5 8.5h9m-9 4h6"/>',
          win: '<path d="M7.5 3h12a2 2 0 0 1 2 2v10M4.5 7h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8l-5.5 2V9a2 2 0 0 1 2-2z"/>',
          today: '<rect x="3" y="4.5" width="18" height="17" rx="2.5"/><path d="M7.5 2.5v4m9-4v4M3 10h18m-13.5 4h2m5 0h2m-9 4h2m5 0h2"/>',
          proj: '<path d="M3.5 6.5a2 2 0 0 1 2-2h4.2l2 2h7.3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2z"/>',
          tools: '<path d="M14.5 2.5a6 6 0 0 0-5.6 8.1L3.3 16.2a3.2 3.2 0 0 0 4.5 4.5l5.6-5.6a6 6 0 0 0 8.1-5.6l-4.1 3-3.8-3.8 3-4.1a6 6 0 0 0-2.1-2.1z"/>',
          sub: '<circle cx="5" cy="5" r="3"/><circle cx="19" cy="8" r="3"/><circle cx="5" cy="19" r="3"/><path d="M5 8v8m0-4h9a5 5 0 0 0 5-1"/>',
          sysmon: '<rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M9 21h6m-3-4v4"/>',   // v356：与条面 sysmon 格/0 分片 SYSMON_ICONS.monitor 同 path
          quota: '<path d="M12 3 3 8l9 5 9-5-9-5Z"/><path d="m3 13 9 5 9-5"/><path d="m3 17 9 5 9-5"/>'   // issue 982：与条面额度 chip 的 zu-qico 同 path（堆叠层＝套餐额度）
        };
      var result = '<div class="zu-layout-card">' +
        '<div class="zu-layout-head"><strong>' + L("状态栏项目排序与优先级", "Item order & priority") + '</strong>' +
        '<span class="zu-layout-head-actions">' +
        '<button type="button" class="zu-csdiv-add" data-zu-csdiv-add="1" title="' + L("在最后一个格后加一条胶囊分界线（仅并入状态胶囊行时显示；最多 4 条，行内可再移）", "Adds a capsule divider after the last item (shown when merged into the status capsule row; up to 4, movable afterwards)") + '">' + ico("scissors", 12) + ' ' + L("胶囊分界", "Divider") + '</button>' +
        '<button type="button" class="zu-layout-reset" title="' + L("仅还原显示顺序与优先级，不影响显示开关等其它设置", "Restores item order and priority only; display toggles are not touched") + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>' + L("重置", "Reset") + '</button></span></div>' +
        '<div class="zu-layout-note">' + L("拖拽排序；空间不足时优先折叠低优先级项目，仍可通过「···」查看；也可用 ↑↓ 键盘排序。「ZCode 原生胶囊」行是分界锚：它上面的格排系统胶囊之前、下面的排之后；「✂」行在胶囊之间加一条弱分界线。", "Drag to reorder; when space runs short, lower-priority items fold first and stay reachable under More. Arrow buttons sort with the keyboard too. The \"ZCode native capsules\" row is the boundary anchor: items above it render before the system capsules, items below after. A \"✂\" row adds a weak divider between capsules.") + '</div>' +
        '<div class="zu-layout-list" role="list">';
      var order = Array.isArray(state.barOrder) ? state.barOrder : Object.keys(ZU_BAR_TITLES);
      var priorities = state.barPriority || {};
      /* v779 胶囊分界伪行：「ZCode 原生胶囊」锚行与 ✂ 分界行，锚定到格键、随格移动。
       * ↑↓ 移锚（到相邻格，越端点即最前/最后），× 删除（仅 ✂ 行）。图标走 zuIcon 注册表
       * （00-ui-a，经 ico 别名守卫），不在本分片新增 svg 字面量（UI 棘轮按文件计数） */
      var csNativeAfter = state.csNativeAfter || "__end__";
      var csDivs = Array.isArray(state.csDivs) ? state.csDivs : [];
      function zuMarkActions(upAttr, downAttr, delAttr) {
        return '<span class="zu-layout-actions">' +
          '<button type="button" class="zu-layout-action" ' + upAttr + ' aria-label="' + L("上移", "Move up") + '">' + ico("up", 12) + '</button>' +
          '<button type="button" class="zu-layout-action" ' + downAttr + ' aria-label="' + L("下移", "Move down") + '">' + ico("down", 12) + '</button>' +
          (delAttr ? '<button type="button" class="zu-layout-action" ' + delAttr + ' aria-label="' + L("删除胶囊分界", "Remove divider") + '">' + ico("x", 12) + '</button>' : '') +
          '</span>';
      }
      function nativeMarkHtml() {
        function visChip(type, label) {
          var hidden = (state.csNativeHide || []).indexOf(type) >= 0;
          return '<button type="button" class="zu-caps-vis' + (hidden ? " zu-caps-vis-off" : "") + '" data-zu-caps-vis="' + type + '" aria-pressed="' + (hidden ? "false" : "true") + '" title="' + (hidden ? L("点按显示", "Click to show") : L("点按隐藏", "Click to hide")) + '">' + label + '</button>';
        }
        return '<div class="zu-layout-row zu-layout-mark" role="listitem">' +
          '<span class="zu-layout-grip" aria-hidden="true">' + ico("scissors", 13) + '</span>' +
          '<div class="zu-layout-info"><span class="zu-layout-ico" aria-hidden="true">' + ico("capsules", 16) + '</span>' +
          '<span class="zu-layout-name"><b>' + L("ZCode 原生胶囊", "ZCode native capsules") + '</b><small>' + L("点下面的类型可隐藏 / 显示对应的系统胶囊；上面的格排它之前，下面的格排它之后", "Click a type below to hide / show that system capsule; items above render before it, items below after") + '</small>' +
          '<span class="zu-caps-vis-row">' +
          visChip("goal", L("目标", "Goal")) +
          visChip("todo", L("待办", "Todos")) +
          visChip("git", L("文件变更", "Changes")) +
          visChip("activity", L("活动历史", "Activity")) +
          '</span></span></div>' +
          '<span></span><span></span>' +
          zuMarkActions('data-zu-cs-shift="native" data-zu-cs-dir="-1"', 'data-zu-cs-shift="native" data-zu-cs-dir="1"', null) +
          '</div>';
      }
      function divMarkHtml(key) {
        return '<div class="zu-layout-row zu-layout-mark" role="listitem">' +
          '<span class="zu-layout-grip" aria-hidden="true">' + ico("scissors", 13) + '</span>' +
          '<div class="zu-layout-info"><span class="zu-layout-ico" aria-hidden="true">' + ico("dividerLine", 16) + '</span>' +
          '<span class="zu-layout-name"><b>' + L("胶囊分界", "Capsule divider") + '</b><small>' + L("在这里画一条弱分界线，把前后的胶囊群分开", "Draws a weak divider line separating the capsule groups here") + '</small></span></div>' +
          '<span></span><span></span>' +
          zuMarkActions('data-zu-cs-shift="div" data-zu-cs-dir="-1" data-zu-cs-key="' + key + '"', 'data-zu-cs-shift="div" data-zu-cs-dir="1" data-zu-cs-key="' + key + '"', 'data-zu-csdiv-del="' + key + '"') +
          '</div>';
      }
      /* 「套餐额度」行下的供应商多选列表（开关关着时整块隐藏、节点保留，显隐由 09 分片 syncQuotaBarToggle 对齐；
       * 行内容由 syncQuotaPinnedList 按 id 对账填入） */
      function quotaPinListHtml(hidden) {
        return '<div class="zu-quota-pinned-wrap" role="group"' + (hidden ? ' hidden' : '') + ' aria-label="' + L("要显示的供应商", "Providers to show") + '">' +
          '<div class="zu-quota-pinned-cap">' + L("要显示的供应商", "Providers to show") + L("（已配置的供应商；最多 16 个，只显示勾选的）", " (configured providers; up to 16, only checked ones show)") + '</div>' +
          '<div class="zu-quota-pinned-list" role="list" aria-label="' + L("要显示的供应商，按显示顺序排列", "Providers to show in display order") + '"></div>' +
          '<div class="zu-pin-limit" role="status" tabindex="-1" hidden></div></div>';
      }
      if (csNativeAfter === "__start__") result += nativeMarkHtml();
      var nativeRendered = csNativeAfter === "__start__";
      order.forEach(function (key, i) {
        if (key === "sysmon" && typeof supportsFeature === "function" && !supportsFeature("systemStatus")) return;
        var t = ZU_BAR_TITLES[key] || [key, key];
        var title = L(t[0], t[1]);
        var d = descs[key] || ["", ""];
        var prioVal = priorities[key] || "normal";
        /* 「套餐额度」行是真开关（状态条上的额度格），独立于 ⚙「显示位置」——工具栏 / 浮窗照常按位置显示，
         * 两者可并存；不走 data-k（那是 state.show 的显隐键），读写与回填在 09 分片的 .zu-layout-quota 专分支。
         * 套餐额度功能在本端不可用或被隐藏时该行无开关。速度格固定显示，无开关。 */
        var quotaRow = key === "quota", quotaFeat = !quotaRow ||
          ((typeof zuFeatOn !== "function" || zuFeatOn("planQuota")) && (typeof zuFeatureEnabled !== "function" || zuFeatureEnabled("planQuota")));
        var noToggle = key === "speed" || (quotaRow && !quotaFeat);
        var quotaOn = quotaRow && quotaFeat && !!state.quotaBarOn;
        /* v359 五区 Grid：手柄|信息组(图标+名称+说明)|显示开关或固定徽标|优先级|上下排序。
         * 名称区 label 经 for/id 与开关显式关联（点名称即切换，id 带 slot 保多实例唯一）；
         * speed 行信息组用 div（无可关联开关），固定语义收进徽标 title。 */
        result += '<div class="zu-layout-row" role="listitem" draggable="true" data-zu-layout-key="' + key + '">' +
          '<span class="zu-layout-grip" aria-hidden="true"><svg viewBox="0 0 10 16" fill="currentColor" aria-hidden="true">' +
          '<circle cx="2.5" cy="3" r="1.4"/><circle cx="7.5" cy="3" r="1.4"/>' +
          '<circle cx="2.5" cy="8" r="1.4"/><circle cx="7.5" cy="8" r="1.4"/>' +
          '<circle cx="2.5" cy="13" r="1.4"/><circle cx="7.5" cy="13" r="1.4"/></svg></span>' +
          (noToggle
            ? '<div class="zu-layout-info" title="' + title + L("：", ": ") + L(d[0], d[1]) + '">'
            : '<label class="zu-layout-info" for="zu-show-' + slot + '-' + key + '" title="' + title + L("：", ": ") + L(d[0], d[1]) + '">') +
          '<span class="zu-layout-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + (icons[key] || "") + '</svg></span>' +
          '<span class="zu-layout-name"><b>' + title + '</b><small>' + L(d[0], d[1]) + '</small></span></' + (noToggle ? "div" : "label") + '>' +
          (key === "speed"
            ? '<span class="zu-layout-fixed" title="' + L("始终显示：有有效速度数据即保留，空间不足时最后折叠", "Always shown: kept whenever a live speed sample exists; folded last when space runs out") + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8h.01M12 11v5"/></svg>' + L("固定", "Fixed") + '</span>'
            : quotaRow
            ? (quotaFeat ? '<input type="checkbox" id="zu-show-' + slot + '-quota" class="zu-layout-vis zu-layout-quota" data-zu-quota-toggle="1"' + (quotaOn ? ' checked' : '') + ' aria-label="' + title + '">' : '')
            : '<input type="checkbox" id="zu-show-' + slot + '-' + key + '" class="zu-layout-vis" data-k="' + key + '"' + (state.show[key] ? ' checked' : '') + ' aria-label="' + title + '">') +
          '<span class="zu-layout-prio" role="radiogroup" data-zu-priority="' + key + '" aria-label="' + title + L(" 优先级", " priority") + '">' +
          [["high", L("高", "High")], ["normal", L("普通", "Normal")], ["low", L("低", "Low")]].map(function (opt) {
            return '<label><input type="radio" name="zu-prio-' + slot + '-' + key + '" value="' + opt[0] + '"' +
              (prioVal === opt[0] ? ' checked' : '') + (key === "speed" ? ' disabled' : '') +
              '><span>' + opt[1] + '</span></label>';
          }).join("") + '</span>' +
          '<span class="zu-layout-actions">' +
          '<button type="button" class="zu-layout-action" data-zu-shift="-1" aria-label="' +
          L("上移 ", "Move up ") + title + '"' + (i === 0 ? ' disabled' : '') + '><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg></button>' +
          '<button type="button" class="zu-layout-action" data-zu-shift="1" aria-label="' +
          L("下移 ", "Move down ") + title + '"' + (i === order.length - 1 ? ' disabled' : '') + '><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg></button></span>' +
          '</div>';
        if (quotaRow && quotaFeat) result += quotaPinListHtml(!quotaOn);   // 供应商列表紧跟「套餐额度」行（开关关着时整块隐藏，节点保留）
        if (key === csNativeAfter) { result += nativeMarkHtml(); nativeRendered = true; }
        if (csDivs.indexOf(key) >= 0) result += divMarkHtml(key);
      });
      if (!nativeRendered) result += nativeMarkHtml();   // __end__ 或锚格被特性过滤（如 sysmon）时兜底排末尾
      return result + '</div></div>';
    }
    /* v356 系统状态配置卡（issue #338）：排序卡下方的独立区域。控件值一律取自
     * state.sysmonCfg（buildPanel 重建/syncPanel 双回填）；预览行用真实采样（无帧显
     * 「采集中…」，不用演示数字冒充），由 sysmonTick 每帧原地更新。事件走 09 分片
     * panel 级 change 委托（.zu-syscfg-* 类分派）。 */
    function sysmonSettingsHtml() {
      /* 切片沙箱纪律：state.sysmonCfg/sysFrame 可能缺字段（VM 夹具/旧代际），一律守卫回退 */
      var c = (state.sysmonCfg && state.sysmonCfg.thresholds) ? state.sysmonCfg : normalizeSysmonCfg(null);
      var sysFrameL = (typeof sysFrame !== "undefined") ? sysFrame : null;
      if (typeof sysmonInstanceFrame === "function") sysFrameL = sysmonInstanceFrame();
      var th = c.thresholds;
      function item(cls, attr, label, checked) {
        return '<label class="zu-syscfg-item"><input type="checkbox" class="' + cls + '" ' + attr + (checked ? " checked" : "") + '><span>' + label + "</span></label>";
      }
      /* 数字输入框 + 固定单位后缀（v362：% / 秒不随输入变化）；.zu-syscfg-thc 包裹居中。
       * data-th/data-sysm/class 契约与 09 分片委托、09 回填共用，勿单方面改名。 */
      function numBox(cls, val, min, max, step, label, thKey, unit) {
        return '<span class="zu-syscfg-thc"><input type="number" class="zu-syscfg-num ' + cls + '" min="' + min + '" max="' + max + '" step="' + (step || 1) + '" value="' + val + '"' +
          (thKey ? ' data-th="' + thKey + '"' : "") + (label ? ' aria-label="' + label + '"' : "") + ">" +
          (unit ? '<span class="zu-syscfg-unit">' + unit + "</span>" : "") + "</span>";
      }
      var previewHtml = (typeof sysmonPreviewHtml === "function")
        ? sysmonPreviewHtml(c, sysFrameL) : (sysmonFaceHtml(c, sysFrameL, "full") || '<span class="zu-sys-dim">—</span>');
      /* 阈值关系非法（LS 遗留/他窗旧值）初始即提示；09 change 后按 state 重算同一文案 */
      var thIssues = (typeof sysThresholdIssues === "function") ? sysThresholdIssues(c) : [];
      var thErrHtml = thIssues.length
        ? '<div class="zu-syscfg-therr" data-zu-sys-therr>' + thIssues.join(L("；", "; ")) + "</div>"
        : '<div class="zu-syscfg-therr" data-zu-sys-therr hidden></div>';
      return '<div class="zu-layout-card zu-syscfg">' +
        '<div class="zu-layout-head"><strong>' + L("系统状态", "System status") + '</strong><span class="zu-syscfg-sub">' + L("监控运行 ZCode 的本机", "Monitors the machine running ZCode") + "</span></div>" +
        '<div class="zu-layout-note">' + L("按设置频率采样本机 CPU、内存及磁盘资源；全部显示项关闭或无窗口订阅时自动停表。", "Samples this machine's CPU, memory and disk at the configured rate; sampling stops automatically when all metrics are off or nothing subscribes.") + "</div>" +
        '<div class="zu-syscfg-prev" aria-hidden="true">' + previewHtml + "</div>" +
        '<div class="zu-syscfg-cap">' + L("监控指标", "Metrics") + "</div>" +
        '<div class="zu-syscfg-row"><span class="zu-syscfg-v">' +
        item("zu-syscfg-m", 'data-sysm="cpu"', "CPU", c.metrics.cpu) +
        item("zu-syscfg-m", 'data-sysm="mem"', L("内存", "Memory"), c.metrics.mem) +
        item("zu-syscfg-m", 'data-sysm="disk"', L("磁盘", "Disk"), c.metrics.disk) +
        "</span></div>" +
        '<div class="zu-syscfg-cap">' + L("显示方式", "Display") + "</div>" +
        '<div class="zu-syscfg-row"><span class="zu-syscfg-k">' + L("显示格式", "Format") + '</span><span class="zu-syscfg-v">' +
        '<select class="zu-syscfg-fmt">' +
        '<option value="auto"' + (c.format === "auto" ? " selected" : "") + ">" + L("自动适配（推荐）", "Auto (recommended)") + "</option>" +
        '<option value="full"' + (c.format === "full" ? " selected" : "") + ">" + L("完整显示", "Full") + "</option>" +
        '<option value="compact"' + (c.format === "compact" ? " selected" : "") + ">" + L("紧凑显示", "Compact") + "</option>" +
        '<option value="minimal"' + (c.format === "minimal" ? " selected" : "") + ">" + L("极简显示", "Minimal") + "</option>" +
        "</select></span></div>" +
        '<div class="zu-syscfg-note">' + L("自动适配：空间充足时显示完整（CPU 23% · MEM 10.2/16G · DISK 187G），变窄依次切换紧凑（内存显百分比）与极简（只显数值）。", "Auto: full layout when there is room (CPU 23% · MEM 10.2/16G · DISK 187G), switching to compact (memory as %) and then minimal (values only) as space narrows.") + "</div>" +
        '<div class="zu-syscfg-cap">' + L("采样频率", "Sampling") + "</div>" +
        '<div class="zu-syscfg-row"><span class="zu-syscfg-k">' + L("刷新间隔", "Intervals") + '</span><span class="zu-syscfg-v">' +
        '<span class="zu-syscfg-pair"><span class="zu-syscfg-lbl">' + L("CPU / 内存", "CPU / memory") + "</span>" +
        numBox("zu-syscfg-int", Math.round(c.intervalMs / 1000), 2, 60, 1, L("CPU/内存 采样秒数", "CPU/memory seconds"), "", L("秒", "s")) + "</span>" +
        '<span class="zu-syscfg-pair"><span class="zu-syscfg-lbl">' + L("磁盘", "Disk") + "</span>" +
        numBox("zu-syscfg-dint", Math.round(c.diskIntervalMs / 1000), 30, 600, 10, L("磁盘 采样秒数", "disk seconds"), "", L("秒", "s")) + "</span>" +
        "</span></div>" +
        '<div class="zu-syscfg-cap">' + L("磁盘监控范围", "Disk scope") + "</div>" +
        '<div class="zu-syscfg-row"><span class="zu-syscfg-v">' +
        item("zu-syscfg-vol", 'data-sysm="projectVol"', L("当前项目卷", "Project volume"), c.projectVol) +
        item("zu-syscfg-vol", 'data-sysm="systemVol"', L("系统卷", "System volume"), c.systemVol) +
        "</span></div>" +
        '<div class="zu-syscfg-note">' + L("可同时监控两个目标；同一挂载点或同一设备的重复卷自动去重。", "Both targets can be on at once; duplicate volumes on the same mount point or device are deduplicated.") + "</div>" +
        '<hr class="zu-syscfg-div">' +
        '<div class="zu-syscfg-caprow"><span class="zu-syscfg-cap">' + L("阈值预警", "Thresholds") + "</span>" +
        item("zu-syscfg-warn", "", L("颜色提示", "Color hints"), c.warnColors) + "</div>" +
        '<div class="zu-syscfg-ths">' +
        '<span class="zu-syscfg-thh">' + L("监控指标", "Metric") + '</span>' +
        '<span class="zu-syscfg-thh">' + L("预警阈值", "Warn") + '</span>' +
        '<span class="zu-syscfg-thh">' + L("危险阈值", "Crit") + "</span>" +
        '<span class="zu-syscfg-thl">' + L("CPU 使用率", "CPU usage") + "</span>" +
        numBox("zu-syscfg-th", th.cpuWarn, 1, 100, 1, "CPU warn %", "cpuWarn", "%") +
        numBox("zu-syscfg-th", th.cpuCrit, 1, 100, 1, "CPU critical %", "cpuCrit", "%") +
        '<span class="zu-syscfg-thl">' + L("内存使用率", "Memory usage") + "</span>" +
        numBox("zu-syscfg-th", th.memWarn, 1, 100, 1, "Memory warn %", "memWarn", "%") +
        numBox("zu-syscfg-th", th.memCrit, 1, 100, 1, "Memory critical %", "memCrit", "%") +
        '<span class="zu-syscfg-thl">' + L("磁盘可用率", "Disk free") + "</span>" +
        numBox("zu-syscfg-th", th.diskFreeWarn, 0, 100, 1, "Disk free warn %", "diskFreeWarn", "%") +
        numBox("zu-syscfg-th", th.diskFreeCrit, 0, 100, 1, "Disk free critical %", "diskFreeCrit", "%") +
        thErrHtml +
        "</div>" +
        '<div class="zu-syscfg-note">' + L("CPU/内存按使用率（≥触发），磁盘按可用率（≤触发）；阈值含边界值。", "CPU/memory by usage (≥ triggers), disk by free ratio (≤ triggers); thresholds are inclusive.") + "</div>" +
        "</div>";
    }
    /* 面板文案可随语言重建（事件走 panel 级委托，重建不丢监听） */
    /* v779（issue 903）：输入框药丸布局三组单选（⚙ 面板显示分区）。行骨架复用 .zu-theme-options；
     * 选中态随本函数生成（buildPanel 重建即按 state 重画），change 接线在 09 分片 zu-cs-choice 分支。 */
    function zuCsRadioHtml(group, val, zh, en) {
      var cur = group === "layout" ? state.csLayout : group === "divider" ? state.csDivider : state.csPillMode;
      return '<label><input type="radio" class="zu-cs-choice" name="zu-cs-' + group + '-' + slot + '" data-cs="' + group + '" value="' + val + '"' + (cur === val ? " checked" : "") + '><span>' + L(zh, en) + '</span></label>';
    }
    function zuCsPrefsHtml() {
      return '<div class="zu-cs-block">' +
      '<div class="zu-theme-title">' + L("输入框药丸布局", "Composer pill layout") + '</div>' +
      '<div class="zu-theme-options" role="radiogroup" aria-label="' + L("布局模式", "Layout mode") + '">' +
      zuCsRadioHtml("layout", "auto", "并入状态胶囊行", "Status capsules") +
      zuCsRadioHtml("layout", "standalone", "保持独立状态行", "Standalone row") + '</div>' +
      settingRow('<input type="checkbox" class="zu-cs-merge">', L("合并速度状态", "Merge speed capsule"), L("并入状态胶囊行时，把「生成速度」与它后面的一格合在同一枚胶囊里，中间以细线分隔；后面那格被折叠时不合并。仅并入状态胶囊行生效。", "When merged into the status capsule row, \"Generation speed\" shares one capsule with the cell right after it, separated by a hairline; no merge while that cell is folded. Applies to the status-capsule-row form only.")) +
      '<div class="pnote">' + L("仅药丸样式生效（上方「状态条样式」选「药丸」时可选）。默认「并入状态胶囊行」：整条胶囊以独立胶囊形态并入输入卡顶部的原生状态胶囊行（与目标/待办/git 等系统胶囊肩并肩，插件簇在左、弱分界线隔开），空间不足自动让位、按优先级折叠；宿主没有胶囊行时在输入框上方自建一条同款式胶囊行（观感同并入，宿主行出现即自动并回），找不到输入卡结构时才回退悬浮胶囊。胶囊群分界与显隐在下方「状态栏项目排序与优先级」卡里调。", "Pill style only (selectable when \"Status bar style\" above is set to \"Pill\"). \"Status capsules\" (default): the pill merges as individual capsules into the host's native composer status row (shoulder to shoulder with goal/todos/git system capsules; plugin capsules on the left, weak divider in between), yielding and folding by priority as space runs out; when the host has no status row the plugin renders its own identical row above the input box (same look as merging; it merges back automatically once the host row appears), falling back to the floating pill only when no input card structure can be found. Capsule-group dividers and per-capsule visibility live in the item order card below.") + '</div></div>';
    }
    /* v779 胶囊分界/显隐块门控：仅药丸样式可选（非药丸置灰禁点，切样式即时同步） */
    function zuCsBlockSync() {
      var block = panel.querySelector(".zu-cs-block");
      /* v784：typeof 守卫——VM 切片沙箱（cmdk-widen 等）的 panel 桩对未知选择器返回非 DOM 对象 */
      if (block && typeof block.setAttribute === "function") block.setAttribute("data-off", state.theme === "pill" ? "0" : "1");
    }
    function buildPanel() {
      var oldBody = panel.querySelector(".zu-settings-body");
      var scrollTop = oldBody ? oldBody.scrollTop : 0;
      var epDraft = typeof epCaptureDraft === "function" ? epCaptureDraft() : null;
      if (typeof epTestStop === "function" && typeof epTest !== "undefined" && epTest && epTest.id) epTestStop(L("测试已取消。", "Test cancelled."));
      panel.innerHTML =
      '<div class="zu-settings-head"><div class="phead">' + L("状态条设置", "Status bar settings") + '<span class="pver zu-settings-version"></span></div>' +
      '<button type="button" class="zu-settings-close" aria-label="' + L("关闭设置", "Close settings") + '">✕</button></div>' +
      '<div class="zu-settings-layout">' + navHtml() +
      '<div class="zu-settings-body" tabindex="0" role="region" aria-label="' + L("状态条设置选项", "Status bar settings options") + '">' +
      '<section class="zu-settings-section" data-sec="display"' + secOpen("display") + '><div class="cap">' + L("状态条显示", "Display items") + '</div><div class="zu-settings-card">' +
      '<div class="zu-theme-title">' + L("状态语言", "Status language") + '</div>' +
      '<div class="zu-settings-langs"><label><input type="radio" name="zu-lang" value="zh"><span>中文</span></label>' +
      '<label><input type="radio" name="zu-lang" value="en"><span>English</span></label></div>' +
      '<div class="zu-theme-title">' + L("状态条样式", "Status bar style") + '</div>' +
      '<div class="zu-theme-options" role="radiogroup" aria-label="' + L("状态条样式", "Status bar style") + '">' +
      '<label><input type="radio" class="zu-theme-choice" name="zu-theme-' + slot + '" value="default"><span>' + L("默认", "Default") + '</span></label>' +
      '<label><input type="radio" class="zu-theme-choice" name="zu-theme-' + slot + '" value="pill"><span>' + L("药丸", "Pill") + '</span></label>' +
      '<label><input type="radio" class="zu-theme-choice" name="zu-theme-' + slot + '" value="compact"><span>' + L("精简", "Compact") + '</span></label></div>' +
      '<div class="pnote">' + L("精简：隐藏悬浮条，生成速度移到输入框工具行前导区（Git 状态左侧），悬停它可看速度卡，点卡内标题旁的设置图标（没有历史轮次数据时——首轮对话完成前或远程分栏——是卡底的「打开设置」按钮）或右键它可打开本设置。六个格全部关闭时自动转为精简，重新打开任一格即恢复原样式。", "Compact: hides the floating bar; the generation speed moves into the composer toolbar's leading group (left of the Git status chip) — hover it for the speed card, then click the settings icon next to the card title (when there is no turn history yet — before the first turn completes or in a remote split — use the Open settings button at the bottom of the card) or right-click it to open these settings. With all six cells off the style switches to Compact automatically, and restores once any cell is turned back on.") + '</div>' +
      '<div class="zu-just-block"' + (state.theme === "default" ? '' : ' style="display:none"') + '>' +
      '<div class="zu-theme-title">' + L("水平对齐", "Horizontal alignment") + '</div>' +
      '<div class="zu-theme-options" role="radiogroup" aria-label="' + L("水平对齐", "Horizontal alignment") + '">' +
      '<label><input type="radio" class="zu-just-choice" name="zu-just-' + slot + '" value="between"' + (state.barJust === "between" ? " checked" : "") + '><span>' + L("均分对齐", "Space between") + '</span></label>' +
      '<label><input type="radio" class="zu-just-choice" name="zu-just-' + slot + '" value="start"' + (state.barJust === "start" ? " checked" : "") + '><span>' + L("居左对齐", "Align left") + '</span></label>' +
      '<label><input type="radio" class="zu-just-choice" name="zu-just-' + slot + '" value="end"' + (state.barJust === "end" ? " checked" : "") + '><span>' + L("居右对齐", "Align right") + '</span></label></div>' +
      '<div class="pnote">' + L("仅默认样式生效：均分为格铺满整条，居左/居右时格靠一侧聚拢，⚙ 齿轮仍在最右。", "Applies to the Default style only: space between spreads the cells across the bar; left/right packs them to one side — the gear stays at the far right.") + '</div></div>' +
      zuCsPrefsHtml() +
      barOrderSettingsHtml() +
      ((typeof supportsFeature !== "function" || supportsFeature("systemStatus")) ? sysmonSettingsHtml() : "") +
      settingRow('<input type="checkbox" data-k="subRate">', L("子代理行内速率", "Sub-agent row rate"), L("在会话流的 Agent 工具行内实时显示各子代理 tok/s（运行期估算，完成后切换为真实平均速率；悬停看明细）。默认开启。", "Shows each sub-agent's live tok/s inside its Agent tool row (running estimate, actual average after completion; hover for details). On by default.")) +
      settingRow('<input type="checkbox" data-k="wfChip">', L("工作流卡汇总", "Workflow card summary"), L("在会话流的工作流卡片上显示 token 合计与聚合速率（完成态，每次执行结算后更新；悬停看各执行者明细）。默认开启。", "Shows token total and aggregate rate on workflow cards in the conversation (settled data, refreshed as each ask completes; hover for per-actor details). On by default.")) +
      ((typeof supportsFeature !== "function" || supportsFeature("gitStatus")) ? settingRow('<input type="checkbox" data-k="git">', L("Git 状态", "Git status"), L("工具行显示当前分支、↑领先 ↓落后与未提交改动（+插入行 -删除行 ?未跟踪）；优先挂在「电脑操作」右侧，缺失时留在左侧操作区末尾；仅本地仓库", "Branch, ↑ahead ↓behind and uncommitted changes (+ins -del ?untracked) in the toolbar; beside Computer Use, or at the end of the left action group when unavailable; local repositories only")) : "") +
      '</div></section>' +
      '<section class="zu-settings-section" data-sec="general"' + secOpen("general") + '><div class="cap">' + L("通用", "General") + '</div><div class="zu-settings-card">' +
      settingRow('<input type="text" class="zu-ctxov" inputmode="numeric" aria-label="' + L("上下文窗口", "Context window") + '" placeholder="' + L("自动（按模型）", "Auto (model)") + '">', L("上下文窗口", "Context window"), L("留空自动识别，优先使用客户端数值；手动值以 token 为单位，按整数读取", "Leave empty for automatic detection, preferring the client value; manual values are read as integer tokens")) +
      (zuFeatOn("nativeContext") ? settingRow('<input type="checkbox" class="zu-ctx-enh">', L("上下文按钮增强", "Context button enhancement"), L("在输入框上下文按钮上显示环形用量填充、档位颜色与百分比；关闭即还原原生形态（重置卡徽标不受影响）。默认开启。", "Adds a ring fill, tier color and percentage to the context button; off restores the native look (reset card badge is unaffected). On by default.")) : "") +
      (zuFeatOn("nativeContext") ? settingRow('<input type="checkbox" class="zu-ctx-bkd">', L("上下文构成明细增强", "Context breakdown details"), L("在「上下文容量」弹层的各构成项右侧补充估算 Token 数（如 24.28万 · 74.7%），悬停某一行时显示该项的大白话说明与减负建议；关闭即还原原生仅百分比展示。默认开启。", "Adds estimated token counts next to each item in the context-usage popup (e.g. 242.8K · 74.7%) and shows a plain-language explanation with space-saving tips on hover; off restores the native percentage-only rows. On by default.")) : "") +
      (zuFeatOn("compactAction") ? settingRow('<input type="checkbox" class="zu-cpt-btn">', L("压缩上下文按钮", "Compact context button"), L("在「上下文容量」弹层内显示「压缩上下文」按钮（点击后需二次确认，把会话历史总结压缩以释放上下文窗口）。关闭即不再显示；自动压缩阈值行不受影响，位置上移补位。默认开启。", "Shows the Compact context button inside the context-usage popup (with a confirmation step that summarizes the conversation to free context window space). Off hides it; the auto-compact threshold row is unaffected and moves up into the button's place. On by default.")) : "") +
      /* v504（issue #541）：左侧导航「上下文洞察」入口的显隐开关。远控页面没有桌面主进程，不渲染这一行；
         下方状态行只在旧主进程（冷文件未重启）不推 insightsEntryEnabled 时显示重启提示（同移动端推送开关） */
      (typeof mobileMode !== "undefined" && mobileMode ? "" :
        settingRow('<input type="checkbox" class="zu-insights-entry">', L("显示「上下文洞察」入口", "Show Context Insights entry"), L("在左侧主导航「插件市场」下方显示「上下文洞察」入口（跨会话用量总览）。默认开启；关闭只隐藏这一个入口，「上下文组成」标签页、/context 命令与「上下文明细」按钮不受影响。切换后数秒内生效，无需重启 ZCode。", "Shows the Context Insights entry (cross-session usage overview) in the left navigation below the plugin market. On by default; turning it off hides only this entry. The Context tab, the /context command and the Context details button stay available. Takes effect within seconds, no restart needed.")) +
        '<div class="pnote zu-insights-entry-status" role="status" aria-live="polite"></div>') +
      /* v684：更新后自动第二跳开关（默认关——修复链「自动修复后不替用户重启」是明文规则，显式开启即豁免）。
         远控页面没有桌面主进程，不渲染这一行；状态行只在旧主进程（冷文件未重启）不推 healSecondJumpEnabled 时提示重启 */
      (typeof mobileMode !== "undefined" && mobileMode ? "" :
        settingRow('<input type="checkbox" class="zu-heal-second-jump">', L("更新后自动重启以装载状态栏", "Auto-restart once after updates to load the status bar"), L("ZCode 更新自动重启后，状态栏有时要再启动一次才出现。开启后，插件会等会话静默约 5 分钟后温和地自动重启一次 ZCode 补上（会提前弹通知）。默认关闭；关闭时更新后需手动再启动一次 ZCode。", "Sometimes the status bar needs one more launch after a ZCode update. When enabled, the plugin gently restarts ZCode once after your sessions have been quiet for about five minutes to bring it back (with a notification first). Off by default; when off, start ZCode once more manually after an update.")) +
        '<div class="pnote zu-heal-second-jump-status" role="status" aria-live="polite"></div>') +
      settingRow('<input type="checkbox" class="zu-cost-enable">', L("预估费用", "Estimated cost"), L("悬停本轮/会话累计/项目累计/今日合计时显示按 models.dev 官方模型价格估算的费用（USD×汇率折 ¥；无汇率时显示 $ 原值；模型匹配不到价格按默认均价估算）。启动后每 12 小时静默同步一次价表与汇率，只下载不上传，可在配置文件关闭。默认开启。", "Shows estimated cost when hovering the stat cells, priced at official models.dev rates (USD × exchange rate as ¥; falls back to $ without a rate; unmatched models use a default average). The price table and FX rate sync silently every 12h after startup — download only, nothing uploaded; can be disabled in the config file. On by default.")) +
      /* 性能洞察（V4.4 Turn Lens Compact）：HUD 是速度格悬停的唯一正式视图（§23 经典速度卡退役），
       * 不再有模式与采样开关；偏好键 zusage3.hudMode／zusage3.hudLive 的残留值不读不写（迁移幂等）。 */
      settingRow('<input type="checkbox" class="zu-tip-click">', L("点击激活悬浮窗口", "Click to open popups"), L("开启后状态条统计卡与子代理面板改为点击才打开（再点同一格、按 Escape、点击空白处或移出条面收起）；关闭时按下方「悬停显示延迟」悬停显示。键盘 Tab 聚焦两种模式下都即时打开。默认关闭。", "On: bar stat cards and the sub-agent panel open on click only (click the same cell again, press Escape, click blank space or move off the bar to close); off: they show on hover after the delay set below. Keyboard Tab focus opens immediately in both modes. Off by default.")) +
      settingRow('<select class="zu-tip-hover-ms" aria-label="' + L("悬停显示延迟", "Hover popup delay") + '"><option value="100">' + L("100 毫秒", "100 ms") + '</option><option value="500">' + L("500 毫秒（默认）", "500 ms (default)") + '</option><option value="1000">' + L("1000 毫秒", "1000 ms") + '</option><option value="1500">' + L("1500 毫秒", "1500 ms") + '</option><option value="2000">' + L("2000 毫秒", "2000 ms") + '</option></select>', L("悬停显示延迟", "Hover popup delay"), L("鼠标停在格子上满该时长才弹出悬停明细，快速划过不再误触发。默认 500 毫秒，可选 100/500/1000/1500/2000。条面统计格与子代理预览、工具行的 Git/额度/重置卡/增强记录/系统状态/速率 chip、消息流内的子代理速率、工作流卡与状态面板行提示同受此门槛；键盘 Tab 聚焦不受影响。", "The tooltip opens only after the pointer rests this long, so sweeping past no longer triggers it. Default 500 ms; options are 100/500/1000/1500/2000. Covers the bar stat cells and sub-agent preview, the toolbar Git/quota/reset/enhance/system/speed chips, and the in-flow sub-agent rate, workflow-card and status-panel-row hints; keyboard Tab focus is unaffected.")) +
      // 两张卡共用桌面引擎能力门控，模型卡由 syncCompactModelControls 单独显隐。
      (zuFeatOn("autoCompactThreshold") ?
      '</div><div class="zu-settings-card zu-ac-card" role="group" aria-label="' + L("自动压缩上下文阈值注入", "Auto-compact context threshold injection") + '">' +
      settingRow('<input type="checkbox" class="zu-ac-enable">', L("自动压缩上下文阈值注入", "Auto-compact context threshold injection"), L("自定义自动压缩的触发点，默认为上下文窗口的约 83%。开关对新会话生效，数值修改即时生效。仅支持桌面客户端内置引擎。", "Customize when automatic compaction starts (about 83% of the context window by default). The switch applies to new sessions; value changes take effect immediately. Desktop engine only.")) +
      settingRow('<span class="zu-ac-pair"><select class="zu-ac-mode" aria-label="' + L("阈值模式", "Threshold mode") + '"><option value="percent">' + L("百分比（%）", "Percent (%)") + '</option><option value="tokens">' + L("Token 数", "Tokens") + '</option></select><input type="text" class="zu-ac-value" inputmode="numeric" aria-label="' + L("压缩上下文阈值数值", "Context compaction threshold value") + '" placeholder="' + L("留空=跟随引擎默认", "Empty = engine default") + '"></span>', L("压缩上下文阈值", "Context compaction threshold"), L("百分比填 30–99，Token 数至少 100k（支持 k/M）。留空跟随引擎默认值。", "Enter 30–99 for percent or at least 100k tokens (k/M supported). Leave blank for the engine default.")) +
      '<div class="zu-ac-status" role="status"></div></div>' +
      '<div class="zu-settings-card zu-cm-wrap" role="group" aria-label="' + L("独立压缩模型", "Separate compaction model") + '" hidden>' +
        '<div class="zu-ep-row zu-cm-head"><strong>' + L("独立压缩模型", "Separate compaction model") + '</strong>' +
        '<button type="button" class="zu-cm-fetch zu-ep-secondary" aria-live="polite">' + L("获取模型列表", "Fetch models") + '</button></div>' +
        '<div class="pnote">' + L("手动、自动和超窗压缩都用所选模型生成摘要，不改变会话主模型。跨服务商需确认，不可用时回退到会话模型。首次安装补丁后，新会话生效。", "Use this model for manual, automatic and overflow summaries without changing the chat model. Switching providers requires confirmation. Falls back to the session model if unavailable. A newly installed patch applies to new sessions.") + '</div>' +
        settingRow('<select class="zu-cm-model" aria-label="' + L("压缩模型", "Compaction model") + '"></select>', L("压缩模型", "Compaction model"), "") +
        settingRow('<select class="zu-cm-level" aria-label="' + L("压缩思考强度", "Compaction reasoning effort") + '"></select>', L("压缩思考强度", "Compaction reasoning effort"), L("留在默认档位时，由所选模型决定思考强度。", "Uses the model’s default unless overridden.")) +
      '</div><div class="zu-settings-card">' : "") +
      /* 万/亿开关只在中文界面出现（英文始终 K/M/B，见 fmt），因此文案不走 L() */
      (state.lang === "en" ? "" : settingRow('<input type="checkbox" class="zu-cn-num">', "中文单位（万/亿）", "token 数量以万/亿显示，默认开启")) +
      settingRow('<input type="checkbox" class="zu-force-kmb">', L("强制 K/M/B 单位", "Force K/M/B units"), L("token 数量使用 K/M/B，默认关闭；不影响请求数和 Git 计数。", "Use K/M/B for token amounts; off by default. Request and Git counts are unaffected.")) +
      /* v754（重放 12-07 的 v658+v660）：事件归约器实时速度开关（v645 加于「ZCode 增强」分区）迁入通用分区，
         排在「开发者：悬浮窗常驻」之前——后者保持通用分区末位（v297.3，12-05 用户要求）；偏好默认开（opt-out）。 */
      settingRow('<input type="checkbox" class="zu-ev-speed">', L("事件归约器实时速度", "Event-reducer live speed"), L("实验性（RaxBox Foundation S05/S07）：开启后，生成中的速度估算改从事件归约器读取（同一快照流经最小事件归约，不引入新请求或后台任务）；关闭或归约器无实时速率时与旧的直读完全一致。默认开启，需要重新绑定会话（切换会话）后生效。", "Experimental (RaxBox Foundation S05/S07): when on, the in-progress speed estimate is read from an event reducer (same snapshot stream via minimal event reduction; no new requests or background tasks); when off — or when the reducer has no live rate — behavior is identical to the legacy direct read. On by default; takes effect after the session store rebinds (e.g. switching sessions).")) +
      /* v297.3：开发者调试开关——tooltip 常驻（移出条面/窗口不自动关闭，Escape 仍可关）；挪到通用分区末位（12-05 用户要求） */
      settingRow('<input type="checkbox" class="zu-dev-keep-tip">', L("开发者：悬浮窗常驻", "Developer: keep tooltip visible"), L("开启后悬浮窗移出条面/移出窗口都不会自动关闭，用于截图与布局调试定位；按 Escape 或点击「关闭设置」等既有入口仍可关闭。仅调试用途，常开会影响日常使用。默认关闭。", "On: the tooltip stays open when the pointer leaves the bar or the window, for screenshot and layout debugging; Escape and the usual close paths still work. Debugging aid only — leaving it on gets in the way of daily use. Off by default.")) +
      '</div></section>' +
      (typeof zuRotatorSectionHtml === "function" ? zuRotatorSectionHtml(secOpen("rotator") === "") : "") +
      '<section class="zu-settings-section" data-sec="mascot"' + secHiddenAttr("mascot") + '><div class="zu-mascot-heading"><div class="cap">' + L("像素伙伴", "Pixel mascot") + '</div>' +
      '<button type="button" class="zu-mascot-guide zu-mascot-preset-btn">' + L("怎么和宠物互动？ ↗", "How to interact with pets ↗") + '</button></div>' +
      /* v574 Pet 3.0 三 Tab 紧凑设置中心：Tab 条 + 管理/预览/互动设置三 pane。
       * 行为全在 05-pet-center-ui.js（zuPetCenter：Tab 内存态、列表搜索/筛选/分页、单宠预览、行为配置回填）；
       * 本分片承载静态骨架与文案（随语言重建）。预览只在活动 Tab（离开/关闭/语言重建立即释放，
       * zuMascotStopPreview 归还样式表）；「我的宠物」按新规格置顶（原 v555 顺序随之调整）。
       * 旧锚点类名（.zu-pet-* / .zu-mascot-*）全部保留，09 委托与 05-pet-library-ui 回填契约不变。 */
      '<div class="zu-pet3-root">' +
      '<div class="zu-pet3-tabs" role="tablist">' +
      '<button type="button" class="zu-pet3-tab" data-pane="manage" aria-selected="true" aria-controls="zu-pet3-pane-manage">' + L("宠物管理", "Manage pets") + '</button>' +
      '<button type="button" class="zu-pet3-tab" data-pane="preview" aria-selected="false" aria-controls="zu-pet3-pane-preview">' + L("动画预览", "Animations") + '</button>' +
      '<button type="button" class="zu-pet3-tab" data-pane="settings" aria-selected="false" aria-controls="zu-pet3-pane-settings">' + L("互动设置", "Interaction") + '</button></div>' +
      '<div class="zu-pet3-pane" data-pane="manage" id="zu-pet3-pane-manage">' +
      '<div class="zu-settings-card zu-pet-card zu-pet3-petcard" hidden>' +
      '<div class="zu-pet-head"><span class="zu-pet-title">' + L("我的宠物", "My pets") + '</span>' +
      '<span class="zu-pet-count"></span>' +
      '<button type="button" class="zu-pet-add">' + (typeof zuIcon === "function" ? zuIcon("plus", 14) : "") + L("添加宠物", "Add a pet") + '</button></div>' +
      '<div class="zu-pet-status" role="status" aria-live="polite"></div>' +
      /* v558 内置宠横幅：外壳静态 hidden，由 05-pet-library-ui 按「在库未启用且未关闭」回填（种子幂等/关闭语义不变） */
      '<div class="zu-pet-builtin" hidden><span class="zu-pet-builtin-text">' +
      L("内置宠物「", "Built-in pet \u201c") + '<span class="zu-pet-builtin-name"></span>' +
      L("」已就绪，一键启用。", "\u201d is ready \u2014 enable it with one click.") + '</span>' +
      '<button type="button" class="zu-pet-builtin-on">' + L("一键启用", "Enable") + '</button>' +
      '<button type="button" class="zu-pet-builtin-x" aria-label="' + L("知道了", "Dismiss") + '">' +
      (typeof zuIcon === "function" ? zuIcon("x", 12) : "") + '</button></div>' +
      '<div class="zu-pet3-toolbar">' +
      '<input type="text" class="zu-pet3-search" spellcheck="false" placeholder="' + L("搜索宠物名或 ID", "Search pets by name or ID") + '" aria-label="' + L("搜索宠物名或 ID", "Search pets by name or ID") + '">' +
      '<select class="zu-pet3-filter" aria-label="' + L("筛选宠物", "Filter pets") + '">' +
      '<option value="all">' + L("全部", "All") + '</option>' +
      '<option value="active">' + L("上场", "Active") + '</option>' +
      '<option value="rest">' + L("休息", "Resting") + '</option>' +
      '<option value="v1">V1</option>' +
      '<option value="v2">V2</option></select></div>' +
      '<div class="zu-pet-list"></div>' +
      '<div class="zu-pet3-filtered-empty" hidden>' + L("没有匹配的宠物。", "No pets match the filter.") + '</div>' +
      '<div class="zu-pet3-pager" hidden>' +
      '<button type="button" class="zu-pet3-pg-prev" aria-label="' + L("上一页", "Previous page") + '">‹</button>' +
      '<span class="zu-pet3-pageinfo"></span>' +
      '<button type="button" class="zu-pet3-pg-next" aria-label="' + L("下一页", "Next page") + '">›</button></div>' +
      '<div class="zu-pet-empty" hidden>' + L("还没有宠物。粘贴安装命令在线安装，或导入本地 ZIP。", "No pets yet. Install online with an install command, or import a local ZIP.") + '</div>' +
      '<div class="zu-pet-note">' + L("素材只保存在本机，不会上传。", "Assets stay on this machine. Nothing is uploaded.") + '</div></div>' +
      /* 经典伙伴：素材库之后的紧凑行式整卡按钮（34–38px，色点+名称+末端状态），锚点与 aria 契约不变；
       * 列数按内容宽容器查询（≥900px 6 列 / 540–899 3 列 / 320–539 2 列 / <320 1 列），无 5+1 */
      '<div class="zu-settings-card zu-pet3-classic-card">' +
      '<div class="zu-pet3-classic-head"><strong>' + L("经典伙伴", "Classic pets") + '</strong><span class="zu-pet3-actor-total"></span></div>' +
      '<div class="zu-mascot-roster-grid zu-pet3-classic-grid">' +
      '<button type="button" class="zu-mascot-card zu-pet3-classic" data-roster="g" aria-pressed="false"><span class="zu-mascot-card-title"><span class="zu-mascot-dot" data-dot="g"></span><span class="zu-pet3-cname">' + L("GLM 小智", "GLM Xiaozhi") + '</span></span><span class="zu-mascot-pill">' + L("休息中", "Resting") + '</span></button>' +
      '<button type="button" class="zu-mascot-card zu-pet3-classic" data-roster="c" aria-pressed="false"><span class="zu-mascot-card-title"><span class="zu-mascot-dot" data-dot="c"></span><span class="zu-pet3-cname">Claude 蟹</span></span><span class="zu-mascot-pill">' + L("休息中", "Resting") + '</span></button>' +
      '<button type="button" class="zu-mascot-card zu-pet3-classic" data-roster="k" aria-pressed="false"><span class="zu-mascot-card-title"><span class="zu-mascot-dot" data-dot="k"></span><span class="zu-pet3-cname">' + L("Gemini 猫", "Gemini Cat") + '</span></span><span class="zu-mascot-pill">' + L("休息中", "Resting") + '</span></button>' +
      '<button type="button" class="zu-mascot-card zu-pet3-classic" data-roster="d" aria-pressed="false"><span class="zu-mascot-card-title"><span class="zu-mascot-dot" data-dot="d"></span><span class="zu-pet3-cname">' + L("GPT 白龙", "GPT White Dragon") + '</span></span><span class="zu-mascot-pill">' + L("休息中", "Resting") + '</span></button>' +
      '<button type="button" class="zu-mascot-card zu-pet3-classic" data-roster="w" aria-pressed="false"><span class="zu-mascot-card-title"><span class="zu-mascot-dot" data-dot="w"></span><span class="zu-pet3-cname">' + L("DeepSeek 蓝鲸", "DeepSeek Whale") + '</span></span><span class="zu-mascot-pill">' + L("休息中", "Resting") + '</span></button>' +
      '<button type="button" class="zu-mascot-card zu-pet3-classic" data-roster="m" aria-pressed="false"><span class="zu-mascot-card-title"><span class="zu-mascot-dot" data-dot="m"></span><span class="zu-pet3-cname">' + L("迷你小蟹角", "Mini Crabs") + '</span></span><span class="zu-mascot-pill">' + L("休息中", "Resting") + '</span></button>' +
      '</div>' +
      '<div class="zu-mascot-presets">' +
      '<button type="button" class="zu-mascot-preset-btn" data-mpreset="duo" aria-pressed="false">' + L("双宠经典", "Duo") + '</button>' +
      '<button type="button" class="zu-mascot-preset-btn" data-mpreset="quad" aria-pressed="false">' + L("四宠同台", "4 Pets") + '</button>' +
      '<button type="button" class="zu-mascot-preset-btn" data-mpreset="quad_crabs" aria-pressed="false">' + L("四宠+三蟹", "4 Pets + 3 Crabs") + '</button>' +
      '<button type="button" class="zu-mascot-preset-btn" data-mpreset="five_crabs" aria-pressed="false">' + L("五宠+三蟹", "5 Pets + 3 Crabs") + '</button>' +
      '<button type="button" class="zu-mascot-preset-btn" data-mpreset="off" aria-pressed="true">' + L("全员休息", "All Off") + '</button>' +
      '</div></div></div>' +
      '<div class="zu-pet3-pane" data-pane="preview" id="zu-pet3-pane-preview" hidden>' +
      '<div class="zu-settings-card">' +
      '<div class="zu-layout-head"><strong>' + L("动画预览", "Animation preview") + '</strong></div>' +
      '<div class="pnote">' + L("点击姿态按钮预览当前配置的状态动画；可轻戳左右、4 连击挠痒痒（6 连击生气）、拖拽叠 5 层塔（≥3 层触发 Gemini 猫彩虹极光；4 连击 GLM 小智代码星光）。专属按钮只展示对应宠物效果。", "Click a pose to preview it; poke left/right, 4-click to tickle (6-click angry), drag to stack up to 5 tiers (3+ triggers the Gemini aura; 4 clicks give GLM its code sparkles). Exclusive buttons show that pet only.") + '</div>' +
      '<div class="zu-pet3-prevrow"><span class="zu-pet3-simnote">' + L("以下均为模拟：预览不发真实通知/天气/余额刷新/模型请求，也不保存位置。", "Everything below is simulated: no real notifications, weather, quota refresh, or model calls; nothing is saved.") + '</span></div>' +
      '<div class="zu-pet3-prevrow"><label class="zu-pet3-prevlab"><span>' + L("预览对象", "Preview target") + '</span><select class="zu-pet3-solo-sel" aria-label="' + L("预览对象", "Preview target") + '"></select></label></div>' +
      '<div class="zu-mascot-preview-stage" aria-label="' + L("像素伙伴预览舞台", "Pixel mascot preview stage") + '"></div>' +
      '<div class="zu-pet3-prevrow"><span class="zu-pet3-fixlab">' + L("余额六档", "Quota tiers") + '</span>' +
      '<input type="range" class="zu-pet3-quota-range" min="0" max="100" step="5" value="0" aria-label="' + L("余额已用百分比（模拟）", "Used quota percent (simulated)") + '">' +
      '<button type="button" class="zu-pet3-quota-clear">' + L("清除", "Clear") + '</button>' +
      '<span class="zu-pet3-fixlab">' + L("睡眠模拟", "Sleep simulate") + '</span>' +
      '<button type="button" class="zu-pet3-sleep-btn" data-sleep="enter">' + L("入睡", "Fall asleep") + '</button>' +
      '<button type="button" class="zu-pet3-sleep-btn" data-sleep="loop">' + L("睡中", "Asleep") + '</button>' +
      '<button type="button" class="zu-pet3-sleep-btn" data-sleep="exit">' + L("醒来", "Wake") + '</button></div>' +
      '<div class="zu-pet3-prevrow"><span class="zu-pet3-fixlab">' + L("气泡样例", "Bubble sample") + '</span>' +
      '<select class="zu-pet3-bubble-sel" aria-label="' + L("气泡种类（模拟）", "Bubble kind (simulated)") + '">' +
      '<option value="work">' + L("工作", "Work") + '</option>' +
      '<option value="waiting">' + L("等待", "Waiting") + '</option>' +
      '<option value="success">' + L("成功", "Success") + '</option>' +
      '<option value="error">' + L("出错", "Error") + '</option>' +
      '<option value="manual">' + L("碎碎念", "Whisper") + '</option>' +
      '<option value="lowQuota">' + L("低余额", "Low quota") + '</option>' +
      '<option value="weather">' + L("天气", "Weather") + '</option>' +
      '<option value="click">' + L("点击", "Click") + '</option></select>' +
      '<button type="button" class="zu-pet3-bubble-play">' + L("冒个泡（模拟）", "Show bubble (simulated)") + '</button></div>' +
      '<div class="zu-mascot-pose-grid">' +
      /* 姿态按分类分组（data-pose 值逐字保留，每个旧动作都可达）；余额为 fixture 行（上方滑块），无原生姿态 */
      '<div class="zu-pet3-cat" data-zu-pet3-cat="daily"><span class="zu-pet3-catname">' + L("日常", "Daily") + '</span>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="idle" aria-pressed="true">' + L("待机呼吸", "Idle") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="idle-look" aria-pressed="false">' + L("左顾右盼", "Look around") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="idle-wave" aria-pressed="false">' + L("举钳打招呼", "Wave") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="idle-laptop" aria-pressed="false">' + L("抱本本敲代码", "Laptop") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="walk" aria-pressed="false">' + L("水平漫步巡逻", "Walk patrol") + '</button></div>' +
      '<div class="zu-pet3-cat" data-zu-pet3-cat="work"><span class="zu-pet3-catname">' + L("工作", "Work") + '</span>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="thinking" aria-pressed="false">' + L("托腮思考", "Thinking") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="typing" aria-pressed="false">' + L("飞速打字", "Typing") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="building" aria-pressed="false">' + L("搞建设", "Building") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="compacting" aria-pressed="false">' + L("打包整理", "Compacting") + '</button></div>' +
      '<div class="zu-pet3-cat" data-zu-pet3-cat="interactive"><span class="zu-pet3-catname">' + L("互动", "Play") + '</span>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="music" aria-pressed="false">' + L("戴耳机听歌", "Music") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="conducting" aria-pressed="false">' + L("挥指挥棒", "Conducting") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="happy" aria-pressed="false">' + L("撒花庆祝", "Happy") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="peek" aria-pressed="false">' + L("探头偷看", "Peek") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="notification" aria-pressed="false">' + L("来新消息", "Notification") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="error" aria-pressed="false">' + L("报错慌张", "Error") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="poke-left" aria-pressed="false">' + L("轻戳左边", "Poke left") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="poke-right" aria-pressed="false">' + L("轻戳右边", "Poke right") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="tickle" aria-pressed="false">' + L("疯狂挠痒痒", "Tickle") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="angry" aria-pressed="false">' + L("连续戳生气", "Angry") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="chaseDot" aria-pressed="false">' + L("追激光红点", "Chase laser dot") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="drag" aria-pressed="false">' + L("拎起悬空晃", "Drag dangle") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="squash" aria-pressed="false">' + L("落地挤压回弹", "Landing squash") + '</button></div>' +
      '<div class="zu-pet3-cat" data-zu-pet3-cat="sleep"><span class="zu-pet3-catname">' + L("睡眠", "Sleep") + '</span>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="sleeping" aria-pressed="false">' + L("60s 空闲打盹", "Sleeping (Zzz)") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="waking" aria-pressed="false">' + L("睡醒伸懒腰", "Waking") + '</button></div>' +
      '<div class="zu-pet3-cat" data-zu-pet3-cat="exclusive"><span class="zu-pet3-catname">' + L("专属", "Exclusive") + '</span>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="glmCode" aria-pressed="false">' + L("代码星光（GLM 小智专属）", "Code sparkles (GLM Xiaozhi only)") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="chroma" aria-pressed="false">' + L("彩虹极光（Gemini 猫专属）", "Chroma aura (Gemini Cat only)") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="dragonFlame" aria-pressed="false">' + L("喷火（GPT 白龙专属）", "Flame (GPT White Dragon only)") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="slashPlan" aria-pressed="false">' + L("蓝图 (/plan)", "Blueprint (/plan)") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="slashLearnBulb" aria-pressed="false">' + L("亮灯泡 (/learn)", "Idea bulb (/learn)") + '</button>' +
      '<button type="button" class="zu-mascot-pose-btn" data-pose="slashTeam" aria-pressed="false">' + L("举旗 (/team)", "Team flag (/team)") + '</button></div>' +
      '</div></div></div>' +
      '<div class="zu-pet3-pane zu-pet3-paneset" data-pane="settings" id="zu-pet3-pane-settings" hidden>' +
      (typeof zuPetCenterSettingsHtml === "function" ? zuPetCenterSettingsHtml() : "") +
      '</div></div></section>' +
      '<section class="zu-settings-section" data-sec="enhance-provider"' + secHiddenAttr("enhance-provider") + '><div class="cap">' + L("提示词增强", "Prompt enhancement") + '</div>' +
      '<div class="zu-settings-card">' +
      settingRow('<input type="checkbox" class="zu-enhance-toggle">', L("增强提示词按钮", "Prompt enhance button"), typeof mobileMode !== "undefined" && mobileMode
        ? L("请在桌面端修改此开关并测试增强。", "Change this switch and test enhancement on the desktop.")
        : L("默认开启。关闭后隐藏输入框工具栏的增强按钮，并禁用新测试。", "On by default. Turning it off hides the composer button and prevents new tests.")) +
      settingRow('<input type="checkbox" class="zu-suggest-enable">', L("建议下一条提示词", "Suggest next prompt"), typeof mobileMode !== "undefined" && mobileMode
        ? L("请在桌面端修改此开关。", "Change this switch on the desktop.")
        : L("AI 回复完成且输入框为空时，自动在输入框内以幽灵文本预测下一条提示词（按 Tab 填入，Esc 隐藏）。复用下方增强模型配置。打开即授权把当前会话最近几轮正文发给增强供应商（与手动点增强按钮不同），关闭即撤销。", "When the AI finishes replying and the input box is empty, predicts your next prompt as ghost text inside the composer (Tab to accept, Esc to dismiss). Reuses the enhance model settings below. Turning it on authorizes sending the last few turns of this conversation to the enhance provider (different from clicking the enhance button); turning it off revokes that.")) +
      '</div>' +
      /* v521 会话上下文卡（issue #553；prompt-enhance.md（git 历史）「会话上下文」）：总开关卡之后、配置来源之前。
       * 开启后才显示子控件；控件变更即时保存（enhance-context-save，pending → 确认/回滚，主开关同款）；
       * enabled 即当前与备用增强路由的全部授权，不再显示第二套授权状态。 */
      '<div class="zu-settings-card zu-ec-card">' +
      settingRow('<input type="checkbox" class="zu-ec-toggle">', L("携带近期会话上下文", "Include recent conversation context"), L("增强时读取当前会话最近的正式用户与助手消息，帮助模型理解草稿中的指代；只随增强请求发送，不用于其他用途。开启即授权当前及备用增强供应商，关闭即撤销。默认关闭。", "Reads the recent user and assistant messages of this conversation when enhancing, so the model can resolve references in your draft. Sent only with the enhance request and used for nothing else. Turning this on authorizes the current and fallback enhancement providers; turning it off revokes that authorization. Off by default.")) +
      /* 风险披露必须在开启前可见：授权动作就是打开开关，不能等子控件展开后才显示。 */
      '<div class="pnote">' + L("近期对话将发送至实际增强供应商，可能包含敏感信息并增加消耗。读取范围仅限当前会话的正式用户与助手消息，不含工具日志、项目文件、记忆与附件正文；不会自动脱敏。", "The recent conversation is sent to the actual enhancement provider and may include sensitive content and extra cost. Only formal user and assistant messages of this conversation are read — never tool logs, project files, memories or attachment bodies; nothing is sanitized automatically.") + '</div>' +
      '<div class="zu-ec-body" hidden>' +
      '<div class="zu-ec-fields">' +
      '<label class="zu-ep-field">' + L("历史对话轮数", "History turns") + '<select class="zu-ec-turns" aria-label="' + L("历史对话轮数", "History turns") + '"><option value="1">' + L("最近 1 轮", "Last 1 turn") + '</option><option value="3">' + L("最近 3 轮", "Last 3 turns") + '</option><option value="5">' + L("最近 5 轮", "Last 5 turns") + '</option><option value="10">' + L("最近 10 轮", "Last 10 turns") + '</option></select></label>' +
      '<label class="zu-ep-field">' + L("上下文长度上限", "Context length cap") + '<select class="zu-ec-chars" aria-label="' + L("上下文长度上限", "Context length cap") + '"><option value="4000">' + L("4,000 字符", "4,000 chars") + '</option><option value="8000">' + L("8,000 字符", "8,000 chars") + '</option><option value="12000">' + L("12,000 字符", "12,000 chars") + '</option><option value="20000">' + L("20,000 字符", "20,000 chars") + '</option></select></label>' +
      '</div>' +
      '<label class="zu-ep-allow"><input type="checkbox" class="zu-ec-fallback"><span>' + L("读取失败时允许仅增强草稿", "Allow draft-only fallback when reading fails") + '<em>' + L("勾选：无法读取近期会话或超出预算时，仅发送草稿完成增强并在按钮上提示；不勾选：直接取消本次增强。任何情况下不会静默发送。", "When checked, enhancement continues with the draft only when recent history cannot be read or exceeds the budget, with a notice on the button. When unchecked, the enhancement is cancelled instead. Nothing is ever sent silently.") + '</em></span></label>' +
      '</div>' +
      '<div class="pnote zu-ec-status" role="status" aria-live="polite"></div>' +
      '</div><div class="zu-ep">' +
      '<p class="zu-ep-note">' + L("使用所选模型优化草稿，不更改聊天模型。增强会发送草稿并可能消耗额度。", "Rewrite drafts with the selected model without changing chat settings. Enhancement sends the draft and may incur charges.") + '</p>' +
      '<select class="zu-ep-mode" hidden><option value="default">' + L("跟随当前会话", "Follow current session") + '</option><option value="custom">' + L("自定义增强服务", "Custom enhancement service") + '</option></select>' +
      '<label class="zu-ep-field">' + L("配置来源", "Source") + '<select class="zu-ep-source"><option value="default">' + L("跟随当前会话", "Follow current session") + '</option><option value="host">' + L("ZCode 已有供应商", "ZCode provider") + '</option><option value="manual">' + L("手动配置／厂商预设", "Manual / preset") + '</option></select></label>' +
      '<div class="zu-ep-default zu-ep-box">' + L("当前生效配置以保存结果为准。跟随当前会话时，供应商和模型随会话变化；已保存的自定义配置会保留。", "The saved mode determines the active configuration. Following the session uses its provider and model; saved custom settings are retained.") + '</div>' +
      '<div class="zu-ep-custom" hidden>' +
      '<div class="zu-ep-host-panel" hidden><div class="zu-ep-row"><strong>' + L("选择供应商", "Choose provider") + '</strong><button type="button" class="zu-ep-hosts zu-ep-secondary">' + L("刷新", "Refresh") + '</button></div><input class="zu-ep-search" type="search" placeholder="' + L("搜索供应商", "Search providers") + '"><div class="zu-ep-host-status" role="status"></div><div class="zu-ep-host-grid"></div><select class="zu-ep-host" hidden></select></div>' +
      '<div class="zu-ep-manual-panel" hidden><label class="zu-ep-field">' + L("供应商／预设", "Provider / preset") + '<select class="zu-ep-preset"><option value="">' + L("自定义配置", "Custom") + '</option>' + ZU_EP_PRESETS.map(function (g) { return '<optgroup label="' + g.group + '">' + g.items.map(function (it) { return '<option value="' + it[0] + '">' + it[1] + '</option>'; }).join("") + '</optgroup>'; }).join("") + '</select></label>' +
      '<label class="zu-ep-field">Base URL<input class="zu-ep-url" type="url" autocomplete="off"></label><label class="zu-ep-field">' + L("API 协议", "API protocol") + '<select class="zu-ep-protocol"><option value="openai-chat-completions">OpenAI Chat Completions</option><option value="openai-responses">OpenAI Responses</option><option value="anthropic-messages">Anthropic Messages</option></select></label>' +
      '<label class="zu-ep-field">API Key<input class="zu-ep-key" type="password" autocomplete="off" placeholder="' + L("留空保留已保存的 Key", "Leave blank to keep saved key") + '"></label><div class="zu-ep-row"><small class="zu-ep-key-state"></small><button type="button" class="zu-ep-remove zu-ep-secondary">' + L("移除已保存的 Key", "Remove saved key") + '</button></div><small>' + L("Key 以本地明文文件保存，并受文件权限保护。", "The key is stored locally in plaintext, protected by file permissions.") + '</small></div>' +
      '<div class="zu-ep-warning" role="status" hidden></div><label class="zu-ep-field">' + L("增强模型", "Enhancement model") + '<span class="zu-ep-model-row"><span class="zu-ep-model-inputwrap"><input class="zu-ep-model" type="text" role="combobox" autocomplete="off" aria-expanded="false" aria-controls="zu-ep-model-listbox" aria-autocomplete="list" placeholder="' + L("输入或选择模型 ID", "Enter or select a model ID") + '"><span class="zu-ep-model-list" id="zu-ep-model-listbox" role="listbox" hidden></span></span><button type="button" class="zu-ep-models zu-ep-secondary">' + L("拉取模型", "Fetch models") + '</button></span></label><div class="zu-ep-model-status" role="status" aria-live="polite"></div></div>' +
      '<label class="zu-ep-allow"><input type="checkbox" class="zu-ep-allow-downgrade"><span>' + L("所选供应商模型报错不可用时，自动选用其它可用的模型完成增强", "Automatically use another available model when the selected one fails") + '<em>' + L("勾选：所选模型在供应商处报错不可用时，自动改用其它可用的模型完成增强。取消勾选：严格使用当前所选模型，该模型不可用时就报错。", "When checked, another available model is used if the selected one fails. When unchecked, only the selected model is used and failures are reported.") + '</em></span></label>' +
      '<label class="zu-ep-allow"><input type="checkbox" class="zu-ep-save-history"><span>' + L("在本机保存增强历史", "Save enhancement history on this machine") + '<em>' + L("默认开启。开启后，增强成功的原始与增强文本会保存在本机增强历史文件中（最多 100 条、30 天），可随时删除或清空；关闭或不支持落盘的平台（Windows）上仅本次运行内存可用、重启清空，此前已保存的历史文件会保留，重新开启后可在历史面板清空。开启「携带近期会话上下文」后，增强后的文本可能包含近期会话中的信息，同样受本开关控制。不含任何密钥。", "On by default. When on, the original and enhanced texts of successful enhancements are stored in the local history file (up to 100 records, 30 days) and can be deleted or cleared anytime; when off, or on platforms without on-disk support (Windows), they stay in memory only for this run, and previously saved history files are kept (re-enable to clear them from the history panel). With context enhancement on, the enhanced text may carry information from recent conversation turns and is governed by this same switch. Never contains keys.") + '</em></span></label>' +
      '<div class="zu-ep-test"><strong>' + L("测试区域", "Test enhancement") + '</strong><p>' + L("自定义模式测试当前表单（无需保存）；跟随当前会话时使用会话模型。测试会发送草稿，可能消耗额度或产生费用。测试仅发送测试草稿，不读取会话历史。", "Custom mode tests the current form without saving; session mode uses the session model. Testing sends the draft and may use quota or incur charges. Tests send only the test draft; conversation history is never read.") + '</p><div class="zu-ep-test-grid"><label class="zu-ep-test-input">' + L("待增强的草稿提示词", "Draft prompt") + '<textarea class="zu-ep-test-draft" placeholder="' + L("输入需要增强的提示词…", "Enter a prompt to enhance…") + '"></textarea></label><div class="zu-ep-test-output"><span>' + L("增强结果", "Enhanced result") + '</span><pre class="zu-ep-test-result" aria-live="polite"></pre><small class="zu-ep-test-empty">' + L("增强后的提示词将在这里显示", "The enhanced prompt will appear here") + '</small></div></div><div class="zu-ep-test-actions"><span class="zu-ep-test-status" role="status" aria-live="polite"></span><button type="button" class="zu-ep-test-cancel zu-ep-secondary" hidden>' + L("取消测试", "Cancel test") + '</button><button type="button" class="zu-ep-test-run zu-ep-secondary">✦ ' + L("增强提示词", "Enhance prompt") + '</button></div></div>' +
      '<div class="zu-ep-footer"><span class="zu-ep-status" role="status"></span><button type="button" class="zu-ep-reload zu-ep-secondary" hidden>' + L("重新载入已保存配置", "Reload saved settings") + '</button><button type="button" class="zu-ep-save zu-ep-primary">' + L("保存配置", "Save settings") + '</button></div></div></section>' +
      /* v582 ZCode 增强：容器分区，首个功能=队列卡住自动执行；
         v583 起聚合原「通用」区的桌面宿主增强开关（后台标识/双转圈/平滑光标/项目图标/完整路径/命令中心加宽，
         行为键与行级 mobileMode 门逐字节不变——远控页面没有桌面任务侧栏/输入卡/主进程，这些行照旧不渲染） */
      '<section class="zu-settings-section" data-sec="zcode-enhance"' + secHiddenAttr("zcode-enhance") + '><div class="cap">' + L("ZCode 增强", "ZCode enhancements") + '</div><div class="zu-settings-card">' +
      settingRow('<input type="checkbox" class="zu-qresume">', L("限额恢复自动续跑", "Auto-resume after limit reset"), L("会话因 5 小时套餐限额中断（输入框上方出现限额横幅）时记录该会话；限额重置后自动在输入框填入「继续刚才因套餐额度用尽而中断的任务。」并发送，仅一次。发送前要求草稿为空、没有进行中的回复，并尽力确认额度已恢复；30 分钟内不重复触发。默认关闭。", "When a session is interrupted by the 5-hour plan limit (the banner above the composer), it is recorded; after the limit resets, a continue message is typed into the same composer and sent once. Requires an empty draft, no running reply, and best-effort confirmation that quota has recovered; no repeat within 30 minutes. Off by default.")) +
      /* v628 聊天报错自动重试：速率限制报错横幅（1302）上
         注入倒计时 chip，到点重发触发报错的原消息；开关+间隔下拉同排（zu-ac-pair 先例：
         pair 贴行右缘，pair 内 DOM 序=显示序——下拉在左、checkbox 全局 order:2 落右侧） */
      settingRow('<span class="zu-err-pair"><select class="zu-err-mins" aria-label="' + L("自动重试间隔", "Auto-retry interval") + '"><option value="1">' + L("1 分钟", "1 min") + '</option><option value="3">' + L("3 分钟", "3 min") + '</option><option value="5">' + L("5 分钟", "5 min") + '</option><option value="10">' + L("10 分钟", "10 min") + '</option><option value="15">' + L("15 分钟", "15 min") + '</option><option value="30">' + L("30 分钟", "30 min") + '</option></select><input type="checkbox" class="zu-err-retry"></span>', L("聊天报错自动重试", "Auto-retry chat errors"), L("会话出现速率限制报错横幅（错误码 1302）时，在「展开详情」左侧显示自动重试倒计时；到点自动把触发报错的那条消息重新发送，报错没消失就按所选间隔继续重试。发送前要求输入框为空、没有进行中的回复；点倒计时立即重试一次。要停止自动重试，点横幅上的「关闭错误提示」或关闭本开关。每小时每个会话最多重发 10 次（自动重试与手动点击合计），用完即停；带附件或引用的消息不自动重发。默认关闭，间隔默认 1 分钟。", "When a chat shows the rate-limit error banner (code 1302), a countdown appears next to its details button; when it runs out, the message that triggered the error is sent again, repeating at the chosen interval while the error persists. Requires an empty input box and no running reply; click the countdown to retry immediately. To stop auto-retries, close the error banner or turn this switch off. At most 10 resends per session per hour (auto retries and manual clicks combined), then it stops; messages with attachments or quotes are never resent. Off by default; interval defaults to 1 minute.")) +
      settingRow('<input type="checkbox" class="zu-q-autorun">', L("会话结束后自动执行排队问题", "Auto-run stuck queue items"), L("仅当 ZCode 自己的队列自动执行被卡住时接管：会话空闲后排队项仍长时间不动（例如 /goal 干完活但收尾验证没跑），代替你逐条点击「立即」。出错暂停、手动停止或你手动暂停的队列不会被触碰。默认关闭。", "Takes over only when ZCode's own queue auto-run is stuck: items stay queued long after the session goes idle (e.g. a /goal finished its work but never ran its completion check) — clicks Send now for you, one by one. Queues paused by errors, manual stops, or paused manually are never touched. Off by default.")) +
      /* v613 自动使用 5 小时重置卡：额度类自动化第三项。真值源=额度视图
         quota.autoReset（cfg 数值摘要回填）；写入走主进程动作 auto-reset-card（键白名单+范围校验，非法整包
         拒绝，updateConfig 整键替换）；旧 quota-client（视图无 autoReset）与旧 inject-main（动作 unknown）
         由 09 分片置灰降级，这里只出静态骨架 */
      settingRow('<input type="checkbox" class="zu-auto-reset-card">', L("自动使用 5 小时重置卡", "Auto-use 5-hour reset cards") + '<span class="zu-arc-status-head" role="status"></span><span class="zu-arc-feedback" role="status"></span>', '<span class="zu-arc-desc"></span>') +
      '<div class="zu-auto-reset-params zu-arc-off"><div class="zu-arc-grid">' +
        '<label class="zu-arc-cell"><span class="zu-arc-lbl">' + L("已用额度", "Used quota") + '</span><span class="zu-arc-thc"><input type="number" class="zu-arc-num" data-arc-key="min_used_percent" min="50" max="100" step="1" aria-label="' + L("已用额度百分比", "Used quota percent") + '"><span class="zu-arc-unit">%</span></span></label>' +
        '<select class="zu-arc-op" data-arc-key="expire_gate_mode" aria-label="' + L("规则关系", "Rule relation") + '"><option value="and" selected>' + L("且", "AND") + '</option><option value="or">' + L("或", "OR") + "</option></select>" +
        '<label class="zu-arc-cell"><span class="zu-arc-lbl">' + L("卡到期少于", "Card expires in") + '</span><span class="zu-arc-thc"><input type="number" class="zu-arc-num" data-arc-key="max_card_expire_min" min="1" max="43200" step="10" aria-label="' + L("卡到期分钟上限", "Card expiry minutes cap") + '"><span class="zu-arc-unit">' + L("分", "min") + '</span></span></label>' +
        '<label class="zu-arc-cell"><span class="zu-arc-lbl">' + L("冷却", "Cooldown") + '</span><span class="zu-arc-thc"><input type="number" class="zu-arc-num" data-arc-key="cooldown_min" min="1" max="300" step="1" aria-label="' + L("核销后冷却分钟", "Cooldown minutes") + '"><span class="zu-arc-unit">' + L("分", "min") + '</span></span></label>' +
        '<label class="zu-arc-cell"><span class="zu-arc-lbl">' + L("快查间隔", "Fast poll") + '</span><span class="zu-arc-thc"><input type="number" class="zu-arc-num" data-arc-key="high_water_poll_sec" min="30" max="600" step="30" aria-label="' + L("高水位轮询秒", "High-water poll seconds") + '"><span class="zu-arc-unit">' + L("秒", "s") + '</span></span></label>' +
        /* v621：按钮行并入参数网格末位（margin-left:auto 贴行尾）——原独立一行白占高度；窄面板放不下时随 flex-wrap 自然换行 */
        '<div class="zu-arc-actions">' +
          '<button type="button" class="zu-arc-save">' + L("保存", "Save") + "</button>" +
          '<button type="button" class="zu-arc-logbtn">' + L("查看记录", "View log") + "</button>" +
        '</div>' +
      '</div>' +
      '</div>' +
      /* v613 排查弹框（v618 重做为统计详情同款模态卡）：自动核销事件环（v725 起主进程本地环 100 条、落盘 runtimeDir/arc-log.json，随额度视图下发，重启延续）；
         背板 fixed 居中，× / 遮罩关闭；时间到秒，核销成功行附重置前/后剩余。v618 曾丢本闭合：
         参数卡未关导致弹框与后续行全嵌进 .zu-auto-reset-params（置灰/pointer-events 连坐） */
      '<div class="zu-arc-logdlg" hidden><div class="zu-arc-logcard" role="dialog" aria-modal="true" aria-label="' + L("自动核销记录", "Auto-use log") + '">' +
      '<div class="zu-arc-loghead"><span class="zu-arc-logico"></span>' +
      '<span class="zu-arc-logttl">' + L("自动核销记录", "Auto-use log") + '</span><span class="zu-arc-logsub">' + L("最近 100 条", "Last 100 entries") + '</span>' +
      '<button type="button" class="zu-arc-logdlg-close" aria-label="' + L("关闭", "Close") + '">\u00d7</button></div>' +
      '<div class="zu-arc-logscroll"><table class="zu-arc-logtbl"><thead><tr><th>' + L("时间", "Time") + '</th><th>' + L("事件", "Event") + '</th><th>' + L("说明", "Detail") + "</th></tr></thead><tbody></tbody></table>" +
      '<div class="zu-arc-logempty" hidden>' + L("暂无记录。", "No entries yet.") + "</div></div>" +
      '<div class="zu-arc-logfoot">' + L("记录仅存本机 arc-log.json 文件（最多 100 条），重启保留。", "Entries are kept in the local arc-log.json file (up to 100) and survive restarts.") + "</div>" +
      "</div></div>" +
      /* v523（issue #587）：后台运行中标识显示开关。关闭后插件完全不注入标识、行首恢复宿主原生内容；
         纯渲染端偏好，下一个对账周期（≤1200ms）即生效，无需重启（v583 自通用区迁入） */
      (typeof mobileMode !== "undefined" && mobileMode ? "" :
        settingRow('<input type="checkbox" class="zu-task-bg-badge">', L("后台运行中标识", "Background running badge"), L("任务本体已停但后台仍有工作（如常驻 dev server）时，在任务侧栏行首显示绿色呼吸圆点。关闭后行首保持宿主原生状态、不显示该标识。默认开启。", "Shows a green pulsing dot at the start of a task row when the task itself has stopped but background work (e.g. a persistent dev server) is still running. Off keeps the native row state and shows no badge. On by default."))) +
      (typeof mobileMode !== "undefined" && mobileMode ? "" :
        settingRow('<input type="checkbox" class="zu-proj-run-spin">', L("项目行运行转圈", "Project running spinner"), L("项目收起且项目内有会话正在生成时，在项目名称前显示一枚旋转圈。默认开启。", "Shows a spinner before the project name when a collapsed project has a running session. On by default.")) +
        settingRow('<input type="checkbox" class="zu-sess-run-spin">', L("会话行运行转圈", "Session running spinner"), L("会话正在生成时，行首显示宿主原生旋转圈（项目侧栏与任务侧栏）。默认开启。", "Shows the native spinner at the start of generating session rows in the project and task sidebars. On by default."))) +
      (typeof mobileMode !== "undefined" && mobileMode ? "" :
        settingRow('<input type="checkbox" class="zu-smooth-caret-cfg">', L("平滑打字光标", "Smooth typing caret"), L("在输入框中使用 GPU 平滑跟随的打字光标替代原生硬跳光标；关闭即立即还原原生光标。默认开启。", "Replaces the native jumping caret in the composer with a GPU-smoothed typing caret; off immediately restores the native caret. On by default."))) +
      (typeof mobileMode !== "undefined" && mobileMode ? "" :
        settingRow('<input type="checkbox" class="zu-pico-enable">', L("自定义项目图标", "Custom project icons"), L("为本机项目设置 Emoji 或内置图标（侧栏、编辑项目、Composer 与项目管理同步显示）；关闭不会删除已保存设置，重开即恢复。需要完全退出并重启 ZCode 后首次生效（主进程为冷文件）。", "Set Emoji or built-in icons for local projects (shown in the sidebar, project editor, Composer and project management); turning it off keeps saved settings. A full quit and restart of ZCode is needed once for the first activation (the main-process file is cold).")) +
        '<div class="pnote zu-pico-status-line" role="status" aria-live="polite"></div>') +
        (typeof mobileMode !== "undefined" && mobileMode ? "" :
        settingRow('<input type="checkbox" class="zu-sa-enable">', L("资源中心", "Session assets"), L("右键项目与会话，查看该范围的图片与附件（只读、不联网）；文件操作（打开、定位、另存为、复制路径）在本机执行。开关变更数秒内生效（开启方向扩展进程至多一个轮询拍，约 10 秒），无需重启。默认关闭。", "Right-click projects and sessions to browse their images and attachments (read-only, offline); file actions (open, reveal, save as, copy path) run locally. Takes effect within seconds (the off-to-on direction waits for the extension poll, up to ~10s), no restart needed. Off by default.") +
          '<div class="pnote zu-sa-status-line" role="status" aria-live="polite"></div>')) +
      settingRow('<input type="checkbox" class="zu-pp-enable">', L("项目完整路径", "Full project paths"), L("「编辑项目」弹窗的源文件夹在名称下方显示完整路径；长路径自动换行，多文件夹逐行显示。点击文件夹行会用系统文件管理器打开该目录（macOS Finder / Windows 资源管理器；远程项目的路径在本机无意义，不响应）。默认开启。", "Shows the full path below each folder name in the Edit Project dialog; long paths wrap, one block per folder. Click a folder row to open it in your file manager (Finder on macOS, Explorer on Windows; remote project paths are skipped). On by default.")) +
      settingRow('<input type="checkbox" class="zu-cmdk-widen">', L("命令中心加宽", "Wider command center"), L("把宿主 ⌘K 搜索弹框（命令中心、任务搜索等）放宽到窗口宽度的 80%、高度的 80%；小窗口保持原生尺寸。关闭后恢复原生尺寸。默认开启。", "Widens the host ⌘K search dialogs (command center, task search, …) to 80% of the window width and height; small windows keep the native size. Turning it off restores the native size. On by default.")) +
      '</div></section>' +
      '<section class="zu-settings-section" data-sec="stats"' + secOpen("stats") + '><div class="cap">' + L("回答统计", "Reply statistics") + '</div><div class="zu-settings-card">' +
      ((typeof supportsFeature !== "function" || supportsFeature("turnStatsLine")) ? settingRow('<input type="checkbox" class="zu-rate-line">', L("回答末尾追加统计行", "Append stats to each reply"), L("切换后立即重扫：关闭会撤下插件生成的统计行，开启会补回可用记录。下一次提问沿用该设置；历史正文和已缓存统计行不重算。", "Rescans immediately: off removes plugin-generated lines; on restores available records. Applies to the next prompt; historical text and cached statistics are not recalculated.")) : "") +
      settingRow('<input type="checkbox" class="zu-cmp-ann">', L("压缩分隔线统计", "Compaction divider stats"), L("在「上下文已压缩」下显示压缩前后水位和耗时。仅在能唯一匹配成功请求时显示模型和输出 Token。开关立即生效。", "Show context usage before and after compaction and elapsed time under each divider. Model and output tokens appear only when a single successful request can be matched. Takes effect immediately.")) +
      '</div></section>' +
      (zuFeatOn("planQuota") ? '<section class="zu-settings-section" data-sec="quota"' + secOpen("quota") + '><div class="cap">' + L("套餐额度", "Plan quota") + '</div><div class="zu-settings-card">' +
      settingRow('<input type="checkbox" class="zu-quota-enable">', L("显示套餐额度", "Show plan quota"), L("显示账号级套餐用量与重置时间。默认开启，关闭即停止查询。点击额度可立即刷新。", "Show account-level plan usage and reset times. On by default. Turning it off stops quota queries. Click the quota display to refresh.")) +
      /* issue 982 多来源额度监控＋issue 1112：显示位置三选（输入框工具栏 / 浮窗 / 不显示），与排序卡「套餐额度」行的开关
       * 相互独立、可并存——开关开时状态条出额度格（要一起显示的供应商列表挂在那一行下方），工具栏 / 浮窗照常按位置显示，
       * 「不显示」则输入框内不出额度（与开关并开即只在状态条显示）。旧的单选「浮窗额度来源」下拉与「额度来源」三选都已退役
       * （前者启动时迁移进供应商列表，见 00 分片 readQuotaFloatPrefs；后者的存量「状态栏」档迁移成开关置开＋「不显示」）。 */
      settingRow('<select class="zu-quota-select zu-quota-display"><option value="inline">' + L("输入框工具栏", "Composer toolbar") + '</option><option value="floating">' + L("浮窗", "Floating panel") + '</option><option value="none">' + L("不显示", "Hidden") + '</option></select>', L("显示位置", "Placement"), L("输入框工具栏：贴在上下文按钮左侧，跟随当前模型所属的套餐。浮窗：默认在输入框右上方，可拖动，同样跟随当前。不显示：输入框内不显示额度。要在状态条上显示额度（可勾选多个供应商），用「状态栏项目排序与优先级」里「套餐额度」行的开关——它与本设置相互独立、可并存；选「不显示」并打开该开关，就只在状态条上显示。", "Composer toolbar: sits left of the context button and follows the current model's plan. Floating panel: starts above the top-right corner of the composer, can be dragged, and also follows the current plan. Hidden: no quota in the composer. To show quota on the status bar (with extra providers), use the Plan quota switch under Item order & priority — independent of this setting, they coexist; choose Hidden and turn the switch on to show quota on the status bar only.")) +
      '<div class="pnote zu-quota-compact-note" role="status" hidden>' + L("精简样式下状态条隐藏，状态条上的额度格临时回到输入框工具栏；退出精简样式后回到状态条。", "With the compact style the status bar is hidden and its quota item temporarily shows in the composer toolbar; it returns to the status bar after you leave compact.") + '</div>' +
      /* R2 作用域：名称与直显数量只作用于工具栏 / 状态栏；浮窗位置整组隐藏（偏好原值保留） */
      '<div class="zu-quota-inline-only">' +
      settingRow('<select class="zu-quota-select zu-quota-label-style"><option value="auto">' + L("自动", "Auto") + '</option><option value="name">' + L("显示名称", "Show names") + '</option><option value="hidden">' + L("隐藏名称", "Hide names") + '</option></select>', L("来源名称", "Source names"), L("状态条上的额度格始终只显数值（供应商名称看悬停或点开的清单）；本设置只影响精简样式下临时回到输入框工具栏的额度组。自动：空间够时显示完整名称，不够时改用简称或缩写徽章。显示名称：始终显示名称。隐藏名称：只用缩写徽章，同名实例按序号区分（如 GL1、GL2）。", "The status-bar quota item always shows values only (provider names live in the hover card and the source list); this setting only affects the quota group that temporarily falls back to the composer toolbar in the compact style. Auto: full names when they fit, short names or badges when they do not. Show names: always show names. Hide names: badges only; same-named instances are told apart by number (GL1, GL2).")) +
      settingRow('<select class="zu-quota-select zu-quota-max-visible"><option value="auto">' + L("自动", "Auto") + '</option><option value="1">' + L("1 个", "1") + '</option><option value="2">' + L("2 个", "2") + '</option><option value="3">' + L("3 个", "3") + '</option><option value="all">' + L("全部", "All") + '</option></select>', L("最多直接显示", "Max shown directly"), L("工具栏与状态栏上同时露出的来源数，超出的收进「+N」，点开可查看全部并单独刷新；「全部」仍受可用宽度限制。它不是固定上限：最多可固定 16 个来源。", "How many sources stay visible at once in the toolbar and status bar; the rest fold into +N (open it to see and refresh each one). All is still limited by the available width. This is not the pin limit: up to 16 sources can be pinned.")) + '</div>' +
      settingRow('<select class="zu-quota-select zu-quota-float-style"><option value="battery">' + L("电池", "Battery") + '</option><option value="bar">' + L("横向进度条", "Progress bar") + '</option><option value="segments">' + L("分段进度条", "Segmented bar") + '</option></select>', L("浮窗样式", "Floating style"), L("仅显示位置为浮窗时生效。进度条显示各额度周期的剩余比例。", "Applies when Placement is the floating panel. Bars show the percentage remaining in each quota window.")) +
      settingRow('<input type="checkbox" class="zu-quota-remain">', L("显示剩余额度", "Show remaining quota"), L("工具栏与状态栏默认显示已用比例，开启后显示剩余比例。浮窗始终显示剩余比例。", "The toolbar and status bar show the used percentage by default. Turn this on to show what remains. The floating panel always shows the remaining percentage.")) +
      settingRow('<input type="checkbox" class="zu-rst-enable">', L("重置卡徽标", "Reset card badge"), L("在额度 chip 左侧显示账号可用的额度重置卡（次数、到期倒计时，悬停看每张卡明细）。默认开启。独立于额度开关：关闭「显示套餐额度」后，本开关开启时仍查询重置卡（仅官方 reset/status 只读接口，发往 zcode.z.ai）。需要 ZCode 登录态；仅 API Key 用户与团队套餐无重置卡。", "Shows available quota reset cards left of the quota chip (count, countdown; hover for per-card details). On by default. Independent of the quota toggle: when the quota chip is off, this keeps polling the official read-only reset/status endpoint (zcode.z.ai). Requires the ZCode sign-in; API-key-only users and team plans have no reset cards.")) +
      settingRow('<input type="text" class="zu-rst-cdh" inputmode="numeric" aria-label="' + L("重置倒计时阈值（小时）", "Reset countdown threshold (hours)") + '">', L("倒计时阈值（小时）", "Countdown threshold (hours)"), L("重置卡剩余时间短于该值时在徽标上显示倒计时，默认 24（1–168）。", "Show a countdown on the badge when a card has less time left than this, in hours; default 24 (1–168).")) +
      '<div class="pnote">' + L("开启后主进程读取本机 ZCode 登录凭据（~/.zcode/v2/credentials.json；ZCode 3.18.0 起解密它所需的密钥取自系统钥匙串或宿主 managed secret，在 ZCode 进程内读取）查询官方套餐接口：凭据仅在内存使用、不落盘、不进日志与诊断：内置套餐发往 bigmodel.cn / api.z.ai 官方域，Start Plan 免费档发往 zcode.z.ai；自定义供应商余额用其自己的 key，只发其官方域（api.deepseek.com、openrouter.ai、api.siliconflow.cn、api.minimaxi.com、api.kimi.com、api.commandcode.ai、api.cline.bot、api.anthropic.com、platform.xiaomimimo.com、open.volcengineapi.com、opencode.ai、cli.qianwenai.com、cs-data.qianwenai.com 等）或你配置的中转站本域。套餐支持 BigModel / Z.ai 个人档与多家 Token Plan/余额（见下方数据源列表）；团队套餐暂不支持，识别不了余额形状的中转不显示。启用 Anthropic 源时会读取本机 Claude Code 的登录凭据（~/.claude/.credentials.json）查询其官方用量接口，同样仅在内存使用。千问 Token Plan 走官方设备码授权：点「登录」打开 t.qianwenai.com 授权页确认后，登录态仅存本机 quota-secrets.json，用量只查千问官方域。",
        "When on, credentials are read in memory to query plan/balance endpoints and never reach disk, logs or diagnostics (since ZCode 3.18.0 the key that decrypts the sign-in credentials is read from the OS keychain or the host's managed secret, inside the ZCode process): built-in plans go to bigmodel.cn / api.z.ai, the Start Plan free tier to zcode.z.ai; custom-provider lookups use that provider's own key and go only to its official domain (api.deepseek.com, openrouter.ai, api.siliconflow.cn, api.minimaxi.com, api.kimi.com, api.commandcode.ai, api.cline.bot, api.anthropic.com, platform.xiaomimimo.com, open.volcengineapi.com, opencode.ai, cli.qianwenai.com, cs-data.qianwenai.com, ...) or the relay base URL you configured — never anywhere else. Multiple Token Plan / balance vendors are supported (see the source list below); team plans are not. Enabling the Anthropic source additionally reads the local Claude Code credential (~/.claude/.credentials.json) for its official usage endpoint, in memory only. The Qianwen Token Plan uses the official device-code flow: clicking Sign in opens the t.qianwenai.com approval page; the session is stored only in the local quota-secrets.json and usage is read from Qianwen's own domains.") + '</div>' +
      '<div class="zu-src-list"></div>' +
      '<div class="pnote">' + L("每个数据源独立启用、独立刷新；凭据只保存在本机 quota-secrets.json（0600），不进日志与诊断。标 * 的厂商为源码转写适配，未经真实账号实测。", "Each source has its own toggle and refresh; credentials stay in the local quota-secrets.json (0600), never in logs or diagnostics. Vendors marked * are ported from reference projects without live verification.") + '</div></div></section>' : "") +
      '<section class="zu-settings-section" data-sec="resmon"' + secHiddenAttr("resmon") + '><div class="cap">' + L("资源与性能中心", "Resources & performance") + '</div>' +
      (zuSectionVisible("resmon") && typeof zuRcSettingsHtml === "function" ? zuRcSettingsHtml() : "") +   // v500：资源中心五分类设置（05-resmon-settings 分片；切片沙箱无该分片时为空）
      '</section>' +
      /* v635 市场行情设置分区：内容由 05-market-settings 分片提供
         （typeof 守卫兼容切片沙箱）；配置真值在运行目录 market-config.json，经主进程 market-config-* 动作读写 */
      '<section class="zu-settings-section" data-sec="market"' + secHiddenAttr("market") + '><div class="cap">' + L("市场行情", "Market quotes") + '</div>' +
      (zuSectionVisible("market") && typeof zuMktSettingsHtml === "function" ? zuMktSettingsHtml() : "") +
      '</section>' +
      '<section class="zu-settings-section" data-sec="update"' + secHiddenAttr("update") + '><div class="cap">' + L("插件更新", "Plugin updates") + '</div><div class="zu-settings-card">' +
      settingRow('<input type="checkbox" class="zu-auto-update">', L("自动更新", "Automatic updates"), L("每 1 小时检查并安装新版，默认开启", "Check and install every hour; on by default")) +
      settingRow('<input type="checkbox" class="zu-restart-notice">', L("更新后在状态条显示红点提醒", "Show a status bar badge after updates"), L("插件的更新包含需重启 ZCode 的文件时，状态条 ⚙ 与左侧「插件更新」项显示红点，点进「插件更新」分区后消失；关闭后不再显示。更新成功且无需重启（已自动热重载）不显示红点。", "When an update includes files that need a ZCode restart, the status bar gear and the Plugin updates entry show a red dot until you open that section; turn off to hide. No dot when an update finished without a restart (hot-reloaded automatically).")) +
      '<div class="pnote">' + L("更新器变更需完全退出并重开 ZCode 后生效；客户端关闭期间不检查。", "Updater changes take effect after fully quitting and reopening ZCode; no checks run while the app is closed.") + '</div>' +
      '<div class="zu-settings-detail"><div class="zu-upd-banner" hidden></div><div class="zu-update-actions"><button type="button" data-update="check">' + L("检查更新", "Check for updates") + '</button><button type="button" data-update="update">' + L("立即更新", "Update now") + '</button><button type="button" data-update="relaunch">' + L("重启 ZCode", "Restart ZCode") + '</button></div>' +
      '<div class="pnote zu-update-status" role="status" aria-live="polite"></div>' +
      '<div class="zu-update-progress" hidden>' +
      '<div class="zu-progress-row" data-progress="download"><span class="zu-progress-label">' + L("下载", "Download") + '</span><div class="zu-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100"><div class="zu-progress-fill"></div></div><span class="zu-progress-value"></span></div>' +
      '<div class="zu-progress-row" data-progress="install"><span class="zu-progress-label">' + L("安装", "Install") + '</span><div class="zu-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100"><div class="zu-progress-fill"></div></div><span class="zu-progress-value"></span></div>' +
      '</div>' +
      '<div class="pnote">' + L("仅更新此插件。GitHub/GitCode 来源会联网，本地目录来源只检查本地文件，不上传用量数据。", "Only this plugin is updated. GitHub/GitCode sources use the network; directory sources check local files. Usage data is never uploaded.") + '</div></div>' +
      /* v202 更新日志卡片：骨架静态，内容由 syncNotes 按状态填充（幂等签名，不抢滚动/焦点） */
      notesCardHtml() + '</section>' +
      /* 套餐额度消耗明细：入口 / 本机统计 / 对照 / 快照记录的偏好；真值由主进程随插件状态下发（syncPanel 回填） */
      (zuFeatOn("planQuota") ? '<section class="zu-settings-section" data-sec="quotaDetail"' + secOpen("quotaDetail") + '><div class="cap">' + L("套餐额度详情", "Quota details") + '</div><div class="zu-settings-card">' +
      settingRow('<input type="checkbox" class="zu-qd-pref" data-pref="tool">', L("工具调用详情入口", "Tool call details entry"), L("在「上下文容量」面板「剩余额度」下方显示「工具调用明细」入口。", "Shows the Tool call details entry under Usage remaining in the context panel.")) +
      settingRow('<input type="checkbox" class="zu-qd-pref" data-pref="mcp">', L("ZCode MCP 详情入口", "ZCode MCP details entry"), L("在「上下文容量」面板「剩余额度」下方显示「MCP 明细」入口。", "Shows the MCP details entry under Usage remaining in the context panel.")) +
      settingRow('<input type="checkbox" class="zu-qd-pref" data-pref="local">', L("本机调用统计", "Local call records"), L("只读查询本机用量库里的逐次工具调用。关闭后不再查询，也不导出明细；账号额度不受影响。", "Reads per-call tool records from the local usage database. When off, nothing is queried or exported; account quota is unaffected.")) +
      settingRow('<input type="checkbox" class="zu-qd-pref" data-pref="compare">', L("账号与本机数据对照", "Account vs. local comparison"), L("「工具调用消耗明细」里显示「数据对照」页：只并排展示，不计算差值。", "Shows the Comparison tab in Tool call details: side-by-side only, no difference is calculated.")) +
      settingRow('<input type="checkbox" class="zu-qd-pref" data-pref="snapshot">', L("记录 ZCode MCP 额度快照", "Record ZCode MCP quota snapshots"), L("默认关闭。开启后随套餐额度的例行刷新一并读取每日额度，并把已用 / 总量 / 剩余记到本机（不含凭据），用于「额度历史」。", "Off by default. When on, each routine quota refresh also reads the daily MCP quota and stores used / limit / remaining locally (no credentials) for the Quota history tab.")) +
      '<label><span>' + L("快照保留", "Keep snapshots for") + '</span><select class="zu-qd-selcfg zu-qd-retention" aria-label="' + L("快照保留天数", "Snapshot retention") + '"><option value="30">' + L("30 天", "30 days") + '</option><option value="90">' + L("90 天", "90 days") + '</option><option value="180">' + L("180 天", "180 days") + '</option></select></label>' +
      '<label><span>' + L("默认历史范围", "Default history range") + '</span><select class="zu-qd-selcfg zu-qd-range" aria-label="' + L("默认历史范围", "Default history range") + '"><option value="today">' + L("今日", "Today") + '</option><option value="7d">' + L("近 7 天", "Last 7 days") + '</option><option value="30d">' + L("近 30 天", "Last 30 days") + '</option></select></label>' +
      '<label><span>' + L("数据缓存时长", "Data cache duration") + '</span><select class="zu-qd-selcfg zu-qd-cache" aria-label="' + L("数据缓存时长", "Data cache duration") + '"><option value="5">' + L("5 分钟（更及时）", "5 min (fresher)") + '</option><option value="10">' + L("10 分钟（默认）", "10 min (default)") + '</option><option value="30">' + L("30 分钟（更省请求）", "30 min (fewer requests)") + '</option></select></label>' +
      '<div class="zu-qd-grant-row"><div class="zu-update-actions"><button type="button" class="zu-qd-grant">' + L("授权会话跳转", "Authorize session jump") + '</button></div><div class="pnote zu-qd-grant-note">' + L("用于明细抽屉「在 ZCode 中打开」功能；点击后由 ZCode 弹出官方授权确认框。", "Used by Open in ZCode in detail drawers; clicking triggers ZCode's official consent dialog.") + '</div></div>' +
      '<div class="pnote zu-qd-pref-status" role="status" aria-live="polite"></div>' +
      '<div class="pnote">' + L("本机调用记录只说明这台电脑调用过哪些工具，不等于已扣额度；账号额度、ZCode MCP 额度与本机记录三个账本的数字不相加。「详情」入口需要完全退出并重启 ZCode 后才出现。", "Local call records show which tools this machine called; they are not deducted quota. Account quota, ZCode MCP quota and local records are three separate ledgers and are never added together. The Details entries appear after ZCode is fully restarted.") + '</div></div></section>' : "") +
      /* 账号管家（多账号快照/切换/额度）：分区内容由 09-account-hub-settings 分片提供（typeof 守卫兼容切片沙箱）；
         数据面/动作白名单在主进程 inject-main 的 account-hub 段，状态帧经 window.__zuAhFrame 广播。 */
      (typeof zuAccountHubSectionHtml === "function" ? zuAccountHubSectionHtml(zuSectionVisible("accountHub") && secOpen("accountHub") === "") : "") +
      (typeof zuThemeCenterHtml === "function" ? '<section class="zu-settings-section" data-sec="theme"' + secHiddenAttr("theme") + '>' + zuThemeCenterHtml(L, slot) + '</section>' : '') +
      /* 移动端推送独立分区：脚本链接仅供选择复制，配置真值由主进程回填；远控页面按
       * supportsFeature 收缩（v497）——
       * 推送管理行与只读说明在远控页面隐藏（本端关闭值归一化落盘），脚本链接保留可复制。 */
      '<section class="zu-settings-section" data-sec="mobile"' + secOpen("mobile") + '><div class="cap">' + L("移动端远程控制", "Mobile remote control") + '</div><div class="zu-settings-card">' +
      (zuFeatOn("manageRelayPush") ?
        settingRow('<input type="checkbox" class="zu-mobile-relay">', L("推送状态栏数据到远控页", "Push status bar data to Remote Control"), L("默认关闭。仅控制插件统计推送，不影响宿主远控；安装下方脚本后仍需在此开启。", "Off by default. Controls only the plugin's statistics push; the host's remote control is unaffected. Installing the script below does not enable this switch.")) +
        '<div class="pnote zu-mobile-relay-status" role="status" aria-live="polite"></div>' : "") +
      (zuFeatOn("mobileScriptLink") ?
        '<label><span>' + L("正式版脚本链接", "Regular userscript URL") + '</span><input type="url" class="zu-src-field zu-mobile-script" readonly aria-label="' + L("正式版脚本链接", "Regular userscript URL") + '" value="https://github.com/ByteRax/zcode-token-usage-statusbar/releases/latest/download/zusage-mobile.user.js"></label><div class="pnote">' + L("选择并复制链接，在打开远控页的浏览器中通过脚本管理器安装；此处仅提供链接，不会自动安装或打开外链。", "Select and copy the URL, then install it with a userscript manager in the browser that opens Remote Control. This field only provides the URL; it does not install the script or open an external page.") + '</div>' : "") +
      '</div></section>' +
      '<section class="zu-settings-section" data-sec="about"' + secOpen("about") + '><div class="cap">' + L("关于数据", "About the data") + '</div><div class="pnote">' +
      L("数据库统计：只读本地用量库（默认 ~/.zcode/cli/db/db.sqlite，跟随宿主 dataBaseDir 迁移），请求完成后入库；总 token 为输入加输出，缓存已含在输入中，思考已含在输出中。", "Database statistics: read-only from the local usage database (default ~/.zcode/cli/db/db.sqlite; follows the host dataBaseDir migration), written after requests complete. Total tokens = input + output; cache is included in input and thinking in output.") + '</div><div class="pnote">' +
      L("生成速度：只读渲染器状态桥在生成时按字符增量估算，完成后切换为真实速度；桥不可用时回退数据库最近有效段。", "Generation speed: the read-only renderer bridge estimates from text deltas while running and uses actual speed after completion; without the bridge it falls back to the latest valid database segment.") + '</div><div class="pnote">' +
      L("提示词增强：主动增强或测试时会向相应供应商发送草稿，可能消耗额度或产生费用。", "Prompt enhancement: running an enhancement or a test sends the draft to the relevant provider and may use quota or incur charges.") + '</div><div class="pnote">' +
      L("联网边界：额度源查询对应账号的套餐或余额接口；插件更新可联网下载代码与读取发布日志（源码渠道为注册仓库的同号 Release 参考），「联系与支持」弹窗的二维码为插件内置资源，展示不联网。鸣谢与支持名单为按需读取的公开静态快照（仅打开名单时请求，不上传统计）。额度不是本地 token 统计推算值。SSH 数据查询使用已配置通道。开启移动端统计推送后，数据经宿主官方中继转发；载荷无端到端加密（E2EE），服务器可见当前会话 ID 与数值统计（含今日合计、项目聚合，可能包含其他会话贡献），不含正文、工作区路径或凭据。该开关仅控制插件统计推送，不影响宿主远控。", "Network boundaries: quota sources query account plan/balance endpoints; plugin updates can download code and read release notes (source channels read the registered repo's same-version release as reference); the Contact & Support dialog uses QR codes bundled with the plugin — displaying them never touches the network. The Supporters list is a public static snapshot fetched on demand (only when the list is opened) and no statistics are uploaded. Quota is not inferred from local token usage. SSH statistics use configured connections. When mobile statistics push is enabled, data passes through the host's official relay without end-to-end encryption (E2EE); the server can see the current session ID and numerical statistics (including today's total and project aggregates, which may include contributions from other sessions), but no message content, workspace paths or credentials. This switch controls only the plugin's statistics push and does not affect the host's remote control.") + '</div><div class="pnote">' +
      '</div><div class="zu-credits-title">' + L("上游开源项目与灵感致谢", "Upstream open-source projects & inspiration credits") + '</div><div class="zu-credits-grid">' +
      '<a class="zu-credit-card" data-zu-credit data-href="https://github.com/zeyu-snowtale/SnowTale" href="https://github.com/zeyu-snowtale/SnowTale" title="zeyu-snowtale/SnowTale — MIT · SnowTale 冬日物语场景来源"><span class="zu-credit-top"><span class="zu-credit-name">zeyu-snowtale/SnowTale</span><span class="zu-credit-ext">↗</span></span><span class="zu-credit-meta">MIT · ' + L("SnowTale 冬日物语场景与动作协议参考", "SnowTale winter scene and motion protocol reference") + '</span></a>' +
      '<a class="zu-credit-card" data-zu-credit data-href="https://github.com/xhwxt/zcode-token-usage-statusbar" href="https://github.com/xhwxt/zcode-token-usage-statusbar" title="xhwxt/zcode-token-usage-statusbar — MIT · 本项目上游"><span class="zu-credit-top"><span class="zu-credit-name">xhwxt/zcode-token-usage-statusbar</span><span class="zu-credit-ext">↗</span></span><span class="zu-credit-meta">MIT · ' + L("本项目上游源码", "Upstream source of this project") + '</span></a>' +
      '<a class="zu-credit-card" data-zu-credit data-href="https://github.com/ck-ys/zcode-lagfix" href="https://github.com/ck-ys/zcode-lagfix" title="ck-ys/zcode-lagfix — MIT · ck-ys"><span class="zu-credit-top"><span class="zu-credit-name">ck-ys/zcode-lagfix</span><span class="zu-credit-ext">↗</span></span><span class="zu-credit-meta">MIT · ck-ys</span></a>' +
      '<a class="zu-credit-card" data-zu-credit data-href="https://lucide.dev" href="https://lucide.dev" title="Lucide — ISC License"><span class="zu-credit-top"><span class="zu-credit-name">Lucide</span><span class="zu-credit-ext">↗</span></span><span class="zu-credit-meta">ISC License · 界面图标</span></a>' +
      '<a class="zu-credit-card" data-zu-credit data-href="https://linux.do/" href="https://linux.do/" title="LINUX DO — 开源社区"><span class="zu-credit-top"><span class="zu-credit-name">LINUX DO</span><span class="zu-credit-ext">↗</span></span><span class="zu-credit-meta">' + L("开源社区致谢", "Open-source community") + '</span></a>' +
      '<a class="zu-credit-card" data-zu-credit data-href="https://github.com/RMvdesi/obsidian-prism" href="https://github.com/RMvdesi/obsidian-prism" title="RMvdesi/obsidian-prism — GPL-3.0-only · 设计灵感"><span class="zu-credit-top"><span class="zu-credit-name">RMvdesi/obsidian-prism</span><span class="zu-credit-ext">↗</span></span><span class="zu-credit-meta">GPL-3.0-only · ' + L("致谢展示形式与更新提示措辞的设计灵感", "Design inspiration for credits layout & update note wording") + '</span></a>' +
      '<a class="zu-credit-card" data-zu-credit data-href="https://github.com/0DNANCY/agy-claude-style" href="https://github.com/0DNANCY/agy-claude-style" title="0DNANCY/agy-claude-style — 像素伙伴参考"><span class="zu-credit-top"><span class="zu-credit-name">0DNANCY/agy-claude-style</span><span class="zu-credit-ext">↗</span></span><span class="zu-credit-meta">' + L("像素伙伴 Clawd 19 套双层精灵图与互动避让设计参考", "Reference for Clawd 19 dual-layer sprites, interactions & polite clearance") + '</span></a>' +
      '<a class="zu-credit-card" data-zu-credit data-href="https://github.com/eacape/zcode-jin10-plugins" href="https://github.com/eacape/zcode-jin10-plugins" title="eacape/zcode-jin10-plugins — MIT · 市场行情中心移植来源"><span class="zu-credit-top"><span class="zu-credit-name">eacape/zcode-jin10-plugins</span><span class="zu-credit-ext">↗</span></span><span class="zu-credit-meta">MIT · ' + L("市场行情中心的移植来源", "Market Quotes Center ported from here") + '</span></a>' +
      '</div><details class="zu-credits-license"><summary>' + L("MIT 开源与署名许可", "MIT license & attribution") + '</summary><pre>' +
      L("ZCodeBox 以 MIT License 开源（Copyright (c) 2026 xhwx）。上述项目仅作设计参考或图标来源，「市场行情中心」移植自 eacape/zcode-jin10-plugins（MIT，在本仓按零 npm 依赖重写）；本项目为独立实现，未复制其受保护源码；致谢卡片的信息架构与热更新提示措辞参考 RMvdesi/obsidian-prism（GPL-3.0-only），未带入其上游名单或 GPL 义务；像素伙伴（Claude 蟹）的 19 套双层精灵图动画、互动彩蛋与礼貌避让参考 0DNANCY/agy-claude-style。完整上游许可文本见仓库根 THIRD_PARTY_NOTICES.md。", "ZCodeBox is released under the MIT License (Copyright (c) 2026 xhwx). The projects above are referenced for design or icons only, and the Market Quotes Center is ported from eacape/zcode-jin10-plugins (MIT; rewritten in this repository with zero npm dependencies); this project is an independent implementation and copies no protected source. The credits layout and update-note wording reference RMvdesi/obsidian-prism (GPL-3.0-only) without adopting its upstream list or GPL obligations; the Pixel Mascot (Claude Crab) 19 dual-layer sprites, interactions and polite clearance reference 0DNANCY/agy-claude-style. Full upstream license texts are in THIRD_PARTY_NOTICES.md at the repository root.") +
      '</pre></details><div class="pnote">' + L("ZCodeBox 是社区维护的非官方增强插件，与 ZCode 官方无隶属、赞助或背书关系。", "ZCodeBox is a community-maintained, unofficial enhancement plugin and is not affiliated with, sponsored by, or endorsed by ZCode.") + '</div></section></div></div>' +
      '<div class="zu-settings-foot"><button type="button" class="zu-settings-relaunch" data-update="relaunch"' + (zuFeatOn("pluginUpdates") ? "" : " hidden") + '>' + L("重启 ZCode", "Restart ZCode") + '</button>' +
      '<span class="zu-settings-foot-spacer" aria-hidden="true"></span>' +
      '<span class="zu-settings-feedback-status" role="status" aria-live="polite"></span>' +
      /* v864：入口整枚仍是一个按钮——「联系与支持 · 红包图标 领红包」，红包段走 danger 同族强调色；
       * 用途说明放 data-tip 气泡（宿主内原生 title 不弹，v307 实证）。原按钮本无前导图标（底栏入口纯文本，与同排一致），不新增 */
      '<button type="button" class="zu-settings-contact" data-tip="' + L("联系作者、微信打赏或使用支付宝扫码领红包", "Contact the author, support via WeChat, or claim a reward by scanning with Alipay") + '">' +
        '<span class="zu-settings-contact-main">' + L("联系与支持", "Contact & Support") + '</span>' +
        '<span class="zu-settings-contact-sep" aria-hidden="true">·</span>' +
        '<span class="zu-settings-contact-rp"><span class="zu-settings-contact-ico" aria-hidden="true">' + (typeof zuIcon === "function" ? zuIcon("redpacket", 14) : "") + '</span>' + L("领红包", "Rewards") + '</span></button>' +
      /* 鸣谢与支持（v685）：移动远控页不渲染（TEST-MATRIX IPC02「非支持 capability 不暴露不可用控制」；
       * 桌面旧主进程仍渲染入口、点开走 UNAVAILABLE 视图）。行级 mobileMode 门与 v583 分区隐藏同款。 */
      /* 底栏入口纯文本（2026-12-08 用户指定：去掉心形图标） */
      ((typeof mobileMode !== "undefined" && mobileMode) ? "" : '<button type="button" class="zu-settings-supporters">' + L("鸣谢与支持", "Supporters") + '</button>') +
      '<button type="button" class="zu-settings-feedback">' + L("反馈问题", "Report an issue") + '</button>' +
      /* 社区讨论（specs/community.md §2#2）：纯文字入口，紧跟反馈按钮同组；本分片只出 HTML，点击委托在 09 分片（T017） */
      '<button type="button" class="zu-settings-community">' + L("社区讨论", "Community") + '</button></div>';
      panel.querySelectorAll('input[name=zu-lang]').forEach(function (r) {
        r.checked = state.lang === r.value;
      });
      panel.querySelectorAll('.zu-theme-choice').forEach(function (r) {
        r.checked = state.theme === r.value;
      });
      panel.querySelectorAll('.zu-just-choice').forEach(function (r) {
        r.checked = state.barJust === r.value;
      });
      panel.querySelectorAll('.zu-cs-choice').forEach(function (r) {   // v779：布局三键回填（语言重建路径）；v784 getAttribute 守卫（VM 切片沙箱桩元素）
        if (typeof r.getAttribute !== "function") return;
        var g = r.getAttribute("data-cs");
        r.checked = (g === "layout" ? state.csLayout : g === "divider" ? state.csDivider : state.csPillMode) === r.value;
      });
      var csMergeBox = panel.querySelector(".zu-cs-merge");   // v779：合并速度状态回填
      if (csMergeBox) csMergeBox.checked = !!state.csMergeSpeed;
      zuCsBlockSync();   // v779：非药丸样式时布局块置灰
      /* 重建后回填全部控件状态（语言切换路径不走 syncPanel）：checkbox 按 state.show、
         上下文窗口输入框按 state.ctxOv——否则切语言后勾选态清空、首次点击语义反转 */
      panel.querySelectorAll("input[type=checkbox][data-k]").forEach(function (cb) {
        /* 资源中心分区（.zu-rc）的复选框不按 state.show 回填：它们的勾选态由分片按自己的配置渲染、zuRcSetSync 回填；
           这里按 data-k 对不上号地写一遍，切语言后会闪出错的勾选态（2026-11-29 审查发现） */
        if (cb.closest && cb.closest(".zu-rc")) return;
        cb.checked = !!state.show[cb.dataset.k];
      });
      var ovInput = panel.querySelector(".zu-ctxov");
      if (ovInput) ovInput.value = state.ctxOv;
      var kmbBox = panel.querySelector(".zu-force-kmb");
      if (kmbBox) kmbBox.checked = !!state.forceKmb;
      var cnBox = panel.querySelector(".zu-cn-num");
      if (cnBox) cnBox.checked = !!state.cnNum;
      var ppBox = panel.querySelector(".zu-pp-enable");
      if (ppBox) ppBox.checked = !!state.projPath;
      var ctxEnhBox = panel.querySelector(".zu-ctx-enh");
      if (ctxEnhBox) ctxEnhBox.checked = !!state.ctxEnh;
      var bgBadgeBox = panel.querySelector(".zu-task-bg-badge");
      if (bgBadgeBox) bgBadgeBox.checked = !!state.taskBgBadge;
      var projRunSpinBox = panel.querySelector(".zu-proj-run-spin");
      if (projRunSpinBox) projRunSpinBox.checked = !!state.projRunSpin;
      var sessRunSpinBox = panel.querySelector(".zu-sess-run-spin");
      if (sessRunSpinBox) sessRunSpinBox.checked = !!state.sessRunSpin;
      var ctxBkdBox = panel.querySelector(".zu-ctx-bkd");
      if (ctxBkdBox) ctxBkdBox.checked = !!state.ctxBkd;
      var cptBox = panel.querySelector(".zu-cpt-btn");
      if (cptBox) cptBox.checked = !!state.ctxCpt;
      var costBox = panel.querySelector(".zu-cost-enable");
      if (costBox) costBox.checked = !!state.cost;
      var cwBox = panel.querySelector(".zu-cmdk-widen");
      if (cwBox) cwBox.checked = !!state.cmdkW;
      var cmpAnnBox = panel.querySelector(".zu-cmp-ann");
      if (cmpAnnBox) cmpAnnBox.checked = !!state.cmpAnn;
      var tipClickBox = panel.querySelector(".zu-tip-click");
      if (tipClickBox) tipClickBox.checked = !!state.tipClick;
      var tipHoverMsSel = panel.querySelector(".zu-tip-hover-ms");
      if (tipHoverMsSel) tipHoverMsSel.value = String(parseInt(state.tipHoverMs, 10) || 0);   // v439：预设外档位（手改 localStorage 如 0/750）无匹配 option，下拉显示为空白（selectedIndex=-1），行为仍按真值
      var qrBox = panel.querySelector(".zu-quota-remain");
      if (qrBox) qrBox.checked = !!state.quotaRemain;
      if (typeof zuRotatorSyncPanel === "function") zuRotatorSyncPanel(panel);
      if (epDraft && typeof epRestoreDraft === "function") epRestoreDraft(epDraft);
      if (typeof epTestRender === "function" && typeof epTest !== "undefined" && epTest) epTestRender();
      syncUpdate();
      /* 排序卡随面板重建：开关开时「套餐额度」行下的供应商列表要按 id 重新对账行（09 分片）。首次早期 buildPanel 时
         09 分片的行登记表还没赋值（var 只提升声明，issue #55 同款时序），跳过——首次打开面板由 syncPanel 回填。 */
      if (typeof quotaPinRows !== "undefined" && typeof syncQuotaBarToggle === "function") syncQuotaBarToggle();
      panel.querySelector(".zu-settings-body").scrollTop = scrollTop;
      if (panel.setAttribute) panel.setAttribute("aria-label", L("状态条设置", "Status bar settings"));
      syncSettingsScroll();
      /* 记下本次建面板时主题分区的可见性：themeCapabilityChanged 只在可见性确实变了（如主题域上线后
       * 导航要补出入口）时才重建面板。它挂在每次插件状态推送上，不能每次都整建——那会经
       * activateSettingsSec 清掉套餐额度行序冻结并重置滚动与焦点。 */
      zuThemeNavAtBuild = zuSectionVisible("theme");
      /* The theme center keeps a reference to its section node; innerHTML above replaced it.
       * Rebind so the editor keeps working after language switches, nav visibility changes and
       * rebuilds. Cross-slice reference: guarded like zuRotatorSyncPanel above. */
      if (typeof zuThemeCenterRebind === "function") { try { zuThemeCenterRebind(); } catch (e) { } }
    }
    function syncSettingsScroll() {
      if (typeof sysmonWantRecalc === "function") sysmonWantRecalc();   // 合并自原重复的 panel scroll 监听（满足 CV-03 监听预算，签名去重幂等）
      if (typeof epModelMenuPlace === "function") { try { epModelMenuPlace(); } catch (e) { } }   // v724：增强模型下拉开着时随设置滚动重判展开方向（复用本监听；菜单关着即返回，出错不殃及下文的导航断点与「更多」指示）
      var scrollBox = panel.querySelector(".zu-settings-body");
      if (!scrollBox) return;
      /* v566 三档导航断点：按面板实测宽切换，仅变化时写类名。
       * P >= 760 标准 208px；540 <= P < 760 紧凑 180px；P < 540 图标轨道 52px。 */
      var w = typeof panel.offsetWidth === "number" && panel.offsetWidth > 0 ? panel.offsetWidth : 0;
      if (!w && typeof panel.getBoundingClientRect === "function") {
        try { w = Math.round(panel.getBoundingClientRect().width || 0); } catch (eW) { w = 0; }
      }
      var navIcons = w > 0 && w < 540;
      var navCompact = w >= 540 && w < 760;
      if (!panel.classList.contains || panel.classList.contains("zu-nav-icons") !== navIcons) panel.classList.toggle("zu-nav-icons", navIcons);
      if (!panel.classList.contains || panel.classList.contains("zu-nav-compact") !== navCompact) panel.classList.toggle("zu-nav-compact", navCompact);
      var overflow = scrollBox.scrollHeight > scrollBox.clientHeight + 2;
      var more = overflow && scrollBox.scrollHeight - scrollBox.clientHeight - scrollBox.scrollTop > 2;
      if (!panel.classList.contains || panel.classList.contains("zu-settings-more") !== more) panel.classList.toggle("zu-settings-more", more);
    }
    var settingsOwnerId = "set-" + slot + "-" + String(pid);
    function clearSettingsLegacyInline() {
      if (!panel || !panel.style) return;
      if (panel.style.height) panel.style.height = "";
      if (panel.style.width) panel.style.width = "";
      if (panel.style.left) panel.style.left = "";
      if (panel.style.top) panel.style.top = "";
      if (typeof panel.style.removeProperty === "function") {
        try { panel.style.removeProperty("--zu-settings-height"); } catch (eRm) { }
      }
    }
    function syncSettingsViewport() {
      if (!panel.classList.contains("open")) return;
      clearSettingsLegacyInline();
      var titlebar = (typeof zuSettingsCoord === "object" && zuSettingsCoord && typeof zuSettingsCoord.detectTitlebarSafe === "function")
        ? zuSettingsCoord.detectTitlebarSafe() : 0;
      if (panel.style) {
        if (titlebar > 0 && typeof panel.style.setProperty === "function") {
          var tbVal = titlebar + "px";
          var curTb = typeof panel.style.getPropertyValue === "function" ? panel.style.getPropertyValue("--zu-set-titlebar") : "";
          if (curTb !== tbVal) panel.style.setProperty("--zu-set-titlebar", tbVal);
        } else if (typeof panel.style.removeProperty === "function") {
          try { panel.style.removeProperty("--zu-set-titlebar"); } catch (eRmTb) { }
        }
      }
      syncSettingsScroll();
    }
    var previousPanelFocus = null;
    function canFocusSettingsOrigin(el) {
      if (!el || el.isConnected === false || el.disabled || el.hidden) return false;
      var hasCs = typeof getComputedStyle === "function";
      if (typeof zuSettingsCoord === "object" && zuSettingsCoord && typeof zuSettingsCoord.isElVisible === "function") {
        if (!zuSettingsCoord.isElVisible(el)) return false;
      }
      if (el.offsetParent) return true;
      /* position:fixed 元素的 offsetParent 规范恒为 null，但仍可安全归还焦点 */
      if (el.style && el.style.position === "fixed") return true;
      if (hasCs) {
        try {
          var cs = getComputedStyle(el);
          if (cs && cs.position === "fixed" && cs.display !== "none" && cs.visibility !== "hidden") return true;
        } catch (eCs) { }
      }
      return false;
    }
    function closeSettings(restoreFocus) {
      if (typeof zuAccountHubSecStop === "function") zuAccountHubSecStop();
      if (typeof zuThemeCenterStop === "function") zuThemeCenterStop(); /* zu-theme-wire */   /* 关面板＝主题设置会话结束：中心 close 先落盘设置草稿再撤表单；重开面板按权威快照重建（2026-12-17 隔离宿主 #14） */
      if (typeof zuPetCenter !== "undefined" && zuPetCenter && typeof zuPetCenter.endPeek === "function") { try { zuPetCenter.endPeek(); } catch (ePcPeek) { } }   /* v591：关设置即结束「发送测试通知」的临时让位 */
      if (typeof epTest !== "undefined" && epTest && epTest.id && typeof epTestStop === "function") epTestStop(L("测试已取消。", "Test cancelled."));
      panel.classList.remove("open");
      if (panel.style && panel.style.display === "none") panel.style.display = "";
      if (panel.parentNode || panel.parentElement) panel.remove();   /* 关闭即整树脱离文档：打开时由 openSettings 挂回，监听与子树不重建 */
      var arcBodyDlg = typeof arcLogDlgFind === "function" ? arcLogDlgFind() : null;
      if (arcBodyDlg) arcBodyDlg.hidden = true;   /* v618：记录弹框挂 body（逃面板 transform 困局），关面板只收起**本实例**的（按令牌） */
      if (typeof arcLogDlgEsc === "function") arcLogDlgEsc(null, false);   /* v623：连带摘掉弹框打开期间挂的 Escape 监听 */
      if (typeof state !== "undefined" && state) state.arcDirty = null;   /* v619：关面板丢弃未保存草稿——脏标记不清会让重开的面板停在被放弃的草稿上（含空框），不按已保存配置回填 */
      if (typeof srcOrderReset === "function") srcOrderReset();   /* 套餐额度行序随面板重开按当下状态重排（09 分片；typeof 守卫兼容切片沙箱） */
      if (typeof zuPinDragClean === "function") zuPinDragClean(); /* Quota Monitor 1.1 R2：关面板即结束固定行拖动并补做拖动期间被推迟的结构刷新（09 分片） */
      /* 轮播实时预览定时器随面板关闭即停（不靠 tick 的 hidden 跳过空转）；panelEl 归属守卫防跨实例误杀 */
      if (typeof rotPreview !== "undefined" && rotPreview.timer && rotPreview.panelEl === panel) { clearInterval(rotPreview.timer); rotPreview.timer = null; }
      if (typeof zuMascotStopPreview === "function") zuMascotStopPreview();
      panel.setAttribute("aria-modal", "false");
      gear.setAttribute("aria-expanded", "false");
      if (typeof zuSettingsCoord === "object" && zuSettingsCoord && typeof zuSettingsCoord.deactivate === "function") {
        zuSettingsCoord.deactivate(settingsOwnerId);
      }
      if (restoreFocus !== false) {
        var target = canFocusSettingsOrigin(previousPanelFocus) ? previousPanelFocus : null;   // v155→v566：归还目标不可见不强行 focus，同时支持 position:fixed 入口
        if (!target && canFocusSettingsOrigin(gear)) target = gear;
        if (target) { try { target.focus(); } catch (e) { } }
      }
      previousPanelFocus = null;
      if (typeof sysmonWantRecalc === "function") sysmonWantRecalc();   // v356：设置页关闭后若无其他兴趣源则停采样（签名不变零开销；typeof 守卫兼容切片沙箱）
      if (typeof __perfDiag !== "undefined" && __perfDiag && typeof __perfDiag.onChatView === "function") { try { __perfDiag.onChatView(); } catch (ePdClose) { } }   /* v670：设置页关闭后若已武装则起 10s 体检 */
    }
    panel.addEventListener("scroll", syncSettingsScroll, true);
    panel.addEventListener("keydown", function (e) {
      if (!e || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (typeof zuSettingsCoord === "object" && zuSettingsCoord) {
        if (typeof zuSettingsCoord.hasOwnChildModal === "function" && zuSettingsCoord.hasOwnChildModal()) return;
      }
      if (e.key === "Escape") {
        closeSettings(true);
        if (e.preventDefault) e.preventDefault();
        if (e.stopPropagation) e.stopPropagation();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
        var nav = panel.querySelector(".zu-settings-nav");
        var rawButtons = nav ? nav.querySelectorAll(".zu-navitem") : [];
        var buttons = [];
        for (var bi = 0; bi < rawButtons.length; bi++) {
          var nb = rawButtons[bi];
          if (!nb || nb.disabled || nb.hidden) continue;
          if (nb.style && (nb.style.display === "none" || nb.style.visibility === "hidden")) continue;
          buttons.push(nb);
        }
        var current = buttons.indexOf(document.activeElement);
        if (current < 0 || !buttons.length) return;
        if (e.key === "Home") current = 0;
        else if (e.key === "End") current = buttons.length - 1;
        else current = (current + (e.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length;
        if (e.preventDefault) e.preventDefault();
        if (e.stopPropagation) e.stopPropagation();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        buttons[current].focus();
      }
    });
    buildPanel();
    /* v80：面板挂 body（fixed 视口坐标），不再挂 bar——条长进输入卡片（overflow-hidden）
     * 内部后，absolute 面板会被卡片裁掉。同 .tip 挂 body 的先例；.zusage-panel 类供
     * 全局清理与 isOwnOverlay 命中。 */
    panel.className = "panel zu-settings zusage-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "false");
    panel.setAttribute("aria-label", L("状态条设置", "Status bar settings"));
    /* 面板创建后保持脱离文档（关闭态不在 DOM）：
     * 每次打开由 09 分片 openSettings 在置 .open 前挂回 body，遮罩仍由 zuSettingsCoord 插在面板正前方。 */
    /* 子代理统一浮层（v217，原 v49 明细面板节点原位改造）：悬停预览/点击固定共用，
     * 与设置面板同款 .panel 机制 + zusage-panel 全局清理命中；非模态 dialog（同设置面板） */
    var subPanel = document.createElement("div");
    subPanel.className = "panel zu-sub-pop zusage-panel";
    subPanel.setAttribute("role", "dialog");
    subPanel.setAttribute("aria-modal", "false");
    subPanel.setAttribute("aria-label", L("子代理", "Sub-agents"));
    document.body.appendChild(subPanel);
    /* v215：面板内模型行 ? 图标 → 费用说明气泡（复用 fxTip 单例与 tip 同款委托；
     * 仅 data-model 上下文有效，随面板元素移除一并回收，无需独立 dispose） */
    subPanel.addEventListener("mouseover", function (e) {
      var q = e.target && e.target.closest && e.target.closest(".tip-fxq");
      if (q) {
        cancelFxHide();
        var dm = q.getAttribute && q.getAttribute("data-model");
        var info = { type: "default" };
        if (dm) {
          var dr = q.getAttribute("data-rates");
          var parsed = null;
          try { parsed = dr ? JSON.parse(dr) : null; } catch (e1) { parsed = null; }
          var mc = parseInt(q.getAttribute("data-mcount") || "1", 10) || 1;   // v248：汇总 KPI 多模型 → 计价范围
          /* v534：多模型卡同样透传牌价上下文
           * （fxqIcon 随 data-rates 带用量最多模型的 tier/providers），气泡三行可达 */
          info = mc > 1
            ? { type: "scope", count: mc, scope: q.getAttribute("data-mscope") || "", rates: parsed }
            : { type: "model", model: dm, rates: parsed };
        }
        showFxTip(q, info);
      }
    });
    subPanel.addEventListener("mouseout", function (e) {
      if (!(e.target && e.target.closest && e.target.closest(".tip-fxq"))) return;
      var to = e.relatedTarget;
      if (to && (to === fxTip || (fxTip.contains && fxTip.contains(to)))) return;
      scheduleFxHide();
    });
    /* 自绘 tooltip：向上弹出（v45 起配空中走廊，移入点击不再被移开即隐掐断）；取代原生 title（方向不可控，在窗口底边会朝下被遮挡） */
    /* 自绘 tooltip 挂 body（fixed 视口坐标）：挂 bar 内会被消息流的层叠上下文盖住（v31 实证） */
    var tip = document.createElement("div");
    tip.className = "tip zusage-tip-root";
    tip.id = slot === 0 ? "zusage-tip" : "zusage-tip-" + slot;
    tip.setAttribute("role", "tooltip");
    tip.style.display = "none";
    /* v281：图表横向滚动时按柱体新 rect 重定位 Portal（柱滚出可视区即收） */
    tip.addEventListener("scroll", function () {
      if (tipFor) spdHoverPortalPlace(tip, speedChartHover);
    }, true);
    document.body.appendChild(tip);
    /* 预估费用 ? 图标 → 说明小气泡（fxTip 模块级单例；mouseover 委托，innerHTML 重建不丢）。
     * mouseout 移入气泡本体时保持（relatedTarget 判定），离开延迟收起（scheduleFxHide）。 */
    tip.addEventListener("mouseover", function (e) {
      var q = e.target && e.target.closest && e.target.closest(".tip-fxq");
      if (q) {
        cancelFxHide();
        /* v214.1 气泡上下文：明细行 icon（data-model）→ 该模型单价；项目卡内 → 项目计价范围；
         * v248 KPI icon 另带 data-mcount>1 → 计价范围行（scope 名词随 data-mscope）。 */
        var info = { type: "default" };
        var inProject = !!(q.closest && q.closest(".zu-project-tip"));
        var dm = q.getAttribute && q.getAttribute("data-model");
        if (dm) {
          /* 单价随 icon 的 data-rates 属性携带（生成时已绑定该行模型），零跨语境查找 */
          var dr = q.getAttribute("data-rates");
          var parsed = null;
          try { parsed = dr ? JSON.parse(dr) : null; } catch (e) { parsed = null; }
          var mc = parseInt(q.getAttribute("data-mcount") || "1", 10) || 1;
          /* v534：同上——scope 型透传牌价上下文 */
          info = mc > 1
            ? { type: "scope", count: mc, scope: q.getAttribute("data-mscope") || "", rates: parsed }
            : { type: "model", model: dm, rates: parsed };
        } else if (inProject) {
          var pjModels = (lastView && lastView.session && lastView.session.project && lastView.session.project.models) || [];
          info = { type: "project", count: pjModels.length };
        }
        showFxTip(q, info);
      }
    });
    /* v214 项目卡展开/收起：局部更新模型区（statRankDoMore），不整卡重建 */
    /* v329：展开/收起委托共用函数（pointerdown 提前生效 + 阻止宿主失焦 + 配合 click 幂等防重复翻转） */
    var lastMoreDownAt = 0;
    function projTipMoreActivate(e) {
      var btn = e.target && e.target.closest && e.target.closest(".zu-pj-more");
      if (!btn) return false;
      e.stopPropagation();
      if (e.preventDefault) e.preventDefault();
      if (e.type === "pointerdown" && e.button) return true;   // 右/中键不翻转
      if (e.type === "pointerdown") {
        lastMoreDownAt = Date.now();
      } else if (lastMoreDownAt) {
        /* pointerdown 已翻转：其后的 click 一次性吞掉（与按住时长无关；3s 过期兜底拖出松开无 click 的残留） */
        var swallow = Date.now() - lastMoreDownAt < 3000;
        lastMoreDownAt = 0;
        if (swallow) return true;
      }
      /* v331/v670：仅剩项目明细表的展开（data-kind="proj"）；模型排行的展开按钮
       * 是 .zu-mr-more（data-zu-mr-more），由 07 分片的 statRankActivate 承接 */
      projTipApplyProjects(btn, !projTipProjExpanded);
      return true;
    }
    /* v331 项目卡双范围 Tab（当前项目/全部项目）：与 speedTabActivate 同款时序——
     * pointerdown 同步切换（v276 纪律：被遮挡窗口 rAF 冻结，重编必须同步落地），
     * 其后的 click 一次性吞掉（键盘 Enter 只发 click 走原路径）。 */
    var lastScopeDownAt = 0, lastScopeTab = null;
    function projTipTabActivate(e) {
      var tab = e.target && e.target.closest && e.target.closest(".zu-pj-tab");
      if (!tab) return false;
      e.stopPropagation();
      if (e.preventDefault) e.preventDefault();
      if (e.type === "pointerdown" && e.button) return true;   // 右/中键不切换
      if (e.type === "pointerdown") {
        lastScopeDownAt = Date.now();
        lastScopeTab = tab;
      } else if (lastScopeDownAt) {
        /* pointerdown 已切换：其后同键 click 一次性吞掉；不同键（如键盘 Enter 切另一
         * Tab）不吞——review MINOR：无条件 3s 窗会吃掉无 pointerdown 的键盘首击 */
        var swallow = Date.now() - lastScopeDownAt < 3000 && tab === lastScopeTab;
        lastScopeDownAt = 0;
        lastScopeTab = null;
        if (swallow) return true;
      }
      var scope = tab.getAttribute("data-scope") === "all" ? "all" : "cur";
      if (scope !== projTipScope) {
        var hadFocus = typeof document !== "undefined" && document.activeElement === tab;
        projTipScope = scope;
        projTipProjExpanded = false;   // 切范围重置项目明细展开（模型明细展开态保留）
        projTipRebuildNow();
        if (hadFocus) {   // 键盘 Enter 切换：重编销毁了被按按钮，焦点归还新选中 Tab（review MINOR）
          var on = tip.querySelector(".zu-pj-tab.on");
          if (on && on.focus) on.focus();
        }
      }
      return true;
    }
    /* v331：Tab 切换同步整卡重编（数据源=projTipPj 快照；下一帧 render 以新帧覆盖）。
     * 与 speedRebuildNow 同构：改 __tip 后 drawTip 走 tipSig 幂等路径。宿主解析：
     * 生产路径 tooltip 必经 showTipFor 打开（tipFor=条目格、__tip 在格上）；tipFor
     * 缺席时回退 tip 容器（drawTip 对二者都消费 __tip，焦点打开前/替身环境兜底）。 */
    function projTipRebuildNow() {
      var host = (tipFor && tipFor.__tip !== undefined) ? tipFor : tip;
      if (host && projTipPj) {
        var prevBottom = (typeof projTipPrevBottom === "function") ? projTipPrevBottom() : 0;
        host.__tip = "\x01" + buildProjectTipHTML(projTipPj, projTipKey);
        drawTip(host, true, true);
        if (typeof projTipPositionGrowUp === "function") projTipPositionGrowUp(host, prevBottom);
      }
    }
    /* v276：整卡重编同步执行——v275 曾用 rAF 合并「重建风暴」，但被遮挡窗口的
     * 渲染帧暂停会让 rAF 永不执行（本机 ZCode 常被 Chrome/飞书遮挡），切 Tab 后
     * tooltip 僵在旧内容（用户实报「会话切到项目卡死」）。同步重编单次 1-3ms
     * 可承受，是被遮挡窗口下唯一可靠路径；连点去抖不再需要。 */
    var speedRebuildNow = function () {
      if (tipFor && typeof speedTipRebuild === "function") {
        tipFor.__tip = speedTipRebuild(speedChartHover, speedSel);
        drawTip(tipFor, true);
        spdHoverPortalSync(tip, speedChartHover);   /* v281：切 Tab 旧卡立即失效（§7.3） */
      }
    };
    /* v263：Tab 切换共用函数。生成中 updateLive 每 100ms 重编整卡（估算/计时走字让
     * tipSig 每 tick 变化 → innerHTML 重建），mousedown 命中的按钮在 mouseup 前被替换，
     * click 落到共同祖先、closest(".zu-sv-tab") 为 null——用户实报「Tab 点击无效」的根因。
     * pointerdown 在重建窗口之前同步完成切换（此时按钮节点必然存活）；与 click 委托
     * 幂等共存（重建未发生时 click 再跑一遍同值切换无害），键盘 Enter 只发 click 走原路径。 */
    function speedTabActivate(e) {
      var tab = e.target && e.target.closest && e.target.closest(".zu-sv-tab");
      if (!tab) return false;
      e.stopPropagation();
      var grp = tab.getAttribute("data-sv-group"), val = tab.getAttribute("data-sv-val");
      if ((grp === "range" && SPD_RANGES.indexOf(val) >= 0) ||
          (grp === "period" && SPD_PERIODS.indexOf(val) >= 0)) {
        speedSel[grp] = val;
        if (speedSel.pop) speedSel.pop.open = false;   /* v384：切 Tab 收起筛选弹出层 */
        if (speedSel.mpop) speedSel.mpop.open = false;   /* v479：切 Tab 收起月历弹层（所选月保留） */
        speedChartHover = -1; speedInteractAt = Date.now();
        /* v272：维度切换移除，dim 恒 time，无需按范围归位 */
        speedRebuildNow();
      }
      return true;
    }
    /* V4.4 §23：经典速度卡（V3 整卡）退役——筛选/月历交互链随分片一并移除。 */
    /* 任何按下交互（含维度 select、柱）都立即进入 600ms 交互冻结：原生下拉展开期间
     * 页面不收 mousemove，若中途重建整卡会销毁展开中的 select——按下即冻结补住这条缝。 */
    /* v275：指针在 tip 内的原生 pointermove 直接保活——mousemove 处理器有 150ms
     * 节流采样盲区，快速移入/静止时 mouseInBar 可能停留 false，left-bar 等 force
     * 路径就能关掉用户正在交互的 tooltip（用户实报「有时候点击 tab 直接关闭」）；
     * pointermove 高频纯赋值无开销，绕开节流盲区让总闸始终可靠。 */
    tip.addEventListener("pointermove", function () {
      mouseInBar = true;
      cancelTipGrace();
    });
    /* v277：入口活体检查方案下无宽限期，focusin 无需保活（edge 真离开时焦点随走） */
    tip.addEventListener("pointerdown", function (e) {
      /* v265：按下即建总闸——快速移动/合成指针下 mousemove 采样可能全部被 150ms
       * 节流丢弃，mouseInBar 停留 false（tooltip 常经 focusin 打开，不经 mousemove），
       * 一次快照推送的 render-orphan 就能关掉正在交互的 tooltip，点击落在消息区。
       * 「指针按在 tip 内」这一事实本身就是最强保活信号，先于一切判定生效。 */
      mouseInBar = true;
      cancelTipGrace();
      lastTipDownAt = Date.now();
      speedInteractAt = Date.now();
      /* v479（spec §28.5）点弹层之外即收：月历弹层开着且按在弹层与胶囊之外 → 先收弹层并
       * 重绘。被点的控件（Tab/筛选 chips 等）照常由下面的分支处理——它们从已脱离的旧
       * 节点读属性，不受这次重绘影响；胶囊本身与弹层内部不算「之外」，交给 spd3MonthAct。 */
      if (projTipTabActivate(e)) return;
      if (projTipMoreActivate(e)) return;
      speedTabActivate(e);
    });
    tip.addEventListener("mousedown", function (e) {
      /* v329：防止 tip 内交互元素在 mousedown 冒泡至宿主导致编辑器失焦或关闭卡片；
       * v331：双范围 Tab 同入名单 */
      var t = e.target;
      if (!t || !t.closest) return;
      var interactive = t.closest(".zu-pj-more") || t.closest(".zu-mr-more") || t.closest(".zu-mr-sort") || t.closest(".zu-mr-dir") || t.closest(".zu-mr-row") || t.closest(".zu-pj-tab") || t.closest(".zu-sv-tab") || t.closest("[data-zu-sys-th]") || t.closest(".zu-chart-section button") ||
        t.closest(".zu-sv3-fbar") || (t.closest(".zu-sv3-fpop") && !t.classList.contains("zu-sv3-fpop-input")) ||
        t.closest(".zu-sv3-mnav") || t.closest(".zu-sv3-mpop") ||   /* v479：月份导航胶囊与月历弹层 */
        t.closest(".zu-sv3-more") || t.closest(".zu-sv3-empty-wrap");   /* v384 筛选区 + v387 空态动作入名单；搜索输入框豁免 */
      if (interactive) {
        e.stopPropagation();
        if (e.preventDefault) e.preventDefault();
      }
    });
    tip.addEventListener("click", function (e) {
      if (projTipTabActivate(e)) return;
      if (projTipMoreActivate(e)) return;
      /* v362 sysmon 阈值说明：点击 ⓘ 切换内联展开区（只切 hidden 不重建整卡，
       * 无「按钮被替换吞 click」竞态，无需进 pointerdown；toggle 非同值幂等，
       * 双路径委托会翻回去，故只挂 click（含键盘 Enter））。切换后重定位——
       * 展开区高度 +~124px，keepTop 顶边不动、底边钳制防越出视口。 */
      if (e.target && e.target.closest && e.target.closest("[data-zu-sys-th]")) {
        tip.__zuSysExp = !tip.__zuSysExp;
        var sysExpBox = tip.querySelector("[data-zu-sys-thexp]");
        if (sysExpBox) sysExpBox.hidden = !tip.__zuSysExp;
        var sysExpBtn = e.target.closest("[data-zu-sys-th]");
        if (sysExpBtn) sysExpBtn.setAttribute("aria-expanded", tip.__zuSysExp ? "true" : "false");
        if (tipFor) positionTip(tipFor, true);
        return;
      }
      /* v254 速度 Tooltip 双 Tab：事件委托挂 tip 本体，改实例闭包选择后经
       * speedTipRebuild 整卡重编（签名幂等），旧 hover 卡随筛选切换自动收起。
       * v263：鼠标路径已提前到 pointerdown（见上），此处保留键盘 Enter 与兜底。
       * v384：V3 筛选 toggle 动作 click 只认键盘路径（e.detail===0），防双路径翻转。 */
      speedTabActivate(e);
    });
    /* 项目卡内部 Escape：先收档位说明浮层（v282，只收浮层不关卡）、再收费用说明
     * （fxTip），否则关卡；关闭后焦点归还仍存活的触发项。 */
    tip.addEventListener("keydown", function (e) {
      if (e.key === "Tab" && e.shiftKey && e.target && e.target.classList && e.target.classList.contains("zu-turn-models") && tipFor) {
        e.preventDefault();
        tipFor.focus();
        return;
      }
      if (e.key !== "Escape") return;
      e.stopPropagation();
      /* v384 M1：热力格/命中列方向键移动（roving tabindex 翻转）。步长：month 网格
       * .zu3-hm-grid 行主序 7 列（右=+1/下=+7）；hist 网格 .zu3-hh-grid 列主序 7 行
       * （下=+1/右=+7）；charts 命中列 .zu-sv3-hit 只支持左右 ±1。 */
      var ac3 = e.target && e.target.closest && e.target.closest(".zu-hm-cell,.zu-sv3-hit");
      if (ac3 && typeof e.key === "string" && e.key.indexOf("Arrow") === 0) {
        var idx3 = parseInt(ac3.getAttribute("data-i"), 10);
        if (idx3 >= 0) {
          var isHit3 = ac3.classList.contains("zu-sv3-hit");
          var isHist3 = !isHit3 && !!ac3.closest(".zu3-hh-grid");
          /* v387 MINOR-5：hist 月聚合分支（.zu3-hh-mo）一列=一月单格（跨 7 行），
           * 右左 ±1 月；上下无同列相邻格不移动。 */
          var isMo3 = !isHit3 && !isHist3 && !!ac3.closest(".zu3-hh-mo");
          var step3 = e.key === "ArrowRight" ? (isHit3 || !isHist3 || isMo3 ? 1 : 7)
            : e.key === "ArrowLeft" ? (isHit3 || !isHist3 || isMo3 ? -1 : -7)
            : e.key === "ArrowDown" ? (isHist3 && !isMo3 ? 1 : 7)
            : e.key === "ArrowUp" ? (isHist3 && !isMo3 ? -1 : -7) : 0;
          if (step3) {
            var nu3 = tip.querySelector('.zu-hm-cell[data-i="' + (idx3 + step3) + '"],.zu-sv3-hit[data-i="' + (idx3 + step3) + '"]');
            if (nu3 && nu3 !== ac3) {
              e.preventDefault();
              ac3.setAttribute("tabindex", "-1");
              nu3.setAttribute("tabindex", "0");
              if (nu3.focus) nu3.focus();
            } else if (!nu3) e.preventDefault();   /* 越界：吞掉方向键防滚动 */
            return;
          }
        }
      }
      /* v703：范围说明轻弹层优先收起（不关闭主统计卡）；v641：图表选中态次之 */
      if (typeof statScopeEsc === "function" && statScopeEsc()) return;
      if (typeof statChartEscSelect === "function" && statChartEscSelect()) return;
      if (spdLegendTip.style.display === "block") { spdLegendTipHide(); return; }
      if (fxTip.style.display === "block") { hideFxTip(); return; }
      var back = tipFor;
      hideTip(true, "escape");
      restoringFocus = true;
      /* 还焦守卫：Escape 的默认行为没有被拦（本链只 stopPropagation，宿主的键盘语义照旧），Chromium 随后会把窗口
       * 焦点抖一下（约 25ms 后失焦、再复焦，当前焦点元素重发 focusout／focusin；合成事件与纯 DOM 复现不了）——
       * 这一次 focusin 不是键盘聚焦，不能把刚收起的浮层又打开。只认还焦的那个条目、只在这一小段时间内。 */
      escRefocusGuard = back && back.focus ? { el: back, until: Date.now() + 400 } : null;
      try { if (back && back.focus) back.focus(); } finally { setTimeout(function () { restoringFocus = false; }, 0); }
    });
    tip.addEventListener("mouseout", function (e) {
      if (!(e.target && e.target.closest && e.target.closest(".tip-fxq"))) return;
      var to = e.relatedTarget;
      if (to && (to === fxTip || (fxTip.contains && fxTip.contains(to)))) return;
      scheduleFxHide();
    });
    /* v232 速度柱状图悬停/键盘焦点：委托挂 tip 本体（innerHTML 重建不丢，tip.remove()
     * 随实例消亡、无需进 dispose）。悬停段下标存实例闭包，经 speedTipRebuild 整卡重编
     * （cur 类与信息卡随串自愈 → 数据刷新整卡重建不丢悬停状态）；v240 起 -1/离开=不显示信息卡。 */
    function zuSpeedChartPick(idx) {
      if (idx === speedChartHover) return;
      /* v637：innerHTML 拆卸期间聚焦柱的 blur/focusout 先于节点脱离同步派发，会经本
       * 函数重入 drawTip 再设 innerHTML（Chromium 抛 NotFoundError 丢信息卡、焦点跌落）。
       * v636 前窗口 blur 捕获无过滤，拆卸 blur 先走 tipBoundaryHide→hideTip 置空 tipFor
       * 意外拦下了这条链；blur 过滤修正后在此显式门禁：拆卸中的收卡重建丢弃，若本次
       * 重建携带焦点，拾取链经焦点归还的 focusin 重新对齐悬停段（终态一致）。 */
      if (tip.__zuInnerSwap) return;
      /* v291：热力图格子（.zu-hm-cell）与柱体（.zu-sc-col）共用同一悬停/焦点契约 */
      var hadFocus = tip.contains(document.activeElement) &&
        document.activeElement.closest && document.activeElement.closest(".zu-sc-col,.zu-hm-cell,.zu-sv3-hit");
      speedChartHover = idx; speedInteractAt = Date.now();
      if (tipFor && typeof speedTipRebuild === "function") {
        var t2 = speedTipRebuild(speedChartHover, speedSel);
        if (t2 && tipFor.__tip !== undefined) {
          tipFor.__tip = t2;
          drawTip(tipFor, true);
          /* innerHTML 重建会销毁聚焦的柱节点（焦点落 body、Tab 序断裂）——归位 */
          if (hadFocus && idx >= 0) {
            var nu2 = tip.querySelector('.zu-sc-col[data-i="' + idx + '"],.zu-hm-cell[data-i="' + idx + '"],.zu-sv3-hit[data-i="' + idx + '"]');
            if (nu2 && nu2.focus) nu2.focus();
          }
        }
        spdHoverPortalSync(tip, idx);   /* v281：Portal 卡渲染+定位（idx=-1 即收起） */
      }
    }
    tip.addEventListener("mouseover", function (e) {
      var col = e.target && e.target.closest && e.target.closest(".zu-sc-col,.zu-hm-cell,.zu-sv3-hit");
      if (col) zuSpeedChartPick(parseInt(col.getAttribute("data-i"), 10) || 0);
      var lb = e.target && e.target.closest && e.target.closest(".zu-sv-legend-btn");
      if (lb) spdLegendTipShow(lb);   /* v282：问号 hover 即显档位说明 */
    });
    /* v290 图表区滚轮横滚（2026-11-08 用户规格）：wheel 委托在 tip 本体（随 tip.remove()
     * 消亡，非全局监听）——指针在 .zu-sc-wrap 上且确可横滚时 deltaY 换算 scrollLeft，
     * preventDefault 阻止页面竖滚；不可横滚不拦截，默认行为照旧。 */
    tip.addEventListener("wheel", function (e) {
      var wrap = e.target && e.target.closest && e.target.closest(".zu-sc-wrap");
      if (!wrap || wrap.scrollWidth <= wrap.clientWidth + 1) return;
      var d = (e.deltaY || 0) + (e.deltaX || 0);
      if (!d) return;
      var before = wrap.scrollLeft;
      wrap.scrollLeft += d;
      if (wrap.scrollLeft !== before) e.preventDefault();
    }, { passive: false });
    tip.addEventListener("mouseout", function (e) {
      var to = e.relatedTarget;
      var lb = e.target && e.target.closest && e.target.closest(".zu-sv-legend-btn");
      if (lb) {   /* v282：icon→卡保活；icon→柱体由 Portal show 侧互斥立即收 */
        if (!(to && to.closest && (to.closest(".zu-sv-legend-btn") || to.closest(".zu-sv-legend-tip"))))
          spdLegendTipScheduleHide();
        return;
      }
      var col = e.target && e.target.closest && e.target.closest(".zu-sc-col,.zu-hm-cell,.zu-sv3-hit");
      if (!col) return;
      /* v242:移入另一根柱时同样交给 mouseover 切段,避免 out(-1)→in(B) 双重整卡重建闪烁 */
      if (to && to.closest && to.closest(".zu-sc-col,.zu-hm-cell,.zu-sv3-hit")) return;
      zuSpeedChartPick(-1);
    });
    tip.addEventListener("focusin", function (e) {
      var col = e.target && e.target.closest && e.target.closest(".zu-sc-col,.zu-hm-cell,.zu-sv3-hit");
      if (col) zuSpeedChartPick(parseInt(col.getAttribute("data-i"), 10) || 0);
      var lb = e.target && e.target.closest && e.target.closest(".zu-sv-legend-btn");
      if (lb) spdLegendTipShow(lb);   /* v282：键盘聚焦问号同样显示 */
    });
    tip.addEventListener("focusout", function (e) {
      if (e.target && e.target.classList && e.target.classList.contains("zu-turn-models") &&
          !(e.relatedTarget && (tip.contains(e.relatedTarget) || (main && main.contains(e.relatedTarget))))) {
        mouseInBar = false;
        hideTip(true, "focus-leave");
      }
      var col = e.target && e.target.closest && e.target.closest(".zu-sc-col,.zu-hm-cell,.zu-sv3-hit");
      /* v242:relatedTarget 落在另一根柱上时不得收卡重建——focusout 先于 focusin,
       * 此处重建会销毁即将接收焦点的目标柱(焦点跌落 body、Tab 序断裂) */
      if (col && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest(".zu-sc-col,.zu-hm-cell,.zu-sv3-hit"))) zuSpeedChartPick(-1);
      var lb = e.target && e.target.closest && e.target.closest(".zu-sv-legend-btn");
      if (lb && !(e.relatedTarget && e.relatedTarget.closest && (e.relatedTarget.closest(".zu-sv-legend-btn") || e.relatedTarget.closest(".zu-sv-legend-tip"))))
        spdLegendTipScheduleHide();
    });


    bar.appendChild(style);           // 样式随条走，不进 head（防清理）
    /* 内联兜底：即使样式表意外失效，定位行为也不退化。
     * z-index 50：压得过聊天列表/输入框外层容器（Tailwind z-20），又不盖权限菜单等弹层（实测值）。 */
    bar.style.position = "fixed";
    bar.style.zIndex = "50";
    document.body.appendChild(bar);

    /* ---------- 超限告警气泡（v39）：当前会话"上下文超限被拒"时自动弹出，随条定位 ---------- */
    var excBubble = document.createElement("div");
    excBubble.className = "zusage-exc";
    /* 文案只进 textContent/静态 innerHTML；会话 ID 是动态数据，一律走 textContent 防注入。
     * 面板语言切换时 rebuildExcBubble() 重建气泡文案。 */
    var excSid, excCopied;
    function rebuildExcBubble() {
      if (excCopied) clearTimeout(excCopied.timer);
      excBubble.innerHTML =
      '<div class="xb-head"><span class="xb-title">' + L("⚠ 上下文超限", "⚠ Context over limit") + '</span>' +
      '<span class="xb-close" aria-label="' + L("关闭，本次不再提醒", "Close; do not remind again this session") + '">✕</span></div>' +
      '<div class="xb-step">' + L("最近一次请求因超出上下文窗口容量被拒绝，本轮对话暂时无法继续。建议依次尝试：",
        "The latest request was rejected for exceeding the context window; this turn cannot continue for now. Try these in order:") + '</div>' +
      '<div class="xb-step">' + L("① 回滚上一轮对话，去掉超限的那次请求后继续；",
        "① Roll back the previous turn, drop the over-limit request and continue;") + '</div>' +
      '<div class="xb-step">' + L("② 换用上下文窗口更大的模型继续，或压缩 / 精简本会话；",
        "② Continue with a larger-window model, or compress / trim this session;") + '</div>' +
      '<div class="xb-step">' + L("③ 仍无法解决时，新开一个对话，把下面的会话 ID（必要时连同工作区路径）发给它，让新会话读取本会话的记录文件接手修复。",
        "③ If that still fails, start a new conversation and send it the session ID below (workspace path if needed) — the new session can pick up this session's rollout files to take over.") + '</div>' +
      '<div>' + L("会话 ID：", "Session ID: ") + '<span class="xb-sid"></span><span class="xb-copied">' + L("已复制", "Copied") + '</span></div>';
      excSid = excBubble.querySelector(".xb-sid");
      excCopied = excBubble.querySelector(".xb-copied");
      excSid.addEventListener("click", onExcSidCopy);
      excBubble.querySelector(".xb-close").addEventListener("click", onExcClose);
    }
    function onExcSidCopy() {
      if (inactive() || !excSid.textContent) return;
      try {
        var ta = document.createElement("textarea");
        ta.value = excSid.textContent;
        ta.style.cssText = "position:fixed;left:-9999px;top:0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      } catch (e) { }
      excCopied.style.display = "inline";
      clearTimeout(excCopied.timer);
      excCopied.timer = setTimeout(function () { excCopied.style.display = "none"; }, 1500);
    }
    function onExcClose() {
      if (inactive()) return;
      excGone = true;
      syncExcBubble();
    }
    rebuildExcBubble();
    document.body.appendChild(excBubble);

    /* ---------- 主题跟随（v58）：深浅由客户端根元素 .dark 类驱动 ----------
     * 客户端主题切换时往 <html> 挂/摘 .dark（zai-dark 时挂；theme-zai-* 同步），整套
     * CSS 变量（--color-background/foreground/border/hover/card/destructive/brand/
     * terminal-* …）随级联翻转，上面的配色自动换装 —— 本块只负责观察 .dark 摘挂，
     * 同步 .zu-light（仅剩阴影/光晕程度性覆盖）。观察类属性而非 matchMedia：
     * 信号源与变量翻转同源，客户端强制浅色+系统深色等错位态不会劈叉。 */
    var rootEl = document.documentElement;
    function themeIsDark() {
      try { return rootEl.classList.contains("dark"); } catch (e) { return true; }
    }
    var themeDark = themeIsDark();
    function applyTheme() {
      bar.classList.toggle("zu-light", !themeDark);
      tip.classList.toggle("zu-light", !themeDark);
      excBubble.classList.toggle("zu-light", !themeDark);
      /* v80：面板挂 body 后不在 bar 的 zu-light 作用域内，自带类（.panel.zu-light） */
      panel.classList.toggle("zu-light", !themeDark);
      subPanel.classList.toggle("zu-light", !themeDark);
      if (typeof zuSettingsCoord === "object" && zuSettingsCoord && typeof zuSettingsCoord.syncTheme === "function") zuSettingsCoord.syncTheme(!themeDark);   // v566：设置遮罩随主题实时切换
      if (mpModalThemeSync) mpModalThemeSync(!themeDark);   // v132：模型拉取弹窗随主题实时换装
    }
    try {
      themeObserver = new MutationObserver(function () {
        var d = themeIsDark();
        if (d !== themeDark) { themeDark = d; applyTheme(); }
        if (typeof statChartThemeChanged === "function") statChartThemeChanged();
        queuePillSurface();
      });
      themeObserver.observe(rootEl, { attributes: true, attributeFilter: ["class", "style"] });
    } catch (e) { }
    applyTheme();

    var $ = function (id) { return bar.querySelector(id); };
    var main = bar.querySelector(".zu-main"), gear = bar.querySelector(".zu-gear"), moreButton = bar.querySelector(".zu-more");
    /* v172 跨窗口红点收敛：其它窗口 ack 写 zusage3.updSeen 后本实例重算（storage 只在其它窗口触发；
       实例级注册，随 disposeOverlay 的 globalListeners 统一清理）。
       v352：排序/优先级两键同链回读——窗口 A 改布局后 B 即时跟进并重算折叠，
       防止 B 后续 persist() 用陈旧内存值覆盖（与 persistBarOrder 定向写配套）。 */
    listenGlobal(window, "storage", function (e) {
      if (e && (e.key === LS.barOrder || e.key === LS.barPriority)) {
        var changed = false;
        try {
          var o = zuBarOrderNormalize(JSON.parse(ls(LS.barOrder, "null")));
          if (JSON.stringify(o) !== JSON.stringify(state.barOrder)) { state.barOrder = o; changed = true; }
        } catch (eO) { }
        try {
          var p = zuBarPriorityNormalize(JSON.parse(ls(LS.barPriority, "null")));
          if (JSON.stringify(p) !== JSON.stringify(state.barPriority)) { state.barPriority = p; changed = true; }
        } catch (eP) { }
        if (changed) {
          foldDirty = true;
          renderAll(false);
          if (panel.classList.contains("open")) refreshLayoutEditor(null, null);
        }
        return;
      }
      if (e && e.key === LS.sysmonCfg) {   // v356：系统状态配置跨窗同步（他窗改阈值/格式即跟）
        var scN;
        try { scN = (typeof zuRcRegReady === "function" && zuRcRegReady() ? zuRcNormalizeCfg : normalizeSysmonCfg)(JSON.parse(ls(LS.sysmonCfg, "null"))); } catch (eS) { return; }   // v500：跨窗同步保留 V2 键
        if (JSON.stringify(scN) !== JSON.stringify(state.sysmonCfg)) {
          state.sysmonCfg = scN;
          renderAll(false);
          try { sysmonApplyFace(); } catch (eF) { }
          sysmonWantRecalc(true);
          if (panel.classList.contains("open")) syncPanel();
        }
        return;
      }
      if (e && (e.key === LS.quotaDisplay || e.key === LS.quotaBarOn || e.key === LS.quotaPinnedSources ||
                e.key === LS.quotaLabelStyle || e.key === LS.quotaMaxVisible)) {
        /* issue 982：额度五键跨窗同步（他窗改显示位置 / 排序卡开关 / 固定来源 / 名称 / 最大数即跟）——storage 事件
           只在别的窗口触发，这里回读归一后与内存比较，只更新内存、不回写（回写即循环）；变了才重报订阅与重渲染。 */
        var qChanged = false, qDisp = zuQuotaDisplayNormalize(ls(LS.quotaDisplay, "inline"));
        if (qDisp !== state.quotaDisplay) { state.quotaDisplay = qDisp; qChanged = true; }
        var qBar = ls(LS.quotaBarOn, "") === "1";
        if (qBar !== (state.quotaBarOn === true)) { state.quotaBarOn = qBar; qChanged = true; }
        if (typeof zuQuotaSourcePrefsFromStore === "function") {
          var qPrefs = zuQuotaSourcePrefsFromStore(false);
          if (JSON.stringify(qPrefs.pinned) !== JSON.stringify(state.quotaPinnedSources) ||
              qPrefs.labelStyle !== state.quotaLabelStyle || qPrefs.maxVisible !== state.quotaMaxVisible) {
            state.quotaPinnedSources = qPrefs.pinned;
            state.quotaLabelStyle = qPrefs.labelStyle; state.quotaMaxVisible = qPrefs.maxVisible; qChanged = true;
          }
        }
        if (qChanged) {
          if (typeof reportQuotaSelections === "function") reportQuotaSelections();
          renderAll(false);
          if (panel.classList.contains("open") && (typeof activeSettingsSec !== "function" || activeSettingsSec() === "quota" || activeSettingsSec() === "display") && typeof syncPanel === "function") syncPanel();
        }
        return;
      }
      if (e && (e.key === LS.csLayout || e.key === LS.csDivider || e.key === LS.csPillMode || e.key === LS.csMergeSpeed ||
                e.key === LS.csNativeAfter || e.key === LS.csDivs || e.key === LS.csNativeHide)) {
        /* v781：cs 七键跨窗同步（v352 排序键同款理由）——他窗改布局/锚/✂/显隐/合并本窗即时跟进，
         * 防本窗后续 persistCsLayoutMarks/setCsPref 定向写用陈旧内存值覆盖他窗新值 */
        var csChanged = false;
        try { var c1 = zuCsLayoutNormalize(ls(LS.csLayout, "")); if (c1 !== state.csLayout) { state.csLayout = c1; csChanged = true; } } catch (eC1) { }
        try { var c2 = zuCsDividerNormalize(ls(LS.csDivider, "")); if (c2 !== state.csDivider) { state.csDivider = c2; csChanged = true; } } catch (eC2) { }
        try { var c3 = zuCsPillModeNormalize(ls(LS.csPillMode, "")); if (c3 !== state.csPillMode) { state.csPillMode = c3; csChanged = true; } } catch (eC3) { }
        try { var c4 = ls(LS.csMergeSpeed, "") === "1" ? 1 : 0; if (c4 !== state.csMergeSpeed) { state.csMergeSpeed = c4; csChanged = true; } } catch (eC4) { }
        try { var c5 = zuCsNativeAfterNormalize(ls(LS.csNativeAfter, ""), state.barOrder); if (c5 !== state.csNativeAfter) { state.csNativeAfter = c5; csChanged = true; } } catch (eC5) { }
        try {
          var c6 = zuCsDivsNormalize(JSON.parse(ls(LS.csDivs, "[]")), state.barOrder);
          if (JSON.stringify(c6) !== JSON.stringify(state.csDivs)) { state.csDivs = c6; csChanged = true; }
        } catch (eC6) { }
        try {
          var c7 = zuCsNativeHideNormalize(JSON.parse(ls(LS.csNativeHide, "[]")));
          if (JSON.stringify(c7) !== JSON.stringify(state.csNativeHide)) { state.csNativeHide = c7; csChanged = true; }
        } catch (eC7) { }
        if (csChanged) {
          /* v784：三成员皆 12 分片——typeof 守卫（与首批六族同纪律；切片沙箱缺成员时静默跳过） */
          if (typeof csNativeHideApply === "function") csNativeHideApply();   // 显隐与形态无关，无条件先应用
          if (typeof csRelayout === "function") csRelayout();          // 锚/✂/合并变更即时重排（不换形态不闪）
          if (typeof applyBarTheme === "function") applyBarTheme();       // 布局/显示模式可能翻形态（内部含 render）
          if (panel.classList.contains("open")) syncPanel();
        }
        return;
      }
      if (!e || e.key !== LS.updSeen) return;
      instances.forEach(function (inst) { try { inst.syncUpdate(); } catch (e) { } });
    });

